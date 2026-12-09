import { alertOwnerDetails } from "@/lib/alerts";
import { admin, fail, HttpError, isAdmin, requireUser } from "@/lib/server";
import { CUSTOM_TIERS } from "@/lib/custom";

export const runtime = "nodejs";

const clean = (v: unknown, max: number) => String(v ?? "").replace(/[\u0000-\u001f]+/g, " ").trim().slice(0, max);

/** A realtor asks for a custom video. No account needed: Griffin gets the details and follows up by text. */
export async function POST(req: Request) {
  const body = await req.json().catch(() => null);
  if (!body || body.company_site) return Response.json({ ok: true });   // bots fill the hidden field
  const name = clean(body.name, 120), phone = clean(body.phone, 40), email = clean(body.email, 160);
  const listing = clean(body.listing, 400), notes = clean(body.notes, 1500), festive = body.festive === true;
  const tier = CUSTOM_TIERS.find((t) => t.id === body.length) ?? CUSTOM_TIERS[0];
  if (!name || !listing || (!phone && !email)) {
    return Response.json({ error: "Add your name, the listing, and a phone number or email." }, { status: 400 });
  }
  const details = [
    `Name: ${name}`, phone && `Phone: ${phone}`, email && `Email: ${email}`,
    `Listing: ${listing}`, `Length: ${tier.length} ($${tier.price})`, festive && "Holiday look: yes",
    notes && `Notes: ${notes}`,
  ].filter(Boolean).join("\n");
  console.log("custom video request\n" + details);
  const { error } = await admin().from("custom_requests").insert({
    name, phone: phone || null, email: email || null, listing, length: tier.length, price: tier.price, festive, notes: notes || null,
  });
  if (error) console.error("custom request not saved:", error.message);
  await alertOwnerDetails(
    `Custom video request: ${tier.length}`,
    `New custom video request (${tier.length}, $${tier.price}). See Admin → Custom requests.`,
    details,
    "https://www.gettourvo.com/admin?tab=custom",
  );
  return Response.json({ ok: true });
}

/** Owner only: GET lists the requests; PATCH { id, status } marks one contacted / done / dismissed. */
export async function GET(request: Request) {
  try {
    const user = await requireUser(request);
    if (!isAdmin(user)) throw new HttpError(403, "Owner only.");
    const { data, error } = await admin().from("custom_requests").select("*").order("created_at", { ascending: false }).limit(200);
    if (error) throw new HttpError(500, error.message.includes("custom_requests") ? "Run migration 0030 in Supabase first." : error.message);
    return Response.json({ requests: data ?? [] });
  } catch (e) {
    return fail(e);
  }
}

export async function PATCH(request: Request) {
  try {
    const user = await requireUser(request);
    if (!isAdmin(user)) throw new HttpError(403, "Owner only.");
    const body = (await request.json().catch(() => ({}))) as { id?: string; status?: string };
    if (!body.id || !["new", "contacted", "done", "dismissed"].includes(body.status ?? "")) throw new HttpError(400, "Bad request.");
    const { error } = await admin().from("custom_requests").update({ status: body.status }).eq("id", body.id);
    if (error) throw new HttpError(500, error.message);
    return Response.json({ ok: true });
  } catch (e) {
    return fail(e);
  }
}
