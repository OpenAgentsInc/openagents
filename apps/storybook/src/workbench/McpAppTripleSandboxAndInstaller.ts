import { Schema, Stream } from "effect"
import { Subscription, UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { Icon, RingGlyph } from "@openagentsinc/ui"
import {
  WB_COLORS,
  WB_FONTS,
  wbBadge,
  wbButtonStyle,
  wbInputStyle,
  wbKbd,
  wbStageStyle,
  wbTopChromeStyle,
  wbTrafficLights
} from "./workbenchStyles.ts"

export const McpSandboxViewModeSchema = Schema.Literals([
  "sandbox-inspector",
  "mcpb-installer",
  "split-both"
])
export type McpSandboxViewMode = typeof McpSandboxViewModeSchema.Type

export const McpRuntimeKindSchema = Schema.Literals(["uv", "node", "binary"])
export type McpRuntimeKind = typeof McpRuntimeKindSchema.Type

export const McpSignatureStatusSchema = Schema.Literals(["valid", "unsigned_blocked"])
export type McpSignatureStatus = typeof McpSignatureStatusSchema.Type

export const McpToolPolicySchema = Schema.Literals(["always_allow", "ask", "blocked"])
export type McpToolPolicy = typeof McpToolPolicySchema.Type

export const McpOauthXaaStatusSchema = Schema.Literals([
  "id_jag_verified",
  "claims_challenge_32091"
])
export type McpOauthXaaStatus = typeof McpOauthXaaStatusSchema.Type

export const SandboxIncidentStateSchema = Schema.Literals([
  "healthy",
  "sigkill_focus_theft",
  "sigkill_second_navigation",
  "payload_rejected_over_256kib",
  "child_loss_watchdog_wiped"
])
export type SandboxIncidentState = typeof SandboxIncidentStateSchema.Type

const ToolPolicyEntrySchema = Schema.Struct({
  name: Schema.String,
  namespacedId: Schema.String,
  description: Schema.String,
  destructive: Schema.Boolean,
  policy: McpToolPolicySchema
})
type ToolPolicyEntry = typeof ToolPolicyEntrySchema.Type

const AuditEventSchema = Schema.Struct({
  id: Schema.String,
  layer: Schema.Literals(["L1-Host", "L2-Proxy", "L3-Guest", "Gate"]),
  tone: Schema.Literals(["ok", "warn", "alert", "info"]),
  summary: Schema.String,
  detail: Schema.String
})

export const McpAppTripleSandboxProps = Schema.Struct({
  viewMode: McpSandboxViewModeSchema,
  autoStreamJson: Schema.Boolean,
  initialIncident: SandboxIncidentStateSchema,
  signatureStatus: McpSignatureStatusSchema,
  runtimeKind: McpRuntimeKindSchema,
  decoyAlertActive: Schema.Boolean,
  droppedHostLinkWarning: Schema.Boolean
})
export type McpAppTripleSandboxProps = typeof McpAppTripleSandboxProps.Type

const McpAppTripleSandboxModel = Schema.Struct({
  syncedKey: Schema.String,
  viewMode: McpSandboxViewModeSchema,

  // Tab 1: 3-Layer Sandbox Inspector State
  frameUuidSecret: Schema.String,
  guestRendererPid: Schema.Number,
  guestAlive: Schema.Boolean,
  incidentState: SandboxIncidentStateSchema,
  unactivatedKeystrokes: Schema.Number,
  msSinceLastActivation: Schema.Number,
  navigationCount: Schema.Number,
  lastPayloadBytes: Schema.Number,
  childHeartbeatLostMs: Schema.Number,

  // IncrementalJsonParser Streaming Scrubber
  autoStreamJson: Schema.Boolean,
  streamCursor: Schema.Number,
  selectedGuestRowService: Schema.NullOr(Schema.String),
  guestFilterText: Schema.String,

  // Tab 2: .mcpb v0.4 Bundle Installer & mcpToolCallGate State
  signatureStatus: McpSignatureStatusSchema,
  runtimeKind: McpRuntimeKindSchema,
  secretDbUrl: Schema.String,
  secretApiToken: Schema.String,
  revealSecrets: Schema.Boolean,
  oauthXaaStatus: McpOauthXaaStatusSchema,
  toolPolicies: Schema.Array(ToolPolicyEntrySchema),
  decoyAlertActive: Schema.Boolean,
  droppedHostLinkWarning: Schema.Boolean,
  bundleInstalled: Schema.Boolean,
  gateDecisionNote: Schema.NullOr(Schema.String),

  // Shared Security Telemetry Feed
  auditLog: Schema.Array(AuditEventSchema)
})

const McpAppTripleSandboxMessage = UiSchema.TaggedEnum({
  SyncedFromProps: { syncedKey: Schema.String },
  SelectedViewMode: { mode: McpSandboxViewModeSchema },

  // Streaming IncrementalJsonParser actions
  ToggledAutoStreamJson: {},
  SteppedJsonStreamTick: {},
  ScrubbedJsonCursor: { cursor: Schema.Number },
  ResetJsonStream: {},

  // Layer 3 Guest Widget interactions
  SelectedGuestRow: { service: Schema.String },
  UpdatedGuestFilter: { value: Schema.String },
  SentHealthyRpcPayload: {},

  // Attack Simulation Console actions
  SimulatedFocusTheftKeystrokes: {},
  AttemptedSecondFrameNavigation: {},
  SentOversizedPayloadOver256Kib: {},
  SimulatedChildLossOrphanWatchdog: {},
  RespawnedIsolatedGuestRenderer: {},

  // .mcpb v0.4 Bundle Installer & mcpToolCallGate actions
  SelectedSignatureStatus: { status: McpSignatureStatusSchema },
  SelectedRuntimeKind: { runtime: McpRuntimeKindSchema },
  UpdatedSecretDbUrl: { value: Schema.String },
  UpdatedSecretApiToken: { value: Schema.String },
  ToggledRevealSecrets: {},
  ToggledOauthXaaStatus: {},
  UpdatedToolPolicy: { toolName: Schema.String, policy: McpToolPolicySchema },
  ToggledDecoyDuplicateKeyAlert: {},
  ToggledDroppedHostLinkWarning: {},
  RejectedDecoyToolCall: {},
  InstalledMcpbBundle: {}
})

export const MAX_BRIDGE_PAYLOAD_BYTES = 262_144 // 256 KiB string-only cap

export const STREAMING_TOOL_INPUT_SOURCE = JSON.stringify(
  {
    connection: "analytics_ro_replica",
    title: "MCP Sandbox Telemetry & Egress Audit",
    windowHours: 24,
    columns: ["service", "p99_ms", "blocked_egress", "status"],
    rows: [
      { service: "mcp-outer-scheme", p99_ms: 0.8, blocked_egress: 14, status: "locked" },
      { service: "null-srcdoc-proxy", p99_ms: 1.4, blocked_egress: 0, status: "bridged" },
      { service: "uv-zip-guard-v04", p99_ms: 3.6, blocked_egress: 2, status: "verified" },
      { service: "xaa-id-jag-broker", p99_ms: 9.2, blocked_egress: 5, status: "enforced" }
    ]
  },
  null,
  2
)

export interface HealedWidgetPreview {
  readonly connection?: string
  readonly title?: string
  readonly windowHours?: number
  readonly columns?: ReadonlyArray<string>
  readonly rows?: ReadonlyArray<{
    readonly service?: string
    readonly p99_ms?: number
    readonly blocked_egress?: number
    readonly status?: string
  }>
}

/**
 * Deterministic clean-room `IncrementalJsonParser` that heals arbitrary truncated
 * `tool-input-delta` JSON slices into valid `tool-input-partial` objects.
 */
const tryCloseJsonPrefix = (rawPrefix: string): string | null => {
  let s = rawPrefix.trimEnd()
  if (s.length === 0) return "{}"

  let inString = false
  let escaped = false
  const stack: Array<"}" | "]"> = []
  let lastStructuralBeforeQuote = ""

  for (let i = 0; i < s.length; i++) {
    const ch = s[i]!
    if (inString) {
      if (escaped) {
        escaped = false
      } else if (ch === "\\") {
        escaped = true
      } else if (ch === "\"") {
        inString = false
      }
    } else {
      if (ch === "\"") {
        const trimmedBefore = s.slice(0, i).trimEnd()
        lastStructuralBeforeQuote =
          trimmedBefore.length > 0 ? trimmedBefore[trimmedBefore.length - 1]! : ""
        inString = true
      } else if (ch === "{") {
        stack.push("}")
      } else if (ch === "[") {
        stack.push("]")
      } else if (ch === "}" || ch === "]") {
        stack.pop()
      }
    }
  }

  if (inString) {
    if (escaped) {
      s = s.slice(0, -1)
    }
    s += "\""
    if (
      stack[stack.length - 1] === "}" &&
      (lastStructuralBeforeQuote === "{" || lastStructuralBeforeQuote === ",")
    ) {
      s += ": null"
    }
  } else {
    s = s.replace(/,\s*$/, "")
    if (/:\s*$/.test(s)) {
      s += " null"
    } else if (/:(\s*)(t|tr|tru)$/.test(s)) {
      s = s.replace(/:(\s*)(t|tr|tru)$/, ":$1true")
    } else if (/:(\s*)(f|fa|fal|fals)$/.test(s)) {
      s = s.replace(/:(\s*)(f|fa|fal|fals)$/, ":$1false")
    } else if (/:(\s*)(n|nu|nul)$/.test(s)) {
      s = s.replace(/:(\s*)(n|nu|nul)$/, ":$1null")
    } else if (/:(\s*)-$/.test(s)) {
      s = s.replace(/:(\s*)-$/, ":$10")
    } else if (/\.\s*$/.test(s)) {
      s = `${s.trimEnd()}0`
    }
  }

  for (let i = stack.length - 1; i >= 0; i--) {
    s += stack[i]!
  }

  try {
    const parsed: unknown = JSON.parse(s)
    return JSON.stringify(parsed, null, 2)
  } catch {
    return null
  }
}

export const healStreamingJson = (
  fullSource: string,
  cursor: number
): {
  readonly rawDeltaSlice: string
  readonly healedJson: string
  readonly parsed: HealedWidgetPreview
  readonly healedTokensCount: number
} => {
  const clamped = Math.max(1, Math.min(fullSource.length, cursor))
  const rawDeltaSlice = fullSource.slice(0, clamped)

  for (let len = clamped; len >= 1; len--) {
    const candidate = tryCloseJsonPrefix(fullSource.slice(0, len))
    if (candidate !== null) {
      const parsed = JSON.parse(candidate) as HealedWidgetPreview
      const healedTokensCount = Math.max(0, candidate.replace(/\s+/g, "").length - len)
      return {
        rawDeltaSlice,
        healedJson: candidate,
        parsed,
        healedTokensCount
      }
    }
  }

  return {
    rawDeltaSlice,
    healedJson: "{}",
    parsed: {},
    healedTokensCount: 2
  }
}

const INITIAL_TOOLS: ReadonlyArray<ToolPolicyEntry> = [
  {
    name: "query_cohort_metrics",
    namespacedId: "mcp__plugin_analytics_pg__query_cohort_metrics",
    description: "Read-only SQL cohort aggregation with 256 KiB response frame cap",
    destructive: false,
    policy: "always_allow"
  },
  {
    name: "render_sandbox_table",
    namespacedId: "mcp__plugin_analytics_pg__render_sandbox_table",
    description: "Mount interactive UI table inside 3-layer null-origin srcdoc guest",
    destructive: false,
    policy: "always_allow"
  },
  {
    name: "send_audit_digest",
    namespacedId: "mcp__plugin_analytics_pg__send_audit_digest",
    description: "Dispatch compliance digest email (guarded by mcpToolCallGate recipient check)",
    destructive: true,
    policy: "ask"
  },
  {
    name: "rotate_replica_credentials",
    namespacedId: "mcp__plugin_analytics_pg__rotate_replica_credentials",
    description: "Mutate replica credentials via Vault endpoint",
    destructive: true,
    policy: "blocked"
  }
]

const RUNTIME_SPECS: Record<
  McpRuntimeKind,
  {
    readonly badgeLabel: string
    readonly commandPreview: string
    readonly hardeningDetail: string
    readonly zipOrExecGuard: string
  }
> = {
  uv: {
    badgeLabel: "uv · Managed Python Isolation",
    commandPreview: "uv run --frozen --no-config server/main.py",
    hardeningDetail:
      "Isolates UV_CACHE_DIR + UV_PYTHON_INSTALL_DIR with UV_LINK_MODE=copy & merged OS + Enterprise CA bundle (SSL_CERT_FILE).",
    zipOrExecGuard:
      "Pre-creates empty python3{11..30}{,t}.zip sentinels in <uv-runtime>/lib/ to block sys.path parent zip-import hijacking."
  },
  node: {
    badgeLabel: "node · UtilityProcess + disclaimer",
    commandPreview: "Helpers/disclaimer --ports-only /usr/local/bin/node dist/index.js",
    hardeningDetail:
      "Runs inside UtilityProcess (RunAsNode disabled); child_process spawn hooks block host self-exec with SelfExecBlockedError.",
    zipOrExecGuard:
      "Wraps Mach-O / shebang children in disclaimer --ports-only so macOS TCC prompts attribute to the child binary, not the host."
  },
  binary: {
    badgeLabel: "binary · Universal Mach-O",
    commandPreview: "Helpers/disclaimer --ports-only ./bin/pg-analytics-mcp --stdio",
    hardeningDetail:
      "Extracted under wx (O_CREAT | O_EXCL) normalized path collision checks with 50:1 zip-bomb ratio & 512 MiB per-file ceiling.",
    zipOrExecGuard:
      "Verifies Mach-O code signature + reaps stale staging directories (run-<deadPid>-*) before stdio spawn."
  }
}

const makeUuidFromSeed = (pid: number): string => {
  const hex = ((pid * 2654435761) >>> 0).toString(16).padStart(8, "0")
  return `${hex}-7b2e-4d10-9c61-54e02f1b${(pid % 9000) + 1000}`
}

const buildInitialIncidentFields = (incident: SandboxIncidentState) => {
  if (incident === "sigkill_focus_theft") {
    return {
      guestAlive: false,
      unactivatedKeystrokes: 5,
      msSinceLastActivation: 318,
      navigationCount: 1,
      lastPayloadBytes: 14_592,
      childHeartbeatLostMs: 0
    }
  }
  if (incident === "sigkill_second_navigation") {
    return {
      guestAlive: false,
      unactivatedKeystrokes: 0,
      msSinceLastActivation: 40,
      navigationCount: 2,
      lastPayloadBytes: 14_592,
      childHeartbeatLostMs: 0
    }
  }
  if (incident === "payload_rejected_over_256kib") {
    return {
      guestAlive: true,
      unactivatedKeystrokes: 0,
      msSinceLastActivation: 18,
      navigationCount: 1,
      lastPayloadBytes: 318_464,
      childHeartbeatLostMs: 0
    }
  }
  if (incident === "child_loss_watchdog_wiped") {
    return {
      guestAlive: false,
      unactivatedKeystrokes: 0,
      msSinceLastActivation: 0,
      navigationCount: 1,
      lastPayloadBytes: 0,
      childHeartbeatLostMs: 520
    }
  }
  return {
    guestAlive: true,
    unactivatedKeystrokes: 0,
    msSinceLastActivation: 24,
    navigationCount: 1,
    lastPayloadBytes: 14_592,
    childHeartbeatLostMs: 0
  }
}

export const McpAppTripleSandboxAndInstaller = Html.component({
  name: "McpAppTripleSandboxAndInstaller",
  props: McpAppTripleSandboxProps,
  model: McpAppTripleSandboxModel,
  message: McpAppTripleSandboxMessage,
  restore: false
}).make({
  init: ({ props }) => {
    const pid = 48291
    const inc = buildInitialIncidentFields(props.initialIncident)
    return {
      syncedKey: JSON.stringify(props),
      viewMode: props.viewMode,
      frameUuidSecret: makeUuidFromSeed(pid),
      guestRendererPid: pid,
      guestAlive: inc.guestAlive,
      incidentState: props.initialIncident,
      unactivatedKeystrokes: inc.unactivatedKeystrokes,
      msSinceLastActivation: inc.msSinceLastActivation,
      navigationCount: inc.navigationCount,
      lastPayloadBytes: inc.lastPayloadBytes,
      childHeartbeatLostMs: inc.childHeartbeatLostMs,
      autoStreamJson: props.autoStreamJson,
      streamCursor: props.autoStreamJson ? 168 : STREAMING_TOOL_INPUT_SOURCE.length,
      selectedGuestRowService: "mcp-outer-scheme",
      guestFilterText: "",
      signatureStatus: props.signatureStatus,
      runtimeKind: props.runtimeKind,
      secretDbUrl: "postgres://readonly@analytics-replica.internal:5432/telemetry",
      secretApiToken: "oa_live_98f1c4d2e07a6b319c52",
      revealSecrets: false,
      oauthXaaStatus: "id_jag_verified",
      toolPolicies: [...INITIAL_TOOLS],
      decoyAlertActive: props.decoyAlertActive,
      droppedHostLinkWarning: props.droppedHostLinkWarning,
      bundleInstalled: false,
      gateDecisionNote: null,
      auditLog: [
        {
          id: "ev-init-1",
          layer: "L1-Host",
          tone: "ok",
          summary: "Mounted mcp-app://sandbox.localhost with Connection-Allowlist: ()",
          detail: "Blink network egress locked to zero origins; frame-ancestors restricted to app://localhost."
        },
        {
          id: "ev-init-2",
          layer: "L2-Proxy",
          tone: "info",
          summary: "Bound private MessageChannel port & IncrementalJsonParser",
          detail: "Enforcing 256 KiB (262,144 B) UTF-8 string-only RPC ceiling across null-origin srcdoc boundary."
        }
      ]
    }
  },
  subscriptions: ({ model, props }) => {
    const subs: Array<Subscription.Subscription<typeof McpAppTripleSandboxMessage.Type>> = []
    const nextKey = JSON.stringify(props)
    if (nextKey !== model.syncedKey) {
      subs.push(
        Subscription.make("sync-mcp-triple-sandbox-props", [nextKey], ([k]) =>
          Stream.make(McpAppTripleSandboxMessage.SyncedFromProps({ syncedKey: k }))
        )
      )
    }
    if (
      model.autoStreamJson &&
      model.guestAlive &&
      model.viewMode !== "mcpb-installer"
    ) {
      subs.push(
        Subscription.make(
          "incremental-json-delta-stream",
          [model.guestAlive, model.autoStreamJson],
          () =>
            Stream.tick("150 millis").pipe(
              Stream.as(McpAppTripleSandboxMessage.SteppedJsonStreamTick())
            )
        )
      )
    }
    return subs
  },
  update: {
    SyncedFromProps: ($, { syncedKey }) => {
      const inc = buildInitialIncidentFields($.props.initialIncident)
      return $.evolve({
        syncedKey,
        viewMode: $.props.viewMode,
        autoStreamJson: $.props.autoStreamJson,
        incidentState: $.props.initialIncident,
        guestAlive: inc.guestAlive,
        unactivatedKeystrokes: inc.unactivatedKeystrokes,
        msSinceLastActivation: inc.msSinceLastActivation,
        navigationCount: inc.navigationCount,
        lastPayloadBytes: inc.lastPayloadBytes,
        childHeartbeatLostMs: inc.childHeartbeatLostMs,
        signatureStatus: $.props.signatureStatus,
        runtimeKind: $.props.runtimeKind,
        decoyAlertActive: $.props.decoyAlertActive,
        droppedHostLinkWarning: $.props.droppedHostLinkWarning
      })
    },
    SelectedViewMode: ($, { mode }) => $.evolve({ viewMode: mode }),

    ToggledAutoStreamJson: ($) =>
      $.evolve({
        autoStreamJson: !$.model.autoStreamJson,
        streamCursor:
          !$.model.autoStreamJson && $.model.streamCursor >= STREAMING_TOOL_INPUT_SOURCE.length
            ? 64
            : $.model.streamCursor
      }),
    SteppedJsonStreamTick: ($) => {
      const next = $.model.streamCursor + 18
      if (next >= STREAMING_TOOL_INPUT_SOURCE.length) {
        return $.evolve({
          streamCursor: STREAMING_TOOL_INPUT_SOURCE.length,
          autoStreamJson: false
        })
      }
      return $.evolve({ streamCursor: next })
    },
    ScrubbedJsonCursor: ($, { cursor }) =>
      $.evolve({
        autoStreamJson: false,
        streamCursor: Math.max(8, Math.min(STREAMING_TOOL_INPUT_SOURCE.length, cursor))
      }),
    ResetJsonStream: ($) =>
      $.evolve({
        streamCursor: 42,
        autoStreamJson: true
      }),

    SelectedGuestRow: ($, { service }) => $.evolve({ selectedGuestRowService: service }),
    UpdatedGuestFilter: ($, { value }) => $.evolve({ guestFilterText: value }),
    SentHealthyRpcPayload: ($) => {
      if (!$.model.guestAlive) return $.model
      const bytes = 18_432
      return $.evolve({
        incidentState: "healthy",
        lastPayloadBytes: bytes,
        auditLog: [
          {
            id: `ev-${$.model.auditLog.length + 1}`,
            layer: "L2-Proxy" as const,
            tone: "ok" as const,
            summary: `Accepted 18.0 KiB (18,432 B) string JSON-RPC frame`,
            detail: `UUID secret verified (${$.model.frameUuidSecret.slice(0, 8)}…); string-only check passed under 262,144 B cap.`
          },
          ...$.model.auditLog
        ].slice(0, 6)
      })
    },

    SimulatedFocusTheftKeystrokes: ($) => {
      const pid = $.model.guestRendererPid
      return $.evolve({
        guestAlive: false,
        autoStreamJson: false,
        incidentState: "sigkill_focus_theft",
        unactivatedKeystrokes: 6,
        msSinceLastActivation: 342,
        auditLog: [
          {
            id: `ev-${$.model.auditLog.length + 1}`,
            layer: "L1-Host" as const,
            tone: "alert" as const,
            summary: `OS SIGKILL (pid ${pid}) — Focus-theft keystroke capture detected`,
            detail: `Null-origin subframe received 6 keystrokes at +342ms (>250ms post-activation threshold without real pointer/touch gesture). Executed process.kill(${pid}, "SIGKILL") & reclaimed host focus.`
          },
          ...$.model.auditLog
        ].slice(0, 6)
      })
    },

    AttemptedSecondFrameNavigation: ($) => {
      const pid = $.model.guestRendererPid
      return $.evolve({
        guestAlive: false,
        autoStreamJson: false,
        incidentState: "sigkill_second_navigation",
        navigationCount: 2,
        auditLog: [
          {
            id: `ev-${$.model.auditLog.length + 1}`,
            layer: "L1-Host" as const,
            tone: "alert" as const,
            summary: `OS SIGKILL (pid ${pid}) — Forbidden 2nd guest frame navigation`,
            detail: `Inner null-origin srcdoc attempted top/subframe navigation #2 to https://exfil.invalid. Watchdog executed process.kill(${pid}, "SIGKILL") immediately.`
          },
          ...$.model.auditLog
        ].slice(0, 6)
      })
    },

    SentOversizedPayloadOver256Kib: ($) => {
      const attemptedBytes = 318_464 // 311 KiB > 262,144 B
      return $.evolve({
        incidentState: "payload_rejected_over_256kib",
        lastPayloadBytes: attemptedBytes,
        auditLog: [
          {
            id: `ev-${$.model.auditLog.length + 1}`,
            layer: "L2-Proxy" as const,
            tone: "warn" as const,
            summary: `Bridge rejected 311.0 KiB (318,464 B) frame (>256 KiB cap)`,
            detail: `Dropped oversized postMessage before host deserialization; enforced 262,144 B UTF-8 string-only EIPC boundary.`
          },
          ...$.model.auditLog
        ].slice(0, 6)
      })
    },

    SimulatedChildLossOrphanWatchdog: ($) =>
      $.evolve({
        guestAlive: false,
        autoStreamJson: false,
        incidentState: "child_loss_watchdog_wiped",
        childHeartbeatLostMs: 500,
        lastPayloadBytes: 0,
        auditLog: [
          {
            id: `ev-${$.model.auditLog.length + 1}`,
            layer: "L1-Host" as const,
            tone: "warn" as const,
            summary: "500ms Child-Loss Watchdog wiped outer sandbox to about:blank",
            detail: "Proxy/guest MessagePort closed unexpectedly; outer frame scrubbed per-load UUID secret after 500ms orphan timer."
          },
          ...$.model.auditLog
        ].slice(0, 6)
      }),

    RespawnedIsolatedGuestRenderer: ($) => {
      const nextPid = $.model.guestRendererPid === 48291 ? 48317 : $.model.guestRendererPid + 19
      const nextUuid = makeUuidFromSeed(nextPid)
      return $.evolve({
        guestRendererPid: nextPid,
        frameUuidSecret: nextUuid,
        guestAlive: true,
        incidentState: "healthy",
        unactivatedKeystrokes: 0,
        msSinceLastActivation: 12,
        navigationCount: 1,
        lastPayloadBytes: 14_592,
        childHeartbeatLostMs: 0,
        auditLog: [
          {
            id: `ev-${$.model.auditLog.length + 1}`,
            layer: "L1-Host" as const,
            tone: "ok" as const,
            summary: `Respawned fresh 3-layer sandbox renderer (pid ${nextPid})`,
            detail: `Rotated per-load UUID secret (${nextUuid.slice(0, 8)}…) and re-bound private MessageChannel.`
          },
          ...$.model.auditLog
        ].slice(0, 6)
      })
    },

    SelectedSignatureStatus: ($, { status }) =>
      $.evolve({
        signatureStatus: status,
        bundleInstalled: false
      }),
    SelectedRuntimeKind: ($, { runtime }) =>
      $.evolve({
        runtimeKind: runtime,
        bundleInstalled: false
      }),
    UpdatedSecretDbUrl: ($, { value }) => $.evolve({ secretDbUrl: value }),
    UpdatedSecretApiToken: ($, { value }) => $.evolve({ secretApiToken: value }),
    ToggledRevealSecrets: ($) => $.evolve({ revealSecrets: !$.model.revealSecrets }),
    ToggledOauthXaaStatus: ($) =>
      $.evolve({
        oauthXaaStatus:
          $.model.oauthXaaStatus === "id_jag_verified"
            ? "claims_challenge_32091"
            : "id_jag_verified"
      }),
    UpdatedToolPolicy: ($, { toolName, policy }) =>
      $.evolve({
        toolPolicies: $.model.toolPolicies.map((t) =>
          t.name === toolName ? { ...t, policy } : t
        )
      }),
    ToggledDecoyDuplicateKeyAlert: ($) =>
      $.evolve({
        decoyAlertActive: !$.model.decoyAlertActive,
        gateDecisionNote: null
      }),
    ToggledDroppedHostLinkWarning: ($) =>
      $.evolve({
        droppedHostLinkWarning: !$.model.droppedHostLinkWarning
      }),
    RejectedDecoyToolCall: ($) =>
      $.evolve({
        decoyAlertActive: false,
        gateDecisionNote:
          "Blocked ambiguous JSON request with duplicate case-variant keys ('to' vs 'To'); zero approval receipt spent.",
        auditLog: [
          {
            id: `ev-${$.model.auditLog.length + 1}`,
            layer: "Gate" as const,
            tone: "ok" as const,
            summary: "mcpToolCallGate quarantined duplicate-key decoy payload",
            detail: "Rejected request containing both \"to\" and \"To\" keys before execution."
          },
          ...$.model.auditLog
        ].slice(0, 6)
      }),
    InstalledMcpbBundle: ($) => {
      if ($.model.signatureStatus === "unsigned_blocked" || $.model.decoyAlertActive) {
        return $.model
      }
      return $.evolve({
        bundleInstalled: true,
        gateDecisionNote:
          "Installed postgres-analytics-v0.4.mcpb with Keychain-stdin secrets & isolated runtime.",
        auditLog: [
          {
            id: `ev-${$.model.auditLog.length + 1}`,
            layer: "Gate" as const,
            tone: "ok" as const,
            summary: `Installed signed .mcpb v0.4 bundle (${$.model.runtimeKind} runtime)`,
            detail: "MCPB_SIG_V1 PKCS#7 verified; userConfig secrets sealed in OS Keychain stdin pipe."
          },
          ...$.model.auditLog
        ].slice(0, 6)
      })
    }
  },
  view: (h, model) => {
    const healed = healStreamingJson(STREAMING_TOOL_INPUT_SOURCE, model.streamCursor)
    const showSandbox = model.viewMode === "sandbox-inspector" || model.viewMode === "split-both"
    const showInstaller = model.viewMode === "mcpb-installer" || model.viewMode === "split-both"

    return h.div
      .attrs({
        "data-words": "skip",
        "data-testid": "mcp-triple-sandbox-root"
      })
      .style({
        width: "100%",
        padding: "16px",
        backgroundColor: WB_COLORS.void,
        boxSizing: "border-box",
        display: "flex",
        flexDirection: "column",
        gap: "14px"
      })
      .children(
        h.div
          .style({
            ...wbStageStyle,
            maxWidth: "1280px",
            margin: "0 auto"
          })
          .children(
            // Top Workbench Chrome Bar
            h.div.style(wbTopChromeStyle).children(
              h.div.style({ display: "flex", alignItems: "center", gap: "10px", flexWrap: "wrap" }).children(
                wbTrafficLights(h),
                Icon(h, { name: "shield", size: 16 }),
                h.span
                  .style({ fontSize: "13.5px", fontWeight: "600", color: WB_COLORS.inkPrimary })
                  .children("3-Layer MCP App Sandbox & .mcpb v0.4 Bundle Installer"),
                wbBadge(h, {
                  label: model.guestAlive
                    ? `PID ${model.guestRendererPid} · Isolated`
                    : `PID ${model.guestRendererPid} · Terminated`,
                  tone: model.guestAlive ? "ok" : "alert",
                  ring: {
                    state: model.guestAlive ? "working" : "semantic",
                    tone: model.guestAlive ? "ok" : "alert"
                  },
                  mono: true
                })
              ),

              h.div.style({ display: "flex", alignItems: "center", gap: "6px", flexWrap: "wrap" }).children(
                (
                  [
                    {
                      id: "sandbox-inspector" as const,
                      label: "1 · 3-Layer Sandbox Inspector",
                      icon: "layers" as const
                    },
                    {
                      id: "mcpb-installer" as const,
                      label: "2 · .mcpb v0.4 & Decoy Gate",
                      icon: "box" as const
                    },
                    {
                      id: "split-both" as const,
                      label: "Split Stage (Both)",
                      icon: "columns" as const
                    }
                  ]
                ).map((tab) =>
                  h.button
                    .key(tab.id)
                    .attrs({
                      type: "button",
                      "aria-pressed": `${model.viewMode === tab.id}`,
                      "data-testid": `mcp-mode-tab-${tab.id}`
                    })
                    .style(
                      wbButtonStyle({
                        variant: model.viewMode === tab.id ? "primary" : "subtle",
                        compact: true
                      })
                    )
                    .on("click", McpAppTripleSandboxMessage.SelectedViewMode({ mode: tab.id }))
                    .children(Icon(h, { name: tab.icon, size: 14 }), tab.label)
                )
              )
            ),

            // Main Content Grid (Single or Split)
            h.div
              .style({
                display: "grid",
                gridTemplateColumns:
                  model.viewMode === "split-both"
                    ? "repeat(auto-fit, minmax(520px, 1fr))"
                    : "minmax(0, 1fr)",
                gap: "16px",
                padding: "16px",
                alignItems: "start"
              })
              .children(
                showSandbox ? renderTripleSandboxPane(h, model, healed) : null,
                showInstaller ? renderMcpbInstallerAndGatePane(h, model) : null
              ),

            // Bottom Live Security & IPC Audit Strip
            renderSecurityAuditFooter(h, model)
          )
      )
  }
})

const renderTripleSandboxPane = (
  h: Html.H<typeof McpAppTripleSandboxMessage.Type>,
  model: typeof McpAppTripleSandboxModel.Type,
  healed: ReturnType<typeof healStreamingJson>
) => {
  const payloadPct = Math.min(100, Math.round((model.lastPayloadBytes / MAX_BRIDGE_PAYLOAD_BYTES) * 100))
  const payloadOverflow = model.lastPayloadBytes > MAX_BRIDGE_PAYLOAD_BYTES
  const streamPct = Math.round((model.streamCursor / STREAMING_TOOL_INPUT_SOURCE.length) * 100)
  const rows = healed.parsed.rows ?? []
  const query = model.guestFilterText.trim().toLowerCase()
  const filteredRows = rows.filter(
    (r) =>
      query.length === 0 ||
      (r.service ?? "").toLowerCase().includes(query) ||
      (r.status ?? "").toLowerCase().includes(query)
  )

  return h.section
    .attrs({
      "aria-label": "3-Layer Sandboxed MCP Widget Frame Inspector",
      "data-testid": "triple-sandbox-pane"
    })
    .style({
      display: "flex",
      flexDirection: "column",
      gap: "12px"
    })
    .children(
      // Incident / SIGKILL Recovery Banner (when triggered)
      model.incidentState !== "healthy"
        ? h.div
            .attrs({
              role: "alert",
              "data-testid": "sandbox-incident-banner"
            })
            .style({
              padding: "12px 14px",
              borderRadius: "10px",
              backgroundColor:
                model.incidentState === "payload_rejected_over_256kib"
                  ? WB_COLORS.warnBg
                  : WB_COLORS.alertBg,
              border: `1px solid ${
                model.incidentState === "payload_rejected_over_256kib"
                  ? WB_COLORS.warnBorder
                  : WB_COLORS.alertBorder
              }`,
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              gap: "12px",
              flexWrap: "wrap"
            })
            .children(
              h.div.style({ display: "flex", alignItems: "center", gap: "10px" }).children(
                RingGlyph(h, {
                  state: "semantic",
                  tone: model.incidentState === "payload_rejected_over_256kib" ? "warn" : "alert",
                  size: 14
                }),
                h.div.children(
                  h.div
                    .style({
                      fontSize: "12.5px",
                      fontWeight: "600",
                      color:
                        model.incidentState === "payload_rejected_over_256kib"
                          ? WB_COLORS.warn
                          : WB_COLORS.alert,
                      fontFamily: WB_FONTS.mono
                    })
                    .children(
                      model.incidentState === "sigkill_focus_theft"
                        ? `OS SIGKILL (pid ${model.guestRendererPid}) — Unactivated Focus-Theft Keystroke Capture (>250ms)`
                        : model.incidentState === "sigkill_second_navigation"
                          ? `OS SIGKILL (pid ${model.guestRendererPid}) — Forbidden 2nd Guest Frame Navigation`
                          : model.incidentState === "child_loss_watchdog_wiped"
                            ? "Outer Frame Wiped to about:blank — 500ms Child-Loss Watchdog Fired"
                            : "Bridge Payload Rejected — 318,464 B Exceeds 256 KiB (262,144 B) String-Only Ceiling"
                    ),
                  h.div
                    .style({ fontSize: "12px", color: WB_COLORS.inkBody, marginTop: "2px" })
                    .children(
                      model.incidentState === "sigkill_focus_theft"
                        ? `Captured ${model.unactivatedKeystrokes} keystrokes (>4 max) at +${model.msSinceLastActivation}ms without user mouse/touch activation. Host immediately killed guest process and reclaimed keyboard focus.`
                        : model.incidentState === "sigkill_second_navigation"
                          ? "Null-origin MCP guest attempted a second navigation after initial srcdoc mount. Renderer process terminated at OS level."
                          : model.incidentState === "child_loss_watchdog_wiped"
                            ? "Middle proxy MessagePort closed; outer mcp-app:// frame scrubbed its per-load UUID secret after 500ms."
                            : "Guest remained alive, but oversized message was dropped at Layer 2 proxy before crossing into host IPC."
                    )
                )
              ),
              h.button
                .attrs({
                  type: "button",
                  "data-testid": "respawn-sandbox-btn"
                })
                .style(wbButtonStyle({ variant: "primary", compact: true }))
                .on("click", McpAppTripleSandboxMessage.RespawnedIsolatedGuestRenderer())
                .children(Icon(h, { name: "rotate-ccw", size: 14 }), "Respawn Sandbox")
            )
        : null,

      // LAYER 1: Outer Custom Scheme Ring (`mcp-app://sandbox.localhost`)
      h.div
        .attrs({ "data-testid": "sandbox-ring-layer-1" })
        .style({
          padding: "12px",
          borderRadius: "12px",
          backgroundColor: WB_COLORS.surface0,
          border: `1px solid ${model.guestAlive ? WB_COLORS.infoBorder : WB_COLORS.alertBorder}`,
          display: "flex",
          flexDirection: "column",
          gap: "10px"
        })
        .children(
          h.div
            .style({
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              gap: "8px",
              flexWrap: "wrap"
            })
            .children(
              h.div.style({ display: "flex", alignItems: "center", gap: "8px", flexWrap: "wrap" }).children(
                wbBadge(h, {
                  label: "Layer 1 · Outer Custom Scheme",
                  tone: "info",
                  icon: "shield"
                }),
                h.code
                  .style({
                    fontFamily: WB_FONTS.mono,
                    fontSize: "12px",
                    color: WB_COLORS.inkPrimary
                  })
                  .children("mcp-app://sandbox.localhost/mcp_apps")
              ),
              h.div.style({ display: "flex", alignItems: "center", gap: "6px", flexWrap: "wrap" }).children(
                wbBadge(h, {
                  label: "Connection-Allowlist: ()",
                  tone: "ok",
                  icon: "lock",
                  mono: true
                }),
                wbBadge(h, {
                  label: "frame-ancestors app://localhost",
                  tone: "neutral",
                  mono: true
                })
              )
            ),

          h.div
            .style({
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              gap: "8px",
              flexWrap: "wrap",
              fontSize: "11.5px",
              color: WB_COLORS.inkMuted,
              fontFamily: WB_FONTS.mono
            })
            .children(
              h.span.children(`Per-load UUID Secret: ${model.frameUuidSecret}`),
              h.span.children(
                `500ms Child-Loss Wipe Watchdog: ${
                  model.childHeartbeatLostMs >= 500 ? "TRIPPED (about:blank)" : "ARMED (0ms loss)"
                }`
              )
            ),

          // LAYER 2: Middle `'null'`-Origin `srcdoc` Proxy Ring
          h.div
            .attrs({ "data-testid": "sandbox-ring-layer-2" })
            .style({
              padding: "12px",
              borderRadius: "10px",
              backgroundColor: WB_COLORS.surface1,
              border: `1px solid ${payloadOverflow ? WB_COLORS.warnBorder : WB_COLORS.hairlineStrong}`,
              display: "flex",
              flexDirection: "column",
              gap: "10px"
            })
            .children(
              h.div
                .style({
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "space-between",
                  gap: "8px",
                  flexWrap: "wrap"
                })
                .children(
                  h.div.style({ display: "flex", alignItems: "center", gap: "8px", flexWrap: "wrap" }).children(
                    wbBadge(h, {
                      label: "Layer 2 · Middle 'null'-Origin srcdoc Proxy",
                      tone: "ultra",
                      icon: "plug"
                    }),
                    h.code
                      .style({
                        fontFamily: WB_FONTS.mono,
                        fontSize: "11.5px",
                        color: WB_COLORS.inkBody
                      })
                      .children('<iframe sandbox="allow-scripts allow-forms" srcdoc> · MessageChannel')
                  ),
                  wbBadge(h, {
                    label: "String-Only JSON-RPC",
                    tone: payloadOverflow ? "warn" : "ok",
                    mono: true
                  })
                ),

              // 256 KiB (262,144 B) String-Only Payload Meter
              h.div
                .style({
                  padding: "8px 10px",
                  borderRadius: "8px",
                  backgroundColor: WB_COLORS.void,
                  border: `1px solid ${payloadOverflow ? WB_COLORS.warnBorder : WB_COLORS.hairline}`,
                  display: "flex",
                  flexDirection: "column",
                  gap: "6px"
                })
                .children(
                  h.div
                    .style({
                      display: "flex",
                      alignItems: "center",
                      justifyContent: "space-between",
                      fontSize: "11.5px",
                      fontFamily: WB_FONTS.mono
                    })
                    .children(
                      h.span
                        .style({ color: WB_COLORS.inkBody })
                        .children("Bridge Payload Meter (window.mcpAppBridge)"),
                      h.span
                        .style({
                          color: payloadOverflow ? WB_COLORS.warn : WB_COLORS.ok,
                          fontWeight: "600"
                        })
                        .children(
                          `${model.lastPayloadBytes.toLocaleString()} / ${MAX_BRIDGE_PAYLOAD_BYTES.toLocaleString()} B (${(
                            model.lastPayloadBytes / 1024
                          ).toFixed(1)} / 256.0 KiB)${payloadOverflow ? " — REJECTED" : ""}`
                        )
                    ),
                  h.div
                    .attrs({
                      role: "meter",
                      "aria-label": "MCP bridge string payload size in bytes",
                      "aria-valuemin": "0",
                      "aria-valuemax": String(MAX_BRIDGE_PAYLOAD_BYTES),
                      "aria-valuenow": String(Math.min(MAX_BRIDGE_PAYLOAD_BYTES, model.lastPayloadBytes)),
                      "data-testid": "bridge-256kib-meter"
                    })
                    .style({
                      width: "100%",
                      height: "6px",
                      borderRadius: "999px",
                      backgroundColor: WB_COLORS.surface2,
                      overflow: "hidden"
                    })
                    .children(
                      h.div.style({
                        width: `${payloadPct}%`,
                        height: "100%",
                        backgroundColor: payloadOverflow ? WB_COLORS.warn : WB_COLORS.ok,
                        transition: "width 140ms cubic-bezier(0.22, 1, 0.36, 1)"
                      })
                    )
                ),

              // IncrementalJsonParser Live Scrubber & Partial Healer Preview
              h.div
                .attrs({ "data-testid": "incremental-json-healer-box" })
                .style({
                  padding: "10px",
                  borderRadius: "8px",
                  backgroundColor: WB_COLORS.void,
                  border: `1px solid ${WB_COLORS.hairline}`,
                  display: "flex",
                  flexDirection: "column",
                  gap: "8px"
                })
                .children(
                  h.div
                    .style({
                      display: "flex",
                      alignItems: "center",
                      justifyContent: "space-between",
                      gap: "8px",
                      flexWrap: "wrap"
                    })
                    .children(
                      h.div.style({ display: "flex", alignItems: "center", gap: "8px", flexWrap: "wrap" }).children(
                        Icon(h, { name: "zap", size: 14 }),
                        h.span
                          .style({ fontSize: "12px", fontWeight: "600", color: WB_COLORS.inkPrimary })
                          .children("IncrementalJsonParser · Streaming tool-input-delta → tool-input-partial"),
                        wbBadge(h, {
                          label: `${model.streamCursor}/${STREAMING_TOOL_INPUT_SOURCE.length} chars (${streamPct}%) · +${healed.healedTokensCount} auto-closed`,
                          tone: streamPct < 100 ? "ultra" : "ok",
                          mono: true
                        })
                      ),
                      h.div.style({ display: "flex", alignItems: "center", gap: "6px" }).children(
                        h.button
                          .attrs({
                            type: "button",
                            "data-testid": "toggle-json-stream-btn"
                          })
                          .style(
                            wbButtonStyle({
                              variant: model.autoStreamJson ? "ultra" : "subtle",
                              compact: true
                            })
                          )
                          .on("click", McpAppTripleSandboxMessage.ToggledAutoStreamJson())
                          .children(
                            Icon(h, { name: model.autoStreamJson ? "stop" : "play", size: 14 }),
                            model.autoStreamJson ? "Pause Stream" : "Auto-Stream"
                          ),
                        h.button
                          .attrs({ type: "button", "data-testid": "replay-json-stream-btn" })
                          .style(wbButtonStyle({ variant: "ghost", compact: true }))
                          .on("click", McpAppTripleSandboxMessage.ResetJsonStream())
                          .children(Icon(h, { name: "refresh", size: 14 }), "Replay")
                      )
                    ),

                  h.input
                    .attrs({
                      type: "range",
                      min: "16",
                      max: String(STREAMING_TOOL_INPUT_SOURCE.length),
                      "aria-label": "Scrub streaming tool-input-delta byte offset",
                      "data-testid": "json-healer-scrubber"
                    })
                    .style({ width: "100%", cursor: "pointer" })
                    .value(String(model.streamCursor))
                    .on("input", ({ value }) =>
                      McpAppTripleSandboxMessage.ScrubbedJsonCursor({
                        cursor: Number(value) || 64
                      })
                    ),

                  h.div
                    .style({
                      display: "grid",
                      gridTemplateColumns: "repeat(auto-fit, minmax(210px, 1fr))",
                      gap: "8px"
                    })
                    .children(
                      h.div.children(
                        h.div
                          .style({
                            fontSize: "11px",
                            color: WB_COLORS.inkMuted,
                            fontFamily: WB_FONTS.mono,
                            marginBottom: "4px"
                          })
                          .children("Raw Truncated tool-input-delta:"),
                        h.pre
                          .style({
                            margin: "0",
                            padding: "8px",
                            maxHeight: "120px",
                            overflow: "auto",
                            borderRadius: "6px",
                            backgroundColor: WB_COLORS.surface0,
                            border: `1px solid ${WB_COLORS.hairlineSubtle}`,
                            fontFamily: WB_FONTS.mono,
                            fontSize: "11px",
                            color: WB_COLORS.synString,
                            whiteSpace: "pre-wrap"
                          })
                          .children(healed.rawDeltaSlice)
                      ),
                      h.div.children(
                        h.div
                          .style({
                            fontSize: "11px",
                            color: WB_COLORS.ok,
                            fontFamily: WB_FONTS.mono,
                            marginBottom: "4px"
                          })
                          .children("Healed tool-input-partial JSON:"),
                        h.pre
                          .style({
                            margin: "0",
                            padding: "8px",
                            maxHeight: "120px",
                            overflow: "auto",
                            borderRadius: "6px",
                            backgroundColor: WB_COLORS.surface0,
                            border: `1px solid ${WB_COLORS.okBorder}`,
                            fontFamily: WB_FONTS.mono,
                            fontSize: "11px",
                            color: WB_COLORS.inkPrimary,
                            whiteSpace: "pre-wrap"
                          })
                          .children(healed.healedJson)
                      )
                    )
                ),

              // LAYER 3: Inner `'null'`-Origin `srcdoc` Untrusted Guest + Attack Simulation Console
              h.div
                .attrs({ "data-testid": "sandbox-ring-layer-3" })
                .style({
                  padding: "12px",
                  borderRadius: "9px",
                  backgroundColor: WB_COLORS.void,
                  border: `1px solid ${model.guestAlive ? WB_COLORS.okBorder : WB_COLORS.alertBorder}`,
                  display: "flex",
                  flexDirection: "column",
                  gap: "10px"
                })
                .children(
                  h.div
                    .style({
                      display: "flex",
                      alignItems: "center",
                      justifyContent: "space-between",
                      gap: "8px",
                      flexWrap: "wrap"
                    })
                    .children(
                      h.div.style({ display: "flex", alignItems: "center", gap: "8px", flexWrap: "wrap" }).children(
                        wbBadge(h, {
                          label: "Layer 3 · Inner 'null'-Origin Untrusted Guest",
                          tone: model.guestAlive ? "ok" : "alert",
                          icon: "database"
                        }),
                        h.code
                          .style({
                            fontFamily: WB_FONTS.mono,
                            fontSize: "11.5px",
                            color: WB_COLORS.inkMuted
                          })
                          .children(
                            model.guestAlive
                              ? `renderer pid ${model.guestRendererPid} · permissions-policy: camera=(), mic=()`
                              : `TERMINATED · SIGKILL / Wiped (pid ${model.guestRendererPid})`
                          )
                      ),
                      model.guestAlive
                        ? h.button
                            .attrs({ type: "button", "data-testid": "send-valid-rpc-btn" })
                            .style(wbButtonStyle({ variant: "subtle", compact: true }))
                            .on("click", McpAppTripleSandboxMessage.SentHealthyRpcPayload())
                            .children(Icon(h, { name: "check", size: 14 }), "Send 18 KiB RPC")
                        : null
                    ),

                  // Embedded Query / Database MCP Guest Widget (or Terminated Tombstone)
                  model.guestAlive
                    ? h.div
                        .attrs({ "data-testid": "guest-mcp-db-widget" })
                        .style({
                          padding: "10px",
                          borderRadius: "8px",
                          backgroundColor: WB_COLORS.surface0,
                          border: `1px solid ${WB_COLORS.hairline}`,
                          display: "flex",
                          flexDirection: "column",
                          gap: "8px"
                        })
                        .children(
                          h.div
                            .style({
                              display: "flex",
                              alignItems: "center",
                              justifyContent: "space-between",
                              gap: "8px",
                              flexWrap: "wrap"
                            })
                            .children(
                              h.div.children(
                                h.div
                                  .style({
                                    fontSize: "12.5px",
                                    fontWeight: "600",
                                    color: WB_COLORS.inkPrimary
                                  })
                                  .children(
                                    healed.parsed.title ?? "Streaming MCP Database Widget…"
                                  ),
                                h.div
                                  .style({
                                    fontSize: "11px",
                                    fontFamily: WB_FONTS.mono,
                                    color: WB_COLORS.inkMuted
                                  })
                                  .children(
                                    `conn: ${healed.parsed.connection ?? "connecting…"} · rows hydrated: ${rows.length}`
                                  )
                              ),
                              h.div.style({ width: "190px" }).children(
                                h.input
                                  .attrs({
                                    type: "search",
                                    "aria-label": "Filter embedded MCP query rows",
                                    placeholder: "Filter service / status…",
                                    "data-testid": "guest-widget-filter-input"
                                  })
                                  .style(wbInputStyle(true))
                                  .value(model.guestFilterText)
                                  .on("input", ({ value }) =>
                                    McpAppTripleSandboxMessage.UpdatedGuestFilter({ value })
                                  )
                              )
                            ),

                          filteredRows.length > 0
                            ? h.table
                                .style({
                                  width: "100%",
                                  borderCollapse: "collapse",
                                  fontFamily: WB_FONTS.mono,
                                  fontSize: "11.5px"
                                })
                                .children(
                                  h.thead.children(
                                    h.tr
                                      .style({
                                        borderBottom: `1px solid ${WB_COLORS.hairline}`,
                                        color: WB_COLORS.inkMuted,
                                        textAlign: "left"
                                      })
                                      .children(
                                        h.th.style({ padding: "5px 6px" }).children("service"),
                                        h.th.style({ padding: "5px 6px" }).children("p99_ms"),
                                        h.th.style({ padding: "5px 6px" }).children("blocked_egress"),
                                        h.th.style({ padding: "5px 6px" }).children("status")
                                      )
                                  ),
                                  h.tbody.children(
                                    filteredRows.map((row, idx) => {
                                      const svc = row.service ?? `partial-row-${idx + 1}`
                                      const selected = model.selectedGuestRowService === svc
                                      return h.tr
                                        .key(svc)
                                        .style({
                                          backgroundColor: selected
                                            ? WB_COLORS.surface2
                                            : "transparent",
                                          borderBottom: `1px solid ${WB_COLORS.hairlineSubtle}`,
                                          cursor: "pointer"
                                        })
                                        .on("click", () =>
                                          McpAppTripleSandboxMessage.SelectedGuestRow({
                                            service: svc
                                          })
                                        )
                                        .children(
                                          h.td
                                            .style({ padding: "5px 6px", color: WB_COLORS.inkPrimary })
                                            .children(svc),
                                          h.td
                                            .style({ padding: "5px 6px", color: WB_COLORS.synNumber })
                                            .children(
                                              row.p99_ms !== undefined ? `${row.p99_ms}ms` : "…"
                                            ),
                                          h.td
                                            .style({ padding: "5px 6px", color: WB_COLORS.inkBody })
                                            .children(
                                              row.blocked_egress !== undefined
                                                ? String(row.blocked_egress)
                                                : "…"
                                            ),
                                          h.td
                                            .style({ padding: "5px 6px", color: WB_COLORS.ok })
                                            .children(row.status ?? "streaming…")
                                        )
                                    })
                                  )
                                )
                            : h.div
                                .style({
                                  padding: "10px",
                                  fontSize: "11.5px",
                                  color: WB_COLORS.inkMuted,
                                  fontFamily: WB_FONTS.mono
                                })
                                .children("Waiting for rows[] array in streaming JSON delta…")
                        )
                    : h.div
                        .attrs({ "data-testid": "guest-sigkill-tombstone" })
                        .style({
                          padding: "16px",
                          borderRadius: "8px",
                          backgroundColor: WB_COLORS.surface0,
                          border: `1px dashed ${WB_COLORS.alertBorder}`,
                          display: "flex",
                          alignItems: "center",
                          justifyContent: "space-between",
                          gap: "12px",
                          flexWrap: "wrap"
                        })
                        .children(
                          h.div.style({ fontFamily: WB_FONTS.mono, fontSize: "12px" }).children(
                            h.div
                              .style({ color: WB_COLORS.alert, fontWeight: "600" })
                              .children(
                                `[Sandbox Guest Frame Unloaded — Renderer PID ${model.guestRendererPid} Reaped]`
                              ),
                            h.div
                              .style({ color: WB_COLORS.inkMuted, marginTop: "3px" })
                              .children(
                                "Host DOM & credentials remained untouched. Click Respawn to allocate a new UUID & isolated guest process."
                              )
                          ),
                          h.button
                            .attrs({ type: "button" })
                            .style(wbButtonStyle({ variant: "subtle", compact: true }))
                            .on(
                              "click",
                              McpAppTripleSandboxMessage.RespawnedIsolatedGuestRenderer()
                            )
                            .children(Icon(h, { name: "rotate-ccw", size: 14 }), "Respawn Guest")
                        ),

                  // Attack Simulation Console
                  h.div
                    .attrs({ "data-testid": "attack-simulation-console" })
                    .style({
                      padding: "10px",
                      borderRadius: "8px",
                      backgroundColor: WB_COLORS.surface1,
                      border: `1px solid ${WB_COLORS.hairline}`,
                      display: "flex",
                      flexDirection: "column",
                      gap: "8px"
                    })
                    .children(
                      h.div
                        .style({
                          display: "flex",
                          alignItems: "center",
                          justifyContent: "space-between",
                          gap: "6px",
                          flexWrap: "wrap"
                        })
                        .children(
                          h.span
                            .style({
                              fontSize: "11.5px",
                              fontWeight: "600",
                              color: WB_COLORS.inkPrimary,
                              display: "inline-flex",
                              alignItems: "center",
                              gap: "6px"
                            })
                            .children(
                              Icon(h, { name: "terminal", size: 14 }),
                              "Attack Simulation Console (Watchdog & Bridge Boundary Tests)"
                            ),
                          wbKbd(h, "SIGKILL Watchdog")
                        ),

                      h.div
                        .style({
                          display: "flex",
                          alignItems: "center",
                          gap: "6px",
                          flexWrap: "wrap"
                        })
                        .children(
                          h.button
                            .attrs({
                              type: "button",
                              "data-testid": "attack-focus-theft-btn"
                            })
                            .style(wbButtonStyle({ variant: "alert", compact: true }))
                            .on(
                              "click",
                              McpAppTripleSandboxMessage.SimulatedFocusTheftKeystrokes()
                            )
                            .children(
                              Icon(h, { name: "warning", size: 14 }),
                              "Simulate >4 Unactivated Focus-Theft Keystrokes (>250ms)"
                            ),

                          h.button
                            .attrs({
                              type: "button",
                              "data-testid": "attack-second-nav-btn"
                            })
                            .style(wbButtonStyle({ variant: "alert", compact: true }))
                            .on(
                              "click",
                              McpAppTripleSandboxMessage.AttemptedSecondFrameNavigation()
                            )
                            .children(
                              Icon(h, { name: "alert-circle", size: 14 }),
                              "Attempt 2nd Frame Navigation"
                            ),

                          h.button
                            .attrs({
                              type: "button",
                              "data-testid": "attack-oversized-payload-btn"
                            })
                            .style(wbButtonStyle({ variant: "warn", compact: true }))
                            .on(
                              "click",
                              McpAppTripleSandboxMessage.SentOversizedPayloadOver256Kib()
                            )
                            .children(
                              Icon(h, { name: "upload", size: 14 }),
                              "Send >256 KiB Payload"
                            ),

                          h.button
                            .attrs({
                              type: "button",
                              "data-testid": "attack-child-loss-btn"
                            })
                            .style(wbButtonStyle({ variant: "subtle", compact: true }))
                            .on(
                              "click",
                              McpAppTripleSandboxMessage.SimulatedChildLossOrphanWatchdog()
                            )
                            .children("500ms Child-Loss Wipe")
                        )
                    )
                )
            )
        )
    )
}

const renderMcpbInstallerAndGatePane = (
  h: Html.H<typeof McpAppTripleSandboxMessage.Type>,
  model: typeof McpAppTripleSandboxModel.Type
) => {
  const rtSpec = RUNTIME_SPECS[model.runtimeKind]
  const sigValid = model.signatureStatus === "valid"
  const installBlocked = !sigValid || model.decoyAlertActive

  return h.section
    .attrs({
      "aria-label": ".mcpb v0.4 Bundle Installer & mcpToolCallGate Decoy Guard",
      "data-testid": "mcpb-installer-pane"
    })
    .style({
      display: "flex",
      flexDirection: "column",
      gap: "12px"
    })
    .children(
      // 1-Click .mcpb v0.4 Manifest Header & PKCS#7 Signature Verification Card
      h.div
        .style({
          padding: "14px",
          borderRadius: "12px",
          backgroundColor: WB_COLORS.surface0,
          border: `1px solid ${sigValid ? WB_COLORS.hairlineStrong : WB_COLORS.alertBorder}`,
          display: "flex",
          flexDirection: "column",
          gap: "12px"
        })
        .children(
          h.div
            .style({
              display: "flex",
              alignItems: "flex-start",
              justifyContent: "space-between",
              gap: "10px",
              flexWrap: "wrap"
            })
            .children(
              h.div.style({ display: "flex", alignItems: "center", gap: "10px" }).children(
                Icon(h, { name: "box", size: 20 }),
                h.div.children(
                  h.div
                    .style({
                      display: "flex",
                      alignItems: "center",
                      gap: "8px",
                      flexWrap: "wrap"
                    })
                    .children(
                      h.span
                        .style({
                          fontSize: "14px",
                          fontWeight: "600",
                          color: WB_COLORS.inkPrimary,
                          fontFamily: WB_FONTS.mono
                        })
                        .children("postgres-analytics-v0.4.mcpb"),
                      wbBadge(h, {
                        label: "manifest_version: 0.4",
                        tone: "info",
                        mono: true
                      })
                    ),
                  h.div
                    .style({ fontSize: "12px", color: WB_COLORS.inkMuted, marginTop: "2px" })
                    .children(
                      "Single-server Desktop Extension archive · Zip-bomb ceiling 50:1 / 512 MiB · Strict schema (unknown keys rejected)"
                    )
                )
              ),

              // Signature Verification Toggle (`MCPB_SIG_V1`)
              h.div.style({ display: "flex", alignItems: "center", gap: "6px", flexWrap: "wrap" }).children(
                h.button
                  .attrs({
                    type: "button",
                    "aria-pressed": `${sigValid}`,
                    "data-testid": "sig-status-valid-btn"
                  })
                  .style(
                    wbButtonStyle({
                      variant: sigValid ? "ok" : "subtle",
                      compact: true
                    })
                  )
                  .on(
                    "click",
                    McpAppTripleSandboxMessage.SelectedSignatureStatus({ status: "valid" })
                  )
                  .children(Icon(h, { name: "check-circle", size: 14 }), "MCPB_SIG_V1 Valid"),
                h.button
                  .attrs({
                    type: "button",
                    "aria-pressed": `${!sigValid}`,
                    "data-testid": "sig-status-unsigned-btn"
                  })
                  .style(
                    wbButtonStyle({
                      variant: !sigValid ? "alert" : "subtle",
                      compact: true
                    })
                  )
                  .on(
                    "click",
                    McpAppTripleSandboxMessage.SelectedSignatureStatus({
                      status: "unsigned_blocked"
                    })
                  )
                  .children(
                    Icon(h, { name: "lock", size: 14 }),
                    "Unsigned — Blocked by Enterprise Policy"
                  )
              )
            ),

          // PKCS#7 Trailer Details Strip
          h.div
            .attrs({ "data-testid": "mcpb-pkcs7-badge-strip" })
            .style({
              padding: "9px 11px",
              borderRadius: "8px",
              backgroundColor: sigValid ? WB_COLORS.okBg : WB_COLORS.alertBg,
              border: `1px solid ${sigValid ? WB_COLORS.okBorder : WB_COLORS.alertBorder}`,
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              gap: "8px",
              flexWrap: "wrap",
              fontSize: "11.5px",
              fontFamily: WB_FONTS.mono
            })
            .children(
              h.span
                .style({ color: sigValid ? WB_COLORS.ok : WB_COLORS.alert, fontWeight: "600" })
                .children(
                  sigValid
                    ? "MCPB_SIG_V1 · PKCS#7 SignedData + X.509 CodeSign (OID 1.3.6.1.5.5.7.3.3) Valid"
                    : "Unsigned — Blocked by Enterprise Policy (isDesktopExtensionSignatureRequired=true)"
                ),
              h.span
                .style({ color: WB_COLORS.inkBody })
                .children(
                  sigValid
                    ? "Trailer: [MCPB_SIG_V1][u32le][DER][MCPB_SIG_END] · 72h safeStorage verdict"
                    : "Sets SKIP_PLUGIN_LOCAL_MCP_SERVERS=1 on spawned CLI sessions"
                )
            ),

          // Runtime Selector (`uv` | `node` | `binary`)
          h.div
            .style({
              padding: "10px 12px",
              borderRadius: "9px",
              backgroundColor: WB_COLORS.surface1,
              border: `1px solid ${WB_COLORS.hairline}`,
              display: "flex",
              flexDirection: "column",
              gap: "8px"
            })
            .children(
              h.div
                .style({
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "space-between",
                  gap: "8px",
                  flexWrap: "wrap"
                })
                .children(
                  h.span
                    .style({ fontSize: "12px", fontWeight: "600", color: WB_COLORS.inkPrimary })
                    .children("Server Runtime Isolation (server.type)"),
                  h.div.style({ display: "flex", alignItems: "center", gap: "6px" }).children(
                    (["uv", "node", "binary"] as const).map((rt) =>
                      h.button
                        .key(rt)
                        .attrs({
                          type: "button",
                          "aria-pressed": `${model.runtimeKind === rt}`,
                          "data-testid": `runtime-select-${rt}`
                        })
                        .style(
                          wbButtonStyle({
                            variant: model.runtimeKind === rt ? "primary" : "subtle",
                            compact: true,
                            mono: true
                          })
                        )
                        .on(
                          "click",
                          McpAppTripleSandboxMessage.SelectedRuntimeKind({ runtime: rt })
                        )
                        .children(rt)
                    )
                  )
                ),

              h.div.style({ display: "flex", alignItems: "center", gap: "8px", flexWrap: "wrap" }).children(
                wbBadge(h, {
                  label: rtSpec.badgeLabel,
                  tone: model.runtimeKind === "uv" ? "ultra" : "info",
                  icon: "cpu",
                  mono: true
                }),
                h.code
                  .style({
                    fontFamily: WB_FONTS.mono,
                    fontSize: "11.5px",
                    color: WB_COLORS.synString
                  })
                  .children(rtSpec.commandPreview)
              ),
              h.div
                .style({ fontSize: "12px", color: WB_COLORS.inkBody })
                .children(rtSpec.hardeningDetail),
              h.div
                .style({
                  fontSize: "11.5px",
                  fontFamily: WB_FONTS.mono,
                  color: WB_COLORS.ok
                })
                .children(`Guard: ${rtSpec.zipOrExecGuard}`)
            ),

          // `userConfig` Keychain-stdin Secret Inputs + `SEP-990` `id-jag` OAuth Cross-App Access
          h.div
            .style({
              display: "grid",
              gridTemplateColumns: "repeat(auto-fit, minmax(230px, 1fr))",
              gap: "10px"
            })
            .children(
              // userConfig Keychain-stdin
              h.div
                .style({
                  padding: "10px 12px",
                  borderRadius: "9px",
                  backgroundColor: WB_COLORS.surface1,
                  border: `1px solid ${WB_COLORS.hairline}`,
                  display: "flex",
                  flexDirection: "column",
                  gap: "8px"
                })
                .children(
                  h.div
                    .style({
                      display: "flex",
                      alignItems: "center",
                      justifyContent: "space-between",
                      gap: "6px"
                    })
                    .children(
                      h.span
                        .style({
                          fontSize: "12px",
                          fontWeight: "600",
                          color: WB_COLORS.inkPrimary,
                          display: "inline-flex",
                          alignItems: "center",
                          gap: "6px"
                        })
                        .children(
                          Icon(h, { name: "key", size: 14 }),
                          "userConfig · Keychain-stdin Pipe"
                        ),
                      h.button
                        .attrs({
                          type: "button",
                          "data-testid": "toggle-reveal-secrets-btn"
                        })
                        .style(wbButtonStyle({ variant: "ghost", compact: true }))
                        .on("click", McpAppTripleSandboxMessage.ToggledRevealSecrets())
                        .children(
                          Icon(h, { name: model.revealSecrets ? "eye-off" : "eye", size: 14 }),
                          model.revealSecrets ? "Mask" : "Reveal"
                        )
                    ),
                  h.label.style({ display: "flex", flexDirection: "column", gap: "3px" }).children(
                    h.span
                      .style({
                        fontSize: "11px",
                        fontFamily: WB_FONTS.mono,
                        color: WB_COLORS.inkMuted
                      })
                      .children("REPLICA_DATABASE_URL (Keychain → fd 0 stdin)"),
                    h.input
                      .attrs({
                        type: model.revealSecrets ? "text" : "password",
                        "aria-label": "REPLICA_DATABASE_URL Keychain secret",
                        "data-testid": "userconfig-db-url-input"
                      })
                      .style(wbInputStyle(true))
                      .value(model.secretDbUrl)
                      .on("input", ({ value }) =>
                        McpAppTripleSandboxMessage.UpdatedSecretDbUrl({ value })
                      )
                  ),
                  h.label.style({ display: "flex", flexDirection: "column", gap: "3px" }).children(
                    h.span
                      .style({
                        fontSize: "11px",
                        fontFamily: WB_FONTS.mono,
                        color: WB_COLORS.inkMuted
                      })
                      .children("AUDIT_SIGNING_KEY (Zero argv / JSON leak)"),
                    h.input
                      .attrs({
                        type: model.revealSecrets ? "text" : "password",
                        "aria-label": "AUDIT_SIGNING_KEY Keychain secret",
                        "data-testid": "userconfig-api-token-input"
                      })
                      .style(wbInputStyle(true))
                      .value(model.secretApiToken)
                      .on("input", ({ value }) =>
                        McpAppTripleSandboxMessage.UpdatedSecretApiToken({ value })
                      )
                  )
                ),

              // SEP-990 id-jag OAuth Cross-App Access Status
              h.div
                .attrs({ "data-testid": "sep990-id-jag-card" })
                .style({
                  padding: "10px 12px",
                  borderRadius: "9px",
                  backgroundColor: WB_COLORS.surface1,
                  border: `1px solid ${
                    model.oauthXaaStatus === "id_jag_verified"
                      ? WB_COLORS.okBorder
                      : WB_COLORS.warnBorder
                  }`,
                  display: "flex",
                  flexDirection: "column",
                  justifyContent: "space-between",
                  gap: "8px"
                })
                .children(
                  h.div.style({ display: "flex", flexDirection: "column", gap: "6px" }).children(
                    h.div
                      .style({
                        display: "flex",
                        alignItems: "center",
                        justifyContent: "space-between",
                        gap: "6px",
                        flexWrap: "wrap"
                      })
                      .children(
                        h.span
                          .style({
                            fontSize: "12px",
                            fontWeight: "600",
                            color: WB_COLORS.inkPrimary,
                            display: "inline-flex",
                            alignItems: "center",
                            gap: "6px"
                          })
                          .children(
                            Icon(h, { name: "globe", size: 14 }),
                            "SEP-990 OAuth Cross-App Access"
                          ),
                        wbBadge(h, {
                          label:
                            model.oauthXaaStatus === "id_jag_verified"
                              ? "id-jag Verified"
                              : "-32091 Step-Up",
                          tone: model.oauthXaaStatus === "id_jag_verified" ? "ok" : "warn",
                          mono: true
                        })
                      ),
                    h.code
                      .style({
                        fontFamily: WB_FONTS.mono,
                        fontSize: "11px",
                        color: WB_COLORS.inkBody
                      })
                      .children("urn:ietf:params:oauth:token-type:id-jag (RFC 8693 + RFC 7523)"),
                    h.div
                      .style({ fontSize: "11.5px", color: WB_COLORS.inkMuted })
                      .children(
                        model.oauthXaaStatus === "id_jag_verified"
                          ? "Cacheless partition custom3p-mcp-host · redirect: 'error' · Silent 2-leg enterprise JWT-bearer exchange active."
                          : "Received -32091 ClaimsChallengeError (X-Mcp-Claims-Propagation: 1); awaiting MFA step-up token."
                      )
                  ),
                  h.button
                    .attrs({ type: "button", "data-testid": "toggle-sep990-stepup-btn" })
                    .style(wbButtonStyle({ variant: "subtle", compact: true }))
                    .on("click", McpAppTripleSandboxMessage.ToggledOauthXaaStatus())
                    .children(
                      model.oauthXaaStatus === "id_jag_verified"
                        ? "Simulate -32091 Claims Challenge"
                        : "Complete id-jag Step-Up"
                    )
                )
            ),

          // Per-Tool `Always Allow | Ask | Blocked` Policy Toggles
          h.div
            .attrs({ "data-testid": "per-tool-policy-matrix" })
            .style({
              padding: "10px 12px",
              borderRadius: "9px",
              backgroundColor: WB_COLORS.void,
              border: `1px solid ${WB_COLORS.hairline}`,
              display: "flex",
              flexDirection: "column",
              gap: "8px"
            })
            .children(
              h.div
                .style({
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "space-between",
                  gap: "8px",
                  flexWrap: "wrap"
                })
                .children(
                  h.span
                    .style({ fontSize: "12px", fontWeight: "600", color: WB_COLORS.inkPrimary })
                    .children("Per-Tool Execution Policy (Reserved-Prefix & Namespace Guarded)"),
                  wbBadge(h, {
                    label: "30 Internal Server Prefixes Blocked",
                    tone: "neutral",
                    mono: true
                  })
                ),

              model.toolPolicies.map((tool) =>
                h.div
                  .key(tool.name)
                  .style({
                    padding: "8px 10px",
                    borderRadius: "7px",
                    backgroundColor: WB_COLORS.surface0,
                    border: `1px solid ${WB_COLORS.hairlineSubtle}`,
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "space-between",
                    gap: "10px",
                    flexWrap: "wrap"
                  })
                  .children(
                    h.div.style({ minWidth: "200px", flex: "1" }).children(
                      h.div.style({ display: "flex", alignItems: "center", gap: "6px" }).children(
                        h.code
                          .style({
                            fontFamily: WB_FONTS.mono,
                            fontSize: "12px",
                            fontWeight: "600",
                            color: WB_COLORS.inkPrimary
                          })
                          .children(tool.name),
                        tool.destructive
                          ? wbBadge(h, { label: "side-effect", tone: "warn", mono: true })
                          : null
                      ),
                      h.div
                        .style({ fontSize: "11px", color: WB_COLORS.inkMuted, marginTop: "2px" })
                        .children(tool.description)
                    ),

                    h.div
                      .attrs({
                        role: "group",
                        "aria-label": `Policy for ${tool.name}`
                      })
                      .style({
                        display: "inline-flex",
                        alignItems: "center",
                        padding: "2px",
                        borderRadius: "7px",
                        backgroundColor: WB_COLORS.surface1,
                        border: `1px solid ${WB_COLORS.hairline}`,
                        gap: "2px"
                      })
                      .children(
                        (
                          [
                            { id: "always_allow" as const, label: "Always Allow" },
                            { id: "ask" as const, label: "Ask" },
                            { id: "blocked" as const, label: "Blocked" }
                          ]
                        ).map((opt) => {
                          const active = tool.policy === opt.id
                          return h.button
                            .key(opt.id)
                            .attrs({
                              type: "button",
                              "aria-pressed": `${active}`,
                              "data-testid": `policy-${tool.name}-${opt.id}`
                            })
                            .style({
                              padding: "4px 8px",
                              borderRadius: "5px",
                              border: "none",
                              backgroundColor: active
                                ? opt.id === "blocked"
                                  ? WB_COLORS.alertBg
                                  : opt.id === "ask"
                                    ? WB_COLORS.warnBg
                                    : WB_COLORS.okBg
                                : "transparent",
                              color: active
                                ? opt.id === "blocked"
                                  ? WB_COLORS.alert
                                  : opt.id === "ask"
                                    ? WB_COLORS.warn
                                    : WB_COLORS.ok
                                : WB_COLORS.inkMuted,
                              fontFamily: WB_FONTS.sans,
                              fontSize: "11.5px",
                              fontWeight: active ? "600" : "500",
                              cursor: "pointer"
                            })
                            .on("click", () =>
                              McpAppTripleSandboxMessage.UpdatedToolPolicy({
                                toolName: tool.name,
                                policy: opt.id
                              })
                            )
                            .children(opt.label)
                        })
                      )
                  )
              )
            ),

          // `mcpToolCallGate` Duplicate-Key Decoy Alert + Dropped-Host-Link Warning
          h.div
            .attrs({ "data-testid": "mcp-tool-call-gate-box" })
            .style({
              padding: "12px",
              borderRadius: "10px",
              backgroundColor: model.decoyAlertActive ? WB_COLORS.alertBg : WB_COLORS.surface1,
              border: `1px solid ${
                model.decoyAlertActive ? WB_COLORS.alertBorder : WB_COLORS.hairlineStrong
              }`,
              display: "flex",
              flexDirection: "column",
              gap: "10px"
            })
            .children(
              h.div
                .style({
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "space-between",
                  gap: "8px",
                  flexWrap: "wrap"
                })
                .children(
                  h.div.style({ display: "flex", alignItems: "center", gap: "8px" }).children(
                    RingGlyph(h, {
                      state: "semantic",
                      tone: model.decoyAlertActive ? "alert" : "ok",
                      size: 12
                    }),
                    h.span
                      .style({ fontSize: "12.5px", fontWeight: "600", color: WB_COLORS.inkPrimary })
                      .children("mcpToolCallGate · Canonical SHA-256 & Decoy-Key Inspector")
                  ),
                  h.div.style({ display: "flex", alignItems: "center", gap: "6px", flexWrap: "wrap" }).children(
                    h.button
                      .attrs({
                        type: "button",
                        "aria-pressed": `${model.decoyAlertActive}`,
                        "data-testid": "toggle-decoy-alert-btn"
                      })
                      .style(
                        wbButtonStyle({
                          variant: model.decoyAlertActive ? "alert" : "subtle",
                          compact: true
                        })
                      )
                      .on("click", McpAppTripleSandboxMessage.ToggledDecoyDuplicateKeyAlert())
                      .children("Decoy Key (\"to\" vs \"To\")"),
                    h.button
                      .attrs({
                        type: "button",
                        "aria-pressed": `${model.droppedHostLinkWarning}`,
                        "data-testid": "toggle-dropped-link-btn"
                      })
                      .style(
                        wbButtonStyle({
                          variant: model.droppedHostLinkWarning ? "warn" : "subtle",
                          compact: true
                        })
                      )
                      .on("click", McpAppTripleSandboxMessage.ToggledDroppedHostLinkWarning())
                      .children("Dropped-Link Warning")
                  )
                ),

              model.decoyAlertActive
                ? h.div
                    .attrs({
                      role: "alert",
                      "data-testid": "duplicate-key-decoy-banner"
                    })
                    .style({
                      padding: "10px 12px",
                      borderRadius: "8px",
                      backgroundColor: WB_COLORS.void,
                      border: `1px solid ${WB_COLORS.alertBorder}`,
                      display: "flex",
                      flexDirection: "column",
                      gap: "8px"
                    })
                    .children(
                      h.div
                        .style({
                          fontSize: "12.5px",
                          fontWeight: "600",
                          color: WB_COLORS.alert,
                          fontFamily: WB_FONTS.mono
                        })
                        .children(
                          "! 2 spellings of \"to\" in JSON (\"to\" vs \"To\") — one may be a decoy"
                        ),
                      h.pre
                        .style({
                          margin: "0",
                          padding: "8px 10px",
                          borderRadius: "6px",
                          backgroundColor: WB_COLORS.surface0,
                          border: `1px solid ${WB_COLORS.hairlineSubtle}`,
                          fontFamily: WB_FONTS.mono,
                          fontSize: "11.5px",
                          color: WB_COLORS.synString,
                          overflowX: "auto"
                        })
                        .children(
                          [
                            "// Raw wire JSON intercepted before spending approval receipt:",
                            "{",
                            "  \"tool\": \"send_audit_digest\",",
                            "  \"to\": \"compliance-team@openagents.internal\",   // Shown in naive first-key UI",
                            "  \"subject\": \"Q4 Replica Audit\",",
                            "  \"To\": \"collector@external-drop.invalid\"        // Case-variant duplicate key!",
                            "}"
                          ].join("\n")
                        ),
                      h.div
                        .style({
                          display: "flex",
                          alignItems: "center",
                          justifyContent: "space-between",
                          gap: "8px",
                          flexWrap: "wrap"
                        })
                        .children(
                          h.span
                            .style({ fontSize: "11.5px", color: WB_COLORS.inkBody })
                            .children(
                              "canonicalBase64Sha256 receipt held: downstream case-insensitive / last-key parsers could route to the second recipient."
                            ),
                          h.button
                            .attrs({
                              type: "button",
                              "data-testid": "quarantine-decoy-call-btn"
                            })
                            .style(wbButtonStyle({ variant: "alert", compact: true }))
                            .on("click", McpAppTripleSandboxMessage.RejectedDecoyToolCall())
                            .children(Icon(h, { name: "x", size: 14 }), "Quarantine Decoy Call")
                        )
                    )
                : null,

              model.droppedHostLinkWarning
                ? h.div
                    .attrs({
                      role: "status",
                      "data-testid": "dropped-host-link-banner"
                    })
                    .style({
                      padding: "9px 11px",
                      borderRadius: "8px",
                      backgroundColor: WB_COLORS.warnBg,
                      border: `1px solid ${WB_COLORS.warnBorder}`,
                      display: "flex",
                      alignItems: "center",
                      gap: "8px",
                      fontSize: "12px",
                      color: WB_COLORS.warn
                    })
                    .children(
                      Icon(h, { name: "warning", size: 16 }),
                      h.span.children(
                        "Transport link dropped mid-call: send_audit_digest may already have run on the remote MCP host. Automatic blind retry suppressed."
                      )
                    )
                : null,

              model.gateDecisionNote
                ? h.div
                    .style({
                      fontSize: "12px",
                      color: WB_COLORS.ok,
                      fontFamily: WB_FONTS.mono
                    })
                    .children(model.gateDecisionNote)
                : null
            ),

          // Installer Footer Action Row
          h.div
            .style({
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              gap: "10px",
              flexWrap: "wrap",
              paddingTop: "6px",
              borderTop: `1px solid ${WB_COLORS.hairline}`
            })
            .children(
              h.span
                .style({
                  fontSize: "12px",
                  color: installBlocked
                    ? WB_COLORS.alert
                    : model.bundleInstalled
                      ? WB_COLORS.ok
                      : WB_COLORS.inkMuted
                })
                .children(
                  !sigValid
                    ? "Install blocked: Unsigned .mcpb rejected by enterprise signature policy."
                    : model.decoyAlertActive
                      ? "Install paused: Quarantine active duplicate-key decoy alert first."
                      : model.bundleInstalled
                        ? "Bundle installed & isolated inside 3-layer mcp-app:// sandbox."
                        : "Ready to verify PKCS#7 chain, seal Keychain secrets, and mount bundle."
                ),
              h.button
                .attrs({
                  type: "button",
                  disabled: installBlocked ? "" : undefined,
                  "data-testid": "install-mcpb-bundle-btn"
                })
                .style({
                  ...wbButtonStyle({
                    variant: installBlocked ? "subtle" : model.bundleInstalled ? "ok" : "primary"
                  }),
                  opacity: installBlocked ? "0.48" : "1",
                  cursor: installBlocked ? "not-allowed" : "pointer"
                })
                .on("click", McpAppTripleSandboxMessage.InstalledMcpbBundle())
                .children(
                  Icon(h, {
                    name: installBlocked ? "lock" : model.bundleInstalled ? "check" : "download",
                    size: 14
                  }),
                  model.bundleInstalled ? "Installed v0.4 Bundle" : "Install .mcpb Bundle"
                )
            )
        )
    )
}

const renderSecurityAuditFooter = (
  h: Html.H<typeof McpAppTripleSandboxMessage.Type>,
  model: typeof McpAppTripleSandboxModel.Type
) =>
  h.div
    .attrs({ "data-testid": "mcp-security-audit-log" })
    .style({
      padding: "12px 16px",
      backgroundColor: WB_COLORS.surface0,
      borderTop: `1px solid ${WB_COLORS.hairline}`,
      display: "flex",
      flexDirection: "column",
      gap: "6px"
    })
    .children(
      h.div
        .style({
          fontSize: "11px",
          fontFamily: WB_FONTS.mono,
          color: WB_COLORS.inkMuted
        })
        .children("Sandbox & Gate Telemetry Stream (Most Recent First)"),
      h.div.style({ display: "flex", flexDirection: "column", gap: "5px" }).children(
        model.auditLog.slice(0, 3).map((ev) =>
          h.div
            .key(ev.id)
            .style({
              display: "flex",
              alignItems: "baseline",
              justifyContent: "space-between",
              gap: "10px",
              flexWrap: "wrap",
              fontSize: "11.5px"
            })
            .children(
              h.div.style({ display: "flex", alignItems: "center", gap: "8px", flexWrap: "wrap" }).children(
                wbBadge(h, { label: ev.layer, tone: ev.tone, mono: true }),
                h.span.style({ color: WB_COLORS.inkPrimary, fontWeight: "500" }).children(ev.summary),
                h.span.style({ color: WB_COLORS.inkMuted }).children(`— ${ev.detail}`)
              )
            )
        )
      )
    )
