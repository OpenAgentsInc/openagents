// Firm reason: 6 (Approved apps/web @effect/ui component — Settings Tailscale Agent Q Inference Sharing, idle unload, policy controls & Linux GPU setup drawer #14393 Wave S4; Darklit section with one row per host and an Advanced fold #14432).
import { Command, Subscription, UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { Effect, Queue, Schema, Stream } from "effect"
import {
  formatSplitHostReadiness,
  SplitRoutingHostOptionSchema,
  type SplitRoutingHostOption
} from "@openagentsinc/ui/composer"
import { Icon } from "@openagentsinc/ui/icons"
import {
  Button,
  MoreMenu,
  type RingGlyphOptions,
  RowList,
  SegmentedControl,
  Switch
} from "@openagentsinc/ui/primitives"
import {
  SettingsFold,
  SettingsNote,
  SettingsRow,
  SettingsSection,
  toggleSettingsAdvanced
} from "@openagentsinc/ui/workbench"
import { invokeDesktopRpc } from "../services/DesktopBridge.ts"
import { SettingsRowAction } from "../settings/settingsSections.ts"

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
  notice: Schema.NullOr(Schema.String),
  /** Open Advanced folds, by id. */
  advancedOpen: Schema.Array(Schema.String)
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
  SettledQualify: { summary: Schema.String },
  ToggledAdvanced: { id: Schema.String, open: Schema.Boolean }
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
            notice: "Saved."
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

const SHARE_LABEL = "Share over Tailscale"
const FOLD_ID = "tailnet-sharing"
const FOLD_DOM_ID = "settings-fold-tailnet-sharing"

const IDLE_UNLOAD_ITEMS = [
  { value: "5", label: "5m" },
  { value: "15", label: "15m" },
  { value: "30", label: "30m" },
  { value: "0", label: "Never" }
]

const EGRESS_ITEMS = [
  { value: "scrub_secrets", label: "Scrub" },
  { value: "raw_owner_only", label: "Send as is" }
]

/** The middle choice names this machine: a Mac, or a computer. */
const failoverItems = () => {
  const mac =
    typeof document === "undefined" ||
    document.documentElement.getAttribute("data-desktop-os") === "macos"
  return [
    { value: "ask", label: "Ask" },
    { value: "fallback_local", label: `Use this ${mac ? "Mac" : "computer"}` },
    { value: "fail_closed", label: "Stop" }
  ]
}

/** The host's state as a ring: green ready, working while it starts or tests. */
const hostRing = (
  host: SplitRoutingHostOption,
  r: ReturnType<typeof formatSplitHostReadiness>,
  testing: boolean
): RingGlyphOptions =>
  testing || (host.online && host.state === "starting")
    ? { state: "working", label: testing ? "Testing" : r.label, decorative: false }
    : r.color === "success"
      ? { state: "semantic", tone: "ok", label: r.label, decorative: false }
      : r.color === "warning"
        ? { state: "semantic", tone: "warn", label: r.label, decorative: false }
        : r.color === "danger"
          ? { state: "semantic", tone: "alert", label: r.label, decorative: false }
          : { label: r.label, decorative: false }

/** GPU, backend, context and round trip: the technical line for the fold. */
const hostDetail = (host: SplitRoutingHostOption): string | undefined => {
  const parts: Array<string> = []
  if (host.gpuName) parts.push(host.gpuName)
  if (host.backend !== "none") parts.push(host.backend.toUpperCase())
  if (host.contextTokens) parts.push(`${Math.round(host.contextTokens / 1024)}K ctx`)
  if (host.rttMs !== undefined) parts.push(`${host.rttMs} ms`)
  if (host.tailnetIpv4) parts.push(host.tailnetIpv4)
  return parts.length > 0 ? parts.join(" · ") : undefined
}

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
  props: Schema.Struct({
    /** True inside another settings group: no heading of its own. */
    embedded: Schema.optional(Schema.Boolean)
  }),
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
    notice: null,
    advancedOpen: []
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
      return $.evolve({ copiedSetupCmd: true, notice: "Copied." })
    },
    ClickedRefreshHosts: ($) =>
      $.evolve({ notice: null }).run(LoadShareSettingsCommand.make({ force: true })),
    ClickedQualifyHost: ($, { hostId }) =>
      $.evolve({ qualifyingHostId: hostId }).run(QualifySettingsHostCommand.make({ hostId })),
    ClickedRevokeHost: ($, { hostId }) =>
      $.evolve({ qualifyingHostId: hostId }).run(RevokeSettingsHostCommand.make({ hostId })),
    SettledQualify: ($, { summary }) => $.evolve({ qualifyingHostId: null, notice: summary }),
    ToggledAdvanced: ($, { id, open }) =>
      $.evolve({ advancedOpen: toggleSettingsAdvanced($.model.advancedOpen, id, open) })
  },
  view: (h, model) => {
    const props = h.props
    if (!model.desktopAvailable) return h.div.class("hidden")
    const open = model.advancedOpen.includes(FOLD_ID)
    const hostMenu = (host: SplitRoutingHostOption) =>
      MoreMenu<TailnetShareMessage>(h, {
        key: `settings-host-menu-${host.hostId}`,
        label: "More",
        align: "end",
        disabled: model.qualifyingHostId === host.hostId,
        testId: `settings-host-menu-${host.hostLabel}`,
        items: [
          {
            value: "revoke",
            label: "Revoke",
            danger: true,
            testId: `settings-revoke-host-${host.hostLabel}`
          }
        ],
        onPick: () => TailnetShareMessage.ClickedRevokeHost({ hostId: host.hostId })
      })
    /** A row with a label and a segmented value. */
    const choiceRow = (options: {
      readonly key: string
      readonly label: string
      readonly value: string
      readonly items: ReadonlyArray<{ readonly value: string; readonly label: string }>
      readonly testId: string
      readonly onChange: (value: string) => TailnetShareMessage
    }) =>
      SettingsRow(h, {
        key: options.key,
        label: options.label,
        control: SegmentedControl(h, {
          key: options.testId,
          value: options.value,
          options: options.items,
          size: "sm",
          ariaLabel: options.label,
          testId: options.testId,
          onChange: options.onChange
        })
      })
    // One row at rest. The row opens the rest.
    const block = h.div
      .class("oa-settings-foldrow")
      .attrs({ "data-testid": "tailnet-sharing-advanced" })
      .children(
        RowList(h, {
          label: SHARE_LABEL,
          children: [
            SettingsRow(h, {
              key: "tailnet-share",
              icon: "shield",
              pair: { primary: SHARE_LABEL },
              hint: {
                id: "tailnet-share-hint",
                name: "Sharing",
                sentence: "Your Tailscale devices can use this computer's local models."
              },
              expanded: open,
              controls: FOLD_DOM_ID,
              onSelect: TailnetShareMessage.ToggledAdvanced({ id: FOLD_ID, open: !open }),
              mainTestId: "tailnet-sharing-row",
              control: Switch(h, {
                checked: model.shareInferenceOverTailnet,
                ariaLabel: SHARE_LABEL,
                testId: "tailnet-share-toggle-btn",
                onCheckedChange: () => TailnetShareMessage.ToggledShare()
              })
            })
          ]
        }),
        SettingsFold(h, {
          id: FOLD_DOM_ID,
          open,
          label: SHARE_LABEL,
          rows: [
            ...model.hosts.map((host) => {
              const r = formatSplitHostReadiness(host)
              const testing = model.qualifyingHostId === host.hostId
              return SettingsRow(h, {
                key: `settings-ts-host-${host.hostId}`,
                ring: hostRing(host, r, testing),
                pair: {
                  primary: host.hostLabel,
                  muted: r.color === "success" ? hostDetail(host) : r.label
                },
                testId: `settings-ts-host-${host.hostLabel}`,
                control: h.span.class("oa-settings-value").children(
                  SettingsRowAction(h, {
                    label: testing ? "Testing…" : "Test",
                    disabled: testing,
                    onClick: TailnetShareMessage.ClickedQualifyHost({ hostId: host.hostId }),
                    testId: `settings-qualify-host-${host.hostLabel}`
                  }),
                  hostMenu(host)
                )
              })
            }),
            SettingsRow(h, {
              key: "tailnet-scan",
              label: "Find hosts",
              control: SettingsRowAction(h, {
                label: "Scan",
                onClick: TailnetShareMessage.ClickedRefreshHosts(),
                testId: "tailnet-hosts-refresh-btn"
              })
            }),
            choiceRow({
              key: "tailnet-idle-unload",
              label: "Unload after",
              value: String(model.idleUnloadMin),
              items: IDLE_UNLOAD_ITEMS,
              testId: "tailnet-idle-unload-select",
              onChange: (value) => TailnetShareMessage.SelectedIdleUnload({ minutes: Number(value) })
            }),
            choiceRow({
              key: "tailnet-egress",
              label: "Secrets",
              value: model.secretEgressPolicy,
              items: EGRESS_ITEMS,
              testId: "tailnet-egress-select",
              onChange: (value) =>
                TailnetShareMessage.SelectedSecretPolicy({
                  policy: value === "raw_owner_only" ? "raw_owner_only" : "scrub_secrets"
                })
            }),
            choiceRow({
              key: "tailnet-failover",
              label: "If the host drops",
              value: model.failoverPolicy,
              items: failoverItems(),
              testId: "tailnet-failover-select",
              onChange: (value) =>
                TailnetShareMessage.SelectedFailoverPolicy({
                  policy: value === "fallback_local" || value === "fail_closed" ? value : "ask"
                })
            }),
            SettingsRow(h, {
              key: "tailnet-linux-setup",
              label: "Add a Linux GPU box",
              control: SettingsRowAction(h, {
                label: model.setupDrawerOpen ? "Hide" : "Show command",
                onClick: TailnetShareMessage.ToggledSetupDrawer(),
                testId: "linux-gpu-setup-toggle"
              })
            })
          ],
          children: [
            model.setupDrawerOpen
              ? h.div
                  .class("oa-settings-value")
                  .attrs({ "data-testid": "linux-gpu-setup-drawer" })
                  .children(
                    h.code.class("min-w-0 flex-1 truncate font-mono").children(LINUX_SETUP_CMD),
                    Button(h, {
                      color: "secondary",
                      variant: "ghost",
                      size: "xs",
                      attrs: { "data-testid": "copy-linux-setup-btn" },
                      onClick: TailnetShareMessage.ClickedCopySetup(),
                      children: [
                        Icon(h, { name: model.copiedSetupCmd ? "check" : "copy", size: 14 }),
                        h.span(model.copiedSetupCmd ? "Copied" : "Copy")
                      ]
                    })
                  )
              : null,
            model.notice ? SettingsNote(h, { text: model.notice }) : null
          ]
        })
      )
    // Inside another group, such as Local models, it is that group's last row.
    if (props.embedded === true) {
      return h.div
        .attrs({ "data-testid": "tailnet-inference-sharing-card" })
        .children(block)
    }
    return SettingsSection(h, {
      title: "Sharing",
      testId: "tailnet-inference-sharing-card",
      rows: [],
      after: [block]
    })
  }
})
