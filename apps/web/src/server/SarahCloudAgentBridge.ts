/**
 * Real OpenAgents Cloud Coding Agent & Machine Control bridge for Sarah (`/sarah`).
 *
 * Connects Sarah's live voice tools directly to the existing OpenAgents control plane:
 * - `SessionHub` (`startTurn`, `steer`, `stop`, `getSnapshot`)
 * - `SessionEventStore` (`createConversation`, `listConversations`)
 * - `DesktopHostHub` (`listHosts`)
 * - `WorkerBackend.workspace` (`getDiff`)
 */
import { Effect, Option } from "effect"
import type { Context } from "effect"
import { makeConversationId } from "@openagentsinc/shared/cloud-wire.ts"
import type { SessionSnapshot } from "@openagentsinc/shared/wire.ts"
import type { DesktopHostHubApi } from "./DesktopHostHub.ts"
import type { WorkerBackend } from "./SandboxBridge.ts"
import type { SessionEventStoreApi } from "./SessionEventStore.ts"
import type { SessionContext, SessionHub } from "./SessionHub.ts"

export interface SarahLiveSessionMessage {
  readonly id: string
  readonly role: "user" | "assistant"
  readonly text: string
  readonly toolSummary: string | null
}

export interface SarahLiveMachineItem {
  readonly id: string
  readonly label: string
  readonly hostname: string
  readonly platform: string
  readonly online: boolean
}

export interface SarahLiveSessionListItem {
  readonly id: string
  readonly title: string
  readonly workspace: string
  readonly chatUrl: string
  readonly executionTarget: "cloud" | "desktop"
}

export interface SarahLiveDiffFileItem {
  readonly path: string
  readonly additions: number
  readonly deletions: number
  readonly patch: string
}

export interface SarahLiveSessionView {
  readonly sessionId: string | null
  readonly chatUrl: string | null
  readonly title: string
  readonly repoSlug: string | null
  readonly status: string
  readonly executionTarget: "cloud" | "desktop"
  readonly messages: ReadonlyArray<SarahLiveSessionMessage>
  readonly diffFiles: ReadonlyArray<SarahLiveDiffFileItem>
  readonly machines: ReadonlyArray<SarahLiveMachineItem>
  readonly recentSessions: ReadonlyArray<SarahLiveSessionListItem>
  readonly updatedAtIso: string
}

export interface SarahCloudAgentPrincipal {
  readonly accountId: string
  readonly kind: "person" | "dev"
  readonly label: string
  readonly email?: string | undefined
  readonly workosUserId?: string | undefined
  readonly organizationId?: string | undefined
}

export interface SarahCloudAgentDeps {
  readonly sessionHub: Option.Option<Context.Service.Shape<typeof SessionHub>>
  readonly eventStore: Option.Option<SessionEventStoreApi>
  readonly desktopHub: Option.Option<DesktopHostHubApi>
  readonly workerBackend: Option.Option<Context.Service.Shape<typeof WorkerBackend>>
}

const CLOUD_AGENT_TOOLS = new Set([
  "list_sessions_and_machines",
  "run_coding_agent",
  "read_session_status",
  "stop_coding_agent"
])

export function isSarahCloudAgentTool(toolName: string): boolean {
  return CLOUD_AGENT_TOOLS.has(toolName)
}

function summarizeMessageTools(snap: SessionSnapshot): ReadonlyArray<SarahLiveSessionMessage> {
  return snap.messages.slice(-10).map((m) => {
    const toolNames = m.tools
      .slice(-4)
      .map((t) => (t.kind === "command" ? t.command.slice(0, 48) : t.path || "view"))
      .join(", ")
    return {
      id: m.id,
      role: m.role,
      text: (m.text || m.thinking || "").slice(0, 1_400),
      toolSummary: toolNames || null
    }
  })
}

function toSessionView(options: {
  readonly snap: SessionSnapshot | null
  readonly repoSlug?: string | null | undefined
  readonly diffFiles?: ReadonlyArray<SarahLiveDiffFileItem> | undefined
  readonly machines?: ReadonlyArray<SarahLiveMachineItem> | undefined
  readonly recentSessions?: ReadonlyArray<SarahLiveSessionListItem> | undefined
}): SarahLiveSessionView {
  const snap = options.snap
  const sessionId = snap?.sessionId ?? null
  return {
    sessionId,
    chatUrl: sessionId ? `/chat/${encodeURIComponent(sessionId)}` : null,
    title: snap?.title || "Coding session",
    repoSlug: options.repoSlug ?? (snap?.cwd && snap.cwd.includes("/") ? snap.cwd : null),
    status: snap?.status ?? "idle",
    executionTarget: snap?.executionTarget === "desktop" ? "desktop" : "cloud",
    messages: snap ? summarizeMessageTools(snap) : [],
    diffFiles: options.diffFiles ?? [],
    machines: options.machines ?? [],
    recentSessions: options.recentSessions ?? [],
    updatedAtIso: new Date().toISOString()
  }
}

export function executeSarahCloudAgentTool(options: {
  readonly deps: SarahCloudAgentDeps
  readonly principal: SarahCloudAgentPrincipal | null
  readonly origin: string
  readonly toolName: string
  readonly args: Record<string, unknown>
  readonly linkedConversationId: string | null
  readonly defaultRepoSlug: string | null
}) {
  return Effect.gen(function* () {
    const str = (key: string): string | null => {
      const v = options.args[key]
      return typeof v === "string" && v.trim().length > 0 ? v.trim() : null
    }

    if (!options.principal) {
      return {
        ok: false,
        linkedConversationId: options.linkedConversationId,
        result: {
          ok: false,
          needsSignIn: true,
          error: "Log in to OpenAgents in the side panel to run cloud coding sessions or inspect your machines."
        },
        liveSessionView: null as SarahLiveSessionView | null
      }
    }

    const principal = options.principal
    const sessionCtx: SessionContext = {
      accountId: principal.accountId,
      accountKind: principal.kind,
      workosUserId: principal.workosUserId,
      organizationId: principal.organizationId,
      label: principal.label,
      email: principal.email,
      callbackUrl: `${options.origin.replace(/\/+$/, "")}/api/internal/sandbox-events`
    }

    const fetchDiffFiles = (sessionId: string) =>
      Effect.gen(function* () {
        if (options.deps.workerBackend._tag !== "Some" || !options.deps.workerBackend.value.workspace) {
          return [] as ReadonlyArray<SarahLiveDiffFileItem>
        }
        const diffOpt = yield* options.deps.workerBackend.value.workspace
          .getDiff(sessionId)
          .pipe(Effect.option)
        if (diffOpt._tag === "None") return [] as ReadonlyArray<SarahLiveDiffFileItem>
        return diffOpt.value.files.slice(0, 12).map((f) => ({
          path: f.path,
          additions: f.additions,
          deletions: f.deletions,
          patch: (f.patch ?? "").slice(0, 16_000)
        }))
      })

    switch (options.toolName) {
      case "list_sessions_and_machines": {
        const recentSessions: Array<SarahLiveSessionListItem> = []
        if (options.deps.eventStore._tag === "Some") {
          const convs = yield* options.deps.eventStore.value
            .listConversations(principal.accountId, { limit: 10 })
            .pipe(Effect.orElseSucceed(() => []))
          for (const c of convs.slice(0, 8)) {
            recentSessions.push({
              id: c.id,
              title: c.title || "Untitled session",
              workspace: c.workspace || "",
              chatUrl: `/chat/${encodeURIComponent(c.id)}`,
              executionTarget: c.executionTarget === "desktop" ? "desktop" : "cloud"
            })
          }
        }
        const machines: Array<SarahLiveMachineItem> = []
        if (options.deps.desktopHub._tag === "Some") {
          const hostRes = yield* options.deps.desktopHub.value
            .listHosts(principal.accountId)
            .pipe(Effect.orElseSucceed(() => ({ hosts: [], audit: [] })))
          for (const h of hostRes.hosts.slice(0, 8)) {
            machines.push({
              id: h.id,
              label: h.label || h.hostname,
              hostname: h.hostname,
              platform: h.platform,
              online: h.online
            })
          }
        }
        const liveSessionView = toSessionView({
          snap: null,
          repoSlug: options.defaultRepoSlug,
          machines,
          recentSessions
        })
        return {
          ok: true,
          linkedConversationId: options.linkedConversationId ?? recentSessions[0]?.id ?? null,
          result: {
            ok: true,
            openDrawer: "session",
            sessionCount: recentSessions.length,
            machineCount: machines.length,
            onlineMachines: machines.filter((m) => m.online).map((m) => ({ id: m.id, label: m.label, platform: m.platform })),
            sessions: recentSessions.slice(0, 6).map((s) => ({
              sessionId: s.id,
              title: s.title,
              workspace: s.workspace,
              executionTarget: s.executionTarget
            })),
            liveSessionView
          },
          liveSessionView
        }
      }

      case "run_coding_agent": {
        if (options.deps.sessionHub._tag !== "Some") {
          return {
            ok: false,
            linkedConversationId: options.linkedConversationId,
            result: { ok: false, error: "Cloud coding SessionHub is unavailable in this environment." },
            liveSessionView: null as SarahLiveSessionView | null
          }
        }
        const task = str("task")
        if (!task) {
          return {
            ok: false,
            linkedConversationId: options.linkedConversationId,
            result: { ok: false, error: "task is required." },
            liveSessionView: null as SarahLiveSessionView | null
          }
        }
        const hub = options.deps.sessionHub.value
        const repoSlug = str("repoSlug") ?? options.defaultRepoSlug ?? "OpenAgentsInc/openagents"
        const executionTarget = str("executionTarget") === "desktop" ? ("desktop" as const) : ("cloud" as const)
        const desktopHostId = str("desktopHostId")
        const model = str("model") ?? "google/gemini-4-neon"

        let sessionId = str("sessionId") ?? options.linkedConversationId
        if (!sessionId) {
          const newId = makeConversationId()
          if (options.deps.eventStore._tag === "Some") {
            const created = yield* options.deps.eventStore.value
              .createConversation(principal.accountId, {
                id: newId,
                title: task.slice(0, 72),
                workspace: repoSlug,
                sourceDevice: "web",
                executionTarget,
                ...(desktopHostId ? { desktopHostId } : {})
              })
              .pipe(Effect.orElseSucceed(() => null))
            sessionId = created?.id ?? newId
          } else {
            sessionId = newId
          }
        }

        const existingSnapOpt = yield* hub.getSnapshot(sessionId, sessionCtx).pipe(Effect.option)
        const existingSnap = existingSnapOpt._tag === "Some" ? existingSnapOpt.value : null

        if (existingSnap && (existingSnap.status === "running" || existingSnap.status === "waiting_approval")) {
          const steeredRes = yield* hub
            .steer(sessionId, { steer: task, turn: existingSnap.activeTurn || 1 }, sessionCtx)
            .pipe(Effect.result)
          if (steeredRes._tag === "Failure") {
            return {
              ok: false,
              linkedConversationId: sessionId,
              result: { ok: false, error: steeredRes.failure.message },
              liveSessionView: toSessionView({ snap: existingSnap, repoSlug })
            }
          }
          const liveSessionView = toSessionView({ snap: steeredRes.success, repoSlug })
          return {
            ok: true,
            linkedConversationId: sessionId,
            result: {
              ok: true,
              openDrawer: "session",
              sessionId,
              chatUrl: `/chat/${encodeURIComponent(sessionId)}`,
              repoSlug,
              status: steeredRes.success.status,
              steered: true,
              liveSessionView
            },
            liveSessionView
          }
        }

        const startedRes = yield* hub
          .startTurn(
            sessionId,
            {
              task,
              model,
              effort: "medium",
              gated: false,
              mode: "auto",
              repos: [{ slug: repoSlug }],
              executionTarget,
              ...(desktopHostId ? { desktopHostId } : {})
            },
            sessionCtx
          )
          .pipe(Effect.result)

        if (startedRes._tag === "Failure") {
          return {
            ok: false,
            linkedConversationId: sessionId,
            result: { ok: false, error: startedRes.failure.message },
            liveSessionView: existingSnap ? toSessionView({ snap: existingSnap, repoSlug }) : null
          }
        }

        const snap = startedRes.success
        const diffFiles = yield* fetchDiffFiles(sessionId)
        const liveSessionView = toSessionView({ snap, repoSlug, diffFiles })
        const lastAssistant = [...snap.messages].reverse().find((m) => m.role === "assistant")
        return {
          ok: true,
          linkedConversationId: sessionId,
          result: {
            ok: true,
            openDrawer: "session",
            sessionId,
            chatUrl: `/chat/${encodeURIComponent(sessionId)}`,
            repoSlug,
            status: snap.status,
            steered: false,
            latestReply: lastAssistant?.text?.slice(0, 600) ?? null,
            liveSessionView
          },
          liveSessionView
        }
      }

      case "read_session_status": {
        if (options.deps.sessionHub._tag !== "Some") {
          return {
            ok: false,
            linkedConversationId: options.linkedConversationId,
            result: { ok: false, error: "Cloud coding SessionHub is unavailable." },
            liveSessionView: null as SarahLiveSessionView | null
          }
        }
        const sessionId = str("sessionId") ?? options.linkedConversationId
        if (!sessionId) {
          return {
            ok: false,
            linkedConversationId: null,
            result: { ok: false, error: "No active coding session yet. Start one with run_coding_agent or list_sessions_and_machines." },
            liveSessionView: null as SarahLiveSessionView | null
          }
        }
        const snapRes = yield* options.deps.sessionHub.value
          .getSnapshot(sessionId, sessionCtx)
          .pipe(Effect.result)
        if (snapRes._tag === "Failure") {
          return {
            ok: false,
            linkedConversationId: sessionId,
            result: { ok: false, error: snapRes.failure.message },
            liveSessionView: null as SarahLiveSessionView | null
          }
        }
        const snap = snapRes.success
        const diffFiles = yield* fetchDiffFiles(sessionId)
        const liveSessionView = toSessionView({ snap, repoSlug: options.defaultRepoSlug, diffFiles })
        const lastAssistant = [...snap.messages].reverse().find((m) => m.role === "assistant")
        return {
          ok: true,
          linkedConversationId: sessionId,
          result: {
            ok: true,
            openDrawer: "session",
            sessionId,
            chatUrl: `/chat/${encodeURIComponent(sessionId)}`,
            status: snap.status,
            turnCount: snap.messages.length,
            latestReply: lastAssistant?.text?.slice(0, 800) ?? null,
            diffFiles,
            liveSessionView
          },
          liveSessionView
        }
      }

      case "stop_coding_agent": {
        if (options.deps.sessionHub._tag !== "Some") {
          return {
            ok: false,
            linkedConversationId: options.linkedConversationId,
            result: { ok: false, error: "Cloud coding SessionHub is unavailable." },
            liveSessionView: null as SarahLiveSessionView | null
          }
        }
        const sessionId = str("sessionId") ?? options.linkedConversationId
        if (!sessionId) {
          return {
            ok: false,
            linkedConversationId: null,
            result: { ok: false, error: "No active coding session to stop." },
            liveSessionView: null as SarahLiveSessionView | null
          }
        }
        const stopRes = yield* options.deps.sessionHub.value
          .stop(sessionId, undefined, sessionCtx)
          .pipe(Effect.result)
        if (stopRes._tag === "Failure") {
          return {
            ok: false,
            linkedConversationId: sessionId,
            result: { ok: false, error: stopRes.failure.message },
            liveSessionView: null as SarahLiveSessionView | null
          }
        }
        const liveSessionView = toSessionView({ snap: stopRes.success, repoSlug: options.defaultRepoSlug })
        return {
          ok: true,
          linkedConversationId: sessionId,
          result: {
            ok: true,
            openDrawer: "session",
            sessionId,
            status: stopRes.success.status,
            liveSessionView
          },
          liveSessionView
        }
      }

      default:
        return {
          ok: false,
          linkedConversationId: options.linkedConversationId,
          result: { ok: false, error: `Unknown cloud agent tool: ${options.toolName}` },
          liveSessionView: null as SarahLiveSessionView | null
        }
    }
  })
}
