import { describe, expect, it } from "vitest";
import { guardMessage, scan } from "../src/guard";

const blocked: ReadonlyArray<readonly [string, string]> = [
  ["Visa spaced", "card 4111 1111 1111 1111"],
  ["Visa plain", "4111111111111111"],
  ["Mastercard dashed", "5555-5555-5555-4444"],
  ["Amex", "3782-822463-10005"],
  ["account no", "account number 000123456789"],
  ["routing", "routing # 021000021"],
  ["IBAN", "GB82WEST12345698765432"],
  ["SSN", "SSN 123-45-6789"],
  ["OpenAI key", "sk-proj-abcdefghijklmnopqrstuvwxyz123456"],
  ["Anthropic key", "sk-ant-api03-abcdefghijklmnopqrstuvwx"],
  ["Stripe key", "sk_live_51Habcdefghijklmnop"],
  ["AWS key", "AKIAIOSFODNN7EXAMPLE"],
  ["GitHub token", "ghp_abcdefghijklmnopqrstuvwxyz0123456789"],
  ["Slack token", "xoxb-1234567890-abcdefghij"],
  ["Google key", "AIzaSyA-abcdefghijklmnopqrstuvwxyz12345"],
  ["private key", "-----BEGIN RSA PRIVATE KEY-----"],
  ["bearer", "Authorization: Bearer abcdefghijklmnopqrstuvwxyz"],
  ["password=", "password=hunter2hunter2"],
  ["password:", "my password: CorrectHorse"],
  ["password is", "the wifi password is hunter22"],
  ["api key:", "api key: 9f8e7d6c5b4a"],
  ["token =", "token = abcd1234efgh"],
  ["JWT", "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U"],
  ["mixed long token", "Ab3dEf6hIj9kLm2nOp5qRs8tUv1wXy4zAb7c"],
];

const allowed: readonly string[] = [
  "picked blue for the logo",
  "Call the office at 513-417-3313 tomorrow",
  "Order #4111111111111112 shipped", // fails Luhn
  "Invoice 2026-1234 paid on 2026-12-01",
  "dev window 2016-2021 2022-2026",
  "site id dfe2bf9f-eb8f-4437-bc78-2d121744a294",
  "https://cortex.example.workers.dev/health",
  "Paid $20.00 on the card ending 4242",
  "We use a password manager for all keys",
  "token budget is 4000 per call",
  "Reset password flow ships Friday",
];

describe("safety filter", () => {
  it.each(blocked)("blocks %s", (_name, text) => {
    expect(scan({ notes: text })).not.toBeNull();
  });
  it.each(allowed)("allows: %s", (text) => {
    expect(scan({ notes: text })).toBeNull();
  });
  it("reports the nested field path, never the value", () => {
    const hit = scan({ a: { b: ["fine", "4111 1111 1111 1111"] } });
    expect(hit).toEqual({ field: "a.b[1]", kind: "a payment card number" });
    expect(guardMessage(hit!)).not.toContain("4111");
  });
  it("refuses the brain's own secret even if it looks harmless", () => {
    const secret = "aaaaaaaabbbbbbbbccccccccdddddddd";
    expect(scan({ text: `link https://x.dev/mcp/${secret}` }, secret)?.kind).toBe("this brain's own secret lock");
    expect(scan({ text: "nothing here" }, secret)).toBeNull();
  });
  it("gives a clear, actionable message", () => {
    const msg = guardMessage({ field: "text", kind: "a payment card number" });
    expect(msg).toMatch(/^Not saved: field "text" looks like a payment card number/);
    expect(msg).toMatch(/try again/);
  });
});
