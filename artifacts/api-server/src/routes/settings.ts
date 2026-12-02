import { Router, type IRouter, type Request, type Response, type NextFunction } from "express";
import { eq } from "drizzle-orm";
import { db, usersTable, companiesTable, pool } from "@workspace/db";
import {
  UpdateAppSettingsBody,
  UpdateNumberSeriesBody,
  UpdatePrintSettingsBody,
} from "@workspace/api-zod";
import { buildFromFormatString, computePeriodKey, type SeriesType, SERIES_TYPE_DEFAULTS } from "../lib/number-series";
import { getCompanyId } from "../lib/tenant";

const router: IRouter = Router();

const ALL_SERIES_TYPES: SeriesType[] = [
  "invoice", "gst_invoice", "bill_of_supply", "proforma_invoice",
  "quotation", "sale_return", "delivery_challan", "payment_receipt",
  "sale_order", "purchase_order", "purchase_invoice", "purchase_return",
  "order", "job_card",
];

const DEFAULT_TEMPLATE_KEY = "default_invoice_template";
const DASHBOARD_STOCK_CHARTS_KEY = "dashboard_stock_charts";
const BILLING_SCAN_KEY = "billing_scan";

type BillingScan = { mode: "off" | "barcode" | "part_no"; qty: "add_one" | "ask" };
function parseBillingScan(raw: string | undefined): BillingScan {
  try {
    const v = raw ? JSON.parse(raw) : null;
    return {
      mode: v?.mode === "barcode" || v?.mode === "part_no" ? v.mode : "off",
      qty: v?.qty === "ask" ? "ask" : "add_one",
    };
  } catch {
    return { mode: "off", qty: "add_one" };
  }
}

const DEFAULT_PRINT_SETTINGS = {
  defaultTemplate: "minimal-a5",
  copies: 1,
  copyLabels: true,
  colorMode: "color",
  paperSize: "auto" as "auto" | "A4" | "A5",
  orientation: "auto" as "auto" | "portrait" | "landscape",
  watermarkImage: null as string | null,
  showWatermark: false,
  showLogo: true,
  showQr: true,
  showBankDetails: false,
  showSignature: true,
  showAmountInWords: true,
  showHsn: true,
  showLtrColumn: true,
  showBoxColumn: true,
  showTerms: true,
  fillerRows: true,
  companyName: "",
  gstLegalName: "",
  addressLine: "",
  contact: "",
  email: "",
  gstin: "",
  footerNote: "",
  // No city here — a new company adds its own "Subject to … jurisdiction."
  // (Older companies' Solapur line is kept in their stored config; see the
  // print_settings patch in lib/bootstrap.ts.)
  terms: [
    "Goods once sold will not be taken back.",
    "Interest @ 24% p.a. on overdue bills.",
  ],
  bankName: "",
  bankAccount: "",
  bankIfsc: "",
  bankBranch: "",
  upiId: "",
  qrImage: null as string | null,
  printerA4: "",
  printerA5: "",
  thermalWidth: "72mm",
} as const;

// Beyond the generated schema: `billLogo` is the logo printed on bills (blank =
// the Company Profile logo), and `nonGst` holds Non-GST bills' own settings —
// every print field plus its own logo, used when `enabled` (else Non-GST bills
// print with the main, GST, settings).
const ImageField = UpdatePrintSettingsBody.shape.qrImage;
const NonGstPrintBody = UpdatePrintSettingsBody.extend({ billLogo: ImageField, enabled: UpdatePrintSettingsBody.shape.showLogo });
// `brandLogos`: up to 6 logos of the brands the shop deals in, printed in a
// strip at the foot of every bill (same for GST and Non-GST bills), under the
// `brandLogosTitle` heading.
const MAX_BRAND_LOGOS = 6;
const MAX_BRAND_LOGO_CHARS = 400_000;
const PrintSettingsBody = UpdatePrintSettingsBody.extend({
  billLogo: ImageField,
  nonGst: NonGstPrintBody.nullish(),
  brandLogos: ImageField.array().nullish(),
  brandLogosTitle: ImageField,
});
function brandLogosError(logos: (string | null | undefined)[] | null | undefined, title: string | null | undefined): string | null {
  if (title != null && title.length > 80) return "Brand logos heading must be under 80 characters";
  if (logos == null) return null;
  if (logos.length > MAX_BRAND_LOGOS) return `At most ${MAX_BRAND_LOGOS} brand logos`;
  for (const l of logos) {
    if (typeof l !== "string" || !/^data:image\/(png|jpeg|jpg|webp|gif|svg\+xml);base64,/.test(l)) return "Each brand logo must be an image";
    if (l.length > MAX_BRAND_LOGO_CHARS) return "Each brand logo must be under ~300 KB";
  }
  return null;
}
const MAX_IMAGE_CHARS = 2_000_000;
const imageTooBig = (o: { qrImage?: string | null; watermarkImage?: string | null; billLogo?: string | null } | null | undefined) =>
  !!o && [o.qrImage, o.watermarkImage, o.billLogo].some((v) => v != null && v.length > MAX_IMAGE_CHARS);

async function resolvePrintSettings(companyId: number): Promise<Record<string, unknown>> {
  const r = await pool.query(`SELECT config FROM print_settings WHERE company_id = $1`, [companyId]);
  const stored = (r.rows[0]?.config ?? {}) as Record<string, unknown>;
  const merged: Record<string, unknown> = { ...DEFAULT_PRINT_SETTINGS, ...stored };

  // A company that has never explicitly set a print companyName override
  // would otherwise show a blank/placeholder name on every invoice — fall
  // back to the company's actual registered name, which we always know.
  if (!merged.companyName) {
    const [company] = await db.select({ name: companiesTable.name }).from(companiesTable).where(eq(companiesTable.id, companyId));
    if (company?.name) merged.companyName = company.name;
  }

  return merged;
}

async function requireAdmin(req: Request, res: Response, next: NextFunction): Promise<void> {
  const session = (req as any).session;
  if (!session?.userId) {
    res.status(401).json({ error: "Not authenticated" });
    return;
  }
  const [current] = await db.select().from(usersTable).where(eq(usersTable.id, session.userId));
  if (!current || !current.isActive || current.role !== "admin") {
    res.status(403).json({ error: "Admin access required" });
    return;
  }
  next();
}

function mapSeries(r: any) {
  const d = SERIES_TYPE_DEFAULTS[r.series_type as SeriesType] ?? SERIES_TYPE_DEFAULTS.invoice;
  const fmtStr: string = r.format_string ?? d.formatString;
  const nextNum = Number(r.next_number ?? 1);
  const padding = Number(r.padding ?? d.padding);
  return {
    seriesType: r.series_type,
    prefix: r.prefix ?? d.prefix,
    includeYear: r.include_year ?? d.includeYear,
    includeMonth: r.include_month ?? d.includeMonth,
    yearFormat: r.year_format ?? d.yearFormat,
    separator: r.separator ?? d.separator,
    padding,
    startNumber: Number(r.start_number ?? d.startNumber),
    nextNumber: nextNum,
    resetRule: r.reset_rule ?? d.resetRule,
    periodKey: r.period_key ?? null,
    formatString: fmtStr,
    preview: buildFromFormatString(fmtStr, nextNum, new Date(), padding),
  };
}

function parseDashboardStockCharts(raw: string | undefined): string[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((v) => typeof v === "string") : [];
  } catch {
    return [];
  }
}

async function loadAppSettings(companyId: number): Promise<{ defaultInvoiceTemplate: string | null; dashboardStockCharts: string[]; billingScan: BillingScan }> {
  const r = await pool.query(
    `SELECT key, value FROM app_settings WHERE company_id = $1 AND key = ANY($2)`,
    [companyId, [DEFAULT_TEMPLATE_KEY, DASHBOARD_STOCK_CHARTS_KEY, BILLING_SCAN_KEY]],
  );
  const byKey = new Map(r.rows.map((row: any) => [row.key, row.value]));
  return {
    defaultInvoiceTemplate: byKey.get(DEFAULT_TEMPLATE_KEY) ?? null,
    dashboardStockCharts: parseDashboardStockCharts(byKey.get(DASHBOARD_STOCK_CHARTS_KEY)),
    billingScan: parseBillingScan(byKey.get(BILLING_SCAN_KEY)),
  };
}

// GET /settings — app settings (default invoice template, dashboard chart picks).
router.get("/settings", async (req, res): Promise<void> => {
  const session = (req as any).session;
  if (!session?.userId) {
    res.status(401).json({ error: "Not authenticated" });
    return;
  }
  const companyId = getCompanyId(req);
  res.json(await loadAppSettings(companyId));
});

// PUT /settings — update app settings (admin only).
router.put("/settings", requireAdmin, async (req, res): Promise<void> => {
  const parsed = UpdateAppSettingsBody.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "Invalid input", details: parsed.error.issues });
    return;
  }
  const session = (req as any).session;
  const companyId = getCompanyId(req);
  if (parsed.data.defaultInvoiceTemplate !== undefined) {
    await pool.query(
      `INSERT INTO app_settings (company_id, key, value) VALUES ($1, $2, $3)
       ON CONFLICT (company_id, key) DO UPDATE SET value = EXCLUDED.value, updated_at = NOW()`,
      [companyId, DEFAULT_TEMPLATE_KEY, parsed.data.defaultInvoiceTemplate],
    );
    await pool.query(
      `INSERT INTO audit_log (company_id, action, description, user_id, user_name, metadata)
       VALUES ($1, 'settings_updated', $2, $3, $4, $5)`,
      [
        companyId,
        `Default invoice template set to ${parsed.data.defaultInvoiceTemplate}`,
        session?.userId ?? 1,
        session?.name ?? "Unknown",
        JSON.stringify({ defaultInvoiceTemplate: parsed.data.defaultInvoiceTemplate }),
      ],
    );
  }
  if (parsed.data.dashboardStockCharts !== undefined) {
    await pool.query(
      `INSERT INTO app_settings (company_id, key, value) VALUES ($1, $2, $3)
       ON CONFLICT (company_id, key) DO UPDATE SET value = EXCLUDED.value, updated_at = NOW()`,
      [companyId, DASHBOARD_STOCK_CHARTS_KEY, JSON.stringify(parsed.data.dashboardStockCharts)],
    );
    await pool.query(
      `INSERT INTO audit_log (company_id, action, description, user_id, user_name, metadata)
       VALUES ($1, 'settings_updated', $2, $3, $4, $5)`,
      [
        companyId,
        `Dashboard stock charts set to ${parsed.data.dashboardStockCharts.join(", ") || "none"}`,
        session?.userId ?? 1,
        session?.name ?? "Unknown",
        JSON.stringify({ dashboardStockCharts: parsed.data.dashboardStockCharts }),
      ],
    );
  }
  if (parsed.data.billingScan !== undefined) {
    const v = parseBillingScan(JSON.stringify(parsed.data.billingScan));
    await pool.query(
      `INSERT INTO app_settings (company_id, key, value) VALUES ($1, $2, $3)
       ON CONFLICT (company_id, key) DO UPDATE SET value = EXCLUDED.value, updated_at = NOW()`,
      [companyId, BILLING_SCAN_KEY, JSON.stringify(v)],
    );
    await pool.query(
      `INSERT INTO audit_log (company_id, action, description, user_id, user_name, metadata)
       VALUES ($1, 'settings_updated', $2, $3, $4, $5)`,
      [
        companyId,
        `Billing scan set to ${v.mode === "off" ? "off" : `${v.mode === "barcode" ? "barcode" : "part no."}, ${v.qty === "ask" ? "ask qty" : "+1 per scan"}`}`,
        session?.userId ?? 1,
        session?.name ?? "Unknown",
        JSON.stringify({ billingScan: v }),
      ],
    );
  }
  res.json(await loadAppSettings(companyId));
});

// GET /print-settings
router.get("/print-settings", async (req, res): Promise<void> => {
  const session = (req as any).session;
  if (!session?.userId) {
    res.status(401).json({ error: "Not authenticated" });
    return;
  }
  const companyId = getCompanyId(req);
  res.json(await resolvePrintSettings(companyId));
});

// PUT /print-settings
router.put("/print-settings", requireAdmin, async (req, res): Promise<void> => {
  const parsed = PrintSettingsBody.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "Invalid input", details: parsed.error.issues });
    return;
  }
  const brandErr = brandLogosError(parsed.data.brandLogos, parsed.data.brandLogosTitle);
  if (brandErr) {
    res.status(400).json({ error: brandErr });
    return;
  }
  if (imageTooBig(parsed.data) || imageTooBig(parsed.data.nonGst)) {
    res.status(400).json({ error: "Each image (logo, QR, watermark) must be under ~1.5MB" });
    return;
  }
  const session = (req as any).session;
  const companyId = getCompanyId(req);

  const current = await pool.query(`SELECT config FROM print_settings WHERE company_id = $1`, [companyId]);
  const merged = {
    ...DEFAULT_PRINT_SETTINGS,
    ...((current.rows[0]?.config ?? {}) as Record<string, unknown>),
    ...parsed.data,
  };

  await pool.query(
    `INSERT INTO print_settings (company_id, config) VALUES ($1, $2)
     ON CONFLICT (company_id) DO UPDATE SET config = EXCLUDED.config, updated_at = NOW()`,
    [companyId, JSON.stringify(merged)],
  );
  await pool.query(
    `INSERT INTO audit_log (company_id, action, description, user_id, user_name, metadata)
     VALUES ($1, 'print_settings_updated', $2, $3, $4, $5)`,
    [
      companyId,
      "Invoice print settings updated",
      session?.userId ?? 1,
      session?.name ?? "Unknown",
      // Brand logo images are logged as a count, not the images themselves.
      JSON.stringify(
        parsed.data.brandLogos != null ? { ...parsed.data, brandLogos: `${parsed.data.brandLogos.length} logo(s)` } : parsed.data,
      ),
    ],
  );

  res.json(merged);
});

// GET /company-profile — this company's name + logo (shown on the login
// screen and company switcher). Every tenant manages its own independently.
router.get("/company-profile", async (req, res): Promise<void> => {
  const session = (req as any).session;
  if (!session?.userId) { res.status(401).json({ error: "Not authenticated" }); return; }
  const companyId = getCompanyId(req);
  const [company] = await db.select().from(companiesTable).where(eq(companiesTable.id, companyId));
  if (!company) { res.status(404).json({ error: "Company not found" }); return; }
  res.json({ id: company.id, name: company.name, logo: company.logo ?? null });
});

// PUT /company-profile — update this company's logo (admin only). Logo is a
// base64 data URL, same convention as product images and the super-admin
// subscriptions console — capped well under Postgres's row-size limits.
router.put("/company-profile", requireAdmin, async (req, res): Promise<void> => {
  const { logo } = req.body as { logo?: string | null };
  if (logo != null && (typeof logo !== "string" || logo.length > 2_000_000)) {
    res.status(400).json({ error: "Logo must be a data URL under ~1.5MB" });
    return;
  }
  const session = (req as any).session;
  const companyId = getCompanyId(req);
  const [updated] = await db
    .update(companiesTable)
    .set({ logo: logo ?? null })
    .where(eq(companiesTable.id, companyId))
    .returning();
  if (!updated) { res.status(404).json({ error: "Company not found" }); return; }
  await pool.query(
    `INSERT INTO audit_log (company_id, action, description, user_id, user_name, metadata)
     VALUES ($1, 'company_logo_updated', $2, $3, $4, $5)`,
    [companyId, logo ? "Company logo updated" : "Company logo removed", session?.userId ?? 1, session?.name ?? "Unknown", JSON.stringify({ hasLogo: !!logo })],
  );
  res.json({ id: updated.id, name: updated.name, logo: updated.logo ?? null });
});

// GET /number-series — list all configured document series (admin only).
router.get("/number-series", requireAdmin, async (req, res): Promise<void> => {
  const companyId = getCompanyId(req);
  const r = await pool.query(`SELECT * FROM number_series WHERE company_id = $1`, [companyId]);
  const byType = new Map<string, any>(r.rows.map((row) => [row.series_type, row]));

  const out = ALL_SERIES_TYPES.map((t) => {
    const d = SERIES_TYPE_DEFAULTS[t];
    const existing = byType.get(t);
    if (existing) return mapSeries(existing);
    return mapSeries({
      series_type: t,
      prefix: d.prefix,
      include_year: d.includeYear,
      include_month: d.includeMonth,
      year_format: d.yearFormat,
      separator: d.separator,
      padding: d.padding,
      start_number: d.startNumber,
      next_number: d.startNumber,
      reset_rule: d.resetRule,
      period_key: null,
      format_string: d.formatString,
    });
  });
  res.json(out);
});

// PUT /number-series/:seriesType — update a series config (admin only).
router.put("/number-series/:seriesType", requireAdmin, async (req, res): Promise<void> => {
  // Every series shown on Settings → Document Sequences can be saved (the
  // generated schema only knew invoice / order / quotation, so GST invoice,
  // receipts, returns… were refused).
  const seriesType = String(req.params.seriesType) as SeriesType;
  if (!ALL_SERIES_TYPES.includes(seriesType)) {
    res.status(400).json({ error: "Invalid series type" });
    return;
  }
  const body = UpdateNumberSeriesBody.safeParse(req.body);
  if (!body.success) {
    res.status(400).json({ error: "Invalid input", details: body.error.issues });
    return;
  }
  // The format (e.g. "INV/FY/SEQ") isn't in the generated schema, which strips
  // unknown keys — read it from the raw body so the typed format is saved
  // instead of the default.
  let formatString: string | undefined;
  const rawFormat = (req.body ?? {}).formatString;
  if (rawFormat != null && rawFormat !== "") {
    if (typeof rawFormat !== "string" || rawFormat.trim().length > 60) {
      res.status(400).json({ error: "Format must be text up to 60 characters" });
      return;
    }
    if (!rawFormat.includes("SEQ")) {
      res.status(400).json({ error: "Format must contain SEQ (the running number), e.g. INV/FY/SEQ" });
      return;
    }
    formatString = rawFormat.trim();
  }
  const d = SERIES_TYPE_DEFAULTS[seriesType];
  const b = body.data;
  const session = (req as any).session;
  const companyId = getCompanyId(req);

  // Compute the current period key so the saved nextNumber takes effect immediately
  // (rather than being overridden by a reset when the series is first used).
  const resetRule = b.resetRule ?? d.resetRule;
  const periodKey = computePeriodKey(resetRule, new Date());

  await pool.query(
    `INSERT INTO number_series
       (company_id, series_type, prefix, include_year, include_month, year_format, separator, padding,
        start_number, next_number, reset_rule, format_string, period_key)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)
     ON CONFLICT (company_id, series_type) DO UPDATE SET
       prefix = EXCLUDED.prefix,
       include_year = EXCLUDED.include_year,
       include_month = EXCLUDED.include_month,
       year_format = EXCLUDED.year_format,
       separator = EXCLUDED.separator,
       padding = EXCLUDED.padding,
       start_number = EXCLUDED.start_number,
       next_number = EXCLUDED.next_number,
       reset_rule = EXCLUDED.reset_rule,
       format_string = EXCLUDED.format_string,
       period_key = EXCLUDED.period_key,
       updated_at = NOW()`,
    [
      companyId,
      seriesType,
      b.prefix ?? d.prefix,
      b.includeYear ?? d.includeYear,
      b.includeMonth ?? d.includeMonth,
      b.yearFormat ?? d.yearFormat,
      b.separator ?? d.separator,
      b.padding ?? d.padding,
      b.startNumber ?? d.startNumber,
      b.nextNumber ?? d.startNumber,
      resetRule,
      formatString ?? d.formatString,
      periodKey,
    ],
  );

  await pool.query(
    `INSERT INTO audit_log (company_id, action, description, user_id, user_name, metadata)
     VALUES ($1, 'number_series_updated', $2, $3, $4, $5)`,
    [
      companyId,
      `Number series '${seriesType}' updated`,
      session?.userId ?? 1,
      session?.name ?? "Unknown",
      JSON.stringify(b),
    ],
  );

  const r = await pool.query(
    `SELECT * FROM number_series WHERE company_id = $1 AND series_type = $2`,
    [companyId, seriesType],
  );
  res.json(mapSeries(r.rows[0]));
});

// GET /role-permissions
router.get("/role-permissions", async (req, res): Promise<void> => {
  const session = (req as any).session;
  if (!session?.userId) { res.status(401).json({ error: "Not authenticated" }); return; }
  const companyId = getCompanyId(req);
  const r = await pool.query(`SELECT role, feature, allowed FROM role_permissions WHERE company_id = $1`, [companyId]);
  res.json(r.rows.map((row: any) => ({ role: row.role, feature: row.feature, allowed: row.allowed })));
});

// PUT /role-permissions
router.put("/role-permissions", requireAdmin, async (req, res): Promise<void> => {
  const { permissions } = req.body;
  if (!Array.isArray(permissions)) { res.status(400).json({ error: "permissions must be an array" }); return; }
  const companyId = getCompanyId(req);
  for (const p of permissions) {
    await pool.query(
      `INSERT INTO role_permissions (company_id, role, feature, allowed)
       VALUES ($1, $2, $3, $4)
       ON CONFLICT (company_id, role, feature) DO UPDATE SET allowed = EXCLUDED.allowed`,
      [companyId, p.role, p.feature, p.allowed],
    );
  }
  const r = await pool.query(`SELECT role, feature, allowed FROM role_permissions WHERE company_id = $1`, [companyId]);
  res.json(r.rows.map((row: any) => ({ role: row.role, feature: row.feature, allowed: row.allowed })));
});

export default router;
