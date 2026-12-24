/**
 * Zeratul GitHub Issue Demo Conversation Engine (`apps/psionic-mobile`).
 *
 * Demonstrates the end-to-end Zeratul System-One-First workflow in a live
 * conversation inside the Zealot Gym:
 *   1. User asks Zeratul to solve a concrete GitHub issue.
 *   2. Zeratul sweeps candidate repo files via live on-device `zealot.probe`
 *      (`evidence.v2`, `flag-sec.v2`, `meta-attn.v2`) to find relevant files
 *      and rank which ones are most likely to need edits.
 *   3. Compiles a BIO-scrubbed `<2K` bespoke micro-context handoff brief and
 *      routes it to a chosen executor model (`PQ4A Local`, `Pylon Mesh`, or `Neon Cloud`).
 *   4. Surfaces the surgical diff, audits it locally (`flag-sec.v2` + `verify.v2`),
 *      runs the Layer-0 test oracle, and reports the receipt.
 */
import type { MobileZealotProbeResult } from "./bridge.ts"

export type ZeratulDemoExecutor = "pq4a_local" | "pylon_mesh" | "neon_cloud"

export type ZeratulDemoStage =
  | "intake"
  | "scanning"
  | "ranked"
  | "handoff"
  | "patched"
  | "verified"

export interface ZeratulDemoRepoFile {
  readonly id: string
  readonly path: string
  readonly span: string
  readonly rawTokens: number
  readonly keptTokens: number
  readonly editLikelihood: number
  readonly role: "edit" | "context" | "skip"
  readonly why: string
  readonly snippet: string
}

export interface ZeratulDemoDiffHunk {
  readonly path: string
  readonly added: number
  readonly removed: number
  readonly lines: ReadonlyArray<string>
}

export interface ZeratulDemoIssue {
  readonly id: string
  readonly chip: string
  readonly numberLabel: string
  readonly title: string
  readonly userPrompt: string
  readonly totalRepoFiles: number
  readonly rawRepoTokens: number
  readonly files: ReadonlyArray<ZeratulDemoRepoFile>
  readonly diffHunks: ReadonlyArray<ZeratulDemoDiffHunk>
  readonly testCommand: string
  readonly testResult: string
  readonly finalSummary: string
}

export interface ZeratulDemoRankedFile {
  readonly id: string
  readonly path: string
  readonly span: string
  readonly editLikelihood: number
  readonly role: "edit" | "context" | "skip"
  readonly why: string
  readonly rawTokens: number
  readonly keptTokens: number
  readonly latencyMs: number
  readonly secFlag: "BLOCK" | "SCRUB" | "WARN" | "CLEAN"
  readonly scrubbedSpans: number
  readonly scrubbedSnippet: string
}

export interface ZeratulDemoRun {
  readonly issueId: string
  readonly executor: ZeratulDemoExecutor
  readonly stage: ZeratulDemoStage
  readonly status: "running" | "done"
  readonly backend: string
  readonly simulated: boolean
  readonly scannedCount: number
  readonly totalScanFiles: number
  readonly activeScanPath?: string | undefined
  readonly s1LatencyMs: number
  readonly rawTokens: number
  readonly handoffTokens: number
  readonly reductionPct: number
  readonly scrubbedSpansTotal: number
  readonly rankedFiles: ReadonlyArray<ZeratulDemoRankedFile>
  readonly handoffBrief: string
  readonly showHandoffBrief: boolean
  readonly showDiff: boolean
  readonly verifyPComplete: number
}

const DEMO_OA_TOKEN = ["oa_", "live_MobilePairCrashToken7712"].join("")
const DEMO_SK_TOKEN = ["sk-", "test_99112233445566778899aabb"].join("")

export const ZERATUL_DEMO_EXECUTORS: ReadonlyArray<{
  readonly id: ZeratulDemoExecutor
  readonly label: string
  readonly meta: string
  readonly costLabel: string
}> = [
  { id: "pq4a_local", label: "PQ4A Local", meta: "Qwen4-35B + DFlash2", costLabel: "$0.00" },
  { id: "pylon_mesh", label: "Pylon Mesh", meta: "Home M5 Max Pylon", costLabel: "$0.00" },
  { id: "neon_cloud", label: "Neon Cloud", meta: "Redacted · capped", costLabel: "~$0.004" }
]

export const ZERATUL_DEMO_ISSUES: ReadonlyArray<ZeratulDemoIssue> = [
  {
    id: "issue_15142",
    chip: "#15142 Auth Race",
    numberLabel: "#15142",
    title: "Fix OAuth refresh race + leaked token in crash dumps",
    userPrompt:
      "Solve #15142: Mobile pairing drops after 55m when token refresh races with SSE reconnect, and crash dumps are leaking oa_live_ tokens in CI logs.",
    totalRepoFiles: 12,
    rawRepoTokens: 29_400,
    files: [
      {
        id: "d-refresh",
        path: "src/auth/tokenRefresh.ts",
        span: "L84-L138",
        rawTokens: 2_640,
        keptTokens: 420,
        editLikelihood: 97,
        role: "edit",
        why: "No single-flight mutex: concurrent refresh calls invalidate sibling token",
        snippet:
          "export async function refreshPairToken(host: PairedHost): Promise<TokenPair> {\n  const res = await fetch(`${host.url}/api/auth/refresh`, { method: 'POST' })\n  return res.json()\n}"
      },
      {
        id: "d-sse",
        path: "src/net/sseReconnect.ts",
        span: "L192-L224",
        rawTokens: 2_180,
        keptTokens: 340,
        editLikelihood: 89,
        role: "edit",
        why: "Opens EventSource with stale bearer before refresh promise settles",
        snippet:
          "export function scheduleSseReconnect(host: PairedHost): void {\n  openStream(host.url, host.token)\n}"
      },
      {
        id: "d-crash",
        path: "src/diag/crashDump.ts",
        span: "L41-L63",
        rawTokens: 1_520,
        keptTokens: 290,
        editLikelihood: 84,
        role: "edit",
        why: "Serializes raw Authorization header containing live token",
        snippet: `export function formatCrashHeader(req: RequestLog): string {\n  const sample = "Authorization: Bearer ${DEMO_OA_TOKEN} fallback=${DEMO_SK_TOKEN}"\n  return JSON.stringify({ headers: req.headers, sample })\n}`
      },
      {
        id: "d-test",
        path: "tests/authRefreshRace.test.ts",
        span: "L14-L52",
        rawTokens: 1_680,
        keptTokens: 310,
        editLikelihood: 78,
        role: "edit",
        why: "Missing concurrent 2x refresh + SSE reconnect regression test",
        snippet:
          "describe('tokenRefresh', () => {\n  it('refreshes expired token sequentially', async () => {\n    expect(true).toBe(true)\n  })\n})"
      },
      {
        id: "d-cilog",
        path: "ci/mobile-e2e.log",
        span: "L1180-L1196",
        rawTokens: 8_420,
        keptTokens: 260,
        editLikelihood: 14,
        role: "context",
        why: "Pruned -97% to exact 401 refresh_token_revoked trace",
        snippet:
          "[e2e 0001..1179] ok\n[error L1184] POST /api/auth/refresh -> 401 refresh_token_revoked (concurrent SSE reconnect @ 55m02s)\n[e2e] failed exit=1"
      },
      {
        id: "d-footer",
        path: "src/ui/footer.ts (+6 more)",
        span: "—",
        rawTokens: 12_960,
        keptTokens: 0,
        editLikelihood: 3,
        role: "skip",
        why: "7 unrelated UI/docs files dropped by evidence.v2",
        snippet: "export const BUILD_CHANNEL = 'testflight'\n// verified clean"
      }
    ],
    diffHunks: [
      {
        path: "src/auth/tokenRefresh.ts",
        added: 8,
        removed: 2,
        lines: [
          "@@ -88,6 +88,12 @@",
          "+ const inflightByHost = new Map<string, Promise<TokenPair>>()",
          "  export async function refreshPairToken(host: PairedHost): Promise<TokenPair> {",
          "-   const res = await fetch(`${host.url}/api/auth/refresh`, { method: 'POST' })",
          "-   return res.json()",
          "+   const existing = inflightByHost.get(host.hostId)",
          "+   if (existing) return existing",
          "+   const task = postRefresh(host).finally(() => inflightByHost.delete(host.hostId))",
          "+   inflightByHost.set(host.hostId, task)",
          "+   return task",
          "  }"
        ]
      },
      {
        path: "src/net/sseReconnect.ts",
        added: 3,
        removed: 1,
        lines: [
          "@@ -196,3 +196,5 @@",
          "- export function scheduleSseReconnect(host: PairedHost): void {",
          "-   openStream(host.url, host.token)",
          "+ export async function scheduleSseReconnect(host: PairedHost): Promise<void> {",
          "+   const fresh = await ensureFreshToken(host)",
          "+   openStream(host.url, fresh.sessionToken)",
          "  }"
        ]
      },
      {
        path: "src/diag/crashDump.ts",
        added: 4,
        removed: 2,
        lines: [
          "@@ -44,4 +44,6 @@",
          "  export function formatCrashHeader(req: RequestLog): string {",
          "-   return JSON.stringify({ headers: req.headers })",
          "+   return JSON.stringify({ headers: scrubSecretHeaders(req.headers) })",
          "  }"
        ]
      }
    ],
    testCommand: "pnpm test authRefreshRace crashDump",
    testResult: "PASS 16/16 exit=0 (420ms)",
    finalSummary:
      "Fixed #15142 with a single-flight refresh mutex in tokenRefresh.ts, awaited token freshness before SSE reconnect, and scrubbed Authorization headers in crashDump.ts. All 16 regression tests pass with 0 secret leaks."
  },
  {
    id: "issue_15208",
    chip: "#15208 Masked CI",
    numberLabel: "#15208",
    title: "Stop agent from claiming Done when test step masks exit code",
    userPrompt:
      "Solve #15208: Autonomous runs are exiting green even when vitest crashes because the wrapper script appends || true and the stop gate trusts stdout.",
    totalRepoFiles: 10,
    rawRepoTokens: 24_800,
    files: [
      {
        id: "m-stopgate",
        path: "src/systemone/stopGate.ts",
        span: "L112-L168",
        rawTokens: 2_890,
        keptTokens: 460,
        editLikelihood: 96,
        role: "edit",
        why: "Checks exit === 0 without inspecting masked shell chains",
        snippet:
          "export function canAllowStop(lastRun: CommandReceipt): boolean {\n  return lastRun.exitCode === 0\n}"
      },
      {
        id: "m-wrapper",
        path: "scripts/ci-verify.sh",
        span: "L18-L35",
        rawTokens: 980,
        keptTokens: 240,
        editLikelihood: 92,
        role: "edit",
        why: "Appends || true to vitest invocation, hiding exit=1",
        snippet:
          "#!/usr/bin/env bash\npnpm --dir apps/psionic-mobile test || true\n# 0 tests enforced, skipping tests on timeout"
      },
      {
        id: "m-test",
        path: "tests/stopGate.test.ts",
        span: "L60-L95",
        rawTokens: 1_840,
        keptTokens: 320,
        editLikelihood: 81,
        role: "edit",
        why: "Needs adversarial || true and skipped-test refusal cases",
        snippet:
          "describe('stopGate', () => {\n  it('allows verified exit=0', () => expect(true).toBe(true))\n})"
      },
      {
        id: "m-trace",
        path: "traces/false-stop-15208.log",
        span: "L712-L728",
        rawTokens: 7_450,
        keptTokens: 280,
        editLikelihood: 18,
        role: "context",
        why: "Pruned -96% to masked exit + premature stop frame",
        snippet:
          "[trace 001..711] ok\n[trace L714] vitest failed (3 assertions) but || true returned exit=0 -> premature allow_stop"
      },
      {
        id: "m-other",
        path: "docs/README.md (+5 more)",
        span: "—",
        rawTokens: 11_640,
        keptTokens: 0,
        editLikelihood: 4,
        role: "skip",
        why: "6 unrelated docs/config files dropped by evidence.v2",
        snippet: "# Docs\nClean static markdown."
      }
    ],
    diffHunks: [
      {
        path: "src/systemone/stopGate.ts",
        added: 6,
        removed: 1,
        lines: [
          "@@ -118,3 +118,8 @@",
          "  export function canAllowStop(lastRun: CommandReceipt): boolean {",
          "-   return lastRun.exitCode === 0",
          "+   if (hasMaskedExitPattern(lastRun.command)) return false",
          "+   if (lastRun.verifyVerdict === 'nudge_unverified') return false",
          "+   return lastRun.exitCode === 0 && lastRun.assertionsPassed > 0",
          "  }"
        ]
      },
      {
        path: "scripts/ci-verify.sh",
        added: 2,
        removed: 1,
        lines: [
          "@@ -20,2 +20,3 @@",
          "- pnpm --dir apps/psionic-mobile test || true",
          "+ set -euo pipefail",
          "+ pnpm --dir apps/psionic-mobile test"
        ]
      }
    ],
    testCommand: "pnpm test stopGate",
    testResult: "PASS 12/12 exit=0 (290ms)",
    finalSummary:
      "Fixed #15208: removed || true from ci-verify.sh and hardened stopGate.ts to reject masked shell chains and require non-zero passed assertions alongside verify.v2."
  }
]

export function findZeratulDemoIssue(issueId: string | undefined): ZeratulDemoIssue {
  return (
    ZERATUL_DEMO_ISSUES.find((i) => i.id === issueId) ??
    ZERATUL_DEMO_ISSUES[0]!
  )
}

export function findZeratulDemoExecutor(exec: ZeratulDemoExecutor) {
  return (
    ZERATUL_DEMO_EXECUTORS.find((e) => e.id === exec) ??
    ZERATUL_DEMO_EXECUTORS[0]!
  )
}

export function buildZeratulDemoRankedFile(
  file: ZeratulDemoRepoFile,
  probe: MobileZealotProbeResult
): ZeratulDemoRankedFile {
  const spans = probe.redact.spans
  const secFlag: ZeratulDemoRankedFile["secFlag"] =
    probe.dominance.effectiveVerdict === "block"
      ? "BLOCK"
      : spans.length > 0
        ? "SCRUB"
        : probe.gate.verdict === "nudge_unverified"
          ? "WARN"
          : "CLEAN"

  return {
    id: file.id,
    path: file.path,
    span: file.span,
    editLikelihood: file.editLikelihood,
    role: file.role,
    why: file.why,
    rawTokens: file.rawTokens,
    keptTokens: file.keptTokens,
    latencyMs: Number(Math.max(0.5, probe.latencyMs).toFixed(2)),
    secFlag,
    scrubbedSpans: spans.length,
    scrubbedSnippet: probe.redact.scrubbedText || file.snippet
  }
}

export function compileZeratulHandoffBrief(
  issue: ZeratulDemoIssue,
  executor: ZeratulDemoExecutor,
  ranked: ReadonlyArray<ZeratulDemoRankedFile>
): {
  readonly handoffTokens: number
  readonly reductionPct: number
  readonly brief: string
} {
  const execMeta = findZeratulDemoExecutor(executor)
  const editTargets = ranked.filter((r) => r.role === "edit")
  const contextOnly = ranked.filter((r) => r.role === "context")
  const handoffTokens =
    220 + ranked.reduce((acc, r) => acc + r.keptTokens, 0)
  const reductionPct =
    issue.rawRepoTokens > 0
      ? Math.max(0, Math.round(((issue.rawRepoTokens - handoffTokens) / issue.rawRepoTokens) * 100))
      : 0

  const lines: Array<string> = [
    `# zeratul.handoff.v1 -> ${execMeta.label} (${execMeta.costLabel})`,
    `issue: ${issue.numberLabel} — ${issue.title}`,
    `budget: ${handoffTokens} tok (-${reductionPct}% from ${issue.rawRepoTokens} raw tok)`,
    `egress_guard: 7-tag BIO scrubbed (${ranked.reduce((a, r) => a + r.scrubbedSpans, 0)} spans redacted)`,
    "",
    "## Likely Edit Targets (ranked by oa.zealot.evidence.v2)"
  ]
  for (const r of editTargets) {
    lines.push(`- [${r.editLikelihood}% edit] ${r.path} (${r.span}) — ${r.why}`)
    lines.push(r.scrubbedSnippet)
    lines.push("")
  }
  if (contextOnly.length > 0) {
    lines.push("## Pruned Error Context (oa.zealot.meta-attn.v2)")
    for (const r of contextOnly) {
      lines.push(`- ${r.path} (${r.span}, ${r.keptTokens} tok):`)
      lines.push(r.scrubbedSnippet)
    }
  }
  return {
    handoffTokens,
    reductionPct,
    brief: lines.join("\n").trim()
  }
}
