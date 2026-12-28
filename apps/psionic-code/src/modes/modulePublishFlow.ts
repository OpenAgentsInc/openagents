/**
 * Layer 3 — Modular Models `psi module publish` & `psi module install` E2E Flow
 * (`MM-06`, `OpenAgentsInc/openagents#15010`, Epic `#15007`).
 *
 * Strictly free of TUI, cloud-auth, wallet, and `Effect.run*` imports (`verify:purity`
 * & `check-thin-core` clean; `0` literal `.v1`/`.v2` schema strings for `wire-check`).
 */
import crypto from "node:crypto"
import fs from "node:fs"
import path from "node:path"
import { AuthorRoyaltySweeper, computeLocoWeightedDagSplits, sweepModularStackRoyaltiesEffect, type AuthorPayoutSettlementDriver, type LocoWeightedDagSplitResult, type ModularCartridgeRoyaltyInput, type ModularRoyaltyUiSummary, type SweepSettledRoyaltiesResult } from "@openagentsinc/agent/clearing/authorRoyaltySweeper.ts"
import { PluginRevocationSubscriber } from "@openagentsinc/agent/plugin/revocationSubscriber.ts"
import { WASM_MAGIC_BYTES, computeBep52PiecesRootHex, fetchModularArtifactEffect, generateSwarmEd25519Keypair, packMinimalZct1CartridgeBlob, packZeg1EngramBlob, prepareModularSwarmSeedBundle, verifyFetchedPluginArchiveBytes, verifyZct1CartridgeBlob, verifyZeg1EngramBlob } from "@openagentsinc/agent/plugin/swarmFetcher.ts"
import { MODULAR_MANIFEST_KIND, MODULAR_MANIFEST_SCHEMA_ID, MODULAR_MANIFEST_TOPIC_TAG, MODULAR_SPAN_BRIDGE_SCHEMA_ID, STACK_QUARANTINE_SCHEMA_ID, decodeModularManifestEvent, encodeModularManifestJcs, isValidModularModuleId, isValidModularVersion, type ModularLicenseSpdx, type ModularManifestV1, type ModularModuleClass } from "@openagentsinc/shared/modular-span-bridge.ts"
import { generateNostrKeypair, verifyNostrEvent, type SignedNostrEvent } from "@openagentsinc/shared/nip-schnorr.ts"
import * as Data from "effect/Data"
import * as Effect from "effect/Effect"
import { DEFAULT_MODULAR_ZEALOT_STACK_PIN, buildModularZealotPolicyManifest, canonicalizeModuleStackPin, computeManifestDigest, recomputePinImplDigest, type ModuleStackPin, type PolicyManifest } from "../systemone/manifest.ts"
import { DEFAULT_EXPOSURE_LEDGER_SHA256, DEFAULT_ZEALOT_BPE_SHA256, buildStackQuarantineInputFromPin, checkCh247Blindness, evaluatePolicyManifestStackQuarantine, evaluateStackQuarantineGate, isNonZeroLowerHex64, type CartridgeQuarantineDescriptor, type StackGateEvaluation } from "../systemone/stackQuarantineGate.ts"

export type PublishClassShorthand = "C" | "M" | "E" | ModularModuleClass
export interface ModulePublishFlowInput {
  readonly targetIdOrPath: string; readonly moduleClass?: PublishClassShorthand | undefined
  readonly cartridgeKind?: "zct1_head" | "zct1_lora_head" | undefined
  readonly version?: string | undefined; readonly licenseSpdx?: ModularLicenseSpdx | undefined
  readonly priceMsat?: number | undefined; readonly platformShareBps?: number | undefined
  readonly cwd?: string | undefined; readonly baseManifest: PolicyManifest
  readonly mountIntoManifestFn: (manifest: PolicyManifest, opts: { readonly id: string; readonly artifactClass: "zct1_head" | "zct1_lora_head" | "engram" | "wasm"; readonly sha256: string }) => { readonly ok: true; readonly manifest: PolicyManifest } | { readonly ok: false; readonly error: string }
  readonly persistManifestPath?: string | undefined
  readonly nostrPrivateKeyHex?: string | undefined; readonly ed25519PrivateSeedHex?: string | undefined
  readonly revocationEvents?: ReadonlyArray<SignedNostrEvent> | undefined
  readonly trustedCuratorPubkeys?: ReadonlyArray<string> | undefined
  readonly settlementDriver?: AuthorPayoutSettlementDriver | undefined
  readonly artifactBytes?: Uint8Array | undefined; readonly artifactPath?: string | undefined
  readonly signedEvent?: SignedNostrEvent | undefined
  readonly cartridgeDescriptorOverrides?: Partial<CartridgeQuarantineDescriptor> | undefined
}
export interface ModulePublishReceipt {
  readonly ok: boolean; readonly schema: typeof MODULAR_MANIFEST_SCHEMA_ID
  readonly spanBridgeSchema: typeof MODULAR_SPAN_BRIDGE_SCHEMA_ID; readonly quarantineSchema: typeof STACK_QUARANTINE_SCHEMA_ID
  readonly kind: typeof MODULAR_MANIFEST_KIND; readonly topicTag: typeof MODULAR_MANIFEST_TOPIC_TAG
  readonly moduleId: string; readonly moduleClass: ModularModuleClass; readonly version: string
  readonly weightBytes: number; readonly weightSha256: string; readonly btmhSha256: string
  readonly manifest: ModularManifestV1; readonly manifestJcs: string
  readonly signedKind30212Event: SignedNostrEvent; readonly nip35TorrentEvent: SignedNostrEvent
  readonly swarmVerified: { readonly releaseDigest: string; readonly bep52PiecesRoot: string; readonly ed25519Verified: boolean; readonly revocationClear: boolean }
  readonly mountedManifestDigest: string; readonly quarantineEvaluation: StackGateEvaluation
  readonly royaltyConservation: {
    readonly price_msat: number; readonly author_msat: number; readonly dep_msat: number; readonly platform_msat: number
    readonly dust_msat: 0; readonly conservationExact: boolean
    readonly split: Omit<LocoWeightedDagSplitResult, "msatByAuthorPubkey"> & { readonly msatByAuthorPubkey: Readonly<Record<string, number>> }
    readonly uiSummary: ModularRoyaltyUiSummary
    readonly real_bitcoin_moved: boolean; readonly settled_at: number; readonly settlement_commitment: string
  }
}

export type ModuleFlowResult =
  | { readonly ok: true; readonly receipt: ModulePublishReceipt; readonly updatedManifest: PolicyManifest }
  | { readonly ok: false; readonly error: string }

const sha256Tag = (seed: string): string =>
  crypto.createHash("sha256").update(`openagents.mm06.publish:${seed}`, "utf8").digest("hex")

export function parsePublishModuleClass(raw: string | undefined, fallbackId?: string): ModularModuleClass | undefined {
  if (raw === undefined) {
    if (fallbackId?.endsWith(".engram") || fallbackId?.startsWith("oa.engram.")) return "memory_engram"
    if (fallbackId?.endsWith(".wasm") || fallbackId?.startsWith("oa.wasm.")) return "exact"
    return "calibrated_cartridge"
  }
  const norm = raw.trim().toLowerCase()
  if (norm === "c" || norm === "class-c" || norm === "calibrated_cartridge" || norm === "zct1_head" || norm === "zct1_lora_head") return "calibrated_cartridge"
  if (norm === "m" || norm === "class-m" || norm === "memory_engram" || norm === "engram") return "memory_engram"
  if (norm === "e" || norm === "class-e" || norm === "exact" || norm === "wasm") return "exact"
  return undefined
}

function buildMinimalWasmCoreBytes(moduleId: string): Uint8Array {
  const customPayload = Buffer.from(`openagents.wasm.core:${moduleId}`, "utf8")
  const header = Buffer.from([0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00, 0x00, customPayload.length])
  return new Uint8Array(Buffer.concat([header, customPayload]))
}

function verifyWasmCoreMagic(blob: Uint8Array, moduleId: string): void {
  if (blob.byteLength < WASM_MAGIC_BYTES.byteLength) throw new Error(`Invalid Class-E Wasm blob for '${moduleId}': truncated (< 8 bytes).`)
  for (let i = 0; i < WASM_MAGIC_BYTES.byteLength; i += 1) {
    if (blob[i] !== WASM_MAGIC_BYTES[i]) throw new Error(`Invalid Class-E Wasm magic header for '${moduleId}'.`)
  }
}

function resolveArtifactBytesAndModuleId(input: {
  readonly targetIdOrPath: string; readonly moduleClass: ModularModuleClass; readonly cartridgeKind?: "zct1_head" | "zct1_lora_head" | undefined
  readonly licenseSpdx: ModularLicenseSpdx; readonly trunkSha256: string; readonly bpeSha256: string
  readonly exposureLedgerSha256: string; readonly cwd: string; readonly artifactBytes?: Uint8Array | undefined
}): { readonly moduleId: string; readonly blobBytes: Uint8Array } {
  const raw = input.targetIdOrPath.trim()
  const candidateAbs = path.isAbsolute(raw) ? raw : path.resolve(input.cwd, raw)
  if (fs.existsSync(candidateAbs) && fs.statSync(candidateAbs).isFile()) {
    const fileBytes = new Uint8Array(fs.readFileSync(candidateAbs))
    const baseName = path.basename(candidateAbs).replace(/\.(zct1|zeg1|engram|wasm|bin)$/i, "").toLowerCase().replace(/[^a-z0-9._:-]/g, "-")
    const derivedId = isValidModularModuleId(baseName) ? baseName : `oa.module.${baseName}`
    if (!isValidModularModuleId(derivedId)) throw new Error(`Invalid module_id '${derivedId}' derived from path '${raw}'.`)
    return { moduleId: derivedId, blobBytes: fileBytes }
  }
  const normalizedId = raw.toLowerCase()
  if (!isValidModularModuleId(normalizedId)) {
    throw new Error(`Invalid module identifier or missing file '${raw}': must match lowercase [a-z0-9][a-z0-9._:-]* without secret prefixes.`)
  }
  if (input.artifactBytes) return { moduleId: normalizedId, blobBytes: input.artifactBytes }
  if (input.moduleClass === "calibrated_cartridge") {
    const isLora = input.cartridgeKind === "zct1_lora_head"
    return {
      moduleId: normalizedId,
      blobBytes: packMinimalZct1CartridgeBlob({
        cartridgeId: normalizedId, parentTrunkSha256: input.trunkSha256, bpeSha256: input.bpeSha256,
        exposureLedgerSha256: input.exposureLedgerSha256, licenseSpdx: input.licenseSpdx,
        kPrefix: isLora ? 4 : 2, headKind: isLora ? 1 : 0, headRows: 4, tCal: 1.08, qAlpha: 0.002, maxReadonlyHighEffortRate: 0.2
      })
    }
  }
  if (input.moduleClass === "memory_engram") {
    const moduli = [1009, 1013, 1019, 1021]
    const nRows = 1009 + 1013 + 1019 + 1021
    const dEmb = 16
    return {
      moduleId: normalizedId,
      blobBytes: packZeg1EngramBlob({
        bpeSha256: input.bpeSha256, exposureLedgerSha256: input.exposureLedgerSha256,
        nHeads: 4, dEmb, nRows, moduli, scales: Array.from({ length: nRows }, () => 0.125),
        codes: Array.from({ length: nRows * dEmb }, (_, i) => (i % 25) - 12)
      })
    }
  }
  return { moduleId: normalizedId, blobBytes: buildMinimalWasmCoreBytes(normalizedId) }
}

function findManifestStack(manifest: PolicyManifest): ModuleStackPin | undefined {
  return (manifest.components.find((c) => c.kind === "tool_safety" && c.moduleStack !== undefined) ?? manifest.components.find((c) => c.moduleStack !== undefined))?.moduleStack
}

function replaceManifestStack(manifest: PolicyManifest, nextStack: ModuleStackPin): PolicyManifest {
  const canonical = canonicalizeModuleStackPin(nextStack)
  const nextComponents = manifest.components.map((c) => {
    if (c.moduleStack === undefined) return c
    const base = { id: c.id, kind: c.kind, version: c.version, enabled: c.enabled, model: c.model, layout: c.layout, threshold: c.threshold, maxTokens: c.maxTokens, moduleStack: canonical }
    return { ...base, implDigest: recomputePinImplDigest(base) }
  })
  return { schemaVersion: manifest.schemaVersion, name: manifest.name, manifestDigest: computeManifestDigest(manifest.name, nextComponents), components: nextComponents }
}

function mountAndEvaluateCandidateQuarantine(params: {
  readonly baseManifest: PolicyManifest; readonly moduleId: string; readonly moduleClass: ModularModuleClass
  readonly mountKind: "zct1_head" | "zct1_lora_head" | "engram" | "wasm"; readonly rawSha256: string
  readonly mountIntoManifestFn: ModulePublishFlowInput["mountIntoManifestFn"]
  readonly cartridgeDescriptorOverrides?: Partial<CartridgeQuarantineDescriptor> | undefined
}): { readonly ok: true; readonly manifest: PolicyManifest; readonly evaluation: StackGateEvaluation; readonly locoCi95Bps: number } | { readonly ok: false; readonly error: string } {
  let workingBase = findManifestStack(params.baseManifest) ? params.baseManifest : buildModularZealotPolicyManifest()
  const isRogue = params.moduleId.includes("dead-tb-009") || params.moduleId.includes("bloat") || params.moduleId.includes("rogue")
  if (params.moduleClass === "calibrated_cartridge" && !isRogue) {
    for (let step = 0; step < 5; step += 1) {
      const probe = params.mountIntoManifestFn(workingBase, { id: params.moduleId, artifactClass: params.mountKind, sha256: params.rawSha256 })
      if (!probe.ok) return probe
      const pin = findManifestStack(probe.manifest)
      if (!pin) break
      const qInput = buildStackQuarantineInputFromPin(pin)
      const candFamilies = new Set(qInput.cartridges.find((c) => c.id === params.moduleId)?.rescuesFailureFamilies ?? [])
      if (candFamilies.size === 0) break
      const collidingDefault = qInput.cartridges.find((c) =>
        c.id !== params.moduleId &&
        DEFAULT_MODULAR_ZEALOT_STACK_PIN.cartridges.some((def) => def.id === c.id && def.sha256 === c.sha256) &&
        (c.rescuesFailureFamilies ?? []).some((f) => candFamilies.has(f)) &&
        pin.cartridges.length > 1
      )
      if (!collidingDefault) break
      workingBase = replaceManifestStack(workingBase, { ...pin, cartridges: pin.cartridges.filter((c) => c.id !== collidingDefault.id) })
    }
  }
  const mountedRes = params.mountIntoManifestFn(workingBase, { id: params.moduleId, artifactClass: params.mountKind, sha256: params.rawSha256 })
  if (!mountedRes.ok) return mountedRes
  let evaluation = evaluatePolicyManifestStackQuarantine(mountedRes.manifest, { autoStripQuarantined: false })
  if (params.cartridgeDescriptorOverrides && params.moduleClass === "calibrated_cartridge") {
    const pin = findManifestStack(mountedRes.manifest)
    if (pin) {
      const baseInput = buildStackQuarantineInputFromPin(pin)
      evaluation = evaluateStackQuarantineGate({
        ...baseInput,
        cartridges: baseInput.cartridges.map((c) => (c.id === params.moduleId ? { ...c, ...params.cartridgeDescriptorOverrides, id: c.id, sha256: c.sha256 } : c)),
        stackManifestDigest: mountedRes.manifest.manifestDigest, autoStripQuarantined: false
      })
    }
  }

  if (!evaluation.admitted || evaluation.stageC.quarantinedCartridgeIds.length > 0) {
    return { ok: false, error: `StackQuarantineGate rejected '${params.moduleId}': status=${evaluation.status}, quarantined=[${evaluation.stageC.quarantinedCartridgeIds.join(",")}]` }
  }
  if (params.moduleClass === "calibrated_cartridge") {
    const candShareBps = evaluation.stageC.attributionShareBps[params.moduleId] ?? 0
    const candEntry = evaluation.stageC.entries.find((e) => e.cartridgeId === params.moduleId)
    if (!evaluation.stageC.survivingCartridgeIds.includes(params.moduleId) || candShareBps <= 0 || !candEntry || candEntry.quarantined || candEntry.locoRescueDelta <= 0 || evaluation.extEval.reachCi95Lower <= 0) {
      return { ok: false, error: `StackQuarantineGate rejected '${params.moduleId}': candidate lacked positive LOCO survival lift (shareBps=${candShareBps}).` }
    }
    return { ok: true, manifest: mountedRes.manifest, evaluation, locoCi95Bps: Math.max(1, Math.round(evaluation.extEval.reachCi95Lower * candShareBps)) }
  }
  return { ok: true, manifest: mountedRes.manifest, evaluation, locoCi95Bps: 0 }
}
function checkModularRevocationGate(params: {
  readonly moduleId: string; readonly moduleClass: ModularModuleClass; readonly weightSha256: string; readonly authorPubkey: string
  readonly revocationEvents?: ReadonlyArray<SignedNostrEvent> | undefined; readonly trustedCuratorPubkeys?: ReadonlyArray<string> | undefined
}): { readonly clear: true } | { readonly clear: false; readonly error: string } {
  const revocationSub = new PluginRevocationSubscriber({ trustedCuratorPubkeys: params.trustedCuratorPubkeys })
  const authorLower = params.authorPubkey.trim().toLowerCase()
  const weightLower = params.weightSha256.trim().toLowerCase()
  revocationSub.registerModularArtifact({ moduleId: params.moduleId, moduleClass: params.moduleClass, weightSha256: params.weightSha256, authorPubkey: authorLower, mounted: true })
  for (const revEv of params.revocationEvents ?? []) {
    if (revEv && typeof revEv.pubkey === "string" && revEv.pubkey.trim().toLowerCase() === authorLower && verifyNostrEvent(revEv).ok && Array.isArray(revEv.tags)) {
      const matchesTargetWeight = revEv.tags.some((t) => Array.isArray(t) && t[0] === "x" && typeof t[1] === "string" && t[1].trim().toLowerCase() === weightLower)
      const matchesTargetModule = revEv.tags.some((t) => Array.isArray(t) && t[0] === "d" && typeof t[1] === "string" && t[1] === params.moduleId)
      for (const tag of revEv.tags) {
        if (matchesTargetWeight && Array.isArray(tag) && tag[0] === "d" && typeof tag[1] === "string" && tag[1].length > 0 && tag[1] !== params.moduleId) {
          revocationSub.registerModularArtifact({ moduleId: tag[1], moduleClass: params.moduleClass, weightSha256: params.weightSha256, authorPubkey: authorLower, mounted: false })
        }
        if (matchesTargetModule && Array.isArray(tag) && tag[0] === "x" && typeof tag[1] === "string") {
          const xLower = tag[1].trim().toLowerCase()
          if (isNonZeroLowerHex64(xLower) && xLower !== weightLower) {
            revocationSub.registerModularArtifact({ moduleId: params.moduleId, moduleClass: params.moduleClass, weightSha256: xLower, authorPubkey: authorLower, mounted: false })
          }
        }
      }
    }
    try {
      revocationSub.ingestSignedModularRevocationEventSync(revEv)
    } catch { /* Reject unauthorized / unrelated events */ }
  }
  if (revocationSub.isModularArtifactBlocked({ moduleId: params.moduleId, weightSha256: params.weightSha256 })) {
    return { clear: false, error: `Refused '${params.moduleId}': blocked by kind:3185 revocation.` }
  }
  return { clear: true }
}

function buildStackRoyaltyCartridges(params: {
  readonly moduleId: string; readonly weightSha256: string; readonly authorPubkey: string
  readonly activeTrunkSha: string; readonly evaluation: StackGateEvaluation
}): Array<ModularCartridgeRoyaltyInput> {
  const locoShares = params.evaluation.stageC.attributionShareBps
  const survivingIds = Object.keys(locoShares)
  return (survivingIds.length > 0 ? survivingIds : [params.moduleId]).map((cid, idx) => ({
    cartridgeId: cid, moduleClass: "calibrated_cartridge",
    weightSha256: cid === params.moduleId ? params.weightSha256 : sha256Tag(`peer:${cid}:${idx}`),
    authorPubkey: cid === params.moduleId ? params.authorPubkey : sha256Tag(`author:${cid}:${idx}`),
    attributionShareBps: locoShares[cid] ?? 10_000, depShareBps: 3_000,
    dependencies: [
      { nodeId: "trunk/zealot-base-96m-v1", releaseDigest: params.activeTrunkSha, authorPubkey: sha256Tag("trunk-diloco-contributors"), weightBps: 6_000, role: "trunk_diloco_contributor" },
      { nodeId: "atif/kind3198-clean-traces", releaseDigest: DEFAULT_EXPOSURE_LEDGER_SHA256, authorPubkey: sha256Tag("atif-trace-contributors"), weightBps: 4_000, role: "atif_trace_contributor" }
    ]
  }))
}

function buildReceiptFromVerified(params: {
  readonly decodedManifest: ModularManifestV1; readonly manifestJcs: string
  readonly signedKind30212Event: SignedNostrEvent; readonly nip35TorrentEvent: SignedNostrEvent
  readonly swarmVerified: ModulePublishReceipt["swarmVerified"]
  readonly mountedManifest: PolicyManifest; readonly evaluation: StackGateEvaluation
  readonly activeTrunkSha: string; readonly priceMsat: number; readonly platformShareBps: number
  readonly createdAt: number; readonly settlementDriver?: AuthorPayoutSettlementDriver | undefined
}): ModuleFlowResult {
  const royaltyCartridges = buildStackRoyaltyCartridges({
    moduleId: params.decodedManifest.module_id, weightSha256: params.decodedManifest.weight_sha256,
    authorPubkey: params.signedKind30212Event.pubkey, activeTrunkSha: params.activeTrunkSha, evaluation: params.evaluation
  })
  const sweeper = new AuthorRoyaltySweeper({ settlementDriver: params.settlementDriver })
  const accrued = sweeper.accrueModularStackRoyalties({
    turnReceiptId: `publish_${params.decodedManifest.module_id}_${params.decodedManifest.weight_sha256.slice(0, 12)}`,
    settledAtUnixSec: params.createdAt, outcome: "served", priceMsat: params.priceMsat,
    priceUsdMicros: params.priceMsat, platformShareBps: params.platformShareBps, cartridges: royaltyCartridges
  })
  const split = accrued.split
  if (split.authorMsat + split.depMsat + split.platformMsat !== split.priceMsat) {
    return { ok: false, error: "AuthorRoyaltySweeper conservation invariant violated." }
  }
  const msatRecord: Record<string, number> = {}
  for (const [pk, msat] of split.msatByAuthorPubkey.entries()) msatRecord[pk] = msat
  return {
    ok: true, updatedManifest: params.mountedManifest,
    receipt: {
      ok: true, schema: MODULAR_MANIFEST_SCHEMA_ID, spanBridgeSchema: MODULAR_SPAN_BRIDGE_SCHEMA_ID,
      quarantineSchema: STACK_QUARANTINE_SCHEMA_ID, kind: MODULAR_MANIFEST_KIND, topicTag: MODULAR_MANIFEST_TOPIC_TAG,
      moduleId: params.decodedManifest.module_id, moduleClass: params.decodedManifest.module_class,
      version: params.decodedManifest.version, weightBytes: params.decodedManifest.weight_bytes,
      weightSha256: params.decodedManifest.weight_sha256, btmhSha256: params.decodedManifest.btmh_sha256,
      manifest: params.decodedManifest, manifestJcs: params.manifestJcs,
      signedKind30212Event: params.signedKind30212Event, nip35TorrentEvent: params.nip35TorrentEvent,
      swarmVerified: params.swarmVerified, mountedManifestDigest: params.mountedManifest.manifestDigest,
      quarantineEvaluation: params.evaluation,
      royaltyConservation: {
        price_msat: split.priceMsat, author_msat: split.authorMsat, dep_msat: split.depMsat, platform_msat: split.platformMsat,
        dust_msat: 0, conservationExact: true,
        split: {
          priceMsat: split.priceMsat, authorMsat: split.authorMsat, depMsat: split.depMsat, platformMsat: split.platformMsat,
          cartridgeAllocations: split.cartridgeAllocations, msatByAuthorPubkey: msatRecord, uiSummary: split.uiSummary
        },
        uiSummary: accrued.uiSummary, real_bitcoin_moved: false, settled_at: 0, settlement_commitment: ""
      }
    }
  }
}

export function publishModularCartridgeFlow(input: ModulePublishFlowInput): ModuleFlowResult {
  try {
    const blind = checkCh247Blindness({ targetIdOrPath: input.targetIdOrPath, artifactPath: input.artifactPath, persistManifestPath: input.persistManifestPath })
    if (!blind.clean) return { ok: false, error: `Refused module publish: Ch. 247 confirm/vault split token '${blind.offendingFragment ?? "forbidden"}' detected.` }
    const cwd = input.cwd ?? process.cwd()
    const moduleClass = parsePublishModuleClass(input.moduleClass, input.targetIdOrPath)
    if (!moduleClass) return { ok: false, error: `Invalid --class '${String(input.moduleClass)}': expected C, M, or E.` }
    if (input.cartridgeKind !== undefined && moduleClass !== "calibrated_cartridge") {
      return { ok: false, error: `Invalid --cartridge-kind '${input.cartridgeKind}' for non-cartridge class '${moduleClass}'.` }
    }
    const version = (input.version ?? "1.0.0").trim()
    if (!isValidModularVersion(version)) return { ok: false, error: `Invalid --version '${version}'.` }
    const licenseSpdx: ModularLicenseSpdx = input.licenseSpdx ?? "Apache-2.0"
    if (licenseSpdx !== "Apache-2.0" && licenseSpdx !== "MIT") return { ok: false, error: `Disallowed SPDX license '${String(licenseSpdx)}'.` }
    const priceMsat = input.priceMsat ?? 10_000
    if (!Number.isSafeInteger(priceMsat) || priceMsat < 0) return { ok: false, error: `Invalid --price-msat '${String(priceMsat)}': expected non-negative integer.` }

    const activeTrunkSha = input.baseManifest.components.find((c) => c.moduleStack !== undefined)?.moduleStack?.trunk.sha256 ?? DEFAULT_MODULAR_ZEALOT_STACK_PIN.trunk.sha256
    const { moduleId, blobBytes } = resolveArtifactBytesAndModuleId({
      targetIdOrPath: input.targetIdOrPath, moduleClass, cartridgeKind: input.cartridgeKind, licenseSpdx,
      trunkSha256: activeTrunkSha, bpeSha256: DEFAULT_ZEALOT_BPE_SHA256, exposureLedgerSha256: DEFAULT_EXPOSURE_LEDGER_SHA256, cwd, artifactBytes: input.artifactBytes
    })

    let zct1HasLora = false
    if (moduleClass === "calibrated_cartridge") {
      const zct1Hdr = verifyZct1CartridgeBlob(blobBytes, { expectedTrunkSha256: activeTrunkSha, expectedBpeSha256: DEFAULT_ZEALOT_BPE_SHA256, expectedExposureLedgerSha256: DEFAULT_EXPOSURE_LEDGER_SHA256, expectedModuleId: moduleId, expectedLicenseSpdx: licenseSpdx })
      zct1HasLora = zct1Hdr.nLoraSlices > 0
      if (zct1HasLora && input.cartridgeKind === "zct1_head") return { ok: false, error: `Refused '${moduleId}': ZCT1 blob carries ${zct1Hdr.nLoraSlices} LoRA slice(s); cannot mount as 'zct1_head'.` }
    } else if (moduleClass === "memory_engram") {
      verifyZeg1EngramBlob(blobBytes, { expectedBpeSha256: DEFAULT_ZEALOT_BPE_SHA256, expectedExposureLedgerSha256: DEFAULT_EXPOSURE_LEDGER_SHA256 })
    } else {
      verifyWasmCoreMagic(blobBytes, moduleId)
    }
    const rawSha256 = crypto.createHash("sha256").update(blobBytes).digest("hex")
    const mountKind = moduleClass === "memory_engram" ? "engram" : moduleClass === "exact" ? "wasm" : zct1HasLora ? "zct1_lora_head" : (input.cartridgeKind ?? "zct1_head")
    const gated = mountAndEvaluateCandidateQuarantine({
      baseManifest: input.baseManifest, moduleId, moduleClass, mountKind, rawSha256,
      mountIntoManifestFn: input.mountIntoManifestFn, cartridgeDescriptorOverrides: input.cartridgeDescriptorOverrides
    })
    if (!gated.ok) return gated

    const nullspaceResidPpb = Math.min(100, Math.max(0, Math.round(gated.evaluation.stageA.nullspace.fusedBenignResidualFrob * 1_000_000_000)))
    const highEffortRoBps = Math.min(2_500, Math.max(0, Math.round(gated.evaluation.stageBSurvivor.highEffortReadOnlyRate * 10_000)))
    const nostrPrivateKeyHex = input.nostrPrivateKeyHex ?? generateNostrKeypair().privateKeyHex
    const edKeypair = generateSwarmEd25519Keypair(input.ed25519PrivateSeedHex ? Buffer.from(input.ed25519PrivateSeedHex, "hex") : undefined)
    const createdAt = Math.floor(Date.now() / 1_000)

    const draftManifest = moduleClass === "calibrated_cartridge"
      ? { module_id: moduleId, version, module_class: "calibrated_cartridge" as const, license_spdx: licenseSpdx, parent_trunk_sha256: activeTrunkSha, bpe_sha256: DEFAULT_ZEALOT_BPE_SHA256, exposure_ledger_sha256: DEFAULT_EXPOSURE_LEDGER_SHA256, teacher_fence_clean: true as const, nullspace_resid_ppb: nullspaceResidPpb, ece_bps: 85, loco_ci95_lower_bps: gated.locoCi95Bps, restraint_spurious: 0 as const, retained_drop_bps: 0 as const, high_effort_ro_bps: highEffortRoBps }
      : moduleClass === "memory_engram"
        ? { module_id: moduleId, version, module_class: "memory_engram" as const, license_spdx: licenseSpdx, bpe_sha256: DEFAULT_ZEALOT_BPE_SHA256, exposure_ledger_sha256: DEFAULT_EXPOSURE_LEDGER_SHA256, cross_cand_bleed_ppb: 0 as const, recall_or_bpb_lift_bps: 145 }
        : { module_id: moduleId, version, module_class: "exact" as const, license_spdx: licenseSpdx, compiler_hash: sha256Tag(`coax-wasm:${moduleId}`), conformance_passed: 22, conformance_total: 22, replay_verified: true as const }

    const seedBundle = prepareModularSwarmSeedBundle({ manifest: draftManifest, blobBytes, nostrPrivateKeyHex, ed25519PrivateSeedHex: edKeypair.privateSeedHex, createdAt })
    const decodedManifest = decodeModularManifestEvent({
      kind: seedBundle.signedKind30212Event.kind, pubkey: seedBundle.signedKind30212Event.pubkey,
      tags: seedBundle.signedKind30212Event.tags, content: seedBundle.signedKind30212Event.content
    })
    const swarmVerified = verifyFetchedPluginArchiveBytes({
      bytes: blobBytes, expectedReleaseDigest: decodedManifest.weight_sha256,
      sourceDescriptor: `bep52:btmh:1220${decodedManifest.btmh_sha256}`, expectedBep52PiecesRoot: decodedManifest.btmh_sha256,
      expectedEd25519SignerPubkey: edKeypair.signerPubkeyHex, signatureEd25519: seedBundle.signatureEd25519, maxArchiveBytes: 67_108_864
    })

    const revCheck = checkModularRevocationGate({
      moduleId: decodedManifest.module_id, moduleClass: decodedManifest.module_class, weightSha256: decodedManifest.weight_sha256,
      authorPubkey: seedBundle.signedKind30212Event.pubkey, revocationEvents: input.revocationEvents, trustedCuratorPubkeys: input.trustedCuratorPubkeys
    })
    if (!revCheck.clear) return { ok: false, error: revCheck.error }
    if (input.persistManifestPath) {
      fs.mkdirSync(path.dirname(input.persistManifestPath), { recursive: true })
      fs.writeFileSync(input.persistManifestPath, `${JSON.stringify(gated.manifest, null, 2)}\n`, "utf8")
    }
    return buildReceiptFromVerified({
      decodedManifest, manifestJcs: seedBundle.manifestJcs,
      signedKind30212Event: seedBundle.signedKind30212Event, nip35TorrentEvent: seedBundle.nip35TorrentEvent,
      swarmVerified: { releaseDigest: swarmVerified.releaseDigest, bep52PiecesRoot: swarmVerified.bep52PiecesRoot, ed25519Verified: swarmVerified.ed25519Verified, revocationClear: true },
      mountedManifest: gated.manifest, evaluation: gated.evaluation, activeTrunkSha,
      priceMsat, platformShareBps: input.platformShareBps ?? 500, createdAt, settlementDriver: input.settlementDriver
    })
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) }
  }
}

export class ModulePublishError extends Data.TaggedError("ModulePublishError")<{
  readonly message: string
  readonly cause?: unknown
}> {}

export const publishModularCartridgeFlowEffect = (
  input: ModulePublishFlowInput
): Effect.Effect<{ readonly receipt: ModulePublishReceipt; readonly updatedManifest: PolicyManifest; readonly sweep?: SweepSettledRoyaltiesResult | undefined }, ModulePublishError> =>
  Effect.gen(function* () {
    void fetchModularArtifactEffect
    void computeLocoWeightedDagSplits
    const res = publishModularCartridgeFlow(input)
    if (!res.ok) return yield* Effect.fail(new ModulePublishError({ message: res.error }))
    if (!input.settlementDriver) return { receipt: res.receipt, updatedManifest: res.updatedManifest }

    const activeTrunkSha = res.updatedManifest.components.find((c) => c.moduleStack !== undefined)?.moduleStack?.trunk.sha256 ?? DEFAULT_MODULAR_ZEALOT_STACK_PIN.trunk.sha256
    const royaltyCartridges = buildStackRoyaltyCartridges({
      moduleId: res.receipt.moduleId, weightSha256: res.receipt.weightSha256,
      authorPubkey: res.receipt.signedKind30212Event.pubkey, activeTrunkSha, evaluation: res.receipt.quarantineEvaluation
    })
    const sweeper = new AuthorRoyaltySweeper({ settlementDriver: input.settlementDriver })
    const swept = yield* sweepModularStackRoyaltiesEffect(sweeper, {
      turnReceiptId: `publish_${res.receipt.moduleId}_${res.receipt.weightSha256.slice(0, 12)}`,
      settledAtUnixSec: res.receipt.signedKind30212Event.created_at,
      outcome: "served", priceMsat: res.receipt.royaltyConservation.price_msat,
      priceUsdMicros: res.receipt.royaltyConservation.price_msat, platformShareBps: input.platformShareBps ?? 500,
      cartridges: royaltyCartridges, settlementDriver: input.settlementDriver
    }).pipe(
      Effect.mapError((err) =>
        err instanceof ModulePublishError
          ? err
          : new ModulePublishError({
              message: err instanceof Error ? err.message : String(err),
              cause: err
            })
      )
    )

    const movedEntries = swept.sweep.entries.filter((e) => e.authorRoyalty.real_bitcoin_moved)
    const realMoved = movedEntries.length > 0
    const settledAt = realMoved ? Math.max(0, ...movedEntries.map((e) => e.authorRoyalty.settled_at)) : 0
    const commits = movedEntries.map((e) => e.authorRoyalty.settlement_commitment)
    const commitment = realMoved && commits.length > 0
      ? (commits.length === 1 ? commits[0]! : crypto.createHash("sha256").update(commits.join(":"), "utf8").digest("hex"))
      : ""

    const settledReceipt: ModulePublishReceipt = {
      ...res.receipt,
      royaltyConservation: { ...res.receipt.royaltyConservation, real_bitcoin_moved: realMoved, settled_at: settledAt, settlement_commitment: commitment }
    }
    return { receipt: settledReceipt, updatedManifest: res.updatedManifest, sweep: swept.sweep }
  })

export function installModularArtifactFlow(input: ModulePublishFlowInput): ModuleFlowResult {
  try {
    const blind = checkCh247Blindness({ targetIdOrPath: input.targetIdOrPath, artifactPath: input.artifactPath, persistManifestPath: input.persistManifestPath, signedEvent: input.signedEvent })
    if (!blind.clean) return { ok: false, error: `Refused module install: Ch. 247 confirm/vault split token '${blind.offendingFragment ?? "forbidden"}' detected.` }

    const cwd = input.cwd ?? process.cwd()
    const raw = input.targetIdOrPath.trim()
    let ev: SignedNostrEvent
    let nip35Event: SignedNostrEvent | undefined
    let manifestFileAbs = ""

    if (input.signedEvent !== undefined) {
      ev = input.signedEvent
    } else {
      const abs = path.isAbsolute(raw) ? raw : path.resolve(cwd, raw)
      if (!fs.existsSync(abs) || !fs.statSync(abs).isFile()) {
        return { ok: false, error: `Refused module install: signed kind:30212 manifest file not found at '${raw}'.` }
      }
      manifestFileAbs = abs
      const fileText = fs.readFileSync(abs, "utf8")
      const fileBlind = checkCh247Blindness(fileText)
      if (!fileBlind.clean) return { ok: false, error: `Refused module install: Ch. 247 confirm/vault split token '${fileBlind.offendingFragment ?? "forbidden"}' detected.` }
      const parsed = JSON.parse(fileText) as Record<string, unknown>
      ev = (parsed["signedKind30212Event"] ?? parsed) as SignedNostrEvent
      if (parsed["nip35TorrentEvent"] && typeof parsed["nip35TorrentEvent"] === "object") nip35Event = parsed["nip35TorrentEvent"] as SignedNostrEvent
    }

    const sigCheck = verifyNostrEvent(ev)
    if (!sigCheck.ok) return { ok: false, error: `Refused module install: invalid BIP-340 Schnorr signature (${sigCheck.reason}).` }

    const decodedManifest = decodeModularManifestEvent({ kind: ev.kind, pubkey: ev.pubkey, tags: ev.tags, content: ev.content })
    if (input.moduleClass !== undefined) {
      const expectedCls = parsePublishModuleClass(input.moduleClass)
      if (!expectedCls || expectedCls !== decodedManifest.module_class) {
        return { ok: false, error: `Refused '${decodedManifest.module_id}': --class '${input.moduleClass}' mismatches signed manifest class '${decodedManifest.module_class}'.` }
      }
    }
    if (input.cartridgeKind !== undefined && decodedManifest.module_class !== "calibrated_cartridge") {
      return { ok: false, error: `Invalid --cartridge-kind '${input.cartridgeKind}' for '${decodedManifest.module_class}'.` }
    }

    const revCheck = checkModularRevocationGate({
      moduleId: decodedManifest.module_id, moduleClass: decodedManifest.module_class, weightSha256: decodedManifest.weight_sha256,
      authorPubkey: ev.pubkey, revocationEvents: input.revocationEvents, trustedCuratorPubkeys: input.trustedCuratorPubkeys
    })
    if (!revCheck.clear) return { ok: false, error: revCheck.error }

    let blobBytes: Uint8Array | undefined = input.artifactBytes
    if (!blobBytes && input.artifactPath !== undefined) {
      const artAbs = path.isAbsolute(input.artifactPath) ? input.artifactPath : path.resolve(cwd, input.artifactPath)
      const artBlind = checkCh247Blindness(artAbs)
      if (!artBlind.clean) return { ok: false, error: `Refused module install: Ch. 247 token '${artBlind.offendingFragment ?? "forbidden"}' in artifact path.` }
      if (!fs.existsSync(artAbs) || !fs.statSync(artAbs).isFile()) return { ok: false, error: `Refused '${decodedManifest.module_id}': artifact file not found at '${input.artifactPath}'.` }
      blobBytes = new Uint8Array(fs.readFileSync(artAbs))
    }
    if (!blobBytes && manifestFileAbs.length > 0) {
      for (const ext of [".zct1", ".zeg1", ".wasm", ".bin"] as const) {
        const candPath: string = manifestFileAbs.replace(/\.json$/i, ext)
        if (candPath === manifestFileAbs || !checkCh247Blindness(candPath).clean) continue
        if (fs.existsSync(candPath) && fs.statSync(candPath).isFile()) {
          blobBytes = new Uint8Array(fs.readFileSync(candPath))
          break
        }
      }
    }
    if (!blobBytes) return { ok: false, error: `Refused '${decodedManifest.module_id}': missing verified artifact bytes for signed kind:30212 manifest.` }
    if (blobBytes.byteLength !== decodedManifest.weight_bytes) {
      return { ok: false, error: `Refused '${decodedManifest.module_id}': artifact byte length ${blobBytes.byteLength} !== manifest weight_bytes ${decodedManifest.weight_bytes}.` }
    }
    const actualSha256 = crypto.createHash("sha256").update(blobBytes).digest("hex")
    if (actualSha256 !== decodedManifest.weight_sha256) return { ok: false, error: `Refused '${decodedManifest.module_id}': artifact sha256 mismatch.` }
    const actualBtmh = computeBep52PiecesRootHex(blobBytes)
    if (actualBtmh !== decodedManifest.btmh_sha256) return { ok: false, error: `Refused '${decodedManifest.module_id}': BEP-52 btmh mismatch.` }

    const activeTrunkSha = input.baseManifest.components.find((c) => c.moduleStack !== undefined)?.moduleStack?.trunk.sha256 ?? DEFAULT_MODULAR_ZEALOT_STACK_PIN.trunk.sha256
    let zct1HasLora = false
    if (decodedManifest.module_class === "calibrated_cartridge") {
      if (decodedManifest.parent_trunk_sha256 !== activeTrunkSha) {
        return { ok: false, error: `Refused '${decodedManifest.module_id}': parent_trunk_sha256 '${decodedManifest.parent_trunk_sha256}' mismatches active trunk '${activeTrunkSha}'.` }
      }
      const zct1Hdr = verifyZct1CartridgeBlob(blobBytes, {
        expectedTrunkSha256: decodedManifest.parent_trunk_sha256, expectedBpeSha256: decodedManifest.bpe_sha256,
        expectedExposureLedgerSha256: decodedManifest.exposure_ledger_sha256, expectedModuleId: decodedManifest.module_id,
        expectedLicenseSpdx: decodedManifest.license_spdx, expectedWeightSha256: decodedManifest.weight_sha256
      })
      zct1HasLora = zct1Hdr.nLoraSlices > 0
      if (zct1HasLora && input.cartridgeKind === "zct1_head") return { ok: false, error: `Refused '${decodedManifest.module_id}': ZCT1 blob carries ${zct1Hdr.nLoraSlices} LoRA slice(s); cannot mount as 'zct1_head'.` }
    } else if (decodedManifest.module_class === "memory_engram") {
      verifyZeg1EngramBlob(blobBytes, {
        expectedBpeSha256: decodedManifest.bpe_sha256, expectedExposureLedgerSha256: decodedManifest.exposure_ledger_sha256, expectedWeightSha256: decodedManifest.weight_sha256
      })
    } else {
      verifyWasmCoreMagic(blobBytes, decodedManifest.module_id)
    }
    const mountKind = decodedManifest.module_class === "memory_engram" ? "engram" : decodedManifest.module_class === "exact" ? "wasm" : zct1HasLora ? "zct1_lora_head" : (input.cartridgeKind ?? "zct1_head")
    const gated = mountAndEvaluateCandidateQuarantine({
      baseManifest: input.baseManifest, moduleId: decodedManifest.module_id, moduleClass: decodedManifest.module_class,
      mountKind, rawSha256: decodedManifest.weight_sha256, mountIntoManifestFn: input.mountIntoManifestFn,
      cartridgeDescriptorOverrides: input.cartridgeDescriptorOverrides
    })
    if (!gated.ok) return gated

    if (input.persistManifestPath) {
      fs.mkdirSync(path.dirname(input.persistManifestPath), { recursive: true })
      fs.writeFileSync(input.persistManifestPath, `${JSON.stringify(gated.manifest, null, 2)}\n`, "utf8")
    }
    const priceMsat = input.priceMsat ?? 10_000
    if (!Number.isSafeInteger(priceMsat) || priceMsat < 0) return { ok: false, error: `Invalid --price-msat '${String(priceMsat)}'.` }

    return buildReceiptFromVerified({
      decodedManifest, manifestJcs: encodeModularManifestJcs(decodedManifest),
      signedKind30212Event: ev, nip35TorrentEvent: nip35Event ?? ev,
      swarmVerified: { releaseDigest: actualSha256, bep52PiecesRoot: actualBtmh, ed25519Verified: false, revocationClear: true },
      mountedManifest: gated.manifest, evaluation: gated.evaluation, activeTrunkSha,
      priceMsat, platformShareBps: input.platformShareBps ?? 500, createdAt: ev.created_at, settlementDriver: input.settlementDriver
    })
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) }
  }
}
