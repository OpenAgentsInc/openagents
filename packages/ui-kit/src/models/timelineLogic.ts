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
