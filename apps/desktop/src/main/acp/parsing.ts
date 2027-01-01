import fs from "node:fs";
import path from "node:path";
import { isAntigravityAgentId } from "@openagentsinc/shared/agyModels";
import type {
  AgyModelInfo,
  AgyPlanStep,
  AgyPlanStepStatus,
  AgyPromptAttachment,
  AgyQuestionItem,
  AgyQuestionRequest,
  AgyStreamEvent,
  AgyToolCallInfo,
  AgyToolCallKind,
  AgyToolCallStatus,
} from "@openagentsinc/app-contracts";

function isExcludedModel(id: string, label: string): boolean {
  const combined = `${id} ${label}`.toLowerCase();
  if (combined.includes("argon") || combined.includes("hydrogen")) return true;
  if (/\bgemini[-_\s]*[1-3](?:\.\d+)?\b/i.test(combined)) return true;
  if (id.toLowerCase() === "gemini-pro-orchestrator") return true;
  if (/\b(?:claude|gpt|glm|qwen|deepseek)[-_\s]*(?:v)?[1-3](?:\.\d+)?\b/i.test(combined)) {
    return true;
  }
  return false;
}

function normalizeToolKind(rawKind: unknown, name: string): AgyToolCallKind {
  const k = typeof rawKind === "string" ? rawKind.toLowerCase() : "";
  if (
    k === "read" ||
    k === "edit" ||
    k === "execute" ||
    k === "search" ||
    k === "fetch" ||
    k === "delete" ||
    k === "move"
  ) {
    return k;
  }
  const lower = name.toLowerCase();
  if (lower.includes("read") || lower.includes("view") || lower.includes("list_dir")) return "read";
  if (lower.includes("edit") || lower.includes("write") || lower.includes("replace")) return "edit";
  if (
    lower.includes("command") ||
    lower.includes("bash") ||
    lower.includes("exec") ||
    lower.includes("shell") ||
    lower.includes("terminal")
  ) {
    return "execute";
  }
  if (lower.includes("grep") || lower.includes("search") || lower.includes("find")) return "search";
  if (lower.includes("fetch") || lower.includes("web") || lower.includes("url") || lower.includes("browser")) {
    return "fetch";
  }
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

export function isAntigravityInternalTool(
  update: Record<string, unknown>,
  toolName: "update_steps" | "update_focus",
): boolean {
  const name = typeof update.name === "string" ? update.name.trim().toLowerCase() : "";
  const title = typeof update.title === "string" ? update.title.trim().toLowerCase() : "";
  return name === toolName || title === `run ${toolName}` || title === toolName;
}

/**
 * Parses an ACP `elicitation/create` or `ask_question` JSON Schema request into
 * clean UI `AgyQuestionItem[]` cards while preserving readable `title` labels and
 * wire `const` values.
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
  if (
    s === "pending" ||
    s === "in_progress" ||
    s === "completed" ||
    s === "failed" ||
    s === "cancelled"
  ) {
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

const URL_SCHEME_RE = /^[a-z][a-z0-9+.-]*:\/\//i;
const WINDOWS_ABS_RE = /^[a-z]:\//i;
const RELATIVE_WORKTREE_PREFIX_RE =
  /^(?:(?:\.git|\.coder)\/)?\.?worktrees\/[^/]+\/(.+)$/;
const OPENAGENTS_REPO_WORKTREE_RE =
  /\/\.openagents\/worktrees\/[^/]+\/[^/]+\/(.+)$/;
const OPENAGENTS_PSIONIC_WORKTREE_RE =
  /\/\.openagents\/psionic-code\/worktrees\/[^/]+\/(.+)$/;
const ABSOLUTE_WORKTREE_RE =
  /\/(?:(?:\.git|\.coder)\/)?\.?worktrees\/[^/]+\/(.+)$/;

function stripRelativeWorktreePrefix(relPath: string): string {
  const match = RELATIVE_WORKTREE_PREFIX_RE.exec(relPath);
  return match?.[1] ? match[1] : relPath;
}

function findEnclosingGitRoot(absPath: string): string | null {
  try {
    let dir = path.dirname(absPath);
    for (let depth = 0; depth < 16; depth += 1) {
      if (fs.existsSync(path.join(dir, ".git"))) {
        return dir;
      }
      const parent = path.dirname(dir);
      if (parent === dir) break;
      dir = parent;
    }
  } catch {
    // Ignore permission or invalid path errors.
  }
  return null;
}

/**
 * Normalizes a tool target path to a relative path within the workspace or enclosing
 * git worktree/branch checkout (e.g. stripping `/Users/dev/work/oa-<branch>/`).
 */
export function resolveRelativeToolTarget(rawTarget: string, cwd: string): string {
  const trimmed = rawTarget.trim();
  if (!trimmed) return trimmed;
  if (URL_SCHEME_RE.test(trimmed) && !/^file:\/\/\//i.test(trimmed)) {
    return trimmed;
  }

  const withoutScheme = /^file:\/\/\//i.test(trimmed)
    ? trimmed.replace(/^file:\/\//i, "")
    : trimmed;
  const normalized = withoutScheme.replace(/\\/g, "/");
  const isAbs = normalized.startsWith("/") || WINDOWS_ABS_RE.test(normalized);

  if (!isAbs) {
    return stripRelativeWorktreePrefix(normalized);
  }

  const oaRepoWt = OPENAGENTS_REPO_WORKTREE_RE.exec(normalized);
  if (oaRepoWt?.[1]) return oaRepoWt[1];

  const oaPsionicWt = OPENAGENTS_PSIONIC_WORKTREE_RE.exec(normalized);
  if (oaPsionicWt?.[1]) return oaPsionicWt[1];

  const absWt = ABSOLUTE_WORKTREE_RE.exec(normalized);
  if (absWt?.[1]) return absWt[1];

  const cleanCwd = cwd ? cwd.trim().replace(/\\/g, "/").replace(/\/+$/, "") : "";
  if (cleanCwd) {
    if (normalized === cleanCwd) return ".";
    if (normalized.startsWith(`${cleanCwd}/`)) {
      return stripRelativeWorktreePrefix(normalized.slice(cleanCwd.length + 1));
    }

    const lastSlash = cleanCwd.lastIndexOf("/");
    if (lastSlash > 0) {
      const parent = cleanCwd.slice(0, lastSlash);
      const parentSegments = parent.split("/").filter(Boolean);
      if (parentSegments.length >= 2 && normalized.startsWith(`${parent}/`)) {
        const afterParent = normalized.slice(parent.length + 1);
        const branchSlash = afterParent.indexOf("/");
        if (branchSlash > 0 && branchSlash < afterParent.length - 1) {
          return stripRelativeWorktreePrefix(afterParent.slice(branchSlash + 1));
        }
      }
    }
  }

  const gitRoot = findEnclosingGitRoot(withoutScheme);
  if (gitRoot) {
    const normalizedGitRoot = gitRoot.replace(/\\/g, "/").replace(/\/+$/, "");
    const isAncestorOfCwd =
      Boolean(cleanCwd) &&
      (cleanCwd === normalizedGitRoot || cleanCwd.startsWith(`${normalizedGitRoot}/`));
    if (!isAncestorOfCwd) {
      const rel = path.relative(gitRoot, withoutScheme).replace(/\\/g, "/");
      if (rel && !rel.startsWith("../") && rel !== "..") {
        return stripRelativeWorktreePrefix(rel);
      }
    }
  }

  return trimmed;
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
      args.Path ??
      args.path ??
      args.filePath ??
      args.file_path ??
      args.DirectoryPath ??
      args.Query ??
      args.query ??
      args.Url ??
      args.url;
    if (typeof candidate === "string" && candidate.trim()) {
      rawTarget = candidate.trim();
    }
  }
  if (rawTarget) {
    rawTarget = resolveRelativeToolTarget(rawTarget, cwd);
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
      inputPreview = serialized.length <= 2000 ? serialized : `${serialized.slice(0, 2000)}\n…`;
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

const PSIONIC_FRIENDLY_MODEL_LABELS: Readonly<Record<string, string>> = {
  "psionic/zeratul": "Zeratul",
  "local/pq4a": "PQ4A 1217 (Local)",
  "local/muse-glimmer-1.5": "Muse Glimmer 1.5 (Local)",
  "local/mistral-5-nano": "Mistral 5 Nano (Local)",
  "openagents/pq4a": "PQ4A (Cloud)",
  "openagents/pq4a-confidential": "PQ4A Confidential (Cloud)",
};

function formatAcpModelLabel(agentId: string, id: string, rawLabel: string): string {
  const trimmed = rawLabel.trim();
  if (agentId === "psionic") {
    const friendly = PSIONIC_FRIENDLY_MODEL_LABELS[id.toLowerCase()];
    if (friendly && (!trimmed || trimmed === id)) {
      return friendly;
    }
  }
  return trimmed || id;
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
        const rawLabel = typeof m.name === "string" && m.name.trim() ? m.name.trim() : id;
        const label = formatAcpModelLabel(agentId, id, rawLabel);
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
          if (agentId === "opencode" && id.startsWith("cursor/")) continue;
          const rawLabel = typeof opt.name === "string" && opt.name.trim() ? opt.name.trim() : id;
          const label = formatAcpModelLabel(agentId, id, rawLabel);
          if (isExcludedModel(id, label)) continue;
          seen.add(id);
          models.push({ id, label });
        }
      }
    }
  }

  if (isAntigravityAgentId(agentId)) {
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

export interface SessionUpdateDispatchContext {
  readonly runId: string;
  readonly threadId: string;
  readonly sessionId: string;
  readonly cwd: string;
  readonly updateStepsCallIds: Set<string>;
  readonly updateFocusCallIds: Set<string>;
  readonly onDeltaText: (chunk: string) => void;
  readonly onEvent: (event: AgyStreamEvent) => void;
}

/**
 * Translates an incoming ACP `session/update` notification into chronological `AgyStreamEvent`s.
 */
export function dispatchAcpSessionUpdate(
  params: Record<string, unknown>,
  ctx: SessionUpdateDispatchContext,
): void {
  const update = (params.update ?? {}) as Record<string, unknown>;
  const kind = typeof update.sessionUpdate === "string" ? update.sessionUpdate : "";

  if (kind === "plan") {
    const steps = extractAcpPlanSteps(update.entries ?? update.steps);
    if (steps) {
      ctx.onEvent({ type: "plan", runId: ctx.runId, threadId: ctx.threadId, steps });
    }
    return;
  }

  if (kind === "agent_message_chunk") {
    const content = update.content as Record<string, unknown> | undefined;
    if (content?.type === "text" && typeof content.text === "string" && content.text) {
      ctx.onDeltaText(content.text);
      ctx.onEvent({
        type: "delta",
        runId: ctx.runId,
        threadId: ctx.threadId,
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
      ctx.onEvent({
        type: "thought",
        runId: ctx.runId,
        threadId: ctx.threadId,
        text: thoughtText,
      });
    }
    ctx.onEvent({
      type: "activity",
      runId: ctx.runId,
      threadId: ctx.threadId,
      stepType: "thinking",
      state: "ACTIVE",
      label: "Thinking…",
    });
    return;
  }

  if (kind === "session_info_update") {
    if (typeof update.title === "string" && update.title.trim()) {
      ctx.onEvent({
        type: "title",
        runId: ctx.runId,
        threadId: ctx.threadId,
        title: update.title.trim(),
      });
    }
    return;
  }

  if (kind === "tool_call" || kind === "tool_call_update") {
    const toolCallId = typeof update.toolCallId === "string" ? update.toolCallId : "";
    const isChildCall = toolCallId
      ? isAntigravityChildToolCall(toolCallId, ctx.sessionId)
      : false;
    const rawInput = (update.rawInput ?? update.args) as Record<string, unknown> | undefined;
    const statusStr = typeof update.status === "string" ? update.status.toLowerCase() : "";
    const isTerminal =
      statusStr === "completed" || statusStr === "failed" || statusStr === "cancelled";

    if (
      !isChildCall &&
      (isAntigravityInternalTool(update, "update_steps") ||
        (toolCallId && ctx.updateStepsCallIds.has(toolCallId)))
    ) {
      if (toolCallId) {
        if (isTerminal) ctx.updateStepsCallIds.delete(toolCallId);
        else ctx.updateStepsCallIds.add(toolCallId);
      }
      const steps = extractAcpPlanSteps(rawInput?.steps);
      if (steps) {
        ctx.onEvent({ type: "plan", runId: ctx.runId, threadId: ctx.threadId, steps });
      }
      return;
    }

    if (
      !isChildCall &&
      (isAntigravityInternalTool(update, "update_focus") ||
        (toolCallId && ctx.updateFocusCallIds.has(toolCallId)))
    ) {
      if (toolCallId) {
        if (isTerminal) ctx.updateFocusCallIds.delete(toolCallId);
        else ctx.updateFocusCallIds.add(toolCallId);
      }
      const focus = extractAntigravityFocus(rawInput);
      if (focus) {
        ctx.onEvent({
          type: "activity",
          runId: ctx.runId,
          threadId: ctx.threadId,
          stepType: "focus",
          state: "ACTIVE",
          label: focus,
        });
      }
      return;
    }

    const toolCall = extractAcpToolCall(update, ctx.cwd);
    if (toolCall) {
      ctx.onEvent({
        type: "tool_call",
        runId: ctx.runId,
        threadId: ctx.threadId,
        toolCall,
      });
      ctx.onEvent({
        type: "activity",
        runId: ctx.runId,
        threadId: ctx.threadId,
        stepType: kind,
        state: toolCall.status,
        label: `Running ${toolCall.title}…`,
      });
    }
  }
}
