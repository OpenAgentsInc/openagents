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

const waitForJsonFile = async <T>(filePath: string, timeoutMs = 8_000): Promise<T> => {
  const dl = Date.now() + timeoutMs
  while (Date.now() < dl) {
    try {
      const raw = fs.readFileSync(filePath, "utf8").trim()
      if (raw.startsWith("{") && raw.endsWith("}")) return JSON.parse(raw) as T
    } catch {
      // retry
    }
    await new Promise((r) => setTimeout(r, 30))
  }
  throw new Error(`Timed out waiting for ${filePath}`)
}

const runCmd = async (
  bin: string,
  args: ReadonlyArray<string>,
  cwd: string
): Promise<{ readonly exitCode: number | null; readonly stdout: string; readonly stderr: string }> =>
  await new Promise((resolve) => {
    const proc = spawn(bin, [...args], { cwd, stdio: ["ignore", "pipe", "pipe"] })
    let stdout = ""
    let stderr = ""
    proc.stdout.on("data", (d: Buffer) => {
      stdout += d.toString("utf8")
    })
    proc.stderr.on("data", (d: Buffer) => {
      stderr += d.toString("utf8")
    })
    proc.once("exit", (code) => resolve({ exitCode: code, stdout, stderr }))
  })

describe("Iroh P2P Port Wave P4: Psionic Ch 188 Live Links, Pylon W5 DiLoCo & git-bug / Snapshot A Mesh Sync (#14444)", () => {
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
    "runs live Ch 188 PpSession + 3-node Pylon W5 DiLoCo Byzantine defense over direct UDP & Relay v2, replicates git-bug refs/bugs/* over /openagents/git-sync/1, and syncs Snapshot A over /openagents/psionic-blob/1",
    async () => {
      const hostBin = resolveCompiledHostBinary()
      const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "oa-p2p-wave-p4-"))
      tmpDirs.push(tmp)

      // 1. Start stateless Relay v2
      const relayPort = await allocPort()
      const healthPort = await allocPort()
      const relayPublicUrl = "https://relay-p4.openagents.com"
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

      // 2. Proof (a) & (b): Live Ch 188 PpSession + 3-Node Pylon W5 DiLoCo (2 honest + 1 Byzantine poisoner)
      const aggId = deriveSandboxEd25519Identity()
      const w1Id = deriveSandboxEd25519Identity()
      const w2Id = deriveSandboxEd25519Identity()
      const wByzId = deriveSandboxEd25519Identity()
      const aggAddrFile = path.join(tmp, "agg.addr.json")

      const aggProc = spawn(
        hostBin,
        [
          "p2p",
          "psionic-mesh",
          "--role",
          "aggregator",
          "--step",
          "42",
          "--peers",
          "3",
          "--max-abs",
          "50000",
          "--key-seed-hex",
          aggId.seedHex,
          "--addr-file",
          aggAddrFile,
          "--relay",
          relayWsUrl,
          "--relay-public-url",
          relayPublicUrl
        ],
        { cwd: tmp, stdio: ["ignore", "pipe", "pipe"] }
      )
      procs.push(aggProc)
      let aggOut = ""
      let aggErr = ""
      aggProc.stdout.on("data", (d: Buffer) => {
        aggOut += d.toString("utf8")
      })
      aggProc.stderr.on("data", (d: Buffer) => {
        aggErr += d.toString("utf8")
      })
      const aggExitPromise = new Promise<number | null>((resolve) => aggProc.once("exit", resolve))
      await waitForJsonFile(aggAddrFile)

      // Worker 1 (Honest, Direct-UDP uTP + Ch 188 PpSession)
      const w1Res = await runCmd(
        hostBin,
        [
          "p2p",
          "psionic-mesh",
          "--role",
          "worker",
          "--step",
          "42",
          "--peer-addr",
          aggAddrFile,
          "--deltas",
          "100,-200,300,-400",
          "--key-seed-hex",
          w1Id.seedHex
        ],
        tmp
      )
      expect(w1Res.exitCode).toBe(0)
      expect(JSON.parse(w1Res.stdout.trim()).transport).toBe("direct_udp")

      // Worker 2 (Honest, Relay v2 --relay-only + Ch 188 PpSession)
      const w2Res = await runCmd(
        hostBin,
        [
          "p2p",
          "psionic-mesh",
          "--role",
          "worker",
          "--step",
          "42",
          "--peer-addr",
          aggAddrFile,
          "--deltas",
          "120,-180,280,-420",
          "--key-seed-hex",
          w2Id.seedHex,
          "--relay",
          relayWsUrl,
          "--relay-public-url",
          relayPublicUrl,
          "--relay-only"
        ],
        tmp
      )
      expect(w2Res.exitCode).toBe(0)
      expect(JSON.parse(w2Res.stdout.trim()).transport).toBe("relay_v2")

      // Worker 3 (Byzantine poisoner, Direct-UDP uTP + Ch 188 PpSession)
      const w3Res = await runCmd(
        hostBin,
        [
          "p2p",
          "psionic-mesh",
          "--role",
          "worker",
          "--step",
          "42",
          "--peer-addr",
          aggAddrFile,
          "--deltas",
          "900000,-900000,900000,-900000",
          "--key-seed-hex",
          wByzId.seedHex
        ],
        tmp
      )
      expect(w3Res.exitCode).toBe(0)

      const aggExit = await aggExitPromise
      expect(aggExit, `agg stderr: ${aggErr}`).toBe(0)
      const aggJson = JSON.parse(aggOut.trim()) as {
        readonly ok: boolean
        readonly step: number
        readonly acceptedPeers: number
        readonly rejectedPeers: number
        readonly directFrames: number
        readonly relayFrames: number
        readonly meanValues: ReadonlyArray<number>
      }
      expect(aggJson.ok).toBe(true)
      expect(aggJson.step).toBe(42)
      expect(aggJson.acceptedPeers).toBe(2)
      expect(aggJson.rejectedPeers).toBe(1)
      expect(aggJson.directFrames).toBe(2)
      expect(aggJson.relayFrames).toBe(1)
      expect(aggJson.meanValues).toEqual([110, -190, 290, -410])

      // 3. Proof (c.1): Multi-host git-bug (refs/bugs/bug-1) replication over /openagents/git-sync/1 (sync-refs)
      const repoA = path.join(tmp, "repoA")
      const repoB = path.join(tmp, "repoB")
      fs.mkdirSync(repoA)
      fs.mkdirSync(repoB)
      execFileSync("git", ["init", "-q"], { cwd: repoA })
      execFileSync("git", ["config", "user.email", "swarm@openagents.com"], { cwd: repoA })
      execFileSync("git", ["config", "user.name", "OpenAgents Swarm"], { cwd: repoA })
      const bugPayload = JSON.stringify({ id: "bug-1", title: "ATIF-v1.8 swarm hillclimb", status: "open" })
      fs.writeFileSync(path.join(repoA, "bug.json"), bugPayload, "utf8")
      execFileSync("git", ["add", "bug.json"], { cwd: repoA })
      execFileSync("git", ["commit", "-q", "-m", "git-bug: open bug-1"], { cwd: repoA })
      execFileSync("git", ["update-ref", "refs/bugs/bug-1", "HEAD"], { cwd: repoA })
      const bundleOut = path.join(tmp, "bugs.bundle")
      execFileSync("git", ["bundle", "create", bundleOut, "refs/bugs/bug-1"], { cwd: repoA })

      const brain = new TransferCoordinator()
      const peerA = deriveSandboxEd25519Identity()
      const peerB = deriveSandboxEd25519Identity()
      const bundleMeta = computeBep52MerkleRootFromFile(bundleOut)
      const gitPermit = brain.mintPermit({
        projectId: "proj-git-bug-swarm",
        senderId: peerA.endpointIdHex,
        receiverId: peerB.endpointIdHex,
        alpn: "/openagents/git-sync/1",
        merkleRoot: bundleMeta.merkleRoot,
        maxBytes: bundleMeta.sizeBytes + 4096
      })
      const gitPermitFile = path.join(tmp, "git-sync-permit.json")
      fs.writeFileSync(gitPermitFile, JSON.stringify(gitPermit), "utf8")
      const gitAddrFile = path.join(tmp, "git-peerB.addr.json")
      const bundleRecv = path.join(tmp, "received-bugs.bundle")

      const recvGitProc = spawn(
        hostBin,
        [
          "p2p",
          "sync-refs",
          "--mode",
          "recv",
          "--permit",
          gitPermitFile,
          "--brain-pubkey",
          brain.brainPubkeyHex,
          "--out",
          bundleRecv,
          "--addr-file",
          gitAddrFile,
          "--key-seed-hex",
          peerB.seedHex
        ],
        { cwd: tmp, stdio: ["ignore", "pipe", "pipe"] }
      )
      procs.push(recvGitProc)
      const recvGitExitPromise = new Promise<number | null>((resolve) => recvGitProc.once("exit", resolve))
      await waitForJsonFile(gitAddrFile)

      const sendGitRes = await runCmd(
        hostBin,
        [
          "p2p",
          "sync-refs",
          "--mode",
          "send",
          "--permit",
          gitPermitFile,
          "--brain-pubkey",
          brain.brainPubkeyHex,
          "--file",
          bundleOut,
          "--peer-addr",
          gitAddrFile,
          "--key-seed-hex",
          peerA.seedHex,
          "--direct-only"
        ],
        tmp
      )
      expect(sendGitRes.exitCode).toBe(0)
      expect(await recvGitExitPromise).toBe(0)

      execFileSync("git", ["init", "-q"], { cwd: repoB })
      execFileSync("git", ["fetch", "-q", bundleRecv, "refs/bugs/bug-1:refs/bugs/bug-1"], { cwd: repoB })
      const replicatedBug = execFileSync("git", ["show", "refs/bugs/bug-1:bug.json"], {
        cwd: repoB,
        encoding: "utf8"
      })
      expect(replicatedBug).toBe(bugPayload)

      // 4. Proof (c.2): Private Snapshot A artifact sync over /openagents/psionic-blob/1
      const snapSrc = path.join(tmp, "snapshot-a-lora.bin")
      const snapBytes = crypto.randomBytes(512 * 1024 + 77)
      fs.writeFileSync(snapSrc, snapBytes)
      const snapSha = crypto.createHash("sha256").update(snapBytes).digest("hex")
      const snapMeta = computeBep52MerkleRootFromFile(snapSrc)
      const snapPermit = brain.mintPermit({
        projectId: "proj-psionic-snapshot-a",
        senderId: peerA.endpointIdHex,
        receiverId: peerB.endpointIdHex,
        alpn: "/openagents/psionic-blob/1",
        merkleRoot: snapMeta.merkleRoot,
        maxBytes: snapMeta.sizeBytes + 4096
      })
      const snapPermitFile = path.join(tmp, "snap-permit.json")
      fs.writeFileSync(snapPermitFile, JSON.stringify(snapPermit), "utf8")
      const snapAddrFile = path.join(tmp, "snap-peerB.addr.json")
      const snapOut = path.join(tmp, "received-snapshot-a.bin")

      const recvSnap = await startSandboxBlobReceiver({
        hostBin,
        cwd: tmp,
        permitFile: snapPermitFile,
        brainPubkeyHex: brain.brainPubkeyHex,
        outFile: snapOut,
        addrFile: snapAddrFile,
        keySeedHex: peerB.seedHex
      })
      procs.push(recvSnap.proc)
      const sendSnap = await runSandboxBlobSender({
        hostBin,
        cwd: tmp,
        permitFile: snapPermitFile,
        brainPubkeyHex: brain.brainPubkeyHex,
        file: snapSrc,
        peerAddrFile: snapAddrFile,
        keySeedHex: peerA.seedHex,
        directOnly: true
      })
      const recvSnapDone = await recvSnap.waitDone()
      expect(sendSnap.exitCode).toBe(0)
      expect(recvSnapDone.exitCode).toBe(0)
      expect(crypto.createHash("sha256").update(fs.readFileSync(snapOut)).digest("hex")).toBe(snapSha)
    },
    90_000
  )
})
