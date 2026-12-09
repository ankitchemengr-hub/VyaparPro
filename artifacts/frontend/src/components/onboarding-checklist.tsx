// "Get started" checklist on the admin dashboard for a new company. Each step
// ticks itself from the company's own data (GET /api/dashboard/onboarding)
// and opens the screen where it's done. Hidden once every step is done, or
// when the admin closes it (remembered on this device).
import React from "react";
import { useLocation } from "wouter";
import { useQuery } from "@tanstack/react-query";
import { Card, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { useAuth } from "@/contexts/use-auth";
import {
  Building2, Image as ImageIcon, Package, Users, FileText, UserPlus, Upload,
  CheckCircle2, ChevronRight, X, Rocket,
} from "lucide-react";
import { cn } from "@/lib/utils";

type Status = {
  details: boolean;
  logo: boolean;
  product: boolean;
  customer: boolean;
  invoice: boolean;
  staff: boolean;
};

const STEPS: { key: keyof Status; icon: typeof Building2; title: string; hint: string; href: string }[] = [
  { key: "details", icon: Building2, title: "Add your shop details", hint: "Address, mobile and GSTIN — printed on every bill", href: "/settings?s=printing" },
  { key: "logo", icon: ImageIcon, title: "Upload your logo", hint: "Shows on bills and the login screen", href: "/settings?s=company" },
  { key: "product", icon: Package, title: "Add your first product", hint: "Name, rate, GST % and opening stock", href: "/inventory" },
  { key: "customer", icon: Users, title: "Add your first customer", hint: "Name and mobile — the rest is optional", href: "/customers" },
  { key: "invoice", icon: FileText, title: "Make your first bill", hint: "Customer → items → save, then print or share on WhatsApp", href: "/billing" },
  { key: "staff", icon: UserPlus, title: "Add your staff", hint: "Logins for store, salesman or accountant", href: "/users" },
];

export function OnboardingChecklist() {
  const [, setLocation] = useLocation();
  const { user } = useAuth();
  const hideKey = `onboarding-hidden-${user?.activeCompanyId ?? user?.companyId ?? "x"}`;
  const [hidden, setHidden] = React.useState(() => {
    try { return localStorage.getItem(hideKey) === "1"; } catch { return false; }
  });

  const { data } = useQuery<Status>({
    queryKey: ["/api/dashboard/onboarding"],
    queryFn: async () => {
      const r = await fetch("/api/dashboard/onboarding", { credentials: "include" });
      if (!r.ok) throw new Error(String(r.status));
      return r.json();
    },
    enabled: !hidden,
    staleTime: 30_000,
  });

  if (hidden || !data) return null;
  const done = STEPS.filter((s) => data[s.key]).length;
  if (done === STEPS.length) return null;
  const next = STEPS.find((s) => !data[s.key]);

  const close = () => {
    try { localStorage.setItem(hideKey, "1"); } catch { /* private mode */ }
    setHidden(true);
  };

  return (
    <Card className="border-primary/30 bg-gradient-to-br from-primary/5 to-transparent" data-testid="card-onboarding">
      <CardContent className="p-4 sm:p-5 space-y-4">
        <div className="flex items-start gap-3">
          <div className="rounded-full bg-primary/10 p-2 shrink-0">
            <Rocket className="h-5 w-5 text-primary" />
          </div>
          <div className="flex-1 min-w-0">
            <div className="font-semibold text-lg leading-tight">Get started</div>
            <p className="text-sm text-muted-foreground">
              {done} of {STEPS.length} done — finish these and your ERP is ready for daily billing.
            </p>
          </div>
          <Button variant="ghost" size="icon" className="h-8 w-8 shrink-0" onClick={close} title="Hide" aria-label="Hide checklist" data-testid="button-hide-onboarding">
            <X className="h-4 w-4" />
          </Button>
        </div>

        <div className="h-2 rounded-full bg-muted overflow-hidden">
          <div className="h-full bg-primary transition-all" style={{ width: `${(done / STEPS.length) * 100}%` }} />
        </div>

        <div className="grid gap-2 sm:grid-cols-2">
          {STEPS.map((s, i) => {
            const ok = data[s.key];
            const isNext = next?.key === s.key;
            const Icon = s.icon;
            return (
              <button
                key={s.key}
                type="button"
                onClick={() => setLocation(s.href)}
                className={cn(
                  "flex items-center gap-3 rounded-lg border bg-background p-3 text-left transition-colors hover:bg-muted/50",
                  isNext && "border-primary ring-1 ring-primary/40",
                  ok && "opacity-70",
                )}
                data-testid={`onboarding-step-${s.key}`}
              >
                {ok ? (
                  <CheckCircle2 className="h-6 w-6 shrink-0 text-green-600" />
                ) : (
                  <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full border-2 border-primary/50 text-xs font-bold text-primary">
                    {i + 1}
                  </span>
                )}
                <Icon className="h-4 w-4 shrink-0 text-muted-foreground" />
                <span className="min-w-0 flex-1">
                  <span className={cn("block font-medium leading-snug", ok && "line-through")}>{s.title}</span>
                  {!ok && <span className="block text-xs text-muted-foreground">{s.hint}</span>}
                </span>
                {!ok && <ChevronRight className="h-4 w-4 shrink-0 text-muted-foreground" />}
              </button>
            );
          })}
        </div>

        <button
          type="button"
          onClick={() => setLocation("/settings?s=data-import")}
          className="flex w-full items-center gap-2 rounded-lg border border-dashed p-3 text-left text-sm hover:bg-muted/50"
          data-testid="onboarding-import"
        >
          <Upload className="h-4 w-4 shrink-0 text-primary" />
          <span className="flex-1">
            <span className="font-medium">Already using Vyapar, Busy, Marg or Excel?</span>{" "}
            <span className="text-muted-foreground">Import your customers and items in one go.</span>
          </span>
          <ChevronRight className="h-4 w-4 shrink-0 text-muted-foreground" />
        </button>
      </CardContent>
    </Card>
  );
}
