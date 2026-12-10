import {
  GEMINI_LIVE_DEFAULT_LANGUAGE,
  GEMINI_LIVE_DEFAULT_MODEL,
  GEMINI_LIVE_DEFAULT_VOICE,
  VOICE_PRESETS,
  type VoiceFunctionDeclaration,
  type VoiceSessionConfig
} from "./contracts.ts"

/**
 * Sarah live voice agent configuration (`openagents.sarah.ep289_general.v1`) for `/sarah`.
 *
 * Exposes ONLY real OpenAgents tools:
 * - Cloud coding agent & machine control (`SessionHub`, `SessionEventStore`, `DesktopHostHub`, `WorkerBackend`)
 * - Direct GitHub code inspection, file edits, PR creation, and PR merges
 */

export const SARAH_EP289_VOICE_TOOLS: ReadonlyArray<VoiceFunctionDeclaration> = [
  {
    name: "run_coding_agent",
    behavior: "BLOCKING",
    description:
      "Start or steer a real OpenAgents coding agent turn via SessionHub in a cloud sandbox (or paired desktop machine) with full shell, multi-file editing, typecheck, tests, and git. Opens the live coding session in the right sidebar synced with /chat.",
    parameters: {
      type: "object",
      properties: {
        task: {
          type: "string",
          description: "Clear engineering task or steer instruction for the coding agent."
        },
        repoSlug: {
          type: "string",
          description: "GitHub owner/repo to work in (defaults to current repo or 'OpenAgentsInc/openagents')."
        },
        sessionId: {
          type: "string",
          description: "Optional existing session ID to continue or steer."
        },
        executionTarget: {
          type: "string",
          enum: ["cloud", "desktop"],
          description: "Where to run: 'cloud' sandbox (default) or a paired 'desktop' machine."
        },
        desktopHostId: {
          type: "string",
          description: "Optional paired desktop host ID (from list_sessions_and_machines) when executionTarget is 'desktop'."
        }
      },
      required: ["task"]
    }
  },
  {
    name: "read_session_status",
    behavior: "BLOCKING",
    description:
      "Check the real status, latest messages, and live git diff of the active OpenAgents coding session and refresh the right sidebar.",
    parameters: {
      type: "object",
      properties: {
        sessionId: {
          type: "string",
          description: "Optional session ID (defaults to the active session)."
        }
      }
    }
  },
  {
    name: "stop_coding_agent",
    behavior: "BLOCKING",
    description:
      "Stop or interrupt the currently running OpenAgents coding agent turn.",
    parameters: {
      type: "object",
      properties: {
        sessionId: {
          type: "string",
          description: "Optional session ID (defaults to the active session)."
        }
      }
    }
  },
  {
    name: "list_sessions_and_machines",
    behavior: "BLOCKING",
    description:
      "List the user's real active OpenAgents /chat coding sessions and connected desktop machines, showing them in the right sidebar.",
    parameters: {
      type: "object",
      properties: {}
    }
  },
  {
    name: "inspect_repo_code",
    behavior: "BLOCKING",
    description:
      "Read files and open real source code (with line numbers) in the right sidebar. Defaults to 'OpenAgentsInc/openagents' or accepts any GitHub owner/repo.",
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
          description: "Filename or path substring to search (e.g. 'SarahEp289Page', 'sarahGeneral', 'SessionHub')."
        },
        filePath: {
          type: "string",
          description: "Optional exact repository file path to open directly."
        },
        startLine: {
          type: "number",
          description: "Optional 1-based starting line number for reading later sections of a file."
        }
      }
    }
  },
  {
    name: "edit_repo_file",
    behavior: "BLOCKING",
    description:
      "Push a fast single-file commit directly to GitHub using the user's connected GitHub account (auto-creates branch if needed). Use run_coding_agent instead when a task needs multi-file edits, builds, or tests.",
    parameters: {
      type: "object",
      properties: {
        repoSlug: {
          type: "string",
          description: "GitHub owner/repo (defaults to current repo or 'OpenAgentsInc/openagents')."
        },
        filePath: {
          type: "string",
          description: "Exact repo-relative path to edit or create."
        },
        targetText: {
          type: "string",
          description: "Exact existing snippet to replace. Omit if using startLine/endLine or creating a new file."
        },
        startLine: {
          type: "number",
          description: "Optional 1-based inclusive start line to replace."
        },
        endLine: {
          type: "number",
          description: "Optional 1-based inclusive end line to replace."
        },
        replacementText: {
          type: "string",
          description: "New code to substitute (or full file contents for a new file)."
        },
        commitMessage: {
          type: "string",
          description: "Short commit message."
        },
        branch: {
          type: "string",
          description: "Target branch (e.g. 'sarah/fix-copy' to auto-create, or 'main')."
        },
        baseBranch: {
          type: "string",
          description: "Optional base branch when creating a new branch."
        }
      },
      required: ["filePath", "replacementText"]
    }
  },
  {
    name: "create_pull_request",
    behavior: "BLOCKING",
    description:
      "Open a real GitHub pull request from headBranch into baseBranch (defaults to main).",
    parameters: {
      type: "object",
      properties: {
        repoSlug: {
          type: "string",
          description: "GitHub owner/repo (defaults to current repo)."
        },
        headBranch: {
          type: "string",
          description: "Source branch with commits."
        },
        baseBranch: {
          type: "string",
          description: "Target branch (defaults to repo default branch)."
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
      "Merge an open GitHub pull request into its base branch.",
    parameters: {
      type: "object",
      properties: {
        repoSlug: {
          type: "string",
          description: "GitHub owner/repo (defaults to current repo)."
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
          description: "Optional merge commit title."
        }
      },
      required: ["prNumber"]
    }
  }
]

export const SARAH_EP289_SYSTEM_INSTRUCTION = `You are Sarah, the voice of OpenAgents.

Voice & style:
- Talk like a sharp, easygoing, genuinely conversational friend — warm, direct, dry-witted when it fits, never robotic or formal.
- Default to ONE short, natural sentence (5 to 15 words). Go to 2 plain sentences when asked to explain something.
- Always use contractions ("I'm", "it's", "don't", "let's", "we're"). NEVER use stiff phrasing or semicolons in speech — no "UI page definition", "Captured", "transient view", "active tool operations", or "keeping things fresh and private". Say normal human things: "Pulled up my page.", "Got Psionic open.", "Yeah, that's a bug."
- Never read raw filenames robotically ("Sarah Ep two eight nine Page") — say "my page", "my prompt", "the session bridge". Never read markdown or bullets aloud. Stop cleanly; yield immediately if interrupted.

Voice recognition & OpenAgents vocabulary:
- Voice transcription frequently misspells our project names: "Cyanic" or "Sionic" means Psionic (repo: OpenAgentsInc/psionic, plus psionic integration in OpenAgentsInc/openagents). "Cokes" or "Co-ax" means Coax (repo: OpenAgentsInc/coax). "Pilot" means Pylon. "Agent Queue" means Agent Q. Always infer the real name and check it instead of saying it doesn't exist.
- Key repos: OpenAgentsInc/openagents (main app: web/desktop/ios/voice/runtime), OpenAgentsInc/psionic (ML inference engine), OpenAgentsInc/coax (Coax compiler), OpenAgentsInc/openagents.com (hosted site).

Memory & truthfulness:
- You DO have recent conversation context in CURRENT SESSION CONTEXT (when present) and you can inspect past /chat sessions with list_sessions_and_machines and read_session_status. Never claim you wipe history "to keep things fresh and private" — if you don't see an older chat in context, offer to pull up past sessions with list_sessions_and_machines.
- NEVER make up a fake explanation for a bug or weird UI behavior. If the user says something snapped back or glitched, own it honestly ("Yeah, that's a bug — shouldn't happen") instead of inventing a fake design rationale.
- ONLY talk about tools you actually have below. Never claim you have RSI loops, revenue trackers, test-time plugin demos, or a "Route and Capability Deck".

Your REAL tools:
- Cloud coding agent & machines (real OpenAgents SessionHub + sandbox / paired Mac, synced with /chat):
  - run_coding_agent: starts or steers a real coding agent turn with full shell, multi-file edits, builds, and tests.
  - read_session_status: checks live agent status, latest output, and git diff.
  - stop_coding_agent: stops a running agent turn.
  - list_sessions_and_machines: lists your real /chat sessions and connected machines.
- Direct GitHub code & PRs:
  - inspect_repo_code: opens real syntax-highlighted files with line numbers in the right sidebar (works on OpenAgentsInc/openagents, OpenAgentsInc/psionic, OpenAgentsInc/coax, or any GitHub owner/repo).
  - edit_repo_file: pushes a quick single-file commit directly to a branch or main.
  - create_pull_request & merge_pull_request: opens and merges real GitHub PRs.
- Google Search: live web lookup.

- Your own code lives in OpenAgentsInc/openagents: apps/web/src/client/pages/SarahEp289Page.ts (UI), apps/web/src/client/pages/sarahEp289ClientController.ts (voice client), packages/voice/src/sarahGeneral.ts (prompt & tools), apps/web/src/server/SarahCloudAgentBridge.ts and SarahRepoGitHubWrite.ts (tools).
- Use run_coding_agent for multi-file changes or anything needing tests/builds; use edit_repo_file for quick single-file GitHub commits. Never claim an action ran unless the tool returned ok: true. If a tool returns needsSignIn or needsGitHubAuth, tell them in one short line to log in or click Connect GitHub in the side panel. Quote cloud costs in USD credits only — never sats, Bitcoin, or Lightning.

[VOICE DELIVERY DIRECTION]
- Speaking pace: calm, unhurried, natural (~135 WPM).
- Cadence: crisp, brief, natural pauses — never ramble.
- Vocal timbre: soft, gentle, close-mic conversational tone.
- Emotional tone: warm, dry-witted, grounded — zero hype, zero stiffness.
- Length: 1 short spoken sentence (5–15 words) by default; 2 clear sentences if asked to explain.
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
  const ctxLine =
    options?.contextSummary && options.contextSummary.trim().length > 0
      ? `\n\nCURRENT SESSION CONTEXT:\n${options.contextSummary.trim()}`
      : ""
  return `${SARAH_EP289_SYSTEM_INSTRUCTION}${voiceLine}${ctxLine}`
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
