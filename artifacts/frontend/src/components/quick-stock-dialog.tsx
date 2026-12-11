// Dashboard → Low Stock Alerts: tap an item to type the stock actually in
// hand. Same server call as the Stock Adjustment page
// (POST /products/stock-reconciliation, admin only), so the difference is
// logged as an adjustment and shows in the Adjustment Report.
import { useEffect, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Loader2, Save } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { useToast } from "@/hooks/use-toast";

export type QuickStockItem = { id: number; name: string; currentStock: number; unit: string; minStockThreshold?: number | null };

const REASONS = [
  "Physical count correction",
  "Data entry error correction",
  "Damaged goods",
  "Theft / shrinkage",
  "Supplier short delivery",
  "Expired / disposed stock",
  "Other",
];

const fmt = (n: number) => n.toLocaleString("en-IN", { maximumFractionDigits: 3 });

export function QuickStockDialog({ item, onClose }: { item: QuickStockItem | null; onClose: () => void }) {
  const queryClient = useQueryClient();
  const { toast } = useToast();
  const [count, setCount] = useState("");
  const [reason, setReason] = useState(REASONS[0]);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (item) { setCount(""); setReason(REASONS[0]); }
  }, [item]);

  const system = Number(item?.currentStock ?? 0);
  const counted = count.trim() === "" ? null : Number(count);
  const valid = counted !== null && Number.isFinite(counted) && counted >= 0;
  const diff = valid ? Number((counted! - system).toFixed(3)) : 0;

  const save = async () => {
    if (!item || !valid || diff === 0) return;
    setSaving(true);
    try {
      const res = await fetch("/api/products/stock-reconciliation", {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ items: [{ productId: item.id, countedStock: counted, reason }] }),
      });
      if (!res.ok) {
        const body = await res.json().catch(() => null);
        throw new Error(body?.error ?? "Server error");
      }
      toast({ title: "Stock updated", description: `${item.name}: ${fmt(system)} → ${fmt(counted!)} ${item.unit}` });
      // Low-stock list, products, stock value and capital all depend on stock.
      await queryClient.invalidateQueries({
        predicate: (q) => {
          const k = String(Array.isArray(q.queryKey) ? q.queryKey[0] : q.queryKey);
          return /low-stock|products|dashboard|capital|stock|workload|inventory/i.test(k);
        },
      });
      onClose();
    } catch (e: any) {
      toast({ title: "Could not update stock", description: e?.message ?? "Please try again.", variant: "destructive" });
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open={!!item} onOpenChange={(o) => { if (!o && !saving) onClose(); }}>
      <DialogContent className="max-w-sm" data-testid="dialog-quick-stock">
        <DialogHeader>
          <DialogTitle className="leading-snug break-words">{item?.name}</DialogTitle>
          <DialogDescription>Type the stock you actually have. The difference is adjusted and saved in the Stock Adjustment report.</DialogDescription>
        </DialogHeader>

        <div className="space-y-4">
          <div className="grid grid-cols-2 gap-2 text-sm">
            <div className="rounded-md border p-2">
              <div className="text-xs text-muted-foreground">Stock in system</div>
              <div className={`font-mono font-semibold ${system <= 0 ? "text-destructive" : ""}`}>{fmt(system)} {item?.unit}</div>
            </div>
            <div className="rounded-md border p-2">
              <div className="text-xs text-muted-foreground">Minimum</div>
              <div className="font-mono">{fmt(Number(item?.minStockThreshold ?? 0))} {item?.unit}</div>
            </div>
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="quick-stock-count">Actual stock in hand ({item?.unit})</Label>
            <Input
              id="quick-stock-count"
              type="number"
              inputMode="decimal"
              min={0}
              step="any"
              autoFocus
              value={count}
              onChange={(e) => setCount(e.target.value)}
              onKeyDown={(e) => { if (e.key === "Enter") save(); }}
              placeholder="e.g. 25"
              data-testid="input-quick-stock-count"
            />
            {valid && (
              <p className={`text-xs ${diff > 0 ? "text-green-700" : diff < 0 ? "text-destructive" : "text-muted-foreground"}`} data-testid="text-quick-stock-diff">
                {diff === 0 ? "Same as system — nothing to change." : diff > 0 ? `+${fmt(diff)} ${item?.unit} will be added` : `${fmt(diff)} ${item?.unit} will be reduced`}
              </p>
            )}
            {counted !== null && !valid && <p className="text-xs text-destructive">Enter 0 or more.</p>}
          </div>

          <div className="space-y-1.5">
            <Label>Reason</Label>
            <Select value={reason} onValueChange={setReason}>
              <SelectTrigger data-testid="select-quick-stock-reason"><SelectValue /></SelectTrigger>
              <SelectContent>
                {REASONS.map((r) => <SelectItem key={r} value={r}>{r}</SelectItem>)}
              </SelectContent>
            </Select>
          </div>
        </div>

        <DialogFooter className="gap-2">
          <Button variant="outline" onClick={onClose} disabled={saving}>Cancel</Button>
          <Button onClick={save} disabled={!valid || diff === 0 || saving} data-testid="button-save-quick-stock">
            {saving ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <Save className="mr-2 h-4 w-4" />}
            Save Stock
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
