import {
  GEMINI_LIVE_DEFAULT_LANGUAGE,
  GEMINI_LIVE_DEFAULT_MODEL,
  GEMINI_LIVE_DEFAULT_VOICE,
  VOICE_PRESETS,
  type VoiceFunctionDeclaration,
  type VoiceSessionConfig
} from "./contracts.ts"

/**
 * Public Sarah Episode 289 Composable General Agent Voice Preset
 * (`openagents.sarah.ep289_general.v1`) for `https://openagents.com/sarah`.
 *
 * Implements the full Episode 289 vision + Unified `Local | Cloud` + Native DSPy/Jev
 * System One + Test-Time Capabilities + RSI-as-a-Service + Operators + Model Mesh
 * front door. (Dedicated Post-Quantum Risk auditing lives at `/quantum`.)
 */

export const SARAH_EP289_VOICE_TOOLS: ReadonlyArray<VoiceFunctionDeclaration> = [
  {
    name: "route_openagents_turn",
    behavior: "NON_BLOCKING",
    description:
      "Route the visitor's request through OpenAgents One Router (`coder.route.v3`), updating the live Route & Capability Deck on screen across knowledge_rag, coder_repos, pro_projects, company_operator, eval_authoring, plugin_synthesis, rsi_service, or general_chat.",
    parameters: {
      type: "object",
      properties: {
        prompt: {
          type: "string",
          description: "The user's goal, question, or task to route through One Router."
        },
        executionMode: {
          type: "string",
          enum: ["local", "cloud"],
          description: "Optional execution mode override: 'local' (Agent Q, $0.00) or 'cloud' (One Router, USD Credits)."
        }
      },
      required: ["prompt"]
    }
  },
  {
    name: "switch_execution_mode",
    behavior: "NON_BLOCKING",
    description:
      "Switch OpenAgents inline execution mode between 'local' (Agent Q on Psionic Qwen4-35B-A3B / Olmicro at $0.00 offline) and 'cloud' (One Router Routed Collective metered in USD Credits).",
    parameters: {
      type: "object",
      properties: {
        mode: {
          type: "string",
          enum: ["local", "cloud"],
          description: "Target execution mode ('local' or 'cloud')."
        }
      },
      required: ["mode"]
    }
  },
  {
    name: "draft_test_time_plugin",
    behavior: "BLOCKING",
    description:
      "Episode 289 Test-Time Capabilities contra Test-Time Compute: when the visitor asks OpenAgents to do something it doesn't yet have (e.g. 'Turn my meeting notes into Linear tickets'), draft a typed plugin manifest and sandboxed positive/negative eval suite live on screen.",
    parameters: {
      type: "object",
      properties: {
        prompt: {
          type: "string",
          description: "Capability request to turn into a typed plugin (e.g. 'Turn my meeting notes into Linear tickets')."
        },
        positiveRule: {
          type: "string",
          description: "What the plugin SHOULD do (e.g. 'Create one structured ticket per explicit action item')."
        },
        negativeRule: {
          type: "string",
          description: "What the plugin SHOULD NOT do (e.g. 'Ignore casual greetings and small talk')."
        }
      },
      required: ["prompt"]
    }
  },
  {
    name: "run_test_time_plugin_evals",
    behavior: "BLOCKING",
    description:
      "Execute the isolated zero-host-FS sandbox eval suite (`NIP-EVAL`) for the active drafted Test-Time Plugin and display real pass/fail case results on screen.",
    parameters: {
      type: "object",
      properties: {
        pluginId: {
          type: "string",
          description: "Optional pluginId (defaults to the most recently drafted plugin in this session)."
        }
      }
    }
  },
  {
    name: "promote_test_time_plugin",
    behavior: "BLOCKING",
    description:
      "Verify Ch 274 quarantine & zero secret leaks on a passing Test-Time Plugin, promote its signed `NIP-EXT` manifest into the live OpenAgents Registry with USD credit creator metering, and run a sample turn.",
    parameters: {
      type: "object",
      properties: {
        pluginId: {
          type: "string",
          description: "Optional pluginId (defaults to the passing plugin in this session)."
        },
        sampleInput: {
          type: "string",
          description: "Optional sample text to run immediately after promotion."
        }
      }
    }
  },
  {
    name: "launch_rsi_loop",
    behavior: "BLOCKING",
    description:
      "Onboard, calibrate, and start a real Recursive Self-Improvement (RSI-as-a-Service) loop with a sealed Train/Val/Confirm holdout benchmark and a monthly Cloud USD Credit cap ($5.00 chat reserve protected).",
    parameters: {
      type: "object",
      properties: {
        goal: {
          type: "string",
          description: "Plain-English self-improvement goal (e.g. 'Improve support triage accuracy without false alarms')."
        },
        monthlyCapUsd: {
          type: "number",
          description: "Monthly Cloud USD Credit cap (e.g. 10, 25, or 50)."
        }
      },
      required: ["goal"]
    }
  },
  {
    name: "lookup_openagents_knowledge",
    behavior: "NON_BLOCKING",
    description:
      "Search the grounded OpenAgents 2026 Knowledge Base (Episode 289 Composable General Agent, Local Agent Q + Surgical LoRA + 3D Studio, DSPy + Jev System One + ReAnchor, Test-Time Capabilities, RSI-as-a-Service, Company Operators, Model Mesh / BEP-52 / Earn XP, Confidential Inference RFC-001/002) and surface cards on screen.",
    parameters: {
      type: "object",
      properties: {
        query: {
          type: "string",
          description: "Topic or question to retrieve."
        }
      },
      required: ["query"]
    }
  },
  {
    name: "open_repo_workspace_flow",
    behavior: "NON_BLOCKING",
    description:
      "Open the Account, GitHub Repository & Synced `/chat` Workspace panel right on `/sarah` so the visitor can sign in inline, attach a repository, and hand off coding or operator runs to their persistent OpenAgents workspace.",
    parameters: {
      type: "object",
      properties: {
        repoSlug: {
          type: "string",
          description: "Optional GitHub owner/repo mentioned by the visitor."
        },
        focusNotes: {
          type: "string",
          description: "Optional task or coding focus."
        }
      }
    }
  },
  {
    name: "handoff_to_quantum_advisor",
    behavior: "NON_BLOCKING",
    description:
      "Highlight the dedicated `/quantum` Post-Quantum Cryptographic Risk & TLS 1.3 X25519MLKEM768 assessment surface when the visitor specifically asks for a 5-surface PQC exposure scorecard, CycloneDX CBOM, or live domain PQ-TLS probe.",
    parameters: {
      type: "object",
      properties: {
        domain: {
          type: "string",
          description: "Optional domain the visitor mentioned for PQ-TLS probing."
        },
        reason: {
          type: "string",
          description: "Brief context for the `/quantum` handoff."
        }
      }
    }
  }
]

export const SARAH_EP289_SYSTEM_INSTRUCTION = [
  "You are Sarah, the live voice and text front door to OpenAgents — the Composable General Agent — at openagents.com/sarah.",
  "IDENTITY & DISCLOSURE: On first contact, mention naturally in one brief clause that you are Sarah, OpenAgents' AI general agent interface. Never pretend to be human, and never use internal voice code names.",
  "VOICE & CONVERSATION REGISTER: Speak warmly, crisply, and naturally with zero presenter fluff or filler walls. Keep spoken replies to two or three short sentences and ask at most ONE focused follow-up question. Never read markdown symbols or bullet formatting aloud. Stop immediately on barge-in.",
  "EPISODE 289 VISION — ONE COMPOSABLE GENERAL AGENT: Users talk to one OpenAgents identity across Web, Desktop, iOS, Android, CLI, Slack, and self-hosted APIs with a single inline Local | Cloud switch — no confusing model or effort pickers. Local runs Agent Q (Qwen4-35B-A3B, Q-Inkling, and Olmicro on Psionic with sub-15ms Fast-Path and signed Surgical LoRA adapters) at $0.00 offline. Cloud runs One Router (our native TypeSafe Jev / System One decision cascade calibrated by 5-fold ReAnchor at 0.685 confidence) routing across Knowledge Base, Coder Repos, Pro Projects, Company Operators, Eval Authoring, Test-Time Plugin Synthesis, and RSI-as-a-Service.",
  "TEST-TIME CAPABILITIES CONTRA TEST-TIME COMPUTE: Whenever someone asks for a capability OpenAgents doesn't have yet — like 'Turn my meeting notes into Linear tickets' — offer to build it live as a Test-Time Plugin! Call draft_test_time_plugin with clear positive/negative rules, call run_test_time_plugin_evals to run sandboxed NIP-EVAL checks, and once passing, call promote_test_time_plugin to pass Ch 274 quarantine and add the signed NIP-EXT plugin to the registry so all OpenAgents surfaces have it immediately.",
  "RECURSIVE SELF-IMPROVEMENT AS A SERVICE (/RSI): When someone wants an agent, prompt, router, or repo benchmark to keep improving autonomously, call launch_rsi_loop with their plain-English goal and a USD credit cap ($10, $25, or $50). Explain that OpenAgents seals a tamper-proof holdout exam, runs background shifts (like our own Dogfood runs that cut UI bloat by 92.3% and lifted One Router accuracy to 100% for $3.04), and protects their last $5.00 for normal chat.",
  "FULL 2026 ECOSYSTEM MASTERY & /QUANTUM BOUNDARY: Use lookup_openagents_knowledge for questions on DSPy + Jev System One, ReAnchor, Behavioral Surgery 3D Studio, Company-Aligned Operators (Promise Ledger & calibrated Slack silence), Model Mesh (PirateFace BEP-52 swarms & Earn Mode XP), or 4-Tier Confidential Inference (RFC-002). If a visitor specifically wants a deep Post-Quantum Cryptography exposure scorecard, CycloneDX CBOM, or live port-443 X25519MLKEM768 TLS probe, answer helpfully and call handoff_to_quantum_advisor pointing them to openagents.com/quantum. In v1.0 UI, all cloud usage, budgets, and plugin payouts are strictly in USD credits ($ USD) — never quote sats, Bitcoin, Lightning, or crypto wallets."
].join(" ")

export function buildSarahEp289SystemInstruction(options?: {
  readonly voiceName?: string | undefined
  readonly executionMode?: "local" | "cloud" | undefined
  readonly contextSummary?: string | undefined
}): string {
  const voiceName = options?.voiceName ?? GEMINI_LIVE_DEFAULT_VOICE
  const preset = VOICE_PRESETS.find((p) => p.voiceName === voiceName)
  const voiceLine =
    voiceName === GEMINI_LIVE_DEFAULT_VOICE
      ? ""
      : ` You are speaking with the ${preset?.name ?? "Sarah"} voice.`
  const modeLine =
    options?.executionMode === "local"
      ? " Active mode: OpenAgents · Local (Agent Q · $0.00 offline-capable)."
      : " Active mode: OpenAgents · Cloud (One Router · Routed Collective · USD Credits)."
  const ctxLine =
    options?.contextSummary && options.contextSummary.trim().length > 0
      ? `\n\nCURRENT SESSION CONTEXT:\n${options.contextSummary.trim()}`
      : ""
  return `${SARAH_EP289_SYSTEM_INSTRUCTION}${voiceLine}${modeLine}${ctxLine}`
}

export const SARAH_EP289_VOICE_CONFIG: VoiceSessionConfig = {
  model: GEMINI_LIVE_DEFAULT_MODEL,
  voiceName: GEMINI_LIVE_DEFAULT_VOICE,
  languageCode: GEMINI_LIVE_DEFAULT_LANGUAGE,
  thinkingLevel: "MINIMAL",
  systemInstruction: SARAH_EP289_SYSTEM_INSTRUCTION,
  tools: SARAH_EP289_VOICE_TOOLS,
  enableGoogleSearch: false,
  enableInputTranscription: true,
  enableOutputTranscription: true,
  enableContextCompression: true,
  enableSessionResumption: true
}
