import { admin, fail, HttpError, isAdmin, requireUser, demoKey, downloadKey } from "@/lib/server";
import { freeMonthEmail } from "@/lib/emails/freeMonth";
import { EXTRA_VIDEO_PRICE, grant, isInterval, isPlan, perMonth, PLANS } from "@/lib/plans";

/** Rough value of one plan video, and a plan's monthly revenue, for the owner's dashboard. */
function planValue(plan?: string | null, interval?: string | null) {
  if (isPlan(plan) && isInterval(interval)) return { perVideo: PLANS[plan].price[interval] / grant(plan, interval).videos, monthly: perMonth(plan, interval) };
  if (plan === "monthly") return { perVideo: 80 / 3, monthly: 80 };
  return { perVideo: 0, monthly: 0 };
}

const CLIP = 0.35;   // Kling 2.5 Turbo Pro, 5 s
const EDIT = 0.04;   // AI photo edit / expansion

/** Everything the owner needs on one screen: every listing, its status, problems, revenue and AI cost. */
export const maxDuration = 120;

export async function POST(request: Request) {
  try {
    const user = await requireUser(request);
    if (!isAdmin(user)) throw new HttpError(403, "Admins only.");
    const body = await request.json().catch(() => ({}));
    if (body?.ping) return Response.json({ ok: true });
    const db = admin();
    if (typeof body?.listing === "string") return Response.json(await media(db, body.listing));

    // Hand a listing you built to a realtor's account, using one of their videos: { deliver: { id, email } }
    if (typeof body?.demoLink === "string") {
      const { data: l } = await db.from("listings").select("id, share_token, status").eq("id", body.demoLink).single();
      if (!l) throw new HttpError(404, "Listing not found.");
      let token = l.share_token as string | null;
      if (!token) {
        token = crypto.randomUUID();
        const { error } = await db.from("listings").update({ share_token: token }).eq("id", l.id);
        if (error) throw new HttpError(500, error.message);
      }
      return Response.json({ url: `https://www.gettourvo.com/demo/${token}?k=${demoKey(token)}` });
    }
    // A paid client's link to download just the landscape walkthrough, no sign-in: { downloadLink: listing id }
    if (typeof body?.downloadLink === "string") {
      const { data: l } = await db.from("listings").select("id, share_token").eq("id", body.downloadLink).single();
      if (!l) throw new HttpError(404, "Listing not found.");
      let token = l.share_token as string | null;
      if (!token) {
        token = crypto.randomUUID();
        const { error } = await db.from("listings").update({ share_token: token }).eq("id", l.id);
        if (error) throw new HttpError(500, error.message);
      }
      return Response.json({ url: `https://www.gettourvo.com/download/${token}?k=${downloadKey(token)}` });
    }
    if (body?.mlsUpload) {
      return Response.json(await mlsUpload(db, user.id, body.mlsUpload));
    }
    if (body?.campaign?.kind === "free-month") {
      return Response.json(await freeMonthCampaign(db, user.email ?? "", body.campaign));
    }
    if (body?.deliver && typeof body.deliver.id === "string") {
      return Response.json(await deliver(db, body.deliver.id, String(body.deliver.email ?? ""), body.deliver.free === true));
    }

    // Your own note on who an account is: { label: { id, name, company } }. Kept in the account's app metadata, which only
    // the server can write, so it never touches the realtor's own profile or the branding on their videos.
    if (body?.label && typeof body.label.id === "string") {
      const { data: got, error: gErr } = await db.auth.admin.getUserById(body.label.id);
      if (gErr || !got.user) throw new HttpError(404, "Account not found.");
      const name = String(body.label.name ?? "").trim().slice(0, 80);
      const company = String(body.label.company ?? "").trim().slice(0, 120);
      const meta = { ...(got.user.app_metadata ?? {}), tourvo_label: name || company ? { name, company } : null };
      const { error } = await db.auth.admin.updateUserById(body.label.id, { app_metadata: meta });
      if (error) throw new HttpError(500, error.message);
      return Response.json({ ok: true });
    }

    // Realtor the listing belongs to: { realtor: { id, name } } (stored as client_name)
    if (body?.realtor && typeof body.realtor.id === "string") {
      const name = String(body.realtor.name ?? "").trim().slice(0, 120) || null;
      const { error } = await db.from("listings").update({ client_name: name }).eq("id", body.realtor.id);
      if (error) throw new HttpError(500, error.message);
      return Response.json({ ok: true });
    }

    // Tourvo branding switch: { branding: { id, value: true | false | null } }
    if (body?.branding && typeof body.branding.id === "string") {
      const v = body.branding.value;
      // "agent": no Tourvo branding, the realtor's own logo in the corner instead
      const patch = v === "agent" ? { tourvo_branding: false, agent_bug: true }
        : { tourvo_branding: v === true || v === false ? v : null, agent_bug: false };
      const { error } = await db.from("listings").update(patch).eq("id", body.branding.id);
      if (error) throw new HttpError(500, error.message.includes("tourvo_branding") ? "Run migration 0017 in Supabase first." : error.message);
      return Response.json({ ok: true });
    }

    // AI photo edit: { edit: { path, prompt } } queues one; { editId } checks on it
    if (body?.edit) {
      const path = String(body.edit.path ?? ""), prompt = String(body.edit.prompt ?? "").trim();
      if (!path.startsWith(`${user.id}/`) || !prompt) throw new HttpError(400, "Upload an image and describe the change.");
      const { data, error } = await db.from("ai_edits").insert({ user_id: user.id, source_path: path, prompt: prompt.slice(0, 4000) }).select("id").single();
      if (error || !data) throw new HttpError(500, error?.message.includes("ai_edits") ? "Run migration 0016 in Supabase first." : "Couldn't queue the edit.");
      return Response.json({ id: data.id });
    }
    if (typeof body?.editId === "string") {
      const { data: ed } = await db.from("ai_edits").select("status, result_path, error").eq("id", body.editId).eq("user_id", user.id).single();
      if (!ed) throw new HttpError(404, "Edit not found.");
      let url: string | null = null, download: string | null = null;
      if (ed.result_path) {
        url = (await db.storage.from("photos").createSignedUrl(ed.result_path, 3600)).data?.signedUrl ?? null;
        download = (await db.storage.from("photos").createSignedUrl(ed.result_path, 3600, { download: "tourvo-edit.png" })).data?.signedUrl ?? null;
      }
      return Response.json({ status: ed.status, error: ed.error, url, download });
    }
    // Supabase returns at most 1,000 rows per request, so read shots and renders in pages: past 1,000 shots the
    // newest listings were dropping out and showing no clips and no AI cost.
    const allRows = async <T,>(table: string, cols: string): Promise<T[]> => {
      const out: T[] = [];
      for (let from = 0; ; from += 1000) {
        const { data, error } = await db.from(table).select(cols).order("id").range(from, from + 999);
        if (error) throw new HttpError(500, error.message);
        out.push(...((data ?? []) as T[]));
        if (!data || data.length < 1000) return out;
      }
    };
    type ShotRow = { listing_id: string; clip_status: string; clip_attempts: number | null; vclip_status: string | null; effect: string | null };
    const [{ data: listings }, shots, renders, { data: profiles }, users] = await Promise.all([
      db.from("listings").select("*").order("created_at", { ascending: false }).limit(300),
      allRows<ShotRow>("shots", "id, listing_id, clip_status, clip_attempts, vclip_status, effect"),
      allRows<{ listing_id: string; version: number | null }>("renders", "id, listing_id, version"),
      db.from("profiles").select("id, full_name, company, brokerage, phone, account_type, plan, plan_interval, plan_status, credits"),
      db.auth.admin.listUsers({ perPage: 1000 }),
    ]);
    const email = new Map((users.data?.users ?? []).map((u) => [u.id, u.email ?? ""]));
    const labelOf = (u: { app_metadata?: Record<string, unknown> }) => {
      const t = u.app_metadata?.tourvo_label as { name?: string; company?: string } | null | undefined;
      return { name: t?.name ?? "", company: t?.company ?? "" };
    };
    const label = new Map((users.data?.users ?? []).map((u) => [u.id, labelOf(u)]));
    const prof = new Map((profiles ?? []).map((p) => [p.id, p]));
    const perListing = new Map<string, { photos: number; ready: number; failed: number; attempts: number; vertical: number; effects: number }>();
    for (const s of shots ?? []) {
      const m = perListing.get(s.listing_id) ?? { photos: 0, ready: 0, failed: 0, attempts: 0, vertical: 0, effects: 0 };
      m.photos++;
      if (s.clip_status === "ready") m.ready++;
      if (s.clip_status === "failed") m.failed++;
      m.attempts += s.clip_attempts || 0;
      if (s.vclip_status && s.vclip_status !== "none") m.vertical++;
      if (s.effect && s.effect !== "none") m.effects++;
      perListing.set(s.listing_id, m);
    }
    const videos = new Map<string, number>();
    const top = new Map<string, number>();
    for (const r of renders ?? []) top.set(r.listing_id, Math.max(top.get(r.listing_id) ?? 1, r.version ?? 1));
    for (const r of renders ?? []) if ((r.version ?? 1) === top.get(r.listing_id)) videos.set(r.listing_id, (videos.get(r.listing_id) ?? 0) + 1);

    const rows = (listings ?? []).map((l) => {
      const m = perListing.get(l.id) ?? { photos: 0, ready: 0, failed: 0, attempts: 0, vertical: 0, effects: 0 };
      const aiCost = (m.attempts + m.vertical) * CLIP + (m.vertical + m.effects * 2) * EDIT;
      const p = prof.get(l.user_id);
      const revenue = l.paid_via === "single" ? EXTRA_VIDEO_PRICE : l.paid_via === "credit" ? planValue(p?.plan, p?.plan_interval).perVideo : 0;
      return {
        id: l.id, address: l.address || "Untitled", city: l.city_line, status: l.status, paid_via: l.paid_via, error: l.error,
        branding: (l.agent_bug ? "agent" : l.tourvo_branding ?? null) as boolean | null | "agent", mine: l.user_id === user.id,
        created_at: l.created_at, updated_at: l.updated_at, email: email.get(l.user_id) ?? "", realtor: l.client_name ?? "",
        name: p?.company || p?.full_name || label.get(l.user_id)?.company || label.get(l.user_id)?.name || "",
        account_type: p?.account_type ?? "agent", ...m, videos: videos.get(l.id) ?? 0, views: l.share_views ?? 0,
        ai_cost: Math.round(aiCost * 100) / 100, revenue: Math.round(revenue * 100) / 100,
      };
    });
    const byStatus: Record<string, number> = {};
    for (const r of rows) byStatus[r.status] = (byStatus[r.status] ?? 0) + 1;
    const totals = {
      users: users.data?.users.length ?? 0,
      photographers: (profiles ?? []).filter((p) => p.account_type === "photographer").length,
      subscribers: (profiles ?? []).filter((p) => p.plan !== "none" && p.plan_status === "active").length,
      listings: rows.length,
      revenue: Math.round(rows.reduce((a, r) => a + r.revenue, 0) * 100) / 100,
      ai_cost: Math.round(rows.reduce((a, r) => a + r.ai_cost, 0) * 100) / 100,
      mrr: Math.round((profiles ?? []).filter((p) => p.plan !== "none" && p.plan_status === "active").reduce((a, p) => a + planValue(p.plan, p.plan_interval).monthly, 0)),
      problems: rows.filter((r) => r.status === "failed" || r.failed > 0).length,
      byStatus,
    };
    // every account, newest first, with how far each one has gotten
    const listingsBy = new Map<string, { total: number; done: number }>();
    for (const l of listings ?? []) {
      const m = listingsBy.get(l.user_id) ?? { total: 0, done: 0 };
      m.total++; if (l.status === "done") m.done++;
      listingsBy.set(l.user_id, m);
    }
    const accounts = (users.data?.users ?? [])
      .map((u) => {
        const p = prof.get(u.id);
        const m = listingsBy.get(u.id) ?? { total: 0, done: 0 };
        return {
          id: u.id, email: u.email ?? "", name: p?.full_name || "", company: p?.company || p?.brokerage || "",
          label_name: label.get(u.id)?.name ?? "", label_company: label.get(u.id)?.company ?? "",
          phone: p?.phone || "", account_type: p?.account_type ?? "agent",
          provider: (u.app_metadata?.provider as string) || "email",
          plan: p?.plan && p.plan !== "none" ? `${p.plan}${p.plan_interval ? ` · ${p.plan_interval}` : ""}${p.plan_status && p.plan_status !== "active" ? ` (${p.plan_status})` : ""}` : "",
          credits: p?.credits ?? 0,
          created_at: u.created_at, last_sign_in_at: u.last_sign_in_at ?? null,
          listings: m.total, finished: m.done,
        };
      })
      .sort((a, b) => b.created_at.localeCompare(a.created_at));
    return Response.json({ totals, rows, accounts });
  } catch (e) {
    return fail(e);
  }
}

/** One listing's finished videos and AI clips, as signed links the owner can play or download (1 hour). */
async function media(db: ReturnType<typeof admin>, listingId: string) {
  const [{ data: l }, { data: renders }, { data: shots }] = await Promise.all([
    db.from("listings").select("address").eq("id", listingId).single(),
    db.from("renders").select("kind, format, video_path, created_at, version").eq("listing_id", listingId).order("version", { ascending: false }),
    db.from("shots").select("position, label, effect, clip_path, vclip_path").eq("listing_id", listingId).order("position"),
  ]);
  const slug = (l?.address || "listing").replace(/[^a-z0-9]+/gi, "-");
  const sign = async (bucket: string, path: string, download?: string) =>
    (await db.storage.from(bucket).createSignedUrl(path, 3600, download ? { download } : undefined)).data?.signedUrl ?? null;
  const videos = await Promise.all((renders ?? []).map(async (r) => {
    const name = `${slug}-${r.kind ?? "tour"}-${r.format === "9:16" ? "vertical" : "16x9"}.mp4`;
    return { kind: r.kind ?? "tour", format: r.format, play: await sign("videos", r.video_path), download: await sign("videos", r.video_path, name) };
  }));
  const clips = await Promise.all((shots ?? []).filter((s) => s.clip_path).map(async (s) => ({
    position: s.position, label: s.label, effect: s.effect, play: await sign("clips", s.clip_path!),
    download: await sign("clips", s.clip_path!, `${slug}-clip-${s.position + 1}.mp4`),
    vertical: s.vclip_path ? await sign("clips", s.vclip_path) : null,
  })));
  return { address: l?.address ?? "", videos, clips };
}

/**
 * Move a finished listing (built on the owner's account) into a realtor's account and use one of their videos.
 * Files are copied into their storage folder (each account can only read its own folder), then every path and the
 * listing's owner switch over. Their plan videos are used first, then free referral videos.
 */
async function deliver(db: ReturnType<typeof admin>, listingId: string, email: string, free = false) {
  const to = email.trim().toLowerCase();
  if (!to) throw new HttpError(400, "Enter the realtor's email.");
  let target: { id: string; email?: string } | undefined;
  for (let page = 1; page <= 10 && !target; page++) {
    const { data } = await db.auth.admin.listUsers({ page, perPage: 1000 });
    target = data?.users.find((u) => (u.email ?? "").toLowerCase() === to);
    if (!data || data.users.length < 1000) break;
  }
  if (!target) throw new HttpError(404, `No Tourvo account uses ${email}. Ask them to sign up first.`);

  const { data: l } = await db.from("listings").select("*").eq("id", listingId).single();
  if (!l) throw new HttpError(404, "Listing not found.");
  if (l.user_id === target.id) throw new HttpError(409, "That listing is already in their account.");
  if (l.status !== "done") throw new HttpError(409, "Finish the videos before delivering the listing.");

  const { data: prof } = await db.from("profiles").select("credits, bonus_credits, plan_status").eq("id", target.id).single();
  const credits = prof?.credits ?? 0, bonus = prof?.bonus_credits ?? 0;
  if (!free && credits + bonus < 1)
    throw new HttpError(409, `${email} has no videos left on their plan. They can buy an extra video or pick a plan first.`);

  const from = `${l.user_id}/`, mine = `${target.id}/`;
  const moved = new Map<string, string>();   // "bucket:old" -> new path
  async function move(bucket: string, path: string | null | undefined) {
    if (!path || !path.startsWith(from)) return path ?? null;
    const key = `${bucket}:${path}`;
    if (moved.has(key)) return moved.get(key)!;
    const dest = mine + path.slice(from.length);
    const { error } = await db.storage.from(bucket).copy(path, dest);
    if (error && !/exists/i.test(error.message)) throw new Error(`Couldn't copy ${bucket}/${path}: ${error.message}`);
    moved.set(key, dest);
    return dest;
  }

  const [{ data: shots }, { data: renders }] = await Promise.all([
    db.from("shots").select("id, photo_path, original_photo_path, end_photo_path, clip_path, vclip_path").eq("listing_id", l.id),
    db.from("renders").select("id, video_path").eq("listing_id", l.id),
  ]);
  // copy everything first; only switch rows over once all files are in place
  const shotPatch = await Promise.all((shots ?? []).map(async (s) => ({
    id: s.id,
    photo_path: await move("photos", s.photo_path),
    original_photo_path: await move("photos", s.original_photo_path),
    end_photo_path: await move("photos", s.end_photo_path),
    clip_path: await move("clips", s.clip_path),
    vclip_path: await move("clips", s.vclip_path),
  })));
  const renderPatch = await Promise.all((renders ?? []).map(async (r) => ({ id: r.id, video_path: await move("videos", r.video_path) })));
  // Same rule as a video they make themselves: using their free month's video marks it from_trial, so it locks if
  // they cancel during the free month and unlocks for good at their first payment. Free deliveries and referral
  // (bonus) videos are never locked.
  const fromTrial = !free && credits > 0 && prof?.plan_status === "trialing";
  const listingPatch = {
    user_id: target.id,
    from_trial: fromTrial,
    music_path: await move("photos", l.music_path),
    client_logo_path: await move("branding", l.client_logo_path),
    client_headshot_path: await move("branding", l.client_headshot_path),
  };

  // use one of their videos (plan first), guarded so two deliveries can't both take the last one; a free delivery uses none
  const useCol = credits > 0 ? "credits" : "bonus_credits";
  const have = credits > 0 ? credits : bonus;
  if (!free) {
    const { data: spent } = await db.from("profiles").update({ [useCol]: have - 1 }).eq("id", target.id).eq(useCol, have).select("id");
    if (!spent?.length) throw new HttpError(409, "Their video balance just changed. Try again.");
  }

  for (const s of shotPatch) {
    const { id, ...p } = s;
    await db.from("shots").update(p).eq("id", id);
  }
  for (const r of renderPatch) await db.from("renders").update({ video_path: r.video_path }).eq("id", r.id);
  const { error } = await db.from("listings").update(listingPatch).eq("id", l.id);
  if (error) throw error;

  // let them know (best effort; needs RESEND_API_KEY in Vercel)
  const key = process.env.RESEND_API_KEY?.trim();
  if (key && target.email) {
    const site = process.env.SITE_URL || "https://www.gettourvo.com";
    await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        from: process.env.EMAIL_FROM || "Tourvo <onboarding@resend.dev>",
        to: [target.email],
        subject: "Your listing videos are ready",
        html: `<p>Your videos for <b>${(l.address || "your listing").replace(/[<>&]/g, "")}</b> are in your Tourvo account, ready to download and post.</p><p><a href="${site}/listings/${l.id}">Open my videos</a></p>`,
      }),
    }).catch(() => null);
  }
  if (free) return { ok: true, used: "nothing (free)", left: credits + bonus };
  return { ok: true, used: useCol === "credits" ? "plan video" : "free referral video", left: credits + bonus - 1 };
}

/**
 * Email the free-month offer from EMAIL_FROM (info@gettourvo.com), one message per person. A test goes only to the
 * admin. Real sends only go to accounts that exist, have no plan and haven't used their free month.
 */
async function freeMonthCampaign(db: ReturnType<typeof admin>, me: string, c: { emails?: unknown; test?: boolean }) {
  const key = process.env.RESEND_API_KEY?.trim();
  if (!key) throw new HttpError(500, "RESEND_API_KEY isn't set in Vercel.");
  const site = process.env.SITE_URL || "https://www.gettourvo.com";
  const mail = freeMonthEmail(site);
  const send = async (to: string) => {
    const r = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
      body: JSON.stringify({ from: process.env.EMAIL_FROM || "Tourvo <onboarding@resend.dev>", to: [to], subject: mail.subject, html: mail.html, text: mail.text }),
    });
    if (!r.ok) throw new Error(`${r.status} ${(await r.text()).slice(0, 160)}`);
  };
  if (c.test) {
    if (!me) throw new HttpError(400, "No email on your account.");
    await send(me);
    return { sent: [me], skipped: [], failed: [] };
  }
  const want = Array.isArray(c.emails) ? [...new Set(c.emails.map((e) => String(e).trim().toLowerCase()).filter(Boolean))] : [];
  if (!want.length || want.length > 200) throw new HttpError(400, "Pick between 1 and 200 accounts.");
  // who is actually eligible: an account with that email, no plan, free month not used
  const ok = new Set<string>();
  for (let page = 1; page <= 20; page++) {
    const { data } = await db.auth.admin.listUsers({ page, perPage: 200 });
    const users = data?.users ?? [];
    const ids = users.filter((u) => u.email && want.includes(u.email.toLowerCase())).map((u) => u.id);
    if (ids.length) {
      const { data: profs } = await db.from("profiles").select("id, plan, trial_used").in("id", ids);
      for (const p of profs ?? []) {
        if ((p.plan ?? "none") === "none" && !p.trial_used) {
          const u = users.find((x) => x.id === p.id);
          if (u?.email) ok.add(u.email.toLowerCase());
        }
      }
    }
    if (users.length < 200) break;
  }
  const sent: string[] = [], failed: string[] = [];
  const skipped = want.filter((e) => !ok.has(e));
  for (const e of want.filter((x) => ok.has(x))) {
    try { await send(e); sent.push(e); } catch (err) { failed.push(`${e}: ${(err as Error).message}`); }
    await new Promise((r) => setTimeout(r, 600));   // stay under Resend's rate limit
  }
  return { sent, skipped, failed };
}

/**
 * MLS link for a video made outside Tourvo. Step 1 (prepare) hands back a signed upload slot in the videos bucket so
 * the browser can send a big file straight to storage; step 2 makes a finished listing whose only video is that file,
 * marked as the MLS version, so mls.gettourvo.com/<token> serves it.
 */
async function mlsUpload(db: ReturnType<typeof admin>, adminId: string, m: { prepare?: boolean; path?: unknown; address?: unknown; city_line?: unknown }) {
  if (m.prepare) {
    const path = `${adminId}/outside-mls/${crypto.randomUUID()}.mp4`;
    const { data, error } = await db.storage.from("videos").createSignedUploadUrl(path);
    if (error || !data) throw new HttpError(500, "Couldn't start the upload. Try again.");
    return { path, token: data.token };
  }
  const path = String(m.path ?? "");
  if (!path.startsWith(`${adminId}/outside-mls/`) || !path.endsWith(".mp4")) throw new HttpError(400, "Upload the video first.");
  const address = String(m.address ?? "").trim().slice(0, 120);
  const city = String(m.city_line ?? "").trim().slice(0, 120);
  if (!address) throw new HttpError(400, "Add the listing address.");
  const { data: l, error } = await db.from("listings").insert({
    user_id: adminId, status: "done", address, city_line: city, headline: address, paid: true, paid_via: "comp", post_to: ["mls"],
  }).select("id, mls_token").single();
  if (error || !l) throw new HttpError(500, error?.message || "Couldn't save the listing.");
  const { error: rErr } = await db.from("renders").insert({ listing_id: l.id, format: "16:9", kind: "mls", video_path: path, version: 1 });
  if (rErr) {
    await db.from("listings").delete().eq("id", l.id);
    throw new HttpError(500, rErr.message);
  }
  return { url: `https://mls.gettourvo.com/${l.mls_token}`, listingId: l.id };
}
