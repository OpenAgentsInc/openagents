// Firm reason: 6 (Approved packages/ TypeScript Effect v4 workspace — Agent Q Fast-Path starter built-in R0 & R1 rule catalog, #14448/#14449)
/**
 * Built-In Starter Rule Catalog (`packages/agent/src/q/fastpath/builtinRules.ts`,
 * `FAST_PATH_RESPONSE_SPEC.md` §8.1 & §8.2).
 *
 * Every rule carries embedded executable `examples.positive` and `examples.negative`
 * verified by `verifyFastPathRuleSet()`.
 */
import type { QFastPathRule } from "@openagentsinc/shared/agent-q-fastpath.ts"

export const BUILTIN_FASTPATH_RULES: ReadonlyArray<QFastPathRule> = [
  // ── Tier R0: Deterministic Canned / Reflex (< 5 ms) ──────────────────────
  {
    id: "builtin.phatic.presence",
    version: 1,
    description: "Instant reply for phatic presence & readiness checks with typo tolerance",
    tier: "reflex_canned",
    mode: "active",
    priority: 100,
    source: "builtin",
    pinned: true,
    preconditions: {
      maxChars: 80,
      maxWords: 10,
      turnScope: "any_turn",
      allowWhenActiveSubgoals: true,
      allowWhenTainted: true
    },
    matcher: {
      kind: "anchored_slots",
      slots: [
        { anyOf: ["hi", "hey", "hello", "yo", "q", "agent q", "hi q", "hey q"], optional: true },
        { anyOf: ["are", "is"], optional: true },
        { anyOf: ["you", "anyone", "anybody", "agent q", "q"], optional: true },
        { anyOf: ["still"], optional: true },
        {
          anyOf: [
            "there",
            "here",
            "awake",
            "online",
            "ready",
            "ready to roll",
            "alive",
            "working",
            "up",
            "home",
            "around"
          ]
        },
        { anyOf: ["yet", "now", "today"], optional: true }
      ]
    },
    lookup: {
      providerId: "none",
      timeoutMs: 0,
      fallbackBehavior: "render_without_lookup"
    },
    render: {
      variants: [
        "Yeah, I'm ready — let's go.",
        "Here and ready. What are we working on?",
        "Ready when you are. What's up?",
        "Yep, right here. Point me at it."
      ],
      rotation: "deterministic_cycle"
    },
    postReplyHint: "prewarm_snapshot_a",
    examples: {
      positive: [
        "hi are you tehre",
        "you there?",
        "hey are you ready",
        "are you awake?",
        "u there",
        "hello are you online"
      ],
      negative: [
        "hi are you there? fix the failing test in parser.ts",
        "are you ready to refactor auth.ts?",
        "hey are you there can you run pnpm test"
      ]
    }
  },
  {
    id: "builtin.phatic.ping",
    version: 1,
    description: "Instant reply for ping / liveness checks",
    tier: "reflex_canned",
    mode: "active",
    priority: 98,
    source: "builtin",
    pinned: true,
    preconditions: {
      maxChars: 40,
      maxWords: 4,
      turnScope: "any_turn",
      allowWhenActiveSubgoals: true,
      allowWhenTainted: true,
      whitelistedActionVerbs: ["test", "check"]
    },
    matcher: {
      kind: "exact_phrases",
      phrases: [
        "ping",
        "ping q",
        "ping agent q",
        "hello?",
        "testing",
        "test 123",
        "mic check",
        "check 1 2",
        "echo"
      ],
      allowTypoTolerance: false
    },
    lookup: {
      providerId: "none",
      timeoutMs: 0,
      fallbackBehavior: "render_without_lookup"
    },
    render: {
      variants: [
        "Pong — ready to go.",
        "Here and ready. What are we working on?"
      ],
      rotation: "deterministic_cycle"
    },
    postReplyHint: "prewarm_snapshot_a",
    examples: {
      positive: ["ping", "ping q", "testing"],
      negative: ["ping 100.74.238.61", "run test", "testing parser.ts"]
    }
  },
  {
    id: "builtin.phatic.greeting",
    version: 1,
    description: "Instant reply for standalone greetings and 'hey how are you'",
    tier: "reflex_canned",
    mode: "active",
    priority: 95,
    source: "builtin",
    pinned: true,
    preconditions: {
      maxChars: 72,
      maxWords: 10,
      turnScope: "idle_session_only",
      allowWhenActiveSubgoals: false,
      allowWhenTainted: true,
      whitelistedActionVerbs: ["how"]
    },
    matcher: {
      kind: "anchored_slots",
      slots: [
        {
          anyOf: [
            "hi",
            "hey",
            "hello",
            "yo",
            "good morning",
            "good afternoon",
            "good evening",
            "morning",
            "whats up",
            "what is up",
            "how are you",
            "how is it going",
            "how are you doing"
          ]
        },
        { anyOf: ["q", "agent q", "there", "man", "buddy"], optional: true },
        {
          anyOf: [
            "how are you",
            "how are you doing",
            "how is it going",
            "whats up",
            "what is up",
            "ready to go"
          ],
          optional: true
        },
        { anyOf: ["today", "doing"], optional: true }
      ]
    },
    lookup: {
      providerId: "none",
      timeoutMs: 0,
      fallbackBehavior: "render_without_lookup"
    },
    render: {
      variants: [
        "Yeah, I'm ready — let's go.",
        "Hey — ready to go. What are we building?",
        "Doing great, ready when you are. What's up?",
        "All set here. What are we working on?"
      ],
      rotation: "deterministic_cycle"
    },
    postReplyHint: "prewarm_snapshot_a",
    examples: {
      positive: [
        "hi",
        "heyyy",
        "hello",
        "hey how are you",
        "good morning",
        "sup",
        "how's it going?"
      ],
      negative: [
        "hey how are you, can you fix the login bug?",
        "good morning, please review my diff",
        "how does Snapshot B caching work?"
      ]
    }
  },
  {
    id: "builtin.phatic.thanks",
    version: 1,
    description: "Instant reply for standalone gratitude / wrap-up",
    tier: "reflex_canned",
    mode: "active",
    priority: 90,
    source: "builtin",
    pinned: true,
    preconditions: {
      maxChars: 60,
      maxWords: 7,
      turnScope: "idle_session_only",
      allowWhenActiveSubgoals: false,
      allowWhenTainted: true
    },
    matcher: {
      kind: "anchored_slots",
      slots: [
        { anyOf: ["awesome", "great", "perfect", "cool", "nice", "sweet", "got it", "ok"], optional: true },
        { anyOf: ["thanks", "thank you", "appreciate it", "much appreciated", "cheers"] },
        { anyOf: ["a lot", "a ton", "so much", "very much", "q", "agent q", "again", "man"], optional: true }
      ]
    },
    lookup: {
      providerId: "none",
      timeoutMs: 0,
      fallbackBehavior: "render_without_lookup"
    },
    render: {
      variants: [
        "Anytime. Let me know what's next.",
        "You got it. Ready whenever you need me."
      ],
      rotation: "deterministic_cycle"
    },
    postReplyHint: "none",
    examples: {
      positive: ["thanks", "thank you", "thx", "awesome thanks", "appreciate it"],
      negative: ["thanks, now refactor tokenStore.ts", "thanks, can you push to main?"]
    }
  },
  {
    id: "builtin.phatic.ack_idle",
    version: 1,
    description: "Instant reply for idle acknowledgments (strictly blocked during active subgoals)",
    tier: "reflex_canned",
    mode: "active",
    priority: 85,
    source: "builtin",
    pinned: true,
    preconditions: {
      maxChars: 40,
      maxWords: 5,
      turnScope: "idle_session_only",
      allowWhenActiveSubgoals: false,
      allowWhenTainted: true
    },
    matcher: {
      kind: "exact_phrases",
      phrases: [
        "cool",
        "ok cool",
        "nice",
        "great",
        "got it",
        "sounds good",
        "all good",
        "all set",
        "awesome"
      ],
      allowTypoTolerance: false
    },
    lookup: {
      providerId: "none",
      timeoutMs: 0,
      fallbackBehavior: "render_without_lookup"
    },
    render: {
      variants: [
        "Sounds good — here whenever you need me.",
        "Got it. Just say the word when you're ready for the next thing."
      ],
      rotation: "deterministic_cycle"
    },
    postReplyHint: "none",
    examples: {
      positive: ["cool", "sounds good", "got it"],
      negative: ["cool, now write the unit test", "sounds good, go ahead and commit"]
    }
  },
  {
    id: "builtin.phatic.identity",
    version: 2,
    description: "Instant Agent Q identity reply (<5ms reflex)",
    tier: "reflex_canned",
    mode: "active",
    priority: 84,
    source: "builtin",
    pinned: true,
    preconditions: {
      maxChars: 60,
      maxWords: 8,
      turnScope: "any_turn",
      allowWhenActiveSubgoals: true,
      allowWhenTainted: true
    },
    matcher: {
      kind: "anchored_slots",
      slots: [
        { anyOf: ["who", "what"] },
        { anyOf: ["are", "is"] },
        { anyOf: ["you", "this", "your name"] }
      ]
    },
    lookup: {
      providerId: "none",
      timeoutMs: 0,
      fallbackBehavior: "render_without_lookup"
    },
    render: {
      variants: [
        "I'm **Agent Q** — your local-first coding agent ($0.00). What can we tackle?"
      ],
      rotation: "first"
    },
    postReplyHint: "prewarm_snapshot_a",
    examples: {
      positive: ["who are you?", "what are you", "who is this?", "what is your name"],
      negative: ["what is this error in OpenAgentsEngine.ts?", "who authored commit abc123?"]
    }
  },

  // ── Tier R1: Deterministic Read-Only Lookups (< 50–150 ms) ───────────────
  {
    id: "builtin.lookup.model_and_host",
    version: 1,
    description: "Instant lookup of active Agent Q model, GPU, inference host, and execution host",
    tier: "lookup_template",
    mode: "active",
    priority: 82,
    source: "builtin",
    pinned: true,
    preconditions: {
      maxChars: 96,
      maxWords: 12,
      turnScope: "any_turn",
      allowWhenActiveSubgoals: true,
      allowWhenTainted: true,
      whitelistedActionVerbs: ["check", "show"]
    },
    matcher: {
      kind: "intent_bag",
      allOfGroups: [
        ["model", "gpu", "inference", "locally", "local", "host", "remote"],
        ["what", "which", "where", "are", "is", "show", "check"]
      ],
      allowedExtraWords: [
        "you",
        "we",
        "i",
        "am",
        "using",
        "running",
        "talking",
        "to",
        "on",
        "now",
        "right",
        "currently",
        "active",
        "host",
        "box",
        "hardware",
        "or",
        "remote",
        "locally",
        "local",
        "the",
        "this",
        "chat",
        "is",
        "are"
      ],
      maxWords: 10
    },
    lookup: {
      providerId: "split_routing_status",
      timeoutMs: 80,
      fallbackBehavior: "fallthrough_llm"
    },
    render: {
      variants: [
        "Running **Agent Q** (`{{modelId}}`) on **{{inferenceHostLabel}}** ({{backend}} · {{gpuName}} · {{transportLabel}} · $0.00). Tools run on **{{executionHostLabel}}** (`{{cwdBasename}}`)."
      ],
      rotation: "first"
    },
    postReplyHint: "prewarm_snapshot_a",
    examples: {
      positive: [
        "what model are you using?",
        "which gpu are you on?",
        "where is inference running?",
        "are you running locally?"
      ],
      negative: [
        "change my model to claude",
        "switch inference host to coderos-4080",
        "benchmark this GPU model on TB 4.1"
      ]
    }
  },
  {
    id: "builtin.lookup.git_branch",
    version: 1,
    description: "Instant read-only git branch & working tree summary",
    tier: "lookup_template",
    mode: "active",
    priority: 80,
    source: "builtin",
    pinned: true,
    preconditions: {
      maxChars: 96,
      maxWords: 12,
      turnScope: "any_turn",
      allowWhenActiveSubgoals: true,
      allowWhenTainted: true,
      whitelistedActionVerbs: ["check", "show"]
    },
    matcher: {
      kind: "intent_bag",
      allOfGroups: [
        ["branch", "main"],
        ["what", "which", "are", "am", "is", "show", "check", "current", "git", "checked"]
      ],
      allowedExtraWords: [
        "i",
        "we",
        "my",
        "our",
        "is",
        "on",
        "in",
        "out",
        "checked",
        "the",
        "this",
        "repo",
        "now",
        "branch",
        "main",
        "git"
      ],
      maxWords: 10
    },
    lookup: {
      providerId: "git_readonly",
      timeoutMs: 150,
      fallbackBehavior: "fallthrough_llm"
    },
    render: {
      variants: [
        "You're on `{{branch}}` in `{{repoName}}` (`{{headShort}}`, {{dirtySummary}})."
      ],
      rotation: "first"
    },
    postReplyHint: "prewarm_snapshot_a",
    examples: {
      positive: ["what branch am i on?", "which git branch?", "are we on main?", "current branch"],
      negative: [
        "create a new git branch called feat/x",
        "switch to branch main",
        "rebase this branch onto origin/main"
      ]
    }
  },
  {
    id: "builtin.lookup.git_status",
    version: 1,
    description: "Instant read-only git working-tree status lookup",
    tier: "lookup_template",
    mode: "active",
    priority: 79,
    source: "builtin",
    pinned: true,
    preconditions: {
      maxChars: 96,
      maxWords: 12,
      turnScope: "any_turn",
      allowWhenActiveSubgoals: true,
      allowWhenTainted: true,
      whitelistedActionVerbs: ["check", "show", "clean"]
    },
    matcher: {
      kind: "intent_bag",
      allOfGroups: [
        ["status", "uncommitted", "changes", "dirty", "changed", "modified", "clean"],
        ["git", "any", "tree", "files", "uncommitted", "working", "dirty", "modified", "repo", "changes"]
      ],
      allowedExtraWords: [
        "what",
        "are",
        "is",
        "there",
        "the",
        "my",
        "our",
        "clean",
        "show",
        "check",
        "here",
        "in",
        "this",
        "repo",
        "have",
        "we",
        "i",
        "got"
      ],
      maxWords: 10
    },
    lookup: {
      providerId: "git_readonly",
      timeoutMs: 150,
      fallbackBehavior: "fallthrough_llm"
    },
    render: {
      variants: [
        "Branch `{{branch}}` — {{stagedCount}} staged, {{modifiedCount}} modified, {{untrackedCount}} untracked:\n{{compactFileList}}"
      ],
      rotation: "first"
    },
    postReplyHint: "prewarm_snapshot_a",
    examples: {
      positive: [
        "git status",
        "any uncommitted changes?",
        "is the working tree clean?",
        "what files changed?"
      ],
      negative: [
        "commit my uncommitted changes",
        "revert the modified files",
        "show me the git diff of auth.ts"
      ]
    }
  },
  {
    id: "builtin.lookup.git_last_commit",
    version: 1,
    description: "Instant read-only lookup of HEAD commit on current branch",
    tier: "lookup_template",
    mode: "active",
    priority: 78,
    source: "builtin",
    pinned: true,
    preconditions: {
      maxChars: 96,
      maxWords: 10,
      turnScope: "any_turn",
      allowWhenActiveSubgoals: true,
      allowWhenTainted: true,
      whitelistedActionVerbs: ["check", "show", "commit"]
    },
    matcher: {
      kind: "intent_bag",
      allOfGroups: [
        ["commit", "head"],
        ["last", "latest", "recent", "git", "head"]
      ],
      allowedExtraWords: [
        "what",
        "show",
        "check",
        "is",
        "was",
        "the",
        "our",
        "my",
        "most",
        "here"
      ],
      maxWords: 10
    },
    lookup: {
      providerId: "git_readonly",
      timeoutMs: 100,
      fallbackBehavior: "fallthrough_llm"
    },
    render: {
      variants: [
        "Latest commit on `{{branch}}`: `{{headShort}}` — {{headSubject}} ({{headRelativeTime}})."
      ],
      rotation: "first"
    },
    postReplyHint: "none",
    examples: {
      positive: ["what was the last commit?", "latest commit?", "git head"],
      negative: ["commit these changes", "amend the last commit", "revert the latest commit"]
    }
  },
  {
    id: "builtin.lookup.cwd_and_repo",
    version: 1,
    description: "Instant read-only lookup of active workspace folder, repo, and top-level entries",
    tier: "lookup_template",
    mode: "active",
    priority: 76,
    source: "builtin",
    pinned: true,
    preconditions: {
      maxChars: 96,
      maxWords: 10,
      turnScope: "any_turn",
      allowWhenActiveSubgoals: true,
      allowWhenTainted: true,
      whitelistedActionVerbs: ["check", "show"]
    },
    matcher: {
      kind: "intent_bag",
      allOfGroups: [
        ["pwd", "folder", "directory", "cwd", "repo", "repository", "workspace"],
        ["pwd", "what", "which", "where", "show", "check", "my", "our", "current"]
      ],
      allowedExtraWords: ["am", "are", "is", "i", "we", "in", "the", "this", "working"],
      maxWords: 10
    },
    lookup: {
      providerId: "workspace_stat",
      timeoutMs: 100,
      fallbackBehavior: "fallthrough_llm"
    },
    render: {
      variants: [
        "Working in `{{cwd}}` (`{{repoName}}` · branch `{{branch}}` · {{dirtySummary}})."
      ],
      rotation: "first"
    },
    postReplyHint: "prewarm_snapshot_a",
    examples: {
      positive: ["what folder am i in?", "what's my cwd?", "which repo are we in?", "current workspace"],
      negative: ["create a folder named tmp", "search this repo for fastpath"]
    }
  },
  {
    id: "builtin.lookup.delegates",
    version: 1,
    description: "Instant read-only lookup of Antigravity and Claude Code external delegate readiness",
    tier: "lookup_template",
    mode: "active",
    priority: 74,
    source: "builtin",
    pinned: true,
    preconditions: {
      maxChars: 100,
      maxWords: 12,
      turnScope: "any_turn",
      allowWhenActiveSubgoals: true,
      allowWhenTainted: true,
      whitelistedActionVerbs: ["check", "show", "delegate"]
    },
    matcher: {
      kind: "intent_bag",
      allOfGroups: [
        ["antigravity", "agy", "claude", "delegates", "delegate"],
        ["connected", "ready", "status", "installed", "available", "enabled", "configured"]
      ],
      allowedExtraWords: ["are", "is", "which", "what", "or", "and", "external", "my", "check", "show"],
      maxWords: 10
    },
    lookup: {
      providerId: "delegates_status",
      timeoutMs: 50,
      fallbackBehavior: "fallthrough_llm"
    },
    render: {
      variants: [
        "External delegates: **Antigravity** ({{agyStatus}}), **Claude Code** ({{claudeStatus}}). Use `/agy` or `/claude` to dispatch."
      ],
      rotation: "first"
    },
    postReplyHint: "none",
    examples: {
      positive: [
        "are antigravity or claude connected?",
        "which delegates are ready?",
        "is agy ready?"
      ],
      negative: [
        "delegate this refactor to antigravity",
        "ask claude to fix auth.ts"
      ]
    }
  },
  {
    id: "builtin.lookup.session_goal",
    version: 1,
    description: "Instant read-only lookup of active QSymbolicStateLedger goal and subgoal progress",
    tier: "lookup_template",
    mode: "active",
    priority: 72,
    source: "builtin",
    pinned: true,
    preconditions: {
      maxChars: 96,
      maxWords: 10,
      turnScope: "any_turn",
      allowWhenActiveSubgoals: true,
      allowWhenTainted: true
    },
    matcher: {
      kind: "intent_bag",
      allOfGroups: [
        ["goal", "working", "recap"],
        ["what", "our", "the", "we", "active", "current", "where"]
      ],
      allowedExtraWords: ["is", "are", "were", "on", "just", "currently", "task", "where", "session", "recap"],
      maxWords: 10
    },
    lookup: {
      providerId: "ledger_readonly",
      timeoutMs: 40,
      fallbackBehavior: "fallthrough_llm"
    },
    render: {
      variants: [
        "Current goal: {{goalSummary}} · Subgoals verified: {{lockedCount}}/{{totalCount}}."
      ],
      rotation: "first"
    },
    postReplyHint: "none",
    examples: {
      positive: ["what were we working on?", "what's our current goal?", "recap where we are"],
      negative: ["continue working on the auth refactor", "plan our next goal for Q8"]
    }
  },
  {
    id: "builtin.lookup.credits_usd",
    version: 1,
    description: "Instant read-only USD credits balance lookup (strictly USD, zero crypto/sats)",
    tier: "lookup_template",
    mode: "active",
    priority: 70,
    source: "builtin",
    pinned: true,
    preconditions: {
      maxChars: 80,
      maxWords: 10,
      turnScope: "any_turn",
      allowWhenActiveSubgoals: true,
      allowWhenTainted: true,
      whitelistedActionVerbs: ["how", "check", "show"]
    },
    matcher: {
      kind: "intent_bag",
      allOfGroups: [
        ["credit", "credits", "balance"]
      ],
      allowedExtraWords: ["how", "much", "many", "do", "i", "we", "have", "what", "is", "my", "check", "show", "left"],
      maxWords: 9
    },
    lookup: {
      providerId: "credits_usd",
      timeoutMs: 40,
      fallbackBehavior: "fallthrough_llm"
    },
    render: {
      variants: [
        "Local Agent Q runs at **$0.00**. Hosted credit balance: **{{creditsUsdFormatted}}**."
      ],
      rotation: "first"
    },
    postReplyHint: "none",
    examples: {
      positive: ["how much credit do i have?", "what's my balance?", "credits?"],
      negative: ["add credits to my account", "explain credit billing in runtime/pay"]
    }
  },
  {
    id: "builtin.lookup.time_date",
    version: 1,
    description: "Instant local OS clock time/date lookup",
    tier: "lookup_template",
    mode: "active",
    priority: 68,
    source: "builtin",
    pinned: true,
    preconditions: {
      maxChars: 64,
      maxWords: 8,
      turnScope: "any_turn",
      allowWhenActiveSubgoals: true,
      allowWhenTainted: true
    },
    matcher: {
      kind: "intent_bag",
      allOfGroups: [
        ["time", "date", "day"],
        ["what", "current", "today", "now"]
      ],
      allowedExtraWords: ["is", "it", "the", "right", "today", "now"],
      maxWords: 8
    },
    lookup: {
      providerId: "runtime_state",
      timeoutMs: 25,
      fallbackBehavior: "fallthrough_llm"
    },
    render: {
      variants: [
        "It's **{{localTimeFormatted}}** on **{{localDateFormatted}}** ({{localTimeZone}})."
      ],
      rotation: "first"
    },
    postReplyHint: "none",
    examples: {
      positive: ["what time is it?", "what's today's date?", "what is the current time"],
      negative: ["fix the timezone bug in date.ts", "profile execution time of build.sh"]
    }
  }
]
