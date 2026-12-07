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
  startP2pAlpnServer,
  type BaoStreamAlpnResponse,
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

describe("Iroh P2P Port Wave P5: Unified openagents-host p2p serve ALPN Router, BLAKE3/Bao & RFC 7250 RPK (#14445)", () => {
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
    "multiplexes /host-ctl/1, /blob/1, and /git-sync/1 on one EndpointId with #authority EndpointHooks admission, 1 KiB BLAKE3/Bao verified streaming, and tamper/unauthorized rejection",
    async () => {
      const hostBin = resolveCompiledHostBinary()
      const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "oa-p2p-wave-p5-"))
      tmpDirs.push(tmp)

      const srvId = deriveSandboxEd25519Identity()
      const allowedPeer = deriveSandboxEd25519Identity()
      const roguePeer = deriveSandboxEd25519Identity()

      const blobFile = path.join(tmp, "model-weights-shard.bin")
      const blobBytes = crypto.randomBytes(12_500) // 13 1-KiB Bao chunks (non-pow2!)
      fs.writeFileSync(blobFile, blobBytes)

      const gitBundleFile = path.join(tmp, "refs-bugs.bundle")
      const gitBytes = crypto.randomBytes(5_300) // 6 1-KiB Bao chunks
      fs.writeFileSync(gitBundleFile, gitBytes)

      const addrFile = path.join(tmp, "server.addr.json")
      const srv = await startP2pAlpnServer({
        hostBin,
        cwd: tmp,
        keySeedHex: srvId.seedHex,
        addrFile,
        allowPeerHex: allowedPeer.endpointIdHex,
        blobFile,
        gitBundleFile,
        maxReqs: 6
      })
      procs.push(srv.proc)
      expect(srv.addr.endpointIdHex).toBe(srvId.endpointIdHex)
      expect(srv.addr.rpkSpkiBytes).toBe(44)

      // 1. Rogue peer rejected by #authority EndpointHooks (after_handshake)
      const rogueRes = await Effect.runPromise(
        callP2pAlpnEffect<HostCtlAlpnResponse>({
          hostBin,
          cwd: tmp,
          peerAddrFile: addrFile,
          alpn: "/openagents/host-ctl/1",
          keySeedHex: roguePeer.seedHex
        })
      )
      expect(rogueRes.exitCode).toBe(5)
      expect(rogueRes.stderr).toContain("authority_hook_reject")

      // 2. Unregistered ALPN from allowed peer rejected by #authority P2pAlpnRouter
      const badAlpnRes = await Effect.runPromise(
        callP2pAlpnEffect<HostCtlAlpnResponse>({
          hostBin,
          cwd: tmp,
          peerAddrFile: addrFile,
          alpn: "/openagents/unregistered/99",
          keySeedHex: allowedPeer.seedHex
        })
      )
      expect(badAlpnRes.exitCode).toBe(5)
      expect(badAlpnRes.stderr).toContain("authority_hook_reject")

      // 3. /openagents/blob/1 via 1 KiB BLAKE3/Bao verified streaming (13 chunks)
      const outBlob = path.join(tmp, "fetched-blob.bin")
      const blobRes = await Effect.runPromise(
        callP2pAlpnEffect<BaoStreamAlpnResponse>({
          hostBin,
          cwd: tmp,
          peerAddrFile: addrFile,
          alpn: "/openagents/blob/1",
          keySeedHex: allowedPeer.seedHex,
          body: "bao",
          outFile: outBlob
        })
      )
      expect(blobRes.exitCode).toBe(0)
      expect(blobRes.json?.ok).toBe(true)
      expect(blobRes.json?.format).toBe("blake3_bao_1kib")
      expect(blobRes.json?.chunks).toBe(13)
      expect(blobRes.json?.bytes).toBe(12_500)
      expect(fs.readFileSync(outBlob).equals(blobBytes)).toBe(true)

      // 4. 1-bit tampered Bao chunk rejected immediately before committing file!
      const outTamper = path.join(tmp, "fetched-tamper.bin")
      const tamperRes = await Effect.runPromise(
        callP2pAlpnEffect<BaoStreamAlpnResponse>({
          hostBin,
          cwd: tmp,
          peerAddrFile: addrFile,
          alpn: "/openagents/blob/1",
          keySeedHex: allowedPeer.seedHex,
          body: "bao-tamper",
          outFile: outTamper
        })
      )
      expect(tamperRes.exitCode).toBe(6)
      expect(tamperRes.stderr).toContain("BLAKE3/Bao chunk proof FAILED")
      expect(fs.existsSync(outTamper)).toBe(false)

      // 5. /openagents/git-sync/1 multiplexed on the EXACT SAME EndpointId!
      const outGit = path.join(tmp, "fetched-git.bundle")
      const gitRes = await Effect.runPromise(
        callP2pAlpnEffect<BaoStreamAlpnResponse>({
          hostBin,
          cwd: tmp,
          peerAddrFile: addrFile,
          alpn: "/openagents/git-sync/1",
          keySeedHex: allowedPeer.seedHex,
          body: "bao",
          outFile: outGit
        })
      )
      expect(gitRes.exitCode).toBe(0)
      expect(gitRes.json?.alpn).toBe("/openagents/git-sync/1")
      expect(gitRes.json?.chunks).toBe(6)
      expect(gitRes.json?.bytes).toBe(5_300)
      expect(fs.readFileSync(outGit).equals(gitBytes)).toBe(true)

      // 6. /openagents/host-ctl/1 multiplexed on the EXACT SAME EndpointId confirms 7 ALPNs + exact counters!
      const ctlRes = await Effect.runPromise(
        callP2pAlpnEffect<HostCtlAlpnResponse>({
          hostBin,
          cwd: tmp,
          peerAddrFile: addrFile,
          alpn: "/openagents/host-ctl/1",
          keySeedHex: allowedPeer.seedHex
        })
      )
      expect(ctlRes.exitCode).toBe(0)
      expect(ctlRes.json?.ok).toBe(true)
      expect(ctlRes.json?.endpointId).toBe(srvId.endpointIdHex)
      expect(ctlRes.json?.rpkSpkiBytes).toBe(44)
      expect(ctlRes.json?.supportedAlpns).toHaveLength(7)
      expect(ctlRes.json?.acceptedTotal).toBe(4) // blob + tamper-blob + git-sync + host-ctl
      expect(ctlRes.json?.rejectedTotal).toBe(2) // roguePeer + unregistered ALPN

      const done = await srv.waitDone()
      expect(done.exitCode).toBe(0)
    },
    90_000
  )
})
