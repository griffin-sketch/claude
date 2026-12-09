"use client";

import { useCallback, useEffect, useState } from "react";
import { supabase } from "@/lib/supabase";

type Req = {
  id: string; created_at: string; name: string; phone: string | null; email: string | null; listing: string;
  length: string; price: number; festive: boolean; notes: string | null; status: "new" | "contacted" | "done" | "dismissed";
};
const TONE: Record<Req["status"], string> = {
  new: "bg-gold text-white", contacted: "bg-gold-soft text-gold-deep", done: "bg-ok/15 text-ok", dismissed: "bg-line text-muted",
};
const when = (s: string) => new Date(s).toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });

async function call(method: "GET" | "PATCH", body?: unknown) {
  const { data } = await supabase().auth.getSession();
  const res = await fetch("/api/custom", {
    method,
    headers: { Authorization: `Bearer ${data.session?.access_token ?? ""}`, ...(body ? { "Content-Type": "application/json" } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(json.error || `Request failed (${res.status})`);
  return json;
}

/** Owner's list of custom video requests from gettourvo.com/custom. */
export function CustomRequests() {
  const [list, setList] = useState<Req[] | null>(null);
  const [error, setError] = useState("");
  const load = useCallback(() => call("GET").then((j) => setList(j.requests)).catch((e) => setError(e.message)), []);
  useEffect(() => { load(); }, [load]);
  const mark = (id: string, status: Req["status"]) => call("PATCH", { id, status }).then(load).catch((e) => setError(e.message));

  if (error) return <p className="text-sm text-danger">{error}</p>;
  if (!list) return <p className="text-sm text-muted">Loading…</p>;
  if (!list.length) return <p className="text-sm text-muted">No custom video requests yet. The form is at gettourvo.com/custom.</p>;
  return (
    <ul className="space-y-3">
      {list.map((r) => (
        <li key={r.id} className="card p-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="min-w-0 font-semibold">{r.name} · {r.length} · ${r.price}{r.festive ? " · Holiday look" : ""}</p>
            <span className={`rounded-full px-2.5 py-0.5 text-xs font-semibold ${TONE[r.status]}`}>{r.status}</span>
          </div>
          <p className="mt-1 break-words text-sm">{r.listing}</p>
          <p className="mt-1 text-sm text-ink-soft">
            {[r.phone && <a key="p" href={`sms:${r.phone}`} className="underline underline-offset-2">{r.phone}</a>,
              r.email && <a key="e" href={`mailto:${r.email}`} className="underline underline-offset-2">{r.email}</a>]
              .filter(Boolean).flatMap((x, i) => (i ? [" · ", x] : [x]))}
          </p>
          {r.notes && <p className="mt-2 whitespace-pre-wrap break-words rounded-xl bg-bg p-3 text-sm">{r.notes}</p>}
          <div className="mt-3 flex flex-wrap items-center gap-2 text-sm">
            <span className="text-xs text-muted">{when(r.created_at)}</span>
            {(["contacted", "done", "dismissed"] as const).filter((s) => s !== r.status).map((s) => (
              <button key={s} className="btn-ghost min-h-9 py-1" onClick={() => mark(r.id, s)}>
                {s === "contacted" ? "Mark contacted" : s === "done" ? "Mark done" : "Dismiss"}
              </button>
            ))}
          </div>
        </li>
      ))}
    </ul>
  );
}
