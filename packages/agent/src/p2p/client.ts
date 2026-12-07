// Firm reason: 6 (Approved packages/agent TypeScript module — Effect v4 P2P client for unified openagents-host p2p serve ALPN Router, #14445 Wave P5)
import { spawn, type ChildProcess } from "node:child_process"
import fs from "node:fs"
import { Effect } from "effect"
import type { P2pEndpointAddr } from "@openagentsinc/shared/p2p-endpoint.ts"

export interface HostCtlAlpnResponse {
  readonly ok: boolean
  readonly alpn: string
  readonly endpointId: string
  readonly rpkSpkiBytes: number
  readonly acceptedTotal: number
  readonly rejectedTotal: number
  readonly supportedAlpns: ReadonlyArray<string>
}

export interface BaoStreamAlpnResponse {
  readonly ok: boolean
  readonly alpn: string
  readonly format: "blake3_bao_1kib"
  readonly chunks: number
  readonly bytes: number
  readonly blake3Root: string
}

export interface P2pServeHandle {
  readonly proc: ChildProcess
  readonly addr: P2pEndpointAddr & { readonly rpkSpkiBytes?: number }
  readonly waitDone: () => Promise<{ readonly exitCode: number | null; readonly stderr: string }>
  readonly kill: () => void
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
    await new Promise((r) => setTimeout(r, 25))
  }
  throw new Error(`Timed out waiting for ${filePath}`)
}

export const startP2pAlpnServer = async (opts: {
  readonly hostBin: string
  readonly cwd: string
  readonly keySeedHex: string
  readonly addrFile: string
  readonly allowPeerHex: string
  readonly blobFile?: string | undefined
  readonly gitBundleFile?: string | undefined
  readonly maxReqs?: number | undefined
  readonly timeoutSeconds?: number | undefined
}): Promise<P2pServeHandle> => {
  const args = [
    "p2p",
    "serve",
    "--key-seed-hex",
    opts.keySeedHex,
    "--addr-file",
    opts.addrFile,
    "--allow-peer",
    opts.allowPeerHex,
    "--timeout-s",
    String(opts.timeoutSeconds ?? 30)
  ]
  if (opts.blobFile) args.push("--blob-file", opts.blobFile)
  if (opts.gitBundleFile) args.push("--git-bundle", opts.gitBundleFile)
  if (opts.maxReqs !== undefined && opts.maxReqs > 0) args.push("--max-reqs", String(opts.maxReqs))

  const proc = spawn(opts.hostBin, args, { cwd: opts.cwd, stdio: ["ignore", "pipe", "pipe"] })
  let stderr = ""
  proc.stderr.on("data", (d: Buffer) => {
    stderr += d.toString("utf8")
  })
  const exitPromise = new Promise<{ readonly exitCode: number | null; readonly stderr: string }>((resolve) => {
    proc.once("exit", (code) => resolve({ exitCode: code, stderr }))
  })
  const addr = await waitForJsonFile<P2pEndpointAddr & { readonly rpkSpkiBytes?: number }>(opts.addrFile)
  return {
    proc,
    addr,
    waitDone: () => exitPromise,
    kill: () => {
      try {
        proc.kill("SIGKILL")
      } catch {
        // ignore
      }
    }
  }
}

/**
 * Effect v4 P2P client calling any registered ALPN on `openagents-host p2p serve`
 * (including `/openagents/host-ctl/1`, `/openagents/blob/1`, `/openagents/git-sync/1`)
 * with native `#authority` BLAKE3/Bao 1 KiB verified streaming.
 */
export const callP2pAlpnEffect = <T>(opts: {
  readonly hostBin: string
  readonly cwd: string
  readonly peerAddrFile: string
  readonly alpn: string
  readonly keySeedHex: string
  readonly body?: string | undefined
  readonly outFile?: string | undefined
}): Effect.Effect<
  { readonly exitCode: number | null; readonly json: T | null; readonly stdout: string; readonly stderr: string },
  never
> =>
  Effect.promise(
    () =>
      new Promise((resolve) => {
        const args = [
          "p2p",
          "call",
          "--peer-addr",
          opts.peerAddrFile,
          "--alpn",
          opts.alpn,
          "--key-seed-hex",
          opts.keySeedHex,
          "--body",
          opts.body ?? "bao"
        ]
        if (opts.outFile) args.push("--out", opts.outFile)
        const proc = spawn(opts.hostBin, args, { cwd: opts.cwd, stdio: ["ignore", "pipe", "pipe"] })
        let stdout = ""
        let stderr = ""
        proc.stdout.on("data", (d: Buffer) => {
          stdout += d.toString("utf8")
        })
        proc.stderr.on("data", (d: Buffer) => {
          stderr += d.toString("utf8")
        })
        proc.once("exit", (code) => {
          let json: T | null = null
          const trimmed = stdout.trim()
          if (trimmed.startsWith("{") && trimmed.endsWith("}")) {
            try {
              json = JSON.parse(trimmed) as T
            } catch {
              json = null
            }
          }
          resolve({ exitCode: code, json, stdout, stderr })
        })
      })
  )
