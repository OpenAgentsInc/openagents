/**
 * Shared TypeScript contract for `#capabilities/trace-seller` subpath imports.
 *
 * Resolved to `traceSeller.disabled.ts` under BOTH `v0.2` (`local-psionic`) AND `v0.3`
 * (`0.3.x` `cloud`) conditions so literally 0 bytes and 0 CLI/slash/tool surfaces of
 * Trace Seller ship in `v0.2` or `v0.3`.
 *
 * Resolved to `traceSeller.live.ts` strictly under `--conditions=psionic-trace-seller`
 * (`>= 0.4.0` builds, `--profile v04-cloud`, and `vitest.v04.config.ts`).
 */
import type { OpenAgentsStoredAuth } from "../auth/openagentsAuth.ts"
import type {
  AgentPermissionMode,
  StructuredToolApprovalHandler
} from "../chat/permissions.ts"
import type { CommandDescriptor } from "../contracts/command.ts"
import type { WorkspaceTool } from "../tools/workspaceTools.ts"

export type TraceSellerSlashOutcome =
  | { readonly kind: "output"; readonly text: string }
  | { readonly kind: "prompt"; readonly prompt: string }

export interface SessionTraceSellerHost {
  readonly isPluginEnabled: () => boolean
  readonly getTools: () => ReadonlyArray<WorkspaceTool>
  readonly formatPromptSection: () => string
  readonly executeTraceSellerSlashSync: (rawArgs: string) => TraceSellerSlashOutcome
  readonly executeSellTracesSlashSync: (rawArgs: string) => TraceSellerSlashOutcome
  readonly dispose: () => Promise<void>
}

export interface CreateSessionTraceSellerHostOptions {
  readonly cwd: string
  readonly homeDir?: string | undefined
  readonly getDepth: () => number
  readonly getCloudAuth: () => OpenAgentsStoredAuth | undefined
  readonly getPermissionMode: () => AgentPermissionMode
  readonly getActiveApprovalHandler: () => StructuredToolApprovalHandler | undefined
  readonly getFetchImpl: () => typeof fetch | undefined
  readonly onPluginStateChanged?: (() => void) | undefined
}

export interface TraceSellerCapabilities {
  readonly traceSellerEnabled: boolean
  getBuiltinSlashCommands(): ReadonlyArray<CommandDescriptor>
  createSessionTraceSellerHost(
    options: CreateSessionTraceSellerHostOptions
  ): SessionTraceSellerHost | undefined
  runCliSubcommand(argv: ReadonlyArray<string>): Promise<number>
}
