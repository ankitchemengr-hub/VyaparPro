import React, { useEffect, useMemo, useState } from "react";
import {
  useCreateEntity,
  useUpdateEntity,
  useListEntities,
  useListPurchases,
  getListEntitiesQueryKey,
  getListPurchasesQueryKey,
} from "@workspace/api-client-react";
import { useLocation, useSearch } from "wouter";
import { useQueryClient } from "@tanstack/react-query";
import { useToast } from "@/hooks/use-toast";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from "@/components/ui/dialog";
import { Loader2, UserPlus, Save, Pencil, Search, Plus, Phone, MapPin, ArrowLeft, ChevronRight } from "lucide-react";
import { GstinFetchButton, gstinPartyName } from "@/components/gstin-fetch";

// One supplier (vendor) form for both "Add" and "Edit". Edit sends only the
// supplier's own details — name, mobile, GSTIN, code, address — via PATCH.
type Form = {
  name: string; mobile: string; gstin: string; code: string;
  address: string; city: string; district: string; state: string; pinCode: string;
};

const fromVendor = (v: any): Form => ({
  name: v?.name ?? "",
  mobile: v?.mobile ?? "",
  gstin: v?.gstin ?? "",
  code: v?.code ?? "",
  address: v?.address ?? "",
  city: v?.city ?? "",
  district: v?.district ?? "",
  state: v?.state ?? (v ? "" : "Maharashtra"),
  pinCode: v?.pinCode ?? "",
});

async function errorText(err: any): Promise<string> {
  let desc = err?.message ?? "Server error";
  try {
    const body = err?.response ? await err.response.json() : (err?.data ?? null);
    if (body?.error) desc = String(body.error).slice(0, 300);
  } catch {}
  return desc;
}

export function SupplierDialog({
  open,
  onOpenChange,
  vendor,
  onSaved,
}: {
  open: boolean;
  onOpenChange: (v: boolean) => void;
  /** The supplier to edit; leave out to add a new one. */
  vendor?: any | null;
  onSaved?: (vendor: any) => void;
}) {
  const isEdit = !!vendor?.id;
  const createEntity = useCreateEntity();
  const updateEntity = useUpdateEntity();
  const queryClient = useQueryClient();
  const { toast } = useToast();
  const [f, setF] = useState<Form>(() => fromVendor(vendor));
  const set = (k: keyof Form) => (v: string) => setF((p) => ({ ...p, [k]: v }));

  useEffect(() => {
    if (open) setF(fromVendor(vendor));
  }, [open, vendor?.id]);

  const pending = createEntity.isPending || updateEntity.isPending;

  const onSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!f.name.trim() || !f.mobile.trim()) {
      toast({ title: "Name and mobile are required", variant: "destructive" });
      return;
    }
    if (!/^\d{10}$/.test(f.mobile.trim())) {
      toast({ title: "Invalid mobile number", description: "Mobile must be exactly 10 digits", variant: "destructive" });
      return;
    }
    const gstin = f.gstin.trim().toUpperCase();
    if (gstin && gstin.length !== 15) {
      toast({ title: "GSTIN should be 15 characters", description: `"${gstin}" has ${gstin.length}.`, variant: "destructive" });
      return;
    }
    const pin = f.pinCode.trim();
    if (pin && !/^\d{6}$/.test(pin)) {
      toast({ title: "Pin code should be 6 digits", variant: "destructive" });
      return;
    }
    try {
      let saved: any;
      if (isEdit) {
        // Blank clears the field — send "" so the server stores it empty.
        saved = await updateEntity.mutateAsync({
          id: vendor.id,
          data: {
            name: f.name.trim(),
            mobile: f.mobile.trim(),
            gstin,
            code: f.code.trim(),
            address: f.address.trim(),
            city: f.city.trim(),
            district: f.district.trim(),
            state: f.state.trim(),
            pinCode: pin,
          } as any,
        });
      } else {
        saved = await createEntity.mutateAsync({
          data: {
            type: "vendor",
            name: f.name.trim(),
            mobile: f.mobile.trim(),
            gstin: gstin || undefined,
            code: f.code.trim() || undefined,
            address: f.address.trim() || undefined,
            city: f.city.trim() || undefined,
            district: f.district.trim() || undefined,
            state: f.state.trim() || undefined,
            pinCode: pin || undefined,
          },
        });
      }
      await queryClient.invalidateQueries({ queryKey: getListEntitiesQueryKey() });
      onSaved?.(saved);
      toast({ title: isEdit ? "Supplier updated" : "Supplier added", description: saved?.name ?? f.name.trim() });
      onOpenChange(false);
    } catch (err: any) {
      toast({ title: isEdit ? "Could not update supplier" : "Could not add supplier", description: await errorText(err), variant: "destructive" });
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-lg max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{isEdit ? "Edit Supplier" : "Add New Supplier"}</DialogTitle>
          <DialogDescription>
            {isEdit ? "Change this supplier's details — GSTIN, mobile, address." : "Add a supplier to use on purchase bills."}
          </DialogDescription>
        </DialogHeader>
        <form onSubmit={onSubmit} className="space-y-4">
          <div className="grid gap-4 sm:grid-cols-2">
            <div className="space-y-2 sm:col-span-2">
              <Label>Name <span className="text-destructive">*</span></Label>
              <Input value={f.name} onChange={(e) => set("name")(e.target.value)} placeholder="Acme Plastics Pvt Ltd"
                data-testid="input-new-vendor-name" autoFocus={!isEdit} />
            </div>
            <div className="space-y-2">
              <Label>Mobile <span className="text-destructive">*</span></Label>
              <Input value={f.mobile} onChange={(e) => set("mobile")(e.target.value.replace(/\D/g, "").slice(0, 10))}
                placeholder="9999900001" inputMode="numeric" maxLength={10} data-testid="input-new-vendor-mobile" />
            </div>
            <div className="space-y-2">
              <Label>GSTIN</Label>
              <div className="flex gap-1">
                <Input value={f.gstin} onChange={(e) => set("gstin")(e.target.value.toUpperCase().replace(/\s/g, "").slice(0, 15))}
                  placeholder="27AAACA1234A1Z5" data-testid="input-new-vendor-gstin" />
                <GstinFetchButton
                  auto={!isEdit}
                  gstin={f.gstin}
                  onFetched={(d) => {
                    setF((p) => ({
                      ...p,
                      state: d.state || p.state,
                      ...(d.found
                        ? {
                            // On edit keep the name the user already has; fill only blanks.
                            name: isEdit && p.name.trim() ? p.name : (gstinPartyName(d) || p.name),
                            city: d.city || p.city,
                            address: d.address || p.address,
                          }
                        : {}),
                    }));
                  }}
                />
              </div>
            </div>
            <div className="space-y-2">
              <Label>Supplier Code</Label>
              <Input value={f.code} onChange={(e) => set("code")(e.target.value)} placeholder="Optional" data-testid="input-vendor-code" />
            </div>
            <div className="space-y-2">
              <Label>Pin Code</Label>
              <Input value={f.pinCode} onChange={(e) => set("pinCode")(e.target.value.replace(/\D/g, "").slice(0, 6))}
                inputMode="numeric" maxLength={6} data-testid="input-vendor-pin" />
            </div>
            <div className="space-y-2">
              <Label>City</Label>
              <Input value={f.city} onChange={(e) => set("city")(e.target.value)} data-testid="input-vendor-city" />
            </div>
            <div className="space-y-2">
              <Label>District</Label>
              <Input value={f.district} onChange={(e) => set("district")(e.target.value)} />
            </div>
            <div className="space-y-2 sm:col-span-2">
              <Label>State</Label>
              <Input value={f.state} onChange={(e) => set("state")(e.target.value)} data-testid="input-vendor-state" />
            </div>
            <div className="space-y-2 sm:col-span-2">
              <Label>Address</Label>
              <Textarea rows={2} value={f.address} onChange={(e) => set("address")(e.target.value)} data-testid="input-vendor-address" />
            </div>
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)} disabled={pending}>Cancel</Button>
            <Button type="submit" disabled={pending} data-testid="button-submit-new-vendor">
              {pending
                ? <><Loader2 className="w-4 h-4 mr-2 animate-spin" /> Saving…</>
                : isEdit
                  ? <><Save className="w-4 h-4 mr-2" /> Save Changes</>
                  : <><UserPlus className="w-4 h-4 mr-2" /> Add Supplier</>}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

const inr = (n: number) => "₹" + n.toLocaleString("en-IN", { maximumFractionDigits: 2 });
const fmtDate = (d?: string | null) =>
  d ? new Date(d).toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric" }) : "";
// Vendor outstandingBalance: positive = the business owes the supplier.
const toPay = (v: any) => Number(v?.outstandingBalance ?? 0);

// Purchases → Suppliers: every supplier in one place, with search. Tapping a
// supplier opens their own screen (?s=suppliers&v=<id>, Back returns) with all
// their details, what is due to them and their purchase bills.
export function SuppliersSection() {
  const { data: vendors, isLoading } = useListEntities({ type: "vendor" });
  const [q, setQ] = useState("");
  const [adding, setAdding] = useState(false);
  const [, navigate] = useLocation();
  const openId = Number(new URLSearchParams(useSearch()).get("v")) || null;

  const list = useMemo(() => {
    const s = q.trim().toLowerCase();
    const all = [...(vendors ?? [])].sort((a: any, b: any) => String(a.name).localeCompare(String(b.name)));
    if (!s) return all;
    return all.filter((v: any) =>
      [v.name, v.mobile, v.gstin, v.city, v.code].some((x) => String(x ?? "").toLowerCase().includes(s)));
  }, [vendors, q]);

  const totalToPay = (vendors ?? []).reduce((t: number, v: any) => t + Math.max(0, toPay(v)), 0);
  const noGstin = (vendors ?? []).filter((v: any) => !v.gstin).length;

  if (openId) {
    const v = (vendors ?? []).find((x: any) => x.id === openId);
    if (isLoading) return <div className="py-10 text-center text-muted-foreground"><Loader2 className="w-5 h-5 animate-spin inline" /></div>;
    return <SupplierDetail vendor={v} onBack={() => window.history.back()} />;
  }

  return (
    <div className="space-y-3 max-w-3xl">
      <div className="grid grid-cols-3 gap-2">
        <div className="rounded-lg border bg-card p-3">
          <div className="text-xs text-muted-foreground">Suppliers</div>
          <div className="text-lg font-semibold tabular-nums" data-testid="supplier-count">{vendors?.length ?? 0}</div>
        </div>
        <div className="rounded-lg border bg-card p-3">
          <div className="text-xs text-muted-foreground">To pay</div>
          <div className={`text-lg font-semibold tabular-nums ${totalToPay > 0 ? "text-red-600" : ""}`}>{inr(totalToPay)}</div>
        </div>
        <button type="button" onClick={() => setQ(q === "no gstin" ? "" : "no gstin")}
          className="rounded-lg border bg-card p-3 text-left hover:bg-accent" data-testid="supplier-no-gstin">
          <div className="text-xs text-muted-foreground">No GSTIN</div>
          <div className={`text-lg font-semibold tabular-nums ${noGstin ? "text-amber-600" : ""}`}>{noGstin}</div>
        </button>
      </div>

      <div className="flex gap-2">
        <div className="relative flex-1">
          <Search className="w-4 h-4 absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground" />
          <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search name, mobile, GSTIN, city…"
            className="pl-9" data-testid="input-supplier-search" />
        </div>
        <Button onClick={() => setAdding(true)} data-testid="button-supplier-add">
          <Plus className="w-4 h-4 mr-1" />Add
        </Button>
      </div>

      {isLoading ? (
        <div className="py-10 text-center text-muted-foreground"><Loader2 className="w-5 h-5 animate-spin inline" /></div>
      ) : (() => {
        const shown = q.trim().toLowerCase() === "no gstin" ? (vendors ?? []).filter((v: any) => !v.gstin) : list;
        if (shown.length === 0) return (
          <div className="py-10 text-center text-muted-foreground text-sm">
            {q ? "No supplier matches your search." : "No suppliers yet — tap Add."}
          </div>
        );
        return (
          <div className="rounded-lg border bg-card divide-y">
            {shown.map((v: any) => {
              const due = toPay(v);
              return (
                <button
                  key={v.id}
                  type="button"
                  onClick={() => navigate(`/purchases?s=suppliers&v=${v.id}`)}
                  className="w-full text-left p-3 flex items-center gap-3 hover:bg-accent"
                  data-testid={`supplier-row-${v.id}`}
                >
                  <span className="min-w-0 flex-1">
                    <span className="block font-medium truncate">{v.name}</span>
                    <span className="flex flex-wrap gap-x-3 gap-y-0.5 text-xs text-muted-foreground mt-0.5">
                      <span className="inline-flex items-center gap-1"><Phone className="w-3 h-3" />{v.mobile}</span>
                      {v.city && <span className="inline-flex items-center gap-1"><MapPin className="w-3 h-3" />{v.city}</span>}
                      {v.gstin
                        ? <span className="font-mono">{v.gstin}</span>
                        : <span className="text-amber-600">No GSTIN</span>}
                    </span>
                  </span>
                  {due > 0 && <span className="text-sm font-semibold text-red-600 tabular-nums shrink-0">{inr(due)}</span>}
                  <ChevronRight className="w-4 h-4 text-muted-foreground shrink-0" />
                </button>
              );
            })}
          </div>
        );
      })()}

      <SupplierDialog open={adding} onOpenChange={setAdding} />
    </div>
  );
}

function SupplierDetail({ vendor, onBack }: { vendor: any; onBack: () => void }) {
  const [editing, setEditing] = useState(false);
  const { data: bills, isLoading, isError } = useListPurchases(
    { vendorId: vendor?.id } as any,
    { query: { enabled: !!vendor?.id, queryKey: getListPurchasesQueryKey({ vendorId: vendor?.id } as any) } as any },
  );

  if (!vendor) {
    return (
      <div className="space-y-3 max-w-3xl">
        <Button variant="outline" size="sm" onClick={onBack}><ArrowLeft className="w-4 h-4 mr-1" />Suppliers</Button>
        <div className="py-10 text-center text-muted-foreground text-sm">Supplier not found.</div>
      </div>
    );
  }

  const rows = [...((bills as any[]) ?? [])].sort((a, b) => String(b.billDate).localeCompare(String(a.billDate)));
  const totalBought = rows.reduce((t, b) => t + Number(b.grandTotal ?? 0), 0);
  const billsDue = rows.reduce((t, b) => t + Number(b.balanceDue ?? 0), 0);
  const due = toPay(vendor);
  const place = [vendor.address, vendor.city, vendor.district, vendor.state, vendor.pinCode].filter(Boolean).join(", ");

  const Field = ({ label, value, mono }: { label: string; value?: React.ReactNode; mono?: boolean }) => (
    <div className="min-w-0">
      <div className="text-xs text-muted-foreground">{label}</div>
      <div className={`text-sm break-words ${mono ? "font-mono" : ""}`}>{value || <span className="text-muted-foreground">—</span>}</div>
    </div>
  );

  return (
    <div className="space-y-4 max-w-3xl" data-testid="supplier-detail">
      <div className="flex items-center gap-2">
        <Button variant="outline" size="sm" onClick={onBack} data-testid="button-supplier-back">
          <ArrowLeft className="w-4 h-4 mr-1" />Suppliers
        </Button>
        <span className="flex-1" />
        <Button size="sm" onClick={() => setEditing(true)} data-testid="button-supplier-edit">
          <Pencil className="w-4 h-4 mr-1" />Edit
        </Button>
      </div>
      <h3 className="text-xl font-semibold break-words" data-testid="supplier-detail-name">{vendor.name}</h3>

      <div className="rounded-lg border bg-card p-4 grid gap-3 grid-cols-2">
        <Field label="Mobile" value={vendor.mobile && <a className="text-primary" href={`tel:${vendor.mobile}`}>{vendor.mobile}</a>} />
        <Field label="GSTIN" mono value={vendor.gstin || <span className="text-amber-600">Not added — tap Edit</span>} />
        <Field label="Supplier Code" value={vendor.code} />
        <Field label="State" value={vendor.state} />
        <div className="col-span-2"><Field label="Address" value={place} /></div>
      </div>

      <div className="grid grid-cols-3 gap-2">
        <div className="rounded-lg border bg-card p-3">
          <div className="text-xs text-muted-foreground">Bills</div>
          <div className="text-lg font-semibold tabular-nums">{isLoading ? "…" : rows.length}</div>
        </div>
        <div className="rounded-lg border bg-card p-3">
          <div className="text-xs text-muted-foreground">Total bought</div>
          <div className="text-lg font-semibold tabular-nums">{isLoading ? "…" : inr(totalBought)}</div>
        </div>
        <div className="rounded-lg border bg-card p-3">
          <div className="text-xs text-muted-foreground">To pay</div>
          <div className={`text-lg font-semibold tabular-nums ${due > 0 ? "text-red-600" : "text-emerald-600"}`} data-testid="supplier-to-pay">
            {inr(Math.max(0, due))}
          </div>
        </div>
      </div>

      <div className="space-y-2">
        <div className="text-sm font-semibold">Purchase bills</div>
        {isLoading ? (
          <div className="py-6 text-center text-muted-foreground"><Loader2 className="w-5 h-5 animate-spin inline" /></div>
        ) : isError ? (
          <div className="py-6 text-center text-muted-foreground text-sm">Bills could not be loaded.</div>
        ) : rows.length === 0 ? (
          <div className="py-6 text-center text-muted-foreground text-sm">No purchase bill from this supplier yet.</div>
        ) : (
          <div className="rounded-lg border bg-card divide-y">
            {rows.map((b) => (
              <div key={b.id} className="p-3 flex items-center gap-3 text-sm" data-testid={`supplier-bill-${b.id}`}>
                <span className="min-w-0 flex-1">
                  <span className="block font-medium">{b.vendorBillNo || b.billNo}</span>
                  <span className="block text-xs text-muted-foreground">{fmtDate(b.billDate)} · {b.billNo}</span>
                </span>
                <span className="text-right tabular-nums shrink-0">
                  <span className="block font-semibold">{inr(Number(b.grandTotal ?? 0))}</span>
                  {Number(b.balanceDue ?? 0) > 0
                    ? <span className="block text-xs text-red-600">Due {inr(Number(b.balanceDue))}</span>
                    : <span className="block text-xs text-emerald-600">Paid</span>}
                </span>
              </div>
            ))}
            {billsDue > 0 && (
              <div className="p-3 flex justify-between text-sm font-semibold">
                <span>Due on bills</span><span className="text-red-600 tabular-nums">{inr(billsDue)}</span>
              </div>
            )}
          </div>
        )}
      </div>

      <SupplierDialog open={editing} onOpenChange={setEditing} vendor={vendor} />
    </div>
  );
}
