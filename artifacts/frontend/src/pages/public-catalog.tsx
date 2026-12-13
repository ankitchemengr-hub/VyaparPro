// /c/<token> — a customer's own catalog link, opened from WhatsApp with no
// login: photos, their rates, ♡ to like, qty to order. Likes, product taps
// and orders go back to the shop (Catalog Follow-up, Customer Orders).
// API: api-server routes/catalog-links.ts (public part).
import { useEffect, useMemo, useState } from "react";
import { useParams } from "wouter";
import { Heart, ImageIcon, Loader2, Minus, MessageCircle, Plus, Search, ShoppingBag, X, CheckCircle2 } from "lucide-react";
import { cn } from "@/lib/utils";

interface Product {
  id: number; name: string; unit: string; group: string | null; brand: string | null;
  price: number | null; mrp: number | null; imageUrl: string | null; isNew: boolean; liked: boolean;
}
interface Catalog {
  company: { name: string; mobile: string | null; logoUrl: string | null };
  customer: { name: string };
  products: Product[];
}

const rs = (n: number) => `₹${n.toLocaleString("en-IN", { maximumFractionDigits: 2 })}`;

function waTo(mobile: string | null): string | null {
  const d = (mobile ?? "").replace(/\D/g, "").replace(/^0+/, "");
  return d.length === 10 ? `91${d}` : d.length >= 11 && d.length <= 15 ? d : null;
}

export default function PublicCatalog() {
  const { token } = useParams<{ token: string }>();
  const preview = new URLSearchParams(window.location.search).get("preview") === "1";
  const qs = preview ? "?preview=1" : "";
  const [data, setData] = useState<Catalog | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [liked, setLiked] = useState<Set<number>>(new Set());
  const [qty, setQty] = useState<Record<number, number>>({});
  const [group, setGroup] = useState("All");
  const [q, setQ] = useState("");
  const [zoom, setZoom] = useState<Product | null>(null);
  const [cartOpen, setCartOpen] = useState(false);
  const [note, setNote] = useState("");
  const [sending, setSending] = useState(false);
  const [placed, setPlaced] = useState<{ orderNo: string; totalAmount: number } | null>(null);

  useEffect(() => {
    fetch(`/api/public/catalog/${token}${qs}`)
      .then(async (r) => {
        const body = await r.json().catch(() => ({}));
        if (!r.ok) throw new Error(body?.error ?? "This link could not be opened.");
        return body as Catalog;
      })
      .then((c) => {
        setData(c);
        setLiked(new Set(c.products.filter((p) => p.liked).map((p) => p.id)));
        document.title = c.company.name || "Catalog";
      })
      .catch((e) => setError(e.message));
  }, [token, qs]);

  const products = data?.products ?? [];
  const groups = useMemo(() => {
    const g = Array.from(new Set(products.map((p) => p.group).filter(Boolean))) as string[];
    return g.length > 1 ? ["All", ...g] : [];
  }, [products]);
  const query = q.trim().toLowerCase();
  const shown = products.filter((p) =>
    (group === "All" || p.group === group) && (!query || `${p.name} ${p.brand ?? ""} ${p.group ?? ""}`.toLowerCase().includes(query)));
  const cart = products.filter((p) => (qty[p.id] ?? 0) > 0);
  const cartQty = cart.reduce((s, p) => s + qty[p.id], 0);
  const cartTotal = cart.reduce((s, p) => s + qty[p.id] * (p.price ?? 0), 0);

  const toggleLike = (p: Product) => {
    const on = !liked.has(p.id);
    setLiked((prev) => { const n = new Set(prev); if (on) n.add(p.id); else n.delete(p.id); return n; });
    if (!preview) {
      fetch(`/api/public/catalog/${token}/like`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ productId: p.id, liked: on }) }).catch(() => {});
    }
  };
  const setItemQty = (id: number, n: number) => setQty((prev) => ({ ...prev, [id]: Math.max(0, Math.min(99999, Math.round(n))) }));
  const openZoom = (p: Product) => {
    setZoom(p);
    fetch(`/api/public/catalog/${token}/view${qs}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ productId: p.id }) }).catch(() => {});
  };

  const sendOrder = async () => {
    if (preview) { setError(null); setCartOpen(false); alert("Preview only — your customer sends the order from their link."); return; }
    setSending(true);
    try {
      const r = await fetch(`/api/public/catalog/${token}/order`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ items: cart.map((p) => ({ productId: p.id, qty: qty[p.id] })), note }),
      });
      const body = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(body?.error ?? "Order could not be sent. Please try again.");
      setPlaced(body);
      setQty({});
      setNote("");
      setCartOpen(false);
      window.scrollTo(0, 0);
    } catch (e: any) {
      alert(e.message);
    } finally {
      setSending(false);
    }
  };

  const wa = waTo(data?.company.mobile ?? null);

  if (error) {
    return (
      <div className="min-h-screen bg-slate-50 flex items-center justify-center p-6 text-center">
        <div className="max-w-sm space-y-2">
          <ShoppingBag className="w-10 h-10 mx-auto text-slate-400" />
          <p className="text-slate-700">{error}</p>
        </div>
      </div>
    );
  }
  if (!data) {
    return <div className="min-h-screen bg-slate-50 flex items-center justify-center"><Loader2 className="w-7 h-7 animate-spin text-slate-400" /></div>;
  }

  return (
    <div className="min-h-screen bg-slate-50 text-slate-900 pb-28">
      <header className="sticky top-0 z-20 bg-white/95 backdrop-blur border-b">
        <div className="max-w-5xl mx-auto px-4 py-3 flex items-center gap-3">
          {data.company.logoUrl
            ? <img src={data.company.logoUrl} alt="" className="h-10 w-10 rounded-md object-contain bg-white border" />
            : <span className="h-10 w-10 rounded-md bg-orange-500 text-white flex items-center justify-center font-bold">{data.company.name.slice(0, 1)}</span>}
          <div className="min-w-0 flex-1">
            <div className="font-bold leading-tight truncate">{data.company.name}</div>
            <div className="text-xs text-slate-500 truncate">Namaste {data.customer.name} 🙏</div>
          </div>
          {wa && (
            <a href={`https://wa.me/${wa}`} target="_blank" rel="noopener noreferrer" className="shrink-0 inline-flex items-center gap-1 rounded-full bg-[#25D366] px-3 py-1.5 text-sm font-medium text-white">
              <MessageCircle className="w-4 h-4" /> Chat
            </a>
          )}
        </div>
        <div className="max-w-5xl mx-auto px-4 pb-3 space-y-2">
          <div className="relative">
            <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-slate-400" />
            <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search products" className="w-full h-10 rounded-lg border border-slate-300 bg-white pl-9 pr-3 text-[15px] outline-none focus:border-orange-500" />
          </div>
          {groups.length > 0 && (
            <div className="-mx-4 px-4 flex gap-2 overflow-x-auto [scrollbar-width:none]">
              {groups.map((g) => (
                <button key={g} type="button" onClick={() => setGroup(g)}
                  className={cn("shrink-0 rounded-full border px-3 py-1 text-sm", group === g ? "border-orange-500 bg-orange-500 text-white" : "border-slate-300 bg-white text-slate-700")}>
                  {g}
                </button>
              ))}
            </div>
          )}
        </div>
      </header>

      {preview && <div className="bg-amber-100 text-amber-900 text-center text-sm py-1.5">Preview — this is what your customer sees. Opens and likes here are not counted.</div>}

      {placed && (
        <div className="max-w-5xl mx-auto px-4 pt-4">
          <div className="rounded-xl border border-green-200 bg-green-50 p-4 flex gap-3" data-testid="catalog-order-placed">
            <CheckCircle2 className="w-6 h-6 text-green-600 shrink-0" />
            <div className="text-sm">
              <div className="font-semibold text-green-900">Order sent — {placed.orderNo}</div>
              <div className="text-green-800">{data.company.name} will confirm it soon. Total {rs(placed.totalAmount)} (GST, if any, on the bill).</div>
            </div>
          </div>
        </div>
      )}

      <main className="max-w-5xl mx-auto px-4 pt-4">
        {shown.length === 0 ? (
          <p className="py-12 text-center text-slate-500">{products.length === 0 ? "No products yet." : "Nothing matches your search."}</p>
        ) : (
          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-3">
            {shown.map((p) => {
              const n = qty[p.id] ?? 0;
              const isLiked = liked.has(p.id);
              return (
                <div key={p.id} className="rounded-xl bg-white border overflow-hidden flex flex-col" data-testid={`catalog-product-${p.id}`}>
                  <div className="relative aspect-square bg-slate-100">
                    <button type="button" onClick={() => openZoom(p)} className="h-full w-full" aria-label={`See ${p.name}`}>
                      {p.imageUrl
                        ? <img src={p.imageUrl} alt="" loading="lazy" className="h-full w-full object-cover" />
                        : <span className="h-full w-full flex items-center justify-center text-slate-300"><ImageIcon className="w-10 h-10" /></span>}
                    </button>
                    {p.isNew && <span className="absolute left-2 top-2 rounded-full bg-orange-500 px-2 py-0.5 text-[10px] font-bold text-white">NEW</span>}
                    <button type="button" onClick={() => toggleLike(p)} aria-pressed={isLiked} aria-label={isLiked ? "Unlike" : "Like"}
                      className="absolute right-2 top-2 h-9 w-9 rounded-full bg-white/90 shadow flex items-center justify-center" data-testid={`catalog-like-${p.id}`}>
                      <Heart className={cn("w-5 h-5", isLiked ? "fill-rose-500 text-rose-500" : "text-slate-500")} />
                    </button>
                  </div>
                  <div className="p-2.5 flex-1 flex flex-col gap-1.5">
                    <div className="text-sm font-medium leading-snug line-clamp-2">{p.name}</div>
                    <div className="text-sm">
                      {p.price != null
                        ? <><span className="font-bold">{rs(p.price)}</span><span className="text-xs text-slate-500"> / {p.unit}</span></>
                        : <span className="text-xs text-slate-500">Ask for price</span>}
                      {p.mrp != null && p.price != null && p.mrp > p.price && <span className="ml-1 text-xs text-slate-400 line-through">{rs(p.mrp)}</span>}
                    </div>
                    <div className="mt-auto">
                      {n === 0 ? (
                        <button type="button" onClick={() => setItemQty(p.id, 1)} className="w-full h-9 rounded-lg border border-orange-500 text-orange-600 text-sm font-semibold" data-testid={`catalog-add-${p.id}`}>
                          Add
                        </button>
                      ) : (
                        <div className="flex items-center h-9 rounded-lg bg-orange-500 text-white">
                          <button type="button" onClick={() => setItemQty(p.id, n - 1)} className="h-9 w-9 flex items-center justify-center" aria-label="Less"><Minus className="w-4 h-4" /></button>
                          <input inputMode="numeric" value={n} onChange={(e) => setItemQty(p.id, Number(e.target.value.replace(/\D/g, "")) || 0)}
                            className="w-full min-w-0 bg-transparent text-center font-semibold outline-none" aria-label="Quantity" />
                          <button type="button" onClick={() => setItemQty(p.id, n + 1)} className="h-9 w-9 flex items-center justify-center" aria-label="More"><Plus className="w-4 h-4" /></button>
                        </div>
                      )}
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </main>

      {cartQty > 0 && !cartOpen && (
        <div className="fixed inset-x-0 bottom-0 z-30 p-3 pb-[max(0.75rem,env(safe-area-inset-bottom))]">
          <button type="button" onClick={() => setCartOpen(true)} className="max-w-5xl mx-auto w-full h-14 rounded-xl bg-orange-500 text-white shadow-lg flex items-center justify-between px-4" data-testid="catalog-cart">
            <span className="text-left">
              <span className="block text-sm font-semibold">{cart.length} item{cart.length > 1 ? "s" : ""} · {cartQty} qty</span>
              <span className="block text-xs opacity-90">{rs(cartTotal)}</span>
            </span>
            <span className="font-bold">Send order →</span>
          </button>
        </div>
      )}

      {cartOpen && (
        <div className="fixed inset-0 z-40 bg-black/40 flex items-end sm:items-center justify-center" onClick={() => setCartOpen(false)}>
          <div className="w-full sm:max-w-md max-h-[85vh] overflow-y-auto rounded-t-2xl sm:rounded-2xl bg-white p-4 pb-[max(1rem,env(safe-area-inset-bottom))]" onClick={(e) => e.stopPropagation()}>
            <div className="flex items-center justify-between mb-3">
              <h2 className="text-lg font-bold">Your order</h2>
              <button type="button" onClick={() => setCartOpen(false)} aria-label="Close"><X className="w-5 h-5" /></button>
            </div>
            <ul className="divide-y">
              {cart.map((p) => (
                <li key={p.id} className="py-2 flex items-center gap-3">
                  <div className="min-w-0 flex-1">
                    <div className="text-sm font-medium truncate">{p.name}</div>
                    <div className="text-xs text-slate-500">{qty[p.id]} {p.unit}{p.price != null ? ` × ${rs(p.price)}` : ""}</div>
                  </div>
                  <div className="text-sm font-semibold">{p.price != null ? rs(qty[p.id] * p.price) : "—"}</div>
                  <button type="button" onClick={() => setItemQty(p.id, 0)} className="text-slate-400" aria-label="Remove"><X className="w-4 h-4" /></button>
                </li>
              ))}
            </ul>
            <div className="flex justify-between py-3 border-t font-bold"><span>Total</span><span>{rs(cartTotal)}</span></div>
            <textarea value={note} onChange={(e) => setNote(e.target.value)} maxLength={500} rows={2} placeholder="Note for the shop (optional) — e.g. delivery day"
              className="w-full rounded-lg border border-slate-300 p-2 text-sm outline-none focus:border-orange-500" />
            <button type="button" onClick={sendOrder} disabled={sending || cart.length === 0}
              className="mt-3 w-full h-12 rounded-xl bg-orange-500 text-white font-bold disabled:opacity-60 flex items-center justify-center gap-2" data-testid="catalog-send-order">
              {sending && <Loader2 className="w-5 h-5 animate-spin" />}Send order
            </button>
            <p className="mt-2 text-center text-xs text-slate-500">The shop confirms the order and the final bill (GST, if any, is added on the bill).</p>
          </div>
        </div>
      )}

      {zoom && (
        <div className="fixed inset-0 z-40 bg-black/80 flex flex-col items-center justify-center p-4" onClick={() => setZoom(null)}>
          <button type="button" className="absolute right-4 top-4 text-white" aria-label="Close"><X className="w-7 h-7" /></button>
          {zoom.imageUrl
            ? <img src={zoom.imageUrl} alt="" className="max-h-[70vh] max-w-full rounded-lg object-contain bg-white" />
            : <div className="h-60 w-60 rounded-lg bg-slate-200 flex items-center justify-center"><ImageIcon className="w-12 h-12 text-slate-400" /></div>}
          <div className="mt-4 text-center text-white">
            <div className="font-semibold">{zoom.name}</div>
            <div className="text-sm opacity-90">{zoom.price != null ? `${rs(zoom.price)} / ${zoom.unit}` : "Ask for price"}{zoom.brand ? ` · ${zoom.brand}` : ""}</div>
          </div>
        </div>
      )}
    </div>
  );
}
