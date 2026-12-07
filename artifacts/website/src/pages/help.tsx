import { useEffect, useMemo, useState } from "react";
import { Link, useSearch, useLocation } from "wouter";
import {
  ArrowLeft, ArrowRight, Search, Rocket, Building2, Package, Users, Receipt, HandCoins, Truck,
  Boxes, UserCog, Wallet, BarChart3, Factory, Globe, DatabaseBackup, CreditCard, MessageCircle, PlayCircle, Lightbulb,
} from "lucide-react";
import { SiteHeader } from "@/components/site/site-header";
import { SiteFooter } from "@/components/site/site-footer";
import { LEGAL } from "@/lib/legal";
import { usePageMeta } from "@/lib/seo";

// Help & Tutorials: one card per guide; a card opens the guide on its own
// screen (/help?g=<key>) with a Back button. `video` takes a YouTube link
// when a tutorial video is ready — it then shows above the steps.
type Guide = {
  key: string;
  icon: typeof Rocket;
  title: string;
  summary: string;
  steps: string[];
  tip?: string;
  video?: string;
};

const GUIDES: Guide[] = [
  {
    key: "start",
    icon: Rocket,
    title: "Getting started",
    summary: "Create your account, verify your email and open your ERP.",
    steps: [
      "Open www.shradhaerp.com and tap Get Started.",
      "Fill in Business Name, Owner Name, Mobile, Email and a password, pick a plan, and tap Create Account.",
      "Type the 6-digit code we email you to verify your email. The free trial (or payment for a paid plan) starts right after.",
      "Log in on the website. Your Dashboard shows your plan and days remaining.",
      "Tap Open ERP. Log in with the same email and password. This is where you bill, keep stock and accounts.",
      "Bookmark your ERP link, or add it to your phone's Home screen, so you can open it in one tap.",
    ],
    tip: "Do the next three guides first (Company & bill print, Products, Customers). Then your first bill takes a minute.",
  },
  {
    key: "company",
    icon: Building2,
    title: "Company details & bill print",
    summary: "Your shop name, GSTIN, address and logo on every bill.",
    steps: [
      "In the ERP open Settings.",
      "Printing: enter the shop details printed on bills (name, address, GSTIN, phone, bank details) and pick the bill layout and paper size (A4, A5 or thermal).",
      "Company: upload your logo. It shows on bills and on the login screen.",
      "Document Sequences: set the prefix and next number for invoices, quotations and other documents (for example INV-0001).",
      "Brand Logos (optional): logos of the brands you deal in, printed at the bottom of every bill.",
      "Make a test bill and print it to check how it looks.",
    ],
  },
  {
    key: "products",
    icon: Package,
    title: "Add products",
    summary: "Your items with HSN, GST %, rates, unit and opening stock.",
    steps: [
      "Open Inventory and tap Add Product.",
      "Enter the name, unit, HSN code and GST %, the sale rate(s) and the purchase rate.",
      "Enter the opening stock and a minimum stock. Items below their minimum are flagged so you know what to re-order.",
      "Add a Barcode or Part No. if you bill with a scanner (see Make a bill).",
      "Use Brands to keep a brand list, and Price List to change many rates at once.",
    ],
    tip: "Have your items in Excel (or in Vyapar, Busy, Marg)? Settings → Data Import brings items and parties in at once.",
  },
  {
    key: "customers",
    icon: Users,
    title: "Add customers & suppliers",
    summary: "Parties with GSTIN, address and opening balance.",
    steps: [
      "Open Customers and tap Add Entity.",
      "Enter the name, mobile, address and GSTIN (for B2B GST bills), and any opening balance they owe you.",
      "Suppliers (vendors) can be added from Purchases with Add Vendor while making a purchase bill.",
      "Open a customer to see their ledger: bills, payments and balance.",
    ],
  },
  {
    key: "billing",
    icon: Receipt,
    title: "Make a bill",
    summary: "GST or non-GST invoice, quotation, challan or order. Print or share.",
    steps: [
      "Open Billing.",
      "Pick the customer, or Walk-in / Cash customer for a counter sale.",
      "Search a product by name, item code, barcode or part no. and press Enter. Set the qty and rate. The GST is worked out for you.",
      "Choose the document type if it is not an invoice: Quotation, Proforma, Delivery Challan or Sale Order.",
      "Tap Save. Then Print, or share the bill on WhatsApp.",
      "All bills are in Invoices: search, filter, reprint, edit or cancel. Returns go through Sales Return.",
    ],
    tip: "Using a barcode scanner? Settings → Billing Scan shows a scan box on Billing: each scan adds 1, or scan then type the qty.",
  },
  {
    key: "payments",
    icon: HandCoins,
    title: "Receive payments",
    summary: "Record money received against bills and see who owes what.",
    steps: [
      "Open the bill in Invoices (or open Payments) and tap Record Payment.",
      "Enter the amount received and any discount.",
      "Pick the account the money went into (cash, bank, UPI) and the payment mode, add a reference if you like, and tap Record.",
      "Khatabook shows every customer's and supplier's balance at a glance. A customer's ledger shows each bill and payment.",
    ],
  },
  {
    key: "purchases",
    icon: Truck,
    title: "Purchase bills",
    summary: "Enter what you buy. Stock goes up and the supplier's balance is kept.",
    steps: [
      "Open Purchases and start a new purchase bill.",
      "Pick the supplier (or Add Vendor), the bill number and date.",
      "Add the items with qty and rate (Add Line for more rows).",
      "Tap Save Purchase. Stock of each item goes up and the supplier's balance is updated.",
      "When you pay the supplier, record it in Khatabook. It shows what you still owe each supplier.",
    ],
  },
  {
    key: "stock",
    icon: Boxes,
    title: "Stock & inventory",
    summary: "Live stock, item history, physical count and low-stock list.",
    steps: [
      "Inventory shows each item's current stock. Sales take it down and purchases put it up, by themselves.",
      "Item Register shows every purchase, sale and adjustment of one item over a date range.",
      "Stock Adjustment: after a physical count, enter the real stock and the ERP records the difference.",
      "Keep a minimum stock on each item to see what needs re-ordering.",
    ],
  },
  {
    key: "staff",
    icon: UserCog,
    title: "Staff logins & roles",
    summary: "Give each person their own login and only the screens they need.",
    steps: [
      "Open User Accounts and tap Add User Account.",
      "Enter a username and password, and pick a role: Admin, Salesman, Store, Accountant, GST Accountant, Manufacturing or Counter.",
      "Settings → Permissions decides what each role may see and do (for example, who can edit rates or delete bills).",
      "Each person logs in on the same ERP link with their own login. Every change is recorded with who made it.",
    ],
    tip: "You can also give a customer their own login. They see your catalog, place orders and check their statement themselves.",
  },
  {
    key: "accounts",
    icon: Wallet,
    title: "Cash, bank & expenses",
    summary: "Accounts, Cash Book and day-to-day expenses.",
    steps: [
      "Accounts: tap Add Account for each bank account, cash box or UPI wallet.",
      "Cash Book shows money in and out for each day.",
      "Expenses: tap Add Expense for rent, salary, transport and other costs. They show in your profit & loss.",
    ],
  },
  {
    key: "reports",
    icon: BarChart3,
    title: "Reports & GST",
    summary: "Sales, tax, profit & loss, GSTR-1, Trial Balance and Balance Sheet.",
    steps: [
      "Reports: sales, purchase, tax, stock and profit & loss reports. Pick a report card, set the dates, then print or download.",
      "Books & Audit: Trial Balance, Profit & Loss, Balance Sheet, Day Book, GSTR-1, journal and contra vouchers, debit and credit notes, and bank reconciliation.",
      "Give your CA a login with the Accountant or GST Accountant role so they can see the books themselves.",
    ],
  },
  {
    key: "manufacturing",
    icon: Factory,
    title: "Manufacturing",
    summary: "Bill of materials, job cards and production.",
    steps: [
      "Bill of Materials: for each product you make, list the raw materials and how much one batch gives.",
      "Manufacturing shows the work to do: job cards for customer orders that are short of stock first, then items below their minimum stock.",
      "Record production. The finished goods go up and the raw materials come down by the BOM.",
      "Auto Manufacturing keeps made products from going into negative stock when you sell them.",
    ],
  },
  {
    key: "domain",
    icon: Globe,
    title: "Your own web address",
    summary: "Open your ERP on yourname.shradhaerp.com or your own domain.",
    steps: [
      "Log in on www.shradhaerp.com and open My Domain from your Dashboard.",
      "Pick a free yourname.shradhaerp.com address, or enter your own domain (like erp.yourshop.com).",
      "For your own domain, add the DNS record shown on the page at your domain provider. It goes live by itself once the DNS is correct (usually within an hour), and we email you.",
      "On your own address only your company's staff can log in.",
    ],
  },
  {
    key: "backup",
    icon: DatabaseBackup,
    title: "Backup & restore",
    summary: "Download a copy of your data whenever you like.",
    steps: [
      "Your data is backed up on our servers every night.",
      "In the ERP, Backup & Restore (Admin only) makes a Manual Backup at any time, lists past backups and can download them.",
      "Cancelled bills go to the Recycle Bin first, so a mistake can be checked before anything is deleted for good.",
    ],
  },
  {
    key: "subscription",
    icon: CreditCard,
    title: "Plan, payment & renewal",
    summary: "Your plan, days left, payments and renewal.",
    steps: [
      "Log in on www.shradhaerp.com. The Dashboard shows your plan and days remaining.",
      "Manage Subscription: renew or change your plan and pay online (UPI, card, net banking).",
      "Payment History lists your past payments.",
    ],
  },
];

const match = (g: Guide, q: string) =>
  !q || [g.title, g.summary, ...g.steps, g.tip ?? ""].join(" ").toLowerCase().includes(q);

// A YouTube watch / share link → its embed URL (null for anything else).
function youtubeEmbed(url: string): string | null {
  const m = url.match(/(?:youtu\.be\/|v=|embed\/|shorts\/)([\w-]{11})/);
  return m ? `https://www.youtube-nocookie.com/embed/${m[1]}` : null;
}

function StillStuck() {
  return (
    <section className="mt-12 rounded-2xl border border-slate-200 bg-slate-50 p-6 sm:p-8 flex flex-col sm:flex-row sm:items-center gap-5 justify-between">
      <div>
        <h2 className="text-lg font-semibold text-[#0b1b3f]">Still stuck?</h2>
        <p className="mt-1 text-sm text-slate-600">Message us on WhatsApp and we will help you set it up.</p>
      </div>
      <div className="flex flex-col sm:flex-row gap-3 shrink-0">
        <a href={`https://wa.me/${LEGAL.phoneDigits}`} target="_blank" rel="noopener noreferrer" className="btn-primary whitespace-nowrap">
          <MessageCircle className="h-4 w-4" /> Chat on WhatsApp
        </a>
        <Link href="/contact" className="btn-secondary whitespace-nowrap">Contact Us</Link>
      </div>
    </section>
  );
}

function GuideView({ guide, onBack }: { guide: Guide; onBack: () => void }) {
  const idx = GUIDES.findIndex((g) => g.key === guide.key);
  const next = GUIDES[idx + 1];
  const embed = guide.video ? youtubeEmbed(guide.video) : null;
  return (
    <div className="max-w-3xl mx-auto px-4 sm:px-6 py-8 sm:py-12">
      <button type="button" onClick={onBack} className="inline-flex items-center gap-1.5 text-sm font-medium text-blue-700 hover:text-blue-900" data-testid="help-back">
        <ArrowLeft className="h-4 w-4" /> All guides
      </button>
      <div className="mt-5 flex items-start gap-4">
        <span className="flex h-12 w-12 shrink-0 items-center justify-center rounded-xl bg-blue-50 text-blue-600 ring-1 ring-blue-100">
          <guide.icon className="h-6 w-6" />
        </span>
        <div className="min-w-0">
          <h1 className="text-2xl sm:text-3xl font-extrabold tracking-tight text-[#0b1b3f]">{guide.title}</h1>
          <p className="mt-1 text-slate-600">{guide.summary}</p>
        </div>
      </div>

      {embed && (
        <div className="mt-8 aspect-video overflow-hidden rounded-xl border border-slate-200 bg-black">
          <iframe
            src={embed}
            title={guide.title}
            className="h-full w-full"
            allow="accelerometer; encrypted-media; gyroscope; picture-in-picture"
            allowFullScreen
            loading="lazy"
          />
        </div>
      )}

      <ol className="mt-8 space-y-4" data-testid="help-steps">
        {guide.steps.map((s, i) => (
          <li key={i} className="flex gap-4">
            <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-[#0b1b3f] text-xs font-bold text-white">{i + 1}</span>
            <p className="pt-0.5 text-[15px] leading-relaxed text-slate-800">{s}</p>
          </li>
        ))}
      </ol>

      {guide.tip && (
        <div className="mt-8 flex gap-3 rounded-xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-900">
          <Lightbulb className="h-5 w-5 shrink-0 text-amber-500" />
          <p>{guide.tip}</p>
        </div>
      )}

      {next && (
        <Link href={`/help?g=${next.key}`} className="mt-10 flex items-center justify-between gap-3 rounded-xl border border-slate-200 p-4 hover:border-blue-400 transition-colors" data-testid="help-next">
          <div className="min-w-0">
            <div className="text-xs font-medium uppercase tracking-wide text-slate-500">Next guide</div>
            <div className="font-semibold text-[#0b1b3f] truncate">{next.title}</div>
          </div>
          <ArrowRight className="h-5 w-5 shrink-0 text-blue-600" />
        </Link>
      )}

      <StillStuck />
    </div>
  );
}

export default function Help() {
  const search = useSearch();
  const [, navigate] = useLocation();
  const key = new URLSearchParams(search).get("g");
  const guide = GUIDES.find((g) => g.key === key);
  const [q, setQ] = useState("");
  const query = q.trim().toLowerCase();
  const shown = useMemo(() => GUIDES.filter((g) => match(g, query)), [query]);

  usePageMeta(
    guide ? `${guide.title} — Help` : "Help & Tutorials",
    guide ? guide.summary : "Step-by-step guides for SHRADHA ERP: getting started, billing, GST, stock, purchases, payments, staff logins, reports and more.",
  );

  // Opening a guide (or going back) starts at the top of the page.
  useEffect(() => { window.scrollTo(0, 0); }, [key]);

  return (
    <div className="min-h-screen bg-white text-slate-900">
      <SiteHeader />
      <main>
        {guide ? (
          <GuideView guide={guide} onBack={() => navigate("/help")} />
        ) : (
          <>
            <section className="bg-gradient-to-b from-[#f4f7ff] to-white border-b border-slate-100">
              <div className="max-w-3xl mx-auto px-4 sm:px-6 py-12 sm:py-16 text-center">
                <span className="eyebrow">Help Center</span>
                <h1 className="mt-5 text-3xl sm:text-5xl font-extrabold tracking-tight text-[#0b1b3f]">Help &amp; Tutorials</h1>
                <p className="mt-4 text-slate-600">Short step-by-step guides. Start with Getting started, then follow the Next guide link.</p>
                <div className="relative mt-8 max-w-xl mx-auto">
                  <Search className="pointer-events-none absolute left-4 top-1/2 h-5 w-5 -translate-y-1/2 text-slate-400" />
                  <input
                    type="search"
                    value={q}
                    onChange={(e) => setQ(e.target.value)}
                    placeholder="Search: GST, barcode, staff login, backup…"
                    className="h-12 w-full rounded-xl border border-slate-300 bg-white pl-12 pr-4 text-[15px] shadow-sm outline-none focus:border-blue-500 focus:ring-2 focus:ring-blue-100"
                    data-testid="help-search"
                  />
                </div>
              </div>
            </section>

            <section className="max-w-6xl mx-auto px-4 sm:px-6 py-10 sm:py-14">
              {shown.length === 0 ? (
                <p className="py-10 text-center text-slate-500">No guide matches “{q.trim()}”. Try another word, or ask us on WhatsApp below.</p>
              ) : (
                <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
                  {shown.map((g) => (
                    <Link
                      key={g.key}
                      href={`/help?g=${g.key}`}
                      className="group flex items-start gap-4 rounded-2xl border border-slate-200 p-5 transition-colors hover:border-blue-400 hover:bg-blue-50/30"
                      data-testid={`help-card-${g.key}`}
                    >
                      <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-blue-50 text-blue-600 ring-1 ring-blue-100">
                        <g.icon className="h-5 w-5" />
                      </span>
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-2">
                          <h2 className="font-semibold text-[#0b1b3f]">{g.title}</h2>
                          {g.video && <PlayCircle className="h-4 w-4 text-orange-500" aria-label="Has a video" />}
                        </div>
                        <p className="mt-1 text-sm leading-relaxed text-slate-600">{g.summary}</p>
                      </div>
                      <ArrowRight className="mt-1 h-4 w-4 shrink-0 text-slate-300 transition-colors group-hover:text-blue-600" />
                    </Link>
                  ))}
                </div>
              )}
              <StillStuck />
            </section>
          </>
        )}
      </main>
      <SiteFooter />
    </div>
  );
}
