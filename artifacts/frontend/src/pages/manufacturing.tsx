import React, { useState, useMemo, useEffect } from "react";
import { useLocation, useSearch } from "wouter";
import {
  useListBoms,
  useListWorkloadCards,
  useAssembleItem,
  useListProducts,
  useGetLowStockAlerts,
  useCreateWorkloadCard,
  useUpdateWorkloadCard,
  useCreateBom,
  useUpdateBom,
  useListMaterialTransfers,
  useCreateMaterialTransfer,
  useUpdateMaterialTransfer,
  useDeleteMaterialTransfer,
  useGetMaterialTransfer,
  useListWorkers,
  useListReadyMaterialBatches,
  useAdjustReadyMaterialBatch,
  useDeleteReadyMaterialBatch,
  getListWorkloadCardsQueryKey,
  getListProductsQueryKey,
  getGetLowStockAlertsQueryKey,
  getListBomsQueryKey,
  getListMaterialTransfersQueryKey,
  getGetMaterialTransferQueryKey,
  getListReadyMaterialBatchesQueryKey,
} from "@workspace/api-client-react";
import { useQueryClient } from "@tanstack/react-query";
import { useToast } from "@/hooks/use-toast";
import { useAuth } from "@/contexts/use-auth";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from "@/components/ui/dialog";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import {
  Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList,
} from "@/components/ui/command";
import { cn } from "@/lib/utils";
import { AssemblyHistory, AssemblyHistoryCard } from "@/components/assembly-history";
import {
  Factory,
  Loader2,
  PackageCheck,
  AlertCircle,
  CheckCircle2,
  Package,
  Search,
  X,
  ListChecks,
  AlertTriangle,
  Plus,
  Trash2,
  Pencil,
  ArrowLeftRight,
  Printer,
  ChevronsUpDown,
  Check,
  Boxes,
  Wrench,
  User,
  Eye,
  ArrowLeft,
  ChevronRight,
  BarChart3,
  ClipboardList,
  Warehouse,
  Info,
} from "lucide-react";
import { GodownsTab } from "@/components/godowns-tab";
import { BomDialog } from "@/components/bom-dialog";
import { InfoTip } from "@/components/info-tip";
import { JobCards } from "@/components/job-cards";
import { useRoleFeature, FEATURE_MATERIAL_RECEIVE } from "@/lib/permissions";

// Five cards first; a card opens its screen (?s=workload, ?s=assemble, …) and
// Back returns to the cards (phone back works too).
const SECTIONS = [
  { key: "jobcards", icon: ClipboardList, title: "Job Cards", description: "Each product's job card — the day's plan, material it needs, qty made" },
  { key: "workload", icon: ListChecks, title: "Workload", description: "Low-stock items to produce — Pending, Processing, Done" },
  { key: "assemble", icon: Wrench, title: "Assemble Item", description: "Make a finished product from its BOM's raw materials" },
  { key: "godown", icon: Warehouse, title: "Godown", description: "Godown list, what is in each, and goods sent to / brought back from a godown (in / out)" },
  { key: "report", icon: BarChart3, title: "Report", description: "Completed assembly runs in a date range" },
] as const;
type SectionKey = (typeof SECTIONS)[number]["key"];

// The "i" next to the Manufacturing heading: the whole flow in plain steps,
// from setting up a BOM to finished goods reaching Store stock.
const GUIDE_STEPS: { title: string; text: string }[] = [
  { title: "Make a BOM (recipe) first", text: "Open Workload and press Add BOM on a finished product. Enter the raw materials and how much of each one batch uses, and how many pieces one batch makes. Every other step works from this recipe." },
  { title: "Job Cards: plan the day", text: "Each product with a BOM has a job card. Set how much to make today and which worker makes it. The card shows the raw material the plan needs against your stock. Press Made when goods are ready: raw material is used and the finished qty goes into stock." },
  { title: "Workload: see what to make", text: "Lists the products whose stock is below their minimum. Each one moves Pending → Processing → Done. Start work, then mark it done with the qty actually made." },
  { title: "Assemble Item: make the goods", text: "Pick the BOM, the number of batches and the worker. Raw materials are taken out of stock and the finished product is added to stock at once, ready to sell. A shortage is shown as a warning but does not stop you; that raw material goes negative until you buy more." },
  { title: "Godown: stock kept elsewhere", text: "See your godowns and what is in each. Send goods to a godown or bring them back with an In / Out transfer; your total stock stays the same. Billing and purchases use the main store." },
  { title: "Report: check what was made", text: "Completed assembly runs in any date range: which product, how much, by whom and when." },
];

function ManufacturingGuide({ open, onOpenChange }: { open: boolean; onOpenChange: (o: boolean) => void }) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-lg max-h-[90vh] overflow-y-auto" data-testid="dialog-manufacturing-guide">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Factory className="h-5 w-5 text-primary" />How Manufacturing works
          </DialogTitle>
          <DialogDescription>
            Raw material → BOM → Assemble / Made → finished stock. Follow these steps in order.
          </DialogDescription>
        </DialogHeader>
        <ol className="space-y-3">
          {GUIDE_STEPS.map((step, i) => (
            <li key={step.title} className="flex gap-3">
              <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-primary/10 text-xs font-semibold text-primary">
                {i + 1}
              </span>
              <div className="min-w-0">
                <div className="text-sm font-semibold leading-tight">{step.title}</div>
                <p className="mt-0.5 text-sm text-muted-foreground leading-snug">{step.text}</p>
              </div>
            </li>
          ))}
        </ol>
        <div className="rounded-md border bg-muted/40 p-3 text-xs text-muted-foreground leading-snug">
          Tip: each card below also has a small "i" in its corner that explains just that screen.
        </div>
        <DialogFooter>
          <Button className="w-full sm:w-auto" onClick={() => onOpenChange(false)}>Got it</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

// A store user (allowed "Production Received") gets the Job Cards only.
const STORE_SECTIONS: SectionKey[] = ["jobcards"];

export default function Manufacturing() {
  const [, setLocation] = useLocation();
  const { user } = useAuth();
  const allows = useRoleFeature();
  const isStore = user?.role === "store";
  const sections = isStore ? SECTIONS.filter((c) => STORE_SECTIONS.includes(c.key)) : SECTIONS;
  const section = new URLSearchParams(useSearch()).get("s");
  const current = sections.find((c) => c.key === section);
  // Lifted state so Workload can deep-link into Assemble Item with a
  // specific BOM pre-selected.
  const [pendingAssembleBomId, setPendingAssembleBomId] = useState<string>("");
  const fromCards = React.useRef(false);
  const [guideOpen, setGuideOpen] = useState(false);

  const openSection = (key: SectionKey) => {
    fromCards.current = true;
    setLocation(`/manufacturing?s=${key}`);
    window.scrollTo({ top: 0 });
  };
  const backToCards = () => {
    if (fromCards.current) { fromCards.current = false; window.history.back(); }
    else setLocation("/manufacturing", { replace: true });
  };
  // Workload → Assemble swaps the open screen, so Back still returns to the cards.
  const startAssemble = (bomId: number) => {
    setPendingAssembleBomId(String(bomId));
    setLocation("/manufacturing?s=assemble", { replace: true });
    window.scrollTo({ top: 0 });
  };

  return (
    <div className="space-y-6">
      <div>
        <div className="flex items-center gap-2">
          <h1 className="text-3xl font-bold tracking-tight">Manufacturing</h1>
          <Button
            variant="ghost"
            size="icon"
            className="h-8 w-8 rounded-full text-primary hover:bg-primary/10"
            onClick={() => setGuideOpen(true)}
            aria-label="How Manufacturing works"
            title="How Manufacturing works"
            data-testid="button-manufacturing-info"
          >
            <Info className="h-5 w-5" />
          </Button>
        </div>
        <p className="text-muted-foreground mt-2">
          Check what needs to be produced and assemble finished products from
          raw materials.
        </p>
      </div>
      <ManufacturingGuide open={guideOpen} onOpenChange={setGuideOpen} />

      {isStore && !allows(FEATURE_MATERIAL_RECEIVE) ? (
        <div className="rounded-lg border border-dashed p-6 text-center text-sm text-muted-foreground" data-testid="manufacturing-store-blocked">
          Ask the admin to switch on <b>Production Received</b> for your login (User Accounts → Edit user) to see Job Cards and enter goods made.
        </div>
      ) : <>
      {!current && (
        <div className="grid gap-3 sm:grid-cols-2 print:hidden">
          {sections.map((c) => (
            <button
              key={c.key}
              type="button"
              onClick={() => openSection(c.key)}
              className="relative text-left rounded-lg border bg-card hover:bg-accent hover:border-primary/50 transition-colors p-4 flex items-center gap-3"
              data-testid={`card-manufacturing-${c.key}`}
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

      {current && (
        <>
          <div className="flex items-center gap-2 print:hidden">
            <Button variant="outline" size="sm" onClick={backToCards} data-testid="button-manufacturing-back">
              <ArrowLeft className="w-4 h-4 mr-1" />Manufacturing
            </Button>
            <h2 className="text-lg sm:text-xl font-semibold flex items-center gap-2 min-w-0">
              <current.icon className="w-5 h-5 text-primary shrink-0" /><span className="leading-tight">{current.title}</span>
            </h2>
          </div>

          {current.key === "workload" && <WorkloadTab onStartAssemble={startAssemble} />}
          {current.key === "assemble" && (
            <AssembleTab
              initialBomId={pendingAssembleBomId}
              onConsumeInitialBomId={() => setPendingAssembleBomId("")}
            />
          )}
          {current.key === "godown" && <GodownsTab />}
          {current.key === "report" && <ReportTab />}
          {current.key === "jobcards" && <JobCards />}
        </>
      )}
      </>}
    </div>
  );
}

// --------------------------- WORKLOAD TAB ---------------------------
// Each low-stock product gets a status: Pending → Processing → Done.
//  • Pending  : no active card OR a card exists in 'pending' state
//  • Processing: card exists in 'processing' state (work has started)
//  • Done     : worker confirms produced qty; server runs the BOM recipe in a
//                SERIALIZABLE txn (consume raw, produce finished) so the
//                item drops off this list automatically once stock is restored.

function WorkloadTab({
  onStartAssemble,
}: {
  onStartAssemble: (bomId: number) => void;
}) {
  const { data: alerts, isLoading } = useGetLowStockAlerts();
  const { data: boms } = useListBoms();
  const { data: products } = useListProducts();
  const { data: workloadCards } = useListWorkloadCards();
  const queryClient = useQueryClient();
  const { toast } = useToast();
  const { user } = useAuth();
  const isAdmin = user?.role === "admin";
  const createCard = useCreateWorkloadCard();
  const updateCard = useUpdateWorkloadCard();

  // BOM dialog state (admin only)
  const [bomDialog, setBomDialog] = useState<{
    finishedProductId: number;
    finishedProductName: string;
    existingBom: any | null;
  } | null>(null);

  // Dialog state for Mark Done qty prompt
  const [doneDialog, setDoneDialog] = useState<{
    productId: number;
    productName: string;
    unit: string;
    suggestedQty: number;
    cardId: number | null; // null means we need to create the card first
  } | null>(null);
  // Per-product production popup (enter qty, then start or complete)
  const [produceDialog, setProduceDialog] = useState<{
    productId: number;
    productName: string;
    unit: string;
    suggestedQty: number;
    cardId: number | null;
    status: "pending" | "processing";
  } | null>(null);
  const [busyProductId, setBusyProductId] = useState<number | null>(null);
  const [search, setSearch] = useState("");

  const bomByFinishedProduct = useMemo(() => {
    const m = new Map<number, any>();
    (boms ?? []).forEach((b: any) => m.set(b.finishedProductId, b));
    return m;
  }, [boms]);

  const productById = useMemo(() => {
    const m = new Map<number, any>();
    (products ?? []).forEach((p: any) => m.set(p.id, p));
    return m;
  }, [products]);

  // Only surface products explicitly flagged "Add for Manufacturing" in
  // Inventory — other low-stock items are restocked via Purchases, not
  // produced here.
  const manufacturingAlerts = useMemo(() => {
    return (alerts ?? []).filter((a: any) => productById.get(a.id)?.addForManufacturing);
  }, [alerts, productById]);

  const filteredAlerts = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return manufacturingAlerts;
    return manufacturingAlerts.filter((a: any) => {
      const itemCode = productById.get(a.id)?.itemCode ?? "";
      return a.name?.toLowerCase().includes(q) || itemCode.toLowerCase().includes(q);
    });
  }, [manufacturingAlerts, productById, search]);

  // Most recent active (pending/processing) card per product. If a worker
  // accidentally created multiple, we honour the latest one.
  const activeCardByProduct = useMemo(() => {
    const m = new Map<number, any>();
    (workloadCards ?? [])
      .filter((c: any) => c.status === "pending" || c.status === "processing")
      .forEach((c: any) => {
        const prev = m.get(c.productId);
        if (!prev || new Date(c.createdAt) > new Date(prev.createdAt)) {
          m.set(c.productId, c);
        }
      });
    return m;
  }, [workloadCards]);

  const refreshLists = async () => {
    await Promise.all([
      queryClient.invalidateQueries({
        queryKey: getListWorkloadCardsQueryKey(),
      }),
      queryClient.invalidateQueries({ queryKey: getListProductsQueryKey() }),
      queryClient.invalidateQueries({
        queryKey: getGetLowStockAlertsQueryKey(),
      }),
    ]);
  };

  // Ensure a workload card exists for the product and is in the desired
  // status. Used by both "Start Processing" and "Mark Done" flows.
  const ensureCard = async (
    productId: number,
    suggestedQty: number,
  ): Promise<number> => {
    const existing = activeCardByProduct.get(productId);
    if (existing) return existing.id;
    const created = await createCard.mutateAsync({
      data: {
        productId,
        targetQty: suggestedQty,
        orderType: "low_stock_alert",
      },
    });
    return (created as any).id;
  };

  const handleSetStatus = async (
    productId: number,
    newStatus: "pending" | "processing",
    suggestedQty: number,
  ) => {
    setBusyProductId(productId);
    try {
      const cardId = await ensureCard(productId, suggestedQty);
      await updateCard.mutateAsync({ id: cardId, data: { status: newStatus } });
      await refreshLists();
      toast({ title: `Marked as ${newStatus}` });
    } catch (err: any) {
      toast({
        title: "Failed to update",
        description: err?.message ?? "Server error",
        variant: "destructive",
      });
    } finally {
      setBusyProductId(null);
    }
  };

  const handleOpenDone = (
    productId: number,
    productName: string,
    unit: string,
    suggestedQty: number,
  ) => {
    const card = activeCardByProduct.get(productId);
    setDoneDialog({
      productId,
      productName,
      unit,
      suggestedQty: card ? Number(card.targetQty) : suggestedQty,
      cardId: card?.id ?? null,
    });
  };

  const handleConfirmDone = async (finalQty: number) => {
    if (!doneDialog) return;
    setBusyProductId(doneDialog.productId);
    try {
      // Ensure a card exists with the entered qty as its baseline target —
      // this also covers the "skip processing, go straight to done" path.
      const cardId =
        doneDialog.cardId ?? (await ensureCard(doneDialog.productId, finalQty));
      await updateCard.mutateAsync({
        id: cardId,
        data: { status: "done", targetQty: finalQty },
      });
      await refreshLists();
      toast({
        title: "Production complete",
        description: `Added ${finalQty} ${doneDialog.unit} of ${doneDialog.productName}. Raw materials debited.`,
      });
      setDoneDialog(null);
    } catch (err: any) {
      let desc = err?.message ?? "Server error";
      try {
        const body = err?.response ? await err.response.json() : null;
        if (body?.error) desc = String(body.error).slice(0, 300);
      } catch {}
      toast({
        title: "Failed to complete",
        description: desc,
        variant: "destructive",
      });
    } finally {
      setBusyProductId(null);
    }
  };

  const handleOpenProduce = (
    productId: number,
    productName: string,
    unit: string,
    suggestedQty: number,
  ) => {
    const card = activeCardByProduct.get(productId);
    setProduceDialog({
      productId,
      productName,
      unit,
      suggestedQty: card ? Number(card.targetQty) : suggestedQty,
      cardId: card?.id ?? null,
      status: card?.status === "processing" ? "processing" : "pending",
    });
  };

  const handleProduceStart = async (qty: number) => {
    if (!produceDialog) return;
    setBusyProductId(produceDialog.productId);
    try {
      const cardId =
        produceDialog.cardId ??
        (await ensureCard(produceDialog.productId, qty));
      await updateCard.mutateAsync({
        id: cardId,
        data: { status: "processing", targetQty: qty },
      });
      await refreshLists();
      toast({
        title: "Production started",
        description: `${produceDialog.productName} moved to processing.`,
      });
      setProduceDialog(null);
    } catch (err: any) {
      toast({
        title: "Failed to start",
        description: err?.message ?? "Server error",
        variant: "destructive",
      });
    } finally {
      setBusyProductId(null);
    }
  };

  const handleProduceComplete = async (finalQty: number) => {
    if (!produceDialog) return;
    setBusyProductId(produceDialog.productId);
    try {
      const cardId =
        produceDialog.cardId ??
        (await ensureCard(produceDialog.productId, finalQty));
      await updateCard.mutateAsync({
        id: cardId,
        data: { status: "done", targetQty: finalQty },
      });
      await refreshLists();
      toast({
        title: "Production complete",
        description: `Added ${finalQty} ${produceDialog.unit} of ${produceDialog.productName}. Raw materials debited.`,
      });
      setProduceDialog(null);
    } catch (err: any) {
      let desc = err?.message ?? "Server error";
      try {
        const body = err?.response ? await err.response.json() : null;
        if (body?.error) desc = String(body.error).slice(0, 300);
      } catch {}
      toast({
        title: "Failed to complete",
        description: desc,
        variant: "destructive",
      });
    } finally {
      setBusyProductId(null);
    }
  };

  if (isLoading) {
    return (
      <div className="text-center py-12 text-muted-foreground">
        <Loader2 className="w-6 h-6 animate-spin mx-auto" />
      </div>
    );
  }

  if (manufacturingAlerts.length === 0) {
    return (
      <div className="text-center py-12 border border-dashed rounded-lg">
        <CheckCircle2 className="mx-auto h-12 w-12 text-green-600 opacity-40 mb-4" />
        <h3 className="text-lg font-medium">Nothing to produce</h3>
        <p className="text-sm text-muted-foreground mt-1 max-w-md mx-auto">
          No manufacturing items are below their minimum stock threshold right
          now. Items appear here when a product with "Add for Manufacturing"
          enabled in Inventory dips below its stock threshold.
        </p>
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <div>
          <h2 className="text-lg font-semibold flex items-center gap-2">
            <ListChecks className="w-5 h-5 text-primary" />
            Production Workload
          </h2>
          <p className="text-sm text-muted-foreground mt-0.5">
            Manufacturing items below minimum stock. Move each item Pending →
            Processing → Done; on Done, confirm produced qty and stock
            auto-adjusts.
          </p>
        </div>
        <Badge variant="destructive" data-testid="badge-workload-count">
          {filteredAlerts.length} item{filteredAlerts.length === 1 ? "" : "s"}
        </Badge>
      </div>

      <div className="relative">
        <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-muted-foreground" />
        <Input
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder="Search by product name or item code…"
          className="pl-9 pr-9"
          data-testid="input-workload-search"
        />
        {search && (
          <button
            type="button"
            onClick={() => setSearch("")}
            className="absolute right-2 top-1/2 -translate-y-1/2 p-1 rounded hover:bg-muted text-muted-foreground hover:text-foreground"
            aria-label="Clear search"
            data-testid="button-clear-workload-search"
          >
            <X className="w-4 h-4" />
          </button>
        )}
      </div>

      <div className="rounded-lg border overflow-hidden">
        {/* Desktop / tablet: dense table layout */}
        <div className="hidden md:block">
        <div className="grid grid-cols-12 gap-2 px-4 py-2 text-xs uppercase text-muted-foreground font-medium bg-muted/50">
          <div className="col-span-4">Product</div>
          <div className="col-span-1 text-right">Required</div>
          <div className="col-span-1 text-right">Available</div>
          <div className="col-span-2 text-right">Shortage</div>
          <div className="col-span-4 text-center">Status</div>
        </div>
        <div className="divide-y">
          {filteredAlerts.map((a: any) => {
            const bom = bomByFinishedProduct.get(a.id);
            const product = productById.get(a.id);
            const imageUrl = product?.imageUrl;
            const itemCode = product?.itemCode;
            const unit = a.unit ?? "";
            const available = Number(a.currentStock);
            const card = activeCardByProduct.get(a.id);
            // Required = the active card's target qty if a worker has set one,
            // otherwise the qty needed to climb back above the min threshold.
            const required = card
              ? Number(card.targetQty)
              : Math.max(0, Number(a.minStockThreshold) - available);
            const shortage = Math.max(0, required - available);
            const critical = available <= 0;
            const status: "pending" | "processing" =
              card?.status === "processing" ? "processing" : "pending";
            const isBusy = busyProductId === a.id;
            const hasBom = !!bom;

            return (
              <div
                key={a.id}
                className="grid grid-cols-12 gap-3 px-4 py-3 items-center"
                data-testid={`workload-row-${a.id}`}
              >
                <div className="col-span-4 min-w-0 flex items-center gap-3">
                  <div className="w-12 h-12 rounded-md border bg-muted/30 shrink-0 overflow-hidden flex items-center justify-center">
                    {imageUrl ? (
                      <img
                        src={imageUrl}
                        alt={a.name}
                        className="w-full h-full object-cover"
                        onError={(e) => {
                          (e.currentTarget as HTMLImageElement).style.display =
                            "none";
                        }}
                      />
                    ) : (
                      <Package className="w-5 h-5 text-muted-foreground/40" />
                    )}
                  </div>
                  <div className="min-w-0 flex-1">
                    <div className="font-medium line-clamp-1 flex items-center gap-2">
                      {critical && (
                        <AlertTriangle className="w-4 h-4 text-destructive shrink-0" />
                      )}
                      {a.name}
                    </div>
                    {itemCode && (
                      <div className="text-[11px] text-muted-foreground font-mono">
                        {itemCode}
                      </div>
                    )}
                    {hasBom ? (
                      <div className="text-xs text-muted-foreground mt-0.5">
                        Recipe ready · {bom.outputQuantity} per batch ·{" "}
                        {bom.items.length} materials
                      </div>
                    ) : (
                      <div className="text-xs text-amber-600 dark:text-amber-500 mt-0.5">
                        No BOM defined — set up a recipe before producing
                      </div>
                    )}
                  </div>
                </div>
                <div className="col-span-1 text-right tabular-nums font-medium">
                  {required.toLocaleString()} {unit}
                </div>
                <div
                  className={`col-span-1 text-right tabular-nums ${critical ? "text-destructive font-medium" : "text-muted-foreground"}`}
                >
                  {available.toLocaleString()} {unit}
                </div>
                <div className="col-span-2 text-right tabular-nums">
                  <Badge
                    variant={shortage > 0 ? "destructive" : "secondary"}
                    className={shortage > 0 ? "text-white" : ""}
                    data-testid={`shortage-${a.id}`}
                  >
                    {shortage.toLocaleString()} {unit}
                  </Badge>
                </div>
                <div
                  className="col-span-4 flex justify-center items-center gap-2"
                  data-testid={`status-${a.id}`}
                >
                  {hasBom && (
                    <Button
                      variant="outline"
                      size="sm"
                      className="shrink-0"
                      disabled={isBusy}
                      onClick={() =>
                        handleOpenProduce(
                          a.id,
                          a.name,
                          unit,
                          shortage || required || 1,
                        )
                      }
                      data-testid={`button-produce-${a.id}`}
                    >
                      <Factory className="h-4 w-4 mr-1.5" />
                      Produce
                    </Button>
                  )}
                  {hasBom ? (
                    <Select
                      value={status}
                      disabled={isBusy}
                      onValueChange={(next) => {
                        if (next === status) return;
                        if (next === "done") {
                          handleOpenDone(a.id, a.name, unit, shortage || 1);
                        } else if (
                          next === "pending" ||
                          next === "processing"
                        ) {
                          handleSetStatus(a.id, next, shortage || 1);
                        }
                      }}
                    >
                      <SelectTrigger
                        className={`w-44 ${
                          status === "processing"
                            ? "border-blue-500 text-blue-700 dark:text-blue-300"
                            : "border-border"
                        }`}
                        data-testid={`select-status-${a.id}`}
                      >
                        {isBusy ? (
                          <span className="flex items-center gap-2 text-xs">
                            <Loader2 className="w-3.5 h-3.5 animate-spin" />{" "}
                            Updating…
                          </span>
                        ) : (
                          <SelectValue />
                        )}
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="pending">
                          <span className="flex items-center gap-2">
                            <span className="w-2 h-2 rounded-full bg-muted-foreground" />
                            Pending
                          </span>
                        </SelectItem>
                        <SelectItem value="processing">
                          <span className="flex items-center gap-2">
                            <span className="w-2 h-2 rounded-full bg-blue-500" />
                            Processing
                          </span>
                        </SelectItem>
                        <SelectItem value="done">
                          <span className="flex items-center gap-2">
                            <span className="w-2 h-2 rounded-full bg-green-600" />
                            Done (enter qty…)
                          </span>
                        </SelectItem>
                      </SelectContent>
                    </Select>
                  ) : (
                    <Badge variant="outline">No Recipe</Badge>
                  )}
                  {isAdmin && (
                    <Button
                      variant="ghost"
                      size="icon"
                      className="h-8 w-8 shrink-0"
                      title={hasBom ? "Edit BOM" : "Add BOM"}
                      onClick={() =>
                        setBomDialog({
                          finishedProductId: a.id,
                          finishedProductName: a.name,
                          existingBom: bom ?? null,
                        })
                      }
                      data-testid={`button-${hasBom ? "edit" : "add"}-bom-${a.id}`}
                    >
                      {hasBom ? (
                        <Pencil className="h-4 w-4" />
                      ) : (
                        <Plus className="h-4 w-4" />
                      )}
                    </Button>
                  )}
                </div>
              </div>
            );
          })}
        </div>
        </div>

        {/* Mobile: stacked cards — the status controls (Produce / status select /
            BOM button) need their own full-width rows since a fixed-width select
            plus buttons never fit inside a narrow grid column on a phone. */}
        <div className="md:hidden divide-y">
          {filteredAlerts.map((a: any) => {
            const bom = bomByFinishedProduct.get(a.id);
            const product = productById.get(a.id);
            const imageUrl = product?.imageUrl;
            const itemCode = product?.itemCode;
            const unit = a.unit ?? "";
            const available = Number(a.currentStock);
            const card = activeCardByProduct.get(a.id);
            const required = card
              ? Number(card.targetQty)
              : Math.max(0, Number(a.minStockThreshold) - available);
            const shortage = Math.max(0, required - available);
            const critical = available <= 0;
            const status: "pending" | "processing" =
              card?.status === "processing" ? "processing" : "pending";
            const isBusy = busyProductId === a.id;
            const hasBom = !!bom;

            return (
              <div
                key={a.id}
                className="p-4 space-y-3"
                data-testid={`workload-row-mobile-${a.id}`}
              >
                <div className="flex items-start gap-3">
                  <div className="w-12 h-12 rounded-md border bg-muted/30 shrink-0 overflow-hidden flex items-center justify-center">
                    {imageUrl ? (
                      <img
                        src={imageUrl}
                        alt={a.name}
                        className="w-full h-full object-cover"
                        onError={(e) => {
                          (e.currentTarget as HTMLImageElement).style.display =
                            "none";
                        }}
                      />
                    ) : (
                      <Package className="w-5 h-5 text-muted-foreground/40" />
                    )}
                  </div>
                  <div className="min-w-0 flex-1">
                    <div className="font-medium line-clamp-1 flex items-center gap-2">
                      {critical && (
                        <AlertTriangle className="w-4 h-4 text-destructive shrink-0" />
                      )}
                      {a.name}
                    </div>
                    {itemCode && (
                      <div className="text-[11px] text-muted-foreground font-mono">
                        {itemCode}
                      </div>
                    )}
                    {hasBom ? (
                      <div className="text-xs text-muted-foreground mt-0.5">
                        Recipe ready · {bom.outputQuantity} per batch ·{" "}
                        {bom.items.length} materials
                      </div>
                    ) : (
                      <div className="text-xs text-amber-600 dark:text-amber-500 mt-0.5">
                        No BOM defined — set up a recipe before producing
                      </div>
                    )}
                  </div>
                </div>

                <div className="grid grid-cols-3 gap-2 text-xs">
                  <div>
                    <div className="text-muted-foreground uppercase tracking-wide text-[10px]">Required</div>
                    <div className="tabular-nums font-medium">{required.toLocaleString()} {unit}</div>
                  </div>
                  <div>
                    <div className="text-muted-foreground uppercase tracking-wide text-[10px]">Available</div>
                    <div className={`tabular-nums font-medium ${critical ? "text-destructive" : ""}`}>
                      {available.toLocaleString()} {unit}
                    </div>
                  </div>
                  <div>
                    <div className="text-muted-foreground uppercase tracking-wide text-[10px]">Shortage</div>
                    <Badge
                      variant={shortage > 0 ? "destructive" : "secondary"}
                      className={shortage > 0 ? "text-white" : ""}
                      data-testid={`shortage-mobile-${a.id}`}
                    >
                      {shortage.toLocaleString()} {unit}
                    </Badge>
                  </div>
                </div>

                <div className="flex items-center gap-2 pt-1 border-t" data-testid={`status-mobile-${a.id}`}>
                  {hasBom && (
                    <Button
                      variant="outline"
                      size="sm"
                      className="flex-1"
                      disabled={isBusy}
                      onClick={() =>
                        handleOpenProduce(
                          a.id,
                          a.name,
                          unit,
                          shortage || required || 1,
                        )
                      }
                      data-testid={`button-produce-mobile-${a.id}`}
                    >
                      <Factory className="h-4 w-4 mr-1.5" />
                      Produce
                    </Button>
                  )}
                  {isAdmin && (
                    <Button
                      variant="ghost"
                      size="icon"
                      className="h-8 w-8 shrink-0"
                      title={hasBom ? "Edit BOM" : "Add BOM"}
                      onClick={() =>
                        setBomDialog({
                          finishedProductId: a.id,
                          finishedProductName: a.name,
                          existingBom: bom ?? null,
                        })
                      }
                      data-testid={`button-${hasBom ? "edit" : "add"}-bom-mobile-${a.id}`}
                    >
                      {hasBom ? (
                        <Pencil className="h-4 w-4" />
                      ) : (
                        <Plus className="h-4 w-4" />
                      )}
                    </Button>
                  )}
                </div>

                {hasBom ? (
                  <Select
                    value={status}
                    disabled={isBusy}
                    onValueChange={(next) => {
                      if (next === status) return;
                      if (next === "done") {
                        handleOpenDone(a.id, a.name, unit, shortage || 1);
                      } else if (
                        next === "pending" ||
                        next === "processing"
                      ) {
                        handleSetStatus(a.id, next, shortage || 1);
                      }
                    }}
                  >
                    <SelectTrigger
                      className={`w-full ${
                        status === "processing"
                          ? "border-blue-500 text-blue-700 dark:text-blue-300"
                          : "border-border"
                      }`}
                      data-testid={`select-status-mobile-${a.id}`}
                    >
                      {isBusy ? (
                        <span className="flex items-center gap-2 text-xs">
                          <Loader2 className="w-3.5 h-3.5 animate-spin" />{" "}
                          Updating…
                        </span>
                      ) : (
                        <SelectValue />
                      )}
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="pending">
                        <span className="flex items-center gap-2">
                          <span className="w-2 h-2 rounded-full bg-muted-foreground" />
                          Pending
                        </span>
                      </SelectItem>
                      <SelectItem value="processing">
                        <span className="flex items-center gap-2">
                          <span className="w-2 h-2 rounded-full bg-blue-500" />
                          Processing
                        </span>
                      </SelectItem>
                      <SelectItem value="done">
                        <span className="flex items-center gap-2">
                          <span className="w-2 h-2 rounded-full bg-green-600" />
                          Done (enter qty…)
                        </span>
                      </SelectItem>
                    </SelectContent>
                  </Select>
                ) : (
                  <Badge variant="outline" className="w-full justify-center py-1.5">No Recipe</Badge>
                )}
              </div>
            );
          })}
        </div>
      </div>

      <MarkDoneDialog
        state={doneDialog}
        submitting={busyProductId != null && doneDialog != null}
        onCancel={() => setDoneDialog(null)}
        onConfirm={handleConfirmDone}
      />

      <ProduceDialog
        state={produceDialog}
        submitting={busyProductId != null && produceDialog != null}
        onCancel={() => setProduceDialog(null)}
        onStart={handleProduceStart}
        onComplete={handleProduceComplete}
      />

      <BomDialog
        state={bomDialog}
        allProducts={products ?? []}
        onClose={() => setBomDialog(null)}
      />
    </div>
  );
}

// --------------------------- MARK DONE DIALOG ---------------------------

function MarkDoneDialog({
  state,
  submitting,
  onCancel,
  onConfirm,
}: {
  state: {
    productId: number;
    productName: string;
    unit: string;
    suggestedQty: number;
    cardId: number | null;
  } | null;
  submitting: boolean;
  onCancel: () => void;
  onConfirm: (qty: number) => void;
}) {
  const [qty, setQty] = useState("");
  const [touched, setTouched] = useState(false);

  React.useEffect(() => {
    if (state) {
      setQty(String(state.suggestedQty || ""));
      setTouched(false);
    }
  }, [state]);

  const numQty = Number(qty);
  const valid = isFinite(numQty) && numQty > 0;

  return (
    <Dialog
      open={state != null}
      onOpenChange={(v) => {
        if (!v && !submitting) onCancel();
      }}
    >
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Mark Done — How much produced?</DialogTitle>
          <DialogDescription>
            {state && (
              <>
                Enter the actual quantity of{" "}
                <span className="font-medium text-foreground">
                  {state.productName}
                </span>{" "}
                that came off the line. The system will debit raw materials per
                the recipe and credit this finished stock.
              </>
            )}
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-2 py-2">
          <Label htmlFor="done-qty">Produced Qty *</Label>
          <div className="relative">
            <Input
              id="done-qty"
              type="number"
              min="0"
              step="0.001"
              autoFocus
              value={qty}
              onChange={(e) => {
                setQty(e.target.value);
                setTouched(true);
              }}
              data-testid="input-done-qty"
              className="pr-16"
            />
            <span className="absolute right-3 top-1/2 -translate-y-1/2 text-xs text-muted-foreground uppercase">
              {state?.unit}
            </span>
          </div>
          {touched && !valid && (
            <p className="text-xs text-destructive">
              Enter a quantity greater than zero.
            </p>
          )}
          {state && (
            <p className="text-xs text-muted-foreground">
              Suggested: {state.suggestedQty} {state.unit} (current shortage)
            </p>
          )}
        </div>
        <DialogFooter>
          <Button
            variant="outline"
            onClick={onCancel}
            disabled={submitting}
            data-testid="button-done-cancel"
          >
            Cancel
          </Button>
          <Button
            onClick={() => valid && onConfirm(numQty)}
            disabled={!valid || submitting}
            data-testid="button-done-confirm"
            className="bg-green-600 hover:bg-green-700 text-white"
          >
            {submitting && <Loader2 className="w-4 h-4 mr-2 animate-spin" />}
            <PackageCheck className="w-4 h-4 mr-2" />
            Confirm & Produce
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

// --------------------------- PRODUCE DIALOG ---------------------------
// Per-product production popup: enter qty, then either start (processing) or
// complete (done) production. Reuses the existing workload-card handlers.

function ProduceDialog({
  state,
  submitting,
  onCancel,
  onStart,
  onComplete,
}: {
  state: {
    productId: number;
    productName: string;
    unit: string;
    suggestedQty: number;
    cardId: number | null;
    status: "pending" | "processing";
  } | null;
  submitting: boolean;
  onCancel: () => void;
  onStart: (qty: number) => void;
  onComplete: (qty: number) => void;
}) {
  const [qty, setQty] = useState("");
  const [touched, setTouched] = useState(false);

  React.useEffect(() => {
    if (state) {
      setQty(String(state.suggestedQty || ""));
      setTouched(false);
    }
  }, [state]);

  const numQty = Number(qty);
  const valid = isFinite(numQty) && numQty > 0;

  return (
    <Dialog
      open={state != null}
      onOpenChange={(v) => {
        if (!v && !submitting) onCancel();
      }}
    >
      <DialogContent>
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Factory className="w-5 h-5 text-primary" />
            Produce {state?.productName}
          </DialogTitle>
          <DialogDescription>
            Enter the quantity to produce. Start production to move it to
            processing, or complete production to debit raw materials and credit
            finished stock.
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-2 py-2">
          <Label htmlFor="produce-qty">Quantity to produce *</Label>
          <div className="relative">
            <Input
              id="produce-qty"
              type="number"
              min="0"
              step="0.001"
              autoFocus
              value={qty}
              onChange={(e) => {
                setQty(e.target.value);
                setTouched(true);
              }}
              data-testid="input-produce-qty"
              className="pr-16"
            />
            <span className="absolute right-3 top-1/2 -translate-y-1/2 text-xs text-muted-foreground uppercase">
              {state?.unit}
            </span>
          </div>
          {touched && !valid && (
            <p className="text-xs text-destructive">
              Enter a quantity greater than zero.
            </p>
          )}
          {state && (
            <p className="text-xs text-muted-foreground">
              Suggested: {state.suggestedQty} {state.unit}
              {state.status === "processing" ? " · already processing" : ""}
            </p>
          )}
        </div>
        <DialogFooter className="flex-col sm:flex-row sm:justify-end gap-2">
          <Button
            variant="outline"
            onClick={onCancel}
            disabled={submitting}
            data-testid="button-produce-cancel"
          >
            Cancel
          </Button>
          {state?.status !== "processing" && (
            <Button
              variant="secondary"
              onClick={() => valid && onStart(numQty)}
              disabled={!valid || submitting}
              data-testid="button-produce-start"
            >
              {submitting && <Loader2 className="w-4 h-4 mr-2 animate-spin" />}
              <Factory className="w-4 h-4 mr-2" />
              Start Production
            </Button>
          )}
          <Button
            onClick={() => valid && onComplete(numQty)}
            disabled={!valid || submitting}
            data-testid="button-produce-complete"
            className="bg-green-600 hover:bg-green-700 text-white"
          >
            {submitting && <Loader2 className="w-4 h-4 mr-2 animate-spin" />}
            <PackageCheck className="w-4 h-4 mr-2" />
            Complete Production
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

// --------------------------- ASSEMBLE TAB ---------------------------

function AssembleTab({
  initialBomId,
  onConsumeInitialBomId,
}: {
  initialBomId?: string;
  onConsumeInitialBomId?: () => void;
}) {
  const { data: boms, isLoading: bomsLoading } = useListBoms();
  const { data: products } = useListProducts({});
  const { data: workloads } = useListWorkloadCards();
  const { data: workers } = useListWorkers({});
  const queryClient = useQueryClient();
  const { toast } = useToast();
  const assembleItem = useAssembleItem();

  const [bomId, setBomId] = useState<string>("");
  const [batches, setBatches] = useState<string>("1");
  // Assembly History opens inside Assemble Item (its own card at the top).
  const [showHistory, setShowHistory] = useState(false);
  const [workerId, setWorkerId] = useState<string>("");
  const [submitting, setSubmitting] = useState(false);
  const [search, setSearch] = useState("");
  const [showAssembleDialog, setShowAssembleDialog] = useState(false);

  // When the Workload tab requests an assembly, accept the pre-selection
  // exactly once and immediately clear it so subsequent navigation back to
  // this tab doesn't snap the selection again.
  React.useEffect(() => {
    if (initialBomId) {
      setBomId(initialBomId);
      setBatches("1");
      setWorkerId("");
      setSearch("");
      setShowAssembleDialog(true);
      onConsumeInitialBomId?.();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialBomId]);

  const selectedBom = useMemo(
    () => boms?.find((b: any) => String(b.id) === bomId),
    [boms, bomId],
  );

  const productById = useMemo(() => {
    const m = new Map<number, any>();
    products?.forEach((p: any) => m.set(p.id, p));
    return m;
  }, [products]);

  const filteredBoms = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return boms ?? [];
    return (boms ?? []).filter((b: any) => {
      const prod = productById.get(b.finishedProductId);
      const haystack = [
        b.finishedProductName,
        prod?.itemCode,
        prod?.brand,
        prod?.group,
      ]
        .filter(Boolean)
        .join(" ")
        .toLowerCase();
      return haystack.includes(q);
    });
  }, [boms, search, productById]);

  const batchCount = Math.max(0, Number(batches) || 0);
  const outputUnits = selectedBom
    ? batchCount * Number(selectedBom.outputQuantity)
    : 0;

  type Requirement = {
    materialProductId: number;
    materialProductName: string;
    unit: string;
    required: number;
    available: number;
    sufficient: boolean;
  };

  const requirements: Requirement[] = useMemo(() => {
    if (!selectedBom) return [];
    return selectedBom.items.map((it: any) => {
      const required = Number(it.quantity) * batchCount;
      const prod = productById.get(it.materialProductId);
      const available = Number(prod?.currentStock ?? 0);
      return {
        materialProductId: it.materialProductId,
        materialProductName: it.materialProductName,
        unit: it.unit,
        required,
        available,
        sufficient: available >= required,
      };
    });
  }, [selectedBom, batchCount, productById]);

  // A shortage no longer blocks assembly — raw material is allowed to go
  // negative, same as Catalog already lets staff oversell an out-of-stock
  // item — this stays purely informational so Store/Purchasing can see
  // what to restock.
  const anyShortage = requirements.some((r) => !r.sufficient);
  const canAssemble = !!selectedBom && batchCount > 0 && !!workerId && !submitting;


  const handleAssemble = async () => {
    if (!selectedBom || batchCount <= 0 || !workerId) return;
    setSubmitting(true);
    try {
      // Single atomic call — server runs the entire recipe (debit raw, write
      // movements, create the done workload card) in one SERIALIZABLE
      // transaction and adds the finished output straight to stock.
      await assembleItem.mutateAsync({
        data: { bomId: selectedBom.id, batches: batchCount, workerId: Number(workerId) },
      });

      await Promise.all([
        queryClient.invalidateQueries({
          queryKey: getListWorkloadCardsQueryKey(),
        }),
        queryClient.invalidateQueries({ queryKey: getListProductsQueryKey() }),
        queryClient.invalidateQueries({ queryKey: getListReadyMaterialBatchesQueryKey() }),
      ]);

      toast({
        title: "Assembly complete",
        description: `${outputUnits} ${selectedBom.finishedProductName} added to stock. Raw materials were debited.`,
      });
      setBatches("1");
      setWorkerId("");
      setShowAssembleDialog(false);
    } catch (err: any) {
      let desc = err?.message ?? "Server error";
      try {
        const body = err?.response ? await err.response.json() : null;
        if (body?.error) desc = String(body.error).slice(0, 300);
      } catch {}
      toast({ title: "Assembly failed", description: desc, variant: "destructive" });
    } finally {
      setSubmitting(false);
    }
  };

  if (showHistory) {
    return <AssemblyHistory onBack={() => setShowHistory(false)} />;
  }

  if (bomsLoading) {
    return (
      <div className="text-center py-12 text-muted-foreground">
        <Loader2 className="w-6 h-6 animate-spin mx-auto" />
      </div>
    );
  }

  if (!boms || boms.length === 0) {
    return (
      <div className="text-center py-12 border border-dashed rounded-lg">
        <Factory className="mx-auto h-12 w-12 text-muted-foreground opacity-20 mb-4" />
        <h3 className="text-lg font-medium">No BOMs available</h3>
        <p className="text-sm text-muted-foreground max-w-md mx-auto">
          To assemble items, first define a Bill of Material in the BOM tab so
          the system knows which raw materials are consumed.
        </p>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <AssemblyHistoryCard onOpen={() => setShowHistory(true)} />
      {/* BOM picker — visual catalog of recipes, now full width */}
      <div>
        <div className="flex items-baseline justify-between mb-3">
          <h2 className="text-lg font-semibold">Pick a Recipe to Assemble</h2>
          <span className="text-xs text-muted-foreground">
            {filteredBoms.length} of {boms.length} recipe
            {boms.length === 1 ? "" : "s"}
          </span>
        </div>
        <div className="relative mb-3">
          <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-muted-foreground" />
          <Input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search by product name, item code, brand or group…"
            className="pl-9 pr-9"
            data-testid="input-assemble-search"
          />
          {search && (
            <button
              type="button"
              onClick={() => setSearch("")}
              className="absolute right-2 top-1/2 -translate-y-1/2 p-1 rounded hover:bg-muted text-muted-foreground hover:text-foreground"
              aria-label="Clear search"
              data-testid="button-clear-search"
            >
              <X className="w-4 h-4" />
            </button>
          )}
        </div>
        {filteredBoms.length === 0 ? (
          <div className="text-center py-10 border border-dashed rounded-lg text-sm text-muted-foreground">
            No recipes match "{search}".
          </div>
        ) : (
          <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 xl:grid-cols-5 gap-3">
            {filteredBoms.map((b: any) => {
              const prod = productById.get(b.finishedProductId);
              const finishedStock = Number(prod?.currentStock ?? 0);
              return (
                <button
                  key={b.id}
                  type="button"
                  onClick={() => {
                    setBomId(String(b.id));
                    setBatches("1");
                    setWorkerId("");
                    setShowAssembleDialog(true);
                  }}
                  data-testid={`card-bom-${b.id}`}
                  className="group relative text-left rounded-lg border border-border/50 overflow-hidden flex flex-col transition-all hover:shadow-md hover:border-primary active:scale-[0.98]"
                >
                  <div className="aspect-square bg-muted flex items-center justify-center relative p-4">
                    {prod?.imageUrl ? (
                      <img
                        src={prod.imageUrl}
                        alt={b.finishedProductName}
                        className="object-contain h-full w-full"
                      />
                    ) : (
                      <Package className="w-14 h-14 opacity-10" />
                    )}
                    <Badge
                      variant="secondary"
                      className="absolute bottom-2 left-2 text-[10px] px-1.5"
                    >
                      Stock: {finishedStock}
                    </Badge>
                  </div>
                  <div className="p-3 flex-1 flex flex-col">
                    {prod?.itemCode && (
                      <div className="text-[10px] text-muted-foreground font-mono mb-0.5 truncate">
                        {prod.itemCode}
                      </div>
                    )}
                    <h3 className="font-semibold text-sm leading-tight line-clamp-2 mb-2">
                      {b.finishedProductName}
                    </h3>
                    <div className="mt-auto flex items-center justify-between text-xs">
                      <span className="text-muted-foreground">Per batch</span>
                      <span className="font-medium tabular-nums">
                        {b.outputQuantity}
                      </span>
                    </div>
                    <div className="flex items-center justify-between text-xs mt-0.5">
                      <span className="text-muted-foreground">Materials</span>
                      <span className="font-medium tabular-nums">
                        {b.items.length}
                      </span>
                    </div>
                  </div>
                </button>
              );
            })}
          </div>
        )}
      </div>

      {/* Assembly Dialog — opens when a recipe card is tapped */}
      <Dialog
        open={showAssembleDialog && !!selectedBom}
        onOpenChange={(open) => {
          if (!open && !submitting) {
            setShowAssembleDialog(false);
          }
        }}
      >
        <DialogContent className="w-full max-w-lg mx-auto max-h-[90dvh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2 text-base pr-6">
              <PackageCheck className="w-5 h-5 text-primary shrink-0" />
              <span className="line-clamp-2">
                {selectedBom?.finishedProductName}
              </span>
            </DialogTitle>
          </DialogHeader>

          {selectedBom &&
            (() => {
              const prod = productById.get(selectedBom.finishedProductId);
              return (
                <div className="space-y-5 pt-1">
                  {/* Product image + name */}
                  {prod?.imageUrl && (
                    <div className="flex items-center gap-3">
                      <div className="w-16 h-16 rounded-lg border bg-muted flex items-center justify-center shrink-0 overflow-hidden">
                        <img
                          src={prod.imageUrl}
                          alt={selectedBom.finishedProductName ?? ""}
                          className="object-contain w-full h-full"
                        />
                      </div>
                      <div>
                        <div className="font-semibold leading-tight">
                          {selectedBom.finishedProductName}
                        </div>
                        {prod?.itemCode && (
                          <div className="text-xs text-muted-foreground font-mono mt-0.5">
                            {prod.itemCode}
                          </div>
                        )}
                        <div className="text-xs text-muted-foreground mt-0.5">
                          Current stock:{" "}
                          <span className="font-medium text-foreground">
                            {Number(prod?.currentStock ?? 0)}
                          </span>
                        </div>
                      </div>
                    </div>
                  )}

                  {/* Batch qty input */}
                  <div className="flex flex-wrap items-end gap-3">
                    <div className="space-y-1.5">
                      <Label>Batches *</Label>
                      <Input
                        type="number"
                        min="1"
                        step="1"
                        value={batches}
                        onChange={(e) => setBatches(e.target.value)}
                        data-testid="input-assemble-batches"
                        className="w-28"
                      />
                    </div>
                    <div className="rounded-lg border bg-muted/30 px-3 py-2 flex items-center gap-2 text-sm flex-1 min-w-[160px]">
                      <span className="text-muted-foreground">
                        Will produce
                      </span>
                      <span
                        className="font-semibold tabular-nums"
                        data-testid="text-output-units"
                      >
                        {outputUnits}
                      </span>
                      <Badge variant="outline" className="ml-auto text-xs">
                        {batchCount} × {selectedBom.outputQuantity}
                      </Badge>
                    </div>
                  </div>

                  {/* Worker attribution — required so the resulting Ready
                      Material batch shows who actually assembled it. */}
                  <div className="space-y-1.5">
                    <Label>Assembled By *</Label>
                    <Select value={workerId} onValueChange={setWorkerId}>
                      <SelectTrigger data-testid="select-assemble-worker">
                        <SelectValue placeholder="Select worker…" />
                      </SelectTrigger>
                      <SelectContent>
                        {(workers ?? []).length === 0 ? (
                          <div className="px-2 py-3 text-sm text-muted-foreground">
                            No workers found — add one in the Workers page.
                          </div>
                        ) : (
                          (workers ?? []).map((w: any) => (
                            <SelectItem key={w.id} value={String(w.id)}>
                              {w.name}
                            </SelectItem>
                          ))
                        )}
                      </SelectContent>
                    </Select>
                  </div>

                  {/* Material consumption check */}
                  <div className="space-y-2">
                    <Label className="text-sm font-semibold">
                      Material Consumption Check
                    </Label>
                    <div className="rounded-lg border divide-y overflow-hidden">
                      <div className="grid grid-cols-12 gap-1 px-3 py-2 text-[11px] uppercase text-muted-foreground font-medium bg-muted/50">
                        <div className="col-span-5">Material</div>
                        <div className="col-span-3 text-right">Required</div>
                        <div className="col-span-3 text-right">In Stock</div>
                        <div className="col-span-1" />
                      </div>
                      {requirements.map((r) => (
                        <div
                          key={r.materialProductId}
                          className="grid grid-cols-12 gap-1 px-3 py-2.5 text-sm items-center"
                          data-testid={`req-row-${r.materialProductId}`}
                        >
                          <div className="col-span-5 line-clamp-2 leading-tight text-xs">
                            {r.materialProductName}
                          </div>
                          <div className="col-span-3 text-right tabular-nums text-xs">
                            {r.required.toLocaleString()} {r.unit}
                          </div>
                          <div
                            className={`col-span-3 text-right tabular-nums text-xs ${r.sufficient ? "" : "text-destructive font-semibold"}`}
                          >
                            {r.available.toLocaleString()} {r.unit}
                          </div>
                          <div className="col-span-1 flex justify-end">
                            {r.sufficient ? (
                              <CheckCircle2 className="w-4 h-4 text-green-600" />
                            ) : (
                              <AlertCircle className="w-4 h-4 text-destructive" />
                            )}
                          </div>
                        </div>
                      ))}
                    </div>
                    {anyShortage && batchCount > 0 && (
                      <p className="text-xs text-destructive flex items-center gap-1">
                        <AlertCircle className="w-3.5 h-3.5" />
                        Insufficient raw material for one or more inputs — assembling anyway will take stock negative.
                      </p>
                    )}
                  </div>

                  {/* Actions */}
                  <div className="flex gap-3 pt-1">
                    <Button
                      variant="outline"
                      className="flex-1"
                      onClick={() => setShowAssembleDialog(false)}
                      disabled={submitting}
                    >
                      Cancel
                    </Button>
                    <Button
                      onClick={handleAssemble}
                      disabled={!canAssemble}
                      data-testid="button-assemble"
                      className="flex-1 bg-green-600 hover:bg-green-700 text-white"
                    >
                      {submitting && (
                        <Loader2 className="w-4 h-4 mr-2 animate-spin" />
                      )}
                      <PackageCheck className="w-4 h-4 mr-2" />
                      Assemble Now
                    </Button>
                  </div>
                </div>
              );
            })()}
        </DialogContent>
      </Dialog>
    </div>
  );
}

// Type-to-search item picker — the plain <Select> this replaced forced
// scrolling through the entire product list with no filtering, which was
// especially unusable on a phone screen.
function TransferItemCombobox({
  products, value, onChange, testId,
}: {
  products: any[];
  value: string;
  onChange: (id: string) => void;
  testId?: string;
}) {
  const [open, setOpen] = useState(false);
  const selected = products.find((p) => String(p.id) === value);
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button
          variant="outline"
          role="combobox"
          aria-expanded={open}
          className="min-w-0 w-full justify-between font-normal"
          data-testid={testId}
        >
          <span className="truncate">
            {selected ? `${selected.name}${selected.itemCode ? ` · ${selected.itemCode}` : ""}` : "Select item…"}
          </span>
          <ChevronsUpDown className="ml-2 h-4 w-4 shrink-0 opacity-50" />
        </Button>
      </PopoverTrigger>
      <PopoverContent className="w-[280px] max-w-[calc(100vw-2rem)] p-0" align="start">
        <Command>
          <CommandInput placeholder="Search item…" />
          <CommandList className="max-h-60">
            <CommandEmpty>No item found.</CommandEmpty>
            <CommandGroup>
              {products.map((p) => (
                <CommandItem
                  key={p.id}
                  value={`${p.name} ${p.itemCode ?? ""}`}
                  onSelect={() => {
                    onChange(String(p.id));
                    setOpen(false);
                  }}
                >
                  <Check className={cn("mr-2 h-4 w-4 shrink-0", value === String(p.id) ? "opacity-100" : "opacity-0")} />
                  <span className="truncate">{p.name}{p.itemCode ? ` · ${p.itemCode}` : ""}</span>
                </CommandItem>
              ))}
            </CommandGroup>
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  );
}

// --------------------------- READY MATERIAL TAB ---------------------------
// Output from Assemble Item lands here first — it's real production but not
// yet sellable stock. Dispatching a batch is what finally credits
// product.currentStock and logs a Material Transfer slip; admins can Adjust
// a batch's qty here beforehand if the worker mis-entered how much came off
// the line.

function ReadyMaterialTab() {
  const { user } = useAuth();
  const isAdmin = user?.role === "admin";
  const [statusFilter, setStatusFilter] = useState<"ready" | "dispatched">("ready");
  const { data: batches, isLoading } = useListReadyMaterialBatches({ status: statusFilter });
  const { data: products } = useListProducts({});
  const { data: transfers } = useListMaterialTransfers();
  const queryClient = useQueryClient();
  const { toast } = useToast();
  const adjustBatch = useAdjustReadyMaterialBatch();
  const deleteBatch = useDeleteReadyMaterialBatch();

  const [adjustTarget, setAdjustTarget] = useState<any | null>(null);

  const productById = useMemo(() => {
    const m = new Map<number, any>();
    (products ?? []).forEach((p: any) => m.set(p.id, p));
    return m;
  }, [products]);

  const transferNoById = useMemo(() => {
    const m = new Map<number, string>();
    (transfers ?? []).forEach((t: any) => m.set(t.id, t.transferNo));
    return m;
  }, [transfers]);

  const refresh = () =>
    Promise.all([
      queryClient.invalidateQueries({ queryKey: getListReadyMaterialBatchesQueryKey() }),
      queryClient.invalidateQueries({ queryKey: getListProductsQueryKey() }),
      queryClient.invalidateQueries({ queryKey: getListMaterialTransfersQueryKey() }),
    ]);

  const handleAdjustSave = async (qty: number, reason: string) => {
    if (!adjustTarget) return;
    try {
      await adjustBatch.mutateAsync({ id: adjustTarget.id, data: { qty, reason } });
      await refresh();
      toast({ title: "Batch adjusted", description: `${adjustTarget.productName} corrected to ${qty} ${adjustTarget.unit}.` });
      setAdjustTarget(null);
    } catch (err: any) {
      let desc = err?.message ?? "Server error";
      try {
        const body = err?.response ? await err.response.json() : null;
        if (body?.error) desc = String(body.error).slice(0, 300);
      } catch {}
      toast({ title: "Failed to adjust batch", description: desc, variant: "destructive" });
    }
  };

  const handleDelete = async (b: any) => {
    const stockNote = b.status === "dispatched"
      ? ` This will also remove ${b.qty} ${b.unit} from ${b.productName}'s stock (it was credited when this batch was dispatched).`
      : "";
    if (!confirm(`Delete this ${b.status === "ready" ? "ready" : "dispatched"} batch of ${b.productName}?${stockNote}`)) return;
    try {
      await deleteBatch.mutateAsync({ id: b.id });
      await refresh();
      toast({ title: "Batch deleted" });
    } catch (err: any) {
      let desc = err?.message ?? "Server error";
      try {
        const body = err?.response ? await err.response.json() : null;
        if (body?.error) desc = String(body.error).slice(0, 300);
      } catch {}
      toast({ title: "Failed to delete batch", description: desc, variant: "destructive" });
    }
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
        <div>
          <h2 className="text-lg font-semibold flex items-center gap-2">
            <Boxes className="w-5 h-5 text-primary" />
            Ready Material
          </h2>
          <p className="text-sm text-muted-foreground mt-0.5">
            Assembled output not yet moved to Store. It becomes real stock via a Material Transfer, not from here.
          </p>
        </div>
        <Select value={statusFilter} onValueChange={(v) => setStatusFilter(v as "ready" | "dispatched")}>
          <SelectTrigger className="w-full sm:w-[160px]" data-testid="select-ready-status-filter">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="ready">Ready</SelectItem>
            <SelectItem value="dispatched">Dispatched</SelectItem>
          </SelectContent>
        </Select>
      </div>

      {isLoading ? (
        <div className="text-center py-12 text-muted-foreground">
          <Loader2 className="w-6 h-6 animate-spin mx-auto" />
        </div>
      ) : !batches || batches.length === 0 ? (
        <div className="text-center py-16 border border-dashed rounded-lg">
          <Boxes className="mx-auto h-10 w-10 text-muted-foreground opacity-20 mb-3" />
          <p className="text-sm text-muted-foreground">
            {statusFilter === "ready" ? "Nothing assembled and waiting yet." : "No dispatched batches yet."}
          </p>
        </div>
      ) : (
        <div className="rounded-lg border divide-y overflow-hidden">
          {batches.map((b: any) => {
            const prod = productById.get(b.productId);
            const transferNo = b.materialTransferId ? transferNoById.get(b.materialTransferId) : null;
            return (
              <div
                key={b.id}
                className="flex flex-col sm:flex-row sm:items-center gap-3 px-4 py-3"
                data-testid={`ready-batch-row-${b.id}`}
              >
                <div className="w-10 h-10 rounded-md border bg-muted/30 shrink-0 overflow-hidden flex items-center justify-center">
                  {prod?.imageUrl ? (
                    <img src={prod.imageUrl} alt={b.productName} className="w-full h-full object-cover" />
                  ) : (
                    <Package className="w-4 h-4 text-muted-foreground/40" />
                  )}
                </div>
                <div className="min-w-0 flex-1">
                  <div className="font-medium line-clamp-1">{b.productName}</div>
                  <div className="text-xs text-muted-foreground flex items-center gap-1 flex-wrap">
                    <User className="w-3 h-3" /> {b.workerName}
                    <span className="mx-1">·</span>
                    {new Date(b.createdAt).toLocaleString("en-IN")}
                    {transferNo && (
                      <>
                        <span className="mx-1">·</span>
                        <span className="font-mono">{transferNo}</span>
                      </>
                    )}
                  </div>
                  {b.adjustmentReason && (
                    <div className={`text-[11px] mt-0.5 ${Number(b.qty) < 0 ? "text-destructive" : "text-amber-600 dark:text-amber-500"}`}>
                      {Number(b.qty) < 0 ? b.adjustmentReason : `Adjusted: ${b.adjustmentReason}`}
                    </div>
                  )}
                </div>
                <div className="flex items-center gap-3 shrink-0">
                  <Badge
                    variant="outline"
                    className={`font-mono text-sm ${Number(b.qty) < 0 ? "border-destructive text-destructive" : ""}`}
                  >
                    {Number(b.qty).toLocaleString()} {b.unit}
                  </Badge>
                  {Number(b.qty) < 0 && (
                    <Badge variant="outline" className="border-destructive text-destructive whitespace-nowrap">
                      Needs assembly entry
                    </Badge>
                  )}
                  {b.status === "ready" && Number(b.qty) > 0 && (
                    <Badge variant="outline" className="whitespace-nowrap">Awaiting Transfer</Badge>
                  )}
                  {b.status === "dispatched" && (
                    <Badge className="bg-green-600 text-white border-transparent">Dispatched</Badge>
                  )}
                  {isAdmin && (
                    <div className="flex items-center gap-1.5">
                      <Button
                        variant="outline"
                        size="icon"
                        className="h-8 w-8"
                        onClick={() => setAdjustTarget(b)}
                        title="Edit qty"
                        data-testid={`button-adjust-ready-${b.id}`}
                      >
                        <Wrench className="h-3.5 w-3.5" />
                      </Button>
                      <Button
                        variant="outline"
                        size="icon"
                        className="h-8 w-8"
                        onClick={() => handleDelete(b)}
                        title="Delete"
                        data-testid={`button-delete-ready-${b.id}`}
                      >
                        <Trash2 className="h-3.5 w-3.5 text-destructive" />
                      </Button>
                    </div>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}

      <AdjustReadyBatchDialog
        target={adjustTarget}
        submitting={adjustBatch.isPending}
        onCancel={() => setAdjustTarget(null)}
        onConfirm={handleAdjustSave}
      />
    </div>
  );
}

function AdjustReadyBatchDialog({
  target, submitting, onCancel, onConfirm,
}: {
  target: any | null;
  submitting: boolean;
  onCancel: () => void;
  onConfirm: (qty: number, reason: string) => void;
}) {
  const [qty, setQty] = useState("");
  const [reason, setReason] = useState("");

  React.useEffect(() => {
    if (target) {
      setQty(String(target.qty ?? ""));
      setReason("");
    }
  }, [target]);

  const numQty = Number(qty);
  const valid = isFinite(numQty) && reason.trim().length > 0;
  const isDispatched = target?.status === "dispatched";

  return (
    <Dialog open={target != null} onOpenChange={(v) => { if (!v && !submitting) onCancel(); }}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Wrench className="w-5 h-5 text-primary" /> Adjust Ready Batch
          </DialogTitle>
          <DialogDescription>
            {target && isDispatched && (
              <>Correct the qty of <span className="font-medium text-foreground">{target.productName}</span> — since this batch was already dispatched, {target.productName}'s Store stock is adjusted by the same amount.</>
            )}
            {target && !isDispatched && (
              <>Correct the produced qty of <span className="font-medium text-foreground">{target.productName}</span> before it's dispatched to Store. A negative value is fine — it's how a Ready Material deficit (from an unlogged manual transfer) is corrected.</>
            )}
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-3 py-2">
          <div className="space-y-1.5">
            <Label htmlFor="adjust-qty">Corrected Qty *</Label>
            <div className="relative">
              <Input
                id="adjust-qty"
                type="number"
                step="0.001"
                autoFocus
                value={qty}
                onChange={(e) => setQty(e.target.value)}
                className="pr-16"
                data-testid="input-adjust-qty"
              />
              <span className="absolute right-3 top-1/2 -translate-y-1/2 text-xs text-muted-foreground uppercase">
                {target?.unit}
              </span>
            </div>
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="adjust-reason">Reason *</Label>
            <Input
              id="adjust-reason"
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              placeholder="e.g. Miscounted at assembly — actual was less"
              data-testid="input-adjust-reason"
            />
          </div>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onCancel} disabled={submitting}>Cancel</Button>
          <Button
            onClick={() => valid && onConfirm(numQty, reason.trim())}
            disabled={!valid || submitting}
            data-testid="button-confirm-adjust"
          >
            {submitting && <Loader2 className="w-4 h-4 mr-2 animate-spin" />}
            Save Correction
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

// --------------------------- MATERIAL TRANSFER TAB ---------------------------
// A worker can log a transfer directly, without waiting for a Ready Material
// batch to be dispatched — e.g. goods were physically sent before the
// assembly paperwork caught up. This always credits the product's Store
// current_stock (the goods really did arrive), draws down Ready stock first
// (clamped at zero, never negative), and auto-consumes the item's BOM raw
// materials for whatever qty wasn't yet actually assembled.

interface TransferDraftItem {
  productId: string;
  qty: string;
  unit: string;
}

// Shared item-rows editor — used by both the New Transfer and Edit Transfer
// dialogs so their item-list UI (and any future changes to it) stay in sync.
function TransferItemsEditor({
  items, products, productById, onAdd, onRemove, onUpdate, testIdPrefix,
}: {
  items: TransferDraftItem[];
  products: any[];
  productById: Map<number, any>;
  onAdd: () => void;
  onRemove: (idx: number) => void;
  onUpdate: (idx: number, patch: Partial<TransferDraftItem>) => void;
  testIdPrefix: string;
}) {
  return (
    <div className="border rounded-md">
      <div className="hidden gap-2 px-3 py-2 text-xs uppercase text-muted-foreground font-medium border-b bg-muted/50 sm:grid sm:grid-cols-[minmax(0,1fr)_100px_80px_36px]">
        <div>Item</div>
        <div className="text-right">Qty</div>
        <div>Unit</div>
        <div></div>
      </div>
      <div className="divide-y">
        {items.map((row, idx) => (
          <div
            key={idx}
            className="flex flex-col gap-2 px-3 py-3 sm:grid sm:grid-cols-[minmax(0,1fr)_100px_80px_36px] sm:gap-2 sm:py-2 sm:items-center"
          >
            <TransferItemCombobox
              products={products}
              value={row.productId}
              onChange={(v) => {
                const prod = productById.get(Number(v));
                onUpdate(idx, { productId: v, unit: row.unit || prod?.unit || "QTY" });
              }}
              testId={`${testIdPrefix}-${idx}`}
            />
            <div className="grid grid-cols-2 gap-2 sm:contents">
              <div className="sm:contents">
                <Label className="mb-1 block text-[11px] text-muted-foreground sm:hidden">Qty</Label>
                <Input
                  type="number"
                  min="0"
                  step="0.001"
                  value={row.qty}
                  onChange={(e) => onUpdate(idx, { qty: e.target.value })}
                  className="text-right"
                  data-testid={`${testIdPrefix}-qty-${idx}`}
                />
              </div>
              <div className="sm:contents">
                <Label className="mb-1 block text-[11px] text-muted-foreground sm:hidden">Unit</Label>
                <Input
                  value={row.unit}
                  onChange={(e) => onUpdate(idx, { unit: e.target.value })}
                  placeholder="QTY"
                />
              </div>
            </div>
            <div className="flex justify-end sm:contents">
              <Button
                variant="ghost"
                size="icon"
                className="h-8 w-8 shrink-0"
                onClick={() => onRemove(idx)}
                disabled={items.length === 1}
                title="Remove row"
              >
                <Trash2 className="h-4 w-4" />
              </Button>
            </div>
          </div>
        ))}
      </div>
      <div className="p-2 border-t bg-muted/30">
        <Button variant="outline" size="sm" onClick={onAdd} data-testid={`button-add-${testIdPrefix}`}>
          <Plus className="h-3.5 w-3.5 mr-1" />Add item
        </Button>
      </div>
    </div>
  );
}

export function MaterialTransferTab({ canEdit = true }: { canEdit?: boolean } = {}) {
  const { data: transfers, isLoading } = useListMaterialTransfers();
  const { data: products } = useListProducts();
  const { user } = useAuth();
  const isAdmin = user?.role === "admin";
  const queryClient = useQueryClient();
  const { toast } = useToast();
  const createTransfer = useCreateMaterialTransfer();
  const updateTransfer = useUpdateMaterialTransfer();
  const deleteTransfer = useDeleteMaterialTransfer();

  const [showAdd, setShowAdd] = useState(false);
  const [sentBy, setSentBy] = useState("");
  const [transferDate, setTransferDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [notes, setNotes] = useState("");
  const [items, setItems] = useState<TransferDraftItem[]>([{ productId: "", qty: "", unit: "QTY" }]);
  const [printingId, setPrintingId] = useState<number | null>(null);

  const [editingTransfer, setEditingTransfer] = useState<any | null>(null);
  const [editSentBy, setEditSentBy] = useState("");
  const [editTransferDate, setEditTransferDate] = useState("");
  const [editNotes, setEditNotes] = useState("");
  const [editItems, setEditItems] = useState<TransferDraftItem[]>([{ productId: "", qty: "", unit: "QTY" }]);
  const [editLoading, setEditLoading] = useState(false);
  const [viewingTransferId, setViewingTransferId] = useState<number | null>(null);

  const productById = useMemo(() => {
    const m = new Map<number, any>();
    (products ?? []).forEach((p: any) => m.set(p.id, p));
    return m;
  }, [products]);

  const resetForm = () => {
    setSentBy("");
    setTransferDate(new Date().toISOString().slice(0, 10));
    setNotes("");
    setItems([{ productId: "", qty: "", unit: "QTY" }]);
  };

  const addRow = () => setItems((rows) => [...rows, { productId: "", qty: "", unit: "QTY" }]);
  const removeRow = (idx: number) => setItems((rows) => rows.filter((_, i) => i !== idx));
  const updateRow = (idx: number, patch: Partial<TransferDraftItem>) =>
    setItems((rows) => rows.map((r, i) => (i === idx ? { ...r, ...patch } : r)));

  const validItems = items.filter((i) => i.productId && Number(i.qty) > 0);
  const canSave = validItems.length > 0 && !createTransfer.isPending;

  const handleSave = () => {
    createTransfer.mutate(
      {
        data: {
          transferDate: transferDate ? new Date(transferDate).toISOString() : undefined,
          sentBy: sentBy.trim() || undefined,
          notes: notes.trim() || undefined,
          items: validItems.map((i) => ({
            productId: Number(i.productId),
            qty: Number(i.qty),
            unit: i.unit || "QTY",
          })),
        },
      },
      {
        onSuccess: () => {
          queryClient.invalidateQueries({ queryKey: getListMaterialTransfersQueryKey() });
          toast({ title: "Material transfer logged" });
          resetForm();
          setShowAdd(false);
        },
        onError: (e: any) =>
          toast({
            title: "Could not save transfer",
            description: e?.response?.data?.error ?? e?.message ?? "Unknown error",
            variant: "destructive",
          }),
      },
    );
  };

  const handleDelete = (id: number) => {
    if (!confirm("Delete this material transfer? This cannot be undone.")) return;
    deleteTransfer.mutate(
      { id },
      {
        onSuccess: () => {
          queryClient.invalidateQueries({ queryKey: getListMaterialTransfersQueryKey() });
          toast({ title: "Material transfer deleted" });
        },
        onError: (e: any) =>
          toast({
            title: "Could not delete",
            description: e?.response?.data?.error ?? e?.message ?? "Unknown error",
            variant: "destructive",
          }),
      },
    );
  };

  // Item edits need the full line list, which the list row (t) doesn't
  // carry (only itemCount) — fetch the detail before opening the dialog.
  const handleEditOpen = async (t: any) => {
    setEditingTransfer(t);
    setEditSentBy(t.sentBy ?? "");
    setEditTransferDate(new Date(t.transferDate).toISOString().slice(0, 10));
    setEditNotes(t.notes ?? "");
    setEditItems([{ productId: "", qty: "", unit: "QTY" }]);
    setEditLoading(true);
    try {
      const res = await fetch(`/api/material-transfers/${t.id}`, { credentials: "include" });
      if (!res.ok) throw new Error("Failed to load transfer");
      const full = await res.json();
      setEditItems(
        (full.items ?? []).map((it: any) => ({
          productId: String(it.productId),
          qty: String(it.qty),
          unit: it.unit || "QTY",
        })),
      );
    } catch {
      toast({ title: "Could not load transfer items", variant: "destructive" });
    } finally {
      setEditLoading(false);
    }
  };

  const addEditRow = () => setEditItems((rows) => [...rows, { productId: "", qty: "", unit: "QTY" }]);
  const removeEditRow = (idx: number) => setEditItems((rows) => rows.filter((_, i) => i !== idx));
  const updateEditRow = (idx: number, patch: Partial<TransferDraftItem>) =>
    setEditItems((rows) => rows.map((r, i) => (i === idx ? { ...r, ...patch } : r)));
  const validEditItems = editItems.filter((i) => i.productId && Number(i.qty) > 0);

  const handleSaveEdit = () => {
    if (!editingTransfer) return;
    if (validEditItems.length === 0) {
      toast({ title: "At least one item is required", variant: "destructive" });
      return;
    }
    updateTransfer.mutate(
      {
        id: editingTransfer.id,
        data: {
          transferDate: editTransferDate ? new Date(editTransferDate).toISOString() : undefined,
          sentBy: editSentBy.trim() || null,
          notes: editNotes.trim() || null,
          items: validEditItems.map((i) => ({
            productId: Number(i.productId),
            qty: Number(i.qty),
            unit: i.unit || "QTY",
          })),
        },
      },
      {
        onSuccess: () => {
          queryClient.invalidateQueries({ queryKey: getListMaterialTransfersQueryKey() });
          queryClient.invalidateQueries({ queryKey: getListProductsQueryKey() });
          queryClient.invalidateQueries({ queryKey: getListReadyMaterialBatchesQueryKey() });
          toast({ title: "Material transfer updated" });
          setEditingTransfer(null);
        },
        onError: (e: any) =>
          toast({
            title: "Could not update transfer",
            description: e?.response?.data?.error ?? e?.message ?? "Unknown error",
            variant: "destructive",
          }),
      },
    );
  };

  const handlePrint = async (id: number) => {
    setPrintingId(id);
    try {
      const res = await fetch(`/api/material-transfers/${id}`, { credentials: "include" });
      if (!res.ok) throw new Error("Failed to load transfer");
      const t = await res.json();
      const printHTML = `
        <html><head><title>Material Transfer ${t.transferNo}</title>
        <style>
          body { font-family: sans-serif; font-size: 13px; padding: 24px; }
          h2 { margin: 0 0 4px 0; }
          .meta { color: #444; font-size: 12px; margin-bottom: 4px; }
          table { width: 100%; border-collapse: collapse; margin-top: 16px; }
          th, td { border: 1px solid #ccc; padding: 6px 10px; text-align: left; }
          th { background: #f3f4f6; font-weight: 600; }
          td.num { text-align: right; }
          .sign { margin-top: 60px; display: flex; justify-content: space-between; }
          .sign div { border-top: 1px solid #333; width: 200px; padding-top: 4px; font-size: 11px; text-align: center; }
        </style></head><body>
        <h2>Material Transfer Slip</h2>
        <div class="meta"><strong>${t.transferNo}</strong> &middot; ${new Date(t.transferDate).toLocaleDateString("en-IN")}</div>
        ${t.sentBy ? `<div class="meta">Sent By: ${t.sentBy}</div>` : ""}
        ${t.notes ? `<div class="meta">Notes: ${t.notes}</div>` : ""}
        <table>
          <thead><tr><th>#</th><th>Item</th><th>Qty</th><th>Unit</th></tr></thead>
          <tbody>
            ${t.items.map((it: any, idx: number) => `<tr>
              <td>${idx + 1}</td><td>${it.productName}</td>
              <td class="num">${Number(it.qty).toLocaleString()}</td><td>${it.unit}</td>
            </tr>`).join("")}
          </tbody>
        </table>
        <div class="sign">
          <div>Sent By</div>
          <div>Received By</div>
        </div>
        </body></html>
      `;
      const w = window.open("", "_blank");
      if (!w) return;
      w.document.write(printHTML);
      w.document.close();
      w.focus();
      w.print();
    } catch {
      toast({ title: "Could not print", variant: "destructive" });
    } finally {
      setPrintingId(null);
    }
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
        <div>
          <h2 className="text-lg font-semibold flex items-center gap-2">
            <ArrowLeftRight className="w-5 h-5 text-primary" />
            Material Transfer
          </h2>
          <p className="text-sm text-muted-foreground mt-0.5">
            Log material sent to/from Store. Deducts stock immediately —
            draws from Ready stock first (never below zero), then
            auto-consumes raw materials for whatever wasn't yet assembled.
          </p>
        </div>
        <Button
          className="w-full sm:w-auto"
          onClick={() => { resetForm(); setShowAdd(true); }}
          data-testid="button-add-transfer"
        >
          <Plus className="h-4 w-4 mr-2" />
          New Transfer
        </Button>
      </div>

      {isLoading ? (
        <div className="text-center py-12 text-muted-foreground">
          <Loader2 className="w-6 h-6 animate-spin mx-auto" />
        </div>
      ) : !transfers || transfers.length === 0 ? (
        <div className="text-center py-16 border border-dashed rounded-lg">
          <ArrowLeftRight className="mx-auto h-10 w-10 text-muted-foreground opacity-20 mb-3" />
          <p className="text-sm text-muted-foreground">No material transfers logged yet.</p>
        </div>
      ) : (
        <div className="rounded-lg border overflow-hidden">
          {/* Desktop table */}
          <div className="hidden md:block">
            <div className="grid grid-cols-12 gap-2 px-4 py-2 text-xs uppercase text-muted-foreground font-medium bg-muted/50">
              <div className="col-span-2">Transfer #</div>
              <div className="col-span-2">Date</div>
              <div className="col-span-2">Sent By</div>
              <div className="col-span-2">Entered By</div>
              <div className="col-span-1 text-right">Items</div>
              <div className="col-span-3 text-right">Actions</div>
            </div>
            <div className="divide-y">
              {transfers.map((t) => (
                <div
                  key={t.id}
                  className="grid grid-cols-12 gap-2 px-4 py-3 items-center text-sm"
                  data-testid={`transfer-row-${t.id}`}
                >
                  <div className="col-span-2 font-medium font-mono">{t.transferNo}</div>
                  <div className="col-span-2 text-muted-foreground">
                    {new Date(t.transferDate).toLocaleDateString("en-IN")}
                  </div>
                  <div className="col-span-2 text-muted-foreground line-clamp-1">{t.sentBy || "—"}</div>
                  <div className="col-span-2 text-muted-foreground line-clamp-1" data-testid={`transfer-entered-by-${t.id}`}>{(t as any).enteredBy || "—"}</div>
                  <div className="col-span-1 text-right tabular-nums">{t.itemCount}</div>
                  <div className="col-span-3 flex items-center justify-end gap-1">
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={() => setViewingTransferId(t.id)}
                      title="View"
                      data-testid={`button-view-transfer-${t.id}`}
                    >
                      <Eye className="h-3.5 w-3.5" />
                    </Button>
                    {canEdit && (
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={() => handleEditOpen(t)}
                      title="Edit"
                      data-testid={`button-edit-transfer-${t.id}`}
                    >
                      <Pencil className="h-3.5 w-3.5" />
                    </Button>
                    )}
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={() => handlePrint(t.id)}
                      disabled={printingId === t.id}
                      data-testid={`button-print-transfer-${t.id}`}
                    >
                      {printingId === t.id ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <Printer className="h-3.5 w-3.5" />
                      )}
                    </Button>
                    {isAdmin && (
                      <Button
                        variant="ghost"
                        size="icon"
                        className="h-8 w-8 text-destructive hover:text-destructive"
                        onClick={() => handleDelete(t.id)}
                        title="Delete"
                        data-testid={`button-delete-transfer-${t.id}`}
                      >
                        <Trash2 className="h-4 w-4" />
                      </Button>
                    )}
                  </div>
                </div>
              ))}
            </div>
          </div>

          {/* Mobile cards */}
          <div className="md:hidden divide-y">
            {transfers.map((t) => (
              <div key={t.id} className="p-4 space-y-2" data-testid={`transfer-row-mobile-${t.id}`}>
                <div className="flex items-center justify-between">
                  <div className="font-medium font-mono">{t.transferNo}</div>
                  <div className="text-xs text-muted-foreground">
                    {new Date(t.transferDate).toLocaleDateString("en-IN")}
                  </div>
                </div>
                <div className="text-sm text-muted-foreground">
                  {t.sentBy ? `Sent by ${t.sentBy}` : "—"} · {t.itemCount} item{t.itemCount === 1 ? "" : "s"}
                  {(t as any).enteredBy && <div className="text-xs">Entered by {(t as any).enteredBy}</div>}
                </div>
                <div className="flex items-center gap-2 pt-1">
                  <Button
                    variant="outline"
                    size="sm"
                    className="flex-1"
                    onClick={() => setViewingTransferId(t.id)}
                    data-testid={`button-view-transfer-mobile-${t.id}`}
                  >
                    <Eye className="h-3.5 w-3.5 mr-1.5" />
                    View
                  </Button>
                  {canEdit && (
                  <Button
                    variant="outline"
                    size="sm"
                    className="flex-1"
                    onClick={() => handleEditOpen(t)}
                    data-testid={`button-edit-transfer-mobile-${t.id}`}
                  >
                    <Pencil className="h-3.5 w-3.5 mr-1.5" />
                    Edit
                  </Button>
                  )}
                  <Button
                    variant="outline"
                    size="sm"
                    className="flex-1"
                    onClick={() => handlePrint(t.id)}
                    disabled={printingId === t.id}
                    data-testid={`button-print-transfer-mobile-${t.id}`}
                  >
                    {printingId === t.id ? (
                      <Loader2 className="h-3.5 w-3.5 mr-1.5 animate-spin" />
                    ) : (
                      <Printer className="h-3.5 w-3.5 mr-1.5" />
                    )}
                    Print
                  </Button>
                  {isAdmin && (
                    <Button
                      variant="ghost"
                      size="icon"
                      className="h-8 w-8 shrink-0 text-destructive hover:text-destructive"
                      onClick={() => handleDelete(t.id)}
                      title="Delete"
                    >
                      <Trash2 className="h-4 w-4" />
                    </Button>
                  )}
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Add Transfer Dialog */}
      <Dialog open={showAdd} onOpenChange={setShowAdd}>
        <DialogContent className="max-w-2xl">
          <DialogHeader>
            <DialogTitle>New Material Transfer</DialogTitle>
            <DialogDescription>
              Log items sent between Store and Manufacturing. Store stock
              updates immediately; Ready stock is drawn down first (never
              below zero), and raw materials are auto-consumed for whatever
              wasn't yet assembled.
            </DialogDescription>
          </DialogHeader>

          <div className="space-y-4">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div className="space-y-1.5">
                <Label>Date</Label>
                <Input
                  type="date"
                  value={transferDate}
                  onChange={(e) => setTransferDate(e.target.value)}
                  data-testid="input-transfer-date"
                />
              </div>
              <div className="space-y-1.5">
                <Label>Sent By</Label>
                <Input
                  value={sentBy}
                  onChange={(e) => setSentBy(e.target.value)}
                  placeholder="Worker / store person name"
                  data-testid="input-transfer-sent-by"
                />
              </div>
            </div>

            <TransferItemsEditor
              items={items}
              products={products ?? []}
              productById={productById}
              onAdd={addRow}
              onRemove={removeRow}
              onUpdate={updateRow}
              testIdPrefix="select-transfer-item"
            />

            <div className="space-y-1.5">
              <Label>Notes <span className="text-xs text-muted-foreground">(optional)</span></Label>
              <Input value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="e.g. reason for transfer" />
            </div>
          </div>

          <DialogFooter>
            <Button variant="outline" className="w-full sm:w-auto" onClick={() => setShowAdd(false)} disabled={createTransfer.isPending}>
              Cancel
            </Button>
            <Button className="w-full sm:w-auto" onClick={handleSave} disabled={!canSave} data-testid="button-save-transfer">
              {createTransfer.isPending && <Loader2 className="h-4 w-4 mr-2 animate-spin" />}
              Save Transfer
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Edit Transfer Dialog — date, sent-by, notes, and now the items
          themselves. Increasing a qty is fully safe; decreasing one only
          guarantees Store's stock count is exact (Ready Material's
          batch-level detail may not perfectly reconcile for a decrease —
          see the backend route's own comment for why). */}
      <Dialog open={!!editingTransfer} onOpenChange={(open) => !open && setEditingTransfer(null)}>
        <DialogContent className="max-w-2xl max-h-[90vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>Edit Transfer {editingTransfer?.transferNo}</DialogTitle>
            <DialogDescription>
              Increasing a quantity is always fully accounted for. Decreasing
              one keeps Store's stock count exact, but Ready Material's
              batch-level detail may not perfectly reconcile — delete and log
              a fresh transfer instead if that precision matters here.
            </DialogDescription>
          </DialogHeader>

          {editLoading ? (
            <div className="py-10 flex justify-center"><Loader2 className="h-6 w-6 animate-spin text-muted-foreground" /></div>
          ) : (
            <div className="space-y-4">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div className="space-y-1.5">
                  <Label>Date</Label>
                  <Input
                    type="date"
                    value={editTransferDate}
                    onChange={(e) => setEditTransferDate(e.target.value)}
                    data-testid="input-edit-transfer-date"
                  />
                </div>
                <div className="space-y-1.5">
                  <Label>Sent By</Label>
                  <Input
                    value={editSentBy}
                    onChange={(e) => setEditSentBy(e.target.value)}
                    placeholder="Worker / store person name"
                    data-testid="input-edit-transfer-sent-by"
                  />
                </div>
              </div>

              <TransferItemsEditor
                items={editItems}
                products={products ?? []}
                productById={productById}
                onAdd={addEditRow}
                onRemove={removeEditRow}
                onUpdate={updateEditRow}
                testIdPrefix="select-edit-transfer-item"
              />

              <div className="space-y-1.5">
                <Label>Notes <span className="text-xs text-muted-foreground">(optional)</span></Label>
                <Input
                  value={editNotes}
                  onChange={(e) => setEditNotes(e.target.value)}
                  placeholder="e.g. reason for transfer"
                  data-testid="input-edit-transfer-notes"
                />
              </div>
            </div>
          )}

          <DialogFooter>
            <Button variant="outline" className="w-full sm:w-auto" onClick={() => setEditingTransfer(null)} disabled={updateTransfer.isPending}>
              Cancel
            </Button>
            <Button
              className="w-full sm:w-auto"
              onClick={handleSaveEdit}
              disabled={updateTransfer.isPending || editLoading || validEditItems.length === 0}
              data-testid="button-save-edit-transfer"
            >
              {updateTransfer.isPending && <Loader2 className="h-4 w-4 mr-2 animate-spin" />}
              Save Changes
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* View Transfer Dialog — read-only, for a quick look at what's in a
          slip without opening it for editing. */}
      <ViewTransferDialog transferId={viewingTransferId} onOpenChange={(open) => !open && setViewingTransferId(null)} />
    </div>
  );
}

// Read-only look at a single transfer's items — same data GET
// /material-transfers/:id already serves for print, just rendered on screen.
function ViewTransferDialog({
  transferId, onOpenChange,
}: {
  transferId: number | null;
  onOpenChange: (open: boolean) => void;
}) {
  const { data: transfer, isLoading } = useGetMaterialTransfer(transferId ?? 0, {
    query: {
      enabled: transferId != null,
      queryKey: getGetMaterialTransferQueryKey(transferId ?? 0),
    },
  });

  return (
    <Dialog open={transferId != null} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-lg max-h-[85vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>
            {transfer ? `Transfer ${transfer.transferNo}` : "Transfer"}
          </DialogTitle>
        </DialogHeader>
        {isLoading ? (
          <div className="py-10 flex justify-center"><Loader2 className="h-6 w-6 animate-spin text-muted-foreground" /></div>
        ) : !transfer ? (
          <p className="text-sm text-muted-foreground py-6 text-center">Could not load this transfer.</p>
        ) : (
          <div className="space-y-3">
            <div className="grid grid-cols-2 gap-3 text-sm">
              <div>
                <div className="text-xs text-muted-foreground">Date</div>
                <div>{new Date(transfer.transferDate).toLocaleDateString("en-IN")}</div>
              </div>
              <div>
                <div className="text-xs text-muted-foreground">Sent By</div>
                <div>{transfer.sentBy || "—"}</div>
              </div>
            </div>
            {transfer.notes && (
              <div className="text-sm">
                <div className="text-xs text-muted-foreground">Notes</div>
                <div>{transfer.notes}</div>
              </div>
            )}
            <div className="border rounded-md overflow-hidden">
              <div className="grid grid-cols-[1fr_80px_60px] gap-2 px-3 py-2 text-xs uppercase text-muted-foreground font-medium border-b bg-muted/50">
                <div>Item</div>
                <div className="text-right">Qty</div>
                <div>Unit</div>
              </div>
              <div className="divide-y">
                {transfer.items.map((it: any, idx: number) => (
                  <div key={idx} className="grid grid-cols-[1fr_80px_60px] gap-2 px-3 py-2 text-sm">
                    <div className="truncate">{it.productName}</div>
                    <div className="text-right tabular-nums">{Number(it.qty).toLocaleString()}</div>
                    <div className="text-muted-foreground">{it.unit}</div>
                  </div>
                ))}
              </div>
            </div>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}

// --------------------------- REPORT TAB ---------------------------

const fmtNum = (n: number) => n.toLocaleString("en-IN", { maximumFractionDigits: 2 });

function fmtDone(v: any): string {
  if (!v) return "—";
  const d = new Date(v);
  return d.toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric" }) +
    ", " + d.toLocaleTimeString("en-IN", { hour: "2-digit", minute: "2-digit" });
}

function ReportTab() {
  const { data: workloads, isLoading } = useListWorkloadCards();
  const { data: products } = useListProducts({});
  const today = new Date().toISOString().slice(0, 10);
  const firstOfMonth = new Date(new Date().getFullYear(), new Date().getMonth(), 1)
    .toISOString()
    .slice(0, 10);
  const [fromDate, setFromDate] = useState(firstOfMonth);
  const [toDate, setToDate] = useState(today);
  const [search, setSearch] = useState("");
  const [view, setView] = useState<"product" | "runs">("product");

  const productById = useMemo(() => {
    const m = new Map<number, any>();
    (products ?? []).forEach((p: any) => m.set(p.id, p));
    return m;
  }, [products]);

  const filtered = useMemo(() => {
    const from = fromDate ? new Date(fromDate + "T00:00:00") : null;
    const to = toDate ? new Date(toDate + "T23:59:59") : null;
    const q = search.trim().toLowerCase();
    return (workloads ?? [])
      .filter((c: any) => c.status === "done")
      .filter((c: any) => {
        const date = c.completedAt ? new Date(c.completedAt) : null;
        if (from && date && date < from) return false;
        if (to && date && date > to) return false;
        return true;
      })
      .filter((c: any) => {
        if (!q) return true;
        return String(c.productName ?? "").toLowerCase().includes(q);
      })
      .sort((a: any, b: any) =>
        new Date(b.completedAt ?? 0).getTime() - new Date(a.completedAt ?? 0).getTime()
      );
  }, [workloads, fromDate, toDate, search]);

  const runs = useMemo(
    () =>
      filtered.map((c: any) => {
        const prod = productById.get(c.productId);
        const lpb = Number(prod?.litersPerBox ?? 0);
        const qty = Number(c.targetQty ?? 0);
        return {
          id: c.id,
          productId: c.productId,
          name: String(c.productName ?? prod?.name ?? "—"),
          unit: String(prod?.unit ?? ""),
          qty,
          ltrs: lpb > 0 ? qty * lpb : null,
          completedAt: c.completedAt,
        };
      }),
    [filtered, productById],
  );

  const byProduct = useMemo(() => {
    const m = new Map<string, { key: string; name: string; unit: string; qty: number; ltrs: number | null; runs: number; last: any }>();
    for (const r of runs) {
      const key = String(r.productId ?? r.name);
      const g = m.get(key);
      if (!g) {
        m.set(key, { key, name: r.name, unit: r.unit, qty: r.qty, ltrs: r.ltrs, runs: 1, last: r.completedAt });
      } else {
        g.qty += r.qty;
        if (r.ltrs != null) g.ltrs = (g.ltrs ?? 0) + r.ltrs;
        g.runs += 1;
      }
    }
    return [...m.values()].sort((a, b) => b.qty - a.qty);
  }, [runs]);

  const totalQty = runs.reduce((s, r) => s + r.qty, 0);
  const totalLtrs = runs.reduce((s, r) => s + (r.ltrs ?? 0), 0);

  const QtyLtrs = ({ qty, unit, ltrs }: { qty: number; unit: string; ltrs: number | null }) => (
    <div className="mt-1.5 flex flex-wrap gap-1.5">
      <span className="inline-flex items-baseline gap-1 rounded border border-primary/30 bg-primary/10 px-2 py-0.5 text-xs">
        <span className="font-bold tabular-nums">{fmtNum(qty)}</span>
        <span className="text-muted-foreground">{unit || "Qty"}</span>
      </span>
      {ltrs != null && (
        <span className="inline-flex items-baseline gap-1 rounded border border-emerald-500/30 bg-emerald-500/10 px-2 py-0.5 text-xs">
          <span className="font-bold tabular-nums">{fmtNum(ltrs)}</span>
          <span className="text-muted-foreground">Ltrs</span>
        </span>
      )}
    </div>
  );

  return (
    <div className="space-y-4" data-testid="mfg-report">
      <div>
        <h2 className="text-lg font-semibold">Production Report</h2>
        <p className="text-sm text-muted-foreground mt-0.5">
          What was made in the selected dates — quantity and litres.
        </p>
      </div>

      {/* Filters */}
      <div className="space-y-2">
        <div className="grid grid-cols-2 gap-2 sm:flex sm:gap-3">
          <div className="space-y-1">
            <label className="text-xs font-medium text-muted-foreground uppercase tracking-wide">From</label>
            <Input type="date" value={fromDate} onChange={(e) => setFromDate(e.target.value)} className="sm:w-[160px]" />
          </div>
          <div className="space-y-1">
            <label className="text-xs font-medium text-muted-foreground uppercase tracking-wide">To</label>
            <Input type="date" value={toDate} onChange={(e) => setToDate(e.target.value)} className="sm:w-[160px]" />
          </div>
        </div>
        <div className="relative">
          <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-muted-foreground" />
          <Input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search product…"
            className="pl-9 h-11"
          />
        </div>
      </div>

      {/* Totals */}
      {!isLoading && runs.length > 0 && (
        <div className="grid grid-cols-3 gap-2">
          <div className="rounded-lg border bg-muted/30 p-3 text-center">
            <div className="text-xl font-bold tabular-nums">{runs.length}</div>
            <div className="text-[11px] uppercase text-muted-foreground">Runs</div>
          </div>
          <div className="rounded-lg border bg-primary/5 p-3 text-center">
            <div className="text-xl font-bold tabular-nums">{fmtNum(totalQty)}</div>
            <div className="text-[11px] uppercase text-muted-foreground">Total Qty</div>
          </div>
          <div className="rounded-lg border bg-emerald-500/5 p-3 text-center">
            <div className="text-xl font-bold tabular-nums">{totalLtrs > 0 ? fmtNum(totalLtrs) : "—"}</div>
            <div className="text-[11px] uppercase text-muted-foreground">Total Ltrs</div>
          </div>
        </div>
      )}

      {/* View switch */}
      {!isLoading && runs.length > 0 && (
        <div className="grid grid-cols-2 gap-1 rounded-lg bg-muted p-1 text-sm sm:inline-grid sm:w-[320px]">
          {([["product", "Product-wise"], ["runs", "All runs"]] as const).map(([k, label]) => (
            <button
              key={k}
              type="button"
              onClick={() => setView(k)}
              className={cn(
                "rounded-md px-3 py-1.5 font-medium",
                view === k ? "bg-background shadow-sm" : "text-muted-foreground",
              )}
            >
              {label}
            </button>
          ))}
        </div>
      )}

      {/* List */}
      {isLoading ? (
        <div className="text-center py-12 text-muted-foreground">
          <Loader2 className="w-6 h-6 animate-spin mx-auto" />
        </div>
      ) : runs.length === 0 ? (
        <div className="text-center py-16 border border-dashed rounded-lg">
          <Factory className="mx-auto h-10 w-10 text-muted-foreground opacity-20 mb-3" />
          <p className="text-sm text-muted-foreground">No production found for the selected dates.</p>
        </div>
      ) : view === "product" ? (
        <div className="rounded-lg border divide-y">
          {byProduct.map((g, i) => (
            <div key={g.key} className="flex gap-2 px-3 py-2.5">
              <div className="w-6 shrink-0 pt-0.5 text-xs text-muted-foreground tabular-nums">{i + 1}.</div>
              <div className="min-w-0 flex-1">
                <div className="font-semibold leading-snug break-words">{g.name}</div>
                <QtyLtrs qty={g.qty} unit={g.unit} ltrs={g.ltrs} />
                <div className="text-[11px] text-muted-foreground mt-1">
                  {g.runs} {g.runs === 1 ? "run" : "runs"} · last {fmtDone(g.last)}
                </div>
              </div>
            </div>
          ))}
        </div>
      ) : (
        <div className="rounded-lg border divide-y">
          {runs.map((r, i) => (
            <div key={r.id} className="flex gap-2 px-3 py-2.5">
              <div className="w-6 shrink-0 pt-0.5 text-xs text-muted-foreground tabular-nums">{i + 1}.</div>
              <div className="min-w-0 flex-1">
                <div className="font-semibold leading-snug break-words">{r.name}</div>
                <QtyLtrs qty={r.qty} unit={r.unit} ltrs={r.ltrs} />
                <div className="text-[11px] text-muted-foreground mt-1">{fmtDone(r.completedAt)}</div>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
