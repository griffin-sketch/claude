"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import type { User } from "@supabase/supabase-js";
import { AppShell } from "@/components/AppShell";
import { supabase } from "@/lib/supabase";
import { STATUS_LABEL, type Listing } from "@/lib/types";
import { TEMPLATES } from "@/lib/config";

const BRANDING_SKIP_KEY = "tourvo_branding_skip_";

function skippedBranding(uid: string) {
  try { return localStorage.getItem(BRANDING_SKIP_KEY + uid) === "1"; } catch { return false; }
}

function Listings({ user }: { user: User }) {
  const router = useRouter();
  const [rows, setRows] = useState<Listing[] | null>(null);
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState("");
  const [view, setView] = useState<"listings" | "mls">("listings");
  const mlsRows = (rows ?? []).filter(isMlsOnly);
  const packRows = (rows ?? []).filter((l) => !isMlsOnly(l));
  const shown = view === "mls" && mlsRows.length > 0 ? mlsRows : packRows;

  useEffect(() => {
    supabase()
      .from("listings")
      .select("*")
      .order("created_at", { ascending: false })
      .then(async ({ data, error }) => {
        if (error) setError(error.message);
        const list = (data as Listing[]) ?? [];
        // a brand-new account that signed up on its own: set up branding before the first video
        if (!error && list.length === 0 && !skippedBranding(user.id)) {
          const { data: prof } = await supabase().from("profiles")
            .select("full_name, phone, brokerage, company, logo_path, headshot_path").eq("id", user.id).single();
          const blank = !prof || !(prof.full_name || prof.phone || prof.brokerage || prof.company || prof.logo_path || prof.headshot_path);
          if (blank) {
            router.replace("/settings?welcome=1");
            return;
          }
        }
        setRows(list);
      });
  }, [user.id, router]);

  async function create() {
    setCreating(true);
    // photographers usually deliver with the client agent's branding
    const { data: prof } = await supabase().from("profiles").select("account_type").eq("id", user.id).single();
    const { data, error } = await supabase()
      .from("listings")
      .insert({ user_id: user.id, ...(prof?.account_type === "photographer" ? { outro: "client" } : {}) })
      .select("id")
      .single();
    if (error || !data) {
      setError(error?.message ?? "Could not create the listing.");
      setCreating(false);
      return;
    }
    router.push(`/listings/${data.id}`);
  }

  return (
    <>
      <div className="mb-8 flex flex-wrap items-end justify-between gap-4">
        <div>
          <p className="eyebrow">{greeting(user)}</p>
          <h1 className="mt-2 font-display text-5xl leading-none">Your listings</h1>
          <p className="mt-2 text-sm text-ink-soft">Upload photos, pick a look, and we make the video.</p>
        </div>
        <button onClick={create} disabled={creating} className="btn-gold">
          {creating ? "Creating…" : "+ New listing video"}
        </button>
      </div>
      <Link
        href="/refer"
        className="mb-6 flex items-center justify-between gap-3 rounded-2xl bg-gold-soft px-4 py-3 text-sm transition hover:brightness-95 sm:px-5"
      >
        <span>
          🎁 <b>Give a free video, get a free video.</b>{" "}
          <span className="text-ink-soft">Refer another agent and you both get one when they start a plan.</span>
        </span>
        <span className="shrink-0 font-semibold underline underline-offset-4">Get your link</span>
      </Link>
      {error && <p className="mb-4 text-sm text-danger">{error}</p>}
      {rows === null ? (
        <p className="text-sm text-ink-soft">Loading…</p>
      ) : rows.length === 0 ? (
        <div className="card grid overflow-hidden md:grid-cols-2">
          <img src="/home/house.jpg" alt="" className="h-full min-h-56 w-full object-cover" />
          <div className="flex flex-col justify-center gap-5 p-8 sm:p-10">
            <h2 className="font-display text-4xl leading-tight">
              Let&apos;s make your <span className="italic">first video.</span>
            </h2>
            <ol className="space-y-3 text-sm text-ink-soft">
              {["Add 5 to 15 listing photos, front of the home first", "Pick a look", "Review each clip, then download"].map((t, i) => (
                <li key={t} className="flex items-baseline gap-3">
                  <span className="font-display text-2xl text-gold">{i + 1}</span>
                  {t}
                </li>
              ))}
            </ol>
            <button onClick={create} disabled={creating} className="btn-gold self-start px-6">
              {creating ? "Creating…" : "Start a listing video"}
            </button>
          </div>
        </div>
      ) : (
        <>
        {mlsRows.length > 0 && (
          <div className="mb-4 inline-flex rounded-full border border-line bg-surface p-1 text-sm">
            {([["listings", `Listing videos (${packRows.length})`], ["mls", `MLS videos (${mlsRows.length})`]] as const).map(([k, label]) => (
              <button
                key={k}
                type="button"
                onClick={() => setView(k)}
                className={`rounded-full px-4 py-1.5 font-semibold transition ${view === k ? "bg-ink text-white" : "text-ink-soft hover:text-ink"}`}
              >
                {label}
              </button>
            ))}
          </div>
        )}
        {shown.length === 0 && <p className="text-sm text-ink-soft">Nothing here yet.</p>}
        <ul className="grid gap-3">
          {shown.map((l) => (
            <li key={l.id}>
              <Link
                href={`/listings/${l.id}`}
                className="card flex flex-wrap items-center justify-between gap-3 px-5 py-4 transition hover:-translate-y-px hover:border-gold hover:shadow-[0_8px_24px_rgba(23,25,28,.06)]"
              >
                <div>
                  <p className="font-display text-2xl leading-tight">{l.address || "Untitled listing"}</p>
                  <p className="text-sm text-ink-soft">
                    {[l.client_name ? `For ${l.client_name}` : null, l.city_line, TEMPLATES.find((t) => t.id === l.template)?.name].filter(Boolean).join(" · ")}
                  </p>
                </div>
                <span
                  className={`rounded-full px-3 py-1 text-xs font-semibold ${
                    l.status === "done"
                      ? "bg-ok/15 text-ok"
                      : l.status === "failed"
                        ? "bg-danger/15 text-danger"
                        : l.status === "review"
                          ? "bg-gold-soft text-ink"
                          : "bg-line text-ink-soft"
                  }`}
                >
                  {STATUS_LABEL[l.status]}
                </span>
              </Link>
            </li>
          ))}
        </ul>
        </>
      )}
    </>
  );
}

/** A listing made only for the MLS (one unbranded video), kept apart from full video packs. */
function isMlsOnly(l: Listing) {
  return (l.post_to ?? []).length === 1 && l.post_to![0] === "mls";
}

function greeting(user: User) {
  const h = new Date().getHours();
  const part = h < 12 ? "Good morning" : h < 18 ? "Good afternoon" : "Good evening";
  const name = (user.user_metadata?.full_name as string | undefined)?.split(" ")[0];
  return name ? `${part}, ${name}` : part;
}

export default function DashboardPage() {
  return <AppShell>{(user) => <Listings user={user} />}</AppShell>;
}
