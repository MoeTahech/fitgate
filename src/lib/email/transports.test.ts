import { afterEach, describe, expect, it, vi } from "vitest";

const { createTransport } = vi.hoisted(() => ({
  createTransport: vi.fn((options: Record<string, unknown>) => ({ options, sendMail: vi.fn() })),
}));

vi.mock("nodemailer", () => ({ createTransport }));

import { smtpTransport } from "./transports";

function optionsFor(...args: Parameters<typeof smtpTransport>) {
  smtpTransport(...args);
  const call = createTransport.mock.lastCall;
  if (!call) throw new Error("createTransport was not called");
  return call[0];
}

afterEach(() => {
  createTransport.mockClear();
});

describe("smtpTransport options", () => {
  it("uses implicit TLS on 465 without requireTLS", () => {
    const options = optionsFor({ host: "smtp.example.test", port: 465 });
    expect(options).toMatchObject({ host: "smtp.example.test", port: 465, secure: true, requireTLS: false });
  });

  it("uses implicit TLS on 2465 without requireTLS", () => {
    expect(optionsFor({ host: "smtp.example.test", port: 2465 })).toMatchObject({ secure: true, requireTLS: false });
  });

  it("requires STARTTLS on 587 to a remote host", () => {
    expect(optionsFor({ host: "smtp.example.test", port: 587 })).toMatchObject({ secure: false, requireTLS: true });
  });

  it("uses neither for a loopback server and sends no auth", () => {
    for (const host of ["localhost", "127.0.0.1", "::1"]) {
      const options = optionsFor({ host, port: 1025 });
      expect(options).toMatchObject({ secure: false, requireTLS: false });
      expect(options).not.toHaveProperty("auth");
    }
  });

  it("passes auth only when it is set", () => {
    const auth = { user: "resend", pass: "re_test_key" };
    expect(optionsFor({ host: "smtp.example.test", port: 465, auth })).toMatchObject({ auth });
    expect(optionsFor({ host: "smtp.example.test", port: 465 })).not.toHaveProperty("auth");
  });
});
