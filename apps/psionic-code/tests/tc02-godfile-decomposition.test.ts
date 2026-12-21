import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"
import * as Effect from "effect/Effect"
import { describe, expect, it } from "vitest"
import {
  ModelQualificationError,
  ModelQualificationService,
  inspectThinkTagHygiene,
  parseSidecarQualifyReceiptJson
} from "@openagentsinc/agent/sidecars/modelQualification.ts"
import {
  TBenchCatalogError,
  classifyTBenchTaskSplit,
  isSealedTBenchSplit
} from "@openagentsinc/agent/tbench/tbenchCatalog.ts"
import {
  TBenchGpuRequiredError,
  discoverColimaBootProfile,
  parseDockerSizeToBytes,
  parseTBenchRewardOutput
} from "@openagentsinc/agent/tbench/tbenchRuntime.ts"
import { buildAtifDocument, parseExportArgs } from "../src/chat/atif.ts"
import { CommandRegistry } from "../src/chat/commandRegistry.ts"
import {
  clampQwen4NativeReasoningEffort,
  decodePsionicServerInfoText
} from "../src/chat/localPsionic.ts"
import {
  evaluatePermission,
  parseShellCommandAst
} from "../src/contracts/permission.ts"
import {
  ONBOARDING_THEME_OPTIONS,
  OnboardingWizardController,
  needsFirstRunOnboarding
} from "../src/modes/setupCli.ts"
import {
  ApprovalQueueController,
  detectDestructiveShellWarnings
} from "../src/tui/approvalPanel.ts"
import {
  PluginTuiSlotRegistry,
  StalledRetryTracker,
  createTuiSessionStore,
  launchChatTui
} from "../src/tui/chatApp.ts"
import {
  ComposerKillRing,
  PasteRegistry,
  PromptStash
} from "../src/tui/composerHelpers.ts"
import {
  ConfigModalController,
  createModelPickerModalDescriptor
} from "../src/tui/interactivePickers.ts"
import {
  WAVE3_MODAL_IDS,
  createChatAppModalCoordinator
} from "../src/tui/modalDispatcher.ts"
import {
  planStaticTurnSegments,
  reconstructTurnsFromChatHistory
} from "../src/tui/transcriptController.ts"

const testDir = path.dirname(fileURLToPath(import.meta.url))
const psionicCodeRoot = path.resolve(testDir, "..")
const monorepoRoot = path.resolve(psionicCodeRoot, "../..")

const TC02_FACADE_FILES = [
  "apps/psionic-code/src/chat/commandRegistry.ts",
  "apps/psionic-code/src/chat/commands/types.ts",
  "apps/psionic-code/src/plugins/coreCommandContributors.ts",
  "apps/psionic-code/src/plugins/coreSessionCommandHandlers.ts",
  "apps/psionic-code/src/plugins/coreHarnessAndDomainCommandHandlers.ts",
  "apps/psionic-code/src/plugins/coreMiscCommandHandlers.ts",
  "apps/psionic-code/src/contracts/permission.ts",
  "apps/psionic-code/src/tui/chatApp.ts",
  "apps/psionic-code/src/chat/localPsionic.ts",
  "apps/psionic-code/src/tui/interactivePickers.ts",
  "apps/psionic-code/src/chat/atif.ts",
  "apps/psionic-code/src/tui/composerHelpers.ts",
  "packages/agent/src/tbench/tbenchRuntime.ts",
  "apps/psionic-code/src/tui/modalDispatcher.ts",
  "packages/agent/src/sidecars/modelQualification.ts",
  "apps/psionic-code/src/tui/transcriptController.ts",
  "apps/psionic-code/src/modes/setupCli.ts",
  "apps/psionic-code/src/tui/approvalPanel.ts"
] as const

const TC02_DECOMPOSED_DIRS = [
  "apps/psionic-code/src/contracts/permission",
  "apps/psionic-code/src/tui/chatApp",
  "apps/psionic-code/src/chat/localPsionic",
  "apps/psionic-code/src/tui/pickers",
  "apps/psionic-code/src/chat/atif",
  "apps/psionic-code/src/tui/composer",
  "packages/agent/src/tbench",
  "apps/psionic-code/src/tui/modalDispatcher",
  "packages/agent/src/sidecars/qualification",
  "apps/psionic-code/src/tui/transcript",
  "apps/psionic-code/src/modes/setup",
  "apps/psionic-code/src/tui/approval"
] as const

function walkTsFiles(absDir: string): Array<string> {
  const results: Array<string> = []
  for (const entry of fs.readdirSync(absDir, { withFileTypes: true })) {
    const full = path.join(absDir, entry.name)
    if (entry.isDirectory()) {
      results.push(...walkTsFiles(full))
    } else if (entry.isFile() && /\.(?:ts|tsx)$/.test(entry.name)) {
      results.push(full)
    }
  }
  return results.sort()
}

function countFileLines(absPath: string): number {
  const raw = fs.readFileSync(absPath, "utf8")
  if (raw.length === 0) return 0
  const lines = raw.split("\n").length
  return raw.endsWith("\n") ? lines - 1 : lines
}

function findMultiNodeSccs(adj: ReadonlyMap<string, ReadonlySet<string>>): Array<Array<string>> {
  let index = 0
  const indices = new Map<string, number>()
  const lowlink = new Map<string, number>()
  const onStack = new Set<string>()
  const stack: Array<string> = []
  const sccs: Array<Array<string>> = []

  const strongConnect = (v: string): void => {
    indices.set(v, index)
    lowlink.set(v, index)
    index += 1
    stack.push(v)
    onStack.add(v)

    for (const w of adj.get(v) ?? []) {
      if (!adj.has(w)) continue
      if (!indices.has(w)) {
        strongConnect(w)
        lowlink.set(v, Math.min(lowlink.get(v)!, lowlink.get(w)!))
      } else if (onStack.has(w)) {
        lowlink.set(v, Math.min(lowlink.get(v)!, indices.get(w)!))
      }
    }

    if (lowlink.get(v) === indices.get(v)) {
      const comp: Array<string> = []
      while (stack.length > 0) {
        const w = stack.pop()!
        onStack.delete(w)
        comp.push(w)
        if (w === v) break
      }
      if (comp.length > 1) sccs.push(comp.sort())
    }
  }

  for (const v of adj.keys()) {
    if (!indices.has(v)) strongConnect(v)
  }
  return sccs
}

describe("TC-02 (#14955): decompose all 13 non-chat god-files <= 1,500 LOC and burn tc02 allowlists to zero", () => {
  it("burns allowlist-tc02-files.json, allowlist-tc02-effect-runs.json, and check-architecture.mjs ratchets to zero", () => {
    const filesAllowlist = JSON.parse(
      fs.readFileSync(path.join(monorepoRoot, "scripts/ci/allowlist-tc02-files.json"), "utf8")
    ) as Record<string, unknown>
    const effectAllowlist = JSON.parse(
      fs.readFileSync(path.join(monorepoRoot, "scripts/ci/allowlist-tc02-effect-runs.json"), "utf8")
    ) as Record<string, unknown>

    expect(filesAllowlist).toEqual({})
    expect(effectAllowlist).toEqual({})

    const archPath = path.join(monorepoRoot, "apps/web/scripts/check-architecture.mjs")
    const archRaw = fs.readFileSync(archPath, "utf8")
    expect(archRaw).not.toContain("packages/agent/src/tbench/tbenchRuntime.ts")
    expect(archRaw).not.toContain("packages/agent/src/sidecars/modelQualification.ts")
  })

  it("keeps every tc02 facade and decomposed submodule <= 1,500 LOC with 0 Effect.run* escapes and 0 circular-import SCCs", async () => {
    const thinCoreMod = (await import(
      pathToFileURL(path.join(monorepoRoot, "scripts/ci/check-thin-core.mjs")).href
    )) as {
      readonly analyzeSourceFileAst: (
        relPath: string,
        content: string
      ) => {
        readonly directRunCalls: ReadonlyArray<{ readonly line: number; readonly method?: string }>
        readonly runWithCalls: ReadonlyArray<{ readonly line: number; readonly method?: string }>
        readonly managedRuntimeCalls: ReadonlyArray<{ readonly line: number }>
        readonly runMainCalls: ReadonlyArray<{ readonly line: number }>
        readonly runtimeMethodCalls: ReadonlyArray<{
          readonly line: number
          readonly receiver: string
          readonly method: string
        }>
        readonly packedStatementLines: ReadonlyArray<{
          readonly line: number
          readonly statementCount: number
        }>
        readonly moduleSpecifiers: ReadonlyArray<{
          readonly specifier: string
          readonly line: number
        }>
      }
    }

    const allOwnedAbsPaths = new Set<string>()
    for (const rel of TC02_FACADE_FILES) {
      const abs = path.join(monorepoRoot, rel)
      expect(fs.existsSync(abs), `Missing facade ${rel}`).toBe(true)
      allOwnedAbsPaths.add(abs)
    }
    for (const relDir of TC02_DECOMPOSED_DIRS) {
      const absDir = path.join(monorepoRoot, relDir)
      expect(fs.existsSync(absDir), `Missing decomposed dir ${relDir}`).toBe(true)
      const files = walkTsFiles(absDir)
      expect(files.length, `Expected submodules in ${relDir}`).toBeGreaterThanOrEqual(2)
      for (const f of files) allOwnedAbsPaths.add(f)
    }

    const sortedAbs = [...allOwnedAbsPaths].sort()
    const ownedSet = new Set(sortedAbs.map((p) => path.resolve(p)))
    const adj = new Map<string, Set<string>>()

    for (const absPath of sortedAbs) {
      const resolvedAbs = path.resolve(absPath)
      const rel = path.relative(monorepoRoot, resolvedAbs).split(path.sep).join("/")
      const lines = countFileLines(resolvedAbs)
      expect(lines, `${rel} (${lines}L) exceeds 1,500 LOC`).toBeLessThanOrEqual(1500)

      const ast = thinCoreMod.analyzeSourceFileAst(rel, fs.readFileSync(resolvedAbs, "utf8"))
      expect(ast.directRunCalls, `${rel} has directRun escapes`).toEqual([])
      expect(ast.runWithCalls, `${rel} has runWith escapes`).toEqual([])
      expect(ast.managedRuntimeCalls, `${rel} has ManagedRuntime.make escapes`).toEqual([])
      expect(ast.runMainCalls, `${rel} has runMain escapes`).toEqual([])
      expect(ast.runtimeMethodCalls, `${rel} has runtime.run* escapes`).toEqual([])
      expect(ast.packedStatementLines, `${rel} has ;-packed lines`).toEqual([])

      const edges = new Set<string>()
      for (const { specifier: spec } of ast.moduleSpecifiers) {
        if (!spec.startsWith(".")) continue
        const candidateBase = path.resolve(path.dirname(resolvedAbs), spec)
        for (const cand of [candidateBase, `${candidateBase}.ts`, path.join(candidateBase, "index.ts")]) {
          if (ownedSet.has(cand)) {
            edges.add(path.relative(monorepoRoot, cand).split(path.sep).join("/"))
          }
        }
      }
      adj.set(rel, edges)
    }

    expect(findMultiNodeSccs(adj)).toEqual([])

    const archMod = (await import(
      pathToFileURL(path.join(monorepoRoot, "apps/web/scripts/check-architecture.mjs")).href
    )) as {
      readonly auditDirectoryImportSccs: (
        root: string,
        targetRel: string
      ) => Promise<ReadonlyArray<ReadonlyArray<string>>>
    }
    for (const relDir of TC02_DECOMPOSED_DIRS) {
      const dirSccs = await archMod.auditDirectoryImportSccs(monorepoRoot, relDir)
      expect(dirSccs, `Circular imports inside ${relDir}`).toEqual([])
    }
  })

  it("preserves public API parity and behavior across chat, contracts, modes, TUI, qualification, and tbench facades", async () => {
    // 1. CommandRegistry + /tasks stop via SessionRunner / backgroundEffect (0 interior runtime.run* escapes)
    const stoppedTaskIds: Array<string> = []
    const registry = new CommandRegistry()
    expect(registry.resolve("help")?.descriptor.name).toBe("help")
    const fakeSession = {
      cwd: "/tmp",
      getSessionRunner: () => ({
        forkBackgroundSync: <A, E>(_label: string, eff: Effect.Effect<A, E>) => {
          Effect.runSync(Effect.ignore(eff))
        }
      }),
      getTaskRuntime: () => ({
        listTasks: () => [
          { id: "task_tc02_1", kind: "bash", status: "running", label: "sleep 5", startedAt: 1 }
        ],
        getTask: (id: string) =>
          id === "task_tc02_1"
            ? { id: "task_tc02_1", kind: "bash", status: "running", label: "sleep 5", startedAt: 1 }
            : undefined,
        stopTask: (id: string) =>
          Effect.sync(() => {
            stoppedTaskIds.push(id)
          })
      })
    }
    const stopOutcome = registry.dispatch("/tasks stop task_tc02_1", fakeSession as never)
    expect(stopOutcome.kind).toBe("output")
    expect(stoppedTaskIds).toEqual(["task_tc02_1"])

    // 2. Permission AST & bypass-immune safety rules
    const parsedAst = parseShellCommandAst("git status && rm -rf /tmp/safe_tc02")
    expect(parsedAst.isCompound).toBe(true)
    const explicitDenyWins = evaluatePermission({
      toolName: "write_file",
      isReadOnly: false,
      isFileEdit: true,
      input: { path: path.join(os.tmpdir(), "repo/secret.txt"), content: "secret\n" },
      cwd: path.join(os.tmpdir(), "repo"),
      mode: "bypassPermissions",
      rules: [{ toolName: "write_file", behavior: "deny", source: "userSettings" }]
    })
    expect(explicitDenyWins.behavior).toBe("deny")
    const gitHooksDontAskDeny = evaluatePermission({
      toolName: "write_file",
      isReadOnly: false,
      isFileEdit: true,
      input: { path: path.join(os.tmpdir(), "repo/.git/hooks/pre-commit"), content: "#!/bin/sh\n" },
      cwd: path.join(os.tmpdir(), "repo"),
      mode: "dontAsk",
      rules: []
    })
    expect(gitHooksDontAskDeny.behavior).toBe("deny")

    // 3. Local Psionic Qwen4 effort normalization & TC-04 /server_info schema
    expect(clampQwen4NativeReasoningEffort("xhigh")).toBe("xhigh")
    const decodedInfo = decodePsionicServerInfoText(
      JSON.stringify({ model: "local/pq4a", max_ctx: 65536, capabilities: { strict_tools: true } })
    )
    expect(decodedInfo?.model).toBe("local/pq4a")
    expect(decodedInfo?.max_ctx).toBe(65536)

    // 4. ATIF v2 export args & trajectory builder
    const exportArgs = parseExportArgs("--format json --redact out.atif.json")
    expect(exportArgs.format).toBe("atif-v1")
    expect(exportArgs.redact).toBe(true)
    const atifDoc = buildAtifDocument({
      sessionId: "sess_tc02",
      cwd: "/tmp/proj",
      model: "local/pq4a",
      provider: "psionic-pq4a",
      history: [
        { role: "user", content: "Hello" },
        { role: "assistant", content: "Hi there!" }
      ]
    })
    expect(atifDoc.steps.length).toBe(2)

    // 5. Setup CLI onboarding & wizard controller
    const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), "tc02-setup-"))
    try {
      expect(needsFirstRunOnboarding({ homeDir: tmpHome, isTty: false, env: {} })).toBe(false)
      expect(ONBOARDING_THEME_OPTIONS.length).toBeGreaterThan(0)
      expect(typeof OnboardingWizardController).toBe("function")
    } finally {
      fs.rmSync(tmpHome, { recursive: true, force: true })
    }

    // 6. TUI ApprovalPanel, TranscriptController, ComposerHelpers, InteractivePickers, ModalDispatcher, ChatApp
    expect(detectDestructiveShellWarnings("git reset --hard HEAD~1").length).toBeGreaterThan(0)
    const approvalQueue = new ApprovalQueueController({ cwd: "/tmp" })
    const approvalPromise = approvalQueue.enqueueStructured({
      toolName: "bash",
      rawArgs: JSON.stringify({ command: "echo hi" }),
      summary: "echo hi",
      reason: "Needs approval"
    })
    expect(approvalQueue.hasPending()).toBe(true)
    approvalQueue.decideCurrent("allow-once")
    expect((await approvalPromise).kind).toBe("allow")

    const segments = planStaticTurnSegments({
      reasoning: "step 1",
      tools: [],
      reply: "done"
    })
    expect(segments.map((s) => s.kind)).toEqual(["thinking", "prose"])
    expect(
      reconstructTurnsFromChatHistory([
        { role: "user", content: "ping" },
        { role: "assistant", content: "pong" }
      ]).length
    ).toBe(1)

    const pasteReg = new PasteRegistry({ maxLines: 2, maxChars: 10 })
    const pasted = pasteReg.registerPaste("line1\nline2\nline3\n")
    expect(pasted.collapsed).toBe(true)
    expect(pasteReg.expandText(pasted.textToInsert)).toBe("line1\nline2\nline3\n")
    const killRing = new ComposerKillRing()
    const killed = killRing.killWordBackward("hello world", 11)
    expect(killed.text).toBe("hello ")
    expect(killRing.yank("hello ", 6)?.text).toBe("hello world")
    const stash = new PromptStash()
    expect(stash.stash("draft prompt")).toBe(true)
    expect(stash.pop()).toBe("draft prompt")

    const modelPicker = createModelPickerModalDescriptor({
      models: [
        {
          id: "local/pq4a",
          label: "PQ4A",
          provider: "psionic-pq4a",
          protocol: "openai",
          status: "local-installed",
          baseUrl: "http://127.0.0.1:8093/v1"
        }
      ]
    })
    expect(modelPicker.controller.getState().items.length).toBeGreaterThan(0)
    expect(typeof ConfigModalController).toBe("function")

    const coordinator = createChatAppModalCoordinator()
    expect(coordinator.isOpen()).toBe(false)
    expect(WAVE3_MODAL_IDS).toContain("config")
    expect(typeof launchChatTui).toBe("function")
    expect(new PluginTuiSlotRegistry()).toBeInstanceOf(PluginTuiSlotRegistry)
    expect(new StalledRetryTracker()).toBeInstanceOf(StalledRetryTracker)
    expect(createTuiSessionStore({ sessionId: "sess_tc02" }).getState().sessionId).toBe("sess_tc02")

    // 7. ModelQualificationService & TBench facades
    expect(ModelQualificationService).toBeDefined()
    expect(ModelQualificationService.Live).toBeDefined()
    expect(new ModelQualificationError("probe timeout")._tag).toBe("ModelQualificationError")
    expect(inspectThinkTagHygiene("clean reply").balanced).toBe(true)
    expect(typeof parseSidecarQualifyReceiptJson).toBe("function")

    const gpuErr = new TBenchGpuRequiredError({ slug: "cuda-kernel", gpus: 1, gpuTypes: ["H100"] })
    expect(gpuErr._tag).toBe("TBenchGpuRequiredError")
    expect(gpuErr.code).toBe("skipped_gpu_required")
    expect(new TBenchCatalogError({ message: "missing" })._tag).toBe("TBenchCatalogError")
    expect(parseDockerSizeToBytes("1.5GB")).toBe(1_500_000_000)
    expect(parseTBenchRewardOutput("1.0\n", 0, false)).toBe(1)
    expect(isSealedTBenchSplit("tb41_vault")).toBe(true)
    expect(classifyTBenchTaskSplit("any-slug", "tb4", null)).toBe("unassigned")
    const tmpColimaHome = fs.mkdtempSync(path.join(os.tmpdir(), "tc02-colima-"))
    try {
      expect(discoverColimaBootProfile(tmpColimaHome)).toBe("default")
    } finally {
      fs.rmSync(tmpColimaHome, { recursive: true, force: true })
    }
  })
})
