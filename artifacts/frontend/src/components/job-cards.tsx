import { useEffect, useMemo, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useListWorkers } from "@workspace/api-client-react";
import { useAuth } from "@/contexts/use-auth";
import { useRoleFeature, FEATURE_MATERIAL_RECEIVE } from "@/lib/permissions";
import { useToast } from "@/hooks/use-toast";
import { shareInvoiceImage } from "@/lib/share-invoice";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { ArrowRight, Camera, CheckCircle2, ChevronDown, Info, Printer, Share2, ClipboardList, ImageIcon, Loader2, PackagePlus, Search, Target, X } from "lucide-react";
import { ImageAdjustDialog } from "@/components/image-adjust-dialog";

// Manufacturing → Job Cards: one card per product that has a BOM. For the
// chosen day a card shows the plan (how much to make), the raw material that
// plan needs against stock, and what is made. "Made" is a real Assemble
// run (routes/job-cards.ts): raw material is used, the qty goes straight into
// stock and shows in Assembly History.

type Material = { productId: number; name: string; unit: string; perUnit: number; need: number; stock: number; short: number; madeHere?: boolean };
type Made = { id: number; qty: number; batches: number | null; workerName: string | null; at: string };
type JobCard = {
  productId: number; name: string; unit: string; imageUrl: string | null; bomId: number; bomOutput: number;
  jobNo: string | null; jobDate: string | null;
  stock: number; minStock: number | null; lowStock: boolean; readyQty: number;
  volumeUnit: "L" | "Kg"; volumePerUnit: number | null;
  plan: { id: number; targetQty: number; workerId: number | null; workerName: string | null; note: string | null } | null;
  madeQty: number; made: Made[]; materials: Material[];
  demand: {
    orders: { orderId: number; orderNo: string; customerName: string; at: string; qty: number; covered: number; short: number }[];
    parts: { forProductId: number; forName: string; orderNo: string | null; customerName: string | null; qty: number }[];
    orderShort: number; partShort: number; stockShort: number; available: number; needQty: number; batches: number; makeQty: number;
  };
};
// One job in the "make next" series: customer orders first, then shop stock.
type QueueJob = {
  seq: number; kind: "order" | "stock" | "part"; productId: number; name: string; unit: string; qty: number; jobNo?: string | null;
  forProductId?: number; forName?: string; rootKind?: "order" | "stock";
  orderId?: number; orderNo?: string; customerName?: string; at?: string; minStock?: number; have?: number;
};

const istToday = () => new Date(Date.now() + 5.5 * 3600_000).toISOString().slice(0, 10);
const fmt = (n: number) => n.toLocaleString("en-IN", { maximumFractionDigits: 3 });
const vol = (c: JobCard, qty: number) => (c.volumePerUnit ? ` · ${fmt(qty * c.volumePerUnit)} ${c.volumeUnit}` : "");

async function send(url: string, method: string, body: unknown) {
  const r = await fetch(url, { method, credentials: "include", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const data = await r.json().catch(() => null);
  if (!r.ok) throw new Error(data?.error ?? "Could not save");
  return data;
}

// "What to do", one line each: this product → what it goes into → the order / stock.
function flowLines(c: JobCard): { qty: number; steps: string[] }[] {
  const out: { qty: number; steps: string[] }[] = [];
  for (const o of c.demand.orders) out.push({ qty: o.short, steps: [`Order ${o.orderNo} · ${o.customerName}`] });
  for (const x of c.demand.parts) out.push({ qty: x.qty, steps: [x.forName, x.orderNo ? `Order ${x.orderNo} · ${x.customerName}` : "Stock"] });
  if (c.demand.stockShort > 0) out.push({ qty: c.demand.stockShort, steps: [`Stock (min ${fmt(c.minStock ?? 0)})`] });
  return out;
}

// "Details": why this has to be made and for whom — each customer order
// (ordered, what stock covers, what is left to make), each bigger product it
// goes into, and the shop's minimum stock; then the batch rounding.
function MakeDetails({ c }: { c: JobCard }) {
  const d = c.demand;
  const u = c.unit;
  const rows: { who: string; why: string; qty: number }[] = [];
  for (const o of d.orders) {
    rows.push({
      who: `Order ${o.orderNo} · ${o.customerName}`,
      why: o.covered > 0
        ? `Ordered ${fmt(o.qty)} ${u}, stock gives ${fmt(o.covered)}, so make the rest`
        : `Ordered ${fmt(o.qty)} ${u}, nothing in stock for it`,
      qty: o.short,
    });
  }
  for (const x of d.parts) {
    rows.push({
      who: x.orderNo ? `Order ${x.orderNo} · ${x.customerName}` : "Shop stock",
      why: `Needed to make ${x.forName}${x.orderNo ? " for this order" : " (its minimum stock)"}`,
      qty: x.qty,
    });
  }
  if (d.stockShort > 0) {
    rows.push({
      who: "Shop stock",
      why: `Left after orders ${fmt(d.available)} ${u}, minimum ${fmt(c.minStock ?? 0)} ${u}`,
      qty: d.stockShort,
    });
  }
  const rounded = c.bomOutput > 1 && d.makeQty > d.needQty;
  return (
    <div className="space-y-2 text-xs" data-testid={`jobcard-details-${c.productId}`}>
      {rows.length > 0 && (
        <div className="rounded-md border divide-y bg-background">
          {rows.map((r, i) => (
            <div key={i} className="flex items-start justify-between gap-2 px-2 py-1.5">
              <div className="min-w-0">
                <div className="font-semibold text-foreground break-words">{r.who}</div>
                <div className="text-muted-foreground">{r.why}</div>
              </div>
              <span className="shrink-0 font-semibold tabular-nums text-orange-800 dark:text-orange-300">{fmt(r.qty)} {u}</span>
            </div>
          ))}
        </div>
      )}
      {d.needQty > 0 && (
        <div className="text-muted-foreground">
          Need {fmt(d.needQty)} {u}
          {c.bomOutput > 1 && <> · 1 batch makes {fmt(c.bomOutput)} {u} → {d.batches} batch{d.batches > 1 ? "es" : ""} = {fmt(d.makeQty)} {u}</>}
          {rounded && <> (extra {fmt(d.makeQty - d.needQty)} {u} goes to stock)</>}
        </div>
      )}
      <div className="text-muted-foreground">Stock now {fmt(c.stock)} {u}</div>
    </div>
  );
}

function DetailsToggle({ open, onToggle, testId }: { open: boolean; onToggle: () => void; testId: string }) {
  return (
    <button
      type="button"
      onClick={(e) => { e.stopPropagation(); onToggle(); }}
      className="inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 text-xs font-medium text-primary hover:bg-primary/10"
      aria-expanded={open}
      data-testid={testId}
    >
      <Info className="w-3.5 h-3.5" />Details
      <ChevronDown className={`w-3.5 h-3.5 transition-transform ${open ? "rotate-180" : ""}`} />
    </button>
  );
}

const fmtDate = (d: string | null) => (d ? new Date(d).toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric" }) : "—");
const esc = (t: string) => t.replace(/[&<>"]/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[ch]!));

// The job card sheet — the same box for Print and for Share (as an image).
const SHEET_CSS = `
  .jcs{font-family:Arial,sans-serif;color:#111;background:#fff}
  .jcs-card{border:1.5px solid #111;border-radius:6px;padding:10px 12px;margin-bottom:14px;page-break-inside:avoid;background:#fff}
  .jcs-head{display:flex;justify-content:space-between;align-items:flex-start;border-bottom:1px solid #999;padding-bottom:6px;margin-bottom:8px}
  .jcs-t{font-size:11px;letter-spacing:1px;color:#555}.jcs-no{font-size:20px;font-weight:bold}.jcs-date{font-size:13px}
  .jcs-row{display:flex;gap:12px;align-items:center}.jcs-row img{width:70px;height:70px;object-fit:cover;border:1px solid #ccc;border-radius:4px}
  .jcs-p{font-size:16px;font-weight:bold}.jcs-make{font-size:14px;margin:2px 0}
  .jcs-flow{font-size:12px;margin:8px 0;line-height:1.5}
  .jcs table{width:100%;border-collapse:collapse;font-size:12px}.jcs th,.jcs td{border:1px solid #555;padding:4px;height:18px;text-align:left}
`;

function sheetBoxHtml(c: JobCard, blankRows = 3): string {
  return `
    <div class="jcs-card">
      <div class="jcs-head"><div><div class="jcs-t">JOB CARD</div><div class="jcs-no">${esc(c.jobNo ?? "—")}</div></div>
        <div class="jcs-date">Date: ${esc(fmtDate(c.jobDate))}</div></div>
      <div class="jcs-row">
        ${c.imageUrl ? `<img src="${esc(location.origin + c.imageUrl)}" />` : ""}
        <div><div class="jcs-p">${esc(c.name)}</div>
          <div class="jcs-make">Make: <b>${fmt(c.demand.makeQty || c.demand.needQty)} ${esc(c.unit)}</b>${c.bomOutput > 1 ? ` (${c.demand.batches} batch × ${fmt(c.bomOutput)})` : ""}</div>
          ${c.plan?.workerName ? `<div>Worker: ${esc(c.plan.workerName)}</div>` : ""}
        </div>
      </div>
      <div class="jcs-flow">${flowLines(c).map((l) => `<div>${fmt(l.qty)} ${esc(c.unit)} &rarr; ${l.steps.map(esc).join(" &rarr; ")}</div>`).join("")}</div>
      ${blankRows > 0 ? `<table><tr><th>Date</th><th>Qty made</th><th>Made by</th><th>Sign</th></tr>
        ${"<tr><td></td><td></td><td></td><td></td></tr>".repeat(blankRows)}</table>` : ""}
    </div>`;
}

function printJobCards(list: JobCard[]) {
  const w = window.open("", "_blank");
  if (!w) return;
  w.document.write(`<!doctype html><html><head><meta charset="utf-8"><title>Job Cards</title><style>
    body{margin:16px}${SHEET_CSS}
  </style></head><body class="jcs">${list.map((c) => sheetBoxHtml(c)).join("")}<script>window.onload=function(){setTimeout(function(){window.print()},300)}<\/script></body></html>`);
  w.document.close();
}

// Share the job card(s) as an image — WhatsApp etc. on a phone, a PNG download on a computer.
async function shareJobCards(list: JobCard[]): Promise<"shared" | "downloaded"> {
  const host = document.createElement("div");
  host.className = "jcs";
  host.style.cssText = "position:fixed;left:-10000px;top:0;width:480px;padding:12px;background:#fff";
  host.innerHTML = `<style>${SHEET_CSS}</style>${list.map((c) => sheetBoxHtml(c, 0)).join("")}`;
  document.body.appendChild(host);
  try {
    await Promise.all([...host.querySelectorAll("img")].map((img) =>
      img.complete ? Promise.resolve() : new Promise((r) => { img.onload = img.onerror = () => r(null); })));
    const first = list[0];
    const name = list.length === 1 ? (first.jobNo ?? "job-card") : "job-cards";
    const text = list.map((c) =>
      `${c.jobNo ?? ""} ${c.name}: make ${fmt(c.demand.makeQty || c.demand.needQty)} ${c.unit}`.trim()).join("\n");
    return await shareInvoiceImage(host, { fileName: `${name.replace(/[^\w-]+/g, "-")}.png`, title: list.length === 1 ? `Job Card ${first.jobNo ?? ""}` : "Job Cards", text });
  } finally {
    host.remove();
  }
}

export function JobCards() {
  const { hasRole, user } = useAuth();
  const allows = useRoleFeature();
  // Plan / photo: admin and manufacturing. "Made" entry: also a store user
  // allowed Production Received.
  const canEdit = hasRole(["admin", "super_admin", "manufacturing"]);
  const canMake = canEdit || (user?.role === "store" && allows(FEATURE_MATERIAL_RECEIVE));
  const [date, setDate] = useState(istToday());
  const [search, setSearch] = useState("");
  const [showAll, setShowAll] = useState(false);
  const [openId, setOpenId] = useState<number | null>(null);
  // Cards whose Details are open.
  const [detailsOpen, setDetailsOpen] = useState<Set<number>>(new Set());
  const toggleDetails = (id: number) => setDetailsOpen((prev) => {
    const next = new Set(prev);
    if (next.has(id)) next.delete(id); else next.add(id);
    return next;
  });

  const { data, isLoading, isError } = useQuery<{ date: string; cards: JobCard[]; queue: QueueJob[] }>({
    queryKey: ["/api/manufacturing/job-cards", date],
    queryFn: async () => {
      const r = await fetch(`/api/manufacturing/job-cards?date=${date}`, { credentials: "include" });
      if (!r.ok) throw new Error((await r.json().catch(() => null))?.error ?? "Could not load");
      return r.json();
    },
  });

  const cards = useMemo(() => {
    const q = search.trim().toLowerCase();
    return (data?.cards ?? []).filter((c) =>
      (showAll || c.demand.needQty > 0 || c.plan || c.madeQty > 0) && (!q || c.name.toLowerCase().includes(q)));
  }, [data, search, showAll]);
  const toMake = (data?.cards ?? []).filter((c) => c.demand.needQty > 0);
  // Series number of each card = its first job in the queue.
  const seqOf = useMemo(() => {
    const m = new Map<number, number>();
    let n = 0;
    for (const j of data?.queue ?? []) if (!m.has(j.productId)) m.set(j.productId, ++n);
    return m;
  }, [data]);
  const madeTotal = (data?.cards ?? []).reduce((a, c) => a + c.madeQty, 0);
  const open = data?.cards.find((c) => c.productId === openId) ?? null;
  const inSeries = () => [...toMake].sort((a, b) => (seqOf.get(a.productId) ?? 0) - (seqOf.get(b.productId) ?? 0));
  const { toast: listToast } = useToast();
  const [sharing, setSharing] = useState(false);
  const doShare = async (list: JobCard[]) => {
    setSharing(true);
    try {
      const how = await shareJobCards(list);
      if (how === "downloaded") listToast({ title: "Image downloaded", description: "Attach it in WhatsApp to send." });
    } catch (e: any) {
      if (e?.name !== "AbortError") listToast({ title: "Could not share", description: e?.message, variant: "destructive" });
    } finally {
      setSharing(false);
    }
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end gap-2">
        <div>
          <Label className="text-xs">Day</Label>
          <Input type="date" value={date} max={istToday()} onChange={(e) => setDate(e.target.value || istToday())} className="w-[150px]" data-testid="input-jobcards-date" />
        </div>
        {date !== istToday() && <Button size="sm" variant="outline" onClick={() => setDate(istToday())}>Today</Button>}
        <div className="relative flex-1 min-w-[180px] max-w-sm">
          <Search className="w-4 h-4 absolute left-2.5 top-1/2 -translate-y-1/2 text-muted-foreground" />
          <Input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search product…" className="pl-8" data-testid="input-jobcards-search" />
        </div>
        <Button size="sm" variant={showAll ? "default" : "outline"} onClick={() => setShowAll((v) => !v)} data-testid="button-jobcards-all">
          <Target className="w-4 h-4 mr-1" />{showAll ? "Only what to make" : "All products"}
        </Button>
      </div>

      <div className="grid grid-cols-2 gap-2 max-w-sm">
        <Stat label="To make" value={data ? String(toMake.length) : "—"} />
        <Stat label="Made this day" value={data ? fmt(madeTotal) : "—"} />
      </div>

      {seqOf.size > 0 && (
        <div className="rounded-lg border bg-card p-2 flex flex-wrap items-center gap-2" data-testid="jobcards-series">
          <div className="basis-full sm:basis-0 sm:flex-1 min-w-0 overflow-x-auto">
            <div className="flex items-center gap-1 w-max">
              {[...seqOf.keys()].map((pid, i) => {
                const c = data!.cards.find((x) => x.productId === pid)!;
                return (
                  <span key={pid} className="inline-flex items-center gap-1">
                    {i > 0 && <ArrowRight className="w-4 h-4 text-primary shrink-0" />}
                    <button type="button" onClick={() => setOpenId(pid)} className="rounded-full border px-2.5 py-1 text-xs hover:bg-accent whitespace-nowrap">
                      <b>{c.jobNo ?? seqOf.get(pid)}</b> {c.name}
                    </button>
                  </span>
                );
              })}
            </div>
          </div>
          <span className="ml-auto flex gap-2">
          <Button size="sm" variant="outline" className="shrink-0" onClick={() => void doShare(inSeries())} disabled={sharing} data-testid="button-jobcards-share-all">
            {sharing ? <Loader2 className="w-4 h-4 mr-1 animate-spin" /> : <Share2 className="w-4 h-4 mr-1" />}Share all
          </Button>
          <Button size="sm" variant="outline" className="shrink-0" onClick={() => printJobCards(inSeries())} data-testid="button-jobcards-print-all">
            <Printer className="w-4 h-4 mr-1" />Print all
          </Button>
          </span>
        </div>
      )}


      {isLoading ? (
        <div className="py-10 text-center"><Loader2 className="w-6 h-6 animate-spin mx-auto text-muted-foreground" /></div>
      ) : isError ? (
        <p className="text-sm text-destructive">Could not load the job cards.</p>
      ) : !data?.cards.length ? (
        <div className="rounded-lg border border-dashed py-10 text-center text-sm text-muted-foreground">
          No product has a BOM yet. Add a BOM to a product to get its job card.
        </div>
      ) : !cards.length ? (
        <div className="rounded-lg border border-dashed py-8 text-center text-sm text-muted-foreground">
          {search.trim() ? "Nothing matches." : "Nothing to make right now — orders and minimum stock are covered."}
        </div>
      ) : (
        <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
          {cards.map((c) => {
            const target = c.plan?.targetQty ?? 0;
            const pct = target > 0 ? Math.min(100, Math.round((c.madeQty / target) * 100)) : 0;
            const done = target > 0 && c.madeQty >= target;
            return (
              <div
                key={c.productId}
                role="button"
                tabIndex={0}
                onClick={() => setOpenId(c.productId)}
                onKeyDown={(e) => { if (e.target === e.currentTarget && (e.key === "Enter" || e.key === " ")) { e.preventDefault(); setOpenId(c.productId); } }}
                className="text-left rounded-lg border bg-card hover:border-primary/50 hover:bg-accent/40 transition-colors p-3 space-y-2 cursor-pointer"
                data-testid={`jobcard-${c.productId}`}
              >
                {c.jobNo && (
                  <div className="flex items-center justify-between text-xs border-b pb-1.5 -mt-0.5" data-testid={`jobcard-no-${c.productId}`}>
                    <span className="font-mono font-bold text-sm">{c.jobNo}</span>
                    <span className="text-muted-foreground">{fmtDate(c.jobDate)}</span>
                  </div>
                )}
                <div className="flex items-start justify-between gap-2">
                  <span className="flex items-center gap-2.5 min-w-0">
                    {c.imageUrl ? (
                      <img src={c.imageUrl} alt="" loading="lazy" className="h-16 w-16 shrink-0 rounded-md border object-cover bg-muted" data-testid={`jobcard-photo-${c.productId}`} />
                    ) : (
                      <span className="h-16 w-16 shrink-0 rounded-md border bg-muted flex items-center justify-center text-muted-foreground">
                        <ImageIcon className="w-6 h-6" />
                      </span>
                    )}
                    <span className="min-w-0">
                    <span className="block font-semibold leading-tight">
                      {seqOf.has(c.productId) && (
                        <span className="mr-1.5 inline-flex h-6 min-w-6 px-1 items-center justify-center rounded-full bg-primary text-primary-foreground text-xs font-bold align-middle" data-testid={`jobcard-seq-${c.productId}`}>
                          {seqOf.get(c.productId)}
                        </span>
                      )}
                      {c.name}
                    </span>
                    {c.demand.needQty > 0 && (
                      <span className="block mt-1 text-base font-bold text-orange-800 dark:text-orange-300" data-testid={`jobcard-need-${c.productId}`}>
                        Make {fmt(c.demand.makeQty || c.demand.needQty)} {c.unit}
                        {c.bomOutput > 1 && <span className="font-normal text-xs text-muted-foreground"> · {c.demand.batches} batch{c.demand.batches > 1 ? "es" : ""}</span>}
                      </span>
                    )}
                    </span>
                  </span>
                  <span className="flex gap-1 shrink-0">
                    {done && <Badge className="bg-green-600 hover:bg-green-600 text-white">Done</Badge>}
                    {c.lowStock && <Badge variant="destructive">Low stock</Badge>}
                  </span>
                </div>
                <DetailsToggle open={detailsOpen.has(c.productId)} onToggle={() => toggleDetails(c.productId)} testId={`button-jobcard-details-${c.productId}`} />
                {detailsOpen.has(c.productId) && (
                  <div onClick={(e) => e.stopPropagation()} className="cursor-default">
                    <MakeDetails c={c} />
                  </div>
                )}
                {c.plan ? (
                  <>
                    <div className="flex items-baseline justify-between text-sm">
                      <span>Plan <b>{fmt(target)}</b> {c.unit}{vol(c, target)}</span>
                      <span className={done ? "text-green-700 font-semibold" : "text-muted-foreground"} data-testid={`jobcard-made-${c.productId}`}>
                        {fmt(c.madeQty)} made
                      </span>
                    </div>
                    <div className="h-2 rounded-full bg-muted overflow-hidden">
                      <div className={`h-full ${done ? "bg-green-600" : "bg-primary"}`} style={{ width: `${pct}%` }} />
                    </div>
                    {!done && <div className="text-xs text-muted-foreground">{fmt(Math.max(0, target - c.madeQty))} {c.unit} to go{c.plan.workerName ? ` · ${c.plan.workerName}` : ""}</div>}
                  </>
                ) : (
                  <div className="text-sm text-muted-foreground">
                    No plan for this day{c.madeQty > 0 ? ` · ${fmt(c.madeQty)} ${c.unit} made` : ""}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}

      <JobCardDialog card={open} date={date} canEdit={canEdit} canMake={canMake} onClose={() => setOpenId(null)} />
    </div>
  );
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-lg border bg-card px-3 py-2">
      <div className="text-[11px] uppercase text-muted-foreground">{label}</div>
      <div className="font-bold tabular-nums">{value}</div>
    </div>
  );
}

function JobCardDialog({ card, date, canEdit, canMake, onClose }: { card: JobCard | null; date: string; canEdit: boolean; canMake: boolean; onClose: () => void }) {
  const { data: workers } = useListWorkers({});
  const queryClient = useQueryClient();
  const { toast } = useToast();
  const [target, setTarget] = useState("");
  const [planWorker, setPlanWorker] = useState("");
  const [note, setNote] = useState("");
  const [readyQty, setReadyQty] = useState("");
  const [readyWorker, setReadyWorker] = useState("");
  const [busy, setBusy] = useState<"plan" | "ready" | "photo" | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const [sharing, setSharing] = useState(false);
  const [adjustSrc, setAdjustSrc] = useState("");
  const [adjustOpen, setAdjustOpen] = useState(false);
  const [showDetails, setShowDetails] = useState(false);

  const productId = card?.productId;
  useEffect(() => {
    if (!card) return;
    setShowDetails(false);
    setTarget(card.plan ? String(card.plan.targetQty) : card.demand.makeQty > 0 ? String(card.demand.makeQty) : "");
    setPlanWorker(card.plan?.workerId ? String(card.plan.workerId) : "");
    setNote(card.plan?.note ?? "");
    setReadyQty("");
    setReadyWorker(card.plan?.workerId ? String(card.plan.workerId) : "");
    // Only when another card opens — not on every refetch of the same card.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [productId, date]);

  if (!card) return <Dialog open={false} />;
  const t = Number(target);

  const refresh = () => queryClient.invalidateQueries();

  const savePlan = async (qty: number) => {
    setBusy("plan");
    try {
      await send(`/api/manufacturing/job-cards/${card.productId}/plan`, "PUT", {
        date, targetQty: qty, ...(planWorker ? { workerId: Number(planWorker) } : {}), note,
      });
      await refresh();
      toast({ title: qty > 0 ? `Plan saved: ${fmt(qty)} ${card.unit}` : "Plan removed" });
    } catch (e: any) {
      toast({ title: "Could not save", description: e?.message, variant: "destructive" });
    } finally {
      setBusy(null);
    }
  };

  const markReady = async () => {
    const q = Number(readyQty);
    if (!(q > 0)) { toast({ title: "Enter the quantity made", variant: "destructive" }); return; }
    if (!readyWorker) { toast({ title: "Pick the worker who made it", variant: "destructive" }); return; }
    setBusy("ready");
    try {
      await send(`/api/manufacturing/job-cards/${card.productId}/ready`, "POST", { qty: q, workerId: Number(readyWorker), date });
      await refresh();
      setReadyQty("");
      toast({ title: `${fmt(q)} ${card.unit} added to stock`, description: "Raw material used; the qty is in Inventory." });
    } catch (e: any) {
      toast({ title: "Could not save", description: e?.message, variant: "destructive" });
    } finally {
      setBusy(null);
    }
  };

  const pickPhoto = (file: File | undefined) => {
    if (!file) return;
    if (!file.type.startsWith("image/")) { toast({ title: "Please pick an image file", variant: "destructive" }); return; }
    if (file.size > 8 * 1024 * 1024) { toast({ title: "Image must be under 8MB", variant: "destructive" }); return; }
    const reader = new FileReader();
    reader.onload = (e) => { setAdjustSrc(String(e.target?.result ?? "")); setAdjustOpen(true); };
    reader.readAsDataURL(file);
  };

  // Same photo as Inventory → product (one photo per product).
  const savePhoto = async (dataUrl: string) => {
    setBusy("photo");
    try {
      await send(`/api/products/${card.productId}`, "PATCH", { imageUrl: dataUrl });
      await refresh();
      toast({ title: "Photo saved", description: "It shows on the job card and in Inventory." });
    } catch (e: any) {
      toast({ title: "Could not save the photo", description: e?.message, variant: "destructive" });
    } finally {
      setBusy(null);
    }
  };

  const target0 = card.plan?.targetQty ?? 0;
  const left = Math.max(0, target0 - card.madeQty);

  return (
    <Dialog open onOpenChange={(o) => { if (!o) onClose(); }}>
      <DialogContent className="max-w-lg max-h-[90vh] overflow-y-auto overflow-x-hidden">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2 pr-6"><ClipboardList className="w-5 h-5 text-primary shrink-0" />{card.name}</DialogTitle>
          <DialogDescription className="flex flex-wrap items-center gap-x-2 gap-y-1">
            {card.jobNo ? <span className="font-mono font-bold text-foreground" data-testid="jobcard-dialog-no">{card.jobNo}</span> : <span>Job card</span>}
            <span>· {card.jobNo ? fmtDate(card.jobDate) : fmtDate(date + "T00:00:00")}</span>
            <span>· 1 batch = {fmt(card.bomOutput)} {card.unit}</span>
            {card.jobNo && (
              <span className="ml-auto flex gap-1.5">
                <Button type="button" size="sm" variant="outline" className="h-7" disabled={sharing} data-testid="button-jobcard-share"
                  onClick={async () => {
                    setSharing(true);
                    try {
                      const how = await shareJobCards([card]);
                      if (how === "downloaded") toast({ title: "Image downloaded", description: "Attach it in WhatsApp to send." });
                    } catch (e: any) {
                      if (e?.name !== "AbortError") toast({ title: "Could not share", description: e?.message, variant: "destructive" });
                    } finally {
                      setSharing(false);
                    }
                  }}>
                  {sharing ? <Loader2 className="w-3.5 h-3.5 mr-1 animate-spin" /> : <Share2 className="w-3.5 h-3.5 mr-1" />}Share
                </Button>
                <Button type="button" size="sm" variant="outline" className="h-7" onClick={() => printJobCards([card])} data-testid="button-jobcard-print">
                  <Printer className="w-3.5 h-3.5 mr-1" />Print
                </Button>
              </span>
            )}
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-5 min-w-0">
          {/* Photo */}
          <section className="flex items-center gap-3">
            {card.imageUrl ? (
              <img src={card.imageUrl} alt={card.name} className="h-28 w-28 shrink-0 rounded-lg border object-cover bg-muted" data-testid="jobcard-dialog-photo" />
            ) : (
              <div className="h-28 w-28 shrink-0 rounded-lg border border-dashed bg-muted/50 flex flex-col items-center justify-center gap-1 text-muted-foreground text-xs">
                <ImageIcon className="w-7 h-7" />No photo
              </div>
            )}
            {canEdit && (
              <div className="space-y-1.5">
                <input
                  ref={fileRef}
                  type="file"
                  accept="image/*"
                  className="hidden"
                  onChange={(e) => { pickPhoto(e.target.files?.[0]); e.target.value = ""; }}
                  data-testid="input-jobcard-photo"
                />
                <Button type="button" variant="outline" size="sm" onClick={() => fileRef.current?.click()} disabled={busy === "photo"} data-testid="button-jobcard-photo">
                  {busy === "photo" ? <Loader2 className="w-4 h-4 mr-1.5 animate-spin" /> : <Camera className="w-4 h-4 mr-1.5" />}
                  {card.imageUrl ? "Change photo" : "Add photo"}
                </Button>
                <p className="text-xs text-muted-foreground">Take a photo or pick one. It is the product's photo, so Inventory shows it too.</p>
              </div>
            )}
          </section>
          <ImageAdjustDialog open={adjustOpen} onOpenChange={setAdjustOpen} src={adjustSrc} onConfirm={(d) => { void savePhoto(d); }} />

          {/* What to do */}
          {card.demand.needQty > 0 && (
            <section className="rounded-md border border-orange-200 bg-orange-50/60 dark:bg-orange-950/20 dark:border-orange-900 p-3 space-y-1.5" data-testid="jobcard-demand">
              <h3 className="text-sm font-semibold">
                Make {fmt(card.demand.makeQty || card.demand.needQty)} {card.unit}
                {card.bomOutput > 1 && <span className="font-normal text-xs text-muted-foreground"> · {card.demand.batches} × {fmt(card.bomOutput)} batch</span>}
              </h3>
              <DetailsToggle open={showDetails} onToggle={() => setShowDetails((v) => !v)} testId="button-jobcard-dialog-details" />
              {showDetails && <MakeDetails c={card} />}
            </section>
          )}

          {/* Plan */}
          <section className="space-y-2">
            <h3 className="text-sm font-semibold flex items-center gap-1.5"><Target className="w-4 h-4 text-primary" />Plan for the day</h3>
            <div className="grid grid-cols-2 gap-2">
              <div>
                <Label className="text-xs">Make ({card.unit})</Label>
                <Input type="number" min="0" step="any" value={target} onChange={(e) => setTarget(e.target.value)} disabled={!canEdit} placeholder="0" data-testid="input-jobcard-target" />
              </div>
              <div>
                <Label className="text-xs">Worker</Label>
                <Select value={planWorker || "none"} onValueChange={(v) => setPlanWorker(v === "none" ? "" : v)} disabled={!canEdit}>
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="none">Anyone</SelectItem>
                    {(workers ?? []).map((w: any) => <SelectItem key={w.id} value={String(w.id)}>{w.name}</SelectItem>)}
                  </SelectContent>
                </Select>
              </div>
            </div>
            {canEdit && (
              <>
                <Input value={note} onChange={(e) => setNote(e.target.value)} placeholder="Note (e.g. for Sharma's order)" />
                <div className="flex gap-2">
                  <Button size="sm" onClick={() => savePlan(t)} disabled={busy !== null || !(t > 0)} data-testid="button-jobcard-save-plan">
                    {busy === "plan" && <Loader2 className="w-4 h-4 mr-1 animate-spin" />}Save plan
                  </Button>
                  {card.plan && (
                    <Button size="sm" variant="ghost" onClick={() => { setTarget(""); savePlan(0); }} disabled={busy !== null}>
                      <X className="w-4 h-4 mr-1" />Remove plan
                    </Button>
                  )}
                </div>
              </>
            )}
            {card.plan?.note && !canEdit && <p className="text-xs text-muted-foreground">{card.plan.note}</p>}
          </section>

          {/* Made */}
          <section className="space-y-2">
            <h3 className="text-sm font-semibold flex items-center gap-1.5">
              <CheckCircle2 className="w-4 h-4 text-green-600" />Made: {fmt(card.madeQty)} {card.unit}{vol(card, card.madeQty)}
              {card.plan && <span className="font-normal text-muted-foreground">of {fmt(target0)}{left > 0 ? ` · ${fmt(left)} to go` : " · done"}</span>}
            </h3>
            {card.made.length > 0 && (
              <div className="rounded-md border divide-y text-sm" data-testid="jobcard-made-list">
                {card.made.map((m) => (
                  <div key={m.id} className="flex justify-between px-2 py-1.5">
                    <span className="text-muted-foreground">
                      {new Date(m.at).toLocaleTimeString("en-IN", { hour: "2-digit", minute: "2-digit" })} · {m.workerName ?? "—"}
                    </span>
                    <span className="font-semibold tabular-nums">{fmt(m.qty)} {card.unit}</span>
                  </div>
                ))}
              </div>
            )}
            {canMake && (
              <div className="rounded-md border bg-muted/30 p-2 space-y-2">
                <div className="grid grid-cols-2 gap-2">
                  <div>
                    <Label className="text-xs">Qty made ({card.unit})</Label>
                    <Input type="number" min="0" step="any" value={readyQty} onChange={(e) => setReadyQty(e.target.value)} placeholder={left > 0 ? fmt(left) : "0"} data-testid="input-jobcard-ready-qty" />
                  </div>
                  <div>
                    <Label className="text-xs">Made by</Label>
                    <Select value={readyWorker} onValueChange={setReadyWorker}>
                      <SelectTrigger data-testid="select-jobcard-ready-worker"><SelectValue placeholder="Pick worker" /></SelectTrigger>
                      <SelectContent>
                        {(workers ?? []).map((w: any) => <SelectItem key={w.id} value={String(w.id)}>{w.name}</SelectItem>)}
                      </SelectContent>
                    </Select>
                  </div>
                </div>
                <Button className="w-full" onClick={markReady} disabled={busy !== null} data-testid="button-jobcard-mark-ready">
                  {busy === "ready" ? <Loader2 className="w-4 h-4 mr-1 animate-spin" /> : <PackagePlus className="w-4 h-4 mr-1" />}
                  Made — add to stock
                </Button>
                <p className="text-[11px] text-muted-foreground">Raw material is used now and the qty goes straight into stock. To keep it in a godown, use Manufacturing → Godown → Transfer.</p>
              </div>
            )}
          </section>
        </div>
      </DialogContent>
    </Dialog>
  );
}
