// Strip across the top of the app while signed in to the live demo:
// nothing is saved here, and the way out is a free trial.
import { useQuery } from "@tanstack/react-query";
import { useAuth } from "@/contexts/use-auth";
import { Sparkles } from "lucide-react";

type DemoInfo = { enabled: boolean; companyId: number | null; username: string | null };

export function DemoBanner() {
  const { user } = useAuth();
  const { data } = useQuery<DemoInfo>({
    queryKey: ["/api/demo/info"],
    queryFn: async () => {
      const r = await fetch("/api/demo/info", { credentials: "include" });
      if (!r.ok) throw new Error(String(r.status));
      return r.json();
    },
    staleTime: 10 * 60_000,
    enabled: !!user,
  });
  const isDemo =
    !!data?.enabled && user?.companyId != null && user.companyId === data.companyId && user.username === data.username;
  if (!isDemo) return null;

  return (
    <div
      className="flex flex-wrap items-center justify-center gap-x-3 gap-y-1 bg-amber-100 px-4 py-2 text-center text-sm text-amber-950 dark:bg-amber-900/40 dark:text-amber-100"
      data-testid="banner-demo"
    >
      <span className="inline-flex items-center gap-1.5 font-semibold">
        <Sparkles className="h-4 w-4" /> Live demo — look around freely, nothing is saved.
      </span>
      <a
        href="https://www.shradhaerp.com/register"
        className="rounded-full bg-amber-900 px-3 py-0.5 text-xs font-semibold text-white hover:bg-amber-800 dark:bg-amber-200 dark:text-amber-950"
        data-testid="link-demo-start-trial"
      >
        Start free trial →
      </a>
    </div>
  );
}
