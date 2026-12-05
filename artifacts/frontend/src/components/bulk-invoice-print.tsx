// Prints several invoices in one go, from the Invoices list's tick boxes.
//
//  - "full": every selected bill as its regular printed invoice (its own
//    template and GST / Non-GST print settings), one bill per page.
//  - "list": one summary sheet — bill no, date, customer, type, amount,
//    paid, balance — with the totals underneath.
//
// Same print shell as a single invoice (InvoiceTemplateRenderer): the app is
// hidden during print and only the portaled `.invoice-print-portal` prints.
// Here there is ONE portal holding all sheets, each ending in a page break.

import { useEffect, useMemo, useRef } from "react";
import { createPortal } from "react-dom";
import { useQueries } from "@tanstack/react-query";
import {
  getInvoice,
  getGetInvoiceQueryKey,
  useGetPrintSettings,
  useListProducts,
} from "@workspace/api-client-react";
import { format } from "date-fns";
import { Loader2 } from "lucide-react";
import { getTemplate } from "@/components/invoice-templates/registry";
import { computeTotals, getPrintCss, getWatermarkCss } from "@/components/invoice-templates/helpers";
import { FALLBACK_PRINT_SETTINGS } from "@/components/invoice-templates/defaults";
import { printSettingsFor, type ProductMaps, type PrintSettings } from "@/components/invoice-templates/types";
import { useCompanyLogo } from "@/hooks/use-company-logo";

export type BulkPrintMode = "full" | "list";

export interface BulkPrintRow {
  id: number;
  invoiceNo: string;
  invoiceDate: string;
  invoiceType: string;
  customerName: string | null;
  grandTotal: number;
  amountPaid: number;
  balanceDue: number;
  status: string;
}

const TYPE_LABELS: Record<string, string> = {
  gst: "GST",
  non_gst: "Non-GST",
  quotation: "Quotation",
  proforma_invoice: "Proforma",
  bill_of_supply: "Bill of Supply",
  delivery_challan: "Delivery Challan",
  sale_order: "Sale Order",
};

const inr = (n: number) =>
  "₹" + Number(n || 0).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

// Totals of the bills ticked in the list; cancelled bills are left out.
export function bulkTotals(rows: BulkPrintRow[]) {
  const live = rows.filter((r) => r.status !== "cancelled");
  const sum = (f: (r: BulkPrintRow) => number) => live.reduce((s, r) => s + (Number(f(r)) || 0), 0);
  return {
    count: rows.length,
    billed: sum((r) => r.grandTotal),
    gst: sum((r) => (r.invoiceType === "gst" ? r.grandTotal : 0)),
    nonGst: sum((r) => (r.invoiceType === "gst" ? 0 : r.grandTotal)),
    paid: sum((r) => r.amountPaid),
    balance: sum((r) => r.balanceDue),
  };
}

function useAfterPrint(ready: boolean, onDone: () => void) {
  const done = useRef(onDone);
  done.current = onDone;
  useEffect(() => {
    if (!ready) return;
    let finished = false;
    const finish = () => {
      if (finished) return;
      finished = true;
      done.current();
    };
    window.addEventListener("afterprint", finish);
    // Let images (logo, QR) paint before the print dialog snapshots the page.
    const t = window.setTimeout(() => {
      window.print();
    }, 600);
    return () => {
      window.clearTimeout(t);
      window.removeEventListener("afterprint", finish);
    };
  }, [ready]);
}

const MULTI_PAGE_CSS = `
  @media print {
    /* Many sheets: let the portal flow over pages instead of being pinned. */
    .invoice-print-portal { position: static !important; }
    .bulk-print-page { break-after: page; page-break-after: always; }
    .bulk-print-page:last-child { break-after: auto; page-break-after: auto; }
  }
`;

function Overlay({ text }: { text: string }) {
  return (
    <div className="fixed inset-0 z-[100] flex items-center justify-center bg-background/70 print:hidden">
      <div className="flex items-center gap-2 rounded-lg border bg-background px-4 py-3 text-sm shadow">
        <Loader2 className="h-4 w-4 animate-spin" /> {text}
      </div>
    </div>
  );
}

function FullPrint({ ids, onDone }: { ids: number[]; onDone: () => void }) {
  const results = useQueries({
    queries: ids.map((id) => ({
      queryKey: getGetInvoiceQueryKey(id),
      queryFn: () => getInvoice(id),
      staleTime: 30_000,
    })),
  });
  const { data: settingsData, isLoading: settingsLoading } = useGetPrintSettings();
  const { data: products, isLoading: productsLoading } = useListProducts({});
  const logo = useCompanyLogo();

  const maps: ProductMaps = useMemo(
    () => ({
      lpbByProduct: new Map((products ?? []).map((p: any) => [p.id, Number(p.litersPerBox ?? 0) || 0])),
      upbByProduct: new Map((products ?? []).map((p: any) => [p.id, Number(p.unitsPerBox ?? 0) || 0])),
      mrpProducts: new Set((products ?? []).filter((p: any) => p.showMrpOnInvoice).map((p: any) => p.id)),
    }),
    [products],
  );

  const loaded = results.filter((r) => r.isSuccess).length;
  const allSettled = results.every((r) => !r.isLoading);
  const ready = allSettled && !settingsLoading && !productsLoading;
  const invoices = results.map((r) => r.data).filter(Boolean) as any[];

  useAfterPrint(ready && invoices.length > 0, onDone);
  useEffect(() => {
    if (ready && invoices.length === 0) onDone();
  }, [ready, invoices.length, onDone]);

  const base = { ...(settingsData ?? FALLBACK_PRINT_SETTINGS), logo } as PrintSettings;
  const first = invoices[0];
  const firstSettings = printSettingsFor(base, first?.invoiceType);
  const firstMeta = getTemplate(firstSettings.defaultTemplate);
  const css = first
    ? getPrintCss(firstMeta, firstSettings.paperSize, firstSettings.orientation) +
      getWatermarkCss(firstSettings.watermarkImage, firstSettings.showWatermark) +
      MULTI_PAGE_CSS
    : "";

  return (
    <>
      {!ready && <Overlay text={`Loading bills ${loaded}/${ids.length}…`} />}
      {ready && invoices.length > 0 && (
        <>
          <style>{css}</style>
          {createPortal(
            <div className="invoice-print-portal" aria-hidden="true">
              {invoices.map((inv) => {
                const s = printSettingsFor(base, inv.invoiceType);
                const meta = getTemplate(s.defaultTemplate);
                const Template = meta.component;
                return (
                  <div key={inv.id} className="bulk-print-page">
                    <Template invoice={inv} maps={maps} settings={s} computed={computeTotals(inv, maps)} />
                  </div>
                );
              })}
            </div>,
            document.body,
          )}
        </>
      )}
    </>
  );
}

const LIST_CSS = `
  .invoice-print-portal { display: none; }
  @page { size: A4 portrait; margin: 10mm; }
  @media print {
    html, body { background: #fff !important; margin: 0 !important; padding: 0 !important; }
    #root { display: none !important; }
    body > *:not(.invoice-print-portal) { display: none !important; }
    .invoice-print-portal { display: block !important; color: #000; font: 11px/1.35 system-ui, sans-serif; }
    .bulk-list h1 { font-size: 15px; font-weight: 700; margin: 0 0 2px; }
    .bulk-list .sub { font-size: 10px; color: #444; margin-bottom: 8px; }
    .bulk-list table { width: 100%; border-collapse: collapse; }
    .bulk-list th, .bulk-list td { border: 1px solid #999; padding: 3px 5px; text-align: left; }
    .bulk-list th { background: #eee; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
    .bulk-list td.n, .bulk-list th.n { text-align: right; white-space: nowrap; }
    .bulk-list tfoot td { font-weight: 700; background: #f5f5f5; }
    .bulk-list .cx { text-decoration: line-through; color: #777; }
    .bulk-list .sum { margin-top: 10px; display: grid; grid-template-columns: repeat(5, 1fr); gap: 6px; }
    .bulk-list .sum div { border: 1px solid #999; padding: 4px 6px; }
    .bulk-list .sum b { display: block; font-size: 12px; }
    .bulk-list thead { display: table-header-group; }
    .bulk-list tr { break-inside: avoid; }
  }
`;

function ListPrint({ rows, title, onDone }: { rows: BulkPrintRow[]; title: string; onDone: () => void }) {
  useAfterPrint(true, onDone);
  const t = bulkTotals(rows);
  return (
    <>
      <style>{LIST_CSS}</style>
      {createPortal(
        <div className="invoice-print-portal bulk-list" aria-hidden="true">
          <h1>{title} — {rows.length} selected</h1>
          <div className="sub">Printed {format(new Date(), "dd MMM yyyy, hh:mm a")}</div>
          <table>
            <thead>
              <tr>
                <th>#</th>
                <th>Bill No</th>
                <th>Date</th>
                <th>Customer</th>
                <th>Type</th>
                <th className="n">Amount</th>
                <th className="n">Paid</th>
                <th className="n">Balance</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r, i) => (
                <tr key={r.id} className={r.status === "cancelled" ? "cx" : undefined}>
                  <td>{i + 1}</td>
                  <td>{r.invoiceNo}</td>
                  <td>{format(new Date(r.invoiceDate), "dd-MM-yy")}</td>
                  <td>{r.customerName || "Cash Sale"}</td>
                  <td>{TYPE_LABELS[r.invoiceType] ?? r.invoiceType}{r.status === "cancelled" ? " (Cancelled)" : ""}</td>
                  <td className="n">{inr(r.grandTotal)}</td>
                  <td className="n">{inr(r.amountPaid)}</td>
                  <td className="n">{inr(r.balanceDue)}</td>
                </tr>
              ))}
            </tbody>
            <tfoot>
              <tr>
                <td colSpan={5}>Total (cancelled bills not counted)</td>
                <td className="n">{inr(t.billed)}</td>
                <td className="n">{inr(t.paid)}</td>
                <td className="n">{inr(t.balance)}</td>
              </tr>
            </tfoot>
          </table>
          <div className="sum">
            <div>Bill Amount<b>{inr(t.billed)}</b></div>
            <div>GST Bills<b>{inr(t.gst)}</b></div>
            <div>Non-GST Bills<b>{inr(t.nonGst)}</b></div>
            <div>Paid<b>{inr(t.paid)}</b></div>
            <div>Balance<b>{inr(t.balance)}</b></div>
          </div>
        </div>,
        document.body,
      )}
    </>
  );
}

export function BulkInvoicePrint({
  mode,
  rows,
  title,
  onDone,
}: {
  mode: BulkPrintMode;
  rows: BulkPrintRow[];
  title: string;
  onDone: () => void;
}) {
  if (mode === "list") return <ListPrint rows={rows} title={title} onDone={onDone} />;
  return <FullPrint ids={rows.map((r) => r.id)} onDone={onDone} />;
}
