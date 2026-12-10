/** Sends app email through Resend's HTTP API (no package needed). */

export const DEFAULT_MAIL_FROM = "DoneYet <hello@mail.doneyet.me>";

const HTML_ESCAPES: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
const escapeHtml = (text: string) => text.replace(/[&<>"']/g, (c) => HTML_ESCAPES[c]!);

/** Emails a new-family link; true once Resend accepts it. Never logs the key. */
export async function sendInviteEmail(opts: {
  apiKey: string;
  from: string;
  to: string;
  name: string;
  link: string;
  idempotencyKey: string;
  fetch?: typeof fetch;
}): Promise<boolean> {
  const { name, link } = opts;
  const text = [
    `Hi ${name},`,
    "",
    "Here is your link to start your family on DoneYet:",
    link,
    "",
    "Open it on your phone. The link works once.",
    "",
    "—",
    "",
    `Chào ${name},`,
    "",
    "Đây là link để bạn lập nhà trên DoneYet:",
    link,
    "",
    "Mở link trên điện thoại. Link chỉ dùng được một lần.",
    "",
    "DoneYet",
  ].join("\n");
  const block = (hi: string, line: string, open: string) => `<p>${hi}</p><p>${line}</p>`
    + `<p><a href="${link}" style="font-size:18px;font-weight:700;color:#BF5520">${link}</a></p><p>${open}</p>`;
  const html = `<div style="font-family:system-ui,sans-serif;font-size:16px;line-height:1.5;color:#1F1B16;max-width:480px">`
    + block(`Hi ${escapeHtml(name)},`, "Here is your link to start your family on DoneYet:", "Open it on your phone. The link works once.")
    + `<hr style="border:0;border-top:1px solid #ddd;margin:24px 0">`
    + block(`Chào ${escapeHtml(name)},`, "Đây là link để bạn lập nhà trên DoneYet:", "Mở link trên điện thoại. Link chỉ dùng được một lần.")
    + `<p style="color:#6b6258">DoneYet</p></div>`;
  try {
    const response = await (opts.fetch ?? fetch)("https://api.resend.com/emails", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${opts.apiKey}`,
        "Content-Type": "application/json",
        // Resend refuses requests with no User-Agent.
        "User-Agent": "doneyet",
        "Idempotency-Key": opts.idempotencyKey,
      },
      // A hung call would keep the request marked sent; give up and let it wait again.
      signal: AbortSignal.timeout(15_000),
      body: JSON.stringify({ from: opts.from, to: opts.to, subject: "Your DoneYet family link · Link lập nhà DoneYet", html, text }),
    });
    if (response.ok) return true;
    const body = await response.json().catch(() => ({})) as { name?: string };
    console.error(`MAIL_FAILED ${response.status} ${body.name ?? ""}`);
    return false;
  } catch (error) {
    console.error(`MAIL_FAILED ${String(error)}`);
    return false;
  }
}
