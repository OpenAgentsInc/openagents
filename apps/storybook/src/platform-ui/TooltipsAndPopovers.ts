import { Effect, Schema, Stream } from "effect"
import { Command, Subscription, UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { Icon } from "@openagentsinc/ui"

export type TooltipsSectionMode =
  | "all"
  | "copy-tooltips"
  | "glossary-decorators"
  | "popovers"
  | "ui-provider"

export type ProviderLocale = "en-US" | "de-DE" | "ja-JP"
export type ProviderDensity = "compact" | "default" | "spacious"
export type ProviderCursor = "pointer" | "default"

interface CopySnippetSpec {
  readonly id: string
  readonly label: string
  readonly code: string
  readonly kind: string
}

const COPY_SNIPPETS: ReadonlyArray<CopySnippetSpec> = [
  {
    id: "snip-sha",
    label: "Commit Digest",
    code: "sha256:9f86d081884c7d65",
    kind: "ATTESTATION"
  },
  {
    id: "snip-token",
    label: "Session Key",
    code: "oa_sess_7f2b91e04c8a",
    kind: "TOKEN"
  },
  {
    id: "snip-cmd",
    label: "Cherry-Pick",
    code: "git cherry-pick -x 4b825dc",
    kind: "CLI"
  }
]

interface GlossarySpec {
  readonly id: string
  readonly term: string
  readonly layer: string
  readonly summary: string
  readonly specRef: string
}

const GLOSSARY_TERMS: ReadonlyArray<GlossarySpec> = [
  {
    id: "kv-cache",
    term: "KV-cache prefix",
    layer: "Inference Engine",
    summary:
      "Immutable system + tool-schema attention blocks pinned across multi-turn agent loops so prefill latency stays sub-40ms.",
    specRef: "runtime/kv_prefix.rs"
  },
  {
    id: "atif",
    term: "ATIF-v2.0",
    layer: "Trajectory Format",
    summary:
      "Agent Trajectory Interchange Format v2.0 — content-addressed JSONL stream recording prompts, tool calls, diffs, and token metrics.",
    specRef: "specs/atif-v2.json"
  },
  {
    id: "seatbelt",
    term: "Seatbelt",
    layer: "Kernel Sandbox",
    summary:
      "macOS Mandatory Access Control policy confining subprocess writes strictly to the active git worktree and /tmp scratch.",
    specRef: "crates/sandbox/seatbelt.sb"
  },
  {
    id: "noise-ik",
    term: "Noise IK",
    layer: "Transport Crypto",
    summary:
      "1-RTT mutually authenticated Curve25519 + ChaChaPoly handshake securing daemon-to-desktop control frames.",
    specRef: "crates/net/noise_ik.rs"
  }
]

const ROUTER_LINKS = [
  { href: "/threads/tr_09f2a4", label: "Thread #tr_09f2a4", external: false },
  { href: "/runs/atif-8821/diff", label: "Diff Inspector", external: false },
  { href: "/settings/seatbelt", label: "Sandbox Policy", external: false },
  { href: "https://openagents.com/docs", label: "External Docs ↗", external: true }
] as const

export const TooltipsAndPopoversProps = Schema.Struct({
  sectionMode: Schema.Literals([
    "all",
    "copy-tooltips",
    "glossary-decorators",
    "popovers",
    "ui-provider"
  ]),
  activeGlossaryTerm: Schema.Literals(["none", "kv-cache", "atif", "seatbelt", "noise-ik"]),
  initialWebhookUrl: Schema.String,
  locale: Schema.Literals(["en-US", "de-DE", "ja-JP"]),
  density: Schema.Literals(["compact", "default", "spacious"]),
  cursorStyle: Schema.Literals(["pointer", "default"])
})
export type TooltipsAndPopoversProps = typeof TooltipsAndPopoversProps.Type

const TooltipsAndPopoversModel = Schema.Struct({
  hoveredSnippetId: Schema.NullOr(Schema.String),
  copiedSnippetId: Schema.NullOr(Schema.String),
  copyCount: Schema.Number,
  openGlossaryId: Schema.NullOr(Schema.String),
  hoverProfileOpen: Schema.Boolean,
  webhookPopoverOpen: Schema.Boolean,
  webhookUrl: Schema.String,
  webhookSecretName: Schema.String,
  webhookError: Schema.NullOr(Schema.String),
  webhookSavedUrl: Schema.NullOr(Schema.String),
  shakeEpoch: Schema.Number,
  locale: Schema.Literals(["en-US", "de-DE", "ja-JP"]),
  density: Schema.Literals(["compact", "default", "spacious"]),
  cursorStyle: Schema.Literals(["pointer", "default"]),
  routerLog: Schema.Array(Schema.String),
  syncedPropsKey: Schema.String
})

const TooltipsAndPopoversMessage = UiSchema.TaggedEnum({
  SyncedProps: { propsKey: Schema.String },
  HoveredSnippet: { id: Schema.NullOr(Schema.String) },
  ClickedSnippet: { id: Schema.String, code: Schema.String },
  ResetCopiedSnippet: { id: Schema.String },
  FocusedGlossary: { id: Schema.NullOr(Schema.String) },
  SetHoverProfileOpen: { open: Schema.Boolean },
  ToggledWebhookPopover: {},
  UpdatedWebhookUrl: { value: Schema.String },
  UpdatedWebhookSecret: { value: Schema.String },
  SubmittedWebhookForm: {},
  SelectedLocale: { locale: Schema.Literals(["en-US", "de-DE", "ja-JP"]) },
  SelectedDensity: { density: Schema.Literals(["compact", "default", "spacious"]) },
  SelectedCursorStyle: { cursorStyle: Schema.Literals(["pointer", "default"]) },
  InterceptedRoute: { href: Schema.String, external: Schema.Boolean }
})

const CopySnippetResetCmd = Command.make(
  "tooltips/CopySnippetReset",
  { args: { id: Schema.String, code: Schema.String }, mode: "switch" },
  ({ id, code }) =>
    Effect.gen(function* () {
      yield* Effect.sync(() => {
        if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
          void navigator.clipboard.writeText(code).catch(() => {})
        }
      })
      yield* Effect.sleep("1500 millis")
      return TooltipsAndPopoversMessage.ResetCopiedSnippet({ id })
    })
)

const isValidHttpsWebhook = (raw: string): boolean => {
  const trimmed = raw.trim()
  if (!trimmed.startsWith("https://")) return false
  try {
    const parsed = new URL(trimmed)
    return parsed.protocol === "https:" && parsed.hostname.includes(".")
  } catch {
    return false
  }
}

const makePropsKey = (p: TooltipsAndPopoversProps): string =>
  `${p.sectionMode}|${p.activeGlossaryTerm}|${p.initialWebhookUrl}|${p.locale}|${p.density}|${p.cursorStyle}`

export const TooltipsAndPopoversShowcase = Html.component({
  name: "TooltipsAndPopoversShowcase",
  props: TooltipsAndPopoversProps,
  model: TooltipsAndPopoversModel,
  message: TooltipsAndPopoversMessage,
  restore: false
}).make({
  init: ($) => ({
    hoveredSnippetId: $.props.sectionMode === "copy-tooltips" ? "snip-sha" : null,
    copiedSnippetId: null,
    copyCount: 0,
    openGlossaryId: $.props.activeGlossaryTerm === "none" ? "kv-cache" : $.props.activeGlossaryTerm,
    hoverProfileOpen: $.props.sectionMode === "popovers",
    webhookPopoverOpen: true,
    webhookUrl: $.props.initialWebhookUrl,
    webhookSecretName: "OA_WEBHOOK_HMAC_SECRET",
    webhookError: null,
    webhookSavedUrl: null,
    shakeEpoch: 0,
    locale: $.props.locale,
    density: $.props.density,
    cursorStyle: $.props.cursorStyle,
    routerLog: [
      "UiProvider mounted · router.onNavigate intercepting internal paths",
      "Click any internal route pill below to inspect intercepted navigation"
    ],
    syncedPropsKey: makePropsKey($.props)
  }),
  subscriptions: ({ model, props }) => {
    const nextKey = makePropsKey(props)
    if (nextKey === model.syncedPropsKey) return []
    return [
      Subscription.make("tooltips-popovers/sync-props", [nextKey], ([k]) =>
        Stream.succeed(TooltipsAndPopoversMessage.SyncedProps({ propsKey: k }))
      )
    ]
  },
  update: {
    SyncedProps: ($, { propsKey }) =>
      $.evolve({
        openGlossaryId:
          $.props.activeGlossaryTerm === "none" ? null : $.props.activeGlossaryTerm,
        webhookUrl: $.props.initialWebhookUrl,
        locale: $.props.locale,
        density: $.props.density,
        cursorStyle: $.props.cursorStyle,
        syncedPropsKey: propsKey
      }),
    HoveredSnippet: ($, { id }) => $.evolve({ hoveredSnippetId: id }),
    ClickedSnippet: ($, { id, code }) =>
      $.evolve({
        copiedSnippetId: id,
        hoveredSnippetId: id,
        copyCount: $.model.copyCount + 1
      }).run(CopySnippetResetCmd.make({ id, code })),
    ResetCopiedSnippet: ($, { id }) =>
      $.model.copiedSnippetId === id ? $.evolve({ copiedSnippetId: null }) : $.model,
    FocusedGlossary: ($, { id }) => $.evolve({ openGlossaryId: id }),
    SetHoverProfileOpen: ($, { open }) => $.evolve({ hoverProfileOpen: open }),
    ToggledWebhookPopover: ($) =>
      $.evolve({
        webhookPopoverOpen: !$.model.webhookPopoverOpen,
        webhookError: null
      }),
    UpdatedWebhookUrl: ($, { value }) =>
      $.evolve({
        webhookUrl: value,
        webhookError: null,
        webhookSavedUrl: null
      }),
    UpdatedWebhookSecret: ($, { value }) => $.evolve({ webhookSecretName: value }),
    SubmittedWebhookForm: ($) => {
      if (!isValidHttpsWebhook($.model.webhookUrl)) {
        return $.evolve({
          webhookError:
            "Endpoint must be a valid https:// origin with a qualified domain (e.g. https://hooks.openagents.com/v1).",
          webhookSavedUrl: null,
          shakeEpoch: $.model.shakeEpoch + 1
        })
      }
      return $.evolve({
        webhookError: null,
        webhookSavedUrl: $.model.webhookUrl.trim()
      })
    },
    SelectedLocale: ($, { locale }) => $.evolve({ locale }),
    SelectedDensity: ($, { density }) => $.evolve({ density }),
    SelectedCursorStyle: ($, { cursorStyle }) => $.evolve({ cursorStyle }),
    InterceptedRoute: ($, { href, external }) => {
      const entry = external
        ? `bypass(external) -> ${href} (target=_blank policy)`
        : `onNavigate("${href}") -> SPA router transition (preventDefault)`
      return $.evolve({
        routerLog: [entry, ...$.model.routerLog].slice(0, 6)
      })
    }
  },
  view: (h, model) => {
    const { sectionMode } = h.props
    const showCopy = sectionMode === "all" || sectionMode === "copy-tooltips"
    const showGlossary = sectionMode === "all" || sectionMode === "glossary-decorators"
    const showPopovers = sectionMode === "all" || sectionMode === "popovers"
    const showProvider = sectionMode === "all" || sectionMode === "ui-provider"

    const activeGlossary =
      GLOSSARY_TERMS.find((g) => g.id === model.openGlossaryId) ?? null

    const formattedTokens = new Intl.NumberFormat(model.locale).format(128450)
    const formattedCost = new Intl.NumberFormat(model.locale, {
      style: "currency",
      currency: model.locale === "ja-JP" ? "JPY" : model.locale === "de-DE" ? "EUR" : "USD"
    }).format(model.locale === "ja-JP" ? 640 : 4.28)
    const densityPad =
      model.density === "compact"
        ? "px-2.5 py-1 text-[11.5px]"
        : model.density === "spacious"
          ? "px-4 py-2.5 text-[13px]"
          : "px-3 py-1.5 text-[12.5px]"
    const cursorCls = model.cursorStyle === "pointer" ? "cursor-pointer" : "cursor-default"

    const renderGlossaryInline = (spec: GlossarySpec) => {
      const isOpen = model.openGlossaryId === spec.id
      return h.span
        .key(spec.id)
        .class("relative inline-block")
        .on("pointerenter", () => TooltipsAndPopoversMessage.FocusedGlossary({ id: spec.id }))
        .children(
          h.button
            .class(
              isOpen
                ? "inline font-mono text-[12.5px] text-emerald-300 border-b border-dashed border-emerald-400 bg-emerald-400/10 px-1 rounded-sm cursor-help"
                : "inline font-mono text-[12.5px] text-[#f4f4f6] border-b border-dashed border-[rgba(255,255,255,0.38)] hover:border-emerald-400 hover:text-emerald-300 px-0.5 cursor-help"
            )
            .attrs({
              type: "button",
              "aria-expanded": isOpen ? "true" : "false",
              "data-glossary-term": spec.id
            })
            .on("focus", () => TooltipsAndPopoversMessage.FocusedGlossary({ id: spec.id }))
            .on("click", () =>
              TooltipsAndPopoversMessage.FocusedGlossary({
                id: isOpen ? null : spec.id
              })
            )
            .children(spec.term)
        )
    }

    return h.div
      .class("w-full max-w-[960px] mx-auto flex flex-col gap-4 text-[13px] text-[#a1a1a6]")
      .attrs({ "data-testid": "tooltips-popovers-provider-showcase" })
      .children(
        // 1. CopyTooltip Snippet Strip
        showCopy
          ? h.div
              .class(
                "rounded-xl border border-[rgba(255,255,255,0.08)] bg-[#09090b] p-4 flex flex-col gap-3"
              )
              .children(
                h.div.class("flex items-center justify-between").children(
                  h.div.class("flex items-center gap-2").children(
                    Icon(h, { name: "copy", size: 15 }),
                    h.span.class("font-semibold text-[#f4f4f6]").children("CopyTooltip"),
                    h.span
                      .class("font-mono text-[11.5px] text-[#71717a]")
                      .children("Hover, focus, or click/Enter any snippet pill")
                  ),
                  h.span
                    .class(
                      "rounded-md border border-[rgba(255,255,255,0.08)] bg-[#000000] px-2 py-0.5 font-mono text-[11px] text-[#8a8a93]"
                    )
                    .children(`copied: ${model.copyCount}×`)
                ),
                h.div.class("grid grid-cols-1 md:grid-cols-3 gap-3 pt-4").children(
                  ...COPY_SNIPPETS.map((snip) => {
                    const isCopied = model.copiedSnippetId === snip.id
                    const isHovered = model.hoveredSnippetId === snip.id || isCopied
                    return h.div
                      .key(snip.id)
                      .class("relative pt-3")
                      .on("pointerenter", () =>
                        TooltipsAndPopoversMessage.HoveredSnippet({ id: snip.id })
                      )
                      .on("pointerleave", () =>
                        TooltipsAndPopoversMessage.HoveredSnippet({ id: null })
                      )
                      .children(
                        // Floating Tooltip Pill
                        isHovered
                          ? h.div
                              .key(isCopied ? "copied-pill" : "copy-pill")
                              .class(
                                `oa-sb-enter pointer-events-none absolute -top-3.5 left-3 z-20 inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 font-mono text-[11px] font-medium ${
                                  isCopied
                                    ? "border-emerald-400/50 bg-[#052e16] text-emerald-300"
                                    : "border-[rgba(255,255,255,0.16)] bg-[#18181b] text-[#f4f4f6]"
                                }`
                              )
                              .attrs({ role: "tooltip" })
                              .children(
                                Icon(h, { name: isCopied ? "check" : "copy", size: 11 }),
                                h.span(isCopied ? "Copied" : "Copy")
                              )
                          : null,
                        h.button
                          .class(
                            `w-full flex items-center justify-between gap-2 rounded-xl border px-3.5 py-2.5 text-left transition-colors cursor-pointer ${
                              isCopied
                                ? "border-emerald-400/45 bg-emerald-400/10"
                                : "border-[rgba(255,255,255,0.08)] bg-[#0e0e11] hover:border-[rgba(255,255,255,0.18)] hover:bg-[#18181b]"
                            }`
                          )
                          .attrs({
                            type: "button",
                            "data-testid": `copy-snippet-${snip.id}`
                          })
                          .on("focus", () =>
                            TooltipsAndPopoversMessage.HoveredSnippet({ id: snip.id })
                          )
                          .on("blur", () =>
                            TooltipsAndPopoversMessage.HoveredSnippet({ id: null })
                          )
                          .on("click", () =>
                            TooltipsAndPopoversMessage.ClickedSnippet({
                              id: snip.id,
                              code: snip.code
                            })
                          )
                          .children(
                            h.div.class("min-w-0").children(
                              h.div
                                .class("font-mono text-[10px] uppercase tracking-wider text-[#71717a]")
                                .children(`${snip.kind} · ${snip.label}`),
                              h.div
                                .class("font-mono text-[12px] text-[#f4f4f6] truncate mt-0.5")
                                .children(snip.code)
                            ),
                            h.span
                              .class(
                                isCopied ? "text-emerald-300 shrink-0" : "text-[#8a8a93] shrink-0"
                              )
                              .children(Icon(h, { name: isCopied ? "check" : "copy", size: 15 }))
                          )
                      )
                  })
                )
              )
          : null,

        // 2. Tooltip.TriggerDecorator Inline Glossary Prose
        showGlossary
          ? h.div
              .class(
                "rounded-xl border border-[rgba(255,255,255,0.08)] bg-[#09090b] p-4 flex flex-col gap-3"
              )
              .children(
                h.div.class("flex items-center justify-between").children(
                  h.div.class("flex items-center gap-2").children(
                    Icon(h, { name: "info", size: 15 }),
                    h.span
                      .class("font-semibold text-[#f4f4f6]")
                      .children("Tooltip.TriggerDecorator · Inline Technical Glossary")
                  ),
                  h.span
                    .class("font-mono text-[11px] text-[#71717a]")
                    .children("Hover or Tab-focus dashed terms")
                ),
                h.p
                  .class(
                    "rounded-xl border border-[rgba(255,255,255,0.06)] bg-[#000000] p-4 text-[13.5px] leading-7 text-[#c4c4cc]"
                  )
                  .children(
                    "Every Psionic worker turn pins its ",
                    renderGlossaryInline(GLOSSARY_TERMS[0]!),
                    " before streaming structured ",
                    renderGlossaryInline(GLOSSARY_TERMS[1]!),
                    " events. Subprocess tool calls execute inside a strict ",
                    renderGlossaryInline(GLOSSARY_TERMS[2]!),
                    " profile while control-plane frames tunnel over ",
                    renderGlossaryInline(GLOSSARY_TERMS[3]!),
                    "."
                  ),
                activeGlossary !== null
                  ? h.div
                      .key(activeGlossary.id)
                      .class(
                        "oa-sb-enter rounded-xl border border-[rgba(255,255,255,0.12)] bg-[#0e0e11] p-3.5 flex flex-col gap-1.5"
                      )
                      .attrs({ role: "tooltip", "data-testid": "glossary-definition-card" })
                      .children(
                        h.div.class("flex items-center justify-between gap-2").children(
                          h.div.class("flex items-center gap-2").children(
                            h.span
                              .class("font-mono text-[12.5px] font-semibold text-emerald-300")
                              .children(activeGlossary.term),
                            h.span
                              .class(
                                "rounded bg-[#18181b] px-2 py-0.5 font-mono text-[10.5px] text-[#a1a1a6] border border-[rgba(255,255,255,0.08)]"
                              )
                              .children(activeGlossary.layer)
                          ),
                          h.span
                            .class("font-mono text-[11px] text-[#71717a]")
                            .children(activeGlossary.specRef)
                        ),
                        h.p.class("text-[12.5px] text-[#c4c4cc] leading-relaxed").children(
                          activeGlossary.summary
                        )
                      )
                  : null
              )
          : null,

        // 3. Popover (showOnHover Preview Card + Invalid .oa-sb-shake Form Popover)
        showPopovers
          ? h.div.class("grid grid-cols-1 md:grid-cols-2 gap-4").children(
              // Left: showOnHover Agent & Branch Preview Card
              h.div
                .class(
                  "rounded-xl border border-[rgba(255,255,255,0.08)] bg-[#09090b] p-4 flex flex-col gap-3"
                )
                .children(
                  h.div.class("flex items-center justify-between").children(
                    h.span
                      .class("font-semibold text-[#f4f4f6]")
                      .children("Popover · showOnHover Preview"),
                    h.span.class("font-mono text-[11px] text-[#71717a]").children("hover / focus")
                  ),
                  h.div
                    .class("flex flex-col gap-3")
                    .on("pointerenter", () =>
                      TooltipsAndPopoversMessage.SetHoverProfileOpen({ open: true })
                    )
                    .on("pointerleave", () =>
                      TooltipsAndPopoversMessage.SetHoverProfileOpen({ open: false })
                    )
                    .children(
                      h.button
                        .class(
                          "inline-flex w-fit items-center gap-2.5 rounded-xl border border-[rgba(255,255,255,0.1)] bg-[#0e0e11] px-3.5 py-2 text-left hover:border-[rgba(255,255,255,0.2)] cursor-pointer"
                        )
                        .attrs({
                          type: "button",
                          "aria-expanded": model.hoverProfileOpen ? "true" : "false"
                        })
                        .on("focus", () =>
                          TooltipsAndPopoversMessage.SetHoverProfileOpen({ open: true })
                        )
                        .on("click", () =>
                          TooltipsAndPopoversMessage.SetHoverProfileOpen({
                            open: !model.hoverProfileOpen
                          })
                        )
                        .children(
                          h.span.class("h-2.5 w-2.5 rounded-full bg-emerald-400"),
                          h.span.class("font-medium text-[#f4f4f6]").children("@vera-verifier"),
                          h.span
                            .class("font-mono text-[11px] text-[#8a8a93]")
                            .children("feat/platform-ui-v2")
                        ),
                      model.hoverProfileOpen
                        ? h.div
                            .class(
                              "oa-sb-enter rounded-xl border border-[rgba(255,255,255,0.12)] bg-[#0e0e11] p-3.5 flex flex-col gap-2.5"
                            )
                            .attrs({ "data-testid": "hover-preview-popover" })
                            .children(
                              h.div.class("flex items-center justify-between").children(
                                h.div.class("flex items-center gap-2.5").children(
                                  h.span
                                    .class(
                                      "inline-flex h-8 w-8 items-center justify-center rounded-lg border border-emerald-400/30 bg-emerald-400/10 text-emerald-300"
                                    )
                                    .children(Icon(h, { name: "bot", size: 16 })),
                                  h.div.children(
                                    h.div
                                      .class("font-medium text-[#f4f4f6]")
                                      .children("Vera · Autonomous Verifier"),
                                    h.div
                                      .class("font-mono text-[11px] text-[#71717a]")
                                      .children("worktree: /tmp/wt-platform-ui")
                                  )
                                ),
                                h.span
                                  .class(
                                    "rounded-full border border-emerald-400/35 bg-emerald-400/10 px-2 py-0.5 font-mono text-[10.5px] text-emerald-300"
                                  )
                                  .children("14/14 green")
                              ),
                              h.div
                                .class(
                                  "grid grid-cols-2 gap-2 border-t border-[rgba(255,255,255,0.06)] pt-2 font-mono text-[11px]"
                                )
                                .children(
                                  h.div.children(
                                    h.span.class("text-[#71717a]").children("Branch: "),
                                    h.span.class("text-[#e4e4e7]").children("feat/platform-ui")
                                  ),
                                  h.div.children(
                                    h.span.class("text-[#71717a]").children("Head: "),
                                    h.span.class("text-[#e4e4e7]").children("9f86d08")
                                  )
                                )
                            )
                        : h.div
                            .class(
                              "rounded-xl border border-dashed border-[rgba(255,255,255,0.08)] bg-[#000000] p-4 font-mono text-[11.5px] text-[#71717a]"
                            )
                            .children("Hover @vera-verifier pill above to preview agent & branch card.")
                    )
                ),

              // Right: Add Webhook / Secret Form Popover with Invalid .oa-sb-shake
              h.div
                .class(
                  "rounded-xl border border-[rgba(255,255,255,0.08)] bg-[#09090b] p-4 flex flex-col gap-3"
                )
                .children(
                  h.div.class("flex items-center justify-between").children(
                    h.span
                      .class("font-semibold text-[#f4f4f6]")
                      .children("Popover · Invalid Shake Guard"),
                    h.button
                      .class(
                        "rounded-lg border border-[rgba(255,255,255,0.1)] bg-[#18181b] px-2.5 py-1 text-[11.5px] text-[#f4f4f6] cursor-pointer"
                      )
                      .attrs({ type: "button" })
                      .on("click", TooltipsAndPopoversMessage.ToggledWebhookPopover())
                      .children(model.webhookPopoverOpen ? "Close Popover" : "Add Webhook / Secret")
                  ),
                  model.webhookPopoverOpen
                    ? h.form
                        .key(`webhook-popover-${model.shakeEpoch}`)
                        .class(
                          `${model.shakeEpoch > 0 && model.webhookError !== null ? "oa-sb-shake " : ""}rounded-xl border ${
                            model.webhookError !== null
                              ? "border-rose-400/70 bg-[#140a0d]"
                              : "border-[rgba(255,255,255,0.12)] bg-[#0e0e11]"
                          } p-3.5 flex flex-col gap-2.5`
                        )
                        .attrs({ "data-testid": "webhook-form-popover" })
                        .on(
                          "submit",
                          () => TooltipsAndPopoversMessage.SubmittedWebhookForm(),
                          { preventDefault: true }
                        )
                        .children(
                          h.div.class("flex items-center justify-between").children(
                            h.span
                              .class("font-medium text-[#f4f4f6] text-[12.5px]")
                              .children("Add Webhook / Secret"),
                            h.div.class("flex items-center gap-1").children(
                              h.button
                                .class(
                                  "rounded bg-[#18181b] px-1.5 py-0.5 font-mono text-[10px] text-rose-300 border border-[rgba(255,255,255,0.08)] cursor-pointer"
                                )
                                .attrs({ type: "button" })
                                .on("click", () =>
                                  TooltipsAndPopoversMessage.UpdatedWebhookUrl({
                                    value: "http://insecure-local"
                                  })
                                )
                                .children("Fill Invalid"),
                              h.button
                                .class(
                                  "rounded bg-[#18181b] px-1.5 py-0.5 font-mono text-[10px] text-emerald-300 border border-[rgba(255,255,255,0.08)] cursor-pointer"
                                )
                                .attrs({ type: "button" })
                                .on("click", () =>
                                  TooltipsAndPopoversMessage.UpdatedWebhookUrl({
                                    value: "https://hooks.openagents.com/v1/atif"
                                  })
                                )
                                .children("Fill Valid")
                            )
                          ),
                          h.input
                            .class(
                              `w-full rounded-lg border px-3 py-1.5 font-mono text-[12px] text-[#f4f4f6] bg-[#000000] outline-none ${
                                model.webhookError !== null
                                  ? "border-rose-400/80 ring-2 ring-rose-500/25"
                                  : "border-[rgba(255,255,255,0.12)] focus:border-[rgba(255,255,255,0.28)]"
                              }`
                            )
                            .attrs({
                              type: "text",
                              placeholder: "https://hooks.example.com/v1",
                              "aria-label": "Webhook URL",
                              "aria-invalid": model.webhookError !== null ? "true" : "false"
                            })
                            .value(model.webhookUrl)
                            .on("input", ({ value }) =>
                              TooltipsAndPopoversMessage.UpdatedWebhookUrl({ value })
                            ),
                          h.input
                            .class(
                              "w-full rounded-lg border border-[rgba(255,255,255,0.1)] bg-[#000000] px-3 py-1.5 font-mono text-[12px] text-[#c4c4cc] outline-none"
                            )
                            .attrs({
                              type: "text",
                              placeholder: "Secret env name",
                              "aria-label": "Signing secret identifier"
                            })
                            .value(model.webhookSecretName)
                            .on("input", ({ value }) =>
                              TooltipsAndPopoversMessage.UpdatedWebhookSecret({ value })
                            ),
                          model.webhookError !== null
                            ? h.div
                                .class(
                                  "flex items-start gap-1.5 text-[11.5px] text-rose-300 leading-snug"
                                )
                                .children(
                                  Icon(h, { name: "alert-circle", size: 14 }),
                                  h.span(model.webhookError)
                                )
                            : null,
                          model.webhookSavedUrl !== null
                            ? h.div
                                .class(
                                  "flex items-center gap-1.5 font-mono text-[11.5px] text-emerald-300"
                                )
                                .children(
                                  Icon(h, { name: "check-circle", size: 14 }),
                                  h.span(`Saved HTTPS endpoint: ${model.webhookSavedUrl}`)
                                )
                            : null,
                          h.div.class("flex justify-end pt-1").children(
                            h.button
                              .class(
                                "inline-flex items-center gap-1.5 rounded-lg border border-[rgba(255,255,255,0.16)] bg-[#18181b] px-3 py-1.5 text-[12px] font-medium text-[#f4f4f6] hover:bg-[#27272a] cursor-pointer"
                              )
                              .attrs({ type: "submit", "data-testid": "submit-webhook-btn" })
                              .children(Icon(h, { name: "lock", size: 13 }), "Save Webhook")
                          )
                        )
                    : null
                )
            )
          : null,

        // 4. UiProvider Configuration & Router Port Harness
        showProvider
          ? h.div
              .class(
                "rounded-xl border border-[rgba(255,255,255,0.08)] bg-[#09090b] p-4 flex flex-col gap-3"
              )
              .children(
                h.div.class("flex flex-wrap items-center justify-between gap-2").children(
                  h.div.class("flex items-center gap-2").children(
                    Icon(h, { name: "sliders", size: 15 }),
                    h.span
                      .class("font-semibold text-[#f4f4f6]")
                      .children("UiProvider · Router Interception & Token Port")
                  ),
                  h.div.class("flex flex-wrap items-center gap-1.5").children(
                    ...(["en-US", "de-DE", "ja-JP"] as const).map((loc) =>
                      h.button
                        .key(loc)
                        .class(
                          model.locale === loc
                            ? "rounded-md border border-[rgba(255,255,255,0.18)] bg-[#18181b] px-2 py-0.5 font-mono text-[11px] text-[#f4f4f6] cursor-pointer"
                            : "rounded-md border border-[rgba(255,255,255,0.06)] bg-[#000000] px-2 py-0.5 font-mono text-[11px] text-[#8a8a93] cursor-pointer"
                        )
                        .attrs({ type: "button" })
                        .on("click", () =>
                          TooltipsAndPopoversMessage.SelectedLocale({ locale: loc })
                        )
                        .children(loc)
                    ),
                    ...(["compact", "default", "spacious"] as const).map((d) =>
                      h.button
                        .key(d)
                        .class(
                          model.density === d
                            ? "rounded-md border border-[rgba(255,255,255,0.18)] bg-[#18181b] px-2 py-0.5 font-mono text-[11px] text-emerald-300 cursor-pointer"
                            : "rounded-md border border-[rgba(255,255,255,0.06)] bg-[#000000] px-2 py-0.5 font-mono text-[11px] text-[#8a8a93] cursor-pointer"
                        )
                        .attrs({ type: "button" })
                        .on("click", () =>
                          TooltipsAndPopoversMessage.SelectedDensity({ density: d })
                        )
                        .children(d)
                    ),
                    h.button
                      .class(
                        "rounded-md border border-[rgba(255,255,255,0.12)] bg-[#0e0e11] px-2 py-0.5 font-mono text-[11px] text-[#c4c4cc] cursor-pointer"
                      )
                      .attrs({ type: "button" })
                      .on("click", () =>
                        TooltipsAndPopoversMessage.SelectedCursorStyle({
                          cursorStyle: model.cursorStyle === "pointer" ? "default" : "pointer"
                        })
                      )
                      .children(`cursor:${model.cursorStyle}`)
                  )
                ),

                // Provider Consumer Preview
                h.div
                  .class(
                    "grid grid-cols-1 md:grid-cols-2 gap-3 rounded-xl border border-[rgba(255,255,255,0.06)] bg-[#000000] p-3.5"
                  )
                  .children(
                    h.div.class("flex flex-col gap-2.5").children(
                      h.div
                        .class("font-mono text-[11px] uppercase tracking-wider text-[#71717a]")
                        .children("Intercepted <TextLink> / Router Port"),
                      h.div.class("flex flex-wrap gap-2").children(
                        ...ROUTER_LINKS.map((lnk) =>
                          h.a
                            .key(lnk.href)
                            .class(
                              `${densityPad} ${cursorCls} inline-flex items-center gap-1.5 rounded-lg border border-[rgba(255,255,255,0.1)] bg-[#0e0e11] text-[#f4f4f6] hover:border-[rgba(255,255,255,0.22)] hover:bg-[#18181b]`
                            )
                            .attrs({ href: lnk.href })
                            .on(
                              "click",
                              () =>
                                TooltipsAndPopoversMessage.InterceptedRoute({
                                  href: lnk.href,
                                  external: lnk.external
                                }),
                              { preventDefault: true }
                            )
                            .children(
                              Icon(h, {
                                name: lnk.external ? "external-link" : "arrow-right",
                                size: 13
                              }),
                              h.span(lnk.label)
                            )
                        )
                      ),
                      h.div
                        .class(
                          "mt-1 grid grid-cols-2 gap-2 rounded-lg border border-[rgba(255,255,255,0.06)] bg-[#09090b] p-2.5 font-mono text-[11.5px]"
                        )
                        .children(
                          h.div.children(
                            h.div.class("text-[10px] text-[#71717a]").children("Locale Tokens"),
                            h.div.class("text-[#f4f4f6]").children(`${formattedTokens} tok`)
                          ),
                          h.div.children(
                            h.div.class("text-[10px] text-[#71717a]").children("Locale Spend"),
                            h.div.class("text-emerald-300").children(formattedCost)
                          )
                        )
                    ),
                    h.div
                      .class(
                        "rounded-lg border border-[rgba(255,255,255,0.06)] bg-[#09090b] p-3 flex flex-col gap-1.5 font-mono text-[11px]"
                      )
                      .children(
                        h.div
                          .class("text-[10.5px] uppercase tracking-wider text-[#71717a]")
                          .children("UiProvider.onNavigate Log"),
                        ...model.routerLog.map((entry, idx) =>
                          h.div
                            .key(`${idx}-${entry}`)
                            .class(idx === 0 ? "text-emerald-300" : "text-[#8a8a93]")
                            .children(`› ${entry}`)
                        )
                      )
                  )
              )
          : null
      )
  }
})
