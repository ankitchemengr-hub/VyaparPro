import React, { useState, useMemo, useEffect, useRef } from "react";
import { Link, useLocation, useSearch } from "wouter";
import {
  useListPurchases,
  useCreatePurchase,
  useUpdatePurchase,
  useDeletePurchase,
  useGetPurchase,
  useListEntities,
  useCreateEntity,
  useListProducts,
  useCreateProduct,
  useListBrandMaster,
  useCreateBrand,
  getListPurchasesQueryKey,
  getGetPurchaseQueryKey,
  getListProductsQueryKey,
  getListEntitiesQueryKey,
  getListBrandMasterQueryKey,
  getRecalculatePricePreview,
  type PurchasePriceChange,
} from "@workspace/api-client-react";
import { RecalculatePricesDialog } from "@/components/recalculate-prices-dialog";
import { UpdateSalePriceDialog } from "@/components/update-sale-price-dialog";
import { useAuth } from "@/contexts/use-auth";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useToast } from "@/hooks/use-toast";
import { ProductDialog } from "@/pages/inventory";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from "@/components/ui/select";
import {
  Table, TableBody, TableCell, TableHead, TableHeader, TableRow,
} from "@/components/ui/table";
import {
  Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription, DialogFooter,
} from "@/components/ui/dialog";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent,
  AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import {
  Truck, Plus, Trash2, Loader2, FileText, Save, UserPlus, Pencil, ChevronsUpDown, Check,
  Paperclip, BarChart2, Download, Eye, File as FileIcon, X, FileImage, ArrowLeft, History, ChevronRight, Search, Undo2,
} from "lucide-react";
import jsPDF from "jspdf";
import * as XLSX from "xlsx";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import {
  Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList,
} from "@/components/ui/command";
import { cn } from "@/lib/utils";
import { matchProducts } from "@/lib/product-match";
import { GstinFetchButton, gstinPartyName } from "@/components/gstin-fetch";
import { BillAge } from "@/components/bill-age";
import { InfoTip } from "@/components/info-tip";
import { PurchaseReturnSection } from "@/components/purchase-return";

// Stock in hand for an item while buying it: red when out of stock or at/below
// its low-stock level, green otherwise.
function stockInfo(p: any): { text: string; low: boolean } {
  const stock = Number(p?.currentStock) || 0;
  const min = p?.minStockThreshold != null ? Number(p.minStockThreshold) : null;
  return {
    text: `${stock.toLocaleString("en-IN")} ${p?.unit ?? ""}`.trim(),
    low: stock <= 0 || (min != null && stock <= min),
  };
}

function StockBadge({ product, testId }: { product: any; testId?: string }) {
  const { text, low } = stockInfo(product);
  return (
    <span
      className={cn(
        "ml-auto shrink-0 rounded px-1.5 py-0.5 text-xs font-semibold tabular-nums whitespace-nowrap",
        low ? "bg-red-100 text-red-700 dark:bg-red-950/50 dark:text-red-300" : "bg-green-100 text-green-800 dark:bg-green-950/50 dark:text-green-300",
      )}
      title={`In stock: ${text}`}
      data-testid={testId}
    >
      {text}
    </span>
  );
}

function ProductCombobox({
  products,
  value,
  onChange,
  testId,
  invalid,
}: {
  products: any[];
  value: number | null;
  onChange: (id: string) => void;
  testId?: string;
  invalid?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [quickAddOpen, setQuickAddOpen] = useState(false);
  const queryClient = useQueryClient();
  const selected = products.find((p) => p.id === value);
  const trimmedQuery = query.trim();
  // Name, item code, part no. or barcode (a scan lands on top).
  const filtered = trimmedQuery ? matchProducts(products, trimmedQuery) : products;
  const exactMatch = products.some((p) => p.name.toLowerCase() === trimmedQuery.toLowerCase());

  return (
    <>
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button
          variant="outline"
          role="combobox"
          aria-expanded={open}
          className={cn("min-w-[180px] justify-between font-normal", invalid && "border-destructive text-destructive")}
          data-testid={testId}
        >
          <span className="truncate">{selected ? selected.name : "Pick product"}</span>
          <ChevronsUpDown className="ml-2 h-4 w-4 shrink-0 opacity-50" />
        </Button>
      </PopoverTrigger>
      {selected && (
        <div className="mt-1 flex items-center gap-1 text-xs text-muted-foreground">
          In stock:
          <span
            className={cn("font-semibold tabular-nums", stockInfo(selected).low ? "text-red-600" : "text-green-700 dark:text-green-400")}
            data-testid={testId ? `${testId}-stock` : undefined}
          >
            {stockInfo(selected).text}
          </span>
        </div>
      )}
      <PopoverContent className="w-[320px] max-w-[calc(100vw-2rem)] p-0" align="start">
        <Command shouldFilter={false}>
          <CommandInput placeholder="Search product…" value={query} onValueChange={setQuery} />
          <CommandList className="max-h-60">
            {filtered.length === 0 && (
              <CommandEmpty className="py-2 px-3 text-sm text-muted-foreground">No product found.</CommandEmpty>
            )}
            <CommandGroup>
              {filtered.map((p) => (
                <CommandItem
                  key={p.id}
                  value={p.name}
                  onSelect={() => {
                    onChange(String(p.id));
                    setOpen(false);
                    setQuery("");
                  }}
                >
                  <Check
                    className={cn("mr-2 h-4 w-4 shrink-0", value === p.id ? "opacity-100" : "opacity-0")}
                  />
                  <span className="min-w-0 flex-1 truncate">{p.name}</span>
                  <StockBadge product={p} testId={`purchase-pick-stock-${p.id}`} />
                </CommandItem>
              ))}
            </CommandGroup>
            {trimmedQuery && !exactMatch && (
              <CommandGroup>
                <CommandItem onSelect={() => { setOpen(false); setQuickAddOpen(true); }}>
                  <Plus className="mr-2 h-4 w-4" />
                  Add "{trimmedQuery}" as new product
                </CommandItem>
              </CommandGroup>
            )}
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
    <ProductDialog
      open={quickAddOpen}
      onOpenChange={setQuickAddOpen}
      initialValues={{ name: trimmedQuery }}
      onCreated={(created) => {
        // The purchase line pickers read useListProducts({}) — put the new
        // product in that exact cache now so it's selectable immediately.
        queryClient.setQueryData(getListProductsQueryKey({}), (old: any[] | undefined) => [...(old ?? []), created]);
        onChange(String(created.id));
        setQuery("");
      }}
    />
    </>
  );
}

// Searchable vendor picker — the plain Select's dropdown wouldn't scroll
// reliably on touch/mobile browsers and had no search, so vendor lists that
// grew past a few entries were hard to use. This swaps in the same
// Popover+Command combobox pattern already used for products/brands.
function VendorCombobox({
  vendors,
  value,
  onChange,
}: {
  vendors: any[];
  value: string;
  onChange: (id: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const selected = vendors.find((v) => String(v.id) === value);
  const trimmedQuery = query.trim();
  const filtered = trimmedQuery
    ? vendors.filter((v) => v.name.toLowerCase().includes(trimmedQuery.toLowerCase()))
    : vendors;

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button
          variant="outline"
          role="combobox"
          type="button"
          aria-expanded={open}
          className="flex-1 justify-between font-normal"
          data-testid="select-vendor"
        >
          <span className={cn("truncate", !selected && "text-muted-foreground")}>
            {selected ? `${selected.name}${selected.mobile ? ` · ${selected.mobile}` : ""}` : "Select vendor"}
          </span>
          <ChevronsUpDown className="ml-2 h-4 w-4 shrink-0 opacity-50" />
        </Button>
      </PopoverTrigger>
      <PopoverContent className="w-[280px] max-w-[calc(100vw-2rem)] p-0" align="start">
        <Command shouldFilter={false}>
          <CommandInput placeholder="Search vendor…" value={query} onValueChange={setQuery} />
          <CommandList className="max-h-60">
            {vendors.length === 0 && (
              <div className="px-2 py-3 text-sm text-muted-foreground">No vendors yet. Click + to add one.</div>
            )}
            {vendors.length > 0 && filtered.length === 0 && (
              <CommandEmpty className="py-2 px-3 text-sm text-muted-foreground">No vendor found.</CommandEmpty>
            )}
            <CommandGroup>
              {filtered.map((v) => (
                <CommandItem
                  key={v.id}
                  value={v.name}
                  onSelect={() => {
                    onChange(String(v.id));
                    setOpen(false);
                    setQuery("");
                  }}
                >
                  <Check className={cn("mr-2 h-4 w-4", value === String(v.id) ? "opacity-100" : "opacity-0")} />
                  {v.name}{v.mobile ? ` · ${v.mobile}` : ""}
                </CommandItem>
              ))}
            </CommandGroup>
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  );
}

// Lightweight duplicate of Inventory's BrandCombobox — lets a brand be added
// inline from here too, since a product created mid-purchase often needs a
// brand that doesn't exist yet either.
function BrandCombobox({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const { data: brands, isError: brandsFailedToLoad } = useListBrandMaster();
  const queryClient = useQueryClient();
  const createBrand = useCreateBrand();
  const { toast } = useToast();
  const list = brands ?? [];
  const trimmedQuery = query.trim();
  const filtered = trimmedQuery
    ? list.filter((b) => b.name.toLowerCase().includes(trimmedQuery.toLowerCase()))
    : list;
  const exactMatch = list.some((b) => b.name.toLowerCase() === trimmedQuery.toLowerCase());

  const handleCreate = () => {
    if (!trimmedQuery) return;
    createBrand.mutate(
      { data: { name: trimmedQuery } },
      {
        onSuccess: (created) => {
          queryClient.invalidateQueries({ queryKey: getListBrandMasterQueryKey() });
          onChange(created.name);
          setOpen(false);
          setQuery("");
        },
        onError: (err: any) => {
          toast({ title: "Failed to add brand", description: err?.message ?? "Server error", variant: "destructive" });
        },
      },
    );
  };

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button
          variant="outline"
          role="combobox"
          type="button"
          className="w-full justify-between font-normal"
          data-testid="input-quick-add-brand"
        >
          <span className={cn("truncate", !value && "text-muted-foreground")}>{value || "Select brand"}</span>
          <ChevronsUpDown className="ml-2 h-4 w-4 shrink-0 opacity-50" />
        </Button>
      </PopoverTrigger>
      <PopoverContent className="w-[280px] max-w-[calc(100vw-2rem)] p-0" align="start">
        <Command shouldFilter={false}>
          <CommandInput placeholder="Search or add brand…" value={query} onValueChange={setQuery} />
          <CommandList className="max-h-60">
            {brandsFailedToLoad && (
              <p className="py-2 px-3 text-xs text-destructive">Couldn't load brands — you can still type a new one below.</p>
            )}
            {filtered.length === 0 && (
              <CommandEmpty className="py-2 px-3 text-sm text-muted-foreground">No brand found.</CommandEmpty>
            )}
            <CommandGroup>
              {filtered.map((b) => (
                <CommandItem key={b.id} value={b.name} onSelect={() => { onChange(b.name); setOpen(false); setQuery(""); }}>
                  <Check className={cn("mr-2 h-4 w-4", value === b.name ? "opacity-100" : "opacity-0")} />
                  {b.name}
                </CommandItem>
              ))}
            </CommandGroup>
            {trimmedQuery && !exactMatch && (
              <CommandGroup>
                <CommandItem onSelect={handleCreate}>
                  <Plus className="mr-2 h-4 w-4" />
                  Add "{trimmedQuery}" as new brand
                </CommandItem>
              </CommandGroup>
            )}
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  );
}

function lineAmount(l: Line, isGst: boolean): number {
  const qty = Number(l.qty) || 0;
  const rate = Number(l.rate) || 0;
  const disc = Number(l.discountPct) || 0;
  const taxPct = isGst ? Number(l.taxPct) || 0 : 0;
  const base = qty * rate;
  const taxable = base - (base * disc / 100);
  return taxable + (taxable * taxPct / 100);
}

// Back-solves Rate from a directly-typed Amount, holding Qty/Disc%/GST% fixed
// — Amount itself is never stored, it's always qty*rate net of discount/tax,
// so "editing" it just means picking the rate that reproduces that total.
function rateForAmount(l: Line, isGst: boolean, amount: number): number | null {
  const qty = Number(l.qty) || 0;
  const disc = Number(l.discountPct) || 0;
  const taxPct = isGst ? Number(l.taxPct) || 0 : 0;
  const denom = qty * (1 - disc / 100) * (1 + taxPct / 100);
  if (!(denom > 0) || Number.isNaN(amount)) return null;
  return amount / denom;
}

// Renders purchase line items as a table on tablet/desktop and as stacked
// cards on mobile, so entry never requires horizontal scrolling on a phone.
function LineItemsEditor({
  lines,
  isGst,
  products,
  onPickProduct,
  onUpdateLine,
  onRemoveLine,
  testIdPrefix,
}: {
  lines: Line[];
  isGst: boolean;
  products: any[];
  onPickProduct: (i: number, v: string) => void;
  onUpdateLine: (i: number, patch: Partial<Line>) => void;
  onRemoveLine: (i: number) => void;
  testIdPrefix?: string;
}) {
  // Raw text of an in-progress Amount edit, keyed by row — kept separate from
  // the derived display value so mid-typing digits aren't reformatted out
  // from under the cursor; cleared on blur once the rate has been solved for.
  const [amountDrafts, setAmountDrafts] = useState<Record<number, string>>({});

  const handleAmountChange = (i: number, raw: string) => {
    setAmountDrafts((prev) => ({ ...prev, [i]: raw }));
    const newRate = rateForAmount(lines[i], isGst, Number(raw));
    if (newRate != null) onUpdateLine(i, { rate: String(newRate) });
  };
  const clearAmountDraft = (i: number) =>
    setAmountDrafts((prev) => {
      const next = { ...prev };
      delete next[i];
      return next;
    });

  return (
    <>
      {/* Tablet/desktop: table */}
      <div className="hidden sm:block overflow-x-auto">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead className="pl-4 min-w-[200px]">Product</TableHead>
              <TableHead className="w-24 text-right">Qty</TableHead>
              <TableHead className="w-20">Unit</TableHead>
              <TableHead className="w-28 text-right">Rate (₹)</TableHead>
              <TableHead className="w-20 text-right">Disc%</TableHead>
              {isGst && <TableHead className="w-20 text-right">GST%</TableHead>}
              <TableHead className="w-28 text-right">Amount</TableHead>
              <TableHead className="w-12 pr-4"></TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {lines.map((l, i) => (
              <TableRow key={i} data-testid={testIdPrefix ? `${testIdPrefix}-${i}` : undefined}>
                <TableCell className="pl-4">
                  <ProductCombobox
                    products={products}
                    value={l.productId}
                    onChange={(v) => onPickProduct(i, v)}
                    testId={testIdPrefix ? `select-product-${i}` : undefined}
                    invalid={!l.productId && (Number(l.qty) > 0 || Number(l.rate) > 0)}
                  />
                </TableCell>
                <TableCell className="text-right">
                  <Input type="number" min="0" step="1"
                    value={l.qty} onChange={(e) => onUpdateLine(i, { qty: e.target.value })}
                    className="w-20 text-right ml-auto" data-testid={testIdPrefix ? `input-qty-${i}` : undefined} />
                </TableCell>
                <TableCell>
                  <Input value={l.unit} onChange={(e) => onUpdateLine(i, { unit: e.target.value })} className="w-16" />
                </TableCell>
                <TableCell className="text-right">
                  <Input type="number" min="0" step="0.01"
                    value={l.rate} onChange={(e) => onUpdateLine(i, { rate: e.target.value })}
                    className="w-24 text-right ml-auto" data-testid={testIdPrefix ? `input-rate-${i}` : undefined} />
                </TableCell>
                <TableCell className="text-right">
                  <Input type="number" min="0" max="100" step="0.1"
                    value={l.discountPct} onChange={(e) => onUpdateLine(i, { discountPct: e.target.value })}
                    className="w-16 text-right ml-auto" />
                </TableCell>
                {isGst && (
                  <TableCell className="text-right">
                    <Input type="number" min="0" max="100" step="0.5"
                      value={l.taxPct} onChange={(e) => onUpdateLine(i, { taxPct: e.target.value })}
                      className="w-16 text-right ml-auto" />
                  </TableCell>
                )}
                <TableCell className="text-right pr-4">
                  <Input
                    type="number" min="0" step="0.01"
                    value={amountDrafts[i] ?? lineAmount(l, isGst).toFixed(2)}
                    onChange={(e) => handleAmountChange(i, e.target.value)}
                    onBlur={() => clearAmountDraft(i)}
                    className="w-28 text-right ml-auto tabular-nums font-semibold"
                    data-testid={testIdPrefix ? `input-amount-${i}` : undefined}
                  />
                </TableCell>
                <TableCell className="pr-4">
                  <Button size="icon" variant="ghost" onClick={() => onRemoveLine(i)}
                    data-testid={testIdPrefix ? `button-remove-line-${i}` : undefined}>
                    <Trash2 className="w-4 h-4 text-destructive" />
                  </Button>
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>

      {/* Mobile: stacked cards, no horizontal scroll */}
      <div className="sm:hidden divide-y">
        {lines.map((l, i) => (
          <div key={i} className="p-4 space-y-3" data-testid={testIdPrefix ? `${testIdPrefix}-mobile-${i}` : undefined}>
            <div className="flex items-start justify-between gap-2">
              <div className="flex-1 min-w-0">
                <ProductCombobox
                  products={products}
                  value={l.productId}
                  onChange={(v) => onPickProduct(i, v)}
                  invalid={!l.productId && (Number(l.qty) > 0 || Number(l.rate) > 0)}
                />
              </div>
              <Button size="icon" variant="ghost" className="shrink-0" onClick={() => onRemoveLine(i)}>
                <Trash2 className="w-4 h-4 text-destructive" />
              </Button>
            </div>
            <div className="grid grid-cols-2 gap-2">
              <div className="space-y-1">
                <Label className="text-xs text-muted-foreground">Qty</Label>
                <Input type="number" min="0" step="1" value={l.qty} onChange={(e) => onUpdateLine(i, { qty: e.target.value })} />
              </div>
              <div className="space-y-1">
                <Label className="text-xs text-muted-foreground">Unit</Label>
                <Input value={l.unit} onChange={(e) => onUpdateLine(i, { unit: e.target.value })} />
              </div>
            </div>
            <div className="grid grid-cols-2 gap-2">
              <div className="space-y-1">
                <Label className="text-xs text-muted-foreground">Rate (₹)</Label>
                <Input type="number" min="0" step="0.01" value={l.rate} onChange={(e) => onUpdateLine(i, { rate: e.target.value })} />
              </div>
              <div className="space-y-1">
                <Label className="text-xs text-muted-foreground">Discount %</Label>
                <Input type="number" min="0" max="100" step="0.1" value={l.discountPct} onChange={(e) => onUpdateLine(i, { discountPct: e.target.value })} />
              </div>
            </div>
            {isGst && (
              <div className="space-y-1 w-1/2 pr-1">
                <Label className="text-xs text-muted-foreground">GST %</Label>
                <Input type="number" min="0" max="100" step="0.5" value={l.taxPct} onChange={(e) => onUpdateLine(i, { taxPct: e.target.value })} />
              </div>
            )}
            <div className="flex items-center justify-between gap-2 pt-2 border-t">
              <Label className="text-sm text-muted-foreground shrink-0">Amount (₹)</Label>
              <Input
                type="number" min="0" step="0.01"
                value={amountDrafts[i] ?? lineAmount(l, isGst).toFixed(2)}
                onChange={(e) => handleAmountChange(i, e.target.value)}
                onBlur={() => clearAmountDraft(i)}
                className="w-32 text-right font-bold tabular-nums"
              />
            </div>
          </div>
        ))}
      </div>
    </>
  );
}

// sessionStorage key the Smart Order page writes to before navigating here
// with "Create Purchase" — see artifacts/frontend/src/pages/smart-order.tsx.
const SMART_ORDER_PREFILL_KEY = "smart_order_prefill";

export default function Purchases() {
  // Store users only enter new bills — no Purchase History at all, so they
  // go straight to the entry form. Everyone else first sees the cards; a card
  // opens its own screen (?s=new / ?s=history / ?s=return) and Back returns
  // to the cards. Purchase Return is for admins and accountants (as its API).
  const { hasRole } = useAuth();
  const showHistory = !hasRole(["store"]);
  const canReturn = hasRole(["admin", "accountant"]);
  const [, navigate] = useLocation();
  const section = new URLSearchParams(useSearch()).get("s");
  const [smartOrderPrefill, setSmartOrderPrefill] = useState<{ productId: number; qty: number } | null>(() => {
    try {
      const raw = sessionStorage.getItem(SMART_ORDER_PREFILL_KEY);
      return raw ? JSON.parse(raw) : null;
    } catch {
      return null;
    }
  });

  const consumePrefill = () => {
    setSmartOrderPrefill(null);
    try {
      sessionStorage.removeItem(SMART_ORDER_PREFILL_KEY);
    } catch {
      /* ignore storage failures */
    }
  };

  const view: "cards" | "new" | "history" | "return" = !showHistory || smartOrderPrefill || section === "new"
    ? "new"
    : section === "history" ? "history" : section === "return" && canReturn ? "return" : "cards";
  // Smart Order sends the user here with a prefilled item: pin the entry
  // screen in the URL so it stays open after the prefill is used up.
  useEffect(() => {
    if (smartOrderPrefill && section !== "new") navigate("/purchases?s=new", { replace: true });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const fromCards = useRef(false);
  const openView = (key: "new" | "history" | "return") => {
    fromCards.current = true;
    navigate(`/purchases?s=${key}`);
    window.scrollTo({ top: 0 });
  };
  const backToCards = () => {
    if (fromCards.current) { fromCards.current = false; window.history.back(); }
    else navigate("/purchases", { replace: true });
  };

  const cards = [
    { key: "new" as const, icon: Plus, title: "New Purchase", description: "Enter a supplier's bill — items, GST and payment" },
    { key: "history" as const, icon: History, title: "Purchase History", description: "All purchase bills with dues — view, edit, print, export" },
    ...(canReturn
      ? [{ key: "return" as const, icon: Undo2, title: "Purchase Return", description: "Send goods back to a supplier against their bill — stock goes out, their dues come down (Debit Note)" }]
      : []),
  ];
  const current = cards.find((c) => c.key === view);

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-3xl font-bold tracking-tight">Purchases</h1>
      </div>

      {view === "cards" && (
        <div className="grid gap-3 sm:grid-cols-2 max-w-3xl">
          {cards.map((c) => (
            <button
              key={c.key}
              type="button"
              onClick={() => openView(c.key)}
              className="relative text-left rounded-lg border bg-card hover:bg-accent hover:border-primary/50 transition-colors p-4 flex items-center gap-3"
              data-testid={`card-purchase-${c.key}`}
            >
              <span className="rounded-md bg-primary/10 text-primary p-2.5 shrink-0"><c.icon className="w-5 h-5" /></span>
              <span className="min-w-0 flex-1">
                <span className="block font-semibold leading-tight">{c.title}</span>
              </span>
              <ChevronRight className="w-4 h-4 text-muted-foreground shrink-0" />
              <InfoTip text={c.description} />
            </button>
          ))}
        </div>
      )}

      {view !== "cards" && showHistory && current && (
        <div className="flex items-center gap-2 print:hidden">
          <Button variant="outline" size="sm" onClick={backToCards} data-testid="button-purchases-back">
            <ArrowLeft className="w-4 h-4 mr-1" />Purchases
          </Button>
          <h2 className="text-lg sm:text-xl font-semibold flex items-center gap-2 min-w-0">
            <current.icon className="w-5 h-5 text-primary shrink-0" /><span className="leading-tight">{current.title}</span>
          </h2>
        </div>
      )}

      {view === "new" && (
        <NewPurchaseTab
          prefill={smartOrderPrefill}
          onConsumePrefill={consumePrefill}
        />
      )}

      {view === "history" && <HistoryTab />}

      {view === "return" && <PurchaseReturnSection isAdmin={hasRole(["admin"])} />}
    </div>
  );
}

// ---------------------------- NEW PURCHASE ----------------------------

type Line = {
  productId: number | null;
  productName: string;
  unit: string;
  qty: string;
  rate: string;
  discountPct: string;
  taxPct: string;
};

function emptyLine(): Line {
  return {
    productId: null,
    productName: "",
    unit: "pcs",
    qty: "1",
    rate: "0",
    discountPct: "0",
    taxPct: "18",
  };
}

function NewPurchaseTab({
  prefill, onConsumePrefill,
}: {
  prefill?: { productId: number; qty: number } | null;
  onConsumePrefill?: () => void;
} = {}) {
  const { data: vendors } = useListEntities({ type: "vendor" });
  // Services have no stock, so they are never bought in on a purchase bill.
  const { data: listedProducts } = useListProducts({});
  const products = useMemo(() => listedProducts?.filter((p) => p.itemType !== "service"), [listedProducts]);
  const create = useCreatePurchase();
  const queryClient = useQueryClient();
  const { toast } = useToast();

  const [vendorId, setVendorId] = useState<string>("");
  const [vendorDialogOpen, setVendorDialogOpen] = useState(false);
  const [vendorBillNo, setVendorBillNo] = useState("");
  const [billType, setBillType] = useState<"gst" | "non_gst">("gst");
  const [placeOfSupply, setPlaceOfSupply] = useState("Maharashtra");
  const [billDate, setBillDate] = useState<string>(() => new Date().toISOString().slice(0, 10));
  const [notes, setNotes] = useState("");
  const [freight, setFreight] = useState("0");
  const [lines, setLines] = useState<Line[]>([emptyLine()]);
  const [submitting, setSubmitting] = useState(false);
  const [savedPurchaseId, setSavedPurchaseId] = useState<number | null>(null);
  const [showRecalcPrompt, setShowRecalcPrompt] = useState(false);
  const [salePriceChanges, setSalePriceChanges] = useState<PurchasePriceChange[]>([]);
  const [showSalePricePrompt, setShowSalePricePrompt] = useState(false);

  // Only checked for BOM cost cascades once the sale-price prompt (if any)
  // has been dismissed, so the two prompts never stack on top of each other.
  const checkRecalcPrompt = async () => {
    try {
      const changes = await getRecalculatePricePreview();
      if (changes.length > 0) setShowRecalcPrompt(true);
    } catch {
      // Non-critical — worst case the admin runs Recalculate Prices from
      // the BOM page later, same as before this existed.
    }
  };

  const productMap = useMemo(() => {
    const m = new Map<number, any>();
    (products ?? []).forEach((p: any) => m.set(p.id, p));
    return m;
  }, [products]);

  // Smart Order handoff — drop the suggested product+qty into the form. If
  // the only line so far is the untouched default, replace it; otherwise
  // append, so an in-progress purchase isn't clobbered.
  useEffect(() => {
    if (!prefill || !products) return;
    const p = productMap.get(prefill.productId);
    if (!p) return;
    const newLine: Line = {
      productId: p.id,
      productName: p.name,
      unit: p.unit ?? "pcs",
      qty: String(prefill.qty),
      rate: String(p.purchasePrice ?? p.retailPrice ?? p.wholesalePrice ?? 0),
      discountPct: "0",
      taxPct: String(p.taxRate ?? p.taxPct ?? p.gstPct ?? 18),
    };
    setLines((prev) => {
      const isBlankDefault = prev.length === 1 && prev[0].productId == null;
      return isBlankDefault ? [newLine] : [...prev, newLine];
    });
    onConsumePrefill?.();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [prefill, products]);

  const isInterstate = placeOfSupply !== "Maharashtra";
  const isGst = billType === "gst";

  const totals = useMemo(() => {
    let subtotal = 0, totalTax = 0, totalDiscount = 0;
    lines.forEach((l) => {
      const qty = Number(l.qty) || 0;
      const rate = Number(l.rate) || 0;
      const discPct = Number(l.discountPct) || 0;
      const taxPct = isGst ? Number(l.taxPct) || 0 : 0;
      const base = qty * rate;
      const disc = base * discPct / 100;
      const taxable = base - disc;
      const tax = taxable * taxPct / 100;
      subtotal += taxable;
      totalDiscount += disc;
      totalTax += tax;
    });
    const fr = Number(freight) || 0;
    const grand = subtotal + totalTax + fr;
    const roundOff = Math.round(grand) - grand;
    return { subtotal, totalTax, totalDiscount, freight: fr, grand, roundOff, finalTotal: Math.round(grand) };
  }, [lines, freight, isGst]);

  const updateLine = (i: number, patch: Partial<Line>) => {
    setLines((prev) => prev.map((l, idx) => (idx === i ? { ...l, ...patch } : l)));
  };

  const onPickProduct = (i: number, pid: string) => {
    const p = productMap.get(Number(pid));
    if (!p) return;
    updateLine(i, {
      productId: p.id,
      productName: p.name,
      unit: p.unit ?? "pcs",
      rate: String(p.purchasePrice ?? p.retailPrice ?? p.wholesalePrice ?? 0),
      taxPct: String(p.taxRate ?? p.taxPct ?? p.gstPct ?? 18),
    });
  };

  const removeLine = (i: number) => {
    setLines((prev) => prev.length === 1 ? [emptyLine()] : prev.filter((_, idx) => idx !== i));
  };

  const valid = lines.every((l) => l.productId != null && Number(l.qty) > 0 && Number(l.rate) >= 0);

  const onSubmit = async () => {
    if (!valid) {
      toast({ title: "Incomplete line items", description: "Pick a product and enter quantity for each line.", variant: "destructive" });
      return;
    }
    setSubmitting(true);
    try {
      const vendor = vendorId ? (vendors ?? []).find((v: any) => String(v.id) === vendorId) : null;
      const newPurchase: any = await create.mutateAsync({
        data: {
          billType,
          billDate: new Date(billDate).toISOString(),
          vendorBillNo: vendorBillNo || undefined,
          vendorId: vendor ? vendor.id : undefined,
          vendorName: vendor?.name,
          vendorGstin: vendor?.gstin ?? undefined,
          placeOfSupply,
          notes: notes || undefined,
          freight: Number(freight) || 0,
          roundOff: totals.roundOff,
          items: lines.map((l) => ({
            productId: l.productId!,
            qty: Number(l.qty),
            unit: l.unit,
            rate: Number(l.rate),
            discountPct: Number(l.discountPct) || 0,
            taxPct: isGst ? (Number(l.taxPct) || 0) : 0,
          })),
        },
      });
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: getListPurchasesQueryKey() }),
        queryClient.invalidateQueries({ queryKey: getListProductsQueryKey() }),
        queryClient.invalidateQueries({ queryKey: getListEntitiesQueryKey() }),
      ]);
      setSavedPurchaseId(newPurchase.id);
      toast({ title: "Purchase saved", description: `Bill recorded. Stock updated, vendor payable booked.` });
      setLines([emptyLine()]);
      setVendorBillNo("");
      setNotes("");
      setFreight("0");
      // If any item's rate differs from its previously-stored purchase
      // price, offer to update that item's own sale price right away.
      // Otherwise fall through to the BOM cost-cascade check (a raw
      // material can feed a recipe without ever being resold directly).
      // Not-for-sale items (raw materials, packing) have no sale price to set
      // — their new cost goes straight to the BOM recalculation below.
      const saleable = (newPurchase.priceChanges ?? []).filter((c: PurchasePriceChange) => !productMap.get(c.productId)?.notForSale);
      if (saleable.length > 0) {
        setSalePriceChanges(saleable);
        setShowSalePricePrompt(true);
      } else {
        await checkRecalcPrompt();
      }
    } catch (err: any) {
      let desc = err?.message ?? "Server error";
      try {
        const body = err?.response ? await err.response.json() : null;
        if (body?.error) desc = String(body.error).slice(0, 300);
      } catch {}
      toast({ title: "Purchase failed", description: desc, variant: "destructive" });
    } finally {
      setSubmitting(false);
    }
  };

  // Desktop keyboard shortcuts: Ctrl/Cmd+S saves the bill, Alt+N adds a line.
  const saveShortcutRef = useRef<() => void>(() => {});
  saveShortcutRef.current = () => { if (!submitting) onSubmit(); };
  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if (!window.matchMedia("(min-width: 768px)").matches) return;
      if ((e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === "s") {
        e.preventDefault();
        saveShortcutRef.current();
      } else if (e.altKey && !e.ctrlKey && !e.metaKey && e.code === "KeyN") {
        e.preventDefault();
        setLines((p) => [...p, emptyLine()]);
      }
    };
    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  }, []);

  return (
    <div className="space-y-4 max-w-5xl">
      {/* ── Bill Details ── */}
      <Card info={"Supplier, bill number and date of the purchase bill."}>
        <CardHeader className="pb-3">
          <CardTitle className="text-base">Bill Details</CardTitle>
        </CardHeader>
        <CardContent>
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
            <div className="space-y-1.5 sm:col-span-2">
              <Label>Vendor</Label>
              <div className="flex gap-2">
                <VendorCombobox vendors={vendors ?? []} value={vendorId} onChange={setVendorId} />
                <Button type="button" variant="outline" size="icon" onClick={() => setVendorDialogOpen(true)}
                  data-testid="button-add-vendor" title="Add new vendor">
                  <Plus className="w-4 h-4" />
                </Button>
              </div>
            </div>

            <div className="space-y-1.5">
              <Label>Vendor Bill #</Label>
              <Input placeholder="e.g. SUP/2026/119" value={vendorBillNo}
                onChange={(e) => setVendorBillNo(e.target.value)} data-testid="input-vendor-bill-no" />
            </div>

            <div className="space-y-1.5">
              <Label>Bill Date</Label>
              <Input type="date" value={billDate} onChange={(e) => setBillDate(e.target.value)} data-testid="input-bill-date" />
            </div>

            <div className="space-y-1.5">
              <Label>Bill Type</Label>
              <Select value={billType} onValueChange={(v) => setBillType(v as any)}>
                <SelectTrigger data-testid="select-bill-type"><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="gst">GST</SelectItem>
                  <SelectItem value="non_gst">Non-GST</SelectItem>
                </SelectContent>
              </Select>
            </div>

            <div className="space-y-1.5">
              <Label>Place of Supply</Label>
              <Input value={placeOfSupply} onChange={(e) => setPlaceOfSupply(e.target.value)} />
            </div>
          </div>
          {isInterstate && (
            <p className="text-xs text-amber-600 mt-2">⚠ Non-Maharashtra — IGST will apply instead of CGST + SGST.</p>
          )}
        </CardContent>
      </Card>

      {/* ── Line Items ── */}
      <Card info={"Items bought — qty, rate and GST; stock goes up when you save."}>
        <CardHeader className="pb-3">
          <div className="flex items-center justify-between">
            <CardTitle className="text-base">Line Items</CardTitle>
            <Button size="sm" variant="outline" onClick={() => setLines((p) => [...p, emptyLine()])} data-testid="button-add-line">
              <Plus className="w-4 h-4 mr-1" /> Add Line
            </Button>
          </div>
        </CardHeader>
        <CardContent className="p-0">
          <LineItemsEditor
            lines={lines}
            isGst={isGst}
            products={products ?? []}
            onPickProduct={onPickProduct}
            onUpdateLine={updateLine}
            onRemoveLine={removeLine}
            testIdPrefix="line"
          />
        </CardContent>
      </Card>

      {/* ── Freight, Notes, Summary, Save ── */}
      <Card>
        <CardContent className="pt-5 space-y-4">
          <div className="grid gap-4 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label>Freight / Other Charges (₹)</Label>
              <Input type="number" min="0" step="0.01" value={freight} onChange={(e) => setFreight(e.target.value)} />
            </div>
            <div className="space-y-1.5">
              <Label>Notes</Label>
              <Textarea rows={2} value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="Optional remarks…" />
            </div>
          </div>

          {/* Summary row */}
          <div className="rounded-lg bg-muted/50 border px-4 py-3 flex flex-wrap gap-x-6 gap-y-2 items-center text-sm">
            <div className="flex gap-1.5">
              <span className="text-muted-foreground">Subtotal:</span>
              <span className="tabular-nums font-medium">₹{totals.subtotal.toFixed(2)}</span>
            </div>
            {totals.totalDiscount > 0 && (
              <div className="flex gap-1.5">
                <span className="text-muted-foreground">Discount:</span>
                <span className="tabular-nums text-destructive">−₹{totals.totalDiscount.toFixed(2)}</span>
              </div>
            )}
            {isGst && totals.totalTax > 0 && (
              isInterstate
                ? <div className="flex gap-1.5"><span className="text-muted-foreground">IGST:</span><span className="tabular-nums">₹{totals.totalTax.toFixed(2)}</span></div>
                : <>
                    <div className="flex gap-1.5"><span className="text-muted-foreground">CGST:</span><span className="tabular-nums">₹{(totals.totalTax/2).toFixed(2)}</span></div>
                    <div className="flex gap-1.5"><span className="text-muted-foreground">SGST:</span><span className="tabular-nums">₹{(totals.totalTax/2).toFixed(2)}</span></div>
                  </>
            )}
            {totals.freight > 0 && (
              <div className="flex gap-1.5">
                <span className="text-muted-foreground">Freight:</span>
                <span className="tabular-nums">₹{totals.freight.toFixed(2)}</span>
              </div>
            )}
            {Math.abs(totals.roundOff) > 0.001 && (
              <div className="flex gap-1.5">
                <span className="text-muted-foreground">Round Off:</span>
                <span className="tabular-nums">{totals.roundOff > 0 ? "+" : ""}₹{totals.roundOff.toFixed(2)}</span>
              </div>
            )}
            <div className="w-full sm:w-auto sm:ml-auto flex flex-col sm:flex-row items-stretch sm:items-center gap-2 sm:gap-4">
              <div className="text-center sm:text-left">
                <span className="text-muted-foreground mr-1.5">Grand Total:</span>
                <span className="text-xl font-bold tabular-nums" data-testid="text-grand-total">₹{totals.finalTotal.toFixed(2)}</span>
              </div>
              <Button
                disabled={submitting}
                onClick={onSubmit}
                data-testid="button-save-purchase"
                size="lg"
                className="w-full sm:w-auto"
              >
                {submitting
                  ? <><Loader2 className="w-4 h-4 mr-2 animate-spin" /> Saving…</>
                  : <><Save className="w-4 h-4 mr-2" /> Save Purchase</>}
              </Button>
            </div>
          </div>
        </CardContent>
      </Card>

      <AddVendorDialog
        open={vendorDialogOpen}
        onOpenChange={setVendorDialogOpen}
        onCreated={(v) => setVendorId(String(v.id))}
      />

      <RecalculatePricesDialog open={showRecalcPrompt} onOpenChange={setShowRecalcPrompt} />


      <UpdateSalePriceDialog
        open={showSalePricePrompt}
        onOpenChange={(v) => {
          setShowSalePricePrompt(v);
          if (!v) checkRecalcPrompt();
        }}
        changes={salePriceChanges}
      />

      {savedPurchaseId && (
        <Card info={"Attach a copy of the supplier's bill to this purchase."}>
          <CardHeader className="pb-3">
            <CardTitle className="text-base flex items-center gap-2">
              <Paperclip className="w-4 h-4" />
              Attachments — Bill #{savedPurchaseId}
            </CardTitle>
          </CardHeader>
          <CardContent>
            <AttachmentsSection purchaseId={savedPurchaseId} />
          </CardContent>
        </Card>
      )}
    </div>
  );
}

function AddVendorDialog({
  open,
  onOpenChange,
  onCreated,
}: {
  open: boolean;
  onOpenChange: (v: boolean) => void;
  onCreated: (vendor: any) => void;
}) {
  const createEntity = useCreateEntity();
  const queryClient = useQueryClient();
  const { toast } = useToast();
  const [name, setName] = useState("");
  const [mobile, setMobile] = useState("");
  const [gstin, setGstin] = useState("");
  const [city, setCity] = useState("");
  const [state, setState] = useState("Maharashtra");
  const [address, setAddress] = useState("");

  const reset = () => {
    setName(""); setMobile(""); setGstin(""); setCity(""); setState("Maharashtra"); setAddress("");
  };

  const onSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim() || !mobile.trim()) {
      toast({ title: "Name and mobile are required", variant: "destructive" });
      return;
    }
    if (!/^\d{10}$/.test(mobile.trim())) {
      toast({ title: "Invalid mobile number", description: "Mobile must be exactly 10 digits", variant: "destructive" });
      return;
    }
    try {
      const created = await createEntity.mutateAsync({
        data: {
          type: "vendor",
          name: name.trim(),
          mobile: mobile.trim(),
          gstin: gstin.trim() || undefined,
          city: city.trim() || undefined,
          state: state.trim() || undefined,
          address: address.trim() || undefined,
        },
      });
      await queryClient.invalidateQueries({ queryKey: getListEntitiesQueryKey() });
      onCreated(created);
      toast({ title: "Vendor added", description: `${created.name} is now available.` });
      reset();
      onOpenChange(false);
    } catch (err: any) {
      let desc = err?.message ?? "Server error";
      try {
        const body = err?.response ? await err.response.json() : null;
        if (body?.error) desc = String(body.error).slice(0, 300);
      } catch {}
      toast({ title: "Could not add vendor", description: desc, variant: "destructive" });
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Add New Vendor</DialogTitle>
          <DialogDescription>
            Quick-add a supplier to use on this purchase bill.
          </DialogDescription>
        </DialogHeader>
        <form onSubmit={onSubmit} className="space-y-4">
          <div className="grid gap-4 sm:grid-cols-2">
            <div className="space-y-2 sm:col-span-2">
              <Label>Name <span className="text-destructive">*</span></Label>
              <Input
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="Acme Plastics Pvt Ltd"
                data-testid="input-new-vendor-name"
                autoFocus
              />
            </div>
            <div className="space-y-2">
              <Label>Mobile <span className="text-destructive">*</span></Label>
              <Input
                value={mobile}
                onChange={(e) => setMobile(e.target.value.replace(/\D/g, "").slice(0, 10))}
                placeholder="9999900001"
                inputMode="numeric"
                maxLength={10}
                data-testid="input-new-vendor-mobile"
              />
            </div>
            <div className="space-y-2">
              <Label>GSTIN</Label>
              <div className="flex gap-1">
                <Input
                  value={gstin}
                  onChange={(e) => setGstin(e.target.value.toUpperCase())}
                  placeholder="27AAACA1234A1Z5"
                  data-testid="input-new-vendor-gstin"
                />
                <GstinFetchButton
                  auto
                  gstin={gstin}
                  onFetched={(d) => {
                    if (d.state) setState(d.state);
                    if (!d.found) return;
                    if (gstinPartyName(d)) setName(gstinPartyName(d));
                    if (d.city) setCity(d.city);
                    if (d.address) setAddress(d.address);
                  }}
                />
              </div>
            </div>
            <div className="space-y-2">
              <Label>City</Label>
              <Input value={city} onChange={(e) => setCity(e.target.value)} />
            </div>
            <div className="space-y-2">
              <Label>State</Label>
              <Input value={state} onChange={(e) => setState(e.target.value)} />
            </div>
            <div className="space-y-2 sm:col-span-2">
              <Label>Address</Label>
              <Textarea rows={2} value={address} onChange={(e) => setAddress(e.target.value)} />
            </div>
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)} disabled={createEntity.isPending}>
              Cancel
            </Button>
            <Button type="submit" disabled={createEntity.isPending} data-testid="button-submit-new-vendor">
              {createEntity.isPending
                ? <><Loader2 className="w-4 h-4 mr-2 animate-spin" /> Saving…</>
                : <><UserPlus className="w-4 h-4 mr-2" /> Add Vendor</>}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function SumRow({ label, value, muted }: { label: string; value: number; muted?: boolean }) {
  return (
    <div className={`flex justify-between text-sm ${muted ? "text-muted-foreground" : ""}`}>
      <span>{label}</span>
      <span className="tabular-nums">₹{value.toFixed(2)}</span>
    </div>
  );
}

// ------------------------------ ATTACHMENTS SECTION ------------------------------

interface Attachment {
  id: number;
  fileName: string;
  originalName: string;
  mimeType: string;
  fileSize: number;
  createdAt: string;
  available: boolean;
}

function AttachmentsSection({ purchaseId }: { purchaseId: number }) {
  const [attachments, setAttachments] = useState<Attachment[]>([]);
  const [loading, setLoading] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [deletingId, setDeletingId] = useState<number | null>(null);
  // Previewed in-app instead of navigating to the file URL — on a phone with
  // this app added to the home screen, target="_blank"/full navigation to a
  // PDF/image hands off to the OS's native viewer, and its back button has no
  // app history to return to, so it looks like the whole app was closed.
  const [previewAttachment, setPreviewAttachment] = useState<Attachment | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const { toast } = useToast();

  const loadAttachments = async () => {
    setLoading(true);
    try {
      const res = await fetch(`/api/purchases/${purchaseId}/attachments`);
      if (res.ok) setAttachments(await res.json());
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => { loadAttachments(); }, [purchaseId]);

  const handleUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    if (!e.target.files?.length) return;
    setUploading(true);
    const form = new FormData();
    Array.from(e.target.files).forEach((f) => form.append("files", f));
    try {
      const res = await fetch(`/api/purchases/${purchaseId}/attachments`, { method: "POST", body: form });
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        toast({ title: "Upload failed", description: body.error ?? "Unknown error", variant: "destructive" });
      } else {
        await loadAttachments();
        toast({ title: "Files uploaded", description: "Attachments saved successfully." });
      }
    } catch {
      toast({ title: "Upload failed", description: "Network error", variant: "destructive" });
    } finally {
      setUploading(false);
      if (fileRef.current) fileRef.current.value = "";
    }
  };

  const handleDelete = async (id: number) => {
    setDeletingId(id);
    try {
      const res = await fetch(`/api/purchases/attachments/${id}`, { method: "DELETE" });
      if (res.ok) {
        setAttachments((prev) => prev.filter((a) => a.id !== id));
        toast({ title: "Attachment deleted" });
      } else {
        toast({ title: "Delete failed", variant: "destructive" });
      }
    } finally {
      setDeletingId(null);
    }
  };

  const formatSize = (bytes: number) => {
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  };

  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between">
        <span className="text-sm text-muted-foreground">
          {loading ? "Loading…" : `${attachments.length} file(s) attached`}
        </span>
        <Button size="sm" variant="outline" onClick={() => fileRef.current?.click()} disabled={uploading}>
          {uploading ? <Loader2 className="w-4 h-4 mr-1 animate-spin" /> : <Paperclip className="w-4 h-4 mr-1" />}
          {uploading ? "Uploading…" : "Attach File"}
        </Button>
        <input
          ref={fileRef}
          type="file"
          multiple
          accept=".jpg,.jpeg,.png,.pdf"
          className="hidden"
          onChange={handleUpload}
        />
      </div>
      {attachments.length === 0 && !loading && (
        <p className="text-xs text-muted-foreground text-center py-4 border border-dashed rounded">
          No attachments. Click "Attach File" to upload JPG, PNG, or PDF files.
        </p>
      )}
      <div className="space-y-2">
        {attachments.map((a) => (
          <div key={a.id} className={`flex items-center gap-2 p-2 border rounded-md ${a.available ? "bg-muted/30" : "bg-destructive/5 border-dashed"}`}>
            {a.mimeType.startsWith("image/") ? (
              <FileImage className={`w-5 h-5 shrink-0 ${a.available ? "text-blue-500" : "text-muted-foreground"}`} />
            ) : (
              <FileIcon className={`w-5 h-5 shrink-0 ${a.available ? "text-red-500" : "text-muted-foreground"}`} />
            )}
            <div className="flex-1 min-w-0">
              <span className="text-sm truncate block" title={a.originalName}>{a.originalName}</span>
              {!a.available && (
                <span className="text-xs text-destructive">Unavailable — delete and re-upload</span>
              )}
            </div>
            <span className="text-xs text-muted-foreground shrink-0">{formatSize(a.fileSize)}</span>
            <Button
              size="icon"
              variant="ghost"
              className="h-7 w-7"
              onClick={() => setPreviewAttachment(a)}
              title={a.available ? "View" : "Unavailable"}
              disabled={!a.available}
            >
              <Eye className="w-3.5 h-3.5" />
            </Button>
            {a.available ? (
              <a href={`/api/purchases/attachments/${a.id}/file`} download={a.originalName} title="Download">
                <Button size="icon" variant="ghost" className="h-7 w-7">
                  <Download className="w-3.5 h-3.5" />
                </Button>
              </a>
            ) : (
              <Button size="icon" variant="ghost" className="h-7 w-7" disabled title="Unavailable">
                <Download className="w-3.5 h-3.5" />
              </Button>
            )}
            <Button
              size="icon"
              variant="ghost"
              className="h-7 w-7"
              disabled={deletingId === a.id}
              onClick={() => handleDelete(a.id)}
              title="Delete attachment"
            >
              {deletingId === a.id ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <X className="w-3.5 h-3.5 text-destructive" />}
            </Button>
          </div>
        ))}
      </div>

      <Dialog open={!!previewAttachment} onOpenChange={(open) => { if (!open) setPreviewAttachment(null); }}>
        <DialogContent className="max-w-3xl max-h-[90vh] flex flex-col">
          <DialogHeader>
            <DialogTitle className="truncate">{previewAttachment?.originalName}</DialogTitle>
          </DialogHeader>
          {previewAttachment && (
            previewAttachment.mimeType.startsWith("image/") ? (
              <img
                src={`/api/purchases/attachments/${previewAttachment.id}/file`}
                alt={previewAttachment.originalName}
                className="max-h-[75vh] w-full object-contain rounded"
              />
            ) : previewAttachment.mimeType === "application/pdf" ? (
              <iframe
                src={`/api/purchases/attachments/${previewAttachment.id}/file`}
                title={previewAttachment.originalName}
                className="w-full h-[75vh] rounded border"
              />
            ) : (
              <p className="text-sm text-muted-foreground py-8 text-center">
                Preview isn't available for this file type — use Download instead.
              </p>
            )
          )}
        </DialogContent>
      </Dialog>
    </div>
  );
}

function AttachmentsDialog({
  purchaseId,
  billNo,
  open,
  onOpenChange,
}: {
  purchaseId: number;
  billNo: string;
  open: boolean;
  onOpenChange: (v: boolean) => void;
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Paperclip className="w-4 h-4" />
            Attachments — {billNo}
          </DialogTitle>
          <DialogDescription>Upload or view JPG, PNG, or PDF files for this purchase.</DialogDescription>
        </DialogHeader>
        <AttachmentsSection purchaseId={purchaseId} />
      </DialogContent>
    </Dialog>
  );
}

// ------------------------------ PURCHASE REPORT ------------------------------

interface ReportRow {
  purchaseId: number;
  billDate: string;
  vendorName: string;
  billNo: string;
  vendorBillNo: string;
  productName: string;
  qty: string;
  unit: string;
  rate: string;
  taxPct: string;
  discountPct: string;
  amount: string;
  grandTotal: string;
  billType: string;
}

// Type-to-search dropdown for report filters — a plain <Select> forces
// scrolling through the whole vendor/product list to find one by name.
function FilterCombobox({
  items, value, onChange, placeholder, allLabel, className,
}: {
  items: { id: number; name: string }[];
  value: string;
  onChange: (v: string) => void;
  placeholder: string;
  allLabel: string;
  className?: string;
}) {
  const [open, setOpen] = useState(false);
  const selected = items.find((i) => String(i.id) === value);
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button
          variant="outline"
          role="combobox"
          aria-expanded={open}
          className={cn("h-8 text-sm w-full justify-between font-normal", className)}
        >
          <span className="truncate">{selected ? selected.name : allLabel}</span>
          <ChevronsUpDown className="ml-2 h-4 w-4 shrink-0 opacity-50" />
        </Button>
      </PopoverTrigger>
      <PopoverContent className="w-[240px] max-w-[calc(100vw-2rem)] p-0" align="start">
        <Command>
          <CommandInput placeholder={placeholder} />
          <CommandList className="max-h-60">
            <CommandEmpty>No match found.</CommandEmpty>
            <CommandGroup>
              <CommandItem value={allLabel} onSelect={() => { onChange(""); setOpen(false); }}>
                <Check className={cn("mr-2 h-4 w-4", value === "" ? "opacity-100" : "opacity-0")} />
                {allLabel}
              </CommandItem>
              {items.map((it) => (
                <CommandItem
                  key={it.id}
                  value={it.name}
                  onSelect={() => { onChange(String(it.id)); setOpen(false); }}
                >
                  <Check className={cn("mr-2 h-4 w-4", value === String(it.id) ? "opacity-100" : "opacity-0")} />
                  {it.name}
                </CommandItem>
              ))}
            </CommandGroup>
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  );
}

function PurchaseReportDialog({
  open,
  onOpenChange,
  products,
}: {
  open: boolean;
  onOpenChange: (v: boolean) => void;
  products: any[];
}) {
  const [fromDate, setFromDate] = useState("");
  const [toDate, setToDate] = useState("");
  const [productId, setProductId] = useState<string>("");
  const [billType, setBillType] = useState<string>("");
  const [vendorId, setVendorId] = useState<string>("");
  const [allRows, setRows] = useState<ReportRow[]>([]);
  const [reportSearch, setReportSearch] = useState("");
  const [loading, setLoading] = useState(false);
  const [fetched, setFetched] = useState(false);
  const { toast } = useToast();
  const { data: vendors } = useListEntities({ type: "vendor" });
  // The search box narrows the loaded rows; table, total, print, PDF and
  // Excel all follow what is shown.
  const rows = useMemo(() => {
    const q = reportSearch.trim().toLowerCase();
    if (!q) return allRows;
    return allRows.filter((r) =>
      [r.productName, r.vendorName, r.billNo, r.vendorBillNo].some((v) => String(v ?? "").toLowerCase().includes(q)),
    );
  }, [allRows, reportSearch]);

  const fetchReport = async () => {
    setLoading(true);
    try {
      const params = new URLSearchParams();
      if (fromDate) params.set("fromDate", fromDate);
      if (toDate) params.set("toDate", toDate);
      if (productId) params.set("productId", productId);
      if (billType) params.set("billType", billType);
      if (vendorId) params.set("vendorId", vendorId);
      const res = await fetch(`/api/purchases/report?${params}`);
      if (!res.ok) throw new Error("Failed to fetch report");
      const data = await res.json();
      setRows(data);
      setFetched(true);
    } catch {
      toast({ title: "Error", description: "Could not load report", variant: "destructive" });
    } finally {
      setLoading(false);
    }
  };

  const totalAmount = rows.reduce((sum, r) => sum + Number(r.amount), 0);

  const handlePrint = () => {
    const printHTML = `
      <html><head><title>Purchase Report</title>
      <style>
        body { font-family: sans-serif; font-size: 12px; }
        table { width: 100%; border-collapse: collapse; margin-top: 12px; }
        th, td { border: 1px solid #ccc; padding: 4px 8px; text-align: left; }
        th { background: #f3f4f6; font-weight: 600; }
        td.num { text-align: right; }
        tfoot td { font-weight: bold; background: #f9fafb; }
        h2 { margin: 0 0 4px 0; }
        .sub { color: #666; font-size: 11px; margin-bottom: 8px; }
      </style></head><body>
      <h2>Purchase Report</h2>
      <div class="sub">${fromDate ? `From: ${fromDate}` : ""} ${toDate ? `To: ${toDate}` : ""}</div>
      <table>
        <thead><tr>
          <th>Date</th><th>Bill #</th><th>Vendor</th><th>Type</th>
          <th>Product</th><th>Qty</th><th>Unit</th>
          <th>Rate ₹</th><th>Tax%</th><th>Amount ₹</th>
        </tr></thead>
        <tbody>
          ${rows.map((r) => `<tr>
            <td>${new Date(r.billDate).toLocaleDateString("en-IN")}</td>
            <td>${r.billNo}</td><td>${r.vendorName}</td>
            <td>${r.billType === "gst" ? "GST" : "Non-GST"}</td>
            <td>${r.productName}</td>
            <td class="num">${Number(r.qty).toFixed(2)}</td>
            <td>${r.unit}</td>
            <td class="num">₹${Number(r.rate).toFixed(2)}</td>
            <td class="num">${Number(r.taxPct).toFixed(1)}%</td>
            <td class="num">₹${Number(r.amount).toFixed(2)}</td>
          </tr>`).join("")}
        </tbody>
        <tfoot><tr>
          <td colspan="9" style="text-align:right">Total</td>
          <td class="num">₹${totalAmount.toFixed(2)}</td>
        </tr></tfoot>
      </table>
      </body></html>
    `;
    const w = window.open("", "_blank");
    if (!w) return;
    w.document.write(printHTML);
    w.document.close();
    w.focus();
    w.print();
  };

  const handlePDF = () => {
    const doc = new jsPDF({ orientation: "landscape", unit: "pt", format: "a4" });
    doc.setFontSize(14);
    doc.text("Purchase Report", 40, 40);
    if (fromDate || toDate) {
      doc.setFontSize(10);
      doc.text(`${fromDate ? `From: ${fromDate}` : ""} ${toDate ? `To: ${toDate}` : ""}`.trim(), 40, 58);
    }
    const headers = [["Date", "Bill #", "Vendor", "Type", "Product", "Qty", "Unit", "Rate ₹", "Tax%", "Amount ₹"]];
    const body = rows.map((r) => [
      new Date(r.billDate).toLocaleDateString("en-IN"),
      r.billNo, r.vendorName, r.billType === "gst" ? "GST" : "Non-GST", r.productName,
      Number(r.qty).toFixed(2), r.unit,
      Number(r.rate).toFixed(2),
      `${Number(r.taxPct).toFixed(1)}%`,
      Number(r.amount).toFixed(2),
    ]);
    (doc as any).autoTable({
      head: headers,
      body,
      startY: fromDate || toDate ? 70 : 55,
      foot: [["", "", "", "", "", "", "", "", "Total", totalAmount.toFixed(2)]],
      styles: { fontSize: 9 },
      headStyles: { fillColor: [243, 244, 246], textColor: [0, 0, 0] },
    });
    doc.save(`purchase-report-${fromDate || "all"}.pdf`);
  };

  const handleExcel = () => {
    const wsData = [
      ["Date", "Bill #", "Vendor Bill #", "Vendor", "Type", "Product", "Qty", "Unit", "Rate", "Tax%", "Amount"],
      ...rows.map((r) => [
        new Date(r.billDate).toLocaleDateString("en-IN"),
        r.billNo, r.vendorBillNo, r.vendorName, r.billType === "gst" ? "GST" : "Non-GST", r.productName,
        Number(r.qty), r.unit, Number(r.rate), Number(r.taxPct), Number(r.amount),
      ]),
      ["", "", "", "", "", "", "", "", "", "Total", totalAmount],
    ];
    const ws = XLSX.utils.aoa_to_sheet(wsData);
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, "Purchase Report");
    XLSX.writeFile(wb, `purchase-report-${fromDate || "all"}.xlsx`);
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-6xl max-h-[90vh] flex flex-col">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <BarChart2 className="w-5 h-5" />
            Purchase Report
          </DialogTitle>
          <DialogDescription>Filter by date range and/or item to generate a report.</DialogDescription>
        </DialogHeader>

        <div className="flex flex-wrap gap-3 items-end border-b pb-4">
          <div className="space-y-1 flex-1 min-w-[130px] sm:flex-none">
            <Label className="text-xs">From Date</Label>
            <Input type="date" value={fromDate} onChange={(e) => setFromDate(e.target.value)} className="w-full sm:w-36 h-8 text-sm" />
          </div>
          <div className="space-y-1 flex-1 min-w-[130px] sm:flex-none">
            <Label className="text-xs">To Date</Label>
            <Input type="date" value={toDate} onChange={(e) => setToDate(e.target.value)} className="w-full sm:w-36 h-8 text-sm" />
          </div>
          <div className="space-y-1 flex-1 min-w-[160px] sm:min-w-[200px] sm:flex-none">
            <Label className="text-xs">Item / Product</Label>
            <FilterCombobox
              items={products}
              value={productId}
              onChange={setProductId}
              placeholder="Search product…"
              allLabel="All Products"
            />
          </div>
          <div className="space-y-1 flex-1 min-w-[160px] sm:min-w-[200px] sm:flex-none">
            <Label className="text-xs">Vendor</Label>
            <FilterCombobox
              items={vendors ?? []}
              value={vendorId}
              onChange={setVendorId}
              placeholder="Search vendor…"
              allLabel="All Vendors"
            />
          </div>
          <div className="space-y-1 flex-1 min-w-[130px] sm:flex-none">
            <Label className="text-xs">Bill Type</Label>
            <Select value={billType || "all"} onValueChange={(v) => setBillType(v === "all" ? "" : v)}>
              <SelectTrigger className="h-8 text-sm w-full sm:w-32">
                <SelectValue placeholder="All Types" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All Types</SelectItem>
                <SelectItem value="gst">GST</SelectItem>
                <SelectItem value="non_gst">Non-GST</SelectItem>
              </SelectContent>
            </Select>
          </div>
          <Button size="sm" onClick={fetchReport} disabled={loading}>
            {loading ? <Loader2 className="w-4 h-4 mr-1.5 animate-spin" /> : <BarChart2 className="w-4 h-4 mr-1.5" />}
            Generate
          </Button>
          {fetched && allRows.length > 0 && (
            <div className="relative w-full sm:w-64">
              <Search className="w-4 h-4 absolute left-2.5 top-1/2 -translate-y-1/2 text-muted-foreground" />
              <Input
                value={reportSearch}
                onChange={(e) => setReportSearch(e.target.value)}
                placeholder="Search item, supplier, bill no…"
                className="h-8 text-sm pl-8"
                data-testid="input-report-search"
              />
            </div>
          )}
          {fetched && rows.length > 0 && (
            <div className="flex flex-wrap gap-2 sm:ml-auto">
              <Button size="sm" variant="outline" onClick={handlePrint}>
                <FileText className="w-4 h-4 mr-1.5" /> Print
              </Button>
              <Button size="sm" variant="outline" onClick={handlePDF}>
                <Download className="w-4 h-4 mr-1.5" /> PDF
              </Button>
              <Button size="sm" variant="outline" onClick={handleExcel}>
                <Download className="w-4 h-4 mr-1.5" /> Excel
              </Button>
            </div>
          )}
        </div>

        <div className="flex-1 overflow-auto">
          {!fetched && (
            <div className="text-center py-16 text-muted-foreground text-sm">
              Set filters above and click <strong>Generate</strong> to load the report.
            </div>
          )}
          {fetched && rows.length === 0 && (
            <div className="text-center py-16 text-muted-foreground text-sm">
              {allRows.length > 0 ? `Nothing matches "${reportSearch}".` : "No purchases found for the selected filters."}
            </div>
          )}
          {rows.length > 0 && (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Date</TableHead>
                  <TableHead>Bill #</TableHead>
                  <TableHead>Vendor</TableHead>
                  <TableHead>Type</TableHead>
                  <TableHead>Product</TableHead>
                  <TableHead className="text-right">Qty</TableHead>
                  <TableHead>Unit</TableHead>
                  <TableHead className="text-right">Rate ₹</TableHead>
                  <TableHead className="text-right">Tax%</TableHead>
                  <TableHead className="text-right">Amount ₹</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {rows.map((r, i) => (
                  <TableRow key={i}>
                    <TableCell className="text-sm">{new Date(r.billDate).toLocaleDateString("en-IN")}</TableCell>
                    <TableCell className="text-sm font-medium">{r.billNo}</TableCell>
                    <TableCell className="text-sm">{r.vendorName}</TableCell>
                    <TableCell className="text-sm">
                      <Badge variant="outline">{r.billType === "gst" ? "GST" : "Non-GST"}</Badge>
                    </TableCell>
                    <TableCell className="text-sm">{r.productName}</TableCell>
                    <TableCell className="text-right tabular-nums text-sm">{Number(r.qty).toFixed(2)}</TableCell>
                    <TableCell className="text-sm">{r.unit}</TableCell>
                    <TableCell className="text-right tabular-nums text-sm">₹{Number(r.rate).toFixed(2)}</TableCell>
                    <TableCell className="text-right tabular-nums text-sm">{Number(r.taxPct).toFixed(1)}%</TableCell>
                    <TableCell className="text-right tabular-nums text-sm font-medium">₹{Number(r.amount).toFixed(2)}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
              <tfoot>
                <TableRow className="font-bold border-t-2">
                  <TableCell colSpan={9} className="text-right text-sm">Total</TableCell>
                  <TableCell className="text-right tabular-nums">₹{totalAmount.toFixed(2)}</TableCell>
                </TableRow>
              </tfoot>
            </Table>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}

// ------------------------------ HISTORY ------------------------------

// Paid / unpaid status from the vendor's Khatabook balance (server:
// purchasePayStatuses — oldest bills count as paid first).
function PayStatusBadge({ p }: { p: any }) {
  if (p.status === "cancelled") return <Badge variant="destructive">Cancelled</Badge>;
  const due = Number(p.dueAmount ?? 0);
  switch (p.paymentStatus) {
    case "paid":
      return <Badge className="bg-green-600 hover:bg-green-600 text-white">Paid</Badge>;
    case "partial":
      return (
        <Badge className="bg-amber-500 hover:bg-amber-500 text-white whitespace-nowrap" title={`₹${due.toFixed(2)} still to pay`}>
          Partial · ₹{due.toLocaleString("en-IN", { maximumFractionDigits: 0 })} due
        </Badge>
      );
    case "unpaid":
      return <Badge className="bg-red-600 hover:bg-red-600 text-white">Unpaid</Badge>;
    case "advance":
      return (
        <Badge className="bg-blue-600 hover:bg-blue-600 text-white whitespace-nowrap" title="Paid — and the vendor holds an advance from you">
          Advance · ₹{Number(p.advanceAmount ?? 0).toLocaleString("en-IN", { maximumFractionDigits: 0 })}
        </Badge>
      );
    default:
      // No linked vendor (cash purchase) — nothing in Khatabook to match.
      return <Badge variant="outline">{p.status}</Badge>;
  }
}

// Read-only view of one bill: header, items, totals, payment status.
function ViewPurchaseDialog({ purchaseId, open, onOpenChange }: { purchaseId: number; open: boolean; onOpenChange: (v: boolean) => void }) {
  const { data: purchase, isLoading } = useGetPurchase(purchaseId, {
    query: { enabled: open, queryKey: getGetPurchaseQueryKey(purchaseId) },
  });
  const p: any = purchase;
  const money = (v: unknown) => `₹${Number(v ?? 0).toFixed(2)}`;
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="w-[calc(100vw-1rem)] sm:w-full max-w-3xl max-h-[90vh] overflow-y-auto p-4 sm:p-6">
        <DialogHeader className="pr-8 text-left">
          <DialogTitle className="break-all">Purchase Bill — {p?.billNo ?? "…"}</DialogTitle>
          <DialogDescription>Read-only view. Use Edit to change the bill.</DialogDescription>
        </DialogHeader>
        {isLoading || !p ? (
          <div className="py-10 text-center"><Loader2 className="w-6 h-6 animate-spin mx-auto text-muted-foreground" /></div>
        ) : (
          <div className="space-y-4">
            <div className="grid grid-cols-2 gap-x-4 gap-y-2 text-sm">
              <div><div className="text-xs text-muted-foreground">Vendor</div><div className="font-medium">{p.vendorName ?? "—"}</div></div>
              <div><div className="text-xs text-muted-foreground">Bill date</div><div className="font-medium">{new Date(p.billDate).toLocaleDateString("en-IN")}</div></div>
              <div><div className="text-xs text-muted-foreground">Vendor bill no.</div><div className="font-medium">{p.vendorBillNo ?? "—"}</div></div>
              <div><div className="text-xs text-muted-foreground">Type</div><div><Badge variant={p.billType === "gst" ? "default" : "secondary"}>{p.billType === "gst" ? "GST" : "Non-GST"}</Badge></div></div>
              {p.vendorGstin && <div><div className="text-xs text-muted-foreground">Vendor GSTIN</div><div className="font-mono text-xs">{p.vendorGstin}</div></div>}
              <div><div className="text-xs text-muted-foreground">Payment</div><div><PayStatusBadge p={p} /></div></div>
            </div>

            {/* Items — table on wider screens, stacked cards on phones */}
            <div className="hidden sm:block border rounded-md overflow-x-auto">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Product</TableHead>
                    <TableHead className="text-right">Qty</TableHead>
                    <TableHead className="text-right">Rate</TableHead>
                    <TableHead className="text-right">Disc %</TableHead>
                    {p.billType === "gst" && <TableHead className="text-right">GST %</TableHead>}
                    <TableHead className="text-right">Amount</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {(p.items ?? []).map((it: any) => (
                    <TableRow key={it.id}>
                      <TableCell className="font-medium">{it.productName}</TableCell>
                      <TableCell className="text-right tabular-nums">{Number(it.qty)} {it.unit}</TableCell>
                      <TableCell className="text-right tabular-nums">{money(it.rate)}</TableCell>
                      <TableCell className="text-right tabular-nums">{Number(it.discountPct)}</TableCell>
                      {p.billType === "gst" && <TableCell className="text-right tabular-nums">{Number(it.taxPct)}</TableCell>}
                      <TableCell className="text-right tabular-nums font-medium">{money(it.amount)}</TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
            <div className="sm:hidden border rounded-md divide-y">
              {(p.items ?? []).map((it: any) => (
                <div key={it.id} className="p-3 text-sm space-y-1">
                  <div className="font-medium">{it.productName}</div>
                  <div className="flex justify-between gap-2 text-muted-foreground">
                    <span>{Number(it.qty)} {it.unit} × {money(it.rate)}{Number(it.discountPct) ? ` − ${Number(it.discountPct)}%` : ""}{p.billType === "gst" ? ` + GST ${Number(it.taxPct)}%` : ""}</span>
                    <span className="font-medium text-foreground tabular-nums shrink-0">{money(it.amount)}</span>
                  </div>
                </div>
              ))}
            </div>

            <div className="ml-auto w-full sm:w-72 space-y-1">
              <SumRow label="Subtotal" value={Number(p.subtotal)} muted />
              {Number(p.totalDiscount) > 0 && <SumRow label="Discount" value={-Number(p.totalDiscount)} muted />}
              {Number(p.cgst) > 0 && <SumRow label="CGST" value={Number(p.cgst)} muted />}
              {Number(p.sgst) > 0 && <SumRow label="SGST" value={Number(p.sgst)} muted />}
              {Number(p.igst) > 0 && <SumRow label="IGST" value={Number(p.igst)} muted />}
              {Number(p.freight) > 0 && <SumRow label="Freight" value={Number(p.freight)} muted />}
              {Number(p.roundOff) !== 0 && <SumRow label="Round off" value={Number(p.roundOff)} muted />}
              <div className="flex justify-between font-bold border-t pt-1"><span>Total</span><span className="tabular-nums">{money(p.grandTotal)}</span></div>
              {p.paymentStatus === "partial" && <div className="flex justify-between text-sm text-amber-700"><span>Still to pay</span><span className="tabular-nums">{money(p.dueAmount)}</span></div>}
            </div>
            {p.notes && <p className="text-sm text-muted-foreground whitespace-pre-wrap"><span className="font-medium text-foreground">Notes: </span>{p.notes}</p>}
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}

function HistoryTab() {
  const { hasRole } = useAuth();
  const isAdmin = hasRole(["admin"]);
  const { data: purchases, isLoading } = useListPurchases();
  const { data: products } = useListProducts({});
  const [editingId, setEditingId] = useState<number | null>(null);
  const [viewingId, setViewingId] = useState<number | null>(null);
  const [reportOpen, setReportOpen] = useState(false);
  const [attachmentsFor, setAttachmentsFor] = useState<{ id: number; billNo: string } | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<{ id: number; billNo: string } | null>(null);
  const deletePurchase = useDeletePurchase();
  const queryClient = useQueryClient();
  const { toast } = useToast();
  const [search, setSearch] = useState("");
  // Item names per bill, so a search finds bills by item too.
  const { data: itemNames } = useQuery({
    queryKey: ["/api/purchases/item-names", purchases?.length ?? 0],
    queryFn: async () => {
      const res = await fetch("/api/purchases/item-names");
      if (!res.ok) throw new Error("Could not load item names");
      return (await res.json()) as { purchaseId: number; items: string }[];
    },
    enabled: !!purchases?.length,
  });
  const itemsById = useMemo(() => new Map((itemNames ?? []).map((r) => [r.purchaseId, r.items])), [itemNames]);
  const query = search.trim().toLowerCase();
  const shown = useMemo(() => {
    if (!purchases || !query) return purchases ?? [];
    return purchases.filter((p: any) =>
      [p.vendorName, p.billNo, p.vendorBillNo, itemsById.get(p.id)].some((v) => String(v ?? "").toLowerCase().includes(query)),
    );
  }, [purchases, query, itemsById]);

  const confirmDelete = () => {
    if (!deleteTarget) return;
    deletePurchase.mutate(
      { id: deleteTarget.id },
      {
        onSuccess: () => {
          queryClient.invalidateQueries({ queryKey: getListPurchasesQueryKey() });
          toast({ title: `Cancelled bill ${deleteTarget.billNo}`, description: "Stock and vendor payable were reversed." });
          setDeleteTarget(null);
        },
        onError: (err: any) => {
          toast({
            title: "Failed to cancel bill",
            description: err?.response?.data?.error ?? err?.message ?? "Please try again",
            variant: "destructive",
          });
        },
      },
    );
  };

  if (isLoading) {
    return (
      <div className="text-center py-12 text-muted-foreground">
        <Loader2 className="w-6 h-6 animate-spin mx-auto" />
      </div>
    );
  }

  if (!purchases || purchases.length === 0) {
    return (
      <div className="text-center py-16 border border-dashed rounded-lg">
        <Truck className="mx-auto h-12 w-12 text-muted-foreground opacity-20 mb-4" />
        <h3 className="text-lg font-medium">No purchases yet</h3>
        <p className="text-sm text-muted-foreground mt-1">
          Record your first goods-receipt from a vendor with the New Purchase card.
        </p>
      </div>
    );
  }

  return (
    <>
      <div className="flex flex-wrap items-center gap-2 mb-3">
        <div className="relative flex-1 min-w-[200px] max-w-md">
          <Search className="w-4 h-4 absolute left-2.5 top-1/2 -translate-y-1/2 text-muted-foreground" />
          <Input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search item, supplier or bill no…"
            className="pl-8 pr-8"
            data-testid="input-purchase-search"
          />
          {search && (
            <button
              type="button"
              onClick={() => setSearch("")}
              className="absolute right-2 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground"
              aria-label="Clear search"
            >
              <X className="w-4 h-4" />
            </button>
          )}
        </div>
        {query && (
          <span className="text-xs text-muted-foreground" data-testid="text-purchase-search-count">
            {shown.length} of {purchases.length} bills
          </span>
        )}
        <Button variant="outline" size="sm" className="ml-auto" onClick={() => setReportOpen(true)}>
          <BarChart2 className="w-4 h-4 mr-1.5" />
          Purchase Report
        </Button>
      </div>

      <Card>
        <CardContent className="p-0">
          <div className="overflow-x-auto">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Date</TableHead>
                  <TableHead>Vendor</TableHead>
                  <TableHead className="text-right">Amount</TableHead>
                  <TableHead>Status</TableHead>
                  <TableHead className="whitespace-nowrap" title="Days since the bill date while unpaid">Due</TableHead>
                  <TableHead className="w-20">Action</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {shown.length === 0 && (
                  <TableRow>
                    <TableCell colSpan={6} className="text-center py-10 text-muted-foreground text-sm">
                      No bill matches "{search.trim()}".
                    </TableCell>
                  </TableRow>
                )}
                {shown.map((p: any) => (
                  <TableRow key={p.id} data-testid={`row-purchase-${p.id}`}>
                    <TableCell className="text-muted-foreground whitespace-nowrap">
                      {new Date(p.billDate).toLocaleDateString("en-IN")}
                    </TableCell>
                    <TableCell>
                      {p.vendorName ?? <span className="text-muted-foreground">—</span>}
                    </TableCell>
                    <TableCell className="text-right tabular-nums font-medium whitespace-nowrap">
                      ₹{Number(p.grandTotal).toFixed(2)}
                    </TableCell>
                    <TableCell>
                      <PayStatusBadge p={p} />
                    </TableCell>
                    <TableCell>
                      <BillAge
                        payStatus={p.status === "cancelled" ? "cancelled" : p.paymentStatus === "paid" || p.paymentStatus === "advance" ? "paid" : p.paymentStatus === "partial" ? "partial" : p.paymentStatus === "unpaid" ? "not_paid" : "na"}
                        invoiceDate={p.billDate}
                        testId={`text-bill-age-${p.id}`}
                      />
                    </TableCell>
                    <TableCell>
                      <span className="inline-flex items-center gap-0.5">
                        <Button
                          size="icon"
                          variant="ghost"
                          title="View bill"
                          onClick={() => setViewingId(p.id)}
                          data-testid={`button-view-purchase-${p.id}`}
                        >
                          <Eye className="w-4 h-4" />
                        </Button>
                        <Button
                          size="icon"
                          variant="ghost"
                          title="Attachments"
                          onClick={() => setAttachmentsFor({ id: p.id, billNo: p.billNo })}
                        >
                          <Paperclip className="w-4 h-4" />
                        </Button>
                        {isAdmin && p.status !== "cancelled" && (
                          <Button
                            size="icon"
                            variant="ghost"
                            title="Edit bill"
                            onClick={() => setEditingId(p.id)}
                            data-testid={`button-edit-purchase-${p.id}`}
                          >
                            <Pencil className="w-4 h-4" />
                          </Button>
                        )}
                        {isAdmin && p.status !== "cancelled" && (
                          <Button
                            size="icon"
                            variant="ghost"
                            title="Delete bill"
                            onClick={() => setDeleteTarget({ id: p.id, billNo: p.billNo })}
                            data-testid={`button-delete-purchase-${p.id}`}
                          >
                            <Trash2 className="w-4 h-4 text-destructive" />
                          </Button>
                        )}
                      </span>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
        </CardContent>
      </Card>

      {viewingId !== null && (
        <ViewPurchaseDialog
          purchaseId={viewingId}
          open={viewingId !== null}
          onOpenChange={(open) => { if (!open) setViewingId(null); }}
        />
      )}

      {editingId !== null && (
        <EditPurchaseDialog
          purchaseId={editingId}
          open={editingId !== null}
          onOpenChange={(open) => { if (!open) setEditingId(null); }}
        />
      )}

      <PurchaseReportDialog
        open={reportOpen}
        onOpenChange={setReportOpen}
        products={products ?? []}
      />

      {attachmentsFor && (
        <AttachmentsDialog
          purchaseId={attachmentsFor.id}
          billNo={attachmentsFor.billNo}
          open={true}
          onOpenChange={(v) => { if (!v) setAttachmentsFor(null); }}
        />
      )}

      <AlertDialog open={!!deleteTarget} onOpenChange={(open) => { if (!open) setDeleteTarget(null); }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Cancel bill {deleteTarget?.billNo}?</AlertDialogTitle>
            <AlertDialogDescription>
              This reverses the stock this bill added and reduces the vendor's outstanding payable
              by the bill amount. The bill stays visible with a "cancelled" status for your records.
              This cannot be undone from here.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Keep it</AlertDialogCancel>
            <AlertDialogAction
              onClick={confirmDelete}
              disabled={deletePurchase.isPending}
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
            >
              {deletePurchase.isPending && <Loader2 className="w-4 h-4 mr-2 animate-spin" />}
              Cancel Bill
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}

// ------------------------------ EDIT DIALOG ------------------------------

function EditPurchaseDialog({
  purchaseId,
  open,
  onOpenChange,
}: {
  purchaseId: number;
  open: boolean;
  onOpenChange: (v: boolean) => void;
}) {
  const { data: purchase, isLoading } = useGetPurchase(purchaseId, {
    query: { enabled: open, queryKey: getGetPurchaseQueryKey(purchaseId) },
  });
  const { data: vendors } = useListEntities({ type: "vendor" });
  // Services have no stock, so they are never bought in on a purchase bill.
  const { data: listedProducts } = useListProducts({});
  const products = useMemo(() => listedProducts?.filter((p) => p.itemType !== "service"), [listedProducts]);
  const update = useUpdatePurchase();
  const queryClient = useQueryClient();
  const { toast } = useToast();

  const [vendorId, setVendorId] = useState("");
  const [vendorBillNo, setVendorBillNo] = useState("");
  const [billType, setBillType] = useState<"gst" | "non_gst">("gst");
  const [placeOfSupply, setPlaceOfSupply] = useState("Maharashtra");
  const [billDate, setBillDate] = useState("");
  const [notes, setNotes] = useState("");
  const [freight, setFreight] = useState("0");
  const [lines, setLines] = useState<Line[]>([emptyLine()]);
  const [submitting, setSubmitting] = useState(false);

  // Pre-fill when purchase loads
  useEffect(() => {
    if (!purchase) return;
    setVendorId(purchase.vendorId ? String(purchase.vendorId) : "");
    setVendorBillNo(purchase.vendorBillNo ?? "");
    setBillType(purchase.billType as "gst" | "non_gst");
    setPlaceOfSupply(purchase.placeOfSupply ?? "Maharashtra");
    setBillDate(purchase.billDate ? purchase.billDate.slice(0, 10) : "");
    setNotes(purchase.notes ?? "");
    setFreight(purchase.freight ?? "0");
    if (purchase.items && purchase.items.length > 0) {
      setLines(purchase.items.map((it: any) => ({
        productId: it.productId ?? null,
        productName: it.productName ?? "",
        unit: it.unit ?? "pcs",
        qty: it.qty ?? "1",
        rate: it.rate ?? "0",
        discountPct: it.discountPct ?? "0",
        taxPct: it.taxPct ?? "18",
      })));
    }
  }, [purchase]);

  const isGst = billType === "gst";
  const isInterstate = placeOfSupply !== "Maharashtra";

  const totals = useMemo(() => {
    let subtotal = 0, totalDiscount = 0, totalTax = 0;
    for (const l of lines) {
      const qty = Number(l.qty) || 0;
      const rate = Number(l.rate) || 0;
      const disc = Number(l.discountPct) || 0;
      const taxPct = isGst ? Number(l.taxPct) || 0 : 0;
      const base = qty * rate;
      const discAmt = base * disc / 100;
      const taxable = base - discAmt;
      const tax = taxable * taxPct / 100;
      subtotal += taxable;
      totalDiscount += discAmt;
      totalTax += tax;
    }
    const fr = Number(freight) || 0;
    const grand = subtotal + totalTax + fr;
    const roundOff = Math.round(grand) - grand;
    return { subtotal, totalDiscount, totalTax, freight: fr, grand, roundOff, finalTotal: Math.round(grand) };
  }, [lines, isGst, freight]);

  const updateLine = (i: number, patch: Partial<Line>) =>
    setLines((prev) => prev.map((l, idx) => idx === i ? { ...l, ...patch } : l));
  const removeLine = (i: number) => setLines((prev) => prev.filter((_, idx) => idx !== i));

  const onPickProduct = (i: number, productIdStr: string) => {
    const prod = (products ?? []).find((p: any) => String(p.id) === productIdStr);
    if (!prod) return;
    updateLine(i, {
      productId: prod.id,
      productName: prod.name,
      unit: prod.unit ?? "pcs",
      rate: String(prod.purchasePrice ?? 0),
      taxPct: String(prod.taxRate ?? 18),
    });
  };

  const valid = vendorId && lines.length > 0 && lines.every((l) => l.productId && Number(l.qty) > 0);

  const onSubmit = async () => {
    if (!valid) {
      toast({ title: "Incomplete line items", description: "Pick a vendor, and a product with quantity for each line.", variant: "destructive" });
      return;
    }
    setSubmitting(true);
    try {
      await update.mutateAsync({
        id: purchaseId,
        data: {
          vendorId: Number(vendorId),
          vendorBillNo: vendorBillNo || undefined,
          billDate,
          billType,
          placeOfSupply,
          notes: notes || undefined,
          freight: Number(freight) || 0,
          roundOff: totals.roundOff,
          items: lines.map((l) => ({
            productId: l.productId!,
            qty: Number(l.qty),
            unit: l.unit,
            rate: Number(l.rate),
            discountPct: Number(l.discountPct) || 0,
            taxPct: Number(l.taxPct) || 0,
          })),
        },
      });
      await queryClient.invalidateQueries({ queryKey: getListPurchasesQueryKey() });
      await queryClient.invalidateQueries({ queryKey: getGetPurchaseQueryKey(purchaseId) });
      toast({ title: "Purchase updated", description: "Bill and stock have been adjusted." });
      onOpenChange(false);
    } catch (err: any) {
      let desc = err?.message ?? "Server error";
      try {
        const body = err?.response ? await err.response.json() : null;
        if (body?.error) desc = String(body.error).slice(0, 300);
      } catch {}
      toast({ title: "Could not update purchase", description: desc, variant: "destructive" });
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="w-[calc(100vw-1rem)] sm:w-full max-w-5xl max-h-[90vh] overflow-y-auto p-4 sm:p-6">
        <DialogHeader className="pr-8 text-left">
          <DialogTitle className="break-all">Edit Purchase — {purchase?.billNo}</DialogTitle>
          <DialogDescription>
            Changes will reverse old stock movements and ledger entries, then re-apply with updated values.
          </DialogDescription>
        </DialogHeader>

        {isLoading ? (
          <div className="py-12 flex justify-center"><Loader2 className="w-6 h-6 animate-spin" /></div>
        ) : (
          <div className="space-y-4">
            {/* Bill Details */}
            <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
              <div className="space-y-1.5 sm:col-span-2">
                <Label>Vendor</Label>
                <VendorCombobox vendors={vendors ?? []} value={vendorId} onChange={setVendorId} />
              </div>
              <div className="space-y-1.5">
                <Label>Vendor Bill #</Label>
                <Input value={vendorBillNo} onChange={(e) => setVendorBillNo(e.target.value)} placeholder="e.g. SUP/2026/119" />
              </div>
              <div className="space-y-1.5">
                <Label>Bill Date</Label>
                <Input type="date" value={billDate} onChange={(e) => setBillDate(e.target.value)} />
              </div>
              <div className="space-y-1.5">
                <Label>Bill Type</Label>
                <Select value={billType} onValueChange={(v) => setBillType(v as any)}>
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="gst">GST</SelectItem>
                    <SelectItem value="non_gst">Non-GST</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-1.5">
                <Label>Place of Supply</Label>
                <Input value={placeOfSupply} onChange={(e) => setPlaceOfSupply(e.target.value)} />
              </div>
            </div>

            {/* Line Items */}
            <div className="rounded-lg border">
              <div className="flex items-center justify-between px-4 py-2 border-b bg-muted/30">
                <span className="text-sm font-semibold">Line Items</span>
                <Button size="sm" variant="outline" onClick={() => setLines((p) => [...p, emptyLine()])}>
                  <Plus className="w-4 h-4 mr-1" /> Add Line
                </Button>
              </div>
              <LineItemsEditor
                lines={lines}
                isGst={isGst}
                products={products ?? []}
                onPickProduct={onPickProduct}
                onUpdateLine={updateLine}
                onRemoveLine={removeLine}
              />
            </div>

            {/* Freight + Notes */}
            <div className="grid gap-4 sm:grid-cols-2">
              <div className="space-y-1.5">
                <Label>Freight / Other Charges (₹)</Label>
                <Input type="number" min="0" step="0.01" value={freight} onChange={(e) => setFreight(e.target.value)} />
              </div>
              <div className="space-y-1.5">
                <Label>Notes</Label>
                <Textarea rows={2} value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="Optional remarks…" />
              </div>
            </div>

            {/* Summary bar */}
            <div className="rounded-lg bg-muted/50 border px-4 py-3 flex flex-wrap gap-x-6 gap-y-2 items-center text-sm">
              <div className="flex gap-1.5"><span className="text-muted-foreground">Subtotal:</span><span className="tabular-nums font-medium">₹{totals.subtotal.toFixed(2)}</span></div>
              {totals.totalDiscount > 0 && <div className="flex gap-1.5"><span className="text-muted-foreground">Discount:</span><span className="tabular-nums text-destructive">−₹{totals.totalDiscount.toFixed(2)}</span></div>}
              {isGst && totals.totalTax > 0 && (
                isInterstate
                  ? <div className="flex gap-1.5"><span className="text-muted-foreground">IGST:</span><span className="tabular-nums">₹{totals.totalTax.toFixed(2)}</span></div>
                  : <><div className="flex gap-1.5"><span className="text-muted-foreground">CGST:</span><span className="tabular-nums">₹{(totals.totalTax/2).toFixed(2)}</span></div><div className="flex gap-1.5"><span className="text-muted-foreground">SGST:</span><span className="tabular-nums">₹{(totals.totalTax/2).toFixed(2)}</span></div></>
              )}
              {totals.freight > 0 && <div className="flex gap-1.5"><span className="text-muted-foreground">Freight:</span><span className="tabular-nums">₹{totals.freight.toFixed(2)}</span></div>}
              {Math.abs(totals.roundOff) > 0.001 && <div className="flex gap-1.5"><span className="text-muted-foreground">Round Off:</span><span className="tabular-nums">{totals.roundOff > 0 ? "+" : ""}₹{totals.roundOff.toFixed(2)}</span></div>}
              <div className="ml-auto flex items-center gap-2">
                <span className="text-muted-foreground">Grand Total:</span>
                <span className="text-xl font-bold tabular-nums">₹{totals.finalTotal.toFixed(2)}</span>
              </div>
            </div>
          </div>
        )}

        <DialogFooter className="mt-2">
          <Button variant="outline" onClick={() => onOpenChange(false)} disabled={submitting}>Cancel</Button>
          <Button disabled={submitting || isLoading} onClick={onSubmit} data-testid="button-save-edit-purchase">
            {submitting
              ? <><Loader2 className="w-4 h-4 mr-2 animate-spin" /> Saving…</>
              : <><Save className="w-4 h-4 mr-2" /> Save Changes</>}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
