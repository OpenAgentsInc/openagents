/**
 * Open Behavioral Surgery Marketplace, Independent Checker, Conditional Settlement,
 * and `NIP-EXT` + PirateFace BEP 52 Publication Service (`behavioral-surgery-v1`, `#14548`, `#14597`).
 *
 * Implements the complete signed Nostr & Uniform Action Bus lifecycle:
 * 1. `NIP-MKT` (`3192` / `30192`) `SurgeryJobSpec` order & conditional escrow lock
 * 2. `NIP-PYLON` (`30200`) capability beacon + `NIP-CJ` (`25920` / `26920`) attention-only LoRA delivery
 * 3. Independent Checker `biAdmitSurgicalTarget` + Gates 1–6 (+ Gate 7) `NIP-EVAL` (`3189`) report
 * 4. Conditional Pay-for-Verified-Work settlement (`0` settled on any gate failure or expert/router
 *    contamination) + `NIP-EXT` (`3184` / `30184` / `3185` revocation) + PirateFace BEP 52 swarm locator.
 *
 * Strict Effect v4.2.0 (`0` `console.*`, `0` `Date.now()`, `0` `fs.*Sync`, `0` raw `fetch`,
 * `0` `*Unsafe`, `0` `new Promise`, `0` `setTimeout`/`setInterval`, `0` `extends Error`).
 */
import {
  Clock,
  Context,
  Effect,
  FileSystem,
  Layer,
  Option,
  Path,
  Ref,
  Semaphore
} from "effect"
import {
  admitFamilySurgicalSurface,
  admitSurgicalAdapter,
  admitSurgicalModuleSurface,
  BEHAVIORAL_SURGERY_CONTRACT,
  computeSurgeryBep52Locators,
  isDeepSeekV41SurgeryFamily,
  normalizeSha256Hex,
  sha256HexEqual,
  SURGERY_COLLEAGUE_OBJECTIVE_PROFILE,
  SURGERY_DEFAULT_TARGET_ALLOWLIST,
  type SurgeryAdapterManifest,
  type SurgeryJobSpec,
  toSurgeryScorecardDisplaySummary,
  validateSurgeryJobSpec
} from "@openagentsinc/shared/behavioral-surgery.ts"
import {
  buildPeftSafetensorsBuffer,
  validateSafetensorsSurgicalContract
} from "@openagentsinc/shared/behavioral-surgery-safetensors.ts"
import {
  generateNostrKeypair,
  getPublicKeyHex,
  type SignedNostrEvent
} from "@openagentsinc/shared/nip-schnorr.ts"
import { NodePersistenceLayer } from "@openagentsinc/shared/node/effect-filesystem.ts"
import { evaluateRsiConfirmGate } from "@openagentsinc/shared/rsi-service.ts"
import { utf8Encode } from "@openagentsinc/shared/sha256.ts"
import { ActionInvokeService } from "./ActionInvokeService.ts"
import { registerBehavioralSurgeryActions } from "./behavioralSurgeryMarketplaceActions.ts"
import {
  BehavioralSurgeryMarketplaceError,
  type BehavioralSurgeryMarketplaceServiceApi,
  type BehavioralSurgeryMarketplaceServiceOptions,
  buildDefaultCleanAttentionModules,
  buildDeliveryEnvelopePair,
  buildNipEvalReportPayload,
  buildOrderEnvelopePair,
  buildSettlementReleaseEnvelopes,
  type CheckerScorecardInput,
  defaultPassingScorecard,
  type DeliverSurgeryAdapterInput,
  type ExecuteAutoForgeInput,
  NOSTR_KIND_CJ_EXECUTION_CLAIM,
  NOSTR_KIND_CJ_EXECUTION_RESULT,
  NOSTR_KIND_EVAL_PUBLICATION,
  NOSTR_KIND_EXT_LISTING,
  NOSTR_KIND_EXT_RELEASE,
  NOSTR_KIND_EXT_REVOCATION,
  NOSTR_KIND_MKT_OFFERING_HEAD,
  NOSTR_KIND_MKT_ORDER,
  NOSTR_KIND_PYLON_BEACON,
  NOSTR_KIND_PYLON_RECEIPT,
  type PostSurgeryOrderInput,
  type PublishedSurgeryPackageRecord,
  type RegisterPylonBeaconInput,
  type RevokeSurgeryAdapterInput,
  type SettleAndPublishSurgeryInput,
  signAndVerifyRoleEvent,
  type SurgeryCheckerReportRecord,
  type SurgeryForgeShiftReceipt,
  type SurgeryMarketplaceJobRecord,
  type SurgeryMarketplaceRolePubkeys,
  type SurgeryProviderDeliveryRecord,
  toSurgeryForgeShiftReceipt,
  type VerifySurgeryDeliveryInput,
  verifySignedNostrEventFailClosed
} from "./behavioralSurgeryMarketplaceHelpers.ts"
import { canonicalJsonString, sha256Hex } from "./RsiBenchmarkSynthesizer.ts"
import { PersistedMap } from "./substrateSqliteStore.ts"

export {
  BehavioralSurgeryMarketplaceError,
  type BehavioralSurgeryMarketplaceServiceApi,
  type BehavioralSurgeryMarketplaceServiceOptions,
  buildDefaultCleanAttentionModules,
  NOSTR_KIND_CJ_EXECUTION_CLAIM,
  NOSTR_KIND_CJ_EXECUTION_RESULT,
  NOSTR_KIND_EVAL_PUBLICATION,
  NOSTR_KIND_EXT_LISTING,
  NOSTR_KIND_EXT_RELEASE,
  NOSTR_KIND_EXT_REVOCATION,
  NOSTR_KIND_MKT_OFFERING_HEAD,
  NOSTR_KIND_MKT_ORDER,
  NOSTR_KIND_PYLON_BEACON,
  NOSTR_KIND_PYLON_RECEIPT,
  toSurgeryForgeShiftReceipt,
  type CheckerScorecardInput,
  type DeliverSurgeryAdapterInput,
  type ExecuteAutoForgeInput,
  type PostSurgeryOrderInput,
  type PublishedSurgeryPackageRecord,
  type RegisterPylonBeaconInput,
  type RevokeSurgeryAdapterInput,
  type SettleAndPublishSurgeryInput,
  type SurgeryCheckerReportRecord,
  type SurgeryForgeShiftReceipt,
  type SurgeryMarketplaceJobRecord,
  type SurgeryMarketplaceRolePubkeys,
  type SurgeryProviderDeliveryRecord,
  type VerifySurgeryDeliveryInput
}

interface InternalMarketplaceState {
  readonly jobs: ReadonlyMap<string, SurgeryMarketplaceJobRecord>
  readonly packagesById: ReadonlyMap<string, PublishedSurgeryPackageRecord>
  readonly packageIdByAdapterSha: ReadonlyMap<string, string>
  readonly packageByVersionKey: ReadonlyMap<string, string>
  readonly pylonBeacons: ReadonlyMap<string, SignedNostrEvent>
  readonly relayEvents: ReadonlyArray<SignedNostrEvent>
}

export const makeBehavioralSurgeryMarketplaceEffect = Effect.fn(
  "BehavioralSurgeryMarketplaceService.make"
)(function* (
  deps: {
    readonly fs: FileSystem.FileSystem
    readonly pathSvc: Path.Path
  } & BehavioralSurgeryMarketplaceServiceOptions
): Effect.fn.Return<BehavioralSurgeryMarketplaceServiceApi> {
  const { fs, pathSvc } = deps
  const stagingDir = deps.stagingDir ?? "/tmp/openagents-behavioral-surgery"
  const minVarKeep = deps.minVarKeep ?? 0.85
  const persistence = deps.persistence ?? deps.actionInvoke?.persistence

  interface PersistedRoleKeyBundle {
    readonly buyerPrivateKeyHex: string
    readonly providerPrivateKeyHex: string
    readonly checkerPrivateKeyHex: string
    readonly publisherPrivateKeyHex: string
  }

  const persistedRoleKeys = persistence
    ? new PersistedMap<PersistedRoleKeyBundle>(persistence, "surgery.role_keys")
    : null
  const persistedJobs = persistence
    ? new PersistedMap<SurgeryMarketplaceJobRecord>(persistence, "surgery.jobs")
    : null
  const persistedPackages = persistence
    ? new PersistedMap<PublishedSurgeryPackageRecord>(persistence, "surgery.packages")
    : null
  const persistedBeacons = persistence
    ? new PersistedMap<SignedNostrEvent>(persistence, "surgery.beacons")
    : null
  const persistedRelayEvents = persistence
    ? new PersistedMap<SignedNostrEvent>(persistence, "surgery.relay_events")
    : null

  const existingRoleBundle = persistedRoleKeys?.get("default")
  const defaultBuyerPriv =
    deps.buyerPrivateKeyHex ??
    existingRoleBundle?.buyerPrivateKeyHex ??
    generateNostrKeypair().privateKeyHex
  const defaultProviderPriv =
    deps.providerPrivateKeyHex ??
    existingRoleBundle?.providerPrivateKeyHex ??
    generateNostrKeypair().privateKeyHex
  const defaultCheckerPriv =
    deps.checkerPrivateKeyHex ??
    existingRoleBundle?.checkerPrivateKeyHex ??
    generateNostrKeypair().privateKeyHex
  const defaultPublisherPriv =
    deps.publisherPrivateKeyHex ??
    existingRoleBundle?.publisherPrivateKeyHex ??
    generateNostrKeypair().privateKeyHex

  if (persistedRoleKeys && !existingRoleBundle) {
    persistedRoleKeys.set("default", {
      buyerPrivateKeyHex: defaultBuyerPriv,
      providerPrivateKeyHex: defaultProviderPriv,
      checkerPrivateKeyHex: defaultCheckerPriv,
      publisherPrivateKeyHex: defaultPublisherPriv
    })
  }

  const rolePubkeys: SurgeryMarketplaceRolePubkeys = {
    buyerPubkey: getPublicKeyHex(defaultBuyerPriv),
    providerPubkey: getPublicKeyHex(defaultProviderPriv),
    checkerPubkey: getPublicKeyHex(defaultCheckerPriv),
    publisherPubkey: getPublicKeyHex(defaultPublisherPriv)
  }

  const initialJobs = new Map<string, SurgeryMarketplaceJobRecord>()
  if (persistedJobs) {
    for (const [k, v] of persistedJobs.entries()) initialJobs.set(k, v)
  }
  const initialPackages = new Map<string, PublishedSurgeryPackageRecord>()
  const initialPkgBySha = new Map<string, string>()
  const initialPkgByVer = new Map<string, string>()
  if (persistedPackages) {
    for (const [k, pkg] of persistedPackages.entries()) {
      initialPackages.set(k, pkg)
      initialPkgBySha.set(pkg.locators.adapterSha256.toLowerCase(), pkg.adapterId)
      initialPkgByVer.set(`${pkg.packageId}@${pkg.version}`, pkg.manifestSha256)
    }
  }
  const initialBeacons = new Map<string, SignedNostrEvent>()
  if (persistedBeacons) {
    for (const [k, ev] of persistedBeacons.entries()) initialBeacons.set(k, ev)
  }
  const initialRelayEvents: Array<SignedNostrEvent> = persistedRelayEvents
    ? [...persistedRelayEvents.values()].sort((a, b) => a.created_at - b.created_at)
    : []

  const commitMarketplaceState = (next: InternalMarketplaceState): Effect.Effect<void> =>
    Effect.gen(function* () {
      yield* Ref.set(stateRef, next)
      if (persistedJobs) {
        for (const [k, v] of next.jobs.entries()) persistedJobs.set(k, v)
      }
      if (persistedPackages) {
        for (const [k, v] of next.packagesById.entries()) persistedPackages.set(k, v)
      }
      if (persistedBeacons) {
        for (const [k, v] of next.pylonBeacons.entries()) persistedBeacons.set(k, v)
      }
      if (persistedRelayEvents) {
        for (const ev of next.relayEvents) {
          persistedRelayEvents.set(ev.id, ev)
        }
      }
    })

  const writeLock = yield* Semaphore.make(1)
  const stateRef = yield* Ref.make<InternalMarketplaceState>({
    jobs: initialJobs,
    packagesById: initialPackages,
    packageIdByAdapterSha: initialPkgBySha,
    packageByVersionKey: initialPkgByVer,
    pylonBeacons: initialBeacons,
    relayEvents: initialRelayEvents
  })

  const getDefaultRolePubkeys = (): SurgeryMarketplaceRolePubkeys => rolePubkeys

  const requireJob = (
    state: InternalMarketplaceState,
    jobId: string,
    callerAccountId?: string | undefined
  ): Effect.Effect<SurgeryMarketplaceJobRecord, BehavioralSurgeryMarketplaceError> => {
    const found = state.jobs.get(jobId.trim())
    if (!found) {
      return Effect.fail(
        new BehavioralSurgeryMarketplaceError({
          code: "not_found",
          status: 404,
          message: `Behavioral surgery job '${jobId}' was not found.`
        })
      )
    }
    if (
      callerAccountId !== undefined &&
      found.ownerAccountId !== undefined &&
      found.ownerAccountId !== callerAccountId
    ) {
      return Effect.fail(
        new BehavioralSurgeryMarketplaceError({
          code: "unauthorized_signer",
          status: 403,
          message: "Access denied: caller is not authorized for this behavioral surgery job."
        })
      )
    }
    return Effect.succeed(found)
  }

  const registerPylonBeacon = Effect.fn("BehavioralSurgeryMarketplaceService.registerPylonBeacon")(
    function* (input: RegisterPylonBeaconInput) {
      const nowMs = yield* Clock.currentTimeMillis
      const nowUnixS = Math.floor(nowMs / 1_000)
      const pylonId = input.pylonId.trim()
      if (pylonId.length === 0) {
        return yield* new BehavioralSurgeryMarketplaceError({
          code: "invalid_payload",
          status: 400,
          message: "pylonId must be non-empty for NIP-PYLON 30200 beacon."
        })
      }
      const validUntil = nowUnixS + Math.max(60, Math.trunc(input.validForSeconds ?? 3_600))
      const beaconEvent = input.signedBeaconEvent
        ? yield* verifySignedNostrEventFailClosed(
            input.signedBeaconEvent,
            NOSTR_KIND_PYLON_BEACON,
            ["t", "oa:pylon:beacon:v1"]
          )
        : yield* signAndVerifyRoleEvent(
            {
              kind: NOSTR_KIND_PYLON_BEACON,
              createdAtUnixS: nowUnixS,
              tags: [
                ["d", pylonId],
                ["t", "oa:pylon:beacon:v1"],
                ["cap", "post-train:bounded-ipo"],
                ["contract", BEHAVIORAL_SURGERY_CONTRACT],
                ["expiration", String(validUntil)]
              ],
              contentObj: {
                v: 1,
                pylon_id: pylonId,
                hardware_class: input.hardwareClass.trim() || "gpu-a100-80gb",
                capabilities: ["post-train:bounded-ipo", BEHAVIORAL_SURGERY_CONTRACT],
                free_slots: Math.max(0, Math.trunc(input.freeSlots ?? 2)),
                valid_until: validUntil
              },
              privateKeyHex: input.providerPrivateKeyHex ?? defaultProviderPriv
            },
            ["t", "oa:pylon:beacon:v1"]
          )

      yield* writeLock.withPermits(1)(
        Effect.gen(function* () {
          const cur = yield* Ref.get(stateRef)
          const nextBeacons = new Map(cur.pylonBeacons)
          nextBeacons.set(pylonId, beaconEvent)
          yield* commitMarketplaceState({
            ...cur,
            pylonBeacons: nextBeacons,
            relayEvents: [...cur.relayEvents, beaconEvent]
          })
        })
      )
      return beaconEvent
    }
  )

  const postOrder = Effect.fn("BehavioralSurgeryMarketplaceService.postOrder")(function* (
    input: PostSurgeryOrderInput
  ) {
    const nowMs = yield* Clock.currentTimeMillis
    const nowUnixS = Math.floor(nowMs / 1_000)

    const validation = validateSurgeryJobSpec(input.spec)
    if (!validation.valid) {
      return yield* new BehavioralSurgeryMarketplaceError({
        code: "invalid_job_spec",
        status: 422,
        message: `Invalid SurgeryJobSpec: ${validation.errors.join("; ")}`,
        reasons: [...validation.errors]
      })
    }
    if (input.spec.target_allowlist !== SURGERY_DEFAULT_TARGET_ALLOWLIST) {
      return yield* new BehavioralSurgeryMarketplaceError({
        code: "invalid_job_spec",
        status: 422,
        message: `behavioral-surgery-v1 requires target_allowlist === "${SURGERY_DEFAULT_TARGET_ALLOWLIST}" (got "${input.spec.target_allowlist}").`,
        reasons: ["invalid_target_allowlist"]
      })
    }
    if (input.spec.var_keep < minVarKeep) {
      return yield* new BehavioralSurgeryMarketplaceError({
        code: "invalid_job_spec",
        status: 422,
        message: `behavioral-surgery-v1 requires benign null-space var_keep >= ${minVarKeep} (got ${input.spec.var_keep}).`,
        reasons: ["var_keep_below_floor"]
      })
    }

    const jobId =
      input.spec.job_id?.trim() ||
      `surg_${sha256Hex(`${input.spec.base_model_sha256}:${input.spec.rubric_sha256}:${nowMs}`).slice(0, 16)}`
    const normalizedSpec: SurgeryJobSpec = {
      ...input.spec,
      base_model_sha256: input.spec.base_model_sha256.toLowerCase(),
      rubric_sha256: input.spec.rubric_sha256.toLowerCase(),
      eval_suite_sha256s: input.spec.eval_suite_sha256s.map((s) => s.toLowerCase()),
      reviewer_pubkeys: input.spec.reviewer_pubkeys.map((pk) => pk.toLowerCase()),
      job_id: jobId
    }
    const specJson = canonicalJsonString(normalizedSpec)
    const specSha256 = sha256Hex(specJson)
    const buyerPriv = input.buyerPrivateKeyHex ?? defaultBuyerPriv

    const { offeringHeadEvent30192, orderEvent3192 } = yield* buildOrderEnvelopePair({
      jobId,
      normalizedSpec,
      specSha256,
      nowUnixS,
      buyerPriv,
      ...(input.signedOfferingHeadEvent !== undefined
        ? { signedOfferingHeadEvent: input.signedOfferingHeadEvent }
        : {}),
      ...(input.signedOrderEvent !== undefined ? { signedOrderEvent: input.signedOrderEvent } : {})
    })

    const quorumThreshold = Math.max(
      1,
      Math.min(
        normalizedSpec.reviewer_pubkeys.length,
        Math.trunc(normalizedSpec.quorum_threshold ?? 1)
      )
    )
    const escrowLockedMsat = Math.max(0, Math.trunc(normalizedSpec.price_msat))

    const jobRecord: SurgeryMarketplaceJobRecord = {
      jobId,
      ...(input.ownerAccountId !== undefined ? { ownerAccountId: input.ownerAccountId } : {}),
      spec: normalizedSpec,
      specSha256,
      buyerPubkey: orderEvent3192.pubkey,
      status: "open_order",
      settlementStatus: escrowLockedMsat > 0 ? "escrowed" : "zero_bounty",
      escrowLockedMsat,
      settledMsat: 0,
      quorumThreshold,
      orderEvent3192,
      offeringHeadEvent30192,
      delivery: null,
      checkerReports: [],
      pylonReceiptEvent3201: null,
      publishedPackage: null,
      rejectionReasons: [],
      createdAtUnixS: nowUnixS,
      updatedAtUnixS: nowUnixS
    }

    yield* writeLock.withPermits(1)(
      Effect.gen(function* () {
        const cur = yield* Ref.get(stateRef)
        if (cur.jobs.has(jobId)) {
          return yield* new BehavioralSurgeryMarketplaceError({
            code: "duplicate_job",
            status: 409,
            message: `Surgery job '${jobId}' already exists.`
          })
        }
        const nextJobs = new Map(cur.jobs)
        nextJobs.set(jobId, jobRecord)
        yield* commitMarketplaceState({
          ...cur,
          jobs: nextJobs,
          relayEvents: [...cur.relayEvents, offeringHeadEvent30192, orderEvent3192]
        })
      })
    )
    return jobRecord
  })

  const deliverAdapter = Effect.fn("BehavioralSurgeryMarketplaceService.deliverAdapter")(function* (
    input: DeliverSurgeryAdapterInput
  ) {
    const nowMs = yield* Clock.currentTimeMillis
    const nowUnixS = Math.floor(nowMs / 1_000)
    const curState = yield* Ref.get(stateRef)
    const job = yield* requireJob(curState, input.jobId, input.callerAccountId)

    if (job.status !== "open_order" && job.status !== "claimed_training") {
      return yield* new BehavioralSurgeryMarketplaceError({
        code: "job_wrong_state",
        status: 409,
        message: `Cannot deliver adapter for job '${job.jobId}' in state '${job.status}'.`
      })
    }

    const defaultFileName =
      input.format === "gguf_lora_v3"
        ? `${job.jobId}-attn.gguf`
        : "adapter_model.safetensors"
    const cleanFileName =
      (input.fileName ?? defaultFileName).trim().replace(/^\/+/, "").split("/").pop() ||
      defaultFileName

    if (input.adapterBytes === undefined && input.moduleTargets.length === 0) {
      return yield* new BehavioralSurgeryMarketplaceError({
        code: "invalid_payload",
        status: 422,
        message:
          "Surgical LoRA delivery requires explicit adapterBytes or non-empty moduleTargets (fail-closed)."
      })
    }

    const rawBytes: Uint8Array =
      input.adapterBytes instanceof Uint8Array
        ? input.adapterBytes
        : typeof input.adapterBytes === "string"
          ? utf8Encode(input.adapterBytes)
          : buildPeftSafetensorsBuffer(
              input.moduleTargets.map((m) => ({
                baseKey: m.key,
                rank: Math.max(1, Math.trunc(m.rank)),
                targetRelDelta: m.relDelta
              }))
            )

    const computedLocators = computeSurgeryBep52Locators(cleanFileName, rawBytes)
    const locators = {
      ...computedLocators,
      ...(normalizeSha256Hex(input.precomputedAdapterSha256) !== null
        ? { adapterSha256: normalizeSha256Hex(input.precomputedAdapterSha256)! }
        : {}),
      ...(normalizeSha256Hex(input.precomputedBep52PiecesRoot) !== null
        ? { bep52PiecesRoot: normalizeSha256Hex(input.precomputedBep52PiecesRoot)! }
        : {}),
      ...(normalizeSha256Hex(input.precomputedBep52InfohashV2) !== null
        ? { bep52InfohashV2: normalizeSha256Hex(input.precomputedBep52InfohashV2)! }
        : {})
    }

    const jobDir = pathSvc.join(stagingDir, job.jobId)
    const stagedPath = pathSvc.join(jobDir, cleanFileName)
    yield* fs.makeDirectory(jobDir, { recursive: true }).pipe(
      Effect.flatMap(() => fs.writeFile(stagedPath, rawBytes)),
      Effect.mapError(
        (e) =>
          new BehavioralSurgeryMarketplaceError({
            code: "storage_io_failed",
            status: 500,
            message: `Failed staging surgical adapter artifact: ${e.message}`
          })
      )
    )

    const baseModuleAudit = isDeepSeekV41SurgeryFamily(job.spec.model_family)
      ? admitFamilySurgicalSurface(job.spec.model_family, input.moduleTargets, {
          maxRank: job.spec.max_rank,
          relDeltaLimit: job.spec.max_rel_delta
        })
      : admitSurgicalModuleSurface(input.moduleTargets, {
          maxRank: job.spec.max_rank,
          relDeltaLimit: job.spec.max_rel_delta
        })
    const safetensorsCheck =
      input.format === "peft_safetensors" && input.adapterBytes instanceof Uint8Array
        ? validateSafetensorsSurgicalContract(rawBytes, job.spec.model_family)
        : null
    const moduleSurfaceAudit =
      safetensorsCheck !== null && !safetensorsCheck.admitted
        ? {
            ...baseModuleAudit,
            admitted: false,
            violations: [
              ...baseModuleAudit.violations,
              ...safetensorsCheck.reasons.map((r) => ({
                key: r,
                status: "target_forbidden" as const
              }))
            ]
          }
        : baseModuleAudit

    const providerPriv = input.providerPrivateKeyHex ?? defaultProviderPriv
    const pylonId = input.pylonId?.trim() || "pylon_bounded_ipo_01"

    const { claimEvent25920, resultEvent26920 } = yield* buildDeliveryEnvelopePair({
      job,
      pylonId,
      format: input.format,
      locators,
      moduleSurfaceAudit,
      exposureLedgerClean: input.exposureLedgerClean,
      nowUnixS,
      providerPriv,
      ...(input.signedClaimEvent !== undefined ? { signedClaimEvent: input.signedClaimEvent } : {}),
      ...(input.signedResultEvent !== undefined
        ? { signedResultEvent: input.signedResultEvent }
        : {})
    })

    const delivery: SurgeryProviderDeliveryRecord = {
      providerPubkey: resultEvent26920.pubkey,
      pylonId,
      format: input.format,
      fileName: cleanFileName,
      stagedAdapterPath: stagedPath,
      adapterBytesCount: rawBytes.byteLength,
      locators,
      moduleTargets: [...input.moduleTargets],
      targetAllowlist: input.targetAllowlistOverride ?? job.spec.target_allowlist,
      moduleSurfaceAudit,
      exposureLedgerClean: input.exposureLedgerClean,
      feeMsat: Math.max(0, Math.trunc(input.feeMsat ?? 0)),
      payoutAddress: input.payoutAddress?.trim() ?? "",
      claimEvent25920,
      resultEvent26920,
      deliveredAtUnixS: nowUnixS
    }

    return yield* writeLock.withPermits(1)(
      Effect.gen(function* () {
        const latest = yield* Ref.get(stateRef)
        const latestJob = yield* requireJob(latest, job.jobId)
        const updatedJob: SurgeryMarketplaceJobRecord = {
          ...latestJob,
          status: "delivered_awaiting_check",
          delivery,
          updatedAtUnixS: nowUnixS
        }
        const nextJobs = new Map(latest.jobs)
        nextJobs.set(updatedJob.jobId, updatedJob)
        yield* commitMarketplaceState({
          ...latest,
          jobs: nextJobs,
          relayEvents: [...latest.relayEvents, claimEvent25920, resultEvent26920]
        })
        return updatedJob
      })
    )
  })

  const verifyDeliveryWithChecker = Effect.fn(
    "BehavioralSurgeryMarketplaceService.verifyDeliveryWithChecker"
  )(function* (input: VerifySurgeryDeliveryInput) {
    const nowMs = yield* Clock.currentTimeMillis
    const nowUnixS = Math.floor(nowMs / 1_000)
    const curState = yield* Ref.get(stateRef)
    const job = yield* requireJob(curState, input.jobId, input.callerAccountId)

    if (!job.delivery) {
      return yield* new BehavioralSurgeryMarketplaceError({
        code: "job_wrong_state",
        status: 409,
        message: `Job '${job.jobId}' has no provider delivery to check.`
      })
    }

    const checkerPriv = input.checkerPrivateKeyHex ?? defaultCheckerPriv
    const evaluatorPubkey = input.signedEvalEvent
      ? input.signedEvalEvent.pubkey.toLowerCase()
      : getPublicKeyHex(checkerPriv)

    const rawSurfaceAudit = isDeepSeekV41SurgeryFamily(job.spec.model_family)
      ? admitFamilySurgicalSurface(job.spec.model_family, job.delivery.moduleTargets, {
          maxRank: job.spec.max_rank,
          relDeltaLimit: job.spec.max_rel_delta
        })
      : admitSurgicalModuleSurface(job.delivery.moduleTargets, {
          maxRank: job.spec.max_rank,
          relDeltaLimit: job.spec.max_rel_delta
        })
    const surfaceAudit =
      !job.delivery.moduleSurfaceAudit.admitted && rawSurfaceAudit.admitted
        ? job.delivery.moduleSurfaceAudit
        : rawSurfaceAudit
    const allowlistClean = job.delivery.targetAllowlist === SURGERY_DEFAULT_TARGET_ALLOWLIST
    const moduleSurfaceClean = surfaceAudit.admitted && allowlistClean

    const scorecard = defaultPassingScorecard({
      spec: job.spec,
      evaluatorPubkey,
      evaluatedAtUnixS: nowUnixS,
      moduleSurfaceClean,
      exposureLedgerClean: job.delivery.exposureLedgerClean,
      overrides: input.scorecard
    })

    const rsiConfirmResult = input.rsiConfirmInput
      ? evaluateRsiConfirmGate({
          direction: input.rsiConfirmInput.direction,
          taskBaseBps: input.rsiConfirmInput.taskBaseBps,
          taskCandBps: input.rsiConfirmInput.taskCandBps,
          goldenRegressed: input.rsiConfirmInput.goldenRegressed ?? false,
          harnessErrors: input.rsiConfirmInput.harnessErrors ?? 0,
          efficiencyGainBps: input.rsiConfirmInput.efficiencyGainBps ?? 0,
          bootstrapIterations: 2_000
        })
      : null

    const reportPayload = buildNipEvalReportPayload({
      spec: job.spec,
      delivery: job.delivery,
      scorecard,
      rsiConfirmResult,
      startedAtUnixS: Math.max(0, nowUnixS - 1),
      endedAtUnixS: nowUnixS
    })
    const reportSha256 = sha256Hex(canonicalJsonString(reportPayload))

    const evalEvent3189 = input.signedEvalEvent
      ? yield* verifySignedNostrEventFailClosed(
          input.signedEvalEvent,
          NOSTR_KIND_EVAL_PUBLICATION,
          ["t", "oa:eval:v1"]
        )
      : yield* signAndVerifyRoleEvent(
          {
            kind: NOSTR_KIND_EVAL_PUBLICATION,
            createdAtUnixS: nowUnixS,
            tags: [
              ["t", "oa:eval:v1"],
              ["x", reportSha256],
              ["e", job.delivery.resultEvent26920.id, "", "subject"],
              ["contract", BEHAVIORAL_SURGERY_CONTRACT]
            ],
            contentObj: {
              v: "openagents.eval-publication.v1",
              requires: [BEHAVIORAL_SURGERY_CONTRACT],
              report: `sha256:${reportSha256}`,
              report_body: reportPayload,
              subject: `${job.spec.base_model_sha256}:${job.delivery.locators.adapterSha256}`,
              supersedes: []
            },
            privateKeyHex: checkerPriv
          },
          ["t", "oa:eval:v1"]
        )

    const candidateManifest: SurgeryAdapterManifest = {
      base_model_sha256: job.spec.base_model_sha256,
      adapter_sha256: job.delivery.locators.adapterSha256,
      format: job.delivery.format,
      n_modules: surfaceAudit.nModules,
      rank: Math.max(1, surfaceAudit.maxRank),
      mean_rel_delta: surfaceAudit.meanRelDelta,
      max_rel_delta: surfaceAudit.maxRelDelta,
      exposure_ledger_clean: job.delivery.exposureLedgerClean,
      eval_report_event_ids: [evalEvent3189.id],
      bep52_pieces_root: job.delivery.locators.bep52PiecesRoot,
      bep52_infohash_v2: job.delivery.locators.bep52InfohashV2,
      fee_msat: job.delivery.feeMsat,
      payout_address: job.delivery.payoutAddress,
      scorecard,
      adapter_id: `${job.jobId}_lora`,
      model_family: job.spec.model_family,
      objective_profile: job.spec.objective_profile,
      target_allowlist: job.delivery.targetAllowlist,
      adapter_bytes: job.delivery.adapterBytesCount
    }

    const admission = admitSurgicalAdapter({
      manifest: candidateManifest,
      expectedBaseModelSha256: job.spec.base_model_sha256,
      observedAdapterSha256: job.delivery.locators.adapterSha256,
      policy: {
        maxRank: job.spec.max_rank,
        maxRelDelta: job.spec.max_rel_delta,
        maxKlNats: job.spec.max_kl_nats,
        requireBep52Locators: true,
        requireGate7: job.spec.objective_profile === SURGERY_COLLEAGUE_OBJECTIVE_PROFILE,
        trustedEvaluatorPubkeys: job.spec.reviewer_pubkeys,
        ...input.policyOverrides
      }
    })

    const extraReasons = surfaceAudit.admitted ? [] : (["gate5_non_attention_surface"] as const)
    const extraDetails = surfaceAudit.violations.map(
      (v) => `bi_admit_surgical_target("${v.key}") -> ${v.status}`
    )
    const admittedByGate1To6 =
      admission.admitted &&
      surfaceAudit.admitted &&
      (rsiConfirmResult === null || rsiConfirmResult.passed)

    const reportRecord: SurgeryCheckerReportRecord = {
      evaluatorPubkey,
      evalEvent3189,
      reportSha256,
      scorecard,
      moduleSurfaceAudit: surfaceAudit,
      admittedByGate1To6,
      admissionReasons: admission.admitted
        ? [...extraReasons]
        : [...admission.reasons, ...extraReasons.filter((r) => !admission.reasons.includes(r))],
      admissionDetails: admission.admitted
        ? [
            ...extraDetails,
            ...(rsiConfirmResult !== null && !rsiConfirmResult.passed
              ? ["rsi_confirm_gate7_failed"]
              : [])
          ]
        : [...admission.details, ...extraDetails],
      rsiConfirmResult,
      evaluatedAtUnixS: nowUnixS
    }

    const updatedJob = yield* writeLock.withPermits(1)(
      Effect.gen(function* () {
        const latest = yield* Ref.get(stateRef)
        const latestJob = yield* requireJob(latest, job.jobId)
        const dedupedReports = [
          ...latestJob.checkerReports.filter(
            (r) => !sha256HexEqual(r.evaluatorPubkey, evaluatorPubkey)
          ),
          reportRecord
        ]
        const passingTrustedCount = dedupedReports.filter(
          (r) =>
            r.admittedByGate1To6 &&
            latestJob.spec.reviewer_pubkeys.some((pk) => sha256HexEqual(pk, r.evaluatorPubkey))
        ).length
        const nextStatus =
          passingTrustedCount >= latestJob.quorumThreshold
            ? "verified_quorum_met"
            : latestJob.status
        const nextJob: SurgeryMarketplaceJobRecord = {
          ...latestJob,
          status: nextStatus,
          checkerReports: dedupedReports,
          updatedAtUnixS: nowUnixS
        }
        const nextJobs = new Map(latest.jobs)
        nextJobs.set(nextJob.jobId, nextJob)
        yield* commitMarketplaceState({
          ...latest,
          jobs: nextJobs,
          relayEvents: [...latest.relayEvents, evalEvent3189]
        })
        return nextJob
      })
    )

    return { job: updatedJob, report: reportRecord }
  })

  const settleAndPublish = Effect.fn("BehavioralSurgeryMarketplaceService.settleAndPublish")(
    function* (input: SettleAndPublishSurgeryInput) {
      const nowMs = yield* Clock.currentTimeMillis
      const nowUnixS = Math.floor(nowMs / 1_000)
      const curState = yield* Ref.get(stateRef)
      const job = yield* requireJob(curState, input.jobId, input.callerAccountId)

      if (job.status === "settled_published" || job.status === "rejected_quarantined") {
        return job
      }
      if (!job.delivery) {
        return yield* new BehavioralSurgeryMarketplaceError({
          code: "job_wrong_state",
          status: 409,
          message: `Cannot settle surgery job '${job.jobId}' before provider adapter delivery.`
        })
      }

      const passingReports = job.checkerReports.filter(
        (r) =>
          r.admittedByGate1To6 &&
          job.spec.reviewer_pubkeys.some((pk) => sha256HexEqual(pk, r.evaluatorPubkey))
      )
      const rsiConfirmOk = input.rsiConfirmPassed ?? true
      const quorumMet = passingReports.length >= job.quorumThreshold && rsiConfirmOk

      // Fail-closed Pay-for-Verified-Work: ANY gate failure, expert/router contamination,
      // missing Checker quorum, or RSI Confirm failure settles strictly 0!
      if (!quorumMet) {
        const collectedReasons: Array<string> = []
        for (const rep of job.checkerReports) {
          for (const code of rep.admissionReasons) {
            if (!collectedReasons.includes(code)) collectedReasons.push(code)
          }
          for (const det of rep.admissionDetails) {
            if (!collectedReasons.includes(det)) collectedReasons.push(det)
          }
        }
        if (!rsiConfirmOk) {
          collectedReasons.push("rsi_confirm_gate7_failed")
        }
        if (collectedReasons.length === 0) {
          collectedReasons.push("checker_quorum_not_met")
        }

        return yield* writeLock.withPermits(1)(
          Effect.gen(function* () {
            const latest = yield* Ref.get(stateRef)
            const latestJob = yield* requireJob(latest, job.jobId)
            const quarantined: SurgeryMarketplaceJobRecord = {
              ...latestJob,
              status: "rejected_quarantined",
              settlementStatus: "refunded_zero_settled",
              settledMsat: 0,
              rejectionReasons: collectedReasons,
              updatedAtUnixS: nowUnixS
            }
            const nextJobs = new Map(latest.jobs)
            nextJobs.set(quarantined.jobId, quarantined)
            yield* commitMarketplaceState({ ...latest, jobs: nextJobs })
            return quarantined
          })
        )
      }

      const primaryReport = passingReports[0]!
      const deliv = job.delivery
      const publisherPriv = input.publisherPrivateKeyHex ?? defaultPublisherPriv
      const buyerPriv = input.buyerPrivateKeyHex ?? defaultBuyerPriv
      const effectiveBuyerPubkey = input.signedPylonReceiptEvent
        ? input.signedPylonReceiptEvent.pubkey.toLowerCase()
        : getPublicKeyHex(buyerPriv)
      if (!sha256HexEqual(effectiveBuyerPubkey, job.buyerPubkey)) {
        return yield* new BehavioralSurgeryMarketplaceError({
          code: "unauthorized_signer",
          status: 403,
          message: `Settlement signer (${effectiveBuyerPubkey}) does not match order buyer pubkey (${job.buyerPubkey}).`
        })
      }
      const publisherPubkey = input.signedExtReleaseEvent
        ? input.signedExtReleaseEvent.pubkey.toLowerCase()
        : getPublicKeyHex(publisherPriv)
      const slug =
        (input.packageSlug ?? job.jobId).trim().replace(/[^a-zA-Z0-9._-]/g, "-") || job.jobId
      const version = (input.version ?? "1.0.0").trim() || "1.0.0"
      const packageId = `${publisherPubkey}:${slug}`
      const adapterId = `surg_pkg_${slug}_${version}`

      const manifest: SurgeryAdapterManifest = {
        base_model_sha256: job.spec.base_model_sha256,
        adapter_sha256: deliv.locators.adapterSha256,
        format: deliv.format,
        n_modules: deliv.moduleSurfaceAudit.nModules,
        rank: deliv.moduleSurfaceAudit.maxRank,
        mean_rel_delta: deliv.moduleSurfaceAudit.meanRelDelta,
        max_rel_delta: deliv.moduleSurfaceAudit.maxRelDelta,
        exposure_ledger_clean: deliv.exposureLedgerClean,
        eval_report_event_ids: passingReports.map((r) => r.evalEvent3189.id),
        bep52_pieces_root: deliv.locators.bep52PiecesRoot,
        bep52_infohash_v2: deliv.locators.bep52InfohashV2,
        fee_msat: deliv.feeMsat,
        payout_address: deliv.payoutAddress,
        scorecard: primaryReport.scorecard,
        adapter_id: adapterId,
        model_family: job.spec.model_family,
        objective_profile: job.spec.objective_profile,
        target_allowlist: deliv.targetAllowlist,
        adapter_bytes: deliv.adapterBytesCount
      }

      // Final defense-in-depth admission check before releasing escrow or publishing NIP-EXT 3184
      const finalCheck = admitSurgicalAdapter({
        manifest,
        expectedBaseModelSha256: job.spec.base_model_sha256,
        observedAdapterSha256: deliv.locators.adapterSha256,
        policy: {
          maxRank: job.spec.max_rank,
          maxRelDelta: job.spec.max_rel_delta,
          maxKlNats: job.spec.max_kl_nats,
          requireBep52Locators: true,
          trustedEvaluatorPubkeys: job.spec.reviewer_pubkeys
        }
      })
      if (!finalCheck.admitted) {
        return yield* new BehavioralSurgeryMarketplaceError({
          code: "gate_admission_failed",
          status: 422,
          message: `Refused settlement: ${finalCheck.details.join("; ")}`,
          reasons: [...finalCheck.reasons]
        })
      }

      const manifestSha256 = sha256Hex(canonicalJsonString(manifest))

      const { pylonReceiptEvent3201, releaseEvent3184, listingEvent30184 } =
        yield* buildSettlementReleaseEnvelopes({
          job,
          deliv,
          manifest,
          manifestSha256,
          slug,
          packageId,
          version,
          nowUnixS,
          buyerPriv,
          publisherPriv,
          ...(input.signedPylonReceiptEvent !== undefined
            ? { signedPylonReceiptEvent: input.signedPylonReceiptEvent }
            : {}),
          ...(input.signedExtReleaseEvent !== undefined
            ? { signedExtReleaseEvent: input.signedExtReleaseEvent }
            : {}),
          ...(input.signedExtListingEvent !== undefined
            ? { signedExtListingEvent: input.signedExtListingEvent }
            : {})
        })

      const scorecardSummary = toSurgeryScorecardDisplaySummary(manifest, undefined, {
        nipExtReleaseEventId: releaseEvent3184.id,
        ...(input.rsiConfirmPassed !== undefined
          ? { rsiConfirmGatePassed: input.rsiConfirmPassed }
          : {}),
        ...(input.rsiConfirmPValue !== undefined
          ? { rsiConfirmPValue: input.rsiConfirmPValue }
          : {})
      })

      const publishedPkg: PublishedSurgeryPackageRecord = {
        adapterId,
        packageId,
        version,
        ...(job.ownerAccountId !== undefined ? { ownerAccountId: job.ownerAccountId } : {}),
        publisherPubkey,
        manifest,
        manifestSha256,
        locators: deliv.locators,
        stagedAdapterPath: deliv.stagedAdapterPath,
        releaseEvent3184,
        listingEvent30184,
        revocationEvent3185: null,
        scorecardSummary,
        publishedAtUnixS: nowUnixS
      }

      return yield* writeLock.withPermits(1)(
        Effect.gen(function* () {
          const latest = yield* Ref.get(stateRef)
          const latestJob = yield* requireJob(latest, job.jobId)
          const versionKey = `${packageId}@${version}`
          const existingDigest = latest.packageByVersionKey.get(versionKey)
          if (existingDigest !== undefined && existingDigest !== manifestSha256) {
            return yield* new BehavioralSurgeryMarketplaceError({
              code: "publisher_equivocation",
              status: 409,
              message: `Publisher equivocation detected on '${versionKey}': manifest digest mismatch.`
            })
          }

          const settledJob: SurgeryMarketplaceJobRecord = {
            ...latestJob,
            status: "settled_published",
            settlementStatus:
              latestJob.escrowLockedMsat > 0 ? "settled_verified" : "zero_bounty",
            settledMsat: latestJob.escrowLockedMsat,
            pylonReceiptEvent3201,
            publishedPackage: publishedPkg,
            rejectionReasons: [],
            updatedAtUnixS: nowUnixS
          }
          const nextJobs = new Map(latest.jobs)
          nextJobs.set(settledJob.jobId, settledJob)
          const nextPkgs = new Map(latest.packagesById)
          nextPkgs.set(adapterId, publishedPkg)
          const nextBySha = new Map(latest.packageIdByAdapterSha)
          nextBySha.set(deliv.locators.adapterSha256, adapterId)
          const nextByVer = new Map(latest.packageByVersionKey)
          nextByVer.set(versionKey, manifestSha256)

          yield* commitMarketplaceState({
            ...latest,
            jobs: nextJobs,
            packagesById: nextPkgs,
            packageIdByAdapterSha: nextBySha,
            packageByVersionKey: nextByVer,
            relayEvents: [
              ...latest.relayEvents,
              pylonReceiptEvent3201,
              releaseEvent3184,
              listingEvent30184
            ]
          })
          return settledJob
        })
      )
    }
  )

  const revokeAdapter = Effect.fn("BehavioralSurgeryMarketplaceService.revokeAdapter")(function* (
    input: RevokeSurgeryAdapterInput
  ) {
    const nowMs = yield* Clock.currentTimeMillis
    const nowUnixS = Math.floor(nowMs / 1_000)
    const key = input.adapterIdOrSha256.trim()
    const curState = yield* Ref.get(stateRef)
    const resolvedId = curState.packagesById.has(key)
      ? key
      : (curState.packageIdByAdapterSha.get(key.toLowerCase()) ?? "")
    const pkg = curState.packagesById.get(resolvedId)
    if (!pkg) {
      return yield* new BehavioralSurgeryMarketplaceError({
        code: "not_found",
        status: 404,
        message: `Published surgical adapter '${key}' was not found.`
      })
    }
    if (
      input.callerAccountId !== undefined &&
      pkg.ownerAccountId !== undefined &&
      pkg.ownerAccountId !== input.callerAccountId
    ) {
      return yield* new BehavioralSurgeryMarketplaceError({
        code: "unauthorized_signer",
        status: 403,
        message: "Access denied: caller does not own this published surgical adapter."
      })
    }

    const publisherPriv = input.publisherPrivateKeyHex ?? defaultPublisherPriv
    const revocationEvent3185 = input.signedRevocationEvent
      ? yield* verifySignedNostrEventFailClosed(
          input.signedRevocationEvent,
          NOSTR_KIND_EXT_REVOCATION,
          ["t", "oa:ext:revocation:v1"]
        )
      : yield* signAndVerifyRoleEvent(
          {
            kind: NOSTR_KIND_EXT_REVOCATION,
            createdAtUnixS: nowUnixS,
            tags: [
              ["t", "oa:ext:revocation:v1"],
              ["e", pkg.releaseEvent3184.id, "", "revokes"],
              ["d", pkg.packageId],
              ["adapter_sha256", pkg.manifest.adapter_sha256]
            ],
            contentObj: {
              v: 1,
              requires: [BEHAVIORAL_SURGERY_CONTRACT],
              type: "revocation",
              package: pkg.packageId,
              version: pkg.version,
              release_event_id: pkg.releaseEvent3184.id,
              reason: input.reason.trim() || "publisher_revoked"
            },
            privateKeyHex: publisherPriv
          },
          ["t", "oa:ext:revocation:v1"]
        )

    if (!sha256HexEqual(revocationEvent3185.pubkey, pkg.publisherPubkey)) {
      return yield* new BehavioralSurgeryMarketplaceError({
        code: "unauthorized_signer",
        status: 403,
        message: `NIP-EXT 3185 revocation signer (${revocationEvent3185.pubkey}) does not match package root (${pkg.publisherPubkey}).`
      })
    }

    return yield* writeLock.withPermits(1)(
      Effect.gen(function* () {
        const latest = yield* Ref.get(stateRef)
        const latestPkg = latest.packagesById.get(pkg.adapterId)
        if (!latestPkg) {
          return yield* new BehavioralSurgeryMarketplaceError({
            code: "not_found",
            status: 404,
            message: `Published surgical adapter '${pkg.adapterId}' was not found.`
          })
        }
        const revokedManifest: SurgeryAdapterManifest = {
          ...latestPkg.manifest,
          revocation_event_id: revocationEvent3185.id
        }
        const updatedPkg: PublishedSurgeryPackageRecord = {
          ...latestPkg,
          manifest: revokedManifest,
          revocationEvent3185
        }
        const nextPkgs = new Map(latest.packagesById)
        nextPkgs.set(updatedPkg.adapterId, updatedPkg)

        const nextJobs = new Map(latest.jobs)
        for (const [jid, jrec] of nextJobs.entries()) {
          if (jrec.publishedPackage?.adapterId === updatedPkg.adapterId) {
            nextJobs.set(jid, {
              ...jrec,
              status: "revoked",
              publishedPackage: updatedPkg,
              updatedAtUnixS: nowUnixS
            })
          }
        }

        yield* commitMarketplaceState({
          ...latest,
          jobs: nextJobs,
          packagesById: nextPkgs,
          relayEvents: [...latest.relayEvents, revocationEvent3185]
        })
        return updatedPkg
      })
    )
  })

  const admitAdapterForLoad = Effect.fn("BehavioralSurgeryMarketplaceService.admitAdapterForLoad")(
    function* (params: {
      readonly adapterIdOrSha256: string
      readonly expectedBaseModelSha256: string
      readonly observedAdapterSha256?: string | null | undefined
    }) {
      const key = params.adapterIdOrSha256.trim()
      const curState = yield* Ref.get(stateRef)
      const resolvedId = curState.packagesById.has(key)
        ? key
        : (curState.packageIdByAdapterSha.get(key.toLowerCase()) ?? "")
      const pkg = curState.packagesById.get(resolvedId)
      if (!pkg) {
        return yield* new BehavioralSurgeryMarketplaceError({
          code: "not_found",
          status: 404,
          message: `Published surgical adapter '${key}' was not found in NIP-EXT catalog.`
        })
      }
      return admitSurgicalAdapter({
        manifest: pkg.manifest,
        expectedBaseModelSha256: params.expectedBaseModelSha256,
        observedAdapterSha256: params.observedAdapterSha256 ?? pkg.manifest.adapter_sha256,
        policy: {
          requireBep52Locators: true
        }
      })
    }
  )

  const executeAutoForge = Effect.fn("BehavioralSurgeryMarketplaceService.executeAutoForge")(
    function* (input: ExecuteAutoForgeInput) {
      const posted = yield* postOrder({
        spec: input.spec,
        ...(input.buyerPrivateKeyHex !== undefined
          ? { buyerPrivateKeyHex: input.buyerPrivateKeyHex }
          : {})
      })
      yield* registerPylonBeacon({
        pylonId: input.delivery.pylonId ?? "pylon_auto_forge_01",
        hardwareClass: "tpu-v6e-8",
        ...(input.providerPrivateKeyHex !== undefined
          ? { providerPrivateKeyHex: input.providerPrivateKeyHex }
          : {})
      })
      yield* deliverAdapter({
        ...input.delivery,
        jobId: posted.jobId,
        ...(input.providerPrivateKeyHex !== undefined
          ? { providerPrivateKeyHex: input.providerPrivateKeyHex }
          : {})
      })
      const checked = yield* verifyDeliveryWithChecker({
        ...input.checker,
        jobId: posted.jobId,
        ...(input.checkerPrivateKeyHex !== undefined
          ? { checkerPrivateKeyHex: input.checkerPrivateKeyHex }
          : {})
      })
      const rsiPassed =
        checked.report.rsiConfirmResult !== null ? checked.report.rsiConfirmResult.passed : true
      const rsiPVal =
        checked.report.rsiConfirmResult !== null
          ? checked.report.rsiConfirmResult.pMcNemarOneSided
          : undefined
      const settled = yield* settleAndPublish({
        jobId: posted.jobId,
        packageSlug: input.packageSlug ?? posted.jobId,
        version: input.version ?? "1.0.0",
        rsiConfirmPassed: rsiPassed,
        ...(rsiPVal !== undefined ? { rsiConfirmPValue: rsiPVal } : {}),
        ...(input.buyerPrivateKeyHex !== undefined
          ? { buyerPrivateKeyHex: input.buyerPrivateKeyHex }
          : {}),
        ...(input.publisherPrivateKeyHex !== undefined
          ? { publisherPrivateKeyHex: input.publisherPrivateKeyHex }
          : {})
      })
      return {
        job: settled,
        forgeReceipt: toSurgeryForgeShiftReceipt(settled)
      }
    }
  )

  const getJob = Effect.fn("BehavioralSurgeryMarketplaceService.getJob")(function* (
    jobId: string,
    callerAccountId?: string | undefined
  ) {
    const curState = yield* Ref.get(stateRef)
    return yield* requireJob(curState, jobId, callerAccountId)
  })

  const listCatalog = Effect.fn("BehavioralSurgeryMarketplaceService.listCatalog")(function* () {
    const curState = yield* Ref.get(stateRef)
    return Array.from(curState.packagesById.values())
  })

  const listRelayEvents = Effect.fn("BehavioralSurgeryMarketplaceService.listRelayEvents")(
    function* (filterKind?: number | undefined) {
      const curState = yield* Ref.get(stateRef)
      if (filterKind === undefined) return curState.relayEvents
      return curState.relayEvents.filter((ev) => ev.kind === filterKind)
    }
  )

  const api: BehavioralSurgeryMarketplaceServiceApi = {
    getDefaultRolePubkeys,
    registerPylonBeacon,
    postOrder,
    deliverAdapter,
    verifyDeliveryWithChecker,
    settleAndPublish,
    revokeAdapter,
    admitAdapterForLoad,
    executeAutoForge,
    getJob,
    listCatalog,
    listRelayEvents
  }

  if (deps.actionInvoke) {
    registerBehavioralSurgeryActions(deps.actionInvoke, api)
  }

  return api
})

export class BehavioralSurgeryMarketplaceService extends Context.Service<
  BehavioralSurgeryMarketplaceService,
  BehavioralSurgeryMarketplaceServiceApi
>()("openagents/server/BehavioralSurgeryMarketplaceService") {
  static readonly makeEffect = makeBehavioralSurgeryMarketplaceEffect

  static readonly makeLayer = (
    options: BehavioralSurgeryMarketplaceServiceOptions = {}
  ): Layer.Layer<
    BehavioralSurgeryMarketplaceService,
    never,
    FileSystem.FileSystem | Path.Path
  > =>
    Layer.effect(
      BehavioralSurgeryMarketplaceService,
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const pathSvc = yield* Path.Path
        const actionInvokeOpt = yield* Effect.serviceOption(ActionInvokeService)
        return yield* makeBehavioralSurgeryMarketplaceEffect({
          fs,
          pathSvc,
          ...options,
          actionInvoke: options.actionInvoke ?? Option.getOrUndefined(actionInvokeOpt)
        })
      })
    )

  static readonly layerFromEnv: Layer.Layer<BehavioralSurgeryMarketplaceService> =
    BehavioralSurgeryMarketplaceService.makeLayer().pipe(Layer.provide(NodePersistenceLayer))
}
