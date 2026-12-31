import type { CloudAgentDetail, CloudAgentDiffResponse } from "@openagentsinc/app-contracts";

export type CloudAgentMessage = CloudAgentDetail["messages"][number];
export type CloudAgentPlanStep = NonNullable<CloudAgentMessage["planSteps"]>[number];
export type CloudAgentToolCall = NonNullable<CloudAgentMessage["toolCalls"]>[number];
export type CloudAgentToolStatusTone = "accent" | "danger" | "ok";

export const CLOUD_AGENT_RUNNING_POLL_MS = 1500;
export const CLOUD_AGENT_IDLE_POLL_MS = 5000;
export const CLOUD_AGENT_TOOL_OUTPUT_MAX_CHARS = 1200;

export function isCloudAgentRunning(
  agent: Pick<CloudAgentDetail, "status"> | null | undefined,
): boolean {
  return agent?.status === "running" || agent?.status === "creating";
}

export function getCloudAgentPollIntervalMs(
  agent: Pick<CloudAgentDetail, "status"> | null | undefined,
): number {
  return isCloudAgentRunning(agent) ? CLOUD_AGENT_RUNNING_POLL_MS : CLOUD_AGENT_IDLE_POLL_MS;
}

export function resolveCloudAgentHeaderTitle(
  agent: Pick<CloudAgentDetail, "status" | "activeActivity" | "name"> | null | undefined,
  initialName?: string,
): string {
  return isCloudAgentRunning(agent)
    ? agent?.activeActivity || "Working…"
    : agent?.name || initialName || "Cloud Agent";
}

export function isCloudAgentUnauthorizedError(err: unknown): boolean {
  return /401|unauthorized/i.test(err instanceof Error ? err.message : "");
}

export function formatCloudAgentError(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

export function canSubmitCloudAgentDraft(draft: string, sending: boolean): boolean {
  return Boolean(draft.trim() && !sending);
}

export function buildOptimisticUserTurn(
  agent: CloudAgentDetail | null,
  prompt: string,
  interrupt: boolean,
  nowIso: string,
  optimisticId: string,
): CloudAgentDetail | null {
  if (!agent) return agent;
  return {
    ...agent,
    status: "running",
    activeActivity: interrupt ? "Interrupting and steering…" : "Thinking…",
    lastError: null,
    updatedAt: nowIso,
    messages: [
      ...agent.messages,
      { id: optimisticId, role: "user", content: prompt, createdAt: nowIso },
    ],
  };
}

export function rollbackOptimisticUserTurn(
  agent: CloudAgentDetail | null,
  optimisticId: string,
): CloudAgentDetail | null {
  if (!agent) return agent;
  return {
    ...agent,
    messages: agent.messages.filter((m) => m.id !== optimisticId),
  };
}

export function formatCloudAgentDiffPreview(diffData: CloudAgentDiffResponse | null): string {
  if (diffData?.gitSummary?.statusShort || diffData?.fullDiff) {
    return `${diffData?.gitSummary?.statusShort ?? ""}\n\n${diffData?.fullDiff ?? ""}`.trim();
  }
  return "No modified files yet.";
}

export function getPlanStepGlyph(status: CloudAgentPlanStep["status"]): "✓" | "●" | "○" {
  if (status === "completed") return "✓";
  if (status === "in_progress") return "●";
  return "○";
}

export function getToolCallStatusTone(
  status: CloudAgentToolCall["status"],
): CloudAgentToolStatusTone {
  if (status === "in_progress" || status === "pending") return "accent";
  if (status === "failed") return "danger";
  return "ok";
}

export function formatToolCallLabel(
  toolCall: Pick<CloudAgentToolCall, "command" | "title">,
): string {
  return toolCall.command ? `$ ${toolCall.command}` : toolCall.title;
}

export function formatToolCallOutputPreview(
  outputPreview: string,
  maxChars = CLOUD_AGENT_TOOL_OUTPUT_MAX_CHARS,
): string {
  return outputPreview.slice(0, maxChars);
}
