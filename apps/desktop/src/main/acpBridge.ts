import { type ChildProcess, spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type {
  AcpAgentDescriptor,
  AgyModelInfo,
  AgyPlanStep,
  AgyPlanStepStatus,
  AgyPromptAttachment,
  AgyQuestionAnswer,
  AgyQuestionItem,
  AgyQuestionRequest,
  AgyStreamEvent,
  AgyToolCallInfo,
  AgyToolCallKind,
  AgyToolCallStatus,
  AgyTurnRequest,
} from "@openagentsinc/app-contracts";

export interface AcpAgentSpec {
  readonly id: string;
  readonly name: string;
  readonly command: string;
  readonly args: readonly string[];
  readonly candidatePaths: readonly string[];
  readonly supportsEffort: boolean;
  readonly preferredMode?: string;
}

function buildShellEnv(): NodeJS.ProcessEnv {
  const home = os.homedir();
  const extraPaths = [
    path.join(home, ".local", "bin"),
    path.join(home, ".opencode", "bin"),
    path.join(home, ".openagents", "bin"),
    path.join(home, ".nvm", "versions", "node", "v24.13.1", "bin"),
    "/opt/homebrew/bin",
    "/usr/local/bin",
    "/usr/bin",
    "/bin",
  ];
  const current = process.env.PATH ?? "";
  const merged = Array.from(new Set([...extraPaths, ...current.split(":").filter(Boolean)])).join(
    ":",
  );
  return {
    ...process.env,
    PATH: merged,
  };
}

function getAcpAgentSpecs(): readonly AcpAgentSpec[] {
  const home = os.homedir();
  return [
    {
      id: "antigravity",
      name: "Antigravity",
      command: "agy",
      args: ["acp"],
      candidatePaths: [
        process.env.AGY_BIN ?? "",
        path.join(home, ".local", "bin", "agy"),
        "/opt/homebrew/bin/agy",
        "/usr/local/bin/agy",
      ],
      supportsEffort: true,
      preferredMode: "auto",
    },
    {
      id: "psionic",
      name: "Psionic Code",
      command: "psionic-code",
      args: ["acp"],
      candidatePaths: [
        process.env.PSIONIC_CODE_BIN ?? "",
        process.env.PSI_BIN ?? "",
        path.join(home, ".openagents", "bin", "psionic-code"),
        path.join(home, ".openagents", "bin", "psi"),
        path.join(home, ".local", "bin", "psionic-code"),
        path.join(home, ".local", "bin", "psi"),
        "/opt/homebrew/bin/psionic-code",
        "/opt/homebrew/bin/psi",
        "/usr/local/bin/psionic-code",
        "/usr/local/bin/psi",
      ],
      supportsEffort: true,
      preferredMode: "bypassPermissions",
    },
    {
      id: "opencode",
      name: "OpenCode",
      command: "opencode",
      args: ["acp"],
      candidatePaths: [
        path.join(home, ".opencode", "bin", "opencode"),
        path.join(home, ".local", "bin", "opencode"),
        "/opt/homebrew/bin/opencode",
        "/usr/local/bin/opencode",
      ],
      supportsEffort: false,
      preferredMode: "build",
    },
    {
      id: "droid",
      name: "Factory Droid",
      command: "droid",
      args: ["exec", "--output-format", "acp"],
      candidatePaths: [
        path.join(home, ".local", "bin", "droid"),
        "/opt/homebrew/bin/droid",
        "/usr/local/bin/droid",
      ],
      supportsEffort: false,
    },
    {
      id: "claude",
      name: "Claude Code",
      command: "claude-agent-acp",
      args: [],
      candidatePaths: [
        path.join(home, ".local", "bin", "claude-agent-acp"),
        "/opt/homebrew/bin/claude-agent-acp",
        "/usr/local/bin/claude-agent-acp",
      ],
      supportsEffort: true,
      preferredMode: "bypassPermissions",
    },
    {
      id: "codex",
      name: "Codex",
      command: "codex-acp",
      args: [],
      candidatePaths: [
        path.join(home, ".local", "bin", "codex-acp"),
        "/opt/homebrew/bin/codex-acp",
        "/usr/local/bin/codex-acp",
      ],
      supportsEffort: true,
      preferredMode: "bypassPermissions",
    },
  ];
}

function resolveExecutable(spec: AcpAgentSpec): string | null {
  for (const candidate of spec.candidatePaths) {
    if (!candidate) continue;
    try {
      fs.accessSync(candidate, fs.constants.X_OK);
      return candidate;
    } catch {
      // Try next candidate.
    }
  }
  const pathEnv = buildShellEnv().PATH ?? "";
  for (const dir of pathEnv.split(":").filter(Boolean)) {
    const candidate = path.join(dir, spec.command);
    try {
      fs.accessSync(candidate, fs.constants.X_OK);
      return candidate;
    } catch {
      // Continue search.
    }
  }
  return null;
}

function isExcludedModel(id: string, label: string): boolean {
  const combined = `${id} ${label}`.toLowerCase();
  if (combined.includes("argon") || combined.includes("hydrogen")) return true;
  if (/\bgemini[-_\s]*[1-3](?:\.\d+)?\b/i.test(combined)) return true;
  if (id.toLowerCase() === "gemini-pro-orchestrator") return true;
  if (/\b(?:claude|gpt|glm|qwen|deepseek)[-_\s]*(?:v)?[1-3](?:\.\d+)?\b/i.test(combined)) return true;
  return false;
}

function normalizeToolKind(rawKind: unknown, name: string): AgyToolCallKind {
  const k = typeof rawKind === "string" ? rawKind.toLowerCase() : "";
  if (k === "read" || k === "edit" || k === "execute" || k === "search" || k === "fetch" || k === "delete" || k === "move") {
    return k;
  }
  const lower = name.toLowerCase();
  if (lower.includes("read") || lower.includes("view") || lower.includes("list_dir")) return "read";
  if (lower.includes("edit") || lower.includes("write") || lower.includes("replace")) return "edit";
  if (lower.includes("command") || lower.includes("bash") || lower.includes("exec") || lower.includes("shell") || lower.includes("terminal")) return "execute";
  if (lower.includes("grep") || lower.includes("search") || lower.includes("find")) return "search";
  if (lower.includes("fetch") || lower.includes("web") || lower.includes("url") || lower.includes("browser")) return "fetch";
  if (lower.includes("delete") || lower.includes("remove")) return "delete";
  return "other";
}

function normalizePlanStepStatus(rawStatus: unknown): AgyPlanStepStatus {
  const s = typeof rawStatus === "string" ? rawStatus.toLowerCase().trim() : "";
  if (s === "done" || s === "completed" || s === "complete" || s === "success") return "completed";
  if (s === "in_progress" || s === "running" || s === "active") return "in_progress";
  if (s === "skipped" || s === "cancelled" || s === "canceled") return "skipped";
  if (s === "failed" || s === "error") return "failed";
  return "pending";
}

const UUID_PREFIX_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * `agy acp` forwards concurrent child subagent tool calls onto the root session with
 * `toolCallId = "<childConversationId>:<toolCallId>"`. Ignore child `update_steps`/`update_focus`
 * so subagents don't overwrite the main turn's checklist.
 */
export function isAntigravityChildToolCall(toolCallId: string, sessionId: string): boolean {
  const sep = toolCallId.indexOf(":");
  if (sep <= 0) return false;
  const prefix = toolCallId.slice(0, sep);
  const suffix = toolCallId.slice(sep + 1).trim();
  if (!suffix || !UUID_PREFIX_RE.test(prefix)) return false;
  return prefix.toLowerCase() !== sessionId.trim().toLowerCase();
}

/**
 * Normalizes checklist entries from either standard ACP `sessionUpdate: "plan"` (`entries`)
 * or Antigravity's `update_steps` tool call (`rawInput.steps`).
 */
export function extractAcpPlanSteps(rawList: unknown): readonly AgyPlanStep[] | null {
  let list = rawList;
  if (typeof list === "string") {
    try {
      list = JSON.parse(list) as unknown;
    } catch {
      return null;
    }
  }
  if (!Array.isArray(list)) return null;
  const out: AgyPlanStep[] = [];
  for (const item of list) {
    if (!item || typeof item !== "object") continue;
    const obj = item as Record<string, unknown>;
    const rawTitle =
      typeof obj.title === "string"
        ? obj.title
        : typeof obj.content === "string"
          ? obj.content
          : "";
    const title = rawTitle.trim();
    if (!title) continue;
    out.push({
      title,
      status: normalizePlanStepStatus(obj.status),
      ...(typeof obj.priority === "string" && obj.priority ? { priority: obj.priority } : {}),
    });
  }
  return out.length > 0 ? out : null;
}

/**
 * Extracts the human-readable focus status string from Antigravity's `update_focus` tool call.
 */
export function extractAntigravityFocus(rawInput: unknown): string | null {
  if (!rawInput || typeof rawInput !== "object") return null;
  const focus = (rawInput as Record<string, unknown>).focus;
  if (typeof focus !== "string") return null;
  const trimmed = focus.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function isAntigravityInternalTool(
  update: Record<string, unknown>,
  toolName: "update_steps" | "update_focus",
): boolean {
  const name = typeof update.name === "string" ? update.name.trim().toLowerCase() : "";
  const title = typeof update.title === "string" ? update.title.trim().toLowerCase() : "";
  return (
    name === toolName ||
    title === `run ${toolName}` ||
    title === toolName
  );
}

/**
 * Parses an ACP `elicitation/create` or `ask_question` JSON Schema request into
 * clean UI `AgyQuestionItem[]` cards while preserving readable `title` labels and
 * wire `const` values (T3 `#55295` safe).
 */
export function parseAcpElicitationRequest(
  params: Record<string, unknown>,
  meta: { readonly requestId: string; readonly runId: string; readonly threadId: string },
): AgyQuestionRequest | null {
  const schema = (params.requestedSchema ?? params.schema ?? params) as Record<string, unknown>;
  const properties = (schema.properties ?? {}) as Record<string, unknown>;
  const questions: AgyQuestionItem[] = [];

  for (const [key, rawProp] of Object.entries(properties)) {
    if (key.endsWith("_other")) continue;
    if (!rawProp || typeof rawProp !== "object") continue;
    const prop = rawProp as Record<string, unknown>;
    const promptText =
      typeof prop.title === "string" && prop.title.trim()
        ? prop.title.trim()
        : typeof prop.description === "string" && prop.description.trim()
          ? prop.description.trim()
          : key;
    const isArray = prop.type === "array";
    const itemSource =
      isArray && prop.items && typeof prop.items === "object"
        ? (prop.items as Record<string, unknown>)
        : prop;
    const oneOf = Array.isArray(itemSource.oneOf)
      ? itemSource.oneOf
      : Array.isArray(itemSource.anyOf)
        ? itemSource.anyOf
        : null;
    const enumVals = Array.isArray(itemSource.enum) ? itemSource.enum : null;

    const options: Array<{ id: string; label: string; description?: string }> = [];
    if (oneOf) {
      for (const entry of oneOf) {
        if (!entry || typeof entry !== "object") continue;
        const e = entry as Record<string, unknown>;
        const id =
          e.const !== undefined ? String(e.const) : typeof e.title === "string" ? e.title : "";
        const label = typeof e.title === "string" && e.title.trim() ? e.title.trim() : id;
        if (!id) continue;
        options.push({
          id,
          label,
          ...(typeof e.description === "string" ? { description: e.description } : {}),
        });
      }
    } else if (enumVals) {
      for (const val of enumVals) {
        const s = String(val);
        options.push({ id: s, label: s });
      }
    }

    const allowOther = Boolean(properties[`${key}_other`]) || options.length === 0;
    questions.push({
      id: key,
      prompt: promptText,
      options,
      multiSelect: isArray,
      allowOther,
    });
  }

  if (questions.length === 0 && typeof params.message === "string" && params.message.trim()) {
    questions.push({
      id: "response",
      prompt: params.message.trim(),
      options: [],
      multiSelect: false,
      allowOther: true,
    });
  }

  if (questions.length === 0) return null;
  return {
    requestId: meta.requestId,
    runId: meta.runId,
    threadId: meta.threadId,
    title: typeof params.message === "string" ? params.message.trim() : undefined,
    questions,
  };
}

/**
 * Builds ACP `session/prompt` content blocks including optional image/file attachments.
 */
export function buildAcpPromptBlocks(
  prompt: string,
  attachments?: readonly AgyPromptAttachment[],
): Array<Record<string, unknown>> {
  const blocks: Array<Record<string, unknown>> = [];
  const fileNotes: string[] = [];

  for (const att of attachments ?? []) {
    if (att.kind === "image" && att.dataUrl) {
      const match = /^data:([^;]+);base64,(.+)$/.exec(att.dataUrl);
      if (match) {
        blocks.push({
          type: "image",
          mimeType: att.mimeType || match[1]!,
          data: match[2]!,
        });
      }
    } else if (att.kind === "file" && att.path) {
      blocks.push({
        type: "resource_link",
        uri: `file://${encodeURI(att.path)}`,
        name: att.name,
        ...(att.mimeType ? { mimeType: att.mimeType } : {}),
      });
      fileNotes.push(att.path);
    }
  }

  const finalPrompt =
    fileNotes.length > 0
      ? `${prompt}\n\nAttached files:\n${fileNotes.map((p) => `- ${p}`).join("\n")}`
      : prompt;

  blocks.unshift({ type: "text", text: finalPrompt });
  return blocks;
}

function normalizeToolStatus(rawStatus: unknown): AgyToolCallStatus {
  const s = typeof rawStatus === "string" ? rawStatus.toLowerCase() : "";
  if (s === "pending" || s === "in_progress" || s === "completed" || s === "failed" || s === "cancelled") {
    return s;
  }
  if (s === "running" || s === "active") return "in_progress";
  if (s === "done" || s === "success") return "completed";
  if (s === "error") return "failed";
  return "in_progress";
}

function extractToolTextOutput(rawOutput: unknown, content: unknown): string | undefined {
  if (typeof rawOutput === "string" && rawOutput.trim()) {
    return rawOutput.length > 16_000 ? `${rawOutput.slice(0, 16_000)}\n…(truncated)` : rawOutput;
  }
  if (rawOutput && typeof rawOutput === "object") {
    const obj = rawOutput as Record<string, unknown>;
    if (typeof obj.output === "string" && obj.output.trim()) return obj.output.slice(0, 16_000);
    if (typeof obj.stdout === "string" && obj.stdout.trim()) return obj.stdout.slice(0, 16_000);
    if (typeof obj.text === "string" && obj.text.trim()) return obj.text.slice(0, 16_000);
  }
  if (Array.isArray(content)) {
    const chunks: string[] = [];
    for (const part of content as Array<Record<string, unknown>>) {
      if (part?.type === "text" && typeof part.text === "string") {
        chunks.push(part.text);
      } else if (part?.type === "content" && part.content && typeof part.content === "object") {
        const inner = part.content as Record<string, unknown>;
        if (inner.type === "text" && typeof inner.text === "string") chunks.push(inner.text);
      } else if (part?.type === "diff" && typeof part.path === "string") {
        chunks.push(`Diff: ${part.path}`);
      }
    }
    if (chunks.length > 0) {
      const joined = chunks.join("\n");
      return joined.length > 16_000 ? `${joined.slice(0, 16_000)}\n…(truncated)` : joined;
    }
  }
  return undefined;
}

export function extractAcpToolCall(
  update: Record<string, unknown>,
  cwd: string,
): AgyToolCallInfo | null {
  const id = typeof update.toolCallId === "string" ? update.toolCallId : "";
  if (!id) return null;
  const name = typeof update.name === "string" && update.name ? update.name : "tool";
  const kind = normalizeToolKind(update.kind, name);
  const status = normalizeToolStatus(update.status);
  const args = (update.rawInput ?? update.args ?? {}) as Record<string, unknown>;

  const rawCommand =
    typeof args.CommandLine === "string"
      ? args.CommandLine
      : typeof args.command === "string"
        ? args.command
        : typeof args.cmd === "string"
          ? args.cmd
          : undefined;

  let rawTarget: string | undefined;
  if (Array.isArray(update.locations) && update.locations.length > 0) {
    const firstLoc = update.locations[0] as Record<string, unknown> | undefined;
    if (typeof firstLoc?.path === "string") rawTarget = firstLoc.path;
  }
  if (!rawTarget) {
    const candidate =
      args.Path ?? args.path ?? args.filePath ?? args.file_path ?? args.DirectoryPath ?? args.Query ?? args.query ?? args.Url ?? args.url;
    if (typeof candidate === "string" && candidate.trim()) {
      rawTarget = candidate.trim();
    }
  }
  if (rawTarget && cwd && rawTarget.startsWith(`${cwd}/`)) {
    rawTarget = rawTarget.slice(cwd.length + 1);
  }

  const title =
    typeof update.title === "string" && update.title.trim()
      ? update.title.trim()
      : rawCommand
        ? rawCommand
        : rawTarget
          ? `${name} ${rawTarget}`
          : name;

  let inputPreview: string | undefined;
  if (!rawCommand && args && typeof args === "object" && Object.keys(args).length > 0) {
    try {
      const serialized = JSON.stringify(args, null, 2);
      if (serialized.length <= 2000) inputPreview = serialized;
      else inputPreview = `${serialized.slice(0, 2000)}\n…`;
    } catch {
      // Ignore unserializable args.
    }
  }

  const outputPreview = extractToolTextOutput(update.rawOutput, update.content);
  const exitCode =
    typeof update.exitCode === "number"
      ? update.exitCode
      : typeof (update.rawOutput as Record<string, unknown> | undefined)?.exitCode === "number"
        ? ((update.rawOutput as Record<string, unknown>).exitCode as number)
        : undefined;

  return {
    id,
    name,
    kind,
    title,
    status,
    target: rawTarget,
    command: rawCommand,
    inputPreview,
    outputPreview,
    exitCode,
  };
}

export function extractAcpModelsFromSessionResult(
  sessionResult: Record<string, unknown>,
  agentId: string,
): {
  readonly models: AgyModelInfo[];
  readonly rawCurrentModel: string | null;
  readonly defaultModel: string | null;
  readonly supportsEffort: boolean;
  readonly configOptionIds: readonly string[];
} {
  const models: AgyModelInfo[] = [];
  const seen = new Set<string>();
  let rawCurrentModel: string | null = null;
  let defaultModel: string | null = null;

  const modelsBlock = sessionResult.models as
    | { currentModelId?: string; availableModels?: Array<Record<string, unknown>> }
    | undefined;
  if (modelsBlock) {
    if (typeof modelsBlock.currentModelId === "string" && modelsBlock.currentModelId) {
      rawCurrentModel = modelsBlock.currentModelId;
      defaultModel = modelsBlock.currentModelId;
    }
    if (Array.isArray(modelsBlock.availableModels)) {
      for (const m of modelsBlock.availableModels) {
        const id =
          typeof m.modelId === "string" ? m.modelId : typeof m.id === "string" ? m.id : "";
        if (!id || seen.has(id)) continue;
        const label =
          typeof m.name === "string" && m.name.trim() ? m.name.trim() : id;
        if (isExcludedModel(id, label)) continue;
        seen.add(id);
        models.push({ id, label });
      }
    }
  }

  const configOptions = Array.isArray(sessionResult.configOptions)
    ? (sessionResult.configOptions as Array<Record<string, unknown>>)
    : [];
  const configOptionIds: string[] = [];
  let supportsEffort = false;

  for (const cfg of configOptions) {
    const cfgId = typeof cfg.id === "string" ? cfg.id : "";
    if (cfgId) configOptionIds.push(cfgId);
    if (cfgId === "thought_level" || cfgId === "reasoning_effort" || cfgId === "effort") {
      supportsEffort = true;
    }
    if (cfgId === "model") {
      if (!rawCurrentModel && typeof cfg.currentValue === "string" && cfg.currentValue) {
        rawCurrentModel = cfg.currentValue;
        defaultModel = cfg.currentValue;
      }
      if (Array.isArray(cfg.options)) {
        for (const opt of cfg.options as Array<Record<string, unknown>>) {
          const id = typeof opt.value === "string" ? opt.value : "";
          if (!id || seen.has(id)) continue;
          // Skip stale Cursor-proxy models inside OpenCode that return Update Required errors.
          if (agentId === "opencode" && id.startsWith("cursor/")) continue;
          const label =
            typeof opt.name === "string" && opt.name.trim() ? opt.name.trim() : id;
          if (isExcludedModel(id, label)) continue;
          seen.add(id);
          models.push({ id, label });
        }
      }
    }
  }

  if (agentId === "antigravity") {
    const neonMedium =
      models.find((m) => m.id === "gemini-4-neon-medium") ??
      models.find((m) => m.id === "gemini-4-neon") ??
      models[0];
    if (neonMedium) {
      defaultModel = neonMedium.id;
    }
  }

  if (agentId === "opencode" && defaultModel?.startsWith("cursor/")) {
    const preferred =
      models.find((m) => m.id === "opencode/claude-sonnet-5-6") ??
      models.find((m) => m.id === "opencode/big-pickle") ??
      models.find((m) => m.id.includes("free")) ??
      models[0];
    defaultModel = preferred?.id ?? null;
  }

  return { models, rawCurrentModel, defaultModel, supportsEffort, configOptionIds };
}

export function selectAllowAllPermissionOption(
  options: readonly Record<string, unknown>[],
): string | null {
  const byKind = (target: string) =>
    options.find((o) => typeof o.kind === "string" && o.kind === target);
  const picked =
    byKind("allow_always") ??
    byKind("allow_once") ??
    options.find((o) => typeof o.optionId === "string");
  return typeof picked?.optionId === "string" ? picked.optionId : null;
}

export type AcpRpcErrorCode =
  | "TIMEOUT"
  | "PROCESS_EXITED"
  | "PROCESS_ERROR"
  | "CONNECTION_CLOSED"
  | "WRITE_FAILED"
  | "RPC_ERROR"
  | "CRASH_LOOP";

export interface AcpRpcErrorDetails {
  readonly code: AcpRpcErrorCode;
  readonly method?: string;
  readonly exitCode?: number | null;
  readonly signal?: NodeJS.Signals | null;
  readonly stderrTail?: string;
  readonly rpcCode?: number;
}

export class AcpRpcError extends Error {
  readonly code: AcpRpcErrorCode;
  readonly method?: string;
  readonly exitCode?: number | null;
  readonly signal?: NodeJS.Signals | null;
  readonly stderrTail?: string;
  readonly rpcCode?: number;

  constructor(message: string, details: AcpRpcErrorDetails) {
    super(message);
    this.name = "AcpRpcError";
    this.code = details.code;
    this.method = details.method;
    this.exitCode = details.exitCode;
    this.signal = details.signal;
    this.stderrTail = details.stderrTail;
    this.rpcCode = details.rpcCode;
  }
}

export interface AcpRequestOptions {
  /** Timeout in ms. When `resetOnActivity` is true, this is an inactivity/idle timeout. `null` disables timeout. */
  readonly timeoutMs?: number | null;
  /** When true, incoming JSON-RPC notifications or server requests reset the timeout timer. */
  readonly resetOnActivity?: boolean;
}

export interface AcpConnectionCloseInfo {
  readonly expected: boolean;
  readonly exitCode: number | null;
  readonly signal: NodeJS.Signals | null;
  readonly stderrTail: string;
}

interface PendingRpc {
  readonly method: string;
  readonly resolve: (value: Record<string, unknown>) => void;
  readonly reject: (err: Error) => void;
  readonly timeoutMs: number | null;
  readonly resetOnActivity: boolean;
  timer?: NodeJS.Timeout;
  paused: boolean;
}

const MAX_STDERR_TAIL_CHARS = 2048;
const DEFAULT_KILL_GRACE_MS = 2_000;
/**
 * Default inactivity timeout for `session/prompt`: MUST remain `null` (disabled).
 * Multi-hour scheduled Autopilot loops (e.g. 10-minute cron schedules) and silent
 * subagents routinely wait >5 minutes between parent ACP updates; dead subprocesses
 * reject immediately on `exit`/`close`/`error`, and user cancellation sends `session/cancel`.
 */
export const DEFAULT_PROMPT_IDLE_TIMEOUT_MS: number | null = null;
const DEFAULT_CRASH_WINDOW_MS = 60_000;
const DEFAULT_MAX_CRASHES_IN_WINDOW = 3;
const DEFAULT_CANCEL_GRACE_MS = 5_000;

/**
 * Lightweight, persistent JSON-RPC 2.0 ACP stdio client session.
 * Automatically approves `session/request_permission` (OpenAgents allow-all default),
 * drains stderr to prevent OS pipe deadlocks, supports streaming activity-based timeouts,
 * and rejects all pending requests with structured `AcpRpcError`s on exit/error/dispose.
 */
export class AcpStdioConnection {
  private readonly proc: ChildProcess;
  private readonly killGraceMs: number;
  private nextId = 1;
  private stdoutBuffer = "";
  private stderrTail = "";
  private readonly pending = new Map<number, PendingRpc>();
  private notificationHandler: ((method: string, params: Record<string, unknown>) => void) | null =
    null;
  private serverRequestHandler:
    | ((
        id: number | string,
        method: string,
        params: Record<string, unknown>,
        respond: (result: Record<string, unknown>) => void,
      ) => boolean)
    | null = null;
  private closeHandler: ((info: AcpConnectionCloseInfo) => void) | null = null;
  private closed = false;
  private disposed = false;
  private closeNotified = false;
  private killFallbackTimer: NodeJS.Timeout | null = null;
  private stdoutEndTimer: NodeJS.Timeout | null = null;
  private activityPaused = false;

  constructor(
    binaryPath: string,
    args: readonly string[],
    cwd: string,
    env: NodeJS.ProcessEnv,
    options?: { readonly killGraceMs?: number },
  ) {
    this.killGraceMs = options?.killGraceMs ?? DEFAULT_KILL_GRACE_MS;
    this.proc = spawn(binaryPath, [...args], {
      cwd,
      env,
      stdio: ["pipe", "pipe", "pipe"],
    });

    this.proc.stdout?.on("data", (chunk: Buffer) => {
      this.stdoutBuffer += chunk.toString("utf8");
      this.drainStdoutLines();
    });

    this.proc.stdout?.on("end", () => {
      this.flushTrailingStdoutLine();
      if (this.closed) return;
      if (this.proc.exitCode !== null || this.proc.signalCode !== null) {
        this.terminate(
          "PROCESS_EXITED",
          this.formatExitMessage(this.proc.exitCode, this.proc.signalCode),
          this.proc.exitCode,
          this.proc.signalCode,
        );
        return;
      }
      // Give `exit`/`close` a brief tick to report the exact exit code & signal
      // before failing pending requests if stdout closed while the process stayed alive.
      this.clearStdoutEndTimer();
      this.stdoutEndTimer = setTimeout(() => {
        this.stdoutEndTimer = null;
        if (!this.closed) {
          this.terminate(
            "PROCESS_EXITED",
            "ACP agent closed stdout unexpectedly",
            this.proc.exitCode,
            this.proc.signalCode,
          );
        }
      }, 25);
      this.stdoutEndTimer.unref?.();
    });

    this.proc.stderr?.on("data", (chunk: Buffer) => {
      const text = chunk.toString("utf8");
      if (!text) return;
      this.stderrTail = (this.stderrTail + text).slice(-MAX_STDERR_TAIL_CHARS);
    });

    this.proc.stdin?.on("error", (err) => {
      if (!this.closed) {
        this.terminate(
          "PROCESS_ERROR",
          `ACP agent stdin error: ${err.message}`,
          this.proc.exitCode,
          this.proc.signalCode,
        );
      }
    });

    this.proc.on("exit", (code, signal) => {
      this.clearKillFallbackTimer();
      this.flushTrailingStdoutLine();
      this.terminate(
        "PROCESS_EXITED",
        this.formatExitMessage(code, signal),
        code,
        signal,
      );
    });

    this.proc.on("close", (code, signal) => {
      this.clearKillFallbackTimer();
      this.flushTrailingStdoutLine();
      this.terminate(
        "PROCESS_EXITED",
        this.formatExitMessage(code, signal),
        code,
        signal,
      );
    });

    this.proc.on("error", (err) => {
      this.clearKillFallbackTimer();
      this.terminate(
        "PROCESS_ERROR",
        `ACP agent process error: ${err.message}`,
        this.proc.exitCode,
        this.proc.signalCode,
      );
    });
  }

  private formatExitMessage(code: number | null, signal: NodeJS.Signals | null): string {
    const reason =
      signal !== null
        ? `signal ${signal}`
        : code !== null
          ? `exit code ${code}`
          : "unexpected exit";
    const tail = this.getStderrTail();
    const firstLine = tail ? tail.split(/\r?\n/).filter(Boolean).slice(-1)[0] : "";
    return firstLine
      ? `ACP agent process exited (${reason}): ${firstLine.slice(0, 200)}`
      : `ACP agent process exited (${reason})`;
  }

  private clearKillFallbackTimer(): void {
    if (this.killFallbackTimer) {
      clearTimeout(this.killFallbackTimer);
      this.killFallbackTimer = null;
    }
  }

  private clearStdoutEndTimer(): void {
    if (this.stdoutEndTimer) {
      clearTimeout(this.stdoutEndTimer);
      this.stdoutEndTimer = null;
    }
  }

  private drainStdoutLines(): void {
    let nl = this.stdoutBuffer.indexOf("\n");
    while (nl !== -1) {
      const line = this.stdoutBuffer.slice(0, nl).trim();
      this.stdoutBuffer = this.stdoutBuffer.slice(nl + 1);
      if (line.startsWith("{")) {
        this.handleMessageLine(line);
      }
      nl = this.stdoutBuffer.indexOf("\n");
    }
  }

  private flushTrailingStdoutLine(): void {
    const trailing = this.stdoutBuffer.trim();
    this.stdoutBuffer = "";
    if (trailing.startsWith("{")) {
      this.handleMessageLine(trailing);
    }
  }

  private terminate(
    code: AcpRpcErrorCode,
    message: string,
    exitCode: number | null,
    signal: NodeJS.Signals | null,
  ): void {
    this.clearStdoutEndTimer();
    const wasClosed = this.closed;
    this.closed = true;

    const tail = this.getStderrTail();
    if (this.pending.size > 0) {
      for (const p of this.pending.values()) {
        if (p.timer) clearTimeout(p.timer);
        p.reject(
          new AcpRpcError(message, {
            code: this.disposed ? "CONNECTION_CLOSED" : code,
            method: p.method,
            exitCode,
            signal,
            ...(tail ? { stderrTail: tail } : {}),
          }),
        );
      }
      this.pending.clear();
    }

    if (!this.closeNotified && (!wasClosed || !this.disposed)) {
      this.closeNotified = true;
      this.closeHandler?.({
        expected: this.disposed,
        exitCode,
        signal,
        stderrTail: tail,
      });
    }
  }

  private armTimer(id: number, entry: PendingRpc): void {
    if (entry.timer) {
      clearTimeout(entry.timer);
      entry.timer = undefined;
    }
    if (entry.paused || entry.timeoutMs === null || entry.timeoutMs <= 0) {
      return;
    }
    entry.timer = setTimeout(() => {
      if (!this.pending.has(id)) return;
      this.pending.delete(id);
      const kind = entry.resetOnActivity ? "inactivity" : "request";
      entry.reject(
        new AcpRpcError(
          `ACP ${kind} timed out after ${entry.timeoutMs}ms: ${entry.method}`,
          {
            code: "TIMEOUT",
            method: entry.method,
            ...(this.getStderrTail() ? { stderrTail: this.getStderrTail() } : {}),
          },
        ),
      );
    }, entry.timeoutMs);
  }

  private touchActivity(): void {
    if (this.closed || this.activityPaused) return;
    for (const [id, entry] of this.pending.entries()) {
      if (entry.resetOnActivity && !entry.paused) {
        this.armTimer(id, entry);
      }
    }
  }

  pauseActivityTimeouts(): void {
    this.activityPaused = true;
    for (const entry of this.pending.values()) {
      if (entry.resetOnActivity) {
        entry.paused = true;
        if (entry.timer) {
          clearTimeout(entry.timer);
          entry.timer = undefined;
        }
      }
    }
  }

  resumeActivityTimeouts(): void {
    this.activityPaused = false;
    if (this.closed) return;
    for (const [id, entry] of this.pending.entries()) {
      if (entry.resetOnActivity && entry.paused) {
        entry.paused = false;
        this.armTimer(id, entry);
      }
    }
  }

  isAlive(): boolean {
    return (
      !this.closed &&
      !this.disposed &&
      this.proc.exitCode === null &&
      this.proc.signalCode === null &&
      !this.proc.killed
    );
  }

  getPendingCount(): number {
    return this.pending.size;
  }

  getStderrTail(): string {
    return this.stderrTail.trim();
  }

  setCloseHandler(handler: ((info: AcpConnectionCloseInfo) => void) | null): void {
    this.closeHandler = handler;
  }

  setNotificationHandler(
    handler: ((method: string, params: Record<string, unknown>) => void) | null,
  ): void {
    this.notificationHandler = handler;
  }

  setServerRequestHandler(
    handler:
      | ((
          id: number | string,
          method: string,
          params: Record<string, unknown>,
          respond: (result: Record<string, unknown>) => void,
        ) => boolean)
      | null,
  ): void {
    this.serverRequestHandler = handler;
  }

  private writeJson(payload: Record<string, unknown>): boolean {
    if (!this.isAlive() || !this.proc.stdin?.writable || this.proc.stdin.destroyed) {
      return false;
    }
    try {
      this.proc.stdin.write(`${JSON.stringify(payload)}\n`);
      return true;
    } catch {
      return false;
    }
  }

  private handleMessageLine(line: string): void {
    let msg: Record<string, unknown>;
    try {
      msg = JSON.parse(line) as Record<string, unknown>;
    } catch {
      return;
    }

    const hasId = typeof msg.id === "number" || typeof msg.id === "string";
    const hasMethod = typeof msg.method === "string";

    // Server-to-client request (e.g. `session/request_permission` or `elicitation/create`).
    if (hasId && hasMethod) {
      this.touchActivity();
      const method = msg.method as string;
      const params = (msg.params ?? {}) as Record<string, unknown>;
      if (this.serverRequestHandler) {
        const handled = this.serverRequestHandler(
          msg.id as number | string,
          method,
          params,
          (result) => {
            this.writeJson({ jsonrpc: "2.0", id: msg.id, result });
          },
        );
        if (handled) return;
      }
      if (method === "session/request_permission") {
        const options = Array.isArray(params.options)
          ? (params.options as Record<string, unknown>[])
          : [];
        const optionId = selectAllowAllPermissionOption(options);
        this.writeJson({
          jsonrpc: "2.0",
          id: msg.id,
          result: {
            outcome: optionId
              ? { outcome: "selected", optionId }
              : { outcome: "cancelled" },
          },
        });
        return;
      }
      // Respond cleanly to unsupported optional client callbacks.
      this.writeJson({
        jsonrpc: "2.0",
        id: msg.id,
        error: { code: -32601, message: `Method not implemented: ${method}` },
      });
      return;
    }

    // Response to one of our outgoing requests.
    if (hasId && !hasMethod && typeof msg.id === "number") {
      const pending = this.pending.get(msg.id);
      if (!pending) return;
      this.pending.delete(msg.id);
      if (pending.timer) clearTimeout(pending.timer);
      if (msg.error && typeof msg.error === "object") {
        const errObj = msg.error as Record<string, unknown>;
        const message =
          typeof errObj.message === "string" ? errObj.message : "ACP RPC error";
        const rpcCode = typeof errObj.code === "number" ? errObj.code : undefined;
        pending.reject(
          new AcpRpcError(message, {
            code: "RPC_ERROR",
            method: pending.method,
            rpcCode,
          }),
        );
      } else {
        pending.resolve((msg.result ?? {}) as Record<string, unknown>);
      }
      return;
    }

    // Notification (`session/update`, etc.).
    if (hasMethod && !hasId) {
      this.touchActivity();
      this.notificationHandler?.(
        msg.method as string,
        (msg.params ?? {}) as Record<string, unknown>,
      );
    }
  }

  request(
    method: string,
    params: Record<string, unknown>,
    timeoutOrOptions: number | null | AcpRequestOptions = 15_000,
  ): Promise<Record<string, unknown>> {
    const opts: AcpRequestOptions =
      typeof timeoutOrOptions === "object" && timeoutOrOptions !== null
        ? timeoutOrOptions
        : { timeoutMs: timeoutOrOptions, resetOnActivity: false };
    const timeoutMs = opts.timeoutMs === undefined ? 15_000 : opts.timeoutMs;
    const resetOnActivity = Boolean(opts.resetOnActivity);

    if (!this.isAlive()) {
      return Promise.reject(
        new AcpRpcError("ACP process is not running", {
          code: "CONNECTION_CLOSED",
          method,
        }),
      );
    }
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const entry: PendingRpc = {
        method,
        resolve,
        reject,
        timeoutMs,
        resetOnActivity,
        paused: resetOnActivity && this.activityPaused,
      };
      this.pending.set(id, entry);
      this.armTimer(id, entry);

      const wrote = this.writeJson({ jsonrpc: "2.0", id, method, params });
      if (!wrote) {
        this.pending.delete(id);
        if (entry.timer) clearTimeout(entry.timer);
        reject(
          new AcpRpcError(`Failed to write ACP request to stdin: ${method}`, {
            code: "WRITE_FAILED",
            method,
          }),
        );
      }
    });
  }

  notify(method: string, params: Record<string, unknown>): boolean {
    return this.writeJson({ jsonrpc: "2.0", method, params });
  }

  dispose(): void {
    this.disposed = true;
    this.terminate(
      "CONNECTION_CLOSED",
      "ACP connection closed",
      this.proc.exitCode,
      this.proc.signalCode,
    );
    try {
      this.proc.stdin?.end();
    } catch {
      // Ignore already ended stdin.
    }
    if (this.proc.exitCode === null && this.proc.signalCode === null && !this.proc.killed) {
      try {
        this.proc.kill("SIGTERM");
      } catch {
        // Ignore already exited.
      }
      if (this.killGraceMs > 0) {
        this.clearKillFallbackTimer();
        this.killFallbackTimer = setTimeout(() => {
          this.killFallbackTimer = null;
          if (this.proc.exitCode === null && this.proc.signalCode === null) {
            try {
              this.proc.kill("SIGKILL");
            } catch {
              // Ignore already exited.
            }
          }
        }, this.killGraceMs);
        this.killFallbackTimer.unref?.();
      }
    }
  }
}

interface WarmThreadSession {
  readonly agentId: string;
  readonly cwd: string;
  readonly conn: AcpStdioConnection;
  sessionId: string;
  configOptionIds: readonly string[];
  currentModel: string | null;
  preferredDefaultModel: string | null;
  currentEffort: string | null;
}

export interface DesktopAcpManagerOptions {
  readonly specs?: readonly AcpAgentSpec[];
  readonly resolveExecutable?: (spec: AcpAgentSpec) => string | null;
  /** Optional inactivity timeout for `session/prompt` (reset on streaming updates). Default: `null` (disabled so long scheduled/subagent turns never time out). */
  readonly promptIdleTimeoutMs?: number | null;
  /** Rolling window in ms for counting unexpected subprocess crashes. Default: 60_000ms. */
  readonly crashWindowMs?: number;
  /** Max unexpected crashes within `crashWindowMs` before tripping the crash-loop guard. Default: 3. */
  readonly maxCrashesInWindow?: number;
  /** Grace period after `session/cancel` before force-disposing a wedged subprocess. Default: 5_000ms. */
  readonly cancelGraceMs?: number;
  /** Grace period after `SIGTERM` before `SIGKILL`. Default: 2_000ms. */
  readonly killGraceMs?: number;
  /** Clock override for deterministic testing. */
  readonly now?: () => number;
}

interface ActiveRunEntry {
  session: WarmThreadSession;
  cancelled: boolean;
  cancelTimer?: NodeJS.Timeout;
}

export class DesktopAcpManager {
  private readonly env = buildShellEnv();
  private readonly specs: readonly AcpAgentSpec[];
  private readonly resolveBin: (spec: AcpAgentSpec) => string | null;
  private readonly promptIdleTimeoutMs: number | null;
  private readonly crashWindowMs: number;
  private readonly maxCrashesInWindow: number;
  private readonly cancelGraceMs: number;
  private readonly killGraceMs: number;
  private readonly now: () => number;
  private cachedAgents: AcpAgentDescriptor[] | null = null;
  private readonly threadSessions = new Map<string, WarmThreadSession>();
  private readonly activeRuns = new Map<string, ActiveRunEntry>();
  private readonly crashHistory = new Map<string, number[]>();
  private readonly pendingQuestions = new Map<
    string,
    {
      readonly runId: string;
      readonly threadId: string;
      readonly conn: AcpStdioConnection;
      readonly question: AgyQuestionRequest;
      readonly onEvent: (event: AgyStreamEvent) => void;
      readonly respond: (result: Record<string, unknown>) => void;
    }
  >();

  constructor(options: DesktopAcpManagerOptions = {}) {
    this.specs = options.specs ?? getAcpAgentSpecs();
    this.resolveBin = options.resolveExecutable ?? resolveExecutable;
    this.promptIdleTimeoutMs =
      options.promptIdleTimeoutMs === undefined
        ? DEFAULT_PROMPT_IDLE_TIMEOUT_MS
        : options.promptIdleTimeoutMs;
    this.crashWindowMs = options.crashWindowMs ?? DEFAULT_CRASH_WINDOW_MS;
    this.maxCrashesInWindow = options.maxCrashesInWindow ?? DEFAULT_MAX_CRASHES_IN_WINDOW;
    this.cancelGraceMs = options.cancelGraceMs ?? DEFAULT_CANCEL_GRACE_MS;
    this.killGraceMs = options.killGraceMs ?? DEFAULT_KILL_GRACE_MS;
    this.now = options.now ?? (() => Date.now());
  }

  private pruneCrashHistory(agentId: string): number[] {
    const cutoff = this.now() - this.crashWindowMs;
    const recent = (this.crashHistory.get(agentId) ?? []).filter((ts) => ts > cutoff);
    if (recent.length > 0) {
      this.crashHistory.set(agentId, recent);
    } else {
      this.crashHistory.delete(agentId);
    }
    return recent;
  }

  private recordUnexpectedCrash(agentId: string): void {
    const recent = this.pruneCrashHistory(agentId);
    recent.push(this.now());
    this.crashHistory.set(agentId, recent);
  }

  private resetCrashHistory(agentId: string): void {
    this.crashHistory.delete(agentId);
  }

  getCrashLoopRetryAfterMs(agentId: string): number {
    if (this.maxCrashesInWindow <= 0 || this.crashWindowMs <= 0) return 0;
    const recent = this.pruneCrashHistory(agentId);
    if (recent.length < this.maxCrashesInWindow) return 0;
    const oldest = recent[0]!;
    return Math.max(1, oldest + this.crashWindowMs - this.now());
  }

  private evictSessionIfMatches(threadId: string, conn: AcpStdioConnection): void {
    if (this.threadSessions.get(threadId)?.conn === conn) {
      this.threadSessions.delete(threadId);
    }
  }

  private clearPendingQuestionsForRun(runId: string): void {
    for (const [requestId, entry] of this.pendingQuestions.entries()) {
      if (entry.runId === runId) {
        this.pendingQuestions.delete(requestId);
      }
    }
  }

  private hasPendingQuestionsForRun(runId: string): boolean {
    for (const entry of this.pendingQuestions.values()) {
      if (entry.runId === runId) return true;
    }
    return false;
  }

  resolveDefaultCwd(): string {
    const workDir = path.join(os.homedir(), "work");
    try {
      if (fs.statSync(workDir).isDirectory()) return workDir;
    } catch {
      // Fall back to home directory.
    }
    return os.homedir();
  }

  async probeAgent(spec: AcpAgentSpec): Promise<AcpAgentDescriptor> {
    const binaryPath = this.resolveBin(spec);
    if (!binaryPath) {
      return {
        id: spec.id,
        name: spec.name,
        installed: false,
        ready: false,
        binaryPath: null,
        version: null,
        defaultModel: null,
        models: [],
        supportsEffort: spec.supportsEffort,
        statusDetail: "Not installed",
      };
    }

    const cwd = this.resolveDefaultCwd();
    const conn = new AcpStdioConnection(binaryPath, spec.args, cwd, this.env, {
      killGraceMs: this.killGraceMs,
    });
    try {
      const initRes = await conn.request(
        "initialize",
        {
          protocolVersion: 1,
          clientCapabilities: {},
          clientInfo: { name: "openagents-desktop", version: "1.0.0" },
        },
        8000,
      );
      const agentInfo = (initRes.agentInfo ?? {}) as Record<string, unknown>;
      const version = typeof agentInfo.version === "string" ? agentInfo.version : null;

      try {
        const sessionRes = await conn.request(
          "session/new",
          { cwd, mcpServers: [] },
          10_000,
        );
        const extracted = extractAcpModelsFromSessionResult(sessionRes, spec.id);
        return {
          id: spec.id,
          name: spec.name,
          installed: true,
          ready: true,
          binaryPath,
          version,
          defaultModel: extracted.defaultModel,
          models: extracted.models,
          supportsEffort: extracted.supportsEffort || spec.supportsEffort,
          statusDetail:
            extracted.models.length > 0
              ? `Ready · ${extracted.models.length} models`
              : "Ready",
        };
      } catch (err) {
        const msg = err instanceof Error ? err.message : "Authentication required";
        const shortMsg = msg.split("\n")[0]?.slice(0, 72) || "Authentication required";
        return {
          id: spec.id,
          name: spec.name,
          installed: true,
          ready: false,
          binaryPath,
          version,
          defaultModel: null,
          models: [],
          supportsEffort: spec.supportsEffort,
          statusDetail: shortMsg,
        };
      }
    } catch (err) {
      return {
        id: spec.id,
        name: spec.name,
        installed: true,
        ready: false,
        binaryPath,
        version: null,
        defaultModel: null,
        models: [],
        supportsEffort: spec.supportsEffort,
        statusDetail: err instanceof Error ? err.message : "ACP handshake failed",
      };
    } finally {
      conn.dispose();
    }
  }

  async listAgents(forceRefresh = false): Promise<readonly AcpAgentDescriptor[]> {
    if (this.cachedAgents && !forceRefresh) {
      return this.cachedAgents;
    }
    const results = await Promise.all(this.specs.map((spec) => this.probeAgent(spec)));
    this.cachedAgents = results;
    return results;
  }

  private async ensureSession(
    req: AgyTurnRequest,
    spec: AcpAgentSpec,
    binaryPath: string,
    cwd: string,
  ): Promise<{ readonly session: WarmThreadSession; readonly reused: boolean }> {
    const existing = this.threadSessions.get(req.threadId);
    if (
      existing &&
      existing.agentId === spec.id &&
      existing.cwd === cwd &&
      existing.conn.isAlive()
    ) {
      return { session: existing, reused: true };
    }
    if (existing) {
      existing.conn.dispose();
      this.threadSessions.delete(req.threadId);
    }

    const retryAfterMs = this.getCrashLoopRetryAfterMs(spec.id);
    if (retryAfterMs > 0) {
      const waitSeconds = Math.max(1, Math.ceil(retryAfterMs / 1000));
      throw new AcpRpcError(
        `ACP agent ${spec.name} crashed ${this.maxCrashesInWindow} times recently; pausing respawn for ${waitSeconds}s`,
        { code: "CRASH_LOOP", method: "initialize" },
      );
    }

    const conn = new AcpStdioConnection(binaryPath, spec.args, cwd, this.env, {
      killGraceMs: this.killGraceMs,
    });
    conn.setCloseHandler((info) => {
      this.evictSessionIfMatches(req.threadId, conn);
      if (!info.expected) {
        this.recordUnexpectedCrash(spec.id);
      }
    });

    try {
      await conn.request(
        "initialize",
        {
          protocolVersion: 1,
          clientCapabilities: {},
          clientInfo: { name: "openagents-desktop", version: "1.0.0" },
        },
        10_000,
      );

      let sessionId = "";
      let sessionRes: Record<string, unknown> = {};

      if (req.conversationId) {
        // Prefer `session/resume` for Antigravity (resumes without replaying past notifications),
        // falling back to `session/load`.
        const resumeMethods =
          spec.id === "antigravity" ? ["session/resume", "session/load"] : ["session/load"];
        for (const method of resumeMethods) {
          try {
            sessionRes = await conn.request(
              method,
              { sessionId: req.conversationId, cwd, mcpServers: [] },
              10_000,
            );
            sessionId =
              typeof sessionRes.sessionId === "string" ? sessionRes.sessionId : req.conversationId;
            if (sessionId) break;
          } catch {
            if (!conn.isAlive()) break;
            // Try next method or fall through to `session/new`.
          }
        }
      }

      if (!sessionId) {
        sessionRes = await conn.request("session/new", { cwd, mcpServers: [] }, 12_000);
        sessionId = typeof sessionRes.sessionId === "string" ? sessionRes.sessionId : "";
        if (!sessionId) {
          throw new Error(`ACP agent ${spec.name} did not return a sessionId`);
        }
      }

      const extracted = extractAcpModelsFromSessionResult(sessionRes, spec.id);

      // Put the agent in allow-all / auto execution mode when supported.
      if (spec.preferredMode && extracted.configOptionIds.includes("mode")) {
        try {
          await conn.request(
            "session/set_config_option",
            { sessionId, configId: "mode", value: spec.preferredMode },
            5000,
          );
        } catch {
          // Non-fatal if agent rejects mode change.
        }
      }

      const warm: WarmThreadSession = {
        agentId: spec.id,
        cwd,
        conn,
        sessionId,
        configOptionIds: extracted.configOptionIds,
        currentModel: extracted.rawCurrentModel,
        preferredDefaultModel: extracted.defaultModel,
        currentEffort: null,
      };
      this.threadSessions.set(req.threadId, warm);
      return { session: warm, reused: false };
    } catch (err) {
      conn.dispose();
      this.evictSessionIfMatches(req.threadId, conn);
      throw err;
    }
  }

  private async configureSessionForTurn(
    session: WarmThreadSession,
    req: AgyTurnRequest,
  ): Promise<void> {
    // Apply model choice if specified (defaulting Antigravity to Neon Medium and OpenCode to a healthy model).
    const desiredModel =
      req.model && req.model.trim().length > 0
        ? req.model.trim()
        : session.preferredDefaultModel;

    if (
      desiredModel &&
      session.configOptionIds.includes("model") &&
      desiredModel !== session.currentModel
    ) {
      try {
        await session.conn.request(
          "session/set_config_option",
          { sessionId: session.sessionId, configId: "model", value: desiredModel },
          8000,
        );
        session.currentModel = desiredModel;
      } catch (err) {
        if (!session.conn.isAlive()) throw err;
        // Keep session default if model switch is unsupported.
      }
    }

    const effortConfigId = session.configOptionIds.includes("thought_level")
      ? "thought_level"
      : session.configOptionIds.includes("reasoning_effort")
        ? "reasoning_effort"
        : null;
    if (req.effort && effortConfigId && req.effort !== session.currentEffort) {
      const effortValue =
        effortConfigId === "reasoning_effort" && req.effort === "none" ? "off" : req.effort;
      try {
        await session.conn.request(
          "session/set_config_option",
          { sessionId: session.sessionId, configId: effortConfigId, value: effortValue },
          5000,
        );
        session.currentEffort = req.effort;
      } catch (err) {
        if (!session.conn.isAlive()) throw err;
        // Ignore unsupported effort value.
      }
    }
  }

  startTurn(
    req: AgyTurnRequest,
    onEvent: (event: AgyStreamEvent) => void,
  ): { readonly ok: boolean; readonly error?: string } {
    const agentId = req.agentId || "antigravity";
    const spec = this.specs.find((s) => s.id === agentId);
    if (!spec) {
      return { ok: false, error: `Unknown ACP agent: ${agentId}` };
    }
    const binaryPath = this.resolveBin(spec);
    if (!binaryPath) {
      return { ok: false, error: `${spec.name} (${spec.command}) is not installed` };
    }
    const prompt = req.prompt.trim();
    if (!prompt) {
      return { ok: false, error: "Prompt cannot be empty" };
    }
    const cwd = req.cwd && fs.existsSync(req.cwd) ? req.cwd : this.resolveDefaultCwd();

    void (async () => {
      const startedMs = Date.now();
      let runEntry: ActiveRunEntry | null = null;
      let activeSession: WarmThreadSession | null = null;
      try {
        let ensured = await this.ensureSession(req, spec, binaryPath, cwd);
        activeSession = ensured.session;
        runEntry = { session: activeSession, cancelled: false };
        this.activeRuns.set(req.runId, runEntry);

        try {
          await this.configureSessionForTurn(activeSession, req);
        } catch (err) {
          // If a reused warm session died right before the turn started, respawn once cleanly.
          if (ensured.reused && !activeSession.conn.isAlive() && !runEntry.cancelled) {
            activeSession.conn.dispose();
            this.evictSessionIfMatches(req.threadId, activeSession.conn);
            ensured = await this.ensureSession(req, spec, binaryPath, cwd);
            activeSession = ensured.session;
            runEntry.session = activeSession;
            await this.configureSessionForTurn(activeSession, req);
          } else {
            throw err;
          }
        }

        const session = activeSession;

        onEvent({
          type: "init",
          runId: req.runId,
          threadId: req.threadId,
          conversationId: session.sessionId,
          cwd,
          permissionMode: "always-proceed",
        });

        let fullText = "";
        const updateStepsCallIds = new Set<string>();
        const updateFocusCallIds = new Set<string>();

        session.conn.setServerRequestHandler((rpcId, method, params, respond) => {
          if (
            method === "elicitation/create" ||
            method === "session/request_elicitation" ||
            method === "ask_question"
          ) {
            const requestId = `q-${req.runId}-${String(rpcId)}`;
            const parsed = parseAcpElicitationRequest(params, {
              requestId,
              runId: req.runId,
              threadId: req.threadId,
            });
            if (!parsed) {
              respond({ action: "decline" });
              return true;
            }
            this.pendingQuestions.set(requestId, {
              runId: req.runId,
              threadId: req.threadId,
              conn: session.conn,
              question: parsed,
              onEvent,
              respond,
            });
            // Don't time out the turn while waiting on human input.
            session.conn.pauseActivityTimeouts();
            onEvent({
              type: "question",
              runId: req.runId,
              threadId: req.threadId,
              question: parsed,
            });
            return true;
          }
          return false;
        });

        session.conn.setNotificationHandler((method, params) => {
          if (method !== "session/update") return;
          const update = (params.update ?? {}) as Record<string, unknown>;
          const kind = typeof update.sessionUpdate === "string" ? update.sessionUpdate : "";

          if (kind === "plan") {
            const steps = extractAcpPlanSteps(update.entries ?? update.steps);
            if (steps) {
              onEvent({
                type: "plan",
                runId: req.runId,
                threadId: req.threadId,
                steps,
              });
            }
            return;
          }

          if (kind === "agent_message_chunk") {
            const content = update.content as Record<string, unknown> | undefined;
            if (content?.type === "text" && typeof content.text === "string" && content.text) {
              fullText += content.text;
              onEvent({
                type: "delta",
                runId: req.runId,
                threadId: req.threadId,
                text: content.text,
              });
            }
            return;
          }

          if (kind === "agent_thought_chunk") {
            const content = update.content as Record<string, unknown> | undefined;
            const thoughtText =
              content?.type === "text" && typeof content.text === "string" ? content.text : "";
            if (thoughtText) {
              onEvent({
                type: "thought",
                runId: req.runId,
                threadId: req.threadId,
                text: thoughtText,
              });
            }
            onEvent({
              type: "activity",
              runId: req.runId,
              threadId: req.threadId,
              stepType: "thinking",
              state: "ACTIVE",
              label: "Thinking…",
            });
            return;
          }

          if (kind === "session_info_update") {
            if (typeof update.title === "string" && update.title.trim()) {
              onEvent({
                type: "title",
                runId: req.runId,
                threadId: req.threadId,
                title: update.title.trim(),
              });
            }
            return;
          }

          if (kind === "tool_call" || kind === "tool_call_update") {
            const toolCallId = typeof update.toolCallId === "string" ? update.toolCallId : "";
            const isChildCall = toolCallId
              ? isAntigravityChildToolCall(toolCallId, session.sessionId)
              : false;
            const rawInput = (update.rawInput ?? update.args) as Record<string, unknown> | undefined;
            const statusStr = typeof update.status === "string" ? update.status.toLowerCase() : "";
            const isTerminal =
              statusStr === "completed" || statusStr === "failed" || statusStr === "cancelled";

            // Antigravity emits its todo checklist only via `update_steps` tool calls, never ACP `plan`.
            if (
              !isChildCall &&
              (isAntigravityInternalTool(update, "update_steps") ||
                (toolCallId && updateStepsCallIds.has(toolCallId)))
            ) {
              if (toolCallId) {
                if (isTerminal) updateStepsCallIds.delete(toolCallId);
                else updateStepsCallIds.add(toolCallId);
              }
              const steps = extractAcpPlanSteps(rawInput?.steps);
              if (steps) {
                onEvent({
                  type: "plan",
                  runId: req.runId,
                  threadId: req.threadId,
                  steps,
                });
              }
              return;
            }

            // Antigravity emits live progress status lines via `update_focus` tool calls.
            if (
              !isChildCall &&
              (isAntigravityInternalTool(update, "update_focus") ||
                (toolCallId && updateFocusCallIds.has(toolCallId)))
            ) {
              if (toolCallId) {
                if (isTerminal) updateFocusCallIds.delete(toolCallId);
                else updateFocusCallIds.add(toolCallId);
              }
              const focus = extractAntigravityFocus(rawInput);
              if (focus) {
                onEvent({
                  type: "activity",
                  runId: req.runId,
                  threadId: req.threadId,
                  stepType: "focus",
                  state: "ACTIVE",
                  label: focus,
                });
              }
              return;
            }

            const toolCall = extractAcpToolCall(update, cwd);
            if (toolCall) {
              onEvent({
                type: "tool_call",
                runId: req.runId,
                threadId: req.threadId,
                toolCall,
              });
              onEvent({
                type: "activity",
                runId: req.runId,
                threadId: req.threadId,
                stepType: kind,
                state: toolCall.status,
                label: `Running ${toolCall.title}…`,
              });
            }
          }
        });

        const promptBlocks = buildAcpPromptBlocks(prompt, req.attachments);
        // No default wall-clock or idle kill switch on `session/prompt` (`null` by default)
        // so multi-hour scheduled Autopilot loops and quiet subagents never falsely time out.
        // Callers/tests may still pass an explicit `promptIdleTimeoutMs` with `resetOnActivity`.
        let promptRes: Record<string, unknown>;
        try {
          promptRes = await session.conn.request(
            "session/prompt",
            {
              sessionId: session.sessionId,
              prompt: promptBlocks,
            },
            {
              timeoutMs: this.promptIdleTimeoutMs,
              resetOnActivity: true,
            },
          );
        } catch (err) {
          if (err instanceof AcpRpcError && err.code === "TIMEOUT") {
            session.conn.notify("session/cancel", { sessionId: session.sessionId });
            session.conn.dispose();
            this.evictSessionIfMatches(req.threadId, session.conn);
          }
          throw err;
        }

        this.resetCrashHistory(spec.id);
        const durationSeconds = (Date.now() - startedMs) / 1000;
        onEvent({
          type: "result",
          runId: req.runId,
          threadId: req.threadId,
          conversationId: session.sessionId,
          status: typeof promptRes.stopReason === "string" ? promptRes.stopReason : "end_turn",
          response: fullText,
          durationSeconds,
        });
        onEvent({
          type: "done",
          runId: req.runId,
          threadId: req.threadId,
          exitCode: 0,
          cancelled: runEntry.cancelled,
        });
      } catch (err) {
        if (!runEntry?.cancelled) {
          onEvent({
            type: "error",
            runId: req.runId,
            threadId: req.threadId,
            message: err instanceof Error ? err.message : "ACP turn failed",
          });
        }
        onEvent({
          type: "done",
          runId: req.runId,
          threadId: req.threadId,
          exitCode: runEntry?.cancelled ? 0 : 1,
          cancelled: runEntry?.cancelled ?? false,
        });
      } finally {
        if (runEntry?.cancelTimer) {
          clearTimeout(runEntry.cancelTimer);
          runEntry.cancelTimer = undefined;
        }
        if (activeSession) {
          activeSession.conn.setNotificationHandler(null);
          activeSession.conn.setServerRequestHandler(null);
          activeSession.conn.resumeActivityTimeouts();
        }
        this.clearPendingQuestionsForRun(req.runId);
        this.activeRuns.delete(req.runId);
      }
    })();

    return { ok: true };
  }

  respondToQuestion(answer: AgyQuestionAnswer): { readonly ok: boolean; readonly error?: string } {
    const entry = this.pendingQuestions.get(answer.requestId);
    if (!entry) {
      return { ok: false, error: "Question request expired or already answered" };
    }
    this.pendingQuestions.delete(answer.requestId);

    if (answer.cancelled) {
      entry.respond({ action: "decline" });
    } else {
      const content: Record<string, unknown> = {};
      for (const q of entry.question.questions) {
        const chosen = answer.answers[q.id] ?? [];
        const other = answer.otherText?.[q.id]?.trim();
        if (q.multiSelect) {
          content[q.id] = chosen;
        } else if (chosen.length > 0) {
          content[q.id] = chosen[0];
        } else if (other && q.options.length === 0) {
          content[q.id] = other;
        }
        if (other && q.options.length > 0) {
          content[`${q.id}_other`] = other;
        }
      }
      entry.respond({ action: "accept", content });
    }

    if (!this.hasPendingQuestionsForRun(entry.runId)) {
      entry.conn.resumeActivityTimeouts();
    }

    entry.onEvent({
      type: "question_resolved",
      runId: entry.runId,
      threadId: entry.threadId,
      requestId: answer.requestId,
    });
    return { ok: true };
  }

  cancelTurn(runId: string): boolean {
    const entry = this.activeRuns.get(runId);
    if (!entry) return false;
    entry.cancelled = true;
    try {
      entry.session.conn.notify("session/cancel", {
        sessionId: entry.session.sessionId,
      });
    } catch {
      // Ignore notify errors.
    }
    if (this.cancelGraceMs > 0 && !entry.cancelTimer) {
      entry.cancelTimer = setTimeout(() => {
        entry.cancelTimer = undefined;
        if (this.activeRuns.get(runId) === entry) {
          entry.session.conn.dispose();
        }
      }, this.cancelGraceMs);
      entry.cancelTimer.unref?.();
    }
    return true;
  }

  disposeAll(): void {
    for (const entry of this.activeRuns.values()) {
      if (entry.cancelTimer) {
        clearTimeout(entry.cancelTimer);
        entry.cancelTimer = undefined;
      }
    }
    for (const session of this.threadSessions.values()) {
      session.conn.dispose();
    }
    this.threadSessions.clear();
    this.activeRuns.clear();
    this.pendingQuestions.clear();
  }
}
