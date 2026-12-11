import React from "react";
import { Redirect, useLocation } from "wouter";
import { PieChart, Pie, Cell } from "recharts";
import { useAuth } from "@/contexts/use-auth";
import { homePathForRole } from "@/lib/nav-items";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { clickableProps } from "@/components/ui/clickable";
import {
  ChartContainer,
  ChartTooltip,
  ChartTooltipContent,
  ChartLegend,
  ChartLegendContent,
  type ChartConfig,
} from "@/components/ui/chart";
import {
  useGetDashboardSummary,
  useGetLowStockAlerts,
  useGetCapitalSnapshot,
  getGetCapitalSnapshotQueryKey,
  useGetLitersSold,
  getGetLitersSoldQueryKey,
  useGetLitersBalance,
  getGetLitersBalanceQueryKey,
  useGetAppSettings,
  getGetAppSettingsQueryKey,
  useGetStockBreakdown,
  getGetStockBreakdownQueryKey,
  useGetFinanceOverview,
  getGetFinanceOverviewQueryKey,
  useListWorkloadCards,
  useGetProfitLossReport,
  getGetProfitLossReportQueryKey,
} from "@workspace/api-client-react";
import {
  IndianRupee,
  AlertTriangle,
  TrendingUp,
  Wallet,
  ArrowUpRight,
  ArrowDownRight,
  Factory,
  Droplets,
  ChevronDown,
  PieChartIcon,
  Eye,
  EyeOff,
  Clock,
  Pencil,
} from "lucide-react";
import { Tabs, TabsList, TabsTrigger, TabsContent } from "@/components/ui/tabs";
import { usePlan } from "@/lib/plan";
import { OnboardingChecklist } from "@/components/onboarding-checklist";
import { QuickStockDialog, type QuickStockItem } from "@/components/quick-stock-dialog";

// Fixed, colorblind-validated categorical order (see index.css --stock-pie-*)
// — never cycled arbitrarily, so a given slot always sits next to the same
// neighbors regardless of which company's data is rendered. "Other" is
// deliberately excluded from this list and painted with --muted-foreground
// instead, so the rolled-up bucket never reads as a real category.
const STOCK_PIE_COLORS = [
  "var(--stock-pie-1)",
  "var(--stock-pie-2)",
  "var(--stock-pie-3)",
  "var(--stock-pie-4)",
  "var(--stock-pie-5)",
];
const STOCK_PIE_OTHER_COLOR = "hsl(var(--muted-foreground))";

const STOCK_BREAKDOWN_LABELS: Record<string, string> = {
  brand: "Stock Value by Brand",
  category: "Stock Value by Category",
  product: "Stock Value by Product",
};

const fmtRupee = (v: number) => `₹${v.toLocaleString("en-IN", { maximumFractionDigits: 0 })}`;

// Shared chrome for every dashboard pie (stock breakdowns + finance
// overview): same loading/empty states, same tooltip/legend behavior, same
// "Total" footer. Callers just supply a title, icon, and pre-colored items.
function PieValueCard({
  title,
  icon: Icon,
  items,
  totalValue,
  isLoading,
  emptyMessage,
  testId,
}: {
  title: string;
  icon: typeof PieChartIcon;
  items: { label: string; value: number; fill: string }[];
  totalValue: number;
  isLoading: boolean;
  emptyMessage: string;
  testId: string;
}) {
  const config: ChartConfig = {};
  items.forEach((item) => {
    config[item.label] = { label: item.label, color: item.fill };
  });

  return (
    <Card>
      <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
        <CardTitle className="text-sm font-medium">{title}</CardTitle>
        <Icon className="h-4 w-4 text-blue-500" />
      </CardHeader>
      <CardContent>
        {isLoading ? (
          <div className="h-56 w-full bg-muted rounded animate-pulse" />
        ) : items.length === 0 ? (
          <p className="text-xs text-muted-foreground py-10 text-center">{emptyMessage}</p>
        ) : (
          <>
            <ChartContainer config={config} className="mx-auto aspect-square max-h-56">
              <PieChart>
                <ChartTooltip
                  content={
                    <ChartTooltipContent
                      nameKey="label"
                      formatter={(value, name, item) => (
                        <div className="flex w-full items-center gap-2">
                          <div
                            className="h-2.5 w-2.5 shrink-0 rounded-[2px]"
                            style={{ background: (item.payload as any).fill }}
                          />
                          <span className="flex-1 text-muted-foreground">{name}</span>
                          <span className="font-mono font-medium tabular-nums text-foreground">
                            {fmtRupee(Number(value))}
                          </span>
                        </div>
                      )}
                    />
                  }
                />
                <Pie data={items} dataKey="value" nameKey="label" innerRadius={48} outerRadius={80} strokeWidth={2} stroke="hsl(var(--card))">
                  {items.map((item) => (
                    <Cell key={item.label} fill={item.fill} />
                  ))}
                </Pie>
                <ChartLegend content={<ChartLegendContent nameKey="label" />} />
              </PieChart>
            </ChartContainer>
            <div className="mt-1 text-xs text-muted-foreground text-right" data-testid={testId}>
              Total: {fmtRupee(totalValue)}
            </div>
          </>
        )}
      </CardContent>
    </Card>
  );
}

type SalesCompare = {
  thisMonth: number;
  thisMonthCount: number;
  lastMonthSameDays: number;
  lastMonth: number;
  lastMonthCount: number;
  changePct: number | null;
};

// Sales This Month; for the admin a tap reveals the comparison with last
// month (same days of last month, and last month in full). Fetched only on
// the first tap — nobody else sees or loads it.
interface ReceivablePayable { receivable: number; payable: number; receivableParties: number; payableParties: number }

// Market totals, the same figures Khatabook's two tabs add up to: what the
// business will get (customer dues + vendor advances) and will give (vendor
// dues + customer advances). Tapping a card opens the matching Khatabook tab.
function ReceivablePayableCards() {
  const [, setLocation] = useLocation();
  const [data, setData] = React.useState<ReceivablePayable | null>(null);
  const [hidden, setHidden] = React.useState(false);

  React.useEffect(() => {
    fetch("/api/dashboard/receivable-payable", { credentials: "include" })
      .then((r) => (r.ok ? r.json() : Promise.reject(r.status)))
      .then(setData)
      .catch(() => setHidden(true));
  }, []);

  if (hidden) return null;
  const card = (
    title: string, amount: number | undefined, parties: number | undefined,
    tone: string, Icon: typeof ArrowDownRight, href: string, testId: string,
  ) => (
    <Card className="cursor-pointer select-none transition-colors hover:bg-muted/40" {...clickableProps(() => setLocation(href))} data-testid={testId}>
      <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
        <CardTitle className="text-sm font-medium">{title}</CardTitle>
        <Icon className={`h-4 w-4 ${tone}`} />
      </CardHeader>
      <CardContent>
        {amount === undefined ? (
          <div className="h-8 w-28 bg-muted rounded animate-pulse" />
        ) : (
          <div className={`text-2xl font-bold ${tone}`}>₹{amount.toLocaleString("en-IN", { maximumFractionDigits: 2 })}</div>
        )}
        <p className="text-xs text-muted-foreground">
          {parties === undefined ? " " : `${parties} part${parties === 1 ? "y" : "ies"} — tap for Khatabook`}
        </p>
      </CardContent>
    </Card>
  );
  return (
    <>
      {card("You Will Get", data?.receivable, data?.receivableParties, "text-emerald-600", ArrowDownRight, "/khatabook?tab=customer", "card-you-will-get")}
      {card("You Will Give", data?.payable, data?.payableParties, "text-red-600", ArrowUpRight, "/khatabook?tab=vendor", "card-you-will-give")}
    </>
  );
}

interface OverdueCustomer {
  id: number;
  name: string;
  mobile: string | null;
  balance: number;
  overdue: number;
  oldestDays: number | null;
  hasOpeningBalance: boolean;
}
interface OverdueCustomers { days: number; totalOverdue: number; customers: OverdueCustomer[] }

const OVERDUE_DAY_CHOICES = [10, 15, 30];

// Customers whose payment has been pending longer than N days (server matches
// the Khatabook balance against bills, newest first). Collapsed to a count;
// a tap expands the list inline, and a customer opens their Khatabook.
function OverdueCustomersCard() {
  const [, setLocation] = useLocation();
  const [days, setDays] = React.useState(15);
  const [open, setOpen] = React.useState(false);
  const [data, setData] = React.useState<OverdueCustomers | null>(null);
  const [hidden, setHidden] = React.useState(false);

  React.useEffect(() => {
    let live = true;
    setData(null);
    fetch(`/api/dashboard/overdue-customers?days=${days}`, { credentials: "include" })
      .then((r) => (r.ok ? r.json() : Promise.reject(r.status)))
      .then((d) => live && setData(d))
      .catch(() => live && setHidden(true));
    return () => { live = false; };
  }, [days]);

  if (hidden) return null;
  const list = data?.customers ?? [];
  return (
    <Card
      className="min-w-0 cursor-pointer select-none transition-colors hover:bg-muted/40"
      {...clickableProps(() => setOpen((v) => !v))}
      aria-expanded={open}
      data-testid="card-overdue-customers"
    >
      <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
        <CardTitle className="text-sm font-medium flex items-center gap-2">
          <Clock className="h-4 w-4 text-red-600" /> Overdue Customers
        </CardTitle>
        <ChevronDown className={`h-4 w-4 text-muted-foreground shrink-0 transition-transform ${open ? "rotate-180" : ""}`} />
      </CardHeader>
      <CardContent>
        <div className="flex gap-1 mb-2" onClick={(e) => e.stopPropagation()}>
          {OVERDUE_DAY_CHOICES.map((d) => (
            <button
              key={d}
              type="button"
              onClick={() => setDays(d)}
              className={`rounded-full border px-2.5 py-0.5 text-xs transition-colors ${d === days ? "bg-primary text-primary-foreground border-primary" : "text-muted-foreground hover:bg-muted"}`}
              data-testid={`button-overdue-days-${d}`}
            >
              {d}+ days
            </button>
          ))}
        </div>
        {data === null ? (
          <div className="h-8 w-28 bg-muted rounded animate-pulse" />
        ) : (
          <div className="text-2xl font-bold text-red-600" data-testid="text-overdue-total">{fmtRupee(data.totalOverdue)}</div>
        )}
        <p className="text-xs text-muted-foreground">
          {data === null
            ? " "
            : list.length === 0
              ? `No payment pending over ${days} days`
              : `${list.length} customer${list.length === 1 ? "" : "s"} — tap to ${open ? "hide" : "view"}`}
        </p>
        {open && list.length > 0 && (
          <div className="mt-3 divide-y rounded-lg border overflow-hidden max-h-72 overflow-y-auto" onClick={(e) => e.stopPropagation()}>
            {list.map((c) => (
              <div
                key={c.id}
                className="px-3 py-2 text-sm cursor-pointer hover:bg-muted/40"
                {...clickableProps(() => setLocation(`/khatabook?tab=customer&party=${c.id}`))}
                data-testid={`overdue-customer-${c.id}`}
              >
                <div className="flex items-start justify-between gap-3">
                  <div className="font-medium leading-snug break-words min-w-0">{c.name}</div>
                  <div className="font-mono font-semibold text-red-600 shrink-0">{fmtRupee(c.overdue)}</div>
                </div>
                <div className="mt-0.5 flex flex-wrap gap-x-2 text-xs text-muted-foreground">
                  <span>
                    {c.hasOpeningBalance ? "Since opening balance" : c.oldestDays != null ? `Oldest bill ${c.oldestDays} days` : ""}
                  </span>
                  {c.overdue < c.balance && <span>· Total due {fmtRupee(c.balance)}</span>}
                  {c.mobile && (
                    <a href={`tel:${c.mobile}`} className="text-primary hover:underline" onClick={(e) => e.stopPropagation()}>
                      · {c.mobile}
                    </a>
                  )}
                </div>
              </div>
            ))}
          </div>
        )}
      </CardContent>
    </Card>
  );
}

function SalesThisMonthCard({ total, invoiceCount, canCompare }: { total: number; invoiceCount: number; canCompare: boolean }) {
  const [open, setOpen] = React.useState(false);
  const [data, setData] = React.useState<SalesCompare | null>(null);
  const [failed, setFailed] = React.useState(false);

  React.useEffect(() => {
    if (!open || data) return;
    setFailed(false);
    fetch("/api/dashboard/sales-compare", { credentials: "include" })
      .then((r) => (r.ok ? r.json() : Promise.reject()))
      .then(setData)
      .catch(() => setFailed(true));
  }, [open, data]);

  const up = data?.changePct != null && data.changePct >= 0;
  return (
    <Card info={"Total of this month's bills. Tap the box to compare with last month."}
      className={canCompare ? "cursor-pointer select-none transition-colors hover:bg-muted/40" : undefined}
      {...(canCompare ? { ...clickableProps(() => setOpen((v) => !v)), "aria-expanded": open } : {})}
      data-testid="card-sales-this-month"
    >
      <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
        <CardTitle className="text-sm font-medium">Sales This Month</CardTitle>
        <div className="flex items-center gap-1">
          <IndianRupee className="h-4 w-4 text-muted-foreground" />
          {canCompare && <ChevronDown className={`h-3.5 w-3.5 text-muted-foreground transition-transform ${open ? "rotate-180" : ""}`} />}
        </div>
      </CardHeader>
      <CardContent>
        <div className="text-2xl font-bold">₹{total.toLocaleString()}</div>
        <p className="text-xs text-muted-foreground">
          {invoiceCount} invoices{canCompare ? ` — tap to ${open ? "hide" : "compare with last month"}` : ""}
        </p>
        {open && (
          <div className="mt-3 border-t pt-3 space-y-1.5 text-sm" data-testid="sales-compare">
            {failed ? (
              <p className="text-xs text-destructive">Could not load last month's sales.</p>
            ) : !data ? (
              <p className="text-xs text-muted-foreground">Loading…</p>
            ) : (
              <>
                <div className="flex items-center justify-between gap-2">
                  <span className="text-muted-foreground">Last month, same days</span>
                  <span className="font-semibold tabular-nums">₹{data.lastMonthSameDays.toLocaleString()}</span>
                </div>
                <div className="flex items-center justify-between gap-2">
                  <span className="text-muted-foreground">Change</span>
                  {data.changePct == null ? (
                    <span className="text-xs text-muted-foreground">No sales last month to compare</span>
                  ) : (
                    <span className={`font-semibold tabular-nums ${up ? "text-green-600 dark:text-green-400" : "text-red-600 dark:text-red-400"}`} data-testid="text-sales-change">
                      {up ? "▲" : "▼"} {Math.abs(data.changePct)}% ({up ? "+" : "−"}₹{Math.abs(data.thisMonth - data.lastMonthSameDays).toLocaleString()})
                    </span>
                  )}
                </div>
                <div className="flex items-center justify-between gap-2">
                  <span className="text-muted-foreground">Last month total</span>
                  <span className="tabular-nums">₹{data.lastMonth.toLocaleString()} <span className="text-xs text-muted-foreground">({data.lastMonthCount} bills)</span></span>
                </div>
              </>
            )}
          </div>
        )}
      </CardContent>
    </Card>
  );
}

// One admin-configurable "stock by ..." pie (Settings > Dashboard picks
// which of these render, and in what order). Sorted-descending, top 5 plus
// an "Other" bucket — the API already caps it there, so the pie never
// exceeds ~6 slices (part-to-whole only reads at a glance up to about that
// many).
function StockBreakdownPie({ by }: { by: "brand" | "category" | "product" }) {
  const params = { by };
  const { data, isLoading } = useGetStockBreakdown(params, {
    query: { queryKey: getGetStockBreakdownQueryKey(params) },
  });

  const items = (data?.items ?? []).map((item, i) => ({
    ...item,
    fill: item.label === "Other" ? STOCK_PIE_OTHER_COLOR : STOCK_PIE_COLORS[i % STOCK_PIE_COLORS.length],
  }));

  return (
    <PieValueCard
      title={STOCK_BREAKDOWN_LABELS[by]}
      icon={PieChartIcon}
      items={items}
      totalValue={data?.totalValue ?? 0}
      isLoading={isLoading || !data}
      emptyMessage="No stock on hand yet."
      testId={`text-stock-breakdown-total-${by}`}
    />
  );
}

// Optional "Total Purchase / Total Sale / Due" pie — a whole-business
// snapshot rather than a stock breakdown, so it draws from its own endpoint.
// Off by default (an empty dashboardStockCharts selection); the admin turns
// it on from Settings > Dashboard when they want it.
function FinanceOverviewPie() {
  const { data, isLoading } = useGetFinanceOverview({
    query: { queryKey: getGetFinanceOverviewQueryKey() },
  });

  const items = (data?.items ?? []).map((item, i) => ({
    ...item,
    fill: STOCK_PIE_COLORS[i % STOCK_PIE_COLORS.length],
  }));

  return (
    <PieValueCard
      title="Purchase vs Sale vs Due"
      icon={PieChartIcon}
      items={items}
      totalValue={data?.totalValue ?? 0}
      isLoading={isLoading || !data}
      emptyMessage="No purchase or sales activity yet."
      testId="text-finance-overview-total"
    />
  );
}

// All-time liters flow as a ring: the whole circle is what's been purchased,
// the blue arc is the share still on hand (purchased − sold), and the empty
// gap is the share already sold. Figures are shown in thousands of liters.
function LitersRing({ purchased, sold }: { purchased: number; sold: number }) {
  const size = 116;
  const stroke = 12;
  const r = (size - stroke) / 2;
  const circ = 2 * Math.PI * r;
  const onHand = Math.max(0, purchased - sold);
  const onHandFrac = purchased > 0 ? Math.min(1, onHand / purchased) : 0;
  const dash = onHandFrac * circ;
  const k = (n: number) => (n / 1000).toLocaleString(undefined, { maximumFractionDigits: 1 });

  return (
    <div className="flex items-center gap-5">
      <div className="relative shrink-0" style={{ width: size, height: size }}>
        <svg width={size} height={size} className="-rotate-90" role="img" aria-label="Liters purchased versus sold">
          <circle
            cx={size / 2} cy={size / 2} r={r} fill="none" strokeWidth={stroke}
            stroke="currentColor" className="text-muted-foreground/20"
          />
          <circle
            cx={size / 2} cy={size / 2} r={r} fill="none" strokeWidth={stroke} strokeLinecap="round"
            stroke="currentColor"
            className="text-blue-500 transition-[stroke-dasharray] duration-500"
            strokeDasharray={`${dash} ${circ - dash}`}
          />
        </svg>
        <div className="absolute inset-0 flex flex-col items-center justify-center leading-none">
          <span className="text-lg font-bold tabular-nums" data-testid="text-liters-onhand">{k(onHand)}</span>
          <span className="text-[10px] text-muted-foreground mt-0.5">k L on hand</span>
        </div>
      </div>
      <div className="space-y-2 text-sm">
        <div className="flex items-center gap-2">
          <span className="h-2.5 w-2.5 rounded-full bg-blue-500 shrink-0" />
          <span className="text-muted-foreground">Purchased</span>
          <span className="ml-auto font-semibold tabular-nums" data-testid="text-liters-purchased">{k(purchased)}k L</span>
        </div>
        <div className="flex items-center gap-2">
          <span className="h-2.5 w-2.5 rounded-full bg-muted-foreground/30 shrink-0" />
          <span className="text-muted-foreground">Sold</span>
          <span className="ml-auto font-semibold tabular-nums" data-testid="text-liters-sold-total">{k(sold)}k L</span>
        </div>
        <div className="pt-1 text-xs text-muted-foreground border-t">
          {purchased > 0
            ? `${Math.round((Math.min(sold, purchased) / purchased) * 100)}% of purchased volume sold`
            : "No purchase history yet"}
        </div>
      </div>
    </div>
  );
}

export default function Dashboard() {
  const { user, hasRole } = useAuth();
  const { has: planHas } = usePlan();
  const hasMfg = planHas("manufacturing");

  const isAdmin = hasRole(["admin"]);
  const [showCapitalDetails, setShowCapitalDetails] = React.useState(false);
  const [showGrowthDetails, setShowGrowthDetails] = React.useState(false);
  const [showWorkload, setShowWorkload] = React.useState(false);
  const [showLowStock, setShowLowStock] = React.useState(false);
  // Tapping a low-stock row opens a quick "actual stock in hand" box.
  const [stockFix, setStockFix] = React.useState<QuickStockItem | null>(null);

  if (!isAdmin) {
    // Dashboard is admin only. Anyone else landing on "/" (direct URL,
    // stale bookmark, browser back button, etc.) never sees any version of
    // it — sent straight to their real home page instead.
    return <Redirect to={homePathForRole(user?.role)} />;
  }

  const { data: summary, isLoading: isLoadingSummary } = useGetDashboardSummary();
  const { data: lowStockAlerts } = useGetLowStockAlerts();
  const { data: capital, isLoading: isLoadingCapital } = useGetCapitalSnapshot({
    query: { queryKey: getGetCapitalSnapshotQueryKey(), enabled: isAdmin },
  });
  const { data: litersSold, isLoading: isLoadingLiters } = useGetLitersSold({
    query: { queryKey: getGetLitersSoldQueryKey(), enabled: isAdmin },
  });
  const { data: litersBalance, isLoading: isLoadingLitersBalance } = useGetLitersBalance({
    query: { queryKey: getGetLitersBalanceQueryKey(), enabled: isAdmin },
  });
  // Which "stock by ..." pies to show, and in what order — set in Settings >
  // Dashboard. Empty/not-yet-loaded means none render (no layout jump once
  // it does load, since this card block is additive below the fixed ones).
  const { data: appSettings } = useGetAppSettings({
    query: { queryKey: getGetAppSettingsQueryKey(), enabled: isAdmin },
  });
  const dashboardStockCharts = appSettings?.dashboardStockCharts ?? [];

  // Formats a Date using ITS OWN local fields (year/month/day), not
  // .toISOString() — that converts to UTC first, which silently rolls a
  // local-midnight date back a calendar day in any timezone ahead of UTC
  // (e.g. IST), making "month start" resolve to the last day of the
  // previous month instead of the 1st.
  const toLocalDateStr = (d: Date) =>
    `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;

  const todayStr = toLocalDateStr(new Date());
  // Calendar week (Monday–Sunday), not a rolling 7-day window — so the
  // "Week" profit figure resets to zero on Monday instead of always
  // showing the trailing 7 days.
  const weekStartStr = (() => {
    const d = new Date();
    const dayOfWeek = d.getDay(); // 0 = Sunday, 1 = Monday, ... 6 = Saturday
    const daysSinceMonday = dayOfWeek === 0 ? 6 : dayOfWeek - 1;
    const monday = new Date(d.getFullYear(), d.getMonth(), d.getDate() - daysSinceMonday);
    return toLocalDateStr(monday);
  })();
  const monthStartStr = (() => {
    const d = new Date();
    return toLocalDateStr(new Date(d.getFullYear(), d.getMonth(), 1));
  })();
  const { lastMonthStartStr, lastMonthEndStr } = (() => {
    const d = new Date();
    const start = new Date(d.getFullYear(), d.getMonth() - 1, 1);
    const end = new Date(d.getFullYear(), d.getMonth(), 0);
    return { lastMonthStartStr: toLocalDateStr(start), lastMonthEndStr: toLocalDateStr(end) };
  })();
  const weekProfitParams = { from: weekStartStr, to: todayStr };
  const monthProfitParams = { from: monthStartStr, to: todayStr };
  const lastMonthProfitParams = { from: lastMonthStartStr, to: lastMonthEndStr };
  const { data: weekProfit, isLoading: isLoadingWeekProfit } = useGetProfitLossReport(weekProfitParams, {
    query: { queryKey: getGetProfitLossReportQueryKey(weekProfitParams), enabled: isAdmin },
  });
  const { data: monthProfit, isLoading: isLoadingMonthProfit } = useGetProfitLossReport(monthProfitParams, {
    query: { queryKey: getGetProfitLossReportQueryKey(monthProfitParams), enabled: isAdmin },
  });
  const { data: lastMonthProfit } = useGetProfitLossReport(lastMonthProfitParams, {
    query: { queryKey: getGetProfitLossReportQueryKey(lastMonthProfitParams), enabled: isAdmin },
  });
  // Profit figures start hidden on every dashboard visit (not remembered) so
  // they aren't on screen when someone else is looking; the eye reveals them.
  const [showProfit, setShowProfit] = React.useState(false);

  const { data: workloadCards } = useListWorkloadCards(undefined, { query: { enabled: hasMfg } as any });

  // Mirrors Manufacturing > Workload's own list: every product flagged "Add
  // for Manufacturing" that's currently below its minimum stock threshold —
  // not just ones that already happen to have a workload_cards row, since a
  // low-stock item with no card yet is still production demand the admin
  // needs to see here.
  const activeCardByProduct = new Map<number, any>();
  (workloadCards ?? [])
    .filter((c: any) => c.status === "pending" || c.status === "processing")
    .forEach((c: any) => {
      const prev = activeCardByProduct.get(c.productId);
      if (!prev || new Date(c.createdAt) > new Date(prev.createdAt)) activeCardByProduct.set(c.productId, c);
    });
  // Raw materials (packaging, base oils, etc.) are never sold directly —
  // notForSale is what distinguishes them from a finished product that also
  // happens to be manufactured in-house. Both flags now come straight from
  // the low-stock response, so the split no longer depends on a separate
  // (and previously incomplete) /products fetch.
  const productLowStockAlerts = (lowStockAlerts ?? []).filter((a: any) => !a.notForSale);
  const rawMaterialLowStockAlerts = (lowStockAlerts ?? []).filter((a: any) => a.notForSale);

  const assembledItems = (lowStockAlerts ?? [])
    .filter((a: any) => a.addForManufacturing)
    .map((a: any) => {
      const available = Number(a.currentStock);
      const card = activeCardByProduct.get(a.id);
      const required = card ? Number(card.targetQty) : Math.max(0, Number(a.minStockThreshold) - available);
      return {
        id: a.id,
        productName: a.name,
        unit: a.unit ?? "",
        available,
        minStock: Number(a.minStockThreshold),
        required,
        status: card?.status === "processing" ? "processing" : "pending",
      };
    })
    .sort((a, b) => b.required - a.required);

  const renderLowStockList = (items: any[], emptyMsg: string) =>
    items.length === 0 ? (
      <p className="text-xs text-muted-foreground py-3 text-center">{emptyMsg}</p>
    ) : (
      <div className="divide-y rounded-lg border overflow-hidden max-h-72 overflow-y-auto">
        {items.map((a: any) => (
          // Name on its own full-width line, the quantities under it. Tap the
          // row to type the stock actually in hand.
          <button
            type="button"
            key={a.id}
            onClick={() => setStockFix({ id: a.id, name: a.name, unit: a.unit, currentStock: Number(a.currentStock), minStockThreshold: Number(a.minStockThreshold) })}
            className="flex w-full items-center gap-2 px-3 py-2 text-left text-sm hover:bg-muted/60 focus-visible:outline-none focus-visible:bg-muted/60"
            data-testid={`low-stock-item-${a.id}`}
          >
            <span className="min-w-0 flex-1">
              <span className="block font-medium leading-snug break-words">{a.name}</span>
              <span className="mt-0.5 block text-xs text-muted-foreground">
                Stock <span className="font-mono font-semibold text-destructive">{a.currentStock} {a.unit}</span>
                {" · "}Min <span className="font-mono">{a.minStockThreshold} {a.unit}</span>
              </span>
            </span>
            <span className="flex shrink-0 items-center gap-1 rounded-md border px-2 py-1 text-xs text-primary">
              <Pencil className="h-3 w-3" />Fix
            </span>
          </button>
        ))}
      </div>
    );

  return (
    <div className="space-y-6">
      <QuickStockDialog item={stockFix} onClose={() => setStockFix(null)} />
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-3xl font-bold tracking-tight">Dashboard</h1>
          <p className="text-muted-foreground mt-2">Overview of business performance and alerts.</p>
        </div>
      </div>

      {isAdmin && <OnboardingChecklist />}

      {isAdmin && (
        <div className="grid gap-4 grid-cols-2 sm:grid-cols-3 lg:grid-cols-4">
          <Card info={"What the business is worth today: stock value + money customers owe + cash in accounts − what you owe suppliers − expenses. Tap to see each part."}
            className="border-amber-200 bg-gradient-to-br from-amber-50 to-white dark:from-amber-950/30 dark:to-transparent cursor-pointer select-none"
            {...clickableProps(() => setShowCapitalDetails((v) => !v))}
            aria-expanded={showCapitalDetails}
            data-testid="card-capital"
          >
            <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
              <CardTitle className="text-sm font-medium">Capital</CardTitle>
              <div className="flex items-center gap-1">
                <Wallet className="h-4 w-4 text-amber-600" />
                <ChevronDown className={`h-3.5 w-3.5 text-muted-foreground transition-transform ${showCapitalDetails ? "rotate-180" : ""}`} />
              </div>
            </CardHeader>
            <CardContent>
              {isLoadingCapital || !capital ? (
                <div className="h-8 w-24 bg-muted rounded animate-pulse" />
              ) : (
                <>
                  <div className="text-2xl font-bold" data-testid="text-capital-value">
                    {capital.capitalK.toLocaleString(undefined, { maximumFractionDigits: 2 })}
                    <span className="text-xs text-muted-foreground font-normal ml-1">k</span>
                  </div>
                  {showCapitalDetails && (
                    <div className="mt-2 space-y-0.5 text-[11px]">
                      {[
                        { label: "Inventory", value: capital.inventoryValue, sign: "+" as const },
                        { label: "Receivable", value: capital.receivable, sign: "+" as const },
                        { label: "Cash", value: capital.cashInAccounts, sign: "+" as const },
                        { label: "Supplier Balance", value: capital.payable, sign: "-" as const },
                        { label: "Expenses", value: capital.expenses, sign: "-" as const },
                      ].map((row) => (
                        <div
                          key={row.label}
                          className={`flex justify-between ${row.sign === "-" ? "text-red-600 dark:text-red-400" : "text-muted-foreground"}`}
                          data-testid={`text-capital-${row.label.toLowerCase().replace(/\s+/g, "-")}`}
                        >
                          <span>{row.label}</span>
                          <span className="tabular-nums">
                            {row.sign}₹{Math.abs(row.value).toLocaleString("en-IN", { maximumFractionDigits: 0 })}
                          </span>
                        </div>
                      ))}
                    </div>
                  )}
                </>
              )}
            </CardContent>
          </Card>
          <Card info={"How much Capital went up or down since the last snapshot. Tap to see why it moved."}
            className={capital?.growthBreakdown ? "cursor-pointer select-none" : ""}
            {...(capital?.growthBreakdown
              ? { ...clickableProps(() => setShowGrowthDetails((v) => !v)), "aria-expanded": showGrowthDetails }
              : {})}
            data-testid="card-growth"
          >
            <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
              <CardTitle className="text-sm font-medium">Growth</CardTitle>
              <div className="flex items-center gap-1">
                {capital?.growthK == null ? (
                  <TrendingUp className="h-4 w-4 text-muted-foreground" />
                ) : capital.growthK >= 0 ? (
                  <ArrowUpRight className="h-4 w-4 text-green-600" />
                ) : (
                  <ArrowDownRight className="h-4 w-4 text-red-600" />
                )}
                {capital?.growthBreakdown && (
                  <ChevronDown className={`h-3.5 w-3.5 text-muted-foreground transition-transform ${showGrowthDetails ? "rotate-180" : ""}`} />
                )}
              </div>
            </CardHeader>
            <CardContent>
              {isLoadingCapital || !capital ? (
                <div className="h-8 w-24 bg-muted rounded animate-pulse" />
              ) : capital.growthK == null ? (
                <div className="text-2xl font-bold text-muted-foreground">—</div>
              ) : (
                <>
                <div className={`text-2xl font-bold ${capital.growthK >= 0 ? "text-green-600" : "text-red-600"}`} data-testid="text-growth-value">
                  {capital.growthK >= 0 ? "+" : ""}
                  {capital.growthK.toLocaleString(undefined, { maximumFractionDigits: 2 })}
                  <span className="text-xs text-muted-foreground font-normal ml-1">k</span>
                </div>
                {showGrowthDetails && capital.growthBreakdown && (
                  <div className="mt-2 space-y-0.5 text-[11px]">
                    <div className="text-muted-foreground/70 mb-1">
                      vs {capital.previousDate ?? "previous snapshot"} — why it moved:
                    </div>
                    {capital.growthBreakdown.map((row) => (
                      <div
                        key={row.label}
                        className={`flex justify-between ${row.change < 0 ? "text-red-600 dark:text-red-400" : "text-muted-foreground"}`}
                        data-testid={`text-growth-${row.label.toLowerCase().replace(/\s+/g, "-")}`}
                      >
                        <span>{row.label}</span>
                        <span className="tabular-nums">
                          {row.change >= 0 ? "+" : "-"}₹{Math.abs(row.change).toLocaleString("en-IN", { maximumFractionDigits: 0 })}
                        </span>
                      </div>
                    ))}
                  </div>
                )}
                </>
              )}
            </CardContent>
          </Card>
          <Card info={"Litres sold — of products sold by volume."}>
            <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
              <CardTitle className="text-sm font-medium">Ltr Sale</CardTitle>
              <Droplets className="h-4 w-4 text-sky-600" />
            </CardHeader>
            <CardContent>
              {isLoadingLiters || !litersSold ? (
                <div className="h-8 w-24 bg-muted rounded animate-pulse" />
              ) : (
                <Tabs defaultValue="day">
                  <TabsList className="h-7">
                    <TabsTrigger value="day" className="text-xs px-2 py-0.5">Day</TabsTrigger>
                    <TabsTrigger value="month" className="text-xs px-2 py-0.5">Month</TabsTrigger>
                  </TabsList>
                  <TabsContent value="day">
                    <div className="text-2xl font-bold" data-testid="text-liters-today-value">
                      {litersSold.today.toLocaleString(undefined, { maximumFractionDigits: 2 })}
                      <span className="text-xs text-muted-foreground font-normal ml-1">L</span>
                    </div>
                  </TabsContent>
                  <TabsContent value="month">
                    <div className="text-2xl font-bold" data-testid="text-liters-month-value">
                      {litersSold.thisMonth.toLocaleString(undefined, { maximumFractionDigits: 2 })}
                      <span className="text-xs text-muted-foreground font-normal ml-1">L</span>
                    </div>
                    {(() => {
                      const diff = litersSold.thisMonth - litersSold.lastMonth;
                      const isUp = diff >= 0;
                      return (
                        <div
                          className={`flex items-center gap-1 text-xs font-medium mt-1 ${isUp ? "text-green-600" : "text-red-600"}`}
                          data-testid="text-liters-growth-value"
                        >
                          {isUp ? <ArrowUpRight className="h-3 w-3" /> : <ArrowDownRight className="h-3 w-3" />}
                          {isUp ? "+" : ""}
                          {diff.toLocaleString(undefined, { maximumFractionDigits: 2 })} L vs last month
                        </div>
                      );
                    })()}
                  </TabsContent>
                </Tabs>
              )}
            </CardContent>
          </Card>
          <Card info={"Net profit (sales − cost of goods − expenses). Use the eye button to show or hide it; Month shows the change vs last month."}>
            <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
              <CardTitle className="text-sm font-medium">Profit</CardTitle>
              <button
                type="button"
                onClick={() => setShowProfit((v) => !v)}
                className="text-muted-foreground hover:text-foreground"
                aria-label={showProfit ? "Hide profit" : "Show profit"}
                title={showProfit ? "Hide profit" : "Show profit"}
                data-testid="button-toggle-profit"
              >
                {showProfit ? <Eye className="h-4 w-4" /> : <EyeOff className="h-4 w-4" />}
              </button>
            </CardHeader>
            <CardContent>
              <Tabs defaultValue="week">
                <TabsList className="h-7">
                  <TabsTrigger value="week" className="text-xs px-2 py-0.5">Week</TabsTrigger>
                  <TabsTrigger value="month" className="text-xs px-2 py-0.5">Month</TabsTrigger>
                </TabsList>
                <TabsContent value="week">
                  {!showProfit ? (
                    <div className="text-2xl font-bold text-muted-foreground" data-testid="text-profit-hidden">₹ ••••••</div>
                  ) : isLoadingWeekProfit || !weekProfit ? (
                    <div className="h-8 w-24 bg-muted rounded animate-pulse" />
                  ) : (
                    <div
                      className={`text-2xl font-bold ${weekProfit.netProfit >= 0 ? "text-green-600" : "text-red-600"}`}
                      data-testid="text-profit-week-value"
                    >
                      ₹{weekProfit.netProfit.toLocaleString("en-IN", { maximumFractionDigits: 0 })}
                    </div>
                  )}
                </TabsContent>
                <TabsContent value="month">
                  {!showProfit ? (
                    <div className="text-2xl font-bold text-muted-foreground">₹ ••••••</div>
                  ) : isLoadingMonthProfit || !monthProfit ? (
                    <div className="h-8 w-24 bg-muted rounded animate-pulse" />
                  ) : (
                    <>
                      <div
                        className={`text-2xl font-bold ${monthProfit.netProfit >= 0 ? "text-green-600" : "text-red-600"}`}
                        data-testid="text-profit-month-value"
                      >
                        ₹{monthProfit.netProfit.toLocaleString("en-IN", { maximumFractionDigits: 0 })}
                      </div>
                      {lastMonthProfit && (() => {
                        const diff = monthProfit.netProfit - lastMonthProfit.netProfit;
                        const isUp = diff >= 0;
                        return (
                          <div
                            className={`flex items-center gap-1 text-xs font-medium mt-1 ${isUp ? "text-green-600" : "text-red-600"}`}
                            data-testid="text-profit-growth-value"
                          >
                            {isUp ? <ArrowUpRight className="h-3 w-3" /> : <ArrowDownRight className="h-3 w-3" />}
                            {isUp ? "+" : "-"}₹{Math.abs(diff).toLocaleString("en-IN", { maximumFractionDigits: 0 })} vs last month
                          </div>
                        );
                      })()}
                    </>
                  )}
                </TabsContent>
              </Tabs>
            </CardContent>
          </Card>
        </div>
      )}

      {isAdmin && (
        <Card info={"Litres bought from suppliers compared with litres sold."}>
          <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
            <CardTitle className="text-sm font-medium">Liters Purchased vs Sold</CardTitle>
            <Droplets className="h-4 w-4 text-blue-500" />
          </CardHeader>
          <CardContent>
            {isLoadingLitersBalance || !litersBalance ? (
              <div className="h-28 w-full bg-muted rounded animate-pulse" />
            ) : (
              <LitersRing purchased={litersBalance.purchased} sold={litersBalance.sold} />
            )}
          </CardContent>
        </Card>
      )}

      {isAdmin && dashboardStockCharts.length > 0 && (
        <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
          {dashboardStockCharts.map((by) =>
            by === "finance"
              ? <FinanceOverviewPie key={by} />
              : <StockBreakdownPie key={by} by={by as "brand" | "category" | "product"} />
          )}
        </div>
      )}

      {isLoadingSummary ? (
        <div className="grid gap-4 md:grid-cols-2 lg:grid-cols-4">
          {[...Array(4)].map((_, i) => (
            <Card key={i} className="animate-pulse bg-muted/20">
              <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
                <div className="h-4 w-24 bg-muted rounded"></div>
                <div className="h-4 w-4 bg-muted rounded"></div>
              </CardHeader>
              <CardContent>
                <div className="h-8 w-32 bg-muted rounded mb-2"></div>
                <div className="h-3 w-48 bg-muted rounded"></div>
              </CardContent>
            </Card>
          ))}
        </div>
      ) : summary ? (
        <div className="grid gap-4 grid-cols-1 sm:grid-cols-3">
          <SalesThisMonthCard
            total={summary.totalSalesThisMonth}
            invoiceCount={summary.invoicesThisMonth}
            canCompare={isAdmin}
          />
          {hasRole(["admin", "accountant"]) && <ReceivablePayableCards />}
        </div>
      ) : null}

      {/* Workload + low-stock stay on the dashboard — collapsed to a count,
          a tap expands the list inline (no navigating away). */}
      <div className="grid gap-4 grid-cols-1 sm:grid-cols-2 lg:grid-cols-3">
        {hasRole(["admin", "accountant"]) && <OverdueCustomersCard />}
        {hasMfg && <Card info={"Items running low that should be made — tap to open the list."}
          className="min-w-0 cursor-pointer select-none transition-colors hover:bg-muted/40"
          {...clickableProps(() => setShowWorkload((v) => !v))}
          aria-expanded={showWorkload}
          data-testid="card-manufacturing-workload"
        >
          <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
            <CardTitle className="text-sm font-medium flex items-center gap-2">
              <Factory className="h-4 w-4 text-primary" /> Manufacturing Workload
            </CardTitle>
            <ChevronDown className={`h-4 w-4 text-muted-foreground shrink-0 transition-transform ${showWorkload ? "rotate-180" : ""}`} />
          </CardHeader>
          <CardContent>
            <div className="text-2xl font-bold" data-testid="text-workload-count">{assembledItems.length}</div>
            <p className="text-xs text-muted-foreground">
              {assembledItems.length === 0
                ? "All production up to date"
                : `item${assembledItems.length === 1 ? "" : "s"} to manufacture — tap to ${showWorkload ? "hide" : "view"}`}
            </p>
            {showWorkload && assembledItems.length > 0 && (
              <div
                className="mt-3 divide-y rounded-lg border overflow-hidden max-h-72 overflow-y-auto"
                onClick={(e) => e.stopPropagation()}
              >
                {assembledItems.map((c) => (
                  // Full product name first, then the quantity and status.
                  <div key={c.id} className="px-3 py-2 text-sm" data-testid={`workload-item-${c.id}`}>
                    <div className="font-medium leading-snug break-words">{c.productName}</div>
                    <div className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs">
                      <span className="text-muted-foreground">
                        Make <span className="font-mono font-semibold text-foreground">{c.required.toLocaleString()} {c.unit}</span>
                      </span>
                      <span className="text-muted-foreground">
                        · Stock <span className={`font-mono font-semibold ${c.available <= 0 ? "text-destructive" : "text-amber-600"}`}>{c.available.toLocaleString()} {c.unit}</span>
                        {c.minStock > 0 && <> / Min <span className="font-mono">{c.minStock.toLocaleString()}</span></>}
                      </span>
                      <span className="text-[11px] uppercase text-muted-foreground">{c.status}</span>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </CardContent>
        </Card>}

        <Card info={"Items whose stock is at or below their minimum level."}
          className="min-w-0 cursor-pointer select-none transition-colors hover:bg-muted/40"
          {...clickableProps(() => setShowLowStock((v) => !v))}
          aria-expanded={showLowStock}
          data-testid="card-low-stock-detail"
        >
          <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
            <CardTitle className="text-sm font-medium flex items-center gap-2">
              <AlertTriangle className="h-4 w-4 text-amber-500" /> Low Stock Alerts
            </CardTitle>
            <ChevronDown className={`h-4 w-4 text-muted-foreground shrink-0 transition-transform ${showLowStock ? "rotate-180" : ""}`} />
          </CardHeader>
          <CardContent>
            <div className="text-2xl font-bold" data-testid="text-low-stock-total">
              {productLowStockAlerts.length + rawMaterialLowStockAlerts.length}
            </div>
            <p className="text-xs text-muted-foreground">
              {productLowStockAlerts.length} product{productLowStockAlerts.length === 1 ? "" : "s"}
              {" · "}
              {rawMaterialLowStockAlerts.length} raw material — tap to {showLowStock ? "hide" : "view"}
            </p>
            {showLowStock && (productLowStockAlerts.length + rawMaterialLowStockAlerts.length) > 0 && (
              <div className="mt-3" onClick={(e) => e.stopPropagation()}>
                <Tabs defaultValue={productLowStockAlerts.length === 0 ? "raw" : "products"}>
                  <TabsList className="h-auto w-full grid grid-cols-2 gap-1">
                    <TabsTrigger value="products" className="text-xs px-2 py-1 truncate" data-testid="tab-low-stock-products">
                      Products ({productLowStockAlerts.length})
                    </TabsTrigger>
                    <TabsTrigger value="raw" className="text-xs px-2 py-1 truncate" data-testid="tab-low-stock-raw">
                      Raw Materials ({rawMaterialLowStockAlerts.length})
                    </TabsTrigger>
                  </TabsList>
                  <TabsContent value="products" className="mt-2">
                    {renderLowStockList(productLowStockAlerts, "No finished products below threshold")}
                  </TabsContent>
                  <TabsContent value="raw" className="mt-2">
                    {renderLowStockList(rawMaterialLowStockAlerts, "No raw materials below threshold")}
                  </TabsContent>
                </Tabs>
              </div>
            )}
          </CardContent>
        </Card>
      </div>
    </div>
  );
}
