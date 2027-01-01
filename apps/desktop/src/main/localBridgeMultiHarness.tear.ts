/**
 * Tear Stateful Model Suite (`@anomaly/tear/mbt`) for `DesktopLocalBridgeServer`
 * multi-harness routing, harness switching, SQLite deletion persistence, and
 * `:49377` vs `:49375` bridge URL prioritization.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { AcpAgentDescriptor } from "@openagentsinc/app-contracts";
import { assert, choice, expect, host, test, type Choice } from "@anomaly/tear/mbt";
import { prioritizeDesktopBridgeUrls } from "../../../../packages/shared/src/app/hostClient.ts";
import { DesktopLocalBridgeServer } from "./localBridgeServer.ts";
import { DesktopSessionDb } from "./sessionDb.ts";

type BridgeHarness = "antigravity" | "maple" | "psionic" | "opencode";

export type LocalBridgeAction =
  | { readonly op: "createSession"; readonly agentId: BridgeHarness }
  | { readonly op: "switchHarness"; readonly agentId: BridgeHarness }
  | { readonly op: "promptActive" }
  | { readonly op: "idempotentRetry" }
  | { readonly op: "abortAndFollowUp" }
  | { readonly op: "deleteActive" }
  | { readonly op: "restartServer" }
  | { readonly op: "checkUrlPriority" };

export type LocalBridgeReply =
  | { readonly op: "createSession"; readonly id: string; readonly agentId: string; readonly model: string }
  | { readonly op: "switchHarness"; readonly switched: boolean; readonly agentId?: string; readonly model?: string }
  | { readonly op: "promptActive"; readonly ran: boolean; readonly foreignConvLeak: boolean }
  | { readonly op: "idempotentRetry"; readonly deduplicated: boolean }
  | { readonly op: "abortAndFollowUp"; readonly ran: boolean; readonly doubleAborted: boolean }
  | { readonly op: "deleteActive"; readonly deletedId: string | null }
  | { readonly op: "restartServer"; readonly resurrectedIds: readonly string[] }
  | { readonly op: "checkUrlPriority"; readonly desktopFirst: boolean };

export interface LocalBridgeSnapshot {
  readonly wrongDefaultModelCount: number;
  readonly foreignConvLeakCount: number;
  readonly resurrectedDeleteCount: number;
  readonly urlPriorityViolations: number;
  readonly doubleAbortCount: number;
  readonly duplicateIdempotencyCount: number;
}

interface LocalBridgeRef {
  step: number;
}

const DEFAULT_MODEL_BY_HARNESS: Record<BridgeHarness, string> = {
  antigravity: "gemini-4-neon-medium",
  maple: "deepseek-v4-1-flash-1214",
  psionic: "psionic/zeratul",
  opencode: "opencode/gemini-4-neon",
};

const TEST_AGENTS: readonly AcpAgentDescriptor[] = [
  {
    id: "antigravity",
    name: "Antigravity",
    installed: true,
    ready: true,
    binaryPath: "/usr/local/bin/agy",
    version: "1.6.7",
    defaultModel: DEFAULT_MODEL_BY_HARNESS.antigravity,
    models: [{ id: DEFAULT_MODEL_BY_HARNESS.antigravity, label: "Gemini Neon" }],
    supportsEffort: true,
    statusDetail: "Ready",
  },
  {
    id: "maple",
    name: "Maple",
    installed: true,
    ready: true,
    binaryPath: "/usr/local/bin/maple-agent",
    version: "0.0.34",
    defaultModel: DEFAULT_MODEL_BY_HARNESS.maple,
    models: [{ id: DEFAULT_MODEL_BY_HARNESS.maple, label: "DeepSeek V4.1 Flash" }],
    supportsEffort: true,
    statusDetail: "Ready",
  },
  {
    id: "psionic",
    name: "Psionic Code",
    installed: true,
    ready: true,
    binaryPath: "/usr/local/bin/psionic-code",
    version: "0.7.0",
    defaultModel: DEFAULT_MODEL_BY_HARNESS.psionic,
    models: [{ id: DEFAULT_MODEL_BY_HARNESS.psionic, label: "Zeratul" }],
    supportsEffort: true,
    statusDetail: "Ready",
  },
  {
    id: "opencode",
    name: "OpenCode",
    installed: true,
    ready: true,
    binaryPath: "/usr/local/bin/opencode",
    version: "1.19.6",
    defaultModel: DEFAULT_MODEL_BY_HARNESS.opencode,
    models: [{ id: DEFAULT_MODEL_BY_HARNESS.opencode, label: "OpenCode Gemini" }],
    supportsEffort: true,
    statusDetail: "Ready",
  },
];

class LocalBridgeHarness {
  private readonly plantResurrectionBug: boolean;
  private tmpDir = "";
  private dbPath = "";
  private db!: DesktopSessionDb;
  private server: DesktopLocalBridgeServer | null = null;
  private baseUrl = "";
  private token = "";
  private activeSessionId: string | null = null;
  private deletedIds = new Set<string>();
  private lastDeletedRawJson = new Map<string, string>();
  private lastTurnForeignLeak = false;

  private wrongDefaultModelCount = 0;
  private foreignConvLeakCount = 0;
  private resurrectedDeleteCount = 0;
  private urlPriorityViolations = 0;
  private doubleAbortCount = 0;
  private duplicateIdempotencyCount = 0;
  private idempotencySeq = 0;

  constructor(plantResurrectionBug: boolean) {
    this.plantResurrectionBug = plantResurrectionBug;
  }

  private async startServer(): Promise<void> {
    const self = this;
    self.server = new DesktopLocalBridgeServer({
      bindHost: "127.0.0.1",
      preferredPort: 0,
      hostName: "Tear-Bridge-Mac",
      sessionDb: self.db,
      handlers: {
        getAgyStatus: async () => ({
          installed: true,
          binaryPath: "/usr/local/bin/agy",
          version: "1.6.7",
          defaultCwd: self.tmpDir,
          models: [{ id: DEFAULT_MODEL_BY_HARNESS.antigravity, label: "Gemini Neon" }],
        }),
        listAcpAgents: async () => TEST_AGENTS,
        startAgyTurn: async (req, onEvent) => {
          if (
            req.conversationId &&
            req.agentId &&
            !req.conversationId.startsWith(`conv_${req.agentId}_`)
          ) {
            self.lastTurnForeignLeak = true;
            self.foreignConvLeakCount += 1;
          }
          onEvent({
            type: "init",
            runId: req.runId,
            threadId: req.threadId,
            conversationId: `conv_${req.agentId ?? "antigravity"}_${req.threadId}`,
          });
          onEvent({
            type: "delta",
            runId: req.runId,
            threadId: req.threadId,
            text: `ok:${req.agentId}:${req.model}`,
          });
          onEvent({
            type: "done",
            runId: req.runId,
            threadId: req.threadId,
            exitCode: 0,
            cancelled: false,
          });
          return { ok: true };
        },
        cancelAgyTurn: () => true,
        inspectWorkspace: async (cwd) => ({
          cwd,
          isGitRepo: false,
          repoRoot: null,
          branch: null,
          branches: [],
          dirtyCount: 0,
          isWorktree: false,
        }),
        switchGitBranch: async () => ({ ok: true }),
        createGitWorktree: async () => ({ ok: true }),
      },
    });
    const info = await self.server.start();
    self.baseUrl = info.loopbackUrl;
    const pairRes = await fetch(`${self.baseUrl}/auth/tailnet-pair`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ deviceName: "Tear iOS" }),
    });
    const pair = (await pairRes.json()) as { sessionToken: string };
    self.token = pair.sessionToken;
  }

  private headers(): Record<string, string> {
    return {
      Authorization: `Bearer ${this.token}`,
      "Content-Type": "application/json",
    };
  }

  async open(): Promise<void> {
    this.tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "oa-bridge-tear-"));
    this.dbPath = path.join(this.tmpDir, "session.sqlite");
    this.db = new DesktopSessionDb(this.dbPath);
    await this.startServer();
  }

  async act(action: LocalBridgeAction): Promise<LocalBridgeReply> {
    switch (action.op) {
      case "createSession": {
        const res = await fetch(`${this.baseUrl}/api/session`, {
          method: "POST",
          headers: this.headers(),
          body: JSON.stringify({ agentId: action.agentId, cwd: this.tmpDir }),
        });
        const data = (await res.json()) as {
          session: { id: string; agentId: string; model: string };
        };
        this.activeSessionId = data.session.id;
        if (data.session.model !== DEFAULT_MODEL_BY_HARNESS[action.agentId]) {
          this.wrongDefaultModelCount += 1;
        }
        return {
          op: "createSession",
          id: data.session.id,
          agentId: data.session.agentId,
          model: data.session.model,
        };
      }

      case "switchHarness": {
        if (!this.activeSessionId) {
          return { op: "switchHarness", switched: false };
        }
        const res = await fetch(
          `${this.baseUrl}/api/session/${encodeURIComponent(this.activeSessionId)}/config`,
          {
            method: "POST",
            headers: this.headers(),
            body: JSON.stringify({ agentId: action.agentId }),
          },
        );
        const data = (await res.json()) as {
          session: { agentId: string; model: string };
        };
        if (data.session.model !== DEFAULT_MODEL_BY_HARNESS[action.agentId]) {
          this.wrongDefaultModelCount += 1;
        }
        return {
          op: "switchHarness",
          switched: true,
          agentId: data.session.agentId,
          model: data.session.model,
        };
      }

      case "promptActive": {
        if (!this.activeSessionId) {
          return { op: "promptActive", ran: false, foreignConvLeak: false };
        }
        this.lastTurnForeignLeak = false;
        await fetch(
          `${this.baseUrl}/api/session/${encodeURIComponent(this.activeSessionId)}/prompt`,
          {
            method: "POST",
            headers: this.headers(),
            body: JSON.stringify({ prompt: "ping" }),
          },
        );
        return {
          op: "promptActive",
          ran: true,
          foreignConvLeak: this.lastTurnForeignLeak,
        };
      }

      case "idempotentRetry": {
        this.idempotencySeq += 1;
        const sessKey = `tear_sess_${this.idempotencySeq}`;
        const [s1, s2] = await Promise.all([
          fetch(`${this.baseUrl}/api/session`, {
            method: "POST",
            headers: { ...this.headers(), "X-Idempotency-Key": sessKey },
            body: JSON.stringify({ clientMessageId: sessKey, agentId: "maple", cwd: this.tmpDir }),
          }).then((r) => r.json() as Promise<{ session: { id: string } }>),
          fetch(`${this.baseUrl}/api/session`, {
            method: "POST",
            headers: { ...this.headers(), "X-Idempotency-Key": sessKey },
            body: JSON.stringify({ clientMessageId: sessKey, agentId: "maple", cwd: this.tmpDir }),
          }).then((r) => r.json() as Promise<{ session: { id: string } }>),
        ]);
        const promptKey = `tear_prompt_${this.idempotencySeq}`;
        const [p1, p2] = await Promise.all([
          fetch(`${this.baseUrl}/api/session/${encodeURIComponent(s1.session.id)}/prompt`, {
            method: "POST",
            headers: { ...this.headers(), "X-Idempotency-Key": promptKey },
            body: JSON.stringify({ clientMessageId: promptKey, prompt: "idem" }),
          }).then((r) => r.json() as Promise<{ runId: string }>),
          fetch(`${this.baseUrl}/api/session/${encodeURIComponent(s1.session.id)}/prompt`, {
            method: "POST",
            headers: { ...this.headers(), "X-Idempotency-Key": promptKey },
            body: JSON.stringify({ clientMessageId: promptKey, prompt: "idem" }),
          }).then((r) => r.json() as Promise<{ runId: string }>),
        ]);
        this.activeSessionId = s1.session.id;
        const deduplicated = s1.session.id === s2.session.id && p1.runId === p2.runId;
        if (!deduplicated) {
          this.duplicateIdempotencyCount += 1;
        }
        return { op: "idempotentRetry", deduplicated };
      }

      case "deleteActive": {
        if (!this.activeSessionId) {
          return { op: "deleteActive", deletedId: null };
        }
        const targetId = this.activeSessionId;
        const rowBefore = this.db.listBridgeSessions().find((r) => r.id === targetId);
        if (rowBefore) {
          this.lastDeletedRawJson.set(targetId, rowBefore.json);
        }
        await fetch(`${this.baseUrl}/api/session/${encodeURIComponent(targetId)}`, {
          method: "DELETE",
          headers: this.headers(),
        });
        if (this.plantResurrectionBug && rowBefore) {
          // Simulate pre-fix bug where DELETE did not remove row from SQLite bridge_sessions.
          this.db.upsertBridgeSession(targetId, rowBefore.json, Date.now());
        }
        this.deletedIds.add(targetId);
        this.activeSessionId = null;
        return { op: "deleteActive", deletedId: targetId };
      }

      case "restartServer": {
        if (this.server) {
          await this.server.stop();
          this.server = null;
        }
        this.db.close();
        this.db = new DesktopSessionDb(this.dbPath);
        await this.startServer();

        const listRes = await fetch(`${this.baseUrl}/api/session?limit=50`, {
          headers: this.headers(),
        });
        const list = (await listRes.json()) as { sessions: Array<{ id: string }> };
        const resurrectedIds = list.sessions
          .map((s) => s.id)
          .filter((id) => this.deletedIds.has(id));
        this.resurrectedDeleteCount += resurrectedIds.length;
        return { op: "restartServer", resurrectedIds };
      }

      case "abortAndFollowUp": {
        if (!this.activeSessionId || !this.server) {
          return { op: "abortAndFollowUp", ran: false, doubleAborted: false };
        }
        const sid = this.activeSessionId;
        const logBefore = await (
          await fetch(`${this.baseUrl}/api/session/${encodeURIComponent(sid)}/log`, {
            headers: this.headers(),
          })
        ).text();
        const abortsBefore = (logBefore.match(/"type":"turn_aborted"/g) ?? []).length;

        const first = (await (
          await fetch(`${this.baseUrl}/api/session/${encodeURIComponent(sid)}/prompt`, {
            method: "POST",
            headers: this.headers(),
            body: JSON.stringify({ prompt: "abort-me" }),
          })
        ).json()) as { runId: string };
        await fetch(`${this.baseUrl}/api/session/${encodeURIComponent(sid)}/abort`, {
          method: "POST",
          headers: this.headers(),
        });
        // Immediately fire follow-up and simulate late cancelled `done` from aborted run!
        await fetch(`${this.baseUrl}/api/session/${encodeURIComponent(sid)}/prompt`, {
          method: "POST",
          headers: this.headers(),
          body: JSON.stringify({ prompt: "after-abort" }),
        });
        this.server.broadcastEvent({
          type: "done",
          runId: first.runId,
          threadId: sid,
          exitCode: null,
          cancelled: true,
        });
        const logAfter = await (
          await fetch(`${this.baseUrl}/api/session/${encodeURIComponent(sid)}/log`, {
            headers: this.headers(),
          })
        ).text();
        const abortsAfter = (logAfter.match(/"type":"turn_aborted"/g) ?? []).length;
        const doubleAborted = abortsAfter - abortsBefore > 1;
        if (doubleAborted) {
          this.doubleAbortCount += 1;
        }
        return { op: "abortAndFollowUp", ran: true, doubleAborted };
      }

      case "checkUrlPriority": {
        const ordered = prioritizeDesktopBridgeUrls([
          "http://macbook.local:49375",
          "http://127.0.0.1:49375",
          "http://127.0.0.1:49377",
        ]);
        const firstStandalone = ordered.findIndex((u) => /:49375/.test(u));
        const lastDesktop = ordered.reduce((acc, u, idx) => (/:49377/.test(u) ? idx : acc), -1);
        const desktopFirst = lastDesktop >= 0 && (firstStandalone === -1 || lastDesktop < firstStandalone);
        if (!desktopFirst) {
          this.urlPriorityViolations += 1;
        }
        return { op: "checkUrlPriority", desktopFirst };
      }
    }
  }

  observe(): LocalBridgeSnapshot {
    return {
      wrongDefaultModelCount: this.wrongDefaultModelCount,
      foreignConvLeakCount: this.foreignConvLeakCount,
      resurrectedDeleteCount: this.resurrectedDeleteCount,
      urlPriorityViolations: this.urlPriorityViolations,
      doubleAbortCount: this.doubleAbortCount,
      duplicateIdempotencyCount: this.duplicateIdempotencyCount,
    };
  }

  async close(): Promise<void> {
    if (this.server) {
      await this.server.stop();
      this.server = null;
    }
    this.db?.close();
    if (this.tmpDir) {
      fs.rmSync(this.tmpDir, { recursive: true, force: true });
      this.tmpDir = "";
    }
  }
}

const bridgeHost = host<
  LocalBridgeHarness,
  LocalBridgeAction,
  LocalBridgeReply,
  LocalBridgeSnapshot
>({
  open: async (ctx) => {
    const h = new LocalBridgeHarness(ctx.bug === "skip-sqlite-delete");
    await h.open();
    return h;
  },
  act: (app, action) => app.act(action),
  observe: (app) => app.observe(),
  close: (app) => app.close(),
});

export default test<LocalBridgeAction, LocalBridgeRef, { bridge: typeof bridgeHost }>({
  id: "local-bridge-multi-harness",
  description:
    "DesktopLocalBridgeServer multi-harness defaults, conversationId reset on switch, SQLite delete persistence, and :49377 URL priority",
  bug: "skip-sqlite-delete",
  maxSteps: 14,
  hosts: { bridge: bridgeHost },

  state: () => ({ step: 0 }),

  choices(): Choice<LocalBridgeAction>[] {
    return [
      choice<LocalBridgeAction>({ op: "createSession", agentId: "maple" }, 3),
      choice<LocalBridgeAction>({ op: "createSession", agentId: "psionic" }, 3),
      choice<LocalBridgeAction>({ op: "createSession", agentId: "antigravity" }, 2),
      choice<LocalBridgeAction>({ op: "createSession", agentId: "opencode" }, 2),
      choice<LocalBridgeAction>({ op: "switchHarness", agentId: "psionic" }, 2),
      choice<LocalBridgeAction>({ op: "switchHarness", agentId: "maple" }, 2),
      choice<LocalBridgeAction>({ op: "promptActive" }, 4),
      choice<LocalBridgeAction>({ op: "idempotentRetry" }, 2),
      choice<LocalBridgeAction>({ op: "abortAndFollowUp" }, 2),
      choice<LocalBridgeAction>({ op: "deleteActive" }, 3),
      choice<LocalBridgeAction>({ op: "restartServer" }, 2),
      choice<LocalBridgeAction>({ op: "checkUrlPriority" }, 1),
    ];
  },

  act(w, action) {
    w.state.step += 1;
    w.hosts.bridge.send(action);
  },

  reply(_w, _sent, rawReply) {
    const reply = rawReply as LocalBridgeReply;
    if (reply.op === "restartServer") {
      assert(
        reply.resurrectedIds.length === 0,
        "deleted-sessions-never-resurrect",
        `deleted sessions resurrected after restart: ${reply.resurrectedIds.join(",")}`,
      );
    } else if (reply.op === "promptActive") {
      assert(
        !reply.foreignConvLeak,
        "no-foreign-conv-after-switch",
        "stale conversationId from previous harness leaked into prompt",
      );
    } else if (reply.op === "idempotentRetry") {
      assert(reply.deduplicated, "idempotent-session-and-prompt-retry");
    } else if (reply.op === "abortAndFollowUp") {
      assert(!reply.doubleAborted, "no-double-turn-aborted-after-cancel");
    } else if (reply.op === "checkUrlPriority") {
      assert(reply.desktopFirst, "desktop-49377-prioritized-over-49375");
    }
  },

  check(w) {
    const snap = w.snapshots.bridge;
    expect(snap.wrongDefaultModelCount, "per-harness-default-model-resolved").toEqual(0);
    expect(snap.foreignConvLeakCount, "zero-foreign-conv-leaks").toEqual(0);
    expect(snap.resurrectedDeleteCount, "zero-resurrected-sessions").toEqual(0);
    expect(snap.urlPriorityViolations, "desktop-bridge-url-priority").toEqual(0);
    expect(snap.doubleAbortCount, "zero-double-aborts").toEqual(0);
    expect(snap.duplicateIdempotencyCount, "zero-duplicate-idempotent-retries").toEqual(0);
  },
});
