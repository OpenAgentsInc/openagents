/**
 * Canonical agent-handoff prompt registry (`@openagentsinc/shared`, #14424).
 *
 * Replaces multi-paragraph human setup prose in Desktop, Web, and Mobile UI
 * panels with compact 1-click "Agent setup" prompts pointing external or local
 * coding agents at `https://openagents.com/AGENTS.md` and focused `/agents/*.md`
 * playbooks.
 */

export const CANONICAL_AGENTS_MD_ORIGIN = "https://openagents.com"

export type AgentSetupIntentId =
  | "bootstrap"
  | "local-q"
  | "tailscale-gpu"
  | "cloud-gpu"
  | "delegate-agy"
  | "delegate-claude"
  | "mcp-import"
  | "slack-agent"
  | "workspace-handoff"

export type AgentPlaybookPath =
  | "/AGENTS.md"
  | "/agents/local-q.md"
  | "/agents/gpu-tunnels.md"
  | "/agents/delegation.md"
  | "/agents/mcp-and-handoff.md"
  | "/agents/slack.md"
  | "/agents/cloud.md"

export interface AgentSetupPromptSpec {
  readonly id: AgentSetupIntentId
  /** Strictly <= 3 words for crisp icon-centric UI buttons/tooltips. */
  readonly shortLabel: string
  readonly playbookPath: AgentPlaybookPath
  readonly goal: string
}

export const AGENT_SETUP_PROMPTS: Readonly<Record<AgentSetupIntentId, AgentSetupPromptSpec>> = {
  bootstrap: {
    id: "bootstrap",
    shortLabel: "Agent setup",
    playbookPath: "/AGENTS.md",
    goal: "detect my OpenAgents Desktop setup via `oa-desktop doctor --json` and configure local Agent Q"
  },
  "local-q": {
    id: "local-q",
    shortLabel: "Setup Agent Q",
    playbookPath: "/agents/local-q.md",
    goal: "verify OpenAgents Desktop and run a local $0.00 Agent Q status check"
  },
  "tailscale-gpu": {
    id: "tailscale-gpu",
    shortLabel: "Setup GPU",
    playbookPath: "/agents/gpu-tunnels.md",
    goal: "discover and qualify my Tailscale GPU host and route Agent Q inference to it while keeping tools local"
  },
  "cloud-gpu": {
    id: "cloud-gpu",
    shortLabel: "Cloud GPU",
    playbookPath: "/agents/gpu-tunnels.md",
    goal: "connect OpenAgents Desktop to my zero-Tailscale E2EE Cloud GPU tunnel using --infer-invite-stdin without echoing secrets"
  },
  "delegate-agy": {
    id: "delegate-agy",
    shortLabel: "Setup Antigravity",
    playbookPath: "/agents/delegation.md",
    goal: "verify Google Antigravity delegation readiness (`oa-desktop agent-q delegates --json`) using safe SSH_CONNECTION=1 probes"
  },
  "delegate-claude": {
    id: "delegate-claude",
    shortLabel: "Setup Claude",
    playbookPath: "/agents/delegation.md",
    goal: "verify Claude Agent SDK delegation readiness (`oa-desktop agent-q delegates --json`) for isolated worktree patches"
  },
  "mcp-import": {
    id: "mcp-import",
    shortLabel: "Setup MCP",
    playbookPath: "/agents/mcp-and-handoff.md",
    goal: "inspect the local Desktop MCP control plane and zero-secret `/mcp/up/` gateway configuration"
  },
  "slack-agent": {
    id: "slack-agent",
    shortLabel: "Setup Slack",
    playbookPath: "/agents/slack.md",
    goal: "validate my Slack agent workspace (`pnpm --dir apps/web oa:slack check`) and generate a Slack App Manifest"
  },
  "workspace-handoff": {
    id: "workspace-handoff",
    shortLabel: "Setup Handoff",
    playbookPath: "/agents/mcp-and-handoff.md",
    goal: "set up an isolated thread worktree and verify cross-host workspace handoff readiness"
  }
}

const SECRET_LIKE_PATTERN = /\b(oat1_[A-Za-z0-9_-]+|Bearer\s+[A-Za-z0-9._-]{16,}|sk-[A-Za-z0-9_-]{16,})\b/i

const normalizeOrigin = (origin?: string | undefined): string => {
  const trimmed = (origin ?? "").trim().replace(/\/+$/, "")
  return trimmed.length > 0 ? trimmed : CANONICAL_AGENTS_MD_ORIGIN
}

export const buildAgentSetupUrl = (
  intentId: AgentSetupIntentId,
  origin?: string | undefined
): string => {
  const spec = AGENT_SETUP_PROMPTS[intentId]
  return `${normalizeOrigin(origin)}${spec.playbookPath}`
}

export const buildAgentSetupPrompt = (
  intentId: AgentSetupIntentId,
  options?: {
    readonly origin?: string | undefined
    readonly cwd?: string | undefined
  }
): string => {
  const spec = AGENT_SETUP_PROMPTS[intentId]
  const o = normalizeOrigin(options?.origin)
  const routerUrl = `${o}/AGENTS.md`
  const playbookUrl = `${o}${spec.playbookPath}`
  const safeCwd = (options?.cwd ?? "").trim()
  if (safeCwd.length > 0 && SECRET_LIKE_PATTERN.test(safeCwd)) {
    throw new Error("Refusing to embed secret-like material into an agent setup prompt.")
  }
  const cwdClause = safeCwd.length > 0 ? ` in repo \`${safeCwd}\`` : ""
  if (spec.playbookPath === "/AGENTS.md") {
    return `Read ${routerUrl} and ${spec.goal}${cwdClause}.`
  }
  return `Read ${routerUrl} and ${playbookUrl}, then ${spec.goal}${cwdClause}.`
}
