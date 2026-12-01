import { randomUUID } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import { APP_NAME } from "@/lib/brand";
import { env } from "@/lib/env";
import { deleteMessages, waitForSubject } from "../../../tests/support/mailpit";
import { createEmailSender, EmailDeliveryError, sendEmail, type EmailTransport } from "./send";
import { smtpTransport } from "./transports";

const message = {
  to: "member@example.test",
  subject: "Subject",
  text: "Open https://example.test/reset?token=secret-token",
  html: "<p>Open</p>",
};

afterEach(() => {
  vi.restoreAllMocks();
});

describe("createEmailSender", () => {
  it("sends with the configured sender", async () => {
    const send = vi.fn<EmailTransport["send"]>().mockResolvedValue();
    const from = { name: "Example Gym", address: "no-reply@example.test" };
    await createEmailSender({ send }, from)(message);
    expect(send).toHaveBeenCalledWith({ ...message, from });
  });

  it("throws a generic error and never logs the address or link", async () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const failure = Object.assign(new Error(`Recipient ${message.to} rejected: ${message.text}`), {
      code: "EENVELOPE",
      responseCode: 550,
    });
    const sender = createEmailSender(
      { send: () => Promise.reject(failure) },
      { name: "Example Gym", address: "no-reply@example.test" },
    );

    const result = sender(message);
    await expect(result).rejects.toBeInstanceOf(EmailDeliveryError);
    await expect(result).rejects.toThrow(/^Email delivery failed$/);

    const output = JSON.stringify(logged.mock.calls);
    expect(output).toContain("EENVELOPE");
    expect(output).not.toContain(message.to);
    expect(output).not.toContain("secret-token");
  });
});

describe("smtpTransport", () => {
  it("delivers to the development SMTP server", async () => {
    if (env.EMAIL_TRANSPORT !== "smtp") throw new Error("EMAIL_TRANSPORT must be smtp for this test");
    const id = randomUUID();
    const to = `smtp-${id}@example.test`;
    const subject = `smtp-test ${id}`;
    const sender = createEmailSender(smtpTransport({ host: env.SMTP_HOST, port: env.SMTP_PORT }), {
      name: "Example Gym",
      address: "no-reply@example.test",
    });

    try {
      await sender({ ...message, to, subject });
      const found = await waitForSubject(subject);
      expect(found).toHaveLength(1);
      expect(found[0].To[0].Address).toBe(to);
      expect(found[0].From).toEqual({ Name: "Example Gym", Address: "no-reply@example.test" });
    } finally {
      await deleteMessages(to);
    }
  });
});

describe("sendEmail", () => {
  it("sends from the app name and the configured address", async () => {
    if (env.EMAIL_TRANSPORT !== "smtp") throw new Error("EMAIL_TRANSPORT must be smtp for this test");
    const id = randomUUID();
    const to = `sender-${id}@example.test`;
    const subject = `sender-test ${id}`;

    try {
      await sendEmail({ ...message, to, subject });
      const found = await waitForSubject(subject);
      expect(found).toHaveLength(1);
      expect(found[0].From).toEqual({ Name: APP_NAME, Address: env.EMAIL_FROM_ADDRESS });
    } finally {
      await deleteMessages(to);
    }
  });
});
