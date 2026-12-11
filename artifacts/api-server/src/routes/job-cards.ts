import { Router, type IRouter } from "express";
import { pool } from "@workspace/db";
import { getCompanyId } from "../lib/tenant";
import { logger } from "../lib/logger";
import { todayIst } from "../lib/books";
import { runAssembly } from "../lib/assemble-run";
import { buildProductImageUrl } from "../lib/product-image";
import { generateSeriesNumber } from "../lib/number-series";
import { userAllows, ROLE_FEATURES } from "../lib/role-permission";

// Job Cards (Manufacturing → Job Cards). Every product that has a BOM gets a
// job card. For a day, a card shows:
//   • the plan — how much to make that day (job_card_plans, one per day);
//   • what it needs — the BOM's raw materials for the plan, against stock;
//   • what is ready — the Assemble runs of that product on that day.
// "Ready" entries are real Assemble runs (lib/assemble-run.ts): raw material
// is consumed, the output goes to Ready Material, and they show in Assembly
// History like any other run.
//
// What to make, in series (the "queue"): stock + Ready Material is first
// given to open customer orders, oldest order first; whatever an order line
// can't get is a customer-order job (first preference). Then the shop's own
// stock: if what is left is under the product's minimum stock, the gap is a
// shop-stock job. Making the qty (Mark ready) raises Ready Material, so the
// queue shrinks by itself.
const router: IRouter = Router();

const READ_ROLES = new Set(["admin", "super_admin", "manufacturing", "accountant"]);
const WRITE_ROLES = new Set(["admin", "super_admin", "manufacturing"]);
// A store user allowed "Production Received" (User Accounts switch or
// Settings → Permissions) sees the job cards and records goods made.
async function storeMayMake(req: any): Promise<boolean> {
  const session = req.session;
  if (session?.role !== "store") return false;
  return userAllows(getCompanyId(req), session, ROLE_FEATURES.materialReceive);
}
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const r3 = (n: number) => Math.round(n * 1000) / 1000;

class JobCardError extends Error {}

function allowed(req: any, res: any, roles: Set<string>): boolean {
  if (!roles.has(req.session?.role)) {
    res.status(403).json({ error: roles === WRITE_ROLES ? "Only admin or manufacturing can do this" : "Forbidden" });
    return false;
  }
  return true;
}

// Open customer orders: placed (not a draft), not yet dispatched / delivered /
// cancelled. Their qty still has to come out of stock.
const OPEN_ORDER_STATUSES = ["pending", "processing", "production", "ready_for_dispatch"];

// Assemble runs, same rule as Assembly History: done production cards that
// are not auto-manufacture ("Auto — …").
const RUNS_WHERE = `w.company_id = $1 AND w.status = 'done' AND w.order_type = 'production'
  AND (w.worker_name IS NULL OR w.worker_name NOT LIKE 'Auto — %')`;

async function syncJobCards(companyId: number, want: { productId: number; open: boolean }[]) {
  const out = new Map<number, { jobNo: string; openedAt: string }>();
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    // One sync at a time per company, so two screens can't number the same card twice.
    await client.query(`SELECT pg_advisory_xact_lock(7311, $1)`, [companyId]);
    const open = new Map<number, any>((await client.query(
      `SELECT id, product_id, job_no, opened_at FROM job_cards WHERE company_id = $1 AND closed_at IS NULL`, [companyId],
    )).rows.map((r: any) => [r.product_id, r]));
    for (const w of want) {
      const row = open.get(w.productId);
      if (w.open && !row) {
        const jobNo = await generateSeriesNumber(client, "job_card", companyId);
        const ins = (await client.query(
          `INSERT INTO job_cards (company_id, product_id, job_no) VALUES ($1, $2, $3) RETURNING job_no, opened_at`,
          [companyId, w.productId, jobNo],
        )).rows[0];
        out.set(w.productId, { jobNo: ins.job_no, openedAt: ins.opened_at });
      } else if (!w.open && row) {
        await client.query(`UPDATE job_cards SET closed_at = NOW() WHERE id = $1`, [row.id]);
      } else if (row) {
        out.set(w.productId, { jobNo: row.job_no, openedAt: row.opened_at });
      }
    }
    await client.query("COMMIT");
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    throw err;
  } finally {
    client.release();
  }
  return out;
}

// GET /manufacturing/job-cards?date=YYYY-MM-DD
router.get("/manufacturing/job-cards", async (req, res): Promise<void> => {
  if (!(await storeMayMake(req)) && !allowed(req, res, READ_ROLES)) return;
  const companyId = getCompanyId(req);
  const date = DATE_RE.test(String(req.query.date ?? "")) ? String(req.query.date) : todayIst();
  try {
    const [cards, items, plans, runs, orderLines] = await Promise.all([
      pool.query(
        `SELECT DISTINCT ON (b.finished_product_id)
                b.finished_product_id AS product_id, b.id AS bom_id, b.output_quantity::float AS bom_output,
                p.name, p.unit, p.current_stock::float AS stock, p.min_stock_threshold::float AS min_stock,
                p.liters_per_box::float AS liters_per_unit, p.volume_unit,
                (p.image_url IS NOT NULL) AS has_image, p.updated_at,
                COALESCE((SELECT SUM(r.qty) FROM ready_material_batches r
                           WHERE r.company_id = b.company_id AND r.product_id = b.finished_product_id AND r.status = 'ready'), 0)::float AS ready_qty
           FROM boms b
           JOIN products p ON p.id = b.finished_product_id AND p.company_id = b.company_id AND p.deleted_at IS NULL
          WHERE b.company_id = $1
          ORDER BY b.finished_product_id, b.id`,
        [companyId],
      ),
      pool.query(
        `SELECT bi.bom_id, bi.material_product_id, bi.quantity::float AS qty, bi.unit, m.name, m.current_stock::float AS stock
           FROM bom_items bi
           LEFT JOIN products m ON m.id = bi.material_product_id AND m.company_id = bi.company_id
          WHERE bi.company_id = $1
          ORDER BY bi.id`,
        [companyId],
      ),
      pool.query(
        `SELECT id, product_id, target_qty::float AS target, worker_id, worker_name, note
           FROM job_card_plans WHERE company_id = $1 AND plan_date = $2`,
        [companyId, date],
      ),
      pool.query(
        `SELECT w.id, w.product_id, w.target_qty::float AS qty, w.batches::float AS batches, w.worker_name, w.completed_at
           FROM workload_cards w
          WHERE ${RUNS_WHERE} AND (w.completed_at AT TIME ZONE 'Asia/Kolkata')::date = $2::date
          ORDER BY w.completed_at`,
        [companyId, date],
      ),
      pool.query(
        `SELECT oi.product_id, oi.qty::float AS qty, o.id AS order_id, o.order_no, o.customer_name, o.created_at
           FROM customer_order_items oi
           JOIN customer_orders o ON o.id = oi.order_id AND o.company_id = oi.company_id
          WHERE o.company_id = $1 AND o.is_draft = false AND o.status = ANY($2::text[])
          ORDER BY o.created_at, o.id, oi.id`,
        [companyId, OPEN_ORDER_STATUSES],
      ),
    ]);
    const linesByProduct = new Map<number, any[]>();
    for (const l of orderLines.rows) linesByProduct.set(l.product_id, [...(linesByProduct.get(l.product_id) ?? []), l]);

    const itemsByBom = new Map<number, any[]>();
    for (const it of items.rows) itemsByBom.set(it.bom_id, [...(itemsByBom.get(it.bom_id) ?? []), it]);
    const planByProduct = new Map<number, any>(plans.rows.map((p: any) => [p.product_id, p]));
    const runsByProduct = new Map<number, any[]>();
    for (const r of runs.rows) runsByProduct.set(r.product_id, [...(runsByProduct.get(r.product_id) ?? []), r]);

    // ── What has to be made, level by level ──
    // A "part" is a BOM material that is itself made here (it has a BOM), e.g.
    // Loose Oil blended from Refined Oil + VI, then filled into cans. A parent's
    // jobs pass their need down to its parts; a part's stock + Ready Material
    // goes first to customer orders (its own and its parents', oldest first),
    // then to its parents' stock jobs, and last to its own minimum stock.
    type Job = {
      kind: "order" | "stock" | "part"; productId: number; name: string; unit: string; qty: number;
      orderId?: number; orderNo?: string; customerName?: string; at?: string;
      minStock?: number; have?: number; forProductId?: number; forName?: string;
      rootKind: "order" | "stock"; rootTime: number; rootFill: number; rootKey: string; depth: number; seq?: number;
    };
    const byProduct = new Map<number, any>();
    for (const c of cards.rows) byProduct.set(c.product_id, c);
    const partsOf = (c: any) => (itemsByBom.get(c.bom_id) ?? [])
      .filter((it: any) => byProduct.has(it.material_product_id) && it.material_product_id !== c.product_id);

    // Parents before their parts (a BOM loop is cut).
    const seen = new Set<number>();
    const post: number[] = [];
    const visit = (pid: number) => {
      if (seen.has(pid)) return;
      seen.add(pid);
      for (const it of partsOf(byProduct.get(pid))) visit(it.material_product_id);
      post.push(pid);
    };
    for (const c of cards.rows) visit(c.product_id);
    const topo = post.reverse();

    const incoming = new Map<number, { qty: number; parent: Job }[]>();
    const processed = new Set<number>();
    const demandBy = new Map<number, any>();
    const allJobs: Job[] = [];
    for (const pid of topo) {
      const c = byProduct.get(pid);
      processed.add(pid);
      const output = Number(c.bom_output) || 1;
      const base = { productId: pid, name: c.name as string, unit: c.unit as string };
      let available = Number(c.stock ?? 0) + Number(c.ready_qty ?? 0);
      const take = (qty: number) => {
        const covered = r3(Math.max(0, Math.min(available, qty)));
        available = r3(available - covered);
        return { covered, short: r3(qty - covered) };
      };
      const jobs: Job[] = [];
      const ownOrders: any[] = [];
      const mine = incoming.get(pid) ?? [];

      // 1. Customer orders — its own lines and parts for a parent's order job, oldest order first.
      const orderNeeds = [
        ...(linesByProduct.get(pid) ?? []).map((l: any) => ({ t: new Date(l.created_at).getTime(), qty: Number(l.qty), own: l, dep: null as any })),
        ...mine.filter((r) => r.parent.rootKind === "order").map((r) => ({ t: r.parent.rootTime, qty: r.qty, own: null as any, dep: r })),
      ].sort((a, b) => a.t - b.t);
      for (const n of orderNeeds) {
        const { covered, short } = take(n.qty);
        if (n.own) {
          const l = n.own;
          const o = { orderId: l.order_id, orderNo: l.order_no ?? `#${l.order_id}`, customerName: l.customer_name, at: l.created_at };
          ownOrders.push({ ...o, qty: n.qty, covered, short });
          if (short > 0) jobs.push({ ...base, kind: "order", qty: short, ...o, rootKind: "order", rootTime: n.t, rootFill: 0, rootKey: `o${l.order_id}-${pid}`, depth: 0 });
        } else if (short > 0) {
          const p = n.dep.parent as Job;
          jobs.push({ ...base, kind: "part", qty: short, forProductId: p.productId, forName: p.name,
            orderId: p.orderId, orderNo: p.orderNo, customerName: p.customerName, at: p.at,
            rootKind: "order", rootTime: p.rootTime, rootFill: 0, rootKey: p.rootKey, depth: p.depth + 1 });
        }
      }
      // 2. Parts for the parents' stock jobs.
      for (const r of mine.filter((x) => x.parent.rootKind === "stock")) {
        const { short } = take(r.qty);
        if (short > 0) {
          const p = r.parent;
          jobs.push({ ...base, kind: "part", qty: short, forProductId: p.productId, forName: p.name,
            rootKind: "stock", rootTime: 0, rootFill: p.rootFill, rootKey: p.rootKey, depth: p.depth + 1 });
        }
      }
      // 3. Its own minimum stock (e.g. keep 400 L of Loose Oil ready).
      const minStock = Number(c.min_stock ?? 0);
      const stockShort = minStock > 0 ? r3(Math.max(0, minStock - available)) : 0;
      if (stockShort > 0) {
        jobs.push({ ...base, kind: "stock", qty: stockShort, minStock, have: r3(available),
          rootKind: "stock", rootTime: 0, rootFill: Math.max(0, available) / minStock, rootKey: `s${pid}`, depth: 0 });
      }

      // Made in full batches.
      const needQty = r3(jobs.reduce((a, j) => a + j.qty, 0));
      const batches = needQty > 0 ? Math.ceil(needQty / output - 1e-9) : 0;
      const makeQty = r3(batches * output);
      // Pass the need (whole batches) down to the parts.
      const scale = needQty > 0 ? makeQty / needQty : 0;
      for (const it of partsOf(c)) {
        if (processed.has(it.material_product_id)) continue;
        const per = Number(it.qty) / output;
        const list = incoming.get(it.material_product_id) ?? [];
        for (const j of jobs) list.push({ qty: r3(per * j.qty * scale), parent: j });
        incoming.set(it.material_product_id, list);
      }
      allJobs.push(...jobs);
      const sum = (k: Job["kind"]) => r3(jobs.filter((j) => j.kind === k).reduce((a, j) => a + j.qty, 0));
      demandBy.set(pid, {
        orders: ownOrders.filter((o) => o.short > 0),
        parts: jobs.filter((j) => j.kind === "part").map((j) => ({
          forProductId: j.forProductId, forName: j.forName, orderNo: j.orderNo ?? null, customerName: j.customerName ?? null, qty: j.qty,
        })),
        orderShort: sum("order"), partShort: sum("part"), stockShort,
        available: r3(available), needQty, batches, makeQty,
      });
    }

    const list = cards.rows.map((c: any) => {
      const plan = planByProduct.get(c.product_id) ?? null;
      const made = (runsByProduct.get(c.product_id) ?? []).map((r: any) => ({
        id: r.id, qty: r.qty, batches: r.batches, workerName: r.worker_name ?? null, at: r.completed_at,
      }));
      const madeQty = r3(made.reduce((a: number, r: any) => a + r.qty, 0));
      const output = Number(c.bom_output) || 1;
      const demand = demandBy.get(c.product_id);

      // Materials for the whole plan (or what has to be made, or one batch).
      // A part made here counts its Ready Material too.
      const forQty = plan ? Number(plan.target) : demand.makeQty > 0 ? demand.makeQty : output;
      const materials = (itemsByBom.get(c.bom_id) ?? []).map((it: any) => {
        const need = r3((it.qty / output) * forQty);
        const part = byProduct.get(it.material_product_id);
        const have = Number(it.stock ?? 0) + (part ? Number(part.ready_qty ?? 0) : 0);
        return {
          productId: it.material_product_id, name: it.name ?? `#${it.material_product_id}`, unit: it.unit,
          perUnit: r3(it.qty / output), need, stock: r3(have), short: r3(Math.max(0, need - have)), madeHere: !!part,
        };
      });
      const perUnit = Number(c.liters_per_unit) > 0 ? Number(c.liters_per_unit) : null;
      return {
        productId: c.product_id,
        name: c.name,
        unit: c.unit,
        imageUrl: c.has_image ? buildProductImageUrl(c.product_id, c.updated_at) : null,
        bomId: c.bom_id,
        bomOutput: output,
        stock: c.stock,
        minStock: c.min_stock,
        lowStock: c.min_stock != null && c.stock < c.min_stock,
        readyQty: c.ready_qty,
        volumeUnit: c.volume_unit === "kg" ? "Kg" : "L",
        volumePerUnit: perUnit,
        plan: plan ? { id: plan.id, targetQty: plan.target, workerId: plan.worker_id, workerName: plan.worker_name, note: plan.note } : null,
        madeQty,
        made,
        materials,
        demand,
      };
    });

    // The queue, in series: customer orders first (oldest order first), then
    // shop stock (emptiest first). A part comes right before what it is for.
    allJobs.sort((a, b) =>
      Number(a.rootKind === "stock") - Number(b.rootKind === "stock")
      || (a.rootKind === "order" ? a.rootTime - b.rootTime : a.rootFill - b.rootFill)
      || a.rootKey.localeCompare(b.rootKey)
      || b.depth - a.depth);
    const queue = allJobs.map((j, i) => {
      const { rootTime: _t, rootFill: _f, rootKey: _k, depth: _d, ...out } = j;
      return { ...out, seq: i + 1 };
    });

    // Cards in queue order (first job of each product), then planned, then the rest.
    const firstSeq = new Map<number, number>();
    for (const j of queue) if (!firstSeq.has(j.productId)) firstSeq.set(j.productId, j.seq);
    list.sort((a: any, b: any) =>
      (firstSeq.get(a.productId) ?? 1e9) - (firstSeq.get(b.productId) ?? 1e9)
      || Number(!!b.plan) - Number(!!a.plan) || a.name.localeCompare(b.name));
    // Numbered job cards: open one (next "job_card" number) for each product
    // that has something to make, close it once the need is covered.
    const numbers = await syncJobCards(companyId, list.map((c: any) => ({ productId: c.productId, open: c.demand.needQty > 0 })));
    for (const c of list as any[]) {
      const n = numbers.get(c.productId);
      c.jobNo = n?.jobNo ?? null;
      c.jobDate = n?.openedAt ?? null;
    }
    for (const j of queue as any[]) j.jobNo = numbers.get(j.productId)?.jobNo ?? null;
    res.json({ date, cards: list, queue });
  } catch (err) {
    logger.error({ err }, "GET /manufacturing/job-cards failed");
    res.status(500).json({ error: "Could not load job cards" });
  }
});

// PUT /manufacturing/job-cards/:productId/plan { date, targetQty, workerId?, note? }
// targetQty 0 removes that day's plan.
router.put("/manufacturing/job-cards/:productId/plan", async (req, res): Promise<void> => {
  if (!allowed(req, res, WRITE_ROLES)) return;
  const companyId = getCompanyId(req);
  const productId = Number(req.params.productId);
  const date = DATE_RE.test(String(req.body?.date ?? "")) ? String(req.body.date) : todayIst();
  const target = r3(Number(req.body?.targetQty));
  const session = (req as any).session ?? {};
  try {
    if (!(target >= 0) || target > 10_000_000) throw new JobCardError("Enter how much to make");
    if (!Number.isInteger(productId)) throw new JobCardError("Product not found");
    const bom = (await pool.query(`SELECT id FROM boms WHERE company_id = $1 AND finished_product_id = $2 LIMIT 1`, [companyId, productId])).rows[0];
    if (!bom) throw new JobCardError("This product has no BOM");
    if (target === 0) {
      await pool.query(`DELETE FROM job_card_plans WHERE company_id = $1 AND product_id = $2 AND plan_date = $3`, [companyId, productId, date]);
      res.json({ ok: true, removed: true });
      return;
    }
    let worker: { id: number; name: string } | null = null;
    if (req.body?.workerId) {
      const wid = Number(req.body.workerId);
      worker = Number.isInteger(wid) && wid > 0
        ? (await pool.query(`SELECT id, name FROM workers WHERE company_id = $1 AND id = $2`, [companyId, wid])).rows[0] ?? null
        : null;
      if (!worker) throw new JobCardError("Worker not found");
    }
    const note = String(req.body?.note ?? "").trim().slice(0, 300) || null;
    const r = await pool.query(
      `INSERT INTO job_card_plans (company_id, product_id, plan_date, target_qty, worker_id, worker_name, note, created_by_name)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
       ON CONFLICT (company_id, product_id, plan_date) DO UPDATE
         SET target_qty = EXCLUDED.target_qty, worker_id = EXCLUDED.worker_id, worker_name = EXCLUDED.worker_name,
             note = EXCLUDED.note, updated_at = NOW()
       RETURNING id`,
      [companyId, productId, date, target, worker?.id ?? null, worker?.name ?? null, note, session.name ?? session.username ?? null],
    );
    res.json({ ok: true, id: r.rows[0].id });
  } catch (err) {
    if (err instanceof JobCardError) { res.status(400).json({ error: err.message }); return; }
    logger.error({ err }, "PUT /manufacturing/job-cards plan failed");
    res.status(500).json({ error: "Could not save the plan" });
  }
});

// POST /manufacturing/job-cards/:productId/ready { qty, workerId, date? }
// Records qty made: an Assemble run of qty / BOM output batches.
router.post("/manufacturing/job-cards/:productId/ready", async (req, res): Promise<void> => {
  if (!(await storeMayMake(req)) && !allowed(req, res, WRITE_ROLES)) return;
  const companyId = getCompanyId(req);
  const productId = Number(req.params.productId);
  const qty = r3(Number(req.body?.qty));
  const today = todayIst();
  const date = DATE_RE.test(String(req.body?.date ?? "")) ? String(req.body.date) : today;
  const session = (req as any).session ?? {};
  const client = await pool.connect();
  try {
    if (!(qty > 0) || qty > 10_000_000) throw new JobCardError("Enter the quantity that is ready");
    if (date > today) throw new JobCardError("The date can't be in the future");
    if (!Number.isInteger(productId)) throw new JobCardError("Product not found");
    const bom = (await client.query(
      `SELECT id, finished_product_id, output_quantity FROM boms WHERE company_id = $1 AND finished_product_id = $2 ORDER BY id LIMIT 1`,
      [companyId, productId],
    )).rows[0];
    if (!bom) throw new JobCardError("This product has no BOM");
    const workerId = Number(req.body?.workerId);
    const worker = Number.isInteger(workerId) && workerId > 0
      ? (await client.query(`SELECT id, name FROM workers WHERE company_id = $1 AND id = $2`, [companyId, workerId])).rows[0]
      : null;
    if (!worker) throw new JobCardError("Pick the worker who made it");
    const output = Number(bom.output_quantity) || 1;
    // Made today: now. An earlier day: noon of that day (India time).
    const at = date === today ? new Date() : new Date(`${date}T12:00:00+05:30`);

    await client.query("BEGIN TRANSACTION ISOLATION LEVEL SERIALIZABLE");
    const run = await runAssembly(client, {
      companyId,
      bom: { id: bom.id, finishedProductId: bom.finished_product_id, outputQuantity: output },
      batches: qty / output,
      worker: { id: worker.id, name: worker.name },
      userId: session.userId ?? 1,
      at,
    });
    await client.query("COMMIT");
    res.status(201).json({ ok: true, cardId: run.cardId, qty: run.outputUnits });
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    if (err instanceof JobCardError) { res.status(400).json({ error: err.message }); return; }
    logger.error({ err }, "POST /manufacturing/job-cards ready failed");
    res.status(500).json({ error: "Could not save — nothing was changed" });
  } finally {
    client.release();
  }
});

export default router;
