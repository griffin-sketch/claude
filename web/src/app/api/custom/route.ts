import { alertOwnerDetails } from "@/lib/alerts";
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
  await alertOwnerDetails(
    `Custom video request: ${tier.length}`,
    `New custom video request (${tier.length}, $${tier.price}). Details are in your email.`,
    details,
    "https://www.gettourvo.com/admin",
  );
  return Response.json({ ok: true });
}
