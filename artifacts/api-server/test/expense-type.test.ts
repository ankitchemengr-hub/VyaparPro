// Expenses: Direct / Indirect. Each category has a usual type, each entry
// stores its own; direct expenses come off before Gross Profit (Reports P&L
// and Books P&L), indirect ones after. Needs TEST_DATABASE_URL.

import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

const TEST_DB = process.env.TEST_DATABASE_URL;
if (!TEST_DB) throw new Error("Set TEST_DATABASE_URL to a throwaway database");
process.env.DATABASE_URL = TEST_DB;
process.env.SESSION_SECRET = "expense-type-test-secret";
delete process.env.DEFAULT_COMPANY_ID;
process.env.MULTI_COMPANY_MODE = "true";
process.env.FRONTEND_DIST = "./__no_frontend__";
(globalThis as any).require ??= createRequire(import.meta.url);
(globalThis as any).__dirname ??= path.dirname(fileURLToPath(import.meta.url));

let pool: any;
let server: Server;
let base = "";
const RUN = Math.floor(Math.random() * 90000);
const C = 760000 + RUN;
let cookie = "";
let accountId = 0;
const TODAY = new Date(Date.now() + 5.5 * 3600_000).toISOString().slice(0, 10);
const RANGE = "?from=2020-01-01&to=2099-12-31";

function sessionCookie(session: object): string {
  const val = JSON.stringify(session);
  const sig = createHmac("sha256", process.env.SESSION_SECRET!).update(val).digest("base64").replace(/=+$/, "");
  return `session=${encodeURIComponent(`s:${val}.${sig}`)}`;
}
async function call(method: string, p: string, body?: unknown) {
  const res = await fetch(base + "/api" + p, {
    method,
    headers: { cookie, ...(body ? { "content-type": "application/json" } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let json: any = null;
  try { json = JSON.parse(text); } catch { json = text; }
  return { status: res.status, body: json };
}
async function ok(method: string, p: string, body?: unknown) {
  const r = await call(method, p, body);
  assert.ok(r.status < 300, `${method} ${p} → ${r.status} ${JSON.stringify(r.body)}`);
  return r.body;
}

before(async () => {
  const { ensureDatabaseReady } = await import("../src/lib/bootstrap");
  await ensureDatabaseReady();
  ({ pool } = await import("@workspace/db"));
  const app = (await import("../src/app")).default;
  server = app.listen(0);
  await new Promise((r) => server.once("listening", r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  await pool.query(`INSERT INTO companies (id, name) VALUES ($1, $2)`, [C, `Expense Type Test ${RUN}`]);
  const u = await pool.query(
    `INSERT INTO users (username, password_hash, name, role, company_id, is_active) VALUES ($1, 'x', 'Admin', 'admin', $2, true) RETURNING id`,
    [`exp-admin-${RUN}`, C],
  );
  cookie = sessionCookie({ userId: u.rows[0].id, username: `exp-admin-${RUN}`, role: "admin", name: "Admin", entityId: null, companyId: C });
  accountId = (await ok("POST", "/accounts", { name: "Cash", type: "cash", openingBalance: 50000 })).id;
});

after(async () => {
  server?.close();
  await pool?.end();
});

const cats: Record<string, any> = {};

test("a new company's categories come with a type; Freight Inward and Labour are direct", async () => {
  const list = await ok("GET", "/expense-categories");
  for (const c of list) cats[c.name] = c;
  assert.equal(cats["Rent"].expenseType, "indirect");
  assert.equal(cats["Freight Inward"].expenseType, "direct");
  assert.equal(cats["Labour / Wages"].expenseType, "direct");
});

test("a category is created with a type and its type can be changed", async () => {
  const c = await ok("POST", "/expense-categories", { name: "Packing Material", expenseType: "direct" });
  assert.equal(c.expenseType, "direct");
  const plain = await ok("POST", "/expense-categories", { name: "Tea & Snacks" });
  assert.equal(plain.expenseType, "indirect", "no type → indirect");
  const changed = await ok("PATCH", `/expense-categories/${plain.id}`, { expenseType: "direct" });
  assert.equal(changed.expenseType, "direct");
  await ok("PATCH", `/expense-categories/${plain.id}`, { expenseType: "indirect" });
  assert.equal((await call("PATCH", `/expense-categories/${plain.id}`, { expenseType: "sideways" })).status, 400);
  cats["Packing Material"] = c;
});

test("each entry keeps the type chosen on it; with none it takes the category's", async () => {
  const base = { date: TODAY, paymentMode: "cash", accountId };
  const a = await ok("POST", "/expenses", { ...base, categoryId: cats["Freight Inward"].id, amount: 300, expenseType: "direct" });
  assert.equal(a.expenseType, "direct");
  // Rent is usually indirect; this entry is picked as indirect too.
  const b = await ok("POST", "/expenses", { ...base, categoryId: cats["Rent"].id, amount: 1000, expenseType: "indirect" });
  assert.equal(b.expenseType, "indirect");
  // Chosen against the category's usual type: Transport for goods coming in.
  const c = await ok("POST", "/expenses", { ...base, categoryId: cats["Transport"].id, amount: 200, expenseType: "direct" });
  assert.equal(c.expenseType, "direct");
  // An older client that sends no type: the category's type.
  const d = await ok("POST", "/expenses", { ...base, categoryId: cats["Packing Material"].id, amount: 100 });
  assert.equal(d.expenseType, "direct");
  // An entry made before types existed.
  await pool.query(
    `INSERT INTO expenses (company_id, date, category_id, category_name, amount, payment_mode, account_id) VALUES ($1, $2, $3, 'Misc', 50, 'cash', $4)`,
    [C, TODAY, cats["Misc"].id, accountId],
  );

  const list = await ok("GET", `/expenses${RANGE}`);
  assert.equal(list.total, 1650);
  assert.equal(list.directTotal, 600);
  assert.equal(list.indirectTotal, 1050, "no type counts as indirect");
  assert.equal(list.items.find((e: any) => e.categoryName === "Misc").expenseType, null);

  const direct = await ok("GET", `/expenses${RANGE}&expenseType=direct`);
  assert.deepEqual(direct.items.map((e: any) => e.amount).sort((x: number, y: number) => x - y), [100, 200, 300]);
  const indirect = await ok("GET", `/expenses${RANGE}&expenseType=indirect`);
  assert.equal(indirect.total, 1050);
});

test("Reports P&L: direct expenses come off before Gross Profit, indirect after", async () => {
  const pl = await ok("GET", `/reports/profit-loss${RANGE}`);
  assert.equal(pl.directExpenses, 600);
  assert.equal(pl.grossProfit, -600);
  assert.equal(pl.expenses, 1050);
  assert.equal(pl.netProfit, -1650);
  assert.deepEqual(pl.directExpensesByCategory.map((r: any) => r.categoryName).sort(), ["Freight Inward", "Packing Material", "Transport"]);
  assert.deepEqual(pl.expensesByCategory.map((r: any) => r.categoryName).sort(), ["Misc", "Rent"]);
});

test("Books P&L and Trial Balance split Direct and Indirect expenses", async () => {
  const pl = await ok("GET", `/books/profit-loss${RANGE}`);
  assert.equal(pl.directExpensesTotal, 600);
  assert.equal(pl.grossProfit, -600);
  assert.equal(pl.expensesTotal, 1050);
  assert.equal(pl.netProfit, -1650);

  const tb = await ok("GET", `/books/trial-balance${RANGE}`);
  const row = (name: string) => tb.rows.find((r: any) => r.name === name);
  assert.equal(row("Freight Inward").group, "Direct Expenses");
  assert.equal(row("Rent").group, "Indirect Expenses");
  assert.equal(row("Misc").group, "Indirect Expenses");
});
