import { Effect, Queue, Schema, Stream } from "effect"
import { Command, Component, Subscription, UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import {
  Button,
  InlinePair,
  RingGlyph,
  SettingsNote,
  SettingsRow,
  SettingsSection,
  Switch
} from "@openagentsinc/ui"
import { getAppIdeBridge, hasElectronIdeBridge } from "../app/bridge.ts"

const PairingRouteBadgeSchema = Schema.Struct({
  kind: Schema.String,
  label: Schema.String,
  url: Schema.String
})

const PairedMobileDeviceSchema = Schema.Struct({
  deviceId: Schema.String,
  deviceName: Schema.String,
  pairedAt: Schema.String,
  expiresAt: Schema.String
})

const DesktopMobilePairingModel = Schema.Struct({
  initialized: Schema.Boolean,
  loading: Schema.Boolean,
  refreshing: Schema.Boolean,
  revokingDeviceId: Schema.NullOr(Schema.String),
  togglingKeepAwake: Schema.Boolean,
  daemonRunning: Schema.Boolean,
  daemonPid: Schema.NullOr(Schema.Number),
  gatewayPort: Schema.NullOr(Schema.Number),
  hostName: Schema.String,
  confirmationCode: Schema.String,
  pairUri: Schema.String,
  qrViewBoxSize: Schema.Number,
  qrPathData: Schema.String,
  routes: Schema.Array(PairingRouteBadgeSchema),
  devices: Schema.Array(PairedMobileDeviceSchema),
  keepAwake: Schema.Boolean,
  error: Schema.NullOr(Schema.String)
})

const DesktopMobilePairingMessage = UiSchema.TaggedEnum({
  RequestedLoad: { refreshOffer: Schema.Boolean },
  Loaded: {
    ok: Schema.Boolean,
    daemonRunning: Schema.Boolean,
    daemonPid: Schema.NullOr(Schema.Number),
    gatewayPort: Schema.NullOr(Schema.Number),
    hostName: Schema.String,
    confirmationCode: Schema.String,
    pairUri: Schema.String,
    qrViewBoxSize: Schema.Number,
    qrPathData: Schema.String,
    routes: Schema.Array(PairingRouteBadgeSchema),
    devices: Schema.Array(PairedMobileDeviceSchema),
    keepAwake: Schema.Boolean,
    error: Schema.NullOr(Schema.String)
  },
  ClickedRefreshCode: {},
  ClickedRevokeDevice: { deviceId: Schema.String },
  RevokeSettled: {
    ok: Schema.Boolean,
    devices: Schema.Array(PairedMobileDeviceSchema),
    error: Schema.NullOr(Schema.String)
  },
  ToggledKeepAwake: { enabled: Schema.Boolean },
  KeepAwakeSettled: { keepAwake: Schema.Boolean }
})

function parsePairingResponse(
  raw: Record<string, unknown> | null | undefined
): typeof DesktopMobilePairingMessage.Type & { readonly _tag: "Loaded" } {
  if (!raw || raw["ok"] !== true) {
    const errText =
      typeof raw?.["error"] === "string" && raw["error"].trim().length > 0
        ? raw["error"].trim()
        : "Local service offline"
    return DesktopMobilePairingMessage.Loaded({
      ok: false,
      daemonRunning: false,
      daemonPid: null,
      gatewayPort: null,
      hostName: "",
      confirmationCode: "",
      pairUri: "",
      qrViewBoxSize: 0,
      qrPathData: "",
      routes: [],
      devices: [],
      keepAwake: Boolean(raw?.["keepAwake"]),
      error: errText
    })
  }

  const rawRoutes = Array.isArray(raw["routes"]) ? raw["routes"] : []
  const routes = rawRoutes
    .filter((r): r is Record<string, unknown> => typeof r === "object" && r !== null)
    .map((r) => ({
      kind: typeof r["kind"] === "string" ? r["kind"] : "lan",
      label: typeof r["label"] === "string" ? r["label"] : "Local network",
      url: typeof r["url"] === "string" ? r["url"] : ""
    }))
    .filter((r) => r.url.length > 0)

  const rawDevices = Array.isArray(raw["devices"]) ? raw["devices"] : []
  const devices = rawDevices
    .filter((d): d is Record<string, unknown> => typeof d === "object" && d !== null)
    .map((d) => ({
      deviceId: typeof d["deviceId"] === "string" ? d["deviceId"] : "",
      deviceName: typeof d["deviceName"] === "string" ? d["deviceName"] : "Mobile device",
      pairedAt: typeof d["pairedAt"] === "string" ? d["pairedAt"] : "",
      expiresAt: typeof d["expiresAt"] === "string" ? d["expiresAt"] : ""
    }))
    .filter((d) => d.deviceId.length > 0)

  return DesktopMobilePairingMessage.Loaded({
    ok: true,
    daemonRunning: raw["daemonRunning"] !== false,
    daemonPid: typeof raw["daemonPid"] === "number" ? raw["daemonPid"] : null,
    gatewayPort: typeof raw["gatewayPort"] === "number" ? raw["gatewayPort"] : null,
    hostName: typeof raw["hostName"] === "string" ? raw["hostName"] : "This computer",
    confirmationCode:
      typeof raw["confirmationCode"] === "string" ? raw["confirmationCode"] : "",
    pairUri: typeof raw["pairUri"] === "string" ? raw["pairUri"] : "",
    qrViewBoxSize: typeof raw["qrViewBoxSize"] === "number" ? raw["qrViewBoxSize"] : 0,
    qrPathData: typeof raw["qrPathData"] === "string" ? raw["qrPathData"] : "",
    routes,
    devices,
    keepAwake: raw["keepAwake"] === true,
    error: null
  })
}

const LoadMobilePairingCmd = Command.make(
  "desktop/mobile-pairing-load",
  {
    args: { refreshOffer: Schema.Boolean },
    mode: "switch",
    success: DesktopMobilePairingMessage
  },
  ({ refreshOffer }) =>
    Effect.promise(async () => {
      const bridge = getAppIdeBridge()
      if (!bridge?.invokeIde) {
        return parsePairingResponse({ ok: false, error: "Desktop runtime unavailable" })
      }
      try {
        const res = await bridge.invokeIde<Record<string, unknown>>("psionicMobilePairingState", {
          refreshOffer
        })
        return parsePairingResponse(res)
      } catch (err) {
        return parsePairingResponse({
          ok: false,
          error: err instanceof Error ? err.message : "Could not load pairing code"
        })
      }
    })
)

const RevokeMobileDeviceCmd = Command.make(
  "desktop/mobile-pairing-revoke",
  {
    args: { deviceId: Schema.String },
    mode: "switch",
    success: DesktopMobilePairingMessage
  },
  ({ deviceId }) =>
    Effect.promise(async () => {
      const bridge = getAppIdeBridge()
      if (!bridge?.invokeIde) {
        return DesktopMobilePairingMessage.RevokeSettled({
          ok: false,
          devices: [],
          error: "Desktop runtime unavailable"
        })
      }
      try {
        const res = await bridge.invokeIde<Record<string, unknown>>("psionicMobilePairingRevoke", {
          deviceId
        })
        const rawDevices = Array.isArray(res?.["devices"]) ? res["devices"] : []
        const devices = rawDevices
          .filter((d): d is Record<string, unknown> => typeof d === "object" && d !== null)
          .map((d) => ({
            deviceId: typeof d["deviceId"] === "string" ? d["deviceId"] : "",
            deviceName: typeof d["deviceName"] === "string" ? d["deviceName"] : "Mobile device",
            pairedAt: typeof d["pairedAt"] === "string" ? d["pairedAt"] : "",
            expiresAt: typeof d["expiresAt"] === "string" ? d["expiresAt"] : ""
          }))
          .filter((d) => d.deviceId.length > 0)
        return DesktopMobilePairingMessage.RevokeSettled({
          ok: res?.["ok"] === true,
          devices,
          error: res?.["ok"] === true ? null : "Revoke failed"
        })
      } catch (err) {
        return DesktopMobilePairingMessage.RevokeSettled({
          ok: false,
          devices: [],
          error: err instanceof Error ? err.message : "Revoke failed"
        })
      }
    })
)

const SetMobileKeepAwakeCmd = Command.make(
  "desktop/mobile-pairing-keep-awake",
  {
    args: { enabled: Schema.Boolean },
    mode: "switch",
    success: DesktopMobilePairingMessage
  },
  ({ enabled }) =>
    Effect.promise(async () => {
      const bridge = getAppIdeBridge()
      if (!bridge?.invokeIde) {
        return DesktopMobilePairingMessage.KeepAwakeSettled({ keepAwake: false })
      }
      try {
        const res = await bridge.invokeIde<Record<string, unknown>>(
          "psionicMobilePairingSetKeepAwake",
          { enabled }
        )
        return DesktopMobilePairingMessage.KeepAwakeSettled({
          keepAwake: res?.["keepAwake"] === true
        })
      } catch {
        return DesktopMobilePairingMessage.KeepAwakeSettled({ keepAwake: false })
      }
    })
)

export const DesktopMobilePairingSection = Html.component({
  name: "DesktopMobilePairingSection",
  props: Schema.Struct({}),
  model: DesktopMobilePairingModel,
  message: DesktopMobilePairingMessage,
  restore: false
}).make({
  init: () => ({
    initialized: false,
    loading: true,
    refreshing: false,
    revokingDeviceId: null,
    togglingKeepAwake: false,
    daemonRunning: false,
    daemonPid: null,
    gatewayPort: null,
    hostName: "",
    confirmationCode: "",
    pairUri: "",
    qrViewBoxSize: 0,
    qrPathData: "",
    routes: [],
    devices: [],
    keepAwake: false,
    error: null
  }),
  subscriptions: ({ model }) => {
    if (typeof window === "undefined" || !hasElectronIdeBridge()) {
      return []
    }
    const subs: Array<Subscription.Subscription<typeof DesktopMobilePairingMessage.Type>> = []
    if (!model.initialized) {
      subs.push(
        Subscription.make(
          "desktop/mobile-pairing-mount",
          Stream.make(DesktopMobilePairingMessage.RequestedLoad({ refreshOffer: false }))
        )
      )
    }
    subs.push(
      Subscription.make(
        "desktop/mobile-pairing-focus",
        Stream.callback<typeof DesktopMobilePairingMessage.Type>((queue) =>
          Effect.acquireRelease(
            Effect.sync(() => {
              const onWake = () => {
                if (typeof document !== "undefined" && document.visibilityState === "hidden") return
                Queue.offerUnsafe(
                  queue,
                  DesktopMobilePairingMessage.RequestedLoad({ refreshOffer: false })
                )
              }
              const bridge = getAppIdeBridge()
              const unsubIde = bridge?.onIdeEvent?.((raw) => {
                if (!raw || typeof raw !== "object") return
                const ev = raw as Record<string, unknown>
                if (ev["kind"] === "psionic_daemon_event") {
                  const inner = ev["event"] as Record<string, unknown> | undefined
                  if (inner?.["type"] === "server.shutting_down") {
                    Queue.offerUnsafe(
                      queue,
                      DesktopMobilePairingMessage.RequestedLoad({ refreshOffer: true })
                    )
                  }
                }
              })
              window.addEventListener("focus", onWake)
              document.addEventListener("visibilitychange", onWake)
              return () => {
                unsubIde?.()
                window.removeEventListener("focus", onWake)
                document.removeEventListener("visibilitychange", onWake)
              }
            }),
            (cleanup) => Effect.sync(cleanup)
          )
        )
      )
    )
    return subs
  },
  update: {
    RequestedLoad: ($, { refreshOffer }) =>
      $.evolve({
        initialized: true,
        loading: !$.model.initialized,
        refreshing: $.model.initialized
      }).run(LoadMobilePairingCmd.make({ refreshOffer })),

    Loaded: ($, payload) =>
      $.evolve({
        loading: false,
        refreshing: false,
        daemonRunning: payload.daemonRunning,
        daemonPid: payload.daemonPid,
        gatewayPort: payload.gatewayPort,
        hostName: payload.hostName,
        confirmationCode: payload.confirmationCode,
        pairUri: payload.pairUri,
        qrViewBoxSize: payload.qrViewBoxSize,
        qrPathData: payload.qrPathData,
        routes: payload.routes,
        devices: payload.devices,
        keepAwake: payload.keepAwake,
        error: payload.error
      }),

    ClickedRefreshCode: ($) =>
      $.evolve({ refreshing: true, error: null }).run(
        LoadMobilePairingCmd.make({ refreshOffer: true })
      ),

    ClickedRevokeDevice: ($, { deviceId }) =>
      $.evolve({ revokingDeviceId: deviceId, error: null }).run(
        RevokeMobileDeviceCmd.make({ deviceId })
      ),

    RevokeSettled: ($, { ok, devices, error }) =>
      $.evolve({
        revokingDeviceId: null,
        ...(ok ? { devices } : {}),
        error: ok ? null : error
      }),

    ToggledKeepAwake: ($, { enabled }) =>
      $.evolve({ keepAwake: enabled, togglingKeepAwake: true }).run(
        SetMobileKeepAwakeCmd.make({ enabled })
      ),

    KeepAwakeSettled: ($, { keepAwake }) =>
      $.evolve({ keepAwake, togglingKeepAwake: false })
  },
  view: (h, model) => {
    if (!hasElectronIdeBridge()) return null

    const routeSummary =
      model.routes.length > 0
        ? Array.from(new Set(model.routes.map((r) => r.label))).join(", ")
        : "Offline"

    const qrBlock =
      model.qrViewBoxSize > 0 && model.qrPathData.length > 0
        ? h.div
            .class("flex items-center gap-4 py-2")
            .attrs({ "data-testid": "desktop-mobile-pairing-qr-block" })
            .children(
              h.div
                .class("shrink-0 rounded-xl border p-2")
                .style({
                  background: "var(--oa-surface-1)",
                  borderColor: "var(--oa-hairline)",
                  color: "var(--oa-ink-primary)"
                })
                .children(
                  h.svg
                    .attrs({
                      viewBox: `0 0 ${model.qrViewBoxSize} ${model.qrViewBoxSize}`,
                      width: "148",
                      height: "148",
                      role: "img",
                      "aria-label": "Mobile pairing code",
                      "shape-rendering": "crispEdges",
                      "data-testid": "desktop-mobile-pairing-qr-svg"
                    })
                    .children(
                      h.path.attrs({
                        d: model.qrPathData,
                        fill: "currentColor"
                      })
                    )
                ),
              h.div.class("flex flex-col gap-2 min-w-0").children(
                InlinePair(h, {
                  primary: model.hostName || "Computer",
                  muted: model.daemonRunning ? "Ready" : "Offline"
                }),
                model.confirmationCode.length > 0
                  ? h.kbd
                      .class("oa-kbd w-fit tabular-nums")
                      .attrs({ "data-testid": "desktop-mobile-pairing-code" })
                      .children(model.confirmationCode)
                  : null,
                h.div
                  .class("flex flex-wrap items-center gap-2")
                  .attrs({ "data-testid": "desktop-mobile-pairing-routes" })
                  .children(
                    ...Array.from(new Set(model.routes.map((r) => r.label))).map((label) =>
                      h.span
                        .key(`route-${label}`)
                        .class("inline-flex items-center gap-1.5 oa-text-12")
                        .style({ color: "var(--oa-ink-muted)" })
                        .children(
                          RingGlyph(h, { state: "semantic", tone: "ok", size: 8 }),
                          h.span.children(label)
                        )
                    )
                  )
              )
            )
        : null

    return h.div
      .class("oa-settings-stack")
      .attrs({ "data-testid": "desktop-mobile-pairing-panel" })
      .children(
        SettingsSection(h, {
          key: "mobile-pairing",
          title: "Mobile pairing",
          testId: "settings-section-mobile-pairing",
          rows: [
            SettingsRow(h, {
              key: "mobile-pairing-status",
              icon: "smartphone",
              ring: {
                state: model.loading
                  ? "working"
                  : model.daemonRunning
                    ? "semantic"
                    : "idle",
                ...(model.daemonRunning ? { tone: "ok" as const } : {}),
                size: 10
              },
              pair: {
                primary: "Routes",
                muted: model.loading ? "Loading" : routeSummary
              },
              control: Button(h, {
                variant: "outline",
                color: "secondary",
                size: "xs",
                loading: model.refreshing,
                disabled: model.loading || model.refreshing,
                attrs: { "data-testid": "desktop-mobile-pairing-refresh" },
                onClick: DesktopMobilePairingMessage.ClickedRefreshCode(),
                children: "New code"
              })
            }),
            SettingsRow(h, {
              key: "mobile-keep-awake",
              pair: {
                primary: "Keep computer awake",
                muted: model.keepAwake ? "Active" : "Off"
              },
              control: Switch(h, {
                checked: model.keepAwake,
                disabled: model.togglingKeepAwake,
                ariaLabel: "Keep computer awake",
                testId: "desktop-mobile-pairing-keep-awake",
                onCheckedChange: (checked) =>
                  DesktopMobilePairingMessage.ToggledKeepAwake({ enabled: checked })
              })
            })
          ],
          after: [
            qrBlock,
            model.error
              ? SettingsNote(h, {
                  text: model.error,
                  tone: "alert",
                  testId: "desktop-mobile-pairing-error"
                })
              : null
          ]
        }),
        model.devices.length > 0
          ? SettingsSection(h, {
              key: "mobile-paired-devices",
              title: "Paired devices",
              testId: "settings-section-paired-devices",
              rows: model.devices.map((dev) =>
                SettingsRow(h, {
                  key: dev.deviceId,
                  ring: { state: "semantic", tone: "ok", size: 10 },
                  pair: {
                    primary: dev.deviceName,
                    muted: "Paired"
                  },
                  control: Button(h, {
                    variant: "ghost",
                    color: "secondary",
                    size: "xs",
                    loading: model.revokingDeviceId === dev.deviceId,
                    disabled: model.revokingDeviceId === dev.deviceId,
                    attrs: {
                      "data-testid": `desktop-mobile-pairing-revoke-${dev.deviceId}`
                    },
                    onClick: DesktopMobilePairingMessage.ClickedRevokeDevice({
                      deviceId: dev.deviceId
                    }),
                    children: "Revoke"
                  })
                })
              )
            })
          : null
      )
  }
})
