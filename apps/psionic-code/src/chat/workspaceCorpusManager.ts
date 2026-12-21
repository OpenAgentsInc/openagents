import { bindWorkspaceCorpusRuntime } from "@openagentsinc/agent/psionic-engine/context/workspaceCorpus/index.ts"
import { psionicCodeProviderRuntime } from "./provider.ts"

const boundWorkspaceCorpus = bindWorkspaceCorpusRuntime(psionicCodeProviderRuntime)

export const {
  WorkspaceCorpusManager,
  hasProbedExternalCorpusCapability,
  resolveSafeWorkspaceCorpusEndpoint,
  assertFinalRouteUrlSafe,
  requestWorkspaceCorpusAdd,
  requestWorkspaceCorpusRemove,
  requestWorkspaceCorpusList
} = boundWorkspaceCorpus

export type WorkspaceCorpusManager = InstanceType<
  typeof boundWorkspaceCorpus.WorkspaceCorpusManager
>
export * from "@openagentsinc/agent/psionic-engine/context/workspaceCorpus/index.ts"
