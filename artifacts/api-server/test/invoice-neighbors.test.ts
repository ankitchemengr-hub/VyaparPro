// Bill screen ← / →: GET /invoices/:id/neighbors gives the bill before and
// after (by bill date, then id), with the same visibility as opening a bill.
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
process.env.SESSION_SECRET = "invoice-neighbors-test-secret";
delete process.env.DEFAULT_COMPANY_ID;
process.env.MULTI_COMPANY_MODE = "true";
process.env.FRONTEND_DIST = "./__no_frontend__";
(globalThis as any).require ??= createRequire(import.meta.url);
(globalThis as any).__dirname ??= path.dirname(fileURLToPath(import.meta.url));

let pool: any;
let server: Server;
let base = "";
const RUN = Math.floor(Math.random() * 90000);
const A = 300000 + RUN;
const cookies: Record<string, string> = {};
const ids: Record<string, number> = {};

function sign(session: object): string {
  const val = JSON.stringify(session);
  const sig = createHmac("sha256", process.env.SESSION_SECRET!).update(val).digest("base64").replace(/=+$/, "");
  return `session=${encodeURIComponent(`s:${val}.${sig}`)}`;
}
async function call(who: string, method: string, p: string, body?: unknown) {
  const res = await fetch(base + "/api" + p, {
    method,
    headers: { cookie: cookies[who], ...(body ? { "content-type": "application/json" } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let json: any = null;
  try { json = JSON.parse(text); } catch { json = text; }
  return { status: res.status, body: json };
}
const bill = (date: string, type = "non_gst", salesmanId?: number) => ({
  invoiceType: type, invoiceDate: date, customerId: ids.cust, placeOfSupply: "Maharashtra", ...(salesmanId ? { salesmanId } : {}),
  items: [{ productId: ids.prod, qty: 1, unit: "QTY", rate: 100, mrp: 100, taxPct: 0 }],
});

before(async () => {
  const { ensureDatabaseReady } = await import("../src/lib/bootstrap");
  await ensureDatabaseReady();
  ({ pool } = await import("@workspace/db"));
  const app = (await import("../src/app")).default;
  server = app.listen(0);
  await new Promise((r) => server.once("listening", r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  await pool.query(`INSERT INTO companies (id, name) VALUES ($1, $2)`, [A, `Nav ${RUN}`]);
  ids.cust = (await pool.query(`INSERT INTO entities (company_id, type, name, mobile) VALUES ($1, 'customer', 'C', '9') RETURNING id`, [A])).rows[0].id;
  ids.sm = (await pool.query(`INSERT INTO entities (company_id, type, name, mobile) VALUES ($1, 'salesman', 'S', '8') RETURNING id`, [A])).rows[0].id;
  ids.prod = (await pool.query(
    `INSERT INTO products (company_id, name, "group", brand, item_code, unit) VALUES ($1, 'P', 'G', 'B', $2, 'QTY') RETURNING id`, [A, `NV-${RUN}`],
  )).rows[0].id;
  for (const [role, entityId] of [["admin", null], ["salesman", ids.sm]] as const) {
    const u = await pool.query(
      `INSERT INTO users (username, password_hash, name, role, company_id, is_active, entity_id) VALUES ($1, 'x', $2, $3, $4, true, $5) RETURNING id`,
      [`${role}-nv-${RUN}`, role, role, A, entityId],
    );
    cookies[role] = sign({ userId: u.rows[0].id, username: `${role}-nv-${RUN}`, role, name: role, entityId, companyId: A });
  }
});

after(async () => {
  server?.close();
  await pool?.end();
});

test("← / → step through bills by date; quotations separately; salesman sees only their own", async () => {
  const mk = async (b: unknown) => {
    const r = await call("admin", "POST", "/invoices", b);
    assert.equal(r.status, 201, JSON.stringify(r.body));
    return r.body.id as number;
  };
  // Made out of date order on purpose.
  const d3 = await mk(bill("2026-11-03"));
  const d1 = await mk(bill("2026-11-01", "non_gst", ids.sm));
  const d2a = await mk(bill("2026-11-02"));
  const d2b = await mk(bill("2026-11-02", "non_gst", ids.sm));
  const q = await mk(bill("2026-11-02", "quotation"));

  const nb = async (id: number, who = "admin") => (await call(who, "GET", `/invoices/${id}/neighbors`)).body;
  let n = await nb(d1);
  assert.equal(n.prev, null);
  assert.equal(n.next.id, d2a);
  n = await nb(d2a);
  assert.equal(n.prev.id, d1);
  assert.equal(n.next.id, d2b, "same date → by id");
  n = await nb(d2b);
  assert.equal(n.next.id, d3);
  n = await nb(d3);
  assert.equal(n.next, null);
  assert.ok(n.prev.invoiceNo);

  n = await nb(q);
  assert.deepEqual([n.prev, n.next], [null, null], "a quotation only steps to quotations");

  // The salesman sees only bills attributed to them: d1 ↔ d2b.
  n = await nb(d1, "salesman");
  assert.equal(n.next.id, d2b);
  n = await nb(d2b, "salesman");
  assert.equal(n.prev.id, d1);
  assert.equal(n.next, null);

  assert.equal((await call("admin", "GET", `/invoices/999999999/neighbors`)).status, 404);
});
