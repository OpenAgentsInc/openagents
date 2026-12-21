import path from "node:path"
import { fileURLToPath } from "node:url"
import {
  createLocalRsiTools,
  registerRsiDefaultBenchScriptPath,
  type RsiLoopStore
} from "@openagentsinc/agent/psionic-engine/rsi/index.ts"
import { cloudCapabilities } from "#capabilities/cloud"
import type { OpenAgentsStoredAuth } from "../auth/openagentsAuth.ts"
import type { WorkspaceTool } from "../tools/workspaceTools.ts"

registerRsiDefaultBenchScriptPath(
  path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../scripts/bench-pq4a-tps.ts")
)

export type RsiCloudVerb =
  | "onboard"
  | "start"
  | "run_shift"
  | "status"
  | "pause"
  | "resume"
  | "set_cap"
  | "scorecard"

export async function invokeOpenAgentsRsiAction(options: {
  readonly verb: RsiCloudVerb
  readonly input: Record<string, unknown>
  readonly auth: OpenAgentsStoredAuth | undefined
  readonly scope?: string | undefined
  readonly scopeId?: string | undefined
  readonly fetchImpl?: typeof fetch | undefined
  readonly timeoutMs?: number | undefined
}): Promise<
  | { readonly ok: true; readonly action: string; readonly result: Record<string, unknown> }
  | { readonly ok: false; readonly action: string; readonly error: string }
> {
  return cloudCapabilities.invokeRsiCloudAction(options)
}

export function createRsiTools(options: {
  readonly store: RsiLoopStore
  readonly getCloudAuth: () => OpenAgentsStoredAuth | undefined
  readonly getCwd: () => string
}): ReadonlyArray<WorkspaceTool> {
  const localTools = createLocalRsiTools({ store: options.store, getCwd: options.getCwd })
  const rsiCloudTool = cloudCapabilities.createRsiCloudTool(options)
  return rsiCloudTool ? [...localTools, rsiCloudTool] : localTools
}

export * from "@openagentsinc/agent/psionic-engine/rsi/index.ts"
