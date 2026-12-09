// Ready Material is closed: Assemble puts the output straight into stock,
// lines still waiting on Ready Material move into stock once at boot, and
// the manufacturing login moves made goods to / from a godown.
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
process.env.SESSION_SECRET = "made-to-stock-test-secret";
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
const stock = async (id: number) => Number((await pool.query(`SELECT current_stock FROM products WHERE id = $1`, [id])).rows[0].current_stock);

before(async () => {
  const { ensureDatabaseReady } = await import("../src/lib/bootstrap");
  await ensureDatabaseReady();
  ({ pool } = await import("@workspace/db"));
  const app = (await import("../src/app")).default;
  server = app.listen(0);
  await new Promise((r) => server.once("listening", r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  await pool.query(`INSERT INTO companies (id, name) VALUES ($1, $2)`, [A, `Made ${RUN}`]);
  for (const role of ["admin", "manufacturing", "salesman"]) {
    const u = await pool.query(
      `INSERT INTO users (username, password_hash, name, role, company_id, is_active) VALUES ($1, 'x', $2, $3, $4, true) RETURNING id`,
      [`${role}-mts-${RUN}`, role, role, A],
    );
    cookies[role] = sign({ userId: u.rows[0].id, username: `${role}-mts-${RUN}`, role, name: role, entityId: null, companyId: A });
  }
  const prod = async (name: string, code: string, st: number) => (await pool.query(
    `INSERT INTO products (company_id, name, "group", brand, item_code, unit, current_stock, add_for_manufacturing)
     VALUES ($1, $2, 'G', 'B', $3, 'PCS', $4, true) RETURNING id`,
    [A, name, `${code}-${RUN}`, st],
  )).rows[0].id;
  ids.base = await prod("Base Oil", "MBASE", 100);
  ids.oil = await prod("Gear Oil 1L", "MOIL", 5);
  ids.old = await prod("Old Ready Item", "MOLD", 2);
  ids.bom = (await pool.query(`INSERT INTO boms (company_id, finished_product_id, output_quantity) VALUES ($1, $2, 10) RETURNING id`, [A, ids.oil])).rows[0].id;
  await pool.query(`INSERT INTO bom_items (company_id, bom_id, material_product_id, quantity, unit) VALUES ($1, $2, $3, 10, 'L')`, [A, ids.bom, ids.base]);
  ids.worker = (await pool.query(`INSERT INTO workers (company_id, name) VALUES ($1, 'Ramu') RETURNING id`, [A])).rows[0].id;
});

after(async () => {
  server?.close();
  await pool?.end();
});

test("Assemble adds the output straight to stock — nothing on Ready Material", async () => {
  const r = await call("manufacturing", "POST", "/manufacturing/assemble", { bomId: ids.bom, batches: 2, workerId: ids.worker });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  assert.equal(await stock(ids.oil), 25, "5 + 2 batches × 10");
  assert.equal(await stock(ids.base), 80);
  const ready = await pool.query(`SELECT 1 FROM ready_material_batches WHERE company_id = $1 AND status = 'ready'`, [A]);
  assert.equal(ready.rows.length, 0);
  const mv = await pool.query(
    `SELECT quantity::float AS q FROM stock_movements WHERE company_id = $1 AND product_id = $2 AND type = 'inward' AND reference_type = 'workload'`, [A, ids.oil],
  );
  assert.deepEqual(mv.rows.map((x: any) => x.q), [20], "shows in the item's register");
});

test("old Ready Material lines move into stock once at boot; a deficit line is just closed", async () => {
  await pool.query(
    `INSERT INTO ready_material_batches (company_id, product_id, product_name, unit, qty, worker_name, status)
     VALUES ($1, $2, 'Old Ready Item', 'PCS', 7, 'W', 'ready'), ($1, $3, 'Gear Oil 1L', 'PCS', -3, 'W', 'ready')`,
    [A, ids.old, ids.oil],
  );
  const { ensureDatabaseReady } = await import("../src/lib/bootstrap");
  await ensureDatabaseReady();
  assert.equal(await stock(ids.old), 9, "2 + 7 waiting");
  assert.equal(await stock(ids.oil), 25, "a negative line doesn't take stock away");
  const left = await pool.query(`SELECT 1 FROM ready_material_batches WHERE company_id = $1 AND status = 'ready'`, [A]);
  assert.equal(left.rows.length, 0);
  await ensureDatabaseReady();
  assert.equal(await stock(ids.old), 9, "only once");
});

test("manufacturing moves made goods to a godown and back; only admin adds a godown", async () => {
  assert.equal((await call("manufacturing", "POST", "/godowns", { name: "Factory" })).status, 403);
  const g = await call("admin", "POST", "/godowns", { name: "Factory" });
  assert.equal(g.status, 201, JSON.stringify(g.body));
  assert.equal((await call("manufacturing", "GET", "/godowns")).status, 200);
  assert.equal((await call("salesman", "GET", "/godowns")).status, 403);

  const out = await call("manufacturing", "POST", "/godowns/transfer", { fromGodownId: 0, toGodownId: g.body.id, items: [{ productId: ids.oil, qty: 15 }] });
  assert.equal(out.status, 200, JSON.stringify(out.body));
  const back = await call("manufacturing", "POST", "/godowns/transfer", { fromGodownId: g.body.id, toGodownId: 0, items: [{ productId: ids.oil, qty: 5 }] });
  assert.equal(back.status, 200, JSON.stringify(back.body));
  assert.equal(await stock(ids.oil), 25, "a transfer never changes the total");
  const row = (await call("manufacturing", "GET", "/godowns/stock")).body.find((x: any) => x.productId === ids.oil);
  assert.equal(row.main, 15);
  assert.equal(row.godowns[g.body.id], 10);
  const list = (await call("manufacturing", "GET", "/godowns/transfers")).body;
  assert.deepEqual(list.slice(0, 2).map((t: any) => `${t.from}→${t.to} ${t.qty}`), ["Factory→Main 5", "Main→Factory 15"]);
});
