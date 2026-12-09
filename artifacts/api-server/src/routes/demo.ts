// Live Demo: the website's "Try Live Demo" button opens app.<domain>/demo,
// which signs the visitor in as the demo company's `demo` user — no password.
// That session is READ-ONLY: every write is refused, everywhere (including
// /auth — no password or profile changes), so the sample data can't be
// spoiled and never needs a reset.
//
// Turned on by DEMO_COMPANY_ID in the server env; DEMO_USERNAME (default
// "demo") picks the login inside that company. Without them /demo says the
// demo isn't available.

import { Router, type IRouter, type Request, type Response, type NextFunction } from "express";
import { pool } from "@workspace/db";
import { passwordVersion } from "../lib/session-guard";
import { logger } from "../lib/logger";

const router: IRouter = Router();

function demoCompanyId(): number | null {
  const n = Number(process.env.DEMO_COMPANY_ID);
  return Number.isInteger(n) && n > 0 ? n : null;
}
const demoUsername = () => process.env.DEMO_USERNAME?.trim() || "demo";

export const DEMO_READ_ONLY_MESSAGE =
  "This is the live demo — saving is turned off. Start your free trial to use it for real.";

// Is this request carrying the demo login's session?
export function isDemoSession(req: Request): boolean {
  const cid = demoCompanyId();
  const s = (req as any).session;
  return cid != null && s?.companyId === cid && s?.username === demoUsername() && s?.role !== "super_admin";
}

// Mounted before every other API router: a demo session may read, sign out,
// restart the demo or sign in to a real account — nothing else.
export function demoReadOnly(req: Request, res: Response, next: NextFunction): void {
  if (!isDemoSession(req)) { next(); return; }
  const m = req.method.toUpperCase();
  if (m === "GET" || m === "HEAD" || m === "OPTIONS") { next(); return; }
  // Signing out, restarting the demo, or signing in to a real account
  // (which replaces the demo session) stay open.
  if (req.path === "/auth/logout" || req.path === "/demo/start" || req.path === "/auth/login" || req.path === "/auth/login/verify" || req.path === "/auth/login/resend") {
    next();
    return;
  }
  res.status(403).json({ error: DEMO_READ_ONLY_MESSAGE, code: "DEMO_READ_ONLY" });
}

// GET /demo/info — public: is the demo on, and which company is it?
router.get("/demo/info", (_req, res): void => {
  const cid = demoCompanyId();
  res.json({ enabled: cid != null, companyId: cid, username: cid != null ? demoUsername() : null });
});

// POST /demo/start — sign in as the demo user (no password).
router.post("/demo/start", async (req, res): Promise<void> => {
  const cid = demoCompanyId();
  if (cid == null) {
    res.status(404).json({ error: "The live demo isn't available right now." });
    return;
  }
  try {
    const { rows: [u] } = await pool.query(
      `SELECT id, username, role, name, entity_id, pricing_tier, password_hash
         FROM users
        WHERE company_id = $1 AND username = $2 AND is_active = true AND role = 'admin'`,
      [cid, demoUsername()],
    );
    if (!u) {
      res.status(404).json({ error: "The live demo isn't available right now." });
      return;
    }
    (req as any).session = {
      userId: u.id,
      iat: Date.now(),
      pv: passwordVersion(u.password_hash),
      username: u.username,
      role: u.role,
      name: u.name,
      entityId: u.entity_id ?? null,
      pricingTier: u.pricing_tier ?? null,
      companyId: cid,
      companySwitch: false,
    };
    res.json({ ok: true });
  } catch (err) {
    logger.error({ err }, "demo start failed");
    res.status(500).json({ error: "Could not open the demo. Please try again." });
  }
});

export default router;
