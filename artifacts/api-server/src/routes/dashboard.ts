import { Router, type IRouter } from "express";
import { sql, eq, isNotNull, isNull, and, ilike, or } from "drizzle-orm";
import { pool } from "@workspace/db";
import {
  invoicesTable,
  productsTable,
  entitiesTable,
} from "@workspace/db";
import { db } from "@workspace/db";
import { getCompanyId } from "../lib/tenant";
import { buildProductImageUrl } from "../lib/product-image";

const router: IRouter = Router();

async function queryOne(text: string, params: any[] = []): Promise<any> {
  const result = await pool.query(text, params);
  return result.rows[0] ?? {};
}

async function queryMany(text: string, params: any[] = []): Promise<any[]> {
  const result = await pool.query(text, params);
  return result.rows;
}

// Real sales only — quotations, proforma, sale orders and delivery challans
// aren't revenue. Months are taken in IST, not the server's UTC clock.
const SALE_TYPES_FILTER = `invoice_type NOT IN ('quotation', 'proforma_invoice', 'sale_order', 'delivery_challan')`;
const IST_DATE = `(invoice_date AT TIME ZONE 'Asia/Kolkata')::date`;
const IST_TODAY = `(NOW() AT TIME ZONE 'Asia/Kolkata')::date`;

// GET /dashboard/summary
router.get("/dashboard/summary", async (req, res): Promise<void> => {
  const companyId = getCompanyId(req);

  const [salesRow, outstandingRow, lowStockRow, pendingRow, workloadRow, productsRow, customersRow] = await Promise.all([
    queryOne(
      `SELECT COALESCE(SUM(grand_total), 0) as total, COUNT(*) as count
       FROM invoices
       WHERE company_id = $1
         AND ${IST_DATE} >= date_trunc('month', ${IST_TODAY})::date
         AND ${IST_DATE} <= ${IST_TODAY}
         AND status = 'saved' AND ${SALE_TYPES_FILTER}`,
      [companyId]
    ),
    queryOne(`SELECT COALESCE(SUM(outstanding_balance), 0) as total FROM entities WHERE company_id = $1 AND type = 'customer'`, [companyId]),
    queryOne(`SELECT COUNT(*) as count FROM products WHERE company_id = $1 AND deleted_at IS NULL AND min_stock_threshold IS NOT NULL AND current_stock < min_stock_threshold`, [companyId]),
    queryOne(`SELECT COUNT(*) as count FROM payments WHERE company_id = $1 AND status = 'pending'`, [companyId]),
    queryOne(`SELECT COUNT(*) as count FROM workload_cards WHERE company_id = $1 AND status IN ('pending', 'processing')`, [companyId]),
    queryOne(`SELECT COUNT(*) as count FROM products WHERE company_id = $1 AND deleted_at IS NULL AND current_stock > 0`, [companyId]),
    queryOne(`SELECT COUNT(*) as count FROM entities WHERE company_id = $1 AND type = 'customer'`, [companyId]),
  ]);

  res.json({
    totalSalesThisMonth: Number(salesRow.total ?? 0),
    invoicesThisMonth: Number(salesRow.count ?? 0),
    totalOutstanding: Number(outstandingRow.total ?? 0),
    lowStockCount: Number(lowStockRow.count ?? 0),
    pendingPayments: Number(pendingRow.count ?? 0),
    activeWorkloadCards: Number(workloadRow.count ?? 0),
    totalProductsInStock: Number(productsRow.count ?? 0),
    totalCustomers: Number(customersRow.count ?? 0),
  });
});

// GET /dashboard/sales-compare (admin) — this month's sales so far against
// last month: the same days of last month (1st → today's date, for a fair
// like-for-like), and last month in full. Loaded only when the admin taps
// the Sales This Month card.
router.get("/dashboard/sales-compare", async (req, res): Promise<void> => {
  const role = (req as any).session?.role;
  if (role !== "admin" && role !== "super_admin") {
    res.status(403).json({ error: "Admin only" });
    return;
  }
  const companyId = getCompanyId(req);
  const row = await queryOne(
    `WITH b AS (
       SELECT ${IST_TODAY} AS today,
              date_trunc('month', ${IST_TODAY})::date AS ms,
              (date_trunc('month', ${IST_TODAY}) - INTERVAL '1 month')::date AS lms
     ), x AS (
       SELECT ${IST_DATE} AS dt, grand_total
       FROM invoices
       WHERE company_id = $1 AND status = 'saved' AND ${SALE_TYPES_FILTER}
         AND invoice_date >= NOW() - INTERVAL '75 days'
     )
     SELECT
       COALESCE(SUM(grand_total) FILTER (WHERE dt >= b.ms AND dt <= b.today), 0) AS this_month,
       COUNT(*) FILTER (WHERE dt >= b.ms AND dt <= b.today) AS this_month_count,
       COALESCE(SUM(grand_total) FILTER (WHERE dt >= b.lms AND dt < b.ms AND dt <= b.lms + (b.today - b.ms)), 0) AS last_same_days,
       COALESCE(SUM(grand_total) FILTER (WHERE dt >= b.lms AND dt < b.ms), 0) AS last_month,
       COUNT(*) FILTER (WHERE dt >= b.lms AND dt < b.ms) AS last_month_count,
       MAX(b.today) AS today
     FROM b LEFT JOIN x ON TRUE`,
    [companyId],
  );
  const thisMonth = Number(row.this_month ?? 0);
  const lastSameDays = Number(row.last_same_days ?? 0);
  res.json({
    thisMonth,
    thisMonthCount: Number(row.this_month_count ?? 0),
    lastMonthSameDays: lastSameDays,
    lastMonth: Number(row.last_month ?? 0),
    lastMonthCount: Number(row.last_month_count ?? 0),
    // null when last month had no sales in the same days (no base to compare)
    changePct: lastSameDays > 0 ? Math.round(((thisMonth - lastSameDays) / lastSameDays) * 1000) / 10 : null,
  });
});

// GET /dashboard/capital (admin only)
router.get("/dashboard/capital", async (req, res): Promise<void> => {
  const role = (req as any).session?.role;
  if (role !== "admin") {
    res.status(403).json({ error: "Admin only" });
    return;
  }

  const companyId = getCompanyId(req);

  const [invRow, readyRow, recvRow, cashRow, payRow, expRow] = await Promise.all([
    queryOne(
      `SELECT COALESCE(SUM(current_stock * purchase_price), 0) AS v
       FROM products
       WHERE company_id = $1 AND deleted_at IS NULL`,
      [companyId]
    ),
    // Assemble immediately debits raw-material stock but stages the finished
    // output in ready_material_batches rather than crediting products.current_stock
    // (see POST /manufacturing/assemble) — it only becomes real stock at dispatch.
    // Without this, capital would dip by the consumed raw-material cost the
    // moment a batch is assembled and only "recover" it once dispatched, even
    // though nothing was actually lost — the value is just sitting as finished
    // goods awaiting dispatch instead of as raw material.
    queryOne(
      `SELECT COALESCE(SUM(rmb.qty * p.purchase_price), 0) AS v
       FROM ready_material_batches rmb
       JOIN products p ON p.id = rmb.product_id AND p.company_id = rmb.company_id
       WHERE rmb.company_id = $1 AND rmb.status = 'ready' AND p.deleted_at IS NULL`,
      [companyId]
    ),
    queryOne(
      `SELECT COALESCE(SUM(outstanding_balance), 0) AS v
       FROM entities
       WHERE company_id = $1 AND type = 'customer' AND outstanding_balance > 0`,
      [companyId]
    ),
    queryOne(
      `SELECT COALESCE(SUM(current_balance), 0) AS v
       FROM accounts
       WHERE company_id = $1 AND COALESCE(is_active, true) = true`,
      [companyId]
    ),
    queryOne(
      `SELECT COALESCE(SUM(outstanding_balance), 0) AS v
       FROM entities
       WHERE company_id = $1 AND type = 'vendor' AND outstanding_balance > 0`,
      [companyId]
    ),
    queryOne(
      `SELECT COALESCE(SUM(amount), 0) AS v FROM expenses WHERE company_id = $1`,
      [companyId]
    ),
  ]);

  const inventoryValue = Number(invRow.v ?? 0) + Number(readyRow.v ?? 0);
  const receivable = Number(recvRow.v ?? 0);
  const cashInAccounts = Number(cashRow.v ?? 0);
  const payable = Number(payRow.v ?? 0);
  const expenses = Number(expRow.v ?? 0);
  // Expenses is subtracted here by deliberate choice, even though every
  // expense (see POST /expenses) already debits an `accounts` row and so
  // already lowers `cashInAccounts` — this double-counts each rupee spent
  // (once as a Cash drop, once as an Expenses drop). That double-count was
  // treated as a bug and removed on 2026-09-12, then explicitly asked for
  // again — don't "fix" this back without checking first.
  const capital = inventoryValue + receivable + cashInAccounts - payable - expenses;
  const capitalK = capital / 1000;

  const today = new Date();
  const todayStr = today.toISOString().slice(0, 10);
  // Upsert today's snapshot (so growth is computable tomorrow)
  await pool.query(
    `INSERT INTO capital_snapshots
       (company_id, snapshot_date, inventory_value, receivable, cash_in_accounts, payable, expenses, capital, captured_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, NOW())
     ON CONFLICT (company_id, snapshot_date) DO UPDATE SET
       inventory_value = EXCLUDED.inventory_value,
       receivable = EXCLUDED.receivable,
       cash_in_accounts = EXCLUDED.cash_in_accounts,
       payable = EXCLUDED.payable,
       expenses = EXCLUDED.expenses,
       capital = EXCLUDED.capital,
       captured_at = NOW()`,
    [companyId, todayStr, inventoryValue, receivable, cashInAccounts, payable, expenses, capital]
  );

  // Look up most recent prior snapshot (yesterday preferred, else latest before today)
  const prevRow = await queryOne(
    `SELECT snapshot_date, capital, inventory_value, receivable, cash_in_accounts, payable, expenses
     FROM capital_snapshots
     WHERE company_id = $1 AND snapshot_date < $2
     ORDER BY snapshot_date DESC
     LIMIT 1`,
    [companyId, todayStr]
  );

  const previousCapital = prevRow?.capital != null ? Number(prevRow.capital) : null;
  const previousCapitalK = previousCapital != null ? previousCapital / 1000 : null;
  const previousDate = prevRow?.snapshot_date
    ? (prevRow.snapshot_date instanceof Date
        ? prevRow.snapshot_date.toISOString().slice(0, 10)
        : String(prevRow.snapshot_date))
    : null;
  const growth = previousCapital != null ? capital - previousCapital : null;
  const growthK = previousCapitalK != null ? capitalK - previousCapitalK : null;

  // Per-component change since the previous snapshot, so "Growth" can explain
  // itself instead of just showing one number — same sign convention as the
  // Capital card's own breakdown (inventory/receivable/cash grow capital,
  // payable/expenses shrink it).
  const growthBreakdown = prevRow
    ? [
        { label: "Inventory", change: inventoryValue - Number(prevRow.inventory_value ?? 0) },
        { label: "Receivable", change: receivable - Number(prevRow.receivable ?? 0) },
        { label: "Cash", change: cashInAccounts - Number(prevRow.cash_in_accounts ?? 0) },
        { label: "Supplier Balance", change: -(payable - Number(prevRow.payable ?? 0)) },
        { label: "Expenses", change: -(expenses - Number(prevRow.expenses ?? 0)) },
      ]
    : null;

  res.json({
    snapshotDate: todayStr,
    inventoryValue,
    receivable,
    cashInAccounts,
    payable,
    expenses,
    capital,
    capitalK,
    previousCapital,
    previousCapitalK,
    previousDate,
    growth,
    growthK,
    growthBreakdown,
  });
});

// GET /dashboard/recent-invoices
router.get("/dashboard/recent-invoices", async (req, res): Promise<void> => {
  const companyId = getCompanyId(req);
  const rows = await queryMany(
    `SELECT id, invoice_no, invoice_date, customer_name, grand_total, status
     FROM invoices WHERE company_id = $1 AND status = 'saved' AND deleted_at IS NULL ORDER BY created_at DESC LIMIT 10`,
    [companyId]
  );

  res.json(rows.map((r) => ({
    id: r.id,
    invoiceNo: r.invoice_no,
    invoiceDate: r.invoice_date ? new Date(r.invoice_date).toISOString() : null,
    customerName: r.customer_name ?? null,
    grandTotal: Number(r.grand_total),
    status: r.status,
  })));
});

// GET /dashboard/low-stock
router.get("/dashboard/low-stock", async (req, res): Promise<void> => {
  const companyId = getCompanyId(req);
  const products = await db
    .select()
    .from(productsTable)
    .where(
      and(
        eq(productsTable.companyId, companyId),
        isNull(productsTable.deletedAt),
        isNotNull(productsTable.minStockThreshold),
        sql`${productsTable.currentStock} < ${productsTable.minStockThreshold}`
      )
    )
    .orderBy(productsTable.currentStock)
    .limit(100);

  res.json(products.map((p) => ({
    id: p.id,
    name: p.name,
    currentStock: Number(p.currentStock),
    minStockThreshold: Number(p.minStockThreshold),
    unit: p.unit,
    // Lets the dashboard split this list into finished products vs raw
    // materials (packaging, base oils) without a second /products round-trip.
    notForSale: p.notForSale,
    addForManufacturing: p.addForManufacturing,
  })));
});

// GET /dashboard/top-products
router.get("/dashboard/top-products", async (req, res): Promise<void> => {
  const companyId = getCompanyId(req);
  const rows = await queryMany(
    `SELECT
       ii.product_id as "productId",
       ii.product_name as "productName",
       SUM(ii.qty) as "totalQtySold",
       SUM(ii.amount) as "totalRevenue"
     FROM invoice_items ii
     JOIN invoices i ON i.id = ii.invoice_id
     WHERE i.company_id = $1 AND i.status = 'saved' AND ${SALE_TYPES_FILTER}
     GROUP BY ii.product_id, ii.product_name
     ORDER BY "totalRevenue" DESC
     LIMIT 10`,
    [companyId]
  );

  res.json(rows.map((r) => ({
    productId: Number(r.productId),
    productName: r.productName,
    totalQtySold: Number(r.totalQtySold),
    totalRevenue: Number(r.totalRevenue),
  })));
});

// GET /dashboard/sales-trend — last 10 days, daily totals
router.get("/dashboard/sales-trend", async (req, res): Promise<void> => {
  const companyId = getCompanyId(req);
  const rows = await queryMany(
    `WITH days AS (
       SELECT (CURRENT_DATE - (n || ' days')::interval)::date AS d
       FROM generate_series(0, 9) AS n
     )
     SELECT
       to_char(days.d, 'YYYY-MM-DD') AS "date",
       EXTRACT(DAY FROM days.d)::int AS day,
       EXTRACT(MONTH FROM days.d)::int AS month,
       EXTRACT(YEAR FROM days.d)::int AS year,
       COALESCE(SUM(i.grand_total), 0) AS "totalSales",
       COALESCE(COUNT(i.id), 0) AS "invoiceCount"
     FROM days
     LEFT JOIN invoices i
       ON i.invoice_date::date = days.d AND i.status = 'saved' AND i.company_id = $1 AND ${SALE_TYPES_FILTER}
     GROUP BY days.d
     ORDER BY days.d ASC`,
    [companyId]
  );

  res.json(rows.map((r) => ({
    date: r.date,
    day: Number(r.day),
    month: Number(r.month),
    year: Number(r.year),
    totalSales: Number(r.totalSales),
    invoiceCount: Number(r.invoiceCount),
  })));
});

// GET /dashboard/liters-sold (admin only) — total liters sold today, this
// calendar month, and last calendar month (for month-over-month growth),
// combining every product regardless of volume_unit (liter or kg) since
// invoice_items.total_liters already holds the unit-agnostic figure.
router.get("/dashboard/liters-sold", async (req, res): Promise<void> => {
  const role = (req as any).session?.role;
  if (role !== "admin") {
    res.status(403).json({ error: "Admin only" });
    return;
  }

  const companyId = getCompanyId(req);
  const row = await queryOne(
    `SELECT
       COALESCE(SUM(CASE WHEN i.invoice_date::date = CURRENT_DATE
         THEN ii.total_liters ELSE 0 END), 0) AS today,
       COALESCE(SUM(CASE WHEN to_char(i.invoice_date, 'YYYY-MM') = to_char(CURRENT_DATE, 'YYYY-MM')
         THEN ii.total_liters ELSE 0 END), 0) AS "thisMonth",
       COALESCE(SUM(CASE WHEN to_char(i.invoice_date, 'YYYY-MM') = to_char(CURRENT_DATE - INTERVAL '1 month', 'YYYY-MM')
         THEN ii.total_liters ELSE 0 END), 0) AS "lastMonth"
     FROM invoice_items ii
     JOIN invoices i ON i.id = ii.invoice_id
     WHERE i.company_id = $1 AND i.status = 'saved' AND ${SALE_TYPES_FILTER}`,
    [companyId]
  );

  res.json({
    today: Number(row.today ?? 0),
    thisMonth: Number(row.thisMonth ?? 0),
    lastMonth: Number(row.lastMonth ?? 0),
  });
});

// GET /dashboard/liters-balance (admin only) — all-time liters bought vs
// sold, for the dashboard's purchased-vs-sold ring. Purchased liters aren't
// stored on purchase_items, so they're derived the same way sales are:
// qty x liters-per-unit (products.liters_per_box, despite the name).
router.get("/dashboard/liters-balance", async (req, res): Promise<void> => {
  const role = (req as any).session?.role;
  if (role !== "admin") {
    res.status(403).json({ error: "Admin only" });
    return;
  }

  const companyId = getCompanyId(req);
  const [soldRow, purchasedRow] = await Promise.all([
    queryOne(
      `SELECT COALESCE(SUM(ii.total_liters), 0) AS liters
       FROM invoice_items ii
       JOIN invoices i ON i.id = ii.invoice_id
       WHERE i.company_id = $1 AND i.status = 'saved' AND ${SALE_TYPES_FILTER}`,
      [companyId]
    ),
    queryOne(
      `SELECT COALESCE(SUM(pi.qty * COALESCE(p.liters_per_box, 0)), 0) AS liters
       FROM purchase_items pi
       JOIN purchases pu ON pu.id = pi.purchase_id
       JOIN products p ON p.id = pi.product_id
       WHERE pi.company_id = $1 AND pu.status <> 'cancelled'`,
      [companyId]
    ),
  ]);

  res.json({
    purchased: Number(purchasedRow.liters ?? 0),
    sold: Number(soldRow.liters ?? 0),
  });
});

const STOCK_BREAKDOWN_GROUP_COLUMN: Record<string, string> = {
  brand: "p.brand",
  category: "p.\"group\"",
};

// GET /dashboard/stock-breakdown?by=brand|category|product (admin only) —
// current stock VALUE (current_stock x purchase_price), grouped by the
// requested dimension. Value rather than raw quantity, since quantity units
// differ across products/brands (liters vs boxes vs qty) and wouldn't sum
// meaningfully in a single pie. Sorted descending, capped at the top 5 plus
// a single "Other" bucket so the pie chart never exceeds ~6 slices (dataviz
// guidance: part-to-whole at a glance only reads up to ~6 segments).
router.get("/dashboard/stock-breakdown", async (req, res): Promise<void> => {
  const role = (req as any).session?.role;
  if (role !== "admin") {
    res.status(403).json({ error: "Admin only" });
    return;
  }

  const by = String(req.query.by ?? "");
  if (by !== "brand" && by !== "category" && by !== "product") {
    res.status(400).json({ error: 'Invalid "by" value — expected brand, category, or product' });
    return;
  }

  const companyId = getCompanyId(req);
  const groupCol = STOCK_BREAKDOWN_GROUP_COLUMN[by];
  const rows = groupCol
    ? await queryMany(
        `SELECT ${groupCol} AS label, SUM(p.current_stock * p.purchase_price) AS value
         FROM products p
         WHERE p.company_id = $1 AND p.deleted_at IS NULL AND p.not_for_sale = false AND p.current_stock > 0
         GROUP BY ${groupCol}
         ORDER BY value DESC`,
        [companyId]
      )
    : await queryMany(
        `SELECT p.name AS label, (p.current_stock * p.purchase_price) AS value
         FROM products p
         WHERE p.company_id = $1 AND p.deleted_at IS NULL AND p.not_for_sale = false AND p.current_stock > 0
         ORDER BY value DESC`,
        [companyId]
      );

  const parsed = rows.map((r) => ({ label: r.label as string, value: Number(r.value) }));
  const totalValue = parsed.reduce((sum, r) => sum + r.value, 0);

  const TOP_N = 5;
  const top = parsed.slice(0, TOP_N);
  const rest = parsed.slice(TOP_N);
  const items = [...top];
  if (rest.length > 0) {
    items.push({ label: "Other", value: rest.reduce((sum, r) => sum + r.value, 0) });
  }

  res.json({ by, items, totalValue });
});

// GET /dashboard/finance-overview (admin only) — all-time Total Purchase /
// Total Sale / Due (customer outstanding), for the optional "Purchase vs
// Sale vs Due" pie in Settings > Dashboard. Sale excludes quotations (never
// real revenue) and cancelled invoices; Purchase excludes cancelled
// purchases; Due mirrors /dashboard/summary's totalOutstanding.
router.get("/dashboard/finance-overview", async (req, res): Promise<void> => {
  const role = (req as any).session?.role;
  if (role !== "admin") {
    res.status(403).json({ error: "Admin only" });
    return;
  }

  const companyId = getCompanyId(req);
  const [purchaseRow, saleRow, dueRow] = await Promise.all([
    queryOne(`SELECT COALESCE(SUM(grand_total), 0) AS total FROM purchases WHERE company_id = $1 AND status != 'cancelled'`, [companyId]),
    queryOne(`SELECT COALESCE(SUM(grand_total), 0) AS total FROM invoices WHERE company_id = $1 AND status = 'saved' AND ${SALE_TYPES_FILTER}`, [companyId]),
    queryOne(`SELECT COALESCE(SUM(outstanding_balance), 0) AS total FROM entities WHERE company_id = $1 AND type = 'customer'`, [companyId]),
  ]);

  const items = [
    { label: "Total Purchase", value: Number(purchaseRow.total ?? 0) },
    { label: "Total Sale", value: Number(saleRow.total ?? 0) },
    { label: "Due", value: Number(dueRow.total ?? 0) },
  ];
  const totalValue = items.reduce((sum, i) => sum + i.value, 0);

  res.json({ items, totalValue });
});

// GET /dashboard/receivable-payable (admin/accountant, same as Khatabook) —
// what the market owes the business and what the business owes the market,
// summed over every party exactly the way Khatabook's two tabs show it. A
// positive customer balance is money to receive and a positive vendor balance
// is money to pay (purchases.ts: "we owe them"); a negative balance on either
// side is an advance and counts on the opposite side.
router.get("/dashboard/receivable-payable", async (req, res): Promise<void> => {
  const role = (req as any).session?.role;
  if (role !== "admin" && role !== "accountant") {
    res.status(403).json({ error: "Forbidden" });
    return;
  }
  const companyId = getCompanyId(req);
  const row = await queryOne(
    `SELECT
       COALESCE(SUM(CASE WHEN type = 'customer' AND outstanding_balance > 0 THEN outstanding_balance
                         WHEN type = 'vendor' AND outstanding_balance < 0 THEN -outstanding_balance END), 0) AS receivable,
       COALESCE(SUM(CASE WHEN type = 'vendor' AND outstanding_balance > 0 THEN outstanding_balance
                         WHEN type = 'customer' AND outstanding_balance < 0 THEN -outstanding_balance END), 0) AS payable,
       COUNT(*) FILTER (WHERE (type = 'customer' AND outstanding_balance > 0) OR (type = 'vendor' AND outstanding_balance < 0))::int AS receivable_parties,
       COUNT(*) FILTER (WHERE (type = 'vendor' AND outstanding_balance > 0) OR (type = 'customer' AND outstanding_balance < 0))::int AS payable_parties
     FROM entities
     WHERE company_id = $1 AND type IN ('customer', 'vendor')`,
    [companyId],
  );
  res.json({
    receivable: Number(row.receivable ?? 0),
    payable: Number(row.payable ?? 0),
    receivableParties: Number(row.receivable_parties ?? 0),
    payableParties: Number(row.payable_parties ?? 0),
  });
});

// GET /dashboard/overdue-customers?days=15
// Customers whose money has been pending longer than `days`. A customer's
// Khatabook balance is matched against their sale bills newest-first (the
// usual "payments clear the oldest bill" rule), so payments taken on account
// in Khatabook count too. Whatever part of the balance isn't covered by bills
// from the last `days` days is overdue; a balance bigger than all bills is
// opening balance, which is old by definition.
router.get("/dashboard/overdue-customers", async (req, res): Promise<void> => {
  const role = (req as any).session?.role;
  if (role !== "admin" && role !== "accountant") {
    res.status(403).json({ error: "Forbidden" });
    return;
  }
  const companyId = getCompanyId(req);
  const days = Math.min(365, Math.max(1, Math.floor(Number(req.query.days) || 15)));
  const rows = await queryMany(
    `WITH c AS (
       SELECT id, name, mobile, outstanding_balance AS bal
       FROM entities
       WHERE company_id = $1 AND type = 'customer' AND outstanding_balance > 0
     ),
     bills AS (
       SELECT i.customer_id, ${IST_DATE} AS bill_date, i.grand_total AS amt,
              SUM(i.grand_total) OVER (PARTITION BY i.customer_id ORDER BY i.invoice_date DESC, i.id DESC) AS newer_incl
       FROM invoices i JOIN c ON c.id = i.customer_id
       WHERE i.company_id = $1 AND i.deleted_at IS NULL AND i.status NOT IN ('cancelled', 'draft')
         AND ${SALE_TYPES_FILTER} AND i.grand_total > 0
     ),
     -- The unpaid part of each bill: the balance left after newer bills took their share.
     unpaid AS (
       SELECT b.customer_id, b.bill_date, LEAST(b.amt, c.bal - (b.newer_incl - b.amt)) AS due
       FROM bills b JOIN c ON c.id = b.customer_id
       WHERE b.newer_incl - b.amt < c.bal
     )
     SELECT c.id, c.name, c.mobile, c.bal,
            COALESCE(SUM(u.due) FILTER (WHERE u.bill_date >= ${IST_TODAY} - $2::int), 0) AS recent,
            COALESCE(SUM(u.due), 0) AS billed_due,
            to_char(MIN(u.bill_date), 'YYYY-MM-DD') AS oldest_bill,
            ${IST_TODAY} - MIN(u.bill_date) AS oldest_days
     FROM c LEFT JOIN unpaid u ON u.customer_id = c.id
     GROUP BY c.id, c.name, c.mobile, c.bal`,
    [companyId, days],
  );
  const customers = rows
    .map((r) => {
      const balance = Number(r.bal);
      return {
        id: r.id as number,
        name: r.name as string,
        mobile: (r.mobile as string | null) ?? null,
        balance,
        overdue: Math.round((balance - Number(r.recent)) * 100) / 100,
        oldestBillDate: (r.oldest_bill as string | null) ?? null,
        oldestDays: r.oldest_days == null ? null : Number(r.oldest_days),
        hasOpeningBalance: balance - Number(r.billed_due) > 0.005,
      };
    })
    .filter((c) => c.overdue >= 1)
    .sort((a, b) => b.overdue - a.overdue);
  res.json({
    days,
    totalOverdue: Math.round(customers.reduce((s, c) => s + c.overdue, 0) * 100) / 100,
    customers,
  });
});

// GET /reports/ledger
router.get("/reports/ledger", async (req, res): Promise<void> => {
  const role = (req as any).session?.role;
  if (role !== "admin" && role !== "accountant") {
    res.status(403).json({ error: "Forbidden" });
    return;
  }
  const companyId = getCompanyId(req);
  const { entityId, from, to } = req.query as any;

  let text = `SELECT * FROM ledger_entries WHERE company_id = $1`;
  const params: any[] = [companyId];

  if (entityId) {
    params.push(Number(entityId));
    text += ` AND entity_id = $${params.length}`;
  }
  if (from) {
    params.push(new Date(from));
    text += ` AND date >= $${params.length}`;
  }
  if (to) {
    const d = new Date(to); d.setHours(23, 59, 59, 999);
    params.push(d);
    text += ` AND date <= $${params.length}`;
  }

  text += ` ORDER BY date DESC LIMIT 1000`;

  const rows = await queryMany(text, params);

  res.json(rows.map((e) => ({
    id: e.id,
    date: new Date(e.date).toISOString(),
    description: e.description,
    debit: Number(e.debit),
    credit: Number(e.credit),
    balance: Number(e.balance),
    type: e.type,
    referenceId: e.reference_id ?? null,
    referenceNo: e.reference_no ?? null,
  })));
});

// GET /reports/audit-log
router.get("/reports/audit-log", async (req, res): Promise<void> => {
  const role = (req as any).session?.role;
  if (role !== "admin" && role !== "accountant") {
    res.status(403).json({ error: "Forbidden" });
    return;
  }
  const companyId = getCompanyId(req);
  const rows = await queryMany(
    `SELECT * FROM audit_log WHERE company_id = $1 ORDER BY created_at DESC LIMIT 1000`,
    [companyId]
  );

  res.json(rows.map((e) => ({
    id: e.id,
    action: e.action,
    description: e.description ?? null,
    userId: e.user_id,
    userName: e.user_name ?? null,
    metadata: e.metadata ?? null,
    createdAt: new Date(e.created_at).toISOString(),
  })));
});

// GET /search
router.get("/search", async (req, res): Promise<void> => {
  const q = String(req.query.q ?? "").trim();
  if (!q) {
    res.json({ products: [], entities: [], invoices: [] });
    return;
  }

  const companyId = getCompanyId(req);
  const pattern = `%${q}%`;

  const [products, entities, invoices] = await Promise.all([
    db.select().from(productsTable).where(
      and(
        eq(productsTable.companyId, companyId),
        isNull(productsTable.deletedAt),
        or(ilike(productsTable.name, pattern), ilike(productsTable.itemCode, pattern))
      )
    ).limit(5),
    db.select().from(entitiesTable).where(
      and(
        eq(entitiesTable.companyId, companyId),
        or(ilike(entitiesTable.name, pattern), ilike(entitiesTable.mobile, pattern))
      )
    ).limit(5),
    queryMany(
      `SELECT id, invoice_no, invoice_date, customer_name, grand_total, status
       FROM invoices
       WHERE company_id = $1 AND deleted_at IS NULL AND (invoice_no ILIKE $2 OR customer_name ILIKE $2)
       ORDER BY created_at DESC LIMIT 5`,
      [companyId, pattern]
    ),
  ]);

  res.json({
    products: products.map((p) => ({
      id: p.id,
      name: p.name,
      printName: p.printName ?? null,
      group: p.group,
      brand: p.brand,
      itemCode: p.itemCode,
      unit: p.unit,
      purchasePrice: Number(p.purchasePrice),
      retailPrice: Number(p.retailPrice),
      wholesalePrice: Number(p.wholesalePrice),
      mrp: Number(p.mrp),
      minSalePrice: p.minSalePrice != null ? Number(p.minSalePrice) : null,
      currentStock: Number(p.currentStock),
      openingStock: p.openingStock != null ? Number(p.openingStock) : null,
      openingStockValue: p.openingStockValue != null ? Number(p.openingStockValue) : null,
      pricingBasis: p.pricingBasis,
      wholesaleMargin: p.wholesaleMargin != null ? Number(p.wholesaleMargin) : null,
      retailMargin: p.retailMargin != null ? Number(p.retailMargin) : null,
      hsnCode: p.hsnCode ?? null,
      taxRate: p.taxRate != null ? Number(p.taxRate) : null,
      litersPerBox: p.litersPerBox != null ? Number(p.litersPerBox) : null,
      notForSale: p.notForSale,
      addForManufacturing: p.addForManufacturing,
      minStockThreshold: p.minStockThreshold != null ? Number(p.minStockThreshold) : null,
      imageUrl: p.imageUrl ? buildProductImageUrl(p.id, p.updatedAt) : null,
      createdAt: p.createdAt?.toISOString(),
    })),
    entities: entities.map((e) => ({
      id: e.id,
      type: e.type,
      name: e.name,
      mobile: e.mobile,
      gstin: e.gstin ?? null,
      address: e.address ?? null,
      city: e.city ?? null,
      state: e.state ?? null,
      pricingTier: e.pricingTier ?? null,
      outstandingBalance: Number(e.outstandingBalance ?? 0),
      creditLimit: e.creditLimit != null ? Number(e.creditLimit) : null,
      userId: e.userId ?? null,
      createdAt: e.createdAt?.toISOString(),
    })),
    invoices: invoices.map((inv) => ({
      id: inv.id,
      invoiceNo: inv.invoice_no,
      invoiceDate: inv.invoice_date ? new Date(inv.invoice_date).toISOString() : null,
      customerName: inv.customer_name ?? null,
      grandTotal: Number(inv.grand_total),
      status: inv.status,
    })),
  });
});

// GET /dashboard/onboarding — the "Get started" checklist for a new company's
// admin. Every step is worked out from the company's own data, so a step
// ticks itself the moment it's done anywhere in the app.
router.get("/dashboard/onboarding", async (req, res): Promise<void> => {
  const companyId = getCompanyId(req);
  const row = await queryOne(
    `SELECT
       (SELECT config FROM print_settings WHERE company_id = $1) AS print_config,
       (SELECT logo IS NOT NULL AND logo <> '' FROM companies WHERE id = $1) AS has_logo,
       EXISTS (SELECT 1 FROM products WHERE company_id = $1 AND deleted_at IS NULL) AS has_product,
       EXISTS (SELECT 1 FROM entities WHERE company_id = $1 AND type = 'customer') AS has_customer,
       EXISTS (SELECT 1 FROM invoices WHERE company_id = $1 AND deleted_at IS NULL
                 AND invoice_type <> 'quotation') AS has_invoice,
       (SELECT COUNT(*) FROM users WHERE company_id = $1 AND is_active) AS user_count`,
    [companyId],
  );
  const cfg = (row.print_config ?? {}) as Record<string, unknown>;
  const filled = (v: unknown) => typeof v === "string" && v.trim().length > 0;
  res.json({
    details: filled(cfg.addressLine) && filled(cfg.contact),
    logo: !!row.has_logo || filled(cfg.billLogo),
    product: !!row.has_product,
    customer: !!row.has_customer,
    invoice: !!row.has_invoice,
    staff: Number(row.user_count ?? 0) > 1,
  });
});

export default router;
