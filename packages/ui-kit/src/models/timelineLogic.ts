import type { AgyPlanStep, AgyToolCallInfo, AgyToolCallKind } from "@openagentsinc/app-contracts";
import type { TimelineMessage } from "../contracts/index.ts";

export function formatToolVerb(
  kind: AgyToolCallKind,
  status: AgyToolCallInfo["status"],
): string {
  const running = status === "pending" || status === "in_progress";
  const failed = status === "failed";
  if (failed) {
    if (kind === "execute") return "Command failed";
    if (kind === "read") return "Failed reading";
    if (kind === "edit") return "Failed editing";
    return "Failed";
  }
  if (kind === "execute") return running ? "Running" : "Ran";
  if (kind === "read") return running ? "Reading" : "Read";
  if (kind === "edit") return running ? "Editing" : "Edited";
  if (kind === "search") return running ? "Searching" : "Searched";
  if (kind === "fetch") return running ? "Fetching" : "Fetched";
  if (kind === "delete") return running ? "Deleting" : "Deleted";
  return running ? "Running" : "Used";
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

function normalizeSlashes(value: string): string {
  return value.replace(/\\/g, "/");
}

function stripTrailingSlashes(value: string): string {
  return value.replace(/\/+$/, "");
}

function stripRelativeWorktreePrefix(relPath: string): string {
  const match = RELATIVE_WORKTREE_PREFIX_RE.exec(relPath);
  return match?.[1] ? match[1] : relPath;
}

function isAbsoluteFilePath(normalizedPath: string): boolean {
  return normalizedPath.startsWith("/") || WINDOWS_ABS_RE.test(normalizedPath);
}

/**
 * Formats a tool target file path for compact display by stripping the workspace root,
 * sibling git worktree/branch directories (e.g. `../oa-<branch>/...`), and known
 * worktree roots (`~/.openagents/worktrees/<repo>/<id>/...`, `.worktrees/<branch>/...`).
 */
export function formatToolTargetPath(rawTarget: string, workspaceCwd?: string): string {
  const trimmed = rawTarget.trim();
  if (!trimmed) return "";

  if (URL_SCHEME_RE.test(trimmed) && !/^file:\/\/\//i.test(trimmed)) {
    return trimmed;
  }

  const withoutScheme = /^file:\/\/\//i.test(trimmed)
    ? trimmed.replace(/^file:\/\//i, "")
    : trimmed;
  const normalized = normalizeSlashes(withoutScheme);

  if (!isAbsoluteFilePath(normalized)) {
    return stripRelativeWorktreePrefix(normalized);
  }

  const oaRepoWt = OPENAGENTS_REPO_WORKTREE_RE.exec(normalized);
  if (oaRepoWt?.[1]) return oaRepoWt[1];

  const oaPsionicWt = OPENAGENTS_PSIONIC_WORKTREE_RE.exec(normalized);
  if (oaPsionicWt?.[1]) return oaPsionicWt[1];

  const absWt = ABSOLUTE_WORKTREE_RE.exec(normalized);
  if (absWt?.[1]) return absWt[1];

  const cwd = workspaceCwd ? stripTrailingSlashes(normalizeSlashes(workspaceCwd.trim())) : "";
  if (cwd) {
    if (normalized === cwd) return ".";
    if (normalized.startsWith(`${cwd}/`)) {
      return stripRelativeWorktreePrefix(normalized.slice(cwd.length + 1));
    }

    // Sibling worktree / branch checkout sharing the same parent directory as workspaceCwd
    // (e.g. cwd = /Users/dev/work/openagents, target = /Users/dev/work/oa-create-branch/packages/...).
    const lastSlash = cwd.lastIndexOf("/");
    if (lastSlash > 0) {
      const parent = cwd.slice(0, lastSlash);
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

  return trimmed;
}

export function formatToolSubject(
  tool: Pick<AgyToolCallInfo, "command" | "target" | "title">,
  workspaceCwd?: string,
): string {
  if (tool.command) return tool.command;
  if (tool.target) return formatToolTargetPath(tool.target, workspaceCwd);
  const title = tool.title ?? "";
  const normalizedTitle = normalizeSlashes(title.trim());
  if (isAbsoluteFilePath(normalizedTitle) || /^file:\/\/\//i.test(title.trim())) {
    return formatToolTargetPath(title, workspaceCwd);
  }
  return title;
}

export function formatElapsedSeconds(totalSeconds: number): string {
  const secs = Math.max(0, Math.floor(totalSeconds));
  if (secs < 60) return `${secs}s`;
  const mins = Math.floor(secs / 60);
  const rem = secs % 60;
  return `${mins}m ${rem}s`;
}

export interface AssistantErrorDisplay {
  readonly legacyBodyText: string;
  readonly errorBannerText?: string | undefined;
}

/**
 * Resolves mid-turn error text while preserving any previously rendered
 * interleaved parts or prose preceding a legacy `[error]` suffix.
 */
export function resolveAssistantErrorState(
  message: Pick<TimelineMessage, "text" | "parts" | "error" | "errorMessage">,
): AssistantErrorDisplay {
  const hasInterleavedParts = (message.parts?.length ?? 0) > 0;
  const legacyErrorMatch =
    message.error && !message.errorMessage
      ? /\n\n\[error\]\s*(.+)$/s.exec(message.text)
      : null;
  const legacyBodyText = legacyErrorMatch
    ? message.text.slice(0, legacyErrorMatch.index)
    : message.error && !message.errorMessage
      ? ""
      : message.text;
  const errorBannerText = message.error
    ? message.errorMessage ||
      legacyErrorMatch?.[1]?.trim() ||
      (!hasInterleavedParts ? message.text : "Turn failed")
    : undefined;

  return { legacyBodyText, errorBannerText };
}

export function formatTodoProgressSummary(steps: readonly AgyPlanStep[]): string {
  const completed = steps.filter((s) => s.status === "completed").length;
  return `${completed}/${steps.length} complete`;
}
