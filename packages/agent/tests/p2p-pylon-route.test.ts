import { execFileSync, type ChildProcess } from "node:child_process"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { afterEach, describe, expect, it } from "vitest"
import { deriveSandboxEd25519Identity } from "../src/p2p/transferCoordinator.ts"
import {
  fetchPylonRouteTable,
  PYLON_POOLED_PRODUCT_IDS,
  PYLON_ROUTE_ALPN,
  signPylonGossipRecord,
  startP2pAlpnServer,
  type PylonRouteTableResponse
} from "../src/p2p/client.ts"

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = path.resolve(__dirname, "../../..")

const resolveCompiledHostBinary = (): string => {
  const toolsDir = path.join(REPO_ROOT, "vendor/coax/coax/web/build/tools")
  const toolSh = path.join(REPO_ROOT, "vendor/coax/coax/web/tool.sh")
  execFileSync(toolSh, [path.join(REPO_ROOT, "apps/daemon/host.coax"), "version"], {
    cwd: REPO_ROOT,
    timeout: 90_000,
    stdio: "pipe"
  })
  let best: { readonly p: string; readonly mtimeMs: number } | null = null
  for (const name of fs.readdirSync(toolsDir)) {
    if (name.startsWith("host-") && !name.includes(".")) {
      const full = path.join(toolsDir, name)
      const st = fs.statSync(full)
      if (st.isFile() && (!best || st.mtimeMs > best.mtimeMs)) {
        best = { p: full, mtimeMs: st.mtimeMs }
      }
    }
  }
  if (!best) throw new Error("Failed to locate compiled Coax openagents-host binary")
  return best.p
}

const flipFirstHexChar = (hex: string): string => {
  const c = hex[0] ?? "0"
  const next = c === "0" ? "1" : "0"
  return `${next}${hex.slice(1)}`
}

describe("Slice 2 (#14555): Origin-Signed Gossip, Passive /openagents/pylon-route/1 Pull, @private/@tier Routing & Pooled Product IDs", () => {
  const procs: Array<ChildProcess> = []
  const tmpDirs: Array<string> = []

  afterEach(() => {
    for (const p of procs.splice(0)) {
      try {
        p.kill("SIGKILL")
      } catch {
        // ignore
      }
    }
    for (const d of tmpDirs.splice(0)) {
      try {
        fs.rmSync(d, { recursive: true, force: true })
      } catch {
        // ignore
      }
    }
  })

  it(
    "verifies origin-signed NodeRecord + CacheAffinity (rejecting tampered/expired/regressed gossip), serves passive /openagents/pylon-route/1 pull with 4 pooled products, and enforces fail-closed @private & uniform split-stage @tier routing",
    async () => {
      const hostBin = resolveCompiledHostBinary()
      const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "oa-p2p-pylon-route-"))
      tmpDirs.push(tmp)

      const nowMs = Date.now()
      const serverId = deriveSandboxEd25519Identity()
      const passiveClient = deriveSandboxEd25519Identity()

      // Peers across all 4 RFC-002 tiers & all 4 pooled compute product IDs
      const openPeer = deriveSandboxEd25519Identity()
      const hardenedPeer = deriveSandboxEd25519Identity()
      const bareMetalPeer = deriveSandboxEd25519Identity()
      const teePeer = deriveSandboxEd25519Identity()
      const tamperedPeer = deriveSandboxEd25519Identity()
      const expiredPeer = deriveSandboxEd25519Identity()

      // Split-stage pipeline peers:
      //  - pipe-mixed-tier: stage 0 = measured-bare-metal (allowlisted), stage 1 = hardened-os (allowlisted)
      //  - pipe-private-leak: stage 0 = tee-gpu (allowlisted), stage 1 = tee-gpu (NOT allowlisted)
      //  - pipe-clean-split: stage 0 = measured-bare-metal (allowlisted), stage 1 = tee-gpu (allowlisted)
      const mixStage0 = deriveSandboxEd25519Identity()
      const mixStage1 = deriveSandboxEd25519Identity()
      const leakStage0 = deriveSandboxEd25519Identity()
      const leakStage1 = deriveSandboxEd25519Identity()
      const cleanStage0 = deriveSandboxEd25519Identity()
      const cleanStage1 = deriveSandboxEd25519Identity()

      // 1. Sign real origin-signed NodeRecords & CacheAffinity via compiled Coax daemon
      const openRec = await signPylonGossipRecord({
        hostBin,
        cwd: tmp,
        kind: "node-record",
        keySeedHex: openPeer.seedHex,
        seq: 2,
        issuedAtMs: nowMs,
        ttlMs: 120_000,
        hopRttMs: 15,
        model: "qwen4-35b",
        tier: "open",
        products: [
          "psionic.cluster.inference.pooled.remote_whole_request",
          "psionic.cluster.inference.pooled.replicated"
        ]
      })
      // Unsigned hop-local RTT updated by relay MUST preserve origin Ed25519 signature!
      const openRecRelayedRtt = { ...openRec, hopRttMs: 47 }

      // Sequence regression from openPeer (seq 1 <= seq 2) MUST be rejected fail-closed!
      const openRecRegressed = await signPylonGossipRecord({
        hostBin,
        cwd: tmp,
        kind: "node-record",
        keySeedHex: openPeer.seedHex,
        seq: 1,
        issuedAtMs: nowMs,
        ttlMs: 120_000,
        hopRttMs: 5,
        model: "qwen4-35b",
        tier: "tee-gpu",
        products: ["psionic.cluster.inference.pooled.remote_whole_request"]
      })

      const hardenedRec = await signPylonGossipRecord({
        hostBin,
        cwd: tmp,
        kind: "node-record",
        keySeedHex: hardenedPeer.seedHex,
        seq: 1,
        issuedAtMs: nowMs,
        ttlMs: 120_000,
        hopRttMs: 22,
        model: "qwen4-35b",
        tier: "hardened-os",
        products: ["psionic.cluster.inference.pooled.replicated"]
      })

      const bareMetalRec = await signPylonGossipRecord({
        hostBin,
        cwd: tmp,
        kind: "node-record",
        keySeedHex: bareMetalPeer.seedHex,
        seq: 3,
        issuedAtMs: nowMs,
        ttlMs: 120_000,
        hopRttMs: 19,
        model: "qwen4-35b",
        tier: "measured-bare-metal",
        products: [
          "psionic.cluster.inference.pooled.remote_whole_request",
          "psionic.cluster.inference.pooled.sparse_expert"
        ]
      })

      const teeRec = await signPylonGossipRecord({
        hostBin,
        cwd: tmp,
        kind: "node-record",
        keySeedHex: teePeer.seedHex,
        seq: 1,
        issuedAtMs: nowMs,
        ttlMs: 120_000,
        hopRttMs: 31,
        model: "qwen4-35b",
        tier: "tee-gpu",
        products: [...PYLON_POOLED_PRODUCT_IDS]
      })

      // Tampered relayed NodeRecord (1-bit flipped inside signed recordBytesHex)
      const tamperedOrig = await signPylonGossipRecord({
        hostBin,
        cwd: tmp,
        kind: "node-record",
        keySeedHex: tamperedPeer.seedHex,
        seq: 1,
        issuedAtMs: nowMs,
        ttlMs: 120_000,
        hopRttMs: 8,
        model: "qwen4-35b",
        tier: "tee-gpu",
        products: ["psionic.cluster.inference.pooled.remote_whole_request"]
      })
      const tamperedRelayed = {
        ...tamperedOrig,
        recordBytesHex: flipFirstHexChar(tamperedOrig.recordBytesHex)
      }

      // Expired NodeRecord (issued 10 minutes ago, ttl 60s)
      const expiredRec = await signPylonGossipRecord({
        hostBin,
        cwd: tmp,
        kind: "node-record",
        keySeedHex: expiredPeer.seedHex,
        seq: 1,
        issuedAtMs: nowMs - 600_000,
        ttlMs: 60_000,
        hopRttMs: 10,
        model: "qwen4-35b",
        tier: "tee-gpu",
        products: ["psionic.cluster.inference.pooled.remote_whole_request"]
      })

      // Split-stage pipelines
      const mix0Rec = await signPylonGossipRecord({
        hostBin,
        cwd: tmp,
        kind: "node-record",
        keySeedHex: mixStage0.seedHex,
        seq: 1,
        issuedAtMs: nowMs,
        ttlMs: 120_000,
        hopRttMs: 9,
        model: "qwen4-35b",
        tier: "measured-bare-metal",
        products: ["psionic.cluster.inference.pooled.dense_split"],
        pipelineId: "pipe-mixed-tier",
        stageIndex: 0,
        stageCount: 2
      })
      const mix1Rec = await signPylonGossipRecord({
        hostBin,
        cwd: tmp,
        kind: "node-record",
        keySeedHex: mixStage1.seedHex,
        seq: 1,
        issuedAtMs: nowMs,
        ttlMs: 120_000,
        hopRttMs: 11,
        model: "qwen4-35b",
        tier: "hardened-os",
        products: ["psionic.cluster.inference.pooled.dense_split"],
        pipelineId: "pipe-mixed-tier",
        stageIndex: 1,
        stageCount: 2
      })

      const leak0Rec = await signPylonGossipRecord({
        hostBin,
        cwd: tmp,
        kind: "node-record",
        keySeedHex: leakStage0.seedHex,
        seq: 1,
        issuedAtMs: nowMs,
        ttlMs: 120_000,
        hopRttMs: 8,
        model: "qwen4-35b",
        tier: "tee-gpu",
        products: ["psionic.cluster.inference.pooled.sparse_expert"],
        pipelineId: "pipe-private-leak",
        stageIndex: 0,
        stageCount: 2
      })
      const leak1Rec = await signPylonGossipRecord({
        hostBin,
        cwd: tmp,
        kind: "node-record",
        keySeedHex: leakStage1.seedHex,
        seq: 1,
        issuedAtMs: nowMs,
        ttlMs: 120_000,
        hopRttMs: 12,
        model: "qwen4-35b",
        tier: "tee-gpu",
        products: ["psionic.cluster.inference.pooled.sparse_expert"],
        pipelineId: "pipe-private-leak",
        stageIndex: 1,
        stageCount: 2
      })

      const clean0Rec = await signPylonGossipRecord({
        hostBin,
        cwd: tmp,
        kind: "node-record",
        keySeedHex: cleanStage0.seedHex,
        seq: 1,
        issuedAtMs: nowMs,
        ttlMs: 120_000,
        hopRttMs: 7,
        model: "qwen4-35b",
        tier: "measured-bare-metal",
        products: ["psionic.cluster.inference.pooled.dense_split"],
        pipelineId: "pipe-clean-split",
        stageIndex: 0,
        stageCount: 2
      })
      const clean1Rec = await signPylonGossipRecord({
        hostBin,
        cwd: tmp,
        kind: "node-record",
        keySeedHex: cleanStage1.seedHex,
        seq: 1,
        issuedAtMs: nowMs,
        ttlMs: 120_000,
        hopRttMs: 10,
        model: "qwen4-35b",
        tier: "tee-gpu",
        products: ["psionic.cluster.inference.pooled.dense_split"],
        pipelineId: "pipe-clean-split",
        stageIndex: 1,
        stageCount: 2
      })

      // Origin-signed CacheAffinity (valid + tampered)
      const validAffinity = await signPylonGossipRecord({
        hostBin,
        cwd: tmp,
        kind: "cache-affinity",
        keySeedHex: bareMetalPeer.seedHex,
        seq: 1,
        issuedAtMs: nowMs,
        ttlMs: 120_000,
        hopRttMs: 28,
        model: "qwen4-35b",
        saltHex: "1122334455667788",
        prefixHashHex: "bb".repeat(32)
      })
      const tamperedAffinityOrig = await signPylonGossipRecord({
        hostBin,
        cwd: tmp,
        kind: "cache-affinity",
        keySeedHex: teePeer.seedHex,
        seq: 1,
        issuedAtMs: nowMs,
        ttlMs: 120_000,
        hopRttMs: 14,
        model: "qwen4-35b",
        saltHex: "8877665544332211",
        prefixHashHex: "cc".repeat(32)
      })
      const tamperedAffinity = {
        ...tamperedAffinityOrig,
        sigHex: flipFirstHexChar(tamperedAffinityOrig.sigHex)
      }

      const gossipFile = path.join(tmp, "gossip-snapshot.json")
      fs.writeFileSync(
        gossipFile,
        JSON.stringify({
          nodeRecords: [
            openRecRelayedRtt,
            openRecRegressed,
            hardenedRec,
            bareMetalRec,
            teeRec,
            tamperedRelayed,
            expiredRec,
            mix0Rec,
            mix1Rec,
            leak0Rec,
            leak1Rec,
            clean0Rec,
            clean1Rec
          ],
          cacheAffinities: [validAffinity, tamperedAffinity]
        }),
        "utf8"
      )

      // 2. Start real compiled `openagents-host p2p serve` process with --gossip-file
      const addrFile = path.join(tmp, "pylon-route-srv.addr.json")
      const srv = await startP2pAlpnServer({
        hostBin,
        cwd: tmp,
        keySeedHex: serverId.seedHex,
        addrFile,
        gossipFile,
        maxReqs: 6,
        timeoutSeconds: 30
      })
      procs.push(srv.proc)

      // 3. Passive client pulls verified route snapshot over /openagents/pylon-route/1 with 0 gossip sent!
      const pullAll = await fetchPylonRouteTable({
        hostBin,
        cwd: tmp,
        peerAddrFile: addrFile,
        keySeedHex: passiveClient.seedHex,
        selector: "qwen4-35b"
      })
      expect(pullAll.exitCode).toBe(0)
      expect(pullAll.json).not.toBeNull()
      const allRoutes = pullAll.json!
      expect(allRoutes.ok).toBe(true)
      expect(allRoutes.alpn).toBe(PYLON_ROUTE_ALPN)
      expect(allRoutes.passivePull).toBe(true)
      expect(allRoutes.gossipFramesSentByClient).toBe(0)
      // 4 invalid gossip entries dropped fail-closed: regressed seq, tampered NodeRecord, expired NodeRecord, tampered CacheAffinity
      expect(allRoutes.rejectedGossipCount).toBe(4)
      expect(allRoutes.verifiedAffinitiesCount).toBe(1)
      expect(allRoutes.canonicalProductIds).toEqual([...PYLON_POOLED_PRODUCT_IDS])

      const allIds = allRoutes.verifiedPeers.map((p) => p.endpointIdHex)
      expect(allIds).toContain(openPeer.endpointIdHex)
      expect(allIds).toContain(hardenedPeer.endpointIdHex)
      expect(allIds).toContain(bareMetalPeer.endpointIdHex)
      expect(allIds).toContain(teePeer.endpointIdHex)
      expect(allIds).not.toContain(tamperedPeer.endpointIdHex)
      expect(allIds).not.toContain(expiredPeer.endpointIdHex)

      // Unsigned hopRttMs update preserved on openPeer without invalidating signature
      const openEntry = allRoutes.verifiedPeers.find((p) => p.endpointIdHex === openPeer.endpointIdHex)!
      expect(openEntry.hopRttMs).toBe(47)
      expect(openEntry.tier).toBe("open") // regressed tee-gpu seq=1 was rejected!

      // Verified CacheAffinity attached to bareMetalPeer
      const bmEntry = allRoutes.verifiedPeers.find((p) => p.endpointIdHex === bareMetalPeer.endpointIdHex)!
      expect(bmEntry.cacheAffinities).toHaveLength(1)
      expect(bmEntry.cacheAffinities[0]!.prefixHashHex).toBe("bb".repeat(32))

      // Every one of the 4 canonical pooled product IDs is advertised across verified peers
      const advertisedProducts = new Set(allRoutes.verifiedPeers.flatMap((p) => p.productIds))
      for (const prod of PYLON_POOLED_PRODUCT_IDS) {
        expect(advertisedProducts.has(prod)).toBe(true)
      }

      // 4. @tier:measured-bare-metal refuses open, hardened-os, AND mixed-tier split pipeline (pipe-mixed-tier)!
      const tierPull = await fetchPylonRouteTable({
        hostBin,
        cwd: tmp,
        peerAddrFile: addrFile,
        keySeedHex: passiveClient.seedHex,
        selector: "qwen4-35b@tier:measured-bare-metal"
      })
      expect(tierPull.exitCode).toBe(0)
      const tierRoutes = tierPull.json!
      expect(tierRoutes.ok).toBe(true)
      expect(tierRoutes.minTier).toBe("measured-bare-metal")
      const tierAdmittedIds = tierRoutes.verifiedPeers.map((p) => p.endpointIdHex)
      expect(tierAdmittedIds).toContain(bareMetalPeer.endpointIdHex)
      expect(tierAdmittedIds).toContain(teePeer.endpointIdHex)
      expect(tierAdmittedIds).toContain(cleanStage0.endpointIdHex)
      expect(tierAdmittedIds).toContain(cleanStage1.endpointIdHex)
      // Under-tiered peers and mixed-tier split (stage0=bare-metal, stage1=hardened-os) MUST be refused!
      expect(tierAdmittedIds).not.toContain(openPeer.endpointIdHex)
      expect(tierAdmittedIds).not.toContain(hardenedPeer.endpointIdHex)
      expect(tierAdmittedIds).not.toContain(mixStage0.endpointIdHex)
      expect(tierAdmittedIds).not.toContain(mixStage1.endpointIdHex)
      const mixRefusals = tierRoutes.refusedPeers.filter((r) => r.pipelineId === "pipe-mixed-tier")
      expect(mixRefusals.length).toBe(2)
      expect(mixRefusals.every((r) => r.refusalCode === "REFUSE_TIER_MISMATCH")).toBe(true)

      // 5. @private with non-transitive [private] allowlist refuses unlisted whole-request AND pipe-private-leak!
      const privateAllowlist = [
        bareMetalPeer.endpointIdHex,
        leakStage0.endpointIdHex, // stage 0 allowlisted, stage 1 NOT allowlisted -> ENTIRE pipeline refused!
        cleanStage0.endpointIdHex,
        cleanStage1.endpointIdHex
      ]
      const privPull = await fetchPylonRouteTable({
        hostBin,
        cwd: tmp,
        peerAddrFile: addrFile,
        keySeedHex: passiveClient.seedHex,
        selector: "qwen4-35b@private@tier:measured-bare-metal",
        privateNodes: privateAllowlist
      })
      expect(privPull.exitCode).toBe(0)
      const privRoutes = privPull.json!
      expect(privRoutes.ok).toBe(true)
      expect(privRoutes.isPrivate).toBe(true)
      const privAdmitted = privRoutes.verifiedPeers.map((p) => p.endpointIdHex)
      expect(privAdmitted).toEqual([
        bareMetalPeer.endpointIdHex,
        cleanStage0.endpointIdHex,
        cleanStage1.endpointIdHex
      ])
      // pipe-private-leak MUST be refused with REFUSE_PRIVATE_SCOPE (non-transitive allowlist!)
      const leakRefusals = privRoutes.refusedPeers.filter((r) => r.pipelineId === "pipe-private-leak")
      expect(leakRefusals.length).toBe(2)
      expect(leakRefusals.every((r) => r.refusalCode === "REFUSE_PRIVATE_SCOPE")).toBe(true)

      // 6. @incognito with empty allowlist fails closed with REFUSE_PRIVATE_SCOPE (never falls back to public!)
      const incognitoEmpty = await fetchPylonRouteTable({
        hostBin,
        cwd: tmp,
        peerAddrFile: addrFile,
        keySeedHex: passiveClient.seedHex,
        selector: "qwen4-35b@incognito",
        privateNodes: []
      })
      expect(incognitoEmpty.exitCode).toBe(0)
      expect(incognitoEmpty.json?.ok).toBe(false)
      expect(incognitoEmpty.json?.refusalCode).toBe("REFUSE_PRIVATE_SCOPE")
      expect(incognitoEmpty.json?.verifiedPeers).toHaveLength(0)

      // 7. Product filter (`dense_split`) returns only dense_split peers
      const densePull = await fetchPylonRouteTable({
        hostBin,
        cwd: tmp,
        peerAddrFile: addrFile,
        keySeedHex: passiveClient.seedHex,
        selector: "qwen4-35b",
        minTier: "measured-bare-metal",
        productId: "psionic.cluster.inference.pooled.dense_split"
      })
      expect(densePull.exitCode).toBe(0)
      expect(densePull.json?.ok).toBe(true)
      expect(densePull.json?.verifiedPeers.every((p) => p.productIds.includes("psionic.cluster.inference.pooled.dense_split"))).toBe(true)
      expect(densePull.json?.verifiedPeers.map((p) => p.endpointIdHex)).toContain(cleanStage0.endpointIdHex)
      expect(densePull.json?.verifiedPeers.map((p) => p.endpointIdHex)).not.toContain(bareMetalPeer.endpointIdHex)

      // 8. Invalid selector fails closed with REFUSE_INVALID_SELECTOR
      const badSel = await fetchPylonRouteTable({
        hostBin,
        cwd: tmp,
        peerAddrFile: addrFile,
        keySeedHex: passiveClient.seedHex,
        selector: "qwen4-35b@tier:not-a-tier"
      })
      expect(badSel.exitCode).toBe(0)
      expect(badSel.json?.ok).toBe(false)
      expect(badSel.json?.refusalCode).toBe("REFUSE_INVALID_SELECTOR")
      expect(badSel.json?.verifiedPeers).toHaveLength(0)

      const done = await srv.waitDone()
      expect(done.exitCode).toBe(0)

      // 9. CLI `openagents-host p2p routes --json --gossip-file ...` exposes all 4 canonical pooled product IDs
      const cliOut = execFileSync(
        hostBin,
        ["p2p", "routes", "--json", "--gossip-file", gossipFile, "--selector", "qwen4-35b"],
        { cwd: tmp, timeout: 15_000, encoding: "utf8" }
      )
      const cliJson = JSON.parse(cliOut.trim()) as PylonRouteTableResponse
      expect(cliJson.ok).toBe(true)
      expect(cliJson.canonicalProductIds).toEqual([...PYLON_POOLED_PRODUCT_IDS])
      expect(cliJson.rejectedGossipCount).toBe(4)
    },
    90_000
  )
})
