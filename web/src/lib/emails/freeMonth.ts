/**
 * "Your first month is on me" email for accounts that haven't started a plan. Table layout and inline styles so it
 * looks the same in Gmail, Outlook and Apple Mail; fonts fall back to Georgia / Helvetica where web fonts don't load.
 */
export const FREE_MONTH_SUBJECT = "Your first month of Tourvo is on me";

// Mailing address required at the bottom of marketing email (CAN-SPAM).
export const MAILING_ADDRESS = "Tourvo · 2408 Timberloch Pl, Spring, TX 77380";

export function freeMonthEmail(site = "https://www.gettourvo.com") {
  const clay = "#c4553a", ink = "#2b201c", soft = "#5b4b44", cream = "#fbf6f1", line = "#eadfd6";
  const serif = "Fraunces, Georgia, 'Times New Roman', serif";
  const sans = "Figtree, 'Helvetica Neue', Helvetica, Arial, sans-serif";
  const cta = `${site}/billing`;
  const step = (n: string, title: string, text: string) => `
    <tr><td style="padding:0 0 18px 0;">
      <table role="presentation" cellpadding="0" cellspacing="0" border="0"><tr>
        <td valign="top" style="width:34px;"><div style="width:26px;height:26px;border-radius:13px;background:${clay};color:#fff;font:700 13px/26px ${sans};text-align:center;">${n}</div></td>
        <td valign="top" style="font:15px/1.5 ${sans};color:${soft};"><b style="color:${ink};">${title}</b><br>${text}</td>
      </tr></table>
    </td></tr>`;

  const html = `<!doctype html>
<html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${FREE_MONTH_SUBJECT}</title></head>
<body style="margin:0;padding:0;background:${cream};">
<div style="display:none;max-height:0;overflow:hidden;opacity:0;">Try Tourvo free for 30 days on your next listing. Photos in, walkthrough video out.</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background:${cream};">
<tr><td align="center" style="padding:32px 16px;">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="max-width:600px;">
    <tr><td style="padding:0 4px 20px 4px;">
      <table role="presentation" cellpadding="0" cellspacing="0" border="0"><tr>
        <td style="width:36px;height:36px;border-radius:10px;background:${clay};color:#fff;font:800 20px/36px ${sans};text-align:center;">T</td>
        <td style="padding-left:10px;font:italic 600 24px/1 ${serif};color:${ink};">Tourvo</td>
      </tr></table>
    </td></tr>
    <tr><td style="background:#ffffff;border:1px solid ${line};border-radius:20px;overflow:hidden;">
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">
        <tr><td><a href="${cta}"><img src="${site}/email/free-month.gif" width="600" alt="An empty living room filling with furniture, made from one listing photo" style="display:block;width:100%;height:auto;border:0;border-radius:20px 20px 0 0;"></a></td></tr>
        <tr><td style="padding:34px 36px 8px 36px;">
          <p style="margin:0 0 10px 0;font:700 12px/1 ${sans};letter-spacing:2px;text-transform:uppercase;color:${clay};">30 days free</p>
          <h1 style="margin:0 0 16px 0;font:400 34px/1.15 ${serif};color:${ink};">Your first month is <i style="color:${clay};">on me.</i></h1>
          <p style="margin:0 0 14px 0;font:16px/1.6 ${sans};color:${soft};">Thanks for making a Tourvo account. I wanted to give you your first month free so you can try it on your next listing.</p>
          <p style="margin:0 0 24px 0;font:16px/1.6 ${sans};color:${soft};">Upload your listing photos, pick a style, and Tourvo turns them into a walkthrough video and Reels in a few minutes. No filming.</p>
        </td></tr>
        <tr><td style="padding:0 36px 8px 36px;">
          <table role="presentation" cellpadding="0" cellspacing="0" border="0">
            ${step("1", "Start your free month", "Starter plan, free for 30 days with 1 video included.")}
            ${step("2", "Add your listing photos", "Straight from your phone, Dropbox or the listing page.")}
            ${step("3", "Post your video", "A full walkthrough plus Reels, branded with your info.")}
          </table>
        </td></tr>
        <tr><td align="center" style="padding:8px 36px 12px 36px;">
          <a href="${cta}" style="display:inline-block;background:${clay};color:#ffffff;text-decoration:none;font:700 17px/1 ${sans};padding:18px 34px;border-radius:999px;">Start my free month</a>
        </td></tr>
        <tr><td align="center" style="padding:0 36px 30px 36px;font:13px/1.5 ${sans};color:#8a7a72;">You'll add a card to start. Cancel anytime before it renews; canceling during the free month ends it right away.</td></tr>
        <tr><td style="padding:22px 36px 30px 36px;border-top:1px solid ${line};font:15px/1.6 ${sans};color:${soft};">
          Want help making your first one? Just reply to this email and I'll walk you through it.<br><br>
          <span style="font:italic 600 18px/1 ${serif};color:${ink};">Griffin</span><br>
          <span style="font-size:13px;color:#8a7a72;">Tourvo · <a href="${site}" style="color:#8a7a72;">gettourvo.com</a></span>
        </td></tr>
      </table>
    </td></tr>
    <tr><td align="center" style="padding:20px 12px 0 12px;font:12px/1.6 ${sans};color:#9b8c84;">
      You're getting this because you made a Tourvo account. Reply "unsubscribe" and we won't email you offers again.<br>${MAILING_ADDRESS}
    </td></tr>
  </table>
</td></tr></table>
</body></html>`;

  const text = `Your first month is on me.

Thanks for making a Tourvo account. I wanted to give you your first month free so you can try it on your next listing.

Upload your listing photos, pick a style, and Tourvo turns them into a walkthrough video and Reels in a few minutes. No filming.

Start your free month: ${cta}
Starter plan, free for 30 days with 1 video included. You'll add a card to start, and you can cancel anytime before it renews (canceling during the free month ends it right away).

Want help making your first one? Just reply and I'll walk you through it.

Griffin
Tourvo, gettourvo.com

You're getting this because you made a Tourvo account. Reply "unsubscribe" and we won't email you offers again.
${MAILING_ADDRESS}`;
  return { subject: FREE_MONTH_SUBJECT, html, text };
}
