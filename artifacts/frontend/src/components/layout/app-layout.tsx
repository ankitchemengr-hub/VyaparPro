import React, { useState, useEffect } from "react";
import { Sidebar } from "./sidebar";
import { CustomerShell } from "./customer-shell";
import { useAuth } from "@/contexts/use-auth";
import { Redirect, useLocation } from "wouter";
import { Menu, X, Search, Keyboard } from "lucide-react";
import { NewActivityWatcher } from "../new-activity-watcher";
import { MaintenanceBanner } from "../maintenance-banner";
import { DemoBanner } from "../demo-banner";
import { CompanyAppIdentity, InstallAppButton, useAppTitle } from "../company-pwa";
import { CommandPalette } from "../command-palette";
import { ShortcutsHelpDialog } from "../shortcuts-help-dialog";
import { InfoTip } from "../info-tip";
import { pageInfoFor } from "@/lib/page-info";
import { useGlobalShortcuts } from "@/lib/keyboard/use-global-shortcuts";
import { usePlan, planFeatureForPath } from "@/lib/plan";

interface AppLayoutProps {
  children: React.ReactNode;
}

function getInitialOpen() {
  if (typeof window === "undefined") return true;
  return window.innerWidth >= 1024;
}

export function AppLayout({ children }: AppLayoutProps) {
  const { isAuthenticated, isLoading, user } = useAuth();
  const [sidebarOpen, setSidebarOpen] = useState<boolean>(getInitialOpen);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [helpOpen, setHelpOpen] = useState(false);
  const [location] = useLocation();
  // A page outside the company's package shows a short note instead (the menu
  // never links there; this covers a typed or old link).
  const { plan, has: planHas } = usePlan();
  const appTitle = useAppTitle();
  const planFeature = planFeatureForPath(location);
  const planBlocked = !!plan && !!planFeature && !planHas(planFeature);

  useGlobalShortcuts({
    onTogglePalette: () => setPaletteOpen((v) => !v),
    onOpenHelp: () => setHelpOpen(true),
  });

  // Close drawer on route change (mobile UX)
  useEffect(() => {
    if (typeof window !== "undefined" && window.innerWidth < 1024) {
      setSidebarOpen(false);
    }
  }, [location]);

  // Esc closes the mobile drawer (desktop keeps it pinned open).
  useEffect(() => {
    if (!sidebarOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && window.innerWidth < 1024) setSidebarOpen(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [sidebarOpen]);

  if (isLoading) {
    return <div className="h-screen w-full flex items-center justify-center bg-background">Loading...</div>;
  }

  if (!isAuthenticated) {
    return <Redirect to="/login" />;
  }

  // Mechanic / retailer portal login gets its own simple app frame instead of
  // the staff ERP chrome. Staff-only landing pages bounce to their Home.
  if (user?.role === "customer") {
    if (location === "/" || location === "/menu") return <Redirect to="/home" />;
    return <CustomerShell>{children}</CustomerShell>;
  }

  return (
    <div className="flex min-h-screen w-full bg-background text-foreground selection:bg-primary/30 relative">
      <NewActivityWatcher />
      <CompanyAppIdentity />

      {/* Sidebar: drawer on mobile, static on desktop when open */}
      <Sidebar isOpen={sidebarOpen} onClose={() => setSidebarOpen(false)} />

      {/* Mobile backdrop */}
      {sidebarOpen && (
        <div
          className="fixed inset-0 z-30 bg-black/40 lg:hidden"
          onClick={() => setSidebarOpen(false)}
          aria-hidden="true"
        />
      )}

      <div className="flex-1 flex flex-col min-w-0">
        {/* Top bar with sidebar toggle */}
        <header className="sticky top-0 z-20 h-12 flex items-center gap-2 px-3 border-b bg-background/95 backdrop-blur supports-[backdrop-filter]:bg-background/80 print:hidden">
          <button
            type="button"
            onClick={() => setSidebarOpen((v) => !v)}
            aria-label={sidebarOpen ? "Hide menu" : "Show menu"}
            className="inline-flex h-9 w-9 items-center justify-center rounded-md text-foreground hover:bg-muted transition-colors"
            data-testid="button-toggle-sidebar"
          >
            {sidebarOpen ? <X className="w-5 h-5" /> : <Menu className="w-5 h-5" />}
          </button>
          <div className="font-semibold tracking-tight text-sm sm:text-base truncate min-w-0" title={appTitle}>{appTitle}</div>
          <div className="ml-auto flex items-center gap-2 sm:gap-3 shrink-0">
            <InstallAppButton />
            <button
              type="button"
              onClick={() => setPaletteOpen(true)}
              className="inline-flex items-center gap-1.5 rounded-md border px-2 py-1 text-xs text-muted-foreground hover:bg-muted transition-colors"
              data-testid="button-command-palette"
              aria-label="Open command palette"
            >
              <Search className="w-3.5 h-3.5" />
              <span className="hidden sm:inline">Search</span>
              <kbd className="hidden sm:inline rounded border bg-background px-1 font-mono text-[10px] leading-none">Ctrl K</kbd>
            </button>
            <button
              type="button"
              onClick={() => setHelpOpen(true)}
              className="hidden sm:inline-flex h-8 w-8 items-center justify-center rounded-md text-muted-foreground hover:bg-muted transition-colors"
              data-testid="button-shortcuts-help"
              aria-label="Keyboard shortcuts"
              title="Keyboard shortcuts (?)"
            >
              <Keyboard className="w-4 h-4" />
            </button>
            {/* ⓘ What this page does — follows the page you're on (lib/page-info.ts). */}
            {pageInfoFor(location) && (
              <InfoTip
                title={pageInfoFor(location)!.title}
                text={pageInfoFor(location)!.text}
                className="static h-8 w-8 rounded-md text-muted-foreground hover:bg-muted"
                iconClassName="h-4 w-4"
                side="bottom"
              />
            )}
            <div className="text-xs text-muted-foreground hidden sm:block">
              {user?.name} · <span className="capitalize">{user?.role}</span>
            </div>
          </div>
        </header>
        <MaintenanceBanner />
        <DemoBanner />

        <main id="main-content" tabIndex={-1} className="flex-1 p-6 overflow-x-clip outline-none">
          {planBlocked ? (
            <div className="max-w-md mx-auto mt-16 text-center space-y-2" data-testid="plan-not-included">
              <h1 className="text-xl font-semibold">Not in your plan</h1>
              <p className="text-sm text-muted-foreground">
                This page is not part of your {plan?.planName ?? "current"} plan. Your admin can upgrade the plan from the website (My Account → Manage Subscription).
              </p>
            </div>
          ) : children}
        </main>
      </div>

      <CommandPalette open={paletteOpen} onOpenChange={setPaletteOpen} />
      <ShortcutsHelpDialog open={helpOpen} onOpenChange={setHelpOpen} />
    </div>
  );
}
