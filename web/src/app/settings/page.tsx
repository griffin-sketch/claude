"use client";

import { svgToPng } from "@/lib/svgToPng";
import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import type { User } from "@supabase/supabase-js";
import { AppShell } from "@/components/AppShell";
import { fileExt, signedUrl, supabase } from "@/lib/supabase";
import type { Profile } from "@/lib/types";

const BRANDING_SKIP_KEY = "tourvo_branding_skip_";

function Branding({ user }: { user: User }) {
  const router = useRouter();
  const [p, setP] = useState<Profile | null>(null);
  // a new account lands here first (see the dashboard), before making its first video
  // (rendered only after sign-in, in the browser, so window is there)
  const [welcome] = useState(() => typeof window !== "undefined" && new URLSearchParams(window.location.search).get("welcome") === "1");
  const [previews, setPreviews] = useState<{ headshot?: string; logo?: string }>({});
  const [saving, setSaving] = useState(false);
  const [note, setNote] = useState("");

  useEffect(() => {
    supabase()
      .from("profiles")
      .select("*")
      .eq("id", user.id)
      .single()
      .then(async ({ data }) => {
        const prof = (data as Profile) ?? ({ id: user.id } as Profile);
        setP(prof);
        setPreviews({
          headshot: prof.headshot_path ? (await signedUrl("branding", prof.headshot_path)) ?? undefined : undefined,
          logo: prof.logo_path ? (await signedUrl("branding", prof.logo_path)) ?? undefined : undefined,
        });
      });
  }, [user.id]);

  if (!p) return <p className="text-sm text-ink-soft">Loading…</p>;

  const set = (k: keyof Profile) => (e: React.ChangeEvent<HTMLInputElement>) => setP({ ...p, [k]: e.target.value });

  async function upload(kind: "headshot" | "logo", file: File) {
    file = await svgToPng(file);
    const path = `${user.id}/${kind}-${crypto.randomUUID()}.${fileExt(file.name)}`;
    const { error } = await supabase().storage.from("branding").upload(path, file, { upsert: true });
    if (error) {
      setNote(error.message);
      return;
    }
    const col = kind === "headshot" ? "headshot_path" : "logo_path";
    await supabase().from("profiles").update({ [col]: path }).eq("id", user.id);
    setP((prev) => (prev ? { ...prev, [col]: path } : prev));
    setPreviews((prev) => ({ ...prev, [kind]: URL.createObjectURL(file) }));
  }

  async function remove(kind: "headshot" | "logo") {
    const col = kind === "headshot" ? "headshot_path" : "logo_path";
    const { error } = await supabase().from("profiles").update({ [col]: null }).eq("id", user.id);
    if (error) return setNote(error.message);
    setP((prev) => (prev ? { ...prev, [col]: null } : prev));
    setPreviews((prev) => ({ ...prev, [kind]: "" }));
    setNote(`${kind === "logo" ? "Logo" : "Headshot"} removed. Your next videos won't show it.`);
  }

  async function save(e: React.FormEvent) {
    e.preventDefault();
    if (!p) return;
    setSaving(true);
    const { error } = await supabase()
      .from("profiles")
      .update({ full_name: p.full_name, title: p.title, brokerage: p.brokerage, phone: p.phone, email: p.email, account_type: p.account_type ?? "agent", company: p.company })
      .eq("id", user.id);
    setSaving(false);
    setNote(error ? error.message : "Saved. Your next videos will use this.");
    if (!error && welcome) router.push("/dashboard");
  }

  function skip() {
    try { localStorage.setItem(BRANDING_SKIP_KEY + user.id, "1"); } catch { /* fine */ }
    router.push("/dashboard");
  }

  return (
    <div className="max-w-2xl">
      {welcome ? (
        <>
          <p className="eyebrow">Welcome to Tourvo · Step 1 of 2</p>
          <h1 className="mt-2 font-display text-4xl">First, add your branding</h1>
          <p className="mb-6 text-sm text-ink-soft">
            Your name, brokerage, phone and logo go on the closing card of every video, so buyers know who to call.
            Takes about a minute. Next you&apos;ll make your first video.
          </p>
        </>
      ) : (
        <>
          <h1 className="font-display text-4xl">Your branding</h1>
          <p className="mb-6 text-sm text-ink-soft">This goes on the closing card of every video.</p>
        </>
      )}
      <form onSubmit={save} className="card space-y-5 p-6">
        <fieldset>
          <legend className="label">I am a…</legend>
          <div className="grid gap-2 sm:grid-cols-2">
            {([
              ["agent", "Real estate agent", "Videos for my own listings, with my branding."],
              ["photographer", "Photographer or media company", "Videos I deliver to agent clients, with their branding or none."],
            ] as const).map(([v, t, d]) => (
              <label
                key={v}
                className={`cursor-pointer rounded-xl border-2 p-3 ${(p.account_type ?? "agent") === v ? "border-gold bg-gold-soft" : "border-line"}`}
              >
                <input
                  type="radio"
                  name="account_type"
                  className="sr-only"
                  checked={(p.account_type ?? "agent") === v}
                  onChange={() => setP({ ...p, account_type: v })}
                />
                <span className="block text-sm font-semibold">{t}</span>
                <span className="block text-xs text-ink-soft">{d}</span>
              </label>
            ))}
          </div>
        </fieldset>
        {p.account_type === "photographer" && (
          <div>
            <label className="label" htmlFor="company">Business name</label>
            <input id="company" className="input" value={p.company ?? ""} onChange={set("company")} placeholder="Lone Star Listing Media" />
            <p className="mt-1 text-xs text-ink-soft">Shown on the delivery page you send clients.</p>
          </div>
        )}
        <div className="grid gap-4 sm:grid-cols-2">
          <div>
            <label className="label" htmlFor="name">Name</label>
            <input id="name" className="input" value={p.full_name ?? ""} onChange={set("full_name")} placeholder="Jordan Ellis" />
          </div>
          <div>
            <label className="label" htmlFor="title">Title (optional)</label>
            <input id="title" className="input" value={p.title ?? ""} onChange={set("title")} placeholder="REALTOR®" />
          </div>
          <div>
            <label className="label" htmlFor="brokerage">Brokerage or team</label>
            <input id="brokerage" className="input" value={p.brokerage ?? ""} onChange={set("brokerage")} />
          </div>
          <div>
            <label className="label" htmlFor="phone">Phone</label>
            <input id="phone" className="input" value={p.phone ?? ""} onChange={set("phone")} placeholder="(512) 555-0142" />
          </div>
        </div>
        <div className="grid gap-4 sm:grid-cols-2">
          {(["headshot", "logo"] as const).map((kind) => (
            <div key={kind}>
              <span className="label">{kind === "headshot" ? "Headshot" : "Logo (PNG with transparency is best)"}</span>
              <div className="flex items-center gap-3">
                <div
                  className={`flex h-20 w-20 items-center justify-center overflow-hidden border border-line bg-bg ${
                    kind === "headshot" ? "rounded-full" : "rounded-lg"
                  }`}
                >
                  {previews[kind] ? (
                    <img src={previews[kind]} alt="" className="h-full w-full object-contain" />
                  ) : (
                    <span className="text-xs text-ink-soft">None</span>
                  )}
                </div>
                <label className="btn-ghost cursor-pointer">
                  Upload
                  <input
                    type="file"
                    accept="image/*"
                    className="hidden"
                    onChange={(e) => e.target.files?.[0] && upload(kind, e.target.files[0])}
                  />
                </label>
                {previews[kind] && (
                  <button type="button" className="text-sm text-ink-soft underline underline-offset-4" onClick={() => remove(kind)}>
                    Remove
                  </button>
                )}
              </div>
            </div>
          ))}
        </div>
        <div className="flex items-center gap-3">
          <button className="btn-primary" disabled={saving}>
            {saving ? "Saving…" : welcome ? "Save and make my first video" : "Save branding"}
          </button>
          {welcome && (
            <button type="button" onClick={skip} className="text-sm text-ink-soft underline underline-offset-4">Skip for now</button>
          )}
          {note && <span className="text-sm text-ink-soft">{note}</span>}
        </div>
      </form>
    </div>
  );
}

export default function SettingsPage() {
  return <AppShell>{(user) => <Branding user={user} />}</AppShell>;
}
