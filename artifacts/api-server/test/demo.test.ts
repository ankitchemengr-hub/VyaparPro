// Live demo: /demo/start signs in as the demo company's `demo` user with no
// password, and that session can read but never write — not even its own
// password. Other companies are untouched. Needs TEST_DATABASE_URL.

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
process.env.SESSION_SECRET = "demo-test-secret";
delete process.env.DEFAULT_COMPANY_ID;
process.env.MULTI_COMPANY_MODE = "true";
process.env.FRONTEND_DIST = "./__no_frontend__";
(globalThis as any).require ??= createRequire(import.meta.url);
(globalThis as any).__dirname ??= path.dirname(fileURLToPath(import.meta.url));

let pool: any;
let server: Server;
let base = "";
const RUN = Math.floor(Math.random() * 90000);
const DEMO = 800000 + RUN * 2;
const OTHER = DEMO + 1;
process.env.DEMO_COMPANY_ID = String(DEMO);
let demoCookie = "";
let otherCookie = "";

function sessionCookie(session: object): string {
  const val = JSON.stringify(session);
  const sig = createHmac("sha256", process.env.SESSION_SECRET!).update(val).digest("base64").replace(/=+$/, "");
  return `session=${encodeURIComponent(`s:${val}.${sig}`)}`;
}

async function call(cookie: string, method: string, p: string, body?: unknown) {
  const res = await fetch(base + "/api" + p, {
    method,
    headers: { cookie, ...(body ? { "content-type": "application/json" } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let json: any = null;
  try { json = JSON.parse(text); } catch { json = text; }
  return { status: res.status, body: json, setCookie: res.headers.get("set-cookie") };
}

before(async () => {
  const { ensureDatabaseReady } = await import("../src/lib/bootstrap");
  await ensureDatabaseReady();
  ({ pool } = await import("@workspace/db"));
  const app = (await import("../src/app")).default;
  server = app.listen(0);
  await new Promise((r) => server.once("listening", r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  await pool.query(`INSERT INTO companies (id, name) VALUES ($1, $2), ($3, $4)`,
    [DEMO, `Demo Traders ${RUN}`, OTHER, `Other ${RUN}`]);
  await pool.query(
    `INSERT INTO users (username, password_hash, name, role, company_id, is_active) VALUES ('demo', 'x-demo-hash', 'Demo Admin', 'admin', $1, true)`,
    [DEMO],
  );
  await pool.query(
    `INSERT INTO products (company_id, name, "group", brand, item_code, unit) VALUES ($1, 'Demo Oil', 'Oil', 'T', $2, 'QTY')`,
    [DEMO, `DEMO-${RUN}`],
  );
  const o = await pool.query(
    `INSERT INTO users (username, password_hash, name, role, company_id, is_active) VALUES ($1, 'x', 'Admin', 'admin', $2, true) RETURNING id`,
    [`demo-other-${RUN}`, OTHER],
  );
  otherCookie = sessionCookie({ userId: o.rows[0].id, username: `demo-other-${RUN}`, role: "admin", name: "Admin", entityId: null, companyId: OTHER });
});

after(async () => {
  server?.close();
  await pool?.end();
});

test("demo info is public and names the demo company", async () => {
  const r = await call("", "GET", "/demo/info");
  assert.equal(r.status, 200);
  assert.deepEqual(r.body, { enabled: true, companyId: DEMO, username: "demo" });
});

test("/demo/start signs in as the demo user with no password", async () => {
  const r = await call("", "POST", "/demo/start");
  assert.equal(r.status, 200);
  assert.ok(r.setCookie?.includes("session="), "a session cookie is set");
  demoCookie = r.setCookie!.split(";")[0];
  const me = await call(demoCookie, "GET", "/auth/me");
  assert.equal(me.status, 200);
  assert.equal(me.body.username, "demo");
  assert.equal(me.body.companyId, DEMO);
  const products = await call(demoCookie, "GET", "/products");
  assert.equal(products.status, 200);
  assert.ok(products.body.some((p: any) => p.name === "Demo Oil"), "demo data is readable");
});

test("the demo session can't write anything, its own password included", async () => {
  const add = await call(demoCookie, "POST", "/products", { name: "Hack", unit: "QTY" });
  assert.equal(add.status, 403);
  assert.equal(add.body.code, "DEMO_READ_ONLY");
  const pw = await call(demoCookie, "POST", "/auth/change-password", { currentPassword: "x", newPassword: "newpass123" });
  assert.equal(pw.status, 403);
  assert.equal(pw.body.code, "DEMO_READ_ONLY");
  const { rows: [u] } = await pool.query(`SELECT password_hash FROM users WHERE company_id = $1 AND username = 'demo'`, [DEMO]);
  assert.equal(u.password_hash, "x-demo-hash");
  const out = await call(demoCookie, "POST", "/auth/logout");
  assert.equal(out.status, 204);
});

test("other companies write as usual", async () => {
  const r = await call(otherCookie, "POST", "/products", {
    name: `Real Oil ${RUN}`, group: "Oil", brand: "T", itemCode: `REAL-${RUN}`, unit: "QTY",
  });
  assert.notEqual(r.status, 403, JSON.stringify(r.body));
});
