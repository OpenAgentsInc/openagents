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
  Button,
  Input,
  type RingGlyphOptions,
  SegmentedControl,
  Select,
  Switch
} from "@openagentsinc/ui/primitives"
import {
  SettingsAdvanced,
  SettingsNote,
  SettingsRow,
  SettingsSection,
  toggleSettingsAdvanced
} from "@openagentsinc/ui/workbench"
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
  advancedOpen: Schema.Array(Schema.String),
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
  SelectedLocale: { locale: Schema.String },
  ToggledAdvanced: { id: Schema.String, open: Schema.Boolean }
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

const connectionLabel = (entry: ConnectionHealthEntry, locale: SupportedLocale): string => {
  switch (entry.id) {
    case "convex":
      return t("diagnostics.connections.convex", undefined, locale)
    case "sandbox":
      return t("diagnostics.connections.sandbox", undefined, locale)
    case "desktop":
      return t("diagnostics.connections.desktop", undefined, locale)
  }
}

const healthRing = (
  status: ConnectionHealthEntry["status"],
  locale: SupportedLocale
): RingGlyphOptions => {
  switch (status) {
    case "healthy":
      return {
        state: "semantic",
        tone: "ok",
        label: t("diagnostics.connections.healthy", undefined, locale)
      }
    case "degraded":
      return {
        state: "semantic",
        tone: "warn",
        label: t("diagnostics.connections.degraded", undefined, locale)
      }
    case "offline":
      return {
        state: "semantic",
        tone: "alert",
        label: t("diagnostics.connections.offline", undefined, locale)
      }
    case "unconfigured":
      return { label: t("diagnostics.connections.unconfigured", undefined, locale) }
  }
}

/**
 * Diagnostics on the settings page: connections, host, policy, traces,
 * trace export and language, as flat rows. Technical fields sit in one
 * Advanced fold.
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
    advancedOpen: [],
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
          error: "Enter an http or https URL."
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
    },

    ToggledAdvanced: ($, { id, open }) =>
      $.evolve({ advancedOpen: toggleSettingsAdvanced($.model.advancedOpen, id, open) })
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

    const value = (text: string, testId?: string) =>
      h.span
        .class("oa-settings-value oa-inline-pair-primary")
        .attrs({ "data-testid": testId })
        .children(text)

    return h.div
      .attrs({ "data-testid": "account-diagnostics-panel", "data-locale": locale })
      .class("oa-settings-shell-section")
      .children(
        model.error !== null
          ? SettingsNote(h, { text: model.error, tone: "alert" })
          : queryError !== null
            ? SettingsNote(h, { text: queryError, tone: "alert" })
            : null,
        model.notice !== null ? SettingsNote(h, { text: model.notice }) : null,

        SettingsSection(h, {
          key: "diagnostics-connections",
          title: t("diagnostics.connections.title", undefined, locale),
          testId: "diagnostics-connections-section",
          rows: [
            ...data.connections.map((conn) =>
              SettingsRow(h, {
                key: `diag-conn-${conn.id}`,
                ring: healthRing(conn.status, locale),
                label: connectionLabel(conn, locale),
                ...(conn.detail !== ""
                  ? { hint: { id: `diagnostics-conn-hint-${conn.id}`, sentence: conn.detail } }
                  : {}),
                control: h.span
                  .class("oa-settings-value oa-inline-pair-muted")
                  .attrs({ "data-testid": `diagnostics-conn-${conn.id}`, "data-status": conn.status })
                  .children(conn.latencyMs !== null ? `${conn.latencyMs}ms` : "")
              })
            ),
            SettingsRow(h, {
              key: "diag-refresh",
              ...(loading ? { ring: { state: "working" } as const } : { icon: "refresh" as const }),
              label: t("common.refresh", undefined, locale),
              disabled: loading,
              onSelect: DiagnosticsSettingsPanelMessage.ClickedRefresh(),
              mainTestId: "diagnostics-refresh-btn"
            })
          ]
        }),

        SettingsSection(h, {
          key: "diagnostics-resources",
          title: t("diagnostics.resources.title", undefined, locale),
          testId: "diagnostics-resources-section",
          attrs: { "data-pressure": resources.pressureLevel },
          rows: [
            SettingsRow(h, {
              key: "diag-cpu",
              label: t("diagnostics.resources.cpuLoad", undefined, locale),
              control: value(
                `${resources.loadAvg1m.toFixed(2)} (${resources.cpuCount}c)`,
                "diagnostics-cpu-load"
              )
            }),
            SettingsRow(h, {
              key: "diag-mem",
              label: t("diagnostics.resources.memoryUsed", undefined, locale),
              control: value(`${resources.usedMemoryPct}%`, "diagnostics-mem-pct")
            })
          ],
          after: [
            resources.pressureLevel !== "normal"
              ? SettingsNote(h, {
                  tone: "alert",
                  text: t(
                    resources.pressureLevel === "critical"
                      ? "diagnostics.resources.pressureCritical"
                      : "diagnostics.resources.pressureElevated",
                    { reason: resources.pressureReasons.join(", ") || resources.pressureLevel },
                    locale
                  )
                })
              : null
          ]
        }),

        SettingsSection(h, {
          key: "diagnostics-policy",
          title: t("diagnostics.policy.title", undefined, locale),
          testId: "diagnostics-policy-section",
          attrs: { "data-managed": policy.managed ? "true" : "false" },
          rows: [
            SettingsRow(h, {
              key: "diag-policy",
              ring: policy.managed ? { state: "semantic", tone: "ok" } : {},
              label:
                policy.managed && policy.organization
                  ? policy.organization
                  : t("common.unmanaged", undefined, locale)
            }),
            ...(policy.managed
              ? [
                  SettingsRow(h, {
                    key: "diag-policy-mode",
                    label: t("diagnostics.policy.maxRuntimeMode", undefined, locale),
                    control: value(policy.maxRuntimeMode ?? "auto")
                  }),
                  SettingsRow(h, {
                    key: "diag-policy-providers",
                    label: t("diagnostics.policy.allowedProviders", undefined, locale),
                    control: value(
                      policy.allowedProviders
                        ? policy.allowedProviders.join(", ")
                        : t("diagnostics.policy.allAllowed", undefined, locale)
                    )
                  }),
                  SettingsRow(h, {
                    key: "diag-policy-webhooks",
                    label: t("diagnostics.policy.webhooks", undefined, locale),
                    control: value(
                      policy.disableWebhooks
                        ? t("diagnostics.policy.blocked", undefined, locale)
                        : t("diagnostics.policy.allowed", undefined, locale)
                    )
                  }),
                  SettingsRow(h, {
                    key: "diag-policy-tunnel",
                    label: t("diagnostics.policy.previewTunnel", undefined, locale),
                    control: value(
                      policy.disablePreviewTunnel
                        ? t("diagnostics.policy.blocked", undefined, locale)
                        : t("diagnostics.policy.allowed", undefined, locale)
                    )
                  })
                ]
              : [])
          ]
        }),

        SettingsSection(h, {
          key: "diagnostics-traces",
          title: t("diagnostics.traces.title", undefined, locale),
          testId: "diagnostics-traces-section",
          rows: data.recentTraces.map((trace) => {
            const copied = model.copiedTraceId === trace.traceId
            return SettingsRow(h, {
              key: `trace-${trace.traceId}`,
              testId: `diagnostics-trace-${trace.traceId}`,
              ring: trace.hasError ? { state: "semantic", tone: "alert" } : {},
              pair: {
                primary: shortenTraceId(trace.traceId),
                muted: t("diagnostics.traces.stepsCount", { count: trace.stepCount }, locale)
              },
              control: Button(h, {
                color: "secondary",
                variant: "ghost",
                size: "xs",
                attrs: {
                  "aria-label": t("diagnostics.traces.copyAria", { traceId: trace.traceId }, locale),
                  "data-testid": `diagnostics-copy-trace-${trace.traceId}`
                },
                onClick: DiagnosticsSettingsPanelMessage.ClickedCopyTraceId({
                  traceId: trace.traceId
                }),
                children: copied
                  ? t("common.copied", undefined, locale)
                  : t("common.copy", undefined, locale)
              })
            })
          }),
          after: [
            data.recentTraces.length === 0
              ? SettingsNote(h, { text: t("diagnostics.traces.empty", undefined, locale) })
              : null
          ]
        }),

        SettingsSection(h, {
          key: "diagnostics-export",
          title: t("diagnostics.otlp.title", undefined, locale),
          testId: "diagnostics-otlp-section",
          rows: [
            SettingsRow(h, {
              key: "diag-otlp",
              label: t("diagnostics.otlp.enableLabel", undefined, locale),
              hint: {
                id: "diagnostics-otlp-hint",
                sentence: t("diagnostics.otlp.description", undefined, locale)
              },
              control: Switch(h, {
                checked: otlpEnabled,
                disabled: otlpLocked || model.savingOtlp,
                ariaLabel: t("diagnostics.otlp.enableLabel", undefined, locale),
                testId: "diagnostics-otlp-switch",
                onCheckedChange: (enabled) =>
                  DiagnosticsSettingsPanelMessage.ToggledOtlpEnabled({ enabled })
              })
            }),
            SettingsRow(h, {
              key: "diag-locale",
              icon: "globe",
              label: t("diagnostics.locale.title", undefined, locale),
              control: Select(h, {
                key: "diagnostics-locale-control",
                props: {
                  value: locale,
                  items: SUPPORTED_LOCALES.map((loc) => ({
                    value: loc.code,
                    label: loc.nativeLabel
                  })),
                  size: "sm",
                  variant: "outline",
                  ariaLabel: t("diagnostics.locale.title", undefined, locale),
                  testId: "diagnostics-locale-control"
                },
                onEmit: {
                  Picked: ({ value: nextLocale }) =>
                    DiagnosticsSettingsPanelMessage.SelectedLocale({ locale: nextLocale })
                }
              })
            })
          ],
          after: [
            otlpLocked
              ? SettingsNote(h, { text: t("diagnostics.otlp.lockedNotice", undefined, locale) })
              : null,
            SettingsAdvanced(h, {
              id: "diagnostics",
              openIds: model.advancedOpen,
              onToggle: (id, open) => DiagnosticsSettingsPanelMessage.ToggledAdvanced({ id, open }),
              rows: [
                SettingsRow(h, {
                  key: "diag-otlp-endpoint",
                  label: t("diagnostics.otlp.endpointLabel", undefined, locale),
                  control: Input(h, {
                    value: otlpEndpoint,
                    size: "sm",
                    placeholder: t("diagnostics.otlp.endpointPlaceholder", undefined, locale),
                    disabled: otlpLocked || model.savingOtlp,
                    ariaLabel: t("diagnostics.otlp.endpointLabel", undefined, locale),
                    testId: "diagnostics-otlp-endpoint-input",
                    onInput: (endpoint) =>
                      DiagnosticsSettingsPanelMessage.UpdatedOtlpEndpoint({ endpoint })
                  })
                }),
                SettingsRow(h, {
                  key: "diag-otlp-protocol",
                  label: t("diagnostics.otlp.protocolLabel", undefined, locale),
                  control: h.span.class("oa-settings-value").children(
                    SegmentedControl(h, {
                      key: "diagnostics-otlp-protocol",
                      value: otlpProtocol,
                      size: "sm",
                      ariaLabel: t("diagnostics.otlp.protocolLabel", undefined, locale),
                      testId: "diagnostics-otlp-protocol-control",
                      disabled: otlpLocked || model.savingOtlp,
                      options: [
                        { value: "http/protobuf", label: "Protobuf" },
                        { value: "http/json", label: "JSON" }
                      ],
                      onChange: (protocol) =>
                        DiagnosticsSettingsPanelMessage.SelectedOtlpProtocol({ protocol })
                    }),
                    Button(h, {
                      color: "secondary",
                      variant: "outline",
                      size: "xs",
                      disabled: otlpLocked || model.savingOtlp,
                      loading: model.savingOtlp,
                      attrs: { "data-testid": "diagnostics-otlp-save-btn" },
                      onClick: DiagnosticsSettingsPanelMessage.ClickedSaveOtlp(),
                      children: model.savingOtlp
                        ? t("common.saving", undefined, locale)
                        : t("common.save", undefined, locale)
                    })
                  )
                }),
                SettingsRow(h, {
                  key: "diag-rss",
                  label: t("diagnostics.resources.processRss", undefined, locale),
                  control: value(formatBytesCompact(resources.processRssBytes))
                }),
                SettingsRow(h, {
                  key: "diag-uptime",
                  label: t("diagnostics.resources.uptime", undefined, locale),
                  control: value(formatUptimeCompact(resources.uptimeSeconds))
                }),
                policy.fingerprint
                  ? SettingsRow(h, {
                      key: "diag-policy-fingerprint",
                      label: t("diagnostics.policy.title", undefined, locale),
                      control: value(policy.fingerprint)
                    })
                  : null,
                policy.lockedSettings.length > 0
                  ? SettingsRow(h, {
                      key: "diag-policy-locked",
                      label: t("diagnostics.policy.lockedSettings", undefined, locale),
                      control: value(policy.lockedSettings.join(", "))
                    })
                  : null
              ]
            })
          ]
        })
      )
  }
})
