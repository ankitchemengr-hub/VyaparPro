import { Router, type IRouter, type Response } from "express";
import { pool } from "@workspace/db";
import { requireSuperAdmin } from "./subscriptions";

// Website Videos: the platform owner pastes a YouTube link in Platform
// Console → Website Videos and it shows on the website's /videos page (and
// the newest few on the home page) at once — no deploy. The videos live on
// YouTube; only the link, title and category are kept here.
//
//   GET    /portal/videos             public, published videos (newest first, pinned on top)
//   GET    /platform-videos           super_admin, all videos
//   POST   /platform-videos           super_admin, add
//   PUT    /platform-videos/:id       super_admin, edit / publish / pin
//   DELETE /platform-videos/:id       super_admin, remove
const router: IRouter = Router();

export const VIDEO_CATEGORIES = [
  "Getting started", "Billing", "GST", "Inventory", "Purchase", "Payments",
  "Manufacturing", "Reports", "Tips", "Customer stories", "Other",
];

let schemaReady: Promise<void> | null = null;
export function ensureVideoSchema(): Promise<void> {
  schemaReady ??= pool.query(`
    CREATE TABLE IF NOT EXISTS site_videos (
      id           SERIAL PRIMARY KEY,
      youtube_id   TEXT NOT NULL,
      title        TEXT NOT NULL,
      description  TEXT NOT NULL DEFAULT '',
      category     TEXT NOT NULL DEFAULT 'Other',
      is_short     BOOLEAN NOT NULL DEFAULT FALSE,
      is_published BOOLEAN NOT NULL DEFAULT TRUE,
      is_pinned    BOOLEAN NOT NULL DEFAULT FALSE,
      created_at   TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW(),
      updated_at   TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW()
    );
    CREATE INDEX IF NOT EXISTS site_videos_list_idx ON site_videos(is_published, is_pinned, created_at);
  `).then(() => undefined, (err) => { schemaReady = null; throw err; });
  return schemaReady;
}

// Any YouTube link (watch, youtu.be share, shorts, embed, live, m./music.)
// or a bare 11-character id → { id, isShort }; null when it isn't one.
export function parseYouTube(input: unknown): { id: string; isShort: boolean } | null {
  const s = typeof input === "string" ? input.trim() : "";
  if (/^[\w-]{11}$/.test(s)) return { id: s, isShort: false };
  let u: URL;
  try { u = new URL(/^https?:\/\//i.test(s) ? s : `https://${s}`); } catch { return null; }
  const host = u.hostname.toLowerCase().replace(/^(www|m|music)\./, "");
  let id: string | null = null;
  let isShort = false;
  if (host === "youtu.be") id = u.pathname.split("/")[1] ?? null;
  else if (host === "youtube.com" || host === "youtube-nocookie.com") {
    const parts = u.pathname.split("/").filter(Boolean);
    if (parts[0] === "watch") id = u.searchParams.get("v");
    else if (["shorts", "embed", "live", "v"].includes(parts[0] ?? "")) { id = parts[1] ?? null; isShort = parts[0] === "shorts"; }
  }
  return id && /^[\w-]{11}$/.test(id) ? { id, isShort } : null;
}

class InputError extends Error {}

function text(v: unknown, label: string, max: number, optional = false): string {
  const s = typeof v === "string" ? v.trim() : "";
  if (!s && !optional) throw new InputError(`${label} is required`);
  if (s.length > max) throw new InputError(`${label} is too long (max ${max} characters)`);
  return s;
}

function category(v: unknown): string {
  const s = typeof v === "string" ? v.trim() : "";
  return VIDEO_CATEGORIES.includes(s) ? s : "Other";
}

const format = (r: any) => ({
  id: r.id,
  youtubeId: r.youtube_id,
  url: r.is_short ? `https://youtube.com/shorts/${r.youtube_id}` : `https://www.youtube.com/watch?v=${r.youtube_id}`,
  title: r.title,
  description: r.description ?? "",
  category: r.category,
  isShort: r.is_short,
  isPublished: r.is_published,
  isPinned: r.is_pinned,
  createdAt: new Date(r.created_at).toISOString(),
});

async function handle(res: Response, fn: () => Promise<unknown>): Promise<void> {
  try {
    res.json(await fn());
  } catch (err) {
    if (err instanceof InputError) { res.status(400).json({ error: err.message }); return; }
    throw err;
  }
}

const ORDER = `ORDER BY is_pinned DESC, created_at DESC, id DESC`;

router.get("/portal/videos", async (_req, res): Promise<void> => {
  await ensureVideoSchema();
  const { rows } = await pool.query(`SELECT * FROM site_videos WHERE is_published ${ORDER} LIMIT 500`);
  // Short cache: a new video shows on the website within a minute.
  res.set("Cache-Control", "public, max-age=60");
  res.json({
    categories: VIDEO_CATEGORIES,
    videos: rows.map((r) => {
      const { isPublished: _p, ...v } = format(r);
      return v;
    }),
  });
});

router.get("/platform-videos", requireSuperAdmin, async (_req, res): Promise<void> => {
  await ensureVideoSchema();
  const { rows } = await pool.query(`SELECT * FROM site_videos ${ORDER}`);
  res.json({ categories: VIDEO_CATEGORIES, videos: rows.map(format) });
});

router.post("/platform-videos", requireSuperAdmin, async (req, res): Promise<void> => {
  await handle(res, async () => {
    await ensureVideoSchema();
    const yt = parseYouTube(req.body?.url);
    if (!yt) throw new InputError("Paste a YouTube link (Share → Copy link)");
    const dup = await pool.query(`SELECT title FROM site_videos WHERE youtube_id = $1`, [yt.id]);
    if (dup.rows[0]) throw new InputError(`This video is already added ("${dup.rows[0].title}")`);
    const { rows } = await pool.query(
      `INSERT INTO site_videos (youtube_id, title, description, category, is_short, is_published, is_pinned)
       VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING *`,
      [
        yt.id, text(req.body?.title, "Title", 150), text(req.body?.description, "Description", 1000, true),
        category(req.body?.category), yt.isShort, req.body?.isPublished !== false, req.body?.isPinned === true,
      ],
    );
    res.status(201);
    return { video: format(rows[0]) };
  });
});

router.put("/platform-videos/:id", requireSuperAdmin, async (req, res): Promise<void> => {
  await handle(res, async () => {
    await ensureVideoSchema();
    const id = Number(req.params.id);
    const cur = Number.isInteger(id) ? (await pool.query(`SELECT * FROM site_videos WHERE id = $1`, [id])).rows[0] : null;
    if (!cur) { res.status(404); return { error: "Video not found" }; }
    const b = req.body ?? {};
    let ytId = cur.youtube_id;
    let isShort = cur.is_short;
    if (b.url !== undefined) {
      const yt = parseYouTube(b.url);
      if (!yt) throw new InputError("Paste a YouTube link (Share → Copy link)");
      const dup = await pool.query(`SELECT title FROM site_videos WHERE youtube_id = $1 AND id <> $2`, [yt.id, id]);
      if (dup.rows[0]) throw new InputError(`This video is already added ("${dup.rows[0].title}")`);
      ({ id: ytId, isShort } = yt);
    }
    const { rows } = await pool.query(
      `UPDATE site_videos SET youtube_id = $2, is_short = $3, title = $4, description = $5, category = $6,
              is_published = $7, is_pinned = $8, updated_at = NOW()
        WHERE id = $1 RETURNING *`,
      [
        id, ytId, isShort,
        b.title !== undefined ? text(b.title, "Title", 150) : cur.title,
        b.description !== undefined ? text(b.description, "Description", 1000, true) : cur.description,
        b.category !== undefined ? category(b.category) : cur.category,
        b.isPublished !== undefined ? b.isPublished === true : cur.is_published,
        b.isPinned !== undefined ? b.isPinned === true : cur.is_pinned,
      ],
    );
    return { video: format(rows[0]) };
  });
});

router.delete("/platform-videos/:id", requireSuperAdmin, async (req, res): Promise<void> => {
  await ensureVideoSchema();
  const id = Number(req.params.id);
  const { rowCount } = Number.isInteger(id) ? await pool.query(`DELETE FROM site_videos WHERE id = $1`, [id]) : { rowCount: 0 };
  if (!rowCount) { res.status(404).json({ error: "Video not found" }); return; }
  res.json({ ok: true });
});

export default router;
