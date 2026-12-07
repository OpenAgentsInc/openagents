// Firm reason: 6 (Approved apps/web @effect/ui component — Settings Tailscale Agent Q Inference Sharing, idle unload, policy controls & Linux GPU setup drawer #14393 Wave S4).
import { Command, Subscription, UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { Effect, Queue, Schema, Stream } from "effect"
import {
  formatSplitHostReadiness,
  SplitRoutingHostOptionSchema,
  type SplitRoutingHostOption
} from "@openagentsinc/ui/composer"
import { Icon } from "@openagentsinc/ui/icons"
import { Badge, Button } from "@openagentsinc/ui/primitives"
import { invokeDesktopRpc } from "../services/DesktopBridge.ts"

const LINUX_SETUP_CMD =
  "curl -fsSL https://openagents.com/install-host.sh | bash -s -- --with-psionic-cuda"

const ShareStatePayloadSchema = Schema.Struct({
  ok: Schema.Boolean,
  shareInferenceOverTailnet: Schema.Boolean,
  idleUnloadMin: Schema.Number,
  secretEgressPolicy: Schema.Literals(["scrub_secrets", "raw_owner_only"]),
  failoverPolicy: Schema.Literals(["ask", "fallback_local", "fail_closed"]),
  hosts: Schema.Array(SplitRoutingHostOptionSchema),
  notice: Schema.optional(Schema.NullOr(Schema.String))
})

const TailnetShareModel = Schema.Struct({
  loaded: Schema.Boolean,
  desktopAvailable: Schema.Boolean,
  shareInferenceOverTailnet: Schema.Boolean,
  idleUnloadMin: Schema.Number,
  secretEgressPolicy: Schema.Literals(["scrub_secrets", "raw_owner_only"]),
  failoverPolicy: Schema.Literals(["ask", "fallback_local", "fail_closed"]),
  hosts: Schema.Array(SplitRoutingHostOptionSchema),
  setupDrawerOpen: Schema.Boolean,
  copiedSetupCmd: Schema.Boolean,
  qualifyingHostId: Schema.NullOr(Schema.String),
  notice: Schema.NullOr(Schema.String)
})

const TailnetShareMessage = UiSchema.TaggedEnum({
  AutoLoad: {},
  Loaded: { payload: ShareStatePayloadSchema },
  ToggledShare: {},
  SelectedIdleUnload: { minutes: Schema.Number },
  SelectedSecretPolicy: { policy: Schema.Literals(["scrub_secrets", "raw_owner_only"]) },
  SelectedFailoverPolicy: { policy: Schema.Literals(["ask", "fallback_local", "fail_closed"]) },
  ToggledSetupDrawer: {},
  ClickedCopySetup: {},
  ClickedRefreshHosts: {},
  ClickedQualifyHost: { hostId: Schema.String },
  ClickedRevokeHost: { hostId: Schema.String },
  SettledQualify: { summary: Schema.String }
})
type TailnetShareMessage = typeof TailnetShareMessage.Type

const parseHostList = (raw: unknown): Array<SplitRoutingHostOption> => {
  if (!Array.isArray(raw)) return []
  const out: Array<SplitRoutingHostOption> = []
  for (const item of raw) {
    if (typeof item !== "object" || item === null) continue
    const r = item as Record<string, unknown>
    if (typeof r["hostId"] !== "string" || typeof r["baseUrl"] !== "string") continue
    const backend: "cuda" | "metal" | "none" =
      r["backend"] === "cuda" || r["backend"] === "metal" ? r["backend"] : "none"
    out.push({
      hostId: r["hostId"],
      hostLabel: typeof r["hostLabel"] === "string" ? r["hostLabel"] : r["hostId"],
      baseUrl: r["baseUrl"],
      ...(typeof r["tailnetIpv4"] === "string" ? { tailnetIpv4: r["tailnetIpv4"] } : {}),
      ...(typeof r["directP2p"] === "boolean" ? { directP2p: r["directP2p"] } : {}),
      ...(typeof r["rttMs"] === "number" ? { rttMs: r["rttMs"] } : {}),
      online: r["online"] !== false,
      state: typeof r["state"] === "string" ? r["state"] : "ready",
      backend,
      ...(typeof r["gpuName"] === "string" ? { gpuName: r["gpuName"] } : {}),
      ...(typeof r["contextTokens"] === "number" ? { contextTokens: r["contextTokens"] } : {}),
      ...(typeof r["measuredTokPerSec"] === "number"
        ? { measuredTokPerSec: r["measuredTokPerSec"] }
        : {}),
      ...(typeof r["queueDepth"] === "number" ? { queueDepth: r["queueDepth"] } : {})
    })
  }
  return out
}

const LoadShareSettingsCommand = Command.make(
  "openagents/LoadTailnetShareSettings",
  { args: { force: Schema.Boolean }, mode: "switch" },
  ({ force }) =>
    Effect.promise(async () => {
      try {
        const res = await invokeDesktopRpc<Record<string, unknown>>("splitRoutingListHosts", {
          force
        })
        const routing =
          typeof res["routing"] === "object" && res["routing"] !== null
            ? (res["routing"] as Record<string, unknown>)
            : {}
        return TailnetShareMessage.Loaded({
          payload: {
            ok: true,
            shareInferenceOverTailnet: routing["shareInferenceOverTailnet"] === true,
            idleUnloadMin:
              typeof routing["idleUnloadMin"] === "number" ? routing["idleUnloadMin"] : 15,
            secretEgressPolicy:
              routing["secretEgressPolicy"] === "raw_owner_only"
                ? ("raw_owner_only" as const)
                : ("scrub_secrets" as const),
            failoverPolicy:
              routing["failoverPolicy"] === "fallback_local" ||
              routing["failoverPolicy"] === "fail_closed"
                ? (routing["failoverPolicy"] as "fallback_local" | "fail_closed")
                : ("ask" as const),
            hosts: parseHostList(res["hosts"])
          }
        })
      } catch {
        return TailnetShareMessage.Loaded({
          payload: {
            ok: false,
            shareInferenceOverTailnet: false,
            idleUnloadMin: 15,
            secretEgressPolicy: "scrub_secrets" as const,
            failoverPolicy: "ask" as const,
            hosts: []
          }
        })
      }
    })
)

const UpdateShareSettingsCommand = Command.make(
  "openagents/UpdateTailnetShareSettings",
  {
    args: {
      shareInferenceOverTailnet: Schema.Boolean,
      idleUnloadMin: Schema.Number,
      secretEgressPolicy: Schema.Literals(["scrub_secrets", "raw_owner_only"]),
      failoverPolicy: Schema.Literals(["ask", "fallback_local", "fail_closed"])
    },
    mode: "queue"
  },
  (args) =>
    Effect.promise(async () => {
      try {
        await invokeDesktopRpc("splitRoutingUpdateShareSettings", {
          shareInferenceOverTailnet: args.shareInferenceOverTailnet,
          idleUnloadMin: args.idleUnloadMin,
          secretEgressPolicy: args.secretEgressPolicy,
          failoverPolicy: args.failoverPolicy
        })
        const res = await invokeDesktopRpc<Record<string, unknown>>("splitRoutingGetState", {})
        return TailnetShareMessage.Loaded({
          payload: {
            ok: true,
            ...args,
            hosts: parseHostList(res["hosts"]),
            notice: "Saved Tailscale inference sharing settings."
          }
        })
      } catch (err) {
        return TailnetShareMessage.Loaded({
          payload: {
            ok: false,
            ...args,
            hosts: [],
            notice: err instanceof Error ? err.message : String(err)
          }
        })
      }
    })
)

const QualifySettingsHostCommand = Command.make(
  "openagents/QualifySettingsHost",
  { args: { hostId: Schema.String }, mode: "queue" },
  ({ hostId }) =>
    Effect.promise(async () => {
      try {
        const res = await invokeDesktopRpc<Record<string, unknown>>("splitRoutingQualifyHost", {
          hostId
        })
        const summary =
          res["ok"] !== false
            ? `Qualified ${String(res["hostLabel"] ?? hostId)} (${String(res["rttMs"] ?? "-")} ms RTT)`
            : String(res["error"] ?? "Qualification failed")
        return TailnetShareMessage.SettledQualify({ summary })
      } catch (err) {
        return TailnetShareMessage.SettledQualify({
          summary: err instanceof Error ? err.message : String(err)
        })
      }
    })
)

const RevokeSettingsHostCommand = Command.make(
  "openagents/RevokeSettingsHost",
  { args: { hostId: Schema.String }, mode: "queue" },
  ({ hostId }) =>
    Effect.promise(async () => {
      try {
        const res = await invokeDesktopRpc<Record<string, unknown>>("splitRoutingRevokeHost", {
          hostId
        })
        return TailnetShareMessage.SettledQualify({
          summary: `Revoked cached grant for ${String(res["revoked"] ?? hostId)}.`
        })
      } catch (err) {
        return TailnetShareMessage.SettledQualify({
          summary: err instanceof Error ? err.message : String(err)
        })
      }
    })
)

const autoLoadSub = Subscription.make(
  "openagents/TailnetShareAutoLoad",
  Stream.callback<TailnetShareMessage>((queue) =>
    Effect.sync(() => {
      Queue.offerUnsafe(queue, TailnetShareMessage.AutoLoad())
    })
  )
)

export const TailnetInferenceSharingCard = Html.component({
  name: "TailnetInferenceSharingCard",
  props: Schema.Struct({}),
  model: TailnetShareModel,
  message: TailnetShareMessage,
  restore: (model) => ({
    ...model,
    loaded: false,
    qualifyingHostId: null,
    notice: null
  })
}).make({
  init: () => ({
    loaded: false,
    desktopAvailable: false,
    shareInferenceOverTailnet: false,
    idleUnloadMin: 15,
    secretEgressPolicy: "scrub_secrets" as const,
    failoverPolicy: "ask" as const,
    hosts: [],
    setupDrawerOpen: false,
    copiedSetupCmd: false,
    qualifyingHostId: null,
    notice: null
  }),
  subscriptions: ({ model }) => (model.loaded ? [] : [autoLoadSub]),
  update: {
    AutoLoad: ($) =>
      $.evolve({ loaded: true }).run(LoadShareSettingsCommand.make({ force: false })),
    Loaded: ($, { payload }) =>
      $.evolve({
        desktopAvailable: payload.ok,
        shareInferenceOverTailnet: payload.shareInferenceOverTailnet,
        idleUnloadMin: payload.idleUnloadMin,
        secretEgressPolicy: payload.secretEgressPolicy,
        failoverPolicy: payload.failoverPolicy,
        hosts: payload.ok ? payload.hosts : $.model.hosts,
        notice: payload.notice ?? null
      }),
    ToggledShare: ($) => {
      const nextShare = !$.model.shareInferenceOverTailnet
      return $.evolve({ shareInferenceOverTailnet: nextShare }).run(
        UpdateShareSettingsCommand.make({
          shareInferenceOverTailnet: nextShare,
          idleUnloadMin: $.model.idleUnloadMin,
          secretEgressPolicy: $.model.secretEgressPolicy,
          failoverPolicy: $.model.failoverPolicy
        })
      )
    },
    SelectedIdleUnload: ($, { minutes }) =>
      $.evolve({ idleUnloadMin: minutes }).run(
        UpdateShareSettingsCommand.make({
          shareInferenceOverTailnet: $.model.shareInferenceOverTailnet,
          idleUnloadMin: minutes,
          secretEgressPolicy: $.model.secretEgressPolicy,
          failoverPolicy: $.model.failoverPolicy
        })
      ),
    SelectedSecretPolicy: ($, { policy }) =>
      $.evolve({ secretEgressPolicy: policy }).run(
        UpdateShareSettingsCommand.make({
          shareInferenceOverTailnet: $.model.shareInferenceOverTailnet,
          idleUnloadMin: $.model.idleUnloadMin,
          secretEgressPolicy: policy,
          failoverPolicy: $.model.failoverPolicy
        })
      ),
    SelectedFailoverPolicy: ($, { policy }) =>
      $.evolve({ failoverPolicy: policy }).run(
        UpdateShareSettingsCommand.make({
          shareInferenceOverTailnet: $.model.shareInferenceOverTailnet,
          idleUnloadMin: $.model.idleUnloadMin,
          secretEgressPolicy: $.model.secretEgressPolicy,
          failoverPolicy: policy
        })
      ),
    ToggledSetupDrawer: ($) => $.evolve({ setupDrawerOpen: !$.model.setupDrawerOpen }),
    ClickedCopySetup: ($) => {
      if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
        void navigator.clipboard.writeText(LINUX_SETUP_CMD).catch(() => undefined)
      }
      return $.evolve({ copiedSetupCmd: true, notice: "Copied Linux CUDA host setup command." })
    },
    ClickedRefreshHosts: ($) =>
      $.evolve({ notice: null }).run(LoadShareSettingsCommand.make({ force: true })),
    ClickedQualifyHost: ($, { hostId }) =>
      $.evolve({ qualifyingHostId: hostId }).run(QualifySettingsHostCommand.make({ hostId })),
    ClickedRevokeHost: ($, { hostId }) =>
      $.evolve({ qualifyingHostId: hostId }).run(RevokeSettingsHostCommand.make({ hostId })),
    SettledQualify: ($, { summary }) => $.evolve({ qualifyingHostId: null, notice: summary })
  },
  view: (h, model) => {
    if (!model.desktopAvailable) return h.div.class("hidden")
    return h.div
      .attrs({ "data-testid": "tailnet-inference-sharing-card" })
      .class("mt-4 rounded-lg border border-default bg-surface p-3 flex flex-col gap-3 text-xs")
      .children(
        h.div
          .class("flex flex-wrap items-center justify-between gap-2")
          .children(
            h.div
              .class("flex flex-col gap-0.5")
              .children(
                h.div
                  .class("flex items-center gap-1.5 font-medium text-primary")
                  .children(
                    Icon(h, { name: "shield", size: 13 }),
                    h.span("Agent Q Split Inference & Tailscale Sharing"),
                    Badge(h, { color: "success", variant: "soft", size: "sm", children: "$0.00" })
                  ),
                h.span
                  .class("text-[11px] text-tertiary")
                  .children(
                    "Stream Qwen4 inference from your Tailscale GPU hosts while keeping tools in your chosen repo."
                  )
              ),
            h.div
              .class("flex items-center gap-1.5")
              .children(
                Button(h, {
                  color: model.shareInferenceOverTailnet ? "primary" : "secondary",
                  variant: "soft",
                  size: "xs",
                  attrs: {
                    "data-testid": "tailnet-share-toggle-btn",
                    "aria-pressed": model.shareInferenceOverTailnet ? "true" : "false"
                  },
                  onClick: TailnetShareMessage.ToggledShare(),
                  children: model.shareInferenceOverTailnet
                    ? "Sharing Over Tailscale: ON"
                    : "Share Inference Over Tailscale: OFF"
                }),
                Button(h, {
                  color: "secondary",
                  variant: "ghost",
                  size: "xs",
                  attrs: { "data-testid": "tailnet-hosts-refresh-btn" },
                  onClick: TailnetShareMessage.ClickedRefreshHosts(),
                  children: [Icon(h, { name: "refresh", size: 11 }), h.span("Scan Tailnet")]
                })
              )
          ),

        // Policy selectors row
        h.div
          .class("flex flex-wrap items-center gap-3 text-[11px]")
          .children(
            h.div
              .class("flex items-center gap-1")
              .children(
                h.span.class("text-tertiary").children("Idle VRAM Unload:"),
                ...[5, 15, 30, 0].map((m) =>
                  Button(h, {
                    color: model.idleUnloadMin === m ? "primary" : "secondary",
                    variant: model.idleUnloadMin === m ? "soft" : "ghost",
                    size: "xs",
                    onClick: TailnetShareMessage.SelectedIdleUnload({ minutes: m }),
                    children: m === 0 ? "Never" : `${m}m`
                  })
                )
              ),
            h.div
              .class("flex items-center gap-1")
              .children(
                h.span.class("text-tertiary").children("Egress:"),
                Button(h, {
                  color: model.secretEgressPolicy === "scrub_secrets" ? "primary" : "secondary",
                  variant: model.secretEgressPolicy === "scrub_secrets" ? "soft" : "ghost",
                  size: "xs",
                  onClick: TailnetShareMessage.SelectedSecretPolicy({ policy: "scrub_secrets" }),
                  children: "Scrub Secrets"
                }),
                Button(h, {
                  color: model.secretEgressPolicy === "raw_owner_only" ? "primary" : "secondary",
                  variant: model.secretEgressPolicy === "raw_owner_only" ? "soft" : "ghost",
                  size: "xs",
                  onClick: TailnetShareMessage.SelectedSecretPolicy({ policy: "raw_owner_only" }),
                  children: "Raw Tailnet"
                })
              ),
            h.div
              .class("flex items-center gap-1")
              .children(
                h.span.class("text-tertiary").children("Failover:"),
                Button(h, {
                  color: model.failoverPolicy === "ask" ? "primary" : "secondary",
                  variant: model.failoverPolicy === "ask" ? "soft" : "ghost",
                  size: "xs",
                  onClick: TailnetShareMessage.SelectedFailoverPolicy({ policy: "ask" }),
                  children: "Ask"
                }),
                Button(h, {
                  color: model.failoverPolicy === "fallback_local" ? "primary" : "secondary",
                  variant: model.failoverPolicy === "fallback_local" ? "soft" : "ghost",
                  size: "xs",
                  onClick: TailnetShareMessage.SelectedFailoverPolicy({
                    policy: "fallback_local"
                  }),
                  children: "Auto Local"
                }),
                Button(h, {
                  color: model.failoverPolicy === "fail_closed" ? "primary" : "secondary",
                  variant: model.failoverPolicy === "fail_closed" ? "soft" : "ghost",
                  size: "xs",
                  onClick: TailnetShareMessage.SelectedFailoverPolicy({ policy: "fail_closed" }),
                  children: "Fail Closed"
                })
              )
          ),

        // Discovered Tailscale GPU hosts
        model.hosts.length > 0
          ? h.div
              .class("flex flex-col gap-1.5")
              .children(
                ...model.hosts.map((host) => {
                  const r = formatSplitHostReadiness(host)
                  return h.div
                    .key(`settings-ts-host-${host.hostId}`)
                    .class(
                      "flex flex-wrap items-center justify-between gap-2 rounded-md border border-subtle px-2.5 py-1.5"
                    )
                    .children(
                      h.div
                        .class("flex flex-wrap items-center gap-1.5")
                        .children(
                          h.span.class("font-medium text-primary").children(host.hostLabel),
                          Badge(h, {
                            color: r.color,
                            variant: "soft",
                            size: "sm",
                            children: r.label
                          }),
                          host.gpuName
                            ? h.span
                                .class("font-mono text-[10px] text-secondary")
                                .children(host.gpuName)
                            : null,
                          Badge(h, {
                            color: "secondary",
                            variant: "soft",
                            size: "sm",
                            children: "Infer"
                          }),
                          Badge(h, {
                            color: "secondary",
                            variant: "soft",
                            size: "sm",
                            children: "Read"
                          }),
                          Badge(h, {
                            color: "secondary",
                            variant: "soft",
                            size: "sm",
                            children: "Operate"
                          }),
                          Badge(h, {
                            color: "secondary",
                            variant: "soft",
                            size: "sm",
                            children: "Terminal"
                          })
                        ),
                      h.div
                        .class("flex items-center gap-1")
                        .children(
                          Button(h, {
                            color: "secondary",
                            variant: "ghost",
                            size: "xs",
                            disabled: model.qualifyingHostId === host.hostId,
                            attrs: { "data-testid": `settings-qualify-host-${host.hostLabel}` },
                            onClick: TailnetShareMessage.ClickedQualifyHost({ hostId: host.hostId }),
                            children:
                              model.qualifyingHostId === host.hostId ? "Testing…" : "Test & Qualify"
                          }),
                          Button(h, {
                            color: "danger",
                            variant: "ghost",
                            size: "xs",
                            disabled: model.qualifyingHostId === host.hostId,
                            attrs: { "data-testid": `settings-revoke-host-${host.hostLabel}` },
                            onClick: TailnetShareMessage.ClickedRevokeHost({ hostId: host.hostId }),
                            children: "Revoke"
                          })
                        )
                    )
                })
              )
          : null,

        // Headless Linux CUDA Setup Drawer
        h.div
          .class("flex flex-col gap-1.5 border-t border-subtle pt-2")
          .children(
            h.div
              .class("flex items-center justify-between")
              .children(
                h.span
                  .class("text-[11px] font-medium text-secondary")
                  .children("Add Headless Linux GPU Box"),
                Button(h, {
                  color: "secondary",
                  variant: "ghost",
                  size: "xs",
                  attrs: { "data-testid": "linux-gpu-setup-toggle" },
                  onClick: TailnetShareMessage.ToggledSetupDrawer(),
                  children: model.setupDrawerOpen ? "Hide Setup" : "Show Setup Command"
                })
              ),
            model.setupDrawerOpen
              ? h.div
                  .attrs({ "data-testid": "linux-gpu-setup-drawer" })
                  .class(
                    "flex items-center justify-between gap-2 rounded-md border border-subtle bg-canvas px-2.5 py-2"
                  )
                  .children(
                    h.code
                      .class("truncate font-mono text-[11px] text-primary")
                      .children(LINUX_SETUP_CMD),
                    Button(h, {
                      color: "secondary",
                      variant: "soft",
                      size: "xs",
                      attrs: { "data-testid": "copy-linux-setup-btn" },
                      onClick: TailnetShareMessage.ClickedCopySetup(),
                      children: [
                        Icon(h, { name: model.copiedSetupCmd ? "check" : "copy", size: 11 }),
                        h.span(model.copiedSetupCmd ? "Copied" : "Copy")
                      ]
                    })
                  )
              : null
          ),

        model.notice
          ? h.span.class("font-mono text-[10px] text-secondary").children(model.notice)
          : null
      )
  }
})
