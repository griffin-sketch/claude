import { admin, fail, HttpError, requireUser } from "@/lib/server";
import { isStyle, nameRooms } from "@/lib/rooms";

export const runtime = "nodejs";
export const maxDuration = 60;

/** Name the rooms of one of the caller's listings. body: { listingId, style?, shotId?, preview? }. */
export async function POST(request: Request) {
  try {
    const user = await requireUser(request);
    const body = (await request.json().catch(() => ({}))) as { listingId?: string; style?: string; shotId?: string; preview?: boolean };
    const db = admin();
    const { data: l } = await db.from("listings").select("id, status").eq("id", body.listingId ?? "").eq("user_id", user.id).single();
    if (!l) throw new HttpError(404, "Listing not found.");
    if (["queued", "generating", "rendering"].includes(l.status)) throw new HttpError(409, "Wait until your videos finish, then try again.");
    const rooms = await nameRooms(l.id, { style: isStyle(body.style) ? body.style : "classic", shotId: body.shotId, preview: body.preview });
    return Response.json({ rooms });
  } catch (e) {
    return fail(e);
  }
}
