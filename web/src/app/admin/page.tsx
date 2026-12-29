"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { AppShell } from "@/components/AppShell";
import { api } from "@/lib/api";
import { supabase } from "@/lib/supabase";
import { AiEdit } from "@/components/AiEdit";
import { AgentLeads } from "@/components/AgentLeads";
import { CustomRequests } from "@/components/CustomRequests";
import type { User } from "@supabase/supabase-js";
import { STATUS_LABEL, type ListingStatus } from "@/lib/types";

type Row = {
  id: string; address: string; city: string | null; status: ListingStatus; paid_via: string | null; error: string | null;
  created_at: string; updated_at: string; email: string; name: string; account_type: string; realtor: string;
  photos: number; ready: number; failed: number; attempts: number; vertical: number; effects: number; videos: number; views: number;
  ai_cost: number; revenue: number; branding: boolean | null | "agent"; mine: boolean;
};
type Media = {
  address: string;
  videos: { kind: string; format: string; play: string | null; download: string | null }[];
  clips: { position: number; label: string; effect: string; play: string | null; download?: string | null; vertical: string | null }[];
};
const REEL: Record<string, string> = {
  host_preview: "Preview: you as the host", tour: "Full walkthrough", tour_headline: "Full walkthrough · with headline", teaser: "15-second teaser", just_listed: "Just Listed", price_reveal: "Guess the price",
  top_features: "Top features", build_up: "Built from the ground up", staged: "Virtually staged", open_house: "Open house",
};
const ORDER = Object.keys(REEL);

type Account = {
  id: string; email: string; name: string; company: string; label_name: string; label_company: string; phone: string; account_type: string; provider: string;
  plan: string; credits: number; created_at: string; last_sign_in_at: string | null; listings: number; finished: number;
};
type Data = {
  accounts?: Account[];
  totals: { users: number; photographers: number; subscribers: number; mrr: number; listings: number; revenue: number; ai_cost: number; problems: number; byStatus: Record<string, number> };
  rows: Row[];
};

const money = (n: number) => `$${n.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const when = (s: string) => new Date(s).toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
const TONE: Record<string, string> = {
  done: "bg-ok/15 text-ok", failed: "bg-danger/15 text-danger", review: "bg-gold-soft text-ink",
  generating: "bg-gold-soft text-gold-deep", rendering: "bg-gold-soft text-gold-deep", queued: "bg-line text-ink-soft", draft: "bg-line text-muted",
};

function Admin({ user }: { user: User }) {
  const [data, setData] = useState<Data | null>(null);
  const [error, setError] = useState("");
  const [filter, setFilter] = useState<string>("all");
  const [q, setQ] = useState("");
  const [open, setOpen] = useState<string | null>(null);
  const [tab, setTab] = useState<"listings" | "accounts" | "agent" | "custom" | "edit">(() => {
    const t = typeof window !== "undefined" ? new URLSearchParams(window.location.search).get("tab") : null;
    return t === "agent" || t === "custom" ? t : "listings";
  });
  const close = useCallback(() => setOpen(null), []);

  const load = () => api<Data>("/api/admin").then(setData).catch((e) => setError(e.message));
  const deliverTo = async (id: string, address: string, free = false) => {
    const email = window.prompt(`Deliver ${address || "this listing"} to which realtor's account? Enter the email they signed up with. ${free ? "This one is free: none of their videos will be used." : "One of their videos will be used."}`);
    if (!email) return;
    try {
      const r = await api<{ used: string; left: number }>("/api/admin", { deliver: { id, email, free } });
      window.alert(free ? `Delivered free to ${email}. Their video balance is unchanged (${r.left} left).` : `Delivered to ${email}. Used 1 ${r.used}; they have ${r.left} left.`);
      load();
    } catch (e) {
      setError((e as Error).message);
    }
  };
  const [demoCopied, setDemoCopied] = useState<string | null>(null);
  const copyDemo = async (id: string) => {
    try {
      const r = await api<{ url: string }>("/api/admin", { demoLink: id });
      try { await navigator.clipboard.writeText(r.url); } catch { window.prompt("Copy this demo link:", r.url); }
      setDemoCopied(id);
      setTimeout(() => setDemoCopied(null), 2500);
    } catch (e) {
      setError((e as Error).message);
    }
  };
  // a paid client's no-sign-in download links (landscape + vertical), shown under the listing to copy
  const [clientLinks, setClientLinks] = useState<Record<string, string>>({});
  const makeClientLinks = async (id: string) => {
    try {
      const r = await api<{ url: string }>("/api/admin", { downloadLink: id });
      setClientLinks((prev) => ({ ...prev, [id]: r.url }));
    } catch (e) {
      setError((e as Error).message);
    }
  };
  const setRealtor = (r: Row) => {
    const name = window.prompt(`Realtor for ${r.address}?`, r.realtor);
    if (name === null) return;
    api("/api/admin", { realtor: { id: r.id, name } }).then(load).catch((e) => setError(e.message));
  };
  const setBranding = (id: string, value: boolean | null | "agent") =>
    api("/api/admin", { branding: { id, value } }).then(load).catch((e) => setError(e.message));
  useEffect(() => {
    load();
    const t = setInterval(load, 30000);   // refresh every 30 s
    return () => clearInterval(t);
  }, []);

  const rows = useMemo(() => {
    if (!data) return [];
    const term = q.trim().toLowerCase();
    return data.rows.filter((r) =>
      (filter === "all" || (filter === "problems" ? r.status === "failed" || r.failed > 0 : r.status === filter)) &&
      (!term || `${r.address} ${r.city ?? ""} ${r.email} ${r.name} ${r.realtor}`.toLowerCase().includes(term)));
  }, [data, filter, q]);

  if (error) return <p className="text-sm text-danger">{error}</p>;
  if (!data) return <p className="text-sm text-ink-soft">Loading…</p>;
  const t = data.totals;
  const tiles = [
    ["Users", String(t.users), `${t.photographers} photographers`],
    ["Subscribers", String(t.subscribers), `${money(t.mrr)} / month`],
    ["Listings", String(t.listings), `${t.byStatus.done ?? 0} finished`],
    ["Revenue (est.)", money(t.revenue), "from listings"],
    ["AI cost (est.)", money(t.ai_cost), "fal.ai clips + edits"],
    ["Needs attention", String(t.problems), "failed listings or clips"],
  ];
  const chips = ["all", "problems", "draft", "queued", "generating", "review", "rendering", "done", "failed"];

  return (
    <div className="flex flex-col gap-8">
      <div>
        <p className="eyebrow">Owner view</p>
        <h1 className="mt-2 font-display text-5xl leading-none">Admin</h1>
        <p className="mt-2 text-sm text-ink-soft">Every customer listing, live. Refreshes every 30 seconds.</p>
      </div>
      <div className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-6">
        {tiles.map(([label, value, sub]) => (
          <div key={label} className="card p-4">
            <p className="text-xs font-semibold uppercase tracking-[0.14em] text-muted">{label}</p>
            <p className={`mt-1 text-2xl font-bold ${label === "Needs attention" && t.problems ? "text-danger" : ""}`}>{value}</p>
            <p className="text-xs text-ink-soft">{sub}</p>
          </div>
        ))}
      </div>
      <div className="flex gap-2" role="tablist">
        {(["listings", "accounts", "agent", "custom", "edit"] as const).map((k) => (
          <button key={k} role="tab" aria-selected={tab === k} onClick={() => setTab(k)}
            className={`rounded-full px-4 py-2 text-sm font-semibold ${tab === k ? "bg-ink text-white" : "bg-surface text-ink-soft ring-1 ring-line hover:text-ink"}`}>
            {k === "listings" ? `Listings · ${t.listings}` : k === "accounts" ? `Accounts · ${t.users}` : k === "agent" ? "Reply agent" : k === "custom" ? "Custom requests" : "AI photo edit"}
          </button>
        ))}
      </div>
      {tab === "edit" ? <AiEdit user={user} /> : tab === "custom" ? <CustomRequests /> : tab === "agent" ? <AgentLeads /> : tab === "accounts" ? <Accounts list={data.accounts ?? []} /> : <>
      <div className="flex flex-wrap items-center gap-2">
        {chips.map((c) => (
          <button key={c} onClick={() => setFilter(c)}
            className={`rounded-full px-3.5 py-2 text-sm font-medium ${filter === c ? "bg-ink text-white" : "bg-surface text-ink-soft ring-1 ring-line hover:text-ink"}`}>
            {c === "all" ? "All" : c === "problems" ? "Problems" : STATUS_LABEL[c as ListingStatus] ?? c}
            {c !== "all" && c !== "problems" && t.byStatus[c] ? ` · ${t.byStatus[c]}` : ""}
          </button>
        ))}
        <label className="ml-auto w-full sm:w-64">
          <span className="sr-only">Search listings</span>
          <input className="input" placeholder="Search address, email or realtor" value={q} onChange={(e) => setQ(e.target.value)} />
        </label>
      </div>
      <div className="card overflow-x-auto">
        <table className="w-full min-w-[860px] text-left text-sm">
          <thead className="border-b border-line text-xs uppercase tracking-[0.12em] text-muted">
            <tr>
              {["Listing", "Customer", "Status", "Clips", "Videos", "Paid", "AI cost", "Updated"].map((h) => (
                <th key={h} className="px-4 py-3 font-semibold">{h}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.id} className="border-b border-line align-top last:border-0">
                <td className="px-4 py-3">
                  <span className="block font-semibold">{r.address}</span>
                  <span className="block text-xs text-muted">{r.city}</span>
                  {r.error && <span className="mt-1 block max-w-xs text-xs text-danger">{r.error}</span>}
                  <label className="mt-1.5 flex items-center gap-1.5 text-xs text-muted">
                    Tourvo branding
                    <select className="rounded border border-line bg-surface px-1 py-0.5 text-xs text-ink"
                      value={r.branding === "agent" ? "agent" : r.branding === null ? "auto" : r.branding ? "on" : "off"}
                      onChange={(e) => setBranding(r.id, e.target.value === "auto" ? null : e.target.value === "agent" ? "agent" : e.target.value === "on")}>
                      <option value="auto">Auto ({r.mine ? "on" : "off"})</option>
                      <option value="on">On</option>
                      <option value="off">Off</option>
                      <option value="agent">Off, agent&apos;s logo in corner</option>
                    </select>
                  </label>
                  {r.status === "done" && (
                    <button type="button" className="mt-1.5 block text-xs font-semibold text-ink underline underline-offset-2"
                      title="Public sample anyone can watch: no sign-in, no downloads" onClick={() => copyDemo(r.id)}>
                      {demoCopied === r.id ? "Demo link copied" : "Copy demo link"}
                    </button>
                  )}
                  {r.status === "done" && (
                    <button type="button" className="mt-1.5 block text-xs font-semibold text-ink underline underline-offset-2"
                      title="Paid client: download the landscape and vertical videos, no sign-in" onClick={() => makeClientLinks(r.id)}>
                      Client download links
                    </button>
                  )}
                  {clientLinks[r.id] && (
                    <div className="mt-1.5 select-all break-all text-xs text-muted" data-client-links={r.id}>
                      <div>Landscape + vertical: {clientLinks[r.id]}</div>
                    </div>
                  )}
                  {r.mine && r.status === "done" && (
                    <button type="button" className="mt-1.5 block text-xs font-semibold text-ink underline underline-offset-2"
                      onClick={() => deliverTo(r.id, r.address)}>
                      Deliver to account
                    </button>
                  )}
                  {r.mine && r.status === "done" && (
                    <button type="button" className="mt-1 block text-xs font-semibold text-ink underline underline-offset-2"
                      onClick={() => deliverTo(r.id, r.address, true)}>
                      Deliver free
                    </button>
                  )}
                </td>
                <td className="px-4 py-3">
                  <span className="block">{r.name || "—"}</span>
                  <span className="block text-xs text-muted">{r.email}{r.account_type === "photographer" ? " · photographer" : ""}</span>
                  <button type="button" className="mt-1 block text-left text-xs" title="Realtor this listing belongs to" onClick={() => setRealtor(r)}>
                    {r.realtor ? <><span className="text-muted">Realtor: </span><span className="font-semibold">{r.realtor}</span></> : <span className="text-muted underline underline-offset-2">+ Add realtor</span>}
                  </button>
                </td>
                <td className="px-4 py-3">
                  <span className={`rounded-full px-2.5 py-1 text-xs font-semibold ${TONE[r.status] ?? "bg-line"}`}>{STATUS_LABEL[r.status] ?? r.status}</span>
                </td>
                <td className="px-4 py-3 text-xs">
                  {r.ready}/{r.photos} ready{r.failed ? <span className="text-danger"> · {r.failed} failed</span> : null}
                  <span className="block text-muted">{r.attempts} tries · {r.vertical} vertical · {r.effects} effects</span>
                </td>
                <td className="px-4 py-3">
                  {r.videos || r.ready ? (
                    <button className="btn-ghost whitespace-nowrap py-1.5" onClick={() => setOpen(r.id)}>
                      Watch{r.videos ? ` · ${r.videos}` : " clips"}
                    </button>
                  ) : "—"}
                  {r.views > 0 && <span className="mt-1 block text-xs text-muted">{r.views} link view{r.views === 1 ? "" : "s"}</span>}
                </td>
                <td className="px-4 py-3 text-xs">{r.paid_via ? `${r.paid_via}${r.revenue ? ` · ${money(r.revenue)}` : ""}` : "—"}</td>
                <td className="px-4 py-3">{money(r.ai_cost)}</td>
                <td className="px-4 py-3 text-xs text-muted">{when(r.updated_at)}</td>
              </tr>
            ))}
            {rows.length === 0 && (
              <tr><td colSpan={8} className="px-4 py-10 text-center text-sm text-ink-soft">No listings match.</td></tr>
            )}
          </tbody>
        </table>
      </div>
      {open && <Viewer listingId={open} onClose={close} />}
      <p className="text-xs text-muted">Costs are estimates from clip counts (about $0.35 per Kling clip). Check fal.ai billing for exact numbers.</p>
      </>}
    </div>
  );
}

/** Full-screen panel with a customer's finished videos and the AI clips behind them. */
function Viewer({ listingId, onClose }: { listingId: string; onClose: () => void }) {
  const [m, setM] = useState<Media | null>(null);
  const [err, setErr] = useState("");
  useEffect(() => {
    api<Media>("/api/admin", { listing: listingId }).then(setM).catch((e) => setErr(e.message));
    const esc = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", esc);
    return () => window.removeEventListener("keydown", esc);
  }, [listingId, onClose]);
  const videos = [...(m?.videos ?? [])].sort((a, b) => ORDER.indexOf(a.kind) - ORDER.indexOf(b.kind) || (a.format === "16:9" ? -1 : 1));
  return (
    <div className="fixed inset-0 z-50 overflow-y-auto bg-black/70 p-4 sm:p-8" onClick={onClose}>
      <div className="card mx-auto max-w-6xl p-5 sm:p-6" onClick={(e) => e.stopPropagation()}>
        <div className="mb-5 flex items-start justify-between gap-4">
          <div>
            <p className="eyebrow">Customer videos</p>
            <h2 className="mt-1 font-display text-3xl">{m?.address || "Loading…"}</h2>
          </div>
          <button className="btn-ghost" onClick={onClose}>Close</button>
        </div>
        {err && <p className="text-sm text-danger">{err}</p>}
        {m && !videos.length && <p className="text-sm text-ink-soft">No finished videos yet.</p>}
        <div className="grid gap-6 sm:grid-cols-2 lg:grid-cols-4">
          {videos.map((v, i) => (
            <div key={i} className={v.format === "16:9" ? "sm:col-span-2" : ""}>
              {v.play && (
                <video src={v.play} controls playsInline preload="metadata"
                  className={`w-full rounded-xl bg-black ${v.format === "9:16" ? "aspect-[9/16]" : "aspect-video"}`} />
              )}
              <div className="mt-2 flex items-center justify-between gap-2 text-sm">
                <span>
                  <span className="block font-semibold">{REEL[v.kind] ?? v.kind}</span>
                  <span className="block text-xs text-muted">{v.format === "9:16" ? "Vertical" : "16:9"}</span>
                </span>
                {v.download && <a href={v.download} className="btn-ghost py-1.5">Download</a>}
              </div>
            </div>
          ))}
        </div>
        {!!m?.clips.length && (
          <details className="mt-8">
            <summary className="cursor-pointer text-sm font-semibold">AI clips ({m.clips.length}), in play order</summary>
            <div className="mt-4 grid grid-cols-2 gap-4 sm:grid-cols-3 lg:grid-cols-5">
              {m.clips.map((c) => (
                <div key={c.position}>
                  {c.play && <video src={c.play} muted loop playsInline controls preload="metadata" className="aspect-video w-full rounded-lg bg-black" />}
                  <span className="mt-1 block text-xs text-ink-soft">
                    #{c.position + 1} {c.label || (c.position === 0 ? "Opening" : "Unlabeled")}
                    {c.effect && c.effect !== "none" ? ` · ${c.effect}` : ""}
                  </span>
                  {c.download && <a href={c.download} className="text-xs font-semibold underline underline-offset-2">Download clip</a>}
                </div>
              ))}
            </div>
          </details>
        )}
      </div>
    </div>
  );
}

/** Every account that has signed up, newest first: who they are, how they signed in, and how far they've gotten. */
function Accounts({ list: initial }: { list: Account[] }) {
  const [list, setList] = useState(initial);
  const [q, setQ] = useState("");
  const [editing, setEditing] = useState<string | null>(null);
  const [form, setForm] = useState({ name: "", company: "" });
  const [saving, setSaving] = useState(false);
  const [saveErr, setSaveErr] = useState("");
  const term = q.trim().toLowerCase();
  const shown = list.filter((a) => !term || `${a.name} ${a.email} ${a.company} ${a.label_name} ${a.label_company} ${a.phone}`.toLowerCase().includes(term));
  const startEdit = (a: Account) => {
    setEditing(a.id); setSaveErr("");
    setForm({ name: a.label_name || a.name, company: a.label_company || a.company });
  };
  const save = async (id: string) => {
    setSaving(true); setSaveErr("");
    try {
      await api("/api/admin", { label: { id, name: form.name, company: form.company } });
      setList((all) => all.map((a) => (a.id === id ? { ...a, label_name: form.name.trim(), label_company: form.company.trim() } : a)));
      setEditing(null);
    } catch (e) { setSaveErr((e as Error).message); }
    setSaving(false);
  };
  const day = (s: string | null) => (s ? new Date(s).toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" }) : "Never");
  return (
    <>
      <div className="flex flex-wrap gap-3"><FreeMonthEmail list={list} /><OutsideMls /></div>
      <label className="w-full sm:w-64">
        <span className="sr-only">Search accounts</span>
        <input className="input" placeholder="Search name, email or company" value={q} onChange={(e) => setQ(e.target.value)} />
      </label>
      <div className="card overflow-x-auto">
        <table className="w-full min-w-[860px] text-left text-sm">
          <thead className="border-b border-line text-xs uppercase tracking-[0.12em] text-muted">
            <tr>
              {["Account", "Company", "Signed up", "Last sign-in", "Listings", "Plan"].map((h) => (
                <th key={h} className="px-4 py-3 font-semibold">{h}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {shown.map((a) => (
              <tr key={a.id} className="border-b border-line align-top last:border-0">
                {editing === a.id ? (
                  <td className="px-4 py-3" colSpan={2}>
                    <span className="block text-xs text-muted">{a.email}</span>
                    <div className="mt-2 flex flex-wrap items-center gap-2">
                      <input className="input !w-44" placeholder="Name" value={form.name} autoFocus
                        onChange={(e) => setForm((f) => ({ ...f, name: e.target.value }))}
                        onKeyDown={(e) => { if (e.key === "Enter") save(a.id); if (e.key === "Escape") setEditing(null); }} />
                      <input className="input !w-52" placeholder="Company / brokerage" value={form.company}
                        onChange={(e) => setForm((f) => ({ ...f, company: e.target.value }))}
                        onKeyDown={(e) => { if (e.key === "Enter") save(a.id); if (e.key === "Escape") setEditing(null); }} />
                      <button type="button" className="btn-gold !py-2 px-4 text-sm" disabled={saving} onClick={() => save(a.id)}>{saving ? "Saving…" : "Save"}</button>
                      <button type="button" className="text-sm underline" onClick={() => setEditing(null)}>Cancel</button>
                    </div>
                    <span className="mt-1 block text-xs text-muted">Only you see this. It doesn&apos;t change their profile or the branding on their videos.</span>
                    {saveErr && <span className="mt-1 block text-xs text-danger">{saveErr}</span>}
                  </td>
                ) : (
                  <>
                    <td className="px-4 py-3">
                      <span className="block font-semibold">
                        {a.label_name || a.name || "No name yet"}
                        <button type="button" className="ml-2 text-xs font-normal text-muted underline" onClick={() => startEdit(a)}>Edit</button>
                      </span>
                      {a.label_name && a.name && a.name !== a.label_name && <span className="block text-xs text-muted">Profile: {a.name}</span>}
                      <span className="block text-xs text-muted">
                        {a.email}{a.provider === "google" ? " · Google" : ""}{a.account_type === "photographer" ? " · photographer" : ""}
                      </span>
                    </td>
                    <td className="px-4 py-3">
                      <span className="block">{a.label_company || a.company || "—"}</span>
                      {a.label_company && a.company && a.company !== a.label_company && <span className="block text-xs text-muted">Profile: {a.company}</span>}
                      {a.phone && <span className="block text-xs text-muted">{a.phone}</span>}
                    </td>
                  </>
                )}
                <td className="px-4 py-3 text-xs">{day(a.created_at)}</td>
                <td className="px-4 py-3 text-xs text-muted">{day(a.last_sign_in_at)}</td>
                <td className="px-4 py-3 text-xs">{a.listings ? `${a.listings} · ${a.finished} finished` : <span className="text-muted">None yet</span>}</td>
                <td className="px-4 py-3 text-xs">{a.plan || <span className="text-muted">No plan</span>}{a.credits ? ` · ${a.credits} credits` : ""}</td>
              </tr>
            ))}
            {shown.length === 0 && (
              <tr><td colSpan={6} className="px-4 py-10 text-center text-sm text-ink-soft">No accounts match.</td></tr>
            )}
          </tbody>
        </table>
      </div>
    </>
  );
}

/** Get an MLS link for an unbranded video made outside Tourvo. */
function OutsideMls() {
  const [open, setOpen] = useState(false);
  const [address, setAddress] = useState("");
  const [city, setCity] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [busy, setBusy] = useState("");
  const [msg, setMsg] = useState("");
  const [url, setUrl] = useState("");
  const go = async () => {
    if (!file || !address.trim()) return;
    setMsg(""); setUrl("");
    try {
      setBusy("Uploading video…");
      const slot = await api<{ path: string; token: string }>("/api/admin", { mlsUpload: { prepare: true } });
      const up = await supabase().storage.from("videos").uploadToSignedUrl(slot.path, slot.token, file, { contentType: "video/mp4" });
      if (up.error) throw new Error(up.error.message);
      setBusy("Making the link…");
      const r = await api<{ url: string }>("/api/admin", { mlsUpload: { path: slot.path, address, city_line: city } });
      setUrl(r.url); setAddress(""); setCity(""); setFile(null);
    } catch (e) { setMsg((e as Error).message); }
    setBusy("");
  };
  if (!open) return <button type="button" className="btn-ghost" onClick={() => setOpen(true)}>MLS link for an outside video</button>;
  return (
    <div className="card w-full p-5">
      <h3 className="font-semibold">MLS link for a video made outside Tourvo</h3>
      <p className="mt-1 text-sm text-ink-soft">
        Upload the <b>unbranded</b> version: no agent name, photo, phone, logo or brokerage anywhere in the video, or NTREIS can pull it.
        The link plays it on mls.gettourvo.com with just the address.
      </p>
      <div className="mt-4 grid gap-3 sm:grid-cols-2">
        <input className="input" placeholder="Address (123 Oak St)" value={address} onChange={(e) => setAddress(e.target.value)} />
        <input className="input" placeholder="City, state, zip" value={city} onChange={(e) => setCity(e.target.value)} />
      </div>
      <input type="file" accept="video/mp4" className="mt-3 block text-sm" onChange={(e) => setFile(e.target.files?.[0] ?? null)} />
      <button type="button" className="btn-gold mt-4 px-5" disabled={!!busy || !file || !address.trim()} onClick={go}>{busy || "Make MLS link"}</button>
      {url && (
        <p className="mt-3 break-all text-sm">
          MLS link: <a href={url} target="_blank" rel="noopener" className="font-semibold underline">{url}</a>{" "}
          <button type="button" className="underline" onClick={() => navigator.clipboard.writeText(url)}>Copy</button>
        </p>
      )}
      {msg && <p className="mt-3 text-sm text-danger">{msg}</p>}
    </div>
  );
}

/** Send the "first month is on me" email from info@gettourvo.com to accounts without a plan. */
function FreeMonthEmail({ list }: { list: Account[] }) {
  const people = list.filter((a) => !a.plan || a.plan === "none");
  const [open, setOpen] = useState(false);
  const [pick, setPick] = useState<Set<string>>(() => new Set(people.map((a) => a.email.toLowerCase())));
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState("");
  const go = async (test: boolean) => {
    if (!test && !window.confirm(`Email the free-month offer to ${pick.size} account${pick.size === 1 ? "" : "s"} from info@gettourvo.com?`)) return;
    setBusy(true); setMsg("");
    try {
      const r = await api<{ sent: string[]; skipped: string[]; failed: string[] }>("/api/admin", { campaign: { kind: "free-month", emails: [...pick], test } });
      setMsg(test ? `Test sent to ${r.sent[0]}. Check your inbox.` :
        `Sent ${r.sent.length}.` + (r.skipped.length ? ` Skipped ${r.skipped.length} (already on a plan or used their intro offer): ${r.skipped.join(", ")}.` : "") + (r.failed.length ? ` Failed: ${r.failed.join("; ")}` : ""));
    } catch (e) { setMsg((e as Error).message); }
    setBusy(false);
  };
  if (!open) return <button type="button" className="btn-ghost self-start" onClick={() => setOpen(true)}>Email 2nd-month-free offer</button>;
  return (
    <div className="card w-full p-5">
      <div className="flex items-center justify-between gap-3">
        <h3 className="font-semibold">Second month free email</h3>
        <a className="text-sm underline underline-offset-4" href="/email/free-month-preview.html" target="_blank" rel="noopener">Preview email</a>
      </div>
      <p className="mt-1 text-sm text-ink-soft">From info@gettourvo.com, one email per person. Accounts already on a plan or that used their intro offer are skipped automatically.</p>
      <div className="mt-4 grid gap-1.5 sm:grid-cols-2">
        {people.map((a) => {
          const e = a.email.toLowerCase();
          return (
            <label key={a.id} className="flex items-center gap-2 text-sm">
              <input type="checkbox" checked={pick.has(e)} onChange={() => setPick((p) => { const n = new Set(p); if (n.has(e)) n.delete(e); else n.add(e); return n; })} />
              <span>{a.email}{a.name ? <span className="text-muted"> · {a.name}</span> : null}</span>
            </label>
          );
        })}
      </div>
      <div className="mt-4 flex flex-wrap gap-3">
        <button type="button" className="btn-ghost" disabled={busy} onClick={() => go(true)}>Send me a test</button>
        <button type="button" className="btn-gold px-5" disabled={busy || !pick.size} onClick={() => go(false)}>{busy ? "Sending…" : `Send to ${pick.size}`}</button>
      </div>
      {msg && <p className="mt-3 text-sm text-ink-soft">{msg}</p>}
    </div>
  );
}

export default function AdminPage() {
  return <AppShell>{(user) => <Admin user={user} />}</AppShell>;
}
