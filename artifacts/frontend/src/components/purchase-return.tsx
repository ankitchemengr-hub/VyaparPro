// Purchase Return (Debit Note) — goods sent back to a supplier against one of
// their purchase bills: stock goes out and the supplier's dues come down.
// The server side is api-server routes/purchase-returns.ts. Used by the
// Purchases page (its "Purchase Return" card) and Books & Audit → Debit Note.

import React from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useToast } from "@/hooks/use-toast";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Textarea } from "@/components/ui/textarea";
import { Loader2, Search, AlertTriangle, CheckCircle2 } from "lucide-react";

interface PurchaseBill { id: number; billNo: string; vendorBillNo: string | null; billDate: string; isGst: boolean; vendorName: string | null; grandTotal: number }
interface ReturnableItem { purchaseItemId: number; productName: string; unit: string; taxPct: number; qty: number; amount: number; returnableQty: number; currentStock: number }
export interface DebitNote {
  id: number; returnNo: string; date: string; billNo: string; vendorName: string | null; reason: string | null;
  grandTotal: number; totalTax: number; status: string; createdByName: string | null; isGst: boolean;
  items: { productName: string; qty: number; unit: string; amount: number }[];
}

const num = (n: unknown) => { const v = Number(n); return Number.isFinite(v) ? v : 0; };
const rs = (n: unknown) => `₹${num(n).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const fmtDate = (d: string) => new Date(`${d}T00:00:00`).toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric" });

export function todayIst(): string {
  return new Date(Date.now() + 5.5 * 3600_000).toISOString().slice(0, 10);
}
export function fyStart(date: string): string {
  const [y, m] = date.split("-").map(Number);
  return `${m >= 4 ? y : y - 1}-04-01`;
}

async function getJson<T>(url: string): Promise<T> {
  const r = await fetch(url, { credentials: "include" });
  if (!r.ok) throw new Error((await r.json().catch(() => null))?.error ?? "Failed to load");
  return r.json();
}
async function sendJson(url: string, method: string, body?: unknown) {
  const r = await fetch(url, {
    method, credentials: "include", headers: { "Content-Type": "application/json" }, body: body ? JSON.stringify(body) : undefined,
  });
  const data = await r.json().catch(() => null);
  if (!r.ok) throw new Error(data?.error ?? "Request failed");
  return data;
}

// Books & Audit's own queries and these share one refresh.
function useRefresh() {
  const qc = useQueryClient();
  return () => qc.invalidateQueries({
    predicate: (q) => String(q.queryKey[0]).startsWith("/api/books/") || String(q.queryKey[0]).startsWith("/api/purchase-returns"),
  });
}

function Step({ n, title, done, children }: { n: number; title: string; done?: boolean; children: React.ReactNode }) {
  return (
    <div className="space-y-2">
      <div className="flex items-center gap-2 text-sm font-semibold">
        <span className={`flex h-6 w-6 items-center justify-center rounded-full text-xs ${done ? "bg-emerald-600 text-white" : "bg-primary text-primary-foreground"}`}>
          {done ? <CheckCircle2 className="h-4 w-4" /> : n}
        </span>
        {title}
      </div>
      <div className="pl-8">{children}</div>
    </div>
  );
}

// New return: 1. pick the purchase bill, 2. how much of each item goes back,
// 3. why — then save.
export function PurchaseReturnForm({ onSaved }: { onSaved?: (returnNo: string) => void }) {
  const { toast } = useToast();
  const refresh = useRefresh();
  const [search, setSearch] = React.useState("");
  const [bill, setBill] = React.useState<PurchaseBill | null>(null);
  const [qtys, setQtys] = React.useState<Record<number, string>>({});
  const [reason, setReason] = React.useState("");
  const [saving, setSaving] = React.useState(false);

  const { data: bills, isLoading: billsLoading } = useQuery<PurchaseBill[]>({
    queryKey: ["/api/purchase-returns/bills", search],
    queryFn: () => getJson(`/api/purchase-returns/bills?search=${encodeURIComponent(search.trim())}`),
    enabled: !bill,
  });
  const { data: items, isLoading: itemsLoading } = useQuery<ReturnableItem[]>({
    queryKey: ["/api/purchase-returns/bills", bill?.id, "items"],
    queryFn: () => getJson(`/api/purchase-returns/bills/${bill!.id}/items`),
    enabled: !!bill,
  });

  const qtyOf = (it: ReturnableItem) => num(qtys[it.purchaseItemId]);
  const valueOf = (it: ReturnableItem) => (it.qty > 0 ? (it.amount / it.qty) * qtyOf(it) : 0);
  const total = (items ?? []).reduce((s, it) => s + valueOf(it), 0);
  const over = (items ?? []).some((it) => qtyOf(it) > it.returnableQty + 0.0001);
  const lowStock = (items ?? []).filter((it) => qtyOf(it) > it.currentStock + 0.0001);
  const nothingLeft = !!items && items.length > 0 && items.every((it) => it.returnableQty <= 0);

  const reset = () => { setBill(null); setQtys({}); setReason(""); };
  const returnAll = () => {
    const all: Record<number, string> = {};
    for (const it of items ?? []) if (it.returnableQty > 0) all[it.purchaseItemId] = String(it.returnableQty);
    setQtys(all);
  };

  async function save() {
    // Warn, never block: stock may simply not have been entered.
    if (lowStock.length && !window.confirm(`Stock is lower than the quantity being returned for ${lowStock.map((i) => i.productName).join(", ")} — it will go below zero. Save anyway?`)) return;
    setSaving(true);
    try {
      const r = await sendJson("/api/purchase-returns", "POST", {
        purchaseId: bill!.id, reason,
        items: (items ?? []).filter((it) => qtyOf(it) > 0).map((it) => ({ purchaseItemId: it.purchaseItemId, qty: qtyOf(it) })),
      });
      toast({ title: `Purchase return ${r.returnNo} saved for ${rs(r.grandTotal)}`, description: "Stock reduced and the supplier's dues lowered." });
      reset();
      refresh();
      onSaved?.(r.returnNo);
    } catch (e) {
      toast({ title: (e as Error).message, variant: "destructive" });
    } finally {
      setSaving(false);
    }
  }

  return (
    <Card>
      <CardContent className="p-4 space-y-5">
        <Step n={1} title="Choose the purchase bill" done={!!bill}>
          {!bill ? (
            <div className="space-y-2">
              <div className="relative">
                <Search className="w-4 h-4 absolute left-2.5 top-1/2 -translate-y-1/2 text-muted-foreground" />
                <Input className="pl-8" placeholder="Search bill no., supplier bill no. or supplier" value={search} onChange={(e) => setSearch(e.target.value)} data-testid="input-purchase-return-search" />
              </div>
              <div className="max-h-72 overflow-y-auto divide-y rounded-md border">
                {billsLoading ? (
                  <div className="p-3 text-center"><Loader2 className="w-4 h-4 animate-spin inline" /></div>
                ) : (bills ?? []).length === 0 ? (
                  <div className="p-3 text-sm text-muted-foreground">No purchase bills found.</div>
                ) : bills!.map((b) => (
                  <button key={b.id} type="button" className="w-full text-left p-2.5 hover:bg-muted flex justify-between gap-2" onClick={() => setBill(b)} data-testid={`button-return-bill-${b.id}`}>
                    <span className="min-w-0">
                      <span className="font-medium">{b.billNo}</span>
                      {!b.isGst && <Badge variant="secondary" className="ml-1.5">Non-GST</Badge>}
                      {b.vendorBillNo && <span className="text-xs text-muted-foreground"> · Supplier bill {b.vendorBillNo}</span>}
                      <span className="block text-xs text-muted-foreground truncate">{b.vendorName ?? "—"} · {new Date(b.billDate).toLocaleDateString("en-IN")}</span>
                    </span>
                    <span className="font-mono text-sm whitespace-nowrap">{rs(b.grandTotal)}</span>
                  </button>
                ))}
              </div>
            </div>
          ) : (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border bg-muted/30 p-2.5 text-sm">
              <div className="min-w-0">
                <b>{bill.billNo}</b> · {bill.vendorName ?? "—"} · {rs(bill.grandTotal)}
                {!bill.isGst && <span className="block text-xs text-amber-700 dark:text-amber-400">Non-GST bill — stock and supplier dues change; it stays out of the GST books.</span>}
              </div>
              <Button variant="outline" size="sm" onClick={reset}>Change bill</Button>
            </div>
          )}
        </Step>

        {bill && (
          <Step n={2} title="How much goes back" done={total > 0 && !over}>
            {itemsLoading ? (
              <Loader2 className="w-4 h-4 animate-spin" />
            ) : nothingLeft ? (
              <div className="text-sm text-muted-foreground">Everything on this bill has already been returned.</div>
            ) : (
              <div className="space-y-2">
                <div className="flex justify-end">
                  <Button variant="ghost" size="sm" onClick={returnAll}>Return all</Button>
                </div>
                {(items ?? []).map((it) => (
                  <div key={it.purchaseItemId} className="grid grid-cols-[1fr_100px] gap-2 items-center border-b pb-2 last:border-b-0">
                    <div className="min-w-0">
                      <div className="text-sm font-medium truncate">{it.productName}</div>
                      <div className="text-[11px] text-muted-foreground">
                        Bought {it.qty} {it.unit} · Can return {it.returnableQty} · In stock {it.currentStock}
                        {it.taxPct ? ` · GST ${it.taxPct}%` : ""}
                        {qtyOf(it) > 0 && <> · <b className="text-foreground">{rs(valueOf(it))}</b></>}
                      </div>
                    </div>
                    <Input
                      inputMode="decimal" placeholder="Qty" value={qtys[it.purchaseItemId] ?? ""} disabled={it.returnableQty <= 0}
                      onChange={(e) => setQtys({ ...qtys, [it.purchaseItemId]: e.target.value.replace(/[^0-9.]/g, "") })}
                      data-testid={`input-return-qty-${it.purchaseItemId}`}
                    />
                  </div>
                ))}
                {over && <div className="text-xs text-destructive">A quantity is more than can still be returned.</div>}
                {lowStock.length > 0 && !over && (
                  <div className="flex gap-1.5 text-xs text-amber-700 dark:text-amber-400">
                    <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5" /> Stock is lower than the quantity for {lowStock.map((i) => i.productName).join(", ")}.
                  </div>
                )}
              </div>
            )}
          </Step>
        )}

        {bill && !nothingLeft && (
          <Step n={3} title="Reason and save">
            <div className="space-y-3">
              <Textarea value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Reason, e.g. damaged / wrong item / expired" rows={2} />
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="text-sm">Return value <b className="font-mono">{rs(total)}</b> <span className="text-xs text-muted-foreground">(incl. GST)</span></div>
                <Button onClick={save} disabled={saving || total <= 0 || over} data-testid="button-save-purchase-return">
                  {saving && <Loader2 className="w-4 h-4 mr-2 animate-spin" />} Save Purchase Return
                </Button>
              </div>
              <p className="text-xs text-muted-foreground">
                On save: the items leave stock, the supplier's dues come down by this value (Khatabook), and a Debit Note number is given.
              </p>
            </div>
          </Step>
        )}
      </CardContent>
    </Card>
  );
}

// Saved returns in a date range; an admin can cancel one (stock comes back,
// dues go back up).
export function PurchaseReturnList({ from, to, isAdmin, search = "" }: { from: string; to: string; isAdmin: boolean; search?: string }) {
  const { toast } = useToast();
  const refresh = useRefresh();
  const { data: notes, isLoading, error } = useQuery<DebitNote[]>({
    queryKey: ["/api/purchase-returns", from, to],
    queryFn: () => getJson(`/api/purchase-returns?from=${from}&to=${to}`),
    enabled: !!from && !!to && from <= to,
  });

  async function cancel(n: DebitNote) {
    if (!window.confirm(`Cancel ${n.returnNo}? The stock comes back and the supplier's dues go back up.`)) return;
    try {
      await sendJson(`/api/purchase-returns/${n.id}/cancel`, "POST");
      toast({ title: `${n.returnNo} cancelled` });
      refresh();
    } catch (e) {
      toast({ title: (e as Error).message, variant: "destructive" });
    }
  }

  if (error) return <div className="py-10 text-center text-destructive text-sm">{(error as Error).message}</div>;
  if (isLoading) return <div className="py-16 text-center"><Loader2 className="w-6 h-6 animate-spin inline" /></div>;
  const q = search.trim().toLowerCase();
  const rows = (notes ?? []).filter((n) =>
    !q || [n.returnNo, n.billNo, n.vendorName ?? "", ...n.items.map((i) => i.productName)].some((s) => s.toLowerCase().includes(q)),
  );
  if (rows.length === 0) return <div className="py-8 text-center text-sm text-muted-foreground">No purchase returns in this period.</div>;
  const total = rows.filter((n) => n.status === "saved").reduce((s, n) => s + n.grandTotal, 0);

  return (
    <div className="space-y-2">
      <div className="text-sm text-muted-foreground">
        {rows.length} return{rows.length === 1 ? "" : "s"} · Total <b className="font-mono text-foreground">{rs(total)}</b>
      </div>
      {rows.map((n) => (
        <Card key={n.id} className={n.status === "cancelled" ? "opacity-60" : ""}>
          <CardContent className="p-3 sm:p-4 space-y-1.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-semibold">{n.returnNo}</span>
                <span className="text-xs text-muted-foreground">{fmtDate(n.date)} · Bill {n.billNo}</span>
                {!n.isGst && <Badge variant="secondary">Non-GST</Badge>}
                {n.status === "cancelled" && <Badge variant="secondary">Cancelled</Badge>}
              </div>
              <div className="flex items-center gap-2">
                <span className="font-mono font-semibold">{rs(n.grandTotal)}</span>
                {isAdmin && n.status === "saved" && (
                  <Button size="sm" variant="ghost" className="text-destructive print:hidden" onClick={() => cancel(n)}>Cancel</Button>
                )}
              </div>
            </div>
            <div className="text-sm">{n.vendorName ?? "—"}</div>
            <div className="text-xs text-muted-foreground">
              {n.items.map((i) => `${i.productName} × ${i.qty} ${i.unit}`).join(", ")}
              {n.reason ? ` · ${n.reason}` : ""}
            </div>
          </CardContent>
        </Card>
      ))}
    </div>
  );
}

// Purchases → Purchase Return: a new return, or the history of past ones.
export function PurchaseReturnSection({ isAdmin }: { isAdmin: boolean }) {
  const [mode, setMode] = React.useState<"new" | "history">("new");
  const today = todayIst();
  const [from, setFrom] = React.useState(fyStart(today));
  const [to, setTo] = React.useState(today);
  const [search, setSearch] = React.useState("");

  return (
    <div className="space-y-4 max-w-3xl">
      <div className="flex flex-wrap gap-2">
        <Button size="sm" variant={mode === "new" ? "default" : "outline"} onClick={() => setMode("new")} data-testid="button-purchase-return-new">
          New Return
        </Button>
        <Button size="sm" variant={mode === "history" ? "default" : "outline"} onClick={() => setMode("history")} data-testid="button-purchase-return-history">
          Return History
        </Button>
      </div>

      {mode === "new" ? (
        <PurchaseReturnForm onSaved={() => setMode("history")} />
      ) : (
        <div className="space-y-3">
          <div className="flex flex-wrap items-end gap-2">
            <div>
              <div className="text-xs text-muted-foreground mb-1">From</div>
              <Input type="date" className="w-[150px]" value={from} max={to} onChange={(e) => e.target.value && setFrom(e.target.value)} />
            </div>
            <div>
              <div className="text-xs text-muted-foreground mb-1">To</div>
              <Input type="date" className="w-[150px]" value={to} min={from} onChange={(e) => e.target.value && setTo(e.target.value)} />
            </div>
            <div className="relative flex-1 min-w-[180px]">
              <Search className="w-4 h-4 absolute left-2.5 top-1/2 -translate-y-1/2 text-muted-foreground" />
              <Input className="pl-8" placeholder="Search return, bill, supplier or item" value={search} onChange={(e) => setSearch(e.target.value)} />
            </div>
          </div>
          <PurchaseReturnList from={from} to={to} isAdmin={isAdmin} search={search} />
        </div>
      )}
    </div>
  );
}
