// GST bill lines carry the item's HSN from Inventory: copied when the bill
// is saved or edited, and filled in on older bills that have it empty.
// Needs TEST_DATABASE_URL.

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
process.env.SESSION_SECRET = "hsn-test-secret";
delete process.env.DEFAULT_COMPANY_ID;
process.env.MULTI_COMPANY_MODE = "true";
process.env.FRONTEND_DIST = "./__no_frontend__";
(globalThis as any).require ??= createRequire(import.meta.url);
(globalThis as any).__dirname ??= path.dirname(fileURLToPath(import.meta.url));

let pool: any;
let server: Server;
let base = "";
const RUN = Math.floor(Math.random() * 90000);
const A = 720000 + RUN;
const cookies: Record<string, string> = {};

function sessionCookie(session: object): string {
  const val = JSON.stringify(session);
  const sig = createHmac("sha256", process.env.SESSION_SECRET!).update(val).digest("base64").replace(/=+$/, "");
  return `session=${encodeURIComponent(`s:${val}.${sig}`)}`;
}

let pid = 0;
let cid = 0;

async function call(method: string, p: string, body?: unknown) {
  const res = await fetch(base + "/api" + p, {
    method,
    headers: { cookie: cookies.A, ...(body ? { "content-type": "application/json" } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const json: any = await res.json().catch(() => null);
  assert.ok(res.status < 300, `${method} ${p} → ${res.status} ${JSON.stringify(json)}`);
  return json;
}
const bill = () => call("POST", "/invoices", {
  invoiceType: "gst", invoiceDate: "2026-12-01", customerId: cid, placeOfSupply: "Maharashtra",
  items: [{ productId: pid, qty: 2, unit: "QTY", rate: 100, mrp: 120, taxPct: 18 }],
});

before(async () => {
  const { ensureDatabaseReady } = await import("../src/lib/bootstrap");
  await ensureDatabaseReady();
  ({ pool } = await import("@workspace/db"));
  const app = (await import("../src/app")).default;
  server = app.listen(0);
  await new Promise((r) => server.once("listening", r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  await pool.query(`INSERT INTO companies (id, name) VALUES ($1, $2)`, [A, `HSN ${RUN}`]);
  const u = await pool.query(
    `INSERT INTO users (username, password_hash, name, role, company_id, is_active) VALUES ($1, 'x', 'Admin', 'admin', $2, true) RETURNING id`,
    [`hsn-admin-${RUN}`, A],
  );
  cookies.A = sessionCookie({ userId: u.rows[0].id, username: `hsn-admin-${RUN}`, role: "admin", name: "Admin", entityId: null, companyId: A });
  pid = (await pool.query(
    `INSERT INTO products (company_id, name, "group", brand, item_code, unit, hsn_code, tax_rate, current_stock) VALUES ($1, 'Engine Oil', 'Oil', 'T', $2, 'QTY', '27101980', 18, 100) RETURNING id`,
    [A, `HSN-${RUN}`],
  )).rows[0].id;
  cid = (await pool.query(`INSERT INTO entities (company_id, type, name, mobile) VALUES ($1, 'customer', 'Cust', '91') RETURNING id`, [A])).rows[0].id;
});

after(async () => {
  server?.close();
  await pool?.end();
});

test("a new GST bill keeps the item's HSN from Inventory", async () => {
  const inv = await bill();
  assert.equal(inv.items[0].hsnCode, "27101980");
  const { rows: [row] } = await pool.query(`SELECT hsn_code FROM invoice_items WHERE invoice_id = $1`, [inv.id]);
  assert.equal(row.hsn_code, "27101980", "saved on the bill line");
  const got = await call("GET", `/invoices/${inv.id}`);
  assert.equal(got.items[0].hsnCode, "27101980");
});

test("an older bill saved without HSN shows the item's HSN", async () => {
  const inv = await bill();
  await pool.query(`UPDATE invoice_items SET hsn_code = NULL WHERE invoice_id = $1`, [inv.id]);
  const got = await call("GET", `/invoices/${inv.id}`);
  assert.equal(got.items[0].hsnCode, "27101980");
});

test("editing a bill keeps the HSN", async () => {
  const inv = await bill();
  const edited = await call("PATCH", `/invoices/${inv.id}`, {
    invoiceType: "gst", invoiceDate: "2026-12-02", customerId: cid, placeOfSupply: "Maharashtra",
    items: [{ productId: pid, qty: 3, unit: "QTY", rate: 100, mrp: 120, taxPct: 18 }],
  });
  assert.equal(edited.items[0].hsnCode, "27101980");
  const { rows: [row] } = await pool.query(`SELECT hsn_code FROM invoice_items WHERE invoice_id = $1`, [inv.id]);
  assert.equal(row.hsn_code, "27101980");
});
