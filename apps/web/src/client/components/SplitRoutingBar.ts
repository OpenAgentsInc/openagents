// Firm reason: 6 (Approved apps/web @effect/ui component — stateful Agent Q Split Routing Brain/Tools pills integrated with Desktop IPC #14393 Wave S4).
import { Command, Subscription, UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { Effect, Queue, Schema, Stream } from "effect"
import {
  renderSplitRoutingPillsBar,
  renderStreamInterruptedFailoverBanner,
  SplitRoutingHostOptionSchema,
  type SplitRoutingHostOption
} from "@openagentsinc/ui/composer"
import { isAgentQModel, isPsionicQwen4Model } from "../app/helpers.ts"
import { invokeDesktopRpc, subscribeDesktopEvents } from "../services/DesktopBridge.ts"

const SplitRoutingStatePayloadSchema = Schema.Struct({
  ok: Schema.Boolean,
  hosts: Schema.Array(SplitRoutingHostOptionSchema),
  inferenceTarget: Schema.String,
  executionTarget: Schema.String,
  executionCwd: Schema.String,
  notice: Schema.optional(Schema.NullOr(Schema.String))
})

const SplitRoutingBarProps = Schema.Struct({
  sessionId: Schema.String,
  selectedModel: Schema.String,
  streamInterruptedHost: Schema.optional(Schema.NullOr(Schema.String))
})

const SplitRoutingBarModel = Schema.Struct({
  loaded: Schema.Boolean,
  desktopAvailable: Schema.Boolean,
  hosts: Schema.Array(SplitRoutingHostOptionSchema),
  inferenceTarget: Schema.String,
  executionTarget: Schema.String,
  executionCwd: Schema.String,
  openMenu: Schema.Literals(["none", "brain", "tools"]),
  qualifyingHostId: Schema.NullOr(Schema.String),
  notice: Schema.NullOr(Schema.String)
})

const SplitRoutingBarMessage = UiSchema.TaggedEnum({
  AutoLoad: {},
  Loaded: { payload: SplitRoutingStatePayloadSchema },
  ReceivedLiveRouting: {
    inferenceTarget: Schema.String,
    executionTarget: Schema.String,
    executionCwd: Schema.String
  },
  ToggledBrain: {},
  ToggledTools: {},
  ClickedRefresh: {},
  SelectedInference: { target: Schema.String },
  SelectedExecution: { target: Schema.String },
  ClickedQualify: { hostId: Schema.String },
  SettledQualify: {
    ok: Schema.Boolean,
    summary: Schema.String,
    hosts: Schema.Array(SplitRoutingHostOptionSchema)
  }
})
type SplitRoutingBarMessage = typeof SplitRoutingBarMessage.Type

const normalizeHostOption = (raw: unknown): SplitRoutingHostOption | null => {
  if (typeof raw !== "object" || raw === null) return null
  const r = raw as Record<string, unknown>
  const hostId = typeof r["hostId"] === "string" ? r["hostId"] : ""
  const hostLabel = typeof r["hostLabel"] === "string" ? r["hostLabel"] : hostId
  const baseUrl = typeof r["baseUrl"] === "string" ? r["baseUrl"] : ""
  if (!hostId || !baseUrl) return null
  const backend: "cuda" | "metal" | "none" =
    r["backend"] === "cuda" || r["backend"] === "metal" ? r["backend"] : "none"
  return {
    hostId,
    hostLabel,
    ...(typeof r["hostname"] === "string" ? { hostname: r["hostname"] } : {}),
    ...(typeof r["os"] === "string" ? { os: r["os"] } : {}),
    baseUrl,
    ...(typeof r["tailnetIpv4"] === "string" ? { tailnetIpv4: r["tailnetIpv4"] } : {}),
    ...(typeof r["directP2p"] === "boolean" ? { directP2p: r["directP2p"] } : {}),
    ...(typeof r["rttMs"] === "number" ? { rttMs: r["rttMs"] } : {}),
    online: r["online"] !== false,
    state: typeof r["state"] === "string" ? r["state"] : "ready",
    backend,
    ...(typeof r["gpuName"] === "string" ? { gpuName: r["gpuName"] } : {}),
    ...(typeof r["contextTokens"] === "number" ? { contextTokens: r["contextTokens"] } : {}),
    ...(typeof r["mtpReady"] === "boolean" ? { mtpReady: r["mtpReady"] } : {}),
    ...(typeof r["visionReady"] === "boolean" ? { visionReady: r["visionReady"] } : {}),
    ...(typeof r["measuredTokPerSec"] === "number"
      ? { measuredTokPerSec: r["measuredTokPerSec"] }
      : {}),
    ...(typeof r["queueDepth"] === "number" ? { queueDepth: r["queueDepth"] } : {})
  }
}

const FetchSplitHostsCommand = Command.make(
  "openagents/FetchSplitHosts",
  { args: { force: Schema.Boolean, sessionId: Schema.String }, mode: "switch" },
  ({ force, sessionId }) =>
    Effect.promise(async () => {
      try {
        const res = await invokeDesktopRpc<Record<string, unknown>>("splitRoutingListHosts", {
          force,
          conversationId: sessionId
        })
        const hosts = Array.isArray(res["hosts"])
          ? res["hosts"]
              .map(normalizeHostOption)
              .filter((x): x is SplitRoutingHostOption => x !== null)
          : []
        const routing =
          typeof res["routing"] === "object" && res["routing"] !== null
            ? (res["routing"] as Record<string, unknown>)
            : {}
        return SplitRoutingBarMessage.Loaded({
          payload: {
            ok: true,
            hosts,
            inferenceTarget: String(routing["inferenceTarget"] ?? "local"),
            executionTarget: String(routing["executionTarget"] ?? "local"),
            executionCwd: String(routing["executionCwd"] ?? "")
          }
        })
      } catch {
        return SplitRoutingBarMessage.Loaded({
          payload: {
            ok: false,
            hosts: [],
            inferenceTarget: "local",
            executionTarget: "local",
            executionCwd: ""
          }
        })
      }
    })
)

const SetSplitTargetCommand = Command.make(
  "openagents/SetSplitTarget",
  {
    args: {
      role: Schema.Literals(["inference", "execution"]),
      target: Schema.String,
      sessionId: Schema.String
    },
    mode: "queue"
  },
  ({ role, target, sessionId }) =>
    Effect.promise(async () => {
      try {
        const method =
          role === "inference" ? "splitRoutingSetInferenceTarget" : "splitRoutingSetExecutionTarget"
        const res = await invokeDesktopRpc<Record<string, unknown>>(method, {
          target,
          conversationId: sessionId
        })
        const routing =
          typeof res["routing"] === "object" && res["routing"] !== null
            ? (res["routing"] as Record<string, unknown>)
            : {}
        const listRes: Record<string, unknown> = await invokeDesktopRpc<Record<string, unknown>>(
          "splitRoutingGetState",
          {
            conversationId: sessionId
          }
        ).catch(() => ({} as Record<string, unknown>))
        const hosts = Array.isArray(listRes["hosts"])
          ? listRes["hosts"]
              .map(normalizeHostOption)
              .filter((x): x is SplitRoutingHostOption => x !== null)
          : []
        return SplitRoutingBarMessage.Loaded({
          payload: {
            ok: true,
            hosts,
            inferenceTarget: String(routing["inferenceTarget"] ?? "local"),
            executionTarget: String(routing["executionTarget"] ?? "local"),
            executionCwd: String(routing["executionCwd"] ?? ""),
            notice: null
          }
        })
      } catch (err) {
        return SplitRoutingBarMessage.Loaded({
          payload: {
            ok: false,
            hosts: [],
            inferenceTarget: "local",
            executionTarget: "local",
            executionCwd: "",
            notice: err instanceof Error ? err.message : String(err)
          }
        })
      }
    })
)

const QualifySplitHostCommand = Command.make(
  "openagents/QualifySplitHost",
  { args: { hostId: Schema.String }, mode: "queue" },
  ({ hostId }) =>
    Effect.promise(async () => {
      try {
        const res = await invokeDesktopRpc<Record<string, unknown>>("splitRoutingQualifyHost", {
          hostId
        })
        const hosts = Array.isArray(res["hosts"])
          ? res["hosts"]
              .map(normalizeHostOption)
              .filter((x): x is SplitRoutingHostOption => x !== null)
          : []
        const rtt = typeof res["rttMs"] === "number" ? `${res["rttMs"].toFixed(1)} ms RTT` : ""
        const tps =
          typeof res["tokPerSec"] === "number" && res["tokPerSec"] > 0
            ? `${res["tokPerSec"].toFixed(1)} tok/s`
            : ""
        const details = [rtt, tps].filter(Boolean).join(" · ")
        return SplitRoutingBarMessage.SettledQualify({
          ok: res["ok"] !== false,
          summary:
            res["ok"] !== false
              ? `Qualified ${String(res["hostLabel"] ?? hostId)}${details ? ` (${details})` : ""}`
              : String(res["error"] ?? "Qualification failed"),
          hosts
        })
      } catch (err) {
        return SplitRoutingBarMessage.SettledQualify({
          ok: false,
          summary: err instanceof Error ? err.message : String(err),
          hosts: []
        })
      }
    })
)

const autoLoadSplitHostsSub = Subscription.make(
  "openagents/SplitRoutingBarAutoLoad",
  Stream.callback<SplitRoutingBarMessage>((queue) =>
    Effect.sync(() => {
      Queue.offerUnsafe(queue, SplitRoutingBarMessage.AutoLoad())
    })
  )
)

const liveRoutingEventsSub = Subscription.make(
  "openagents/SplitRoutingLiveEvents",
  Stream.callback<SplitRoutingBarMessage>((queue) =>
    Effect.acquireRelease(
      Effect.sync(() =>
        subscribeDesktopEvents((ev) => {
          const rec =
            typeof ev.payload === "object" && ev.payload !== null
              ? (ev.payload as Record<string, unknown>)
              : null
          if (!rec || rec["kind"] !== "split_routing") return
          const routing =
            typeof rec["routing"] === "object" && rec["routing"] !== null
              ? (rec["routing"] as Record<string, unknown>)
              : null
          if (!routing) return
          Queue.offerUnsafe(
            queue,
            SplitRoutingBarMessage.ReceivedLiveRouting({
              inferenceTarget: String(routing["inferenceTarget"] ?? "local"),
              executionTarget: String(routing["executionTarget"] ?? "local"),
              executionCwd: String(routing["executionCwd"] ?? "")
            })
          )
        })
      ),
      (unsub) => Effect.sync(() => unsub())
    )
  )
)

const isSplitRoutingEligibleModel = (modelId: string): boolean =>
  isAgentQModel(modelId) || isPsionicQwen4Model(modelId)

export const SplitRoutingBar = Html.component({
  name: "SplitRoutingBar",
  props: SplitRoutingBarProps,
  model: SplitRoutingBarModel,
  message: SplitRoutingBarMessage,
  restore: (model) => ({
    ...model,
    loaded: false,
    openMenu: "none" as const,
    qualifyingHostId: null,
    notice: null
  })
}).make({
  init: () => ({
    loaded: false,
    desktopAvailable: false,
    hosts: [],
    inferenceTarget: "local",
    executionTarget: "local",
    executionCwd: "",
    openMenu: "none" as const,
    qualifyingHostId: null,
    notice: null
  }),
  subscriptions: ({ model }) =>
    model.loaded ? [liveRoutingEventsSub] : [autoLoadSplitHostsSub, liveRoutingEventsSub],
  update: {
    AutoLoad: ($) =>
      $.evolve({ loaded: true }).run(
        FetchSplitHostsCommand.make({ force: false, sessionId: $.props.sessionId })
      ),
    Loaded: ($, { payload }) =>
      $.evolve({
        desktopAvailable: payload.ok,
        hosts: payload.ok ? payload.hosts : $.model.hosts,
        inferenceTarget: payload.ok ? payload.inferenceTarget : $.model.inferenceTarget,
        executionTarget: payload.ok ? payload.executionTarget : $.model.executionTarget,
        executionCwd: payload.ok ? payload.executionCwd : $.model.executionCwd,
        notice: payload.notice ?? null
      }),
    ReceivedLiveRouting: ($, { inferenceTarget, executionTarget, executionCwd }) => {
      const next = $.evolve({
        desktopAvailable: true,
        inferenceTarget,
        executionTarget,
        executionCwd
      })
      return $.model.hosts.length === 0
        ? next.run(FetchSplitHostsCommand.make({ force: false, sessionId: $.props.sessionId }))
        : next
    },
    ToggledBrain: ($) =>
      $.evolve({ openMenu: $.model.openMenu === "brain" ? "none" : "brain" }),
    ToggledTools: ($) =>
      $.evolve({ openMenu: $.model.openMenu === "tools" ? "none" : "tools" }),
    ClickedRefresh: ($) =>
      $.evolve({ notice: null }).run(
        FetchSplitHostsCommand.make({ force: true, sessionId: $.props.sessionId })
      ),
    SelectedInference: ($, { target }) =>
      $.evolve({ inferenceTarget: target, openMenu: "none" }).run(
        SetSplitTargetCommand.make({
          role: "inference",
          target,
          sessionId: $.props.sessionId
        })
      ),
    SelectedExecution: ($, { target }) =>
      $.evolve({ executionTarget: target, openMenu: "none" }).run(
        SetSplitTargetCommand.make({
          role: "execution",
          target,
          sessionId: $.props.sessionId
        })
      ),
    ClickedQualify: ($, { hostId }) =>
      $.evolve({ qualifyingHostId: hostId }).run(QualifySplitHostCommand.make({ hostId })),
    SettledQualify: ($, { summary, hosts }) =>
      $.evolve({
        qualifyingHostId: null,
        notice: summary,
        ...(hosts.length > 0 ? { hosts } : {})
      })
  },
  view: (h, model) => {
    const props = h.props
    const showBar =
      model.desktopAvailable &&
      isSplitRoutingEligibleModel(props.selectedModel) &&
      (model.hosts.length > 0 ||
        model.inferenceTarget !== "local" ||
        model.executionTarget !== "local")

    return h.div.children(
      props.streamInterruptedHost
        ? renderStreamInterruptedFailoverBanner(h, {
            hostLabel: props.streamInterruptedHost,
            onRetryRemote: SplitRoutingBarMessage.SelectedInference({
              target: props.streamInterruptedHost
            }),
            onSwitchToLocal: SplitRoutingBarMessage.SelectedInference({ target: "local" })
          })
        : null,
      renderSplitRoutingPillsBar(h, {
        visible: showBar,
        inferenceTarget: model.inferenceTarget,
        executionTarget: model.executionTarget,
        executionCwd: model.executionCwd,
        hosts: model.hosts,
        openMenu: model.openMenu,
        qualifyingHostId: model.qualifyingHostId,
        onToggleBrain: SplitRoutingBarMessage.ToggledBrain(),
        onToggleTools: SplitRoutingBarMessage.ToggledTools(),
        onRefreshHosts: SplitRoutingBarMessage.ClickedRefresh(),
        onSelectInference: (target) => SplitRoutingBarMessage.SelectedInference({ target }),
        onSelectExecution: (target) => SplitRoutingBarMessage.SelectedExecution({ target }),
        onQualifyHost: (hostId) => SplitRoutingBarMessage.ClickedQualify({ hostId })
      }),
      model.notice
        ? h.div
            .attrs({ "data-testid": "split-routing-notice" })
            .class("mb-1 px-1 font-mono text-[10px] text-secondary")
            .children(model.notice)
        : null
    )
  }
})
