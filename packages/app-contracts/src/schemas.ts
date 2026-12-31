/**
 * Canonical Effect `4.2.0` `effect/Schema` wire & persistence schemas for
 * OpenAgents Desktop, Mobile, Local Bridge HTTP/SSE, and LWW Assistant Sync.
 *
 * All untrusted boundary payloads (Electron IPC, HTTP bridge JSON, SQLite blobs,
 * SSE frames) decode through these schemas rather than `JSON.parse() as T`.
 */
import * as Schema from "effect/Schema"

export const APP_CONTRACT_SCHEMA_VERSIONS = {
  session: "openagents.session.v1",
  desktopBridge: "openagents.desktop.bridge.v1",
  sync: "openagents.sync.v1"
} as const

export type AppContractSchemaVersion =
  (typeof APP_CONTRACT_SCHEMA_VERSIONS)[keyof typeof APP_CONTRACT_SCHEMA_VERSIONS]

// ============================================================================
// Routing & Local Bridge Schemas
// ============================================================================

export const RouteKindSchema = Schema.Literals(["loopback", "lan", "tailscale", "public"])

export const CandidateRouteSchema = Schema.Struct({
  kind: RouteKindSchema,
  url: Schema.String
})

export const LocalBridgeCandidateRouteSchema = CandidateRouteSchema

export const RemoteTunnelStatusSchema = Schema.Literals([
  "disabled",
  "provisioning",
  "connected",
  "error"
])

export const RemoteTunnelStateSchema = Schema.Struct({
  enabled: Schema.Boolean,
  status: RemoteTunnelStatusSchema,
  stage: Schema.optional(Schema.String),
  publicUrl: Schema.NullOr(Schema.String),
  routeLabel: Schema.NullOr(Schema.String),
  error: Schema.optional(Schema.String)
})

export const LocalBridgeInfoSchema = Schema.Struct({
  running: Schema.Boolean,
  serverId: Schema.String,
  hostName: Schema.String,
  version: Schema.String,
  loopbackUrl: Schema.String,
  lanUrl: Schema.NullOr(Schema.String),
  tailscaleUrl: Schema.NullOr(Schema.String),
  tunnelUrl: Schema.NullOr(Schema.String),
  remoteTunnel: RemoteTunnelStateSchema,
  port: Schema.Number,
  loopbackToken: Schema.String,
  hostPublicKey: Schema.String,
  fingerprint: Schema.String,
  pairingCode: Schema.String,
  pairingCodeExpiresAt: Schema.String,
  pairingUri: Schema.String,
  candidateUrls: Schema.Array(LocalBridgeCandidateRouteSchema),
  pairedDeviceCount: Schema.Number
})

// ============================================================================
// Routines, Memory & Personas Schemas
// ============================================================================

export const RoutineHarnessSchema = Schema.Literals([
  "psionic-code",
  "antigravity",
  "opencode",
  "droid",
  "maple"
])

export const RoutineExecutionTargetSchema = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("cloud-eve")
  }),
  Schema.Struct({
    kind: Schema.Literal("paired-desktop"),
    hostId: Schema.optional(Schema.String),
    harness: Schema.optional(RoutineHarnessSchema),
    cwd: Schema.optional(Schema.String)
  }),
  Schema.Struct({
    kind: Schema.Literal("auto-hybrid"),
    preferredHostId: Schema.optional(Schema.String)
  })
])

export const RoutineApprovalPolicySchema = Schema.Literals(["auto", "always", "once"])

export const RoutineRunStatusSchema = Schema.Literals([
  "skipped-gate",
  "succeeded",
  "awaiting-approval",
  "failed"
])

export const RoutineRecordSchema = Schema.Struct({
  id: Schema.String,
  title: Schema.String,
  personaId: Schema.optional(Schema.String),
  target: RoutineExecutionTargetSchema,
  cronExpression: Schema.String,
  timezone: Schema.String,
  prompt: Schema.String,
  gateCommand: Schema.optional(Schema.String),
  enabled: Schema.Boolean,
  approvalPolicy: RoutineApprovalPolicySchema,
  nextRunAt: Schema.optional(Schema.Number),
  lastRunAt: Schema.optional(Schema.Number),
  lastRunStatus: Schema.optional(RoutineRunStatusSchema),
  updatedAt: Schema.Number,
  deletedAt: Schema.optional(Schema.Number)
})

export const RoutineRunRecordSchema = Schema.Struct({
  id: Schema.String,
  routineId: Schema.String,
  startedAt: Schema.Number,
  finishedAt: Schema.optional(Schema.Number),
  status: RoutineRunStatusSchema,
  gateOutput: Schema.optional(Schema.String),
  threadId: Schema.optional(Schema.String),
  summary: Schema.optional(Schema.String),
  tokenCostUsd: Schema.optional(Schema.Number)
})

export const MemoryCategorySchema = Schema.Literals(["preference", "project", "work", "fact"])

export const MemoryScopeSchema = Schema.Union([
  Schema.Literal("global"),
  Schema.TemplateLiteral(["agent:", Schema.String]),
  Schema.TemplateLiteral(["project:", Schema.String])
])

export const MemoryRecordSchema = Schema.Struct({
  id: Schema.String,
  text: Schema.String,
  category: MemoryCategorySchema,
  scope: MemoryScopeSchema,
  source: Schema.optional(Schema.String),
  updatedAt: Schema.Number,
  deletedAt: Schema.optional(Schema.Number)
})

export const AgentPersonaRecordSchema = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  role: Schema.String,
  instructions: Schema.String,
  icon: Schema.String,
  accentColor: Schema.String,
  defaultTarget: Schema.optional(RoutineExecutionTargetSchema),
  allowedConnectors: Schema.Array(Schema.String),
  skillIds: Schema.Array(Schema.String),
  pinned: Schema.Boolean,
  updatedAt: Schema.Number,
  deletedAt: Schema.optional(Schema.Number)
})

// ============================================================================
// ACP Tool Call, Plan, Question & Stream Event Schemas
// ============================================================================

export const AgyToolCallKindSchema = Schema.Literals([
  "read",
  "edit",
  "execute",
  "search",
  "fetch",
  "delete",
  "move",
  "other"
])

export const AgyToolCallStatusSchema = Schema.Literals([
  "pending",
  "in_progress",
  "completed",
  "failed",
  "cancelled"
])

export const AgyToolCallInfoSchema = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  kind: AgyToolCallKindSchema,
  title: Schema.String,
  status: AgyToolCallStatusSchema,
  target: Schema.optional(Schema.String),
  command: Schema.optional(Schema.String),
  inputPreview: Schema.optional(Schema.String),
  outputPreview: Schema.optional(Schema.String),
  exitCode: Schema.optional(Schema.Number)
})

export const AgyPlanStepStatusSchema = Schema.Literals([
  "pending",
  "in_progress",
  "completed",
  "skipped",
  "failed"
])

export const AgyPlanStepSchema = Schema.Struct({
  title: Schema.String,
  status: AgyPlanStepStatusSchema,
  priority: Schema.optional(Schema.String)
})

export const AgyQuestionOptionSchema = Schema.Struct({
  id: Schema.String,
  label: Schema.String,
  description: Schema.optional(Schema.String)
})

export const AgyQuestionItemSchema = Schema.Struct({
  id: Schema.String,
  prompt: Schema.String,
  options: Schema.Array(AgyQuestionOptionSchema),
  multiSelect: Schema.optional(Schema.Boolean),
  allowOther: Schema.optional(Schema.Boolean)
})

export const AgyQuestionRequestSchema = Schema.Struct({
  requestId: Schema.String,
  runId: Schema.String,
  threadId: Schema.String,
  title: Schema.optional(Schema.String),
  questions: Schema.Array(AgyQuestionItemSchema)
})

export const AgyStreamEventSchema = Schema.Union([
  Schema.Struct({
    type: Schema.Literal("init"),
    runId: Schema.String,
    threadId: Schema.String,
    conversationId: Schema.String,
    cwd: Schema.optional(Schema.String),
    permissionMode: Schema.optional(Schema.String)
  }),
  Schema.Struct({
    type: Schema.Literal("delta"),
    runId: Schema.String,
    threadId: Schema.String,
    text: Schema.String
  }),
  Schema.Struct({
    type: Schema.Literal("thought"),
    runId: Schema.String,
    threadId: Schema.String,
    text: Schema.String
  }),
  Schema.Struct({
    type: Schema.Literal("tool_call"),
    runId: Schema.String,
    threadId: Schema.String,
    toolCall: AgyToolCallInfoSchema
  }),
  Schema.Struct({
    type: Schema.Literal("plan"),
    runId: Schema.String,
    threadId: Schema.String,
    steps: Schema.Array(AgyPlanStepSchema)
  }),
  Schema.Struct({
    type: Schema.Literal("question"),
    runId: Schema.String,
    threadId: Schema.String,
    question: AgyQuestionRequestSchema
  }),
  Schema.Struct({
    type: Schema.Literal("question_resolved"),
    runId: Schema.String,
    threadId: Schema.String,
    requestId: Schema.String
  }),
  Schema.Struct({
    type: Schema.Literal("title"),
    runId: Schema.String,
    threadId: Schema.String,
    title: Schema.String
  }),
  Schema.Struct({
    type: Schema.Literal("activity"),
    runId: Schema.String,
    threadId: Schema.String,
    stepType: Schema.String,
    state: Schema.String,
    label: Schema.String
  }),
  Schema.Struct({
    type: Schema.Literal("result"),
    runId: Schema.String,
    threadId: Schema.String,
    conversationId: Schema.optional(Schema.String),
    status: Schema.String,
    response: Schema.optional(Schema.String),
    durationSeconds: Schema.optional(Schema.Number)
  }),
  Schema.Struct({
    type: Schema.Literal("error"),
    runId: Schema.String,
    threadId: Schema.String,
    message: Schema.String
  }),
  Schema.Struct({
    type: Schema.Literal("done"),
    runId: Schema.String,
    threadId: Schema.String,
    exitCode: Schema.NullOr(Schema.Number),
    cancelled: Schema.optional(Schema.Boolean)
  })
])

// ============================================================================
// Boundary Decoders
// ============================================================================

export const decodeRoutineRecordSync = Schema.decodeUnknownSync(RoutineRecordSchema)
export const decodeRoutineRecordEffect = Schema.decodeUnknownEffect(RoutineRecordSchema)

export const decodeMemoryRecordSync = Schema.decodeUnknownSync(MemoryRecordSchema)
export const decodeMemoryRecordEffect = Schema.decodeUnknownEffect(MemoryRecordSchema)

export const decodeAgentPersonaRecordSync = Schema.decodeUnknownSync(AgentPersonaRecordSchema)
export const decodeAgentPersonaRecordEffect = Schema.decodeUnknownEffect(AgentPersonaRecordSchema)

export const decodeAgyToolCallInfoSync = Schema.decodeUnknownSync(AgyToolCallInfoSchema)
export const decodeAgyToolCallInfoEffect = Schema.decodeUnknownEffect(AgyToolCallInfoSchema)

export const decodeAgyStreamEventSync = Schema.decodeUnknownSync(AgyStreamEventSchema)
export const decodeAgyStreamEventEffect = Schema.decodeUnknownEffect(AgyStreamEventSchema)

export const decodeLocalBridgeInfoSync = Schema.decodeUnknownSync(LocalBridgeInfoSchema)
export const decodeLocalBridgeInfoEffect = Schema.decodeUnknownEffect(LocalBridgeInfoSchema)
