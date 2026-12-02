import { NodeRuntime, NodeStdio } from "@effect/platform-node"
import { Effect, Layer } from "effect"
import { McpProtocol, McpServer } from "effect/ai"
import { Auth } from "../server/Auth.ts"
import { DesktopHostHub } from "../server/DesktopHostHub.ts"
import { GitHubConnectionStore } from "../server/GitHubConnectionStore.ts"
import { GitHubPrService } from "../server/GitHubPrService.ts"
import { GoalVerifier } from "../server/GoalVerifier.ts"
import { MemoryLedgerStore } from "../server/MemoryLedgerStore.ts"
import { ProjectCoordinator } from "../server/ProjectCoordinator.ts"
import { ProjectWorkspaceStore } from "../server/ProjectWorkspaceStore.ts"
import { WorkerBackend } from "../server/SandboxBridge.ts"
import { SessionEventStore } from "../server/SessionEventStore.ts"
import { SessionHub } from "../server/SessionHub.ts"
import { SyncTokenService } from "../server/SyncTokenService.ts"
import { TeamProjectStore } from "../server/TeamProjectStore.ts"
import { TraceArchiveStore } from "../server/TraceArchiveStore.ts"
import { WorkOSService } from "../server/WorkOSContract.ts"
import {
  makeControlPlaneRegistrations,
  OPENAGENTS_MCP_SERVER_META
} from "./ControlPlaneServer.ts"
import { McpGatewayServicesLive } from "./GatewayRoutes.ts"
import { ALL_MCP_SCOPES } from "./OAuthServer.ts"

/**
 * Pure Effect v4 stdio MCP server entry point (`pnpm mcp:stdio`) supporting
 * MCP `2026-07-28`, `2025-11-25`, and `2024-11-05` over newline-delimited JSON-RPC.
 */

const accountId = (process.env["OA_MCP_ACCOUNT"] ?? process.env["OA_DEV_ACCOUNT"] ?? "acct_local_dev").trim()
const publicOrigin = (process.env["OA_PUBLIC_ORIGIN"] ?? "https://openagents.com").trim().replace(/\/+$/, "")

const BaseStoresLayer = Layer.mergeAll(
  Auth.layerFromEnv,
  GoalVerifier.layerFromEnv,
  SessionEventStore.layerFromEnv,
  GitHubConnectionStore.layerFromEnv,
  MemoryLedgerStore.layerFromEnv,
  TraceArchiveStore.layerFromEnv,
  WorkOSService.layerDisabled,
  WorkerBackend.layerFromEnv,
  DesktopHostHub.layerFromEnv.pipe(Layer.provideMerge(SyncTokenService.layerFromEnv)),
  ProjectWorkspaceStore.layerFromEnv.pipe(Layer.provideMerge(TeamProjectStore.layerFromEnv)),
  McpGatewayServicesLive
)

const CoreStoresWithGitHub = GitHubPrService.layer.pipe(Layer.provideMerge(BaseStoresLayer))

const CoreControlPlane = SessionHub.layer.pipe(Layer.provideMerge(CoreStoresWithGitHub))

const ControlPlaneLayer = ProjectCoordinator.layer.pipe(Layer.provideMerge(CoreControlPlane))

const RegistrationsLayer = makeControlPlaneRegistrations({
  fallbackAccount: {
    accountId,
    kind: "dev",
    label: accountId,
    sessionId: `stdio_${accountId}`,
    scopes: ALL_MCP_SCOPES,
    origin: publicOrigin
  },
  fallbackOrigin: publicOrigin
}).pipe(Layer.provide(ControlPlaneLayer))

const StdioServerLayer = McpServer.layerStdio({
  ...OPENAGENTS_MCP_SERVER_META,
  protocols: [McpProtocol.v2026_07_28, McpProtocol.v2025_11_25, McpProtocol.v2024_11_05],
  registrations: RegistrationsLayer
}).pipe(Layer.provide(NodeStdio.layer))

const main = Layer.launch(StdioServerLayer).pipe(Effect.asVoid)

NodeRuntime.runMain(main)
