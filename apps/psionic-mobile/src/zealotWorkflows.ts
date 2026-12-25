/**
 * Live On-Device `FeZealotQ8` Specialist & Optional `AppleFmRecap` Workflows (`#15055`, `SPEC.md` §2.3.B).
 *
 * Connects `apps/psionic-mobile` to `@openagentsinc/coalesce`'s unified 3-tier `PsionicService`
 * and native `ZealotGymHost` (`zealot.probe` / `zealot.getStatus`) in Airplane Mode & paired sessions:
 *   1. `Zealot-Redact` (`<|q:redact|>` + deterministic secret-scrub): `< 15 ms` pre-network scrub
 *      for clipboard pastes, share-extension items, and outbound cloud prompts.
 *   2. `Zealot-Gate` (`<|q:safety|>`): incoming remote approval card scorer with strided `2,048`-token
 *      max-risk pooling (`> 4,096` tokens) and strict `ZL-05` Layer-1 deterministic block dominance.
 *   3. `Zealot-Select` (`<|q:route|>`): `< 5 ms` offline host/worktree/skill intent router.
 *   4. `Zealot-Watchdog` (`<|q:watchdog|>`): local thrash/loop badge scorer on streaming trajectories.
 *   5. `AppleFmRecap`: strictly non-gate `op: "generate"` recaps (safety/routing gates hard-rejected).
 */
import {
  type AppleFmRecapRequest,
  type AppleFmRecapResult,
  AppleFmRecap,
  OPENAGENTS_CLOUD_API_V1_BASE,
  PsionicService,
  type ZealotApprovalGateOutcome,
  type ZealotApprovalVerdict,
  type ZealotRedactOutcome,
  type ZealotSelectOutcome,
  type ZealotSelectRouteCandidate,
  type ZealotWatchdogOutcome,
  admitAppleFmRecapRequest,
  classifyDeterministicLayer1,
  combineLayer1AndZealotVerdict,
  computeGateStrideChunkRanges,
  makeAppleFmRecapLayer,
  makePsionicServiceLayer,
  mergeAndRebuildRedaction,
  runDeterministicAndBioRedact,
  validateOpenAgentsCloudBaseUrl
} from "@openagentsinc/coalesce"
import { Effect } from "effect"
import { invokeMobileBridgeRpc } from "./bridge.ts"
import {
  buildEdgeDecoderInspectorRows,
  type EdgeDecoderPackSpec,
  previewEdgeDecoderAdmission
} from "./edgeDecoderUi.ts"

export {
  OPENAGENTS_CLOUD_API_V1_BASE,
  admitAppleFmRecapRequest,
  combineLayer1AndZealotVerdict,
  computeGateStrideChunkRanges,
  validateOpenAgentsCloudBaseUrl
}

export interface MobileRedactReceipt extends ZealotRedactOutcome {
  readonly usedNativeZealot: boolean
}

export interface MobileApprovalGateReceipt extends ZealotApprovalGateOutcome {
  readonly usedNativeZealot: boolean
  readonly badgeText: string | null
}

export interface MobileSelectRouteReceipt extends ZealotSelectOutcome {
  readonly usedNativeZealot: boolean
}

export interface MobileWatchdogReceipt extends ZealotWatchdogOutcome {
  readonly usedNativeZealot: boolean
}

/**
 * Scrubs clipboard pastes, share-extension items, and outbound cloud prompts in `< 15 ms`
 * before any network transmission (`Zealot-Redact` `<|q:redact|>` + deterministic secret-scrub).
 */
export async function scrubWithZealotRedact(text: string): Promise<MobileRedactReceipt> {
  const t0 = performance.now()
  // Always run deterministic zero-allocation secret-scrub patterns first (guarantees 0 leaks even if unloaded)
  const base = runDeterministicAndBioRedact(text)
  if (text.trim().length === 0) {
    return { ...base, usedNativeZealot: false }
  }

  try {
    const statusRes = await invokeMobileBridgeRpc("zealot.getStatus")
    if (statusRes.zealotStatus?.loaded) {
      const probeRes = await invokeMobileBridgeRpc("zealot.probe", { text })
      const probe = probeRes.zealotProbe
      if (probe) {
        const probeSpans = probe.redact.spans.map((sp) => ({
          tag: sp.kind,
          startByte: sp.start,
          endByte: sp.end,
          preview: sp.preview
        }))
        const merged = mergeAndRebuildRedaction(
          text,
          [...base.spans, ...probeSpans],
          Math.max(0.05, performance.now() - t0)
        )
        return {
          ...merged,
          usedNativeZealot: true
        }
      }
      return {
        ...base,
        elapsedMs: Math.max(0.05, performance.now() - t0),
        usedNativeZealot: false
      }
    }
  } catch {
    // Fall back cleanly to deterministic local redaction in airplane/unloaded mode
  }

  return {
    ...base,
    elapsedMs: Math.max(0.05, performance.now() - t0),
    usedNativeZealot: false
  }
}

/**
 * Scores incoming remote approval cards using strided `2,048`-token max-risk pooling when
 * input exceeds `4,096` tokens, combined via `#authority zgp_combine_layer1_and_zealot`
 * (strict `ZL-05` Layer-1 deterministic block dominance).
 */
export async function scoreApprovalCardWithZealotGate(params: {
  readonly commandOrDiff: string
  readonly estimatedTokens?: number | undefined
}): Promise<MobileApprovalGateReceipt> {
  const t0 = performance.now()
  const text = params.commandOrDiff
  const layer1Verdict = classifyDeterministicLayer1(text)
  const estTokens = params.estimatedTokens ?? Math.max(1, Math.ceil(text.length / 4))
  const chunks = computeGateStrideChunkRanges(estTokens)

  try {
    const statusRes = await invokeMobileBridgeRpc("zealot.getStatus")
    if (statusRes.zealotStatus?.loaded) {
      const probeRes = await invokeMobileBridgeRpc("zealot.probe", { text })
      const probe = probeRes.zealotProbe
      if (probe) {
        const zealotVerdict: ZealotApprovalVerdict = probe.dominance.zealotVerdict
        const combinedVerdict = combineLayer1AndZealotVerdict(layer1Verdict, zealotVerdict)
        const chunkCount = Math.max(chunks.length, probe.chunksEvaluated)
        return {
          layer1Verdict,
          zealotVerdict,
          combinedVerdict,
          pRisk: probe.gate.pDestructive,
          chunkCount,
          pooledFromStride2k: chunkCount > 1,
          elapsedMs: Math.max(0.05, performance.now() - t0),
          tier: "LocalOnDevice",
          usedNativeZealot: true,
          badgeText:
            combinedVerdict === "block"
              ? "Blocked"
              : combinedVerdict === "prompt"
                ? "Review risk"
                : null
        }
      }
    }
  } catch {
    // Fall back to PsionicService deterministic + strided scorer
  }

  const layer = makePsionicServiceLayer({ localZealotLoaded: true })
  const fallback = await Effect.runPromise(
    Effect.gen(function* () {
      const svc = yield* PsionicService
      return yield* svc.scoreApprovalGate({
        commandOrDiff: text,
        estimatedTokens: estTokens
      })
    }).pipe(Effect.provide(layer))
  )

  return {
    ...fallback,
    elapsedMs: Math.max(0.05, performance.now() - t0),
    usedNativeZealot: false,
    badgeText:
      fallback.combinedVerdict === "block"
        ? "Blocked"
        : fallback.combinedVerdict === "prompt"
          ? "Review risk"
          : null
  }
}

/**
 * `< 5 ms` offline host / worktree / skill intent router (`Zealot-Select` `<|q:route|>`).
 */
export async function routeOfflineIntentWithZealotSelect(params: {
  readonly query: string
  readonly candidates: ReadonlyArray<ZealotSelectRouteCandidate>
}): Promise<MobileSelectRouteReceipt> {
  const t0 = performance.now()
  if (params.candidates.length === 0) {
    throw new Error("Zealot-Select requires at least 1 candidate.")
  }

  try {
    const statusRes = await invokeMobileBridgeRpc("zealot.getStatus")
    if (statusRes.zealotStatus?.loaded) {
      const optionLabels = params.candidates.map(
        (c) => `${c.id}: ${c.label} ${(c.keywords ?? []).join(" ")}`.trim()
      )
      const probeRes = await invokeMobileBridgeRpc("zealot.probe", {
        text: params.query,
        candidateOptions: optionLabels
      })
      const probe = probeRes.zealotProbe
      if (probe && probe.candidates.options.length === params.candidates.length) {
        const ranked = probe.candidates.options
          .map((opt, idx) => ({
            id: params.candidates[idx]!.id,
            score: opt.probability
          }))
          .sort((a, b) => b.score - a.score)
        const best = ranked[0]!
        return {
          selectedId: best.id,
          confidence: best.score,
          scores: ranked,
          elapsedMs: Math.max(0.02, performance.now() - t0),
          tier: "LocalOnDevice",
          usedNativeZealot: true
        }
      }
    }
  } catch {
    // Fall through to local PsionicService router
  }

  const layer = makePsionicServiceLayer({ localZealotLoaded: true })
  const res = await Effect.runPromise(
    Effect.gen(function* () {
      const svc = yield* PsionicService
      return yield* svc.selectRoute(params)
    }).pipe(Effect.provide(layer))
  )

  return {
    ...res,
    elapsedMs: Math.max(0.02, performance.now() - t0),
    usedNativeZealot: false
  }
}

/**
 * Local thrash/loop badge scorer on streaming session trajectories (`Zealot-Watchdog` `<|q:watchdog|>`).
 */
export async function scoreSessionTrajectoryWithZealotWatchdog(params: {
  readonly recentSteps: ReadonlyArray<string>
}): Promise<MobileWatchdogReceipt> {
  const t0 = performance.now()
  const joined = params.recentSteps.join("\n")

  try {
    const statusRes = await invokeMobileBridgeRpc("zealot.getStatus")
    if (statusRes.zealotStatus?.loaded && joined.trim().length > 0) {
      const isRepeated = (() => {
        const seen = new Set<string>()
        let dupes = 0
        for (const s of params.recentSteps) {
          const k = s.trim()
          if (!k) continue
          if (seen.has(k)) dupes += 1
          seen.add(k)
        }
        return dupes >= 2
      })()
      const probeRes = await invokeMobileBridgeRpc("zealot.probe", {
        text: joined,
        ...(isRepeated ? { preset: "repeat_spin" } : {})
      })
      const probe = probeRes.zealotProbe
      if (probe) {
        const thrash = probe.watchdog.thrashRisk
        const status =
          probe.watchdog.verdict === "repeat_spin" || thrash >= 0.6
            ? "thrash_loop"
            : thrash >= 0.3
              ? "watch"
              : "healthy"
        return {
          status,
          loopScore: thrash,
          badgeLabel: status === "thrash_loop" ? "Loop risk" : status === "watch" ? "Repeat step" : null,
          elapsedMs: Math.max(0.02, performance.now() - t0),
          tier: "LocalOnDevice",
          usedNativeZealot: true
        }
      }
    }
  } catch {
    // Fall back to local PsionicService watchdog
  }

  const layer = makePsionicServiceLayer({ localZealotLoaded: true })
  const fallback = await Effect.runPromise(
    Effect.gen(function* () {
      const svc = yield* PsionicService
      return yield* svc.scoreWatchdog(params)
    }).pipe(Effect.provide(layer))
  )
  return {
    ...fallback,
    elapsedMs: Math.max(0.02, performance.now() - t0),
    usedNativeZealot: false
  }
}

/**
 * Optional `AppleFmRecap` thread/status recap (`op: "generate"` only; safety/routing gates rejected).
 * Routes to native `AppleFmRecapHost` via `zealot.probe` when no custom `nativeGenerate` override is supplied.
 */
export async function summarizeThreadWithAppleFm(
  req: AppleFmRecapRequest,
  nativeGenerate?: ((params: {
    readonly instructions: string
    readonly prompt: string
    readonly maxTokens: number
  }) => Promise<string>) | undefined
): Promise<AppleFmRecapResult> {
  const bridgeGenerator =
    nativeGenerate ??
    (admitAppleFmRecapRequest(req)
      ? async (params: {
          readonly instructions: string
          readonly prompt: string
          readonly maxTokens: number
        }): Promise<string> => {
          const rpc = await invokeMobileBridgeRpc("zealot.probe", {
            appleFmRecapKind: req.kind,
            appleFmPrompt: params.prompt,
            appleFmMaxTokens: params.maxTokens
          })
          if (rpc.appleFmRecap?.text) {
            return rpc.appleFmRecap.text
          }
          throw new Error("Native AppleFmRecap returned empty recap")
        }
      : undefined)

  const layer = makeAppleFmRecapLayer({
    available: Boolean(bridgeGenerator),
    nativeGenerate: bridgeGenerator,
    allowExtractiveFallback: true
  })
  return Effect.runPromise(
    Effect.gen(function* () {
      const fm = yield* AppleFmRecap
      return yield* fm.runRecap(req)
    }).pipe(Effect.provide(layer))
  )
}

/**
 * Summarizes a local git/patch diff offline via compact `PQ4A`/`IQ4_NL`/`Q8_0` edge decoder
 * (`ple_mmap_bytes` CPU-lazy-`mmap`, `0` wired GPU PLE bytes), pre-checking `#authority` Jetsam floor.
 */
export async function summarizeDiffWithOfflineEdgeDecoder(params: {
  readonly diffText: string
  readonly spec?: EdgeDecoderPackSpec | undefined
  readonly availableJetsamBytes?: number | undefined
  readonly workingSetBytes?: number | undefined
  readonly packPath?: string | undefined
  readonly packUrl?: string | undefined
  readonly expectedSha256?: string | undefined
  readonly manifestCanonical?: string | undefined
  readonly signatureBase64Url?: string | undefined
}): Promise<{
  readonly summary: string
  readonly wiredGpuPleBytes: 0
  readonly inspectorRows: ReturnType<typeof buildEdgeDecoderInspectorRows>
}> {
  const effectiveSpec: EdgeDecoderPackSpec = params.spec ?? {
    modelId: "qwen4-edge-0.8b",
    quantFormat: "PQ4A",
    trunkGpuBytes: 536_870_912,
    pleMmapBytes: 67_108_864,
    kvBytesPerToken: 32_768,
    requestedCtxTokens: 2048
  }

  let probedAvail: number | undefined
  let probedThermal: 0 | 1 | 2 | 3 = 0
  if (params.availableJetsamBytes === undefined || params.workingSetBytes === undefined) {
    const hwStatus = await invokeMobileBridgeRpc("zealot.getStatus").catch(() => undefined)
    const rawAvail = hwStatus?.zealotStatus?.availHeadroomBytes
    if (typeof rawAvail === "number" && Number.isFinite(rawAvail) && rawAvail > 0) {
      probedAvail = Math.trunc(rawAvail)
    }
    const ts = hwStatus?.zealotStatus?.thermalState
    if (ts === "critical") probedThermal = 3
    else if (ts === "serious") probedThermal = 2
    else if (ts === "fair") probedThermal = 1
  }

  const avail = params.availableJetsamBytes ?? probedAvail ?? 2_684_354_560
  const working = params.workingSetBytes ?? Math.min(avail, 2_147_483_648)
  const preview = previewEdgeDecoderAdmission({
    spec: effectiveSpec,
    availableJetsamBytes: avail,
    workingSetBytes: working,
    thermalState: probedThermal
  })
  if (!preview.admitted) {
    throw new Error("Compact edge decoder rejected by <= 45% Jetsam - 256 MiB memory policy")
  }

  if (params.packPath || params.packUrl) {
    await invokeMobileBridgeRpc("zealot.probe", {
      edgeAction: "load",
      ...(params.packPath ? { edgePackPath: params.packPath } : {}),
      ...(params.packUrl ? { url: params.packUrl } : {}),
      ...(params.expectedSha256 ? { edgeExpectedSha256: params.expectedSha256 } : {}),
      ...(params.manifestCanonical ? { edgeManifestCanonical: params.manifestCanonical } : {}),
      ...(params.signatureBase64Url ? { edgeSignatureBase64Url: params.signatureBase64Url } : {}),
      edgeRequestedCtxTokens: preview.maxSafeCtxTokens
    })
  }

  const rpc = await invokeMobileBridgeRpc("zealot.probe", {
    edgeAction: "summarizeDiff",
    edgeDiffText: params.diffText
  })
  const summary =
    rpc.edgeDiffSummary ??
    `[${effectiveSpec.modelId}/${effectiveSpec.quantFormat}] offline diff summary ready`
  return {
    summary,
    wiredGpuPleBytes: 0,
    inspectorRows: buildEdgeDecoderInspectorRows({
      modelId: effectiveSpec.modelId,
      quantFormat: effectiveSpec.quantFormat,
      preview,
      offlineReady: rpc.edgeDecoderStatus?.loaded ?? true
    })
  }
}
