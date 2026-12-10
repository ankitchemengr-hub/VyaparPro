import { useQuery } from "@tanstack/react-query";
import { Link } from "wouter";
import { ArrowRight, Play } from "lucide-react";
import { cn } from "@/lib/utils";

// Website videos: added by the platform owner in the ERP's Platform Console →
// Website Videos (api-server routes/site-videos.ts) and read here from the
// public /api/portal/videos. The videos themselves stay on YouTube.
export type SiteVideo = {
  id: number;
  youtubeId: string;
  url: string;
  title: string;
  description: string;
  category: string;
  isShort: boolean;
  isPinned: boolean;
  createdAt: string;
};

export function useSiteVideos() {
  return useQuery({
    queryKey: ["/api/portal/videos"],
    queryFn: async (): Promise<{ videos: SiteVideo[]; categories: string[] }> => {
      const res = await fetch("/api/portal/videos");
      if (!res.ok) throw new Error(`Videos failed (${res.status})`);
      return res.json();
    },
    staleTime: 60_000,
  });
}

export const videoThumb = (id: string) => `https://i.ytimg.com/vi/${id}/hqdefault.jpg`;
export const videoEmbed = (id: string) =>
  `https://www.youtube-nocookie.com/embed/${id}?autoplay=1&rel=0&modestbranding=1&playsinline=1`;

const DAY = 24 * 60 * 60 * 1000;
export const isNew = (v: SiteVideo) => Date.now() - new Date(v.createdAt).getTime() < 3 * DAY;

export function VideoCard({ v, className }: { v: SiteVideo; className?: string }) {
  return (
    <Link
      href={`/videos?v=${v.youtubeId}`}
      className={cn("group block rounded-2xl border border-slate-200 bg-white overflow-hidden transition-colors hover:border-blue-400", className)}
      data-testid={`video-card-${v.youtubeId}`}
    >
      <div className="relative aspect-video bg-slate-900">
        <img src={videoThumb(v.youtubeId)} alt="" loading="lazy" className="h-full w-full object-cover opacity-95 group-hover:opacity-100" />
        <span className="absolute inset-0 flex items-center justify-center">
          <span className="flex h-14 w-14 items-center justify-center rounded-full bg-red-600/95 text-white shadow-lg transition-transform group-hover:scale-110">
            <Play className="h-6 w-6 translate-x-0.5" fill="currentColor" />
          </span>
        </span>
        {isNew(v) && <span className="absolute left-3 top-3 rounded-full bg-orange-500 px-2.5 py-0.5 text-xs font-bold text-white">NEW</span>}
      </div>
      <div className="p-4">
        <h3 className="font-semibold leading-snug text-[#0b1b3f] line-clamp-2">{v.title}</h3>
        <p className="mt-1 text-xs font-medium text-slate-500">{v.category}</p>
      </div>
    </Link>
  );
}

// Home page: the newest few videos; nothing at all until the first is added.
export function LatestVideos() {
  const { data } = useSiteVideos();
  const videos = (data?.videos ?? []).slice(0, 3);
  if (videos.length === 0) return null;
  return (
    <section id="videos" className="py-20 sm:py-28">
      <div className="max-w-7xl mx-auto px-4 sm:px-6">
        <div className="max-w-2xl mx-auto text-center reveal">
          <span className="eyebrow">Videos</span>
          <h2 className="section-title mt-4">Watch How It Works</h2>
          <p className="section-lead">Short videos on billing, GST, stock and more — see it before you sign up.</p>
        </div>
        <div className="mt-12 grid gap-6 sm:grid-cols-2 lg:grid-cols-3">
          {videos.map((v) => <VideoCard key={v.id} v={v} className="reveal" />)}
        </div>
        <div className="mt-10 text-center">
          <Link href="/videos" className="btn-secondary btn-lg">
            All videos <ArrowRight className="h-4 w-4" />
          </Link>
        </div>
      </div>
    </section>
  );
}
