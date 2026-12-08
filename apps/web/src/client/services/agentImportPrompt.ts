import type { ConversationAccess } from "@openagentsinc/shared/conversation-access.ts"

export const buildAgentPastePrompt = (opts: {
  readonly origin: string
  readonly teamId: string | null
  readonly teamName: string | null
  readonly access: ConversationAccess
  readonly topic: string
}): string => {
  const cleanOrigin = opts.origin.replace(/\/+$/, "")
  const topicClause =
    opts.topic.trim().length > 0
      ? `related to "${opts.topic.trim()}"`
      : "grouped by major initiative or system"
  const targetDesc = opts.teamId
    ? `team "${opts.teamName ?? opts.teamId}" (team_id: "${opts.teamId}", default_access: "${opts.access}")`
    : `my personal OpenAgents workspace (default_access: "private")`
  const visibilityExplain =
    opts.access === "private"
      ? "visible only to me and my OpenAgents agent inside the team"
      : opts.access === "people"
        ? "shared only with selected teammates"
        : "shared with the team and team agents"

  return [
    `Read ${cleanOrigin}/import.md and authenticate with OpenAgents using browser-approved device auth (POST ${cleanOrigin}/api/auth/device/start) for ${targetDesc}.`,
    `Show me the ${cleanOrigin}/activate?code=... link so I can approve in my browser, then poll until authorized.`,
    `Next, scan my local coding transcripts (Claude Code ~/.claude/projects, Codex ~/.codex/sessions, Cursor, or OpenCode) and pick a concise set of relevant sessions ${topicClause}.`,
    `Run a dry-run preview first, confirm the candidate list with me, then batch-import the approved chats encrypted to OpenAgents with access="${opts.access}" (${visibilityExplain}, redact=true) and offer to synthesize a shared Team Doc or Project tasks from them.`
  ].join("\n\n")
}
