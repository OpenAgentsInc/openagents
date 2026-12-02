import {
  GEMINI_LIVE_DEFAULT_VOICE,
  SARAH_SYSTEM_INSTRUCTION,
  VOICE_PRESETS,
  type VoiceActionRecord,
  type VoiceFunctionDeclaration,
  type VoiceThinkingLevel,
  type VoiceToolCall,
  type VoiceToolResult
} from "@openagentsinc/voice"
import type { ActivityItem } from "@openagentsinc/shared/wire.ts"
import type {
  BareProjectItem,
  BareProjectWorkspaceData,
  BareTeamItem
} from "../components/BareTeamsProjects.ts"

export const VOICE_PREFS_STORAGE_KEY = "oa_bare_voice_prefs_v1"

export interface StoredVoicePrefs {
  readonly voiceName: string
  readonly thinkingLevel: VoiceThinkingLevel
}

export function readStoredVoicePrefs(): StoredVoicePrefs {
  const defaults: StoredVoicePrefs = {
    voiceName: GEMINI_LIVE_DEFAULT_VOICE,
    thinkingLevel: "MINIMAL"
  }
  try {
    if (typeof window === "undefined" || !window.localStorage) return defaults
    const raw = window.localStorage.getItem(VOICE_PREFS_STORAGE_KEY)
    if (!raw) return defaults
    const parsed = JSON.parse(raw) as Record<string, unknown>
    const voiceName =
      typeof parsed["voiceName"] === "string" && parsed["voiceName"].trim().length > 0
        ? parsed["voiceName"].trim()
        : defaults.voiceName
    const lvl = parsed["thinkingLevel"]
    const thinkingLevel: VoiceThinkingLevel =
      lvl === "MINIMAL" || lvl === "LOW" || lvl === "MEDIUM" || lvl === "HIGH"
        ? lvl
        : defaults.thinkingLevel
    return { voiceName, thinkingLevel }
  } catch {
    return defaults
  }
}

export function writeStoredVoicePrefs(prefs: StoredVoicePrefs): void {
  try {
    if (typeof window === "undefined" || !window.localStorage) return
    window.localStorage.setItem(VOICE_PREFS_STORAGE_KEY, JSON.stringify(prefs))
  } catch {
    // ignore storage errors in restricted contexts
  }
}

export interface VoiceAccountConversationSummary {
  readonly id: string
  readonly title: string
  readonly cwd: string
}

export interface VoiceAccountRunningItem {
  readonly id: string
  readonly title: string
  readonly status: string
  readonly kind: "subagent" | "job" | "chat"
  readonly detail?: string | undefined
}

export interface VoiceAccountContextInput {
  readonly userLabel: string
  readonly userEmail: string
  readonly activeTeamId: string | null
  readonly teams: ReadonlyArray<BareTeamItem>
  readonly projects: ReadonlyArray<BareProjectItem>
  readonly activeProjectWorkspace: BareProjectWorkspaceData | null
  readonly cwd: string
  readonly recentCwds: ReadonlyArray<string>
  readonly conversations: ReadonlyArray<VoiceAccountConversationSummary>
  readonly recentDispatchedConversations?: ReadonlyArray<VoiceAccountConversationSummary> | undefined
  readonly lastDispatchedConversationId?: string | null | undefined
  readonly runningWork: ReadonlyArray<VoiceAccountRunningItem>
  readonly creditsLabel: string
  readonly voiceName: string
  readonly hasElectronDesktop: boolean
  readonly hasCloudAuth: boolean
}

export const VOICE_AGENT_TOOLS: ReadonlyArray<VoiceFunctionDeclaration> = [
  {
    name: "list_projects",
    description:
      "Refresh and list all teams and active projects in the user's OpenAgents account, including project IDs, names, goals, and linked repositories.",
    behavior: "NON_BLOCKING",
    parameters: {
      type: "OBJECT",
      properties: {
        includeArchived: {
          type: "BOOLEAN",
          description: "Whether to include archived projects (default false)."
        }
      }
    }
  },
  {
    name: "get_project_workspace",
    description:
      "Inspect a specific project's full workspace: instructions, coordinator status, all threads (working/waiting/review), pending questions, and linked repositories.",
    behavior: "NON_BLOCKING",
    parameters: {
      type: "OBJECT",
      properties: {
        project: {
          type: "STRING",
          description: "Project name (e.g. 'SPLICEBOTS' or 'Studio Business') or project ID."
        }
      },
      required: ["project"]
    }
  },
  {
    name: "spawn_project_thread",
    description:
      "Spawn a new autonomous agent thread inside a project to execute a task immediately in parallel. Returns a conversationId you can later open with open_view or inspect with read_conversation.",
    behavior: "NON_BLOCKING",
    parameters: {
      type: "OBJECT",
      properties: {
        project: {
          type: "STRING",
          description: "Project name or ID where the thread should run."
        },
        title: {
          type: "STRING",
          description: "Short imperative thread title (3-8 words)."
        },
        prompt: {
          type: "STRING",
          description: "Clear, actionable task instructions for the project thread agent."
        },
        openOnScreen: {
          type: "BOOLEAN",
          description:
            "Set true to immediately switch Desktop to the spawned thread on screen (default false)."
        }
      },
      required: ["project", "prompt"]
    }
  },
  {
    name: "message_project_coordinator",
    description:
      "Send a directive or status question to a project's Coordinator agent, which can plan, triage, or spawn sub-threads across the project.",
    behavior: "NON_BLOCKING",
    parameters: {
      type: "OBJECT",
      properties: {
        project: {
          type: "STRING",
          description: "Project name or ID."
        },
        message: {
          type: "STRING",
          description: "Instruction or question for the project coordinator."
        }
      },
      required: ["project", "message"]
    }
  },
  {
    name: "create_project",
    description:
      "Create a new project in the user's active OpenAgents team (or Personal workspace).",
    behavior: "NON_BLOCKING",
    parameters: {
      type: "OBJECT",
      properties: {
        name: {
          type: "STRING",
          description: "Project name."
        },
        goal: {
          type: "STRING",
          description: "Concise project goal."
        },
        description: {
          type: "STRING",
          description: "Optional longer project description."
        },
        repos: {
          type: "ARRAY",
          items: { type: "STRING" },
          description: "Optional GitHub repo slugs like 'OpenAgentsInc/openagents'."
        }
      },
      required: ["name"]
    }
  },
  {
    name: "list_recent_conversations",
    description:
      "List or search recent chat conversations in the user's account by title or workspace.",
    behavior: "NON_BLOCKING",
    parameters: {
      type: "OBJECT",
      properties: {
        query: {
          type: "STRING",
          description: "Optional substring filter over conversation titles or paths."
        },
        limit: {
          type: "NUMBER",
          description: "Max conversations to return (default 12)."
        }
      }
    }
  },
  {
    name: "read_conversation",
    description:
      "Read recent turns from a specific past conversation by ID or title match.",
    behavior: "NON_BLOCKING",
    parameters: {
      type: "OBJECT",
      properties: {
        conversation: {
          type: "STRING",
          description: "Conversation ID or partial title to look up."
        }
      },
      required: ["conversation"]
    }
  },
  {
    name: "start_coding_chat",
    description:
      "Start a new coding agent task in the local OpenAgents Desktop workspace (or send a follow-up prompt into an existing conversation) so the coding agent executes it in parallel. Returns { conversationId, title } which you can pass to open_view(view='conversation', target=conversationId) or read_conversation.",
    behavior: "NON_BLOCKING",
    parameters: {
      type: "OBJECT",
      properties: {
        prompt: {
          type: "STRING",
          description: "Actionable coding or engineering prompt for the OpenAgents coding agent."
        },
        conversationId: {
          type: "STRING",
          description: "Optional existing conversation ID to continue; omit to create a new chat."
        },
        openOnScreen: {
          type: "BOOLEAN",
          description:
            "Set true to immediately switch Desktop to this coding chat so the user can watch it stream live (default false)."
        }
      },
      required: ["prompt"]
    }
  },
  {
    name: "inspect_local_workspace",
    description:
      "Inspect the active local repository on the user's Desktop machine (git status, git diff, directory listing, file search, or reading a file snippet).",
    behavior: "NON_BLOCKING",
    parameters: {
      type: "OBJECT",
      properties: {
        action: {
          type: "STRING",
          enum: ["git_status", "git_diff", "list_dir", "search_files", "read_file"],
          description: "Which read-only local workspace inspection to run."
        },
        path: {
          type: "STRING",
          description: "Relative path for read_file, list_dir, or git_diff."
        },
        query: {
          type: "STRING",
          description: "Search query for search_files."
        }
      },
      required: ["action"]
    }
  },
  {
    name: "get_running_work",
    description:
      "Check currently running background coding subagents, shell jobs, active directory, and credit balance.",
    behavior: "NON_BLOCKING",
    parameters: {
      type: "OBJECT",
      properties: {}
    }
  },
  {
    name: "open_view",
    description:
      "Navigate the OpenAgents Desktop UI to a specific project, coding chat/conversation, projects list, teams, settings, or voice view while keeping the live voice call connected. To open a coding chat or project thread you started, pass view='conversation' and target='<conversationId>'.",
    behavior: "NON_BLOCKING",
    parameters: {
      type: "OBJECT",
      properties: {
        view: {
          type: "STRING",
          enum: ["chat", "projects", "project", "conversation", "teams", "settings", "voice"],
          description: "Target view to open."
        },
        target: {
          type: "STRING",
          description:
            "Project name/ID (when view='project') or exact conversationId/title (when view='conversation' or 'chat')."
        }
      },
      required: ["view"]
    }
  }
]

export function buildVoiceAccountContext(ctx: VoiceAccountContextInput): string {
  const activeTeam =
    ctx.activeTeamId !== null
      ? (ctx.teams.find((t) => t.id === ctx.activeTeamId)?.name ?? ctx.activeTeamId)
      : "Personal"
  const activeProjects = ctx.projects.filter((p) => !p.archived)
  const lines: Array<string> = [
    "=== OPENAGENTS LIVE ACCOUNT CONTEXT ===",
    `User: ${ctx.userLabel || "User"}${ctx.userEmail ? ` (${ctx.userEmail})` : ""}`,
    `Active Team: ${activeTeam}${ctx.teams.length > 0 ? ` | All Teams: ${ctx.teams.map((t) => `${t.name} [${t.id}]`).join(", ")}` : ""}`,
    `Credits: ${ctx.creditsLabel}`,
    `Active Local Workspace (cwd): ${ctx.cwd || "(none selected)"}`,
    `Capabilities Mounted: ${[
      "googleSearch",
      ...VOICE_AGENT_TOOLS.map((t) => t.name)
    ].join(", ")}`
  ]

  if (activeProjects.length > 0) {
    lines.push("", `Projects (${activeProjects.length}):`)
    for (const p of activeProjects.slice(0, 20)) {
      const repos = p.repos.length > 0 ? ` | repos: ${p.repos.join(", ")}` : ""
      const goal = p.goal.trim() ? ` | goal: ${p.goal.trim().slice(0, 120)}` : ""
      lines.push(`- ${p.name} [id=${p.id}]${p.pinned ? " (pinned)" : ""}${goal}${repos}`)
    }
  } else {
    lines.push("", "Projects: (none loaded yet — call list_projects to refresh from Cloud API)")
  }

  if (ctx.activeProjectWorkspace) {
    const ws = ctx.activeProjectWorkspace
    lines.push(
      "",
      `Currently Open Project Workspace: ${ws.project.name} [id=${ws.project.id}] — ${ws.totalThreads} threads (${ws.workingThreads} working, ${ws.waitingThreads} waiting, ${ws.reviewThreads} review)`
    )
    for (const t of ws.threads.slice(0, 8)) {
      lines.push(
        `  * ${t.title} [conv=${t.conversationId}] status=${t.status}${t.pendingQuestion ? ` question="${t.pendingQuestion.slice(0, 100)}"` : ""}`
      )
    }
  }

  if (ctx.conversations.length > 0) {
    lines.push("", `Recent Chats (${ctx.conversations.length} total, showing latest ${Math.min(12, ctx.conversations.length)}):`)
    for (const c of ctx.conversations.slice(0, 12)) {
      lines.push(`- "${c.title}" [id=${c.id}]${c.cwd ? ` (${c.cwd})` : ""}`)
    }
  }

  if (ctx.runningWork.length > 0) {
    lines.push("", `Running Background Work (${ctx.runningWork.length}):`)
    for (const item of ctx.runningWork.slice(0, 10)) {
      lines.push(`- [${item.kind}] ${item.title} (${item.status})${item.detail ? `: ${item.detail.slice(0, 80)}` : ""}`)
    }
  }

  return lines.join("\n")
}

export function buildVoiceSystemInstruction(ctx: VoiceAccountContextInput): string {
  const preset = VOICE_PRESETS.find((v) => v.voiceName === ctx.voiceName)
  const voiceLine =
    ctx.voiceName === "Sulafat" || ctx.voiceName === "Leda"
      ? SARAH_SYSTEM_INSTRUCTION
      : `${SARAH_SYSTEM_INSTRUCTION} You are speaking with the ${preset?.name ?? ctx.voiceName} voice.`
  return `${voiceLine}\n\n${buildVoiceAccountContext(ctx)}`
}

export function findProjectByNameOrId(
  projects: ReadonlyArray<BareProjectItem>,
  query: string
): BareProjectItem | null {
  const q = query.trim().toLowerCase()
  if (!q) return null
  const exactId = projects.find((p) => p.id.toLowerCase() === q)
  if (exactId) return exactId
  const exactName = projects.find((p) => p.name.trim().toLowerCase() === q)
  if (exactName) return exactName
  const partial = projects.find(
    (p) => p.name.toLowerCase().includes(q) || q.includes(p.name.toLowerCase())
  )
  return partial ?? null
}

export function looksLikeConversationId(raw: string): boolean {
  const trimmed = raw.trim()
  if (trimmed.length < 6) return false
  if (/\s/.test(trimmed)) return false
  return /^[a-zA-Z0-9._:-]+$/.test(trimmed)
}

export function mergeVoiceConversations(
  ctx: VoiceAccountContextInput
): ReadonlyArray<VoiceAccountConversationSummary> {
  const seen = new Set<string>()
  const out: Array<VoiceAccountConversationSummary> = []
  for (const c of ctx.recentDispatchedConversations ?? []) {
    const id = c.id.trim()
    if (!id || seen.has(id)) continue
    seen.add(id)
    out.push(c)
  }
  for (const c of ctx.conversations) {
    const id = c.id.trim()
    if (!id || seen.has(id)) continue
    seen.add(id)
    out.push(c)
  }
  return out
}

export function findConversationByIdOrTitle(
  conversations: ReadonlyArray<VoiceAccountConversationSummary>,
  query: string
): VoiceAccountConversationSummary | null {
  const q = query.trim().toLowerCase()
  if (!q) return null
  const exactId = conversations.find((c) => c.id.toLowerCase() === q)
  if (exactId) return exactId
  const exactTitle = conversations.find((c) => c.title.trim().toLowerCase() === q)
  if (exactTitle) return exactTitle
  return (
    conversations.find(
      (c) =>
        c.title.toLowerCase().includes(q) ||
        (c.title.trim().length >= 6 && q.includes(c.title.trim().toLowerCase())) ||
        c.id.toLowerCase().includes(q)
    ) ?? null
  )
}

export interface VoiceToolHostDeps {
  readonly getContext: () => VoiceAccountContextInput
  readonly callCloudApi: (
    method: "GET" | "POST" | "PATCH" | "DELETE",
    path: string,
    body?: Record<string, unknown>
  ) => Promise<{ readonly ok: boolean; readonly data: Record<string, unknown> | null; readonly error: string | null }>
  readonly loadConversationPreview: (
    conversationId: string
  ) => Promise<{
    readonly ok: boolean
    readonly title?: string | undefined
    readonly status?: "streaming" | "submitting" | "idle" | undefined
    readonly errorText?: string | undefined
    readonly messages: ReadonlyArray<{ readonly role: string; readonly text: string }>
    readonly error?: string | undefined
  }>
  readonly invokeElectronIde: <T = Record<string, unknown>>(
    method: string,
    params?: Record<string, unknown>
  ) => Promise<T | null>
  readonly dispatchCodingChat: (options: {
    readonly prompt: string
    readonly conversationId?: string | undefined
    readonly openOnScreen?: boolean | undefined
  }) => Promise<{
    readonly ok: boolean
    readonly conversationId: string
    readonly title?: string | undefined
    readonly error?: string | undefined
  }>
  readonly navigate: (target: {
    readonly view: "chat" | "projects" | "project" | "conversation" | "teams" | "settings" | "voice"
    readonly projectId?: string | undefined
    readonly conversationId?: string | undefined
  }) => void
  readonly refreshProjects: () => void
}

function asTrimmedString(value: unknown): string {
  return typeof value === "string" ? value.trim() : ""
}

export async function executeVoiceToolCall(
  call: VoiceToolCall,
  deps: VoiceToolHostDeps
): Promise<VoiceToolResult> {
  const ctx = deps.getContext()
  const args = call.args

  switch (call.name) {
    case "list_projects": {
      const includeArchived = args["includeArchived"] === true
      let projects = [...ctx.projects]
      if (ctx.hasCloudAuth) {
        const query =
          ctx.activeTeamId !== null
            ? `/api/projects?teamId=${encodeURIComponent(ctx.activeTeamId)}${includeArchived ? "&includeArchived=true" : ""}`
            : `/api/projects${includeArchived ? "?includeArchived=true" : ""}`
        const res = await deps.callCloudApi("GET", query)
        if (res.ok && res.data && Array.isArray(res.data["projects"])) {
          const remote = res.data["projects"] as ReadonlyArray<Record<string, unknown>>
          if (remote.length > 0 || projects.length === 0) {
            projects = remote
              .filter((r) => typeof r["id"] === "string" && typeof r["name"] === "string")
              .map((r) => ({
                id: String(r["id"]),
                teamId: typeof r["teamId"] === "string" ? r["teamId"] : null,
                name: String(r["name"]),
                description: typeof r["description"] === "string" ? r["description"] : "",
                goal: typeof r["goal"] === "string" ? r["goal"] : "",
                instructions: typeof r["instructions"] === "string" ? r["instructions"] : "",
                repos: Array.isArray(r["repos"])
                  ? (r["repos"] as ReadonlyArray<unknown>).filter((x): x is string => typeof x === "string")
                  : [],
                visibility: typeof r["visibility"] === "string" ? r["visibility"] : "team",
                pinned: Boolean(r["pinned"]),
                archived: Boolean(r["archived"]),
                coordinatorConversationId:
                  typeof r["coordinatorConversationId"] === "string"
                    ? r["coordinatorConversationId"]
                    : null,
                updatedAtMs: typeof r["updatedAtMs"] === "number" ? r["updatedAtMs"] : 0
              }))
          }
        }
      }
      const filtered = includeArchived ? projects : projects.filter((p) => !p.archived)
      return {
        title: "Listed projects",
        summary:
          filtered.length > 0
            ? `${filtered.length} project${filtered.length === 1 ? "" : "s"}: ${filtered.map((p) => p.name).join(", ")}`
            : "No active projects found",
        status: "done",
        targetView: "projects",
        result: {
          ok: true,
          activeTeamId: ctx.activeTeamId,
          teams: ctx.teams.map((t) => ({ id: t.id, name: t.name })),
          projects: filtered.map((p) => ({
            id: p.id,
            name: p.name,
            goal: p.goal,
            description: p.description,
            repos: p.repos,
            pinned: p.pinned,
            visibility: p.visibility
          }))
        }
      }
    }

    case "get_project_workspace": {
      const query = asTrimmedString(args["project"])
      const project = findProjectByNameOrId(ctx.projects, query)
      if (!project) {
        return {
          title: `Project not found: ${query || "(empty)"}`,
          summary: `No project matched "${query}". Available: ${ctx.projects.map((p) => p.name).join(", ") || "none"}`,
          status: "error",
          result: {
            ok: false,
            error: `No project matched "${query}".`,
            availableProjects: ctx.projects.map((p) => ({ id: p.id, name: p.name }))
          }
        }
      }
      const res = await deps.callCloudApi(
        "GET",
        `/api/projects/${encodeURIComponent(project.id)}/workspace`
      )
      if (!res.ok || !res.data) {
        return {
          title: `Workspace: ${project.name}`,
          summary: res.error ?? "Loaded cached project metadata (cloud workspace unavailable)",
          status: "done",
          targetView: "project",
          targetProjectId: project.id,
          result: {
            ok: true,
            cachedOnly: true,
            project: {
              id: project.id,
              name: project.name,
              goal: project.goal,
              description: project.description,
              instructions: project.instructions,
              repos: project.repos
            }
          }
        }
      }
      const threads = Array.isArray(res.data["threads"])
        ? (res.data["threads"] as ReadonlyArray<Record<string, unknown>>)
        : []
      return {
        title: `Inspected ${project.name}`,
        summary: `${threads.length} thread${threads.length === 1 ? "" : "s"} · ${project.goal || project.repos.join(", ") || "ready"}`,
        status: "done",
        targetView: "project",
        targetProjectId: project.id,
        result: {
          ok: true,
          project: {
            id: project.id,
            name: project.name,
            goal: project.goal,
            description: project.description,
            instructions: project.instructions,
            repos: project.repos
          },
          totalThreads: threads.length,
          threads: threads.slice(0, 15).map((t) => ({
            conversationId: t["conversationId"],
            title: t["title"],
            status: t["status"],
            triageState: t["triageState"],
            pendingQuestion: t["pendingQuestion"]
          }))
        }
      }
    }

    case "spawn_project_thread": {
      const projectQuery = asTrimmedString(args["project"])
      const prompt = asTrimmedString(args["prompt"])
      const title = asTrimmedString(args["title"]) || prompt.slice(0, 64) || "Voice task"
      const project = findProjectByNameOrId(ctx.projects, projectQuery)
      if (!project) {
        return {
          title: "Spawn thread failed",
          summary: `Project "${projectQuery}" not found`,
          status: "error",
          result: {
            ok: false,
            error: `Project "${projectQuery}" not found.`,
            availableProjects: ctx.projects.map((p) => ({ id: p.id, name: p.name }))
          }
        }
      }
      const res = await deps.callCloudApi(
        "POST",
        `/api/projects/${encodeURIComponent(project.id)}/threads`,
        { title, prompt: prompt || title }
      )
      if (!res.ok || !res.data) {
        return {
          title: `${project.name} · ${title}`,
          summary: res.error ?? "Failed to spawn project thread",
          status: "error",
          result: { ok: false, error: res.error ?? "Failed to spawn project thread." }
        }
      }
      const threadObj =
        typeof res.data["thread"] === "object" && res.data["thread"] !== null
          ? (res.data["thread"] as Record<string, unknown>)
          : null
      const convId =
        asTrimmedString(threadObj?.["conversationId"]) ||
        asTrimmedString(res.data["conversationId"])
      const openOnScreen = args["openOnScreen"] === true
      deps.refreshProjects()
      if (openOnScreen && convId) {
        deps.navigate({ view: "conversation", conversationId: convId })
      }
      return {
        title: `${project.name} · ${title}`,
        summary: openOnScreen && convId ? "Thread spawned and opened on screen" : "Thread spawned and running",
        status: "done",
        targetView: convId ? "conversation" : "project",
        targetProjectId: project.id,
        targetConversationId: convId || null,
        result: {
          ok: true,
          projectId: project.id,
          projectName: project.name,
          title,
          conversationId: convId || null,
          openedOnScreen: Boolean(openOnScreen && convId)
        }
      }
    }

    case "message_project_coordinator": {
      const projectQuery = asTrimmedString(args["project"])
      const message = asTrimmedString(args["message"])
      const project = findProjectByNameOrId(ctx.projects, projectQuery)
      if (!project) {
        return {
          title: "Coordinator message failed",
          summary: `Project "${projectQuery}" not found`,
          status: "error",
          result: {
            ok: false,
            error: `Project "${projectQuery}" not found.`,
            availableProjects: ctx.projects.map((p) => ({ id: p.id, name: p.name }))
          }
        }
      }
      const res = await deps.callCloudApi(
        "POST",
        `/api/projects/${encodeURIComponent(project.id)}/coordinator/message`,
        { text: message }
      )
      if (!res.ok || !res.data) {
        return {
          title: `${project.name} Coordinator`,
          summary: res.error ?? "Coordinator request failed",
          status: "error",
          result: { ok: false, error: res.error ?? "Coordinator request failed." }
        }
      }
      const summary =
        asTrimmedString(res.data["summary"]) || "Coordinator accepted your directive."
      const spawned = Array.isArray(res.data["spawnedThreadIds"])
        ? (res.data["spawnedThreadIds"] as ReadonlyArray<unknown>).filter(
            (x): x is string => typeof x === "string" && x.trim().length > 0
          )
        : []
      const coordId = asTrimmedString(res.data["coordinatorConversationId"])
      deps.refreshProjects()
      return {
        title: `${project.name} Coordinator`,
        summary: summary.slice(0, 140),
        status: "done",
        targetView: spawned[0] || coordId ? "conversation" : "project",
        targetProjectId: project.id,
        targetConversationId: spawned[0] ?? (coordId || null),
        result: {
          ok: true,
          projectId: project.id,
          projectName: project.name,
          summary,
          spawnedThreadIds: spawned,
          coordinatorConversationId: coordId || null
        }
      }
    }

    case "create_project": {
      const name = asTrimmedString(args["name"])
      if (!name) {
        return {
          title: "Create project failed",
          summary: "Project name is required",
          status: "error",
          result: { ok: false, error: "Project name is required." }
        }
      }
      const goal = asTrimmedString(args["goal"])
      const description = asTrimmedString(args["description"])
      const repos = Array.isArray(args["repos"])
        ? (args["repos"] as ReadonlyArray<unknown>)
            .filter((x): x is string => typeof x === "string" && x.trim().length > 0)
            .map((x) => x.trim())
        : []
      const res = await deps.callCloudApi("POST", "/api/projects", {
        name,
        goal,
        description,
        repos,
        ...(ctx.activeTeamId ? { teamId: ctx.activeTeamId, visibility: "team" } : { visibility: "private" })
      })
      if (!res.ok || !res.data) {
        return {
          title: `Create project: ${name}`,
          summary: res.error ?? "Could not create project",
          status: "error",
          result: { ok: false, error: res.error ?? "Could not create project." }
        }
      }
      const proj =
        typeof res.data["project"] === "object" && res.data["project"] !== null
          ? (res.data["project"] as Record<string, unknown>)
          : null
      const projectId = asTrimmedString(proj?.["id"])
      deps.refreshProjects()
      return {
        title: `Created project ${name}`,
        summary: goal || "Ready in Projects",
        status: "done",
        targetView: projectId ? "project" : "projects",
        targetProjectId: projectId || null,
        result: { ok: true, projectId: projectId || null, name, goal, repos }
      }
    }

    case "list_recent_conversations": {
      const query = asTrimmedString(args["query"]).toLowerCase()
      const limit =
        typeof args["limit"] === "number" && Number.isFinite(args["limit"])
          ? Math.max(1, Math.min(30, Math.round(args["limit"])))
          : 12
      const allConversations = mergeVoiceConversations(ctx)
      const matches = query
        ? allConversations.filter(
            (c) => c.title.toLowerCase().includes(query) || c.cwd.toLowerCase().includes(query)
          )
        : allConversations
      const sliced = matches.slice(0, limit)
      return {
        title: query ? `Searched chats: "${query}"` : "Listed recent chats",
        summary: `${sliced.length} chat${sliced.length === 1 ? "" : "s"} found`,
        status: "done",
        result: {
          ok: true,
          total: matches.length,
          lastDispatchedConversationId: ctx.lastDispatchedConversationId ?? null,
          conversations: sliced
        }
      }
    }

    case "read_conversation": {
      const query = asTrimmedString(args["conversation"])
      const allConversations = mergeVoiceConversations(ctx)
      const found = findConversationByIdOrTitle(allConversations, query)
      const fallbackId =
        !found && !looksLikeConversationId(query) && ctx.lastDispatchedConversationId
          ? ctx.lastDispatchedConversationId
          : ""
      const targetId = found?.id ?? (looksLikeConversationId(query) ? query : fallbackId)
      if (!targetId) {
        return {
          title: "Read conversation failed",
          summary: query ? `No conversation matched "${query}"` : "Specify a conversation title or ID",
          status: "error",
          result: {
            ok: false,
            error: query
              ? `No conversation matched "${query}".`
              : "Specify a conversation title or ID.",
            availableConversations: allConversations.slice(0, 8)
          }
        }
      }
      const matchedMeta = found ?? allConversations.find((c) => c.id === targetId) ?? null
      const loaded = await deps.loadConversationPreview(targetId)
      if (!loaded.ok) {
        return {
          title: `Read chat: ${matchedMeta?.title ?? targetId}`,
          summary: loaded.error ?? "Could not load conversation",
          status: "error",
          result: { ok: false, conversationId: targetId, error: loaded.error ?? "Could not load conversation." }
        }
      }
      const statusSuffix =
        loaded.status === "streaming" || loaded.status === "submitting"
          ? ` (${loaded.status})`
          : loaded.errorText
            ? ` (error)`
            : ""
      return {
        title: `Read "${loaded.title ?? matchedMeta?.title ?? targetId}"`,
        summary: `${loaded.messages.length} message${loaded.messages.length === 1 ? "" : "s"}${statusSuffix}`,
        status: "done",
        targetView: "conversation",
        targetConversationId: targetId,
        result: {
          ok: true,
          conversationId: targetId,
          title: loaded.title ?? matchedMeta?.title ?? targetId,
          status: loaded.status ?? "idle",
          ...(loaded.errorText ? { errorText: loaded.errorText } : {}),
          messages: loaded.messages.slice(-10).map((m) => ({
            role: m.role,
            text: m.text.slice(0, 600)
          }))
        }
      }
    }

    case "start_coding_chat": {
      const prompt = asTrimmedString(args["prompt"])
      const rawConvArg = asTrimmedString(args["conversationId"])
      const allConversations = mergeVoiceConversations(ctx)
      const matchedConv = rawConvArg ? findConversationByIdOrTitle(allConversations, rawConvArg) : null
      const conversationId =
        matchedConv?.id ?? (rawConvArg && looksLikeConversationId(rawConvArg) ? rawConvArg : undefined)
      const openOnScreen = args["openOnScreen"] === true
      if (!prompt) {
        return {
          title: "Coding task failed",
          summary: "Prompt is required",
          status: "error",
          result: { ok: false, error: "Prompt is required." }
        }
      }
      const dispatched = await deps.dispatchCodingChat({ prompt, conversationId, openOnScreen })
      if (!dispatched.ok) {
        return {
          title: "Coding task failed",
          summary: dispatched.error ?? "Could not start local coding task",
          status: "error",
          result: { ok: false, error: dispatched.error ?? "Could not start coding task." }
        }
      }
      const chatTitle = dispatched.title || prompt.slice(0, 64)
      return {
        title: `Coding task: ${chatTitle.slice(0, 48)}`,
        summary: openOnScreen
          ? `Running & opened in ${ctx.cwd || "workspace"}`
          : `Running in ${ctx.cwd || "workspace"}`,
        status: "done",
        targetView: "conversation",
        targetConversationId: dispatched.conversationId,
        result: {
          ok: true,
          conversationId: dispatched.conversationId,
          title: chatTitle,
          cwd: ctx.cwd,
          status: "running",
          openedOnScreen: openOnScreen
        }
      }
    }

    case "inspect_local_workspace": {
      const action = asTrimmedString(args["action"])
      const relPath = asTrimmedString(args["path"])
      const query = asTrimmedString(args["query"])
      if (!ctx.hasElectronDesktop) {
        return {
          title: `Local workspace (${action})`,
          summary: "Desktop bridge unavailable on this host",
          status: "error",
          result: { ok: false, error: "Local workspace tools require OpenAgents Desktop." }
        }
      }
      if (action === "git_status") {
        const res = await deps.invokeElectronIde("ideGitStatus")
        return {
          title: "Checked git status",
          summary:
            typeof res?.["branch"] === "string"
              ? `Branch ${res["branch"]} in ${ctx.cwd}`
              : `Checked ${ctx.cwd}`,
          status: res ? "done" : "error",
          result: res ?? { ok: false, error: "ideGitStatus failed" }
        }
      }
      if (action === "git_diff") {
        const res = await deps.invokeElectronIde("ideGitDiff", relPath ? { path: relPath } : {})
        const diffText = typeof res?.["diff"] === "string" ? res["diff"].slice(0, 4000) : ""
        return {
          title: relPath ? `Git diff: ${relPath}` : "Checked git diff",
          summary: diffText ? `${diffText.split("\n").length} diff lines` : "Working tree clean",
          status: res ? "done" : "error",
          result: { ok: Boolean(res), path: relPath || null, diff: diffText }
        }
      }
      if (action === "list_dir") {
        const res = await deps.invokeElectronIde("ideListDir", { relDir: relPath })
        return {
          title: relPath ? `Listed ${relPath}` : "Listed workspace root",
          summary: Array.isArray(res?.["entries"])
            ? `${(res["entries"] as ReadonlyArray<unknown>).length} entries`
            : "Directory read",
          status: res ? "done" : "error",
          result: res ?? { ok: false, error: "ideListDir failed" }
        }
      }
      if (action === "search_files") {
        const res = await deps.invokeElectronIde("ideSearchFiles", { query: query || relPath })
        return {
          title: `Searched files: ${query || relPath}`,
          summary: Array.isArray(res?.["matches"])
            ? `${(res["matches"] as ReadonlyArray<unknown>).length} matches`
            : "Search completed",
          status: res ? "done" : "error",
          result: res ?? { ok: false, error: "ideSearchFiles failed" }
        }
      }
      if (action === "read_file") {
        const res = await deps.invokeElectronIde("ideReadFile", { relPath })
        const content = typeof res?.["content"] === "string" ? res["content"].slice(0, 4000) : ""
        return {
          title: `Read ${relPath || "file"}`,
          summary: content ? `${content.length} chars loaded` : "Empty or missing file",
          status: res ? "done" : "error",
          result: { ok: Boolean(res), path: relPath, content }
        }
      }
      return {
        title: `Unknown inspect action: ${action}`,
        summary: "Unsupported action",
        status: "error",
        result: { ok: false, error: `Unsupported inspect_local_workspace action: ${action}` }
      }
    }

    case "get_running_work": {
      return {
        title: "Checked running work",
        summary:
          ctx.runningWork.length > 0
            ? `${ctx.runningWork.length} active task${ctx.runningWork.length === 1 ? "" : "s"}`
            : "No background jobs currently running",
        status: "done",
        result: {
          ok: true,
          cwd: ctx.cwd,
          credits: ctx.creditsLabel,
          runningWork: ctx.runningWork
        }
      }
    }

    case "open_view": {
      const view = asTrimmedString(args["view"]) as
        | "chat"
        | "projects"
        | "project"
        | "conversation"
        | "teams"
        | "settings"
        | "voice"
      const target = asTrimmedString(args["target"])
      if (view === "project") {
        const project = findProjectByNameOrId(ctx.projects, target)
        if (!project) {
          return {
            title: `Open project: ${target}`,
            summary: `Project "${target}" not found`,
            status: "error",
            result: { ok: false, error: `Project "${target}" not found.` }
          }
        }
        deps.navigate({ view: "project", projectId: project.id })
        return {
          title: `Opened ${project.name}`,
          summary: "Switched Desktop view (voice still live)",
          status: "done",
          targetView: "project",
          targetProjectId: project.id,
          result: { ok: true, opened: "project", projectId: project.id, projectName: project.name }
        }
      }
      if (view === "conversation" || view === "chat") {
        const allConversations = mergeVoiceConversations(ctx)
        const conv = target ? findConversationByIdOrTitle(allConversations, target) : null
        const resolvedId =
          conv?.id ??
          (target && looksLikeConversationId(target) ? target : "") ??
          ""
        const effectiveId =
          resolvedId ||
          (ctx.lastDispatchedConversationId && ctx.lastDispatchedConversationId.trim().length > 0
            ? ctx.lastDispatchedConversationId.trim()
            : "")

        if (effectiveId) {
          const matchedMeta = conv ?? allConversations.find((c) => c.id === effectiveId) ?? null
          deps.navigate({ view: "conversation", conversationId: effectiveId })
          return {
            title: `Opened "${matchedMeta?.title ?? effectiveId}"`,
            summary: "Switched Desktop view (voice still live)",
            status: "done",
            targetView: "conversation",
            targetConversationId: effectiveId,
            result: {
              ok: true,
              opened: "conversation",
              conversationId: effectiveId,
              title: matchedMeta?.title ?? effectiveId
            }
          }
        }

        if (view === "conversation") {
          return {
            title: "Open conversation failed",
            summary: target ? `No conversation matched "${target}"` : "No matching conversation found",
            status: "error",
            result: {
              ok: false,
              error: target
                ? `No conversation matched "${target}".`
                : "No matching conversation found.",
              availableConversations: allConversations.slice(0, 8)
            }
          }
        }
      }
      deps.navigate({ view })
      return {
        title: `Opened ${view}`,
        summary: "Switched Desktop view (voice still live)",
        status: "done",
        targetView: view,
        result: { ok: true, opened: view }
      }
    }

    default:
      return {
        title: call.name,
        summary: `Unknown tool "${call.name}"`,
        status: "error",
        result: { ok: false, error: `Unknown tool "${call.name}".` }
      }
  }
}

export function voiceActionsToActivityItems(
  actions: ReadonlyArray<VoiceActionRecord>
): ReadonlyArray<ActivityItem> {
  return actions.map((a) => ({
    id: a.id,
    kind: "command" as const,
    title: a.title,
    toolName: a.toolName,
    ...(a.summary ? { detail: a.summary, output: a.summary } : {}),
    status:
      a.status === "done"
        ? "completed"
        : a.status === "running"
          ? "running"
          : "error",
    running: a.status === "running",
    startedAtMs: a.startedAtMs,
    ...(a.endedAtMs !== null && a.endedAtMs >= a.startedAtMs
      ? { durationMs: a.endedAtMs - a.startedAtMs }
      : {})
  }))
}
