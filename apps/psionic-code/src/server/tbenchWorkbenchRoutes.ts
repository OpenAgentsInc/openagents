/**
 * Daemon HTTP routes, fast Docker/Colima image-warmth inspection, bounded background
 * pre-warming (`MAX_DOCKER_BUILDS = 2`), and per-session telemetry registry for the
 * chat-centric Terminal-Bench Workbench:
 *
 * - `GET  /api/tbench/workbench/tasks`           (alias `/tbench/workbench/tasks`)
 * - `POST /api/tbench/workbench/prewarm`         (alias `/tbench/workbench/prewarm`)
 * - `GET  /api/tbench/workbench/prewarm/status`  (alias `/tbench/workbench/prewarm/status`)
 * - `GET  /api/tbench/workbench/session/:id`     (alias `/tbench/workbench/session/:id`)
 * - `GET  /api/tbench/workbench/sessions`        (alias `/tbench/workbench/sessions`)
 */
import crypto from "node:crypto"
import fs from "node:fs"
import path from "node:path"
import {
  discoverTBenchCatalog,
  type TBenchCommandRunner,
  type TBenchRuntimeInfo,
  type TBenchTaskDescriptor,
  ensureTBenchContainerRuntime,
  ensureTBenchTaskImage,
  runStreamingCommand
} from "@openagentsinc/agent/tbench/index.ts"
import { buildDockerEnv } from "@openagentsinc/agent/tbench/tbenchCommandAndDockerEnv.ts"
import { sanitizeDockerToken } from "@openagentsinc/agent/tbench/tbenchComposeAndDisk.ts"
import { computeDirectoryHash12 } from "@openagentsinc/agent/tbench/tbenchRuntimeDiscoveryAndImages.ts"
import {
  TBENCH_WORKBENCH_CATALOG_SCHEMA,
  TBENCH_WORKBENCH_CURATED_TASKS,
  TBENCH_WORKBENCH_GROUPS,
  TBENCH_WORKBENCH_PREWARM_SCHEMA,
  TBENCH_WORKBENCH_STARTER_PRESET_SLUGS,
  TBENCH_WORKBENCH_TELEMETRY_SCHEMA,
  findCuratedTBenchWorkbenchTask,
  resolveTBenchWorkbenchPresetSlugs,
  type TBenchWorkbenchCatalogResponse,
  type TBenchWorkbenchPresetId,
  type TBenchWorkbenchPrewarmJobResponse,
  type TBenchWorkbenchPrewarmTaskState,
  type TBenchWorkbenchSessionTelemetry,
  type TBenchWorkbenchTaskView,
  type TBenchWorkbenchWarmStatus
} from "@openagentsinc/shared/tbench-workbench.ts"

const MAX_DOCKER_PREWARM_CONCURRENCY = 2
const CATALOG_CACHE_TTL_MS = 4_000

interface DockerImageRow {
  readonly repository: string
  readonly tag: string
  readonly size: string
}

interface MutablePrewarmTaskState {
  slug: string
  status: "queued" | "warming" | "warm" | "error"
  phase?: string | undefined
  startedAt?: string | undefined
  finishedAt?: string | undefined
  durationMs?: number | undefined
  error?: string | undefined
}

interface ActivePrewarmJob {
  readonly jobId: string
  readonly startedAt: string
  finishedAt?: string | undefined
  active: boolean
  readonly tasks: Map<string, MutablePrewarmTaskState>
  readonly order: string[]
}

export interface TBenchWorkbenchServiceOptions {
  readonly homeDir?: string | undefined
  readonly autoStartColima?: boolean | undefined
  readonly ensureRuntime?: typeof ensureTBenchContainerRuntime | undefined
  readonly ensureTaskImage?: typeof ensureTBenchTaskImage | undefined
  readonly discoverCatalog?: typeof discoverTBenchCatalog | undefined
  readonly runCommand?: TBenchCommandRunner | undefined
}

function parseDockerImagesTable(stdout: string): ReadonlyArray<DockerImageRow> {
  const rows: DockerImageRow[] = []
  for (const rawLine of stdout.split(/\r?\n/)) {
    const line = rawLine.trim()
    if (!line) continue
    const parts = line.split("\t")
    const repository = (parts[0] ?? "").trim()
    const tag = (parts[1] ?? "").trim()
    const size = (parts[2] ?? "").trim()
    if (!repository || repository === "<none>") continue
    rows.push({ repository, tag, size })
  }
  return rows
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store"
    }
  })
}

export class TBenchWorkbenchService {
  private readonly options: TBenchWorkbenchServiceOptions
  private readonly sessions = new Map<string, TBenchWorkbenchSessionTelemetry>()
  private readonly inflightSlugs = new Set<string>()
  private readonly lastWarmErrors = new Map<string, string>()
  private currentJob: ActivePrewarmJob | null = null
  private cachedCatalog: { readonly at: number; readonly snapshot: TBenchWorkbenchCatalogResponse } | null = null

  constructor(options: TBenchWorkbenchServiceOptions = {}) {
    this.options = options
  }

  getSessionTelemetry(sessionId: string): TBenchWorkbenchSessionTelemetry | null {
    return this.sessions.get(sessionId) ?? null
  }

  listSessionTelemetries(): ReadonlyArray<TBenchWorkbenchSessionTelemetry> {
    return Array.from(this.sessions.values()).sort((a, b) =>
      b.updatedAt.localeCompare(a.updatedAt)
    )
  }

  upsertSessionTelemetry(
    sessionId: string,
    patch: Partial<Omit<TBenchWorkbenchSessionTelemetry, "schema" | "sessionId" | "updatedAt">>
  ): TBenchWorkbenchSessionTelemetry {
    const prev = this.sessions.get(sessionId)
    const next: TBenchWorkbenchSessionTelemetry = {
      schema: TBENCH_WORKBENCH_TELEMETRY_SCHEMA,
      sessionId,
      updatedAt: new Date().toISOString(),
      ...(prev?.activeTaskSlug ? { activeTaskSlug: prev.activeTaskSlug } : {}),
      ...(prev?.activeTaskSuite ? { activeTaskSuite: prev.activeTaskSuite } : {}),
      ...(prev?.activeTaskDomain ? { activeTaskDomain: prev.activeTaskDomain } : {}),
      ...(prev?.activeTaskInstruction ? { activeTaskInstruction: prev.activeTaskInstruction } : {}),
      ...(prev?.containerId ? { containerId: prev.containerId } : {}),
      containerState: prev?.containerState ?? "idle",
      ...(prev?.passed !== undefined ? { passed: prev.passed } : {}),
      ...(prev?.reward !== undefined ? { reward: prev.reward } : {}),
      criteriaPassed: prev?.criteriaPassed ?? 0,
      criteriaTotal: prev?.criteriaTotal ?? 0,
      s1Rounds: prev?.s1Rounds ?? 0,
      s2Escalations: prev?.s2Escalations ?? 0,
      ...(prev?.roundCount !== undefined ? { roundCount: prev.roundCount } : {}),
      ...(prev?.activeBackend !== undefined ? { activeBackend: prev.activeBackend } : {}),
      gaListCostUsd: prev?.gaListCostUsd ?? 0,
      dragoonCompactAccepted: prev?.dragoonCompactAccepted ?? 0,
      dragoonCompactFallback: prev?.dragoonCompactFallback ?? 0,
      duplicateProbesBlocked: prev?.duplicateProbesBlocked ?? 0,
      ...(prev?.prefixCacheHitPct !== undefined ? { prefixCacheHitPct: prev.prefixCacheHitPct } : {}),
      ...(prev?.tSetupSec !== undefined ? { tSetupSec: prev.tSetupSec } : {}),
      ...(prev?.tAgentSec !== undefined ? { tAgentSec: prev.tAgentSec } : {}),
      ...(prev?.lastVerifySummary ? { lastVerifySummary: prev.lastVerifySummary } : {}),
      ...patch
    }
    this.sessions.set(sessionId, next)
    return next
  }

  clearSessionTelemetry(sessionId: string): void {
    this.sessions.delete(sessionId)
  }

  getPrewarmStatus(): TBenchWorkbenchPrewarmJobResponse {
    if (!this.currentJob) {
      return {
        schema: TBENCH_WORKBENCH_PREWARM_SCHEMA,
        active: false,
        jobId: "idle",
        warmCount: 0,
        totalCount: 0,
        tasks: []
      }
    }
    const tasks: TBenchWorkbenchPrewarmTaskState[] = this.currentJob.order
      .map((slug) => this.currentJob?.tasks.get(slug))
      .filter((t): t is MutablePrewarmTaskState => t !== undefined)
      .map((t) => ({
        slug: t.slug,
        status: t.status,
        ...(t.phase ? { phase: t.phase } : {}),
        ...(t.startedAt ? { startedAt: t.startedAt } : {}),
        ...(t.finishedAt ? { finishedAt: t.finishedAt } : {}),
        ...(t.durationMs !== undefined ? { durationMs: t.durationMs } : {}),
        ...(t.error ? { error: t.error } : {})
      }))
    const warmCount = tasks.filter((t) => t.status === "warm").length
    return {
      schema: TBENCH_WORKBENCH_PREWARM_SCHEMA,
      active: this.currentJob.active,
      jobId: this.currentJob.jobId,
      startedAt: this.currentJob.startedAt,
      ...(this.currentJob.finishedAt ? { finishedAt: this.currentJob.finishedAt } : {}),
      warmCount,
      totalCount: tasks.length,
      tasks
    }
  }

  private resolveCatalogTasks(): ReadonlyMap<string, TBenchTaskDescriptor> {
    const discover = this.options.discoverCatalog ?? discoverTBenchCatalog
    const discovered = discover({ homeDir: this.options.homeDir })
    const bySlug = new Map<string, TBenchTaskDescriptor>()
    for (const task of discovered) {
      const key = task.slug.trim().toLowerCase()
      const existing = bySlug.get(key)
      // Prefer exact curated suite match if duplicate slug exists across suites
      const curated = findCuratedTBenchWorkbenchTask(key)
      if (!existing || (curated && task.suite === curated.suite)) {
        bySlug.set(key, task)
      }
    }
    return bySlug
  }

  async getCatalogSnapshot(opts: { readonly refresh?: boolean | undefined } = {}): Promise<TBenchWorkbenchCatalogResponse> {
    const now = Date.now()
    if (
      !opts.refresh &&
      this.cachedCatalog &&
      now - this.cachedCatalog.at < CATALOG_CACHE_TTL_MS &&
      this.inflightSlugs.size === 0
    ) {
      return this.cachedCatalog.snapshot
    }

    const ensureRuntime = this.options.ensureRuntime ?? ensureTBenchContainerRuntime
    const runner = this.options.runCommand ?? runStreamingCommand

    let runtime: TBenchRuntimeInfo | null = null
    let runtimeError: string | undefined
    try {
      runtime = await ensureRuntime(undefined, this.options.homeDir)
    } catch (err) {
      runtimeError = err instanceof Error ? err.message : String(err)
    }

    let images: ReadonlyArray<DockerImageRow> = []
    if (runtime) {
      const res = await runner({
        bin: runtime.dockerBin,
        args: ["images", "--format", "{{.Repository}}\t{{.Tag}}\t{{.Size}}"],
        env: buildDockerEnv(runtime.dockerHost),
        timeoutMs: 8_000
      }).catch(() => null)
      if (res && res.exitCode === 0) {
        images = parseDockerImagesTable(res.stdout)
      }
    }

    const discoveredBySlug = this.resolveCatalogTasks()
    const tasks: TBenchWorkbenchTaskView[] = []

    for (const curated of TBENCH_WORKBENCH_CURATED_TASKS) {
      const desc = discoveredBySlug.get(curated.slug)
      const safeToken = sanitizeDockerToken(curated.slug)
      const envRepo = `oa-tbench/${safeToken}`
      const verRepo = `oa-tbench-verifier/${safeToken}`
      const composePrefix = `oa-tb-${safeToken}-`

      const matchingEnv = images.find(
        (img) =>
          img.repository === envRepo ||
          (desc?.dockerImage !== null &&
            desc?.dockerImage !== undefined &&
            `${img.repository}:${img.tag}` === desc.dockerImage) ||
          img.repository.startsWith(composePrefix)
      )
      const matchingVer = images.find((img) => img.repository === verRepo)

      const envImageWarm = Boolean(matchingEnv)
      const verifierImageWarm = desc?.hasSeparateVerifierDockerfile
        ? Boolean(matchingVer)
        : envImageWarm
      const lastErr = this.lastWarmErrors.get(curated.slug)

      let warmStatus: TBenchWorkbenchWarmStatus
      if (this.inflightSlugs.has(curated.slug)) {
        warmStatus = "warming"
      } else if (envImageWarm) {
        warmStatus = "warm"
      } else if (lastErr) {
        warmStatus = "error"
      } else {
        warmStatus = "cold"
      }

      tasks.push({
        slug: curated.slug,
        suite: curated.suite,
        split: curated.split,
        domain: curated.domain,
        group: curated.group,
        ...(curated.starterPresetOrder !== undefined
          ? { starterPresetOrder: curated.starterPresetOrder }
          : {}),
        headline: curated.headline,
        whatItTeaches: curated.whatItTeaches,
        baselineSignal: curated.baselineSignal,
        estimatedMinutes: curated.estimatedMinutes,
        warmStatus,
        envImageWarm,
        verifierImageWarm,
        ...(matchingEnv?.size ? { imageSizeLabel: matchingEnv.size } : {}),
        taskDirPresent: Boolean(desc),
        ...(lastErr ? { lastWarmError: lastErr } : {})
      })
    }

    const warmCount = tasks.filter((t) => t.warmStatus === "warm").length
    const snapshot: TBenchWorkbenchCatalogResponse = {
      schema: TBENCH_WORKBENCH_CATALOG_SCHEMA,
      generatedAt: new Date().toISOString(),
      runtimeReady: runtime !== null,
      ...(runtime ? { runtimeEndpoint: runtime.endpointLabel } : {}),
      ...(runtimeError ? { runtimeError } : {}),
      warmCount,
      totalCount: tasks.length,
      starterPresetSlugs: [...TBENCH_WORKBENCH_STARTER_PRESET_SLUGS],
      groups: TBENCH_WORKBENCH_GROUPS.map((g) => ({
        id: g.id,
        title: g.title,
        shortLabel: g.shortLabel,
        description: g.description
      })),
      tasks
    }
    this.cachedCatalog = { at: now, snapshot }
    return snapshot
  }

  startPrewarm(input: {
    readonly preset?: TBenchWorkbenchPresetId | undefined
    readonly slugs?: ReadonlyArray<string> | undefined
    readonly includeVerifier?: boolean | undefined
    readonly concurrency?: number | undefined
  }): { readonly job: TBenchWorkbenchPrewarmJobResponse; readonly done: Promise<TBenchWorkbenchPrewarmJobResponse> } {
    const requestedSlugs =
      input.slugs && input.slugs.length > 0
        ? input.slugs.map((s) => s.trim().toLowerCase()).filter((s) => s.length > 0)
        : resolveTBenchWorkbenchPresetSlugs(input.preset ?? "starter6")

    const uniqueSlugs: string[] = []
    for (const s of requestedSlugs) {
      if (!uniqueSlugs.includes(s)) uniqueSlugs.push(s)
    }

    const jobId = `prewarm-${Date.now().toString(36)}-${crypto.randomBytes(3).toString("hex")}`
    const job: ActivePrewarmJob = {
      jobId,
      startedAt: new Date().toISOString(),
      active: uniqueSlugs.length > 0,
      tasks: new Map(),
      order: [...uniqueSlugs]
    }
    for (const slug of uniqueSlugs) {
      job.tasks.set(slug, {
        slug,
        status: this.inflightSlugs.has(slug) ? "warming" : "queued",
        phase: this.inflightSlugs.has(slug) ? "already warming" : "queued"
      })
    }
    this.currentJob = job
    this.cachedCatalog = null

    const includeVerifier = input.includeVerifier !== false
    const concurrency = Math.max(
      1,
      Math.min(MAX_DOCKER_PREWARM_CONCURRENCY, Math.floor(input.concurrency ?? MAX_DOCKER_PREWARM_CONCURRENCY))
    )

    const done = this.executePrewarmJob(job, { includeVerifier, concurrency })
    return { job: this.getPrewarmStatus(), done }
  }

  private async executePrewarmJob(
    job: ActivePrewarmJob,
    opts: { readonly includeVerifier: boolean; readonly concurrency: number }
  ): Promise<TBenchWorkbenchPrewarmJobResponse> {
    if (job.order.length === 0) {
      job.active = false
      job.finishedAt = new Date().toISOString()
      return this.getPrewarmStatus()
    }

    const ensureRuntime = this.options.ensureRuntime ?? ensureTBenchContainerRuntime
    const ensureImage = this.options.ensureTaskImage ?? ensureTBenchTaskImage
    const runner = this.options.runCommand ?? runStreamingCommand

    let runtime: TBenchRuntimeInfo
    try {
      runtime = await ensureRuntime(undefined, this.options.homeDir)
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      for (const slug of job.order) {
        const entry = job.tasks.get(slug)
        if (entry) {
          entry.status = "error"
          entry.error = msg
          entry.finishedAt = new Date().toISOString()
        }
        this.lastWarmErrors.set(slug, msg)
      }
      job.active = false
      job.finishedAt = new Date().toISOString()
      this.cachedCatalog = null
      return this.getPrewarmStatus()
    }

    const discoveredBySlug = this.resolveCatalogTasks()
    const queue = [...job.order]

    const runWorker = async (): Promise<void> => {
      while (queue.length > 0) {
        const slug = queue.shift()
        if (!slug) break
        const entry = job.tasks.get(slug)
        if (!entry) continue

        if (this.inflightSlugs.has(slug)) {
          entry.status = "warming"
          entry.phase = "joined existing prewarm"
          continue
        }

        const task = discoveredBySlug.get(slug)
        if (!task) {
          entry.status = "error"
          entry.error = `Task '${slug}' not found in local Terminal-Bench catalog (~/.openagents/tbench/terminal-bench).`
          entry.finishedAt = new Date().toISOString()
          this.lastWarmErrors.set(slug, entry.error)
          continue
        }

        this.inflightSlugs.add(slug)
        this.lastWarmErrors.delete(slug)
        const startMs = Date.now()
        entry.status = "warming"
        entry.startedAt = new Date(startMs).toISOString()
        entry.phase = "preparing environment image"

        try {
          await ensureImage({
            task,
            runtime,
            runCommand: runner,
            progress: {
              onStatus: (phase) => {
                entry.phase = phase
              }
            }
          })

          if (opts.includeVerifier && task.hasSeparateVerifierDockerfile) {
            entry.phase = "preparing separate verifier image"
            const testsDir = path.join(task.taskDir, "tests")
            if (fs.existsSync(path.join(testsDir, "Dockerfile"))) {
              const verHash = await computeDirectoryHash12(testsDir)
              const verTag = `oa-tbench-verifier/${sanitizeDockerToken(task.slug)}:${verHash}`
              const env = buildDockerEnv(runtime.dockerHost)
              const inspectRes = await runner({
                bin: runtime.dockerBin,
                args: ["image", "inspect", "--format", "{{.Id}}", verTag],
                env,
                timeoutMs: 8_000
              })
              if (inspectRes.exitCode !== 0) {
                const buildRes = await runner({
                  bin: runtime.dockerBin,
                  args: ["build", "-t", verTag, testsDir],
                  env,
                  timeoutMs: Math.max(120_000, task.buildTimeoutSec * 1_000)
                })
                if (buildRes.exitCode !== 0) {
                  throw new Error(
                    `Verifier image build failed (${buildRes.exitCode}): ${(buildRes.stderr || buildRes.stdout).slice(-400)}`
                  )
                }
              }
            }
          }

          entry.status = "warm"
          entry.phase = "ready"
          entry.finishedAt = new Date().toISOString()
          entry.durationMs = Date.now() - startMs
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err)
          entry.status = "error"
          entry.error = msg
          entry.finishedAt = new Date().toISOString()
          entry.durationMs = Date.now() - startMs
          this.lastWarmErrors.set(slug, msg)
        } finally {
          this.inflightSlugs.delete(slug)
          this.cachedCatalog = null
        }
      }
    }

    const workerCount = Math.min(opts.concurrency, queue.length)
    await Promise.all(Array.from({ length: workerCount }, () => runWorker()))

    job.active = false
    job.finishedAt = new Date().toISOString()
    this.cachedCatalog = null
    return this.getPrewarmStatus()
  }

  async handleRequest(req: Request): Promise<Response | null> {
    const reqUrl = new URL(req.url)
    const p = reqUrl.pathname

    if (
      (p === "/api/tbench/workbench/tasks" || p === "/tbench/workbench/tasks") &&
      req.method === "GET"
    ) {
      const refresh =
        reqUrl.searchParams.get("refresh") === "1" ||
        reqUrl.searchParams.get("refresh") === "true"
      const snapshot = await this.getCatalogSnapshot({ refresh })
      return jsonResponse(snapshot, 200)
    }

    if (
      (p === "/api/tbench/workbench/prewarm" || p === "/tbench/workbench/prewarm") &&
      req.method === "POST"
    ) {
      let body: Record<string, unknown> = {}
      try {
        const parsed = (await req.json()) as Record<string, unknown> | null
        if (parsed && typeof parsed === "object") body = parsed
      } catch {
        // empty body defaults to starter6
      }
      const rawPreset = typeof body["preset"] === "string" ? body["preset"].trim().toLowerCase() : undefined
      const preset: TBenchWorkbenchPresetId | undefined =
        rawPreset === "starter6" || rawPreset === "smoke4" || rawPreset === "all15"
          ? rawPreset
          : undefined
      const slugs = Array.isArray(body["slugs"])
        ? body["slugs"].filter((s): s is string => typeof s === "string" && s.trim().length > 0)
        : undefined
      const includeVerifier =
        typeof body["includeVerifier"] === "boolean" ? body["includeVerifier"] : true
      const concurrency =
        typeof body["concurrency"] === "number" && Number.isFinite(body["concurrency"])
          ? body["concurrency"]
          : undefined
      const wait = body["wait"] === true

      const { job, done } = this.startPrewarm({
        preset,
        slugs,
        includeVerifier,
        concurrency
      })
      if (wait) {
        const finished = await done
        return jsonResponse(finished, 200)
      }
      // Keep background promise rejection-safe
      void done.catch(() => {})
      return jsonResponse(job, 202)
    }

    if (
      (p === "/api/tbench/workbench/prewarm/status" || p === "/tbench/workbench/prewarm/status") &&
      req.method === "GET"
    ) {
      return jsonResponse(this.getPrewarmStatus(), 200)
    }

    if (
      (p === "/api/tbench/workbench/sessions" || p === "/tbench/workbench/sessions") &&
      req.method === "GET"
    ) {
      return jsonResponse(
        {
          sessions: this.listSessionTelemetries()
        },
        200
      )
    }

    const sessionPrefixApi = "/api/tbench/workbench/session/"
    const sessionPrefixBare = "/tbench/workbench/session/"
    if (
      (p.startsWith(sessionPrefixApi) || p.startsWith(sessionPrefixBare)) &&
      req.method === "GET"
    ) {
      const rawId = p.startsWith(sessionPrefixApi)
        ? p.slice(sessionPrefixApi.length)
        : p.slice(sessionPrefixBare.length)
      const sessionId = decodeURIComponent(rawId).trim()
      if (!sessionId) {
        return jsonResponse({ error: "Missing sessionId" }, 400)
      }
      const telemetry = this.getSessionTelemetry(sessionId)
      if (!telemetry) {
        return jsonResponse(
          {
            schema: TBENCH_WORKBENCH_TELEMETRY_SCHEMA,
            sessionId,
            updatedAt: new Date().toISOString(),
            containerState: "idle",
            criteriaPassed: 0,
            criteriaTotal: 0,
            s1Rounds: 0,
            s2Escalations: 0,
            gaListCostUsd: 0,
            dragoonCompactAccepted: 0,
            dragoonCompactFallback: 0,
            duplicateProbesBlocked: 0
          } satisfies TBenchWorkbenchSessionTelemetry,
          200
        )
      }
      return jsonResponse(telemetry, 200)
    }

    return null
  }
}
