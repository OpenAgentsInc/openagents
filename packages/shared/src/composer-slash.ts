import { Schema } from "effect"

export const ComposerSlashCommandName = Schema.Literals([
  "plan",
  "compact",
  "side",
  "btw",
  "clear",
  "model",
  "settings",
  "rsi",
  "infer",
  "exec",
  "tbench",
  "docs",
  "ask",
  "email",
  "slack",
  "remember",
  "consult",
  "surface",
  "claude",
  "agy",
  "antigravity",
  "delegate"
])
export type ComposerSlashCommandName = typeof ComposerSlashCommandName.Type

export interface ComposerSlashCommandDef {
  readonly command: ComposerSlashCommandName
  readonly label: string
  readonly description: string
  readonly usage: string
}

export const BUILTIN_SLASH_COMMANDS: ReadonlyArray<ComposerSlashCommandDef> = [
  {
    command: "plan",
    label: "/plan",
    description: "Switch to Plan mode for read-only exploration and step-by-step planning",
    usage: "/plan [task]"
  },
  {
    command: "compact",
    label: "/compact",
    description: "Summarize and compact conversation context",
    usage: "/compact [focus]"
  },
  {
    command: "docs",
    label: "/docs",
    description: "Open or draft a living team doc alongside this conversation",
    usage: "/docs [prompt]"
  },
  {
    command: "side",
    label: "/side",
    description: "Ask a side question in the right panel without interrupting this thread",
    usage: "/side [question]"
  },
  {
    command: "btw",
    label: "/btw",
    description: "Quick side chat beside the current thread (alias for /side)",
    usage: "/btw [question]"
  },
  {
    command: "clear",
    label: "/clear",
    description: "Clear draft or start a fresh conversation",
    usage: "/clear"
  },
  {
    command: "model",
    label: "/model",
    description: "Switch the active model or pick a model for the next turn",
    usage: "/model [name]"
  },
  {
    command: "settings",
    label: "/settings",
    description: "Inspect or update settings in chat (approvals, activity, notifications, voice, model, host)",
    usage: "/settings [approvals|activity|notifications|voice|model|host] [value]"
  },
  {
    command: "rsi",
    label: "/rsi",
    description: "Recursively self-improve a repo, agent, operator, or workflow",
    usage: "/rsi [goal | status | pause | resume | cap $<amount>]"
  },
  {
    command: "infer",
    label: "/infer",
    description: "Route Agent Q inference to a connected Tailscale GPU host or back to this computer",
    usage: "/infer [list | status | local | auto | <host> | qualify [host]]"
  },
  {
    command: "exec",
    label: "/exec",
    description: "Choose which computer and directory Agent Q executes tools in",
    usage: "/exec [list | status | local | <host> [path]]"
  },
  {
    command: "tbench",
    label: "/tbench",
    description: "Load a Terminal-Bench container task for Agent Q practice with live status & verifier",
    usage: "/tbench [task | random | list | verify | status | reset | stop]"
  },
  {
    command: "ask",
    label: "/ask",
    description: "Create a structured decision card from session context to unblock this thread",
    usage: "/ask [@teammate] [question]"
  },
  {
    command: "email",
    label: "/email",
    description: "Send an [ASK] decision digest email with 1-click choices linked to this session",
    usage: "/email <recipient@domain> [question]"
  },
  {
    command: "slack",
    label: "/slack",
    description: "Post an [ASK] decision card to Slack and route replies back to this session",
    usage: "/slack <#channel|@handle> [question]"
  },
  {
    command: "remember",
    label: "/remember",
    description: "Save a standing instruction across sessions, projects, or team memory",
    usage: "/remember [--scope user|project|team] <instruction>"
  },
  {
    command: "consult",
    label: "/consult",
    description: "Consult a teammate's authorized agent context under DisclosurePolicy",
    usage: "/consult <@teammate> <question>"
  },
  {
    command: "surface",
    label: "/surface",
    description: "Publish an interactive MCP App decision surface into the Project Library",
    usage: "/surface <title> :: <prompt or options>"
  }
]

// ---------------------------------------------------------------------------
// `/rsi` Slash Command Parser & Onboarding Prompt Builder (#14591)
// ---------------------------------------------------------------------------

const USD_MICROS_PER_DOLLAR = 1_000_000

export type ParsedRsiSlashCommand =
  | {
      readonly kind: "onboard"
      readonly goal: string
      readonly prompt: string
    }
  | {
      readonly kind: "status"
      readonly loopRef?: string | undefined
      readonly prompt: string
    }
  | {
      readonly kind: "pause"
      readonly loopRef?: string | undefined
      readonly prompt: string
    }
  | {
      readonly kind: "resume"
      readonly loopRef?: string | undefined
      readonly prompt: string
    }
  | {
      readonly kind: "cap"
      readonly capUsdMicros: number
      readonly capFormatted: string
      readonly prompt: string
    }
  | {
      readonly kind: "invalid"
      readonly message: string
    }

const formatSlashUsdMicros = (micros: number): string => {
  const cents = Math.round(Math.max(0, micros) / 10_000)
  const whole = Math.floor(cents / 100)
  const rem = cents % 100
  return `$${whole.toLocaleString("en-US")}.${String(rem).padStart(2, "0")}`
}

export const resolveRsiSlashPrompt = (rawArgs: string): string => {
  const args = rawArgs.trim()
  if (args.length === 0) {
    return "Start guided OpenAgents RSI onboarding for this project: inspect attached repos or context, propose a 3-split Dev/Confirm/Vault benchmark, run Day-Zero calibration, and present a Cloud USD Credit cap card ($5.00 reserve floor)."
  }
  const tokens = args.split(/\s+/)
  const sub = (tokens[0] ?? "").toLowerCase()
  const rest = tokens.slice(1).join(" ").trim()

  if (sub === "status") {
    return rest.length > 0
      ? `Check RSI loop status, Confirm trajectory, and Cloud USD Credit spend for \`${rest}\` (\`openagents.rsi.status\`).`
      : "Check active RSI loop status, Confirm trajectory, and Cloud USD Credit spend for this project (`openagents.rsi.status`)."
  }
  if (sub === "pause") {
    return rest.length > 0
      ? `Pause RSI loop \`${rest}\` cleanly after any in-flight rung trial (\`openagents.rsi.pause\`).`
      : "Pause the active RSI loop cleanly after any in-flight rung trial (`openagents.rsi.pause`)."
  }
  if (sub === "resume" || sub === "start") {
    return rest.length > 0
      ? `Resume autonomous RSI shifts for \`${rest}\` (\`openagents.rsi.start\`).`
      : "Resume autonomous RSI shifts for the active loop (`openagents.rsi.start`)."
  }
  if (sub === "cap") {
    const cleaned = rest.replace(/^\$/, "").replace(/,/g, "")
    const parsedDollars = Number(cleaned)
    if (cleaned.length > 0 && Number.isFinite(parsedDollars) && parsedDollars > 0) {
      const capMicros = Math.round(parsedDollars * USD_MICROS_PER_DOLLAR)
      const capFormatted = formatSlashUsdMicros(capMicros)
      return `Update the monthly Cloud USD Credit cap for this RSI loop to ${capFormatted} (${capMicros} USD-micros, keeping the $5.00 account reserve floor).`
    }
    return "Usage: `/rsi cap $<monthly-usd>` (for example `/rsi cap $40`)."
  }

  return `Recursively self-improve: ${args}\nSynthesize and seal a 3-split Dev/Confirm/Vault benchmark, run Day-Zero calibration (Null, Baseline, CV, Confirm 403), and present a Cloud USD Credit cap card ($5.00 reserve floor) before starting.`
}

export const parseRsiSlashCommand = (rawTask: string): ParsedRsiSlashCommand | null => {
  const trimmed = rawTask.trim()
  const match = /^\/rsi(?:\s+([\s\S]*))?$/i.exec(trimmed)
  if (!match) return null

  const rest = (match[1] ?? "").trim()
  if (rest.length === 0) {
    return {
      kind: "onboard",
      goal: "",
      prompt: resolveRsiSlashPrompt("")
    }
  }

  const tokens = rest.split(/\s+/)
  const sub = (tokens[0] ?? "").toLowerCase()
  const tail = tokens.slice(1).join(" ").trim()

  if (sub === "status") {
    return {
      kind: "status",
      ...(tail.length > 0 ? { loopRef: tail } : {}),
      prompt: resolveRsiSlashPrompt(rest)
    }
  }
  if (sub === "pause") {
    return {
      kind: "pause",
      ...(tail.length > 0 ? { loopRef: tail } : {}),
      prompt: resolveRsiSlashPrompt(rest)
    }
  }
  if (sub === "resume" || sub === "start") {
    return {
      kind: "resume",
      ...(tail.length > 0 ? { loopRef: tail } : {}),
      prompt: resolveRsiSlashPrompt(rest)
    }
  }
  if (sub === "cap") {
    const cleaned = tail.replace(/^\$/, "").replace(/,/g, "")
    const parsedDollars = Number(cleaned)
    if (cleaned.length === 0 || !Number.isFinite(parsedDollars) || parsedDollars <= 0) {
      return {
        kind: "invalid",
        message: "Usage: `/rsi cap $<monthly-usd>` (for example `/rsi cap $40`)"
      }
    }
    const capUsdMicros = Math.round(parsedDollars * USD_MICROS_PER_DOLLAR)
    return {
      kind: "cap",
      capUsdMicros,
      capFormatted: formatSlashUsdMicros(capUsdMicros),
      prompt: resolveRsiSlashPrompt(rest)
    }
  }

  return {
    kind: "onboard",
    goal: rest,
    prompt: resolveRsiSlashPrompt(rest)
  }
}
