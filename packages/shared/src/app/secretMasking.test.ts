import { describe, expect, it } from "vitest";
import {
  containsSecret,
  detectSecrets,
  redactSecrets,
  scrubDiagnosticRoute,
  SECRET_KIND_LABELS,
  splitTextWithSecrets,
} from "./secretMasking.ts";

// Synthetic fixtures built programmatically so repository secret scanners never trigger.
const FX = {
  aws: ["AKIA", "0123456789ABCDEF"].join(""),
  anthropic: ["sk", "ant", "api03", "AbCdEfGhIjKlMnOpQrStUvWxYz012345"].join("-"),
  githubClassic: ["ghp", "a1b2c3d4e5f6g7h8i9j0k1l2m3n4o5p6q7r8"].join("_"),
  githubPat: ["github", "pat", "11ABCDEFG0123456789_abcdefghijklmnop"].join("_"),
  google: ["AIza", "SyA0123456789_abcdefghijklmnopqrstu"].join(""),
  openaiProj: ["sk", "proj", "0123456789abcdefghijklmnopqrstuvwxyz"].join("-"),
  openaiLegacy: ["sk", "0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKL"].join("-"),
  slackBot: ["xoxb", "1234567890", "1234567890123", "abcdefghijklmnop"].join("-"),
  slackApp: ["xapp", "1", "A0123456789", "1234567890123", "abcdef0123456789"].join("-"),
  stripeLive: ["sk", "live", "0123456789abcdefghijklmnop"].join("_"),
  stripeTest: ["rk", "test", "0123456789abcdefghijklmnop"].join("_"),
  stripeWebhook: ["whsec", "0123456789abcdefghijklmnop"].join("_"),
  jwt: [
    "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9",
    "eyJzdWIiOiIxMjM0NTY3ODkwIiwibmFtZSI6Ik9wZW5BZ2VudHMifQ",
    "SflKxwRJSMeKKF2QT4fwpMeJf36POk6yJV_adQssw5c",
  ].join("."),
  age: ["AGE", "SECRET", "KEY", `1${"Q".repeat(58)}`].join("-"),
  pem: [
    ["-----BEGIN", "RSA PRIVATE KEY-----"].join(" "),
    "MIIEowIBAAKCAQEA0123456789abcdef",
    ["-----END", "RSA PRIVATE KEY-----"].join(" "),
  ].join("\n"),
};

describe("secretMasking (11-class client-side detector)", () => {
  it("detects all 11 credential classes with accurate kind and label", () => {
    const cases: ReadonlyArray<readonly [string, keyof typeof SECRET_KIND_LABELS]> = [
      [FX.aws, "aws_key"],
      [FX.anthropic, "anthropic_key"],
      [FX.githubClassic, "github_token"],
      [FX.githubPat, "github_token"],
      [FX.google, "google_api_key"],
      [FX.openaiProj, "openai_key"],
      [FX.openaiLegacy, "openai_key"],
      [FX.slackBot, "slack_token"],
      [FX.slackApp, "slack_token"],
      [FX.stripeLive, "stripe_key"],
      [FX.stripeTest, "stripe_key"],
      [FX.stripeWebhook, "stripe_webhook_secret"],
      [FX.jwt, "jwt"],
      [FX.age, "age_secret_key"],
      [FX.pem, "pem_private_key"],
    ];

    for (const [secret, expectedKind] of cases) {
      const text = `prefix ${secret} suffix`;
      const matches = detectSecrets(text);
      expect(matches).toHaveLength(1);
      expect(matches[0]?.kind).toBe(expectedKind);
      expect(matches[0]?.label).toBe(SECRET_KIND_LABELS[expectedKind]);
      expect(matches[0]?.value).toBe(secret);
      expect(matches[0]?.start).toBe(7);
      expect(matches[0]?.end).toBe(7 + secret.length);
      expect(containsSecret(text)).toBe(true);
    }
  });

  it("prefers Anthropic over generic OpenAI for sk-ant- keys and resolves multiple secrets in order", () => {
    const text = `ANTHROPIC=${FX.anthropic}\nOPENAI=${FX.openaiProj}\nAWS=${FX.aws}`;
    const matches = detectSecrets(text);
    expect(matches.map((m) => m.kind)).toEqual(["anthropic_key", "openai_key", "aws_key"]);
    expect(redactSecrets(text)).toBe(
      "ANTHROPIC=[Redacted Anthropic key]\nOPENAI=[Redacted OpenAI key]\nAWS=[Redacted AWS key]",
    );
  });

  it("splits text into alternating plain text and secret segments cleanly", () => {
    const text = `Use key ${FX.stripeLive} and webhook ${FX.stripeWebhook}.`;
    const segments = splitTextWithSecrets(text);
    expect(segments).toEqual([
      { kind: "text", text: "Use key " },
      {
        kind: "secret",
        secretKind: "stripe_key",
        label: "Stripe key",
        value: FX.stripeLive,
        start: 8,
        end: 8 + FX.stripeLive.length,
      },
      { kind: "text", text: " and webhook " },
      {
        kind: "secret",
        secretKind: "stripe_webhook_secret",
        label: "Stripe webhook secret",
        value: FX.stripeWebhook,
        start: 8 + FX.stripeLive.length + 13,
        end: 8 + FX.stripeLive.length + 13 + FX.stripeWebhook.length,
      },
      { kind: "text", text: "." },
    ]);
  });

  it("avoids false positives on ordinary prose, URLs, short tokens, and git SHAs", () => {
    const benign = [
      "Commit 8a24c2d fixed the localBridge HTTP turn wrapper.",
      "Visit https://openagents.com/docs/autopilot for details.",
      "sk-short and AKIA123 are not real credentials.",
      "eyJshort.eyJshort.sig is too short to be a JWT.",
      "AGE-SECRET-KEY-1SHORT is invalid bech32 length.",
    ].join("\n");

    expect(detectSecrets(benign)).toEqual([]);
    expect(containsSecret(benign)).toBe(false);
    expect(splitTextWithSecrets(benign)).toEqual([{ kind: "text", text: benign }]);
    expect(redactSecrets(benign)).toBe(benign);
  });

  it("scrubs declarative diagnostic routes (invite/:seg, oauth/callback) and sensitive query params", () => {
    expect(
      scrubDiagnosticRoute("GET https://app.openagents.com/invite/inv_99887766?ref=email"),
    ).toBe("GET https://app.openagents.com/invite/:seg");

    expect(
      scrubDiagnosticRoute(
        "Redirect openagents://oauth/callback?code=4/0AeaYSH&state=xyz123#frag",
      ),
    ).toBe("Redirect openagents://oauth/callback");

    expect(
      scrubDiagnosticRoute("POST /api/v1/sync?access_token=topsecret123&cursor=42"),
    ).toBe("POST /api/v1/sync?access_token=:redacted&cursor=42");

    expect(
      scrubDiagnosticRoute(`Failed calling /hooks with ${FX.githubClassic}`),
    ).toBe("Failed calling /hooks with [Redacted GitHub token]");

    expect(
      scrubDiagnosticRoute("/teams/acme/share/secret-token-99/view", [
        { pattern: "share/:seg" },
      ]),
    ).toBe("/teams/acme/share/:seg/view");
  });
});
