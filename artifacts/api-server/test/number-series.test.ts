// Settings → Document Sequences: every series can be saved, and the typed
// format is kept (it used to be dropped, saving the default instead).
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
process.env.SESSION_SECRET = "number-series-test-secret";
delete process.env.DEFAULT_COMPANY_ID;
process.env.MULTI_COMPANY_MODE = "true";
process.env.FRONTEND_DIST = "./__no_frontend__";
(globalThis as any).require ??= createRequire(import.meta.url);
(globalThis as any).__dirname ??= path.dirname(fileURLToPath(import.meta.url));

let pool: any;
let server: Server;
let base = "";
const RUN = Math.floor(Math.random() * 90000);
const A = 400000 + RUN;
const cookies: Record<string, string> = {};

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

before(async () => {
  const { ensureDatabaseReady } = await import("../src/lib/bootstrap");
  await ensureDatabaseReady();
  ({ pool } = await import("@workspace/db"));
  const app = (await import("../src/app")).default;
  server = app.listen(0);
  await new Promise((r) => server.once("listening", r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  await pool.query(`INSERT INTO companies (id, name) VALUES ($1, $2)`, [A, `Series ${RUN}`]);
  for (const role of ["admin", "accountant"]) {
    const u = await pool.query(
      `INSERT INTO users (username, password_hash, name, role, company_id, is_active) VALUES ($1, 'x', $2, $3, $4, true) RETURNING id`,
      [`${role}-ns-${RUN}`, role, role, A],
    );
    cookies[role] = sign({ userId: u.rows[0].id, username: `${role}-ns-${RUN}`, role, name: role, entityId: null, companyId: A });
  }
});

after(async () => {
  server?.close();
  await pool?.end();
});

test("the typed format and next number are saved — for every series", async () => {
  const list = await call("admin", "GET", "/number-series");
  assert.equal(list.status, 200);
  const types: string[] = list.body.map((s: any) => s.seriesType);
  assert.ok(types.includes("gst_invoice") && types.includes("payment_receipt"));

  for (const t of types) {
    const fmt = `T${types.indexOf(t)}/FY/SEQ`;
    const r = await call("admin", "PUT", `/number-series/${t}`, { formatString: fmt, nextNumber: 77, resetRule: "never" });
    assert.equal(r.status, 200, `${t}: ${JSON.stringify(r.body)}`);
    assert.equal(r.body.formatString, fmt, `${t} keeps the typed format`);
    assert.equal(r.body.nextNumber, 77);
  }
  const again = await call("admin", "GET", "/number-series");
  const gst = again.body.find((s: any) => s.seriesType === "gst_invoice");
  assert.equal(gst.formatString, `T${types.indexOf("gst_invoice")}/FY/SEQ`, "still there after reload");
  assert.equal(gst.nextNumber, 77);
  assert.equal(gst.resetRule, "never");
});

test("a GST bill uses the saved format and number", async () => {
  await call("admin", "PUT", "/number-series/gst_invoice", { formatString: "SHR/SEQ", nextNumber: 501, resetRule: "never" });
  const cust = (await pool.query(`INSERT INTO entities (company_id, type, name, mobile) VALUES ($1, 'customer', 'C', '9') RETURNING id`, [A])).rows[0].id;
  const prod = (await pool.query(
    `INSERT INTO products (company_id, name, "group", brand, item_code, unit) VALUES ($1, 'P', 'G', 'B', $2, 'QTY') RETURNING id`, [A, `NS-${RUN}`],
  )).rows[0].id;
  const inv = await call("admin", "POST", "/invoices", {
    invoiceType: "gst", invoiceDate: "2026-11-29", customerId: cust, placeOfSupply: "Maharashtra",
    items: [{ productId: prod, qty: 1, unit: "QTY", rate: 100, mrp: 100, taxPct: 18 }],
  });
  assert.equal(inv.status, 201, JSON.stringify(inv.body));
  assert.equal(inv.body.invoiceNo, "SHR/501");
});

test("bad input is refused; only admin may change", async () => {
  assert.equal((await call("admin", "PUT", "/number-series/bogus", { nextNumber: 1 })).status, 400);
  const noSeq = await call("admin", "PUT", "/number-series/invoice", { formatString: "INV/2026", nextNumber: 1 });
  assert.equal(noSeq.status, 400);
  assert.match(noSeq.body.error, /SEQ/);
  assert.equal((await call("accountant", "PUT", "/number-series/invoice", { formatString: "X/SEQ", nextNumber: 1 })).status, 403);
});
