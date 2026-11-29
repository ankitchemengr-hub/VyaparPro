// Customer Orders → New Order in three steps, like Create Invoice on a phone:
// 1. Customer — a saved mobile fills the name by itself, or search by name, or
//    save a new customer; 2. Items only — a search bar, each item added below
//    with its quantity typed in (Enter → next item); 3. Review — customer, all
//    items and the total qty, then Save. Tap a step (or Change) to go back. An order carries no rates; prices are
// set when the invoice is made from it.
import type React from "react";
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
import { matchProducts } from "@/lib/product-match";
import { Search, Loader2, Send, CheckCircle, User, Phone, MapPin, ArrowRight, Plus, X, Pencil } from "lucide-react";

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
              Save customer &amp; add items <ArrowRight className="w-4 h-4 ml-1.5" />
            </Button>
          </div>
        )}

        {value && (
          <Button className="w-full h-11" onClick={onNext} data-testid="button-next-items">
            Next: Add items <ArrowRight className="w-4 h-4 ml-1.5" />
          </Button>
        )}
    </div>
  );
}

// ── The form: 1. Customer → 2. Items → 3. Review & Save ───────────────────

interface Line { productId: number; name: string; unit: string; qty: number }
type Step = 1 | 2 | 3;

export function NewOrderForm({ onDone }: { onDone: () => void }) {
  const [step, setStep] = useState<Step>(1);
  const [customer, setCustomer] = useState<Customer | null>(null);
  const [lines, setLines] = useState<Line[]>([]);
  const go = (s: Step) => { setStep(s); window.scrollTo({ top: 0 }); };
  const count = lines.filter((l) => l.qty > 0).length;
  const canReach = (s: Step) => s === 1 || (!!customer && (s === 2 || count > 0));

  return (
    <div className="space-y-4">
      <div className="grid grid-cols-3 gap-2" data-testid="new-order-steps">
        {(["Customer", "Items", "Review"] as const).map((label, i) => {
          const s = (i + 1) as Step;
          return (
            <button
              key={label}
              type="button"
              disabled={!canReach(s)}
              onClick={() => go(s)}
              className="flex flex-col gap-1.5 text-left disabled:opacity-50"
              aria-current={step === s ? "step" : undefined}
              data-testid={`button-order-step-${s}`}
            >
              <span className={`h-1 rounded-full ${s <= step ? "bg-primary" : "bg-muted"}`} />
              <span className={`text-[11px] font-semibold uppercase tracking-wide ${step === s ? "text-primary" : "text-muted-foreground"}`}>
                {s}. {label}{s === 2 && count ? ` (${count})` : ""}
              </span>
            </button>
          );
        })}
      </div>

      {step === 1 && (
        <Card className="max-w-xl">
          <CardHeader className="pb-3">
            <CardTitle className="text-base flex items-center gap-2"><User className="w-4 h-4 text-primary" /> Customer Details</CardTitle>
          </CardHeader>
          <CardContent>
            <CustomerStep value={customer} onPick={setCustomer} onNext={() => go(2)} />
          </CardContent>
        </Card>
      )}

      {step === 2 && <ItemsEntry lines={lines} setLines={setLines} onNext={() => go(3)} />}

      {step === 3 && customer && (
        <Review customer={customer} lines={lines} onEdit={go} onDone={onDone} />
      )}
    </div>
  );
}

// ── Step 2: items only — a search bar, and each item added below with its qty

function ItemsEntry({ lines, setLines, onNext }: {
  lines: Line[];
  setLines: React.Dispatch<React.SetStateAction<Line[]>>;
  onNext: () => void;
}) {
  const { data: products = [] } = useListProducts({ forSale: true });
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
  // After adding a product, jump to its quantity.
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
    const el = qtyRefs.current[p.id];
    if (lines.some((l) => l.productId === p.id) && el) { el.focus(); el.select(); return; }
    focusQtyOf.current = p.id;
    setLines((prev) => [...prev, { productId: p.id, name: p.name, unit: p.unit ?? "", qty: 1 }]);
  };
  const setQty = (id: number, qty: number) => setLines((prev) => prev.map((l) => (l.productId === id ? { ...l, qty } : l)));
  const remove = (id: number) => setLines((prev) => prev.filter((l) => l.productId !== id));
  const count = lines.filter((l) => l.qty > 0).length;

  return (
    <div className="space-y-3 pb-24">
      <div className="relative" ref={boxRef}>
        <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-5 h-5 text-muted-foreground pointer-events-none" />
        <Input
          ref={searchInput}
          autoFocus
          value={query}
          onChange={(e) => { setQuery(e.target.value); setOpen(true); }}
          onFocus={() => setOpen(true)}
          onKeyDown={(e) => {
            if (e.key === "ArrowDown") { e.preventDefault(); setOpen(true); setActiveIdx((i) => Math.min(i + 1, found.length - 1)); }
            else if (e.key === "ArrowUp") { e.preventDefault(); setActiveIdx((i) => Math.max(i - 1, 0)); }
            else if (e.key === "Enter" && found[activeIdx] && (open || query)) { e.preventDefault(); add(found[activeIdx]); }
            else if (e.key === "Escape") setOpen(false);
          }}
          placeholder="Search item name, code or scan…"
          className="pl-10 h-12 text-base rounded-xl"
          data-testid="input-product-search"
        />
        {open && (
          <div className="absolute z-50 inset-x-0 top-full mt-1 max-h-80 overflow-y-auto rounded-xl border bg-popover shadow-lg">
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

      {!lines.length ? (
        <div className="text-center py-12 text-sm text-muted-foreground">Search above and add the items the customer wants.</div>
      ) : (
        <div className="divide-y border-y">
          {lines.map((l, i) => (
            <div key={l.productId} className="flex items-center gap-3 py-2.5 px-1" data-testid={`order-line-${l.productId}`}>
              <span className="text-xs text-muted-foreground tabular-nums w-5 shrink-0">{i + 1}.</span>
              <div className="min-w-0 flex-1">
                <div className="text-sm font-medium leading-tight break-words">{l.name}</div>
                {l.unit && <div className="text-[11px] text-muted-foreground">{l.unit}</div>}
              </div>
              <NumberInput
                ref={(el) => { qtyRefs.current[l.productId] = el; }}
                min={0}
                step="any"
                value={l.qty}
                onChange={(v) => setQty(l.productId, v)}
                onFocus={(e) => e.currentTarget.select()}
                onKeyDown={(e) => {
                  // Enter: this line is done → back to the search for the next item.
                  if (e.key === "Enter") { e.preventDefault(); searchInput.current?.focus(); }
                }}
                aria-label={`Quantity of ${l.name}`}
                className="h-10 w-20 sm:w-28 shrink-0 px-2 text-center text-base font-semibold [appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none"
                data-testid={`input-qty-${l.productId}`}
              />
              <button
                type="button"
                onClick={() => remove(l.productId)}
                className="shrink-0 p-1.5 text-muted-foreground hover:text-destructive"
                aria-label="Remove item"
                data-testid={`button-remove-${l.productId}`}
              >
                <X className="w-4 h-4" />
              </button>
            </div>
          ))}
        </div>
      )}

      <div className="fixed inset-x-0 bottom-0 z-30 border-t bg-background/95 backdrop-blur px-4 py-3 md:static md:border-0 md:bg-transparent md:p-0">
        <div className="flex items-center gap-3 md:justify-end">
          <div className="min-w-0 flex-1 md:flex-none text-sm text-muted-foreground">{count} {count === 1 ? "item" : "items"}</div>
          <Button size="lg" disabled={!count} onClick={onNext} data-testid="button-next-review">
            Next: Review <ArrowRight className="w-4 h-4 ml-1.5" />
          </Button>
        </div>
      </div>
    </div>
  );
}

// ── Step 3: customer + every item + total qty, then Save ───────────────────

function Review({ customer, lines, onEdit, onDone }: {
  customer: Customer;
  lines: Line[];
  onEdit: (s: Step) => void;
  onDone: () => void;
}) {
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const createOrder = useCreateCustomerOrder();
  const valid = lines.filter((l) => l.qty > 0);
  const totalQty = valid.reduce((s, l) => s + l.qty, 0);
  const today = new Date().toLocaleDateString("en-IN");

  const save = () => {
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
    <div className="space-y-4 pb-24 max-w-3xl">
      <Card>
        <CardContent className="p-4 flex items-start justify-between gap-3">
          <div className="min-w-0 space-y-1">
            <div className="text-[11px] uppercase tracking-wider text-muted-foreground">Customer</div>
            <div className="font-semibold text-lg leading-tight break-words" data-testid="text-order-customer">{customer.name}</div>
            <div className="flex items-center gap-4 text-sm text-muted-foreground flex-wrap">
              {customer.mobile && <span className="flex items-center gap-1"><Phone className="w-3 h-3" />{customer.mobile}</span>}
              {customer.place && <span className="flex items-center gap-1"><MapPin className="w-3 h-3" />{customer.place}</span>}
            </div>
            <div className="text-xs text-muted-foreground">Order date: {today}</div>
          </div>
          <Button variant="ghost" size="sm" className="shrink-0" onClick={() => onEdit(1)} data-testid="button-edit-customer">
            <Pencil className="w-3.5 h-3.5 mr-1" /> Change
          </Button>
        </CardContent>
      </Card>

      <Card>
        <CardHeader className="pb-2 flex-row items-center justify-between">
          <CardTitle className="text-base">Order Items</CardTitle>
          <Button variant="ghost" size="sm" onClick={() => onEdit(2)} data-testid="button-edit-items">
            <Pencil className="w-3.5 h-3.5 mr-1" /> Change
          </Button>
        </CardHeader>
        <CardContent className="p-0">
          <table className="w-full table-fixed text-sm tabular-nums">
            <thead>
              <tr className="border-y bg-muted/40 text-left text-xs text-muted-foreground">
                <th className="py-2 pl-4 pr-1 w-9 font-medium">#</th>
                <th className="py-2 px-2 font-medium">Item</th>
                <th className="py-2 pl-2 pr-4 w-24 text-right font-medium">Qty</th>
              </tr>
            </thead>
            <tbody>
              {valid.map((l, i) => (
                <tr key={l.productId} className="border-b last:border-0 align-top" data-testid={`review-line-${l.productId}`}>
                  <td className="py-2 pl-4 pr-1 text-xs text-muted-foreground">{i + 1}</td>
                  <td className="py-2 px-2 break-words font-medium leading-snug">{l.name}</td>
                  <td className="py-2 pl-2 pr-4 text-right font-semibold">
                    {l.qty.toLocaleString("en-IN")}
                    {l.unit && <div className="text-[11px] font-normal text-muted-foreground">{l.unit}</div>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          <div className="flex justify-between border-t px-4 py-3 text-base font-bold">
            <span>Total qty · {valid.length} {valid.length === 1 ? "item" : "items"}</span>
            <span data-testid="text-order-qty">{totalQty.toLocaleString("en-IN")}</span>
          </div>
        </CardContent>
      </Card>

      <div className="fixed inset-x-0 bottom-0 z-30 border-t bg-background/95 backdrop-blur px-4 py-3 md:static md:border-0 md:bg-transparent md:p-0">
        <div className="flex items-center gap-3 md:justify-end">
          <div className="min-w-0 flex-1 md:flex-none text-sm">
            <div className="text-xs text-muted-foreground truncate">{customer.name}</div>
            <div className="font-bold">Total qty {totalQty.toLocaleString("en-IN")}</div>
          </div>
          <Button size="lg" disabled={!valid.length || createOrder.isPending} onClick={save} data-testid="button-submit-order">
            {createOrder.isPending ? <Loader2 className="w-4 h-4 mr-2 animate-spin" /> : <Send className="w-4 h-4 mr-2" />}
            Save Order
          </Button>
        </div>
      </div>
    </div>
  );
}
