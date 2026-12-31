import type { AutopilotAuditAction, AutopilotAuditEntry } from "@openagentsinc/app-contracts";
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
  AuditLogPanel,
  filterAuditEntries,
  formatAuditActionLabel,
  formatAuditTimestamp,
} from "./AuditLogPanel.tsx";

function makeEntry(overrides: Partial<AutopilotAuditEntry> = {}): AutopilotAuditEntry {
  return {
    id: "audit-1",
    timestamp: "2026-12-31T10:30:00.000Z",
    action: "routine.run",
    summary: "Ran Morning PR Check",
    status: "ok",
    ...overrides,
  };
}

describe("AuditLogPanel formatting & filtering helpers", () => {
  it("maps every AutopilotAuditAction to a human-readable label", () => {
    const cases: ReadonlyArray<readonly [AutopilotAuditAction, string]> = [
      ["routine.run", "Routine run"],
      ["routine.skipped_gate", "Gate skipped"],
      ["routine.failed", "Routine failed"],
      ["morning_brief.dispatched", "Morning Brief"],
      ["memory.upsert", "Memory saved"],
      ["memory.delete", "Memory deleted"],
      ["persona.upsert", "Persona updated"],
      ["persona.delete", "Persona deleted"],
      ["secret.saved", "Secret saved"],
      ["config.updated", "Config updated"],
      ["storage.recovered", "Storage recovered"],
    ];

    for (const [action, expected] of cases) {
      expect(formatAuditActionLabel(action)).toBe(expected);
    }
  });

  it("formats relative and short timestamps cleanly", () => {
    const now = Date.parse("2026-12-31T12:00:00.000Z");
    expect(formatAuditTimestamp("not-a-date", now)).toBe("");
    expect(formatAuditTimestamp("2026-12-31T11:59:40.000Z", now)).toBe("Just now");
    expect(formatAuditTimestamp("2026-12-31T11:45:00.000Z", now)).toBe("15m ago");
    expect(formatAuditTimestamp("2026-12-31T09:00:00.000Z", now)).toBe("3h ago");
    expect(formatAuditTimestamp("2026-12-29T12:00:00.000Z", now)).toBe("2d ago");

    const older = formatAuditTimestamp("2026-12-10T12:00:00.000Z", now);
    expect(older.length).toBeGreaterThan(0);
    expect(older).not.toContain("ago");
  });

  it("filters by status, sorts newest-first, and respects optional limit", () => {
    const entries: readonly AutopilotAuditEntry[] = [
      makeEntry({
        id: "e-old",
        timestamp: "2026-12-31T08:00:00.000Z",
        status: "ok",
      }),
      makeEntry({
        id: "e-skip",
        timestamp: "2026-12-31T10:00:00.000Z",
        action: "routine.skipped_gate",
        status: "skipped",
      }),
      makeEntry({
        id: "e-err",
        timestamp: "2026-12-31T11:00:00.000Z",
        action: "routine.failed",
        status: "error",
      }),
      makeEntry({
        id: "e-new",
        timestamp: "2026-12-31T09:00:00.000Z",
        status: "ok",
      }),
    ];

    expect(filterAuditEntries(entries).map((e) => e.id)).toEqual([
      "e-err",
      "e-skip",
      "e-new",
      "e-old",
    ]);
    expect(filterAuditEntries(entries, "ok").map((e) => e.id)).toEqual([
      "e-new",
      "e-old",
    ]);
    expect(filterAuditEntries(entries, "skipped").map((e) => e.id)).toEqual([
      "e-skip",
    ]);
    expect(filterAuditEntries(entries, "error").map((e) => e.id)).toEqual([
      "e-err",
    ]);
    expect(filterAuditEntries(entries, "all", 2).map((e) => e.id)).toEqual([
      "e-err",
      "e-skip",
    ]);
  });
});

describe("AuditLogPanel rendering", () => {
  it("renders empty state with Refresh button", () => {
    const html = renderToStaticMarkup(createElement(AuditLogPanel, {}));
    expect(html).toContain('aria-label="Autopilot activity log"');
    expect(html).toContain(">Activity<");
    expect(html).toContain(">Refresh<");
    expect(html).toContain("No recent Autopilot activity yet.");
  });

  it("renders flat hairline rows with human-readable action, monochrome status, and summary", () => {
    const initialEntries: readonly AutopilotAuditEntry[] = [
      makeEntry({
        id: "a-1",
        timestamp: "2026-12-31T09:00:00.000Z",
        action: "memory.upsert",
        summary: "Saved preference: Keep briefs under 6 bullets.",
        status: "ok",
      }),
      makeEntry({
        id: "a-2",
        timestamp: "2026-12-31T10:00:00.000Z",
        action: "routine.skipped_gate",
        summary: "Skipped Inbox Triage during quiet hours.",
        status: "skipped",
      }),
      makeEntry({
        id: "a-3",
        timestamp: "2026-12-31T11:00:00.000Z",
        action: "routine.failed",
        summary: "Nightly Repo Check exited with code 1.",
        status: "error",
      }),
    ];

    const html = renderToStaticMarkup(
      createElement(AuditLogPanel, { initialEntries }),
    );
    expect(html).toContain(">Routine failed<");
    expect(html).toContain('data-status="error">error<');
    expect(html).toContain("Nightly Repo Check exited with code 1.");
    expect(html).toContain(">Gate skipped<");
    expect(html).toContain('data-status="skipped">skipped<');
    expect(html).toContain("Skipped Inbox Triage during quiet hours.");
    expect(html).toContain(">Memory saved<");
    expect(html).toContain('data-status="ok">ok<');
    expect(html).toContain("Saved preference: Keep briefs under 6 bullets.");
    // Newest entry should render before older entries
    expect(html.indexOf("Routine failed")).toBeLessThan(html.indexOf("Gate skipped"));
    expect(html.indexOf("Gate skipped")).toBeLessThan(html.indexOf("Memory saved"));
  });

  it("respects statusFilter prop during SSR rendering", () => {
    const initialEntries: readonly AutopilotAuditEntry[] = [
      makeEntry({
        id: "a-ok",
        action: "secret.saved",
        summary: "Saved GITHUB_TOKEN to Keychain.",
        status: "ok",
      }),
      makeEntry({
        id: "a-err",
        action: "routine.failed",
        summary: "Build watcher failed.",
        status: "error",
      }),
    ];

    const html = renderToStaticMarkup(
      createElement(AuditLogPanel, { initialEntries, statusFilter: "error" }),
    );
    expect(html).toContain("Build watcher failed.");
    expect(html).not.toContain("Saved GITHUB_TOKEN");
  });
});
