import fs from "node:fs";
import type { ServerResponse } from "node:http";
import type { AgyStreamEvent } from "@openagentsinc/app-contracts";
import { isAntigravityAgentId } from "@openagentsinc/shared/agyModels";
import type { DesktopSessionDb } from "../sessionDb.ts";
import { normalizeEffort } from "./httpHelpers.ts";
import { writeJson0600 } from "./networkAndCrypto.ts";
import {
  type BridgeSessionEventRecord,
  type BridgeSessionRecord,
  MAX_SESSION_EVENTS,
} from "./types.ts";

export function loadPersistedBridgeSessions(options: {
  readonly sessions: Map<string, BridgeSessionRecord>;
  readonly sessionDb?: DesktopSessionDb;
  readonly sessionsFilePath?: string;
}): void {
  const { sessions, sessionDb, sessionsFilePath } = options;
  const hydrate = (rec: BridgeSessionRecord): void => {
    if (!rec?.id) return;
    sessions.set(rec.id, {
      ...rec,
      status: "idle",
      activeRunId: undefined,
      events: Array.isArray(rec.events) ? rec.events.slice(-MAX_SESSION_EVENTS) : [],
      nextSeq: typeof rec.nextSeq === "number" ? rec.nextSeq : (rec.events?.length ?? 0) + 1,
    });
  };

  if (sessionDb) {
    for (const row of sessionDb.listBridgeSessions()) {
      try {
        hydrate(JSON.parse(row.json) as BridgeSessionRecord);
      } catch {
        // Ignore corrupt session row.
      }
    }
    return;
  }
  if (!sessionsFilePath || !fs.existsSync(sessionsFilePath)) return;
  try {
    const parsed = JSON.parse(fs.readFileSync(sessionsFilePath, "utf8")) as BridgeSessionRecord[];
    if (Array.isArray(parsed)) {
      for (const rec of parsed) hydrate(rec);
    }
  } catch {
    // Ignore corrupt persisted sessions.
  }
}

export function savePersistedBridgeSessions(options: {
  readonly sessions: Map<string, BridgeSessionRecord>;
  readonly sessionDb?: DesktopSessionDb;
  readonly sessionsFilePath?: string;
}): void {
  const { sessions, sessionDb, sessionsFilePath } = options;
  if (sessionDb) {
    const now = Date.now();
    for (const rec of sessions.values()) {
      sessionDb.upsertBridgeSession(rec.id, JSON.stringify(rec), now);
    }
    return;
  }
  if (!sessionsFilePath) return;
  writeJson0600(sessionsFilePath, Array.from(sessions.values()));
}

export function inferAgentIdFromModel(model?: string, explicitAgentId?: string): string {
  if (typeof explicitAgentId === "string" && explicitAgentId.trim().length > 0) {
    return explicitAgentId.trim();
  }
  const normalized = (model ?? "").trim().toLowerCase();
  if (normalized.startsWith("psionic/") || normalized.startsWith("local/")) {
    return "psionic";
  }
  if (normalized.startsWith("opencode/")) {
    return "opencode";
  }
  return "antigravity";
}

export function toBridgeSessionSummary(rec: BridgeSessionRecord) {
  return {
    id: rec.id,
    title: rec.title,
    cwd: rec.cwd,
    agentId: rec.agentId ?? "antigravity",
    model: rec.model,
    status: rec.status,
    createdAt: rec.createdAt,
    updatedAt: rec.updatedAt,
    turnCount: rec.turnCount,
    turns: rec.turnCount,
    permissionMode: rec.permissionMode,
    reasoningEffort: rec.reasoningEffort,
  };
}

interface PersistedDesktopToolCall {
  readonly id?: string;
  readonly name?: string;
  readonly title?: string;
  readonly status?: string;
  readonly command?: string;
  readonly target?: string;
  readonly inputPreview?: string;
  readonly outputPreview?: string;
}

interface PersistedDesktopMessage {
  readonly role?: string;
  readonly text?: string;
  readonly thought?: string;
  readonly streaming?: boolean;
  readonly error?: boolean;
  readonly errorMessage?: string;
  readonly toolCalls?: readonly PersistedDesktopToolCall[];
  readonly planSteps?: readonly unknown[];
}

interface PersistedDesktopThread {
  readonly id?: string;
  readonly title?: string;
  readonly projectCwd?: string;
  readonly worktreePath?: string | null;
  readonly agentId?: string;
  readonly model?: string;
  readonly effort?: string;
  readonly conversationId?: string;
  readonly updatedAt?: number;
  readonly archived?: boolean;
  readonly messages?: readonly PersistedDesktopMessage[];
}

function synthesizeEventsFromDesktopThread(
  sessionId: string,
  messages: readonly PersistedDesktopMessage[],
  baseIso: string,
): readonly BridgeSessionEventRecord[] {
  const events: BridgeSessionEventRecord[] = [];
  let seq = 1;
  let turnNumber = 0;
  const push = (partial: Omit<BridgeSessionEventRecord, "seq" | "sessionID" | "timestamp">) => {
    events.push({
      ...partial,
      seq: seq++,
      sessionID: sessionId,
      timestamp: baseIso,
    });
  };

  for (const msg of messages) {
    if (!msg || typeof msg !== "object") continue;
    if (msg.role === "user") {
      turnNumber += 1;
      push({
        type: "turn_start",
        turnNumber,
        prompt: typeof msg.text === "string" ? msg.text : "",
      });
      continue;
    }
    if (msg.role !== "assistant") continue;
    const activeTurn = Math.max(1, turnNumber);
    if (typeof msg.thought === "string" && msg.thought.trim()) {
      push({
        type: "turn_event",
        turnNumber: activeTurn,
        event: { _tag: "ThoughtDelta", text: msg.thought },
      });
    }
    if (Array.isArray(msg.planSteps) && msg.planSteps.length > 0) {
      push({
        type: "turn_event",
        turnNumber: activeTurn,
        event: { _tag: "PlanUpdate", steps: msg.planSteps },
      });
    }
    if (Array.isArray(msg.toolCalls)) {
      for (let i = 0; i < msg.toolCalls.length; i++) {
        const tc = msg.toolCalls[i];
        if (!tc) continue;
        const tcId = tc.id || `tc-${activeTurn}-${i}`;
        const tcName = tc.name || tc.title || "tool";
        push({
          type: "turn_event",
          turnNumber: activeTurn,
          event: {
            _tag: "ToolCallStart",
            id: tcId,
            name: tcName,
            rawArgs: tc.command ?? tc.inputPreview ?? tc.target ?? "",
          },
        });
        if (tc.status !== "pending" && tc.status !== "in_progress") {
          push({
            type: "turn_event",
            turnNumber: activeTurn,
            event: {
              _tag: "ToolCallResult",
              id: tcId,
              name: tcName,
              ok: tc.status === "completed",
              preview: tc.outputPreview ?? tc.title ?? tcName,
            },
          });
        }
      }
    }
    if (typeof msg.text === "string" && msg.text.length > 0) {
      push({
        type: "turn_event",
        turnNumber: activeTurn,
        event: { _tag: "TextDelta", text: msg.text },
      });
    }
    if (msg.error && (msg.errorMessage || msg.text)) {
      push({
        type: "turn_error",
        turnNumber: activeTurn,
        error: msg.errorMessage || msg.text || "Turn failed",
      });
    } else if (!msg.streaming) {
      push({
        type: "turn_event",
        turnNumber: activeTurn,
        event: { _tag: "Done" },
      });
      push({
        type: "turn_complete",
        turnNumber: activeTurn,
      });
    }
  }

  return events.slice(-MAX_SESSION_EVENTS);
}

function desktopThreadToBridgeSession(
  thread: PersistedDesktopThread,
  defaultCwd: string,
  existing?: BridgeSessionRecord,
): BridgeSessionRecord | null {
  const id = typeof thread.id === "string" ? thread.id.trim() : "";
  if (!id) return null;
  const messages = Array.isArray(thread.messages) ? thread.messages : [];
  if (messages.length === 0 && !existing) return null;

  const updatedMs =
    typeof thread.updatedAt === "number" && Number.isFinite(thread.updatedAt)
      ? thread.updatedAt
      : Date.now();
  const threadIso = new Date(updatedMs).toISOString();
  const existingUpdatedMs = existing ? Date.parse(existing.updatedAt) : 0;
  const bestUpdatedIso =
    existing && Number.isFinite(existingUpdatedMs) && existingUpdatedMs > updatedMs
      ? existing.updatedAt
      : threadIso;

  const userTurns = messages.filter((m) => m?.role === "user").length;
  const lastMsg = messages[messages.length - 1];
  const title =
    id === "autopilot-main"
      ? "Autopilot"
      : (typeof thread.title === "string" && thread.title.trim()) ||
        existing?.title ||
        "Untitled chat";
  const cwd =
    (typeof thread.worktreePath === "string" && thread.worktreePath.trim()) ||
    (typeof thread.projectCwd === "string" && thread.projectCwd.trim()) ||
    existing?.cwd ||
    defaultCwd;
  const explicitModel =
    (typeof thread.model === "string" && thread.model.trim()) || existing?.model || "";
  const agentId = inferAgentIdFromModel(
    explicitModel,
    (typeof thread.agentId === "string" && thread.agentId.trim()) || existing?.agentId,
  );
  const model = explicitModel || (isAntigravityAgentId(agentId) ? "google/gemini-4-neon" : "");
  const reasoningEffort = normalizeEffort(
    (typeof thread.effort === "string" && thread.effort.trim()) ||
      existing?.reasoningEffort ||
      "medium",
  );

  // Prefer live in-memory bridge events when actively running via bridge, when Desktop's
  // SQLite thread has no messages yet, or when bridge events are strictly newer.
  const synthesized = synthesizeEventsFromDesktopThread(id, messages, threadIso);
  const useExistingEvents = Boolean(
    existing &&
      existing.events.length > 0 &&
      (existing.status === "running" ||
        synthesized.length === 0 ||
        existingUpdatedMs > updatedMs),
  );
  const events = useExistingEvents ? existing!.events : [...synthesized];

  return {
    id,
    title,
    cwd,
    agentId,
    model,
    status: existing?.status === "running" || lastMsg?.streaming ? "running" : "idle",
    createdAt: existing?.createdAt ?? threadIso,
    updatedAt: bestUpdatedIso,
    turnCount: Math.max(userTurns, existing?.turnCount ?? 0),
    permissionMode: existing?.permissionMode ?? "bypassPermissions",
    reasoningEffort,
    conversationId: thread.conversationId || existing?.conversationId,
    activeRunId: existing?.activeRunId,
    archived: Boolean(thread.archived || existing?.archived),
    nextSeq: events.length > 0 ? events[events.length - 1]!.seq + 1 : 1,
    events,
  };
}

function readPersistedDesktopThreads(sessionDb?: DesktopSessionDb): readonly PersistedDesktopThread[] {
  if (!sessionDb) return [];
  try {
    const { threadsJson } = sessionDb.loadWorkspaceState();
    if (!threadsJson) return [];
    const parsed = JSON.parse(threadsJson) as unknown;
    return Array.isArray(parsed) ? (parsed as PersistedDesktopThread[]) : [];
  } catch {
    return [];
  }
}

/**
 * Unifies Desktop's canonical SQLite threads (`workspace_kv.threads_json`) with live
 * bridge sessions so paired Mobile clients always see the exact Desktop chat list & titles.
 */
export function listUnifiedBridgeSessions(options: {
  readonly sessions: ReadonlyMap<string, BridgeSessionRecord>;
  readonly sessionDb?: DesktopSessionDb;
  readonly defaultCwd: string;
}): readonly BridgeSessionRecord[] {
  const merged = new Map<string, BridgeSessionRecord>();
  for (const [id, rec] of options.sessions.entries()) {
    merged.set(id, rec);
  }
  for (const thread of readPersistedDesktopThreads(options.sessionDb)) {
    const id = typeof thread?.id === "string" ? thread.id.trim() : "";
    if (!id) continue;
    const unified = desktopThreadToBridgeSession(thread, options.defaultCwd, merged.get(id));
    if (unified) {
      merged.set(id, unified);
    }
  }
  return Array.from(merged.values());
}

/**
 * Resolves a single session by ID across live bridge sessions and Desktop's canonical SQLite threads.
 */
export function resolveUnifiedBridgeSession(options: {
  readonly sessionId: string;
  readonly sessions: ReadonlyMap<string, BridgeSessionRecord>;
  readonly sessionDb?: DesktopSessionDb;
  readonly defaultCwd: string;
}): BridgeSessionRecord | null {
  const existing = options.sessions.get(options.sessionId);
  const desktopThread = readPersistedDesktopThreads(options.sessionDb).find(
    (t) => typeof t?.id === "string" && t.id.trim() === options.sessionId,
  );
  if (desktopThread) {
    return desktopThreadToBridgeSession(desktopThread, options.defaultCwd, existing);
  }
  return existing ?? null;
}

export function appendBridgeSessionEvent(
  session: BridgeSessionRecord,
  sessionSseClients: Map<string, Set<ServerResponse>>,
  partial: Omit<BridgeSessionEventRecord, "seq" | "sessionID" | "timestamp">,
): BridgeSessionEventRecord {
  const record: BridgeSessionEventRecord = {
    ...partial,
    seq: session.nextSeq++,
    sessionID: session.id,
    timestamp: new Date().toISOString(),
  };
  session.events.push(record);
  if (session.events.length > MAX_SESSION_EVENTS) {
    session.events.splice(0, session.events.length - MAX_SESSION_EVENTS);
  }
  session.updatedAt = record.timestamp;

  const frame = `id: ${record.seq}\nevent: ${record.type}\ndata: ${JSON.stringify(record)}\n\n`;
  const listeners = sessionSseClients.get(session.id);
  if (listeners) {
    for (const client of listeners) {
      try {
        client.write(frame);
      } catch {
        listeners.delete(client);
      }
    }
  }
  return record;
}

export function mirrorAgyEventToBridgeSession(
  ev: AgyStreamEvent,
  deps: {
    readonly runToSession: Map<string, { readonly sessionId: string; readonly turnNumber: number }>;
    readonly sessions: Map<string, BridgeSessionRecord>;
    readonly appendEvent: (
      session: BridgeSessionRecord,
      partial: Omit<BridgeSessionEventRecord, "seq" | "sessionID" | "timestamp">,
    ) => BridgeSessionEventRecord;
    readonly saveSessions: () => void;
  },
): void {
  const mapped = deps.runToSession.get(ev.runId);
  if (!mapped) return;
  const session = deps.sessions.get(mapped.sessionId);
  if (!session) return;

  if (ev.type === "init" && ev.conversationId) {
    session.conversationId = ev.conversationId;
  } else if (ev.type === "title" && ev.title.trim() && session.id !== "autopilot-main") {
    session.title = ev.title.trim();
  } else if (ev.type === "delta" && ev.text) {
    deps.appendEvent(session, {
      type: "turn_event",
      turnNumber: mapped.turnNumber,
      event: { _tag: "TextDelta", text: ev.text },
    });
  } else if (ev.type === "thought" && ev.text) {
    deps.appendEvent(session, {
      type: "turn_event",
      turnNumber: mapped.turnNumber,
      event: { _tag: "ThoughtDelta", text: ev.text },
    });
  } else if (ev.type === "plan") {
    deps.appendEvent(session, {
      type: "turn_event",
      turnNumber: mapped.turnNumber,
      event: { _tag: "PlanUpdate", steps: ev.steps },
    });
  } else if (ev.type === "tool_call") {
    const tc = ev.toolCall;
    if (tc.status === "pending" || tc.status === "in_progress") {
      deps.appendEvent(session, {
        type: "turn_event",
        turnNumber: mapped.turnNumber,
        event: {
          _tag: "ToolCallStart",
          id: tc.id,
          name: tc.name || tc.title,
          rawArgs: tc.command ?? tc.inputPreview ?? tc.target ?? "",
        },
      });
    } else {
      deps.appendEvent(session, {
        type: "turn_event",
        turnNumber: mapped.turnNumber,
        event: {
          _tag: "ToolCallResult",
          id: tc.id,
          name: tc.name || tc.title,
          ok: tc.status === "completed",
          preview: tc.outputPreview ?? tc.title,
        },
      });
    }
  } else if (ev.type === "error") {
    deps.appendEvent(session, {
      type: "turn_error",
      turnNumber: mapped.turnNumber,
      error: ev.message,
    });
  } else if (ev.type === "done") {
    if (!session.activeRunId || session.activeRunId === ev.runId) {
      session.status = "idle";
      session.activeRunId = undefined;
    }
    if (ev.cancelled) {
      deps.appendEvent(session, {
        type: "turn_aborted",
        turnNumber: mapped.turnNumber,
      });
    } else {
      deps.appendEvent(session, {
        type: "turn_event",
        turnNumber: mapped.turnNumber,
        event: { _tag: "Done" },
      });
      deps.appendEvent(session, {
        type: "turn_complete",
        turnNumber: mapped.turnNumber,
      });
    }
    deps.runToSession.delete(ev.runId);
    deps.saveSessions();
  }
}
