import type { Metadata } from "next";
import { notFound, redirect } from "next/navigation";
import { cookies } from "next/headers";
import { createServerClient } from "@supabase/ssr";
import { admin, isAdmin } from "@/lib/server";
import { Logo } from "@/components/Logo";
import { SaveVideo } from "@/components/SaveVideo";
import { CountView } from "@/components/CountView";

export const dynamic = "force-dynamic";
export async function generateMetadata({ params }: PageProps<"/share/[token]">): Promise<Metadata> {
  const { token } = await params;
  let title = "Your listing videos";
  if (UUID.test(token)) {
    const { data: l } = await admin().from("listings").select("address").eq("share_token", token).single();
    if (l?.address) title = `${l.address} · Your listing videos`;
  }
  const description = "Walkthrough video and Reels, ready to download and post.";
  return { title, description, robots: { index: false, follow: false }, openGraph: { title, description, type: "website" }, twitter: { card: "summary_large_image", title, description } };
}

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
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Who's signed in, from the session cookie the browser sign-in sets (null if nobody). */
async function viewer() {
  const store = await cookies();
  const sb = createServerClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!, {
    cookies: { getAll: () => store.getAll(), setAll: () => { /* read-only here */ } },
  });
  const { data } = await sb.auth.getUser().catch(() => ({ data: { user: null } }));
  return data.user;
}

/** Delivery page for a client: watch and download the listing's videos. They sign in (or make a free account) first. */
export default async function SharePage({ params }: PageProps<"/share/[token]">) {
  const { token } = await params;
  if (!UUID.test(token)) notFound();
  if (!(await viewer())) redirect(`/login?next=${encodeURIComponent(`/share/${token}`)}`);
  const db = admin();
  const { data: l } = await db
    .from("listings")
    .select("id, user_id, address, city_line, status, client_name, locked")
    .eq("share_token", token)
    .single();
  if (!l) notFound();
  if (l.locked) {
    return (
      <main className="mx-auto max-w-xl px-6 py-24 text-center">
        <h1 className="font-display text-4xl">These videos aren&apos;t available</h1>
        <p className="mt-3 text-ink-soft">Ask the agent who sent this link for a new one.</p>
      </main>
    );
  }
  const [{ data: renders }, { data: prof }] = await Promise.all([
    db.from("renders").select("kind, format, video_path, version").eq("listing_id", l.id).neq("kind", "mls"),
    db.from("profiles").select("full_name, company, account_type").eq("id", l.user_id).single(),
  ]);
  // Being remade (or not built yet): show the last finished version if there is one; otherwise say so, never a 404.
  if (l.status !== "done" && !renders?.length) {
    return (
      <main className="mx-auto max-w-xl px-6 py-24 text-center">
        <h1 className="font-display text-4xl">Your videos are being updated</h1>
        <p className="mt-3 text-ink-soft">
          {l.address ? `The videos for ${l.address} are` : "These videos are"} being finished right now. Check back in about 15
          minutes and this same link will have them.
        </p>
      </main>
    );
  }
  const latest = Math.max(1, ...(renders ?? []).map((r) => r.version ?? 1));
  const list = (renders ?? []).filter((r) => (r.version ?? 1) === latest).sort(
    (a, b) => ORDER.indexOf(a.kind ?? "tour") - ORDER.indexOf(b.kind ?? "tour") || (a.format === "16:9" ? -1 : 1),
  );
  const urls = await Promise.all(
    list.map(async (r) => {
      const name = `${(l.address || "listing").replace(/[^\w]+/g, "-")}-${r.kind}-${r.format.replace(":", "x")}.mp4`;
      const [play, dl] = await Promise.all([
        db.storage.from("videos").createSignedUrl(r.video_path, 60 * 60 * 24 * 7),
        db.storage.from("videos").createSignedUrl(r.video_path, 60 * 60 * 24 * 7, { download: name }),
      ]);
      return { ...r, name, play: play.data?.signedUrl, download: dl.data?.signedUrl };
    }),
  );
  // Tourvo's own account makes videos for realtors (its profile changes to each client's branding), so its
  // links say "Presented by Tourvo" instead of whichever realtor the profile was last set to.
  const owner = await db.auth.admin.getUserById(l.user_id).then((r) => r.data.user).catch(() => null);
  const from = owner && isAdmin(owner) ? null : prof?.company || prof?.full_name;

  return (
    <div className="min-h-screen bg-bg">
      <CountView token={token} />
      <header className="border-b border-line bg-surface">
        <div className="mx-auto flex max-w-6xl items-center justify-between gap-4 px-4 py-4 sm:px-6">
          <Logo size={28} />
          <span className="text-sm text-ink-soft">{from ? `Prepared by ${from}` : "Presented by Tourvo"}</span>
        </div>
      </header>
      <main className="mx-auto max-w-6xl px-4 py-10 sm:px-6">
        <p className="eyebrow">{l.client_name ? `For ${l.client_name}` : "Your listing videos"}</p>
        <h1 className="mt-2 font-display text-5xl leading-tight">{l.address || "Listing videos"}</h1>
        {l.city_line && <p className="mt-1 text-ink-soft">{l.city_line}</p>}
        <p className="mt-4 max-w-xl text-sm text-ink-soft">
          {urls.length} videos, ready to post. Tap <b>Save video</b> on each one. On an iPhone, choose <b>Save Video</b> and it goes
          straight to your Photos. These links work for 7 days; ask for a new link any time.
        </p>
        <div className="mt-8 grid gap-6 sm:grid-cols-2 lg:grid-cols-3">
          {urls.map((r) => (
            <div key={r.video_path}>
              <video
                src={r.play}
                controls
                playsInline
                preload="metadata"
                className={`w-full rounded-xl bg-black ${r.format === "9:16" ? "aspect-[9/16]" : "aspect-video"}`}
              />
              <div className="mt-2 flex items-center justify-between gap-2 text-sm">
                <span className="min-w-0">
                  <span className="block font-semibold">{LABEL[r.kind ?? "tour"] ?? "Video"}</span>
                  <span className="block text-xs text-muted">{r.format === "9:16" ? "Vertical · Reels, TikTok" : "16:9 · MLS, YouTube"}</span>
                </span>
                {r.download && r.play && <SaveVideo play={r.play} download={r.download} name={r.name} />}
              </div>
            </div>
          ))}
        </div>
      </main>
      <footer className="py-8 text-center text-xs text-muted">Made with Tourvo</footer>
    </div>
  );
}
