import type {
  AcpAgentDescriptor,
  AgyStatus,
  LocalBridgeInfo,
  WorkspaceGitInfo,
} from "@openagentsinc/app-contracts";
import {
  type AgyModelFamily,
  groupAgyModels,
  isAntigravityAgentId,
} from "@openagentsinc/shared/agyModels";
import * as Atom from "effect/reactivity/Atom";
import type * as AtomRegistry from "effect/reactivity/AtomRegistry";
import {
  type AcpThread,
  createThread,
  DEFAULT_SIDEBAR_CUSTOMIZE_PREFS,
  loadSavedProjects,
  loadSavedThreads,
  loadSidebarPrefs,
  type ProjectEntry,
  type QueuedPromptEntry,
  SIDEBAR_DEFAULT_WIDTH,
  type SidebarCustomizePrefs,
  type SidebarThreadSummary,
} from "./acpThreadState.ts";

/**
 * Headless Effect `4.2.0` `Atom` state store for ACP threads, projects,
 * active runs, tool-call/thought timelines, models, git state, and local bridge status.
 *
 * Shared directly by OpenAgents Desktop (via `@effect/atom-react`) and
 * OpenAgents Mobile (via `@effect/atom-react` on Nitro UI) — zero React imports here.
 */

export const threadsAtom: Atom.Writable<readonly AcpThread[]> = Atom.make<readonly AcpThread[]>([
  createThread(""),
]);

export const projectsAtom: Atom.Writable<readonly ProjectEntry[]> = Atom.make<
  readonly ProjectEntry[]
>([]);

export const activeThreadIdAtom: Atom.Writable<string> = Atom.make<string>("");

export const activeRunByThreadAtom: Atom.Writable<Readonly<Record<string, string>>> = Atom.make<
  Readonly<Record<string, string>>
>({});

export const acpAgentsAtom: Atom.Writable<readonly AcpAgentDescriptor[]> = Atom.make<
  readonly AcpAgentDescriptor[]
>([]);

export const agyStatusAtom: Atom.Writable<AgyStatus | null> = Atom.make<AgyStatus | null>(null);

export const gitInfoAtom: Atom.Writable<WorkspaceGitInfo | null> =
  Atom.make<WorkspaceGitInfo | null>(null);

export const sidebarWidthAtom: Atom.Writable<number> = Atom.make<number>(SIDEBAR_DEFAULT_WIDTH);

export const sidebarCollapsedAtom: Atom.Writable<boolean> = Atom.make<boolean>(false);

export const sidebarCustomizeAtom: Atom.Writable<SidebarCustomizePrefs> =
  Atom.make<SidebarCustomizePrefs>({ ...DEFAULT_SIDEBAR_CUSTOMIZE_PREFS });

export const highContrastAtom: Atom.Writable<boolean> = Atom.make<boolean>(false);

export const unreadThreadIdsAtom: Atom.Writable<Readonly<Record<string, true>>> = Atom.make<
  Readonly<Record<string, true>>
>({});

export const localBridgeInfoAtom: Atom.Writable<LocalBridgeInfo | null> =
  Atom.make<LocalBridgeInfo | null>(null);

export const draftByThreadAtom: Atom.Writable<Readonly<Record<string, string>>> = Atom.make<
  Readonly<Record<string, string>>
>({});

export const queuedPromptsByThreadAtom: Atom.Writable<
  Readonly<Record<string, readonly QueuedPromptEntry[]>>
> = Atom.make<Readonly<Record<string, readonly QueuedPromptEntry[]>>>({});

// ============================================================================
// Derived Selectors
// ============================================================================

export const activeThreadAtom: Atom.Atom<AcpThread | undefined> = Atom.make((get) => {
  const threads = get(threadsAtom);
  const activeId = get(activeThreadIdAtom);
  return threads.find((t) => t.id === activeId) ?? threads[0];
});

export const activeRunIdAtom: Atom.Atom<string | undefined> = Atom.make((get) => {
  const active = get(activeThreadAtom);
  if (!active) return undefined;
  return get(activeRunByThreadAtom)[active.id];
});

export const activeEffectiveCwdAtom: Atom.Atom<string> = Atom.make((get) => {
  const active = get(activeThreadAtom);
  const agy = get(agyStatusAtom);
  return active?.worktreePath || active?.projectCwd || agy?.defaultCwd || "";
});

export const envLockedAtom: Atom.Atom<boolean> = Atom.make((get) => {
  const active = get(activeThreadAtom);
  const activeRunId = get(activeRunIdAtom);
  return Boolean(active && (active.messages.length > 0 || active.conversationId || activeRunId));
});

export const activeAgentAtom: Atom.Atom<AcpAgentDescriptor | null> = Atom.make((get) => {
  const active = get(activeThreadAtom);
  const agents = get(acpAgentsAtom);
  const targetId = active?.agentId || "antigravity";
  return agents.find((a) => a.id === targetId) ?? agents[0] ?? null;
});

export const modelFamiliesAtom: Atom.Atom<readonly AgyModelFamily[]> = Atom.make((get) => {
  const active = get(activeThreadAtom);
  const activeAgentId = active?.agentId || "antigravity";
  const agent = get(activeAgentAtom);
  const agy = get(agyStatusAtom);
  const rawModels =
    agent && agent.models.length > 0
      ? agent.models
      : isAntigravityAgentId(activeAgentId)
        ? (agy?.models ?? [])
        : [];
  return groupAgyModels(rawModels, activeAgentId);
});

export const sidebarThreadSummariesAtom: Atom.Atom<readonly SidebarThreadSummary[]> = Atom.make(
  (get) => {
    const threads = get(threadsAtom);
    const agy = get(agyStatusAtom);
    const activeRuns = get(activeRunByThreadAtom);
    const unread = get(unreadThreadIdsAtom);
    return threads.map((t) => ({
      id: t.id,
      title: t.title,
      projectCwd: t.projectCwd || agy?.defaultCwd || "",
      conversationId: t.conversationId,
      worktreePath: t.worktreePath,
      baseBranch: t.baseBranch,
      pinned: t.pinned,
      archived: t.archived,
      hasMessages: t.messages.length > 0,
      updatedAt: t.updatedAt,
      isRunning: Boolean(activeRuns[t.id]),
      isUnread: Boolean(unread[t.id]),
      hasError: Boolean(t.messages[t.messages.length - 1]?.error),
    }));
  },
);

/**
 * Hydrates persisted threads, projects, and sidebar preferences from `getPlatformBridge()`
 * into an Effect `AtomRegistry` on app startup.
 */
export function hydrateAcpAtoms(registry: AtomRegistry.AtomRegistry): void {
  const savedThreads = loadSavedThreads();
  const initialThreads = savedThreads.length > 0 ? savedThreads : [createThread("")];
  const initialProjects = loadSavedProjects(initialThreads);
  const prefs = loadSidebarPrefs();

  registry.set(threadsAtom, initialThreads);
  registry.set(activeThreadIdAtom, initialThreads[0]?.id ?? "");
  registry.set(projectsAtom, initialProjects);
  registry.set(sidebarWidthAtom, prefs.width);
  registry.set(sidebarCollapsedAtom, prefs.collapsed);
  registry.set(sidebarCustomizeAtom, prefs.customize);
  registry.set(highContrastAtom, prefs.highContrast);
}
