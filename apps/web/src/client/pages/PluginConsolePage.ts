/**
 * Issue `#15124` (`M2`) — React-Free Coalesce Plugin Console & Tool Gateway View (`#15083`).
 *
 * Client-safe surface (`0` `node:*` imports, `0` `@openagentsinc/coalesce/server` bytes) paired
 * with `CoalescePage.define` (`__COALESCE_PAGE__` + `X-Coalesce`, `defaultTheme: "psionic"`).
 * Strictly USD credits in buyer view (`0` crypto nouns, `0` hex literals, crisp word budgets).
 */
import {
  COALESCE_HEADER,
  COALESCE_PAGE_SCRIPT_ID,
  buildCoalesceVisitHeaders,
  fetchCoalescePageVisit,
  readEmbeddedCoalescePage
} from "@openagentsinc/coalesce"
import {
  Advanced,
  Button,
  InlinePair,
  Input,
  InspectorCard,
  RingGlyph,
  Row,
  RowList,
  ThemeSwitcher,
  UiColorThemeId,
  WordSwitcher,
  applyColorTheme
} from "@openagentsinc/ui"
import { defaultApiHttpBoundary } from "@openagentsinc/shared/effect-http-client.ts"
import { recordNonFatalError } from "@openagentsinc/shared/error-format.ts"
import { Effect, Option, Schema, Stream } from "effect"
import { Command, Subscription } from "effect/ui"
import { Html } from "effect/ui/html"

export {
  COALESCE_HEADER,
  COALESCE_PAGE_SCRIPT_ID,
  buildCoalesceVisitHeaders,
  fetchCoalescePageVisit,
  readEmbeddedCoalescePage
}

export const PluginConsoleSectionSchema = Schema.Literals(["catalog", "installed", "gateway"])
export type PluginConsoleSection = typeof PluginConsoleSectionSchema.Type

export const PluginConsoleEntrySchema = Schema.Struct({
  pluginId: Schema.String,
  displayName: Schema.String,
  formattedPriceUsd: Schema.String,
  installed: Schema.Boolean,
  verifiedLiftLabel: Schema.String,
  summary: Schema.String,
  endpointPath: Schema.String
})
export type PluginConsoleEntry = typeof PluginConsoleEntrySchema.Type

export const PluginConsolePropsSchema = Schema.Struct({
  activeTheme: UiColorThemeId,
  section: PluginConsoleSectionSchema,
  signedIn: Schema.Boolean,
  formattedBalanceUsd: Schema.String,
  selectedPluginId: Schema.NullOr(Schema.String),
  filterQuery: Schema.String,
  submitting: Schema.Boolean,
  advancedOpen: Schema.Boolean,
  plugins: Schema.Array(PluginConsoleEntrySchema),
  hydrated: Schema.optional(Schema.Boolean),
  lastRunStatus: Schema.optional(Schema.NullOr(Schema.String))
})
export type PluginConsoleProps = typeof PluginConsolePropsSchema.Type

export const DEFAULT_PLUGIN_CONSOLE_ENTRIES: ReadonlyArray<PluginConsoleEntry> = [
  {
    pluginId: "psionic/fast-search",
    displayName: "Fast search",
    formattedPriceUsd: "$0.00",
    installed: true,
    verifiedLiftLabel: "Included tool",
    summary: "Fast web search included across every plan.",
    endpointPath: "/api/v1/tools/search/fast"
  },
  {
    pluginId: "openagents/code-audit",
    displayName: "Code audit",
    formattedPriceUsd: "$0.02",
    installed: true,
    verifiedLiftLabel: "Gym passed",
    summary: "Checked static analysis with full refund on failure.",
    endpointPath: "/api/v1/tools/cap/openagents/code-audit"
  },
  {
    pluginId: "openagents/schema-diff",
    displayName: "Schema diff",
    formattedPriceUsd: "$0.01",
    installed: false,
    verifiedLiftLabel: "Gym passed",
    summary: "Migration safety checks for relational schemas.",
    endpointPath: "/api/v1/tools/cap/openagents/schema-diff"
  }
]

export const DEFAULT_PLUGIN_CONSOLE_PROPS: PluginConsoleProps = {
  activeTheme: "psionic",
  section: "catalog",
  signedIn: false,
  formattedBalanceUsd: "$0.00",
  selectedPluginId: "openagents/code-audit",
  filterQuery: "",
  submitting: false,
  advancedOpen: false,
  plugins: [...DEFAULT_PLUGIN_CONSOLE_ENTRIES],
  hydrated: false,
  lastRunStatus: null
}

export type PluginConsoleMsg =
  | { readonly _tag: "ThemeChanged"; readonly theme: UiColorThemeId }
  | { readonly _tag: "SectionSelected"; readonly section: PluginConsoleSection }
  | { readonly _tag: "PluginSelected"; readonly pluginId: string }
  | { readonly _tag: "PluginInstallToggled"; readonly pluginId: string }
  | { readonly _tag: "FilterChanged"; readonly query: string }
  | { readonly _tag: "ToggleAdvanced"; readonly open: boolean }
  | { readonly _tag: "HydrateRequested" }
  | { readonly _tag: "HydrateSettled"; readonly props: PluginConsoleProps | null }
  | { readonly _tag: "SubmittedTestCall" }
  | { readonly _tag: "SettledTestCall"; readonly statusLabel?: string | undefined }

const PluginConsoleMsgSchema = Schema.Union([
  Schema.TaggedStruct("ThemeChanged", { theme: UiColorThemeId }),
  Schema.TaggedStruct("SectionSelected", { section: PluginConsoleSectionSchema }),
  Schema.TaggedStruct("PluginSelected", { pluginId: Schema.String }),
  Schema.TaggedStruct("PluginInstallToggled", { pluginId: Schema.String }),
  Schema.TaggedStruct("FilterChanged", { query: Schema.String }),
  Schema.TaggedStruct("ToggleAdvanced", { open: Schema.Boolean }),
  Schema.TaggedStruct("HydrateRequested", {}),
  Schema.TaggedStruct("HydrateSettled", { props: Schema.NullOr(PluginConsolePropsSchema) }),
  Schema.TaggedStruct("SubmittedTestCall", {}),
  Schema.TaggedStruct("SettledTestCall", { statusLabel: Schema.optional(Schema.String) })
])

export const reducePluginConsoleState = (
  state: PluginConsoleProps,
  msg: PluginConsoleMsg
): PluginConsoleProps => {
  switch (msg._tag) {
    case "ThemeChanged":
      applyColorTheme(msg.theme, { persist: true })
      return { ...state, activeTheme: msg.theme }
    case "SectionSelected":
      return { ...state, section: msg.section }
    case "PluginSelected":
      return { ...state, selectedPluginId: msg.pluginId }
    case "PluginInstallToggled":
      return {
        ...state,
        selectedPluginId: msg.pluginId,
        plugins: state.plugins.map((entry) =>
          entry.pluginId === msg.pluginId ? { ...entry, installed: !entry.installed } : entry
        )
      }
    case "FilterChanged":
      return { ...state, filterQuery: msg.query }
    case "ToggleAdvanced":
      return { ...state, advancedOpen: msg.open }
    case "HydrateRequested":
      return { ...state, hydrated: true }
    case "HydrateSettled":
      return msg.props
        ? { ...msg.props, activeTheme: state.activeTheme, hydrated: true }
        : { ...state, hydrated: true }
    case "SubmittedTestCall":
      return { ...state, submitting: true, lastRunStatus: null }
    case "SettledTestCall":
      return { ...state, submitting: false, lastRunStatus: msg.statusLabel ?? "Completed" }
  }
}

const HydratePluginConsoleCmd = Command.make(
  "openagents/PluginConsoleHydrate",
  { args: {}, mode: "switch" },
  () =>
    fetchCoalescePageVisit("/api/v1/plugins/console").pipe(
      Effect.map((res) => ({
        _tag: "HydrateSettled" as const,
        props:
          res.kind === "page"
            ? Option.getOrNull(Schema.decodeUnknownOption(PluginConsolePropsSchema)(res.page.props))
            : null
      })),
      Effect.catch(() => Effect.succeed({ _tag: "HydrateSettled" as const, props: null }))
    )
)

const InvokeSelectedPluginCmd = Command.make(
  "openagents/PluginConsoleInvoke",
  {
    args: { endpointPath: Schema.String, query: Schema.String },
    mode: "switch"
  },
  ({ endpointPath, query }) =>
    Effect.promise(async () => {
      try {
        const body =
          endpointPath === "/api/v1/tools/search/fast"
            ? { query: query.trim() || "Psionic Code" }
            : { payload: { query: query.trim() || "smoke check" } }
        const res = await defaultApiHttpBoundary.fetch(endpointPath, {
          method: "POST",
          credentials: "same-origin",
          headers: { "content-type": "application/json", accept: "application/json" },
          body: JSON.stringify(body),
          timeoutMs: 15_000
        })
        const statusLabel = res.ok
          ? "Completed"
          : res.status === 401
            ? "Log in required"
            : res.status === 402
              ? "Add credits"
              : "Failed"
        return { _tag: "SettledTestCall" as const, statusLabel }
      } catch (err) {
        recordNonFatalError("PluginConsolePage", err, "invokeSelectedPlugin")
        return { _tag: "SettledTestCall" as const, statusLabel: "Failed" }
      }
    })
)

const resolveFilteredPlugins = (props: PluginConsoleProps): ReadonlyArray<PluginConsoleEntry> => {
  const q = props.filterQuery.trim().toLowerCase()
  return props.plugins.filter((entry) => {
    if (props.section === "installed" && !entry.installed) return false
    if (props.section === "gateway" && entry.formattedPriceUsd !== "$0.00") return false
    if (!q) return true
    return (
      entry.displayName.toLowerCase().includes(q) ||
      entry.pluginId.toLowerCase().includes(q)
    )
  })
}

export const renderPluginConsoleCoalesceView = <Msg extends PluginConsoleMsg>(
  h: Html.H<Msg>,
  props: PluginConsoleProps
) => {
  const visiblePlugins = resolveFilteredPlugins(props)
  const selected =
    visiblePlugins.find((p) => p.pluginId === props.selectedPluginId) ??
    visiblePlugins[0] ??
    null

  return h.main
    .class("oa-page mx-auto flex max-w-[640px] flex-col gap-6 px-6 py-10")
    .attrs({
      "data-color-theme": props.activeTheme,
      "data-testid": "coalesce-plugin-console"
    })
    .children(
      h.header.class("flex items-center justify-between gap-4").children(
        h.div.class("flex items-center gap-3").children(
          RingGlyph(h, { state: "active", size: 12, decorative: true }),
          h.h1.class("text-[20px] leading-[26px] font-medium text-[var(--oa-ink-primary)]").children(
            "Plugin console"
          )
        ),
        h.div.class("flex items-center gap-3").children(
          InlinePair(h, {
            primary: "Balance",
            muted: props.formattedBalanceUsd,
            separator: "·"
          }),
          ThemeSwitcher(h, {
            key: "theme-switcher",
            value: props.activeTheme,
            size: "sm",
            syncDocument: true,
            persist: true,
            label: "Color theme",
            testId: "plugin-console-theme-switcher",
            onChange: (theme) => ({ _tag: "ThemeChanged", theme }) as Msg
          }),
          props.signedIn
            ? h.a
                .class("text-[13px] text-[var(--oa-ink-primary)] underline")
                .attrs({ href: "/chat", "data-testid": "plugin-console-open-chat" })
                .children("Open chat")
            : h.a
                .class("text-[13px] text-[var(--oa-ink-primary)] underline")
                .attrs({ href: "/login", "data-testid": "plugin-console-login" })
                .children("Log in")
        )
      ),
      h.div.class("flex items-center justify-between gap-4").children(
        WordSwitcher(h, {
          key: "section-switcher",
          label: "Plugin view",
          value: props.section,
          words: [
            { value: "catalog", word: "Catalog" },
            { value: "installed", word: "Installed" },
            { value: "gateway", word: "Gateway" }
          ],
          testId: "plugin-console-switcher",
          onSelect: (section) => ({ _tag: "SectionSelected", section }) as Msg
        }),
        h.div
          .class("flex items-center gap-2")
          .attrs({
            role: "group",
            "aria-label": "Run selected tool",
            "data-endpoint": selected ? selected.endpointPath : "/api/v1/tools/search/fast",
            "data-testid": "plugin-console-invoke-form"
          })
          .children(
            Input(h, {
              type: "search",
              name: "query",
              value: props.filterQuery,
              placeholder: "Filter tools",
              ariaLabel: "Filter tools",
              testId: "plugin-console-filter",
              size: "sm",
              onInput: (value) => ({ _tag: "FilterChanged", query: value }) as Msg
            }),
            Button(h, {
              type: "button",
              loading: props.submitting,
              disabled: props.submitting,
              onClick: ({ _tag: "SubmittedTestCall" }) as Msg,
              size: "sm",
              variant: "solid",
              color: "primary",
              attrs: { "data-testid": "plugin-console-run-btn" },
              children: "Run tool"
            })
          )
      ),
      RowList(h, {
        label: "Available tools",
        dividers: true,
        testId: "plugin-console-list",
        children: visiblePlugins.map((plugin) =>
          Row(h, {
            key: plugin.pluginId,
            size: "settings",
            selected: selected?.pluginId === plugin.pluginId,
            ring: plugin.installed
              ? { state: "semantic", tone: "ok" }
              : { state: "idle" },
            pair: {
              primary: plugin.displayName,
              separator: "·",
              muted: `${plugin.formattedPriceUsd} per call`
            },
            hint: {
              id: `hint-${plugin.pluginId.replace(/[^a-z0-9-]+/gi, "-")}`,
              sentence: plugin.summary
            },
            onSelect: ({ _tag: "PluginSelected", pluginId: plugin.pluginId }) as Msg,
            control: InlinePair(h, {
              primary: plugin.installed ? "Ready" : "Available",
              muted: plugin.formattedPriceUsd
            }),
            testId: `plugin-row-${plugin.pluginId}`
          })
        )
      }),
      selected
        ? InspectorCard(h, {
            name: selected.displayName,
            ring: selected.installed
              ? { state: "semantic", tone: "ok" }
              : { state: "idle" },
            bullets: [
              `Price ${selected.formattedPriceUsd}`,
              selected.verifiedLiftLabel,
              selected.installed ? "Installed" : "Not installed",
              "Zero raw keys"
            ],
            summary: selected.summary,
            action: {
              label: selected.installed ? "Added" : "Add tool",
              done: selected.installed,
              onPress: ({ _tag: "PluginInstallToggled", pluginId: selected.pluginId }) as Msg,
              testId: "plugin-inspector-action"
            },
            testId: "plugin-inspector-card"
          })
        : null,
      Advanced(h, {
        open: props.advancedOpen,
        testId: "plugin-console-advanced",
        onOpenChange: (open) => ({ _tag: "ToggleAdvanced", open }) as Msg,
        children: RowList(h, {
          label: "Gateway details",
          dividers: true,
          children: [
            Row(h, {
              key: "adv-proxy",
              size: "settings",
              label: "Secret proxy",
              control: InlinePair(h, { primary: "Active", muted: "Zero host mounts" })
            }),
            Row(h, {
              key: "adv-refund",
              size: "settings",
              label: "Failure policy",
              control: InlinePair(h, { primary: "Protected", muted: "Full USD refund" })
            })
          ]
        })
      })
    )
}

export const PluginConsolePage = Html.component({
  name: "PluginConsolePage",
  props: Schema.Struct({
    initialTheme: Schema.optional(UiColorThemeId)
  }),
  model: PluginConsolePropsSchema,
  message: PluginConsoleMsgSchema
}).make({
  init: ({ props }) => {
    const embedded =
      typeof document !== "undefined" ? readEmbeddedCoalescePage(document) : Option.none()
    if (Option.isSome(embedded)) {
      const decoded = Schema.decodeUnknownOption(PluginConsolePropsSchema)(embedded.value.props)
      if (Option.isSome(decoded)) {
        return { ...decoded.value, hydrated: true }
      }
    }
    return {
      ...DEFAULT_PLUGIN_CONSOLE_PROPS,
      activeTheme: props.initialTheme ?? "psionic",
      hydrated: false
    }
  },
  subscriptions: ({ model }) => {
    if (typeof window === "undefined" || model.hydrated) return []
    return [
      Subscription.make(
        "openagents/PluginConsoleAutoHydrate",
        Stream.make({ _tag: "HydrateRequested" as const })
      )
    ]
  },
  update: {
    ThemeChanged: ($, msg) => $.evolve(reducePluginConsoleState($.model, msg)),
    SectionSelected: ($, msg) => $.evolve(reducePluginConsoleState($.model, msg)),
    PluginSelected: ($, msg) => $.evolve(reducePluginConsoleState($.model, msg)),
    PluginInstallToggled: ($, msg) => $.evolve(reducePluginConsoleState($.model, msg)),
    FilterChanged: ($, msg) => $.evolve(reducePluginConsoleState($.model, msg)),
    ToggleAdvanced: ($, msg) => $.evolve(reducePluginConsoleState($.model, msg)),
    HydrateRequested: ($, msg) =>
      $.evolve(reducePluginConsoleState($.model, msg)).run(HydratePluginConsoleCmd.make({})),
    HydrateSettled: ($, msg) => $.evolve(reducePluginConsoleState($.model, msg)),
    SubmittedTestCall: ($, msg) => {
      const visible = resolveFilteredPlugins($.model)
      const selected =
        visible.find((p) => p.pluginId === $.model.selectedPluginId) ?? visible[0] ?? null
      const endpointPath = selected ? selected.endpointPath : "/api/v1/tools/search/fast"
      return $.evolve(reducePluginConsoleState($.model, msg)).run(
        InvokeSelectedPluginCmd.make({ endpointPath, query: $.model.filterQuery })
      )
    },
    SettledTestCall: ($, msg) => $.evolve(reducePluginConsoleState($.model, msg))
  },
  view: (h, model) => renderPluginConsoleCoalesceView(h, model)
})
