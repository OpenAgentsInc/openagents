import { Effect, Schema, Stream } from "effect"
import { Command, Subscription, UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { Icon } from "@openagentsinc/ui"

export type RichFormSection =
  | "all"
  | "date-range"
  | "combobox"
  | "slider"
  | "tag-input"
  | "adorned-input"

export type DatePresetId =
  | "today"
  | "last-7"
  | "last-14"
  | "last-30"
  | "mtd"
  | "qtd"
  | "ytd"

interface DatePresetSpec {
  readonly id: DatePresetId
  readonly label: string
  readonly start: string
  readonly end: string
}

const DATE_PRESETS: ReadonlyArray<DatePresetSpec> = [
  { id: "today", label: "Today", start: "2027-01-18", end: "2027-01-18" },
  { id: "last-7", label: "Last 7 days", start: "2027-01-12", end: "2027-01-18" },
  { id: "last-14", label: "Last 14 days", start: "2027-01-05", end: "2027-01-18" },
  { id: "last-30", label: "Last 30 days", start: "2026-12-20", end: "2027-01-18" },
  { id: "mtd", label: "MTD", start: "2027-01-01", end: "2027-01-18" },
  { id: "qtd", label: "QTD", start: "2027-01-01", end: "2027-01-18" },
  { id: "ytd", label: "YTD", start: "2026-12-01", end: "2027-01-18" }
]

interface CalendarMonthSpec {
  readonly key: string
  readonly title: string
  readonly yearMonth: string
  readonly leadingBlanks: number
  readonly daysInMonth: number
}

// Dec 1, 2026 is Tuesday (Sun=0 -> 2 leading blanks). Jan 1, 2027 is Friday (5 leading blanks).
const CALENDAR_MONTHS: ReadonlyArray<CalendarMonthSpec> = [
  { key: "2026-12", title: "Dec 2026", yearMonth: "2026-12", leadingBlanks: 2, daysInMonth: 31 },
  { key: "2027-01", title: "Jan 2027", yearMonth: "2027-01", leadingBlanks: 5, daysInMonth: 31 }
]

const WEEKDAYS = ["Su", "Mo", "Tu", "We", "Th", "Fr", "Sa"] as const

interface ComboboxOptionSpec {
  readonly id: string
  readonly label: string
  readonly group: "Local Metal" | "Cloud Frontier" | "Fast Verifiers"
  readonly meta: string
}

const COMBOBOX_OPTIONS: ReadonlyArray<ComboboxOptionSpec> = [
  { id: "llama-70b-mlx", label: "Llama-3.3-70B-MLX", group: "Local Metal", meta: "48 GB · M4 Max" },
  { id: "qwen-32b", label: "Qwen-2.5-Coder-32B", group: "Local Metal", meta: "22 GB · 68 tok/s" },
  { id: "deepseek-r1-32b", label: "DeepSeek-R1-Distill-32B", group: "Local Metal", meta: "24 GB · CoT" },
  { id: "claude-sonnet", label: "Claude-4.5-Sonnet", group: "Cloud Frontier", meta: "200K ctx" },
  { id: "gpt-5-codex", label: "GPT-5.2-Codex", group: "Cloud Frontier", meta: "192K ctx" },
  { id: "gemini-3-pro", label: "Gemini-3-Pro", group: "Cloud Frontier", meta: "1M ctx" },
  { id: "haiku-guard", label: "Haiku-4.5-Guard", group: "Fast Verifiers", meta: "18ms TTFT" },
  { id: "gemini-flash", label: "Gemini-3-Flash", group: "Fast Verifiers", meta: "22ms TTFT" },
  { id: "psionic-lint-8b", label: "Psionic-Lint-8B", group: "Fast Verifiers", meta: "Local NPU" }
]

const SLIDER_MIN = 0
const SLIDER_MAX = 1250
const DEFAULT_RANGE_MIN = 120
const DEFAULT_RANGE_MAX = 850
const SLIDER_TICKS = [0, 250, 500, 750, 1000, 1250] as const

const isTagValid = (tag: string): boolean => {
  const emailRe = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/
  const domainRe = /^(\*\.)?[a-z0-9-]+(\.[a-z0-9-]+)+$/i
  const flagRe = /^--[a-z0-9-]+(=[a-z0-9_./:-]+)?$/i
  return emailRe.test(tag) || domainRe.test(tag) || flagRe.test(tag)
}

const splitTagTokens = (raw: string): ReadonlyArray<string> =>
  raw
    .split(/[\s,\n\r;]+/)
    .map((s) => s.trim())
    .filter((s) => s.length > 0)

const countInclusiveDays = (a: string, b: string): number => {
  const start = a <= b ? a : b
  const end = a <= b ? b : a
  const msA = Date.parse(`${start}T00:00:00Z`)
  const msB = Date.parse(`${end}T00:00:00Z`)
  if (Number.isNaN(msA) || Number.isNaN(msB)) return 1
  return Math.max(1, Math.round((msB - msA) / 86_400_000) + 1)
}

export const RichFormControlsProps = Schema.Struct({
  section: Schema.Literals([
    "all",
    "date-range",
    "combobox",
    "slider",
    "tag-input",
    "adorned-input"
  ]),
  initialDatePreset: Schema.Literals([
    "today",
    "last-7",
    "last-14",
    "last-30",
    "mtd",
    "qtd",
    "ytd"
  ]),
  sliderMinMs: Schema.Number,
  sliderMaxMs: Schema.Number
})
export type RichFormControlsProps = typeof RichFormControlsProps.Type

const CustomComboboxOptionSchema = Schema.Struct({
  id: Schema.String,
  label: Schema.String,
  meta: Schema.String
})

const RichFormControlsModel = Schema.Struct({
  activePreset: Schema.NullOr(Schema.String),
  rangeStart: Schema.String,
  rangeEnd: Schema.NullOr(Schema.String),
  hoverDate: Schema.NullOr(Schema.String),
  comboboxOpen: Schema.Boolean,
  comboboxQuery: Schema.String,
  selectedModelIds: Schema.Array(Schema.String),
  customPresets: Schema.Array(CustomComboboxOptionSchema),
  sliderMin: Schema.Number,
  sliderMax: Schema.Number,
  sliderResetFlash: Schema.Boolean,
  tags: Schema.Array(Schema.String),
  tagDraft: Schema.String,
  duplicateFlashTag: Schema.NullOr(Schema.String),
  endpointHost: Schema.String,
  tokenBudgetInput: Schema.String,
  syncedPropsKey: Schema.String
})

const RichFormControlsMessage = UiSchema.TaggedEnum({
  SyncedProps: { propsKey: Schema.String },
  SelectedDatePreset: { presetId: Schema.String, start: Schema.String, end: Schema.String },
  ClickedCalendarDay: { iso: Schema.String },
  HoveredCalendarDay: { iso: Schema.NullOr(Schema.String) },
  ToggledComboboxOpen: {},
  UpdatedComboboxQuery: { value: Schema.String },
  ToggledComboboxItem: { id: Schema.String },
  CreatedCustomPreset: {},
  UpdatedSliderMin: { value: Schema.Number },
  UpdatedSliderMax: { value: Schema.Number },
  ResetSliderToDefault: {},
  ClearedSliderFlash: {},
  UpdatedTagDraft: { value: Schema.String },
  CommittedTagDraft: {},
  RemovedTag: { tag: Schema.String },
  SimulatedMultiPaste: {},
  ClearedDuplicateFlash: {},
  UpdatedEndpointHost: { value: Schema.String },
  UpdatedTokenBudgetInput: { value: Schema.String }
})

const ClearDuplicateFlashCmd = Command.make(
  "rich-forms/ClearDuplicateFlash",
  { args: {}, mode: "switch" },
  () =>
    Effect.gen(function* () {
      yield* Effect.sleep("1100 millis")
      return RichFormControlsMessage.ClearedDuplicateFlash()
    })
)

const ClearSliderFlashCmd = Command.make(
  "rich-forms/ClearSliderFlash",
  { args: {}, mode: "switch" },
  () =>
    Effect.gen(function* () {
      yield* Effect.sleep("900 millis")
      return RichFormControlsMessage.ClearedSliderFlash()
    })
)

const makePropsKey = (p: RichFormControlsProps): string =>
  `${p.section}|${p.initialDatePreset}|${p.sliderMinMs}|${p.sliderMaxMs}`

export const RichFormControlsShowcase = Html.component({
  name: "RichFormControlsShowcase",
  props: RichFormControlsProps,
  model: RichFormControlsModel,
  message: RichFormControlsMessage,
  restore: false
}).make({
  init: ($) => {
    const preset =
      DATE_PRESETS.find((p) => p.id === $.props.initialDatePreset) ?? DATE_PRESETS[3]!
    return {
      activePreset: preset.id,
      rangeStart: preset.start,
      rangeEnd: preset.end,
      hoverDate: null,
      comboboxOpen: true,
      comboboxQuery: "",
      selectedModelIds: ["llama-70b-mlx", "claude-sonnet", "haiku-guard"],
      customPresets: [],
      sliderMin: Math.max(SLIDER_MIN, Math.min($.props.sliderMinMs, $.props.sliderMaxMs - 50)),
      sliderMax: Math.min(SLIDER_MAX, Math.max($.props.sliderMaxMs, $.props.sliderMinMs + 50)),
      sliderResetFlash: false,
      tags: [
        "ops@openagents.com",
        "*.psionic.dev",
        "--sandbox=seatbelt",
        "bad@@malformed"
      ],
      tagDraft: "",
      duplicateFlashTag: null,
      endpointHost: "api.openagents.com/v2/sessions",
      tokenBudgetInput: "148.5",
      syncedPropsKey: makePropsKey($.props)
    }
  },
  subscriptions: ({ model, props }) => {
    const nextKey = makePropsKey(props)
    if (nextKey === model.syncedPropsKey) return []
    return [
      Subscription.make("rich-forms/sync-props", [nextKey], ([k]) =>
        Stream.succeed(RichFormControlsMessage.SyncedProps({ propsKey: k }))
      )
    ]
  },
  update: {
    SyncedProps: ($, { propsKey }) => {
      const preset =
        DATE_PRESETS.find((p) => p.id === $.props.initialDatePreset) ?? DATE_PRESETS[3]!
      return $.evolve({
        activePreset: preset.id,
        rangeStart: preset.start,
        rangeEnd: preset.end,
        sliderMin: $.props.sliderMinMs,
        sliderMax: $.props.sliderMaxMs,
        syncedPropsKey: propsKey
      })
    },
    SelectedDatePreset: ($, { presetId, start, end }) =>
      $.evolve({
        activePreset: presetId,
        rangeStart: start,
        rangeEnd: end,
        hoverDate: null
      }),
    ClickedCalendarDay: ($, { iso }) => {
      if ($.model.rangeEnd !== null) {
        return $.evolve({
          activePreset: null,
          rangeStart: iso,
          rangeEnd: null,
          hoverDate: iso
        })
      }
      const start = $.model.rangeStart <= iso ? $.model.rangeStart : iso
      const end = $.model.rangeStart <= iso ? iso : $.model.rangeStart
      return $.evolve({
        activePreset: null,
        rangeStart: start,
        rangeEnd: end,
        hoverDate: null
      })
    },
    HoveredCalendarDay: ($, { iso }) => $.evolve({ hoverDate: iso }),
    ToggledComboboxOpen: ($) => $.evolve({ comboboxOpen: !$.model.comboboxOpen }),
    UpdatedComboboxQuery: ($, { value }) =>
      $.evolve({ comboboxQuery: value, comboboxOpen: true }),
    ToggledComboboxItem: ($, { id }) => {
      const exists = $.model.selectedModelIds.includes(id)
      return $.evolve({
        selectedModelIds: exists
          ? $.model.selectedModelIds.filter((x) => x !== id)
          : [...$.model.selectedModelIds, id]
      })
    },
    CreatedCustomPreset: ($) => {
      const raw = $.model.comboboxQuery.trim()
      const label = raw.length > 0 ? raw : `Custom-Verifier-${$.model.customPresets.length + 1}`
      const id = `custom-${label.toLowerCase().replace(/[^a-z0-9]+/g, "-")}`
      const alreadyCustom = $.model.customPresets.some((c) => c.id === id)
      return $.evolve({
        comboboxQuery: "",
        customPresets: alreadyCustom
          ? [...$.model.customPresets]
          : [...$.model.customPresets, { id, label, meta: "Custom preset" }],
        selectedModelIds: $.model.selectedModelIds.includes(id)
          ? [...$.model.selectedModelIds]
          : [...$.model.selectedModelIds, id]
      })
    },
    UpdatedSliderMin: ($, { value }) => {
      const clamped = Math.max(SLIDER_MIN, Math.min(value, $.model.sliderMax - 40))
      return $.evolve({ sliderMin: clamped })
    },
    UpdatedSliderMax: ($, { value }) => {
      const clamped = Math.min(SLIDER_MAX, Math.max(value, $.model.sliderMin + 40))
      return $.evolve({ sliderMax: clamped })
    },
    ResetSliderToDefault: ($) =>
      $.evolve({
        sliderMin: DEFAULT_RANGE_MIN,
        sliderMax: DEFAULT_RANGE_MAX,
        sliderResetFlash: true
      }).run(ClearSliderFlashCmd.make({})),
    ClearedSliderFlash: ($) => $.evolve({ sliderResetFlash: false }),
    UpdatedTagDraft: ($, { value }) => {
      // Automatically split if user pasted or typed comma / newline / whitespace with content
      if (/[\n\r,;\s]/.test(value) && value.trim().length > 0) {
        const tokens = splitTagTokens(value)
        if (tokens.length > 1 || /[,;\n\r]$/.test(value)) {
          let nextTags = [...$.model.tags]
          let dup: string | null = null
          for (const tok of tokens) {
            if (nextTags.includes(tok)) {
              dup = tok
            } else {
              nextTags.push(tok)
            }
          }
          const state = $.evolve({
            tags: nextTags,
            tagDraft: "",
            duplicateFlashTag: dup
          })
          return dup !== null ? state.run(ClearDuplicateFlashCmd.make({})) : state
        }
      }
      return $.evolve({ tagDraft: value })
    },
    CommittedTagDraft: ($) => {
      const tokens = splitTagTokens($.model.tagDraft)
      if (tokens.length === 0) return $.evolve({ tagDraft: "" })
      const nextTags = [...$.model.tags]
      let dup: string | null = null
      for (const tok of tokens) {
        if (nextTags.includes(tok)) {
          dup = tok
        } else {
          nextTags.push(tok)
        }
      }
      const state = $.evolve({
        tags: nextTags,
        tagDraft: "",
        duplicateFlashTag: dup
      })
      return dup !== null ? state.run(ClearDuplicateFlashCmd.make({})) : state
    },
    RemovedTag: ($, { tag }) =>
      $.evolve({
        tags: $.model.tags.filter((t) => t !== tag)
      }),
    SimulatedMultiPaste: ($) => {
      const pasted = "sec@openagents.com, api.psionic.io\n--verify-strict ops@openagents.com invalid@@host"
      const tokens = splitTagTokens(pasted)
      const nextTags = [...$.model.tags]
      let dup: string | null = null
      for (const tok of tokens) {
        if (nextTags.includes(tok)) {
          dup = tok
        } else {
          nextTags.push(tok)
        }
      }
      const state = $.evolve({
        tags: nextTags,
        tagDraft: "",
        duplicateFlashTag: dup
      })
      return dup !== null ? state.run(ClearDuplicateFlashCmd.make({})) : state
    },
    ClearedDuplicateFlash: ($) => $.evolve({ duplicateFlashTag: null }),
    UpdatedEndpointHost: ($, { value }) => $.evolve({ endpointHost: value.slice(0, 64) }),
    UpdatedTokenBudgetInput: ($, { value }) => $.evolve({ tokenBudgetInput: value.slice(0, 12) })
  },
  view: (h, model) => {
    const { section } = h.props
    const showDateRange = section === "all" || section === "date-range"
    const showCombobox = section === "all" || section === "combobox"
    const showSlider = section === "all" || section === "slider"
    const showTagInput = section === "all" || section === "tag-input"
    const showAdorned = section === "all" || section === "adorned-input"

    // Effective range + hover range preview for DateRangePicker
    const previewTarget =
      model.rangeEnd === null && model.hoverDate !== null ? model.hoverDate : model.rangeEnd
    const effStart =
      previewTarget !== null && previewTarget < model.rangeStart
        ? previewTarget
        : model.rangeStart
    const effEnd =
      previewTarget !== null
        ? previewTarget < model.rangeStart
          ? model.rangeStart
          : previewTarget
        : model.rangeStart
    const isHoverPreviewing = model.rangeEnd === null && model.hoverDate !== null
    const daySpanCount = countInclusiveDays(effStart, effEnd)

    // Combobox option lookup
    const allOptions: ReadonlyArray<{
      readonly id: string
      readonly label: string
      readonly group: string
      readonly meta: string
    }> = [
      ...COMBOBOX_OPTIONS,
      ...model.customPresets.map((c) => ({
        id: c.id,
        label: c.label,
        group: "Custom Presets",
        meta: c.meta
      }))
    ]
    const q = model.comboboxQuery.trim().toLowerCase()
    const filteredOptions =
      q.length === 0
        ? allOptions
        : allOptions.filter(
            (o) =>
              o.label.toLowerCase().includes(q) ||
              o.group.toLowerCase().includes(q) ||
              o.meta.toLowerCase().includes(q)
          )
    const groups = Array.from(new Set(filteredOptions.map((o) => o.group)))

    // Slider percentages
    const minPct = ((model.sliderMin - SLIDER_MIN) / (SLIDER_MAX - SLIDER_MIN)) * 100
    const maxPct = ((model.sliderMax - SLIDER_MIN) / (SLIDER_MAX - SLIDER_MIN)) * 100

    return h.div
      .class("w-full max-w-[980px] mx-auto flex flex-col gap-4 text-[13px] text-[#a1a1a6]")
      .attrs({ "data-testid": "rich-form-controls-showcase" })
      .children(
        // 1. DateRangePicker Pro (Preset Shortcut Rail + 2-Month Dec 2026 & Jan 2027 Grid)
        showDateRange
          ? h.div
              .class(
                "rounded-xl border border-[rgba(255,255,255,0.08)] bg-[#09090b] p-4 flex flex-col gap-3"
              )
              .children(
                h.div.class("flex flex-wrap items-center justify-between gap-2").children(
                  h.div.class("flex items-center gap-2").children(
                    Icon(h, { name: "calendar", size: 15 }),
                    h.span
                      .class("font-semibold text-[#f4f4f6]")
                      .children("DateRangePicker Pro · Preset Rail + 2-Month Grid")
                  ),
                  h.div
                    .class(
                      "inline-flex items-center gap-2 rounded-lg border border-[rgba(255,255,255,0.1)] bg-[#000000] px-3 py-1 font-mono text-[11.5px]"
                    )
                    .children(
                      h.span.class("text-[#f4f4f6]").children(`${effStart} → ${effEnd}`),
                      h.span
                        .class(
                          isHoverPreviewing ? "text-amber-300" : "text-emerald-300"
                        )
                        .children(
                          isHoverPreviewing
                            ? `hover preview · ${daySpanCount}d`
                            : `${daySpanCount}d selected`
                        )
                    )
                ),

                h.div
                  .class(
                    "flex flex-col lg:flex-row gap-4 rounded-xl border border-[rgba(255,255,255,0.06)] bg-[#000000] p-3.5"
                  )
                  .children(
                    // Left Preset Shortcut Rail
                    h.div
                      .class(
                        "lg:w-[164px] shrink-0 flex flex-row lg:flex-col flex-wrap gap-1 border-b lg:border-b-0 lg:border-r border-[rgba(255,255,255,0.08)] pb-3 lg:pb-0 lg:pr-3"
                      )
                      .children(
                        h.div
                          .class(
                            "w-full px-2 py-1 font-mono text-[10px] uppercase tracking-wider text-[#71717a]"
                          )
                          .children("Shortcuts"),
                        ...DATE_PRESETS.map((preset) => {
                          const active = model.activePreset === preset.id
                          return h.button
                            .key(preset.id)
                            .class(
                              active
                                ? "text-left rounded-lg border border-emerald-400/35 bg-emerald-400/10 px-2.5 py-1.5 text-[12px] font-medium text-emerald-300 cursor-pointer"
                                : "text-left rounded-lg border border-transparent px-2.5 py-1.5 text-[12px] text-[#a1a1a6] hover:bg-[#0e0e11] hover:text-[#f4f4f6] cursor-pointer"
                            )
                            .attrs({ type: "button" })
                            .on("click", () =>
                              RichFormControlsMessage.SelectedDatePreset({
                                presetId: preset.id,
                                start: preset.start,
                                end: preset.end
                              })
                            )
                            .children(preset.label)
                        })
                      ),

                    // 2-Month Calendar Grid (Dec 2026 & Jan 2027)
                    h.div
                      .class("flex-1 grid grid-cols-1 md:grid-cols-2 gap-4")
                      .on("pointerleave", () =>
                        RichFormControlsMessage.HoveredCalendarDay({ iso: null })
                      )
                      .children(
                        ...CALENDAR_MONTHS.map((month) => {
                          const cells: Array<number | null> = [
                            ...Array.from({ length: month.leadingBlanks }, () => null),
                            ...Array.from({ length: month.daysInMonth }, (_, i) => i + 1)
                          ]
                          return h.div
                            .key(month.key)
                            .class(
                              "rounded-xl border border-[rgba(255,255,255,0.06)] bg-[#09090b] p-3 flex flex-col gap-2"
                            )
                            .children(
                              h.div
                                .class(
                                  "flex items-center justify-between px-1 font-mono text-[12px] font-semibold text-[#f4f4f6]"
                                )
                                .children(
                                  h.span(month.title),
                                  h.span
                                    .class("text-[10.5px] font-normal text-[#71717a]")
                                    .children(month.yearMonth)
                                ),
                              h.div.class("grid grid-cols-7 gap-1 text-center").children(
                                ...WEEKDAYS.map((wd) =>
                                  h.div
                                    .key(wd)
                                    .class("font-mono text-[10.5px] text-[#71717a] py-0.5")
                                    .children(wd)
                                ),
                                ...cells.map((day, idx) => {
                                  if (day === null) {
                                    return h.div.key(`blank-${idx}`).class("h-7")
                                  }
                                  const dd = String(day).padStart(2, "0")
                                  const iso = `${month.yearMonth}-${dd}`
                                  const isStart = iso === effStart
                                  const isEnd = iso === effEnd
                                  const inSpan = iso > effStart && iso < effEnd
                                  const cls =
                                    isStart || isEnd
                                      ? "h-7 rounded-md bg-emerald-400 text-[#000000] font-mono text-[11.5px] font-semibold cursor-pointer"
                                      : inSpan
                                        ? isHoverPreviewing
                                          ? "h-7 rounded-md border border-dashed border-emerald-400/50 bg-emerald-400/10 text-emerald-200 font-mono text-[11.5px] cursor-pointer"
                                          : "h-7 rounded-md bg-emerald-400/15 text-emerald-200 font-mono text-[11.5px] cursor-pointer"
                                        : "h-7 rounded-md text-[#c4c4cc] hover:bg-[#18181b] hover:text-[#f4f4f6] font-mono text-[11.5px] cursor-pointer"
                                  return h.button
                                    .key(iso)
                                    .class(cls)
                                    .attrs({
                                      type: "button",
                                      "data-date": iso,
                                      "aria-pressed": isStart || isEnd ? "true" : "false"
                                    })
                                    .on("pointerenter", () =>
                                      RichFormControlsMessage.HoveredCalendarDay({ iso })
                                    )
                                    .on("click", () =>
                                      RichFormControlsMessage.ClickedCalendarDay({ iso })
                                    )
                                    .children(String(day))
                                })
                              )
                            )
                        })
                      )
                  )
              )
          : null,

        // 2. Multi-Select & Searchable Combobox (Select)
        showCombobox
          ? h.div
              .class(
                "rounded-xl border border-[rgba(255,255,255,0.08)] bg-[#09090b] p-4 flex flex-col gap-3"
              )
              .children(
                h.div.class("flex items-center justify-between").children(
                  h.div.class("flex items-center gap-2").children(
                    Icon(h, { name: "layers", size: 15 }),
                    h.span
                      .class("font-semibold text-[#f4f4f6]")
                      .children("Grouped Multi-Select Combobox")
                  ),
                  h.button
                    .class(
                      "rounded-lg border border-[rgba(255,255,255,0.1)] bg-[#18181b] px-2.5 py-1 font-mono text-[11px] text-[#c4c4cc] cursor-pointer"
                    )
                    .attrs({ type: "button" })
                    .on("click", RichFormControlsMessage.ToggledComboboxOpen())
                    .children(model.comboboxOpen ? "Collapse List" : "Expand List")
                ),

                // Selected Chips + Search Input
                h.div
                  .class(
                    "flex flex-wrap items-center gap-1.5 rounded-xl border border-[rgba(255,255,255,0.12)] bg-[#000000] p-2"
                  )
                  .children(
                    ...model.selectedModelIds.map((id) => {
                      const opt = allOptions.find((o) => o.id === id)
                      const label = opt?.label ?? id
                      return h.span
                        .key(id)
                        .class(
                          "inline-flex items-center gap-1.5 rounded-md border border-[rgba(255,255,255,0.14)] bg-[#18181b] px-2 py-0.5 font-mono text-[11.5px] text-[#f4f4f6]"
                        )
                        .children(
                          h.span(label),
                          h.button
                            .class("text-[#8a8a93] hover:text-[#f4f4f6] cursor-pointer")
                            .attrs({ type: "button", "aria-label": `Remove ${label}` })
                            .on("click", () =>
                              RichFormControlsMessage.ToggledComboboxItem({ id })
                            )
                            .children(Icon(h, { name: "x", size: 12 }))
                        )
                    }),
                    h.input
                      .class(
                        "min-w-[180px] flex-1 bg-transparent px-2 py-1 text-[12.5px] text-[#f4f4f6] outline-none placeholder:text-[#71717a]"
                      )
                      .attrs({
                        type: "text",
                        placeholder: "Filter models or type custom preset…",
                        "aria-label": "Search models"
                      })
                      .value(model.comboboxQuery)
                      .on("input", ({ value }) =>
                        RichFormControlsMessage.UpdatedComboboxQuery({ value })
                      )
                  ),

                // Grouped Dropdown List
                model.comboboxOpen
                  ? h.div
                      .class(
                        "rounded-xl border border-[rgba(255,255,255,0.08)] bg-[#0e0e11] p-2 flex flex-col gap-2"
                      )
                      .attrs({ role: "listbox", "aria-multiselectable": "true" })
                      .children(
                        ...groups.map((grp) =>
                          h.div.key(grp).class("flex flex-col gap-0.5").children(
                            h.div
                              .class(
                                "px-2.5 py-1 font-mono text-[10.5px] uppercase tracking-wider text-[#71717a]"
                              )
                              .children(grp),
                            ...filteredOptions
                              .filter((o) => o.group === grp)
                              .map((opt) => {
                                const selected = model.selectedModelIds.includes(opt.id)
                                return h.button
                                  .key(opt.id)
                                  .class(
                                    selected
                                      ? "flex items-center justify-between rounded-lg bg-[#18181b] px-2.5 py-1.5 text-left text-[#f4f4f6] cursor-pointer"
                                      : "flex items-center justify-between rounded-lg px-2.5 py-1.5 text-left text-[#c4c4cc] hover:bg-[#18181b] cursor-pointer"
                                  )
                                  .attrs({
                                    type: "button",
                                    role: "option",
                                    "aria-selected": selected ? "true" : "false"
                                  })
                                  .on("click", () =>
                                    RichFormControlsMessage.ToggledComboboxItem({ id: opt.id })
                                  )
                                  .children(
                                    h.span.class("flex items-center gap-2").children(
                                      h.span
                                        .class(
                                          selected
                                            ? "inline-flex h-4 w-4 items-center justify-center rounded border border-emerald-400/50 bg-emerald-400/15 text-emerald-300"
                                            : "inline-flex h-4 w-4 items-center justify-center rounded border border-[rgba(255,255,255,0.16)] bg-[#000000] text-transparent"
                                        )
                                        .children(Icon(h, { name: "check", size: 11 })),
                                      h.span.class("font-mono text-[12px]").children(opt.label)
                                    ),
                                    h.span
                                      .class("font-mono text-[11px] text-[#71717a]")
                                      .children(opt.meta)
                                  )
                              })
                          )
                        ),
                        h.div.class("border-t border-[rgba(255,255,255,0.08)] pt-1.5").children(
                          h.button
                            .class(
                              "w-full flex items-center justify-between rounded-lg border border-dashed border-[rgba(255,255,255,0.14)] bg-[#09090b] px-3 py-1.5 text-[12px] text-emerald-300 hover:border-emerald-400/45 cursor-pointer"
                            )
                            .attrs({
                              type: "button",
                              "data-testid": "create-custom-preset-row"
                            })
                            .on("click", RichFormControlsMessage.CreatedCustomPreset())
                            .children(
                              h.span.class("inline-flex items-center gap-2").children(
                                Icon(h, { name: "plus", size: 13 }),
                                h.span(
                                  model.comboboxQuery.trim().length > 0
                                    ? `Create custom preset “${model.comboboxQuery.trim()}”…`
                                    : "Create custom preset…"
                                )
                              ),
                              h.span.class("font-mono text-[10.5px] text-[#71717a]").children("⏎")
                            )
                        )
                      )
                  : null
              )
          : null,

        // 3. Tick & Dual-Thumb Range Slider (with Double-Click Reset)
        showSlider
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
                      .children("Ticked Dual-Thumb Latency Budget Slider")
                  ),
                  h.div.class("flex items-center gap-2").children(
                    h.span
                      .class(
                        `rounded-md border px-2.5 py-0.5 font-mono text-[12px] ${
                          model.sliderResetFlash
                            ? "border-emerald-400/50 bg-emerald-400/15 text-emerald-300"
                            : "border-[rgba(255,255,255,0.1)] bg-[#000000] text-[#f4f4f6]"
                        }`
                      )
                      .children(`[${model.sliderMin}ms .. ${model.sliderMax}ms]`),
                    h.button
                      .class(
                        "rounded-md border border-[rgba(255,255,255,0.08)] bg-[#0e0e11] px-2 py-0.5 font-mono text-[11px] text-[#8a8a93] hover:text-[#f4f4f6] cursor-pointer"
                      )
                      .attrs({ type: "button" })
                      .on("click", RichFormControlsMessage.ResetSliderToDefault())
                      .children("Reset")
                  )
                ),

                h.div
                  .class(
                    "rounded-xl border border-[rgba(255,255,255,0.06)] bg-[#000000] p-4 flex flex-col gap-4 select-none"
                  )
                  .attrs({
                    title: "Double-click track or thumbs to reset to [120ms .. 850ms]",
                    "data-testid": "dual-thumb-slider-surface"
                  })
                  .on("dblclick", () => RichFormControlsMessage.ResetSliderToDefault())
                  .children(
                    // Visual dual-thumb track + highlight span
                    h.div.class("relative h-8 flex items-center").children(
                      h.div.class("w-full h-1.5 rounded-full bg-[#18181b]"),
                      h.div
                        .class("absolute h-1.5 rounded-full bg-emerald-400")
                        .style({
                          left: `${minPct}%`,
                          width: `${Math.max(0, maxPct - minPct)}%`
                        }),
                      // Left thumb badge
                      h.div
                        .class(
                          "pointer-events-none absolute -translate-x-1/2 h-4 w-4 rounded-full border-2 border-emerald-300 bg-[#09090b]"
                        )
                        .style({ left: `${minPct}%` }),
                      // Right thumb badge
                      h.div
                        .class(
                          "pointer-events-none absolute -translate-x-1/2 h-4 w-4 rounded-full border-2 border-emerald-300 bg-[#09090b]"
                        )
                        .style({ left: `${maxPct}%` })
                    ),

                    // Interactive Min / Max Scrubbers
                    h.div.class("grid grid-cols-1 md:grid-cols-2 gap-3").children(
                      h.label.class("flex flex-col gap-1 font-mono text-[11px]").children(
                        h.span
                          .class("text-[#8a8a93]")
                          .children(`Lower Thumb (min): ${model.sliderMin}ms`),
                        h.input
                          .class("w-full accent-emerald-400 cursor-pointer")
                          .attrs({
                            type: "range",
                            min: String(SLIDER_MIN),
                            max: String(SLIDER_MAX),
                            step: "10",
                            "aria-label": "Minimum latency ms"
                          })
                          .value(String(model.sliderMin))
                          .on("dblclick", () => RichFormControlsMessage.ResetSliderToDefault())
                          .on("input", ({ value }) =>
                            RichFormControlsMessage.UpdatedSliderMin({
                              value: Number(value)
                            })
                          )
                      ),
                      h.label.class("flex flex-col gap-1 font-mono text-[11px]").children(
                        h.span
                          .class("text-[#8a8a93]")
                          .children(`Upper Thumb (max): ${model.sliderMax}ms`),
                        h.input
                          .class("w-full accent-emerald-400 cursor-pointer")
                          .attrs({
                            type: "range",
                            min: String(SLIDER_MIN),
                            max: String(SLIDER_MAX),
                            step: "10",
                            "aria-label": "Maximum latency ms"
                          })
                          .value(String(model.sliderMax))
                          .on("dblclick", () => RichFormControlsMessage.ResetSliderToDefault())
                          .on("input", ({ value }) =>
                            RichFormControlsMessage.UpdatedSliderMax({
                              value: Number(value)
                            })
                          )
                      )
                    ),

                    // Discrete Tick Marks
                    h.div.class("flex items-center justify-between pt-1").children(
                      ...SLIDER_TICKS.map((tick) => {
                        const inside = tick >= model.sliderMin && tick <= model.sliderMax
                        return h.button
                          .key(String(tick))
                          .class("flex flex-col items-center gap-1 cursor-pointer group")
                          .attrs({ type: "button" })
                          .on("click", () => {
                            const distMin = Math.abs(tick - model.sliderMin)
                            const distMax = Math.abs(tick - model.sliderMax)
                            return distMin <= distMax
                              ? RichFormControlsMessage.UpdatedSliderMin({ value: tick })
                              : RichFormControlsMessage.UpdatedSliderMax({ value: tick })
                          })
                          .children(
                            h.span
                              .class(
                                inside
                                  ? "h-2 w-0.5 bg-emerald-400"
                                  : "h-2 w-0.5 bg-[rgba(255,255,255,0.2)]"
                              ),
                            h.span
                              .class(
                                inside
                                  ? "font-mono text-[10.5px] text-emerald-300"
                                  : "font-mono text-[10.5px] text-[#71717a] group-hover:text-[#c4c4cc]"
                              )
                              .children(`${tick}ms`)
                          )
                      })
                    ),
                    h.div
                      .class("font-mono text-[11px] text-[#71717a]")
                      .children(
                        "Tip: Double-click anywhere on the slider surface or thumbs to snap back to [120ms .. 850ms]."
                      )
                  )
              )
          : null,

        // 4. Validated Paste-Splitting TagInput
        showTagInput
          ? h.div
              .class(
                "rounded-xl border border-[rgba(255,255,255,0.08)] bg-[#09090b] p-4 flex flex-col gap-3"
              )
              .children(
                h.div.class("flex flex-wrap items-center justify-between gap-2").children(
                  h.div.class("flex items-center gap-2").children(
                    Icon(h, { name: "shield", size: 15 }),
                    h.span
                      .class("font-semibold text-[#f4f4f6]")
                      .children("Validated Paste-Splitting TagInput")
                  ),
                  h.button
                    .class(
                      "inline-flex items-center gap-1.5 rounded-lg border border-[rgba(255,255,255,0.12)] bg-[#18181b] px-2.5 py-1 text-[11.5px] text-[#f4f4f6] hover:border-[rgba(255,255,255,0.24)] cursor-pointer"
                    )
                    .attrs({ type: "button", "data-testid": "simulate-paste-btn" })
                    .on("click", RichFormControlsMessage.SimulatedMultiPaste())
                    .children(Icon(h, { name: "paperclip", size: 13 }), "Test Multi-Delimiter Paste")
                ),

                h.div
                  .class(
                    "flex flex-wrap items-center gap-2 rounded-xl border border-[rgba(255,255,255,0.1)] bg-[#000000] p-2.5"
                  )
                  .children(
                    ...model.tags.map((tag) => {
                      const valid = isTagValid(tag)
                      const isDupFlash = model.duplicateFlashTag === tag
                      const pillCls = isDupFlash
                        ? "oa-sb-shake inline-flex items-center gap-1.5 rounded-lg border border-amber-400 bg-amber-400/15 px-2.5 py-1 font-mono text-[11.5px] text-amber-200 ring-2 ring-amber-400/30"
                        : valid
                          ? "inline-flex items-center gap-1.5 rounded-lg border border-emerald-400/35 bg-emerald-400/10 px-2.5 py-1 font-mono text-[11.5px] text-emerald-200"
                          : "inline-flex items-center gap-1.5 rounded-lg border border-rose-400/65 bg-rose-500/10 px-2.5 py-1 font-mono text-[11.5px] text-rose-300 ring-1 ring-rose-500/25"
                      return h.span.key(tag).class(pillCls).children(
                        Icon(h, { name: valid ? "check" : "alert-circle", size: 12 }),
                        h.span(tag),
                        h.button
                          .class("opacity-75 hover:opacity-100 cursor-pointer")
                          .attrs({ type: "button", "aria-label": `Remove ${tag}` })
                          .on("click", () => RichFormControlsMessage.RemovedTag({ tag }))
                          .children(Icon(h, { name: "x", size: 12 }))
                      )
                    }),
                    h.input
                      .class(
                        "min-w-[220px] flex-1 bg-transparent px-2 py-1 font-mono text-[12px] text-[#f4f4f6] outline-none placeholder:text-[#71717a]"
                      )
                      .attrs({
                        type: "text",
                        placeholder: "Type email, *.domain, or --flag (comma/space/Enter)…",
                        "aria-label": "Add validated tag"
                      })
                      .value(model.tagDraft)
                      .on("input", ({ value }) =>
                        RichFormControlsMessage.UpdatedTagDraft({ value })
                      )
                      .on(
                        "keydown",
                        ({ key }) =>
                          key === "Enter"
                            ? RichFormControlsMessage.CommittedTagDraft()
                            : undefined,
                        { preventDefault: true }
                      )
                  ),

                model.duplicateFlashTag !== null
                  ? h.div
                      .class("font-mono text-[11.5px] text-amber-300")
                      .children(
                        `Duplicate flash triggered: “${model.duplicateFlashTag}” is already in the list.`
                      )
                  : h.div
                      .class("font-mono text-[11px] text-[#71717a]")
                      .children(
                        "Validates emails, domains, and --cli-flags · malformed tokens render with red diagnostic rings."
                      )
              )
          : null,

        // 5. Adorned Clearable Inputs
        showAdorned
          ? h.div
              .class(
                "rounded-xl border border-[rgba(255,255,255,0.08)] bg-[#09090b] p-4 flex flex-col gap-3"
              )
              .children(
                h.div.class("flex items-center gap-2").children(
                  Icon(h, { name: "keyboard", size: 15 }),
                  h.span
                    .class("font-semibold text-[#f4f4f6]")
                    .children("Adorned Clearable Inputs · Prefix, Unit, Kbd & Counter")
                ),
                h.div.class("grid grid-cols-1 md:grid-cols-2 gap-3").children(
                  // Input A: https:// prefix + clear + char counter + ⌘K
                  h.div.class("flex flex-col gap-1.5").children(
                    h.div
                      .class("flex items-center justify-between font-mono text-[11px] text-[#8a8a93]")
                      .children(
                        h.span("Gateway Endpoint"),
                        h.span(`${model.endpointHost.length}/64`)
                      ),
                    h.div
                      .class(
                        "flex items-center rounded-xl border border-[rgba(255,255,255,0.12)] bg-[#000000] px-3 py-1.5 gap-2 focus-within:border-[rgba(255,255,255,0.28)]"
                      )
                      .children(
                        Icon(h, { name: "globe", size: 14 }),
                        h.span
                          .class(
                            "font-mono text-[12px] text-[#71717a] border-r border-[rgba(255,255,255,0.08)] pr-2 select-none"
                          )
                          .children("https://"),
                        h.input
                          .class(
                            "min-w-0 flex-1 bg-transparent font-mono text-[12px] text-[#f4f4f6] outline-none"
                          )
                          .attrs({
                            type: "text",
                            "aria-label": "Gateway endpoint host"
                          })
                          .value(model.endpointHost)
                          .on("input", ({ value }) =>
                            RichFormControlsMessage.UpdatedEndpointHost({ value })
                          ),
                        model.endpointHost.length > 0
                          ? h.button
                              .class(
                                "inline-flex h-5 w-5 items-center justify-center rounded text-[#8a8a93] hover:text-[#f4f4f6] cursor-pointer"
                              )
                              .attrs({ type: "button", "aria-label": "Clear endpoint" })
                              .on("click", () =>
                                RichFormControlsMessage.UpdatedEndpointHost({ value: "" })
                              )
                              .children(Icon(h, { name: "x", size: 13 }))
                          : null,
                        h.kbd
                          .class(
                            "rounded border border-[rgba(255,255,255,0.12)] bg-[#18181b] px-1.5 py-0.5 font-mono text-[10.5px] text-[#a1a1a6]"
                          )
                          .children("⌘K")
                      )
                  ),

                  // Input B: Decode rate + clear + tok/s unit badge + counter
                  h.div.class("flex flex-col gap-1.5").children(
                    h.div
                      .class("flex items-center justify-between font-mono text-[11px] text-[#8a8a93]")
                      .children(
                        h.span("Target Decode Rate"),
                        h.span(`${model.tokenBudgetInput.length}/12`)
                      ),
                    h.div
                      .class(
                        "flex items-center rounded-xl border border-[rgba(255,255,255,0.12)] bg-[#000000] px-3 py-1.5 gap-2 focus-within:border-[rgba(255,255,255,0.28)]"
                      )
                      .children(
                        Icon(h, { name: "gauge", size: 14 }),
                        h.input
                          .class(
                            "min-w-0 flex-1 bg-transparent font-mono text-[12px] text-[#f4f4f6] outline-none"
                          )
                          .attrs({
                            type: "text",
                            "aria-label": "Target decode rate"
                          })
                          .value(model.tokenBudgetInput)
                          .on("input", ({ value }) =>
                            RichFormControlsMessage.UpdatedTokenBudgetInput({ value })
                          ),
                        model.tokenBudgetInput.length > 0
                          ? h.button
                              .class(
                                "inline-flex h-5 w-5 items-center justify-center rounded text-[#8a8a93] hover:text-[#f4f4f6] cursor-pointer"
                              )
                              .attrs({ type: "button", "aria-label": "Clear decode rate" })
                              .on("click", () =>
                                RichFormControlsMessage.UpdatedTokenBudgetInput({ value: "" })
                              )
                              .children(Icon(h, { name: "x", size: 13 }))
                          : null,
                        h.span
                          .class(
                            "rounded border border-emerald-400/30 bg-emerald-400/10 px-2 py-0.5 font-mono text-[11px] text-emerald-300"
                          )
                          .children("tok/s")
                      )
                  )
                )
              )
          : null
      )
  }
})
