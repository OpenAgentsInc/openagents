/**
 * Live `#capabilities/trace-seller` adapter enabled ONLY in Psionic Code v0.5+
 * (`--conditions=psionic-trace-seller` and `__PSIONIC_FEATURE_TRACE_SELLER__=true`).
 * Physically absent (`0` bytes) from `local-psionic` and `< 0.5.0` `cloud-psionic`.
 * Includes Stage 6 (`PLG-06`, `#14933` Deliverable 1) Writer-Isolated `ATIF` (`kind:3198`) Curator.
 */
import fs from "node:fs"
import os from "node:os"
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
  dispatchTraceSellerToolCall,
  makeLiveTraceSellerLayer,
  runTraceSellerCliArgs,
  TRACE_SELLER_MCP_TOOLS,
  TraceSellerConfigV1Schema,
  TraceSellerOrchestrator,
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
import {
  AtifPluginCuratorError,
  curateAtifTrajectoryToPluginEffect,
  defaultBlueprintSynthesizer,
  sanitizeAtifTrajectoryForCuration
} from "../plugins/atifCuratorEngine.ts"
import { installDefaultFirstPartyPlugin } from "../plugins/defaultCatalog.ts"
import { loadHostTrustLedger, setHostPluginEnablement } from "../plugins/trustStore.ts"
import type {
  WorkspaceTool,
  WorkspaceToolContext,
  WorkspaceToolOutput,
  WorkspaceToolParameters
} from "../tools/workspaceTools.ts"
import {
  buildDaveSlashOutcome,
  ensureSharedAgentIdentitySync,
  refreshMainPsionicWalletAfterSettlement
} from "../traceSeller/daveSlashCommands.ts"
import { PSIONIC_CODE_VERSION } from "../version.ts"
import type {
  AtifCuratedPluginBundle,
  CreateSessionTraceSellerHostOptions,
  CurateAtifTrajectoryToPluginOptions,
  SessionTraceSellerHost,
  TraceSellerCapabilities,
  TraceSellerSlashOutcome
} from "./traceSeller.types.ts"

export type * from "./traceSeller.types.ts"
export {
  AtifPluginCuratorError,
  curateAtifTrajectoryToPluginEffect,
  defaultBlueprintSynthesizer,
  sanitizeAtifTrajectoryForCuration
}

const runTraceBoundary = Effect.runPromiseWith(Context.empty())

export async function curateAtifTrajectoryToPlugin(
  options: CurateAtifTrajectoryToPluginOptions
): Promise<AtifCuratedPluginBundle> {
  return runTraceBoundary(curateAtifTrajectoryToPluginEffect(options))
}

// ---------------------------------------------------------------------------
// Existing Opt-In Trace Seller & Embedded Spark Wallet Host (`v0.5+`)
// ---------------------------------------------------------------------------

let testSimulatedSparkHubOverride: SimulatedSparkHub | undefined
export const setTestSimulatedSparkHub = (hub: SimulatedSparkHub | undefined): void => {
  testSimulatedSparkHubOverride = hub
}

const effectivePsionicVersion = (): string =>
  process.env["PSIONIC_V05_VERSION_OVERRIDE"]?.trim() ||
  process.env["PSIONIC_V04_VERSION_OVERRIDE"]?.trim() ||
  PSIONIC_CODE_VERSION

const resolveSessionTraceSellerDir = (homeDir: string): string =>
  process.env["OA_TRACE_SELLER_HOME"]?.trim() || path.join(homeDir, ".openagents", "trace-seller")

function resolveSessionScanDirs(homeDir: string): ReadonlyArray<string> {
  const explicit = process.env["PSIONIC_SESSIONS_DIR"]?.trim()
  return explicit
    ? [explicit]
    : [
        path.join(homeDir, ".openagents", "psionic-code", "sessions"),
        path.join(homeDir, ".psionic", "sessions"),
        path.join(homeDir, ".openagents", "coder", "sessions")
      ]
}

function readConfigSyncFromDir(dir: string): TraceSellerConfigV1 {
  const cfgPath = path.join(dir, "config.json")
  if (!fs.existsSync(cfgPath)) return defaultTraceSellerConfig()
  try {
    return Schema.decodeUnknownSync(TraceSellerConfigV1Schema)(
      JSON.parse(fs.readFileSync(cfgPath, "utf8"))
    )
  } catch {
    return defaultTraceSellerConfig()
  }
}

function writeConfigSyncToDir(dir: string, cfg: TraceSellerConfigV1): TraceSellerConfigV1 {
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
  const cfgPath = path.join(dir, "config.json")
  const next: TraceSellerConfigV1 = { ...cfg, updatedAtMs: Date.now() }
  const tmp = `${cfgPath}.${process.pid}.tmp`
  fs.writeFileSync(tmp, `${JSON.stringify(next, null, 2)}\n`, { encoding: "utf8", mode: 0o600 })
  fs.renameSync(tmp, cfgPath)
  return next
}

function makeSessionTraceSellerHost(
  options: CreateSessionTraceSellerHostOptions
): SessionTraceSellerHost {
  const effectiveHome = options.homeDir ?? os.homedir()
  const dir = resolveSessionTraceSellerDir(effectiveHome)
  const scanDirs = resolveSessionScanDirs(effectiveHome)
  let activeScope: Scope.Closeable | undefined
  let activeOrchestratorPromise: Promise<TraceSellerOrchestratorShape> | undefined

  const resetOrchestrator = async (): Promise<void> => {
    const prevScope = activeScope
    activeScope = undefined
    activeOrchestratorPromise = undefined
    if (prevScope) await runTraceBoundary(Scope.close(prevScope, Exit.void)).catch(() => undefined)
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
      return Context.get(
        await runTraceBoundary(Layer.buildWithScope(layer, scope)),
        TraceSellerOrchestrator
      )
    })()
    return activeOrchestratorPromise
  }

  const isDisabledInHostPluginLedger = (): boolean => {
    if (options.skipPlugins) return false
    try {
      const ledger = loadHostTrustLedger({ homeDir: effectiveHome })
      if (
        ledger.scopedRules.admin.disabled.includes("psionic/oa-trace-seller") ||
        ledger.scopedRules.user.disabled.includes("psionic/oa-trace-seller") ||
        ledger.scopedRules.profile.disabled.includes("psionic/oa-trace-seller")
      )
        return true
      return (
        ledger.disableAllDefaults === true &&
        !ledger.scopedRules.user.enabled.includes("psionic/oa-trace-seller") &&
        !ledger.scopedRules.admin.enabled.includes("psionic/oa-trace-seller")
      )
    } catch {
      return false
    }
  }
  const isPluginEnabled = (): boolean =>
    isTraceSellerFeatureEnabled(effectivePsionicVersion(), process.env) &&
    !isDisabledInHostPluginLedger() &&
    readConfigSyncFromDir(dir).enabled === true
  const dispatchModTool = (
    toolName: string,
    parsedArgs: Record<string, unknown>
  ): Effect.Effect<unknown, string> =>
    Effect.gen(function* () {
      if (options.getDepth() > 0)
        return yield* Effect.fail(`${toolName} is restricted to the top-level session.`)
      if (!isPluginEnabled())
        return yield* Effect.fail(
          "Trace Seller plugin is currently disabled. Run `/trace-seller enable` or enable `psionic/oa-trace-seller` in `/plugins` first."
        )
      const orchestrator = yield* Effect.tryPromise({
        try: () => getOrBootOrchestrator(),
        catch: (err) => (err instanceof Error ? err.message : String(err))
      })
      return yield* dispatchTraceSellerToolCall(orchestrator, toolName, parsedArgs).pipe(
        Effect.tap(() =>
          toolName === "dave_sell" || toolName === "trace_seller_sell"
            ? Effect.promise(() =>
                refreshMainPsionicWalletAfterSettlement({
                  dir,
                  isSimulated: Boolean(testSimulatedSparkHubOverride)
                })
              )
            : Effect.void
        ),
        Effect.mapError((err) =>
          err instanceof Error
            ? err.message
            : typeof err === "object" && err !== null && "message" in err
              ? String((err as { readonly message: unknown }).message)
              : String(err)
        )
      )
    })

  const tools: ReadonlyArray<WorkspaceTool> = TRACE_SELLER_MCP_TOOLS.map((spec) => {
    const readOnly =
      spec.name === "trace_seller_status" ||
      spec.name === "trace_seller_scan" ||
      spec.name === "spark_wallet_status" ||
      spec.name === "dave_discover"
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
      summarizeArgs: (raw) =>
        !raw.trim() || raw.trim() === "{}" ? spec.name : `${spec.name} ${raw.trim().slice(0, 64)}`,
      executeRaw: (rawArgs, context) =>
        Effect.gen(function* () {
          if (options.getDepth() > 0)
            return {
              ok: false,
              preview: "forbidden in subagent",
              content: `Error: ${spec.name} is restricted to the top-level session.`
            } satisfies WorkspaceToolOutput
          if (!isPluginEnabled())
            return {
              ok: false,
              preview: "plugin disabled",
              content:
                "Error: Trace Seller plugin is currently disabled. Ask the user to run `/trace-seller enable` first."
            } satisfies WorkspaceToolOutput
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
            if (!approvalHandler)
              return {
                ok: false,
                preview: "approval required",
                content:
                  "Refused outbound Spark Bitcoin withdrawal without interactive user confirmation."
              } satisfies WorkspaceToolOutput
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
            if (decision.kind === "deny")
              return {
                ok: false,
                preview: "denied by user",
                content:
                  decision.feedback?.trim() || "User declined the outbound Spark wallet withdrawal."
              } satisfies WorkspaceToolOutput
          }
          const orchestrator = yield* Effect.promise(() => getOrBootOrchestrator())
          return yield* dispatchTraceSellerToolCall(orchestrator, spec.name, parsedArgs).pipe(
            Effect.tap(() =>
              spec.name === "dave_sell" || spec.name === "trace_seller_sell"
                ? Effect.promise(() =>
                    refreshMainPsionicWalletAfterSettlement({
                      dir,
                      isSimulated: Boolean(testSimulatedSparkHubOverride)
                    })
                  )
                : Effect.void
            ),
            Effect.map((payload): WorkspaceToolOutput => ({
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
              return Effect.succeed<WorkspaceToolOutput>({
                ok: false,
                preview: `${spec.name} failed`,
                content: `Error: ${msg}`
              })
            })
          )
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
        "## Opt-In Trace Seller, Sovereign Agent #4 (Dave) & Spark Wallet (v0.5+)",
        `- Standing terms accepted: \`${cfg.acceptedTermsVersion ?? "none"}\` (default visibility: \`${cfg.defaultVisibility}\`, shared agent \`${cfg.agentNpub ?? "uninitialized"}\`).`,
        "- Available tools: `dave_discover`, `dave_negotiate`, `dave_sell`, `trace_seller_status`, `trace_seller_scan`, `trace_seller_prepare`, `trace_seller_estimate`, `trace_seller_sell`, `spark_wallet_status`, `spark_wallet_withdraw`.",
        "- Workflow: scan local sessions -> deterministically scrub & stage ATIF-v2.0 (`private` training-only or `public` `+25%` `CC-BY-4.0`) -> negotiate directly with Sovereign Agent #4 (**Dave**) over multi-relay `NIP-44 v2` (`dave_negotiate`) -> sign `kind: 31920` agreement & settle instant `0`-fee Bitcoin sats over Spark L2 (`dave_sell`) into `/wallet`. Outbound `spark_wallet_withdraw` always requires explicit user confirmation."
      ].join("\n")
    },
    executeTraceSellerSlashSync: (rawArgs: string): TraceSellerSlashOutcome => {
      const tokens = rawArgs
        .trim()
        .split(/\s+/)
        .filter((t) => t.length > 0)
      const sub = (tokens[0] ?? "status").toLowerCase()
      if (sub === "terms") return { kind: "output", text: TRACE_PURCHASE_TERMS_V1_MARKDOWN }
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
        const attrArg = tokens.find((t) => t === "npub" || t === "anonymous" || t === "none") as
          | TraceAttribution
          | undefined
        const id = ensureSharedAgentIdentitySync(dir, prev)
        const updated = writeConfigSyncToDir(dir, {
          ...prev,
          enabled: true,
          defaultVisibility: visArg ?? prev.defaultVisibility,
          defaultAttribution: attrArg ?? prev.defaultAttribution,
          network: tokens.includes("--regtest") ? "regtest" : prev.network,
          acceptedTermsVersion: TRACE_PURCHASE_TERMS_VERSION,
          acceptedTermsSha256: TRACE_PURCHASE_TERMS_V1_SHA256,
          acceptedTermsAtMs: Date.now(),
          agentPubkeyHex: id.pubkeyHex,
          agentNpub: id.npub
        })
        if (!options.skipPlugins) {
          try {
            installDefaultFirstPartyPlugin("psionic/oa-trace-seller", {
              homeDir: effectiveHome,
              enable: true,
              approveCapabilities: true
            })
          } catch {
            /* ignore */
          }
        }
        void resetOrchestrator()
        options.onPluginStateChanged?.()
        return {
          kind: "output",
          text: [
            `Trace Seller enabled (terms ${updated.acceptedTermsVersion} accepted).`,
            `Agent NIP-06 identity: ${updated.agentNpub}`,
            `Default visibility: ${updated.defaultVisibility} (${updated.defaultVisibility === "public" ? "+25% CC-BY-4.0 bonus" : "OpenAgents training/eval only"})`,
            "Run `/sell-traces` to scan, redact, estimate, and sell eligible coding traces for Bitcoin."
          ].join("\n")
        }
      }
      if (sub === "disable") {
        writeConfigSyncToDir(dir, { ...readConfigSyncFromDir(dir), enabled: false })
        if (!options.skipPlugins) {
          try {
            setHostPluginEnablement(
              { pluginId: "psionic/oa-trace-seller", scope: "user", enabled: false },
              { homeDir: effectiveHome }
            )
          } catch {
            /* ignore */
          }
        }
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
          "Usage: /trace-seller [status|terms|enable [private|public]|disable]"
        ].join("\n")
      }
    },
    executeSellTracesSlashSync: (rawArgs: string): TraceSellerSlashOutcome => {
      if (!isPluginEnabled()) {
        return {
          kind: "output",
          text: `Trace Seller is an opt-in v0.5+ plugin and is currently disabled.\nReview terms with \`/trace-seller terms\` and enable with \`/trace-seller enable\` (accepts ${TRACE_PURCHASE_TERMS_VERSION}).`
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
          `Use the Trace Seller tools to scan my local coding sessions (\`trace_seller_scan\`), prepare/redact eligible unsold traces with \`visibility: "${visHint}"\` (\`trace_seller_prepare\`), fetch a signed Bitcoin quote in sats (\`trace_seller_estimate\` or \`dave_negotiate\`), and complete the sale (\`trace_seller_sell\` or \`dave_sell\`) into my embedded Spark wallet.`,
          trimmed ? `Additional user instructions: ${trimmed}` : ""
        ]
          .filter(Boolean)
          .join("\n")
      }
    },
    executeDaveSlashSync: (rawArgs: string): TraceSellerSlashOutcome =>
      buildDaveSlashOutcome({
        rawArgs,
        isEnabled: isPluginEnabled(),
        defaultVisibility: readConfigSyncFromDir(dir).defaultVisibility
      }),
    dispatchModTool,
    dispose: resetOrchestrator
  }
}

export const traceSellerCapabilities: TraceSellerCapabilities = {
  get traceSellerEnabled(): boolean {
    return isTraceSellerFeatureEnabled(effectivePsionicVersion(), process.env)
  },
  getBuiltinSlashCommands() {
    if (!isTraceSellerFeatureEnabled(effectivePsionicVersion(), process.env)) return []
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
      },
      {
        name: "dave",
        kind: "prompt",
        description:
          "Chat & negotiate with Sovereign Agent #4 (Dave) over Nostr to sell ATIF-v2.0 traces for instant Spark L2 sats",
        argumentHint: "[discover|private|public|<message>]"
      },
      {
        name: "broker",
        kind: "prompt",
        description:
          "Alias for /dave — negotiate coding trace sales with Sovereign Agent #4 (Dave)",
        argumentHint: "[discover|private|public|<message>]"
      }
    ]
  },
  createSessionTraceSellerHost(options) {
    return options.getDepth() > 0 ||
      !isTraceSellerFeatureEnabled(effectivePsionicVersion(), process.env)
      ? undefined
      : makeSessionTraceSellerHost(options)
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
    if (res.stdout) (res.exitCode === 0 ? process.stdout : process.stderr).write(`${res.stdout}\n`)
    return res.exitCode
  },
  async curateAtifTrajectoryToPlugin(options) {
    return isTraceSellerFeatureEnabled(effectivePsionicVersion(), process.env)
      ? curateAtifTrajectoryToPlugin(options)
      : null
  }
}
