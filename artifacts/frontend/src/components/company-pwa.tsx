// Each company's own app on the phone: once signed in, "Install app" /
// "Add to Home screen" uses the company's name and logo instead of the
// built-in default. The manifest is built in the browser (data: URL — Chrome
// and Edge accept it for installing) with icons drawn from the company logo
// on a canvas, or the company's initials when there is no logo. iPhone's
// "Add to Home Screen" reads the apple-touch-icon / title tags, set here too.
import React from "react";
import { useQuery } from "@tanstack/react-query";
import { Download } from "lucide-react";
import { useAuth } from "@/contexts/use-auth";

interface CompanyProfile { id: number; name: string; logo: string | null }

// Same cache key as useCompanyLogo / the Company settings card, so a logo
// change there refreshes the app icon too.
export function useCompanyProfile() {
  const { user } = useAuth();
  return useQuery<CompanyProfile>({
    queryKey: ["/api/company-profile"],
    queryFn: async () => {
      const res = await fetch("/api/company-profile", { credentials: "include" });
      if (!res.ok) throw new Error("Failed to load company profile");
      return res.json();
    },
    staleTime: 60_000,
    enabled: !!user && user.role !== "super_admin",
  });
}

const THEME = "#0f172a";

function loadImage(src: string): Promise<HTMLImageElement | null> {
  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => resolve(null);
    img.src = src;
  });
}

function initials(name: string): string {
  const words = name.replace(/[^\p{L}\p{N} ]/gu, " ").split(/\s+/).filter(Boolean);
  const s = words.length >= 2 ? words[0][0] + words[1][0] : (words[0] ?? "E").slice(0, 2);
  return s.toUpperCase();
}

// Square PNG icon. `pad` = share of the side kept empty around the logo
// (maskable icons get cropped to a circle, so they need more room).
function drawIcon(size: number, name: string, logo: HTMLImageElement | null, pad: number): string {
  const c = document.createElement("canvas");
  c.width = c.height = size;
  const x = c.getContext("2d")!;
  if (logo) {
    x.fillStyle = "#ffffff";
    x.fillRect(0, 0, size, size);
    const box = size * (1 - 2 * pad);
    const k = Math.min(box / logo.naturalWidth, box / logo.naturalHeight);
    const w = logo.naturalWidth * k;
    const h = logo.naturalHeight * k;
    x.imageSmoothingQuality = "high";
    x.drawImage(logo, (size - w) / 2, (size - h) / 2, w, h);
  } else {
    x.fillStyle = THEME;
    x.fillRect(0, 0, size, size);
    x.fillStyle = "#ffffff";
    x.font = `700 ${Math.round(size * 0.38)}px Inter, system-ui, sans-serif`;
    x.textAlign = "center";
    x.textBaseline = "middle";
    x.fillText(initials(name), size / 2, size / 2 + size * 0.02);
  }
  return c.toDataURL("image/png");
}

function setHeadLink(rel: string, href: string) {
  let el = document.querySelector<HTMLLinkElement>(`link[rel="${rel}"]`);
  if (!el) {
    el = document.createElement("link");
    el.rel = rel;
    document.head.appendChild(el);
  }
  el.removeAttribute("sizes");
  el.href = href;
}
function setMeta(name: string, content: string) {
  const el = document.querySelector<HTMLMetaElement>(`meta[name="${name}"]`);
  if (el) el.content = content;
}

// Mounted once inside the signed-in app.
export function CompanyAppIdentity() {
  const { data } = useCompanyProfile();
  React.useEffect(() => {
    if (!data?.name) return;
    let cancelled = false;
    (async () => {
      const logo = data.logo ? await loadImage(data.logo) : null;
      if (cancelled) return;
      const name = data.name.trim();
      const short = name.length <= 12 ? name : name.split(/\s+/).reduce((acc, w) => ((acc + " " + w).trim().length <= 12 ? (acc + " " + w).trim() : acc), "") || name.slice(0, 12);
      const origin = window.location.origin;
      const manifest = {
        id: `/?company=${data.id}`,
        name,
        short_name: short,
        description: `${name} — billing, stock and accounts`,
        start_url: origin + "/",
        scope: origin + "/",
        display: "standalone",
        orientation: "portrait",
        background_color: "#ffffff",
        theme_color: THEME,
        lang: "en",
        categories: ["business", "productivity"],
        icons: [
          { src: drawIcon(192, name, logo, 0.06), sizes: "192x192", type: "image/png", purpose: "any" },
          { src: drawIcon(512, name, logo, 0.06), sizes: "512x512", type: "image/png", purpose: "any" },
          { src: drawIcon(512, name, logo, 0.16), sizes: "512x512", type: "image/png", purpose: "maskable" },
        ],
      };
      setHeadLink("manifest", "data:application/manifest+json," + encodeURIComponent(JSON.stringify(manifest)));
      setHeadLink("apple-touch-icon", drawIcon(180, name, logo, 0.06));
      setMeta("apple-mobile-web-app-title", short);
      setMeta("application-name", name);
      document.title = name;
    })();
    return () => { cancelled = true; };
  }, [data?.id, data?.name, data?.logo]);
  return null;
}

// "Install app" — shown only where the browser offers installing (Chrome /
// Edge on Android and desktop) and the app isn't already installed.
type InstallPrompt = Event & { prompt: () => Promise<void>; userChoice: Promise<{ outcome: string }> };
let deferred: InstallPrompt | null = null;
const listeners = new Set<() => void>();
if (typeof window !== "undefined") {
  window.addEventListener("beforeinstallprompt", (e) => {
    e.preventDefault();
    deferred = e as InstallPrompt;
    listeners.forEach((f) => f());
  });
  window.addEventListener("appinstalled", () => {
    deferred = null;
    listeners.forEach((f) => f());
  });
}

export function InstallAppButton() {
  const [, force] = React.useReducer((n: number) => n + 1, 0);
  React.useEffect(() => {
    listeners.add(force);
    return () => { listeners.delete(force); };
  }, []);
  const standalone = typeof window !== "undefined" && window.matchMedia?.("(display-mode: standalone)").matches;
  if (!deferred || standalone) return null;
  return (
    <button
      type="button"
      onClick={async () => {
        const p = deferred;
        if (!p) return;
        await p.prompt();
        await p.userChoice.catch(() => null);
        deferred = null;
        force();
      }}
      className="inline-flex items-center gap-1.5 rounded-full bg-primary/10 px-3 py-1 text-xs font-semibold text-primary hover:bg-primary/20 transition-colors"
      data-testid="button-install-app"
      title="Install this app on your phone / computer"
    >
      <Download className="w-3.5 h-3.5" />
      <span>Install app</span>
    </button>
  );
}

// Header / sidebar title: the company's name (falls back to the old label
// while loading or for the platform owner).
export function useAppTitle(): string {
  const { data } = useCompanyProfile();
  return data?.name?.trim() || "SHRADHA ERP";
}
