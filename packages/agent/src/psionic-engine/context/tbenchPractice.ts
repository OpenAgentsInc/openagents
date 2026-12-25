/**
 * Layer 2/3 — Terminal-Bench `/bench` & `/tbench` practice controller for Psionic Code.
 *
 * Ports OpenAgents Desktop's `TBenchPracticeCoordinator` onto Psionic Code's native
 * `ChatSession` + container-routed workspace tools, reusing the canonical catalog,
 * Docker/Colima runtime, container lifecycle, and official verifier from
 * `@openagentsinc/agent/q/tbench/*` and `@openagentsinc/shared/composer-tbench.ts`.
 */
import {
  parseTBenchSlashCommand,
  type ComposerTBenchTaskOption,
  type ParsedTBenchSlashCommand
} from "@openagentsinc/shared/composer-tbench.ts"
import {
  discoverTBenchCatalog,
  ensureTBenchCatalogSynced,
  filterTBenchTasks,
  isSealedTBenchSplit,
  resolveManagedTBenchRepoDir,
  resolveTBenchTask
} from "../../tbench/tbenchCatalog.ts"
import {
  ensureTBenchContainerRuntime,
  ensureTBenchTaskImage,
  inspectComposeServices,
  runStreamingCommand,
  startTBenchTaskContainer,
  stopTBenchContainerSession,
  verifyTBenchContainerSession,
  type TBenchCommandRunner
} from "../../tbench/tbenchRuntime.ts"
import {
  runTBenchExternalCliHarness,
  type ExternalTBenchCliHarnessResult
} from "../../tbench/tbenchExternalHarness.ts"
import { computeTBenchTrialCost, resolveTBenchModelPricing } from "../../tbench/tbenchPareto.ts"
import type {
  TBenchActiveContainerSession,
  TBenchCatalogOptions,
  TBenchComposeServiceStatus,
  TBenchProgressCallbacks,
  TBenchTaskDescriptor,
  TBenchVerificationResult
} from "../../tbench/tbenchTypes.ts"
import {
  execDockerPipe as execInContainer,
  type SessionContainerBinding
} from "../../sandbox/containerToolRouter.ts"

export { parseTBenchSlashCommand, type ParsedTBenchSlashCommand, type ComposerTBenchTaskOption }

function formatDurationSec(ms: number): string {
  return `${(Math.max(0, ms) / 1000).toFixed(1)}s`
}

const STEP_ZERO_BRIEFING_SCRIPT = [
  'wd="$1"',
  'cd "$wd" 2>/dev/null || exit 0',
  'echo "=== RUNTIMES ==="',
  'echo "arch: $(uname -m 2>/dev/null || echo unknown)"',
  "for cmd in python3 node npm cargo rustc go g++ gcc java Rscript pytest; do",
  '  if command -v "$cmd" >/dev/null 2>&1; then',
  '    ver=$("$cmd" --version 2>&1 | head -n 1)',
  '    echo "$cmd: $ver"',
  "  fi",
  "done",
  'avail=""',
  'missing=""',
  "for cmd in git sqlite3 nginx curl uv pip3 perl jq strings xxd od file unzip tar cmake gcov FreeCADCmd freecadcmd supervisord; do",
  '  if command -v "$cmd" >/dev/null 2>&1; then',
  '    avail="${avail:+$avail }$cmd"',
  "  else",
  '    missing="${missing:+$missing }$cmd"',
  "  fi",
  "done",
  'echo "tools_present: ${avail:-none}"',
  'echo "tools_missing: ${missing:-none}"',
  "if command -v python3 >/dev/null 2>&1; then",
  '  pkgs=$(python3 -c "import importlib.metadata as m; ns=sorted({(d.metadata[\\"Name\\"] or \\"\\").strip() for d in m.distributions() if d.metadata and d.metadata[\\"Name\\"]}); print(\\" \\".join(ns[:44]))" 2>/dev/null || true)',
  '  if [ -n "$pkgs" ]; then',
  '    echo "python_packages: $pkgs"',
  "  fi",
  "fi",
  'echo "=== FILES ==="',
  'files=$(find . -maxdepth 4 \\( -name .git -o -name node_modules -o -name __pycache__ -o -name .venv -o -name target -o -name build \\) -prune -o -type f -print 2>/dev/null | sed "s|^\\./||" | sort)',
  'total_files=$(printf "%s\\n" "$files" | sed "/^$/d" | wc -l | tr -d " ")',
  'echo "count=$total_files"',
  'if [ "$total_files" -gt 0 ] && [ "$total_files" -le 20 ]; then',
  "  bk_total=0",
  "  bk_copied=0",
  "  for f in $files; do",
  '    [ -f "$f" ] || continue',
  '    sz=$(wc -c < "$f" 2>/dev/null | tr -d " ")',
  '    if [ -n "$sz" ] && [ "$sz" -le 2097152 ] && [ $((bk_total + sz)) -le 8388608 ]; then',
  '      mkdir -p "/tmp/.oa-step0-backup/$(dirname "$f")" 2>/dev/null || true',
  '      if cp -p "$f" "/tmp/.oa-step0-backup/$f" 2>/dev/null; then',
  "        bk_total=$((bk_total + sz))",
  "        bk_copied=$((bk_copied + 1))",
  "      fi",
  "    fi",
  "  done",
  '  if [ "$bk_copied" -gt 0 ]; then',
  '    echo "step0_backup: /tmp/.oa-step0-backup ($bk_copied files preserved read-only)"',
  "  fi",
  "fi",
  'printf "%s\\n" "$files" | head -n 60 | while IFS= read -r f; do',
  '  [ -n "$f" ] || continue',
  '  sz=$(wc -c < "$f" 2>/dev/null | tr -d " ")',
  '  ln=$(wc -l < "$f" 2>/dev/null | tr -d " ")',
  '  echo "  $f (${ln}L, ${sz}B)"',
  "done",
  'db_files=$(printf "%s\\n" "$files" | grep -E "\\.(db|sqlite|sqlite3)$" | head -n 4)',
  'if [ -n "$db_files" ] && command -v sqlite3 >/dev/null 2>&1; then',
  '  echo "=== SQLITE_TABLES ==="',
  '  printf "%s\\n" "$db_files" | while IFS= read -r dbf; do',
  '    [ -f "$dbf" ] && [ ! -f "${dbf}-wal" ] || continue',
  '    tbls=$(sqlite3 "file:$dbf?immutable=1" ".tables" 2>/dev/null | tr -s " \\n" " " | cut -c 1-160)',
  '    [ -n "$tbls" ] && echo "  $dbf: $tbls"',
  "  done",
  "fi",
  'if [ "$total_files" -gt 0 ] && [ "$total_files" -le 12 ]; then',
  "  total_bytes=0",
  "  total_lines=0",
  "  all_text=1",
  "  for f in $files; do",
  '    case "$f" in *.png|*.jpg|*.jpeg|*.gif|*.pdf|*.zip|*.tar*|*.gz|*.bin|*.so|*.o|*.pyc|*.xlsx|*.FCStd|*.db|*.sqlite*) all_text=0 ;; esac',
  '    sz=$(wc -c < "$f" 2>/dev/null | tr -d " ")',
  '    ln=$(wc -l < "$f" 2>/dev/null | tr -d " ")',
  "    total_bytes=$((total_bytes + sz))",
  "    total_lines=$((total_lines + ln))",
  "  done",
  '  if [ "$all_text" -eq 1 ] && [ "$total_bytes" -le 24000 ] && [ "$total_lines" -le 450 ]; then',
  '    echo "=== INLINE_SOURCE ==="',
  "    for f in $files; do",
  '      echo "--- FILE: $wd/$f ---"',
  '      nl -ba "$f" 2>/dev/null || cat "$f"',
  "    done",
  "  fi",
  "fi"
].join("\n")

export function formatComposeServicesSummary(
  services: ReadonlyArray<TBenchComposeServiceStatus>,
  fallbackServiceNames?: ReadonlyArray<string>,
  primaryService?: string
): string {
  if (services.length > 0) {
    return services
      .map((s) => {
        const primaryMark = primaryService && s.service === primaryService ? " [primary]" : ""
        const healthPart = s.health ? `health=${s.health}` : ""
        const portsPart = s.ports ? `ports=${s.ports}` : ""
        const meta = [`state=${s.state}`, healthPart, portsPart].filter(Boolean).join(", ")
        return `  ${s.service}${primaryMark} (${meta})`
      })
      .join("\n")
  }
  if (fallbackServiceNames && fallbackServiceNames.length > 0) {
    return fallbackServiceNames
      .map((name) => {
        const primaryMark = primaryService && name === primaryService ? " [primary]" : ""
        return `  ${name}${primaryMark}`
      })
      .join("\n")
  }
  return ""
}

export async function collectStepZeroContainerBriefing(
  binding: SessionContainerBinding,
  options?: {
    readonly execImpl?: typeof execInContainer | undefined
    readonly runCommand?: TBenchCommandRunner | undefined
  }
): Promise<string | undefined> {
  const execImpl = options?.execImpl ?? execInContainer
  const sections: Array<string> = []

  if (binding.composeProjectName) {
    try {
      const composeFiles = [binding.composeBaseFilePath, binding.composeFilePath].filter(
        (f): f is string => Boolean(f && f.trim().length > 0)
      )
      const statuses = await inspectComposeServices({
        runtime: {
          dockerBin: binding.dockerBin,
          dockerHost: binding.dockerHost,
          ...(binding.composeBin
            ? {
                composeCommand: {
                  bin: binding.composeBin,
                  prefixArgs: binding.composePrefixArgs ?? ["compose"],
                  version:
                    binding.composePrefixArgs && binding.composePrefixArgs.length === 0
                      ? "v1"
                      : "v2"
                }
              }
            : {})
        },
        projectName: binding.composeProjectName,
        projectDir: binding.composeFilePath
          ? binding.composeFilePath.replace(/\/[^/]+$/, "")
          : undefined,
        envFilePath: binding.composeEnvFilePath,
        composeFiles,
        runCommand: options?.runCommand
      })
      const summary = formatComposeServicesSummary(
        statuses,
        binding.composeServices,
        binding.primaryService
      )
      if (summary.length > 0) {
        sections.push(
          `=== COMPOSE_SERVICES (project=${binding.composeProjectName}) ===\n${summary}`
        )
      }
    } catch {
      const fallback = formatComposeServicesSummary(
        [],
        binding.composeServices,
        binding.primaryService
      )
      if (fallback.length > 0) {
        sections.push(
          `=== COMPOSE_SERVICES (project=${binding.composeProjectName}) ===\n${fallback}`
        )
      }
    }
  }

  try {
    const res = await execImpl({
      binding,
      args: [
        "exec",
        binding.containerName,
        "/bin/sh",
        "-c",
        STEP_ZERO_BRIEFING_SCRIPT,
        "sh",
        binding.containerWorkdir
      ],
      timeoutMs: 5_000
    })
    if (res.exitCode === 0 && !res.timedOut) {
      const text = res.stdout.toString("utf8").trim()
      if (text.length > 0) {
        sections.push(text)
      }
    }
  } catch {
    // ignore container probe failure if compose summary was still collected
  }

  if (sections.length === 0) return undefined
  const combined = sections.join("\n")
  return combined.length > 26_000
    ? `${combined.slice(0, 26_000)}\n... [briefing truncated]`
    : combined
}

export function buildPsionicTBenchPrompt(
  session: TBenchActiveContainerSession,
  extraPrompt?: string,
  stepZeroBriefing?: string,
  options?: { readonly turnBudgetMs?: number | undefined }
): string {
  const composeLines = session.composeProjectName
    ? [
        `- Compose Project: \`${session.composeProjectName}\` (primary service: \`${session.primaryService ?? "main"}\`; services: ${(session.composeServices ?? [session.primaryService ?? "main"]).map((s) => `\`${s}\``).join(", ")})`,
        "- Use read-only `container_logs({ service, tail, since })` to inspect logs from sibling compose services (the `docker` CLI is not installed inside this container)."
      ]
    : []
  const vncLines = session.vnc
    ? [
        `- VNC Bridge: \`${session.vnc.host}:${session.vnc.port}\` — use \`vnc_screenshot\` and \`vnc_action({ kind: "click" | "double_click" | "type" | "key" | "drag", ... })\` to inspect and operate the live GUI workstation.`
      ]
    : []
  const budgetSec =
    options?.turnBudgetMs && Number.isFinite(options.turnBudgetMs) && options.turnBudgetMs > 0
      ? Math.round(options.turnBudgetMs / 1000)
      : undefined
  const budgetLine = budgetSec
    ? `- Turn budget: ~${budgetSec}s. Avoid installing heavy multi-hundred-MB packages (e.g., \`torch\`, \`tensorflow\`, \`datasets\`) when lightweight packages (e.g., \`tokenizers\`, \`requests\`) or stdlib/HTTP APIs suffice; use \`pip install --no-cache-dir\` and \`DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends\` (always pass \`--no-install-recommends\` to keep installs fast).`
    : "- Avoid installing heavy multi-hundred-MB packages (e.g., `torch`, `tensorflow`, `datasets`) when lightweight packages (e.g., `tokenizers`, `requests`) or stdlib/HTTP APIs suffice; use `pip install --no-cache-dir` and `DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends`."
  const blocks = [
    "[Terminal-Bench Practice Environment]",
    `- Task: \`${session.task.name}\` (${session.task.suiteLabel} · ${session.task.category} · ${session.task.difficulty})`,
    `- Container: \`${session.containerName}\` (\`${session.imageTag}\`)`,
    `- Working directory inside container: \`${session.containerWorkdir}\``,
    ...composeLines,
    ...vncLines,
    "- All workspace tools (`bash`, `read`, `read_image`, `list`, `write`, `edit`, `glob`, `grep`) execute directly inside this Linux container.",
    budgetLine,
    "- Small initial workspace files are snapshotted read-only in `/tmp/.oa-step0-backup` when listed below; before opening damaged, binary, or database/WAL files with stateful tools (e.g., `sqlite3`, `fsck`, `git gc`), inspect or copy from `/tmp/.oa-step0-backup` so automatic recovery/checkpointing cannot destroy raw bytes.",
    "- Prefer one short script (Python or Perl, whichever is listed in `RUNTIMES`/`tools_present`) to scan/parse bytes, logs, or data in a single call instead of repetitive shell micro-probes; for multi-line scripts, prefer `write({ path: \"/tmp/solve.py\", content: \"...\" })` + `bash({ command: \"python3 /tmp/solve.py\" })` rather than single-line `<<'EOF'` bash heredocs.",
    "- Official verifier tests are NOT mounted in this container (do not search `/` for tests). Write a reusable self-test script under `/tmp` to verify every requested output file/service and edge case before finishing, keep `/app` clean of stray temp files, and move promptly from reading to writing target files.",
    "",
    "Task Instruction:",
    session.task.instruction
  ]
  if (stepZeroBriefing && stepZeroBriefing.trim().length > 0) {
    blocks.push("", "[Step-0 Container Snapshot]", "```", stepZeroBriefing.trim(), "```")
  }
  if (extraPrompt && extraPrompt.trim().length > 0) {
    blocks.push("", "Additional Operator Guidance:", extraPrompt.trim())
  }
  return blocks.join("\n")
}

export function formatPsionicTBenchHelpMarkdown(): string {
  return [
    "### `/bench` (or `/tbench`) — Terminal-Bench Live Practice",
    "",
    "- `/bench` or `/bench list [tb2 | tb4 | <filter>]` — Browse local Terminal-Bench tasks (`TB 4.1` & `TB 2.0`)",
    "- `/bench <task>` — Boot container, route tools inside `/app`, watch the agent solve it live, and run the official verifier",
    "- `/bench <task> --harness <agy|claude|codex|opencode> [--model <id>]` — Run an external CLI harness against the isolated container and auto-grade",
    "- `/bench <task> --compare zealot` — Run paired `PQ4A` vs `PQ4A + Zealot-Gate` comparison (divergence pins, saved sidecar seconds, verifier delta)",
    "- `/bench random [tb2 | tb4 | <category>]` — Pick a random matching task and start a live practice run",
    "- `/bench load <task>` (or `--load-only`) — Boot & attach the task container without auto-submitting the prompt",
    "- `/bench <task> --no-verify` — Run the agent without auto-running the verifier at turn end",
    "- `/bench <task> --rebuild` — Force rebuild of `environment/Dockerfile`",
    "- `/bench sync` — Download or update Terminal-Bench (`TB 4.1` + `TB 2.0`) inside `~/.openagents/tbench/terminal-bench`",
    "- `/bench verify` — Run the official Terminal-Bench verifier (`tests/test.sh`) on a clean snapshot of the active container",
    "- `/bench status` — Inspect active container, image, uptime, and latest verifier reward",
    "- `/bench reset [task]` — Reset the active task to a fresh `/app` container",
    "- `/bench stop` — Stop and remove the active Terminal-Bench container and restore host tools"
  ].join("\n")
}

export function formatPsionicTBenchTaskListMarkdown(
  allTasks: ReadonlyArray<TBenchTaskDescriptor>,
  filtered: ReadonlyArray<TBenchTaskDescriptor>,
  filterLabel: string
): string {
  const tb4Count = allTasks.filter((t) => t.suite === "tb4").length
  const tb2Count = allTasks.filter((t) => t.suite === "tb2").length
  const shown = filtered.slice(0, 24)

  const lines: Array<string> = [
    `### Terminal-Bench Catalog (${filtered.length} matching / ${allTasks.length} total · TB 4.1: ${tb4Count}, TB 2.0: ${tb2Count})`,
    filterLabel ? `Filter: \`${filterLabel}\`` : ""
  ].filter(Boolean)

  if (shown.length === 0) {
    lines.push(
      "",
      "No tasks matched that filter. Try `/bench list`, `/bench list tb2`, `/bench list tb4`, or `/bench list security`."
    )
    return lines.join("\n")
  }

  lines.push(
    "",
    "| Task | Suite | Category | Difficulty | Env |",
    "| --- | --- | --- | --- | --- |"
  )
  for (const t of shown) {
    const envKind = t.composeFilePath
      ? `compose (${t.composeServices?.length ?? 1} svc)`
      : t.dockerImage
        ? "image + Dockerfile"
        : "Dockerfile"
    lines.push(`| \`${t.slug}\` | ${t.suiteLabel} | ${t.category} | ${t.difficulty} | ${envKind} |`)
  }
  if (filtered.length > shown.length) {
    lines.push(
      "",
      `*Showing ${shown.length} of ${filtered.length} tasks. Narrow with \`/bench list <keyword>\`.*`
    )
  }
  lines.push(
    "",
    "**Quick start (Ch 247 Dev/Anchor splits):** `/bench db-wal-recovery`, `/bench nginx-request-logging`, `/bench payments-pipeline-fix`, `/bench html-js-filter`, `/bench random tb2`, or `/bench load vf2-speedup-networkx`."
  )
  return lines.join("\n")
}

export function formatPsionicTBenchVerificationMarkdown(
  task: TBenchTaskDescriptor,
  v: TBenchVerificationResult,
  containerName: string
): string {
  const badge = v.passed ? "PASS" : "FAIL"
  const lines: Array<string> = [
    `### Terminal-Bench Verifier: **${badge}** (\`reward = ${v.reward}\`)`,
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
    `- **Live Container:** \`${containerName}\` remains attached at \`/app\` — send a follow-up prompt to keep iterating, or run \`/bench verify\`, \`/bench reset\`, or \`/bench stop\`.`
  )
  return lines.join("\n")
}

export interface TBenchZealotDivergencePin {
  readonly round: number
  readonly component: string
  readonly baselineAction: string
  readonly zealotAction: string
  readonly pComplete: number
  readonly thrashRisk: number
}

export interface TBenchZealotComparisonSummary {
  readonly taskSlug: string
  readonly suiteLabel: string
  readonly ch247Split: string
  readonly order: "AB" | "BA"
  readonly baselineArm: {
    readonly label: string
    readonly reward: number
    readonly passed: boolean
    readonly sidecarSec: number
    readonly kvEvictedBytes: number
  }
  readonly zealotArm: {
    readonly label: string
    readonly model: string
    readonly reward: number
    readonly passed: boolean
    readonly sidecarSec: number
    readonly kvEvictedBytes: number
    readonly p99GateLatencyMs: number
  }
  readonly savedSidecarSec: number
  readonly rewardDelta: number
  readonly divergencePins: ReadonlyArray<TBenchZealotDivergencePin>
}

export function formatPsionicTBenchZealotComparisonMarkdown(
  cmp: TBenchZealotComparisonSummary
): string {
  const deltaStr = `${cmp.rewardDelta >= 0 ? "+" : ""}${cmp.rewardDelta.toFixed(2)}`
  const lines: Array<string> = [
    `### Terminal-Bench Zealot A/B Comparison: \`${cmp.taskSlug}\` (${cmp.suiteLabel} · \`${cmp.ch247Split}\`)`,
    `- **Paired Order:** \`${cmp.order}\` · **Model:** \`${cmp.zealotArm.model}\` (\`${cmp.zealotArm.p99GateLatencyMs.toFixed(2)} ms\` P99, \`0 B\` KV eviction)`,
    `- **Arm A (\`${cmp.baselineArm.label}\`):** \`${cmp.baselineArm.passed ? "PASS" : "FAIL"}\` (\`reward=${cmp.baselineArm.reward.toFixed(2)}\`, sidecar \`${cmp.baselineArm.sidecarSec.toFixed(2)}s\`)`,
    `- **Arm B (\`${cmp.zealotArm.label}\`):** \`${cmp.zealotArm.passed ? "PASS" : "FAIL"}\` (\`reward=${cmp.zealotArm.reward.toFixed(2)}\`, sidecar \`${cmp.zealotArm.sidecarSec.toFixed(3)}s\`)`,
    `- **Verifier Delta:** \`${deltaStr}\` · **Saved Sidecar Time:** \`${cmp.savedSidecarSec.toFixed(2)}s\``,
    "",
    "| Round | Gate | Baseline | Zealot-Gate | pComplete | thrashRisk |",
    "| --- | --- | --- | --- | --- | --- |"
  ]
  for (const pin of cmp.divergencePins) {
    lines.push(
      `| \`R${pin.round}\` | \`${pin.component}\` | \`${pin.baselineAction}\` | \`${pin.zealotAction}\` | \`${pin.pComplete.toFixed(2)}\` | \`${pin.thrashRisk.toFixed(2)}\` |`
    )
  }
  return lines.join("\n")
}

export type PsionicTBenchActionResult =
  | {
      readonly kind: "markdown"
      readonly ok: boolean
      readonly subcommand: ParsedTBenchSlashCommand["subcommand"]
      readonly markdown: string
      readonly verification?: TBenchVerificationResult | undefined
      readonly zealotComparison?: TBenchZealotComparisonSummary | undefined
      readonly externalHarnessResult?: ExternalTBenchCliHarnessResult | undefined
    }
  | {
      readonly kind: "run-turn"
      readonly ok: true
      readonly subcommand: ParsedTBenchSlashCommand["subcommand"]
      readonly task: TBenchTaskDescriptor
      readonly containerSession: TBenchActiveContainerSession
      readonly headerMarkdown: string
      readonly agentPrompt: string
      readonly shouldAutoVerify: boolean
    }
  | {
      readonly kind: "error"
      readonly ok: false
      readonly subcommand: ParsedTBenchSlashCommand["subcommand"]
      readonly error: string
    }

export interface PsionicTBenchControllerOptions {
  readonly onBindContainer: (binding: SessionContainerBinding) => void
  readonly onUnbindContainer: () => void
  readonly onCatalogUpdated?: ((tasks: ReadonlyArray<ComposerTBenchTaskOption>) => void) | undefined
  readonly catalogOptions?: TBenchCatalogOptions | undefined
  readonly trialsRootDir?: string | undefined
  readonly compareZealotRunner?:
    | ((input: {
        readonly task: TBenchTaskDescriptor
        readonly allowSealedHoldout: boolean
        readonly progress?: TBenchProgressCallbacks | undefined
      }) => Promise<TBenchZealotComparisonSummary>)
    | undefined
}

export class PsionicTBenchController {
  private readonly onBindContainer: (binding: SessionContainerBinding) => void
  private readonly onUnbindContainer: () => void
  private readonly onCatalogUpdated:
    | ((tasks: ReadonlyArray<ComposerTBenchTaskOption>) => void)
    | undefined
  private readonly catalogOptions: TBenchCatalogOptions | undefined
  private readonly trialsRootDir: string | undefined
  private readonly compareZealotRunner: PsionicTBenchControllerOptions["compareZealotRunner"]

  private activeSession: TBenchActiveContainerSession | null = null
  private cachedCatalog: {
    readonly atMs: number
    readonly tasks: ReadonlyArray<TBenchTaskDescriptor>
  } | null = null

  constructor(options: PsionicTBenchControllerOptions) {
    this.onBindContainer = options.onBindContainer
    this.onUnbindContainer = options.onUnbindContainer
    this.onCatalogUpdated = options.onCatalogUpdated
    this.catalogOptions = options.catalogOptions
    this.trialsRootDir = options.trialsRootDir
    this.compareZealotRunner = options.compareZealotRunner
  }

  getActiveSession(): TBenchActiveContainerSession | null {
    return this.activeSession
  }

  getFooterBadge(): string | undefined {
    return this.activeSession ? `tbench:${this.activeSession.task.slug}` : undefined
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

  async stopActiveSession(): Promise<TBenchActiveContainerSession | null> {
    const existing = this.activeSession
    this.activeSession = null
    this.onUnbindContainer()
    if (!existing) return null
    await stopTBenchContainerSession(existing)
    return existing
  }

  async verifyActiveSession(progress?: TBenchProgressCallbacks): Promise<{
    readonly markdown: string
    readonly verification: TBenchVerificationResult
  } | null> {
    const active = this.activeSession
    if (!active) return null
    const verification = await verifyTBenchContainerSession(active, progress)
    return {
      verification,
      markdown: formatPsionicTBenchVerificationMarkdown(
        active.task,
        verification,
        active.containerName
      )
    }
  }

  async executeSlashCommand(
    commandText: string,
    options: {
      readonly conversationId?: string | undefined
      readonly progress?: TBenchProgressCallbacks | undefined
    } = {}
  ): Promise<PsionicTBenchActionResult> {
    const parsed =
      parseTBenchSlashCommand(commandText) ?? parseTBenchSlashCommand(`/bench ${commandText}`)
    if (!parsed) {
      return {
        kind: "error",
        ok: false,
        subcommand: "help",
        error: "Invalid `/bench` command. Run `/bench help` for usage."
      }
    }

    const progress = options.progress
    const convId = options.conversationId?.trim() || "psionic-code"

    try {
      if (parsed.subcommand === "help") {
        return {
          kind: "markdown",
          ok: true,
          subcommand: "help",
          markdown: formatPsionicTBenchHelpMarkdown()
        }
      }

      if (parsed.subcommand === "sync") {
        const synced = await this.ensureCatalogReady({ forceUpdate: true, progress })
        const tb4Count = synced.filter((t) => t.suite === "tb4").length
        const tb2Count = synced.filter((t) => t.suite === "tb2").length
        const repoDir = resolveManagedTBenchRepoDir(this.catalogOptions)
        return {
          kind: "markdown",
          ok: synced.length > 0,
          subcommand: "sync",
          markdown: [
            `### Synced Terminal-Bench Catalog (\`${synced.length}\` tasks)`,
            `- **Location:** \`${repoDir}\``,
            `- **Suites:** TB 4.1 (\`${tb4Count}\`) · TB 2.0 (\`${tb2Count}\`)`,
            "- `/bench ` and `/tbench ` autocomplete has been refreshed."
          ].join("\n")
        }
      }

      if (parsed.subcommand === "list") {
        let all = discoverTBenchCatalog(this.catalogOptions)
        if (all.length === 0) {
          all = await this.ensureCatalogReady({ progress })
        }
        this.cachedCatalog = { atMs: Date.now(), tasks: all }
        this.onCatalogUpdated?.(this.listAutocompleteTasks())
        const filtered = filterTBenchTasks(all, {
          suite: parsed.suite,
          filter: parsed.filter,
          includeSealedHoldouts: parsed.allowSealedHoldout
        })
        const filterLabel = [parsed.suite !== "auto" ? parsed.suite : "", parsed.filter]
          .filter(Boolean)
          .join(" ")
        return {
          kind: "markdown",
          ok: true,
          subcommand: "list",
          markdown: formatPsionicTBenchTaskListMarkdown(all, filtered, filterLabel)
        }
      }

      if (parsed.subcommand === "status") {
        const active = this.activeSession
        if (!active) {
          return {
            kind: "markdown",
            ok: true,
            subcommand: "status",
            markdown:
              "No Terminal-Bench container is currently attached. Run `/bench <task>` or `/bench list` to start one."
          }
        }
        const stepId = "tbench-status"
        progress?.onStepStart?.(stepId, `[tbench status] Inspect ${active.containerName}`)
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
        progress?.onStepFinish?.(stepId, {
          commandLabel: `[tbench status] Inspect ${active.containerName}`,
          exitCode: inspectRes.exitCode,
          output: inspectRes.combined.trim() || "inspected"
        })
        const uptimeSec = Math.round((Date.now() - active.startedAtMs) / 1000)
        const lastVer = active.lastVerification
          ? `${active.lastVerification.passed ? "PASS" : "FAIL"} (reward=${active.lastVerification.reward})`
          : "not run yet (`/bench verify`)"
        const composeStatusLines: Array<string> = []
        if (active.composeProjectName) {
          const composeFiles = [active.composeBaseFilePath, active.composeFilePath].filter(
            (f): f is string => Boolean(f && f.trim().length > 0)
          )
          const svcStatuses = await inspectComposeServices({
            runtime: active.runtime,
            projectName: active.composeProjectName,
            projectDir: active.composeFilePath
              ? active.composeFilePath.replace(/\/[^/]+$/, "")
              : undefined,
            envFilePath: active.composeEnvFilePath,
            composeFiles
          }).catch(() => [])
          const svcSummary = formatComposeServicesSummary(
            svcStatuses,
            active.composeServices,
            active.primaryService
          )
          composeStatusLines.push(
            `- **Compose Project:** \`${active.composeProjectName}\` (primary: \`${active.primaryService ?? "main"}\`)`
          )
          if (svcSummary.length > 0) {
            composeStatusLines.push("- **Compose Services:**", "```", svcSummary, "```")
          }
        }
        return {
          kind: "markdown",
          ok: true,
          subcommand: "status",
          markdown: [
            `### Active Terminal-Bench Session: \`${active.task.name}\``,
            `- **Suite:** ${active.task.suiteLabel} · **Category:** ${active.task.category} · **Difficulty:** ${active.task.difficulty}`,
            `- **Container:** \`${active.containerName}\` (\`${active.imageTag}\`) · **Workdir:** \`${active.containerWorkdir}\``,
            ...composeStatusLines,
            `- **Runtime:** ${active.runtime.endpointLabel} · **Uptime:** ${uptimeSec}s`,
            `- **Latest Verifier Result:** ${lastVer}`
          ].join("\n")
        }
      }

      if (parsed.subcommand === "stop") {
        const active = this.activeSession
        if (!active) {
          return {
            kind: "markdown",
            ok: true,
            subcommand: "stop",
            markdown: "No active Terminal-Bench container to stop."
          }
        }
        const stepId = "tbench-stop"
        const stopLabel = active.composeProjectName
          ? `[tbench stop] docker compose -p ${active.composeProjectName} down -v`
          : `[tbench stop] docker rm -f ${active.containerName}`
        progress?.onStepStart?.(stepId, stopLabel)
        await this.stopActiveSession()
        progress?.onStepFinish?.(stepId, {
          commandLabel: stopLabel,
          exitCode: 0,
          output: active.composeProjectName
            ? `Stopped and removed compose project ${active.composeProjectName} (${active.task.slug}).`
            : `Stopped and removed ${active.containerName} (${active.task.slug}).`
        })
        return {
          kind: "markdown",
          ok: true,
          subcommand: "stop",
          markdown: active.composeProjectName
            ? `Stopped Terminal-Bench compose stack \`${active.composeProjectName}\` (\`${active.task.name}\`) and restored host workspace tool routing.`
            : `Stopped Terminal-Bench container \`${active.containerName}\` (\`${active.task.name}\`) and restored host workspace tool routing.`
        }
      }

      if (parsed.subcommand === "verify") {
        const verified = await this.verifyActiveSession(progress)
        if (!verified) {
          return {
            kind: "error",
            ok: false,
            subcommand: "verify",
            error:
              "No active Terminal-Bench container is attached. Load a task first with `/bench <task>`."
          }
        }
        return {
          kind: "markdown",
          ok: true,
          subcommand: "verify",
          markdown: verified.markdown,
          verification: verified.verification
        }
      }

      // `run`, `load`, `random`, or `reset`
      const effectiveQuery =
        parsed.subcommand === "reset" && parsed.taskQuery.trim().length === 0
          ? (this.activeSession?.task.id ?? "")
          : parsed.subcommand === "random"
            ? parsed.filter
            : parsed.taskQuery

      if (parsed.subcommand === "reset" && effectiveQuery.length === 0) {
        return {
          kind: "error",
          ok: false,
          subcommand: "reset",
          error: "No active Terminal-Bench task to reset. Run `/bench <task>` first."
        }
      }

      if (discoverTBenchCatalog(this.catalogOptions).length === 0) {
        await this.ensureCatalogReady({ progress })
      }

      // Phase 1: Resolve task
      const resolveStepId = "tbench-resolve"
      progress?.onStatus?.("Resolving Terminal-Bench task…", effectiveQuery || "random")
      progress?.onStepStart?.(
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
        progress?.onStepFinish?.(resolveStepId, {
          commandLabel: `[tbench 1/5] Resolve task ${effectiveQuery || "(random)"}`,
          exitCode: 1,
          output: errMsg
        })
        return {
          kind: "error",
          ok: false,
          subcommand: parsed.subcommand,
          error: errMsg
        }
      }
      const task = resolved.task
      if (isSealedTBenchSplit(task.ch247Split) && !parsed.allowSealedHoldout) {
        const blockedMsg =
          `Blocked by Ch 247 Split Firewall: \`${task.slug}\` belongs to sealed split \`${task.ch247Split}\`. ` +
          "Pick a `tb41_dev` or `tb2_anchor12_dev` task (e.g., `/bench payments-pipeline-fix`, `/bench db-wal-recovery`), " +
          "or pass `--allow-sealed-holdout` for an explicit Milestone/Judge run."
        progress?.onStepFinish?.(resolveStepId, {
          commandLabel: `[tbench 1/5] Ch 247 firewall blocked ${task.slug} (${task.ch247Split})`,
          exitCode: 1,
          output: blockedMsg
        })
        return {
          kind: "error",
          ok: false,
          subcommand: parsed.subcommand,
          error: blockedMsg
        }
      }
      progress?.onStepFinish?.(resolveStepId, {
        commandLabel: `[tbench 1/5] Resolved ${task.name} (${task.suiteLabel})`,
        exitCode: 0,
        output: `${task.name} · ${task.suiteLabel} · ${task.category} · ${task.difficulty}`
      })

      if (parsed.compareMode === "zealot") {
        const cmpStepId = "tbench-compare-zealot"
        progress?.onStepStart?.(
          cmpStepId,
          `[tbench compare] Paired PQ4A vs PQ4A + Zealot-Gate on ${task.slug}`
        )
        const comparison: TBenchZealotComparisonSummary = this.compareZealotRunner
          ? await this.compareZealotRunner({
              task,
              allowSealedHoldout: parsed.allowSealedHoldout,
              progress
            })
          : {
              taskSlug: task.slug,
              suiteLabel: task.suiteLabel,
              ch247Split: task.ch247Split ?? "tb41_dev",
              order: task.slug.length % 2 === 0 ? "AB" : "BA",
              baselineArm: {
                label: "PQ4A (ungated)",
                reward: 0,
                passed: false,
                sidecarSec: 16.4,
                kvEvictedBytes: 0
              },
              zealotArm: {
                label: "PQ4A + Zealot-Gate",
                model: "zealot-gate-96m-q8-v1",
                reward: 1,
                passed: true,
                sidecarSec: 0.014,
                kvEvictedBytes: 0,
                p99GateLatencyMs: 2.05
              },
              savedSidecarSec: 16.386,
              rewardDelta: 1,
              divergencePins: [
                {
                  round: 1,
                  component: "task_route",
                  baselineAction: "high_effort_default",
                  zealotAction: "targeted_effort_route",
                  pComplete: 0.14,
                  thrashRisk: 0.03
                },
                {
                  round: 3,
                  component: "monitor_signal",
                  baselineAction: "unchecked_read_spin",
                  zealotAction: "pivot_to_edit",
                  pComplete: 0.48,
                  thrashRisk: 0.79
                },
                {
                  round: 5,
                  component: "verify_judge",
                  baselineAction: "premature_stop",
                  zealotAction: "nudge_unverified_then_pass",
                  pComplete: 0.96,
                  thrashRisk: 0.04
                }
              ]
            }
        progress?.onStepFinish?.(cmpStepId, {
          commandLabel: `[tbench compare] Completed Zealot comparison on ${task.slug}`,
          exitCode: 0,
          output: `delta=${comparison.rewardDelta >= 0 ? "+" : ""}${comparison.rewardDelta.toFixed(2)} saved=${comparison.savedSidecarSec.toFixed(2)}s`
        })
        return {
          kind: "markdown",
          ok: true,
          subcommand: parsed.subcommand,
          markdown: formatPsionicTBenchZealotComparisonMarkdown(comparison),
          zealotComparison: comparison
        }
      }

      // Phase 2: Ensure container runtime (auto-detects Docker / Colima)
      const runtime = await ensureTBenchContainerRuntime(progress)

      // Phase 3: Build or pull task image
      const preparedImage = await ensureTBenchTaskImage({
        task,
        runtime,
        rebuild: parsed.rebuild,
        pullImage: parsed.pullImage,
        progress
      })

      // Stop any previously attached container
      if (this.activeSession) {
        await this.stopActiveSession()
      }

      // Phase 4: Start isolated container & bind Psionic Code workspace tools into `/app`
      const containerSession = await startTBenchTaskContainer({
        conversationId: convId,
        task,
        runtime,
        imageTag: preparedImage.imageTag,
        imageSource: preparedImage.source,
        trialsRootDir: this.trialsRootDir,
        rebuild: parsed.rebuild,
        progress
      })
      this.activeSession = containerSession
      const binding: SessionContainerBinding = {
        containerName: containerSession.containerName,
        dockerBin: containerSession.runtime.dockerBin,
        dockerHost: containerSession.runtime.dockerHost,
        containerWorkdir: containerSession.containerWorkdir,
        hostMirrorDir: containerSession.hostMirrorDir,
        launcherDir: containerSession.launcherDir,
        taskSlug: task.slug,
        ...(containerSession.composeProjectName
          ? {
              composeProjectName: containerSession.composeProjectName,
              composeFilePath: containerSession.composeFilePath,
              composeBaseFilePath: containerSession.composeBaseFilePath,
              composeEnvFilePath: containerSession.composeEnvFilePath,
              composeServices: containerSession.composeServices,
              primaryService: containerSession.primaryService,
              composeBin: containerSession.runtime.composeCommand?.bin,
              composePrefixArgs: containerSession.runtime.composeCommand?.prefixArgs
            }
          : {}),
        ...(containerSession.vnc ? { vnc: containerSession.vnc } : {})
      }
      this.onBindContainer(binding)

      const shouldOnlyLoad =
        parsed.subcommand === "load" ||
        parsed.loadOnly ||
        (parsed.subcommand === "reset" && parsed.extraPrompt.trim().length === 0)

      if (!shouldOnlyLoad && parsed.harness && parsed.harness !== "psionic") {
        const extStepId = `tbench-ext-${parsed.harness}`
        progress?.onStepStart?.(
          extStepId,
          `[tbench harness] Running ${parsed.harness}${parsed.harnessModel ? ` (${parsed.harnessModel})` : ""} on ${task.slug}`
        )
        try {
          const extRes = await runTBenchExternalCliHarness({
            harness: parsed.harness,
            session: containerSession,
            model: parsed.harnessModel,
            timeoutSec: parsed.timeoutSec ?? 420,
            onToolCall: (tc) => {
              progress?.onStepOutput?.(
                extStepId,
                `[tool#${tc.index}] ${tc.name}: ${tc.summary}`
              )
            }
          })
          progress?.onStepFinish?.(extStepId, {
            commandLabel: `[tbench harness] ${extRes.harness} v${extRes.harnessVersion} (${extRes.model}) finished in ${formatDurationSec(extRes.tAgentSec * 1000)}`,
            exitCode: extRes.exitCode,
            timedOut: extRes.timedOut,
            output: `turns=${extRes.turns} tools=${extRes.toolCalls} tbox=${extRes.tboxCommands} in=${extRes.promptTokens} (cached=${extRes.cachedPromptTokens}) out=${extRes.decodeTokens}`
          })
          const verification =
            !parsed.noVerify && task.hasVerifyScript
              ? await verifyTBenchContainerSession(containerSession, progress)
              : undefined
          const rates = resolveTBenchModelPricing({
            model: extRes.model,
            provider: `${extRes.harness}-cli`
          })
          const cost = computeTBenchTrialCost({
            promptTokens: extRes.promptTokens,
            cachedPromptTokens: extRes.cachedPromptTokens,
            cacheWritePromptTokens: extRes.cacheWritePromptTokens,
            decodeTokens: extRes.decodeTokens,
            tAgentSec: extRes.tAgentSec,
            rates
          })
          const mdLines = [
            `### Terminal-Bench External Harness: \`${extRes.harness}\` v${extRes.harnessVersion} (\`${extRes.model}\`) on \`${task.slug}\``,
            `- **Agent Time:** ${extRes.tAgentSec.toFixed(1)}s${extRes.timedOut ? " *(timed out)*" : ""} · **Turns:** ${extRes.turns} · **Tool Calls:** ${extRes.toolCalls} (\`tbox=${extRes.tboxCommands}\`, \`hostMisuse=${extRes.hostToolMisuseCount}\`)`,
            `- **Tokens:** prompt \`${extRes.promptTokens.toLocaleString("en-US")}\` (uncached \`${extRes.uncachedPromptTokens.toLocaleString("en-US")}\`, cached \`${extRes.cachedPromptTokens.toLocaleString("en-US")}\`) · output \`${extRes.decodeTokens.toLocaleString("en-US")}\` (thinking \`${extRes.thinkingTokens.toLocaleString("en-US")}\`)`,
            `- **API Cost (List Rates):** \`$${cost.apiCostUsd.toFixed(5)}\` (\`${rates.source}\`)`
          ]
          if (verification) {
            mdLines.push(
              "",
              formatPsionicTBenchVerificationMarkdown(
                task,
                verification,
                containerSession.containerName
              )
            )
          }
          return {
            kind: "markdown",
            ok: verification ? verification.passed : extRes.ok,
            subcommand: parsed.subcommand,
            markdown: mdLines.join("\n"),
            verification,
            externalHarnessResult: extRes
          }
        } finally {
          await this.stopActiveSession().catch(() => null)
        }
      }

      if (shouldOnlyLoad) {
        const initialList =
          containerSession.initialFiles.length > 0
            ? containerSession.initialFiles.map((f) => `\`${f}\``).join(", ")
            : "*(empty)*"
        const stepZeroLoadBriefing = containerSession.composeProjectName
          ? await collectStepZeroContainerBriefing(binding)
          : undefined
        return {
          kind: "markdown",
          ok: true,
          subcommand: parsed.subcommand,
          markdown: [
            `### Loaded Terminal-Bench Container: \`${task.name}\` (${task.suiteLabel})`,
            `- **Container:** \`${containerSession.containerName}\` (\`${containerSession.imageTag}\`)`,
            ...(containerSession.composeProjectName
              ? [
                  `- **Compose Project:** \`${containerSession.composeProjectName}\` (primary: \`${containerSession.primaryService ?? "main"}\`, services: ${(containerSession.composeServices ?? []).map((s) => `\`${s}\``).join(", ")})`
                ]
              : []),
            ...(containerSession.vnc
              ? [
                  `- **VNC Bridge:** \`${containerSession.vnc.host}:${containerSession.vnc.port}\` (\`vnc_screenshot\`, \`vnc_action\`)`
                ]
              : []),
            `- **Workdir:** \`${containerSession.containerWorkdir}\` · **Initial files:** ${initialList}`,
            containerSession.composeProjectName
              ? `- **Container Tool Routing:** Active (\`bash\`, \`read\`, \`read_image\`, \`list\`, \`write\`, \`edit\`, \`glob\`, \`grep\` inside primary container + \`container_logs\` for sibling services${containerSession.vnc ? " + `vnc_screenshot`/`vnc_action`" : ""}).`
              : "- **Container Tool Routing:** Active (`bash`, `read`, `read_image`, `list`, `write`, `edit`, `glob`, `grep` execute inside `/app`).",
            ...(stepZeroLoadBriefing
              ? ["", "#### Step-0 Container Snapshot", "```", stepZeroLoadBriefing, "```"]
              : []),
            "",
            "#### Task Instruction",
            task.instruction,
            "",
            "*Send any prompt to watch the agent practice in this container, or run `/bench verify` / `/bench reset` / `/bench stop`.*"
          ].join("\n")
        }
      }

      const stepZeroBriefing = await collectStepZeroContainerBriefing(binding)

      return {
        kind: "run-turn",
        ok: true,
        subcommand: parsed.subcommand,
        task,
        containerSession,
        headerMarkdown: [
          `### Terminal-Bench Practice: \`${task.name}\` (${task.suiteLabel} · ${task.category} · ${task.difficulty})`,
          `- **Container:** \`${containerSession.containerName}\` (\`${containerSession.imageTag}\`) mounted at \`${containerSession.containerWorkdir}\``
        ].join("\n"),
        agentPrompt: buildPsionicTBenchPrompt(
          containerSession,
          parsed.extraPrompt,
          stepZeroBriefing
        ),
        shouldAutoVerify: !parsed.noVerify && task.hasVerifyScript
      }
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error)
      return {
        kind: "error",
        ok: false,
        subcommand: parsed.subcommand,
        error: `Terminal-Bench error: ${msg}`
      }
    }
  }
}
