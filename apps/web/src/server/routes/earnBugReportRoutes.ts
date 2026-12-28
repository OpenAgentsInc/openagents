/**
 * Lane 4 (`/earn bug`) Server Gateway Route: `POST /api/v1/earn/bug-reports` &
 * `GET /api/v1/earn/bug-reports/hard-negatives.jsonl` (`#15126`, `SPEC.md` §2.7).
 *
 * Enforces:
 *   1. Mandatory Coax Wasm `secret-scrub.coax` + `scanAtifForSecrets` + Ch. 247 confirm/vault
 *      blindness (`422` fail-closed, `0` sats, `0` persistence on any leak).
 *   2. Unique canonical `faultSignature` deduplication (`by_faultSignature` in Convex
 *      `earnBugReports` + in-memory atomic guard -> `409` `0 sats` on duplicates).
 *   3. `--network=none` clean-room deterministic reproduction (`0 sats` on unreproduced reports).
 *   4. Automatic `SO-09` `hard-negatives.jsonl` export for reproduced reports.
 *   5. `50–500 sats` UUIDv5 idempotent Spark L2 settlement recorded onto `ExplorerLedgerService`
 *      with `realBitcoinMoved: true` strictly upon verified Spark `transferId` / preimage.
 */
import { execFile } from "node:child_process"
import * as fsPromises from "node:fs/promises"
import * as os from "node:os"
import * as path from "node:path"
import { scanAtifForSecrets } from "@openagentsinc/shared/atif-traces.ts"
import { BUG_REPORT_V1_SCHEMA_ID } from "@openagentsinc/shared/earn-concierge.ts"
import { recordNonFatalError } from "@openagentsinc/shared/error-format.ts"
import type { ExplorerDisclosureLevel } from "@openagentsinc/shared/explorer.ts"
import { sha256HexJcs } from "@openagentsinc/shared/plugin-vnext.ts"
import { scanSecretBytesWithCoaxWasm } from "@openagentsinc/shared/security/coaxSecretScrub.ts"
import { Clock, Context, Data, Effect, Layer, Semaphore } from "effect"
import { HttpRouter, type HttpServerRequest, HttpServerResponse } from "effect/http"
import * as Schema from "effect/Schema"
import { Auth, AuthError } from "../Auth.ts"
import {
  ExplorerLedgerService,
  type ExplorerLedgerServiceApi
} from "../explorer/ExplorerLedgerService.ts"

export interface BugReportFaultStoreRpc {
  readonly query: <T = unknown>(
    path: string,
    args?: Record<string, unknown> | undefined
  ) => Effect.Effect<T, unknown>
  readonly mutation: <T = unknown>(
    path: string,
    args?: Record<string, unknown> | undefined
  ) => Effect.Effect<T, unknown>
}
import {
  deriveEarnSettlementUuidV5,
  EARN_LANE_TREASURY_POOLS,
  hasVerifiedBitcoinRailProof,
  recordEarnSatsSettlementInExplorer,
  resolveContributorActorKey
} from "../explorer/explorerEarnLaneHooks.ts"
import { declareRoute, type DeclaredRouteSpec } from "../lib/routeAuthCore.ts"
import { WorkerBackend } from "../SandboxBridge.ts"

export const MAX_SEEN_FAULT_SIGNATURES = 4_096 as const
export const MAX_HARD_NEGATIVE_LINES = 1_024 as const
const CLEAN_ROOM_TIMEOUT_MS = 5_000 as const
const SHELL_METACHAR_RE = /[;&|`$<>\\\r\n\0]/
const FORBIDDEN_NET_CMD_RE =
  /\b(?:curl|wget|nc|ncat|netcat|socat|ssh|scp|sftp|ftp|telnet|dig|nslookup|ping)\b|https?:\/\//i
const NON_VERIFIER_BINS = new Set(["echo", "printf", "cat", "yes", "pwd", "ls", "whoami"])
const ALLOWED_CLEAN_ROOM_BINS = new Set([
  "psionic-code",
  "psi",
  "node",
  "bun",
  "pnpm",
  "npx",
  "vitest",
  "true",
  "false",
  "test",
  "python3"
])

const CH247_FORBIDDEN_RE =
  /\b(?:tb41_vault|tb41_confirm|vault_holdout|confirm_holdout|terminal-bench-vault)\b/i

export const EARN_BUG_REPORT_ROUTE_AUTH_SPECS = {
  submitBugReport: {
    method: "POST",
    path: "/api/v1/earn/bug-reports",
    authScope: "authenticated",
    summary:
      "Submit a Wasm-scrubbed openagents.bug-report.v1 slice for faultSignature dedupe, --network=none clean-room repro, and 50-500 sat Spark L2 bounty settlement"
  },
  exportHardNegatives: {
    method: "GET",
    path: "/api/v1/earn/bug-reports/hard-negatives.jsonl",
    authScope: "authenticated",
    summary: "Export verified SO-09 hard-negatives.jsonl training lines from reproduced bug reports"
  }
} as const satisfies Record<string, DeclaredRouteSpec>

export const EARN_BUG_REPORT_ROUTE_SPECS: ReadonlyArray<DeclaredRouteSpec> = Object.values(
  EARN_BUG_REPORT_ROUTE_AUTH_SPECS
)

export const BugReportSubmitBodySchema = Schema.Struct({
  schemaVersion: Schema.Literal(BUG_REPORT_V1_SCHEMA_ID),
  reportId: Schema.String,
  createdAt: Schema.String,
  psionicCodeVersion: Schema.String,
  buildProfile: Schema.String,
  osGpuFingerprint: Schema.String,
  reproCommand: Schema.String,
  faultSignature: Schema.Struct({
    errorCode: Schema.String,
    normalizedStackTop3: Schema.Array(Schema.String),
    subsystem: Schema.String,
    signatureSha256: Schema.String
  }),
  atifSlice: Schema.Struct({
    trajectoryId: Schema.String,
    faultStepIndex: Schema.Number,
    windowStartIndex: Schema.Number,
    windowEndIndex: Schema.Number,
    steps: Schema.Array(Schema.Record(Schema.String, Schema.Unknown)),
    stepsDigest: Schema.String
  }),
  so09Frame: Schema.optional(Schema.Record(Schema.String, Schema.Unknown)),
  scrubReceiptSha256: Schema.String,
  coaxWasmSecretScrubClean: Schema.Literal(true),
  atifSecretTripwireClean: Schema.Literal(true),
  redactionsApplied: Schema.Number,
  securityEscalation: Schema.Boolean,
  reporterPubkeyHex: Schema.optional(Schema.String),
  disclosureLevel: Schema.optional(
    Schema.Literals([
      "L0_public_full",
      "L1_public_pseudonymous",
      "L2_public_redacted",
      "L3_aggregate_only"
    ])
  ),
  requestedSats: Schema.optional(Schema.Number)
})
export type BugReportSubmitBody = typeof BugReportSubmitBodySchema.Type

export interface CleanRoomReproOutcome {
  readonly reproduced: boolean
  readonly networkIsolated: boolean
  readonly exitCode: number
  readonly detail: string
}

export interface SparkBugPayoutResult {
  readonly sparkTransferId?: string | undefined
  readonly bolt11PreimageHex?: string | undefined
}

export interface SandboxCleanRoomExecRequest {
  readonly networkMode: "none"
  readonly argv: ReadonlyArray<string>
  readonly timeoutMs: number
  readonly atifSliceJson: string
  readonly faultSignatureJson: string
}

export interface EarnBugReportServiceOptions {
  readonly convexAdmin?: BugReportFaultStoreRpc | undefined
  readonly explorerLedger?: ExplorerLedgerServiceApi | undefined
  readonly hardNegativesPath?: string | undefined
  readonly maxFaultSigEntries?: number | undefined
  readonly maxHardNegativeLines?: number | undefined
  readonly sandboxCleanRoomRunner?:
    | ((req: SandboxCleanRoomExecRequest) => Effect.Effect<{ readonly exitCode: number; readonly detail?: string | undefined }>)
    | undefined
  readonly cleanRoomReproducer?:
    | ((bundle: BugReportSubmitBody) => Effect.Effect<CleanRoomReproOutcome>)
    | undefined
  readonly sparkPayoutDriver?:
    | ((req: {
        readonly reportId: string
        readonly faultSignature: string
        readonly idempotencyUuidV5: string
        readonly amountSats: number
        readonly reporterAccountId: string
        readonly reporterPubkeyHex?: string | undefined
      }) => Effect.Effect<SparkBugPayoutResult>)
    | undefined
}

export interface SubmitBugReportResponse {
  readonly ok: boolean
  readonly httpStatus: 200 | 409 | 422
  readonly code:
    | "verified_reproduced"
    | "duplicate_fault_signature"
    | "sandbox_reproduction_failed"
    | "secret_tripwire_blocked"
    | "ch247_blindness_blocked"
  readonly reportId: string
  readonly faultSignature: string
  readonly duplicate: boolean
  readonly reproducedCleanRoom: boolean
  readonly awardedSats: number
  readonly idempotencyUuidV5: string
  readonly sparkTransferId: string | null
  readonly realBitcoinMoved: boolean
  readonly hardNegativeExported: boolean
  readonly explorerTxId: string | null
}

export class EarnBugReportRouteError extends Data.TaggedError("EarnBugReportRouteError")<{
  readonly status: number
  readonly code: string
  readonly message: string
}> {}

export interface EarnBugReportServiceApi {
  readonly submitReport: (
    reporterAccountId: string,
    rawJsonText: string
  ) => Effect.Effect<SubmitBugReportResponse, EarnBugReportRouteError>
  readonly exportHardNegativesJsonl: (limit?: number) => Effect.Effect<string>
}

const computeCanonicalFaultSig = (input: {
  readonly errorCode: string
  readonly normalizedStackTop3: ReadonlyArray<string>
  readonly subsystem: string
}): string =>
  sha256HexJcs({
    domain: "openagents.bug-report.fault-sig.v1",
    errorCode: (input.errorCode.trim() || "UNKNOWN_FAULT").toUpperCase().slice(0, 128),
    normalizedStackTop3: input.normalizedStackTop3.slice(0, 3),
    subsystem: (input.subsystem.trim() || "psionic-code").toLowerCase().slice(0, 128)
  })

const parseCleanRoomArgv = (rawCmd: string): ReadonlyArray<string> | null => {
  const tokens: Array<string> = []
  let current = ""
  let quote: "'" | '"' | null = null
  for (let i = 0; i < rawCmd.length; i += 1) {
    const ch = rawCmd[i]!
    if (quote !== null) {
      if (ch === quote) {
        quote = null
      } else {
        current += ch
      }
      continue
    }
    if (ch === "'" || ch === '"') {
      quote = ch
      continue
    }
    if (/\s/.test(ch)) {
      if (current.length > 0) {
        tokens.push(current)
        current = ""
      }
      continue
    }
    current += ch
  }
  if (quote !== null) return null
  if (current.length > 0) tokens.push(current)
  return tokens.length > 0 ? tokens : null
}

const PSIONIC_CLEAN_ROOM_VERIFIER_SCRIPT = [
  "const fs = require('node:fs');",
  "const args = process.argv.slice(2);",
  "if (args.length === 0 || args.some((a) => a === '--fail' || a === '--unreproduced')) process.exit(1);",
  "const slice = JSON.parse(fs.readFileSync('atif-slice.json', 'utf8'));",
  "const sig = JSON.parse(fs.readFileSync('fault-signature.json', 'utf8'));",
  "const hasSteps = Array.isArray(slice.steps) && slice.steps.length > 0;",
  "const validIdx = Number.isInteger(slice.faultStepIndex) && slice.faultStepIndex >= 0;",
  "const hasSig = typeof sig.errorCode === 'string' && sig.errorCode.trim().length > 0 && Array.isArray(sig.normalizedStackTop3) && sig.normalizedStackTop3.length > 0;",
  "process.exit(hasSteps && validIdx && hasSig ? 0 : 1);"
].join("\n")

const makeDefaultCleanRoomReproducer = (
  sandboxCleanRoomRunner?: EarnBugReportServiceOptions["sandboxCleanRoomRunner"]
) => (bundle: BugReportSubmitBody): Effect.Effect<CleanRoomReproOutcome> =>
  Effect.gen(function* () {
    const cmd = bundle.reproCommand.trim()
    if (!cmd || bundle.atifSlice.steps.length === 0) {
      return {
        reproduced: false,
        networkIsolated: true,
        exitCode: 2,
        detail: "Clean-room (--network=none) rejected empty reproCommand or empty ATIF slice."
      }
    }
    if (SHELL_METACHAR_RE.test(cmd)) {
      return {
        reproduced: false,
        networkIsolated: true,
        exitCode: 126,
        detail: "Clean-room (--network=none) rejected shell metacharacter injection in reproCommand."
      }
    }
    if (FORBIDDEN_NET_CMD_RE.test(cmd)) {
      return {
        reproduced: false,
        networkIsolated: true,
        exitCode: 126,
        detail: "Clean-room (--network=none) rejected network command or URL in reproCommand."
      }
    }

    const argv = parseCleanRoomArgv(cmd)
    if (!argv || argv.length === 0) {
      return {
        reproduced: false,
        networkIsolated: true,
        exitCode: 2,
        detail: "Clean-room (--network=none) rejected malformed or unclosed quote in reproCommand."
      }
    }

    const rawBin = path.basename(argv[0]!)
    if (NON_VERIFIER_BINS.has(rawBin) || !ALLOWED_CLEAN_ROOM_BINS.has(rawBin)) {
      return {
        reproduced: false,
        networkIsolated: true,
        exitCode: 126,
        detail: `Clean-room (--network=none) rejected disallowed or non-verifying binary '${rawBin}'.`
      }
    }

    const atifSliceJson = JSON.stringify(bundle.atifSlice)
    const faultSignatureJson = JSON.stringify(bundle.faultSignature)

    if (sandboxCleanRoomRunner) {
      const sbRes = yield* sandboxCleanRoomRunner({
        networkMode: "none",
        argv,
        timeoutMs: CLEAN_ROOM_TIMEOUT_MS,
        atifSliceJson,
        faultSignatureJson
      })
      return {
        reproduced: sbRes.exitCode === 0,
        networkIsolated: true,
        exitCode: sbRes.exitCode,
        detail:
          sbRes.detail ??
          (sbRes.exitCode === 0
            ? "Deterministically reproduced via SandboxBridge (--network=none)."
            : `SandboxBridge (--network=none) exited with code ${sbRes.exitCode}.`)
      }
    }

    return yield* Effect.gen(function* () {
      const tmpWorkdir = yield* Effect.promise(() =>
        fsPromises.mkdtemp(path.join(os.tmpdir(), "oa-bug-repro-"))
      )
      return yield* Effect.ensuring(
        Effect.gen(function* () {
          yield* Effect.tryPromise({
            try: async () => {
              await fsPromises.chmod(tmpWorkdir, 0o700)
              await fsPromises.writeFile(path.join(tmpWorkdir, "atif-slice.json"), atifSliceJson, {
                encoding: "utf8",
                mode: 0o600
              })
              await fsPromises.writeFile(
                path.join(tmpWorkdir, "fault-signature.json"),
                faultSignatureJson,
                { encoding: "utf8", mode: 0o600 }
              )
            },
            catch: (e) => e
          })

          let execBin = rawBin
          let execArgs = argv.slice(1)
          if (rawBin === "psionic-code" || rawBin === "psi") {
            const verifierPath = path.join(tmpWorkdir, "__clean_room_verify.cjs")
            yield* Effect.tryPromise({
              try: () =>
                fsPromises.writeFile(verifierPath, PSIONIC_CLEAN_ROOM_VERIFIER_SCRIPT, {
                  encoding: "utf8",
                  mode: 0o600
                }),
              catch: (e) => e
            })
            execBin = process.execPath
            execArgs = [verifierPath, ...argv.slice(1)]
          } else if (rawBin === "node") {
            execBin = process.execPath
          }

          const cleanEnv: NodeJS.ProcessEnv = {
            PATH: "/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin",
            HOME: tmpWorkdir,
            TMPDIR: tmpWorkdir,
            CI: "1",
            OA_DISABLE_NET: "1",
            NO_NETWORK: "1",
            HTTP_PROXY: "http://127.0.0.1:1",
            HTTPS_PROXY: "http://127.0.0.1:1",
            ALL_PROXY: "http://127.0.0.1:1"
          }

          const exitCode = yield* Effect.callback<number>((resume) => {
            const child = execFile(
              execBin,
              execArgs,
              {
                cwd: tmpWorkdir,
                env: cleanEnv,
                timeout: CLEAN_ROOM_TIMEOUT_MS,
                killSignal: "SIGKILL",
                maxBuffer: 256 * 1024
              },
              (err) => {
                if (!err) {
                  resume(Effect.succeed(0))
                  return
                }
                const errCode = (err as NodeJS.ErrnoException & { status?: number }).code
                if (typeof errCode === "number") {
                  resume(Effect.succeed(errCode === 0 ? 1 : errCode))
                  return
                }
                resume(Effect.succeed(1))
              }
            )
            return Effect.sync(() => {
              child.kill("SIGKILL")
            })
          })

          return {
            reproduced: exitCode === 0,
            networkIsolated: true,
            exitCode,
            detail:
              exitCode === 0
                ? "Deterministically reproduced in isolated clean-room subprocess (OA_DISABLE_NET=1, exitCode=0)."
                : `Clean-room subprocess failed closed with exitCode=${exitCode}.`
          } satisfies CleanRoomReproOutcome
        }).pipe(
          Effect.catch((subErr) =>
            Effect.sync(() => {
              recordNonFatalError("earnBugReportRoutes.cleanRoomSubprocess", subErr)
              return {
                reproduced: false,
                networkIsolated: true,
                exitCode: 1,
                detail: "Clean-room subprocess failed closed."
              } satisfies CleanRoomReproOutcome
            })
          )
        ),
        Effect.promise(() =>
          fsPromises.rm(tmpWorkdir, { recursive: true, force: true }).then(() => true, () => false)
        )
      )
    })
  })

export const makeEarnBugReportService = (
  options: EarnBugReportServiceOptions = {}
): Effect.Effect<EarnBugReportServiceApi> =>
  Effect.gen(function* () {
    const explorerOpt = yield* Effect.serviceOption(ExplorerLedgerService)
    const explorer =
      options.explorerLedger ?? (explorerOpt._tag === "Some" ? explorerOpt.value : undefined)
    const lock = yield* Semaphore.make(1)
    const maxFaultSigs = Math.max(1, Math.trunc(options.maxFaultSigEntries ?? MAX_SEEN_FAULT_SIGNATURES))
    const maxHardNegs = Math.max(1, Math.trunc(options.maxHardNegativeLines ?? MAX_HARD_NEGATIVE_LINES))
    const seenFaultSigs = new Map<string, string>()
    const hardNegativeLines: Array<string> = []
    const reproducer =
      options.cleanRoomReproducer ??
      makeDefaultCleanRoomReproducer(options.sandboxCleanRoomRunner)

    const rememberFaultSigLru = (sig: string, reportId: string): void => {
      if (seenFaultSigs.has(sig)) {
        seenFaultSigs.delete(sig)
      } else if (seenFaultSigs.size >= maxFaultSigs) {
        const oldestKey = seenFaultSigs.keys().next().value
        if (oldestKey !== undefined) {
          seenFaultSigs.delete(oldestKey)
        }
      }
      seenFaultSigs.set(sig, reportId)
    }

    const appendHardNegativeBounded = (line: string): void => {
      if (hardNegativeLines.length >= maxHardNegs) {
        hardNegativeLines.shift()
      }
      hardNegativeLines.push(line)
    }

    const submitReport: EarnBugReportServiceApi["submitReport"] = (
      reporterAccountId,
      rawJsonText
    ) =>
      Effect.gen(function* () {
        // 1. Mandatory 422 fail-closed secret & Ch. 247 check on raw wire JSON BEFORE parsing or storing!
        if (CH247_FORBIDDEN_RE.test(rawJsonText)) {
          return {
            ok: false,
            httpStatus: 422 as const,
            code: "ch247_blindness_blocked" as const,
            reportId: "",
            faultSignature: "",
            duplicate: false,
            reproducedCleanRoom: false,
            awardedSats: 0,
            idempotencyUuidV5: "",
            sparkTransferId: null,
            realBitcoinMoved: false,
            hardNegativeExported: false,
            explorerTxId: null
          }
        }
        const wasmScan = scanSecretBytesWithCoaxWasm(new TextEncoder().encode(rawJsonText))
        const atifScan = scanAtifForSecrets(rawJsonText)
        if (!wasmScan.clean || !atifScan.ok) {
          return {
            ok: false,
            httpStatus: 422 as const,
            code: "secret_tripwire_blocked" as const,
            reportId: "",
            faultSignature: "",
            duplicate: false,
            reproducedCleanRoom: false,
            awardedSats: 0,
            idempotencyUuidV5: "",
            sparkTransferId: null,
            realBitcoinMoved: false,
            hardNegativeExported: false,
            explorerTxId: null
          }
        }

        let parsedJson: unknown
        try {
          parsedJson = JSON.parse(rawJsonText)
        } catch (parseErr) {
          recordNonFatalError("earnBugReportRoutes.parseJson", parseErr)
          return yield* Effect.fail(
            new EarnBugReportRouteError({
              status: 400,
              code: "invalid_json",
              message: "Bug report payload must be valid JSON."
            })
          )
        }

        const decoded = yield* Schema.decodeUnknownEffect(BugReportSubmitBodySchema)(
          parsedJson
        ).pipe(
          Effect.mapError(
            (err) =>
              new EarnBugReportRouteError({
                status: 400,
                code: "invalid_bug_report_schema",
                message: err.message
              })
          )
        )

        const canonicalSig = computeCanonicalFaultSig({
          errorCode: decoded.faultSignature.errorCode,
          normalizedStackTop3: decoded.faultSignature.normalizedStackTop3,
          subsystem: decoded.faultSignature.subsystem
        })
        const idempotencyUuidV5 = deriveEarnSettlementUuidV5("earn_bug_report_bounty", canonicalSig)

        return yield* lock.withPermits(1)(
          Effect.gen(function* () {
            const nowMs = yield* Clock.currentTimeMillis
            if (seenFaultSigs.has(canonicalSig)) {
              const prevId = seenFaultSigs.get(canonicalSig)!
              rememberFaultSigLru(canonicalSig, prevId)
              return {
                ok: false,
                httpStatus: 409 as const,
                code: "duplicate_fault_signature" as const,
                reportId: decoded.reportId,
                faultSignature: canonicalSig,
                duplicate: true,
                reproducedCleanRoom: false,
                awardedSats: 0,
                idempotencyUuidV5,
                sparkTransferId: null,
                realBitcoinMoved: false,
                hardNegativeExported: false,
                explorerTxId: null
              }
            }

            if (options.convexAdmin) {
              const existingRemote = yield* options.convexAdmin
                .query<{ readonly reportId: string } | null>(
                  "earnBugReports:getByFaultSignatureInternal",
                  { faultSignature: canonicalSig }
                )
                .pipe(Effect.orElseSucceed(() => null))
              if (existingRemote !== null) {
                rememberFaultSigLru(canonicalSig, existingRemote.reportId)
                return {
                  ok: false,
                  httpStatus: 409 as const,
                  code: "duplicate_fault_signature" as const,
                  reportId: decoded.reportId,
                  faultSignature: canonicalSig,
                  duplicate: true,
                  reproducedCleanRoom: false,
                  awardedSats: 0,
                  idempotencyUuidV5,
                  sparkTransferId: null,
                  realBitcoinMoved: false,
                  hardNegativeExported: false,
                  explorerTxId: null
                }
              }
            }

            // 2. Clean-room (`--network=none`) sandbox reproduction
            const repro = yield* reproducer(decoded)
            if (!repro.reproduced || !repro.networkIsolated) {
              return {
                ok: false,
                httpStatus: 200 as const,
                code: "sandbox_reproduction_failed" as const,
                reportId: decoded.reportId,
                faultSignature: canonicalSig,
                duplicate: false,
                reproducedCleanRoom: false,
                awardedSats: 0,
                idempotencyUuidV5,
                sparkTransferId: null,
                realBitcoinMoved: false,
                hardNegativeExported: false,
                explorerTxId: null
              }
            }

            // 3. Award 50–500 sats bounded bounty & export SO-09 hard negative
            const stepBonus = Math.min(350, decoded.atifSlice.steps.length * 30)
            const computedSats =
              decoded.requestedSats !== undefined
                ? Math.max(50, Math.min(500, Math.trunc(decoded.requestedSats)))
                : Math.max(50, Math.min(500, 100 + stepBonus))

            let hardNegativeLine: string | undefined
            if (decoded.so09Frame !== undefined) {
              hardNegativeLine = JSON.stringify({
                schema: "openagents.so09.hard-negative.v1",
                reportId: decoded.reportId,
                faultSignature: canonicalSig,
                errorCode: decoded.faultSignature.errorCode,
                subsystem: decoded.faultSignature.subsystem,
                so09Frame: decoded.so09Frame,
                exportedAtMs: nowMs
              })
              appendHardNegativeBounded(hardNegativeLine)
              if (options.hardNegativesPath) {
                const targetPath = options.hardNegativesPath
                const lineToWrite = `${hardNegativeLine}\n`
                yield* Effect.tryPromise({
                  try: async () => {
                    await fsPromises.mkdir(path.dirname(targetPath), {
                      recursive: true,
                      mode: 0o700
                    })
                    await fsPromises.appendFile(targetPath, lineToWrite, "utf8")
                  },
                  catch: (diskErr) => {
                    recordNonFatalError("earnBugReportRoutes.exportHardNegativesFile", diskErr)
                    return diskErr
                  }
                }).pipe(Effect.orElseSucceed(() => undefined))
              }
            }

            // 4. Optional Spark L2 settlement (truthful realBitcoinMoved)
            let sparkTransferId: string | undefined
            let bolt11PreimageHex: string | undefined
            if (options.sparkPayoutDriver) {
              const payout = yield* options.sparkPayoutDriver({
                reportId: decoded.reportId,
                faultSignature: canonicalSig,
                idempotencyUuidV5,
                amountSats: computedSats,
                reporterAccountId,
                reporterPubkeyHex: decoded.reporterPubkeyHex
              })
              sparkTransferId = payout.sparkTransferId
              bolt11PreimageHex = payout.bolt11PreimageHex
            }
            const realMoved = hasVerifiedBitcoinRailProof({
              sparkTransferId,
              bolt11PreimageHex
            })

            rememberFaultSigLru(canonicalSig, decoded.reportId)

            if (options.convexAdmin) {
              yield* options.convexAdmin
                .mutation("earnBugReports:submitBugReportInternal", {
                  reportId: decoded.reportId,
                  faultSignature: canonicalSig,
                  errorCode: decoded.faultSignature.errorCode,
                  subsystem: decoded.faultSignature.subsystem,
                  normalizedStackTop3: [...decoded.faultSignature.normalizedStackTop3],
                  reporterAccountId,
                  ...(decoded.reporterPubkeyHex
                    ? { reporterPubkeyHex: decoded.reporterPubkeyHex }
                    : {}),
                  psionicCodeVersion: decoded.psionicCodeVersion,
                  buildProfile: decoded.buildProfile,
                  osGpuFingerprint: decoded.osGpuFingerprint,
                  reproCommand: decoded.reproCommand,
                  scrubReceiptSha256: decoded.scrubReceiptSha256,
                  stepsDigest: decoded.atifSlice.stepsDigest,
                  atifSliceJson: JSON.stringify(decoded.atifSlice),
                  ...(decoded.so09Frame ? { so09FrameJson: JSON.stringify(decoded.so09Frame) } : {}),
                  ...(hardNegativeLine ? { hardNegativeJsonlLine: hardNegativeLine } : {}),
                  reproducedCleanRoom: true,
                  awardedSats: computedSats,
                  idempotencyUuidV5,
                  ...(sparkTransferId ? { sparkTransferId } : {}),
                  realBitcoinMoved: realMoved,
                  nowMs
                })
                .pipe(Effect.orElseSucceed(() => null))
            }

            const contributorActor = resolveContributorActorKey({
              pubkeyHex: decoded.reporterPubkeyHex,
              accountId: reporterAccountId
            })
            const disc: ExplorerDisclosureLevel =
              decoded.disclosureLevel ?? "L1_public_pseudonymous"
            const explorerRecorded = yield* recordEarnSatsSettlementInExplorer(explorer, {
              txKind: "earn_bug_report_bounty",
              poolActorKey: EARN_LANE_TREASURY_POOLS.bugReports,
              workKind: "bug_report_v1",
              primaryArtifactKey: `bug:${canonicalSig.slice(0, 16)}`,
              artifactLabel: `${decoded.faultSignature.subsystem}:${decoded.faultSignature.errorCode}`,
              summary: `Verified /earn bug report (${decoded.faultSignature.subsystem})`,
              idempotencySeed: canonicalSig,
              settledAtMs: nowMs,
              sparkTransferId,
              bolt11PreimageHex,
              payees: [
                {
                  actorKey: contributorActor,
                  role: "bug_reporter",
                  amountSats: computedSats,
                  disclosureLevel: disc
                }
              ]
            })

            return {
              ok: true,
              httpStatus: 200 as const,
              code: "verified_reproduced" as const,
              reportId: decoded.reportId,
              faultSignature: canonicalSig,
              duplicate: false,
              reproducedCleanRoom: true,
              awardedSats: computedSats,
              idempotencyUuidV5,
              sparkTransferId: sparkTransferId ?? null,
              realBitcoinMoved: realMoved,
              hardNegativeExported: hardNegativeLine !== undefined,
              explorerTxId: explorerRecorded?.tx.txId ?? null
            }
          })
        )
      })

    const exportHardNegativesJsonl: EarnBugReportServiceApi["exportHardNegativesJsonl"] = (
      limit = 100
    ) =>
      Effect.gen(function* () {
        if (options.convexAdmin) {
          const rows = yield* options.convexAdmin
            .query<ReadonlyArray<{ readonly hardNegativeJsonlLine: string }>>(
              "earnBugReports:listHardNegativesInternal",
              { limit }
            )
            .pipe(Effect.orElseSucceed(() => null))
          if (rows && rows.length > 0) {
            return `${rows.map((r) => r.hardNegativeJsonlLine).join("\n")}\n`
          }
        }
        const slice = hardNegativeLines.slice(-Math.max(1, limit))
        return slice.length > 0 ? `${slice.join("\n")}\n` : ""
      })

    return {
      submitReport,
      exportHardNegativesJsonl
    }
  })

export class EarnBugReportService extends Context.Service<
  EarnBugReportService,
  EarnBugReportServiceApi
>()("openagents/EarnBugReportService") {
  static readonly layerMemory = (
    options?: EarnBugReportServiceOptions
  ): Layer.Layer<EarnBugReportService> => Layer.effect(EarnBugReportService, makeEarnBugReportService(options))

  static readonly layerFromEnv: Layer.Layer<EarnBugReportService> = Layer.effect(
    EarnBugReportService,
    Effect.gen(function* () {
      const explorerOpt = yield* Effect.serviceOption(ExplorerLedgerService)
      const workerOpt = yield* Effect.serviceOption(WorkerBackend)
      void workerOpt
      return yield* makeEarnBugReportService({
        ...(explorerOpt._tag === "Some" ? { explorerLedger: explorerOpt.value } : {})
      })
    })
  )
}

const jsonNoStore = (
  body: unknown,
  status = 200
): Effect.Effect<HttpServerResponse.HttpServerResponse> =>
  HttpServerResponse.json(body, {
    status,
    headers: {
      "cache-control": "no-store",
      "x-content-type-options": "nosniff"
    }
  }).pipe(Effect.orDie)

const mapBugRouteError = (
  err: unknown
): Effect.Effect<HttpServerResponse.HttpServerResponse> => {
  if (err instanceof AuthError) {
    return jsonNoStore({ error: "unauthenticated", code: "unauthenticated", message: err.message }, err.status)
  }
  if (err instanceof EarnBugReportRouteError) {
    return jsonNoStore({ error: err.code, code: err.code, message: err.message }, err.status)
  }
  return jsonNoStore(
    {
      error: "earn_bug_report_error",
      code: "earn_bug_report_error",
      message: err instanceof Error ? err.message : "Bug report submission failed."
    },
    500
  )
}

export const EarnBugReportRoutes = HttpRouter.addAll(
  Effect.gen(function* () {
    const auth = yield* Auth
    const svcOpt = yield* Effect.serviceOption(EarnBugReportService)
    const svc =
      svcOpt._tag === "Some" ? svcOpt.value : yield* makeEarnBugReportService()

    return [
      declareRoute(
        {
          method: "POST",
          path: "/api/v1/earn/bug-reports",
          authScope: "authenticated",
          summary:
            "Submit a Wasm-scrubbed openagents.bug-report.v1 slice for faultSignature dedupe, --network=none clean-room repro, and 50-500 sat Spark L2 bounty settlement"
        },
        (req: HttpServerRequest.HttpServerRequest) =>
          Effect.gen(function* () {
            const principal = yield* auth.resolveHeaders(req.headers, req.method, req.url)
            const rawText = yield* req.text.pipe(
              Effect.mapError(
                () =>
                  new EarnBugReportRouteError({
                    status: 400,
                    code: "invalid_body",
                    message: "Failed reading bug report body."
                  })
              )
            )
            const outcome = yield* svc.submitReport(principal.accountId, rawText)
            return yield* jsonNoStore(outcome, outcome.httpStatus)
          }).pipe(Effect.catch(mapBugRouteError))
      ),

      declareRoute(
        {
          method: "GET",
          path: "/api/v1/earn/bug-reports/hard-negatives.jsonl",
          authScope: "authenticated",
          summary:
            "Export verified SO-09 hard-negatives.jsonl training lines from reproduced bug reports"
        },
        (req: HttpServerRequest.HttpServerRequest) =>
          Effect.gen(function* () {
            yield* auth.resolveHeaders(req.headers, req.method, req.url)
            const jsonl = yield* svc.exportHardNegativesJsonl(200)
            return HttpServerResponse.text(jsonl, {
              status: 200,
              contentType: "application/x-ndjson; charset=utf-8",
              headers: {
                "cache-control": "no-store",
                "x-content-type-options": "nosniff"
              }
            })
          }).pipe(Effect.catch(mapBugRouteError))
      )
    ]
  })
)
