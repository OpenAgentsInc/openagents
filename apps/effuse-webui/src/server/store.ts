/**
 * Effuse SQLite Workspace Store (`@openagentsinc/effuse/server` `Db` + `LiveQueryInvalidator`)
 *
 * Persists normalized `chats` + `chat_messages` parent/branch graphs, Knowledge VFS docs,
 * 4-tier path-hierarchical Memories, SHA-256 versioned Artifacts, code-first Automations,
 * and ECDSA P-256 bound Auth Sessions inside a single transactional SQLite database.
 */
import * as crypto from "node:crypto"
import { Context, Effect, Layer } from "effect"
import {
  Db,
  type DbApi,
  type LiveQueryInvalidatorApi
} from "@openagentsinc/effuse/server"
import type {
  Artifact,
  Automation,
  ChatMessage,
  ChatSummary,
  KnowledgeDoc,
  MemoryItem,
  SessionBindingInfo,
  ToolStep
} from "../shared/schemas.ts"
import { ARTIFACT_MAX_STATE_BYTES, sha256Hex } from "./artifacts.ts"
import { validateAutomationScript } from "./automations.ts"
import { normalizeVfsPath } from "./kbExec.ts"
import {
  fingerprintPublicKeySpki,
  REFRESH_RETRY_WINDOW_MS,
  sha256Base64Url
} from "./sessionBinding.ts"

export interface AuthSessionRow {
  readonly id: string
  readonly userLabel: string
  readonly refreshTokenHash: string
  readonly previousRefreshHash: string | null
  readonly previousRefreshGraceUntilMs: number
  readonly devicePubKeySpki: string | null
  readonly deviceKeyFingerprint: string | null
  readonly rotationCount: number
  readonly replayBlockedCount: number
  readonly status: "active" | "unbound" | "revoked"
  readonly createdAtIso: string
  readonly lastRotatedAtIso: string | null
}

export interface RefreshRotationResult {
  readonly outcome: "rotated" | "retry_window" | "replay_revoked" | "not_found" | "revoked"
  readonly session: AuthSessionRow | null
  readonly newRefreshToken?: string | undefined
}

export interface WorkspaceStoreApi {
  readonly initSchemaAndSeed: () => Effect.Effect<void>
  readonly listChats: () => Effect.Effect<ReadonlyArray<ChatSummary>>
  readonly getChat: (chatId: string) => Effect.Effect<ChatSummary | null>
  readonly createChat: (input: { readonly title?: string | undefined; readonly modelId: string }) => Effect.Effect<ChatSummary>
  readonly deleteChat: (chatId: string) => Effect.Effect<boolean>
  readonly listMessages: (chatId: string) => Effect.Effect<ReadonlyArray<ChatMessage>>
  readonly insertMessage: (msg: Omit<ChatMessage, "createdAtIso"> & { readonly createdAtIso?: string | undefined }) => Effect.Effect<ChatMessage>
  readonly updateMessageFinal: (input: {
    readonly messageId: string
    readonly chatId: string
    readonly content: string
    readonly status: "done" | "cancelled" | "error"
    readonly steps: ReadonlyArray<ToolStep>
    readonly usage: { readonly inputTokens: number; readonly outputTokens: number; readonly cachedInputTokens: number }
  }) => Effect.Effect<void>

  readonly listKnowledgeDocs: () => Effect.Effect<ReadonlyArray<KnowledgeDoc>>
  readonly upsertKnowledgeDoc: (input: { readonly path: string; readonly title: string; readonly content: string }) => Effect.Effect<KnowledgeDoc>
  readonly deleteKnowledgeDoc: (id: string) => Effect.Effect<boolean>

  readonly listMemories: () => Effect.Effect<ReadonlyArray<MemoryItem>>
  readonly createMemory: (input: {
    readonly path: string
    readonly scope: "account" | "folder"
    readonly kind: "user" | "context"
    readonly content: string
  }) => Effect.Effect<MemoryItem>
  readonly deleteMemory: (id: string) => Effect.Effect<boolean>

  readonly listArtifacts: () => Effect.Effect<ReadonlyArray<Artifact>>
  readonly getArtifact: (idOrSlug: string) => Effect.Effect<Artifact | null>
  readonly upsertArtifact: (input: { readonly slug: string; readonly title: string; readonly html: string }) => Effect.Effect<Artifact>
  readonly updateArtifactState: (id: string, patch: Readonly<Record<string, unknown>>) => Effect.Effect<Artifact | null>

  readonly listAutomations: () => Effect.Effect<ReadonlyArray<Automation>>
  readonly getAutomation: (id: string) => Effect.Effect<Automation | null>
  readonly createAutomation: (input: { readonly name: string; readonly schedule: string; readonly script: string }) => Effect.Effect<Automation>
  readonly recordAutomationRun: (input: {
    readonly id: string
    readonly status: "silent" | "escalated" | "error"
    readonly stateJson: string
    readonly tokens: number
    readonly prompt: string | null
    readonly output: string
  }) => Effect.Effect<Automation | null>

  readonly createAuthSession: (userLabel: string) => Effect.Effect<{ readonly session: AuthSessionRow; readonly refreshToken: string }>
  readonly getAuthSession: (sessionId: string) => Effect.Effect<AuthSessionRow | null>
  readonly bindAuthSessionKey: (sessionId: string, spkiBase64Url: string) => Effect.Effect<AuthSessionRow | null>
  readonly rotateRefreshTokenAtomic: (sessionId: string, presentedRefreshToken: string, nowMs?: number | undefined) => Effect.Effect<RefreshRotationResult>
  readonly revokeAuthSession: (sessionId: string) => Effect.Effect<void>
  readonly toSessionInfo: (row: AuthSessionRow | null, secureCookieActive: boolean) => SessionBindingInfo
}

export class WorkspaceStore extends Context.Service<WorkspaceStore, WorkspaceStoreApi>()(
  "@openagentsinc/effuse-webui/WorkspaceStore"
) {}

function idWithPrefix(prefix: string): string {
  return `${prefix}_${crypto.randomBytes(6).toString("hex")}`
}

function parseJsonSafe<T>(raw: unknown, fallback: T): T {
  if (typeof raw !== "string") return fallback
  try {
    return JSON.parse(raw) as T
  } catch {
    return fallback
  }
}

export function makeWorkspaceStore(
  db: DbApi,
  invalidator?: LiveQueryInvalidatorApi | undefined
): WorkspaceStoreApi {
  const invalidate = (topics: ReadonlyArray<string>): Effect.Effect<void> =>
    invalidator ? Effect.asVoid(invalidator.invalidateTopics(topics)) : Effect.void

  const runSchema = Effect.gen(function* () {
    const ddl = [
      `CREATE TABLE IF NOT EXISTS chats (
        id TEXT PRIMARY KEY,
        title TEXT NOT NULL,
        model_id TEXT NOT NULL,
        active_message_id TEXT,
        updated_at_iso TEXT NOT NULL
      )`,
      `CREATE TABLE IF NOT EXISTS chat_messages (
        id TEXT PRIMARY KEY,
        chat_id TEXT NOT NULL,
        parent_id TEXT,
        role TEXT NOT NULL,
        content TEXT NOT NULL,
        model_id TEXT NOT NULL,
        status TEXT NOT NULL,
        steps_json TEXT NOT NULL,
        usage_json TEXT NOT NULL,
        created_at_iso TEXT NOT NULL
      )`,
      `CREATE INDEX IF NOT EXISTS idx_chat_messages_chat ON chat_messages(chat_id, created_at_iso)`,
      `CREATE TABLE IF NOT EXISTS knowledge_docs (
        id TEXT PRIMARY KEY,
        path TEXT NOT NULL UNIQUE,
        title TEXT NOT NULL,
        content TEXT NOT NULL,
        bytes INTEGER NOT NULL,
        sha256 TEXT NOT NULL,
        updated_at_iso TEXT NOT NULL
      )`,
      `CREATE TABLE IF NOT EXISTS memories (
        id TEXT PRIMARY KEY,
        path TEXT NOT NULL,
        scope TEXT NOT NULL,
        kind TEXT NOT NULL,
        content TEXT NOT NULL,
        updated_at_iso TEXT NOT NULL
      )`,
      `CREATE TABLE IF NOT EXISTS artifacts (
        id TEXT PRIMARY KEY,
        slug TEXT NOT NULL UNIQUE,
        title TEXT NOT NULL,
        version INTEGER NOT NULL,
        sha256 TEXT NOT NULL,
        html TEXT NOT NULL,
        state_json TEXT NOT NULL,
        updated_at_iso TEXT NOT NULL
      )`,
      `CREATE TABLE IF NOT EXISTS automations (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        schedule TEXT NOT NULL,
        script TEXT NOT NULL,
        allowed_tools_json TEXT NOT NULL,
        state_json TEXT NOT NULL,
        last_status TEXT NOT NULL,
        last_run_at_iso TEXT,
        last_tokens INTEGER NOT NULL,
        last_prompt TEXT,
        last_output TEXT NOT NULL,
        run_count INTEGER NOT NULL
      )`,
      `CREATE TABLE IF NOT EXISTS auth_sessions (
        id TEXT PRIMARY KEY,
        user_label TEXT NOT NULL,
        refresh_token_hash TEXT NOT NULL,
        previous_refresh_hash TEXT,
        previous_refresh_grace_until_ms INTEGER NOT NULL,
        device_pub_key_spki TEXT,
        device_key_fingerprint TEXT,
        rotation_count INTEGER NOT NULL,
        replay_blocked_count INTEGER NOT NULL,
        status TEXT NOT NULL,
        created_at_iso TEXT NOT NULL,
        last_rotated_at_iso TEXT
      )`
    ]
    for (const stmt of ddl) {
      yield* db.exec(stmt)
    }

    const existingDocs = yield* db.query<{ readonly cnt: number }>(
      "SELECT COUNT(*) AS cnt FROM knowledge_docs"
    )
    if ((existingDocs[0]?.cnt ?? 0) === 0) {
      const now = new Date().toISOString()
      const seedDocs = [
        {
          id: "doc_arch",
          path: "/architecture/effuse-runtime.md",
          title: "Effuse Runtime",
          content: [
            "# Effuse Runtime Architecture",
            "",
            "Effuse runs full-stack Effect 4.2.0 apps with zero React and zero hidden globals.",
            "HTTP requests flow through TrustHosts, TrustProxies, SecurityHeaders, and Precognition.",
            "Realtime events stream over native RFC 6455 WebSockets (`/_effuse/ws`) with afterCommit LiveQuery invalidation.",
            "Cloud Google/Gemini models route strictly via https://openagents.com/api/v1."
          ].join("\n")
        },
        {
          id: "doc_security",
          path: "/runbooks/session-binding.md",
          title: "Session Binding",
          content: [
            "# Browser Session Binding Runbook",
            "",
            "1. Issue dual HttpOnly cookies (15m access + path-scoped refresh).",
            "2. Bind device via non-extractable Web Crypto ECDSA P-256 keypair in IndexedDB.",
            "3. On refresh, challenge with HTTP 428 HMAC-SHA256 bound to (sessionId, refreshHash, nonce).",
            "4. Rotate refresh tokens atomically; revoke full session on replay outside the 30s grace window."
          ].join("\n")
        },
        {
          id: "doc_design",
          path: "/docs/darklit-v2.md",
          title: "Darklit v2",
          content: [
            "# Darklit v2 Design Contract",
            "",
            "Ground is #000000 void. Sidebar is #09090B. Composer is #0E0E11.",
            "Psionic Sans for chrome, Psionic Mono strictly for code and terminals.",
            "Status is always a Ring glyph (idle, working, ok, alert, warn, info) — zero spinners or loud pills.",
            "Every slot respects strict word budgets with zero descriptions at rest."
          ].join("\n")
        }
      ]
      for (const d of seedDocs) {
        yield* db.exec(
          `INSERT INTO knowledge_docs (id, path, title, content, bytes, sha256, updated_at_iso)
           VALUES (?, ?, ?, ?, ?, ?, ?)`,
          [d.id, d.path, d.title, d.content, Buffer.byteLength(d.content, "utf8"), sha256Hex(d.content), now]
        )
      }
    }

    const existingMem = yield* db.query<{ readonly cnt: number }>(
      "SELECT COUNT(*) AS cnt FROM memories"
    )
    if ((existingMem[0]?.cnt ?? 0) === 0) {
      const now = new Date().toISOString()
      const seedMemories = [
        {
          id: "mem_1",
          path: "/preferences/theme",
          scope: "account",
          kind: "user",
          content: "Always render interfaces in Darklit v2 (#000000 void, Psionic Sans, Ring glyphs)."
        },
        {
          id: "mem_2",
          path: "/workspace/effuse",
          scope: "folder",
          kind: "context",
          content: "Effuse apps use EffuseApp.define, EffusePage SSR, and RFC 6455 LiveQuery WebSockets."
        },
        {
          id: "mem_3",
          path: "/workspace/effuse/security",
          scope: "folder",
          kind: "context",
          content: "Session refresh uses ECDSA P-256 browser binding with HTTP 428 challenge-response."
        },
        {
          id: "mem_4",
          path: "/projects/api-routing",
          scope: "account",
          kind: "context",
          content: "All Google/Gemini inference routes through https://openagents.com/api/v1."
        }
      ]
      for (const m of seedMemories) {
        yield* db.exec(
          `INSERT INTO memories (id, path, scope, kind, content, updated_at_iso) VALUES (?, ?, ?, ?, ?, ?)`,
          [m.id, m.path, m.scope, m.kind, m.content, now]
        )
      }
    }

    const existingArt = yield* db.query<{ readonly cnt: number }>(
      "SELECT COUNT(*) AS cnt FROM artifacts"
    )
    if ((existingArt[0]?.cnt ?? 0) === 0) {
      const now = new Date().toISOString()
      const pulseHtml = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<style>
  *, *::before, *::after { box-sizing: border-box; }
  html, body { margin: 0; padding: 20px; width: 100%; background: #000000; color: #f5f5f7; font-family: -apple-system, BlinkMacSystemFont, sans-serif; }
  .card { width: 100%; border: 1px solid rgba(255,255,255,0.10); border-radius: 12px; padding: 18px; background: #0e0e11; }
  .title { font-size: 15px; font-weight: 500; color: #f5f5f7; }
  .row { display: flex; align-items: center; justify-content: space-between; gap: 16px; margin-top: 14px; }
  .val { color: #4ade80; font-variant-numeric: tabular-nums; font-size: 20px; font-weight: 500; }
  button { background: #f5f5f7; color: #09090b; border: 0; border-radius: 8px; padding: 8px 14px; font-size: 13px; font-weight: 500; cursor: pointer; }
  .muted { color: #78787e; font-size: 13px; }
</style>
</head>
<body>
  <div class="card">
    <div class="title">Latency Budget</div>
    <div class="row">
      <span class="muted">Checks</span>
      <span id="count" class="val">0</span>
    </div>
    <div class="row">
      <span class="muted">Sandbox</span>
      <span class="muted">Opaque origin</span>
    </div>
    <div class="row">
      <button id="inc" type="button">Record check</button>
    </div>
  </div>
  <script>
    const countEl = document.getElementById("count");
    function render() {
      const n = Number(window.effuseArtifact?.get("checks") || 0);
      countEl.textContent = String(n);
    }
    window.effuseArtifact?.watch(render);
    document.getElementById("inc").addEventListener("click", () => {
      const next = Number(window.effuseArtifact?.get("checks") || 0) + 1;
      window.effuseArtifact?.set("checks", next);
      render();
    });
    render();
  </script>
</body>
</html>`
      yield* db.exec(
        `INSERT INTO artifacts (id, slug, title, version, sha256, html, state_json, updated_at_iso)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        ["art_latency", "latency-budget", "Latency Budget", 1, sha256Hex(pulseHtml), pulseHtml, JSON.stringify({ checks: 3 }), now]
      )
    }

    const existingAuto = yield* db.query<{ readonly cnt: number }>(
      "SELECT COUNT(*) AS cnt FROM automations"
    )
    if ((existingAuto[0]?.cnt ?? 0) === 0) {
      const silentScript = `const docs = callTool("kb_exec", { command: "find / -name *.md | wc -l" });
const count = Number(String(docs.stdout || "0").trim());
log("Knowledge docs:", count);
if (count === state.lastCount) {
  return { state: { lastCount: count }, prompt: null };
}
return {
  state: { lastCount: count },
  prompt: null
};`
      const escalateScript = `const hits = callTool("kb_exec", { command: "grep -i replay /runbooks/session-binding.md" });
const lines = String(hits.stdout || "").split("\\n").filter(Boolean).length;
log("Matched replay clauses:", lines);
const nextRuns = Number(state.checks || 0) + 1;
if (lines > 0) {
  return {
    state: { checks: nextRuns, matchedLines: lines },
    prompt: "Summarize the replay kill-switch rule in /runbooks/session-binding.md in two bullets."
  };
}
return { state: { checks: nextRuns }, prompt: null };`

      const c1 = validateAutomationScript(silentScript)
      const c2 = validateAutomationScript(escalateScript)
      yield* db.exec(
        `INSERT INTO automations (id, name, schedule, script, allowed_tools_json, state_json, last_status, last_run_at_iso, last_tokens, last_prompt, last_output, run_count)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          "auto_kb_watch",
          "Knowledge Watch",
          "*/5 * * * *",
          silentScript,
          JSON.stringify(c1.allowedTools),
          JSON.stringify({ lastCount: 3 }),
          "silent",
          null,
          0,
          null,
          "Ready — returns prompt: null (0 tokens).",
          0
        ]
      )
      yield* db.exec(
        `INSERT INTO automations (id, name, schedule, script, allowed_tools_json, state_json, last_status, last_run_at_iso, last_tokens, last_prompt, last_output, run_count)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          "auto_security_audit",
          "Replay Check",
          "0 * * * *",
          escalateScript,
          JSON.stringify(c2.allowedTools),
          JSON.stringify({ checks: 0 }),
          "idle",
          null,
          0,
          null,
          "Escalates only when policy clauses match.",
          0
        ]
      )
    }

    const existingChats = yield* db.query<{ readonly cnt: number }>(
      "SELECT COUNT(*) AS cnt FROM chats"
    )
    if ((existingChats[0]?.cnt ?? 0) === 0) {
      const now = new Date().toISOString()
      const chatId = "chat_welcome"
      const m1 = "msg_welcome_1"
      const m2 = "msg_welcome_2"
      yield* db.exec(
        `INSERT INTO chats (id, title, model_id, active_message_id, updated_at_iso) VALUES (?, ?, ?, ?, ?)`,
        [chatId, "Session binding", "local/workspace-sim", m2, now]
      )
      yield* db.exec(
        `INSERT INTO chat_messages (id, chat_id, parent_id, role, content, model_id, status, steps_json, usage_json, created_at_iso)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          m1,
          chatId,
          null,
          "user",
          "Inspect our session binding runbook and summarize the refresh rotation rule.",
          "local/workspace-sim",
          "done",
          "[]",
          JSON.stringify({ inputTokens: 16, outputTokens: 0, cachedInputTokens: 0 }),
          now
        ]
      )
      const steps: Array<ToolStep> = [
        {
          id: "step_seed_1",
          name: "kb_exec",
          argsPreview: "cat /runbooks/session-binding.md",
          resultPreview: "4 rules · 362 bytes",
          status: "ok",
          durationMs: 2
        },
        {
          id: "step_seed_2",
          name: "recall_memory",
          argsPreview: "/workspace/effuse/security",
          resultPreview: "3 tiered memories",
          status: "ok",
          durationMs: 1
        }
      ]
      yield* db.exec(
        `INSERT INTO chat_messages (id, chat_id, parent_id, role, content, model_id, status, steps_json, usage_json, created_at_iso)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          m2,
          chatId,
          m1,
          "assistant",
          [
            "Refresh rotation enforces two layers:",
            "",
            "- **Device binding:** Browser mints a non-extractable ECDSA P-256 keypair in IndexedDB and signs each HTTP `428` HMAC challenge.",
            "- **Atomic replay kill-switch:** Conditional SQL update rotates the refresh hash with a 30s retry window; any reuse outside that window revokes the session."
          ].join("\n"),
          "local/workspace-sim",
          "done",
          JSON.stringify(steps),
          JSON.stringify({ inputTokens: 84, outputTokens: 52, cachedInputTokens: 48 }),
          now
        ]
      )
    }
  })

  const mapChatSummary = (row: Record<string, unknown>): ChatSummary => ({
    id: String(row["id"]),
    title: String(row["title"]),
    modelId: String(row["model_id"]),
    activeMessageId: row["active_message_id"] ? String(row["active_message_id"]) : null,
    messageCount: Number(row["message_count"] ?? 0),
    hasActiveRun: false,
    updatedAtIso: String(row["updated_at_iso"])
  })

  const mapMessage = (row: Record<string, unknown>): ChatMessage => ({
    id: String(row["id"]),
    chatId: String(row["chat_id"]),
    parentId: row["parent_id"] ? String(row["parent_id"]) : null,
    role: String(row["role"]) as ChatMessage["role"],
    content: String(row["content"]),
    modelId: String(row["model_id"]),
    status: String(row["status"]) as ChatMessage["status"],
    steps: parseJsonSafe<Array<ToolStep>>(row["steps_json"], []),
    usage: parseJsonSafe(row["usage_json"], {
      inputTokens: 0,
      outputTokens: 0,
      cachedInputTokens: 0
    }),
    createdAtIso: String(row["created_at_iso"])
  })

  const mapDoc = (row: Record<string, unknown>): KnowledgeDoc => ({
    id: String(row["id"]),
    path: String(row["path"]),
    title: String(row["title"]),
    content: String(row["content"]),
    bytes: Number(row["bytes"]),
    sha256: String(row["sha256"]),
    updatedAtIso: String(row["updated_at_iso"])
  })

  const mapMemory = (row: Record<string, unknown>): MemoryItem => ({
    id: String(row["id"]),
    path: String(row["path"]),
    scope: String(row["scope"]) as MemoryItem["scope"],
    kind: String(row["kind"]) as MemoryItem["kind"],
    content: String(row["content"]),
    updatedAtIso: String(row["updated_at_iso"])
  })

  const mapArtifact = (row: Record<string, unknown>): Artifact => ({
    id: String(row["id"]),
    slug: String(row["slug"]),
    title: String(row["title"]),
    version: Number(row["version"]),
    sha256: String(row["sha256"]),
    html: String(row["html"]),
    stateJson: String(row["state_json"]),
    updatedAtIso: String(row["updated_at_iso"])
  })

  const mapAutomation = (row: Record<string, unknown>): Automation => ({
    id: String(row["id"]),
    name: String(row["name"]),
    schedule: String(row["schedule"]),
    script: String(row["script"]),
    allowedTools: parseJsonSafe<Array<string>>(row["allowed_tools_json"], []),
    stateJson: String(row["state_json"]),
    lastStatus: String(row["last_status"]) as Automation["lastStatus"],
    lastRunAtIso: row["last_run_at_iso"] ? String(row["last_run_at_iso"]) : null,
    lastTokens: Number(row["last_tokens"] ?? 0),
    lastPrompt: row["last_prompt"] ? String(row["last_prompt"]) : null,
    lastOutput: String(row["last_output"] ?? ""),
    runCount: Number(row["run_count"] ?? 0)
  })

  const mapSession = (row: Record<string, unknown>): AuthSessionRow => ({
    id: String(row["id"]),
    userLabel: String(row["user_label"]),
    refreshTokenHash: String(row["refresh_token_hash"]),
    previousRefreshHash: row["previous_refresh_hash"] ? String(row["previous_refresh_hash"]) : null,
    previousRefreshGraceUntilMs: Number(row["previous_refresh_grace_until_ms"] ?? 0),
    devicePubKeySpki: row["device_pub_key_spki"] ? String(row["device_pub_key_spki"]) : null,
    deviceKeyFingerprint: row["device_key_fingerprint"] ? String(row["device_key_fingerprint"]) : null,
    rotationCount: Number(row["rotation_count"] ?? 0),
    replayBlockedCount: Number(row["replay_blocked_count"] ?? 0),
    status: String(row["status"]) as AuthSessionRow["status"],
    createdAtIso: String(row["created_at_iso"]),
    lastRotatedAtIso: row["last_rotated_at_iso"] ? String(row["last_rotated_at_iso"]) : null
  })

  return {
    initSchemaAndSeed: () => Effect.orDie(runSchema),

    listChats: () =>
      Effect.orDie(
        db
          .query(
            `SELECT c.*, (SELECT COUNT(*) FROM chat_messages m WHERE m.chat_id = c.id) AS message_count
             FROM chats c ORDER BY c.updated_at_iso DESC`
          )
          .pipe(Effect.map((rows) => rows.map(mapChatSummary)))
      ),

    getChat: (chatId) =>
      Effect.orDie(
        db
          .query(
            `SELECT c.*, (SELECT COUNT(*) FROM chat_messages m WHERE m.chat_id = c.id) AS message_count
             FROM chats c WHERE c.id = ?`,
            [chatId]
          )
          .pipe(Effect.map((rows) => (rows[0] ? mapChatSummary(rows[0]) : null)))
      ),

    createChat: (input) =>
      Effect.orDie(
        db.transaction(
          Effect.gen(function* () {
            const id = idWithPrefix("chat")
            const now = new Date().toISOString()
            const title = (input.title?.trim() || "New thread").slice(0, 60)
            yield* db.exec(
              `INSERT INTO chats (id, title, model_id, active_message_id, updated_at_iso) VALUES (?, ?, ?, ?, ?)`,
              [id, title, input.modelId, null, now]
            )
            yield* invalidate(["workspace", "chats"])
            return {
              id,
              title,
              modelId: input.modelId,
              activeMessageId: null,
              messageCount: 0,
              hasActiveRun: false,
              updatedAtIso: now
            } satisfies ChatSummary
          })
        )
      ),

    deleteChat: (chatId) =>
      Effect.orDie(
        db.transaction(
          Effect.gen(function* () {
            yield* db.exec(`DELETE FROM chat_messages WHERE chat_id = ?`, [chatId])
            const res = yield* db.exec(`DELETE FROM chats WHERE id = ?`, [chatId])
            yield* invalidate(["workspace", "chats", `chat:${chatId}`])
            return res.rowCount > 0
          })
        )
      ),

    listMessages: (chatId) =>
      Effect.orDie(
        db
          .query(`SELECT * FROM chat_messages WHERE chat_id = ? ORDER BY created_at_iso ASC`, [chatId])
          .pipe(Effect.map((rows) => rows.map(mapMessage)))
      ),

    insertMessage: (msg) =>
      Effect.orDie(
        db.transaction(
          Effect.gen(function* () {
            const createdAtIso = msg.createdAtIso ?? new Date().toISOString()
            yield* db.exec(
              `INSERT INTO chat_messages (id, chat_id, parent_id, role, content, model_id, status, steps_json, usage_json, created_at_iso)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
              [
                msg.id,
                msg.chatId,
                msg.parentId,
                msg.role,
                msg.content,
                msg.modelId,
                msg.status,
                JSON.stringify(msg.steps),
                JSON.stringify(msg.usage),
                createdAtIso
              ]
            )
            // Auto-title fresh "New thread" chats from first 3 words of user prompt (Darklit §4.4)
            if (msg.role === "user") {
              const autoTitle = msg.content
                .trim()
                .replace(/[^\w\s-]/g, "")
                .split(/\s+/)
                .slice(0, 3)
                .join(" ")
              if (autoTitle.length > 0) {
                yield* db.exec(
                  `UPDATE chats SET title = CASE WHEN title = 'New thread' THEN ? ELSE title END, active_message_id = ?, updated_at_iso = ? WHERE id = ?`,
                  [autoTitle, msg.id, createdAtIso, msg.chatId]
                )
              } else {
                yield* db.exec(
                  `UPDATE chats SET active_message_id = ?, updated_at_iso = ? WHERE id = ?`,
                  [msg.id, createdAtIso, msg.chatId]
                )
              }
            } else {
              yield* db.exec(
                `UPDATE chats SET active_message_id = ?, updated_at_iso = ? WHERE id = ?`,
                [msg.id, createdAtIso, msg.chatId]
              )
            }
            yield* invalidate(["workspace", "chats", `chat:${msg.chatId}`])
            return { ...msg, createdAtIso }
          })
        )
      ),

    updateMessageFinal: (input) =>
      Effect.orDie(
        db.transaction(
          Effect.gen(function* () {
            const now = new Date().toISOString()
            yield* db.exec(
              `UPDATE chat_messages SET content = ?, status = ?, steps_json = ?, usage_json = ? WHERE id = ?`,
              [
                input.content,
                input.status,
                JSON.stringify(input.steps),
                JSON.stringify(input.usage),
                input.messageId
              ]
            )
            yield* db.exec(
              `UPDATE chats SET active_message_id = ?, updated_at_iso = ? WHERE id = ?`,
              [input.messageId, now, input.chatId]
            )
            yield* invalidate(["workspace", "chats", `chat:${input.chatId}`])
          })
        )
      ),

    listKnowledgeDocs: () =>
      Effect.orDie(
        db.query(`SELECT * FROM knowledge_docs ORDER BY path ASC`).pipe(Effect.map((r) => r.map(mapDoc)))
      ),

    upsertKnowledgeDoc: (input) =>
      Effect.orDie(
        db.transaction(
          Effect.gen(function* () {
            const normPath = normalizeVfsPath(input.path)
            const now = new Date().toISOString()
            const bytes = Buffer.byteLength(input.content, "utf8")
            const digest = sha256Hex(input.content)
            const existing = yield* db.query<{ readonly id: string }>(
              `SELECT id FROM knowledge_docs WHERE path = ?`,
              [normPath]
            )
            const id = existing[0]?.id ?? idWithPrefix("doc")
            if (existing[0]) {
              yield* db.exec(
                `UPDATE knowledge_docs SET title = ?, content = ?, bytes = ?, sha256 = ?, updated_at_iso = ? WHERE id = ?`,
                [input.title.trim(), input.content, bytes, digest, now, id]
              )
            } else {
              yield* db.exec(
                `INSERT INTO knowledge_docs (id, path, title, content, bytes, sha256, updated_at_iso) VALUES (?, ?, ?, ?, ?, ?, ?)`,
                [id, normPath, input.title.trim(), input.content, bytes, digest, now]
              )
            }
            yield* invalidate(["workspace", "knowledge"])
            return {
              id,
              path: normPath,
              title: input.title.trim(),
              content: input.content,
              bytes,
              sha256: digest,
              updatedAtIso: now
            } satisfies KnowledgeDoc
          })
        )
      ),

    deleteKnowledgeDoc: (id) =>
      Effect.orDie(
        db.transaction(
          Effect.gen(function* () {
            const res = yield* db.exec(`DELETE FROM knowledge_docs WHERE id = ?`, [id])
            yield* invalidate(["workspace", "knowledge"])
            return res.rowCount > 0
          })
        )
      ),

    listMemories: () =>
      Effect.orDie(
        db.query(`SELECT * FROM memories ORDER BY path ASC, updated_at_iso DESC`).pipe(Effect.map((r) => r.map(mapMemory)))
      ),

    createMemory: (input) =>
      Effect.orDie(
        db.transaction(
          Effect.gen(function* () {
            const id = idWithPrefix("mem")
            const normPath = normalizeVfsPath(input.path)
            const now = new Date().toISOString()
            yield* db.exec(
              `INSERT INTO memories (id, path, scope, kind, content, updated_at_iso) VALUES (?, ?, ?, ?, ?, ?)`,
              [id, normPath, input.scope, input.kind, input.content.trim(), now]
            )
            yield* invalidate(["workspace", "memories"])
            return {
              id,
              path: normPath,
              scope: input.scope,
              kind: input.kind,
              content: input.content.trim(),
              updatedAtIso: now
            } satisfies MemoryItem
          })
        )
      ),

    deleteMemory: (id) =>
      Effect.orDie(
        db.transaction(
          Effect.gen(function* () {
            const res = yield* db.exec(`DELETE FROM memories WHERE id = ?`, [id])
            yield* invalidate(["workspace", "memories"])
            return res.rowCount > 0
          })
        )
      ),

    listArtifacts: () =>
      Effect.orDie(
        db.query(`SELECT * FROM artifacts ORDER BY updated_at_iso DESC`).pipe(Effect.map((r) => r.map(mapArtifact)))
      ),

    getArtifact: (idOrSlug) =>
      Effect.orDie(
        db
          .query(`SELECT * FROM artifacts WHERE id = ? OR slug = ? LIMIT 1`, [idOrSlug, idOrSlug])
          .pipe(Effect.map((rows) => (rows[0] ? mapArtifact(rows[0]) : null)))
      ),

    upsertArtifact: (input) =>
      Effect.orDie(
        db.transaction(
          Effect.gen(function* () {
            const now = new Date().toISOString()
            const digest = sha256Hex(input.html)
            const existing = yield* db.query(
              `SELECT * FROM artifacts WHERE slug = ? LIMIT 1`,
              [input.slug]
            )
            if (existing[0]) {
              const prev = mapArtifact(existing[0])
              const nextVersion = prev.sha256 === digest ? prev.version : prev.version + 1
              yield* db.exec(
                `UPDATE artifacts SET title = ?, version = ?, sha256 = ?, html = ?, updated_at_iso = ? WHERE id = ?`,
                [input.title.trim(), nextVersion, digest, input.html, now, prev.id]
              )
              yield* invalidate(["workspace", "artifacts"])
              return {
                ...prev,
                title: input.title.trim(),
                version: nextVersion,
                sha256: digest,
                html: input.html,
                updatedAtIso: now
              }
            }
            const id = idWithPrefix("art")
            yield* db.exec(
              `INSERT INTO artifacts (id, slug, title, version, sha256, html, state_json, updated_at_iso) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
              [id, input.slug, input.title.trim(), 1, digest, input.html, "{}", now]
            )
            yield* invalidate(["workspace", "artifacts"])
            return {
              id,
              slug: input.slug,
              title: input.title.trim(),
              version: 1,
              sha256: digest,
              html: input.html,
              stateJson: "{}",
              updatedAtIso: now
            } satisfies Artifact
          })
        )
      ),

    updateArtifactState: (id, patch) =>
      Effect.orDie(
        db.transaction(
          Effect.gen(function* () {
            const rows = yield* db.query(`SELECT * FROM artifacts WHERE id = ? LIMIT 1`, [id])
            if (!rows[0]) return null
            const prev = mapArtifact(rows[0])
            const current = parseJsonSafe<Record<string, unknown>>(prev.stateJson, {})
            const merged = { ...current, ...patch }
            const serialized = JSON.stringify(merged)
            if (Buffer.byteLength(serialized, "utf8") > ARTIFACT_MAX_STATE_BYTES) {
              return prev
            }
            const now = new Date().toISOString()
            yield* db.exec(`UPDATE artifacts SET state_json = ?, updated_at_iso = ? WHERE id = ?`, [
              serialized,
              now,
              id
            ])
            yield* invalidate(["workspace", "artifacts"])
            return { ...prev, stateJson: serialized, updatedAtIso: now }
          })
        )
      ),

    listAutomations: () =>
      Effect.orDie(
        db.query(`SELECT * FROM automations ORDER BY name ASC`).pipe(Effect.map((r) => r.map(mapAutomation)))
      ),

    getAutomation: (id) =>
      Effect.orDie(
        db
          .query(`SELECT * FROM automations WHERE id = ? LIMIT 1`, [id])
          .pipe(Effect.map((rows) => (rows[0] ? mapAutomation(rows[0]) : null)))
      ),

    createAutomation: (input) =>
      Effect.orDie(
        db.transaction(
          Effect.gen(function* () {
            const id = idWithPrefix("auto")
            const check = validateAutomationScript(input.script)
            yield* db.exec(
              `INSERT INTO automations (id, name, schedule, script, allowed_tools_json, state_json, last_status, last_run_at_iso, last_tokens, last_prompt, last_output, run_count)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
              [
                id,
                input.name.trim(),
                input.schedule.trim(),
                input.script,
                JSON.stringify(check.allowedTools),
                "{}",
                "idle",
                null,
                0,
                null,
                check.ok ? "Ready" : (check.error ?? "Invalid script"),
                0
              ]
            )
            yield* invalidate(["workspace", "automations"])
            return {
              id,
              name: input.name.trim(),
              schedule: input.schedule.trim(),
              script: input.script,
              allowedTools: check.allowedTools,
              stateJson: "{}",
              lastStatus: "idle",
              lastRunAtIso: null,
              lastTokens: 0,
              lastPrompt: null,
              lastOutput: check.ok ? "Ready" : (check.error ?? "Invalid script"),
              runCount: 0
            } satisfies Automation
          })
        )
      ),

    recordAutomationRun: (input) =>
      Effect.orDie(
        db.transaction(
          Effect.gen(function* () {
            const now = new Date().toISOString()
            yield* db.exec(
              `UPDATE automations
               SET state_json = ?, last_status = ?, last_run_at_iso = ?, last_tokens = ?, last_prompt = ?, last_output = ?, run_count = run_count + 1
               WHERE id = ?`,
              [
                input.stateJson,
                input.status,
                now,
                input.tokens,
                input.prompt,
                input.output,
                input.id
              ]
            )
            const rows = yield* db.query(`SELECT * FROM automations WHERE id = ? LIMIT 1`, [input.id])
            yield* invalidate(["workspace", "automations"])
            return rows[0] ? mapAutomation(rows[0]) : null
          })
        )
      ),

    createAuthSession: (userLabel) =>
      Effect.orDie(
        db.transaction(
          Effect.gen(function* () {
            const id = idWithPrefix("ses")
            const refreshToken = crypto.randomBytes(32).toString("base64url")
            const refreshHash = sha256Base64Url(refreshToken)
            const now = new Date().toISOString()
            yield* db.exec(
              `INSERT INTO auth_sessions
               (id, user_label, refresh_token_hash, previous_refresh_hash, previous_refresh_grace_until_ms,
                device_pub_key_spki, device_key_fingerprint, rotation_count, replay_blocked_count,
                status, created_at_iso, last_rotated_at_iso)
               VALUES (?, ?, ?, NULL, 0, NULL, NULL, 0, 0, 'unbound', ?, NULL)`,
              [id, userLabel, refreshHash, now]
            )
            const session: AuthSessionRow = {
              id,
              userLabel,
              refreshTokenHash: refreshHash,
              previousRefreshHash: null,
              previousRefreshGraceUntilMs: 0,
              devicePubKeySpki: null,
              deviceKeyFingerprint: null,
              rotationCount: 0,
              replayBlockedCount: 0,
              status: "unbound",
              createdAtIso: now,
              lastRotatedAtIso: null
            }
            yield* invalidate(["workspace", "session"])
            return { session, refreshToken }
          })
        )
      ),

    getAuthSession: (sessionId) =>
      Effect.orDie(
        db
          .query(`SELECT * FROM auth_sessions WHERE id = ? LIMIT 1`, [sessionId])
          .pipe(Effect.map((rows) => (rows[0] ? mapSession(rows[0]) : null)))
      ),

    bindAuthSessionKey: (sessionId, spkiBase64Url) =>
      Effect.orDie(
        db.transaction(
          Effect.gen(function* () {
            const fingerprint = fingerprintPublicKeySpki(spkiBase64Url)
            yield* db.exec(
              `UPDATE auth_sessions
               SET device_pub_key_spki = ?, device_key_fingerprint = ?, status = 'active'
               WHERE id = ? AND status != 'revoked'`,
              [spkiBase64Url, fingerprint, sessionId]
            )
            const rows = yield* db.query(`SELECT * FROM auth_sessions WHERE id = ? LIMIT 1`, [
              sessionId
            ])
            yield* invalidate(["workspace", "session"])
            return rows[0] ? mapSession(rows[0]) : null
          })
        )
      ),

    rotateRefreshTokenAtomic: (sessionId, presentedRefreshToken, nowMs = Date.now()) =>
      Effect.orDie(
        db.transaction(
          Effect.gen(function* () {
            const rows = yield* db.query(`SELECT * FROM auth_sessions WHERE id = ? LIMIT 1`, [
              sessionId
            ])
            if (!rows[0]) {
              return { outcome: "not_found" as const, session: null }
            }
            const current = mapSession(rows[0])
            if (current.status === "revoked") {
              return { outcome: "revoked" as const, session: current }
            }

            const presentedHash = sha256Base64Url(presentedRefreshToken)
            // Atomic conditional UPDATE on exact current refresh_token_hash
            if (presentedHash === current.refreshTokenHash) {
              const newRefreshToken = crypto.randomBytes(32).toString("base64url")
              const newHash = sha256Base64Url(newRefreshToken)
              const nowIso = new Date(nowMs).toISOString()
              const graceUntil = nowMs + REFRESH_RETRY_WINDOW_MS
              const upd = yield* db.exec(
                `UPDATE auth_sessions
                 SET refresh_token_hash = ?, previous_refresh_hash = ?, previous_refresh_grace_until_ms = ?,
                     rotation_count = rotation_count + 1, last_rotated_at_iso = ?
                 WHERE id = ? AND refresh_token_hash = ? AND status != 'revoked'`,
                [newHash, current.refreshTokenHash, graceUntil, nowIso, sessionId, current.refreshTokenHash]
              )
              if (upd.rowCount === 1) {
                const updatedRows = yield* db.query(`SELECT * FROM auth_sessions WHERE id = ?`, [
                  sessionId
                ])
                yield* invalidate(["workspace", "session"])
                return {
                  outcome: "rotated" as const,
                  session: updatedRows[0] ? mapSession(updatedRows[0]) : current,
                  newRefreshToken
                }
              }
            }

            // Within 30s network-retry grace window?
            if (
              current.previousRefreshHash !== null &&
              presentedHash === current.previousRefreshHash &&
              nowMs <= current.previousRefreshGraceUntilMs
            ) {
              return { outcome: "retry_window" as const, session: current }
            }

            // Refresh token replay detected -> atomic kill switch revokes entire session!
            yield* db.exec(
              `UPDATE auth_sessions
               SET status = 'revoked', replay_blocked_count = replay_blocked_count + 1
               WHERE id = ?`,
              [sessionId]
            )
            const revokedRows = yield* db.query(`SELECT * FROM auth_sessions WHERE id = ?`, [
              sessionId
            ])
            yield* invalidate(["workspace", "session"])
            return {
              outcome: "replay_revoked" as const,
              session: revokedRows[0] ? mapSession(revokedRows[0]) : current
            }
          })
        )
      ),

    revokeAuthSession: (sessionId) =>
      Effect.orDie(
        db.transaction(
          Effect.gen(function* () {
            yield* db.exec(`UPDATE auth_sessions SET status = 'revoked' WHERE id = ?`, [sessionId])
            yield* invalidate(["workspace", "session"])
          })
        )
      ),

    toSessionInfo: (row, secureCookieActive) => {
      if (!row) {
        return {
          sessionId: null,
          authenticated: false,
          bound: false,
          deviceKeyFingerprint: null,
          rotationCount: 0,
          status: "unbound",
          lastRotatedAtIso: null,
          replayBlockedCount: 0,
          secureCookieActive
        }
      }
      return {
        sessionId: row.id,
        authenticated: row.status !== "revoked",
        bound: row.devicePubKeySpki !== null && row.status === "active",
        deviceKeyFingerprint: row.deviceKeyFingerprint,
        rotationCount: row.rotationCount,
        status: row.status,
        lastRotatedAtIso: row.lastRotatedAtIso,
        replayBlockedCount: row.replayBlockedCount,
        secureCookieActive
      }
    }
  }
}

export function makeWorkspaceStoreLayer(
  invalidator?: LiveQueryInvalidatorApi | undefined
): Layer.Layer<WorkspaceStore, never, Db> {
  return Layer.effect(
    WorkspaceStore,
    Effect.gen(function* () {
      const db = yield* Db
      const store = makeWorkspaceStore(db, invalidator)
      yield* store.initSchemaAndSeed()
      return store
    })
  )
}
