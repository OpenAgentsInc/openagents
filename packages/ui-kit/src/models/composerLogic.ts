import type { AgyModelFamily } from "@openagentsinc/shared/app";

export function shortenDisplayPath(fullPath: string): string {
  if (!fullPath) return "~";
  const match = fullPath.match(/^\/(?:Users|home)\/[^/]+(.*)$/);
  if (match) {
    return match[1] ? `~${match[1]}` : "~";
  }
  return fullPath;
}

export function filterModelFamilies(
  families: readonly AgyModelFamily[],
  query: string,
): readonly AgyModelFamily[] {
  const q = query.trim().toLowerCase();
  if (!q) return families;
  return families.filter(
    (f) => f.label.toLowerCase().includes(q) || f.familyId.toLowerCase().includes(q),
  );
}

export function filterBranchNames(
  branches: readonly string[],
  query: string,
): readonly string[] {
  const q = query.trim().toLowerCase();
  if (!q) return branches;
  return branches.filter((b) => b.toLowerCase().includes(q));
}

export function isValidBranchName(name: string): boolean {
  const trimmed = name.trim();
  if (
    !trimmed ||
    trimmed.startsWith("-") ||
    trimmed.startsWith("/") ||
    trimmed.endsWith("/") ||
    trimmed.endsWith(".") ||
    trimmed.endsWith(".lock") ||
    trimmed.includes("..") ||
    trimmed.includes("//") ||
    trimmed.includes("@{") ||
    trimmed.includes("\0")
  ) {
    return false;
  }
  return /^[a-zA-Z0-9._/@-]+$/.test(trimmed);
}

export function canCreateBranchCandidate(
  branches: readonly string[],
  query: string,
): string | null {
  const trimmed = query.trim();
  if (!isValidBranchName(trimmed)) return null;
  if (branches.some((b) => b === trimmed)) return null;
  return trimmed;
}

export function canSubmitComposer(
  value: string,
  attachmentCount: number,
  disabled = false,
): boolean {
  if (disabled) return false;
  return value.trim().length > 0 || attachmentCount > 0;
}

export type ComposerEnterAction = "submit" | "queue" | "steer-first-queued" | "none";

export function resolveComposerEnterAction(input: {
  readonly streaming: boolean;
  readonly value: string;
  readonly attachmentCount: number;
  readonly queuedCount: number;
  readonly canSteerQueued: boolean;
  readonly disabled?: boolean;
}): ComposerEnterAction {
  if (input.disabled) return "none";
  const hasDraft = input.value.trim().length > 0 || input.attachmentCount > 0;
  if (input.streaming) {
    if (hasDraft) return "queue";
    if (input.queuedCount > 0 && input.canSteerQueued) return "steer-first-queued";
    return "none";
  }
  if (hasDraft) return "submit";
  if (input.queuedCount > 0 && input.canSteerQueued) return "steer-first-queued";
  return "none";
}
