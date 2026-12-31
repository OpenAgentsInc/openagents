/**
 * Effect `4.2.0` `Context.Service` + `Layer` abstraction over `PlatformBridge`
 * so Desktop (Electron IPC), Mobile (Nitro `OABridge`), and Test / Tear layers
 * inject platform storage & device capabilities cleanly without relying on a
 * mutable global singleton.
 */
import {
  createMemoryPlatformBridge,
  getPlatformBridge,
  type PlatformBridge
} from "@openagentsinc/app-contracts"
import * as Context from "effect/Context"
import * as Data from "effect/Data"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import type * as AtomRegistry from "effect/reactivity/AtomRegistry"
import {
  activeThreadIdAtom,
  highContrastAtom,
  projectsAtom,
  sidebarCollapsedAtom,
  sidebarCustomizeAtom,
  sidebarWidthAtom,
  threadsAtom
} from "./acpAtoms.ts"
import {
  type AcpThread,
  createProject,
  createThread,
  DEFAULT_SIDEBAR_CUSTOMIZE_PREFS,
  PROJECTS_DOC_PATH,
  type ProjectEntry,
  SIDEBAR_DEFAULT_WIDTH,
  SIDEBAR_MAX_WIDTH,
  SIDEBAR_MIN_WIDTH,
  SIDEBAR_PREFS_DOC_PATH,
  type SidebarCustomizePrefs,
  type SidebarGroupBy,
  type SidebarPrefs,
  type SidebarSortBy,
  THREADS_DOC_PATH
} from "./acpThreadState.ts"
import { DEFAULT_AGY_EFFORT, DEFAULT_AGY_MODEL_ID } from "@openagentsinc/shared/agyModels"

export class PlatformBridgeUnavailableError extends Data.TaggedError(
  "PlatformBridgeUnavailableError"
)<{
  readonly message: string
}> {}

export class PlatformBridgeService extends Context.Service<
  PlatformBridgeService,
  PlatformBridge
>()("@openagentsinc/client-runtime/PlatformBridgeService") {}

/**
 * Provides an explicit `PlatformBridge` implementation (Electron IPC, Nitro
 * `OABridge`, or custom mock) as an Effect `Layer`.
 */
export const makePlatformBridgeLayer = (
  bridge: PlatformBridge
): Layer.Layer<PlatformBridgeService> => Layer.succeed(PlatformBridgeService, bridge)

/**
 * Provides a fresh isolated in-memory `PlatformBridge` for tests and previews.
 */
export const makeMemoryPlatformBridgeLayer = (
  deviceName = "OpenAgents Test"
): Layer.Layer<PlatformBridgeService> =>
  Layer.sync(PlatformBridgeService, () => createMemoryPlatformBridge(deviceName))

/**
 * Resolves the active runtime `PlatformBridge` from the global/Electron/Nitro
 * registry, failing with a typed `PlatformBridgeUnavailableError` when absent.
 */
export const GlobalPlatformBridgeLive: Layer.Layer<
  PlatformBridgeService,
  PlatformBridgeUnavailableError
> = Layer.effect(
  PlatformBridgeService,
  Effect.suspend(() => {
    const bridge = getPlatformBridge()
    if (bridge === null) {
      return Effect.fail(
        new PlatformBridgeUnavailableError({
          message: "No PlatformBridge is registered in the active runtime."
        })
      )
    }
    return Effect.succeed(bridge)
  })
)

function parseThreadsJson(raw: string | undefined): AcpThread[] {
  if (!raw) return []
  try {
    const parsed = JSON.parse(raw) as unknown
    if (!Array.isArray(parsed)) return []
    return (parsed as Array<Partial<AcpThread> & { cwd?: string }>)
      .filter((t) => t && typeof t.id === "string" && Array.isArray(t.messages))
      .map((t) => ({
        id: t.id!,
        title: typeof t.title === "string" ? t.title : "New thread",
        agentId: typeof t.agentId === "string" && t.agentId ? t.agentId : "antigravity",
        conversationId: typeof t.conversationId === "string" ? t.conversationId : undefined,
        projectCwd: typeof t.projectCwd === "string" ? t.projectCwd : (t.cwd ?? ""),
        worktreePath: typeof t.worktreePath === "string" ? t.worktreePath : null,
        envMode:
          t.envMode === "worktree" ? "worktree" : t.envMode === "cloud" ? "cloud" : "local",
        baseBranch: typeof t.baseBranch === "string" ? t.baseBranch : null,
        model:
          typeof t.model === "string" && t.model
            ? t.model
            : typeof t.agentId === "string" && t.agentId && t.agentId !== "antigravity"
              ? ""
              : DEFAULT_AGY_MODEL_ID,
        effort: t.effort ?? DEFAULT_AGY_EFFORT,
        ...(t.pinned ? { pinned: true } : {}),
        ...(t.archived ? { archived: true } : {}),
        updatedAt: typeof t.updatedAt === "number" ? t.updatedAt : Date.now(),
        messages: t.messages ?? []
      }))
  } catch {
    return []
  }
}

function parseProjectsJson(
  raw: string | undefined,
  threads: readonly AcpThread[]
): ProjectEntry[] {
  const byCwd = new Map<string, ProjectEntry>()
  if (raw) {
    try {
      const parsed = JSON.parse(raw) as unknown
      if (Array.isArray(parsed)) {
        for (const item of parsed as Array<Partial<ProjectEntry>>) {
          if (item && typeof item.cwd === "string" && item.cwd.trim()) {
            byCwd.set(item.cwd, createProject(item.cwd, Boolean(item.pinned)))
          }
        }
      }
    } catch {
      // Ignore corrupt project cache.
    }
  }
  for (const t of threads) {
    if (t.projectCwd && !byCwd.has(t.projectCwd)) {
      byCwd.set(t.projectCwd, createProject(t.projectCwd))
    }
  }
  return Array.from(byCwd.values())
}

function parseSidebarPrefsJson(raw: string | undefined): SidebarPrefs {
  if (raw) {
    try {
      const parsed = JSON.parse(raw) as {
        width?: number
        collapsed?: boolean
        customize?: Partial<SidebarCustomizePrefs>
        highContrast?: boolean
      }
      const width =
        typeof parsed.width === "number"
          ? Math.max(SIDEBAR_MIN_WIDTH, Math.min(SIDEBAR_MAX_WIDTH, parsed.width))
          : SIDEBAR_DEFAULT_WIDTH
      const c = parsed.customize ?? {}
      const groupBy: SidebarGroupBy =
        c.groupBy === "status" || c.groupBy === "none" ? c.groupBy : "project"
      const sortBy: SidebarSortBy = c.sortBy === "title" ? "title" : "recent"
      return {
        width,
        collapsed: Boolean(parsed.collapsed),
        customize: {
          inboxMode: Boolean(c.inboxMode),
          groupBy,
          sortBy,
          archivedOnly: Boolean(c.archivedOnly),
          workingSection: c.workingSection !== undefined ? Boolean(c.workingSection) : true,
          autoPin: Boolean(c.autoPin),
          peekOnHover: Boolean(c.peekOnHover)
        },
        highContrast: Boolean(parsed.highContrast)
      }
    } catch {
      // Fall back to defaults.
    }
  }
  return {
    width: SIDEBAR_DEFAULT_WIDTH,
    collapsed: false,
    customize: { ...DEFAULT_SIDEBAR_CUSTOMIZE_PREFS },
    highContrast: false
  }
}

export const loadSavedThreadsEffect: Effect.Effect<AcpThread[], never, PlatformBridgeService> =
  Effect.gen(function* () {
    const bridge = yield* PlatformBridgeService
    return parseThreadsJson(bridge.readDocumentFileSync(THREADS_DOC_PATH))
  })

export const persistThreadsEffect = (
  threads: readonly AcpThread[]
): Effect.Effect<void, never, PlatformBridgeService> =>
  Effect.gen(function* () {
    const bridge = yield* PlatformBridgeService
    bridge.writeDocumentFile(THREADS_DOC_PATH, JSON.stringify(threads))
  })

export const loadSavedProjectsEffect = (
  threads: readonly AcpThread[]
): Effect.Effect<ProjectEntry[], never, PlatformBridgeService> =>
  Effect.gen(function* () {
    const bridge = yield* PlatformBridgeService
    return parseProjectsJson(bridge.readDocumentFileSync(PROJECTS_DOC_PATH), threads)
  })

export const persistProjectsEffect = (
  projects: readonly ProjectEntry[]
): Effect.Effect<void, never, PlatformBridgeService> =>
  Effect.gen(function* () {
    const bridge = yield* PlatformBridgeService
    bridge.writeDocumentFile(PROJECTS_DOC_PATH, JSON.stringify(projects))
  })

export const loadSidebarPrefsEffect: Effect.Effect<SidebarPrefs, never, PlatformBridgeService> =
  Effect.gen(function* () {
    const bridge = yield* PlatformBridgeService
    return parseSidebarPrefsJson(bridge.readDocumentFileSync(SIDEBAR_PREFS_DOC_PATH))
  })

export const persistSidebarPrefsEffect = (
  prefs: SidebarPrefs
): Effect.Effect<void, never, PlatformBridgeService> =>
  Effect.gen(function* () {
    const bridge = yield* PlatformBridgeService
    bridge.writeDocumentFile(SIDEBAR_PREFS_DOC_PATH, JSON.stringify(prefs))
  })

/**
 * Hydrates persisted threads, projects, and sidebar preferences from the
 * injected `PlatformBridgeService` Layer into an Effect `AtomRegistry`.
 */
export const hydrateAcpAtomsEffect = (
  registry: AtomRegistry.AtomRegistry
): Effect.Effect<void, never, PlatformBridgeService> =>
  Effect.gen(function* () {
    const savedThreads = yield* loadSavedThreadsEffect
    const initialThreads = savedThreads.length > 0 ? savedThreads : [createThread("")]
    const initialProjects = yield* loadSavedProjectsEffect(initialThreads)
    const prefs = yield* loadSidebarPrefsEffect

    registry.set(threadsAtom, initialThreads)
    registry.set(activeThreadIdAtom, initialThreads[0]?.id ?? "")
    registry.set(projectsAtom, initialProjects)
    registry.set(sidebarWidthAtom, prefs.width)
    registry.set(sidebarCollapsedAtom, prefs.collapsed)
    registry.set(sidebarCustomizeAtom, prefs.customize)
    registry.set(highContrastAtom, prefs.highContrast)
  })
