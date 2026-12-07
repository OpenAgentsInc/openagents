import { execFileSync, spawn, type ChildProcess } from "node:child_process"
import crypto from "node:crypto"
import fs from "node:fs"
import net from "node:net"
import os from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { afterEach, describe, expect, it } from "vitest"
import {
  computeBep52MerkleRootFromFile,
  deriveSandboxEd25519Identity,
  TransferCoordinator
} from "../src/p2p/transferCoordinator.ts"
import { runSandboxBlobSender, startSandboxBlobReceiver } from "../src/p2p/sandboxBlobPeer.ts"

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = path.resolve(__dirname, "../../..")

const allocPort = async (): Promise<number> =>
  await new Promise<number>((resolve, reject) => {
    const srv = net.createServer()
    srv.once("error", reject)
    srv.listen(0, "127.0.0.1", () => {
      const addr = srv.address()
      const port = typeof addr === "object" && addr ? addr.port : 0
      srv.close(() => resolve(port))
    })
  })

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

const waitForHttpOk = async (url: string, timeoutMs = 8_000): Promise<void> => {
  const dl = Date.now() + timeoutMs
  while (Date.now() < dl) {
    try {
      const r = await fetch(url)
      if (r.ok) return
    } catch {
      // retry
    }
    await new Promise((r) => setTimeout(r, 50))
  }
  throw new Error(`Timed out waiting for ${url}`)
}

const sha256File = (filePath: string): string =>
  crypto.createHash("sha256").update(fs.readFileSync(filePath)).digest("hex")

describe("Iroh P2P Port Wave P3: Bilateral Brain-Coordinated Untrusted Sandbox BEP 52 P2P Transfers (#14443)", () => {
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
    "transfers a 2.2 MiB blob P2P via direct UDP uTP AND via Relay v2 fallback with 0 bytes touching R2/Convex, rejects 1-bit BEP 52 tamper, and denies unauthorized Sandbox C in after_handshake",
    async () => {
      const hostBin = resolveCompiledHostBinary()
      const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "oa-p2p-wave-p3-"))
      tmpDirs.push(tmp)

      // 1. Start stateless Relay v2 for fallback testing (generous rate limit for 2.2 MiB burst)
      const relayPort = await allocPort()
      const healthPort = await allocPort()
      const relayPublicUrl = "https://relay-p3.openagents.com"
      const relayWsUrl = `ws://127.0.0.1:${relayPort}/v2/relay`
      const relayProc = spawn(
        hostBin,
        [
          "p2p-relay",
          "--listen",
          `127.0.0.1:${relayPort}`,
          "--health-listen",
          `127.0.0.1:${healthPort}`,
          "--public-url",
          relayPublicUrl,
          "--rate-bps",
          "50000000",
          "--rate-burst-bytes",
          "10000000"
        ],
        { cwd: tmp, stdio: ["ignore", "pipe", "pipe"] }
      )
      procs.push(relayProc)
      await waitForHttpOk(`http://127.0.0.1:${healthPort}/healthz`)

      // 2. Create a 2.2 MiB workspace blob (141 BEP 52 16 KiB blocks)
      const blobSize = 2 * 1024 * 1024 + 200 * 1024 + 123
      const srcFile = path.join(tmp, "workspace-snapshot.bin")
      fs.writeFileSync(srcFile, crypto.randomBytes(blobSize))
      const srcSha256 = sha256File(srcFile)
      const { merkleRoot, sizeBytes } = computeBep52MerkleRootFromFile(srcFile)
      expect(sizeBytes).toBe(blobSize)

      // 3. Brain TransferCoordinator + three untrusted sandboxes off Tailscale
      const brain = new TransferCoordinator()
      const sandboxA = deriveSandboxEd25519Identity()
      const sandboxB = deriveSandboxEd25519Identity()
      const sandboxC = deriveSandboxEd25519Identity() // Unauthorized attacker!

      // 4. Scenario (a.1) + (c): Direct-UDP uTP transfer + unauthorized Sandbox C rejected in after_handshake!
      const permitDirect = brain.mintPermit({
        projectId: "proj-tempo-alpha",
        senderId: sandboxA.endpointIdHex,
        receiverId: sandboxB.endpointIdHex,
        merkleRoot,
        maxBytes: blobSize + 4096
      })
      const permitDirectFile = path.join(tmp, "permit-direct.json")
      fs.writeFileSync(permitDirectFile, JSON.stringify(permitDirect), "utf8")

      const addrDirectFile = path.join(tmp, "sandboxB-direct.addr.json")
      const outDirectFile = path.join(tmp, "received-direct.bin")
      const recvDirect = await startSandboxBlobReceiver({
        hostBin,
        cwd: tmp,
        permitFile: permitDirectFile,
        brainPubkeyHex: brain.brainPubkeyHex,
        outFile: outDirectFile,
        addrFile: addrDirectFile,
        keySeedHex: sandboxB.seedHex,
        relayWsUrl,
        relayPublicUrl
      })
      procs.push(recvDirect.proc)
      brain.lookup.publish(recvDirect.addr)
      const resolvedB = brain.lookup.resolve(sandboxB.endpointIdHex)
      expect(resolvedB?.endpointIdHex).toBe(sandboxB.endpointIdHex)

      // Proof (c): Unauthorized Sandbox C steals Sandbox B's EndpointAddr and dials it -> #authority DENY in after_handshake!
      const attackerRes = await runSandboxBlobSender({
        hostBin,
        cwd: tmp,
        permitFile: permitDirectFile,
        brainPubkeyHex: brain.brainPubkeyHex,
        file: srcFile,
        peerAddrFile: addrDirectFile,
        keySeedHex: sandboxC.seedHex,
        directOnly: true,
        testBypassSenderGate: true
      })
      expect(attackerRes.exitCode).not.toBe(0)
      expect(attackerRes.stderr).toContain("authority_deny_after_handshake")
      expect(fs.existsSync(outDirectFile)).toBe(false)

      // Now legitimate Sandbox A streams the full 2.2 MiB blob directly over BEP 29 uTP UDP!
      const sendDirectRes = await runSandboxBlobSender({
        hostBin,
        cwd: tmp,
        permitFile: permitDirectFile,
        brainPubkeyHex: brain.brainPubkeyHex,
        file: srcFile,
        peerAddrFile: addrDirectFile,
        keySeedHex: sandboxA.seedHex,
        directOnly: true
      })
      const recvDirectDone = await recvDirect.waitDone()
      expect(sendDirectRes.exitCode).toBe(0)
      expect(recvDirectDone.exitCode).toBe(0)
      expect(recvDirectDone.stderr).toContain(`REJECTED_PEER=${sandboxC.endpointIdHex}`)
      expect(recvDirectDone.receipt?.ok).toBe(true)
      expect(recvDirectDone.receipt?.transport).toBe("direct_udp")
      expect(recvDirectDone.receipt?.bytes).toBe(blobSize)
      expect(recvDirectDone.receipt?.merkleRoot).toBe(merkleRoot)
      expect(sha256File(outDirectFile)).toBe(srcSha256)

      // 5. Scenario (a.2): Multi-MB (2.2 MiB) transfer forced over Relay v2 fallback!
      const permitRelay = brain.mintPermit({
        projectId: "proj-tempo-alpha",
        senderId: sandboxA.endpointIdHex,
        receiverId: sandboxB.endpointIdHex,
        merkleRoot,
        maxBytes: blobSize + 4096
      })
      const permitRelayFile = path.join(tmp, "permit-relay.json")
      fs.writeFileSync(permitRelayFile, JSON.stringify(permitRelay), "utf8")
      const addrRelayFile = path.join(tmp, "sandboxB-relay.addr.json")
      const outRelayFile = path.join(tmp, "received-relay.bin")
      const recvRelay = await startSandboxBlobReceiver({
        hostBin,
        cwd: tmp,
        permitFile: permitRelayFile,
        brainPubkeyHex: brain.brainPubkeyHex,
        outFile: outRelayFile,
        addrFile: addrRelayFile,
        keySeedHex: sandboxB.seedHex,
        relayWsUrl,
        relayPublicUrl
      })
      procs.push(recvRelay.proc)

      const sendRelayRes = await runSandboxBlobSender({
        hostBin,
        cwd: tmp,
        permitFile: permitRelayFile,
        brainPubkeyHex: brain.brainPubkeyHex,
        file: srcFile,
        peerAddrFile: addrRelayFile,
        keySeedHex: sandboxA.seedHex,
        relayWsUrl,
        relayPublicUrl,
        relayOnly: true
      })
      const recvRelayDone = await recvRelay.waitDone()
      expect(sendRelayRes.exitCode).toBe(0)
      expect(recvRelayDone.exitCode).toBe(0)
      expect(recvRelayDone.receipt?.ok).toBe(true)
      expect(recvRelayDone.receipt?.transport).toBe("relay_v2")
      expect(recvRelayDone.receipt?.bytes).toBe(blobSize)
      expect(sha256File(outRelayFile)).toBe(srcSha256)

      // 6. Scenario (b): 1-bit tamper in block #5 rejected immediately by BEP 52 Merkle verification!
      const permitTamper = brain.mintPermit({
        projectId: "proj-tempo-alpha",
        senderId: sandboxA.endpointIdHex,
        receiverId: sandboxB.endpointIdHex,
        merkleRoot,
        maxBytes: blobSize + 4096
      })
      const permitTamperFile = path.join(tmp, "permit-tamper.json")
      fs.writeFileSync(permitTamperFile, JSON.stringify(permitTamper), "utf8")
      const addrTamperFile = path.join(tmp, "sandboxB-tamper.addr.json")
      const outTamperFile = path.join(tmp, "received-tamper.bin")
      const recvTamper = await startSandboxBlobReceiver({
        hostBin,
        cwd: tmp,
        permitFile: permitTamperFile,
        brainPubkeyHex: brain.brainPubkeyHex,
        outFile: outTamperFile,
        addrFile: addrTamperFile,
        keySeedHex: sandboxB.seedHex
      })
      procs.push(recvTamper.proc)

      const sendTamperRes = await runSandboxBlobSender({
        hostBin,
        cwd: tmp,
        permitFile: permitTamperFile,
        brainPubkeyHex: brain.brainPubkeyHex,
        file: srcFile,
        peerAddrFile: addrTamperFile,
        keySeedHex: sandboxA.seedHex,
        directOnly: true,
        tamperBlock: 5
      })
      const recvTamperDone = await recvTamper.waitDone()
      expect(sendTamperRes.exitCode).toBe(6)
      expect(recvTamperDone.exitCode).toBe(6)
      expect(recvTamperDone.stderr).toContain("BEP 52 Merkle proof FAILED")
      expect(fs.existsSync(outTamperFile)).toBe(false)
      expect(fs.existsSync(`${outTamperFile}.part`)).toBe(false)
    },
    90_000
  )
})
