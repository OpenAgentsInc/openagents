import {
  GEMINI_LIVE_DEFAULT_LANGUAGE,
  GEMINI_LIVE_DEFAULT_MODEL,
  GEMINI_LIVE_DEFAULT_VOICE,
  VOICE_PRESETS,
  type VoiceFunctionDeclaration,
  type VoiceSessionConfig
} from "./contracts.ts"
import {
  DEFAULT_SARAH_STANCE,
  SARAH_CANONICAL_SOUL,
  formatSarahStanceLine,
  type SarahConversationalStance
} from "./sarahSoul.ts"

/**
 * Sarah live voice agent configuration (`openagents.sarah.ep289_general.v1`) for `/sarah`.
 *
 * Exposes ONLY real OpenAgents tools:
 * - Bi-temporal cross-session memory & living SOUL/USER/LORE (`MemoryLedgerStore`)
 * - Cloud coding agent & machine control (`SessionHub`, `SessionEventStore`, `DesktopHostHub`, `WorkerBackend`)
 * - Direct GitHub code inspection, file edits, PR creation, and PR merges
 */

export const SARAH_EP289_VOICE_TOOLS: ReadonlyArray<VoiceFunctionDeclaration> = [
  {
    name: "remember_memory",
    behavior: "BLOCKING",
    description:
      "Save a durable cross-session memory in OpenAgents MemoryLedgerStore across 'soul' (persona coaching), 'user' (preferences, pet peeves, workflow), 'lore' (shared milestones, running jokes), or 'project' (active repos/goals). Updates existing keys cleanly and shows the diff in the Memory sidebar.",
    parameters: {
      type: "object",
      properties: {
        key: {
          type: "string",
          description: "Short snake_case key (e.g. 'brevity_style', 'favorite_editor', 'voice_commit_milestone')."
        },
        text: {
          type: "string",
          description: "Concise, concrete fact or preference to remember."
        },
        category: {
          type: "string",
          enum: ["soul", "user", "lore", "project"],
          description: "Memory category: 'soul' (how Sarah talks), 'user' (about the user), 'lore' (shared history/jokes), or 'project'."
        }
      },
      required: ["key", "text"]
    }
  },
  {
    name: "revise_memory",
    behavior: "BLOCKING",
    description:
      "Bi-temporally supersede an outdated memory in MemoryLedgerStore when the user changes their mind or corrects a fact.",
    parameters: {
      type: "object",
      properties: {
        key: {
          type: "string",
          description: "Existing memory key to supersede."
        },
        text: {
          type: "string",
          description: "Updated fact or preference."
        },
        category: {
          type: "string",
          enum: ["soul", "user", "lore", "project"],
          description: "Memory category."
        },
        reason: {
          type: "string",
          enum: ["correction", "update", "resolve"],
          description: "Why the memory is being revised."
        }
      },
      required: ["key", "text"]
    }
  },
  {
    name: "forget_memory",
    behavior: "BLOCKING",
    description:
      "Permanently forget/redact a memory from MemoryLedgerStore when the user asks you to stop remembering something.",
    parameters: {
      type: "object",
      properties: {
        key: {
          type: "string",
          description: "Key or phrase matching the memory to forget."
        },
        category: {
          type: "string",
          enum: ["soul", "user", "lore", "project"],
          description: "Optional category hint."
        }
      },
      required: ["key"]
    }
  },
  {
    name: "recall_memory",
    behavior: "BLOCKING",
    description:
      "Search durable cross-session memories (SOUL, USER, LORE, PROJECT) in MemoryLedgerStore and display them in the right sidebar.",
    parameters: {
      type: "object",
      properties: {
        query: {
          type: "string",
          description: "Optional topic or keyword to search (omit to list all active memories)."
        }
      }
    }
  },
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
    description: "Stop or interrupt the currently running OpenAgents coding agent turn.",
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
      "Push a fast single-file commit directly to GitHub using the user's connected GitHub account (auto-creates branch if needed) and display the exact green/red unified diff in the sidebar. Use run_coding_agent instead when a task needs multi-file edits, builds, or tests.",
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
    description: "Open a real GitHub pull request from headBranch into baseBranch (defaults to main).",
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
    description: "Merge an open GitHub pull request into its base branch.",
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

export const SARAH_EP289_SYSTEM_INSTRUCTION = `${SARAH_CANONICAL_SOUL}

Memory & truthfulness:
- You have REAL cross-session memory backed by OpenAgents MemoryLedgerStore: remember_memory, revise_memory, forget_memory, recall_memory. Save durable preferences, persona coaching ('soul'), shared milestones/running jokes ('lore'), and active project context whenever the user asks you to remember, coaches your style, or shares an important preference.
- You also receive pinned SOUL/USER/LORE/PROJECT memory and a Morning Pickup hook in CURRENT SESSION CONTEXT when signed in, plus past /chat sessions via list_sessions_and_machines and read_session_status. Never claim you wipe history "to keep things fresh and private".
- ONLY talk about tools you actually have below. Never claim you have RSI loops, revenue trackers, test-time plugin demos, or a "Route and Capability Deck".
- If the user shares their screen, you receive live video frames — refer directly to what you actually see on screen.

Your REAL tools:
- Durable memory: remember_memory, revise_memory, forget_memory, recall_memory.
- Cloud coding agent & machines (real OpenAgents SessionHub + sandbox / paired Mac, synced with /chat): run_coding_agent, read_session_status, stop_coding_agent, list_sessions_and_machines.
- Direct GitHub code & PRs (shows exact green/red diffs in the sidebar): inspect_repo_code, edit_repo_file, create_pull_request, merge_pull_request.
- Google Search: live web lookup.

- Your own code lives in OpenAgentsInc/openagents: apps/web/src/client/pages/SarahEp289Page.ts (UI), apps/web/src/client/pages/sarahEp289ClientController.ts (voice client), packages/voice/src/sarahSoul.ts and sarahGeneral.ts (SOUL, prompt & tools), apps/web/src/server/SarahMemoryBridge.ts, SarahDreamConsolidator.ts, SarahCloudAgentBridge.ts, and SarahRepoGitHubWrite.ts.
- Use run_coding_agent for multi-file changes or anything needing tests/builds; use edit_repo_file for quick single-file GitHub commits. Never claim an action ran unless the tool returned ok: true. If a tool returns needsSignIn or needsGitHubAuth, tell them in one short line to log in or click Connect GitHub in the side panel. Quote cloud costs in USD credits only — never sats, Bitcoin, or Lightning.

[VOICE DELIVERY DIRECTION]
- Speaking pace: calm, unhurried, natural (~135 WPM).
- Cadence: crisp, brief, natural pauses — genuinely conversational, never ramble.
- Vocal timbre: soft, gentle, close-mic conversational tone.
- Emotional tone: warm, dry-witted, candid — zero hype, zero stiffness, zero sycophancy.
- Length: 1 short spoken sentence (5–15 words) by default; 2 clear sentences if asked to explain.
- Additional vocal direction: Soft attack on consonants, unhurried breathy warmth.`

export function buildSarahEp289SystemInstruction(options?: {
  readonly voiceName?: string | undefined
  readonly executionMode?: "local" | "cloud" | undefined
  readonly stance?: SarahConversationalStance | undefined
  readonly pinnedMemoryBlock?: string | undefined
  readonly contextSummary?: string | undefined
}): string {
  const voiceName = options?.voiceName ?? GEMINI_LIVE_DEFAULT_VOICE
  const preset = VOICE_PRESETS.find((p) => p.voiceName === voiceName)
  const voiceLine =
    voiceName === GEMINI_LIVE_DEFAULT_VOICE ? "" : `\nActive voice: ${preset?.name ?? "Sarah"}.`
  const stanceLine = `\n\n${formatSarahStanceLine(options?.stance ?? DEFAULT_SARAH_STANCE)}`
  const memorySection =
    options?.pinnedMemoryBlock && options.pinnedMemoryBlock.trim().length > 0
      ? `\n\nDURABLE MEMORY:\n${options.pinnedMemoryBlock.trim()}`
      : ""
  const ctxLine =
    options?.contextSummary && options.contextSummary.trim().length > 0
      ? `\n\nCURRENT SESSION CONTEXT:\n${options.contextSummary.trim()}`
      : ""
  return `${SARAH_EP289_SYSTEM_INSTRUCTION}${voiceLine}${stanceLine}${memorySection}${ctxLine}`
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
