import { Command, Subscription, UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { Effect, Queue, Schema, Stream } from "effect"
import { AsyncResult } from "effect/reactivity"
import {
  DEFAULT_CONNECT_RUNTIME_PROMPT,
  EMPTY_AGENT_RUNTIMES_LIST_RESPONSE,
  isProjectedNativeRuntimeId,
  type AgentRuntimeRecord,
  type AgentRuntimeStatus
} from "@openagentsinc/shared/agent-runtimes.ts"
import {
  Item,
  ItemActions,
  ItemContent,
  ItemTitle
} from "@openagentsinc/ui/ai"
import { Icon } from "@openagentsinc/ui/icons"
import {
  Alert,
  Badge,
  Button,
  LoadingIndicator
} from "@openagentsinc/ui/primitives"
import {
  DisconnectRuntimeAck,
  DisconnectRuntimeCommand,
  TestRuntimeAck,
  TestRuntimeCommand
} from "../commands/RuntimeCommands.ts"
import { RuntimesQuery } from "../queries/RuntimeQueries.ts"
import { TailnetInferenceSharingCard } from "./TailnetInferenceSharingCard.ts"

export const ConnectedRuntimesSectionProps = Schema.Struct({
  signedIn: Schema.optional(Schema.Boolean),
  teamId: Schema.optional(Schema.NullOr(Schema.String))
})
export type ConnectedRuntimesSectionProps = typeof ConnectedRuntimesSectionProps.Type

export const ConnectedRuntimesSectionEvents = UiSchema.TaggedEnum({
  RequestedConnectRuntime: { prompt: Schema.String }
})
export type ConnectedRuntimesSectionEvents = typeof ConnectedRuntimesSectionEvents.Type

const ConnectedRuntimesSectionModel = Schema.Struct({
  refresh: Schema.Number,
  autoFetched: Schema.Boolean,
  testingRuntimeId: Schema.NullOr(Schema.String),
  disconnectingRuntimeId: Schema.NullOr(Schema.String),
  notice: Schema.NullOr(Schema.String),
  error: Schema.NullOr(Schema.String)
})

const ConnectedRuntimesSectionMessage = UiSchema.TaggedEnum({
  AutoTriggeredRefresh: {},
  ClickedTestRuntime: { runtimeId: Schema.String },
  SettledTestRuntime: { result: TestRuntimeAck },
  ClickedDisconnectRuntime: { runtimeId: Schema.String },
  SettledDisconnectRuntime: { result: DisconnectRuntimeAck },
  ClickedConnectAntigravityCloud: {},
  ClickedAskAgentConnect: {}
})
type ConnectedRuntimesSectionMessage = typeof ConnectedRuntimesSectionMessage.Type

const autoFetchRuntimesSubscription = Subscription.make(
  "openagents/ConnectedRuntimesAutoFetch",
  Stream.callback<ConnectedRuntimesSectionMessage>((queue) =>
    Effect.sync(() => {
      Queue.offerUnsafe(queue, ConnectedRuntimesSectionMessage.AutoTriggeredRefresh())
    })
  )
)

const transportLabelForRuntime = (rt: AgentRuntimeRecord): string => {
  switch (rt.transportConfig.kind) {
    case "acp_registry":
      return "ACP Registry"
    case "acp_stdio":
      return "Local ACP"
    case "acp_http":
      return "Remote ACP (HTTP)"
    case "acp_ws":
      return "Remote ACP (WS)"
    case "remote_api":
      return "Remote API"
    case "remote_ws":
      return "Remote WS"
    case "openai_compat":
      return "OpenAI-Compat"
    case "a2a":
      return "A2A"
    case "native":
      return "Native"
  }
}

const hostLabelForRuntime = (rt: AgentRuntimeRecord): string => {
  switch (rt.hostScope) {
    case "desktop":
      return rt.desktopHostId ? `Desktop (${rt.desktopHostId.slice(0, 12)})` : "Desktop"
    case "remote":
      return "Remote"
    case "cloud":
      return "Cloud"
  }
}

const statusMetaForRuntime = (
  status: AgentRuntimeStatus
): { readonly label: string; readonly color: "success" | "warning" | "danger" | "secondary" } => {
  switch (status) {
    case "connected":
      return { label: "Connected", color: "success" }
    case "installing":
      return { label: "Installing", color: "secondary" }
    case "auth_required":
      return { label: "Auth required", color: "warning" }
    case "degraded":
      return { label: "Degraded", color: "warning" }
    case "offline":
      return { label: "Offline", color: "danger" }
    case "disabled":
      return { label: "Disabled", color: "secondary" }
  }
}

/**
 * Whisper-quiet monochrome Connected Runtimes list rendered directly inside
 * existing `/settings/accounts` ("Connected Accounts") below provider accounts.
 *
 * Conversational-first: zero forms, zero wizards, zero JSON editors — just
 * single-line runtime rows (`Name · Transport / Host · Status · Test · Disconnect`)
 * plus one quiet button launching chat to connect or manage runtimes.
 */
export const ConnectedRuntimesSection = Html.component({
  name: "ConnectedRuntimesSection",
  props: ConnectedRuntimesSectionProps,
  model: ConnectedRuntimesSectionModel,
  message: ConnectedRuntimesSectionMessage,
  events: ConnectedRuntimesSectionEvents,
  queries: {
    runtimes: {
      query: RuntimesQuery,
      args: ({ model, props }) => ({
        refresh: model.refresh + (props.signedIn ? 1 : 0),
        ...(props.teamId !== undefined ? { teamId: props.teamId } : {})
      })
    }
  },
  restore: (model) => ({
    ...model,
    autoFetched: false,
    testingRuntimeId: null,
    disconnectingRuntimeId: null,
    notice: null,
    error: null
  })
}).make({
  init: () => ({
    refresh: 0,
    autoFetched: false,
    testingRuntimeId: null,
    disconnectingRuntimeId: null,
    notice: null,
    error: null
  }),
  subscriptions: ({ model, queries }) => {
    const res = queries.runtimes
    const isPlaceholder = AsyncResult.isSuccess(res) && res.value.checkedAtMs <= 0
    return !model.autoFetched && isPlaceholder ? [autoFetchRuntimesSubscription] : []
  },
  update: {
    AutoTriggeredRefresh: ($) =>
      $.model.autoFetched
        ? $.model
        : $.evolve({
            autoFetched: true,
            refresh: $.model.refresh + 1
          }),

    ClickedTestRuntime: ($, { runtimeId }) => {
      if ($.model.testingRuntimeId !== null) return $.model
      return $.evolve({
        testingRuntimeId: runtimeId,
        error: null,
        notice: null
      }).run(
        Command.map(
          TestRuntimeCommand.make({ runtimeId }),
          (result) => ConnectedRuntimesSectionMessage.SettledTestRuntime({ result })
        )
      )
    },

    SettledTestRuntime: ($, { result }) =>
      result._tag === "Tested"
        ? $.evolve({
            testingRuntimeId: null,
            refresh: $.model.refresh + 1,
            error: result.result.ok ? null : `${result.result.displayName}: ${result.result.detail}`,
            notice: result.result.ok
              ? `${result.result.displayName}: ${result.result.detail}`
              : null
          })
        : $.evolve({
            testingRuntimeId: null,
            error: result.message,
            notice: null
          }),

    ClickedDisconnectRuntime: ($, { runtimeId }) => {
      if ($.model.disconnectingRuntimeId !== null) return $.model
      return $.evolve({
        disconnectingRuntimeId: runtimeId,
        error: null,
        notice: null
      }).run(
        Command.map(
          DisconnectRuntimeCommand.make({ runtimeId }),
          (result) => ConnectedRuntimesSectionMessage.SettledDisconnectRuntime({ result })
        )
      )
    },

    SettledDisconnectRuntime: ($, { result }) =>
      result._tag === "Disconnected"
        ? $.evolve({
            disconnectingRuntimeId: null,
            refresh: $.model.refresh + 1,
            error: null,
            notice: "Runtime disconnected."
          })
        : $.evolve({
            disconnectingRuntimeId: null,
            error: result.message,
            notice: null
          }),

    ClickedConnectAntigravityCloud: ($) =>
      $.emit(
        ConnectedRuntimesSectionEvents.RequestedConnectRuntime({
          prompt:
            "Connect Google Antigravity (`agy`) for Cloud Sandboxes using my Gemini API key or Vertex AI credentials via the loopback provider proxy."
        })
      ),

    ClickedAskAgentConnect: ($) =>
      $.emit(
        ConnectedRuntimesSectionEvents.RequestedConnectRuntime({
          prompt: DEFAULT_CONNECT_RUNTIME_PROMPT
        })
      )
  },
  view: (h, model) => {
    const queryResult = h.queries.runtimes
    const isPlaceholder =
      AsyncResult.isSuccess(queryResult) && queryResult.value.checkedAtMs <= 0
    const loading =
      AsyncResult.isInitial(queryResult) ||
      queryResult.waiting === true ||
      (isPlaceholder && !model.autoFetched)
    const data = AsyncResult.isSuccess(queryResult)
      ? queryResult.value
      : EMPTY_AGENT_RUNTIMES_LIST_RESPONSE
    const customRuntimes = data.runtimes.filter((r) => !isProjectedNativeRuntimeId(r.runtimeId))

    return h.section
      .attrs({ "data-testid": "connected-runtimes-section" })
      .class("flex flex-col gap-2.5")
      .children(
        h.div.class("flex flex-wrap items-center justify-between gap-2").children(
          h.span
            .class("text-xs font-medium uppercase tracking-wider text-tertiary")
            .children("Connected Runtimes"),
          h.div.class("flex flex-wrap items-center gap-1.5").children(
            Button(h, {
              color: "primary",
              variant: "outline",
              size: "xs",
              attrs: { "data-testid": "connect-antigravity-cloud-btn" },
              onClick: ConnectedRuntimesSectionMessage.ClickedConnectAntigravityCloud(),
              children: "+ Google Antigravity (Cloud)"
            }),
            Button(h, {
              color: "secondary",
              variant: "outline",
              size: "xs",
              attrs: { "data-testid": "ask-agent-connect-runtime-btn" },
              onClick: ConnectedRuntimesSectionMessage.ClickedAskAgentConnect(),
              children: "Ask agent to connect a runtime →"
            })
          )
        ),

        model.error !== null
          ? Alert(h, {
              color: "danger",
              variant: "soft",
              description: model.error,
              attrs: { "data-testid": "connected-runtimes-error" }
            })
          : null,

        model.notice !== null
          ? Alert(h, {
              color: "success",
              variant: "soft",
              description: model.notice,
              attrs: { "data-testid": "connected-runtimes-notice" }
            })
          : null,

        loading && customRuntimes.length === 0
          ? Item(h, { variant: "muted" }).children(
              ItemContent(h, [
                h.span
                  .class("inline-flex items-center gap-2 text-xs text-tertiary")
                  .children(LoadingIndicator(h, { size: 12 }), h.span("Loading connected runtimes…"))
              ])
            )
          : customRuntimes.length === 0
            ? Item(h, { variant: "muted" })
                .attrs({ "data-testid": "connected-runtimes-empty" })
                .children(
                  ItemContent(h, [
                    h.span
                      .class("text-xs text-secondary")
                      .children(
                        "No ACP or remote runtimes connected yet. Ask your agent in chat to connect Grok Build, Hermes, OpenClaw, Muse, or Devin."
                      )
                  ])
                )
            : h.div
                .attrs({ "data-testid": "connected-runtimes-list" })
                .class("flex flex-col gap-1.5")
                .children(
                  ...customRuntimes.map((rt) => {
                    const statusMeta = statusMetaForRuntime(rt.status)
                    const isTesting = model.testingRuntimeId === rt.runtimeId
                    const isDisconnecting = model.disconnectingRuntimeId === rt.runtimeId
                    const transportHost = `${transportLabelForRuntime(rt)} / ${hostLabelForRuntime(rt)}`
                    return Item(h, { variant: "outline" })
                      .key(`runtime-${rt.runtimeId}`)
                      .attrs({
                        "data-testid": `runtime-row-${rt.runtimeId}`,
                        "data-runtime-status": rt.status
                      })
                      .children(
                        ItemContent(h, [
                          ItemTitle(
                            h,
                            h.span
                              .class("inline-flex flex-wrap items-center gap-2 text-xs")
                              .children(
                                h.span
                                  .class("font-medium text-primary")
                                  .children(rt.displayName),
                                h.span
                                  .class("text-tertiary")
                                  .children("·"),
                                h.span
                                  .class("font-mono text-[11px] text-secondary")
                                  .children(transportHost),
                                h.span
                                  .class("text-tertiary")
                                  .children("·"),
                                Badge(h, {
                                  color: statusMeta.color,
                                  variant: "soft",
                                  size: "sm",
                                  children: statusMeta.label
                                })
                              )
                          )
                        ]),
                        ItemActions(h, [
                          Button(h, {
                            color: "secondary",
                            variant: "ghost",
                            size: "xs",
                            disabled: isTesting || isDisconnecting,
                            loading: isTesting,
                            attrs: { "data-testid": `runtime-test-btn-${rt.runtimeId}` },
                            onClick: ConnectedRuntimesSectionMessage.ClickedTestRuntime({
                              runtimeId: rt.runtimeId
                            }),
                            children: isTesting ? "Testing…" : "Test"
                          }),
                          Button(h, {
                            color: "secondary",
                            variant: "ghost",
                            size: "xs",
                            disabled:
                              rt.managedPolicyLocked || isTesting || isDisconnecting,
                            loading: isDisconnecting,
                            attrs: {
                              "data-testid": `runtime-disconnect-btn-${rt.runtimeId}`,
                              ...(rt.managedPolicyLocked
                                ? { title: "Locked by enterprise policy" }
                                : {})
                            },
                            onClick: ConnectedRuntimesSectionMessage.ClickedDisconnectRuntime({
                              runtimeId: rt.runtimeId
                            }),
                            children: [
                              rt.managedPolicyLocked
                                ? Icon(h, { name: "lock", size: 11 })
                                : null,
                              h.span(isDisconnecting ? "Disconnecting…" : "Disconnect")
                            ]
                          })
                        ])
                      )
                  })
                ),
        TailnetInferenceSharingCard(h, {
          key: "settings-tailnet-inference-sharing",
          props: {}
        })
      )
  }
})
