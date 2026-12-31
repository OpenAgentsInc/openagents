import { formatShortCwd } from "./shared.ts";

export type NewChatRunMode = "local" | "cloud";

export const DEFAULT_LOCAL_CHAT_MODEL = "psionic/zeratul";

export function repoLabelFromUrl(url: string | null | undefined): string | null {
  if (!url) return null;
  const cleaned = url
    .trim()
    .replace(/^https?:\/\//i, "")
    .replace(/\.git$/i, "")
    .replace(/\/+$/, "");
  return cleaned || null;
}

export function resolveInitialNewChatMode(input: {
  readonly initialMode?: NewChatRunMode;
  readonly hasHost: boolean;
  readonly hasCloudToken: boolean;
}): NewChatRunMode {
  if (input.initialMode) return input.initialMode;
  if (!input.hasHost && input.hasCloudToken) return "cloud";
  return "local";
}

export function resolveActiveCwd(
  defaultCwd: string | undefined,
  sessions: readonly { readonly cwd?: string | null }[],
): string {
  if (defaultCwd) return defaultCwd;
  const recentWithCwd = sessions.find((s) => s.cwd && s.cwd.trim().length > 0);
  return recentWithCwd?.cwd ?? "";
}

export function resolveEffectiveLocalModel(
  availableModels: readonly string[] | undefined,
  defaultModel: string | undefined,
): string {
  const models = availableModels ?? [];
  if (models.length === 0) return defaultModel || DEFAULT_LOCAL_CHAT_MODEL;
  if (defaultModel && models.includes(defaultModel)) return defaultModel;
  return models[0] ?? DEFAULT_LOCAL_CHAT_MODEL;
}

export function resolveNewChatExecutionStrategy(
  strategy: string | undefined,
): "zeratul-crafted" | "kv-append" {
  return strategy === "zeratul-crafted" ? "zeratul-crafted" : "kv-append";
}

export function resolveNewChatWorkspaceSubtitle(input: {
  readonly mode: NewChatRunMode;
  readonly detectedRepoUrl: string | null;
  readonly activeCwd: string;
  readonly hostName?: string | null;
}): string {
  if (input.mode === "cloud") {
    return repoLabelFromUrl(input.detectedRepoUrl) ?? "Sandbox";
  }
  if (input.activeCwd) {
    return formatShortCwd(input.activeCwd);
  }
  return input.hostName ?? "Local computer";
}

export function resolveNewChatCanvasTitle(mode: NewChatRunMode, submitting: boolean): string {
  if (submitting) {
    return mode === "cloud" ? "Starting sandbox…" : "Starting chat…";
  }
  return mode === "cloud" ? "New Cloud Chat" : "New Local Chat";
}

export function resolveNewChatComposerPlaceholder(mode: NewChatRunMode): string {
  return mode === "cloud" ? "Message cloud agent…" : "Message…";
}

export function canSubmitNewChatDraft(draft: string, submitting: boolean): boolean {
  return draft.trim().length > 0 && !submitting;
}

export function isUnauthorizedCloudError(err: unknown): boolean {
  const message = err instanceof Error ? err.message : "";
  return /401|unauthorized/i.test(message);
}
