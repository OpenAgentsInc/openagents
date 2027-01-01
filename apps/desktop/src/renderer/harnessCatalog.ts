import type { AcpAgentDescriptor } from "@openagentsinc/app-contracts";
import { isAntigravityAgentId } from "@openagentsinc/shared/agyModels";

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
    summary: "Google Antigravity local coding agent.",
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
    summary: "Built-in OpenAgents local and hybrid coding engine with on-device Apple Metal models.",
    docsUrl: "https://openagents.com/docs",
    installCommand: "npm install -g psionic-code",
    authCommand: "psionic-code login",
    canInstallInApp: true,
    installDescription: "Installs the Psionic Code CLI into OpenAgents' managed folder.",
    recommendedEnvKeys: ["OPENAGENTS_API_KEY"],
    defaultCommand: "psionic-code acp",
  },
  opencode: {
    id: "opencode",
    summary: "OpenCode terminal coding agent.",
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
    summary: "Factory Droid local coding agent.",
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
    summary: "Local coding agent adapter for Claude Code.",
    docsUrl: "https://agentclientprotocol.com",
    installCommand: "npm install -g @agentclientprotocol/claude-agent-acp",
    authCommand: "claude",
    canInstallInApp: true,
    installDescription:
      "Installs the Claude Code adapter into ~/.openagents/bin (no sudo required).",
    recommendedEnvKeys: ["ANTHROPIC_API_KEY"],
    defaultCommand: "claude-agent-acp",
  },
  codex: {
    id: "codex",
    summary: "OpenAI Codex local coding agent.",
    docsUrl: "https://developers.openai.com/codex/cli",
    installCommand: "npm install -g @agentclientprotocol/codex-acp",
    authCommand: "codex login",
    canInstallInApp: true,
    installDescription:
      "Installs the Codex adapter into ~/.openagents/bin (no sudo required).",
    recommendedEnvKeys: ["OPENAI_API_KEY"],
    defaultCommand: "codex-acp",
  },
  maple: {
    id: "maple",
    summary: "Maple coding agent using your signed-in Maple subscription.",
    docsUrl: "https://maple.ai",
    authCommand: "maple-agent login",
    canInstallInApp: true,
    installDescription: "Downloads the official Maple Work app and links maple-agent.",
    recommendedEnvKeys: ["MAPLE_AGENT_BIN"],
    defaultCommand: "maple-agent acp",
  },
};

export function getHarnessCatalogEntry(agent: AcpAgentDescriptor): HarnessCatalogEntry {
  if (isAntigravityAgentId(agent.id)) {
    const base = HARNESS_CATALOG.antigravity!;
    const profile = agent.antigravityProfile;
    if (profile?.authMode === "adc") {
      const projectFlag = profile.gcpProject ? ` --project ${profile.gcpProject}` : "";
      return {
        ...base,
        id: agent.id,
        summary: `Google Antigravity account (${profile.label}) using Google Cloud Application Default Credentials.`,
        authCommand: `gcloud auth application-default login${projectFlag}`,
        recommendedEnvKeys: [
          "GOOGLE_CLOUD_QUOTA_PROJECT",
          "GOOGLE_CLOUD_LOCATION",
          "GOOGLE_APPLICATION_CREDENTIALS",
        ],
      };
    }
    if (profile?.authMode === "oauth") {
      return {
        ...base,
        id: agent.id,
        summary: `Google Antigravity account (${profile.label}) using Google sign-in.`,
        authCommand: "agy server stop && agy logout && agy login --no-browser",
      };
    }
    return { ...base, id: agent.id };
  }
  const known = HARNESS_CATALOG[agent.id];
  if (known) return known;
  const cmd = formatHarnessCommand(agent);
  return {
    id: agent.id,
    summary: `${agent.name} local coding agent.`,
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
