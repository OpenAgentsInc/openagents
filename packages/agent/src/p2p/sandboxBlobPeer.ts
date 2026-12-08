// Firm reason: 6 (Approved packages/agent TypeScript module — compiled Coax sandbox P2P blob peer driver, #14443 Wave P3)
import { spawn, type ChildProcess } from "node:child_process"
import { Data, Deferred, Duration, Effect, FileSystem, ManagedRuntime, Option } from "effect"
import { recordNonFatalError } from "@openagentsinc/shared/error-format.ts"
import { NodePersistenceLayer } from "@openagentsinc/shared/node/effect-filesystem.ts"
import type { P2pEndpointAddr } from "@openagentsinc/shared/p2p-endpoint.ts"

class SandboxBlobPeerError extends Data.TaggedError("SandboxBlobPeerError")<{
  readonly message: string
}> {}

const blobPeerRuntime = ManagedRuntime.make(NodePersistenceLayer)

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

const waitForJsonFileEffect = <T>(
  filePath: string,
  timeoutMs = 10_000
): Effect.Effect<T, SandboxBlobPeerError, FileSystem.FileSystem> =>
  Effect.gen(function* () {
    const fileSys = yield* FileSystem.FileSystem
    const poll = Effect.gen(function* () {
      while (true) {
        const rawOpt = yield* fileSys.readFileString(filePath, "utf8").pipe(Effect.option)
        if (Option.isSome(rawOpt)) {
          const raw = rawOpt.value.trim()
          if (raw.startsWith("{") && raw.endsWith("}")) {
            try {
              return JSON.parse(raw) as T
            } catch (err) {
              recordNonFatalError("p2p/sandboxBlobPeer", err, `parse-addr-retry:${filePath}`)
            }
          }
        }
        yield* Effect.sleep(Duration.millis(30))
      }
    })
    const result = yield* poll.pipe(Effect.timeoutOption(Duration.millis(timeoutMs)))
    if (Option.isNone(result)) {
      return yield* Effect.fail(
        new SandboxBlobPeerError({ message: `Timed out waiting for EndpointAddr JSON file ${filePath}` })
      )
    }
    return result.value
  })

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
  const exitDeferred = blobPeerRuntime.runSync(
    Deferred.make<{
      readonly exitCode: number | null
      readonly stdout: string
      readonly stderr: string
      readonly receipt: SandboxBlobReceipt | null
    }>()
  )
  proc.once("exit", (code) => {
    blobPeerRuntime.runSync(
      Deferred.succeed(exitDeferred, {
        exitCode: code,
        stdout,
        stderr,
        receipt: parseReceipt(stdout)
      })
    )
  })

  const addr = await blobPeerRuntime.runPromise(
    waitForJsonFileEffect<P2pEndpointAddr>(opts.addrFile, 8_000)
  )
  return {
    proc,
    addr,
    waitDone: () => blobPeerRuntime.runPromise(Deferred.await(exitDeferred)),
    kill: () => {
      try {
        proc.kill("SIGKILL")
      } catch (err) {
        recordNonFatalError("p2p/sandboxBlobPeer", err, "kill-receiver")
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

  return blobPeerRuntime.runPromise(
    Effect.callback<{
      readonly exitCode: number | null
      readonly stdout: string
      readonly stderr: string
      readonly receipt: SandboxBlobReceipt | null
    }>((resume) => {
      const proc = spawn(opts.hostBin, args, { cwd: opts.cwd, stdio: ["ignore", "pipe", "pipe"] })
      let stdout = ""
      let stderr = ""
      let settled = false
      proc.stdout.on("data", (d: Buffer) => {
        stdout += d.toString("utf8")
      })
      proc.stderr.on("data", (d: Buffer) => {
        stderr += d.toString("utf8")
      })
      proc.once("exit", (code) => {
        if (settled) return
        settled = true
        resume(Effect.succeed({ exitCode: code, stdout, stderr, receipt: parseReceipt(stdout) }))
      })
      return Effect.sync(() => {
        if (!settled) {
          settled = true
          try {
            proc.kill("SIGKILL")
          } catch (err) {
            recordNonFatalError("p2p/sandboxBlobPeer", err, "interrupt-sender")
          }
        }
      })
    })
  )
}
