/**
 * Effuse SQLite Workspace Store (`@openagentsinc/effuse/server` `Db` + `LiveQueryInvalidator`)
 *
 * Full Open WebUI-class normalized persistence in transactional SQLite:
 * - `folders`, `chats` (pin/archive/folder/compareModel/params), `chat_messages` (parent tree + reasoning + compaction)
 * - `model_presets`, `prompt_templates`, `skills` (virtual POSIX files), `workspace_tools` (versioned + Valves)
 * - `notes` (versioned Markdown + AI co-edit), `canvases` (node/edge graph + live AI peer merge)
 * - `channels` & `channel_messages` (live WebSocket rooms), `timers` (durable one-shot reminders)
 * - `knowledge_docs`, `memories` (4-tier path-hierarchical), `artifacts`, `automations`, `auth_sessions`, and per-key `config`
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
  AttachmentItem,
  Automation,
  CanvasBoard,
  CanvasEdge,
  CanvasNode,
  ChannelMessage,
  ChannelRoom,
  ChatMessage,
  ChatSummary,
  ConnectionConfig,
  Folder,
  KnowledgeDoc,
  MemoryItem,
  ModelPreset,
  NoteDoc,
  PromptTemplate,
  SessionBindingInfo,
  SkillFile,
  SkillPackage,
  TimerReminder,
  ToolStep,
  WorkspaceTool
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

  // Per-key Config & Connections (OWUI models/config.py)
  readonly getConfigValue: (key: string) => Effect.Effect<string | null>
  readonly setConfigValue: (key: string, value: string) => Effect.Effect<void>
  readonly getConnectionConfig: (env: Readonly<Record<string, string | undefined>>) => Effect.Effect<ConnectionConfig>
  readonly resolveEffectiveApiKeys: (env: Readonly<Record<string, string | undefined>>) => Effect.Effect<{
    readonly openagentsApiBase: string
    readonly openagentsApiKey: string
    readonly customOpenAiBase: string
    readonly customOpenAiKey: string
    readonly ollamaBase: string
  }>

  // Folders
  readonly listFolders: () => Effect.Effect<ReadonlyArray<Folder>>
  readonly createFolder: (input: { readonly name: string; readonly systemPrompt?: string | undefined }) => Effect.Effect<Folder>
  readonly deleteFolder: (id: string) => Effect.Effect<boolean>

  // Chats & Normalized Branching Message Graph
  readonly listChats: (query?: string | undefined) => Effect.Effect<ReadonlyArray<ChatSummary>>
  readonly getChat: (chatId: string) => Effect.Effect<ChatSummary | null>
  readonly createChat: (input: {
    readonly title?: string | undefined
    readonly modelId: string
    readonly compareModelId?: string | null | undefined
    readonly folderId?: string | null | undefined
    readonly systemPrompt?: string | undefined
    readonly temperature?: number | undefined
    readonly maxTokens?: number | undefined
  }) => Effect.Effect<ChatSummary>
  readonly updateChat: (
    chatId: string,
    patch: {
      readonly title?: string | undefined
      readonly modelId?: string | undefined
      readonly compareModelId?: string | null | undefined
      readonly folderId?: string | null | undefined
      readonly pinned?: boolean | undefined
      readonly archived?: boolean | undefined
      readonly systemPrompt?: string | undefined
      readonly temperature?: number | undefined
      readonly maxTokens?: number | undefined
      readonly activeMessageId?: string | null | undefined
    }
  ) => Effect.Effect<ChatSummary | null>
  readonly forkChatAtMessage: (chatId: string, messageId: string) => Effect.Effect<ChatSummary | null>
  readonly deleteChat: (chatId: string) => Effect.Effect<boolean>
  readonly listMessages: (chatId: string) => Effect.Effect<ReadonlyArray<ChatMessage>>
  readonly insertMessage: (
    msg: Omit<ChatMessage, "createdAtIso" | "reasoning" | "attachments" | "isCompaction"> & {
      readonly createdAtIso?: string | undefined
      readonly reasoning?: string | undefined
      readonly attachments?: ReadonlyArray<AttachmentItem> | undefined
      readonly isCompaction?: boolean | undefined
    }
  ) => Effect.Effect<ChatMessage>
  readonly updateMessageFinal: (input: {
    readonly messageId: string
    readonly chatId: string
    readonly content: string
    readonly reasoning?: string | undefined
    readonly status: "done" | "cancelled" | "error"
    readonly steps: ReadonlyArray<ToolStep>
    readonly usage: { readonly inputTokens: number; readonly outputTokens: number; readonly cachedInputTokens: number }
  }) => Effect.Effect<void>
  readonly deleteMessage: (chatId: string, messageId: string) => Effect.Effect<boolean>

  // Model Presets (Workspace Models)
  readonly listModelPresets: () => Effect.Effect<ReadonlyArray<ModelPreset>>
  readonly getModelPresetBySlug: (slug: string) => Effect.Effect<ModelPreset | null>
  readonly upsertModelPreset: (input: {
    readonly slug: string
    readonly name: string
    readonly baseModelId: string
    readonly systemPrompt: string
    readonly temperature?: number | undefined
    readonly maxTokens?: number | undefined
    readonly knowledgePaths?: ReadonlyArray<string> | undefined
    readonly skillSlugs?: ReadonlyArray<string> | undefined
    readonly enabledTools?: ReadonlyArray<string> | undefined
  }) => Effect.Effect<ModelPreset>
  readonly deleteModelPreset: (id: string) => Effect.Effect<boolean>

  // Prompt Templates (/command)
  readonly listPrompts: () => Effect.Effect<ReadonlyArray<PromptTemplate>>
  readonly upsertPrompt: (input: { readonly command: string; readonly title: string; readonly content: string }) => Effect.Effect<PromptTemplate>
  readonly deletePrompt: (id: string) => Effect.Effect<boolean>

  // Skills ($skill progressive disclosure)
  readonly listSkills: () => Effect.Effect<ReadonlyArray<SkillPackage>>
  readonly getSkillBySlug: (slug: string) => Effect.Effect<SkillPackage | null>
  readonly upsertSkill: (input: {
    readonly slug: string
    readonly name: string
    readonly summary: string
    readonly files: ReadonlyArray<SkillFile>
  }) => Effect.Effect<SkillPackage>

  // Workspace Tools (Sandboxed + Valves)
  readonly listWorkspaceTools: () => Effect.Effect<ReadonlyArray<WorkspaceTool>>
  readonly getWorkspaceToolBySlug: (slug: string) => Effect.Effect<WorkspaceTool | null>
  readonly upsertWorkspaceTool: (input: {
    readonly slug: string
    readonly name: string
    readonly description: string
    readonly script: string
    readonly valvesJson?: string | undefined
    readonly enabled?: boolean | undefined
  }) => Effect.Effect<WorkspaceTool>

  // Notes (Markdown + Live AI Co-edit)
  readonly listNotes: () => Effect.Effect<ReadonlyArray<NoteDoc>>
  readonly getNote: (id: string) => Effect.Effect<NoteDoc | null>
  readonly upsertNote: (input: { readonly id?: string | undefined; readonly title: string; readonly markdown: string }) => Effect.Effect<NoteDoc>
  readonly deleteNote: (id: string) => Effect.Effect<boolean>

  // Canvas (Interactive Graph + AI-as-Peer Merge)
  readonly listCanvases: () => Effect.Effect<ReadonlyArray<CanvasBoard>>
  readonly getCanvas: (id: string) => Effect.Effect<CanvasBoard | null>
  readonly upsertCanvas: (input: {
    readonly id?: string | undefined
    readonly title: string
    readonly nodes: ReadonlyArray<CanvasNode>
    readonly edges: ReadonlyArray<CanvasEdge>
  }) => Effect.Effect<CanvasBoard>
  readonly mergeCanvasPeerOps: (input: {
    readonly canvasId: string
    readonly addNodes?: ReadonlyArray<CanvasNode> | undefined
    readonly addEdges?: ReadonlyArray<CanvasEdge> | undefined
  }) => Effect.Effect<CanvasBoard | null>

  // Live Channels
  readonly listChannels: () => Effect.Effect<ReadonlyArray<ChannelRoom>>
  readonly createChannel: (input: { readonly slug: string; readonly name: string; readonly description: string }) => Effect.Effect<ChannelRoom>
  readonly listChannelMessages: (channelId: string) => Effect.Effect<ReadonlyArray<ChannelMessage>>
  readonly postChannelMessage: (input: {
    readonly channelId: string
    readonly author: string
    readonly role: "human" | "assistant"
    readonly content: string
  }) => Effect.Effect<ChannelMessage>

  // Timers
  readonly listTimers: () => Effect.Effect<ReadonlyArray<TimerReminder>>
  readonly createTimer: (input: {
    readonly chatId: string | null
    readonly label: string
    readonly prompt: string
    readonly delaySeconds: number
  }) => Effect.Effect<TimerReminder>
  readonly cancelTimer: (id: string) => Effect.Effect<boolean>

  // Knowledge, Memory, Artifacts, Automations, Auth Sessions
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

function maskKey(raw: string): string {
  const clean = raw.trim()
  if (clean.length === 0) return "Not set"
  if (clean.length <= 8) return "••••"
  return `${clean.slice(0, 5)}•••${clean.slice(-4)}`
}

export function makeWorkspaceStore(
  db: DbApi,
  invalidator?: LiveQueryInvalidatorApi | undefined
): WorkspaceStoreApi {
  const invalidate = (topics: ReadonlyArray<string>): Effect.Effect<void> =>
    invalidator ? Effect.asVoid(invalidator.invalidateTopics(topics)) : Effect.void

  const ensureColumn = (table: string, column: string, definition: string) =>
    Effect.gen(function* () {
      const cols = yield* db.query<{ readonly name: string }>(`PRAGMA table_info(${table})`)
      if (!cols.some((c) => c.name === column)) {
        yield* db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`)
      }
    })

  const runSchema = Effect.gen(function* () {
    const ddl = [
      `CREATE TABLE IF NOT EXISTS config (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL,
        updated_at_iso TEXT NOT NULL
      )`,
      `CREATE TABLE IF NOT EXISTS folders (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        system_prompt TEXT NOT NULL,
        updated_at_iso TEXT NOT NULL
      )`,
      `CREATE TABLE IF NOT EXISTS chats (
        id TEXT PRIMARY KEY,
        title TEXT NOT NULL,
        model_id TEXT NOT NULL,
        compare_model_id TEXT,
        folder_id TEXT,
        pinned INTEGER NOT NULL DEFAULT 0,
        archived INTEGER NOT NULL DEFAULT 0,
        system_prompt TEXT NOT NULL DEFAULT '',
        temperature REAL NOT NULL DEFAULT 0.7,
        max_tokens INTEGER NOT NULL DEFAULT 4096,
        active_message_id TEXT,
        updated_at_iso TEXT NOT NULL
      )`,
      `CREATE TABLE IF NOT EXISTS chat_messages (
        id TEXT PRIMARY KEY,
        chat_id TEXT NOT NULL,
        parent_id TEXT,
        role TEXT NOT NULL,
        content TEXT NOT NULL,
        reasoning TEXT NOT NULL DEFAULT '',
        model_id TEXT NOT NULL,
        status TEXT NOT NULL,
        steps_json TEXT NOT NULL,
        attachments_json TEXT NOT NULL DEFAULT '[]',
        is_compaction INTEGER NOT NULL DEFAULT 0,
        usage_json TEXT NOT NULL,
        created_at_iso TEXT NOT NULL
      )`,
      `CREATE INDEX IF NOT EXISTS idx_chat_messages_chat ON chat_messages(chat_id, created_at_iso)`,
      `CREATE TABLE IF NOT EXISTS model_presets (
        id TEXT PRIMARY KEY,
        slug TEXT NOT NULL UNIQUE,
        name TEXT NOT NULL,
        base_model_id TEXT NOT NULL,
        system_prompt TEXT NOT NULL,
        temperature REAL NOT NULL,
        max_tokens INTEGER NOT NULL,
        knowledge_paths_json TEXT NOT NULL,
        skill_slugs_json TEXT NOT NULL,
        enabled_tools_json TEXT NOT NULL,
        updated_at_iso TEXT NOT NULL
      )`,
      `CREATE TABLE IF NOT EXISTS prompt_templates (
        id TEXT PRIMARY KEY,
        command TEXT NOT NULL UNIQUE,
        title TEXT NOT NULL,
        content TEXT NOT NULL,
        updated_at_iso TEXT NOT NULL
      )`,
      `CREATE TABLE IF NOT EXISTS skills (
        id TEXT PRIMARY KEY,
        slug TEXT NOT NULL UNIQUE,
        name TEXT NOT NULL,
        summary TEXT NOT NULL,
        files_json TEXT NOT NULL,
        updated_at_iso TEXT NOT NULL
      )`,
      `CREATE TABLE IF NOT EXISTS workspace_tools (
        id TEXT PRIMARY KEY,
        slug TEXT NOT NULL UNIQUE,
        name TEXT NOT NULL,
        description TEXT NOT NULL,
        script TEXT NOT NULL,
        valves_json TEXT NOT NULL,
        version INTEGER NOT NULL,
        enabled INTEGER NOT NULL DEFAULT 1,
        updated_at_iso TEXT NOT NULL
      )`,
      `CREATE TABLE IF NOT EXISTS notes (
        id TEXT PRIMARY KEY,
        title TEXT NOT NULL,
        markdown TEXT NOT NULL,
        version INTEGER NOT NULL,
        updated_at_iso TEXT NOT NULL
      )`,
      `CREATE TABLE IF NOT EXISTS canvases (
        id TEXT PRIMARY KEY,
        title TEXT NOT NULL,
        nodes_json TEXT NOT NULL,
        edges_json TEXT NOT NULL,
        version INTEGER NOT NULL,
        updated_at_iso TEXT NOT NULL
      )`,
      `CREATE TABLE IF NOT EXISTS channels (
        id TEXT PRIMARY KEY,
        slug TEXT NOT NULL UNIQUE,
        name TEXT NOT NULL,
        description TEXT NOT NULL,
        updated_at_iso TEXT NOT NULL
      )`,
      `CREATE TABLE IF NOT EXISTS channel_messages (
        id TEXT PRIMARY KEY,
        channel_id TEXT NOT NULL,
        author TEXT NOT NULL,
        role TEXT NOT NULL,
        content TEXT NOT NULL,
        created_at_iso TEXT NOT NULL
      )`,
      `CREATE TABLE IF NOT EXISTS timers (
        id TEXT PRIMARY KEY,
        chat_id TEXT,
        label TEXT NOT NULL,
        prompt TEXT NOT NULL,
        due_at_iso TEXT NOT NULL,
        status TEXT NOT NULL
      )`,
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
        pinned_home INTEGER NOT NULL DEFAULT 0,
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

    // Forward-only column migrations for upgraded existing DBs
    for (const [table, column, definition] of [
      ["chats", "compare_model_id", "TEXT"],
      ["chats", "folder_id", "TEXT"],
      ["chats", "pinned", "INTEGER NOT NULL DEFAULT 0"],
      ["chats", "archived", "INTEGER NOT NULL DEFAULT 0"],
      ["chats", "system_prompt", "TEXT NOT NULL DEFAULT ''"],
      ["chats", "temperature", "REAL NOT NULL DEFAULT 0.7"],
      ["chats", "max_tokens", "INTEGER NOT NULL DEFAULT 4096"],
      ["chat_messages", "reasoning", "TEXT NOT NULL DEFAULT ''"],
      ["chat_messages", "attachments_json", "TEXT NOT NULL DEFAULT '[]'"],
      ["chat_messages", "is_compaction", "INTEGER NOT NULL DEFAULT 0"],
      ["artifacts", "pinned_home", "INTEGER NOT NULL DEFAULT 0"]
    ] as const) {
      yield* ensureColumn(table, column, definition)
    }

    const now = new Date().toISOString()

    // Seed Folders
    const existingFolders = yield* db.query<{ readonly cnt: number }>("SELECT COUNT(*) AS cnt FROM folders")
    if ((existingFolders[0]?.cnt ?? 0) === 0) {
      yield* db.exec(
        `INSERT INTO folders (id, name, system_prompt, updated_at_iso) VALUES (?, ?, ?, ?), (?, ?, ?, ?)`,
        [
          "fld_eng",
          "Engineering",
          "Prefer exact file paths, Effect 4.2.0 idioms, and concise code diffs.",
          now,
          "fld_research",
          "Research",
          "Cite evidence from Knowledge docs with kb_exec before drawing conclusions.",
          now
        ]
      )
    }

    // Seed Knowledge Docs
    const existingDocs = yield* db.query<{ readonly cnt: number }>("SELECT COUNT(*) AS cnt FROM knowledge_docs")
    if ((existingDocs[0]?.cnt ?? 0) === 0) {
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
          `INSERT INTO knowledge_docs (id, path, title, content, bytes, sha256, updated_at_iso) VALUES (?, ?, ?, ?, ?, ?, ?)`,
          [d.id, d.path, d.title, d.content, Buffer.byteLength(d.content, "utf8"), sha256Hex(d.content), now]
        )
      }
    }

    // Seed Memories
    const existingMem = yield* db.query<{ readonly cnt: number }>("SELECT COUNT(*) AS cnt FROM memories")
    if ((existingMem[0]?.cnt ?? 0) === 0) {
      const seedMemories = [
        ["mem_1", "/preferences/theme", "account", "user", "Always render interfaces in Darklit v2 (#000000 void, Psionic Sans, Ring glyphs)."],
        ["mem_2", "/workspace/effuse", "folder", "context", "Effuse apps use EffuseApp.define, EffusePage SSR, and RFC 6455 LiveQuery WebSockets."],
        ["mem_3", "/workspace/effuse/security", "folder", "context", "Session refresh uses ECDSA P-256 browser binding with HTTP 428 challenge-response."],
        ["mem_4", "/projects/api-routing", "account", "context", "All Google/Gemini inference routes through https://openagents.com/api/v1."]
      ]
      for (const [id, p, scope, kind, content] of seedMemories) {
        yield* db.exec(
          `INSERT INTO memories (id, path, scope, kind, content, updated_at_iso) VALUES (?, ?, ?, ?, ?, ?)`,
          [id, p, scope, kind, content, now]
        )
      }
    }

    // Seed Model Presets
    const existingPresets = yield* db.query<{ readonly cnt: number }>("SELECT COUNT(*) AS cnt FROM model_presets")
    if ((existingPresets[0]?.cnt ?? 0) === 0) {
      yield* db.exec(
        `INSERT INTO model_presets (id, slug, name, base_model_id, system_prompt, temperature, max_tokens, knowledge_paths_json, skill_slugs_json, enabled_tools_json, updated_at_iso)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?), (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          "mdl_architect",
          "effuse-architect",
          "Effuse Architect",
          "google/gemini-4-neon",
          "You are a principal Effect 4.2.0 & Effuse architect. Always inspect /architecture/effuse-runtime.md with kb_exec and output concise typed code.",
          0.3,
          8192,
          JSON.stringify(["/architecture/effuse-runtime.md"]),
          JSON.stringify(["effuse-patterns"]),
          JSON.stringify(["kb_exec", "recall_memory", "save_artifact", "manage_canvas"]),
          now,
          "mdl_auditor",
          "security-auditor",
          "Security Auditor",
          "google/gemini-4-carbon",
          "You audit authentication, CSP sandboxes, SSRF boundaries, and concurrency races. Cite exact invariants.",
          0.1,
          8192,
          JSON.stringify(["/runbooks/session-binding.md"]),
          JSON.stringify(["security-review"]),
          JSON.stringify(["kb_exec", "recall_memory", "manage_note"]),
          now
        ]
      )
    }

    // Seed Prompt Templates (/commands)
    const existingPrompts = yield* db.query<{ readonly cnt: number }>("SELECT COUNT(*) AS cnt FROM prompt_templates")
    if ((existingPrompts[0]?.cnt ?? 0) === 0) {
      const seedPrompts = [
        ["prm_review", "/review", "Code Review", "Review {{topic}} for correctness, concurrency races, and Darklit v2 compliance. List only concrete findings."],
        ["prm_arch", "/arch", "Architecture Map", "Inspect the Knowledge Base with kb_exec and map {{system}} onto a Canvas node/edge graph using manage_canvas."],
        ["prm_brief", "/brief", "Executive Brief", "Summarize {{subject}} in 3 crisp bullets with exact numbers and zero filler."],
        ["prm_widget", "/widget", "Build Artifact", "Create an interactive Darklit v2 HTML artifact for {{idea}} using save_artifact with persistent window.effuseArtifact state."]
      ]
      for (const [id, command, title, content] of seedPrompts) {
        yield* db.exec(
          `INSERT INTO prompt_templates (id, command, title, content, updated_at_iso) VALUES (?, ?, ?, ?, ?)`,
          [id, command, title, content, now]
        )
      }
    }

    // Seed Skills ($skill packages)
    const existingSkills = yield* db.query<{ readonly cnt: number }>("SELECT COUNT(*) AS cnt FROM skills")
    if ((existingSkills[0]?.cnt ?? 0) === 0) {
      yield* db.exec(
        `INSERT INTO skills (id, slug, name, summary, files_json, updated_at_iso)
         VALUES (?, ?, ?, ?, ?, ?), (?, ?, ?, ?, ?, ?)`,
        [
          "skl_effuse",
          "effuse-patterns",
          "Effuse Patterns",
          "Effect 4.2.0 Context.Service, EffusePage SSR, and RFC 6455 LiveQuery recipes.",
          JSON.stringify([
            {
              path: "SKILL.md",
              content: "# Effuse Patterns\n\n- Use `EffuseApp.define` + `EffusePage.define` on `effect/ui/html`.\n- Bridge SQLite `db.transaction` to `LiveQueryInvalidator` for afterCommit push.\n- Keep `@openagentsinc/effuse/page` free of `node:*` imports."
            },
            {
              path: "references/livequery.md",
              content: "# LiveQuery Recipe\n\nDefine `LiveQuery.define({ name, argsSchema, resultSchema, topics, run })` and watch from the browser via `createEffuseLiveClient`."
            }
          ]),
          now,
          "skl_security",
          "security-review",
          "Security Review",
          "Checklist for ECDSA P-256 session binding, closed CSP, and sandbox resource limits.",
          JSON.stringify([
            {
              path: "SKILL.md",
              content: "# Security Review Checklist\n\n1. Verify `Secure` + `HttpOnly` cookies over HTTPS/X-Forwarded-Proto.\n2. Enforce server-derived closed CSP on all artifact iframes.\n3. Cap CPU time, memory/log size, and static tool allowlists in every sandbox."
            }
          ]),
          now
        ]
      )
    }

    // Seed Workspace Tools (Sandboxed JS + Valves)
    const existingTools = yield* db.query<{ readonly cnt: number }>("SELECT COUNT(*) AS cnt FROM workspace_tools")
    if ((existingTools[0]?.cnt ?? 0) === 0) {
      yield* db.exec(
        `INSERT INTO workspace_tools (id, slug, name, description, script, valves_json, version, enabled, updated_at_iso)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?), (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          "tol_cost",
          "ga_cost_calc",
          "GA Cost Calculator",
          "Computes published vendor GA token cost in USD for Gemini Neon, Carbon, or Helium.",
          `const rates = { neon: [3, 15], carbon: [4, 20], helium: [1.5, 7.5] };\nconst tier = rates[String(args.model || "neon").toLowerCase()] || rates.neon;\nconst inCost = (Number(args.inputTokens || 0) / 1e6) * tier[0];\nconst outCost = (Number(args.outputTokens || 0) / 1e6) * tier[1];\nreturn { usd: Number((inCost + outCost).toFixed(6)), formatted: "$" + (inCost + outCost).toFixed(4), currency: valves.currency || "USD" };`,
          JSON.stringify({ currency: "USD" }),
          1,
          1,
          now,
          "tol_word_budget",
          "darklit_word_check",
          "Darklit Word Gate",
          "Checks UI copy against Darklit v2 slot word budgets (button <=3, heading <=4, status <=10).",
          `const limits = { button: 3, heading: 4, label: 4, placeholder: 5, status: 10 };\nconst words = String(args.text || "").trim().split(/\\s+/).filter(Boolean).length;\nconst limit = limits[String(args.slot || "heading")] || 4;\nreturn { words, limit, pass: words <= limit };`,
          JSON.stringify({ strict: true }),
          1,
          1,
          now
        ]
      )
    }

    // Seed Notes
    const existingNotes = yield* db.query<{ readonly cnt: number }>("SELECT COUNT(*) AS cnt FROM notes")
    if ((existingNotes[0]?.cnt ?? 0) === 0) {
      yield* db.exec(
        `INSERT INTO notes (id, title, markdown, version, updated_at_iso) VALUES (?, ?, ?, ?, ?), (?, ?, ?, ?, ?)`,
        [
          "note_roadmap",
          "Workspace Architecture",
          [
            "# Workspace Architecture",
            "",
            "This workspace merges **Open WebUI's full multi-object AI suite** with **Effuse** and **Darklit v2**:",
            "",
            "- **Multi-Model Arena:** Run two models side by side over detached Effuse background fibers.",
            "- **Branching Graph:** Edit any prompt or regenerate any reply without losing prior branches.",
            "- **Live Peer Canvas & Notes:** AI tools edit the live document directly without closing rooms.",
            "- **Hardened Security:** Non-extractable Web Crypto P-256 session binding + closed-CSP artifacts + default-ON VM tool sandboxing."
          ].join("\n"),
          1,
          now,
          "note_scratch",
          "Meeting Notes",
          "# Daily Notes\n\n- Verify live SSE streaming on `https://openagents.com/api/v1`.\n- Test `#knowledge` and `$skill` attachments in the composer.",
          1,
          now
        ]
      )
    }

    // Seed Interactive Canvas
    const existingCanvas = yield* db.query<{ readonly cnt: number }>("SELECT COUNT(*) AS cnt FROM canvases")
    if ((existingCanvas[0]?.cnt ?? 0) === 0) {
      const seedNodes: Array<CanvasNode> = [
        { id: "n1", label: "Browser Client", body: "Effect UI + Web Crypto P-256", x: 24, y: 140, kind: "concept" },
        { id: "n2", label: "Effuse Kernel", body: "SSR + RFC 6455 WS + LiveQuery", x: 336, y: 140, kind: "agent" },
        { id: "n3", label: "SQLite Store", body: "Normalized Graph + afterCommit", x: 652, y: 34, kind: "data" },
        { id: "n4", label: "OpenAgents API", body: "openagents.com/api/v1 SSE", x: 652, y: 152, kind: "agent" },
        { id: "n5", label: "kb_exec & Tools", body: "Sandboxed VFS + VM Runtime", x: 336, y: 292, kind: "note" }
      ]
      const seedEdges: Array<CanvasEdge> = [
        { id: "e1", from: "n1", to: "n2", label: "WSS / HTTP 428" },
        { id: "e2", from: "n2", to: "n3", label: "BEGIN IMMEDIATE" },
        { id: "e3", from: "n2", to: "n4", label: "SSE stream" },
        { id: "e4", from: "n2", to: "n5", label: "Tool.make" }
      ]
      yield* db.exec(
        `INSERT INTO canvases (id, title, nodes_json, edges_json, version, updated_at_iso) VALUES (?, ?, ?, ?, ?, ?)`,
        ["cnv_main", "Effuse System Map", JSON.stringify(seedNodes), JSON.stringify(seedEdges), 1, now]
      )
    }

    // Seed Channels
    const existingChannels = yield* db.query<{ readonly cnt: number }>("SELECT COUNT(*) AS cnt FROM channels")
    if ((existingChannels[0]?.cnt ?? 0) === 0) {
      yield* db.exec(
        `INSERT INTO channels (id, slug, name, description, updated_at_iso) VALUES (?, ?, ?, ?, ?), (?, ?, ?, ?, ?)`,
        [
          "chn_general",
          "general",
          "#general",
          "Live workspace room — mention @assistant for AI replies.",
          now,
          "chn_ops",
          "ops",
          "#ops",
          "Deployments, automations, and incident triage.",
          now
        ]
      )
      yield* db.exec(
        `INSERT INTO channel_messages (id, channel_id, author, role, content, created_at_iso) VALUES (?, ?, ?, ?, ?, ?)`,
        [
          "cmsg_1",
          "chn_general",
          "Assistant",
          "assistant",
          "Channel live over Effuse RFC 6455 WebSockets. Type a message or mention `@assistant` to trigger a grounded reply.",
          now
        ]
      )
    }

    // Seed Artifacts
    const existingArt = yield* db.query<{ readonly cnt: number }>("SELECT COUNT(*) AS cnt FROM artifacts")
    if ((existingArt[0]?.cnt ?? 0) === 0) {
      const pulseHtml = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<style>
  *, *::before, *::after { box-sizing: border-box; }
  html, body { margin: 0; padding: 20px; width: 100%; height: 100%; background: #000000; color: #f5f5f7; font-family: "Psionic Sans", sans-serif; }
  .card { width: 100%; border: 1px solid rgba(255,255,255,0.12); border-radius: 12px; padding: 20px; background: #0e0e11; }
  .title { font-size: 16px; font-weight: 500; color: #f5f5f7; }
  .row { display: flex; align-items: center; justify-content: space-between; gap: 16px; margin-top: 16px; }
  .val { color: #4ade80; font-variant-numeric: tabular-nums; font-size: 24px; font-weight: 500; }
  button { background: #f5f5f7; color: #09090b; border: 0; border-radius: 8px; padding: 8px 16px; font-size: 13px; font-weight: 500; cursor: pointer; }
  .muted { color: #78787e; font-size: 13px; }
</style>
</head>
<body>
  <div class="card">
    <div class="title">Latency Budget</div>
    <div class="row"><span class="muted">Checks</span><span id="count" class="val">0</span></div>
    <div class="row"><span class="muted">Sandbox</span><span class="muted">Opaque origin · Closed CSP</span></div>
    <div class="row"><button id="inc" type="button">Record check</button></div>
  </div>
  <script>
    const countEl = document.getElementById("count");
    function render() { countEl.textContent = String(Number(window.effuseArtifact?.get("checks") || 0)); }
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
        `INSERT INTO artifacts (id, slug, title, version, sha256, html, state_json, pinned_home, updated_at_iso) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        ["art_latency", "latency-budget", "Latency Budget", 1, sha256Hex(pulseHtml), pulseHtml, JSON.stringify({ checks: 3 }), 1, now]
      )
    }

    // Seed Automations
    const existingAuto = yield* db.query<{ readonly cnt: number }>("SELECT COUNT(*) AS cnt FROM automations")
    if ((existingAuto[0]?.cnt ?? 0) === 0) {
      const silentScript = `const docs = callTool("kb_exec", { command: "find / -name *.md | wc -l" });\nconst count = Number(String(docs.stdout || "0").trim());\nlog("Knowledge docs:", count);\nreturn { state: { lastCount: count }, prompt: null };`
      const escalateScript = `const hits = callTool("kb_exec", { command: "grep -i replay /runbooks/session-binding.md" });\nconst lines = String(hits.stdout || "").split("\\n").filter(Boolean).length;\nlog("Matched replay clauses:", lines);\nconst nextRuns = Number(state.checks || 0) + 1;\nif (lines > 0) {\n  return { state: { checks: nextRuns, matchedLines: lines }, prompt: "Summarize the replay kill-switch rule in /runbooks/session-binding.md in two bullets." };\n}\nreturn { state: { checks: nextRuns }, prompt: null };`
      const c1 = validateAutomationScript(silentScript)
      const c2 = validateAutomationScript(escalateScript)
      yield* db.exec(
        `INSERT INTO automations (id, name, schedule, script, allowed_tools_json, state_json, last_status, last_run_at_iso, last_tokens, last_prompt, last_output, run_count)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?), (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          "auto_kb_watch", "Knowledge Watch", "*/5 * * * *", silentScript, JSON.stringify(c1.allowedTools), JSON.stringify({ lastCount: 3 }), "silent", null, 0, null, "Ready — returns prompt: null (0 tokens).", 0,
          "auto_security_audit", "Replay Check", "0 * * * *", escalateScript, JSON.stringify(c2.allowedTools), JSON.stringify({ checks: 0 }), "idle", null, 0, null, "Escalates only when policy clauses match.", 0
        ]
      )
    }

    // Seed Starter Chats (2 threads: one pinned in Engineering folder, one general)
    const existingChats = yield* db.query<{ readonly cnt: number }>("SELECT COUNT(*) AS cnt FROM chats")
    if ((existingChats[0]?.cnt ?? 0) === 0) {
      const chatId = "chat_welcome"
      const m1 = "msg_welcome_1"
      const m2 = "msg_welcome_2"
      yield* db.exec(
        `INSERT INTO chats (id, title, model_id, compare_model_id, folder_id, pinned, archived, system_prompt, temperature, max_tokens, active_message_id, updated_at_iso)
         VALUES (?, ?, ?, NULL, ?, 1, 0, '', 0.7, 4096, ?, ?)`,
        [chatId, "Session binding", "local/workspace-sim", "fld_eng", m2, now]
      )
      yield* db.exec(
        `INSERT INTO chat_messages (id, chat_id, parent_id, role, content, reasoning, model_id, status, steps_json, attachments_json, is_compaction, usage_json, created_at_iso)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?)`,
        [
          m1, chatId, null, "user",
          "Inspect our session binding runbook and summarize the refresh rotation rule.",
          "", "local/workspace-sim", "done", "[]",
          JSON.stringify([{ kind: "knowledge", name: "Session Binding", ref: "/runbooks/session-binding.md" }]),
          JSON.stringify({ inputTokens: 16, outputTokens: 0, cachedInputTokens: 0 }),
          now
        ]
      )
      const steps: Array<ToolStep> = [
        { id: "step_seed_1", name: "kb_exec", argsPreview: "cat /runbooks/session-binding.md", resultPreview: "4 rules · 371 bytes", status: "ok", durationMs: 2 },
        { id: "step_seed_2", name: "recall_memory", argsPreview: "/workspace/effuse/security", resultPreview: "3 tiered memories", status: "ok", durationMs: 1 }
      ]
      yield* db.exec(
        `INSERT INTO chat_messages (id, chat_id, parent_id, role, content, reasoning, model_id, status, steps_json, attachments_json, is_compaction, usage_json, created_at_iso)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, '[]', 0, ?, ?)`,
        [
          m2, chatId, m1, "assistant",
          [
            "Refresh rotation enforces two layers:",
            "",
            "- **Device binding:** Browser mints a non-extractable ECDSA P-256 keypair in IndexedDB and signs each HTTP `428` HMAC challenge.",
            "- **Atomic replay kill-switch:** Conditional SQL update rotates the refresh hash with a 30s retry window; any reuse outside that window revokes the session.",
            "",
            "```ts",
            "// Add your OpenAgents API key in Connections to stream Gemini 4 Neon / PQ4A live",
            "POST https://openagents.com/api/v1/chat/completions",
            "```"
          ].join("\n"),
          "Located /runbooks/session-binding.md via kb_exec and cross-referenced /workspace/effuse/security memory tier before summarizing the two-layer rotation rule.",
          "local/workspace-sim", "done", JSON.stringify(steps),
          JSON.stringify({ inputTokens: 84, outputTokens: 52, cachedInputTokens: 48 }),
          now
        ]
      )
    }
  })

  // ---- Mappers ----
  const mapFolder = (r: Record<string, unknown>): Folder => ({
    id: String(r["id"]),
    name: String(r["name"]),
    systemPrompt: String(r["system_prompt"] ?? ""),
    updatedAtIso: String(r["updated_at_iso"])
  })

  const mapChatSummary = (r: Record<string, unknown>): ChatSummary => ({
    id: String(r["id"]),
    title: String(r["title"]),
    modelId: String(r["model_id"]),
    compareModelId: r["compare_model_id"] ? String(r["compare_model_id"]) : null,
    folderId: r["folder_id"] ? String(r["folder_id"]) : null,
    pinned: Number(r["pinned"] ?? 0) === 1,
    archived: Number(r["archived"] ?? 0) === 1,
    systemPrompt: String(r["system_prompt"] ?? ""),
    temperature: Number(r["temperature"] ?? 0.7),
    maxTokens: Number(r["max_tokens"] ?? 4096),
    activeMessageId: r["active_message_id"] ? String(r["active_message_id"]) : null,
    messageCount: Number(r["message_count"] ?? 0),
    hasActiveRun: false,
    updatedAtIso: String(r["updated_at_iso"])
  })

  const mapMessage = (r: Record<string, unknown>): ChatMessage => ({
    id: String(r["id"]),
    chatId: String(r["chat_id"]),
    parentId: r["parent_id"] ? String(r["parent_id"]) : null,
    role: String(r["role"]) as ChatMessage["role"],
    content: String(r["content"]),
    reasoning: String(r["reasoning"] ?? ""),
    modelId: String(r["model_id"]),
    status: String(r["status"]) as ChatMessage["status"],
    steps: parseJsonSafe<Array<ToolStep>>(r["steps_json"], []),
    attachments: parseJsonSafe<Array<AttachmentItem>>(r["attachments_json"], []),
    isCompaction: Number(r["is_compaction"] ?? 0) === 1,
    usage: parseJsonSafe(r["usage_json"], { inputTokens: 0, outputTokens: 0, cachedInputTokens: 0 }),
    createdAtIso: String(r["created_at_iso"])
  })

  const mapPreset = (r: Record<string, unknown>): ModelPreset => ({
    id: String(r["id"]),
    slug: String(r["slug"]),
    name: String(r["name"]),
    baseModelId: String(r["base_model_id"]),
    systemPrompt: String(r["system_prompt"] ?? ""),
    temperature: Number(r["temperature"] ?? 0.7),
    maxTokens: Number(r["max_tokens"] ?? 4096),
    knowledgePaths: parseJsonSafe<Array<string>>(r["knowledge_paths_json"], []),
    skillSlugs: parseJsonSafe<Array<string>>(r["skill_slugs_json"], []),
    enabledTools: parseJsonSafe<Array<string>>(r["enabled_tools_json"], []),
    updatedAtIso: String(r["updated_at_iso"])
  })

  const mapPrompt = (r: Record<string, unknown>): PromptTemplate => ({
    id: String(r["id"]),
    command: String(r["command"]),
    title: String(r["title"]),
    content: String(r["content"]),
    updatedAtIso: String(r["updated_at_iso"])
  })

  const mapSkill = (r: Record<string, unknown>): SkillPackage => ({
    id: String(r["id"]),
    slug: String(r["slug"]),
    name: String(r["name"]),
    summary: String(r["summary"]),
    files: parseJsonSafe<Array<SkillFile>>(r["files_json"], []),
    updatedAtIso: String(r["updated_at_iso"])
  })

  const mapTool = (r: Record<string, unknown>): WorkspaceTool => ({
    id: String(r["id"]),
    slug: String(r["slug"]),
    name: String(r["name"]),
    description: String(r["description"]),
    script: String(r["script"]),
    valvesJson: String(r["valves_json"] ?? "{}"),
    version: Number(r["version"] ?? 1),
    enabled: Number(r["enabled"] ?? 1) === 1,
    updatedAtIso: String(r["updated_at_iso"])
  })

  const mapNote = (r: Record<string, unknown>): NoteDoc => ({
    id: String(r["id"]),
    title: String(r["title"]),
    markdown: String(r["markdown"]),
    version: Number(r["version"] ?? 1),
    updatedAtIso: String(r["updated_at_iso"])
  })

  const mapCanvas = (r: Record<string, unknown>): CanvasBoard => ({
    id: String(r["id"]),
    title: String(r["title"]),
    nodes: parseJsonSafe<Array<CanvasNode>>(r["nodes_json"], []),
    edges: parseJsonSafe<Array<CanvasEdge>>(r["edges_json"], []),
    version: Number(r["version"] ?? 1),
    updatedAtIso: String(r["updated_at_iso"])
  })

  const mapChannel = (r: Record<string, unknown>): ChannelRoom => ({
    id: String(r["id"]),
    slug: String(r["slug"]),
    name: String(r["name"]),
    description: String(r["description"] ?? ""),
    updatedAtIso: String(r["updated_at_iso"])
  })

  const mapChannelMsg = (r: Record<string, unknown>): ChannelMessage => ({
    id: String(r["id"]),
    channelId: String(r["channel_id"]),
    author: String(r["author"]),
    role: String(r["role"]) as "human" | "assistant",
    content: String(r["content"]),
    createdAtIso: String(r["created_at_iso"])
  })

  const mapTimer = (r: Record<string, unknown>): TimerReminder => ({
    id: String(r["id"]),
    chatId: r["chat_id"] ? String(r["chat_id"]) : null,
    label: String(r["label"]),
    prompt: String(r["prompt"]),
    dueAtIso: String(r["due_at_iso"]),
    status: String(r["status"]) as TimerReminder["status"]
  })

  const mapDoc = (r: Record<string, unknown>): KnowledgeDoc => ({
    id: String(r["id"]),
    path: String(r["path"]),
    title: String(r["title"]),
    content: String(r["content"]),
    bytes: Number(r["bytes"]),
    sha256: String(r["sha256"]),
    updatedAtIso: String(r["updated_at_iso"])
  })

  const mapMemory = (r: Record<string, unknown>): MemoryItem => ({
    id: String(r["id"]),
    path: String(r["path"]),
    scope: String(r["scope"]) as MemoryItem["scope"],
    kind: String(r["kind"]) as MemoryItem["kind"],
    content: String(r["content"]),
    updatedAtIso: String(r["updated_at_iso"])
  })

  const mapArtifact = (r: Record<string, unknown>): Artifact => ({
    id: String(r["id"]),
    slug: String(r["slug"]),
    title: String(r["title"]),
    version: Number(r["version"]),
    sha256: String(r["sha256"]),
    html: String(r["html"]),
    stateJson: String(r["state_json"]),
    pinnedHome: Number(r["pinned_home"] ?? 0) === 1,
    updatedAtIso: String(r["updated_at_iso"])
  })

  const mapAutomation = (r: Record<string, unknown>): Automation => ({
    id: String(r["id"]),
    name: String(r["name"]),
    schedule: String(r["schedule"]),
    script: String(r["script"]),
    allowedTools: parseJsonSafe<Array<string>>(r["allowed_tools_json"], []),
    stateJson: String(r["state_json"]),
    lastStatus: String(r["last_status"]) as Automation["lastStatus"],
    lastRunAtIso: r["last_run_at_iso"] ? String(r["last_run_at_iso"]) : null,
    lastTokens: Number(r["last_tokens"] ?? 0),
    lastPrompt: r["last_prompt"] ? String(r["last_prompt"]) : null,
    lastOutput: String(r["last_output"] ?? ""),
    runCount: Number(r["run_count"] ?? 0)
  })

  const mapSession = (r: Record<string, unknown>): AuthSessionRow => ({
    id: String(r["id"]),
    userLabel: String(r["user_label"]),
    refreshTokenHash: String(r["refresh_token_hash"]),
    previousRefreshHash: r["previous_refresh_hash"] ? String(r["previous_refresh_hash"]) : null,
    previousRefreshGraceUntilMs: Number(r["previous_refresh_grace_until_ms"] ?? 0),
    devicePubKeySpki: r["device_pub_key_spki"] ? String(r["device_pub_key_spki"]) : null,
    deviceKeyFingerprint: r["device_key_fingerprint"] ? String(r["device_key_fingerprint"]) : null,
    rotationCount: Number(r["rotation_count"] ?? 0),
    replayBlockedCount: Number(r["replay_blocked_count"] ?? 0),
    status: String(r["status"]) as AuthSessionRow["status"],
    createdAtIso: String(r["created_at_iso"]),
    lastRotatedAtIso: r["last_rotated_at_iso"] ? String(r["last_rotated_at_iso"]) : null
  })

  const getCfg = (key: string): Effect.Effect<string | null> =>
    Effect.orDie(
      db.query<{ readonly value: string }>(`SELECT value FROM config WHERE key = ? LIMIT 1`, [key]).pipe(
        Effect.map((rows) => (rows[0] ? String(rows[0].value) : null))
      )
    )

  const setCfg = (key: string, value: string): Effect.Effect<void> =>
    Effect.orDie(
      db.transaction(
        Effect.gen(function* () {
          const now = new Date().toISOString()
          yield* db.exec(
            `INSERT INTO config (key, value, updated_at_iso) VALUES (?, ?, ?)
             ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at_iso = excluded.updated_at_iso`,
            [key, value, now]
          )
          yield* invalidate(["workspace", "connections"])
        })
      )
    )

  const api: WorkspaceStoreApi = {
    initSchemaAndSeed: () => Effect.orDie(runSchema),

    getConfigValue: getCfg,
    setConfigValue: setCfg,

    resolveEffectiveApiKeys: (env) =>
      Effect.gen(function* () {
        const dbOaKey = (yield* getCfg("openagents.api_key"))?.trim() ?? ""
        const dbOaBase = (yield* getCfg("openagents.api_base"))?.trim() ?? ""
        const dbCustomBase = (yield* getCfg("custom.openai_base"))?.trim() ?? ""
        const dbCustomKey = (yield* getCfg("custom.openai_key"))?.trim() ?? ""
        const dbOllamaBase = (yield* getCfg("ollama.base_url"))?.trim() ?? ""
        return {
          openagentsApiBase: dbOaBase || env["OPENAGENTS_API_BASE"]?.trim() || "https://openagents.com/api/v1",
          openagentsApiKey: dbOaKey || env["OPENAGENTS_API_KEY"]?.trim() || "",
          customOpenAiBase: dbCustomBase || env["EFFUSE_LOCAL_OPENAI_BASE"]?.trim() || "",
          customOpenAiKey: dbCustomKey || env["EFFUSE_LOCAL_OPENAI_KEY"]?.trim() || "",
          ollamaBase: dbOllamaBase || env["OLLAMA_BASE_URL"]?.trim() || ""
        }
      }),

    getConnectionConfig: (env) =>
      Effect.gen(function* () {
        const eff = yield* api.resolveEffectiveApiKeys(env)
        const deferred = (yield* getCfg("chat.deferred_tool_search")) === "true"
        const threshold = Number((yield* getCfg("chat.auto_compaction_threshold")) ?? "64000") || 64000
        const temp = Number((yield* getCfg("chat.default_temperature")) ?? "0.7") || 0.7
        return {
          openagentsApiBase: eff.openagentsApiBase,
          openagentsKeyConfigured: eff.openagentsApiKey.length > 0,
          openagentsKeyMasked: maskKey(eff.openagentsApiKey),
          customOpenAiBase: eff.customOpenAiBase,
          customKeyConfigured: eff.customOpenAiKey.length > 0,
          ollamaBase: eff.ollamaBase,
          deferredToolSearch: deferred,
          autoCompactionThreshold: threshold,
          defaultTemperature: temp
        }
      }),

    // ---- Folders ----
    listFolders: () =>
      Effect.orDie(db.query(`SELECT * FROM folders ORDER BY name ASC`).pipe(Effect.map((r) => r.map(mapFolder)))),

    createFolder: (input) =>
      Effect.orDie(
        db.transaction(
          Effect.gen(function* () {
            const id = idWithPrefix("fld")
            const now = new Date().toISOString()
            const name = input.name.trim().slice(0, 48)
            const sp = (input.systemPrompt ?? "").trim()
            yield* db.exec(`INSERT INTO folders (id, name, system_prompt, updated_at_iso) VALUES (?, ?, ?, ?)`, [
              id, name, sp, now
            ])
            yield* invalidate(["workspace"])
            return { id, name, systemPrompt: sp, updatedAtIso: now }
          })
        )
      ),

    deleteFolder: (id) =>
      Effect.orDie(
        db.transaction(
          Effect.gen(function* () {
            yield* db.exec(`UPDATE chats SET folder_id = NULL WHERE folder_id = ?`, [id])
            const res = yield* db.exec(`DELETE FROM folders WHERE id = ?`, [id])
            yield* invalidate(["workspace"])
            return res.rowCount > 0
          })
        )
      ),

    // ---- Chats & Messages ----
    listChats: (query) =>
      Effect.orDie(
        Effect.gen(function* () {
          const trimmed = query?.trim() ?? ""
          if (trimmed.length > 0) {
            const pat = `%${trimmed}%`
            const rows = yield* db.query(
              `SELECT c.*, (SELECT COUNT(*) FROM chat_messages m WHERE m.chat_id = c.id) AS message_count
               FROM chats c
               WHERE c.archived = 0 AND (
                 c.title LIKE ? OR EXISTS (
                   SELECT 1 FROM chat_messages m WHERE m.chat_id = c.id AND m.content LIKE ?
                 )
               )
               ORDER BY c.pinned DESC, c.updated_at_iso DESC`,
              [pat, pat]
            )
            return rows.map(mapChatSummary)
          }
          const rows = yield* db.query(
            `SELECT c.*, (SELECT COUNT(*) FROM chat_messages m WHERE m.chat_id = c.id) AS message_count
             FROM chats c WHERE c.archived = 0 ORDER BY c.pinned DESC, c.updated_at_iso DESC`
          )
          return rows.map(mapChatSummary)
        })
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
            const sp = input.systemPrompt ?? ""
            const temp = input.temperature ?? 0.7
            const maxTok = input.maxTokens ?? 4096
            yield* db.exec(
              `INSERT INTO chats (id, title, model_id, compare_model_id, folder_id, pinned, archived, system_prompt, temperature, max_tokens, active_message_id, updated_at_iso)
               VALUES (?, ?, ?, ?, ?, 0, 0, ?, ?, ?, NULL, ?)`,
              [id, title, input.modelId, input.compareModelId ?? null, input.folderId ?? null, sp, temp, maxTok, now]
            )
            yield* invalidate(["workspace", "chats"])
            return {
              id, title, modelId: input.modelId, compareModelId: input.compareModelId ?? null,
              folderId: input.folderId ?? null, pinned: false, archived: false,
              systemPrompt: sp, temperature: temp, maxTokens: maxTok,
              activeMessageId: null, messageCount: 0, hasActiveRun: false, updatedAtIso: now
            }
          })
        )
      ),

    updateChat: (chatId, patch) =>
      Effect.orDie(
        db.transaction(
          Effect.gen(function* () {
            const existing = yield* db.query(`SELECT * FROM chats WHERE id = ? LIMIT 1`, [chatId])
            if (!existing[0]) return null
            const cur = mapChatSummary(existing[0])
            const now = new Date().toISOString()
            const next = {
              title: patch.title !== undefined ? patch.title.trim().slice(0, 80) : cur.title,
              modelId: patch.modelId !== undefined ? patch.modelId : cur.modelId,
              compareModelId: patch.compareModelId !== undefined ? patch.compareModelId : cur.compareModelId,
              folderId: patch.folderId !== undefined ? patch.folderId : cur.folderId,
              pinned: patch.pinned !== undefined ? patch.pinned : cur.pinned,
              archived: patch.archived !== undefined ? patch.archived : cur.archived,
              systemPrompt: patch.systemPrompt !== undefined ? patch.systemPrompt : cur.systemPrompt,
              temperature: patch.temperature !== undefined ? patch.temperature : cur.temperature,
              maxTokens: patch.maxTokens !== undefined ? patch.maxTokens : cur.maxTokens,
              activeMessageId: patch.activeMessageId !== undefined ? patch.activeMessageId : cur.activeMessageId
            }
            yield* db.exec(
              `UPDATE chats SET title = ?, model_id = ?, compare_model_id = ?, folder_id = ?, pinned = ?, archived = ?, system_prompt = ?, temperature = ?, max_tokens = ?, active_message_id = ?, updated_at_iso = ? WHERE id = ?`,
              [
                next.title, next.modelId, next.compareModelId, next.folderId,
                next.pinned ? 1 : 0, next.archived ? 1 : 0, next.systemPrompt,
                next.temperature, next.maxTokens, next.activeMessageId, now, chatId
              ]
            )
            yield* invalidate(["workspace", "chats", `chat:${chatId}`])
            const rows = yield* db.query(
              `SELECT c.*, (SELECT COUNT(*) FROM chat_messages m WHERE m.chat_id = c.id) AS message_count FROM chats c WHERE c.id = ?`,
              [chatId]
            )
            return rows[0] ? mapChatSummary(rows[0]) : null
          })
        )
      ),

    forkChatAtMessage: (chatId, messageId) =>
      Effect.orDie(
        db.transaction(
          Effect.gen(function* () {
            const origRows = yield* db.query(`SELECT * FROM chats WHERE id = ? LIMIT 1`, [chatId])
            if (!origRows[0]) return null
            const orig = mapChatSummary(origRows[0])
            const allMsgs = (yield* db.query(`SELECT * FROM chat_messages WHERE chat_id = ? ORDER BY created_at_iso ASC`, [chatId])).map(mapMessage)
            const byId = new Map(allMsgs.map((m) => [m.id, m]))
            // Walk parent chain back to root
            const chain: Array<ChatMessage> = []
            let cursor: ChatMessage | undefined = byId.get(messageId)
            const seen = new Set<string>()
            while (cursor && !seen.has(cursor.id)) {
              seen.add(cursor.id)
              chain.push(cursor)
              cursor = cursor.parentId ? byId.get(cursor.parentId) : undefined
            }
            chain.reverse()
            if (chain.length === 0) return null

            const newChatId = idWithPrefix("chat")
            const now = new Date().toISOString()
            const idMap = new Map<string, string>()
            for (const m of chain) idMap.set(m.id, idWithPrefix("msg"))
            const lastNewId = idMap.get(chain[chain.length - 1]!.id) ?? null

            yield* db.exec(
              `INSERT INTO chats (id, title, model_id, compare_model_id, folder_id, pinned, archived, system_prompt, temperature, max_tokens, active_message_id, updated_at_iso)
               VALUES (?, ?, ?, ?, ?, 0, 0, ?, ?, ?, ?, ?)`,
              [newChatId, `${orig.title} (fork)`.slice(0, 60), orig.modelId, orig.compareModelId, orig.folderId, orig.systemPrompt, orig.temperature, orig.maxTokens, lastNewId, now]
            )
            for (const m of chain) {
              yield* db.exec(
                `INSERT INTO chat_messages (id, chat_id, parent_id, role, content, reasoning, model_id, status, steps_json, attachments_json, is_compaction, usage_json, created_at_iso)
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
                [
                  idMap.get(m.id)!, newChatId, m.parentId ? (idMap.get(m.parentId) ?? null) : null,
                  m.role, m.content, m.reasoning, m.modelId, m.status,
                  JSON.stringify(m.steps), JSON.stringify(m.attachments), m.isCompaction ? 1 : 0,
                  JSON.stringify(m.usage), m.createdAtIso
                ]
              )
            }
            yield* invalidate(["workspace", "chats"])
            return {
              ...orig, id: newChatId, title: `${orig.title} (fork)`.slice(0, 60),
              pinned: false, activeMessageId: lastNewId, messageCount: chain.length, updatedAtIso: now
            }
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
        db.query(`SELECT * FROM chat_messages WHERE chat_id = ? ORDER BY created_at_iso ASC`, [chatId]).pipe(
          Effect.map((rows) => rows.map(mapMessage))
        )
      ),

    insertMessage: (msg) =>
      Effect.orDie(
        db.transaction(
          Effect.gen(function* () {
            const createdAtIso = msg.createdAtIso ?? new Date().toISOString()
            const reasoning = msg.reasoning ?? ""
            const attachments = msg.attachments ?? []
            const isCompaction = msg.isCompaction ?? false
            yield* db.exec(
              `INSERT INTO chat_messages (id, chat_id, parent_id, role, content, reasoning, model_id, status, steps_json, attachments_json, is_compaction, usage_json, created_at_iso)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
              [
                msg.id, msg.chatId, msg.parentId, msg.role, msg.content, reasoning,
                msg.modelId, msg.status, JSON.stringify(msg.steps), JSON.stringify(attachments),
                isCompaction ? 1 : 0, JSON.stringify(msg.usage), createdAtIso
              ]
            )
            if (msg.role === "user") {
              const autoTitle = msg.content.trim().replace(/[^\w\s-]/g, "").split(/\s+/).slice(0, 4).join(" ")
              if (autoTitle.length > 0) {
                yield* db.exec(
                  `UPDATE chats SET title = CASE WHEN title = 'New thread' THEN ? ELSE title END, active_message_id = ?, updated_at_iso = ? WHERE id = ?`,
                  [autoTitle, msg.id, createdAtIso, msg.chatId]
                )
              } else {
                yield* db.exec(`UPDATE chats SET active_message_id = ?, updated_at_iso = ? WHERE id = ?`, [msg.id, createdAtIso, msg.chatId])
              }
            } else {
              yield* db.exec(`UPDATE chats SET active_message_id = ?, updated_at_iso = ? WHERE id = ?`, [msg.id, createdAtIso, msg.chatId])
            }
            yield* invalidate(["workspace", "chats", `chat:${msg.chatId}`])
            return { ...msg, reasoning, attachments: [...attachments], isCompaction, createdAtIso }
          })
        )
      ),

    updateMessageFinal: (input) =>
      Effect.orDie(
        db.transaction(
          Effect.gen(function* () {
            const now = new Date().toISOString()
            yield* db.exec(
              `UPDATE chat_messages SET content = ?, reasoning = ?, status = ?, steps_json = ?, usage_json = ? WHERE id = ?`,
              [input.content, input.reasoning ?? "", input.status, JSON.stringify(input.steps), JSON.stringify(input.usage), input.messageId]
            )
            yield* db.exec(`UPDATE chats SET active_message_id = ?, updated_at_iso = ? WHERE id = ?`, [input.messageId, now, input.chatId])
            yield* invalidate(["workspace", "chats", `chat:${input.chatId}`])
          })
        )
      ),

    deleteMessage: (chatId, messageId) =>
      Effect.orDie(
        db.transaction(
          Effect.gen(function* () {
            const res = yield* db.exec(`DELETE FROM chat_messages WHERE chat_id = ? AND id = ?`, [chatId, messageId])
            yield* invalidate(["workspace", `chat:${chatId}`])
            return res.rowCount > 0
          })
        )
      ),

    // ---- Model Presets ----
    listModelPresets: () =>
      Effect.orDie(db.query(`SELECT * FROM model_presets ORDER BY name ASC`).pipe(Effect.map((r) => r.map(mapPreset)))),

    getModelPresetBySlug: (slug) =>
      Effect.orDie(
        db.query(`SELECT * FROM model_presets WHERE slug = ? LIMIT 1`, [slug]).pipe(
          Effect.map((r) => (r[0] ? mapPreset(r[0]) : null))
        )
      ),

    upsertModelPreset: (input) =>
      Effect.orDie(
        db.transaction(
          Effect.gen(function* () {
            const now = new Date().toISOString()
            const existing = yield* db.query<{ readonly id: string }>(`SELECT id FROM model_presets WHERE slug = ?`, [input.slug])
            const id = existing[0]?.id ?? idWithPrefix("mdl")
            const temp = input.temperature ?? 0.7
            const maxTok = input.maxTokens ?? 4096
            const kp = input.knowledgePaths ?? []
            const ss = input.skillSlugs ?? []
            const et = input.enabledTools ?? ["kb_exec", "recall_memory", "save_artifact"]
            if (existing[0]) {
              yield* db.exec(
                `UPDATE model_presets SET name = ?, base_model_id = ?, system_prompt = ?, temperature = ?, max_tokens = ?, knowledge_paths_json = ?, skill_slugs_json = ?, enabled_tools_json = ?, updated_at_iso = ? WHERE id = ?`,
                [input.name.trim(), input.baseModelId, input.systemPrompt, temp, maxTok, JSON.stringify(kp), JSON.stringify(ss), JSON.stringify(et), now, id]
              )
            } else {
              yield* db.exec(
                `INSERT INTO model_presets (id, slug, name, base_model_id, system_prompt, temperature, max_tokens, knowledge_paths_json, skill_slugs_json, enabled_tools_json, updated_at_iso)
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
                [id, input.slug, input.name.trim(), input.baseModelId, input.systemPrompt, temp, maxTok, JSON.stringify(kp), JSON.stringify(ss), JSON.stringify(et), now]
              )
            }
            yield* invalidate(["workspace"])
            return {
              id, slug: input.slug, name: input.name.trim(), baseModelId: input.baseModelId,
              systemPrompt: input.systemPrompt, temperature: temp, maxTokens: maxTok,
              knowledgePaths: [...kp], skillSlugs: [...ss], enabledTools: [...et], updatedAtIso: now
            }
          })
        )
      ),

    deleteModelPreset: (id) =>
      Effect.orDie(
        db.transaction(
          Effect.gen(function* () {
            const res = yield* db.exec(`DELETE FROM model_presets WHERE id = ?`, [id])
            yield* invalidate(["workspace"])
            return res.rowCount > 0
          })
        )
      ),

    // ---- Prompt Templates ----
    listPrompts: () =>
      Effect.orDie(db.query(`SELECT * FROM prompt_templates ORDER BY command ASC`).pipe(Effect.map((r) => r.map(mapPrompt)))),

    upsertPrompt: (input) =>
      Effect.orDie(
        db.transaction(
          Effect.gen(function* () {
            const now = new Date().toISOString()
            const command = input.command.startsWith("/") ? input.command.trim() : `/${input.command.trim()}`
            const existing = yield* db.query<{ readonly id: string }>(`SELECT id FROM prompt_templates WHERE command = ?`, [command])
            const id = existing[0]?.id ?? idWithPrefix("prm")
            if (existing[0]) {
              yield* db.exec(`UPDATE prompt_templates SET title = ?, content = ?, updated_at_iso = ? WHERE id = ?`, [input.title.trim(), input.content, now, id])
            } else {
              yield* db.exec(`INSERT INTO prompt_templates (id, command, title, content, updated_at_iso) VALUES (?, ?, ?, ?, ?)`, [id, command, input.title.trim(), input.content, now])
            }
            yield* invalidate(["workspace"])
            return { id, command, title: input.title.trim(), content: input.content, updatedAtIso: now }
          })
        )
      ),

    deletePrompt: (id) =>
      Effect.orDie(
        db.transaction(
          Effect.gen(function* () {
            const res = yield* db.exec(`DELETE FROM prompt_templates WHERE id = ?`, [id])
            yield* invalidate(["workspace"])
            return res.rowCount > 0
          })
        )
      ),

    // ---- Skills ----
    listSkills: () =>
      Effect.orDie(db.query(`SELECT * FROM skills ORDER BY slug ASC`).pipe(Effect.map((r) => r.map(mapSkill)))),

    getSkillBySlug: (slug) =>
      Effect.orDie(
        db.query(`SELECT * FROM skills WHERE slug = ? LIMIT 1`, [slug]).pipe(
          Effect.map((r) => (r[0] ? mapSkill(r[0]) : null))
        )
      ),

    upsertSkill: (input) =>
      Effect.orDie(
        db.transaction(
          Effect.gen(function* () {
            const now = new Date().toISOString()
            const existing = yield* db.query<{ readonly id: string }>(`SELECT id FROM skills WHERE slug = ?`, [input.slug])
            const id = existing[0]?.id ?? idWithPrefix("skl")
            if (existing[0]) {
              yield* db.exec(`UPDATE skills SET name = ?, summary = ?, files_json = ?, updated_at_iso = ? WHERE id = ?`, [input.name.trim(), input.summary.trim(), JSON.stringify(input.files), now, id])
            } else {
              yield* db.exec(`INSERT INTO skills (id, slug, name, summary, files_json, updated_at_iso) VALUES (?, ?, ?, ?, ?, ?)`, [id, input.slug, input.name.trim(), input.summary.trim(), JSON.stringify(input.files), now])
            }
            yield* invalidate(["workspace"])
            return { id, slug: input.slug, name: input.name.trim(), summary: input.summary.trim(), files: [...input.files], updatedAtIso: now }
          })
        )
      ),

    // ---- Workspace Tools ----
    listWorkspaceTools: () =>
      Effect.orDie(db.query(`SELECT * FROM workspace_tools ORDER BY slug ASC`).pipe(Effect.map((r) => r.map(mapTool)))),

    getWorkspaceToolBySlug: (slug) =>
      Effect.orDie(
        db.query(`SELECT * FROM workspace_tools WHERE slug = ? LIMIT 1`, [slug]).pipe(
          Effect.map((r) => (r[0] ? mapTool(r[0]) : null))
        )
      ),

    upsertWorkspaceTool: (input) =>
      Effect.orDie(
        db.transaction(
          Effect.gen(function* () {
            const now = new Date().toISOString()
            const existing = yield* db.query(`SELECT * FROM workspace_tools WHERE slug = ? LIMIT 1`, [input.slug])
            const valvesJson = input.valvesJson ?? "{}"
            const enabled = input.enabled !== false
            if (existing[0]) {
              const prev = mapTool(existing[0])
              const nextVersion = prev.version + 1
              yield* db.exec(
                `UPDATE workspace_tools SET name = ?, description = ?, script = ?, valves_json = ?, version = ?, enabled = ?, updated_at_iso = ? WHERE id = ?`,
                [input.name.trim(), input.description.trim(), input.script, valvesJson, nextVersion, enabled ? 1 : 0, now, prev.id]
              )
              yield* invalidate(["workspace"])
              return { ...prev, name: input.name.trim(), description: input.description.trim(), script: input.script, valvesJson, version: nextVersion, enabled, updatedAtIso: now }
            }
            const id = idWithPrefix("tol")
            yield* db.exec(
              `INSERT INTO workspace_tools (id, slug, name, description, script, valves_json, version, enabled, updated_at_iso) VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?)`,
              [id, input.slug, input.name.trim(), input.description.trim(), input.script, valvesJson, enabled ? 1 : 0, now]
            )
            yield* invalidate(["workspace"])
            return { id, slug: input.slug, name: input.name.trim(), description: input.description.trim(), script: input.script, valvesJson, version: 1, enabled, updatedAtIso: now }
          })
        )
      ),

    // ---- Notes ----
    listNotes: () =>
      Effect.orDie(db.query(`SELECT * FROM notes ORDER BY updated_at_iso DESC`).pipe(Effect.map((r) => r.map(mapNote)))),

    getNote: (id) =>
      Effect.orDie(db.query(`SELECT * FROM notes WHERE id = ? LIMIT 1`, [id]).pipe(Effect.map((r) => (r[0] ? mapNote(r[0]) : null)))),

    upsertNote: (input) =>
      Effect.orDie(
        db.transaction(
          Effect.gen(function* () {
            const now = new Date().toISOString()
            if (input.id) {
              const existing = yield* db.query(`SELECT * FROM notes WHERE id = ? LIMIT 1`, [input.id])
              if (existing[0]) {
                const prev = mapNote(existing[0])
                const nextVer = prev.version + 1
                yield* db.exec(`UPDATE notes SET title = ?, markdown = ?, version = ?, updated_at_iso = ? WHERE id = ?`, [input.title.trim(), input.markdown, nextVer, now, prev.id])
                yield* invalidate(["workspace", "notes"])
                return { id: prev.id, title: input.title.trim(), markdown: input.markdown, version: nextVer, updatedAtIso: now }
              }
            }
            const id = input.id ?? idWithPrefix("note")
            yield* db.exec(`INSERT INTO notes (id, title, markdown, version, updated_at_iso) VALUES (?, ?, ?, 1, ?)`, [id, input.title.trim(), input.markdown, now])
            yield* invalidate(["workspace", "notes"])
            return { id, title: input.title.trim(), markdown: input.markdown, version: 1, updatedAtIso: now }
          })
        )
      ),

    deleteNote: (id) =>
      Effect.orDie(
        db.transaction(
          Effect.gen(function* () {
            const res = yield* db.exec(`DELETE FROM notes WHERE id = ?`, [id])
            yield* invalidate(["workspace", "notes"])
            return res.rowCount > 0
          })
        )
      ),

    // ---- Canvas (OWUI-A8 live AI-as-peer merge) ----
    listCanvases: () =>
      Effect.orDie(db.query(`SELECT * FROM canvases ORDER BY updated_at_iso DESC`).pipe(Effect.map((r) => r.map(mapCanvas)))),

    getCanvas: (id) =>
      Effect.orDie(db.query(`SELECT * FROM canvases WHERE id = ? LIMIT 1`, [id]).pipe(Effect.map((r) => (r[0] ? mapCanvas(r[0]) : null)))),

    upsertCanvas: (input) =>
      Effect.orDie(
        db.transaction(
          Effect.gen(function* () {
            const now = new Date().toISOString()
            if (input.id) {
              const existing = yield* db.query(`SELECT * FROM canvases WHERE id = ? LIMIT 1`, [input.id])
              if (existing[0]) {
                const prev = mapCanvas(existing[0])
                const nextVer = prev.version + 1
                yield* db.exec(`UPDATE canvases SET title = ?, nodes_json = ?, edges_json = ?, version = ?, updated_at_iso = ? WHERE id = ?`, [input.title.trim(), JSON.stringify(input.nodes), JSON.stringify(input.edges), nextVer, now, prev.id])
                yield* invalidate(["workspace", "canvas"])
                return { id: prev.id, title: input.title.trim(), nodes: [...input.nodes], edges: [...input.edges], version: nextVer, updatedAtIso: now }
              }
            }
            const id = input.id ?? idWithPrefix("cnv")
            yield* db.exec(`INSERT INTO canvases (id, title, nodes_json, edges_json, version, updated_at_iso) VALUES (?, ?, ?, ?, 1, ?)`, [id, input.title.trim(), JSON.stringify(input.nodes), JSON.stringify(input.edges), now])
            yield* invalidate(["workspace", "canvas"])
            return { id, title: input.title.trim(), nodes: [...input.nodes], edges: [...input.edges], version: 1, updatedAtIso: now }
          })
        )
      ),

    mergeCanvasPeerOps: (input) =>
      Effect.orDie(
        db.transaction(
          Effect.gen(function* () {
            const rows = yield* db.query(`SELECT * FROM canvases WHERE id = ? LIMIT 1`, [input.canvasId])
            if (!rows[0]) return null
            const cur = mapCanvas(rows[0])
            const nodeMap = new Map(cur.nodes.map((n) => [n.id, n]))
            for (const n of input.addNodes ?? []) nodeMap.set(n.id, n)
            const edgeMap = new Map(cur.edges.map((e) => [e.id, e]))
            for (const e of input.addEdges ?? []) edgeMap.set(e.id, e)
            const nextNodes = [...nodeMap.values()]
            const nextEdges = [...edgeMap.values()]
            const nextVer = cur.version + 1
            const now = new Date().toISOString()
            yield* db.exec(
              `UPDATE canvases SET nodes_json = ?, edges_json = ?, version = ?, updated_at_iso = ? WHERE id = ?`,
              [JSON.stringify(nextNodes), JSON.stringify(nextEdges), nextVer, now, cur.id]
            )
            yield* invalidate(["workspace", "canvas"])
            return { ...cur, nodes: nextNodes, edges: nextEdges, version: nextVer, updatedAtIso: now }
          })
        )
      ),

    // ---- Channels ----
    listChannels: () =>
      Effect.orDie(db.query(`SELECT * FROM channels ORDER BY slug ASC`).pipe(Effect.map((r) => r.map(mapChannel)))),

    createChannel: (input) =>
      Effect.orDie(
        db.transaction(
          Effect.gen(function* () {
            const id = idWithPrefix("chn")
            const now = new Date().toISOString()
            const slug = input.slug.trim().toLowerCase().replace(/[^a-z0-9-]/g, "-")
            const name = input.name.startsWith("#") ? input.name.trim() : `#${slug}`
            yield* db.exec(`INSERT INTO channels (id, slug, name, description, updated_at_iso) VALUES (?, ?, ?, ?, ?)`, [id, slug, name, input.description.trim(), now])
            yield* invalidate(["workspace", "channels"])
            return { id, slug, name, description: input.description.trim(), updatedAtIso: now }
          })
        )
      ),

    listChannelMessages: (channelId) =>
      Effect.orDie(
        db.query(`SELECT * FROM channel_messages WHERE channel_id = ? ORDER BY created_at_iso ASC`, [channelId]).pipe(
          Effect.map((r) => r.map(mapChannelMsg))
        )
      ),

    postChannelMessage: (input) =>
      Effect.orDie(
        db.transaction(
          Effect.gen(function* () {
            const id = idWithPrefix("cmsg")
            const now = new Date().toISOString()
            yield* db.exec(
              `INSERT INTO channel_messages (id, channel_id, author, role, content, created_at_iso) VALUES (?, ?, ?, ?, ?, ?)`,
              [id, input.channelId, input.author, input.role, input.content, now]
            )
            yield* invalidate(["workspace", "channels", `channel:${input.channelId}`])
            return { id, channelId: input.channelId, author: input.author, role: input.role, content: input.content, createdAtIso: now }
          })
        )
      ),

    // ---- Timers ----
    listTimers: () =>
      Effect.orDie(db.query(`SELECT * FROM timers ORDER BY due_at_iso ASC`).pipe(Effect.map((r) => r.map(mapTimer)))),

    createTimer: (input) =>
      Effect.orDie(
        db.transaction(
          Effect.gen(function* () {
            const id = idWithPrefix("tmr")
            const dueAtIso = new Date(Date.now() + Math.max(5, input.delaySeconds) * 1_000).toISOString()
            yield* db.exec(
              `INSERT INTO timers (id, chat_id, label, prompt, due_at_iso, status) VALUES (?, ?, ?, ?, ?, 'pending')`,
              [id, input.chatId, input.label.trim(), input.prompt.trim(), dueAtIso]
            )
            yield* invalidate(["workspace", "timers"])
            return { id, chatId: input.chatId, label: input.label.trim(), prompt: input.prompt.trim(), dueAtIso, status: "pending" }
          })
        )
      ),

    cancelTimer: (id) =>
      Effect.orDie(
        db.transaction(
          Effect.gen(function* () {
            const res = yield* db.exec(`UPDATE timers SET status = 'cancelled' WHERE id = ?`, [id])
            yield* invalidate(["workspace", "timers"])
            return res.rowCount > 0
          })
        )
      ),

    // ---- Knowledge, Memory, Artifacts, Automations, Auth ----
    listKnowledgeDocs: () =>
      Effect.orDie(db.query(`SELECT * FROM knowledge_docs ORDER BY path ASC`).pipe(Effect.map((r) => r.map(mapDoc)))),

    upsertKnowledgeDoc: (input) =>
      Effect.orDie(
        db.transaction(
          Effect.gen(function* () {
            const normPath = normalizeVfsPath(input.path)
            const now = new Date().toISOString()
            const bytes = Buffer.byteLength(input.content, "utf8")
            const digest = sha256Hex(input.content)
            const existing = yield* db.query<{ readonly id: string }>(`SELECT id FROM knowledge_docs WHERE path = ?`, [normPath])
            const id = existing[0]?.id ?? idWithPrefix("doc")
            if (existing[0]) {
              yield* db.exec(`UPDATE knowledge_docs SET title = ?, content = ?, bytes = ?, sha256 = ?, updated_at_iso = ? WHERE id = ?`, [input.title.trim(), input.content, bytes, digest, now, id])
            } else {
              yield* db.exec(`INSERT INTO knowledge_docs (id, path, title, content, bytes, sha256, updated_at_iso) VALUES (?, ?, ?, ?, ?, ?, ?)`, [id, normPath, input.title.trim(), input.content, bytes, digest, now])
            }
            yield* invalidate(["workspace", "knowledge"])
            return { id, path: normPath, title: input.title.trim(), content: input.content, bytes, sha256: digest, updatedAtIso: now }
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
      Effect.orDie(db.query(`SELECT * FROM memories ORDER BY path ASC, updated_at_iso DESC`).pipe(Effect.map((r) => r.map(mapMemory)))),

    createMemory: (input) =>
      Effect.orDie(
        db.transaction(
          Effect.gen(function* () {
            const id = idWithPrefix("mem")
            const normPath = normalizeVfsPath(input.path)
            const now = new Date().toISOString()
            yield* db.exec(`INSERT INTO memories (id, path, scope, kind, content, updated_at_iso) VALUES (?, ?, ?, ?, ?, ?)`, [id, normPath, input.scope, input.kind, input.content.trim(), now])
            yield* invalidate(["workspace", "memories"])
            return { id, path: normPath, scope: input.scope, kind: input.kind, content: input.content.trim(), updatedAtIso: now }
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
      Effect.orDie(db.query(`SELECT * FROM artifacts ORDER BY updated_at_iso DESC`).pipe(Effect.map((r) => r.map(mapArtifact)))),

    getArtifact: (idOrSlug) =>
      Effect.orDie(db.query(`SELECT * FROM artifacts WHERE id = ? OR slug = ? LIMIT 1`, [idOrSlug, idOrSlug]).pipe(Effect.map((rows) => (rows[0] ? mapArtifact(rows[0]) : null)))),

    upsertArtifact: (input) =>
      Effect.orDie(
        db.transaction(
          Effect.gen(function* () {
            const now = new Date().toISOString()
            const digest = sha256Hex(input.html)
            const existing = yield* db.query(`SELECT * FROM artifacts WHERE slug = ? LIMIT 1`, [input.slug])
            if (existing[0]) {
              const prev = mapArtifact(existing[0])
              const nextVersion = prev.sha256 === digest ? prev.version : prev.version + 1
              yield* db.exec(`UPDATE artifacts SET title = ?, version = ?, sha256 = ?, html = ?, updated_at_iso = ? WHERE id = ?`, [input.title.trim(), nextVersion, digest, input.html, now, prev.id])
              yield* invalidate(["workspace", "artifacts"])
              return { ...prev, title: input.title.trim(), version: nextVersion, sha256: digest, html: input.html, updatedAtIso: now }
            }
            const id = idWithPrefix("art")
            yield* db.exec(`INSERT INTO artifacts (id, slug, title, version, sha256, html, state_json, pinned_home, updated_at_iso) VALUES (?, ?, ?, 1, ?, ?, '{}', 0, ?)`, [id, input.slug, input.title.trim(), digest, input.html, now])
            yield* invalidate(["workspace", "artifacts"])
            return { id, slug: input.slug, title: input.title.trim(), version: 1, sha256: digest, html: input.html, stateJson: "{}", pinnedHome: false, updatedAtIso: now }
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
            if (Buffer.byteLength(serialized, "utf8") > ARTIFACT_MAX_STATE_BYTES) return prev
            const now = new Date().toISOString()
            yield* db.exec(`UPDATE artifacts SET state_json = ?, updated_at_iso = ? WHERE id = ?`, [serialized, now, id])
            yield* invalidate(["workspace", "artifacts"])
            return { ...prev, stateJson: serialized, updatedAtIso: now }
          })
        )
      ),

    listAutomations: () =>
      Effect.orDie(db.query(`SELECT * FROM automations ORDER BY name ASC`).pipe(Effect.map((r) => r.map(mapAutomation)))),

    getAutomation: (id) =>
      Effect.orDie(db.query(`SELECT * FROM automations WHERE id = ? LIMIT 1`, [id]).pipe(Effect.map((rows) => (rows[0] ? mapAutomation(rows[0]) : null)))),

    createAutomation: (input) =>
      Effect.orDie(
        db.transaction(
          Effect.gen(function* () {
            const id = idWithPrefix("auto")
            const check = validateAutomationScript(input.script)
            yield* db.exec(
              `INSERT INTO automations (id, name, schedule, script, allowed_tools_json, state_json, last_status, last_run_at_iso, last_tokens, last_prompt, last_output, run_count)
               VALUES (?, ?, ?, ?, ?, '{}', 'idle', NULL, 0, NULL, ?, 0)`,
              [id, input.name.trim(), input.schedule.trim(), input.script, JSON.stringify(check.allowedTools), check.ok ? "Ready" : (check.error ?? "Invalid script")]
            )
            yield* invalidate(["workspace", "automations"])
            return {
              id, name: input.name.trim(), schedule: input.schedule.trim(), script: input.script,
              allowedTools: check.allowedTools, stateJson: "{}", lastStatus: "idle",
              lastRunAtIso: null, lastTokens: 0, lastPrompt: null,
              lastOutput: check.ok ? "Ready" : (check.error ?? "Invalid script"), runCount: 0
            }
          })
        )
      ),

    recordAutomationRun: (input) =>
      Effect.orDie(
        db.transaction(
          Effect.gen(function* () {
            const now = new Date().toISOString()
            yield* db.exec(
              `UPDATE automations SET state_json = ?, last_status = ?, last_run_at_iso = ?, last_tokens = ?, last_prompt = ?, last_output = ?, run_count = run_count + 1 WHERE id = ?`,
              [input.stateJson, input.status, now, input.tokens, input.prompt, input.output, input.id]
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
            yield* invalidate(["workspace", "session"])
            return {
              session: {
                id, userLabel, refreshTokenHash: refreshHash, previousRefreshHash: null,
                previousRefreshGraceUntilMs: 0, devicePubKeySpki: null, deviceKeyFingerprint: null,
                rotationCount: 0, replayBlockedCount: 0, status: "unbound", createdAtIso: now, lastRotatedAtIso: null
              },
              refreshToken
            }
          })
        )
      ),

    getAuthSession: (sessionId) =>
      Effect.orDie(db.query(`SELECT * FROM auth_sessions WHERE id = ? LIMIT 1`, [sessionId]).pipe(Effect.map((rows) => (rows[0] ? mapSession(rows[0]) : null)))),

    bindAuthSessionKey: (sessionId, spkiBase64Url) =>
      Effect.orDie(
        db.transaction(
          Effect.gen(function* () {
            const fingerprint = fingerprintPublicKeySpki(spkiBase64Url)
            yield* db.exec(
              `UPDATE auth_sessions SET device_pub_key_spki = ?, device_key_fingerprint = ?, status = 'active' WHERE id = ? AND status != 'revoked'`,
              [spkiBase64Url, fingerprint, sessionId]
            )
            const rows = yield* db.query(`SELECT * FROM auth_sessions WHERE id = ? LIMIT 1`, [sessionId])
            yield* invalidate(["workspace", "session"])
            return rows[0] ? mapSession(rows[0]) : null
          })
        )
      ),

    rotateRefreshTokenAtomic: (sessionId, presentedRefreshToken, nowMs = Date.now()) =>
      Effect.orDie(
        db.transaction(
          Effect.gen(function* () {
            const rows = yield* db.query(`SELECT * FROM auth_sessions WHERE id = ? LIMIT 1`, [sessionId])
            if (!rows[0]) return { outcome: "not_found" as const, session: null }
            const current = mapSession(rows[0])
            if (current.status === "revoked") return { outcome: "revoked" as const, session: current }
            const presentedHash = sha256Base64Url(presentedRefreshToken)
            if (presentedHash === current.refreshTokenHash) {
              const newRefreshToken = crypto.randomBytes(32).toString("base64url")
              const newHash = sha256Base64Url(newRefreshToken)
              const nowIso = new Date(nowMs).toISOString()
              const graceUntil = nowMs + REFRESH_RETRY_WINDOW_MS
              const upd = yield* db.exec(
                `UPDATE auth_sessions SET refresh_token_hash = ?, previous_refresh_hash = ?, previous_refresh_grace_until_ms = ?, rotation_count = rotation_count + 1, last_rotated_at_iso = ?
                 WHERE id = ? AND refresh_token_hash = ? AND status != 'revoked'`,
                [newHash, current.refreshTokenHash, graceUntil, nowIso, sessionId, current.refreshTokenHash]
              )
              if (upd.rowCount === 1) {
                const updatedRows = yield* db.query(`SELECT * FROM auth_sessions WHERE id = ?`, [sessionId])
                yield* invalidate(["workspace", "session"])
                return { outcome: "rotated" as const, session: updatedRows[0] ? mapSession(updatedRows[0]) : current, newRefreshToken }
              }
            }
            if (current.previousRefreshHash !== null && presentedHash === current.previousRefreshHash && nowMs <= current.previousRefreshGraceUntilMs) {
              return { outcome: "retry_window" as const, session: current }
            }
            yield* db.exec(`UPDATE auth_sessions SET status = 'revoked', replay_blocked_count = replay_blocked_count + 1 WHERE id = ?`, [sessionId])
            const revokedRows = yield* db.query(`SELECT * FROM auth_sessions WHERE id = ?`, [sessionId])
            yield* invalidate(["workspace", "session"])
            return { outcome: "replay_revoked" as const, session: revokedRows[0] ? mapSession(revokedRows[0]) : current }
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
          sessionId: null, authenticated: false, bound: false, deviceKeyFingerprint: null,
          rotationCount: 0, status: "unbound", lastRotatedAtIso: null, replayBlockedCount: 0, secureCookieActive
        }
      }
      return {
        sessionId: row.id, authenticated: row.status !== "revoked",
        bound: row.devicePubKeySpki !== null && row.status === "active",
        deviceKeyFingerprint: row.deviceKeyFingerprint, rotationCount: row.rotationCount,
        status: row.status, lastRotatedAtIso: row.lastRotatedAtIso,
        replayBlockedCount: row.replayBlockedCount, secureCookieActive
      }
    }
  }

  return api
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
