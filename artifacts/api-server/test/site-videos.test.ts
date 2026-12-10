// Website Videos: the platform owner adds YouTube links in Platform Console;
// the website reads the published ones from the public /portal/videos.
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
process.env.SESSION_SECRET = "site-videos-test-secret";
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
  return { status: res.status, body: json };
}

// A unique 11-character YouTube id per run.
const vid = (n: number) => `T${String(RUN).padStart(6, "0")}${n}`.padEnd(11, "x").slice(0, 11);

before(async () => {
  const { ensureDatabaseReady } = await import("../src/lib/bootstrap");
  await ensureDatabaseReady();
  ({ pool } = await import("@workspace/db"));
  const app = (await import("../src/app")).default;
  server = app.listen(0);
  await new Promise((r) => server.once("listening", r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  const c = await pool.query(`INSERT INTO companies (name) VALUES ($1) RETURNING id`, [`Video Co ${RUN}`]);
  const u = await pool.query(
    `INSERT INTO users (username, password_hash, name, role, company_id, is_active) VALUES ($1, 'x', 'Shop admin', 'admin', $2, true) RETURNING id`,
    [`vidadmin-${RUN}`, c.rows[0].id],
  );
  cookies.admin = sessionCookie({ userId: u.rows[0].id, role: "admin", name: "Shop admin", companyId: c.rows[0].id });
  const sa = await pool.query(
    `INSERT INTO users (username, password_hash, name, role, company_id, is_active) VALUES ($1, 'x', 'Platform owner', 'super_admin', NULL, true) RETURNING id`,
    [`vidowner-${RUN}`],
  );
  cookies.owner = sessionCookie({ userId: sa.rows[0].id, role: "super_admin", name: "Platform owner", companyId: null });
});

after(async () => {
  await pool?.query(`DELETE FROM site_videos WHERE youtube_id LIKE $1`, [`T${String(RUN).padStart(6, "0")}%`]).catch(() => {});
  server?.close();
  await pool?.end();
});

test("YouTube links of every shape are read; anything else is refused", async () => {
  const { parseYouTube } = await import("../src/routes/site-videos");
  const id = "dQw4w9WgXcQ";
  for (const url of [
    `https://www.youtube.com/watch?v=${id}&t=10s`, `https://youtu.be/${id}?si=abc`, `youtube.com/watch?v=${id}`,
    `https://m.youtube.com/watch?v=${id}`, `https://www.youtube.com/embed/${id}`, `https://www.youtube.com/live/${id}`, id,
  ]) assert.deepEqual(parseYouTube(url), { id, isShort: false }, url);
  assert.deepEqual(parseYouTube(`https://youtube.com/shorts/${id}?feature=share`), { id, isShort: true });
  for (const bad of ["", "hello", "https://vimeo.com/123456", `https://evil.com/watch?v=${id}`, "https://www.youtube.com/watch?v=short"]) {
    assert.equal(parseYouTube(bad), null, bad);
  }
});

test("only the platform owner can add or change videos", async () => {
  assert.equal((await call(null, "POST", "/platform-videos", { url: vid(1), title: "x" })).status, 401);
  assert.equal((await call("admin", "POST", "/platform-videos", { url: vid(1), title: "x" })).status, 403);
  assert.equal((await call("admin", "GET", "/platform-videos")).status, 403);
  assert.equal((await call("admin", "DELETE", "/platform-videos/1")).status, 403);
});

test("added videos show on the public list at once; hidden ones don't; pinned stays on top", async () => {
  const bad = await call("owner", "POST", "/platform-videos", { url: "https://vimeo.com/1", title: "x" });
  assert.equal(bad.status, 400);
  assert.equal((await call("owner", "POST", "/platform-videos", { url: `https://youtu.be/${vid(1)}`, title: "" })).status, 400, "title needed");

  const a = await call("owner", "POST", "/platform-videos", { url: `https://youtu.be/${vid(1)}`, title: "बिल कैसे बनाएँ", category: "Billing", isPinned: true });
  assert.equal(a.status, 201, JSON.stringify(a.body));
  assert.equal(a.body.video.youtubeId, vid(1));
  const b = await call("owner", "POST", "/platform-videos", { url: `https://youtube.com/shorts/${vid(2)}`, title: "GST tip", category: "Nonsense" });
  assert.equal(b.status, 201);
  assert.equal(b.body.video.isShort, true);
  assert.equal(b.body.video.category, "Other", "unknown category → Other");
  const c = await call("owner", "POST", "/platform-videos", { url: vid(3), title: "Draft", isPublished: false });
  assert.equal(c.status, 201);

  const dup = await call("owner", "POST", "/platform-videos", { url: `https://www.youtube.com/watch?v=${vid(1)}`, title: "Again" });
  assert.equal(dup.status, 400, "same video twice is refused");

  const pub = await call(null, "GET", "/portal/videos");
  assert.equal(pub.status, 200);
  const mine = pub.body.videos.filter((v: any) => v.youtubeId.startsWith(`T${String(RUN).padStart(6, "0")}`));
  assert.deepEqual(mine.map((v: any) => v.title), ["बिल कैसे बनाएँ", "GST tip"], "draft hidden, pinned first");
  assert.ok(pub.body.categories.includes("Billing"));
  assert.equal("isPublished" in mine[0], false);

  // Publish the draft, unpin the first, edit a title.
  assert.equal((await call("owner", "PUT", `/platform-videos/${c.body.video.id}`, { isPublished: true, title: "Now live" })).status, 200);
  assert.equal((await call("owner", "PUT", `/platform-videos/${a.body.video.id}`, { isPinned: false })).status, 200);
  assert.equal((await call("owner", "PUT", `/platform-videos/${a.body.video.id}`, { url: vid(2) })).status, 400, "can't point at another row's video");
  const after1 = (await call(null, "GET", "/portal/videos")).body.videos.filter((v: any) => v.youtubeId.startsWith(`T${String(RUN).padStart(6, "0")}`));
  assert.deepEqual(after1.map((v: any) => v.title), ["Now live", "GST tip", "बिल कैसे बनाएँ"], "newest first once unpinned");

  assert.equal((await call("owner", "DELETE", `/platform-videos/${b.body.video.id}`)).status, 200);
  assert.equal((await call("owner", "DELETE", `/platform-videos/${b.body.video.id}`)).status, 404);
  assert.equal((await call("owner", "PUT", `/platform-videos/abc`, { title: "x" })).status, 404);
  const all = await call("owner", "GET", "/platform-videos");
  assert.equal(all.body.videos.filter((v: any) => v.youtubeId.startsWith(`T${String(RUN).padStart(6, "0")}`)).length, 2);
});
