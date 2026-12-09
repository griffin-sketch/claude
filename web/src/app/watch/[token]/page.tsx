import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { admin } from "@/lib/server";
import { CountView } from "@/components/CountView";

export const dynamic = "force-dynamic";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function generateMetadata({ params }: PageProps<"/watch/[token]">): Promise<Metadata> {
  const { token } = await params;
  let title = "Home tour";
  if (UUID.test(token)) {
    const { data: l } = await admin().from("listings").select("address").eq("share_token", token).single();
    if (l?.address) title = `${l.address} · Home tour`;
  }
  return { title, description: "Take the full walkthrough.", robots: { index: false, follow: false },
    openGraph: { title, description: "Take the full walkthrough.", type: "video.other" } };
}

/** Public view link: just the latest landscape walkthrough. No sign-in, no downloads, no other videos. */
export default async function WatchPage({ params }: PageProps<"/watch/[token]">) {
  const { token } = await params;
  if (!UUID.test(token)) notFound();
  const db = admin();
  const { data: l } = await db.from("listings").select("id, address, city_line, locked").eq("share_token", token).single();
  if (!l || l.locked) notFound();
  const { data: renders } = await db.from("renders").select("kind, format, video_path, version")
    .eq("listing_id", l.id).eq("format", "16:9").in("kind", ["tour", "tour_headline"]);
  const latest = Math.max(1, ...(renders ?? []).map((r) => r.version ?? 1));
  const pick = (renders ?? []).filter((r) => (r.version ?? 1) === latest).sort((a, b) => (a.kind === "tour" ? -1 : 1) - (b.kind === "tour" ? -1 : 1))[0];
  if (!pick) {
    return (
      <main className="mx-auto max-w-xl px-6 py-24 text-center">
        <h1 className="font-display text-4xl">This tour is being updated</h1>
        <p className="mt-3 text-ink-soft">Check back in a few minutes; this same link will have it.</p>
      </main>
    );
  }
  const { data: signed } = await db.storage.from("videos").createSignedUrl(pick.video_path, 60 * 60 * 24);
  return (
    <div className="min-h-screen bg-black">
      <CountView token={token} />
      <main className="mx-auto flex min-h-screen max-w-6xl flex-col justify-center px-3 py-6 sm:px-6">
        <video src={signed?.signedUrl} controls playsInline preload="metadata" controlsList="nodownload"
          className="aspect-video w-full rounded-lg bg-black" />
        {l.address && (
          <p className="mt-4 text-center text-white">
            <span className="font-display text-2xl">{l.address}</span>
            {l.city_line && <span className="block text-sm text-white/60">{l.city_line}</span>}
          </p>
        )}
      </main>
    </div>
  );
}
