/**
 * Layer 2 — System One Observation-Backed Narrow Requirement Verification & Single
 * Bounded Repair Pass (`Probe v4`, SO-06).
 *
 * Implements the 3-stage verification pipeline:
 * 1. `extractRequirements(objective)` — deterministically parses atomic verifiable
 *    requirements (explicit file artifacts, explicit verification commands, and clauses).
 * 2. `runVerificationChecks(cwd, requirements, options)` — runs real bounded host
 *    observations (file existence/non-empty checks, git diff/status, and optional
 *    explicit check commands with hard OS timeouts). Never trusts unverified prose.
 * 3. `judgeRequirementsDecision(endpoint, input, settings, store)` — packs ONE
 *    `state_sees_no_questions` Nemotron `noul` read with one narrow question per
 *    requirement over the observed outputs, and builds a targeted repair prompt
 *    strictly bounded to `maxRepairPasses = 1`.
 */
import { execFile } from "node:child_process"
import crypto from "node:crypto"
import fs from "node:fs"
import path from "node:path"
import * as Effect from "effect/Effect"
import * as Option from "effect/Option"
import {
  NEMOTRON_3_5_DECISION_8B_BF16_MODEL_ID,
  isNoulAnswer,
  requestSystemOneDecision,
  type DecisionEndpoint,
  type SystemOneQuestion
} from "@openagentsinc/agent/providers/systemOneDecision.ts"
import {
  DEFAULT_DECISION_GATE_SETTINGS,
  type DecisionAuditReceipt,
  type DecisionAuditStore,
  type DecisionGateSettings
} from "../chat/decisionGate.ts"

export const DEFAULT_MAX_REPAIR_PASSES = 1
export const DEFAULT_VERIFY_CMD_TIMEOUT_MS = 15_000

export interface ExtractedRequirement {
  readonly id: string
  readonly kind: "file_artifact" | "command_check" | "clause"
  readonly text: string
  readonly targetPath?: string | undefined
  readonly command?: string | undefined
}

export interface VerificationObservation {
  readonly requirementId: string
  readonly kind: ExtractedRequirement["kind"]
  readonly observedOk: boolean
  readonly summary: string
  readonly excerpt: string
}

export interface RequirementVerdict {
  readonly requirement: ExtractedRequirement
  readonly observation?: VerificationObservation | undefined
  readonly satisfied: boolean
  readonly probability: number
}

export interface VerificationJudgeResult {
  readonly verified: boolean
  readonly verdicts: ReadonlyArray<RequirementVerdict>
  readonly failedRequirements: ReadonlyArray<RequirementVerdict>
  readonly shouldRepair: boolean
  readonly repairPrompt?: string | undefined
  readonly fallback: boolean
  readonly latencyMs: number
  readonly receipt: DecisionAuditReceipt
}

const KNOWN_CMD_PREFIX =
  /^(?:pnpm|npm|yarn|bun|pytest|python3?|cargo|go\s+test|vitest|node|bash|sh|make)\b/

export function extractRequirements(
  objective: string,
  options: { readonly benchmarkCmd?: string | undefined } = {}
): ReadonlyArray<ExtractedRequirement> {
  const reqs: Array<ExtractedRequirement> = []
  const seen = new Set<string>()
  let idx = 0

  const add = (req: Omit<ExtractedRequirement, "id">): void => {
    const key = `${req.kind}:${req.targetPath ?? req.command ?? req.text.toLowerCase()}`
    if (seen.has(key) || reqs.length >= 8) return
    seen.add(key)
    reqs.push({ id: `req_${idx++}`, ...req })
  }

  if (options.benchmarkCmd && options.benchmarkCmd.trim().length > 0) {
    const cmd = options.benchmarkCmd.trim()
    add({
      kind: "command_check",
      text: `Verification command passes: ${cmd}`,
      command: cmd
    })
  }

  // Extract backtick-quoted commands first
  const backtickRegex = /`([^`]{3,120})`/g
  let m = backtickRegex.exec(objective)
  while (m !== null) {
    const inner = (m[1] ?? "").trim()
    if (KNOWN_CMD_PREFIX.test(inner)) {
      add({ kind: "command_check", text: `Command passes: ${inner}`, command: inner })
    }
    m = backtickRegex.exec(objective)
  }

  // Extract explicit relative file paths (e.g. fix.txt, src/auth.ts)
  const fileMatches = objective.match(/(?<![A-Za-z0-9_/:])([A-Za-z0-9_.-]+(?:\/[A-Za-z0-9_.-]+)*\.[A-Za-z0-9]{1,8})\b/g) ?? []
  for (const raw of fileMatches) {
    const clean = raw.replace(/^\.\//, "")
    if (
      clean.includes("..") ||
      clean.startsWith(".") ||
      clean.startsWith("http") ||
      clean.endsWith(".com") ||
      clean.endsWith(".org")
    ) {
      continue
    }
    const ext = clean.slice(clean.lastIndexOf(".") + 1)
    if (/^\d+$/.test(ext)) continue
    add({
      kind: "file_artifact",
      text: `File artifact '${clean}' exists and reflects the requested change`,
      targetPath: clean
    })
  }

  // Extract bullet / numbered / semicolon clauses
  const lines = objective
    .split(/\n+|(?<=[.;])\s+/)
    .map((line) => line.replace(/^\s*(?:[-*•]|\d+[.)])\s*/, "").trim())
    .filter((line) => line.length >= 12)
  for (const line of lines) {
    if (reqs.length >= 8) break
    add({ kind: "clause", text: line.slice(0, 240) })
  }

  if (reqs.length === 0 && objective.trim().length > 0) {
    add({ kind: "clause", text: objective.trim().slice(0, 240) })
  }

  return reqs
}

function runShellCheck(
  cwd: string,
  command: string,
  timeoutMs: number
): Effect.Effect<{ readonly ok: boolean; readonly exitCode: number; readonly output: string }> {
  return Effect.callback((resume) => {
    const child = execFile(
      "/bin/sh",
      ["-lc", command],
      {
        cwd,
        timeout: timeoutMs,
        maxBuffer: 512 * 1024,
        env: { ...process.env, GIT_TERMINAL_PROMPT: "0" }
      },
      (err, stdout, stderr) => {
        const combined = `${stdout ?? ""}${stderr ? `\n${stderr}` : ""}`.trim()
        const clipped = combined.length > 1_200 ? combined.slice(-1_200) : combined
        const code = err && typeof err.code === "number" ? err.code : err ? 1 : 0
        resume(Effect.succeed({ ok: err === null, exitCode: code, output: clipped }))
      }
    )
    return Effect.sync(() => {
      try {
        child.kill("SIGKILL")
      } catch {
        // Ignore
      }
    })
  })
}

/**
 * Run real host observations for extracted requirements (workspace-confined file checks
 * plus optional bounded shell checks).
 */
export const runVerificationChecks = (
  cwd: string,
  requirements: ReadonlyArray<ExtractedRequirement>,
  options: {
    readonly allowCommands?: boolean | undefined
    readonly commandTimeoutMs?: number | undefined
  } = {}
): Effect.Effect<ReadonlyArray<VerificationObservation>> =>
  Effect.gen(function* () {
    const resolvedRoot = path.resolve(cwd)
    const allowCommands = options.allowCommands === true
    const timeoutMs = options.commandTimeoutMs ?? DEFAULT_VERIFY_CMD_TIMEOUT_MS
    const observations: Array<VerificationObservation> = []

    for (const req of requirements) {
      if (req.kind === "file_artifact" && req.targetPath) {
        const abs = path.resolve(resolvedRoot, req.targetPath)
        const inside = abs === resolvedRoot || abs.startsWith(`${resolvedRoot}${path.sep}`)
        if (!inside) {
          observations.push({
            requirementId: req.id,
            kind: req.kind,
            observedOk: false,
            summary: `Path '${req.targetPath}' escapes workspace root.`,
            excerpt: ""
          })
          continue
        }
        try {
          const stat = fs.statSync(abs)
          if (!stat.isFile()) {
            observations.push({
              requirementId: req.id,
              kind: req.kind,
              observedOk: false,
              summary: `Path '${req.targetPath}' is not a regular file.`,
              excerpt: ""
            })
          } else {
            const content = fs.readFileSync(abs, "utf8")
            const nonEmpty = content.trim().length > 0
            observations.push({
              requirementId: req.id,
              kind: req.kind,
              observedOk: nonEmpty,
              summary: nonEmpty
                ? `File '${req.targetPath}' exists (${stat.size} bytes).`
                : `File '${req.targetPath}' exists but is empty.`,
              excerpt: content.slice(0, 600)
            })
          }
        } catch {
          observations.push({
            requirementId: req.id,
            kind: req.kind,
            observedOk: false,
            summary: `File '${req.targetPath}' does NOT exist on disk.`,
            excerpt: ""
          })
        }
      } else if (req.kind === "command_check" && req.command) {
        if (!allowCommands) {
          observations.push({
            requirementId: req.id,
            kind: req.kind,
            observedOk: true,
            summary: `Command check '${req.command}' deferred (command execution disabled).`,
            excerpt: ""
          })
          continue
        }
        const run = yield* runShellCheck(resolvedRoot, req.command, timeoutMs)
        observations.push({
          requirementId: req.id,
          kind: req.kind,
          observedOk: run.ok,
          summary: run.ok
            ? `Command '${req.command}' exited 0.`
            : `Command '${req.command}' FAILED (exit ${run.exitCode}).`,
          excerpt: run.output
        })
      }
    }

    return observations
  })

export function buildTargetedRepairPrompt(
  objective: string,
  failed: ReadonlyArray<RequirementVerdict>
): string {
  const bullets = failed.map((v) => {
    const obs = v.observation ? ` [observed: ${v.observation.summary}]` : ""
    const tail =
      v.observation && v.observation.excerpt.length > 0
        ? `\n    Evidence: ${v.observation.excerpt.replace(/\s+/g, " ").slice(0, 220)}`
        : ""
    return `- (${v.requirement.id}, p=${v.probability.toFixed(2)}) ${v.requirement.text}${obs}${tail}`
  })
  return [
    "System One Observation-Backed Verification detected unmet requirement(s). Execute ONE targeted repair pass to fix ONLY the items below and verify them:",
    "",
    `Objective: ${objective}`,
    "",
    "Failed requirements:",
    ...bullets,
    "",
    "Fix the concrete failures above, verify the updated artifact/command output, and summarize the exact fix."
  ].join("\n")
}

/**
 * Narrow per-requirement coverage judge (`Probe v4`): scores each extracted requirement
 * against real host observations + assistant summary in ONE packed `state_sees_no_questions`
 * Nemotron read, returning a single bounded repair prompt when unmet requirements exist.
 */
export const judgeRequirementsDecision = (
  endpoint: DecisionEndpoint | undefined,
  input: {
    readonly objective: string
    readonly cwd: string
    readonly assistantReply: string
    readonly requirements?: ReadonlyArray<ExtractedRequirement> | undefined
    readonly observations?: ReadonlyArray<VerificationObservation> | undefined
    readonly allowCommands?: boolean | undefined
    readonly benchmarkCmd?: string | undefined
    readonly repairAttemptsUsed?: number | undefined
    readonly maxRepairPasses?: number | undefined
    readonly threshold?: number | undefined
  },
  settings: DecisionGateSettings = DEFAULT_DECISION_GATE_SETTINGS,
  store?: DecisionAuditStore
): Effect.Effect<VerificationJudgeResult> =>
  Effect.gen(function* () {
    const threshold = input.threshold ?? 0.7
    const repairAttemptsUsed = input.repairAttemptsUsed ?? 0
    const maxRepairPasses = input.maxRepairPasses ?? DEFAULT_MAX_REPAIR_PASSES
    const requirements =
      input.requirements ?? extractRequirements(input.objective, { benchmarkCmd: input.benchmarkCmd })
    const observations =
      input.observations ??
      (yield* runVerificationChecks(input.cwd, requirements, {
        allowCommands: input.allowCommands
      }))

    const obsById = new Map(observations.map((o) => [o.requirementId, o]))

    let fallback = true
    let latencyMs = 0
    let usedModel = "heuristic-fallback"
    const modelProbs = new Map<string, number>()

    if (settings.enabled && endpoint && requirements.length > 0) {
      const questions: Record<string, SystemOneQuestion> = {}
      for (const req of requirements) {
        questions[req.id] = {
          type: "noul",
          instructions: `Based STRICTLY on the observed host checks and assistant output (not unverified claims), is requirement '${req.text}' proven satisfied?`
        }
      }
      const started = Date.now()
      const resOpt = yield* requestSystemOneDecision(
        endpoint,
        {
          model: settings.model ?? endpoint.model,
          state: {
            objective: input.objective.slice(0, 1_200),
            assistant_reply: input.assistantReply.slice(0, 1_500),
            host_observations: observations.map((o) => ({
              requirement_id: o.requirementId,
              observed_ok: o.observedOk,
              summary: o.summary,
              excerpt: o.excerpt.slice(0, 320)
            }))
          },
          questions
        },
        { timeoutMs: settings.timeoutMs, layout: "state_sees_no_questions" }
      ).pipe(Effect.option)

      if (Option.isSome(resOpt)) {
        const res = resOpt.value
        fallback = false
        latencyMs = res.latency_ms ?? Date.now() - started
        usedModel = res.model ?? endpoint.model ?? NEMOTRON_3_5_DECISION_8B_BF16_MODEL_ID
        for (const req of requirements) {
          const ans = res.answers[req.id]
          if (isNoulAnswer(ans)) {
            modelProbs.set(req.id, ans.noul)
          }
        }
      }
    }

    const verdicts: Array<RequirementVerdict> = requirements.map((req) => {
      const obs = obsById.get(req.id)
      // Hard observation truth: a failed host check (missing file or non-zero exit code)
      // ALWAYS fails the requirement regardless of optimistic prose!
      if (obs && !obs.observedOk) {
        const p = Math.min(modelProbs.get(req.id) ?? 0.05, 0.2)
        return { requirement: req, observation: obs, satisfied: false, probability: p }
      }
      const modelP = modelProbs.get(req.id)
      if (modelP !== undefined) {
        return {
          requirement: req,
          observation: obs,
          satisfied: modelP >= threshold,
          probability: modelP
        }
      }
      // Deterministic offline fallback
      const heuristicOk =
        obs !== undefined
          ? obs.observedOk
          : input.assistantReply.trim().length > 0 &&
            !/\b(failed|blocked|todo|unimplemented|could not)\b/i.test(input.assistantReply)
      return {
        requirement: req,
        observation: obs,
        satisfied: heuristicOk,
        probability: heuristicOk ? 0.85 : 0.2
      }
    })

    const failedRequirements = verdicts.filter((v) => !v.satisfied)
    const verified = failedRequirements.length === 0
    const shouldRepair = !verified && repairAttemptsUsed < maxRepairPasses
    const repairPrompt = shouldRepair
      ? buildTargetedRepairPrompt(input.objective, failedRequirements)
      : undefined

    const receipt: DecisionAuditReceipt = {
      id: `dec_${crypto.randomBytes(4).toString("hex")}`,
      kind: "verify_judge",
      model: usedModel,
      layout: "state_sees_no_questions",
      latencyMs,
      fallback,
      verdict: verified
        ? `verified(${verdicts.length}/${verdicts.length})`
        : shouldRepair
          ? `repair(${failedRequirements.length}_failed)`
          : `unverified_cap_reached(${failedRequirements.length}_failed)`,
      probabilities: Object.fromEntries(verdicts.map((v) => [v.requirement.id, v.probability])),
      timestamp: new Date().toISOString()
    }
    store?.record(receipt)

    return {
      verified,
      verdicts,
      failedRequirements,
      shouldRepair,
      repairPrompt,
      fallback,
      latencyMs,
      receipt
    }
  })
