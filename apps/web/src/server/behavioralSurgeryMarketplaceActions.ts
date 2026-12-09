/**
 * Uniform Action Bus (`openagents.surgery.*`) Registration for `BehavioralSurgeryMarketplaceService`
 * (`behavioral-surgery-v1`, `#14548`, `#14597`).
 *
 * Strict Effect v4.2.0 (`0` `console.*`, `0` `Date.now()`, `0` `fs.*Sync`, `0` raw `fetch`,
 * `0` `*Unsafe`, `0` `new Promise`, `0` `setTimeout`, `0` `extends Error`).
 */
import { Clock, Effect } from "effect"
import {
  SURGERY_DELIVER_ADAPTER_ACTION,
  SURGERY_GET_JOB_ACTION,
  SURGERY_LIST_CATALOG_ACTION,
  SURGERY_POST_ORDER_ACTION,
  SURGERY_REVOKE_ADAPTER_ACTION,
  SURGERY_SETTLE_AND_PUBLISH_ACTION,
  SURGERY_VERIFY_GATES_ACTION
} from "@openagentsinc/shared/action-catalog.ts"
import {
  isValidNonZeroSha256Hex,
  parseSurgeryJobSpec,
  SURGERY_DEFAULT_OBJECTIVE_PROFILE,
  SURGERY_DEFAULT_TARGET_ALLOWLIST,
  type SurgeryAdapterFormat,
  type SurgeryEditedModuleEntry
} from "@openagentsinc/shared/behavioral-surgery.ts"
import { ActionInvokeError, type ActionInvokeServiceApi } from "./ActionInvokeService.ts"
import {
  type BehavioralSurgeryMarketplaceError,
  type BehavioralSurgeryMarketplaceServiceApi,
  buildDefaultCleanAttentionModules,
  toSurgeryForgeShiftReceipt
} from "./behavioralSurgeryMarketplaceHelpers.ts"
import { sha256Hex } from "./RsiBenchmarkSynthesizer.ts"
import { pickBoolean, pickNumber, pickString } from "./rsiLoopState.ts"

const asRecord = (value: unknown): Readonly<Record<string, unknown>> =>
  value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Readonly<Record<string, unknown>>)
    : {}

const toActionError = (err: BehavioralSurgeryMarketplaceError): ActionInvokeError =>
  new ActionInvokeError({
    status: err.status,
    code: err.code,
    message: err.message
  })

const parseModuleEntriesFromAction = (
  raw: unknown,
  fallbackRank: number
): ReadonlyArray<SurgeryEditedModuleEntry> => {
  if (!Array.isArray(raw) || raw.length === 0) {
    return buildDefaultCleanAttentionModules(fallbackRank)
  }
  const out: Array<SurgeryEditedModuleEntry> = []
  for (let i = 0; i < raw.length; i += 1) {
    const row = asRecord(raw[i])
    const key = pickString(row, "key", "module", "tensor")
    if (!key) continue
    const rank = Math.trunc(pickNumber(row, "rank") ?? fallbackRank)
    const relDelta = pickNumber(row, "relDelta", "rel_delta") ?? 0.0085
    out.push({ key, rank, relDelta })
  }
  return out.length > 0 ? out : buildDefaultCleanAttentionModules(fallbackRank)
}

export const registerBehavioralSurgeryActions = (
  actionInvoke: ActionInvokeServiceApi,
  api: BehavioralSurgeryMarketplaceServiceApi
): void => {
  const rolePubkeys = api.getDefaultRolePubkeys()
  actionInvoke.registerActions([
    {
      name: SURGERY_POST_ORDER_ACTION,
      version: 1,
      description:
        "Publish a signed NIP-MKT (3192/30192) behavioral-surgery-v1 SurgeryJobSpec order and lock conditional escrow.",
      effect: "create",
      idempotency: "idempotency_key",
      inputSchema: {
        type: "object",
        additionalProperties: true,
        required: ["base_model_sha256", "rubric_sha256"],
        properties: {
          job_id: { type: "string" },
          base_model_sha256: { type: "string" },
          model_family: { type: "string" },
          objective_profile: { type: "string" },
          target_allowlist: { type: "string" },
          var_keep: { type: "number" },
          max_rank: { type: "integer" },
          max_rel_delta: { type: "number" },
          max_kl_nats: { type: "number" },
          rubric_sha256: { type: "string" },
          eval_suite_sha256s: { type: "array", items: { type: "string" } },
          reviewer_pubkeys: { type: "array", items: { type: "string" } },
          price_msat: { type: "integer" },
          deadline_unix_s: { type: "integer" },
          quorum_threshold: { type: "integer" }
        }
      },
      invoke: ({ caller, input }) =>
        Effect.gen(function* () {
          const nowMs = yield* Clock.currentTimeMillis
          const rawSpec = isValidNonZeroSha256Hex(input["base_model_sha256"])
            ? {
                base_model_sha256: String(input["base_model_sha256"]),
                model_family: pickString(input, "model_family", "modelFamily") ?? "qwen4-35b-a3b",
                objective_profile:
                  pickString(input, "objective_profile", "objectiveProfile") ??
                  SURGERY_DEFAULT_OBJECTIVE_PROFILE,
                target_allowlist:
                  pickString(input, "target_allowlist", "targetAllowlist") ??
                  SURGERY_DEFAULT_TARGET_ALLOWLIST,
                var_keep: pickNumber(input, "var_keep", "varKeep") ?? 0.85,
                max_rank: Math.trunc(pickNumber(input, "max_rank", "maxRank") ?? 32),
                max_rel_delta: pickNumber(input, "max_rel_delta", "maxRelDelta") ?? 0.05,
                max_kl_nats: pickNumber(input, "max_kl_nats", "maxKlNats") ?? 0.1,
                rubric_sha256: String(input["rubric_sha256"] ?? ""),
                eval_suite_sha256s: Array.isArray(input["eval_suite_sha256s"])
                  ? input["eval_suite_sha256s"].map(String)
                  : [sha256Hex("default_suite_v1")],
                reviewer_pubkeys:
                  Array.isArray(input["reviewer_pubkeys"]) && input["reviewer_pubkeys"].length > 0
                    ? input["reviewer_pubkeys"].map(String)
                    : [rolePubkeys.checkerPubkey],
                price_msat: Math.max(0, Math.trunc(pickNumber(input, "price_msat") ?? 0)),
                deadline_unix_s: Math.trunc(
                  pickNumber(input, "deadline_unix_s") ?? Math.floor(nowMs / 1_000) + 7_200
                ),
                ...(pickString(input, "job_id", "jobId") !== undefined
                  ? { job_id: pickString(input, "job_id", "jobId") }
                  : {}),
                ...(pickNumber(input, "quorum_threshold", "quorumThreshold") !== undefined
                  ? {
                      quorum_threshold: Math.trunc(
                        pickNumber(input, "quorum_threshold", "quorumThreshold")!
                      )
                    }
                  : {})
              }
            : input["spec"]
          const parsed = parseSurgeryJobSpec(rawSpec)
          if (!parsed.ok) {
            return yield* new ActionInvokeError({
              status: 400,
              code: "invalid_input",
              message: parsed.error
            })
          }
          const job = yield* api
            .postOrder({ spec: parsed.value, ownerAccountId: caller.accountId })
            .pipe(Effect.mapError(toActionError))
          return {
            job_id: job.jobId,
            status: job.status,
            settlement_status: job.settlementStatus,
            order_event_id_3192: job.orderEvent3192.id,
            offering_head_event_id_30192: job.offeringHeadEvent30192.id,
            reviewer_pubkeys: job.spec.reviewer_pubkeys
          }
        })
    },
    {
      name: SURGERY_DELIVER_ADAPTER_ACTION,
      version: 1,
      description:
        "Deliver a cryptographically pinned attention-only LoRA adapter via NIP-CJ (25920/26920) with BEP 52 swarm Merkle locators.",
      effect: "write",
      idempotency: "idempotency_key",
      inputSchema: {
        type: "object",
        additionalProperties: true,
        required: ["job_id"],
        properties: {
          job_id: { type: "string" },
          pylon_id: { type: "string" },
          format: { type: "string", enum: ["peft_safetensors", "gguf_lora_v3"] },
          file_name: { type: "string" },
          adapter_payload: { type: "string" },
          exposure_ledger_clean: { type: "boolean" }
        }
      },
      invoke: ({ caller, input }) =>
        Effect.gen(function* () {
          const jobId = pickString(input, "job_id", "jobId")
          if (!jobId) {
            return yield* new ActionInvokeError({
              status: 400,
              code: "invalid_input",
              message: "'job_id' is required."
            })
          }
          const rawFmt = pickString(input, "format")
          const format: SurgeryAdapterFormat =
            rawFmt === "peft_safetensors" ? "peft_safetensors" : "gguf_lora_v3"
          const curJob = yield* api.getJob(jobId, caller.accountId).pipe(Effect.mapError(toActionError))
          const modules = parseModuleEntriesFromAction(
            input["module_targets"] ?? input["moduleTargets"],
            curJob.spec.max_rank
          )
          const updated = yield* api
            .deliverAdapter({
              jobId,
              callerAccountId: caller.accountId,
              pylonId: pickString(input, "pylon_id", "pylonId"),
              format,
              fileName: pickString(input, "file_name", "fileName"),
              adapterBytes: pickString(input, "adapter_payload", "adapterPayload"),
              moduleTargets: modules,
              targetAllowlistOverride: pickString(
                input,
                "target_allowlist",
                "targetAllowlistOverride"
              ),
              exposureLedgerClean:
                pickBoolean(input, "exposure_ledger_clean", "exposureLedgerClean") ?? true
            })
            .pipe(Effect.mapError(toActionError))
          return {
            job_id: updated.jobId,
            status: updated.status,
            adapter_sha256: updated.delivery?.locators.adapterSha256 ?? null,
            bep52_pieces_root: updated.delivery?.locators.bep52PiecesRoot ?? null,
            bep52_infohash_v2: updated.delivery?.locators.bep52InfohashV2 ?? null,
            claim_event_id_25920: updated.delivery?.claimEvent25920.id ?? null,
            result_event_id_26920: updated.delivery?.resultEvent26920.id ?? null,
            module_surface_admitted: updated.delivery?.moduleSurfaceAudit.admitted ?? false
          }
        })
    },
    {
      name: SURGERY_VERIFY_GATES_ACTION,
      version: 1,
      description:
        "Run independent Checker static bi_admit_surgical_target + Gates 1-6 (+ Gate 7) verification and emit a signed NIP-EVAL (3189) report.",
      effect: "write",
      idempotency: "idempotency_key",
      inputSchema: {
        type: "object",
        additionalProperties: true,
        required: ["job_id"],
        properties: {
          job_id: { type: "string" },
          gate3_kl_nats: { type: "number" },
          gate6_loop_watch_count: { type: "integer" },
          gate6_reason_parity_pass: { type: "boolean" },
          gate6_voice_parity_pass: { type: "boolean" }
        }
      },
      invoke: ({ caller, input }) =>
        Effect.gen(function* () {
          const jobId = pickString(input, "job_id", "jobId")
          if (!jobId) {
            return yield* new ActionInvokeError({
              status: 400,
              code: "invalid_input",
              message: "'job_id' is required."
            })
          }
          const scObj = asRecord(input["scorecard"] ?? input)
          const { job, report } = yield* api
            .verifyDeliveryWithChecker({
              jobId,
              callerAccountId: caller.accountId,
              scorecard: {
                ...(pickBoolean(scObj, "gate1_qualify_passed", "gate1QualifyPassed") !== undefined
                  ? {
                      gate1QualifyPassed: pickBoolean(
                        scObj,
                        "gate1_qualify_passed",
                        "gate1QualifyPassed"
                      )
                    }
                  : {}),
                ...(pickNumber(scObj, "gate3_kl_nats", "gate3KlNats") !== undefined
                  ? { gate3KlNats: pickNumber(scObj, "gate3_kl_nats", "gate3KlNats") }
                  : {}),
                ...(pickBoolean(scObj, "gate6_reason_parity_pass", "gate6ReasonParityPass") !==
                undefined
                  ? {
                      gate6ReasonParityPass: pickBoolean(
                        scObj,
                        "gate6_reason_parity_pass",
                        "gate6ReasonParityPass"
                      )
                    }
                  : {}),
                ...(pickBoolean(scObj, "gate6_voice_parity_pass", "gate6VoiceParityPass") !==
                undefined
                  ? {
                      gate6VoiceParityPass: pickBoolean(
                        scObj,
                        "gate6_voice_parity_pass",
                        "gate6VoiceParityPass"
                      )
                    }
                  : {}),
                ...(pickNumber(scObj, "gate6_loop_watch_count", "gate6LoopWatchCount") !== undefined
                  ? {
                      gate6LoopWatchCount: Math.trunc(
                        pickNumber(scObj, "gate6_loop_watch_count", "gate6LoopWatchCount")!
                      )
                    }
                  : {})
              }
            })
            .pipe(Effect.mapError(toActionError))
          return {
            job_id: job.jobId,
            status: job.status,
            admitted: report.admittedByGate1To6,
            eval_event_id_3189: report.evalEvent3189.id,
            reasons: report.admissionReasons,
            verdict: report.scorecard.verdict
          }
        })
    },
    {
      name: SURGERY_SETTLE_AND_PUBLISH_ACTION,
      version: 1,
      description:
        "Settle conditional escrow strictly on passing Gate 1-6 Checker quorum (0 on failure) and publish immutable NIP-EXT (3184) + PirateFace BEP 52 swarm release.",
      effect: "manage",
      idempotency: "idempotency_key",
      inputSchema: {
        type: "object",
        additionalProperties: true,
        required: ["job_id"],
        properties: {
          job_id: { type: "string" },
          package_slug: { type: "string" },
          version: { type: "string" },
          rsi_confirm_passed: { type: "boolean" }
        }
      },
      invoke: ({ caller, input }) =>
        Effect.gen(function* () {
          const jobId = pickString(input, "job_id", "jobId")
          if (!jobId) {
            return yield* new ActionInvokeError({
              status: 400,
              code: "invalid_input",
              message: "'job_id' is required."
            })
          }
          const settled = yield* api
            .settleAndPublish({
              jobId,
              callerAccountId: caller.accountId,
              packageSlug: pickString(input, "package_slug", "packageSlug"),
              version: pickString(input, "version"),
              rsiConfirmPassed: pickBoolean(input, "rsi_confirm_passed", "rsiConfirmPassed")
            })
            .pipe(Effect.mapError(toActionError))
          return {
            receipt: toSurgeryForgeShiftReceipt(settled)
          }
        })
    },
    {
      name: SURGERY_REVOKE_ADAPTER_ACTION,
      version: 1,
      description:
        "Publish an irreversible NIP-EXT (3185) revocation for a surgical LoRA adapter and enforce immediate admission refusal.",
      effect: "manage",
      idempotency: "idempotency_key",
      inputSchema: {
        type: "object",
        additionalProperties: true,
        required: ["adapter_id"],
        properties: {
          adapter_id: { type: "string" },
          reason: { type: "string" }
        }
      },
      invoke: ({ caller, input }) =>
        Effect.gen(function* () {
          const adapterId = pickString(input, "adapter_id", "adapterId", "adapter_sha256")
          if (!adapterId) {
            return yield* new ActionInvokeError({
              status: 400,
              code: "invalid_input",
              message: "'adapter_id' (or 'adapter_sha256') is required."
            })
          }
          const revoked = yield* api
            .revokeAdapter({
              adapterIdOrSha256: adapterId,
              callerAccountId: caller.accountId,
              reason: pickString(input, "reason") ?? "revoked_via_action_bus"
            })
            .pipe(Effect.mapError(toActionError))
          return {
            adapter_id: revoked.adapterId,
            adapter_sha256: revoked.manifest.adapter_sha256,
            revocation_event_id_3185: revoked.revocationEvent3185?.id ?? null
          }
        })
    },
    {
      name: SURGERY_GET_JOB_ACTION,
      version: 1,
      description:
        "Read behavioral-surgery-v1 job status, Nostr event references, and UI-safe Gate 1-7 scorecard summary.",
      effect: "read",
      idempotency: "no_side_effects",
      inputSchema: {
        type: "object",
        additionalProperties: true,
        required: ["job_id"],
        properties: {
          job_id: { type: "string" }
        }
      },
      invoke: ({ caller, input }) =>
        Effect.gen(function* () {
          const jobId = pickString(input, "job_id", "jobId")
          if (!jobId) {
            return yield* new ActionInvokeError({
              status: 400,
              code: "invalid_input",
              message: "'job_id' is required."
            })
          }
          const job = yield* api.getJob(jobId, caller.accountId).pipe(Effect.mapError(toActionError))
          return {
            receipt: toSurgeryForgeShiftReceipt(job)
          }
        })
    },
    {
      name: SURGERY_LIST_CATALOG_ACTION,
      version: 1,
      description:
        "List published NIP-EXT (3184) behavioral-surgery-v1 attention LoRA packages and UI-safe Gate 1-7 scorecards.",
      effect: "view",
      idempotency: "no_side_effects",
      inputSchema: {
        type: "object",
        additionalProperties: true,
        properties: {}
      },
      invoke: () =>
        Effect.gen(function* () {
          const pkgs = yield* api.listCatalog()
          return {
            count: pkgs.length,
            packages: pkgs.map((p) => ({
              adapter_id: p.adapterId,
              package_id: p.packageId,
              version: p.version,
              revoked: p.revocationEvent3185 !== null,
              release_event_id_3184: p.releaseEvent3184.id,
              revocation_event_id_3185: p.revocationEvent3185?.id ?? null,
              bep52_infohash_v2: p.locators.bep52InfohashV2,
              magnet_uri: p.locators.magnetUri,
              scorecard_summary: p.scorecardSummary
            }))
          }
        })
    }
  ])
}
