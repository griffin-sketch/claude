import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { admin, demoKey, isAdmin } from "@/lib/server";
import { Logo } from "@/components/Logo";

export const dynamic = "force-dynamic";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const LABEL: Record<string, string> = {
  host_preview: "Preview: you as the host", tour: "Full walkthrough", tour_headline: "Full walkthrough · with headline",
  teaser: "15-second teaser",
  just_listed: "Just Listed",
  price_reveal: "Guess the price",
  top_features: "Top features",
  build_up: "Built from the ground up",
  staged: "Virtually staged",
  open_house: "Open house",
};
const ORDER = Object.keys(LABEL);

export async function generateMetadata({ params }: { params: Promise<{ token: string }> }): Promise<Metadata> {
  const { token } = await params;
  let title = "Sample video pack";
  if (UUID.test(token)) {
    const { data: l } = await admin().from("listings").select("address").eq("share_token", token).single();
    if (l?.address) title = `${l.address} · Sample video pack`;
  }
  const description = "A walkthrough video and Reels made from listing photos with Tourvo. No filming.";
  return { title, description, robots: { index: false, follow: false }, openGraph: { title, description, type: "website" }, twitter: { card: "summary_large_image", title, description } };
}

/**
 * Public sample of a video pack, for showing prospects what Tourvo makes. No sign-in, watch only (no downloads).
 * Opens for listings in a Tourvo admin account, or any listing whose link was made on the admin page (signed ?k=).
 * Client links (/share) still need an account.
 */
export default async function DemoPage({ params, searchParams }: { params: Promise<{ token: string }>; searchParams: Promise<{ k?: string }> }) {
  const { token } = await params;
  const { k } = await searchParams;
  if (!UUID.test(token)) notFound();
  const db = admin();
  const { data: l } = await db.from("listings").select("id, user_id, address, city_line").eq("share_token", token).single();
  if (!l) notFound();
  // open if it's in Tourvo's own account, or the link was made on the admin page (signed) for a delivered pack
  if (k !== demoKey(token)) {
    const owner = await db.auth.admin.getUserById(l.user_id).then((r) => r.data.user).catch(() => null);
    if (!owner || !isAdmin(owner)) notFound();
  }

  const { data: renders } = await db.from("renders").select("kind, format, video_path, version").eq("listing_id", l.id).neq("kind", "mls");
  if (!renders?.length) notFound();
  const latest = Math.max(1, ...renders.map((r) => r.version ?? 1));
  const list = renders.filter((r) => (r.version ?? 1) === latest).sort(
    (a, b) => ORDER.indexOf(a.kind ?? "tour") - ORDER.indexOf(b.kind ?? "tour") || (a.format === "16:9" ? -1 : 1),
  );
  const videos = await Promise.all(
    list.map(async (r) => ({ ...r, play: (await db.storage.from("videos").createSignedUrl(r.video_path, 60 * 60 * 24)).data?.signedUrl })),
  );

  return (
    <div className="min-h-screen bg-bg">
      <header className="border-b border-line bg-surface">
        <div className="mx-auto flex max-w-6xl items-center justify-between gap-4 px-4 py-4 sm:px-6">
          <Link href="/" aria-label="Tourvo home"><Logo size={28} /></Link>
          <Link href="/login" className="btn-gold !py-2 text-sm">Get one for your listing</Link>
        </div>
      </header>
      <main className="mx-auto max-w-6xl px-4 py-10 sm:px-6">
        <p className="eyebrow">Sample video pack</p>
        <h1 className="mt-2 font-display text-5xl leading-tight">{l.address || "Listing videos"}</h1>
        {l.city_line && <p className="mt-1 text-ink-soft">{l.city_line}</p>}
        <p className="mt-4 max-w-xl text-sm text-ink-soft">
          Everything below was made from this listing&apos;s photos. No filming, no editing: a full walkthrough for MLS and
          YouTube, plus short Reels for Instagram and TikTok.
        </p>
        <div className="mt-8 grid gap-6 sm:grid-cols-2 lg:grid-cols-3">
          {videos.map((r) => (
            <div key={r.video_path}>
              <video src={r.play} controls playsInline preload="metadata" controlsList="nodownload"
                className={`w-full rounded-xl bg-black ${r.format === "9:16" ? "aspect-[9/16]" : "aspect-video"}`} />
              <p className="mt-2 text-sm font-semibold">{LABEL[r.kind ?? "tour"] ?? "Video"}</p>
              <p className="text-xs text-muted">{r.format === "9:16" ? "Vertical · Reels, TikTok" : "16:9 · MLS, YouTube"}</p>
            </div>
          ))}
        </div>
        <div className="card mt-12 flex flex-wrap items-center justify-between gap-4 p-6">
          <div>
            <h2 className="font-display text-3xl">Want this for your listing?</h2>
            <p className="mt-1 text-sm text-ink-soft">Your first month is free. Upload your photos and your videos are ready in minutes.</p>
          </div>
          <Link href="/login" className="btn-gold">Start free</Link>
        </div>
      </main>
      <footer className="py-8 text-center text-xs text-muted">Made with Tourvo · gettourvo.com</footer>
    </div>
  );
}
