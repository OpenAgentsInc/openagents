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
import { Icon } from "@openagentsinc/ui/icons"
import { Button, MoreMenu, type RingGlyphOptions } from "@openagentsinc/ui/primitives"
import {
  SettingsAdvanced,
  SettingsNote,
  SettingsRow,
  SettingsSection,
  toggleSettingsAdvanced
} from "@openagentsinc/ui/workbench"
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
  advancedOpen: Schema.Array(Schema.String),
  notice: Schema.NullOr(Schema.String),
  error: Schema.NullOr(Schema.String)
})

const ConnectedRuntimesSectionMessage = UiSchema.TaggedEnum({
  AutoTriggeredRefresh: {},
  SettledTestRuntime: { result: TestRuntimeAck },
  SettledDisconnectRuntime: { result: DisconnectRuntimeAck },
  ClickedConnectAntigravityCloud: {},
  ClickedAskAgentConnect: {},
  PickedRuntimeAction: { runtimeId: Schema.String, action: Schema.String },
  ToggledAdvanced: { id: Schema.String, open: Schema.Boolean }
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
      return "Desktop"
    case "remote":
      return "Remote"
    case "cloud":
      return "Cloud"
  }
}

const ringForRuntime = (status: AgentRuntimeStatus): RingGlyphOptions => {
  switch (status) {
    case "connected":
      return { state: "semantic", tone: "ok", size: 12, label: "Connected" }
    case "installing":
      return { state: "working", size: 12, label: "Installing" }
    case "auth_required":
      return { state: "semantic", tone: "warn", size: 12, label: "Needs login" }
    case "degraded":
      return { state: "semantic", tone: "warn", size: 12, label: "Degraded" }
    case "offline":
      return { state: "semantic", tone: "alert", size: 12, label: "Offline" }
    case "disabled":
      return { size: 12, label: "Disabled" }
  }
}

/**
 * The Runtimes section of Settings > Accounts. One flat row per runtime: a
 * status ring, the name, where it runs, and a `···` menu with Test and
 * Disconnect. Adding a runtime starts a chat. Transports sit in Advanced.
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
    advancedOpen: [],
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

    PickedRuntimeAction: ($, { runtimeId, action }) =>
      action === "test"
        ? $.model.testingRuntimeId !== null
          ? $.model
          : $.evolve({ testingRuntimeId: runtimeId, error: null, notice: null }).run(
            Command.map(
              TestRuntimeCommand.make({ runtimeId }),
              (result) => ConnectedRuntimesSectionMessage.SettledTestRuntime({ result })
            )
          )
        : action === "disconnect"
        ? $.model.disconnectingRuntimeId !== null
          ? $.model
          : $.evolve({ disconnectingRuntimeId: runtimeId, error: null, notice: null }).run(
            Command.map(
              DisconnectRuntimeCommand.make({ runtimeId }),
              (result) => ConnectedRuntimesSectionMessage.SettledDisconnectRuntime({ result })
            )
          )
        : $.model,

    ToggledAdvanced: ($, { id, open }) =>
      $.evolve({ advancedOpen: toggleSettingsAdvanced($.model.advancedOpen, id, open) }),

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

    const addButton = Button(h, {
      color: "secondary",
      variant: "ghost",
      size: "xs",
      attrs: {
        "data-testid": "ask-agent-connect-runtime-btn",
        "aria-label": "Add runtime"
      },
      onClick: ConnectedRuntimesSectionMessage.ClickedAskAgentConnect(),
      children: [Icon(h, { name: "plus", size: 14 })]
    })

    const rows = loading && customRuntimes.length === 0
      ? [
        SettingsRow(h, {
          key: "runtimes-loading",
          ring: { state: "working", size: 12 },
          label: "Loading"
        })
      ]
      : customRuntimes.length === 0
      ? [
        SettingsRow(h, {
          key: "runtimes-empty",
          ring: { size: 12 },
          label: "No runtimes",
          testId: "connected-runtimes-empty",
          control: addButton
        })
      ]
      : [
        ...customRuntimes.map((rt) => {
          const isTesting = model.testingRuntimeId === rt.runtimeId
          const isDisconnecting = model.disconnectingRuntimeId === rt.runtimeId
          return h.div
            .key(`runtime-${rt.runtimeId}`)
            .attrs({
              "data-testid": `runtime-row-${rt.runtimeId}`,
              "data-runtime-status": rt.status
            })
            .children(
              SettingsRow(h, {
                ring: { ...ringForRuntime(rt.status), decorative: false },
                pair: {
                  primary: rt.displayName,
                  muted: isTesting
                    ? "Testing…"
                    : isDisconnecting
                    ? "Disconnecting…"
                    : hostLabelForRuntime(rt)
                },
                control: MoreMenu(h, {
                  key: `runtime-menu-${rt.runtimeId}`,
                  label: `${rt.displayName} actions`,
                  align: "end",
                  disabled: isTesting || isDisconnecting,
                  testId: `runtime-menu-${rt.runtimeId}`,
                  items: [
                    { value: "test", label: "Test", testId: `runtime-test-btn-${rt.runtimeId}` },
                    {
                      value: "disconnect",
                      label: rt.managedPolicyLocked ? "Locked by policy" : "Disconnect",
                      danger: !rt.managedPolicyLocked,
                      disabled: rt.managedPolicyLocked,
                      testId: `runtime-disconnect-btn-${rt.runtimeId}`
                    }
                  ],
                  onPick: (action) =>
                    ConnectedRuntimesSectionMessage.PickedRuntimeAction({
                      runtimeId: rt.runtimeId,
                      action
                    })
                })
              })
            )
        }),
        SettingsRow(h, {
          key: "runtimes-add",
          icon: "plus",
          label: "Add runtime",
          onSelect: ConnectedRuntimesSectionMessage.ClickedAskAgentConnect(),
          mainTestId: "ask-agent-connect-runtime-btn"
        })
      ]

    return h.div.class("flex flex-col gap-6").children(
      SettingsSection(h, {
        title: "Runtimes",
        testId: "connected-runtimes-section",
        rows,
        after: [
          model.error !== null
            ? SettingsNote(h, {
              text: model.error,
              tone: "alert",
              testId: "connected-runtimes-error"
            })
            : null,
          model.notice !== null
            ? SettingsNote(h, { text: model.notice, testId: "connected-runtimes-notice" })
            : null,
          SettingsAdvanced(h, {
            id: "runtimes",
            openIds: model.advancedOpen,
            onToggle: (id, open) => ConnectedRuntimesSectionMessage.ToggledAdvanced({ id, open }),
            testId: "advanced-runtimes",
            rows: [
              SettingsRow(h, {
                key: "runtimes-antigravity",
                icon: "cloud",
                label: "Antigravity cloud",
                hint: {
                  id: "runtimes-hint-antigravity",
                  sentence: "Run Antigravity in cloud sandboxes with your Gemini key."
                },
                control: Button(h, {
                  color: "secondary",
                  variant: "outline",
                  size: "xs",
                  attrs: { "data-testid": "connect-antigravity-cloud-btn" },
                  onClick: ConnectedRuntimesSectionMessage.ClickedConnectAntigravityCloud(),
                  children: "Connect"
                })
              }),
              ...customRuntimes.map((rt) =>
                SettingsRow(h, {
                  key: `runtime-transport-${rt.runtimeId}`,
                  pair: { primary: rt.displayName, muted: transportLabelForRuntime(rt) }
                })
              )
            ]
          })
        ]
      }),
      TailnetInferenceSharingCard(h, {
        key: "settings-tailnet-inference-sharing",
        props: {}
      })
    )
  }
})
