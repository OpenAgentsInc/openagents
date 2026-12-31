import type { MemoryRecord } from "@openagentsinc/app-contracts";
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
  filterMemoryRecords,
  formatMemoryCategory,
  formatMemoryScope,
  formatMemoryUpdatedAt,
  MEMORY_CATEGORIES,
  MemoryPanel,
  sortMemoryRecords,
  validateNewMemoryForm,
} from "./MemoryPanel.tsx";

describe("MemoryPanel formatting helpers", () => {
  it("formats all memory categories with clean human labels", () => {
    expect(MEMORY_CATEGORIES).toEqual(["preference", "project", "work", "fact"]);
    expect(formatMemoryCategory("preference")).toBe("Preference");
    expect(formatMemoryCategory("project")).toBe("Project");
    expect(formatMemoryCategory("work")).toBe("Work");
    expect(formatMemoryCategory("fact")).toBe("Fact");
  });

  it("formats global, agent, and project memory scopes concisely", () => {
    expect(formatMemoryScope("global")).toBe("Global");
    expect(formatMemoryScope("agent:chief-of-staff")).toBe("Agent · chief-of-staff");
    expect(formatMemoryScope("project:openagents-app")).toBe("Project · openagents-app");
  });

  it("formats relative updatedAt timestamps across minutes, hours, days, and dates", () => {
    const now = Date.UTC(2026, 11, 31, 12, 0, 0);
    expect(formatMemoryUpdatedAt(now - 10_000, now)).toBe("Just now");
    expect(formatMemoryUpdatedAt(now - 5 * 60_000, now)).toBe("5m ago");
    expect(formatMemoryUpdatedAt(now - 3 * 60 * 60_000, now)).toBe("3h ago");
    expect(formatMemoryUpdatedAt(now - 2 * 24 * 60 * 60_000, now)).toBe("2d ago");
    const older = formatMemoryUpdatedAt(now - 20 * 24 * 60 * 60_000, now);
    expect(older.length).toBeGreaterThan(0);
    expect(formatMemoryUpdatedAt(0, now)).toBe("");
  });

  it("filters out tombstoned items and sorts active memories newest first", () => {
    const records: readonly MemoryRecord[] = [
      { id: "m1", text: "Older", category: "fact", scope: "global", updatedAt: 1000 },
      {
        id: "m2",
        text: "Deleted",
        category: "work",
        scope: "global",
        updatedAt: 3000,
        deletedAt: 3000,
      },
      { id: "m3", text: "Newest", category: "preference", scope: "global", updatedAt: 2000 },
    ];
    expect(sortMemoryRecords(records).map((r) => r.id)).toEqual(["m3", "m1"]);
  });

  it("filters memories by category tab and case-insensitive search query", () => {
    const records: readonly MemoryRecord[] = [
      { id: "m1", text: "Keep briefs under 6 bullets.", category: "preference", scope: "global", updatedAt: 3000 },
      { id: "m2", text: "Use pnpm workspace filters.", category: "project", scope: "project:app", updatedAt: 2000 },
      { id: "m3", text: "Flag failing CI checks.", category: "work", scope: "agent:autopilot", updatedAt: 1000 },
      { id: "m4", text: "Deleted fact.", category: "fact", scope: "global", updatedAt: 4000, deletedAt: 4000 },
    ];

    expect(filterMemoryRecords(records, "all", "").map((r) => r.id)).toEqual(["m1", "m2", "m3"]);
    expect(filterMemoryRecords(records, "project", "").map((r) => r.id)).toEqual(["m2"]);
    expect(filterMemoryRecords(records, "all", "PNPM").map((r) => r.id)).toEqual(["m2"]);
    expect(filterMemoryRecords(records, "all", "autopilot").map((r) => r.id)).toEqual(["m3"]);
    expect(filterMemoryRecords(records, "work", "pnpm")).toEqual([]);
  });
});

describe("validateNewMemoryForm", () => {
  it("accepts valid memory input, normalizes line endings and whitespace, and defaults scope", () => {
    const res = validateNewMemoryForm({
      category: "preference",
      text: "  Keep morning briefs under 6 bullets.\r\nFlag PRs first.  ",
    });
    expect(res).toEqual({
      ok: true,
      value: {
        category: "preference",
        text: "Keep morning briefs under 6 bullets.\nFlag PRs first.",
        scope: "global",
      },
    });
  });

  it("accepts scoped agent and project memory records", () => {
    const agentRes = validateNewMemoryForm({
      category: "work",
      text: "Prioritize CI failures.",
      scope: "agent:autopilot",
    });
    expect(agentRes.ok).toBe(true);
    if (agentRes.ok) {
      expect(agentRes.value.scope).toBe("agent:autopilot");
    }

    const projectRes = validateNewMemoryForm({
      category: "project",
      text: "Use pnpm workspace filters.",
      scope: "project:app",
    });
    expect(projectRes.ok).toBe(true);
    if (projectRes.ok) {
      expect(projectRes.value.scope).toBe("project:app");
    }
  });

  it("rejects empty text, overly long text, invalid category, invalid scope, and raw secrets", () => {
    expect(
      validateNewMemoryForm({ category: "fact", text: "   " }).ok,
    ).toBe(false);

    expect(
      validateNewMemoryForm({ category: "fact", text: "a".repeat(2_001) }).ok,
    ).toBe(false);

    expect(
      validateNewMemoryForm({
        category: "invalid" as unknown as "fact",
        text: "Valid text",
      }).ok,
    ).toBe(false);

    expect(
      validateNewMemoryForm({
        category: "fact",
        text: "Valid text",
        scope: "workspace:bad" as unknown as "global",
      }).ok,
    ).toBe(false);

    const secretRes = validateNewMemoryForm({
      category: "fact",
      text: "My Anthropic key is sk-ant-api03-1234567890abcdef1234567890abcdef",
    });
    expect(secretRes.ok).toBe(false);
    if (!secretRes.ok) {
      expect(secretRes.error).toContain("Anthropic key");
    }
  });
});

describe("MemoryPanel rendering", () => {
  it("renders empty state with single primary Add memory CTA, category tabs, search, and calm copy", () => {
    const html = renderToStaticMarkup(createElement(MemoryPanel, {}));
    expect(html).toContain('aria-label="Autopilot memory"');
    expect(html).toContain(">Memory<");
    expect(html).toContain(">Add memory<");
    expect(html).toContain(">All<");
    expect(html).toContain(">Preferences<");
    expect(html).toContain(">Projects<");
    expect(html).toContain(">Work<");
    expect(html).toContain(">Facts<");
    expect(html).toContain('aria-label="Search memories"');
    expect(html).toContain("No saved memories yet.");
    expect(html).toContain(
      "Autopilot remembers preferences, ongoing projects, and key facts you save here.",
    );
  });

  it("renders flat hairline rows with content, category, scope, Edit, and Delete actions", () => {
    const initialItems: readonly MemoryRecord[] = [
      {
        id: "mem-1",
        text: "Always draft replies before sending email.",
        category: "preference",
        scope: "global",
        updatedAt: Date.now() - 120_000,
      },
      {
        id: "mem-2",
        text: "Desktop uses node:sqlite in WAL mode.",
        category: "project",
        scope: "project:app",
        updatedAt: Date.now() - 600_000,
      },
    ];
    const html = renderToStaticMarkup(createElement(MemoryPanel, { initialItems }));
    expect(html).toContain("Always draft replies before sending email.");
    expect(html).toContain("Preference");
    expect(html).toContain("Global");
    expect(html).toContain("Desktop uses node:sqlite in WAL mode.");
    expect(html).toContain("Project · app");
    expect(html).toContain(">Edit<");
    expect(html).toContain(">Delete<");
  });
});
