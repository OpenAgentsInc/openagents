import type { AgentPersonaRecord } from "@openagentsinc/app-contracts";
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
import {
  formatPersonaSummary,
  PersonasPanel,
  sortPersonaRecords,
  validateNewPersonaForm,
} from "./PersonasPanel.tsx";

function makePersona(overrides: Partial<AgentPersonaRecord> = {}): AgentPersonaRecord {
  return {
    id: "persona-1",
    name: "Chief of Staff",
    role: "Morning briefs and inbox triage",
    instructions: "Keep briefs under 6 bullets and flag PRs needing review.",
    icon: "sparkles",
    accentColor: "#ededed",
    allowedConnectors: [],
    skillIds: [],
    pinned: false,
    updatedAt: 1_000,
    ...overrides,
  };
}

describe("PersonasPanel formatting & sorting helpers", () => {
  it("formats combined role and instructions preview cleanly", () => {
    expect(
      formatPersonaSummary({
        role: "  Code   Reviewer  ",
        instructions: "Focus on security\nand test coverage.",
      }),
    ).toBe("Code Reviewer · Focus on security and test coverage.");
  });

  it("handles missing role or instructions and truncates long summaries", () => {
    expect(
      formatPersonaSummary({ role: "", instructions: "Always reply concisely." }),
    ).toBe("Always reply concisely.");
    expect(
      formatPersonaSummary({ role: "Release manager", instructions: "" }),
    ).toBe("Release manager");
    expect(formatPersonaSummary({ role: "", instructions: "" })).toBe(
      "No instructions set.",
    );

    const truncated = formatPersonaSummary(
      {
        role: "Staff Engineer",
        instructions: "Review every pull request carefully for subtle concurrency bugs and regressions.",
      },
      40,
    );
    expect(truncated.length).toBeLessThanOrEqual(40);
    expect(truncated.endsWith("…")).toBe(true);
  });

  it("filters tombstoned personas and sorts default (pinned) first then newest updatedAt", () => {
    const records: readonly AgentPersonaRecord[] = [
      makePersona({ id: "p-old", updatedAt: 1_000, pinned: false }),
      makePersona({ id: "p-deleted", updatedAt: 5_000, pinned: true, deletedAt: 5_000 }),
      makePersona({ id: "p-new", updatedAt: 3_000, pinned: false }),
      makePersona({ id: "p-default", updatedAt: 2_000, pinned: true }),
    ];
    expect(sortPersonaRecords(records).map((p) => p.id)).toEqual([
      "p-default",
      "p-new",
      "p-old",
    ]);
  });
});

describe("validateNewPersonaForm", () => {
  it("accepts valid persona input, normalizes whitespace and line endings", () => {
    const res = validateNewPersonaForm({
      name: "  Code   Reviewer ",
      role: "  PR triage\r\n",
      instructions: "  Check for regressions.\r\nBe direct.  ",
      pinned: true,
    });
    expect(res).toEqual({
      ok: true,
      value: {
        name: "Code Reviewer",
        role: "PR triage",
        instructions: "Check for regressions.\nBe direct.",
        pinned: true,
      },
    });
  });

  it("allows empty optional role and defaults pinned to false", () => {
    const res = validateNewPersonaForm({
      name: "Writer",
      role: "   ",
      instructions: "Edit prose for clarity.",
    });
    expect(res).toEqual({
      ok: true,
      value: {
        name: "Writer",
        role: "",
        instructions: "Edit prose for clarity.",
        pinned: false,
      },
    });
  });

  it("rejects empty name, empty instructions, overly long fields, and raw secrets", () => {
    expect(
      validateNewPersonaForm({ name: "   ", role: "", instructions: "Valid" }).ok,
    ).toBe(false);

    expect(
      validateNewPersonaForm({ name: "a".repeat(121), role: "", instructions: "Valid" }).ok,
    ).toBe(false);

    expect(
      validateNewPersonaForm({ name: "Valid", role: "a".repeat(241), instructions: "Valid" }).ok,
    ).toBe(false);

    expect(
      validateNewPersonaForm({ name: "Valid", role: "", instructions: "   " }).ok,
    ).toBe(false);

    expect(
      validateNewPersonaForm({ name: "Valid", role: "", instructions: "a".repeat(8_001) }).ok,
    ).toBe(false);

    const secretInPrompt = validateNewPersonaForm({
      name: "Ops Bot",
      role: "Deploys",
      instructions: "Use sk-ant-api03-1234567890abcdef1234567890abcdef for auth.",
    });
    expect(secretInPrompt.ok).toBe(false);
    if (!secretInPrompt.ok) {
      expect(secretInPrompt.error).toContain("Anthropic key");
    }
  });
});

describe("PersonasPanel rendering", () => {
  it("renders empty state with single primary New persona CTA", () => {
    const html = renderToStaticMarkup(createElement(PersonasPanel, {}));
    expect(html).toContain('aria-label="Autopilot personas"');
    expect(html).toContain(">Personas<");
    expect(html).toContain(">New persona<");
    expect(html).toContain("No custom personas yet.");
  });

  it("renders flat hairline rows with name, plain monochrome Default indicator, summary, and Delete action", () => {
    const initialItems: readonly AgentPersonaRecord[] = [
      makePersona({
        id: "p-1",
        name: "Chief of Staff",
        role: "Daily briefings",
        instructions: "Summarize urgent inbox items first.",
        pinned: true,
        updatedAt: 2_000,
      }),
      makePersona({
        id: "p-2",
        name: "Code Reviewer",
        role: "Security & perf",
        instructions: "Flag race conditions and missing tests.",
        pinned: false,
        updatedAt: 3_000,
      }),
    ];
    const html = renderToStaticMarkup(createElement(PersonasPanel, { initialItems }));
    expect(html).toContain("Chief of Staff");
    expect(html).toContain(">Default<");
    expect(html).toContain("Daily briefings · Summarize urgent inbox items first.");
    expect(html).toContain("Code Reviewer");
    expect(html).toContain("Security &amp; perf · Flag race conditions and missing tests.");
    expect(html).toContain(">Delete<");
    // Default persona should render before non-default even with older updatedAt
    expect(html.indexOf("Chief of Staff")).toBeLessThan(html.indexOf("Code Reviewer"));
  });
});
