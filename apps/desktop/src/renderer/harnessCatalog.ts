import type { AcpAgentDescriptor } from "@openagentsinc/app-contracts";

export type HarnessStatusKind = "ready" | "needs_setup" | "not_installed";

export interface HarnessCatalogEntry {
  readonly id: string;
  readonly summary: string;
  readonly docsUrl?: string | undefined;
  readonly installCommand?: string | undefined;
  readonly authCommand?: string | undefined;
  readonly canInstallInApp?: boolean | undefined;
  readonly installDescription?: string | undefined;
  readonly recommendedEnvKeys: readonly string[];
  readonly defaultCommand: string;
}

const HARNESS_CATALOG: Readonly<Record<string, HarnessCatalogEntry>> = {
  antigravity: {
    id: "antigravity",
    summary: "Google Antigravity coding agent CLI connected over ACP stdio.",
    docsUrl: "https://openagents.com/docs",
    installCommand: "brew install antigravity",
    authCommand: "agy login",
    canInstallInApp: true,
    installDescription: "Installs the Google Antigravity CLI via Homebrew.",
    recommendedEnvKeys: ["AGY_BIN"],
    defaultCommand: "agy acp",
  },
  psionic: {
    id: "psionic",
    summary: "Built-in OpenAgents local & hybrid coding engine with on-device Apple Metal models.",
    docsUrl: "https://openagents.com/docs",
    installCommand: "npm install -g psionic-code",
    authCommand: "psionic-code login",
    canInstallInApp: true,
    installDescription: "Installs the Psionic Code CLI into OpenAgents' managed harness bin.",
    recommendedEnvKeys: ["OPENAGENTS_API_KEY"],
    defaultCommand: "psionic-code acp",
  },
  opencode: {
    id: "opencode",
    summary: "OpenCode terminal coding agent connected via ACP stdio.",
    docsUrl: "https://opencode.ai/docs",
    installCommand: "curl -fsSL https://opencode.ai/install | bash",
    authCommand: "opencode auth login",
    canInstallInApp: true,
    installDescription: "Runs the official OpenCode installer into ~/.opencode/bin.",
    recommendedEnvKeys: ["OPENAI_API_KEY", "OPENROUTER_API_KEY"],
    defaultCommand: "opencode acp",
  },
  droid: {
    id: "droid",
    summary: "Factory Droid CLI running in ACP output mode (`droid exec --output-format acp`).",
    docsUrl: "https://docs.factory.ai/cli/getting-started/overview",
    installCommand: "curl -fsSL https://app.factory.ai/cli | sh",
    authCommand: "droid",
    canInstallInApp: true,
    installDescription: "Runs the official Factory Droid installer into ~/.local/bin.",
    recommendedEnvKeys: ["FACTORY_API_KEY"],
    defaultCommand: "droid exec --output-format acp",
  },
  claude: {
    id: "claude",
    summary: "External ACP bridge for Claude Code (`claude-agent-acp`).",
    docsUrl: "https://agentclientprotocol.com",
    installCommand: "npm install -g @agentclientprotocol/claude-agent-acp",
    authCommand: "claude",
    canInstallInApp: true,
    installDescription:
      "Installs @agentclientprotocol/claude-agent-acp into ~/.openagents/bin (no sudo required).",
    recommendedEnvKeys: ["ANTHROPIC_API_KEY"],
    defaultCommand: "claude-agent-acp",
  },
  codex: {
    id: "codex",
    summary: "OpenAI Codex ACP agent bridge (`codex-acp`).",
    docsUrl: "https://developers.openai.com/codex/cli",
    installCommand: "npm install -g @agentclientprotocol/codex-acp",
    authCommand: "codex login",
    canInstallInApp: true,
    installDescription:
      "Installs @agentclientprotocol/codex-acp into ~/.openagents/bin (no sudo required).",
    recommendedEnvKeys: ["OPENAI_API_KEY"],
    defaultCommand: "codex-acp",
  },
  maple: {
    id: "maple",
    summary:
      "Maple coding agent (`maple-agent acp`) using your signed-in Maple consumer subscription.",
    docsUrl: "https://maple.ai",
    authCommand: "maple-agent login",
    canInstallInApp: true,
    installDescription:
      "Downloads the official SHA-256-verified Maple Work package and links `maple-agent`.",
    recommendedEnvKeys: ["MAPLE_AGENT_BIN"],
    defaultCommand: "maple-agent acp",
  },
};

export function getHarnessCatalogEntry(agent: AcpAgentDescriptor): HarnessCatalogEntry {
  const known = HARNESS_CATALOG[agent.id];
  if (known) return known;
  const cmd = formatHarnessCommand(agent);
  return {
    id: agent.id,
    summary: `${agent.name} ACP coding harness.`,
    recommendedEnvKeys: [],
    defaultCommand: cmd || agent.id,
  };
}

export function getHarnessStatusKind(agent: AcpAgentDescriptor): HarnessStatusKind {
  if (agent.ready) return "ready";
  if (agent.installed) return "needs_setup";
  return "not_installed";
}

export function getHarnessStatusLabel(kind: HarnessStatusKind): string {
  switch (kind) {
    case "ready":
      return "Ready";
    case "needs_setup":
      return "Needs setup";
    case "not_installed":
      return "Not installed";
  }
}

export function formatHarnessCommand(agent: AcpAgentDescriptor): string {
  if (!agent.command) return "";
  const args = agent.args ?? [];
  return args.length > 0 ? `${agent.command} ${args.join(" ")}` : agent.command;
}

export function summarizeHarnesses(agents: readonly AcpAgentDescriptor[]): {
  readonly ready: number;
  readonly needsSetup: number;
  readonly notInstalled: number;
  readonly total: number;
} {
  let ready = 0;
  let needsSetup = 0;
  let notInstalled = 0;
  for (const agent of agents) {
    const kind = getHarnessStatusKind(agent);
    if (kind === "ready") ready += 1;
    else if (kind === "needs_setup") needsSetup += 1;
    else notInstalled += 1;
  }
  return { ready, needsSetup, notInstalled, total: agents.length };
}
