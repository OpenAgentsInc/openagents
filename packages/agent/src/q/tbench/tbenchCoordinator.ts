// Firm reason: 6 (Approved packages/agent TypeScript Effect v4 module — Terminal-Bench /tbench coordinator streaming live transcript status, Agent Q practice & verifier results).
import {
  parseTBenchSlashCommand,
  type ComposerTBenchTaskOption,
  type ParsedTBenchSlashCommand
} from "@openagentsinc/shared/composer.ts"
import { AGENT_Q_MODEL_OPTION_ID } from "../../agentQProviderPlugin.ts"
import type { OpenAgentsEngineEvent } from "../../engine/engineTypes.ts"
import type { OpenAgentsEngine } from "../../OpenAgentsEngine.ts"
import {
  discoverTBenchCatalog,
  ensureTBenchCatalogSynced,
  filterTBenchTasks,
  isSealedTBenchSplit,
  resolveManagedTBenchRepoDir,
  resolveTBenchTask
} from "./tbenchCatalog.ts"
import {
  ensureTBenchContainerRuntime,
  ensureTBenchTaskImage,
  runStreamingCommand,
  startTBenchTaskContainer,
  stopTBenchContainerSession,
  verifyTBenchContainerSession
} from "./tbenchRuntime.ts"
import type {
  TBenchActiveContainerSession,
  TBenchCatalogOptions,
  TBenchProgressCallbacks,
  TBenchTaskDescriptor,
  TBenchVerificationResult
} from "./tbenchTypes.ts"

export interface TBenchCoordinatorOptions {
  readonly engine: OpenAgentsEngine
  readonly emitEvent: (event: OpenAgentsEngineEvent) => void
  readonly onEnsureAgentQSelected?: ((conversationId: string) => void) | undefined
  readonly onCatalogUpdated?: ((tasks: ReadonlyArray<ComposerTBenchTaskOption>) => void) | undefined
  readonly catalogOptions?: TBenchCatalogOptions | undefined
  readonly trialsRootDir?: string | undefined
}

export interface TBenchRunSummary {
  readonly ok: boolean
  readonly subcommand: ParsedTBenchSlashCommand["subcommand"]
  readonly conversationId: string
  readonly task?: {
    readonly id: string
    readonly slug: string
    readonly suite: string
    readonly category: string
    readonly difficulty: string
  } | undefined
  readonly containerName?: string | undefined
  readonly imageTag?: string | undefined
  readonly verification?: TBenchVerificationResult | null | undefined
  readonly error?: string | undefined
}

const formatDurationSec = (ms: number): string => `${(Math.max(0, ms) / 1000).toFixed(1)}s`

export const buildTBenchAgentPrompt = (
  session: TBenchActiveContainerSession,
  extraPrompt?: string
): string => {
  const blocks = [
    "[Terminal-Bench Practice Environment]",
    `- Container: \`${session.containerName}\` (\`${session.imageTag}\`)`,
    `- Working directory inside container: \`${session.containerWorkdir}\``,
    `- All tools (\`shell\`, \`read\`, \`write\`, \`edit\`, \`glob\`, \`grep\`) execute directly inside this Linux container.`,
    `- Complete the task end-to-end inside the container and verify your work thoroughly before finishing.`,
    "",
    "Task Instruction:",
    session.task.instruction
  ]
  if (extraPrompt && extraPrompt.trim().length > 0) {
    blocks.push("", "Additional Operator Guidance:", extraPrompt.trim())
  }
  return blocks.join("\n")
}

export const formatTBenchHelpMarkdown = (): string =>
  [
    "### `/tbench` — Agent Q Terminal-Bench Practice",
    "",
    "- `/tbench` or `/tbench list [filter]` — Browse local Terminal-Bench tasks (`TB 4.1` & `TB 2.0`)",
    "- `/tbench <task>` — Load task container, switch to **Agent Q**, practice live in chat, and run the official verifier",
    "- `/tbench random [tb2 | tb4 | <category>]` — Pick a random matching task and start an Agent Q practice run",
    "- `/tbench load <task>` (or `--load-only`) — Boot & attach the task container without auto-submitting the prompt",
    "- `/tbench <task> --no-verify` — Run Agent Q without auto-running the verifier at turn end",
    "- `/tbench <task> --rebuild` — Force rebuild of `environment/Dockerfile`",
    "- `/tbench sync` — Download or update Terminal-Bench (`TB 4.1` + `TB 2.0`) inside `~/.openagents/tbench/terminal-bench`",
    "- `/tbench verify` — Run the official Terminal-Bench verifier (`tests/test.sh`) on a clean snapshot of the active container",
    "- `/tbench status` — Inspect active container, image, resources, and latest reward",
    "- `/tbench reset` — Reset the active task to a fresh `/app` container",
    "- `/tbench stop` — Stop and remove the active Terminal-Bench container"
  ].join("\n")

const formatTaskListMarkdown = (
  allTasks: ReadonlyArray<TBenchTaskDescriptor>,
  filtered: ReadonlyArray<TBenchTaskDescriptor>,
  filterLabel: string
): string => {
  const tb4Count = allTasks.filter((t) => t.suite === "tb4").length
  const tb2Count = allTasks.filter((t) => t.suite === "tb2").length
  const shown = filtered.slice(0, 24)

  const lines: Array<string> = [
    `### Terminal-Bench Catalog (${filtered.length} matching / ${allTasks.length} total · TB 4.1: ${tb4Count}, TB 2.0: ${tb2Count})`,
    filterLabel ? `Filter: \`${filterLabel}\`\n` : ""
  ].filter(Boolean)

  if (shown.length === 0) {
    lines.push(
      "No tasks matched that filter. Try `/tbench list`, `/tbench list tb2`, `/tbench list tb4`, or `/tbench list security`."
    )
    return lines.join("\n")
  }

  lines.push("| Task | Suite | Category | Difficulty | Env |")
  lines.push("| --- | --- | --- | --- | --- |")
  for (const t of shown) {
    const envKind = t.dockerImage ? "image + Dockerfile" : "Dockerfile"
    lines.push(
      `| \`${t.slug}\` | ${t.suiteLabel} | ${t.category} | ${t.difficulty} | ${envKind} |`
    )
  }
  if (filtered.length > shown.length) {
    lines.push(`\n*Showing ${shown.length} of ${filtered.length} tasks. Narrow with \`/tbench list <keyword>\`.*`)
  }
  lines.push(
    "",
    "**Quick start (Ch 247 Dev/Anchor splits):** `/tbench db-wal-recovery`, `/tbench nginx-request-logging`, `/tbench payments-pipeline-fix`, `/tbench html-js-filter`, `/tbench random tb2`, or `/tbench load vf2-speedup-networkx`."
  )
  return lines.join("\n")
}

const formatVerificationMarkdown = (
  task: TBenchTaskDescriptor,
  v: TBenchVerificationResult,
  containerName: string
): string => {
  const badge = v.passed ? "PASS" : "FAIL"
  const lines: Array<string> = [
    `\n\n---\n### Terminal-Bench Verifier: **${badge}** (\`reward = ${v.reward}\`)`,
    `- **Task:** \`${task.name}\` (${task.suiteLabel}) · **Verifier Mode:** \`${v.mode}\` · **Duration:** ${formatDurationSec(v.durationMs)}`
  ]
  if (v.testsTotal > 0) {
    lines.push(`- **Criteria:** \`${v.testsPassed}/${v.testsTotal}\` passed`)
    for (const c of v.criteria.slice(0, 12)) {
      const icon = c.status === "passed" ? "PASS" : c.status === "failed" ? "FAIL" : "INFO"
      const msg = c.message ? ` — ${c.message.replace(/\s+/g, " ").slice(0, 140)}` : ""
      lines.push(`  - \`[${icon}]\` \`${c.name}\`${msg}`)
    }
  }
  lines.push(
    `- **Live Container:** \`${containerName}\` remains attached at \`/app\` — send a follow-up prompt to keep practicing, or run \`/tbench verify\`, \`/tbench reset\`, or \`/tbench stop\`.`
  )
  return lines.join("\n")
}

export class TBenchPracticeCoordinator {
  private readonly engine: OpenAgentsEngine
  private readonly emitEvent: (event: OpenAgentsEngineEvent) => void
  private readonly onEnsureAgentQSelected: ((conversationId: string) => void) | undefined
  private readonly onCatalogUpdated:
    | ((tasks: ReadonlyArray<ComposerTBenchTaskOption>) => void)
    | undefined
  private readonly catalogOptions: TBenchCatalogOptions | undefined
  private readonly trialsRootDir: string | undefined
  private readonly sessionsByConv = new Map<string, TBenchActiveContainerSession>()
  private cachedCatalog: {
    readonly atMs: number
    readonly tasks: ReadonlyArray<TBenchTaskDescriptor>
  } | null = null

  constructor(options: TBenchCoordinatorOptions) {
    this.engine = options.engine
    this.emitEvent = options.emitEvent
    this.onEnsureAgentQSelected = options.onEnsureAgentQSelected
    this.onCatalogUpdated = options.onCatalogUpdated
    this.catalogOptions = options.catalogOptions
    this.trialsRootDir = options.trialsRootDir
  }

  getActiveSession(conversationId?: string): TBenchActiveContainerSession | null {
    const key = conversationId?.trim() || this.engine.getActiveConversationId() || "__default__"
    return this.sessionsByConv.get(key) ?? null
  }

  listActiveSessions(): ReadonlyArray<TBenchActiveContainerSession> {
    return [...this.sessionsByConv.values()]
  }

  private getCachedCatalog(forceRefresh = false): ReadonlyArray<TBenchTaskDescriptor> {
    const now = Date.now()
    if (!forceRefresh && this.cachedCatalog && now - this.cachedCatalog.atMs < 15_000) {
      return this.cachedCatalog.tasks
    }
    const tasks = discoverTBenchCatalog(this.catalogOptions)
    this.cachedCatalog = { atMs: now, tasks }
    return tasks
  }

  listTasks(options?: {
    readonly suite?: "auto" | "tb4" | "tb2" | undefined
    readonly filter?: string | undefined
    readonly forceRefresh?: boolean | undefined
  }): ReadonlyArray<TBenchTaskDescriptor> {
    const all = this.getCachedCatalog(options?.forceRefresh === true)
    return filterTBenchTasks(all, {
      suite: options?.suite,
      filter: options?.filter
    })
  }

  listAutocompleteTasks(forceRefresh = false): ReadonlyArray<ComposerTBenchTaskOption> {
    return this.getCachedCatalog(forceRefresh)
      .filter((t) => !isSealedTBenchSplit(t.ch247Split))
      .map((t) => ({
      slug: t.slug,
      suite: t.suite,
      suiteLabel: t.suiteLabel,
      ...(t.category.length > 0 ? { category: t.category } : {}),
      ...(t.difficulty.length > 0 ? { difficulty: t.difficulty } : {}),
      ...(t.description.length > 0 ? { description: t.description } : {}),
      hasPrebuiltImage: Boolean(t.dockerImage)
    }))
  }

  async ensureCatalogReady(options?: {
    readonly forceUpdate?: boolean | undefined
    readonly progress?: TBenchProgressCallbacks | undefined
  }): Promise<ReadonlyArray<TBenchTaskDescriptor>> {
    const syncRes = await ensureTBenchCatalogSynced({
      catalogOptions: this.catalogOptions,
      forceUpdate: options?.forceUpdate,
      progress: options?.progress
    })
    this.cachedCatalog = { atMs: Date.now(), tasks: syncRes.tasks }
    if (syncRes.tasks.length > 0) {
      this.onCatalogUpdated?.(this.listAutocompleteTasks())
    }
    return syncRes.tasks
  }

  async stopConversationContainer(conversationId?: string): Promise<boolean> {
    const key = conversationId?.trim() || this.engine.getActiveConversationId() || "__default__"
    const existing = this.sessionsByConv.get(key)
    this.sessionsByConv.delete(key)
    this.engine.unbindConversationContainer(key)
    if (!existing) return false
    await stopTBenchContainerSession(existing)
    return true
  }

  async disposeAll(): Promise<void> {
    const all = [...this.sessionsByConv.entries()]
    this.sessionsByConv.clear()
    for (const [convId] of all) {
      this.engine.unbindConversationContainer(convId)
    }
    await Promise.allSettled(all.map(([, session]) => stopTBenchContainerSession(session)))
  }

  private makeProgressEmitter(conversationId: string): TBenchProgressCallbacks {
    const convField = conversationId.length > 0 ? { conversationId } : {}
    const activeLabels = new Map<string, string>()

    return {
      onStatus: (phase, detail) => {
        this.emitEvent({
          kind: "turn_status",
          phase,
          ...(detail !== undefined ? { detail } : {}),
          ...convField
        })
      },
      onStepStart: (stepId, commandLabel) => {
        activeLabels.set(stepId, commandLabel)
        this.emitEvent({
          kind: "ask",
          command: commandLabel,
          ticket: this.engine.nextExternalTicket(),
          ...convField
        })
      },
      onStepFinish: (stepId, result) => {
        const prevLabel = activeLabels.get(stepId)
        activeLabels.delete(stepId)
        this.emitEvent({
          kind: "command",
          command: prevLabel ?? result.commandLabel,
          exit: result.exitCode,
          timed_out: result.timedOut === true,
          output: result.output,
          ...convField
        })
      },
      onMarkdownNotice: (markdown) => {
        this.emitEvent({
          kind: "reply",
          text: markdown,
          ...convField
        })
      }
    }
  }

  async executeSlashCommand(options: {
    readonly commandText: string
    readonly conversationId?: string | undefined
  }): Promise<TBenchRunSummary> {
    const rawConvId = options.conversationId?.trim() || this.engine.getActiveConversationId()
    const convKey = rawConvId || "__default__"
    const convField = rawConvId.length > 0 ? { conversationId: rawConvId } : {}
    const parsed =
      parseTBenchSlashCommand(options.commandText) ??
      parseTBenchSlashCommand(`/tbench ${options.commandText}`)

    if (!parsed) {
      const msg = "Invalid `/tbench` command. Run `/tbench help` for usage."
      this.emitEvent({ kind: "ended", ending: "error", text: msg, ...convField })
      return {
        ok: false,
        subcommand: "help",
        conversationId: rawConvId,
        error: msg
      }
    }

    this.onEnsureAgentQSelected?.(rawConvId)
    const progress = this.makeProgressEmitter(rawConvId)

    try {
      if (parsed.subcommand === "help") {
        const md = formatTBenchHelpMarkdown()
        this.emitEvent({ kind: "reply", text: md, ...convField })
        this.emitEvent({ kind: "ended", ending: "finished", text: "", ...convField })
        return { ok: true, subcommand: "help", conversationId: rawConvId }
      }

      if (parsed.subcommand === "sync") {
        const synced = await this.ensureCatalogReady({ forceUpdate: true, progress })
        const tb4Count = synced.filter((t) => t.suite === "tb4").length
        const tb2Count = synced.filter((t) => t.suite === "tb2").length
        const repoDir = resolveManagedTBenchRepoDir(this.catalogOptions)
        const syncMd = [
          `### Synced Terminal-Bench Catalog (\`${synced.length}\` tasks)`,
          `- **Location:** \`${repoDir}\``,
          `- **Suites:** TB 4.1 (\`${tb4Count}\`) · TB 2.0 (\`${tb2Count}\`)`,
          "- Composer `/tbench ` run-name autocomplete has been refreshed."
        ].join("\n")
        this.emitEvent({ kind: "reply", text: syncMd, ...convField })
        this.emitEvent({ kind: "ended", ending: "finished", text: "", ...convField })
        return { ok: synced.length > 0, subcommand: "sync", conversationId: rawConvId }
      }

      if (parsed.subcommand === "list") {
        let all = discoverTBenchCatalog(this.catalogOptions)
        if (all.length === 0) {
          all = await this.ensureCatalogReady({ progress })
        }
        const stepId = "tbench-list"
        progress.onStepStart?.(stepId, "[tbench] Scan Terminal-Bench task directories")
        const filtered = filterTBenchTasks(all, {
          suite: parsed.suite,
          filter: parsed.filter,
          includeSealedHoldouts: parsed.allowSealedHoldout
        })
        progress.onStepFinish?.(stepId, {
          commandLabel: "[tbench] Scan Terminal-Bench task directories",
          exitCode: 0,
          output: `Discovered ${all.length} tasks (${filtered.length} matching filter "${parsed.filter || parsed.suite}")`
        })
        const md = formatTaskListMarkdown(
          all,
          filtered,
          [parsed.suite !== "auto" ? parsed.suite : "", parsed.filter].filter(Boolean).join(" ")
        )
        this.emitEvent({ kind: "reply", text: md, ...convField })
        this.emitEvent({ kind: "ended", ending: "finished", text: "", ...convField })
        return { ok: true, subcommand: "list", conversationId: rawConvId }
      }

      if (parsed.subcommand === "status") {
        const active = this.sessionsByConv.get(convKey) ?? null
        if (!active) {
          this.emitEvent({
            kind: "reply",
            text: "No Terminal-Bench container is currently attached to this conversation. Run `/tbench <task>` or `/tbench list` to start one.",
            ...convField
          })
          this.emitEvent({ kind: "ended", ending: "finished", text: "", ...convField })
          return { ok: true, subcommand: "status", conversationId: rawConvId }
        }
        const stepId = "tbench-status"
        progress.onStepStart?.(stepId, `[tbench status] Inspect ${active.containerName}`)
        const inspectRes = await runStreamingCommand({
          bin: active.runtime.dockerBin,
          args: [
            "inspect",
            "--format",
            "running={{.State.Running}} status={{.State.Status}} startedAt={{.State.StartedAt}}",
            active.containerName
          ],
          env: active.runtime.dockerHost
            ? { ...process.env, DOCKER_HOST: active.runtime.dockerHost }
            : process.env,
          timeoutMs: 6_000
        })
        progress.onStepFinish?.(stepId, {
          commandLabel: `[tbench status] Inspect ${active.containerName}`,
          exitCode: inspectRes.exitCode,
          output: inspectRes.combined.trim() || "inspected"
        })
        const uptimeSec = Math.round((Date.now() - active.startedAtMs) / 1000)
        const lastVer = active.lastVerification
          ? `${active.lastVerification.passed ? "PASS" : "FAIL"} (reward=${active.lastVerification.reward})`
          : "not run yet (`/tbench verify`)"
        const statusMd = [
          `### Active Terminal-Bench Session: \`${active.task.name}\``,
          `- **Suite:** ${active.task.suiteLabel} · **Category:** ${active.task.category} · **Difficulty:** ${active.task.difficulty}`,
          `- **Container:** \`${active.containerName}\` (\`${active.imageTag}\`) · **Workdir:** \`${active.containerWorkdir}\``,
          `- **Runtime:** ${active.runtime.endpointLabel} · **Uptime:** ${uptimeSec}s`,
          `- **Latest Verifier Result:** ${lastVer}`
        ].join("\n")
        this.emitEvent({ kind: "reply", text: statusMd, ...convField })
        this.emitEvent({ kind: "ended", ending: "finished", text: "", ...convField })
        return {
          ok: true,
          subcommand: "status",
          conversationId: rawConvId,
          containerName: active.containerName,
          imageTag: active.imageTag,
          verification: active.lastVerification
        }
      }

      if (parsed.subcommand === "stop") {
        const active = this.sessionsByConv.get(convKey) ?? null
        if (!active) {
          this.emitEvent({
            kind: "reply",
            text: "No active Terminal-Bench container to stop on this conversation.",
            ...convField
          })
          this.emitEvent({ kind: "ended", ending: "finished", text: "", ...convField })
          return { ok: true, subcommand: "stop", conversationId: rawConvId }
        }
        const stepId = "tbench-stop"
        progress.onStepStart?.(stepId, `[tbench stop] docker rm -f ${active.containerName}`)
        await this.stopConversationContainer(convKey)
        progress.onStepFinish?.(stepId, {
          commandLabel: `[tbench stop] docker rm -f ${active.containerName}`,
          exitCode: 0,
          output: `Stopped and removed ${active.containerName} (${active.task.slug}).`
        })
        this.emitEvent({
          kind: "reply",
          text: `Stopped Terminal-Bench container \`${active.containerName}\` (\`${active.task.name}\`) and unbound session container routing.`,
          ...convField
        })
        this.emitEvent({ kind: "ended", ending: "finished", text: "", ...convField })
        return { ok: true, subcommand: "stop", conversationId: rawConvId }
      }

      if (parsed.subcommand === "verify") {
        const active = this.sessionsByConv.get(convKey) ?? null
        if (!active) {
          const err =
            "No active Terminal-Bench container is attached to this conversation. Load a task first with `/tbench <task>`."
          this.emitEvent({ kind: "ended", ending: "error", text: err, ...convField })
          return { ok: false, subcommand: "verify", conversationId: rawConvId, error: err }
        }
        const verification = await verifyTBenchContainerSession(active, progress)
        const md = formatVerificationMarkdown(active.task, verification, active.containerName)
        this.engine.queueConversationContextNote(
          convKey,
          `<context_delta>[Terminal-Bench Verifier Receipt] Latest /tbench verify result: ${
            verification.passed ? "PASS" : "FAIL"
          } (reward=${verification.reward}, passed=${verification.testsPassed}/${verification.testsTotal}).</context_delta>`
        )
        this.emitEvent({ kind: "reply", text: md.trim(), ...convField })
        this.emitEvent({ kind: "ended", ending: "finished", text: "", ...convField })
        return {
          ok: true,
          subcommand: "verify",
          conversationId: rawConvId,
          containerName: active.containerName,
          imageTag: active.imageTag,
          verification
        }
      }

      // `run`, `load`, `random`, or `reset`
      const existingForReset = this.sessionsByConv.get(convKey) ?? null
      const effectiveQuery =
        parsed.subcommand === "reset" && parsed.taskQuery.trim().length === 0
          ? (existingForReset?.task.id ?? "")
          : parsed.subcommand === "random"
            ? parsed.filter
            : parsed.taskQuery

      if (parsed.subcommand === "reset" && effectiveQuery.length === 0) {
        const err = "No active Terminal-Bench task to reset. Run `/tbench <task>` first."
        this.emitEvent({ kind: "ended", ending: "error", text: err, ...convField })
        return { ok: false, subcommand: "reset", conversationId: rawConvId, error: err }
      }

      // Auto-bootstrap `~/.openagents/tbench/terminal-bench` on first run if no tasks are cached yet!
      if (discoverTBenchCatalog(this.catalogOptions).length === 0) {
        await this.ensureCatalogReady({ progress })
      }

      // Phase 1: Resolve task
      const resolveStepId = "tbench-resolve"
      progress.onStatus?.("Resolving Terminal-Bench task…", effectiveQuery || "random")
      progress.onStepStart?.(
        resolveStepId,
        `[tbench 1/5] Resolve task ${effectiveQuery || "(random)"}`
      )
      const resolved = resolveTBenchTask({
        query: effectiveQuery,
        suite: parsed.suite,
        random: parsed.subcommand === "random",
        includeSealedHoldouts: parsed.allowSealedHoldout,
        catalogOptions: this.catalogOptions
      })
      if (!resolved.task) {
        const errMsg = resolved.error ?? `Task "${effectiveQuery}" not found.`
        progress.onStepFinish?.(resolveStepId, {
          commandLabel: `[tbench 1/5] Resolve task ${effectiveQuery || "(random)"}`,
          exitCode: 1,
          output: errMsg
        })
        this.emitEvent({ kind: "ended", ending: "error", text: errMsg, ...convField })
        return {
          ok: false,
          subcommand: parsed.subcommand,
          conversationId: rawConvId,
          error: errMsg
        }
      }

      const task = resolved.task
      if (isSealedTBenchSplit(task.ch247Split) && !parsed.allowSealedHoldout) {
        const blockedMsg = [
          `Blocked by Ch 247 Split Firewall: \`${task.slug}\` belongs to sealed split \`${task.ch247Split}\` (\`evals/terminal-bench/splits/tb41-splits.json\`).`,
          "Interactive inspection would burn this blind/vault task out of holdout evaluation.",
          "Pick a `tb41_dev` or `tb2_anchor12_dev` task instead (e.g., `/tbench payments-pipeline-fix`, `/tbench db-wal-recovery`), or pass `--allow-sealed-holdout` if you are intentionally executing a Milestone/Judge run and will record any exposure in `burnedToInSample`."
        ].join(" ")
        progress.onStepFinish?.(resolveStepId, {
          commandLabel: `[tbench 1/5] Ch 247 firewall blocked ${task.slug} (${task.ch247Split})`,
          exitCode: 1,
          output: blockedMsg
        })
        this.emitEvent({ kind: "ended", ending: "error", text: blockedMsg, ...convField })
        return {
          ok: false,
          subcommand: parsed.subcommand,
          conversationId: rawConvId,
          error: blockedMsg
        }
      }
      progress.onStepFinish?.(resolveStepId, {
        commandLabel: `[tbench 1/5] Resolved ${task.name} (${task.suiteLabel})`,
        exitCode: 0,
        output: [
          `Task: ${task.name} (${task.id})`,
          `Suite: ${task.suiteLabel} · Category: ${task.category}${task.subcategory ? ` / ${task.subcategory}` : ""} · Difficulty: ${task.difficulty}`,
          `Resources: ${task.cpus} CPU · ${task.memoryMb} MB RAM · Verifier: ${task.verifierEnvironmentMode}`,
          task.tags.length > 0 ? `Tags: ${task.tags.join(", ")}` : ""
        ]
          .filter(Boolean)
          .join("\n")
      })

      // Phase 2: Ensure container runtime (auto-starts Colima if stopped!)
      const runtime = await ensureTBenchContainerRuntime(progress)

      // Phase 3: Build or pull task image
      const preparedImage = await ensureTBenchTaskImage({
        task,
        runtime,
        rebuild: parsed.rebuild,
        pullImage: parsed.pullImage,
        progress
      })

      // Stop any previously attached container on this conversation before starting the new one
      if (this.sessionsByConv.has(convKey)) {
        await this.stopConversationContainer(convKey)
      }

      // Phase 4: Start isolated container & bind Agent Q session tools
      const containerSession = await startTBenchTaskContainer({
        conversationId: convKey,
        task,
        runtime,
        imageTag: preparedImage.imageTag,
        imageSource: preparedImage.source,
        trialsRootDir: this.trialsRootDir,
        progress
      })
      this.sessionsByConv.set(convKey, containerSession)
      this.engine.bindConversationContainer(convKey, {
        containerName: containerSession.containerName,
        dockerBin: runtime.dockerBin,
        dockerHost: runtime.dockerHost,
        containerWorkdir: containerSession.containerWorkdir,
        hostMirrorDir: containerSession.hostMirrorDir,
        launcherDir: containerSession.launcherDir,
        taskSlug: task.slug
      })

      const shouldOnlyLoad =
        parsed.subcommand === "load" ||
        parsed.loadOnly ||
        (parsed.subcommand === "reset" && parsed.extraPrompt.trim().length === 0)

      if (shouldOnlyLoad) {
        const loadedMd = [
          `### Loaded Terminal-Bench Container: \`${task.name}\` (${task.suiteLabel})`,
          `- **Container:** \`${containerSession.containerName}\` (\`${containerSession.imageTag}\`)`,
          `- **Workdir:** \`${containerSession.containerWorkdir}\` · **Initial files:** ${
            containerSession.initialFiles.length > 0
              ? containerSession.initialFiles.map((f) => `\`${f}\``).join(", ")
              : "*(empty)*"
          }`,
          "- **Agent Q Tool Routing:** Active (`shell`, `read`, `write`, `edit`, `glob`, `grep` execute inside the container).",
          "",
          "#### Task Instruction",
          task.instruction,
          "",
          "*Send any prompt to start practicing in this container, or run `/tbench verify` / `/tbench stop`.*"
        ].join("\n")
        this.emitEvent({ kind: "reply", text: loadedMd, ...convField })
        this.emitEvent({ kind: "ended", ending: "finished", text: "", ...convField })
        return {
          ok: true,
          subcommand: parsed.subcommand,
          conversationId: rawConvId,
          task: {
            id: task.id,
            slug: task.slug,
            suite: task.suiteLabel,
            category: task.category,
            difficulty: task.difficulty
          },
          containerName: containerSession.containerName,
          imageTag: containerSession.imageTag,
          verification: null
        }
      }

      // Phase 5: Live Agent Q practice turn inside the container!
      const headerMd = [
        `**Terminal-Bench Practice:** \`${task.name}\` (${task.suiteLabel} · ${task.category} · ${task.difficulty})`,
        `Container \`${containerSession.containerName}\` mounted at \`${containerSession.containerWorkdir}\`.\n\n`
      ].join(" — ")
      this.emitEvent({ kind: "reply", text: headerMd, ...convField })

      progress.onStatus?.(
        `[tbench 5/5] Agent Q practicing on ${task.slug}…`,
        `Container ${containerSession.containerName} · ${containerSession.containerWorkdir}`
      )

      const shouldAutoVerify = !parsed.noVerify && task.hasVerifyScript
      const agentPrompt = buildTBenchAgentPrompt(containerSession, parsed.extraPrompt)

      await this.engine.sendPrompt(agentPrompt, {
        ...(rawConvId.length > 0 ? { conversationId: rawConvId } : {}),
        model: AGENT_Q_MODEL_OPTION_ID,
        cwd: containerSession.hostMirrorDir,
        suppressEndedEvent: shouldAutoVerify
      })
      await this.engine.waitForIdle(rawConvId || undefined)

      let verification: TBenchVerificationResult | null = null
      if (shouldAutoVerify) {
        const heldEnded = this.engine.consumeHeldEndedEvent(rawConvId || undefined)
        const wasInterrupted =
          heldEnded?.ending === "interrupted" || heldEnded?.ending === "error"
        if (!wasInterrupted) {
          try {
            verification = await verifyTBenchContainerSession(containerSession, progress)
            const verMd = formatVerificationMarkdown(
              task,
              verification,
              containerSession.containerName
            )
            this.engine.queueConversationContextNote(
              convKey,
              `<context_delta>[Terminal-Bench Verifier Receipt] Automatic post-turn verifier result: ${
                verification.passed ? "PASS" : "FAIL"
              } (reward=${verification.reward}, passed=${verification.testsPassed}/${verification.testsTotal}).</context_delta>`
            )
            this.emitEvent({ kind: "reply", text: verMd, ...convField })
          } catch (verErr) {
            const verMsg = verErr instanceof Error ? verErr.message : String(verErr)
            this.emitEvent({
              kind: "reply",
              text: `\n\n> **Verifier Error:** ${verMsg}`,
              ...convField
            })
          }
        }
        this.emitEvent(
          heldEnded ?? {
            kind: "ended",
            ending: "finished",
            text: "",
            ...convField
          }
        )
      }

      return {
        ok: true,
        subcommand: parsed.subcommand,
        conversationId: rawConvId,
        task: {
          id: task.id,
          slug: task.slug,
          suite: task.suiteLabel,
          category: task.category,
          difficulty: task.difficulty
        },
        containerName: containerSession.containerName,
        imageTag: containerSession.imageTag,
        verification
      }
    } catch (err) {
      const errText = err instanceof Error ? err.message : String(err)
      this.emitEvent({
        kind: "ended",
        ending: "error",
        text: errText,
        ...convField
      })
      return {
        ok: false,
        subcommand: parsed.subcommand,
        conversationId: rawConvId,
        error: errText
      }
    }
  }
}
