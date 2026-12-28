// Firm reason: 6 (Approved apps/web strict TypeScript source entrypoint for standalone desktop-host-bridge daemon, #14322).
import path from "node:path"
import { Effect } from "effect"
import { desktopBridgeRuntime } from "./desktop-host-bridge/bridge-runtime.ts"
import { parseArgs } from "./desktop-host-bridge/constants-and-env.ts"
import { startDesktopHostBridgeEffect } from "./desktop-host-bridge/relay-http.ts"
export { DESKTOP_ACP_RUNTIME_CAPABILITY, DESKTOP_ACP_RUNTIME_COMMAND_PREFIX, DESKTOP_CHATS_CAPABILITY, DESKTOP_CHATS_COMMAND_PREFIX, DESKTOP_CHATS_DISABLED_ERROR, DESKTOP_CHATS_REFUSAL_CODE, DESKTOP_CONSULT_READ_CAPABILITY, DESKTOP_CONSULT_READ_COMMAND_PREFIX, DESKTOP_HANDOFF_CAPABILITY, DESKTOP_HANDOFF_COMMAND_PREFIX, DESKTOP_PREVIEW_CAPABILITY, DESKTOP_PREVIEW_COMMAND_PREFIX, DESKTOP_PROVIDER_TURN_CAPABILITY, DESKTOP_PROVIDER_TURN_CAPABILITY as DESKTOP_PROVIDER_CAPABILITY, DESKTOP_PROVIDER_TURN_COMMAND_PREFIX, DESKTOP_SENSITIVE_ENV_KEYS, DESKTOP_SENSITIVE_ENV_PATTERN, DESKTOP_WORKSPACE_CAPABILITY, DESKTOP_WORKSPACE_CHECKPOINT_CAPABILITY, DESKTOP_WORKSPACE_COMMAND_PREFIX, DESKTOP_WORKSPACE_GIT_CAPABILITY, DESKTOP_WORKSPACE_WRITE_CAPABILITY, DESKTOP_WORKTREE_CAPABILITY, DESKTOP_WORKTREE_COMMAND_PREFIX, LOCAL_LLM_CAPABILITY_PREFIX, MAX_CONVEX_CAPTURE_BYTES, MAX_OUTPUT_BYTES, MAX_SYNC_CAPTURE_BYTES, buildSanitizedDesktopChildEnv, createHostTelemetryCollector, discoverLocalRepos, isRealPathAllowed, parseArgs, probeLocalOpenWeightModels, redactDesktopSecrets } from "./desktop-host-bridge/constants-and-env.ts"
export { acquireSyncToken, apiJson, discoverDesktopListeningPorts, executeDesktopPreviewCommand, handleDesktopPreviewRequest, validateDesktopPreviewTarget } from "./desktop-host-bridge/preview.ts"
export { createDesktopLoopbackProviderServer } from "./desktop-host-bridge/provider-loopback.ts"
export { detectDesktopAcpPlatformTarget, executeDesktopAcpRuntimeCommand, installDesktopAcpDistribution, probeLocalAcpRuntimes, verifyDesktopArchiveSha256 } from "./desktop-host-bridge/acp-runtimes.ts"
export { executeDesktopChatsCommand, handleDesktopChatsRequest, probeLocalProviderClis, scrubChatSecrets } from "./desktop-host-bridge/cli-and-chats.ts"
export { executeDesktopHandoffCommand, handleDesktopHandoffRequest } from "./desktop-host-bridge/handoff.ts"
export { executeDesktopProviderTurnCommand } from "./desktop-host-bridge/provider-turn.ts"
export { executeDesktopWorkspaceCommand, handleDesktopWorkspaceRequest } from "./desktop-host-bridge/workspace-handler.ts"
export { executeDesktopWorktreeCommand, handleDesktopWorktreeRequest, resolveManagedWorktreeRoot } from "./desktop-host-bridge/worktree.ts"
export { isSymlinkOrDangling, materializeWorktreeProjectContext } from "./desktop-host-bridge/provider-security-context.ts"
export { createDefaultEffuseRelayClient, prepareCompleteExecPayload, runBoundedCommand, runConvexRelay, runEffuseRelay, uploadDesktopBlob, uploadDesktopBlobToConvex } from "./desktop-host-bridge/relay-effuse.ts"
export { runHttpLongPollRelay, startDesktopHostBridge } from "./desktop-host-bridge/relay-http.ts"

const isDirectRun =
  Boolean(process.argv[1]) &&
  path.resolve(process.argv[1] as string) === path.resolve(new URL(import.meta.url).pathname)

if (isDirectRun) {
  const opts = parseArgs(process.argv.slice(2))
  void desktopBridgeRuntime
    .runPromise(
      startDesktopHostBridgeEffect(opts).pipe(
        Effect.catchCause((cause) =>
          Effect.logError(`[desktop-bridge] fatal: ${String(cause)}`).pipe(
            Effect.andThen(Effect.sync(() => process.exit(1)))
          )
        )
      )
    )
}
