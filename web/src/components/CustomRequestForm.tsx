"use client";

import { useState } from "react";
import { CUSTOM_TIERS } from "@/lib/custom";

/** Order form for a custom video. No account: Griffin texts them back, makes it, and invoices once they like it. */
export function CustomRequestForm() {
  const [length, setLength] = useState<string>("60");
  const [state, setState] = useState<"idle" | "sending" | "sent">("idle");
  const [error, setError] = useState("");

  async function submit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    setState("sending"); setError("");
    const res = await fetch("/api/custom", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        name: f.get("name"), phone: f.get("phone"), email: f.get("email"), listing: f.get("listing"),
        notes: f.get("notes"), festive: f.get("festive") === "on", length, company_site: f.get("company_site"),
      }),
    }).catch(() => null);
    const out = await res?.json().catch(() => null);
    if (!res?.ok) { setState("idle"); setError(out?.error || "That didn't go through. Please try again, or text 786-686-3226."); return; }
    setState("sent");
  }

  if (state === "sent") {
    return (
      <div className="card p-6 text-center sm:p-8">
        <p className="font-display text-3xl">Got it, thank you!</p>
        <p className="mt-2 text-ink-soft">I&apos;ll text you shortly to confirm the details, then get started. You&apos;ll see the video before you pay anything.</p>
      </div>
    );
  }

  return (
    <form onSubmit={submit} className="card grid gap-4 p-5 sm:grid-cols-2 sm:p-8">
      <div className="sm:col-span-2">
        <span className="label">Length</span>
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
          {CUSTOM_TIERS.map((t) => (
            <button key={t.id} type="button" onClick={() => setLength(t.id)}
              className={`rounded-xl border px-3 py-2.5 text-left transition ${length === t.id ? "border-ink bg-white" : "border-line bg-surface hover:border-ink/40"}`}>
              <span className="block text-sm font-semibold">{t.length}</span>
              <span className="block text-sm text-ink-soft">${t.price}</span>
            </button>
          ))}
        </div>
      </div>
      <label className="block">
        <span className="label">Your name</span>
        <input name="name" className="input" autoComplete="name" required />
      </label>
      <label className="block">
        <span className="label">Mobile number</span>
        <input name="phone" className="input" type="tel" autoComplete="tel" placeholder="So I can text you" />
      </label>
      <label className="block sm:col-span-2">
        <span className="label">Email</span>
        <input name="email" className="input" type="email" autoComplete="email" />
      </label>
      <label className="block sm:col-span-2">
        <span className="label">The listing</span>
        <input name="listing" className="input" required placeholder="Address, or a link to the listing or photos" />
      </label>
      <label className="block sm:col-span-2">
        <span className="label">Anything I should know (optional)</span>
        <textarea name="notes" className="input min-h-24" placeholder="Rooms to feature, music you like, text you want on the video, deadlines..." />
      </label>
      <label className="flex items-center gap-2 text-sm sm:col-span-2">
        <input type="checkbox" name="festive" className="h-4 w-4 accent-[var(--accent)]" />
        Give it the holiday look (decorated rooms, festive music)
      </label>
      <input name="company_site" tabIndex={-1} autoComplete="off" className="hidden" aria-hidden="true" />
      {error && <p className="text-sm text-danger sm:col-span-2">{error}</p>}
      <div className="flex flex-wrap items-center gap-3 sm:col-span-2">
        <button className="btn-gold min-h-12 px-7 text-base" disabled={state === "sending"}>
          {state === "sending" ? "Sending…" : "Request my video"}
        </button>
        <span className="text-sm text-muted">No payment now. You pay once you&apos;ve seen it and you&apos;re happy.</span>
      </div>
    </form>
  );
}
