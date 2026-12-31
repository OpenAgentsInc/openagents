import { getPlatformBridge } from "@openagentsinc/app-contracts";

export const AGENT_PERSONAS_STORAGE_KEY = "openagents.agent_personas.v1";

export type AgentPersonaCategory =
  | "productivity"
  | "engineering"
  | "research"
  | "operations";

export interface AgentPersona {
  readonly id: string;
  readonly name: string;
  readonly role: string;
  readonly description: string;
  readonly instructions: string;
  readonly icon: string;
  readonly accentColor: string;
  readonly category: AgentPersonaCategory;
  readonly suggestedConnectors: ReadonlyArray<string>;
  readonly defaultCadence?: string;
  readonly builtIn?: boolean;
}

export const BUILTIN_AGENT_TEMPLATES: ReadonlyArray<AgentPersona> = [
  {
    id: "chief-of-staff",
    name: "Chief of Staff",
    role: "Daily Briefing & Priorities",
    description: "Triages your inbox, calendar, and blockers into a crisp 8:00 AM rundown.",
    instructions:
      "Act as a concise Chief of Staff. Prioritize high-leverage decisions, highlight waiting-on-you messages, surface schedule conflicts, and propose concrete next actions.",
    icon: "sparkles",
    accentColor: "#22D3EE",
    category: "productivity",
    suggestedConnectors: ["gmail", "google-calendar", "slack"],
    defaultCadence: "Every day · 8:00 AM",
    builtIn: true,
  },
  {
    id: "repo-watcher",
    name: "Repo Watcher",
    role: "PRs, Issues & CI Health",
    description: "Monitors open pull requests, failing CI runs, and NEEDS_OWNER items.",
    instructions:
      "Act as a sharp Engineering Repo Watcher. Summarize open PRs, review bottlenecks, failing builds, and urgent issues with exact file and PR citations.",
    icon: "sourcecontrol.github",
    accentColor: "#3B82F6",
    category: "engineering",
    suggestedConnectors: ["github", "linear", "slack"],
    defaultCadence: "Weekdays · 9:00 AM",
    builtIn: true,
  },
  {
    id: "code-reviewer",
    name: "Code Reviewer",
    role: "Diff Audit & Architecture",
    description: "Audits diffs for races, security regressions, dead code, and test gaps.",
    instructions:
      "Act as a principal staff engineer reviewing code. Flag correctness bugs, race conditions, security boundaries, and missing tests concisely with file:line citations.",
    icon: "chevron.left.forwardslash.chevron.right",
    accentColor: "#22C55E",
    category: "engineering",
    suggestedConnectors: ["github", "linear"],
    builtIn: true,
  },
  {
    id: "weekly-standup",
    name: "Weekly Standup",
    role: "Team Progress Digest",
    description: "Compiles shipped commits, closed issues, and upcoming milestones.",
    instructions:
      "Compile an executive-ready weekly standup: Shipped, In Progress, Blockers, and Next Week. Keep bullets punchy and metric-backed.",
    icon: "checklist",
    accentColor: "#A78BFA",
    category: "operations",
    suggestedConnectors: ["github", "linear", "notion", "slack"],
    defaultCadence: "Fridays · 4:00 PM",
    builtIn: true,
  },
  {
    id: "research-analyst",
    name: "Research Analyst",
    role: "Competitive & Deep Web Intel",
    description: "Synthesizes papers, competitor launches, and technical benchmarks.",
    instructions:
      "Act as a rigorous technical Research Analyst. Compare primary sources, call out exact numbers, verify claims, and highlight actionable gaps.",
    icon: "globe",
    accentColor: "#F59E0B",
    category: "research",
    suggestedConnectors: ["notion", "google-drive"],
    builtIn: true,
  },
  {
    id: "inbox-zero",
    name: "Inbox Zero",
    role: "Email Triage & Draft Replies",
    description: "Surfaces threads waiting on you and drafts crisp replies for approval.",
    instructions:
      "Triage unread messages by urgency. Draft short, natural replies in the user's voice and always ask for explicit approval before sending.",
    icon: "envelope",
    accentColor: "#FB7185",
    category: "productivity",
    suggestedConnectors: ["gmail", "google-calendar"],
    defaultCadence: "Weekdays · 8:30 AM",
    builtIn: true,
  },
];

export interface PersonaStorageAdapter {
  readonly getItem: (key: string) => string | undefined;
  readonly setItem: (key: string, value: string) => void;
}

const defaultStorage: PersonaStorageAdapter = {
  getItem: (key) => {
    try {
      return getPlatformBridge()?.getSecureItem(key);
    } catch {
      return undefined;
    }
  },
  setItem: (key, value) => {
    try {
      getPlatformBridge()?.setSecureItem(key, value);
    } catch {
      // ignore outside native runtime
    }
  },
};

export function loadCustomAgentPersonas(
  storage: PersonaStorageAdapter = defaultStorage,
): ReadonlyArray<AgentPersona> {
  try {
    const raw = storage.getItem(AGENT_PERSONAS_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    const out: AgentPersona[] = [];
    for (const item of parsed) {
      if (
        item &&
        typeof item === "object" &&
        typeof (item as AgentPersona).id === "string" &&
        typeof (item as AgentPersona).name === "string"
      ) {
        const p = item as AgentPersona;
        out.push({
          id: p.id,
          name: p.name.trim(),
          role: (p.role ?? "Custom Agent").trim(),
          description: (p.description ?? "").trim(),
          instructions: (p.instructions ?? "").trim(),
          icon: p.icon || "sparkles",
          accentColor: p.accentColor || "#22D3EE",
          category: p.category || "productivity",
          suggestedConnectors: Array.isArray(p.suggestedConnectors) ? p.suggestedConnectors : [],
          ...(p.defaultCadence ? { defaultCadence: p.defaultCadence } : {}),
          builtIn: false,
        });
      }
    }
    return out;
  } catch {
    return [];
  }
}

export function loadAllAgentPersonas(
  storage: PersonaStorageAdapter = defaultStorage,
): ReadonlyArray<AgentPersona> {
  const custom = loadCustomAgentPersonas(storage);
  return [...custom, ...BUILTIN_AGENT_TEMPLATES];
}

export function saveCustomAgentPersona(
  input: {
    readonly id?: string;
    readonly name: string;
    readonly role: string;
    readonly description?: string;
    readonly instructions: string;
    readonly icon?: string;
    readonly accentColor?: string;
    readonly category?: AgentPersonaCategory;
    readonly suggestedConnectors?: ReadonlyArray<string>;
    readonly defaultCadence?: string;
  },
  storage: PersonaStorageAdapter = defaultStorage,
): { readonly persona: AgentPersona; readonly all: ReadonlyArray<AgentPersona> } {
  const name = input.name.trim() || "Custom Agent";
  const slug = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 32);
  const id = input.id?.trim() || `custom_${slug || "agent"}_${Date.now().toString(36)}`;
  const persona: AgentPersona = {
    id,
    name,
    role: input.role.trim() || "Specialist Agent",
    description:
      input.description?.trim() ||
      input.instructions.trim().slice(0, 96) ||
      "Custom specialist agent",
    instructions: input.instructions.trim(),
    icon: input.icon ?? "sparkles",
    accentColor: input.accentColor ?? "#22D3EE",
    category: input.category ?? "productivity",
    suggestedConnectors: input.suggestedConnectors ?? [],
    ...(input.defaultCadence?.trim() ? { defaultCadence: input.defaultCadence.trim() } : {}),
    builtIn: false,
  };

  const existing = loadCustomAgentPersonas(storage);
  const nextCustom = [persona, ...existing.filter((p) => p.id !== persona.id)];
  storage.setItem(AGENT_PERSONAS_STORAGE_KEY, JSON.stringify(nextCustom));
  return { persona, all: [...nextCustom, ...BUILTIN_AGENT_TEMPLATES] };
}

export function deleteCustomAgentPersona(
  personaId: string,
  storage: PersonaStorageAdapter = defaultStorage,
): ReadonlyArray<AgentPersona> {
  const existing = loadCustomAgentPersonas(storage);
  const nextCustom = existing.filter((p) => p.id !== personaId);
  storage.setItem(AGENT_PERSONAS_STORAGE_KEY, JSON.stringify(nextCustom));
  return [...nextCustom, ...BUILTIN_AGENT_TEMPLATES];
}

/** Builds a clean `@AgentName` handoff prefix for invoking a specialist persona in chat. */
export function buildAgentMentionPrompt(persona: AgentPersona, task?: string): string {
  const header = `@${persona.name} (${persona.role})`;
  const body = task?.trim();
  if (body) return `${header}: ${body}`;
  return `${header} — ${persona.instructions}`;
}
