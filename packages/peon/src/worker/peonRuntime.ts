// Full Peon Browser Agent Orchestrator (Milestones M1–M4).
// Coordinates:
//   - Tier 0: `#authority peon-core.wasm` (zeratul-local-loop, steering, recovery, tool-repair, secret-scrub, linter)
//   - Tier 1: `PeonZealotEngine` (S1 `zealot-gate-96m-q8-v1` on WebGPU/CPU + ZCT1 cartridges + Fast Talker)
//   - Tier 2: `PeonQwen3WebGpuEngine` (100% Offline S2 `Qwen3-0.6B` on WebGPU, Stage A/B/C constrained)
//   - Tier 3: `PeonHybridCloudClient` (`POST /api/peon/chat` -> `https://openagents.com/api/v1` `openagents/pq4a`)
//   - Durable OPFS `PeonSessionJournal`, `PeonWeightCas`, Fenix CoW `PeonRepoPackWorkspace`, & `/trace`

import type { PeonModelsManifestV1 } from "../core/modelsManifest.ts"
import {
  PeonSessionJournal,
  type PeonRecoveredSession,
  type PeonStorageAdapter
} from "../core/opfsJournal.ts"
import {
  PeonCoreWasm,
  ZLL_ADMIT_OK,
  ZLL_STAGE_FORCE_ANSWER
} from "../core/peonCoreWasm.ts"
import { buildSanitizedPeonTraceJsonl } from "../core/traceExport.ts"
import { PeonRepoPackWorkspace, type RepoSummary } from "../repo/peonRepoWorkspace.ts"
import { PeonToolArchiveBm25 } from "../repo/toolArchiveBm25.ts"
import {
  isToolIdempotent,
  PeonToolRuntime,
  type PeonToolCallSpec,
  type PeonToolExecutionResult
} from "../tools/peonToolRuntime.ts"
import {
  PeonWeightCas,
  type WeightDownloadProgress
} from "../storage/opfsWeightCas.ts"
import {
  buildBoundedTaskSnapshot,
  runFastTalker,
  type FastTalkerDecision
} from "../zealot/fastTalker.ts"
import {
  PeonZealotEngine,
  type ZealotGateEvaluation
} from "../zealot/zealotEngine.ts"
import { PeonQwen3WebGpuEngine } from "../qwen3/qwen3WebGpu.ts"
import {
  PeonHybridCloudClient,
  type CloudPq4aMessage
} from "./cloudPq4aClient.ts"

export type PeonExecutionMode = "sandbox" | "hybrid" | "offline"

export type PeonEvent =
  | { readonly _tag: "TurnStart"; readonly turnId: string; readonly prompt: string; readonly redactedCount: number }
  | { readonly _tag: "ReasoningDelta"; readonly turnId: string; readonly text: string }
  | { readonly _tag: "ToolCallStart"; readonly turnId: string; readonly id: string; readonly name: string; readonly args: Record<string, unknown> }
  | { readonly _tag: "ToolCallResult"; readonly turnId: string; readonly result: PeonToolExecutionResult }
  | { readonly _tag: "Delta"; readonly turnId: string; readonly text: string }
  | { readonly _tag: "SteeringQueued"; readonly id: number; readonly pendingCount: number }
  | { readonly _tag: "FastTalkerReply"; readonly decision: FastTalkerDecision }
  | { readonly _tag: "ModelProgress"; readonly tier: "tier1" | "tier2"; readonly stage: string; readonly pct: number }
  | {
      readonly _tag: "Done"
      readonly turnId: string
      readonly text: string
      readonly engine: string
      readonly elapsedMs: number
      readonly toolCount: number
      readonly redactedCount: number
      readonly compiledContextBytes: number
      readonly tokensPerSec?: number
      readonly zealotGate?: ZealotGateEvaluation
      readonly lintFlags?: number
    }
  | { readonly _tag: "Error"; readonly turnId: string; readonly message: string }

export interface PeonRuntimeOptions {
  readonly sessionId?: string
  readonly tarballProxyBase?: string
  readonly chatEndpoint?: string
  readonly fetchImpl?: typeof fetch
  readonly mode?: PeonExecutionMode
}

const SAVE_BEFORE_SEND_KEY = "peon-sessions/save-before-send.json"

export class PeonRuntime {
  readonly core: PeonCoreWasm
  readonly workspace: PeonRepoPackWorkspace
  readonly archive: PeonToolArchiveBm25
  readonly tools: PeonToolRuntime
  readonly journal: PeonSessionJournal
  readonly weightCas: PeonWeightCas
  readonly cloudClient: PeonHybridCloudClient

  mode: PeonExecutionMode
  zealot: PeonZealotEngine | null = null
  qwen3: PeonQwen3WebGpuEngine | null = null
  lastZealotEval: ZealotGateEvaluation | null = null

  private readonly storage: PeonStorageAdapter
  private readonly steeringPayloads = new Map<number, string>()
  private readonly recentFacts: string[] = []
  private readonly chatHistory: Array<{ readonly role: "user" | "assistant"; readonly content: string }> = []
  private activeTurnRunning = false
  private activeToolName: string | null = null
  private currentRoundIdx = 0
  private turnSeq = 0

  constructor(
    core: PeonCoreWasm,
    storage: PeonStorageAdapter,
    options: PeonRuntimeOptions = {}
  ) {
    this.core = core
    this.storage = storage
    this.mode = options.mode ?? "sandbox"
    this.workspace = new PeonRepoPackWorkspace(core, storage)
    this.archive = new PeonToolArchiveBm25()
    const safeFetch: typeof fetch = options.fetchImpl ?? ((input, init) => globalThis.fetch(input, init))
    this.tools = new PeonToolRuntime(core, this.workspace, this.archive, {
      tarballProxyBase: options.tarballProxyBase,
      fetchImpl: safeFetch
    })
    this.journal = new PeonSessionJournal(options.sessionId ?? "default", storage)
    this.weightCas = new PeonWeightCas(safeFetch)
    this.cloudClient = new PeonHybridCloudClient(core, {
      endpoint: options.chatEndpoint ?? "/api/peon/chat",
      fetchImpl: safeFetch
    })
  }

  setMode(next: PeonExecutionMode): void {
    this.mode = next
  }

  currentEngineLabel(): string {
    if (this.mode === "offline" && this.qwen3) {
      return `Peon Local · ${this.qwen3.config.modelName} (${this.qwen3.deviceLabel})`
    }
    if (this.mode === "hybrid") {
      return this.zealot
        ? `Peon Hybrid · S1 Zealot-96M (${this.zealot.backend}) + Cloud PQ4A`
        : "Peon Hybrid · Cloud PQ4A"
    }
    if (this.zealot) {
      return `Peon Sandbox · S1 Zealot-96M (${this.zealot.backend})`
    }
    return `Peon Sandbox · peon-core.wasm (${(this.core.wasmBytes / 1024).toFixed(1)} KiB)`
  }

  async recoverSession(): Promise<PeonRecoveredSession> {
    return this.journal.recover()
  }

  async mountDemoOarp1Zst(zstBytes: Uint8Array): Promise<RepoSummary> {
    return this.workspace.mountCompressedOarp1Zst(zstBytes)
  }

  /** Loads real S1 `zealot-gate-96m-q8-v1` (ZQ8 + ZBPE) from OPFS CAS or CDN. */
  async loadZealotS1(
    manifest: PeonModelsManifestV1,
    onProgress?: (stage: string, pct: number, cachedHit: boolean) => void
  ): Promise<{ readonly backend: "webgpu" | "cpu-wasm"; readonly deviceLabel: string; readonly cachedHit: boolean }> {
    if (this.zealot) {
      return {
        backend: this.zealot.backend,
        deviceLabel: this.zealot.deviceLabel,
        cachedHit: true
      }
    }
    const t1 = manifest.tiers.tier1
    const zbpeRes = await this.weightCas.ensureBytes(
      {
        id: "zealot-bpe-32k.zbpe",
        url: t1.zbpeUrl,
        expectedSha256: t1.zbpeSha256,
        expectedBytes: t1.zbpeBytes
      },
      (p: WeightDownloadProgress) => {
        onProgress?.(`BPE tokenizer (${p.phase})`, p.phase === "cached" ? 8 : 4, p.cachedHit)
      }
    )
    const zq8Res = await this.weightCas.ensureBytes(
      {
        id: t1.id,
        url: t1.zq8Url,
        expectedSha256: t1.zq8Sha256,
        expectedBytes: t1.expectedBytes
      },
      (p: WeightDownloadProgress) => {
        const pct = p.totalBytes > 0 ? 10 + Math.floor((p.loadedBytes / p.totalBytes) * 80) : 50
        onProgress?.(`Zealot-96M (${p.phase})`, pct, p.cachedHit)
      }
    )
    onProgress?.("Compiling Zealot-96M WebGPU kernels", 92, zq8Res.cachedHit)
    this.zealot = await PeonZealotEngine.create(zq8Res.bytes, zbpeRes.bytes, { preferWebGpu: true })
    onProgress?.(`Zealot-96M ready (${this.zealot.backend})`, 100, zq8Res.cachedHit)
    return {
      backend: this.zealot.backend,
      deviceLabel: this.zealot.deviceLabel,
      cachedHit: zq8Res.cachedHit
    }
  }

  /** Streams real S2 `Qwen3-0.6B` GGUF into OPFS CAS and sharded WebGPU VRAM (`<= 48 MiB`/shard). */
  async loadQwen3S2(
    manifest: PeonModelsManifestV1,
    onProgress?: (stage: string, pct: number, cachedHit: boolean) => void
  ): Promise<{ readonly modelName: string; readonly deviceLabel: string; readonly cachedHit: boolean; readonly maxBufferBytes: number }> {
    if (this.qwen3) {
      return {
        modelName: this.qwen3.config.modelName,
        deviceLabel: this.qwen3.deviceLabel,
        cachedHit: true,
        maxBufferBytes: this.qwen3.maxBufferBytes
      }
    }
    // Check OPFS SaveBeforeSend crash-loop circuit breaker (`crash_loop_after = 3`, FX-A12)
    await this.checkAndArmSaveBeforeSend("qwen3_load")
    try {
      const t2 = manifest.tiers.tier2
      const fileRes = await this.weightCas.ensureFileHandle(
        {
          id: t2.id,
          url: t2.ggufUrl,
          expectedBytes: t2.expectedBytes
        },
        (p) => {
          const pct = p.totalBytes > 0 ? Math.floor((p.loadedBytes / p.totalBytes) * 55) : 20
          onProgress?.(`Qwen3-0.6B (${p.phase})`, pct, p.cachedHit)
        }
      )
      this.qwen3 = await PeonQwen3WebGpuEngine.create(fileRes.file, {
        maxCtx: 1024,
        onProgress: (stage, pct) => {
          onProgress?.(stage, 55 + Math.floor(pct * 0.45), fileRes.cachedHit)
        }
      })
      await this.clearSaveBeforeSend()
      return {
        modelName: this.qwen3.config.modelName,
        deviceLabel: this.qwen3.deviceLabel,
        cachedHit: fileRes.cachedHit,
        maxBufferBytes: this.qwen3.maxBufferBytes
      }
    } catch (err) {
      throw err
    }
  }

  private async checkAndArmSaveBeforeSend(op: string): Promise<void> {
    const raw = await this.storage.readText(SAVE_BEFORE_SEND_KEY)
    let streak = 0
    if (raw) {
      try {
        const parsed = JSON.parse(raw) as { streak?: number }
        streak = Number(parsed.streak ?? 0)
      } catch {
        streak = 0
      }
    }
    if (streak >= 3) {
      throw new Error(
        `SaveBeforeSend crash-loop guard tripped after ${streak} abrupt crashes during ${op}. Reset session to retry.`
      )
    }
    await this.storage.writeText(
      SAVE_BEFORE_SEND_KEY,
      JSON.stringify({ op, streak: streak + 1, ts: Date.now() })
    )
  }

  private async clearSaveBeforeSend(): Promise<void> {
    await this.storage.writeText(SAVE_BEFORE_SEND_KEY, JSON.stringify({ op: "clean", streak: 0, ts: Date.now() }))
  }

  queueSteering(message: string): { readonly id: number; readonly pendingCount: number } {
    const clean = this.core.scrubSecrets(message.trim()).scrubbed
    const bytes = new TextEncoder().encode(clean).byteLength
    const id = this.core.steerPush(bytes)
    if (id > 0) this.steeringPayloads.set(id, clean)
    return { id, pendingCount: this.core.steerPendingCount() }
  }

  /** Mid-turn S1 Fast Talker (`FX-A4`): resolves `status` queries instantly without interrupting S2! */
  steerMidTurn(message: string): { readonly decision: FastTalkerDecision; readonly steeringId: number } {
    const s = this.workspace.currentSummary()
    const snapshot = buildBoundedTaskSnapshot(this.core, {
      repo: s.repo,
      activeEngine: this.currentEngineLabel(),
      activeTool: this.activeToolName,
      roundIdx: this.currentRoundIdx,
      maxRounds: 4,
      modifiedFiles: this.workspace.listCowChanges().map((e) => e.path),
      rawFacts: this.recentFacts
    })
    const decision = runFastTalker(message, snapshot)
    let steeringId = 0
    if (decision.interruptReasoner) {
      steeringId = this.queueSteering(message).id
    }
    return { decision, steeringId }
  }

  async exportSanitizedTraceJsonl(): Promise<string> {
    const recovered = await this.journal.recover()
    return buildSanitizedPeonTraceJsonl(this.core, {
      sessionId: this.journal.sessionId,
      mode: this.currentEngineLabel(),
      repoSummary: this.workspace.compactPromptSummary(),
      wasmBytes: this.core.wasmBytes,
      entries: recovered.entries
    })
  }

  private planExplicitToolCalls(prompt: string): ReadonlyArray<PeonToolCallSpec> {
    const trimmed = prompt.trim()
    const lower = trimmed.toLowerCase()
    const mk = (idx: number, name: string, args: Record<string, unknown>): PeonToolCallSpec => ({
      id: `peon_tc_${this.turnSeq}_${idx}`,
      name,
      arguments: args
    })

    if (lower.startsWith("js:") || lower.startsWith("eval ")) {
      const code = lower.startsWith("js:") ? trimmed.slice(3).trim() : trimmed.slice(5).trim()
      return [mk(1, "js_eval", { code })]
    }
    if (lower === "map" || lower === "repo map" || lower === "repo_map") return [mk(1, "repo_map", {})]
    if (lower === "log" || lower === "commits" || lower === "git log" || lower === "repo log" || lower === "repo_log") {
      return [mk(1, "repo_log", { limit: 15 })]
    }
    if (lower === "diff" || lower === "git diff" || lower === "repo diff" || lower === "repo_diff") {
      return [mk(1, "repo_diff", {})]
    }
    if (lower === "reset" || lower === "repo reset" || lower === "repo_reset") {
      return [mk(1, "repo_reset", {})]
    }
    if (lower === "ls" || lower === "list" || lower.startsWith("ls ")) {
      const dir = lower.startsWith("ls ") ? trimmed.slice(3).trim() : "."
      return [mk(1, "list_dir", { path: dir || "." })]
    }
    if (lower === "status" || lower === "device status" || lower === "device_status") {
      return [mk(1, "device_status", {})]
    }
    if (lower.startsWith("sync ") || lower.startsWith("github_sync ")) {
      const rest = trimmed.replace(/^(?:sync|github_sync)\s+/i, "").trim()
      const [repo = "", ref = "main"] = rest.split(/\s+/)
      return [mk(1, "github_sync", { repo, ref })]
    }
    if (lower.startsWith("read ") || lower.startsWith("cat ")) {
      const p = trimmed.replace(/^(?:read|cat)\s+/i, "").trim()
      return [mk(1, "read", { path: p, for_edit: true })]
    }
    if (lower.startsWith("grep ") || lower.startsWith("search ")) {
      const pat = trimmed.replace(/^(?:grep|search)\s+/i, "").trim()
      return [mk(1, "grep", { pattern: pat })]
    }
    if (lower.startsWith("glob ") || lower.startsWith("find ")) {
      const pat = trimmed.replace(/^(?:glob|find)\s+/i, "").trim()
      return [mk(1, "glob", { pattern: pat })]
    }
    if (lower.startsWith("delete ") || lower.startsWith("rm ")) {
      const p = trimmed.replace(/^(?:delete|rm)\s+/i, "").trim()
      return [mk(1, "delete", { path: p })]
    }
    const editMatch = /^edit\s+(\S+)\s+replace\s+"([^"]+)"\s+with\s+"([^"]*)"$/i.exec(trimmed)
    if (editMatch) {
      return [
        mk(1, "edit", { path: editMatch[1]!, old_text: editMatch[2]!, new_text: editMatch[3]! }),
        mk(2, "repo_diff", { path: editMatch[1]! })
      ]
    }
    const writeMatch = /^write\s+(\S+)\s+([\s\S]+)$/i.exec(trimmed)
    if (writeMatch) {
      return [mk(1, "write", { path: writeMatch[1]!, content: writeMatch[2]! })]
    }
    return []
  }

  private isCodebaseQuestion(prompt: string): boolean {
    const lower = prompt.trim().toLowerCase()
    if (/\b(?:repo|repository|codebase|file|files|folder|directory|directories|readme|agents\.md|package\.json|packages|runtime|apps|wasm|coax|zealot|oarp1|diff|patch|commit|commits|grep|search|find|symbol|module|modules|structure|architecture|workspace)\b/.test(lower)) {
      return true
    }
    const words = prompt.split(/[^A-Za-z0-9_./-]+/).filter((w) => w.length >= 4)
    for (const w of words) {
      if (w.includes("/") || w.includes(".")) {
        if (this.workspace.globPaths(w, 1).length > 0) return true
      }
    }
    return false
  }

  private isShortImperativeFollowup(prompt: string): boolean {
    const lower = prompt.trim().toLowerCase()
    return (
      lower.length <= 48 &&
      /\b(?:do it|run it|show me|try it|go ahead|just do|you do|execute|run some|more|again|keep going|prove it)\b/.test(
        lower
      )
    )
  }

  private wantsJsEval(prompt: string, contextText: string): { readonly wants: boolean; readonly multi: boolean } {
    const combined = `${contextText}\n${prompt}`.toLowerCase()
    const explicitJs = /\b(?:js[_\s-]?eval|javascript|run\s+(?:js|code|script)|eval\b|js\s+code|using\s+js)\b/.test(
      prompt.toLowerCase()
    )
    const followupJs =
      this.isShortImperativeFollowup(prompt) &&
      /\b(?:js[_\s-]?eval|javascript|run\s+(?:js|code|script)|eval\b|repo\.info|js:)\b/.test(combined)
    const wants = explicitJs || followupJs
    const multi =
      wants &&
      /\b(?:bunch|multiple|several|demo|many|few|what\s+(?:else\s+)?(?:u|you)\s+can\s+do|show\s+me|do\s+it|keep\s+going|explore|analyze)\b/.test(
        combined
      )
    return { wants, multi }
  }

  private extractCleanJs(raw: string): string {
    let s = raw.trim()
    const fence = /```(?:js|javascript|ts|typescript)?\s*([\s\S]*?)```/i.exec(s)
    if (fence && fence[1]) {
      s = fence[1].trim()
    } else {
      s = s.replace(/^```(?:js|javascript)?\s*/i, "").replace(/```[\s\S]*$/, "").trim()
    }
    if (s.includes("</think>")) s = s.split("</think>").pop()!.trim()
    // Strip leading conversational prose lines if the 0.6B model prefixed code with a sentence
    const lines = s.split("\n")
    while (
      lines.length > 1 &&
      /^(?:here|sure|this|let|output|example|code|javascript)/i.test(lines[0]!.trim()) &&
      !lines[0]!.includes("=") &&
      !lines[0]!.includes("(")
    ) {
      lines.shift()
    }
    return lines.join("\n").trim()
  }

  private async generateJsEvalScript(
    userGoal: string,
    roundIdx: number,
    priorResults: ReadonlyArray<PeonToolExecutionResult>,
    lastError?: string
  ): Promise<string> {
    const qwen = this.qwen3!
    const roundFocusHints = [
      "Compute file counts and total lines of code grouped by file extension using repo.list() and repo.read(p).",
      "Find the 5 largest files by line count and extract their top exported symbols using repo.list() and repo.read(p).",
      "Inspect recent commits with repo.commits(8) and count matches of 'Peon' and 'WebGPU' using repo.grep().",
      "Inspect package.json scripts and dependencies using JSON.parse(repo.read('package.json') || '{}') and repo.info()."
    ]
    const priorSummary =
      priorResults.length === 0
        ? "(none yet)"
        : priorResults
            .slice(-3)
            .map((r, i) => `Run ${i + 1}: ${r.preview} -> ${r.ok ? r.content.slice(0, 180) : `ERROR: ${r.content.slice(0, 140)}`}`)
            .join("\n")

    const errHint = lastError ? `\nPrevious script failed with error: ${lastError}. Fix the bug and return a valid value.` : ""
    const focusHint = priorResults.length > 0 ? `\nSuggested distinct angle for step ${roundIdx + 1}: ${roundFocusHints[roundIdx % roundFocusHints.length]!}` : ""

    const codePrompt =
      `<|im_start|>system\nWrite ONLY a short, self-contained JavaScript snippet for Peon's sandboxed js_eval Worker. Output raw JavaScript ONLY — no markdown fences, no prose.\n` +
      `Available synchronous API:\n` +
      `- repo.info() -> { repo, ref, commitSha, fileCount, modifiedCount, addedCount, deletedCount }\n` +
      `- repo.list(dir?) -> string[] (all file paths)\n` +
      `- repo.glob(substr) -> string[]\n` +
      `- repo.read(path) -> string | null\n` +
      `- repo.grep(regexStr) -> Array<{ path, line, text }>\n` +
      `- repo.commits(n?) -> Array<{ sha, date, author, subject }>\n` +
      `- repo.diff() -> string\n` +
      `Rules: use only valid ES2022 JS; check null before calling .split() on repo.read(); always end with 'return ...;' returning a compact object or array.<|im_end|>\n` +
      `<|im_start|>user\nGoal: ${userGoal}${focusHint}\nAlready executed this turn:\n${priorSummary}${errHint}\nWrite the next JavaScript snippet now:<|im_end|>\n` +
      `<|im_start|>assistant\n<think>\n\n</think>\n\n`

    const gen = await qwen.generate(codePrompt, {
      maxNewTokens: 120,
      forbidToolOpen: true,
      noThink: true,
      repetitionPenalty: 1.08,
      stopStrings: ["```", "\n\n\n"],
      core: this.core
    })
    return this.extractCleanJs(gen.text)
  }

  private async runLocalAgentTurn(
    turnId: string,
    scrubbed: string,
    allowedMask: number,
    emit: (ev: PeonEvent) => void
  ): Promise<{ readonly results: ReadonlyArray<PeonToolExecutionResult>; readonly text: string; readonly tokensPerSec: number }> {
    const qwen = this.qwen3!
    const allResults: PeonToolExecutionResult[] = []
    let callSeq = 1
    const mk = (name: string, args: Record<string, unknown>): PeonToolCallSpec => ({
      id: `peon_tc_${this.turnSeq}_${callSeq++}`,
      name,
      arguments: args
    })

    const recentContextText = this.chatHistory
      .slice(-4)
      .map((m) => `${m.role}: ${m.content.slice(0, 200)}`)
      .join("\n")

    // Step 0: explicit slash/command shortcut (`js: ...`, `repo_map`, `read ...`, `edit ...`, etc.)
    const explicitCalls = this.planExplicitToolCalls(scrubbed)
    if (explicitCalls.length > 0) {
      const res = await this.executeAdmittedBatch(turnId, 0, allowedMask, explicitCalls, emit)
      allResults.push(...res)
    } else {
      const jsIntent = this.wantsJsEval(scrubbed, recentContextText)
      const targetMinJsRounds = jsIntent.multi ? 3 : jsIntent.wants ? 1 : 0
      const maxRounds = jsIntent.multi ? 3 : 3
      const executedCodes = new Set<string>()
      const fallbackJsScripts = [
        `const files = repo.list();\nconst byExt = {};\nlet totalLines = 0;\nfor (const f of files) {\n  const ext = f.includes('.') ? '.' + f.split('.').pop() : '(none)';\n  const lines = (repo.read(f) || '').split('\\n').length;\n  totalLines += lines;\n  byExt[ext] = { files: (byExt[ext]?.files || 0) + 1, lines: (byExt[ext]?.lines || 0) + lines };\n}\nreturn { totalFiles: files.length, totalLines, byExt };`,
        `const top = repo.list()\n  .map((path) => ({ path, lines: (repo.read(path) || '').split('\\n').length }))\n  .sort((a, b) => b.lines - a.lines)\n  .slice(0, 6);\nreturn { largestFiles: top };`,
        `const exportsList = repo.grep('^export (?:async )?(?:function|class|const) ');\nconst commits = repo.commits(5).map((c) => c.sha + ' ' + c.subject);\nreturn { exportHits: exportsList.length, sampleExports: exportsList.slice(0, 6).map((h) => h.path + ':' + h.line), recentCommits: commits };`
      ]

      for (let round = 0; round < maxRounds; round++) {
        this.currentRoundIdx = round

        // Stage A: Decide next action!
        let action: string
        if (round < targetMinJsRounds) {
          action = "js_eval"
        } else if (round === 0 && !jsIntent.wants && !this.isCodebaseQuestion(scrubbed) && !this.isShortImperativeFollowup(scrubbed)) {
          // Pure conversational / identity prompt -> answer immediately without unnecessary tools
          action = "answer"
        } else {
          const doneList =
            allResults.length === 0
              ? "(none)"
              : allResults.map((r) => `- ${r.preview} (${r.ok ? "ok" : "err"})`).join("\n")
          const routerPrompt =
            `<|im_start|>system\nYou are Peon's Stage A action router. Reply with exactly one action word: js_eval, repo_map, grep, read, repo_diff, or answer.<|im_end|>\n` +
            `<|im_start|>user\nRecent chat:\n${recentContextText || "(none)"}\nWorkspace: ${this.workspace.compactPromptSummary()}\nTools run this turn:\n${doneList}\nUser message: ${scrubbed}\nBest next action:<|im_end|>\n` +
            `<|im_start|>assistant\n<think>\n\n</think>\n\n`
          const choices = round === 0 ? ["js_eval", "repo_map", "grep", "read", "repo_diff", "answer"] : ["answer", "js_eval", "read", "grep", "repo_diff"]
          const scored = await qwen.scoreChoices(routerPrompt, choices)
          action = scored[0]?.choice ?? "answer"
          // If the user explicitly asked a codebase question on round 0 and 0.6B hesitated, ground with repo_map/grep/read
          if (round === 0 && action === "answer" && this.isCodebaseQuestion(scrubbed)) {
            const grounded = this.planDeterministicCalls(scrubbed)
            const res = await this.executeAdmittedBatch(turnId, round, allowedMask, grounded, emit)
            allResults.push(...res)
            break
          }
        }

        if (action === "answer") break

        if (action === "js_eval") {
          const goal =
            this.isShortImperativeFollowup(scrubbed) && recentContextText
              ? `${recentContextText}\nFollow-up: ${scrubbed}`
              : scrubbed
          let code = await this.generateJsEvalScript(goal, round, allResults)
          if (!code || code.length < 6 || executedCodes.has(code)) {
            code = fallbackJsScripts[round % fallbackJsScripts.length]!
          }
          executedCodes.add(code)
          let batch = await this.executeAdmittedBatch(turnId, round, allowedMask, [mk("js_eval", { code })], emit)
          allResults.push(...batch)
          // Self-correct once if Qwen3's generated JS threw a syntax/runtime error!
          const firstRes = batch[0]
          if (firstRes && !firstRes.ok) {
            let fixed = await this.generateJsEvalScript(goal, round, allResults, firstRes.content.slice(0, 180))
            if (!fixed || fixed === code || executedCodes.has(fixed)) {
              fixed = fallbackJsScripts[round % fallbackJsScripts.length]!
            }
            executedCodes.add(fixed)
            batch = await this.executeAdmittedBatch(turnId, round, allowedMask, [mk("js_eval", { code: fixed })], emit)
            allResults.push(...batch)
          }
        } else if (action === "repo_map") {
          const res = await this.executeAdmittedBatch(turnId, round, allowedMask, [mk("repo_map", {})], emit)
          allResults.push(...res)
        } else if (action === "repo_diff") {
          const res = await this.executeAdmittedBatch(turnId, round, allowedMask, [mk("repo_diff", {})], emit)
          allResults.push(...res)
        } else if (action === "grep") {
          const pGen = await qwen.generate(
            `<|im_start|>system\nOutput ONLY a single short search term (1-2 words, no quotes) to grep the repo for the user's question.<|im_end|>\n` +
              `<|im_start|>user\n${scrubbed}<|im_end|>\n<|im_start|>assistant\n<think>\n\n</think>\n\n`,
            { maxNewTokens: 10, forbidToolOpen: true, noThink: true, stopStrings: ["\n"] }
          )
          const pat = pGen.text.replace(/["'`\n]/g, "").trim() || "Peon"
          const res = await this.executeAdmittedBatch(turnId, round, allowedMask, [mk("grep", { pattern: pat })], emit)
          allResults.push(...res)
        } else if (action === "read") {
          const allPaths = this.workspace.listAllPaths()
          const ranked = this.core.fuzzyRank(scrubbed, allPaths, 6, 0).map((r) => allPaths[r.index]!).filter(Boolean)
          const candidates = ranked.length > 0 ? ranked : allPaths.slice(0, 6)
          const chosen =
            candidates.length === 1
              ? candidates[0]!
              : (
                  await qwen.scoreChoices(
                    `<|im_start|>user\nWhich file best answers: ${scrubbed}\nFiles:\n${candidates.join("\n")}\nBest file:<|im_end|>\n<|im_start|>assistant\n<think>\n\n</think>\n\n`,
                    candidates
                  )
                )[0]?.choice ?? candidates[0]!
          const res = await this.executeAdmittedBatch(
            turnId,
            round,
            allowedMask,
            [mk("read", { path: chosen, start_line: 1, end_line: 90, for_edit: true })],
            emit
          )
          allResults.push(...res)
        }
      }
    }

    // Stage C: Final streaming synthesis over all real tool results
    const recentTurns = this.chatHistory
      .slice(-6)
      .map((m) => `<|im_start|>${m.role}\n${m.content.slice(0, 260)}<|im_end|>\n`)
      .join("")

    let chatPrompt: string
    if (allResults.length > 0) {
      const toolDigest = allResults
        .map((r) => `[${r.preview} (${r.ok ? "ok" : "error"})]\n${r.content.slice(0, 520)}`)
        .join("\n\n")
        .slice(0, 1800)
      chatPrompt =
        `<|im_start|>system\nYou are Peon, the tiny coding agent built by OpenAgents running 100% locally in the browser on WebGPU with live js_eval, read, grep, repo_map, edit, and diff tools. You ALREADY executed the tools below. Summarize the real results clearly and concisely in plain English. Never claim you cannot run code or tools.<|im_end|>\n` +
        recentTurns +
        `<|im_start|>user\nExecuted tool results:\n${toolDigest}\n\nUser request: ${scrubbed}<|im_end|>\n` +
        `<|im_start|>assistant\n<think>\n\n</think>\n\n`
    } else {
      chatPrompt =
        `<|im_start|>system\nYou are Peon, the tiny coding agent built by OpenAgents, running 100% locally inside the user's browser on WebGPU (Qwen3-0.6B) and #authority Coax WASM (peon-core.wasm). Active workspace: ${this.workspace.compactPromptSummary()}. You have live sandboxed js_eval (with repo.info, repo.list, repo.read, repo.grep, repo.commits), repo_map, grep, read, edit, and diff tools. Answer directly and concisely.<|im_end|>\n` +
        recentTurns +
        `<|im_start|>user\n${scrubbed}<|im_end|>\n` +
        `<|im_start|>assistant\n<think>\n\n</think>\n\n`
    }

    const gen = await qwen.generate(chatPrompt, {
      maxNewTokens: 256,
      forbidToolOpen: true,
      noThink: true,
      repetitionPenalty: 1.15,
      core: this.core,
      onToken: (piece) => emit({ _tag: "Delta", turnId, text: piece })
    })
    const rawReply = gen.text.includes("</think>")
      ? gen.text.split("</think>").pop()!.trim()
      : gen.text
    const finalText = rawReply || allResults.map((r) => `**${r.preview}**\n${r.content.slice(0, 600)}`).join("\n\n")
    this.chatHistory.push({ role: "user", content: scrubbed })
    this.chatHistory.push({ role: "assistant", content: finalText })
    if (this.chatHistory.length > 8) this.chatHistory.splice(0, this.chatHistory.length - 8)
    return { results: allResults, text: finalText, tokensPerSec: gen.tokensPerSec }
  }

  private planDeterministicCalls(prompt: string): ReadonlyArray<PeonToolCallSpec> {
    const explicit = this.planExplicitToolCalls(prompt)
    if (explicit.length > 0) return explicit

    const mk = (idx: number, name: string, args: Record<string, unknown>): PeonToolCallSpec => ({
      id: `peon_tc_${this.turnSeq}_${idx}`,
      name,
      arguments: args
    })
    const tokens = prompt
      .trim()
      .split(/[^A-Za-z0-9_./-]+/)
      .filter(
        (w) =>
          w.length >= 3 &&
          ![
            "the", "and", "how", "does", "what", "where", "show", "find", "explain", "files", "this", "repo",
            "who", "are", "you", "can", "with", "for", "from", "into", "about", "that", "have", "your"
          ].includes(w.toLowerCase())
      )
    const topTerm = tokens[0] ?? "peon"
    const topMatches = this.workspace.globPaths(topTerm, 3)
    const calls: PeonToolCallSpec[] = [
      mk(1, "repo_map", { query: topTerm }),
      mk(2, "grep", { pattern: topTerm })
    ]
    if (topMatches[0]) {
      calls.push(mk(3, "read", { path: topMatches[0], start_line: 1, end_line: 80 }))
    }
    return calls
  }

  private async executeAdmittedBatch(
    turnId: string,
    roundIdx: number,
    allowedMask: number,
    plannedCalls: ReadonlyArray<PeonToolCallSpec>,
    emit: (ev: PeonEvent) => void
  ): Promise<ReadonlyArray<PeonToolExecutionResult>> {
    const admittedCalls: PeonToolCallSpec[] = []
    for (const c of plannedCalls) {
      const tid = this.core.zllToolIdFromName(c.name)
      const verdict = tid > 0 ? this.core.zllAdmitToolCall(tid, JSON.stringify(c.arguments), allowedMask) : ZLL_ADMIT_OK
      if (verdict === ZLL_ADMIT_OK) {
        admittedCalls.push(c)
        await this.journal.append("tool_intent", turnId, {
          callId: c.id,
          toolName: c.name,
          idempotent: isToolIdempotent(c.name),
          args: c.arguments
        })
        emit({ _tag: "ToolCallStart", turnId, id: c.id, name: c.name, args: c.arguments })
      }
    }
    this.activeToolName = admittedCalls[0]?.name ?? null
    const results = await this.tools.executeBatch(admittedCalls)
    this.activeToolName = null
    for (const r of results) {
      this.recentFacts.push(`${r.preview} (${r.ok ? "ok" : "err"})`)
      if (r.toolId > 0) {
        this.core.zllRecordToolOutcome(r.toolId, r.ok)
        this.core.zllWmRecordDigest(r.toolId, roundIdx, r.ok, r.preview, r.content.slice(0, 900))
      }
      if (r.ok && r.filePath && (r.name === "read" || r.name === "edit" || r.name === "write")) {
        this.core.zllWmUpsertFile(r.filePath, 1, 80, 30_000, r.content.slice(0, 700))
      }
      await this.journal.append("tool_result", turnId, {
        callId: r.id,
        toolName: r.name,
        ok: r.ok,
        preview: r.preview,
        filePath: r.filePath ?? null
      })
      emit({ _tag: "ToolCallResult", turnId, result: r })
    }
    return results
  }

  async runTurn(
    rawPrompt: string,
    emit: (ev: PeonEvent) => void
  ): Promise<{ readonly turnId: string; readonly text: string; readonly results: ReadonlyArray<PeonToolExecutionResult> }> {
    const t0 = performance.now()
    if (this.activeTurnRunning) {
      const { decision, steeringId } = this.steerMidTurn(rawPrompt)
      emit({ _tag: "FastTalkerReply", decision })
      if (steeringId > 0) {
        emit({ _tag: "SteeringQueued", id: steeringId, pendingCount: this.core.steerPendingCount() })
      }
      return { turnId: "steered", text: decision.reply, results: [] }
    }

    this.activeTurnRunning = true
    this.currentRoundIdx = 0
    this.turnSeq += 1
    const turnId = `turn_${this.turnSeq}_${Date.now()}`
    let { scrubbed, redactedCount } = this.core.scrubSecrets(rawPrompt.trim())
    let zealotGate: ZealotGateEvaluation | undefined

    try {
      // Run real S1 Zealot-96M pre-gate & BIO redaction whenever loaded!
      if (this.zealot) {
        const topFiles = this.workspace.listAllPaths().slice(0, 6)
        zealotGate = await this.zealot.evaluateGateAndRedact(scrubbed, topFiles, scrubbed)
        this.lastZealotEval = zealotGate
        if (zealotGate.bioSpans.length > 0) {
          scrubbed = zealotGate.scrubbedText
          redactedCount += zealotGate.bioSpans.length
        }
        this.recentFacts.push(
          `S1 Zealot (${zealotGate.backend}, ${zealotGate.elapsedMs.toFixed(1)} ms): pDest=${zealotGate.pDestructive.toFixed(2)}, bio=${zealotGate.bioSpans.length}`
        )
      }

      await this.journal.append("turn_started", turnId, { prompt: scrubbed, redactedCount, mode: this.mode })
      emit({ _tag: "TurnStart", turnId, prompt: scrubbed, redactedCount })

      this.core.zllReset()
      const allowedMask = this.core.zllAllowedMask(this.workspace.hasMountedPack)
      this.core.zllWmSetGoal(scrubbed, this.workspace.compactPromptSummary(), 0, 4)
      const plan = this.core.zllPlanRound({
        roundIdx: 0,
        maxRounds: 4,
        maxCtx: 2048,
        promptEstTokens: Math.ceil(scrubbed.length / 3),
        hasRepoPack: this.workspace.hasMountedPack
      })
      emit({
        _tag: "ReasoningDelta",
        turnId,
        text: `peon-core.wasm (#authority zll_plan_round): mode=${plan.mode}, mask=0x${plan.allowedToolMask.toString(16)}, redact=${redactedCount}`
      })

      const allResults: PeonToolExecutionResult[] = []
      let finalText = ""
      let tokensPerSec: number | undefined

      // ---- Mode A: Peon Hybrid (Cloud openagents/pq4a via /api/peon/chat) ----
      if (this.mode === "hybrid") {
        const cloudMessages: CloudPq4aMessage[] = [{ role: "user", content: scrubbed }]
        const agentsMd = this.workspace.readFile("AGENTS.md") ?? undefined
        for (let round = 0; round < 3; round++) {
          this.currentRoundIdx = round
          const res = await this.cloudClient.callTurn(cloudMessages, this.workspace.compactPromptSummary(), {
            zealot: this.zealot,
            agentsRules: agentsMd
          })
          redactedCount += res.redactedPreEgressCount
          if (res.toolCalls.length === 0) {
            finalText = res.assistantText || "(empty cloud response)"
            break
          }
          const batchRes = await this.executeAdmittedBatch(turnId, round, allowedMask, res.toolCalls, emit)
          allResults.push(...batchRes)
          cloudMessages.push({
            role: "assistant",
            content: res.assistantText,
            tool_calls: res.toolCalls.map((tc) => ({
              id: tc.id,
              type: "function",
              function: { name: tc.name, arguments: JSON.stringify(tc.arguments) }
            }))
          })
          for (const br of batchRes) {
            cloudMessages.push({ role: "tool", tool_call_id: br.id, content: br.content })
          }
        }
      }
      // ---- Mode B: Peon Local / Offline (100% Local Qwen3 WebGPU, Real Multi-Round Stage A/B/C Agent Loop) ----
      else if (this.mode === "offline" && this.qwen3) {
        await this.checkAndArmSaveBeforeSend("qwen3_turn")
        try {
          const localRes = await this.runLocalAgentTurn(turnId, scrubbed, allowedMask, emit)
          allResults.push(...localRes.results)
          tokensPerSec = localRes.tokensPerSec
          finalText = localRes.text
          await this.clearSaveBeforeSend()
        } catch (err) {
          throw err
        }
      }
      // ---- Mode C: Peon Sandbox (Instant #authority WASM + 16 Tools + optional S1 Zealot) ----
      else {
        const plannedCalls = this.planDeterministicCalls(scrubbed)
        const batchRes = await this.executeAdmittedBatch(turnId, 0, allowedMask, plannedCalls, emit)
        allResults.push(...batchRes)
        const replyParts = batchRes.map((r) =>
          r.diff
            ? `**\`${r.preview}\`**\n\n\`\`\`diff\n${r.diff}\n\`\`\``
            : `**\`${r.preview}\`**\n\n\`\`\`\n${r.content.slice(0, 3200)}\n\`\`\``
        )
        finalText =
          replyParts.length > 0
            ? replyParts.join("\n\n")
            : `Peon Sandbox active on \`${this.workspace.compactPromptSummary()}\`.`
      }

      // Check `#authority peon-steering.coax` boundary admission
      const steeredId = this.core.steerTakeAtBoundary()
      if (steeredId > 0) {
        const msg = this.steeringPayloads.get(steeredId) ?? ""
        this.core.steerConfirm(steeredId)
        this.steeringPayloads.delete(steeredId)
        if (msg) finalText += `\n\n_Mid-turn steering admitted (id=${steeredId}):_ ${msg}`
      }

      // Zero-LLM post-synthesis citation & failed-tool truth linter (`FX-A1`)
      const failedCount = allResults.filter((r) => !r.ok).length
      const lint = this.core.lintSynthesis(finalText, failedCount)
      if (lint.falseSuccessClaim) {
        finalText += `\n\n[check: ${failedCount} tool call(s) failed during this turn; inspect tool cards above.]`
      } else if (lint.emptyBody) {
        finalText = `Completed ${allResults.length} tool call(s) on ${this.workspace.compactPromptSummary()}.`
      }

      const compiledPrompt = this.core.zllCompilePrompt({
        stage: ZLL_STAGE_FORCE_ANSWER,
        allowedMask,
        maxPromptBytes: 6144
      })

      if (this.mode !== "offline" || !this.qwen3) {
        emit({ _tag: "Delta", turnId, text: finalText })
      }

      const elapsedMs = Math.max(0.5, performance.now() - t0)
      const engine = this.currentEngineLabel()
      await this.journal.append("turn_committed", turnId, {
        engine,
        elapsedMs,
        toolCount: allResults.length,
        compiledContextBytes: compiledPrompt.length,
        lintFlags: lint.flags,
        reply: finalText.slice(0, 1200)
      })
      this.core.recRecordCleanStop()

      emit({
        _tag: "Done",
        turnId,
        text: finalText,
        engine,
        elapsedMs,
        toolCount: allResults.length,
        redactedCount,
        compiledContextBytes: compiledPrompt.length,
        tokensPerSec,
        zealotGate,
        lintFlags: lint.flags
      })

      return { turnId, text: finalText, results: allResults }
    } finally {
      this.activeTurnRunning = false
      this.activeToolName = null
    }
  }
}
