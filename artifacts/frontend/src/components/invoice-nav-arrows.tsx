// Bill screen: ← / → to the previous / next bill (by bill date), as big
// round buttons at the middle of the left and right edge, a small pair in the
// toolbar, and the keyboard arrow keys. Neighbours come from
// GET /invoices/:id/neighbors, which applies the same visibility as opening
// the bill.

import { useEffect } from "react";
import { useQuery } from "@tanstack/react-query";
import { useLocation } from "wouter";
import { Button } from "@/components/ui/button";
import { ChevronLeft, ChevronRight } from "lucide-react";

interface Neighbor { id: number; invoiceNo: string }
interface Neighbors { prev: Neighbor | null; next: Neighbor | null }

export function useInvoiceNeighbors(id: number) {
  return useQuery<Neighbors>({
    queryKey: ["invoice-neighbors", id],
    queryFn: async () => {
      const r = await fetch(`/api/invoices/${id}/neighbors`, { credentials: "include" });
      if (!r.ok) return { prev: null, next: null };
      return r.json();
    },
    enabled: Number.isFinite(id),
    staleTime: 30_000,
  });
}

function useOpen(search: string) {
  const [, setLocation] = useLocation();
  // Keep ?from=… so Back still returns to where the first bill was opened;
  // replace history so Back doesn't walk through every bill viewed.
  return (n: Neighbor | null) => {
    if (n) setLocation(`/invoices/${n.id}${search}`, { replace: true });
  };
}

export function InvoiceNavArrows({ id, search }: { id: number; search: string }) {
  const { data } = useInvoiceNeighbors(id);
  const open = useOpen(search);
  const prev = data?.prev ?? null;
  const next = data?.next ?? null;

  // ← / → keys, unless typing in a field or a dialog is open.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
      const t = e.target as HTMLElement | null;
      if (t && (t.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(t.tagName))) return;
      if (document.querySelector("[role=dialog]")) return;
      if (e.key === "ArrowLeft" && prev) { e.preventDefault(); open(prev); }
      if (e.key === "ArrowRight" && next) { e.preventDefault(); open(next); }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [prev, next]); // eslint-disable-line react-hooks/exhaustive-deps

  const side = "fixed top-1/2 -translate-y-1/2 z-30 h-11 w-11 sm:h-12 sm:w-12 rounded-full shadow-lg print:hidden no-print";
  return (
    <>
      {prev && (
        <Button
          variant="secondary"
          size="icon"
          className={`${side} left-1 sm:left-3 opacity-80 hover:opacity-100`}
          onClick={() => open(prev)}
          title={`Previous bill: ${prev.invoiceNo} (←)`}
          aria-label={`Previous bill ${prev.invoiceNo}`}
          data-testid="button-invoice-prev"
        >
          <ChevronLeft className="h-6 w-6" />
        </Button>
      )}
      {next && (
        <Button
          variant="secondary"
          size="icon"
          className={`${side} right-1 sm:right-3 opacity-80 hover:opacity-100`}
          onClick={() => open(next)}
          title={`Next bill: ${next.invoiceNo} (→)`}
          aria-label={`Next bill ${next.invoiceNo}`}
          data-testid="button-invoice-next"
        >
          <ChevronRight className="h-6 w-6" />
        </Button>
      )}
    </>
  );
}

// Small ‹ › pair for the top toolbar, showing which bills they lead to.
export function InvoiceNavToolbar({ id, search }: { id: number; search: string }) {
  const { data } = useInvoiceNeighbors(id);
  const open = useOpen(search);
  if (!data || (!data.prev && !data.next)) return null;
  return (
    <div className="flex items-center gap-1 print:hidden no-print" data-testid="invoice-nav-toolbar">
      <Button variant="outline" size="sm" className="h-8 px-2" disabled={!data.prev} onClick={() => open(data.prev)} title={data.prev ? `Previous: ${data.prev.invoiceNo}` : "No older bill"}>
        <ChevronLeft className="h-4 w-4" /><span className="hidden md:inline ml-0.5">Prev</span>
      </Button>
      <Button variant="outline" size="sm" className="h-8 px-2" disabled={!data.next} onClick={() => open(data.next)} title={data.next ? `Next: ${data.next.invoiceNo}` : "No newer bill"}>
        <span className="hidden md:inline mr-0.5">Next</span><ChevronRight className="h-4 w-4" />
      </Button>
    </div>
  );
}
