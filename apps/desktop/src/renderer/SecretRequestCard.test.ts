import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("@stylexjs/stylex", () => ({
  create: <T extends Record<string, unknown>>(styles: T) => styles,
  defineVars: <T extends Record<string, unknown>>(vars: T) => vars,
  defineConsts: <T extends Record<string, unknown>>(consts: T) => consts,
  createTheme: <T extends Record<string, unknown>>(_vars: unknown, overrides: T) => overrides,
  keyframes: () => "oa-anim",
  props: (...styles: unknown[]) => ({
    className: styles.filter(Boolean).length > 0 ? "stylex" : undefined,
  }),
}));
import { ChatMarkdown } from "./ChatMarkdown.tsx";
import {
  saveSecretToKeychain,
  SecretRequestCard,
  type SecretStoreWriter,
} from "./SecretRequestCard.tsx";

// Synthetic test secret built programmatically so secret scanners never trigger.
const FAKE_SECRET = ["oa", "test", "secret", "9f8e7d6c5b4a3210"].join("_");

describe("SecretRequestCard rendering", () => {
  it("renders a masked password input with autoComplete=off and a single Save to Keychain CTA", () => {
    const html = renderToStaticMarkup(
      createElement(SecretRequestCard, {
        directive: {
          key: "stripe.secret_key",
          label: "Stripe API Key",
          description: "Used to list overdue invoices in Autopilot.",
        },
      }),
    );

    expect(html).toContain('type="password"');
    expect(html).toContain('autoComplete="off"');
    expect(html).toContain('aria-label="Stripe API Key"');
    expect(html).toContain(">Stripe API Key<");
    expect(html).toContain(">stripe.secret_key<");
    expect(html).toContain("Used to list overdue invoices in Autopilot.");
    expect(html).toContain(">Show<");
    expect(html).toContain(">Save to Keychain<");
    expect(html).toContain("never enters chat history");
  });

  it("wires into ChatMarkdown for valid openagents-secret-request fenced blocks", () => {
    const markdown = [
      "Please provide your credential below:",
      "",
      "```openagents-secret-request",
      '{"key":"linear.api_key","label":"Linear API Key","description":"Read assigned issues."}',
      "```",
    ].join("\n");

    const html = renderToStaticMarkup(createElement(ChatMarkdown, { text: markdown }));
    expect(html).toContain('aria-label="Credential request: Linear API Key"');
    expect(html).toContain('data-secret-key="linear.api_key"');
    expect(html).toContain('type="password"');
    expect(html).toContain(">Save to Keychain<");
  });

  it("falls back to a standard code block when openagents-secret-request has an invalid key", () => {
    const markdown = [
      "```openagents-secret-request",
      '{"key":"../bad key","label":"Unsafe"}',
      "```",
    ].join("\n");

    const html = renderToStaticMarkup(createElement(ChatMarkdown, { text: markdown }));
    expect(html).not.toContain("data-secret-key=");
    expect(html).toContain('data-code-block="true"');
  });
});

describe("saveSecretToKeychain (fail-closed & zero-value leakage)", () => {
  it("writes directly to oa.secret.<key> and returns a zero-transcript notice without leaking value", () => {
    const setSecureItem = vi.fn(() => true);
    const writer: SecretStoreWriter = { setSecureItem };

    const res = saveSecretToKeychain("stripe.secret_key", `  ${FAKE_SECRET}  `, writer);
    expect(setSecureItem).toHaveBeenCalledTimes(1);
    expect(setSecureItem).toHaveBeenCalledWith("oa.secret.stripe.secret_key", FAKE_SECRET);
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.key).toBe("stripe.secret_key");
      expect(res.storageKey).toBe("oa.secret.stripe.secret_key");
      expect(res.notice).toContain("stripe.secret_key");
      expect(res.notice).toContain("{ provided: true }");
      expect(res.notice).not.toContain(FAKE_SECRET);
      expect(JSON.stringify(res)).not.toContain(FAKE_SECRET);
    }
  });

  it("fails closed when setSecureItem returns false without leaking the secret value", () => {
    const setSecureItem = vi.fn(() => false);
    const writer: SecretStoreWriter = { setSecureItem };

    const res = saveSecretToKeychain("github.pat", FAKE_SECRET, writer);
    expect(setSecureItem).toHaveBeenCalledWith("oa.secret.github.pat", FAKE_SECRET);
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.error).toContain("Keychain refused");
      expect(res.error).not.toContain(FAKE_SECRET);
    }
  });

  it("fails closed when setSecureItem throws or Keychain bridge is unavailable", () => {
    const throwingWriter: SecretStoreWriter = {
      setSecureItem: () => {
        throw new Error(`disk write error for ${FAKE_SECRET}`);
      },
    };
    const threw = saveSecretToKeychain("github.pat", FAKE_SECRET, throwingWriter);
    expect(threw.ok).toBe(false);
    if (!threw.ok) {
      expect(threw.error).toContain("Keychain storage failed");
      expect(threw.error).not.toContain(FAKE_SECRET);
    }

    const unavailable = saveSecretToKeychain("github.pat", FAKE_SECRET, null);
    expect(unavailable.ok).toBe(false);
    if (!unavailable.ok) {
      expect(unavailable.error).toContain("unavailable");
      expect(unavailable.error).not.toContain(FAKE_SECRET);
    }
  });

  it("rejects invalid keys and empty values before touching setSecureItem", () => {
    const setSecureItem = vi.fn(() => true);
    const writer: SecretStoreWriter = { setSecureItem };

    expect(saveSecretToKeychain("bad key!", FAKE_SECRET, writer).ok).toBe(false);
    expect(saveSecretToKeychain("__proto__", FAKE_SECRET, writer).ok).toBe(false);
    expect(saveSecretToKeychain("valid.key", "   ", writer).ok).toBe(false);
    expect(setSecureItem).not.toHaveBeenCalled();
  });
});
