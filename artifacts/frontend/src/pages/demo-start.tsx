// /demo — opened from the website's "Try Live Demo" button. Signs in as the
// read-only demo user and lands on the dashboard (full reload so the whole
// app picks up the new session).
import React from "react";
import { Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";

export default function DemoStart() {
  const [error, setError] = React.useState<string | null>(null);

  React.useEffect(() => {
    let live = true;
    fetch("/api/demo/start", { method: "POST", credentials: "include" })
      .then(async (r) => {
        if (r.ok) {
          window.location.replace("/");
          return;
        }
        const j = await r.json().catch(() => null);
        if (live) setError(j?.error ?? "Could not open the demo. Please try again.");
      })
      .catch(() => live && setError("Could not open the demo. Please check your internet and try again."));
    return () => { live = false; };
  }, []);

  return (
    <div className="min-h-screen flex items-center justify-center bg-muted/30 p-6">
      <div className="max-w-sm w-full rounded-xl border bg-background p-6 text-center space-y-4 shadow-sm">
        {error ? (
          <>
            <p className="font-semibold">{error}</p>
            <div className="flex flex-col gap-2">
              <Button onClick={() => window.location.reload()}>Try again</Button>
              <Button variant="outline" asChild>
                <a href="https://www.shradhaerp.com/register">Start free trial instead</a>
              </Button>
            </div>
          </>
        ) : (
          <>
            <Loader2 className="h-8 w-8 animate-spin mx-auto text-primary" />
            <p className="font-semibold">Opening the live demo…</p>
            <p className="text-sm text-muted-foreground">A sample business with products, customers and bills.</p>
          </>
        )}
      </div>
    </div>
  );
}
