// Settings → Billing Scan: off by default; the admin picks barcode / part no.
// and +1 per scan or ask the qty; Billing reads it from GET /settings.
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
process.env.SESSION_SECRET = "bs-test-secret";
delete process.env.DEFAULT_COMPANY_ID;
process.env.MULTI_COMPANY_MODE = "true";
process.env.FRONTEND_DIST = "./__no_frontend__";
(globalThis as any).require ??= createRequire(import.meta.url);
(globalThis as any).__dirname ??= path.dirname(fileURLToPath(import.meta.url));

let pool: any;
let server: Server;
let base = "";
const RUN = Math.floor(Math.random() * 90000);
const A = 640000 + RUN;
const cookies: Record<string, string> = {};

function sessionCookie(session: object): string {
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
  await pool.query(`INSERT INTO companies (id, name) VALUES ($1, $2)`, [A, `Billing Scan Test ${RUN}`]);
  for (const role of ["admin", "salesman"]) {
    const u = (await pool.query(
      `INSERT INTO users (username, password_hash, name, role, company_id, is_active) VALUES ($1, 'x', $2, $3, $4, true) RETURNING id`,
      [`${role}-bs-${RUN}`, `${role} bs`, role, A],
    )).rows[0];
    cookies[role] = sessionCookie({ userId: u.id, username: `${role}-bs-${RUN}`, role, name: `${role} bs`, entityId: null, companyId: A });
  }
});

after(async () => {
  server?.close();
  await pool?.end();
});

test("billing scan is off until the admin turns it on; everyone can read it, only the admin can change it", async () => {
  const first = await call("salesman", "GET", "/settings");
  assert.equal(first.status, 200);
  assert.deepEqual(first.body.billingScan, { mode: "off", qty: "add_one" });

  const put = await call("admin", "PUT", "/settings", { billingScan: { mode: "barcode", qty: "ask" } });
  assert.equal(put.status, 200, JSON.stringify(put.body));
  assert.deepEqual(put.body.billingScan, { mode: "barcode", qty: "ask" });
  assert.deepEqual((await call("salesman", "GET", "/settings")).body.billingScan, { mode: "barcode", qty: "ask" });

  assert.equal((await call("admin", "PUT", "/settings", { billingScan: { mode: "laser", qty: "ask" } })).status, 400);
  assert.equal((await call("salesman", "PUT", "/settings", { billingScan: { mode: "off", qty: "ask" } })).status, 403);

  await call("admin", "PUT", "/settings", { billingScan: { mode: "part_no", qty: "add_one" } });
  assert.deepEqual((await call("admin", "GET", "/settings")).body.billingScan, { mode: "part_no", qty: "add_one" });
  // Other settings are untouched by a billing-scan save.
  assert.ok(Array.isArray((await call("admin", "GET", "/settings")).body.dashboardStockCharts));
});
