/* Outgoing mail, which exists for one message: the password reset link.
 *
 * Configured from SMTP_URL (e.g. smtps://user:pass@smtp.example.com:465) and
 * MAIL_FROM — the same names Project Hub uses for its own mail, so the two read
 * alike in the secrets list. Project Hub does not pass its own to apps; these
 * are the journal's own production secrets.
 *
 * nodemailer is imported lazily so a dev loop without SMTP never loads it.
 */

export interface Mail {
  to: string;
  subject: string;
  text: string;
}

export type Transport = (mail: Mail) => Promise<void>;

export interface MailConfig {
  smtpUrl: string;
  from: string;
  /** Where the journal is reached from outside, prefix included, no trailing
   *  slash: https://apps.example.dev/platform/p0123456789abcdef */
  publicUrl: string;
}

/** The reset link's origin comes from here and NEVER from the request. A link
 *  built from Host or X-Forwarded-Host is the classic reset-poisoning hole:
 *  ask for a reset with a forged host, and the operator's own inbox receives a
 *  genuine token pointing at the attacker's server. */
export function mailConfig(): MailConfig | string {
  const smtpUrl = process.env["SMTP_URL"] ?? "";
  const from = process.env["MAIL_FROM"] ?? "";
  const publicUrl = (process.env["PUBLIC_URL"] ?? "").trim().replace(/\/+$/, "");
  if (smtpUrl === "") return "SMTP_URL is not set";
  if (from === "") return "MAIL_FROM is not set";
  if (!/^https?:\/\/[^\s"'<>]+$/.test(publicUrl)) return "PUBLIC_URL is not an http(s) URL";
  return { smtpUrl, from, publicUrl };
}

let override: Transport | undefined;

/** Tests swap the transport here; nothing else should. */
export function useTransport(t: Transport | undefined): void {
  override = t;
}

export async function sendMail(config: MailConfig, mail: Mail): Promise<void> {
  if (override !== undefined) return override(mail);
  const { createTransport } = await import("nodemailer");
  await createTransport(config.smtpUrl).sendMail({ from: config.from, ...mail });
}
