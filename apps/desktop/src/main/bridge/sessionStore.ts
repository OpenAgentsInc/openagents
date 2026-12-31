import fs from "node:fs";
import type { ServerResponse } from "node:http";
import type { AgyStreamEvent } from "@openagentsinc/app-contracts";
import type { DesktopSessionDb } from "../sessionDb.ts";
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

export function toBridgeSessionSummary(rec: BridgeSessionRecord) {
  return {
    id: rec.id,
    title: rec.title,
    cwd: rec.cwd,
    model: rec.model,
    status: rec.status,
    createdAt: rec.createdAt,
    updatedAt: rec.updatedAt,
    turnCount: rec.turnCount,
    permissionMode: rec.permissionMode,
    reasoningEffort: rec.reasoningEffort,
  };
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
  } else if (ev.type === "title" && ev.title.trim()) {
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
    session.status = "idle";
    if (session.activeRunId === ev.runId) {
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
