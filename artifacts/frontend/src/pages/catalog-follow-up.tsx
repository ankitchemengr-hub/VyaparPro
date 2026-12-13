// Catalog Follow-up: every customer has a private catalog link (/c/<token>,
// see pages/public-catalog.tsx). Every N days a customer is "due": the
// WhatsApp button opens WhatsApp with the message + link and marks it sent.
// Each row shows whether they opened it, what they liked and ordered.
// API: api-server routes/catalog-links.ts.
import { useMemo, useState } from "react";
import { Link } from "wouter";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useToast } from "@/hooks/use-toast";
import { Card, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Badge } from "@/components/ui/badge";
import {
  ChevronDown, ChevronUp, Copy, ExternalLink, Eye, Heart, Loader2, PauseCircle, PlayCircle, Search, Send, Settings2, ShoppingBag,
} from "lucide-react";
import { cn } from "@/lib/utils";

interface Row {
  entityId: number; name: string; mobile: string; place: string | null; token: string; paused: boolean; due: boolean;
  nextDueAt: string | null; lastSentAt: string | null; sendCount: number; lastOpenedAt: string | null; openCount: number;
  lastOrderAt: string | null; orderCount: number; likeCount: number; likedNames: string | null;
}
interface ListResponse { days: number; message: string; companyName: string; customers: Row[] }
interface Detail {
  liked: { productId: number; name: string; likedAt: string; views: number }[];
  viewed: { productId: number; name: string; views: number; lastViewedAt: string }[];
  orders: { id: number; orderNo: string; status: string; totalAmount: number; createdAt: string }[];
}

const KEY = ["/api/catalog-links"];

async function api<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, { credentials: "include", headers: init?.body ? { "Content-Type": "application/json" } : undefined, ...init });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data?.error ?? `Request failed (${res.status})`);
  return data as T;
}

const DAY = 86_400_000;
function ago(iso: string | null): string {
  if (!iso) return "never";
  const d = Math.floor((Date.now() - new Date(iso).getTime()) / DAY);
  return d <= 0 ? "today" : d === 1 ? "yesterday" : `${d} days ago`;
}
function inDays(iso: string | null): string {
  if (!iso) return "";
  const d = Math.ceil((new Date(iso).getTime() - Date.now()) / DAY);
  return d <= 0 ? "today" : d === 1 ? "tomorrow" : `in ${d} days`;
}

// Indian mobile → wa.me number (10 digits get 91 in front).
function waNumber(mobile: string): string | null {
  const d = mobile.replace(/\D/g, "").replace(/^0+/, "");
  if (d.length === 10) return `91${d}`;
  return d.length >= 11 && d.length <= 15 ? d : null;
}

const linkOf = (token: string) => `${window.location.origin}/c/${token}`;
const fill = (tpl: string, r: Row, company: string) =>
  tpl.replace(/\{name\}/g, r.name).replace(/\{company\}/g, company).replace(/\{link\}/g, linkOf(r.token));

type Filter = "due" | "all" | "liked" | "opened" | "paused";

function DetailPanel({ entityId }: { entityId: number }) {
  const { data, isLoading } = useQuery({
    queryKey: ["/api/catalog-links", entityId],
    queryFn: () => api<Detail>(`/api/catalog-links/${entityId}`),
  });
  if (isLoading || !data) return <div className="py-3 flex justify-center"><Loader2 className="w-4 h-4 animate-spin text-muted-foreground" /></div>;
  const none = !data.liked.length && !data.viewed.length && !data.orders.length;
  return (
    <div className="mt-3 rounded-md border bg-muted/30 p-3 space-y-3 text-sm" data-testid={`catalog-detail-${entityId}`}>
      {none && <p className="text-muted-foreground">Nothing yet — they have not liked, opened a product or ordered from the link.</p>}
      {data.liked.length > 0 && (
        <div>
          <div className="text-xs font-medium uppercase text-muted-foreground mb-1 flex items-center gap-1"><Heart className="w-3.5 h-3.5 fill-rose-500 text-rose-500" />Liked</div>
          <div className="flex flex-wrap gap-1.5">{data.liked.map((l) => <Badge key={l.productId} variant="secondary">{l.name}</Badge>)}</div>
        </div>
      )}
      {data.viewed.length > 0 && (
        <div>
          <div className="text-xs font-medium uppercase text-muted-foreground mb-1 flex items-center gap-1"><Eye className="w-3.5 h-3.5" />Looked at</div>
          <div className="flex flex-wrap gap-1.5">{data.viewed.map((v) => <Badge key={v.productId} variant="outline">{v.name} · {v.views}×</Badge>)}</div>
        </div>
      )}
      {data.orders.length > 0 && (
        <div>
          <div className="text-xs font-medium uppercase text-muted-foreground mb-1 flex items-center gap-1"><ShoppingBag className="w-3.5 h-3.5" />Orders from the link</div>
          <ul className="space-y-1">
            {data.orders.map((o) => (
              <li key={o.id}>
                <Link href={`/customer-orders/${o.id}`} className="text-primary hover:underline">{o.orderNo}</Link>
                <span className="text-muted-foreground"> · ₹{o.totalAmount.toLocaleString("en-IN")} · {o.status} · {ago(o.createdAt)}</span>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}

export default function CatalogFollowUp() {
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const { data, isLoading } = useQuery({ queryKey: KEY, queryFn: () => api<ListResponse>("/api/catalog-links") });
  const [filter, setFilter] = useState<Filter>("due");
  const [q, setQ] = useState("");
  const [open, setOpen] = useState<number | null>(null);
  const [showSettings, setShowSettings] = useState(false);
  const [days, setDays] = useState("");
  const [message, setMessage] = useState("");
  const [saving, setSaving] = useState(false);

  const rows = data?.customers ?? [];
  const counts = useMemo(() => ({
    due: rows.filter((r) => r.due).length,
    all: rows.length,
    liked: rows.filter((r) => r.likeCount > 0).length,
    opened: rows.filter((r) => r.openCount > 0).length,
    paused: rows.filter((r) => r.paused).length,
  }), [rows]);
  const query = q.trim().toLowerCase();
  const shown = rows.filter((r) =>
    (filter === "all" || (filter === "due" && r.due) || (filter === "liked" && r.likeCount > 0) || (filter === "opened" && r.openCount > 0) || (filter === "paused" && r.paused))
    && (!query || r.name.toLowerCase().includes(query) || r.mobile.includes(query) || (r.place ?? "").toLowerCase().includes(query)));

  const refresh = () => queryClient.invalidateQueries({ queryKey: KEY });

  const markSent = async (r: Row) => {
    try {
      await api(`/api/catalog-links/${r.entityId}/sent`, { method: "POST" });
      refresh();
    } catch (e: any) {
      toast({ title: "Could not mark as sent", description: e.message, variant: "destructive" });
    }
  };

  const setPaused = async (r: Row, paused: boolean) => {
    try {
      await api(`/api/catalog-links/${r.entityId}/pause`, { method: "POST", body: JSON.stringify({ paused }) });
      toast({ title: paused ? `${r.name}: catalog paused` : `${r.name}: catalog on again` });
      refresh();
    } catch (e: any) {
      toast({ title: "Could not save", description: e.message, variant: "destructive" });
    }
  };

  const copy = async (r: Row) => {
    try {
      await navigator.clipboard.writeText(fill(data!.message, r, data!.companyName));
      toast({ title: "Message and link copied" });
    } catch {
      toast({ title: "Copy failed", description: linkOf(r.token), variant: "destructive" });
    }
  };

  const openSettings = () => {
    setDays(String(data?.days ?? 7));
    setMessage(data?.message ?? "");
    setShowSettings((s) => !s);
  };

  const saveSettings = async () => {
    setSaving(true);
    try {
      await api("/api/catalog-links/settings", { method: "PUT", body: JSON.stringify({ days: Number(days), message }) });
      toast({ title: "Saved" });
      setShowSettings(false);
      refresh();
    } catch (e: any) {
      toast({ title: "Could not save", description: e.message, variant: "destructive" });
    } finally {
      setSaving(false);
    }
  };

  const FILTERS: { key: Filter; label: string }[] = [
    { key: "due", label: `Send today (${counts.due})` },
    { key: "liked", label: `Liked something (${counts.liked})` },
    { key: "opened", label: `Opened (${counts.opened})` },
    { key: "all", label: `All (${counts.all})` },
    { key: "paused", label: `Paused (${counts.paused})` },
  ];

  return (
    <div className="space-y-5">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <h1 className="text-2xl sm:text-3xl font-bold tracking-tight flex items-center gap-2">
            <Send className="w-7 h-7 text-primary shrink-0" />
            Catalog Follow-up
          </h1>
          <p className="text-sm text-muted-foreground mt-0.5">
            Send each customer their own catalog link on WhatsApp every {data?.days ?? 7} days. See who opened it, what they liked and ordered.
          </p>
        </div>
        <Button variant="outline" size="sm" className="shrink-0" onClick={openSettings} data-testid="button-catalog-settings">
          <Settings2 className="w-4 h-4 sm:mr-1" /><span className="hidden sm:inline">Settings</span>
        </Button>
      </div>

      {showSettings && (
        <Card>
          <CardContent className="p-4 space-y-3">
            <div className="flex items-center gap-2 text-sm">
              <span>Send every</span>
              <Input type="number" min={1} max={365} value={days} onChange={(e) => setDays(e.target.value)} className="w-20" data-testid="input-catalog-days" />
              <span>days</span>
            </div>
            <div className="space-y-1">
              <div className="text-sm">WhatsApp message</div>
              <Textarea value={message} onChange={(e) => setMessage(e.target.value)} rows={4} maxLength={1000} data-testid="input-catalog-message" />
              <p className="text-xs text-muted-foreground">{"{name}"} = customer name, {"{company}"} = your company, {"{link}"} = their catalog link (keep it).</p>
            </div>
            <div className="flex gap-2">
              <Button onClick={saveSettings} disabled={saving}>{saving && <Loader2 className="w-4 h-4 mr-1 animate-spin" />}Save</Button>
              <Button variant="outline" onClick={() => setShowSettings(false)}>Cancel</Button>
            </div>
          </CardContent>
        </Card>
      )}

      <div className="space-y-3">
        <div className="-mx-1 px-1 flex gap-2 overflow-x-auto pb-1 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
          {FILTERS.map((f) => (
            <button
              key={f.key}
              type="button"
              onClick={() => setFilter(f.key)}
              className={cn(
                "shrink-0 rounded-full border px-3 py-1.5 text-sm transition-colors",
                filter === f.key ? "border-primary bg-primary text-primary-foreground" : "bg-background hover:bg-accent",
              )}
              data-testid={`filter-catalog-${f.key}`}
            >
              {f.label}
            </button>
          ))}
        </div>
        <div className="relative">
          <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-muted-foreground" />
          <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search name, mobile, area" className="pl-9" />
        </div>
      </div>

      {isLoading ? (
        <div className="py-10 flex justify-center"><Loader2 className="w-6 h-6 animate-spin text-muted-foreground" /></div>
      ) : rows.length === 0 ? (
        <Card><CardContent className="p-8 text-center text-sm text-muted-foreground">No customers with a mobile number yet. Add customers (with mobile) under Customers.</CardContent></Card>
      ) : shown.length === 0 ? (
        <Card><CardContent className="p-8 text-center text-sm text-muted-foreground">
          {filter === "due" ? "Nobody to send today — all caught up. 🎉" : "No customers here."}
        </CardContent></Card>
      ) : (
        <div className="space-y-2">
          {shown.map((r) => {
            const wa = waNumber(r.mobile);
            const href = wa && data ? `https://wa.me/${wa}?text=${encodeURIComponent(fill(data.message, r, data.companyName))}` : undefined;
            const isOpen = open === r.entityId;
            return (
              <Card key={r.entityId} className={cn(r.paused && "opacity-60")} data-testid={`catalog-row-${r.entityId}`}>
                <CardContent className="p-3 sm:p-4">
                  <div className="flex flex-col sm:flex-row sm:items-center gap-3">
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-semibold">{r.name}</span>
                        {r.due && <Badge className="bg-orange-500 hover:bg-orange-500 text-white">Send today</Badge>}
                        {r.paused && <Badge variant="outline">Paused</Badge>}
                        {r.likeCount > 0 && <Badge variant="secondary" className="gap-1"><Heart className="w-3 h-3 fill-rose-500 text-rose-500" />{r.likeCount}</Badge>}
                        {r.orderCount > 0 && <Badge variant="secondary" className="gap-1"><ShoppingBag className="w-3 h-3" />{r.orderCount}</Badge>}
                      </div>
                      <div className="text-xs text-muted-foreground mt-0.5">{r.mobile}{r.place ? ` · ${r.place}` : ""}</div>
                      <div className="text-xs text-muted-foreground mt-1">
                        {r.lastSentAt ? `Sent ${ago(r.lastSentAt)}${r.sendCount > 1 ? ` (${r.sendCount}×)` : ""}` : "Not sent yet"}
                        {" · "}{r.openCount > 0 ? <span className="text-green-700 dark:text-green-400">Opened {ago(r.lastOpenedAt)}{r.openCount > 1 ? ` (${r.openCount}×)` : ""}</span> : "Not opened"}
                        {!r.due && !r.paused && r.nextDueAt ? ` · next ${inDays(r.nextDueAt)}` : ""}
                      </div>
                      {r.likedNames && <div className="text-xs mt-1 truncate"><Heart className="inline w-3 h-3 fill-rose-500 text-rose-500 mr-1" />{r.likedNames}</div>}
                    </div>
                    <div className="flex items-center gap-1.5 shrink-0">
                      {href ? (
                        <Button asChild size="sm" className="bg-[#25D366] hover:bg-[#1ebe5b] text-white">
                          <a href={href} target="_blank" rel="noopener noreferrer" onClick={() => markSent(r)} data-testid={`button-catalog-wa-${r.entityId}`}>
                            <Send className="w-4 h-4 mr-1" />WhatsApp
                          </a>
                        </Button>
                      ) : (
                        <span className="text-xs text-destructive">Mobile not valid</span>
                      )}
                      <Button size="icon" variant="ghost" className="h-9 w-9" title="Copy message + link" onClick={() => copy(r)}><Copy className="w-4 h-4" /></Button>
                      <Button size="icon" variant="ghost" className="h-9 w-9" title="See their catalog" asChild>
                        <a href={`/c/${r.token}?preview=1`} target="_blank" rel="noopener noreferrer"><ExternalLink className="w-4 h-4" /></a>
                      </Button>
                      <Button size="icon" variant="ghost" className="h-9 w-9" title={r.paused ? "Send again" : "Stop sending"} onClick={() => setPaused(r, !r.paused)}>
                        {r.paused ? <PlayCircle className="w-4 h-4" /> : <PauseCircle className="w-4 h-4" />}
                      </Button>
                      <Button size="icon" variant="ghost" className="h-9 w-9" title="Details" onClick={() => setOpen(isOpen ? null : r.entityId)} aria-expanded={isOpen} data-testid={`button-catalog-detail-${r.entityId}`}>
                        {isOpen ? <ChevronUp className="w-4 h-4" /> : <ChevronDown className="w-4 h-4" />}
                      </Button>
                    </div>
                  </div>
                  {isOpen && <DetailPanel entityId={r.entityId} />}
                </CardContent>
              </Card>
            );
          })}
        </div>
      )}
    </div>
  );
}
