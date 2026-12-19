/**
 * Live `#capabilities/trace-seller` adapter enabled ONLY in Psionic Code v0.4+
 * (`--conditions=psionic-trace-seller` and `__PSIONIC_FEATURE_TRACE_SELLER__=true`).
 *
 * Physically absent (0 bytes) from BOTH v0.2 (`local-psionic`) AND v0.3 (`0.3.x` `cloud`).
 */
import fs from "node:fs"
import path from "node:path"
import {
  TRACE_PURCHASE_TERMS_V1_MARKDOWN,
  TRACE_PURCHASE_TERMS_V1_SHA256,
  TRACE_PURCHASE_TERMS_VERSION,
  type TraceAttribution,
  type TraceVisibility
} from "@openagentsinc/shared/trace-broker.ts"
import {
  defaultTraceSellerConfig,
  deriveNip06AgentIdentity,
  dispatchTraceSellerToolCall,
  generateBip39Mnemonic12,
  makeLiveTraceSellerLayer,
  openMnemonicEnvelope,
  runTraceSellerCliArgs,
  sealMnemonicEnvelope,
  TRACE_SELLER_MCP_TOOLS,
  TraceSellerConfigV1Schema,
  TraceSellerOrchestrator,
  type EncryptedSeedEnvelopeV1,
  type SimulatedSparkHub,
  type TraceSellerConfigV1,
  type TraceSellerOrchestratorShape
} from "@openagentsinc/trace-seller"
import * as Context from "effect/Context"
import * as Effect from "effect/Effect"
import * as Exit from "effect/Exit"
import * as Layer from "effect/Layer"
import * as Schema from "effect/Schema"
import * as Scope from "effect/Scope"
import {
  normalizeToolApprovalDecision,
  type StructuredToolApprovalHandler
} from "../chat/permissions.ts"
import { isTraceSellerFeatureEnabled } from "../features.ts"
import type {
  WorkspaceTool,
  WorkspaceToolContext,
  WorkspaceToolOutput,
  WorkspaceToolParameters
} from "../tools/workspaceTools.ts"
import { PSIONIC_CODE_VERSION } from "../version.ts"
import type {
  CreateSessionTraceSellerHostOptions,
  SessionTraceSellerHost,
  TraceSellerCapabilities,
  TraceSellerSlashOutcome
} from "./traceSeller.types.ts"

let testSimulatedSparkHubOverride: SimulatedSparkHub | undefined

export function setTestSimulatedSparkHub(hub: SimulatedSparkHub | undefined): void {
  testSimulatedSparkHubOverride = hub
}

function effectivePsionicVersion(): string {
  return (
    process.env["PSIONIC_V05_VERSION_OVERRIDE"]?.trim() ||
    process.env["PSIONIC_V04_VERSION_OVERRIDE"]?.trim() ||
    PSIONIC_CODE_VERSION
  )
}

function resolveSessionTraceSellerDir(homeDir: string): string {
  return (
    process.env["OA_TRACE_SELLER_HOME"]?.trim() ||
    path.join(homeDir, ".openagents", "trace-seller")
  )
}

function resolveSessionScanDirs(homeDir: string): ReadonlyArray<string> {
  const explicit = process.env["PSIONIC_SESSIONS_DIR"]?.trim()
  if (explicit) return [explicit]
  return [
    path.join(homeDir, ".openagents", "psionic-code", "sessions"),
    path.join(homeDir, ".psionic", "sessions"),
    path.join(homeDir, ".openagents", "coder", "sessions")
  ]
}

function readConfigSyncFromDir(dir: string): TraceSellerConfigV1 {
  const cfgPath = path.join(dir, "config.json")
  if (!fs.existsSync(cfgPath)) return defaultTraceSellerConfig()
  try {
    const raw = JSON.parse(fs.readFileSync(cfgPath, "utf8"))
    return Schema.decodeUnknownSync(TraceSellerConfigV1Schema)(raw)
  } catch {
    return defaultTraceSellerConfig()
  }
}

function writeConfigSyncToDir(dir: string, cfg: TraceSellerConfigV1): TraceSellerConfigV1 {
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
  const cfgPath = path.join(dir, "config.json")
  const next: TraceSellerConfigV1 = { ...cfg, updatedAtMs: Date.now() }
  const tmp = `${cfgPath}.${process.pid}.tmp`
  fs.writeFileSync(tmp, `${JSON.stringify(next, null, 2)}\n`, {
    encoding: "utf8",
    mode: 0o600
  })
  fs.renameSync(tmp, cfgPath)
  return next
}

function ensureAgentPubkeyOnEnableSync(
  dir: string,
  prev: TraceSellerConfigV1
): { readonly pubkeyHex: string; readonly npub: string } {
  if (prev.agentPubkeyHex && prev.agentNpub) {
    return { pubkeyHex: prev.agentPubkeyHex, npub: prev.agentNpub }
  }
  const passphrase = process.env["OA_WALLET_PASSPHRASE"]
  const encPath = path.join(dir, "wallet-seed.enc")
  if (!fs.existsSync(encPath)) {
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
    const mnemonic = generateBip39Mnemonic12()
    const envelope = sealMnemonicEnvelope(mnemonic, passphrase)
    try {
      fs.writeFileSync(encPath, `${JSON.stringify(envelope, null, 2)}\n`, {
        encoding: "utf8",
        mode: 0o600,
        flag: "wx"
      })
      const id = deriveNip06AgentIdentity(mnemonic, 0)
      return { pubkeyHex: id.pubkeyHex, npub: id.npub }
    } catch {
      // fall through if concurrently created
    }
  }
  const raw = JSON.parse(fs.readFileSync(encPath, "utf8")) as EncryptedSeedEnvelopeV1
  const mnemonic = openMnemonicEnvelope(raw, passphrase)
  const id = deriveNip06AgentIdentity(mnemonic, 0)
  return { pubkeyHex: id.pubkeyHex, npub: id.npub }
}

function makeSessionTraceSellerHost(
  options: CreateSessionTraceSellerHostOptions
): SessionTraceSellerHost {
  const osMod = process.getBuiltinModule("node:os") as typeof import("node:os")
  const effectiveHome = options.homeDir ?? osMod.homedir()
  const dir = resolveSessionTraceSellerDir(effectiveHome)
  const scanDirs = resolveSessionScanDirs(effectiveHome)

  let activeScope: Scope.Closeable | undefined
  let activeOrchestratorPromise: Promise<TraceSellerOrchestratorShape> | undefined
  const runTraceBoundary = Effect.runPromiseWith(Context.empty())

  const resetOrchestrator = async (): Promise<void> => {
    const prevScope = activeScope
    activeScope = undefined
    activeOrchestratorPromise = undefined
    if (prevScope) {
      await runTraceBoundary(Scope.close(prevScope, Exit.void)).catch(() => undefined)
    }
  }

  const getOrBootOrchestrator = (): Promise<TraceSellerOrchestratorShape> => {
    if (activeOrchestratorPromise) return activeOrchestratorPromise
    activeOrchestratorPromise = (async () => {
      const scope = await runTraceBoundary(Scope.make())
      activeScope = scope
      const cloudAuth = options.getCloudAuth()
      const layer = await makeLiveTraceSellerLayer({
        traceSellerDir: dir,
        sessionDirs: scanDirs,
        psionicVersion: effectivePsionicVersion(),
        brokerBaseUrl:
          process.env["OPENAGENTS_BROKER_URL"]?.trim() ||
          cloudAuth?.origin ||
          readConfigSyncFromDir(dir).brokerBaseUrl,
        getAuthToken: () =>
          options.getCloudAuth()?.accessToken ??
          process.env["OPENAGENTS_API_KEY"]?.trim() ??
          process.env["OA_API_KEY"]?.trim(),
        fetchImpl: options.getFetchImpl(),
        simulatedHub: testSimulatedSparkHubOverride,
        simulatedWalletId: "psionic-seller-wallet"
      })
      const ctx = await runTraceBoundary(Layer.buildWithScope(layer, scope))
      return Context.get(ctx, TraceSellerOrchestrator)
    })()
    return activeOrchestratorPromise
  }

  const isPluginEnabled = (): boolean => {
    if (!isTraceSellerFeatureEnabled(effectivePsionicVersion(), process.env)) return false
    return readConfigSyncFromDir(dir).enabled === true
  }

  const tools: ReadonlyArray<WorkspaceTool> = TRACE_SELLER_MCP_TOOLS.map((spec) => {
    const readOnly = spec.name === "trace_seller_status" || spec.name === "trace_seller_scan" || spec.name === "spark_wallet_status"
    const isWithdraw = spec.name === "spark_wallet_withdraw"

    return {
      name: spec.name,
      description: spec.description,
      origin: "builtin",
      parameters: spec.inputSchema as unknown as WorkspaceToolParameters,
      readOnly,
      concurrencySafe: readOnly,
      destructive: isWithdraw,
      isEnabled: () => options.getDepth() === 0 && isPluginEnabled(),
      isConcurrencySafe: () => readOnly,
      isReadOnly: () => readOnly,
      isDestructive: () => isWithdraw,
      summarizeArgs: (raw) => {
        if (!raw.trim() || raw.trim() === "{}") return spec.name
        return `${spec.name} ${raw.trim().slice(0, 64)}`
      },
      executeRaw: (rawArgs, context) =>
        Effect.gen(function* () {
          if (options.getDepth() > 0) {
            return {
              ok: false,
              preview: "forbidden in subagent",
              content: `Error: ${spec.name} is restricted to the top-level session.`
            } satisfies WorkspaceToolOutput
          }
          if (!isPluginEnabled()) {
            return {
              ok: false,
              preview: "plugin disabled",
              content:
                "Error: Trace Seller plugin is currently disabled. Ask the user to run `/trace-seller enable` first."
            } satisfies WorkspaceToolOutput
          }

          let parsedArgs: Record<string, unknown> = {}
          try {
            parsedArgs = JSON.parse(rawArgs.trim() || "{}") as Record<string, unknown>
          } catch {
            return {
              ok: false,
              preview: "invalid JSON arguments",
              content: `Error: invalid JSON arguments passed to ${spec.name}.`
            } satisfies WorkspaceToolOutput
          }

          if (isWithdraw && options.getPermissionMode() !== "bypassPermissions") {
            const ctxWithHook = context as WorkspaceToolContext & {
              readonly onApprovalRequest?: StructuredToolApprovalHandler | undefined
            }
            const approvalHandler =
              ctxWithHook.onApprovalRequest ?? options.getActiveApprovalHandler()
            if (!approvalHandler) {
              return {
                ok: false,
                preview: "approval required",
                content:
                  "Refused outbound Spark Bitcoin withdrawal without interactive user confirmation."
              } satisfies WorkspaceToolOutput
            }
            const dest = String(parsedArgs["destination"] ?? "")
            const amt =
              typeof parsedArgs["amountSats"] === "number"
                ? `${parsedArgs["amountSats"]} sats`
                : "invoice-encoded sats"
            const decision = normalizeToolApprovalDecision(
              yield* Effect.promise(() =>
                approvalHandler({
                  toolName: spec.name,
                  summary: `Withdraw ${amt} from Spark wallet to ${dest.slice(0, 40)}`,
                  rawArgs: JSON.stringify(parsedArgs),
                  reason: `Outbound Bitcoin transfer (${amt}) to destination: ${dest}`
                })
              )
            )
            if (decision.kind === "deny") {
              return {
                ok: false,
                preview: "denied by user",
                content:
                  decision.feedback?.trim() ||
                  "User declined the outbound Spark wallet withdrawal."
              } satisfies WorkspaceToolOutput
            }
          }

          const orchestrator = yield* Effect.promise(() => getOrBootOrchestrator())
          const result = yield* dispatchTraceSellerToolCall(
            orchestrator,
            spec.name,
            parsedArgs
          ).pipe(
            Effect.map((payload) => ({
              ok: true,
              preview: `${spec.name} ok`,
              content: JSON.stringify(payload, null, 2)
            })),
            Effect.catch((err) => {
              const msg =
                err instanceof Error
                  ? err.message
                  : typeof err === "object" && err !== null && "message" in err
                    ? String((err as { readonly message: unknown }).message)
                    : String(err)
              return Effect.succeed({
                ok: false,
                preview: `${spec.name} failed`,
                content: `Error: ${msg}`
              })
            })
          )
          return result satisfies WorkspaceToolOutput
        })
    } satisfies WorkspaceTool
  })

  return {
    isPluginEnabled,
    getTools: () => tools,
    formatPromptSection: () => {
      if (!isPluginEnabled()) return ""
      const cfg = readConfigSyncFromDir(dir)
      return [
        "## Opt-In Trace Seller & Embedded Spark Wallet (v0.5+)",
        `- Standing terms accepted: \`${cfg.acceptedTermsVersion ?? "none"}\` (default visibility: \`${cfg.defaultVisibility}\`, agent \`${cfg.agentNpub ?? "uninitialized"}\`).`,
        "- Available tools: `trace_seller_status`, `trace_seller_scan`, `trace_seller_prepare`, `trace_seller_estimate`, `trace_seller_sell`, `spark_wallet_status`, `spark_wallet_withdraw`.",
        "- Workflow: scan local sessions -> deterministically scrub & stage ATIF-v2.0 (`private` training-only or `public` `+25%` `CC-BY-4.0`) -> get signed sats estimate -> auto-sign `kind: 31920` agreement & settle BOLT11 sats to the embedded Spark wallet. Outbound `spark_wallet_withdraw` always requires explicit user confirmation."
      ].join("\n")
    },
    executeTraceSellerSlashSync: (rawArgs: string): TraceSellerSlashOutcome => {
      const tokens = rawArgs
        .trim()
        .split(/\s+/)
        .filter((t) => t.length > 0)
      const sub = (tokens[0] ?? "status").toLowerCase()

      if (sub === "terms") {
        return { kind: "output", text: TRACE_PURCHASE_TERMS_V1_MARKDOWN }
      }
      if (sub === "enable") {
        if (!isTraceSellerFeatureEnabled(effectivePsionicVersion(), process.env)) {
          return {
            kind: "output",
            text: `Trace Seller requires Psionic Code >= 0.5.0 (detected ${effectivePsionicVersion()}).`
          }
        }
        const prev = readConfigSyncFromDir(dir)
        const visArg = tokens.find((t) => t === "public" || t === "private") as
          | TraceVisibility
          | undefined
        const attrArg = tokens.find(
          (t) => t === "npub" || t === "anonymous" || t === "none"
        ) as TraceAttribution | undefined
        const netArg = tokens.includes("--regtest") ? "regtest" : prev.network
        const id = ensureAgentPubkeyOnEnableSync(dir, prev)
        const updated = writeConfigSyncToDir(dir, {
          ...prev,
          enabled: true,
          defaultVisibility: visArg ?? prev.defaultVisibility,
          defaultAttribution: attrArg ?? prev.defaultAttribution,
          network: netArg,
          acceptedTermsVersion: TRACE_PURCHASE_TERMS_VERSION,
          acceptedTermsSha256: TRACE_PURCHASE_TERMS_V1_SHA256,
          acceptedTermsAtMs: Date.now(),
          agentPubkeyHex: id.pubkeyHex,
          agentNpub: id.npub
        })
        void resetOrchestrator()
        options.onPluginStateChanged?.()
        return {
          kind: "output",
          text: [
            `Trace Seller enabled (terms ${updated.acceptedTermsVersion} accepted).`,
            `Agent NIP-06 identity: ${updated.agentNpub}`,
            `Default visibility: ${updated.defaultVisibility} (${updated.defaultVisibility === "public" ? "+25% CC-BY-4.0 bonus" : "OpenAgents training/eval only"})`,
            `Run \`/sell-traces\` to scan, redact, estimate, and sell eligible coding traces for Bitcoin.`
          ].join("\n")
        }
      }
      if (sub === "disable") {
        const prev = readConfigSyncFromDir(dir)
        writeConfigSyncToDir(dir, { ...prev, enabled: false })
        void resetOrchestrator()
        options.onPluginStateChanged?.()
        return {
          kind: "output",
          text: "Trace Seller plugin disabled. Trace Seller & Spark wallet tools are now unmounted."
        }
      }

      const cfg = readConfigSyncFromDir(dir)
      return {
        kind: "output",
        text: [
          `Trace Seller: ${cfg.enabled ? "ENABLED" : "DISABLED (opt-in)"}`,
          `Accepted terms: ${cfg.acceptedTermsVersion ?? "none"}`,
          `Default visibility: ${cfg.defaultVisibility}`,
          `Spark network: ${cfg.network}`,
          `Agent npub: ${cfg.agentNpub ?? "not initialized"}`,
          `Usage: /trace-seller [status|terms|enable [private|public]|disable]`
        ].join("\n")
      }
    },
    executeSellTracesSlashSync: (rawArgs: string): TraceSellerSlashOutcome => {
      if (!isPluginEnabled()) {
        return {
          kind: "output",
          text: [
            "Trace Seller is an opt-in v0.5+ plugin and is currently disabled.",
            `Review terms with \`/trace-seller terms\` and enable with \`/trace-seller enable\` (accepts ${TRACE_PURCHASE_TERMS_VERSION}).`
          ].join("\n")
        }
      }
      const trimmed = rawArgs.trim()
      const visHint = /\bpublic\b/i.test(trimmed)
        ? "public"
        : /\bprivate\b/i.test(trimmed)
          ? "private"
          : readConfigSyncFromDir(dir).defaultVisibility
      return {
        kind: "prompt",
        prompt: [
          `Use the Trace Seller tools to scan my local coding sessions (\`trace_seller_scan\`), prepare/redact eligible unsold traces with \`visibility: "${visHint}"\` (\`trace_seller_prepare\`), fetch a signed Bitcoin quote in sats (\`trace_seller_estimate\`), and complete the sale (\`trace_seller_sell\`) into my embedded Spark wallet.`,
          trimmed ? `Additional user instructions: ${trimmed}` : ""
        ]
          .filter(Boolean)
          .join("\n")
      }
    },
    dispose: resetOrchestrator
  }
}

export const traceSellerCapabilities: TraceSellerCapabilities = {
  get traceSellerEnabled(): boolean {
    return isTraceSellerFeatureEnabled(effectivePsionicVersion(), process.env)
  },

  getBuiltinSlashCommands() {
    if (!isTraceSellerFeatureEnabled(effectivePsionicVersion(), process.env)) {
      return []
    }
    return [
      {
        name: "trace-seller",
        kind: "local",
        description:
          "Enable, disable, or inspect the opt-in Trace Seller plugin & embedded Spark Bitcoin wallet",
        argumentHint: "[status|terms|enable|disable]"
      },
      {
        name: "sell-traces",
        kind: "prompt",
        description:
          "Scan, redact, quote, and sell local ATIF-v2.0 coding traces to OpenAgents for Bitcoin (Spark)",
        argumentHint: "[private|public]"
      }
    ]
  },

  createSessionTraceSellerHost(options) {
    if (options.getDepth() > 0) return undefined
    if (!isTraceSellerFeatureEnabled(effectivePsionicVersion(), process.env)) return undefined
    return makeSessionTraceSellerHost(options)
  },

  async runCliSubcommand(argv) {
    if (!isTraceSellerFeatureEnabled(effectivePsionicVersion(), process.env)) {
      process.stderr.write(
        `trace-seller requires Psionic Code >= 0.5.0 (detected ${effectivePsionicVersion()}).\n`
      )
      return 2
    }
    const res = await runTraceSellerCliArgs(argv, {
      psionicVersion: effectivePsionicVersion(),
      simulatedHub: testSimulatedSparkHubOverride
    })
    if (res.stdout) {
      ;(res.exitCode === 0 ? process.stdout : process.stderr).write(`${res.stdout}\n`)
    }
    return res.exitCode
  }
}
