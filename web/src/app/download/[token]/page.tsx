import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { admin, downloadKey } from "@/lib/server";

export const dynamic = "force-dynamic";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const metadata: Metadata = { title: "Your video", robots: { index: false, follow: false } };

/** A paid client's link: watch and download the latest landscape walkthrough. Signed, so only links the owner made open. */
export default async function DownloadPage({ params, searchParams }: { params: Promise<{ token: string }>; searchParams: Promise<{ k?: string; f?: string }> }) {
  const { token } = await params;
  const { k, f } = await searchParams;
  const tall = f === "9x16";   // ?f=9x16: the vertical walkthrough instead of the landscape one
  if (!UUID.test(token) || k !== downloadKey(token)) notFound();
  const db = admin();
  const { data: l } = await db.from("listings").select("id, address, city_line, locked").eq("share_token", token).single();
  if (!l || l.locked) notFound();
  const { data: renders } = await db.from("renders").select("kind, format, video_path, version")
    .eq("listing_id", l.id).eq("format", tall ? "9:16" : "16:9").in("kind", ["tour", "tour_headline"]);
  const latest = Math.max(1, ...(renders ?? []).map((r) => r.version ?? 1));
  const pick = (renders ?? []).filter((r) => (r.version ?? 1) === latest).sort((a, b) => (a.kind === "tour" ? -1 : 1) - (b.kind === "tour" ? -1 : 1))[0];
  if (!pick) notFound();
  const name = `${(l.address || "listing").replace(/[^\w]+/g, "-")}-walkthrough${tall ? "-vertical" : ""}.mp4`;
  const [play, dl] = await Promise.all([
    db.storage.from("videos").createSignedUrl(pick.video_path, 60 * 60 * 24),
    db.storage.from("videos").createSignedUrl(pick.video_path, 60 * 60 * 24, { download: name }),
  ]);
  return (
    <main className="mx-auto flex min-h-screen max-w-5xl flex-col justify-center px-4 py-8 sm:px-6">
      <video src={play.data?.signedUrl} controls playsInline preload="metadata" className={tall ? "mx-auto aspect-[9/16] max-h-[75vh] rounded-lg bg-black" : "aspect-video w-full rounded-lg bg-black"} />
      <div className="mt-5 flex flex-col items-center gap-3 text-center">
        {l.address && (
          <p>
            <span className="font-display text-2xl">{l.address}</span>
            {l.city_line && <span className="block text-sm text-muted">{l.city_line}</span>}
          </p>
        )}
        {dl.data?.signedUrl && (
          <a href={dl.data.signedUrl} className="btn-primary min-h-12 px-8">Download video</a>
        )}
        <p className="max-w-md text-sm text-muted">Yours to post anywhere: social media, the MLS, your website. On a phone, tap Download, then save it to your photos.</p>
      </div>
    </main>
  );
}
