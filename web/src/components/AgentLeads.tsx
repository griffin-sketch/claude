"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { api } from "@/lib/api";
import { supabase } from "@/lib/supabase";

type Entry = { at: string; kind: string; body: string };
type Lead = {
  id: string; name: string; company: string; address: string; city_line: string; state: string; link: string | null;
  listing_id: string | null; draft: string | null; note: string | null; updated_at: string; log: Entry[];
};

const STATE: Record<string, { label: string; tone: string }> = {
  ready: { label: "Ready to send", tone: "bg-gold text-white" },
  needs_you: { label: "Needs you", tone: "bg-danger/15 text-danger" },
  new: { label: "New reply", tone: "bg-line text-ink-soft" },
  asked_link: { label: "Asked for link", tone: "bg-line text-ink-soft" },
  queued: { label: "Waiting (daily limit)", tone: "bg-gold-soft text-ink" },
  needs_photos: { label: "Needs photos", tone: "bg-danger/15 text-danger" },
  making: { label: "Making the pack", tone: "bg-gold-soft text-gold-deep" },
  sent: { label: "Sent", tone: "bg-ok/15 text-ok" },
  declined: { label: "Said no", tone: "bg-line text-muted" },
  stopped: { label: "Opted out", tone: "bg-line text-muted" },
};
const ORDER = ["ready", "needs_photos", "needs_you", "making", "queued", "asked_link", "new", "sent", "declined", "stopped"];
const when = (s: string) => new Date(s).toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });

/** The owner's page for the reply agent: what it's doing, and the packs waiting for his OK. */
export function AgentLeads() {
  const [leads, setLeads] = useState<Lead[] | null>(null);
  const [on, setOn] = useState(true);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [edits, setEdits] = useState<Record<string, string>>({});
  const [links, setLinks] = useState<Record<string, string>>({});

  const load = useCallback(async () => {
    const { data } = await supabase().auth.getSession();
    const res = await fetch("/api/agent/leads", { headers: { Authorization: `Bearer ${data.session?.access_token ?? ""}` } });
    const j = (await res.json().catch(() => ({}))) as { leads?: Lead[]; on?: boolean; error?: string };
    if (!res.ok) { setError(j.error || "Couldn't load the agent."); return; }
    setOn(!!j.on);
    setLeads((j.leads ?? []).sort((a, b) => ORDER.indexOf(a.state) - ORDER.indexOf(b.state)));
  }, []);
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- initial data fetch
    load();
    const t = setInterval(load, 30_000);
    return () => clearInterval(t);
  }, [load]);

  async function act(id: string, body: Record<string, string>) {
    setBusy(id);
    setError("");
    try {
      await api("/api/agent/leads", { id, ...body });
      await load();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(null);
    }
  }

  if (!leads) return <p className="text-sm text-ink-soft">{error || "Loading…"}</p>;
  return (
    <div className="space-y-3">
      {!on && (
        <p className="rounded-xl bg-gold-soft p-3 text-sm">The agent is off. It starts answering once AGENT_ENABLED is set to 1 in Vercel.</p>
      )}
      {error && <p className="text-sm text-danger">{error}</p>}
      {leads.length === 0 && <p className="text-sm text-ink-soft">No replies yet. When a realtor answers an outreach text, they show up here.</p>}
      {leads.map((l) => {
        const st = STATE[l.state] ?? { label: l.state, tone: "bg-line text-ink-soft" };
        return (
          <details key={l.id} className="card p-4" open={["ready", "needs_you", "needs_photos"].includes(l.state)}>
            <summary className="flex cursor-pointer flex-wrap items-center justify-between gap-2">
              <span>
                <b>{l.name || "Unknown realtor"}</b>
                <span className="text-sm text-ink-soft">{[l.company, l.address].filter(Boolean).map((x) => ` · ${x}`).join("")}</span>
              </span>
              <span className="flex items-center gap-2 text-xs">
                <span className="text-muted">{when(l.updated_at)}</span>
                <span className={`rounded-full px-2.5 py-1 font-semibold ${st.tone}`}>{st.label}</span>
              </span>
            </summary>
            <div className="mt-3 space-y-3 text-sm">
              {l.note && <p className="text-ink-soft">Note: {l.note}</p>}
              <ul className="space-y-1.5">
                {l.log.map((e, i) => (
                  <li key={i} className={e.kind === "in" ? "" : e.kind === "out" ? "text-gold-deep" : "text-muted"}>
                    <span className="text-xs text-muted">{when(e.at)} · {e.kind === "in" ? "Them" : e.kind === "out" ? "Agent" : "Note"}:</span>{" "}
                    {e.kind === "made" ? `started a pack for ${e.body}` : e.body}
                  </li>
                ))}
              </ul>
              {l.listing_id && (
                <Link href={`/listings/${l.listing_id}`} className="inline-block font-semibold underline underline-offset-4">Open the listing</Link>
              )}
              {l.state === "needs_photos" && l.link && (
                <p className="rounded-xl bg-gold-soft p-3">
                  Open <a href={l.link} target="_blank" rel="noreferrer" className="font-semibold underline">their listing</a>, click{" "}
                  <b>Send to Tourvo</b>, and import into <b>{l.address}</b>. The pack starts by itself once the photos are in.
                </p>
              )}
              {l.state === "ready" && (
                <div className="space-y-2">
                  <textarea
                    className="input min-h-24 w-full"
                    value={edits[l.id] ?? l.draft ?? ""}
                    onChange={(e) => setEdits({ ...edits, [l.id]: e.target.value })}
                  />
                  <button className="btn-gold" disabled={busy === l.id} onClick={() => act(l.id, { action: "approve", text: edits[l.id] ?? l.draft ?? "" })}>
                    {busy === l.id ? "Sending…" : "Approve and text it"}
                  </button>
                </div>
              )}
              {l.state === "needs_you" && (
                <div className="flex flex-wrap items-center gap-2">
                  <input
                    className="input min-w-64 flex-1"
                    placeholder="Listing link to try again"
                    value={links[l.id] ?? l.link ?? ""}
                    onChange={(e) => setLinks({ ...links, [l.id]: e.target.value })}
                  />
                  <button className="btn-ghost" disabled={busy === l.id} onClick={() => act(l.id, { action: "retry", link: links[l.id] ?? l.link ?? "" })}>
                    {busy === l.id ? "Starting…" : "Make the pack from this link"}
                  </button>
                </div>
              )}
              {!["sent", "declined", "stopped"].includes(l.state) && !(l.state === "needs_you" && l.note === "you're handling it") && (
                <button className="text-xs text-muted underline" disabled={busy === l.id} onClick={() => act(l.id, { action: "handled" })}>
                  I&apos;ll handle this one myself
                </button>
              )}
            </div>
          </details>
        );
      })}
    </div>
  );
}
