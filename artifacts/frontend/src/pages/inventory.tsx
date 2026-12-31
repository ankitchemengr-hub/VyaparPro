import { useState, useRef, useEffect } from "react";
import { useAuth } from "@/contexts/use-auth";
import {
  useListProducts, useCreateProduct, useUpdateProduct, useDeleteProduct,
  useListBrandMaster, useCreateBrand, getListBrandMasterQueryKey,
  useCreateStockMovement, getGetProductStockMovementsQueryKey,
  useListPackagingUnits, useListInvoices, getListInvoicesQueryKey,
  useListReadyMaterialBatches, getListReadyMaterialBatchesQueryKey,
} from "@workspace/api-client-react";
import { Link } from "wouter";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Card, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent,
  AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Checkbox } from "@/components/ui/checkbox";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from "@/components/ui/command";
import { cn } from "@/lib/utils";
import { useToast } from "@/hooks/use-toast";
import { ImageAdjustDialog } from "@/components/image-adjust-dialog";
import { useQueryClient } from "@tanstack/react-query";
import { getListProductsQueryKey } from "@workspace/api-client-react";
import {
  PackageSearch, PackagePlus, Upload, X, ImageIcon, Loader2, ChevronRight,
  Pencil, Trash2, Save, Eye, EyeOff, Check, ChevronsUpDown, Plus, Wand2, Receipt, Wrench, ScanBarcode, Printer,
} from "lucide-react";
import { ServiceDialog } from "@/components/service-dialog";
import { usePlan } from "@/lib/plan";

// Brand field for the product form — picks from the Brand Master list, or
// creates a new master entry inline if the typed name doesn't exist yet.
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
        onError: async (err: any) => {
          let desc = err?.message ?? "Server error";
          try {
            const body = err?.response ? await err.response.json() : null;
            if (body?.error) desc = String(body.error).slice(0, 300);
          } catch {}
          toast({ title: "Failed to add brand", description: desc, variant: "destructive" });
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
          data-testid="input-brand"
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
              <p className="py-2 px-3 text-xs text-destructive">
                Couldn't load the brand list — check your connection and reopen this field.
              </p>
            )}
            {filtered.length === 0 && (
              <CommandEmpty className="py-2 px-3 text-sm text-muted-foreground">
                {trimmedQuery ? "No matching brand." : "No brands yet."}
              </CommandEmpty>
            )}
            <CommandGroup>
              {filtered.map((b) => (
                <CommandItem
                  key={b.id}
                  value={b.name}
                  onSelect={() => { onChange(b.name); setOpen(false); setQuery(""); }}
                >
                  <Check className={cn("mr-2 h-4 w-4", value === b.name ? "opacity-100" : "opacity-0")} />
                  {b.name}
                </CommandItem>
              ))}
            </CommandGroup>
            {trimmedQuery && !exactMatch && (
              <CommandGroup>
                <CommandItem onSelect={handleCreate} disabled={createBrand.isPending}>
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

// Packaging-unit field for the product form — picks from packaging names
// already used across products (Box, Barrel, Drum, ...), or accepts any
// newly-typed name. There's no separate master table for this (unlike
// Brand): typing a new one just sets it directly on the product, and it
// becomes a selectable option here for future products the moment this one
// is saved.
const DEFAULT_PACKAGING_SUGGESTIONS = ["Box", "Barrel", "Drum", "Carton", "Case", "Tin", "Can", "Sack"];

function PackagingUnitCombobox({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const { data: usedUnits, isError: unitsFailedToLoad } = useListPackagingUnits();
  const list = Array.from(new Set([...(usedUnits ?? []), ...DEFAULT_PACKAGING_SUGGESTIONS])).sort();
  const trimmedQuery = query.trim();
  const filtered = trimmedQuery
    ? list.filter((u) => u.toLowerCase().includes(trimmedQuery.toLowerCase()))
    : list;
  const exactMatch = list.some((u) => u.toLowerCase() === trimmedQuery.toLowerCase());

  const handleCreate = () => {
    if (!trimmedQuery) return;
    onChange(trimmedQuery);
    setOpen(false);
    setQuery("");
  };

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button
          variant="outline"
          role="combobox"
          type="button"
          className="w-28 shrink-0 justify-between font-normal"
          data-testid="input-packaging-unit"
        >
          <span className={cn("truncate", !value && "text-muted-foreground")}>{value || "Box"}</span>
          <ChevronsUpDown className="ml-1 h-4 w-4 shrink-0 opacity-50" />
        </Button>
      </PopoverTrigger>
      <PopoverContent className="w-[240px] max-w-[calc(100vw-2rem)] p-0" align="start">
        <Command shouldFilter={false}>
          <CommandInput placeholder="Search or add packaging…" value={query} onValueChange={setQuery} />
          <CommandList className="max-h-60">
            {unitsFailedToLoad && (
              <p className="py-2 px-3 text-xs text-destructive">
                Couldn't load saved packaging names — you can still type a new one below.
              </p>
            )}
            {filtered.length === 0 && (
              <CommandEmpty className="py-2 px-3 text-sm text-muted-foreground">No matching packaging type.</CommandEmpty>
            )}
            <CommandGroup>
              {filtered.map((u) => (
                <CommandItem
                  key={u}
                  value={u}
                  onSelect={() => { onChange(u); setOpen(false); setQuery(""); }}
                >
                  <Check className={cn("mr-2 h-4 w-4", value === u ? "opacity-100" : "opacity-0")} />
                  {u}
                </CommandItem>
              ))}
            </CommandGroup>
            {trimmedQuery && !exactMatch && (
              <CommandGroup>
                <CommandItem onSelect={handleCreate}>
                  <Plus className="mr-2 h-4 w-4" />
                  Add "{trimmedQuery}" as new packaging type
                </CommandItem>
              </CommandGroup>
            )}
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  );
}

const escHtml = (v: unknown) =>
  String(v ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]!));

// Inventory → Print: the list exactly as filtered on screen (search, type,
// brand), printed from a hidden iframe — Save as PDF from the print dialog.
function printInventoryList(rows: any[], opts: { companyName: string; filterLabel: string }) {
  const today = new Date().toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric" });
  const sorted = [...rows].sort((a, b) => String(a.name).localeCompare(String(b.name)));
  const body = sorted.map((p, i) => {
    const service = p.itemType === "service";
    const low = !service && Number(p.currentStock ?? 0) <= Number(p.minStockThreshold || 0);
    const stock = service ? "—" : `${p.currentStock ?? 0} ${p.unit ?? ""}`;
    return `<tr${low ? ' class="low"' : ""}><td class="n">${i + 1}</td><td>${escHtml(p.itemCode)}</td><td>${escHtml(p.name)}${service ? ' <span class="s">(Service)</span>' : ""}</td><td>${escHtml(p.brand)}</td><td class="r">${escHtml(stock)}</td><td class="r">₹${escHtml(p.wholesalePrice)}</td><td class="r">₹${escHtml(p.retailPrice)}</td></tr>`;
  }).join("");
  const lowCount = sorted.filter((p) => p.itemType !== "service" && Number(p.currentStock ?? 0) <= Number(p.minStockThreshold || 0)).length;
  const html = `<!doctype html><html><head><meta charset="utf-8"><title>Inventory ${escHtml(today)}</title><style>
    @page { size: A4; margin: 12mm; }
    body { font-family: Arial, Helvetica, sans-serif; color: #111; font-size: 11px; }
    .top { border-bottom: 2px solid #111; padding-bottom: 6px; margin-bottom: 8px; }
    h1 { font-size: 18px; margin: 0; } h2 { font-size: 13px; margin: 2px 0 0; font-weight: normal; }
    .meta { font-size: 10px; color: #555; margin-bottom: 6px; }
    table { width: 100%; border-collapse: collapse; }
    th, td { border: 1px solid #bbb; padding: 3px 5px; text-align: left; vertical-align: top; }
    th { background: #f0f0f0; } .r { text-align: right; white-space: nowrap; } .n { width: 22px; text-align: right; color: #666; }
    tr.low td { color: #b00; font-weight: bold; } .s { color: #666; font-weight: normal; }
    thead { display: table-header-group; } tr { page-break-inside: avoid; }
  </style></head><body>
    <div class="top"><h1>${escHtml(opts.companyName)}</h1><h2>Inventory — Stock List</h2></div>
    <div class="meta">As on ${escHtml(today)} · ${sorted.length} item${sorted.length === 1 ? "" : "s"}${opts.filterLabel ? ` · ${escHtml(opts.filterLabel)}` : ""}${lowCount ? ` · <b style="color:#b00">${lowCount} low stock (red)</b>` : ""}</div>
    <table><thead><tr><th class="n">#</th><th>Code</th><th>Item</th><th>Brand</th><th class="r">Stock</th><th class="r">Wholesale</th><th class="r">Retail</th></tr></thead><tbody>${body}</tbody></table>
  </body></html>`;
  const frame = document.createElement("iframe");
  frame.style.cssText = "position:fixed;right:0;bottom:0;width:0;height:0;border:0";
  frame.setAttribute("data-testid", "inventory-print-frame");
  document.body.appendChild(frame);
  const doc = frame.contentDocument!;
  doc.open();
  doc.write(html);
  doc.close();
  setTimeout(() => {
    frame.contentWindow?.focus();
    frame.contentWindow?.print();
    setTimeout(() => frame.remove(), 60_000);
  }, 50);
}

export default function Inventory() {
  const { hasRole, user } = useAuth();
  const isAdmin = hasRole(["admin"]);
  const [search, setSearch] = useState("");
  const [brandFilter, setBrandFilter] = useState<string>("");
  const [addOpen, setAddOpen] = useState(false);
  const [editProduct, setEditProduct] = useState<any | null>(null);
  const [serviceOpen, setServiceOpen] = useState(false);
  const [editService, setEditService] = useState<any | null>(null);
  // Products (goods, with stock) and services (labour, repair… no stock).
  const [typeFilter, setTypeFilter] = useState<"all" | "product" | "service">("all");
  const [deleteTarget, setDeleteTarget] = useState<any | null>(null);
  const [billsProduct, setBillsProduct] = useState<any | null>(null);
  const [showValue, setShowValue] = useState(false);
  const { data: listed, isLoading } = useListProducts({ search: search || undefined, brand: brandFilter || undefined });
  const isService = (p: any) => p?.itemType === "service";
  const products = typeFilter === "all" ? listed : listed?.filter((p) => (typeFilter === "service") === isService(p));
  const { data: brandOptions } = useListBrandMaster();
  // Unfiltered product list, used only to total the whole inventory's value —
  // independent of whatever search text is narrowing the table below.
  const { data: allProducts } = useListProducts(
    {},
    { query: { enabled: isAdmin, queryKey: getListProductsQueryKey({}) } },
  );
  // Assembled batches sit in Ready Material (not yet dispatched into
  // products.currentStock — see manufacturing.ts's /assemble route) but the
  // raw material they consumed has already left current_stock, so they must
  // be added here too or the total dips by that cost until dispatch.
  const readyBatchesParams = { status: "ready" as const };
  const { has: planHasMain } = usePlan();
  const { data: readyBatches } = useListReadyMaterialBatches(readyBatchesParams, {
    query: { enabled: isAdmin && planHasMain("manufacturing"), queryKey: getListReadyMaterialBatchesQueryKey(readyBatchesParams) },
  });
  const productPriceById = new Map((allProducts ?? []).map((p) => [p.id, Number(p.purchasePrice ?? 0)]));
  const totalValue =
    (allProducts ?? []).reduce((sum, p) => sum + Number(p.currentStock ?? 0) * Number(p.purchasePrice ?? 0), 0) +
    (readyBatches ?? []).reduce((sum, b) => sum + Number(b.qty ?? 0) * (productPriceById.get(b.productId) ?? 0), 0);
  const queryClient = useQueryClient();
  const { toast } = useToast();
  const deleteProduct = useDeleteProduct();

  const confirmDelete = () => {
    if (!deleteTarget) return;
    deleteProduct.mutate(
      { id: deleteTarget.id },
      {
        onSuccess: () => {
          queryClient.invalidateQueries({ queryKey: getListProductsQueryKey() });
          toast({ title: `Deleted "${deleteTarget.name}"` });
          setDeleteTarget(null);
        },
        onError: async (err: any) => {
          let desc = err?.message ?? "Server error";
          try {
            const body = err?.response ? await err.response.json() : null;
            if (body?.error) desc = String(body.error).slice(0, 300);
          } catch {}
          toast({ title: "Failed to delete product", description: desc, variant: "destructive" });
        },
      },
    );
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
        <h1 className="text-3xl font-bold tracking-tight">Inventory Management</h1>
        <div className="flex flex-col gap-2 sm:items-stretch">
          <Button
            variant="outline"
            disabled={!products?.length}
            onClick={() => printInventoryList(products ?? [], {
              companyName: (user as any)?.company?.name ?? "",
              filterLabel: [
                search.trim() ? `Search "${search.trim()}"` : "",
                typeFilter === "product" ? "Products only" : typeFilter === "service" ? "Services only" : "",
                brandFilter ? `Brand: ${brandFilter}` : "",
              ].filter(Boolean).join(" · "),
            })}
            data-testid="button-print-inventory"
          >
            <Printer className="h-4 w-4 mr-2" />
            Print
          </Button>
          <Button onClick={() => setAddOpen(true)} data-testid="button-add-product">
            <PackagePlus className="h-4 w-4 mr-2" />
            Add Product
          </Button>
          <Button variant="outline" onClick={() => setServiceOpen(true)} data-testid="button-add-service">
            <Wrench className="h-4 w-4 mr-2" />
            Add Service
          </Button>
        </div>
      </div>

      {isAdmin && (
        <Card className="max-w-xs">
          <CardContent className="p-4 flex items-center justify-between gap-3">
            <div className="min-w-0">
              <div className="text-xs text-muted-foreground">Total Inventory Value</div>
              <div className="text-xl font-bold font-mono break-all" data-testid="text-inventory-total-value">
                {showValue
                  ? `₹${totalValue.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
                  : "₹ •••••••"}
              </div>
            </div>
            <Button
              variant="ghost"
              size="icon"
              className="shrink-0"
              onClick={() => setShowValue((v) => !v)}
              data-testid="button-toggle-inventory-value"
              aria-label={showValue ? "Hide inventory value" : "Show inventory value"}
            >
              {showValue ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
            </Button>
          </CardContent>
        </Card>
      )}

      <div className="flex flex-wrap gap-4">
        <div className="relative w-full max-w-sm">
          <PackageSearch className="absolute left-2.5 top-2.5 h-4 w-4 text-muted-foreground" />
          <Input
            placeholder="Search by name, code, part no. or barcode..."
            className="pl-8"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            data-testid="input-search-inventory"
          />
        </div>
        <Select value={typeFilter} onValueChange={(v) => setTypeFilter(v as typeof typeFilter)}>
          <SelectTrigger className="w-[200px]" data-testid="select-filter-type">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="all">Products &amp; Services</SelectItem>
            <SelectItem value="product">Products only</SelectItem>
            <SelectItem value="service">Services only</SelectItem>
          </SelectContent>
        </Select>
        <Select value={brandFilter || "all"} onValueChange={(v) => setBrandFilter(v === "all" ? "" : v)}>
          <SelectTrigger className="w-[180px]" data-testid="select-filter-brand">
            <SelectValue placeholder="All Brands" />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="all">All Brands</SelectItem>
            {(brandOptions ?? []).map((b) => (
              <SelectItem key={b.id} value={b.name}>{b.name}</SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>

      <Card>
        <CardContent className="p-0">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead className="w-16">Image</TableHead>
                <TableHead>Code</TableHead>
                <TableHead>Name</TableHead>
                <TableHead>Brand</TableHead>
                <TableHead>Stock</TableHead>
                <TableHead>Pricing (W / R)</TableHead>
                <TableHead>Status</TableHead>
                <TableHead className="w-36 text-right">Actions</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {isLoading ? (
                <TableRow>
                  <TableCell colSpan={8} className="text-center py-8">
                    <Loader2 className="w-5 h-5 animate-spin mx-auto text-muted-foreground" />
                  </TableCell>
                </TableRow>
              ) : products?.length === 0 ? (
                <TableRow>
                  <TableCell colSpan={8} className="text-center py-8 text-muted-foreground">{typeFilter === "service" ? "No services yet — use Add Service." : "No products found."}</TableCell>
                </TableRow>
              ) : (
                products?.map((product) => (
                  <TableRow key={product.id} data-testid={`row-product-${product.id}`}>
                    <TableCell>
                      {isService(product) ? (
                        <div className="w-10 h-10 rounded border bg-primary/10 flex items-center justify-center" title="Service">
                          <Wrench className="w-4 h-4 text-primary" />
                        </div>
                      ) : product.imageUrl ? (
                        <img
                          src={product.imageUrl}
                          alt={product.name}
                          className="w-10 h-10 object-contain rounded border bg-muted"
                        />
                      ) : (
                        <div className="w-10 h-10 rounded border bg-muted flex items-center justify-center">
                          <ImageIcon className="w-4 h-4 text-muted-foreground/40" />
                        </div>
                      )}
                    </TableCell>
                    <TableCell className="font-mono text-xs">
                      {product.itemCode}
                      {product.partNo && <div className="text-[10px] text-muted-foreground" data-testid={`text-part-no-${product.id}`}>Part: {product.partNo}</div>}
                      {product.barcode && <div className="text-[10px] text-muted-foreground flex items-center gap-0.5"><ScanBarcode className="w-3 h-3" />{product.barcode}</div>}
                    </TableCell>
                    <TableCell className="font-medium">
                      {product.name}
                      {isService(product) && (
                        <div className="text-xs text-muted-foreground font-normal" data-testid={`text-service-sac-${product.id}`}>
                          Service{product.hsnCode ? ` · SAC ${product.hsnCode}` : ""}
                        </div>
                      )}
                    </TableCell>
                    <TableCell>
                      <Badge variant="outline">{product.brand}</Badge>
                    </TableCell>
                    <TableCell>
                      {isService(product) ? (
                        <span className="text-muted-foreground text-sm" title="A service has no stock">— per {product.unit}</span>
                      ) : (
                        <span className={product.currentStock <= (product.minStockThreshold || 0) ? "text-destructive font-bold" : ""}>
                          {product.currentStock} {product.unit}
                        </span>
                      )}
                    </TableCell>
                    <TableCell className="text-sm">
                      ₹{product.wholesalePrice} / ₹{product.retailPrice}
                    </TableCell>
                    <TableCell>
                      <div className="flex flex-wrap gap-1">
                        {product.notForSale ? (
                          <Badge variant="secondary">Internal</Badge>
                        ) : (
                          <Badge className="bg-green-600 text-white border-transparent hover:bg-green-700">Active</Badge>
                        )}
                        {product.addForManufacturing && (
                          <Badge variant="outline" className="border-amber-500 text-amber-700 dark:text-amber-400">Mfg</Badge>
                        )}
                      </div>
                    </TableCell>
                    <TableCell className="text-right">
                      <div className="flex justify-end gap-1">
                        <Button
                          size="icon" variant="ghost" className="h-8 w-8"
                          onClick={() => setBillsProduct(product)}
                          data-testid={`button-view-bills-${product.id}`}
                          title="View bills"
                        >
                          <Receipt className="w-4 h-4" />
                        </Button>
                        <Button
                          size="icon" variant="ghost" className="h-8 w-8"
                          onClick={() => (isService(product) ? setEditService(product) : setEditProduct(product))}
                          data-testid={`button-edit-${product.id}`}
                          title={isService(product) ? "Edit service" : "Edit product"}
                        >
                          <Pencil className="w-4 h-4" />
                        </Button>
                        <Button
                          size="icon" variant="ghost"
                          className="h-8 w-8 text-muted-foreground hover:text-destructive"
                          onClick={() => setDeleteTarget(product)}
                          data-testid={`button-delete-${product.id}`}
                          title="Delete product"
                        >
                          <Trash2 className="w-4 h-4" />
                        </Button>
                      </div>
                    </TableCell>
                  </TableRow>
                ))
              )}
            </TableBody>
          </Table>
        </CardContent>
      </Card>

      <ProductDialog open={addOpen} onOpenChange={setAddOpen} isAdmin={isAdmin} />
      <ServiceDialog open={serviceOpen} onOpenChange={setServiceOpen} />
      <ServiceDialog
        open={!!editService}
        onOpenChange={(v) => { if (!v) setEditService(null); }}
        service={editService}
      />
      <ProductDialog
        open={!!editProduct}
        onOpenChange={(v) => { if (!v) setEditProduct(null); }}
        product={editProduct}
        isAdmin={isAdmin}
      />

      <AlertDialog open={!!deleteTarget} onOpenChange={(v) => { if (!v) setDeleteTarget(null); }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete product?</AlertDialogTitle>
            <AlertDialogDescription>
              This will permanently remove <strong>{deleteTarget?.name}</strong> ({deleteTarget?.itemCode}) from your catalog.
              If the product has been used in invoices or BOMs, deletion may be blocked by the server.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              onClick={confirmDelete}
              disabled={deleteProduct.isPending}
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
            >
              {deleteProduct.isPending && <Loader2 className="w-4 h-4 mr-2 animate-spin" />}
              Delete
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <ProductBillsDialog
        open={!!billsProduct}
        onOpenChange={(v) => { if (!v) setBillsProduct(null); }}
        product={billsProduct}
      />
    </div>
  );
}


// Bills that include this product — looked up by productId (not name substring
// matching, which the Invoices page search box already offers separately) so
// two differently-named products never bleed into each other's list.
function ProductBillsDialog({
  open, onOpenChange, product,
}: {
  open: boolean;
  onOpenChange: (v: boolean) => void;
  product: any | null;
}) {
  const billsParams = { productId: product?.id };
  const { data: bills, isLoading } = useListInvoices(billsParams, {
    query: { enabled: open && !!product?.id, queryKey: getListInvoicesQueryKey(billsParams) },
  });

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-2xl max-h-[85vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Receipt className="w-4 h-4 text-primary" /> Bills for "{product?.name}"
          </DialogTitle>
        </DialogHeader>
        {isLoading ? (
          <div className="py-8 flex justify-center"><Loader2 className="w-5 h-5 animate-spin text-muted-foreground" /></div>
        ) : !bills || bills.length === 0 ? (
          <p className="text-sm text-muted-foreground py-6 text-center">No bills contain this item yet.</p>
        ) : (
          <div className="space-y-1">
            {bills.map((inv) => (
              <Link key={inv.id} href={`/invoices/${inv.id}`} onClick={() => onOpenChange(false)}>
                <div
                  className="flex items-center justify-between gap-3 rounded-md px-3 py-2 text-sm hover:bg-muted cursor-pointer border-b last:border-0"
                  data-testid={`product-bill-${inv.id}`}
                >
                  <div className="min-w-0">
                    <div className="font-medium font-mono">{inv.invoiceNo}</div>
                    <div className="text-xs text-muted-foreground truncate">
                      {inv.customerName || "Cash Sale"} · {new Date(inv.invoiceDate).toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric" })}
                    </div>
                  </div>
                  <div className="text-right shrink-0">
                    <div className="font-bold">₹{Number(inv.grandTotal).toLocaleString()}</div>
                    <Badge variant="outline" className="text-[10px] capitalize">{inv.invoiceType.replace(/_/g, " ")}</Badge>
                  </div>
                </div>
              </Link>
            ))}
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}

export type ProductForm = {
  gstPrice: string;
  nonGstPrice: string;
  name: string;
  printName: string;
  group: string;
  brand: string;
  itemCode: string;
  barcode: string;
  partNo: string;
  unit: string;
  purchasePrice: string;
  mrp: string;
  wholesalePrice: string;
  retailPrice: string;
  // Additive "Pricing Mode" feature — "direct" (default) is exactly today's
  // flat wholesalePrice/retailPrice/nonGstPrice behavior, untouched. Only
  // "mrp_based" products use the four discount-% fields below, deriving
  // customer prices from MRP at billing time instead.
  pricingMode: "direct" | "mrp_based";
  retailDiscountPct: string;
  retailNonGstDiscountPct: string;
  wholesaleDiscountPct: string;
  wholesaleNonGstDiscountPct: string;
  hsnCode: string;
  taxRate: string;
  commissionPerLiter: string;
  volumeUnit: string;
  litersPerBox: string;
  unitsPerBox: string;
  packagingUnit: string;
  openingStock: string;
  minStockThreshold: string;
  notForSale: boolean;
  addForManufacturing: boolean;
  showMrpOnInvoice: boolean;
  imageUrl: string;
};

const emptyForm: ProductForm = {
  name: "", printName: "", group: "", brand: "", itemCode: "", barcode: "", partNo: "",
  unit: "", purchasePrice: "", mrp: "", wholesalePrice: "", retailPrice: "",
  pricingMode: "direct",
  retailDiscountPct: "", retailNonGstDiscountPct: "", wholesaleDiscountPct: "", wholesaleNonGstDiscountPct: "",
  gstPrice: "", nonGstPrice: "",
  hsnCode: "", taxRate: "18", commissionPerLiter: "0", volumeUnit: "liter", litersPerBox: "", unitsPerBox: "", packagingUnit: "Box", openingStock: "0",
  minStockThreshold: "5", notForSale: false, addForManufacturing: false, showMrpOnInvoice: false, imageUrl: "",
};

// Suggests an item code from the product name's first couple of significant
// words (spec-like tokens with digits, e.g. "20W-40", are kept whole; plain
// words are abbreviated to 3 letters) plus the volume, e.g. "Vipro 20W-40
// Engine Oil" at 1 liter -> "VIP-20W-40-1L". Purely a starting suggestion —
// the user can always overwrite it, at which point auto-generation stops.
function suggestItemCode(name: string, litersPerBox: string, volumeUnit: string): string {
  const cleaned = name.toUpperCase().replace(/[^A-Z0-9\s-]/g, "");
  const words = cleaned.split(/\s+/).filter(Boolean);
  const tokens = words.slice(0, 2).map((w) => (/\d/.test(w) ? w : w.slice(0, 3)));
  const prefix = tokens.join("-");
  const vol = Number(litersPerBox);
  const volSuffix = vol > 0 ? `-${vol}${volumeUnit === "kg" ? "KG" : "L"}` : "";
  return `${prefix}${volSuffix}`;
}

// The one Add/Edit Product form — also opened from Purchases and from the
// BOM editor's "+ new material", so a product gets the same details however
// it's created. `initialValues` pre-fills a new product (e.g. the typed name,
// or raw-material defaults); `onCreated` hands the new product back.
export function ProductDialog({ open, onOpenChange, product, isAdmin, initialValues, onCreated }: {
  open: boolean;
  onOpenChange: (v: boolean) => void;
  product?: any;
  isAdmin?: boolean;
  initialValues?: Partial<ProductForm>;
  onCreated?: (created: any) => void;
}) {
  const isEdit = !!product;
  // Commission and manufacturing fields only with a package that has them.
  const { has: planHas } = usePlan();
  const [tab, setTab] = useState("details");
  const [form, setForm] = useState<ProductForm>(emptyForm);
  // Physical stock count entered by an admin on the Stock & Image tab —
  // separate from `form` since it doesn't submit with the rest of the
  // product edit; it fires its own stock-movement adjustment immediately.
  const [stockCount, setStockCount] = useState("");
  const [stockDisplay, setStockDisplay] = useState<number | null>(null);
  const createStockMovement = useCreateStockMovement();
  // Item Code auto-suggests from Name + Liters-per-unit while adding a new
  // product; stops the moment the user types into Item Code directly, and
  // is never active while editing an existing product's own saved code.
  const [itemCodeAuto, setItemCodeAuto] = useState(true);
  const [productType, setProductType] = useState<"Purchased" | "Manufactured">("Purchased");
  const [imagePreview, setImagePreview] = useState<string>("");
  // `product.imageUrl` from the API is now a lightweight cacheable URL, not
  // the raw image data (see artifacts/api-server/src/lib/product-image.ts) —
  // it can't be resubmitted as-is. This tracks whether the user actually
  // touched the photo in this session, so an unrelated edit (price, stock...)
  // doesn't overwrite the stored image with that URL string.
  const [imageChanged, setImageChanged] = useState(false);
  const [isDragging, setIsDragging] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [adjustSrc, setAdjustSrc] = useState<string>("");
  const [adjustOpen, setAdjustOpen] = useState(false);
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const createProduct = useCreateProduct();
  const updateProduct = useUpdateProduct();

  // Hydrate form when opening for edit
  useEffect(() => {
    if (open && product) {
      setForm({
        name: product.name ?? "",
        printName: product.printName ?? "",
        group: product.group ?? "",
        brand: product.brand ?? "",
        itemCode: product.itemCode ?? "",
        barcode: product.barcode ?? "",
        partNo: product.partNo ?? "",
        unit: product.unit ?? "",
        purchasePrice: product.purchasePrice != null ? String(product.purchasePrice) : "",
        mrp: product.mrp != null ? String(product.mrp) : "",
      
       gstPrice: "",
        nonGstPrice: product.nonGstPrice != null ? String(product.nonGstPrice) : "",
        wholesalePrice: product.wholesalePrice != null ? String(product.wholesalePrice) : "",
        retailPrice: product.retailPrice != null ? String(product.retailPrice) : "",
        // Every pre-existing product has no pricingMode in the database yet
        // — the API defaults it to "direct", so this always resolves to the
        // exact same flat-price behavior those products already had.
        pricingMode: product.pricingMode === "mrp_based" ? "mrp_based" : "direct",
        retailDiscountPct: product.retailDiscountPct != null ? String(product.retailDiscountPct) : "",
        retailNonGstDiscountPct: product.retailNonGstDiscountPct != null ? String(product.retailNonGstDiscountPct) : "",
        wholesaleDiscountPct: product.wholesaleDiscountPct != null ? String(product.wholesaleDiscountPct) : "",
        wholesaleNonGstDiscountPct: product.wholesaleNonGstDiscountPct != null ? String(product.wholesaleNonGstDiscountPct) : "",
        hsnCode: product.hsnCode ?? "",
        taxRate: product.taxRate != null ? String(product.taxRate) : "18",
        commissionPerLiter: product.commissionPerLiter != null ? String(product.commissionPerLiter) : "0",
        volumeUnit: product.volumeUnit ?? "liter",
        litersPerBox: product.litersPerBox != null ? String(product.litersPerBox) : "",
        unitsPerBox: product.unitsPerBox != null ? String(product.unitsPerBox) : "",
        packagingUnit: product.packagingUnit?.trim() || "Box",
        openingStock: product.openingStock != null ? String(product.openingStock) : "0",
        minStockThreshold: product.minStockThreshold != null ? String(product.minStockThreshold) : "5",
        notForSale: !!product.notForSale,
        addForManufacturing: !!product.addForManufacturing,
        showMrpOnInvoice: !!product.showMrpOnInvoice,
        // Not prefilled from product.imageUrl (that's a display URL now, not
        // resubmittable data) — stays empty until the user picks/clears a
        // photo, so an unrelated field edit doesn't overwrite the saved image.
        imageUrl: "",
      });
      setImagePreview(product.imageUrl ?? "");
      setImageChanged(false);
      setProductType(Number(product.purchasePrice) === 0 ? "Manufactured" : "Purchased");
      setTab("details");
      setItemCodeAuto(false);
      setStockCount("");
      setStockDisplay(null);
    } else if (open && !product) {
      setForm({ ...emptyForm, ...(initialValues ?? {}) });
      setImagePreview("");
      setImageChanged(false);
      setProductType("Purchased");
      setTab("details");
      setItemCodeAuto(true);
    }
  }, [open, product]);

  // Keep Item Code in sync with Name / Liters-per-unit while adding a new
  // product, until the user edits Item Code themselves (see `set` below).
  useEffect(() => {
    if (!open || product || !itemCodeAuto) return;
    setForm((prev) => ({ ...prev, itemCode: suggestItemCode(prev.name, prev.litersPerBox, prev.volumeUnit) }));
  }, [open, product, itemCodeAuto, form.name, form.litersPerBox, form.volumeUnit]);

  const set = (field: keyof ProductForm, value: any) => {
    if (field === "itemCode") setItemCodeAuto(false);
    setForm((prev) => ({ ...prev, [field]: value }));
  };

  const handleClose = () => {
    setForm(emptyForm);
    setImagePreview("");
    setImageChanged(false);
    setTab("details");
    onOpenChange(false);
  };

  const handleImageFile = (file: File) => {
    if (!file.type.startsWith("image/")) {
      toast({ title: "Invalid file", description: "Please select an image file.", variant: "destructive" });
      return;
    }
    if (file.size > 8 * 1024 * 1024) {
      toast({ title: "File too large", description: "Image must be under 8MB.", variant: "destructive" });
      return;
    }
    const reader = new FileReader();
    reader.onload = (e) => {
      const result = e.target?.result as string;
      setAdjustSrc(result);
      setAdjustOpen(true);
    };
    reader.readAsDataURL(file);
  };

  const handleDrop = (e: React.DragEvent) => {
    e.preventDefault();
    setIsDragging(false);
    const file = e.dataTransfer.files[0];
    if (file) handleImageFile(file);
  };

  const handleSave = () => {
    if (!form.name.trim() || !form.itemCode.trim() || !form.group.trim() || !form.brand.trim() || !form.unit.trim()) {
      toast({ title: "Required fields missing", description: "Name, Item Code, Group, Brand and Unit are required.", variant: "destructive" });
      setTab("details");
      return;
    }
    const isManufactured = productType === "Manufactured";
    const isMrpBased = form.pricingMode === "mrp_based";
    if (isMrpBased) {
      if (!form.mrp || (!isManufactured && !form.purchasePrice)) {
        toast({ title: "Pricing required", description: "Fill in MRP" + (isManufactured ? "." : " and Purchase Price."), variant: "destructive" });
        setTab("pricing");
        return;
      }
    } else if (form.notForSale) {
      // Not for Sale (raw materials, packaging…): never billed, so no sale
      // prices or MRP needed — only what it costs to buy.
      if (!isManufactured && !form.purchasePrice) {
        toast({ title: "Pricing required", description: "Fill in Purchase Price.", variant: "destructive" });
        setTab("pricing");
        return;
      }
    } else if (!form.retailPrice || !form.wholesalePrice || !form.mrp || (!isManufactured && !form.purchasePrice)) {
      toast({ title: "Pricing required", description: "Fill in all price fields.", variant: "destructive" });
      setTab("pricing");
      return;
    }
    if (!isManufactured && Number(form.purchasePrice) <= 0) {
      toast({ title: "Purchase price required", description: "Purchase Price must be greater than 0 for purchased products.", variant: "destructive" });
      setTab("pricing");
      return;
    }

    const payload: any = {
      name: form.name.trim(),
      printName: form.printName.trim() || undefined,
      group: form.group.trim(),
      brand: form.brand.trim(),
      itemCode: form.itemCode.trim(),
      // Empty clears it on edit (the server stores null).
      barcode: form.barcode.trim() || (isEdit ? null : undefined),
      partNo: form.partNo.trim() || (isEdit ? null : undefined),
      unit: form.unit.trim(),
      purchasePrice: isManufactured ? 0 : Number(form.purchasePrice),
      mrp: Number(form.mrp) || 0,
      // mrp_based products don't use these flat fields for billing (see
      // getBaseRate in billing.tsx) — sent as 0/omitted rather than left
      // populated with stale values from before a mode switch.
      wholesalePrice: isMrpBased ? 0 : Number(form.wholesalePrice),
      retailPrice: isMrpBased ? 0 : Number(form.retailPrice),
      nonGstPrice: isMrpBased ? undefined : (form.nonGstPrice ? Number(form.nonGstPrice) : undefined),
      pricingMode: form.pricingMode,
      retailDiscountPct: isMrpBased && form.retailDiscountPct ? Number(form.retailDiscountPct) : undefined,
      retailNonGstDiscountPct: isMrpBased && form.retailNonGstDiscountPct ? Number(form.retailNonGstDiscountPct) : undefined,
      wholesaleDiscountPct: isMrpBased && form.wholesaleDiscountPct ? Number(form.wholesaleDiscountPct) : undefined,
      wholesaleNonGstDiscountPct: isMrpBased && form.wholesaleNonGstDiscountPct ? Number(form.wholesaleNonGstDiscountPct) : undefined,
      hsnCode: form.hsnCode.trim() || undefined,
      taxRate: form.taxRate ? Number(form.taxRate) : undefined,
      commissionPerLiter: form.commissionPerLiter ? Number(form.commissionPerLiter) : 0,
      volumeUnit: form.volumeUnit || "liter",
      litersPerBox: form.litersPerBox ? Number(form.litersPerBox) : undefined,
      unitsPerBox: form.unitsPerBox ? Number(form.unitsPerBox) : undefined,
      packagingUnit: form.packagingUnit.trim() || "Box",
      minStockThreshold: form.minStockThreshold ? Number(form.minStockThreshold) : undefined,
      notForSale: form.notForSale,
      addForManufacturing: form.addForManufacturing,
      showMrpOnInvoice: form.showMrpOnInvoice,
      // On edit, only send imageUrl if the photo was actually touched this
      // session — otherwise omit it entirely so the existing stored image is
      // left alone. "" is sent as-is (not collapsed to undefined) so clearing
      // the photo actually clears it instead of silently doing nothing.
      ...(isEdit ? (imageChanged ? { imageUrl: form.imageUrl } : {}) : { imageUrl: form.imageUrl || undefined }),
    };

    const handleError = async (err: any, fallback: string) => {
      let desc = err?.message ?? "Server error";
      try {
        const body = err?.response ? await err.response.json() : null;
        if (body?.error) desc = String(body.error).slice(0, 300);
      } catch {}
      toast({ title: fallback, description: desc, variant: "destructive" });
    };

    if (isEdit) {
      updateProduct.mutate(
        { id: product.id, data: payload },
        {
          onSuccess: (updated) => {
            queryClient.invalidateQueries({ queryKey: getListProductsQueryKey() });
            toast({ title: `Updated "${updated.name}"` });
            handleClose();
          },
          onError: (err) => handleError(err, "Failed to update product"),
        },
      );
    } else {
      createProduct.mutate(
        { data: { ...payload, openingStock: form.openingStock ? Number(form.openingStock) : 0 } },
        {
          onSuccess: (created) => {
            queryClient.invalidateQueries({ queryKey: getListProductsQueryKey() });
            toast({ title: `Product "${created.name}" added successfully` });
            onCreated?.(created);
            handleClose();
          },
          onError: (err) => handleError(err, "Failed to create product"),
        },
      );
    }
  };

  const handleStockUpdate = () => {
    if (!product) return;
    const counted = Number(stockCount);
    if (stockCount.trim() === "" || Number.isNaN(counted) || counted < 0) {
      toast({ title: "Enter a valid count", variant: "destructive" });
      return;
    }
    const current = stockDisplay ?? Number(product.currentStock ?? 0);
    const delta = counted - current;
    if (delta === 0) {
      toast({ title: "No change", description: "Counted quantity matches current stock." });
      setStockCount("");
      return;
    }
    createStockMovement.mutate(
      { id: product.id, data: { type: "adjustment", quantity: delta, reason: "Physical stock check" } },
      {
        onSuccess: () => {
          queryClient.invalidateQueries({ queryKey: getListProductsQueryKey() });
          queryClient.invalidateQueries({ queryKey: getGetProductStockMovementsQueryKey(product.id) });
          setStockDisplay(counted);
          setStockCount("");
          toast({ title: "Stock updated", description: `${current} → ${counted} (${delta > 0 ? "+" : ""}${delta})` });
        },
        onError: async (err: any) => {
          let desc = err?.message ?? "Server error";
          try {
            const body = err?.response ? await err.response.json() : null;
            if (body?.error) desc = String(body.error).slice(0, 300);
          } catch {}
          toast({ title: "Failed to update stock", description: desc, variant: "destructive" });
        },
      },
    );
  };

  return (
    <Dialog open={open} onOpenChange={handleClose}>
      <DialogContent className="max-w-2xl max-h-[92vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            {isEdit ? <Pencil className="w-5 h-5 text-primary" /> : <PackagePlus className="w-5 h-5 text-primary" />}
            {isEdit ? `Edit Product — ${product?.name ?? ""}` : "Add New Product"}
          </DialogTitle>
        </DialogHeader>

        <Tabs value={tab} onValueChange={setTab} className="w-full">
          <TabsList className="flex flex-wrap h-auto justify-start gap-1">
            <TabsTrigger value="details">Details</TabsTrigger>
            <TabsTrigger value="pricing">Pricing & Tax</TabsTrigger>
            <TabsTrigger value="stock">Stock & Image</TabsTrigger>
          </TabsList>

          {/* ── Tab 1: Details ── */}
          <TabsContent value="details" className="space-y-4 pt-4">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div className="sm:col-span-2 space-y-1.5">
                <Label>Product Name *</Label>
                <Input
                  value={form.name}
                  onChange={(e) => set("name", e.target.value)}
                  placeholder="e.g. Vipro 20W-40 Engine Oil 1L"
                  data-testid="input-product-name"
                />
              </div>
              <div className="space-y-1.5">
                <Label>Print Name <span className="text-muted-foreground text-xs">(on invoice)</span></Label>
                <Input
                  value={form.printName}
                  onChange={(e) => set("printName", e.target.value)}
                  placeholder="Shorter name for print"
                />
              </div>
              <div className="space-y-1.5">
                <div className="flex items-center justify-between">
                  <Label>Item Code *</Label>
                  {!isEdit && !itemCodeAuto && (
                    <button
                      type="button"
                      className="flex items-center gap-1 text-xs text-primary hover:underline"
                      onClick={() => setItemCodeAuto(true)}
                      data-testid="button-auto-item-code"
                    >
                      <Wand2 className="w-3 h-3" /> Auto-generate
                    </button>
                  )}
                </div>
                <Input
                  value={form.itemCode}
                  onChange={(e) => set("itemCode", e.target.value)}
                  placeholder="e.g. VIP-20W40-1L"
                  data-testid="input-item-code"
                />
                {!isEdit && itemCodeAuto && (
                  <p className="text-[11px] text-muted-foreground">Auto-generated from Name + Liters per unit — edit to override.</p>
                )}
              </div>
              <div className="space-y-1.5">
                <Label className="flex items-center gap-1.5">
                  <ScanBarcode className="w-3.5 h-3.5" />Barcode <span className="text-muted-foreground text-xs font-normal">(optional)</span>
                </Label>
                <Input
                  value={form.barcode}
                  onChange={(e) => set("barcode", e.target.value)}
                  // A scanner types the code and presses Enter — keep that
                  // Enter from submitting the form.
                  onKeyDown={(e) => { if (e.key === "Enter") e.preventDefault(); }}
                  placeholder="Scan or type the barcode"
                  className="font-mono"
                  autoComplete="off"
                  data-testid="input-barcode"
                />
              </div>
              <div className="space-y-1.5">
                <Label>Part No. <span className="text-muted-foreground text-xs font-normal">(optional)</span></Label>
                <Input
                  value={form.partNo}
                  onChange={(e) => set("partNo", e.target.value)}
                  placeholder="e.g. 15400-PLM-A02"
                  className="font-mono"
                  autoComplete="off"
                  data-testid="input-part-no"
                />
              </div>
              <div className="space-y-1.5">
                <Label>Brand *</Label>
                <BrandCombobox value={form.brand} onChange={(v) => set("brand", v)} />
              </div>
              <div className="space-y-1.5">
                <Label>Group / Category *</Label>
                <Input
                  value={form.group}
                  onChange={(e) => set("group", e.target.value)}
                  placeholder="e.g. Engine Oil"
                  data-testid="input-group"
                />
              </div>
              <div className="space-y-1.5">
                <Label>Unit *</Label>
                <Input
                  value={form.unit}
                  onChange={(e) => set("unit", e.target.value)}
                  placeholder="e.g. Ltr, Box, Pcs"
                  data-testid="input-unit"
                />
              </div>
              <div className="space-y-1.5">
                <div className="flex items-center justify-between">
                  <Label>{form.volumeUnit === "kg" ? "Kgs" : "Liters"} per {form.unit?.trim() ? form.unit.trim() : "Unit"}</Label>
                  <Select value={form.volumeUnit} onValueChange={(v) => set("volumeUnit", v)}>
                    <SelectTrigger className="h-6 text-xs w-20 px-2">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="liter">Liter</SelectItem>
                      <SelectItem value="kg">Kg</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
                <Input
                  type="number"
                  min={0}
                  value={form.litersPerBox}
                  onChange={(e) => set("litersPerBox", e.target.value)}
                  placeholder={form.volumeUnit === "kg" ? "Kg multiplier" : "Volume multiplier"}
                />
              </div>
              <div className="space-y-1.5">
                <Label>1 {form.packagingUnit?.trim() || "Box"} = ___ {form.unit?.trim() || "Units"}</Label>
                <div className="flex gap-2">
                  <PackagingUnitCombobox value={form.packagingUnit} onChange={(v) => set("packagingUnit", v)} />
                  <Input
                    type="number"
                    min={0}
                    step="0.001"
                    className="flex-1"
                    value={form.unitsPerBox}
                    onChange={(e) => set("unitsPerBox", e.target.value)}
                    placeholder="e.g. 12"
                    data-testid="input-units-per-box"
                  />
                </div>
                <p className="text-[11px] text-muted-foreground">
                  Used on invoice to show {(form.packagingUnit?.trim() || "Box").toUpperCase()} = Qty / this value.
                </p>
              </div>
            </div>
            <div className="flex justify-end pt-2">
              <Button type="button" onClick={() => setTab("pricing")}>
                Next — Pricing <ChevronRight className="w-4 h-4 ml-1" />
              </Button>
            </div>
          </TabsContent>

          {/* ── Tab 2: Pricing ── */}
          <TabsContent value="pricing" className="space-y-4 pt-4">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div className="space-y-1.5">
                <Label>Product Type</Label>
                <Select
                  value={productType}
                  onValueChange={(v) => setProductType(v as "Purchased" | "Manufactured")}
                >
                  <SelectTrigger data-testid="select-product-type">
                    <SelectValue placeholder="Select type" />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="Purchased">Purchased</SelectItem>
                    <SelectItem value="Manufactured">Manufactured</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              {productType === "Purchased" && (
                <div className="space-y-1.5">
                  <Label>Purchase Price (₹) *</Label>
                  <Input
                    type="number" min={0}
                    value={form.purchasePrice}
                    onChange={(e) => set("purchasePrice", e.target.value)}
                    placeholder="0.00"
                    data-testid="input-purchase-price"
                  />
                </div>
              )}
              <div className="space-y-1.5">
                <Label>MRP (₹){form.notForSale ? "" : " *"}</Label>
                <Input
                  type="number" min={0}
                  value={form.mrp}
                  onChange={(e) => set("mrp", e.target.value)}
                  placeholder="0.00"
                  data-testid="input-mrp"
                />
                <label className="flex items-center gap-2 text-xs cursor-pointer pt-0.5">
                  <Checkbox
                    checked={form.showMrpOnInvoice}
                    onCheckedChange={(v) => set("showMrpOnInvoice", v === true)}
                    data-testid="checkbox-show-mrp"
                  />
                  Show MRP on invoice print
                </label>
              </div>
            </div>
            <div className="rounded-lg border bg-muted/30 p-4 space-y-3">
              <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2">
                <p className="text-sm font-medium">Selling Prices</p>
                <div className="flex items-center gap-2">
                  <Label className="text-xs text-muted-foreground shrink-0">Pricing Mode</Label>
                  <Select
                    value={form.pricingMode}
                    onValueChange={(v) => set("pricingMode", v as "direct" | "mrp_based")}
                  >
                    <SelectTrigger className="w-40" data-testid="select-pricing-mode">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="direct">Direct Rate</SelectItem>
                      <SelectItem value="mrp_based">MRP Based</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
              </div>

              {form.pricingMode === "direct" ? (
                <>
                  {/* GST Price calculator */}
                  <div className="rounded-md bg-blue-50 dark:bg-blue-950/30 border border-blue-200 dark:border-blue-800 p-3 space-y-2">
                    <p className="text-xs font-medium text-blue-700 dark:text-blue-400">
                      GST Price → Auto-calculate Wholesale Price
                    </p>
                    <div className="flex flex-col sm:flex-row sm:items-end gap-2">
                      <div className="flex-1 min-w-0 space-y-1">
                        <Label className="text-xs">GST Price / Market Rate (₹)</Label>
                        <Input
                          type="number" min={0}
                          value={form.gstPrice}
                          onChange={(e) => {
                            const gstPrice = Number(e.target.value);
                            const taxRate = Number(form.taxRate) || 0;
                            const wholesale = taxRate > 0
                              ? gstPrice / (1 + taxRate / 100)
                              : gstPrice;
                            set("gstPrice", e.target.value);
                            set("wholesalePrice", wholesale > 0 ? wholesale.toFixed(2) : "");
                          }}
                          placeholder="e.g. 105"
                        />
                      </div>
                      <div className="text-xs text-muted-foreground sm:pb-2 text-center sm:text-left">
                        ÷ (1 + {form.taxRate || 0}%) =
                      </div>
                      <div className="flex-1 min-w-0 space-y-1">
                        <Label className="text-xs">Base Wholesale Price (₹)</Label>
                        <Input
                          type="number"
                          value={form.wholesalePrice}
                          readOnly
                          className="bg-muted"
                          placeholder="Auto-calculated"
                        />
                      </div>
                    </div>
                    {form.gstPrice && form.wholesalePrice && (
                      <p className="text-xs text-blue-600 dark:text-blue-400">
                        GST ({form.taxRate}%) = ₹{(Number(form.gstPrice) - Number(form.wholesalePrice)).toFixed(2)} |
                        Total bill = ₹{Number(form.gstPrice).toFixed(2)}
                      </p>
                    )}
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                    <div className="space-y-1.5">
                      <Label>Wholesale Price (₹){form.notForSale ? "" : " *"}</Label>
                      <Input
                        type="number" min={0}
                        value={form.wholesalePrice}
                        onChange={(e) => {
                          set("wholesalePrice", e.target.value);
                          set("gstPrice", ""); // clear gst price if manually edited
                        }}
                        placeholder="0.00"
                        data-testid="input-wholesale-price"
                      />
                    </div>
                    <div className="space-y-1.5">
                      <Label>Retail Price (₹){form.notForSale ? "" : " *"}</Label>
                      <Input
                        type="number" min={0}
                        value={form.retailPrice}
                        onChange={(e) => set("retailPrice", e.target.value)}
                        placeholder="0.00"
                        data-testid="input-retail-price"
                      />
                    </div>
                    <div className="space-y-1.5">
                      <Label>Non-GST Price (₹) <span className="text-xs text-muted-foreground">(for non-GST invoices)</span></Label>
                      <Input
                        type="number" min={0}
                        value={form.nonGstPrice}
                        onChange={(e) => set("nonGstPrice", e.target.value)}
                        placeholder="Direct selling price without GST"
                        data-testid="input-non-gst-price"
                      />
                    </div>
                  </div>
                </>
              ) : (
                <div className="space-y-3">
                  <p className="text-xs text-muted-foreground">
                    Customer prices are derived from MRP (₹{form.mrp || "0"} above) minus each discount % below — left blank means 0% discount (full MRP).
                  </p>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                    <div className="space-y-1.5">
                      <Label>Retail Discount % <span className="text-xs text-muted-foreground">(GST invoices)</span></Label>
                      <Input
                        type="number" min={0} max={100}
                        value={form.retailDiscountPct}
                        onChange={(e) => set("retailDiscountPct", e.target.value)}
                        placeholder="0"
                        data-testid="input-retail-discount-pct"
                      />
                    </div>
                    <div className="space-y-1.5">
                      <Label>Retail Non-GST Discount % <span className="text-xs text-muted-foreground">(non-GST invoices)</span></Label>
                      <Input
                        type="number" min={0} max={100}
                        value={form.retailNonGstDiscountPct}
                        onChange={(e) => set("retailNonGstDiscountPct", e.target.value)}
                        placeholder="0"
                        data-testid="input-retail-non-gst-discount-pct"
                      />
                    </div>
                    <div className="space-y-1.5">
                      <Label>Wholesale Discount % <span className="text-xs text-muted-foreground">(GST invoices)</span></Label>
                      <Input
                        type="number" min={0} max={100}
                        value={form.wholesaleDiscountPct}
                        onChange={(e) => set("wholesaleDiscountPct", e.target.value)}
                        placeholder="0"
                        data-testid="input-wholesale-discount-pct"
                      />
                    </div>
                    <div className="space-y-1.5">
                      <Label>Wholesale Non-GST Discount % <span className="text-xs text-muted-foreground">(non-GST invoices)</span></Label>
                      <Input
                        type="number" min={0} max={100}
                        value={form.wholesaleNonGstDiscountPct}
                        onChange={(e) => set("wholesaleNonGstDiscountPct", e.target.value)}
                        placeholder="0"
                        data-testid="input-wholesale-non-gst-discount-pct"
                      />
                    </div>
                  </div>
                </div>
              )}
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div className="space-y-1.5">
                <Label>HSN Code</Label>
                <Input
                  value={form.hsnCode}
                  onChange={(e) => set("hsnCode", e.target.value)}
                  placeholder="e.g. 27101980"
                />
              </div>
              <div className="space-y-1.5">
                <Label>GST Rate (%)</Label>
                <Select
                  value={form.taxRate}
                  onValueChange={(v) => set("taxRate", v)}
                >
                  <SelectTrigger data-testid="select-tax-rate">
                    <SelectValue placeholder="Select GST rate" />
                  </SelectTrigger>
                  <SelectContent>
                    {["0", "5", "12", "18", "28"].map((rate) => (
                      <SelectItem key={rate} value={rate}>{rate}%</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              {planHas("commission") && (
              <div className="space-y-1.5">
                <Label>Commission per {form.volumeUnit === "kg" ? "Kg" : "Liter"} (₹)</Label>
                <Input
                  type="number" min={0} step="0.01"
                  value={form.commissionPerLiter}
                  onChange={(e) => set("commissionPerLiter", e.target.value)}
                  placeholder="0.00"
                  data-testid="input-commission-per-liter"
                />
              </div>
              )}
            </div>
            <div className="flex justify-between pt-2">
              <Button type="button" variant="outline" onClick={() => setTab("details")}>Back</Button>
              <Button type="button" onClick={() => setTab("stock")}>
                Next — Stock & Image <ChevronRight className="w-4 h-4 ml-1" />
              </Button>
            </div>
          </TabsContent>

          {/* ── Tab 3: Stock & Image ── */}
          <TabsContent value="stock" className="space-y-4 pt-4">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div className="space-y-1.5">
                <Label>
                  {isEdit ? "Current Stock" : "Opening Stock"}
                  {isEdit && !isAdmin && <span className="ml-2 text-xs text-muted-foreground">(read-only — use stock movements)</span>}
                </Label>
                <Input
                  type="number" min={0}
                  value={isEdit ? String(stockDisplay ?? product?.currentStock ?? 0) : form.openingStock}
                  onChange={(e) => set("openingStock", e.target.value)}
                  placeholder="0"
                  disabled={isEdit}
                  data-testid="input-opening-stock"
                />
                {isEdit && isAdmin && (
                  <div className="flex items-center gap-2 pt-1">
                    <Input
                      type="number" min={0}
                      className="w-32"
                      placeholder="Physical count"
                      value={stockCount}
                      onChange={(e) => setStockCount(e.target.value)}
                      data-testid="input-stock-physical-count"
                    />
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      onClick={handleStockUpdate}
                      disabled={createStockMovement.isPending || stockCount.trim() === ""}
                      data-testid="button-update-stock-count"
                    >
                      {createStockMovement.isPending && <Loader2 className="w-3.5 h-3.5 mr-1.5 animate-spin" />}
                      Update Stock
                    </Button>
                  </div>
                )}
              </div>
              <div className="space-y-1.5">
                <Label>Low Stock Alert Level</Label>
                <Input
                  type="number" min={0}
                  value={form.minStockThreshold}
                  onChange={(e) => set("minStockThreshold", e.target.value)}
                  placeholder="5"
                />
              </div>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
              <div className="flex items-center gap-3 rounded-lg border p-3 bg-muted/20">
                <Switch
                  id="not-for-sale"
                  checked={form.notForSale}
                  onCheckedChange={(v) => set("notForSale", v)}
                  data-testid="switch-not-for-sale"
                />
                <div>
                  <Label htmlFor="not-for-sale" className="cursor-pointer">Not for Sale</Label>
                  <p className="text-xs text-muted-foreground mt-0.5">Hide from price catalog &amp; billing</p>
                </div>
              </div>
              {planHas("manufacturing") && (
              <div className="flex items-center gap-3 rounded-lg border p-3 bg-muted/20">
                <Switch
                  id="add-for-mfg"
                  checked={form.addForManufacturing}
                  onCheckedChange={(v) => set("addForManufacturing", v)}
                  data-testid="switch-add-for-mfg"
                />
                <div>
                  <Label htmlFor="add-for-mfg" className="cursor-pointer">Add for Manufacturing</Label>
                  <p className="text-xs text-muted-foreground mt-0.5">Show in Manufacturing &amp; allow recipes (BOM)</p>
                </div>
              </div>
              )}
            </div>

            <ImageAdjustDialog
              open={adjustOpen}
              onOpenChange={setAdjustOpen}
              src={adjustSrc}
              onConfirm={(dataUrl) => {
                setImagePreview(dataUrl);
                set("imageUrl", dataUrl);
                setImageChanged(true);
              }}
            />

            {/* ── Image Uploader ── */}
            <div className="space-y-2">
              <Label>Product Image</Label>
              <input
                ref={fileInputRef}
                type="file"
                accept="image/*"
                className="hidden"
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  if (file) handleImageFile(file);
                  e.target.value = "";
                }}
                data-testid="input-image-file"
              />

              {imagePreview ? (
                <div className="relative w-full rounded-lg border overflow-hidden bg-muted/30 flex flex-col sm:flex-row items-center sm:items-center gap-3 sm:gap-4 p-3">
                  <img
                    src={imagePreview}
                    alt="Product preview"
                    className="w-24 h-24 object-contain rounded border bg-white shrink-0"
                  />
                  <div className="flex-1 min-w-0 w-full text-center sm:text-left">
                    <p className="text-sm font-medium">Image selected</p>
                    <p className="text-xs text-muted-foreground mt-0.5">Click to replace or remove</p>
                    <div className="flex flex-wrap justify-center sm:justify-start gap-2 mt-2">
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        onClick={() => fileInputRef.current?.click()}
                      >
                        <Upload className="w-3.5 h-3.5 mr-1.5" />
                        Replace
                      </Button>
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        onClick={() => { setAdjustSrc(imagePreview); setAdjustOpen(true); }}
                        data-testid="button-adjust-image"
                      >
                        <Upload className="w-3.5 h-3.5 mr-1.5 rotate-180" />
                        Adjust
                      </Button>
                      <Button
                        type="button"
                        size="sm"
                        variant="ghost"
                        className="text-destructive hover:text-destructive"
                        onClick={() => { setImagePreview(""); set("imageUrl", ""); setImageChanged(true); }}
                        data-testid="button-remove-image"
                      >
                        <X className="w-3.5 h-3.5 mr-1.5" />
                        Remove
                      </Button>
                    </div>
                  </div>
                </div>
              ) : (
                <div
                  className={`w-full rounded-lg border-2 border-dashed flex flex-col items-center justify-center py-8 gap-3 cursor-pointer transition-all
                    ${isDragging ? "border-primary bg-primary/5" : "border-border hover:border-primary/50 hover:bg-muted/30"}`}
                  onClick={() => fileInputRef.current?.click()}
                  onDragOver={(e) => { e.preventDefault(); setIsDragging(true); }}
                  onDragLeave={() => setIsDragging(false)}
                  onDrop={handleDrop}
                  data-testid="drop-zone-image"
                >
                  <div className="w-12 h-12 rounded-full bg-muted flex items-center justify-center">
                    <ImageIcon className="w-6 h-6 text-muted-foreground" />
                  </div>
                  <div className="text-center">
                    <p className="text-sm font-medium">Click to upload or drag &amp; drop</p>
                    <p className="text-xs text-muted-foreground mt-0.5">PNG, JPG, WEBP — max 2MB</p>
                  </div>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={(e) => { e.stopPropagation(); fileInputRef.current?.click(); }}
                    data-testid="button-browse-image"
                  >
                    <Upload className="w-3.5 h-3.5 mr-1.5" />
                    Browse File
                  </Button>
                </div>
              )}
            </div>

            <div className="flex justify-between pt-2">
              <Button type="button" variant="outline" onClick={() => setTab("pricing")}>Back</Button>
              <Button
                type="button"
                onClick={handleSave}
                disabled={createProduct.isPending || updateProduct.isPending}
                data-testid="button-save-product"
              >
                {(createProduct.isPending || updateProduct.isPending) ? (
                  <Loader2 className="w-4 h-4 mr-2 animate-spin" />
                ) : isEdit ? (
                  <Save className="w-4 h-4 mr-2" />
                ) : (
                  <PackagePlus className="w-4 h-4 mr-2" />
                )}
                {isEdit ? "Save Changes" : "Save Product"}
              </Button>
            </div>
          </TabsContent>
        </Tabs>
      </DialogContent>
    </Dialog>
  );
}
