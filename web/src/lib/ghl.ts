import "server-only";

/**
 * GoHighLevel (LeadConnector) API, for the reply agent.
 * GHL_TOKENS holds one Private Integration token per sub-account: "locationId=token,locationId=token"
 * (GHL → Settings → Private Integrations; scopes: contacts.readonly, conversations.readonly,
 * conversations/message.readonly, conversations/message.write).
 */

const BASE = "https://services.leadconnectorhq.com";

function token(locationId: string) {
  for (const pair of (process.env.GHL_TOKENS || "").split(",")) {
    const [loc, tok] = pair.split("=").map((s) => s?.trim());
    if (loc && tok && loc === locationId) return tok;
  }
  return null;
}

export function ghlReady(locationId: string) {
  return !!token(locationId);
}

async function call<T>(locationId: string, path: string, init: RequestInit & { version?: string } = {}): Promise<T> {
  const tok = token(locationId);
  if (!tok) throw new Error(`No GHL token for location ${locationId}`);
  const res = await fetch(`${BASE}${path}`, {
    ...init,
    headers: {
      Authorization: `Bearer ${tok}`,
      Version: init.version ?? "2021-04-15",
      Accept: "application/json",
      ...(init.body ? { "Content-Type": "application/json" } : {}),
    },
    signal: AbortSignal.timeout(20_000),
  });
  if (!res.ok) throw new Error(`GHL ${path.split("?")[0]} ${res.status}: ${(await res.text()).slice(0, 200)}`);
  return (await res.json()) as T;
}

export type Contact = {
  id: string; firstName?: string; lastName?: string; name?: string; phone?: string; companyName?: string;
  address1?: string; city?: string; state?: string; postalCode?: string; dnd?: boolean; tags?: string[];
};

export async function getContact(locationId: string, contactId: string) {
  const r = await call<{ contact: Contact }>(locationId, `/contacts/${encodeURIComponent(contactId)}`, { version: "2021-07-28" });
  return r.contact;
}

export type Message = {
  id: string; direction: "inbound" | "outbound"; body?: string; attachments?: string[]; dateAdded: string;
  messageType?: string; type?: number; source?: string; userId?: string; from?: string; to?: string;
};

/** The contact's SMS thread, oldest first (the last 30 messages). */
export async function getThread(locationId: string, contactId: string): Promise<Message[]> {
  const q = new URLSearchParams({ locationId, contactId, limit: "5" });
  const s = await call<{ conversations: { id: string; type?: string }[] }>(locationId, `/conversations/search?${q}`);
  const conv = s.conversations.find((c) => c.type === "TYPE_PHONE") ?? s.conversations[0];
  if (!conv) return [];
  const m = await call<{ messages: { messages: Message[] } }>(locationId, `/conversations/${conv.id}/messages?limit=30`);
  return [...(m.messages?.messages ?? [])]
    .filter((x) => x.messageType === "TYPE_SMS" || x.type === 2)
    .sort((a, b) => a.dateAdded.localeCompare(b.dateAdded));
}

export async function sendSms(locationId: string, contactId: string, message: string, fromNumber?: string | null) {
  return call<{ messageId?: string }>(locationId, "/conversations/messages", {
    method: "POST",
    body: JSON.stringify({ type: "SMS", contactId, message, ...(fromNumber ? { fromNumber } : {}) }),
  });
}

export function prettyPhone(p?: string) {
  const d = (p || "").replace(/\D/g, "").replace(/^1(?=\d{10}$)/, "");
  return d.length === 10 ? `(${d.slice(0, 3)}) ${d.slice(3, 6)}-${d.slice(6)}` : p || "";
}
