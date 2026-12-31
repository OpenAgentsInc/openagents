import { describe, expect, it } from "vitest";
import {
  buildSecretProvidedNotice,
  buildSecretProvidedPayload,
  isSecretRequestFenceLanguage,
  isValidSecretKey,
  MAX_SECRET_DESCRIPTION_LENGTH,
  MAX_SECRET_LABEL_LENGTH,
  parseSecretRequestBlock,
  SECRET_REQUEST_BLOCK_LANG,
  SECRET_STORAGE_KEY_PREFIX,
  toSecretStorageKey,
} from "./secretRequest.ts";

describe("secretRequest (zero-transcript directive parser)", () => {
  it("validates strict safe secret key names", () => {
    expect(isValidSecretKey("stripe.api_key")).toBe(true);
    expect(isValidSecretKey("github:token-prod")).toBe(true);
    expect(isValidSecretKey("A")).toBe(true);
    expect(isValidSecretKey("a".repeat(96))).toBe(true);

    expect(isValidSecretKey("")).toBe(false);
    expect(isValidSecretKey("a".repeat(97))).toBe(false);
    expect(isValidSecretKey("has space")).toBe(false);
    expect(isValidSecretKey("../etc/passwd")).toBe(false);
    expect(isValidSecretKey("key\nnewline")).toBe(false);
    expect(isValidSecretKey("__proto__")).toBe(false);
    expect(isValidSecretKey("constructor")).toBe(false);
    expect(isValidSecretKey("prototype")).toBe(false);
    expect(isValidSecretKey(123)).toBe(false);
    expect(isValidSecretKey(null)).toBe(false);
  });

  it("prefixes Keychain storage keys with oa.secret. and rejects invalid keys", () => {
    expect(SECRET_STORAGE_KEY_PREFIX).toBe("oa.secret.");
    expect(toSecretStorageKey("linear.api_key")).toBe("oa.secret.linear.api_key");
    expect(() => toSecretStorageKey("bad key!")).toThrow(RangeError);
  });

  it("matches openagents-secret-request fence language case-insensitively", () => {
    expect(isSecretRequestFenceLanguage(SECRET_REQUEST_BLOCK_LANG)).toBe(true);
    expect(isSecretRequestFenceLanguage("  OpenAgents-Secret-Request  ")).toBe(true);
    expect(isSecretRequestFenceLanguage("json")).toBe(false);
    expect(isSecretRequestFenceLanguage("")).toBe(false);
  });

  it("parses valid directive blocks and sanitizes label, description, and placeholder", () => {
    const raw = JSON.stringify({
      key: "stripe.secret_key",
      label: "  Stripe\tSecret\nKey\u0007  ",
      description: "Used to fetch\r\noverdue invoices.\u0000",
      placeholder: "  sk_live_...  ",
      value: "SHOULD_NEVER_BE_FORWARDED",
    });

    const parsed = parseSecretRequestBlock(raw);
    expect(parsed).toEqual({
      key: "stripe.secret_key",
      label: "Stripe Secret Key",
      description: "Used to fetch overdue invoices.",
      placeholder: "sk_live_...",
    });
    expect("value" in (parsed as unknown as Record<string, unknown>)).toBe(false);
  });

  it("falls back to key as label and caps overly long display text", () => {
    const parsed = parseSecretRequestBlock(
      JSON.stringify({
        key: "openai.api_key",
        label: "   ",
        description: "x".repeat(MAX_SECRET_DESCRIPTION_LENGTH + 50),
      }),
    );
    expect(parsed).not.toBeNull();
    expect(parsed?.label).toBe("openai.api_key");
    expect(parsed?.description?.length).toBeLessThanOrEqual(MAX_SECRET_DESCRIPTION_LENGTH);
    expect(parsed?.description?.endsWith("…")).toBe(true);

    const longLabel = parseSecretRequestBlock(
      JSON.stringify({
        key: "aws.secret",
        label: "L".repeat(MAX_SECRET_LABEL_LENGTH + 25),
      }),
    );
    expect(longLabel?.label.length).toBeLessThanOrEqual(MAX_SECRET_LABEL_LENGTH);
    expect(longLabel?.label.endsWith("…")).toBe(true);
  });

  it("returns null for malformed JSON, non-objects, or unsafe keys", () => {
    expect(parseSecretRequestBlock("")).toBeNull();
    expect(parseSecretRequestBlock("{not json")).toBeNull();
    expect(parseSecretRequestBlock("[]")).toBeNull();
    expect(parseSecretRequestBlock("null")).toBeNull();
    expect(parseSecretRequestBlock(JSON.stringify({ key: "" }))).toBeNull();
    expect(parseSecretRequestBlock(JSON.stringify({ key: "bad/key" }))).toBeNull();
    expect(parseSecretRequestBlock(JSON.stringify({ key: "__proto__" }))).toBeNull();
  });

  it("builds zero-transcript confirmation notices guaranteed never to include secret values", () => {
    const notice = buildSecretProvidedNotice("github.pat");
    expect(notice).toBe('Saved secret "github.pat" directly to Keychain ({ provided: true }).');

    const payload = buildSecretProvidedPayload("github.pat");
    expect(payload).toEqual({
      key: "github.pat",
      provided: true,
      notice,
    });

    expect(() => buildSecretProvidedNotice("invalid key")).toThrow(RangeError);
  });
});
