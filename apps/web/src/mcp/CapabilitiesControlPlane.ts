import { Effect, Layer, Schema } from "effect"
import { McpServer, Tool, Toolkit } from "effect/ai"
import { CapabilityGrantService } from "../server/CapabilityGrantService.ts"
import {
  TestTimeCapabilityService,
  type TestTimeCapabilityServiceApi
} from "../server/TestTimeCapabilityService.ts"
import {
  CapabilityAdmissionRequest,
  CapabilityDefinition,
  CapabilityEffectsPatch,
  CapabilityEffectScope,
  CapabilityEvalCase,
  CapabilityEvalRunRecord,
  CapabilityImplementationKind,
  CapabilitySummaryItem,
  SignedCapabilityManifest
} from "@openagentsinc/shared/capability-grants.ts"
import { CAPABILITIES_MCP_WRITE_TOOLS, McpCurrentAccount } from "./OAuthServer.ts"
import { withMcpSpan } from "./Telemetry.ts"

export { CAPABILITIES_MCP_WRITE_TOOLS }

/**
 * Test-Time Capabilities & NIP-CAP Separated Authority Grants MCP Control Plane (ADE-5):
 *  - `capabilities_draft`             (`openagents.capabilities.draft`)             — write
 *  - `capabilities_run_evals`         (`openagents.capabilities.run_evals`)         — write
 *  - `capabilities_request_admission` (`openagents.capabilities.request_admission`) — write (requires passing eval; never self-approves)
 *  - `capabilities_list`              (`openagents.capabilities.list`)              — read
 *  - `capabilities_revoke`            (`openagents.capabilities.revoke`)            — write (destructive)
 *  - `capabilities_export_manifest`   (`openagents.capabilities.export_manifest`)   — read (signed NIP-EXT manifest)
 */

export const CAPABILITIES_MCP_TOOL_NAMES = [
  "capabilities_draft",
  "capabilities_run_evals",
  "capabilities_request_admission",
  "capabilities_list",
  "capabilities_revoke",
  "capabilities_export_manifest"
] as const

const CapabilitiesDraftTool = Tool.make("capabilities_draft", {
  description:
    "Draft a new test-time capability definition and eval suite (status='draft', not yet executable operationally). Declares independent NIP-CAP effects (reads, writes, network, process, delegates).",
  parameters: Schema.Struct({
    capability_id: Schema.optional(Schema.String),
    name: Schema.String,
    description: Schema.String,
    version: Schema.optional(Schema.String),
    input_schema_json: Schema.optional(Schema.String),
    declared_effects: CapabilityEffectsPatch,
    implementation_kind: CapabilityImplementationKind,
    implementation_source: Schema.String,
    eval_cases: Schema.Array(CapabilityEvalCase)
  }),
  success: Schema.Struct({
    ok: Schema.Boolean,
    capability: CapabilityDefinition
  }),
  failure: Schema.String,
  dependencies: [McpCurrentAccount]
})
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, false)
  .annotate(Tool.OpenWorld, false)

const CapabilitiesRunEvalsTool = Tool.make("capabilities_run_evals", {
  description:
    "Execute a capability's eval suite inside an isolated deterministic sandbox under a bounded NIP-CAP evaluation grant (zero operational writes, process execution, or network mutations).",
  parameters: Schema.Struct({
    capability_id: Schema.String,
    timeout_ms: Schema.optional(Schema.Number)
  }),
  success: Schema.Struct({
    ok: Schema.Boolean,
    evalRun: CapabilityEvalRunRecord
  }),
  failure: Schema.String,
  dependencies: [McpCurrentAccount]
})
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, false)
  .annotate(Tool.OpenWorld, false)

const CapabilitiesRequestAdmissionTool = Tool.make("capabilities_request_admission", {
  description:
    "Request explicit user operational admission for a capability that has passed its evaluation suite. Returns a structured CapabilityAdmissionRequest for the CapabilityAdmissionCard UI; NEVER grants operational authority without user approval.",
  parameters: Schema.Struct({
    capability_id: Schema.String,
    requested_effects: Schema.optional(CapabilityEffectsPatch),
    scope: Schema.optional(CapabilityEffectScope)
  }),
  success: Schema.Struct({
    ok: Schema.Boolean,
    admissionRequest: CapabilityAdmissionRequest
  }),
  failure: Schema.String,
  dependencies: [McpCurrentAccount]
})
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, false)
  .annotate(Tool.OpenWorld, false)

const CapabilitiesListTool = Tool.make("capabilities_list", {
  description:
    "List drafted, evaluated, admitted, and revoked test-time capabilities for the authenticated account along with latest eval results and active NIP-CAP operational grants.",
  parameters: Schema.Struct({
    status: Schema.optional(Schema.Literals(["draft", "evaluated", "admitted", "revoked"]))
  }),
  success: Schema.Struct({
    capabilities: Schema.Array(CapabilitySummaryItem),
    count: Schema.Number
  }),
  failure: Schema.String,
  dependencies: [McpCurrentAccount]
})
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, false)

const CapabilitiesRevokeTool = Tool.make("capabilities_revoke", {
  description:
    "Immediately revoke active operational NIP-CAP grants for a test-time capability so subsequent executions are blocked.",
  parameters: Schema.Struct({
    capability_id: Schema.String,
    reason: Schema.optional(Schema.String)
  }),
  success: Schema.Struct({
    ok: Schema.Boolean,
    capabilityId: Schema.String,
    revokedGrantCount: Schema.Number,
    capability: CapabilityDefinition
  }),
  failure: Schema.String,
  dependencies: [McpCurrentAccount]
})
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, true)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, false)

const CapabilitiesExportManifestTool = Tool.make("capabilities_export_manifest", {
  description:
    "Export an inspectable, SHA-256-digested signed NIP-EXT manifest (openagents.nip-ext.manifest.v1) for an evaluated capability, scrubbed of all local credentials and machine paths.",
  parameters: Schema.Struct({
    capability_id: Schema.String
  }),
  success: Schema.Struct({
    ok: Schema.Boolean,
    manifest: SignedCapabilityManifest
  }),
  failure: Schema.String,
  dependencies: [McpCurrentAccount]
})
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, false)

export const CapabilitiesMcpToolkit = Toolkit.make(
  CapabilitiesDraftTool,
  CapabilitiesRunEvalsTool,
  CapabilitiesRequestAdmissionTool,
  CapabilitiesListTool,
  CapabilitiesRevokeTool,
  CapabilitiesExportManifestTool
)

export interface CapabilitiesToolkitDeps {
  readonly capabilityService: TestTimeCapabilityServiceApi
}

export const makeCapabilitiesToolkitHandlers = (deps: CapabilitiesToolkitDeps) => {
  const { capabilityService } = deps

  return CapabilitiesMcpToolkit.toLayer({
    capabilities_draft: (params) =>
      Effect.gen(function*() {
        const account = yield* McpCurrentAccount
        const drafted = yield* capabilityService
          .draftCapability(account.accountId, {
            ...(params.capability_id !== undefined ? { capabilityId: params.capability_id } : {}),
            name: params.name,
            description: params.description,
            ...(params.version !== undefined ? { version: params.version } : {}),
            ...(params.input_schema_json !== undefined
              ? { inputSchemaJson: params.input_schema_json }
              : {}),
            declaredEffects: params.declared_effects,
            implementationKind: params.implementation_kind,
            implementationSource: params.implementation_source,
            evalCases: [...params.eval_cases]
          })
          .pipe(Effect.mapError((e) => `${e.code}: ${e.message}`))
        return { ok: true, capability: drafted }
      }).pipe(withMcpSpan({ method: "tools/call", target: "capabilities_draft" })),

    capabilities_run_evals: (params) =>
      Effect.gen(function*() {
        const account = yield* McpCurrentAccount
        const evalRun = yield* capabilityService
          .runCapabilityEvals(account.accountId, params.capability_id, {
            ...(params.timeout_ms !== undefined ? { timeoutMs: params.timeout_ms } : {})
          })
          .pipe(Effect.mapError((e) => `${e.code}: ${e.message}`))
        return { ok: evalRun.passed, evalRun }
      }).pipe(withMcpSpan({ method: "tools/call", target: "capabilities_run_evals" })),

    capabilities_request_admission: (params) =>
      Effect.gen(function*() {
        const account = yield* McpCurrentAccount
        const admissionRequest = yield* capabilityService
          .requestOperationalAdmission(
            account.accountId,
            params.capability_id,
            params.requested_effects,
            params.scope
          )
          .pipe(Effect.mapError((e) => `${e.code}: ${e.message}`))
        return { ok: true, admissionRequest }
      }).pipe(withMcpSpan({ method: "tools/call", target: "capabilities_request_admission" })),

    capabilities_list: (params) =>
      Effect.gen(function*() {
        const account = yield* McpCurrentAccount
        const all = yield* capabilityService.listCapabilities(account.accountId)
        const filtered =
          params.status !== undefined
            ? all.filter((item) => item.capability.status === params.status)
            : all
        return {
          capabilities: [...filtered],
          count: filtered.length
        }
      }).pipe(withMcpSpan({ method: "tools/call", target: "capabilities_list" })),

    capabilities_revoke: (params) =>
      Effect.gen(function*() {
        const account = yield* McpCurrentAccount
        const revoked = yield* capabilityService
          .revokeCapability(account.accountId, params.capability_id, params.reason)
          .pipe(Effect.mapError((e) => `${e.code}: ${e.message}`))
        return {
          ok: revoked.ok,
          capabilityId: revoked.capabilityId,
          revokedGrantCount: revoked.revokedGrantCount,
          capability: revoked.capability
        }
      }).pipe(withMcpSpan({ method: "tools/call", target: "capabilities_revoke" })),

    capabilities_export_manifest: (params) =>
      Effect.gen(function*() {
        const account = yield* McpCurrentAccount
        const manifest = yield* capabilityService
          .exportSignedManifest(account.accountId, params.capability_id)
          .pipe(Effect.mapError((e) => `${e.code}: ${e.message}`))
        return { ok: true, manifest }
      }).pipe(withMcpSpan({ method: "tools/call", target: "capabilities_export_manifest" }))
  })
}

export const makeCapabilitiesControlPlaneRegistrations = () =>
  Layer.unwrap(
    Effect.gen(function*() {
      const capOpt = yield* Effect.serviceOption(TestTimeCapabilityService)
      const grantOpt = yield* Effect.serviceOption(CapabilityGrantService)
      const capabilityService =
        capOpt._tag === "Some"
          ? capOpt.value
          : TestTimeCapabilityService.make({
              grantService:
                grantOpt._tag === "Some" ? grantOpt.value : CapabilityGrantService.makeMemory()
            })

      const handlers = makeCapabilitiesToolkitHandlers({ capabilityService })

      const CapabilitiesListResource = McpServer.resource({
        uri: "openagents://capabilities",
        name: "test_time_capabilities",
        description:
          "Test-time capabilities, evaluation summaries, and NIP-CAP operational grants for the authenticated account.",
        mimeType: "application/json",
        content: Effect.gen(function*() {
          const account = yield* McpCurrentAccount
          const capabilities = yield* capabilityService.listCapabilities(account.accountId)
          return JSON.stringify({ capabilities }, null, 2)
        })
      })

      return Layer.mergeAll(
        McpServer.toolkit(CapabilitiesMcpToolkit).pipe(Layer.provide(handlers)),
        CapabilitiesListResource
      )
    })
  )
