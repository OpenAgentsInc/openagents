import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("@stylexjs/stylex", () => ({
  create: <T extends Record<string, unknown>>(styles: T) => styles,
  defineVars: <T extends Record<string, unknown>>(vars: T) => vars,
  createTheme: <T extends Record<string, unknown>>(_vars: unknown, overrides: T) => overrides,
  props: (...styles: unknown[]) => ({
    className: styles.some(Boolean) ? "stylex" : undefined,
  }),
}));

import { UI_KIT_REGISTRY } from "./contracts/index.ts";
import * as dom from "./dom/index.ts";
import { UI_KIT_FIXTURES } from "./fixtures/index.ts";
import {
  filterAuditEntries,
  filterMemoryRecords,
  formatAuditActionLabel,
  formatBoundaryError,
  formatOfferScheduleLabel,
  formatPersonaSummary,
  formatRoutineStatus,
  saveSecretToKeychain,
  validateNewMemoryForm,
  validateNewPersonaForm,
  validateNewRoutineForm,
} from "./models/index.ts";

describe("@openagentsinc/ui-kit registry & fixtures", () => {
  it("contains all 13 canonical components with unique ids and names", () => {
    expect(UI_KIT_REGISTRY.length).toBe(13);
    const ids = new Set(UI_KIT_REGISTRY.map((entry) => entry.id));
    const names = new Set(UI_KIT_REGISTRY.map((entry) => entry.name));
    expect(ids.size).toBe(13);
    expect(names.size).toBe(13);
  });

  it("exports a matching DOM component and fixture entry for every registry item", () => {
    for (const entry of UI_KIT_REGISTRY) {
      expect(typeof (dom as Record<string, unknown>)[entry.name]).toBe("function");
      const fixtureGroup = UI_KIT_FIXTURES[entry.id];
      expect(fixtureGroup).toBeDefined();
      expect("default" in fixtureGroup).toBe(true);
    }
  });

  it("renders all 13 DOM components cleanly from their default fixtures via SSR", () => {
    expect(renderToStaticMarkup(createElement(dom.Switch, UI_KIT_FIXTURES["switch"].checked))).toContain(
      'role="switch"',
    );
    expect(
      renderToStaticMarkup(createElement(dom.HairlineRow, UI_KIT_FIXTURES["hairline-row"].default)),
    ).toContain("Morning Brief");
    expect(
      renderToStaticMarkup(
        createElement(dom.SectionHeader, UI_KIT_FIXTURES["section-header"].default),
      ),
    ).toContain("Add memory");
    expect(
      renderToStaticMarkup(createElement(dom.EmptyState, UI_KIT_FIXTURES["empty-state"].default)),
    ).toContain("No saved memories yet.");
    expect(
      renderToStaticMarkup(createElement(dom.FilterTabs, UI_KIT_FIXTURES["filter-tabs"].default)),
    ).toContain('role="tablist"');
    expect(
      renderToStaticMarkup(createElement(dom.SearchInput, UI_KIT_FIXTURES["search-input"].default)),
    ).toContain('aria-label="Search memories"');
    expect(
      renderToStaticMarkup(
        createElement(
          dom.ErrorBoundary,
          { scope: UI_KIT_FIXTURES["error-boundary"].default.scope },
          createElement("span", null, UI_KIT_FIXTURES["error-boundary"].default.healthyLabel),
        ),
      ),
    ).toContain("Conversation stream healthy");
    expect(
      renderToStaticMarkup(
        createElement(dom.SecretRequestCard, UI_KIT_FIXTURES["secret-request-card"].default),
      ),
    ).toContain("Save to Keychain");
    expect(
      renderToStaticMarkup(
        createElement(dom.OfferRoutineCard, UI_KIT_FIXTURES["offer-routine-card"].default),
      ),
    ).toContain("Enable routine");
    expect(
      renderToStaticMarkup(createElement(dom.MemoryPanel, UI_KIT_FIXTURES["memory-panel"].default)),
    ).toContain("Keep morning briefs");
    expect(
      renderToStaticMarkup(
        createElement(dom.RoutinesPanel, UI_KIT_FIXTURES["routines-panel"].default),
      ),
    ).toContain("PR Review Watch");
    expect(
      renderToStaticMarkup(
        createElement(dom.PersonasPanel, UI_KIT_FIXTURES["personas-panel"].default),
      ),
    ).toContain("Chief of Staff");
    expect(
      renderToStaticMarkup(
        createElement(dom.AuditLogPanel, UI_KIT_FIXTURES["audit-log-panel"].default),
      ),
    ).toContain("Morning Brief");
  });
});

describe("@openagentsinc/ui-kit pure models", () => {
  it("validates memory, routine, and persona forms cleanly", () => {
    expect(
      validateNewMemoryForm({ category: "preference", text: "Keep replies concise." }).ok,
    ).toBe(true);
    expect(
      validateNewRoutineForm({
        title: "Morning Brief",
        cronExpression: "0 8 * * 1-5",
        prompt: "Summarize priorities",
        targetKind: "auto-hybrid",
        timezone: "UTC",
      }).ok,
    ).toBe(true);
    expect(
      validateNewPersonaForm({
        name: "Reviewer",
        role: "Security",
        instructions: "Flag race conditions.",
      }).ok,
    ).toBe(true);
  });

  it("formats audit, routine, persona, offer, secret, and error helpers", () => {
    expect(formatAuditActionLabel("secret.saved")).toBe("Secret saved");
    expect(formatRoutineStatus("succeeded")).toEqual({ label: "Completed", tone: "ok" });
    expect(formatOfferScheduleLabel({ cron: "0 8 * * *", timezone: "UTC" })).toBe("0 8 * * * · UTC");
    expect(formatPersonaSummary({ role: "Ops", instructions: "Stay calm." })).toBe("Ops · Stay calm.");
    expect(filterMemoryRecords(UI_KIT_FIXTURES["memory-panel"].default.initialItems ?? [], "project").length).toBe(1);
    expect(filterAuditEntries(UI_KIT_FIXTURES["audit-log-panel"].default.initialEntries ?? [], "error").length).toBe(1);
    expect(formatBoundaryError("  Line 1\nLine 2  ")).toBe("Line 1 Line 2");
    expect(saveSecretToKeychain("bad key!", "val", null).ok).toBe(false);
  });
});
