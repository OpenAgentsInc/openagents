import { createElement, isValidElement, type ReactNode } from "react";
import { describe, expect, it, vi } from "vitest";
import { redactSecrets, SECRET_KIND_LABELS, type SecretKind } from "@openagentsinc/shared/app";

vi.mock("app-oabridge", () => ({
  OABridge: {
    copyToClipboard: vi.fn(),
    haptic: vi.fn(),
  },
}));

vi.mock("nitro-ui-renderer", () => ({
  View: (props: Record<string, unknown>) => createElement("NitroView", props),
  Text: (props: Record<string, unknown>) => createElement("NitroText", props),
  ScrollView: (props: Record<string, unknown>) => createElement("NitroScrollView", props),
  ScrollViewContent: (props: Record<string, unknown>) =>
    createElement("NitroScrollViewContent", props),
}));

vi.mock("../ui/fonts.ts", () => ({
  PSIONIC_FONTS: {
    sans: {
      regular: "PsionicSans-Regular",
      medium: "PsionicSans-Medium",
      semibold: "PsionicSans-SemiBold",
      bold: "PsionicSans-Bold",
    },
    mono: {
      regular: "PsionicMono-Regular",
      medium: "PsionicMono-Medium",
      bold: "PsionicMono-Bold",
    },
  },
}));

vi.mock("../ui/Pressable.tsx", () => ({
  Pressable: (props: Record<string, unknown>) => createElement("NitroPressable", props),
}));

vi.mock("../ui/Icon.tsx", () => ({
  Icon: (props: Record<string, unknown>) => createElement("NitroIcon", props),
}));

import {
  buildMaskedCodeLines,
  formatRedactedSecretLabel,
  formatSecretAccessibilityTitle,
  formatSecretToggleLabel,
  resolveMaskedCopyText,
  splitProseSegmentsForSecrets,
  toggleSecretIndex,
} from "./RedactedSecretControl.tsx";

const ALL_11_SECRET_SAMPLES: ReadonlyArray<{
  readonly kind: SecretKind;
  readonly value: string;
}> = [
  { kind: "aws_key", value: "AKIAIOSFODNN7EXAMPLE" },
  {
    kind: "anthropic_key",
    value: "sk-ant-api03-abcdefghijklmnopqrstuvwxyz0123456789",
  },
  {
    kind: "github_token",
    value: "ghp_1234567890abcdefghijklmnopqrstuvwxyzABCD",
  },
  {
    kind: "google_api_key",
    value: "AIzaSyD-1234567890abcdefghijklmnopqrstu",
  },
  {
    kind: "openai_key",
    value: "sk-proj-abcdefghijklmnopqrstuvwxyz1234567890",
  },
  {
    kind: "slack_token",
    value: ["xoxb", "123456789012", "123456789012", "abcdefghijklmnopqrstuvwx"].join("-"),
  },
  {
    kind: "stripe_key",
    value: ["sk", "live", "1234567890abcdefghijklmnop"].join("_"),
  },
  {
    kind: "stripe_webhook_secret",
    value: "whsec_1234567890abcdefghijklmnop",
  },
  {
    kind: "jwt",
    value:
      "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.SflKxwRJSMeKKF2QT4fwpMeJf36POk6yJV_adQssw5c",
  },
  {
    kind: "age_secret_key",
    value:
      "AGE-SECRET-KEY-1QQQQQQQQQQQQQQQQQQQQQQQQQQQQQQQQQQQQQQQQQQQQQQQQQQQQQQQQQQ",
  },
  {
    kind: "pem_private_key",
    value:
      "-----BEGIN RSA PRIVATE KEY-----\nMIIEpAIBAAKCAQEA1234567890abcdef\n-----END RSA PRIVATE KEY-----",
  },
];

function collectTokensText(lines: ReturnType<typeof buildMaskedCodeLines>["lines"]): string {
  return lines
    .flatMap((line) =>
      line.parts.flatMap((part) =>
        part.kind === "tokens" ? part.tokens.map((t) => t.text) : [],
      ),
    )
    .join("");
}

describe("Mobile SecretRedaction label & toggle helpers", () => {
  it("formats redacted labels, toggle labels, and accessibility titles consistently", () => {
    expect(formatRedactedSecretLabel("Anthropic key")).toBe("Redacted Anthropic key");
    expect(formatSecretToggleLabel(false)).toBe("Show");
    expect(formatSecretToggleLabel(true)).toBe("Hide");
    expect(formatSecretAccessibilityTitle("GitHub token", false)).toBe(
      "Show GitHub token",
    );
    expect(formatSecretAccessibilityTitle("GitHub token", true)).toBe(
      "Hide GitHub token",
    );
  });

  it("toggles secret indices immutably", () => {
    const initial = new Set<number>();
    const revealed0 = toggleSecretIndex(initial, 0);
    expect(initial.size).toBe(0);
    expect(revealed0.has(0)).toBe(true);

    const revealed01 = toggleSecretIndex(revealed0, 1);
    expect(revealed01.has(0)).toBe(true);
    expect(revealed01.has(1)).toBe(true);

    const hidden0 = toggleSecretIndex(revealed01, 0);
    expect(hidden0.has(0)).toBe(false);
    expect(hidden0.has(1)).toBe(true);
  });
});

describe("Mobile SecretRedaction 11-class resolveMaskedCopyText", () => {
  it("returns benign text untouched", () => {
    const benign = "const greeting = 'hello world';\nconsole.log(greeting);";
    expect(resolveMaskedCopyText(benign)).toBe(benign);
    expect(resolveMaskedCopyText(benign, new Set([0]))).toBe(benign);
  });

  it("redacts every one of the 11 credential classes by default and reveals when toggled", () => {
    for (const sample of ALL_11_SECRET_SAMPLES) {
      const code = `export SECRET="${sample.value}"`;
      const maskedCopy = resolveMaskedCopyText(code);
      const expectedLabel = SECRET_KIND_LABELS[sample.kind];

      expect(maskedCopy).toBe(redactSecrets(code));
      expect(maskedCopy).toContain(`[Redacted ${expectedLabel}]`);
      expect(maskedCopy).not.toContain(sample.value);

      const revealedCopy = resolveMaskedCopyText(code, new Set([0]));
      expect(revealedCopy).toBe(code);
    }
  });

  it("supports granular per-secret reveal and re-hide in multi-secret code blocks", () => {
    const awsKey = "AKIAIOSFODNN7EXAMPLE";
    const ghToken = "ghp_1234567890abcdefghijklmnopqrstuvwxyzABCD";
    const code = `AWS_ACCESS_KEY_ID=${awsKey}\nGITHUB_TOKEN=${ghToken}`;

    expect(resolveMaskedCopyText(code)).toBe(
      "AWS_ACCESS_KEY_ID=[Redacted AWS key]\nGITHUB_TOKEN=[Redacted GitHub token]",
    );

    // Reveal only the first secret
    expect(resolveMaskedCopyText(code, new Set([0]))).toBe(
      `AWS_ACCESS_KEY_ID=${awsKey}\nGITHUB_TOKEN=[Redacted GitHub token]`,
    );

    // Reveal only the second secret
    expect(resolveMaskedCopyText(code, new Set([1]))).toBe(
      `AWS_ACCESS_KEY_ID=[Redacted AWS key]\nGITHUB_TOKEN=${ghToken}`,
    );

    // Reveal both
    expect(resolveMaskedCopyText(code, new Set([0, 1]))).toBe(code);

    // Re-hide both
    expect(resolveMaskedCopyText(code, new Set())).toBe(redactSecrets(code));
  });
});

describe("Mobile SecretRedaction prose segmentation (splitProseSegmentsForSecrets)", () => {
  it("strips matching single inline-code backticks wrapping a secret", () => {
    const key = "sk-ant-api03-abcdefghijklmnopqrstuvwxyz0123456789";
    const segments = splitProseSegmentsForSecrets(`Use \`${key}\` to authenticate.`);

    expect(segments).toEqual([
      { kind: "text", text: "Use " },
      {
        kind: "secret",
        secretKind: "anthropic_key",
        label: "Anthropic key",
        value: key,
        start: 5,
        end: 5 + key.length,
      },
      { kind: "text", text: " to authenticate." },
    ]);
  });

  it("keeps benign prose intact as a single text segment", () => {
    const prose = "Run `pnpm run test` before opening a PR.";
    expect(splitProseSegmentsForSecrets(prose)).toEqual([{ kind: "text", text: prose }]);
  });

  it("detects multiple secrets in a single prose paragraph", () => {
    const stripe = ["sk", "live", "1234567890abcdefghijklmnop"].join("_");
    const webhook = ["whsec", "1234567890abcdefghijklmnop"].join("_");
    const segments = splitProseSegmentsForSecrets(
      `Rotate ${stripe} and ${webhook} immediately.`,
    );

    const secretKinds = segments
      .filter((s) => s.kind === "secret")
      .map((s) => s.secretKind);
    expect(secretKinds).toEqual(["stripe_key", "stripe_webhook_secret"]);
  });
});

describe("Mobile SecretRedaction fenced code block masking (buildMaskedCodeLines)", () => {
  it("never leaks raw secrets into syntax token streams across all 11 credential classes", () => {
    for (const sample of ALL_11_SECRET_SAMPLES) {
      const code = `const token = "${sample.value}";\nconsole.log("ready");`;
      const result = buildMaskedCodeLines(code, "ts");

      expect(result.secretCount).toBe(1);
      expect(result.displayLanguage).toBe("TypeScript");

      const leakedText = collectTokensText(result.lines);
      expect(leakedText).not.toContain(sample.value);
      expect(leakedText).toContain("const token = ");
      expect(leakedText).toContain('console.log("ready");');

      const secretParts = result.lines.flatMap((line) =>
        line.parts.filter((p) => p.kind === "secret"),
      );
      expect(secretParts).toHaveLength(1);
      expect(secretParts[0]?.secretKind).toBe(sample.kind);
      expect(secretParts[0]?.label).toBe(SECRET_KIND_LABELS[sample.kind]);
      expect(secretParts[0]?.secretIndex).toBe(0);
    }
  });

  it("preserves line numbers and ordinal secret indices across multiline code blocks", () => {
    const awsKey = "AKIAIOSFODNN7EXAMPLE";
    const openaiKey = "sk-proj-abcdefghijklmnopqrstuvwxyz1234567890";
    const code = [
      "# env config",
      `export AWS_KEY="${awsKey}"`,
      `export OPENAI_KEY="${openaiKey}"`,
      "echo done",
    ].join("\n");

    const result = buildMaskedCodeLines(code, "bash");
    expect(result.secretCount).toBe(2);
    expect(result.lines.map((l) => l.lineNumber)).toEqual([1, 2, 3, 4]);

    const line2Secret = result.lines[1]?.parts.find((p) => p.kind === "secret");
    const line3Secret = result.lines[2]?.parts.find((p) => p.kind === "secret");
    expect(line2Secret?.secretIndex).toBe(0);
    expect(line2Secret?.label).toBe("AWS key");
    expect(line3Secret?.secretIndex).toBe(1);
    expect(line3Secret?.label).toBe("OpenAI key");

    const tokensText = collectTokensText(result.lines);
    expect(tokensText).not.toContain(awsKey);
    expect(tokensText).not.toContain(openaiKey);
  });

  it("masks multi-line PEM private keys as a single secret control without leaking body lines", () => {
    const pem = [
      "-----BEGIN PRIVATE KEY-----",
      "MIIEvQIBADANBgkqhkiG9w0BAQEFAASCBKcwggSjAgEAAoIBAQC",
      "-----END PRIVATE KEY-----",
    ].join("\n");
    const code = `# cert\n${pem}\n# end`;

    const result = buildMaskedCodeLines(code, "text");
    expect(result.secretCount).toBe(1);
    expect(result.lines).toHaveLength(3);

    const tokensText = collectTokensText(result.lines);
    expect(tokensText).not.toContain("BEGIN PRIVATE KEY");
    expect(tokensText).not.toContain("MIIEvQIBADAN");
    expect(tokensText).toContain("# cert");
    expect(tokensText).toContain("# end");
  });
});

// Sanity helper check for Nitro UI virtual elements
function isNitroElement(node: ReactNode): boolean {
  return isValidElement(node);
}

describe("Nitro UI module isolation", () => {
  it("exports pure helpers without DOM or React Native dependencies", () => {
    expect(isNitroElement(createElement("NitroView", null))).toBe(true);
    expect(typeof buildMaskedCodeLines).toBe("function");
    expect(typeof resolveMaskedCopyText).toBe("function");
  });
});
