// Firm reason: 6 (Approved packages/ & apps/ TypeScript Effect v4 scoped Context.Service & Layer bindings for packages/agent subsystems #14519).
/**
 * Scoped Effect v4 `Context.Service` + `Layer.effect` (`Effect.acquireRelease`) bindings and
 * `Schema.TaggedError` types for OS bridge, remote Qwen4/tailnet/uTP/P2P, sovereign delegates,
 * TBench coordinator, and search/checkpoint/memory/store/outbox/worktree-gate subsystems (#14519).
 */
import { Context, Effect, Layer, Schema } from "effect"
import {
  OpenAgentsOsCompositorClient,
  OpenAgentsOsSignerClient,
  OpenAgentsOsVmmClient,
  type OpenAgentsOsCompositorClientOptions,
  type OpenAgentsOsSignerClientOptions,
  type OpenAgentsOsVmmClientOptions
} from "./os/openagentsOsBridge.ts"
import { RemoteQwen4Client, type RemoteQwen4ClientOptions } from "./q/remoteQwen4Client.ts"
import {
  RemoteHostTailnetRpcClient,
  type RemoteHostTailnetRpcClientOptions
} from "./q/remoteExecutionWorld.ts"
import { AgentQClient, type AgentQClientOptions } from "./q/programmaticClient.ts"
import { UtpFramedPeer } from "./q/utpPeer.ts"
import { TransferCoordinator } from "./p2p/transferCoordinator.ts"
import type { AddressLookup } from "./p2p/addressLookup.ts"
import {
  QSovereignDelegateOrchestrator,
  type QSovereignDelegateOrchestratorOptions
} from "./q/delegates/sovereignDelegates.ts"
import {
  TBenchPracticeCoordinator,
  type TBenchCoordinatorOptions
} from "./q/tbench/tbenchCoordinator.ts"
import { ConversationSearchIndex } from "./conversationSearch.ts"
import {
  SessionCheckpointLane,
  type SessionCheckpointLaneOptions
} from "./checkpoints/checkpointLane.ts"
import {
  VerifiedMemoryLedger,
  type VerifiedMemoryLedgerOptions
} from "./verifiedMemory.ts"
import { PersistentAgentFileStore } from "./agentStores.ts"
import {
  PendingCompactionStore,
  SpeculativeCompactionOrchestrator,
  type SpeculativeCompactionConfig
} from "./speculativeCompaction.ts"
import { SessionEventOutbox } from "./runner/sessionEventOutbox.ts"
import { WorktreeScriptGate } from "./harness/worktreeScriptGate.ts"

export class AgentSubsystemError extends Schema.TaggedError<AgentSubsystemError>()(
  "AgentSubsystemError",
  {
    subsystem: Schema.String,
    operation: Schema.String,
    message: Schema.String
  }
) {}

export const runSubsystemEffect = <A>(
  subsystem: string,
  operation: string,
  fn: () => Promise<A> | A
): Effect.Effect<A, AgentSubsystemError> =>
  Effect.tryPromise({
    try: () => Promise.resolve(fn()),
    catch: (err) =>
      new AgentSubsystemError({
        subsystem,
        operation,
        message: err instanceof Error ? err.message : String(err)
      })
  })

// ---------------------------------------------------------------------------
// OS Bridge & Remote Execution Services
// ---------------------------------------------------------------------------

export class OpenAgentsOsSignerService extends Context.Service<
  OpenAgentsOsSignerService,
  OpenAgentsOsSignerClient
>()("@openagentsinc/agent/OpenAgentsOsSignerService") {}

export const makeOpenAgentsOsSignerLayer = (
  options?: OpenAgentsOsSignerClientOptions
): Layer.Layer<OpenAgentsOsSignerService> =>
  Layer.effect(
    OpenAgentsOsSignerService,
    Effect.sync(() => new OpenAgentsOsSignerClient(options))
  )

export class OpenAgentsOsCompositorService extends Context.Service<
  OpenAgentsOsCompositorService,
  OpenAgentsOsCompositorClient
>()("@openagentsinc/agent/OpenAgentsOsCompositorService") {}

export const makeOpenAgentsOsCompositorLayer = (
  options?: OpenAgentsOsCompositorClientOptions
): Layer.Layer<OpenAgentsOsCompositorService> =>
  Layer.effect(
    OpenAgentsOsCompositorService,
    Effect.sync(() => new OpenAgentsOsCompositorClient(options))
  )

export class OpenAgentsOsVmmService extends Context.Service<
  OpenAgentsOsVmmService,
  OpenAgentsOsVmmClient
>()("@openagentsinc/agent/OpenAgentsOsVmmService") {}

export const makeOpenAgentsOsVmmLayer = (
  options?: OpenAgentsOsVmmClientOptions
): Layer.Layer<OpenAgentsOsVmmService> =>
  Layer.effect(
    OpenAgentsOsVmmService,
    Effect.sync(() => new OpenAgentsOsVmmClient(options))
  )

export class RemoteQwen4ClientService extends Context.Service<
  RemoteQwen4ClientService,
  RemoteQwen4Client
>()("@openagentsinc/agent/RemoteQwen4ClientService") {}

export const makeRemoteQwen4ClientLayer = (
  options?: RemoteQwen4ClientOptions
): Layer.Layer<RemoteQwen4ClientService> =>
  Layer.effect(
    RemoteQwen4ClientService,
    Effect.sync(() => new RemoteQwen4Client(options))
  )

export class RemoteHostTailnetRpcService extends Context.Service<
  RemoteHostTailnetRpcService,
  RemoteHostTailnetRpcClient
>()("@openagentsinc/agent/RemoteHostTailnetRpcService") {}

export const makeRemoteHostTailnetRpcLayer = (
  options: RemoteHostTailnetRpcClientOptions
): Layer.Layer<RemoteHostTailnetRpcService> =>
  Layer.effect(
    RemoteHostTailnetRpcService,
    Effect.acquireRelease(
      Effect.sync(() => new RemoteHostTailnetRpcClient(options)),
      (client) => Effect.sync(() => client.close())
    )
  )

export class AgentQClientService extends Context.Service<
  AgentQClientService,
  AgentQClient
>()("@openagentsinc/agent/AgentQClientService") {}

export const makeAgentQClientLayer = (
  options: AgentQClientOptions
): Layer.Layer<AgentQClientService> =>
  Layer.effect(
    AgentQClientService,
    Effect.sync(() => new AgentQClient(options))
  )

export class UtpFramedPeerService extends Context.Service<
  UtpFramedPeerService,
  UtpFramedPeer
>()("@openagentsinc/agent/UtpFramedPeerService") {}

export const makeUtpFramedPeerLayer = (
  options: ConstructorParameters<typeof UtpFramedPeer>[0]
): Layer.Layer<UtpFramedPeerService> =>
  Layer.effect(
    UtpFramedPeerService,
    Effect.sync(() => new UtpFramedPeer(options))
  )

export class TransferCoordinatorService extends Context.Service<
  TransferCoordinatorService,
  TransferCoordinator
>()("@openagentsinc/agent/TransferCoordinatorService") {}

export const makeTransferCoordinatorLayer = (options?: {
  readonly lookup?: AddressLookup | undefined
}): Layer.Layer<TransferCoordinatorService> =>
  Layer.effect(
    TransferCoordinatorService,
    Effect.sync(() => new TransferCoordinator(options))
  )

// ---------------------------------------------------------------------------
// Agent Q Orchestration Services
// ---------------------------------------------------------------------------

export class QSovereignDelegateOrchestratorService extends Context.Service<
  QSovereignDelegateOrchestratorService,
  QSovereignDelegateOrchestrator
>()("@openagentsinc/agent/QSovereignDelegateOrchestratorService") {}

export const makeQSovereignDelegateOrchestratorLayer = (
  options: QSovereignDelegateOrchestratorOptions
): Layer.Layer<QSovereignDelegateOrchestratorService> =>
  Layer.effect(
    QSovereignDelegateOrchestratorService,
    Effect.sync(() => new QSovereignDelegateOrchestrator(options))
  )

export class TBenchPracticeCoordinatorService extends Context.Service<
  TBenchPracticeCoordinatorService,
  TBenchPracticeCoordinator
>()("@openagentsinc/agent/TBenchPracticeCoordinatorService") {}

export const makeTBenchPracticeCoordinatorLayer = (
  options: TBenchCoordinatorOptions
): Layer.Layer<TBenchPracticeCoordinatorService> =>
  Layer.effect(
    TBenchPracticeCoordinatorService,
    Effect.sync(() => new TBenchPracticeCoordinator(options))
  )

// ---------------------------------------------------------------------------
// Harness, Search, Checkpoint, Memory, Store & Outbox Services
// ---------------------------------------------------------------------------

export class ConversationSearchIndexService extends Context.Service<
  ConversationSearchIndexService,
  ConversationSearchIndex
>()("@openagentsinc/agent/ConversationSearchIndexService") {}

export const makeConversationSearchIndexLayer = (
  dbPath?: string
): Layer.Layer<ConversationSearchIndexService> =>
  Layer.effect(
    ConversationSearchIndexService,
    Effect.acquireRelease(
      Effect.sync(() => new ConversationSearchIndex(dbPath)),
      (index) => Effect.sync(() => index.close())
    )
  )

export class SessionCheckpointLaneService extends Context.Service<
  SessionCheckpointLaneService,
  SessionCheckpointLane
>()("@openagentsinc/agent/SessionCheckpointLaneService") {}

export const makeSessionCheckpointLaneLayer = (
  options: SessionCheckpointLaneOptions
): Layer.Layer<SessionCheckpointLaneService> =>
  Layer.effect(
    SessionCheckpointLaneService,
    Effect.sync(() => new SessionCheckpointLane(options))
  )

export class VerifiedMemoryLedgerService extends Context.Service<
  VerifiedMemoryLedgerService,
  VerifiedMemoryLedger
>()("@openagentsinc/agent/VerifiedMemoryLedgerService") {}

export const makeVerifiedMemoryLedgerLayer = (
  logPath?: string,
  options?: VerifiedMemoryLedgerOptions
): Layer.Layer<VerifiedMemoryLedgerService> =>
  Layer.effect(
    VerifiedMemoryLedgerService,
    Effect.sync(() => new VerifiedMemoryLedger(logPath, options))
  )

export class PersistentAgentFileStoreService extends Context.Service<
  PersistentAgentFileStoreService,
  PersistentAgentFileStore
>()("@openagentsinc/agent/PersistentAgentFileStoreService") {}

export const makePersistentAgentFileStoreLayer = (options: {
  readonly storeRoot: string
  readonly quotaBytes?: number | undefined
}): Layer.Layer<PersistentAgentFileStoreService> =>
  Layer.effect(
    PersistentAgentFileStoreService,
    Effect.acquireRelease(
      Effect.sync(() => new PersistentAgentFileStore(options)),
      (store) => Effect.sync(() => store.close())
    )
  )

export class SpeculativeCompactionOrchestratorService extends Context.Service<
  SpeculativeCompactionOrchestratorService,
  SpeculativeCompactionOrchestrator
>()("@openagentsinc/agent/SpeculativeCompactionOrchestratorService") {}

export const makeSpeculativeCompactionOrchestratorLayer = (
  config?: SpeculativeCompactionConfig,
  store?: PendingCompactionStore
): Layer.Layer<SpeculativeCompactionOrchestratorService> =>
  Layer.effect(
    SpeculativeCompactionOrchestratorService,
    Effect.sync(() => new SpeculativeCompactionOrchestrator(config, store))
  )

export class SessionEventOutboxService extends Context.Service<
  SessionEventOutboxService,
  SessionEventOutbox
>()("@openagentsinc/agent/SessionEventOutboxService") {}

export const makeSessionEventOutboxLayer = (options: {
  readonly outboxRoot: string
  readonly runnerId: string
  readonly pid: number
  readonly version: string
}): Layer.Layer<SessionEventOutboxService> =>
  Layer.effect(
    SessionEventOutboxService,
    Effect.sync(() => new SessionEventOutbox(options))
  )

export class WorktreeScriptGateService extends Context.Service<
  WorktreeScriptGateService,
  WorktreeScriptGate
>()("@openagentsinc/agent/WorktreeScriptGateService") {}

export const makeWorktreeScriptGateLayer = (options?: {
  readonly storePath?: string | undefined
}): Layer.Layer<WorktreeScriptGateService> =>
  Layer.effect(
    WorktreeScriptGateService,
    Effect.sync(() => new WorktreeScriptGate(options))
  )
