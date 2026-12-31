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
    className: styles.some(Boolean) ? "stylex" : undefined,
  }),
}));

vi.mock("nitro-ui-core", () => ({
  Platform: { OS: "ios" },
}));

vi.mock("nitro-ui-renderer", () => ({
  GestureRecognizerState: { Began: 1 },
  TapGestureRecognizer: class {
    isEnabled = true;
    onTap?: () => void;
  },
  LongPressGestureRecognizer: class {
    isEnabled = true;
    minimumPressDuration = 0.45;
    onLongPress?: () => void;
  },
  View: (props: Record<string, unknown>) =>
    createElement("div", { "data-nitro": "View" }, props.children as never),
  Text: (props: Record<string, unknown>) =>
    createElement("span", { "data-nitro": "Text" }, props.children as never),
  TextInput: (props: Record<string, unknown>) =>
    createElement("input", {
      "data-nitro": "TextInput",
      placeholder: props.placeholder as string | undefined,
      defaultValue: props.defaultValue as string | undefined,
    }),
  ScrollView: (props: Record<string, unknown>) =>
    createElement("div", { "data-nitro": "ScrollView" }, props.children as never),
  ScrollViewContent: (props: Record<string, unknown>) =>
    createElement("div", { "data-nitro": "ScrollViewContent" }, props.children as never),
}));

import { UI_KIT_REGISTRY } from "./contracts/index.ts";
import * as dom from "./dom/index.ts";
import * as nativeUi from "./native/index.ts";
import { UI_KIT_FIXTURES } from "./fixtures/index.ts";
import {
  advanceStreamCursor,
  canSubmitComposer,
  filterAuditEntries,
  filterBranchNames,
  filterMemoryRecords,
  filterModelFamilies,
  formatAuditActionLabel,
  formatBoundaryError,
  formatElapsedSeconds,
  formatOfferScheduleLabel,
  formatPersonaSummary,
  formatRoutineStatus,
  formatTodoProgressSummary,
  formatToolVerb,
  resolveAssistantErrorState,
  resolveRevealLength,
  saveSecretToKeychain,
  shortenDisplayPath,
  stabilizeStreamingMarkdown,
  validateNewMemoryForm,
  validateNewPersonaForm,
  validateNewRoutineForm,
} from "./models/index.ts";

describe("@openagentsinc/ui-kit registry & fixtures", () => {
  it("contains all 18 canonical components with unique ids and names", () => {
    expect(UI_KIT_REGISTRY.length).toBe(18);
    const ids = new Set(UI_KIT_REGISTRY.map((entry) => entry.id));
    const names = new Set(UI_KIT_REGISTRY.map((entry) => entry.name));
    expect(ids.size).toBe(18);
    expect(names.size).toBe(18);
  });

  it("exports matching DOM & Native components and fixture entries for every registry item", () => {
    const nativeEntries = UI_KIT_REGISTRY.filter((entry) => entry.platforms.includes("native"));
    expect(nativeEntries.length).toBe(14);
    for (const entry of UI_KIT_REGISTRY) {
      if (entry.platforms.includes("dom")) {
        expect(typeof (dom as Record<string, unknown>)[entry.name]).toBe("function");
      }
      if (entry.platforms.includes("native")) {
        expect(typeof (nativeUi as Record<string, unknown>)[entry.name]).toBe("function");
      }
      const fixtureGroup = UI_KIT_FIXTURES[entry.id];
      expect(fixtureGroup).toBeDefined();
      expect("default" in fixtureGroup).toBe(true);
    }
  });

  it("renders all 14 Native Nitro UI components cleanly from their shared fixtures", () => {
    expect(
      renderToStaticMarkup(createElement(nativeUi.Switch, UI_KIT_FIXTURES["switch"].checked)),
    ).toContain("Enable Morning Brief");
    expect(
      renderToStaticMarkup(
        createElement(nativeUi.HairlineRow, UI_KIT_FIXTURES["hairline-row"].default),
      ),
    ).toContain("Morning Brief");
    expect(
      renderToStaticMarkup(
        createElement(nativeUi.SectionHeader, UI_KIT_FIXTURES["section-header"].default),
      ),
    ).toContain("Add memory");
    expect(
      renderToStaticMarkup(
        createElement(nativeUi.EmptyState, UI_KIT_FIXTURES["empty-state"].default),
      ),
    ).toContain("No saved memories yet.");
    expect(
      renderToStaticMarkup(
        createElement(nativeUi.FilterTabs, UI_KIT_FIXTURES["filter-tabs"].default),
      ),
    ).toContain("Preferences");
    expect(
      renderToStaticMarkup(
        createElement(nativeUi.SearchInput, UI_KIT_FIXTURES["search-input"].default),
      ),
    ).toContain("Search memories");
    expect(
      renderToStaticMarkup(
        createElement(
          nativeUi.ErrorBoundary,
          { scope: UI_KIT_FIXTURES["error-boundary"].default.scope },
          createElement("span", null, UI_KIT_FIXTURES["error-boundary"].default.healthyLabel),
        ),
      ),
    ).toContain("Conversation stream healthy");
    expect(
      renderToStaticMarkup(
        createElement(nativeUi.SecretRequestCard, UI_KIT_FIXTURES["secret-request-card"].default),
      ),
    ).toContain("Save to Keychain");
    expect(
      renderToStaticMarkup(
        createElement(nativeUi.OfferRoutineCard, UI_KIT_FIXTURES["offer-routine-card"].default),
      ),
    ).toContain("Enable routine");
    expect(
      renderToStaticMarkup(
        createElement(nativeUi.MemoryPanel, UI_KIT_FIXTURES["memory-panel"].default),
      ),
    ).toContain("Keep morning briefs");
    expect(
      renderToStaticMarkup(
        createElement(nativeUi.RoutinesPanel, UI_KIT_FIXTURES["routines-panel"].default),
      ),
    ).toContain("PR Review Watch");
    expect(
      renderToStaticMarkup(
        createElement(nativeUi.PersonasPanel, UI_KIT_FIXTURES["personas-panel"].default),
      ),
    ).toContain("Chief of Staff");
    expect(
      renderToStaticMarkup(
        createElement(nativeUi.AuditLogPanel, UI_KIT_FIXTURES["audit-log-panel"].default),
      ),
    ).toContain("Morning Brief");
    expect(
      renderToStaticMarkup(
        createElement(
          nativeUi.ComposerContextStrip,
          UI_KIT_FIXTURES["composer-context-strip"].combined,
        ),
      ),
    ).toContain("Queued");
  });

  it("renders all 18 DOM components cleanly from their default fixtures via SSR", () => {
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

    // Core Chat components
    const mdHtml = renderToStaticMarkup(
      createElement(dom.ChatMarkdown, UI_KIT_FIXTURES["chat-markdown"].secretMasking),
    );
    expect(mdHtml).toContain("Redacted Anthropic key");
    expect(mdHtml).toContain("Redacted Stripe key");

    const thinkingHtml = renderToStaticMarkup(
      createElement(dom.ChatMarkdown, UI_KIT_FIXTURES["chat-markdown"].thinking),
    );
    expect(thinkingHtml).toContain('data-markdown-variant="thinking"');

    const timelineHtml = renderToStaticMarkup(
      createElement(dom.TimelineMessages, UI_KIT_FIXTURES["timeline-messages"].default),
    );
    expect(timelineHtml).toContain('aria-label="Conversation timeline"');
    expect(timelineHtml).toContain("Gemini Neon");

    const interruptedHtml = renderToStaticMarkup(
      createElement(dom.TimelineMessages, UI_KIT_FIXTURES["timeline-messages"].interrupted),
    );
    expect(interruptedHtml).toContain("Resume");

    const errHtml = renderToStaticMarkup(
      createElement(dom.TimelineMessages, UI_KIT_FIXTURES["timeline-messages"].midTurnError),
    );
    expect(errHtml).toContain("compiled cleanly");
    expect(errHtml).toContain('role="alert"');

    const stripHtml = renderToStaticMarkup(
      createElement(dom.ComposerContextStrip, UI_KIT_FIXTURES["composer-context-strip"].combined),
    );
    expect(stripHtml).toContain("Queued");
    expect(stripHtml).toContain("dashboard-contrast.png");

    const pickerHtml = renderToStaticMarkup(
      createElement(
        dom.ComposerModelEffortPicker,
        UI_KIT_FIXTURES["composer-model-effort-picker"].openPicker,
      ),
    );
    expect(pickerHtml).toContain("Gemini Neon");
    expect(pickerHtml).toContain("Thinking");

    const composerHtml = renderToStaticMarkup(
      createElement(dom.ChatComposer, UI_KIT_FIXTURES["chat-composer"].streamingQueueMode),
    );
    expect(composerHtml).toContain('aria-label="Queue message"');
    expect(composerHtml).toContain('aria-label="Stop"');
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
    expect(formatRoutineStatus("skipped-gate")).toEqual({
      label: "Skipped (no changes)",
      tone: "muted",
    });
    expect(formatOfferScheduleLabel({ cron: "0 8 * * *", timezone: "UTC" })).toBe("0 8 * * * · UTC");
    expect(formatPersonaSummary({ role: "Ops", instructions: "Stay calm." })).toBe("Ops · Stay calm.");
    expect(filterMemoryRecords(UI_KIT_FIXTURES["memory-panel"].default.initialItems ?? [], "project").length).toBe(1);
    expect(filterAuditEntries(UI_KIT_FIXTURES["audit-log-panel"].default.initialEntries ?? [], "error").length).toBe(1);
    expect(formatBoundaryError("  Line 1\nLine 2  ")).toBe("Line 1 Line 2");
    expect(saveSecretToKeychain("bad key!", "val", null).ok).toBe(false);
  });

  it("handles smoothStream, timeline, and composer pure helpers", () => {
    expect(advanceStreamCursor(100, 0, 16, true)).toBeGreaterThan(0);
    expect(resolveRevealLength("hello world today", 12, 0)).toBe(12);
    expect(stabilizeStreamingMarkdown("**bold text")).toBe("**bold text**");
    expect(formatToolVerb("execute", "in_progress")).toBe("Running");
    expect(formatToolVerb("edit", "completed")).toBe("Edited");
    expect(formatElapsedSeconds(75)).toBe("1m 15s");
    expect(
      formatTodoProgressSummary([
        { title: "One", status: "completed" },
        { title: "Two", status: "in_progress" },
      ]),
    ).toBe("1/2 complete");
    expect(
      resolveAssistantErrorState({
        text: "Done part\n\n[error] Boom",
        error: true,
      }),
    ).toEqual({ legacyBodyText: "Done part", errorBannerText: "Boom" });
    expect(shortenDisplayPath("/Users/alice/work/openagents")).toBe("~/work/openagents");
    expect(filterBranchNames(["main", "feat/chat", "fix/a11y"], "chat")).toEqual(["feat/chat"]);
    expect(
      filterModelFamilies(UI_KIT_FIXTURES["composer-model-effort-picker"].default.families, "sonnet")
        .length,
    ).toBe(1);
    expect(canSubmitComposer("  ", 0)).toBe(false);
    expect(canSubmitComposer("  ", 1)).toBe(true);
    expect(canSubmitComposer("hi", 0, true)).toBe(false);
  });
});
