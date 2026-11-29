// Settings → Brand Logos: up to 6 logos of the brands the shop deals in,
// printed in one row at the foot of every bill (A4 and A5). Stored with the
// print settings (`brandLogos`, `brandLogosTitle`); a bill shows them only
// once they are saved here.
import { useEffect, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import {
  useGetPrintSettings,
  useUpdatePrintSettings,
  getGetPrintSettingsQueryKey,
  type PrintSettingsUpdate,
} from "@workspace/api-client-react";
import { ArrowLeft, ArrowRight, ImagePlus, Loader2, Save, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useToast } from "@/hooks/use-toast";
import { BrandLogosStrip } from "@/components/invoice-templates/parts";
import { BRAND_LOGOS_DEFAULT_TITLE, type PrintSettings } from "@/components/invoice-templates/types";

const MAX_LOGOS = 6;
const MAX_FILE_BYTES = 5 * 1024 * 1024;
// Logos are shrunk to fit this box before saving: plenty for a 1 cm tall print.
const MAX_W = 600;
const MAX_H = 300;
const MAX_SAVED_CHARS = 380_000;

function loadImage(file: File): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => { URL.revokeObjectURL(url); resolve(img); };
    img.onerror = () => { URL.revokeObjectURL(url); reject(new Error("bad image")); };
    img.src = url;
  });
}

// Shrinks the logo to MAX_W × MAX_H (never enlarges) and keeps transparency.
async function toLogoDataUrl(file: File): Promise<string> {
  const img = await loadImage(file);
  const scale = Math.min(1, MAX_W / img.naturalWidth, MAX_H / img.naturalHeight);
  const w = Math.max(1, Math.round(img.naturalWidth * scale));
  const h = Math.max(1, Math.round(img.naturalHeight * scale));
  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  canvas.getContext("2d")!.drawImage(img, 0, 0, w, h);
  let out = canvas.toDataURL("image/png");
  if (out.length > MAX_SAVED_CHARS) out = canvas.toDataURL("image/webp", 0.9);
  if (out.length > MAX_SAVED_CHARS) throw new Error("too big");
  return out;
}

export function BrandLogosPanel() {
  const { data, isLoading } = useGetPrintSettings();
  const update = useUpdatePrintSettings();
  const queryClient = useQueryClient();
  const { toast } = useToast();
  const fileRef = useRef<HTMLInputElement>(null);

  const [logos, setLogos] = useState<string[]>([]);
  const [title, setTitle] = useState(BRAND_LOGOS_DEFAULT_TITLE);
  const [dirty, setDirty] = useState(false);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!data || dirty) return;
    const s = data as PrintSettings;
    setLogos((s.brandLogos ?? []).filter(Boolean).slice(0, MAX_LOGOS));
    setTitle(s.brandLogosTitle ?? BRAND_LOGOS_DEFAULT_TITLE);
  }, [data, dirty]);

  if (isLoading || !data) {
    return <div className="py-8 text-center text-muted-foreground">Loading…</div>;
  }

  const change = (next: string[]) => { setLogos(next); setDirty(true); };

  const addFiles = async (files: FileList | null) => {
    if (!files || files.length === 0) return;
    const room = MAX_LOGOS - logos.length;
    const picked = Array.from(files).slice(0, room);
    if (files.length > room) {
      toast({ title: `Only ${MAX_LOGOS} logos fit`, description: `Added the first ${room}.` });
    }
    setBusy(true);
    const added: string[] = [];
    for (const f of picked) {
      if (!f.type.startsWith("image/")) {
        toast({ title: "Not an image", description: f.name, variant: "destructive" });
        continue;
      }
      if (f.size > MAX_FILE_BYTES) {
        toast({ title: "File too large", description: `${f.name} is over 5 MB.`, variant: "destructive" });
        continue;
      }
      try {
        added.push(await toLogoDataUrl(f));
      } catch {
        toast({ title: "Could not use this image", description: f.name, variant: "destructive" });
      }
    }
    setBusy(false);
    if (added.length) change([...logos, ...added].slice(0, MAX_LOGOS));
  };

  const move = (i: number, by: number) => {
    const j = i + by;
    if (j < 0 || j >= logos.length) return;
    const next = [...logos];
    [next[i], next[j]] = [next[j], next[i]];
    change(next);
  };

  const save = () => {
    const payload = { brandLogos: logos, brandLogosTitle: title.trim() } as unknown as PrintSettingsUpdate;
    update.mutate(
      { data: payload },
      {
        onSuccess: () => {
          toast({ title: logos.length ? "Brand logos saved — they now print on every bill" : "Brand logos removed from bills" });
          setDirty(false);
          queryClient.invalidateQueries({ queryKey: getGetPrintSettingsQueryKey() });
        },
        onError: (e: any) =>
          toast({ title: "Could not save brand logos", description: e?.response?.data?.error ?? e?.message, variant: "destructive" }),
      },
    );
  };

  const preview = { brandLogos: logos, brandLogosTitle: title } as PrintSettings;

  return (
    <div className="space-y-4">
      <Card>
        <CardHeader>
          <CardTitle>Brand Logos on Bills</CardTitle>
          <CardDescription>
            Add the logos of the brands you deal in (up to {MAX_LOGOS}). They print in one row at the bottom of every
            bill, A4 and A5, after you press Save.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
            {logos.map((src, i) => (
              <div key={i} className="flex flex-col rounded-md border bg-white p-2" data-testid={`brand-logo-${i}`}>
                <div className="flex h-20 items-center justify-center">
                  <img src={src} alt={`Brand logo ${i + 1}`} className="max-h-20 max-w-full object-contain" />
                </div>
                <div className="mt-2 flex items-center justify-between gap-1">
                  <Button variant="ghost" size="icon" className="h-8 w-8" disabled={i === 0} onClick={() => move(i, -1)} aria-label="Move left">
                    <ArrowLeft className="h-4 w-4" />
                  </Button>
                  <span className="text-xs text-muted-foreground">{i + 1}</span>
                  <Button variant="ghost" size="icon" className="h-8 w-8" disabled={i === logos.length - 1} onClick={() => move(i, 1)} aria-label="Move right">
                    <ArrowRight className="h-4 w-4" />
                  </Button>
                  <Button
                    variant="ghost"
                    size="icon"
                    className="h-8 w-8 text-destructive"
                    onClick={() => change(logos.filter((_, k) => k !== i))}
                    aria-label="Remove"
                    data-testid={`button-remove-brand-logo-${i}`}
                  >
                    <Trash2 className="h-4 w-4" />
                  </Button>
                </div>
              </div>
            ))}
            {logos.length < MAX_LOGOS && (
              <button
                type="button"
                onClick={() => fileRef.current?.click()}
                disabled={busy}
                className="flex min-h-[124px] flex-col items-center justify-center gap-1 rounded-md border-2 border-dashed text-sm text-muted-foreground hover:bg-muted/50"
                data-testid="button-add-brand-logo"
              >
                {busy ? <Loader2 className="h-6 w-6 animate-spin" /> : <ImagePlus className="h-6 w-6" />}
                Add logo
                <span className="text-xs">{MAX_LOGOS - logos.length} more allowed</span>
              </button>
            )}
          </div>
          <input
            ref={fileRef}
            type="file"
            accept="image/*"
            multiple
            className="hidden"
            data-testid="input-brand-logo-file"
            onChange={(e) => { addFiles(e.target.files); e.target.value = ""; }}
          />

          <div className="space-y-1.5">
            <Label htmlFor="brand-logos-title">Heading above the logos</Label>
            <Input
              id="brand-logos-title"
              value={title}
              maxLength={80}
              onChange={(e) => { setTitle(e.target.value); setDirty(true); }}
              placeholder={BRAND_LOGOS_DEFAULT_TITLE}
              data-testid="input-brand-logos-title"
            />
            <p className="text-xs text-muted-foreground">
              E.g. "Authorised Dealer For", "Our Brands" or "Dealers in". Leave empty to print the logos without a heading.
            </p>
          </div>

          <div className="space-y-1.5">
            <div className="text-sm font-medium">How it prints (bottom of the bill)</div>
            <div className="rounded-md border bg-white p-3 text-black">
              {logos.length ? (
                <BrandLogosStrip settings={preview} />
              ) : (
                <div className="py-4 text-center text-xs text-gray-500">No logos yet — nothing extra prints on bills.</div>
              )}
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-end gap-2">
            {dirty && <span className="text-xs text-amber-600">Not saved yet</span>}
            <Button onClick={save} disabled={!dirty || update.isPending} data-testid="button-save-brand-logos">
              {update.isPending ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <Save className="mr-2 h-4 w-4" />}
              Save
            </Button>
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="text-base">Tips for good-looking logos</CardTitle>
        </CardHeader>
        <CardContent className="space-y-1.5 text-sm text-muted-foreground">
          <p>• Use the brand's official logo, ideally a PNG with a transparent or white background (from the brand's website or your distributor).</p>
          <p>• Crop away empty space around the logo — then it prints bigger and sharper.</p>
          <p>• Wide logos look best; every logo prints at the same height (about 1 cm on A4).</p>
          <p>• Use ← → to set the order. The first logo prints on the left.</p>
          <p>• Only add brands you are actually authorised to sell.</p>
        </CardContent>
      </Card>
    </div>
  );
}
