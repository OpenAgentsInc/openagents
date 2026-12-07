// Firm reason: 6 (Approved packages/agent TypeScript module — compiled Coax sandbox P2P blob peer driver, #14443 Wave P3)
import { spawn, type ChildProcess } from "node:child_process"
import fs from "node:fs"
import type { P2pEndpointAddr } from "@openagentsinc/shared/p2p-endpoint.ts"

export interface SandboxBlobReceipt {
  readonly ok: boolean
  readonly bytes: number
  readonly blocks: number
  readonly transport: "direct_udp" | "relay_v2"
  readonly merkleRoot: string
}

export interface RunningReceiverHandle {
  readonly proc: ChildProcess
  readonly addr: P2pEndpointAddr
  readonly waitDone: () => Promise<{
    readonly exitCode: number | null
    readonly stdout: string
    readonly stderr: string
    readonly receipt: SandboxBlobReceipt | null
  }>
  readonly kill: () => void
}

const waitForJsonFile = async <T>(filePath: string, timeoutMs = 10_000): Promise<T> => {
  const dl = Date.now() + timeoutMs
  while (Date.now() < dl) {
    try {
      const raw = fs.readFileSync(filePath, "utf8").trim()
      if (raw.startsWith("{") && raw.endsWith("}")) {
        return JSON.parse(raw) as T
      }
    } catch {
      // retry
    }
    await new Promise((r) => setTimeout(r, 30))
  }
  throw new Error(`Timed out waiting for EndpointAddr JSON file ${filePath}`)
}

const parseReceipt = (stdout: string): SandboxBlobReceipt | null => {
  const lines = stdout
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.startsWith("{") && l.endsWith("}"))
  if (lines.length === 0) return null
  try {
    return JSON.parse(lines[lines.length - 1]!) as SandboxBlobReceipt
  } catch {
    return null
  }
}

export const startSandboxBlobReceiver = async (opts: {
  readonly hostBin: string
  readonly cwd: string
  readonly permitFile: string
  readonly brainPubkeyHex: string
  readonly outFile: string
  readonly addrFile: string
  readonly keySeedHex: string
  readonly relayWsUrl?: string | undefined
  readonly relayPublicUrl?: string | undefined
  readonly timeoutSeconds?: number | undefined
  readonly exitOnDeny?: boolean | undefined
}): Promise<RunningReceiverHandle> => {
  const args = [
    "p2p",
    "recv-blob",
    "--permit",
    opts.permitFile,
    "--brain-pubkey",
    opts.brainPubkeyHex,
    "--out",
    opts.outFile,
    "--addr-file",
    opts.addrFile,
    "--key-seed-hex",
    opts.keySeedHex,
    "--timeout-s",
    String(opts.timeoutSeconds ?? 30)
  ]
  if (opts.relayWsUrl) {
    args.push("--relay", opts.relayWsUrl)
    if (opts.relayPublicUrl) args.push("--relay-public-url", opts.relayPublicUrl)
  }
  if (opts.exitOnDeny) args.push("--exit-on-deny")

  const proc = spawn(opts.hostBin, args, { cwd: opts.cwd, stdio: ["ignore", "pipe", "pipe"] })
  let stdout = ""
  let stderr = ""
  proc.stdout.on("data", (d: Buffer) => {
    stdout += d.toString("utf8")
  })
  proc.stderr.on("data", (d: Buffer) => {
    stderr += d.toString("utf8")
  })
  const exitPromise = new Promise<{
    readonly exitCode: number | null
    readonly stdout: string
    readonly stderr: string
    readonly receipt: SandboxBlobReceipt | null
  }>((resolve) => {
    proc.once("exit", (code) => {
      resolve({ exitCode: code, stdout, stderr, receipt: parseReceipt(stdout) })
    })
  })

  const addr = await waitForJsonFile<P2pEndpointAddr>(opts.addrFile, 8_000)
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

export const runSandboxBlobSender = async (opts: {
  readonly hostBin: string
  readonly cwd: string
  readonly permitFile: string
  readonly brainPubkeyHex: string
  readonly file: string
  readonly peerAddrFile: string
  readonly keySeedHex: string
  readonly relayWsUrl?: string | undefined
  readonly relayPublicUrl?: string | undefined
  readonly directOnly?: boolean | undefined
  readonly relayOnly?: boolean | undefined
  readonly tamperBlock?: number | undefined
  readonly testBypassSenderGate?: boolean | undefined
  readonly timeoutSeconds?: number | undefined
}): Promise<{
  readonly exitCode: number | null
  readonly stdout: string
  readonly stderr: string
  readonly receipt: SandboxBlobReceipt | null
}> => {
  const args = [
    "p2p",
    "send-blob",
    "--permit",
    opts.permitFile,
    "--brain-pubkey",
    opts.brainPubkeyHex,
    "--file",
    opts.file,
    "--peer-addr",
    opts.peerAddrFile,
    "--key-seed-hex",
    opts.keySeedHex,
    "--timeout-s",
    String(opts.timeoutSeconds ?? 30)
  ]
  if (opts.relayWsUrl) {
    args.push("--relay", opts.relayWsUrl)
    if (opts.relayPublicUrl) args.push("--relay-public-url", opts.relayPublicUrl)
  }
  if (opts.directOnly) args.push("--direct-only")
  if (opts.relayOnly) args.push("--relay-only")
  if (opts.tamperBlock !== undefined && opts.tamperBlock >= 0) {
    args.push("--tamper-block", String(opts.tamperBlock))
  }
  if (opts.testBypassSenderGate) args.push("--test-bypass-sender-gate")

  return await new Promise((resolve) => {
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
      resolve({ exitCode: code, stdout, stderr, receipt: parseReceipt(stdout) })
    })
  })
}
