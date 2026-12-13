// Catalog links: each customer's private /c/<token> link (photos, prices,
// ♡ like, order without login) and the admin's follow-up list.
// Real Express app against a THROWAWAY database (TEST_DATABASE_URL).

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
process.env.SESSION_SECRET = "catalog-links-test-secret";
delete process.env.DEFAULT_COMPANY_ID;
process.env.MULTI_COMPANY_MODE = "true";
process.env.FRONTEND_DIST = "./__no_frontend__";
(globalThis as any).require ??= createRequire(import.meta.url);
(globalThis as any).__dirname ??= path.dirname(fileURLToPath(import.meta.url));

let pool: any;
let server: Server;
let base = "";
const RUN = Math.floor(Math.random() * 100000);
const cookies: Record<string, string> = {};
const ids: Record<string, number> = {};
let A = 0;
let B = 0;

function sessionCookie(session: object): string {
  const val = JSON.stringify(session);
  const sig = createHmac("sha256", process.env.SESSION_SECRET!).update(val).digest("base64").replace(/=+$/, "");
  return `session=${encodeURIComponent(`s:${val}.${sig}`)}`;
}

async function call(who: string | null, method: string, p: string, body?: unknown) {
  const res = await fetch(base + "/api" + p, {
    method,
    headers: { ...(who ? { cookie: cookies[who] } : {}), ...(body ? { "content-type": "application/json" } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let json: any = null;
  try { json = JSON.parse(text); } catch { json = text; }
  return { status: res.status, body: json, type: res.headers.get("content-type") };
}

const one = async (q: string, p: unknown[]) => (await pool.query(q, p)).rows[0];
const PNG = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";

before(async () => {
  const { ensureDatabaseReady } = await import("../src/lib/bootstrap");
  await ensureDatabaseReady();
  ({ pool } = await import("@workspace/db"));
  const app = (await import("../src/app")).default;
  server = app.listen(0);
  await new Promise((r) => server.once("listening", r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  A = (await one(`INSERT INTO companies (name, mobile) VALUES ($1, '9800000001') RETURNING id`, [`Oil Traders ${RUN}`])).id;
  B = (await one(`INSERT INTO companies (name) VALUES ($1) RETURNING id`, [`Other Co ${RUN}`])).id;
  for (const [who, role, company] of [["admin", "admin", A], ["salesman", "salesman", A], ["adminB", "admin", B]] as const) {
    const u = await one(
      `INSERT INTO users (username, password_hash, name, role, company_id, is_active) VALUES ($1, 'x', $2, $3, $4, true) RETURNING id`,
      [`cat-${who}-${RUN}`, who, role, company],
    );
    cookies[who] = sessionCookie({ userId: u.id, role, name: who, companyId: company });
  }
  const prod = (company: number, name: string, retail: number, wholesale: number, extra = "") =>
    one(`INSERT INTO products (company_id, name, "group", brand, item_code, unit, retail_price, wholesale_price${extra ? ", " + extra.split("=")[0] : ""})
         VALUES ($1, $2, 'Oil', 'Shradha', $3, 'TIN', $4, $5${extra ? ", " + extra.split("=")[1] : ""}) RETURNING id`,
      [company, name, `C${RUN}${name.slice(0, 4)}`, retail, wholesale]);
  ids.mustard = (await prod(A, "Mustard Oil 15L", 2200, 2100)).id;
  ids.soya = (await prod(A, "Soya Oil 15L", 2000, 0)).id;
  ids.raw = (await prod(A, "Raw Seed", 50, 40, "not_for_sale=true")).id;
  ids.gone = (await prod(A, "Old Oil", 10, 10, "deleted_at=NOW()")).id;
  ids.otherCo = (await prod(B, "B Oil", 99, 99)).id;
  await pool.query(`UPDATE products SET image_url = $1 WHERE id = $2`, [PNG, ids.mustard]);

  ids.ramesh = (await one(`INSERT INTO entities (company_id, type, name, mobile, pricing_tier) VALUES ($1, 'customer', 'Ramesh Kirana', '9876543210', 'wholesale') RETURNING id`, [A])).id;
  ids.sita = (await one(`INSERT INTO entities (company_id, type, name, mobile) VALUES ($1, 'customer', 'Sita Stores', '9876500000') RETURNING id`, [A])).id;
  ids.vendor = (await one(`INSERT INTO entities (company_id, type, name, mobile) VALUES ($1, 'vendor', 'Mill', '9000000000') RETURNING id`, [A])).id;
});

after(async () => {
  server?.close();
  await pool?.end();
});

let rameshToken = "";
let sitaToken = "";

test("only the admin sees the follow-up list; every customer gets a link, all due at first", async () => {
  assert.equal((await call("salesman", "GET", "/catalog-links")).status, 403);
  assert.equal((await call(null, "GET", "/catalog-links")).status, 401);
  const r = await call("admin", "GET", "/catalog-links");
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.days, 7);
  assert.deepEqual(r.body.customers.map((c: any) => c.name), ["Ramesh Kirana", "Sita Stores"], "customers only, no vendor");
  assert.ok(r.body.customers.every((c: any) => c.due && c.token.length >= 20));
  rameshToken = r.body.customers[0].token;
  sitaToken = r.body.customers[1].token;
  // Same links next time.
  assert.equal((await call("admin", "GET", "/catalog-links")).body.customers[0].token, rameshToken);
  // Another company sees none of them.
  assert.equal((await call("adminB", "GET", "/catalog-links")).body.customers.length, 0);
});

test("the link shows saleable products at the customer's own rate, with photos", async () => {
  const r = await call(null, "GET", `/public/catalog/${rameshToken}`);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.customer.name, "Ramesh Kirana");
  assert.equal(r.body.company.name, `Oil Traders ${RUN}`);
  const byName = Object.fromEntries(r.body.products.map((p: any) => [p.name, p]));
  assert.deepEqual(Object.keys(byName).sort(), ["Mustard Oil 15L", "Soya Oil 15L"], "not-for-sale, deleted and other company's hidden");
  assert.equal(byName["Mustard Oil 15L"].price, 2100, "wholesale customer → wholesale rate");
  assert.equal(byName["Soya Oil 15L"].price, 2000, "no wholesale rate → retail");
  assert.equal(byName["Mustard Oil 15L"].isNew, true);
  const img = await call(null, "GET", byName["Mustard Oil 15L"].imageUrl.replace(/^\/api/, ""));
  assert.equal(img.status, 200);
  assert.equal(img.type, "image/png");
  assert.equal((await call(null, "GET", `/public/catalog/${rameshToken}/img/${ids.otherCo}`)).status, 404);
  assert.equal((await call(null, "GET", `/public/catalog/${rameshToken}/img/${ids.raw}`)).status, 404);

  const sita = await call(null, "GET", `/public/catalog/${sitaToken}`);
  assert.equal(sita.body.products.find((p: any) => p.name === "Mustard Oil 15L").price, 2200, "retail customer → retail rate");

  assert.equal((await call(null, "GET", `/public/catalog/not-a-real-token-123456`)).status, 404);
  const list = (await call("admin", "GET", "/catalog-links")).body.customers;
  assert.equal(list[0].openCount, 1);
  assert.ok(list[0].lastOpenedAt);
  // The owner's preview is not counted.
  await call(null, "GET", `/public/catalog/${rameshToken}?preview=1`);
  assert.equal((await call("admin", "GET", "/catalog-links")).body.customers[0].openCount, 1);
});

test("likes and views reach the admin; liked items come first in the link", async () => {
  assert.equal((await call(null, "POST", `/public/catalog/${rameshToken}/like`, { productId: ids.otherCo, liked: true })).status, 400);
  assert.equal((await call(null, "POST", `/public/catalog/${rameshToken}/like`, { productId: ids.soya, liked: true })).status, 200);
  assert.equal((await call(null, "POST", `/public/catalog/${rameshToken}/like`, { productId: ids.mustard, liked: true })).status, 200);
  assert.equal((await call(null, "POST", `/public/catalog/${rameshToken}/like`, { productId: ids.mustard, liked: false })).status, 200);
  await call(null, "POST", `/public/catalog/${rameshToken}/view`, { productId: ids.mustard });
  await call(null, "POST", `/public/catalog/${rameshToken}/view`, { productId: ids.mustard });

  const pub = await call(null, "GET", `/public/catalog/${rameshToken}`);
  assert.equal(pub.body.products[0].name, "Soya Oil 15L");
  assert.equal(pub.body.products[0].liked, true);
  assert.equal(pub.body.products[1].liked, false);

  const d = await call("admin", "GET", `/catalog-links/${ids.ramesh}`);
  assert.deepEqual(d.body.liked.map((x: any) => x.name), ["Soya Oil 15L"]);
  assert.deepEqual(d.body.viewed.map((x: any) => [x.name, x.views]), [["Mustard Oil 15L", 2]]);
  const row = (await call("admin", "GET", "/catalog-links")).body.customers[0];
  assert.equal(row.likeCount, 1);
  assert.equal(row.likedNames, "Soya Oil 15L");
});

test("an order from the link lands in Customer Orders as pending, at the link's rates", async () => {
  assert.equal((await call(null, "POST", `/public/catalog/${rameshToken}/order`, { items: [] })).status, 400);
  assert.equal((await call(null, "POST", `/public/catalog/${rameshToken}/order`, { items: [{ productId: ids.otherCo, qty: 1 }] })).status, 400);
  const r = await call(null, "POST", `/public/catalog/${rameshToken}/order`, {
    items: [{ productId: ids.mustard, qty: 3 }, { productId: ids.soya, qty: 2 }, { productId: ids.raw, qty: 5 }],
    note: "Kal tak bhejna",
  });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  assert.ok(r.body.orderNo);
  assert.equal(r.body.totalAmount, 3 * 2100 + 2 * 2000);
  const o = await one(`SELECT * FROM customer_orders WHERE company_id = $1 AND order_no = $2`, [A, r.body.orderNo]);
  assert.equal(o.status, "pending");
  assert.equal(o.entity_id, ids.ramesh);
  assert.equal(o.notes, "Catalog link order — Kal tak bhejna");
  const items = (await pool.query(`SELECT product_name, qty, unit_price FROM customer_order_items WHERE order_id = $1 ORDER BY product_name`, [o.id])).rows;
  assert.deepEqual(items.map((i: any) => [i.product_name, Number(i.qty), Number(i.unit_price)]), [["Mustard Oil 15L", 3, 2100], ["Soya Oil 15L", 2, 2000]]);
  // The admin's order list shows it too.
  const admin = await call("admin", "GET", "/customer-orders");
  assert.ok(JSON.stringify(admin.body).includes(r.body.orderNo));
  const d = await call("admin", "GET", `/catalog-links/${ids.ramesh}`);
  assert.equal(d.body.orders[0].orderNo, r.body.orderNo);
  assert.equal((await call("admin", "GET", "/catalog-links")).body.customers[0].orderCount, 1);
});

test("sending marks it done until the next round; paused customers are never due; settings", async () => {
  assert.equal((await call("admin", "POST", `/catalog-links/${ids.ramesh}/sent`)).status, 200);
  assert.equal((await call("admin", "POST", `/catalog-links/${ids.sita}/pause`, { paused: true })).status, 200);
  assert.equal((await call("adminB", "POST", `/catalog-links/${ids.ramesh}/sent`)).status, 404, "other company can't touch it");
  let list = (await call("admin", "GET", "/catalog-links")).body.customers;
  assert.equal(list[0].due, false);
  assert.equal(list[0].sendCount, 1);
  assert.ok(list[0].nextDueAt);
  assert.equal(list[1].due, false, "paused");
  // A week later it is due again.
  await pool.query(`UPDATE catalog_links SET last_sent_at = NOW() - INTERVAL '8 days' WHERE company_id = $1 AND entity_id = $2`, [A, ids.ramesh]);
  list = (await call("admin", "GET", "/catalog-links")).body.customers;
  assert.equal(list[0].due, true);
  // Every 10 days instead → not due yet.
  assert.equal((await call("admin", "PUT", "/catalog-links/settings", { days: 10, message: "Hi {name}" })).status, 400, "{link} needed");
  const s = await call("admin", "PUT", "/catalog-links/settings", { days: 10, message: "Hi {name}, rates: {link}" });
  assert.equal(s.status, 200);
  assert.equal(s.body.days, 10);
  assert.equal((await call("admin", "GET", "/catalog-links")).body.customers[0].due, false);
  assert.equal((await call("salesman", "PUT", "/catalog-links/settings", { days: 3 })).status, 403);
  // Turning a customer inactive kills the link.
  await pool.query(`UPDATE entities SET is_active = false WHERE id = $1`, [ids.ramesh]);
  assert.equal((await call(null, "GET", `/public/catalog/${rameshToken}`)).status, 404);
});
