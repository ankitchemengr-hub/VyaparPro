import { useEffect, useState } from "react";
import { Link, useLocation, useSearch } from "wouter";
import { usePageMeta } from "@/lib/seo";
import { CheckoutBox, CYCLES, type BillingCycle, type PlanWithOffer } from "@/components/site/pricing-bits";
import {
  useListPortalPlans, useRegisterPortalCustomer, useCreatePortalPaymentOrder, useVerifyPortalPayment,
} from "@workspace/api-client-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Checkbox } from "@/components/ui/checkbox";
import { Card, CardContent } from "@/components/ui/card";
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from "@/components/ui/select";
import { useToast } from "@/hooks/use-toast";
import { Loader2, CheckCircle2, Building2 } from "lucide-react";
import { SiteHeader } from "@/components/site/site-header";
import { SiteFooter } from "@/components/site/site-footer";
import { CodeEntry, apiErrorText } from "@/components/code-entry";
import { track } from "@/lib/analytics";

declare global {
  interface Window {
    Razorpay: any;
  }
}

// Loads Razorpay's Checkout.js only on this page — not every page in the app.
function useRazorpayScript() {
  const [ready, setReady] = useState(!!window.Razorpay);
  useEffect(() => {
    if (window.Razorpay) { setReady(true); return; }
    const script = document.createElement("script");
    script.src = "https://checkout.razorpay.com/v1/checkout.js";
    script.async = true;
    script.onload = () => setReady(true);
    document.body.appendChild(script);
    return () => { document.body.removeChild(script); };
  }, []);
  return ready;
}

export default function PortalRegister() {
  usePageMeta("Create Your Account", "Register your business on SHRADHA ERP — GST billing, inventory, purchases and accounts in one cloud ERP.");
  const search = useSearch();
  const [, setLocation] = useLocation();
  const { toast } = useToast();
  const razorpayReady = useRazorpayScript();

  const preselectedPlan = new URLSearchParams(search).get("plan") ?? "";
  // Shared Refer & Earn link: /register?ref=SHRXXXXX
  const sharedRef = (new URLSearchParams(search).get("ref") ?? "").trim().toUpperCase();
  const { data: plans = [] } = useListPortalPlans();
  const register = useRegisterPortalCustomer();
  const createOrder = useCreatePortalPaymentOrder();
  const verifyPayment = useVerifyPortalPayment();

  const [step, setStep] = useState<"form" | "verify" | "paying" | "done">("form");
  // Set after signup: the emailed-code step, then payment (or straight to done).
  const [pending, setPending] = useState<{
    challengeId: string; email: string; subscriptionId: number; requiresPayment: boolean;
  } | null>(null);

  const afterVerified = (p: { subscriptionId: number; requiresPayment: boolean }) => {
    track("signup_verified");
    if (p.requiresPayment) {
      setStep("paying");
      runPayment(p.subscriptionId, form.planSlug);
    } else {
      setStep("done");
    }
  };
  const [form, setForm] = useState({
    businessName: "", ownerName: "", mobile: "", email: "", password: "", confirmPassword: "",
    businessType: "", city: "", state: "", gstin: "", referralCode: sharedRef, planSlug: preselectedPlan, agree: false,
  });

  useEffect(() => {
    if (!form.planSlug && plans.length > 0) {
      setForm((f) => ({ ...f, planSlug: preselectedPlan || plans[0].slug }));
    }
  }, [plans, preselectedPlan]); // eslint-disable-line react-hooks/exhaustive-deps

  const selectedPlan = plans.find((p) => p.slug === form.planSlug) as PlanWithOffer | undefined;
  // Paid straight away (no free trial): choose the period and a coupon here.
  const paysNow = !!selectedPlan && selectedPlan.trialDays === 0 && selectedPlan.priceMonthly > 0;
  const [cycle, setCycle] = useState<BillingCycle>("monthly");
  const [coupon, setCoupon] = useState("");

  // Check the referral code as it's typed: a valid one shows its discount.
  const [refCheck, setRefCheck] = useState<{ code: string; valid: boolean; newCustomerPct: number } | null>(null);
  useEffect(() => {
    const c = form.referralCode.trim().toUpperCase();
    if (c.length < 4) { setRefCheck(null); return; }
    let live = true;
    const t = setTimeout(() => {
      fetch(`/api/portal/referral-code/${encodeURIComponent(c)}`)
        .then((r) => r.json())
        .then((d) => { if (live) setRefCheck({ code: c, valid: !!d.valid, newCustomerPct: Number(d.newCustomerPct) || 0 }); })
        .catch(() => {});
    }, 400);
    return () => { live = false; clearTimeout(t); };
  }, [form.referralCode]);
  const validRef = refCheck?.valid && refCheck.code === form.referralCode.trim().toUpperCase() ? refCheck.code : "";

  const runPayment = (subscriptionId: number, planSlug: string) => {
    if (!razorpayReady) {
      toast({ title: "Payment is still loading", description: "Please try again in a moment.", variant: "destructive" });
      return;
    }
    // couponCode isn't in the generated request type; the server reads it.
    const order: Parameters<typeof createOrder.mutate>[0]["data"] & { couponCode?: string } = {
      subscriptionId, planSlug, billingCycle: cycle, ...(coupon ? { couponCode: coupon } : {}),
    };
    createOrder.mutate(
      { data: order },
      {
        onSuccess: (order) => {
          const rzp = new window.Razorpay({
            key: order.keyId,
            order_id: order.orderId,
            amount: Math.round(order.amount * 100),
            currency: order.currency,
            name: "SHRADHA ERP",
            description: `${selectedPlan?.name ?? "Subscription"} — ${CYCLES.find((c) => c.value === cycle)?.label ?? "Monthly"}`,
            prefill: { name: form.ownerName, email: form.email, contact: form.mobile },
            theme: { color: "#2563eb" },
            handler: (response: any) => {
              verifyPayment.mutate(
                {
                  data: {
                    razorpayOrderId: response.razorpay_order_id,
                    razorpayPaymentId: response.razorpay_payment_id,
                    razorpaySignature: response.razorpay_signature,
                  },
                },
                {
                  onSuccess: () => setStep("done"),
                  onError: () => toast({ title: "Payment verification failed", description: "Please contact support with your payment ID.", variant: "destructive" }),
                },
              );
            },
            modal: { ondismiss: () => setStep("form") },
          });
          rzp.open();
        },
        onError: () => {
          toast({ title: "Could not start payment", variant: "destructive" });
          setStep("form");
        },
      },
    );
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!/^[^\s@]+@[^\s@]+\.[a-z]{2,}$/i.test(form.email.trim())) {
      toast({ title: "Enter a valid email", description: "We send your verification code and invoices there.", variant: "destructive" });
      return;
    }
    if (form.password.length < 8) {
      toast({ title: "Password must be at least 8 characters", variant: "destructive" });
      return;
    }
    if (form.password !== form.confirmPassword) {
      toast({ title: "Passwords do not match", variant: "destructive" });
      return;
    }
    if (!form.mobile.match(/^\d{10}$/)) {
      toast({ title: "Enter a valid 10-digit mobile number", variant: "destructive" });
      return;
    }
    if (form.gstin && !/^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/.test(form.gstin.toUpperCase())) {
      toast({ title: "GSTIN format looks invalid", description: "Leave it blank if you're not sure — you can add it later.", variant: "destructive" });
      return;
    }
    if (!form.planSlug) {
      toast({ title: "Please select a plan", variant: "destructive" });
      return;
    }
    if (!form.agree) {
      toast({ title: "Please accept the Terms & Conditions and Privacy Policy", variant: "destructive" });
      return;
    }

    register.mutate(
      {
        data: {
          businessName: form.businessName.trim(),
          ownerName: form.ownerName.trim(),
          mobile: form.mobile.trim(),
          email: form.email.trim() || undefined,
          password: form.password,
          businessType: form.businessType.trim() || undefined,
          city: form.city.trim() || undefined,
          state: form.state.trim() || undefined,
          gstin: form.gstin.trim() || undefined,
          referralCode: form.referralCode.trim() || undefined,
          planSlug: form.planSlug,
          billingCycle: paysNow ? cycle : "monthly",
        },
      },
      {
        onSuccess: (result) => {
          track("signup_submitted");
          const v = (result as any).verification as { challengeId: string; email: string; sent: boolean } | null | undefined;
          if (v?.challengeId) {
            // Prove the email first; payment / trial continues after the code.
            setPending({ challengeId: v.challengeId, email: v.email, subscriptionId: result.subscriptionId, requiresPayment: result.requiresPayment });
            setStep("verify");
            if (!v.sent) toast({ title: "We couldn't send the code yet", description: "Tap “Resend code” in a minute.", variant: "destructive" });
          } else {
            // No code could be created — the email gets verified at first login.
            afterVerified({ subscriptionId: result.subscriptionId, requiresPayment: result.requiresPayment });
          }
        },
        onError: (err) => {
          // The server says exactly what's wrong (e.g. mobile already registered).
          toast({ title: "Registration failed", description: apiErrorText(err, "Please check your details and try again."), variant: "destructive" });
        },
      },
    );
  };

  if (step === "verify" && pending) {
    return (
      <div className="min-h-screen bg-white text-slate-900">
        <SiteHeader />
        <div className="max-w-sm mx-auto px-4 py-16">
          <Card>
            <CardContent className="p-6">
              <CodeEntry
                title="Verify your email"
                description="We sent a 6-digit code to"
                email={pending.email}
                challengeId={pending.challengeId}
                verifyUrl="/api/portal/verify-email"
                resendUrl="/api/portal/verify-email/resend"
                onVerified={() => {
                  toast({ title: "Email verified" });
                  afterVerified(pending);
                }}
              />
            </CardContent>
          </Card>
        </div>
        <SiteFooter />
      </div>
    );
  }

  if (step === "done") {
    return (
      <div className="min-h-screen bg-white text-slate-900">
        <SiteHeader />
        <div className="max-w-md mx-auto px-4 py-24 text-center">
          <CheckCircle2 className="w-16 h-16 text-teal-600 mx-auto mb-4" />
          <h1 className="text-2xl font-bold">Account created successfully!</h1>
          <p className="mt-2 text-slate-500">Log in to your customer portal to get started.</p>
          <Link href="/login">
            <Button className="mt-6 bg-blue-600 hover:bg-blue-700">Go to Login</Button>
          </Link>
        </div>
        <SiteFooter />
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-white text-slate-900">
      <SiteHeader />
      <section className="max-w-xl mx-auto px-4 py-14">
        <div className="text-center mb-8">
          <Building2 className="w-10 h-10 text-blue-600 mx-auto" />
          <h1 className="text-2xl font-bold mt-2">Create Your Account</h1>
          <p className="text-slate-500 text-sm mt-1">Start your SHRADHA ERP journey in minutes.</p>
        </div>

        <Card>
          <CardContent className="p-6">
            <form onSubmit={handleSubmit} className="space-y-4">
              <div className="grid grid-cols-2 gap-3">
                <div className="space-y-1.5 col-span-2 sm:col-span-1">
                  <Label>Business Name *</Label>
                  <Input value={form.businessName} onChange={(e) => setForm({ ...form, businessName: e.target.value })} required />
                </div>
                <div className="space-y-1.5 col-span-2 sm:col-span-1">
                  <Label>Owner Name *</Label>
                  <Input value={form.ownerName} onChange={(e) => setForm({ ...form, ownerName: e.target.value })} required />
                </div>
                <div className="space-y-1.5 col-span-2 sm:col-span-1">
                  <Label>Mobile Number *</Label>
                  <Input value={form.mobile} onChange={(e) => setForm({ ...form, mobile: e.target.value.replace(/\D/g, "").slice(0, 10) })} required />
                </div>
                <div className="space-y-1.5 col-span-2 sm:col-span-1">
                  <Label>Email * <span className="font-normal text-slate-400">(your login ID)</span></Label>
                  <Input type="email" value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} required />
                </div>
                <div className="space-y-1.5 col-span-2 sm:col-span-1">
                  <Label>Password *</Label>
                  <Input type="password" value={form.password} onChange={(e) => setForm({ ...form, password: e.target.value })} required minLength={8} placeholder="At least 8 characters" />
                </div>
                <div className="space-y-1.5 col-span-2 sm:col-span-1">
                  <Label>Confirm Password *</Label>
                  <Input type="password" value={form.confirmPassword} onChange={(e) => setForm({ ...form, confirmPassword: e.target.value })} required />
                </div>
                <div className="space-y-1.5 col-span-2 sm:col-span-1">
                  <Label>Business Type</Label>
                  <Input value={form.businessType} onChange={(e) => setForm({ ...form, businessType: e.target.value })} placeholder="e.g. Retail" />
                </div>
                <div className="space-y-1.5 col-span-2 sm:col-span-1">
                  <Label>City</Label>
                  <Input value={form.city} onChange={(e) => setForm({ ...form, city: e.target.value })} />
                </div>
                <div className="space-y-1.5 col-span-2 sm:col-span-1">
                  <Label>State</Label>
                  <Input value={form.state} onChange={(e) => setForm({ ...form, state: e.target.value })} />
                </div>
                <div className="space-y-1.5 col-span-2 sm:col-span-1">
                  <Label>GSTIN (Optional)</Label>
                  <Input value={form.gstin} onChange={(e) => setForm({ ...form, gstin: e.target.value.toUpperCase() })} />
                </div>
                <div className="space-y-1.5 col-span-2 sm:col-span-1">
                  <Label>Referral Code (Optional)</Label>
                  <Input value={form.referralCode} onChange={(e) => setForm({ ...form, referralCode: e.target.value.toUpperCase() })} />
                  {refCheck && refCheck.code === form.referralCode.trim().toUpperCase() && (
                    refCheck.valid
                      ? <p className="text-xs text-emerald-700">✓ Code applied{refCheck.newCustomerPct > 0 ? ` — ${+refCheck.newCustomerPct.toFixed(2)}% off your first payment` : ""}</p>
                      : <p className="text-xs text-amber-700">This referral code was not found. You can still sign up.</p>
                  )}
                </div>
                <div className="space-y-1.5 col-span-2">
                  <Label>Plan *</Label>
                  <Select value={form.planSlug} onValueChange={(v) => setForm({ ...form, planSlug: v })}>
                    <SelectTrigger><SelectValue placeholder="Choose a plan" /></SelectTrigger>
                    <SelectContent>
                      {plans.map((p) => (
                        <SelectItem key={p.slug} value={p.slug}>
                          {p.name} — {p.priceMonthly > 0
                            ? `₹${((p as PlanWithOffer).offer?.price ?? p.priceMonthly).toLocaleString("en-IN")}/mo + GST${(p as PlanWithOffer).offer ? ` (${(p as PlanWithOffer).offer!.label || "offer"})` : ""}`
                            : "Custom pricing"}
                          {p.trialDays > 0 ? ` (${p.trialDays}-day free trial)` : ""}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
                {paysNow && selectedPlan && (
                  <div className="col-span-2">
                    <CheckoutBox
                      planSlug={selectedPlan.slug}
                      cycleDiscounts={selectedPlan.cycleDiscounts}
                      monthlyPrice={selectedPlan.priceMonthly}
                      yearlyPrice={selectedPlan.yearlyPrice}
                      cycle={cycle}
                      onCycle={setCycle}
                      coupon={coupon}
                      onCoupon={setCoupon}
                      referralCode={validRef}
                    />
                  </div>
                )}
                {selectedPlan && selectedPlan.trialDays > 0 && (
                  <p className="col-span-2 text-xs text-slate-500">
                    {selectedPlan.trialDays}-day free trial — no payment now. Choose monthly or yearly billing and use a coupon when you renew.
                  </p>
                )}
              </div>

              <div className="flex items-start gap-2 pt-2">
                <Checkbox id="agree" checked={form.agree} onCheckedChange={(v) => setForm({ ...form, agree: !!v })} />
                <Label htmlFor="agree" className="text-xs font-normal text-slate-500 leading-snug">
                  I agree to the{" "}
                  <a href="/terms" target="_blank" rel="noopener" className="text-blue-600 underline">Terms &amp; Conditions</a>,{" "}
                  <a href="/privacy" target="_blank" rel="noopener" className="text-blue-600 underline">Privacy Policy</a> and{" "}
                  <a href="/refund-policy" target="_blank" rel="noopener" className="text-blue-600 underline">Refund Policy</a>.
                </Label>
              </div>

              <Button type="submit" className="w-full bg-blue-600 hover:bg-blue-700" disabled={register.isPending || step === "paying"}>
                {(register.isPending || step === "paying") && <Loader2 className="w-4 h-4 mr-2 animate-spin" />}
                {step === "paying" ? "Waiting for payment…" : "Create Account"}
              </Button>
              <p className="text-center text-xs text-slate-500">
                Already have an account? <Link href="/login" className="text-blue-600 hover:underline">Log in</Link>
              </p>
            </form>
          </CardContent>
        </Card>
      </section>
      <SiteFooter />
    </div>
  );
}
