import { useEffect, useMemo, useState } from "react";
import { Link, useLocation, useSearch } from "wouter";
import { ArrowLeft, ArrowRight, MonitorPlay, PlayCircle, Share2 } from "lucide-react";
import { SiteHeader } from "@/components/site/site-header";
import { SiteFooter } from "@/components/site/site-footer";
import { useSiteVideos, VideoCard, videoEmbed, type SiteVideo } from "@/components/site/videos";
import { usePageMeta } from "@/lib/seo";
import { track } from "@/lib/analytics";
import { cn } from "@/lib/utils";

// /videos — every published video, filterable by category. A card opens
// /videos?v=<youtube id>: the player on top (that link is the one to share on
// WhatsApp), then more videos. Trial / demo buttons stay at the bottom of the
// screen on phones.
const DEMO_URL = "https://app.shradhaerp.com/demo";

function TryButtons({ className }: { className?: string }) {
  return (
    <div className={cn("flex gap-3", className)}>
      <Link href="/register" className="btn-primary flex-1 sm:flex-none py-3" onClick={() => track("videos_trial_click")}>
        Start Free Trial
      </Link>
      <a href={DEMO_URL} className="btn-secondary flex-1 sm:flex-none py-3" onClick={() => track("videos_demo_click")}>
        <MonitorPlay className="h-4 w-4" /> Live Demo
      </a>
    </div>
  );
}

function Player({ v, onBack }: { v: SiteVideo; onBack: () => void }) {
  const share = () => {
    const link = `${window.location.origin}/videos?v=${v.youtubeId}`;
    track("video_share");
    window.open(`https://wa.me/?text=${encodeURIComponent(`${v.title}\n${link}`)}`, "_blank", "noopener");
  };
  return (
    <section className="max-w-4xl mx-auto px-4 sm:px-6 pt-6 sm:pt-10">
      <button type="button" onClick={onBack} className="inline-flex items-center gap-1.5 text-sm font-medium text-blue-700 hover:text-blue-900" data-testid="videos-back">
        <ArrowLeft className="h-4 w-4" /> All videos
      </button>
      <div className={cn("mt-4 overflow-hidden rounded-xl bg-black shadow-lg", v.isShort ? "mx-auto aspect-[9/16] max-h-[78vh] max-w-full" : "aspect-video")}>
        <iframe
          key={v.youtubeId}
          src={videoEmbed(v.youtubeId)}
          title={v.title}
          className="h-full w-full"
          allow="accelerometer; autoplay; encrypted-media; gyroscope; picture-in-picture; fullscreen"
          allowFullScreen
          data-testid="video-player"
        />
      </div>
      <div className="mt-5 flex flex-col sm:flex-row sm:items-start gap-4 justify-between">
        <div className="min-w-0">
          <p className="text-xs font-semibold uppercase tracking-wide text-blue-700">{v.category}</p>
          <h1 className="mt-1 text-xl sm:text-2xl font-bold tracking-tight text-[#0b1b3f]">{v.title}</h1>
          {v.description && <p className="mt-2 text-slate-600 whitespace-pre-line">{v.description}</p>}
        </div>
        <button type="button" onClick={share} className="btn-secondary shrink-0 self-start" data-testid="video-share">
          <Share2 className="h-4 w-4" /> Share
        </button>
      </div>
      <div className="mt-6 hidden sm:flex items-center justify-between gap-4 rounded-2xl border border-blue-100 bg-blue-50/60 p-5">
        <p className="font-semibold text-[#0b1b3f]">Like what you see? Try it on your own business — free.</p>
        <TryButtons />
      </div>
    </section>
  );
}

export default function Videos() {
  const search = useSearch();
  const [, navigate] = useLocation();
  const vid = new URLSearchParams(search).get("v");
  const { data, isLoading, isError } = useSiteVideos();
  const videos = data?.videos ?? [];
  const current = vid ? videos.find((v) => v.youtubeId === vid) : undefined;
  const [cat, setCat] = useState("All");

  // Only categories that have a video, in the console's order.
  const cats = useMemo(() => {
    const used = new Set(videos.map((v) => v.category));
    return ["All", ...(data?.categories ?? []).filter((c) => used.has(c))];
  }, [videos, data?.categories]);
  const shown = videos.filter((v) => v !== current && (cat === "All" || v.category === cat));

  usePageMeta(
    current ? `${current.title} — Video` : "Videos",
    current?.description || "Short videos showing SHRADHA ERP at work: GST billing, stock, purchases, payments, manufacturing and reports.",
  );

  useEffect(() => {
    window.scrollTo(0, 0);
    if (current) track("video_open");
  }, [vid, current]);

  return (
    <div className="min-h-screen bg-white text-slate-900 overflow-x-hidden pb-20 sm:pb-0">
      <SiteHeader />
      <main>
        {current ? (
          <Player v={current} onBack={() => navigate("/videos")} />
        ) : (
          <section className="bg-gradient-to-b from-[#f4f7ff] to-white border-b border-slate-100">
            <div className="max-w-3xl mx-auto px-4 sm:px-6 py-10 sm:py-14 text-center">
              <span className="eyebrow"><PlayCircle className="h-3.5 w-3.5" /> Videos</span>
              <h1 className="mt-5 text-3xl sm:text-5xl font-extrabold tracking-tight text-[#0b1b3f]">See SHRADHA ERP in Action</h1>
              <p className="mt-4 text-slate-600">Short videos — watch how billing, GST, stock and reports work, then try it free.</p>
            </div>
          </section>
        )}

        <section className="max-w-6xl mx-auto px-4 sm:px-6 py-8 sm:py-12">
          {current && shown.length > 0 && <h2 className="mb-4 text-lg font-semibold text-[#0b1b3f]">More videos</h2>}
          {cats.length > 2 && (
            <div className="-mx-4 px-4 mb-6 flex gap-2 overflow-x-auto pb-1 [scrollbar-width:none]" role="tablist" aria-label="Video categories">
              {cats.map((c) => (
                <button
                  key={c}
                  type="button"
                  role="tab"
                  aria-selected={cat === c}
                  onClick={() => setCat(c)}
                  className={cn(
                    "shrink-0 rounded-full border px-4 py-1.5 text-sm font-medium transition-colors",
                    cat === c ? "border-blue-600 bg-blue-600 text-white" : "border-slate-300 bg-white text-slate-700 hover:border-slate-400",
                  )}
                  data-testid={`videos-cat-${c}`}
                >
                  {c}
                </button>
              ))}
            </div>
          )}

          {isLoading ? (
            <div className="grid gap-6 sm:grid-cols-2 lg:grid-cols-3">
              {[0, 1, 2].map((i) => <div key={i} className="aspect-video animate-pulse rounded-2xl bg-slate-100" />)}
            </div>
          ) : videos.length === 0 || isError ? (
            <div className="py-12 text-center">
              <p className="text-slate-600">{isError ? "Videos could not load right now." : "Videos are coming soon."} Meanwhile, open the live demo or read the step-by-step guides.</p>
              <div className="mt-6 flex flex-col sm:flex-row gap-3 justify-center">
                <a href={DEMO_URL} className="btn-primary btn-lg"><MonitorPlay className="h-4 w-4" /> Live Demo</a>
                <Link href="/help" className="btn-secondary btn-lg">Help &amp; Tutorials <ArrowRight className="h-4 w-4" /></Link>
              </div>
            </div>
          ) : (
            <>
              {vid && !current && <p className="mb-6 rounded-lg bg-amber-50 p-3 text-sm text-amber-900">That video is no longer available — here are the others.</p>}
              <div className="grid gap-6 sm:grid-cols-2 lg:grid-cols-3" data-testid="videos-grid">
                {shown.map((v) => <VideoCard key={v.id} v={v} />)}
              </div>
            </>
          )}
        </section>
      </main>

      {/* Phones: trial / demo always at hand; room on the right for the WhatsApp button. */}
      <div className="sm:hidden fixed inset-x-0 bottom-0 z-20 border-t border-slate-200 bg-white/95 backdrop-blur pl-4 pr-[5.5rem] pt-2 pb-[max(0.5rem,env(safe-area-inset-bottom))] print:hidden">
        <TryButtons />
      </div>

      <SiteFooter />
    </div>
  );
}
