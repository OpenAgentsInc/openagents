import { Schema, Stream } from "effect"
import { Subscription, UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { Icon, RingGlyph } from "@openagentsinc/ui"
import {
  WB_COLORS,
  WB_FONTS,
  wbBadge,
  wbButtonStyle,
  wbInputStyle,
  wbKbd,
  wbStageStyle,
  wbTopChromeStyle
} from "./workbenchStyles.ts"

export const ReviewStageModeSchema = Schema.Literals(["diff-review", "turn-scrub-rail"])
export type ReviewStageMode = typeof ReviewStageModeSchema.Type

export const DiffLayoutModeSchema = Schema.Literals(["unified", "split"])
export type DiffLayoutMode = typeof DiffLayoutModeSchema.Type

export type LspTokenId = "SessionRunner" | "LayerNode" | "Deferred<SteeringOutcome>"

interface LspSymbolDoc {
  readonly id: LspTokenId
  readonly signature: string
  readonly jsdoc: string
  readonly definitionPath: string
  readonly referencesCount: number
}

const LSP_SYMBOLS: Record<LspTokenId, LspSymbolDoc> = {
  SessionRunner: {
    id: "SessionRunner",
    signature:
      "export interface SessionRunner {\n  readonly runTurn: (input: TurnInput) => Effect.Effect<TurnResult, SessionError, LayerNode>\n  readonly steer: (directive: SteerDirective) => Effect.Effect<SteeringOutcome>\n}",
    jsdoc:
      "Coordinates single-writer Effect turn execution, mid-turn tool-boundary steering, and deterministic snapshot persistence.",
    definitionPath: "packages/agent/src/SessionRunner.ts:114",
    referencesCount: 14
  },
  LayerNode: {
    id: "LayerNode",
    signature:
      "export type LayerNode = Layer.Layer<\n  ToolRegistry | WorkspaceFs | SubagentSupervisor,\n  ConfigError,\n  Scope.Scope\n>",
    jsdoc:
      "Scoped dependency graph injected into every agent turn and branched worktree child fiber.",
    definitionPath: "packages/agent/src/LayerNode.ts:42",
    referencesCount: 9
  },
  "Deferred<SteeringOutcome>": {
    id: "Deferred<SteeringOutcome>",
    signature:
      "type Deferred<SteeringOutcome> = Effect.Deferred<\n  { readonly _tag: 'AppliedAfterTool'; readonly toolCallId: string } |\n  { readonly _tag: 'QueuedForNextTurn'; readonly position: number },\n  never\n>",
    jsdoc:
      "One-shot synchronization primitive resolved at the exact boundary of the in-flight tool invocation.",
    definitionPath: "packages/agent/src/SessionRunner.ts:118",
    referencesCount: 6
  }
}

interface DiffLineRow {
  readonly id: string
  readonly oldLine: number | null
  readonly newLine: number | null
  readonly kind: "context" | "del" | "add"
  readonly prefix: string
  readonly highlightToken?: LspTokenId | undefined
  readonly suffix: string
}

const TOP_DIFF_ROWS: ReadonlyArray<DiffLineRow> = [
  {
    id: "L14",
    oldLine: 14,
    newLine: 14,
    kind: "context",
    prefix: "import { Deferred, Effect, Layer, Queue } from 'effect'",
    suffix: ""
  },
  {
    id: "L15",
    oldLine: 15,
    newLine: 15,
    kind: "context",
    prefix: "import type { ",
    highlightToken: "LayerNode",
    suffix: " } from './LayerNode.ts'"
  },
  {
    id: "L16-del",
    oldLine: 16,
    newLine: null,
    kind: "del",
    prefix: "const awaitSteerSlot = () => Effect.void",
    suffix: ""
  },
  {
    id: "L16-add",
    oldLine: null,
    newLine: 16,
    kind: "add",
    prefix: "const makeSteerGate = (): Effect.Effect<",
    highlightToken: "Deferred<SteeringOutcome>",
    suffix: "> => Deferred.make()"
  },
  {
    id: "L17",
    oldLine: 17,
    newLine: 17,
    kind: "context",
    prefix: "",
    suffix: "// Hidden unchanged region follows (L18–L41)"
  }
]

const FOLDED_24_UNCHANGED_ROWS: ReadonlyArray<DiffLineRow> = Array.from(
  { length: 24 },
  (_, idx) => {
    const lineNum = 18 + idx
    const sampleLines = [
      "export interface TurnCheckpoint { readonly turn: number; readonly sha: string }",
      "const defaultSteerTimeoutMs = 250",
      "const recordTelemetrySpan = (label: string, tok: number) => Effect.annotateCurrentSpan({ label, tok })",
      "const normalizeToolExit = (code: number): 'ok' | 'failed' => (code === 0 ? 'ok' : 'failed')"
    ]
    return {
      id: `fold-L${lineNum}`,
      oldLine: lineNum,
      newLine: lineNum,
      kind: "context" as const,
      prefix: `  // [L${lineNum}] ${sampleLines[idx % sampleLines.length]}`,
      suffix: ""
    }
  }
)

const BOTTOM_DIFF_ROWS: ReadonlyArray<DiffLineRow> = [
  {
    id: "L113",
    oldLine: 113,
    newLine: 113,
    kind: "context",
    prefix: "export const makeLiveRunner = (deps: ",
    highlightToken: "LayerNode",
    suffix: ") =>"
  },
  {
    id: "L114-del",
    oldLine: 114,
    newLine: null,
    kind: "del",
    prefix: "  Effect.gen(function* () { /* legacy unbounded queue */ })",
    suffix: ""
  },
  {
    id: "L114-add",
    oldLine: null,
    newLine: 114,
    kind: "add",
    prefix: "  Effect.serviceOption(",
    highlightToken: "SessionRunner",
    suffix: ").pipe(Effect.withSpan('SessionRunner.make'))"
  },
  {
    id: "L118-add",
    oldLine: null,
    newLine: 118,
    kind: "add",
    prefix: "  const gate: ",
    highlightToken: "Deferred<SteeringOutcome>",
    suffix: " = yield* Deferred.make<SteeringOutcome>()"
  },
  {
    id: "L119",
    oldLine: 115,
    newLine: 119,
    kind: "context",
    prefix: "  return { gate, deps }",
    suffix: ""
  }
]

const ReviewCommentSchema = Schema.Struct({
  id: Schema.String,
  rowId: Schema.String,
  lineLabel: Schema.String,
  author: Schema.String,
  body: Schema.String
})
type ReviewComment = typeof ReviewCommentSchema.Type

const INITIAL_REVIEW_COMMENTS: ReadonlyArray<ReviewComment> = [
  {
    id: "rc-1",
    rowId: "L16-add",
    lineLabel: "SessionRunner.ts#L16",
    author: "Chris",
    body: "Prefer Effect.acquireRelease around makeSteerGate so interrupted fibers settle the Deferred."
  },
  {
    id: "rc-2",
    rowId: "L118-add",
    lineLabel: "SessionRunner.ts#L118",
    author: "Chris",
    body: "Race Deferred.await(gate) against tool completion so 'Steer' wins before next LLM request."
  }
]

export interface ScrubTurnEntry {
  readonly turn: number
  readonly kind: "edit" | "bash-fail" | "approval" | "prompt"
  readonly prompt: string
  readonly outcome: string
  readonly deltaBadge: string
  readonly timestamp: string
}

export const EIGHTEEN_SCRUB_TURNS: ReadonlyArray<ScrubTurnEntry> = [
  {
    turn: 1,
    kind: "prompt",
    prompt: "Audit SessionRunner steering & worktree isolation invariants across packages/agent.",
    outcome: "Read 14 files · Mapped 3 race conditions in mid-turn steer delivery",
    deltaBadge: "14 files read",
    timestamp: "09:01"
  },
  {
    turn: 2,
    kind: "edit",
    prompt: "Extract SteerDirective schema & TaggedEnum events into contracts/steering.ts.",
    outcome: "Created packages/agent/src/contracts/steering.ts",
    deltaBadge: "+62 -0",
    timestamp: "09:03"
  },
  {
    turn: 3,
    kind: "bash-fail",
    prompt: "Run workspace typecheck to catch downstream callers of legacy steerQueue.",
    outcome: "pnpm check failed (exit 2) — 3 call sites in SessionRunner.ts expect SteerGate",
    deltaBadge: "EXIT 2",
    timestamp: "09:05"
  },
  {
    turn: 4,
    kind: "edit",
    prompt: "Migrate SessionRunner.ts#L114 to Deferred<SteeringOutcome> & LayerNode.",
    outcome: "Updated SessionRunner.ts with interruptible Deferred gate",
    deltaBadge: "+48 -19",
    timestamp: "09:07"
  },
  {
    turn: 5,
    kind: "approval",
    prompt: "Spawn isolated git worktree wt/workbench-parity for parallel subagent verification.",
    outcome: "Approved `git worktree add ../wt-workbench-parity` by Chris",
    deltaBadge: "APPROVED",
    timestamp: "09:09"
  },
  {
    turn: 6,
    kind: "prompt",
    prompt: "Inspect Open-In target launcher table across macOS IDEs, JetBrains & terminals.",
    outcome: "Cataloged all 29 launcher CLI templates (Zed, Cursor, Ghostty, RustRover…)",
    deltaBadge: "29 targets",
    timestamp: "09:11"
  },
  {
    turn: 7,
    kind: "edit",
    prompt: "Implement 16px straddled ResizableSplitPane sash with keyboard ±4%/±10% & dblclick.",
    outcome: "Wired ARIA separator, pointer capture drag & 720px/960px auto-collapse",
    deltaBadge: "+114 -12",
    timestamp: "09:14"
  },
  {
    turn: 8,
    kind: "bash-fail",
    prompt: "Verify Storybook accessibility audit on separator aria-orientation.",
    outcome: "a11y check flagged missing aria-valuemin/aria-valuemax on vertical separator",
    deltaBadge: "A11Y WARN",
    timestamp: "09:16"
  },
  {
    turn: 9,
    kind: "edit",
    prompt: "Add aria-valuemin='20' aria-valuemax='80' and keyboard Home/End bounds.",
    outcome: "All 18 axe-core separator assertions passing",
    deltaBadge: "+16 -4",
    timestamp: "09:17"
  },
  {
    turn: 10,
    kind: "prompt",
    prompt: "Design Option+Space floating companion & macOS Notch voice/screen-share HUD.",
    outcome: "Synthesized Darklit v2 spotlight pill + 24kHz audio bar subscription",
    deltaBadge: "Spec ready",
    timestamp: "09:20"
  },
  {
    turn: 11,
    kind: "approval",
    prompt: "Request CGWindowList screen-share permission for Simulator — iPhone 17.",
    outcome: "Approved scoped window capture (640×420 region lock)",
    deltaBadge: "APPROVED",
    timestamp: "09:22"
  },
  {
    turn: 12,
    kind: "edit",
    prompt: "Build RichAgenticComposer with all 19 atomic inline context pills & Ultra slider.",
    outcome: "Wired 19 pill schemas, Steer|Queue toggle & 128K Ultra accent ring",
    deltaBadge: "+188 -0",
    timestamp: "09:26"
  },
  {
    turn: 13,
    kind: "edit",
    prompt: "Add gutter '+' inline diff review comments & DiffReviewCommentChip minting.",
    outcome: "Connected gutter comment composer directly to docked agent batch bar",
    deltaBadge: "+94 -8",
    timestamp: "09:29"
  },
  {
    turn: 14,
    kind: "bash-fail",
    prompt: "Run Vitest snapshot suite on folded unchanged diff lines (L18–L41).",
    outcome: "Mismatch on line-number offset after unfolding 24 lines (fixed off-by-one)",
    deltaBadge: "1 FAILED",
    timestamp: "09:31"
  },
  {
    turn: 15,
    kind: "edit",
    prompt: "Fix bottom hunk newLine offset (L114..L119) and add LSP hover popover.",
    outcome: "Verified exact line numbers + Go-to-Definition popover on 3 symbols",
    deltaBadge: "+31 -7",
    timestamp: "09:33"
  },
  {
    turn: 16,
    kind: "approval",
    prompt: "Launch 6 concurrent verification subagents in 2D SubagentWorkbenchGrid.",
    outcome: "Approved 3×2 parallel worktree grid (Lead, UI A/B, Diff, Sec, Perf)",
    deltaBadge: "6 AGENTS",
    timestamp: "09:35"
  },
  {
    turn: 17,
    kind: "edit",
    prompt: "Wire multi-tab split Web PTY drawer with 'Add selection to chat (L14–L19)'.",
    outcome: "Mints structured TerminalSelectionChip directly from PTY highlight",
    deltaBadge: "+106 -3",
    timestamp: "09:38"
  },
  {
    turn: 18,
    kind: "edit",
    prompt: "Run final tsc --noEmit across apps/storybook and prepare Bucket 3 report.",
    outcome: "0 TypeScript errors across all 5 Workbench organism suites (16 stories)",
    deltaBadge: "PASS · 0 ERR",
    timestamp: "09:40"
  }
]

export const CodeReviewAndScrubRailProps = Schema.Struct({
  stageMode: ReviewStageModeSchema,
  diffLayout: DiffLayoutModeSchema,
  unchangedFoldExpanded: Schema.Boolean,
  initialLspSymbol: Schema.Literals(["none", "SessionRunner", "LayerNode", "Deferred<SteeringOutcome>"]),
  initialActiveTurn: Schema.Number
})
export type CodeReviewAndScrubRailProps = typeof CodeReviewAndScrubRailProps.Type

const CodeReviewAndScrubRailModel = Schema.Struct({
  stageMode: ReviewStageModeSchema,
  diffLayout: DiffLayoutModeSchema,
  unchangedFoldExpanded: Schema.Boolean,
  openCommentRowId: Schema.NullOr(Schema.String),
  commentDraft: Schema.String,
  comments: Schema.Array(ReviewCommentSchema),
  activeLspSymbol: Schema.NullOr(
    Schema.Literals(["SessionRunner", "LayerNode", "Deferred<SteeringOutcome>"])
  ),
  jumpedDefinitionNotice: Schema.NullOr(Schema.String),
  sentBatchCount: Schema.Number,
  lastSentSummary: Schema.NullOr(Schema.String),
  activeTurn: Schema.Number,
  hoveredTurn: Schema.NullOr(Schema.Number)
})

const CodeReviewAndScrubRailMessage = UiSchema.TaggedEnum({
  SyncedFromProps: {},
  SetStageMode: { mode: ReviewStageModeSchema },
  SetDiffLayout: { layout: DiffLayoutModeSchema },
  ToggledUnchangedFold: {},
  OpenedCommentComposerOnRow: { rowId: Schema.String },
  CancelledCommentComposer: {},
  UpdatedCommentDraft: { value: Schema.String },
  SubmittedReviewComment: { rowId: Schema.String, lineLabel: Schema.String },
  RemovedReviewComment: { id: Schema.String },
  SentReviewCommentsToAgent: {},
  SelectedLspSymbol: {
    symbol: Schema.NullOr(
      Schema.Literals(["SessionRunner", "LayerNode", "Deferred<SteeringOutcome>"])
    )
  },
  ClickedGoToDefinition: { path: Schema.String },
  HoveredScrubTurn: { turn: Schema.NullOr(Schema.Number) },
  JumpedToScrubTurn: { turn: Schema.Number }
})

export const CodeReviewAndScrubRail = Html.component({
  name: "CodeReviewAndScrubRail",
  props: CodeReviewAndScrubRailProps,
  model: CodeReviewAndScrubRailModel,
  message: CodeReviewAndScrubRailMessage,
  restore: false
}).make({
  init: ({ props }) => ({
    stageMode: props.stageMode,
    diffLayout: props.diffLayout,
    unchangedFoldExpanded: props.unchangedFoldExpanded,
    openCommentRowId: null,
    commentDraft: "",
    comments: [...INITIAL_REVIEW_COMMENTS],
    activeLspSymbol: props.initialLspSymbol === "none" ? null : props.initialLspSymbol,
    jumpedDefinitionNotice: null,
    sentBatchCount: 0,
    lastSentSummary: null,
    activeTurn: Math.max(1, Math.min(18, props.initialActiveTurn)),
    hoveredTurn: null
  }),
  subscriptions: ({ props }) => [
    Subscription.make(
      "sync-code-review-scrub-props",
      [
        props.stageMode,
        props.diffLayout,
        props.unchangedFoldExpanded,
        props.initialLspSymbol,
        props.initialActiveTurn
      ],
      () => Stream.make(CodeReviewAndScrubRailMessage.SyncedFromProps())
    )
  ],
  update: {
    SyncedFromProps: ($) =>
      $.evolve({
        stageMode: $.props.stageMode,
        diffLayout: $.props.diffLayout,
        unchangedFoldExpanded: $.props.unchangedFoldExpanded,
        activeLspSymbol:
          $.props.initialLspSymbol === "none" ? null : $.props.initialLspSymbol,
        activeTurn: Math.max(1, Math.min(18, $.props.initialActiveTurn))
      }),
    SetStageMode: ($, { mode }) => $.evolve({ stageMode: mode }),
    SetDiffLayout: ($, { layout }) => $.evolve({ diffLayout: layout }),
    ToggledUnchangedFold: ($) =>
      $.evolve({ unchangedFoldExpanded: !$.model.unchangedFoldExpanded }),
    OpenedCommentComposerOnRow: ($, { rowId }) =>
      $.evolve({
        openCommentRowId: $.model.openCommentRowId === rowId ? null : rowId,
        commentDraft: ""
      }),
    CancelledCommentComposer: ($) =>
      $.evolve({ openCommentRowId: null, commentDraft: "" }),
    UpdatedCommentDraft: ($, { value }) => $.evolve({ commentDraft: value }),
    SubmittedReviewComment: ($, { rowId, lineLabel }) => {
      const body = $.model.commentDraft.trim()
      if (body.length === 0) return $.model
      const nextComment: ReviewComment = {
        id: `rc-${$.model.comments.length + 1}-${Date.now() % 1000}`,
        rowId,
        lineLabel,
        author: "Chris",
        body
      }
      return $.evolve({
        openCommentRowId: null,
        commentDraft: "",
        comments: [...$.model.comments, nextComment]
      })
    },
    RemovedReviewComment: ($, { id }) =>
      $.evolve({
        comments: $.model.comments.filter((c) => c.id !== id)
      }),
    SentReviewCommentsToAgent: ($) => {
      if ($.model.comments.length === 0) return $.model
      return $.evolve({
        sentBatchCount: $.model.sentBatchCount + 1,
        lastSentSummary: `Dispatched ${$.model.comments.length} DiffReviewCommentChips (${$.model.comments
          .map((c) => c.lineLabel)
          .join(", ")}) into active agent composer`
      })
    },
    SelectedLspSymbol: ($, { symbol }) =>
      $.evolve({ activeLspSymbol: symbol, jumpedDefinitionNotice: null }),
    ClickedGoToDefinition: ($, { path }) =>
      $.evolve({ jumpedDefinitionNotice: `Opened definition at ${path}` }),
    HoveredScrubTurn: ($, { turn }) => $.evolve({ hoveredTurn: turn }),
    JumpedToScrubTurn: ($, { turn }) =>
      $.evolve({ activeTurn: turn, hoveredTurn: turn })
  },
  view: (h, model) =>
    h.div
      .attrs({ "data-testid": "code-review-and-scrub-root" })
      .style({
        width: "100%",
        padding: "16px",
        backgroundColor: WB_COLORS.void,
        boxSizing: "border-box",
        display: "flex",
        flexDirection: "column",
        gap: "12px"
      })
      .children(
        // Top Organism Switcher
        h.div
          .style({
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            gap: "10px",
            flexWrap: "wrap",
            padding: "8px 12px",
            borderRadius: "10px",
            backgroundColor: WB_COLORS.surface0,
            border: `1px solid ${WB_COLORS.hairline}`
          })
          .children(
            h.div.style({ display: "flex", alignItems: "center", gap: "8px" }).children(
              wbBadge(h, {
                label: "Code Diff Review · Unchanged Folds · LSP Hover · TurnScrubRail",
                tone: "info",
                ring: { state: "active" }
              })
            ),
            h.div.style({ display: "flex", gap: "6px" }).children(
              h.button
                .attrs({
                  type: "button",
                  "data-testid": "mode-diff-review-btn"
                })
                .style(
                  wbButtonStyle({
                    variant: model.stageMode === "diff-review" ? "primary" : "subtle",
                    compact: true
                  })
                )
                .on(
                  "click",
                  CodeReviewAndScrubRailMessage.SetStageMode({ mode: "diff-review" })
                )
                .children(Icon(h, { name: "git-diff", size: 14 }), "Diff Review, Folds & LSP Hover"),
              h.button
                .attrs({
                  type: "button",
                  "data-testid": "mode-turn-scrub-btn"
                })
                .style(
                  wbButtonStyle({
                    variant: model.stageMode === "turn-scrub-rail" ? "primary" : "subtle",
                    compact: true
                  })
                )
                .on(
                  "click",
                  CodeReviewAndScrubRailMessage.SetStageMode({ mode: "turn-scrub-rail" })
                )
                .children(Icon(h, { name: "rail", size: 14 }), "18-Turn Thread + TurnScrubRail")
            )
          ),

        model.stageMode === "diff-review"
          ? renderInteractiveDiffReview(h, model)
          : renderTurnScrubRailViewport(h, model)
      )
})

const renderInteractiveDiffReview = (
  h: Html.H<typeof CodeReviewAndScrubRailMessage.Type>,
  model: typeof CodeReviewAndScrubRailModel.Type
) => {
  const lspDoc = model.activeLspSymbol ? LSP_SYMBOLS[model.activeLspSymbol] : null
  const commentCount = model.comments.length

  const renderSingleDiffRow = (row: DiffLineRow) => {
    const lineNum = row.newLine ?? row.oldLine ?? 0
    const lineLabel = `SessionRunner.ts#L${lineNum}`
    const rowComments = model.comments.filter((c) => c.rowId === row.id)
    const isComposerOpen = model.openCommentRowId === row.id

    const rowBg =
      row.kind === "add"
        ? "rgba(74, 222, 128, 0.10)"
        : row.kind === "del"
          ? "rgba(240, 100, 88, 0.10)"
          : "transparent"
    const signChar = row.kind === "add" ? "+" : row.kind === "del" ? "-" : " "
    const signColor =
      row.kind === "add"
        ? WB_COLORS.ok
        : row.kind === "del"
          ? WB_COLORS.alert
          : WB_COLORS.inkFaint

    const renderCodeTokens = () =>
      h.span
        .style({
          fontFamily: WB_FONTS.mono,
          fontSize: "12px",
          color: WB_COLORS.inkPrimary,
          whiteSpace: "pre"
        })
        .children(
          h.span.children(row.prefix),
          row.highlightToken
            ? h.button
                .attrs({
                  type: "button",
                  "data-testid": `lsp-token-${row.id}-${row.highlightToken}`
                })
                .style({
                  display: "inline",
                  padding: "1px 5px",
                  borderRadius: "4px",
                  backgroundColor:
                    model.activeLspSymbol === row.highlightToken
                      ? WB_COLORS.infoBg
                      : "rgba(122, 162, 196, 0.10)",
                  border: `1px solid ${
                    model.activeLspSymbol === row.highlightToken
                      ? WB_COLORS.info
                      : WB_COLORS.infoBorder
                  }`,
                  color: WB_COLORS.synType,
                  fontFamily: WB_FONTS.mono,
                  fontSize: "12px",
                  cursor: "pointer"
                })
                .on("pointerenter", () =>
                  CodeReviewAndScrubRailMessage.SelectedLspSymbol({
                    symbol: row.highlightToken!
                  })
                )
                .on("click", () =>
                  CodeReviewAndScrubRailMessage.SelectedLspSymbol({
                    symbol: row.highlightToken!
                  })
                )
                .children(row.highlightToken)
            : null,
          h.span.children(row.suffix)
        )

    return h.div
      .key(row.id)
      .style({ display: "flex", flexDirection: "column" })
      .children(
        // Diff Code Line (Unified vs Split)
        model.diffLayout === "unified"
          ? h.div
              .style({
                display: "flex",
                alignItems: "center",
                backgroundColor: rowBg,
                borderBottom: `1px solid ${WB_COLORS.hairlineSubtle}`,
                minHeight: "28px"
              })
              .children(
                // Gutter `+` Review Comment Trigger
                h.button
                  .attrs({
                    type: "button",
                    title: `Add inline review comment on ${lineLabel}`,
                    "aria-label": `Add review comment on ${lineLabel}`,
                    "data-testid": `gutter-plus-${row.id}`
                  })
                  .style({
                    width: "26px",
                    height: "24px",
                    marginLeft: "4px",
                    borderRadius: "5px",
                    border: `1px solid ${
                      isComposerOpen ? WB_COLORS.infoBorder : WB_COLORS.hairline
                    }`,
                    backgroundColor: isComposerOpen ? WB_COLORS.infoBg : WB_COLORS.surface1,
                    color: isComposerOpen ? WB_COLORS.info : WB_COLORS.inkPrimary,
                    fontFamily: WB_FONTS.mono,
                    fontSize: "12px",
                    fontWeight: "600",
                    cursor: "pointer",
                    flexShrink: "0"
                  })
                  .on("click", () =>
                    CodeReviewAndScrubRailMessage.OpenedCommentComposerOnRow({
                      rowId: row.id
                    })
                  )
                  .children("+"),

                // Old & New line numbers
                h.span
                  .style({
                    width: "38px",
                    textAlign: "right",
                    paddingRight: "8px",
                    fontFamily: WB_FONTS.mono,
                    fontSize: "11px",
                    color: WB_COLORS.inkFaint,
                    userSelect: "none",
                    flexShrink: "0"
                  })
                  .children(row.oldLine !== null ? String(row.oldLine) : ""),
                h.span
                  .style({
                    width: "38px",
                    textAlign: "right",
                    paddingRight: "10px",
                    fontFamily: WB_FONTS.mono,
                    fontSize: "11px",
                    color: WB_COLORS.inkMuted,
                    userSelect: "none",
                    flexShrink: "0"
                  })
                  .children(row.newLine !== null ? String(row.newLine) : ""),

                // +/- indicator + code
                h.span
                  .style({
                    width: "18px",
                    fontFamily: WB_FONTS.mono,
                    fontWeight: "600",
                    color: signColor,
                    flexShrink: "0"
                  })
                  .children(signChar),
                h.div.style({ flex: "1", overflowX: "auto", paddingRight: "12px" }).children(
                  renderCodeTokens()
                )
              )
          : // Split 2-column diff view
            h.div
              .style({
                display: "grid",
                gridTemplateColumns: "1fr 1fr",
                borderBottom: `1px solid ${WB_COLORS.hairlineSubtle}`,
                minHeight: "28px"
              })
              .children(
                // Left (Deletions / Context)
                h.div
                  .style({
                    display: "flex",
                    alignItems: "center",
                    gap: "6px",
                    padding: "2px 8px",
                    backgroundColor:
                      row.kind === "del" ? "rgba(240, 100, 88, 0.10)" : "transparent",
                    borderRight: `1px solid ${WB_COLORS.hairline}`
                  })
                  .children(
                    h.span
                      .style({
                        width: "30px",
                        textAlign: "right",
                        fontFamily: WB_FONTS.mono,
                        fontSize: "11px",
                        color: WB_COLORS.inkFaint
                      })
                      .children(row.oldLine !== null ? String(row.oldLine) : ""),
                    row.kind !== "add" ? renderCodeTokens() : null
                  ),
                // Right (Additions / Context + Gutter `+`)
                h.div
                  .style({
                    display: "flex",
                    alignItems: "center",
                    gap: "6px",
                    padding: "2px 8px",
                    backgroundColor:
                      row.kind === "add" ? "rgba(74, 222, 128, 0.10)" : "transparent"
                  })
                  .children(
                    h.button
                      .attrs({
                        type: "button",
                        "aria-label": `Add review comment on ${lineLabel}`
                      })
                      .style({
                        width: "22px",
                        height: "20px",
                        borderRadius: "4px",
                        border: `1px solid ${WB_COLORS.hairline}`,
                        backgroundColor: WB_COLORS.surface1,
                        color: WB_COLORS.inkPrimary,
                        fontFamily: WB_FONTS.mono,
                        fontSize: "11px",
                        cursor: "pointer"
                      })
                      .on("click", () =>
                        CodeReviewAndScrubRailMessage.OpenedCommentComposerOnRow({
                          rowId: row.id
                        })
                      )
                      .children("+"),
                    h.span
                      .style({
                        width: "30px",
                        textAlign: "right",
                        fontFamily: WB_FONTS.mono,
                        fontSize: "11px",
                        color: WB_COLORS.inkMuted
                      })
                      .children(row.newLine !== null ? String(row.newLine) : ""),
                    row.kind !== "del" ? renderCodeTokens() : null
                  )
              ),

        // Inline Review Comment Composer (when `+` clicked on this row)
        isComposerOpen
          ? h.div
              .attrs({ "data-testid": `inline-comment-composer-${row.id}` })
              .style({
                margin: "8px 16px 8px 64px",
                padding: "10px 12px",
                borderRadius: "9px",
                backgroundColor: WB_COLORS.surface1,
                border: `1px solid ${WB_COLORS.infoBorder}`,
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
                    fontSize: "11.5px",
                    color: WB_COLORS.inkMuted
                  })
                  .children(
                    h.span
                      .style({ fontFamily: WB_FONTS.mono, color: WB_COLORS.inkPrimary })
                      .children(`New review comment on ${lineLabel}`),
                    h.span.children("Mints DiffReviewCommentChip on submit")
                  ),
                h.input
                  .attrs({
                    type: "text",
                    placeholder: "Ask agent to adjust types, edge cases, or invariants on this line…",
                    "aria-label": `Review comment for ${lineLabel}`,
                    "data-testid": "inline-review-comment-input"
                  })
                  .style(wbInputStyle(false))
                  .value(model.commentDraft)
                  .on("input", ({ value }) =>
                    CodeReviewAndScrubRailMessage.UpdatedCommentDraft({ value })
                  )
                  .on(
                    "keydown",
                    ({ key, composing }) => {
                      if (composing) return undefined
                      if (key === "Enter") {
                        return CodeReviewAndScrubRailMessage.SubmittedReviewComment({
                          rowId: row.id,
                          lineLabel
                        })
                      }
                      if (key === "Escape") {
                        return CodeReviewAndScrubRailMessage.CancelledCommentComposer()
                      }
                      return undefined
                    },
                    { preventDefault: true }
                  ),
                h.div
                  .style({ display: "flex", justifyContent: "flex-end", gap: "6px" })
                  .children(
                    h.button
                      .attrs({ type: "button" })
                      .style(wbButtonStyle({ variant: "ghost", compact: true }))
                      .on("click", CodeReviewAndScrubRailMessage.CancelledCommentComposer())
                      .children("Cancel"),
                    h.button
                      .attrs({
                        type: "button",
                        "data-testid": "submit-inline-review-comment-btn"
                      })
                      .style(wbButtonStyle({ variant: "primary", compact: true }))
                      .on("click", () =>
                        CodeReviewAndScrubRailMessage.SubmittedReviewComment({
                          rowId: row.id,
                          lineLabel
                        })
                      )
                      .children("Add Review Comment")
                  )
              )
          : null,

        // Existing Threaded Review Comment Cards anchored beneath this row
        rowComments.map((comment) =>
          h.div
            .key(comment.id)
            .attrs({ "data-testid": `review-comment-card-${comment.id}` })
            .style({
              margin: "6px 16px 8px 64px",
              padding: "9px 12px",
              borderRadius: "9px",
              backgroundColor: WB_COLORS.surface0,
              border: `1px solid ${WB_COLORS.warnBorder}`,
              display: "flex",
              alignItems: "flex-start",
              justifyContent: "space-between",
              gap: "10px"
            })
            .children(
              h.div.style({ display: "flex", flexDirection: "column", gap: "4px" }).children(
                h.div.style({ display: "flex", alignItems: "center", gap: "6px" }).children(
                  wbBadge(h, {
                    label: `DiffReviewCommentChip · ${comment.lineLabel}`,
                    tone: "warn",
                    icon: "message-square",
                    mono: true
                  }),
                  h.span
                    .style({ fontSize: "11.5px", color: WB_COLORS.inkMuted })
                    .children(`by ${comment.author}`)
                ),
                h.div
                  .style({ fontSize: "12.5px", color: WB_COLORS.inkPrimary })
                  .children(comment.body)
              ),
              h.button
                .attrs({
                  type: "button",
                  "aria-label": `Remove comment on ${comment.lineLabel}`
                })
                .style(wbButtonStyle({ variant: "ghost", compact: true }))
                .on("click", () =>
                  CodeReviewAndScrubRailMessage.RemovedReviewComment({ id: comment.id })
                )
                .children(Icon(h, { name: "x", size: 14 }))
            )
        )
      )
  }

  return h.div
    .attrs({ "data-testid": "diff-review-stage" })
    .style({
      ...wbStageStyle,
      minHeight: "580px",
      justifyContent: "space-between"
    })
    .children(
      // Top Diff File Header + Split/Unified Toggle + Quick LSP Symbol Selector
      h.header.style(wbTopChromeStyle).children(
        h.div.style({ display: "flex", alignItems: "center", gap: "8px", flexWrap: "wrap" }).children(
          Icon(h, { name: "file-code", size: 16 }),
          h.span
            .style({
              fontFamily: WB_FONTS.mono,
              fontSize: "13px",
              fontWeight: "600",
              color: WB_COLORS.inkPrimary
            })
            .children("packages/agent/src/SessionRunner.ts"),
          wbBadge(h, { label: "+48 -11", tone: "ok", mono: true }),
          h.span
            .style({ fontSize: "11.5px", color: WB_COLORS.inkMuted })
            .children("Click gutter '+' to comment · Hover/click highlighted types for LSP")
        ),

        h.div.style({ display: "flex", alignItems: "center", gap: "6px", flexWrap: "wrap" }).children(
          (
            [
              { id: "unified" as const, label: "Unified" },
              { id: "split" as const, label: "Split" }
            ]
          ).map((mode) =>
            h.button
              .key(mode.id)
              .attrs({
                type: "button",
                "aria-pressed": `${model.diffLayout === mode.id}`,
                "data-testid": `diff-layout-${mode.id}`
              })
              .style(
                wbButtonStyle({
                  variant: model.diffLayout === mode.id ? "primary" : "subtle",
                  compact: true
                })
              )
              .on(
                "click",
                CodeReviewAndScrubRailMessage.SetDiffLayout({ layout: mode.id })
              )
              .children(mode.label)
          )
        )
      ),

      // LSP Hover / Type Signature & Go-to-Definition Popover Card
      lspDoc
        ? h.section
            .attrs({
              role: "region",
              "aria-label": `LSP Type Signature for ${lspDoc.id}`,
              "data-testid": "lsp-hover-popover"
            })
            .style({
              margin: "12px 14px 4px",
              padding: "12px 14px",
              borderRadius: "10px",
              backgroundColor: WB_COLORS.surface1,
              border: `1px solid ${WB_COLORS.infoBorder}`,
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
                    wbBadge(h, { label: "tsserver · LSP Hover", tone: "info", icon: "code" }),
                    h.code
                      .style({
                        fontFamily: WB_FONTS.mono,
                        fontSize: "12.5px",
                        fontWeight: "600",
                        color: WB_COLORS.inkPrimary
                      })
                      .children(lspDoc.id)
                  ),
                  h.div.style({ display: "flex", alignItems: "center", gap: "6px" }).children(
                    h.button
                      .attrs({
                        type: "button",
                        "data-testid": "lsp-goto-definition-btn"
                      })
                      .style(wbButtonStyle({ variant: "subtle", compact: true, mono: true }))
                      .on("click", () =>
                        CodeReviewAndScrubRailMessage.ClickedGoToDefinition({
                          path: lspDoc.definitionPath
                        })
                      )
                      .children(
                        Icon(h, { name: "arrow-up-right", size: 14 }),
                        `Go to Definition · ${lspDoc.definitionPath}`
                      ),
                    wbBadge(h, {
                      label: `${lspDoc.referencesCount} refs`,
                      mono: true
                    }),
                    h.button
                      .attrs({ type: "button", "aria-label": "Dismiss LSP popover" })
                      .style(wbButtonStyle({ variant: "ghost", compact: true }))
                      .on("click", () =>
                        CodeReviewAndScrubRailMessage.SelectedLspSymbol({ symbol: null })
                      )
                      .children(Icon(h, { name: "x", size: 14 }))
                  )
                ),
              h.pre
                .style({
                  margin: "0",
                  padding: "9px 11px",
                  borderRadius: "7px",
                  backgroundColor: WB_COLORS.void,
                  border: `1px solid ${WB_COLORS.hairline}`,
                  fontFamily: WB_FONTS.mono,
                  fontSize: "11.5px",
                  color: WB_COLORS.synType,
                  overflowX: "auto"
                })
                .children(lspDoc.signature),
              h.div
                .style({
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "space-between",
                  fontSize: "12px",
                  color: WB_COLORS.inkBody
                })
                .children(
                  h.span.children(lspDoc.jsdoc),
                  model.jumpedDefinitionNotice
                    ? wbBadge(h, { label: model.jumpedDefinitionNotice, tone: "ok", mono: true })
                    : null
                )
            )
        : null,

      // Diff Hunks + Expandable 24 Unchanged Lines Fold (L18–L41)
      h.div
        .style({
          flex: "1",
          display: "flex",
          flexDirection: "column",
          backgroundColor: WB_COLORS.void,
          margin: "8px 0"
        })
        .children(
          TOP_DIFF_ROWS.map(renderSingleDiffRow),

          // Interactive Unchanged Context Line Fold Bar (`↕ Expand 24 unchanged lines (L18–L41)`)
          h.button
            .attrs({
              type: "button",
              "aria-expanded": `${model.unchangedFoldExpanded}`,
              "data-testid": "expand-unchanged-fold-btn"
            })
            .style({
              width: "100%",
              padding: "7px 14px",
              backgroundColor: WB_COLORS.surface1,
              borderTop: `1px solid ${WB_COLORS.hairline}`,
              borderBottom: `1px solid ${WB_COLORS.hairline}`,
              borderLeft: "none",
              borderRight: "none",
              color: WB_COLORS.info,
              fontFamily: WB_FONTS.mono,
              fontSize: "11.5px",
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              cursor: "pointer"
            })
            .on("click", CodeReviewAndScrubRailMessage.ToggledUnchangedFold())
            .children(
              h.span
                .style({ display: "inline-flex", alignItems: "center", gap: "8px" })
                .children(
                  Icon(h, { name: "chevrons-up-down", size: 14 }),
                  model.unchangedFoldExpanded
                    ? "↕ Collapse 24 unchanged lines (L18–L41)"
                    : "↕ Expand 24 unchanged lines (L18–L41)"
                ),
              h.span
                .style({ color: WB_COLORS.inkMuted })
                .children("@@ -42,6 +42,8 @@ makeLiveRunner")
            ),

          model.unchangedFoldExpanded
            ? h.div
                .attrs({ "data-testid": "unfolded-context-lines" })
                .style({
                  backgroundColor: "rgba(255, 255, 255, 0.015)"
                })
                .children(FOLDED_24_UNCHANGED_ROWS.map(renderSingleDiffRow))
            : null,

          BOTTOM_DIFF_ROWS.map(renderSingleDiffRow)
        ),

      // Docked Review Comment Batch Bar (`DiffReviewCommentChip` list + `"Send N review comments to agent"`)
      h.footer
        .attrs({ "data-testid": "docked-review-comments-bar" })
        .style({
          padding: "10px 14px",
          backgroundColor: WB_COLORS.surface0,
          borderTop: `1px solid ${WB_COLORS.hairlineStrong}`,
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          gap: "12px",
          flexWrap: "wrap"
        })
        .children(
          h.div.style({ display: "flex", alignItems: "center", gap: "6px", flexWrap: "wrap" }).children(
            h.span
              .style({ fontSize: "12px", fontWeight: "600", color: WB_COLORS.inkPrimary })
              .children("Staged Review Chips:"),
            commentCount === 0
              ? h.span
                  .style({ fontSize: "12px", color: WB_COLORS.inkMuted })
                  .children("Click '+' on any diff line to add a DiffReviewCommentChip")
              : model.comments.map((chip) =>
                  h.span
                    .key(chip.id)
                    .style({
                      display: "inline-flex",
                      alignItems: "center",
                      gap: "5px",
                      padding: "3px 8px",
                      borderRadius: "6px",
                      backgroundColor: WB_COLORS.surface1,
                      border: `1px solid ${WB_COLORS.warnBorder}`,
                      color: WB_COLORS.warn,
                      fontFamily: WB_FONTS.mono,
                      fontSize: "11px"
                    })
                    .children(
                      Icon(h, { name: "message-square", size: 14 }),
                      chip.lineLabel
                    )
                ),
            model.lastSentSummary
              ? wbBadge(h, { label: model.lastSentSummary, tone: "ok" })
              : null
          ),

          h.button
            .attrs({
              type: "button",
              "data-testid": "send-review-comments-to-agent-btn"
            })
            .style(wbButtonStyle({ variant: "primary" }))
            .on("click", CodeReviewAndScrubRailMessage.SentReviewCommentsToAgent())
            .children(
              Icon(h, { name: "send", size: 14 }),
              `Send ${commentCount} review ${commentCount === 1 ? "comment" : "comments"} to agent`
            )
        )
    )
}

const renderTurnScrubRailViewport = (
  h: Html.H<typeof CodeReviewAndScrubRailMessage.Type>,
  model: typeof CodeReviewAndScrubRailModel.Type
) => {
  const previewTurnNum = model.hoveredTurn ?? model.activeTurn
  const previewEntry =
    EIGHTEEN_SCRUB_TURNS.find((t) => t.turn === previewTurnNum) ?? EIGHTEEN_SCRUB_TURNS[0]!

  // Show a crisp centered window of turns around activeTurn so jumping immediately repositions the thread!
  const windowStart = Math.max(0, Math.min(13, model.activeTurn - 3))
  const visibleTurns = EIGHTEEN_SCRUB_TURNS.slice(windowStart, windowStart + 5)

  const colorForKind = (kind: ScrubTurnEntry["kind"]): string =>
    kind === "edit"
      ? WB_COLORS.ok
      : kind === "bash-fail"
        ? WB_COLORS.alert
        : kind === "approval"
          ? WB_COLORS.warn
          : WB_COLORS.info

  const toneForKind = (kind: ScrubTurnEntry["kind"]) =>
    kind === "edit"
      ? ("ok" as const)
      : kind === "bash-fail"
        ? ("alert" as const)
        : kind === "approval"
          ? ("warn" as const)
          : ("info" as const)

  return h.div
    .attrs({ "data-testid": "turn-scrub-rail-stage" })
    .style({
      ...wbStageStyle,
      minHeight: "580px"
    })
    .children(
      h.header.style(wbTopChromeStyle).children(
        h.div.style({ display: "flex", alignItems: "center", gap: "8px", flexWrap: "wrap" }).children(
          RingGlyph(h, { state: "phase", phases: 3, size: 14 }),
          h.span
            .style({ fontSize: "13.5px", fontWeight: "600", color: WB_COLORS.inkPrimary })
            .children(`Long Session Thread · Active at Turn ${model.activeTurn} of 18`),
          wbBadge(h, { label: "10 Edits", tone: "ok", mono: true }),
          wbBadge(h, { label: "3 Bash Failures", tone: "alert", mono: true }),
          wbBadge(h, { label: "3 Approvals", tone: "warn", mono: true })
        ),
        h.div.style({ display: "flex", alignItems: "center", gap: "6px" }).children(
          wbKbd(h, "Hover tick = Preview Prompt"),
          wbKbd(h, "Click tick = Jump to Turn")
        )
      ),

      // Thread Viewport + Right-Edge TurnScrubRail Minimap
      h.div
        .style({
          flex: "1",
          display: "flex",
          position: "relative",
          backgroundColor: WB_COLORS.void
        })
        .children(
          // Left: Main Thread Turn Stream (re-centered on jumped turn)
          h.div
            .style({
              flex: "1",
              padding: "16px 20px",
              display: "flex",
              flexDirection: "column",
              gap: "10px"
            })
            .children(
              visibleTurns.map((entry) => {
                const isCurrent = entry.turn === model.activeTurn
                return h.article
                  .key(`turn-card-${entry.turn}`)
                  .attrs({
                    "data-testid": `thread-turn-card-${entry.turn}`,
                    "data-active": isCurrent ? "true" : undefined
                  })
                  .style({
                    padding: "12px 14px",
                    borderRadius: "10px",
                    backgroundColor: isCurrent ? WB_COLORS.surface1 : WB_COLORS.surface0,
                    border: `1px solid ${
                      isCurrent ? colorForKind(entry.kind) : WB_COLORS.hairline
                    }`,
                    display: "flex",
                    flexDirection: "column",
                    gap: "6px",
                    cursor: "pointer"
                  })
                  .on("click", () =>
                    CodeReviewAndScrubRailMessage.JumpedToScrubTurn({ turn: entry.turn })
                  )
                  .children(
                    h.div
                      .style({
                        display: "flex",
                        alignItems: "center",
                        justifyContent: "space-between",
                        gap: "8px"
                      })
                      .children(
                        h.div.style({ display: "flex", alignItems: "center", gap: "8px" }).children(
                          h.span
                            .style({
                              fontFamily: WB_FONTS.mono,
                              fontSize: "11.5px",
                              fontWeight: "600",
                              color: isCurrent ? WB_COLORS.inkPrimary : WB_COLORS.inkMuted
                            })
                            .children(`Turn ${entry.turn}`),
                          wbBadge(h, {
                            label: entry.deltaBadge,
                            tone: toneForKind(entry.kind),
                            mono: true
                          }),
                          isCurrent
                            ? wbBadge(h, { label: "Jumped Target", tone: "info" })
                            : null
                        ),
                        h.span
                          .style({
                            fontFamily: WB_FONTS.mono,
                            fontSize: "11px",
                            color: WB_COLORS.inkFaint
                          })
                          .children(entry.timestamp)
                      ),
                    h.div
                      .style({
                        fontSize: "13px",
                        fontWeight: "500",
                        color: WB_COLORS.inkPrimary
                      })
                      .children(entry.prompt),
                    h.div
                      .style({
                        fontSize: "12px",
                        fontFamily: WB_FONTS.mono,
                        color: WB_COLORS.inkMuted
                      })
                      .children(`↳ ${entry.outcome}`)
                  )
              })
            ),

          // Floating Prompt Preview Bubble anchored beside the Right-Edge TurnScrubRail
          h.aside
            .attrs({
              "aria-label": "TurnScrubRail prompt preview bubble",
              "data-testid": "turn-scrub-preview-bubble"
            })
            .style({
              width: "290px",
              alignSelf: "flex-start",
              margin: "16px 12px 16px 0",
              padding: "12px",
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
                  justifyContent: "space-between"
                })
                .children(
                  h.span
                    .style({
                      fontFamily: WB_FONTS.mono,
                      fontSize: "12px",
                      fontWeight: "600",
                      color: WB_COLORS.inkPrimary
                    })
                    .children(`Scrub Preview · Turn ${previewEntry.turn}/18`),
                  wbBadge(h, {
                    label: previewEntry.deltaBadge,
                    tone: toneForKind(previewEntry.kind),
                    mono: true
                  })
                ),
              h.div
                .style({
                  padding: "8px 10px",
                  borderRadius: "8px",
                  backgroundColor: WB_COLORS.void,
                  border: `1px solid ${WB_COLORS.hairline}`,
                  fontSize: "12px",
                  color: WB_COLORS.inkPrimary
                })
                .children(`"${previewEntry.prompt}"`),
              h.div
                .style({
                  fontSize: "11px",
                  fontFamily: WB_FONTS.mono,
                  color: WB_COLORS.inkMuted
                })
                .children(previewEntry.outcome)
            ),

          // Right-Edge Scrollbar Tick Minimap (`Turn 1` .. `Turn 18`)
          h.nav
            .attrs({
              "aria-label": "Right-edge TurnScrubRail minimap (Turns 1 to 18)",
              "data-testid": "right-edge-turn-scrub-rail"
            })
            .style({
              width: "54px",
              flexShrink: "0",
              backgroundColor: WB_COLORS.surface0,
              borderLeft: `1px solid ${WB_COLORS.hairline}`,
              padding: "10px 6px",
              display: "flex",
              flexDirection: "column",
              justifyContent: "space-between",
              gap: "4px"
            })
            .children(
              EIGHTEEN_SCRUB_TURNS.map((entry) => {
                const isActive = entry.turn === model.activeTurn
                const isHovered = entry.turn === model.hoveredTurn
                const tickColor = colorForKind(entry.kind)
                return h.button
                  .key(`tick-${entry.turn}`)
                  .attrs({
                    type: "button",
                    title: `Turn ${entry.turn}: ${entry.prompt}`,
                    "aria-label": `Jump to Turn ${entry.turn} (${entry.kind})`,
                    "aria-current": isActive ? "step" : undefined,
                    "data-testid": `scrub-tick-${entry.turn}`
                  })
                  .style({
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "space-between",
                    gap: "4px",
                    width: "100%",
                    padding: "3px 5px",
                    borderRadius: "4px",
                    backgroundColor:
                      isActive || isHovered ? WB_COLORS.surface2 : "transparent",
                    border: `1px solid ${
                      isActive ? WB_COLORS.hairlineStrong : "transparent"
                    }`,
                    cursor: "pointer"
                  })
                  .on("pointerenter", () =>
                    CodeReviewAndScrubRailMessage.HoveredScrubTurn({ turn: entry.turn })
                  )
                  .on("pointerleave", () =>
                    CodeReviewAndScrubRailMessage.HoveredScrubTurn({ turn: null })
                  )
                  .on("click", () =>
                    CodeReviewAndScrubRailMessage.JumpedToScrubTurn({ turn: entry.turn })
                  )
                  .children(
                    h.span
                      .style({
                        fontFamily: WB_FONTS.mono,
                        fontSize: "9.5px",
                        color: isActive ? WB_COLORS.inkPrimary : WB_COLORS.inkMuted
                      })
                      .children(String(entry.turn).padStart(2, "0")),
                    h.span.style({
                      width: isActive ? "18px" : entry.kind === "prompt" ? "10px" : "14px",
                      height: isActive ? "4px" : "3px",
                      borderRadius: "999px",
                      backgroundColor: tickColor,
                      transition: "width 120ms ease"
                    })
                  )
              })
            )
        )
    )
}
