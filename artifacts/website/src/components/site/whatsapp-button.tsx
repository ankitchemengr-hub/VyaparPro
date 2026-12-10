import { useLocation } from "wouter";
import { LEGAL } from "@/lib/legal";
import { track } from "@/lib/analytics";

// Floating "Chat on WhatsApp" button, bottom-right on every website page.
// Opens WhatsApp (app on phones, WhatsApp Web on laptops) with a ready
// message that says which page the visitor was on.
const PAGE_NAMES: Record<string, string> = {
  "/": "home page",
  "/pricing": "pricing page",
  "/register": "sign-up page",
  "/help": "help page",
  "/videos": "videos page",
  "/contact": "contact page",
  "/about": "about page",
};

export function WhatsAppButton() {
  const [location] = useLocation();
  const page = PAGE_NAMES[location];
  const text = `Hi, I'd like to know more about SHRADHA ERP${page ? ` (from your ${page})` : ""}.`;
  const href = `https://wa.me/${LEGAL.phoneDigits}?text=${encodeURIComponent(text)}`;

  return (
    <a
      href={href}
      target="_blank"
      rel="noopener noreferrer"
      onClick={() => track("whatsapp_click")}
      aria-label="Chat on WhatsApp"
      title="Chat on WhatsApp"
      className="fixed z-30 right-4 bottom-[max(1rem,env(safe-area-inset-bottom))] sm:right-6 sm:bottom-6 inline-flex items-center gap-2 rounded-full bg-[#25D366] text-white shadow-[0_6px_20px_rgba(37,211,102,0.45)] hover:bg-[#1ebe5b] hover:shadow-[0_8px_26px_rgba(37,211,102,0.55)] transition-[background-color,box-shadow,transform] hover:-translate-y-0.5 h-14 w-14 justify-center sm:w-auto sm:px-5 print:hidden"
      data-testid="whatsapp-float"
    >
      <svg viewBox="0 0 32 32" className="h-7 w-7 shrink-0" fill="currentColor" aria-hidden="true">
        <path d="M16.04 3C9.08 3 3.42 8.63 3.42 15.56c0 2.22.59 4.38 1.7 6.29L3.3 28.5l6.83-1.78a12.6 12.6 0 0 0 5.9 1.5h.01c6.96 0 12.62-5.63 12.62-12.56 0-3.36-1.31-6.51-3.7-8.89A12.6 12.6 0 0 0 16.04 3Zm0 22.98h-.01c-1.88 0-3.73-.5-5.34-1.46l-.38-.23-4.05 1.06 1.08-3.94-.25-.4a10.33 10.33 0 0 1-1.6-5.45c0-5.76 4.7-10.44 10.56-10.44 2.82 0 5.47 1.1 7.46 3.08a10.33 10.33 0 0 1 3.09 7.37c0 5.76-4.71 10.41-10.56 10.41Zm5.79-7.8c-.32-.16-1.88-.92-2.17-1.03-.29-.1-.5-.16-.71.16-.21.31-.82 1.03-1 1.24-.18.21-.37.24-.69.08-.32-.16-1.34-.49-2.55-1.57-.94-.84-1.58-1.87-1.77-2.19-.18-.31-.02-.48.14-.64.14-.14.32-.37.48-.55.16-.18.21-.31.32-.52.1-.21.05-.39-.03-.55-.08-.16-.71-1.71-.98-2.34-.26-.61-.52-.53-.71-.54h-.61c-.21 0-.55.08-.84.39-.29.31-1.1 1.07-1.1 2.62 0 1.54 1.13 3.04 1.28 3.25.16.21 2.22 3.37 5.38 4.73.75.32 1.34.52 1.8.66.75.24 1.44.2 1.98.12.6-.09 1.88-.77 2.14-1.51.27-.74.27-1.38.19-1.51-.08-.13-.29-.21-.61-.37Z" />
      </svg>
      <span className="hidden sm:inline font-semibold text-[15px] whitespace-nowrap">Chat on WhatsApp</span>
    </a>
  );
}
