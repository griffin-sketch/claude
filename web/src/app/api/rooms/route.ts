import Anthropic from "@anthropic-ai/sdk";
import { admin, fail, HttpError, requireUser } from "@/lib/server";
import { role } from "@/lib/pack";

export const runtime = "nodejs";
export const maxDuration = 60;

const MODEL = process.env.ROOMS_MODEL || process.env.CHAT_MODEL || "claude-haiku-5-5";

const STYLES = {
  classic: "Classic: clear, polished real estate names, e.g. \"Chef's Kitchen\", \"Primary Retreat\", \"Sunlit Living Room\".",
  creative: "Creative: short, evocative lines that make a buyer picture living there, e.g. \"Gather by the Fire\", \"Evenings Outside\", \"Spa Days at Home\".",
  luxury: "Luxury: refined and understated, e.g. \"The Grand Salon\", \"Owner's Sanctuary\", \"Resort-Style Grounds\".",
} as const;
type Style = keyof typeof STYLES;

// The plain room word that has to appear in the name or detail, so the Reels and camera moves still know the room.
const ROOM_WORD: Record<string, string> = {
  exterior: "Exterior", outdoor: "Backyard", kitchen: "Kitchen", living: "Living room",
  bed: "Bedroom", bath: "Bath", other: "",
};

/**
 * Name the rooms: looks at each listing photo (all but the opening shot) and writes a room name and a short
 * detail line in the chosen style. Saves them on the shots (not with preview). body: { listingId, style?, shotId?, preview? }.
 */
export async function POST(request: Request) {
  try {
    const user = await requireUser(request);
    const body = (await request.json().catch(() => ({}))) as { listingId?: string; style?: string; shotId?: string; preview?: boolean };
    const style: Style = body.style && body.style in STYLES ? (body.style as Style) : "classic";
    const db = admin();
    const { data: l } = await db.from("listings").select("id, status").eq("id", body.listingId ?? "").eq("user_id", user.id).single();
    if (!l) throw new HttpError(404, "Listing not found.");
    if (["queued", "generating", "rendering"].includes(l.status)) throw new HttpError(409, "Wait until your videos finish, then try again.");

    const { data: all } = await db.from("shots").select("id, position, photo_path, label, sub").eq("listing_id", l.id).order("position");
    let shots = (all ?? []).slice(1);   // the opening shot shows the address, not a room name
    if (body.shotId) shots = shots.filter((s) => s.id === body.shotId);
    if (!shots.length) throw new HttpError(400, "Add a few photos first.");

    const images = await Promise.all(shots.map((s) => photo(db, s.photo_path)));
    const content: Anthropic.ContentBlockParam[] = [];
    shots.forEach((s, k) => {
      content.push({ type: "text", text: `Photo ${k + 1}:` });
      const img = images[k];
      if (img) content.push({ type: "image", source: { type: "base64", media_type: img.type, data: img.data } });
      else content.push({ type: "text", text: "(photo unavailable)" });
    });
    const others = body.shotId
      ? (all ?? []).slice(1).filter((s) => s.id !== body.shotId && s.label).map((s) => s.label)
      : [];
    content.push({
      type: "text",
      text: `Name these ${shots.length} photos.${others.length ? ` Other rooms in this video are already named: ${others.join("; ")}. Don't repeat those.` : ""}` +
        (body.shotId && shots[0].label ? ` This photo is currently called "${shots[0].label}"; write something different.` : ""),
    });

    const apiKey = process.env.ANTHROPIC_API_KEY ?? Object.entries(process.env).find(([k]) => k.toUpperCase() === "ANTHROPIC_API_KEY")?.[1];
    if (!apiKey) throw new HttpError(503, "Room names aren't set up yet.");
    const msg = await new Anthropic({ apiKey }).messages.create({
      model: MODEL,
      max_tokens: Math.min(16000, 1000 + shots.length * 200),   // ~100 tokens a photo; room to spare for big listings
      system:
        "You write the on-screen text for a real estate listing walkthrough video. Each photo gets a room name and a short detail line. " +
        `Style: ${STYLES[style]} ` +
        "Rules: describe only what you can clearly see in that photo. Never invent features, materials, brands, sizes, views or claims like " +
        "\"renovated\", \"new\" or \"custom\". If you can't tell a material, say it plainly (\"Large island\", not \"Quartz island\"). " +
        "Name: 2 to 4 words, title case, at most 24 characters. Detail: 2 to 6 words, sentence case, at most 38 characters, naming one or two " +
        "standout things in the photo. Vary the wording across photos; don't start several names the same way. No emojis, no exclamation " +
        "marks, no quotation marks. For each photo also give its room type, one of: exterior, outdoor, kitchen, living, bed, bath, other " +
        "(living covers living, family, dining and entry; outdoor covers backyard, pool, patio and porch). " +
        'Reply with JSON only: [{"photo": 1, "room": "kitchen", "name": "...", "detail": "..."}, ...] with one entry per photo, in order.',
      messages: [{ role: "user", content }],
    });
    const text = msg.content.map((b) => (b.type === "text" ? b.text : "")).join("");
    const rows = parseRows(text);
    if (!rows.length) {
      console.error("rooms: bad reply", msg.stop_reason, text.slice(0, 500));
      throw new HttpError(502, "Couldn't name the rooms. Try again.");
    }
    if (msg.stop_reason === "max_tokens") console.warn("rooms: reply cut off, kept", rows.length, "of", shots.length);

    const out: { id: string; label: string; sub: string }[] = [];
    for (const r of rows) {
      const s = shots[(Number(r.photo) || 0) - 1];
      if (!s || !r.name) continue;
      const label = clean(r.name, 28);
      let sub = clean(r.detail ?? "", 44);
      // keep the room recognisable: the Reels pick rooms and the camera picks its move from these words
      const want = String(r.room ?? "");
      const word = ROOM_WORD[want];
      if (word && role({ label, sub }) !== want) sub = sub ? `${word} · ${sub}` : word;
      out.push({ id: s.id, label, sub });
    }
    if (!out.length) throw new HttpError(502, "Couldn't name the rooms. Try again.");
    if (!body.preview) await Promise.all(out.map((o) => db.from("shots").update({ label: o.label, sub: o.sub }).eq("id", o.id)));
    return Response.json({ rooms: out });
  } catch (e) {
    return fail(e);
  }
}

type Reply = { photo?: number; room?: string; name?: string; detail?: string };

/** The JSON list from the reply. If the reply was cut off mid-list, keep every entry that came through whole. */
function parseRows(text: string): Reply[] {
  const start = text.indexOf("[");
  if (start < 0) return [];
  try {
    const all = JSON.parse(text.slice(start, text.lastIndexOf("]") + 1));
    if (Array.isArray(all)) return all;
  } catch { /* cut off: fall through and pick out the complete objects */ }
  const out: Reply[] = [];
  for (const m of text.slice(start).matchAll(/\{[^{}]*\}/g)) {
    try { out.push(JSON.parse(m[0])); } catch { /* skip a half-written entry */ }
  }
  return out;
}

function clean(s: string, max: number) {
  const t = s.replace(/["“”!]/g, "").replace(/\s+/g, " ").trim();
  return t.length <= max ? t : t.slice(0, max).replace(/\s+\S*$/, "");
}

/** The photo, shrunk to a size the AI reads quickly. */
async function photo(db: ReturnType<typeof admin>, path: string): Promise<{ type: "image/jpeg" | "image/png" | "image/webp"; data: string } | null> {
  try {
    let blob = (await db.storage.from("photos").download(path, { transform: { width: 1024, height: 1024, resize: "contain", quality: 70 } })).data;
    if (!blob) blob = (await db.storage.from("photos").download(path)).data;
    if (!blob) return null;
    let buf = Buffer.from(await blob.arrayBuffer());
    let type = (blob.type || "image/jpeg") as string;
    if (buf.length > 3_500_000 || !/^image\/(jpeg|png|webp)$/.test(type)) {
      const sharp = (await import("sharp")).default;
      buf = await sharp(buf).rotate().resize(1024, 1024, { fit: "inside" }).jpeg({ quality: 75 }).toBuffer();
      type = "image/jpeg";
    }
    return { type: type as "image/jpeg", data: buf.toString("base64") };
  } catch (e) {
    console.error("rooms: photo", path, e);
    return null;
  }
}
