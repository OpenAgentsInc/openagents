// Firm reason: 6 (Effect v4 HTTP routes for Sovereign Company-Alignment LoRA pipeline, Operators Phase O5 #14567).
/**
 * Sovereign Company-Alignment LoRA HTTP routes (`/api/teams/:teamId/alignment/*`).
 *
 * Security & UI invariants:
 *  - Every route declares an explicit static `authScope: "team_member"` in `routeAuth.ts`.
 *  - Active team membership is verified via `TeamProjectStore` before reading or mutating runs.
 *  - Ballot endpoints NEVER reveal candidate model names or `isHumanReal` markers to voters.
 *  - Responses expose only USD/technical scorecard metrics (zero sats, Bitcoin, Lightning, or wallet fields).
 */
import { Effect, Schema } from "effect"
import { HttpRouter, type HttpServerRequest } from "effect/http"
import { SurgeryAdapterManifest } from "@openagentsinc/shared/behavioral-surgery.ts"
import {
  AlignmentSnapshotSplit,
  BidirectionalJudgePairSample,
  BlindBallotThreadMessage,
  BlindVoteChoice
} from "@openagentsinc/shared/company-alignment.ts"
import { Auth } from "../Auth.ts"
import {
  CompanyAlignmentError,
  CompanyAlignmentLoraService
} from "../CompanyAlignmentLoraService.ts"
import {
  decodeJsonBody,
  jsonError,
  jsonResponse,
  mapAnyError
} from "../http/apiRouteHelpers.ts"
import { TeamProjectStore } from "../TeamProjectStore.ts"
import {
  COMPANY_ALIGNMENT_LORA_ROUTE_AUTH_SPECS,
  declareRoute,
  type DeclaredRouteSpec
} from "./routeAuth.ts"

const ID_PARAM_RE = /^[a-zA-Z0-9._-]{1,96}$/

const SnapshotCandidateBodySchema = Schema.Struct({
  candidateId: Schema.String,
  modelTag: Schema.String,
  text: Schema.String,
  isHumanReal: Schema.optional(Schema.Boolean)
})

const SnapshotBodySchema = Schema.Struct({
  snapshotId: Schema.String,
  split: AlignmentSnapshotSplit,
  channelLabel: Schema.String,
  threadSummary: Schema.String,
  threadMessages: Schema.Array(BlindBallotThreadMessage),
  candidates: Schema.Array(SnapshotCandidateBodySchema)
})

const CreateRunBodySchema = Schema.Struct({
  operatorId: Schema.String,
  operatorName: Schema.String,
  baseModel: Schema.String,
  baseModelSha256: Schema.String,
  snapshots: Schema.Array(SnapshotBodySchema),
  snapshotCountOverrides: Schema.optional(
    Schema.Struct({
      train: Schema.optional(Schema.Number),
      val: Schema.optional(Schema.Number),
      test: Schema.optional(Schema.Number)
    })
  ),
  teamTargetVotes: Schema.optional(Schema.Number),
  voterTargetVotes: Schema.optional(Schema.Number)
})

const SubmitVoteBodySchema = Schema.Struct({
  pairId: Schema.String,
  choice: BlindVoteChoice
})

const CalibrateJudgeBodySchema = Schema.Struct({
  judgeModel: Schema.optional(Schema.String),
  samples: Schema.Array(BidirectionalJudgePairSample)
})

const StartTrainingBodySchema = Schema.Struct({
  rank: Schema.optional(Schema.Number),
  varKeep: Schema.optional(Schema.Number),
  maxKlNats: Schema.optional(Schema.Number)
})

const EvaluateAdapterBodySchema = Schema.Struct({
  manifest: SurgeryAdapterManifest,
  observedAdapterSha256: Schema.String
})

const ActivateAdapterBodySchema = Schema.Struct({
  operatorId: Schema.optional(Schema.String)
})

const readValidatedParam = (key: string) =>
  HttpRouter.params.pipe(
    Effect.flatMap((params) => {
      const raw = (params[key] ?? "").trim()
      if (!ID_PARAM_RE.test(raw)) {
        return Effect.fail(
          new CompanyAlignmentError({
            code: "invalid_payload",
            status: 400,
            message: `Invalid ${key} path parameter.`
          })
        )
      }
      return Effect.succeed(raw)
    })
  )

const mapCompanyAlignmentError = (err: unknown) => {
  if (err instanceof CompanyAlignmentError) {
    return jsonResponse(
      {
        error: err.message,
        code: err.code,
        ...(err.reasons && err.reasons.length > 0 ? { reasons: err.reasons } : {})
      },
      err.status,
      { "cache-control": "no-store" }
    )
  }
  return mapAnyError(err)
}

export const COMPANY_ALIGNMENT_LORA_ROUTE_SPECS_LIST: ReadonlyArray<DeclaredRouteSpec> =
  Object.values(COMPANY_ALIGNMENT_LORA_ROUTE_AUTH_SPECS)

export const CompanyAlignmentLoraRoutes = HttpRouter.addAll(
  Effect.gen(function*() {
    const auth = yield* Auth
    const teamProjectStore = yield* TeamProjectStore
    const alignment = yield* CompanyAlignmentLoraService

    const authenticate = (req: HttpServerRequest.HttpServerRequest) =>
      auth.resolveHeaders(
        req.headers as Readonly<Record<string, string | undefined>>,
        req.method,
        req.url
      )

    const requireTeamMember = (accountId: string, teamId: string) =>
      Effect.gen(function*() {
        const team = yield* teamProjectStore.getTeam(accountId, teamId)
        if (!team) {
          return yield* Effect.fail(
            new CompanyAlignmentError({
              code: "not_found",
              status: 403,
              message: "Forbidden: active team membership required."
            })
          )
        }
        return team
      })

    return [
      declareRoute(COMPANY_ALIGNMENT_LORA_ROUTE_AUTH_SPECS.listRuns, (req) =>
        Effect.gen(function*() {
          const principal = yield* authenticate(req)
          const teamId = yield* readValidatedParam("teamId")
          yield* requireTeamMember(principal.accountId, teamId)
          const url = new URL(req.url, "http://localhost")
          const rawOp = (url.searchParams.get("operatorId") ?? "").trim()
          if (rawOp.length > 0 && !ID_PARAM_RE.test(rawOp)) {
            return yield* jsonError(400, "Invalid operatorId query parameter.")
          }
          const result = yield* alignment.listRuns(teamId, rawOp.length > 0 ? rawOp : undefined)
          return yield* jsonResponse(result, 200, { "cache-control": "no-store" })
        }).pipe(Effect.catch(mapCompanyAlignmentError))
      ),

      declareRoute(COMPANY_ALIGNMENT_LORA_ROUTE_AUTH_SPECS.createRun, (req) =>
        Effect.gen(function*() {
          const principal = yield* authenticate(req)
          const teamId = yield* readValidatedParam("teamId")
          yield* requireTeamMember(principal.accountId, teamId)
          const body = yield* decodeJsonBody(CreateRunBodySchema, req)
          const run = yield* alignment.createRun({
            teamId,
            operatorId: body.operatorId,
            operatorName: body.operatorName,
            baseModel: body.baseModel,
            baseModelSha256: body.baseModelSha256,
            snapshots: body.snapshots,
            snapshotCountOverrides: body.snapshotCountOverrides,
            teamTargetVotes: body.teamTargetVotes,
            voterTargetVotes: body.voterTargetVotes
          })
          return yield* jsonResponse({ run }, 201, { "cache-control": "no-store" })
        }).pipe(Effect.catch(mapCompanyAlignmentError))
      ),

      declareRoute(COMPANY_ALIGNMENT_LORA_ROUTE_AUTH_SPECS.getRun, (req) =>
        Effect.gen(function*() {
          const principal = yield* authenticate(req)
          const teamId = yield* readValidatedParam("teamId")
          const runId = yield* readValidatedParam("runId")
          yield* requireTeamMember(principal.accountId, teamId)
          const run = yield* alignment.getRun(teamId, runId)
          return yield* jsonResponse({ run }, 200, { "cache-control": "no-store" })
        }).pipe(Effect.catch(mapCompanyAlignmentError))
      ),

      declareRoute(COMPANY_ALIGNMENT_LORA_ROUTE_AUTH_SPECS.getBallots, (req) =>
        Effect.gen(function*() {
          const principal = yield* authenticate(req)
          const teamId = yield* readValidatedParam("teamId")
          const runId = yield* readValidatedParam("runId")
          yield* requireTeamMember(principal.accountId, teamId)
          const payload = yield* alignment.getBlindBallots(teamId, runId, principal.accountId)
          return yield* jsonResponse(payload, 200, { "cache-control": "no-store" })
        }).pipe(Effect.catch(mapCompanyAlignmentError))
      ),

      declareRoute(COMPANY_ALIGNMENT_LORA_ROUTE_AUTH_SPECS.submitVote, (req) =>
        Effect.gen(function*() {
          const principal = yield* authenticate(req)
          const teamId = yield* readValidatedParam("teamId")
          const runId = yield* readValidatedParam("runId")
          yield* requireTeamMember(principal.accountId, teamId)
          const body = yield* decodeJsonBody(SubmitVoteBodySchema, req)
          const result = yield* alignment.submitVote({
            teamId,
            runId,
            pairId: body.pairId,
            voterAccountId: principal.accountId,
            choice: body.choice
          })
          return yield* jsonResponse(result, 200, { "cache-control": "no-store" })
        }).pipe(Effect.catch(mapCompanyAlignmentError))
      ),

      declareRoute(COMPANY_ALIGNMENT_LORA_ROUTE_AUTH_SPECS.calibrateJudge, (req) =>
        Effect.gen(function*() {
          const principal = yield* authenticate(req)
          const teamId = yield* readValidatedParam("teamId")
          const runId = yield* readValidatedParam("runId")
          yield* requireTeamMember(principal.accountId, teamId)
          const body = yield* decodeJsonBody(CalibrateJudgeBodySchema, req)
          const result = yield* alignment.calibrateJudge({
            teamId,
            runId,
            judgeModel: body.judgeModel,
            samples: body.samples
          })
          return yield* jsonResponse(result, 200, { "cache-control": "no-store" })
        }).pipe(Effect.catch(mapCompanyAlignmentError))
      ),

      declareRoute(COMPANY_ALIGNMENT_LORA_ROUTE_AUTH_SPECS.startTraining, (req) =>
        Effect.gen(function*() {
          const principal = yield* authenticate(req)
          const teamId = yield* readValidatedParam("teamId")
          const runId = yield* readValidatedParam("runId")
          yield* requireTeamMember(principal.accountId, teamId)
          const body = yield* decodeJsonBody(StartTrainingBodySchema, req).pipe(
            Effect.orElseSucceed(() => ({}))
          )
          const result = yield* alignment.startTraining({
            teamId,
            runId,
            rank: "rank" in body ? body.rank : undefined,
            varKeep: "varKeep" in body ? body.varKeep : undefined,
            maxKlNats: "maxKlNats" in body ? body.maxKlNats : undefined
          })
          return yield* jsonResponse(result, 202, { "cache-control": "no-store" })
        }).pipe(Effect.catch(mapCompanyAlignmentError))
      ),

      declareRoute(COMPANY_ALIGNMENT_LORA_ROUTE_AUTH_SPECS.evaluateAdapter, (req) =>
        Effect.gen(function*() {
          const principal = yield* authenticate(req)
          const teamId = yield* readValidatedParam("teamId")
          const runId = yield* readValidatedParam("runId")
          yield* requireTeamMember(principal.accountId, teamId)
          const body = yield* decodeJsonBody(EvaluateAdapterBodySchema, req)
          const run = yield* alignment.evaluateAndStageAdapter({
            teamId,
            runId,
            manifest: body.manifest,
            observedAdapterSha256: body.observedAdapterSha256
          })
          return yield* jsonResponse({ run }, 200, { "cache-control": "no-store" })
        }).pipe(Effect.catch(mapCompanyAlignmentError))
      ),

      declareRoute(COMPANY_ALIGNMENT_LORA_ROUTE_AUTH_SPECS.activateAdapter, (req) =>
        Effect.gen(function*() {
          const principal = yield* authenticate(req)
          const teamId = yield* readValidatedParam("teamId")
          const runId = yield* readValidatedParam("runId")
          yield* requireTeamMember(principal.accountId, teamId)
          const body = yield* decodeJsonBody(ActivateAdapterBodySchema, req).pipe(
            Effect.orElseSucceed(() => ({}))
          )
          const result = yield* alignment.activateAdapter({
            teamId,
            runId,
            operatorId: "operatorId" in body ? body.operatorId : undefined
          })
          return yield* jsonResponse(result, 200, { "cache-control": "no-store" })
        }).pipe(Effect.catch(mapCompanyAlignmentError))
      ),

      declareRoute(COMPANY_ALIGNMENT_LORA_ROUTE_AUTH_SPECS.rollbackOperator, (req) =>
        Effect.gen(function*() {
          const principal = yield* authenticate(req)
          const teamId = yield* readValidatedParam("teamId")
          const operatorId = yield* readValidatedParam("operatorId")
          yield* requireTeamMember(principal.accountId, teamId)
          const result = yield* alignment.rollbackAdapter({ teamId, operatorId })
          return yield* jsonResponse(result, 200, { "cache-control": "no-store" })
        }).pipe(Effect.catch(mapCompanyAlignmentError))
      )
    ]
  })
)
