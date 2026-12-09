import "server-only";

/**
 * Tell the owner something needs a look: a phone push (NTFY_TOPIC) and/or an email (AGENT_ALERT_EMAIL,
 * falling back to SIGNUP_ALERT_EMAIL; needs RESEND_API_KEY). The push goes through ntfy's public server,
 * so it carries no phone numbers or links to private data.
 */
export async function alertOwner(title: string, message: string, link: string) {
  await Promise.allSettled([push(title, message, link), mail(title, message, link)]);
}

/** Same, but personal details (names, phone numbers) go only in the email, never through the public push. */
export async function alertOwnerDetails(title: string, pushMessage: string, emailMessage: string, link: string) {
  await Promise.allSettled([push(title, pushMessage, link), mail(title, emailMessage, link)]);
}

async function push(title: string, message: string, click: string) {
  const topic = process.env.NTFY_TOPIC?.trim();
  if (!topic) return;
  await fetch(`https://ntfy.sh/${encodeURIComponent(topic)}`, {
    method: "POST",
    body: message,
    headers: { Title: title, Tags: "robot", Click: click },
  });
}

async function mail(title: string, message: string, link: string) {
  const to = (process.env.AGENT_ALERT_EMAIL || process.env.SIGNUP_ALERT_EMAIL)?.trim();
  const key = process.env.RESEND_API_KEY?.trim();
  if (!to || !key) return;
  const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);
  await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      from: process.env.EMAIL_FROM?.trim() || "Tourvo <onboarding@resend.dev>",
      to: [to],
      subject: title,
      html: `<p style="font-family:Helvetica,Arial,sans-serif;font-size:16px;line-height:1.6">${esc(message).replace(/\n/g, "<br>")}</p>
<p><a href="${link}" style="font-family:Helvetica,Arial,sans-serif;color:#C4553A;font-weight:700">Open Tourvo</a></p>`,
    }),
  });
}
