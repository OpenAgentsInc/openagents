import { Schema, Stream } from "effect"
import { Subscription, UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import type { EffectStoryTarget } from "@openagentsinc/storybook-effect-ui"
import { Icon } from "@openagentsinc/ui"
import {
  CanvasShell,
  DL,
  PillButton,
  SectionEyebrow,
  SegmentedGroup,
  ToneBadge
} from "./theme.ts"

export type DocBlockKind = "h1" | "h2" | "prose" | "code" | "table" | "callout"

const TableRowSchema = Schema.Struct({
  col1: Schema.String,
  col2: Schema.String,
  col3: Schema.String
})

const DocBlockSchema = Schema.Struct({
  id: Schema.String,
  sectionLabel: Schema.String,
  kind: Schema.Literals(["h1", "h2", "prose", "code", "table", "callout"]),
  text: Schema.String,
  v3Text: Schema.String,
  v4Text: Schema.String,
  tableRows: Schema.Array(TableRowSchema),
  authorTag: Schema.NullOr(Schema.String),
  aiRewriteNote: Schema.NullOr(Schema.String)
})
type DocBlock = typeof DocBlockSchema.Type

const ChatTurnSchema = Schema.Struct({
  id: Schema.String,
  role: Schema.Literals(["user", "agent", "audit"]),
  author: Schema.String,
  timestamp: Schema.String,
  body: Schema.String,
  blockRef: Schema.NullOr(Schema.String)
})
type ChatTurn = typeof ChatTurnSchema.Type

const INITIAL_BLOCKS_V4: ReadonlyArray<DocBlock> = [
  {
    id: "blk-1",
    sectionLabel: "1. Executive Thesis",
    kind: "h1",
    text: "Deterministic Prefix Cache & Sub-15ms Session Resume",
    v3Text: "Prefix Cache & Session Resume Overview",
    v4Text: "Deterministic Prefix Cache & Sub-15ms Session Resume",
    tableRows: [
      { col1: "Target", col2: "v3 Baseline", col3: "v4 Deterministic" },
      { col1: "Warm TTFT", col2: "64 ms", col3: "11.8 ms" }
    ],
    authorTag: "Christopher",
    aiRewriteNote: null
  },
  {
    id: "blk-2",
    sectionLabel: "1.1 Context & Goals",
    kind: "prose",
    text: "Every SpacePage canvas session anchors its system prompt, tool declarations, and repository index inside an immutable 64-token-aligned KV block ring. When collaborators fork a branch or invoke Magic Edit, workers reuse 94.6% of resident KV pages without recomputing attention sinks.",
    v3Text: "Every canvas session caches its system prompt and repository summary in shared GPU memory so follow-up edits respond quickly without re-prefilling the prompt.",
    v4Text: "Every SpacePage canvas session anchors its system prompt, tool declarations, and repository index inside an immutable 64-token-aligned KV block ring. When collaborators fork a branch or invoke Magic Edit, workers reuse 94.6% of resident KV pages without recomputing attention sinks.",
    tableRows: [
      { col1: "Layer", col2: "Alignment", col3: "Hit Ratio" },
      { col1: "System + Tools", col2: "64-tok page", col3: "99.4%" },
      { col1: "Repo Tree Digest", col2: "64-tok page", col3: "94.6%" },
      { col1: "Magic Edit Delta", col2: "Tail append", col3: "Incremental" }
    ],
    authorTag: "Psionic Agent",
    aiRewriteNote: null
  },
  {
    id: "blk-3",
    sectionLabel: "2. Prefix Cache Invariants",
    kind: "h2",
    text: "Radix Block Addressing & Lease Pinning",
    v3Text: "Block Addressing Rules",
    v4Text: "Radix Block Addressing & Lease Pinning",
    tableRows: [
      { col1: "Invariant", col2: "Scope", col3: "Enforcement" },
      { col1: "BLAKE3-256 Prefix Key", col2: "Cluster", col3: "Hard assert" }
    ],
    authorTag: null,
    aiRewriteNote: null
  },
  {
    id: "blk-4",
    sectionLabel: "2.1 Kernel Hash Contract",
    kind: "code",
    text: `export const computePageKey = (parentHash: Hash32, tokenChunk: Uint32Array): Hash32 =>
  blake3Keyed(parentHash, Uint8Array.from(tokenChunk.buffer))
// Pin active collaborator cursors for 180s grace window before LRU demotion`,
    v3Text: `export const computePageKey = (tokens: Uint32Array): string =>
  sha256Hex(tokens)`,
    v4Text: `export const computePageKey = (parentHash: Hash32, tokenChunk: Uint32Array): Hash32 =>
  blake3Keyed(parentHash, Uint8Array.from(tokenChunk.buffer))
// Pin active collaborator cursors for 180s grace window before LRU demotion`,
    tableRows: [
      { col1: "Primitive", col2: "Digest Width", col3: "TTL Grace" },
      { col1: "blake3Keyed", col2: "256-bit", col3: "180s pinned" }
    ],
    authorTag: "Maya",
    aiRewriteNote: null
  },
  {
    id: "blk-5",
    sectionLabel: "3. Lease & Eviction Table",
    kind: "table",
    text: "Tiered HBM -> Host NVMe spill thresholds across interactive SpacePage workers: HBM Tier-0 holds 48 GB at 11.8 ms p50; Host DRAM Tier-1 holds 192 GB at 23.4 ms p50; NVMe Ring Tier-2 holds 2.0 TB at 58.0 ms p50.",
    v3Text: "HBM cache holds active sessions and spills older blocks directly to disk when memory pressure exceeds 85%.",
    v4Text: "Tiered HBM -> Host NVMe spill thresholds across interactive SpacePage workers: HBM Tier-0 holds 48 GB at 11.8 ms p50; Host DRAM Tier-1 holds 192 GB at 23.4 ms p50; NVMe Ring Tier-2 holds 2.0 TB at 58.0 ms p50.",
    tableRows: [
      { col1: "HBM Tier-0 (Hot)", col2: "48 GB / GPU", col3: "11.8 ms p50 · Pinned" },
      { col1: "Host DRAM Tier-1", col2: "192 GB RDMA", col3: "23.4 ms p50 · Zero-copy" },
      { col1: "NVMe Ring Tier-2", col2: "2.0 TB DirectIO", col3: "58.0 ms p50 · Async prefetch" }
    ],
    authorTag: "Psionic Agent",
    aiRewriteNote: null
  },
  {
    id: "blk-6",
    sectionLabel: "4. Rollout Guardrails",
    kind: "callout",
    text: "Guardrail: Never evict a prefix block referenced by an open Magic Edit selection or pending v3 -> v4 diff review. Emit oa.kv.evict_blocked telemetry if HBM watermark crosses 92%.",
    v3Text: "Note: Avoid evicting blocks while users are actively editing the document.",
    v4Text: "Guardrail: Never evict a prefix block referenced by an open Magic Edit selection or pending v3 -> v4 diff review. Emit oa.kv.evict_blocked telemetry if HBM watermark crosses 92%.",
    tableRows: [
      { col1: "Watermark", col2: "Signal", col3: "Action" },
      { col1: ">= 92% HBM", col2: "oa.kv.evict_blocked", col3: "Spill cold DRAM pages" }
    ],
    authorTag: "Christopher",
    aiRewriteNote: null
  }
]

const INITIAL_CHAT: ReadonlyArray<ChatTurn> = [
  {
    id: "turn-1",
    role: "user",
    author: "Christopher",
    timestamp: "09:41",
    body: "Tighten §1.1 and §2.1 in the SpacePage spec so v4 captures the exact 64-token BLAKE3 radix invariant and HBM spill tiers.",
    blockRef: "blk-2"
  },
  {
    id: "turn-2",
    role: "agent",
    author: "Psionic Agent",
    timestamp: "09:42",
    body: "Updated SpacePage to v4: rewrote §1.1 with the 94.6% KV page hit ratio, upgraded computePageKey to keyed BLAKE3-256, and added the 3-tier HBM/DRAM/NVMe table.",
    blockRef: "blk-5"
  }
]

const COLLABORATORS: ReadonlyArray<{
  readonly name: string
  readonly status: string
  readonly color: string
  readonly blockId: string
}> = [
  { name: "Christopher", status: "Editing §1.1", color: DL.ok, blockId: "blk-2" },
  { name: "Psionic Agent", status: "Ready · Magic Edit", color: DL.violet, blockId: "blk-5" },
  { name: "Maya", status: "Reviewing §2.1", color: DL.info, blockId: "blk-4" }
]

export const SpacePageCanvasProps = Schema.Struct({
  layoutMode: Schema.Literals(["split", "standalone"]),
  diffMode: Schema.Boolean,
  selectedBlockId: Schema.String,
  showMagicToolbar: Schema.Boolean
})
export type SpacePageCanvasProps = typeof SpacePageCanvasProps.Type

const SpacePageCanvasModel = Schema.Struct({
  syncedKey: Schema.String,
  layoutMode: Schema.Literals(["split", "standalone"]),
  diffMode: Schema.Boolean,
  versionLabel: Schema.String,
  selectedBlockId: Schema.String,
  showMagicToolbar: Schema.Boolean,
  magicPromptDraft: Schema.String,
  chatDraft: Schema.String,
  outlineOpen: Schema.Boolean,
  blocks: Schema.Array(DocBlockSchema),
  chatTurns: Schema.Array(ChatTurnSchema)
})

const SpacePageCanvasMsg = UiSchema.TaggedEnum({
  SyncFromProps: {
    syncedKey: Schema.String,
    layoutMode: Schema.Literals(["split", "standalone"]),
    diffMode: Schema.Boolean,
    selectedBlockId: Schema.String,
    showMagicToolbar: Schema.Boolean
  },
  SelectBlock: { blockId: Schema.String },
  ToggleLayout: { mode: Schema.Literals(["split", "standalone"]) },
  ToggleOutline: {},
  ToggleDiffMode: {},
  AcceptV4: {},
  RevertV3: {},
  FormatSelectedBlock: { kind: Schema.Literals(["h1", "h2", "prose", "code", "table", "callout"]) },
  ToggleMagicToolbar: {},
  UpdateMagicDraft: { value: Schema.String },
  ApplyMagicPreset: { preset: Schema.Literals(["shorten", "technical", "table", "custom"]) },
  UpdateChatDraft: { value: Schema.String },
  SendChatTurn: {}
})

const shortenText = (src: string): string => {
  const clean = src.replace(/\s+/g, " ").trim()
  if (clean.length <= 115) {
    return `${clean} (Condensed: 64-tok KV ring, 94.6% hit rate.)`
  }
  const firstClause = clean.split(".")[0] ?? clean.slice(0, 110)
  return `${firstClause.trim()}. Reuses 94.6% of pinned KV blocks in <12ms.`
}

const technicalizeText = (src: string): string =>
  `[Invariant Spec] ${src.split(".")[0]?.trim() ?? src}. Keyed BLAKE3-256 radix page descriptors enforce O(1) prefix lookup across 64-token aligned HBM slabs (p99 TTFT <= 14.2ms, zero attention-sink drift).`

export const SpacePageCanvas = Html.component({
  name: "SpacePageCanvas",
  props: SpacePageCanvasProps,
  model: SpacePageCanvasModel,
  message: SpacePageCanvasMsg,
  restore: false
}).make({
  init: ($) => {
    const syncedKey = JSON.stringify($.props)
    return {
      syncedKey,
      layoutMode: $.props.layoutMode,
      diffMode: $.props.diffMode,
      versionLabel: $.props.diffMode ? "v3 → v4 Diff" : "v4 · Live",
      selectedBlockId: $.props.selectedBlockId,
      showMagicToolbar: $.props.showMagicToolbar,
      magicPromptDraft: "",
      chatDraft: "",
      outlineOpen: true,
      blocks: [...INITIAL_BLOCKS_V4],
      chatTurns: [...INITIAL_CHAT]
    }
  },
  subscriptions: ({ model, props }) => {
    const nextKey = JSON.stringify(props)
    return [
      nextKey !== model.syncedKey &&
        Subscription.make("sync-spacepage-props", [nextKey], ([key]) =>
          Stream.make(
            SpacePageCanvasMsg.SyncFromProps({
              syncedKey: key,
              layoutMode: props.layoutMode,
              diffMode: props.diffMode,
              selectedBlockId: props.selectedBlockId,
              showMagicToolbar: props.showMagicToolbar
            })
          )
        )
    ]
  },
  update: {
    SyncFromProps: ($, payload) =>
      $.evolve({
        syncedKey: payload.syncedKey,
        layoutMode: payload.layoutMode,
        diffMode: payload.diffMode,
        versionLabel: payload.diffMode ? "v3 → v4 Diff" : "v4 · Live",
        selectedBlockId: payload.selectedBlockId,
        showMagicToolbar: payload.showMagicToolbar
      }),

    SelectBlock: ($, { blockId }) =>
      $.evolve({
        selectedBlockId: blockId,
        showMagicToolbar: true
      }),

    ToggleLayout: ($, { mode }) => $.evolve({ layoutMode: mode }),

    ToggleOutline: ($) => $.evolve({ outlineOpen: !$.model.outlineOpen }),

    ToggleDiffMode: ($) => {
      const next = !$.model.diffMode
      return $.evolve({
        diffMode: next,
        versionLabel: next ? "v3 → v4 Diff" : "v4 · Live"
      })
    },

    AcceptV4: ($) =>
      $.evolve({
        diffMode: false,
        versionLabel: "v4 · Accepted",
        blocks: $.model.blocks.map((b) => ({
          ...b,
          text: b.v4Text,
          v3Text: b.v4Text
        })),
        chatTurns: [
          ...$.model.chatTurns,
          {
            id: `turn-${$.model.chatTurns.length + 1}`,
            role: "audit" as const,
            author: "Version Control",
            timestamp: "now",
            body: "Accepted v4 tracked changes across 6 blocks and promoted v4 as baseline.",
            blockRef: $.model.selectedBlockId
          }
        ]
      }),

    RevertV3: ($) =>
      $.evolve({
        diffMode: false,
        versionLabel: "v3 · Reverted",
        blocks: $.model.blocks.map((b) => ({
          ...b,
          text: b.v3Text,
          kind: b.id === "blk-5" ? ("prose" as const) : b.kind,
          aiRewriteNote: "Reverted to v3 snapshot"
        })),
        chatTurns: [
          ...$.model.chatTurns,
          {
            id: `turn-${$.model.chatTurns.length + 1}`,
            role: "audit" as const,
            author: "Version Control",
            timestamp: "now",
            body: "Reverted SpacePage canvas back to v3 snapshot.",
            blockRef: $.model.selectedBlockId
          }
        ]
      }),

    FormatSelectedBlock: ($, { kind }) =>
      $.evolve({
        blocks: $.model.blocks.map((b) =>
          b.id === $.model.selectedBlockId
            ? {
                ...b,
                kind,
                aiRewriteNote: `Formatted as ${kind.toUpperCase()}`
              }
            : b
        )
      }),

    ToggleMagicToolbar: ($) =>
      $.evolve({ showMagicToolbar: !$.model.showMagicToolbar }),

    UpdateMagicDraft: ($, { value }) =>
      $.evolve({ magicPromptDraft: value }),

    ApplyMagicPreset: ($, { preset }) => {
      const target = $.model.blocks.find((b) => b.id === $.model.selectedBlockId)
      if (!target) return $.model

      const customInstruction = $.model.magicPromptDraft.trim()
      if (preset === "custom" && customInstruction.length === 0) {
        return $.model
      }

      let nextKind: DocBlockKind = target.kind === "table" && preset !== "table" ? "prose" : target.kind
      let nextText = target.text
      let nextRows = target.tableRows
      let summaryLabel = ""

      if (preset === "shorten") {
        nextText = shortenText(target.text)
        summaryLabel = "Magic Edit · Shortened"
      } else if (preset === "technical") {
        nextText = technicalizeText(target.text)
        summaryLabel = "Magic Edit · Technical precision"
      } else if (preset === "table") {
        nextKind = "table"
        nextRows = [
          { col1: "Subsystem", col2: "Contract / Metric", col3: "Target SLA" },
          { col1: "KV Radix Key", col2: "64-token BLAKE3-256", col3: "99.4% hit rate" },
          { col1: "Magic Edit Delta", col2: "Tail-only prefill", col3: "11.8 ms p50 TTFT" },
          { col1: "Lease Pinning", col2: "Collaborator cursor lock", col3: "180s grace window" }
        ]
        summaryLabel = "Magic Edit · Converted to structured table"
      } else {
        nextText = `${target.text} [Applied "${customInstruction}" -> Verified p99 < 15ms across 8x H100 shard ring.]`
        summaryLabel = `Magic Edit · "${customInstruction}"`
      }

      return $.evolve({
        magicPromptDraft: preset === "custom" ? "" : $.model.magicPromptDraft,
        blocks: $.model.blocks.map((b) =>
          b.id === target.id
            ? {
                ...b,
                kind: nextKind,
                text: nextText,
                v4Text: nextText,
                tableRows: nextRows,
                authorTag: "Psionic Agent",
                aiRewriteNote: summaryLabel
              }
            : b
        ),
        chatTurns: [
          ...$.model.chatTurns,
          {
            id: `turn-${$.model.chatTurns.length + 1}`,
            role: "audit" as const,
            author: "Magic Edit",
            timestamp: "now",
            body: `${summaryLabel} on "${target.sectionLabel}".`,
            blockRef: target.id
          }
        ]
      })
    },

    UpdateChatDraft: ($, { value }) => $.evolve({ chatDraft: value }),

    SendChatTurn: ($) => {
      const prompt = $.model.chatDraft.trim()
      if (prompt.length === 0) return $.model
      const selected = $.model.blocks.find((b) => b.id === $.model.selectedBlockId)
      const sectionName = selected?.sectionLabel ?? "SpacePage"
      return $.evolve({
        chatDraft: "",
        blocks: $.model.blocks.map((b) =>
          b.id === $.model.selectedBlockId
            ? {
                ...b,
                text: `${b.text} [Chat steer: ${prompt}]`,
                v4Text: `${b.text} [Chat steer: ${prompt}]`,
                aiRewriteNote: "Updated from side-by-side chat"
              }
            : b
        ),
        chatTurns: [
          ...$.model.chatTurns,
          {
            id: `turn-${$.model.chatTurns.length + 1}`,
            role: "user" as const,
            author: "Christopher",
            timestamp: "now",
            body: prompt,
            blockRef: $.model.selectedBlockId
          },
          {
            id: `turn-${$.model.chatTurns.length + 2}`,
            role: "agent" as const,
            author: "Psionic Agent",
            timestamp: "now",
            body: `Applied "${prompt}" directly to ${sectionName} and synced collaborator cursors.`,
            blockRef: $.model.selectedBlockId
          }
        ]
      })
    }
  },
  view: (h, model) => {
    const selectedBlock =
      model.blocks.find((b) => b.id === model.selectedBlockId) ?? model.blocks[0]!

    const formatItems: ReadonlyArray<{
      readonly kind: DocBlockKind
      readonly label: string
    }> = [
      { kind: "h1", label: "H1" },
      { kind: "h2", label: "H2" },
      { kind: "prose", label: "Prose" },
      { kind: "code", label: "Code" },
      { kind: "table", label: "Table" },
      { kind: "callout", label: "Callout" }
    ]

    return CanvasShell(
      h,
      { testId: "space-page-canvas", minHeight: "760px" },
      // Top Chrome Header
      h.div
        .style({
          display: "flex",
          flexWrap: "wrap",
          alignItems: "center",
          justifyContent: "space-between",
          gap: "10px",
          padding: "11px 16px",
          background: DL.surface0,
          borderBottom: `1px solid ${DL.hairline}`
        })
        .children(
          h.div
            .style({ display: "flex", alignItems: "center", gap: "10px", flexWrap: "wrap" })
            .children(
              ToneBadge(h, { label: "SpacePage", tone: "violet", icon: "file-text" }),
              h.span
                .style({ color: DL.inkPrimary, fontWeight: "600", fontSize: "13.5px" })
                .children("spec/prefix-cache-architecture.page"),
              ToneBadge(h, {
                label: model.versionLabel,
                tone: model.diffMode ? "warn" : model.versionLabel.includes("Accepted") ? "ok" : "info",
                mono: true
              })
            ),
          // Collaborator Presence Pills + View Controls
          h.div
            .style({ display: "flex", alignItems: "center", gap: "8px", flexWrap: "wrap" })
            .children(
              ...COLLABORATORS.map((collab) =>
                h.button
                  .key(collab.name)
                  .attrs({ type: "button", title: `Jump to ${collab.name} (${collab.status})` })
                  .on("click", SpacePageCanvasMsg.SelectBlock({ blockId: collab.blockId }))
                  .style({
                    display: "inline-flex",
                    alignItems: "center",
                    gap: "6px",
                    padding: "3px 9px",
                    borderRadius: "999px",
                    background: DL.void,
                    border: `1px solid ${DL.hairline}`,
                    color: DL.inkBody,
                    fontSize: "11.5px",
                    cursor: "pointer"
                  })
                  .children(
                    h.span.style({
                      width: "7px",
                      height: "7px",
                      borderRadius: "999px",
                      background: collab.color
                    }),
                    h.span.style({ color: DL.inkPrimary, fontWeight: "500" }).children(collab.name),
                    h.span.style({ color: DL.inkMuted, fontSize: "11px" }).children(collab.status)
                  )
              ),
              SegmentedGroup(h, {
                value: model.layoutMode,
                onSelect: (mode) => SpacePageCanvasMsg.ToggleLayout({ mode }),
                testIdPrefix: "canvas-layout",
                items: [
                  { value: "split", label: "Chat + Canvas", icon: "columns" },
                  { value: "standalone", label: "Full-Width Doc", icon: "maximize-2" }
                ]
              })
            )
        ),

      // Main Workspace Body
      h.div
        .style({
          display: "grid",
          gridTemplateColumns:
            model.layoutMode === "split"
              ? "minmax(290px, 340px) minmax(0, 1fr)"
              : "minmax(0, 1fr)",
          flex: "1",
          minHeight: "0"
        })
        .children(
          // Left Chat Thread (when in split mode)
          model.layoutMode === "split"
            ? h.aside
                .style({
                  display: "flex",
                  flexDirection: "column",
                  background: DL.surface0,
                  borderRight: `1px solid ${DL.hairline}`,
                  minHeight: "680px"
                })
                .children(
                  h.div
                    .style({
                      padding: "12px 14px",
                      borderBottom: `1px solid ${DL.hairlineSubtle}`
                    })
                    .children(
                      SectionEyebrow(
                        h,
                        "Paired Thread · #prefix-cache",
                        ToneBadge(h, { label: `${model.chatTurns.length} events`, mono: true })
                      )
                    ),
                  h.div
                    .style({
                      flex: "1",
                      padding: "12px 14px",
                      display: "flex",
                      flexDirection: "column",
                      gap: "10px",
                      overflowY: "auto"
                    })
                    .children(
                      ...model.chatTurns.map((turn) =>
                        h.div
                          .key(turn.id)
                          .style({
                            padding: "10px 11px",
                            borderRadius: "9px",
                            background:
                              turn.role === "audit"
                                ? "rgba(167, 139, 250, 0.07)"
                                : turn.role === "agent"
                                  ? DL.surface1
                                  : DL.void,
                            border: `1px solid ${
                              turn.role === "audit" ? DL.violetBorder : DL.hairline
                            }`,
                            display: "flex",
                            flexDirection: "column",
                            gap: "5px"
                          })
                          .children(
                            h.div
                              .style({
                                display: "flex",
                                alignItems: "center",
                                justifyContent: "space-between",
                                gap: "6px"
                              })
                              .children(
                                h.span
                                  .style({
                                    fontSize: "11.5px",
                                    fontWeight: "600",
                                    color:
                                      turn.role === "audit"
                                        ? DL.violet
                                        : turn.role === "agent"
                                          ? DL.ok
                                          : DL.inkPrimary
                                  })
                                  .children(turn.author),
                                h.span
                                  .style({
                                    fontFamily: DL.fontMono,
                                    fontSize: "10.5px",
                                    color: DL.inkMuted
                                  })
                                  .children(turn.timestamp)
                              ),
                            h.div
                              .style({ fontSize: "12.5px", color: DL.inkBody, lineHeight: "1.45" })
                              .children(turn.body),
                            turn.blockRef
                              ? h.div.children(
                                  PillButton(h, {
                                    label: `Focus ${turn.blockRef}`,
                                    compact: true,
                                    mono: true,
                                    icon: "arrow-up-right",
                                    onClick: SpacePageCanvasMsg.SelectBlock({
                                      blockId: turn.blockRef
                                    })
                                  })
                                )
                              : null
                          )
                      )
                    ),
                  // Chat Composer
                  h.div
                    .style({
                      padding: "10px 12px",
                      borderTop: `1px solid ${DL.hairline}`,
                      background: DL.void,
                      display: "flex",
                      gap: "6px"
                    })
                    .children(
                      h.input
                        .attrs({
                          type: "text",
                          "aria-label": "Steer SpacePage document",
                          placeholder: `Steer ${selectedBlock.sectionLabel}…`
                        })
                        .value(model.chatDraft)
                        .on("input", ({ value }) =>
                          SpacePageCanvasMsg.UpdateChatDraft({ value })
                        )
                        .on(
                          "keydown",
                          ({ key, composing }) =>
                            key === "Enter" && !composing
                              ? SpacePageCanvasMsg.SendChatTurn()
                              : undefined,
                          { preventDefault: true }
                        )
                        .style({
                          flex: "1",
                          background: DL.surface1,
                          color: DL.inkPrimary,
                          border: `1px solid ${DL.hairline}`,
                          borderRadius: "7px",
                          padding: "6px 10px",
                          fontSize: "12px",
                          fontFamily: DL.fontSans,
                          outline: "none"
                        }),
                      PillButton(h, {
                        label: "Send",
                        primary: true,
                        icon: "send",
                        onClick: SpacePageCanvasMsg.SendChatTurn()
                      })
                    )
                )
            : null,

          // Right SpacePagePane Rich Document Editor
          h.section
            .style({
              display: "flex",
              flexDirection: "column",
              background: DL.void,
              minWidth: "0"
            })
            .children(
              // Formatting & Diff Action Bar
              h.div
                .style({
                  display: "flex",
                  flexWrap: "wrap",
                  alignItems: "center",
                  justifyContent: "space-between",
                  gap: "8px",
                  padding: "9px 16px",
                  background: DL.surface1,
                  borderBottom: `1px solid ${DL.hairline}`
                })
                .children(
                  h.div
                    .style({ display: "flex", alignItems: "center", gap: "5px", flexWrap: "wrap" })
                    .children(
                      PillButton(h, {
                        label: model.outlineOpen ? "Hide Outline" : "Show Outline",
                        compact: true,
                        icon: "panel-left",
                        active: model.outlineOpen,
                        onClick: SpacePageCanvasMsg.ToggleOutline()
                      }),
                      h.span
                        .style({
                          width: "1px",
                          height: "16px",
                          background: DL.hairline,
                          margin: "0 4px"
                        }),
                      ...formatItems.map((fmt) =>
                        PillButton(h, {
                          label: fmt.label,
                          compact: true,
                          mono: true,
                          active: selectedBlock.kind === fmt.kind,
                          testId: `format-btn-${fmt.kind}`,
                          onClick: SpacePageCanvasMsg.FormatSelectedBlock({ kind: fmt.kind })
                        })
                      ),
                      PillButton(h, {
                        label: "Magic Edit",
                        compact: true,
                        tone: "violet",
                        icon: "sparkles",
                        active: model.showMagicToolbar,
                        testId: "toggle-magic-edit",
                        onClick: SpacePageCanvasMsg.ToggleMagicToolbar()
                      })
                    ),
                  h.div
                    .style({ display: "flex", alignItems: "center", gap: "6px", flexWrap: "wrap" })
                    .children(
                      PillButton(h, {
                        label: "Version Diff (v3 → v4)",
                        compact: true,
                        mono: true,
                        icon: "git-diff",
                        tone: model.diffMode ? "warn" : undefined,
                        active: model.diffMode,
                        testId: "toggle-version-diff",
                        onClick: SpacePageCanvasMsg.ToggleDiffMode()
                      }),
                      model.diffMode
                        ? PillButton(h, {
                            label: "Accept v4",
                            compact: true,
                            tone: "ok",
                            icon: "check",
                            testId: "accept-v4-btn",
                            onClick: SpacePageCanvasMsg.AcceptV4()
                          })
                        : null,
                      model.diffMode
                        ? PillButton(h, {
                            label: "Revert to v3",
                            compact: true,
                            tone: "alert",
                            icon: "undo-2",
                            testId: "revert-v3-btn",
                            onClick: SpacePageCanvasMsg.RevertV3()
                          })
                        : null
                    )
                ),

              // Document Outline + Rich Editor Surface
              h.div
                .style({
                  display: "grid",
                  gridTemplateColumns: model.outlineOpen
                    ? "210px minmax(0, 1fr)"
                    : "minmax(0, 1fr)",
                  flex: "1",
                  minHeight: "0"
                })
                .children(
                  // Outline Rail
                  model.outlineOpen
                    ? h.nav
                        .attrs({ "aria-label": "Document outline" })
                        .style({
                          padding: "14px 12px",
                          background: DL.surface0,
                          borderRight: `1px solid ${DL.hairline}`,
                          display: "flex",
                          flexDirection: "column",
                          gap: "6px"
                        })
                        .children(
                          SectionEyebrow(h, "Outline"),
                          ...model.blocks.map((blk) => {
                            const active = blk.id === model.selectedBlockId
                            return h.button
                              .key(blk.id)
                              .attrs({ type: "button" })
                              .on("click", SpacePageCanvasMsg.SelectBlock({ blockId: blk.id }))
                              .style({
                                textAlign: "left",
                                padding: "6px 8px",
                                borderRadius: "6px",
                                border: `1px solid ${active ? DL.hairlineStrong : "transparent"}`,
                                background: active ? DL.surface2 : "transparent",
                                color: active ? DL.inkPrimary : DL.inkMuted,
                                fontSize: "12px",
                                fontWeight: active ? "600" : "400",
                                cursor: "pointer",
                                display: "flex",
                                alignItems: "center",
                                justifyContent: "space-between",
                                gap: "6px"
                              })
                              .children(
                                h.span
                                  .style({
                                    overflow: "hidden",
                                    textOverflow: "ellipsis",
                                    whiteSpace: "nowrap"
                                  })
                                  .children(blk.sectionLabel),
                                h.span
                                  .style({
                                    fontFamily: DL.fontMono,
                                    fontSize: "10px",
                                    color: DL.inkFaint,
                                    textTransform: "uppercase"
                                  })
                                  .children(blk.kind)
                              )
                          })
                        )
                    : null,

                  // Main Document Page Surface
                  h.div
                    .style({
                      padding: "24px 28px",
                      display: "flex",
                      flexDirection: "column",
                      gap: "14px",
                      maxWidth: "900px",
                      width: "100%",
                      margin: "0 auto"
                    })
                    .children(
                      model.diffMode
                        ? h.div
                            .style({
                              padding: "10px 14px",
                              borderRadius: "9px",
                              background: DL.warnBg,
                              border: `1px solid ${DL.warnBorder}`,
                              display: "flex",
                              alignItems: "center",
                              justifyContent: "space-between",
                              gap: "10px",
                              flexWrap: "wrap"
                            })
                            .children(
                              h.div
                                .style({ display: "flex", alignItems: "center", gap: "8px" })
                                .children(
                                  Icon(h, { name: "git-diff", size: 15 }),
                                  h.span
                                    .style({ color: DL.inkPrimary, fontWeight: "600", fontSize: "12.5px" })
                                    .children("Comparing Version v3 → v4"),
                                  h.span
                                    .style({ color: DL.inkBody, fontSize: "12px" })
                                    .children("Red lines show v3 removals; emerald blocks show v4 additions.")
                                ),
                              h.div
                                .style({ display: "flex", gap: "6px" })
                                .children(
                                  PillButton(h, {
                                    label: "Accept v4",
                                    compact: true,
                                    tone: "ok",
                                    onClick: SpacePageCanvasMsg.AcceptV4()
                                  }),
                                  PillButton(h, {
                                    label: "Revert to v3",
                                    compact: true,
                                    tone: "alert",
                                    onClick: SpacePageCanvasMsg.RevertV3()
                                  })
                                )
                            )
                        : null,

                      // Document Blocks + Inline Floating Magic Edit Toolbar
                      ...model.blocks.map((blk) => {
                        const isSelected = blk.id === model.selectedBlockId
                        const hasDiffChange = blk.v3Text !== blk.v4Text
                        return h.div
                          .key(blk.id)
                          .style({ display: "flex", flexDirection: "column", gap: "8px" })
                          .children(
                            // Floating Magic Edit Selection Toolbar above active block
                            isSelected && model.showMagicToolbar && !model.diffMode
                              ? h.div
                                  .class("oa-sb-enter")
                                  .attrs({
                                    role: "toolbar",
                                    "aria-label": "Magic Edit AI Selection Toolbar",
                                    "data-testid": "magic-edit-toolbar"
                                  })
                                  .style({
                                    padding: "9px 11px",
                                    borderRadius: "10px",
                                    background: DL.surface1,
                                    border: `1px solid ${DL.violetBorder}`,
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
                                        h.div
                                          .style({ display: "flex", alignItems: "center", gap: "6px", flexWrap: "wrap" })
                                          .children(
                                            ToneBadge(h, {
                                              label: "Magic Edit",
                                              tone: "violet",
                                              icon: "sparkles"
                                            }),
                                            PillButton(h, {
                                              label: "Shorten",
                                              compact: true,
                                              testId: "magic-shorten",
                                              onClick: SpacePageCanvasMsg.ApplyMagicPreset({
                                                preset: "shorten"
                                              })
                                            }),
                                            PillButton(h, {
                                              label: "Make more technical",
                                              compact: true,
                                              testId: "magic-technical",
                                              onClick: SpacePageCanvasMsg.ApplyMagicPreset({
                                                preset: "technical"
                                              })
                                            }),
                                            PillButton(h, {
                                              label: "Convert to table",
                                              compact: true,
                                              icon: "table",
                                              testId: "magic-convert-table",
                                              onClick: SpacePageCanvasMsg.ApplyMagicPreset({
                                                preset: "table"
                                              })
                                            })
                                          ),
                                        h.span
                                          .style({
                                            fontFamily: DL.fontMono,
                                            fontSize: "11px",
                                            color: DL.inkMuted
                                          })
                                          .children(blk.sectionLabel)
                                      ),
                                    h.div
                                      .style({ display: "flex", alignItems: "center", gap: "6px" })
                                      .children(
                                        h.input
                                          .attrs({
                                            type: "text",
                                            "aria-label": "Custom Magic Edit prompt",
                                            placeholder:
                                              "Ask AI to rewrite selected block (e.g. 'Add p99 SLA targets')…"
                                          })
                                          .value(model.magicPromptDraft)
                                          .on("input", ({ value }) =>
                                            SpacePageCanvasMsg.UpdateMagicDraft({ value })
                                          )
                                          .on(
                                            "keydown",
                                            ({ key, composing }) =>
                                              key === "Enter" && !composing
                                                ? SpacePageCanvasMsg.ApplyMagicPreset({
                                                    preset: "custom"
                                                  })
                                                : undefined,
                                            { preventDefault: true }
                                          )
                                          .style({
                                            flex: "1",
                                            background: DL.void,
                                            color: DL.inkPrimary,
                                            border: `1px solid ${DL.hairline}`,
                                            borderRadius: "6px",
                                            padding: "5px 9px",
                                            fontSize: "12px",
                                            fontFamily: DL.fontSans,
                                            outline: "none"
                                          }),
                                        PillButton(h, {
                                          label: "Rewrite",
                                          compact: true,
                                          primary: true,
                                          testId: "magic-custom-apply",
                                          onClick: SpacePageCanvasMsg.ApplyMagicPreset({
                                            preset: "custom"
                                          })
                                        })
                                      )
                                  )
                              : null,

                            // Selectable Document Block Surface
                            h.div
                              .attrs({
                                role: "button",
                                tabindex: "0",
                                "aria-pressed": `${isSelected}`,
                                "data-testid": `doc-block-${blk.id}`
                              })
                              .on("click", SpacePageCanvasMsg.SelectBlock({ blockId: blk.id }))
                              .style({
                                padding: "12px 14px",
                                borderRadius: "9px",
                                background: isSelected ? DL.surface0 : "transparent",
                                border: `1px solid ${
                                  isSelected ? DL.hairlineStrong : DL.hairlineSubtle
                                }`,
                                cursor: "pointer",
                                display: "flex",
                                flexDirection: "column",
                                gap: "7px"
                              })
                              .children(
                                // Block Meta Row
                                h.div
                                  .style({
                                    display: "flex",
                                    alignItems: "center",
                                    justifyContent: "space-between",
                                    gap: "8px",
                                    flexWrap: "wrap"
                                  })
                                  .children(
                                    h.span
                                      .style({
                                        fontFamily: DL.fontMono,
                                        fontSize: "10.5px",
                                        color: DL.inkMuted
                                      })
                                      .children(`${blk.sectionLabel} · ${blk.kind.toUpperCase()}`),
                                    h.div
                                      .style({ display: "flex", alignItems: "center", gap: "6px" })
                                      .children(
                                        blk.aiRewriteNote
                                          ? ToneBadge(h, {
                                              label: blk.aiRewriteNote,
                                              tone: "violet",
                                              icon: "sparkles"
                                            })
                                          : null,
                                        blk.authorTag
                                          ? ToneBadge(h, {
                                              label: blk.authorTag,
                                              tone: "neutral",
                                              mono: true
                                            })
                                          : null
                                      )
                                  ),

                                // Diff Rendering vs Live Rich Block Rendering
                                model.diffMode && hasDiffChange
                                  ? h.div
                                      .style({
                                        display: "flex",
                                        flexDirection: "column",
                                        gap: "6px",
                                        fontFamily: blk.kind === "code" ? DL.fontMono : DL.fontSans,
                                        fontSize: blk.kind === "code" ? "12px" : "13px"
                                      })
                                      .children(
                                        h.div
                                          .style({
                                            padding: "7px 10px",
                                            borderRadius: "6px",
                                            background: DL.alertBg,
                                            border: `1px solid ${DL.alertBorder}`,
                                            color: DL.alert,
                                            textDecoration: "line-through",
                                            whiteSpace: "pre-wrap"
                                          })
                                          .children(`- ${blk.v3Text}`),
                                        h.div
                                          .style({
                                            padding: "7px 10px",
                                            borderRadius: "6px",
                                            background: DL.okBg,
                                            border: `1px solid ${DL.okBorder}`,
                                            color: DL.ok,
                                            whiteSpace: "pre-wrap"
                                          })
                                          .children(`+ ${blk.v4Text}`)
                                      )
                                  : renderFormattedBlockBody(h, blk)
                              )
                          )
                      })
                    )
                )
            )
        )
    )
  }
})

const renderFormattedBlockBody = <Msg>(h: Html.H<Msg>, blk: DocBlock) => {
  if (blk.kind === "h1") {
    return h.h1
      .style({
        margin: "0",
        fontSize: "21px",
        fontWeight: "700",
        letterSpacing: "-0.02em",
        color: DL.inkPrimary,
        lineHeight: "1.25"
      })
      .children(blk.text)
  }
  if (blk.kind === "h2") {
    return h.h2
      .style({
        margin: "0",
        fontSize: "16px",
        fontWeight: "600",
        letterSpacing: "-0.01em",
        color: DL.inkPrimary,
        lineHeight: "1.35"
      })
      .children(blk.text)
  }
  if (blk.kind === "code") {
    return h.pre
      .style({
        margin: "0",
        padding: "11px 13px",
        borderRadius: "8px",
        background: DL.surface1,
        border: `1px solid ${DL.hairline}`,
        fontFamily: DL.fontMono,
        fontSize: "12px",
        lineHeight: "1.55",
        color: "#d4d4dc",
        overflowX: "auto"
      })
      .children(h.code.children(blk.text))
  }
  if (blk.kind === "callout") {
    return h.div
      .style({
        padding: "10px 12px",
        borderRadius: "8px",
        background: DL.infoBg,
        border: `1px solid ${DL.infoBorder}`,
        color: DL.inkPrimary,
        fontSize: "13px",
        display: "flex",
        alignItems: "flex-start",
        gap: "9px"
      })
      .children(Icon(h, { name: "shield", size: 15 }), h.span.children(blk.text))
  }
  if (blk.kind === "table") {
    const [head, ...rows] = blk.tableRows
    return h.table
      .style({
        width: "100%",
        borderCollapse: "collapse",
        fontFamily: DL.fontMono,
        fontSize: "12px",
        border: `1px solid ${DL.hairline}`
      })
      .children(
        head
          ? h.thead.children(
              h.tr
                .style({ background: DL.surface1, color: DL.inkPrimary })
                .children(
                  h.th.style({ padding: "7px 10px", textAlign: "left", borderBottom: `1px solid ${DL.hairline}` }).children(head.col1),
                  h.th.style({ padding: "7px 10px", textAlign: "left", borderBottom: `1px solid ${DL.hairline}` }).children(head.col2),
                  h.th.style({ padding: "7px 10px", textAlign: "left", borderBottom: `1px solid ${DL.hairline}` }).children(head.col3)
                )
            )
          : null,
        h.tbody.children(
          ...rows.map((r, idx) =>
            h.tr
              .key(`${blk.id}-r-${idx}`)
              .style({ borderBottom: `1px solid ${DL.hairlineSubtle}` })
              .children(
                h.td.style({ padding: "7px 10px", color: DL.inkPrimary }).children(r.col1),
                h.td.style({ padding: "7px 10px", color: DL.inkBody }).children(r.col2),
                h.td.style({ padding: "7px 10px", color: DL.ok }).children(r.col3)
              )
          )
        )
      )
  }
  return h.p
    .style({
      margin: "0",
      fontSize: "13.5px",
      lineHeight: "1.6",
      color: DL.inkBody
    })
    .children(blk.text)
}

export interface SpacePageStoryArgs {
  readonly layoutMode: "split" | "standalone"
  readonly diffMode: boolean
  readonly selectedBlockId: string
  readonly showMagicToolbar: boolean
}

export const makeSpacePageStoryTarget = (
  fixed?: Partial<SpacePageStoryArgs>
): EffectStoryTarget<SpacePageStoryArgs> => ({
  kind: "component",
  component: SpacePageCanvas,
  propsFromArgs: (args) => ({
    layoutMode: fixed?.layoutMode ?? args.layoutMode ?? "split",
    diffMode: fixed?.diffMode ?? args.diffMode ?? false,
    selectedBlockId: fixed?.selectedBlockId ?? args.selectedBlockId ?? "blk-2",
    showMagicToolbar: fixed?.showMagicToolbar ?? args.showMagicToolbar ?? true
  })
})
