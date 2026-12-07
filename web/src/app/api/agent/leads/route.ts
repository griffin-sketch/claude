import { admin, fail, HttpError, isAdmin, requireUser } from "@/lib/server";
import { deliver, log, startIfRoom, type Lead } from "@/lib/agent";

export const runtime = "nodejs";
export const maxDuration = 300;

/** The owner's view of the reply agent: GET lists the leads with their texts; POST acts on one. */
export async function GET(request: Request) {
  try {
    const user = await requireUser(request);
    if (!isAdmin(user)) throw new HttpError(403, "Owner only.");
    const db = admin();
    const { data: leads } = await db.from("agent_leads").select("*").order("updated_at", { ascending: false }).limit(200);
    const ids = (leads ?? []).map((l) => l.id);
    const { data: logs } = ids.length
      ? await db.from("agent_log").select("lead_id, at, kind, body").in("lead_id", ids).order("at")
      : { data: [] };
    return Response.json({
      on: process.env.AGENT_ENABLED?.trim() === "1",
      leads: (leads ?? []).map((l) => ({ ...l, log: (logs ?? []).filter((x) => x.lead_id === l.id) })),
    });
  } catch (e) {
    return fail(e);
  }
}

/**
 * body: { id, action: "approve", text? }   text the finished pack (text = the owner's edit of the draft)
 *       { id, action: "handled" }          the owner has it from here; the agent leaves this contact alone
 *       { id, action: "retry", link? }     try making the pack again (optionally from a different link)
 */
export async function POST(request: Request) {
  try {
    const user = await requireUser(request);
    if (!isAdmin(user)) throw new HttpError(403, "Owner only.");
    const body = (await request.json()) as { id?: string; action?: string; text?: string; link?: string };
    const db = admin();
    const { data: lead } = await db.from("agent_leads").select("*").eq("id", body.id ?? "").maybeSingle<Lead>();
    if (!lead) throw new HttpError(404, "Not found.");

    if (body.action === "approve") {
      if (lead.state !== "ready") throw new HttpError(409, "This pack isn't waiting for approval.");
      await deliver(lead, body.text);
    } else if (body.action === "handled") {
      await db.from("agent_leads").update({ state: "needs_you", note: "you're handling it", updated_at: new Date().toISOString() }).eq("id", lead.id);
      await log(lead.id, "note", "owner took over");
    } else if (body.action === "retry") {
      const link = body.link?.trim() || lead.link;
      if (!link) throw new HttpError(400, "Add the listing link first.");
      Object.assign(lead, { link, state: "queued" });
      await db.from("agent_leads").update({ link, state: "queued", note: null, updated_at: new Date().toISOString() }).eq("id", lead.id);
      await startIfRoom(lead);
    } else {
      throw new HttpError(400, "Unknown action.");
    }
    return Response.json({ ok: true });
  } catch (e) {
    return fail(e);
  }
}
