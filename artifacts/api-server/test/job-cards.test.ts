// Job Cards (Manufacturing → Job Cards): a day's plan per product, the raw
// material it needs, and "ready" entries that are real Assemble runs (raw
// material consumed, output on Ready Material, listed in Assembly History).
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
process.env.SESSION_SECRET = "jc-test-secret";
delete process.env.DEFAULT_COMPANY_ID;
process.env.MULTI_COMPANY_MODE = "true";
process.env.FRONTEND_DIST = "./__no_frontend__";
(globalThis as any).require ??= createRequire(import.meta.url);
(globalThis as any).__dirname ??= path.dirname(fileURLToPath(import.meta.url));

let pool: any;
let server: Server;
let base = "";
const RUN = Math.floor(Math.random() * 90000);
const A = 610000 + RUN;
const cookies: Record<string, string> = {};
const ids: Record<string, number> = {};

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

const one = async (sql: string, params: any[] = []) => (await pool.query(sql, params)).rows[0];

before(async () => {
  const { ensureDatabaseReady } = await import("../src/lib/bootstrap");
  await ensureDatabaseReady();
  ({ pool } = await import("@workspace/db"));
  const app = (await import("../src/app")).default;
  server = app.listen(0);
  await new Promise((r) => server.once("listening", r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  await pool.query(`INSERT INTO companies (id, name) VALUES ($1, $2)`, [A, `Job Card Test ${RUN}`]);
  for (const role of ["admin", "manufacturing", "accountant", "store"]) {
    const u = await one(
      `INSERT INTO users (username, password_hash, name, role, company_id, is_active) VALUES ($1, 'x', $2, $3, $4, true) RETURNING id`,
      [`${role}-jc-${RUN}`, `${role} jc`, role, A],
    );
    cookies[role] = sessionCookie({ userId: u.id, username: `${role}-jc-${RUN}`, role, name: `${role} jc`, entityId: null, companyId: A });
  }
  ids.base = (await one(`INSERT INTO products (company_id, name, item_code, unit, current_stock, "group", brand) VALUES ($1, 'Base Oil', $2, 'LTR', 100, 'Raw', 'Raw') RETURNING id`, [A, `JBO-${RUN}`])).id;
  ids.can = (await one(`INSERT INTO products (company_id, name, item_code, unit, current_stock, "group", brand) VALUES ($1, 'Empty Can', $2, 'PCS', 50, 'Raw', 'Raw') RETURNING id`, [A, `JCAN-${RUN}`])).id;
  ids.fin = (await one(
    `INSERT INTO products (company_id, name, item_code, unit, current_stock, "group", brand, liters_per_box, volume_unit, add_for_manufacturing)
     VALUES ($1, 'Engine Oil 5L', $2, 'CAN', 0, 'Oil', 'Oil', 5, 'liter', true) RETURNING id`, [A, `JEO5-${RUN}`])).id;
  // 1 batch = 2 cans, using 10 L base oil + 2 empty cans.
  ids.bom = (await one(`INSERT INTO boms (company_id, finished_product_id, output_quantity) VALUES ($1, $2, 2) RETURNING id`, [A, ids.fin])).id;
  await pool.query(`INSERT INTO bom_items (company_id, bom_id, material_product_id, quantity, unit) VALUES ($1, $2, $3, 10, 'LTR'), ($1, $2, $4, 2, 'PCS')`, [A, ids.bom, ids.base, ids.can]);
  ids.ram = (await one(`INSERT INTO workers (company_id, name) VALUES ($1, 'Ram') RETURNING id`, [A])).id;
});

after(async () => {
  server?.close();
  await pool?.end();
});

const stock = async (id: number) => Number((await one(`SELECT current_stock FROM products WHERE id = $1`, [id])).current_stock);
const todayIst = () => new Date(Date.now() + 5.5 * 3600_000).toISOString().slice(0, 10);
const card = async (who: string, date = todayIst()) => (await call(who, "GET", `/manufacturing/job-cards?date=${date}`)).body.cards.find((c: any) => c.productId === ids.fin);

test("every BOM product has a job card; a plan shows the material it needs", async () => {
  const c0 = await card("accountant");
  assert.ok(c0, "the job card is listed");
  assert.equal(c0.plan, null);
  assert.deepEqual(c0.materials.map((m: any) => [m.name, m.perUnit]), [["Base Oil", 5], ["Empty Can", 1]]);

  assert.equal((await call("accountant", "PUT", `/manufacturing/job-cards/${ids.fin}/plan`, { targetQty: 10 })).status, 403);
  const p = await call("manufacturing", "PUT", `/manufacturing/job-cards/${ids.fin}/plan`, { date: todayIst(), targetQty: 30, workerId: ids.ram, note: "Order from Sharma" });
  assert.equal(p.status, 200, JSON.stringify(p.body));
  const c1 = await card("admin");
  assert.equal(c1.plan.targetQty, 30);
  assert.equal(c1.plan.workerName, "Ram");
  const base = c1.materials.find((m: any) => m.name === "Base Oil");
  assert.equal(base.need, 150, "30 cans × 5 L");
  assert.equal(base.short, 50, "only 100 L in stock");
});

test("a made entry is an Assemble run: material consumed, output straight into stock", async () => {
  assert.equal((await call("accountant", "POST", `/manufacturing/job-cards/${ids.fin}/ready`, { qty: 4, workerId: ids.ram })).status, 403);
  assert.equal((await call("admin", "POST", `/manufacturing/job-cards/${ids.fin}/ready`, { qty: 4 })).status, 400, "worker needed");

  const r = await call("manufacturing", "POST", `/manufacturing/job-cards/${ids.fin}/ready`, { qty: 4, workerId: ids.ram });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  assert.equal(await stock(ids.base), 80, "4 cans = 2 batches = 20 L");
  assert.equal(await stock(ids.can), 46);
  const c = await card("admin");
  assert.equal(c.madeQty, 4);
  assert.equal(c.made.length, 1);
  assert.equal(c.readyQty, 0, "no Ready Material any more");
  assert.equal(await stock(ids.fin), 4, "made → in stock");

  const hist = await call("admin", "GET", `/manufacturing/assemblies?from=${todayIst()}&to=${todayIst()}`);
  assert.equal(hist.status, 200, JSON.stringify(hist.body).slice(0, 200));
  assert.ok(JSON.stringify(hist.body).includes("Engine Oil 5L"), "listed in Assembly History");
});

test("an entry for an earlier day lands on that day; no future dates", async () => {
  const y = new Date(Date.now() + 5.5 * 3600_000 - 86400_000).toISOString().slice(0, 10);
  const r = await call("admin", "POST", `/manufacturing/job-cards/${ids.fin}/ready`, { qty: 6, workerId: ids.ram, date: y });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  assert.equal((await card("admin", y)).madeQty, 6);
  assert.equal((await card("admin")).madeQty, 4, "today unchanged");
  const tomorrow = new Date(Date.now() + 5.5 * 3600_000 + 86400_000).toISOString().slice(0, 10);
  assert.equal((await call("admin", "POST", `/manufacturing/job-cards/${ids.fin}/ready`, { qty: 1, workerId: ids.ram, date: tomorrow })).status, 400);
});

test("a plan of 0 removes the day's plan", async () => {
  const r = await call("admin", "PUT", `/manufacturing/job-cards/${ids.fin}/plan`, { date: todayIst(), targetQty: 0 });
  assert.equal(r.status, 200);
  assert.equal((await card("admin")).plan, null);
});

test("what to make, in series: customer orders first (oldest first), then shop stock to its minimum", async () => {
  // Engine Oil 5L now has 0 stock + 10 on Ready Material (4 + 6 made above); min stock 15.
  await pool.query(`UPDATE products SET min_stock_threshold = 15 WHERE id = $1`, [ids.fin]);
  // A second product with an even older order and no minimum.
  ids.fin2 = (await one(
    `INSERT INTO products (company_id, name, item_code, unit, current_stock, min_stock_threshold, "group", brand)
     VALUES ($1, 'Gear Oil 1L', $2, 'CAN', 0, 0, 'Oil', 'Oil') RETURNING id`, [A, `JGO1-${RUN}`])).id;
  const bom2 = (await one(`INSERT INTO boms (company_id, finished_product_id, output_quantity) VALUES ($1, $2, 1) RETURNING id`, [A, ids.fin2])).id;
  await pool.query(`INSERT INTO bom_items (company_id, bom_id, material_product_id, quantity, unit) VALUES ($1, $2, $3, 1, 'LTR')`, [A, bom2, ids.base]);
  const order = async (name: string, status: string, draft: boolean, daysAgo: number, lines: [number, number][]) => {
    const o = await one(
      `INSERT INTO customer_orders (company_id, order_no, customer_name, status, is_draft, created_at)
       VALUES ($1, $2, $3, $4, $5, NOW() - ($6 || ' days')::interval) RETURNING id`,
      [A, `ORD-${name}-${RUN}`, name, status, draft, String(daysAgo)]);
    for (const [pid, qty] of lines) {
      await pool.query(`INSERT INTO customer_order_items (company_id, order_id, product_id, product_name, qty) VALUES ($1, $2, $3, 'x', $4)`, [A, o.id, pid, qty]);
    }
  };
  await order("Gear Co", "processing", false, 5, [[ids.fin2, 3]]);
  await order("Old Co", "pending", false, 3, [[ids.fin, 8]]);
  await order("New Co", "production", false, 1, [[ids.fin, 6]]);
  await order("Draft Co", "pending", true, 2, [[ids.fin, 50]]);      // a draft is no demand
  await order("Done Co", "delivered", false, 4, [[ids.fin, 40]]);    // already gone

  const r = await call("manufacturing", "GET", `/manufacturing/job-cards?date=${todayIst()}`);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const q = r.body.queue.map((j: any) => `${j.seq} ${j.kind} ${j.customerName ?? "-"} ${j.qty}`);
  // 10 available: Old Co's 8 is covered, New Co gets 2 of 6 → 4 short; then 15 for stock.
  assert.deepEqual(q, ["1 order Gear Co 3", "2 order New Co 4", "3 stock - 15"]);
  const c = r.body.cards.find((x: any) => x.productId === ids.fin);
  assert.equal(c.demand.orderShort, 4);
  assert.equal(c.demand.stockShort, 15);
  assert.equal(c.demand.needQty, 19);
  assert.deepEqual(c.demand.orders.map((o: any) => [o.customerName, o.covered, o.short]), [["New Co", 2, 4]]);
  assert.equal(r.body.cards[0].productId, ids.fin2, "the card with the first job comes first");

  // Making 8 more (18 available): both orders covered (14), 4 left of the minimum 15 → 11 for stock.
  const m = await call("manufacturing", "POST", `/manufacturing/job-cards/${ids.fin}/ready`, { qty: 8, workerId: ids.ram });
  assert.equal(m.status, 201, JSON.stringify(m.body));
  const after = (await call("manufacturing", "GET", `/manufacturing/job-cards?date=${todayIst()}`)).body;
  assert.deepEqual(after.queue.map((j: any) => `${j.kind} ${j.customerName ?? "-"} ${j.qty}`), ["order Gear Co 3", "stock - 11"]);
});

test("a part made here (Loose Oil → filled cans): its job comes right before what it is for, in whole batches; its own minimum too", async () => {
  // Loose Oil: blended from base oil in 500 L batches; keep 400 L; 150 L in stock.
  ids.loose = (await one(
    `INSERT INTO products (company_id, name, item_code, unit, current_stock, min_stock_threshold, "group", brand)
     VALUES ($1, 'Loose Oil', $2, 'LTR', 150, 400, 'Oil', 'Oil') RETURNING id`, [A, `JLO-${RUN}`])).id;
  const bomL = (await one(`INSERT INTO boms (company_id, finished_product_id, output_quantity) VALUES ($1, $2, 500) RETURNING id`, [A, ids.loose])).id;
  await pool.query(`INSERT INTO bom_items (company_id, bom_id, material_product_id, quantity, unit) VALUES ($1, $2, $3, 500, 'LTR')`, [A, bomL, ids.base]);
  // Filled 5 L can: 5 L Loose Oil + 1 can each.
  ids.filled = (await one(
    `INSERT INTO products (company_id, name, item_code, unit, current_stock, min_stock_threshold, "group", brand)
     VALUES ($1, 'Filled 5L', $2, 'CAN', 0, 0, 'Oil', 'Oil') RETURNING id`, [A, `JF5-${RUN}`])).id;
  const bomF = (await one(`INSERT INTO boms (company_id, finished_product_id, output_quantity) VALUES ($1, $2, 1) RETURNING id`, [A, ids.filled])).id;
  await pool.query(`INSERT INTO bom_items (company_id, bom_id, material_product_id, quantity, unit) VALUES ($1, $2, $3, 5, 'LTR'), ($1, $2, $4, 1, 'PCS')`, [A, bomF, ids.loose, ids.can]);
  const o = await one(`INSERT INTO customer_orders (company_id, order_no, customer_name, status, is_draft) VALUES ($1, $2, 'Fill Co', 'pending', false) RETURNING id`, [A, `ORD-F-${RUN}`]);
  await pool.query(`INSERT INTO customer_order_items (company_id, order_id, product_id, product_name, qty) VALUES ($1, $2, $3, 'x', 40)`, [A, o.id, ids.filled]);

  const r = (await call("manufacturing", "GET", `/manufacturing/job-cards?date=${todayIst()}`)).body;
  // 40 cans need 200 L Loose Oil; 150 L is there → 50 L short for the order, then 400 L to refill its minimum.
  assert.deepEqual(
    r.queue.map((j: any) => `${j.kind} ${j.name} ${j.customerName ?? "-"} ${j.qty}`),
    ["order Gear Oil 1L Gear Co 3", "part Loose Oil Fill Co 50", "order Filled 5L Fill Co 40", "stock Loose Oil - 400", "stock Engine Oil 5L - 11"],
  );
  const loose = r.cards.find((c: any) => c.productId === ids.loose);
  assert.equal(loose.demand.needQty, 450);
  assert.equal(loose.demand.batches, 1, "made in whole 500 L batches");
  assert.equal(loose.demand.makeQty, 500);
  assert.equal(loose.demand.parts[0].forName, "Filled 5L");
  const filled = r.cards.find((c: any) => c.productId === ids.filled);
  const looseLine = filled.materials.find((m: any) => m.productId === ids.loose);
  assert.equal(looseLine.need, 200);
  assert.equal(looseLine.madeHere, true);
});

test("each job card has a number from the Job Card series and a date; it closes when covered and the next need gets a new number", async () => {
  const get = async () => (await call("manufacturing", "GET", `/manufacturing/job-cards?date=${todayIst()}`)).body;
  const r = await get();
  const open = r.cards.filter((c: any) => c.demand.needQty > 0);
  assert.ok(open.length >= 3);
  for (const c of open) {
    assert.match(c.jobNo, /^JC-\d{3}$/);
    assert.ok(c.jobDate, "has a date");
  }
  assert.equal(new Set(open.map((c: any) => c.jobNo)).size, open.length, "numbers are unique");
  assert.ok(r.queue.every((j: any) => j.jobNo), "queue jobs carry the card number");
  const gear = r.cards.find((c: any) => c.productId === ids.fin2);
  assert.equal((await get()).cards.find((c: any) => c.productId === ids.fin2).jobNo, gear.jobNo, "same number on the next load");

  await pool.query(`UPDATE products SET current_stock = 100 WHERE id = $1`, [ids.fin2]);
  assert.equal((await get()).cards.find((c: any) => c.productId === ids.fin2).jobNo, null, "covered → card closed");
  await pool.query(`UPDATE products SET current_stock = 0 WHERE id = $1`, [ids.fin2]);
  const again = (await get()).cards.find((c: any) => c.productId === ids.fin2).jobNo;
  assert.match(again, /^JC-\d{3}$/);
  assert.notEqual(again, gear.jobNo, "a new need opens a new number");
  const closed = await one(`SELECT COUNT(*)::int AS n FROM job_cards WHERE company_id = $1 AND product_id = $2 AND closed_at IS NOT NULL`, [A, ids.fin2]);
  assert.equal(closed.n, 1);
});

test("a store user allowed Production Received sees Job Cards and enters Made; plan stays closed", async () => {
  assert.equal((await call("store", "GET", `/manufacturing/job-cards?date=${todayIst()}`)).status, 403, "not allowed yet");
  assert.equal((await call("store", "POST", `/manufacturing/job-cards/${ids.fin}/ready`, { qty: 2, workerId: ids.ram })).status, 403);

  await pool.query(`UPDATE users SET can_receive_production = true WHERE username = $1`, [`store-jc-${RUN}`]);
  const c = await card("store");
  assert.ok(c, "job card listed for the store user");
  const before = await stock(ids.fin);
  const r = await call("store", "POST", `/manufacturing/job-cards/${ids.fin}/ready`, { qty: 2, workerId: ids.ram });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  assert.equal(await stock(ids.fin), before + 2);
  assert.equal((await call("store", "PUT", `/manufacturing/job-cards/${ids.fin}/plan`, { targetQty: 5 })).status, 403, "plan is admin/manufacturing only");
});
