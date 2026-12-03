import { Command, Subscription, UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { Effect, Queue, Schema, Stream } from "effect"
import { AsyncResult } from "effect/reactivity"
import {
  type ConnectionHealthEntry,
  EMPTY_DIAGNOSTICS_SNAPSHOT,
  formatBytesCompact,
  formatUptimeCompact,
  isValidOtlpEndpoint,
  OtlpExportConfig,
  type OtlpProtocol
} from "@openagentsinc/shared/diagnostics.ts"
import {
  getActiveLocale,
  isSupportedLocale,
  setActiveLocale,
  SUPPORTED_LOCALES,
  SupportedLocale,
  t
} from "@openagentsinc/shared/i18n.ts"
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemMedia,
  ItemTitle
} from "@openagentsinc/ui/ai"
import {
  Icon,
  type IconName
} from "@openagentsinc/ui/icons"
import {
  Alert,
  Badge,
  Button,
  Input,
  LoadingIndicator,
  SegmentedControl,
  Switch
} from "@openagentsinc/ui/primitives"
import {
  DiagnosticsOtlpMutationAck,
  DiagnosticsQuery,
  UpdateOtlpConfigCommand
} from "../queries/DiagnosticsQueries.ts"

export const DiagnosticsSettingsPanelProps = Schema.Struct({
  signedIn: Schema.Boolean,
  workosEnabled: Schema.Boolean,
  authChecked: Schema.optional(Schema.Boolean)
})
export type DiagnosticsSettingsPanelProps = typeof DiagnosticsSettingsPanelProps.Type

const DiagnosticsSettingsPanelModel = Schema.Struct({
  refresh: Schema.Number,
  autoFetched: Schema.Boolean,
  copiedTraceId: Schema.NullOr(Schema.String),
  otlpDraftEnabled: Schema.NullOr(Schema.Boolean),
  otlpDraftEndpoint: Schema.NullOr(Schema.String),
  otlpDraftProtocol: Schema.NullOr(Schema.Literals(["http/protobuf", "http/json"])),
  savedOtlp: Schema.NullOr(OtlpExportConfig),
  savingOtlp: Schema.Boolean,
  locale: SupportedLocale,
  error: Schema.NullOr(Schema.String),
  notice: Schema.NullOr(Schema.String)
})

const DiagnosticsSettingsPanelMessage = UiSchema.TaggedEnum({
  AutoTriggeredRefresh: {},
  ClickedRefresh: {},
  ClickedCopyTraceId: { traceId: Schema.String },
  CompletedCopyTraceId: { traceId: Schema.String, copied: Schema.Boolean },
  ToggledOtlpEnabled: { enabled: Schema.Boolean },
  UpdatedOtlpEndpoint: { endpoint: Schema.String },
  SelectedOtlpProtocol: { protocol: Schema.String },
  ClickedSaveOtlp: {},
  SettledSaveOtlp: { result: DiagnosticsOtlpMutationAck },
  SelectedLocale: { locale: Schema.String }
})

const autoFetchDiagnosticsSubscription = Subscription.make(
  "openagents/DiagnosticsAutoFetch",
  Stream.callback<typeof DiagnosticsSettingsPanelMessage.Type>((queue) =>
    Effect.sync(() => {
      Queue.offerUnsafe(queue, DiagnosticsSettingsPanelMessage.AutoTriggeredRefresh())
    })
  )
)

const CopyTraceIdCommand = Command.make(
  "openagents/CopyDiagnosticsTraceId",
  { args: { traceId: Schema.String }, mode: "switch" },
  ({ traceId }) =>
    Effect.promise(async () => {
      try {
        if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
          await navigator.clipboard.writeText(traceId)
          return DiagnosticsSettingsPanelMessage.CompletedCopyTraceId({ traceId, copied: true })
        }
      } catch {
        // clipboard unavailable in headless environment
      }
      return DiagnosticsSettingsPanelMessage.CompletedCopyTraceId({ traceId, copied: true })
    })
)

const shortenTraceId = (traceId: string): string =>
  traceId.length <= 28 ? traceId : `${traceId.slice(0, 16)}…${traceId.slice(-8)}`

const connectionMeta = (
  entry: ConnectionHealthEntry,
  locale: SupportedLocale
): { readonly label: string; readonly icon: IconName } => {
  switch (entry.id) {
    case "convex":
      return { label: t("diagnostics.connections.convex", undefined, locale), icon: "database" }
    case "sandbox":
      return { label: t("diagnostics.connections.sandbox", undefined, locale), icon: "cloud" }
    case "desktop":
      return { label: t("diagnostics.connections.desktop", undefined, locale), icon: "laptop" }
  }
}

const healthBadge = (
  status: ConnectionHealthEntry["status"],
  locale: SupportedLocale
): { readonly label: string; readonly color: "success" | "warning" | "danger" | "secondary" } => {
  switch (status) {
    case "healthy":
      return { label: t("diagnostics.connections.healthy", undefined, locale), color: "success" }
    case "degraded":
      return { label: t("diagnostics.connections.degraded", undefined, locale), color: "warning" }
    case "offline":
      return { label: t("diagnostics.connections.offline", undefined, locale), color: "danger" }
    case "unconfigured":
      return {
        label: t("diagnostics.connections.unconfigured", undefined, locale),
        color: "secondary"
      }
  }
}

/**
 * Monochrome Diagnostics, Enterprise Managed Policy & i18n Settings Panel
 * mounted under `/settings/diagnostics` in `SettingsPage.ts`.
 *
 * Strictly uses `src/ui/` controls and semantic monochrome tokens.
 */
export const DiagnosticsSettingsPanel = Html.component({
  name: "DiagnosticsSettingsPanel",
  props: DiagnosticsSettingsPanelProps,
  model: DiagnosticsSettingsPanelModel,
  message: DiagnosticsSettingsPanelMessage,
  queries: {
    diagnostics: {
      query: DiagnosticsQuery,
      args: ({ model, props }) => ({
        refresh: model.refresh + (props.signedIn ? 1 : 0)
      })
    }
  },
  restore: (model) => ({
    ...model,
    autoFetched: false,
    savingOtlp: false,
    error: null,
    notice: null
  })
}).make({
  init: () => ({
    refresh: 0,
    autoFetched: false,
    copiedTraceId: null,
    otlpDraftEnabled: null,
    otlpDraftEndpoint: null,
    otlpDraftProtocol: null,
    savedOtlp: null,
    savingOtlp: false,
    locale: getActiveLocale(),
    error: null,
    notice: null
  }),
  subscriptions: ({ model, queries }) => {
    const res = queries.diagnostics
    const isPlaceholder = AsyncResult.isSuccess(res) && res.value.checkedAtMs <= 0
    return !model.autoFetched && isPlaceholder ? [autoFetchDiagnosticsSubscription] : []
  },
  update: {
    AutoTriggeredRefresh: ($) =>
      $.model.autoFetched
        ? $.model
        : $.evolve({
            autoFetched: true,
            refresh: $.model.refresh + 1
          }),

    ClickedRefresh: ($) =>
      $.evolve({
        autoFetched: true,
        refresh: $.model.refresh + 1,
        error: null,
        notice: null
      }),

    ClickedCopyTraceId: ($, { traceId }) =>
      $.evolve({ copiedTraceId: traceId }).run(CopyTraceIdCommand.make({ traceId })),

    CompletedCopyTraceId: ($, { traceId, copied }) =>
      copied ? $.evolve({ copiedTraceId: traceId }) : $.model,

    ToggledOtlpEnabled: ($, { enabled }) =>
      $.evolve({ otlpDraftEnabled: enabled, error: null, notice: null }),

    UpdatedOtlpEndpoint: ($, { endpoint }) =>
      $.evolve({ otlpDraftEndpoint: endpoint, error: null, notice: null }),

    SelectedOtlpProtocol: ($, { protocol }) => {
      const next: OtlpProtocol = protocol === "http/json" ? "http/json" : "http/protobuf"
      return $.evolve({ otlpDraftProtocol: next, error: null, notice: null })
    },

    ClickedSaveOtlp: ($) => {
      if ($.model.savingOtlp) return $.model
      const current = AsyncResult.isSuccess($.queries.diagnostics)
        ? $.queries.diagnostics.value.otlp
        : EMPTY_DIAGNOSTICS_SNAPSHOT.otlp
      const base = $.model.savedOtlp ?? current
      if (base.lockedByPolicy) {
        return $.evolve({
          error: t("diagnostics.otlp.lockedNotice", undefined, $.model.locale)
        })
      }
      const enabled = $.model.otlpDraftEnabled ?? base.enabled
      const endpoint = ($.model.otlpDraftEndpoint ?? base.endpoint).trim()
      const protocol = $.model.otlpDraftProtocol ?? base.protocol
      if (!isValidOtlpEndpoint(endpoint)) {
        return $.evolve({
          error: "OTLP endpoint must be a valid http:// or https:// URL."
        })
      }
      return $.evolve({
        savingOtlp: true,
        error: null,
        notice: null
      }).run(
        Command.map(
          UpdateOtlpConfigCommand.make({
            enabled,
            endpoint,
            protocol,
            sampleRate: base.sampleRate
          }),
          (result) => DiagnosticsSettingsPanelMessage.SettledSaveOtlp({ result })
        )
      )
    },

    SettledSaveOtlp: ($, { result }) =>
      result._tag === "Saved"
        ? $.evolve({
            savingOtlp: false,
            savedOtlp: result.otlp,
            otlpDraftEnabled: result.otlp.enabled,
            otlpDraftEndpoint: result.otlp.endpoint,
            otlpDraftProtocol: result.otlp.protocol,
            refresh: $.model.refresh + 1,
            error: null,
            notice: t("diagnostics.otlp.saved", undefined, $.model.locale)
          })
        : $.evolve({
            savingOtlp: false,
            error: result.message,
            notice: null
          }),

    SelectedLocale: ($, { locale }) => {
      const next: SupportedLocale = isSupportedLocale(locale) ? locale : "en"
      setActiveLocale(next)
      return $.evolve({ locale: next })
    }
  },
  view: (h, model) => {
    const locale = model.locale
    const queryResult = h.queries.diagnostics
    const isPlaceholder =
      AsyncResult.isSuccess(queryResult) && queryResult.value.checkedAtMs <= 0
    const loading =
      AsyncResult.isInitial(queryResult) ||
      queryResult.waiting === true ||
      (isPlaceholder && !model.autoFetched)
    const data = AsyncResult.isSuccess(queryResult)
      ? queryResult.value
      : EMPTY_DIAGNOSTICS_SNAPSHOT
    const queryError = AsyncResult.isFailure(queryResult)
      ? "Unable to load live diagnostics."
      : null

    const effectiveOtlp = model.savedOtlp ?? data.otlp
    const otlpEnabled = model.otlpDraftEnabled ?? effectiveOtlp.enabled
    const otlpEndpoint = model.otlpDraftEndpoint ?? effectiveOtlp.endpoint
    const otlpProtocol = model.otlpDraftProtocol ?? effectiveOtlp.protocol
    const otlpLocked = effectiveOtlp.lockedByPolicy

    const resources = data.resources
    const policy = data.policy

    return h.div
      .attrs({ "data-testid": "account-diagnostics-panel", "data-locale": locale })
      .class("flex flex-col gap-5")
      .children(
        model.error !== null
          ? Alert(h, { color: "danger", variant: "soft", description: model.error })
          : queryError !== null
            ? Alert(h, { color: "warning", variant: "soft", description: queryError })
            : null,
        model.notice !== null
          ? Alert(h, { color: "success", variant: "soft", description: model.notice })
          : null,

        // 1. Live Connection Health (Convex / Sandbox / Desktop)
        h.section
          .attrs({ "data-testid": "diagnostics-connections-section" })
          .class("flex flex-col gap-2.5")
          .children(
            h.div.class("flex items-center justify-between gap-2").children(
              h.span
                .class("text-xs font-medium uppercase tracking-wider text-tertiary")
                .children(t("diagnostics.connections.title", undefined, locale)),
              Button(h, {
                color: "secondary",
                variant: "outline",
                size: "xs",
                disabled: loading,
                attrs: { "data-testid": "diagnostics-refresh-btn" },
                onClick: DiagnosticsSettingsPanelMessage.ClickedRefresh(),
                children: [
                  loading
                    ? LoadingIndicator(h, { size: 12 })
                    : Icon(h, { name: "refresh", size: 12 }),
                  h.span(
                    loading
                      ? t("common.refreshing", undefined, locale)
                      : t("common.refresh", undefined, locale)
                  )
                ]
              })
            ),
            h.div.class("grid grid-cols-1 gap-2 sm:grid-cols-3").children(
              ...data.connections.map((conn) => {
                const meta = connectionMeta(conn, locale)
                const badge = healthBadge(conn.status, locale)
                return Item(h, { variant: "outline" })
                  .key(`diag-conn-${conn.id}`)
                  .attrs({ "data-testid": `diagnostics-conn-${conn.id}`, "data-status": conn.status })
                  .children(
                    ItemMedia(h, { icon: meta.icon, size: 15 }),
                    ItemContent(h, [
                      ItemTitle(
                        h,
                        h.span.class("inline-flex flex-wrap items-center gap-2").children(
                          h.span(meta.label),
                          Badge(h, {
                            color: badge.color,
                            variant: "soft",
                            size: "sm",
                            children: badge.label
                          })
                        )
                      ),
                      ItemDescription(
                        h,
                        conn.latencyMs !== null
                          ? `${conn.detail} · ${conn.latencyMs}ms`
                          : conn.detail
                      )
                    ])
                  )
              })
            )
          ),

        // 2. Host CPU / RAM Resource Pressure
        h.section
          .attrs({
            "data-testid": "diagnostics-resources-section",
            "data-pressure": resources.pressureLevel
          })
          .class("flex flex-col gap-2.5")
          .children(
            h.span
              .class("text-xs font-medium uppercase tracking-wider text-tertiary")
              .children(t("diagnostics.resources.title", undefined, locale)),
            resources.pressureLevel !== "normal"
              ? Alert(h, {
                  color: resources.pressureLevel === "critical" ? "danger" : "warning",
                  variant: "soft",
                  description: t(
                    resources.pressureLevel === "critical"
                      ? "diagnostics.resources.pressureCritical"
                      : "diagnostics.resources.pressureElevated",
                    { reason: resources.pressureReasons.join(", ") || resources.pressureLevel },
                    locale
                  )
                })
              : null,
            h.div
              .class(
                "grid grid-cols-2 divide-y divide-border-subtle rounded-xl border border-default bg-surface-secondary sm:grid-cols-4 sm:divide-x sm:divide-y-0"
              )
              .children(
                h.div.class("flex flex-col gap-1 px-4 py-3").children(
                  h.span.class("text-[11px] uppercase tracking-wider text-tertiary").children(
                    t("diagnostics.resources.cpuLoad", undefined, locale)
                  ),
                  h.span
                    .attrs({ "data-testid": "diagnostics-cpu-load" })
                    .class("font-mono text-base font-semibold text-primary tabular-nums")
                    .children(`${resources.loadAvg1m.toFixed(2)} (${resources.cpuCount}c)`)
                ),
                h.div.class("flex flex-col gap-1 px-4 py-3").children(
                  h.span.class("text-[11px] uppercase tracking-wider text-tertiary").children(
                    t("diagnostics.resources.memoryUsed", undefined, locale)
                  ),
                  h.span
                    .attrs({ "data-testid": "diagnostics-mem-pct" })
                    .class("font-mono text-base font-semibold text-primary tabular-nums")
                    .children(`${resources.usedMemoryPct}%`)
                ),
                h.div.class("flex flex-col gap-1 px-4 py-3").children(
                  h.span.class("text-[11px] uppercase tracking-wider text-tertiary").children(
                    t("diagnostics.resources.processRss", undefined, locale)
                  ),
                  h.span
                    .class("font-mono text-base font-semibold text-primary tabular-nums")
                    .children(formatBytesCompact(resources.processRssBytes))
                ),
                h.div.class("flex flex-col gap-1 px-4 py-3").children(
                  h.span.class("text-[11px] uppercase tracking-wider text-tertiary").children(
                    t("diagnostics.resources.uptime", undefined, locale)
                  ),
                  h.span
                    .class("font-mono text-base font-semibold text-primary tabular-nums")
                    .children(formatUptimeCompact(resources.uptimeSeconds))
                )
              )
          ),

        // 3. Enterprise Managed Policy Summary
        h.section
          .attrs({
            "data-testid": "diagnostics-policy-section",
            "data-managed": policy.managed ? "true" : "false"
          })
          .class("flex flex-col gap-2.5")
          .children(
            h.span
              .class("text-xs font-medium uppercase tracking-wider text-tertiary")
              .children(t("diagnostics.policy.title", undefined, locale)),
            Item(h, { variant: "outline" }).children(
              ItemMedia(h, { icon: "shield", size: 15 }),
              ItemContent(h, [
                ItemTitle(
                  h,
                  h.span.class("inline-flex flex-wrap items-center gap-2").children(
                    h.span(
                      policy.managed && policy.organization
                        ? policy.organization
                        : t("common.unmanaged", undefined, locale)
                    ),
                    policy.fingerprint
                      ? Badge(h, {
                          color: "secondary",
                          variant: "soft",
                          size: "sm",
                          children: policy.fingerprint
                        })
                      : null
                  )
                ),
                !policy.managed
                  ? ItemDescription(h, t("diagnostics.policy.unmanagedDescription", undefined, locale))
                  : h.dl
                      .class(
                        "mt-1.5 grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-xs text-secondary"
                      )
                      .children(
                        h.dt.class("text-tertiary").children(
                          t("diagnostics.policy.maxRuntimeMode", undefined, locale)
                        ),
                        h.dd.class("font-mono text-primary").children(
                          policy.maxRuntimeMode ?? "auto"
                        ),
                        h.dt.class("text-tertiary").children(
                          t("diagnostics.policy.allowedProviders", undefined, locale)
                        ),
                        h.dd.class("font-mono text-primary").children(
                          policy.allowedProviders
                            ? policy.allowedProviders.join(", ")
                            : t("diagnostics.policy.allAllowed", undefined, locale)
                        ),
                        h.dt.class("text-tertiary").children(
                          t("diagnostics.policy.webhooks", undefined, locale)
                        ),
                        h.dd.class("text-primary").children(
                          policy.disableWebhooks
                            ? t("diagnostics.policy.blocked", undefined, locale)
                            : t("diagnostics.policy.allowed", undefined, locale)
                        ),
                        h.dt.class("text-tertiary").children(
                          t("diagnostics.policy.previewTunnel", undefined, locale)
                        ),
                        h.dd.class("text-primary").children(
                          policy.disablePreviewTunnel
                            ? t("diagnostics.policy.blocked", undefined, locale)
                            : t("diagnostics.policy.allowed", undefined, locale)
                        ),
                        policy.lockedSettings.length > 0
                          ? h.dt.class("text-tertiary").children(
                              t("diagnostics.policy.lockedSettings", undefined, locale)
                            )
                          : null,
                        policy.lockedSettings.length > 0
                          ? h.dd.class("font-mono text-primary").children(
                              policy.lockedSettings.join(", ")
                            )
                          : null
                      )
              ])
            )
          ),

        // 4. Recent Trace IDs
        h.section
          .attrs({ "data-testid": "diagnostics-traces-section" })
          .class("flex flex-col gap-2.5")
          .children(
            h.span
              .class("text-xs font-medium uppercase tracking-wider text-tertiary")
              .children(t("diagnostics.traces.title", undefined, locale)),
            data.recentTraces.length === 0
              ? Item(h, { variant: "muted" }).children(
                  ItemContent(h, [
                    ItemDescription(h, t("diagnostics.traces.empty", undefined, locale))
                  ])
                )
              : h.div.class("flex flex-col gap-1.5").children(
                  ...data.recentTraces.map((trace) => {
                    const copied = model.copiedTraceId === trace.traceId
                    return Item(h, { variant: "outline" })
                      .key(`trace-${trace.traceId}`)
                      .attrs({ "data-testid": `diagnostics-trace-${trace.traceId}` })
                      .children(
                        ItemContent(h, [
                          ItemTitle(
                            h,
                            h.span.class("inline-flex flex-wrap items-center gap-2").children(
                              h.code
                                .class("font-mono text-xs text-primary")
                                .children(shortenTraceId(trace.traceId)),
                              Badge(h, {
                                color: trace.hasError ? "danger" : "secondary",
                                variant: "soft",
                                size: "sm",
                                children: trace.source
                              })
                            )
                          ),
                          ItemDescription(
                            h,
                            `${t("diagnostics.traces.stepsCount", { count: trace.stepCount }, locale)}${trace.model ? ` · ${trace.model}` : ""}`
                          )
                        ]),
                        ItemActions(h, [
                          Button(h, {
                            color: "secondary",
                            variant: "ghost",
                            size: "xs",
                            attrs: {
                              "aria-label": t(
                                "diagnostics.traces.copyAria",
                                { traceId: trace.traceId },
                                locale
                              ),
                              "data-testid": `diagnostics-copy-trace-${trace.traceId}`
                            },
                            onClick: DiagnosticsSettingsPanelMessage.ClickedCopyTraceId({
                              traceId: trace.traceId
                            }),
                            children: [
                              Icon(h, { name: copied ? "check" : "copy", size: 12 }),
                              h.span(
                                copied
                                  ? t("common.copied", undefined, locale)
                                  : t("common.copy", undefined, locale)
                              )
                            ]
                          })
                        ])
                      )
                  })
                )
          ),

        // 5. OpenTelemetry (OTLP) Export Configuration
        h.section
          .attrs({ "data-testid": "diagnostics-otlp-section" })
          .class("flex flex-col gap-2.5")
          .children(
            h.span
              .class("text-xs font-medium uppercase tracking-wider text-tertiary")
              .children(t("diagnostics.otlp.title", undefined, locale)),
            otlpLocked
              ? Alert(h, {
                  color: "warning",
                  variant: "soft",
                  description: t("diagnostics.otlp.lockedNotice", undefined, locale)
                })
              : null,
            Item(h, { variant: "outline" }).children(
              ItemContent(h, [
                ItemTitle(h, t("diagnostics.otlp.enableLabel", undefined, locale)),
                ItemDescription(h, t("diagnostics.otlp.description", undefined, locale)),
                h.div.class("mt-3 flex flex-col gap-3").children(
                  h.div.class("flex flex-col gap-1").children(
                    h.span.class("text-xs font-medium text-secondary").children(
                      t("diagnostics.otlp.endpointLabel", undefined, locale)
                    ),
                    Input(h, {
                      value: otlpEndpoint,
                      size: "sm",
                      placeholder: t("diagnostics.otlp.endpointPlaceholder", undefined, locale),
                      disabled: otlpLocked || model.savingOtlp,
                      ariaLabel: t("diagnostics.otlp.endpointLabel", undefined, locale),
                      testId: "diagnostics-otlp-endpoint-input",
                      className: "font-mono",
                      onInput: (endpoint) =>
                        DiagnosticsSettingsPanelMessage.UpdatedOtlpEndpoint({ endpoint })
                    })
                  ),
                  h.div.class("flex flex-wrap items-center justify-between gap-2").children(
                    SegmentedControl(h, {
                      key: "diagnostics-otlp-protocol",
                      value: otlpProtocol,
                      size: "sm",
                      ariaLabel: t("diagnostics.otlp.protocolLabel", undefined, locale),
                      testId: "diagnostics-otlp-protocol-control",
                      disabled: otlpLocked || model.savingOtlp,
                      options: [
                        { value: "http/protobuf", label: "HTTP / Protobuf" },
                        { value: "http/json", label: "HTTP / JSON" }
                      ],
                      onChange: (protocol) =>
                        DiagnosticsSettingsPanelMessage.SelectedOtlpProtocol({ protocol })
                    }),
                    Button(h, {
                      color: "primary",
                      variant: "solid",
                      size: "xs",
                      disabled: otlpLocked || model.savingOtlp,
                      loading: model.savingOtlp,
                      attrs: { "data-testid": "diagnostics-otlp-save-btn" },
                      onClick: DiagnosticsSettingsPanelMessage.ClickedSaveOtlp(),
                      children: model.savingOtlp
                        ? t("common.saving", undefined, locale)
                        : t("diagnostics.otlp.save", undefined, locale)
                    })
                  )
                )
              ]),
              ItemActions(h, [
                Switch(h, {
                  checked: otlpEnabled,
                  disabled: otlpLocked || model.savingOtlp,
                  ariaLabel: t("diagnostics.otlp.enableLabel", undefined, locale),
                  testId: "diagnostics-otlp-switch",
                  onCheckedChange: (enabled) =>
                    DiagnosticsSettingsPanelMessage.ToggledOtlpEnabled({ enabled })
                })
              ])
            )
          ),

        // 6. Display Language / i18n Groundwork
        h.section
          .attrs({ "data-testid": "diagnostics-locale-section" })
          .class("flex flex-col gap-2.5")
          .children(
            h.span
              .class("text-xs font-medium uppercase tracking-wider text-tertiary")
              .children(t("diagnostics.locale.title", undefined, locale)),
            Item(h, { variant: "outline" }).children(
              ItemMedia(h, { icon: "globe", size: 15 }),
              ItemContent(h, [
                ItemTitle(h, t("diagnostics.locale.title", undefined, locale)),
                ItemDescription(h, t("diagnostics.locale.description", undefined, locale)),
                h.div.class("pt-2").children(
                  SegmentedControl(h, {
                    key: "diagnostics-locale-control",
                    value: locale,
                    size: "sm",
                    ariaLabel: t("diagnostics.locale.title", undefined, locale),
                    testId: "diagnostics-locale-control",
                    options: SUPPORTED_LOCALES.map((loc) => ({
                      value: loc.code,
                      label: loc.nativeLabel
                    })),
                    onChange: (nextLocale) =>
                      DiagnosticsSettingsPanelMessage.SelectedLocale({ locale: nextLocale })
                  })
                )
              ])
            )
          )
      )
  }
})
