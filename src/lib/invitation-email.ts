import { createTransport } from "nodemailer";

export async function sendInvitationEmail(email: string, token: string, invitationId: string) {
  return sendAccountEmail(email, token, invitationId, "invite");
}

export async function sendPasswordReset(email: string, token: string, requestId: string) {
  return sendAccountEmail(email, token, requestId, "reset");
}

async function sendAccountEmail(email: string, token: string, messageId: string, kind: "invite" | "reset") {
  const { RESEND_API_KEY, INVITATION_FROM_EMAIL, NEXT_PUBLIC_APP_URL, GMAIL_USER, GMAIL_APP_PASSWORD } = process.env;
  if (!NEXT_PUBLIC_APP_URL) return "unconfigured";
  try {
    const reset = kind === "reset";
    const link = new URL(reset ? "/reset-password" : "/login", NEXT_PUBLIC_APP_URL);
    if (link.protocol !== "https:") return "unconfigured";
    if (reset) link.hash = new URLSearchParams({ token }).toString();
    else link.searchParams.set("invite", token);
    const title = reset ? "Reset your Peers Automate password" : "Join a workspace on Peers Automate";
    const details = reset
      ? "This link expires in 30 minutes. If you did not request a reset, ignore this email."
      : "Use this email address to sign in or register. This invitation expires in 7 days.";
    const message = {
      to: [email],
      subject: title,
      text: title + "\n" + link.href + "\n" + details,
      html: '<p><a href="' + link.href + '">' + title + '</a></p><p>' + details + '</p>',
    };
    const { GMAIL_CLIENT_ID, GMAIL_CLIENT_SECRET, GMAIL_REFRESH_TOKEN } = process.env;
    if (GMAIL_REFRESH_TOKEN) {
      if (!GMAIL_USER || !GMAIL_CLIENT_ID || !GMAIL_CLIENT_SECRET) return "unconfigured";
      const tokenResponse = await fetch("https://oauth2.googleapis.com/token", {
        method: "POST",
        body: new URLSearchParams({
          client_id: GMAIL_CLIENT_ID,
          client_secret: GMAIL_CLIENT_SECRET,
          refresh_token: GMAIL_REFRESH_TOKEN,
          grant_type: "refresh_token",
        }),
        signal: AbortSignal.timeout(10000),
      });
      if (!tokenResponse.ok) return "failed";
      const { access_token } = await tokenResponse.json();
      if (!access_token) return "failed";
      const composer = createTransport({ streamTransport: true, buffer: true });
      const mime = await composer.sendMail({ ...message, from: GMAIL_USER });
      const sent = await fetch("https://gmail.googleapis.com/gmail/v1/users/me/messages/send", {
        method: "POST",
        headers: { Authorization: "Bearer " + access_token, "Content-Type": "application/json" },
        body: JSON.stringify({ raw: mime.message.toString("base64url") }),
        signal: AbortSignal.timeout(15000),
      });
      return sent.ok ? "sent" : "failed";
    }
    if (GMAIL_USER || GMAIL_APP_PASSWORD) {
      const password = GMAIL_APP_PASSWORD?.replace(/\s/g, "");
      if (!GMAIL_USER || !password) return "unconfigured";
      const transport = createTransport({
        service: "gmail",
        auth: { user: GMAIL_USER, pass: password },
        connectionTimeout: 10000,
        greetingTimeout: 10000,
        socketTimeout: 15000,
      });
      const result = await transport.sendMail({ ...message, from: GMAIL_USER });
      return result.accepted.length > 0 ? "sent" : "failed";
    }
    if (!RESEND_API_KEY || !INVITATION_FROM_EMAIL) return "unconfigured";
    const response = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${RESEND_API_KEY}`,
        "Content-Type": "application/json",
        "Idempotency-Key": `${kind}/${messageId}`,
      },
      body: JSON.stringify({ ...message, from: INVITATION_FROM_EMAIL }),
      signal: AbortSignal.timeout(10000),
    });
    return response.ok ? "sent" : "failed";
  } catch {
    return "failed";
  }
}
