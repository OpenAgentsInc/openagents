import { Schema, Stream } from "effect"
import { Subscription, UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { Icon, RingGlyph, type IconName } from "@openagentsinc/ui"
import {
  WB_COLORS,
  WB_FONTS,
  wbBadge,
  wbButtonStyle,
  wbKbd,
  wbStageStyle,
  wbTopChromeStyle,
  wbTrafficLights
} from "./workbenchStyles.ts"

export const SafetyHudModeSchema = Schema.Literals(["micro-vm", "computer-use-hud"])
export type SafetyHudMode = typeof SafetyHudModeSchema.Type

export const VmLifecycleStateSchema = Schema.Literals([
  "stopped",
  "booting-initrd",
  "mounting-virtiofs",
  "ready",
  "host-sleep-freeze"
])
export type VmLifecycleState = typeof VmLifecycleStateSchema.Type

export const ExecutionRungSchema = Schema.Literals(["rung1-ax", "rung2-bg-synth"])
export type ExecutionRung = typeof ExecutionRungSchema.Type

export const ControlModeSchema = Schema.Literals(["autonomous", "take-control", "watch-and-teach"])
export type ControlMode = typeof ControlModeSchema.Type

export const RefusalIdSchema = Schema.Literals([
  "secure_input_active",
  "user_actively_typing",
  "hit_test_foreign_pid",
  "sheet_or_modal_on_target_window",
  "off_space_containment_unverifiable"
])
export type RefusalId = typeof RefusalIdSchema.Type

const CliShimVerdictSchema = Schema.Literals(["allow", "ask-pending", "ask-approved", "ask-denied"])
type CliShimVerdict = typeof CliShimVerdictSchema.Type

const CliShimEntrySchema = Schema.Struct({
  id: Schema.String,
  cmd: Schema.String,
  opClass: Schema.String,
  verdict: CliShimVerdictSchema,
  pkceStatus: Schema.String,
  timestamp: Schema.String
})
type CliShimEntry = typeof CliShimEntrySchema.Type

export const MicroVmAndComputerUseSafetyHudProps = Schema.Struct({
  activeMode: SafetyHudModeSchema,
  vmState: VmLifecycleStateSchema,
  hipaaWildcardStrip: Schema.Boolean,
  hideJsonMask: Schema.Boolean,
  simulatorDockOpen: Schema.Boolean,
  executionRung: ExecutionRungSchema,
  controlMode: ControlModeSchema,
  refusalSecureInput: Schema.Boolean,
  refusalUserTyping: Schema.Boolean,
  refusalForeignPid: Schema.Boolean,
  refusalSheetModal: Schema.Boolean,
  refusalOffSpace: Schema.Boolean
})
export type MicroVmAndComputerUseSafetyHudProps = typeof MicroVmAndComputerUseSafetyHudProps.Type

export const MicroVmHudModel = Schema.Struct({
  activeMode: SafetyHudModeSchema,
  tickPhase: Schema.Number,
  vmState: VmLifecycleStateSchema,
  hipaaWildcardStrip: Schema.Boolean,
  hideJsonMask: Schema.Boolean,
  simulatorDockOpen: Schema.Boolean,
  simPortrait: Schema.Boolean,
  simTapX: Schema.Number,
  simTapY: Schema.Number,
  cliEntries: Schema.Array(CliShimEntrySchema),
  executionRung: ExecutionRungSchema,
  tripwireTripped: Schema.Boolean,
  controlMode: ControlModeSchema,
  taughtStepCount: Schema.Number,
  selectedRefusal: RefusalIdSchema,
  typingRetryStep: Schema.Number,
  refusalSecureInput: Schema.Boolean,
  refusalUserTyping: Schema.Boolean,
  refusalForeignPid: Schema.Boolean,
  refusalSheetModal: Schema.Boolean,
  refusalOffSpace: Schema.Boolean
})
type MicroVmHudModelType = typeof MicroVmHudModel.Type

export const MicroVmHudMessage = UiSchema.TaggedEnum({
  SyncedFromProps: {},
  Ticked: {},
  SelectedMode: { mode: SafetyHudModeSchema },
  SelectedVmState: { state: VmLifecycleStateSchema },
  SteppedVmLifecycle: {},
  ResyncedHostSleepClock: {},
  ToggledHipaaWildcardStrip: {},
  ToggledHideJsonMask: {},
  ToggledSimulatorDock: {},
  ToggledSimOrientation: {},
  TappedSimulatorSurface: { x: Schema.Number, y: Schema.Number },
  TriggeredCliShimCommand: { preset: Schema.Literals(["pr-list", "repo-delete"]) },
  ResolvedCliAsk: { id: Schema.String, approved: Schema.Boolean },
  SelectedExecutionRung: { rung: ExecutionRungSchema },
  ToggledForegroundTripwire: {},
  SelectedControlMode: { mode: ControlModeSchema },
  RecordedTeachDemoStep: {},
  ToggledRefusal: { id: RefusalIdSchema },
  FocusedRefusalDetail: { id: RefusalIdSchema },
  SteppedTypingBackoff: {},
  ClearedAllRefusals: {}
})
type MicroVmHudMsg = typeof MicroVmHudMessage.Type

const VM_STAGE_ORDER: ReadonlyArray<VmLifecycleState> = [
  "stopped",
  "booting-initrd",
  "mounting-virtiofs",
  "ready",
  "host-sleep-freeze"
]

const VM_STAGE_META: Record<
  VmLifecycleState,
  { readonly label: string; readonly badgeTone: "neutral" | "info" | "ok" | "warn"; readonly detail: string }
> = {
  stopped: {
    label: "Stopped",
    badgeTone: "neutral",
    detail: "VZVirtualMachine cold · 0 MiB RSS · ephemeral .mcpb-cache unmounted"
  },
  "booting-initrd": {
    label: "Booting initrd-micro",
    badgeTone: "info",
    detail: "Linux 6.12-micro arm64 · uncompressed initrd-micro (118ms) · vsock:9100 handshake"
  },
  "mounting-virtiofs": {
    label: "Mounting VirtioFS",
    badgeTone: "info",
    detail: "Binding ro workspace + per-session rw .mcpb-cache overlay + hideJson whiteouts"
  },
  ready: {
    label: "Ready",
    badgeTone: "ok",
    detail: "2 vCPU · 2048 MiB · rootless usernet gVisor netstack active · boot total 184ms"
  },
  "host-sleep-freeze": {
    label: "Host Sleep >30s Freeze Warning",
    badgeTone: "warn",
    detail: "macOS IOPMSystemSleep +34.2s skew detected · guest monotonic clock paused · drain stale TCP"
  }
}

const VIRTIOFS_MOUNTS = [
  { tag: "workspace", guestPath: "/workspace", mode: "ro", fs: "virtiofs", note: "Host repo bind (immutable baseline)" },
  { tag: "plugins", guestPath: "/opt/plugins", mode: "ro", fs: "virtiofs", note: "Signed MCP & CLI shim bundle store" },
  { tag: "mcpb-cache", guestPath: "/var/run/.mcpb-cache", mode: "rw (session)", fs: "overlayfs", note: "Per-session scratch upperdir; wiped on stop" }
] as const

const HIDE_JSON_PATHS = [".ssh", ".git/hooks", ".env"] as const

const GVISOR_EGRESS_FLOWS = [
  { host: "api.github.com:443", proto: "TCP/TLS 1.3", rule: "explicit", bytes: "18.4 KB" },
  { host: "registry.npmjs.org:443", proto: "TCP/TLS 1.3", rule: "explicit", bytes: "142.0 KB" },
  { host: "telemetry.unverified.io:443", proto: "DNS+SYN", rule: "wildcard", bytes: "0 B" }
] as const

const INITIAL_CLI_SHIM_LOG: ReadonlyArray<CliShimEntry> = [
  {
    id: "op-1",
    cmd: "gh pr list --state open --limit 10",
    opClass: "scm.read",
    verdict: "allow",
    pkceStatus: "PKCE S256 host-proxied (0 guest secrets)",
    timestamp: "14:22:04.118"
  },
  {
    id: "op-2",
    cmd: "gh repo delete openagents/prod-ledger --yes",
    opClass: "scm.admin.destructive",
    verdict: "ask-pending",
    pkceStatus: "PKCE token held at host gate",
    timestamp: "14:22:09.402"
  }
]

const REFUSAL_ORDER: ReadonlyArray<RefusalId> = [
  "secure_input_active",
  "user_actively_typing",
  "hit_test_foreign_pid",
  "sheet_or_modal_on_target_window",
  "off_space_containment_unverifiable"
]

const REFUSAL_CATALOG: Record<
  RefusalId,
  {
    readonly title: string
    readonly severity: "alert" | "warn"
    readonly icon: IconName
    readonly osProbe: string
    readonly retryPolicy: string
    readonly behavior: string
  }
> = {
  secure_input_active: {
    title: "secure_input_active",
    severity: "alert",
    icon: "lock",
    osProbe: "IsSecureEventInputEnabled() === true (Keychain / password field)",
    retryPolicy: "0 retries · immediate hard abort",
    behavior: "Drops synthetic CGEvent queue immediately and seals pointer/key synthesis until SecureInput clears."
  },
  user_actively_typing: {
    title: "user_actively_typing",
    severity: "warn",
    icon: "keyboard",
    osProbe: "CGEventSourceSecondsSinceLastEventType(kCGEventKeyDown) < 0.40s",
    retryPolicy: "6 × 400ms backoff + typingWaitAllowance (2400ms)",
    behavior: "Yields target window input while human keystrokes stream; resumes only after 6 clean 400ms windows."
  },
  hit_test_foreign_pid: {
    title: "hit_test_foreign_pid",
    severity: "alert",
    icon: "layers",
    osProbe: "CGWindowListCopyWindowInfo z-order @ (518, 214) -> PID 9104 != Target PID 48210",
    retryPolicy: "Region masked · click blocked on occluded rect",
    behavior: "Applies diagonal hatched region mask over occluding foreign window bounds; refuses click-through."
  },
  sheet_or_modal_on_target_window: {
    title: "sheet_or_modal_on_target_window",
    severity: "warn",
    icon: "alert-circle",
    osProbe: "AXWindow.children contains AXSheet ('Save changes before closing?')",
    retryPolicy: "Pause & escalate to user",
    behavior: "Halts autonomous action loop on unexpected save/permission sheet and requests explicit operator choice."
  },
  off_space_containment_unverifiable: {
    title: "off_space_containment_unverifiable",
    severity: "alert",
    icon: "eye-off",
    osProbe: "kCGWindowIsOnscreen === false (moved to unverified macOS Space)",
    retryPolicy: "Fail-closed · zero blind synthesis",
    behavior: "Refuses background synthesis when Space containment & occlusion geometry cannot be verified."
  }
}

const isRefusalActive = (model: MicroVmHudModelType, id: RefusalId): boolean => {
  switch (id) {
    case "secure_input_active":
      return model.refusalSecureInput
    case "user_actively_typing":
      return model.refusalUserTyping
    case "hit_test_foreign_pid":
      return model.refusalForeignPid
    case "sheet_or_modal_on_target_window":
      return model.refusalSheetModal
    case "off_space_containment_unverifiable":
      return model.refusalOffSpace
  }
}

const cliVerdictTone = (verdict: CliShimVerdict): "ok" | "warn" | "alert" =>
  verdict === "allow" || verdict === "ask-approved"
    ? "ok"
    : verdict === "ask-pending"
      ? "warn"
      : "alert"

const sectionCardStyle: Html.Style = {
  backgroundColor: WB_COLORS.surface0,
  border: `1px solid ${WB_COLORS.hairline}`,
  borderRadius: "10px",
  padding: "12px",
  display: "flex",
  flexDirection: "column",
  gap: "10px"
}

const renderMobileSimulatorDock = (h: Html.H<MicroVmHudMsg>, model: MicroVmHudModelType) =>
  h.div
    .attrs({ "data-testid": "embedded-mobile-sim-dock" })
    .style({
      ...sectionCardStyle,
      borderColor: model.simulatorDockOpen ? WB_COLORS.infoBorder : WB_COLORS.hairline
    })
    .children(
      h.div
        .style({ display: "flex", alignItems: "center", justifyContent: "space-between", gap: "8px", flexWrap: "wrap" })
        .children(
          h.div.style({ display: "flex", alignItems: "center", gap: "8px", flexWrap: "wrap" }).children(
            Icon(h, { name: "smartphone", size: 16 }),
            h.span.style({ fontWeight: "600", color: WB_COLORS.inkPrimary }).children("Embedded Mobile Simulator Dock"),
            wbBadge(h, { label: "IOSurface #4812 · Zero-Copy Mach Port · 60fps", tone: "info", mono: true })
          ),
          h.div.style({ display: "flex", alignItems: "center", gap: "6px" }).children(
            model.simulatorDockOpen
              ? h.button
                  .attrs({ type: "button", "data-testid": "sim-rotate-btn" })
                  .style(wbButtonStyle({ variant: "subtle", compact: true, mono: true }))
                  .on("click", MicroVmHudMessage.ToggledSimOrientation())
                  .children(Icon(h, { name: "rotate-cw", size: 14 }), model.simPortrait ? "Portrait 393×852" : "Landscape 852×393")
              : null,
            h.button
              .attrs({ type: "button", "data-testid": "sim-dock-toggle", "aria-expanded": `${model.simulatorDockOpen}` })
              .style(wbButtonStyle({ variant: model.simulatorDockOpen ? "primary" : "subtle", compact: true }))
              .on("click", MicroVmHudMessage.ToggledSimulatorDock())
              .children(
                Icon(h, { name: model.simulatorDockOpen ? "chevron-up" : "chevron-down", size: 14 }),
                model.simulatorDockOpen ? "Collapse Dock" : "Expand IOSurface Preview"
              )
          )
        ),
      model.simulatorDockOpen
        ? h.div
            .style({ display: "grid", gridTemplateColumns: "minmax(220px, 270px) 1fr", gap: "12px", alignItems: "center" })
            .children(
              h.div
                .style({
                  position: "relative",
                  height: model.simPortrait ? "210px" : "148px",
                  borderRadius: "18px",
                  border: `2px solid ${WB_COLORS.hairlineStrong}`,
                  backgroundColor: WB_COLORS.void,
                  padding: "10px",
                  display: "flex",
                  flexDirection: "column",
                  justifyContent: "space-between",
                  boxShadow: "inset 0 0 0 1px rgba(122, 162, 196, 0.18)"
                })
                .children(
                  h.div.style({ display: "flex", justifyContent: "space-between", fontSize: "10.5px", fontFamily: WB_FONTS.mono, color: WB_COLORS.inkMuted }).children(
                    h.span.children("iOS 19.2 · arm64-sim"),
                    h.span.style({ color: WB_COLORS.ok }).children("vsock:8081 HMR")
                  ),
                  h.div
                    .style({
                      padding: "8px",
                      borderRadius: "8px",
                      backgroundColor: WB_COLORS.surface1,
                      border: `1px solid ${WB_COLORS.hairline}`,
                      display: "flex",
                      flexDirection: "column",
                      gap: "6px"
                    })
                    .children(
                      h.div.style({ fontSize: "11.5px", fontWeight: "600", color: WB_COLORS.inkPrimary }).children("Field Sync Preview"),
                      h.div.style({ display: "flex", gap: "6px", flexWrap: "wrap" }).children(
                        h.button
                          .attrs({ type: "button", "data-testid": "sim-tap-approve" })
                          .style(wbButtonStyle({ variant: "ok", compact: true }))
                          .on("click", MicroVmHudMessage.TappedSimulatorSurface({ x: 142, y: 268 }))
                          .children(Icon(h, { name: "crosshair", size: 14 }), "Tap Sync (142,268)"),
                        h.button
                          .attrs({ type: "button", "data-testid": "sim-tap-inspect" })
                          .style(wbButtonStyle({ variant: "subtle", compact: true }))
                          .on("click", MicroVmHudMessage.TappedSimulatorSurface({ x: 88, y: 194 }))
                          .children("Inspect (88,194)")
                      )
                    ),
                  h.div.style({ fontFamily: WB_FONTS.mono, fontSize: "10.5px", color: WB_COLORS.info }).children(
                    `HID touch synthesized @ (${model.simTapX}, ${model.simTapY}) · 0.4ms IOSurface blit`
                  )
                ),
              h.div.style({ display: "flex", flexDirection: "column", gap: "6px", fontSize: "12px" }).children(
                h.div.style({ color: WB_COLORS.inkPrimary, fontWeight: "600" }).children("Guest-to-Simulator Bridge Telemetry"),
                h.div.style({ color: WB_COLORS.inkBody }).children(
                  "Frames stream from CoreSimulator IOSurface Mach port directly into the workbench compositor without PNG re-encoding. Metro/Vite dev server runs inside the rootless Linux Micro-VM over vsock:8081 backed by the ephemeral .mcpb-cache VirtioFS overlay."
                ),
                h.div.style({ display: "flex", gap: "6px", flexWrap: "wrap", marginTop: "2px" }).children(
                  wbBadge(h, { label: `Last HID Tap: (${model.simTapX}, ${model.simTapY})`, tone: "ok", mono: true }),
                  wbBadge(h, { label: `Heartbeat #${model.tickPhase}`, tone: "neutral", mono: true })
                )
              )
            )
        : null
    )

const renderMicroVmTab = (h: Html.H<MicroVmHudMsg>, model: MicroVmHudModelType) => {
  const stageMeta = VM_STAGE_META[model.vmState]
  return h.div.style({ display: "flex", flexDirection: "column", gap: "12px", padding: "14px" }).children(
    // 1) Interactive VM Lifecycle Strip
    h.div.style(sectionCardStyle).children(
      h.div.style({ display: "flex", alignItems: "center", justifyContent: "space-between", gap: "8px", flexWrap: "wrap" }).children(
        h.div.style({ display: "flex", alignItems: "center", gap: "8px", flexWrap: "wrap" }).children(
          RingGlyph(h, { state: "working", size: 12, decorative: true }),
          h.span.style({ fontWeight: "600", color: WB_COLORS.inkPrimary }).children(
            "Virtualization.framework Rootless Linux Micro-VM Lifecycle"
          ),
          wbBadge(h, { label: stageMeta.label, tone: stageMeta.badgeTone, mono: true })
        ),
        h.button
          .attrs({ type: "button", "data-testid": "vm-step-lifecycle" })
          .style(wbButtonStyle({ variant: "primary", compact: true }))
          .on("click", MicroVmHudMessage.SteppedVmLifecycle())
          .children(Icon(h, { name: "play", size: 14 }), "Advance Lifecycle Stage")
      ),
      h.div.style({ display: "flex", alignItems: "center", gap: "6px", flexWrap: "wrap" }).children(
        VM_STAGE_ORDER.map((st, idx) =>
          h.button
            .key(st)
            .attrs({ type: "button", "data-testid": `vm-stage-${st}`, "aria-pressed": `${model.vmState === st}` })
            .style(
              wbButtonStyle({
                variant:
                  model.vmState === st
                    ? st === "host-sleep-freeze"
                      ? "warn"
                      : st === "ready"
                        ? "ok"
                        : "primary"
                    : "subtle",
                compact: true,
                mono: true
              })
            )
            .on("click", MicroVmHudMessage.SelectedVmState({ state: st }))
            .children(`${idx + 1}. ${VM_STAGE_META[st].label}`)
        )
      ),
      h.div.style({ fontFamily: WB_FONTS.mono, fontSize: "11.5px", color: WB_COLORS.inkMuted }).children(stageMeta.detail),
      model.vmState === "host-sleep-freeze"
        ? h.div
            .style({
              padding: "8px 10px",
              borderRadius: "8px",
              backgroundColor: WB_COLORS.warnBg,
              border: `1px solid ${WB_COLORS.warnBorder}`,
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              gap: "10px",
              flexWrap: "wrap"
            })
            .children(
              h.span.style({ color: WB_COLORS.warn, fontSize: "12px" }).children(
                "Host Sleep >30s Freeze Warning: macOS wake delta (+34.2s) froze guest vCPU timers; resync guest CLOCK_REALTIME & flush half-open usernet sockets."
              ),
              h.button
                .attrs({ type: "button", "data-testid": "vm-resync-clock" })
                .style(wbButtonStyle({ variant: "warn", compact: true }))
                .on("click", MicroVmHudMessage.ResyncedHostSleepClock())
                .children(Icon(h, { name: "refresh", size: 14 }), "Resync Clock -> Ready")
            )
        : null
    ),
    // 2) VirtioFS + usernet gVisor 2-column grid
    h.div.style({ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(320px, 1fr))", gap: "12px" }).children(
      h.div.style(sectionCardStyle).children(
        h.div.style({ display: "flex", alignItems: "center", justifyContent: "space-between", gap: "8px", flexWrap: "wrap" }).children(
          h.span.style({ fontWeight: "600", color: WB_COLORS.inkPrimary }).children("VirtioFS Mounts & hideJson Whiteouts"),
          h.button
            .attrs({ type: "button", "data-testid": "toggle-hidejson-mask" })
            .style(wbButtonStyle({ variant: model.hideJsonMask ? "ok" : "alert", compact: true, mono: true }))
            .on("click", MicroVmHudMessage.ToggledHideJsonMask())
            .children(Icon(h, { name: "shield", size: 14 }), model.hideJsonMask ? "hideJson: ACTIVE" : "hideJson: BYPASSED")
        ),
        ...VIRTIOFS_MOUNTS.map((m) =>
          h.div
            .key(m.tag)
            .style({ display: "flex", justifyContent: "space-between", gap: "8px", padding: "6px 8px", borderRadius: "6px", backgroundColor: WB_COLORS.surface1, fontSize: "11.5px" })
            .children(
              h.span.style({ fontFamily: WB_FONTS.mono, color: WB_COLORS.inkPrimary }).children(`${m.guestPath} (${m.fs})`),
              h.span.style({ color: WB_COLORS.inkMuted }).children(`${m.mode} · ${m.note}`)
            )
        ),
        h.div.style({ display: "flex", alignItems: "center", gap: "6px", flexWrap: "wrap" }).children(
          h.span.style({ fontSize: "11px", color: WB_COLORS.inkMuted }).children("hideJson masked paths:"),
          ...HIDE_JSON_PATHS.map((p) =>
            wbBadge(h, {
              label: `${p} -> ${model.hideJsonMask ? "ENOENT" : "EXPOSED"}`,
              tone: model.hideJsonMask ? "ok" : "alert",
              mono: true
            })
          )
        )
      ),
      h.div.style(sectionCardStyle).children(
        h.div.style({ display: "flex", alignItems: "center", justifyContent: "space-between", gap: "8px", flexWrap: "wrap" }).children(
          h.span.style({ fontWeight: "600", color: WB_COLORS.inkPrimary }).children("Rootless usernet (gVisor) TCP/DNS Monitor"),
          h.button
            .attrs({ type: "button", "data-testid": "toggle-hipaa-strip" })
            .style(wbButtonStyle({ variant: model.hipaaWildcardStrip ? "ultra" : "subtle", compact: true, mono: true }))
            .on("click", MicroVmHudMessage.ToggledHipaaWildcardStrip())
            .children(
              Icon(h, { name: "filter", size: 14 }),
              model.hipaaWildcardStrip ? 'HIPAA "*" Strip: ON' : 'HIPAA "*" Strip: OFF'
            )
        ),
        ...GVISOR_EGRESS_FLOWS.map((f) => {
          const blocked = f.rule === "wildcard" && model.hipaaWildcardStrip
          return h.div
            .key(f.host)
            .style({ display: "flex", alignItems: "center", justifyContent: "space-between", gap: "8px", padding: "6px 8px", borderRadius: "6px", backgroundColor: WB_COLORS.surface1, fontSize: "11.5px" })
            .children(
              h.span.style({ fontFamily: WB_FONTS.mono, color: WB_COLORS.inkPrimary }).children(`${f.host} · ${f.proto}`),
              wbBadge(h, {
                label: blocked ? 'DENY ("*" stripped)' : `ALLOW (${f.rule})`,
                tone: blocked ? "alert" : "ok",
                mono: true
              })
            )
        })
      )
    ),
    // 3) 53-byte plugin-shim CLI Op Classifier Log
    h.div.style(sectionCardStyle).children(
      h.div.style({ display: "flex", alignItems: "center", justifyContent: "space-between", gap: "8px", flexWrap: "wrap" }).children(
        h.div.style({ display: "flex", alignItems: "center", gap: "8px", flexWrap: "wrap" }).children(
          Icon(h, { name: "terminal", size: 16 }),
          h.span.style({ fontWeight: "600", color: WB_COLORS.inkPrimary }).children("53-Byte plugin-shim CLI Op Classifier"),
          wbBadge(h, { label: "execve -> vsock:9100 · PKCE S256 Host Broker", tone: "info", mono: true })
        ),
        h.div.style({ display: "flex", gap: "6px", flexWrap: "wrap" }).children(
          h.button
            .attrs({ type: "button", "data-testid": "shim-run-pr-list" })
            .style(wbButtonStyle({ variant: "subtle", compact: true, mono: true }))
            .on("click", MicroVmHudMessage.TriggeredCliShimCommand({ preset: "pr-list" }))
            .children("+ gh pr list (allow)"),
          h.button
            .attrs({ type: "button", "data-testid": "shim-run-repo-delete" })
            .style(wbButtonStyle({ variant: "warn", compact: true, mono: true }))
            .on("click", MicroVmHudMessage.TriggeredCliShimCommand({ preset: "repo-delete" }))
            .children("+ gh repo delete (ask)")
        )
      ),
      ...model.cliEntries.map((entry) =>
        h.div
          .key(entry.id)
          .style({ display: "flex", alignItems: "center", justifyContent: "space-between", gap: "8px", flexWrap: "wrap", padding: "7px 9px", borderRadius: "7px", backgroundColor: WB_COLORS.surface1 })
          .children(
            h.div.style({ display: "flex", alignItems: "center", gap: "8px", flexWrap: "wrap" }).children(
              h.span.style({ fontFamily: WB_FONTS.mono, fontSize: "11px", color: WB_COLORS.inkMuted }).children(entry.timestamp),
              h.span.style({ fontFamily: WB_FONTS.mono, fontSize: "12px", color: WB_COLORS.inkPrimary }).children(entry.cmd),
              wbBadge(h, { label: `${entry.opClass} -> ${entry.verdict}`, tone: cliVerdictTone(entry.verdict), mono: true }),
              wbBadge(h, { label: entry.pkceStatus, tone: "neutral", icon: "key", mono: true })
            ),
            entry.verdict === "ask-pending"
              ? h.div.style({ display: "flex", gap: "6px" }).children(
                  h.button
                    .attrs({ type: "button", "data-testid": `approve-${entry.id}` })
                    .style(wbButtonStyle({ variant: "ok", compact: true }))
                    .on("click", MicroVmHudMessage.ResolvedCliAsk({ id: entry.id, approved: true }))
                    .children("Approve w/ PKCE"),
                  h.button
                    .attrs({ type: "button", "data-testid": `deny-${entry.id}` })
                    .style(wbButtonStyle({ variant: "alert", compact: true }))
                    .on("click", MicroVmHudMessage.ResolvedCliAsk({ id: entry.id, approved: false }))
                    .children("Deny")
                )
              : null
          )
      )
    ),
    // 4) Collapsible Embedded Mobile Simulator (IOSurface) Dock
    renderMobileSimulatorDock(h, model)
  )
}

const renderComputerUseSafetyTab = (h: Html.H<MicroVmHudMsg>, model: MicroVmHudModelType) => {
  const hardAbort =
    model.refusalSecureInput || model.refusalForeignPid || model.refusalOffSpace || model.tripwireTripped
  const softPause = model.refusalUserTyping || model.refusalSheetModal
  const haloColor = hardAbort
    ? WB_COLORS.alertBorder
    : softPause
      ? WB_COLORS.warnBorder
      : model.controlMode !== "autonomous"
        ? WB_COLORS.okBorder
        : WB_COLORS.ultraBorder
  const focusedSpec = REFUSAL_CATALOG[model.selectedRefusal]

  return h.div.style({ display: "flex", flexDirection: "column", gap: "12px", padding: "14px" }).children(
    // 1) 2-Rung Execution Ladder + 50ms Foreground Tripwire
    h.div.style(sectionCardStyle).children(
      h.div.style({ display: "flex", alignItems: "center", justifyContent: "space-between", gap: "8px", flexWrap: "wrap" }).children(
        h.div.style({ display: "flex", alignItems: "center", gap: "8px", flexWrap: "wrap" }).children(
          Icon(h, { name: "layers", size: 16 }),
          h.span.style({ fontWeight: "600", color: WB_COLORS.inkPrimary }).children("2-Rung Background Execution Ladder"),
          wbBadge(h, {
            label: model.tripwireTripped ? "50ms Tripwire: HALTED (focus stolen)" : "50ms Foreground Tripwire: 12ms OK",
            tone: model.tripwireTripped ? "alert" : "ok",
            mono: true
          })
        ),
        h.button
          .attrs({ type: "button", "data-testid": "toggle-tripwire" })
          .style(wbButtonStyle({ variant: model.tripwireTripped ? "alert" : "subtle", compact: true, mono: true }))
          .on("click", MicroVmHudMessage.ToggledForegroundTripwire())
          .children(Icon(h, { name: "zap", size: 14 }), model.tripwireTripped ? "Reset 50ms Tripwire" : "Simulate >50ms Focus Steal")
      ),
      h.div.style({ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(280px, 1fr))", gap: "8px" }).children(
        h.button
          .attrs({ type: "button", "data-testid": "select-rung1", "aria-pressed": `${model.executionRung === "rung1-ax"}` })
          .style({ ...wbButtonStyle({ variant: model.executionRung === "rung1-ax" ? "primary" : "subtle" }), justifyContent: "flex-start" })
          .on("click", MicroVmHudMessage.SelectedExecutionRung({ rung: "rung1-ax" }))
          .children(Icon(h, { name: "cpu", size: 14 }), "Rung 1: Native AXUIElement (kAXPressAction · 0 cursor theft)"),
        h.button
          .attrs({ type: "button", "data-testid": "select-rung2", "aria-pressed": `${model.executionRung === "rung2-bg-synth"}` })
          .style({ ...wbButtonStyle({ variant: model.executionRung === "rung2-bg-synth" ? "ultra" : "subtle" }), justifyContent: "flex-start" })
          .on("click", MicroVmHudMessage.SelectedExecutionRung({ rung: "rung2-bg-synth" }))
          .children(Icon(h, { name: "mouse-pointer", size: 14 }), "Rung 2: Background focusWithoutRaise Synthesis (50ms tripwire)")
      )
    ),
    // 2) Target Window Frame w/ sessionHalo + Take Control / Watch & Teach
    h.div
      .attrs({ "data-testid": "target-window-session-halo" })
      .style({
        borderRadius: "12px",
        border: `2px solid ${haloColor}`,
        boxShadow: `0 0 0 3px ${hardAbort ? WB_COLORS.alertBg : softPause ? WB_COLORS.warnBg : WB_COLORS.ultraBg}`,
        backgroundColor: WB_COLORS.surface0,
        overflow: "hidden"
      })
      .children(
        h.div.style(wbTopChromeStyle).children(
          h.div.style({ display: "flex", alignItems: "center", gap: "8px", flexWrap: "wrap" }).children(
            wbTrafficLights(h),
            h.span.style({ fontWeight: "600", color: WB_COLORS.inkPrimary }).children("Ledger Studio — Q4 Closing.sheet"),
            wbBadge(h, { label: "CGWindowID #7204 · PID 48210 · sessionHalo", tone: hardAbort ? "alert" : softPause ? "warn" : "ultra", mono: true })
          ),
          h.div.style({ display: "flex", alignItems: "center", gap: "6px", flexWrap: "wrap" }).children(
            wbKbd(h, "⌥⌘C"),
            (["autonomous", "take-control", "watch-and-teach"] as const).map((mode) =>
              h.button
                .key(mode)
                .attrs({ type: "button", "data-testid": `control-mode-${mode}`, "aria-pressed": `${model.controlMode === mode}` })
                .style(wbButtonStyle({ variant: model.controlMode === mode ? (mode === "autonomous" ? "ultra" : "ok") : "subtle", compact: true }))
                .on("click", MicroVmHudMessage.SelectedControlMode({ mode }))
                .children(
                  Icon(h, { name: mode === "take-control" ? "hand" : mode === "watch-and-teach" ? "eye" : "bot", size: 14 }),
                  mode === "autonomous" ? "Autonomous" : mode === "take-control" ? "Take Control" : `Watch & Teach (${model.taughtStepCount})`
                )
            )
          )
        ),
        h.div.style({ position: "relative", padding: "14px", display: "flex", flexDirection: "column", gap: "10px", opacity: model.refusalOffSpace ? "0.48" : "1" }).children(
          model.refusalSecureInput
            ? h.div.style({ padding: "9px 11px", borderRadius: "8px", backgroundColor: WB_COLORS.alertBg, border: `1px solid ${WB_COLORS.alertBorder}`, color: WB_COLORS.alert, fontFamily: WB_FONTS.mono, fontSize: "11.5px" }).children(
                "HARD ABORT [secure_input_active]: macOS Keychain / Password SecureEventInput active -> 0 retries, synthesis channel sealed."
              )
            : null,
          model.refusalUserTyping
            ? h.div.style({ display: "flex", alignItems: "center", justifyContent: "space-between", gap: "8px", flexWrap: "wrap", padding: "8px 10px", borderRadius: "8px", backgroundColor: WB_COLORS.warnBg, border: `1px solid ${WB_COLORS.warnBorder}` }).children(
                h.span.style({ fontFamily: WB_FONTS.mono, fontSize: "11.5px", color: WB_COLORS.warn }).children(
                  `BACKOFF [user_actively_typing]: window ${model.typingRetryStep}/6 × 400ms (${model.typingRetryStep * 400}ms / 2400ms typingWaitAllowance)`
                ),
                h.button.attrs({ type: "button" }).style(wbButtonStyle({ variant: "warn", compact: true, mono: true })).on("click", MicroVmHudMessage.SteppedTypingBackoff()).children("Step +400ms")
              )
            : null,
          model.refusalOffSpace
            ? h.div.style({ padding: "8px 10px", borderRadius: "8px", backgroundColor: WB_COLORS.alertBg, border: `1px solid ${WB_COLORS.alertBorder}`, fontFamily: WB_FONTS.mono, fontSize: "11.5px", color: WB_COLORS.alert }).children(
                "FAIL-CLOSED [off_space_containment_unverifiable]: CGWindowID #7204 moved to unverified macOS Space; blind synthesis refused."
              )
            : null,
          h.div.style({ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(240px, 1fr))", gap: "10px", alignItems: "stretch" }).children(
            h.div.style({ padding: "10px", borderRadius: "8px", backgroundColor: WB_COLORS.surface1, border: `1px solid ${WB_COLORS.hairline}`, display: "flex", flexDirection: "column", gap: "6px" }).children(
              h.span.style({ fontSize: "11.5px", color: WB_COLORS.inkMuted }).children("Target AXAction Region · Reconcile Batch #409"),
              h.div.style({ display: "flex", gap: "6px", flexWrap: "wrap" }).children(
                h.button.attrs({ type: "button", "data-testid": "record-teach-step" }).style(wbButtonStyle({ variant: "ok", compact: true })).on("click", MicroVmHudMessage.RecordedTeachDemoStep()).children(
                  Icon(h, { name: "crosshair", size: 14 }),
                  "Record AX Click Demo"
                )
              )
            ),
            h.div
              .attrs({ "data-testid": "foreign-pid-target-region" })
              .style({
                position: "relative",
                padding: "10px",
                borderRadius: "8px",
                border: `1px solid ${model.refusalForeignPid ? WB_COLORS.alertBorder : WB_COLORS.hairline}`,
                backgroundColor: WB_COLORS.surface1,
                backgroundImage: model.refusalForeignPid
                  ? "repeating-linear-gradient(135deg, rgba(240, 100, 88, 0.24) 0px, rgba(240, 100, 88, 0.24) 8px, rgba(18, 18, 22, 0.90) 8px, rgba(18, 18, 22, 0.90) 16px)"
                  : "none"
              })
              .children(
                h.div.style({ fontFamily: WB_FONTS.mono, fontSize: "11.5px", color: model.refusalForeignPid ? WB_COLORS.alert : WB_COLORS.inkPrimary }).children(
                  model.refusalForeignPid
                    ? "OCCLUDED [hit_test_foreign_pid]: Foreign PID 9104 toast covers (518,214) -> diagonal hatched mask blocks click"
                    : "Click Target (518, 214) · Z-order verified PID 48210 clear"
                )
              )
          ),
          model.refusalSheetModal
            ? h.div.style({ display: "flex", alignItems: "center", justifyContent: "space-between", gap: "8px", flexWrap: "wrap", padding: "9px 11px", borderRadius: "8px", backgroundColor: WB_COLORS.surface2, border: `1px solid ${WB_COLORS.warnBorder}` }).children(
                h.span.style({ fontSize: "12px", color: WB_COLORS.inkPrimary }).children('AXSheet Detected: "Save changes to Q4 Closing.sheet before closing?" -> Paused & Escalated'),
                h.button.attrs({ type: "button" }).style(wbButtonStyle({ variant: "warn", compact: true })).on("click", MicroVmHudMessage.ToggledRefusal({ id: "sheet_or_modal_on_target_window" })).children("Resolve Sheet")
              )
            : null
        )
      ),
    // 3) Interactive 5-Refusal Trigger Console
    h.div.style(sectionCardStyle).children(
      h.div.style({ display: "flex", alignItems: "center", justifyContent: "space-between", gap: "8px", flexWrap: "wrap" }).children(
        h.span.style({ fontWeight: "600", color: WB_COLORS.inkPrimary }).children("Interactive 5-Refusal OS Safety Gate Console"),
        h.button.attrs({ type: "button", "data-testid": "clear-all-refusals" }).style(wbButtonStyle({ variant: "ghost", compact: true })).on("click", MicroVmHudMessage.ClearedAllRefusals()).children("Clear All Refusals")
      ),
      h.div.style({ display: "flex", gap: "6px", flexWrap: "wrap" }).children(
        REFUSAL_ORDER.map((id) => {
          const active = isRefusalActive(model, id)
          const spec = REFUSAL_CATALOG[id]
          return h.button
            .key(id)
            .attrs({ type: "button", "data-testid": `toggle-refusal-${id}`, "aria-pressed": `${active}` })
            .style(wbButtonStyle({ variant: active ? spec.severity : "subtle", compact: true, mono: true }))
            .on("click", MicroVmHudMessage.ToggledRefusal({ id }))
            .children(Icon(h, { name: spec.icon, size: 14 }), `${spec.title}: ${active ? "ON" : "OFF"}`)
        })
      ),
      h.div.style({ padding: "9px 11px", borderRadius: "8px", backgroundColor: WB_COLORS.surface1, border: `1px solid ${WB_COLORS.hairline}`, display: "flex", flexDirection: "column", gap: "4px", fontSize: "12px" }).children(
        h.div.style({ display: "flex", alignItems: "center", justifyContent: "space-between", gap: "8px", flexWrap: "wrap" }).children(
          h.span.style({ fontFamily: WB_FONTS.mono, fontWeight: "600", color: WB_COLORS.inkPrimary }).children(focusedSpec.title),
          wbBadge(h, { label: focusedSpec.retryPolicy, tone: focusedSpec.severity, mono: true })
        ),
        h.div.style({ fontFamily: WB_FONTS.mono, fontSize: "11px", color: WB_COLORS.info }).children(`OS Signal: ${focusedSpec.osProbe}`),
        h.div.style({ color: WB_COLORS.inkBody }).children(focusedSpec.behavior)
      )
    )
  )
}

export const MicroVmAndComputerUseSafetyHud = Html.component({
  name: "MicroVmAndComputerUseSafetyHud",
  props: MicroVmAndComputerUseSafetyHudProps,
  model: MicroVmHudModel,
  message: MicroVmHudMessage,
  restore: false
}).make({
  init: ({ props }) => ({
    activeMode: props.activeMode,
    tickPhase: 1,
    vmState: props.vmState,
    hipaaWildcardStrip: props.hipaaWildcardStrip,
    hideJsonMask: props.hideJsonMask,
    simulatorDockOpen: props.simulatorDockOpen,
    simPortrait: true,
    simTapX: 142,
    simTapY: 268,
    cliEntries: [...INITIAL_CLI_SHIM_LOG],
    executionRung: props.executionRung,
    tripwireTripped: false,
    controlMode: props.controlMode,
    taughtStepCount: 2,
    selectedRefusal: props.refusalSecureInput ? "secure_input_active" : props.refusalForeignPid ? "hit_test_foreign_pid" : "user_actively_typing",
    typingRetryStep: 2,
    refusalSecureInput: props.refusalSecureInput,
    refusalUserTyping: props.refusalUserTyping,
    refusalForeignPid: props.refusalForeignPid,
    refusalSheetModal: props.refusalSheetModal,
    refusalOffSpace: props.refusalOffSpace
  }),
  subscriptions: ({ model, props }) => {
    const subs: Array<Subscription.Subscription<MicroVmHudMsg>> = [
      Subscription.make(
        "sync-microvm-safety-props",
        [
          props.activeMode,
          props.vmState,
          props.hipaaWildcardStrip,
          props.hideJsonMask,
          props.simulatorDockOpen,
          props.executionRung,
          props.controlMode,
          props.refusalSecureInput,
          props.refusalUserTyping,
          props.refusalForeignPid,
          props.refusalSheetModal,
          props.refusalOffSpace
        ],
        () => Stream.make(MicroVmHudMessage.SyncedFromProps())
      )
    ]
    if (model.refusalUserTyping || model.simulatorDockOpen) {
      subs.push(Subscription.make("hud-backoff-tick", Stream.tick("400 millis").pipe(Stream.as(MicroVmHudMessage.Ticked()))))
    }
    return subs
  },
  update: {
    SyncedFromProps: ($) =>
      $.evolve({
        activeMode: $.props.activeMode,
        vmState: $.props.vmState,
        hipaaWildcardStrip: $.props.hipaaWildcardStrip,
        hideJsonMask: $.props.hideJsonMask,
        simulatorDockOpen: $.props.simulatorDockOpen,
        executionRung: $.props.executionRung,
        controlMode: $.props.controlMode,
        refusalSecureInput: $.props.refusalSecureInput,
        refusalUserTyping: $.props.refusalUserTyping,
        refusalForeignPid: $.props.refusalForeignPid,
        refusalSheetModal: $.props.refusalSheetModal,
        refusalOffSpace: $.props.refusalOffSpace
      }),
    Ticked: ($) =>
      $.evolve({
        tickPhase: ($.model.tickPhase + 1) % 1000,
        typingRetryStep: $.model.refusalUserTyping ? ($.model.typingRetryStep % 6) + 1 : $.model.typingRetryStep
      }),
    SelectedMode: ($, { mode }) => $.evolve({ activeMode: mode }),
    SelectedVmState: ($, { state }) => $.evolve({ vmState: state }),
    SteppedVmLifecycle: ($) => {
      const idx = VM_STAGE_ORDER.indexOf($.model.vmState)
      const next = VM_STAGE_ORDER[(idx + 1) % VM_STAGE_ORDER.length] ?? "ready"
      return $.evolve({ vmState: next })
    },
    ResyncedHostSleepClock: ($) => $.evolve({ vmState: "ready" }),
    ToggledHipaaWildcardStrip: ($) => $.evolve({ hipaaWildcardStrip: !$.model.hipaaWildcardStrip }),
    ToggledHideJsonMask: ($) => $.evolve({ hideJsonMask: !$.model.hideJsonMask }),
    ToggledSimulatorDock: ($) => $.evolve({ simulatorDockOpen: !$.model.simulatorDockOpen }),
    ToggledSimOrientation: ($) => $.evolve({ simPortrait: !$.model.simPortrait }),
    TappedSimulatorSurface: ($, { x, y }) => $.evolve({ simTapX: x, simTapY: y }),
    TriggeredCliShimCommand: ($, { preset }) => {
      const nextId = `op-${$.model.cliEntries.length + 1}`
      const entry: CliShimEntry =
        preset === "pr-list"
          ? { id: nextId, cmd: "gh pr list --author @me", opClass: "scm.read", verdict: "allow", pkceStatus: "PKCE S256 host-proxied", timestamp: "14:22:18.044" }
          : { id: nextId, cmd: "gh repo delete openagents/staging-vm", opClass: "scm.admin.destructive", verdict: "ask-pending", pkceStatus: "PKCE token held at host gate", timestamp: "14:22:21.910" }
      return $.evolve({ cliEntries: [entry, ...$.model.cliEntries.slice(0, 5)] })
    },
    ResolvedCliAsk: ($, { id, approved }) =>
      $.evolve({
        cliEntries: $.model.cliEntries.map((e) =>
          e.id === id ? { ...e, verdict: approved ? "ask-approved" : "ask-denied", pkceStatus: approved ? "PKCE S256 released once" : "PKCE token withheld" } : e
        )
      }),
    SelectedExecutionRung: ($, { rung }) => $.evolve({ executionRung: rung }),
    ToggledForegroundTripwire: ($) => $.evolve({ tripwireTripped: !$.model.tripwireTripped }),
    SelectedControlMode: ($, { mode }) => $.evolve({ controlMode: mode }),
    RecordedTeachDemoStep: ($) => $.evolve({ controlMode: "watch-and-teach", taughtStepCount: $.model.taughtStepCount + 1 }),
    ToggledRefusal: ($, { id }) =>
      $.evolve({
        selectedRefusal: id,
        refusalSecureInput: id === "secure_input_active" ? !$.model.refusalSecureInput : $.model.refusalSecureInput,
        refusalUserTyping: id === "user_actively_typing" ? !$.model.refusalUserTyping : $.model.refusalUserTyping,
        refusalForeignPid: id === "hit_test_foreign_pid" ? !$.model.refusalForeignPid : $.model.refusalForeignPid,
        refusalSheetModal: id === "sheet_or_modal_on_target_window" ? !$.model.refusalSheetModal : $.model.refusalSheetModal,
        refusalOffSpace: id === "off_space_containment_unverifiable" ? !$.model.refusalOffSpace : $.model.refusalOffSpace
      }),
    FocusedRefusalDetail: ($, { id }) => $.evolve({ selectedRefusal: id }),
    SteppedTypingBackoff: ($) => $.evolve({ typingRetryStep: ($.model.typingRetryStep % 6) + 1 }),
    ClearedAllRefusals: ($) =>
      $.evolve({
        tripwireTripped: false,
        refusalSecureInput: false,
        refusalUserTyping: false,
        refusalForeignPid: false,
        refusalSheetModal: false,
        refusalOffSpace: false
      })
  },
  view: (h, model) =>
    h.div
      .attrs({ "data-words": "skip", "data-testid": "microvm-computer-use-hud-root" })
      .style(wbStageStyle)
      .children(
        h.div.style(wbTopChromeStyle).children(
          h.div.style({ display: "flex", alignItems: "center", gap: "8px", flexWrap: "wrap" }).children(
            wbBadge(h, { label: "Micro-VM Sandbox & OS Safety Gate", tone: "info", ring: { state: "working" } }),
            wbBadge(h, { label: `VM: ${VM_STAGE_META[model.vmState].label}`, tone: VM_STAGE_META[model.vmState].badgeTone, mono: true })
          ),
          h.div.style({ display: "flex", alignItems: "center", gap: "6px", flexWrap: "wrap" }).children(
            h.button
              .attrs({ type: "button", "data-testid": "tab-micro-vm", "aria-pressed": `${model.activeMode === "micro-vm"}` })
              .style(wbButtonStyle({ variant: model.activeMode === "micro-vm" ? "primary" : "subtle", compact: true }))
              .on("click", MicroVmHudMessage.SelectedMode({ mode: "micro-vm" }))
              .children(Icon(h, { name: "cpu", size: 14 }), "Rootless Micro-VM & IOSurface Sim"),
            h.button
              .attrs({ type: "button", "data-testid": "tab-computer-use-hud", "aria-pressed": `${model.activeMode === "computer-use-hud"}` })
              .style(wbButtonStyle({ variant: model.activeMode === "computer-use-hud" ? "primary" : "subtle", compact: true }))
              .on("click", MicroVmHudMessage.SelectedMode({ mode: "computer-use-hud" }))
              .children(Icon(h, { name: "shield", size: 14 }), "Computer-Use HUD & 5-Refusal Gate")
          )
        ),
        model.activeMode === "micro-vm" ? renderMicroVmTab(h, model) : renderComputerUseSafetyTab(h, model)
      )
})
