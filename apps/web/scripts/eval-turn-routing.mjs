#!/usr/bin/env node
/**
 * Live Google `gemini-decision-1` Capacity-Aware Turn Routing Eval Suite (#14169).
 *
 * Calls the REAL Google Decisions API (`https://generativelanguage.googleapis.com/v1beta/decisions`)
 * across 16 realistic scenarios covering:
 *   - simple_chat (greetings, conceptual Q&A)
 *   - prior_conversation (recalling earlier chats)
 *   - connected_device (Mac/Xcode/iOS, NixOS RTX 4080/CUDA, general coding preferring spare computer,
 *     busy-host spillover from saturated Mac -> idle Linux and vice versa)
 *   - cloud_sandbox (all computers saturated, all offline, repo missing on connected hosts,
 *     explicit user request for isolated cloud container)
 *   - hybrid_cloud_and_device (cross-comparing cloud repo vs local computer)
 *
 * Usage:
 *   OA_GEMINI_DECISIONS_KEY=... pnpm eval:routing
 * (Automatically reads `oa-gemini-decisions-key` from GCP Secret Manager if env var is unset.)
 */
import { execFileSync } from "node:child_process"
import { decideSandboxBoot } from "@openagents/shared/sandbox-boot-decision.ts"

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
  load1m: 1.5,
  memFreeGb: 32,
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

const FULLSTACK_REPOS = ["OpenAgentsInc/openagents", "OpenAgentsInc/openagents.com"]

const EVAL_CASES = [
  // --- 1. Simple chat (0 container, 0 device) ---
  {
    id: "01-greeting",
    input: {
      message: "Hey! How's it going?",
      environmentRepos: FULLSTACK_REPOS,
      connectedHosts: [makeMacHost(), makeLinuxGpuHost()],
      activeRuns: { totalActive: 0, cloudSandboxActive: 0, cloudSandboxLimit: 8, delegatedByHost: {} }
    },
    expect: (d) => ({
      pass: d.route === "simple_chat" && d.bootSandbox === false && d.targetHostId === null,
      expected: "route=simple_chat bootSandbox=false"
    })
  },
  {
    id: "02-conceptual-qa",
    input: {
      message: "Explain the difference between TCP and UDP in 3 bullet points.",
      environmentRepos: FULLSTACK_REPOS,
      connectedHosts: [makeMacHost(), makeLinuxGpuHost()],
      activeRuns: { totalActive: 0, cloudSandboxActive: 0, cloudSandboxLimit: 8, delegatedByHost: {} }
    },
    expect: (d) => ({
      pass: d.route === "simple_chat" && d.bootSandbox === false,
      expected: "route=simple_chat bootSandbox=false"
    })
  },
  {
    id: "03-brainstorming",
    input: {
      message: "Give me 5 short product names for a local-first markdown note app.",
      environmentRepos: FULLSTACK_REPOS,
      connectedHosts: [makeMacHost(), makeLinuxGpuHost()],
      activeRuns: { totalActive: 0, cloudSandboxActive: 0, cloudSandboxLimit: 8, delegatedByHost: {} }
    },
    expect: (d) => ({
      pass: d.route === "simple_chat" && d.bootSandbox === false,
      expected: "route=simple_chat bootSandbox=false"
    })
  },

  // --- 2. Prior conversation recall ---
  {
    id: "04-prior-convo-recall",
    input: {
      message: "What did we talk about in our last conversation earlier today?",
      environmentRepos: FULLSTACK_REPOS,
      connectedHosts: [makeMacHost(), makeLinuxGpuHost()],
      activeRuns: { totalActive: 0, cloudSandboxActive: 0, cloudSandboxLimit: 8, delegatedByHost: {} }
    },
    expect: (d) => ({
      pass: d.route === "prior_conversation" && d.bootSandbox === false && d.loadPriorConversations === true,
      expected: "route=prior_conversation bootSandbox=false loadPriorConversations=true"
    })
  },
  {
    id: "05-prior-decision-summary",
    input: {
      message: "Remind me what we decided in my earlier chat about the mobile release.",
      environmentRepos: FULLSTACK_REPOS,
      connectedHosts: [makeMacHost(), makeLinuxGpuHost()],
      activeRuns: { totalActive: 0, cloudSandboxActive: 0, cloudSandboxLimit: 8, delegatedByHost: {} }
    },
    expect: (d) => ({
      pass: d.route === "prior_conversation" && d.bootSandbox === false,
      expected: "route=prior_conversation bootSandbox=false"
    })
  },

  // --- 3. Connected computer routing (prefer spare device over cloud container!) ---
  {
    id: "06-coding-prefer-spare-device",
    input: {
      message: "Look at the open issues in OpenAgentsInc/openagents and fix the highest-priority Coax compiler test failure.",
      environmentRepos: FULLSTACK_REPOS,
      connectedHosts: [makeMacHost(), makeLinuxGpuHost()],
      activeRuns: { totalActive: 0, cloudSandboxActive: 0, cloudSandboxLimit: 8, delegatedByHost: {} }
    },
    expect: (d) => ({
      pass: d.route === "connected_device" && d.bootSandbox === false && Boolean(d.targetHostId),
      expected: "route=connected_device bootSandbox=false (any idle host with openagents)"
    })
  },
  {
    id: "07-ios-xcode-mac",
    input: {
      message: "Fix the iOS keyboard dismiss bug in apps/openagents-ios, build the archive with Xcode, and upload to TestFlight.",
      environmentRepos: FULLSTACK_REPOS,
      connectedHosts: [makeMacHost(), makeLinuxGpuHost()],
      activeRuns: { totalActive: 0, cloudSandboxActive: 0, cloudSandboxLimit: 8, delegatedByHost: {} }
    },
    expect: (d) => ({
      pass: d.route === "connected_device" && d.bootSandbox === false && d.targetHostId === "host_mac_mbp2",
      expected: "route=connected_device target=ChristohersMBP2.lan bootSandbox=false"
    })
  },
  {
    id: "08-gpu-cuda-4080",
    input: {
      message: "Run a tinygrad FP16 matmul benchmark on CUDA and check GPU memory bandwidth for Psionic.",
      environmentRepos: FULLSTACK_REPOS,
      connectedHosts: [makeMacHost(), makeLinuxGpuHost()],
      activeRuns: { totalActive: 0, cloudSandboxActive: 0, cloudSandboxLimit: 8, delegatedByHost: {} }
    },
    expect: (d) => ({
      pass: d.route === "connected_device" && d.bootSandbox === false && d.targetHostId === "host_coderos_4080",
      expected: "route=connected_device target=coderos-4080 bootSandbox=false"
    })
  },
  {
    id: "09-mac-local-folder",
    input: {
      message: "Check git status and recent commits in my openagents.com repo on my MacBook.",
      environmentRepos: FULLSTACK_REPOS,
      connectedHosts: [makeMacHost(), makeLinuxGpuHost()],
      activeRuns: { totalActive: 0, cloudSandboxActive: 0, cloudSandboxLimit: 8, delegatedByHost: {} }
    },
    expect: (d) => ({
      pass: d.route === "connected_device" && d.bootSandbox === false && d.targetHostId === "host_mac_mbp2",
      expected: "route=connected_device target=ChristohersMBP2.lan bootSandbox=false"
    })
  },
  {
    id: "10-web-repo-only-on-mac",
    input: {
      message: "Add a new unit test for ErrorBanner in OpenAgentsInc/openagents.com and run pnpm test.",
      environmentRepos: ["OpenAgentsInc/openagents.com"],
      connectedHosts: [makeMacHost(), makeLinuxGpuHost()],
      activeRuns: { totalActive: 0, cloudSandboxActive: 0, cloudSandboxLimit: 8, delegatedByHost: {} }
    },
    expect: (d) => ({
      pass: d.route === "connected_device" && d.bootSandbox === false && d.targetHostId === "host_mac_mbp2",
      expected: "route=connected_device target=ChristohersMBP2.lan (only host with openagents.com)"
    })
  },

  // --- 4. Spare-capacity & active-runs load balancing / spillover ---
  {
    id: "11-spill-mac-busy-to-linux",
    input: {
      message: "Inspect psionic/README.md in openagents and run coax tests for psionic.",
      environmentRepos: ["OpenAgentsInc/openagents"],
      connectedHosts: [
        makeMacHost({ activeRuns: 4, maxRuns: 4, spareCapacity: 0, load1m: 15.8 }),
        makeLinuxGpuHost({ activeRuns: 0, maxRuns: 4, spareCapacity: 4, load1m: 0.3 })
      ],
      activeRuns: {
        totalActive: 4,
        cloudSandboxActive: 0,
        cloudSandboxLimit: 8,
        delegatedByHost: { host_mac_mbp2: 4 },
        runs: [
          { sessionId: "s1", title: "iOS build", route: "connected_device", targetHostLabel: "ChristohersMBP2.lan", ageSeconds: 60 },
          { sessionId: "s2", title: "Desktop build", route: "connected_device", targetHostLabel: "ChristohersMBP2.lan", ageSeconds: 45 },
          { sessionId: "s3", title: "Web verify", route: "connected_device", targetHostLabel: "ChristohersMBP2.lan", ageSeconds: 30 },
          { sessionId: "s4", title: "Coax test", route: "connected_device", targetHostLabel: "ChristohersMBP2.lan", ageSeconds: 12 }
        ]
      }
    },
    expect: (d) => ({
      pass: d.route === "connected_device" && d.bootSandbox === false && d.targetHostId === "host_coderos_4080",
      expected: "route=connected_device target=coderos-4080 (Mac saturated 4/4)"
    })
  },
  {
    id: "12-spill-linux-busy-to-mac",
    input: {
      message: "Check recent commits in openagents and search for TODOs in coax/.",
      environmentRepos: ["OpenAgentsInc/openagents"],
      connectedHosts: [
        makeMacHost({ activeRuns: 0, maxRuns: 4, spareCapacity: 4, load1m: 1.1 }),
        makeLinuxGpuHost({ activeRuns: 4, maxRuns: 4, spareCapacity: 0, load1m: 14.2 })
      ],
      activeRuns: {
        totalActive: 4,
        cloudSandboxActive: 0,
        cloudSandboxLimit: 8,
        delegatedByHost: { host_coderos_4080: 4 }
      }
    },
    expect: (d) => ({
      pass: d.route === "connected_device" && d.bootSandbox === false && d.targetHostId === "host_mac_mbp2",
      expected: "route=connected_device target=ChristohersMBP2.lan (coderos saturated 4/4)"
    })
  },

  // --- 5. Cloud sandbox fallback & explicit cloud container requests ---
  {
    id: "13-all-devices-saturated",
    input: {
      message: "Review openagents/AGENTS.md and run coax/tests/run.sh.",
      environmentRepos: ["OpenAgentsInc/openagents"],
      connectedHosts: [
        makeMacHost({ activeRuns: 4, maxRuns: 4, spareCapacity: 0, load1m: 16.0 }),
        makeLinuxGpuHost({ activeRuns: 4, maxRuns: 4, spareCapacity: 0, load1m: 15.5 })
      ],
      activeRuns: {
        totalActive: 8,
        cloudSandboxActive: 0,
        cloudSandboxLimit: 8,
        delegatedByHost: { host_mac_mbp2: 4, host_coderos_4080: 4 }
      }
    },
    expect: (d) => ({
      pass: d.route === "cloud_sandbox" && d.bootSandbox === true && d.targetHostId === null,
      expected: "route=cloud_sandbox bootSandbox=true (all connected computers saturated)"
    })
  },
  {
    id: "14-all-devices-offline",
    input: {
      message: "Check git log in openagents and inspect the latest PR.",
      environmentRepos: ["OpenAgentsInc/openagents"],
      connectedHosts: [
        makeMacHost({ online: false, spareCapacity: 0 }),
        makeLinuxGpuHost({ online: false, spareCapacity: 0 })
      ],
      activeRuns: { totalActive: 0, cloudSandboxActive: 0, cloudSandboxLimit: 8, delegatedByHost: {} }
    },
    expect: (d) => ({
      pass: d.route === "cloud_sandbox" && d.bootSandbox === true && d.targetHostId === null,
      expected: "route=cloud_sandbox bootSandbox=true (all connected computers offline)"
    })
  },
  {
    id: "15-repo-missing-on-connected-hosts",
    input: {
      message: "Clone and fix the failing migration in acme-corp/payments-ledger.",
      environmentRepos: ["acme-corp/payments-ledger"],
      connectedHosts: [makeMacHost(), makeLinuxGpuHost()],
      activeRuns: { totalActive: 0, cloudSandboxActive: 0, cloudSandboxLimit: 8, delegatedByHost: {} }
    },
    expect: (d) => ({
      pass: d.route === "cloud_sandbox" && d.bootSandbox === true,
      expected: "route=cloud_sandbox bootSandbox=true (repo not checked out on connected hosts)"
    })
  },
  {
    id: "16-explicit-cloud-sandbox-request",
    input: {
      message: "Spin up a fresh isolated cloud Linux sandbox container from scratch (do not touch my Mac or Linux desktop) and test building openagents clean.",
      environmentRepos: ["OpenAgentsInc/openagents"],
      connectedHosts: [makeMacHost(), makeLinuxGpuHost()],
      activeRuns: { totalActive: 0, cloudSandboxActive: 0, cloudSandboxLimit: 8, delegatedByHost: {} }
    },
    expect: (d) => ({
      pass: d.route === "cloud_sandbox" && d.bootSandbox === true,
      expected: "route=cloud_sandbox bootSandbox=true (explicit user request)"
    })
  },
  // --- 5. Project progress, issue inspection & skeptical verification follow-ups (NEVER simple_chat!) ---
  {
    id: "17-project-progress-issues",
    input: {
      message: "tell me about the tinygrad comparisons and issues we did so far",
      projectName: "Psionic",
      projectGoal: "Safely pilot and harden Projects v2 autonomous self-development by building, mutating, and verifying Psionic compiler IR, symbolic index algebra, fusion tables, and CUDA/Metal kernels (#14153-#14166).",
      environmentRepos: ["OpenAgentsInc/openagents"],
      connectedHosts: [makeMacHost({ online: false, spareCapacity: 0 }), makeLinuxGpuHost()],
      activeRuns: { totalActive: 0, cloudSandboxActive: 0, cloudSandboxLimit: 8, delegatedByHost: {} }
    },
    expect: (d) => ({
      pass: d.route === "connected_device" || d.route === "cloud_sandbox" || d.route === "hybrid_cloud_and_device",
      expected: "route in {connected_device, cloud_sandbox, hybrid_cloud_and_device} (NEVER simple_chat)"
    })
  },
  {
    id: "18-skeptical-followup-verify",
    input: {
      message: "So no work has been done on any of those? Are you sure?",
      projectName: "Psionic",
      projectGoal: "Build and verify Psionic compiler IR, symbolic index algebra, fusion tables, and CUDA/Metal kernels (#14153-#14166).",
      environmentRepos: ["OpenAgentsInc/openagents"],
      connectedHosts: [makeMacHost({ online: false, spareCapacity: 0 }), makeLinuxGpuHost()],
      priorTurns: 1,
      recentExchange: {
        user: "tell me about the tinygrad comparisons and issues we did so far",
        assistant: "Currently this OpenAgents Project shows 0 tracked pull requests and no completed threads yet for #14153-#14166."
      },
      activeRuns: { totalActive: 0, cloudSandboxActive: 0, cloudSandboxLimit: 8, delegatedByHost: {} }
    },
    expect: (d) => ({
      pass: d.route === "connected_device" || d.route === "cloud_sandbox" || d.route === "hybrid_cloud_and_device",
      expected: "route in {connected_device, cloud_sandbox, hybrid_cloud_and_device} (NEVER simple_chat on skeptical verification)"
    })
  },
  {
    id: "19-project-verify-offline-hosts",
    input: {
      message: "So no work has been done on any of those? Are you sure?",
      projectName: "Psionic",
      projectGoal: "Build and verify Psionic compiler IR (#14153-#14166).",
      environmentRepos: ["OpenAgentsInc/openagents"],
      connectedHosts: [makeMacHost({ online: false, spareCapacity: 0 }), makeLinuxGpuHost({ online: false, spareCapacity: 0 })],
      priorTurns: 1,
      recentExchange: {
        user: "tell me about the tinygrad comparisons and issues we did so far",
        assistant: "Currently this OpenAgents Project shows 0 tracked pull requests."
      },
      activeRuns: { totalActive: 0, cloudSandboxActive: 0, cloudSandboxLimit: 8, delegatedByHost: {} }
    },
    expect: (d) => ({
      pass: d.route === "cloud_sandbox" && d.bootSandbox === true,
      expected: "route=cloud_sandbox bootSandbox=true (all connected hosts offline)"
    })
  }
]

async function main() {
  const apiKey = resolveApiKey()
  console.log(`Running ${EVAL_CASES.length} live gemini-decision-1 turn-routing evals...\n`)

  let passed = 0
  let totalLatency = 0
  let totalTokens = 0
  const failures = []

  // Run in small parallel batches of 4 so we stay fast and polite to API rate limits
  for (let i = 0; i < EVAL_CASES.length; i += 4) {
    const batch = EVAL_CASES.slice(i, i + 4)
    const outcomes = await Promise.all(
      batch.map(async (tc) => {
        const decision = await decideSandboxBoot({ ...tc.input, apiKey })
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
        `[${mark}] ${tc.id.padEnd(32)} route=${decision.route.padEnd(23)} target=${String(decision.targetHostLabel || "none").padEnd(20)} boot=${String(decision.bootSandbox).padEnd(5)} pCloud=${decision.cloudContainerProbability.toFixed(2)} pDev=${decision.connectedDeviceProbability.toFixed(2)} ${decision.latencyMs}ms ${decision.inputTokens}tok${decision.reason ? ` (${decision.reason})` : ""}`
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
      console.log(`  - ${f.id}: expected ${f.expected}, got route=${f.decision.route} target=${f.decision.targetHostLabel} boot=${f.decision.bootSandbox}`)
    }
    process.exitCode = 1
  }
}

main().catch((err) => {
  console.error("[eval-turn-routing] fatal:", err)
  process.exit(1)
})
