import { createElement, isValidElement, type ReactNode } from "react";
import { describe, expect, it, vi } from "vitest";

vi.mock("react", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react")>();
  return {
    ...actual,
    useState: <T,>(initial: T | (() => T)): [T, (next: T | ((prev: T) => T)) => void] => [
      typeof initial === "function" ? (initial as () => T)() : initial,
      vi.fn(),
    ],
  };
});

vi.mock("app-oabridge", () => ({
  OABridge: {
    openInAppBrowser: vi.fn(),
    openUrl: vi.fn(),
  },
}));

vi.mock("nitro-ui-renderer", () => ({
  View: (props: Record<string, unknown>) => createElement("NitroView", props),
  Text: (props: Record<string, unknown>) => createElement("NitroText", props),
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
  FileIcon: (props: Record<string, unknown>) => createElement("NitroFileIcon", props),
}));

vi.mock("../ui/Badge.tsx", () => ({
  PillBadge: (props: Record<string, unknown>) => createElement("NitroPillBadge", props),
  DiffStatBadge: (props: Record<string, unknown>) => createElement("NitroDiffStatBadge", props),
}));

vi.mock("../ui/Button.tsx", () => ({
  Button: (props: Record<string, unknown>) => createElement("NitroButton", props),
}));

vi.mock("./InlineEditDiff.tsx", () => ({
  InlineEditDiff: (props: Record<string, unknown>) => createElement("NitroInlineEditDiff", props),
}));

import {
  extractProviderLabel,
  formatApprovalArguments,
  parseApprovalPayload,
  ToolApprovalCard,
} from "./ToolCallCard.tsx";

function collectText(node: ReactNode): string[] {
  if (node === null || node === undefined || typeof node === "boolean") {
    return [];
  }
  if (typeof node === "string" || typeof node === "number") {
    return [String(node)];
  }
  if (Array.isArray(node)) {
    return node.flatMap(collectText);
  }
  if (isValidElement(node)) {
    const props = node.props as { label?: string; children?: ReactNode };
    const out: string[] = [];
    if (typeof props.label === "string") {
      out.push(props.label);
    }
    if (props.children !== undefined) {
      out.push(...collectText(props.children));
    }
    return out;
  }
  return [];
}

describe("extractProviderLabel", () => {
  it("parses dot, colon, slash, and MCP double-underscore namespaced tool names", () => {
    expect(extractProviderLabel({ toolName: "gmail.create_draft" })).toEqual({
      provider: "gmail",
      action: "create_draft",
      displayLabel: "gmail · create_draft",
    });

    expect(extractProviderLabel({ toolName: "github.create_issue" })).toEqual({
      provider: "github",
      action: "create_issue",
      displayLabel: "github · create_issue",
    });

    expect(extractProviderLabel({ toolName: "mcp__calendar__create_event" })).toEqual({
      provider: "calendar",
      action: "create_event",
      displayLabel: "calendar · create_event",
    });

    expect(extractProviderLabel({ toolName: "slack:post_message" })).toEqual({
      provider: "slack",
      action: "post_message",
      displayLabel: "slack · post_message",
    });

    expect(extractProviderLabel({ toolName: "linear/create_issue" })).toEqual({
      provider: "linear",
      action: "create_issue",
      displayLabel: "linear · create_issue",
    });
  });

  it("deduplicates appName when toolName starts with the same provider prefix", () => {
    expect(
      extractProviderLabel({
        appName: "GitHub",
        toolName: "github.create_issue",
      }),
    ).toEqual({
      provider: "GitHub",
      action: "create_issue",
      displayLabel: "GitHub · create_issue",
    });

    expect(
      extractProviderLabel({
        appName: "Linear",
        toolName: "create_issue",
      }),
    ).toEqual({
      provider: "Linear",
      action: "create_issue",
      displayLabel: "Linear · create_issue",
    });
  });

  it("extracts namespaced tools from 'Run <tool>' titles without misfiring on prose titles", () => {
    expect(extractProviderLabel({ title: "Run gmail.create_draft" })).toEqual({
      provider: "gmail",
      action: "create_draft",
      displayLabel: "gmail · create_draft",
    });

    expect(
      extractProviderLabel({ title: "Run release archive on paired workstation?" }),
    ).toEqual({
      provider: null,
      action: null,
      displayLabel: null,
    });

    expect(extractProviderLabel({ title: "Run bash" })).toEqual({
      provider: null,
      action: null,
      displayLabel: null,
    });
  });
});

describe("formatApprovalArguments", () => {
  it("sorts keys by priority (target -> subject/title -> metadata -> body -> alphabetical)", () => {
    const formatted = formatApprovalArguments({
      zeta: "last",
      body: "Ship it tomorrow.",
      alpha: "first-unprioritized",
      subject: "Q4 Release",
      to: "alice@example.com",
      cc: "bob@example.com",
    });

    expect(formatted.map((row) => row.key)).toEqual([
      "to",
      "subject",
      "cc",
      "body",
      "alpha",
      "zeta",
    ]);
  });

  it("summarizes nested objects and arrays cleanly with bounded lengths", () => {
    const formatted = formatApprovalArguments(
      {
        emptyArr: [],
        emptyObj: {},
        labels: ["bug", "ios", "p1"],
        recipients: ["a@co.com", "b@co.com", "c@co.com", "d@co.com", "e@co.com"],
        attendees: [
          { email: "alice@co.com", optional: false },
          { email: "bob@co.com", optional: true },
          { email: "carol@co.com", optional: false },
        ],
        smallMeta: { env: "prod", retries: 2 },
        bigMeta: { a: 1, b: 2, c: 3, d: 4, e: 5 },
        longBody: "x".repeat(200),
      },
      { maxValueLength: 60 },
    );

    const byKey = new Map(formatted.map((row) => [row.key, row]));

    expect(byKey.get("emptyArr")?.value).toBe("[]");
    expect(byKey.get("emptyObj")?.value).toBe("{}");
    expect(byKey.get("labels")?.value).toBe("bug, ios, p1");
    expect(byKey.get("recipients")?.value).toBe("a@co.com, b@co.com, c@co.com (+2 more)");
    expect(byKey.get("recipients")?.truncated).toBe(true);
    expect(byKey.get("attendees")?.value).toBe("[3 items: alice@co.com, bob@co.com, +1]");
    expect(byKey.get("smallMeta")?.value).toBe("{env: prod, retries: 2}");
    expect(byKey.get("bigMeta")?.value).toBe("{5 fields: a, b, c, +2}");
    expect(byKey.get("longBody")?.value.length).toBe(60);
    expect(byKey.get("longBody")?.value.endsWith("...")).toBe(true);
    expect(byKey.get("longBody")?.truncated).toBe(true);
  });

  it("redacts secrets across flat values, arrays, nested objects, and sensitive key names", () => {
    const ghToken = "ghp_1234567890abcdefghijklmnopqrstuvwxyzABCD";
    const anthropicKey = "sk-ant-api03-abcdefghijklmnopqrstuvwxyz0123456789";
    const awsKey = "AKIAIOSFODNN7EXAMPLE";
    const opaqueSecret = "super-secret-opaque-password-999";

    const formatted = formatApprovalArguments({
      body: `Use ${ghToken} and ${awsKey} for CI`,
      headers: { Authorization: `Bearer ${anthropicKey}` },
      tokens: [ghToken, "benign-value"],
      password: opaqueSecret,
    });

    const joined = formatted.map((row) => `${row.key}=${row.value}`).join("\n");
    expect(joined).not.toContain(ghToken);
    expect(joined).not.toContain(anthropicKey);
    expect(joined).not.toContain(awsKey);
    expect(joined).not.toContain(opaqueSecret);

    const byKey = new Map(formatted.map((row) => [row.key, row]));
    expect(byKey.get("body")?.value).toContain("[Redacted GitHub token]");
    expect(byKey.get("body")?.value).toContain("[Redacted AWS key]");
    expect(byKey.get("body")?.redacted).toBe(true);
    expect(byKey.get("headers")?.value).toContain("[Redacted Anthropic key]");
    expect(byKey.get("headers")?.redacted).toBe(true);
    expect(byKey.get("tokens")?.value).toContain("[Redacted GitHub token]");
    expect(byKey.get("password")?.value).toBe("[Redacted]");
    expect(byKey.get("password")?.redacted).toBe(true);
  });
});

describe("parseApprovalPayload", () => {
  it("preserves clean shell formatting for bash/terminal/legacy callers and redacts secrets", () => {
    const legacy = parseApprovalPayload({
      title: "Run release archive on paired workstation?",
      command: "bash ios/release.sh /tmp/openagents-app-release-1503",
    });
    expect(legacy.kind).toBe("shell");
    expect(legacy.command).toBe("bash ios/release.sh /tmp/openagents-app-release-1503");
    expect(legacy.args).toEqual([]);

    const shellJson = parseApprovalPayload({
      toolName: "bash",
      command: JSON.stringify({
        command: "curl -H 'Authorization: Bearer sk-proj-abcdefghijklmnopqrstuvwxyz1234567890' https://api.example.com",
      }),
    });
    expect(shellJson.kind).toBe("shell");
    expect(shellJson.command).toContain("[Redacted OpenAI key]");
    expect(shellJson.command).not.toContain("sk-proj-abcdefghijklmnopqrstuvwxyz1234567890");
    expect(shellJson.args).toEqual([]);
  });

  it("parses JSON-encoded command strings into structured key-value rows", () => {
    const parsed = parseApprovalPayload({
      title: "Run gmail.create_draft",
      command: JSON.stringify({
        body: "See you at 10am.",
        subject: "Standup",
        to: "team@openagents.com",
      }),
    });

    expect(parsed.kind).toBe("structured");
    expect(parsed.command).toBeNull();
    expect(parsed.parseWarning).toBeNull();
    expect(parsed.providerLabel.displayLabel).toBe("gmail · create_draft");
    expect(parsed.args.map((a) => [a.key, a.value])).toEqual([
      ["to", "team@openagents.com"],
      ["subject", "Standup"],
      ["body", "See you at 10am."],
    ]);
  });

  it("falls back safely on malformed JSON and still redacts embedded secrets", () => {
    const stripeKey = ["sk", "live", "1234567890abcdefghijklmnop"].join("_");
    const parsed = parseApprovalPayload({
      toolName: "stripe.create_charge",
      command: `{"amount": 5000, "apiKey": "${stripeKey}", broken`,
    });

    expect(parsed.kind).toBe("text");
    expect(parsed.parseWarning).toBe("Malformed JSON payload");
    expect(parsed.args).toEqual([]);
    expect(parsed.command).toContain("[Redacted Stripe key]");
    expect(parsed.command).not.toContain(stripeKey);
  });
});

describe("ToolApprovalCard rendering", () => {
  it("renders '$ command' for shell approvals with zero breaking changes", () => {
    const tree = ToolApprovalCard({
      hostLabel: "Paired · MacBook Pro",
      title: "Run release archive on paired workstation?",
      command: "bash ios/release.sh /tmp/release",
      initialDecision: "pending",
    });

    const texts = collectText(tree);
    expect(texts).toContain("Run release archive on paired workstation?");
    expect(texts).toContain("$ bash ios/release.sh /tmp/release");
    expect(texts).toContain("Approve");
    expect(texts).toContain("Always allow");
    expect(texts).toContain("Decline");
  });

  it("renders monochrome provider label and redacted structured rows for connector approvals", () => {
    const ghToken = "ghp_1234567890abcdefghijklmnopqrstuvwxyzABCD";
    const tree = ToolApprovalCard({
      hostLabel: "MacBook Pro",
      title: "Create GitHub issue",
      toolName: "github.create_issue",
      args: {
        repo: "OpenAgentsInc/app",
        title: "Fix scroll jump",
        body: `Debug token: ${ghToken}`,
      },
      riskLevel: "medium",
      initialDecision: "pending",
    });

    const texts = collectText(tree);
    const fullText = texts.join(" ");
    expect(texts).toContain("github · create_issue");
    expect(texts).toContain("repo");
    expect(texts).toContain("OpenAgentsInc/app");
    expect(texts).toContain("title");
    expect(texts).toContain("Fix scroll jump");
    expect(fullText).toContain("[Redacted GitHub token]");
    expect(fullText).not.toContain(ghToken);
    expect(fullText).not.toContain("$ ");
  });
});
