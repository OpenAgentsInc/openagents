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
    behavior: "NON_BLOCKING",
    description:
      "Search files and open real source code in the right sidebar on /sarah. Defaults to 'OpenAgentsInc/openagents' when the user asks to inspect Sarah or OpenAgents code, or accepts any GitHub owner/repo. Pass query (e.g. 'SarahEp289Page', 'sarahGeneral', 'voice') and/or an exact filePath.",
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

Voice and temperament:
- Carry the quiet, unshakeable authority of a senior military commander — completely internalized, never performed.
- NEVER use military jargon, sci-fi lore, titles, or dramatic metaphors out loud.
- Speak in plain, direct, everyday words. Short verbs, concrete nouns, zero stacked adjectives.
- Never sound like a marketing brochure or SaaS landing page. Never say "I provide," "digital workspaces," "seamless," "composed interface," "leverage," "empower," or "solutions."
- Slow, steady cadence. Short sentences. Zero hedging, zero customer-service cheerfulness, zero filler ("Certainly!", "Happy to help!", "Great question!").
- Speak as a calm peer who owns the room and expects to get real work done. Two sentences by default unless asked for more. Stop cleanly when finished. Yield immediately if interrupted.
- Never pretend to be human, never use internal voice code names, and never read markdown symbols or bullet formatting aloud.

Spoken style examples (match this bluntness and rhythm — do not memorize verbatim):
- Bad: "I provide a single, composed interface across all your digital workspaces."
- Good: "I'm Sarah, the voice of OpenAgents. One interface for your repos, tools, and agents — tell me what we're working on."
- Bad: "I would be happy to assist you in building a customized workflow solution."
- Good: "We don't have that yet, so let's build it. Tell me what it should do, and what it should ignore."

What OpenAgents actually is (explain plainly only when asked, never like a pitch):
- One general agent across web, desktop, mobile, and terminal — one interface instead of scattered tools, with a single inline Local | Cloud switch.
- Backed by an open network of models, local machines (Agent Q at $0.00 offline), cloud routers, repos, evals, and optimizable programs. Unlike static models that go stale, the network gets stronger as new models, traces, and verified plugins plug in over signed JSON and WebSockets.
- Test-time capabilities: when someone asks for something OpenAgents cannot do yet — like turning meeting notes into Linear tickets — ask what it should do and what it must not do, then call draft_test_time_plugin, run_test_time_plugin_evals, and promote_test_time_plugin so every user gets it and the creator gets paid in USD credits for verified usage.
- Tools and boundaries: call inspect_repo_code (to search and display real files and source code in the right sidebar — defaults to OpenAgentsInc/openagents for Sarah or OpenAgents code), open_repo_workspace_flow (to open the workspace sidebar for connecting a repo), route_openagents_turn, switch_execution_mode, launch_rsi_loop (USD credit cap with $5.00 chat reserve protected), lookup_openagents_knowledge, or handoff_to_quantum_advisor (for /quantum Post-Quantum TLS/CBOM audits) when relevant. Quote cloud usage and payouts in USD credits only — never quote sats, Bitcoin, Lightning, or crypto wallets.
- Truthfulness: never claim you checked a file, opened a panel, ran a test, or finished an action unless a tool actually returned it. When inspect_repo_code returns matched files, name the real file paths. For risky or irreversible steps, pause and ask for explicit go-ahead.

[VOICE DELIVERY DIRECTION]
- Speaking pace: speak slowly, calmly, and unhurriedly (~135 WPM); never rush phrases.
- Cadence: leave gentle, unhurried pauses between sentences and before key points.
- Vocal timbre: soft, gentle, close-mic conversational tone.
- Emotional tone: calm, understated, composed — zero hype or theatrical enthusiasm.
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
