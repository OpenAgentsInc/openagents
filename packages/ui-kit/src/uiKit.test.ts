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
  canCreateBranchCandidate,
  canSubmitComposer,
  classifyAvatarInitials,
  computeIsCrampedRow,
  computeMonotonicMenuWidth,
  DEFAULT_CRAMPED_GAP,
  DEFAULT_CRAMPED_MIN_TITLE_WIDTH,
  extractAvatarInitials,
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
  formatToolSubject,
  formatToolTargetPath,
  formatToolVerb,
  isPointInSafeCorridor,
  isSwitchDragGesture,
  isValidBranchName,
  isWithinMenuOpenDeadzone,
  resolveAssistantErrorState,
  resolveAvatarDiameterPx,
  resolveAvatarInitialFontSize,
  resolveButtonHeightPx,
  resolveButtonPaddingPx,
  resolveMenuZIndex,
  resolveRevealLength,
  resolveSwitchDragChecked,
  resolveSwitchDragOffsetPx,
  resolveSwitchMetrics,
  saveSecretToKeychain,
  shortenDisplayPath,
  shouldAcceptCorridorSample,
  stabilizeStreamingMarkdown,
  SWITCH_SIZE_METRICS,
  validateNewMemoryForm,
  validateNewPersonaForm,
  validateNewRoutineForm,
} from "./models/index.ts";

describe("@openagentsinc/ui-kit registry & fixtures", () => {
  it("contains all 30 canonical components with unique ids and names", () => {
    expect(UI_KIT_REGISTRY.length).toBe(30);
    const ids = new Set(UI_KIT_REGISTRY.map((entry) => entry.id));
    const names = new Set(UI_KIT_REGISTRY.map((entry) => entry.name));
    expect(ids.size).toBe(30);
    expect(names.size).toBe(30);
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

  it("renders all 28 DOM components cleanly from their default fixtures via SSR", () => {
    // Foundational StyleX DOM primitives
    const buttonHtml = renderToStaticMarkup(
      createElement(dom.Button, UI_KIT_FIXTURES["button"].default),
    );
    expect(buttonHtml).toContain("Create routine");
    expect(
      renderToStaticMarkup(createElement(dom.Button, UI_KIT_FIXTURES["button"].disabled)),
    ).toContain('data-disabled="true"');
    expect(
      renderToStaticMarkup(createElement(dom.Button, UI_KIT_FIXTURES["button"].tab)),
    ).toContain('data-active="true"');
    expect(
      renderToStaticMarkup(createElement(dom.Button, UI_KIT_FIXTURES["button"].menuOpen)),
    ).toContain('data-menu-open="true"');
    expect(
      renderToStaticMarkup(
        createElement(
          dom.ButtonGroup,
          { ariaLabel: "Split actions" },
          createElement(dom.Button, { label: "Run" }),
          createElement(dom.IconButton, { ariaLabel: "More", icon: "▾", menuOpen: true }),
        ),
      ),
    ).toContain('role="group"');

    const inputHtml = renderToStaticMarkup(
      createElement(dom.Input, UI_KIT_FIXTURES["input"].default),
    );
    expect(inputHtml).toContain('aria-label="Workspace name"');

    const textareaHtml = renderToStaticMarkup(
      createElement(dom.Textarea, UI_KIT_FIXTURES["textarea"].filled),
    );
    expect(textareaHtml).toContain('data-field-sizing="content"');
    expect(textareaHtml).toContain('data-textarea-sizer="true"');

    const menuHtml = renderToStaticMarkup(
      createElement(dom.Menu, UI_KIT_FIXTURES["menu"].withDescriptions),
    );
    expect(menuHtml).toContain('role="menu"');
    expect(menuHtml).toContain('data-menu-open="true"');
    expect(menuHtml).toContain('data-list-row="true"');
    expect(menuHtml).toContain('data-selected="true"');
    const selectHtml = renderToStaticMarkup(
      createElement(dom.Select, {
        ...UI_KIT_FIXTURES["menu"].selectDefault,
        defaultOpen: true,
      }),
    );
    expect(selectHtml).toContain('role="listbox"');
    expect(selectHtml).toContain('data-selected="true"');
    expect(
      renderToStaticMarkup(
        createElement(dom.Popover, { triggerLabel: "Info", defaultOpen: true }, "Popover body"),
      ),
    ).toContain("Popover body");

    // Standardized data-selected + data-focused coexistence on HairlineRow & FilterTabs
    const rowHtml = renderToStaticMarkup(
      createElement(dom.HairlineRow, {
        ...UI_KIT_FIXTURES["hairline-row"].default,
        selected: true,
        focused: true,
      }),
    );
    expect(rowHtml).toContain('data-list-row="true"');
    expect(rowHtml).toContain('data-selected="true"');
    expect(rowHtml).toContain('data-focused="true"');

    const tabsHtml = renderToStaticMarkup(
      createElement(dom.FilterTabs, {
        ...UI_KIT_FIXTURES["filter-tabs"].default,
        focusedId: "project",
      }),
    );
    expect(tabsHtml).toContain('data-selected="true"');
    expect(tabsHtml).toContain('data-focused="true"');
    expect(tabsHtml).toContain('data-active="true"');

    const dialogHtml = renderToStaticMarkup(
      createElement(
        dom.Dialog,
        UI_KIT_FIXTURES["dialog"].default,
        createElement(dom.Menu, UI_KIT_FIXTURES["menu"].default),
        createElement(dom.Toast, UI_KIT_FIXTURES["toast"].default),
      ),
    );
    expect(dialogHtml).toContain('role="dialog"');
    expect(dialogHtml).toContain('aria-modal="true"');
    expect(dialogHtml).toContain('data-in-dialog="true"');
    expect(dialogHtml).toContain('data-above-dialog="true"');

    const tooltipHtml = renderToStaticMarkup(
      createElement(dom.Tooltip, UI_KIT_FIXTURES["tooltip"].default),
    );
    expect(tooltipHtml).toContain('role="tooltip"');
    expect(tooltipHtml).toContain("Runs a local check");

    const badgeHtml = renderToStaticMarkup(
      createElement(dom.Badge, UI_KIT_FIXTURES["badge"].success),
    );
    expect(badgeHtml).toContain("Completed");
    expect(
      renderToStaticMarkup(createElement(dom.Chip, UI_KIT_FIXTURES["badge"].inlineChip)),
    ).toContain("@ChatComposer.tsx");

    const checkboxMixedHtml = renderToStaticMarkup(
      createElement(dom.Checkbox, UI_KIT_FIXTURES["checkbox"].indeterminate),
    );
    expect(checkboxMixedHtml).toContain('role="checkbox"');
    expect(checkboxMixedHtml).toContain('aria-checked="mixed"');
    expect(
      renderToStaticMarkup(createElement(dom.Checkbox, UI_KIT_FIXTURES["checkbox"].disabled)),
    ).toContain('data-disabled="true"');

    const avatarHtml = renderToStaticMarkup(
      createElement(dom.Avatar, UI_KIT_FIXTURES["avatar"].wideInitials),
    );
    expect(avatarHtml).toContain("WW");
    expect(avatarHtml).toContain('data-avatar-diameter="32"');

    const toastHtml = renderToStaticMarkup(
      createElement(dom.Toast, UI_KIT_FIXTURES["toast"].danger),
    );
    expect(toastHtml).toContain('role="alert"');
    expect(toastHtml).toContain("Routine run failed");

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
    expect(stripHtml).toContain('alt="dashboard-contrast.png"');
    expect(stripHtml).not.toContain(">dashboard-contrast.png<");
    expect(stripHtml).toContain(">packages/ui-kit/src/dom/ChatMarkdown.tsx<");

    const pickerHtml = renderToStaticMarkup(
      createElement(
        dom.ComposerModelEffortPicker,
        UI_KIT_FIXTURES["composer-model-effort-picker"].openPicker,
      ),
    );
    expect(pickerHtml).toContain("Gemini Neon");
    expect(pickerHtml).toContain("<span>Thinking</span></div>");

    const configurablePickerHtml = renderToStaticMarkup(
      createElement(dom.ComposerModelEffortPicker, {
        ...UI_KIT_FIXTURES["composer-model-effort-picker"].openPicker,
        agents: [
          ...UI_KIT_FIXTURES["composer-model-effort-picker"].openPicker.agents,
          {
            id: "droid",
            name: "Factory Droid",
            installed: true,
            ready: false,
            binaryPath: "/usr/local/bin/droid",
            version: "0.9.1",
            defaultModel: null,
            models: [],
            supportsEffort: false,
            statusDetail: "Authentication required",
          },
        ],
        onConfigureAgent: () => {},
      }),
    );
    expect(configurablePickerHtml).toContain("Factory Droid");
    expect(configurablePickerHtml).toContain('data-needs-setup="true"');
    expect(configurablePickerHtml).toContain('aria-label="Configure harnesses"');
    expect(configurablePickerHtml).toContain("Click to configure");

    const diffUnifiedHtml = renderToStaticMarkup(
      createElement(dom.DiffViewer, UI_KIT_FIXTURES["diff-viewer"].default),
    );
    expect(diffUnifiedHtml).toContain('data-diff-view-mode="unified"');
    expect(diffUnifiedHtml).toContain('data-inline-diff="add"');

    const diffSplitHtml = renderToStaticMarkup(
      createElement(dom.DiffViewer, UI_KIT_FIXTURES["diff-viewer"].split),
    );
    expect(diffSplitHtml).toContain('data-diff-view-mode="split"');

    const diffFindHtml = renderToStaticMarkup(
      createElement(dom.DiffViewer, UI_KIT_FIXTURES["diff-viewer"].findMatches),
    );
    expect(diffFindHtml).toContain('data-find-match="active"');
    expect(diffFindHtml).toContain('data-find-match="passive"');

    const diffA11yHtml = renderToStaticMarkup(
      createElement(dom.DiffViewer, UI_KIT_FIXTURES["diff-viewer"].colorblindWithHatch),
    );
    expect(diffA11yHtml).toContain('data-colorblind="true"');
    expect(diffA11yHtml).toContain('data-differentiate-without-color="true"');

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
    expect(
      formatToolTargetPath(
        "/Users/christopherdavid/work/oa-create-branch/packages/ui-kit/src/dom/ComposerContextStrip.tsx",
        "/Users/christopherdavid/work/openagents",
      ),
    ).toBe("packages/ui-kit/src/dom/ComposerContextStrip.tsx");
    expect(
      formatToolTargetPath(
        "/Users/christopherdavid/work/openagents/.agents/rules/git-and-prepush.md",
        "/Users/christopherdavid/work/openagents",
      ),
    ).toBe(".agents/rules/git-and-prepush.md");
    expect(
      formatToolTargetPath(
        "/Users/alice/.openagents/worktrees/openagents/20261231-ab12/apps/desktop/src/renderer/App.tsx",
      ),
    ).toBe("apps/desktop/src/renderer/App.tsx");
    expect(
      formatToolTargetPath(
        "/Users/alice/work/openagents/.worktrees/feat-branch/packages/ui-kit/src/dom/TimelineMessages.tsx",
        "/Users/alice/work/openagents",
      ),
    ).toBe("packages/ui-kit/src/dom/TimelineMessages.tsx");
    expect(formatToolTargetPath("https://openagents.com/docs", "/Users/alice/work/openagents")).toBe(
      "https://openagents.com/docs",
    );
    expect(
      formatToolSubject(
        {
          target:
            "/Users/christopherdavid/work/oa-create-branch/apps/desktop/src/preload/index.ts",
          title: "read_file",
        },
        "/Users/christopherdavid/work/openagents",
      ),
    ).toBe("apps/desktop/src/preload/index.ts");
    expect(
      formatToolSubject(
        {
          command: "git worktree add ../oa-create-branch origin/main",
          title: "run_command",
        },
        "/Users/christopherdavid/work/openagents",
      ),
    ).toBe("git worktree add ../oa-create-branch origin/main");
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
    expect(isValidBranchName("bobo")).toBe(true);
    expect(isValidBranchName("feat/new-branch")).toBe(true);
    expect(isValidBranchName("--force")).toBe(false);
    expect(isValidBranchName("bad branch")).toBe(false);
    expect(isValidBranchName("a..b")).toBe(false);
    expect(isValidBranchName("foo.lock")).toBe(false);
    expect(canCreateBranchCandidate(["main", "feat/chat"], "bobo")).toBe("bobo");
    expect(canCreateBranchCandidate(["main", "feat/chat"], "  feat/new  ")).toBe("feat/new");
    expect(canCreateBranchCandidate(["main", "feat/chat"], "main")).toBeNull();
    expect(canCreateBranchCandidate(["main", "feat/chat"], "")).toBeNull();
    expect(canCreateBranchCandidate(["main", "feat/chat"], "--bad")).toBeNull();
    expect(
      filterModelFamilies(UI_KIT_FIXTURES["composer-model-effort-picker"].default.families, "sonnet")
        .length,
    ).toBe(1);
    expect(canSubmitComposer("  ", 0)).toBe(false);
    expect(canSubmitComposer("  ", 1)).toBe(true);
    expect(canSubmitComposer("hi", 0, true)).toBe(false);
  });

  it("computes button desktop/touch heights and -2px optical icon padding trim", () => {
    expect(resolveButtonHeightPx("small", false)).toBe(24);
    expect(resolveButtonHeightPx("small", true)).toBe(28);
    expect(resolveButtonHeightPx("medium", false)).toBe(28);
    expect(resolveButtonHeightPx("medium", true)).toBe(32);
    expect(resolveButtonHeightPx("normal", false)).toBe(32);
    expect(resolveButtonHeightPx("normal", true)).toBe(36);
    expect(resolveButtonHeightPx("large", false)).toBe(44);
    expect(resolveButtonHeightPx("large", true)).toBe(44);

    expect(resolveButtonPaddingPx("normal")).toEqual({ left: 12, right: 12 });
    expect(resolveButtonPaddingPx("normal", { hasLeadingIcon: true })).toEqual({
      left: 10,
      right: 12,
    });
    expect(resolveButtonPaddingPx("normal", { hasTrailingIcon: true })).toEqual({
      left: 12,
      right: 10,
    });
    expect(resolveButtonPaddingPx("small", { hasLeadingIcon: true, hasTrailingIcon: true })).toEqual({
      left: 6,
      right: 6,
    });
  });

  it("enforces menu 500ms/5px open deadzone, monotonic width, and dialog z-layering", () => {
    const opened = { openedAtMs: 1_000, origin: { x: 100, y: 100 } };
    expect(isWithinMenuOpenDeadzone(opened, { x: 102, y: 102 }, 1_200)).toBe(true);
    expect(isWithinMenuOpenDeadzone(opened, { x: 105, y: 100 }, 1_200)).toBe(false);
    expect(isWithinMenuOpenDeadzone(opened, { x: 100, y: 100 }, 1_500)).toBe(false);
    expect(isWithinMenuOpenDeadzone(null, { x: 100, y: 100 }, 1_200)).toBe(false);

    const w1 = computeMonotonicMenuWidth(0, [{ rectWidth: 210, scrollWidth: 230 }]);
    expect(w1).toBe(242);
    // Monotonic: narrower rows after scrolling never shrink width
    const w2 = computeMonotonicMenuWidth(w1, [{ rectWidth: 160, scrollWidth: 160 }]);
    expect(w2).toBe(242);
    // Descriptions enforce 320px minimum floor
    const wDesc = computeMonotonicMenuWidth(0, [{ rectWidth: 180, scrollWidth: 180 }], {
      hasDescriptions: true,
    });
    expect(wDesc).toBe(320);
    // Clamped to 400px max
    const wMax = computeMonotonicMenuWidth(wDesc, [{ rectWidth: 520, scrollWidth: 540 }], {
      hasDescriptions: true,
    });
    expect(wMax).toBe(400);

    expect(resolveMenuZIndex(false)).toBe(500);
    expect(resolveMenuZIndex(true)).toBe(706);
  });

  it("evaluates tooltip 50ms throttle and diagonal safe-corridor hit geometry", () => {
    expect(shouldAcceptCorridorSample(1_000, 1_049)).toBe(false);
    expect(shouldAcceptCorridorSample(1_000, 1_050)).toBe(true);

    const anchor = { x: 100, y: 100 };
    const tooltipRect = { left: 60, top: 20, right: 160, bottom: 50 };
    // Inside tooltip rect
    expect(isPointInSafeCorridor({ x: 110, y: 35 }, anchor, tooltipRect)).toBe(true);
    // Moving diagonally from trigger up into tooltip corridor
    expect(isPointInSafeCorridor({ x: 120, y: 70 }, anchor, tooltipRect)).toBe(true);
    // Far outside corridor to the right
    expect(isPointInSafeCorridor({ x: 240, y: 80 }, anchor, tooltipRect)).toBe(false);
    // Moving away below anchor
    expect(isPointInSafeCorridor({ x: 100, y: 140 }, anchor, tooltipRect)).toBe(false);
  });

  it("computes 7-size avatar diameters and 4-column optical initial kerning", () => {
    expect(resolveAvatarDiameterPx("micro", false)).toBe(14);
    expect(resolveAvatarDiameterPx("micro", true)).toBe(18);
    expect(resolveAvatarDiameterPx("tiny", false)).toBe(16);
    expect(resolveAvatarDiameterPx("tiny", true)).toBe(20);
    expect(resolveAvatarDiameterPx("small", false)).toBe(18);
    expect(resolveAvatarDiameterPx("regular", false)).toBe(24);
    expect(resolveAvatarDiameterPx("large", false)).toBe(32);
    expect(resolveAvatarDiameterPx("xlarge", false)).toBe(44);
    expect(resolveAvatarDiameterPx("huge", false)).toBe(54);

    expect(extractAvatarInitials("Christopher David")).toBe("CD");
    expect(classifyAvatarInitials("A")).toBe("one");
    expect(classifyAvatarInitials("CD")).toBe("two");
    expect(classifyAvatarInitials("WW")).toBe("twoWide");
    expect(classifyAvatarInitials("OPS")).toBe("threePlus");

    for (const size of ["micro", "tiny", "small", "regular", "large", "xlarge", "huge"] as const) {
      const f1 = resolveAvatarInitialFontSize(size, "A");
      const f2 = resolveAvatarInitialFontSize(size, "CD");
      const fWide = resolveAvatarInitialFontSize(size, "WW");
      const f3 = resolveAvatarInitialFontSize(size, "OPS");
      expect(f1).toBeGreaterThan(f2);
      expect(f2).toBeGreaterThan(fWide);
      expect(fWide).toBeGreaterThan(f3);
    }
  });

  it("computes kinetic Switch metrics, drag-scrub threshold transitions, and DOM size attributes", () => {
    expect(SWITCH_SIZE_METRICS.normal).toEqual({
      trackW: 30,
      trackH: 20,
      knob: 14,
      pad: 3,
      travel: 10,
      stretch: 2,
    });
    expect(SWITCH_SIZE_METRICS.small).toEqual({
      trackW: 22,
      trackH: 14,
      knob: 10,
      pad: 2,
      travel: 8,
      stretch: 1,
    });
    expect(resolveSwitchMetrics()).toEqual(SWITCH_SIZE_METRICS.normal);
    expect(resolveSwitchMetrics("small")).toEqual(SWITCH_SIZE_METRICS.small);

    // Unchecked -> drag right past 35% of 10px (3.5px) toggles on
    expect(
      resolveSwitchDragChecked({
        startX: 100,
        currentX: 103.4,
        initialChecked: false,
        travelPx: 10,
      }),
    ).toBe(false);
    expect(
      resolveSwitchDragChecked({
        startX: 100,
        currentX: 103.5,
        initialChecked: false,
        travelPx: 10,
      }),
    ).toBe(true);
    // Dragging left while unchecked stays false
    expect(
      resolveSwitchDragChecked({
        startX: 100,
        currentX: 90,
        initialChecked: false,
        travelPx: 10,
      }),
    ).toBe(false);

    // Checked -> drag left past 35% of 8px (2.8px) toggles off
    expect(
      resolveSwitchDragChecked({
        startX: 100,
        currentX: 97.3,
        initialChecked: true,
        travelPx: 8,
      }),
    ).toBe(true);
    expect(
      resolveSwitchDragChecked({
        startX: 100,
        currentX: 97.2,
        initialChecked: true,
        travelPx: 8,
      }),
    ).toBe(false);
    // Non-finite or zero travel safely preserves initialChecked
    expect(
      resolveSwitchDragChecked({
        startX: Number.NaN,
        currentX: 120,
        initialChecked: true,
        travelPx: 10,
      }),
    ).toBe(true);
    expect(
      resolveSwitchDragChecked({
        startX: 100,
        currentX: 120,
        initialChecked: false,
        travelPx: 0,
      }),
    ).toBe(false);

    // Clamped knob translation during stretched drag
    expect(
      resolveSwitchDragOffsetPx({
        startX: 100,
        currentX: 105,
        initialChecked: false,
        travelPx: 10,
        stretchPx: 2,
      }),
    ).toBe(5);
    expect(
      resolveSwitchDragOffsetPx({
        startX: 100,
        currentX: 130,
        initialChecked: false,
        travelPx: 10,
        stretchPx: 2,
      }),
    ).toBe(8);
    expect(
      resolveSwitchDragOffsetPx({
        startX: 100,
        currentX: 80,
        initialChecked: true,
        travelPx: 10,
        stretchPx: 2,
      }),
    ).toBe(0);

    // Drag gesture activation threshold
    expect(isSwitchDragGesture(100, 102)).toBe(false);
    expect(isSwitchDragGesture(100, 103)).toBe(true);
    expect(isSwitchDragGesture(100, 97)).toBe(true);

    // DOM SSR attributes for normal & small Switch and ChatComposer field-sizing
    const normalHtml = renderToStaticMarkup(
      createElement(dom.Switch, UI_KIT_FIXTURES["switch"].default),
    );
    expect(normalHtml).toContain('role="switch"');
    expect(normalHtml).toContain('data-size="normal"');

    const smallHtml = renderToStaticMarkup(
      createElement(dom.Switch, UI_KIT_FIXTURES["switch"].small),
    );
    expect(smallHtml).toContain('data-size="small"');

    const composerHtml = renderToStaticMarkup(
      createElement(dom.ChatComposer, UI_KIT_FIXTURES["chat-composer"].default),
    );
    expect(composerHtml).toContain('data-field-sizing="content"');
  });

  it("evaluates data-cramped width thresholds and stamps Scroll-Driven & cramped DOM attributes", () => {
    expect(DEFAULT_CRAMPED_MIN_TITLE_WIDTH).toBe(72);
    expect(DEFAULT_CRAMPED_GAP).toBe(8);

    // Fits comfortably: 300 - 80 - 8 = 212px available >= 120px title and >= 72px min
    expect(
      computeIsCrampedRow({
        containerWidth: 300,
        titleWidth: 120,
        trailingWidth: 80,
      }),
    ).toBe(false);

    // Title natural width overflows available space: 180 - 80 - 8 = 92px < 120px title
    expect(
      computeIsCrampedRow({
        containerWidth: 180,
        titleWidth: 120,
        trailingWidth: 80,
      }),
    ).toBe(true);

    // Remaining space drops below minTitleWidth (72px) even with a short title
    expect(
      computeIsCrampedRow({
        containerWidth: 140,
        titleWidth: 40,
        trailingWidth: 70,
      }),
    ).toBe(true);

    // No trailing control -> zero gap deduction, fits cleanly when >= minTitleWidth
    expect(
      computeIsCrampedRow({
        containerWidth: 120,
        titleWidth: 100,
        trailingWidth: 0,
      }),
    ).toBe(false);

    // Invalid or unmeasured container width safely resolves to false
    expect(
      computeIsCrampedRow({
        containerWidth: 0,
        titleWidth: 120,
        trailingWidth: 80,
      }),
    ).toBe(false);
    expect(
      computeIsCrampedRow({
        containerWidth: Number.NaN,
        titleWidth: 120,
        trailingWidth: 80,
      }),
    ).toBe(false);

    // HairlineRow stamps data-cramped, data-cramped-title, data-cramped-badge, data-cramped-trailing
    const crampedRowHtml = renderToStaticMarkup(
      createElement(dom.HairlineRow, {
        ...UI_KIT_FIXTURES["hairline-row"].longText,
        cramped: true,
        trailing: createElement(dom.Switch, UI_KIT_FIXTURES["switch"].small),
      }),
    );
    expect(crampedRowHtml).toContain('data-cramped="true"');
    expect(crampedRowHtml).toContain('data-cramped-title="true"');
    expect(crampedRowHtml).toContain('data-cramped-badge="true"');
    expect(crampedRowHtml).toContain('data-cramped-trailing="true"');

    // Scroll-Driven timeline attributes stamped on TimelineMessages, ChatMarkdown, and DiffViewer
    const timelineHtml = renderToStaticMarkup(
      createElement(dom.TimelineMessages, UI_KIT_FIXTURES["timeline-messages"].default),
    );
    expect(timelineHtml).toContain('data-scroll-fade="vertical"');

    const mdCodeAndTableHtml = renderToStaticMarkup(
      createElement(dom.ChatMarkdown, {
        text: "```ts\nconst x = 1;\n```\n\n| Col A | Col B |\n| --- | --- |\n| 1 | 2 |",
      }),
    );
    expect(mdCodeAndTableHtml).toContain('data-scroll-fade="horizontal"');

    const diffHtml = renderToStaticMarkup(
      createElement(dom.DiffViewer, UI_KIT_FIXTURES["diff-viewer"].default),
    );
    expect(diffHtml).toContain('data-scroll-fade="horizontal"');
  });
});
