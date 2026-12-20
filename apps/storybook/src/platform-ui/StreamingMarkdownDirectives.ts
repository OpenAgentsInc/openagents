import { Effect, Schema, Stream } from "effect"
import { Command, Subscription, UiSchema, type View } from "effect/ui"
import { Html } from "effect/ui/html"
import { Icon } from "@openagentsinc/ui"

export const STREAM_MARKDOWN_SOURCE = [
  "### Incremental Directive Renderer Audit",
  "",
  "The streaming parser commits prose tokens immediately while holding back incomplete directive fences :cite[1]. Diff hunks inside :file[packages/ui/src/DiffView.ts#L42-L88] stay :status[verified] across partial UTF-8 chunk boundaries :cite[2].",
  "",
  ":::callout[warning]",
  "Unclosed inline tokens (`:cite[`, `:file[`) and fenced `:::` blocks are buffered in the holdback ring until their closing delimiter arrives, preventing raw syntax flicker during 120 tok/s decode.",
  ":::",
  "",
  "Tokenizer state transitions in :file[packages/ui/src/streamingMarkdown.ts#L19-L64] remain :status[guarded] with zero DOM remounts on sibling paragraphs :cite[3].",
  "",
  ":::widget[benchmark-bar]",
  "Psionic Holdback AST=0.42ms|184 tok/s",
  "Naive Full Re-parse=6.85ms|41 tok/s",
  "Regex Post-Pass=2.90ms|88 tok/s",
  ":::",
  "",
  "Downstream consumers validate emitted AST nodes against the canonical envelope :status[verified] before persisting replay frames :cite[1] :cite[3]:",
  "",
  ":::artifact[schema-preview]",
  "DirectiveAstEnvelope · ATIF-v2.0",
  ":::"
].join("\n")

interface CitationSourceSpec {
  readonly id: number
  readonly title: string
  readonly origin: string
  readonly excerpt: string
}

const CITATIONS: ReadonlyArray<CitationSourceSpec> = [
  {
    id: 1,
    title: "ATIF-v2.0 Streaming Directive Holdback Spec",
    origin: "docs/architecture/streaming-directives.md",
    excerpt: "Defines zero-flicker lookahead buffering for :cite, :file, :status, and ::: block fences."
  },
  {
    id: 2,
    title: "Myers Structural Hunk Stability Benchmark",
    origin: "packages/ui/src/DiffView.ts",
    excerpt: "Keyed hunk VirtualDOM reconciliation preserves scroll & selection under live token append."
  },
  {
    id: 3,
    title: "Effect UI Incremental Markdown Tokenizer",
    origin: "packages/ui/src/streamingMarkdown.ts",
    excerpt: "Deterministic finite-state scanner with bounded 256-byte trailing holdback slice."
  }
]

const FILE_SNIPPETS: Record<string, { readonly path: string; readonly lines: string; readonly code: string }> = {
  "packages/ui/src/DiffView.ts#L42-L88": {
    path: "packages/ui/src/DiffView.ts",
    lines: "L42–L88",
    code: [
      "42 | export const reconcileStreamingHunks = (prev: Hunk[], next: Hunk[]) => {",
      "43 |   return next.map((hunk) => preserveStableKey(prev, hunk))",
      "44 | }"
    ].join("\n")
  },
  "packages/ui/src/streamingMarkdown.ts#L19-L64": {
    path: "packages/ui/src/streamingMarkdown.ts",
    lines: "L19–L64",
    code: [
      "19 | const splitTrailingHoldback = (chunk: string): [committed: string, held: string] => {",
      "20 |   const match = chunk.match(/(:[a-z]+\\[[^\\]\\n]*)$/i)",
      "21 |   return match ? [chunk.slice(0, match.index), match[0]] : [chunk, '']",
      "22 | }"
    ].join("\n")
  }
}

type InlineToken =
  | { readonly kind: "text"; readonly text: string }
  | { readonly kind: "code"; readonly code: string }
  | { readonly kind: "cite"; readonly num: number }
  | { readonly kind: "file"; readonly ref: string }
  | { readonly kind: "status"; readonly status: string }

type ParsedBlock =
  | { readonly kind: "heading"; readonly text: string }
  | { readonly kind: "paragraph"; readonly tokens: ReadonlyArray<InlineToken> }
  | { readonly kind: "callout"; readonly variant: string; readonly body: string }
  | { readonly kind: "widget"; readonly name: string; readonly body: string }
  | { readonly kind: "artifact"; readonly name: string; readonly body: string }
  | {
      readonly kind: "holdback-block"
      readonly directiveKind: string
      readonly directiveArg: string
      readonly bufferedBytes: number
      readonly rawPreview: string
    }

interface StreamParseResult {
  readonly blocks: ReadonlyArray<ParsedBlock>
  readonly inlineHoldback: string
}

const parseInlineTokens = (
  raw: string,
  isLastLineInIncompleteStream: boolean
): { readonly tokens: ReadonlyArray<InlineToken>; readonly heldBack: string } => {
  let working = raw
  let heldBack = ""

  if (isLastLineInIncompleteStream) {
    // Hold back trailing incomplete `:directive[...` or bare `:direc` at end of stream
    const trailingIncomplete = working.match(/(:[a-z]*\[[^\]\n]*|:[a-z]{1,10})$/i)
    if (trailingIncomplete && trailingIncomplete.index !== undefined) {
      heldBack = trailingIncomplete[0]
      working = working.slice(0, trailingIncomplete.index)
    }
  }

  const tokens: Array<InlineToken> = []
  const pattern = /`([^`]+)`|:cite\[(\d+)\]|:file\[([^\]]+)\]|:status\[([^\]]+)\]/g
  let lastIdx = 0
  let match: RegExpExecArray | null
  while ((match = pattern.exec(working)) !== null) {
    if (match.index > lastIdx) {
      tokens.push({ kind: "text", text: working.slice(lastIdx, match.index) })
    }
    if (match[1] !== undefined) {
      tokens.push({ kind: "code", code: match[1] })
    } else if (match[2] !== undefined) {
      tokens.push({ kind: "cite", num: Number(match[2]) })
    } else if (match[3] !== undefined) {
      tokens.push({ kind: "file", ref: match[3] })
    } else if (match[4] !== undefined) {
      tokens.push({ kind: "status", status: match[4] })
    }
    lastIdx = pattern.lastIndex
  }
  if (lastIdx < working.length) {
    tokens.push({ kind: "text", text: working.slice(lastIdx) })
  }
  return { tokens, heldBack }
}

const parseStreamingMarkdown = (sliced: string, isComplete: boolean): StreamParseResult => {
  const lines = sliced.split("\n")
  const blocks: Array<ParsedBlock> = []
  let inlineHoldback = ""
  let i = 0

  while (i < lines.length) {
    const line = lines[i] ?? ""
    const trimmed = line.trim()

    if (trimmed.length === 0) {
      i += 1
      continue
    }

    // Check incomplete `:::` opener on final line
    if (!isComplete && i === lines.length - 1 && /^:::[a-z-]*(\[[^\]]*)?$/i.test(trimmed)) {
      inlineHoldback = trimmed
      break
    }

    // Block directive opener `:::kind[arg]`
    const fenceMatch = trimmed.match(/^:::(callout|widget|artifact)\[([^\]]+)\]$/)
    if (fenceMatch) {
      const directiveKind = fenceMatch[1]!
      const directiveArg = fenceMatch[2]!
      const bodyLines: Array<string> = []
      let closed = false
      i += 1
      while (i < lines.length) {
        const inner = lines[i] ?? ""
        if (inner.trim() === ":::") {
          closed = true
          i += 1
          break
        }
        bodyLines.push(inner)
        i += 1
      }
      const rawBody = bodyLines.join("\n")
      if (!closed && !isComplete) {
        blocks.push({
          kind: "holdback-block",
          directiveKind,
          directiveArg,
          bufferedBytes: rawBody.length,
          rawPreview: rawBody
        })
      } else if (directiveKind === "callout") {
        blocks.push({ kind: "callout", variant: directiveArg, body: rawBody })
      } else if (directiveKind === "widget") {
        blocks.push({ kind: "widget", name: directiveArg, body: rawBody })
      } else {
        blocks.push({ kind: "artifact", name: directiveArg, body: rawBody })
      }
      continue
    }

    if (trimmed.startsWith("### ")) {
      blocks.push({ kind: "heading", text: trimmed.slice(4) })
      i += 1
      continue
    }

    const isLast = !isComplete && i === lines.length - 1
    const parsed = parseInlineTokens(line, isLast)
    if (parsed.heldBack.length > 0) {
      inlineHoldback = parsed.heldBack
    }
    if (parsed.tokens.length > 0) {
      blocks.push({ kind: "paragraph", tokens: parsed.tokens })
    }
    i += 1
  }

  return { blocks, inlineHoldback }
}

export const StreamingMarkdownDirectivesProps = Schema.Struct({
  initialProgressPct: Schema.Number,
  initialHighlightedCite: Schema.NullOr(Schema.Number),
  selectedFileRef: Schema.NullOr(Schema.String),
  benchmarkMetric: Schema.Literals(["latency", "throughput"])
})
export type StreamingMarkdownDirectivesProps = typeof StreamingMarkdownDirectivesProps.Type

const StreamingMarkdownModel = Schema.Struct({
  charCursor: Schema.Number,
  autoStreaming: Schema.Boolean,
  highlightedCite: Schema.NullOr(Schema.Number),
  selectedFileRef: Schema.NullOr(Schema.String),
  benchmarkMetric: Schema.Literals(["latency", "throughput"]),
  artifactTab: Schema.Literals(["typescript", "json-schema"]),
  syncedPropsKey: Schema.String
})

const StreamingMarkdownMessage = UiSchema.TaggedEnum({
  SyncedProps: { propsKey: Schema.String },
  SteppedStream: { deltaChars: Schema.Number },
  SetProgressPct: { pct: Schema.Number },
  CompletedStream: {},
  ResetStream: {},
  ToggledAutoStream: {},
  AutoTickFired: {},
  HighlightedCitation: { id: Schema.NullOr(Schema.Number) },
  SelectedFileChip: { ref: Schema.NullOr(Schema.String) },
  SelectedBenchmarkMetric: { metric: Schema.Literals(["latency", "throughput"]) },
  SelectedArtifactTab: { tab: Schema.Literals(["typescript", "json-schema"]) }
})

const AutoStreamTickCmd = Command.make(
  "streaming-md/AutoTick",
  { args: {}, mode: "switch" },
  () =>
    Effect.gen(function* () {
      yield* Effect.sleep("110 millis")
      return StreamingMarkdownMessage.AutoTickFired()
    })
)

const pctToCursor = (pct: number): number => {
  const clamped = Math.max(0, Math.min(100, pct))
  return Math.round((clamped / 100) * STREAM_MARKDOWN_SOURCE.length)
}

const makePropsKey = (p: StreamingMarkdownDirectivesProps): string =>
  `${p.initialProgressPct}|${p.initialHighlightedCite ?? "none"}|${p.selectedFileRef ?? "none"}|${p.benchmarkMetric}`

export const StreamingMarkdownDirectivesShowcase = Html.component({
  name: "StreamingMarkdownDirectivesShowcase",
  props: StreamingMarkdownDirectivesProps,
  model: StreamingMarkdownModel,
  message: StreamingMarkdownMessage,
  restore: false
}).make({
  init: ($) => ({
    charCursor: pctToCursor($.props.initialProgressPct),
    autoStreaming: false,
    highlightedCite: $.props.initialHighlightedCite,
    selectedFileRef: $.props.selectedFileRef,
    benchmarkMetric: $.props.benchmarkMetric,
    artifactTab: "typescript",
    syncedPropsKey: makePropsKey($.props)
  }),
  subscriptions: ({ model, props }) => {
    const nextKey = makePropsKey(props)
    if (nextKey === model.syncedPropsKey) return []
    return [
      Subscription.make("streaming-md/sync-props", [nextKey], ([k]) =>
        Stream.succeed(StreamingMarkdownMessage.SyncedProps({ propsKey: k }))
      )
    ]
  },
  update: {
    SyncedProps: ($, { propsKey }) =>
      $.evolve({
        charCursor: pctToCursor($.props.initialProgressPct),
        autoStreaming: false,
        highlightedCite: $.props.initialHighlightedCite,
        selectedFileRef: $.props.selectedFileRef,
        benchmarkMetric: $.props.benchmarkMetric,
        syncedPropsKey: propsKey
      }),
    SteppedStream: ($, { deltaChars }) =>
      $.evolve({
        autoStreaming: false,
        charCursor: Math.min(STREAM_MARKDOWN_SOURCE.length, $.model.charCursor + deltaChars)
      }),
    SetProgressPct: ($, { pct }) =>
      $.evolve({
        autoStreaming: false,
        charCursor: pctToCursor(pct)
      }),
    CompletedStream: ($) =>
      $.evolve({
        autoStreaming: false,
        charCursor: STREAM_MARKDOWN_SOURCE.length
      }),
    ResetStream: ($) =>
      $.evolve({
        autoStreaming: false,
        charCursor: 0
      }),
    ToggledAutoStream: ($) => {
      if ($.model.autoStreaming) {
        return $.evolve({ autoStreaming: false })
      }
      const startAt =
        $.model.charCursor >= STREAM_MARKDOWN_SOURCE.length ? 0 : $.model.charCursor
      return $.evolve({ autoStreaming: true, charCursor: startAt }).run(
        AutoStreamTickCmd.make({})
      )
    },
    AutoTickFired: ($) => {
      if (!$.model.autoStreaming) return $.model
      const next = Math.min(STREAM_MARKDOWN_SOURCE.length, $.model.charCursor + 22)
      if (next >= STREAM_MARKDOWN_SOURCE.length) {
        return $.evolve({ charCursor: next, autoStreaming: false })
      }
      return $.evolve({ charCursor: next }).run(AutoStreamTickCmd.make({}))
    },
    HighlightedCitation: ($, { id }) => $.evolve({ highlightedCite: id }),
    SelectedFileChip: ($, { ref }) =>
      $.evolve({
        selectedFileRef: $.model.selectedFileRef === ref ? null : ref
      }),
    SelectedBenchmarkMetric: ($, { metric }) => $.evolve({ benchmarkMetric: metric }),
    SelectedArtifactTab: ($, { tab }) => $.evolve({ artifactTab: tab })
  },
  view: (h, model) => {
    const totalChars = STREAM_MARKDOWN_SOURCE.length
    const isComplete = model.charCursor >= totalChars
    const pct = Math.round((model.charCursor / totalChars) * 100)
    const sliced = STREAM_MARKDOWN_SOURCE.slice(0, model.charCursor)
    const parsed = parseStreamingMarkdown(sliced, isComplete)

    const activeSnippet =
      model.selectedFileRef !== null ? FILE_SNIPPETS[model.selectedFileRef] ?? null : null

    const renderInlineToken = (
      tok: InlineToken,
      idx: number
    ): View.Content<typeof StreamingMarkdownMessage.Type> => {
      if (tok.kind === "text") {
        return h.span.key(String(idx)).children(tok.text)
      }
      if (tok.kind === "code") {
        return h.code
          .key(String(idx))
          .class(
            "rounded border border-[rgba(255,255,255,0.1)] bg-[#18181b] px-1.5 py-0.5 font-mono text-[12px] text-[#e4e4e7]"
          )
          .children(tok.code)
      }
      if (tok.kind === "cite") {
        const active = model.highlightedCite === tok.num
        return h.button
          .key(String(idx))
          .class(
            active
              ? "mx-0.5 inline-flex items-center justify-center rounded-full border border-emerald-400 bg-emerald-400/20 px-2 py-0.5 font-mono text-[11px] font-semibold text-emerald-200 cursor-pointer align-baseline"
              : "mx-0.5 inline-flex items-center justify-center rounded-full border border-[rgba(255,255,255,0.16)] bg-[#18181b] px-2 py-0.5 font-mono text-[11px] text-[#e4e4e7] hover:border-emerald-400/50 hover:text-emerald-300 cursor-pointer align-baseline"
          )
          .attrs({
            type: "button",
            "data-cite": String(tok.num),
            "aria-label": `Citation ${tok.num}`
          })
          .on("pointerenter", () =>
            StreamingMarkdownMessage.HighlightedCitation({ id: tok.num })
          )
          .on("click", () =>
            StreamingMarkdownMessage.HighlightedCitation({
              id: model.highlightedCite === tok.num ? null : tok.num
            })
          )
          .children(`[${tok.num}]`)
      }
      if (tok.kind === "file") {
        const selected = model.selectedFileRef === tok.ref
        const shortName = tok.ref.split("/").pop() ?? tok.ref
        return h.button
          .key(String(idx))
          .class(
            selected
              ? "mx-0.5 inline-flex items-center gap-1 rounded-md border border-sky-400/55 bg-sky-400/15 px-2 py-0.5 font-mono text-[11.5px] text-sky-200 cursor-pointer align-baseline"
              : "mx-0.5 inline-flex items-center gap-1 rounded-md border border-[rgba(255,255,255,0.12)] bg-[#0e0e11] px-2 py-0.5 font-mono text-[11.5px] text-[#e4e4e7] hover:border-sky-400/40 hover:text-sky-300 cursor-pointer align-baseline"
          )
          .attrs({
            type: "button",
            title: tok.ref,
            "data-file-chip": tok.ref
          })
          .on("click", () => StreamingMarkdownMessage.SelectedFileChip({ ref: tok.ref }))
          .children(Icon(h, { name: "file-code", size: 12 }), h.span(shortName))
      }
      // status badge
      const isVerified = tok.status === "verified"
      return h.span
        .key(String(idx))
        .class(
          isVerified
            ? "mx-0.5 inline-flex items-center gap-1 rounded-full border border-emerald-400/35 bg-emerald-400/10 px-2 py-0.5 font-mono text-[10.5px] uppercase tracking-wider text-emerald-300 align-baseline"
            : "mx-0.5 inline-flex items-center gap-1 rounded-full border border-amber-400/35 bg-amber-400/10 px-2 py-0.5 font-mono text-[10.5px] uppercase tracking-wider text-amber-300 align-baseline"
        )
        .children(
          Icon(h, { name: isVerified ? "check-circle" : "shield", size: 11 }),
          h.span(tok.status)
        )
    }

    return h.div
      .class("w-full max-w-[960px] mx-auto flex flex-col gap-4 text-[13px] text-[#a1a1a6]")
      .attrs({ "data-testid": "streaming-markdown-directives-showcase" })
      .children(
        // Top Streaming Transport & Progress Slider Bar
        h.div
          .class(
            "rounded-xl border border-[rgba(255,255,255,0.08)] bg-[#09090b] p-4 flex flex-col gap-3"
          )
          .children(
            h.div.class("flex flex-wrap items-center justify-between gap-2").children(
              h.div.class("flex items-center gap-2.5").children(
                Icon(h, { name: "sparkles", size: 15 }),
                h.span
                  .class("font-semibold text-[#f4f4f6]")
                  .children("Streaming Markdown Directives"),
                h.span
                  .class(
                    isComplete
                      ? "rounded-full border border-emerald-400/35 bg-emerald-400/10 px-2 py-0.5 font-mono text-[10.5px] text-emerald-300"
                      : "rounded-full border border-sky-400/35 bg-sky-400/10 px-2 py-0.5 font-mono text-[10.5px] text-sky-300"
                  )
                  .children(
                    isComplete
                      ? `COMPLETE · ${totalChars} chars`
                      : `STREAMING · ${model.charCursor}/${totalChars} chars (${pct}%)`
                  )
              ),

              h.div.class("flex flex-wrap items-center gap-1.5").children(
                h.button
                  .class(
                    "inline-flex items-center gap-1.5 rounded-lg border border-[rgba(255,255,255,0.14)] bg-[#18181b] px-2.5 py-1 text-[12px] font-medium text-[#f4f4f6] hover:bg-[#27272a] cursor-pointer"
                  )
                  .attrs({ type: "button", "data-testid": "stream-step-btn" })
                  .on("click", () => StreamingMarkdownMessage.SteppedStream({ deltaChars: 42 }))
                  .children(Icon(h, { name: "arrow-right", size: 13 }), "Stream Step"),
                h.button
                  .class(
                    model.autoStreaming
                      ? "inline-flex items-center gap-1.5 rounded-lg border border-amber-400/45 bg-amber-400/15 px-2.5 py-1 text-[12px] text-amber-200 cursor-pointer"
                      : "inline-flex items-center gap-1.5 rounded-lg border border-[rgba(255,255,255,0.1)] bg-[#0e0e11] px-2.5 py-1 text-[12px] text-[#c4c4cc] hover:text-[#f4f4f6] cursor-pointer"
                  )
                  .attrs({ type: "button" })
                  .on("click", StreamingMarkdownMessage.ToggledAutoStream())
                  .children(
                    Icon(h, { name: model.autoStreaming ? "stop" : "play", size: 12 }),
                    model.autoStreaming ? "Pause" : "Auto-Stream"
                  ),
                h.button
                  .class(
                    "rounded-lg border border-[rgba(255,255,255,0.1)] bg-[#0e0e11] px-2.5 py-1 text-[12px] text-emerald-300 hover:bg-[#18181b] cursor-pointer"
                  )
                  .attrs({ type: "button", "data-testid": "stream-complete-btn" })
                  .on("click", StreamingMarkdownMessage.CompletedStream())
                  .children("Complete"),
                h.button
                  .class(
                    "rounded-lg border border-[rgba(255,255,255,0.08)] bg-[#000000] px-2.5 py-1 text-[12px] text-[#8a8a93] hover:text-[#f4f4f6] cursor-pointer"
                  )
                  .attrs({ type: "button", "data-testid": "stream-reset-btn" })
                  .on("click", StreamingMarkdownMessage.ResetStream())
                  .children("Reset")
              )
            ),

            // Progress Slider
            h.div.class("flex items-center gap-3").children(
              h.span.class("font-mono text-[11px] text-[#71717a] w-14").children(`${pct}%`),
              h.input
                .class("flex-1 accent-emerald-400 cursor-pointer")
                .attrs({
                  type: "range",
                  min: "0",
                  max: "100",
                  step: "1",
                  "aria-label": "Stream progress percentage"
                })
                .value(String(pct))
                .on("input", ({ value }) =>
                  StreamingMarkdownMessage.SetProgressPct({ pct: Number(value) })
                ),
              parsed.inlineHoldback.length > 0
                ? h.span
                    .class(
                      "rounded border border-amber-400/40 bg-amber-400/10 px-2 py-0.5 font-mono text-[11px] text-amber-300"
                    )
                    .children(`holdback: "${parsed.inlineHoldback}"`)
                : h.span
                    .class("font-mono text-[11px] text-[#71717a]")
                    .children("holdback: 0 B")
            )
          ),

        // Rendered Streaming Prose + Embedded Interactive Directive Blocks
        h.div
          .class(
            "rounded-xl border border-[rgba(255,255,255,0.08)] bg-[#000000] p-5 flex flex-col gap-4"
          )
          .attrs({ "data-testid": "streaming-markdown-prose" })
          .children(
            model.charCursor === 0
              ? h.div
                  .class("py-8 text-center font-mono text-[12px] text-[#71717a]")
                  .children("Stream cursor at 0% — click “Stream Step”, “Auto-Stream”, or drag slider.")
              : h.div.class("flex flex-col gap-3.5").children(
                  ...parsed.blocks.map((block, bIdx) => {
                    if (block.kind === "heading") {
                      return h.h3
                        .key(`h-${bIdx}`)
                        .class("text-[16px] font-semibold tracking-tight text-[#f4f4f6]")
                        .children(block.text)
                    }

                    if (block.kind === "paragraph") {
                      const isTrailing = !isComplete && bIdx === parsed.blocks.length - 1
                      return h.p
                        .key(`p-${bIdx}`)
                        .class("text-[13.5px] leading-7 text-[#c4c4cc]")
                        .children(
                          ...block.tokens.map((t, tIdx) => renderInlineToken(t, tIdx)),
                          isTrailing
                            ? h.span
                                .class(
                                  "ml-1 inline-block h-3.5 w-1.5 translate-y-0.5 bg-emerald-400"
                                )
                                .attrs({ "aria-hidden": "true" })
                            : null
                        )
                    }

                    if (block.kind === "callout") {
                      return h.div
                        .key(`callout-${bIdx}`)
                        .class(
                          "oa-sb-enter rounded-xl border border-amber-400/35 bg-amber-400/[0.06] p-3.5 flex items-start gap-3"
                        )
                        .attrs({ "data-directive": "callout" })
                        .children(
                          h.span
                            .class("mt-0.5 text-amber-300 shrink-0")
                            .children(Icon(h, { name: "warning", size: 16 })),
                          h.div.class("flex flex-col gap-1").children(
                            h.span
                              .class(
                                "font-mono text-[11px] font-semibold uppercase tracking-wider text-amber-300"
                              )
                              .children(`:::callout[${block.variant}]`),
                            h.p
                              .class("text-[12.5px] leading-relaxed text-[#e4e4e7]")
                              .children(block.body)
                          )
                        )
                    }

                    if (block.kind === "widget") {
                      const rows = [
                        { label: "Psionic Holdback AST", latencyMs: 0.42, tokPerSec: 184, pct: 94 },
                        { label: "Regex Post-Pass", latencyMs: 2.9, tokPerSec: 88, pct: 48 },
                        { label: "Naive Full Re-parse", latencyMs: 6.85, tokPerSec: 41, pct: 24 }
                      ]
                      return h.div
                        .key(`widget-${bIdx}`)
                        .class(
                          "oa-sb-enter rounded-xl border border-[rgba(255,255,255,0.1)] bg-[#09090b] p-4 flex flex-col gap-3"
                        )
                        .attrs({ "data-directive": "widget" })
                        .children(
                          h.div.class("flex flex-wrap items-center justify-between gap-2").children(
                            h.div.class("flex items-center gap-2").children(
                              Icon(h, { name: "activity", size: 14 }),
                              h.span
                                .class("font-mono text-[11.5px] font-semibold text-[#f4f4f6]")
                                .children(`:::widget[${block.name}]`)
                            ),
                            h.div
                              .class(
                                "inline-flex rounded-lg border border-[rgba(255,255,255,0.08)] bg-[#000000] p-0.5 gap-0.5"
                              )
                              .children(
                                ...(["throughput", "latency"] as const).map((m) =>
                                  h.button
                                    .key(m)
                                    .class(
                                      model.benchmarkMetric === m
                                        ? "rounded-md bg-[#18181b] px-2 py-0.5 font-mono text-[10.5px] text-emerald-300 cursor-pointer"
                                        : "rounded-md px-2 py-0.5 font-mono text-[10.5px] text-[#8a8a93] cursor-pointer"
                                    )
                                    .attrs({ type: "button" })
                                    .on("click", () =>
                                      StreamingMarkdownMessage.SelectedBenchmarkMetric({
                                        metric: m
                                      })
                                    )
                                    .children(m === "throughput" ? "tok/s (higher)" : "frame ms (lower)")
                                )
                              )
                          ),
                          h.div.class("flex flex-col gap-2").children(
                            ...rows.map((r, rIdx) => {
                              const barWidth =
                                model.benchmarkMetric === "throughput"
                                  ? r.pct
                                  : Math.round((r.latencyMs / 7.2) * 100)
                              const readout =
                                model.benchmarkMetric === "throughput"
                                  ? `${r.tokPerSec} tok/s`
                                  : `${r.latencyMs.toFixed(2)} ms`
                              return h.div.key(r.label).class("flex flex-col gap-1").children(
                                h.div
                                  .class("flex items-center justify-between font-mono text-[11.5px]")
                                  .children(
                                    h.span
                                      .class(rIdx === 0 ? "text-[#f4f4f6]" : "text-[#8a8a93]")
                                      .children(r.label),
                                    h.span
                                      .class(rIdx === 0 ? "text-emerald-300" : "text-[#a1a1a6]")
                                      .children(readout)
                                  ),
                                h.div.class("h-2 w-full rounded-full bg-[#18181b] overflow-hidden").children(
                                  h.div
                                    .class(
                                      rIdx === 0
                                        ? "oa-sb-layout-morph h-full rounded-full bg-emerald-400"
                                        : "oa-sb-layout-morph h-full rounded-full bg-[#52525b]"
                                    )
                                    .style({ width: `${barWidth}%` })
                                )
                              )
                            })
                          )
                        )
                    }

                    if (block.kind === "artifact") {
                      const schemaCode =
                        model.artifactTab === "typescript"
                          ? `export interface DirectiveAstEnvelope {\n  readonly kind: "cite" | "file" | "status" | "callout" | "widget" | "artifact"\n  readonly holdbackBytes: number\n  readonly verified: boolean\n}`
                          : `{\n  "$schema": "https://openagents.com/schemas/atif-v2.json",\n  "type": "object",\n  "required": ["kind", "holdbackBytes", "verified"]\n}`
                      return h.div
                        .key(`artifact-${bIdx}`)
                        .class(
                          "oa-sb-enter rounded-xl border border-[rgba(255,255,255,0.1)] bg-[#0e0e11] p-3.5 flex flex-col gap-2.5"
                        )
                        .attrs({ "data-directive": "artifact" })
                        .children(
                          h.div.class("flex items-center justify-between").children(
                            h.div.class("flex items-center gap-2").children(
                              Icon(h, { name: "box", size: 14 }),
                              h.span
                                .class("font-mono text-[11.5px] font-semibold text-[#f4f4f6]")
                                .children(`:::artifact[${block.name}]`),
                              h.span
                                .class("font-mono text-[11px] text-[#71717a]")
                                .children(block.body)
                            ),
                            h.div.class("flex items-center gap-1").children(
                              ...(["typescript", "json-schema"] as const).map((tab) =>
                                h.button
                                  .key(tab)
                                  .class(
                                    model.artifactTab === tab
                                      ? "rounded bg-[#18181b] px-2 py-0.5 font-mono text-[10.5px] text-[#f4f4f6] border border-[rgba(255,255,255,0.12)] cursor-pointer"
                                      : "rounded bg-[#09090b] px-2 py-0.5 font-mono text-[10.5px] text-[#71717a] cursor-pointer"
                                  )
                                  .attrs({ type: "button" })
                                  .on("click", () =>
                                    StreamingMarkdownMessage.SelectedArtifactTab({ tab })
                                  )
                                  .children(tab)
                              )
                            )
                          ),
                          h.pre
                            .class(
                              "overflow-x-auto rounded-lg border border-[rgba(255,255,255,0.06)] bg-[#000000] p-3 font-mono text-[11.5px] leading-5 text-[#c4c4cc]"
                            )
                            .children(schemaCode)
                        )
                    }

                    // Mid-Stream Holdback Block Card!
                    return h.div
                      .key(`holdback-${bIdx}`)
                      .class(
                        "oa-sb-enter rounded-xl border border-dashed border-sky-400/45 bg-[#090d14] p-4 flex flex-col gap-2.5"
                      )
                      .attrs({ "data-testid": "directive-holdback-card" })
                      .children(
                        h.div.class("flex items-center justify-between").children(
                          h.div.class("flex items-center gap-2").children(
                            Icon(h, { name: "loader", size: 14 }),
                            h.span
                              .class("font-mono text-[12px] font-semibold text-sky-300")
                              .children(
                                `:::${block.directiveKind}[${block.directiveArg}] · Holdback Active`
                              )
                          ),
                          h.span
                            .class(
                              "rounded bg-sky-400/15 px-2 py-0.5 font-mono text-[10.5px] text-sky-200"
                            )
                            .children(`${block.bufferedBytes} B buffered · awaiting closing :::`)
                        ),
                        block.rawPreview.length > 0
                          ? h.pre
                              .class(
                                "rounded-lg border border-[rgba(255,255,255,0.06)] bg-[#000000] px-3 py-2 font-mono text-[11px] text-[#8a8a93]"
                              )
                              .children(block.rawPreview)
                          : null
                      )
                  })
                )
          ),

        // Selected :file[...] Code Reference Drawer
        activeSnippet !== null
          ? h.div
              .class(
                "oa-sb-enter rounded-xl border border-sky-400/35 bg-[#09090b] p-3.5 flex flex-col gap-2"
              )
              .attrs({ "data-testid": "file-chip-preview" })
              .children(
                h.div.class("flex items-center justify-between").children(
                  h.div.class("flex items-center gap-2 font-mono text-[12px] text-sky-300").children(
                    Icon(h, { name: "file-code", size: 14 }),
                    h.span(`${activeSnippet.path} · ${activeSnippet.lines}`)
                  ),
                  h.button
                    .class("text-[#8a8a93] hover:text-[#f4f4f6] cursor-pointer")
                    .attrs({ type: "button", "aria-label": "Close file preview" })
                    .on("click", () => StreamingMarkdownMessage.SelectedFileChip({ ref: null }))
                    .children(Icon(h, { name: "x", size: 14 }))
                ),
                h.pre
                  .class(
                    "overflow-x-auto rounded-lg border border-[rgba(255,255,255,0.06)] bg-[#000000] p-3 font-mono text-[11.5px] leading-5 text-[#e4e4e7]"
                  )
                  .children(activeSnippet.code)
              )
          : null,

        // Citations Footer (Interactive Bi-Directional Highlight with :cite[n])
        h.div
          .class(
            "rounded-xl border border-[rgba(255,255,255,0.08)] bg-[#09090b] p-4 flex flex-col gap-2.5"
          )
          .attrs({ "data-testid": "citations-footer" })
          .children(
            h.div.class("flex items-center justify-between").children(
              h.span
                .class("font-mono text-[11px] uppercase tracking-wider text-[#71717a]")
                .children("Sources & Grounded Citations"),
              h.span
                .class("font-mono text-[11px] text-[#71717a]")
                .children("Hover or click :cite[1..3] pills in prose")
            ),
            h.div.class("grid grid-cols-1 md:grid-cols-3 gap-2.5").children(
              ...CITATIONS.map((cite) => {
                const highlighted = model.highlightedCite === cite.id
                return h.button
                  .key(String(cite.id))
                  .class(
                    highlighted
                      ? "text-left rounded-xl border border-emerald-400/60 bg-emerald-400/10 p-3 flex flex-col gap-1.5 ring-1 ring-emerald-400/30 cursor-pointer"
                      : "text-left rounded-xl border border-[rgba(255,255,255,0.06)] bg-[#000000] p-3 flex flex-col gap-1.5 hover:border-[rgba(255,255,255,0.16)] cursor-pointer"
                  )
                  .attrs({
                    type: "button",
                    "data-citation-card": String(cite.id)
                  })
                  .on("pointerenter", () =>
                    StreamingMarkdownMessage.HighlightedCitation({ id: cite.id })
                  )
                  .on("click", () =>
                    StreamingMarkdownMessage.HighlightedCitation({
                      id: highlighted ? null : cite.id
                    })
                  )
                  .children(
                    h.div.class("flex items-center justify-between").children(
                      h.span
                        .class(
                          highlighted
                            ? "rounded-full bg-emerald-400 px-2 py-0.5 font-mono text-[10.5px] font-bold text-[#000000]"
                            : "rounded-full bg-[#18181b] px-2 py-0.5 font-mono text-[10.5px] text-[#c4c4cc]"
                        )
                        .children(`[${cite.id}]`),
                      h.span
                        .class("truncate max-w-[170px] font-mono text-[10px] text-[#71717a]")
                        .children(cite.origin)
                    ),
                    h.div
                      .class("text-[12px] font-medium text-[#f4f4f6] leading-snug")
                      .children(cite.title),
                    h.div
                      .class("text-[11.5px] text-[#8a8a93] leading-relaxed")
                      .children(cite.excerpt)
                  )
              })
            )
          )
      )
  }
})
