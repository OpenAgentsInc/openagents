/**
 * Opt-in Mode-2 `SessionHost` -> Cloud Mirror (`OA3E v3` E2EE + `(originHostId, originSessionId)`, `#15046`).
 *
 * Hard invariants:
 * - Zero `Effect.run*` or `ManagedRuntime.make` calls (pure `Effect` service/fiber).
 * - Zero cloud hostname literals so `--local` bundle purity stays 100% clean.
 * - Strict Mode-1 Isolation: when `enabled === false` (default), zero `EventFeed`
 *   subscriptions, zero git probes, and zero network requests are ever performed.
 */
import { execFileSync } from "node:child_process"
import os from "node:os"
import { redactAtifContent } from "@openagentsinc/shared/atif-traces.ts"
import {
  makeCanonicalOriginKey,
  sealOa3eV3Json,
  type CloudMirrorHandoffCheckpoint,
  type CloudMirrorSummaryPayload,
  type CloudMirrorTranscriptItem,
  type CloudMirrorTranscriptPayload,
  type UpsertCloudMirroredSessionRequest
} from "@openagentsinc/shared/cloud-mirror.ts"
import * as Effect from "effect/Effect"
import * as Fiber from "effect/Fiber"
import * as Scope from "effect/Scope"
import * as Stream from "effect/Stream"
import type { SessionLogEntry } from "../protocol/events.ts"
import type { SessionSummaryInfo } from "../protocol/session.ts"
import type { EventFeedShape } from "./eventFeed.ts"
import type { SessionHostShape } from "./sessionTypes.ts"

const MAX_UNCOMMITTED_PATCH_CHARS = 128_000
const GIT_TIMEOUT_MS = 2_500

export interface SessionHostCloudMirrorLiveConfig {
  readonly enabled: boolean
  readonly originHostId: string
  readonly hostName?: string | undefined
  readonly syncOriginUrl: string
  readonly mirrorKey32: Uint8Array
  readonly keyEpoch?: number | undefined
}

export interface SessionHostCloudMirrorOptions {
  readonly enabled: boolean
  readonly originHostId: string
  readonly hostName?: string | undefined
  readonly platform?: string | undefined
  readonly harness?: string | undefined
  readonly syncOriginUrl: string
  readonly getBearerToken: () => Effect.Effect<string | undefined>
  readonly mirrorKey32: Uint8Array
  readonly keyEpoch?: number | undefined
  readonly resolveLiveConfig?: (() => SessionHostCloudMirrorLiveConfig | undefined) | undefined
  readonly sessionHost: SessionHostShape
  readonly eventFeed: EventFeedShape
  readonly fetchImpl?: typeof fetch | undefined
  readonly includeGitHandoffCheckpoint?: boolean | undefined
  readonly homeDir?: string | undefined
}

export interface SessionHostCloudMirrorHandle {
  readonly enabled: boolean
  readonly isLiveEnabled?: (() => boolean) | undefined
  readonly syncSessionNow: (sessionID: string) => Effect.Effect<boolean>
  readonly syncAllNow: () => Effect.Effect<number>
  readonly stop: Effect.Effect<void>
}

function anonymizeHomeDir(rawPath: string, homeDir: string): string {
  const cleanHome = homeDir.trim().replace(/\/+$/, "")
  if (!cleanHome) return rawPath
  if (rawPath === cleanHome) return "~"
  if (rawPath.startsWith(`${cleanHome}/`)) {
    return `~/${rawPath.slice(cleanHome.length + 1)}`
  }
  return rawPath
}

function runGitSafe(cwd: string, args: ReadonlyArray<string>): string | undefined {
  try {
    const out = execFileSync("git", [...args], {
      cwd,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
      timeout: GIT_TIMEOUT_MS,
      maxBuffer: 512 * 1024
    }).trim()
    return out.length > 0 ? out : undefined
  } catch {
    return undefined
  }
}

export function captureWorkspaceHandoffCheckpointSync(
  cwd: string,
  homeDir: string = os.homedir()
): CloudMirrorHandoffCheckpoint {
  const displayCwd = anonymizeHomeDir(cwd, homeDir)
  const insideRepo = runGitSafe(cwd, ["rev-parse", "--is-inside-work-tree"])
  if (insideRepo !== "true") {
    return { cwd: displayCwd }
  }
  const gitBranch = runGitSafe(cwd, ["rev-parse", "--abbrev-ref", "HEAD"])
  const headCommitSha = runGitSafe(cwd, ["rev-parse", "HEAD"])
  const rawRemote = runGitSafe(cwd, ["config", "--get", "remote.origin.url"])
  const cleanRemote = rawRemote ? redactAtifContent(rawRemote) : undefined
  const rawPatch = runGitSafe(cwd, ["diff", "--binary", "HEAD"])
  const cleanPatch = rawPatch
    ? redactAtifContent(rawPatch.slice(0, MAX_UNCOMMITTED_PATCH_CHARS))
    : undefined

  return {
    cwd: displayCwd,
    ...(cleanRemote ? { gitRepoUrl: cleanRemote } : {}),
    ...(gitBranch ? { gitBranch } : {}),
    ...(headCommitSha ? { headCommitSha } : {}),
    ...(cleanPatch ? { uncommittedPatch: cleanPatch } : {})
  }
}

export function foldSessionLogEntriesToMirrorItems(
  entries: ReadonlyArray<SessionLogEntry>
): ReadonlyArray<CloudMirrorTranscriptItem> {
  const items: Array<CloudMirrorTranscriptItem> = []
  let activeAssistantIndex = -1

  for (const entry of entries) {
    if (entry.type === "turn_start") {
      activeAssistantIndex = -1
      const promptText = redactAtifContent((entry.prompt ?? "").trim())
      if (promptText.length > 0) {
        items.push({
          id: `u_${entry.seq}`,
          kind: "user",
          text: promptText,
          createdAt: entry.timestamp
        })
      }
      continue
    }

    if (entry.type === "turn_event" && entry.event && typeof entry.event === "object") {
      const ev = entry.event as Record<string, unknown>
      const evTag = typeof ev["_tag"] === "string" ? ev["_tag"] : ""
      const evType = typeof ev["type"] === "string" ? ev["type"] : ""
      if (
        evTag === "Delta" ||
        evType === "text_delta" ||
        evType === "assistant_delta" ||
        evType === "text"
      ) {
        const delta =
          typeof ev["delta"] === "string"
            ? ev["delta"]
            : typeof ev["text"] === "string"
              ? ev["text"]
              : ""
        if (delta.length > 0) {
          if (activeAssistantIndex >= 0 && items[activeAssistantIndex]?.kind === "assistant") {
            const prev = items[activeAssistantIndex]!
            items[activeAssistantIndex] = {
              ...prev,
              text: redactAtifContent(prev.text + delta)
            }
          } else {
            activeAssistantIndex = items.length
            items.push({
              id: `a_${entry.seq}`,
              kind: "assistant",
              text: redactAtifContent(delta),
              createdAt: entry.timestamp
            })
          }
        }
      } else if (evTag === "Done") {
        const fullText = typeof ev["text"] === "string" ? ev["text"] : ""
        if (fullText.length > 0) {
          if (activeAssistantIndex >= 0 && items[activeAssistantIndex]?.kind === "assistant") {
            items[activeAssistantIndex] = {
              ...items[activeAssistantIndex]!,
              text: redactAtifContent(fullText)
            }
          } else {
            activeAssistantIndex = items.length
            items.push({
              id: `a_${entry.seq}`,
              kind: "assistant",
              text: redactAtifContent(fullText),
              createdAt: entry.timestamp
            })
          }
        }
      } else if (evTag === "ToolCallStart" || evType === "tool_call" || evType === "tool_start") {
        activeAssistantIndex = -1
        const toolName =
          typeof ev["toolName"] === "string"
            ? ev["toolName"]
            : typeof ev["name"] === "string"
              ? ev["name"]
              : "tool"
        const summaryLabel =
          typeof ev["summary"] === "string" && ev["summary"].trim().length > 0
            ? ev["summary"]
            : toolName
        const rawArgs =
          typeof ev["rawArgs"] === "string"
            ? ev["rawArgs"]
            : typeof ev["args"] === "string"
              ? ev["args"]
              : ev["args"] !== undefined
                ? JSON.stringify(ev["args"])
                : ""
        items.push({
          id: `t_${entry.seq}`,
          kind: "tool",
          text: redactAtifContent(summaryLabel),
          toolName,
          toolArgs: redactAtifContent(rawArgs.slice(0, 8_000)),
          toolStatus: "running",
          createdAt: entry.timestamp
        })
      } else if (evTag === "ToolCallResult" || evType === "tool_result" || evType === "tool_end") {
        const output =
          typeof ev["content"] === "string"
            ? ev["content"]
            : typeof ev["preview"] === "string"
              ? ev["preview"]
              : typeof ev["output"] === "string"
                ? ev["output"]
                : typeof ev["result"] === "string"
                  ? ev["result"]
                  : ""
        const isError = ev["ok"] === false || ev["isError"] === true || ev["failed"] === true
        let matched = false
        for (let i = items.length - 1; i >= 0; i -= 1) {
          if (items[i]!.kind === "tool" && items[i]!.toolStatus === "running") {
            items[i] = {
              ...items[i]!,
              toolOutput: redactAtifContent(output.slice(0, 16_000)),
              toolStatus: isError ? "error" : "ok"
            }
            matched = true
            break
          }
        }
        if (!matched && output.length > 0) {
          items.push({
            id: `tr_${entry.seq}`,
            kind: "tool",
            text: "tool",
            toolOutput: redactAtifContent(output.slice(0, 16_000)),
            toolStatus: isError ? "error" : "ok",
            createdAt: entry.timestamp
          })
        }
      }
      continue
    }

    if (entry.type === "turn_complete") {
      const ev =
        entry.event && typeof entry.event === "object"
          ? (entry.event as Record<string, unknown>)
          : undefined
      const fullText = typeof ev?.["text"] === "string" ? ev["text"] : ""
      if (fullText.length > 0) {
        if (activeAssistantIndex >= 0 && items[activeAssistantIndex]?.kind === "assistant") {
          items[activeAssistantIndex] = {
            ...items[activeAssistantIndex]!,
            text: redactAtifContent(fullText)
          }
        } else {
          items.push({
            id: `a_${entry.seq}`,
            kind: "assistant",
            text: redactAtifContent(fullText),
            createdAt: entry.timestamp
          })
        }
      }
      activeAssistantIndex = -1
      continue
    }

    if (entry.type === "turn_error" && entry.error) {
      activeAssistantIndex = -1
      items.push({
        id: `e_${entry.seq}`,
        kind: "error",
        text: redactAtifContent(entry.error),
        createdAt: entry.timestamp
      })
    }
  }

  return items
}

export const startSessionHostCloudMirrorEffect = (
  options: SessionHostCloudMirrorOptions
): Effect.Effect<SessionHostCloudMirrorHandle, never, Scope.Scope> =>
  Effect.gen(function* () {
    // Hard Mode-1 Zero-Cloud Isolation when static disabled (no dynamic config resolver).
    if (!options.enabled && !options.resolveLiveConfig) {
      return {
        enabled: false,
        isLiveEnabled: () => false,
        syncSessionNow: () => Effect.succeed(false),
        syncAllNow: () => Effect.succeed(0),
        stop: Effect.void
      }
    }

    const fetchFn = options.fetchImpl ?? globalThis.fetch
    const homeDir = options.homeDir ?? os.homedir()
    const defaultHostName = (options.hostName ?? os.hostname()).trim().slice(0, 80) || "Psionic Host"
    const platform = options.platform ?? process.platform
    const harness = options.harness ?? "psionic-code"
    const seqBySession = new Map<string, number>()

    const getActiveConfig = (): {
      readonly originHostId: string
      readonly hostName: string
      readonly baseUrl: string
      readonly mirrorKey32: Uint8Array
      readonly keyEpoch: number
    } | null => {
      const live = options.resolveLiveConfig
        ? options.resolveLiveConfig()
        : options.enabled
          ? {
              enabled: true,
              originHostId: options.originHostId,
              hostName: options.hostName,
              syncOriginUrl: options.syncOriginUrl,
              mirrorKey32: options.mirrorKey32,
              keyEpoch: options.keyEpoch
            }
          : undefined
      if (!live || !live.enabled) return null
      const baseUrl = live.syncOriginUrl.trim().replace(/\/+$/, "")
      const originHostId = live.originHostId.trim()
      if (!baseUrl || !originHostId || live.mirrorKey32.byteLength !== 32) {
        return null
      }
      return {
        originHostId,
        hostName: (live.hostName ?? defaultHostName).trim().slice(0, 80) || "Psionic Host",
        baseUrl,
        mirrorKey32: live.mirrorKey32,
        keyEpoch: Math.max(1, Math.floor(live.keyEpoch ?? 1))
      }
    }

    const nextEnvelopeSeq = (sessionID: string): number => {
      const cur = (seqBySession.get(sessionID) ?? 0) + 1
      seqBySession.set(sessionID, cur)
      return cur
    }

    const uploadSummaryAndLogs = (
      summary: SessionSummaryInfo,
      entries: ReadonlyArray<SessionLogEntry>
    ): Effect.Effect<boolean> =>
      Effect.gen(function* () {
        const active = getActiveConfig()
        if (!active) return false
        const token = yield* options.getBearerToken()
        if (!token || token.trim().length === 0) {
          return false
        }
        if (!getActiveConfig()) return false
        const canonicalSessionId = makeCanonicalOriginKey(active.originHostId, summary.id)
        const handoffCheckpoint =
          options.includeGitHandoffCheckpoint !== false
            ? captureWorkspaceHandoffCheckpointSync(summary.cwd, homeDir)
            : { cwd: anonymizeHomeDir(summary.cwd, homeDir) }
        const items = foldSessionLogEntriesToMirrorItems(entries)
        const rawSummaryTitle = (summary as { readonly title?: string }).title?.trim() ?? ""
        const titleSource =
          (rawSummaryTitle.length > 0 && rawSummaryTitle !== "Psionic Session"
            ? rawSummaryTitle
            : undefined) ||
          items.find((i) => i.kind === "user")?.text.slice(0, 96) ||
          rawSummaryTitle ||
          `Session ${summary.id.slice(0, 12)}`
        const summaryPayload: CloudMirrorSummaryPayload = {
          title: redactAtifContent(titleSource),
          cwd: handoffCheckpoint.cwd,
          ...(handoffCheckpoint.gitBranch ? { gitBranch: handoffCheckpoint.gitBranch } : {}),
          ...(handoffCheckpoint.gitRepoUrl ? { gitRepoUrl: handoffCheckpoint.gitRepoUrl } : {}),
          model: summary.model,
          harness,
          status: summary.status,
          turns: summary.turns,
          latestSeq: summary.latestSeq,
          updatedAt: summary.updatedAt
        }
        const transcriptPayload: CloudMirrorTranscriptPayload = {
          originHostId: active.originHostId,
          originSessionId: summary.id,
          hostName: active.hostName,
          summary: summaryPayload,
          items: [...items]
        }

        const sealedSummary = yield* Effect.tryPromise({
          try: () =>
            sealOa3eV3Json({
              sessionId: canonicalSessionId,
              sessionKey32: active.mirrorKey32,
              value: summaryPayload,
              keyEpoch: active.keyEpoch,
              seq: nextEnvelopeSeq(summary.id)
            }),
          catch: () => null
        })
        if (!sealedSummary) return false

        const sealedTranscript = yield* Effect.tryPromise({
          try: () =>
            sealOa3eV3Json({
              sessionId: canonicalSessionId,
              sessionKey32: active.mirrorKey32,
              value: transcriptPayload,
              keyEpoch: active.keyEpoch,
              seq: nextEnvelopeSeq(summary.id)
            }),
          catch: () => null
        })
        if (!sealedTranscript) return false

        const updatedAtMs = Date.parse(summary.updatedAt)
        const wireBody: UpsertCloudMirroredSessionRequest = {
          originHostId: active.originHostId,
          originSessionId: summary.id,
          hostName: active.hostName,
          platform,
          harness,
          keyEpoch: active.keyEpoch,
          latestSeq: summary.latestSeq,
          updatedAtMs: Number.isFinite(updatedAtMs) ? updatedAtMs : Date.now(),
          oa3eSummaryWire: sealedSummary.wireBase64Url,
          oa3eTranscriptWire: sealedTranscript.wireBase64Url,
          handoffCheckpoint
        }

        return yield* Effect.tryPromise({
          try: async () => {
            if (!getActiveConfig()) return false
            const postOnce = () =>
              fetchFn(`${active.baseUrl}/api/v1/cloud-mirror/sessions`, {
                method: "POST",
                headers: {
                  "content-type": "application/json",
                  authorization: `Bearer ${token}`
                },
                body: JSON.stringify(wireBody)
              })
            let res = await postOnce()
            if (res.status >= 500 && getActiveConfig()) {
              await new Promise((r) => setTimeout(r, 150))
              if (!getActiveConfig()) return false
              res = await postOnce()
            }
            return res.ok
          },
          catch: () => false
        })
      }).pipe(Effect.orElseSucceed(() => false))

    const syncSessionNow = (sessionID: string): Effect.Effect<boolean> =>
      Effect.scoped(
        Effect.gen(function* () {
          if (!getActiveConfig()) return false
          const summary = yield* options.sessionHost.getSession(sessionID)
          const logStream = yield* options.sessionHost.followSessionLog(sessionID, {
            after: 0,
            follow: false
          })
          const collected = yield* Stream.runCollect(logStream)
          return yield* uploadSummaryAndLogs(summary, collected)
        }).pipe(Effect.orElseSucceed(() => false))
      )

    const deleteMirroredSessionNow = (sessionID: string): Effect.Effect<void> =>
      Effect.gen(function* () {
        const active = getActiveConfig()
        if (!active) return
        const token = yield* options.getBearerToken()
        if (!token || token.trim().length === 0) return
        if (!getActiveConfig()) return
        yield* Effect.tryPromise({
          try: () =>
            fetchFn(
              `${active.baseUrl}/api/v1/cloud-mirror/sessions/${encodeURIComponent(active.originHostId)}/${encodeURIComponent(sessionID)}`,
              {
                method: "DELETE",
                headers: {
                  authorization: `Bearer ${token}`
                }
              }
            ),
          catch: () => undefined
        }).pipe(Effect.ignore)
      })

    const syncAllNow = (): Effect.Effect<number> =>
      Effect.gen(function* () {
        if (!getActiveConfig()) return 0
        const sessions = yield* options.sessionHost.listSessions()
        let count = 0
        for (const s of sessions) {
          if (!getActiveConfig()) break
          const ok = yield* syncSessionNow(s.id)
          if (ok) count += 1
        }
        return count
      })

    const sub = yield* options.eventFeed.subscribe([
      "session.created",
      "session.updated",
      "session.log",
      "session.removed"
    ])

    const workerFiber = yield* Effect.forkScoped(
      Effect.gen(function* () {
        if (getActiveConfig()) {
          yield* syncAllNow()
        }
        yield* Stream.runForEach(sub.events, (ev) => {
          if (!getActiveConfig()) return Effect.void
          const sessionID =
            ev.sessionID ??
            (typeof ev.data["sessionID"] === "string" ? ev.data["sessionID"] : undefined)
          if (!sessionID) return Effect.void
          if (ev.type === "session.removed") {
            return deleteMirroredSessionNow(sessionID)
          }
          if (ev.type === "session.log") {
            const logType = typeof ev.data["logType"] === "string" ? ev.data["logType"] : ""
            if (
              logType !== "" &&
              logType !== "turn_start" &&
              logType !== "turn_complete" &&
              logType !== "turn_error" &&
              logType !== "turn_aborted" &&
              logType !== "session_created"
            ) {
              return Effect.void
            }
          }
          return syncSessionNow(sessionID).pipe(Effect.asVoid)
        }).pipe(Effect.ignore)
      })
    )

    return {
      get enabled() {
        return getActiveConfig() !== null
      },
      isLiveEnabled: () => getActiveConfig() !== null,
      syncSessionNow,
      syncAllNow,
      stop: Fiber.interrupt(workerFiber).pipe(Effect.asVoid)
    }
  })
