import {
  type ActiveAcpRunSnapshot,
  type AgyEffortLevel,
  type AgyPlanStep,
  type AgyPromptAttachment,
  type AgyQuestionRequest,
  type AgyStreamEvent,
  type AgyToolCallInfo,
  getPlatformBridge,
  type WorkspaceEnvMode,
} from "@openagentsinc/app-contracts";
import {
  DEFAULT_AGY_EFFORT,
  DEFAULT_AGY_MODEL_ID,
  isAntigravityAgentId,
} from "@openagentsinc/shared/agyModels";

export const THREADS_DOC_PATH = "agy-threads.v1.json";
export const PROJECTS_DOC_PATH = "agy-projects.v1.json";
export const SIDEBAR_PREFS_DOC_PATH = "sidebar-prefs.v1.json";

export const SIDEBAR_MIN_WIDTH = 256;
export const SIDEBAR_MAX_WIDTH = 456;
export const SIDEBAR_DEFAULT_WIDTH = 256;

export type SidebarGroupBy = "project" | "status" | "none";
export type SidebarSortBy = "recent" | "title";

export interface SidebarCustomizePrefs {
  readonly inboxMode: boolean;
  readonly groupBy: SidebarGroupBy;
  readonly sortBy: SidebarSortBy;
  readonly archivedOnly: boolean;
  readonly workingSection: boolean;
  readonly autoPin: boolean;
}

export const DEFAULT_SIDEBAR_CUSTOMIZE_PREFS: SidebarCustomizePrefs = {
  inboxMode: false,
  groupBy: "project",
  sortBy: "recent",
  archivedOnly: false,
  workingSection: true,
  autoPin: false,
};

export type TimelineMessagePart =
  | {
      readonly kind: "work";
      readonly id: string;
      readonly startedAt?: number | undefined;
      readonly completedAt?: number | undefined;
      readonly thought?: string | undefined;
      readonly toolCalls: readonly AgyToolCallInfo[];
    }
  | {
      readonly kind: "text";
      readonly id: string;
      readonly text: string;
    };

export interface TimelineMessage {
  readonly id: string;
  readonly role: "assistant" | "user";
  readonly text: string;
  readonly runId?: string | undefined;
  readonly streaming?: boolean | undefined;
  readonly startedAt?: number | undefined;
  readonly activity?: string | undefined;
  readonly focus?: string | undefined;
  readonly thought?: string | undefined;
  readonly toolCalls?: readonly AgyToolCallInfo[] | undefined;
  readonly parts?: readonly TimelineMessagePart[] | undefined;
  readonly planSteps?: readonly AgyPlanStep[] | undefined;
  readonly pendingQuestion?: AgyQuestionRequest | undefined;
  readonly attachments?: readonly AgyPromptAttachment[] | undefined;
  readonly error?: boolean | undefined;
  readonly errorMessage?: string | undefined;
  readonly interrupted?: boolean | undefined;
  readonly interruptedReason?: string | undefined;
  readonly interruptedLastStep?: string | undefined;
  readonly interruptedAutoResumed?: boolean | undefined;
  readonly durationSeconds?: number | undefined;
  readonly modelLabel?: string | undefined;
}

export interface InterruptedThreadInfo {
  readonly threadId: string;
  readonly conversationId?: string | undefined;
  readonly lastStep?: string | undefined;
  readonly updatedAt: number;
  readonly shouldAutoResume: boolean;
}

/**
 * Window during which an interrupted turn automatically resumes on restart without
 * requiring manual user intervention (24 hours so updates, reboots, and multi-minute
 * restarts always pick up seamlessly).
 */
export const AUTO_RESUME_WINDOW_MS = 24 * 60 * 60 * 1000;

export interface QueuedPromptEntry {
  readonly id: string;
  readonly text: string;
  readonly attachments?: readonly AgyPromptAttachment[] | undefined;
}

export interface ProjectEntry {
  readonly id: string;
  readonly cwd: string;
  readonly name: string;
  readonly pinned?: boolean | undefined;
}

export interface AcpThread {
  readonly id: string;
  readonly title: string;
  readonly agentId: string;
  readonly conversationId?: string | undefined;
  readonly projectCwd: string;
  readonly worktreePath: string | null;
  readonly envMode: WorkspaceEnvMode;
  readonly baseBranch?: string | null | undefined;
  readonly model: string;
  readonly effort: AgyEffortLevel;
  readonly pinned?: boolean | undefined;
  readonly archived?: boolean | undefined;
  readonly updatedAt: number;
  readonly messages: readonly TimelineMessage[];
}

export interface SidebarThreadSummary {
  readonly id: string;
  readonly title: string;
  readonly projectCwd: string;
  readonly conversationId?: string | undefined;
  readonly worktreePath: string | null;
  readonly baseBranch?: string | null | undefined;
  readonly pinned?: boolean | undefined;
  readonly archived?: boolean | undefined;
  readonly hasMessages: boolean;
  readonly updatedAt: number;
  readonly isRunning: boolean;
  readonly isUnread: boolean;
  readonly hasError: boolean;
}

export interface SidebarPrefs {
  readonly width: number;
  readonly collapsed: boolean;
  readonly customize: SidebarCustomizePrefs;
  readonly highContrast: boolean;
}

export interface AcpStreamState {
  readonly threads: readonly AcpThread[];
  readonly activeRunByThread: Readonly<Record<string, string>>;
}

export function basenameOfPath(fullPath: string): string {
  const cleaned = fullPath.replace(/\/+$/, "");
  if (!cleaned) return "Workspace";
  const parts = cleaned.split("/");
  return parts[parts.length - 1] || cleaned;
}

export function createProject(cwd: string, pinned = false): ProjectEntry {
  return {
    id: `proj-${cwd}`,
    cwd,
    name: basenameOfPath(cwd),
    ...(pinned ? { pinned: true } : {}),
  };
}

export function createThread(
  projectCwd: string,
  agentId = "antigravity",
  model = isAntigravityAgentId(agentId) ? DEFAULT_AGY_MODEL_ID : "",
  effort: AgyEffortLevel = DEFAULT_AGY_EFFORT,
): AcpThread {
  return {
    id: `t-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    title: "New thread",
    agentId,
    projectCwd,
    worktreePath: null,
    envMode: "local",
    baseBranch: null,
    model,
    effort,
    updatedAt: Date.now(),
    messages: [],
  };
}

export function deriveThreadTitle(prompt: string): string {
  const singleLine = prompt.replace(/\s+/g, " ").trim();
  return singleLine.length > 42 ? `${singleLine.slice(0, 42)}…` : singleLine || "New thread";
}

export function loadSavedThreads(): AcpThread[] {
  try {
    const raw = getPlatformBridge()?.readDocumentFileSync(THREADS_DOC_PATH);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    return (parsed as Array<Partial<AcpThread> & { cwd?: string }>)
      .filter((t) => t && typeof t.id === "string" && Array.isArray(t.messages))
      .map((t) => ({
        id: t.id!,
        title:
          t.id === "autopilot-main"
            ? "Autopilot"
            : typeof t.title === "string"
              ? t.title
              : "New thread",
        agentId: typeof t.agentId === "string" && t.agentId ? t.agentId : "antigravity",
        conversationId: typeof t.conversationId === "string" ? t.conversationId : undefined,
        projectCwd: typeof t.projectCwd === "string" ? t.projectCwd : (t.cwd ?? ""),
        worktreePath: typeof t.worktreePath === "string" ? t.worktreePath : null,
        envMode:
          t.envMode === "worktree"
            ? "worktree"
            : t.envMode === "cloud"
              ? "cloud"
              : "local",
        baseBranch: typeof t.baseBranch === "string" ? t.baseBranch : null,
        model:
          typeof t.model === "string" && t.model
            ? t.model
            : typeof t.agentId === "string" && t.agentId && !isAntigravityAgentId(t.agentId)
              ? ""
              : DEFAULT_AGY_MODEL_ID,
        effort: t.effort ?? DEFAULT_AGY_EFFORT,
        ...(t.pinned ? { pinned: true } : {}),
        ...(t.archived ? { archived: true } : {}),
        updatedAt: typeof t.updatedAt === "number" ? t.updatedAt : Date.now(),
        messages: t.messages ?? [],
      }));
  } catch {
    return [];
  }
}

const SYNTHETIC_RESTART_PROMPT_RE =
  /^OpenAgents Desktop restarted while you were in the middle of your previous turn\b/;
const SYNTHETIC_RESTART_STEP_RE = /\(interrupted during:\s*([^)]+)\)/;

function isEmptyAssistantMessage(m: TimelineMessage): boolean {
  if (m.role !== "assistant") return false;
  if (m.text.trim().length > 0) return false;
  if (m.thought && m.thought.trim().length > 0) return false;
  if (m.parts && m.parts.length > 0) return false;
  if (m.toolCalls && m.toolCalls.length > 0) return false;
  if (m.planSteps && m.planSteps.length > 0) return false;
  return true;
}

export type LiveRunLookupEntry =
  | string
  | {
      readonly runId: string;
      readonly conversationId?: string | undefined;
    };

/**
 * Reconciles persisted threads after an app restart/crash:
 * - Any thread whose `threadId` is in `liveRunIds` (still actively running in the main process)
 *   is left `streaming: true` and NOT marked interrupted or queued for auto-resume
 * - Self-heals legacy stuck synthetic restart pairs (a synthetic `"OpenAgents Desktop restarted..."`
 *   user bubble followed by an empty streaming/interrupted/errored assistant bubble) by stripping
 *   the bogus pair and flagging the preceding real assistant message for silent in-place resume
 * - Any message left `streaming: true` without a live run is cleanly marked `interrupted: true`
 * - Any `pending`/`in_progress` tool calls are settled to `failed` (stopping zombie spinners)
 * - Captures the last active tool/step and flags interrupted turns within `AUTO_RESUME_WINDOW_MS`
 *   (24 hours) — including unresumed interrupted tail messages — for seamless silent auto-resume
 */
export function reconcileInterruptedThreads(
  threads: readonly AcpThread[],
  nowMs = Date.now(),
  liveRunIds?: ReadonlySet<string> | ReadonlyMap<string, LiveRunLookupEntry>,
): {
  readonly threads: readonly AcpThread[];
  readonly interruptedThreads: readonly InterruptedThreadInfo[];
} {
  const interruptedThreads: InterruptedThreadInfo[] = [];

  const nextThreads = threads.map((t) => {
    // 1. Live main-process turn: never mark interrupted or auto-resume — rebind runId in place.
    if (liveRunIds?.has(t.id)) {
      const liveEntry = liveRunIds instanceof Map ? liveRunIds.get(t.id) : undefined;
      const liveRunId = typeof liveEntry === "string" ? liveEntry : liveEntry?.runId;
      const liveConversationId =
        typeof liveEntry === "object" && liveEntry ? liveEntry.conversationId : undefined;

      if (!liveRunId && !liveConversationId) {
        return t;
      }

      let rebound = false;
      const reboundMessages = liveRunId
        ? t.messages.map((m, idx) => {
            if (m.runId === liveRunId) {
              rebound = true;
              return m.streaming ? m : { ...m, streaming: true, interrupted: false };
            }
            if (m.streaming && m.role === "assistant") {
              rebound = true;
              return { ...m, runId: liveRunId, streaming: true, interrupted: false };
            }
            if (
              !rebound &&
              idx === t.messages.length - 1 &&
              m.role === "assistant" &&
              m.interrupted
            ) {
              rebound = true;
              return {
                ...m,
                runId: liveRunId,
                streaming: true,
                interrupted: false,
                interruptedReason: undefined,
                interruptedLastStep: undefined,
              };
            }
            return m;
          })
        : t.messages;

      return {
        ...t,
        ...(liveConversationId ? { conversationId: liveConversationId } : {}),
        messages: reboundMessages,
      };
    }

    let threadHadInterrupted = false;
    let capturedLastStep: string | undefined;

    // 2. Self-heal any trailing synthetic restart user bubble + empty assistant bubble pair(s).
    const workingMessages = [...t.messages];
    let healedSyntheticTail = false;
    while (workingMessages.length >= 2) {
      const tail = workingMessages[workingMessages.length - 1]!;
      const prev = workingMessages[workingMessages.length - 2]!;
      if (
        prev.role === "user" &&
        SYNTHETIC_RESTART_PROMPT_RE.test(prev.text.trim()) &&
        isEmptyAssistantMessage(tail)
      ) {
        if (!capturedLastStep) {
          const stepMatch = SYNTHETIC_RESTART_STEP_RE.exec(prev.text);
          if (stepMatch?.[1]?.trim()) {
            capturedLastStep = stepMatch[1].trim();
          }
        }
        workingMessages.pop();
        workingMessages.pop();
        healedSyntheticTail = true;
        threadHadInterrupted = true;
      } else {
        break;
      }
    }

    // If we stripped a bogus synthetic pair, re-mark the preceding real assistant message as interrupted
    // so silent in-place resume picks it up cleanly.
    if (healedSyntheticTail && workingMessages.length > 0) {
      const prevTailIdx = workingMessages.length - 1;
      const prevTail = workingMessages[prevTailIdx]!;
      if (prevTail.role === "assistant" && !prevTail.streaming) {
        if (!capturedLastStep && prevTail.interruptedLastStep) {
          capturedLastStep = prevTail.interruptedLastStep;
        }
        workingMessages[prevTailIdx] = {
          ...prevTail,
          interrupted: true,
          interruptedReason: "Interrupted when OpenAgents restarted",
          interruptedAutoResumed: false,
          ...(capturedLastStep ? { interruptedLastStep: capturedLastStep } : {}),
        };
      }
    }

    const lastMsgIdx = workingMessages.length - 1;

    const nextMessages = workingMessages.map((m, idx) => {
      if (!m.streaming) {
        // Also recover an unresumed interrupted tail assistant message from an earlier restart.
        if (
          idx === lastMsgIdx &&
          m.role === "assistant" &&
          m.interrupted &&
          !m.interruptedAutoResumed
        ) {
          threadHadInterrupted = true;
          if (m.interruptedLastStep) capturedLastStep = m.interruptedLastStep;
        }
        return m.pendingQuestion ? { ...m, pendingQuestion: undefined } : m;
      }
      threadHadInterrupted = true;
      const activeTool = [...(m.toolCalls ?? [])]
        .reverse()
        .find((tc) => tc.status === "in_progress" || tc.status === "pending");
      const lastStep =
        activeTool?.command ||
        activeTool?.target ||
        activeTool?.title ||
        m.focus ||
        m.activity ||
        undefined;
      if (lastStep) capturedLastStep = lastStep;

      const settledToolCalls = m.toolCalls?.map((tc) =>
        tc.status === "in_progress" || tc.status === "pending"
          ? {
              ...tc,
              status: "failed" as const,
              outputPreview: tc.outputPreview || "Interrupted when OpenAgents restarted",
            }
          : tc,
      );

      const settledParts = m.parts?.map((part) =>
        part.kind === "work"
          ? {
              ...part,
              completedAt: part.completedAt ?? nowMs,
              toolCalls: part.toolCalls.map((tc) =>
                tc.status === "in_progress" || tc.status === "pending"
                  ? {
                      ...tc,
                      status: "failed" as const,
                      outputPreview:
                        tc.outputPreview || "Interrupted when OpenAgents restarted",
                    }
                  : tc,
              ),
            }
          : part,
      );

      return {
        ...m,
        streaming: false,
        activity: undefined,
        focus: undefined,
        pendingQuestion: undefined,
        interrupted: true,
        interruptedReason: "Interrupted when OpenAgents restarted",
        ...(lastStep ? { interruptedLastStep: lastStep } : {}),
        ...(settledToolCalls ? { toolCalls: settledToolCalls } : {}),
        ...(settledParts ? { parts: settledParts } : {}),
      };
    });

    if (threadHadInterrupted) {
      interruptedThreads.push({
        threadId: t.id,
        conversationId: t.conversationId,
        lastStep: capturedLastStep,
        updatedAt: t.updatedAt,
        shouldAutoResume: nowMs - t.updatedAt <= AUTO_RESUME_WINDOW_MS,
      });
      return { ...t, messages: nextMessages };
    }
    return { ...t, messages: nextMessages };
  });

  return { threads: nextThreads, interruptedThreads };
}

function seedPartsFromLegacyMessage(
  m: TimelineMessage,
  nowMs: number,
): readonly TimelineMessagePart[] | undefined {
  if (m.parts && m.parts.length > 0) {
    return closeOpenWorkParts(m.parts, nowMs);
  }
  const seeded: TimelineMessagePart[] = [];
  const hasWork =
    Boolean(m.thought && m.thought.trim().length > 0) || Boolean(m.toolCalls && m.toolCalls.length > 0);
  if (hasWork) {
    seeded.push({
      kind: "work",
      id: `work-seed-0-${m.startedAt ?? nowMs}`,
      startedAt: m.startedAt ?? nowMs,
      completedAt: nowMs,
      ...(m.thought ? { thought: m.thought } : {}),
      toolCalls: m.toolCalls ?? [],
    });
  }
  if (m.text.trim().length > 0) {
    seeded.push({
      kind: "text",
      id: `text-seed-${seeded.length}-${m.startedAt ?? nowMs}`,
      text: m.text,
    });
  }
  return seeded.length > 0 ? seeded : undefined;
}

/**
 * Re-opens an existing interrupted (or target) assistant message **in place** for silent resume
 * without injecting any synthetic `role: "user"` bubble into the visible transcript.
 * Preserves all prior `text`, `thought`, `parts`, `toolCalls`, `planSteps`, and `startedAt`.
 */
export function prepareSilentResumeTurn(
  threads: readonly AcpThread[],
  params: {
    readonly threadId: string;
    readonly runId: string;
    readonly targetMessageId?: string | undefined;
    readonly modelLabel?: string | undefined;
  },
): readonly AcpThread[] {
  const nowMs = Date.now();
  return threads.map((t) => {
    if (t.id !== params.threadId) return t;

    let targetIdx = -1;
    if (params.targetMessageId) {
      targetIdx = t.messages.findIndex(
        (m) => m.id === params.targetMessageId && m.role === "assistant",
      );
    }
    if (targetIdx < 0) {
      for (let i = t.messages.length - 1; i >= 0; i -= 1) {
        const m = t.messages[i]!;
        if (m.role === "assistant" && m.interrupted) {
          targetIdx = i;
          break;
        }
      }
    }
    if (targetIdx < 0) {
      for (let i = t.messages.length - 1; i >= 0; i -= 1) {
        if (t.messages[i]!.role === "assistant") {
          targetIdx = i;
          break;
        }
      }
    }

    if (targetIdx < 0) {
      const freshAssistant: TimelineMessage = {
        id: `a-${nowMs}-${Math.random().toString(36).slice(2, 6)}`,
        role: "assistant",
        text: "",
        runId: params.runId,
        streaming: true,
        startedAt: nowMs,
        activity: "Resuming…",
        interruptedAutoResumed: true,
        ...(params.modelLabel ? { modelLabel: params.modelLabel } : {}),
      };
      return {
        ...t,
        updatedAt: nowMs,
        messages: [...t.messages, freshAssistant],
      };
    }

    const nextMessages = t.messages.map((m, idx) => {
      if (idx === targetIdx) {
        const seededParts = seedPartsFromLegacyMessage(m, nowMs);
        return {
          ...m,
          runId: params.runId,
          streaming: true,
          startedAt: m.startedAt ?? nowMs,
          interrupted: false,
          interruptedReason: undefined,
          interruptedLastStep: undefined,
          interruptedAutoResumed: true,
          error: false,
          errorMessage: undefined,
          activity: "Resuming…",
          ...(seededParts ? { parts: seededParts } : {}),
          ...(params.modelLabel && !m.modelLabel ? { modelLabel: params.modelLabel } : {}),
        };
      }
      if (m.interrupted) {
        return {
          ...m,
          interrupted: false,
          interruptedReason: undefined,
          interruptedLastStep: undefined,
          interruptedAutoResumed: true,
        };
      }
      return m;
    });

    return {
      ...t,
      updatedAt: nowMs,
      messages: nextMessages,
    };
  });
}

function findAlreadyPersistedChunkCount(
  persistedFull: string,
  chunks: readonly string[],
): number {
  const persistedCompact = persistedFull.replace(/\s+/g, "");
  if (!persistedCompact || chunks.length === 0) return 0;
  let cumulative = "";
  let matchedCount = 0;
  for (let i = 0; i < chunks.length; i += 1) {
    cumulative += chunks[i]!.replace(/\s+/g, "");
    if (cumulative.length > 0 && persistedCompact.endsWith(cumulative)) {
      matchedCount = i + 1;
    }
  }
  return matchedCount;
}

/**
 * Re-attaches a freshly hydrated renderer to still-running main-process ACP runs,
 * rebinding `activeRunByThread` and replaying any buffered events missed while the window
 * was closed/reloading without duplicating already-persisted prose or thoughts.
 */
export function replayActiveRunEvents(
  state: AcpStreamState,
  liveRuns: readonly ActiveAcpRunSnapshot[],
): AcpStreamState {
  if (liveRuns.length === 0) return state;

  let nextState: AcpStreamState = {
    threads: state.threads,
    activeRunByThread: { ...state.activeRunByThread },
  };

  for (const liveRun of liveRuns) {
    const existingThread = nextState.threads.find((t) => t.id === liveRun.threadId);
    if (!existingThread) continue;

    // Ensure a streaming assistant message bound to `liveRun.runId` exists before replaying events.
    const hasBoundMsg = existingThread.messages.some((m) => m.runId === liveRun.runId);
    if (!hasBoundMsg) {
      nextState = {
        ...nextState,
        threads: prepareSilentResumeTurn(nextState.threads, {
          threadId: liveRun.threadId,
          runId: liveRun.runId,
        }),
      };
    }

    nextState = {
      ...nextState,
      activeRunByThread: {
        ...nextState.activeRunByThread,
        [liveRun.threadId]: liveRun.runId,
      },
    };

    const threadAfterBind = nextState.threads.find((t) => t.id === liveRun.threadId);
    const boundMsg = threadAfterBind?.messages.find((m) => m.runId === liveRun.runId);

    const deltaChunks = liveRun.bufferedEvents
      .filter((e): e is Extract<AgyStreamEvent, { type: "delta" }> => e.type === "delta")
      .map((e) => e.text);
    const thoughtChunks = liveRun.bufferedEvents
      .filter((e): e is Extract<AgyStreamEvent, { type: "thought" }> => e.type === "thought")
      .map((e) => e.text);

    const skipDeltaCount = findAlreadyPersistedChunkCount(boundMsg?.text ?? "", deltaChunks);
    const skipThoughtCount = findAlreadyPersistedChunkCount(boundMsg?.thought ?? "", thoughtChunks);

    let deltaIdx = 0;
    let thoughtIdx = 0;
    for (const ev of liveRun.bufferedEvents) {
      if (ev.type === "delta") {
        const currentIdx = deltaIdx++;
        if (currentIdx < skipDeltaCount) continue;
      } else if (ev.type === "thought") {
        const currentIdx = thoughtIdx++;
        if (currentIdx < skipThoughtCount) continue;
      }
      nextState = applyAgyStreamEvent(nextState, ev);
    }
  }

  return nextState;
}

export function buildResumeInterruptedPrompt(lastStep?: string): string {
  const stepDetail = lastStep ? ` (interrupted during: ${lastStep})` : "";
  return `OpenAgents Desktop restarted while you were in the middle of your previous turn${stepDetail}. Inspect the current workspace state and continue seamlessly from where you left off.`;
}

export function loadSavedProjects(threads: readonly AcpThread[]): ProjectEntry[] {
  const byCwd = new Map<string, ProjectEntry>();
  try {
    const raw = getPlatformBridge()?.readDocumentFileSync(PROJECTS_DOC_PATH);
    if (raw) {
      const parsed = JSON.parse(raw) as unknown;
      if (Array.isArray(parsed)) {
        for (const item of parsed as Array<Partial<ProjectEntry>>) {
          if (item && typeof item.cwd === "string" && item.cwd.trim()) {
            byCwd.set(item.cwd, createProject(item.cwd, Boolean(item.pinned)));
          }
        }
      }
    }
  } catch {
    // Ignore parse error.
  }
  for (const t of threads) {
    if (t.projectCwd && !byCwd.has(t.projectCwd)) {
      byCwd.set(t.projectCwd, createProject(t.projectCwd));
    }
  }
  return Array.from(byCwd.values());
}

export function loadSidebarPrefs(): SidebarPrefs {
  try {
    const raw = getPlatformBridge()?.readDocumentFileSync(SIDEBAR_PREFS_DOC_PATH);
    if (raw) {
      const parsed = JSON.parse(raw) as {
        width?: number;
        collapsed?: boolean;
        customize?: Partial<SidebarCustomizePrefs>;
        highContrast?: boolean;
      };
      const width =
        typeof parsed.width === "number"
          ? Math.max(SIDEBAR_MIN_WIDTH, Math.min(SIDEBAR_MAX_WIDTH, parsed.width))
          : SIDEBAR_DEFAULT_WIDTH;
      const c = parsed.customize ?? {};
      const groupBy: SidebarGroupBy =
        c.groupBy === "status" || c.groupBy === "none" ? c.groupBy : "project";
      const sortBy: SidebarSortBy = c.sortBy === "title" ? "title" : "recent";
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
        },
        highContrast: Boolean(parsed.highContrast),
      };
    }
  } catch {
    // Ignore.
  }
  return {
    width: SIDEBAR_DEFAULT_WIDTH,
    collapsed: false,
    customize: { ...DEFAULT_SIDEBAR_CUSTOMIZE_PREFS },
    highContrast: false,
  };
}

export function persistThreads(threads: readonly AcpThread[]): void {
  try {
    getPlatformBridge()?.writeDocumentFile(THREADS_DOC_PATH, JSON.stringify(threads));
  } catch {
    // Ignore persistence errors in non-persistent preview environments.
  }
}

export function persistProjects(projects: readonly ProjectEntry[]): void {
  try {
    getPlatformBridge()?.writeDocumentFile(PROJECTS_DOC_PATH, JSON.stringify(projects));
  } catch {
    // Ignore.
  }
}

export function persistSidebarPrefs(prefs: SidebarPrefs): void {
  try {
    getPlatformBridge()?.writeDocumentFile(SIDEBAR_PREFS_DOC_PATH, JSON.stringify(prefs));
  } catch {
    // Ignore.
  }
}

export function mergeToolCallUpdate(
  existing: readonly AgyToolCallInfo[] | undefined,
  incoming: AgyToolCallInfo,
): readonly AgyToolCallInfo[] {
  const list = existing ?? [];
  const idx = list.findIndex((c) => c.id === incoming.id);
  if (idx < 0) {
    return [...list, incoming];
  }
  return list.map((c, i) =>
    i === idx
      ? {
          ...c,
          ...incoming,
          outputPreview: incoming.outputPreview ?? c.outputPreview,
          inputPreview: incoming.inputPreview ?? c.inputPreview,
          command: incoming.command ?? c.command,
          target: incoming.target ?? c.target,
        }
      : c,
  );
}

function appendThoughtPart(
  parts: readonly TimelineMessagePart[] | undefined,
  text: string,
  nowMs: number,
): readonly TimelineMessagePart[] {
  const list = parts ?? [];
  const last = list[list.length - 1];
  if (last && last.kind === "work") {
    return [
      ...list.slice(0, -1),
      { ...last, thought: (last.thought ?? "") + text },
    ];
  }
  return [
    ...list,
    {
      kind: "work",
      id: `work-${list.length}-${nowMs}`,
      startedAt: nowMs,
      thought: text,
      toolCalls: [],
    },
  ];
}

function upsertToolCallPart(
  parts: readonly TimelineMessagePart[] | undefined,
  incoming: AgyToolCallInfo,
  nowMs: number,
): readonly TimelineMessagePart[] {
  const list = parts ?? [];
  // Update an existing tool call in-place inside whichever chronological work block owns it.
  const ownerIdx = list.findIndex(
    (p) => p.kind === "work" && p.toolCalls.some((tc) => tc.id === incoming.id),
  );
  if (ownerIdx >= 0) {
    return list.map((p, idx) => {
      if (idx !== ownerIdx || p.kind !== "work") return p;
      const merged = mergeToolCallUpdate(p.toolCalls, incoming);
      const allTerminal = merged.every(
        (tc) => tc.status === "completed" || tc.status === "failed",
      );
      return {
        ...p,
        toolCalls: merged,
        ...(allTerminal ? { completedAt: nowMs } : {}),
      };
    });
  }

  const last = list[list.length - 1];
  if (last && last.kind === "work") {
    const merged = mergeToolCallUpdate(last.toolCalls, incoming);
    const allTerminal = merged.every(
      (tc) => tc.status === "completed" || tc.status === "failed",
    );
    return [
      ...list.slice(0, -1),
      {
        ...last,
        toolCalls: merged,
        ...(allTerminal ? { completedAt: nowMs } : { completedAt: undefined }),
      },
    ];
  }

  const isTerminal = incoming.status === "completed" || incoming.status === "failed";
  return [
    ...list,
    {
      kind: "work",
      id: `work-${list.length}-${nowMs}`,
      startedAt: nowMs,
      ...(isTerminal ? { completedAt: nowMs } : {}),
      toolCalls: [incoming],
    },
  ];
}

function appendTextDeltaPart(
  parts: readonly TimelineMessagePart[] | undefined,
  delta: string,
  nowMs: number,
  options?: { readonly runId?: string | undefined; readonly separateFromPriorRun?: boolean | undefined },
): { readonly parts: readonly TimelineMessagePart[]; readonly startedNewTextBlock: boolean } {
  const list = parts ?? [];
  const last = list[list.length - 1];
  const runPrefix = options?.runId ? `text-${options.runId}-` : "text-";
  const shouldStartFreshBlockForResumedRun =
    Boolean(options?.separateFromPriorRun && options?.runId) &&
    last?.kind === "text" &&
    !last.id.startsWith(runPrefix);

  if (last && last.kind === "text" && !shouldStartFreshBlockForResumedRun) {
    return {
      parts: [...list.slice(0, -1), { ...last, text: last.text + delta }],
      startedNewTextBlock: false,
    };
  }
  // Ignore pure whitespace deltas right after a work block until real prose arrives.
  const trimmedLeading = delta.replace(/^\n+/, "");
  if (trimmedLeading.trim().length === 0) {
    return { parts: list, startedNewTextBlock: false };
  }
  const closedPrev =
    last && last.kind === "work" && !last.completedAt
      ? [...list.slice(0, -1), { ...last, completedAt: nowMs }]
      : list;
  return {
    parts: [
      ...closedPrev,
      {
        kind: "text",
        id: `${runPrefix}${closedPrev.length}-${nowMs}`,
        text: trimmedLeading,
      },
    ],
    startedNewTextBlock: true,
  };
}

function closeOpenWorkParts(
  parts: readonly TimelineMessagePart[] | undefined,
  nowMs: number,
): readonly TimelineMessagePart[] | undefined {
  if (!parts || parts.length === 0) return parts;
  return parts.map((p) =>
    p.kind === "work" && !p.completedAt ? { ...p, completedAt: nowMs } : p,
  );
}

/**
 * Pure deterministic reducer applying a single live `AgyStreamEvent` across
 * shared ACP threads and active runs (identical on Desktop & Mobile).
 */
export function applyAgyStreamEvent(
  state: AcpStreamState,
  ev: AgyStreamEvent,
): AcpStreamState {
  if (ev.type === "init") {
    const nowMs = Date.now();
    return {
      ...state,
      threads: state.threads.map((t) =>
        t.id === ev.threadId
          ? {
              ...t,
              conversationId: ev.conversationId,
              projectCwd: t.projectCwd || ev.cwd || t.projectCwd,
              updatedAt: nowMs,
              messages: t.messages.map((m) =>
                m.runId === ev.runId &&
                (m.activity === "Starting turn…" ||
                  m.activity === "Resuming…" ||
                  m.activity === "Connecting…" ||
                  m.activity === "Resuming session…")
                  ? { ...m, activity: "Thinking…" }
                  : m,
              ),
            }
          : t,
      ),
    };
  }

  if (ev.type === "delta") {
    const nowMs = Date.now();
    return {
      ...state,
      threads: state.threads.map((t) => {
        if (t.id !== ev.threadId) return t;
        const hasTarget = t.messages.some((m) => m.runId === ev.runId);
        if (!hasTarget) {
          return {
            ...t,
            updatedAt: nowMs,
            messages: [
              ...t.messages,
              {
                id: `m-ext-${ev.runId}`,
                role: "assistant" as const,
                runId: ev.runId,
                text: ev.text,
                streaming: true,
                parts: [
                  {
                    kind: "text" as const,
                    id: `text-${ev.runId}-0-${nowMs}`,
                    text: ev.text,
                  },
                ],
                createdAt: nowMs,
              },
            ],
          };
        }
        return {
          ...t,
          updatedAt: nowMs,
          messages: t.messages.map((m) => {
            if (m.runId !== ev.runId) return m;
            const baseParts =
              m.parts && m.parts.length > 0 ? m.parts : seedPartsFromLegacyMessage(m, nowMs);
            const { parts, startedNewTextBlock } = appendTextDeltaPart(
              baseParts,
              ev.text,
              nowMs,
              {
                runId: ev.runId,
                separateFromPriorRun: Boolean(m.interruptedAutoResumed),
              },
            );
            const sep =
              startedNewTextBlock && m.text.trim().length > 0 && !m.text.endsWith("\n\n")
                ? "\n\n"
                : "";
            return {
              ...m,
              text: m.text + sep + (startedNewTextBlock ? ev.text.replace(/^\n+/, "") : ev.text),
              parts,
              activity: undefined,
            };
          }),
        };
      }),
    };
  }

  if (ev.type === "thought") {
    const nowMs = Date.now();
    return {
      ...state,
      threads: state.threads.map((t) =>
        t.id === ev.threadId
          ? {
              ...t,
              messages: t.messages.map((m) =>
                m.runId === ev.runId
                  ? {
                      ...m,
                      thought: (m.thought ?? "") + ev.text,
                      parts: appendThoughtPart(m.parts, ev.text, nowMs),
                    }
                  : m,
              ),
            }
          : t,
      ),
    };
  }

  if (ev.type === "tool_call") {
    const nowMs = Date.now();
    return {
      ...state,
      threads: state.threads.map((t) =>
        t.id === ev.threadId
          ? {
              ...t,
              messages: t.messages.map((m) =>
                m.runId === ev.runId
                  ? {
                      ...m,
                      toolCalls: mergeToolCallUpdate(m.toolCalls, ev.toolCall),
                      parts: upsertToolCallPart(m.parts, ev.toolCall, nowMs),
                      activity:
                        ev.toolCall.status === "completed" || ev.toolCall.status === "failed"
                          ? undefined
                          : ev.toolCall.title,
                    }
                  : m,
              ),
            }
          : t,
      ),
    };
  }

  if (ev.type === "plan") {
    return {
      ...state,
      threads: state.threads.map((t) =>
        t.id === ev.threadId
          ? {
              ...t,
              updatedAt: Date.now(),
              messages: t.messages.map((m) =>
                m.runId === ev.runId ? { ...m, planSteps: ev.steps } : m,
              ),
            }
          : t,
      ),
    };
  }

  if (ev.type === "question") {
    return {
      ...state,
      threads: state.threads.map((t) =>
        t.id === ev.threadId
          ? {
              ...t,
              updatedAt: Date.now(),
              messages: t.messages.map((m) =>
                m.runId === ev.runId
                  ? { ...m, pendingQuestion: ev.question, activity: "Waiting for your answer…" }
                  : m,
              ),
            }
          : t,
      ),
    };
  }

  if (ev.type === "question_resolved") {
    return {
      ...state,
      threads: state.threads.map((t) =>
        t.id === ev.threadId
          ? {
              ...t,
              messages: t.messages.map((m) =>
                m.runId === ev.runId && m.pendingQuestion?.requestId === ev.requestId
                  ? { ...m, pendingQuestion: undefined, activity: undefined }
                  : m,
              ),
            }
          : t,
      ),
    };
  }

  if (ev.type === "title") {
    return {
      ...state,
      threads: state.threads.map((t) =>
        t.id === ev.threadId && t.id !== "autopilot-main" && ev.title.trim()
          ? { ...t, title: ev.title.trim() }
          : t,
      ),
    };
  }

  if (ev.type === "activity") {
    return {
      ...state,
      threads: state.threads.map((t) =>
        t.id === ev.threadId
          ? {
              ...t,
              messages: t.messages.map((m) =>
                m.runId === ev.runId
                  ? ev.stepType === "focus"
                    ? { ...m, focus: ev.label, activity: ev.label }
                    : { ...m, activity: ev.label }
                  : m,
              ),
            }
          : t,
      ),
    };
  }

  if (ev.type === "result") {
    const nowMs = Date.now();
    return {
      ...state,
      threads: state.threads.map((t) =>
        t.id === ev.threadId
          ? {
              ...t,
              conversationId: ev.conversationId ?? t.conversationId,
              updatedAt: nowMs,
              messages: t.messages.map((m) => {
                if (m.runId !== ev.runId) return m;
                const baseParts =
                  m.parts && m.parts.length > 0 ? m.parts : seedPartsFromLegacyMessage(m, nowMs);
                const closedParts = closeOpenWorkParts(baseParts, nowMs);

                const rawResponse = ev.response ?? "";
                const respCompact = rawResponse.replace(/\s+/g, "");
                const existingCompact = m.text.replace(/\s+/g, "");

                let nextText = m.text;
                let appendedUnstreamedResponse = false;
                if (respCompact.length > 0) {
                  if (!existingCompact) {
                    nextText = rawResponse;
                    appendedUnstreamedResponse = true;
                  } else if (!existingCompact.endsWith(respCompact)) {
                    const sep = m.text.endsWith("\n\n") ? "" : "\n\n";
                    nextText = m.text + sep + rawResponse.replace(/^\n+/, "");
                    appendedUnstreamedResponse = true;
                  }
                }

                const hasTextPart = closedParts?.some((p) => p.kind === "text") ?? false;
                const nextParts = appendedUnstreamedResponse
                  ? [
                      ...(closedParts ?? []),
                      {
                        kind: "text" as const,
                        id: `text-${ev.runId}-${(closedParts ?? []).length}-${nowMs}`,
                        text: existingCompact ? rawResponse.replace(/^\n+/, "") : rawResponse,
                      },
                    ]
                  : !hasTextPart && nextText.trim().length > 0
                    ? [
                        ...(closedParts ?? []),
                        {
                          kind: "text" as const,
                          id: `text-${ev.runId}-${(closedParts ?? []).length}-${nowMs}`,
                          text: nextText,
                        },
                      ]
                    : closedParts;

                return {
                  ...m,
                  text: nextText,
                  parts: nextParts,
                  durationSeconds: ev.durationSeconds ?? m.durationSeconds,
                  activity: undefined,
                  focus: undefined,
                };
              }),
            }
          : t,
      ),
    };
  }

  if (ev.type === "error") {
    const nowMs = Date.now();
    return {
      ...state,
      threads: state.threads.map((t) =>
        t.id === ev.threadId
          ? {
              ...t,
              updatedAt: nowMs,
              messages: t.messages.map((m) => {
                if (m.runId !== ev.runId) return m;
                const settledToolCalls = m.toolCalls?.map((tc) =>
                  tc.status === "in_progress" || tc.status === "pending"
                    ? { ...tc, status: "failed" as const }
                    : tc,
                );
                const settledParts = closeOpenWorkParts(m.parts, nowMs)?.map((part) =>
                  part.kind === "work"
                    ? {
                        ...part,
                        toolCalls: part.toolCalls.map((tc) =>
                          tc.status === "in_progress" || tc.status === "pending"
                            ? { ...tc, status: "failed" as const }
                            : tc,
                        ),
                      }
                    : part,
                );
                return {
                  ...m,
                  text: m.text || ev.message,
                  error: true,
                  errorMessage: ev.message,
                  streaming: false,
                  activity: undefined,
                  focus: undefined,
                  pendingQuestion: undefined,
                  ...(settledToolCalls ? { toolCalls: settledToolCalls } : {}),
                  ...(settledParts ? { parts: settledParts } : {}),
                };
              }),
            }
          : t,
      ),
    };
  }

  // `done`
  const nowMs = Date.now();
  const nextActiveRuns = { ...state.activeRunByThread };
  if (nextActiveRuns[ev.threadId] === ev.runId) {
    delete nextActiveRuns[ev.threadId];
  }
  const doneToolStatus: AgyToolCallInfo["status"] = ev.cancelled
    ? "cancelled"
    : ev.exitCode && ev.exitCode !== 0
      ? "failed"
      : "completed";
  return {
    activeRunByThread: nextActiveRuns,
    threads: state.threads.map((t) =>
      t.id === ev.threadId
        ? {
            ...t,
            updatedAt: nowMs,
            messages: t.messages.map((m) => {
              if (m.runId !== ev.runId) return m;
              const settledToolCalls = m.toolCalls?.map((tc) =>
                tc.status === "in_progress" || tc.status === "pending"
                  ? { ...tc, status: doneToolStatus }
                  : tc,
              );
              const settledParts = closeOpenWorkParts(m.parts, nowMs)?.map((part) =>
                part.kind === "work"
                  ? {
                      ...part,
                      toolCalls: part.toolCalls.map((tc) =>
                        tc.status === "in_progress" || tc.status === "pending"
                          ? { ...tc, status: doneToolStatus }
                          : tc,
                      ),
                    }
                  : part,
              );
              return {
                ...m,
                streaming: false,
                activity: undefined,
                focus: undefined,
                pendingQuestion: undefined,
                ...(settledToolCalls ? { toolCalls: settledToolCalls } : {}),
                ...(settledParts ? { parts: settledParts } : {}),
                text:
                  m.text ||
                  (ev.cancelled
                    ? "(Stopped)"
                    : ev.exitCode && ev.exitCode !== 0
                      ? `Agent exited with code ${ev.exitCode}`
                      : ""),
              };
            }),
          }
        : t,
    ),
  };
}

export function appendOptimisticTurn(
  threads: readonly AcpThread[],
  params: {
    readonly threadId: string;
    readonly runId: string;
    readonly prompt: string;
    readonly modelLabel: string;
    readonly worktreePath?: string | null;
    readonly baseBranch?: string | null;
    readonly projectCwd?: string;
    readonly attachments?: readonly AgyPromptAttachment[];
  },
): readonly AcpThread[] {
  const userMsg: TimelineMessage = {
    id: `u-${Date.now()}`,
    role: "user",
    text: params.prompt,
    ...(params.attachments && params.attachments.length > 0
      ? { attachments: params.attachments }
      : {}),
  };
  const assistantMsg: TimelineMessage = {
    id: `a-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    role: "assistant",
    text: "",
    runId: params.runId,
    streaming: true,
    startedAt: Date.now(),
    activity: "Starting turn…",
    modelLabel: params.modelLabel,
  };

  return threads.map((t) => {
    if (t.id !== params.threadId) return t;
    const isFirst = t.messages.length === 0;
    return {
      ...t,
      title: isFirst ? deriveThreadTitle(params.prompt) : t.title,
      projectCwd: params.projectCwd || t.projectCwd,
      worktreePath: params.worktreePath !== undefined ? params.worktreePath : t.worktreePath,
      baseBranch: params.baseBranch !== undefined ? params.baseBranch : t.baseBranch,
      updatedAt: Date.now(),
      messages: [...t.messages, userMsg, assistantMsg],
    };
  });
}

export function removeThreadFromList(
  threads: readonly AcpThread[],
  activeThreadId: string,
  threadIdToRemove: string,
  fallbackProjectCwd: string,
): { readonly threads: readonly AcpThread[]; readonly activeThreadId: string } {
  const remaining = threads.filter((t) => t.id !== threadIdToRemove);
  if (remaining.length === 0) {
    const fresh = createThread(fallbackProjectCwd);
    return { threads: [fresh], activeThreadId: fresh.id };
  }
  const nextActiveId = activeThreadId === threadIdToRemove ? remaining[0]!.id : activeThreadId;
  return { threads: remaining, activeThreadId: nextActiveId };
}

function isUndeliveredErrorAssistant(msg: TimelineMessage | undefined): boolean {
  if (!msg || msg.role !== "assistant" || !msg.error) return false;
  if (msg.thought && msg.thought.trim().length > 0) return false;
  if (msg.toolCalls && msg.toolCalls.length > 0) return false;
  if (msg.durationSeconds !== undefined && msg.durationSeconds > 0) return false;
  return true;
}

/**
 * Builds the effective prompt + attachments to send over ACP, preserving context from
 * earlier unsent/failed messages in the thread:
 * 1. If the thread has no server `conversationId` yet (e.g., Turn 1 failed with `Failed to fetch`
 *    before a backend session was created), replays all prior user turns (text + attachments)
 *    alongside any non-errored assistant context before the new follow-up prompt.
 * 2. If a `conversationId` already exists, checks for consecutive trailing failed-delivery turns
 *    (user message followed by an undelivered transport/launch error) and replays those unsent
 *    user prompt(s) + attachments right before the follow-up.
 */
export function buildEffectiveTurnPayload(
  thread: Pick<AcpThread, "conversationId" | "messages">,
  nextPrompt: string,
  nextAttachments: readonly AgyPromptAttachment[] = [],
): { readonly prompt: string; readonly attachments: readonly AgyPromptAttachment[] } {
  const msgs = thread.messages;
  if (msgs.length === 0) {
    return { prompt: nextPrompt, attachments: nextAttachments };
  }

  // Case 1: Backend session was never initialized yet — replay full unsent history.
  if (!thread.conversationId) {
    const historyBlocks: string[] = [];
    const carriedAttachments: AgyPromptAttachment[] = [];

    for (const m of msgs) {
      if (m.role === "user") {
        if (m.attachments && m.attachments.length > 0) {
          carriedAttachments.push(...m.attachments);
        }
        const trimmed = m.text.trim();
        if (trimmed) {
          historyBlocks.push(`User: ${trimmed}`);
        }
      } else if (m.role === "assistant" && !m.error && m.text.trim().length > 0) {
        historyBlocks.push(`Assistant: ${m.text.trim()}`);
      }
    }

    if (historyBlocks.length === 0 && carriedAttachments.length === 0) {
      return { prompt: nextPrompt, attachments: nextAttachments };
    }

    const combinedPrompt = [
      "Earlier message(s) in this conversation that were not yet delivered to the session:",
      historyBlocks.join("\n\n"),
      "Latest user message:",
      nextPrompt,
    ]
      .filter(Boolean)
      .join("\n\n");

    return {
      prompt: combinedPrompt,
      attachments: [...carriedAttachments, ...nextAttachments],
    };
  }

  // Case 2: Backend session exists, but the immediately preceding turn(s) failed before delivery.
  const undeliveredUsers: TimelineMessage[] = [];
  let cursor = msgs.length - 1;
  while (cursor >= 1) {
    const maybeAssistant = msgs[cursor];
    const maybeUser = msgs[cursor - 1];
    if (maybeUser?.role === "user" && isUndeliveredErrorAssistant(maybeAssistant)) {
      undeliveredUsers.unshift(maybeUser);
      cursor -= 2;
    } else {
      break;
    }
  }

  if (undeliveredUsers.length === 0) {
    return { prompt: nextPrompt, attachments: nextAttachments };
  }

  const carriedAttachments: AgyPromptAttachment[] = [];
  const priorTexts: string[] = [];
  for (const u of undeliveredUsers) {
    if (u.attachments && u.attachments.length > 0) {
      carriedAttachments.push(...u.attachments);
    }
    if (u.text.trim()) {
      priorTexts.push(u.text.trim());
    }
  }

  const combinedPrompt = [
    "Previous message(s) in this thread that failed to deliver before reaching you:",
    priorTexts.join("\n\n"),
    "Latest user message:",
    nextPrompt,
  ]
    .filter(Boolean)
    .join("\n\n");

  return {
    prompt: combinedPrompt,
    attachments: [...carriedAttachments, ...nextAttachments],
  };
}
