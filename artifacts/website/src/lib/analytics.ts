// Visitor analytics for the public website: Microsoft Clarity (visits,
// recordings, heatmaps) and/or Google Analytics 4. Both are free; each loads
// only when its ID is set, so with no ID nothing is sent anywhere.
//
// IDs are public (they are visible in every page's source), so they live
// here. A Vercel env var (VITE_CLARITY_ID / VITE_GA_ID) overrides them.
//   Clarity: clarity.microsoft.com → New project → Settings → Overview → Project ID
//   GA4:     analytics.google.com → Admin → Data streams → Measurement ID (G-…)
const CLARITY_ID: string = import.meta.env.VITE_CLARITY_ID ?? "zp5fqoadr3";
const GA_ID: string = import.meta.env.VITE_GA_ID ?? "";

declare global {
  interface Window {
    clarity?: (...args: unknown[]) => void;
    dataLayer?: unknown[];
    gtag?: (...args: unknown[]) => void;
  }
}

function addScript(src: string) {
  const s = document.createElement("script");
  s.async = true;
  s.src = src;
  document.head.appendChild(s);
}

// Not on localhost / previews — only real visits on the live site count.
const isLive = () => /(^|\.)shradhaerp\.com$/.test(window.location.hostname);

export function initAnalytics() {
  if (typeof window === "undefined" || !isLive()) return;

  if (/^[a-z0-9]{6,20}$/i.test(CLARITY_ID) && !window.clarity) {
    const q: unknown[][] = [];
    const clarity = (...args: unknown[]) => { q.push(args); };
    (clarity as any).q = q;
    window.clarity = clarity;
    addScript(`https://www.clarity.ms/tag/${CLARITY_ID}`);
  }

  if (/^G-[A-Z0-9]{4,15}$/.test(GA_ID) && !window.gtag) {
    window.dataLayer = window.dataLayer || [];
    window.gtag = function gtag() {
      // gtag.js reads the `arguments` object itself, not an array.
      // eslint-disable-next-line prefer-rest-params
      window.dataLayer!.push(arguments);
    };
    window.gtag("js", new Date());
    // GA4's enhanced measurement counts SPA route changes (history) itself.
    window.gtag("config", GA_ID);
    addScript(`https://www.googletagmanager.com/gtag/js?id=${GA_ID}`);
  }
}

// A step in the signup funnel, e.g. "signup_submitted", "signup_verified",
// "demo_opened". Shows in Clarity (Filters → Custom events) and GA4 (Events).
export function track(event: string) {
  try {
    window.clarity?.("event", event);
    window.gtag?.("event", event);
  } catch {
    // Analytics must never break the page.
  }
}
