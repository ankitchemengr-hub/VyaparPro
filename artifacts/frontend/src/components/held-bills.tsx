// Hold a bill while billing: the half-made bill is parked (customer, items,
// rates, discount…) and a fresh bill opens; "Held" lists the parked bills to
// resume or delete. Kept in this browser's storage, per company and user.
import { format } from "date-fns";
import { Play, Trash2, PauseCircle } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";

export interface HeldBill {
  id: string;
  heldAt: string;
  customer: any;
  docType: string;
  invoiceSubtype: "gst" | "non_gst";
  invoiceDate: string;
  placeOfSupply: string;
  items: any[];
  freight: number;
  billDiscount: number;
  salesmanId: number | null;
  total: number;
}

const MAX_HELD = 20;
export const heldKey = (companyId: number | null | undefined, userId: number | null | undefined) =>
  `held-bills-${companyId ?? "x"}-${userId ?? "x"}`;

export function loadHeld(key: string): HeldBill[] {
  try {
    const v = JSON.parse(localStorage.getItem(key) ?? "[]");
    return Array.isArray(v) ? v : [];
  } catch {
    return [];
  }
}

export function saveHeld(key: string, bills: HeldBill[]): boolean {
  try {
    localStorage.setItem(key, JSON.stringify(bills.slice(0, MAX_HELD)));
    return true;
  } catch {
    return false;
  }
}

export function HeldBillsDialog({
  open, onOpenChange, bills, onResume, onDelete,
}: {
  open: boolean;
  onOpenChange: (o: boolean) => void;
  bills: HeldBill[];
  onResume: (b: HeldBill) => void;
  onDelete: (b: HeldBill) => void;
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <PauseCircle className="h-5 w-5 text-amber-600" /> Held bills
          </DialogTitle>
          <DialogDescription>
            Resume a bill to finish it. The bill on screen (if it has items) is held in its place.
          </DialogDescription>
        </DialogHeader>
        {bills.length === 0 ? (
          <p className="py-6 text-center text-sm text-muted-foreground">No held bills.</p>
        ) : (
          <div className="max-h-[60vh] overflow-y-auto divide-y rounded-lg border">
            {bills.map((b) => (
              <div key={b.id} className="flex items-center gap-2 p-3" data-testid={`held-bill-${b.id}`}>
                <div className="min-w-0 flex-1">
                  <div className="font-semibold truncate">{b.customer?.name || "No customer yet"}</div>
                  <div className="text-xs text-muted-foreground">
                    {b.items.length} item{b.items.length === 1 ? "" : "s"} · ₹{Number(b.total || 0).toLocaleString("en-IN")} ·{" "}
                    {b.invoiceSubtype === "gst" && b.docType === "invoice" ? "GST" : b.docType === "invoice" ? "Non-GST" : b.docType} ·{" "}
                    held {format(new Date(b.heldAt), "dd MMM, hh:mm a")}
                  </div>
                </div>
                <Button size="sm" onClick={() => onResume(b)} data-testid={`button-resume-held-${b.id}`}>
                  <Play className="h-3.5 w-3.5 mr-1" /> Resume
                </Button>
                <Button
                  size="icon"
                  variant="ghost"
                  className="h-8 w-8 text-destructive hover:text-destructive"
                  onClick={() => onDelete(b)}
                  aria-label="Delete held bill"
                  data-testid={`button-delete-held-${b.id}`}
                >
                  <Trash2 className="h-4 w-4" />
                </Button>
              </div>
            ))}
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
