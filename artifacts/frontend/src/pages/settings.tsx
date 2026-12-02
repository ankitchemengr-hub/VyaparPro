import React, { useState, useEffect, useCallback } from "react";
import { useLocation, useSearch } from "wouter";
import { useGetRolePermissions, useUpdateRolePermissions } from "@workspace/api-client-react";
import { useQueryClient } from "@tanstack/react-query";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Switch } from "@/components/ui/switch";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { NumberInput } from "@/components/ui/number-input";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import { Tabs, TabsContent } from "@/components/ui/tabs";
import { useToast } from "@/hooks/use-toast";
import { ShieldCheck, Save, Printer, Hash, RefreshCw, Loader2, Building2, PieChart, Database, Upload, ArrowLeft, ChevronRight, Barcode, Award, ScanBarcode } from "lucide-react";
import { PrintSettingsPanel } from "@/components/settings/PrintSettingsPanel";
import { CompanyProfilePanel } from "@/components/settings/CompanyProfilePanel";
import { DashboardChartsPanel } from "@/components/settings/DashboardChartsPanel";
import { BillingScanPanel } from "@/components/settings/BillingScanPanel";
import { NonGstCleanupPanel } from "@/components/settings/NonGstCleanupPanel";
import { DataImportPanel } from "@/components/settings/DataImportPanel";
import { BarcodeGeneratorPanel } from "@/components/settings/BarcodeGeneratorPanel";
import { BrandLogosPanel } from "@/components/settings/BrandLogosPanel";
import { InfoTip } from "@/components/info-tip";
import { PaymentSyncPanel } from "@/pages/payment-sync";
import { usePlan } from "@/lib/plan";

const TYPE_LABELS: Record<string, string> = {
  invoice: "Invoice",
  gst_invoice: "GST Invoice",
  bill_of_supply: "Bill of Supply",
  proforma_invoice: "Proforma Invoice",
  quotation: "Quotation",
  sale_return: "Sale Return (Credit Note)",
  delivery_challan: "Delivery Challan",
  payment_receipt: "Payment Receipt",
  sale_order: "Sale Order",
  purchase_order: "Purchase Order",
  purchase_invoice: "Purchase Invoice",
  purchase_return: "Purchase Return",
  order: "Customer Order",
  job_card: "Job Card (Manufacturing)",
};

const MONTH_ABBR = ["JAN","FEB","MAR","APR","MAY","JUN","JUL","AUG","SEP","OCT","NOV","DEC"];

function computePreview(formatString: string, nextNumber: number): string {
  if (!formatString) return String(nextNumber);
  const d = new Date();
  const y4 = String(d.getFullYear());
  const y2 = y4.slice(-2);
  const mm = String(d.getMonth() + 1).padStart(2, "0");
  const mmm = MONTH_ABBR[d.getMonth()];
  const startYear = d.getMonth() >= 3 ? d.getFullYear() : d.getFullYear() - 1;
  const fy = `${String(startYear).slice(-2)}-${String(startYear + 1).slice(-2)}`;
  return formatString
    .replace(/YYYY/g, y4).replace(/YY/g, y2)
    .replace(/MMM/g, mmm).replace(/MM/g, mm)
    .replace(/FY/g, fy).replace(/SEQ/g, String(nextNumber));
}

interface SeriesItem {
  seriesType: string;
  formatString: string | null;
  nextNumber: number;
  resetRule: string;
  preview?: string;
}

interface EditState {
  formatString: string;
  nextNumber: number;
  resetMonthly: boolean;
  dirty: boolean;
}

function SequencesTab() {
  const { toast } = useToast();
  const [series, setSeries] = useState<SeriesItem[]>([]);
  const [edits, setEdits] = useState<Record<string, EditState>>({});
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState<Record<string, boolean>>({});

  const loadSeries = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch("/api/number-series", { credentials: "include" });
      if (!res.ok) throw new Error("Failed to load");
      const data: SeriesItem[] = await res.json();
      setSeries(data);
      const initEdits: Record<string, EditState> = {};
      data.forEach((s) => {
        initEdits[s.seriesType] = {
          formatString: s.formatString ?? "",
          nextNumber: s.nextNumber,
          resetMonthly: s.resetRule === "monthly",
          dirty: false,
        };
      });
      setEdits(initEdits);
    } catch {
      toast({ title: "Failed to load document sequences", variant: "destructive" });
    } finally {
      setLoading(false);
    }
  }, [toast]);

  useEffect(() => { loadSeries(); }, [loadSeries]);

  const handleChange = (type: string, field: keyof EditState, value: string | number | boolean) => {
    setEdits((prev) => ({
      ...prev,
      [type]: { ...prev[type], [field]: value, dirty: true },
    }));
  };

  const handleSave = async (type: string) => {
    const edit = edits[type];
    if (!edit) return;
    setSaving((prev) => ({ ...prev, [type]: true }));
    try {
      const res = await fetch(`/api/number-series/${type}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify({
          formatString: edit.formatString || undefined,
          nextNumber: Number(edit.nextNumber),
          resetRule: edit.resetMonthly ? "monthly" : "never",
        }),
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(err.error ?? "Save failed");
      }
      const updated: SeriesItem = await res.json();
      setSeries((prev) => prev.map((s) => s.seriesType === type ? updated : s));
      setEdits((prev) => ({
        ...prev,
        [type]: {
          formatString: updated.formatString ?? "",
          nextNumber: updated.nextNumber,
          resetMonthly: updated.resetRule === "monthly",
          dirty: false,
        },
      }));
      toast({ title: `${TYPE_LABELS[type] ?? type} sequence saved` });
    } catch (err: any) {
      toast({ title: "Save failed", description: err.message, variant: "destructive" });
    } finally {
      setSaving((prev) => ({ ...prev, [type]: false }));
    }
  };

  if (loading) {
    return (
      <div className="flex justify-center items-center py-16">
        <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" />
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <div>
          <p className="text-sm text-muted-foreground">
            Configure how document numbers are generated. Use tokens:{" "}
            <code className="text-xs bg-muted px-1 rounded">SEQ</code>{" "}
            <code className="text-xs bg-muted px-1 rounded">MM</code>{" "}
            <code className="text-xs bg-muted px-1 rounded">MMM</code>{" "}
            <code className="text-xs bg-muted px-1 rounded">YYYY</code>{" "}
            <code className="text-xs bg-muted px-1 rounded">YY</code>{" "}
            <code className="text-xs bg-muted px-1 rounded">FY</code>
          </p>
        </div>
        <Button variant="outline" size="sm" onClick={loadSeries}>
          <RefreshCw className="h-3.5 w-3.5 mr-1.5" /> Refresh
        </Button>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-3 gap-4">
        {series.map((s) => {
          const edit = edits[s.seriesType];
          if (!edit) return null;
          const preview = computePreview(edit.formatString, edit.nextNumber);
          return (
            <Card key={s.seriesType} className={edit.dirty ? "border-primary/50 shadow-sm" : ""}>
              <CardHeader className="pb-3 pt-4 px-4">
                <CardTitle className="text-sm font-semibold">
                  {TYPE_LABELS[s.seriesType] ?? s.seriesType}
                </CardTitle>
              </CardHeader>
              <CardContent className="px-4 pb-4 space-y-3">
                <div className="space-y-1">
                  <Label className="text-xs text-muted-foreground">Format</Label>
                  <Input
                    className="font-mono text-sm h-8"
                    value={edit.formatString}
                    onChange={(e) => handleChange(s.seriesType, "formatString", e.target.value)}
                    placeholder="e.g. INV/MM/SEQ"
                  />
                </div>
                <div className="space-y-1">
                  <Label className="text-xs text-muted-foreground">Next Number</Label>
                  <NumberInput
                    min={1}
                    className="h-8 w-28"
                    value={edit.nextNumber}
                    onChange={(v) => handleChange(s.seriesType, "nextNumber", v)}
                  />
                </div>
                <div className="flex items-center justify-between">
                  <Label className="text-xs text-muted-foreground cursor-pointer">Reset monthly</Label>
                  <Switch
                    checked={edit.resetMonthly}
                    onCheckedChange={(v) => handleChange(s.seriesType, "resetMonthly", v)}
                  />
                </div>
                <div className="flex items-center justify-between pt-1 border-t">
                  <div className="flex items-center gap-1.5">
                    <span className="text-xs text-muted-foreground">Preview:</span>
                    <Badge variant="secondary" className="font-mono text-xs">
                      {preview}
                    </Badge>
                  </div>
                  <Button
                    size="sm"
                    variant={edit.dirty ? "default" : "outline"}
                    className="h-7 text-xs"
                    onClick={() => handleSave(s.seriesType)}
                    disabled={saving[s.seriesType]}
                  >
                    {saving[s.seriesType] ? (
                      <Loader2 className="h-3 w-3 animate-spin" />
                    ) : (
                      <><Save className="h-3 w-3 mr-1" />Save</>
                    )}
                  </Button>
                </div>
              </CardContent>
            </Card>
          );
        })}
      </div>
    </div>
  );
}

// Settings opens on these cards; a card opens its own screen (?s=<key>) and
// Back (or the phone's back button) returns to the cards.
const SETTING_SECTIONS = [
  { key: "sequences", icon: Hash, title: "Document Sequences", description: "Bill and document numbering — prefix and next number" },
  { key: "permissions", icon: ShieldCheck, title: "Permissions", description: "What each role is allowed to do" },
  { key: "printing", icon: Printer, title: "Printing", description: "Bill layout, paper size and the shop details printed on bills" },
  { key: "company", icon: Building2, title: "Company", description: "Company logo on the login screen and bills" },
  { key: "brand-logos", icon: Award, title: "Brand Logos", description: "Logos of the brands you deal in, printed at the bottom of every bill (up to 6)" },
  { key: "dashboard", icon: PieChart, title: "Dashboard", description: "Which charts show on the dashboard" },
  { key: "data-management", icon: Database, title: "Data Management", description: "Non-GST data cleanup" },
  { key: "billing-scan", icon: ScanBarcode, title: "Billing Scan", description: "Bill by scanning a barcode / QR or part no. — +1 per scan, or ask the qty" },
  { key: "barcode", icon: Barcode, title: "Barcode Generator", description: "Print barcode / QR stickers for products on A4 sticker sheets or thermal rolls" },
  { key: "data-import", icon: Upload, title: "Data Import", description: "Bring parties and items from Excel (Vyapar, Busy, Marg…)" },
  { key: "payment-sync", icon: RefreshCw, title: "Bill Payment Sync", description: "Mark bills paid to match party balances (Khatabook / Cash Book payments)" },
] as const;

export default function Settings() {
  const [, navigate] = useLocation();
  const sectionKey = new URLSearchParams(useSearch()).get("s");
  const { has: planHas } = usePlan();
  // Bill Payment Sync is a Gold+ extra.
  const sections = SETTING_SECTIONS.filter((x) => x.key !== "payment-sync" || planHas("payment_sync"));
  const openSection = sections.find((x) => x.key === sectionKey);
  const fromCards = React.useRef(false);
  const showSection = (key: string) => {
    fromCards.current = true;
    navigate(`/settings?s=${key}`);
    window.scrollTo({ top: 0 });
  };
  const backToCards = () => {
    if (fromCards.current) { fromCards.current = false; window.history.back(); }
    else navigate("/settings", { replace: true });
  };
  const { data: permissions, isLoading } = useGetRolePermissions();
  const updatePermissions = useUpdateRolePermissions();
  const queryClient = useQueryClient();
  const { toast } = useToast();

  const [localPerms, setLocalPerms] = useState<Record<string, Record<string, boolean>>>({});
  const [hasChanges, setHasChanges] = useState(false);

  React.useEffect(() => {
    if (permissions && !hasChanges) {
      const permsObj: Record<string, Record<string, boolean>> = {};
      permissions.forEach(p => {
        if (!permsObj[p.role]) permsObj[p.role] = {};
        permsObj[p.role][p.feature] = p.allowed;
      });
      setLocalPerms(permsObj);
    }
  }, [permissions, hasChanges]);

  const roles = ["admin", "salesman", "store", "manufacturing", "accountant", "customer"];
  const features = ["billing_rate_edit", "material_receive", "catalog_view", "catalog_edit", "billing", "inventory_edit", "payments_approve", "manufacturing_edit"];
  // The first two are enforced by the app (billing Rate field, Material
  // Received page + API); the rest are saved here but not yet enforced.
  const FEATURE_INFO: Record<string, { label: string; hint?: string }> = {
    billing_rate_edit: { label: "Billing — change rate", hint: "Can edit the Rate field while billing (store)" },
    material_receive: { label: "Production Received — add (whole role)", hint: "Every user of this role can add goods received from manufacturing. To allow only some store users, leave this off and turn it on per user in User Accounts." },
  };

  const handleToggle = (role: string, feature: string, checked: boolean) => {
    setLocalPerms(prev => ({
      ...prev,
      [role]: { ...(prev[role] || {}), [feature]: checked }
    }));
    setHasChanges(true);
  };

  const handleSave = () => {
    const flatPerms: any[] = [];
    Object.entries(localPerms).forEach(([role, features]) => {
      Object.entries(features).forEach(([feature, allowed]) => {
        flatPerms.push({ role, feature, allowed });
      });
    });

    updatePermissions.mutate({
      data: { permissions: flatPerms }
    }, {
      onSuccess: () => {
        toast({ title: "Permissions updated successfully" });
        setHasChanges(false);
        queryClient.invalidateQueries({ queryKey: ['/api/auth/permissions'] });
      },
      onError: () => {
        toast({ title: "Failed to update permissions", variant: "destructive" });
      }
    });
  };

  return (
    <div className="space-y-6 max-w-6xl mx-auto">
      <div>
        <h1 className="text-3xl font-bold tracking-tight">System Settings</h1>
        <p className="text-muted-foreground mt-2">Manage role permissions, print configuration, and document sequences.</p>
      </div>

      {!openSection && (
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {sections.map((c) => (
            <button
              key={c.key}
              type="button"
              onClick={() => showSection(c.key)}
              className="relative text-left rounded-lg border bg-card hover:bg-accent hover:border-primary/50 transition-colors p-4 flex items-center gap-3"
              data-testid={`card-settings-${c.key}`}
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

      {openSection && (
        <div className="flex items-center gap-2">
          <Button variant="outline" size="sm" onClick={backToCards} data-testid="button-settings-back">
            <ArrowLeft className="w-4 h-4 mr-1" />Settings
          </Button>
          <h2 className="text-lg sm:text-xl font-semibold flex items-center gap-2 min-w-0">
            <openSection.icon className="w-5 h-5 text-primary shrink-0" /><span className="leading-tight">{openSection.title}</span>
          </h2>
        </div>
      )}

      <Tabs value={openSection?.key ?? ""}>
        <TabsContent value="sequences" className="space-y-4 mt-4">
          <SequencesTab />
        </TabsContent>

        <TabsContent value="permissions" className="space-y-4">
          <div className="flex justify-end">
            <Button onClick={handleSave} disabled={!hasChanges || updatePermissions.isPending}>
              <Save className="mr-2 h-4 w-4" /> Save Changes
            </Button>
          </div>
          <Card info={"Tick what each role (accountant, salesman, store…) may see and do."}>
            <CardHeader>
              <div className="flex items-center gap-2">
                <ShieldCheck className="h-5 w-5 text-primary" />
                <CardTitle>Role Permissions Matrix</CardTitle>
              </div>
              <CardDescription>Control which features each role can access.</CardDescription>
            </CardHeader>
            <CardContent className="overflow-x-auto">
              {isLoading ? (
                <div className="py-8 text-center text-muted-foreground">Loading permissions...</div>
              ) : (
                <table className="w-full text-sm text-left border-collapse">
                  <thead className="bg-muted/50 text-muted-foreground">
                    <tr>
                      <th className="px-4 py-3 font-medium border-b w-[200px]">Feature</th>
                      {roles.map(role => (
                        <th key={role} className="px-4 py-3 font-medium border-b text-center capitalize">{role}</th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {features.map(feature => (
                      <tr key={feature} className="border-b hover:bg-muted/20 transition-colors">
                        <td className="px-4 py-3 font-medium text-foreground">
                          {FEATURE_INFO[feature]?.label ?? feature.split('_').map(w => w.charAt(0).toUpperCase() + w.slice(1)).join(' ')}
                          {FEATURE_INFO[feature]?.hint && (
                            <div className="text-xs font-normal text-muted-foreground mt-0.5">{FEATURE_INFO[feature].hint}</div>
                          )}
                        </td>
                        {roles.map(role => (
                          <td key={`${role}-${feature}`} className="px-4 py-3 text-center">
                            <Switch
                              checked={localPerms[role]?.[feature] || false}
                              onCheckedChange={(checked) => handleToggle(role, feature, checked)}
                              disabled={role === "admin"}
                            />
                          </td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </CardContent>
          </Card>
        </TabsContent>

        <TabsContent value="printing">
          <PrintSettingsPanel />
        </TabsContent>

        <TabsContent value="company" className="mt-4">
          <CompanyProfilePanel />
        </TabsContent>

        <TabsContent value="brand-logos" className="mt-4">
          <BrandLogosPanel />
        </TabsContent>

        <TabsContent value="data-management" className="mt-4">
          <NonGstCleanupPanel />
        </TabsContent>

        <TabsContent value="barcode" className="mt-4">
          <BarcodeGeneratorPanel />
        </TabsContent>

        <TabsContent value="data-import" className="mt-4">
          <DataImportPanel />
        </TabsContent>

        <TabsContent value="dashboard" className="mt-4">
          <DashboardChartsPanel />
        </TabsContent>
        <TabsContent value="billing-scan">
          <BillingScanPanel />
        </TabsContent>

        <TabsContent value="payment-sync" className="mt-4">
          <PaymentSyncPanel embedded />
        </TabsContent>
      </Tabs>
    </div>
  );
}
