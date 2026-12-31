import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import type {
  AgyEffortLevel,
  AgyPlanStep,
  AgyPlanStepStatus,
  AgyToolCallInfo,
  AgyToolCallKind,
  AntigravityConversationSummary,
  ImportedAntigravityConversation,
  ImportedAntigravityMessage,
} from "@openagentsinc/app-contracts";
import { resolveRelativeToolTarget } from "./acp/parsing.ts";

const VALID_CONVERSATION_ID_RE = /^[a-zA-Z0-9._-]{4,128}$/;
const MAX_IMPORTED_MESSAGES = 200;
const IGNORED_INTERNAL_TOOLS = new Set(["update_focus", "update_steps"]);

export function defaultAntigravityDir(): string {
  return path.join(os.homedir(), ".gemini", "antigravity");
}

/**
 * Default directories where Antigravity GUI (`~/.gemini/antigravity`) and
 * `agy acp` CLI (`~/.gemini/antigravity-cli`) persist conversation transcripts.
 */
export function defaultAntigravityDirs(): readonly string[] {
  const geminiRoot = path.join(os.homedir(), ".gemini");
  return [path.join(geminiRoot, "antigravity"), path.join(geminiRoot, "antigravity-cli")];
}

/**
 * Resolves the on-disk conversation transcript / artifact path for an Antigravity conversation ID.
 * Searches both `~/.gemini/antigravity` and `~/.gemini/antigravity-cli` (unless `baseDir` is given),
 * preferring `brain/<id>/.system_generated/logs/transcript.jsonl`, then the brain folder or raw
 * `conversations/<id>.{db,pb}` files. Rejects invalid / traversal IDs.
 */
export function resolveAntigravityConversationDiskPath(
  conversationId: string,
  baseDir?: string | readonly string[],
): string | null {
  const id = conversationId.trim();
  if (!VALID_CONVERSATION_ID_RE.test(id)) return null;
  const dirs =
    typeof baseDir === "string"
      ? [baseDir]
      : Array.isArray(baseDir)
        ? baseDir
        : defaultAntigravityDirs();
  for (const dir of dirs) {
    const candidates = [
      path.join(dir, "brain", id, ".system_generated", "logs", "transcript.jsonl"),
      path.join(dir, "brain", id),
      path.join(dir, "conversations", `${id}.db`),
      path.join(dir, "conversations", `${id}.pb`),
    ];
    for (const candidate of candidates) {
      if (fs.existsSync(candidate)) return candidate;
    }
  }
  return null;
}

function parseWorkspaceUri(rawUris: string): string {
  if (!rawUris) return "";
  try {
    const parsed = JSON.parse(rawUris) as unknown;
    const list = Array.isArray(parsed) ? parsed : [parsed];
    for (const item of list) {
      if (typeof item !== "string" || !item.trim()) continue;
      const trimmed = item.trim();
      if (trimmed.startsWith("file://")) {
        try {
          return decodeURIComponent(new URL(trimmed).pathname);
        } catch {
          return trimmed.replace(/^file:\/\//, "");
        }
      }
      return trimmed;
    }
  } catch {
    if (rawUris.startsWith("file://")) {
      return rawUris.replace(/^file:\/\//, "");
    }
  }
  return "";
}

function parseTimestampMs(raw: unknown): number {
  if (typeof raw === "number" && Number.isFinite(raw)) {
    return raw > 1e12 ? raw : raw * 1000;
  }
  if (typeof raw !== "string" || !raw.trim()) return Date.now();
  const normalized = raw.trim().replace(" ", "T");
  const parsed = Date.parse(normalized);
  return Number.isFinite(parsed) ? parsed : Date.now();
}

export function cleanAntigravityUserPrompt(raw: string): string {
  if (!raw) return "";
  const userReqMatch = /<USER_REQUEST>\s*([\s\S]*?)\s*<\/USER_REQUEST>/i.exec(raw);
  if (userReqMatch && userReqMatch[1]) {
    return userReqMatch[1].trim();
  }
  // Strip <CONTEXT_SUMMARY>...</CONTEXT_SUMMARY> and <ADDITIONAL_METADATA>...</ADDITIONAL_METADATA>
  const stripped = raw
    .replace(/<CONTEXT_SUMMARY>[\s\S]*?<\/CONTEXT_SUMMARY>/gi, "")
    .replace(/<ADDITIONAL_METADATA>[\s\S]*?<\/ADDITIONAL_METADATA>/gi, "")
    .replace(/<SYSTEM_MESSAGE>[\s\S]*?<\/SYSTEM_MESSAGE>/gi, "")
    .trim();
  return stripped;
}

function unquoteArg(val: unknown): string {
  if (typeof val !== "string") return "";
  const trimmed = val.trim();
  if (trimmed.startsWith('"') && trimmed.endsWith('"')) {
    try {
      const parsed = JSON.parse(trimmed) as unknown;
      if (typeof parsed === "string") return parsed;
    } catch {
      return trimmed.slice(1, -1);
    }
  }
  return trimmed;
}

function mapToolNameToKind(name: string): AgyToolCallKind {
  const n = name.toLowerCase();
  if (n.includes("read") || n.includes("view") || n.includes("list")) return "read";
  if (n.includes("edit") || n.includes("write") || n.includes("replace")) return "edit";
  if (n.includes("run_command") || n.includes("shell") || n.includes("exec")) return "execute";
  if (n.includes("search") || n.includes("grep") || n.includes("find")) return "search";
  if (n.includes("fetch") || n.includes("web") || n.includes("url")) return "fetch";
  if (n.includes("delete") || n.includes("remove")) return "delete";
  return "other";
}

function formatModelAndEffort(rawModel?: string): {
  readonly family?: string;
  readonly effort?: AgyEffortLevel;
  readonly label?: string;
} {
  if (!rawModel || typeof rawModel !== "string") return {};
  const match = rawModel.match(/^(.*)-(none|low|medium|high|xhigh|max)$/i);
  const family = match ? match[1]! : rawModel;
  const effort = match ? (match[2]!.toLowerCase() as AgyEffortLevel) : undefined;
  const friendlyFamily =
    family === "gemini-4-neon"
      ? "Gemini Neon"
      : family === "gemini-4-carbon"
        ? "Gemini Carbon"
        : family === "gemini-helium"
          ? "Gemini Helium"
          : family;
  const effortLabel = effort
    ? effort === "xhigh"
      ? "Extra High"
      : effort[0]!.toUpperCase() + effort.slice(1)
    : undefined;
  return {
    family,
    effort,
    label: effortLabel ? `${friendlyFamily} · ${effortLabel}` : friendlyFamily,
  };
}

function resolveTranscriptPath(baseDir: string, conversationId: string): string | null {
  const logsDir = path.join(baseDir, "brain", conversationId, ".system_generated", "logs");
  const fullPath = path.join(logsDir, "transcript_full.jsonl");
  if (fs.existsSync(fullPath)) return fullPath;
  const compactPath = path.join(logsDir, "transcript.jsonl");
  if (fs.existsSync(compactPath)) return compactPath;
  return null;
}

/**
 * Lists top-level Antigravity conversations from `~/.gemini/antigravity/conversation_summaries.db`
 * (read-only), ordered by most recently modified.
 */
export function listAntigravityConversations(options?: {
  readonly query?: string;
  readonly limit?: number;
  readonly antigravityDir?: string;
}): readonly AntigravityConversationSummary[] {
  const baseDir = options?.antigravityDir ?? defaultAntigravityDir();
  const dbPath = path.join(baseDir, "conversation_summaries.db");
  const limit = Math.max(1, Math.min(options?.limit ?? 80, 250));
  const query = (options?.query ?? "").trim();

  if (fs.existsSync(dbPath)) {
    let db: DatabaseSync | null = null;
    try {
      db = new DatabaseSync(dbPath, { readOnly: true });
      const rows = query
        ? (db
            .prepare(
              `SELECT conversation_id, title, step_count, last_modified_time, workspace_uris
               FROM conversation_summaries
               WHERE nesting_depth = 0
                 AND parent_conversation_id = ''
                 AND title != ''
                 AND (lower(title) LIKE ? OR lower(workspace_uris) LIKE ?)
               ORDER BY last_modified_time DESC
               LIMIT ?`,
            )
            .all(`%${query.toLowerCase()}%`, `%${query.toLowerCase()}%`, limit) as Array<{
            conversation_id: string;
            title: string;
            step_count: number;
            last_modified_time: string;
            workspace_uris: string;
          }>)
        : (db
            .prepare(
              `SELECT conversation_id, title, step_count, last_modified_time, workspace_uris
               FROM conversation_summaries
               WHERE nesting_depth = 0
                 AND parent_conversation_id = ''
                 AND title != ''
               ORDER BY last_modified_time DESC
               LIMIT ?`,
            )
            .all(limit) as Array<{
            conversation_id: string;
            title: string;
            step_count: number;
            last_modified_time: string;
            workspace_uris: string;
          }>);

      return rows
        .filter((r) => VALID_CONVERSATION_ID_RE.test(r.conversation_id))
        .map((r) => ({
          conversationId: r.conversation_id,
          title: r.title.trim() || "Untitled conversation",
          cwd: parseWorkspaceUri(r.workspace_uris),
          updatedAt: parseTimestampMs(r.last_modified_time),
          stepCount: Number(r.step_count) || 0,
          hasTranscript: resolveTranscriptPath(baseDir, r.conversation_id) !== null,
        }));
    } catch {
      // Fall through to filesystem fallback.
    } finally {
      try {
        db?.close();
      } catch {
        // Ignore close error.
      }
    }
  }

  // Fallback if SQLite DB is missing: scan `brain/*/.system_generated/logs/transcript.jsonl`
  const brainDir = path.join(baseDir, "brain");
  if (!fs.existsSync(brainDir)) return [];
  const entries: AntigravityConversationSummary[] = [];
  for (const name of fs.readdirSync(brainDir)) {
    if (!VALID_CONVERSATION_ID_RE.test(name)) continue;
    const tPath = resolveTranscriptPath(baseDir, name);
    if (!tPath) continue;
    try {
      const stat = fs.statSync(tPath);
      if (query && !name.toLowerCase().includes(query.toLowerCase())) continue;
      entries.push({
        conversationId: name,
        title: name,
        cwd: "",
        updatedAt: stat.mtimeMs,
        stepCount: 0,
        hasTranscript: true,
      });
    } catch {
      // Ignore unreadable entries.
    }
  }
  entries.sort((a, b) => b.updatedAt - a.updatedAt);
  return entries.slice(0, limit);
}

interface RawTranscriptLine {
  readonly step_index?: number;
  readonly source?: string;
  readonly type?: string;
  readonly created_at?: string;
  readonly content?: string;
  readonly thinking?: string;
  readonly model?: string;
  readonly tool_calls?: ReadonlyArray<{
    readonly name?: string;
    readonly args?: Record<string, unknown>;
  }>;
}

function parseImportedPlanSteps(raw: unknown): readonly AgyPlanStep[] | undefined {
  let candidate = raw;
  if (typeof candidate === "string") {
    try {
      candidate = JSON.parse(candidate) as unknown;
    } catch {
      return undefined;
    }
  }
  if (!Array.isArray(candidate)) return undefined;
  const out: AgyPlanStep[] = [];
  for (const item of candidate) {
    if (!item || typeof item !== "object") continue;
    const obj = item as Record<string, unknown>;
    const title = typeof obj.title === "string" ? obj.title.trim() : "";
    if (!title) continue;
    const s = typeof obj.status === "string" ? obj.status.toLowerCase().trim() : "";
    const status: AgyPlanStepStatus =
      s === "done" || s === "completed"
        ? "completed"
        : s === "in_progress"
          ? "in_progress"
          : s === "skipped"
            ? "skipped"
            : s === "failed"
              ? "failed"
              : "pending";
    out.push({ title, status });
  }
  return out.length > 0 ? out : undefined;
}

/**
 * Parses an Antigravity JSONL transcript string into clean OpenAgents `ImportedAntigravityMessage` turns.
 */
export function parseAntigravityTranscriptJsonl(jsonl: string, cwd = ""): {
  readonly messages: readonly ImportedAntigravityMessage[];
  readonly lastModel?: string;
  readonly lastEffort?: AgyEffortLevel;
} {
  const messages: ImportedAntigravityMessage[] = [];
  let pendingAssistant: {
    id: string;
    textParts: string[];
    thoughtParts: string[];
    toolCalls: AgyToolCallInfo[];
    planSteps?: readonly AgyPlanStep[];
    modelLabel?: string;
  } | null = null;

  let lastModel: string | undefined;
  let lastEffort: AgyEffortLevel | undefined;
  let msgSeq = 0;

  const flushAssistant = () => {
    if (!pendingAssistant) return;
    const text = pendingAssistant.textParts.join("\n\n").trim();
    const thought = pendingAssistant.thoughtParts.join("\n\n").trim();
    if (
      text ||
      thought ||
      pendingAssistant.toolCalls.length > 0 ||
      (pendingAssistant.planSteps && pendingAssistant.planSteps.length > 0)
    ) {
      messages.push({
        id: pendingAssistant.id,
        role: "assistant",
        text,
        ...(thought ? { thought } : {}),
        ...(pendingAssistant.toolCalls.length > 0 ? { toolCalls: pendingAssistant.toolCalls } : {}),
        ...(pendingAssistant.planSteps && pendingAssistant.planSteps.length > 0
          ? { planSteps: pendingAssistant.planSteps }
          : {}),
        ...(pendingAssistant.modelLabel ? { modelLabel: pendingAssistant.modelLabel } : {}),
      });
    }
    pendingAssistant = null;
  };

  for (const rawLine of jsonl.split("\n")) {
    const trimmed = rawLine.trim();
    if (!trimmed) continue;
    let entry: RawTranscriptLine;
    try {
      entry = JSON.parse(trimmed) as RawTranscriptLine;
    } catch {
      continue;
    }

    if (entry.type === "USER_INPUT" && entry.source === "USER_EXPLICIT") {
      const cleaned = cleanAntigravityUserPrompt(entry.content ?? "");
      if (!cleaned) continue;
      flushAssistant();
      messages.push({
        id: `imp-u-${entry.step_index ?? msgSeq++}`,
        role: "user",
        text: cleaned,
      });
      continue;
    }

    if (entry.type === "PLANNER_RESPONSE" && entry.source === "MODEL") {
      const modelMeta = formatModelAndEffort(entry.model);
      if (modelMeta.family) lastModel = modelMeta.family;
      if (modelMeta.effort) lastEffort = modelMeta.effort;

      if (!pendingAssistant) {
        pendingAssistant = {
          id: `imp-a-${entry.step_index ?? msgSeq++}`,
          textParts: [],
          thoughtParts: [],
          toolCalls: [],
          modelLabel: modelMeta.label,
        };
      } else if (modelMeta.label) {
        pendingAssistant.modelLabel = modelMeta.label;
      }

      if (typeof entry.thinking === "string" && entry.thinking.trim()) {
        pendingAssistant.thoughtParts.push(entry.thinking.trim());
      }

      if (Array.isArray(entry.tool_calls)) {
        for (let ti = 0; ti < entry.tool_calls.length; ti++) {
          const tc = entry.tool_calls[ti];
          const name = typeof tc?.name === "string" ? tc.name : "";
          const args = tc?.args ?? {};
          if (name === "update_steps") {
            const parsedSteps = parseImportedPlanSteps(args.steps);
            if (parsedSteps) {
              pendingAssistant.planSteps = parsedSteps;
            }
            continue;
          }
          if (!name || IGNORED_INTERNAL_TOOLS.has(name)) continue;
          const kind = mapToolNameToKind(name);
          const rawTargetPath = unquoteArg(args.Path ?? args.path ?? args.DirectoryPath ?? args.query);
          const targetPath = rawTargetPath ? resolveRelativeToolTarget(rawTargetPath, cwd) : undefined;
          const command = unquoteArg(args.CommandLine ?? args.command);
          const summary = unquoteArg(args.toolSummary);
          const shortTarget = targetPath ? path.basename(targetPath) : "";
          const title =
            summary ||
            (command
              ? command.split("\n")[0]!.slice(0, 72)
              : shortTarget
                ? `${name.replace(/_/g, " ")} ${shortTarget}`
                : name.replace(/_/g, " "));

          pendingAssistant.toolCalls.push({
            id: `imp-tc-${entry.step_index ?? msgSeq}-${ti}`,
            name,
            kind,
            title,
            status: "completed",
            ...(targetPath ? { target: targetPath } : {}),
            ...(command ? { command } : {}),
          });
        }
      }

      if (typeof entry.content === "string" && entry.content.trim()) {
        pendingAssistant.textParts.push(entry.content.trim());
      }
    }
  }

  flushAssistant();

  // Keep the most recent turns if a transcript is enormous so the renderer stays snappy.
  const bounded =
    messages.length > MAX_IMPORTED_MESSAGES
      ? messages.slice(messages.length - MAX_IMPORTED_MESSAGES)
      : messages;

  return { messages: bounded, lastModel, lastEffort };
}

/**
 * Loads and parses a full Antigravity conversation by `conversationId` from
 * `~/.gemini/antigravity/` or `~/.gemini/antigravity-cli/`.
 */
export function importAntigravityConversation(
  conversationId: string,
  options?: {
    readonly antigravityDir?: string;
    readonly antigravityDirs?: readonly string[];
  },
): ImportedAntigravityConversation {
  const cleanId = conversationId.trim();
  if (!VALID_CONVERSATION_ID_RE.test(cleanId)) {
    return {
      ok: false,
      conversationId: cleanId,
      title: "",
      cwd: "",
      updatedAt: Date.now(),
      messages: [],
      error: "Invalid conversation ID",
    };
  }

  const dirs = options?.antigravityDirs
    ? options.antigravityDirs
    : options?.antigravityDir
      ? [options.antigravityDir]
      : defaultAntigravityDirs();

  let title = "Imported conversation";
  let cwd = "";
  let updatedAt = Date.now();

  for (const baseDir of dirs) {
    const dbPath = path.join(baseDir, "conversation_summaries.db");
    if (!fs.existsSync(dbPath)) continue;
    let db: DatabaseSync | null = null;
    try {
      db = new DatabaseSync(dbPath, { readOnly: true });
      const row = db
        .prepare(
          `SELECT title, last_modified_time, workspace_uris
           FROM conversation_summaries
           WHERE conversation_id = ?`,
        )
        .get(cleanId) as
        | { title?: string; last_modified_time?: string; workspace_uris?: string }
        | undefined;
      if (row) {
        if (row.title && row.title.trim()) title = row.title.trim();
        cwd = parseWorkspaceUri(row.workspace_uris ?? "");
        updatedAt = parseTimestampMs(row.last_modified_time);
        break;
      }
    } catch {
      // Non-fatal; continue checking remaining directories or reading transcript file directly.
    } finally {
      try {
        db?.close();
      } catch {
        // Ignore.
      }
    }
  }

  let transcriptPath: string | null = null;
  for (const baseDir of dirs) {
    transcriptPath = resolveTranscriptPath(baseDir, cleanId);
    if (transcriptPath) break;
  }
  if (!transcriptPath) {
    return {
      ok: true,
      conversationId: cleanId,
      title,
      cwd,
      updatedAt,
      messages: [],
    };
  }

  try {
    const raw = fs.readFileSync(transcriptPath, "utf8");
    const parsed = parseAntigravityTranscriptJsonl(raw, cwd);
    return {
      ok: true,
      conversationId: cleanId,
      title,
      cwd,
      updatedAt,
      model: parsed.lastModel,
      effort: parsed.lastEffort,
      messages: parsed.messages,
    };
  } catch (err) {
    return {
      ok: false,
      conversationId: cleanId,
      title,
      cwd,
      updatedAt,
      messages: [],
      error: err instanceof Error ? err.message : "Could not read Antigravity transcript",
    };
  }
}
