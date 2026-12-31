import type { AcpThread } from "@openagentsinc/client-runtime";

/**
 * Resolves the project directory for a new thread (`Cmd+N` / `+ New Conversation`):
 * - Uses an explicit `requestedCwd` when provided (e.g. clicking `+` on a specific project).
 * - Otherwise stays in the currently selected non-Autopilot thread's `projectCwd`.
 * - If currently viewing Autopilot (or no thread has a project), falls back to the first
 *   tracked project directory, then `defaultCwd`.
 */
export function resolveNewThreadProjectCwd(params: {
  readonly requestedCwd?: string | undefined;
  readonly activeThread?: Pick<AcpThread, "id" | "projectCwd"> | undefined;
  readonly autopilotThreadId: string;
  readonly fallbackProjectCwd?: string | undefined;
  readonly defaultCwd?: string | undefined;
}): string {
  const explicit = params.requestedCwd?.trim();
  if (explicit) return explicit;
  if (
    params.activeThread &&
    params.activeThread.id !== params.autopilotThreadId &&
    params.activeThread.projectCwd?.trim()
  ) {
    return params.activeThread.projectCwd.trim();
  }
  return params.fallbackProjectCwd?.trim() || params.defaultCwd?.trim() || "";
}

/**
 * Finds an existing blank draft thread in the target project to reuse instead of spawning
 * duplicate blank entries — explicitly excluding the reserved Autopilot thread.
 */
export function findReusableBlankThread(
  threads: readonly AcpThread[],
  projectCwd: string,
  autopilotThreadId: string,
): AcpThread | undefined {
  return threads.find(
    (t) =>
      t.id !== autopilotThreadId &&
      !t.archived &&
      t.messages.length === 0 &&
      !t.conversationId &&
      t.projectCwd === projectCwd,
  );
}
