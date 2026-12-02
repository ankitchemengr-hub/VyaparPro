// Settings → Billing Scan: whether Billing shows a scan box, what a scan
// looks up (barcode / QR, or part no.), and how the qty works — +1 per scan
// (scan the same code again to raise it) or ask the qty after each scan.
// Billing reads this through GET /settings (billingScan).

import { useEffect, useState } from "react";
import { useGetAppSettings, useUpdateAppSettings, getGetAppSettingsQueryKey } from "@workspace/api-client-react";
import { useQueryClient } from "@tanstack/react-query";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Loader2, ScanBarcode } from "lucide-react";
import { useToast } from "@/hooks/use-toast";

type Mode = "off" | "barcode" | "part_no";
type Qty = "add_one" | "ask";

function Choice<T extends string>({ value, current, onPick, title, text, testId }: {
  value: T; current: T; onPick: (v: T) => void; title: string; text: string; testId: string;
}) {
  const on = value === current;
  return (
    <button
      type="button"
      onClick={() => onPick(value)}
      className={`text-left rounded-lg border p-3 transition-colors ${on ? "border-primary bg-primary/5 ring-1 ring-primary" : "hover:bg-accent/40"}`}
      data-testid={testId}
    >
      <div className="flex items-center gap-2">
        <span className={`h-4 w-4 rounded-full border-2 ${on ? "border-primary bg-primary" : "border-muted-foreground/40"}`} />
        <span className="font-medium text-sm">{title}</span>
      </div>
      <p className="text-xs text-muted-foreground mt-1 pl-6">{text}</p>
    </button>
  );
}

export function BillingScanPanel() {
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const { data: settings, isLoading } = useGetAppSettings();
  const update = useUpdateAppSettings();
  const [mode, setMode] = useState<Mode>("off");
  const [qty, setQty] = useState<Qty>("add_one");

  useEffect(() => {
    if (!settings?.billingScan) return;
    setMode(settings.billingScan.mode as Mode);
    setQty(settings.billingScan.qty as Qty);
  }, [settings]);

  const dirty = !!settings?.billingScan && (settings.billingScan.mode !== mode || settings.billingScan.qty !== qty);

  const save = () => {
    update.mutate(
      { data: { billingScan: { mode, qty } } },
      {
        onSuccess: (updated) => {
          queryClient.setQueryData(getGetAppSettingsQueryKey(), updated);
          toast({ title: "Billing scan saved", description: mode === "off" ? "The scan box is hidden on Billing." : "Billing now shows the scan box." });
        },
        onError: (err: any) => toast({ title: "Save failed", description: err?.message, variant: "destructive" }),
      },
    );
  };

  if (isLoading || !settings) return <div className="py-8 text-center text-muted-foreground">Loading…</div>;

  return (
    <Card>
      <CardHeader>
        <div className="flex items-center gap-2">
          <ScanBarcode className="h-5 w-5 text-primary" />
          <CardTitle>Billing Scan</CardTitle>
        </div>
        <CardDescription>
          Bill with a barcode scanner (or a phone scanner app). When this is off, Billing shows no scan box.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-5">
        <div className="space-y-2">
          <div className="text-sm font-semibold">1. Scan to bill with</div>
          <div className="grid gap-2 sm:grid-cols-3">
            <Choice<Mode> value="off" current={mode} onPick={setMode} title="Off" text="No scan box on Billing." testId="scan-mode-off" />
            <Choice<Mode> value="barcode" current={mode} onPick={setMode} title="Barcode / QR" text="Finds the product by its Barcode (or Item Code — what the Barcode Generator prints)." testId="scan-mode-barcode" />
            <Choice<Mode> value="part_no" current={mode} onPick={setMode} title="Part No." text="Finds the product by its Part No. (or Item Code)." testId="scan-mode-part" />
          </div>
        </div>

        {mode !== "off" && (
          <div className="space-y-2">
            <div className="text-sm font-semibold">2. Quantity</div>
            <div className="grid gap-2 sm:grid-cols-2">
              <Choice<Qty> value="add_one" current={qty} onPick={setQty} title="+1 per scan" text="Each scan adds 1. Scan the same item again and its qty goes up." testId="scan-qty-one" />
              <Choice<Qty> value="ask" current={qty} onPick={setQty} title="Scan, then type the qty" text="After a scan, type how many and press Enter." testId="scan-qty-ask" />
            </div>
          </div>
        )}

        <div className="flex justify-end">
          <Button onClick={save} disabled={!dirty || update.isPending} data-testid="button-save-billing-scan">
            {update.isPending && <Loader2 className="w-4 h-4 mr-2 animate-spin" />}Save
          </Button>
        </div>
      </CardContent>
    </Card>
  );
}
