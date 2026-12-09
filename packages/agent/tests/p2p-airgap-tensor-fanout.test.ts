import { execFileSync, type ChildProcess } from "node:child_process"
import crypto from "node:crypto"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { Effect } from "effect"
import { afterEach, describe, expect, it } from "vitest"
import { deriveSandboxEd25519Identity } from "../src/p2p/transferCoordinator.ts"
import {
  callP2pAlpnEffect,
  runAirgapTensorSync,
  signModelManifest,
  startAirgapSyncAndServeNode,
  startAirgapTensorSeedNode,
  startP2pAlpnServer,
  type AirgapAllowlistV1,
  type HostCtlAlpnResponse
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

const sha256File = (p: string): string =>
  crypto.createHash("sha256").update(fs.readFileSync(p)).digest("hex")

const buildGgufStr = (s: string): Buffer => {
  const b = Buffer.from(s, "utf8")
  const hdr = Buffer.alloc(8)
  hdr.writeBigUInt64LE(BigInt(b.length), 0)
  return Buffer.concat([hdr, b])
}

const buildGgufKvStr = (k: string, v: string): Buffer => {
  const t = Buffer.alloc(4)
  t.writeUInt32LE(8, 0) // GGUF_TYPE_STRING
  return Buffer.concat([buildGgufStr(k), t, buildGgufStr(v)])
}

const buildGgufKvU32 = (k: string, v: number): Buffer => {
  const t = Buffer.alloc(8)
  t.writeUInt32LE(4, 0) // GGUF_TYPE_UINT32
  t.writeUInt32LE(v >>> 0, 4)
  return Buffer.concat([buildGgufStr(k), t])
}

// Builds a spec-compliant multi-tensor GGUF v3 binary (32-byte alignment, F32 tensors).
const buildTestGgufV3 = (
  checkpointVersion: string,
  tensors: ReadonlyArray<{ readonly name: string; readonly dims: readonly [number, number]; readonly data: Buffer }>
): Buffer => {
  const alignment = 32
  const kvs = [
    buildGgufKvStr("general.architecture", "llama"),
    buildGgufKvU32("general.alignment", alignment),
    buildGgufKvStr("checkpoint.version", checkpointVersion)
  ]
  const preamble = Buffer.alloc(4 + 4 + 8 + 8)
  preamble.write("GGUF", 0, "ascii")
  preamble.writeUInt32LE(3, 4)
  preamble.writeBigUInt64LE(BigInt(tensors.length), 8)
  preamble.writeBigUInt64LE(BigInt(kvs.length), 16)

  let relOffset = 0
  const tensorInfos: Array<Buffer> = []
  const dataParts: Array<Buffer> = []
  for (const t of tensors) {
    const expectedBytes = t.dims[0] * t.dims[1] * 4
    if (t.data.length !== expectedBytes) {
      throw new Error(`Tensor ${t.name} size ${t.data.length} != ${expectedBytes}`)
    }
    const meta = Buffer.alloc(4 + 8 + 8 + 4 + 8)
    meta.writeUInt32LE(2, 0) // rank = 2
    meta.writeBigUInt64LE(BigInt(t.dims[0]), 4)
    meta.writeBigUInt64LE(BigInt(t.dims[1]), 12)
    meta.writeUInt32LE(0, 20) // GGML_TYPE_F32
    meta.writeBigUInt64LE(BigInt(relOffset), 24)
    tensorInfos.push(Buffer.concat([buildGgufStr(t.name), meta]))
    dataParts.push(t.data)
    relOffset += t.data.length
    const rem = relOffset % alignment
    if (rem !== 0) {
      const pad = alignment - rem
      dataParts.push(Buffer.alloc(pad))
      relOffset += pad
    }
  }

  const headerRaw = Buffer.concat([preamble, ...kvs, ...tensorInfos])
  const padRem = headerRaw.length % alignment
  const headerPad = padRem === 0 ? Buffer.alloc(0) : Buffer.alloc(alignment - padRem)
  return Buffer.concat([headerRaw, headerPad, ...dataParts])
}

const makeTensorBytes = (seed: number, byteLen: number): Buffer => {
  const buf = Buffer.alloc(byteLen)
  for (let i = 0; i < byteLen; i++) {
    buf[i] = (seed * 31 + i * 17 + (i >> 8) * 13) & 0xff
  }
  return buf
}

describe("Issue #14624: Air-Gapped LAN-First Multi-Node Tensor-Delta Fanout Over @coax/p2p", () => {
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
    "fans out a 2-tensor GGUF v1->v2 delta across 3 air-gapped openagents-host LAN nodes with local splicing, sibling sharing, zero WAN egress, and fail-closed security refusals",
    async () => {
      const hostBin = resolveCompiledHostBinary()
      const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "oa-airgap-3node-"))
      tmpDirs.push(tmp)

      const node0Dir = path.join(tmp, "node0")
      const node1Dir = path.join(tmp, "node1")
      const node2Dir = path.join(tmp, "node2")
      const node3Dir = path.join(tmp, "node3-unlisted")
      const nodeTamperDir = path.join(tmp, "node-tamper")
      for (const d of [node0Dir, node1Dir, node2Dir, node3Dir, nodeTamperDir]) {
        fs.mkdirSync(d, { recursive: true })
      }

      const orgSigner = deriveSandboxEd25519Identity()
      const wrongSigner = deriveSandboxEd25519Identity()
      const node0Id = deriveSandboxEd25519Identity()
      const node1Id = deriveSandboxEd25519Identity()
      const node2Id = deriveSandboxEd25519Identity()
      const unlistedId = deriveSandboxEd25519Identity()

      // Build real 6-tensor GGUF v3 checkpoint v1 (each tensor 64x96 F32 = 24,576 B = 2 BEP-52 16 KiB blocks)
      const tensorBytes = 64 * 96 * 4 // 24,576 bytes per tensor (147,456 B weights total)
      const tensorNames = [
        "blk.0.attn.weight",
        "blk.1.ffn.weight",
        "blk.2.attn.weight",
        "blk.3.ffn.weight",
        "blk.4.attn.weight",
        "blk.5.ffn.weight"
      ] as const
      const v1Tensors = tensorNames.map((name, idx) => ({
        name,
        dims: [64, 96] as const,
        data: makeTensorBytes(idx + 1, tensorBytes)
      }))
      // Mutate exactly 2 tensors (indices 2 and 5) + bump metadata to simulate nightly retrain v2!
      const v2Tensors = v1Tensors.map((t, idx) =>
        idx === 2 || idx === 5
          ? { ...t, data: makeTensorBytes(100 + idx, tensorBytes) }
          : t
      )

      const v1Buf = buildTestGgufV3("nightly-v1", v1Tensors)
      const v2Buf = buildTestGgufV3("nightly-v2", v2Tensors)
      const v1Path = path.join(tmp, "v1.gguf")
      const v2Path = path.join(node0Dir, "model.gguf")
      fs.writeFileSync(v1Path, v1Buf)
      fs.writeFileSync(v2Path, v2Buf)
      const v1Sha = sha256File(v1Path)
      const v2Sha = sha256File(v2Path)
      expect(v2Sha).not.toBe(v1Sha)

      // Seed nodes 1, 2, 3, and tamper-test node with v1 checkpoint
      for (const d of [node1Dir, node2Dir, node3Dir, nodeTamperDir]) {
        fs.copyFileSync(v1Path, path.join(d, "model.gguf"))
      }

      // Sign v1 & v2 canonical `psionic-tensor-manifest-v1` (.psig) with orgSigner Ed25519 key
      const v1Psig = path.join(tmp, "v1.psig")
      const v2Psig = path.join(node0Dir, "v2.psig")
      const sig1 = await signModelManifest({
        hostBin,
        cwd: tmp,
        inFile: v1Path,
        keySeedHex: orgSigner.seedHex,
        outFile: v1Psig
      })
      const sig2 = await signModelManifest({
        hostBin,
        cwd: tmp,
        inFile: v2Path,
        keySeedHex: orgSigner.seedHex,
        outFile: v2Psig
      })
      expect(sig1.ok && sig2.ok).toBe(true)
      expect(sig2.tensors).toBe(6)
      expect(sig2.signerPubkeyHex).toBe(orgSigner.endpointIdHex)

      // Static @private allowlist containing ONLY nodes 0, 1, and 2 (excluding unlistedId!)
      const allowlist: AirgapAllowlistV1 = {
        schema: "openagents.p2p.airgap-allowlist.v1",
        version: 1,
        airgapped: true,
        allowLsd: false,
        signerPubkeyHex: orgSigner.endpointIdHex,
        peers: [
          { endpointIdHex: node0Id.endpointIdHex, role: "publisher" },
          { endpointIdHex: node1Id.endpointIdHex, role: "sibling" },
          { endpointIdHex: node2Id.endpointIdHex, role: "sibling" }
        ]
      }
      const allowlistFile = path.join(tmp, "peers.json")
      fs.writeFileSync(allowlistFile, JSON.stringify(allowlist, null, 2))

      // 1. Start Node 0 (Publisher) in `--airgapped` mode holding signed GGUF v2
      const node0Addr = path.join(tmp, "node0.addr.json")
      const node0 = await startAirgapTensorSeedNode({
        hostBin,
        cwd: tmp,
        keySeedHex: node0Id.seedHex,
        allowlistFile,
        signerPubkeyHex: orgSigner.endpointIdHex,
        manifestFile: v2Psig,
        modelDir: node0Dir,
        addrFile: node0Addr,
        timeoutSeconds: 30
      })
      procs.push(node0.proc)
      expect(node0.addr.endpointIdHex).toBe(node0Id.endpointIdHex)

      // 2. Sync Node 1 (holding v1) from Node 0 AND keep Node 1 serving its updated v2 bitfield as a LAN sibling!
      const node1Addr = path.join(tmp, "node1.addr.json")
      const node1Reload = path.join(node1Dir, "reload.json")
      const node1 = await startAirgapSyncAndServeNode({
        hostBin,
        cwd: tmp,
        keySeedHex: node1Id.seedHex,
        allowlistFile,
        signerPubkeyHex: orgSigner.endpointIdHex,
        manifestFile: v2Psig,
        modelDir: node1Dir,
        peers: [node0Addr],
        addrFile: node1Addr,
        serveAfterSeconds: 20,
        reloadSignalFile: node1Reload
      })
      procs.push(node1.proc)

      expect(node1.report.ok).toBe(true)
      expect(node1.report.airgapped).toBe(true)
      expect(node1.report.alpn).toBe("/openagents/psionic-blob/1")
      expect(node1.report.externalEgressCalls).toBe(0)
      expect(node1.report.totalTensors).toBe(6)
      expect(node1.report.unchangedTensors).toBe(4)
      expect(node1.report.syncedTensors).toBe(2)
      expect(node1.report.bytesSavedLocally).toBe(4 * tensorBytes)
      expect(node1.report.lanBytesTransferred).toBeLessThan(Math.floor(v2Buf.length * 0.45))
      expect(node1.report.reloaded).toBe(true)
      expect(fs.existsSync(node1Reload)).toBe(true)
      expect(sha256File(path.join(node1Dir, "model.gguf"))).toBe(v2Sha)

      // 3. Sync Node 2 (holding v1) against BOTH Node 0 (publisher) AND Node 1 (sibling) -> verifies sibling peer sharing!
      const node2Reload = path.join(node2Dir, "reload.json")
      const node2Res = await runAirgapTensorSync({
        hostBin,
        cwd: tmp,
        keySeedHex: node2Id.seedHex,
        airgapped: true,
        allowlistFile,
        signerPubkeyHex: orgSigner.endpointIdHex,
        manifestFile: v2Psig,
        modelDir: node2Dir,
        peers: [node0Addr, node1Addr],
        reloadSignalFile: node2Reload
      })
      expect(node2Res.exitCode).toBe(0)
      expect(node2Res.report?.ok).toBe(true)
      expect(node2Res.report?.airgapped).toBe(true)
      expect(node2Res.report?.externalEgressCalls).toBe(0)
      expect(node2Res.report?.totalTensors).toBe(6)
      expect(node2Res.report?.unchangedTensors).toBe(4)
      expect(node2Res.report?.syncedTensors).toBe(2)
      expect(node2Res.report?.peersQueried).toBe(2)
      expect(node2Res.report?.siblingTensorsFetched).toBe(1)
      expect(node2Res.report?.publisherTensorsFetched).toBe(1)
      expect(node2Res.report?.bytesSavedLocally).toBe(4 * tensorBytes)
      expect(node2Res.report?.lanBytesTransferred).toBeLessThan(Math.floor(v2Buf.length * 0.45))
      expect(node2Res.report?.reloaded).toBe(true)
      expect(fs.existsSync(node2Reload)).toBe(true)
      // Bit-for-bit identical v2 reconstruction on Node 2!
      expect(sha256File(path.join(node2Dir, "model.gguf"))).toBe(v2Sha)

      // 3b. Verify `openagents pylon sync-model` CLI wrapper end-to-end (human summary + bit-identical v2)
      const cliBin = path.join(REPO_ROOT, "apps/cli/build/openagents")
      if (!fs.existsSync(cliBin)) {
        execFileSync(path.join(REPO_ROOT, "apps/cli/build.sh"), ["--cli"], {
          cwd: REPO_ROOT,
          timeout: 120_000,
          stdio: "pipe"
        })
      }
      const cliSyncDir = path.join(tmp, "node-cli-wrapper")
      fs.mkdirSync(cliSyncDir, { recursive: true })
      fs.copyFileSync(v1Path, path.join(cliSyncDir, "model.gguf"))
      const cliOut = execFileSync(
        cliBin,
        [
          "pylon",
          "sync-model",
          "--host-bin",
          hostBin,
          "--airgapped",
          "--key-seed-hex",
          node2Id.seedHex,
          "--allowlist",
          allowlistFile,
          "--signer-pubkey",
          orgSigner.endpointIdHex,
          "--manifest",
          v2Psig,
          "--model-dir",
          cliSyncDir,
          "--peers",
          `${node0Addr},${node1Addr}`
        ],
        { cwd: tmp, timeout: 30_000, encoding: "utf8" }
      )
      expect(cliOut).toContain("pylon sync-model: ok")
      expect(cliOut).toContain("2 synced, 4 unchanged (6 total)")
      expect(cliOut).toContain("saved locally: 98304 B")
      expect(cliOut).toContain("publisher: 1 tensors, siblings: 1 tensors")
      expect(sha256File(path.join(cliSyncDir, "model.gguf"))).toBe(v2Sha)

      // 4(a). Fail-closed refusal on unlisted peer EndpointId!
      const unlistedRes = await runAirgapTensorSync({
        hostBin,
        cwd: tmp,
        keySeedHex: unlistedId.seedHex,
        airgapped: true,
        allowlistFile,
        signerPubkeyHex: orgSigner.endpointIdHex,
        manifestFile: v2Psig,
        modelDir: node3Dir,
        peers: [node0Addr]
      })
      expect(unlistedRes.exitCode).not.toBe(0)
      expect(unlistedRes.report?.ok).toBe(false)
      expect(unlistedRes.report?.refusalCode).toBe("REFUSE_UNLISTED_PEER")
      expect(sha256File(path.join(node3Dir, "model.gguf"))).toBe(v1Sha)

      // 4(b). Fail-closed refusal on invalid manifest signature & wrong pinned signer pubkey!
      const rawPsig = fs.readFileSync(v2Psig, "utf8")
      const sigIdx = rawPsig.lastIndexOf(" ") + 1
      const flippedChar = rawPsig[sigIdx] === "a" ? "b" : "a"
      const tamperedPsig = path.join(tmp, "v2-bad-sig.psig")
      fs.writeFileSync(tamperedPsig, `${rawPsig.slice(0, sigIdx)}${flippedChar}${rawPsig.slice(sigIdx + 1)}`)

      const badSigRes = await runAirgapTensorSync({
        hostBin,
        cwd: tmp,
        keySeedHex: node2Id.seedHex,
        airgapped: true,
        allowlistFile,
        signerPubkeyHex: orgSigner.endpointIdHex,
        manifestFile: tamperedPsig,
        modelDir: node3Dir,
        peers: [node0Addr]
      })
      expect(badSigRes.exitCode).not.toBe(0)
      expect(badSigRes.report?.refusalCode).toBe("REFUSE_BAD_MANIFEST_SIG")
      expect(sha256File(path.join(node3Dir, "model.gguf"))).toBe(v1Sha)

      const wrongSignerRes = await runAirgapTensorSync({
        hostBin,
        cwd: tmp,
        keySeedHex: node2Id.seedHex,
        airgapped: true,
        allowlistFile,
        signerPubkeyHex: wrongSigner.endpointIdHex,
        manifestFile: v2Psig,
        modelDir: node3Dir,
        peers: [node0Addr]
      })
      expect(wrongSignerRes.exitCode).not.toBe(0)
      expect(wrongSignerRes.report?.refusalCode).toBe("REFUSE_BAD_SIGNER_PUBKEY")
      expect(sha256File(path.join(node3Dir, "model.gguf"))).toBe(v1Sha)

      // 4(c). Fail-closed refusal on single-byte tampered tensor chunk BEFORE commit!
      const tamperAddr = path.join(tmp, "tamper-seed.addr.json")
      const tamperSeed = await startAirgapTensorSeedNode({
        hostBin,
        cwd: tmp,
        keySeedHex: node0Id.seedHex,
        allowlistFile,
        signerPubkeyHex: orgSigner.endpointIdHex,
        manifestFile: v2Psig,
        modelDir: node0Dir,
        addrFile: tamperAddr,
        tamperTensor: 2, // Flip 1 bit in changed tensor #2 before sending BEP-52 chunk 0!
        timeoutSeconds: 15
      })
      procs.push(tamperSeed.proc)

      const tamperRes = await runAirgapTensorSync({
        hostBin,
        cwd: tmp,
        keySeedHex: node2Id.seedHex,
        airgapped: true,
        allowlistFile,
        signerPubkeyHex: orgSigner.endpointIdHex,
        manifestFile: v2Psig,
        modelDir: nodeTamperDir,
        peers: [tamperAddr]
      })
      expect(tamperRes.exitCode).not.toBe(0)
      expect(tamperRes.report?.ok).toBe(false)
      expect(tamperRes.report?.refusalCode).toBe("REFUSE_CHUNK_INTEGRITY")
      // Local v1 checkpoint MUST remain completely untouched!
      expect(sha256File(path.join(nodeTamperDir, "model.gguf"))).toBe(v1Sha)

      // Clean shutdown of seed nodes
      node0.kill()
      node1.kill()
      tamperSeed.kill()
    },
    60_000
  )

  it("enforces fail-closed #authority --airgapped egress, non-LAN IP, signer pubkey, and unlisted peer refusals", async () => {
    const hostBin = resolveCompiledHostBinary()
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "oa-airgap-fanout-"))
    tmpDirs.push(tmp)

    const signer = deriveSandboxEd25519Identity()
    const peerA = deriveSandboxEd25519Identity()
    const peerB = deriveSandboxEd25519Identity()
    const unlistedPeer = deriveSandboxEd25519Identity()

    const allowlist: AirgapAllowlistV1 = {
      schema: "openagents.p2p.airgap-allowlist.v1",
      version: 1,
      airgapped: true,
      allowLsd: false,
      signerPubkeyHex: signer.endpointIdHex,
      peers: [
        { endpointIdHex: peerA.endpointIdHex, ip: "127.0.0.1", port: 41001, role: "publisher" },
        { endpointIdHex: peerB.endpointIdHex, ip: "127.0.0.1", port: 41002, role: "sibling" }
      ]
    }
    const allowlistFile = path.join(tmp, "peers.json")
    fs.writeFileSync(allowlistFile, JSON.stringify(allowlist, null, 2))

    // (d) Attempted external tracker / Nostr relay / HTTP-HF / external relay egress in --airgapped fails closed
    for (const [flag, value, wantCode] of [
      ["--tracker", "udp://tracker.opentrackr.org:1337", "REFUSE_EXTERNAL_EGRESS"],
      ["--nostr-relay", "wss://relay.openagents.com", "REFUSE_EXTERNAL_EGRESS"],
      ["--http-fallback", "https://huggingface.co/model.gguf", "REFUSE_EXTERNAL_EGRESS"],
      ["--relay", "wss://relay.openagents.com/v2/relay", "REFUSE_RELAY_FALLBACK"]
    ] as const) {
      const res = await runAirgapTensorSync({
        hostBin,
        cwd: tmp,
        airgapped: true,
        allowlistFile,
        signerPubkeyHex: signer.endpointIdHex,
        manifestFile: path.join(tmp, "v2.psig"),
        modelDir: tmp,
        extraArgs: [flag, value]
      })
      expect(res.exitCode).not.toBe(0)
      expect(res.report?.ok).toBe(false)
      expect(res.report?.refusalCode).toBe(wantCode)
      expect(res.report?.externalEgressCalls).toBe(0)
    }

    // Non-LAN public IP inside --allowlist fails closed in --airgapped mode
    const wanAllowlistFile = path.join(tmp, "wan-peers.json")
    fs.writeFileSync(
      wanAllowlistFile,
      JSON.stringify({
        schema: "openagents.p2p.airgap-allowlist.v1",
        version: 1,
        airgapped: true,
        peers: [{ endpointIdHex: peerA.endpointIdHex, ip: "8.8.8.8", port: 41001, role: "publisher" }]
      })
    )
    const wanRes = await runAirgapTensorSync({
      hostBin,
      cwd: tmp,
      airgapped: true,
      allowlistFile: wanAllowlistFile,
      signerPubkeyHex: signer.endpointIdHex,
      manifestFile: path.join(tmp, "v2.psig"),
      modelDir: tmp
    })
    expect(wanRes.exitCode).not.toBe(0)
    expect(wanRes.report?.refusalCode).toBe("REFUSE_NON_LAN_IP")

    // Invalid signer pubkey fails closed
    const badSignerRes = await runAirgapTensorSync({
      hostBin,
      cwd: tmp,
      airgapped: true,
      allowlistFile,
      signerPubkeyHex: "not-a-64-hex-pubkey",
      manifestFile: path.join(tmp, "v2.psig"),
      modelDir: tmp
    })
    expect(badSignerRes.exitCode).not.toBe(0)
    expect(badSignerRes.report?.refusalCode).toBe("REFUSE_BAD_SIGNER_PUBKEY")

    // (a) Unlisted peer EndpointId refused fail-closed over real direct-UDP @coax/p2p serve
    const addrFile = path.join(tmp, "srv.addr.json")
    const srv = await startP2pAlpnServer({
      hostBin,
      cwd: tmp,
      keySeedHex: peerA.seedHex,
      addrFile,
      allowPeerHex: peerB.endpointIdHex,
      maxReqs: 2,
      timeoutSeconds: 15
    })
    procs.push(srv.proc)

    const okCall = await Effect.runPromise(
      callP2pAlpnEffect<HostCtlAlpnResponse>({
        hostBin,
        cwd: tmp,
        peerAddrFile: addrFile,
        alpn: "/openagents/host-ctl/1",
        keySeedHex: peerB.seedHex
      })
    )
    expect(okCall.exitCode).toBe(0)
    expect(okCall.json?.ok).toBe(true)

    const denyCall = await Effect.runPromise(
      callP2pAlpnEffect<HostCtlAlpnResponse>({
        hostBin,
        cwd: tmp,
        peerAddrFile: addrFile,
        alpn: "/openagents/host-ctl/1",
        keySeedHex: unlistedPeer.seedHex
      })
    )
    expect(denyCall.exitCode).not.toBe(0)
    expect(denyCall.stderr).toContain("denied")
  }, 60_000)
})
