import { Schema, Stream } from "effect"
import { Subscription, UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { Icon, RingGlyph, type IconName } from "@openagentsinc/ui"
import {
  WB_COLORS,
  WB_FONTS,
  wbBadge,
  wbButtonStyle,
  wbInputStyle,
  wbKbd,
  wbStageStyle
} from "./workbenchStyles.ts"

export const ReasoningEffortSchema = Schema.Literals(["Low", "Med", "High", "Max", "Ultra"])
export type ReasoningEffort = typeof ReasoningEffortSchema.Type

export const BusyTurnModeSchema = Schema.Literals(["steer", "queue"])
export type BusyTurnMode = typeof BusyTurnModeSchema.Type

export interface ContextPillSpec {
  readonly id: string
  readonly kindLabel: string
  readonly displayToken: string
  readonly category: "Code & Git" | "Workbench Chips" | "Agentic & MCP" | "Multimodal & Diag"
  readonly icon: IconName
  readonly tone: "neutral" | "ok" | "warn" | "alert" | "info" | "ultra"
  readonly tokenEstimate: number
  readonly sourceLocator: string
  readonly structuredPayload: string
}

/**
 * Complete catalog of all 19 atomic inline context pill types in the Psionic Rich Composer.
 */
export const ALL_19_CONTEXT_PILLS: ReadonlyArray<ContextPillSpec> = [
  {
    id: "file-range",
    kindLabel: "@file#L10-25",
    displayToken: "@SessionRunner.ts#L10-25",
    category: "Code & Git",
    icon: "file-code",
    tone: "info",
    tokenEstimate: 210,
    sourceLocator: "packages/agent/src/SessionRunner.ts:10-25",
    structuredPayload: JSON.stringify(
      {
        type: "@file#L10-25",
        path: "packages/agent/src/SessionRunner.ts",
        startLine: 10,
        endLine: 25,
        sha256: "9b4f12e8"
      },
      null,
      2
    )
  },
  {
    id: "symbol",
    kindLabel: "@symbol",
    displayToken: "@symbol:steerTurn",
    category: "Code & Git",
    icon: "code",
    tone: "info",
    tokenEstimate: 145,
    sourceLocator: "tsserver://SessionRunner#steerTurn",
    structuredPayload: JSON.stringify(
      {
        type: "@symbol",
        symbol: "SessionRunner.steerTurn",
        signature: "(msg: SteerPayload) => Effect<SteeringOutcome, SessionError>",
        definedAt: "packages/agent/src/SessionRunner.ts:114"
      },
      null,
      2
    )
  },
  {
    id: "directory",
    kindLabel: "@directory",
    displayToken: "@dir:packages/agent/src",
    category: "Code & Git",
    icon: "folder",
    tone: "neutral",
    tokenEstimate: 380,
    sourceLocator: "packages/agent/src/ (18 files)",
    structuredPayload: JSON.stringify(
      {
        type: "@directory",
        path: "packages/agent/src",
        entries: 18,
        treeSummaryIncluded: true
      },
      null,
      2
    )
  },
  {
    id: "git-diff",
    kindLabel: "@git-diff",
    displayToken: "@git-diff (+84 -19)",
    category: "Code & Git",
    icon: "git-diff",
    tone: "ok",
    tokenEstimate: 640,
    sourceLocator: "git://working-tree/wt/workbench-parity",
    structuredPayload: JSON.stringify(
      {
        type: "@git-diff",
        base: "HEAD",
        filesChanged: 4,
        insertions: 84,
        deletions: 19
      },
      null,
      2
    )
  },
  {
    id: "commit",
    kindLabel: "@commit",
    displayToken: "@commit:3f91a2c",
    category: "Code & Git",
    icon: "git-commit",
    tone: "neutral",
    tokenEstimate: 290,
    sourceLocator: "commit 3f91a2c9d801 (Chris · 14m ago)",
    structuredPayload: JSON.stringify(
      {
        type: "@commit",
        oid: "3f91a2c9d80144e1",
        subject: "feat(ui): Effect UI 4.2 storybook bridge",
        author: "chris@openagents.com"
      },
      null,
      2
    )
  },
  {
    id: "diff-review-comment",
    kindLabel: "DiffReviewCommentChip",
    displayToken: "ReviewComment · L118",
    category: "Workbench Chips",
    icon: "message-square",
    tone: "warn",
    tokenEstimate: 165,
    sourceLocator: "packages/agent/src/SessionRunner.ts#R118",
    structuredPayload: JSON.stringify(
      {
        type: "DiffReviewCommentChip",
        filePath: "packages/agent/src/SessionRunner.ts",
        side: "additions",
        line: 118,
        body: "Ensure Deferred.complete wins race when Steer arrives mid-tool-call."
      },
      null,
      2
    )
  },
  {
    id: "browser-tab",
    kindLabel: "BrowserTabChip",
    displayToken: "BrowserTab · localhost:6006",
    category: "Workbench Chips",
    icon: "globe",
    tone: "info",
    tokenEstimate: 420,
    sourceLocator: "http://localhost:6006/?path=/story/workbench",
    structuredPayload: JSON.stringify(
      {
        type: "BrowserTabChip",
        url: "http://localhost:6006/?path=/story/workbench",
        axTreeNodes: 142,
        consoleErrors: 0
      },
      null,
      2
    )
  },
  {
    id: "terminal-selection",
    kindLabel: "TerminalSelectionChip",
    displayToken: "PTY Selection · L14-19",
    category: "Workbench Chips",
    icon: "terminal",
    tone: "neutral",
    tokenEstimate: 130,
    sourceLocator: "pty://zsh-1#L14-L19",
    structuredPayload: JSON.stringify(
      {
        type: "TerminalSelectionChip",
        tab: "1: zsh · openagents",
        lineRange: [14, 19],
        exitCode: 0,
        text: "✓ packages/storybook-effect-ui (18 tests) 41ms"
      },
      null,
      2
    )
  },
  {
    id: "plan-chip",
    kindLabel: "PlanChip",
    displayToken: "Plan · Bucket 3 Parity",
    category: "Workbench Chips",
    icon: "list-checks",
    tone: "ok",
    tokenEstimate: 310,
    sourceLocator: "plan://oa-14935/bucket-3-organisms.md",
    structuredPayload: JSON.stringify(
      {
        type: "PlanChip",
        planId: "bucket-3-organisms",
        completedSteps: 4,
        totalSteps: 5
      },
      null,
      2
    )
  },
  {
    id: "space-page",
    kindLabel: "SpacePageChip",
    displayToken: "Space · Darklit v2 Spec",
    category: "Workbench Chips",
    icon: "file-text",
    tone: "neutral",
    tokenEstimate: 510,
    sourceLocator: "space://design-system/darklit-v2",
    structuredPayload: JSON.stringify(
      {
        type: "SpacePageChip",
        space: "Engineering Wiki",
        slug: "darklit-v2-tokens",
        revision: 19
      },
      null,
      2
    )
  },
  {
    id: "skill",
    kindLabel: "$skill",
    displayToken: "$skill:effect-ui-architect",
    category: "Agentic & MCP",
    icon: "sparkles",
    tone: "ultra",
    tokenEstimate: 490,
    sourceLocator: ".agents/skills/effect-ui-architect/SKILL.md",
    structuredPayload: JSON.stringify(
      {
        type: "$skill",
        name: "effect-ui-architect",
        scope: "workspace",
        triggers: ["Html.component", "UiSchema.TaggedEnum"]
      },
      null,
      2
    )
  },
  {
    id: "plugin",
    kindLabel: "@plugin",
    displayToken: "@plugin:chrome-devtools",
    category: "Agentic & MCP",
    icon: "plug",
    tone: "info",
    tokenEstimate: 180,
    sourceLocator: "plugin://antigravity-official/chrome-devtools",
    structuredPayload: JSON.stringify(
      {
        type: "@plugin",
        id: "chrome-devtools",
        toolsExposed: 14,
        status: "connected"
      },
      null,
      2
    )
  },
  {
    id: "mcp-resource",
    kindLabel: "@mcp-resource",
    displayToken: "@mcp:linear://OA-14935",
    category: "Agentic & MCP",
    icon: "database",
    tone: "info",
    tokenEstimate: 275,
    sourceLocator: "mcp://linear/issues/OA-14935",
    structuredPayload: JSON.stringify(
      {
        type: "@mcp-resource",
        server: "linear",
        uri: "linear://openagents/issue/OA-14935",
        mimeType: "application/json"
      },
      null,
      2
    )
  },
  {
    id: "subagent",
    kindLabel: "@subagent",
    displayToken: "@subagent:Diff Verifier",
    category: "Agentic & MCP",
    icon: "bot",
    tone: "ok",
    tokenEstimate: 190,
    sourceLocator: "agent://subagent-grid/diff-verifier",
    structuredPayload: JSON.stringify(
      {
        type: "@subagent",
        role: "Diff Verifier",
        worktree: "wt/ui-parity",
        state: "Verifying"
      },
      null,
      2
    )
  },
  {
    id: "image-thumb",
    kindLabel: "ImageThumbChip",
    displayToken: "Image · notch-hud@2x.png",
    category: "Multimodal & Diag",
    icon: "image",
    tone: "ultra",
    tokenEstimate: 760,
    sourceLocator: "attachment://notch-hud@2x.png (1440×900)",
    structuredPayload: JSON.stringify(
      {
        type: "ImageThumbChip",
        filename: "notch-hud@2x.png",
        dimensions: "1440x900",
        visionTiles: 4
      },
      null,
      2
    )
  },
  {
    id: "pasted-text",
    kindLabel: "PastedTextChip",
    displayToken: "Pasted · 42 lines (1.8 KB)",
    category: "Multimodal & Diag",
    icon: "paperclip",
    tone: "neutral",
    tokenEstimate: 460,
    sourceLocator: "clipboard://paste-block-1",
    structuredPayload: JSON.stringify(
      {
        type: "PastedTextChip",
        lines: 42,
        bytes: 1842,
        detectedLanguage: "typescript"
      },
      null,
      2
    )
  },
  {
    id: "voice-clip",
    kindLabel: "VoiceClipChip",
    displayToken: "Voice · 0:14s Transcript",
    category: "Multimodal & Diag",
    icon: "mic",
    tone: "ok",
    tokenEstimate: 95,
    sourceLocator: "audio://voice-note-014s.opus (24kHz)",
    structuredPayload: JSON.stringify(
      {
        type: "VoiceClipChip",
        durationSec: 14.2,
        transcript: "Make sure the Ultra stop lights up the composer ring and shows 128k budget."
      },
      null,
      2
    )
  },
  {
    id: "url-citation",
    kindLabel: "UrlCitationChip",
    displayToken: "URL · effect.website/docs",
    category: "Multimodal & Diag",
    icon: "external-link",
    tone: "info",
    tokenEstimate: 530,
    sourceLocator: "https://effect.website/docs/ui/html",
    structuredPayload: JSON.stringify(
      {
        type: "UrlCitationChip",
        url: "https://effect.website/docs/ui/html",
        fetchedStatus: 200,
        markdownWords: 412
      },
      null,
      2
    )
  },
  {
    id: "diagnostic-error",
    kindLabel: "DiagnosticErrorChip",
    displayToken: "Diag · TS2345 (2 errors)",
    category: "Multimodal & Diag",
    icon: "alert-circle",
    tone: "alert",
    tokenEstimate: 175,
    sourceLocator: "lsp://typescript/diagnostics?severity=error",
    structuredPayload: JSON.stringify(
      {
        type: "DiagnosticErrorChip",
        code: "TS2345",
        count: 2,
        file: "packages/agent/src/SessionRunner.ts:119",
        message: "Argument of type 'QueueItem' is not assignable to parameter of type 'SteerDirective'."
      },
      null,
      2
    )
  }
]

const EFFORT_SPECS: Record<
  ReasoningEffort,
  {
    readonly index: number
    readonly thinkingBudget: string
    readonly multiplier: string
    readonly summary: string
  }
> = {
  Low: {
    index: 0,
    thinkingBudget: "2K thinking tok",
    multiplier: "0.3× compute",
    summary: "Instant edits & shell lookups"
  },
  Med: {
    index: 1,
    thinkingBudget: "8K thinking tok",
    multiplier: "1.0× compute",
    summary: "Standard single-module synthesis"
  },
  High: {
    index: 2,
    thinkingBudget: "24K thinking tok",
    multiplier: "2.4× compute",
    summary: "Deep multi-file architecture & type reasoning"
  },
  Max: {
    index: 3,
    thinkingBudget: "64K thinking tok",
    multiplier: "5.0× compute",
    summary: "Exhaustive edge-case & formal invariant check"
  },
  Ultra: {
    index: 4,
    thinkingBudget: "128K thinking tok",
    multiplier: "10.0× parallel verifier compute",
    summary: "Ultra multi-hypothesis synthesis + cross-verifier pass"
  }
}

const EFFORT_STOPS: ReadonlyArray<ReasoningEffort> = ["Low", "Med", "High", "Max", "Ultra"]

const DispatchedEntrySchema = Schema.Struct({
  id: Schema.String,
  modeLabel: Schema.String,
  effort: ReasoningEffortSchema,
  pillCount: Schema.Number,
  text: Schema.String
})

export const RichAgenticComposerProps = Schema.Struct({
  busyTurnActive: Schema.Boolean,
  turnMode: BusyTurnModeSchema,
  effort: ReasoningEffortSchema,
  paletteOpen: Schema.Boolean,
  initialSelectedPillId: Schema.String
})
export type RichAgenticComposerProps = typeof RichAgenticComposerProps.Type

const RichAgenticComposerModel = Schema.Struct({
  activePillIds: Schema.Array(Schema.String),
  selectedPillId: Schema.NullOr(Schema.String),
  paletteOpen: Schema.Boolean,
  paletteFilter: Schema.String,
  busyTurnActive: Schema.Boolean,
  turnMode: BusyTurnModeSchema,
  effort: ReasoningEffortSchema,
  draftText: Schema.String,
  dispatchedHistory: Schema.Array(DispatchedEntrySchema)
})

const RichAgenticComposerMessage = UiSchema.TaggedEnum({
  SyncedFromProps: {},
  SelectedPillForInspect: { id: Schema.String },
  RemovedPill: { id: Schema.String },
  AddedPill: { id: Schema.String },
  RestoredAll19Pills: {},
  ClearedAllPills: {},
  ToggledAddPillPalette: {},
  UpdatedPaletteFilter: { value: Schema.String },
  ToggledBusyTurnState: {},
  SetTurnMode: { mode: BusyTurnModeSchema },
  SetReasoningEffort: { effort: ReasoningEffortSchema },
  UpdatedDraftText: { value: Schema.String },
  SubmittedComposer: {}
})

export const RichAgenticComposer = Html.component({
  name: "RichAgenticComposer",
  props: RichAgenticComposerProps,
  model: RichAgenticComposerModel,
  message: RichAgenticComposerMessage,
  restore: false
}).make({
  init: ({ props }) => ({
    activePillIds: ALL_19_CONTEXT_PILLS.map((p) => p.id),
    selectedPillId: props.initialSelectedPillId || "diff-review-comment",
    paletteOpen: props.paletteOpen,
    paletteFilter: "",
    busyTurnActive: props.busyTurnActive,
    turnMode: props.turnMode,
    effort: props.effort,
    draftText:
      "Synthesize the steering race fix across SessionRunner.ts#L10-25, address ReviewComment · L118, and verify zero TS2345 diagnostics.",
    dispatchedHistory: []
  }),
  subscriptions: ({ props }) => [
    Subscription.make(
      "sync-rich-composer-props",
      [
        props.busyTurnActive,
        props.turnMode,
        props.effort,
        props.paletteOpen,
        props.initialSelectedPillId
      ],
      () => Stream.make(RichAgenticComposerMessage.SyncedFromProps())
    )
  ],
  update: {
    SyncedFromProps: ($) =>
      $.evolve({
        busyTurnActive: $.props.busyTurnActive,
        turnMode: $.props.turnMode,
        effort: $.props.effort,
        paletteOpen: $.props.paletteOpen,
        selectedPillId: $.props.initialSelectedPillId || $.model.selectedPillId
      }),
    SelectedPillForInspect: ($, { id }) => $.evolve({ selectedPillId: id }),
    RemovedPill: ($, { id }) => {
      const remaining = $.model.activePillIds.filter((pid) => pid !== id)
      const nextSelected =
        $.model.selectedPillId === id ? (remaining[0] ?? null) : $.model.selectedPillId
      return $.evolve({
        activePillIds: remaining,
        selectedPillId: nextSelected
      })
    },
    AddedPill: ($, { id }) => {
      const nextIds = $.model.activePillIds.includes(id)
        ? $.model.activePillIds
        : [...$.model.activePillIds, id]
      return $.evolve({
        activePillIds: nextIds,
        selectedPillId: id
      })
    },
    RestoredAll19Pills: ($) =>
      $.evolve({
        activePillIds: ALL_19_CONTEXT_PILLS.map((p) => p.id),
        selectedPillId: "file-range"
      }),
    ClearedAllPills: ($) =>
      $.evolve({
        activePillIds: [],
        selectedPillId: null
      }),
    ToggledAddPillPalette: ($) =>
      $.evolve({ paletteOpen: !$.model.paletteOpen }),
    UpdatedPaletteFilter: ($, { value }) => $.evolve({ paletteFilter: value }),
    ToggledBusyTurnState: ($) =>
      $.evolve({ busyTurnActive: !$.model.busyTurnActive }),
    SetTurnMode: ($, { mode }) => $.evolve({ turnMode: mode }),
    SetReasoningEffort: ($, { effort }) => $.evolve({ effort }),
    UpdatedDraftText: ($, { value }) => $.evolve({ draftText: value }),
    SubmittedComposer: ($) => {
      const trimmed = $.model.draftText.trim()
      if (trimmed.length === 0 && $.model.activePillIds.length === 0) return $.model
      const modeLabel = !$.model.busyTurnActive
        ? "Sent New Turn"
        : $.model.turnMode === "steer"
          ? "Steer after next tool call"
          : "Queue for end of turn"
      return $.evolve({
        draftText: "",
        dispatchedHistory: [
          {
            id: `d-${$.model.dispatchedHistory.length + 1}`,
            modeLabel,
            effort: $.model.effort,
            pillCount: $.model.activePillIds.length,
            text: trimmed || "(Context-only dispatch)"
          },
          ...$.model.dispatchedHistory
        ].slice(0, 4)
      })
    }
  },
  view: (h, model) => {
    const activePills = model.activePillIds
      .map((id) => ALL_19_CONTEXT_PILLS.find((p) => p.id === id))
      .filter((p): p is ContextPillSpec => p !== undefined)

    const inspectedPill =
      (model.selectedPillId
        ? ALL_19_CONTEXT_PILLS.find((p) => p.id === model.selectedPillId)
        : undefined) ?? activePills[0]

    const totalContextTokens = activePills.reduce((acc, p) => acc + p.tokenEstimate, 0)
    const effortSpec = EFFORT_SPECS[model.effort]
    const isUltra = model.effort === "Ultra"

    const enterBehaviorLabel = !model.busyTurnActive
      ? "Send turn immediately"
      : model.turnMode === "steer"
        ? "Steer after next tool call"
        : "Queue for end of turn"

    const paletteQuery = model.paletteFilter.trim().toLowerCase()
    const filteredCatalog = ALL_19_CONTEXT_PILLS.filter(
      (p) =>
        paletteQuery.length === 0 ||
        p.kindLabel.toLowerCase().includes(paletteQuery) ||
        p.displayToken.toLowerCase().includes(paletteQuery) ||
        p.category.toLowerCase().includes(paletteQuery)
    )

    return h.div
      .attrs({ "data-testid": "rich-agentic-composer-root" })
      .style({
        width: "100%",
        padding: "16px",
        backgroundColor: WB_COLORS.void,
        boxSizing: "border-box",
        display: "flex",
        flexDirection: "column",
        gap: "14px"
      })
      .children(
        h.div
          .style({
            ...wbStageStyle,
            maxWidth: "1180px",
            margin: "0 auto",
            padding: "18px",
            gap: "14px",
            backgroundColor: WB_COLORS.surface0
          })
          .children(
            // Top Status Header (Active turn simulation toggle + Context token sum)
            h.div
              .style({
                display: "flex",
                alignItems: "center",
                justifyContent: "space-between",
                gap: "10px",
                flexWrap: "wrap"
              })
              .children(
                h.div.style({ display: "flex", alignItems: "center", gap: "8px", flexWrap: "wrap" }).children(
                  RingGlyph(h, {
                    state: model.busyTurnActive ? "working" : "idle",
                    size: 12
                  }),
                  h.span
                    .style({ fontSize: "13.5px", fontWeight: "600", color: WB_COLORS.inkPrimary })
                    .children(
                      model.busyTurnActive
                        ? "Live Agent Turn Running · bash(vitest) in flight"
                        : "Session Idle · Ready for Prompt"
                    ),
                  wbBadge(h, {
                    label: `${activePills.length} / 19 Context Pills · ~${totalContextTokens.toLocaleString()} tok`,
                    tone: "info",
                    mono: true
                  })
                ),

                h.div.style({ display: "flex", alignItems: "center", gap: "6px", flexWrap: "wrap" }).children(
                  h.button
                    .attrs({ type: "button", "data-testid": "toggle-busy-turn-btn" })
                    .style(
                      wbButtonStyle({
                        variant: model.busyTurnActive ? "warn" : "subtle",
                        compact: true
                      })
                    )
                    .on("click", RichAgenticComposerMessage.ToggledBusyTurnState())
                    .children(
                      Icon(h, { name: "activity", size: 14 }),
                      model.busyTurnActive ? "Busy Turn: ON" : "Busy Turn: OFF"
                    ),
                  activePills.length < 19
                    ? h.button
                        .attrs({ type: "button", "data-testid": "restore-19-pills-btn" })
                        .style(wbButtonStyle({ variant: "subtle", compact: true }))
                        .on("click", RichAgenticComposerMessage.RestoredAll19Pills())
                        .children("Restore All 19 Pills")
                    : null,
                  activePills.length > 0
                    ? h.button
                        .attrs({ type: "button" })
                        .style(wbButtonStyle({ variant: "ghost", compact: true }))
                        .on("click", RichAgenticComposerMessage.ClearedAllPills())
                        .children("Clear Pills")
                    : null
                )
              ),

            // Live Dispatched Steer / Queue Feed (shows results when user hits Enter / Send)
            model.dispatchedHistory.length > 0
              ? h.div
                  .attrs({ "data-testid": "composer-dispatch-log" })
                  .style({
                    display: "flex",
                    flexDirection: "column",
                    gap: "6px",
                    padding: "10px 12px",
                    borderRadius: "9px",
                    backgroundColor: WB_COLORS.void,
                    border: `1px solid ${WB_COLORS.hairline}`
                  })
                  .children(
                    model.dispatchedHistory.map((item) =>
                      h.div
                        .key(item.id)
                        .style({
                          display: "flex",
                          alignItems: "center",
                          justifyContent: "space-between",
                          gap: "8px",
                          fontSize: "12px"
                        })
                        .children(
                          h.div.style({ display: "flex", alignItems: "center", gap: "8px" }).children(
                            wbBadge(h, {
                              label: item.modeLabel,
                              tone: item.modeLabel.startsWith("Steer") ? "warn" : "info"
                            }),
                            wbBadge(h, {
                              label: `${item.effort} · ${item.pillCount} pills`,
                              tone: item.effort === "Ultra" ? "ultra" : "neutral",
                              mono: true
                            }),
                            h.span.style({ color: WB_COLORS.inkPrimary }).children(item.text)
                          )
                        )
                    )
                  )
              : null,

            // MAIN RICH COMPOSER SHELL (with Ultra Accent Ring when effort === "Ultra")
            h.div
              .attrs({
                "data-testid": "composer-main-box",
                "data-effort": model.effort
              })
              .style({
                borderRadius: "14px",
                backgroundColor: WB_COLORS.void,
                border: isUltra
                  ? `1.5px solid ${WB_COLORS.ultraAccent}`
                  : `1px solid ${WB_COLORS.hairlineStrong}`,
                outline: isUltra ? "3px solid rgba(196, 167, 231, 0.18)" : "none",
                padding: "14px",
                display: "flex",
                flexDirection: "column",
                gap: "12px",
                transition: "border-color 180ms ease, outline 180ms ease"
              })
              .children(
                // 1) All 19 Atomic Inline Context Pills Tray + `+ Add Pill` Button
                h.div
                  .attrs({
                    role: "list",
                    "aria-label": "Attached context pills",
                    "data-testid": "context-pills-tray"
                  })
                  .style({
                    display: "flex",
                    alignItems: "center",
                    gap: "6px",
                    flexWrap: "wrap"
                  })
                  .children(
                    activePills.map((pill) => {
                      const isInspected = inspectedPill?.id === pill.id
                      return h.div
                        .key(pill.id)
                        .attrs({
                          role: "listitem",
                          "data-testid": `context-pill-${pill.id}`
                        })
                        .style({
                          display: "inline-flex",
                          alignItems: "center",
                          borderRadius: "7px",
                          backgroundColor: isInspected ? WB_COLORS.surface2 : WB_COLORS.surface1,
                          border: `1px solid ${
                            isInspected
                              ? pill.tone === "ultra"
                                ? WB_COLORS.ultraBorder
                                : pill.tone === "alert"
                                  ? WB_COLORS.alertBorder
                                  : WB_COLORS.infoBorder
                              : WB_COLORS.hairline
                          }`,
                          overflow: "hidden"
                        })
                        .children(
                          h.button
                            .attrs({
                              type: "button",
                              title: `${pill.kindLabel} — Click to inspect structured payload`
                            })
                            .style({
                              display: "inline-flex",
                              alignItems: "center",
                              gap: "5px",
                              padding: "4px 7px",
                              backgroundColor: "transparent",
                              border: "none",
                              color:
                                pill.tone === "alert"
                                  ? WB_COLORS.alert
                                  : pill.tone === "ok"
                                    ? WB_COLORS.ok
                                    : pill.tone === "warn"
                                      ? WB_COLORS.warn
                                      : pill.tone === "ultra"
                                        ? WB_COLORS.ultraAccent
                                        : WB_COLORS.inkPrimary,
                              fontFamily: WB_FONTS.mono,
                              fontSize: "11.5px",
                              cursor: "pointer"
                            })
                            .on("click", () =>
                              RichAgenticComposerMessage.SelectedPillForInspect({ id: pill.id })
                            )
                            .children(
                              Icon(h, { name: pill.icon, size: 14 }),
                              h.span.children(pill.displayToken)
                            ),
                          h.button
                            .attrs({
                              type: "button",
                              "aria-label": `Remove ${pill.kindLabel}`,
                              "data-testid": `remove-pill-${pill.id}`
                            })
                            .style({
                              display: "inline-flex",
                              alignItems: "center",
                              justifyContent: "center",
                              padding: "4px 6px",
                              backgroundColor: "transparent",
                              border: "none",
                              borderLeft: `1px solid ${WB_COLORS.hairlineSubtle}`,
                              color: WB_COLORS.inkMuted,
                              cursor: "pointer"
                            })
                            .on("click", () =>
                              RichAgenticComposerMessage.RemovedPill({ id: pill.id })
                            )
                            .children("×")
                        )
                    }),

                    // `+ Add Pill` Palette Trigger
                    h.button
                      .attrs({
                        type: "button",
                        "aria-expanded": `${model.paletteOpen}`,
                        "data-testid": "add-pill-palette-btn"
                      })
                      .style(
                        wbButtonStyle({
                          variant: model.paletteOpen ? "primary" : "subtle",
                          compact: true
                        })
                      )
                      .on("click", RichAgenticComposerMessage.ToggledAddPillPalette())
                      .children(Icon(h, { name: "plus", size: 14 }), "Add Pill")
                  ),

                // Optional `+ Add Pill` 19-Type Picker Palette
                model.paletteOpen
                  ? h.div
                      .attrs({ "data-testid": "add-pill-palette-popover" })
                      .style({
                        padding: "10px",
                        borderRadius: "10px",
                        backgroundColor: WB_COLORS.surface1,
                        border: `1px solid ${WB_COLORS.hairlineStrong}`,
                        display: "flex",
                        flexDirection: "column",
                        gap: "8px"
                      })
                      .children(
                        h.div
                          .style({
                            display: "flex",
                            alignItems: "center",
                            justifyContent: "space-between",
                            gap: "8px"
                          })
                          .children(
                            h.input
                              .attrs({
                                type: "search",
                                "aria-label": "Filter 19 context pill types",
                                placeholder:
                                  "Search all 19 pill types (@file, DiffReviewCommentChip, $skill, @mcp-resource…)"
                              })
                              .style(wbInputStyle(false))
                              .value(model.paletteFilter)
                              .on("input", ({ value }) =>
                                RichAgenticComposerMessage.UpdatedPaletteFilter({ value })
                              ),
                            h.button
                              .attrs({ type: "button" })
                              .style(wbButtonStyle({ variant: "ghost", compact: true }))
                              .on("click", RichAgenticComposerMessage.ToggledAddPillPalette())
                              .children(Icon(h, { name: "x", size: 14 }))
                          ),

                        h.div
                          .style({
                            display: "grid",
                            gridTemplateColumns: "repeat(auto-fill, minmax(210px, 1fr))",
                            gap: "6px",
                            maxHeight: "210px",
                            overflowY: "auto"
                          })
                          .children(
                            filteredCatalog.map((spec) => {
                              const alreadyAttached = model.activePillIds.includes(spec.id)
                              return h.button
                                .key(spec.id)
                                .attrs({
                                  type: "button",
                                  "data-testid": `palette-insert-${spec.id}`
                                })
                                .style({
                                  display: "flex",
                                  alignItems: "center",
                                  justifyContent: "space-between",
                                  gap: "6px",
                                  padding: "6px 8px",
                                  borderRadius: "7px",
                                  backgroundColor: alreadyAttached
                                    ? WB_COLORS.surface2
                                    : WB_COLORS.surface0,
                                  border: `1px solid ${
                                    alreadyAttached ? WB_COLORS.okBorder : WB_COLORS.hairline
                                  }`,
                                  color: WB_COLORS.inkPrimary,
                                  fontFamily: WB_FONTS.mono,
                                  fontSize: "11px",
                                  cursor: "pointer",
                                  textAlign: "left"
                                })
                                .on("click", () =>
                                  RichAgenticComposerMessage.AddedPill({ id: spec.id })
                                )
                                .children(
                                  h.span
                                    .style({ display: "inline-flex", alignItems: "center", gap: "6px" })
                                    .children(
                                      Icon(h, { name: spec.icon, size: 14 }),
                                      spec.kindLabel
                                    ),
                                  h.span
                                    .style({
                                      color: alreadyAttached ? WB_COLORS.ok : WB_COLORS.inkMuted,
                                      fontSize: "10px"
                                    })
                                    .children(alreadyAttached ? "Added" : "+ Insert")
                                )
                            })
                          )
                      )
                  : null,

                // 2) Rich Prompt Textarea
                h.textarea
                  .attrs({
                    rows: "3",
                    "aria-label": "Agentic prompt composer",
                    placeholder: "Type @ for files/symbols, $ for skills, or steer the running turn…",
                    "data-testid": "rich-composer-textarea"
                  })
                  .style({
                    width: "100%",
                    resize: "vertical",
                    minHeight: "66px",
                    backgroundColor: "transparent",
                    border: "none",
                    outline: "none",
                    color: WB_COLORS.inkPrimary,
                    fontFamily: WB_FONTS.sans,
                    fontSize: "13.5px",
                    lineHeight: "1.5"
                  })
                  .value(model.draftText)
                  .on("input", ({ value }) =>
                    RichAgenticComposerMessage.UpdatedDraftText({ value })
                  )
                  .on(
                    "keydown",
                    ({ key, shift, composing }) =>
                      key === "Enter" && !shift && !composing
                        ? RichAgenticComposerMessage.SubmittedComposer()
                        : undefined,
                    { preventDefault: true }
                  ),

                // 3) Bottom Composer Bar: 5-Stop Reasoning Effort Slider + Live-Turn Steer|Queue Segmented Toggle + Enter Action
                h.div
                  .style({
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "space-between",
                    gap: "12px",
                    flexWrap: "wrap",
                    paddingTop: "10px",
                    borderTop: `1px solid ${WB_COLORS.hairline}`
                  })
                  .children(
                    // Left: 5-Stop Reasoning Effort Slider (`Low` / `Med` / `High` / `Max` / `Ultra`)
                    h.div
                      .attrs({
                        role: "group",
                        "aria-label": "5-Stop Reasoning Effort Slider",
                        "data-testid": "reasoning-effort-slider"
                      })
                      .style({
                        display: "flex",
                        alignItems: "center",
                        gap: "8px",
                        flexWrap: "wrap"
                      })
                      .children(
                        h.div
                          .style({
                            display: "inline-flex",
                            alignItems: "center",
                            padding: "3px",
                            borderRadius: "9px",
                            backgroundColor: WB_COLORS.surface1,
                            border: `1px solid ${
                              isUltra ? WB_COLORS.ultraBorder : WB_COLORS.hairline
                            }`,
                            gap: "2px"
                          })
                          .children(
                            EFFORT_STOPS.map((stop) => {
                              const active = model.effort === stop
                              const stopIsUltra = stop === "Ultra"
                              return h.button
                                .key(stop)
                                .attrs({
                                  type: "button",
                                  "aria-pressed": `${active}`,
                                  "data-testid": `effort-stop-${stop.toLowerCase()}`
                                })
                                .style({
                                  padding: "4px 9px",
                                  borderRadius: "6px",
                                  border: active
                                    ? `1px solid ${
                                        stopIsUltra
                                          ? WB_COLORS.ultraBorder
                                          : WB_COLORS.hairlineStrong
                                      }`
                                    : "1px solid transparent",
                                  backgroundColor: active
                                    ? stopIsUltra
                                      ? WB_COLORS.ultraBg
                                      : WB_COLORS.surface3
                                    : "transparent",
                                  color: active
                                    ? stopIsUltra
                                      ? WB_COLORS.ultraAccent
                                      : WB_COLORS.inkPrimary
                                    : WB_COLORS.inkMuted,
                                  fontFamily: WB_FONTS.sans,
                                  fontSize: "11.5px",
                                  fontWeight: active ? "600" : "500",
                                  cursor: "pointer"
                                })
                                .on("click", () =>
                                  RichAgenticComposerMessage.SetReasoningEffort({ effort: stop })
                                )
                                .children(stopIsUltra ? "✦ Ultra" : stop)
                            })
                          ),

                        // Dynamic compute / token budget badge
                        wbBadge(h, {
                          label: `${effortSpec.thinkingBudget} · ${effortSpec.multiplier}`,
                          tone: isUltra ? "ultra" : effortSpec.index >= 2 ? "info" : "neutral",
                          icon: "brain",
                          mono: true
                        })
                      ),

                    // Right: Live-Turn `Steer | Queue` Segmented Toggle + Enter Behavior Badge + Submit
                    h.div
                      .style({
                        display: "flex",
                        alignItems: "center",
                        gap: "8px",
                        flexWrap: "wrap"
                      })
                      .children(
                        // Segmented Steer | Queue toggle
                        h.div
                          .attrs({
                            role: "group",
                            "aria-label": "Busy turn delivery mode",
                            "data-testid": "steer-queue-toggle"
                          })
                          .style({
                            display: "inline-flex",
                            alignItems: "center",
                            padding: "2px",
                            borderRadius: "8px",
                            backgroundColor: WB_COLORS.surface1,
                            border: `1px solid ${WB_COLORS.hairline}`
                          })
                          .children(
                            (
                              [
                                { id: "steer" as const, label: "Steer" },
                                { id: "queue" as const, label: "Queue" }
                              ]
                            ).map((opt) => {
                              const active = model.turnMode === opt.id
                              return h.button
                                .key(opt.id)
                                .attrs({
                                  type: "button",
                                  "aria-pressed": `${active}`,
                                  "data-testid": `turn-mode-${opt.id}`
                                })
                                .style({
                                  padding: "4px 10px",
                                  borderRadius: "6px",
                                  border: "none",
                                  backgroundColor: active ? WB_COLORS.surface3 : "transparent",
                                  color: active ? WB_COLORS.inkPrimary : WB_COLORS.inkMuted,
                                  fontFamily: WB_FONTS.sans,
                                  fontSize: "11.5px",
                                  fontWeight: active ? "600" : "500",
                                  cursor: "pointer"
                                })
                                .on("click", () =>
                                  RichAgenticComposerMessage.SetTurnMode({ mode: opt.id })
                                )
                                .children(opt.label)
                            })
                          ),

                        // Dynamic Enter behavior badge
                        h.span
                          .attrs({ "data-testid": "enter-behavior-badge" })
                          .style({
                            display: "inline-flex",
                            alignItems: "center",
                            gap: "5px",
                            padding: "4px 9px",
                            borderRadius: "7px",
                            backgroundColor:
                              model.busyTurnActive && model.turnMode === "steer"
                                ? WB_COLORS.warnBg
                                : WB_COLORS.surface1,
                            border: `1px solid ${
                              model.busyTurnActive && model.turnMode === "steer"
                                ? WB_COLORS.warnBorder
                                : WB_COLORS.hairline
                            }`,
                            color:
                              model.busyTurnActive && model.turnMode === "steer"
                                ? WB_COLORS.warn
                                : WB_COLORS.inkBody,
                            fontSize: "11.5px"
                          })
                          .children(wbKbd(h, "↵"), enterBehaviorLabel),

                        h.button
                          .attrs({
                            type: "button",
                            "data-testid": "composer-submit-btn"
                          })
                          .style(
                            wbButtonStyle({
                              variant: isUltra ? "ultra" : "primary"
                            })
                          )
                          .on("click", RichAgenticComposerMessage.SubmittedComposer())
                          .children(
                            Icon(h, { name: "arrow-up", size: 14 }),
                            model.busyTurnActive
                              ? model.turnMode === "steer"
                                ? "Steer"
                                : "Queue"
                              : "Send"
                          )
                      )
                  )
              ),

            // 4) Structured Context Pill Payload Inspector Card Below Composer
            inspectedPill
              ? h.section
                  .attrs({
                    "aria-label": "Structured Context Pill Payload Inspector",
                    "data-testid": "pill-payload-inspector"
                  })
                  .style({
                    padding: "12px 14px",
                    borderRadius: "10px",
                    backgroundColor: WB_COLORS.void,
                    border: `1px solid ${WB_COLORS.hairline}`,
                    display: "flex",
                    flexDirection: "column",
                    gap: "8px"
                  })
                  .children(
                    h.div
                      .style({
                        display: "flex",
                        alignItems: "center",
                        justifyContent: "space-between",
                        gap: "8px",
                        flexWrap: "wrap"
                      })
                      .children(
                        h.div.style({ display: "flex", alignItems: "center", gap: "8px" }).children(
                          Icon(h, { name: inspectedPill.icon, size: 16 }),
                          h.span
                            .style({
                              fontSize: "12.5px",
                              fontWeight: "600",
                              color: WB_COLORS.inkPrimary,
                              fontFamily: WB_FONTS.mono
                            })
                            .children(inspectedPill.kindLabel),
                          wbBadge(h, { label: inspectedPill.category, tone: inspectedPill.tone }),
                          h.span
                            .style({
                              fontSize: "11.5px",
                              fontFamily: WB_FONTS.mono,
                              color: WB_COLORS.inkMuted
                            })
                            .children(inspectedPill.sourceLocator)
                        ),
                        wbBadge(h, {
                          label: `~${inspectedPill.tokenEstimate} context tokens`,
                          mono: true
                        })
                      ),
                    h.pre
                      .style({
                        margin: "0",
                        padding: "10px 12px",
                        borderRadius: "8px",
                        backgroundColor: WB_COLORS.surface0,
                        border: `1px solid ${WB_COLORS.hairlineSubtle}`,
                        fontFamily: WB_FONTS.mono,
                        fontSize: "11.5px",
                        lineHeight: "1.5",
                        color: WB_COLORS.synString,
                        overflowX: "auto"
                      })
                      .children(inspectedPill.structuredPayload)
                  )
              : null
          )
      )
  }
})
