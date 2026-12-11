// Accounts / Cash Book: "I have exactly this much now". The account's balance
// becomes the typed amount and the difference (+ or −) is saved as one
// "Balance Adjustment" entry in the Cash Book (POST /accounts/:id/set-balance).
import { useEffect, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Loader2, Save } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { useToast } from "@/hooks/use-toast";

export type SetBalanceAccount = { id: number; name: string; type?: string; currentBalance: number | string };

const rs = (n: number) =>
  new Intl.NumberFormat("en-IN", { style: "currency", currency: "INR", maximumFractionDigits: 2 }).format(n);

export function SetBalanceDialog({ account, onClose }: { account: SetBalanceAccount | null; onClose: () => void }) {
  const queryClient = useQueryClient();
  const { toast } = useToast();
  const [value, setValue] = useState("");
  const [notes, setNotes] = useState("");
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (account) { setValue(""); setNotes(""); }
  }, [account]);

  const current = Math.round(Number(account?.currentBalance ?? 0) * 100) / 100;
  const actual = value.trim() === "" ? null : Number(value);
  const valid = actual !== null && Number.isFinite(actual);
  const diff = valid ? Math.round((actual! - current) * 100) / 100 : 0;

  const save = async () => {
    if (!account || !valid || diff === 0) return;
    setSaving(true);
    try {
      const res = await fetch(`/api/accounts/${account.id}/set-balance`, {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ actualBalance: actual, notes: notes.trim() || null }),
      });
      const body = await res.json().catch(() => null);
      if (!res.ok) throw new Error(body?.error ?? "Server error");
      toast({
        title: `${account.name} balance set to ${rs(actual!)}`,
        description: `${diff > 0 ? "+" : "−"}${rs(Math.abs(diff))} saved as a Balance Adjustment in the Cash Book.`,
      });
      // Balances show on Accounts, Cash Book, dashboard (capital) and reports.
      await queryClient.invalidateQueries({
        predicate: (q) => /account|cashbook|capital|dashboard|finance|ledger|day-book|daybook/i.test(String((q.queryKey as unknown[])[0])),
      });
      onClose();
    } catch (e: any) {
      toast({ title: "Could not set balance", description: e?.message ?? "Please try again.", variant: "destructive" });
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open={!!account} onOpenChange={(o) => { if (!o && !saving) onClose(); }}>
      <DialogContent className="max-w-sm" data-testid="dialog-set-balance">
        <DialogHeader>
          <DialogTitle>Set balance — {account?.name}</DialogTitle>
          <DialogDescription>
            Type the money you actually have in this account right now. The difference is saved as a "Balance Adjustment" entry in the Cash Book.
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-4">
          <div className="rounded-md border p-2 text-sm">
            <div className="text-xs text-muted-foreground">Balance in the books</div>
            <div className={`font-semibold tabular-nums ${current < 0 ? "text-destructive" : ""}`} data-testid="text-set-balance-current">{rs(current)}</div>
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="set-balance-actual">Actual balance now (₹)</Label>
            <Input
              id="set-balance-actual"
              type="number"
              inputMode="decimal"
              step="any"
              autoFocus
              value={value}
              onChange={(e) => setValue(e.target.value)}
              onKeyDown={(e) => { if (e.key === "Enter") save(); }}
              placeholder="e.g. 12500"
              data-testid="input-set-balance-actual"
            />
            {valid && (
              <p className={`text-xs ${diff > 0 ? "text-green-700" : diff < 0 ? "text-destructive" : "text-muted-foreground"}`} data-testid="text-set-balance-diff">
                {diff === 0
                  ? "Same as the books — nothing to change."
                  : diff > 0
                    ? `+${rs(diff)} will be added (Cash In)`
                    : `−${rs(Math.abs(diff))} will be reduced (Cash Out)`}
              </p>
            )}
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="set-balance-notes">Note <span className="text-xs text-muted-foreground">(optional)</span></Label>
            <Input
              id="set-balance-notes"
              value={notes}
              maxLength={200}
              onChange={(e) => setNotes(e.target.value)}
              placeholder="e.g. Cash counted at closing"
              data-testid="input-set-balance-notes"
            />
          </div>
        </div>

        <DialogFooter className="gap-2">
          <Button variant="outline" onClick={onClose} disabled={saving}>Cancel</Button>
          <Button onClick={save} disabled={!valid || diff === 0 || saving} data-testid="button-save-set-balance">
            {saving ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <Save className="mr-2 h-4 w-4" />}
            Set Balance
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
