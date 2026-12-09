// Dashboard "Get started" checklist: each step ticks itself from the
// company's own data, and only for that company. Needs TEST_DATABASE_URL.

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
process.env.SESSION_SECRET = "onboarding-test-secret";
delete process.env.DEFAULT_COMPANY_ID;
process.env.MULTI_COMPANY_MODE = "true";
process.env.FRONTEND_DIST = "./__no_frontend__";
(globalThis as any).require ??= createRequire(import.meta.url);
(globalThis as any).__dirname ??= path.dirname(fileURLToPath(import.meta.url));

let pool: any;
let server: Server;
let base = "";
const RUN = Math.floor(Math.random() * 90000);
const A = 700000 + RUN * 2;
const B = A + 1;
const cookies: Record<string, string> = {};

function sessionCookie(session: object): string {
  const val = JSON.stringify(session);
  const sig = createHmac("sha256", process.env.SESSION_SECRET!).update(val).digest("base64").replace(/=+$/, "");
  return `session=${encodeURIComponent(`s:${val}.${sig}`)}`;
}

async function status(who: string) {
  const res = await fetch(base + "/api/dashboard/onboarding", { headers: { cookie: cookies[who] } });
  assert.equal(res.status, 200);
  return res.json();
}

before(async () => {
  const { ensureDatabaseReady } = await import("../src/lib/bootstrap");
  await ensureDatabaseReady();
  ({ pool } = await import("@workspace/db"));
  const app = (await import("../src/app")).default;
  server = app.listen(0);
  await new Promise((r) => server.once("listening", r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  for (const [cid, tag] of [[A, "A"], [B, "B"]] as const) {
    await pool.query(`INSERT INTO companies (id, name) VALUES ($1, $2)`, [cid, `Onboard ${tag} ${RUN}`]);
    const u = await pool.query(
      `INSERT INTO users (username, password_hash, name, role, company_id, is_active) VALUES ($1, 'x', 'Admin', 'admin', $2, true) RETURNING id`,
      [`onb-admin-${tag}-${RUN}`, cid],
    );
    cookies[tag] = sessionCookie({ userId: u.rows[0].id, username: `onb-admin-${tag}-${RUN}`, role: "admin", name: "Admin", entityId: null, companyId: cid });
  }
});

after(async () => {
  server?.close();
  await pool?.end();
});

test("a brand-new company has every step open", async () => {
  assert.deepEqual(await status("A"), {
    details: false, logo: false, product: false, customer: false, invoice: false, staff: false,
  });
});

test("steps tick themselves from the company's data, and only for that company", async () => {
  await pool.query(
    `INSERT INTO print_settings (company_id, config) VALUES ($1, $2)
     ON CONFLICT (company_id) DO UPDATE SET config = EXCLUDED.config`,
    [A, JSON.stringify({ addressLine: "Main Road, Pune", contact: "9800000000" })],
  );
  await pool.query(`UPDATE companies SET logo = 'data:image/png;base64,AAAA' WHERE id = $1`, [A]);
  await pool.query(
    `INSERT INTO products (company_id, name, "group", brand, item_code, unit) VALUES ($1, 'Oil', 'Oil', 'T', $2, 'QTY')`,
    [A, `ONB-${RUN}`],
  );
  await pool.query(`INSERT INTO entities (company_id, type, name, mobile) VALUES ($1, 'customer', 'Cust', '91')`, [A]);
  await pool.query(
    `INSERT INTO users (username, password_hash, name, role, company_id, is_active) VALUES ($1, 'x', 'Store', 'store', $2, true)`,
    [`onb-store-A-${RUN}`, A],
  );

  assert.deepEqual(await status("A"), {
    details: true, logo: true, product: true, customer: true, invoice: false, staff: true,
  });
  const b = await status("B");
  assert.equal(Object.values(b).some(Boolean), false, "company B is untouched");
});

test("only an address without a mobile isn't counted as shop details", async () => {
  await pool.query(
    `INSERT INTO print_settings (company_id, config) VALUES ($1, $2)
     ON CONFLICT (company_id) DO UPDATE SET config = EXCLUDED.config`,
    [B, JSON.stringify({ addressLine: "Somewhere", contact: "  " })],
  );
  assert.equal((await status("B")).details, false);
});
