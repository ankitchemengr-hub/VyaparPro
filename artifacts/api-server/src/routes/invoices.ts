import { Router, type IRouter } from "express";
import { refreshInvoiceCommission } from "../lib/commission";
import { eq, and, ilike, sql, or, ne, inArray, isNull } from "drizzle-orm";
import { db, pool } from "@workspace/db";
import {
  invoicesTable,
  invoiceItemsTable,
  invoiceSequenceTable,
  entitiesTable,
  ledgerEntriesTable,
  stockMovementsTable,
  productsTable,
  rewardSchemesTable,
  rewardProgressTable,
  usersTable,
} from "@workspace/db";
import {
  ListInvoicesQueryParams,
  CreateInvoiceBody,
  GetInvoiceParams,
  UpdateInvoiceParams,
  UpdateInvoiceBody,
  DeleteInvoiceParams,
  ListInvoicePaymentReceiptsParams,
} from "@workspace/api-zod";
import { logger } from "../lib/logger";
import { generateSeriesNumber, type SeriesType } from "../lib/number-series";
import { getCompanyId } from "../lib/tenant";
import { isGstAccountant } from "../lib/gst-access";
import { loadManufacturingCosts, effectiveUnitCost, loadCostGstPct } from "../lib/bom-cost";
import { settleExcessInvoiceDues, NO_PAY_INVOICE_TYPES } from "../lib/entity-payment";
import { autoManufactureForSale } from "../lib/auto-manufacture";
import { applyListRateFlags } from "../lib/list-rate";

const router: IRouter = Router();

// Invoice numbers come from the configurable per-document-type series (see
// number-series.ts / Settings > Document Sequences) — a GST invoice follows
// its own "gst_invoice" sequence, not the generic "invoice" one, and other
// doc types (quotation, proforma, etc.) each follow their own series too.
// The "invoice" series itself seeds from the legacy invoice_sequence counter
// on first use, so the running number is preserved across the cutover.
function seriesTypeForInvoiceType(invoiceType: string): SeriesType {
  switch (invoiceType) {
    case "gst": return "gst_invoice";
    case "quotation": return "quotation";
    case "proforma_invoice": return "proforma_invoice";
    case "bill_of_supply": return "bill_of_supply";
    case "delivery_challan": return "delivery_challan";
    case "sale_order": return "sale_order";
    default: return "invoice"; // non_gst and anything else
  }
}

async function generateInvoiceNumber(client: any, companyId: number, invoiceType: string): Promise<string> {
  return generateSeriesNumber(client, seriesTypeForInvoiceType(invoiceType), companyId);
}

const BILL_DISCOUNT_CATEGORY = "Discount";

// Upserts the "Discount" expense category for a company and returns its id —
// same trick as generate*Number's insert-or-fetch pattern, one round trip
// either way thanks to ON CONFLICT ... DO UPDATE ... RETURNING.
async function getBillDiscountCategoryId(client: any, companyId: number): Promise<number> {
  const { rows } = await client.query(
    `INSERT INTO expense_categories (company_id, name)
     VALUES ($1, $2)
     ON CONFLICT (company_id, name) DO UPDATE SET name = EXCLUDED.name
     RETURNING id`,
    [companyId, BILL_DISCOUNT_CATEGORY],
  );
  return rows[0].id;
}

// Creates the reporting-only expense mirroring a newly-saved invoice's
// billDiscount. No accountId/account_transactions row — no real cash left
// any Cash Book account, the customer simply paid less than the listed
// total, so this exists purely so the amount given away shows up in the
// Expenses report under "Discount".
async function recordBillDiscountExpense(
  client: any,
  companyId: number,
  invoiceId: number,
  invoiceNo: string,
  invoiceDate: string,
  amount: number,
  userId: number | null,
): Promise<void> {
  const categoryId = await getBillDiscountCategoryId(client, companyId);
  await client.query(
    `INSERT INTO expenses (company_id, date, category_id, category_name, amount, payment_mode, account_id, notes, invoice_id, created_by_user_id)
     VALUES ($1, $2, $3, $4, $5, 'cash', NULL, $6, $7, $8)`,
    [companyId, invoiceDate, categoryId, BILL_DISCOUNT_CATEGORY, String(amount), `Discount on Invoice ${invoiceNo}`, invoiceId, userId],
  );
}

// Keeps an edited invoice's linked "Discount" expense (if any) in sync with
// its current billDiscount — update the amount, create one if it just
// became positive, or remove it if it dropped to zero. Never touches a Cash
// Book account either way, matching recordBillDiscountExpense above.
async function syncBillDiscountExpense(
  client: any,
  companyId: number,
  invoiceId: number,
  invoiceNo: string,
  invoiceDate: string,
  newAmount: number,
  userId: number | null,
): Promise<void> {
  const { rows: existingRows } = await client.query(
    `SELECT id FROM expenses WHERE company_id = $1 AND invoice_id = $2`,
    [companyId, invoiceId],
  );
  const existing = existingRows[0];

  if (newAmount <= 0) {
    if (existing) {
      await client.query(`DELETE FROM expenses WHERE id = $1 AND company_id = $2`, [existing.id, companyId]);
    }
    return;
  }

  if (existing) {
    await client.query(
      `UPDATE expenses SET amount = $1, date = $2 WHERE id = $3 AND company_id = $4`,
      [String(newAmount), invoiceDate, existing.id, companyId],
    );
  } else {
    await recordBillDiscountExpense(client, companyId, invoiceId, invoiceNo, invoiceDate, newAmount, userId);
  }
}

// GET /invoices
router.get("/invoices", async (req, res): Promise<void> => {
  const params = ListInvoicesQueryParams.safeParse(req.query);
  if (!params.success) {
    res.status(400).json({ error: params.error.message });
    return;
  }

  const companyId = getCompanyId(req);
  const session = (req as any).session;
  // Bills removed by Non-GST Data Cleanup never show in any list — admins
  // see them only under Settings → Data Management.
  const conditions: any[] = [eq(invoicesTable.companyId, companyId), isNull(invoicesTable.deletedAt)];
  if (params.data.customerId) conditions.push(eq(invoicesTable.customerId, params.data.customerId));

  // Server-side scoping: a salesman can only ever see invoices linked to their own
  // entity, regardless of what the client puts in the salesmanId query param. This
  // also auto-filters the Invoices page when a salesman opens it with no filters.
  if (session?.role === "salesman") {
    if (!session.entityId) {
      // Salesman user with no linked entity — return empty list rather than leaking everything.
      res.json([]);
      return;
    }
    conditions.push(eq(invoicesTable.salesmanId, session.entityId));
    // Salesmen may only ever see invoices from the last 7 days — enforced
    // server-side so the restriction can't be bypassed from the client.
    conditions.push(sql`${invoicesTable.invoiceDate} >= (CURRENT_DATE - INTERVAL '7 days')`);
  } else if (session?.role === "store") {
    // Store users only see invoices they personally created (e.g. via the
    // catalog checkout flow), not the full company invoice list.
    conditions.push(eq(invoicesTable.createdByUserId, session.userId));
  } else if (session?.role === "customer") {
    // A customer (mechanic/retailer portal login) only ever sees their own
    // bills, regardless of the customerId query param. No linked entity →
    // nothing, rather than every customer's invoices.
    if (!session.entityId) {
      res.json([]);
      return;
    }
    conditions.push(eq(invoicesTable.customerId, session.entityId));
  } else if (params.data.salesmanId) {
    conditions.push(eq(invoicesTable.salesmanId, params.data.salesmanId));
  }
  // GST accountant only ever sees GST tax invoices, whatever `type` the client sends.
  if (isGstAccountant(req)) conditions.push(eq(invoicesTable.invoiceType, "gst"));
  if (params.data.type) conditions.push(eq(invoicesTable.invoiceType, params.data.type));
  if (params.data.productId) {
    conditions.push(sql`EXISTS (
      SELECT 1 FROM ${invoiceItemsTable}
      WHERE ${invoiceItemsTable.invoiceId} = ${invoicesTable.id}
      AND ${invoiceItemsTable.productId} = ${params.data.productId}
    )`);
  }
  if (params.data.createdByUserId) {
    conditions.push(eq(invoicesTable.createdByUserId, params.data.createdByUserId));
  }
  if (params.data.search) {
    const searchTerm = `%${params.data.search}%`;
    conditions.push(
      or(
        ilike(invoicesTable.invoiceNo, searchTerm),
        ilike(invoicesTable.customerName ?? sql`''`, searchTerm),
        sql`EXISTS (
          SELECT 1 FROM ${invoiceItemsTable}
          WHERE ${invoiceItemsTable.invoiceId} = ${invoicesTable.id}
          AND ${invoiceItemsTable.productName} ILIKE ${searchTerm}
        )`
      )
    );
  }
  if (params.data.month && params.data.year) {
    conditions.push(
      sql`EXTRACT(MONTH FROM ${invoicesTable.invoiceDate}) = ${params.data.month} AND EXTRACT(YEAR FROM ${invoicesTable.invoiceDate}) = ${params.data.year}`
    );
  }
  if (params.data.dateFrom) {
    conditions.push(sql`${invoicesTable.invoiceDate} >= ${params.data.dateFrom}::date`);
  }
  if (params.data.dateTo) {
    // Inclusive end date — match anything strictly before the next day.
    conditions.push(sql`${invoicesTable.invoiceDate} < (${params.data.dateTo}::date + INTERVAL '1 day')`);
  }
  if (params.data.status) {
    conditions.push(eq(invoicesTable.status, params.data.status));
  } else {
    // Cancelled = soft-deleted (moved to the Recycle Bin) — hide from the
    // default/unfiltered list. The Recycle Bin page explicitly requests
    // status=cancelled to see them; any other explicit status filter above
    // already narrows to that one status regardless of this branch.
    conditions.push(ne(invoicesTable.status, "cancelled"));
  }

  // ?belowRate=1 — only invoices a non-admin billed below the price-list rate.
  // Read off req.query directly: the generated query schema doesn't know it.
  if ((req.query as Record<string, unknown>).belowRate === "1") {
    conditions.push(eq(invoicesTable.belowListRate, true));
  }

  const invoices = conditions.length > 0
    ? await db.select().from(invoicesTable).where(and(...conditions)).orderBy(sql`${invoicesTable.createdAt} DESC`)
    : await db.select().from(invoicesTable).orderBy(sql`${invoicesTable.createdAt} DESC`);

  const creatorIds = [...new Set(invoices.map((i) => i.createdByUserId).filter((v): v is number => v != null))];
  const creators = creatorIds.length > 0
    ? await db.select({ id: usersTable.id, name: usersTable.name }).from(usersTable).where(inArray(usersTable.id, creatorIds))
    : [];
  const creatorNameById = new Map(creators.map((c) => [c.id, c.name]));

  // Admin only: how many lines of each sale were sold below cost, so the
  // Invoices page can flag loss-making bills. Measured like the billing-time
  // warning — net rate per unit after the line discount, before GST — against
  // the cost_price snapshotted at sale time (BOM cost for made items, else
  // purchase price). Quotations/challans/orders aren't sales and are skipped;
  // rows from before cost_price existed (NULL) are never flagged.
  const lossCountById = new Map<number, number>();
  if (session?.role === "admin" && invoices.length > 0) {
    const lossRows = await pool.query(
      `SELECT ii.invoice_id, COUNT(*)::int AS loss_items
       FROM invoice_items ii
       JOIN invoices i ON i.id = ii.invoice_id AND i.company_id = ii.company_id
       WHERE ii.company_id = $1
         AND ii.invoice_id = ANY($2::int[])
         AND i.invoice_type NOT IN ('quotation', 'proforma_invoice', 'sale_order', 'delivery_challan')
         AND ii.cost_price > 0
         AND ii.qty > 0
         -- Non-GST sale: the purchase GST can't be recovered, so it's cost too.
         AND ROUND((ii.qty * ii.rate - ii.discount_amt) / ii.qty, 2) < ROUND(ii.cost_price *
               (CASE WHEN i.invoice_type IN ('gst', 'proforma_invoice') THEN 1
                     ELSE 1 + COALESCE(ii.cost_gst_pct, 0) / 100 END), 2)
       GROUP BY ii.invoice_id`,
      [companyId, invoices.map((i) => i.id)],
    );
    for (const r of lossRows.rows) lossCountById.set(r.invoice_id, r.loss_items);
  }

  // The party's whole account balance (same figure Khatabook shows) next to
  // each bill, for the roles that can see Khatabook.
  const showPartyBalance = ["admin", "super_admin", "accountant"].includes(session?.role);
  const partyBalanceById = new Map<number, number>();
  const partyIds = [...new Set(invoices.map((i) => i.customerId).filter((v): v is number => v != null))];
  if (showPartyBalance && partyIds.length > 0) {
    const balRows = await pool.query(
      `SELECT id, outstanding_balance FROM entities WHERE company_id = $1 AND id = ANY($2::int[])`,
      [companyId, partyIds],
    );
    for (const r of balRows.rows) partyBalanceById.set(r.id, Number(r.outstanding_balance));
  }

  const linkFor = await loadQuotationLinks(companyId, invoices);
  res.json(invoices.map((inv) => ({
    ...formatInvoice(inv, [], creatorNameById.get(inv.createdByUserId ?? -1) ?? null, null, null, linkFor(inv)),
    ...(session?.role === "admin" ? { lossItemCount: lossCountById.get(inv.id) ?? 0 } : {}),
    ...(showPartyBalance && inv.customerId != null ? { partyBalance: partyBalanceById.get(inv.customerId) ?? null } : {}),
  })));
});

// POST /invoices
router.post("/invoices", async (req, res): Promise<void> => {
  const parsed = CreateInvoiceBody.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.message });
    return;
  }

  const companyId = getCompanyId(req);
  const session = (req as any).session;
  const data = parsed.data;
  const client = await pool.connect();

  try {
    await client.query("BEGIN TRANSACTION ISOLATION LEVEL SERIALIZABLE");

    // Convert to Invoice: the quotation is locked so a double click can't turn
    // it into two invoices. It keeps its own QTN number and stays in the
    // Quotations list; this invoice takes the next number of its own series.
    const sourceQuotationId = data.fromQuotationId ?? null;
    if (sourceQuotationId != null) {
      const qRes = await client.query(
        `SELECT id, invoice_type, status, deleted_at, salesman_id, created_by_user_id
         FROM invoices WHERE id = $1 AND company_id = $2 FOR UPDATE`,
        [sourceQuotationId, companyId]
      );
      const q = qRes.rows[0];
      const hidden = !q
        || (session?.role === "salesman" && (!session.entityId || q.salesman_id !== session.entityId))
        || (session?.role === "store" && q.created_by_user_id !== session.userId);
      let refusal: { status: number; error: string } | null = null;
      if (hidden || q.invoice_type !== "quotation") {
        refusal = { status: 404, error: "Quotation not found" };
      } else if (q.status === "cancelled" || q.deleted_at) {
        refusal = { status: 409, error: "This quotation is cancelled — restore it before converting." };
      } else if (data.invoiceType === "quotation") {
        refusal = { status: 400, error: "Pick an invoice type (GST / Non-GST) to convert this quotation into." };
      } else {
        const done = await client.query(
          `SELECT invoice_no FROM invoices
           WHERE company_id = $1 AND source_quotation_id = $2 AND status <> 'cancelled' LIMIT 1`,
          [companyId, sourceQuotationId]
        );
        if (done.rows[0]) refusal = { status: 409, error: `This quotation is already converted to invoice ${done.rows[0].invoice_no}.` };
      }
      if (refusal) {
        await client.query("ROLLBACK");
        res.status(refusal.status).json({ error: refusal.error });
        return;
      }
    }

    // Generate invoice number
    const invoiceNo = await generateInvoiceNumber(client, companyId, data.invoiceType);

    // Calculate totals
    let subtotal = 0;
    let totalDiscount = 0;
    let totalTax = 0;
    let cgst = 0;
    let sgst = 0;
    let igst = 0;

    const isInterstate = data.placeOfSupply !== "Maharashtra";
    const isGst = data.invoiceType === "gst" || data.invoiceType === "proforma_invoice";
    const isQuotation = data.invoiceType === "quotation";

    // Liters-per-unit must come from the product master, not the client
    // payload — a stale/incomplete client value here silently drops that
    // line's volume from the liters-sold dashboard and commission totals
    // while the invoice itself still prints fine (the PDF recomputes from
    // the live catalog as a fallback), so the two views can quietly diverge.
    const productIds = [...new Set(data.items.map((item) => item.productId))];
    const productRows = productIds.length > 0
      ? await db.select({
          id: productsTable.id,
          name: productsTable.name,
          litersPerBox: productsTable.litersPerBox,
          purchasePrice: productsTable.purchasePrice,
          hsnCode: productsTable.hsnCode,
        })
          .from(productsTable)
          .where(and(eq(productsTable.companyId, companyId), inArray(productsTable.id, productIds)))
      : [];
    const productById = new Map(productRows.map((p) => [p.id, p]));
    // Live BOM cost for manufactured items — snapshotted as cost_price below.
    const manufacturingCosts = await loadManufacturingCosts(companyId);
    // GST % paid on each product's cost — snapshotted as cost_gst_pct.
    const costGstPcts = await loadCostGstPct(companyId);

    const processedItems = data.items.map((item) => {
      const qty = Number(item.qty);
      const rate = Number(item.rate);
      const discPct = Number(item.discountPct ?? 0);
      const discAmt = Number(item.discountAmt ?? 0);
      const taxPct = isGst ? Number(item.taxPct ?? 0) : 0;
      const cessPct = Number(item.cessPct ?? 0);

      const baseAmt = qty * rate;
      const effectiveDisc = discAmt > 0 ? discAmt : (baseAmt * discPct / 100);
      const taxableAmt = baseAmt - effectiveDisc;
      const taxAmt = taxableAmt * taxPct / 100;
      const cessAmt = taxableAmt * cessPct / 100;
      const amount = taxableAmt + taxAmt + cessAmt;

      subtotal += taxableAmt;
      totalDiscount += effectiveDisc;
      totalTax += taxAmt;

      if (isGst) {
        if (isInterstate) {
          igst += taxAmt;
        } else {
          cgst += taxAmt / 2;
          sgst += taxAmt / 2;
        }
      }

      // total_liters = qty × liters-per-unit (litersPerBox, despite its name,
      // holds liters per single unit — see inventory form field "Liters per
      // QTY"). This feeds the commission calculation, so it must not depend
      // on qtyBoxes/box-mode being set.
      const litersPerBox = productById.get(item.productId)?.litersPerBox;
      // costPrice snapshots the product's cost at sale time — the live BOM
      // (manufacturing) cost for products we make, else the purchase price —
      // so P&L/COGS reporting reflects what this sale actually cost rather
      // than whatever the cost happens to be whenever the report runs.
      const costPrice = effectiveUnitCost(item.productId, productById.get(item.productId)?.purchasePrice, manufacturingCosts);
      return {
        ...item,
        qty: String(qty),
        qtyBoxes: item.qtyBoxes != null ? String(item.qtyBoxes) : null,
        totalLiters: litersPerBox != null
          ? String(qty * Number(litersPerBox))
          : null,
        costPrice: costPrice != null ? String(costPrice) : null,
        costGstPct: String(costGstPcts.get(item.productId) ?? 0),
        rate: String(rate),
        mrp: String(item.mrp),
        discountPct: String(discPct),
        discountAmt: String(effectiveDisc),
        taxPct: String(taxPct),
        cessPct: String(cessPct),
        netPrice: String(rate - rate * discPct / 100),
        amount: String(amount),
      };
    });

    const freight = Number(data.freight ?? 0);
    const roundOff = Number(data.roundOff ?? 0);
    const billDiscount = Number(data.billDiscount ?? 0);
    const grandTotal = subtotal + totalTax + freight + roundOff - billDiscount;
    const balanceDue = isQuotation ? 0 : grandTotal;

    // Resolve effective salesman (for invoice attribution + commission).
    // Priority: 1) salesman session entity, 2) explicit salesmanId from admin,
    // 3) customer's assignedSalesmanId (auto-resolved when commission hasn't expired).
    let resolvedSalesmanId: number | null = null;
    let salesmanName: string | null = null;

    if (session?.role === "salesman") {
      resolvedSalesmanId = session.entityId ?? null;
      salesmanName = session.name;
    } else if (data.salesmanId) {
      resolvedSalesmanId = data.salesmanId;
      const [salesman] = await db.select().from(entitiesTable).where(and(eq(entitiesTable.companyId, companyId), eq(entitiesTable.id, data.salesmanId)));
      salesmanName = salesman?.name ?? null;
    } else if (data.customerId) {
      // Auto-resolve from customer's assigned salesman if commission period is still active
      const custRes = await client.query(
        `SELECT assigned_salesman_id, commission_expiry_date FROM entities WHERE id = $1 AND company_id = $2`,
        [data.customerId, companyId]
      );
      const cust = custRes.rows[0];
      if (cust?.assigned_salesman_id && (!cust.commission_expiry_date || new Date(cust.commission_expiry_date) > new Date())) {
        resolvedSalesmanId = cust.assigned_salesman_id;
        const smRes = await client.query(
          `SELECT name FROM entities WHERE id = $1 AND company_id = $2`,
          [resolvedSalesmanId, companyId]
        );
        salesmanName = smRes.rows[0]?.name ?? null;
      }
    }

    // Insert invoice
    const invoiceQueryResult = await client.query(
      `INSERT INTO invoices (invoice_no, invoice_date, due_date, invoice_type, customer_id, customer_name,
        customer_gstin, billing_address, shipping_address, place_of_supply, salesman_id, salesman_name,
        po_number, e_way_bill_no, subtotal, total_discount, total_tax, cgst, sgst, igst, freight,
        round_off, bill_discount, grand_total, balance_due, status, created_by_user_id, company_id, source_quotation_id)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24,$25,$26,$27,$28,$29)
       RETURNING *`,
      [
        invoiceNo,
        data.invoiceDate,
        data.dueDate ?? null,
        data.invoiceType,
        data.customerId ?? null,
        data.customerName ?? null,
        data.customerGstin ?? null,
        data.billingAddress ?? null,
        data.shippingAddress ?? null,
        data.placeOfSupply,
        resolvedSalesmanId,
        salesmanName,
        data.poNumber ?? null,
        data.eWayBillNo ?? null,
        String(subtotal),
        String(totalDiscount),
        String(totalTax),
        String(cgst),
        String(sgst),
        String(igst),
        String(freight),
        String(roundOff),
        String(billDiscount),
        String(grandTotal),
        String(balanceDue),
        "saved",
        session?.userId ?? 1,
        companyId,
        sourceQuotationId,
      ]
    );
    const invRow = invoiceQueryResult.rows[0];

    // Mirror a positive bill discount as a reporting-only expense (category
    // "Discount") — no accountId, so no Cash Book account is touched, since
    // no real cash left the business; the customer simply paid less.
    if (billDiscount > 0) {
      await recordBillDiscountExpense(client, companyId, invRow.id, invoiceNo, data.invoiceDate, billDiscount, session?.userId ?? null);
    }

    // Insert items + deduct stock
    for (const item of processedItems) {
      await client.query(
        `INSERT INTO invoice_items (company_id, invoice_id, product_id, product_name, hsn_code, description, qty, qty_boxes, total_liters, unit, rate, mrp, discount_pct, discount_amt, tax_pct, cess_pct, net_price, amount, cost_price, cost_gst_pct)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20)`,
        [
          companyId,
          invRow.id,
          item.productId,
          productById.get(item.productId)?.name ?? "Unknown",
          // The item's HSN / SAC from Inventory, kept on the bill as it was.
          productById.get(item.productId)?.hsnCode?.trim() || null,
          item.description ?? null,
          item.qty,
          item.qtyBoxes,
          item.totalLiters,
          item.unit,
          item.rate,
          item.mrp,
          item.discountPct,
          item.discountAmt,
          item.taxPct,
          item.cessPct,
          item.netPrice,
          item.amount,
          item.costPrice,
          item.costGstPct,
        ]
      );

      if (!isQuotation) {
        // A product we make is never sold into negative stock — the shortfall
        // is covered from Ready Material / by auto-consuming its BOM first.
        await autoManufactureForSale(client, {
          companyId, productId: item.productId, qtyOut: Number(item.qty),
          reason: `sale ${invoiceNo}`, userId: session?.userId ?? 1,
        });

        // Stock movement (outward)
        await client.query(
          `INSERT INTO stock_movements (company_id, product_id, type, quantity, reason, reference_id, reference_type, user_id)
           VALUES ($1, $2, 'outward', $3, 'Invoice sale', $4, 'invoice', $5)`,
          [companyId, item.productId, item.qty, invRow.id, session?.userId ?? 1]
        );

        // Reduce product stock
        await client.query(
          `UPDATE products SET current_stock = current_stock - $1 WHERE id = $2 AND company_id = $3`,
          [item.qty, item.productId, companyId]
        );
      }
    }

    // Update customer outstanding balance & ledger (quotations don't affect outstanding)
    if (data.customerId && !isQuotation) {
      await client.query(
        `UPDATE entities SET outstanding_balance = outstanding_balance + $1 WHERE id = $2 AND company_id = $3`,
        [grandTotal, data.customerId, companyId]
      );

      const balResult = await client.query(
        `SELECT outstanding_balance FROM entities WHERE id = $1 AND company_id = $2`,
        [data.customerId, companyId]
      );
      const newBal = balResult.rows[0].outstanding_balance;

      await client.query(
        `INSERT INTO ledger_entries (company_id, entity_id, date, description, debit, credit, balance, type, reference_id, reference_no)
         VALUES ($1, $2, NOW(), $3, $4, 0, $5, 'invoice', $6, $7)`,
        [companyId, data.customerId, `Invoice ${invoiceNo}`, grandTotal, newBal, invRow.id, invoiceNo]
      );

      // Advance already on the account (party had paid ahead / was in
      // credit) is applied to this bill right away, so the bill's paid status
      // always agrees with the party balance — see settleExcessInvoiceDues.
      if (!NO_PAY_INVOICE_TYPES.includes(data.invoiceType)) {
        await settleExcessInvoiceDues(client, { companyId, customerId: data.customerId, receiptNo: `ADV-${invoiceNo}` });
      }
    }

    // ── Commission transaction ─────────────────────────────────────────────
    // When an invoice has a salesman attributed, snapshot the commission
    // (liters × commission_per_liter per item) into commission_transactions.
    if (resolvedSalesmanId && !isQuotation) {
      // Worked out by the salesman's rule (Commission → Settings).
      await refreshInvoiceCommission(client, companyId, invRow.id);
    }

    // Snapshot each line's price-list rate and flag a below-rate sale by a
    // non-admin (e.g. a store user allowed to change rates).
    await applyListRateFlags(client, companyId, invRow.id, session?.role);

    await client.query("COMMIT");

    // Fetch with items
    const [fullInv] = await db.select().from(invoicesTable).where(and(eq(invoicesTable.companyId, companyId), eq(invoicesTable.id, invRow.id)));
    const items = await withProductHsn(companyId, await db.select().from(invoiceItemsTable).where(and(eq(invoiceItemsTable.companyId, companyId), eq(invoiceItemsTable.invoiceId, invRow.id))));
    const customerBalance = await getCustomerBalanceSnapshot(companyId, invRow.id, fullInv.customerId ?? null);
    const customerMobile = await getCustomerMobile(companyId, fullInv.customerId ?? null);

    const linkFor = await loadQuotationLinks(companyId, [fullInv]);
    res.status(201).json(formatInvoice(fullInv, items, null, customerBalance, customerMobile, linkFor(fullInv)));
  } catch (err) {
    await client.query("ROLLBACK");
    logger.error({ err }, "Failed to create invoice");
    res.status(500).json({ error: "Failed to create invoice" });
  } finally {
    client.release();
  }
});

// GET /invoices/:id/neighbors — the bill before and after this one (by bill
// date, then id) for the left / right arrows on the bill screen. Same
// visibility as opening a bill: a salesman sees only their bills, a store
// user only the ones they made, a customer only their own, the GST
// accountant only GST bills; quotations step through quotations, bills
// through bills.
router.get("/invoices/:id/neighbors", async (req, res): Promise<void> => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id)) {
    res.status(400).json({ error: "Invalid id" });
    return;
  }
  const companyId = getCompanyId(req);
  const session = (req as any).session;
  const { rows: [cur] } = await pool.query(
    `SELECT id, invoice_date, invoice_type FROM invoices WHERE company_id = $1 AND id = $2`,
    [companyId, id],
  );
  if (!cur) {
    res.status(404).json({ error: "Invoice not found" });
    return;
  }
  const params: unknown[] = [companyId, cur.invoice_date, id];
  const where: string[] = ["company_id = $1"];
  where.push(cur.invoice_type === "quotation" ? "invoice_type = 'quotation'" : "invoice_type <> 'quotation'");
  if (session?.role !== "admin") where.push("deleted_at IS NULL");
  if (session?.role === "salesman") {
    params.push(session.entityId ?? -1);
    where.push(`salesman_id = $${params.length}`);
  } else if (session?.role === "store") {
    params.push(session.userId ?? -1);
    where.push(`created_by_user_id = $${params.length}`);
  } else if (session?.role === "customer") {
    params.push(session.entityId ?? -1);
    where.push(`customer_id = $${params.length}`);
  } else if (isGstAccountant(req)) {
    where.push("invoice_type = 'gst'");
  }
  const scope = where.join(" AND ");
  const [{ rows: [prev] }, { rows: [next] }] = await Promise.all([
    pool.query(
      `SELECT id, invoice_no FROM invoices WHERE ${scope} AND (invoice_date, id) < ($2, $3)
        ORDER BY invoice_date DESC, id DESC LIMIT 1`, params,
    ),
    pool.query(
      `SELECT id, invoice_no FROM invoices WHERE ${scope} AND (invoice_date, id) > ($2, $3)
        ORDER BY invoice_date ASC, id ASC LIMIT 1`, params,
    ),
  ]);
  res.json({
    prev: prev ? { id: prev.id, invoiceNo: prev.invoice_no } : null,
    next: next ? { id: next.id, invoiceNo: next.invoice_no } : null,
  });
});

// GET /invoices/:id
router.get("/invoices/:id", async (req, res): Promise<void> => {
  const params = GetInvoiceParams.safeParse(req.params);
  if (!params.success) {
    res.status(400).json({ error: params.error.message });
    return;
  }

  const companyId = getCompanyId(req);
  const [inv] = await db.select().from(invoicesTable).where(and(eq(invoicesTable.companyId, companyId), eq(invoicesTable.id, params.data.id)));
  // A bill deleted by Non-GST Data Cleanup is visible to admins only.
  if (!inv || (inv.deletedAt && (req as any).session?.role !== "admin")) {
    res.status(404).json({ error: "Invoice not found" });
    return;
  }

  // Salesman scoping (defence against IDOR): a salesman may only read invoices
  // attributed to their own entity. Return 404 (not 403) so existence isn't leaked.
  // A salesman with no linked entity must never see any invoice — otherwise they
  // could read unattributed (admin/counter) invoices where salesman_id IS NULL.
  const session = (req as any).session;
  if (session?.role === "salesman") {
    if (!session.entityId || inv.salesmanId !== session.entityId) {
      res.status(404).json({ error: "Invoice not found" });
      return;
    }
  } else if (session?.role === "store") {
    // Store scoping (defence against IDOR): a store user may only read
    // invoices they personally created. Return 404 (not 403) so existence
    // isn't leaked.
    if (inv.createdByUserId !== session.userId) {
      res.status(404).json({ error: "Invoice not found" });
      return;
    }
  } else if (session?.role === "customer") {
    if (!session.entityId || inv.customerId !== session.entityId) {
      res.status(404).json({ error: "Invoice not found" });
      return;
    }
  } else if (isGstAccountant(req) && inv.invoiceType !== "gst") {
    res.status(404).json({ error: "Invoice not found" });
    return;
  }

  const items = await withProductHsn(companyId, await db.select().from(invoiceItemsTable).where(and(eq(invoiceItemsTable.companyId, companyId), eq(invoiceItemsTable.invoiceId, params.data.id))));
  let createdByName: string | null = null;
  if (inv.createdByUserId != null) {
    const [creator] = await db.select({ name: usersTable.name }).from(usersTable).where(eq(usersTable.id, inv.createdByUserId));
    createdByName = creator?.name ?? null;
  }
  // The customer's running balance mixes in non-GST bills, so it's withheld
  // from the GST accountant (this invoice's own amountPaid/balanceDue still show).
  const customerBalance = isGstAccountant(req)
    ? null
    : await getCustomerBalanceSnapshot(companyId, inv.id, inv.customerId ?? null);
  const customerMobile = await getCustomerMobile(companyId, inv.customerId ?? null);
  const linkFor = await loadQuotationLinks(companyId, [inv]);
  const body = formatInvoice(inv, items, createdByName, customerBalance, customerMobile, linkFor(inv));
  // Purchase cost / margin is internal, not GST data.
  if (isGstAccountant(req)) body.items = body.items.map((it) => ({ ...it, costPrice: null, costGstPct: null }));
  // A customer viewing their own bill sees neither our cost nor our audit marks.
  if (session?.role === "customer") {
    body.items = body.items.map((it) => ({ ...it, costPrice: null, costGstPct: null, listRate: null }));
    body.belowListRate = false;
  }
  res.json(body);
});

// GET /invoices/:id/payment-receipts — the receipt number(s) this invoice's
// balance was paid off with, so the Invoices list can re-open/print a
// receipt for an already-paid invoice (the ₹ action there otherwise has
// nothing to do once balanceDue hits 0). An invoice can appear more than
// once here: one payment can spill across several invoices, and an
// invoice can be paid off over several partial payments over time.
router.get("/invoices/:id/payment-receipts", async (req, res): Promise<void> => {
  const params = ListInvoicePaymentReceiptsParams.safeParse(req.params);
  if (!params.success) {
    res.status(400).json({ error: params.error.message });
    return;
  }

  const companyId = getCompanyId(req);
  const [inv] = await db.select({ id: invoicesTable.id, salesmanId: invoicesTable.salesmanId, createdByUserId: invoicesTable.createdByUserId, invoiceType: invoicesTable.invoiceType, customerId: invoicesTable.customerId, deletedAt: invoicesTable.deletedAt })
    .from(invoicesTable)
    .where(and(eq(invoicesTable.companyId, companyId), eq(invoicesTable.id, params.data.id)));
  if (!inv || (inv.deletedAt && (req as any).session?.role !== "admin")) {
    res.status(404).json({ error: "Invoice not found" });
    return;
  }

  const session = (req as any).session;
  if (session?.role === "salesman") {
    if (!session.entityId || inv.salesmanId !== session.entityId) {
      res.status(404).json({ error: "Invoice not found" });
      return;
    }
  } else if (session?.role === "store") {
    if (inv.createdByUserId !== session.userId) {
      res.status(404).json({ error: "Invoice not found" });
      return;
    }
  } else if (session?.role === "customer") {
    if (!session.entityId || inv.customerId !== session.entityId) {
      res.status(404).json({ error: "Invoice not found" });
      return;
    }
  } else if (isGstAccountant(req) && inv.invoiceType !== "gst") {
    res.status(404).json({ error: "Invoice not found" });
    return;
  }

  const rows = await pool.query(
    `SELECT receipt_no, allocated_amount, created_at FROM payment_allocations
     WHERE company_id = $1 AND invoice_id = $2 ORDER BY created_at ASC`,
    [companyId, params.data.id],
  );
  res.json(rows.rows.map((r: any) => ({
    receiptNo: r.receipt_no,
    amount: Number(r.allocated_amount),
    createdAt: r.created_at?.toISOString?.() ?? r.created_at,
  })));
});

// PATCH /invoices/:id  — admin only
// Two modes:
//   1. Header-only patch (no `items` in body): updates status / dueDate / select header fields,
//      no stock or ledger impact.
//   2. Full edit (body includes `items`): inside a SERIALIZABLE transaction, reverses the
//      previous stock movements + ledger entry, then re-applies them with the new payload.
router.patch("/invoices/:id", async (req, res): Promise<void> => {
  const session = (req as any).session;
  const companyId = getCompanyId(req);
  if (session?.role !== "admin") {
    res.status(403).json({ error: "Only admins can edit invoices" });
    return;
  }
  const params = UpdateInvoiceParams.safeParse(req.params);
  if (!params.success) {
    res.status(400).json({ error: params.error.message });
    return;
  }
  const parsed = UpdateInvoiceBody.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.message });
    return;
  }
  if (parsed.data.status === "cancelled") {
    res.status(400).json({ error: "Use DELETE /invoices/:id to cancel an invoice (runs stock reversal + audit)." });
    return;
  }

  const invoiceId = params.data.id;
  const data = parsed.data;
  const isFullEdit = Array.isArray(data.items);

  // A deleted bill is read-only until it's restored from Data Management.
  const [deletedCheck] = await db.select({ deletedAt: invoicesTable.deletedAt }).from(invoicesTable)
    .where(and(eq(invoicesTable.companyId, companyId), eq(invoicesTable.id, invoiceId)));
  if (deletedCheck?.deletedAt) {
    res.status(409).json({ error: "This bill was deleted by Non-GST Data Cleanup. Restore it before editing." });
    return;
  }

  // ─────────────── Mode 1: header-only patch ───────────────
  if (!isFullEdit) {
    const updates: Record<string, unknown> = {};
    if (data.status !== undefined) updates.status = data.status;
    if (data.dueDate !== undefined) {
      if (data.dueDate === null || data.dueDate === "") {
        updates.dueDate = null;
      } else {
        const d = new Date(data.dueDate);
        if (Number.isNaN(d.getTime())) {
          res.status(400).json({ error: "Invalid dueDate" });
          return;
        }
        updates.dueDate = d;
      }
    }
    const [inv] = await db
      .update(invoicesTable)
      .set(updates)
      .where(and(eq(invoicesTable.companyId, companyId), eq(invoicesTable.id, invoiceId)))
      .returning();
    if (!inv) { res.status(404).json({ error: "Invoice not found" }); return; }
    const items = await withProductHsn(companyId, await db.select().from(invoiceItemsTable).where(and(eq(invoiceItemsTable.companyId, companyId), eq(invoiceItemsTable.invoiceId, inv.id))));
    const customerBalance = await getCustomerBalanceSnapshot(companyId, inv.id, inv.customerId ?? null);
    const customerMobile = await getCustomerMobile(companyId, inv.customerId ?? null);
    res.json(formatInvoice(inv, items, null, customerBalance, customerMobile));
    return;
  }

  // ─────────────── Mode 2: full edit with stock + ledger reversal ───────────────
  if (!data.items || data.items.length === 0) {
    res.status(400).json({ error: "Full edit requires at least one line item" });
    return;
  }
  const client = await pool.connect();
  try {
    await client.query("BEGIN TRANSACTION ISOLATION LEVEL SERIALIZABLE");

    // Lock the invoice row for the duration of the txn
    const existingRes = await client.query(`SELECT * FROM invoices WHERE id = $1 AND company_id = $2 FOR UPDATE`, [invoiceId, companyId]);
    if (existingRes.rows.length === 0) {
      await client.query("ROLLBACK");
      res.status(404).json({ error: "Invoice not found" });
      return;
    }
    const existing = existingRes.rows[0];
    if (existing.status === "cancelled") {
      await client.query("ROLLBACK");
      res.status(409).json({ error: "Cannot edit a cancelled invoice" });
      return;
    }
    if (existing.deleted_at) {
      await client.query("ROLLBACK");
      res.status(409).json({ error: "This bill was deleted by Non-GST Data Cleanup. Restore it before editing." });
      return;
    }
    // Block edits when payment has already been collected — changing the customer or
    // totals would desync the payment ledger because payments are customer-level, not
    // invoice-linked. Admin must cancel + re-issue instead.
    if (Number(existing.amount_paid ?? 0) > 0) {
      await client.query("ROLLBACK");
      res.status(409).json({
        error: `Cannot edit invoice — ₹${Number(existing.amount_paid).toFixed(2)} has already been collected. Cancel and re-issue instead.`,
      });
      return;
    }

    // Determine if this is a quotation (before or after edit — either way skip stock/ledger)
    const isQuotationEdit = (data.invoiceType ?? existing.invoice_type) === "quotation";
    const wasQuotation = existing.invoice_type === "quotation";
    // A quotation never turns into an invoice by editing its type — it would
    // keep its QTN number and drop out of the Quotations list. Convert to
    // Invoice (POST /invoices with fromQuotationId) makes a new, properly
    // numbered invoice instead.
    if (wasQuotation && !isQuotationEdit) {
      await client.query("ROLLBACK");
      res.status(409).json({ error: "Use \"Convert to Invoice\" on the quotation — the invoice gets its own invoice number and the quotation stays in Quotations." });
      return;
    }

    // Changing the bill type (e.g. a Non-GST bill the customer later wants as a
    // GST invoice) moves it to the new type's own number series — a GST
    // invoice must carry the next GST number, not the Non-GST one. The new
    // number is set on `existing` so every narration below uses it, and the
    // bill's existing ledger rows are relabelled to match.
    const newInvoiceType = data.invoiceType ?? existing.invoice_type;
    if (seriesTypeForInvoiceType(newInvoiceType) !== seriesTypeForInvoiceType(existing.invoice_type)) {
      const oldNo: string = existing.invoice_no;
      const newNo = await generateInvoiceNumber(client, companyId, newInvoiceType);
      await client.query(`UPDATE invoices SET invoice_no = $1 WHERE id = $2 AND company_id = $3`, [newNo, invoiceId, companyId]);
      await client.query(
        `UPDATE ledger_entries SET reference_no = $1, description = replace(description, $2, $1)
         WHERE company_id = $3 AND type = 'invoice' AND reference_id = $4`,
        [newNo, oldNo, companyId, invoiceId],
      );
      existing.invoice_no = newNo;
    }

    // 1. Reverse old line-item stock movements (inward) — skip for quotations
    const oldItemsRes = await client.query(`SELECT * FROM invoice_items WHERE invoice_id = $1 AND company_id = $2`, [invoiceId, companyId]);
    if (!wasQuotation) {
      for (const oi of oldItemsRes.rows) {
        await client.query(
          `INSERT INTO stock_movements (company_id, product_id, type, quantity, reason, reference_id, reference_type, user_id)
           VALUES ($1, $2, 'inward', $3, $4, $5, 'invoice_edit_reversal', $6)`,
          [companyId, oi.product_id, oi.qty, `Invoice ${existing.invoice_no} edit — reverse old qty`, invoiceId, session?.userId ?? 1]
        );
        await client.query(`UPDATE products SET current_stock = current_stock + $1 WHERE id = $2 AND company_id = $3`, [oi.qty, oi.product_id, companyId]);
      }
    }
    await client.query(`DELETE FROM invoice_items WHERE invoice_id = $1 AND company_id = $2`, [invoiceId, companyId]);

    // 2. Old totals/customer, needed once new totals are computed below — the
    // actual ledger/balance adjustment happens in step 6, in place on the
    // invoice's existing ledger row rather than as a reversal+new-entry pair
    // (see step 6 comment for why).
    const oldGrandTotal = Number(existing.grand_total);
    const oldCustomerId: number | null = existing.customer_id;

    // 3. Recalculate new totals from new payload (same logic as POST /invoices)
    const isGst = ["gst", "proforma_invoice"].includes(data.invoiceType ?? existing.invoice_type);
    const placeOfSupply = data.placeOfSupply ?? existing.place_of_supply;
    const isInterstate = placeOfSupply !== "Maharashtra";
    let subtotal = 0, totalDiscount = 0, totalTax = 0, cgst = 0, sgst = 0, igst = 0;

    // Liters-per-unit comes from the product master, not the client payload
    // — see comment in the create-invoice route above.
    const productIds = [...new Set(data.items.map((item) => item.productId))];
    const productRows = productIds.length > 0
      ? await db.select({
          id: productsTable.id,
          name: productsTable.name,
          litersPerBox: productsTable.litersPerBox,
          purchasePrice: productsTable.purchasePrice,
          hsnCode: productsTable.hsnCode,
        })
          .from(productsTable)
          .where(and(eq(productsTable.companyId, companyId), inArray(productsTable.id, productIds)))
      : [];
    const productById = new Map(productRows.map((p) => [p.id, p]));
    // Live BOM cost for manufactured items — snapshotted as cost_price below.
    const manufacturingCosts = await loadManufacturingCosts(companyId);
    // Cost as it was when this invoice was first saved, per product. Editing
    // an old bill must not re-price its cost at today's purchase/BOM rate —
    // that made old sales show as losses once the purchase price went up.
    // Only a product newly added in this edit takes today's cost.
    const savedCostByProduct = new Map<number, string>();
    const savedGstByProduct = new Map<number, string>();
    for (const oi of oldItemsRes.rows) {
      if (oi.cost_price != null && !savedCostByProduct.has(oi.product_id)) {
        savedCostByProduct.set(oi.product_id, String(oi.cost_price));
      }
      if (oi.cost_gst_pct != null && !savedGstByProduct.has(oi.product_id)) {
        savedGstByProduct.set(oi.product_id, String(oi.cost_gst_pct));
      }
    }
    const liveGstPcts = await loadCostGstPct(companyId);

    const processedItems = data.items.map((item) => {
      const qty = Number(item.qty);
      const rate = Number(item.rate);
      const discPct = Number(item.discountPct ?? 0);
      const discAmt = Number(item.discountAmt ?? 0);
      const taxPct = isGst ? Number(item.taxPct ?? 0) : 0;
      const cessPct = Number(item.cessPct ?? 0);
      const baseAmt = qty * rate;
      const effectiveDisc = discAmt > 0 ? discAmt : (baseAmt * discPct / 100);
      const taxableAmt = baseAmt - effectiveDisc;
      const taxAmt = taxableAmt * taxPct / 100;
      const cessAmt = taxableAmt * cessPct / 100;
      const amount = taxableAmt + taxAmt + cessAmt;
      subtotal += taxableAmt; totalDiscount += effectiveDisc; totalTax += taxAmt;
      if (isGst) {
        if (isInterstate) igst += taxAmt; else { cgst += taxAmt / 2; sgst += taxAmt / 2; }
      }
      const qtyBoxes = item.qtyBoxes != null ? Number(item.qtyBoxes) : null;
      const litersPerBoxVal = productById.get(item.productId)?.litersPerBox;
      // total_liters = qty × liters-per-unit. Feeds the commission calculation.
      const totalLiters = litersPerBoxVal != null ? qty * Number(litersPerBoxVal) : null;
      // Keep the sale-time cost for products already on the bill; a newly
      // added product gets today's cost (same snapshot as the create route).
      const savedCost = savedCostByProduct.get(item.productId);
      const liveCost = savedCost == null
        ? effectiveUnitCost(item.productId, productById.get(item.productId)?.purchasePrice, manufacturingCosts)
        : null;
      const costPriceVal = savedCost ?? liveCost;
      const costGstPctVal = savedGstByProduct.get(item.productId) ?? String(liveGstPcts.get(item.productId) ?? 0);
      return {
        ...item,
        qty: String(qty), rate: String(rate), mrp: String(item.mrp),
        discountPct: String(discPct), discountAmt: String(effectiveDisc),
        taxPct: String(taxPct), cessPct: String(cessPct),
        netPrice: String(rate - rate * discPct / 100),
        amount: String(amount),
        qtyBoxesVal: qtyBoxes != null ? String(qtyBoxes) : null,
        totalLitersVal: totalLiters != null ? String(totalLiters) : null,
        costPriceVal: costPriceVal != null ? String(costPriceVal) : null,
        costGstPctVal,
      };
    });
    const freight = Number(data.freight ?? existing.freight ?? 0);
    const roundOff = Number(data.roundOff ?? existing.round_off ?? 0);
    const billDiscount = Number(data.billDiscount ?? existing.bill_discount ?? 0);
    const newGrandTotal = subtotal + totalTax + freight + roundOff - billDiscount;
    const amountPaid = Number(existing.amount_paid ?? 0);
    const balanceDue = isQuotationEdit ? 0 : newGrandTotal - amountPaid;

    // 4. Update invoice header + new totals
    const dueDateVal = data.dueDate === undefined
      ? existing.due_date
      : (data.dueDate === null || data.dueDate === "" ? null : new Date(data.dueDate));

    // Resolve salesman_name canonically whenever salesman_id is provided or already
    // set so the admin invoices list stays accurate after edits/reassignment.
    const resolvedSalesmanId: number | null =
      data.salesmanId === undefined ? (existing.salesman_id ?? null) : data.salesmanId;
    let resolvedSalesmanName: string | null = existing.salesman_name ?? null;
    if (data.salesmanId !== undefined) {
      if (resolvedSalesmanId === null) {
        resolvedSalesmanName = null;
      } else {
        const [sm] = await client.query(
          `SELECT name FROM entities WHERE id = $1 AND company_id = $2`,
          [resolvedSalesmanId, companyId]
        ).then((r) => [r.rows[0]]);
        resolvedSalesmanName = sm?.name ?? null;
      }
    } else if (resolvedSalesmanId !== null && !resolvedSalesmanName) {
      // Heal legacy rows that have salesman_id but no name persisted.
      const [sm] = await client.query(
        `SELECT name FROM entities WHERE id = $1 AND company_id = $2`,
        [resolvedSalesmanId, companyId]
      ).then((r) => [r.rows[0]]);
      resolvedSalesmanName = sm?.name ?? null;
    }

    await client.query(
      `UPDATE invoices SET
         invoice_type = $1, invoice_date = $2, due_date = $3, customer_id = $4, customer_name = $5,
         customer_gstin = $6, billing_address = $7, shipping_address = $8, place_of_supply = $9,
         salesman_id = $10, salesman_name = $11, po_number = $12, e_way_bill_no = $13,
         subtotal = $14, total_discount = $15, total_tax = $16, cgst = $17, sgst = $18, igst = $19,
         freight = $20, round_off = $21, bill_discount = $22, grand_total = $23, balance_due = $24, status = $25
       WHERE id = $26 AND company_id = $27`,
      [
        data.invoiceType ?? existing.invoice_type,
        data.invoiceDate ?? existing.invoice_date,
        dueDateVal,
        data.customerId === undefined ? existing.customer_id : data.customerId,
        data.customerName === undefined ? existing.customer_name : data.customerName,
        data.customerGstin === undefined ? existing.customer_gstin : data.customerGstin,
        data.billingAddress === undefined ? existing.billing_address : data.billingAddress,
        data.shippingAddress === undefined ? existing.shipping_address : data.shippingAddress,
        placeOfSupply,
        resolvedSalesmanId,
        resolvedSalesmanName,
        data.poNumber === undefined ? existing.po_number : data.poNumber,
        data.eWayBillNo === undefined ? existing.e_way_bill_no : data.eWayBillNo,
        String(subtotal), String(totalDiscount), String(totalTax),
        String(cgst), String(sgst), String(igst),
        String(freight), String(roundOff), String(billDiscount), String(newGrandTotal), String(balanceDue),
        data.status ?? existing.status,
        invoiceId,
        companyId,
      ]
    );

    // Keep the linked "Discount" expense (if any) in sync with the new amount.
    await syncBillDiscountExpense(
      client, companyId, invoiceId, existing.invoice_no,
      (data.invoiceDate ?? existing.invoice_date) as string, billDiscount, session?.userId ?? null,
    );

    // 5. Insert new line items + outward stock movements (skip stock for quotations)
    for (const item of processedItems) {
      const prodName = productById.get(item.productId)?.name ?? "Unknown";
      await client.query(
        `INSERT INTO invoice_items (company_id, invoice_id, product_id, product_name, hsn_code, description, qty, qty_boxes, total_liters, unit, rate, mrp, discount_pct, discount_amt, tax_pct, cess_pct, net_price, amount, cost_price, cost_gst_pct)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20)`,
        [companyId, invoiceId, item.productId, prodName, productById.get(item.productId)?.hsnCode?.trim() || null, item.description ?? null, item.qty, item.qtyBoxesVal, item.totalLitersVal, item.unit, item.rate, item.mrp, item.discountPct, item.discountAmt, item.taxPct, item.cessPct, item.netPrice, item.amount, item.costPriceVal, item.costGstPctVal]
      );
      if (!isQuotationEdit) {
        await autoManufactureForSale(client, {
          companyId, productId: item.productId, qtyOut: Number(item.qty),
          reason: `sale ${existing.invoice_no} (edited)`, userId: session?.userId ?? 1,
        });
        await client.query(
          `INSERT INTO stock_movements (company_id, product_id, type, quantity, reason, reference_id, reference_type, user_id)
           VALUES ($1, $2, 'outward', $3, $4, $5, 'invoice_edit', $6)`,
          [companyId, item.productId, item.qty, `Invoice ${existing.invoice_no} edit — new qty`, invoiceId, session?.userId ?? 1]
        );
        await client.query(`UPDATE products SET current_stock = current_stock - $1 WHERE id = $2 AND company_id = $3`, [item.qty, item.productId, companyId]);
      }
    }

    // 6. Update customer outstanding + ledger. When the customer hasn't
    // changed (the common case — editing qty/rate/items on the same bill),
    // adjust the invoice's ORIGINAL ledger row in place instead of the old
    // reversal-row + new-row pair, which left two extra lines in the ledger
    // for every single edit. Every later ledger row's own stored running
    // balance also shifts by the same delta, since they're all downstream
    // of this one. Only a genuine customer reassignment (or a quotation
    // becoming/ceasing to be a real invoice) still needs to move the amount
    // across two different entities' histories, which really does require
    // removing it from one ledger and posting fresh on the other.
    const newCustomerId: number | null = data.customerId === undefined ? oldCustomerId : data.customerId;
    const sameCustomerThroughout = !!oldCustomerId && !!newCustomerId && oldCustomerId === newCustomerId && !wasQuotation && !isQuotationEdit;

    if (sameCustomerThroughout) {
      const delta = newGrandTotal - oldGrandTotal;
      await client.query(
        `UPDATE entities SET outstanding_balance = outstanding_balance + $1 WHERE id = $2 AND company_id = $3`,
        [delta, newCustomerId, companyId]
      );
      const existingLedgerRes = await client.query(
        `SELECT id FROM ledger_entries WHERE company_id = $1 AND entity_id = $2 AND type = 'invoice' AND reference_id = $3 ORDER BY id ASC LIMIT 1`,
        [companyId, newCustomerId, invoiceId]
      );
      const existingLedgerRow = existingLedgerRes.rows[0];
      if (existingLedgerRow) {
        await client.query(
          `UPDATE ledger_entries SET debit = $1, description = $2, balance = balance + $3 WHERE id = $4`,
          [newGrandTotal, `Invoice ${existing.invoice_no}`, delta, existingLedgerRow.id]
        );
        await client.query(
          `UPDATE ledger_entries SET balance = balance + $1 WHERE company_id = $2 AND entity_id = $3 AND id > $4`,
          [delta, companyId, newCustomerId, existingLedgerRow.id]
        );
      } else {
        // No prior ledger row for this invoice (e.g. it was a quotation
        // before and this is the first edit since it became a real invoice
        // type) — post fresh since there's nothing to update in place.
        const balRes = await client.query(`SELECT outstanding_balance FROM entities WHERE id = $1 AND company_id = $2`, [newCustomerId, companyId]);
        const newBal = balRes.rows[0]?.outstanding_balance ?? 0;
        await client.query(
          `INSERT INTO ledger_entries (company_id, entity_id, date, description, debit, credit, balance, type, reference_id, reference_no)
           VALUES ($1, $2, NOW(), $3, $4, 0, $5, 'invoice', $6, $7)`,
          [companyId, newCustomerId, `Invoice ${existing.invoice_no}`, newGrandTotal, newBal, invoiceId, existing.invoice_no]
        );
      }
    } else {
      if (oldCustomerId && !wasQuotation) {
        await client.query(
          `UPDATE entities SET outstanding_balance = outstanding_balance - $1 WHERE id = $2 AND company_id = $3`,
          [oldGrandTotal, oldCustomerId, companyId]
        );
        const balRes = await client.query(`SELECT outstanding_balance FROM entities WHERE id = $1 AND company_id = $2`, [oldCustomerId, companyId]);
        const newBal = balRes.rows[0]?.outstanding_balance ?? 0;
        await client.query(
          `INSERT INTO ledger_entries (company_id, entity_id, date, description, debit, credit, balance, type, reference_id, reference_no)
           VALUES ($1, $2, NOW(), $3, 0, $4, $5, 'invoice_edit_reversal', $6, $7)`,
          [companyId, oldCustomerId, `Invoice ${existing.invoice_no} moved to another customer — reversal`, oldGrandTotal, newBal, invoiceId, existing.invoice_no]
        );
      }
      if (newCustomerId && !isQuotationEdit) {
        await client.query(
          `UPDATE entities SET outstanding_balance = outstanding_balance + $1 WHERE id = $2 AND company_id = $3`,
          [newGrandTotal, newCustomerId, companyId]
        );
        const balRes = await client.query(`SELECT outstanding_balance FROM entities WHERE id = $1 AND company_id = $2`, [newCustomerId, companyId]);
        const newBal = balRes.rows[0]?.outstanding_balance ?? 0;
        await client.query(
          `INSERT INTO ledger_entries (company_id, entity_id, date, description, debit, credit, balance, type, reference_id, reference_no)
           VALUES ($1, $2, NOW(), $3, $4, 0, $5, 'invoice_edit', $6, $7)`,
          [companyId, newCustomerId, `Invoice ${existing.invoice_no} (edited)`, newGrandTotal, newBal, invoiceId, existing.invoice_no]
        );
      }
    }

    // Same advance/credit catch-up as on create — an edit can move the bill to
    // a customer who is in credit, or leave the party owing less than its bills.
    if (newCustomerId && !NO_PAY_INVOICE_TYPES.includes(data.invoiceType ?? existing.invoice_type)) {
      await settleExcessInvoiceDues(client, { companyId, customerId: newCustomerId, receiptNo: `ADV-${existing.invoice_no}` });
    }

    // 7. Audit log
    await client.query(
      `INSERT INTO audit_log (company_id, action, description, user_id, user_name, metadata)
       VALUES ($1, 'invoice_edited', $2, $3, $4, $5)`,
      [
        companyId,
        `Invoice ${existing.invoice_no} edited: ₹${oldGrandTotal} → ₹${newGrandTotal.toFixed(2)} (${oldItemsRes.rows.length} → ${processedItems.length} items)`,
        session?.userId ?? 1,
        session?.name ?? "Unknown",
        JSON.stringify({
          invoiceId, invoiceNo: existing.invoice_no,
          oldGrandTotal, newGrandTotal, oldItemCount: oldItemsRes.rows.length, newItemCount: processedItems.length,
          oldCustomerId, newCustomerId,
        }),
      ]
    );

    // Re-check against the price list; an admin's edit clears the flag.
    await applyListRateFlags(client, companyId, invoiceId, session?.role);
    // Commission follows the edited bill (amount, items, salesman).
    await refreshInvoiceCommission(client, companyId, invoiceId);

    await client.query("COMMIT");

    const [fullInv] = await db.select().from(invoicesTable).where(and(eq(invoicesTable.companyId, companyId), eq(invoicesTable.id, invoiceId)));
    const newItems = await withProductHsn(companyId, await db.select().from(invoiceItemsTable).where(and(eq(invoiceItemsTable.companyId, companyId), eq(invoiceItemsTable.invoiceId, invoiceId))));
    const customerBalance = await getCustomerBalanceSnapshot(companyId, invoiceId, fullInv.customerId ?? null);
    const customerMobile = await getCustomerMobile(companyId, fullInv.customerId ?? null);
    res.json(formatInvoice(fullInv, newItems, null, customerBalance, customerMobile));
  } catch (err) {
    await client.query("ROLLBACK");
    logger.error({ err }, "Failed to edit invoice");
    res.status(500).json({ error: "Failed to edit invoice" });
  } finally {
    client.release();
  }
});

// DELETE /invoices/:id  — admin only
router.delete("/invoices/:id", async (req, res): Promise<void> => {
  const session = (req as any).session;
  const companyId = getCompanyId(req);
  if (session?.role !== "admin") {
    res.status(403).json({ error: "Only admins can cancel invoices" });
    return;
  }
  const params = DeleteInvoiceParams.safeParse(req.params);
  if (!params.success) {
    res.status(400).json({ error: params.error.message });
    return;
  }
  const client = await pool.connect();

  try {
    await client.query("BEGIN TRANSACTION ISOLATION LEVEL SERIALIZABLE");

    // Existence check first — distinguish 404 (no such invoice) from 409
    // (exists but already cancelled). Read inside the txn client so it
    // participates in the SERIALIZABLE snapshot.
    const existsRes = await client.query(
      `SELECT id, deleted_at FROM invoices WHERE id = $1 AND company_id = $2`,
      [params.data.id, companyId]
    );
    if (existsRes.rowCount === 0) {
      await client.query("ROLLBACK");
      res.status(404).json({ error: "Invoice not found" });
      return;
    }
    if (existsRes.rows[0].deleted_at) {
      await client.query("ROLLBACK");
      res.status(409).json({ error: "This bill was deleted by Non-GST Data Cleanup. Restore it before cancelling." });
      return;
    }

    // Business policy (per admin request): cancelling an invoice — whether GST
    // or non-GST — does NOT touch inventory. Stock is intentionally left as-is
    // because physical goods have usually already left the premises by the time
    // a bill is voided. The cancellation is recorded in the audit log so the
    // discrepancy is fully traceable.
    //
    // Conditional UPDATE ... RETURNING gives us atomic idempotency: if a
    // concurrent request already flipped the status to 'cancelled', rowCount
    // will be 0 and we respond 409 without double-writing an audit row.
    const updated = await client.query(
      `UPDATE invoices
         SET status = 'cancelled'
       WHERE id = $1 AND company_id = $2 AND status <> 'cancelled'
       RETURNING id, invoice_no, invoice_type, grand_total, customer_id, customer_name`,
      [params.data.id, companyId]
    );
    if (updated.rowCount === 0) {
      await client.query("ROLLBACK");
      res.status(409).json({ error: "Invoice is already cancelled" });
      return;
    }
    // A cancelled bill earns no commission: drop it while pending, or book
    // it back if it was already paid.
    await refreshInvoiceCommission(client, companyId, params.data.id);
    const inv = {
      invoiceNo: updated.rows[0].invoice_no,
      invoiceType: updated.rows[0].invoice_type,
      grandTotal: updated.rows[0].grand_total,
      customerId: updated.rows[0].customer_id,
      customerName: updated.rows[0].customer_name,
    };

    // Reverse the ledger effect — a cancelled invoice must stop counting
    // toward the customer's outstanding balance and Khatabook history, even
    // though the invoice document itself is only soft-deleted (status flip),
    // not removed. Quotations never touched the ledger to begin with (see
    // POST /invoices), so there's nothing to reverse for those. Matches
    // either 'invoice' or 'invoice_edit' — an invoice that was reassigned to
    // a different customer via edit carries the latter type on its current
    // customer's ledger row.
    if (inv.customerId && inv.invoiceType !== "quotation") {
      const ledgerRes = await client.query(
        `SELECT debit FROM ledger_entries
         WHERE company_id = $1 AND entity_id = $2 AND type IN ('invoice', 'invoice_edit') AND reference_id = $3
         ORDER BY id DESC LIMIT 1`,
        [companyId, inv.customerId, params.data.id]
      );
      const debitAmt = Number(ledgerRes.rows[0]?.debit ?? 0);
      if (debitAmt > 0) {
        await client.query(
          `UPDATE entities SET outstanding_balance = outstanding_balance - $1 WHERE id = $2 AND company_id = $3`,
          [debitAmt, inv.customerId, companyId]
        );
        const balRes = await client.query(`SELECT outstanding_balance FROM entities WHERE id = $1 AND company_id = $2`, [inv.customerId, companyId]);
        const newBal = balRes.rows[0]?.outstanding_balance ?? 0;
        await client.query(
          `INSERT INTO ledger_entries (company_id, entity_id, date, description, debit, credit, balance, type, reference_id, reference_no)
           VALUES ($1, $2, NOW(), $3, 0, $4, $5, 'invoice_cancelled', $6, $7)`,
          [companyId, inv.customerId, `Invoice ${inv.invoiceNo} cancelled — reversal`, debitAmt, newBal, params.data.id, inv.invoiceNo]
        );
      }
    }

    // Cancelling the invoice means the discount it carried never really
    // happened either — remove its mirrored "Discount" expense so it stops
    // showing up in reporting.
    await client.query(`DELETE FROM expenses WHERE company_id = $1 AND invoice_id = $2`, [companyId, params.data.id]);

    await client.query(
      `INSERT INTO audit_log (company_id, action, description, user_id, user_name, metadata)
       VALUES ($1, 'invoice_cancelled', $2, $3, $4, $5)`,
      [
        companyId,
        `${inv.invoiceType === "gst" ? "GST" : "Non-GST"} invoice ${inv.invoiceNo} cancelled by admin — stock NOT reversed per policy`,
        session?.userId ?? 1,
        session?.name ?? "Unknown",
        JSON.stringify({
          invoiceId: params.data.id,
          invoiceNo: inv.invoiceNo,
          invoiceType: inv.invoiceType,
          grandTotal: Number(inv.grandTotal),
          customerId: inv.customerId,
          customerName: inv.customerName,
        }),
      ]
    );

    await client.query("COMMIT");
    res.sendStatus(204);
  } catch (err) {
    await client.query("ROLLBACK");
    logger.error({ err }, "Failed to delete invoice");
    res.status(500).json({ error: "Failed to delete invoice" });
  } finally {
    client.release();
  }
});

// DELETE /invoices/:id/permanent — admin only. Genuinely removes the invoice
// row (Recycle Bin's "permanently delete"). Only allowed once an invoice is
// already cancelled (i.e. already in the Recycle Bin) — you can't permanently
// delete a live invoice in one step.
//
// invoice_items cascades automatically (FK onDelete: "cascade"). stock_movements
// and ledger_entries reference the invoice only via a loose reference_id/
// reference_no (no FK) and are deliberately left untouched: the stock/ledger
// effects the invoice already caused are historical fact and must survive
// the invoice document being deleted, per business policy.
router.delete("/invoices/:id/permanent", async (req, res): Promise<void> => {
  const session = (req as any).session;
  const companyId = getCompanyId(req);
  if (session?.role !== "admin") {
    res.status(403).json({ error: "Only admins can permanently delete invoices" });
    return;
  }
  const params = DeleteInvoiceParams.safeParse(req.params);
  if (!params.success) {
    res.status(400).json({ error: params.error.message });
    return;
  }
  const client = await pool.connect();

  try {
    await client.query("BEGIN TRANSACTION ISOLATION LEVEL SERIALIZABLE");

    const existing = await client.query(
      `SELECT id, invoice_no, invoice_type, grand_total, status FROM invoices WHERE id = $1 AND company_id = $2`,
      [params.data.id, companyId]
    );
    if (existing.rowCount === 0) {
      await client.query("ROLLBACK");
      res.status(404).json({ error: "Invoice not found" });
      return;
    }
    const inv = existing.rows[0];
    if (inv.status !== "cancelled") {
      await client.query("ROLLBACK");
      res.status(409).json({ error: "Only a cancelled invoice (in the Recycle Bin) can be permanently deleted" });
      return;
    }

    await client.query(`DELETE FROM invoices WHERE id = $1 AND company_id = $2`, [params.data.id, companyId]);

    await client.query(
      `INSERT INTO audit_log (company_id, action, description, user_id, user_name, metadata)
       VALUES ($1, 'invoice_permanently_deleted', $2, $3, $4, $5)`,
      [
        companyId,
        `${inv.invoice_type === "gst" ? "GST" : "Non-GST"} invoice ${inv.invoice_no} permanently deleted by admin from Recycle Bin — stock/ledger history NOT affected`,
        session?.userId ?? 1,
        session?.name ?? "Unknown",
        JSON.stringify({
          invoiceId: params.data.id,
          invoiceNo: inv.invoice_no,
          invoiceType: inv.invoice_type,
          grandTotal: Number(inv.grand_total),
        }),
      ]
    );

    await client.query("COMMIT");
    res.sendStatus(204);
  } catch (err) {
    await client.query("ROLLBACK");
    logger.error({ err }, "Failed to permanently delete invoice");
    res.status(500).json({ error: "Failed to permanently delete invoice" });
  } finally {
    client.release();
  }
});

// The customer's running ledger balance right after this invoice posted
// (historically accurate even for an old invoice reprinted later, since
// ledger_entries.balance is a snapshot taken at that row, not today's
// current balance) and right before it, derived from that same row's own
// credit/debit. Null for a cash sale (no customerId) or a quotation
// (never touches the ledger).
async function getCustomerBalanceSnapshot(
  companyId: number,
  invoiceId: number,
  customerId: number | null,
): Promise<{ before: number; after: number } | null> {
  if (!customerId) return null;
  const [row] = await db
    .select({ balance: ledgerEntriesTable.balance, credit: ledgerEntriesTable.credit, debit: ledgerEntriesTable.debit })
    .from(ledgerEntriesTable)
    .where(and(
      eq(ledgerEntriesTable.companyId, companyId),
      eq(ledgerEntriesTable.entityId, customerId),
      inArray(ledgerEntriesTable.type, ["invoice", "invoice_edit"]),
      eq(ledgerEntriesTable.referenceId, invoiceId),
    ))
    .orderBy(sql`${ledgerEntriesTable.id} DESC`)
    .limit(1);
  if (!row) return null;
  // balance_after = balance_before + debit - credit, so balance_before =
  // balance_after - debit + credit.
  const after = Number(row.balance);
  const before = after - Number(row.debit) + Number(row.credit);
  return { before, after };
}

// Invoices don't snapshot the customer's mobile number at creation time (only
// name/GSTIN/address), so it's looked up live from the entity — fine for
// display purposes, and means a later change to the customer's number shows
// up on a reprint rather than freezing whatever it was at billing time.
async function getCustomerMobile(companyId: number, customerId: number | null): Promise<string | null> {
  if (!customerId) return null;
  const [row] = await db
    .select({ mobile: entitiesTable.mobile })
    .from(entitiesTable)
    .where(and(eq(entitiesTable.companyId, companyId), eq(entitiesTable.id, customerId)));
  return row?.mobile ?? null;
}

type QuotationLink = { sourceQuotationNo: string | null; convertedInvoiceId: number | null; convertedInvoiceNo: string | null };
const NO_QUOTATION_LINK: QuotationLink = { sourceQuotationNo: null, convertedInvoiceId: null, convertedInvoiceNo: null };

// Convert to Invoice links, both ways: for a quotation, the live (not
// cancelled) invoice made from it; for such an invoice, its quotation's no.
async function loadQuotationLinks(
  companyId: number,
  invs: { id: number; invoiceType: string; sourceQuotationId: number | null }[],
): Promise<(inv: { id: number; sourceQuotationId: number | null }) => QuotationLink> {
  const quotationIds = invs.filter((i) => i.invoiceType === "quotation").map((i) => i.id);
  const sourceIds = [...new Set(invs.map((i) => i.sourceQuotationId).filter((v): v is number => v != null))];
  const [converted, sources] = await Promise.all([
    quotationIds.length > 0
      ? pool.query(
          `SELECT DISTINCT ON (source_quotation_id) source_quotation_id, id, invoice_no
           FROM invoices
           WHERE company_id = $1 AND source_quotation_id = ANY($2::int[]) AND status <> 'cancelled'
           ORDER BY source_quotation_id, id DESC`,
          [companyId, quotationIds],
        )
      : null,
    sourceIds.length > 0
      ? pool.query(`SELECT id, invoice_no FROM invoices WHERE company_id = $1 AND id = ANY($2::int[])`, [companyId, sourceIds])
      : null,
  ]);
  const convertedByQuotation = new Map<number, { id: number; invoiceNo: string }>(
    (converted?.rows ?? []).map((r) => [r.source_quotation_id, { id: r.id, invoiceNo: r.invoice_no }]),
  );
  const quotationNoById = new Map<number, string>((sources?.rows ?? []).map((r) => [r.id, r.invoice_no]));
  return (inv) => {
    const c = convertedByQuotation.get(inv.id);
    return {
      sourceQuotationNo: inv.sourceQuotationId != null ? quotationNoById.get(inv.sourceQuotationId) ?? null : null,
      convertedInvoiceId: c?.id ?? null,
      convertedInvoiceNo: c?.invoiceNo ?? null,
    };
  };
}

// Bills saved before the HSN was copied onto each line have it empty — show
// the item's HSN from Inventory instead (same rule as the GSTR-1 report).
async function withProductHsn<T extends { productId: number | null; hsnCode: string | null }>(companyId: number, items: T[]): Promise<T[]> {
  const missing = [...new Set(items.filter((i) => !i.hsnCode?.trim() && i.productId != null).map((i) => i.productId as number))];
  if (missing.length === 0) return items;
  const rows = await db
    .select({ id: productsTable.id, hsnCode: productsTable.hsnCode })
    .from(productsTable)
    .where(and(eq(productsTable.companyId, companyId), inArray(productsTable.id, missing)));
  const hsnById = new Map(rows.map((r) => [r.id, r.hsnCode?.trim() || null]));
  return items.map((i) => (!i.hsnCode?.trim() && i.productId != null ? { ...i, hsnCode: hsnById.get(i.productId) ?? null } : i));
}

function formatInvoice(
  inv: any,
  items: any[],
  createdByName: string | null = null,
  customerBalance: { before: number; after: number } | null = null,
  customerMobile: string | null = null,
  quotationLink: QuotationLink = NO_QUOTATION_LINK,
) {
  return {
    id: inv.id,
    invoiceNo: inv.invoiceNo,
    invoiceDate: inv.invoiceDate?.toISOString?.() ?? inv.invoiceDate,
    dueDate: inv.dueDate ? (inv.dueDate?.toISOString?.() ?? inv.dueDate) : null,
    invoiceType: inv.invoiceType,
    customerId: inv.customerId ?? null,
    customerName: inv.customerName ?? null,
    customerMobile,
    customerGstin: inv.customerGstin ?? null,
    billingAddress: inv.billingAddress ?? null,
    shippingAddress: inv.shippingAddress ?? null,
    placeOfSupply: inv.placeOfSupply,
    salesmanId: inv.salesmanId ?? null,
    salesmanName: inv.salesmanName ?? null,
    createdByName,
    poNumber: inv.poNumber ?? null,
    eWayBillNo: inv.eWayBillNo ?? null,
    customerBalanceBefore: customerBalance?.before ?? null,
    customerBalanceAfter: customerBalance?.after ?? null,
    subtotal: Number(inv.subtotal),
    totalDiscount: Number(inv.totalDiscount),
    totalTax: Number(inv.totalTax),
    cgst: Number(inv.cgst),
    sgst: Number(inv.sgst),
    igst: Number(inv.igst),
    freight: Number(inv.freight),
    roundOff: Number(inv.roundOff),
    billDiscount: Number(inv.billDiscount ?? 0),
    grandTotal: Number(inv.grandTotal),
    amountPaid: Number(inv.amountPaid),
    balanceDue: Number(inv.balanceDue),
    status: inv.status,
    belowListRate: Boolean(inv.belowListRate),
    sourceQuotationId: inv.sourceQuotationId ?? null,
    ...quotationLink,
    deletedAt: inv.deletedAt ? (inv.deletedAt?.toISOString?.() ?? inv.deletedAt) : null,
    items: items.map(formatItem),
    createdAt: inv.createdAt?.toISOString?.() ?? inv.createdAt,
  };
}

function formatItem(i: any) {
  return {
    id: i.id,
    invoiceId: i.invoiceId,
    productId: i.productId,
    productName: i.productName,
    hsnCode: i.hsnCode ?? null,
    description: i.description ?? null,
    qty: Number(i.qty),
    qtyBoxes: i.qtyBoxes != null ? Number(i.qtyBoxes) : null,
    totalLiters: i.totalLiters != null ? Number(i.totalLiters) : null,
    unit: i.unit,
    rate: Number(i.rate),
    mrp: Number(i.mrp),
    discountPct: Number(i.discountPct),
    discountAmt: Number(i.discountAmt),
    taxPct: Number(i.taxPct),
    cessPct: Number(i.cessPct),
    netPrice: Number(i.netPrice),
    amount: Number(i.amount),
    costPrice: i.costPrice != null ? Number(i.costPrice) : null,
    costGstPct: i.costGstPct != null ? Number(i.costGstPct) : null,
    listRate: i.listRate != null ? Number(i.listRate) : null,
  };
}

export default router;
