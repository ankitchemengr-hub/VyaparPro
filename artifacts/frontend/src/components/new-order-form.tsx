// Customer Orders → New Order, laid out like Create Invoice on one screen: a
// Customer box (tap it to pick or change — a saved mobile fills the name by
// itself, or search by name, or save a new customer) and, separately, the
// Order Items — search / scan, Enter to add, quantity typed straight in. An order carries no rates; prices are
// set when the invoice is made from it.
import { useEffect, useRef, useState } from "react";
import {
  useListProducts,
  useListEntities,
  useCreateEntity,
  useCreateCustomerOrder,
  useLookupEntityByMobile,
  getListCustomerOrdersQueryKey,
  getListEntitiesQueryKey,
  getLookupEntityByMobileQueryKey,
} from "@workspace/api-client-react";
import { useQueryClient } from "@tanstack/react-query";
import { useToast } from "@/hooks/use-toast";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { NumberInput } from "@/components/ui/number-input";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { matchProducts } from "@/lib/product-match";
import { Search, Loader2, Send, CheckCircle, User, Phone, MapPin, ArrowRight, Plus, Minus, Trash2 } from "lucide-react";

interface Customer {
  id: number;
  name: string;
  mobile: string | null;
  place: string;
}

function useDebounced<T>(value: T, ms: number): T {
  const [v, setV] = useState(value);
  useEffect(() => {
    const t = setTimeout(() => setV(value), ms);
    return () => clearTimeout(t);
  }, [value, ms]);
  return v;
}

const toCustomer = (e: any): Customer => ({
  id: e.id,
  name: e.name ?? "",
  mobile: e.mobile ?? null,
  place: [e.area, e.city, e.district].filter(Boolean).join(", "),
});

export function NewOrderForm({ onDone }: { onDone: () => void }) {
  const [customer, setCustomer] = useState<Customer | null>(null);
  const [picking, setPicking] = useState(true);
  const today = new Date().toLocaleDateString("en-IN");

  return (
    <div className="space-y-4">
      <Card>
        <CardHeader className="pb-3">
          <CardTitle className="text-base flex items-center gap-2"><User className="w-4 h-4 text-primary" /> Customer Details</CardTitle>
        </CardHeader>
        <CardContent>
          <button
            type="button"
            onClick={() => setPicking(true)}
            className="w-full text-left flex items-start justify-between gap-4 rounded-md -m-2 p-2 hover:bg-accent transition-colors"
            data-testid="button-change-customer"
          >
            {customer ? (
              <div className="space-y-1 min-w-0">
                <div className="font-semibold text-lg leading-tight" data-testid="text-order-customer">{customer.name}</div>
                <div className="flex items-center gap-4 text-sm text-muted-foreground flex-wrap">
                  {customer.mobile && <span className="flex items-center gap-1"><Phone className="w-3 h-3" />{customer.mobile}</span>}
                  {customer.place && <span className="flex items-center gap-1"><MapPin className="w-3 h-3" />{customer.place}</span>}
                </div>
                <div className="text-xs text-muted-foreground">Order date: {today}</div>
              </div>
            ) : (
              <div className="flex items-center gap-2 text-muted-foreground">
                <Search className="w-4 h-4" /> Tap to select the customer (mobile or name)
              </div>
            )}
            <span className="shrink-0 text-sm font-medium text-primary">{customer ? "Change" : "Select"}</span>
          </button>
        </CardContent>
      </Card>

      <ItemsStep customer={customer} onNeedCustomer={() => setPicking(true)} onDone={onDone} />

      <Dialog open={picking} onOpenChange={setPicking}>
        <DialogContent className="max-w-md max-h-[90vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2"><User className="w-4 h-4" /> {customer ? "Change customer" : "Select customer"}</DialogTitle>
            <DialogDescription>Search by mobile or name, or add a new customer.</DialogDescription>
          </DialogHeader>
          <CustomerStep value={customer} onPick={setCustomer} onNext={() => setPicking(false)} />
        </DialogContent>
      </Dialog>
    </div>
  );
}

// ── Customer picker (dialog) ───────────────────────────────────────────────────────

function CustomerStep({ value, onPick, onNext }: { value: Customer | null; onPick: (c: Customer | null) => void; onNext: () => void }) {
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const [mode, setMode] = useState<"mobile" | "name">("mobile");
  const [mobile, setMobile] = useState(value?.mobile ?? "");
  const [name, setName] = useState("");
  const [area, setArea] = useState("");
  const [district, setDistrict] = useState("");
  const [pinCode, setPinCode] = useState("");

  const { data: lookup, isFetching: looking } = useLookupEntityByMobile(
    { mobile },
    { query: { enabled: mode === "mobile" && mobile.length === 10, queryKey: getLookupEntityByMobileQueryKey({ mobile }) } },
  );
  // A saved number fills the customer straight away.
  useEffect(() => {
    if (mode !== "mobile" || mobile.length !== 10 || looking || !lookup) return;
    if (lookup.found && lookup.entity && value?.id !== lookup.entity.id) {
      onPick(toCustomer(lookup.entity));
      onNext();
    }
  }, [lookup, looking, mobile, mode]); // eslint-disable-line react-hooks/exhaustive-deps
  const notFound = mode === "mobile" && mobile.length === 10 && !looking && lookup && !lookup.found;

  const [nameQuery, setNameQuery] = useState("");
  const debounced = useDebounced(nameQuery.trim(), 250);
  const nameParams = { type: "customer" as const, search: debounced };
  const { data: matches = [], isFetching: searching } = useListEntities(nameParams, {
    query: { enabled: mode === "name" && debounced.length >= 1, queryKey: getListEntitiesQueryKey(nameParams) },
  });
  const [activeIdx, setActiveIdx] = useState(0);
  useEffect(() => setActiveIdx(0), [debounced, matches.length]);

  const createEntity = useCreateEntity();
  const saveNew = () => {
    if (!name.trim()) {
      toast({ title: "Enter the customer's name", variant: "destructive" });
      return;
    }
    createEntity.mutate(
      {
        data: {
          type: "customer",
          name: name.trim(),
          mobile,
          area: area || undefined,
          district: district || undefined,
          pinCode: pinCode || undefined,
        },
      },
      {
        onSuccess: (created: any) => {
          queryClient.invalidateQueries({ queryKey: getListEntitiesQueryKey() });
          queryClient.invalidateQueries({ queryKey: getLookupEntityByMobileQueryKey({ mobile }) });
          toast({ title: "Customer saved", description: created.name });
          onPick(toCustomer(created));
          onNext();
        },
        onError: (err: any) => toast({ title: "Could not save the customer", description: err?.message, variant: "destructive" }),
      },
    );
  };

  return (
    <div className="space-y-4">
        <div className="grid grid-cols-2 gap-2">
          <Button type="button" size="sm" variant={mode === "mobile" ? "default" : "outline"} onClick={() => setMode("mobile")} data-testid="button-search-mode-mobile">By Mobile</Button>
          <Button type="button" size="sm" variant={mode === "name" ? "default" : "outline"} onClick={() => setMode("name")} data-testid="button-search-mode-name">By Name</Button>
        </div>

        {mode === "mobile" ? (
          <div className="space-y-1.5">
            <Label htmlFor="no-mobile">Mobile number</Label>
            <div className="relative">
              <Input
                id="no-mobile"
                inputMode="numeric"
                autoFocus
                placeholder="10-digit mobile"
                value={mobile}
                maxLength={10}
                onChange={(e) => {
                  const v = e.target.value.replace(/\D/g, "");
                  setMobile(v);
                  if (value && value.mobile !== v) onPick(null);
                }}
                className="font-mono text-base h-11 pr-9"
                data-testid="input-customer-mobile"
              />
              {looking && <Loader2 className="absolute right-3 top-3.5 h-4 w-4 animate-spin text-muted-foreground" />}
            </div>
          </div>
        ) : (
          <div className="space-y-2">
            <div className="relative">
              <Search className="absolute left-3 top-3.5 h-4 w-4 text-muted-foreground" />
              <Input
                autoFocus
                placeholder="Type the customer's name"
                value={nameQuery}
                onChange={(e) => setNameQuery(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "ArrowDown") { e.preventDefault(); setActiveIdx((i) => Math.min(i + 1, matches.length - 1)); }
                  else if (e.key === "ArrowUp") { e.preventDefault(); setActiveIdx((i) => Math.max(i - 1, 0)); }
                  else if (e.key === "Enter" && matches[activeIdx]) { e.preventDefault(); onPick(toCustomer(matches[activeIdx])); onNext(); }
                }}
                className="pl-9 h-11"
                data-testid="input-customer-name-search"
              />
            </div>
            {debounced && (
              <div className="rounded-md border max-h-72 overflow-y-auto divide-y">
                {searching && !matches.length ? (
                  <div className="p-3 text-sm text-muted-foreground flex items-center gap-2"><Loader2 className="w-4 h-4 animate-spin" /> Searching…</div>
                ) : !matches.length ? (
                  <div className="p-3 text-sm text-muted-foreground">No customer found. Use "By Mobile" to add a new one.</div>
                ) : matches.map((e: any, i: number) => (
                  <button
                    key={e.id}
                    type="button"
                    onClick={() => { onPick(toCustomer(e)); onNext(); }}
                    onMouseEnter={() => setActiveIdx(i)}
                    className={`w-full text-left px-3 py-2.5 text-sm ${i === activeIdx ? "bg-primary text-primary-foreground" : "hover:bg-accent"}`}
                    data-testid={`customer-option-${e.id}`}
                  >
                    <div className="font-medium">{e.name}</div>
                    <div className={`text-xs ${i === activeIdx ? "text-primary-foreground/80" : "text-muted-foreground"}`}>
                      {[e.mobile, e.area, e.city, e.district].filter(Boolean).join(" · ")}
                    </div>
                  </button>
                ))}
              </div>
            )}
          </div>
        )}

        {value && (
          <div className="rounded-md border border-emerald-300 bg-emerald-50 dark:bg-emerald-950/30 p-3 flex items-center gap-3" data-testid="selected-customer">
            <CheckCircle className="w-5 h-5 text-emerald-600 shrink-0" />
            <div className="min-w-0 flex-1">
              <div className="font-semibold text-base">{value.name}</div>
              <div className="text-xs text-muted-foreground">{[value.mobile, value.place].filter(Boolean).join(" · ")}</div>
            </div>
          </div>
        )}

        {notFound && !value && (
          <div className="space-y-3 rounded-md border border-dashed p-3">
            <div className="text-sm font-medium">New customer — {mobile}</div>
            <div className="space-y-1.5">
              <Label htmlFor="no-name">Customer name</Label>
              <Input id="no-name" autoFocus placeholder="Customer name" value={name} onChange={(e) => setName(e.target.value)} className="h-11" data-testid="input-customer-name" />
            </div>
            <div className="grid grid-cols-2 gap-2">
              <div className="space-y-1.5">
                <Label htmlFor="no-area">Area / City</Label>
                <Input id="no-area" placeholder="Optional" value={area} onChange={(e) => setArea(e.target.value)} data-testid="input-customer-area" />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="no-district">District</Label>
                <Input id="no-district" placeholder="Optional" value={district} onChange={(e) => setDistrict(e.target.value)} data-testid="input-customer-district" />
              </div>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="no-pin">Pin code</Label>
              <Input id="no-pin" inputMode="numeric" placeholder="Optional" maxLength={6} value={pinCode} onChange={(e) => setPinCode(e.target.value.replace(/\D/g, ""))} data-testid="input-customer-pincode" />
            </div>
            <Button className="w-full" onClick={saveNew} disabled={createEntity.isPending} data-testid="button-save-customer">
              {createEntity.isPending && <Loader2 className="w-4 h-4 mr-2 animate-spin" />}
              Save customer <ArrowRight className="w-4 h-4 ml-1.5" />
            </Button>
          </div>
        )}

        {value && (
          <Button className="w-full h-11" onClick={onNext} data-testid="button-next-items">
            Use this customer
          </Button>
        )}
    </div>
  );
}

// ── Items ──────────────────────────────────────────────────────────

interface Line { productId: number; name: string; unit: string; qty: number }

function ItemsStep({ customer, onNeedCustomer, onDone }: { customer: Customer | null; onNeedCustomer: () => void; onDone: () => void }) {
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const { data: products = [] } = useListProducts({ forSale: true });
  const createOrder = useCreateCustomerOrder();

  const [lines, setLines] = useState<Line[]>([]);
  const [query, setQuery] = useState("");
  const [open, setOpen] = useState(false);
  const [activeIdx, setActiveIdx] = useState(0);
  const searchInput = useRef<HTMLInputElement>(null);
  const qtyRefs = useRef<Record<number, HTMLInputElement | null>>({});
  const focusQtyOf = useRef<number | null>(null);
  const boxRef = useRef<HTMLDivElement>(null);

  const found = matchProducts(products as any[], query).slice(0, 15);
  useEffect(() => setActiveIdx(0), [query]);
  useEffect(() => {
    const close = (e: MouseEvent) => { if (boxRef.current && !boxRef.current.contains(e.target as Node)) setOpen(false); };
    document.addEventListener("mousedown", close);
    return () => document.removeEventListener("mousedown", close);
  }, []);
  // After adding a product, jump to its quantity box.
  useEffect(() => {
    const id = focusQtyOf.current;
    if (id == null) return;
    focusQtyOf.current = null;
    const el = qtyRefs.current[id];
    if (el) { el.focus(); el.select(); }
  }, [lines]);

  const add = (p: any) => {
    setQuery("");
    setOpen(false);
    // Already on the list: just go to its quantity.
    const el = qtyRefs.current[p.id];
    if (lines.some((l) => l.productId === p.id) && el) { el.focus(); el.select(); return; }
    focusQtyOf.current = p.id;
    setLines((prev) => [...prev, { productId: p.id, name: p.name, unit: p.unit ?? "", qty: 1 }]);
  };
  const setQty = (id: number, qty: number) => setLines((prev) => prev.map((l) => (l.productId === id ? { ...l, qty } : l)));
  const remove = (id: number) => setLines((prev) => prev.filter((l) => l.productId !== id));

  const valid = lines.filter((l) => l.qty > 0);
  const totalQty = valid.reduce((s, l) => s + l.qty, 0);

  const submit = () => {
    if (!valid.length) {
      toast({ title: "Add at least one item", variant: "destructive" });
      return;
    }
    if (!customer) {
      toast({ title: "Select the customer first", variant: "destructive" });
      onNeedCustomer();
      return;
    }
    createOrder.mutate(
      {
        data: {
          entityId: customer.id,
          items: valid.map((l) => ({ productId: l.productId, qty: l.qty })),
          customerName: customer.name || undefined,
          customerMobile: customer.mobile || undefined,
          isDraft: false,
        },
      },
      {
        onSuccess: (order: any) => {
          toast({ title: "Order saved", description: `Order ${order.orderNo ?? `#${order.id}`} for ${customer.name}.` });
          queryClient.invalidateQueries({ queryKey: getListCustomerOrdersQueryKey() });
          onDone();
        },
        onError: (err: any) => toast({ title: "Could not save the order", description: err?.message ?? "Please try again", variant: "destructive" }),
      },
    );
  };

  return (
    <div className="space-y-4 pb-24 md:pb-0">
      <Card>
        <CardHeader className="pb-2 flex-row items-center justify-between">
          <CardTitle className="text-base">Order Items</CardTitle>
          <span className="text-xs text-muted-foreground">{lines.length} item{lines.length !== 1 ? "s" : ""}</span>
        </CardHeader>
        <div className="px-4 sm:px-6 pb-3 relative" ref={boxRef}>
          <div className="relative">
            <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-muted-foreground pointer-events-none" />
            <Input
              ref={searchInput}
              value={query}
              onChange={(e) => { setQuery(e.target.value); setOpen(true); }}
              onFocus={() => setOpen(true)}
              onKeyDown={(e) => {
                if (e.key === "ArrowDown") { e.preventDefault(); setOpen(true); setActiveIdx((i) => Math.min(i + 1, found.length - 1)); }
                else if (e.key === "ArrowUp") { e.preventDefault(); setActiveIdx((i) => Math.max(i - 1, 0)); }
                else if (e.key === "Enter" && found[activeIdx] && (open || query)) { e.preventDefault(); add(found[activeIdx]); }
                else if (e.key === "Escape") setOpen(false);
              }}
              placeholder="Search or scan item / part no…"
              className="pl-9 h-10"
              data-testid="input-product-search"
            />
          </div>
          {open && (
            <div className="absolute z-50 left-4 right-4 sm:left-6 sm:right-6 top-full mt-1 max-h-72 overflow-y-auto rounded-md border bg-popover shadow-lg">
              {!found.length ? (
                <div className="p-3 text-sm text-muted-foreground">No products found.</div>
              ) : found.map((p: any, idx: number) => {
                const active = idx === activeIdx;
                const added = lines.some((l) => l.productId === p.id);
                return (
                  <button
                    key={p.id}
                    type="button"
                    onClick={() => add(p)}
                    onMouseEnter={() => setActiveIdx(idx)}
                    className={`w-full text-left px-3 py-2.5 flex items-center justify-between gap-2 text-sm border-b last:border-0 ${active ? "bg-primary text-primary-foreground" : "hover:bg-accent"}`}
                    data-testid={`product-option-${p.id}`}
                  >
                    <div className="min-w-0 flex-1">
                      <div className="font-medium leading-snug">{p.name}</div>
                      <div className={`text-xs ${active ? "text-primary-foreground/80" : "text-muted-foreground"}`}>
                        {[p.itemCode, p.partNo ? `Part ${p.partNo}` : null, p.unit].filter(Boolean).join(" · ")}
                      </div>
                    </div>
                    {added ? (
                      <span className={`text-[10px] uppercase px-1.5 py-0.5 rounded font-medium ${active ? "bg-primary-foreground/20" : "bg-primary/10 text-primary"}`}>Added</span>
                    ) : (
                      <Plus className="w-4 h-4 shrink-0 opacity-70" />
                    )}
                  </button>
                );
              })}
            </div>
          )}
        </div>
        <CardContent className="p-0">
          {!lines.length ? (
            <div className="text-center py-10 text-sm text-muted-foreground">No items — search above to add products</div>
          ) : (
            // One line per item, as in Create Invoice: name on top (phone) or
            // left (computer), and a full-size Qty box you can type into, with
            // − / + beside it.
            <div className="divide-y border-t">
              {lines.map((l, i) => (
                <div key={l.productId} className="p-3 sm:px-6 flex flex-col gap-2.5 sm:flex-row sm:items-center sm:gap-4 min-w-0" data-testid={`order-line-${l.productId}`}>
                  <div className="flex items-start gap-2 min-w-0 sm:flex-1">
                    <span className="text-xs text-muted-foreground tabular-nums pt-0.5 w-5 shrink-0">{i + 1}.</span>
                    <div className="min-w-0 flex-1">
                      <div className="font-medium text-sm leading-tight break-words">{l.name}</div>
                      {l.unit && <div className="text-[11px] text-muted-foreground">{l.unit}</div>}
                    </div>
                    <Button variant="ghost" size="icon" className="h-8 w-8 -mt-1 shrink-0 text-destructive hover:text-destructive sm:hidden" onClick={() => remove(l.productId)} aria-label="Remove item" data-testid={`button-remove-mobile-${l.productId}`}>
                      <Trash2 className="w-4 h-4" />
                    </Button>
                  </div>
                  <div className="flex items-center gap-2 pl-7 sm:pl-0">
                    <Label className="text-xs text-muted-foreground shrink-0">Qty</Label>
                    <div className="flex items-center gap-1 flex-1 sm:flex-none sm:w-48">
                      <Button type="button" size="icon" variant="outline" className="h-11 w-11 shrink-0" disabled={l.qty <= 1} onClick={() => setQty(l.productId, Math.max(1, l.qty - 1))} aria-label="Decrease quantity" data-testid={`button-qty-minus-${l.productId}`}>
                        <Minus className="w-4 h-4" />
                      </Button>
                      <NumberInput
                        ref={(el) => { qtyRefs.current[l.productId] = el; }}
                        min={0}
                        step="any"
                        value={l.qty}
                        onChange={(v) => setQty(l.productId, v)}
                        onFocus={(e) => e.currentTarget.select()}
                        onKeyDown={(e) => {
                          // Enter: done with this line → back to the search for the next item.
                          if (e.key === "Enter") { e.preventDefault(); searchInput.current?.focus(); }
                        }}
                        className="h-11 min-w-0 flex-1 px-1 text-center text-lg font-semibold [appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none"
                        data-testid={`input-qty-${l.productId}`}
                      />
                      <Button type="button" size="icon" variant="outline" className="h-11 w-11 shrink-0" onClick={() => setQty(l.productId, l.qty + 1)} aria-label="Increase quantity" data-testid={`button-qty-plus-${l.productId}`}>
                        <Plus className="w-4 h-4" />
                      </Button>
                    </div>
                    <Button variant="ghost" size="icon" className="hidden sm:inline-flex h-9 w-9 shrink-0 text-destructive hover:text-destructive" onClick={() => remove(l.productId)} aria-label="Remove item" data-testid={`button-remove-${l.productId}`}>
                      <Trash2 className="w-4 h-4" />
                    </Button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </CardContent>
      </Card>

      <div className="fixed inset-x-0 bottom-0 z-30 border-t bg-background/95 backdrop-blur px-4 py-3 md:static md:border-0 md:bg-transparent md:p-0">
        <div className="flex items-center gap-3 md:justify-end">
          <div className="min-w-0 flex-1 md:flex-none text-sm">
            <div className="text-xs text-muted-foreground">{valid.length} {valid.length === 1 ? "item" : "items"}</div>
            <div className="font-bold" data-testid="text-order-qty">Total qty {totalQty.toLocaleString("en-IN")}</div>
          </div>
          <Button size="lg" disabled={!valid.length || createOrder.isPending} onClick={submit} data-testid="button-submit-order">
            {createOrder.isPending ? <Loader2 className="w-4 h-4 mr-2 animate-spin" /> : <Send className="w-4 h-4 mr-2" />}
            Save Order
          </Button>
        </div>
      </div>
    </div>
  );
}
