// CC Account: the shop's cash-credit (loan) account. Supplier payments made
// from it fund material; once that material is sold and the customer pays,
// a set % (default 90) of that money should go back into CC. This page shows
// how much, and from which account, with a Transfer button for each.
// Server: api-server routes/cc-account.ts, lib/cc-account.ts.
import { useEffect, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowRight, Landmark, Loader2, Pencil, Percent, Settings2, Wallet } from "lucide-react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { useToast } from "@/hooks/use-toast";
import { useAuth } from "@/contexts/use-auth";

type Candidate = { id: number; name: string; type: string; balance: number };
type Suggestion = { accountId: number; name: string; type: string; balance: number; share: number; amount: number };
type Report = {
  configured: boolean;
  cc: null | {
    accountId: number; name: string; balance: number; creditLimit: number; interestRate: number; sweepPct: number;
    used: number; available: number | null; monthlyInterest: number;
  };
  candidates: Candidate[];
  totals: {
    ccPaidToSuppliers: number; soldValue: number; collected: number; pendingFromCustomers: number; stockValue: number;
    shouldReturn: number; returned: number; due: number; suggested: number;
  };
  suggestions: Suggestion[];
  products: { productId: number; productName: string; unit: string; soldQty: number; soldValue: number; collected: number; toCc: number }[];
};

const KEY = ["/api/cc-account"];
const rs = (n: number) => new Intl.NumberFormat("en-IN", { style: "currency", currency: "INR", maximumFractionDigits: 0 }).format(n);
const qty = (n: number) => n.toLocaleString("en-IN", { maximumFractionDigits: 3 });

async function api<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, { credentials: "include", headers: { "Content-Type": "application/json" }, ...init });
  const body = await res.json().catch(() => null);
  if (!res.ok) throw new Error(body?.error ?? "Server error");
  return body as T;
}

export default function CcAccountPage() {
  const { user } = useAuth();
  const isAdmin = user?.role === "admin" || user?.role === "super_admin";
  const { data, isLoading, error } = useQuery({ queryKey: KEY, queryFn: () => api<Report>("/api/cc-account") });
  const [setupOpen, setSetupOpen] = useState(false);

  if (isLoading) return <div className="py-12 text-center text-muted-foreground"><Loader2 className="mx-auto h-6 w-6 animate-spin" /></div>;
  if (error || !data) return <div className="py-12 text-center text-destructive">Could not load the CC account.</div>;

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-3xl font-bold tracking-tight">CC Account</h1>
        <p className="mt-2 text-muted-foreground">
          Cash credit (loan) account: when material bought with CC money is sold and the customer pays, put {data.cc?.sweepPct ?? 90}% of it back in CC.
        </p>
      </div>

      {!data.configured || !data.cc ? (
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2"><Landmark className="h-5 w-5 text-primary" />Set up your CC account</CardTitle>
            <CardDescription>
              First add the CC account in <strong>Accounts</strong> (type Bank). For its opening balance, enter what is drawn today as a minus, e.g. −4,00,000.
              Then pick it here.
            </CardDescription>
          </CardHeader>
          <CardContent>
            {isAdmin ? (
              <Button onClick={() => setSetupOpen(true)} data-testid="button-cc-setup"><Settings2 className="mr-2 h-4 w-4" />Choose CC account</Button>
            ) : (
              <p className="text-sm text-muted-foreground">Ask the admin to set up the CC account.</p>
            )}
          </CardContent>
        </Card>
      ) : (
        <>
          <CcSummary report={data} isAdmin={isAdmin} onEdit={() => setSetupOpen(true)} />
          <TransferCard report={data} isAdmin={isAdmin} />
          <HowCard report={data} />
          <ProductsCard report={data} />
        </>
      )}

      {isAdmin && <SetupDialog open={setupOpen} onOpenChange={setSetupOpen} report={data} />}
    </div>
  );
}

function Stat({ label, value, tone, testId }: { label: string; value: string; tone?: string; testId?: string }) {
  return (
    <div className="rounded-lg border p-3">
      <div className="text-xs text-muted-foreground">{label}</div>
      <div className={`text-lg font-semibold tabular-nums ${tone ?? ""}`} data-testid={testId}>{value}</div>
    </div>
  );
}

function CcSummary({ report, isAdmin, onEdit }: { report: Report; isAdmin: boolean; onEdit: () => void }) {
  const cc = report.cc!;
  return (
    <Card>
      <CardHeader className="flex flex-row items-start justify-between gap-2 space-y-0">
        <div>
          <CardTitle className="flex items-center gap-2"><Landmark className="h-5 w-5 text-primary" />{cc.name}</CardTitle>
          <CardDescription>
            {cc.interestRate > 0 ? `${cc.interestRate}% interest a year` : "Interest % not set"} · transfer {cc.sweepPct}% of CC material sale
          </CardDescription>
        </div>
        {isAdmin && (
          <Button variant="outline" size="sm" onClick={onEdit} data-testid="button-cc-edit"><Pencil className="mr-1 h-3.5 w-3.5" />Edit</Button>
        )}
      </CardHeader>
      <CardContent className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        <Stat label="Loan used (minus balance)" value={rs(cc.used)} tone={cc.used > 0 ? "text-destructive" : ""} testId="text-cc-used" />
        <Stat label="Limit" value={cc.creditLimit > 0 ? rs(cc.creditLimit) : "Not set"} />
        <Stat label="Limit left" value={cc.available == null ? "—" : rs(cc.available)} tone={cc.available != null && cc.available < 0 ? "text-destructive" : "text-green-700"} />
        <Stat label="Interest this month (approx.)" value={cc.interestRate > 0 ? rs(cc.monthlyInterest) : "—"} />
      </CardContent>
    </Card>
  );
}

function TransferCard({ report, isAdmin }: { report: Report; isAdmin: boolean }) {
  const cc = report.cc!;
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const [amounts, setAmounts] = useState<Record<number, string>>({});
  const [busy, setBusy] = useState<number | null>(null);

  useEffect(() => {
    setAmounts(Object.fromEntries(report.suggestions.map((s) => [s.accountId, String(Math.round(s.amount))])));
  }, [report]);

  const transfer = async (s: Suggestion) => {
    const amount = Number(amounts[s.accountId]);
    if (!(amount > 0)) return;
    setBusy(s.accountId);
    try {
      await api("/api/accounts/transfer", {
        method: "POST",
        body: JSON.stringify({ fromAccountId: s.accountId, toAccountId: cc.accountId, amount, notes: `CC repayment — ${cc.sweepPct}% of CC material sale` }),
      });
      toast({ title: `${rs(amount)} moved from ${s.name} to ${cc.name}` });
      await queryClient.invalidateQueries({ predicate: (q) => /account|cashbook|cc-account|capital|dashboard/i.test(String((q.queryKey as unknown[])[0])) });
    } catch (e: any) {
      toast({ title: "Transfer failed", description: e?.message, variant: "destructive" });
    } finally {
      setBusy(null);
    }
  };

  const t = report.totals;
  return (
    <Card className={t.due >= 1 ? "border-amber-300" : ""}>
      <CardHeader>
        <CardTitle className="flex items-center gap-2"><ArrowRight className="h-5 w-5 text-primary" />Transfer to CC now</CardTitle>
        <CardDescription>{cc.sweepPct}% of the money customers paid for material bought with CC money, less what is already back in CC.</CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        <div className="text-3xl font-bold tabular-nums" data-testid="text-cc-due">{rs(t.due)}</div>
        {t.due < 1 ? (
          <p className="text-sm text-muted-foreground">Nothing to transfer right now — CC is up to date.</p>
        ) : report.suggestions.length === 0 ? (
          <p className="text-sm text-muted-foreground">No account has money to transfer from yet.</p>
        ) : (
          <div className="space-y-2">
            {report.suggestions.map((s) => (
              <div key={s.accountId} className="flex flex-col gap-2 rounded-lg border p-3 sm:flex-row sm:items-center" data-testid={`cc-suggestion-${s.accountId}`}>
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-2 font-medium">
                    <Wallet className="h-4 w-4 text-muted-foreground" />From {s.name}
                    <Badge variant="outline" className="capitalize">{s.type}</Badge>
                  </div>
                  <div className="text-xs text-muted-foreground">
                    Balance {rs(s.balance)}{s.share > 0 ? ` · ${Math.round(s.share)}% of the CC money to return came into this account` : ""}
                  </div>
                </div>
                <div className="flex w-full items-center gap-2 sm:w-auto">
                  <Input
                    type="number"
                    inputMode="decimal"
                    className="min-w-0 flex-1 text-right tabular-nums sm:w-32 sm:flex-none"
                    value={amounts[s.accountId] ?? ""}
                    onChange={(e) => setAmounts((a) => ({ ...a, [s.accountId]: e.target.value }))}
                    disabled={!isAdmin}
                    data-testid={`input-cc-amount-${s.accountId}`}
                  />
                  {isAdmin && (
                    <Button onClick={() => transfer(s)} disabled={busy !== null || !(Number(amounts[s.accountId]) > 0)} data-testid={`button-cc-transfer-${s.accountId}`}>
                      {busy === s.accountId ? <Loader2 className="mr-1 h-4 w-4 animate-spin" /> : <ArrowRight className="mr-1 h-4 w-4" />}Transfer
                    </Button>
                  )}
                </div>
              </div>
            ))}
            {t.suggested < t.due - 1 && (
              <p className="text-xs text-amber-700">Other accounts hold only {rs(t.suggested)} now — transfer the rest ({rs(t.due - t.suggested)}) when money comes in.</p>
            )}
          </div>
        )}
      </CardContent>
    </Card>
  );
}

function HowCard({ report }: { report: Report }) {
  const t = report.totals;
  const pct = report.cc!.sweepPct;
  const Row = ({ label, value, bold }: { label: string; value: string; bold?: boolean }) => (
    <div className={`flex justify-between gap-3 py-1.5 text-sm ${bold ? "font-semibold" : ""}`}>
      <span className={bold ? "" : "text-muted-foreground"}>{label}</span><span className="tabular-nums">{value}</span>
    </div>
  );
  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2 text-base"><Percent className="h-4 w-4 text-primary" />How it is worked out</CardTitle>
      </CardHeader>
      <CardContent className="divide-y">
        <Row label="Paid to suppliers from CC" value={rs(t.ccPaidToSuppliers)} />
        <Row label="That material sold (sale value)" value={rs(t.soldValue)} />
        <Row label="Customers have paid for it" value={rs(t.collected)} />
        <Row label={`${pct}% of that should be back in CC`} value={rs(t.shouldReturn)} />
        <Row label="Already put into CC" value={`− ${rs(t.returned)}`} />
        <Row label="Transfer now" value={rs(t.due)} bold />
        <div className="pt-3 text-xs text-muted-foreground leading-snug">
          Still to come: {rs(t.pendingFromCustomers)} sold but customers haven't paid yet · CC material still in stock: {rs(t.stockValue)} (at cost).
          A supplier payment from CC pays their oldest bills first; sold items use the oldest stock first.
        </div>
      </CardContent>
    </Card>
  );
}

function ProductsCard({ report }: { report: Report }) {
  if (report.products.length === 0) return null;
  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base">CC material sold, item-wise</CardTitle>
      </CardHeader>
      <CardContent className="p-0">
        <div className="overflow-x-auto">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Item</TableHead>
                <TableHead className="text-right">Sold</TableHead>
                <TableHead className="text-right">Paid by customers</TableHead>
                <TableHead className="text-right">To CC</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {report.products.slice(0, 200).map((p) => (
                <TableRow key={p.productId}>
                  <TableCell className="font-medium">{p.productName}</TableCell>
                  <TableCell className="text-right tabular-nums whitespace-nowrap">{qty(p.soldQty)} {p.unit}</TableCell>
                  <TableCell className="text-right tabular-nums">{rs(p.collected)}</TableCell>
                  <TableCell className="text-right tabular-nums font-semibold">{rs(p.toCc)}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      </CardContent>
    </Card>
  );
}

function SetupDialog({ open, onOpenChange, report }: { open: boolean; onOpenChange: (o: boolean) => void; report: Report }) {
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const options = [...(report.cc ? [{ id: report.cc.accountId, name: report.cc.name, type: "bank", balance: report.cc.balance }] : []), ...report.candidates];
  const [accountId, setAccountId] = useState("");
  const [limit, setLimit] = useState("");
  const [rate, setRate] = useState("");
  const [pct, setPct] = useState("90");
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!open) return;
    setAccountId(report.cc ? String(report.cc.accountId) : "");
    setLimit(report.cc && report.cc.creditLimit > 0 ? String(report.cc.creditLimit) : "");
    setRate(report.cc && report.cc.interestRate > 0 ? String(report.cc.interestRate) : "");
    setPct(String(report.cc?.sweepPct ?? 90));
  }, [open, report]);

  const save = async (off = false) => {
    setSaving(true);
    try {
      const body = off
        ? { accountId: null }
        : { accountId: Number(accountId), creditLimit: Number(limit || 0), interestRate: Number(rate || 0), sweepPct: Number(pct || 90) };
      const next = await api<Report>("/api/cc-account/setup", { method: "PUT", body: JSON.stringify(body) });
      queryClient.setQueryData(KEY, next);
      await queryClient.invalidateQueries({ predicate: (q) => /account/i.test(String((q.queryKey as unknown[])[0])) });
      toast({ title: off ? "CC account turned off" : "CC account saved" });
      onOpenChange(false);
    } catch (e: any) {
      toast({ title: "Could not save", description: e?.message, variant: "destructive" });
    } finally {
      setSaving(false);
    }
  };

  const pctNum = Number(pct);
  const valid = !!accountId && pctNum >= 1 && pctNum <= 100 && Number(limit || 0) >= 0 && Number(rate || 0) >= 0 && Number(rate || 0) <= 100;
  return (
    <Dialog open={open} onOpenChange={(o) => !saving && onOpenChange(o)}>
      <DialogContent className="max-w-sm" data-testid="dialog-cc-setup">
        <DialogHeader>
          <DialogTitle>CC account</DialogTitle>
          <DialogDescription>Supplier payments made from this account can take it below zero, up to the limit.</DialogDescription>
        </DialogHeader>
        <div className="space-y-3">
          <div className="space-y-1.5">
            <Label>Which account is the CC account?</Label>
            <Select value={accountId} onValueChange={setAccountId}>
              <SelectTrigger data-testid="select-cc-account"><SelectValue placeholder="Pick an account" /></SelectTrigger>
              <SelectContent>
                {options.map((a) => (
                  <SelectItem key={a.id} value={String(a.id)}>{a.name} ({rs(a.balance)})</SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1.5">
              <Label htmlFor="cc-limit">Limit (₹)</Label>
              <Input id="cc-limit" type="number" inputMode="decimal" value={limit} onChange={(e) => setLimit(e.target.value)} placeholder="e.g. 1000000" data-testid="input-cc-limit" />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="cc-rate">Interest % a year</Label>
              <Input id="cc-rate" type="number" inputMode="decimal" value={rate} onChange={(e) => setRate(e.target.value)} placeholder="e.g. 9.5" data-testid="input-cc-rate" />
            </div>
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="cc-pct">Transfer % of CC material sale</Label>
            <Input id="cc-pct" type="number" inputMode="decimal" value={pct} onChange={(e) => setPct(e.target.value)} data-testid="input-cc-pct" />
            <p className="text-xs text-muted-foreground">90 means: ₹1,000 received for CC material → ₹900 back into CC.</p>
          </div>
        </div>
        <DialogFooter className="gap-2">
          {report.cc && (
            <Button variant="ghost" className="text-destructive" onClick={() => save(true)} disabled={saving}>Turn off</Button>
          )}
          <Button onClick={() => save(false)} disabled={!valid || saving} data-testid="button-cc-save">
            {saving && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}Save
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
