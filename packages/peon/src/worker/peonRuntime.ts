// Peon M1 Deterministic Agent Runtime (`PeonRuntime`).
// Orchestrates `#authority peon-core.wasm` (zeratul-local-loop, peon-steering, peon-recovery,
// secret-scrub, fuzzy-rank), `PeonRepoPackWorkspace` (OARP1 + OPFS CoW), `PeonToolRuntime` (16 tools),
// and `PeonSessionJournal` (CRC32C append-only log + draft autosave + private `/trace` export).
//
// Honesty invariant: In M1 (Tier 0 Sandbox), Peon executes real deterministic tools & `#authority`
// FSM transitions and ALWAYS reports its exact engine badge (`Peon Sandbox · peon-core.wasm`).
// Zero fake neural latency numbers or fabricated routing probabilities.

import {
  ZLL_ADMIT_OK,
  ZLL_STAGE_FORCE_ANSWER,
  type PeonCoreWasm
} from "../core/peonCoreWasm.ts"
import {
  PeonSessionJournal,
  type PeonRecoveredSession,
  type PeonStorageAdapter
} from "../core/opfsJournal.ts"
import { buildSanitizedPeonTraceJsonl } from "../core/traceExport.ts"
import { PeonRepoPackWorkspace, type RepoSummary } from "../repo/peonRepoWorkspace.ts"
import {
  PeonToolRuntime,
  isToolIdempotent,
  type PeonToolCallSpec,
  type PeonToolExecutionResult
} from "../tools/peonToolRuntime.ts"

export type PeonEvent =
  | { readonly _tag: "TurnStart"; readonly turnId: string; readonly prompt: string; readonly redactedCount: number }
  | { readonly _tag: "ReasoningDelta"; readonly turnId: string; readonly text: string }
  | { readonly _tag: "ToolCallStart"; readonly turnId: string; readonly id: string; readonly name: string; readonly args: Record<string, unknown> }
  | { readonly _tag: "ToolCallResult"; readonly turnId: string; readonly result: PeonToolExecutionResult }
  | { readonly _tag: "Delta"; readonly turnId: string; readonly text: string }
  | {
      readonly _tag: "Done"
      readonly turnId: string
      readonly text: string
      readonly engine: string
      readonly elapsedMs: number
      readonly toolCount: number
      readonly redactedCount: number
      readonly compiledContextBytes: number
    }
  | { readonly _tag: "SteeringQueued"; readonly id: number; readonly pendingCount: number }

export interface PeonRuntimeOptions {
  readonly sessionId?: string
  readonly tarballProxyBase?: string
  readonly fetchImpl?: typeof fetch
}

export class PeonRuntime {
  readonly core: PeonCoreWasm
  readonly storage: PeonStorageAdapter
  readonly workspace: PeonRepoPackWorkspace
  readonly tools: PeonToolRuntime
  readonly journal: PeonSessionJournal
  private readonly steeringPayloads = new Map<number, string>()
  private turnSeq = 0
  private activeTurnRunning = false

  constructor(
    core: PeonCoreWasm,
    storage: PeonStorageAdapter,
    options: PeonRuntimeOptions = {}
  ) {
    this.core = core
    this.storage = storage
    this.workspace = new PeonRepoPackWorkspace(core, storage)
    this.tools = new PeonToolRuntime(core, this.workspace, undefined, {
      tarballProxyBase: options.tarballProxyBase,
      fetchImpl: options.fetchImpl
    })
    this.journal = new PeonSessionJournal(options.sessionId ?? "default", storage)
  }

  async recoverSession(): Promise<PeonRecoveredSession> {
    return this.journal.recover()
  }

  async mountDemoOarp1Zst(zstBytes: Uint8Array): Promise<RepoSummary> {
    return this.workspace.mountCompressedOarp1Zst(zstBytes)
  }

  queueSteering(message: string): { readonly id: number; readonly pendingCount: number } {
    const clean = this.core.scrubSecrets(message.trim()).scrubbed
    const bytes = new TextEncoder().encode(clean).byteLength
    const id = this.core.steerPush(bytes)
    if (id > 0) {
      this.steeringPayloads.set(id, clean)
    }
    return { id, pendingCount: this.core.steerPendingCount() }
  }

  async exportSanitizedTraceJsonl(): Promise<string> {
    const recovered = await this.journal.recover()
    return buildSanitizedPeonTraceJsonl(this.core, {
      sessionId: this.journal.sessionId,
      mode: "Peon Sandbox · peon-core.wasm (M1)",
      repoSummary: this.workspace.compactPromptSummary(),
      wasmBytes: this.core.wasmBytes,
      entries: recovered.entries
    })
  }

  private planDeterministicCalls(prompt: string): ReadonlyArray<PeonToolCallSpec> {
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
    if (lower === "map" || lower === "repo map" || lower === "repo_map") {
      return [mk(1, "repo_map", {})]
    }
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
      return [mk(1, "read", { path: p })]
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
    // Natural-language edit shorthand: `edit <path> replace "<old>" with "<new>"`
    const editMatch = /^edit\s+(\S+)\s+replace\s+"([^"]+)"\s+with\s+"([^"]*)"$/i.exec(trimmed)
    if (editMatch) {
      return [
        mk(1, "edit", {
          path: editMatch[1]!,
          old_text: editMatch[2]!,
          new_text: editMatch[3]!
        }),
        mk(2, "repo_diff", { path: editMatch[1]! })
      ]
    }
    // Natural-language write shorthand: `write <path>: <content>`
    const writeMatch = /^write\s+(\S+):\s*([\s\S]+)$/i.exec(trimmed)
    if (writeMatch) {
      return [mk(1, "write", { path: writeMatch[1]!, content: writeMatch[2]! })]
    }

    // General natural-language codebase query -> parallel read-only survey via peon-core.wasm fuzzy rank + grep!
    const tokens = trimmed
      .split(/[^A-Za-z0-9_./-]+/)
      .filter((w) => w.length >= 3 && !["the", "and", "how", "does", "what", "where", "show", "find", "explain", "files", "this", "repo"].includes(w.toLowerCase()))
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

  async runTurn(
    rawPrompt: string,
    emit: (ev: PeonEvent) => void
  ): Promise<{ readonly turnId: string; readonly text: string; readonly results: ReadonlyArray<PeonToolExecutionResult> }> {
    const t0 = performance.now()
    // If a turn is already active, route to `#authority peon-steering.coax` FIFO queue!
    if (this.activeTurnRunning) {
      const queued = this.queueSteering(rawPrompt)
      emit({ _tag: "SteeringQueued", id: queued.id, pendingCount: queued.pendingCount })
      return { turnId: "steered", text: "", results: [] }
    }

    this.activeTurnRunning = true
    this.turnSeq += 1
    const turnId = `turn_${this.turnSeq}_${Date.now()}`
    const { scrubbed, redactedCount } = this.core.scrubSecrets(rawPrompt.trim())

    try {
      await this.journal.append("turn_started", turnId, { prompt: scrubbed, redactedCount })
      emit({ _tag: "TurnStart", turnId, prompt: scrubbed, redactedCount })

      // Initialize `#authority zeratul-local-loop.coax` working memory for this turn.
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

      const plannedCalls = this.planDeterministicCalls(scrubbed)
      const admittedCalls: PeonToolCallSpec[] = []

      for (const c of plannedCalls) {
        const tid = this.core.zllToolIdFromName(c.name)
        const argsJson = JSON.stringify(c.arguments)
        const verdict = tid > 0 ? this.core.zllAdmitToolCall(tid, argsJson, allowedMask) : ZLL_ADMIT_OK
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

      const results = await this.tools.executeBatch(admittedCalls)
      for (const r of results) {
        if (r.toolId > 0) {
          this.core.zllRecordToolOutcome(r.toolId, r.ok)
          this.core.zllWmRecordDigest(r.toolId, 0, r.ok, r.preview, r.content.slice(0, 900))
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

      // Check `#authority peon-steering.coax` boundary admission for any mid-turn user redirects.
      const steeredId = this.core.steerTakeAtBoundary()
      let steerNote = ""
      if (steeredId > 0) {
        const msg = this.steeringPayloads.get(steeredId) ?? ""
        this.core.steerConfirm(steeredId)
        this.steeringPayloads.delete(steeredId)
        if (msg) steerNote = `\n\n_Mid-turn steering admitted (id=${steeredId}):_ ${msg}`
      }

      // Compile canonical <= 4K micro-context via `#authority zll_compile_micro_context` (proves M1->M2/M3 seam!).
      const compiledPrompt = this.core.zllCompilePrompt({
        stage: ZLL_STAGE_FORCE_ANSWER,
        allowedMask,
        maxPromptBytes: 6144
      })

      const replyParts = results.map((r) => {
        if (r.diff) {
          return `**\`${r.preview}\`**\n\n\`\`\`diff\n${r.diff}\n\`\`\``
        }
        return `**\`${r.preview}\`**\n\n\`\`\`\n${r.content.slice(0, 3200)}\n\`\`\``
      })
      const finalText =
        (replyParts.length > 0
          ? replyParts.join("\n\n")
          : `Peon Sandbox active on \`${this.workspace.compactPromptSummary()}\`. Try \`repo_map\`, \`grep <term>\`, \`read <path>\`, \`edit <path> replace "a" with "b"\`, \`repo_diff\`, \`js: repo.info()\`, or \`sync owner/repo\`.`) +
        steerNote

      emit({ _tag: "Delta", turnId, text: finalText })

      const elapsedMs = Math.max(0.5, performance.now() - t0)
      const engine = `Peon Sandbox · peon-core.wasm (${(this.core.wasmBytes / 1024).toFixed(1)} KiB)`
      await this.journal.append("turn_committed", turnId, {
        engine,
        elapsedMs,
        toolCount: results.length,
        compiledContextBytes: compiledPrompt.length
      })
      this.core.recRecordCleanStop()

      emit({
        _tag: "Done",
        turnId,
        text: finalText,
        engine,
        elapsedMs,
        toolCount: results.length,
        redactedCount,
        compiledContextBytes: compiledPrompt.length
      })

      return { turnId, text: finalText, results }
    } finally {
      this.activeTurnRunning = false
    }
  }
}
