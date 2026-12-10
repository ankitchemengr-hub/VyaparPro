// Platform Console → Website Videos: paste a YouTube link, give it a title and
// a category, Save — it shows on the website's Videos page (and the newest on
// the home page) within a minute. See api-server routes/site-videos.ts.
import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useToast } from "@/hooks/use-toast";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Switch } from "@/components/ui/switch";
import { Badge } from "@/components/ui/badge";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription,
  AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { ExternalLink, Loader2, Pencil, Pin, Trash2, Video } from "lucide-react";

interface SiteVideo {
  id: number; youtubeId: string; url: string; title: string; description: string; category: string;
  isShort: boolean; isPublished: boolean; isPinned: boolean; createdAt: string;
}

const KEY = ["/api/platform-videos"];
const SITE = "https://www.shradhaerp.com/videos";

async function api<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, { credentials: "include", headers: init?.body ? { "Content-Type": "application/json" } : undefined, ...init });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data?.error ?? `Request failed (${res.status})`);
  return data as T;
}

// Same link shapes the server accepts — only for the live preview.
function youTubeId(s: string): string | null {
  const t = s.trim();
  if (/^[\w-]{11}$/.test(t)) return t;
  const m = t.match(/(?:youtu\.be\/|[?&]v=|\/(?:shorts|embed|live)\/)([\w-]{11})(?![\w-])/);
  return m ? m[1] : null;
}

const thumb = (id: string) => `https://i.ytimg.com/vi/${id}/mqdefault.jpg`;
const fmtDate = (iso: string) => new Date(iso).toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric" });

const EMPTY = { url: "", title: "", description: "", category: "Billing", isPinned: false, isPublished: true };

export function WebsiteVideosPanel() {
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const [form, setForm] = useState(EMPTY);
  const [editingId, setEditingId] = useState<number | null>(null);
  const [saving, setSaving] = useState(false);
  const [toDelete, setToDelete] = useState<SiteVideo | null>(null);
  const { data, isLoading } = useQuery({
    queryKey: KEY,
    queryFn: () => api<{ videos: SiteVideo[]; categories: string[] }>("/api/platform-videos"),
  });
  const videos = data?.videos ?? [];
  const categories = data?.categories ?? [EMPTY.category];
  const previewId = youTubeId(form.url);
  const refresh = () => queryClient.invalidateQueries({ queryKey: KEY });

  const save = async () => {
    if (!previewId) { toast({ title: "Paste a YouTube link", description: "On YouTube: Share → Copy link", variant: "destructive" }); return; }
    if (!form.title.trim()) { toast({ title: "Write a title", variant: "destructive" }); return; }
    setSaving(true);
    try {
      if (editingId) {
        await api(`/api/platform-videos/${editingId}`, { method: "PUT", body: JSON.stringify(form) });
        toast({ title: "Video updated" });
      } else {
        await api("/api/platform-videos", { method: "POST", body: JSON.stringify(form) });
        toast({ title: "Video added", description: form.isPublished ? "It shows on the website within a minute." : "Saved as hidden — turn on Show on website when ready." });
      }
      setForm((f) => ({ ...EMPTY, category: f.category }));
      setEditingId(null);
      refresh();
    } catch (e: any) {
      toast({ title: "Could not save", description: e.message, variant: "destructive" });
    } finally {
      setSaving(false);
    }
  };

  const patch = async (v: SiteVideo, body: Partial<SiteVideo>) => {
    try {
      await api(`/api/platform-videos/${v.id}`, { method: "PUT", body: JSON.stringify(body) });
      refresh();
    } catch (e: any) {
      toast({ title: "Could not save", description: e.message, variant: "destructive" });
    }
  };

  const remove = async () => {
    if (!toDelete) return;
    try {
      await api(`/api/platform-videos/${toDelete.id}`, { method: "DELETE" });
      if (editingId === toDelete.id) { setEditingId(null); setForm(EMPTY); }
      toast({ title: "Video removed from the website", description: "It is still on your YouTube channel." });
      refresh();
    } catch (e: any) {
      toast({ title: "Could not delete", description: e.message, variant: "destructive" });
    } finally {
      setToDelete(null);
    }
  };

  const edit = (v: SiteVideo) => {
    setEditingId(v.id);
    setForm({ url: v.url, title: v.title, description: v.description, category: v.category, isPinned: v.isPinned, isPublished: v.isPublished });
    window.scrollTo({ top: 0, behavior: "smooth" });
  };

  return (
    <div className="space-y-4">
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2"><Video className="w-5 h-5" />{editingId ? "Edit video" : "Add a video"}</CardTitle>
          <CardDescription>
            Upload the video on YouTube, then Share → Copy link and paste it here. It shows on{" "}
            <a href={SITE} target="_blank" rel="noopener noreferrer" className="text-primary underline">the website's Videos page</a>{" "}
            within a minute; the newest 3 also show on the home page.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="grid gap-4 md:grid-cols-[1fr_220px]">
            <div className="space-y-4 min-w-0">
              <div className="space-y-1.5">
                <Label>YouTube link</Label>
                <Input value={form.url} onChange={(e) => setForm({ ...form, url: e.target.value })} placeholder="https://youtu.be/…" inputMode="url" data-testid="input-video-url" />
                {form.url.trim() && !previewId && <p className="text-xs text-destructive">This is not a YouTube video link.</p>}
              </div>
              <div className="space-y-1.5">
                <Label>Title</Label>
                <Input value={form.title} onChange={(e) => setForm({ ...form, title: e.target.value })} maxLength={150} placeholder="e.g. GST bill kaise banayein" data-testid="input-video-title" />
              </div>
              <div className="grid gap-4 sm:grid-cols-2">
                <div className="space-y-1.5">
                  <Label>Category</Label>
                  <Select value={form.category} onValueChange={(v) => setForm({ ...form, category: v })}>
                    <SelectTrigger data-testid="select-video-category"><SelectValue /></SelectTrigger>
                    <SelectContent>{categories.map((c) => <SelectItem key={c} value={c}>{c}</SelectItem>)}</SelectContent>
                  </Select>
                </div>
                <div className="flex flex-col justify-end gap-2 text-sm">
                  <label className="flex items-center gap-2"><Switch checked={form.isPublished} onCheckedChange={(v) => setForm({ ...form, isPublished: v })} />Show on website</label>
                  <label className="flex items-center gap-2"><Switch checked={form.isPinned} onCheckedChange={(v) => setForm({ ...form, isPinned: v })} />Keep on top</label>
                </div>
              </div>
              <div className="space-y-1.5">
                <Label>Short description <span className="text-muted-foreground font-normal">(optional)</span></Label>
                <Textarea value={form.description} onChange={(e) => setForm({ ...form, description: e.target.value })} maxLength={1000} rows={2} placeholder="What will the viewer learn?" />
              </div>
            </div>
            <div className="space-y-1.5">
              <Label className="text-muted-foreground">Preview</Label>
              <div className="aspect-video overflow-hidden rounded-md border bg-muted flex items-center justify-center">
                {previewId
                  ? <img src={thumb(previewId)} alt="" className="h-full w-full object-cover" />
                  : <Video className="w-8 h-8 text-muted-foreground" />}
              </div>
            </div>
          </div>
          <div className="flex gap-2">
            <Button onClick={save} disabled={saving} data-testid="button-save-video">
              {saving && <Loader2 className="w-4 h-4 mr-1 animate-spin" />}{editingId ? "Save changes" : "Add video"}
            </Button>
            {editingId && <Button variant="outline" onClick={() => { setEditingId(null); setForm(EMPTY); }}>Cancel</Button>}
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader className="flex flex-row items-center justify-between gap-2 space-y-0">
          <CardTitle className="text-base">Videos ({videos.length})</CardTitle>
          <Button variant="outline" size="sm" asChild>
            <a href={SITE} target="_blank" rel="noopener noreferrer"><ExternalLink className="w-4 h-4 mr-1" />Open website</a>
          </Button>
        </CardHeader>
        <CardContent>
          {isLoading ? (
            <div className="py-8 flex justify-center"><Loader2 className="w-5 h-5 animate-spin text-muted-foreground" /></div>
          ) : videos.length === 0 ? (
            <p className="py-8 text-center text-sm text-muted-foreground">No videos yet. Add the first one above.</p>
          ) : (
            <div className="divide-y">
              {videos.map((v) => (
                <div key={v.id} className="flex flex-col sm:flex-row gap-3 py-3" data-testid={`video-row-${v.id}`}>
                  <a href={v.url} target="_blank" rel="noopener noreferrer" className="shrink-0">
                    <img src={thumb(v.youtubeId)} alt="" loading="lazy" className={`w-full sm:w-40 aspect-video rounded-md border object-cover bg-muted ${v.isPublished ? "" : "opacity-50"}`} />
                  </a>
                  <div className="min-w-0 flex-1 space-y-1">
                    <div className="font-medium leading-tight">{v.title}</div>
                    <div className="flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
                      <Badge variant="secondary">{v.category}</Badge>
                      {v.isShort && <Badge variant="outline">Short</Badge>}
                      {v.isPinned && <Badge variant="outline" className="gap-1"><Pin className="w-3 h-3" />On top</Badge>}
                      {!v.isPublished && <Badge variant="outline">Hidden</Badge>}
                      <span>{fmtDate(v.createdAt)}</span>
                    </div>
                    {v.description && <p className="text-xs text-muted-foreground line-clamp-2">{v.description}</p>}
                  </div>
                  <div className="flex sm:flex-col items-center sm:items-end gap-2 shrink-0 text-xs">
                    <label className="flex items-center gap-1.5">Show <Switch checked={v.isPublished} onCheckedChange={(on) => patch(v, { isPublished: on })} data-testid={`switch-video-publish-${v.id}`} /></label>
                    <div className="flex gap-1 ml-auto sm:ml-0">
                      <Button size="icon" variant="ghost" className="h-8 w-8" title={v.isPinned ? "Remove from top" : "Keep on top"} onClick={() => patch(v, { isPinned: !v.isPinned })}>
                        <Pin className={`w-4 h-4 ${v.isPinned ? "fill-current" : ""}`} />
                      </Button>
                      <Button size="icon" variant="ghost" className="h-8 w-8" title="Edit" onClick={() => edit(v)} data-testid={`button-video-edit-${v.id}`}><Pencil className="w-4 h-4" /></Button>
                      <Button size="icon" variant="ghost" className="h-8 w-8 text-destructive" title="Delete" onClick={() => setToDelete(v)} data-testid={`button-video-delete-${v.id}`}><Trash2 className="w-4 h-4" /></Button>
                    </div>
                  </div>
                </div>
              ))}
            </div>
          )}
        </CardContent>
      </Card>

      <AlertDialog open={!!toDelete} onOpenChange={(o) => !o && setToDelete(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Remove this video from the website?</AlertDialogTitle>
            <AlertDialogDescription>"{toDelete?.title}" will no longer show on the website. The video stays on your YouTube channel. To only hide it for now, turn off Show instead.</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction onClick={remove} className="bg-destructive text-destructive-foreground hover:bg-destructive/90">Remove</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
