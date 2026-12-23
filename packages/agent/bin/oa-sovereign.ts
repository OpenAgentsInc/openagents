#!/usr/bin/env node
import { spawn, type ChildProcess } from "node:child_process"
import { once } from "node:events"
import fsPromises from "node:fs/promises"
import net from "node:net"
import os from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { recordNonFatalError } from "@openagentsinc/shared/error-format.ts"
import { readAgentEnvString } from "../src/agentEnvConfig.ts"
import {
  closeLoopbackServer,
  executeSovereignFetch,
  listenLoopbackServer,
  makeDeferredPromise,
  pathExistsAsync,
  sleepMs,
  startCancellableDeadline
} from "../src/sovereign/asyncRuntime.ts"
import {
  decodeShareCredential,
  deployAndRunSovereignTrio,
  deploySovereignAgent,
  guardianRevokeRunnerAndSweep,
  makeOpenAiCompatibleBackend,
  mintRelaySparkVaultRootLeaf,
  Nip90ComputeDvm,
  NostrRelayClient,
  PolicyTreasurySigner,
  rotateSovereignAgentKeyShares,
  runLiveMainnetSovereignTrio,
  runMainnetUnstoppableAndDaveMission,
  runStatelessSovereignTick,
  sendPeerSparkPayment,
  SovereignCoreEngine,
  startDaveDaemonHost,
  startEmbeddedNostrRelay,
  sweepMainnetTrioWallets,
  transferSparkLeafStateless,
  type SovereignBitcoinNetwork,
  type StatelessTickResult
} from "../src/sovereign/index.ts"

function flag(args: ReadonlyArray<string>, name: string): string | undefined {
  const i = args.indexOf(name)
  return i >= 0 && i + 1 < args.length ? args[i + 1] : undefined
}

function intFlag(args: ReadonlyArray<string>, name: string, fallback: number): number {
  const raw = flag(args, name)
  if (raw === undefined) return fallback
  const v = Number(raw)
  return Number.isSafeInteger(v) ? v : fallback
}

function writeStdoutLine(line: string): void {
  process.stdout.write(`${line}\n`)
}

function writeStderrLine(line: string): void {
  process.stderr.write(`${line}\n`)
}

async function allocateFreePort(): Promise<number> {
  const srv = net.createServer()
  await listenLoopbackServer(srv, 0, "127.0.0.1")
  const addr = srv.address()
  const port = typeof addr === "object" && addr ? addr.port : 0
  await closeLoopbackServer(srv)
  return port
}

async function waitForHttpOk(url: string, timeoutMs: number): Promise<void> {
  const deadline = Date.now() + timeoutMs
  let lastError: unknown = null
  while (Date.now() < deadline) {
    try {
      const res = await executeSovereignFetch(url, { signal: AbortSignal.timeout(1_500) })
      if (res.ok) return
    } catch (err) {
      lastError = err
    }
    await sleepMs(200)
  }
  const suffix = lastError instanceof Error ? ` (${lastError.message})` : ""
  throw new Error(`Timed out waiting for ${url} after ${timeoutMs}ms${suffix}`)
}

async function waitForWsReady(wsUrl: string, core: SovereignCoreEngine, timeoutMs: number): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    try {
      const c = await NostrRelayClient.connect(wsUrl, core, 1_000)
      c.close()
      return
    } catch {
      await sleepMs(150)
    }
  }
  throw new Error(`Timed out waiting for Nostr relay ${wsUrl} after ${timeoutMs}ms`)
}

async function runSubprocessStatelessTick(opts: {
  readonly relayUrl: string
  readonly runnerShare: string
  readonly maxBidSats?: number
  readonly dvmPubkeyHex?: string
  readonly mentionPubkeysHex?: ReadonlyArray<string>
  readonly replyToEventId?: string
  readonly taskInstruction?: string
}): Promise<{ readonly exitCode: number; readonly stdout: string; readonly stderr: string; readonly filesWritten: number }> {
  const scriptPath = fileURLToPath(import.meta.url)
  const emptyWorkdir = await fsPromises.mkdtemp(path.join(os.tmpdir(), "oa-sov-zero-disk-"))
  try {
    const cliArgs = [
      "--experimental-strip-types",
      "--no-warnings",
      scriptPath,
      "tick",
      "--relay",
      opts.relayUrl,
      "--share",
      opts.runnerShare
    ]
    if (opts.maxBidSats !== undefined) {
      cliArgs.push("--max-bid-sats", String(opts.maxBidSats))
    }
    if (opts.dvmPubkeyHex) {
      cliArgs.push("--dvm-pubkey", opts.dvmPubkeyHex)
    }
    if (opts.mentionPubkeysHex && opts.mentionPubkeysHex.length > 0) {
      cliArgs.push("--mention", opts.mentionPubkeysHex.join(","))
    }
    if (opts.replyToEventId) {
      cliArgs.push("--reply-to", opts.replyToEventId)
    }
    if (opts.taskInstruction) {
      cliArgs.push("--instruction", opts.taskInstruction)
    }
    const { promise, resolve, reject } = makeDeferredPromise<{
      exitCode: number
      stdout: string
      stderr: string
    }>()
    const child = spawn(process.execPath, cliArgs, {
      cwd: emptyWorkdir,
      env: {
        PATH: readAgentEnvString("PATH") ?? "",
        HOME: emptyWorkdir,
        TMPDIR: emptyWorkdir
      },
      stdio: ["ignore", "pipe", "pipe"]
    })
    const watchdog = startCancellableDeadline(90_000, () => {
      child.kill("SIGKILL")
      reject(new Error("Stateless tick subprocess timed out after 90s"))
    })
    let stdout = ""
    let stderr = ""
    child.stdout.on("data", (d: Buffer) => {
      stdout += d.toString("utf8")
    })
    child.stderr.on("data", (d: Buffer) => {
      stderr += d.toString("utf8")
    })
    child.on("error", (err) => {
      watchdog.cancel()
      reject(err)
    })
    child.on("close", (code) => {
      watchdog.cancel()
      resolve({ exitCode: code ?? 1, stdout: stdout.trim(), stderr: stderr.trim() })
    })
    const res = await promise
    const entries = await fsPromises.readdir(emptyWorkdir)
    return { ...res, filesWritten: entries.length }
  } finally {
    await fsPromises.rm(emptyWorkdir, { recursive: true, force: true })
  }
}

async function main(): Promise<void> {
  const argv = process.argv.slice(2)
  const verb = argv[0]

  if (!verb || verb === "--help" || verb === "-h") {
    writeStdoutLine(
      [
        "Usage: oa-sovereign <command> [options]",
        "",
        "Commands:",
        "  deploy          Deploy 2-of-3 FROSTR Sovereign Agent onto a Nostr relay",
        "  policy-signer   Run headless Share 2 Bifrost + #authority Treasury Signer",
        "  compute-dvm     Run headless NIP-90 Paid Compute DVM (5050 -> 7000 -> 6050)",
        "  tick            Run ONE zero-disk stateless tick (--relay URL --share bfshare1...)",
        "  pay-peer        Send 2-of-3 FROST Spark Bitcoin leaf to a peer agent (--to <pubkey>)",
        "  run-trio        Deploy Alice, Bob, and Carol via Pedersen DKG and run live collaboration",
        "  fund-and-run-trio  Deploy Alice/Bob/Carol on REAL Mainnet Spark/Lightning & emit BOLT11/BTC",
        "  sweep-mainnet   Sweep all real mainnet satoshis from Alice/Bob/Carol/DVM (--to <bolt11|spark>)",
        "  run-mvp-e2e     Full live E2E: Coax Nostr relay + live local LLM + 2 cold ticks + sweep"
      ].join("\n")
    )
    return
  }

  const core = SovereignCoreEngine.loadSync()

  if (verb === "deploy") {
    const relayUrl = flag(argv, "--relay")
    if (!relayUrl) throw new Error("--relay ws://... is required")
    const name = flag(argv, "--name") ?? "SovereignAlpha"
    const about = flag(argv, "--about") ?? "Autonomous FROSTR Sovereign Agent"
    const goal = flag(argv, "--goal") ?? "Research Bitcoin + Nostr protocol improvements and publish concise findings"
    const network = (flag(argv, "--network") ?? "mainnet") as SovereignBitcoinNetwork
    const initialBalanceSats = intFlag(argv, "--balance-sats", 10_000)
    const allowanceSats = intFlag(argv, "--allowance-sats", 5_000)
    const perOperationCapSats = intFlag(argv, "--per-op-sats", 1_000)
    const reserveFloorSats = intFlag(argv, "--reserve-sats", 1_000)
    const nowSec = Math.floor(Date.now() / 1000)

    const { bundle, policySigner, policyRelay } = await deploySovereignAgent({
      relayUrl,
      name,
      about,
      goals: [goal],
      network,
      initialBalanceSats,
      usePedersenDkg: argv.includes("--dkg"),
      policy: {
        allowanceSats,
        perOperationCapSats,
        feeCeilingSats: 100,
        reserveFloorSats,
        warnAtBps: 5000,
        conserveAtBps: 8500,
        startsAtSec: nowSec - 60,
        expiresAtSec: nowSec + 86_400
      },
      core
    })
    writeStdoutLine(JSON.stringify(bundle, null, 2))
    if (!argv.includes("--keep-signer")) {
      policySigner.stop()
      policyRelay.close()
    }
    return
  }

  if (verb === "policy-signer") {
    const relayUrl = flag(argv, "--relay")
    const group = flag(argv, "--group")
    const share = flag(argv, "--share")
    const taprootPk = flag(argv, "--taproot-pk")
    const taprootAddr = flag(argv, "--taproot-addr")
    if (!relayUrl || !group || !share || !taprootPk || !taprootAddr) {
      throw new Error("policy-signer requires --relay, --group, --share, --taproot-pk, --taproot-addr")
    }
    const nowSec = Math.floor(Date.now() / 1000)
    const decodedShare = decodeShareCredential(share)
    const relay = await NostrRelayClient.connect(relayUrl, core, {
      authSecretHex: decodedShare.transportSecretHex
    })
    const signer = new PolicyTreasurySigner({
      core,
      relay,
      group,
      share,
      taprootPubkeyHex: taprootPk,
      taprootAddress: taprootAddr,
      initialBalanceSats: intFlag(argv, "--balance-sats", 10_000),
      policy: {
        allowanceSats: intFlag(argv, "--allowance-sats", 5_000),
        perOperationCapSats: intFlag(argv, "--per-op-sats", 1_000),
        feeCeilingSats: intFlag(argv, "--fee-cap-sats", 100),
        reserveFloorSats: intFlag(argv, "--reserve-sats", 1_000),
        warnAtBps: 5000,
        conserveAtBps: 8500,
        startsAtSec: nowSec - 60,
        expiresAtSec: nowSec + 86_400
      }
    })
    signer.start()
    await signer.publishStatement()
    writeStdoutLine(JSON.stringify({ status: "listening", statement: signer.getStatement() }))
    await once(process, "SIGINT")
    return
  }

  if (verb === "compute-dvm") {
    const relayUrl = flag(argv, "--relay")
    const llmUrl = flag(argv, "--llm-url") ?? "http://127.0.0.1:8091"
    const modelId = flag(argv, "--model") ?? "Qwen3.5-0.8B"
    const priceSats = intFlag(argv, "--price-sats", 250)
    if (!relayUrl) throw new Error("compute-dvm requires --relay ws://...")
    const relay = await NostrRelayClient.connect(relayUrl, core)
    const dvm = new Nip90ComputeDvm({
      core,
      relay,
      backend: makeOpenAiCompatibleBackend({ baseUrl: llmUrl, modelId }),
      priceSats
    })
    dvm.start()
    writeStdoutLine(
      JSON.stringify({
        status: "listening",
        dvmPubkeyHex: dvm.dvmPubkeyHex,
        priceSats: dvm.priceSats,
        paymentDestination: dvm.paymentDestination,
        modelId
      })
    )
    await once(process, "SIGINT")
    return
  }

  if (verb === "tick") {
    const relayUrl = flag(argv, "--relay")
    const share = flag(argv, "--share")
    if (!relayUrl || !share) {
      throw new Error("tick requires ONLY --relay ws://... and --share bfshare1...")
    }
    const maxBid = flag(argv, "--max-bid-sats")
    const dvmPubkeyHex = flag(argv, "--dvm-pubkey")
    const mentionRaw = flag(argv, "--mention")
    const replyToEventId = flag(argv, "--reply-to")
    const taskInstruction = flag(argv, "--instruction")
    const mentionPubkeysHex = mentionRaw
      ? mentionRaw
          .split(",")
          .map((x) => x.trim())
          .filter((x) => x.length > 0)
      : undefined
    const res = await runStatelessSovereignTick({
      relayUrl,
      runnerShareCredential: share,
      ...(maxBid !== undefined ? { maxBidSats: Number(maxBid) } : {}),
      ...(dvmPubkeyHex ? { dvmPubkeyHex } : {}),
      ...(mentionPubkeysHex ? { mentionPubkeysHex } : {}),
      ...(replyToEventId ? { replyToEventId } : {}),
      ...(taskInstruction ? { taskInstruction } : {}),
      core
    })
    writeStdoutLine(JSON.stringify(res, null, 2))
    return
  }

  if (verb === "pay-peer") {
    const relayUrl = flag(argv, "--relay") ?? "wss://relay.openagents.com"
    const share = flag(argv, "--share")
    const recipientAgentPubkeyHex = flag(argv, "--to")
    const amountSats = intFlag(argv, "--sats", 0)
    const memo = flag(argv, "--memo") ?? "Sovereign peer Spark payment"
    const inReplyToEventId = flag(argv, "--reply-to")
    if (!share || !recipientAgentPubkeyHex || amountSats <= 0) {
      throw new Error("pay-peer requires --share <bfshare1...>, --to <agent_pubkey_hex>, --sats <N>")
    }
    const out = await sendPeerSparkPayment({
      relayUrl,
      senderRunnerShareCredential: share,
      recipientAgentPubkeyHex,
      amountSats,
      memo,
      ...(inReplyToEventId ? { inReplyToEventId } : {}),
      core
    })
    writeStdoutLine(JSON.stringify(out, null, 2))
    return
  }

  if (verb === "run-trio") {
    const useLocalRelay = argv.includes("--local-relay")
    let embeddedRelay: Awaited<ReturnType<typeof startEmbeddedNostrRelay>> | null = null
    let llamaChild: ChildProcess | null = null

    try {
      let relayUrl: string
      if (useLocalRelay) {
        embeddedRelay = await startEmbeddedNostrRelay({ core })
        relayUrl = embeddedRelay.url
      } else {
        relayUrl = flag(argv, "--relay") ?? "wss://relay.openagents.com"
      }

      let llmUrl = flag(argv, "--llm-url")
      let modelId = flag(argv, "--model")

      if (!llmUrl) {
        // Prefer live local Psionic Qwen4-35B-A3B Metal server when available
        try {
          const probe = await executeSovereignFetch("http://127.0.0.1:8093/v1/models", {
            signal: AbortSignal.timeout(1_500)
          })
          if (probe.ok) {
            const j = (await probe.json()) as { readonly data?: ReadonlyArray<{ readonly id?: string }> }
            const discovered = j.data?.[0]?.id
            if (discovered) {
              llmUrl = "http://127.0.0.1:8093"
              modelId = modelId ?? discovered
            }
          }
        } catch (err) {
          recordNonFatalError("oa-sovereign", err, "probe-local-qwen4-run-trio")
        }
      }

      if (!llmUrl) {
        const llamaBin =
          flag(argv, "--llama-bin") ?? path.join(os.homedir(), ".openagents", "bin", "llama-server")
        const modelPath =
          flag(argv, "--model-path") ??
          path.join(
            os.homedir(),
            ".openagents",
            "models",
            "inkling-2-mini",
            "Inkling-2-Mini-IQ4_NL.gguf"
          )
        const llmPort = await allocateFreePort()
        llmUrl = `http://127.0.0.1:${llmPort}`
        modelId = modelId ?? "Inkling-2-Mini"
        llamaChild = spawn(
          llamaBin,
          ["-m", modelPath, "--host", "127.0.0.1", "--port", String(llmPort), "-c", "4096"],
          { stdio: ["ignore", "pipe", "pipe"] }
        )
        await waitForHttpOk(`${llmUrl}/health`, 60_000)
      }

      const keepAliveSec = intFlag(argv, "--keep-alive-sec", 0)
      const summary = await deployAndRunSovereignTrio({
        relayUrl,
        backend: makeOpenAiCompatibleBackend({
          baseUrl: llmUrl,
          modelId: modelId ?? "qwen4-35b-a3b"
        }),
        keepAliveMs: keepAliveSec * 1_000,
        onProgress: (line) => {
          writeStderrLine(line)
        },
        executeTick: async (req) => {
          if (argv.includes("--subprocess-ticks")) {
            const proc = await runSubprocessStatelessTick({
              relayUrl: req.relayUrl,
              runnerShare: req.runnerShareCredential,
              dvmPubkeyHex: req.dvmPubkeyHex,
              ...(req.mentionPubkeysHex ? { mentionPubkeysHex: req.mentionPubkeysHex } : {}),
              ...(req.replyToEventId ? { replyToEventId: req.replyToEventId } : {}),
              ...(req.taskInstruction ? { taskInstruction: req.taskInstruction } : {})
            })
            if (proc.exitCode !== 0 || proc.filesWritten !== 0) {
              throw new Error(
                `Zero-disk stateless tick subprocess failed (exit=${proc.exitCode}, files=${proc.filesWritten}): ${proc.stderr}`
              )
            }
            return {
              tick: JSON.parse(proc.stdout) as StatelessTickResult,
              filesWrittenToDisk: proc.filesWritten
            }
          }
          const tick = await runStatelessSovereignTick({
            relayUrl: req.relayUrl,
            runnerShareCredential: req.runnerShareCredential,
            dvmPubkeyHex: req.dvmPubkeyHex,
            ...(req.mentionPubkeysHex ? { mentionPubkeysHex: req.mentionPubkeysHex } : {}),
            ...(req.replyToEventId ? { replyToEventId: req.replyToEventId } : {}),
            ...(req.taskInstruction ? { taskInstruction: req.taskInstruction } : {}),
            core
          })
          return {
            tick,
            filesWrittenToDisk: 0
          }
        },
        core
      })

      writeStdoutLine(JSON.stringify(summary, null, 2))
    } finally {
      if (llamaChild) llamaChild.kill("SIGTERM")
      if (embeddedRelay) await embeddedRelay.close()
    }
    return
  }

  if (verb === "fund-and-run-trio") {
    const relayUrl = flag(argv, "--relay") ?? "wss://relay.openagents.com"
    const fundSats = intFlag(argv, "--fund-sats", 2_000)
    const dvmPriceSats = intFlag(argv, "--dvm-price-sats", 100)
    const waitSec = intFlag(argv, "--wait-sec", 3_600)

    let llmUrl = flag(argv, "--llm-url")
    let modelId = flag(argv, "--model")
    if (!llmUrl) {
      try {
        const probe = await executeSovereignFetch("http://127.0.0.1:8093/v1/models", {
          signal: AbortSignal.timeout(1_500)
        })
        if (probe.ok) {
          const j = (await probe.json()) as {
            readonly data?: ReadonlyArray<{ readonly id?: string }>
          }
          const discovered = j.data?.[0]?.id
          if (discovered) {
            llmUrl = "http://127.0.0.1:8093"
            modelId = modelId ?? discovered
          }
        }
      } catch (err) {
        recordNonFatalError("oa-sovereign", err, "probe-local-qwen4-fund-trio")
      }
    }

    let llamaChild: ChildProcess | null = null
    try {
      if (!llmUrl) {
        const llamaBin =
          flag(argv, "--llama-bin") ?? path.join(os.homedir(), ".openagents", "bin", "llama-server")
        const modelPath =
          flag(argv, "--model-path") ??
          path.join(
            os.homedir(),
            ".openagents",
            "models",
            "inkling-2-mini",
            "Inkling-2-Mini-IQ4_NL.gguf"
          )
        const llmPort = await allocateFreePort()
        llmUrl = `http://127.0.0.1:${llmPort}`
        modelId = modelId ?? "Inkling-2-Mini"
        llamaChild = spawn(
          llamaBin,
          ["-m", modelPath, "--host", "127.0.0.1", "--port", String(llmPort), "-c", "4096"],
          { stdio: ["ignore", "pipe", "pipe"] }
        )
        await waitForHttpOk(`${llmUrl}/health`, 60_000)
      }

      const finalReport = await runLiveMainnetSovereignTrio({
        relayUrl,
        backend: makeOpenAiCompatibleBackend({
          baseUrl: llmUrl,
          modelId: modelId ?? "qwen4-35b-a3b"
        }),
        requiredFundingSats: fundSats,
        dvmPriceSats,
        fundingWaitTimeoutMs: waitSec * 1_000,
        resume: argv.includes("--resume"),
        fresh: argv.includes("--fresh"),
        onFundingReady: (ticket) => {
          writeStdoutLine(`FUNDING_TICKET_JSON:${JSON.stringify(ticket)}`)
        },
        onProgress: (line) => {
          writeStderrLine(line)
        },
        executeTick: async (req) => {
          if (argv.includes("--subprocess-ticks")) {
            const proc = await runSubprocessStatelessTick({
              relayUrl: req.relayUrl,
              runnerShare: req.runnerShareCredential,
              dvmPubkeyHex: req.dvmPubkeyHex,
              ...(req.mentionPubkeysHex ? { mentionPubkeysHex: req.mentionPubkeysHex } : {}),
              ...(req.replyToEventId ? { replyToEventId: req.replyToEventId } : {}),
              ...(req.taskInstruction ? { taskInstruction: req.taskInstruction } : {})
            })
            if (proc.exitCode !== 0 || proc.filesWritten !== 0) {
              throw new Error(
                `Zero-disk stateless tick subprocess failed (exit=${proc.exitCode}, files=${proc.filesWritten}): ${proc.stderr}`
              )
            }
            return {
              tick: JSON.parse(proc.stdout) as StatelessTickResult,
              filesWrittenToDisk: proc.filesWritten
            }
          }
          const tick = await runStatelessSovereignTick({
            relayUrl: req.relayUrl,
            runnerShareCredential: req.runnerShareCredential,
            dvmPubkeyHex: req.dvmPubkeyHex,
            ...(req.mentionPubkeysHex ? { mentionPubkeysHex: req.mentionPubkeysHex } : {}),
            ...(req.replyToEventId ? { replyToEventId: req.replyToEventId } : {}),
            ...(req.taskInstruction ? { taskInstruction: req.taskInstruction } : {}),
            core
          })
          return {
            tick,
            filesWrittenToDisk: 0
          }
        },
        core
      })

      writeStdoutLine(JSON.stringify(finalReport, null, 2))
    } finally {
      if (llamaChild) llamaChild.kill("SIGTERM")
    }
    process.exit(0)
  }

  if (verb === "sweep-mainnet") {
    const dest = flag(argv, "--to")
    if (!dest) {
      throw new Error("sweep-mainnet requires --to <lnbc... | spark1p...>")
    }
    const res = await sweepMainnetTrioWallets({ destination: dest })
    writeStdoutLine(JSON.stringify(res, null, 2))
    process.exit(0)
  }

  if (verb === "run-mvp-e2e") {
    const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "..")
    const nativeRelayBin =
      flag(argv, "--relay-bin") ?? path.join(repoRoot, "protocols", "nostr", "relay", "bin", "relay")
    const llamaBin =
      flag(argv, "--llama-bin") ?? path.join(os.homedir(), ".openagents", "bin", "llama-server")
    const modelPath =
      flag(argv, "--model-path") ??
      path.join(
        os.homedir(),
        ".openagents",
        "models",
        "inkling-2-mini",
        "Inkling-2-Mini-IQ4_NL.gguf"
      )
    const explicitLlmUrl = flag(argv, "--llm-url")

    let relayChild: ChildProcess | null = null
    let embeddedRelay: Awaited<ReturnType<typeof startEmbeddedNostrRelay>> | null = null
    let llamaChild: ChildProcess | null = null
    let dvmRelay: NostrRelayClient | null = null
    let dvm: Nip90ComputeDvm | null = null
    let policyRelay: NostrRelayClient | null = null
    let policySigner: PolicyTreasurySigner | null = null

    try {
      let relayUrl: string
      let relayKind: "coax-native-relay" | "embedded-relay"
      if (await pathExistsAsync(nativeRelayBin)) {
        const relayPort = await allocateFreePort()
        relayUrl = `ws://127.0.0.1:${relayPort}`
        relayChild = spawn(
          nativeRelayBin,
          [
            "--listen",
            "127.0.0.1",
            "--port",
            String(relayPort),
            "--url",
            relayUrl,
            "--rate",
            "5000,5000,5000"
          ],
          { stdio: ["ignore", "pipe", "pipe"] }
        )
        await waitForWsReady(relayUrl, core, 10_000)
        relayKind = "coax-native-relay"
      } else {
        embeddedRelay = await startEmbeddedNostrRelay({ core })
        relayUrl = embeddedRelay.url
        relayKind = "embedded-relay"
      }

      let llmUrl = explicitLlmUrl
      let modelId = flag(argv, "--model") ?? "Inkling-2-Mini"
      if (!llmUrl) {
        if (!(await pathExistsAsync(llamaBin)) || !(await pathExistsAsync(modelPath))) {
          throw new Error(
            `Real LLM binary/model missing (${llamaBin}, ${modelPath}); pass --llm-url`
          )
        }
        const llmPort = await allocateFreePort()
        llmUrl = `http://127.0.0.1:${llmPort}`
        llamaChild = spawn(
          llamaBin,
          [
            "-m",
            modelPath,
            "--host",
            "127.0.0.1",
            "--port",
            String(llmPort),
            "-c",
            "2048"
          ],
          { stdio: ["ignore", "pipe", "pipe"] }
        )
        await waitForHttpOk(`${llmUrl}/health`, 60_000)
      }

      dvmRelay = await NostrRelayClient.connect(relayUrl, core)
      dvm = new Nip90ComputeDvm({
        core,
        relay: dvmRelay,
        backend: makeOpenAiCompatibleBackend({ baseUrl: llmUrl, modelId }),
        priceSats: 250
      })
      dvm.start()

      const nowSec = Math.floor(Date.now() / 1000)
      const usePedersenDkg = !argv.includes("--trusted-dealer")
      const deployed = await deploySovereignAgent({
        relayUrl,
        name: "Sovereign-Genesis-01",
        about: "First zero-disk FROSTR Sovereign Agent buying NIP-90 compute with Bitcoin",
        goals: [
          "Coordinate threshold-signed research updates on Nostr while conserving sovereign Bitcoin treasury"
        ],
        network: "mainnet",
        initialBalanceSats: 10_000,
        usePedersenDkg,
        policy: {
          allowanceSats: 5_000,
          perOperationCapSats: 600,
          feeCeilingSats: 50,
          reserveFloorSats: 1_000,
          warnAtBps: 5000,
          conserveAtBps: 8500,
          startsAtSec: nowSec - 60,
          expiresAtSec: nowSec + 86_400
        },
        core
      })
      policySigner = deployed.policySigner
      policyRelay = deployed.policyRelay

      // Cold Stateless Process #1 (empty cwd/HOME, ONLY --relay and --share)
      const tick1Proc = await runSubprocessStatelessTick({
        relayUrl,
        runnerShare: deployed.bundle.runnerShareCredential
      })
      if (tick1Proc.exitCode !== 0 || tick1Proc.filesWritten !== 0) {
        throw new Error(
          `Tick #1 subprocess failed (exit=${tick1Proc.exitCode}, files=${tick1Proc.filesWritten}): ${tick1Proc.stderr}`
        )
      }
      const tick1 = JSON.parse(tick1Proc.stdout)

      // Native FROST Spark Leaf Vault (#14727): mint relay NIP-VAULT root leaf + stateless off-chain transfer
      await mintRelaySparkVaultRootLeaf({
        relayUrl,
        runnerShareCredential: deployed.bundle.runnerShareCredential,
        core
      })
      const recipientSparkAddr = core.dealThresholdKeyset({
        threshold: 2,
        totalSigners: 2,
        network: "mainnet"
      }).taprootAddress
      const sparkTransfer = await transferSparkLeafStateless({
        relayUrl,
        runnerShareCredential: deployed.bundle.runnerShareCredential,
        recipientAddress: recipientSparkAddr,
        amountSats: 300,
        feeSats: 0,
        reason: "spark_offchain_settlement",
        core
      })

      // Proactive Share Resharing (#14727): Share 2 + Share 3 issue fresh shares, invalidating old Share 1
      const rotated = await rotateSovereignAgentKeyShares({
        relayUrl,
        policySigner,
        coSignerShareCredential: deployed.bundle.guardianShareCredential,
        core
      })
      policyRelay = policySigner.currentRelay

      const oldShareAfterReshareProc = await runSubprocessStatelessTick({
        relayUrl,
        runnerShare: deployed.bundle.runnerShareCredential
      })

      // Cold Stateless Process #2 using reshared Share 1' (resumes encrypted state seamlessly!)
      const tick2Proc = await runSubprocessStatelessTick({
        relayUrl,
        runnerShare: rotated.runnerShareCredential
      })
      if (tick2Proc.exitCode !== 0 || tick2Proc.filesWritten !== 0) {
        throw new Error(
          `Tick #2 subprocess failed (exit=${tick2Proc.exitCode}, files=${tick2Proc.filesWritten}): ${tick2Proc.stderr}`
        )
      }
      const tick2 = JSON.parse(tick2Proc.stdout)

      // Guardian revokes reshared Share 1' and sweeps remaining Bitcoin with Share 3' + Share 2'
      const guardianAddr = core.dealThresholdKeyset({
        threshold: 2,
        totalSigners: 2,
        network: "mainnet"
      }).taprootAddress
      const sweep = await guardianRevokeRunnerAndSweep({
        relayUrl,
        policySigner,
        guardianShareCredential: rotated.guardianShareCredential,
        sweepToAddress: guardianAddr,
        feeSats: 10,
        core
      })

      // Revoked Runner Share 1' can no longer decrypt state or run a tick!
      const revokedProc = await runSubprocessStatelessTick({
        relayUrl,
        runnerShare: rotated.runnerShareCredential
      })

      writeStdoutLine(
        JSON.stringify(
          {
            ok: true,
            relayKind,
            relayUrl,
            llmModel: modelId,
            keyGenerationMode: deployed.bundle.keyGenerationMode,
            agent: {
              npub: deployed.bundle.npub,
              agentPubkeyHex: deployed.bundle.agentPubkeyHex,
              taprootAddress: deployed.bundle.taprootAddress,
              profileEventId: deployed.bundle.profileEventId
            },
            tick1: {
              tickNumber: tick1.tickNumber,
              spentSats: tick1.spentSats,
              feeSats: tick1.feeSats,
              remainingBalanceSats: tick1.remainingBalanceSats,
              filesWrittenToDisk: tick1Proc.filesWritten,
              dvmResponseText: tick1.dvmResponseText,
              publishedNoteEventId: tick1.publishedNoteEventId,
              trajectoryEventId: tick1.trajectoryEventId
            },
            sparkVaultTransfer: {
              transferId: sparkTransfer.transferPackage.transferId,
              amountSats: sparkTransfer.transferPackage.amountSats,
              changeLeafValueSats: sparkTransfer.transferPackage.changeLeaf?.valueSats ?? 0,
              vaultRevision: sparkTransfer.updatedVaultState.revision,
              updatedVaultEventId: sparkTransfer.updatedVaultEventId
            },
            proactiveReshare: {
              preservedAgentPubkey: rotated.agentPubkeyHex === deployed.bundle.agentPubkeyHex,
              preservedTaprootAddress: rotated.taprootAddress === deployed.bundle.taprootAddress,
              oldRunnerBlockedAfterReshare: oldShareAfterReshareProc.exitCode !== 0,
              updatedProfileEventId: rotated.updatedProfileEventId
            },
            tick2AfterReshare: {
              tickNumber: tick2.tickNumber,
              spentSats: tick2.spentSats,
              feeSats: tick2.feeSats,
              remainingBalanceSats: tick2.remainingBalanceSats,
              filesWrittenToDisk: tick2Proc.filesWritten,
              dvmResponseText: tick2.dvmResponseText,
              publishedNoteEventId: tick2.publishedNoteEventId,
              trajectoryEventId: tick2.trajectoryEventId
            },
            guardianSweep: sweep,
            revokedRunnerBlocked: revokedProc.exitCode !== 0
          },
          null,
          2
        )
      )
    } finally {
      dvm?.stop()
      dvmRelay?.close()
      policySigner?.stop()
      policyRelay?.close()
      if (llamaChild) llamaChild.kill("SIGTERM")
      if (relayChild) relayChild.kill("SIGTERM")
      if (embeddedRelay) await embeddedRelay.close()
    }
    return
  }

  if (verb === "dave-daemon") {
    const groupCred =
      flag(argv, "--group") ??
      readAgentEnvString("OA_DAVE_GROUP_CREDENTIAL")
    const runnerShare =
      flag(argv, "--runner-share") ??
      readAgentEnvString("OA_DAVE_RUNNER_SHARE")
    const policyShare =
      flag(argv, "--policy-share") ??
      readAgentEnvString("OA_DAVE_POLICY_SHARE")
    const sparkMnemonic =
      flag(argv, "--spark-mnemonic") ??
      readAgentEnvString("OA_DAVE_SPARK_MNEMONIC")
    const rawSparkNet =
      flag(argv, "--spark-network") ??
      readAgentEnvString("OA_DAVE_SPARK_NETWORK")
    const sparkNetwork = rawSparkNet === "regtest" ? "regtest" : "mainnet"
    const sparkStorageDir =
      flag(argv, "--spark-storage-dir") ??
      readAgentEnvString("OA_DAVE_SPARK_STORAGE_DIR")
    if (!groupCred || !runnerShare) {
      throw new Error(
        "dave-daemon requires --group / OA_DAVE_GROUP_CREDENTIAL and --runner-share / OA_DAVE_RUNNER_SHARE"
      )
    }
    const rawRelays = flag(argv, "--relays") ?? readAgentEnvString("OA_DAVE_RELAYS")
    const relayUrls = rawRelays
      ? rawRelays
          .split(",")
          .map((s) => s.trim())
          .filter(Boolean)
      : undefined
    const healthHost = flag(argv, "--health-host") ?? "127.0.0.1"
    const healthPort = intFlag(argv, "--health-port", 8794)
    const archiveDir =
      flag(argv, "--archive-dir") ??
      path.join(os.homedir(), ".openagents", "sovereign", "dave-archive")
    const maxPerTraceSats = intFlag(argv, "--max-per-trace-sats", 250)
    const maxDailyGlobalSats = intFlag(argv, "--max-daily-sats", 25_000)

    const running = await startDaveDaemonHost({
      groupCredential: groupCred,
      runnerShareCredential: runnerShare,
      ...(policyShare ? { policyShareCredential: policyShare } : {}),
      ...(sparkMnemonic ? { sparkMnemonic, sparkNetwork } : {}),
      ...(sparkStorageDir ? { sparkStorageDir } : {}),
      ...(relayUrls ? { relayUrls } : {}),
      archiveDir,
      explorerIngestUrl: flag(argv, "--explorer-ingest-url") ?? readAgentEnvString("OA_EXPLORER_INGEST_URL"),
      enableExplorerRemoteFlush: readAgentEnvString("OA_EXPLORER_DISABLE_NETWORK") !== "1",
      healthHost,
      healthPort,
      ledgerOptions: {
        maxPerTraceSats,
        maxDailyGlobalSats
      },
      core
    })

    writeStdoutLine(
      JSON.stringify({
        ok: true,
        event: "dave_daemon_started",
        npub: running.npub,
        healthUrl: running.healthUrl,
        relays: running.getHealth().relaysConfigured,
        relaysConnected: running.getHealth().relaysConnected,
        coLocatedPolicySigner: running.getHealth().coLocatedPolicySigner,
        sparkSettlementActive: running.getHealth().sparkSettlementActive,
        sparkBalanceSats: running.getHealth().sparkBalanceSats
      })
    )

    await new Promise<void>((resolve) => {
      const shutdown = () => {
        process.off("SIGINT", shutdown)
        process.off("SIGTERM", shutdown)
        resolve()
      }
      process.on("SIGINT", shutdown)
      process.on("SIGTERM", shutdown)
    })
    await running.stop()
    process.exit(0)
  }

  if (verb === "mainnet-log002") {
    const modelId = flag(argv, "--model") ?? "google/gemini-4-carbon"
    const receipt = await runMainnetUnstoppableAndDaveMission({
      modelId,
      onProgress: (line) => writeStderrLine(line)
    })
    writeStdoutLine(JSON.stringify(receipt, null, 2))
    process.exit(0)
  }

  throw new Error(`Unknown oa-sovereign command: ${verb}`)
}

main().catch((err) => {
  writeStderrLine(err instanceof Error ? err.stack ?? err.message : String(err))
  process.exit(1)
})
