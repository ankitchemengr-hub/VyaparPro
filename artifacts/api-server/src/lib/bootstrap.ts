import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import pg from "pg";
import { logger } from "./logger";
import { hashPassword, isHashed } from "./password";
import { generateSeriesNumber } from "./number-series";

const SCHEMA_FILE_NAME = "production-schema.sql";
const SEED_FILE_NAME = "production-seed-data.sql";

// The platform super_admin has no company_id (NULL) — it manages all tenants.
// Using role "super_admin" here ensures a fresh install can log in and create
// companies/subscriptions immediately without being locked out by the
// "No tenant context" guard that blocks regular admin/salesman accounts whose
// company_id is NULL. Never set company_id on this row.
const DEFAULT_ADMIN = {
  username: "admin",
  passwordHash: "admin123",
  role: "super_admin",
  name: "Super Administrator",
} as const;

/**
 * Walk up from each start directory looking for a repo-root file. Returns the
 * first match. This makes the lookup robust across the local dev cwd
 * (artifacts/api-server) and the production container cwd (/app).
 */
function locateRepoFile(fileName: string): string | null {
  const startDirs = new Set<string>([process.cwd()]);
  try {
    if (typeof __dirname === "string") startDirs.add(__dirname);
  } catch {
    // __dirname unavailable; ignore.
  }

  for (const start of startDirs) {
    let dir = path.resolve(start);
    // Walk up to the filesystem root.
    for (;;) {
      const candidate = path.join(dir, fileName);
      if (existsSync(candidate)) return candidate;
      const parent = path.dirname(dir);
      if (parent === dir) break;
      dir = parent;
    }
  }

  return null;
}

function locateSchemaFile(): string | null {
  const override = process.env.PRODUCTION_SCHEMA_PATH;
  if (override) {
    return existsSync(override) ? path.resolve(override) : null;
  }
  return locateRepoFile(SCHEMA_FILE_NAME);
}

/**
 * pg_dump emits psql meta-commands (e.g. \restrict, \unrestrict) that are not
 * valid SQL when sent over the wire via node-postgres. Strip any line that
 * begins with a backslash so the remaining statements execute cleanly.
 */
function stripPsqlMetaCommands(sql: string): string {
  return sql
    .split("\n")
    .filter((line) => !line.trimStart().startsWith("\\"))
    .join("\n");
}

async function usersTableExists(client: pg.Client): Promise<boolean> {
  const result = await client.query<{ reg: string | null }>(
    "SELECT to_regclass('public.users') AS reg;",
  );
  return result.rows[0]?.reg != null;
}

async function applySchema(client: pg.Client): Promise<void> {
  const schemaPath = locateSchemaFile();
  if (!schemaPath) {
    throw new Error(
      `Cannot bootstrap database: ${SCHEMA_FILE_NAME} not found. Set PRODUCTION_SCHEMA_PATH to its absolute path.`,
    );
  }

  logger.info({ schemaPath }, "Database is empty; applying schema");
  const rawSql = readFileSync(schemaPath, "utf8");
  const sql = stripPsqlMetaCommands(rawSql);
  await client.query(sql);
  logger.info("Database schema applied successfully");
}

/**
 * One-time business-data seed. Loads production-seed-data.sql (the development
 * company-8 dataset) ONLY when the products table is empty, so a freshly
 * provisioned production database comes up populated with real data instead of
 * a blank slate. Every statement in the file is conflict-safe (ON CONFLICT DO
 * NOTHING / user upserts) and the whole load runs inside a single transaction,
 * so it is safe to ship and a no-op once data exists.
 */
async function seedBusinessDataIfEmpty(client: pg.Client): Promise<void> {
  const productsReg = await client.query<{ reg: string | null }>(
    "SELECT to_regclass('public.products') AS reg;",
  );
  if (productsReg.rows[0]?.reg == null) {
    logger.info("products table missing; skipping data seed");
    return;
  }

  const countResult = await client.query<{ count: string }>(
    "SELECT count(*)::text AS count FROM public.products;",
  );
  const productCount = Number(countResult.rows[0]?.count ?? "0");
  if (productCount > 0) {
    logger.info(
      { productCount },
      "Business data already present; skipping data seed",
    );
    return;
  }

  const seedPath = locateRepoFile(SEED_FILE_NAME);
  if (!seedPath) {
    logger.warn(
      { seedFile: SEED_FILE_NAME },
      "Seed file not found; leaving database empty",
    );
    return;
  }

  logger.info({ seedPath }, "Products table empty; loading business data seed");
  const rawSql = readFileSync(seedPath, "utf8");
  const sql = stripPsqlMetaCommands(rawSql);
  await client.query("BEGIN;");
  try {
    await client.query(sql);
    await client.query("COMMIT;");
    logger.info("Business data seed loaded successfully");
  } catch (err) {
    await client.query("ROLLBACK;");
    throw err;
  }
}

/**
 * Idempotent schema patches. Adds columns and tables introduced after the
 * initial production-schema.sql was cut, so existing installs pick them up on
 * the next restart without a manual migration step.
 */
async function applySchemaPatches(client: pg.Client): Promise<void> {
  const patches: string[] = [
    // ── Store users allowed to change the rate while billing, and the audit
    //    trail for invoices billed below the price-list rate ────────────────
    `ALTER TABLE users ADD COLUMN IF NOT EXISTS can_edit_rate BOOLEAN NOT NULL DEFAULT false`,
    // ── GST paid on purchase, for profit on non-GST sales ──────────────────
    // products.purchase_gst_pct: value-weighted GST % of the stock's purchases
    // (0 for non-GST bills). invoice_items.cost_gst_pct: that %, snapshotted
    // at sale time. NULL = not known yet → filled from the latest purchase.
    `ALTER TABLE products ADD COLUMN IF NOT EXISTS purchase_gst_pct NUMERIC(6, 3)`,
    `ALTER TABLE invoice_items ADD COLUMN IF NOT EXISTS cost_gst_pct NUMERIC(6, 3)`,
    `UPDATE products p SET purchase_gst_pct = x.pct
     FROM (
       SELECT DISTINCT ON (pi.product_id) pi.product_id,
              CASE WHEN pu.bill_type = 'gst' THEN COALESCE(pi.tax_pct, 0) ELSE 0 END AS pct
       FROM purchase_items pi
       JOIN purchases pu ON pu.id = pi.purchase_id AND pu.company_id = pi.company_id
       WHERE pu.status <> 'cancelled'
       ORDER BY pi.product_id, pu.bill_date DESC, pu.id DESC
     ) x
     WHERE p.id = x.product_id AND p.purchase_gst_pct IS NULL`,
    `UPDATE invoice_items ii SET cost_gst_pct = p.purchase_gst_pct
     FROM products p
     WHERE p.id = ii.product_id AND p.company_id = ii.company_id
       AND ii.cost_gst_pct IS NULL AND p.purchase_gst_pct IS NOT NULL`,
    // Store users only: may add Production Received (goods in from manufacturing).
    `ALTER TABLE users ADD COLUMN IF NOT EXISTS can_receive_production BOOLEAN NOT NULL DEFAULT false`,
    `ALTER TABLE invoices ADD COLUMN IF NOT EXISTS below_list_rate BOOLEAN NOT NULL DEFAULT false`,
    `ALTER TABLE invoice_items ADD COLUMN IF NOT EXISTS list_rate NUMERIC(12, 2)`,

    // ── Entities: salesman assignment ──────────────────────────────────────
    `ALTER TABLE entities ADD COLUMN IF NOT EXISTS assigned_salesman_id INTEGER`,
    `ALTER TABLE entities ADD COLUMN IF NOT EXISTS commission_expiry_date TIMESTAMP WITH TIME ZONE`,
    `ALTER TABLE entities ADD COLUMN IF NOT EXISTS customer_source TEXT NOT NULL DEFAULT 'admin'`,

    // ── Commission transactions: per-invoice commission snapshots ──────────
    `CREATE TABLE IF NOT EXISTS commission_transactions (
      id              SERIAL PRIMARY KEY,
      company_id      INTEGER NOT NULL,
      invoice_id      INTEGER NOT NULL,
      invoice_no      TEXT NOT NULL,
      salesman_id     INTEGER NOT NULL,
      salesman_name   TEXT NOT NULL,
      customer_id     INTEGER,
      customer_name   TEXT,
      total_liters    NUMERIC(14, 3) NOT NULL DEFAULT 0,
      commission_amount NUMERIC(12, 2) NOT NULL DEFAULT 0,
      status          TEXT NOT NULL DEFAULT 'pending',
      paid_at         TIMESTAMP WITH TIME ZONE,
      payment_reference TEXT,
      created_at      TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW()
    )`,

    // ── Products: volume unit type (liter or kg) ───────────────────────────
    `ALTER TABLE products ADD COLUMN IF NOT EXISTS volume_unit VARCHAR(10) NOT NULL DEFAULT 'liter'`,

    // ── Products: direct selling price for non-GST invoices ───────────────
    `ALTER TABLE products ADD COLUMN IF NOT EXISTS non_gst_price NUMERIC(12, 2)`,

    // ── WhatsApp: per-entity WhatsApp number ──────────────────────────────
    `ALTER TABLE entities ADD COLUMN IF NOT EXISTS whatsapp_number TEXT`,

    // ── WhatsApp: message log ──────────────────────────────────────────────
    `CREATE TABLE IF NOT EXISTS whatsapp_logs (
      id                SERIAL PRIMARY KEY,
      company_id        INTEGER NOT NULL,
      customer_id       INTEGER,
      customer_name     TEXT,
      mobile_number     TEXT NOT NULL,
      message_type      TEXT NOT NULL,
      message_body      TEXT NOT NULL,
      reference_id      INTEGER,
      reference_type    TEXT,
      delivery_status   TEXT NOT NULL DEFAULT 'pending',
      wa_message_id     TEXT,
      error_text        TEXT,
      sent_at           TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW()
    )`,
    `CREATE INDEX IF NOT EXISTS whatsapp_logs_company_idx ON whatsapp_logs(company_id)`,
    `CREATE INDEX IF NOT EXISTS whatsapp_logs_customer_idx ON whatsapp_logs(customer_id)`,

    // ── Transport / E-Way Bill: Transporter Master ─────────────────────────
    `CREATE TABLE IF NOT EXISTS transporters (
      id                SERIAL PRIMARY KEY,
      company_id        INTEGER NOT NULL,
      name              TEXT NOT NULL,
      gstin             TEXT,
      transporter_id    TEXT,
      contact_name      TEXT,
      contact_mobile    TEXT,
      notes             TEXT,
      is_active         BOOLEAN NOT NULL DEFAULT TRUE,
      created_at        TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW(),
      updated_at        TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW()
    )`,

    // ── Transport / E-Way Bill: Vehicle Master ─────────────────────────────
    `CREATE TABLE IF NOT EXISTS vehicles (
      id                SERIAL PRIMARY KEY,
      company_id        INTEGER NOT NULL,
      vehicle_number    TEXT NOT NULL,
      vehicle_type      TEXT NOT NULL DEFAULT 'regular',
      notes             TEXT,
      is_active         BOOLEAN NOT NULL DEFAULT TRUE,
      created_at        TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW()
    )`,

    // ── Transport / E-Way Bill: Dispatch Module ────────────────────────────
    `CREATE TABLE IF NOT EXISTS dispatches (
      id                        SERIAL PRIMARY KEY,
      company_id                INTEGER NOT NULL,
      invoice_id                INTEGER REFERENCES invoices(id) ON DELETE CASCADE,
      invoice_no                TEXT,
      transporter_id            INTEGER,
      transporter_name          TEXT,
      transporter_gstin         TEXT,
      vehicle_id                INTEGER,
      vehicle_number            TEXT,
      lr_number                 TEXT,
      transport_mode            TEXT NOT NULL DEFAULT 'road',
      distance_km               INTEGER,
      eway_bill_status          TEXT NOT NULL DEFAULT 'pending',
      eway_bill_number          TEXT,
      eway_bill_date            TIMESTAMP WITH TIME ZONE,
      eway_bill_validity_date   TIMESTAMP WITH TIME ZONE,
      notes                     TEXT,
      created_by_user_id        INTEGER,
      created_at                TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW(),
      updated_at                TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW()
    )`,
    `CREATE INDEX IF NOT EXISTS dispatches_company_idx ON dispatches(company_id)`,
    `CREATE INDEX IF NOT EXISTS dispatches_invoice_idx ON dispatches(invoice_id)`,

    // ── Commission payments: bulk payment records ──────────────────────────
    `CREATE TABLE IF NOT EXISTS commission_payments (
      id                  SERIAL PRIMARY KEY,
      company_id          INTEGER NOT NULL,
      salesman_id         INTEGER NOT NULL,
      salesman_name       TEXT NOT NULL,
      amount              NUMERIC(12, 2) NOT NULL,
      payment_date        TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW(),
      reference           TEXT,
      note                TEXT,
      created_by_user_id  INTEGER,
      created_at          TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW()
    )`,

    // ── Products: name of the outer packaging (Box, Barrel, Drum, etc.) ────
    `ALTER TABLE products ADD COLUMN IF NOT EXISTS packaging_unit VARCHAR(20) NOT NULL DEFAULT 'Box'`,

    // ── Manufacturing: assembled output staged here until dispatched to
    // Store — assembling no longer credits finished-good stock directly.
    `CREATE TABLE IF NOT EXISTS ready_material_batches (
      id                    SERIAL PRIMARY KEY,
      company_id            INTEGER NOT NULL,
      bom_id                INTEGER,
      product_id            INTEGER NOT NULL,
      product_name          TEXT NOT NULL,
      unit                  TEXT NOT NULL,
      qty                   NUMERIC(12, 3) NOT NULL,
      batches               NUMERIC(12, 3) NOT NULL DEFAULT 1,
      worker_id             INTEGER,
      worker_name           TEXT NOT NULL,
      status                TEXT NOT NULL DEFAULT 'ready',
      adjustment_reason     TEXT,
      material_transfer_id  INTEGER,
      dispatched_at         TIMESTAMP WITH TIME ZONE,
      workload_card_id      INTEGER,
      created_by_user_id    INTEGER,
      created_at            TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW(),
      updated_at            TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW()
    )`,
    `CREATE INDEX IF NOT EXISTS ready_material_batches_company_idx ON ready_material_batches(company_id)`,
    `CREATE INDEX IF NOT EXISTS ready_material_batches_status_idx ON ready_material_batches(status)`,

    // ── Number series: display format template (e.g. "INV/YYYY/MM/SEQ") ───
    // Missing on installs older than this column — without it, the very
    // first use of any brand-new series type (a new company's first
    // invoice, or first use of a document type like purchase orders) fails
    // with "column format_string does not exist".
    `ALTER TABLE number_series ADD COLUMN IF NOT EXISTS format_string TEXT`,

    // ── Expenses: which Cash Book account the expense was paid from ────────
    // Nullable so older rows (created before this column existed) don't
    // break — backfillExpenseAccounts() below fills them in once.
    `ALTER TABLE expenses ADD COLUMN IF NOT EXISTS account_id INTEGER`,

    // ── Expenses: Direct / Indirect ───────────────────────────────────────
    // Each category has a default type (an existing category gets one from
    // its name, once: freight, labour, wages, packing… are direct); each
    // entry stores its own. Entries made before this stay NULL = indirect.
    `ALTER TABLE expense_categories ADD COLUMN IF NOT EXISTS expense_type TEXT`,
    `UPDATE expense_categories SET expense_type = CASE
       WHEN name ~* '(freight|cartage|carriage|inward|labou?r|wage|majdoori|mazdoori|hamali|loading|packing|factory|fuel|job ?work|production|raw)'
       THEN 'direct' ELSE 'indirect' END
     WHERE expense_type IS NULL`,
    `ALTER TABLE expense_categories ALTER COLUMN expense_type SET DEFAULT 'indirect'`,
    `ALTER TABLE expenses ADD COLUMN IF NOT EXISTS expense_type TEXT`,

    // ── Payments: role of the user who logged the payment ─────────────────
    // Distinguishes store-user payments (accepted by the admin from the Cash
    // Book) from salesman payments (approved on the Payments page).
    `ALTER TABLE payments ADD COLUMN IF NOT EXISTS created_by_role TEXT`,

    // ── Invoices: flat post-total discount, mirrored as a reporting expense ─
    `ALTER TABLE invoices ADD COLUMN IF NOT EXISTS bill_discount NUMERIC(12, 2) NOT NULL DEFAULT 0`,
    `ALTER TABLE expenses ADD COLUMN IF NOT EXISTS invoice_id INTEGER`,

    // ── Vendor ledger: purchases were posted to the wrong column ───────────
    // Every "purchase" ledger_entries row used to put the amount in `credit`
    // (formal double-entry: a liability increase is a credit). This app's
    // ledger views instead follow the personal-khata convention throughout
    // (debit = value received, growing what we owe; credit = a payment we
    // made, shrinking it) — matching what a Payment row already did. Swaps
    // every existing purchase row to match; a purchase entry with a nonzero
    // credit is unambiguously one of these old rows, since new ones are only
    // ever written to debit, so this can't misfire on a legitimate credit.
    `UPDATE ledger_entries SET debit = credit, credit = 0 WHERE type = 'purchase' AND credit > 0 AND debit = 0`,

    // ── Customer follow-ups: contact log for the Inactive Customers page ──
    // One row per contact attempt (see customer-follow-ups.ts routes). This
    // table was missing on installs from before that feature shipped, which
    // made GET /customers/inactive throw and the page silently show "no
    // inactive customers" instead of an error.
    `CREATE TABLE IF NOT EXISTS customer_follow_ups (
      id                  SERIAL PRIMARY KEY,
      company_id          INTEGER NOT NULL,
      customer_id         INTEGER NOT NULL REFERENCES entities(id),
      remark              TEXT NOT NULL,
      created_by_user_id  INTEGER,
      created_by_name     TEXT,
      created_at          TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW()
    )`,
    `CREATE INDEX IF NOT EXISTS customer_follow_ups_company_idx ON customer_follow_ups(company_id)`,
    `CREATE INDEX IF NOT EXISTS customer_follow_ups_customer_idx ON customer_follow_ups(customer_id)`,

    // ── Entities: backfill missing codes ───────────────────────────────────
    // Auto-generated codes (e.g. "0001") only started being assigned once
    // this feature shipped — every entity created before that has code =
    // NULL, which made "search by code" in Change Customer silently match
    // nothing for any existing customer. Assigns each NULL-code row the next
    // number from its company's shared entity_code_sequence counter (same
    // source generateEntityCode() uses for new entities) and advances that
    // counter as it goes, so it can't be re-run into a collision later.
    // Idempotent: once every row has a code, the WHERE clause matches
    // nothing and this is a no-op on every future boot.
    `DO $$
     DECLARE
       r RECORD;
       next_num INTEGER;
     BEGIN
       FOR r IN SELECT id, company_id FROM entities WHERE code IS NULL ORDER BY company_id, id LOOP
         INSERT INTO entity_code_sequence (company_id, entity_type, last_number)
         VALUES (r.company_id, 'all', 0)
         ON CONFLICT (company_id, entity_type) DO NOTHING;

         UPDATE entity_code_sequence SET last_number = last_number + 1
         WHERE company_id = r.company_id AND entity_type = 'all'
         RETURNING last_number INTO next_num;

         UPDATE entities SET code = LPAD(next_num::text, 4, '0') WHERE id = r.id;
       END LOOP;
     END $$`,

    // ── Customers: "remind me in N days" snooze for Inactive Customers ────
    // Set when a customer says "I'll order in N days" — hides them from the
    // list until this timestamp passes, then they reappear automatically.
    `ALTER TABLE entities ADD COLUMN IF NOT EXISTS inactive_reminder_until TIMESTAMP WITH TIME ZONE`,

    // ── Products: pricing mode + per-tier discount percentages ────────────
    // Missing on installs from before this feature shipped, which made every
    // GET /products (and therefore the whole Product Catalog page) throw.
    `ALTER TABLE products ADD COLUMN IF NOT EXISTS pricing_mode TEXT NOT NULL DEFAULT 'direct'`,
    `ALTER TABLE products ADD COLUMN IF NOT EXISTS retail_discount_pct NUMERIC(5, 2)`,
    `ALTER TABLE products ADD COLUMN IF NOT EXISTS retail_non_gst_discount_pct NUMERIC(5, 2)`,
    `ALTER TABLE products ADD COLUMN IF NOT EXISTS wholesale_discount_pct NUMERIC(5, 2)`,
    `ALTER TABLE products ADD COLUMN IF NOT EXISTS wholesale_non_gst_discount_pct NUMERIC(5, 2)`,

    // ── SaaS portal: pricing-page plan tiers, payment history, public site ──
    // subscriptions.planName is the billing CYCLE (monthly/quarterly/...);
    // planTier is the separate pricing-page tier (Starter/Business/...) a
    // subscription is on. subscriptions itself is one row per company, so
    // payment history needs its own table.
    `ALTER TABLE subscriptions ADD COLUMN IF NOT EXISTS plan_tier TEXT`,
    `CREATE TABLE IF NOT EXISTS subscription_plans (
      id              SERIAL PRIMARY KEY,
      slug            TEXT NOT NULL UNIQUE,
      name            TEXT NOT NULL,
      tagline         TEXT,
      price_monthly   NUMERIC(12, 2) NOT NULL DEFAULT 0,
      max_users       INTEGER,
      max_companies   INTEGER,
      features        JSONB NOT NULL DEFAULT '[]',
      trial_days      INTEGER NOT NULL DEFAULT 0,
      is_active       BOOLEAN NOT NULL DEFAULT TRUE,
      sort_order      INTEGER NOT NULL DEFAULT 0,
      created_at      TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW(),
      updated_at      TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW()
    )`,
    `CREATE TABLE IF NOT EXISTS subscription_payments (
      id                   SERIAL PRIMARY KEY,
      company_id           INTEGER NOT NULL,
      subscription_id      INTEGER NOT NULL,
      plan_tier            TEXT NOT NULL,
      billing_cycle        TEXT NOT NULL,
      amount               NUMERIC(12, 2) NOT NULL,
      currency             TEXT NOT NULL DEFAULT 'INR',
      gateway              TEXT NOT NULL DEFAULT 'razorpay',
      razorpay_order_id    TEXT NOT NULL UNIQUE,
      razorpay_payment_id  TEXT UNIQUE,
      razorpay_signature   TEXT,
      status               TEXT NOT NULL DEFAULT 'pending',
      created_at           TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW(),
      verified_at          TIMESTAMP WITH TIME ZONE
    )`,
    `CREATE INDEX IF NOT EXISTS subscription_payments_company_idx ON subscription_payments(company_id)`,
    `CREATE INDEX IF NOT EXISTS subscription_payments_subscription_idx ON subscription_payments(subscription_id)`,
    `CREATE TABLE IF NOT EXISTS demo_requests (
      id             SERIAL PRIMARY KEY,
      name           TEXT NOT NULL,
      business_name  TEXT,
      mobile         TEXT NOT NULL,
      email          TEXT,
      business_type  TEXT,
      num_users      INTEGER,
      message        TEXT,
      status         TEXT NOT NULL DEFAULT 'new',
      created_at     TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW()
    )`,
    // Demo Leads tab: a follow-up note per lead and when it last changed.
    `ALTER TABLE demo_requests ADD COLUMN IF NOT EXISTS notes TEXT`,
    `ALTER TABLE demo_requests ADD COLUMN IF NOT EXISTS updated_at TIMESTAMP WITH TIME ZONE`,
    // Subscription reminders are per billing period (period_end), so a renewed
    // subscription gets reminders again; emailed_at records the customer email.
    `ALTER TABLE subscription_alerts ADD COLUMN IF NOT EXISTS period_end DATE`,
    `ALTER TABLE subscription_alerts ADD COLUMN IF NOT EXISTS emailed_at TIMESTAMP WITH TIME ZONE`,
    // Older alerts belong to the subscription's current period — stamping them
    // keeps the first run after this change from re-sending them as emails.
    `UPDATE subscription_alerts a
       SET period_end = (s.subscription_end_date AT TIME ZONE 'Asia/Kolkata')::date
     FROM subscriptions s
     WHERE s.id = a.subscription_id AND a.period_end IS NULL`,
    `CREATE UNIQUE INDEX IF NOT EXISTS subscription_alert_period_unique
       ON subscription_alerts(subscription_id, alert_type, period_end)`,
    `DROP INDEX IF EXISTS subscription_alert_type_unique`,
    // Email codes (lib/auth-codes.ts). Only accounts created by website signup
    // get login_otp_required = true; every existing account stays false and
    // logs in exactly as before.
    `ALTER TABLE users ADD COLUMN IF NOT EXISTS email_verified_at TIMESTAMP WITH TIME ZONE`,
    `ALTER TABLE users ADD COLUMN IF NOT EXISTS login_otp_required BOOLEAN NOT NULL DEFAULT false`,
    // Assembly History (routes/assemblies.ts): recipe + batch count per run.
    `ALTER TABLE workload_cards ADD COLUMN IF NOT EXISTS bom_id INTEGER`,
    `ALTER TABLE workload_cards ADD COLUMN IF NOT EXISTS batches NUMERIC(12, 3)`,
    // Login code email for accounts whose username isn't an email (My Account).
    `ALTER TABLE users ADD COLUMN IF NOT EXISTS otp_email TEXT`,
    // Commission → Settings / TA-DA (lib/commission.ts). salesman_id 0 = the
    // company default rule.
    `CREATE TABLE IF NOT EXISTS commission_settings (
      id          SERIAL PRIMARY KEY,
      company_id  INTEGER NOT NULL,
      salesman_id INTEGER NOT NULL DEFAULT 0,
      method      TEXT NOT NULL DEFAULT 'per_liter',
      rate        NUMERIC(12, 3) NOT NULL DEFAULT 0,
      base        TEXT NOT NULL DEFAULT 'without_gst',
      da_mode     TEXT NOT NULL DEFAULT 'none',
      da_amount   NUMERIC(12, 2) NOT NULL DEFAULT 0,
      da_basis    TEXT NOT NULL DEFAULT 'invoices',
      ta_mode     TEXT NOT NULL DEFAULT 'none',
      ta_rate     NUMERIC(12, 2) NOT NULL DEFAULT 0,
      updated_at  TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW(),
      UNIQUE (company_id, salesman_id)
    )`,
    `CREATE TABLE IF NOT EXISTS product_commission_rates (
      company_id INTEGER NOT NULL,
      product_id INTEGER NOT NULL,
      percent    NUMERIC(6, 3) NOT NULL DEFAULT 0,
      PRIMARY KEY (company_id, product_id)
    )`,
    `CREATE TABLE IF NOT EXISTS salesman_travel_claims (
      id                 SERIAL PRIMARY KEY,
      company_id         INTEGER NOT NULL,
      salesman_id        INTEGER NOT NULL,
      claim_date         DATE NOT NULL,
      km                 NUMERIC(10, 2) NOT NULL DEFAULT 0,
      amount             NUMERIC(12, 2) NOT NULL DEFAULT 0,
      note               TEXT,
      created_by_user_id INTEGER,
      created_at         TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW()
    )`,
    `CREATE INDEX IF NOT EXISTS salesman_travel_claims_company_idx ON salesman_travel_claims(company_id, salesman_id, claim_date)`,
    `CREATE TABLE IF NOT EXISTS allowance_payments (
      id                 SERIAL PRIMARY KEY,
      company_id         INTEGER NOT NULL,
      salesman_id        INTEGER NOT NULL,
      salesman_name      TEXT NOT NULL DEFAULT '',
      period_from        DATE NOT NULL,
      period_to          DATE NOT NULL,
      ta_amount          NUMERIC(12, 2) NOT NULL DEFAULT 0,
      da_amount          NUMERIC(12, 2) NOT NULL DEFAULT 0,
      reference          TEXT,
      note               TEXT,
      created_by_user_id INTEGER,
      created_at         TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW()
    )`,
    `CREATE INDEX IF NOT EXISTS allowance_payments_company_idx ON allowance_payments(company_id, salesman_id)`,
    // "Sign out everywhere" (lib/session-guard.ts): NULL = never used.
    `ALTER TABLE users ADD COLUMN IF NOT EXISTS sessions_valid_after TIMESTAMP WITH TIME ZONE`,
    `CREATE TABLE IF NOT EXISTS auth_challenges (
      id            SERIAL PRIMARY KEY,
      user_id       INTEGER NOT NULL,
      purpose       TEXT NOT NULL,
      token_hash    TEXT NOT NULL UNIQUE,
      code_hash     TEXT NOT NULL,
      email         TEXT NOT NULL,
      payload       JSONB,
      attempts      INTEGER NOT NULL DEFAULT 0,
      send_count    INTEGER NOT NULL DEFAULT 1,
      last_sent_at  TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW(),
      expires_at    TIMESTAMP WITH TIME ZONE NOT NULL,
      consumed_at   TIMESTAMP WITH TIME ZONE,
      created_at    TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW()
    )`,
    `CREATE INDEX IF NOT EXISTS auth_challenges_user_idx ON auth_challenges(user_id, purpose)`,
    `CREATE TABLE IF NOT EXISTS trusted_devices (
      id            SERIAL PRIMARY KEY,
      user_id       INTEGER NOT NULL,
      token_hash    TEXT NOT NULL UNIQUE,
      user_agent    TEXT,
      created_at    TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW(),
      last_used_at  TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW(),
      expires_at    TIMESTAMP WITH TIME ZONE NOT NULL
    )`,
    `CREATE INDEX IF NOT EXISTS trusted_devices_user_idx ON trusted_devices(user_id)`,
    // Old challenges/devices are useless after they expire — keep tables small.
    `DELETE FROM auth_challenges WHERE created_at < NOW() - INTERVAL '7 days'`,
    `DELETE FROM trusted_devices WHERE expires_at < NOW()`,
    `CREATE TABLE IF NOT EXISTS faqs (
      id          SERIAL PRIMARY KEY,
      question    TEXT NOT NULL,
      answer      TEXT NOT NULL,
      sort_order  INTEGER NOT NULL DEFAULT 0,
      is_active   BOOLEAN NOT NULL DEFAULT TRUE,
      created_at  TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW()
    )`,
    // Mirror of the company's current custom domain (active, else pending) —
    // the real state lives in company_domains below (see lib/custom-domains.ts).
    `ALTER TABLE companies ADD COLUMN IF NOT EXISTS custom_domain TEXT`,
    `ALTER TABLE companies ADD COLUMN IF NOT EXISTS custom_domain_status TEXT`,
    // Customer custom domains: at most one 'active' and one 'pending' per
    // company, so a change of domain never breaks the working one until the
    // new one's DNS verifies.
    `CREATE TABLE IF NOT EXISTS company_domains (
      id                  SERIAL PRIMARY KEY,
      company_id          INTEGER NOT NULL,
      domain              TEXT NOT NULL UNIQUE,
      status              TEXT NOT NULL DEFAULT 'pending',
      railway_domain_id   TEXT,
      dns_records         JSONB NOT NULL DEFAULT '[]',
      certificate_status  TEXT,
      last_checked_at     TIMESTAMP WITH TIME ZONE,
      last_error          TEXT,
      dns_verified_at     TIMESTAMP WITH TIME ZONE,
      activated_at        TIMESTAMP WITH TIME ZONE,
      created_at          TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW()
    )`,
    `CREATE UNIQUE INDEX IF NOT EXISTS company_domains_one_active ON company_domains(company_id) WHERE status = 'active'`,
    `CREATE UNIQUE INDEX IF NOT EXISTS company_domains_one_pending ON company_domains(company_id) WHERE status = 'pending'`,
    // Carry over domains saved by the earlier "just store it" version. Safe to
    // re-run: the companies columns are kept in sync with this table.
    `INSERT INTO company_domains (company_id, domain, status, activated_at)
     SELECT id, lower(custom_domain), COALESCE(custom_domain_status, 'pending'),
            CASE WHEN custom_domain_status = 'active' THEN NOW() END
       FROM companies WHERE custom_domain IS NOT NULL
     ON CONFLICT DO NOTHING`,
    // Portal "Forgot password" — only a hash of the token is ever stored.
    `CREATE TABLE IF NOT EXISTS password_reset_tokens (
      id          SERIAL PRIMARY KEY,
      user_id     INTEGER NOT NULL,
      token_hash  TEXT NOT NULL UNIQUE,
      expires_at  TIMESTAMP WITH TIME ZONE NOT NULL,
      used_at     TIMESTAMP WITH TIME ZONE,
      created_at  TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW()
    )`,
    `CREATE INDEX IF NOT EXISTS password_reset_tokens_user_idx ON password_reset_tokens(user_id)`,
    // ── Non-GST Data Cleanup (lib/non-gst-cleanup.ts) ──
    // A "deleted" bill keeps status 'saved' so every report total is unchanged;
    // deleted_at only hides it from lists and from non-admins.
    `ALTER TABLE invoices ADD COLUMN IF NOT EXISTS deleted_at TIMESTAMP WITH TIME ZONE`,
    `ALTER TABLE invoices ADD COLUMN IF NOT EXISTS deleted_by_user_id INTEGER`,
    `ALTER TABLE invoices ADD COLUMN IF NOT EXISTS delete_job_id INTEGER`,
    `ALTER TABLE invoices ADD COLUMN IF NOT EXISTS legal_hold BOOLEAN NOT NULL DEFAULT false`,
    // Quotation → invoice conversion (POST /invoices with fromQuotationId).
    `ALTER TABLE invoices ADD COLUMN IF NOT EXISTS source_quotation_id INTEGER`,
    `CREATE INDEX IF NOT EXISTS invoices_source_quotation_idx ON invoices(source_quotation_id) WHERE source_quotation_id IS NOT NULL`,
    `ALTER TABLE purchases ADD COLUMN IF NOT EXISTS deleted_at TIMESTAMP WITH TIME ZONE`,
    `ALTER TABLE purchases ADD COLUMN IF NOT EXISTS deleted_by_user_id INTEGER`,
    `ALTER TABLE purchases ADD COLUMN IF NOT EXISTS delete_job_id INTEGER`,
    `ALTER TABLE purchases ADD COLUMN IF NOT EXISTS legal_hold BOOLEAN NOT NULL DEFAULT false`,
    // CC (cash credit) account settings (routes/cc-account.ts).
    `ALTER TABLE accounts ADD COLUMN IF NOT EXISTS is_cc BOOLEAN NOT NULL DEFAULT false`,
    `ALTER TABLE accounts ADD COLUMN IF NOT EXISTS cc_credit_limit NUMERIC(14, 2) NOT NULL DEFAULT 0`,
    `ALTER TABLE accounts ADD COLUMN IF NOT EXISTS cc_interest_rate NUMERIC(6, 2) NOT NULL DEFAULT 0`,
    `ALTER TABLE accounts ADD COLUMN IF NOT EXISTS cc_sweep_pct NUMERIC(5, 2) NOT NULL DEFAULT 90`,
    `CREATE TABLE IF NOT EXISTS non_gst_cleanup_settings (
      id            SERIAL PRIMARY KEY,
      company_id    INTEGER NOT NULL,
      category      TEXT NOT NULL,
      enabled       BOOLEAN NOT NULL DEFAULT false,
      frequency     TEXT NOT NULL DEFAULT 'monthly',
      min_age_days  INTEGER NOT NULL DEFAULT 90,
      next_run_at   TIMESTAMP WITH TIME ZONE,
      last_run_at   TIMESTAMP WITH TIME ZONE,
      last_job_id   INTEGER,
      updated_at    TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW(),
      CONSTRAINT non_gst_cleanup_settings_company_category_unique UNIQUE (company_id, category)
    )`,
    // Schedules saved before deletes became permanent stay off until re-saved.
    `ALTER TABLE non_gst_cleanup_settings ADD COLUMN IF NOT EXISTS permanent BOOLEAN NOT NULL DEFAULT false`,
    // Discount a supplier gave on a Payment Out (routes/accounts.ts) — profit.
    `ALTER TABLE account_transactions ADD COLUMN IF NOT EXISTS discount NUMERIC(14, 2) NOT NULL DEFAULT 0`,
    // Product → "Show MRP on invoice" (an MRP column in the printed bill).
    `ALTER TABLE products ADD COLUMN IF NOT EXISTS show_mrp_on_invoice BOOLEAN NOT NULL DEFAULT false`,
    // ── Job Cards (Manufacturing → Job Cards; routes/job-cards.ts) ──
    `CREATE TABLE IF NOT EXISTS job_card_plans (
      id              SERIAL PRIMARY KEY,
      company_id      INTEGER NOT NULL,
      product_id      INTEGER NOT NULL REFERENCES products(id),
      plan_date       DATE NOT NULL,
      target_qty      NUMERIC(12, 3) NOT NULL,
      worker_id       INTEGER,
      worker_name     TEXT,
      note            TEXT,
      created_by_name TEXT,
      created_at      TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW(),
      updated_at      TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW()
    )`,
    `CREATE UNIQUE INDEX IF NOT EXISTS job_card_plans_company_product_date_uq ON job_card_plans(company_id, product_id, plan_date)`,
    `CREATE TABLE IF NOT EXISTS job_cards (
      id          SERIAL PRIMARY KEY,
      company_id  INTEGER NOT NULL,
      product_id  INTEGER NOT NULL REFERENCES products(id),
      job_no      TEXT NOT NULL,
      opened_at   TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW(),
      closed_at   TIMESTAMP WITH TIME ZONE
    )`,
    `CREATE UNIQUE INDEX IF NOT EXISTS job_cards_company_product_open_uq ON job_cards(company_id, product_id) WHERE closed_at IS NULL`,
    `CREATE INDEX IF NOT EXISTS job_cards_company_idx ON job_cards(company_id)`,
    // ── Barcode and Part No. on products (Inventory product form) ──
    `ALTER TABLE products ADD COLUMN IF NOT EXISTS barcode TEXT`,
    `ALTER TABLE products ADD COLUMN IF NOT EXISTS part_no TEXT`,
    `CREATE UNIQUE INDEX IF NOT EXISTS products_company_barcode_uq ON products(company_id, barcode)
       WHERE barcode IS NOT NULL AND deleted_at IS NULL`,
    // ── Services (Inventory → Add Service) ──
    // A service is a products row with item_type 'service'. It never holds
    // stock: whatever path moves stock (sale, edit, cancel, return, purchase,
    // adjustment, import…), these triggers keep a service's stock at 0 and
    // drop its stock_movements rows, so no route has to special-case it.
    `ALTER TABLE products ADD COLUMN IF NOT EXISTS item_type TEXT NOT NULL DEFAULT 'product'`,
    `CREATE OR REPLACE FUNCTION service_keeps_no_stock() RETURNS trigger AS $$
     BEGIN
       IF NEW.item_type = 'service' THEN
         NEW.current_stock := 0;
         NEW.opening_stock := NULL;
         NEW.opening_stock_value := NULL;
         NEW.min_stock_threshold := NULL;
       END IF;
       RETURN NEW;
     END $$ LANGUAGE plpgsql`,
    `DROP TRIGGER IF EXISTS products_service_no_stock ON products`,
    `CREATE TRIGGER products_service_no_stock BEFORE INSERT OR UPDATE ON products
     FOR EACH ROW EXECUTE FUNCTION service_keeps_no_stock()`,
    `CREATE OR REPLACE FUNCTION service_skips_stock_movement() RETURNS trigger AS $$
     BEGIN
       IF EXISTS (SELECT 1 FROM products WHERE id = NEW.product_id AND item_type = 'service') THEN
         RETURN NULL;
       END IF;
       RETURN NEW;
     END $$ LANGUAGE plpgsql`,
    `DROP TRIGGER IF EXISTS stock_movements_skip_service ON stock_movements`,
    `CREATE TRIGGER stock_movements_skip_service BEFORE INSERT ON stock_movements
     FOR EACH ROW EXECUTE FUNCTION service_skips_stock_movement()`,
    // ── Platform maintenance notices (lib/platform-notices.ts) ──
    `CREATE TABLE IF NOT EXISTS platform_notices (
      id                  SERIAL PRIMARY KEY,
      title               TEXT NOT NULL,
      message             TEXT NOT NULL DEFAULT '',
      starts_at           TIMESTAMP WITH TIME ZONE NOT NULL,
      ends_at             TIMESTAMP WITH TIME ZONE NOT NULL,
      status              TEXT NOT NULL DEFAULT 'scheduled',
      announced_at        TIMESTAMP WITH TIME ZONE,
      reminded_at         TIMESTAMP WITH TIME ZONE,
      back_sent_at        TIMESTAMP WITH TIME ZONE,
      last_send_count     INTEGER,
      created_by_user_id  INTEGER,
      created_by_name     TEXT,
      created_at          TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW()
    )`,
    `CREATE INDEX IF NOT EXISTS platform_notices_window_idx ON platform_notices(status, starts_at, ends_at)`,
    // Default bill terms used to end with "Subject to Solapur jurisdiction."
    // (routes/settings.ts DEFAULT_PRINT_SETTINGS). Companies that existed then
    // and never saved Print Settings keep exactly those terms; companies
    // created later get the new default without a city.
    `INSERT INTO print_settings (company_id, config)
     SELECT c.id, '{"terms":["Goods once sold will not be taken back.","Interest @ 24% p.a. on overdue bills.","Subject to Solapur jurisdiction."]}'::jsonb
       FROM companies c
      WHERE c.created_at < '2026-11-01T08:30:00Z'
        AND NOT EXISTS (SELECT 1 FROM print_settings p WHERE p.company_id = c.id)
     ON CONFLICT (company_id) DO NOTHING`,
    `UPDATE print_settings p
        SET config = p.config || '{"terms":["Goods once sold will not be taken back.","Interest @ 24% p.a. on overdue bills.","Subject to Solapur jurisdiction."]}'::jsonb
       FROM companies c
      WHERE c.id = p.company_id AND c.created_at < '2026-11-01T08:30:00Z' AND NOT (p.config ? 'terms')`,
    `CREATE TABLE IF NOT EXISTS non_gst_cleanup_jobs (
      id               SERIAL PRIMARY KEY,
      company_id       INTEGER NOT NULL,
      category         TEXT NOT NULL,
      trigger          TEXT NOT NULL,
      action           TEXT NOT NULL,
      date_from        TEXT,
      date_to          TEXT,
      status           TEXT NOT NULL DEFAULT 'running',
      eligible_count   INTEGER NOT NULL DEFAULT 0,
      processed_count  INTEGER NOT NULL DEFAULT 0,
      excluded_count   INTEGER NOT NULL DEFAULT 0,
      total_value      NUMERIC(14, 2) NOT NULL DEFAULT 0,
      idempotency_key  TEXT NOT NULL,
      operator_user_id INTEGER,
      operator_name    TEXT,
      error            TEXT,
      started_at       TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW(),
      finished_at      TIMESTAMP WITH TIME ZONE,
      CONSTRAINT non_gst_cleanup_jobs_idempotency_unique UNIQUE (company_id, idempotency_key)
    )`,
    `CREATE INDEX IF NOT EXISTS non_gst_cleanup_jobs_company_idx ON non_gst_cleanup_jobs(company_id, category)`,
    `CREATE TABLE IF NOT EXISTS non_gst_cleanup_job_items (
      id          SERIAL PRIMARY KEY,
      company_id  INTEGER NOT NULL,
      job_id      INTEGER NOT NULL REFERENCES non_gst_cleanup_jobs(id) ON DELETE CASCADE,
      record_id   INTEGER NOT NULL,
      record_no   TEXT NOT NULL,
      record_date TIMESTAMP WITH TIME ZONE,
      party_name  TEXT,
      amount      NUMERIC(12, 2) NOT NULL DEFAULT 0,
      outcome     TEXT NOT NULL,
      reason      TEXT
    )`,
    `CREATE INDEX IF NOT EXISTS non_gst_cleanup_job_items_job_idx ON non_gst_cleanup_job_items(job_id)`,
    // Books & Audit (lib/books.ts): ledgers the business adds itself (capital,
    // loans, fixed assets, depreciation…) and the Journal vouchers posted to them.
    `CREATE TABLE IF NOT EXISTS book_ledgers (
      id              SERIAL PRIMARY KEY,
      company_id      INTEGER NOT NULL,
      name            TEXT NOT NULL,
      group_code      TEXT NOT NULL,
      opening_balance NUMERIC(14, 2) NOT NULL DEFAULT 0,
      is_active       BOOLEAN NOT NULL DEFAULT true,
      created_at      TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW(),
      CONSTRAINT book_ledgers_company_name_unique UNIQUE (company_id, name)
    )`,
    `CREATE TABLE IF NOT EXISTS journal_vouchers (
      id              SERIAL PRIMARY KEY,
      company_id      INTEGER NOT NULL,
      voucher_no      TEXT NOT NULL,
      voucher_date    DATE NOT NULL,
      narration       TEXT,
      total           NUMERIC(14, 2) NOT NULL DEFAULT 0,
      status          TEXT NOT NULL DEFAULT 'saved',
      created_by_id   INTEGER,
      created_by_name TEXT,
      cancelled_at    TIMESTAMP WITH TIME ZONE,
      created_at      TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW(),
      CONSTRAINT journal_vouchers_company_no_unique UNIQUE (company_id, voucher_no)
    )`,
    `CREATE INDEX IF NOT EXISTS journal_vouchers_company_date_idx ON journal_vouchers(company_id, voucher_date)`,
    `CREATE TABLE IF NOT EXISTS journal_voucher_lines (
      id          SERIAL PRIMARY KEY,
      company_id  INTEGER NOT NULL,
      voucher_id  INTEGER NOT NULL REFERENCES journal_vouchers(id) ON DELETE CASCADE,
      ledger_id   INTEGER NOT NULL REFERENCES book_ledgers(id),
      debit       NUMERIC(14, 2) NOT NULL DEFAULT 0,
      credit      NUMERIC(14, 2) NOT NULL DEFAULT 0
    )`,
    `CREATE INDEX IF NOT EXISTS journal_voucher_lines_voucher_idx ON journal_voucher_lines(voucher_id)`,
    `CREATE INDEX IF NOT EXISTS journal_voucher_lines_ledger_idx ON journal_voucher_lines(company_id, ledger_id)`,
    // Debit Note: goods sent back to a supplier (routes/purchase-returns.ts).
    `CREATE TABLE IF NOT EXISTS purchase_returns (
      id                 SERIAL PRIMARY KEY,
      company_id         INTEGER NOT NULL,
      return_no          TEXT NOT NULL,
      return_date        TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW(),
      purchase_id        INTEGER,
      bill_no            TEXT NOT NULL,
      vendor_id          INTEGER,
      vendor_name        TEXT,
      reason             TEXT,
      subtotal           NUMERIC(12, 2) NOT NULL DEFAULT 0,
      total_tax          NUMERIC(12, 2) NOT NULL DEFAULT 0,
      grand_total        NUMERIC(12, 2) NOT NULL DEFAULT 0,
      status             TEXT NOT NULL DEFAULT 'saved',
      created_by_user_id INTEGER,
      cancelled_at       TIMESTAMP WITH TIME ZONE,
      created_at         TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW(),
      CONSTRAINT purchase_returns_company_no_unique UNIQUE (company_id, return_no)
    )`,
    `CREATE INDEX IF NOT EXISTS purchase_returns_company_idx ON purchase_returns(company_id, return_date)`,
    `CREATE INDEX IF NOT EXISTS purchase_returns_purchase_idx ON purchase_returns(purchase_id)`,
    `CREATE TABLE IF NOT EXISTS purchase_return_items (
      id               SERIAL PRIMARY KEY,
      company_id       INTEGER NOT NULL,
      return_id        INTEGER NOT NULL REFERENCES purchase_returns(id) ON DELETE CASCADE,
      purchase_item_id INTEGER,
      product_id       INTEGER NOT NULL,
      product_name     TEXT NOT NULL,
      qty              NUMERIC(12, 3) NOT NULL,
      unit             TEXT NOT NULL,
      rate             NUMERIC(12, 2) NOT NULL,
      tax_pct          NUMERIC(5, 2) NOT NULL DEFAULT 0,
      amount           NUMERIC(12, 2) NOT NULL
    )`,
    `CREATE INDEX IF NOT EXISTS purchase_return_items_return_idx ON purchase_return_items(return_id)`,
    // Bank Reconciliation (lib/bank-recon.ts): lines read from an uploaded
    // bank statement, each matched to a Cash Book entry or booked from it.
    `CREATE TABLE IF NOT EXISTS bank_statement_lines (
      id              SERIAL PRIMARY KEY,
      company_id      INTEGER NOT NULL,
      account_id      INTEGER NOT NULL,
      txn_date        DATE NOT NULL,
      description     TEXT NOT NULL DEFAULT '',
      ref_no          TEXT,
      debit           NUMERIC(14, 2) NOT NULL DEFAULT 0,
      credit          NUMERIC(14, 2) NOT NULL DEFAULT 0,
      balance         NUMERIC(14, 2),
      line_hash       TEXT NOT NULL,
      file_name       TEXT,
      status          TEXT NOT NULL DEFAULT 'pending',
      matched_kind    TEXT,
      account_txn_id  INTEGER,
      other_txn_id    INTEGER,
      entity_id       INTEGER,
      invoice_id      INTEGER,
      expense_id      INTEGER,
      receipt_no      TEXT,
      matched_label   TEXT,
      matched_by_name TEXT,
      matched_at      TIMESTAMP WITH TIME ZONE,
      created_by_name TEXT,
      created_at      TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW(),
      CONSTRAINT bank_statement_lines_hash_unique UNIQUE (company_id, account_id, line_hash)
    )`,
    `CREATE INDEX IF NOT EXISTS bank_statement_lines_account_idx ON bank_statement_lines(company_id, account_id, status, txn_date)`,
    `CREATE INDEX IF NOT EXISTS bank_statement_lines_txn_idx ON bank_statement_lines(account_txn_id)`,
    // Cheque / PDC register (routes/cheques.ts): cheques received from
    // customers and issued to suppliers, booked in the Cash Book on clearing.
    `CREATE TABLE IF NOT EXISTS cheques (
      id              SERIAL PRIMARY KEY,
      company_id      INTEGER NOT NULL,
      direction       TEXT NOT NULL,
      entity_id       INTEGER,
      party_name      TEXT NOT NULL DEFAULT '',
      cheque_no       TEXT NOT NULL,
      bank_name       TEXT,
      cheque_date     DATE NOT NULL,
      amount          NUMERIC(14, 2) NOT NULL,
      invoice_id      INTEGER,
      status          TEXT NOT NULL DEFAULT 'pending',
      account_id      INTEGER,
      account_txn_id  INTEGER,
      receipt_no      TEXT,
      cleared_on      DATE,
      bounced_on      DATE,
      bounce_reason   TEXT,
      notes           TEXT,
      created_by_name TEXT,
      created_at      TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW()
    )`,
    `CREATE INDEX IF NOT EXISTS cheques_company_idx ON cheques(company_id, status, cheque_date)`,
    // Godowns (routes/godowns.ts): stock kept away from the main store.
    // Billing and purchases keep using the product's total stock; the main
    // godown holds whatever the other godowns don't.
    `CREATE TABLE IF NOT EXISTS godowns (
      id          SERIAL PRIMARY KEY,
      company_id  INTEGER NOT NULL,
      name        TEXT NOT NULL,
      address     TEXT,
      is_active   BOOLEAN NOT NULL DEFAULT true,
      created_at  TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW(),
      CONSTRAINT godowns_company_name_unique UNIQUE (company_id, name)
    )`,
    `CREATE TABLE IF NOT EXISTS godown_stock (
      company_id  INTEGER NOT NULL,
      godown_id   INTEGER NOT NULL REFERENCES godowns(id),
      product_id  INTEGER NOT NULL,
      qty         NUMERIC(14, 3) NOT NULL DEFAULT 0,
      PRIMARY KEY (godown_id, product_id)
    )`,
    `CREATE INDEX IF NOT EXISTS godown_stock_company_idx ON godown_stock(company_id, product_id)`,
    `CREATE TABLE IF NOT EXISTS godown_transfers (
      id              SERIAL PRIMARY KEY,
      company_id      INTEGER NOT NULL,
      transfer_date   DATE NOT NULL,
      from_godown_id  INTEGER,
      to_godown_id    INTEGER,
      product_id      INTEGER NOT NULL,
      product_name    TEXT NOT NULL,
      qty             NUMERIC(14, 3) NOT NULL,
      note            TEXT,
      created_by_name TEXT,
      created_at      TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW()
    )`,
    `CREATE INDEX IF NOT EXISTS godown_transfers_company_idx ON godown_transfers(company_id, transfer_date)`,
    // Batch & expiry (routes/batches.ts), entered against purchase bill items
    // or as opening batches for stock already on hand.
    `CREATE TABLE IF NOT EXISTS product_batches (
      id               SERIAL PRIMARY KEY,
      company_id       INTEGER NOT NULL,
      product_id       INTEGER NOT NULL,
      batch_no         TEXT NOT NULL,
      mfg_date         DATE,
      expiry_date      DATE,
      qty              NUMERIC(14, 3) NOT NULL,
      purchase_id      INTEGER,
      purchase_item_id INTEGER,
      bill_no          TEXT,
      created_by_name  TEXT,
      created_at       TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW()
    )`,
    `CREATE INDEX IF NOT EXISTS product_batches_company_idx ON product_batches(company_id, product_id)`,
    `CREATE UNIQUE INDEX IF NOT EXISTS product_batches_purchase_item_unique ON product_batches(company_id, purchase_item_id) WHERE purchase_item_id IS NOT NULL`,
    // Ready Material is closed: Assemble now puts the output straight into
    // stock. Whatever was still waiting there (made, not yet dispatched)
    // goes into stock once; a negative "deficit" line (stock was already
    // credited before the run was entered) is just closed. Runs on every
    // boot but only finds lines still marked 'ready'.
    `DO $$
    BEGIN
      IF to_regclass('public.ready_material_batches') IS NOT NULL THEN
        WITH moved AS (
          UPDATE ready_material_batches
             SET status = 'dispatched', dispatched_at = NOW(), updated_at = NOW(),
                 adjustment_reason = COALESCE(adjustment_reason || ' · ', '') || 'Ready Material closed — moved to stock'
           WHERE status = 'ready'
          RETURNING company_id, product_id, qty, created_by_user_id
        ), pos AS (
          SELECT m.company_id, m.product_id, SUM(m.qty) AS qty, MIN(m.created_by_user_id) AS uid
            FROM moved m JOIN products p ON p.id = m.product_id AND p.company_id = m.company_id
           WHERE m.qty > 0
           GROUP BY m.company_id, m.product_id
        ), mv AS (
          INSERT INTO stock_movements (company_id, product_id, type, quantity, reason, reference_type, user_id)
          SELECT company_id, product_id, 'inward', qty, 'Ready Material closed — moved to stock', 'ready_closed', COALESCE(uid, 0)
            FROM pos
          RETURNING 1
        )
        UPDATE products p SET current_stock = p.current_stock + pos.qty
          FROM pos WHERE p.id = pos.product_id AND p.company_id = pos.company_id;
      END IF;
    END $$`,
  ];

  for (const sql of patches) {
    try {
      await client.query(sql);
    } catch (err) {
      logger.warn({ err, sql: sql.slice(0, 120) }, "Schema patch failed (non-fatal)");
    }
  }
  logger.info("Schema patches applied");
}

// Seeds the 4 public pricing-page tiers exactly once — only fires while the
// table is empty, so an admin's later edits (via the platform console) are
// never overwritten on a later boot. Prices are placeholders; edit them in
// the database (or a future "Manage Plans" admin tab) before going live.
async function seedSubscriptionPlansIfEmpty(client: pg.Client): Promise<void> {
  const { rows } = await client.query(`SELECT COUNT(*)::int AS n FROM subscription_plans`);
  if (rows[0].n > 0) return;

  const plans: Array<{
    slug: string; name: string; tagline: string; priceMonthly: number;
    maxUsers: number | null; maxCompanies: number | null; features: string[]; trialDays: number; sortOrder: number;
  }> = [
    {
      slug: "starter", name: "Starter", tagline: "For small shops just getting started",
      priceMonthly: 999, maxUsers: 2, maxCompanies: 1, trialDays: 7, sortOrder: 1,
      features: ["GST & Non-GST billing", "Inventory management", "Up to 2 users", "1 company", "Email support"],
    },
    {
      slug: "business", name: "Business", tagline: "For growing businesses with a team",
      priceMonthly: 1999, maxUsers: 10, maxCompanies: 1, trialDays: 7, sortOrder: 2,
      features: ["Everything in Starter", "Purchases & accounting", "Salesman management", "Up to 10 users", "Priority support"],
    },
    {
      slug: "professional", name: "Professional", tagline: "For multi-company operations",
      priceMonthly: 3999, maxUsers: 25, maxCompanies: 5, trialDays: 7, sortOrder: 3,
      features: ["Everything in Business", "Manufacturing module", "Multi-company (up to 5)", "Up to 25 users", "Phone + priority support"],
    },
    {
      slug: "enterprise", name: "Enterprise", tagline: "Custom pricing for large operations",
      priceMonthly: 0, maxUsers: null, maxCompanies: null, trialDays: 0, sortOrder: 4,
      features: ["Everything in Professional", "Unlimited users & companies", "Dedicated account manager", "Custom integrations"],
    },
  ];

  for (const p of plans) {
    await client.query(
      `INSERT INTO subscription_plans (slug, name, tagline, price_monthly, max_users, max_companies, features, trial_days, sort_order)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
       ON CONFLICT (slug) DO NOTHING`,
      [p.slug, p.name, p.tagline, String(p.priceMonthly), p.maxUsers, p.maxCompanies, JSON.stringify(p.features), p.trialDays, p.sortOrder],
    );
  }
  logger.info("Seeded default subscription plan tiers");
}

// Same once-only, never-overwrite pattern as seedSubscriptionPlansIfEmpty —
// an admin's later edits to these FAQs are never clobbered on a later boot.
async function seedFaqsIfEmpty(client: pg.Client): Promise<void> {
  const { rows } = await client.query(`SELECT COUNT(*)::int AS n FROM faqs`);
  if (rows[0].n > 0) return;

  const faqs: Array<[string, string]> = [
    ["What is SHRADHA ERP?", "SHRADHA ERP is a complete business management platform for billing, GST, sales, purchases, inventory, accounting, and manufacturing — all in one place."],
    ["How does the free trial work?", "Starter, Business, and Professional plans include a free trial with no payment required to get started. You can subscribe any time before or after it ends."],
    ["How much does SHRADHA ERP cost?", "Pricing starts at a low monthly rate depending on the plan you choose. See the Pricing page for full details."],
    ["How do I register?", "Click \"Start Free Trial\" or \"Get Started\", fill in your business details, and your account is created instantly."],
    ["How do I make payment?", "Payments are processed securely online via Razorpay — cards, UPI, and net banking are all supported."],
    ["How do I renew my subscription?", "Log in to your Customer Portal, go to \"Manage Subscription\", and click \"Renew Now\"."],
    ["Can I change my plan?", "Yes — you can upgrade your plan any time from the Pricing page or your Customer Portal."],
    ["Can I use multiple companies?", "Business, Professional, and Enterprise plans support running more than one company from a single account."],
    ["Does SHRADHA ERP support GST?", "Yes — GST and Non-GST billing, tax reports, and e-way bills are fully supported."],
    ["How do I access the ERP?", "Once your subscription is active, click \"Open ERP\" from your Customer Portal dashboard."],
    ["Where can I find tutorials?", "Tutorial videos are available from your Customer Portal — this section is being expanded regularly."],
    ["What happens when my subscription expires?", "Your data is never deleted. Simply renew your subscription from the Customer Portal to restore access."],
    ["How do I contact support?", "Use the Contact page to reach us by phone, email, or WhatsApp — or book a demo any time."],
  ];

  for (let i = 0; i < faqs.length; i++) {
    const [question, answer] = faqs[i];
    await client.query(
      `INSERT INTO faqs (question, answer, sort_order) VALUES ($1, $2, $3)`,
      [question, answer, i],
    );
  }
  logger.info("Seeded default FAQs");
}

async function ensureDefaultAdmin(client: pg.Client): Promise<void> {
  // Insert the platform super_admin if it does not exist yet.
  // ON CONFLICT: if the row already exists but has the old role "admin" (pre-fix
  // installs), upgrade it to "super_admin" so the operator can reach the
  // subscription/company management console without being blocked by the
  // company_id NULL → "No tenant context" guard. company_id stays NULL — that
  // is correct and intentional for the cross-tenant super_admin.
  // ON CONFLICT target must match an actual unique constraint/index.
  // After the per-company migration:
  //   - UNIQUE(username)                              → DROPPED
  //   - UNIQUE(company_id, username)                  → covers tenant users
  //   - UNIQUE(username) WHERE (company_id IS NULL)   → covers super_admin (partial index)
  // Use the partial-index form so PostgreSQL can resolve the conflict target.
  const result = await client.query(
    `INSERT INTO public.users (username, password_hash, role, name, is_active)
     VALUES ($1, $2, $3, $4, true)
     ON CONFLICT (username) WHERE (company_id IS NULL) DO UPDATE
       SET role = CASE
             WHEN EXCLUDED.role = 'super_admin' AND public.users.role != 'super_admin'
               THEN 'super_admin'
             ELSE public.users.role
           END,
           company_id = NULL
     RETURNING id, role;`,
    [
      DEFAULT_ADMIN.username,
      hashPassword(DEFAULT_ADMIN.passwordHash),
      DEFAULT_ADMIN.role,
      DEFAULT_ADMIN.name,
    ],
  );

  const row = result.rows[0];
  if (row) {
    logger.info(
      { username: DEFAULT_ADMIN.username, role: row.role },
      "Default super_admin user ensured",
    );
  }
}

/**
 * One-time (but safe to re-run) migration: any user row still holding a raw
 * plaintext password — from before hashing was added, or from the seed data
 * — gets rewritten to a scrypt hash. isHashed() makes this a no-op for rows
 * already migrated, so it's cheap to run on every restart.
 */
async function hashPlaintextPasswords(client: pg.Client): Promise<void> {
  const { rows } = await client.query<{ id: number; password_hash: string }>(
    `SELECT id, password_hash FROM users`,
  );
  let migrated = 0;
  for (const row of rows) {
    if (isHashed(row.password_hash)) continue;
    await client.query(`UPDATE users SET password_hash = $1 WHERE id = $2`, [
      hashPassword(row.password_hash),
      row.id,
    ]);
    migrated++;
  }
  if (migrated > 0) {
    logger.info({ migrated }, "Migrated plaintext passwords to scrypt hashes");
  }
}

// expenses.payment_mode (cash | upi | bank) -> account_transactions.mode enum.
const PAYMENT_MODE_TO_TXN_MODE: Record<string, string> = {
  cash: "cash",
  upi: "upi",
  bank: "bank_transfer",
};

/**
 * One-time (but safe to re-run) migration: expenses created before the
 * account_id column existed never showed up in Cash Book, because nothing
 * ever recorded their cash/bank impact as an account_transactions row. For
 * each such expense, pick the company's active account whose type matches
 * the expense's payment_mode (the two use the same cash/upi/bank values) and
 * post the missing "out" entry, exactly like a fresh expense would today.
 * Only ever touches rows still missing account_id, so it's cheap to re-run.
 */
async function backfillExpenseAccounts(client: pg.Client): Promise<void> {
  const { rows } = await client.query<{
    id: number; company_id: number; amount: string; payment_mode: string; paid_to: string | null; category_name: string;
  }>(
    `SELECT id, company_id, amount, payment_mode, paid_to, category_name FROM expenses WHERE account_id IS NULL`,
  );
  if (rows.length === 0) return;

  const acctCache = new Map<string, { id: number } | null>();
  let migrated = 0;
  for (const row of rows) {
    const cacheKey = `${row.company_id}:${row.payment_mode}`;
    if (!acctCache.has(cacheKey)) {
      const { rows: acctRows } = await client.query<{ id: number }>(
        `SELECT id FROM accounts WHERE company_id = $1 AND type = $2 AND is_active = true ORDER BY id LIMIT 1`,
        [row.company_id, row.payment_mode],
      );
      acctCache.set(cacheKey, acctRows[0] ?? null);
    }
    const acct = acctCache.get(cacheKey) ?? null;
    if (!acct) continue; // No matching account for this company/mode — leave it, nothing sane to link to.

    const amount = Number(row.amount);
    const receiptNo = await generateSeriesNumber(client, "payment_receipt", row.company_id);
    await client.query(
      `INSERT INTO account_transactions
        (company_id, account_id, direction, amount, mode, party_name, notes, receipt_no)
       VALUES ($1,$2,'out',$3,$4,$5,$6,$7)`,
      [
        row.company_id,
        acct.id,
        amount,
        PAYMENT_MODE_TO_TXN_MODE[row.payment_mode] ?? "other",
        row.paid_to,
        `Expense: ${row.category_name} (backfilled)`,
        receiptNo,
      ],
    );
    await client.query(`UPDATE accounts SET current_balance = current_balance - $1 WHERE id = $2`, [amount, acct.id]);
    await client.query(`UPDATE expenses SET account_id = $1 WHERE id = $2`, [acct.id, row.id]);
    migrated++;
  }
  if (migrated > 0) {
    logger.info({ migrated, skipped: rows.length - migrated }, "Backfilled expenses into Cash Book");
  }
}

/**
 * One-time (but safe to re-run) cleanup: a product is only ever supposed to
 * have one 'ready' Ready Material line at a time (Assemble and manual
 * Material Transfer both now merge into an existing one instead of creating
 * a new row), but rows created before that fix are still sitting duplicated
 * — typically a real assembled batch alongside a separate negative deficit
 * row for the same product. Merges every such group into a single row:
 * sums qty/batches, keeps the most recent worker/workload attribution, and
 * clears the deficit note once the combined qty is no longer negative.
 */
async function consolidateReadyMaterialBatches(client: pg.Client): Promise<void> {
  const { rows: groups } = await client.query<{ company_id: number; product_id: number }>(
    `SELECT company_id, product_id FROM ready_material_batches
     WHERE status = 'ready'
     GROUP BY company_id, product_id
     HAVING COUNT(*) > 1`,
  );
  if (groups.length === 0) return;

  let merged = 0;
  for (const group of groups) {
    const { rows: batchRows } = await client.query(
      `SELECT * FROM ready_material_batches
       WHERE company_id = $1 AND product_id = $2 AND status = 'ready'
       ORDER BY created_at ASC`,
      [group.company_id, group.product_id],
    );
    if (batchRows.length < 2) continue;

    const keep = batchRows[0];
    const latest = batchRows[batchRows.length - 1];
    const totalQty = batchRows.reduce((s, b) => s + Number(b.qty), 0);
    const totalBatches = batchRows.reduce((s, b) => s + Number(b.batches), 0);
    const reason = totalQty >= 0 ? null : (batchRows.find((b) => b.adjustment_reason)?.adjustment_reason ?? null);

    await client.query(
      `UPDATE ready_material_batches
       SET qty = $1, batches = $2, worker_id = $3, worker_name = $4, workload_card_id = $5,
           bom_id = $6, adjustment_reason = $7, updated_at = NOW()
       WHERE id = $8`,
      [totalQty, totalBatches, latest.worker_id, latest.worker_name, latest.workload_card_id, latest.bom_id, reason, keep.id],
    );
    await client.query(
      `DELETE FROM ready_material_batches WHERE id = ANY($1::int[])`,
      [batchRows.slice(1).map((b) => b.id)],
    );
    merged++;
  }
  if (merged > 0) {
    logger.info({ merged }, "Consolidated duplicate Ready Material lines");
  }
}

/**
 * Idempotent startup bootstrap. Connects with a dedicated client (so the schema
 * dump's session-level SET statements never leak into the shared pool), creates
 * all tables from the schema file when the database is empty, and ensures the
 * default admin user exists. Never throws — failures are logged so the server
 * can still start and surface its health endpoint.
 */
export async function ensureDatabaseReady(): Promise<void> {
  if (!process.env.DATABASE_URL) {
    logger.error("DATABASE_URL is not set; skipping database bootstrap");
    return;
  }

  const client = new pg.Client({
    connectionString: process.env.DATABASE_URL,
  });

  try {
    await client.connect();

    if (await usersTableExists(client)) {
      logger.info("Database already initialized (users table present)");
    } else {
      await applySchema(client);
    }

    await seedBusinessDataIfEmpty(client);
    await applySchemaPatches(client);
    await seedSubscriptionPlansIfEmpty(client);
    await seedFaqsIfEmpty(client);
    await ensureDefaultAdmin(client);
    await hashPlaintextPasswords(client);
    await backfillExpenseAccounts(client);
    await consolidateReadyMaterialBatches(client);
  } catch (err) {
    logger.error({ err }, "Database bootstrap failed");
  } finally {
    try {
      await client.end();
    } catch (endErr) {
      logger.error({ err: endErr }, "Failed to close bootstrap DB client");
    }
  }
}
