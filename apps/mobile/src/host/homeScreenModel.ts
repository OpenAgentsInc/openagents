import type { CloudAgentSummary } from "@openagentsinc/app-contracts";
import type { RemoteSessionSummary } from "./hostClient.ts";
import { sortSessionsWithPins } from "./sessionTriage.ts";

export type CloudAgentStatusTone = "accent" | "danger" | "ok" | "muted";

export interface HomeEmptyStateCopy {
  readonly iconName: "cloud" | "laptopcomputer";
  readonly title: string;
  readonly body: string;
  readonly primaryLabel: string;
}

/**
 * Maps a Cloud Agent status to a semantic UI tone.
 */
export function getCloudAgentStatusTone(
  status: CloudAgentSummary["status"],
): CloudAgentStatusTone {
  if (status === "running" || status === "creating") return "accent";
  if (status === "error") return "danger";
  if (status === "ready") return "ok";
  return "muted";
}

const PLACEHOLDER_SESSION_TITLE_RE = /^(new session|new chat|untitled)$/i;

/**
 * Identifies empty 0-turn placeholder sessions (e.g. idle CLI/ACP probes titled "New session")
 * so they do not clutter the Mobile Home chat list.
 */
export function isBlankPlaceholderSession(
  session: Pick<RemoteSessionSummary, "title" | "turns" | "status">,
): boolean {
  if (session.status === "running") return false;
  const turns = typeof session.turns === "number" ? session.turns : 0;
  if (turns > 0) return false;
  const title = (session.title ?? "").trim();
  return title.length === 0 || PLACEHOLDER_SESSION_TITLE_RE.test(title);
}

/**
 * Filters hidden triage sessions and empty 0-turn placeholder sessions, sorts pinned
 * sessions first, and applies the search query.
 */
export function filterHomeSessions(
  sessions: ReadonlyArray<RemoteSessionSummary>,
  pinnedIds: ReadonlySet<string>,
  hiddenIds: ReadonlySet<string>,
  query: string,
): ReadonlyArray<RemoteSessionSummary> {
  const q = query.trim().toLowerCase();
  const visible = sessions.filter(
    (s) => !hiddenIds.has(s.id) && (pinnedIds.has(s.id) || !isBlankPlaceholderSession(s)),
  );
  const sorted = sortSessionsWithPins(visible, pinnedIds);
  if (!q) return sorted;
  return sorted.filter(
    (s) =>
      (s.title ?? "").toLowerCase().includes(q) ||
      (s.cwd ?? "").toLowerCase().includes(q) ||
      (s.model ?? "").toLowerCase().includes(q),
  );
}

/**
 * Filters synced Cloud Agents by name, last message preview, or active activity.
 */
export function filterHomeCloudAgents(
  agents: ReadonlyArray<CloudAgentSummary>,
  query: string,
): ReadonlyArray<CloudAgentSummary> {
  const q = query.trim().toLowerCase();
  if (!q) return agents;
  return agents.filter(
    (a) =>
      a.name.toLowerCase().includes(q) ||
      (a.lastMessagePreview ?? "").toLowerCase().includes(q) ||
      (a.activeActivity ?? "").toLowerCase().includes(q),
  );
}

/**
 * Selects the single-line subtitle for a Cloud Agent row.
 */
export function formatCloudAgentSubtitle(
  agent: Pick<CloudAgentSummary, "activeActivity" | "lastMessagePreview" | "model">,
): string {
  return agent.activeActivity || agent.lastMessagePreview || agent.model;
}

/**
 * Returns true when the Home search bar should be displayed.
 */
export function shouldShowHomeSearchBar(params: {
  readonly hasHost: boolean;
  readonly sessionCount: number;
  readonly cloudAgentCount: number;
}): boolean {
  return (params.hasHost && params.sessionCount > 0) || params.cloudAgentCount > 0;
}

/**
 * Returns true when the calm offline empty state should be shown.
 */
export function shouldShowHomeEmptyState(params: {
  readonly hasHost: boolean;
  readonly cloudAgentCount: number;
  readonly showManual: boolean;
}): boolean {
  return !params.hasHost && params.cloudAgentCount === 0 && !params.showManual;
}

/**
 * Resolves icon and copy for the Home empty state based on cloud auth and connection status.
 */
export function resolveHomeEmptyStateCopy(params: {
  readonly hasCloudToken: boolean;
  readonly connecting: boolean;
}): HomeEmptyStateCopy {
  return {
    iconName: params.hasCloudToken ? "cloud" : "laptopcomputer",
    title: params.connecting
      ? "Connecting…"
      : params.hasCloudToken
        ? "No chats yet"
        : "No computer connected",
    body: params.hasCloudToken
      ? "Launch a Cloud Agent synced to your account, or pair a local Mac."
      : "Start Psionic Code on your Mac, or pair with a URL or QR code.",
    primaryLabel: params.connecting
      ? "Connecting…"
      : params.hasCloudToken
        ? "Start a chat"
        : "Connect",
  };
}
