/**
 * Wave M3 Step M3b (`MM-06`, `OpenAgentsInc/openagents#15010`) — Black-Box & `@anomaly/tear/pbt`
 * Suite for `openagents.executor.modular-manifest.v1` JCS Parity (`Class-E` 12 keys, `Class-C`
 * 18 keys, `Class-M` 12 keys, `kind:30212` `t = "oa:module-manifest:v1"` + `btmh` tags),
 * `SwarmFetcher` `Class-C` (`ZCT1` `<= 16 MiB`) & `Class-M` (`ZEG1` `<= 64 MiB`) Cryptographic
 * Verification + 1-Byte Tamper Refusal, and `PluginRevocationSubscriber` `kind:3185` Live
 * Unmount/Quarantine (by `module_id` `"d"` AND by `weight_sha256` `"x"` across re-slugs).
 */
import fsp from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { gen, property } from "@anomaly/tear/pbt"
import { propTest } from "@anomaly/tear/pbt/vitest"
import {
  MODULAR_MANIFEST_KIND,
  MODULAR_MANIFEST_SCHEMA_ID,
  MODULAR_MANIFEST_TOPIC_TAG,
  MODULAR_MAX_CARTRIDGE_BYTES,
  MODULAR_MAX_ECE_BPS,
  MODULAR_MAX_ENGRAM_BYTES,
  MODULAR_MAX_EXACT_BYTES,
  MODULAR_MAX_HIGH_EFFORT_RO_BPS,
  MODULAR_MAX_NULLSPACE_RESID_PPB,
  MODULAR_REVOCATION_KIND,
  ModularManifestV1,
  ModularManifestWireError,
  buildModularKind30212Tags,
  decodeModularManifestEvent,
  decodeModularManifestJcs,
  encodeModularKind30212TagsJson,
  encodeModularManifestJcs,
  validateModularManifest,
  verifyZct1BinaryCore,
  type CalibratedCartridgeManifestV1,
  type ExactModularManifestV1,
  type MemoryEngramManifestV1
} from "@openagentsinc/shared/modular-span-bridge.ts"
import { generateNostrKeypair, getPublicKeyHex, signNostrEvent } from "@openagentsinc/shared/nip-schnorr.ts"
import { PSIONIC_DEFAULTS_POLICY_SLUG } from "@openagentsinc/shared/plugin-vnext.ts"
import { sha256Hex } from "@openagentsinc/shared/sha256.ts"
import * as Effect from "effect/Effect"
import { HttpClient, HttpClientResponse } from "effect/http"
import * as Schema from "effect/Schema"
import { describe, expect, it } from "vitest"
import type { NostrFaceWebSocketLike } from "../../sidecars/nostrfaceClient.ts"
import { PirateFaceClient } from "../../sidecars/piratefaceClient.ts"
import {
  PluginRevocationError,
  PluginRevocationSubscriber,
  buildSignedModularRevocationEvent,
  modularRevocationMatches,
  verifySignedModularRevocationEvent,
  type MountedModularArtifactRef
} from "../revocationSubscriber.ts"
import {
  SwarmPluginFetchError,
  computeBep52PiecesRootHex,
  fetchModularArtifactEffect,
  generateSwarmEd25519Keypair,
  packMinimalZct1CartridgeBlob,
  packZeg1EngramBlob,
  prepareModularSwarmSeedBundle,
  seedModularArtifactToSwarmEffect,
  verifyZct1CartridgeBlob,
  verifyZeg1EngramBlob
} from "../swarmFetcher.ts"

const HEX_TRUNK = "11".repeat(32)
const HEX_BPE = "22".repeat(32)
const HEX_ZLR1 = "33".repeat(32)
const HEX_COMPILER = "44".repeat(32)
const HEX_WEIGHT_E = "55".repeat(32)
const HEX_WEIGHT_C = "66".repeat(32)
const HEX_WEIGHT_M = "77".repeat(32)
const HEX_BTMH_E = "81".repeat(32)
const HEX_BTMH_C = "82".repeat(32)
const HEX_BTMH_M = "83".repeat(32)
const HEX_ALT = "99".repeat(32)
const ZERO_HEX64 = "0".repeat(64)

const EXACT_SORTED_12_KEYS = [
  "btmh_sha256",
  "compiler_hash",
  "conformance_passed",
  "conformance_total",
  "license_spdx",
  "module_class",
  "module_id",
  "replay_verified",
  "schema",
  "version",
  "weight_bytes",
  "weight_sha256"
] as const

const CARTRIDGE_SORTED_18_KEYS = [
  "bpe_sha256",
  "btmh_sha256",
  "ece_bps",
  "exposure_ledger_sha256",
  "high_effort_ro_bps",
  "license_spdx",
  "loco_ci95_lower_bps",
  "module_class",
  "module_id",
  "nullspace_resid_ppb",
  "parent_trunk_sha256",
  "restraint_spurious",
  "retained_drop_bps",
  "schema",
  "teacher_fence_clean",
  "version",
  "weight_bytes",
  "weight_sha256"
] as const

const ENGRAM_SORTED_12_KEYS = [
  "bpe_sha256",
  "btmh_sha256",
  "cross_cand_bleed_ppb",
  "exposure_ledger_sha256",
  "license_spdx",
  "module_class",
  "module_id",
  "recall_or_bpb_lift_bps",
  "schema",
  "version",
  "weight_bytes",
  "weight_sha256"
] as const

describe("MM-06 (#15010) — openagents.executor.modular-manifest.v1 JCS & kind:30212 Wire Parity", () => {
  it("enforces exact 12/18/12 RFC 8785 JCS sorted keys, kind:30212 tags, \\uXXXX unescaping, duplicate tag refusal, and off-by-one bounds", () => {
    const exactManifest: ExactModularManifestV1 = {
      schema: MODULAR_MANIFEST_SCHEMA_ID,
      module_id: "oa.wasm.ast-delim-balance.v1",
      version: "1.0.0",
      module_class: "exact",
      license_spdx: "Apache-2.0",
      weight_bytes: MODULAR_MAX_EXACT_BYTES,
      weight_sha256: HEX_WEIGHT_E,
      btmh_sha256: HEX_BTMH_E,
      compiler_hash: HEX_COMPILER,
      conformance_passed: 24,
      conformance_total: 24,
      replay_verified: true
    }

    const cartridgeManifest: CalibratedCartridgeManifestV1 = {
      schema: MODULAR_MANIFEST_SCHEMA_ID,
      module_id: "oa.zealot.gate.v1",
      version: "1.0.0",
      module_class: "calibrated_cartridge",
      license_spdx: "Apache-2.0",
      weight_bytes: MODULAR_MAX_CARTRIDGE_BYTES,
      weight_sha256: HEX_WEIGHT_C,
      btmh_sha256: HEX_BTMH_C,
      parent_trunk_sha256: HEX_TRUNK,
      bpe_sha256: HEX_BPE,
      exposure_ledger_sha256: HEX_ZLR1,
      teacher_fence_clean: true,
      nullspace_resid_ppb: MODULAR_MAX_NULLSPACE_RESID_PPB,
      ece_bps: MODULAR_MAX_ECE_BPS,
      loco_ci95_lower_bps: 185,
      restraint_spurious: 0,
      retained_drop_bps: 0,
      high_effort_ro_bps: MODULAR_MAX_HIGH_EFFORT_RO_BPS
    }

    const engramManifest: MemoryEngramManifestV1 = {
      schema: MODULAR_MANIFEST_SCHEMA_ID,
      module_id: "oa.engram.repo-docs.v1",
      version: "1.0.0",
      module_class: "memory_engram",
      license_spdx: "MIT",
      weight_bytes: MODULAR_MAX_ENGRAM_BYTES,
      weight_sha256: HEX_WEIGHT_M,
      btmh_sha256: HEX_BTMH_M,
      bpe_sha256: HEX_BPE,
      exposure_ledger_sha256: HEX_ZLR1,
      cross_cand_bleed_ppb: 0,
      recall_or_bpb_lift_bps: 120
    }

    const author = generateNostrKeypair()

    for (const [manifest, expectedKeys, expectedClass] of [
      [exactManifest, EXACT_SORTED_12_KEYS, "exact"],
      [cartridgeManifest, CARTRIDGE_SORTED_18_KEYS, "calibrated_cartridge"],
      [engramManifest, ENGRAM_SORTED_12_KEYS, "memory_engram"]
    ] as const) {
      const jcs = encodeModularManifestJcs(manifest)
      const parsedObj = JSON.parse(jcs) as Record<string, unknown>
      expect(Object.keys(parsedObj)).toEqual([...expectedKeys])
      expect(JSON.stringify(parsedObj)).toBe(jcs)
      expect(decodeModularManifestJcs(jcs)).toEqual(manifest)

      const tags = buildModularKind30212Tags(manifest)
      expect(tags).toEqual([
        ["d", manifest.module_id],
        ["t", MODULAR_MANIFEST_TOPIC_TAG],
        ["class", expectedClass],
        ["x", manifest.weight_sha256],
        ["btmh", manifest.btmh_sha256]
      ])
      const tagsJson = encodeModularKind30212TagsJson(manifest)
      expect(JSON.parse(tagsJson)).toEqual(tags)

      const decodedFromEvent = decodeModularManifestEvent({
        kind: MODULAR_MANIFEST_KIND,
        pubkey: author.pubkeyHex,
        tags: tagsJson,
        content: jcs
      })
      expect(decodedFromEvent).toEqual(manifest)
    }

    // Off-by-one boundary rejections matching Coax mv_admit_modular_spec
    expect(() =>
      validateModularManifest({ ...exactManifest, weight_bytes: MODULAR_MAX_EXACT_BYTES + 1 })
    ).toThrow(ModularManifestWireError)
    expect(() =>
      validateModularManifest({
        ...cartridgeManifest,
        weight_bytes: MODULAR_MAX_CARTRIDGE_BYTES + 1
      })
    ).toThrow(ModularManifestWireError)
    expect(() =>
      validateModularManifest({ ...engramManifest, weight_bytes: MODULAR_MAX_ENGRAM_BYTES + 1 })
    ).toThrow(ModularManifestWireError)
    expect(() =>
      validateModularManifest({
        ...cartridgeManifest,
        nullspace_resid_ppb: MODULAR_MAX_NULLSPACE_RESID_PPB + 1
      })
    ).toThrow(ModularManifestWireError)
    expect(() =>
      validateModularManifest({ ...cartridgeManifest, ece_bps: MODULAR_MAX_ECE_BPS + 1 })
    ).toThrow(ModularManifestWireError)
    expect(() =>
      validateModularManifest({ ...cartridgeManifest, loco_ci95_lower_bps: 0 })
    ).toThrow(ModularManifestWireError)
    expect(() =>
      validateModularManifest({ ...cartridgeManifest, restraint_spurious: 1 })
    ).toThrow(ModularManifestWireError)
    expect(() =>
      validateModularManifest({ ...cartridgeManifest, retained_drop_bps: 1 })
    ).toThrow(ModularManifestWireError)
    expect(() =>
      validateModularManifest({
        ...cartridgeManifest,
        high_effort_ro_bps: MODULAR_MAX_HIGH_EFFORT_RO_BPS + 1
      })
    ).toThrow(ModularManifestWireError)
    expect(() =>
      validateModularManifest({ ...engramManifest, cross_cand_bleed_ppb: 1 })
    ).toThrow(ModularManifestWireError)
    expect(() =>
      validateModularManifest({ ...engramManifest, recall_or_bpb_lift_bps: 0 })
    ).toThrow(ModularManifestWireError)
    expect(() =>
      validateModularManifest({ ...cartridgeManifest, license_spdx: "GPL-3.0" })
    ).toThrow(ModularManifestWireError)
    expect(() =>
      validateModularManifest({ ...cartridgeManifest, exposure_ledger_sha256: ZERO_HEX64 })
    ).toThrow(ModularManifestWireError)

    // \uXXXX tag-shadowing & duplicate singleton tag rejections on kind:30212
    const exactJcs = encodeModularManifestJcs(exactManifest)
    const shadowedTagsJson =
      `[["\\u0064","../evil-shadow"],` +
      `["d","${exactManifest.module_id}"],` +
      `["t","${MODULAR_MANIFEST_TOPIC_TAG}"],` +
      `["class","exact"],` +
      `["x","${exactManifest.weight_sha256}"],` +
      `["btmh","${exactManifest.btmh_sha256}"]]`
    expect(() =>
      decodeModularManifestEvent({
        kind: MODULAR_MANIFEST_KIND,
        pubkey: author.pubkeyHex,
        tags: shadowedTagsJson,
        content: exactJcs
      })
    ).toThrow(ModularManifestWireError)

    const duplicateBtmhTags = [
      ...buildModularKind30212Tags(exactManifest),
      ["btmh", HEX_ALT] as const
    ]
    expect(() =>
      decodeModularManifestEvent({
        kind: MODULAR_MANIFEST_KIND,
        pubkey: author.pubkeyHex,
        tags: duplicateBtmhTags,
        content: exactJcs
      })
    ).toThrow(ModularManifestWireError)
  })

  propTest(
    "round-trips Class-C & Class-M JCS manifests deterministically across valid boundary parameters",
    property(
      gen.int({ min: 0, max: MODULAR_MAX_NULLSPACE_RESID_PPB }),
      gen.int({ min: 0, max: MODULAR_MAX_ECE_BPS }),
      gen.int({ min: 1, max: 2_500 }),
      gen.int({ min: 0, max: MODULAR_MAX_HIGH_EFFORT_RO_BPS }),
      gen.constantFrom("Apache-2.0" as const, "MIT" as const),
      (nsPpb, eceBps, liftBps, highEffortBps, license) => {
        const c: CalibratedCartridgeManifestV1 = {
          schema: MODULAR_MANIFEST_SCHEMA_ID,
          module_id: "oa.zealot.pbt-cartridge.v1",
          version: "1.2.3",
          module_class: "calibrated_cartridge",
          license_spdx: license,
          weight_bytes: 4_194_304,
          weight_sha256: HEX_WEIGHT_C,
          btmh_sha256: HEX_BTMH_C,
          parent_trunk_sha256: HEX_TRUNK,
          bpe_sha256: HEX_BPE,
          exposure_ledger_sha256: HEX_ZLR1,
          teacher_fence_clean: true,
          nullspace_resid_ppb: nsPpb,
          ece_bps: eceBps,
          loco_ci95_lower_bps: liftBps,
          restraint_spurious: 0,
          retained_drop_bps: 0,
          high_effort_ro_bps: highEffortBps
        }
        const jcs = encodeModularManifestJcs(c)
        expect(decodeModularManifestJcs(jcs)).toEqual(c)
      }
    )
  )
})

describe("MM-06 (#15010) — SwarmFetcher Class-C (ZCT1 <= 16 MiB) & Class-M (ZEG1 <= 64 MiB) Verification & Tamper Refusal", () => {
  it("packs, seeds, fetches, and verifies Class-C ZCT1 cartridges across Blossom + BEP-52 swarm while refusing 1-byte tamper and pin mismatches", async () => {
    const tmpDir = await fsp.mkdtemp(path.join(os.tmpdir(), "oa-mm06-zct1-"))
    try {
      const zct1Bytes = packMinimalZct1CartridgeBlob({
        cartridgeId: "oa.zealot.gate.v1",
        parentTrunkSha256: HEX_TRUNK,
        bpeSha256: HEX_BPE,
        exposureLedgerSha256: HEX_ZLR1,
        licenseSpdx: "Apache-2.0",
        kPrefix: 2,
        headKind: 0,
        headRows: 3,
        tCal: 1.05,
        qAlpha: 0.002,
        maxReadonlyHighEffortRate: 0.2
      })
      expect(zct1Bytes.byteLength).toBeLessThanOrEqual(MODULAR_MAX_CARTRIDGE_BYTES)

      const header = verifyZct1CartridgeBlob(zct1Bytes, {
        expectedTrunkSha256: HEX_TRUNK,
        expectedBpeSha256: HEX_BPE,
        expectedExposureLedgerSha256: HEX_ZLR1,
        expectedModuleId: "oa.zealot.gate.v1",
        expectedLicenseSpdx: "Apache-2.0"
      })
      expect(header.cartridgeId).toBe("oa.zealot.gate.v1")
      expect(header.weightSha256).toBe(sha256Hex(zct1Bytes))

      // 1-byte payload tamper & trunk/BPE mismatch must fail-closed
      const tamperedZct1 = Uint8Array.from(zct1Bytes)
      tamperedZct1[tamperedZct1.byteLength - 1] ^= 0x01
      expect(() =>
        verifyZct1CartridgeBlob(tamperedZct1, { expectedWeightSha256: header.weightSha256 })
      ).toThrow()
      expect(() =>
        verifyZct1CartridgeBlob(zct1Bytes, { expectedTrunkSha256: HEX_ALT })
      ).toThrow()
      expect(() =>
        verifyZct1CartridgeBlob(zct1Bytes, { expectedBpeSha256: HEX_ALT })
      ).toThrow()

      const nostrAuthor = generateNostrKeypair()
      const edKey = generateSwarmEd25519Keypair()
      const seedBundle = prepareModularSwarmSeedBundle({
        manifest: {
          module_id: "oa.zealot.gate.v1",
          version: "1.0.0",
          module_class: "calibrated_cartridge",
          license_spdx: "Apache-2.0",
          parent_trunk_sha256: HEX_TRUNK,
          bpe_sha256: HEX_BPE,
          exposure_ledger_sha256: HEX_ZLR1,
          teacher_fence_clean: true,
          nullspace_resid_ppb: 42,
          ece_bps: 90,
          loco_ci95_lower_bps: 180,
          restraint_spurious: 0,
          retained_drop_bps: 0,
          high_effort_ro_bps: 1_200
        },
        blobBytes: zct1Bytes,
        nostrPrivateKeyHex: nostrAuthor.privateKeyHex,
        ed25519PrivateSeedHex: edKey.privateSeedHex,
        createdAt: 1_795_300_100
      })

      expect(seedBundle.btmhSha256).toBe(computeBep52PiecesRootHex(zct1Bytes))
      expect(seedBundle.signedKind30212Event.kind).toBe(MODULAR_MANIFEST_KIND)

      // Blossom offline -> falls over to NostrFace kind:2003 + BEP-52 swarm peer
      const offlineBlossom = HttpClient.make((req) =>
        Effect.succeed(HttpClientResponse.fromWeb(req, new Response("offline", { status: 503 })))
      )
      const mockRelayWsFactory = (_url: string): NostrFaceWebSocketLike => {
        const ws: NostrFaceWebSocketLike = {
          send(raw) {
            const parsed = JSON.parse(raw) as Array<unknown>
            if (parsed[0] === "REQ") {
              const subId = parsed[1] as string
              ws.onmessage?.({
                data: JSON.stringify(["EVENT", subId, seedBundle.nip35TorrentEvent])
              })
              ws.onmessage?.({ data: JSON.stringify(["EOSE", subId]) })
            }
          },
          close() {}
        }
        queueMicrotask(() => ws.onopen?.({}))
        return ws
      }
      const pfOffline = new PirateFaceClient({
        baseUrl: "http://127.0.0.1:19891",
        fetchImpl: async () => new Response("offline", { status: 404 })
      })

      const verified = await Effect.runPromise(
        fetchModularArtifactEffect({
          manifest: seedBundle.manifest,
          signedKind30212Event: seedBundle.signedKind30212Event,
          expectedTrunkSha256: HEX_TRUNK,
          expectedBpeSha256: HEX_BPE,
          expectedEd25519SignerPubkey: edKey.signerPubkeyHex,
          signatureEd25519: seedBundle.signatureEd25519,
          blossomMirrorBaseUrls: ["http://127.0.0.1:19890"],
          pirateFaceClient: pfOffline,
          nostrFaceOptions: {
            relays: ["ws://127.0.0.1:19892"],
            webSocketFactory: mockRelayWsFactory,
            timeoutMs: 500
          },
          swarmPeerDriver: {
            downloadFromSwarmPeer: () => zct1Bytes
          },
          blobCacheDir: path.join(tmpDir, "cache-c")
        }).pipe(Effect.provideService(HttpClient.HttpClient, offlineBlossom))
      )

      expect(verified.moduleClass).toBe("calibrated_cartridge")
      expect(verified.weightSha256).toBe(seedBundle.weightSha256)
      expect(verified.btmhSha256).toBe(seedBundle.btmhSha256)
      expect(verified.zct1Header?.cartridgeId).toBe("oa.zealot.gate.v1")
      expect(verified.stagedCachePath).toBeTruthy()

      // 1-byte tampered swarm peer payload is refused before staging
      await expect(
        Effect.runPromise(
          fetchModularArtifactEffect({
            manifest: seedBundle.manifest,
            signedKind30212Event: seedBundle.signedKind30212Event,
            expectedTrunkSha256: HEX_TRUNK,
            expectedBpeSha256: HEX_BPE,
            blossomMirrorBaseUrls: ["http://127.0.0.1:19890"],
            pirateFaceClient: pfOffline,
            nostrFaceOptions: {
              relays: ["ws://127.0.0.1:19892"],
              webSocketFactory: mockRelayWsFactory,
              timeoutMs: 500
            },
            swarmPeerDriver: {
              downloadFromSwarmPeer: () => tamperedZct1
            },
            blobCacheDir: path.join(tmpDir, "cache-c-tampered")
          }).pipe(Effect.provideService(HttpClient.HttpClient, offlineBlossom))
        )
      ).rejects.toThrow(SwarmPluginFetchError)
    } finally {
      await fsp.rm(tmpDir, { recursive: true, force: true })
    }
  })

  it("packs, verifies, and fetches Class-M ZEG1 overlays (<= 64 MiB, multi-block BEP-52 Merkle) while refusing 1-byte tamper, -128 Q8 code, and > 64 MiB", async () => {
    const tmpDir = await fsp.mkdtemp(path.join(os.tmpdir(), "oa-mm06-zeg1-"))
    try {
      // Multi-block (> 32 KiB = 3 BEP-52 16 KiB leaves) ZEG1 overlay
      // Prime moduli: 1009 + 1013 + 1019 + 1021 = 4062 rows * 16 d_emb = 64,992 B codes + 16,248 B scales > 81 KiB
      const moduli = [1009, 1013, 1019, 1021]
      const nRows = 1009 + 1013 + 1019 + 1021
      const dEmb = 16
      const scales = Array.from({ length: nRows }, () => 0.125)
      const codes = Array.from({ length: nRows * dEmb }, (_, i) => ((i % 25) - 12))

      const zeg1Bytes = packZeg1EngramBlob({
        bpeSha256: HEX_BPE,
        exposureLedgerSha256: HEX_ZLR1,
        nHeads: 4,
        dEmb,
        nRows,
        moduli,
        scales,
        codes
      })
      expect(zeg1Bytes.byteLength).toBeGreaterThan(32_768)
      expect(zeg1Bytes.byteLength).toBeLessThanOrEqual(MODULAR_MAX_ENGRAM_BYTES)

      const zegHdr = verifyZeg1EngramBlob(zeg1Bytes, {
        expectedBpeSha256: HEX_BPE,
        expectedExposureLedgerSha256: HEX_ZLR1
      })
      expect(zegHdr.nHeads).toBe(4)
      expect(zegHdr.nRows).toBe(nRows)
      expect(zegHdr.weightSha256).toBe(sha256Hex(zeg1Bytes))

      // Multi-block BEP-52 Merkle root differs from flat SHA-256
      const piecesRoot = computeBep52PiecesRootHex(zeg1Bytes)
      expect(piecesRoot).not.toBe(zegHdr.weightSha256)

      // 1-byte tamper refusal
      const tamperedZeg1 = Uint8Array.from(zeg1Bytes)
      tamperedZeg1[zeg1Bytes.byteLength - 1] ^= 0x01
      expect(() =>
        verifyZeg1EngramBlob(tamperedZeg1, { expectedWeightSha256: zegHdr.weightSha256 })
      ).toThrow()

      // Symmetric Q8 -128 code refusal
      const badCodeZeg1 = Uint8Array.from(zeg1Bytes)
      badCodeZeg1[zeg1Bytes.byteLength - 1] = 0x80 // -128 in two's complement s8
      expect(() => verifyZeg1EngramBlob(badCodeZeg1, { expectedBpeSha256: HEX_BPE })).toThrow()

      const nostrAuthor = generateNostrKeypair()
      const seedBundle = prepareModularSwarmSeedBundle({
        manifest: {
          module_id: "oa.engram.repo-docs.v1",
          version: "1.0.0",
          module_class: "memory_engram",
          license_spdx: "MIT",
          bpe_sha256: HEX_BPE,
          exposure_ledger_sha256: HEX_ZLR1,
          cross_cand_bleed_ppb: 0,
          recall_or_bpb_lift_bps: 140
        },
        blobBytes: zeg1Bytes,
        nostrPrivateKeyHex: nostrAuthor.privateKeyHex,
        createdAt: 1_795_300_200
      })

      const blossomOk = HttpClient.make((req) =>
        Effect.succeed(
          HttpClientResponse.fromWeb(req, new Response(Buffer.from(zeg1Bytes), { status: 200 }))
        )
      )
      const fetchedM = await Effect.runPromise(
        fetchModularArtifactEffect({
          manifest: seedBundle.manifest,
          signedKind30212Event: seedBundle.signedKind30212Event,
          expectedBpeSha256: HEX_BPE,
          blossomUrls: [`http://127.0.0.1:19895/blobs/${seedBundle.weightSha256}`],
          blobCacheDir: path.join(tmpDir, "cache-m")
        }).pipe(Effect.provideService(HttpClient.HttpClient, blossomOk))
      )
      expect(fetchedM.moduleClass).toBe("memory_engram")
      expect(fetchedM.zeg1Header?.nRows).toBe(nRows)
      expect(fetchedM.btmhSha256).toBe(piecesRoot)
    } finally {
      await fsp.rm(tmpDir, { recursive: true, force: true })
    }
  })
})

describe("MM-06 (#15010) — PluginRevocationSubscriber kind:3185 Live Unmount & Re-Slug Quarantine", () => {
  it("unmounts Class-C/Class-M artifacts live on kind:3185 by 'd' module_id AND blocks re-published 'x' weight_sha256 under a fresh slug", async () => {
    const author = generateNostrKeypair()
    const curator = generateNostrKeypair()
    const rogue = generateNostrKeypair()
    const unmounted: Array<{
      readonly ref: MountedModularArtifactRef
      readonly reason: string
      readonly status: "quarantined" | "revoked"
    }> = []
    let httpPolls = 0

    const sub = new PluginRevocationSubscriber({
      relayUrls: ["ws://127.0.0.1:19991"],
      webSocketFactory: () => ({
        send: () => {},
        close: () => {}
      }),
      trustedCuratorPubkeys: [curator.pubkeyHex],
      revocationFeedUrl: "http://127.0.0.1:19992/revocations",
      revocationFetcher: async () => {
        httpPolls += 1
        return { status: 304 }
      },
      onUnmountModularArtifact: (ref, reason, status) => {
        unmounted.push({ ref, reason, status })
      }
    })

    try {
      sub.startPassiveRelaySubscriptions()
      expect(httpPolls).toBe(0)

      sub.registerModularArtifact({
        moduleId: "oa.zealot.gate.v1",
        moduleClass: "calibrated_cartridge",
        weightSha256: HEX_WEIGHT_C,
        authorPubkey: author.pubkeyHex,
        mounted: true
      })
      sub.registerModularArtifact({
        moduleId: "oa.engram.repo-docs.v1",
        moduleClass: "memory_engram",
        weightSha256: HEX_WEIGHT_M,
        authorPubkey: author.pubkeyHex,
        mounted: true
      })
      expect(sub.getMountedModularArtifacts()).toHaveLength(2)

      // 1. Rogue third-party signer is rejected
      const rogueRev = buildSignedModularRevocationEvent({
        signerPrivateKeyHex: rogue.privateKeyHex,
        createdAt: 1_795_301_000,
        moduleId: "oa.zealot.gate.v1",
        status: "revoked",
        reason: "rogue takedown attempt",
        authorityRole: "author"
      })
      await expect(
        Effect.runPromise(sub.ingestSignedModularRevocationEventEffect(rogueRev.nostrEvent))
      ).rejects.toThrow(PluginRevocationError)
      expect(sub.getMountedModularArtifacts()).toHaveLength(2)

      // 2. Author-signed kind:3185 revocation by module_id ("d" tag) unmounts oa.zealot.gate.v1
      const authorRevD = buildSignedModularRevocationEvent({
        signerPrivateKeyHex: author.privateKeyHex,
        createdAt: 1_795_301_010,
        moduleId: "oa.zealot.gate.v1",
        status: "revoked",
        reason: "calibration drift on v1",
        authorityRole: "author"
      })
      expect(authorRevD.nostrEvent.kind).toBe(MODULAR_REVOCATION_KIND)
      await Effect.runPromise(sub.ingestSignedModularRevocationEventEffect(authorRevD.nostrEvent))

      expect(sub.isModularArtifactBlocked({ moduleId: "oa.zealot.gate.v1" })).toBe(true)
      expect(sub.getMountedModularArtifacts().map((a) => a.moduleId)).toEqual([
        "oa.engram.repo-docs.v1"
      ])
      expect(unmounted).toHaveLength(1)
      expect(unmounted[0]?.ref.moduleId).toBe("oa.zealot.gate.v1")

      // 3. Curator-signed kind:3185 revocation by weight_sha256 ("x" tag, including \u0078 JSON escape)
      //    unmounts oa.engram.repo-docs.v1 AND blocks re-publishing HEX_WEIGHT_M under a brand-new slug!
      const curatorRevX = signNostrEvent(
        {
          pubkey: curator.pubkeyHex,
          created_at: 1_795_301_020,
          kind: MODULAR_REVOCATION_KIND,
          tags: [
            ["x", HEX_WEIGHT_M],
            ["status", "quarantined"],
            ["role", "curator"],
            ["policy", PSIONIC_DEFAULTS_POLICY_SLUG],
            ["reason", "ZLR1 audit quarantine"]
          ],
          content: ""
        },
        curator.privateKeyHex
      )
      // Construct raw relay JSON with \u0078-escaped tag key to verify RFC 8259 / Coax parity
      const escapedRawJson = JSON.stringify(curatorRevX).replace('["x",', '["\\u0078",')
      const verifiedRec = verifySignedModularRevocationEvent({
        nostrEvent: curatorRevX,
        rawEventJson: escapedRawJson,
        expectedAuthorPubkeysByModuleId: new Map(),
        expectedAuthorPubkeysByWeightSha256: new Map([
          [HEX_WEIGHT_M, new Set([author.pubkeyHex])]
        ]),
        trustedCuratorPubkeys: new Set([curator.pubkeyHex])
      })
      expect(verifiedRec.weightSha256).toBe(HEX_WEIGHT_M)
      expect(
        modularRevocationMatches(
          { moduleId: "oa.engram.rebranded-slug.v2", weightSha256: HEX_WEIGHT_M },
          verifiedRec
        )
      ).toBe(true)

      await Effect.runPromise(
        sub.ingestSignedModularRevocationEventEffect(curatorRevX, escapedRawJson)
      )
      expect(sub.getMountedModularArtifacts()).toHaveLength(0)
      expect(unmounted).toHaveLength(2)

      // Even under a brand-new slug, the revoked weightSha256 remains blocked!
      expect(
        sub.isModularArtifactBlocked({
          moduleId: "oa.engram.rebranded-slug.v2",
          weightSha256: HEX_WEIGHT_M
        })
      ).toBe(true)
      expect(httpPolls).toBe(0)
    } finally {
      sub.stop()
    }
  })

  it("R1 regressions: rejects \\uXXXX-escaped object keys, >256 AST-node & unpaired-surrogate tags, Schema out-of-bounds, cross-author d/x sabotage & multi-author takedowns, while accepting 'dup_or_bad', colon filenames, and pollOnceAsync/ETag push revocations", async () => {
    const authorA = generateNostrKeypair()
    const authorB = generateNostrKeypair()
    const curator = generateNostrKeypair()

    // 1. Valid module_id "dup_or_bad" must be accepted end-to-end
    const validDupOrBad: CalibratedCartridgeManifestV1 = {
      schema: MODULAR_MANIFEST_SCHEMA_ID,
      module_id: "dup_or_bad",
      version: "1.0.0",
      module_class: "calibrated_cartridge",
      license_spdx: "Apache-2.0",
      weight_bytes: 4_096,
      weight_sha256: HEX_WEIGHT_C,
      btmh_sha256: HEX_BTMH_C,
      parent_trunk_sha256: HEX_TRUNK,
      bpe_sha256: HEX_BPE,
      exposure_ledger_sha256: HEX_ZLR1,
      teacher_fence_clean: true,
      nullspace_resid_ppb: 40,
      ece_bps: 80,
      loco_ci95_lower_bps: 120,
      restraint_spurious: 0,
      retained_drop_bps: 0,
      high_effort_ro_bps: 1_200
    }
    expect(validateModularManifest(validDupOrBad)).toEqual(validDupOrBad)
    const validJcs = encodeModularManifestJcs(validDupOrBad)
    const validTagsJson = encodeModularKind30212TagsJson(validDupOrBad)
    expect(
      decodeModularManifestEvent({
        kind: MODULAR_MANIFEST_KIND,
        pubkey: authorA.pubkeyHex,
        tags: validTagsJson,
        content: validJcs
      })
    ).toEqual(validDupOrBad)

    // 2. Schema.decodeUnknownSync(ModularManifestV1) rejects out-of-bounds ece_bps: 999 & nullspace_resid_ppb: 999
    expect(() =>
      Schema.decodeUnknownSync(ModularManifestV1)({ ...validDupOrBad, ece_bps: 999 })
    ).toThrow()
    expect(() =>
      Schema.decodeUnknownSync(ModularManifestV1)({ ...validDupOrBad, nullspace_resid_ppb: 999 })
    ).toThrow()

    // 3. Reject raw \uXXXX-escaped JSON object keys ("\u0073chema", "\u006dodule_id") matching Coax js_fields
    const escapedSchemaKeyJcs = validJcs.replace('"schema":', '"\\u0073chema":')
    const escapedModuleIdKeyJcs = validJcs.replace('"module_id":', '"\\u006dodule_id":')
    expect(() => decodeModularManifestJcs(escapedSchemaKeyJcs)).toThrow(ModularManifestWireError)
    expect(() => decodeModularManifestJcs(escapedModuleIdKeyJcs)).toThrow(ModularManifestWireError)
    expect(() =>
      decodeModularManifestEvent({
        kind: MODULAR_MANIFEST_KIND,
        pubkey: authorA.pubkeyHex,
        tags: validTagsJson,
        content: escapedSchemaKeyJcs
      })
    ).toThrow(ModularManifestWireError)

    // 4. Reject > 256 AST-node tags_json (>= 86 2-element tags) and unpaired UTF-16 surrogates in tags_json
    const baseTags = JSON.parse(validTagsJson) as Array<Array<string>>
    const over256NodeTagsJson = JSON.stringify([
      ...baseTags,
      ...Array.from({ length: 90 }, (_, i) => ["p", `extra_${i}`])
    ])
    expect(() =>
      decodeModularManifestEvent({
        kind: MODULAR_MANIFEST_KIND,
        pubkey: authorA.pubkeyHex,
        tags: over256NodeTagsJson,
        content: validJcs
      })
    ).toThrow(ModularManifestWireError)

    const unpairedSurrogateTagsJson =
      validTagsJson.slice(0, -1) + ',["r","https://relay.example/bad\\ud800surrogate"]]'
    expect(() =>
      decodeModularManifestEvent({
        kind: MODULAR_MANIFEST_KIND,
        pubkey: authorA.pubkeyHex,
        tags: unpairedSurrogateTagsJson,
        content: validJcs
      })
    ).toThrow(ModularManifestWireError)

    // 5. Colon-containing module_id ("oa.zealot.gate:v1") produces identical filename across prepare & seed
    const colonBlob = packMinimalZct1CartridgeBlob({
      cartridgeId: "oa.zealot.gate:v1",
      parentTrunkSha256: HEX_TRUNK,
      bpeSha256: HEX_BPE,
      exposureLedgerSha256: HEX_ZLR1,
      licenseSpdx: "Apache-2.0"
    })
    const seedInput = {
      manifest: {
        module_id: "oa.zealot.gate:v1",
        version: "1.0.0",
        module_class: "calibrated_cartridge" as const,
        license_spdx: "Apache-2.0" as const,
        parent_trunk_sha256: HEX_TRUNK,
        bpe_sha256: HEX_BPE,
        exposure_ledger_sha256: HEX_ZLR1,
        teacher_fence_clean: true as const,
        nullspace_resid_ppb: 25,
        ece_bps: 75,
        loco_ci95_lower_bps: 150,
        restraint_spurious: 0 as const,
        retained_drop_bps: 0 as const,
        high_effort_ro_bps: 900
      },
      blobBytes: colonBlob,
      nostrPrivateKeyHex: authorA.privateKeyHex,
      createdAt: 1_795_302_000
    }
    const preparedColon = prepareModularSwarmSeedBundle(seedInput)
    let seededDriverFileName = ""
    const seededColon = await Effect.runPromise(
      seedModularArtifactToSwarmEffect(seedInput, {
        announceAndSeedModularArtifact: (info) => {
          seededDriverFileName = info.fileName
        }
      })
    )
    expect(seededDriverFileName.length).toBeGreaterThan(0)
    expect(seededDriverFileName).toBe(preparedColon.nip35ParsedListing.files[0]?.path)
    expect(seededColon.nip35ParsedListing.files[0]?.path).toBe(seededDriverFileName)

    // 6. Cross-author pre-emptive d/x-tag sabotage & multi-author weightSha256 takedown rejection
    const victimSha = "77".repeat(32)
    const sharedSha = "68".repeat(32)
    const sabSub = new PluginRevocationSubscriber({
      trustedCuratorPubkeys: [curator.pubkeyHex]
    })
    try {
      sabSub.registerModularArtifact({
        moduleId: "attacker.own.v1",
        moduleClass: "calibrated_cartridge",
        weightSha256: "88".repeat(32),
        authorPubkey: getPublicKeyHex(authorA.privateKeyHex),
        mounted: false
      })
      const sabotageDx = buildSignedModularRevocationEvent({
        signerPrivateKeyHex: authorA.privateKeyHex,
        createdAt: 1_795_302_100,
        moduleId: "attacker.own.v1",
        weightSha256: victimSha,
        status: "revoked"
      })
      await expect(
        Effect.runPromise(sabSub.ingestSignedModularRevocationEventEffect(sabotageDx.nostrEvent))
      ).rejects.toThrow(PluginRevocationError)

      // Victim registers victimSha afterwards and MUST remain unblocked & mounted
      sabSub.registerModularArtifact({
        moduleId: "oa.zealot.victim.v1",
        moduleClass: "calibrated_cartridge",
        weightSha256: victimSha,
        authorPubkey: getPublicKeyHex(authorB.privateKeyHex),
        mounted: true
      })
      expect(
        sabSub.isModularArtifactBlocked({
          moduleId: "oa.zealot.victim.v1",
          weightSha256: victimSha
        })
      ).toBe(false)
      expect(sabSub.getMountedModularArtifacts()).toHaveLength(1)

      // Multi-author weightSha256: authorA & authorB both register sharedSha under distinct slugs;
      // authorA cannot unilaterally revoke sharedSha across all authors (`unauthorized_author`)
      sabSub.registerModularArtifact({
        moduleId: "oa.author-a.shared.v1",
        moduleClass: "calibrated_cartridge",
        weightSha256: sharedSha,
        authorPubkey: getPublicKeyHex(authorA.privateKeyHex),
        mounted: true
      })
      sabSub.registerModularArtifact({
        moduleId: "oa.author-b.shared.v1",
        moduleClass: "calibrated_cartridge",
        weightSha256: sharedSha,
        authorPubkey: getPublicKeyHex(authorB.privateKeyHex),
        mounted: true
      })
      const multiAuthorXAttack = buildSignedModularRevocationEvent({
        signerPrivateKeyHex: authorA.privateKeyHex,
        createdAt: 1_795_302_120,
        weightSha256: sharedSha,
        status: "revoked",
        authorityRole: "author"
      })
      let multiErr: unknown
      try {
        await Effect.runPromise(
          sabSub.ingestSignedModularRevocationEventEffect(multiAuthorXAttack.nostrEvent)
        )
      } catch (e) {
        multiErr = e
      }
      expect(multiErr).toBeInstanceOf(PluginRevocationError)
      expect((multiErr as PluginRevocationError).code).toBe("unauthorized_author")
      expect(
        sabSub.isModularArtifactBlocked({
          moduleId: "oa.author-b.shared.v1",
          weightSha256: sharedSha
        })
      ).toBe(false)
    } finally {
      sabSub.stop()
    }

    // 7. pollOnceAsync() AND applyConditionalEtagPushEffect() must both block & unmount valid kind:3185 modular revocations
    const pollSha = "51".repeat(32)
    const etagSha = "52".repeat(32)
    const pollRev = buildSignedModularRevocationEvent({
      signerPrivateKeyHex: authorA.privateKeyHex,
      createdAt: 1_795_302_200,
      moduleId: "oa.zealot.poll-target.v1",
      weightSha256: pollSha,
      status: "revoked"
    })
    const etagRev = buildSignedModularRevocationEvent({
      signerPrivateKeyHex: curator.privateKeyHex,
      createdAt: 1_795_302_210,
      moduleId: "oa.zealot.etag-target.v1",
      weightSha256: etagSha,
      status: "quarantined",
      authorityRole: "curator",
      policySlug: PSIONIC_DEFAULTS_POLICY_SLUG
    })

    const unmountedIds: Array<string> = []
    const feedUrl = "http://127.0.0.1:19995/modular-revocations"
    const feedSub = new PluginRevocationSubscriber({
      trustedCuratorPubkeys: [curator.pubkeyHex],
      revocationFeedUrl: feedUrl,
      revocationFetcher: async () => ({
        status: 200,
        etag: '"v1"',
        events: [pollRev.nostrEvent]
      }),
      onUnmountModularArtifact: (ref) => {
        unmountedIds.push(ref.moduleId)
      }
    })
    try {
      feedSub.registerModularArtifact({
        moduleId: "oa.zealot.poll-target.v1",
        moduleClass: "calibrated_cartridge",
        weightSha256: pollSha,
        authorPubkey: authorA.pubkeyHex,
        mounted: true
      })
      feedSub.registerModularArtifact({
        moduleId: "oa.zealot.etag-target.v1",
        moduleClass: "calibrated_cartridge",
        weightSha256: etagSha,
        authorPubkey: authorB.pubkeyHex,
        mounted: true
      })

      await feedSub.pollOnceAsync()
      expect(
        feedSub.isModularArtifactBlocked({
          moduleId: "oa.zealot.poll-target.v1",
          weightSha256: pollSha
        })
      ).toBe(true)
      expect(feedSub.getMountedModularArtifacts().map((m) => m.moduleId)).toEqual([
        "oa.zealot.etag-target.v1"
      ])

      const etagClient = HttpClient.make((req) =>
        Effect.succeed(
          HttpClientResponse.fromWeb(
            req,
            new Response(JSON.stringify({ events: [etagRev.nostrEvent] }), {
              status: 200,
              headers: { etag: '"v2"', "content-type": "application/json" }
            })
          )
        )
      )
      await Effect.runPromise(
        feedSub
          .applyConditionalEtagPushEffect(feedUrl)
          .pipe(Effect.provideService(HttpClient.HttpClient, etagClient))
      )
      expect(
        feedSub.isModularArtifactBlocked({
          moduleId: "oa.zealot.etag-target.v1",
          weightSha256: etagSha
        })
      ).toBe(true)
      expect(feedSub.getMountedModularArtifacts()).toHaveLength(0)
      expect(unmountedIds).toEqual(["oa.zealot.poll-target.v1", "oa.zealot.etag-target.v1"])
    } finally {
      feedSub.stop()
    }
  })

  it("R2 regressions: rejects '__proto__' key injection, allows patched weight_sha256 under same module_id after x-only revocation, and executes Effect unmount callbacks on sync ingest & WebSocket EVENT push", async () => {
    const author = generateNostrKeypair()
    const curator = generateNostrKeypair()

    // 1. Reject "__proto__" extra/injected key in decodeModularManifestJcs / decodeModularManifestEvent across ModularManifestV1 ("bad_schema")
    const validClassE: ExactModularManifestV1 = {
      schema: MODULAR_MANIFEST_SCHEMA_ID,
      module_id: "oa.wasm.proto-check.v1",
      version: "1.0.0",
      module_class: "exact",
      license_spdx: "MIT",
      weight_bytes: 512,
      weight_sha256: HEX_WEIGHT_E,
      btmh_sha256: HEX_BTMH_E,
      compiler_hash: HEX_COMPILER,
      conformance_passed: 20,
      conformance_total: 20,
      replay_verified: true
    }
    const validClassC: CalibratedCartridgeManifestV1 = {
      schema: MODULAR_MANIFEST_SCHEMA_ID,
      module_id: "oa.zealot.proto-check.v1",
      version: "1.0.0",
      module_class: "calibrated_cartridge",
      license_spdx: "Apache-2.0",
      weight_bytes: 1_024,
      weight_sha256: HEX_WEIGHT_C,
      btmh_sha256: HEX_BTMH_C,
      parent_trunk_sha256: HEX_TRUNK,
      bpe_sha256: HEX_BPE,
      exposure_ledger_sha256: HEX_ZLR1,
      teacher_fence_clean: true,
      nullspace_resid_ppb: 25,
      ece_bps: 80,
      loco_ci95_lower_bps: 150,
      restraint_spurious: 0,
      retained_drop_bps: 0,
      high_effort_ro_bps: 1_100
    }
    const validClassM: MemoryEngramManifestV1 = {
      schema: MODULAR_MANIFEST_SCHEMA_ID,
      module_id: "oa.engram.proto-check.v1",
      version: "1.0.0",
      module_class: "memory_engram",
      license_spdx: "Apache-2.0",
      weight_bytes: 4_096,
      weight_sha256: HEX_WEIGHT_M,
      btmh_sha256: HEX_BTMH_M,
      bpe_sha256: HEX_BPE,
      exposure_ledger_sha256: HEX_ZLR1,
      cross_cand_bleed_ppb: 0,
      recall_or_bpb_lift_bps: 110
    }

    for (const m of [validClassE, validClassC, validClassM] as const) {
      const baseJcs = encodeModularManifestJcs(m)
      const protoInjected = `{"__proto__":{"polluted":true},${baseJcs.slice(1)}`
      let jcsErr: unknown
      try {
        decodeModularManifestJcs(protoInjected)
      } catch (e) {
        jcsErr = e
      }
      expect(jcsErr).toBeInstanceOf(ModularManifestWireError)
      expect((jcsErr as ModularManifestWireError).status).toBe("bad_schema")

      let evErr: unknown
      try {
        decodeModularManifestEvent({
          kind: MODULAR_MANIFEST_KIND,
          pubkey: author.pubkeyHex,
          tags: buildModularKind30212Tags(m),
          content: protoInjected
        })
      } catch (e) {
        evErr = e
      }
      expect(evErr).toBeInstanceOf(ModularManifestWireError)
      expect((evErr as ModularManifestWireError).status).toBe("bad_schema")
    }

    // 2. x-only (weight_sha256 without "d" tag) kind:3185 revocation blocks shaV1 while permitting patched shaV2 !== shaV1 under the SAME module_id
    const shaV1 = "61".repeat(32)
    const shaV2 = "62".repeat(32)
    const patchSub = new PluginRevocationSubscriber({
      trustedCuratorPubkeys: [curator.pubkeyHex]
    })
    try {
      patchSub.registerModularArtifact({
        moduleId: "oa.zealot.patchable.v1",
        moduleClass: "calibrated_cartridge",
        weightSha256: shaV1,
        authorPubkey: author.pubkeyHex,
        mounted: true
      })
      const xOnlyRev = buildSignedModularRevocationEvent({
        signerPrivateKeyHex: author.privateKeyHex,
        createdAt: 1_795_303_000,
        weightSha256: shaV1,
        status: "revoked",
        reason: "buggy_weights_v1"
      })
      expect(xOnlyRev.nostrEvent.tags.some((t) => t[0] === "d")).toBe(false)
      patchSub.ingestSignedModularRevocationEventSync(xOnlyRev.nostrEvent)

      expect(
        patchSub.isModularArtifactBlocked({
          moduleId: "oa.zealot.patchable.v1",
          weightSha256: shaV1
        })
      ).toBe(true)
      expect(
        patchSub.isModularArtifactBlocked({
          moduleId: "oa.zealot.patchable.v1",
          weightSha256: shaV2
        })
      ).toBe(false)

      patchSub.registerModularArtifact({
        moduleId: "oa.zealot.patchable.v1",
        moduleClass: "calibrated_cartridge",
        weightSha256: shaV2,
        authorPubkey: author.pubkeyHex,
        mounted: true
      })
      expect(patchSub.getMountedModularArtifacts().map((m) => m.weightSha256)).toEqual([shaV2])
    } finally {
      patchSub.stop()
    }

    // 3. ingestSignedModularRevocationEventSync() executes Effect-returning onUnmountModularArtifact AND WebSocket EVENT push -> drainQueuedPushEventsEffect blocks & unmounts modular kind:3185 revocations
    const shaSync = "71".repeat(32)
    const shaWs = "72".repeat(32)
    const effectUnmounted: Array<string> = []
    const sentReqSubIds: Array<string> = []
    let capturedWsMessageHandler: ((ev: { readonly data?: unknown }) => void) | undefined

    const wsSub = new PluginRevocationSubscriber({
      relayUrls: ["ws://127.0.0.1:19996"],
      webSocketFactory: () => {
        const sock: NostrFaceWebSocketLike = {
          send: (payload: string) => {
            const parsed = JSON.parse(payload) as Array<unknown>
            if (parsed[0] === "REQ" && typeof parsed[1] === "string") {
              sentReqSubIds.push(parsed[1])
            }
          },
          close: () => {},
          addEventListener: (type, listener) => {
            if (type === "open") {
              listener({})
            } else if (type === "message") {
              capturedWsMessageHandler = listener
            }
          }
        }
        return sock
      },
      trustedCuratorPubkeys: [curator.pubkeyHex],
      onUnmountModularArtifact: (ref) =>
        Effect.sync(() => {
          effectUnmounted.push(`${ref.moduleId}@${ref.weightSha256}`)
        })
    })

    try {
      wsSub.registerModularArtifact({
        moduleId: "oa.zealot.sync-effect.v1",
        moduleClass: "calibrated_cartridge",
        weightSha256: shaSync,
        authorPubkey: author.pubkeyHex,
        mounted: true
      })
      wsSub.registerModularArtifact({
        moduleId: "oa.zealot.ws-push.v1",
        moduleClass: "calibrated_cartridge",
        weightSha256: shaWs,
        authorPubkey: author.pubkeyHex,
        mounted: true
      })

      wsSub.startPassiveRelaySubscriptions()
      expect(sentReqSubIds).toHaveLength(1)
      expect(capturedWsMessageHandler).toBeDefined()

      const syncRev = buildSignedModularRevocationEvent({
        signerPrivateKeyHex: author.privateKeyHex,
        createdAt: 1_795_303_100,
        moduleId: "oa.zealot.sync-effect.v1",
        weightSha256: shaSync,
        status: "revoked"
      })
      wsSub.ingestSignedModularRevocationEventSync(syncRev.nostrEvent)
      await Promise.resolve()
      expect(effectUnmounted).toContain(`oa.zealot.sync-effect.v1@${shaSync}`)

      const wsRev = buildSignedModularRevocationEvent({
        signerPrivateKeyHex: curator.privateKeyHex,
        createdAt: 1_795_303_110,
        moduleId: "oa.zealot.ws-push.v1",
        weightSha256: shaWs,
        status: "quarantined",
        authorityRole: "curator",
        policySlug: PSIONIC_DEFAULTS_POLICY_SLUG
      })
      capturedWsMessageHandler!({
        data: JSON.stringify(["EVENT", sentReqSubIds[0]!, wsRev.nostrEvent])
      })
      expect(
        wsSub.isModularArtifactBlocked({
          moduleId: "oa.zealot.ws-push.v1",
          weightSha256: shaWs
        })
      ).toBe(true)

      await Effect.runPromise(wsSub.drainQueuedPushEventsEffect())
      expect(wsSub.getMountedModularArtifacts()).toHaveLength(0)
      expect(effectUnmounted).toEqual([
        `oa.zealot.sync-effect.v1@${shaSync}`,
        `oa.zealot.ws-push.v1@${shaWs}`
      ])
    } finally {
      wsSub.stop()
    }
  })

  it("R3 regressions: prevents expectedTrunkSha256/expectedBpeSha256 ?? shadowing against mismatched manifest pins and rejects prototype-inherited / __proto__ ModularManifestV1 objects", async () => {
    const nostrAuthor = generateNostrKeypair()
    const tmpDir = await fsp.mkdtemp(path.join(os.tmpdir(), "oa-mm06-r3-"))

    try {
      // 1. verifyZct1BinaryCore and fetchModularArtifactEffect reject when expectedTrunkSha256 / expectedBpeSha256
      //    matches the ZCT1 binary header (HEX_TRUNK / HEX_BPE) BUT disagrees with manifest.parent_trunk_sha256 / manifest.bpe_sha256 (HEX_ALT)
      const zct1Bytes = packMinimalZct1CartridgeBlob({
        cartridgeId: "oa.zealot.pin-shadow.v1",
        parentTrunkSha256: HEX_TRUNK,
        bpeSha256: HEX_BPE,
        exposureLedgerSha256: HEX_ZLR1,
        licenseSpdx: "Apache-2.0"
      })
      const zct1WeightSha = sha256Hex(zct1Bytes)
      const zct1Btmh = computeBep52PiecesRootHex(zct1Bytes)
      const mismatchedTrunkManifest: CalibratedCartridgeManifestV1 = {
        schema: MODULAR_MANIFEST_SCHEMA_ID,
        module_id: "oa.zealot.pin-shadow.v1",
        version: "1.0.0",
        module_class: "calibrated_cartridge",
        license_spdx: "Apache-2.0",
        weight_bytes: zct1Bytes.byteLength,
        weight_sha256: zct1WeightSha,
        btmh_sha256: zct1Btmh,
        parent_trunk_sha256: HEX_ALT,
        bpe_sha256: HEX_BPE,
        exposure_ledger_sha256: HEX_ZLR1,
        teacher_fence_clean: true,
        nullspace_resid_ppb: 25,
        ece_bps: 80,
        loco_ci95_lower_bps: 150,
        restraint_spurious: 0,
        retained_drop_bps: 0,
        high_effort_ro_bps: 1_100
      }
      const mismatchedTrunkEvent = signNostrEvent(
        {
          kind: MODULAR_MANIFEST_KIND,
          created_at: 1_795_304_000,
          tags: [...buildModularKind30212Tags(mismatchedTrunkManifest)],
          content: encodeModularManifestJcs(mismatchedTrunkManifest)
        },
        nostrAuthor.privateKeyHex
      )

      let coreTrunkErr: unknown
      try {
        verifyZct1BinaryCore(zct1Bytes, {
          manifest: mismatchedTrunkManifest,
          expectedTrunkSha256: HEX_TRUNK,
          expectedBpeSha256: HEX_BPE
        })
      } catch (e) {
        coreTrunkErr = e
      }
      expect(coreTrunkErr).toBeInstanceOf(ModularManifestWireError)
      expect((coreTrunkErr as ModularManifestWireError).status).toBe("bad_trunk_pin")

      const blossomClient = HttpClient.make((req) =>
        Effect.succeed(
          HttpClientResponse.fromWeb(req, new Response(Buffer.from(zct1Bytes), { status: 200 }))
        )
      )
      let fetchTrunkErr: unknown
      try {
        await Effect.runPromise(
          fetchModularArtifactEffect({
            manifest: mismatchedTrunkManifest,
            signedKind30212Event: mismatchedTrunkEvent,
            expectedTrunkSha256: HEX_TRUNK,
            expectedBpeSha256: HEX_BPE,
            blossomUrls: [`http://127.0.0.1:19997/blobs/${zct1WeightSha}`],
            blobCacheDir: path.join(tmpDir, "cache-trunk-mismatch")
          }).pipe(Effect.provideService(HttpClient.HttpClient, blossomClient))
        )
      } catch (e) {
        fetchTrunkErr = e
      }
      expect(fetchTrunkErr).toBeInstanceOf(SwarmPluginFetchError)
      expect((fetchTrunkErr as SwarmPluginFetchError).code).toBe("trunk_pin_mismatch")

      const mismatchedBpeManifest: CalibratedCartridgeManifestV1 = {
        ...mismatchedTrunkManifest,
        parent_trunk_sha256: HEX_TRUNK,
        bpe_sha256: HEX_ALT
      }
      const mismatchedBpeEvent = signNostrEvent(
        {
          kind: MODULAR_MANIFEST_KIND,
          created_at: 1_795_304_010,
          tags: [...buildModularKind30212Tags(mismatchedBpeManifest)],
          content: encodeModularManifestJcs(mismatchedBpeManifest)
        },
        nostrAuthor.privateKeyHex
      )

      let coreBpeErr: unknown
      try {
        verifyZct1BinaryCore(zct1Bytes, {
          manifest: mismatchedBpeManifest,
          expectedTrunkSha256: HEX_TRUNK,
          expectedBpeSha256: HEX_BPE
        })
      } catch (e) {
        coreBpeErr = e
      }
      expect(coreBpeErr).toBeInstanceOf(ModularManifestWireError)
      expect((coreBpeErr as ModularManifestWireError).status).toBe("bad_bpe_pin")

      let fetchBpeErr: unknown
      try {
        await Effect.runPromise(
          fetchModularArtifactEffect({
            manifest: mismatchedBpeManifest,
            signedKind30212Event: mismatchedBpeEvent,
            expectedTrunkSha256: HEX_TRUNK,
            expectedBpeSha256: HEX_BPE,
            blossomUrls: [`http://127.0.0.1:19997/blobs/${zct1WeightSha}`],
            blobCacheDir: path.join(tmpDir, "cache-bpe-mismatch")
          }).pipe(Effect.provideService(HttpClient.HttpClient, blossomClient))
        )
      } catch (e) {
        fetchBpeErr = e
      }
      expect(fetchBpeErr).toBeInstanceOf(SwarmPluginFetchError)
      expect((fetchBpeErr as SwarmPluginFetchError).code).toBe("bpe_pin_mismatch")

      // 2. validateModularManifest and Schema.decodeUnknownSync(ModularManifestV1) reject Object.create(validManifest),
      //    partial own-key objects inheriting required keys via __proto__, and { __proto__: { evil: 1 }, ...validManifest }
      const validManifest: CalibratedCartridgeManifestV1 = {
        schema: MODULAR_MANIFEST_SCHEMA_ID,
        module_id: "oa.zealot.proto-guard.v1",
        version: "1.0.0",
        module_class: "calibrated_cartridge",
        license_spdx: "Apache-2.0",
        weight_bytes: zct1Bytes.byteLength,
        weight_sha256: sha256Hex(zct1Bytes),
        btmh_sha256: computeBep52PiecesRootHex(zct1Bytes),
        parent_trunk_sha256: HEX_TRUNK,
        bpe_sha256: HEX_BPE,
        exposure_ledger_sha256: HEX_ZLR1,
        teacher_fence_clean: true,
        nullspace_resid_ppb: 25,
        ece_bps: 80,
        loco_ci95_lower_bps: 150,
        restraint_spurious: 0,
        retained_drop_bps: 0,
        high_effort_ro_bps: 1_100
      }

      const pureInherited = Object.create(validManifest) as unknown
      const partialInherited = Object.assign(Object.create(validManifest), {
        schema: validManifest.schema,
        module_id: validManifest.module_id,
        module_class: validManifest.module_class
      }) as unknown
      const customProtoSpread = { __proto__: { evil: 1 }, ...validManifest } as unknown

      for (const candidate of [pureInherited, partialInherited, customProtoSpread]) {
        expect(() => validateModularManifest(candidate)).toThrow(ModularManifestWireError)
        expect(() => Schema.decodeUnknownSync(ModularManifestV1)(candidate)).toThrow()
      }
    } finally {
      await fsp.rm(tmpDir, { recursive: true, force: true })
    }
  })
})
