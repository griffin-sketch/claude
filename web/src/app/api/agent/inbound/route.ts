import { after } from "next/server";
import { timingSafeEqual } from "node:crypto";
import { agentOn, onReply } from "@/lib/agent";
import { ghlReady } from "@/lib/ghl";

export const runtime = "nodejs";
export const maxDuration = 300;   // pulling photos and starting a pack can take a while

/**
 * GHL calls this when a contact texts back (a workflow: trigger "Customer Replied", action "Webhook",
 * POST to https://www.gettourvo.com/api/agent/inbound?key=AGENT_WEBHOOK_SECRET).
 * It trusts nothing in the body but the contact and sub-account ids: everything else is read back from GHL.
 * It answers at once and does the work afterwards, so GHL doesn't time out and send it again.
 */
export async function POST(request: Request) {
  const url = new URL(request.url);
  const secret = process.env.AGENT_WEBHOOK_SECRET?.trim() ?? "";
  const key = url.searchParams.get("key") ?? "";
  if (!secret || key.length !== secret.length || !timingSafeEqual(Buffer.from(key), Buffer.from(secret))) {
    return Response.json({ ok: false }, { status: 401 });
  }
  if (!agentOn()) return Response.json({ ok: true, skipped: "agent is off" });

  const b = (await request.json().catch(() => ({}))) as Record<string, unknown>;
  const pick = (...vals: unknown[]) => vals.map((v) => (typeof v === "string" ? v.trim() : "")).find(Boolean) ?? "";
  const loc = b.location as { id?: string } | undefined;
  const contact = b.contact as { id?: string } | undefined;
  const locationId = pick(loc?.id, b.locationId, b.location_id, url.searchParams.get("location"));
  const contactId = pick(b.contact_id, b.contactId, contact?.id);
  if (!/^[A-Za-z0-9]{10,40}$/.test(locationId) || !/^[A-Za-z0-9]{10,40}$/.test(contactId)) {
    return Response.json({ ok: false, error: "missing contact or location" }, { status: 400 });
  }
  if (!ghlReady(locationId)) return Response.json({ ok: true, skipped: "no token for this sub-account" });

  after(async () => {
    try {
      const what = await onReply(locationId, contactId);
      console.log("agent:", contactId, what);
    } catch (e) {
      console.error("agent: reply failed", contactId, e);
    }
  });
  return Response.json({ ok: true });
}
