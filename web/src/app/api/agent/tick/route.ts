import { createHmac, timingSafeEqual } from "node:crypto";
import { agentOn, tick } from "@/lib/agent";

export const runtime = "nodejs";
export const maxDuration = 300;

/**
 * The render worker calls this every minute or so while the agent has packs waiting or being made:
 * it starts packs held back by the daily limit, sends finished clips on to the final videos, and
 * drafts (or sends) the delivery text when a pack is done.
 * The worker signs the call with its service key: header x-agent-key = HMAC-SHA256(service key, "tourvo-agent-tick").
 */
export async function POST(request: Request) {
  const service = process.env.SUPABASE_SERVICE_ROLE_KEY?.trim() ?? "";
  const want = createHmac("sha256", service).update("tourvo-agent-tick").digest("hex");
  const got = request.headers.get("x-agent-key") ?? "";
  if (!service || got.length !== want.length || !timingSafeEqual(Buffer.from(got), Buffer.from(want))) {
    return Response.json({ ok: false }, { status: 401 });
  }
  if (!agentOn()) return Response.json({ ok: true, skipped: "agent is off" });
  try {
    await tick();
    return Response.json({ ok: true });
  } catch (e) {
    console.error("agent: tick", e);
    return Response.json({ ok: false }, { status: 500 });
  }
}
