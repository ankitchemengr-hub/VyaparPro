import { Router, type IRouter, type Request, type Response } from "express";
import { randomBytes } from "node:crypto";
import { pool } from "@workspace/db";
import { getCompanyId } from "../lib/tenant";
import { requireRoles } from "../lib/role-guard";
import { generateSeriesNumber } from "../lib/number-series";
import { decodeProductImageDataUrl } from "../lib/product-image";

// Catalog link: every customer gets a private link (/c/<token>) to the
// company's products — photo, price, ♡ to like, qty to order — with no login.
// The admin's Catalog Follow-up page lists who is due a catalog (every N
// days), opens WhatsApp with the message + link, and shows what each customer
// opened, liked and ordered.
//
// Public (token is the key, no session):
//   GET  /public/catalog/:token                 company, customer, products
//   GET  /public/catalog/:token/img/:productId  product photo
//   GET  /public/catalog/:token/logo            company logo
//   POST /public/catalog/:token/like            { productId, liked }
//   POST /public/catalog/:token/view            { productId }
//   POST /public/catalog/:token/order           { items: [{ productId, qty }], note }
// Admin (signed in; mounted after requireAuth, plan: inactive_customers):
//   GET  /catalog-links/settings · PUT /catalog-links/settings
//   GET  /catalog-links                          customers + link status
//   GET  /catalog-links/:entityId                likes, views, orders
//   POST /catalog-links/:entityId/sent           WhatsApp opened → mark sent
//   POST /catalog-links/:entityId/pause          { paused }
export const publicCatalogRouter: IRouter = Router();
const router: IRouter = Router();

const DAYS_KEY = "catalog_follow_up_days";
const MSG_KEY = "catalog_follow_up_message";
const DEFAULT_DAYS = 7;
export const DEFAULT_MESSAGE =
  "Namaste {name} 🙏\n{company} ke products aur aaj ke rates dekhiye. Jo pasand aaye ♡ dabaiye ya wahin se order bhejiye:\n{link}";
const NEW_DAYS = 15;
const MAX_ORDERS_PER_DAY = 20;

let schemaReady: Promise<void> | null = null;
export function ensureCatalogSchema(): Promise<void> {
  schemaReady ??= pool.query(`
    CREATE TABLE IF NOT EXISTS catalog_links (
      id              SERIAL PRIMARY KEY,
      company_id      INTEGER NOT NULL,
      entity_id       INTEGER NOT NULL,
      token           TEXT NOT NULL UNIQUE,
      paused          BOOLEAN NOT NULL DEFAULT FALSE,
      last_sent_at    TIMESTAMP WITH TIME ZONE,
      send_count      INTEGER NOT NULL DEFAULT 0,
      last_opened_at  TIMESTAMP WITH TIME ZONE,
      open_count      INTEGER NOT NULL DEFAULT 0,
      last_order_at   TIMESTAMP WITH TIME ZONE,
      order_count     INTEGER NOT NULL DEFAULT 0,
      created_at      TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW(),
      UNIQUE (company_id, entity_id)
    );
    CREATE TABLE IF NOT EXISTS catalog_product_activity (
      link_id         INTEGER NOT NULL REFERENCES catalog_links(id) ON DELETE CASCADE,
      company_id      INTEGER NOT NULL,
      product_id      INTEGER NOT NULL,
      liked_at        TIMESTAMP WITH TIME ZONE,
      view_count      INTEGER NOT NULL DEFAULT 0,
      last_viewed_at  TIMESTAMP WITH TIME ZONE,
      PRIMARY KEY (link_id, product_id)
    );
  `).then(() => undefined, (err) => { schemaReady = null; throw err; });
  return schemaReady;
}

const newToken = () => randomBytes(16).toString("base64url");

async function loadSettings(companyId: number): Promise<{ days: number; message: string }> {
  const { rows } = await pool.query(
    `SELECT key, value FROM app_settings WHERE company_id = $1 AND key = ANY($2)`,
    [companyId, [DAYS_KEY, MSG_KEY]],
  );
  const get = (k: string) => rows.find((r) => r.key === k)?.value;
  const days = Number(get(DAYS_KEY));
  return {
    days: Number.isInteger(days) && days >= 1 && days <= 365 ? days : DEFAULT_DAYS,
    message: (get(MSG_KEY) ?? "").trim() || DEFAULT_MESSAGE,
  };
}

// ── Public ────────────────────────────────────────────────────────────────

async function linkFor(token: string) {
  await ensureCatalogSchema();
  if (!/^[\w-]{16,40}$/.test(token)) return null;
  const { rows } = await pool.query(
    `SELECT l.*, e.name AS customer_name, e.mobile AS customer_mobile, e.pricing_tier
       FROM catalog_links l
       JOIN entities e ON e.id = l.entity_id AND e.company_id = l.company_id
      WHERE l.token = $1 AND e.type = 'customer' AND e.is_active`,
    [token],
  );
  return rows[0] ?? null;
}

function notFound(res: Response) {
  res.status(404).json({ error: "This catalog link is not valid any more. Ask the shop for a new link." });
}

// Products a customer may order: for sale, not a service, not deleted.
const SALEABLE = `p.company_id = $1 AND p.deleted_at IS NULL AND NOT p.not_for_sale AND p.item_type <> 'service'`;

const priceFor = (p: any, tier: string | null) => {
  const retail = Number(p.retail_price ?? 0);
  const wholesale = Number(p.wholesale_price ?? 0);
  const price = tier === "wholesale" ? (wholesale > 0 ? wholesale : retail) : (retail > 0 ? retail : wholesale);
  return price > 0 ? price : null;
};

publicCatalogRouter.get("/public/catalog/:token", async (req, res): Promise<void> => {
  const link = await linkFor(String(req.params.token));
  if (!link) { notFound(res); return; }
  const company = (await pool.query(`SELECT name, mobile, logo IS NOT NULL AS has_logo FROM companies WHERE id = $1`, [link.company_id])).rows[0];
  const { rows } = await pool.query(
    `SELECT p.id, p.name, p.unit, p."group", p.brand, p.retail_price, p.wholesale_price, p.mrp,
            p.image_url IS NOT NULL AS has_image, p.updated_at, p.created_at,
            a.liked_at
       FROM products p
       LEFT JOIN catalog_product_activity a ON a.link_id = $2 AND a.product_id = p.id
      WHERE ${SALEABLE}
      ORDER BY (a.liked_at IS NOT NULL) DESC, p.created_at > NOW() - INTERVAL '${NEW_DAYS} days' DESC, p."group", p.name
      LIMIT 1000`,
    [link.company_id, link.id],
  );
  // Only real visits count, not the shop owner's own preview.
  if (req.query.preview !== "1") {
    await pool.query(`UPDATE catalog_links SET open_count = open_count + 1, last_opened_at = NOW() WHERE id = $1`, [link.id]);
  }
  res.set("Cache-Control", "no-store");
  res.json({
    company: { name: company?.name ?? "", mobile: company?.mobile ?? null, logoUrl: company?.has_logo ? `/api/public/catalog/${link.token}/logo` : null },
    customer: { name: link.customer_name },
    products: rows.map((p) => {
      const mrp = Number(p.mrp ?? 0);
      return {
        id: p.id,
        name: p.name,
        unit: p.unit,
        group: p.group || null,
        brand: p.brand || null,
        price: priceFor(p, link.pricing_tier),
        mrp: mrp > 0 ? mrp : null,
        imageUrl: p.has_image ? `/api/public/catalog/${link.token}/img/${p.id}?v=${new Date(p.updated_at).getTime()}` : null,
        isNew: Date.now() - new Date(p.created_at).getTime() < NEW_DAYS * 86_400_000,
        liked: !!p.liked_at,
      };
    }),
  });
});

publicCatalogRouter.get("/public/catalog/:token/img/:productId", async (req, res): Promise<void> => {
  const link = await linkFor(String(req.params.token));
  const pid = Number(req.params.productId);
  if (!link || !Number.isInteger(pid)) { res.status(404).end(); return; }
  const { rows } = await pool.query(`SELECT p.image_url FROM products p WHERE ${SALEABLE} AND p.id = $2`, [link.company_id, pid]);
  const img = rows[0]?.image_url ? decodeProductImageDataUrl(rows[0].image_url) : null;
  if (!img) { res.status(404).end(); return; }
  res.set({ "Content-Type": img.mimeType, "Cache-Control": "public, max-age=31536000, immutable", "X-Content-Type-Options": "nosniff" });
  res.send(img.bytes);
});

publicCatalogRouter.get("/public/catalog/:token/logo", async (req, res): Promise<void> => {
  const link = await linkFor(String(req.params.token));
  if (!link) { res.status(404).end(); return; }
  const { rows } = await pool.query(`SELECT logo FROM companies WHERE id = $1`, [link.company_id]);
  const img = rows[0]?.logo ? decodeProductImageDataUrl(rows[0].logo) : null;
  if (!img) { res.status(404).end(); return; }
  res.set({ "Content-Type": img.mimeType, "Cache-Control": "public, max-age=3600", "X-Content-Type-Options": "nosniff" });
  res.send(img.bytes);
});

async function saleableProduct(companyId: number, productId: unknown): Promise<boolean> {
  const pid = Number(productId);
  if (!Number.isInteger(pid)) return false;
  const { rows } = await pool.query(`SELECT 1 FROM products p WHERE ${SALEABLE} AND p.id = $2`, [companyId, pid]);
  return rows.length > 0;
}

publicCatalogRouter.post("/public/catalog/:token/like", async (req, res): Promise<void> => {
  const link = await linkFor(String(req.params.token));
  if (!link) { notFound(res); return; }
  if (!(await saleableProduct(link.company_id, req.body?.productId))) { res.status(400).json({ error: "Unknown product" }); return; }
  const liked = req.body?.liked !== false;
  await pool.query(
    `INSERT INTO catalog_product_activity (link_id, company_id, product_id, liked_at) VALUES ($1, $2, $3, CASE WHEN $4 THEN NOW() END)
     ON CONFLICT (link_id, product_id) DO UPDATE SET liked_at = CASE WHEN $4 THEN COALESCE(catalog_product_activity.liked_at, NOW()) END`,
    [link.id, link.company_id, Number(req.body.productId), liked],
  );
  res.json({ liked });
});

publicCatalogRouter.post("/public/catalog/:token/view", async (req, res): Promise<void> => {
  const link = await linkFor(String(req.params.token));
  if (!link) { notFound(res); return; }
  if (req.query.preview === "1") { res.json({ ok: true }); return; }
  if (!(await saleableProduct(link.company_id, req.body?.productId))) { res.status(400).json({ error: "Unknown product" }); return; }
  await pool.query(
    `INSERT INTO catalog_product_activity (link_id, company_id, product_id, view_count, last_viewed_at) VALUES ($1, $2, $3, 1, NOW())
     ON CONFLICT (link_id, product_id) DO UPDATE SET view_count = catalog_product_activity.view_count + 1, last_viewed_at = NOW()`,
    [link.id, link.company_id, Number(req.body.productId)],
  );
  res.json({ ok: true });
});

publicCatalogRouter.post("/public/catalog/:token/order", async (req, res): Promise<void> => {
  const link = await linkFor(String(req.params.token));
  if (!link) { notFound(res); return; }
  const raw: any[] = Array.isArray(req.body?.items) ? req.body.items.slice(0, 200) : [];
  const want = new Map<number, number>();
  for (const it of raw) {
    const pid = Number(it?.productId);
    const qty = Number(it?.qty);
    if (Number.isInteger(pid) && Number.isFinite(qty) && qty > 0 && qty <= 100_000) want.set(pid, (want.get(pid) ?? 0) + qty);
  }
  if (want.size === 0) { res.status(400).json({ error: "Add at least one item" }); return; }
  const note = typeof req.body?.note === "string" ? req.body.note.trim().slice(0, 500) : "";

  const today = await pool.query(
    `SELECT COUNT(*)::int AS n FROM customer_orders WHERE company_id = $1 AND entity_id = $2 AND created_at > NOW() - INTERVAL '1 day' AND notes LIKE 'Catalog link order%'`,
    [link.company_id, link.entity_id],
  );
  if (today.rows[0].n >= MAX_ORDERS_PER_DAY) { res.status(429).json({ error: "Too many orders today. Please call the shop." }); return; }

  const { rows: products } = await pool.query(
    `SELECT p.id, p.name, p.unit, p.retail_price, p.wholesale_price FROM products p WHERE ${SALEABLE} AND p.id = ANY($2::int[])`,
    [link.company_id, [...want.keys()]],
  );
  const lines = products.map((p) => {
    const qty = want.get(p.id)!;
    const price = priceFor(p, link.pricing_tier) ?? 0;
    return { productId: p.id, name: p.name, unit: p.unit ?? null, qty, price, total: Math.round(qty * price * 100) / 100 };
  });
  if (lines.length === 0) { res.status(400).json({ error: "These items are not available any more" }); return; }
  const totalItems = lines.reduce((s, l) => s + l.qty, 0);
  const totalAmount = lines.reduce((s, l) => s + l.total, 0);

  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    // Pending: the shop confirms it in Customer Orders like any other order.
    const { rows: [order] } = await client.query(
      `INSERT INTO customer_orders (company_id, user_id, entity_id, customer_name, customer_mobile, status, is_draft, invoice_type, total_items, total_amount, notes)
       VALUES ($1, NULL, $2, $3, $4, 'pending', FALSE, 'gst', $5, $6, $7) RETURNING id`,
      [link.company_id, link.entity_id, link.customer_name, link.customer_mobile ?? null, Math.round(totalItems), totalAmount,
        `Catalog link order${note ? ` — ${note}` : ""}`],
    );
    const orderNo = await generateSeriesNumber(client, "order", link.company_id);
    await client.query(`UPDATE customer_orders SET order_no = $1 WHERE id = $2`, [orderNo, order.id]);
    for (const l of lines) {
      await client.query(
        `INSERT INTO customer_order_items (company_id, order_id, product_id, product_name, unit, qty, unit_price, line_total)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
        [link.company_id, order.id, l.productId, l.name, l.unit, l.qty, l.price, l.total],
      );
    }
    await client.query(`UPDATE catalog_links SET order_count = order_count + 1, last_order_at = NOW() WHERE id = $1`, [link.id]);
    await client.query("COMMIT");
    res.status(201).json({ orderNo, totalAmount, items: lines.length });
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    throw err;
  } finally {
    client.release();
  }
});

// ── Admin ─────────────────────────────────────────────────────────────────

const ADMIN = requireRoles("admin");

router.get("/catalog-links/settings", ADMIN, async (req, res): Promise<void> => {
  res.json({ ...(await loadSettings(getCompanyId(req))), defaultMessage: DEFAULT_MESSAGE });
});

router.put("/catalog-links/settings", ADMIN, async (req, res): Promise<void> => {
  const companyId = getCompanyId(req);
  const days = Number(req.body?.days);
  if (!Number.isInteger(days) || days < 1 || days > 365) { res.status(400).json({ error: "Days must be a whole number from 1 to 365" }); return; }
  const message = typeof req.body?.message === "string" ? req.body.message.trim() : "";
  if (message.length > 1000) { res.status(400).json({ error: "Message is too long (max 1000 characters)" }); return; }
  if (message && !message.includes("{link}")) { res.status(400).json({ error: "Keep {link} in the message — that is where the catalog link goes" }); return; }
  for (const [k, v] of [[DAYS_KEY, String(days)], [MSG_KEY, message]] as const) {
    await pool.query(
      `INSERT INTO app_settings (company_id, key, value) VALUES ($1, $2, $3)
       ON CONFLICT (company_id, key) DO UPDATE SET value = $3, updated_at = NOW()`,
      [companyId, k, v],
    );
  }
  res.json(await loadSettings(companyId));
});

// Every active customer with a mobile gets a link the first time the list is
// opened; the list says who is due (never sent, or sent N+ days ago).
router.get("/catalog-links", ADMIN, async (req, res): Promise<void> => {
  await ensureCatalogSchema();
  const companyId = getCompanyId(req);
  const { days, message } = await loadSettings(companyId);
  const companyName = (await pool.query(`SELECT name FROM companies WHERE id = $1`, [companyId])).rows[0]?.name ?? "";
  const customers = await pool.query(
    `SELECT e.id FROM entities e
      WHERE e.company_id = $1 AND e.type = 'customer' AND e.is_active AND COALESCE(TRIM(e.mobile), '') <> ''
        AND NOT EXISTS (SELECT 1 FROM catalog_links l WHERE l.company_id = $1 AND l.entity_id = e.id)`,
    [companyId],
  );
  for (const c of customers.rows) {
    await pool.query(
      `INSERT INTO catalog_links (company_id, entity_id, token) VALUES ($1, $2, $3) ON CONFLICT (company_id, entity_id) DO NOTHING`,
      [companyId, c.id, newToken()],
    );
  }
  const { rows } = await pool.query(
    `SELECT e.id AS entity_id, e.name, e.mobile, e.city, e.area, l.token, l.paused, l.last_sent_at, l.send_count,
            l.last_opened_at, l.open_count, l.last_order_at, l.order_count,
            (SELECT COUNT(*)::int FROM catalog_product_activity a WHERE a.link_id = l.id AND a.liked_at IS NOT NULL) AS like_count,
            (SELECT STRING_AGG(name, ', ') FROM (
               SELECT p.name FROM catalog_product_activity a JOIN products p ON p.id = a.product_id
                WHERE a.link_id = l.id AND a.liked_at IS NOT NULL ORDER BY a.liked_at DESC LIMIT 3) t) AS liked_names
       FROM catalog_links l
       JOIN entities e ON e.id = l.entity_id AND e.company_id = l.company_id
      WHERE l.company_id = $1 AND e.type = 'customer' AND e.is_active
      ORDER BY e.name`,
    [companyId],
  );
  const now = Date.now();
  const iso = (d: any) => (d ? new Date(d).toISOString() : null);
  res.json({
    days,
    message,
    companyName,
    customers: rows.map((r) => {
      const dueAt = r.last_sent_at ? new Date(r.last_sent_at).getTime() + days * 86_400_000 : null;
      return {
        entityId: r.entity_id,
        name: r.name,
        mobile: r.mobile,
        place: [r.area, r.city].filter(Boolean).join(", ") || null,
        token: r.token,
        paused: r.paused,
        due: !r.paused && (dueAt === null || dueAt <= now),
        nextDueAt: dueAt ? new Date(dueAt).toISOString() : null,
        lastSentAt: iso(r.last_sent_at),
        sendCount: r.send_count,
        lastOpenedAt: iso(r.last_opened_at),
        openCount: r.open_count,
        lastOrderAt: iso(r.last_order_at),
        orderCount: r.order_count,
        likeCount: r.like_count,
        likedNames: r.liked_names ?? null,
      };
    }),
  });
});

async function adminLink(req: Request, res: Response) {
  await ensureCatalogSchema();
  const entityId = Number(req.params.entityId);
  const { rows } = Number.isInteger(entityId)
    ? await pool.query(`SELECT * FROM catalog_links WHERE company_id = $1 AND entity_id = $2`, [getCompanyId(req), entityId])
    : { rows: [] as any[] };
  if (!rows[0]) res.status(404).json({ error: "No catalog link for this customer" });
  return rows[0] ?? null;
}

router.get("/catalog-links/:entityId", ADMIN, async (req, res): Promise<void> => {
  const link = await adminLink(req, res);
  if (!link) return;
  const { rows: activity } = await pool.query(
    `SELECT a.product_id, p.name, p.unit, a.liked_at, a.view_count, a.last_viewed_at
       FROM catalog_product_activity a JOIN products p ON p.id = a.product_id AND p.company_id = a.company_id
      WHERE a.link_id = $1
      ORDER BY (a.liked_at IS NOT NULL) DESC, a.liked_at DESC NULLS LAST, a.view_count DESC`,
    [link.id],
  );
  const { rows: orders } = await pool.query(
    `SELECT id, order_no, status, total_amount, created_at FROM customer_orders
      WHERE company_id = $1 AND entity_id = $2 AND notes LIKE 'Catalog link order%' ORDER BY id DESC LIMIT 10`,
    [link.company_id, link.entity_id],
  );
  const iso = (d: any) => (d ? new Date(d).toISOString() : null);
  res.json({
    liked: activity.filter((a) => a.liked_at).map((a) => ({ productId: a.product_id, name: a.name, likedAt: iso(a.liked_at), views: a.view_count })),
    viewed: activity.filter((a) => !a.liked_at && a.view_count > 0).map((a) => ({ productId: a.product_id, name: a.name, views: a.view_count, lastViewedAt: iso(a.last_viewed_at) })),
    orders: orders.map((o) => ({ id: o.id, orderNo: o.order_no, status: o.status, totalAmount: Number(o.total_amount), createdAt: iso(o.created_at) })),
  });
});

router.post("/catalog-links/:entityId/sent", ADMIN, async (req, res): Promise<void> => {
  const link = await adminLink(req, res);
  if (!link) return;
  await pool.query(`UPDATE catalog_links SET last_sent_at = NOW(), send_count = send_count + 1 WHERE id = $1`, [link.id]);
  res.json({ ok: true });
});

router.post("/catalog-links/:entityId/pause", ADMIN, async (req, res): Promise<void> => {
  const link = await adminLink(req, res);
  if (!link) return;
  await pool.query(`UPDATE catalog_links SET paused = $2 WHERE id = $1`, [link.id, req.body?.paused === true]);
  res.json({ paused: req.body?.paused === true });
});

export default router;
