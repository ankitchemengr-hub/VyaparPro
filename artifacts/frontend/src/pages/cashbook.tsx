import { useState, useEffect } from "react";
import {
  useGetCashbook,
  useCollectCashFromSalesman,
  useListAccountTransactions,
  useUpdateAccountTransaction,
  useListPayments,
  useApprovePayment,
  useRejectPayment,
  getGetCashbookQueryKey,
  getListPaymentsQueryKey,
  getListAccountsQueryKey,
  getListAccountTransactionsQueryKey,
  getListEntitiesQueryKey,
  getGetEntityLedgerQueryKey,
  getGetDashboardSummaryQueryKey,
  getListKhatabookQueryKey,
  getGetPaymentReceiptQueryKey,
  getListInvoicesQueryKey,
  getGetInvoiceQueryKey,
  type SalesmanCashSummary,
  type Account,
  type AccountTransaction,
  type Payment,
} from "@workspace/api-client-react";
import { useQueryClient } from "@tanstack/react-query";
import { useToast } from "@/hooks/use-toast";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import { Textarea } from "@/components/ui/textarea";
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from "@/components/ui/select";
import {
  Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription, DialogFooter,
} from "@/components/ui/dialog";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent,
  AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import {
  Table, TableBody, TableCell, TableHead, TableHeader, TableRow,
} from "@/components/ui/table";
import {
  Wallet, Smartphone, Landmark, HandCoins, Loader2, ArrowRight, Users,
  ArrowDownCircle, ArrowUpCircle, Printer, BookOpen, Pencil, Search,
  Clock, CheckCircle2, XCircle,
} from "lucide-react";
import { CashReceiptDialog } from "@/components/cash-receipt-dialog";
import { useAuth } from "@/contexts/use-auth";
import { SetBalanceDialog, type SetBalanceAccount } from "@/components/set-balance-dialog";

const formatRs = (n: number) =>
  new Intl.NumberFormat("en-IN", { style: "currency", currency: "INR", maximumFractionDigits: 2 }).format(n);

const TYPE_ICONS: Record<string, React.ElementType> = {
  cash: Wallet, upi: Smartphone, bank: Landmark,
};

export default function CashBookPage() {
  const { user } = useAuth();
  const isAdmin = user?.role === "admin";
  const { data, isLoading } = useGetCashbook();
  const [collectFrom, setCollectFrom] = useState<SalesmanCashSummary | null>(null);
  const [receiptTxn, setReceiptTxn] = useState<AccountTransaction | null>(null);
  const [editTxn, setEditTxn] = useState<AccountTransaction | null>(null);
  const [setBalanceFor, setSetBalanceFor] = useState<SetBalanceAccount | null>(null);
  const [search, setSearch] = useState("");

  const salesmen = data?.salesmen ?? [];
  const accounts = data?.accounts ?? [];
  const activeAccounts = accounts.filter((a) => a.isActive);
  const totalPending = data?.totalPendingCash ?? 0;
  const totalInAccounts = accounts.reduce((s, a) => s + (a.isActive ? Number(a.currentBalance ?? 0) : 0), 0);

  const { data: txns = [], isLoading: txnsLoading } = useListAccountTransactions();
  const trimmedSearch = search.trim().toLowerCase();
  const filteredTxns = trimmedSearch
    ? txns.filter((t) => [
        t.receiptNo, t.accountName, t.mode, t.partyName, t.partyMobile, t.createdByName,
      ].some((field) => field?.toLowerCase().includes(trimmedSearch)))
    : txns;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-3xl font-bold tracking-tight">Cash Book</h1>
          <p className="text-muted-foreground text-sm mt-1">
            Collect cash from salesmen and see every cash, UPI and bank movement.
          </p>
        </div>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
        <Card info={"Cash salesmen have collected from customers but not yet handed over to you."} className="border-amber-200 bg-amber-50/40">
          <CardHeader className="pb-2 flex flex-row items-center justify-between space-y-0">
            <CardTitle className="text-xs font-medium text-amber-800 uppercase">Pending with Salesmen</CardTitle>
            <HandCoins className="w-4 h-4 text-amber-600" />
          </CardHeader>
          <CardContent>
            <div className="text-2xl font-bold text-amber-900 tabular-nums">{formatRs(totalPending)}</div>
            <p className="text-xs text-amber-700 mt-1">{salesmen.length} salesman{salesmen.length === 1 ? "" : "men"} holding cash</p>
          </CardContent>
        </Card>
        <Card info={"Total of all your cash, UPI and bank account balances."}>
          <CardHeader className="pb-2 flex flex-row items-center justify-between space-y-0">
            <CardTitle className="text-xs font-medium text-muted-foreground uppercase">Total in Accounts</CardTitle>
            <Wallet className="w-4 h-4 text-muted-foreground" />
          </CardHeader>
          <CardContent>
            <div className="text-2xl font-bold tabular-nums">{formatRs(totalInAccounts)}</div>
            <p className="text-xs text-muted-foreground mt-1">{accounts.filter(a => a.isActive).length} active accounts</p>
          </CardContent>
        </Card>
        <Card info={"Total in Accounts + cash still pending with salesmen."}>
          <CardHeader className="pb-2 flex flex-row items-center justify-between space-y-0">
            <CardTitle className="text-xs font-medium text-muted-foreground uppercase">Grand Total</CardTitle>
            <ArrowRight className="w-4 h-4 text-muted-foreground" />
          </CardHeader>
          <CardContent>
            <div className="text-2xl font-bold tabular-nums">{formatRs(totalPending + totalInAccounts)}</div>
            <p className="text-xs text-muted-foreground mt-1">Pending + Accounts</p>
          </CardContent>
        </Card>
      </div>

      <PendingStorePayments />

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <Card info={"Each salesman's cash in hand. Collect it here to move it into an account."}>
          <CardHeader>
            <CardTitle className="flex items-center gap-2 text-base">
              <Users className="w-4 h-4" /> Cash Pending Collection
            </CardTitle>
          </CardHeader>
          <CardContent className="p-0">
            {isLoading ? (
              <div className="p-12 text-center"><Loader2 className="w-6 h-6 animate-spin mx-auto text-muted-foreground" /></div>
            ) : salesmen.length === 0 ? (
              <div className="p-12 text-center text-muted-foreground text-sm">
                <HandCoins className="w-10 h-10 mx-auto mb-3 opacity-30" />
                No salesman is holding cash right now.
              </div>
            ) : (
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Salesman</TableHead>
                    <TableHead className="text-right"># Receipts</TableHead>
                    <TableHead className="text-right">Cash Held</TableHead>
                    <TableHead className="w-32"></TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {salesmen.map((s) => (
                    <TableRow key={s.salesmanId}>
                      <TableCell className="font-medium">{s.salesmanName}</TableCell>
                      <TableCell className="text-right text-muted-foreground">{s.paymentCount}</TableCell>
                      <TableCell className="text-right font-semibold tabular-nums">{formatRs(s.pendingCash)}</TableCell>
                      <TableCell>
                        <Button size="sm" onClick={() => setCollectFrom(s)} data-testid={`button-collect-${s.salesmanId}`}>
                          Collect
                        </Button>
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            )}
          </CardContent>
        </Card>

        <Card info={"Current balance of each cash, UPI and bank account."}>
          <CardHeader>
            <CardTitle className="flex items-center gap-2 text-base">
              <Wallet className="w-4 h-4" /> Account Balances
            </CardTitle>
          </CardHeader>
          <CardContent className="p-0">
            {accounts.length === 0 ? (
              <div className="p-12 text-center text-muted-foreground text-sm">
                <Wallet className="w-10 h-10 mx-auto mb-3 opacity-30" />
                No accounts yet. Go to <strong>Accounts</strong> to add Cash, UPI, or Bank.
              </div>
            ) : (
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Account</TableHead>
                    <TableHead>Type</TableHead>
                    <TableHead className="text-right">Balance</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {accounts.filter(a => a.isActive).map((a) => {
                    const Icon = TYPE_ICONS[a.type] ?? Wallet;
                    return (
                      <TableRow key={a.id}>
                        <TableCell>
                          <div className="font-medium">{a.name}</div>
                          {a.identifier && <div className="text-xs text-muted-foreground font-mono">{a.identifier}</div>}
                        </TableCell>
                        <TableCell>
                          <Badge variant="outline" className="gap-1 capitalize">
                            <Icon className="w-3 h-3" />{a.type}
                          </Badge>
                        </TableCell>
                        <TableCell className="text-right font-semibold tabular-nums">
                          <div className="flex items-center justify-end gap-1">
                            {formatRs(Number(a.currentBalance))}
                            {isAdmin && (
                              <Button
                                variant="ghost"
                                size="icon"
                                className="h-7 w-7 text-primary"
                                onClick={() => setSetBalanceFor({ id: a.id, name: a.name, type: a.type, currentBalance: a.currentBalance })}
                                title="Set balance — type the money you actually have"
                                aria-label={`Set balance of ${a.name}`}
                                data-testid={`button-set-balance-${a.id}`}
                              >
                                <Pencil className="w-3.5 h-3.5" />
                              </Button>
                            )}
                          </div>
                        </TableCell>
                      </TableRow>
                    );
                  })}
                </TableBody>
              </Table>
            )}
          </CardContent>
        </Card>
      </div>

      {/* Landscape + full-contrast print, isolated to just this table — a
          browser's default page print has no @page override at all (portrait,
          and this app's muted-foreground gray text prints faint), and this
          table is wide enough (9 columns) that portrait cuts it off. */}
      <style>{`
        @media print {
          @page { size: 297mm 210mm; margin: 10mm; }
          body * { visibility: hidden !important; }
          .cashbook-print-area, .cashbook-print-area * { visibility: visible !important; color: #000 !important; }
          .cashbook-print-area {
            position: absolute !important; left: 0 !important; top: 0 !important; width: 100% !important;
            box-shadow: none !important; border: none !important;
          }
          .cashbook-print-area .no-print { display: none !important; }
        }
      `}</style>
      <Card info={"Latest money in / out across all accounts, with receipt number. Open one to print its receipt."} className="cashbook-print-area">
        <CardHeader className="space-y-3">
          <CardTitle className="flex items-center justify-between gap-2 text-base">
            <span className="flex items-center gap-2"><BookOpen className="w-4 h-4" /> Recent Cash Book Entries</span>
            <Button
              variant="outline"
              size="sm"
              className="no-print"
              onClick={() => window.print()}
              data-testid="button-print-cashbook"
            >
              <Printer className="w-3.5 h-3.5 mr-1.5" /> Print
            </Button>
          </CardTitle>
          <div className="relative max-w-sm no-print">
            <Search className="absolute left-2.5 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
            <Input
              placeholder="Search receipt no., party, account, mode..."
              className="pl-8"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              data-testid="input-cashbook-search"
            />
          </div>
        </CardHeader>
        <CardContent className="p-0">
          {txnsLoading ? (
            <div className="p-12 text-center"><Loader2 className="w-6 h-6 animate-spin mx-auto text-muted-foreground" /></div>
          ) : txns.length === 0 ? (
            <div className="p-12 text-center text-muted-foreground text-sm">
              <BookOpen className="w-10 h-10 mx-auto mb-3 opacity-30" />
              No Payment In / Out entries recorded yet.
            </div>
          ) : filteredTxns.length === 0 ? (
            <div className="p-12 text-center text-muted-foreground text-sm">
              <Search className="w-10 h-10 mx-auto mb-3 opacity-30" />
              No entries match "{search.trim()}".
            </div>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Receipt No.</TableHead>
                  <TableHead>Date</TableHead>
                  <TableHead>Type</TableHead>
                  <TableHead>Account</TableHead>
                  <TableHead>Mode</TableHead>
                  <TableHead>Party</TableHead>
                  <TableHead>Recorded By</TableHead>
                  <TableHead className="text-right">Amount</TableHead>
                  <TableHead className="w-24 no-print"></TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {filteredTxns.map((t) => (
                  <TableRow key={t.id} data-testid={`row-txn-${t.id}`}>
                    <TableCell className="font-mono text-xs">{t.receiptNo ?? `#${t.id}`}</TableCell>
                    <TableCell className="text-xs">{new Date(t.createdAt).toLocaleString("en-IN", { dateStyle: "medium", timeStyle: "short" })}</TableCell>
                    <TableCell>
                      {t.direction === "in" ? (
                        <Badge className="bg-green-100 text-green-800 hover:bg-green-100 gap-1"><ArrowDownCircle className="w-3 h-3" /> IN</Badge>
                      ) : (
                        <Badge className="bg-rose-100 text-rose-800 hover:bg-rose-100 gap-1"><ArrowUpCircle className="w-3 h-3" /> OUT</Badge>
                      )}
                    </TableCell>
                    <TableCell className="text-sm">{t.accountName ?? `#${t.accountId}`}</TableCell>
                    <TableCell className="text-xs capitalize">{t.mode.replace("_", " ")}</TableCell>
                    <TableCell className="text-sm">
                      <div className="flex items-center gap-1">
                        {t.partyName ?? "—"}
                        {t.partyEntityId && (
                          <span title="Linked to customer master" className="text-[10px] uppercase px-1 rounded bg-green-100 text-green-800">linked</span>
                        )}
                      </div>
                      {t.partyMobile && <div className="text-xs text-muted-foreground font-mono">{t.partyMobile}</div>}
                    </TableCell>
                    <TableCell className="text-xs">
                      <div>{t.createdByName ?? "—"}</div>
                      {t.createdById && <div className="text-muted-foreground">ID: {t.createdById}</div>}
                    </TableCell>
                    <TableCell className={`text-right font-semibold tabular-nums ${t.direction === "in" ? "text-green-700" : "text-rose-700"}`}>
                      {t.direction === "in" ? "+" : "−"} {formatRs(Number(t.amount))}
                    </TableCell>
                    <TableCell className="no-print">
                      <div className="flex items-center justify-end gap-0.5">
                        {isAdmin && (
                          <Button
                            size="sm"
                            variant="ghost"
                            onClick={() => setEditTxn(t)}
                            title="Edit entry"
                            data-testid={`button-edit-${t.id}`}
                          >
                            <Pencil className="w-4 h-4" />
                          </Button>
                        )}
                        <Button
                          size="sm"
                          variant="ghost"
                          onClick={() => setReceiptTxn(t)}
                          data-testid={`button-print-${t.id}`}
                        >
                          <Printer className="w-4 h-4" />
                        </Button>
                      </div>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>

      <CollectDialog
        salesman={collectFrom}
        accounts={activeAccounts}
        onClose={() => setCollectFrom(null)}
      />

      <SetBalanceDialog account={setBalanceFor} onClose={() => setSetBalanceFor(null)} />
      <CashReceiptDialog
        txn={receiptTxn}
        onClose={() => setReceiptTxn(null)}
      />

      <EditCashEntryDialog
        txn={editTxn}
        onClose={() => setEditTxn(null)}
      />
    </div>
  );
}

// Payments a Store user logged from one of their invoices. They sit as
// "pending" until the admin accepts them here — acceptance applies the
// customer ledger / invoice balance and hands the cash to the "Cash Pending
// Collection" queue above, where it's deposited into an account in the normal
// collect step. Salesman-logged payments are intentionally excluded — those
// keep going through the Payments page approval flow.
function PendingStorePayments() {
  const { user } = useAuth();
  const isAdmin = user?.role === "admin" || user?.role === "super_admin";
  const queryClient = useQueryClient();
  const { toast } = useToast();
  const { data: payments = [], isLoading } = useListPayments(
    { status: "pending" },
    { query: { enabled: isAdmin, queryKey: getListPaymentsQueryKey({ status: "pending" }) } },
  );
  const approve = useApprovePayment();
  const reject = useRejectPayment();
  const [rejecting, setRejecting] = useState<Payment | null>(null);

  const storePending = payments.filter((p) => p.createdByRole === "store");

  const refresh = (p: Payment) => {
    queryClient.invalidateQueries({ queryKey: getListPaymentsQueryKey() });
    queryClient.invalidateQueries({ queryKey: getGetCashbookQueryKey() });
    queryClient.invalidateQueries({ queryKey: getListInvoicesQueryKey() });
    queryClient.invalidateQueries({ queryKey: getListEntitiesQueryKey() });
    queryClient.invalidateQueries({ queryKey: getGetDashboardSummaryQueryKey() });
    if (p.invoiceId) queryClient.invalidateQueries({ queryKey: getGetInvoiceQueryKey(p.invoiceId) });
    if (p.customerId) queryClient.invalidateQueries({ queryKey: getGetEntityLedgerQueryKey(p.customerId) });
  };

  const handleAccept = (p: Payment) => {
    approve.mutate({ id: p.id }, {
      onSuccess: () => {
        refresh(p);
        toast({
          title: "Payment accepted",
          description: `${formatRs(Number(p.amount))} from ${p.customerName ?? "customer"} — now pending collection into an account.`,
        });
      },
      onError: async (err: any) => {
        let desc = err?.message ?? "Server error";
        try {
          const body = err?.response ? await err.response.json() : null;
          if (body?.error) desc = String(body.error).slice(0, 300);
        } catch {}
        toast({ title: "Could not accept payment", description: desc, variant: "destructive" });
      },
    });
  };

  const handleReject = (p: Payment) => {
    reject.mutate({ id: p.id }, {
      onSuccess: () => {
        refresh(p);
        setRejecting(null);
        toast({ title: "Payment rejected", description: `${formatRs(Number(p.amount))} from ${p.customerName ?? "customer"} was not accepted.` });
      },
      onError: (err: any) => {
        toast({ title: "Could not reject payment", description: err?.message ?? "Server error", variant: "destructive" });
      },
    });
  };

  if (!isAdmin) return null;
  if (!isLoading && storePending.length === 0) return null;

  return (
    <>
      <Card info={"Payments taken by the store counter waiting for you to accept them into an account."} className="border-amber-200">
        <CardHeader>
          <CardTitle className="flex items-center gap-2 text-base">
            <Clock className="w-4 h-4 text-amber-600" /> Store Payments to Accept
            {storePending.length > 0 && (
              <Badge className="bg-amber-100 text-amber-800 hover:bg-amber-100">{storePending.length}</Badge>
            )}
          </CardTitle>
        </CardHeader>
        <CardContent className="p-0">
          {isLoading ? (
            <div className="p-12 text-center"><Loader2 className="w-6 h-6 animate-spin mx-auto text-muted-foreground" /></div>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Receipt</TableHead>
                  <TableHead>Date</TableHead>
                  <TableHead>Customer</TableHead>
                  <TableHead>Logged By</TableHead>
                  <TableHead>Mode</TableHead>
                  <TableHead className="text-right">Amount</TableHead>
                  <TableHead className="text-right">Action</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {storePending.map((p) => (
                  <TableRow key={p.id} data-testid={`row-store-payment-${p.id}`}>
                    <TableCell className="font-mono text-xs">{p.receiptId || `REC-${p.id}`}</TableCell>
                    <TableCell className="text-xs">{new Date(p.createdAt).toLocaleString("en-IN", { dateStyle: "medium", timeStyle: "short" })}</TableCell>
                    <TableCell className="font-medium">{p.customerName ?? "—"}</TableCell>
                    <TableCell className="text-sm">{p.salesmanName ?? "—"}</TableCell>
                    <TableCell className="text-xs capitalize">{p.mode.replace("_", " ")}</TableCell>
                    <TableCell className="text-right font-semibold tabular-nums text-green-700">{formatRs(Number(p.amount))}</TableCell>
                    <TableCell>
                      <div className="flex justify-end gap-2">
                        <Button
                          size="sm"
                          className="bg-green-600 hover:bg-green-700"
                          disabled={approve.isPending || reject.isPending}
                          onClick={() => handleAccept(p)}
                          data-testid={`button-accept-payment-${p.id}`}
                        >
                          <CheckCircle2 className="w-4 h-4 mr-1" /> Accept
                        </Button>
                        <Button
                          size="sm"
                          variant="outline"
                          className="text-destructive border-destructive hover:bg-destructive/10"
                          disabled={approve.isPending || reject.isPending}
                          onClick={() => setRejecting(p)}
                          data-testid={`button-reject-payment-${p.id}`}
                        >
                          <XCircle className="w-4 h-4 mr-1" /> Reject
                        </Button>
                      </div>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>

      <AlertDialog open={rejecting != null} onOpenChange={(v) => { if (!v && !reject.isPending) setRejecting(null); }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Reject this payment?</AlertDialogTitle>
            <AlertDialogDescription>
              {rejecting && `${formatRs(Number(rejecting.amount))} from ${rejecting.customerName ?? "the customer"} will be marked rejected. `}
              The customer's balance and the invoice are left untouched. This can't be undone.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={reject.isPending}>Cancel</AlertDialogCancel>
            <AlertDialogAction
              onClick={(e) => { e.preventDefault(); if (rejecting) handleReject(rejecting); }}
              disabled={reject.isPending}
              data-testid="button-confirm-reject-payment"
            >
              {reject.isPending && <Loader2 className="w-4 h-4 mr-2 animate-spin" />}
              Reject Payment
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}

function EditCashEntryDialog({
  txn, onClose,
}: {
  txn: AccountTransaction | null;
  onClose: () => void;
}) {
  const queryClient = useQueryClient();
  const { toast } = useToast();
  const update = useUpdateAccountTransaction();

  const [amount, setAmount] = useState("");
  const [mode, setMode] = useState<"cash" | "upi" | "bank_transfer" | "cheque" | "other">("cash");
  const [partyName, setPartyName] = useState("");
  const [partyMobile, setPartyMobile] = useState("");
  const [notes, setNotes] = useState("");
  // Set when a save is blocked because it would push the account balance
  // negative — holds the server's message so "Proceed anyway" can retry the
  // exact same save with allowNegative instead of re-deriving anything.
  const [negativeBalanceWarning, setNegativeBalanceWarning] = useState<string | null>(null);

  useEffect(() => {
    if (txn) {
      setAmount(String(txn.amount));
      setMode(txn.mode as any);
      setPartyName(txn.partyName ?? "");
      setPartyMobile(txn.partyMobile ?? "");
      setNotes(txn.notes ?? "");
      setNegativeBalanceWarning(null);
    }
  }, [txn]);

  const handleSave = (allowNegative = false) => {
    if (!txn) return;
    const amt = Number(amount);
    if (!amt || amt <= 0) {
      toast({ title: "Enter a valid amount", variant: "destructive" });
      return;
    }
    update.mutate(
      {
        id: txn.id,
        data: {
          amount: amt,
          mode,
          partyName: partyName.trim() || undefined,
          partyMobile: partyMobile.trim() || undefined,
          notes: notes.trim() || undefined,
          ...(allowNegative ? { allowNegative: true } : {}),
        },
      },
      {
        onSuccess: () => {
          queryClient.invalidateQueries({ queryKey: getListAccountTransactionsQueryKey() });
          queryClient.invalidateQueries({ queryKey: getListAccountsQueryKey() });
          queryClient.invalidateQueries({ queryKey: getGetCashbookQueryKey() });
          // A linked entry's edit adjusts the party's balance/ledger too —
          // refresh everywhere that's shown, not just Cash Book.
          if (txn?.partyEntityId) {
            queryClient.invalidateQueries({ queryKey: getGetEntityLedgerQueryKey(txn.partyEntityId) });
          }
          // An amount edit can reverse/re-run the invoice allocation
          // entirely — the receipt's own allocation breakdown (and every
          // invoice touched) may now be different.
          if (txn?.receiptNo) {
            queryClient.invalidateQueries({ queryKey: getGetPaymentReceiptQueryKey(txn.receiptNo) });
          }
          queryClient.invalidateQueries({ queryKey: getListInvoicesQueryKey() });
          queryClient.invalidateQueries({ queryKey: getListEntitiesQueryKey() });
          queryClient.invalidateQueries({ queryKey: getListKhatabookQueryKey() });
          queryClient.invalidateQueries({ queryKey: getGetDashboardSummaryQueryKey() });
          toast({ title: "Entry updated", description: "Account balance and linked ledger adjusted." });
          setNegativeBalanceWarning(null);
          onClose();
        },
        onError: async (err: any) => {
          let desc = err?.message ?? "Server error";
          try {
            const body = err?.response ? await err.response.json() : null;
            if (body?.error) desc = String(body.error).slice(0, 300);
          } catch {}
          // This specific block is recoverable by an admin choosing to
          // proceed anyway — offer that instead of a dead-end error toast.
          if (!allowNegative && /set allowNegative to proceed/i.test(desc)) {
            setNegativeBalanceWarning(desc);
            return;
          }
          toast({ title: "Could not update entry", description: desc, variant: "destructive" });
        },
      },
    );
  };

  return (
    <>
    <Dialog open={txn != null} onOpenChange={(v) => { if (!v && !update.isPending) { setNegativeBalanceWarning(null); onClose(); } }}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Pencil className="w-5 h-5 text-primary" /> Edit Cash Book Entry
          </DialogTitle>
          <DialogDescription>
            {txn?.partyEntityId
              ? "This entry is linked to a customer/vendor — the change also adjusts their outstanding balance and ledger."
              : "Corrects this entry and the account balance it affected."}
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-3 py-1">
          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1.5">
              <Label>Amount (₹) *</Label>
              <Input type="number" min="0" step="0.01" value={amount} onChange={(e) => setAmount(e.target.value)} data-testid="input-edit-amount" />
            </div>
            <div className="space-y-1.5">
              <Label>Mode</Label>
              <Select value={mode} onValueChange={(v) => setMode(v as any)}>
                <SelectTrigger data-testid="select-edit-mode"><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="cash">Cash</SelectItem>
                  <SelectItem value="upi">UPI</SelectItem>
                  <SelectItem value="bank_transfer">Bank Transfer</SelectItem>
                  <SelectItem value="cheque">Cheque</SelectItem>
                  <SelectItem value="other">Other</SelectItem>
                </SelectContent>
              </Select>
            </div>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1.5">
              <Label>Party Name</Label>
              <Input value={partyName} onChange={(e) => setPartyName(e.target.value)} data-testid="input-edit-party-name" />
            </div>
            <div className="space-y-1.5">
              <Label>Party Mobile</Label>
              <Input value={partyMobile} onChange={(e) => setPartyMobile(e.target.value)} data-testid="input-edit-party-mobile" />
            </div>
          </div>
          <div className="space-y-1.5">
            <Label>Notes</Label>
            <Textarea rows={2} value={notes} onChange={(e) => setNotes(e.target.value)} />
          </div>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => { setNegativeBalanceWarning(null); onClose(); }} disabled={update.isPending}>Cancel</Button>
          <Button onClick={() => handleSave()} disabled={update.isPending} data-testid="button-save-edit-entry">
            {update.isPending && <Loader2 className="w-4 h-4 mr-2 animate-spin" />}
            Save
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>

    <AlertDialog open={negativeBalanceWarning != null} onOpenChange={(v) => { if (!v) setNegativeBalanceWarning(null); }}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Push account balance negative?</AlertDialogTitle>
          <AlertDialogDescription>
            {negativeBalanceWarning} This usually means an earlier entry or opening balance was never
            fully recorded. You can proceed and reconcile it later, or cancel and adjust the amount.
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel disabled={update.isPending}>Cancel</AlertDialogCancel>
          <AlertDialogAction
            onClick={(e) => { e.preventDefault(); handleSave(true); }}
            disabled={update.isPending}
            data-testid="button-confirm-negative-balance"
          >
            {update.isPending && <Loader2 className="w-4 h-4 mr-2 animate-spin" />}
            Proceed Anyway
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
    </>
  );
}

function CollectDialog({
  salesman, accounts, onClose,
}: {
  salesman: SalesmanCashSummary | null;
  accounts: Account[];
  onClose: () => void;
}) {
  const queryClient = useQueryClient();
  const { toast } = useToast();
  const collect = useCollectCashFromSalesman();

  const [accountId, setAccountId] = useState<string>("");
  const [amount, setAmount] = useState<string>("");
  const [notes, setNotes] = useState("");

  const open = salesman !== null;
  const maxAmount = salesman?.pendingCash ?? 0;

  const handleClose = () => {
    onClose();
    setAccountId(""); setAmount(""); setNotes("");
  };

  useEffect(() => {
    if (salesman) setAmount(String(salesman.pendingCash));
  }, [salesman?.salesmanId, salesman?.pendingCash]);

  const handleCollect = () => {
    if (!salesman || !accountId || !amount) {
      toast({ title: "Pick an account and amount", variant: "destructive" });
      return;
    }
    const amt = Number(amount);
    if (amt <= 0 || amt > maxAmount + 0.001) {
      toast({ title: "Invalid amount", description: `Must be between 0 and ${formatRs(maxAmount)}`, variant: "destructive" });
      return;
    }
    collect.mutate(
      {
        data: {
          salesmanId: salesman.salesmanId,
          accountId: Number(accountId),
          amount: amt,
          notes: notes.trim() || undefined,
        },
      },
      {
        onSuccess: (r) => {
          queryClient.invalidateQueries({ queryKey: getGetCashbookQueryKey() });
          queryClient.invalidateQueries({ queryKey: getListPaymentsQueryKey() });
          queryClient.invalidateQueries({ queryKey: getListAccountsQueryKey() });
          toast({
            title: `Collected ${formatRs(r.totalAmount)}`,
            description: `${r.collectedCount} receipt(s) deposited to ${r.account.name}.`,
          });
          handleClose();
        },
        onError: (err: any) => {
          toast({ title: "Failed to collect", description: err?.message ?? "Server error", variant: "destructive" });
        },
      },
    );
  };

  return (
    <Dialog open={open} onOpenChange={(o) => { if (!o) handleClose(); }}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>Collect Cash from {salesman?.salesmanName}</DialogTitle>
          <DialogDescription>
            Holding <strong>{formatRs(maxAmount)}</strong> across {salesman?.paymentCount} receipt(s). Choose the account to deposit into.
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-4 py-2">
          <div className="space-y-1.5">
            <Label>Deposit to Account *</Label>
            <Select value={accountId} onValueChange={setAccountId}>
              <SelectTrigger data-testid="select-collect-account"><SelectValue placeholder="Choose account..." /></SelectTrigger>
              <SelectContent>
                {accounts.length === 0 && (
                  <div className="px-2 py-3 text-sm text-muted-foreground">No active accounts. Add one in Accounts.</div>
                )}
                {accounts.map((a) => (
                  <SelectItem key={a.id} value={String(a.id)}>
                    {a.name} <span className="text-muted-foreground ml-2 text-xs capitalize">({a.type})</span>
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className="space-y-1.5">
            <Label>Amount (₹) *</Label>
            <Input
              type="number"
              value={amount}
              onChange={(e) => setAmount(e.target.value)}
              max={maxAmount}
              data-testid="input-collect-amount"
            />
            <p className="text-xs text-muted-foreground">
              Will mark the oldest receipts as collected up to this amount.
            </p>
          </div>
          <div className="space-y-1.5">
            <Label>Notes <span className="text-muted-foreground text-xs">(optional)</span></Label>
            <Textarea value={notes} onChange={(e) => setNotes(e.target.value)} rows={2} />
          </div>
        </div>

        <DialogFooter>
          <Button variant="outline" onClick={handleClose}>Cancel</Button>
          <Button onClick={handleCollect} disabled={collect.isPending} data-testid="button-confirm-collect">
            {collect.isPending && <Loader2 className="w-4 h-4 mr-1 animate-spin" />}
            Confirm Collection
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
