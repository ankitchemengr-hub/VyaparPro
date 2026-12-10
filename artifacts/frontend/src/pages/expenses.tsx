import { useState, useMemo } from "react";
import {
  useListExpenses,
  useCreateExpense,
  useDeleteExpense,
  useListExpenseCategories,
  useCreateExpenseCategory,
  useDeleteExpenseCategory,
  useUpdateExpenseCategory,
  useListAccounts,
  getListExpensesQueryKey,
  getListExpenseCategoriesQueryKey,
  type ExpenseInput,
  type ExpenseType,
} from "@workspace/api-client-react";
import { useQueryClient } from "@tanstack/react-query";
import { useToast } from "@/hooks/use-toast";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { NumberInput } from "@/components/ui/number-input";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import { Textarea } from "@/components/ui/textarea";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription, DialogFooter } from "@/components/ui/dialog";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from "@/components/ui/command";
import { cn } from "@/lib/utils";
import { Plus, Loader2, Trash2, Receipt, Tag, FolderPlus, CalendarDays, FileBarChart, Printer, ChevronsUpDown, Check, Factory, Building2 } from "lucide-react";
import { InfoTip } from "@/components/info-tip";

// Direct = cost of making / buying the goods (freight inward, labour, wages,
// factory power, packing) — counted before Gross Profit. Indirect = running
// the business (rent, salary, office, phone, selling) — after Gross Profit.
const TYPE_LABEL: Record<ExpenseType, string> = { direct: "Direct", indirect: "Indirect" };
const TYPE_TONE: Record<ExpenseType, string> = {
  direct: "bg-orange-500/10 text-orange-700 border-orange-200 dark:text-orange-300",
  indirect: "bg-sky-500/10 text-sky-700 border-sky-200 dark:text-sky-300",
};
const typeOf = (t: ExpenseType | null | undefined): ExpenseType => (t === "direct" ? "direct" : "indirect");

function TypeBadge({ type }: { type: ExpenseType | null | undefined }) {
  const t = typeOf(type);
  return <Badge variant="outline" className={TYPE_TONE[t]}>{TYPE_LABEL[t]}</Badge>;
}

// The two-choice question asked on every new expense.
function ExpenseTypeChoice({ value, onChange, testId = "expense-type" }: { value: ExpenseType | ""; onChange: (t: ExpenseType) => void; testId?: string }) {
  const opts: { t: ExpenseType; icon: typeof Factory; title: string; text: string }[] = [
    { t: "direct", icon: Factory, title: "Direct", text: "Making / buying the goods: freight inward, labour, wages, packing, factory power" },
    { t: "indirect", icon: Building2, title: "Indirect", text: "Running the business: rent, salary, office, phone, travel, selling" },
  ];
  return (
    <div className="grid grid-cols-2 gap-2">
      {opts.map((o) => {
        const on = value === o.t;
        return (
          <button
            key={o.t}
            type="button"
            onClick={() => onChange(o.t)}
            className={cn(
              "text-left rounded-lg border p-2.5 transition-colors min-w-0",
              on ? (o.t === "direct" ? "border-orange-400 bg-orange-50 ring-1 ring-orange-400 dark:bg-orange-950/30" : "border-sky-400 bg-sky-50 ring-1 ring-sky-400 dark:bg-sky-950/30") : "hover:bg-accent/40",
            )}
            aria-pressed={on}
            data-testid={`${testId}-${o.t}`}
          >
            <span className="flex items-center gap-1.5 font-semibold text-sm">
              <o.icon className={cn("w-4 h-4 shrink-0", o.t === "direct" ? "text-orange-600" : "text-sky-600")} />
              {o.title}
              {on && <Check className="w-4 h-4 ml-auto text-primary" />}
            </span>
            <span className="block text-[11px] leading-snug text-muted-foreground mt-1">{o.text}</span>
          </button>
        );
      })}
    </div>
  );
}

// Type-to-search picker for Category — a plain <Select> forced scrolling
// through the whole list with no way to filter, which was especially
// unusable on a phone screen once there were more than a handful of them.
function CategoryCombobox({
  categories, value, onChange, placeholder = "Choose category", testId,
}: {
  categories: { id: number; name: string; expenseType?: ExpenseType }[];
  value: string;
  onChange: (id: string) => void;
  placeholder?: string;
  testId?: string;
}) {
  const [open, setOpen] = useState(false);
  const selected = categories.find((c) => String(c.id) === value);
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button
          variant="outline"
          role="combobox"
          type="button"
          aria-expanded={open}
          className="w-full justify-between font-normal"
          data-testid={testId}
        >
          <span className={cn("truncate", !selected && "text-muted-foreground")}>
            {selected ? selected.name : placeholder}
          </span>
          <ChevronsUpDown className="ml-2 h-4 w-4 shrink-0 opacity-50" />
        </Button>
      </PopoverTrigger>
      <PopoverContent className="w-[280px] max-w-[calc(100vw-2rem)] p-0" align="start">
        <Command>
          <CommandInput placeholder="Search category…" />
          <CommandList className="max-h-60">
            <CommandEmpty>No category found.</CommandEmpty>
            <CommandGroup>
              {categories.map((c) => (
                <CommandItem
                  key={c.id}
                  value={c.name}
                  onSelect={() => {
                    onChange(String(c.id));
                    setOpen(false);
                  }}
                >
                  <Check className={cn("mr-2 h-4 w-4 shrink-0", value === String(c.id) ? "opacity-100" : "opacity-0")} />
                  <span className="truncate">{c.name}</span>
                  {c.expenseType && <span className="ml-auto pl-2 text-[10px] uppercase tracking-wide text-muted-foreground">{TYPE_LABEL[c.expenseType]}</span>}
                </CommandItem>
              ))}
            </CommandGroup>
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  );
}

const formatRs = (n: number) =>
  new Intl.NumberFormat("en-IN", { style: "currency", currency: "INR", maximumFractionDigits: 2 }).format(n);

// India date (a UTC date is still yesterday before 5:30 am).
const todayISO = () => new Date(Date.now() + 5.5 * 3600_000).toISOString().slice(0, 10);
const firstOfMonth = () => `${todayISO().slice(0, 8)}01`;

const MODE_LABEL: Record<string, string> = { cash: "Cash", upi: "UPI", bank: "Bank" };
const MODE_TONE: Record<string, string> = {
  cash: "bg-amber-500/10 text-amber-700 border-amber-200",
  upi: "bg-blue-500/10 text-blue-700 border-blue-200",
  bank: "bg-emerald-500/10 text-emerald-700 border-emerald-200",
};

export default function ExpensesPage() {
  const [open, setOpen] = useState(false);
  const [reportOpen, setReportOpen] = useState(false);

  return (
    <div className="space-y-6 print:hidden">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
        <div>
          <h1 className="text-3xl font-bold tracking-tight">Expenses</h1>
          <p className="text-muted-foreground text-sm mt-1">
            Track all daily expenses by category. Rent, bijli, transport, salary, misc — sab ek jagah.
          </p>
        </div>
        <div className="flex gap-2">
          <Button variant="outline" className="flex-1 sm:flex-none" onClick={() => setReportOpen(true)} data-testid="button-expense-report">
            <FileBarChart className="w-4 h-4 mr-2" /> Report
          </Button>
          <Button className="flex-1 sm:flex-none" onClick={() => setOpen(true)} data-testid="button-new-expense">
            <Plus className="w-4 h-4 mr-2" /> Add Expense
          </Button>
        </div>
      </div>

      <ThisMonth onOpenReport={() => setReportOpen(true)} />

      <ExpenseDialog open={open} onOpenChange={setOpen} />
      <ExpenseReportDialog open={reportOpen} onOpenChange={setReportOpen} />
    </div>
  );
}

// This month at a glance: total, direct, indirect, and the latest entries.
function ThisMonth({ onOpenReport }: { onOpenReport: () => void }) {
  const params = { from: firstOfMonth(), to: todayISO() };
  const { data, isLoading } = useListExpenses(params, { query: { queryKey: getListExpensesQueryKey(params) } });
  const items = data?.items ?? [];
  const month = new Date(`${params.from}T00:00:00`).toLocaleDateString("en-IN", { month: "long", year: "numeric" });
  return (
    <div className="space-y-3" data-testid="expenses-this-month">
      <div className="grid grid-cols-3 gap-2 sm:gap-3">
        <Card><CardContent className="p-3">
          <div className="text-[11px] uppercase tracking-wide text-muted-foreground">{month}</div>
          <div className="text-base sm:text-xl font-bold font-mono mt-0.5" data-testid="month-total">{formatRs(data?.total ?? 0)}</div>
        </CardContent></Card>
        <Card className="border-orange-200 dark:border-orange-900"><CardContent className="p-3">
          <div className="text-[11px] uppercase tracking-wide text-orange-700 dark:text-orange-300 flex items-center gap-1"><Factory className="w-3 h-3" />Direct</div>
          <div className="text-base sm:text-xl font-bold font-mono mt-0.5" data-testid="month-direct">{formatRs(data?.directTotal ?? 0)}</div>
        </CardContent></Card>
        <Card className="border-sky-200 dark:border-sky-900"><CardContent className="p-3">
          <div className="text-[11px] uppercase tracking-wide text-sky-700 dark:text-sky-300 flex items-center gap-1"><Building2 className="w-3 h-3" />Indirect</div>
          <div className="text-base sm:text-xl font-bold font-mono mt-0.5" data-testid="month-indirect">{formatRs(data?.indirectTotal ?? 0)}</div>
        </CardContent></Card>
      </div>
      <Card>
        <CardHeader className="flex flex-row items-center justify-between space-y-0 p-3 sm:p-4">
          <CardTitle className="text-base flex items-center gap-2"><Receipt className="w-4 h-4" />Latest this month</CardTitle>
          <Button variant="ghost" size="sm" onClick={onOpenReport} data-testid="button-see-all-expenses">See all</Button>
        </CardHeader>
        <CardContent className="p-0">
          {isLoading ? (
            <div className="p-8 text-center text-muted-foreground"><Loader2 className="w-5 h-5 animate-spin mx-auto" /></div>
          ) : items.length === 0 ? (
            <div className="p-8 text-center text-sm text-muted-foreground">No expenses this month yet.</div>
          ) : (
            <ul className="divide-y">
              {items.slice(0, 10).map((e) => (
                <li key={e.id} className="flex items-center justify-between gap-3 px-3 sm:px-4 py-2" data-testid={`month-expense-${e.id}`}>
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="font-medium truncate">{e.categoryName}</span>
                      <TypeBadge type={e.expenseType} />
                    </div>
                    <div className="text-xs text-muted-foreground truncate">{e.date}{e.paidTo ? ` · ${e.paidTo}` : ""}</div>
                  </div>
                  <span className="font-mono font-semibold whitespace-nowrap">{formatRs(e.amount)}</span>
                </li>
              ))}
            </ul>
          )}
        </CardContent>
      </Card>
    </div>
  );
}

function ExpenseDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (b: boolean) => void }) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const create = useCreateExpense();
  const [catOpen, setCatOpen] = useState(false);
  const { data: categories } = useListExpenseCategories();
  const activeCats = useMemo(() => (categories ?? []).filter((c) => c.isActive), [categories]);
  const { data: accounts } = useListAccounts();
  const activeAccounts = useMemo(() => (accounts ?? []).filter((a) => a.isActive), [accounts]);
  const blank = (): Omit<ExpenseInput, "expenseType"> & { expenseType: ExpenseType | "" } =>
    ({ date: todayISO(), categoryId: 0, expenseType: "", amount: 0, paymentMode: "cash", accountId: 0, paidTo: "", notes: "" });
  const [form, setForm] = useState(blank);

  const reset = () => setForm(blank());
  // Picking a category fills in its usual type; the entry can still change it.
  const pickCategory = (id: number) => {
    const cat = activeCats.find((c) => c.id === id);
    setForm((f) => ({ ...f, categoryId: id, expenseType: cat?.expenseType ?? f.expenseType }));
  };
  // The account says how it was paid (Cash / UPI / Bank).
  const pickAccount = (id: number) => {
    const acct = activeAccounts.find((a) => a.id === id);
    setForm((f) => ({ ...f, accountId: id, paymentMode: (acct && ["cash", "upi", "bank"].includes(acct.type) ? acct.type : f.paymentMode) as ExpenseInput["paymentMode"] }));
  };

  const handleSave = () => {
    if (!form.categoryId) {
      toast({ title: "Select category", variant: "destructive" });
      return;
    }
    if (!form.expenseType) {
      toast({ title: "Is it a Direct or an Indirect expense?", variant: "destructive" });
      return;
    }
    if (!form.accountId) {
      toast({ title: "Select which account this was paid from", variant: "destructive" });
      return;
    }
    if (!form.amount || form.amount <= 0) {
      toast({ title: "Enter amount", variant: "destructive" });
      return;
    }
    create.mutate(
      { data: { ...form, expenseType: form.expenseType, paidTo: form.paidTo || undefined, notes: form.notes || undefined } },
      {
        onSuccess: () => {
          qc.invalidateQueries({ queryKey: ["/api/expenses"] });
          qc.invalidateQueries({ queryKey: getListExpensesQueryKey() });
          toast({ title: "Expense recorded" });
          reset();
          onOpenChange(false);
        },
        onError: async (e: any) => {
          let desc = e?.message ?? "Server error";
          try {
            const body = e?.response ? await e.response.json() : null;
            if (body?.error) desc = String(body.error);
          } catch {}
          toast({ title: "Could not save expense", description: desc, variant: "destructive" });
        },
      },
    );
  };

  return (
    <>
    <Dialog open={open} onOpenChange={(v) => { onOpenChange(v); if (!v) reset(); }}>
      <DialogContent className="max-w-lg max-h-[92dvh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Add Expense</DialogTitle>
          <DialogDescription>Record a new expense entry.</DialogDescription>
        </DialogHeader>
        <div className="grid gap-4 py-2">
          <div className="grid grid-cols-2 gap-4">
            <div>
              <Label>Date *</Label>
              <Input type="date" value={form.date} onChange={(e) => setForm({ ...form, date: e.target.value })} data-testid="input-expense-date" />
            </div>
            <div>
              <Label>Amount (₹) *</Label>
              <NumberInput min="0" step="0.01" value={form.amount} onChange={(v) => setForm({ ...form, amount: v })} data-testid="input-expense-amount" />
            </div>
          </div>
          <div>
            <div className="flex items-center justify-between">
              <Label>Category *</Label>
              <button
                type="button"
                className="text-xs text-primary hover:underline flex items-center gap-1"
                onClick={() => setCatOpen(true)}
                data-testid="button-manage-categories"
              >
                <FolderPlus className="w-3 h-3" /> Manage
              </button>
            </div>
            <CategoryCombobox
              categories={activeCats}
              value={form.categoryId ? String(form.categoryId) : ""}
              onChange={(v) => pickCategory(Number(v))}
              testId="select-expense-category"
            />
          </div>
          <div>
            <Label className="flex items-center gap-1">
              Expense type *
              <InfoTip
                className="static h-4 w-4"
                side="bottom"
                align="start"
                text={"Direct: money spent to make or buy the goods you sell — freight / cartage inward, labour, wages, packing, factory power. It is taken off before Gross Profit. Indirect: money spent to run the business — rent, salary, office, phone, travel, advertising, delivery to customers. It is taken off after Gross Profit, to get Net Profit."}
              />
            </Label>
            <ExpenseTypeChoice value={form.expenseType} onChange={(t) => setForm({ ...form, expenseType: t })} />
          </div>
          <div>
            <Label>Paid From Account *</Label>
            <Select value={form.accountId ? String(form.accountId) : ""} onValueChange={(v) => pickAccount(Number(v))}>
              <SelectTrigger data-testid="select-expense-account"><SelectValue placeholder="Choose account" /></SelectTrigger>
              <SelectContent>
                {activeAccounts.map((a) => (
                  <SelectItem key={a.id} value={String(a.id)}>{a.name}</SelectItem>
                ))}
              </SelectContent>
            </Select>
            <p className="text-[11px] text-muted-foreground mt-1">Deducted from this account's balance and shows up in Cash Book.</p>
          </div>
          <div className="grid grid-cols-2 gap-4">
            <div>
              <Label>Payment Mode *</Label>
              <Select value={form.paymentMode} onValueChange={(v) => setForm({ ...form, paymentMode: v as any })}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="cash">Cash</SelectItem>
                  <SelectItem value="upi">UPI</SelectItem>
                  <SelectItem value="bank">Bank</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div>
              <Label>Paid To</Label>
              <Input value={form.paidTo ?? ""} onChange={(e) => setForm({ ...form, paidTo: e.target.value })} placeholder="vendor / person" />
            </div>
          </div>
          <div>
            <Label>Notes</Label>
            <Textarea rows={2} value={form.notes ?? ""} onChange={(e) => setForm({ ...form, notes: e.target.value })} />
          </div>
        </div>
        <DialogFooter>
          <Button variant="ghost" onClick={() => onOpenChange(false)}>Cancel</Button>
          <Button onClick={handleSave} disabled={create.isPending} data-testid="button-save-expense">
            {create.isPending && <Loader2 className="w-4 h-4 mr-2 animate-spin" />}Save
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
    <CategoriesDialog open={catOpen} onOpenChange={setCatOpen} categories={categories ?? []} />
    </>
  );
}

function ExpenseReportDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (b: boolean) => void }) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const [from, setFrom] = useState<string>(firstOfMonth());
  const [to, setTo] = useState<string>(todayISO());
  const [categoryId, setCategoryId] = useState<string>("all");
  const [groupBy, setGroupBy] = useState<"category" | "date">("category");
  const [typeFilter, setTypeFilter] = useState<"all" | ExpenseType>("all");

  const params = {
    from,
    to,
    ...(categoryId !== "all" ? { categoryId: Number(categoryId) } : {}),
    ...(typeFilter !== "all" ? { expenseType: typeFilter } : {}),
  };
  const { data: list, isLoading } = useListExpenses(params, {
    query: { enabled: open, queryKey: getListExpensesQueryKey(params) },
  });
  const { data: categories } = useListExpenseCategories({
    query: { enabled: open, queryKey: getListExpenseCategoriesQueryKey() },
  });
  const activeCats = useMemo(() => (categories ?? []).filter((c) => c.isActive), [categories]);

  const byDate = useMemo(() => {
    const totals = new Map<string, number>();
    for (const e of list?.items ?? []) {
      totals.set(e.date, (totals.get(e.date) ?? 0) + Number(e.amount));
    }
    return Array.from(totals.entries())
      .map(([date, total]) => ({ date, total }))
      .sort((a, b) => (a.date < b.date ? 1 : -1));
  }, [list?.items]);

  const del = useDeleteExpense();

  const handleDelete = (id: number) => {
    if (!confirm("Delete this expense?")) return;
    del.mutate({ id }, {
      onSuccess: () => {
        qc.invalidateQueries({ queryKey: ["/api/expenses"] });
        toast({ title: "Expense deleted" });
      },
    });
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-4xl w-[calc(100vw-1.5rem)] sm:w-full max-h-[92dvh] overflow-y-auto p-4 sm:p-6">
        <DialogHeader className="print:hidden">
          <DialogTitle className="flex items-center gap-2"><FileBarChart className="w-5 h-5" /> Expense Report</DialogTitle>
          <DialogDescription>Filter by date range and category, then print if needed.</DialogDescription>
        </DialogHeader>

        {/* Print-only heading — hidden on screen, shown when printing */}
        <div className="hidden print:block mb-2">
          <h1 className="text-xl font-bold">Expense Report</h1>
          <p className="text-sm text-muted-foreground">
            {from} to {to}{categoryId !== "all" ? ` — ${activeCats.find((c) => String(c.id) === categoryId)?.name ?? ""}` : ""}
          </p>
        </div>

        <div className="grid grid-cols-2 gap-3 sm:flex sm:flex-wrap sm:items-end print:hidden">
          <div className="space-y-1">
            <Label className="text-xs">From</Label>
            <Input type="date" value={from} onChange={(e) => setFrom(e.target.value)} className="w-full sm:w-40" data-testid="filter-from" />
          </div>
          <div className="space-y-1">
            <Label className="text-xs">To</Label>
            <Input type="date" value={to} onChange={(e) => setTo(e.target.value)} className="w-full sm:w-40" data-testid="filter-to" />
          </div>
          <div className="space-y-1">
            <Label className="text-xs">Type</Label>
            <Select value={typeFilter} onValueChange={(v) => setTypeFilter(v as any)}>
              <SelectTrigger className="w-full sm:w-36" data-testid="filter-expense-type"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All types</SelectItem>
                <SelectItem value="direct">Direct only</SelectItem>
                <SelectItem value="indirect">Indirect only</SelectItem>
              </SelectContent>
            </Select>
          </div>
          <div className="space-y-1">
            <Label className="text-xs">Category</Label>
            <Select value={categoryId} onValueChange={setCategoryId}>
              <SelectTrigger className="w-full sm:w-48"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All categories</SelectItem>
                {activeCats.map((c) => (
                  <SelectItem key={c.id} value={String(c.id)}>{c.name}</SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <Button variant="outline" size="sm" className="col-span-2 w-full sm:w-auto sm:ml-auto" onClick={() => window.print()} data-testid="button-print-expense-report">
            <Printer className="w-4 h-4 mr-1.5" /> Print
          </Button>
        </div>

        <div className="flex flex-wrap items-end justify-between gap-x-4 gap-y-1 text-sm border-b pb-2">
          <div>
            <span className="text-muted-foreground">Total in range</span>
            <div className="text-lg sm:text-xl font-bold font-mono">{formatRs(list?.total ?? 0)}</div>
          </div>
          <div className="flex gap-4 text-xs" data-testid="report-type-totals">
            <span><span className="text-orange-700 dark:text-orange-300 font-medium">Direct</span> <span className="font-mono font-semibold">{formatRs(list?.directTotal ?? 0)}</span></span>
            <span><span className="text-sky-700 dark:text-sky-300 font-medium">Indirect</span> <span className="font-mono font-semibold">{formatRs(list?.indirectTotal ?? 0)}</span></span>
          </div>
        </div>

        <div className="grid gap-4 lg:grid-cols-3">
          <Card info={"Every expense with its category, amount and the account it was paid from."} className="lg:col-span-2 print:border-0 print:shadow-none">
            <CardHeader className="print:hidden">
              <CardTitle className="text-base flex items-center gap-2"><Receipt className="w-4 h-4" /> Expense Entries</CardTitle>
            </CardHeader>
            <CardContent className="p-0">
              {isLoading ? (
                <div className="p-12 text-center text-muted-foreground"><Loader2 className="w-6 h-6 animate-spin mx-auto" /></div>
              ) : (list?.items ?? []).length === 0 ? (
                <div className="p-12 text-center text-muted-foreground">No expenses in this range.</div>
              ) : (
                <>
                  {/* Mobile: stacked cards — the 7-column table doesn't fit a phone */}
                  <ul className="divide-y sm:hidden print:hidden">
                    {(list?.items ?? []).map((e) => (
                      <li key={e.id} className="p-3 space-y-1.5" data-testid={`row-expense-${e.id}`}>
                        <div className="flex items-start justify-between gap-2">
                          <span className="font-mono font-semibold">{formatRs(e.amount)}</span>
                          <div className="flex items-center gap-2">
                            <span className="text-xs text-muted-foreground">{e.date}</span>
                            <Button size="icon" variant="ghost" className="h-7 w-7 -mr-1" onClick={() => handleDelete(e.id)} data-testid={`button-delete-expense-${e.id}`}>
                              <Trash2 className="w-4 h-4 text-destructive" />
                            </Button>
                          </div>
                        </div>
                        <div className="flex flex-wrap items-center gap-1.5">
                          <Badge variant="outline" className="bg-primary/10 text-primary border-primary/30">{e.categoryName}</Badge>
                          <TypeBadge type={e.expenseType} />
                          <Badge variant="outline" className={MODE_TONE[e.paymentMode]}>{MODE_LABEL[e.paymentMode]}</Badge>
                          {e.paidTo && <span className="text-xs text-muted-foreground">→ {e.paidTo}</span>}
                        </div>
                        {e.notes && <p className="text-xs text-muted-foreground">{e.notes}</p>}
                      </li>
                    ))}
                  </ul>

                  {/* Tablet/desktop + print: full table */}
                  <div className="hidden sm:block print:block overflow-x-auto">
                    <Table>
                      <TableHeader>
                        <TableRow>
                          <TableHead>Date</TableHead>
                          <TableHead>Category</TableHead>
                          <TableHead>Type</TableHead>
                          <TableHead>Paid To</TableHead>
                          <TableHead>Mode</TableHead>
                          <TableHead>Notes</TableHead>
                          <TableHead className="text-right">Amount</TableHead>
                          <TableHead className="print:hidden"></TableHead>
                        </TableRow>
                      </TableHeader>
                      <TableBody>
                        {(list?.items ?? []).map((e) => (
                          <TableRow key={e.id} data-testid={`row-expense-desktop-${e.id}`}>
                            <TableCell className="text-xs whitespace-nowrap">{e.date}</TableCell>
                            <TableCell>
                              <Badge variant="outline" className="bg-primary/10 text-primary border-primary/30">{e.categoryName}</Badge>
                            </TableCell>
                            <TableCell><TypeBadge type={e.expenseType} /></TableCell>
                            <TableCell className="text-sm">{e.paidTo || "—"}</TableCell>
                            <TableCell>
                              <Badge variant="outline" className={MODE_TONE[e.paymentMode]}>{MODE_LABEL[e.paymentMode]}</Badge>
                            </TableCell>
                            <TableCell className="text-xs text-muted-foreground max-w-[200px] truncate">{e.notes || "—"}</TableCell>
                            <TableCell className="text-right font-mono font-medium whitespace-nowrap">{formatRs(e.amount)}</TableCell>
                            <TableCell className="print:hidden">
                              <Button size="sm" variant="ghost" onClick={() => handleDelete(e.id)} data-testid={`button-delete-expense-desktop-${e.id}`}>
                                <Trash2 className="w-4 h-4 text-destructive" />
                              </Button>
                            </TableCell>
                          </TableRow>
                        ))}
                      </TableBody>
                    </Table>
                  </div>
                </>
              )}
            </CardContent>
          </Card>

          <Card info={"Expenses added up by category or by date."} className="print:border-0 print:shadow-none print:break-inside-avoid">
            <CardHeader className="flex flex-row items-center justify-between gap-2 space-y-0">
              <CardTitle className="text-base flex items-center gap-2">
                {groupBy === "category" ? <Tag className="w-4 h-4" /> : <CalendarDays className="w-4 h-4" />}
                By {groupBy === "category" ? "Category" : "Date"}
              </CardTitle>
              <div className="flex gap-1 print:hidden">
                <Button
                  size="sm"
                  variant={groupBy === "category" ? "default" : "outline"}
                  className="h-7 px-2 text-xs"
                  onClick={() => setGroupBy("category")}
                  data-testid="button-group-by-category"
                >
                  Category
                </Button>
                <Button
                  size="sm"
                  variant={groupBy === "date" ? "default" : "outline"}
                  className="h-7 px-2 text-xs"
                  onClick={() => setGroupBy("date")}
                  data-testid="button-group-by-date"
                >
                  Date
                </Button>
              </div>
            </CardHeader>
            <CardContent className="space-y-2">
              {groupBy === "category" ? (
                (list?.byCategory ?? []).length === 0 ? (
                  <div className="text-sm text-muted-foreground text-center py-6">No data.</div>
                ) : (list?.byCategory ?? []).map((row) => {
                  const pct = (list?.total ?? 0) > 0 ? (row.total / (list?.total ?? 1)) * 100 : 0;
                  return (
                    <div key={`${row.categoryId}-${row.categoryName}`} className="space-y-1">
                      <div className="flex justify-between text-sm">
                        <span className="font-medium">{row.categoryName}</span>
                        <span className="font-mono">{formatRs(row.total)}</span>
                      </div>
                      <div className="h-2 bg-muted rounded print:hidden">
                        <div className="h-full bg-primary rounded" style={{ width: `${pct}%` }} />
                      </div>
                    </div>
                  );
                })
              ) : byDate.length === 0 ? (
                <div className="text-sm text-muted-foreground text-center py-6">No data.</div>
              ) : byDate.map((row) => {
                const pct = (list?.total ?? 0) > 0 ? (row.total / (list?.total ?? 1)) * 100 : 0;
                return (
                  <div key={row.date} className="space-y-1">
                    <div className="flex justify-between text-sm">
                      <span className="font-medium">{row.date}</span>
                      <span className="font-mono">{formatRs(row.total)}</span>
                    </div>
                    <div className="h-2 bg-muted rounded print:hidden">
                      <div className="h-full bg-primary rounded" style={{ width: `${pct}%` }} />
                    </div>
                  </div>
                );
              })}
            </CardContent>
          </Card>
        </div>
      </DialogContent>
    </Dialog>
  );
}

function CategoriesDialog({ open, onOpenChange, categories }: { open: boolean; onOpenChange: (b: boolean) => void; categories: { id: number; name: string; isActive: boolean; expenseType: ExpenseType }[] }) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const create = useCreateExpenseCategory();
  const update = useUpdateExpenseCategory();
  const del = useDeleteExpenseCategory();
  const [name, setName] = useState("");
  const [newType, setNewType] = useState<ExpenseType>("indirect");

  const setType = (id: number, expenseType: ExpenseType) => {
    update.mutate({ id, data: { expenseType } }, {
      onSuccess: () => qc.invalidateQueries({ queryKey: getListExpenseCategoriesQueryKey() }),
      onError: (e: any) => toast({ title: "Failed", description: e?.message, variant: "destructive" }),
    });
  };

  const handleAdd = () => {
    if (!name.trim()) return;
    create.mutate({ data: { name: name.trim(), expenseType: newType } }, {
      onSuccess: () => {
        qc.invalidateQueries({ queryKey: getListExpenseCategoriesQueryKey() });
        setName("");
        toast({ title: "Category added" });
      },
      onError: (e: any) => toast({ title: "Failed", description: e?.message, variant: "destructive" }),
    });
  };

  const handleDel = (id: number) => {
    if (!confirm("Deactivate this category?")) return;
    del.mutate({ id }, {
      onSuccess: () => {
        qc.invalidateQueries({ queryKey: getListExpenseCategoriesQueryKey() });
        toast({ title: "Deactivated" });
      },
    });
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>Expense Categories</DialogTitle>
          <DialogDescription>Each category's usual type fills in when you pick it on a new expense. Changing it here does not change entries already made.</DialogDescription>
        </DialogHeader>
        <div className="space-y-2">
          <div className="flex gap-2">
            <Input placeholder="New category name" value={name} onChange={(e) => setName(e.target.value)} data-testid="input-new-category" />
            <Button onClick={handleAdd} disabled={create.isPending} data-testid="button-add-category">
              <Plus className="w-4 h-4" />
            </Button>
          </div>
          <ExpenseTypeChoice value={newType} onChange={setNewType} testId="new-category-type" />
        </div>
        <div className="max-h-[300px] overflow-auto border rounded">
          <Table>
            <TableBody>
              {categories.map((c) => (
                <TableRow key={c.id}>
                  <TableCell className="py-2">{c.name}</TableCell>
                  <TableCell className="py-2">
                    {!c.isActive ? (
                      <Badge variant="outline" className="bg-muted text-muted-foreground">Inactive</Badge>
                    ) : (
                      <div className="inline-flex rounded-md border overflow-hidden text-xs" data-testid={`category-type-${c.id}`}>
                        {(["direct", "indirect"] as const).map((t) => (
                          <button
                            key={t}
                            type="button"
                            onClick={() => c.expenseType !== t && setType(c.id, t)}
                            className={cn("px-2 py-1", c.expenseType === t ? (t === "direct" ? "bg-orange-500 text-white" : "bg-sky-600 text-white") : "hover:bg-accent")}
                            data-testid={`category-type-${c.id}-${t}`}
                          >
                            {TYPE_LABEL[t]}
                          </button>
                        ))}
                      </div>
                    )}
                  </TableCell>
                  <TableCell className="text-right">
                    {c.isActive && (
                      <Button size="sm" variant="ghost" onClick={() => handleDel(c.id)}>
                        <Trash2 className="w-4 h-4 text-destructive" />
                      </Button>
                    )}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
        <DialogFooter>
          <Button variant="ghost" onClick={() => onOpenChange(false)}>Close</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
