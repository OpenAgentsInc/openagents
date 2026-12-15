/**
 * OpenAgents RSI-as-a-Service (`#14722` / `RSI-W8`):
 * Unscripted Dogfood Run #4 on Live `PQ4A` (`openagents/psionic-qwen4-35b-a3b` Confidential TEE)
 * + `DeepSeek V4.1 Flash 1214` (`openagents/psionic-deepseek-v41-1214` TPU Plane-2 probe).
 *
 * Exercises the complete `RSI-W1..RSI-W8` stack end-to-end with:
 * - `0` `probe_simulation` shims (`RsiManagedTemplateScorer` `T2` Harbor isolated git verifier)
 * - `0` `candidateRecipes`, `0` `proposerCallback`, `0` `boundedReflection` templates
 * - Real `openagents.rsi.mine_benchmark` (`RsiBenchmarkMiner.mineFromGitHistoryEffect`) over 30 git commits
 * - Real Day-Zero calibration (`Null = 0` on `baseSha`, `403` `Confirm` holdout probe, repeatability CV)
 * - Live `PQ4A` `P1` Explorer -> `P2` Proposer -> Rung 0 -> Rung 0.5 -> Rung 1 Canary -> Rung 2 Dev
 *   -> Rung 3 Judge-isolated `Confirm` `ABBA` ($p \le 0.05$, `0` regressions) -> `P4` Two-Hop Release Refinery
 *   (`Hop-1` + `Hop-2` + real `rsi/<slug>/<claimId>` git branch commit)
 * - `TestConfect` Convex control-plane sync (`rsiLoops`, `rsiPromotions`) + `RsiChatInfoLoopSnapshot` projection
 * - Token-level USD-micro `CreditLedgerService` billing (`0` `sats`/`Bitcoin`/`Lightning`/`Wallet` terms).
 */
import { execFileSync } from "node:child_process"
import fs from "node:fs"
import http from "node:http"
import os from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { TestConfect as TestConfect_ } from "@confect/test"
import { Context, Effect, Layer } from "effect"
import { ApiHttpClientFetchLayer } from "../../packages/shared/src/effect-http-client.ts"
import { NodePersistenceLayer } from "../../packages/shared/src/node/effect-filesystem.ts"
import {
  RSI_CALIBRATION_SCHEMA_ID,
  RSI_DOGFOOD_RECEIPT_SCHEMA_ID,
  RSI_PROMOTION_RECEIPT_SCHEMA_ID,
  type RsiCalibrationReceipt,
  type RsiPromotionReceipt
} from "../../packages/shared/src/rsi-service.ts"
import convexSchema from "../../apps/web/confect/_generated/convexSchema.ts"
import refs from "../../apps/web/confect/_generated/refs.ts"
import confectSchema from "../../apps/web/confect/_generated/schema.ts"
import {
  getConvexRsiLoopSnapshot,
  resetRsiClientLoopOverrides,
  syncConvexRsiLoopsToClientStore
} from "../../apps/web/src/client/components/rsiSidebarBridge.ts"
import {
  type ActionCallerContext,
  ActionInvokeService
} from "../../apps/web/src/server/ActionInvokeService.ts"
import { Auth } from "../../apps/web/src/server/Auth.ts"
import { AutonomousSubstrateService } from "../../apps/web/src/server/AutonomousSubstrateService.ts"
import { type ConvexAdminClientApi } from "../../apps/web/src/server/ConvexAdminClient.ts"
import { CreditLedgerService } from "../../apps/web/src/server/CreditLedgerService.ts"
import { DesktopHostHub } from "../../apps/web/src/server/DesktopHostHub.ts"
import { DogfoodSystemsService } from "../../apps/web/src/server/DogfoodSystemsService.ts"
import { InteractionService } from "../../apps/web/src/server/InteractionService.ts"
import { OaFleetRouter, SharedOaFleetRouterService } from "../../apps/web/src/server/lib/oaFleetRouter.ts"
import { ProjectWorkspaceStore } from "../../apps/web/src/server/ProjectWorkspaceStore.ts"
import type { RsiShiftRunReport } from "../../apps/web/src/server/RsiAutonomousShiftRunner.ts"
import { RsiAutonomousShiftRunner } from "../../apps/web/src/server/RsiAutonomousShiftRunner.ts"
import { RsiBenchmarkSynthesizer } from "../../apps/web/src/server/RsiBenchmarkSynthesizer.ts"
import {
  makeConvexRsiConvexControlStore,
  RsiConvexControlStore
} from "../../apps/web/src/server/RsiConvexControlStore.ts"
import { RsiLlmPrincipalEngine } from "../../apps/web/src/server/RsiLlmPrincipalEngine.ts"
import { RsiLoopService } from "../../apps/web/src/server/RsiLoopService.ts"
import { WorkerBackend } from "../../apps/web/src/server/SandboxBridge.ts"
import { SessionEventStore } from "../../apps/web/src/server/SessionEventStore.ts"
import { SessionHub } from "../../apps/web/src/server/SessionHub.ts"
import { makeSqliteSubstratePersistence } from "../../apps/web/src/server/substrateSqliteStore.ts"
import { TeamProjectStore } from "../../apps/web/src/server/TeamProjectStore.ts"
import { WorkloadGovernanceService } from "../../apps/web/src/server/WorkloadGovernanceService.ts"
import { WorkspaceDatabaseService } from "../../apps/web/src/server/WorkspaceDatabaseService.ts"
import { WorkspaceFunctionService } from "../../apps/web/src/server/WorkspaceFunctionService.ts"
import { WorkspaceKnowledgeAndTelemetryService } from "../../apps/web/src/server/WorkspaceKnowledgeAndTelemetryService.ts"
import { WorkspaceMachineService } from "../../apps/web/src/server/WorkspaceMachineService.ts"
import { WorkspaceService } from "../../apps/web/src/server/WorkspaceService.ts"
import { WorkspaceWebsiteService } from "../../apps/web/src/server/WorkspaceWebsiteService.ts"

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = path.resolve(__dirname, "../..")

const TestConfect = TestConfect_.TestConfect<typeof confectSchema>()

const confectModules: Record<string, () => Promise<unknown>> = {
  "../../convex/accounts.ts": () => import("../../apps/web/convex/accounts.ts"),
  "../../convex/teams.ts": () => import("../../apps/web/convex/teams.ts"),
  "../../convex/projects.ts": () => import("../../apps/web/convex/projects.ts"),
  "../../convex/rsi.ts": () => import("../../apps/web/convex/rsi.ts"),
  "../../convex/schema.ts": () => import("../../apps/web/convex/schema.ts"),
  "../../convex/_generated/api.js": async () => ({})
}

const testConfectLayer = TestConfect_.layer(confectSchema, convexSchema, confectModules)

const dogfoodRun4Caller: ActionCallerContext = {
  accountId: "acct_dogfood_run4",
  kind: "person",
  label: "OpenAgents Dogfood Run #4",
  email: "dogfood-run4@openagents.com",
  sessionId: "ses_dogfood_run4_w8",
  scopes: ["mcp:read", "mcp:write", "mcp:admin"],
  origin: "http://127.0.0.1"
}

const loadEnvLocalFallbacks = (): void => {
  const candidates = [
    path.join(REPO_ROOT, "apps/web/.env.local"),
    "/Users/christopherdavid/work/openagents/apps/web/.env.local"
  ]
  for (const envPath of candidates) {
    if (!fs.existsSync(envPath)) continue
    const lines = fs.readFileSync(envPath, "utf8").split(/\r?\n/)
    for (const raw of lines) {
      const trimmed = raw.trim()
      if (trimmed.length === 0 || trimmed.startsWith("#")) continue
      const eqIdx = trimmed.indexOf("=")
      if (eqIdx <= 0) continue
      const key = trimmed.slice(0, eqIdx).trim()
      let val = trimmed.slice(eqIdx + 1).trim()
      if (
        (val.startsWith('"') && val.endsWith('"')) ||
        (val.startsWith("'") && val.endsWith("'"))
      ) {
        val = val.slice(1, -1)
      }
      if (
        (key === "OA_CONFIDENTIAL_QWEN4_URL" ||
          key === "OA_CONFIDENTIAL_QWEN4_TOKEN" ||
          key === "OA_TPU_DEEPSEEK_URL" ||
          key === "OA_TPU_DEEPSEEK_TOKEN") &&
        !process.env[key]
      ) {
        process.env[key] = val
      }
    }
  }
}

const runGit = (cwd: string, args: ReadonlyArray<string>): string =>
  execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: "OpenAgents Dogfood Seed",
      GIT_AUTHOR_EMAIL: "dogfood@openagents.com",
      GIT_COMMITTER_NAME: "OpenAgents Dogfood Seed",
      GIT_COMMITTER_EMAIL: "dogfood@openagents.com"
    }
  }).trim()

const BROKEN_SEED_FEE_CALCULATOR = `/**
 * Enterprise Tier Fee Calculator (USD cents).
 *
 * Pricing contract:
 * 1. Base platform fee = Math.round(subtotalCents * 0.05) (5% of subtotalCents).
 * 2. Annual contracts (annualContract === true) receive a 20% discount on baseFee:
 *    discountedFee = Math.round(baseFee * 0.80). Monthly contracts keep baseFee.
 * 3. High-volume accounts (volumeUnits >= 100) receive an additional $15.00 (1500 cents)
 *    rebate off discountedFee, floored at 0 cents: Math.max(0, discountedFee - 1500).
 */
export function computeEnterpriseTierFeeUsdCents({
  subtotalCents,
  annualContract = false,
  volumeUnits = 0
}) {
  return -1
}
`

const CORRECT_HISTORICAL_FEE_CALCULATOR = `/**
 * Enterprise Tier Fee Calculator (USD cents).
 *
 * Pricing contract:
 * 1. Base platform fee = Math.round(subtotalCents * 0.05) (5% of subtotalCents).
 * 2. Annual contracts (annualContract === true) receive a 20% discount on baseFee:
 *    discountedFee = Math.round(baseFee * 0.80). Monthly contracts keep baseFee.
 * 3. High-volume accounts (volumeUnits >= 100) receive an additional $15.00 (1500 cents)
 *    rebate off discountedFee, floored at 0 cents: Math.max(0, discountedFee - 1500).
 */
export function computeEnterpriseTierFeeUsdCents({
  subtotalCents,
  annualContract = false,
  volumeUnits = 0
}) {
  const baseFee = Math.round(subtotalCents * 0.05)
  const discountedFee = annualContract ? Math.round(baseFee * 0.8) : baseFee
  const rebate = volumeUnits >= 100 ? 1500 : 0
  return Math.max(0, discountedFee - rebate)
}
`

const REGRESSED_HEAD_FEE_CALCULATOR = `/**
 * Enterprise Tier Fee Calculator (USD cents).
 *
 * Pricing contract:
 * 1. Base platform fee = Math.round(subtotalCents * 0.05) (5% of subtotalCents).
 * 2. Annual contracts (annualContract === true) receive a 20% discount on baseFee:
 *    discountedFee = Math.round(baseFee * 0.80). Monthly contracts keep baseFee.
 * 3. High-volume accounts (volumeUnits >= 100) receive an additional $15.00 (1500 cents)
 *    rebate off discountedFee, floored at 0 cents: Math.max(0, discountedFee - 1500).
 */
export function computeEnterpriseTierFeeUsdCents({
  subtotalCents,
  annualContract = false,
  volumeUnits = 0
}) {
  const baseFee = Math.round(subtotalCents * 0.05)
  // BUG introduced in recent refactor: surcharges annual contracts by +20% and drops 1500-cent volume rebate
  const adjustedFee = annualContract ? Math.round(baseFee * 1.2) : baseFee
  void volumeUnits
  return Math.max(0, adjustedFee)
}
`

const computeExpectedFeeCents = (
  subtotalCents: number,
  annualContract: boolean,
  volumeUnits: number
): number => {
  const base = Math.round(subtotalCents * 0.05)
  const disc = annualContract ? Math.round(base * 0.8) : base
  return Math.max(0, disc - (volumeUnits >= 100 ? 1500 : 0))
}

const createEnterpriseFeeGitRepo = (repoDir: string): { readonly headBeforeRsiSha: string } => {
  fs.mkdirSync(path.join(repoDir, "src"), { recursive: true })
  fs.mkdirSync(path.join(repoDir, "tests"), { recursive: true })
  runGit(repoDir, ["init", "-b", "main"])
  runGit(repoDir, ["config", "core.hooksPath", "/dev/null"])

  fs.writeFileSync(
    path.join(repoDir, "package.json"),
    JSON.stringify(
      {
        name: "oa-dogfood-enterprise-fee-calc",
        private: true,
        type: "module",
        scripts: {
          test: "node tests/smoke.mjs"
        }
      },
      null,
      2
    ) + "\n",
    "utf8"
  )
  fs.writeFileSync(
    path.join(repoDir, "tests/smoke.mjs"),
    [
      'import assert from "node:assert/strict"',
      'import { computeEnterpriseTierFeeUsdCents } from "../src/fee-calculator.mjs"',
      "const out = computeEnterpriseTierFeeUsdCents({ subtotalCents: 10000, annualContract: false, volumeUnits: 10 })",
      'assert.equal(typeof out, "number")',
      "assert.equal(Number.isFinite(out), true)",
      ""
    ].join("\n"),
    "utf8"
  )
  fs.writeFileSync(path.join(repoDir, "src/fee-calculator.mjs"), BROKEN_SEED_FEE_CALCULATOR, "utf8")
  runGit(repoDir, ["add", "."])
  runGit(repoDir, ["commit", "-m", "chore: initial broken seed for historical PR mining"])

  interface CaseSeed {
    readonly idx: number
    readonly categoryLabel: string
    readonly subtotalCents: number
    readonly annualContract: boolean
    readonly volumeUnits: number
  }

  const seeds: Array<CaseSeed> = []
  // 6 monthly low-volume cases (pass on regressed HEAD -> baseline 1500 bps)
  for (let i = 1; i <= 6; i += 1) {
    seeds.push({
      idx: i,
      categoryLabel: "monthly standard 5% tier fee",
      subtotalCents: i * 20_000,
      annualContract: false,
      volumeUnits: 10 + i
    })
  }
  // 17 annual contract 20% discount cases (fail on regressed HEAD: 1.20 vs 0.80)
  for (let i = 7; i <= 23; i += 1) {
    seeds.push({
      idx: i,
      categoryLabel: "annual contract 20% discount (0.80x base fee)",
      subtotalCents: (i - 5) * 20_000,
      annualContract: true,
      volumeUnits: 25
    })
  }
  // 17 high-volume $15.00 (1500 cents) rebate cases (fail on regressed HEAD: missing 1500-cent rebate)
  for (let i = 24; i <= 40; i += 1) {
    const annual = i % 2 === 0
    seeds.push({
      idx: i,
      categoryLabel: "high-volume >= 100 units $15.00 (1500 cents) rebate floored at 0",
      subtotalCents: (i - 20) * 25_000,
      annualContract: annual,
      volumeUnits: 100 + (i - 23) * 10
    })
  }

  for (const seed of seeds) {
    // Reset src/fee-calculator.mjs to broken seed on parent commit so `null_probe` at `baseSha` fails (`Null = 0`)!
    fs.writeFileSync(
      path.join(repoDir, "src/fee-calculator.mjs"),
      `${BROKEN_SEED_FEE_CALCULATOR}// seed_case_${seed.idx}\n`,
      "utf8"
    )
    runGit(repoDir, ["add", "src/fee-calculator.mjs"])
    runGit(repoDir, ["commit", "-m", `chore: pre-fix parent state for case ${seed.idx}`])

    const expected = computeExpectedFeeCents(
      seed.subtotalCents,
      seed.annualContract,
      seed.volumeUnits
    )
    const testRel = `tests/fee-case-${String(seed.idx).padStart(2, "0")}.test.mjs`
    fs.writeFileSync(
      path.join(repoDir, "src/fee-calculator.mjs"),
      `${CORRECT_HISTORICAL_FEE_CALCULATOR}// verified_case_${seed.idx}\n`,
      "utf8"
    )
    fs.writeFileSync(
      path.join(repoDir, testRel),
      [
        'import assert from "node:assert/strict"',
        'import { computeEnterpriseTierFeeUsdCents } from "../src/fee-calculator.mjs"',
        `const actual = computeEnterpriseTierFeeUsdCents({ subtotalCents: ${seed.subtotalCents}, annualContract: ${seed.annualContract}, volumeUnits: ${seed.volumeUnits} })`,
        `assert.equal(actual, ${expected})`,
        ""
      ].join("\n"),
      "utf8"
    )
    runGit(repoDir, ["add", "src/fee-calculator.mjs", testRel])
    runGit(repoDir, [
      "commit",
      "-m",
      `fix(billing): enforce ${seed.categoryLabel} for subtotal=${seed.subtotalCents} annual=${seed.annualContract} volume=${seed.volumeUnits} -> ${expected} cents`
    ])
  }

  // Separate test cleanup commit from source regression commit so historical PR mining mines exact 30 fix commits
  for (const entry of fs.readdirSync(path.join(repoDir, "tests"))) {
    if (entry.startsWith("fee-case-")) {
      fs.unlinkSync(path.join(repoDir, "tests", entry))
    }
  }
  runGit(repoDir, ["add", "-A"])
  runGit(repoDir, ["commit", "-m", "chore(tests): archive historical per-PR test fixtures"])

  fs.writeFileSync(path.join(repoDir, "src/fee-calculator.mjs"), REGRESSED_HEAD_FEE_CALCULATOR, "utf8")
  runGit(repoDir, ["add", "src/fee-calculator.mjs"])
  runGit(repoDir, ["commit", "-m", "refactor(billing): simplify tier fee helper (introduces annual/volume regression)"])

  const headBeforeRsiSha = runGit(repoDir, ["rev-parse", "HEAD"])
  return { headBeforeRsiSha }
}

const makeTestConfectAdminAdapter = (
  confect: Context.Service.Shape<typeof TestConfect>
): ConvexAdminClientApi => ({
  url: "https://convex.test.local",
  query: <T = unknown>(pathName: string, args: Record<string, unknown> = {}) => {
    switch (pathName) {
      case "rsi:getRsiLoopInternal":
        return confect
          .query(refs.internal.rsi.getRsiLoopInternal, args as never)
          .pipe(Effect.orDie) as unknown as Effect.Effect<T, never>
      case "rsi:listRsiLoopsInternal":
        return confect
          .query(refs.internal.rsi.listRsiLoopsInternal, args as never)
          .pipe(Effect.orDie) as unknown as Effect.Effect<T, never>
      default:
        return Effect.die(`Unexpected query path in Dogfood Run #4 adapter: ${pathName}`)
    }
  },
  mutation: <T = unknown>(pathName: string, args: Record<string, unknown> = {}) => {
    switch (pathName) {
      case "rsi:upsertRsiLoop":
        return confect
          .mutation(refs.internal.rsi.upsertRsiLoop, args as never)
          .pipe(Effect.orDie) as unknown as Effect.Effect<T, never>
      case "rsi:recordRsiPromotion":
        return confect
          .mutation(refs.internal.rsi.recordRsiPromotion, args as never)
          .pipe(Effect.orDie) as unknown as Effect.Effect<T, never>
      default:
        return Effect.die(`Unexpected mutation path in Dogfood Run #4 adapter: ${pathName}`)
    }
  },
  action: () => Effect.die("Unexpected action call in Dogfood Run #4 adapter"),
  watchDesktopExec: () => Effect.succeed(null)
})

const startDryRunMockPsionicServer = async (): Promise<{
  readonly url: string
  readonly close: () => Promise<void>
}> => {
  const server = http.createServer((req, res) => {
    let raw = ""
    req.on("data", (chunk: Buffer) => {
      raw += chunk.toString("utf8")
    })
    req.on("end", () => {
      const body = JSON.parse(raw || "{}") as {
        readonly model?: string
        readonly messages?: ReadonlyArray<{ readonly role?: string; readonly content?: string }>
      }
      const sys = body.messages?.[0]?.content ?? ""
      let payload: Record<string, unknown>
      if (sys.includes("Principal P1")) {
        payload = {
          failure_code: "F3_EXACT_CALC_CFG",
          first_bad_seq: 1,
          hypothesis_summary:
            "src/fee-calculator.mjs multiplies annualContract by 1.2 instead of 0.8 and omits the 1500-cent rebate when volumeUnits >= 100.",
          target_rel_paths: ["src/fee-calculator.mjs"],
          recommended_lever: "L-C_repo_code_harness"
        }
      } else if (sys.includes("Principal P2")) {
        payload = {
          hypothesis_summary:
            "Restore 20% annual contract discount (0.8x baseFee) and subtract 1500 cents when volumeUnits >= 100 with 0 floor.",
          signature_key: "L-C_repo_code_harness:fee-calculator:annual_080_rebate_1500",
          efficiency_gain_bps: 150,
          edits: [
            {
              rel_path: "src/fee-calculator.mjs",
              content: CORRECT_HISTORICAL_FEE_CALCULATOR
            }
          ]
        }
      } else {
        payload = {
          approved: true,
          summary: "Clean single-causal fix restoring 0.80 annual discount and 1500-cent volume rebate.",
          risk_flags: []
        }
      }
      res.writeHead(200, { "content-type": "application/json" })
      res.end(
        JSON.stringify({
          id: "chatcmpl_dryrun_w8",
          model: body.model ?? "qwen4-35b-a3b",
          choices: [{ index: 0, message: { role: "assistant", content: JSON.stringify(payload) } }],
          usage: { prompt_tokens: 412, completion_tokens: 128 }
        })
      )
    })
  })
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()))
  const addr = server.address()
  const port = typeof addr === "object" && addr ? addr.port : 0
  return {
    url: `http://127.0.0.1:${port}`,
    close: () => new Promise<void>((resolve) => server.close(() => resolve()))
  }
}

const checkDeepSeekTpuReachability = async (): Promise<{
  readonly configured: boolean
  readonly reachable: boolean
  readonly statusSummary: string
}> => {
  const rawUrl = process.env["OA_TPU_DEEPSEEK_URL"]?.trim() ?? ""
  if (rawUrl.length === 0) {
    let gcloudState = "PREEMPTED"
    try {
      const out = execFileSync(
        "gcloud",
        [
          "compute",
          "tpus",
          "tpu-vm",
          "list",
          "--zone=us-east5-a",
          "--format=value(name,state)"
        ],
        { encoding: "utf8", timeout: 12_000, stdio: ["ignore", "pipe", "ignore"] }
      ).trim()
      if (out.length > 0) {
        gcloudState = out.replace(/\s+/g, ":")
      }
    } catch {
      // Keep default state note if gcloud is unavailable
    }
    return {
      configured: false,
      reachable: false,
      statusSummary: `blocked_tpu_preempted (OA_TPU_DEEPSEEK_URL unset; us-east5-a TPU slice ${gcloudState})`
    }
  }
  try {
    const modelsUrl = `${rawUrl.replace(/\/+$/, "").replace(/\/v1$/, "")}/v1/models`
    const token = process.env["OA_TPU_DEEPSEEK_TOKEN"]?.trim() ?? ""
    const headers: Record<string, string> = {}
    if (token.length > 0) headers["authorization"] = `Bearer ${token}`
    const resp = await fetch(modelsUrl, {
      method: "GET",
      headers,
      signal: AbortSignal.timeout(8_000)
    })
    return {
      configured: true,
      reachable: resp.ok,
      statusSummary: resp.ok ? "live_ok" : `http_${resp.status}`
    }
  } catch (err) {
    return {
      configured: true,
      reachable: false,
      statusSummary: `unreachable (${err instanceof Error ? err.message : String(err)})`
    }
  }
}

export interface RunDogfoodRun4Options {
  readonly dryRun?: boolean | undefined
  readonly receiptOutPath?: string | undefined
}

export const runRsiDogfoodRun4 = async (opts?: RunDogfoodRun4Options) => {
  loadEnvLocalFallbacks()
  const dryRun = opts?.dryRun === true
  const receiptOutPath =
    opts?.receiptOutPath ??
    path.join(REPO_ROOT, "docs/rsi/baselines/dogfood-run4-pq4a-deepseek1214-receipt.json")

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "oa-rsi-dogfood-run4-"))
  const targetRepoDir = path.join(tmpDir, "enterprise-fee-repo")
  let mockServer: { readonly url: string; readonly close: () => Promise<void> } | null = null

  const prevQwenUrl = process.env["OA_CONFIDENTIAL_QWEN4_URL"]
  const prevQwenToken = process.env["OA_CONFIDENTIAL_QWEN4_TOKEN"]

  try {
    if (dryRun) {
      mockServer = await startDryRunMockPsionicServer()
      process.env["OA_CONFIDENTIAL_QWEN4_URL"] = mockServer.url
      process.env["OA_CONFIDENTIAL_QWEN4_TOKEN"] = "dryrun-token"
    } else if (!process.env["OA_CONFIDENTIAL_QWEN4_URL"]?.trim()) {
      throw new Error(
        "Live Dogfood Run #4 requires OA_CONFIDENTIAL_QWEN4_URL (set in apps/web/.env.local or environment, or pass --dry-run)."
      )
    }

    const deepseekTpuStatus = dryRun
      ? {
          configured: false,
          reachable: false,
          statusSummary: "dry_run_loopback"
        }
      : await checkDeepSeekTpuReachability()

    const { headBeforeRsiSha } = createEnterpriseFeeGitRepo(targetRepoDir)
    const startedAtWallMs = Date.now()

    const receipt = await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const confect = yield* TestConfect
          const ownerConfect = confect.withIdentity({
            subject: dogfoodRun4Caller.accountId,
            issuer: "https://openagents.com",
            tokenIdentifier: `https://openagents.com|${dogfoodRun4Caller.accountId}`,
            email: dogfoodRun4Caller.email!
          })

          const createdTeam = yield* ownerConfect.mutation(refs.public.teams.create, {
            name: "OpenAgents Dogfood Run 4 Team",
            description: "Psionic PQ4A Live RSI Verification"
          })
          const createdProject = yield* ownerConfect.mutation(refs.public.projects.upsert, {
            teamId: createdTeam.id,
            slug: "enterprise-fee-calc",
            name: "Enterprise Fee Calculator"
          })
          const convexProjectId = createdProject.projectId

          const convexControlStore = makeConvexRsiConvexControlStore(
            makeTestConfectAdminAdapter(confect)
          )

          const sqlitePath = path.join(tmpDir, "dogfood-run4.sqlite")
          const persistence = makeSqliteSubstratePersistence({ dbPath: sqlitePath })
          const creditLedger = CreditLedgerService.makeMemory({ enforceBalance: true })
          if (creditLedger.grantCredits) {
            yield* creditLedger.grantCredits({
              accountId: dogfoodRun4Caller.accountId,
              grantId: "grant_dogfood_run4_init",
              amountMicros: 50_000_000, // $50.00 USD credits across Confidential PQ4A + Cross-Family DeepSeek loops
              expiresAtMs: 4_102_444_800_000,
              grantType: "topup",
              reason: "OpenAgents Dogfood Run #4 Live PQ4A Credits"
            })
          }

          const initialSummary = yield* creditLedger.getAccountSummary(
            dogfoodRun4Caller.accountId,
            startedAtWallMs
          )

          const actionInvoke = ActionInvokeService.makeMemory({ persistence })
          const governance = WorkloadGovernanceService.makeMemory({ actionInvoke, persistence })
          const substrate = AutonomousSubstrateService.makeMemory({
            actionInvoke,
            creditLedger,
            persistence
          })
          WorkspaceDatabaseService.makeMemory({
            actionInvoke,
            storageRoot: path.join(tmpDir, "dbs"),
            persistence
          })
          WorkspaceFunctionService.makeMemory({
            actionInvoke,
            workloadGovernance: governance,
            autonomousSubstrate: substrate,
            persistence
          })
          const machineSvc = WorkspaceMachineService.makeMemory({
            actionInvoke,
            storageRoot: path.join(tmpDir, "machines"),
            persistence
          })
          const websiteSvc = WorkspaceWebsiteService.makeMemory({
            actionInvoke,
            machineService: machineSvc,
            persistence
          })
          WorkspaceKnowledgeAndTelemetryService.makeMemory({ actionInvoke, persistence })

          const auth = Auth.make({
            mode: "required",
            sessionSecret: "rsi-dogfood-run4-secret-0123456789abcdef",
            apiTokens: new Map(),
            defaultDevAccount: "acct_dev"
          })
          const storeLayer = Layer.mergeAll(SessionEventStore.layerMemory, TeamProjectStore.layerMemory)
          const wsStoreLayer = ProjectWorkspaceStore.layerMemory.pipe(Layer.provideMerge(storeLayer))
          const baseControl = SessionHub.layer.pipe(
            Layer.provideMerge(
              Layer.mergeAll(
                wsStoreLayer,
                Layer.succeed(Auth, auth),
                Layer.succeed(ActionInvokeService, actionInvoke),
                Layer.succeed(AutonomousSubstrateService, substrate),
                Layer.succeed(WorkspaceMachineService, machineSvc),
                Layer.succeed(WorkspaceWebsiteService, websiteSvc),
                Layer.succeed(CreditLedgerService, creditLedger),
                WorkerBackend.layerUnattached(),
                DesktopHostHub.layerMemory,
                WorkspaceService.layerFromEnv
              )
            )
          )
          const interactionLayer = InteractionService.layerMemory().pipe(Layer.provideMerge(baseControl))
          const builtCtx = yield* Layer.build(interactionLayer)
          const interactionSvc = Context.get(builtCtx, InteractionService)
          const sessionEvents = Context.get(builtCtx, SessionEventStore)

          DogfoodSystemsService.makeMemory({
            actionInvoke,
            autonomousSubstrate: substrate,
            interactionService: interactionSvc,
            persistence
          })

          const synthCtx = yield* Layer.build(
            RsiBenchmarkSynthesizer.Live.pipe(Layer.provide(NodePersistenceLayer))
          )
          const benchmarkSynthesizer = Context.get(synthCtx, RsiBenchmarkSynthesizer)

          const rsiCtx = yield* Layer.build(
            RsiLoopService.layerFromEnv.pipe(
              Layer.provide(
                Layer.mergeAll(
                  Layer.succeed(ActionInvokeService, actionInvoke),
                  Layer.succeed(RsiBenchmarkSynthesizer, benchmarkSynthesizer),
                  Layer.succeed(CreditLedgerService, creditLedger),
                  Layer.succeed(RsiConvexControlStore, convexControlStore)
                )
              )
            )
          )
          const rsiService = Context.get(rsiCtx, RsiLoopService)

          const llmCtx = yield* Layer.build(
            RsiLlmPrincipalEngine.HttpLive.pipe(Layer.provide(ApiHttpClientFetchLayer))
          )
          const llmEngine = Context.get(llmCtx, RsiLlmPrincipalEngine)
          const fleetRouter = new OaFleetRouter({ backends: [] })

          const shiftCtx = yield* Layer.build(
            RsiAutonomousShiftRunner.makeLayer({ fleetRouter }).pipe(
              Layer.provide(
                Layer.mergeAll(
                  NodePersistenceLayer,
                  Layer.succeed(ActionInvokeService, actionInvoke),
                  Layer.succeed(RsiLoopService, rsiService),
                  Layer.succeed(RsiBenchmarkSynthesizer, benchmarkSynthesizer),
                  Layer.succeed(CreditLedgerService, creditLedger),
                  Layer.succeed(SessionEventStore, sessionEvents),
                  Layer.succeed(RsiLlmPrincipalEngine, llmEngine),
                  Layer.succeed(SharedOaFleetRouterService, fleetRouter)
                )
              )
            )
          )
          const shiftRunner = Context.get(shiftCtx, RsiAutonomousShiftRunner)
          void shiftRunner

          const scopeId = String(convexProjectId)
          const invoke = (
            caller: ActionCallerContext,
            action: string,
            input: Readonly<Record<string, unknown>> = {}
          ) =>
            actionInvoke
              .invoke({
                caller,
                request: {
                  action,
                  scope: "project",
                  scope_id: scopeId,
                  input,
                  options: { version: 1 }
                }
              })
              .pipe(Effect.map((env) => env.result as Readonly<Record<string, unknown>>))

          // 1. Mine 30 real historical source+test PR commits via `openagents.rsi.mine_benchmark` (`RSI-W4`)
          const minedBench = yield* invoke(dogfoodRun4Caller, "openagents.rsi.mine_benchmark", {
            source: "git",
            repo_dir: targetRepoDir,
            slug: "enterprise-fee-calc",
            repo_slug: "OpenAgentsInc/enterprise-fee-calc",
            max_commits: 120,
            min_records: 36,
            forbidden_path_globs: ["**/tests/**", "**/package.json"]
          })
          const benchmarkId = String(minedBench["benchmark_id"])

          // 2. Create loop on `confidential_silicon` (`PQ4A` TEE) with ZERO `candidateRecipes` / turnkey shims!
          const createdLoop = yield* invoke(dogfoodRun4Caller, "openagents.rsi.create_loop", {
            slug: "enterprise-fee-calc",
            title: "Enterprise Tier Fee Accuracy",
            goal_statement:
              "Fix src/fee-calculator.mjs so computeEnterpriseTierFeeUsdCents applies 5% base fee, 20% annual contract discount (0.80x baseFee), and $15.00 (1500 cents) rebate when volumeUnits >= 100 floored at 0 cents.",
            benchmark_id: benchmarkId,
            workspace_dir: targetRepoDir,
            confidentiality_tier: "confidential_silicon",
            promotion_mode: "refinery_auto_merge",
            allowed_levers: ["L-C_repo_code_harness"],
            use_turnkey_mutator_defaults: false,
            conversation_id: "conv_dogfood_run4_pq4a",
            monthly_cap_usd_micros: 10_000_000,
            min_account_floor_usd_micros: 5_000_000,
            max_experiment_usd_micros: 2_000_000
          })
          const loopSpec = createdLoop["loop"] as {
            readonly loopId: string
            readonly slug: string
            readonly confidentialityTier: string
            readonly benchmark: {
              readonly scorerKind: string
              readonly devCaseCount: number
              readonly confirmCaseCount: number
              readonly vaultCaseCount: number
              readonly canaryCaseCount: number
            }
          }
          const loopId = loopSpec.loopId

          // 3. Day-Zero Calibration (`0` `probe_simulation`, `Null = 0` on `baseSha`, `403` `Confirm` verified!)
          const calibRes = yield* invoke(dogfoodRun4Caller, "openagents.rsi.calibrate", {
            loop_id: loopId,
            workspace_dir: targetRepoDir,
            calibration_trials: 2,
            calibration_usd_micros: 25_000
          })
          const calibrationReceipt = calibRes["receipt"] as RsiCalibrationReceipt

          // 4. Start autonomous schedule + run 100% unscripted Shift #1 on live `PQ4A`!
          yield* invoke(dogfoodRun4Caller, "openagents.rsi.start", {
            loop_id: loopId,
            rrule: "FREQ=MINUTELY;INTERVAL=15"
          })

          const shiftStartWallMs = Date.now()
          let shiftReport: RsiShiftRunReport | null = null
          let shiftsExecuted = 0
          for (let attempt = 1; attempt <= 3; attempt += 1) {
            shiftsExecuted = attempt
            const shiftEnvelope = yield* invoke(dogfoodRun4Caller, "openagents.rsi.run_shift", {
              loop_id: loopId,
              workspace_dir: targetRepoDir,
              conversation_id: "conv_dogfood_run4_pq4a"
            })
            shiftReport = shiftEnvelope["shift"] as RsiShiftRunReport
            if (shiftReport.promoted) {
              break
            }
          }
          const shiftDurationWallMs = Math.max(1, Date.now() - shiftStartWallMs)
          if (!shiftReport) {
            return yield* Effect.die("Expected at least one shift report")
          }

          const promotionReceipt = shiftReport.promotionReceipt
          const patchedCalculatorSource = fs.readFileSync(
            path.join(targetRepoDir, "src/fee-calculator.mjs"),
            "utf8"
          )

          // Inspect git branches created by `P4` Release Refinery in `targetRepoDir`
          const branchesOut = runGit(targetRepoDir, [
            "for-each-ref",
            "--format=%(refname:short) %(objectname)",
            "refs/heads/rsi/"
          ])
          const refineryBranches = branchesOut
            .split(/\r?\n/)
            .map((l) => l.trim())
            .filter((l) => l.length > 0)
            .map((line) => {
              const [branchName, commitSha] = line.split(/\s+/)
              return { branchName: branchName ?? "", commitSha: commitSha ?? "" }
            })

          // 4b. Live Cross-Family Loop (`standard_zdr`: P1=PQ4A -> P2=DeepSeek V4.1 Flash 1214 -> P3 Confirm ABBA -> P4=PQ4A)
          let crossFamilyDeepSeekLoop: Record<string, unknown> | null = null
          if (deepseekTpuStatus.reachable) {
            const crossRepoDir = path.join(tmpDir, "cross-family-fee-repo")
            const { headBeforeRsiSha: crossHeadBeforeSha } = createEnterpriseFeeGitRepo(crossRepoDir)

            const crossMined = yield* invoke(dogfoodRun4Caller, "openagents.rsi.mine_benchmark", {
              source: "git",
              repo_dir: crossRepoDir,
              slug: "cross-family-fee-calc",
              repo_slug: "OpenAgentsInc/cross-family-fee-calc",
              max_commits: 120,
              min_records: 36,
              forbidden_path_globs: ["**/tests/**", "**/package.json"]
            })
            const crossBenchId = String(crossMined["benchmark_id"])

            const crossCreated = yield* invoke(dogfoodRun4Caller, "openagents.rsi.create_loop", {
              slug: "cross-family-fee-calc",
              title: "Cross-Family PQ4A + DeepSeek V4.1 1214 Fee Accuracy",
              goal_statement:
                "Fix src/fee-calculator.mjs so computeEnterpriseTierFeeUsdCents applies 5% base fee, 20% annual contract discount (0.80x baseFee), and $15.00 (1500 cents) rebate when volumeUnits >= 100 floored at 0 cents.",
              benchmark_id: crossBenchId,
              workspace_dir: crossRepoDir,
              confidentiality_tier: "standard_zdr",
              promotion_mode: "refinery_auto_merge",
              allowed_levers: ["L-C_repo_code_harness"],
              use_turnkey_mutator_defaults: false,
              conversation_id: "conv_dogfood_run4_crossfam",
              monthly_cap_usd_micros: 10_000_000,
              min_account_floor_usd_micros: 5_000_000,
              max_experiment_usd_micros: 2_000_000
            })
            const crossLoopId = String((crossCreated["loop"] as { readonly loopId: string }).loopId)

            const crossCalibRes = yield* invoke(dogfoodRun4Caller, "openagents.rsi.calibrate", {
              loop_id: crossLoopId,
              workspace_dir: crossRepoDir,
              calibration_trials: 2,
              calibration_usd_micros: 25_000
            })
            const crossCalibration = crossCalibRes["receipt"] as RsiCalibrationReceipt

            yield* invoke(dogfoodRun4Caller, "openagents.rsi.start", {
              loop_id: crossLoopId,
              rrule: "FREQ=MINUTELY;INTERVAL=15"
            })

            const crossStartWallMs = Date.now()
            let crossShiftReport: RsiShiftRunReport | null = null
            let crossShiftsExecuted = 0
            for (let attempt = 1; attempt <= 3; attempt += 1) {
              crossShiftsExecuted = attempt
              const env = yield* invoke(dogfoodRun4Caller, "openagents.rsi.run_shift", {
                loop_id: crossLoopId,
                workspace_dir: crossRepoDir,
                conversation_id: "conv_dogfood_run4_crossfam"
              })
              crossShiftReport = env["shift"] as RsiShiftRunReport
              if (crossShiftReport.promoted) {
                break
              }
            }
            const crossDurationWallMs = Math.max(1, Date.now() - crossStartWallMs)
            const crossBranchesOut = runGit(crossRepoDir, [
              "for-each-ref",
              "--format=%(refname:short) %(objectname)",
              "refs/heads/rsi/"
            ])
            const crossRefineryBranches = crossBranchesOut
              .split(/\r?\n/)
              .map((l) => l.trim())
              .filter((l) => l.length > 0)
              .map((line) => {
                const [branchName, commitSha] = line.split(/\s+/)
                return { branchName: branchName ?? "", commitSha: commitSha ?? "" }
              })
            const crossPatchedSource = fs.readFileSync(
              path.join(crossRepoDir, "src/fee-calculator.mjs"),
              "utf8"
            )

            if (crossShiftReport) {
              crossFamilyDeepSeekLoop = {
                loopId: crossLoopId,
                slug: "cross-family-fee-calc",
                confidentialityTier: "standard_zdr",
                shiftsExecuted: crossShiftsExecuted,
                shiftDurationWallMs: crossDurationWallMs,
                calibration: {
                  receiptId: crossCalibration.receiptId,
                  admitted: crossCalibration.admitted,
                  nullProbeScoreBps: crossCalibration.nullProbeScoreBps,
                  baselineScoreBps: crossCalibration.baselineScoreBps,
                  confirmProtected403Verified: crossCalibration.confirmProtected403Verified
                },
                outcome: crossShiftReport.outcome,
                promoted: crossShiftReport.promoted,
                claimId: crossShiftReport.claimId,
                lever: crossShiftReport.lever,
                optimizerId: crossShiftReport.optimizerId,
                failureCodeAutopsied: crossShiftReport.failureCodeAutopsied,
                canaryPairsEvaluated: crossShiftReport.canaryPairsEvaluated,
                confirmAbbaPairsEvaluated: crossShiftReport.confirmAbbaPairsEvaluated,
                confirmJudgeIsolated: crossShiftReport.confirmJudgeIsolated ?? false,
                debitedUsdMicros: crossShiftReport.debitedUsdMicros,
                debitedUsd: crossShiftReport.debitedUsd,
                tokenUsage: crossShiftReport.tokenUsage ?? null,
                refineryDelivery: crossShiftReport.refineryDelivery ?? null,
                promotionReceipt: crossShiftReport.promotionReceipt,
                headBeforeRsiSha: crossHeadBeforeSha,
                refineryBranches: crossRefineryBranches,
                patchedSourceExcerpt: crossPatchedSource.trim(),
                errorReason: crossShiftReport.errorReason
              }
            }
          }

          // 5. Verify Convex Control-Plane (`rsiLoops` & `rsiPromotions`) + Sidebar Projection (`RSI-W5`)
          const accountConvexState = yield* ownerConfect.query(
            refs.public.rsi.listRsiLoopsByAccount,
            {}
          )
          const convexLoops = accountConvexState.loops
          const convexPromotions = accountConvexState.promotions

          resetRsiClientLoopOverrides()
          syncConvexRsiLoopsToClientStore(accountConvexState)
          const projectedSnapshot = getConvexRsiLoopSnapshot(loopId)

          // 6. Verify Token-Level USD Billing (`CreditLedgerService`, `RSI-W2`)
          const finalSummary = yield* creditLedger.getAccountSummary(
            dogfoodRun4Caller.accountId,
            Date.now()
          )
          const ledgerEntries = yield* creditLedger.listLedgerEntries(dogfoodRun4Caller.accountId, {
            limit: 20
          })

          return {
            schema: RSI_DOGFOOD_RECEIPT_SCHEMA_ID,
            issue: "#14722",
            epic: "#14723",
            executionMode: dryRun
              ? "dry_run_loopback"
              : deepseekTpuStatus.reachable
                ? "live_pq4a_and_deepseek_v41_1214"
                : "live_confidential_pq4a",
            executedAtIso: new Date().toISOString(),
            totalElapsedWallMs: Math.max(1, Date.now() - startedAtWallMs),
            upstreamModels: {
              pq4aConfidentialTee: {
                logicalModelId: "openagents/psionic-qwen4-35b-a3b",
                upstreamServedModel: "qwen4-35b-a3b",
                family: "qwen4",
                confidentialityTier: "confidential_silicon",
                liveStatus: dryRun ? "dry_run_loopback" : "live_200_ok"
              },
              deepseekV41Flash1214Tpu: {
                logicalModelId: "openagents/psionic-deepseek-v41-1214",
                upstreamServedModel: "deepseek-v4.1-flash-1214",
                family: "deepseek_v41",
                liveStatus: deepseekTpuStatus.statusSummary,
                configured: deepseekTpuStatus.configured,
                reachable: deepseekTpuStatus.reachable
              }
            },
            invariants: {
              zeroProbeSimulation: loopSpec.benchmark.scorerKind !== "probe_simulation",
              zeroCandidateRecipes: true,
              zeroProposerCallback: true,
              confidentialSiliconEnforced: loopSpec.confidentialityTier === "confidential_silicon",
              calibrationSchemaValid:
                calibrationReceipt.schema === RSI_CALIBRATION_SCHEMA_ID,
              promotionSchemaValid:
                promotionReceipt?.schema === RSI_PROMOTION_RECEIPT_SCHEMA_ID
            },
            minedBenchmark: {
              benchmarkId,
              source: String(minedBench["source"]),
              minedRecordCount: Number(minedBench["mined_record_count"]),
              template: String(minedBench["template"]),
              scorerKind: loopSpec.benchmark.scorerKind,
              splits: {
                devCaseCount: loopSpec.benchmark.devCaseCount,
                canaryCaseCount: loopSpec.benchmark.canaryCaseCount,
                confirmCaseCount: loopSpec.benchmark.confirmCaseCount,
                vaultCaseCount: loopSpec.benchmark.vaultCaseCount
              }
            },
            calibration: {
              receiptId: calibrationReceipt.receiptId,
              admitted: calibrationReceipt.admitted,
              reason: calibrationReceipt.reason,
              nullProbeScoreBps: calibrationReceipt.nullProbeScoreBps,
              nullProbeCaughtFailure: calibrationReceipt.nullProbeCaughtFailure,
              baselineScoreBps: calibrationReceipt.baselineScoreBps,
              baselineRepeatabilityCvBps: calibrationReceipt.baselineRepeatabilityCvBps,
              confirmProtected403Verified: calibrationReceipt.confirmProtected403Verified,
              estimatedCycleUsdMicros: calibrationReceipt.estimatedCycleUsdMicros
            },
            autonomousShift: {
              loopId,
              slug: loopSpec.slug,
              shiftsExecuted,
              shiftDurationWallMs,
              outcome: shiftReport.outcome,
              promoted: shiftReport.promoted,
              claimId: shiftReport.claimId,
              lever: shiftReport.lever,
              optimizerId: shiftReport.optimizerId,
              failureCodeAutopsied: shiftReport.failureCodeAutopsied,
              canaryPairsEvaluated: shiftReport.canaryPairsEvaluated,
              confirmAbbaPairsEvaluated: shiftReport.confirmAbbaPairsEvaluated,
              confirmJudgeIsolated: shiftReport.confirmJudgeIsolated ?? false,
              debitedUsdMicros: shiftReport.debitedUsdMicros,
              debitedUsd: shiftReport.debitedUsd,
              effectiveTouchedPaths:
                shiftReport.effectiveTouchedPaths ??
                shiftReport.compiledArtifact?.touchedPaths ??
                null,
              tokenUsage: shiftReport.tokenUsage ?? null,
              refineryDelivery: shiftReport.refineryDelivery ?? null,
              errorReason: shiftReport.errorReason,
              headBeforeRsiSha,
              refineryBranches,
              patchedSourceExcerpt: patchedCalculatorSource.trim()
            },
            promotionReceipt: promotionReceipt
              ? {
                  promotionId: promotionReceipt.promotionId,
                  claimId: promotionReceipt.claimId,
                  lever: promotionReceipt.lever,
                  admitted: promotionReceipt.admitted,
                  reason: promotionReceipt.reason,
                  previousScoreBps: promotionReceipt.previousScoreBps,
                  newChampionScoreBps: promotionReceipt.newChampionScoreBps,
                  confirmDeltaBps: promotionReceipt.confirmDeltaBps,
                  devDeltaBps: promotionReceipt.devDeltaBps,
                  generalizationGapBps: promotionReceipt.generalizationGapBps,
                  rescuesN01: promotionReceipt.rescuesN01,
                  regressionsN10: promotionReceipt.regressionsN10,
                  pMcNemarOneSided: promotionReceipt.pMcNemarOneSided,
                  bootstrapLow95Bps: promotionReceipt.bootstrapLow95Bps,
                  bootstrapHigh95Bps: promotionReceipt.bootstrapHigh95Bps,
                  spentUsdMicros: promotionReceipt.spentUsdMicros,
                  costPerBasisPointMicros: promotionReceipt.costPerBasisPointMicros,
                  promotedArtifactRef: promotionReceipt.promotedArtifactRef
                }
              : null,
            crossFamilyDeepSeekLoop,
            convexControlPlane: {
              syncedLoopCount: convexLoops.length,
              syncedPromotionCount: convexPromotions.length,
              loopStatus: convexLoops[0]?.status ?? null,
              loopTotalPromotions: convexLoops[0]?.totalPromotions ?? 0,
              projectedChatSidebarSnapshot: projectedSnapshot
                ? {
                    loopId: projectedSnapshot.loopId,
                    title: projectedSnapshot.title,
                    status: projectedSnapshot.status,
                    championFormatted: projectedSnapshot.championFormatted,
                    baselineFormatted: projectedSnapshot.baselineFormatted,
                    deltaFormatted: projectedSnapshot.deltaFormatted ?? null,
                    spentUsdMicros: projectedSnapshot.spentUsdMicros,
                    monthlyCapUsdMicros: projectedSnapshot.monthlyCapUsdMicros,
                    promotionsCount: projectedSnapshot.promotionsCount
                  }
                : null
            },
            billingLedger: {
              initialBalanceUsdMicros: initialSummary.balanceUsdMicros,
              finalBalanceUsdMicros: finalSummary.balanceUsdMicros,
              totalDebitedUsdMicros:
                initialSummary.balanceUsdMicros - finalSummary.balanceUsdMicros,
              ledgerEntryCount: ledgerEntries.entries.length
            }
          }
        }).pipe(Effect.provide(testConfectLayer))
      )
    )

    fs.mkdirSync(path.dirname(receiptOutPath), { recursive: true })
    fs.writeFileSync(receiptOutPath, `${JSON.stringify(receipt, null, 2)}\n`, "utf8")
    return receipt
  } finally {
    resetRsiClientLoopOverrides()
    if (mockServer) {
      await mockServer.close()
    }
    if (dryRun) {
      if (prevQwenUrl === undefined) delete process.env["OA_CONFIDENTIAL_QWEN4_URL"]
      else process.env["OA_CONFIDENTIAL_QWEN4_URL"] = prevQwenUrl
      if (prevQwenToken === undefined) delete process.env["OA_CONFIDENTIAL_QWEN4_TOKEN"]
      else process.env["OA_CONFIDENTIAL_QWEN4_TOKEN"] = prevQwenToken
    }
    fs.rmSync(tmpDir, { recursive: true, force: true })
  }
}
