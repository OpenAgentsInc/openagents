import { Effect } from "effect"
import type { HandoffTargetRequest } from "@openagentsinc/shared/api.ts"
import { makeTurnId } from "@openagentsinc/shared/cloud-wire.ts"
import {
  buildPortableHandoff,
  buildPortableHandoffFromMessages,
  encodeHandoffCloudEvent,
  resolveConfiguredHandoffTokenCap,
  type ContextHandoffRecord,
  type HandoffGitStateContext
} from "@openagentsinc/shared/context-handoff.ts"
import type {
  GitHandoffApplyResult,
  GitHandoffRepoSnapshot,
  GitHandoffSnapshot
} from "@openagentsinc/shared/git-handoff.ts"
import { MANAGED_PROVIDER_ACCOUNT_ID } from "@openagentsinc/shared/provider-accounts.ts"
import type { WorkspaceCheckpoint } from "@openagentsinc/shared/turn-recovery.ts"
import type { SessionSnapshot } from "@openagentsinc/shared/wire.ts"
import { loadAllConversationEvents } from "../SessionEventStore.ts"
import {
  type HandoffTargetResult,
  resolveAccount,
  type SessionContext,
  type SessionHubDeps,
  SessionHubError
} from "./sessionHubTypes.ts"
import type { SessionStateManager } from "./sessionStateManager.ts"
import type { SessionTurnContextHelpers } from "./sessionTurnContext.ts"

export const createSessionTargetHandoff = (
  deps: SessionHubDeps,
  turnCtx: SessionTurnContextHelpers,
  stateMgr: SessionStateManager
) => {
  const {
    store,
    backend,
    desktopHostHubOpt,
    projectWorkspaceStore,
    uploadStoreOpt,
    callbacks
  } = deps

  return (
    sessionId: string,
    req: HandoffTargetRequest,
    ctx?: SessionContext | undefined
  ): Effect.Effect<HandoffTargetResult, SessionHubError> =>
    Effect.gen(function*() {
      const accountId = resolveAccount(ctx)
      const managed = yield* stateMgr.ensureManaged(accountId, sessionId, undefined, {
        createIfMissing: true
      })
      yield* stateMgr.assertSessionWriteAccess(accountId, sessionId, managed)
      if (ctx?.accountKind !== undefined) {
        managed.accountKind = ctx.accountKind
      }
      if (ctx?.callbackUrl) {
        managed.lastCallbackUrl = ctx.callbackUrl
      }

      const convMeta = yield* store
        .getConversation(accountId, sessionId)
        .pipe(Effect.orElseSucceed(() => null))
      const fromTarget: "cloud" | "desktop" =
        managed.activeExecutionTarget ??
        convMeta?.executionTarget ??
        managed.snapshot.executionTarget ??
        (managed.activeRoute === "connected_device" ? "desktop" : "cloud")
      const fromDesktopHostId =
        managed.activeDesktopHostId ??
        convMeta?.desktopHostId ??
        managed.snapshot.desktopHostId ??
        null
      const toTarget: "cloud" | "desktop" = req.target

      let toDesktopHostId: string | null = null
      let toDesktopHostLabel: string | null = null
      if (toTarget === "desktop") {
        if (desktopHostHubOpt._tag !== "Some") {
          return yield* Effect.fail(
            new SessionHubError("Desktop host bridge service is not available.", 503)
          )
        }
        const listed = yield* desktopHostHubOpt.value
          .listHosts(accountId)
          .pipe(Effect.mapError((e) => new SessionHubError(e.message, e.status)))
        const requestedHostId = req.desktopHostId?.trim() || ""
        const matchedHost =
          requestedHostId.length > 0
            ? listed.hosts.find((h) => h.id === requestedHostId)
            : listed.hosts.find((h) => h.online)
        if (!matchedHost) {
          return yield* Effect.fail(
            new SessionHubError(
              requestedHostId.length > 0
                ? `Desktop host "${requestedHostId}" was not found.`
                : "No online desktop host is connected for this account.",
              503
            )
          )
        }
        if (!matchedHost.online) {
          return yield* Effect.fail(
            new SessionHubError(
              `Desktop host "${matchedHost.label || matchedHost.hostname || matchedHost.id.slice(0, 12)}" is offline.`,
              503
            )
          )
        }
        toDesktopHostId = matchedHost.id
        toDesktopHostLabel =
          matchedHost.label || matchedHost.hostname || matchedHost.id.slice(0, 12)
      } else {
        yield* turnCtx.resolveProviderExecutionForTurn({
          accountId,
          providerAccountId: managed.activeProviderAccountId || MANAGED_PROVIDER_ACCOUNT_ID,
          harness: managed.activeHarness,
          target: "cloud",
          callbackUrl: ctx?.callbackUrl ?? managed.lastCallbackUrl
        })
      }

      if (
        req.stopActiveTurn !== false &&
        (managed.snapshot.status === "running" ||
          managed.snapshot.status === "waiting_approval") &&
        callbacks.stop !== null
      ) {
        yield* callbacks.stop(sessionId, { interrupt: true }, ctx).pipe(Effect.ignore)
      }

      const requestedBranch =
        req.branchName && req.branchName.trim().length > 0
          ? req.branchName.trim()
          : (managed.activeBranchName ?? convMeta?.branchName ?? undefined)

      let gitSnapshot: GitHandoffSnapshot | null = null
      const rawOverride = req.gitSnapshot
      if (
        rawOverride !== null &&
        typeof rawOverride === "object" &&
        !Array.isArray(rawOverride) &&
        (rawOverride as Record<string, unknown>)["version"] === 1 &&
        Array.isArray((rawOverride as Record<string, unknown>)["repos"])
      ) {
        gitSnapshot = rawOverride as GitHandoffSnapshot
      } else if (fromTarget === "desktop" && desktopHostHubOpt._tag === "Some") {
        gitSnapshot = yield* desktopHostHubOpt.value
          .captureGitHandoff(accountId, {
            hostId: fromDesktopHostId ?? undefined,
            sessionId,
            ...(req.repo ? { repo: req.repo } : {}),
            ...(managed.snapshot.cwd ? { cwd: managed.snapshot.cwd } : {}),
            ...(requestedBranch ? { branchName: requestedBranch } : {}),
            ...(req.pushBranch !== undefined ? { pushBranch: req.pushBranch } : {})
          })
          .pipe(Effect.mapError((e) => new SessionHubError(e.message, e.status)))
      } else if (backend.handoff !== undefined) {
        const captured = yield* backend.handoff
          .captureSnapshot(sessionId, {
            ...(requestedBranch ? { branchName: requestedBranch } : {}),
            ...(req.pushBranch !== undefined ? { pushBranch: req.pushBranch } : {}),
            ...(managed.snapshot.cwd ? { cwd: managed.snapshot.cwd } : {})
          })
          .pipe(Effect.result)
        if (captured._tag === "Success") {
          gitSnapshot = captured.success
        } else if (captured.failure.status !== 404 && captured.failure.status !== 503) {
          return yield* Effect.fail(
            new SessionHubError(captured.failure.message, captured.failure.status)
          )
        }
      }

      if (gitSnapshot === null) {
        const latestTurn = yield* store
          .getLatestTurn(accountId, sessionId)
          .pipe(Effect.orElseSucceed(() => null))
        const savedWs = latestTurn?.snapshot.workspace
        const fallbackRepos: Array<GitHandoffRepoSnapshot> = savedWs
          ? savedWs.repos.map((r) => ({
              repoDir: r.dir,
              branch: r.branch || requestedBranch || "main",
              headSha: r.headSha,
              pushed: false,
              patch: r.patch,
              untrackedFiles: r.untrackedFiles.map((u) => ({
                path: u.path,
                content: u.content
              })),
              dirtyFiles: r.untrackedFiles.map((u) => u.path),
              ...(r.truncated ? { truncated: true } : {})
            }))
          : []
        gitSnapshot = {
          version: 1,
          capturedAtMs: Date.now(),
          sessionId,
          source: fromTarget,
          branchName: requestedBranch || "main",
          headSha: fallbackRepos[0]?.headSha ?? "",
          repos: fallbackRepos
        }
      }

      const combinedPatch = gitSnapshot.repos
        .map((r) => r.patch)
        .filter((p) => p.length > 0)
        .join("\n")
      const patchBytes = Buffer.byteLength(combinedPatch, "utf8")
      const totalUntracked = gitSnapshot.repos.reduce(
        (sum, r) => sum + r.untrackedFiles.length,
        0
      )
      let patchStorageId: string | null = null
      if (patchBytes > 0 && uploadStoreOpt._tag === "Some") {
        const savedPatch = yield* uploadStoreOpt.value
          .saveUpload({
            accountId,
            sessionId,
            fileName: `handoff-${sessionId.slice(0, 24)}-${Date.now()}.patch`,
            mimeType: "text/x-diff",
            bytes: Buffer.from(combinedPatch, "utf8"),
            source: "upload"
          })
          .pipe(Effect.orElseSucceed(() => null))
        if (savedPatch !== null) {
          patchStorageId = savedPatch.storageId ?? savedPatch.uploadId
        }
      }

      let gitApply: GitHandoffApplyResult | null = null
      let pendingCheckpointForColdCloud: WorkspaceCheckpoint | null = null
      if (toTarget === "desktop" && desktopHostHubOpt._tag === "Some") {
        gitApply = yield* desktopHostHubOpt.value
          .applyGitHandoff(accountId, {
            hostId: toDesktopHostId ?? undefined,
            sessionId,
            ...(req.repo ? { repo: req.repo } : {}),
            ...(managed.snapshot.cwd ? { cwd: managed.snapshot.cwd } : {}),
            ...(requestedBranch ? { branchName: requestedBranch } : {}),
            ...(req.baseRef ? { baseRef: req.baseRef } : {}),
            snapshot: gitSnapshot
          })
          .pipe(Effect.mapError((e) => new SessionHubError(e.message, e.status)))
        if (!gitApply.ok && gitApply.failedRepos.length > 0) {
          return yield* Effect.fail(
            new SessionHubError(
              `Failed to apply workspace handoff on desktop: ${gitApply.failedRepos.map((f) => `${f.repoDir}: ${f.error}`).join("; ")}`,
              409
            )
          )
        }
      } else if (toTarget === "cloud") {
        if (backend.handoff !== undefined && gitSnapshot.repos.length > 0) {
          const applied = yield* backend.handoff
            .applySnapshot(sessionId, gitSnapshot, {
              ...(requestedBranch ? { branchName: requestedBranch } : {}),
              ...(managed.snapshot.cwd ? { cwd: managed.snapshot.cwd } : {})
            })
            .pipe(Effect.result)
          if (applied._tag === "Success") {
            gitApply = applied.success
            if (!gitApply.ok && gitApply.failedRepos.length > 0) {
              return yield* Effect.fail(
                new SessionHubError(
                  `Failed to apply workspace handoff in cloud sandbox: ${gitApply.failedRepos.map((f) => `${f.repoDir}: ${f.error}`).join("; ")}`,
                  409
                )
              )
            }
          } else if (applied.failure.status === 404 || applied.failure.status === 503) {
            pendingCheckpointForColdCloud = {
              version: 1,
              capturedAtMs: gitSnapshot.capturedAtMs,
              reason: "shutdown",
              repos: gitSnapshot.repos.map((r) => ({
                dir: r.repoDir,
                branch: r.branch || requestedBranch || gitSnapshot.branchName || "main",
                headSha: r.headSha,
                patch: r.patch,
                untrackedFiles: r.untrackedFiles.map((u) => ({
                  path: u.path,
                  content: u.content
                })),
                ...(r.truncated ? { truncated: true } : {})
              }))
            }
          } else {
            return yield* Effect.fail(
              new SessionHubError(applied.failure.message, applied.failure.status)
            )
          }
        } else if (gitSnapshot.repos.length > 0) {
          pendingCheckpointForColdCloud = {
            version: 1,
            capturedAtMs: gitSnapshot.capturedAtMs,
            reason: "shutdown",
            repos: gitSnapshot.repos.map((r) => ({
              dir: r.repoDir,
              branch: r.branch || requestedBranch || gitSnapshot.branchName || "main",
              headSha: r.headSha,
              patch: r.patch,
              untrackedFiles: r.untrackedFiles.map((u) => ({
                path: u.path,
                content: u.content
              })),
              ...(r.truncated ? { truncated: true } : {})
            }))
          }
        }
      }

      const effectiveBranchName =
        gitApply?.branchName || requestedBranch || gitSnapshot.branchName || "main"
      const effectiveHeadSha = gitApply?.headSha || gitSnapshot.headSha || ""
      const dirtyFiles = Array.from(
        new Set(gitSnapshot.repos.flatMap((r) => r.dirtyFiles))
      )
      const dirtyPatchApplied =
        gitApply !== null
          ? gitApply.appliedRepos.some((r) => r.patchApplied || r.untrackedWritten > 0)
          : patchBytes > 0 || totalUntracked > 0

      const gitState: HandoffGitStateContext = {
        branchName: effectiveBranchName,
        ...(effectiveHeadSha ? { headSha: effectiveHeadSha } : {}),
        ...(dirtyFiles.length > 0 ? { dirtyFiles } : {}),
        fromTarget,
        toTarget,
        ...(toDesktopHostLabel ? { desktopHostLabel: toDesktopHostLabel } : {}),
        patchApplied: dirtyPatchApplied
      }

      const persistedEvents = yield* loadAllConversationEvents(
        store,
        managed.accountId,
        sessionId
      ).pipe(Effect.orElseSucceed(() => []))
      const tokenBudget =
        req.tokenBudget ?? resolveConfiguredHandoffTokenCap(process.env["OA_HANDOFF_TOKEN_CAP"])
      const handoffOpts = {
        sessionId,
        tokenBudget,
        ...(typeof req.modelContextWindow === "number" &&
        Number.isFinite(req.modelContextWindow) &&
        req.modelContextWindow > 0
          ? { modelContextWindow: Math.floor(req.modelContextWindow) }
          : {}),
        ...(managed.snapshot.model ? { toModel: managed.snapshot.model } : {}),
        toHarness: managed.activeHarness,
        gitState
      }
      const handoff =
        persistedEvents.length > 0
          ? buildPortableHandoff(persistedEvents, handoffOpts)
          : buildPortableHandoffFromMessages(managed.snapshot.messages, handoffOpts)

      const nowMs = Date.now()
      const record: ContextHandoffRecord = {
        kind: "target_handoff",
        fromTarget,
        toTarget,
        fromDesktopHostId,
        toDesktopHostId,
        desktopHostLabel: toDesktopHostLabel,
        branchName: effectiveBranchName,
        ...(effectiveHeadSha ? { headSha: effectiveHeadSha } : {}),
        dirtyPatchApplied,
        patchBytes,
        ...(patchStorageId ? { patchStorageId } : {}),
        untrackedFilesCount: totalUntracked,
        estimatedTokens: handoff.estimatedTokens,
        tokenBudget: handoff.tokenBudget,
        omittedTurnsCount: handoff.omittedTurnsCount,
        includedTurnIds: handoff.includedTurnIds,
        wasCompacted: handoff.wasCompacted,
        retrievalHint: handoff.retrievalHint,
        createdAtMs: nowMs
      }

      const appendedHandoff = yield* store
        .appendEvent(managed.accountId, {
          conversation: sessionId,
          turn: managed.currentTurnId || makeTurnId(),
          event: encodeHandoffCloudEvent(record),
          compute: toTarget === "desktop" ? "local" : "sandbox",
          model: managed.snapshot.model,
          costMsat: 0,
          sourceDevice: "control_plane",
          workspace: managed.snapshot.cwd
        })
        .pipe(Effect.orElseSucceed(() => null))
      if (appendedHandoff && appendedHandoff.eventId > managed.lastDbEventId) {
        managed.lastDbEventId = appendedHandoff.eventId
        managed.lastEventAtMs = appendedHandoff.createdAtMs
      }

      yield* store
        .updateConversationMeta(managed.accountId, sessionId, {
          executionTarget: toTarget,
          desktopHostId: toTarget === "desktop" ? toDesktopHostId : null,
          branchName: effectiveBranchName
        })
        .pipe(Effect.ignore)

      if (managed.snapshot.projectId && projectWorkspaceStore._tag === "Some") {
        yield* projectWorkspaceStore.value
          .updateThreadState(managed.accountId, managed.snapshot.projectId, sessionId, {
            executionTarget: toTarget,
            desktopHostId: toTarget === "desktop" ? toDesktopHostId : null,
            branchName: effectiveBranchName
          })
          .pipe(Effect.ignore)
      }

      managed.activeExecutionTarget = toTarget
      managed.activeDesktopHostId = toTarget === "desktop" ? toDesktopHostId : null
      managed.activeBranchName = effectiveBranchName
      managed.activeRoute = toTarget === "desktop" ? "connected_device" : "cloud_sandbox"
      managed.activeTargetHostId = toTarget === "desktop" ? toDesktopHostId : null
      managed.activeTargetHostLabel = toTarget === "desktop" ? toDesktopHostLabel : null
      if (toTarget === "cloud" && gitSnapshot.repos.length > 0) {
        managed.sandboxBooted = true
      }
      managed.pendingHandoffRecall = handoff.recallPairs
      managed.pendingHandoffGitContext = gitState
      managed.pendingHandoffModelContextWindow =
        typeof req.modelContextWindow === "number" &&
        Number.isFinite(req.modelContextWindow) &&
        req.modelContextWindow > 0
          ? Math.floor(req.modelContextWindow)
          : null
      managed.pendingHandoffTokenBudget = tokenBudget
      managed.pendingHandoffCheckpoint = pendingCheckpointForColdCloud
      managed.pendingHandoffCheckpointStorageId =
        pendingCheckpointForColdCloud !== null ? patchStorageId : null
      managed.forceNextRecall = true

      const cur = managed.snapshot
      const nextSnap: SessionSnapshot = {
        ...cur,
        seq: cur.seq + 1,
        executionTarget: toTarget,
        desktopHostId: toTarget === "desktop" ? toDesktopHostId : null,
        branchName: effectiveBranchName,
        lastHandoff: {
          kind: "target_handoff",
          fromTarget,
          toTarget,
          branchName: effectiveBranchName,
          ...(effectiveHeadSha ? { headSha: effectiveHeadSha } : {}),
          dirtyPatchApplied,
          estimatedTokens: handoff.estimatedTokens,
          tokenBudget: handoff.tokenBudget,
          omittedTurnsCount: handoff.omittedTurnsCount,
          wasCompacted: handoff.wasCompacted,
          createdAtMs: nowMs
        }
      }
      stateMgr.publish(managed, nextSnap)

      return {
        ok: true as const,
        sessionId,
        fromTarget,
        target: toTarget,
        desktopHostId: toTarget === "desktop" ? toDesktopHostId : null,
        desktopHostLabel: toTarget === "desktop" ? toDesktopHostLabel : null,
        branchName: effectiveBranchName,
        headSha: effectiveHeadSha,
        gitSnapshot,
        gitApply,
        patchStorageId,
        handoff,
        record,
        snapshot: nextSnap
      }
    })
}
