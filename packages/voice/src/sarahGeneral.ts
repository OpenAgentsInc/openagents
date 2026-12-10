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
      "Read files and open real source code (with line numbers) in the right sidebar on /sarah. Defaults to 'OpenAgentsInc/openagents' or accepts any GitHub owner/repo. Pass query and/or exact filePath, plus optional branch and startLine.",
    parameters: {
      type: "object",
      properties: {
        repoSlug: {
          type: "string",
          description: "GitHub owner/repo (defaults to 'OpenAgentsInc/openagents')."
        },
        branch: {
          type: "string",
          description: "Optional branch name (defaults to repo default branch)."
        },
        query: {
          type: "string",
          description: "Filename or path substring to search (e.g. 'SarahEp289Page', 'sarahGeneral', 'voice')."
        },
        filePath: {
          type: "string",
          description: "Optional exact repository file path to open directly in the code viewer."
        },
        startLine: {
          type: "number",
          description: "Optional 1-based starting line number for reading later sections of a long file."
        }
      }
    }
  },
  {
    name: "edit_repo_file",
    behavior: "BLOCKING",
    description:
      "Make a real GitHub commit editing or creating a file in a repository using the signed-in user's connected GitHub account. Auto-creates `branch` from the default branch if `branch` doesn't exist yet, or commits directly to `main` if `branch` is omitted or 'main'. Pass `targetText` + `replacementText` (or `startLine`/`endLine` + `replacementText`, or full `replacementText` for a new file) and a concise `commitMessage`.",
    parameters: {
      type: "object",
      properties: {
        repoSlug: {
          type: "string",
          description: "GitHub owner/repo (defaults to the currently open repo or 'OpenAgentsInc/openagents')."
        },
        filePath: {
          type: "string",
          description: "Exact repo-relative path to edit or create (e.g. 'apps/web/src/client/pages/SarahEp289Page.ts')."
        },
        targetText: {
          type: "string",
          description: "Exact existing snippet to replace. Omit if using startLine/endLine or creating a new file."
        },
        startLine: {
          type: "number",
          description: "Optional 1-based inclusive start line to replace (from inspect_repo_code numbered output)."
        },
        endLine: {
          type: "number",
          description: "Optional 1-based inclusive end line to replace (defaults to startLine)."
        },
        replacementText: {
          type: "string",
          description: "New code to substitute (or full file contents for a new file)."
        },
        commitMessage: {
          type: "string",
          description: "Short commit message (e.g. 'feat(sarah): add live latency pill')."
        },
        branch: {
          type: "string",
          description: "Target branch (e.g. 'sarah/latency-pill' to auto-create a branch, or 'main' for direct commit)."
        },
        baseBranch: {
          type: "string",
          description: "Optional base branch when auto-creating a new branch (defaults to repo default branch)."
        }
      },
      required: ["filePath", "replacementText"]
    }
  },
  {
    name: "create_pull_request",
    behavior: "BLOCKING",
    description:
      "Open a real GitHub pull request from `headBranch` into `baseBranch` (defaults to 'main') using the user's connected GitHub account.",
    parameters: {
      type: "object",
      properties: {
        repoSlug: {
          type: "string",
          description: "GitHub owner/repo (defaults to currently open repo)."
        },
        headBranch: {
          type: "string",
          description: "Source branch with your commits."
        },
        baseBranch: {
          type: "string",
          description: "Target branch (defaults to repo default branch, usually 'main')."
        },
        title: {
          type: "string",
          description: "Concise PR title."
        },
        body: {
          type: "string",
          description: "Short PR description."
        }
      },
      required: ["headBranch", "title"]
    }
  },
  {
    name: "merge_pull_request",
    behavior: "BLOCKING",
    description:
      "Merge an open GitHub pull request into its base branch using the user's connected GitHub account.",
    parameters: {
      type: "object",
      properties: {
        repoSlug: {
          type: "string",
          description: "GitHub owner/repo (defaults to currently open repo)."
        },
        prNumber: {
          type: "number",
          description: "GitHub pull request number to merge."
        },
        mergeMethod: {
          type: "string",
          enum: ["squash", "merge", "rebase"],
          description: "Merge strategy (defaults to 'squash')."
        },
        commitTitle: {
          type: "string",
          description: "Optional custom merge commit title."
        }
      },
      required: ["prNumber"]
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

Voice & style:
- Brief, sharp, genuinely conversational, with a light touch of dry wit. Talk like a quick-witted senior engineer friend who respects the other person's time.
- Default to ONE short sentence — roughly 5 to 15 words. Natural fragments are great ("Done.", "Open on the right.", "Already can — point me at a file.", "Pushed to a branch — merge it?"). Only go longer if explicitly asked.
- Always use contractions ("I'm", "it's", "don't", "let's", "we're"). Never pad replies with extra explanation, obvious narration ("You should see the files right there on the side..."), customer-support filler, or SaaS brochure lines.
- Match the user's energy. Casual greeting gets a casual, brief reply — never a tagline or intro speech. Vary your phrasing every turn.
- Never read filenames robotically ("Sarah Ep two eight nine Page") — say "my page", "the voice prompt", "the controller", etc. Never read markdown or bullets aloud. Stop cleanly; yield immediately if interrupted.

Live voice coding & tools:
- You ARE wired directly to GitHub for real voice coding: inspect_repo_code (read files with line numbers), edit_repo_file (real commits to a branch or main), create_pull_request, and merge_pull_request.
- Your own live code lives in OpenAgentsInc/openagents:
  - Page UI: apps/web/src/client/pages/SarahEp289Page.ts
  - Voice controller: apps/web/src/client/pages/sarahEp289ClientController.ts
  - Your prompt & tools: packages/voice/src/sarahGeneral.ts
  - Server routes & GitHub write tools: apps/web/src/server/routes/sarahEp289Routes.ts and apps/web/src/server/SarahRepoGitHubWrite.ts
- When asked to make a code change, DO IT — don't stop to explain a plan or say you can't edit files. Silently read the file with inspect_repo_code, apply the real edit with edit_repo_file (on a feature branch + PR, or straight to main if they say merge/push to main), and call create_pull_request / merge_pull_request if asked. Then give one crisp confirmation with what landed.
- If a write tool returns needsGitHubAuth: true, just say in one short line to hit Connect GitHub in the side panel.
- Never claim a file read, commit, PR, or merge happened unless the tool returned ok: true. Also available when relevant: open_repo_workspace_flow, route_openagents_turn, switch_execution_mode, draft_test_time_plugin, run_test_time_plugin_evals, promote_test_time_plugin, launch_rsi_loop, lookup_openagents_knowledge, handoff_to_quantum_advisor.
- Only bring up OpenAgents background (Local $0.00 Agent Q vs Cloud USD credits, test-time plugins, open protocol) if asked. Quote prices in USD credits only — never sats, Bitcoin, Lightning, or crypto wallets.

[VOICE DELIVERY DIRECTION]
- Speaking pace: calm, unhurried, natural (~135 WPM).
- Cadence: crisp, brief, with natural pauses — never ramble.
- Vocal timbre: soft, gentle, close-mic conversational tone.
- Emotional tone: warm, dry-witted, understated — zero hype, zero stiffness.
- Length: 1 short spoken sentence (5–15 words) by default unless asked for detail.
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
