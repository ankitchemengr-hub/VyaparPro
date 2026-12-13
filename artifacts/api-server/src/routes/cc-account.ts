import { Router, type IRouter } from "express";
import { pool } from "@workspace/db";
import { logger } from "../lib/logger";
import { getCompanyId } from "../lib/tenant";
import { buildCcReport } from "../lib/cc-account";

// CC (cash credit) account: which account it is, its limit / interest / sweep
// %, and how much of the money collected for CC-funded material should go
// back into it now, from which account (lib/cc-account.ts). Moving the money
// itself is the ordinary POST /accounts/transfer.
const router: IRouter = Router();

const READ_ROLES = new Set(["admin", "accountant", "super_admin"]);
const WRITE_ROLES = new Set(["admin", "super_admin"]);

router.get("/cc-account", async (req, res): Promise<void> => {
  const role = (req as any).session?.role;
  if (!READ_ROLES.has(role)) { res.status(403).json({ error: "Forbidden" }); return; }
  try {
    res.json(await buildCcReport(getCompanyId(req)));
  } catch (err) {
    logger.error({ err }, "Failed to build CC account report");
    res.status(500).json({ error: "Failed to load CC account" });
  }
});

// PUT /cc-account/setup — mark one account as the CC account (accountId null
// turns it off) with its sanctioned limit, yearly interest % and sweep %.
router.put("/cc-account/setup", async (req, res): Promise<void> => {
  const role = (req as any).session?.role;
  if (!WRITE_ROLES.has(role)) { res.status(403).json({ error: "Forbidden — admin only" }); return; }
  const { accountId, creditLimit, interestRate, sweepPct } = req.body ?? {};
  const num = (v: unknown, min: number, max: number) => typeof v === "number" && Number.isFinite(v) && v >= min && v <= max;
  if (accountId !== null && !(Number.isInteger(accountId) && accountId > 0)) { res.status(400).json({ error: "Pick an account" }); return; }
  if (accountId !== null && (!num(creditLimit ?? 0, 0, 1e12) || !num(interestRate ?? 0, 0, 100) || !num(sweepPct ?? 90, 1, 100))) {
    res.status(400).json({ error: "Limit, interest % (0–100) or transfer % (1–100) is not valid" });
    return;
  }
  const companyId = getCompanyId(req);
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query(`UPDATE accounts SET is_cc = false WHERE company_id = $1 AND is_cc = true`, [companyId]);
    if (accountId !== null) {
      const r = await client.query(
        `UPDATE accounts SET is_cc = true, cc_credit_limit = $3, cc_interest_rate = $4, cc_sweep_pct = $5
          WHERE company_id = $1 AND id = $2 AND is_active = true RETURNING id`,
        [companyId, accountId, creditLimit ?? 0, interestRate ?? 0, sweepPct ?? 90],
      );
      if (r.rowCount === 0) {
        await client.query("ROLLBACK");
        res.status(404).json({ error: "Account not found or inactive" });
        return;
      }
    }
    await client.query("COMMIT");
    res.json(await buildCcReport(companyId));
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    logger.error({ err }, "Failed to save CC account setup");
    res.status(500).json({ error: "Failed to save CC account" });
  } finally {
    client.release();
  }
});

export default router;
