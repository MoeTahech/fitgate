import "server-only";
import { createTransport } from "nodemailer";
import { isLoopbackHost } from "@/lib/loopback";
import type { EmailTransport } from "./send";

export type SmtpOptions = {
  host: string;
  port: number;
  auth?: { user: string; pass: string };
};

const IMPLICIT_TLS_PORTS = new Set([465, 2465]);

/**
 * Ports 465 and 2465 (Resend's alternative) are implicit TLS. On any other port a non-loopback
 * server must offer STARTTLS (`requireTLS`), so a stripped STARTTLS fails instead of sending
 * credentials in clear text.
 */
export function smtpTransport({ host, port, auth }: SmtpOptions): EmailTransport {
  const secure = IMPLICIT_TLS_PORTS.has(port);
  const transporter = createTransport({
    host,
    port,
    secure,
    requireTLS: !secure && !isLoopbackHost(host),
    ...(auth ? { auth: { user: auth.user, pass: auth.pass } } : {}),
  });

  return {
    async send(email) {
      await transporter.sendMail({
        from: email.from,
        to: email.to,
        subject: email.subject,
        text: email.text,
        html: email.html,
      });
    },
  };
}

/** Development mailbox: prints the plain-text email to stdout. Rejected in production by env validation. */
export function consoleTransport(): EmailTransport {
  return {
    async send(email) {
      console.info(
        ["", "──── email ────", `To: ${email.to}`, `Subject: ${email.subject}`, "", email.text, "───────────────", ""].join("\n"),
      );
    },
  };
}
