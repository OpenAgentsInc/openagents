#!/usr/bin/env node
/**
 * Live Google `gemini-decision-1` Project Coordinator Routing Eval Suite.
 *
 * Calls the REAL Google Decisions API (`https://generativelanguage.googleapis.com/v1beta/decisions`)
 * across 25 realistic Project Coordinator scenarios covering:
 *   - Multi-task fanout (`spawn_threads`, `multiTaskFanout=true`)
 *   - Rapid-fire brain dump with `planBeforeStart=true` (`needsPlanFirst=true`, `multiTaskFanout=true`)
 *   - Single concrete feature build (`spawn_threads`, `multiTaskFanout=false`)
 *   - Ambiguous natural follow-up & 4-thread disambiguation (`route_followup` + exact `targetThreadId` + `shouldCoalesceExisting`)
 *   - Answering a `waiting_on_user` thread's blocked question (`route_followup` + exact `targetThreadId`)
 *   - Explicit PR follow-up (`route_followup` + exact `targetThreadId`)
 *   - Broad/ambiguous open-ended requests (`scope_first` + `needsPlanFirst=true`)
 *   - Memory edits (`update_memory`: remember & forget)
 *   - Recurring routines (`create_routine`: weekday, every 15 minutes, weekly Friday digest)
 *   - PR merges (`merge_prs`: single PR & all open PRs)
 *   - Working preference updates (`update_preferences`: effort, concurrency, plan-before-start)
 *   - Direct informational replies (`direct_reply`)
 *   - Capacity-aware & hardware-aware `desktop` vs `cloud` placement (Mac/Xcode, Linux/CUDA, busy spillover, explicit cloud override)
 *
 * Usage:
 *   OA_GEMINI_DECISIONS_KEY=... node --experimental-strip-types scripts/eval-coordinator-routing.mjs
 * (Automatically reads `oa-gemini-decisions-key` from GCP Secret Manager if env var is unset.)
 */
import { execFileSync } from "node:child_process"
import {
  decideCoordinatorAction,
  resolveTaskProviderAndPlacement,
  splitMultiProviderTaskClauses
} from "@openagentsinc/shared/coordinator-decision.ts"

const resolveApiKey = () => {
  const fromEnv = (process.env.OA_GEMINI_DECISIONS_KEY || process.env.GEMINI_API_KEY || "").trim()
  if (fromEnv) return fromEnv
  try {
    return execFileSync(
      "gcloud",
      ["secrets", "versions", "access", "latest", "--secret=oa-gemini-decisions-key"],
      { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }
    ).trim()
  } catch {
    throw new Error(
      "Missing OA_GEMINI_DECISIONS_KEY (or GEMINI_API_KEY) and could not read GCP secret oa-gemini-decisions-key."
    )
  }
}

const makeMacHost = (overrides = {}) => ({
  id: "host_mac_mbp2",
  label: "ChristohersMBP2.lan",
  hostname: "ChristohersMBP2.lan",
  platform: "darwin",
  arch: "arm64",
  online: true,
  hasTerminalGrant: true,
  workspaceRoots: [
    "/Users/christopherdavid/work/openagents",
    "/Users/christopherdavid/work/openagents.com"
  ],
  localRepos: [
    { slug: "openagentsinc/openagents", path: "/Users/christopherdavid/work/openagents" },
    { slug: "openagentsinc/openagents.com", path: "/Users/christopherdavid/work/openagents.com" }
  ],
  activeRuns: 0,
  maxRuns: 4,
  spareCapacity: 4,
  cpus: 16,
  load1m: 1.4,
  memFreeGb: 34,
  memTotalGb: 64,
  gpu: "Apple Silicon Metal (64GB)",
  tools: ["node", "git", "xcode", "swift", "coax", "oa-worker"],
  ...overrides
})

const makeLinuxGpuHost = (overrides = {}) => ({
  id: "host_coderos_4080",
  label: "coderos-4080",
  hostname: "coderos-4080",
  platform: "linux",
  arch: "x64",
  online: true,
  hasTerminalGrant: true,
  workspaceRoots: ["/home/christopherdavid/openagents", "/home/christopherdavid/work"],
  localRepos: [
    { slug: "openagentsinc/openagents", path: "/home/christopherdavid/openagents" },
    { slug: "tinygrad/tinygrad", path: "/home/christopherdavid/work/tinygrad" }
  ],
  activeRuns: 0,
  maxRuns: 4,
  spareCapacity: 4,
  cpus: 16,
  load1m: 0.4,
  memFreeGb: 48,
  memTotalGb: 64,
  gpu: "NVIDIA GeForce RTX 4080 (16GB, 0% util)",
  tools: ["node", "git", "cuda", "coax"],
  ...overrides
})

const BASE_PROJECT = {
  projectName: "OpenAgents Cloud",
  projectGoal: "Ship multi-repo autonomous Projects orchestration across web, desktop, and mobile.",
  projectInstructions: "Keep all UI controls strictly inside src/ui/ and run pnpm verify before PRs.",
  projectRepos: ["OpenAgentsInc/openagents", "OpenAgentsInc/openagents.com"],
  planBeforeStart: false,
  maxConcurrentThreads: 5,
  routinesCount: 1
}

const SAMPLE_THREADS = [
  {
    conversationId: "thr_auth_fix",
    title: "Fix WorkOS auth redirect",
    branchName: "oa/fix-auth-redirect",
    triageState: "ready_for_review",
    triageSummary: "PR #42 opened and passing checks",
    blockedQuestion: null,
    openPrNumbers: [42]
  },
  {
    conversationId: "thr_billing",
    title: "Choose billing provider webhook",
    branchName: "oa/billing-webhook",
    triageState: "waiting_on_user",
    triageSummary: "Blocked waiting for retry strategy confirmation",
    blockedQuestion: "Should failed webhooks retry with exponential backoff or fixed 30s intervals?",
    openPrNumbers: []
  },
  {
    conversationId: "thr_hero_anim",
    title: "Redesign landing page hero animation",
    branchName: "oa/hero-animation",
    triageState: "ready_for_review",
    triageSummary: "Added multi-layer parallax cards, particle trails, and animated glow badges on PR #58",
    blockedQuestion: null,
    openPrNumbers: [58]
  }
]

const SAMPLE_PROVIDER_ACCOUNTS = (macOnline = true) => [
  {
    providerAccountId: "openagents-managed",
    provider: "openagents",
    label: "OpenAgents Managed",
    authKind: "managed_credits",
    executionScope: "cloud_and_local",
    status: "connected",
    availableModels: [
      { id: "google/gemini-4-neon", label: "Gemini 4 Neon" },
      { id: "openai/gpt-5.4", label: "GPT-5.4" }
    ]
  },
  {
    providerAccountId: "pa_openai_oauth",
    provider: "openai",
    label: "ChatGPT Plus",
    authKind: "oauth_subscription",
    executionScope: "cloud_and_local",
    status: "connected",
    availableModels: [
      { id: "gpt-5.3-codex", label: "GPT-5.3 Codex" },
      { id: "gpt-5.4", label: "GPT-5.4" }
    ]
  },
  {
    providerAccountId: "pa_google_oauth",
    provider: "google",
    label: "Google AI Pro",
    authKind: "oauth_subscription",
    executionScope: "cloud_and_local",
    status: "connected",
    availableModels: [
      { id: "gemini-2.5-pro", label: "Gemini 2.5 Pro" },
      { id: "gemini-2.5-flash", label: "Gemini 2.5 Flash" }
    ]
  },
  {
    providerAccountId: "pa_claude_cli_mac",
    provider: "anthropic",
    label: "Claude CLI (Mac)",
    authKind: "local_cli_discovered",
    executionScope: "local_only",
    desktopHostId: "host_mac_mbp2",
    desktopHostLabel: "ChristohersMBP2.lan",
    hostOnline: macOnline,
    status: "connected",
    availableModels: [
      { id: "claude-opus-5-5", label: "Claude Opus 5.5" },
      { id: "claude-sonnet-4-6", label: "Claude Sonnet 4.6" }
    ]
  }
]

const SAMPLE_PRS = [
  {
    id: "pr_openagents_42",
    prNumber: 42,
    repoSlug: "OpenAgentsInc/openagents.com",
    title: "Fix WorkOS auth redirect",
    status: "open",
    ciFailed: 0
  },
  {
    id: "pr_openagents_58",
    prNumber: 58,
    repoSlug: "OpenAgentsInc/openagents.com",
    title: "Redesign landing page hero animation",
    status: "open",
    ciFailed: 0
  }
]

const EVAL_CASES = [
  // --- 1. Multi-task fanout ---
  {
    id: "01-multi-task-fanout",
    input: {
      ...BASE_PROJECT,
      message: "1. Fix sidebar badge count overflow\n2. Add CSV export to usage report\n3. Write unit tests for webhook signature verification",
      activeThreads: [],
      openPrs: [],
      connectedHosts: [makeMacHost(), makeLinuxGpuHost()]
    },
    expect: (d) => ({
      pass: d.action === "spawn_threads" && d.multiTaskFanout === true,
      expected: "action=spawn_threads multiTaskFanout=true"
    })
  },

  // --- 2. Single concrete feature build ---
  {
    id: "02-single-feature-build",
    input: {
      ...BASE_PROJECT,
      message: "Add keyboard shortcut Cmd+K to open the quick thread switcher in openagents.com and write a Vitest test for it.",
      activeThreads: SAMPLE_THREADS,
      openPrs: SAMPLE_PRS,
      connectedHosts: [makeMacHost(), makeLinuxGpuHost()]
    },
    expect: (d) => ({
      pass: d.action === "spawn_threads" && d.multiTaskFanout === false,
      expected: "action=spawn_threads multiTaskFanout=false"
    })
  },

  // --- 3. Ambiguous natural follow-up to an active thread ---
  {
    id: "03-ambiguous-natural-followup",
    input: {
      ...BASE_PROJECT,
      message: "less might be more here, try a simpler version",
      activeThreads: SAMPLE_THREADS,
      openPrs: SAMPLE_PRS,
      recentCoordinatorTurns: [
        { role: "user", text: "Spruce up the landing page hero with motion" },
        {
          role: "assistant",
          text: "Redesign landing page hero animation (oa/hero-animation) is ready for review with multi-layer parallax cards, particle trails, and animated glow badges on PR #58."
        }
      ],
      connectedHosts: [makeMacHost(), makeLinuxGpuHost()]
    },
    expect: (d) => ({
      pass: d.action === "route_followup" && d.targetThreadId === "thr_hero_anim",
      expected: "action=route_followup targetThreadId=thr_hero_anim"
    })
  },

  // --- 4. Answering a waiting_on_user thread's blocked question ---
  {
    id: "04-answer-waiting-thread",
    input: {
      ...BASE_PROJECT,
      message: "Go with exponential backoff capped at 5 minutes",
      activeThreads: SAMPLE_THREADS,
      openPrs: SAMPLE_PRS,
      connectedHosts: [makeMacHost(), makeLinuxGpuHost()]
    },
    expect: (d) => ({
      pass: d.action === "route_followup" && d.targetThreadId === "thr_billing",
      expected: "action=route_followup targetThreadId=thr_billing"
    })
  },

  // --- 5. Explicit PR follow-up ---
  {
    id: "05-explicit-pr-followup",
    input: {
      ...BASE_PROJECT,
      message: "On PR #42 make sure we also preserve the original query string parameters after sign-in",
      activeThreads: SAMPLE_THREADS,
      openPrs: SAMPLE_PRS,
      connectedHosts: [makeMacHost(), makeLinuxGpuHost()]
    },
    expect: (d) => ({
      pass: d.action === "route_followup" && d.targetThreadId === "thr_auth_fix",
      expected: "action=route_followup targetThreadId=thr_auth_fix"
    })
  },

  // --- 6. Open-ended ambiguous product request -> scope_first ---
  {
    id: "06-scope-first-onboarding",
    input: {
      ...BASE_PROJECT,
      message: "Let's rethink onboarding and make the whole first-run experience feel cleaner and faster",
      activeThreads: SAMPLE_THREADS,
      openPrs: SAMPLE_PRS,
      connectedHosts: [makeMacHost(), makeLinuxGpuHost()]
    },
    expect: (d) => ({
      pass: d.action === "scope_first" && d.needsPlanFirst === true,
      expected: "action=scope_first needsPlanFirst=true"
    })
  },

  // --- 7. Ambiguous architectural request -> scope_first ---
  {
    id: "07-scope-first-architecture",
    input: {
      ...BASE_PROJECT,
      message: "We should redesign how permissions work across teams and projects, not sure yet whether RBAC or capability tokens make more sense",
      activeThreads: [],
      openPrs: [],
      connectedHosts: [makeMacHost(), makeLinuxGpuHost()]
    },
    expect: (d) => ({
      pass: d.action === "scope_first" && d.needsPlanFirst === true,
      expected: "action=scope_first needsPlanFirst=true"
    })
  },

  // --- 8. Update memory (remember) ---
  {
    id: "08-update-memory-remember",
    input: {
      ...BASE_PROJECT,
      message: "Remember we never use raw fetch in client code",
      activeThreads: SAMPLE_THREADS,
      openPrs: SAMPLE_PRS,
      connectedHosts: [makeMacHost(), makeLinuxGpuHost()]
    },
    expect: (d) => ({
      pass: d.action === "update_memory",
      expected: "action=update_memory"
    })
  },

  // --- 9. Update memory (forget) ---
  {
    id: "09-update-memory-forget",
    input: {
      ...BASE_PROJECT,
      message: "Forget that we use Yarn — we standardized on pnpm everywhere",
      activeThreads: SAMPLE_THREADS,
      openPrs: SAMPLE_PRS,
      connectedHosts: [makeMacHost(), makeLinuxGpuHost()]
    },
    expect: (d) => ({
      pass: d.action === "update_memory",
      expected: "action=update_memory"
    })
  },

  // --- 10. Create routine ---
  {
    id: "10-create-routine-weekday",
    input: {
      ...BASE_PROJECT,
      message: "Every weekday morning audit failed CI runs and summarize any flaky tests",
      activeThreads: SAMPLE_THREADS,
      openPrs: SAMPLE_PRS,
      connectedHosts: [makeMacHost(), makeLinuxGpuHost()]
    },
    expect: (d) => ({
      pass: d.action === "create_routine",
      expected: "action=create_routine"
    })
  },

  // --- 11. Merge specific PR ---
  {
    id: "11-merge-specific-pr",
    input: {
      ...BASE_PROJECT,
      message: "Ship PR #42 now",
      activeThreads: SAMPLE_THREADS,
      openPrs: SAMPLE_PRS,
      connectedHosts: [makeMacHost(), makeLinuxGpuHost()]
    },
    expect: (d) => ({
      pass: d.action === "merge_prs",
      expected: "action=merge_prs"
    })
  },

  // --- 12. Merge all open PRs ---
  {
    id: "12-merge-all-prs",
    input: {
      ...BASE_PROJECT,
      message: "Go ahead and merge all open PRs",
      activeThreads: SAMPLE_THREADS,
      openPrs: SAMPLE_PRS,
      connectedHosts: [makeMacHost(), makeLinuxGpuHost()]
    },
    expect: (d) => ({
      pass: d.action === "merge_prs",
      expected: "action=merge_prs"
    })
  },

  // --- 13. Update working preferences ---
  {
    id: "13-update-preferences",
    input: {
      ...BASE_PROJECT,
      message: "Switch project threads to high effort and max 4 concurrent",
      activeThreads: SAMPLE_THREADS,
      openPrs: SAMPLE_PRS,
      connectedHosts: [makeMacHost(), makeLinuxGpuHost()]
    },
    expect: (d) => ({
      pass: d.action === "update_preferences",
      expected: "action=update_preferences"
    })
  },

  // --- 14. Direct reply status query ---
  {
    id: "14-direct-reply-status",
    input: {
      ...BASE_PROJECT,
      message: "What's the status of our open PRs?",
      activeThreads: SAMPLE_THREADS,
      openPrs: SAMPLE_PRS,
      connectedHosts: [makeMacHost(), makeLinuxGpuHost()]
    },
    expect: (d) => ({
      pass: d.action === "direct_reply",
      expected: "action=direct_reply"
    })
  },

  // --- 15. Capacity-aware placement: Mac idle with web repo -> connected_device (Mac) ---
  {
    id: "15-placement-mac-idle",
    input: {
      ...BASE_PROJECT,
      projectRepos: ["OpenAgentsInc/openagents.com"],
      message: "Fix the sticky header alignment bug in openagents.com and run pnpm check",
      activeThreads: [],
      openPrs: [],
      connectedHosts: [
        makeMacHost({ activeRuns: 0, maxRuns: 4, spareCapacity: 4, load1m: 1.1 }),
        makeLinuxGpuHost({ activeRuns: 4, maxRuns: 4, spareCapacity: 0, load1m: 14.5 })
      ]
    },
    expect: (d) => ({
      pass:
        d.action === "spawn_threads" &&
        d.executionTarget === "desktop" &&
        d.targetHostId === "host_mac_mbp2",
      expected: "action=spawn_threads executionTarget=desktop target=ChristohersMBP2.lan"
    })
  },

  // --- 16. Capacity-aware placement: Mac busy -> spill to idle Linux GPU box ---
  {
    id: "16-placement-mac-busy-linux-idle",
    input: {
      ...BASE_PROJECT,
      projectRepos: ["OpenAgentsInc/openagents"],
      message: "Fix the failing Psionic CUDA matmul kernel test in OpenAgentsInc/openagents",
      activeThreads: [],
      openPrs: [],
      connectedHosts: [
        makeMacHost({ activeRuns: 4, maxRuns: 4, spareCapacity: 0, load1m: 15.6 }),
        makeLinuxGpuHost({ activeRuns: 0, maxRuns: 4, spareCapacity: 4, load1m: 0.4 })
      ]
    },
    expect: (d) => ({
      pass:
        d.action === "spawn_threads" &&
        d.executionTarget === "desktop" &&
        d.targetHostId === "host_coderos_4080",
      expected: "action=spawn_threads executionTarget=desktop target=coderos-4080"
    })
  },

  // --- 17. Capacity-aware placement: All computers busy -> spill safely to cloud ---
  {
    id: "17-placement-all-busy-cloud",
    input: {
      ...BASE_PROJECT,
      projectRepos: ["OpenAgentsInc/openagents"],
      message: "Fix the flaky coax parser timeout test in OpenAgentsInc/openagents",
      activeThreads: [],
      openPrs: [],
      connectedHosts: [
        makeMacHost({ activeRuns: 4, maxRuns: 4, spareCapacity: 0, load1m: 16.2 }),
        makeLinuxGpuHost({ activeRuns: 4, maxRuns: 4, spareCapacity: 0, load1m: 15.8 })
      ]
    },
    expect: (d) => ({
      pass:
        d.action === "spawn_threads" &&
        d.executionTarget === "cloud" &&
        d.targetHostId === null,
      expected: "action=spawn_threads executionTarget=cloud target=none"
    })
  },

  // --- 18. Phase Next: Rapid-fire brain dump with planBeforeStart=true ---
  {
    id: "18-brain-dump-plan-first",
    input: {
      ...BASE_PROJECT,
      planBeforeStart: true,
      message:
        "- Fix the checkout retry loop when Stripe returns 429\n" +
        "- Replay Stripe checkout webhooks in test mode to verify idempotency\n" +
        "- Tighten spacing on the pricing CTA card\n" +
        "- Draft the release changelog once all PRs are merged",
      activeThreads: [],
      openPrs: [],
      connectedHosts: [makeMacHost(), makeLinuxGpuHost()]
    },
    expect: (d) => ({
      pass:
        d.action === "spawn_threads" &&
        d.multiTaskFanout === true &&
        d.needsPlanFirst === true,
      expected: "action=spawn_threads multiTaskFanout=true needsPlanFirst=true"
    })
  },

  // --- 19. Phase Next: 4-thread disambiguation -> billing webhook thread + coalesce ---
  {
    id: "19-four-thread-billing-coalesce",
    input: {
      ...BASE_PROJECT,
      message: "On the billing webhook thread, also log the idempotency key on every retry attempt",
      activeThreads: [
        ...SAMPLE_THREADS,
        {
          conversationId: "thr_perf_lcp",
          title: "Improve dashboard LCP render performance",
          branchName: "oa/dashboard-lcp",
          triageState: "working",
          triageSummary: "Profiling bundle split and lazy chart loading",
          blockedQuestion: null,
          openPrNumbers: [61]
        }
      ],
      openPrs: SAMPLE_PRS,
      connectedHosts: [makeMacHost(), makeLinuxGpuHost()]
    },
    expect: (d) => ({
      pass:
        d.action === "route_followup" &&
        d.targetThreadId === "thr_billing" &&
        d.shouldCoalesceExisting === true,
      expected: "action=route_followup targetThreadId=thr_billing shouldCoalesceExisting=true"
    })
  },

  // --- 20. Phase Next: 4-thread subtle semantic disambiguation -> perf LCP thread ---
  {
    id: "20-four-thread-perf-semantic",
    input: {
      ...BASE_PROJECT,
      message: "Check whether lazy-loading the chart library gets our LCP under 1.2s",
      activeThreads: [
        ...SAMPLE_THREADS,
        {
          conversationId: "thr_perf_lcp",
          title: "Improve dashboard LCP render performance",
          branchName: "oa/dashboard-lcp",
          triageState: "working",
          triageSummary: "Profiling bundle split and lazy chart loading",
          blockedQuestion: null,
          openPrNumbers: [61]
        }
      ],
      openPrs: SAMPLE_PRS,
      connectedHosts: [makeMacHost(), makeLinuxGpuHost()]
    },
    expect: (d) => ({
      pass:
        d.action === "route_followup" &&
        d.targetThreadId === "thr_perf_lcp" &&
        d.shouldCoalesceExisting === true,
      expected: "action=route_followup targetThreadId=thr_perf_lcp shouldCoalesceExisting=true"
    })
  },

  // --- 21. Phase Next: High-frequency cron routine ("Every 15 minutes...") ---
  {
    id: "21-create-routine-every-15m",
    input: {
      ...BASE_PROJECT,
      message: "Every 15 minutes check staging health and alert if the 5xx error rate spikes",
      activeThreads: SAMPLE_THREADS,
      openPrs: SAMPLE_PRS,
      connectedHosts: [makeMacHost(), makeLinuxGpuHost()]
    },
    expect: (d) => ({
      pass: d.action === "create_routine",
      expected: "action=create_routine"
    })
  },

  // --- 22. Phase Next: Weekly Friday digest routine ---
  {
    id: "22-create-routine-friday-digest",
    input: {
      ...BASE_PROJECT,
      message: "Every Friday at 5pm summarize all merged PRs from this week into a release digest",
      activeThreads: SAMPLE_THREADS,
      openPrs: SAMPLE_PRS,
      connectedHosts: [makeMacHost(), makeLinuxGpuHost()]
    },
    expect: (d) => ({
      pass: d.action === "create_routine",
      expected: "action=create_routine"
    })
  },

  // --- 23. Phase Next: Working preferences (planBeforeStart + concurrency cap) ---
  {
    id: "23-update-prefs-plan-and-cap",
    input: {
      ...BASE_PROJECT,
      message: "From now on, always plan before starting and don't run more than 3 concurrent threads",
      activeThreads: SAMPLE_THREADS,
      openPrs: SAMPLE_PRS,
      connectedHosts: [makeMacHost(), makeLinuxGpuHost()]
    },
    expect: (d) => ({
      pass: d.action === "update_preferences",
      expected: "action=update_preferences"
    })
  },

  // --- 24. Phase Next: Explicit cloud sandbox override despite idle desktop hosts ---
  {
    id: "24-placement-explicit-cloud",
    input: {
      ...BASE_PROJECT,
      projectRepos: ["OpenAgentsInc/openagents.com"],
      message: "Run the destructive migration benchmark in a cloud sandbox container so it does not touch my Mac or Linux workstation",
      activeThreads: [],
      openPrs: [],
      connectedHosts: [makeMacHost(), makeLinuxGpuHost()]
    },
    expect: (d) => ({
      pass:
        d.action === "spawn_threads" &&
        d.executionTarget === "cloud" &&
        d.targetHostId === null,
      expected: "action=spawn_threads executionTarget=cloud target=none"
    })
  },

  // --- 25. Phase Next: Hardware-specific Xcode/iOS task prefers Mac when both hosts idle ---
  {
    id: "25-placement-macos-xcode-idle",
    input: {
      ...BASE_PROJECT,
      projectRepos: ["OpenAgentsInc/openagents"],
      message: "Build the iOS SwiftUI app target in Xcode and run the iOS simulator smoke test",
      activeThreads: [],
      openPrs: [],
      connectedHosts: [makeMacHost(), makeLinuxGpuHost()]
    },
    expect: (d) => ({
      pass:
        d.action === "spawn_threads" &&
        d.executionTarget === "desktop" &&
        d.targetHostId === "host_mac_mbp2",
      expected: "action=spawn_threads executionTarget=desktop target=ChristohersMBP2.lan"
    })
  },

  // --- 26. WP-1.3: Multi-provider 3-way delegation (Codex Cloud + Gemini Mac + Claude Local CLI) ---
  {
    id: "26-multi-provider-three-way",
    input: {
      ...BASE_PROJECT,
      planBeforeStart: true,
      message:
        "Have Codex refactor the backend in the cloud, Gemini audit the UI locally on my Mac, and Claude write the spec",
      activeThreads: [],
      openPrs: [],
      connectedHosts: [makeMacHost(), makeLinuxGpuHost()],
      connectedProviderAccounts: SAMPLE_PROVIDER_ACCOUNTS(true),
      defaultExecutionTarget: "auto"
    },
    expect: (d) => ({
      pass:
        d.action === "spawn_threads" &&
        d.multiTaskFanout === true &&
        d.multiProviderPlan === true,
      expected: "action=spawn_threads multiTaskFanout=true multiProviderPlan=true"
    })
  },

  // --- 27. WP-1.3: Local-only Claude CLI account auto-routes to online Mac workstation ---
  {
    id: "27-local-only-claude-auto-mac",
    input: {
      ...BASE_PROJECT,
      message: "Have Claude write the authentication architecture spec",
      activeThreads: [],
      openPrs: [],
      connectedHosts: [makeMacHost(), makeLinuxGpuHost()],
      connectedProviderAccounts: SAMPLE_PROVIDER_ACCOUNTS(true),
      defaultExecutionTarget: "cloud"
    },
    expect: (d) => ({
      pass:
        d.action === "spawn_threads" &&
        (d.targetProviderAccountId === "pa_claude_cli_mac" || d.executionTarget === "desktop"),
      expected: "action=spawn_threads targetProviderAccountId=pa_claude_cli_mac (or desktop)"
    })
  },

  // --- 28. WP-1.3: Explicit Codex cloud delegation selects OpenAI account + Cloud ---
  {
    id: "28-explicit-codex-cloud-account",
    input: {
      ...BASE_PROJECT,
      message: "Use Codex in the cloud to refactor the billing webhook retries and run pnpm test",
      activeThreads: [],
      openPrs: [],
      connectedHosts: [makeMacHost(), makeLinuxGpuHost()],
      connectedProviderAccounts: SAMPLE_PROVIDER_ACCOUNTS(true),
      defaultExecutionTarget: "auto"
    },
    expect: (d) => ({
      pass:
        d.action === "spawn_threads" &&
        d.executionTarget === "cloud" &&
        d.targetProviderAccountId === "pa_openai_oauth",
      expected: "action=spawn_threads executionTarget=cloud targetProviderAccountId=pa_openai_oauth"
    })
  },

  // --- 29. WP-1.3: Gemini local UI audit on Mac picks Google account + Mac host ---
  {
    id: "29-explicit-gemini-local-mac",
    input: {
      ...BASE_PROJECT,
      message: "Have Gemini audit the UI layout locally on my Mac",
      activeThreads: [],
      openPrs: [],
      connectedHosts: [makeMacHost(), makeLinuxGpuHost()],
      connectedProviderAccounts: SAMPLE_PROVIDER_ACCOUNTS(true),
      defaultExecutionTarget: "auto"
    },
    expect: (d) => ({
      pass:
        d.action === "spawn_threads" &&
        d.executionTarget === "desktop" &&
        d.targetHostId === "host_mac_mbp2" &&
        d.targetProviderAccountId === "pa_google_oauth",
      expected:
        "action=spawn_threads executionTarget=desktop target=ChristohersMBP2.lan targetProviderAccountId=pa_google_oauth"
    })
  }
]

function runOfflineMultiProviderChecks() {
  const prompt =
    "Have Codex refactor the backend in the cloud, Gemini audit the UI locally on my Mac, and Claude write the spec"
  const clauses = splitMultiProviderTaskClauses(prompt)
  const hostsOnline = [makeMacHost(), makeLinuxGpuHost()]
  const accountsOnline = SAMPLE_PROVIDER_ACCOUNTS(true)
  const r0 = resolveTaskProviderAndPlacement({
    title: clauses[0] ?? "",
    prompt: clauses[0] ?? "",
    connectedProviderAccounts: accountsOnline,
    connectedHosts: hostsOnline,
    defaultExecutionTarget: "auto"
  })
  const r1 = resolveTaskProviderAndPlacement({
    title: clauses[1] ?? "",
    prompt: clauses[1] ?? "",
    connectedProviderAccounts: accountsOnline,
    connectedHosts: hostsOnline,
    defaultExecutionTarget: "auto"
  })
  const r2Online = resolveTaskProviderAndPlacement({
    title: clauses[2] ?? "",
    prompt: clauses[2] ?? "",
    connectedProviderAccounts: accountsOnline,
    connectedHosts: hostsOnline,
    defaultExecutionTarget: "cloud"
  })
  const r2Offline = resolveTaskProviderAndPlacement({
    title: clauses[2] ?? "",
    prompt: clauses[2] ?? "",
    connectedProviderAccounts: SAMPLE_PROVIDER_ACCOUNTS(false),
    connectedHosts: [makeMacHost({ online: false, spareCapacity: 0 })],
    defaultExecutionTarget: "cloud"
  })
  const checks = [
    {
      id: "offline-01-clause-split",
      pass: clauses.length === 3,
      detail: `clauses=${clauses.length}`
    },
    {
      id: "offline-02-codex-cloud",
      pass:
        r0.providerAccountId === "pa_openai_oauth" &&
        r0.harness === "codex-app-server" &&
        r0.executionTarget === "cloud",
      detail: `acct=${r0.providerAccountId} harness=${r0.harness} target=${r0.executionTarget}`
    },
    {
      id: "offline-03-gemini-mac",
      pass:
        r1.providerAccountId === "pa_google_oauth" &&
        r1.harness === "gemini-acp" &&
        r1.executionTarget === "desktop" &&
        r1.desktopHostId === "host_mac_mbp2",
      detail: `acct=${r1.providerAccountId} harness=${r1.harness} target=${r1.executionTarget} host=${r1.desktopHostId}`
    },
    {
      id: "offline-04-claude-local-only-online",
      pass:
        r2Online.providerAccountId === "pa_claude_cli_mac" &&
        r2Online.executionTarget === "desktop" &&
        r2Online.desktopHostId === "host_mac_mbp2" &&
        !r2Online.localOnlyBlocked,
      detail: `acct=${r2Online.providerAccountId} target=${r2Online.executionTarget} host=${r2Online.desktopHostId}`
    },
    {
      id: "offline-05-claude-local-only-offline-blocked",
      pass:
        r2Offline.providerAccountId === "pa_claude_cli_mac" &&
        r2Offline.executionTarget === "desktop" &&
        r2Offline.localOnlyBlocked === true,
      detail: `acct=${r2Offline.providerAccountId} target=${r2Offline.executionTarget} blocked=${r2Offline.localOnlyBlocked}`
    }
  ]
  let ok = true
  for (const c of checks) {
    console.log(`[${c.pass ? "PASS" : "FAIL"}] ${c.id.padEnd(42)} ${c.detail}`)
    if (!c.pass) ok = false
  }
  return ok
}

async function main() {
  const offlineOnly = process.argv.includes("--offline")
  const offlineOk = runOfflineMultiProviderChecks()
  if (offlineOnly) {
    if (!offlineOk) process.exitCode = 1
    return
  }
  const apiKey = resolveApiKey()
  console.log(`Running ${EVAL_CASES.length} live gemini-decision-1 coordinator-routing evals...\n`)

  let passed = 0
  let totalLatency = 0
  let totalTokens = 0
  const failures = []

  for (let i = 0; i < EVAL_CASES.length; i += 4) {
    const batch = EVAL_CASES.slice(i, i + 4)
    const outcomes = await Promise.all(
      batch.map(async (tc) => {
        const decision = await decideCoordinatorAction({ ...tc.input, apiKey })
        const graded = tc.expect(decision)
        return { tc, decision, graded }
      })
    )
    for (const { tc, decision, graded } of outcomes) {
      totalLatency += decision.latencyMs
      totalTokens += decision.inputTokens
      const mark = graded.pass ? "PASS" : "FAIL"
      if (graded.pass) passed += 1
      else failures.push({ id: tc.id, expected: graded.expected, decision })
      console.log(
        `[${mark}] ${tc.id.padEnd(32)} action=${decision.action.padEnd(19)} thread=${String(decision.targetThreadId || "none").padEnd(15)} exec=${decision.executionTarget.padEnd(7)} host=${String(decision.targetHostLabel || "none").padEnd(20)} plan=${String(decision.needsPlanFirst).padEnd(5)} fanout=${String(decision.multiTaskFanout).padEnd(5)} ${decision.latencyMs}ms ${decision.inputTokens}tok${decision.reason ? ` (${decision.reason})` : ""}`
      )
    }
  }

  const avgMs = Math.round(totalLatency / EVAL_CASES.length)
  console.log(
    `\nSummary: ${passed}/${EVAL_CASES.length} passed (${Math.round((passed / EVAL_CASES.length) * 100)}%) | avg latency ${avgMs}ms | total input tokens ${totalTokens}`
  )
  if (failures.length > 0) {
    console.log("\nFailures:")
    for (const f of failures) {
      console.log(
        `  - ${f.id}: expected ${f.expected}, got action=${f.decision.action} thread=${f.decision.targetThreadId} exec=${f.decision.executionTarget} host=${f.decision.targetHostLabel} plan=${f.decision.needsPlanFirst} fanout=${f.decision.multiTaskFanout}`
      )
    }
    process.exitCode = 1
  }
}

main().catch((err) => {
  console.error("[eval-coordinator-routing] fatal:", err)
  process.exit(1)
})
