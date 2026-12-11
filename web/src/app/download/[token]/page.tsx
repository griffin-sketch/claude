import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { admin, downloadKey } from "@/lib/server";

export const dynamic = "force-dynamic";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const metadata: Metadata = { title: "Your video", robots: { index: false, follow: false } };

type Clip = { play: string | null; download: string | null; tall: boolean };

/** A paid client's link: watch and download the latest walkthrough, landscape and vertical on one page.
 *  ?f=16x9 or ?f=9x16 shows just that one. Signed, so only links the owner made open. */
export default async function DownloadPage({ params, searchParams }: { params: Promise<{ token: string }>; searchParams: Promise<{ k?: string; f?: string }> }) {
  const { token } = await params;
  const { k, f } = await searchParams;
  if (!UUID.test(token) || k !== downloadKey(token)) notFound();
  const db = admin();
  const { data: l } = await db.from("listings").select("id, address, city_line, locked").eq("share_token", token).single();
  if (!l || l.locked) notFound();
  const { data: renders } = await db.from("renders").select("kind, format, video_path, version")
    .eq("listing_id", l.id).in("format", ["16:9", "9:16"]).in("kind", ["tour", "tour_headline"]);
  const base = (l.address || "listing").replace(/[^\w]+/g, "-");
  const clip = async (format: "16:9" | "9:16"): Promise<Clip | null> => {
    const rs = (renders ?? []).filter((r) => r.format === format);
    if (!rs.length) return null;
    const latest = Math.max(1, ...rs.map((r) => r.version ?? 1));
    const pick = rs.filter((r) => (r.version ?? 1) === latest).sort((a, b) => (a.kind === "tour" ? -1 : 1) - (b.kind === "tour" ? -1 : 1))[0];
    const tall = format === "9:16";
    const [play, dl] = await Promise.all([
      db.storage.from("videos").createSignedUrl(pick.video_path, 60 * 60 * 24),
      db.storage.from("videos").createSignedUrl(pick.video_path, 60 * 60 * 24, { download: `${base}-walkthrough${tall ? "-vertical" : ""}.mp4` }),
    ]);
    return { play: play.data?.signedUrl ?? null, download: dl.data?.signedUrl ?? null, tall };
  };
  const [wide, tall] = await Promise.all([f === "9x16" ? null : clip("16:9"), f === "16x9" ? null : clip("9:16")]);
  if (!wide && !tall) notFound();
  const both = !!wide && !!tall;
  return (
    <main className="mx-auto flex min-h-screen max-w-5xl flex-col justify-center px-4 py-8 sm:px-6">
      {l.address && (
        <p className="mb-5 text-center">
          <span className="font-display text-2xl">{l.address}</span>
          {l.city_line && <span className="block text-sm text-muted">{l.city_line}</span>}
        </p>
      )}
      {wide && (
        <section className="flex flex-col items-center gap-3">
          <video src={wide.play ?? undefined} controls playsInline preload="metadata" className="aspect-video w-full rounded-lg bg-black" />
          {wide.download && <a href={wide.download} className="btn-primary min-h-12 px-8">{both ? "Download landscape" : "Download video"}</a>}
          {both && <p className="text-sm text-muted">For the MLS, YouTube, your website and Facebook posts.</p>}
        </section>
      )}
      {tall && (
        <section className={`flex flex-col items-center gap-3 ${wide ? "mt-10" : ""}`}>
          <video src={tall.play ?? undefined} controls playsInline preload="metadata" className="mx-auto aspect-[9/16] max-h-[75vh] rounded-lg bg-black" />
          {tall.download && <a href={tall.download} className="btn-primary min-h-12 px-8">{both ? "Download vertical" : "Download video"}</a>}
          {both && <p className="text-sm text-muted">For Instagram and Facebook Reels, TikTok and Stories.</p>}
        </section>
      )}
      <p className="mx-auto mt-8 max-w-md text-center text-sm text-muted">Yours to post anywhere. On a phone, tap Download, then save it to your photos.</p>
    </main>
  );
}
