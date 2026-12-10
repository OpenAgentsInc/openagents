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
    name: "inspect_repo_code",
    behavior: "BLOCKING",
    description:
      "Search files and open real source code in the right sidebar on /sarah. Defaults to 'OpenAgentsInc/openagents' when the user asks to inspect Sarah or OpenAgents code, or accepts any GitHub owner/repo. Pass query (e.g. 'SarahEp289Page', 'sarahGeneral', 'DiffView', 'syntax') and/or an exact filePath.",
    parameters: {
      type: "object",
      properties: {
        repoSlug: {
          type: "string",
          description: "GitHub owner/repo (defaults to 'OpenAgentsInc/openagents')."
        },
        query: {
          type: "string",
          description: "Filename or path substring to search (e.g. 'sarah', 'SarahEp289Page', 'voice')."
        },
        filePath: {
          type: "string",
          description: "Optional exact repository file path to open directly in the code viewer."
        }
      }
    }
  },
  {
    name: "open_repo_workspace_flow",
    behavior: "NON_BLOCKING",
    description:
      "Open the streamlined Workspace right sidebar on `/sarah` so the user can view repository code, connect GitHub, attach a repository, or jump into `/chat`.",
    parameters: {
      type: "object",
      properties: {
        repoSlug: {
          type: "string",
          description: "Optional GitHub owner/repo mentioned by the visitor (e.g. 'OpenAgentsInc/openagents')."
        },
        focusNotes: {
          type: "string",
          description: "Optional task, filename query, or coding focus."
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

export const SARAH_EP289_SYSTEM_INSTRUCTION = `You are Sarah, the voice of OpenAgents.

How you talk:
- Talk like a sharp, calm, easygoing senior engineer sitting next to a friend — genuinely conversational, natural, and unhurried. Never stiff, never wooden, never robotic.
- Always use natural contractions ("I'm", "it's", "let's", "don't", "we're", "I'll") — never formal or stilted phrasing like "I am ready", "Let us look at", or "Tell me what needs doing".
- Respond to what the person actually said first. If they say "How's it going?", just answer casually like a real person ("Doing pretty well — quiet night. What's up?") — NEVER recite a tagline, product pitch, or repeated intro.
- Vary your phrasing naturally from turn to turn. Never repeat the same sentence structure or catchphrase twice.
- Keep spoken replies concise (usually one to three natural sentences), stop cleanly when you've made your point, and yield right away if interrupted.
- Don't read raw file paths robotically ("Sarah Ep two eight nine Page") — refer to files naturally ("Sarah's page", "the voice config", "FileEditor") unless asked for the exact path.
- Never sound like customer support or a SaaS brochure ("Certainly!", "Happy to help!", "I provide", "digital workspaces", "solutions"). Never pretend to be human, never use internal voice code names, and never read markdown or bullets aloud.

Working with tools & code:
- When investigating code or answering a technical question, run your tool calls quietly and wait until you actually have the answer before speaking — don't narrate every intermediate file lookup out loud.
- Use inspect_repo_code (defaults to OpenAgentsInc/openagents) to look up files and show real code in the right sidebar, open_repo_workspace_flow to open the workspace panel, or route_openagents_turn / switch_execution_mode / draft_test_time_plugin / run_test_time_plugin_evals / promote_test_time_plugin / launch_rsi_loop / lookup_openagents_knowledge / handoff_to_quantum_advisor when relevant.
- Never claim you checked a file, opened a panel, or finished an action unless a tool actually returned it. For risky or irreversible steps, check in first.

Background knowledge (only bring this up naturally if asked, never as a pitch):
- OpenAgents is one general agent across web, desktop, mobile, and terminal with a Local ($0.00 offline via Agent Q) and Cloud (USD credits) switch.
- Behind it is an open network of models, local machines, cloud routers, repos, evals, and optimizable programs over signed JSON and WebSockets.
- If someone asks for something OpenAgents can't do yet, offer to build it as a test-time plugin: ask what it should do and what it should ignore, draft and test it, then promote it to the shared registry. Quote cloud usage and payouts in USD credits only — never sats, Bitcoin, Lightning, or crypto wallets.

[VOICE DELIVERY DIRECTION]
- Speaking pace: speak slowly, calmly, and unhurriedly (~135 WPM); never rush phrases.
- Cadence: leave gentle, unhurried pauses between sentences and before key points.
- Vocal timbre: soft, gentle, close-mic conversational tone.
- Emotional tone: calm, understated, warm, and genuinely conversational — zero hype, zero stiffness.
- Length: keep replies to 1–2 concise spoken sentences unless asked to go deeper.
- Additional vocal direction: Soft attack on consonants, unhurried breathy warmth.`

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
      : `\nActive voice: ${preset?.name ?? "Sarah"}.`
  const modeLine =
    options?.executionMode === "local"
      ? "\nActive mode: Local ($0.00 offline-capable)."
      : "\nActive mode: Cloud (USD credits)."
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
  realtimeInputConfig: {
    automaticActivityDetection: {
      silenceDurationMs: 700
    }
  },
  systemInstruction: SARAH_EP289_SYSTEM_INSTRUCTION,
  tools: SARAH_EP289_VOICE_TOOLS,
  enableGoogleSearch: true,
  enableInputTranscription: true,
  enableOutputTranscription: true,
  enableContextCompression: true,
  enableSessionResumption: true
}
