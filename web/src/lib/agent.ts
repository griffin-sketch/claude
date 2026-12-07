import "server-only";
import { randomUUID } from "node:crypto";
import Anthropic from "@anthropic-ai/sdk";
import { admin } from "@/lib/server";
import { getContact, getThread, prettyPhone, sendSms, type Message } from "@/lib/ghl";
import { ImportError, isPortal, photosFromLink } from "@/lib/photoImport";
import { nameRooms } from "@/lib/rooms";
import { alertOwner } from "@/lib/alerts";
import { MIN_PHOTOS, OWNER_MAX_PHOTOS } from "@/lib/config";

/**
 * The reply agent. A realtor answers an outreach text ("Is 123 Main St a good listing for a free video pack?"):
 *   yes            → ask for the listing link
 *   a link         → pull the photos, make the pack in the owner's account with their branding (a Zillow-type link:
 *                    the owner brings the photos in with Send to Tourvo, then the pack starts by itself)
 *   pack finished  → draft the delivery text; the owner approves it on the admin page (or it sends itself
 *                    when AGENT_AUTO_DELIVER=1)
 *   no / STOP      → leave them alone
 *   anything else  → hand it to the owner
 * It only takes over threads the owner hasn't typed in himself, so it never talks over him.
 *
 * Settings (Vercel → Environment Variables):
 *   AGENT_ENABLED=1       turn it on
 *   GHL_TOKENS            see lib/ghl.ts
 *   AGENT_WEBHOOK_SECRET  the ?key= on the webhook address GHL calls
 *   AGENT_USER_EMAIL      the account the packs are made in (default: the first ADMIN_EMAILS address)
 *   AGENT_DAILY_PACKS     most packs a day (default 5); the rest wait for tomorrow
 *   AGENT_TEMPLATE        look for the packs (template number, default 2 · Editorial)
 *   AGENT_MAX_PHOTOS      photos per pack (default 15)
 *   AGENT_MUSIC           music track for the packs (default "cinematic"; see render/engine/music)
 *   AGENT_AUTO_DELIVER=1  text the finished pack without waiting for approval
 */

export type Lead = {
  id: string; location_id: string; contact_id: string; name: string; phone: string; company: string;
  address: string; city_line: string; state: string; link: string | null; listing_id: string | null;
  draft: string | null; note: string | null; last_inbound_id: string | null; from_number: string | null; created_at: string;
};

const SITE = () => process.env.NEXT_PUBLIC_SITE_URL || "https://www.gettourvo.com";
const MODEL = process.env.AGENT_MODEL || process.env.CHAT_MODEL || "claude-haiku-5-5";

export const TEXT = {
  askLink:
    "Awesome! Send me the link to the listing (your website or the MLS listing works, or a Dropbox/Google Drive folder of the photos) and I'll get your video pack started.",
  gotLink: "Got it, thanks! I'm putting your video pack together now and will send it over as soon as it's ready.",
  deliver: (address: string, link: string) =>
    `Here's your video pack for ${address}, it opens right up with no sign-in: ${link} Let me know what you think!`,
};

export const agentOn = () => process.env.AGENT_ENABLED?.trim() === "1";

export async function log(leadId: string, kind: "in" | "out" | "made" | "note", body: string) {
  await admin().from("agent_log").insert({ lead_id: leadId, kind, body: body.slice(0, 2000) });
}

async function patch(lead: Lead, values: Partial<Lead>) {
  Object.assign(lead, values);
  await admin().from("agent_leads").update({ ...values, updated_at: new Date().toISOString() }).eq("id", lead.id);
}

async function say(lead: Lead, text: string) {
  await sendSms(lead.location_id, lead.contact_id, text, lead.from_number);
  await log(lead.id, "out", text);
}

async function needsYou(lead: Lead, why: string, latest?: string) {
  await patch(lead, { state: "needs_you", note: why });
  await log(lead.id, "note", why);
  await alertOwner(
    `Tourvo agent: ${lead.name || "a realtor"} needs you`,
    `${lead.name || "A realtor"}${lead.address ? ` (${lead.address})` : ""}: ${why}${latest ? `\n\nTheir text: "${latest.slice(0, 300)}"` : ""}`,
    `${SITE()}/admin?tab=agent`,
  );
}

// ---------------------------------------------------------------- a reply came in

/** GHL says this contact just texted. Decide what to do. */
export async function onReply(locationId: string, contactId: string) {
  const db = admin();
  const thread = await getThread(locationId, contactId);
  const last = thread[thread.length - 1];
  if (!last || last.direction !== "inbound") return "not a new reply";

  let { data: lead } = await db.from("agent_leads").select("*").eq("location_id", locationId).eq("contact_id", contactId).maybeSingle<Lead>();
  if (!lead) {
    const c = await getContact(locationId, contactId);
    if (c.dnd) return "do not disturb";
    // only threads that are still just the automated outreach: once the owner has typed in a thread, it's his
    // (a contact tagged "agent-test" skips this, so the owner can try the agent on his own phone)
    const testing = (c.tags ?? []).some((t) => t.toLowerCase() === "agent-test");
    if (!testing && thread.some((m) => m.direction === "outbound" && m.userId)) return "owner's thread";
    if (!thread.some((m) => m.direction === "outbound")) return "no outreach";
    const name = c.name || [c.firstName, c.lastName].filter(Boolean).join(" ");
    const city = [c.city, [c.state, c.postalCode].filter(Boolean).join(" ")].filter(Boolean).join(", ");
    const { data: created } = await db.from("agent_leads").insert({
      location_id: locationId, contact_id: contactId, name, phone: c.phone ?? "", company: c.companyName ?? "",
      address: c.address1 ?? "", city_line: city,
    }).select("*").single<Lead>();
    if (!created) return "couldn't save";
    lead = created;
  }

  // claim this reply, so a repeat call from GHL can't act on it twice
  const { data: claimed } = await db.from("agent_leads")
    .update({ last_inbound_id: last.id, from_number: last.to ?? lead.from_number, updated_at: new Date().toISOString() })
    .eq("id", lead.id).or(`last_inbound_id.is.null,last_inbound_id.neq.${last.id}`).select("id");
  if (!claimed?.length) return "already handled";
  lead.from_number = last.to ?? lead.from_number;
  const text = (last.body ?? "").trim();
  await log(lead.id, "in", text || (last.attachments?.length ? `(${last.attachments.length} attachment)` : ""));

  // the owner may have typed in this thread since the agent took it on: then it's his
  const { data: ours } = await db.from("agent_log").select("body").eq("lead_id", lead.id).eq("kind", "out");
  const sent = new Set((ours ?? []).map((o) => o.body.trim()));
  const since = Date.parse(lead.created_at);
  const ownerTyped = thread.some((m) => m.direction === "outbound" && Date.parse(m.dateAdded) > since && !sent.has((m.body ?? "").trim()) && m.source !== "bulk_actions" && m.source !== "workflow");
  if (/^\s*(stop|unsubscribe|cancel|end|quit|stopall)\s*$/i.test(text)) {
    await patch(lead, { state: "stopped" });
    return "stopped";
  }
  if (["queued", "needs_photos", "making", "ready", "sent", "needs_you", "declined", "stopped"].includes(lead.state) || ownerTyped) {
    if (lead.state !== "stopped") await needsYou(lead, `replied while the lead was "${lead.state}"`, text);
    return "handed to owner";
  }

  if (last.attachments?.length && !text.match(/https?:\/\/|www\./i)) {
    await needsYou(lead, "sent photos by text instead of a link. Make the pack from them by hand.", text);
    return "photos by text";
  }

  const link = findLink(text);
  const read = await understand(thread, lead);
  const streetNo = (a: string) => a.trim().match(/^\d+/)?.[0] ?? a.trim().toLowerCase();
  if (read.address && (!lead.address || streetNo(read.address) !== streetNo(lead.address))) {   // a different listing, not the same one reworded
    await patch(lead, { address: read.address, city_line: read.city_line ?? "" });
  }
  if (link && isHomePage(link)) {
    await patch(lead, { link });
    await needsYou(lead, `sent their website (${link}), not one listing's page. Pick the listing and paste its link here.`, text);
    return "sent a homepage";
  }
  if (link) return gotLink(lead, link);

  // already asked for the link once: don't ask again, hand it over ("you pick one", "did!", a question…)
  if (lead.state === "asked_link" && read.intent !== "no" && read.intent !== "stop") {
    await needsYou(lead, read.intent === "yes" ? "said yes again but didn't send a link (maybe asking you to pick a listing)" : read.why || "replied without a link", text);
    return "handed to owner";
  }

  switch (read.intent) {
    case "yes":
      await say(lead, TEXT.askLink);
      await patch(lead, { state: "asked_link" });
      return "asked for the link";
    case "no":
      await patch(lead, { state: "declined" });
      await log(lead.id, "note", "said no");
      return "declined";
    case "stop":
      await patch(lead, { state: "stopped" });
      return "stopped";
    default:
      await needsYou(lead, read.why || "the agent wasn't sure how to answer", text);
      return "handed to owner";
  }
}

function findLink(text: string) {
  // full links, www. links, and bare ones like "tylerelisemoore.com/listing/123" (but not an email address)
  const m = text.match(/https?:\/\/[^\s<>"']+|(?<![@\w.-])(?:www\.)?[a-z0-9-]+(?:\.[a-z0-9-]+)*\.(?:com|net|org|us|realty|realtor|homes|house|properties|estate|io|co|me|info|biz)(?:\/[^\s<>"']*)?/i);
  if (!m) return null;
  const raw = m[0].replace(/[).,!?]+$/, "");
  return raw.startsWith("http") ? raw : `https://${raw}`;
}

/** A site's front page ("tylerelisemoore.com") rather than one listing: its photos aren't this home's. */
function isHomePage(link: string) {
  try { const u = new URL(link); return (u.pathname === "/" || u.pathname === "") && !u.search; } catch { return false; }
}

type Read = { intent: "yes" | "no" | "stop" | "question" | "other"; address?: string | null; city_line?: string | null; why?: string };

/** What does the realtor mean? Claude reads the thread; anything it isn't sure about goes to the owner. */
async function understand(thread: Message[], lead: Lead): Promise<Read> {
  const apiKey = process.env.ANTHROPIC_API_KEY ?? Object.entries(process.env).find(([k]) => k.toUpperCase() === "ANTHROPIC_API_KEY")?.[1];
  if (!apiKey) return { intent: "other", why: "the agent's AI key isn't set up" };
  const lines = thread.slice(-12).map((m) => `${m.direction === "inbound" ? "REALTOR" : "US"}: ${(m.body ?? "").slice(0, 600)}`).join("\n");
  try {
    const msg = await new Anthropic({ apiKey }).messages.create({
      model: MODEL,
      max_tokens: 300,
      system:
        "You sort a realtor's reply to our outreach text. We (Tourvo) make listing walkthrough videos from listing photos. " +
        `The listing on file for them: ${lead.address || "unknown"}. Read the thread and classify the realtor's LAST message. ` +
        "Judge it against what our last text actually asked. " +
        'intent: "yes" = they accept an offer to make them a free video or video pack (yes, sure, sounds good, go ahead, which listing / pick one, ' +
        "or they name a listing to use). Only use yes when our text offered to make them a free video or pack; a yes to anything else " +
        '(e.g. "are you doing videos right now?" or "want me to send a demo?") is "other". ' +
        '"no" = not interested, already have videos, sold, not their listing, no thanks; "stop" = asks not to be texted; ' +
        '"question" = asks something (price, who are you, how it works) without saying yes; "other" = anything else or unclear. ' +
        "If they name a different property to use, give its street address in address (and city_line like \"Austin, TX\" if they give it), else null. " +
        'why: for question/other, a short note for the owner saying what they asked. Reply with JSON only: {"intent": "...", "address": null, "city_line": null, "why": ""}',
      messages: [{ role: "user", content: lines }],
    });
    const t = msg.content.map((b) => (b.type === "text" ? b.text : "")).join("");
    const j = JSON.parse(t.slice(t.indexOf("{"), t.lastIndexOf("}") + 1)) as Read;
    return ["yes", "no", "stop", "question", "other"].includes(j.intent) ? j : { intent: "other", why: "unclear reply" };
  } catch (e) {
    console.error("agent: understand", e);
    return { intent: "other", why: "the agent couldn't read this reply" };
  }
}

async function gotLink(lead: Lead, link: string) {
  await patch(lead, { link, state: "queued" });
  await say(lead, TEXT.gotLink);
  return (await startIfRoom(lead)) ? "making the pack" : "queued for tomorrow";
}

// ---------------------------------------------------------------- making the pack

/** Packs started in the last 24 hours. */
async function packsToday() {
  const since = new Date(Date.now() - 24 * 3600_000).toISOString();
  const { count } = await admin().from("agent_log").select("id", { count: "exact", head: true }).eq("kind", "made").gte("at", since);
  return count ?? 0;
}

async function ownerId() {
  const email = (process.env.AGENT_USER_EMAIL || (process.env.ADMIN_EMAILS || "").split(",")[0] || "").trim().toLowerCase();
  if (!email) throw new Error("Set AGENT_USER_EMAIL");
  for (let page = 1; page <= 20; page++) {
    const { data } = await admin().auth.admin.listUsers({ page, perPage: 200 });
    const u = data?.users.find((x) => x.email?.toLowerCase() === email);
    if (u) return u.id;
    if (!data || data.users.length < 200) break;
  }
  throw new Error(`No account for ${email}`);
}

/** Start the pack if today's limit allows. Returns false if it waits. */
export async function startIfRoom(lead: Lead) {
  const cap = Number(process.env.AGENT_DAILY_PACKS || 5);
  if ((await packsToday()) >= cap) {
    await log(lead.id, "note", `daily limit of ${cap} packs reached; starts tomorrow`);
    return false;
  }
  await log(lead.id, "made", lead.address);   // counts toward today's limit even if it fails
  try {
    await makePack(lead);
    return true;
  } catch (e) {
    const why = e instanceof ImportError ? `couldn't get the photos from their link (${e.message})` : `couldn't start the pack: ${(e as Error).message}`;
    await needsYou(lead, why);
    return true;
  }
}

function isPortalLink(link: string) {
  try { return isPortal(new URL(link).hostname); } catch { return false; }
}

async function makePack(lead: Lead) {
  if (!lead.link) throw new Error("no link");
  if (!lead.address) throw new Error("no listing address on the contact");
  const db = admin();
  const userId = await ownerId();
  const { data: l, error } = await db.from("listings").insert({
    user_id: userId, address: lead.address, city_line: lead.city_line, template: Number(process.env.AGENT_TEMPLATE || 2),
    outro: "client", client_name: lead.name, client_phone: prettyPhone(lead.phone), client_brokerage: lead.company,
    post_to: ["mls", "social", "youtube", "website", "email"], auto_render: true,
    music: process.env.AGENT_MUSIC || "cinematic",   // a pack without music feels unfinished
  }).select("id").single();
  if (error || !l) throw new Error(error?.message ?? "couldn't create the listing");
  await patch(lead, { listing_id: l.id });

  // Zillow, realtor.com, Homes.com…: the server may not pull from them. The owner brings the photos in from his own
  // browser with the Send to Tourvo button, into this listing; the import starts the pack (finishPack).
  if (isPortalLink(lead.link)) {
    await patch(lead, { state: "needs_photos", note: null });
    await log(lead.id, "note", "Zillow-type link: waiting for you to bring the photos in with Send to Tourvo");
    await alertOwner(`Tourvo agent: photos needed for ${lead.address}`,
      `${lead.name || "A realtor"} sent a link the server can't pull from:\n${lead.link}\n\nOpen it, click Send to Tourvo, and import into "${lead.address}". The pack starts on its own once the photos are in.`,
      `${SITE()}/admin?tab=agent`);
    return;
  }

  const photos = await photosFromLink(lead.link, Math.min(OWNER_MAX_PHOTOS, Number(process.env.AGENT_MAX_PHOTOS || 15)));
  if (photos.length < MIN_PHOTOS) throw new ImportError(`only found ${photos.length} photos`);
  for (let i = 0; i < photos.length; i += 4) {
    await Promise.all(photos.slice(i, i + 4).map(async (p, j) => {
      const position = i + j;   // keep the page's order: the front of the home comes first
      const path = `${userId}/${l.id}/${randomUUID()}.${p.ext}`;
      const up = await db.storage.from("photos").upload(path, p.data, { contentType: p.type });
      if (up.error) return;
      await db.from("shots").insert({ listing_id: l.id, position, photo_path: path, label: "" });
    }));
  }
  const { data: shots } = await db.from("shots").select("id, position").eq("listing_id", l.id).order("position");
  if ((shots?.length ?? 0) < MIN_PHOTOS) throw new Error("couldn't save the photos");
  await Promise.all((shots ?? []).map((s, i) => (s.position === i ? null : db.from("shots").update({ position: i }).eq("id", s.id))));
  await finishPack(l.id);
}

/**
 * The photos are in: name the rooms and start the clips. Called after the agent pulls the photos itself, and by the
 * import route when the owner brings them into an agent listing with Send to Tourvo. Does nothing for other listings.
 */
export async function finishPack(listingId: string) {
  const db = admin();
  const { data: l } = await db.from("listings").select("id, status, auto_render").eq("id", listingId).maybeSingle();
  if (!l?.auto_render || l.status !== "draft") return false;
  const { data: lead } = await db.from("agent_leads").select("*").eq("listing_id", listingId).maybeSingle<Lead>();
  if (!lead) return false;
  const { count } = await db.from("shots").select("id", { count: "exact", head: true }).eq("listing_id", listingId);
  if ((count ?? 0) < MIN_PHOTOS) return false;
  try { await nameRooms(listingId); } catch (e) { await log(lead.id, "note", `room names failed: ${(e as Error).message}`); }
  const { error } = await db.from("listings").update({ paid: true, paid_via: "comp", status: "queued", error: null }).eq("id", listingId).eq("status", "draft");
  if (error) throw new Error(error.message);
  await patch(lead, { state: "making", note: null });
  await log(lead.id, "note", `pack started with ${count} photos`);
  return true;
}

// ---------------------------------------------------------------- checking in (called by the worker every minute)

export async function tick() {
  const db = admin();
  // waiting for a free spot under today's limit
  const { data: waiting } = await db.from("agent_leads").select("*").eq("state", "queued").order("updated_at").limit(5);
  for (const lead of (waiting ?? []) as Lead[]) {
    if (!(await startIfRoom(lead))) break;
  }

  const { data: making } = await db.from("agent_leads").select("*").eq("state", "making");
  for (const lead of (making ?? []) as Lead[]) {
    if (!lead.listing_id) continue;
    const { data: l } = await db.from("listings").select("status, error, share_token, address").eq("id", lead.listing_id).maybeSingle();
    if (!l) { await needsYou(lead, "its listing was deleted"); continue; }
    if (l.status === "review" && !l.error) {
      await db.from("listings").update({ status: "rendering" }).eq("id", lead.listing_id).eq("status", "review");
    } else if (l.status === "failed" || (l.status === "review" && l.error)) {
      await needsYou(lead, `the pack failed: ${l.error ?? "unknown error"}`);
    } else if (l.status === "done") {
      const draft = TEXT.deliver(lead.address || l.address, `${SITE()}/demo/${l.share_token}`);
      await patch(lead, { state: "ready", draft });
      if (process.env.AGENT_AUTO_DELIVER?.trim() === "1") await deliver(lead);
      else await alertOwner(`Tourvo agent: pack ready for ${lead.name || lead.address}`,
        `The video pack for ${lead.address} is done. Look it over and tap Approve to text it.`, `${SITE()}/admin?tab=agent`);
    }
  }
}

export async function deliver(lead: Lead, text?: string) {
  const body = (text ?? lead.draft ?? "").trim();
  if (!body) throw new Error("nothing to send");
  await say(lead, body);
  await patch(lead, { state: "sent", draft: null });
}
