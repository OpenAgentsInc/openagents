#!/usr/bin/env node
/**
 * Thin-Core Anti-Bloat CI Guardrails (`TC-01` / `#14954`, Epic `#14960`).
 *
 * Mechanically enforces Psionic Code & `@openagentsinc/agent` core budgets:
 *   1. Shrinking non-test `.ts`/`.tsx` file-size ratchet (`<= 2,000` LOC) across
 *      `apps/psionic-code/src/` and `packages/agent/src/` with partitioned Wave-2
 *      burn-down allowlists (`allowlist-tc02-files.json` + `allowlist-tc03-files.json`).
 *   2. TypeScript AST interior `Effect.run*` / `Effect.run*With` / `ManagedRuntime.make`
 *      ratchet across non-test `.ts`/`.tsx` in `apps/psionic-code/src/` and
 *      `packages/agent/src/`, enforcing frozen `ROOT_EDGE_RUNNER_ALLOWLIST` +
 *      partitioned burn-down allowlists (`0` unallowlisted escapes or substitutions).
 *   3. Core vertical-bloat boundary lint blocking chat-platform SDKs, browser automation
 *      engines, vertical SaaS SDKs, and cosmetic image libraries from core manifests
 *      and `src/` trees.
 *   4. Runtime dependency ceiling (`<= 9` dependencies in `apps/psionic-code/package.json`).
 *   5. Optional CLI cold-start benchmark (`--bench-cold-start`): 1 warmup + 5 timed runs
 *      of `bun apps/psionic-code/src/cli.ts --version` and `--help` (`< 150 ms` median).
 */
import { spawnSync } from "node:child_process"
import fs from "node:fs"
import path from "node:path"
import { performance } from "node:perf_hooks"
import { fileURLToPath, pathToFileURL } from "node:url"
import ts from "typescript"

export const MAX_CORE_FILE_LINES = 2000
export const MAX_PSIONIC_CODE_DEPENDENCIES = 9
export const MAX_CLI_COLD_START_MEDIAN_MS = 150
export const MAX_STATEMENTS_PER_LINE = 3
export const MAX_TURN0_LIVE_HEADLESS_CHARS_BASELINE = 16480
export const MAX_TURN0_LIVE_LEAN_CHARS_BASELINE = 19820

export const DIRECT_EFFECT_RUN_METHODS = new Set([
  "runPromise",
  "runPromiseExit",
  "runSync",
  "runSyncExit",
  "runFork",
  "runCallback"
])

export const CONTEXT_BOUND_EFFECT_RUN_METHODS = new Set([
  "runPromiseWith",
  "runPromiseExitWith",
  "runSyncWith",
  "runSyncExitWith",
  "runForkWith",
  "runCallbackWith"
])

/**
 * Frozen permanent root OS process entrypoints and context-bound transport/worker/UI
 * boundary runners (`7b15360f07` baseline). Never add files or raise per-file counts.
 */
export const ROOT_EDGE_RUNNER_ALLOWLIST = Object.freeze({
  // Root OS process entrypoints
  "apps/psionic-code/src/cli.ts": Object.freeze({
    directRun: 1,
    runWith: 1,
    managedRuntime: 0,
    runMain: 1
  }),
  "packages/agent/src/runner/psionicRunnerHost.ts": Object.freeze({
    directRun: 1,
    runWith: 0,
    managedRuntime: 0,
    runMain: 1
  }),

  // Context-bound edge / transport / UI / worker bridges (`apps/psionic-code/src/`)
  "apps/psionic-code/src/capabilities/traceSeller.live.ts": Object.freeze({
    directRun: 0,
    runWith: 1,
    managedRuntime: 0,
    runMain: 0
  }),
  "apps/psionic-code/src/hooks/asyncRegistry.ts": Object.freeze({
    directRun: 0,
    runWith: 1,
    managedRuntime: 0,
    runMain: 0
  }),
  "apps/psionic-code/src/modes/acp.ts": Object.freeze({
    directRun: 0,
    runWith: 1,
    managedRuntime: 0,
    runMain: 0
  }),
  "apps/psionic-code/src/modes/acpProtocolHandlers.ts": Object.freeze({
    directRun: 0,
    runWith: 1,
    managedRuntime: 0,
    runMain: 0
  }),
  "apps/psionic-code/src/modes/acpStdioTransport.ts": Object.freeze({
    directRun: 0,
    runWith: 0,
    managedRuntime: 1,
    runMain: 0
  }),
  "apps/psionic-code/src/modes/headlessSupport.ts": Object.freeze({
    directRun: 0,
    runWith: 1,
    managedRuntime: 0,
    runMain: 0
  }),
  "apps/psionic-code/src/plugins/capCli.ts": Object.freeze({
    directRun: 0,
    runWith: 1,
    managedRuntime: 0,
    runMain: 0
  }),
  "apps/psionic-code/src/plugins/sessionRuntime.ts": Object.freeze({
    directRun: 0,
    runWith: 1,
    managedRuntime: 0,
    runMain: 0
  }),
  "apps/psionic-code/src/remote/runner.ts": Object.freeze({
    directRun: 0,
    runWith: 1,
    managedRuntime: 0,
    runMain: 0
  }),
  "apps/psionic-code/src/runtime/shutdown.ts": Object.freeze({
    directRun: 0,
    runWith: 1,
    managedRuntime: 0,
    runMain: 0
  }),
  "apps/psionic-code/src/server/client.ts": Object.freeze({
    directRun: 0,
    runWith: 2,
    managedRuntime: 0,
    runMain: 0
  }),
  "apps/psionic-code/src/server/headlessHost.ts": Object.freeze({
    directRun: 0,
    runWith: 1,
    managedRuntime: 0,
    runMain: 0
  }),
  "apps/psionic-code/src/server/server.ts": Object.freeze({
    directRun: 0,
    runWith: 1,
    managedRuntime: 0,
    runMain: 0
  }),
  "apps/psionic-code/src/server/tuiConnection.ts": Object.freeze({
    directRun: 0,
    runWith: 1,
    managedRuntime: 0,
    runMain: 0
  }),
  "apps/psionic-code/src/tui/clientSession.ts": Object.freeze({
    directRun: 0,
    runWith: 1,
    managedRuntime: 0,
    runMain: 0
  }),
  "apps/psionic-code/src/tui/uiEffectRunner.ts": Object.freeze({
    directRun: 0,
    runWith: 2,
    managedRuntime: 0,
    runMain: 0
  }),

  // Context-bound edge / transport / worker / runtime bridges (`packages/agent/src/`)
  "packages/agent/src/agentEnvConfig.ts": Object.freeze({
    directRun: 0,
    runWith: 0,
    managedRuntime: 1,
    runMain: 0
  }),
  "packages/agent/src/engine/engineInternals.ts": Object.freeze({
    directRun: 0,
    runWith: 0,
    managedRuntime: 2,
    runMain: 0
  }),
  "packages/agent/src/engine/psionicServerAttachment.ts": Object.freeze({
    directRun: 0,
    runWith: 3,
    managedRuntime: 0,
    runMain: 0
  }),
  "packages/agent/src/harness/locksAndBudget.ts": Object.freeze({
    directRun: 0,
    runWith: 0,
    managedRuntime: 1,
    runMain: 0
  }),
  "packages/agent/src/lspNamespace.ts": Object.freeze({
    directRun: 0,
    runWith: 0,
    managedRuntime: 2,
    runMain: 0
  }),
  "packages/agent/src/mcp/sessionMcpHost.ts": Object.freeze({
    directRun: 0,
    runWith: 0,
    managedRuntime: 1,
    runMain: 0
  }),
  "packages/agent/src/oaWorkerHarnessPlugin.ts": Object.freeze({
    directRun: 0,
    runWith: 1,
    managedRuntime: 0,
    runMain: 0
  }),
  "packages/agent/src/plugin/modWorker.ts": Object.freeze({
    directRun: 0,
    runWith: 1,
    managedRuntime: 0,
    runMain: 0
  }),
  "packages/agent/src/plugin/revocationSubscriber.ts": Object.freeze({
    directRun: 0,
    runWith: 1,
    managedRuntime: 0,
    runMain: 0
  }),
  "packages/agent/src/psionic-engine/StreamingToolExecutor.ts": Object.freeze({
    directRun: 0,
    runWith: 2,
    managedRuntime: 0,
    runMain: 0
  }),
  "packages/agent/src/psionic-engine/TaskRuntimeService.ts": Object.freeze({
    directRun: 0,
    runWith: 6,
    managedRuntime: 0,
    runMain: 0
  }),
  "packages/agent/src/psionic-engine/taskRuntimeHelpers.ts": Object.freeze({
    directRun: 0,
    runWith: 2,
    managedRuntime: 0,
    runMain: 0
  }),
  "packages/agent/src/sandbox/shellOutputWatchdog.ts": Object.freeze({
    directRun: 0,
    runWith: 0,
    managedRuntime: 1,
    runMain: 0
  }),
  "packages/agent/src/server/sessionHost.ts": Object.freeze({
    directRun: 0,
    runWith: 1,
    managedRuntime: 0,
    runMain: 0
  }),
  "packages/agent/src/sidecars/HttpSidecarSupervisor.ts": Object.freeze({
    directRun: 0,
    runWith: 0,
    managedRuntime: 1,
    runMain: 0
  }),
  "packages/agent/src/sidecars/httpSidecarDrainAndTelemetry.ts": Object.freeze({
    directRun: 0,
    runWith: 0,
    managedRuntime: 1,
    runMain: 0
  }),
  "packages/agent/src/sidecars/psionicManager.ts": Object.freeze({
    directRun: 0,
    runWith: 0,
    managedRuntime: 1,
    runMain: 0
  }),
  "packages/agent/src/sidecars/swarmSeedManager.ts": Object.freeze({
    directRun: 0,
    runWith: 0,
    managedRuntime: 1,
    runMain: 0
  }),
  "packages/agent/src/syncPersistenceLayer.ts": Object.freeze({
    directRun: 0,
    runWith: 0,
    managedRuntime: 1,
    runMain: 0
  }),
  "packages/agent/src/tools/executeBatch.ts": Object.freeze({
    directRun: 0,
    runWith: 1,
    managedRuntime: 0,
    runMain: 0
  }),
  "packages/agent/src/tools/keyedMutex.ts": Object.freeze({
    directRun: 0,
    runWith: 1,
    managedRuntime: 0,
    runMain: 0
  })
})

/**
 * Explicit root/edge `ManagedRuntime` boundary owners permitted to invoke `<runtime>.run*`.
 * Interior feature, chat, TUI, CLI, plugin, tbench, and sidecar-client modules are forbidden (`0`).
 */
export const MANAGED_RUNTIME_BOUNDARY_OWNERS = Object.freeze(
  new Set([
    "apps/psionic-code/src/modes/acpStdioTransport.ts",
    "packages/agent/src/OpenAgentsEngine.ts",
    "packages/agent/src/engine/backgroundJobTracker.ts",
    "packages/agent/src/engine/engineInternals.ts",
    "packages/agent/src/engine/eventProjector.ts",
    "packages/agent/src/engine/sessionOperations.ts",
    "packages/agent/src/engine/subagentQueries.ts",
    "packages/agent/src/engine/subagentTracker.ts",
    "packages/agent/src/harness/locksAndBudget.ts",
    "packages/agent/src/lspNamespace.ts",
    "packages/agent/src/mcp/sessionMcpHost.ts",
    "packages/agent/src/sandbox/shellOutputWatchdog.ts",
    "packages/agent/src/sidecars/HttpSidecarSupervisor.ts",
    "packages/agent/src/sidecars/httpSidecarDrainAndTelemetry.ts",
    "packages/agent/src/sidecars/psionicManager.ts",
    "packages/agent/src/sidecars/swarmSeedManager.ts"
  ])
)

/**
 * Synchronous Effect-primitive / `SyncCompatPersistenceLayer` boundary files permitted ONLY
 * synchronous `runSync` / `runSyncExit` (`0` `runPromise`, `0` `runFork`, `0` `agentEnvRuntime`).
 */
export const SYNC_RUN_ONLY_BOUNDARY_FILES = Object.freeze(
  new Set([
    "apps/psionic-code/src/cliArgs.ts",
    "apps/psionic-code/src/tui/state/sessionStore.ts",
    "packages/agent/src/agentStores.ts",
    "packages/agent/src/psionic-engine/sqlite/sessionCatalog.ts",
    "packages/agent/src/sandbox/hostShellSandbox.ts",
    "packages/agent/src/workspaceIndex.ts"
  ])
)

/**
 * Post-Wave-2 integration allowlists (`0` entries — all interior runtime `.run*`
 * escapes and `;`-packed multi-statement lines burned down across both Wave 2 branches).
 */
export const PENDING_WAVE2_ENGINE_MERGE_RUNTIME_FILES = Object.freeze(new Set())

export const PENDING_WAVE2_ENGINE_MERGE_PACKED_FILES = Object.freeze(new Set())

/**
 * Frozen `7b15360f07` upper bounds for partitioned `> 2,000`-LOC allowlist files.
 * Allowlist JSON files may ONLY shrink or delete entries — never add keys or raise ceilings.
 */
export const FROZEN_GRANDFATHERED_FILE_CEILINGS = Object.freeze({
  "apps/psionic-code/src/chat/atif.ts": 2810,
  "apps/psionic-code/src/chat/commandRegistry.ts": 3590,
  "apps/psionic-code/src/chat/compaction.ts": 5327,
  "apps/psionic-code/src/chat/localPsionic.ts": 3246,
  "apps/psionic-code/src/chat/provider.ts": 6718,
  "apps/psionic-code/src/chat/responsesWire.ts": 2037,
  "apps/psionic-code/src/chat/rsiMode.ts": 2321,
  "apps/psionic-code/src/chat/session.ts": 3516,
  "apps/psionic-code/src/chat/subagent.ts": 2802,
  "apps/psionic-code/src/chat/transcript.ts": 5109,
  "apps/psionic-code/src/chat/turnLoop.ts": 3066,
  "apps/psionic-code/src/contracts/permission.ts": 3451,
  "apps/psionic-code/src/modes/setupCli.ts": 2085,
  "apps/psionic-code/src/server/headlessHost.ts": 2236,
  "apps/psionic-code/src/systemone/toolSurface.ts": 2048,
  "apps/psionic-code/src/tools/containerTools.ts": 2664,
  "apps/psionic-code/src/tui/approvalPanel.ts": 2031,
  "apps/psionic-code/src/tui/chatApp.ts": 3295,
  "apps/psionic-code/src/tui/composerHelpers.ts": 2782,
  "apps/psionic-code/src/tui/interactivePickers.ts": 2833,
  "apps/psionic-code/src/tui/modalDispatcher.ts": 2625,
  "apps/psionic-code/src/tui/transcriptController.ts": 2203,
  "packages/agent/src/providers/qwen4XmlToolCalls.ts": 2114,
  "packages/agent/src/sidecars/modelQualification.ts": 2255,
  "packages/agent/src/tbench/tbenchRuntime.ts": 2730
})

/**
 * Frozen `7b15360f07` upper bounds for partitioned interior `Effect.run*` / `run*With` allowlists.
 * Allowlist JSON files may ONLY shrink or delete entries — never add keys or raise ceilings.
 */
export const FROZEN_GRANDFATHERED_EFFECT_RUN_CEILINGS = Object.freeze({
  "apps/psionic-code/src/agents/team.ts": Object.freeze({ directRun: 1, runWith: 0 }),
  "apps/psionic-code/src/capabilities/openagentsCloudTool.ts": Object.freeze({ directRun: 1, runWith: 0 }),
  "apps/psionic-code/src/capabilities/traceSeller.live.ts": Object.freeze({ directRun: 1, runWith: 0 }),
  "apps/psionic-code/src/chat/commandRegistry.ts": Object.freeze({ directRun: 1, runWith: 0 }),
  "apps/psionic-code/src/chat/compactionCoordinator.ts": Object.freeze({ directRun: 1, runWith: 0 }),
  "apps/psionic-code/src/chat/delegationCommands.ts": Object.freeze({ directRun: 1, runWith: 0 }),
  "apps/psionic-code/src/chat/provider.ts": Object.freeze({ directRun: 0, runWith: 2 }),
  "apps/psionic-code/src/chat/session.ts": Object.freeze({ directRun: 0, runWith: 5 }),
  "apps/psionic-code/src/chat/speculativeCompaction.ts": Object.freeze({ directRun: 1, runWith: 0 }),
  "apps/psionic-code/src/chat/subagent.ts": Object.freeze({ directRun: 3, runWith: 1 }),
  "apps/psionic-code/src/chat/transcript.ts": Object.freeze({ directRun: 5, runWith: 0 }),
  "apps/psionic-code/src/chat/turnLoop.ts": Object.freeze({ directRun: 0, runWith: 1 }),
  "apps/psionic-code/src/cliArgs.ts": Object.freeze({ directRun: 2, runWith: 0 }),
  "apps/psionic-code/src/delegates/antigravityHarnessAdapter.ts": Object.freeze({ directRun: 1, runWith: 0 }),
  "apps/psionic-code/src/memory/consolidation.ts": Object.freeze({ directRun: 1, runWith: 0 }),
  "apps/psionic-code/src/memory/extraction.ts": Object.freeze({ directRun: 1, runWith: 0 }),
  "apps/psionic-code/src/modes/authCli.ts": Object.freeze({ directRun: 4, runWith: 0 }),
  "apps/psionic-code/src/modes/cloudCli.ts": Object.freeze({ directRun: 1, runWith: 0 }),
  "apps/psionic-code/src/modes/headlessSupport.ts": Object.freeze({ directRun: 1, runWith: 0 }),
  "apps/psionic-code/src/modes/mcpServer.ts": Object.freeze({ directRun: 1, runWith: 0 }),
  "apps/psionic-code/src/plugins/cliController.ts": Object.freeze({ directRun: 1, runWith: 0 }),
  "apps/psionic-code/src/plugins/eval/runner.ts": Object.freeze({ directRun: 6, runWith: 0 }),
  "apps/psionic-code/src/plugins/eval/smokeTest.ts": Object.freeze({ directRun: 3, runWith: 0 }),
  "apps/psionic-code/src/plugins/eval/studio.ts": Object.freeze({ directRun: 1, runWith: 0 }),
  "apps/psionic-code/src/remote/remoteControl.ts": Object.freeze({ directRun: 1, runWith: 0 }),
  "apps/psionic-code/src/remote/runner.ts": Object.freeze({ directRun: 1, runWith: 0 }),
  "apps/psionic-code/src/tools/containerTools.ts": Object.freeze({ directRun: 1, runWith: 0 }),
  "apps/psionic-code/src/tools/openagentsCloudTool.ts": Object.freeze({ directRun: 1, runWith: 0 }),
  "apps/psionic-code/src/tui/clientSession.ts": Object.freeze({ directRun: 1, runWith: 0 }),
  "apps/psionic-code/src/tui/pluginSlots.ts": Object.freeze({ directRun: 2, runWith: 0 }),
  "apps/psionic-code/src/tui/state/sessionStore.ts": Object.freeze({ directRun: 2, runWith: 0 }),
  "apps/psionic-code/src/wallet/walletRuntime.ts": Object.freeze({ directRun: 15, runWith: 0 }),
  "apps/psionic-code/src/workflows/runner.ts": Object.freeze({ directRun: 1, runWith: 0 }),
  "packages/agent/src/agentEnvConfig.ts": Object.freeze({ directRun: 2, runWith: 0 }),
  "packages/agent/src/engine/psionicServerAttachment.ts": Object.freeze({ directRun: 3, runWith: 0 }),
  "packages/agent/src/psionic-engine/layers/desktopPluginCodecAndTools.ts": Object.freeze({ directRun: 1, runWith: 0 }),
  "packages/agent/src/psionic-engine/layers/web-cloud/inferenceAndSessionTools.ts": Object.freeze({ directRun: 1, runWith: 0 }),
  "packages/agent/src/psionic-engine/sqlite/sessionCatalog.ts": Object.freeze({ directRun: 5, runWith: 0 }),
  "packages/agent/src/runner/detachedRunnerClient.ts": Object.freeze({ directRun: 5, runWith: 0 }),
  "packages/agent/src/runner/psionicRunnerHost.ts": Object.freeze({ directRun: 7, runWith: 0 }),
  "packages/agent/src/sandbox/hostShellSandbox.ts": Object.freeze({ directRun: 2, runWith: 0 }),
  "packages/agent/src/sandbox/pluginCliShim.ts": Object.freeze({ directRun: 1, runWith: 0 }),
  "packages/agent/src/sidecars/effectEventBus.ts": Object.freeze({ directRun: 1, runWith: 0 }),
  "packages/agent/src/sidecars/modelQualification.ts": Object.freeze({ directRun: 1, runWith: 0 }),
  "packages/agent/src/sidecars/nostrfaceClient.ts": Object.freeze({ directRun: 1, runWith: 0 }),
  "packages/agent/src/sidecars/store.ts": Object.freeze({ directRun: 2, runWith: 0 }),
  "packages/agent/src/testing/simulationNetwork.ts": Object.freeze({ directRun: 2, runWith: 0 }),
  "packages/agent/src/tbench/tbenchCatalog.ts": Object.freeze({ directRun: 5, runWith: 0 }),
  "packages/agent/src/tbench/tbenchRuntime.ts": Object.freeze({ directRun: 5, runWith: 0 }),
  "packages/agent/src/workspaceIndex.ts": Object.freeze({ directRun: 4, runWith: 0 })
})

export const FORBIDDEN_VERTICAL_BLOAT_RULES = Object.freeze([
  {
    category: "chat-platform-sdk",
    test: (pkg) =>
      pkg.startsWith("@slack/") ||
      pkg === "telegraf" ||
      pkg === "grammy" ||
      pkg.startsWith("@grammyjs/") ||
      pkg === "discord.js" ||
      pkg.startsWith("@discordjs/") ||
      pkg === "baileys" ||
      pkg === "@whiskeysockets/baileys" ||
      pkg === "matrix-js-sdk"
  },
  {
    category: "browser-automation-engine",
    test: (pkg) =>
      pkg === "playwright" ||
      pkg === "playwright-core" ||
      pkg.startsWith("@playwright/") ||
      pkg === "puppeteer" ||
      pkg === "puppeteer-core" ||
      pkg === "chrome-remote-interface"
  },
  {
    category: "vertical-saas-sdk",
    test: (pkg) =>
      pkg === "@linear/sdk" || pkg.startsWith("@octokit/") || pkg === "stripe"
  },
  {
    category: "cosmetic-image-lib",
    test: (pkg) =>
      pkg === "sharp" || pkg === "canvas" || pkg === "@napi-rs/canvas" || pkg === "jimp"
  }
])

const SKIP_WALK_DIRS = new Set([
  "node_modules",
  "dist",
  "out",
  "build",
  "coverage",
  ".git",
  ".turbo",
  "_generated",
  "Generated"
])

const TEST_OR_FIXTURE_SEGMENT_RE = /(^|\/)(__tests__|__mocks__|tests|fixtures)(\/|$)/
const TEST_OR_STORY_FILE_RE = /\.(test|spec|tear|system|stories|bench)\.(ts|tsx)$/

export function countLines(content) {
  if (content.length === 0) return 0
  return content.split("\n").length - (content.endsWith("\n") ? 1 : 0)
}

export function isAuditedCoreSourceFile(relPath) {
  const norm = relPath.replaceAll("\\", "/")
  if (
    !norm.startsWith("apps/psionic-code/src/") &&
    !norm.startsWith("packages/agent/src/")
  ) {
    return false
  }
  if (!norm.endsWith(".ts") && !norm.endsWith(".tsx")) return false
  if (norm.endsWith(".d.ts")) return false
  if (TEST_OR_STORY_FILE_RE.test(norm)) return false
  if (TEST_OR_FIXTURE_SEGMENT_RE.test(norm)) return false
  return true
}

export function extractBarePackageName(specifier) {
  if (
    typeof specifier !== "string" ||
    specifier.length === 0 ||
    specifier.startsWith(".") ||
    specifier.startsWith("/") ||
    specifier.startsWith("#") ||
    specifier.startsWith("node:") ||
    specifier.startsWith("bun:") ||
    specifier.startsWith("data:") ||
    specifier.startsWith("http:") ||
    specifier.startsWith("https:")
  ) {
    return null
  }
  if (specifier.startsWith("@")) {
    const parts = specifier.split("/")
    return parts.length >= 2 ? `${parts[0]}/${parts[1]}` : specifier
  }
  const slashIdx = specifier.indexOf("/")
  return slashIdx >= 0 ? specifier.slice(0, slashIdx) : specifier
}

export function matchForbiddenVerticalPackage(packageName) {
  if (!packageName || packageName.startsWith("@openagentsinc/")) return null
  for (const rule of FORBIDDEN_VERTICAL_BLOAT_RULES) {
    if (rule.test(packageName)) {
      return rule.category
    }
  }
  return null
}

function unwrapExpression(node) {
  let cur = node
  while (
    cur &&
    (ts.isParenthesizedExpression(cur) ||
      ts.isAsExpression(cur) ||
      ts.isSatisfiesExpression(cur) ||
      ts.isNonNullExpression(cur))
  ) {
    cur = cur.expression
  }
  return cur
}

function isInsideStandaloneProcessArgvIfGuard(node, sf) {
  let cur = node.parent
  while (cur) {
    if (ts.isIfStatement(cur)) {
      const condText = cur.expression.getText(sf)
      if (condText.includes("process.argv") || condText.includes("isDirectExecution")) {
        return true
      }
    }
    cur = cur.parent
  }
  return false
}

/**
 * Pure TypeScript AST audit for a single `.ts`/`.tsx` source file.
 * Ignores comments and string literals; resolves namespace and named aliases.
 */
export function analyzeSourceFileAst(relPath, content) {
  const scriptKind = relPath.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS
  const sf = ts.createSourceFile(relPath, content, ts.ScriptTarget.Latest, true, scriptKind)

  const effectNamespaces = new Set(["Effect"])
  const managedRuntimeNamespaces = new Set(["ManagedRuntime"])
  const runtimeMainNamespaces = new Set(["NodeRuntime", "BunRuntime"])
  const directRunFnAliases = new Map()
  const runWithFnAliases = new Map()
  const managedMakeFnAliases = new Set()
  const runMainFnAliases = new Set()

  const directRunCalls = []
  const runWithCalls = []
  const managedRuntimeCalls = []
  const runMainCalls = []
  const runtimeMethodCalls = []
  const packedStatementLinesMap = new Map()
  const moduleSpecifiers = []

  const lineOf = (node) => sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1

  const checkStatementContainer = (statements) => {
    const perLineCounts = new Map()
    for (const st of statements) {
      if (ts.isEmptyStatement(st)) continue
      const ln = lineOf(st)
      perLineCounts.set(ln, (perLineCounts.get(ln) ?? 0) + 1)
    }
    for (const [ln, count] of perLineCounts) {
      if (count > MAX_STATEMENTS_PER_LINE) {
        const prev = packedStatementLinesMap.get(ln) ?? 0
        if (count > prev) packedStatementLinesMap.set(ln, count)
      }
    }
  }

  const recordModuleSpecifier = (litNode) => {
    if (litNode && ts.isStringLiteralLike(litNode)) {
      moduleSpecifiers.push({
        specifier: litNode.text,
        line: lineOf(litNode)
      })
    }
  }

  for (const stmt of sf.statements) {
    if (ts.isImportDeclaration(stmt) && ts.isStringLiteralLike(stmt.moduleSpecifier)) {
      const mod = stmt.moduleSpecifier.text
      recordModuleSpecifier(stmt.moduleSpecifier)
      const clause = stmt.importClause
      if (!clause) continue

      if (mod === "effect/Effect") {
        if (clause.namedBindings && ts.isNamespaceImport(clause.namedBindings)) {
          effectNamespaces.add(clause.namedBindings.name.text)
        } else if (clause.namedBindings && ts.isNamedImports(clause.namedBindings)) {
          for (const el of clause.namedBindings.elements) {
            if (el.isTypeOnly) continue
            const imported = (el.propertyName ?? el.name).text
            const local = el.name.text
            if (DIRECT_EFFECT_RUN_METHODS.has(imported)) {
              directRunFnAliases.set(local, imported)
            } else if (CONTEXT_BOUND_EFFECT_RUN_METHODS.has(imported)) {
              runWithFnAliases.set(local, imported)
            }
          }
        }
      } else if (mod === "effect/ManagedRuntime") {
        if (clause.namedBindings && ts.isNamespaceImport(clause.namedBindings)) {
          managedRuntimeNamespaces.add(clause.namedBindings.name.text)
        } else if (clause.namedBindings && ts.isNamedImports(clause.namedBindings)) {
          for (const el of clause.namedBindings.elements) {
            if (el.isTypeOnly) continue
            const imported = (el.propertyName ?? el.name).text
            if (imported === "make") managedMakeFnAliases.add(el.name.text)
          }
        }
      } else if (mod === "effect") {
        if (clause.namedBindings && ts.isNamedImports(clause.namedBindings)) {
          for (const el of clause.namedBindings.elements) {
            if (el.isTypeOnly) continue
            const imported = (el.propertyName ?? el.name).text
            const local = el.name.text
            if (imported === "Effect") effectNamespaces.add(local)
            else if (imported === "ManagedRuntime") managedRuntimeNamespaces.add(local)
          }
        }
      } else if (
        mod === "@effect/platform-node" ||
        mod === "@effect/platform-node/NodeRuntime" ||
        mod === "@effect/platform-bun" ||
        mod === "@effect/platform-bun/BunRuntime"
      ) {
        if (clause.namedBindings && ts.isNamespaceImport(clause.namedBindings)) {
          runtimeMainNamespaces.add(clause.namedBindings.name.text)
        } else if (clause.namedBindings && ts.isNamedImports(clause.namedBindings)) {
          for (const el of clause.namedBindings.elements) {
            if (el.isTypeOnly) continue
            const imported = (el.propertyName ?? el.name).text
            const local = el.name.text
            if (imported === "NodeRuntime" || imported === "BunRuntime") {
              runtimeMainNamespaces.add(local)
            } else if (imported === "runMain") {
              runMainFnAliases.add(local)
            }
          }
        }
      }
    } else if (
      ts.isExportDeclaration(stmt) &&
      stmt.moduleSpecifier &&
      ts.isStringLiteralLike(stmt.moduleSpecifier)
    ) {
      recordModuleSpecifier(stmt.moduleSpecifier)
    }
  }

  const visit = (node) => {
    if (
      ts.isSourceFile(node) ||
      ts.isBlock(node) ||
      ts.isCaseClause(node) ||
      ts.isDefaultClause(node)
    ) {
      checkStatementContainer(node.statements)
    }
    if (ts.isCallExpression(node)) {
      if (node.expression.kind === ts.SyntaxKind.ImportKeyword && node.arguments.length >= 1) {
        recordModuleSpecifier(unwrapExpression(node.arguments[0]))
      } else {
        const callee = unwrapExpression(node.expression)
        if (ts.isIdentifier(callee)) {
          const name = callee.text
          if (name === "require" && node.arguments.length >= 1) {
            recordModuleSpecifier(unwrapExpression(node.arguments[0]))
          } else if (directRunFnAliases.has(name)) {
            directRunCalls.push({
              line: lineOf(node),
              method: directRunFnAliases.get(name),
              inMainGuard: isInsideStandaloneProcessArgvIfGuard(node, sf)
            })
          } else if (runWithFnAliases.has(name)) {
            runWithCalls.push({
              line: lineOf(node),
              method: runWithFnAliases.get(name)
            })
          } else if (managedMakeFnAliases.has(name)) {
            managedRuntimeCalls.push({
              line: lineOf(node),
              method: "ManagedRuntime.make"
            })
          } else if (runMainFnAliases.has(name)) {
            runMainCalls.push({
              line: lineOf(node),
              method: "runMain",
              inMainGuard: isInsideStandaloneProcessArgvIfGuard(node, sf)
            })
          }
        } else if (ts.isPropertyAccessExpression(callee)) {
          const obj = unwrapExpression(callee.expression)
          const prop = callee.name.text
          if (ts.isIdentifier(obj)) {
            const objName = obj.text
            if (effectNamespaces.has(objName) && DIRECT_EFFECT_RUN_METHODS.has(prop)) {
              directRunCalls.push({
                line: lineOf(node),
                method: `${objName}.${prop}`,
                inMainGuard: isInsideStandaloneProcessArgvIfGuard(node, sf)
              })
            } else if (
              effectNamespaces.has(objName) &&
              CONTEXT_BOUND_EFFECT_RUN_METHODS.has(prop)
            ) {
              runWithCalls.push({
                line: lineOf(node),
                method: `${objName}.${prop}`
              })
            } else if (managedRuntimeNamespaces.has(objName) && prop === "make") {
              managedRuntimeCalls.push({
                line: lineOf(node),
                method: `${objName}.make`
              })
            } else if (runtimeMainNamespaces.has(objName) && prop === "runMain") {
              runMainCalls.push({
                line: lineOf(node),
                method: `${objName}.runMain`,
                inMainGuard: isInsideStandaloneProcessArgvIfGuard(node, sf)
              })
            } else if (DIRECT_EFFECT_RUN_METHODS.has(prop)) {
              runtimeMethodCalls.push({
                line: lineOf(node),
                receiver: objName,
                method: prop,
                isSyncOnly: prop === "runSync" || prop === "runSyncExit",
                inMainGuard: isInsideStandaloneProcessArgvIfGuard(node, sf)
              })
            }
          } else if (DIRECT_EFFECT_RUN_METHODS.has(prop)) {
            runtimeMethodCalls.push({
              line: lineOf(node),
              receiver: obj.getText(sf),
              method: prop,
              isSyncOnly: prop === "runSync" || prop === "runSyncExit",
              inMainGuard: isInsideStandaloneProcessArgvIfGuard(node, sf)
            })
          }
        }
      }
    }
    ts.forEachChild(node, visit)
  }

  visit(sf)

  const packedStatementLines = [...packedStatementLinesMap.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([line, statementCount]) => ({ line, statementCount }))

  return {
    directRunCalls,
    runWithCalls,
    managedRuntimeCalls,
    runMainCalls,
    runtimeMethodCalls,
    packedStatementLines,
    moduleSpecifiers
  }
}

function walkCoreSourceFiles(absDir, rootDir, out = []) {
  if (!fs.existsSync(absDir)) return out
  const entries = fs.readdirSync(absDir, { withFileTypes: true })
  entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
  for (const entry of entries) {
    if (SKIP_WALK_DIRS.has(entry.name)) continue
    const full = path.join(absDir, entry.name)
    if (entry.isDirectory()) {
      walkCoreSourceFiles(full, rootDir, out)
    } else if (entry.isFile()) {
      const rel = path.relative(rootDir, full).replaceAll(path.sep, "/")
      if (isAuditedCoreSourceFile(rel)) {
        out.push({ abs: full, rel })
      }
    }
  }
  return out
}

function readJsonObject(absPath, relLabel, violations) {
  if (!fs.existsSync(absPath)) {
    violations.push(`${relLabel}: missing required allowlist/manifest file`)
    return {}
  }
  try {
    const parsed = JSON.parse(fs.readFileSync(absPath, "utf8"))
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      violations.push(`${relLabel}: expected top-level JSON object`)
      return {}
    }
    return parsed
  } catch (err) {
    violations.push(
      `${relLabel}: invalid JSON (${err instanceof Error ? err.message : String(err)})`
    )
    return {}
  }
}

function normalizeEffectAllowlistEntry(rawValue, label, key, violations) {
  if (typeof rawValue === "number") {
    if (!Number.isInteger(rawValue) || rawValue < 0) {
      violations.push(`${label}[${key}]: expected non-negative integer, got ${String(rawValue)}`)
      return { directRun: 0, runWith: 0 }
    }
    return { directRun: rawValue, runWith: 0 }
  }
  if (rawValue && typeof rawValue === "object" && !Array.isArray(rawValue)) {
    const directRun = rawValue.directRun ?? 0
    const runWith = rawValue.runWith ?? 0
    if (!Number.isInteger(directRun) || directRun < 0) {
      violations.push(`${label}[${key}].directRun: expected non-negative integer`)
    }
    if (!Number.isInteger(runWith) || runWith < 0) {
      violations.push(`${label}[${key}].runWith: expected non-negative integer`)
    }
    return {
      directRun: Number.isInteger(directRun) && directRun >= 0 ? directRun : 0,
      runWith: Number.isInteger(runWith) && runWith >= 0 ? runWith : 0
    }
  }
  violations.push(`${label}[${key}]: expected { directRun, runWith } object or integer`)
  return { directRun: 0, runWith: 0 }
}

/**
 * Audits an OpenAgents workspace (real repo root or synthetic test fixture) against all
 * static Thin-Core guardrails.
 */
export function auditThinCoreWorkspace(options = {}) {
  const rootDir = path.resolve(
    options.rootDir ?? path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..")
  )
  const enforceFrozenAllowlistBounds = options.enforceFrozenAllowlistBounds !== false
  const violations = []

  const tc02FilesRel = "scripts/ci/allowlist-tc02-files.json"
  const tc03FilesRel = "scripts/ci/allowlist-tc03-files.json"
  const tc02EffectRel = "scripts/ci/allowlist-tc02-effect-runs.json"
  const tc03EffectRel = "scripts/ci/allowlist-tc03-effect-runs.json"
  const tc03Turn0Rel = "scripts/ci/allowlist-tc03-turn0.json"

  const tc02Files = readJsonObject(path.join(rootDir, tc02FilesRel), tc02FilesRel, violations)
  const tc03Files = readJsonObject(path.join(rootDir, tc03FilesRel), tc03FilesRel, violations)
  const tc02Effects = readJsonObject(path.join(rootDir, tc02EffectRel), tc02EffectRel, violations)
  const tc03Effects = readJsonObject(path.join(rootDir, tc03EffectRel), tc03EffectRel, violations)
  const tc03Turn0 = readJsonObject(path.join(rootDir, tc03Turn0Rel), tc03Turn0Rel, violations)

  // Validate Turn-0 live allowlist downward bounds
  if (Object.keys(tc03Turn0).length > 0) {
    const headlessMax = tc03Turn0.liveHeadlessMaxChars
    const leanMax = tc03Turn0.liveLeanMaxChars
    if (
      !Number.isInteger(headlessMax) ||
      headlessMax <= 0 ||
      headlessMax > MAX_TURN0_LIVE_HEADLESS_CHARS_BASELINE
    ) {
      violations.push(
        `${tc03Turn0Rel}: liveHeadlessMaxChars (${String(headlessMax)}) must be a positive integer <= ${MAX_TURN0_LIVE_HEADLESS_CHARS_BASELINE}`
      )
    }
    if (
      !Number.isInteger(leanMax) ||
      leanMax <= 0 ||
      leanMax > MAX_TURN0_LIVE_LEAN_CHARS_BASELINE
    ) {
      violations.push(
        `${tc03Turn0Rel}: liveLeanMaxChars (${String(leanMax)}) must be a positive integer <= ${MAX_TURN0_LIVE_LEAN_CHARS_BASELINE}`
      )
    }
  }

  // Merge partitioned file-size allowlists and enforce frozen upper bounds
  const mergedFileAllowlist = new Map()
  for (const [label, obj] of [
    [tc02FilesRel, tc02Files],
    [tc03FilesRel, tc03Files]
  ]) {
    for (const [filePath, maxLines] of Object.entries(obj)) {
      if (!Number.isInteger(maxLines) || maxLines <= 0) {
        violations.push(`${label}[${filePath}]: expected positive integer line ceiling`)
        continue
      }
      if (mergedFileAllowlist.has(filePath)) {
        violations.push(
          `${filePath}: duplicate entry across ${tc02FilesRel} and ${tc03FilesRel} (partitioned owners must be disjoint)`
        )
      }
      if (enforceFrozenAllowlistBounds) {
        const frozenCap = FROZEN_GRANDFATHERED_FILE_CEILINGS[filePath]
        if (frozenCap === undefined) {
          violations.push(
            `${label}[${filePath}]: forbidden new >2,000-LOC allowlist entry (never add entries to shrinking allowlists)`
          )
        } else if (maxLines > frozenCap) {
          violations.push(
            `${label}[${filePath}]: allowlist ceiling ${maxLines} exceeds frozen baseline ${frozenCap} (allowlists may only shrink)`
          )
        }
      }
      mergedFileAllowlist.set(filePath, maxLines)
    }
  }

  // Merge partitioned Effect-run allowlists and enforce frozen upper bounds
  const mergedEffectAllowlist = new Map()
  for (const [label, obj] of [
    [tc02EffectRel, tc02Effects],
    [tc03EffectRel, tc03Effects]
  ]) {
    for (const [filePath, rawSpec] of Object.entries(obj)) {
      const normalized = normalizeEffectAllowlistEntry(rawSpec, label, filePath, violations)
      if (mergedEffectAllowlist.has(filePath)) {
        violations.push(
          `${filePath}: duplicate entry across ${tc02EffectRel} and ${tc03EffectRel} (partitioned owners must be disjoint)`
        )
      }
      if (enforceFrozenAllowlistBounds) {
        const frozenSpec = FROZEN_GRANDFATHERED_EFFECT_RUN_CEILINGS[filePath]
        if (!frozenSpec) {
          violations.push(
            `${label}[${filePath}]: forbidden new Effect.run* allowlist entry (never add entries to shrinking allowlists)`
          )
        } else {
          if (normalized.directRun > frozenSpec.directRun) {
            violations.push(
              `${label}[${filePath}].directRun: ${normalized.directRun} exceeds frozen baseline ${frozenSpec.directRun}`
            )
          }
          if (normalized.runWith > frozenSpec.runWith) {
            violations.push(
              `${label}[${filePath}].runWith: ${normalized.runWith} exceeds frozen baseline ${frozenSpec.runWith}`
            )
          }
        }
      }
      mergedEffectAllowlist.set(filePath, normalized)
    }
  }

  // Check package.json dependency ceiling + forbidden vertical packages
  let psionicCodeDependencyCount = 0
  for (const pkgRel of ["apps/psionic-code/package.json", "packages/agent/package.json"]) {
    const pkgAbs = path.join(rootDir, pkgRel)
    if (!fs.existsSync(pkgAbs)) continue
    const pkg = readJsonObject(pkgAbs, pkgRel, violations)
    const runtimeDeps =
      pkg.dependencies && typeof pkg.dependencies === "object" ? Object.keys(pkg.dependencies) : []
    if (pkgRel === "apps/psionic-code/package.json") {
      psionicCodeDependencyCount = runtimeDeps.length
      if (runtimeDeps.length > MAX_PSIONIC_CODE_DEPENDENCIES) {
        violations.push(
          `${pkgRel}: runtime dependencies count ${runtimeDeps.length} exceeds ceiling of ${MAX_PSIONIC_CODE_DEPENDENCIES} (${runtimeDeps.join(", ")})`
        )
      }
    }
    for (const field of [
      "dependencies",
      "devDependencies",
      "optionalDependencies",
      "peerDependencies"
    ]) {
      const section = pkg[field]
      if (!section || typeof section !== "object") continue
      for (const depName of Object.keys(section)) {
        const forbiddenCategory = matchForbiddenVerticalPackage(depName)
        if (forbiddenCategory) {
          violations.push(
            `${pkgRel} (${field}): forbidden ${forbiddenCategory} dependency "${depName}" in thin core (extract to an external plugin)`
          )
        }
      }
    }
  }

  // Walk and audit all non-test `.ts`/`.tsx` files in core directories
  const coreFiles = [
    ...walkCoreSourceFiles(path.join(rootDir, "apps/psionic-code/src"), rootDir),
    ...walkCoreSourceFiles(path.join(rootDir, "packages/agent/src"), rootDir)
  ]

  let totalLines = 0
  let filesOver2000 = 0
  let totalDirectRuns = 0
  let totalRunWith = 0
  let totalManagedRuntime = 0
  let totalRunMain = 0
  let totalRuntimeMethodCalls = 0
  const directRunByFile = new Map()

  for (const { abs, rel } of coreFiles) {
    const content = fs.readFileSync(abs, "utf8")
    const lines = countLines(content)
    totalLines += lines

    const lineCeiling = mergedFileAllowlist.get(rel) ?? MAX_CORE_FILE_LINES
    if (lines > MAX_CORE_FILE_LINES) {
      filesOver2000 += 1
    }
    if (lines > lineCeiling) {
      violations.push(
        `${rel}: ${lines} LOC exceeds ${mergedFileAllowlist.has(rel) ? `shrinking allowlist ceiling ${lineCeiling}` : `hard core limit ${MAX_CORE_FILE_LINES}`} LOC`
      )
    }

    const ast = analyzeSourceFileAst(rel, content)
    const directCount = ast.directRunCalls.length
    const runWithCount = ast.runWithCalls.length
    const managedCount = ast.managedRuntimeCalls.length
    const runMainCount = ast.runMainCalls.length
    const runtimeMethodCount = ast.runtimeMethodCalls.length

    totalDirectRuns += directCount
    totalRunWith += runWithCount
    totalManagedRuntime += managedCount
    totalRunMain += runMainCount
    totalRuntimeMethodCalls += runtimeMethodCount
    directRunByFile.set(rel, directCount)

    const perm = ROOT_EDGE_RUNNER_ALLOWLIST[rel] ?? {
      directRun: 0,
      runWith: 0,
      managedRuntime: 0,
      runMain: 0
    }
    const grand = mergedEffectAllowlist.get(rel) ?? { directRun: 0, runWith: 0 }

    const allowedDirect = perm.directRun + grand.directRun
    const allowedRunWith = perm.runWith + grand.runWith
    const allowedManaged = perm.managedRuntime
    const allowedRunMain = perm.runMain

    if (directCount > allowedDirect) {
      const locs = ast.directRunCalls.map((c) => `L${c.line}:${c.method}`).join(", ")
      violations.push(
        `${rel}: ${directCount} direct Effect.run* call(s) [${locs}] exceed ceiling ${allowedDirect} (permanent=${perm.directRun}, allowlist=${grand.directRun})`
      )
    }
    if (runWithCount > allowedRunWith) {
      const locs = ast.runWithCalls.map((c) => `L${c.line}:${c.method}`).join(", ")
      violations.push(
        `${rel}: ${runWithCount} Effect.run*With call(s) [${locs}] exceed ceiling ${allowedRunWith} (permanent=${perm.runWith}, allowlist=${grand.runWith})`
      )
    }
    if (managedCount > allowedManaged) {
      const locs = ast.managedRuntimeCalls.map((c) => `L${c.line}:${c.method}`).join(", ")
      violations.push(
        `${rel}: ${managedCount} ManagedRuntime.make call(s) [${locs}] exceed permanent boundary ceiling ${allowedManaged}`
      )
    }
    if (runMainCount > allowedRunMain) {
      const locs = ast.runMainCalls.map((c) => `L${c.line}:${c.method}`).join(", ")
      violations.push(
        `${rel}: ${runMainCount} Runtime.runMain call(s) [${locs}] exceed permanent entrypoint ceiling ${allowedRunMain}`
      )
    }

    // Enforce zero interior `<runtime>.(runPromise|runSync|runFork|...)` substitution escapes
    if (runtimeMethodCount > 0) {
      if (
        MANAGED_RUNTIME_BOUNDARY_OWNERS.has(rel) ||
        PENDING_WAVE2_ENGINE_MERGE_RUNTIME_FILES.has(rel) ||
        (rel === "packages/agent/src/agentEnvConfig.ts" &&
          PENDING_WAVE2_ENGINE_MERGE_RUNTIME_FILES.size > 0)
      ) {
        // Permitted root/edge ManagedRuntime owner or pending Wave-2 Worker B merge file
      } else if (
        SYNC_RUN_ONLY_BOUNDARY_FILES.has(rel) ||
        rel === "packages/agent/src/agentEnvConfig.ts"
      ) {
        const illegalSyncCalls = ast.runtimeMethodCalls.filter(
          (c) => !c.isSyncOnly || c.receiver.includes("agentEnvRuntime")
        )
        if (illegalSyncCalls.length > 0) {
          const locs = illegalSyncCalls
            .map((c) => `L${c.line}:${c.receiver}.${c.method}`)
            .join(", ")
          violations.push(
            `${rel}: syncRunOnly boundary forbids async/fork/agentEnvRuntime call(s) [${locs}] (only synchronous runSync/runSyncExit allowed)`
          )
        }
      } else if (rel === "packages/agent/src/runner/psionicRunnerHost.ts") {
        const unguarded = ast.runtimeMethodCalls.filter((c) => !c.inMainGuard)
        if (unguarded.length > 0 || runtimeMethodCount > 1) {
          const locs = ast.runtimeMethodCalls
            .map((c) => `L${c.line}:${c.receiver}.${c.method}`)
            .join(", ")
          violations.push(
            `${rel}: runtime.run* call(s) [${locs}] forbidden outside standalone process.argv daemon guard`
          )
        }
      } else {
        const locs = ast.runtimeMethodCalls
          .map((c) => `L${c.line}:${c.receiver}.${c.method}`)
          .join(", ")
        violations.push(
          `${rel}: ${runtimeMethodCount} interior runtime.run* escape(s) [${locs}] forbidden outside root/edge entrypoints`
        )
      }
    }

    // Enforce 1-statement-per-line formatting (block `;`-packed line-compression hacks)
    if (
      ast.packedStatementLines.length > 0 &&
      !PENDING_WAVE2_ENGINE_MERGE_PACKED_FILES.has(rel)
    ) {
      const locs = ast.packedStatementLines
        .slice(0, 6)
        .map((p) => `L${p.line}(${p.statementCount} stmts)`)
        .join(", ")
      violations.push(
        `${rel}: ${ast.packedStatementLines.length} multi-statement ;-packed line(s) [${locs}] exceed ${MAX_STATEMENTS_PER_LINE} statements/line`
      )
    }

    // Once psionicRunnerHost.ts burns down its interior allowlist (`grand.directRun === 0`),
    // its permanent <=1 directRun/runMain is restricted strictly to its standalone OS daemon guard.
    if (rel === "packages/agent/src/runner/psionicRunnerHost.ts" && grand.directRun === 0) {
      const unguardedDirect = ast.directRunCalls.filter((c) => !c.inMainGuard)
      const unguardedMain = ast.runMainCalls.filter((c) => !c.inMainGuard)
      if (unguardedDirect.length > 0 || unguardedMain.length > 0) {
        const locs = [...unguardedDirect, ...unguardedMain]
          .map((c) => `L${c.line}:${c.method}`)
          .join(", ")
        violations.push(
          `${rel}: Effect runner call(s) [${locs}] must stay strictly inside standalone process.argv daemon guard`
        )
      }
    }

    // Core vertical-bloat import lint
    for (const { specifier, line } of ast.moduleSpecifiers) {
      const pkgName = extractBarePackageName(specifier)
      const forbiddenCategory = matchForbiddenVerticalPackage(pkgName)
      if (forbiddenCategory) {
        violations.push(
          `${rel}:${line}: forbidden ${forbiddenCategory} import "${specifier}" in thin core (build as an isolated plugin instead)`
        )
      }
    }
  }

  // Guard Wave-1 relocation pair (`tools/openagentsCloudTool.ts` -> `capabilities/openagentsCloudTool.ts`)
  // so both paths cannot simultaneously carry `directRun: 1`.
  const oldCloudToolPath = "apps/psionic-code/src/tools/openagentsCloudTool.ts"
  const newCloudToolPath = "apps/psionic-code/src/capabilities/openagentsCloudTool.ts"
  const combinedCloudToolRuns =
    (directRunByFile.get(oldCloudToolPath) ?? 0) + (directRunByFile.get(newCloudToolPath) ?? 0)
  const combinedCloudToolCap = Math.max(
    mergedEffectAllowlist.get(oldCloudToolPath)?.directRun ?? 0,
    mergedEffectAllowlist.get(newCloudToolPath)?.directRun ?? 0
  )
  if (combinedCloudToolRuns > combinedCloudToolCap) {
    violations.push(
      `openagentsCloudTool relocation pair (${oldCloudToolPath} + ${newCloudToolPath}): combined direct Effect.run* count ${combinedCloudToolRuns} exceeds ceiling ${combinedCloudToolCap}`
    )
  }

  return {
    ok: violations.length === 0,
    filesAudited: coreFiles.length,
    totalLines,
    filesOver2000,
    psionicCodeDependencyCount,
    effectCounts: {
      directRun: totalDirectRuns,
      runWith: totalRunWith,
      managedRuntime: totalManagedRuntime,
      runMain: totalRunMain,
      runtimeMethod: totalRuntimeMethodCalls
    },
    violations
  }
}

export function computeMedian(values) {
  if (values.length === 0) return 0
  const sorted = [...values].sort((a, b) => a - b)
  const mid = Math.floor(sorted.length / 2)
  return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2
}

/**
 * Benchmarks CLI `--version` and `--help` cold-start latency via `bun apps/psionic-code/src/cli.ts`.
 */
export function runColdStartBenchmark(options = {}) {
  const rootDir = path.resolve(
    options.rootDir ?? path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..")
  )
  const warmupRuns = options.warmupRuns ?? 1
  const runs = options.runs ?? 5
  const maxMedianMs = options.maxMedianMs ?? MAX_CLI_COLD_START_MEDIAN_MS
  const bunBin = options.bunBin ?? "bun"
  const cliRel = "apps/psionic-code/src/cli.ts"
  const cliAbs = path.join(rootDir, cliRel)
  const violations = []
  const results = {}

  const env = {
    ...process.env,
    PSIONIC_CODE_NO_AUTO_START_LOCAL: "1",
    SSH_CONNECTION: "1"
  }

  for (const flag of ["--version", "--help"]) {
    for (let w = 0; w < warmupRuns; w += 1) {
      const warm = spawnSync(bunBin, [cliAbs, flag], {
        cwd: rootDir,
        env,
        encoding: "utf8",
        timeout: 15_000
      })
      if (warm.status !== 0) {
        violations.push(
          `CLI cold-start warmup \`bun ${cliRel} ${flag}\` exited with status ${String(warm.status)}: ${(warm.stderr || "").trim()}`
        )
      }
    }

    const samplesMs = []
    for (let i = 0; i < runs; i += 1) {
      const t0 = performance.now()
      const res = spawnSync(bunBin, [cliAbs, flag], {
        cwd: rootDir,
        env,
        encoding: "utf8",
        timeout: 15_000
      })
      const elapsedMs = performance.now() - t0
      if (res.status !== 0) {
        violations.push(
          `CLI cold-start run #${i + 1} \`bun ${cliRel} ${flag}\` exited with status ${String(res.status)}: ${(res.stderr || "").trim()}`
        )
        break
      }
      if (!res.stdout || res.stdout.trim().length === 0) {
        violations.push(`CLI cold-start \`bun ${cliRel} ${flag}\` produced empty stdout`)
        break
      }
      samplesMs.push(Number(elapsedMs.toFixed(2)))
    }

    const medianMs = Number(computeMedian(samplesMs).toFixed(2))
    const minMs = samplesMs.length > 0 ? Math.min(...samplesMs) : 0
    const maxMs = samplesMs.length > 0 ? Math.max(...samplesMs) : 0
    results[flag] = { samplesMs, minMs, medianMs, maxMs, maxMedianMs }

    if (samplesMs.length === runs && medianMs >= maxMedianMs) {
      violations.push(
        `CLI cold-start \`bun ${cliRel} ${flag}\` median ${medianMs} ms >= budget ${maxMedianMs} ms (samples: ${samplesMs.join(", ")} ms)`
      )
    }
  }

  return {
    ok: violations.length === 0,
    results,
    violations
  }
}

const isDirectCli =
  typeof process.argv[1] === "string" &&
  process.argv[1].length > 0 &&
  import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href

if (isDirectCli) {
  const args = process.argv.slice(2)
  const benchColdStart = args.includes("--bench-cold-start")
  const jsonOut = args.includes("--json")

  const audit = auditThinCoreWorkspace()
  const bench = benchColdStart ? runColdStartBenchmark() : null
  const allViolations = [...audit.violations, ...(bench ? bench.violations : [])]
  const ok = allViolations.length === 0

  if (jsonOut) {
    process.stdout.write(
      `${JSON.stringify({ ok, audit, coldStart: bench, violations: allViolations }, null, 2)}\n`
    )
    process.exit(ok ? 0 : 1)
  }

  if (!ok) {
    process.stderr.write("[check:thin-core] FAILED:\n")
    for (const v of allViolations) {
      process.stderr.write(`  - ${v}\n`)
    }
    process.exit(1)
  }

  const benchSummary = bench
    ? `, coldStart={--version:${bench.results["--version"]?.medianMs}ms, --help:${bench.results["--help"]?.medianMs}ms}`
    : ""
  process.stdout.write(
    `[check:thin-core] OK (${audit.filesAudited} core files, ${audit.totalLines} LOC, >2000L=${audit.filesOver2000}, deps=${audit.psionicCodeDependencyCount}/${MAX_PSIONIC_CODE_DEPENDENCIES}, effect=${JSON.stringify(audit.effectCounts)}${benchSummary})\n`
  )
}
