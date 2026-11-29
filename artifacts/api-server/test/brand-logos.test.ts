// Settings → Brand Logos: up to 6 brand logos (+ a heading) saved with the
// print settings, validated, and kept when other print fields are saved.
// Real Express app against a THROWAWAY database (TEST_DATABASE_URL).

import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { createHmac, createHash } from "node:crypto";
import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

const TEST_DB = process.env.TEST_DATABASE_URL;
if (!TEST_DB) throw new Error("Set TEST_DATABASE_URL to a throwaway database");
process.env.DATABASE_URL = TEST_DB;
process.env.SESSION_SECRET = "brand-logos-test-secret";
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

async function call(who: string, method: string, body?: unknown) {
  const res = await fetch(`${base}/api/print-settings`, {
    method,
    headers: { cookie: cookies[who], ...(body ? { "content-type": "application/json" } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  return { status: res.status, body: await res.json().catch(() => null) };
}

before(async () => {
  const { ensureDatabaseReady } = await import("../src/lib/bootstrap");
  await ensureDatabaseReady();
  ({ pool } = await import("@workspace/db"));
  for (const tag of ["a", "b"]) {
    const c = await pool.query(`INSERT INTO companies (name) VALUES ($1) RETURNING id`, [`Brands ${tag} ${RUN}`]);
    const u = await pool.query(
      `INSERT INTO users (username, password_hash, name, role, company_id, is_active) VALUES ($1, 'x', 'Admin', 'admin', $2, true) RETURNING id`,
      [`brands-${tag}-${RUN}`, c.rows[0].id],
    );
    cookies[tag] = sessionCookie({ userId: u.rows[0].id, role: "admin", name: "Admin", companyId: c.rows[0].id, iat: Date.now(), pv: createHash("sha256").update("x").digest("hex").slice(0, 16) });
  }
  const app = (await import("../src/app")).default;
  server = app.listen(0);
  await new Promise((r) => server.once("listening", r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

after(async () => {
  server?.close();
  await pool?.end();
});

const GST_LOGO = "data:image/png;base64,R1NU";

const LOGO = (n: number) => `data:image/png;base64,${"QUJD".repeat(n)}`;

test("brand logos and heading are saved, returned and kept when other fields save", async () => {
  const put = await call("a", "PUT", { brandLogos: [LOGO(1), LOGO(2)], brandLogosTitle: "Authorised Dealer For" });
  assert.equal(put.status, 200);
  let got = (await call("a", "GET")).body;
  assert.deepEqual(got.brandLogos, [LOGO(1), LOGO(2)]);
  assert.equal(got.brandLogosTitle, "Authorised Dealer For");

  // Saving the Printing screen (other fields only) keeps the logos.
  assert.equal((await call("a", "PUT", { footerNote: "Thanks" })).status, 200);
  got = (await call("a", "GET")).body;
  assert.equal(got.brandLogos.length, 2);
  assert.equal(got.footerNote, "Thanks");

  // Another company never sees them.
  assert.equal((await call("b", "GET")).body.brandLogos, undefined);

  // Removing all of them.
  assert.equal((await call("a", "PUT", { brandLogos: [] })).status, 200);
  assert.deepEqual((await call("a", "GET")).body.brandLogos, []);
});

test("at most 6 logos, images only, sensible sizes", async () => {
  const seven = Array.from({ length: 7 }, (_, i) => LOGO(i + 1));
  assert.equal((await call("a", "PUT", { brandLogos: seven })).status, 400);
  assert.equal((await call("a", "PUT", { brandLogos: seven.slice(0, 6) })).status, 200);
  assert.equal((await call("a", "PUT", { brandLogos: ["https://evil.example/x.png"] })).status, 400);
  assert.equal((await call("a", "PUT", { brandLogos: ["data:text/html;base64,PGI+"] })).status, 400);
  assert.equal((await call("a", "PUT", { brandLogos: [`data:image/png;base64,${"A".repeat(400_001)}`] })).status, 400);
  assert.equal((await call("a", "PUT", { brandLogosTitle: "x".repeat(81) })).status, 400);
  // A rejected save changes nothing.
  assert.equal((await call("a", "GET")).body.brandLogos.length, 6);
});
