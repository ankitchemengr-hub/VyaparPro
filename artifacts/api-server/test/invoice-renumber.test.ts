// Changing a bill's type on edit (Non-GST → GST and back) gives it the next
// number of the new type's own series. Needs TEST_DATABASE_URL.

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
process.env.SESSION_SECRET = "renum-test-secret";
delete process.env.DEFAULT_COMPANY_ID;
process.env.MULTI_COMPANY_MODE = "true";
process.env.FRONTEND_DIST = "./__no_frontend__";
(globalThis as any).require ??= createRequire(import.meta.url);
(globalThis as any).__dirname ??= path.dirname(fileURLToPath(import.meta.url));

let pool: any;
let server: Server;
let base = "";
const RUN = Math.floor(Math.random() * 90000);
const A = 740000 + RUN;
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
const bill = (invoiceType: string) => call("POST", "/invoices", {
  invoiceType, invoiceDate: "2026-12-01", customerId: cid, placeOfSupply: "Maharashtra",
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
  await pool.query(`INSERT INTO companies (id, name) VALUES ($1, $2)`, [A, `RENUM ${RUN}`]);
  const u = await pool.query(
    `INSERT INTO users (username, password_hash, name, role, company_id, is_active) VALUES ($1, 'x', 'Admin', 'admin', $2, true) RETURNING id`,
    [`renum-admin-${RUN}`, A],
  );
  cookies.A = sessionCookie({ userId: u.rows[0].id, username: `renum-admin-${RUN}`, role: "admin", name: "Admin", entityId: null, companyId: A });
  pid = (await pool.query(
    `INSERT INTO products (company_id, name, "group", brand, item_code, unit, hsn_code, tax_rate, current_stock) VALUES ($1, 'Engine Oil', 'Oil', 'T', $2, 'QTY', '27101980', 18, 100) RETURNING id`,
    [A, `RN-${RUN}`],
  )).rows[0].id;
  cid = (await pool.query(`INSERT INTO entities (company_id, type, name, mobile) VALUES ($1, 'customer', 'Cust', '91') RETURNING id`, [A])).rows[0].id;
});

after(async () => {
  server?.close();
  await pool?.end();
});

const edit = (id: number, invoiceType: string) => call("PATCH", `/invoices/${id}`, {
  invoiceType, invoiceDate: "2026-12-01", customerId: cid, placeOfSupply: "Maharashtra",
  items: [{ productId: pid, qty: 2, unit: "QTY", rate: 100, mrp: 120, taxPct: 18 }],
});

test("a Non-GST bill edited to GST takes the next GST number", async () => {
  const g1 = await bill("gst");
  const n1 = await bill("non_gst");
  const n2 = await bill("non_gst");
  assert.notEqual(n1.invoiceNo, n2.invoiceNo);
  const edited = await edit(n1.id, "gst");
  assert.notEqual(edited.invoiceNo, n1.invoiceNo, "number changed");
  const g2 = await bill("gst");
  // GST series: g1, edited bill, g2 — strictly in sequence, no duplicate.
  const seq = (no: string) => Number(String(no).match(/(\d+)\D*$/)![1]);
  assert.equal(seq(edited.invoiceNo), seq(g1.invoiceNo) + 1);
  assert.equal(seq(g2.invoiceNo), seq(edited.invoiceNo) + 1);
  const got = await call("GET", `/invoices/${n1.id}`);
  assert.equal(got.invoiceNo, edited.invoiceNo);
  assert.equal(got.invoiceType, "gst");
  const { rows } = await pool.query(
    `SELECT reference_no, description FROM ledger_entries WHERE company_id = $1 AND type = 'invoice' AND reference_id = $2`, [A, n1.id]);
  assert.ok(rows.length > 0);
  for (const r of rows) {
    assert.equal(r.reference_no, edited.invoiceNo);
    assert.ok(String(r.description).includes(edited.invoiceNo), r.description);
  }
});

test("editing without changing the type keeps the number", async () => {
  const g = await bill("gst");
  const e = await edit(g.id, "gst");
  assert.equal(e.invoiceNo, g.invoiceNo);
});
