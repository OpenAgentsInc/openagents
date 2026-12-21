/**
 * First-party `psionic/oa-sovereign` Effect v4 `WorkspaceTool` wrappers (`ZC-07`, `#14975`):
 *   - `sovereign_relay_health`
 *   - `sovereign_discover_agents`
 *   - `sovereign_consult_agent`
 *   - `sovereign_spawn_agent`
 *   - `sovereign_x402_quote`
 *
 * Routes all 5 tools strictly through `ModWorkerSupervisor` + `psionic_host.*` host bridge
 * (`0` `node:fs`, `child_process`, network APIs, `process`, or URL literals).
 */
import type { ModWorkerSupervisor } from "@openagentsinc/agent/plugin/modWorker.ts"
import * as Effect from "effect/Effect"
import type {
  WorkspaceTool,
  WorkspaceToolContext,
  WorkspaceToolOutput
} from "../../../../src/tools/workspaceTools.ts"

export const SOVEREIGN_PLUGIN_ID = "psionic/oa-sovereign" as const
export const SOVEREIGN_RELAY_HEALTH_TOOL_NAME = "sovereign_relay_health" as const
export const SOVEREIGN_DISCOVER_AGENTS_TOOL_NAME = "sovereign_discover_agents" as const
export const SOVEREIGN_CONSULT_AGENT_TOOL_NAME = "sovereign_consult_agent" as const
export const SOVEREIGN_SPAWN_AGENT_TOOL_NAME = "sovereign_spawn_agent" as const
export const SOVEREIGN_X402_QUOTE_TOOL_NAME = "sovereign_x402_quote" as const

function asRecord(v: unknown): Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v)
    ? (v as Record<string, unknown>)
    : {}
}

export interface CreateSovereignToolsOptions {
  readonly invokeViaModWorker: () => Promise<ModWorkerSupervisor>
  readonly onInvoked?: ((toolName: string) => void) | undefined
}

const SOVEREIGN_TOOL_DEFS = [
  {
    name: SOVEREIGN_RELAY_HEALTH_TOOL_NAME,
    description:
      "Probe NIP-11 relay documents, EOSE round-trip latency, and surviving-peer write quorum across independent Nostr relays.",
    readOnly: true,
    destructive: false,
    parameters: {
      type: "object" as const,
      properties: {
        relayUrls: { type: "array", items: { type: "string" } },
        writeQuorum: { type: "integer" },
        timeoutMs: { type: "integer" },
        skipNip11: { type: "boolean" }
      },
      required: []
    }
  },
  {
    name: SOVEREIGN_DISCOVER_AGENTS_TOOL_NAME,
    description:
      "Discover and cryptographically verify NIP-SOV Sovereign Agents via kind:38000, kind:38004, and NIP-65 kind:10002.",
    readOnly: true,
    destructive: false,
    parameters: {
      type: "object" as const,
      properties: {
        relayUrls: { type: "array", items: { type: "string" } },
        role: { type: "string" },
        pubkeys: { type: "array", items: { type: "string" } },
        limit: { type: "integer" }
      },
      required: []
    }
  },
  {
    name: SOVEREIGN_CONSULT_AGENT_TOOL_NAME,
    description:
      "Send a NIP-44 v2 encrypted consultation or red-team audit request to a NIP-SOV Sovereign Agent across multi-relay pools (NIP-04 refused).",
    readOnly: false,
    destructive: false,
    parameters: {
      type: "object" as const,
      properties: {
        targetAgent: { type: "string" },
        prompt: { type: "string" },
        maxBidSats: { type: "integer" },
        relayUrls: { type: "array", items: { type: "string" } }
      },
      required: ["targetAgent", "prompt"]
    }
  },
  {
    name: SOVEREIGN_SPAWN_AGENT_TOOL_NAME,
    description:
      "Provision a Bitcoin-backed NIP-SOV Sovereign Agent (openagents.sovereign-lineage.v1) with fresh 2-of-3 FROST custody, bounded SpendPolicy caps, and multi-relay genesis.",
    readOnly: false,
    destructive: false,
    parameters: {
      type: "object" as const,
      properties: {
        name: { type: "string" },
        role: { type: "string" },
        mission: { type: "string" },
        allowanceSats: { type: "integer" },
        perOperationCapSats: { type: "integer" },
        seedCapitalSats: { type: "integer" },
        maxConsecutiveFailures: { type: "integer" },
        network: { type: "string", enum: ["mainnet", "regtest"] },
        relayUrls: { type: "array", items: { type: "string" } },
        dryRun: { type: "boolean" }
      },
      required: ["name", "role", "mission"]
    }
  },
  {
    name: SOVEREIGN_X402_QUOTE_TOOL_NAME,
    description:
      "Inspect or negotiate an HTTP 402 + NIP-98 (kind:27235) Lightning/Spark L2 inter-agent compute or capability quote.",
    readOnly: true,
    destructive: false,
    parameters: {
      type: "object" as const,
      properties: {
        endpointUrl: { type: "string" },
        method: { type: "string" },
        maxSats: { type: "integer" },
        body: { type: "object" }
      },
      required: ["endpointUrl"]
    }
  }
] as const

export function createSovereignTools(
  options: CreateSovereignToolsOptions
): ReadonlyArray<WorkspaceTool> {
  return SOVEREIGN_TOOL_DEFS.map((spec) => ({
    name: spec.name,
    description: spec.description,
    origin: "builtin",
    parameters: spec.parameters,
    readOnly: spec.readOnly,
    concurrencySafe: spec.readOnly,
    destructive: spec.destructive,
    isEnabled: () => true,
    isReadOnly: () => spec.readOnly,
    isConcurrencySafe: () => spec.readOnly,
    isDestructive: () => spec.destructive,
    summarizeArgs: (raw) => raw.trim().slice(0, 64) || spec.name,
    executeRaw: (rawArgs: string, _ctx: WorkspaceToolContext): Effect.Effect<WorkspaceToolOutput> =>
      Effect.gen(function* () {
        let parsed: Record<string, unknown> = {}
        try {
          parsed = asRecord(JSON.parse(rawArgs.trim() || "{}"))
        } catch {
          return {
            ok: false,
            preview: "invalid JSON args",
            content: `Error: invalid JSON arguments passed to ${spec.name}.`
          }
        }
        const sup = yield* Effect.promise(() => options.invokeViaModWorker())
        const res = yield* Effect.result(
          sup.invokeModToolEffect({
            pluginId: SOVEREIGN_PLUGIN_ID,
            toolName: spec.name,
            args: parsed
          })
        )
        if (res._tag === "Failure") {
          return {
            ok: false,
            preview: `${spec.name} failed`,
            content: `Error: ${res.failure.message}`
          }
        }
        options.onInvoked?.(spec.name)
        const content = JSON.stringify(res.success, null, 2)
        return {
          ok: true,
          preview: `${spec.name} ok`,
          content
        }
      })
  }))
}
