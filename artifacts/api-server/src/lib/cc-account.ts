import { pool } from "@workspace/db";
import { NO_PAY_INVOICE_TYPES } from "./entity-payment";

// CC (cash credit) account — a bank loan account the shop draws on to pay
// suppliers. Rule: once material bought with CC money is sold and the
// customer has paid, `sweepPct` (default 90%) of that money goes back into
// the CC account.
//
// 1. Which purchases were paid from CC: each supplier's Payment Outs (Cash
//    Book, money + discount) settle that supplier's bills oldest first; the
//    part of a bill settled by a payment from the CC account is its CC share.
// 2. Which sales used that material: FIFO per product, oldest purchase line
//    first (same order as Supplier Settle). A sale line's value is its share
//    of the invoice's grand total, net of returns; it counts as collected in
//    the invoice's paid ratio (a receipt's discount part is not money).
// 3. Due = sweepPct × collected value of CC material − money already put
//    into the CC account (every "in" entry on it: transfers, deposits).
// 4. Where to transfer from: each account owes CC the same share of the
//    customer money that came into it (shouldReturn ÷ all customer money),
//    less what it has already transferred to CC; the due is split in that
//    ratio, capped at what each account holds.

const EPS = 1e-9;
const r2 = (n: number) => (Number.isFinite(n) ? Math.round(n * 100) / 100 : 0);

const RECEIPT_DISCOUNT_SQL = `
  SELECT pa.receipt_no, pa.alloc, p.cash, GREATEST(0, pa.alloc - p.cash) AS discount
    FROM (SELECT receipt_no, SUM(allocated_amount) AS alloc FROM payment_allocations WHERE company_id = $1 GROUP BY receipt_no) pa
    JOIN (SELECT receipt_id, SUM(amount) AS cash FROM payments WHERE company_id = $1 AND status = 'approved' GROUP BY receipt_id) p
      ON p.receipt_id = pa.receipt_no`;

export interface CcConfig {
  accountId: number;
  name: string;
  balance: number;
  creditLimit: number;
  interestRate: number;
  sweepPct: number;
}

export interface CcProductRow {
  productId: number;
  productName: string;
  unit: string;
  soldQty: number;
  soldValue: number;
  collected: number;
  toCc: number;
}

export interface CcSuggestion {
  accountId: number;
  name: string;
  type: string;
  balance: number;
  share: number;
  amount: number;
}

export interface CcReport {
  configured: boolean;
  cc: (CcConfig & { used: number; available: number | null; monthlyInterest: number }) | null;
  candidates: { id: number; name: string; type: string; balance: number }[];
  totals: {
    ccPaidToSuppliers: number;
    soldValue: number;
    collected: number;
    pendingFromCustomers: number;
    stockValue: number;
    shouldReturn: number;
    returned: number;
    due: number;
    suggested: number;
  };
  suggestions: CcSuggestion[];
  products: CcProductRow[];
}

export async function ccConfig(companyId: number): Promise<CcConfig | null> {
  const { rows } = await pool.query(
    `SELECT id, name, current_balance::float8 AS balance, COALESCE(cc_credit_limit, 0)::float8 AS credit_limit,
            COALESCE(cc_interest_rate, 0)::float8 AS interest_rate, COALESCE(cc_sweep_pct, 90)::float8 AS sweep_pct
       FROM accounts WHERE company_id = $1 AND is_cc = true AND is_active = true ORDER BY id LIMIT 1`,
    [companyId],
  );
  const a = rows[0];
  if (!a) return null;
  return {
    accountId: a.id, name: a.name, balance: r2(a.balance), creditLimit: r2(a.credit_limit),
    interestRate: Number(a.interest_rate), sweepPct: Number(a.sweep_pct),
  };
}

export async function buildCcReport(companyId: number): Promise<CcReport> {
  const cfg = await ccConfig(companyId);
  const accountsRes = await pool.query(
    `SELECT id, name, type, current_balance::float8 AS balance FROM accounts
      WHERE company_id = $1 AND is_active = true ORDER BY id`,
    [companyId],
  );
  const candidates = accountsRes.rows
    .filter((a: any) => a.id !== cfg?.accountId)
    .map((a: any) => ({ id: a.id, name: a.name, type: a.type, balance: r2(a.balance) }));
  const emptyTotals = { ccPaidToSuppliers: 0, soldValue: 0, collected: 0, pendingFromCustomers: 0, stockValue: 0, shouldReturn: 0, returned: 0, due: 0, suggested: 0 };
  if (!cfg) return { configured: false, cc: null, candidates, totals: emptyTotals, suggestions: [], products: [] };

  const noPay = NO_PAY_INVOICE_TYPES as string[];
  const [billsRes, vendorPayRes, linesRes, salesRes, productsRes, ccInRes, receiptsRes, sentRes] = await Promise.all([
    pool.query(
      `SELECT id, vendor_id, grand_total::float8 AS total FROM purchases
        WHERE company_id = $1 AND status <> 'cancelled' AND vendor_id IS NOT NULL AND grand_total > 0
        ORDER BY bill_date ASC, id ASC`,
      [companyId],
    ),
    pool.query(
      `SELECT t.party_entity_id AS vendor_id, t.account_id, (t.amount + COALESCE(t.discount, 0))::float8 AS amount
         FROM account_transactions t
         JOIN entities e ON e.id = t.party_entity_id AND e.company_id = t.company_id AND e.type = 'vendor'
        WHERE t.company_id = $1 AND t.direction = 'out'
        ORDER BY t.created_at ASC, t.id ASC`,
      [companyId],
    ),
    pool.query(
      `SELECT pi.purchase_id, pi.product_id, pi.qty::float8 AS qty,
              CASE WHEN t.lines_total > 0 THEN pi.amount * p.grand_total / t.lines_total ELSE pi.amount END::float8 AS line_cost
         FROM purchase_items pi
         JOIN purchases p ON p.id = pi.purchase_id AND p.company_id = pi.company_id
         JOIN (SELECT purchase_id, SUM(amount) AS lines_total FROM purchase_items WHERE company_id = $1 GROUP BY purchase_id) t
           ON t.purchase_id = p.id
        WHERE p.company_id = $1 AND p.status <> 'cancelled' AND p.vendor_id IS NOT NULL AND pi.qty > 0
        ORDER BY p.bill_date ASC, p.id ASC, pi.id ASC`,
      [companyId],
    ),
    pool.query(
      `SELECT ii.product_id,
              (ii.qty - COALESCE(ret.qty, 0))::float8 AS qty,
              CASE WHEN ii.qty > 0 AND t.lines_total > 0
                   THEN ii.amount * i.grand_total / t.lines_total / ii.qty ELSE 0 END::float8 AS unit_value,
              CASE WHEN i.grand_total > 0 THEN LEAST(1, GREATEST(0, (i.amount_paid - COALESCE(disc.discount, 0)) / i.grand_total)) ELSE 1 END::float8 AS paid_ratio
         FROM invoice_items ii
         JOIN invoices i ON i.id = ii.invoice_id AND i.company_id = ii.company_id
         JOIN (SELECT invoice_id, SUM(amount) AS lines_total FROM invoice_items WHERE company_id = $1 GROUP BY invoice_id) t
           ON t.invoice_id = i.id
         LEFT JOIN (
           SELECT sri.invoice_item_id, SUM(sri.qty) AS qty
             FROM sales_return_items sri
             JOIN sales_returns sr ON sr.id = sri.return_id AND sr.company_id = sri.company_id
            WHERE sri.company_id = $1 AND sr.status <> 'cancelled' AND sri.invoice_item_id IS NOT NULL
            GROUP BY sri.invoice_item_id
         ) ret ON ret.invoice_item_id = ii.id
         LEFT JOIN (
           SELECT al.invoice_id, SUM(al.allocated_amount * rd.discount / rd.alloc) AS discount
             FROM payment_allocations al
             JOIN (${RECEIPT_DISCOUNT_SQL}) rd ON rd.receipt_no = al.receipt_no AND rd.discount > 0 AND rd.alloc > 0
            WHERE al.company_id = $1
            GROUP BY al.invoice_id
         ) disc ON disc.invoice_id = i.id
        WHERE i.company_id = $1 AND i.status = 'saved' AND NOT (i.invoice_type = ANY($2::text[]))
          AND ii.qty - COALESCE(ret.qty, 0) > 0
        ORDER BY i.invoice_date ASC, i.id ASC, ii.id ASC`,
      [companyId, noPay],
    ),
    pool.query(`SELECT id, name, unit FROM products WHERE company_id = $1`, [companyId]),
    pool.query(
      `SELECT COALESCE(SUM(amount), 0)::float8 AS amount FROM account_transactions
        WHERE company_id = $1 AND account_id = $2 AND direction = 'in'`,
      [companyId, cfg.accountId],
    ),
    // Customer money by account (where sale money actually lands).
    pool.query(
      `SELECT t.account_id, SUM(t.amount)::float8 AS amount
         FROM account_transactions t
         JOIN entities e ON e.id = t.party_entity_id AND e.company_id = t.company_id AND e.type = 'customer'
        WHERE t.company_id = $1 AND t.direction = 'in' AND t.account_id <> $2
        GROUP BY t.account_id`,
      [companyId, cfg.accountId],
    ),
    // Already sent to CC from each account: a transfer writes its out row
    // and then its in row (next id).
    pool.query(
      `SELECT o.account_id, SUM(o.amount)::float8 AS amount
         FROM account_transactions o
         JOIN account_transactions i ON i.id = o.id + 1 AND i.company_id = o.company_id
        WHERE o.company_id = $1 AND o.direction = 'out' AND o.receipt_no LIKE 'TRF-OUT-%'
          AND i.account_id = $2 AND i.direction = 'in' AND i.receipt_no LIKE 'TRF-IN-%'
        GROUP BY o.account_id`,
      [companyId, cfg.accountId],
    ),
  ]);

  // 1. CC share of each bill: pour each supplier's payments over their bills, oldest first.
  const billsByVendor = new Map<number, { id: number; left: number; total: number; cc: number }[]>();
  for (const b of billsRes.rows as any[]) {
    const list = billsByVendor.get(b.vendor_id) ?? [];
    list.push({ id: b.id, left: Number(b.total), total: Number(b.total), cc: 0 });
    billsByVendor.set(b.vendor_id, list);
  }
  const vendorCursor = new Map<number, number>();
  let ccPaidToSuppliers = 0;
  for (const p of vendorPayRes.rows as any[]) {
    const isCc = p.account_id === cfg.accountId;
    let amount = Number(p.amount);
    if (isCc) ccPaidToSuppliers += amount;
    const bills = billsByVendor.get(p.vendor_id) ?? [];
    let i = vendorCursor.get(p.vendor_id) ?? 0;
    while (amount > EPS && i < bills.length) {
      const bill = bills[i]!;
      const take = Math.min(amount, bill.left);
      if (isCc) bill.cc += take;
      bill.left -= take;
      amount -= take;
      if (bill.left <= EPS) i++;
    }
    vendorCursor.set(p.vendor_id, i);
  }
  const ccShare = new Map<number, number>();
  for (const bills of billsByVendor.values()) {
    for (const b of bills) if (b.cc > EPS && b.total > 0) ccShare.set(b.id, Math.min(1, b.cc / b.total));
  }

  // 2. FIFO lots per product, each carrying its bill's CC share.
  interface Lot { left: number; unitCost: number; cc: number }
  const lotsByProduct = new Map<number, Lot[]>();
  for (const l of linesRes.rows as any[]) {
    const qty = Number(l.qty);
    const list = lotsByProduct.get(l.product_id) ?? [];
    list.push({ left: qty, unitCost: qty > 0 ? Number(l.line_cost) / qty : 0, cc: ccShare.get(l.purchase_id) ?? 0 });
    lotsByProduct.set(l.product_id, list);
  }
  const productInfo = new Map<number, { name: string; unit: string }>(
    productsRes.rows.map((p: any) => [p.id, { name: p.name, unit: p.unit }]),
  );
  const perProduct = new Map<number, { soldQty: number; soldValue: number; collected: number }>();
  const cursor = new Map<number, number>();
  for (const row of salesRes.rows as any[]) {
    const lots = lotsByProduct.get(row.product_id);
    if (!lots) continue;
    let need = Number(row.qty);
    const unitValue = Number(row.unit_value);
    const paidRatio = Number(row.paid_ratio);
    let i = cursor.get(row.product_id) ?? 0;
    while (need > EPS && i < lots.length) {
      const lot = lots[i]!;
      const take = Math.min(need, lot.left);
      if (take > EPS && lot.cc > EPS) {
        const acc = perProduct.get(row.product_id) ?? { soldQty: 0, soldValue: 0, collected: 0 };
        acc.soldQty += take * lot.cc;
        acc.soldValue += take * unitValue * lot.cc;
        acc.collected += take * unitValue * paidRatio * lot.cc;
        perProduct.set(row.product_id, acc);
      }
      lot.left -= take;
      need -= take;
      if (lot.left <= EPS) i++;
    }
    cursor.set(row.product_id, i);
  }
  let stockValue = 0;
  for (const lots of lotsByProduct.values()) for (const lot of lots) if (lot.left > EPS) stockValue += lot.left * lot.unitCost * lot.cc;

  const pct = cfg.sweepPct / 100;
  const products: CcProductRow[] = [...perProduct.entries()]
    .map(([productId, a]) => ({
      productId,
      productName: productInfo.get(productId)?.name ?? `#${productId}`,
      unit: productInfo.get(productId)?.unit ?? "",
      soldQty: Math.round(a.soldQty * 1000) / 1000,
      soldValue: r2(a.soldValue),
      collected: r2(a.collected),
      toCc: r2(a.collected * pct),
    }))
    .sort((a, b) => b.toCc - a.toCc);
  const soldValue = products.reduce((s, p) => s + p.soldValue, 0);
  const collected = products.reduce((s, p) => s + p.collected, 0);
  const shouldReturn = r2(collected * pct);
  const returned = r2(Number(ccInRes.rows[0]?.amount ?? 0));
  const due = r2(Math.max(0, shouldReturn - returned));

  // 4. Split the due over accounts where customer money came in, capped at their balance.
  const receiptBy = new Map<number, number>(receiptsRes.rows.map((r: any) => [r.account_id, Number(r.amount)]));
  const sentBy = new Map<number, number>(sentRes.rows.map((r: any) => [r.account_id, Number(r.amount)]));
  const allReceipts = [...receiptBy.values()].reduce((s, v) => s + v, 0);
  const k = allReceipts > 0 ? Math.min(1, shouldReturn / allReceipts) : 0;
  const owedBy = new Map<number, number>();
  for (const [id, amt] of receiptBy) owedBy.set(id, Math.max(0, amt * k - (sentBy.get(id) ?? 0)));
  const pool0 = candidates.filter((a) => a.balance > 0);
  const weightTotal = pool0.reduce((s, a) => s + (owedBy.get(a.id) ?? 0), 0);
  const suggestions: CcSuggestion[] = [];
  let left = due;
  const ordered = [...pool0].sort((a, b) => (owedBy.get(b.id) ?? 0) - (owedBy.get(a.id) ?? 0) || b.balance - a.balance);
  for (const a of ordered) {
    const share = weightTotal > 0 ? (owedBy.get(a.id) ?? 0) / weightTotal : 0;
    const amt = r2(Math.min(a.balance, due * share, left));
    if (amt >= 1) { suggestions.push({ accountId: a.id, name: a.name, type: a.type, balance: a.balance, share: r2(share * 100), amount: amt }); left = r2(left - amt); }
  }
  // Whatever is left (an account was short, or no receipts yet): biggest balances first.
  for (const a of [...pool0].sort((x, y) => y.balance - x.balance)) {
    if (left < 1) break;
    const s = suggestions.find((x) => x.accountId === a.id);
    const room = r2(a.balance - (s?.amount ?? 0));
    const amt = r2(Math.min(room, left));
    if (amt < 1) continue;
    if (s) s.amount = r2(s.amount + amt);
    else suggestions.push({ accountId: a.id, name: a.name, type: a.type, balance: a.balance, share: 0, amount: amt });
    left = r2(left - amt);
  }

  const used = r2(Math.max(0, -cfg.balance));
  return {
    configured: true,
    cc: {
      ...cfg,
      used,
      available: cfg.creditLimit > 0 ? r2(cfg.creditLimit - used) : null,
      monthlyInterest: r2((used * cfg.interestRate) / 100 / 12),
    },
    candidates,
    totals: {
      ccPaidToSuppliers: r2(ccPaidToSuppliers),
      soldValue: r2(soldValue),
      collected: r2(collected),
      pendingFromCustomers: r2(soldValue - collected),
      stockValue: r2(stockValue),
      shouldReturn,
      returned,
      due,
      suggested: r2(suggestions.reduce((s, x) => s + x.amount, 0)),
    },
    suggestions,
    products,
  };
}
