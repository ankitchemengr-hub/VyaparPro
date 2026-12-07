import React, { useState, useEffect } from "react";
import { useAuth } from "@/contexts/use-auth";
import { useLocation } from "wouter";
import { Card, CardContent } from "@/components/ui/card";
import {
  useListInvoices,
  useDeleteInvoice,
  useListUsers,
  getListInvoicesQueryKey,
  getListUsersQueryKey,
} from "@workspace/api-client-react";
import { RecordPaymentDialog } from "@/components/record-payment-dialog";
import { InvoiceReceiptDialog } from "@/components/invoice-receipt-dialog";
import { BillAge } from "@/components/bill-age";
import { ConvertQuotationDialog } from "@/components/convert-quotation-dialog";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Label } from "@/components/ui/label";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent,
  AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { useToast } from "@/hooks/use-toast";
import { useQueryClient } from "@tanstack/react-query";
import { format, startOfMonth, startOfDay, subDays } from "date-fns";
import { Pencil, Trash2, Loader2, UserCircle2, Eye, CalendarIcon, X, IndianRupee, Filter, AlertTriangle, Plus, FileOutput, Printer, FileText, List, CheckSquare, CheckCheck } from "lucide-react";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { BulkInvoicePrint, bulkTotals, type BulkPrintMode, type BulkPrintRow } from "@/components/bulk-invoice-print";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Calendar } from "@/components/ui/calendar";
import { cn } from "@/lib/utils";

type InvoiceFilters = {
  search: string;
  type: string;
  payStatus: string;
  dateFrom: Date | undefined;
  dateTo: Date | undefined;
  createdByUserId: string;
  lossOnly: boolean;
  belowRateOnly?: boolean;
};
// Persists filters across mount/unmount of this component (e.g. viewing an
// invoice and navigating back) for the lifetime of the page session.
const filterStore = new Map<string, InvoiceFilters>();

const TYPE_LABELS: Record<string, string> = {
  gst: "GST",
  non_gst: "Non-GST",
  quotation: "Quotation",
  proforma_invoice: "Proforma",
  bill_of_supply: "Bill of Supply",
  delivery_challan: "Delivery Challan",
  sale_order: "Sale Order",
};

export default function Invoices({ initialType = "all", pageTitle }: { initialType?: string; pageTitle?: string }) {
  const { user } = useAuth();
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const [, setLocation] = useLocation();
  // Filters live in a module-level store keyed by page, not just component
  // state, so navigating to an invoice's detail page and back (which
  // unmounts/remounts this component) keeps whatever the user picked —
  // filters should only reset when "Clear filters" is clicked.
  const storeKey = pageTitle ?? "invoices";
  const saved = filterStore.get(storeKey);
  const [search, setSearch] = useState(saved?.search ?? "");
  const [type, setType] = useState<string>(saved?.type ?? initialType);
  const [payStatus, setPayStatus] = useState<string>(saved?.payStatus ?? "all");
  const [dateFrom, setDateFrom] = useState<Date | undefined>(saved?.dateFrom);
  const [dateTo, setDateTo] = useState<Date | undefined>(saved?.dateTo);
  const [createdByUserId, setCreatedByUserId] = useState<string>(saved?.createdByUserId ?? "all");
  // Admin: only invoices with items sold below cost.
  const [lossOnly, setLossOnly] = useState<boolean>(saved?.lossOnly ?? false);
  // Admin: only invoices a non-admin billed below the price-list rate.
  const [belowRateOnly, setBelowRateOnly] = useState<boolean>(saved?.belowRateOnly ?? false);
  const [deleting, setDeleting] = useState<{ id: number; invoiceNo: string; invoiceType: string } | null>(null);
  // Tick boxes: pick several bills → totals, print, delete.
  const [selected, setSelected] = useState<Set<number>>(() => new Set());
  // Tick boxes show only after "Select" is pressed.
  const [selectMode, setSelectMode] = useState(false);
  const [printChoiceOpen, setPrintChoiceOpen] = useState(false);
  const [printJob, setPrintJob] = useState<{ mode: BulkPrintMode; rows: BulkPrintRow[] } | null>(null);
  const [bulkDeleteOpen, setBulkDeleteOpen] = useState(false);
  const [bulkDeleting, setBulkDeleting] = useState(false);

  useEffect(() => {
    filterStore.set(storeKey, { search, type, payStatus, dateFrom, dateTo, createdByUserId, lossOnly, belowRateOnly });
  }, [storeKey, search, type, payStatus, dateFrom, dateTo, createdByUserId, lossOnly, belowRateOnly]);

  const isSalesman = user?.role === "salesman";
  const isAdmin = user?.role === "admin";
  // Party's whole Khatabook balance beside each bill — same roles as Khatabook.
  const showPartyBalance = isAdmin || user?.role === "accountant";
  const isStore = user?.role === "store";

  const { data: staffUsers } = useListUsers({ query: { enabled: isAdmin, queryKey: getListUsersQueryKey() } });

  const applyPreset = (preset: "today" | "7d" | "30d" | "mtd") => {
    const today = startOfDay(new Date());
    if (preset === "today") { setDateFrom(today); setDateTo(today); }
    else if (preset === "7d") { setDateFrom(subDays(today, 6)); setDateTo(today); }
    else if (preset === "30d") { setDateFrom(subDays(today, 29)); setDateTo(today); }
    else if (preset === "mtd") { setDateFrom(startOfMonth(today)); setDateTo(today); }
  };

  const clearFilters = () => {
    setSearch(""); setType(initialType); setPayStatus("all");
    setDateFrom(undefined); setDateTo(undefined); setCreatedByUserId("all"); setLossOnly(false); setBelowRateOnly(false);
  };

  const hasFilters = !!search || type !== initialType || payStatus !== "all" || !!dateFrom || !!dateTo || createdByUserId !== "all" || lossOnly || belowRateOnly;

  // Salesman scoping is enforced server-side from their session entity — no need
  // (and incorrect) to send user.id here, which is the user-account id, not the
  // entity id referenced by invoices.salesman_id.
  const { data: invoices, isLoading } = useListInvoices({
    search: search || undefined,
    type: type !== "all" ? (type as any) : undefined,
    status: payStatus === "cancelled" ? "cancelled" : undefined,
    dateFrom: dateFrom ? format(dateFrom, "yyyy-MM-dd") : undefined,
    dateTo: dateTo ? format(dateTo, "yyyy-MM-dd") : undefined,
    createdByUserId: createdByUserId !== "all" ? Number(createdByUserId) : undefined,
    // Not in the generated params type; the URL builder passes it through.
    ...(isAdmin && belowRateOnly ? { belowRate: "1" } : {}),
  } as any);

  const deleteInvoice = useDeleteInvoice();

  const [payingInvoice, setPayingInvoice] = useState<{
    id: number; invoiceNo: string; customerId: number | null; balanceDue: number; grandTotal: number; customerName: string | null;
  } | null>(null);
  const [viewingReceiptInvoiceId, setViewingReceiptInvoiceId] = useState<number | null>(null);
  const [convertingQuotation, setConvertingQuotation] = useState<{ id: number; invoiceNo: string } | null>(null);

  const noPayTypes = new Set(["quotation", "proforma_invoice", "sale_order", "delivery_challan"]);
  const getPayStatus = (inv: any): string => {
    if (inv.status === "cancelled") return "cancelled";
    if (noPayTypes.has(inv.invoiceType)) return "na";
    const paid = Number(inv.amountPaid ?? 0);
    const due = Number(inv.balanceDue ?? 0);
    const total = Number(inv.grandTotal ?? 0);
    if (total > 0 && due <= 0) return "paid";
    if (paid > 0) return "partial";
    return "not_paid";
  };
  // Admin only: number of lines on this sale sold below cost (server-computed
  // from the cost snapshotted at billing time). Absent for other roles.
  const lossItems = (inv: any): number => (isAdmin ? Number(inv.lossItemCount ?? 0) : 0);
  // Quotations live only under the Quotations menu, never in the Invoices list.
  const isQuotationsPage = initialType === "quotation";
  const payFiltered = (invoices ?? []).filter((inv) => {
    if (!isQuotationsPage && (inv.invoiceType as string) === "quotation") return false;
    if (payStatus === "all" || payStatus === "cancelled") return true;
    return getPayStatus(inv) === payStatus;
  });
  const lossInvoiceCount = payFiltered.filter((inv) => lossItems(inv) > 0).length;
  const displayedInvoices = lossOnly ? payFiltered.filter((inv) => lossItems(inv) > 0) : payFiltered;

  // Only ticked bills still in the list count (a filter change hides the rest).
  const selectedRows: BulkPrintRow[] = displayedInvoices
    .filter((inv) => selected.has(inv.id))
    .map((inv: any) => ({
      id: inv.id,
      invoiceNo: String(inv.invoiceNo),
      invoiceDate: inv.invoiceDate,
      invoiceType: inv.invoiceType,
      customerName: inv.customerName ?? null,
      grandTotal: Number(inv.grandTotal ?? 0),
      amountPaid: noPayTypes.has(inv.invoiceType) ? 0 : Number(inv.amountPaid ?? 0),
      balanceDue: noPayTypes.has(inv.invoiceType) ? 0 : Number(inv.balanceDue ?? 0),
      status: inv.status,
    }));
  const selTotals = bulkTotals(selectedRows);
  const allShownSelected = displayedInvoices.length > 0 && displayedInvoices.every((inv) => selected.has(inv.id));
  const someShownSelected = selectedRows.length > 0 && !allShownSelected;
  const toggleOne = (id: number, on: boolean) =>
    setSelected((prev) => {
      const next = new Set(prev);
      if (on) next.add(id); else next.delete(id);
      return next;
    });
  const toggleAllShown = (on: boolean) =>
    setSelected((prev) => {
      const next = new Set(prev);
      displayedInvoices.forEach((inv) => (on ? next.add(inv.id) : next.delete(inv.id)));
      return next;
    });
  const clearSelection = () => setSelected(new Set());
  // A new filter / search starts a fresh selection, so only bills in the
  // current result can ever be ticked (no hidden ticks from an older filter).
  useEffect(() => {
    setSelected(new Set());
  }, [search, type, payStatus, dateFrom, dateTo, createdByUserId, lossOnly, belowRateOnly]);
  const exitSelectMode = () => { clearSelection(); setSelectMode(false); };
  const colCount = (isAdmin ? 10 : 8) + (showPartyBalance ? 1 : 0) + (selectMode ? 1 : 0);
  const startPrint = (mode: BulkPrintMode) => {
    setPrintChoiceOpen(false);
    setPrintJob({ mode, rows: selectedRows });
  };
  const deletableSelected = selectedRows.filter((r) => r.status !== "cancelled");

  const handleBulkDelete = async () => {
    setBulkDeleting(true);
    let ok = 0;
    const failed: string[] = [];
    for (const r of deletableSelected) {
      try {
        await deleteInvoice.mutateAsync({ id: r.id });
        ok++;
      } catch {
        failed.push(r.invoiceNo);
      }
    }
    queryClient.invalidateQueries({ queryKey: getListInvoicesQueryKey() });
    setBulkDeleting(false);
    setBulkDeleteOpen(false);
    clearSelection();
    toast({
      title: `${ok} bill${ok === 1 ? "" : "s"} moved to Recycle Bin`,
      description: failed.length
        ? `Could not delete: ${failed.slice(0, 10).join(", ")}${failed.length > 10 ? "…" : ""}`
        : "Inventory was not changed. They can be restored or permanently deleted from the Recycle Bin.",
      variant: failed.length ? "destructive" : undefined,
    });
  };

  const handleConfirmDelete = () => {
    if (!deleting) return;
    deleteInvoice.mutate(
      { id: deleting.id },
      {
        onSuccess: () => {
          queryClient.invalidateQueries({ queryKey: getListInvoicesQueryKey() });
          toast({
            title: "Moved to Recycle Bin",
            description: `${deleting.invoiceNo} removed from the list. Inventory was not changed; permanently delete it from the Recycle Bin if needed.`,
          });
          setDeleting(null);
        },
        onError: async (err: any) => {
          let msg = err?.message ?? "Delete failed";
          try { const j = await err?.response?.json?.(); if (j?.error) msg = String(j.error).slice(0, 300); } catch {}
          toast({ title: "Delete failed", description: msg, variant: "destructive" });
        },
      }
    );
  };

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between">
        <h1 className="text-3xl font-bold tracking-tight">{pageTitle ?? "Invoices"}</h1>
        {isQuotationsPage && (
          <Button onClick={() => setLocation("/billing?docType=quotation")} data-testid="button-new-quotation">
            <Plus className="w-4 h-4 mr-1.5" /> New Quotation
          </Button>
        )}
      </div>

      <Card>
        <CardContent className="p-4">
          {/* On phones the search box takes its own full-width line and the
              filter buttons / count wrap below it; from sm up it's one row. */}
          <div className="flex flex-wrap items-center gap-2">
            <Input
              placeholder="Search invoice number, customer, or item..."
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              className="basis-full h-11 text-base sm:basis-0 sm:flex-1 sm:h-9 sm:text-sm min-w-0"
              data-testid="input-invoice-search"
            />

            <Popover>
              <PopoverTrigger asChild>
                <Button variant="outline" size="icon" className="relative shrink-0" data-testid="button-open-filters">
                  <Filter className="h-4 w-4" />
                  {hasFilters && (
                    <span className="absolute -top-1 -right-1 h-2.5 w-2.5 rounded-full bg-primary" />
                  )}
                </Button>
              </PopoverTrigger>
              <PopoverContent className="w-80 space-y-4" align="end">
                {!isQuotationsPage && <div className="space-y-1.5">
                  <Label className="text-xs">Invoice Type</Label>
                  <Select value={type} onValueChange={setType}>
                    <SelectTrigger className="w-full" data-testid="select-invoice-type">
                      <SelectValue placeholder="Invoice Type" />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="all">All Types</SelectItem>
                      <SelectItem value="gst">GST</SelectItem>
                      <SelectItem value="non_gst">Non-GST</SelectItem>
                      <SelectItem value="proforma_invoice">Proforma Invoice</SelectItem>
                      <SelectItem value="bill_of_supply">Bill of Supply</SelectItem>
                      <SelectItem value="delivery_challan">Delivery Challan</SelectItem>
                      <SelectItem value="sale_order">Sale Order</SelectItem>
                    </SelectContent>
                  </Select>
                </div>}

                <div className="space-y-1.5">
                  <Label className="text-xs">Payment Status</Label>
                  <Select value={payStatus} onValueChange={setPayStatus}>
                    <SelectTrigger className="w-full" data-testid="select-invoice-status">
                      <SelectValue placeholder="Status" />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="all">All Status</SelectItem>
                      <SelectItem value="not_paid">Not Paid</SelectItem>
                      <SelectItem value="partial">Partially Paid</SelectItem>
                      <SelectItem value="paid">Paid</SelectItem>
                      <SelectItem value="cancelled">Cancelled</SelectItem>
                    </SelectContent>
                  </Select>
                </div>

                {isAdmin && (
                  <div className="space-y-1.5">
                    <Label className="text-xs">Created By</Label>
                    <Select value={createdByUserId} onValueChange={setCreatedByUserId}>
                      <SelectTrigger className="w-full" data-testid="select-created-by">
                        <SelectValue placeholder="Anyone" />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="all">Anyone</SelectItem>
                        {(staffUsers ?? []).map((u) => (
                          <SelectItem key={u.id} value={String(u.id)}>{u.name}</SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>
                )}

                <div className="space-y-1.5">
                  <Label className="text-xs">Date Range</Label>
                  <div className="grid grid-cols-2 gap-2">
                    <Popover>
                      <PopoverTrigger asChild>
                        <Button
                          variant="outline"
                          className={cn("justify-start font-normal", !dateFrom && "text-muted-foreground")}
                          data-testid="button-date-from"
                        >
                          <CalendarIcon className="h-4 w-4 mr-2 shrink-0" />
                          <span className="truncate">{dateFrom ? format(dateFrom, "dd MMM yy") : "From"}</span>
                        </Button>
                      </PopoverTrigger>
                      <PopoverContent className="w-auto p-0" align="start">
                        <Calendar mode="single" selected={dateFrom} onSelect={setDateFrom} initialFocus />
                      </PopoverContent>
                    </Popover>

                    <Popover>
                      <PopoverTrigger asChild>
                        <Button
                          variant="outline"
                          className={cn("justify-start font-normal", !dateTo && "text-muted-foreground")}
                          data-testid="button-date-to"
                        >
                          <CalendarIcon className="h-4 w-4 mr-2 shrink-0" />
                          <span className="truncate">{dateTo ? format(dateTo, "dd MMM yy") : "To"}</span>
                        </Button>
                      </PopoverTrigger>
                      <PopoverContent className="w-auto p-0" align="start">
                        <Calendar
                          mode="single"
                          selected={dateTo}
                          onSelect={setDateTo}
                          disabled={(d) => (dateFrom ? d < dateFrom : false)}
                          initialFocus
                        />
                      </PopoverContent>
                    </Popover>
                  </div>
                  <div className="flex flex-wrap gap-1.5 pt-1">
                    <Button variant="outline" size="sm" className="h-7 text-xs" onClick={() => applyPreset("today")} data-testid="preset-today">Today</Button>
                    <Button variant="outline" size="sm" className="h-7 text-xs" onClick={() => applyPreset("7d")} data-testid="preset-7d">Last 7 days</Button>
                    <Button variant="outline" size="sm" className="h-7 text-xs" onClick={() => applyPreset("30d")} data-testid="preset-30d">Last 30 days</Button>
                    <Button variant="outline" size="sm" className="h-7 text-xs" onClick={() => applyPreset("mtd")} data-testid="preset-mtd">This month</Button>
                  </div>
                </div>

                {isAdmin && (
                  <div className="space-y-1.5">
                    <Label className="text-xs">Check bills</Label>
                    <div className="grid gap-2">
                      <Button
                        variant={lossOnly ? "destructive" : "outline"}
                        size="sm"
                        className="justify-start"
                        onClick={() => setLossOnly((v) => !v)}
                        title="Show only invoices with items sold below cost"
                        data-testid="button-loss-filter"
                      >
                        <AlertTriangle className="h-4 w-4 mr-1.5" />
                        Below cost{lossInvoiceCount > 0 ? ` (${lossInvoiceCount})` : ""}
                      </Button>
                      <Button
                        variant={belowRateOnly ? "destructive" : "outline"}
                        size="sm"
                        className="justify-start"
                        onClick={() => setBelowRateOnly((v) => !v)}
                        title="Invoices billed below the price-list rate by staff"
                        data-testid="button-filter-below-rate"
                      >
                        <AlertTriangle className="h-4 w-4 mr-1.5" /> Below rate
                      </Button>
                    </div>
                  </div>
                )}

                {hasFilters && (
                  <Button
                    variant="ghost"
                    size="sm"
                    className="w-full"
                    onClick={clearFilters}
                    data-testid="button-clear-filters"
                  >
                    <X className="h-4 w-4 mr-1" />Clear filters
                  </Button>
                )}
              </PopoverContent>
            </Popover>

            {hasFilters && (
              <Button
                variant="ghost"
                size="sm"
                className="shrink-0 h-9 px-2 text-muted-foreground"
                onClick={clearFilters}
                title="Clear all filters"
                data-testid="button-clear-filters-inline"
              >
                <X className="h-4 w-4 mr-1" />Clear
              </Button>
            )}

            <span className="shrink-0 ml-auto sm:ml-0 text-sm text-muted-foreground" data-testid="text-result-count">
              {isLoading ? "Loading…" : `${displayedInvoices.length} invoice${displayedInvoices.length === 1 ? "" : "s"}`}
            </span>
          </div>
          {/* Select: under the search bar, shows the tick boxes. */}
          <div className="mt-3 flex flex-wrap items-center gap-1.5">
            {!selectMode ? (
              <button
                type="button"
                onClick={() => setSelectMode(true)}
                className="inline-flex items-center gap-1 rounded-full bg-primary/10 px-3 py-1 text-xs font-semibold text-primary hover:bg-primary/20"
                data-testid="button-select-mode"
              >
                <CheckSquare className="h-3.5 w-3.5" /> Select
              </button>
            ) : (
              <div className="flex flex-wrap items-center gap-1.5" data-testid="bar-select-mode">
                {!allShownSelected ? (
                  <button
                    type="button"
                    onClick={() => toggleAllShown(true)}
                    disabled={displayedInvoices.length === 0}
                    className="inline-flex items-center gap-1 rounded-full bg-primary/10 px-3 py-1 text-xs font-semibold text-primary hover:bg-primary/20 disabled:opacity-50"
                    data-testid="button-select-all"
                  >
                    <CheckCheck className="h-3.5 w-3.5" /> Select all ({displayedInvoices.length})
                  </button>
                ) : null}
                {selectedRows.length > 0 && (
                  <button
                    type="button"
                    onClick={clearSelection}
                    className="inline-flex items-center gap-1 rounded-full bg-muted px-3 py-1 text-xs font-semibold text-muted-foreground hover:bg-muted/70"
                    data-testid="button-unselect-all"
                  >
                    <X className="h-3.5 w-3.5" /> Unselect all
                  </button>
                )}
                <button
                  type="button"
                  onClick={exitSelectMode}
                  className="inline-flex items-center gap-1 rounded-full border px-3 py-1 text-xs font-semibold text-muted-foreground hover:bg-muted"
                  data-testid="button-exit-select"
                >
                  Done
                </button>
              </div>
            )}
          </div>
        </CardContent>
      </Card>

      {selectMode && selectedRows.length > 0 && (
        <div
          className="sticky top-0 z-20 rounded-lg border-2 border-primary/40 bg-background p-3 shadow-md space-y-3"
          data-testid="bar-invoice-selection"
        >
          <div className="flex flex-wrap items-center gap-2">
            <span className="font-semibold" data-testid="text-selected-count">
              {selectedRows.length} selected
            </span>
            <div className="ml-auto flex gap-2">
              <Button size="sm" onClick={() => setPrintChoiceOpen(true)} data-testid="button-bulk-print">
                <Printer className="h-4 w-4 mr-1.5" />Print
              </Button>
              {isAdmin && (
                <Button
                  size="sm"
                  variant="destructive"
                  disabled={deletableSelected.length === 0}
                  onClick={() => setBulkDeleteOpen(true)}
                  data-testid="button-bulk-delete"
                >
                  <Trash2 className="h-4 w-4 mr-1.5" />Delete
                </Button>
              )}
            </div>
          </div>
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-5 text-sm">
            {[
              { label: "Bill Amount", value: selTotals.billed, cls: "bg-primary/10", id: "billed" },
              { label: "GST Bills", value: selTotals.gst, cls: "bg-muted/50", id: "gst" },
              { label: "Non-GST Bills", value: selTotals.nonGst, cls: "bg-muted/50", id: "non-gst" },
              { label: "Paid", value: selTotals.paid, cls: "bg-green-500/10", id: "paid" },
              { label: "Balance", value: selTotals.balance, cls: "bg-red-500/10", id: "balance" },
            ].map((t) => (
              <div key={t.id} className={cn("rounded-md px-3 py-2", t.cls)} data-testid={`text-selected-${t.id}`}>
                <div className="text-[11px] uppercase text-muted-foreground">{t.label}</div>
                <div className="font-bold tabular-nums">₹{t.value.toLocaleString("en-IN", { maximumFractionDigits: 2 })}</div>
              </div>
            ))}
          </div>
          {selectedRows.some((r) => r.status === "cancelled") && (
            <p className="text-xs text-muted-foreground">Cancelled bills are not added to the totals.</p>
          )}
        </div>
      )}

      <Card>
        <CardContent className="p-0">
          <Table>
            <TableHeader>
              <TableRow>
                {selectMode && (
                  <TableHead className="w-10 pr-0">
                    <Checkbox
                      checked={allShownSelected ? true : someShownSelected ? "indeterminate" : false}
                      onCheckedChange={(v) => toggleAllShown(v === true)}
                      disabled={displayedInvoices.length === 0}
                      aria-label="Select all invoices shown"
                      className="h-5 w-5"
                      data-testid="checkbox-select-all-invoices"
                    />
                  </TableHead>
                )}
                {/* Phones show the bill's short date here instead of its number. */}
                <TableHead><span className="sm:hidden">Date</span><span className="hidden sm:inline">Invoice No</span></TableHead>
                <TableHead className="hidden sm:table-cell">Date</TableHead>
                <TableHead className="hidden md:table-cell">Type</TableHead>
                <TableHead>Customer</TableHead>
                {isAdmin && <TableHead className="hidden lg:table-cell">Created By</TableHead>}
                {isAdmin && <TableHead className="hidden lg:table-cell">Salesman</TableHead>}
                <TableHead className="text-right">Total</TableHead>
                <TableHead>Status</TableHead>
                <TableHead className="whitespace-nowrap" title="Days since the bill date while unpaid">Due</TableHead>
                {showPartyBalance && <TableHead className="text-right whitespace-nowrap">Khata Bal</TableHead>}
                <TableHead className="text-right w-24 sm:w-32">Actions</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {isLoading ? (
                <TableRow>
                  <TableCell colSpan={colCount} className="text-center py-8">Loading...</TableCell>
                </TableRow>
              ) : displayedInvoices.length === 0 ? (
                <TableRow>
                  <TableCell colSpan={colCount} className="text-center py-8">No invoices found.</TableCell>
                </TableRow>
              ) : (
                displayedInvoices.map((invoice) => {
                  const bySalesman = isAdmin && !!invoice.salesmanName;
                  const loss = lossItems(invoice);
                  // Billed below the price list by staff.
                  const belowRate = isAdmin && !!(invoice as any).belowListRate;
                  return (
                  <TableRow
                    key={invoice.id}
                    data-testid={`row-invoice-${invoice.id}`}
                    className={
                      loss > 0
                        ? "bg-red-50 dark:bg-red-950/30 hover:bg-red-100 dark:hover:bg-red-950/50 border-l-4 border-l-red-600"
                        : belowRate
                          ? "bg-rose-50 dark:bg-rose-950/25 hover:bg-rose-100/70 dark:hover:bg-rose-950/40 border-l-4 border-l-rose-500"
                          : bySalesman ? "bg-amber-50/60 dark:bg-amber-950/20 hover:bg-amber-100/60 dark:hover:bg-amber-950/30 border-l-2 border-l-amber-500" : undefined
                    }
                    data-state={selectMode && selected.has(invoice.id) ? "selected" : undefined}
                    onClick={selectMode ? (e) => {
                      // In select mode a tap anywhere on the row (not a button) ticks it.
                      if ((e.target as HTMLElement).closest("button, a, input, [role=checkbox]")) return;
                      toggleOne(invoice.id, !selected.has(invoice.id));
                    } : undefined}
                  >
                    {selectMode && (
                      <TableCell className="w-10 pr-0">
                        <Checkbox
                          checked={selected.has(invoice.id)}
                          onCheckedChange={(v) => toggleOne(invoice.id, v === true)}
                          aria-label={`Select invoice ${invoice.invoiceNo}`}
                          className="h-5 w-5"
                          data-testid={`checkbox-invoice-${invoice.id}`}
                        />
                      </TableCell>
                    )}
                    <TableCell className={bySalesman ? "font-mono font-semibold italic text-amber-900 dark:text-amber-200" : "font-medium"}>
                      <span className="sm:hidden whitespace-nowrap not-italic font-sans" data-testid={`text-short-date-${invoice.id}`}>
                        {(() => {
                          const d = new Date(invoice.invoiceDate);
                          return format(d, d.getFullYear() === new Date().getFullYear() ? "dd MMM" : "dd MMM yy");
                        })()}
                      </span>
                      <span className="hidden sm:inline">{invoice.invoiceNo}</span>
                      {belowRate && (
                        <Badge className="ml-2 bg-rose-600 text-white border-transparent hover:bg-rose-700 text-[10px] px-1.5 py-0" data-testid={`badge-below-rate-${invoice.id}`}>
                          <AlertTriangle className="w-3 h-3 mr-0.5" /> Below rate
                        </Badge>
                      )}
                      {loss > 0 && (
                        <span
                          className="mt-0.5 flex w-fit items-center gap-1 rounded bg-red-600 px-1.5 py-0.5 text-[10px] font-semibold not-italic font-sans text-white"
                          title={`${loss} item${loss === 1 ? "" : "s"} sold below cost (purchase price / manufacturing cost)`}
                          data-testid={`badge-loss-${invoice.id}`}
                        >
                          <AlertTriangle className="h-3 w-3 shrink-0" />
                          Loss · {loss} item{loss === 1 ? "" : "s"}
                        </span>
                      )}
                    </TableCell>
                    <TableCell className="hidden sm:table-cell">{format(new Date(invoice.invoiceDate), "MMM dd, yyyy")}</TableCell>
                    <TableCell className="hidden md:table-cell">
                      <Badge variant="outline">{TYPE_LABELS[invoice.invoiceType] ?? invoice.invoiceType}</Badge>
                    </TableCell>
                    <TableCell>{invoice.customerName || "Cash Sale"}</TableCell>
                    {isAdmin && (
                      <TableCell className="hidden lg:table-cell" data-testid={`cell-created-by-${invoice.id}`}>
                        {invoice.createdByName ?? <span className="text-xs text-muted-foreground">—</span>}
                      </TableCell>
                    )}
                    {isAdmin && (
                      <TableCell className="hidden lg:table-cell" data-testid={`cell-salesman-${invoice.id}`}>
                        {invoice.salesmanName ? (
                          <span className="inline-flex items-center gap-1.5 font-semibold italic text-amber-700 dark:text-amber-300">
                            <UserCircle2 className="h-3.5 w-3.5" />
                            {invoice.salesmanName}
                          </span>
                        ) : (
                          <span className="text-xs text-muted-foreground">—</span>
                        )}
                      </TableCell>
                    )}
                    <TableCell className="text-right font-bold whitespace-nowrap">₹{invoice.grandTotal.toLocaleString()}</TableCell>
                    <TableCell>
                      {(() => {
                        const ps = getPayStatus(invoice);
                        if (ps === "paid") return <Badge className="bg-green-600 text-white hover:bg-green-700">Paid</Badge>;
                        if (ps === "partial") return (
                          <div className="flex flex-wrap items-center gap-1.5">
                            <Badge className="bg-amber-500 text-white hover:bg-amber-600">Partial</Badge>
                            <span className="text-xs font-semibold whitespace-nowrap text-amber-700 dark:text-amber-300" data-testid={`text-balance-${invoice.id}`}>
                              Bal ₹{Number(invoice.balanceDue).toLocaleString()}
                            </span>
                          </div>
                        );
                        if (ps === "not_paid") return <Badge variant="destructive">Not Paid</Badge>;
                        if (ps === "cancelled") return <Badge variant="destructive">Cancelled</Badge>;
                        if (invoice.invoiceType === "quotation") {
                          return invoice.convertedInvoiceId ? (
                            <Badge
                              className="cursor-pointer bg-green-600 text-white hover:bg-green-700 whitespace-nowrap"
                              onClick={() => setLocation(`/invoices/${invoice.convertedInvoiceId}`)}
                              title="Open the invoice made from this quotation"
                              data-testid={`badge-converted-${invoice.id}`}
                            >
                              Invoiced · {invoice.convertedInvoiceNo}
                            </Badge>
                          ) : <Badge variant="secondary">Open</Badge>;
                        }
                        return <Badge variant="secondary">{invoice.status}</Badge>;
                      })()}
                    </TableCell>
                    <TableCell>
                      <BillAge payStatus={getPayStatus(invoice)} invoiceDate={invoice.invoiceDate} testId={`text-bill-age-${invoice.id}`} />
                    </TableCell>
                    {showPartyBalance && (
                      <TableCell className="text-right whitespace-nowrap text-xs font-semibold" data-testid={`text-party-balance-${invoice.id}`}>
                        {(() => {
                          const bal = (invoice as any).partyBalance;
                          if (bal == null) return <span className="text-muted-foreground font-normal">—</span>;
                          if (bal < -0.009) return <span className="text-green-700 dark:text-green-400">Adv ₹{Math.abs(bal).toLocaleString()}</span>;
                          if (bal <= 0.009) return <span className="text-green-700 dark:text-green-400">₹0</span>;
                          return <span className="text-red-600 dark:text-red-400">₹{Number(bal).toLocaleString()}</span>;
                        })()}
                      </TableCell>
                    )}
                    <TableCell className="text-right">
                      <div className="flex justify-end gap-1">
                        <Button
                          variant="ghost"
                          size="icon"
                          className="h-8 w-8"
                          onClick={() => setLocation(`/invoices/${invoice.id}`)}
                          data-testid={`button-view-invoice-${invoice.id}`}
                          aria-label="View invoice"
                          title="View invoice"
                        >
                          <Eye className="h-4 w-4" />
                        </Button>
                        {(isAdmin || isSalesman || isStore) && invoice.invoiceType === "quotation" && invoice.status !== "cancelled" && !invoice.convertedInvoiceId && (
                          <Button
                            variant="ghost"
                            size="icon"
                            className="h-8 w-8 text-primary"
                            onClick={() => setConvertingQuotation({ id: invoice.id, invoiceNo: invoice.invoiceNo })}
                            data-testid={`button-convert-quotation-${invoice.id}`}
                            aria-label="Convert to Invoice"
                            title="Convert to Invoice"
                          >
                            <FileOutput className="h-4 w-4" />
                          </Button>
                        )}
                        {(isAdmin || isSalesman || isStore) && invoice.status !== "cancelled" && invoice.invoiceType !== "quotation" && (() => {
                          const ps = getPayStatus(invoice);
                          const isPaid = ps === "paid";
                          return (
                            <Button
                              variant="ghost"
                              size="icon"
                              className={`h-8 w-8 ${isPaid ? "text-green-600 hover:text-green-700" : "text-muted-foreground hover:text-green-600"}`}
                              onClick={() => isPaid
                                ? setViewingReceiptInvoiceId(invoice.id)
                                : setPayingInvoice({
                                  id: invoice.id,
                                  invoiceNo: invoice.invoiceNo,
                                  customerId: invoice.customerId ?? null,
                                  balanceDue: Number(invoice.balanceDue),
                                  grandTotal: Number(invoice.grandTotal),
                                  customerName: invoice.customerName ?? null,
                                })}
                              title={isPaid ? "View receipt" : "Record payment"}
                              aria-label={isPaid ? "View receipt" : "Record payment"}
                              data-testid={`button-record-payment-${invoice.id}`}
                            >
                              <IndianRupee className={`h-4 w-4 ${isPaid ? "fill-green-600/20" : ""}`} />
                            </Button>
                          );
                        })()}
                        {isAdmin && (
                          <>
                            <Button
                              variant="ghost"
                              size="icon"
                              className="h-8 w-8"
                              disabled={invoice.status === "cancelled"}
                              onClick={() => setLocation(`/billing?edit=${invoice.id}`)}
                              data-testid={`button-edit-invoice-${invoice.id}`}
                              aria-label="Edit invoice"
                              title="Edit invoice — opens full editor"
                            >
                              <Pencil className="h-4 w-4" />
                            </Button>
                            <Button
                              variant="ghost"
                              size="icon"
                              className="hidden sm:inline-flex h-8 w-8 text-destructive hover:text-destructive"
                              disabled={invoice.status === "cancelled"}
                              onClick={() =>
                                setDeleting({
                                  id: invoice.id,
                                  invoiceNo: invoice.invoiceNo,
                                  invoiceType: invoice.invoiceType,
                                })
                              }
                              data-testid={`button-delete-invoice-${invoice.id}`}
                              aria-label="Cancel invoice"
                            >
                              <Trash2 className="h-4 w-4" />
                            </Button>
                          </>
                        )}
                      </div>
                    </TableCell>
                  </TableRow>
                  );
                })
              )}
            </TableBody>
          </Table>
        </CardContent>
      </Card>

      <ConvertQuotationDialog quotation={convertingQuotation} onClose={() => setConvertingQuotation(null)} />

      <RecordPaymentDialog
        open={!!payingInvoice}
        onOpenChange={(o) => !o && setPayingInvoice(null)}
        entityId={payingInvoice?.customerId}
        entityName={payingInvoice?.customerName}
        invoiceId={payingInvoice?.id}
        invoiceNo={payingInvoice?.invoiceNo}
        maxAmount={payingInvoice?.balanceDue}
        totalAmount={payingInvoice?.grandTotal}
      />

      <InvoiceReceiptDialog
        invoiceId={viewingReceiptInvoiceId}
        onOpenChange={(o) => !o && setViewingReceiptInvoiceId(null)}
      />

      {/* Print the ticked bills: full invoices or one summary list */}
      <Dialog open={printChoiceOpen} onOpenChange={setPrintChoiceOpen}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>Print {selectedRows.length} selected bill{selectedRows.length === 1 ? "" : "s"}</DialogTitle>
            <DialogDescription>How do you want to print them?</DialogDescription>
          </DialogHeader>
          <div className="grid gap-3">
            <button
              type="button"
              onClick={() => startPrint("full")}
              className="flex items-start gap-3 rounded-lg border-2 p-4 text-left hover:border-primary hover:bg-primary/5"
              data-testid="button-bulk-print-full"
            >
              <FileText className="h-6 w-6 shrink-0 text-primary" />
              <span>
                <span className="block font-semibold">Full invoices</span>
                <span className="block text-sm text-muted-foreground">
                  Every bill printed in full, exactly like the regular invoice print — one bill per page.
                </span>
              </span>
            </button>
            <button
              type="button"
              onClick={() => startPrint("list")}
              className="flex items-start gap-3 rounded-lg border-2 p-4 text-left hover:border-primary hover:bg-primary/5"
              data-testid="button-bulk-print-list"
            >
              <List className="h-6 w-6 shrink-0 text-primary" />
              <span>
                <span className="block font-semibold">Summary list</span>
                <span className="block text-sm text-muted-foreground">
                  One sheet: bill no, date, customer, amount, paid and balance, with the totals.
                </span>
              </span>
            </button>
          </div>
        </DialogContent>
      </Dialog>

      {printJob && (
        <BulkInvoicePrint
          mode={printJob.mode}
          rows={printJob.rows}
          title={pageTitle ?? "Invoices"}
          onDone={() => setPrintJob(null)}
        />
      )}

      {/* Bulk delete confirm */}
      <AlertDialog open={bulkDeleteOpen} onOpenChange={(o) => !bulkDeleting && setBulkDeleteOpen(o)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete {deletableSelected.length} bill{deletableSelected.length === 1 ? "" : "s"}?</AlertDialogTitle>
            <AlertDialogDescription>
              {deletableSelected.slice(0, 12).map((r) => r.invoiceNo).join(", ")}
              {deletableSelected.length > 12 ? ` and ${deletableSelected.length - 12} more` : ""}.
              {" "}They move to the <strong>Recycle Bin</strong>; inventory is <strong>not</strong> changed.
              Each delete is recorded in the audit log.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={bulkDeleting}>Keep</AlertDialogCancel>
            <AlertDialogAction
              onClick={(e) => { e.preventDefault(); handleBulkDelete(); }}
              disabled={bulkDeleting}
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
              data-testid="button-confirm-bulk-delete"
            >
              {bulkDeleting && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
              Yes, delete {deletableSelected.length}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {/* Delete confirm */}
      <AlertDialog open={!!deleting} onOpenChange={(o) => !o && setDeleting(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete invoice {deleting?.invoiceNo}?</AlertDialogTitle>
            <AlertDialogDescription>
              This removes it from your invoice list and moves it to the <strong>Recycle Bin</strong>,
              where it can be permanently deleted later. Inventory will <strong>not</strong> be
              changed — stock is left as-is because the goods have typically already left the
              premises. This action is recorded in the system audit log.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={deleteInvoice.isPending}>Keep Invoice</AlertDialogCancel>
            <AlertDialogAction
              onClick={(e) => { e.preventDefault(); handleConfirmDelete(); }}
              disabled={deleteInvoice.isPending}
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
              data-testid="button-confirm-delete-invoice"
            >
              {deleteInvoice.isPending && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
              Yes, delete invoice
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
