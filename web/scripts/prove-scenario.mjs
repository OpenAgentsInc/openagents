#!/usr/bin/env node
/**
 * Before/After Bug-Proof Scenario Runner (`pnpm scenarios:prove`) (#39).
 *
 * Runs a bug-reproduction scenario script against `--base origin/main` and
 * `--head HEAD` inside isolated detached git worktrees, proving the scenario:
 *  - FAILS via an assertion on `--base` (reproduces the bug), AND
 *  - PASSES on `--head` (verifies the fix).
 *
 * Exit codes:
 *  0 = Proven (fails via assertion on base, passes on head)
 *  1 = Not proven (passes on base, still fails on head, or regresses on head)
 *  2 = App / environment setup error (git rev invalid, worktree/install failed, timeout)
 *  3 = Scenario error (script crashed before its assertion, e.g. missing locator/syntax error)
 */
import { execFile, spawn } from "node:child_process"
import fs from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { pathToFileURL } from "node:url"
import { promisify } from "node:util"

const execFileAsync = promisify(execFile)

export const EXIT_PROVEN = 0
export const EXIT_NOT_PROVEN = 1
export const EXIT_APP_ERROR = 2
export const EXIT_SCENARIO_ERROR = 3

const ASSERTION_PATTERNS = [
  /\bASSERTION_FAILED\b/i,
  /\bAssertionError\b/,
  /\bERR_ASSERTION\b/,
  /Expected\s*:.*\n?\s*Received\s*:/i,
  /expect\([^)]*\)\.[a-zA-Z0-9_]+\(/
]

const APP_BOOT_ERROR_PATTERNS = [
  /\bECONNREFUSED\b/,
  /\bEADDRINUSE\b/,
  /app did not start/i,
  /server failed to start/i
]

export const redactSensitiveOutput = (text) => {
  if (typeof text !== "string" || text.length === 0) return ""
  return text
    .replace(/([?&](?:token|key|secret|access_token)=)[^&\s"'`]+/gi, "$1<redacted>")
    .replace(/(#token=)[^\s"'`]+/gi, "$1<redacted>")
    .replace(/(bearer\s+)[A-Za-z0-9._~+/=-]{6,}/gi, "$1<redacted>")
    .replace(/\b(?:sk-[A-Za-z0-9_-]{8,}|gh[pousr]_[A-Za-z0-9_]{8,}|AIza[0-9A-Za-z_-]{10,})\b/g, "<redacted>")
}

const shortSha = (sha) => String(sha || "").slice(0, 10)

const captureLabel = (capturePath) =>
  (String(capturePath).split("/").at(-1) ?? "")
    .replace(/\.png$/i, "")
    .replace(/^\d+-/, "")
    .replaceAll("-", " ")

export const classifyScenarioRun = (raw) => {
  const sha = raw.sha ?? ""
  const stdout = redactSensitiveOutput(raw.stdout ?? "")
  const stderr = redactSensitiveOutput(raw.stderr ?? "")
  const combined = `${stderr}\n${stdout}`.trim()
  const captures = Array.isArray(raw.captures) ? [...raw.captures] : []
  const durationMs = typeof raw.durationMs === "number" ? raw.durationMs : 0
  const defaultTitle = raw.title ?? ""

  if (raw.spawnError) {
    return {
      sha,
      status: "error",
      stopped: "app",
      title: defaultTitle,
      message: redactSensitiveOutput(String(raw.spawnError)),
      durationMs,
      captures
    }
  }

  if (raw.timedOut) {
    return {
      sha,
      status: "error",
      stopped: "app",
      title: defaultTitle,
      message: "Scenario timed out before completing",
      durationMs,
      captures
    }
  }

  // Structured report.json takes precedence when emitted by the scenario runner
  if (raw.report && typeof raw.report === "object") {
    const rep = raw.report
    const executedCount =
      typeof rep.executedCount === "number"
        ? rep.executedCount
        : Array.isArray(rep.results)
          ? rep.results.filter((r) => (r.attempts?.length ?? 0) > 0).length
          : 1
    if (executedCount !== 1) {
      return {
        sha,
        status: "error",
        stopped: "app",
        title: rep.title ?? defaultTitle,
        message:
          executedCount > 1
            ? `the scenario file ran ${executedCount} tests; a proof needs exactly one`
            : "scenario wrote no executed test result: the app did not start or no test was selected",
        durationMs,
        captures: Array.isArray(rep.captures) ? [...rep.captures] : captures
      }
    }
    const repCaptures = Array.isArray(rep.captures) ? [...rep.captures] : captures
    const title = rep.title ?? defaultTitle
    if (rep.status === "passed") {
      return {
        sha,
        status: "passed",
        title,
        durationMs,
        captures: repCaptures
      }
    }
    if (rep.error?.code === "ASSERTION_FAILED") {
      return {
        sha,
        status: "failed",
        title,
        message: redactSensitiveOutput(
          `${rep.error.code}: ${rep.error.message ?? "assertion failed"}`
        ),
        durationMs,
        captures: repCaptures
      }
    }
    return {
      sha,
      status: "error",
      stopped: rep.error ? "scenario" : "app",
      title,
      message: redactSensitiveOutput(
        rep.error
          ? `${rep.error.code ?? "ERROR"}: ${rep.error.message ?? "scenario error"}`
          : `the test ended ${rep.status ?? "without a status"}`
      ),
      durationMs,
      captures: repCaptures
    }
  }

  // Direct Node / Vitest exit code classification
  if (raw.exitCode === 0) {
    return {
      sha,
      status: "passed",
      title: defaultTitle,
      durationMs,
      captures
    }
  }

  const isAssertion = ASSERTION_PATTERNS.some((re) => re.test(combined))
  if (isAssertion) {
    const firstLine =
      combined
        .split("\n")
        .map((l) => l.trim())
        .find((l) => /AssertionError|ASSERTION_FAILED|Expected|ERR_ASSERTION/i.test(l)) ||
      combined.split("\n")[0] ||
      "Assertion failed"
    return {
      sha,
      status: "failed",
      title: defaultTitle,
      message: firstLine.slice(0, 300),
      durationMs,
      captures
    }
  }

  const isAppBootError = APP_BOOT_ERROR_PATTERNS.some((re) => re.test(combined))
  const firstErrLine =
    combined
      .split("\n")
      .map((l) => l.trim())
      .find((l) => l.length > 0) || `Exited with status ${raw.exitCode}`

  return {
    sha,
    status: "error",
    stopped: isAppBootError ? "app" : "scenario",
    title: defaultTitle,
    message: firstErrLine.slice(0, 300),
    durationMs,
    captures
  }
}

export const buildScenarioProof = (
  base,
  head,
  linkCapture = (capturePath) => capturePath
) => {
  const baseTag = `\`${shortSha(base.sha)}\``
  const headTag = `\`${shortSha(head.sha)}\``
  const broken = base.status === "error" ? base : head.status === "error" ? head : undefined

  let verdict
  if (broken !== undefined) {
    const sideLabel = broken === base ? `base ${baseTag}` : `head ${headTag}`
    verdict = `Not proven: the scenario could not run on ${sideLabel} (${broken.message ?? "unknown error"}).${broken.stopped === "scenario" ? " The app ran and the scenario stopped before its assertion: fix the scenario and run it again." : ""}`
  } else if (base.status === "passed") {
    verdict =
      head.status === "passed"
        ? `Not proven: the scenario passes on base ${baseTag} too, so it does not reproduce the bug.`
        : `Not proven: the scenario passes on base ${baseTag} and fails on head ${headTag}, so head breaks it.`
  } else if (head.status === "passed") {
    verdict = `Proven: the scenario fails on base ${baseTag} and passes on head ${headTag}.`
  } else {
    verdict = `Not proven: the scenario fails on base ${baseTag} and still fails on head ${headTag}.`
  }

  const failsOnBase = base.status === "failed"
  const passesOnHead = head.status === "passed"
  const proven = failsOnBase && passesOnHead
  const couldNotRun = broken?.stopped ?? null
  const exitCode = proven
    ? EXIT_PROVEN
    : couldNotRun === "scenario"
      ? EXIT_SCENARIO_ERROR
      : couldNotRun === "app"
        ? EXIT_APP_ERROR
        : EXIT_NOT_PROVEN

  const labels = [...new Set([...base.captures, ...head.captures].map(captureLabel))]
  const cell = (side, result, label) => {
    const found = result.captures.find((p) => captureLabel(p) === label)
    return found === undefined ? "" : `![${side} ${shortSha(result.sha)}: ${label}](${linkCapture(found)})`
  }
  const outcomeCell = (result) =>
    result.status === "passed"
      ? "PASS"
      : `${result.status === "failed" ? "FAIL (assertion)" : "ERROR"}<br>${(result.message ?? "")
          .replaceAll("\n", "<br>")
          .replaceAll("|", "\\|")}`

  const title = head.title || base.title || "Scenario proof"
  const markdown = [
    `### Scenario: ${title}`,
    "",
    `**${verdict}**`,
    "",
    `|  | Base ${baseTag} | Head ${headTag} |`,
    "| --- | --- | --- |",
    `| Result | ${outcomeCell(base)} | ${outcomeCell(head)} |`,
    ...labels.map(
      (label) => `| ${label} | ${cell("Base", base, label)} | ${cell("Head", head, label)} |`
    ),
    ""
  ].join("\n")

  return {
    schemaVersion: 1,
    scenario: title,
    proven,
    exitCode,
    failsOnBase,
    passesOnHead,
    couldNotRun,
    baseSha: base.sha,
    headSha: head.sha,
    verdict,
    captures: [...base.captures, ...head.captures],
    markdown,
    base,
    head
  }
}

export const parseProveArgs = (argv) => {
  const opts = {
    help: false,
    scenario: "",
    base: "origin/main",
    head: "HEAD",
    repo: process.cwd(),
    outDir: "",
    runner: "",
    installCmd: "",
    noInstall: true,
    timeoutMs: 120_000,
    json: false
  }
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]
    if (arg === "--help" || arg === "-h") opts.help = true
    else if (arg === "--base" && argv[i + 1]) opts.base = argv[++i]
    else if (arg === "--head" && argv[i + 1]) opts.head = argv[++i]
    else if (arg === "--repo" && argv[i + 1]) opts.repo = path.resolve(argv[++i])
    else if (arg === "--out-dir" && argv[i + 1]) opts.outDir = path.resolve(argv[++i])
    else if (arg === "--runner" && argv[i + 1]) opts.runner = argv[++i]
    else if (arg === "--install-cmd" && argv[i + 1]) {
      opts.installCmd = argv[++i]
      opts.noInstall = false
    } else if (arg === "--no-install") opts.noInstall = true
    else if (arg === "--timeout-ms" && argv[i + 1]) {
      opts.timeoutMs = Math.max(1_000, Number(argv[++i]) || 120_000)
    } else if (arg === "--json") opts.json = true
    else if (!arg.startsWith("-") && !opts.scenario) opts.scenario = arg
  }
  return opts
}

const gitExec = async (repo, args) => {
  const { stdout } = await execFileAsync("git", args, { cwd: repo })
  return stdout.trim()
}

const runProcess = (cmd, args, opts) =>
  new Promise((resolve) => {
    const startedAt = Date.now()
    let stdout = ""
    let stderr = ""
    let timedOut = false
    let spawnError = null

    const child = spawn(cmd, args, {
      cwd: opts.cwd,
      env: opts.env,
      stdio: ["ignore", "pipe", "pipe"]
    })

    const timer = setTimeout(() => {
      timedOut = true
      try {
        child.kill("SIGKILL")
      } catch {
        // ignore
      }
    }, opts.timeoutMs ?? 120_000)

    child.stdout?.on("data", (chunk) => {
      stdout += chunk.toString("utf8")
    })
    child.stderr?.on("data", (chunk) => {
      stderr += chunk.toString("utf8")
    })
    child.on("error", (err) => {
      spawnError = err.message
    })
    child.on("close", (code) => {
      clearTimeout(timer)
      resolve({
        exitCode: code ?? (spawnError ? 1 : 0),
        stdout,
        stderr,
        timedOut,
        spawnError,
        durationMs: Date.now() - startedAt
      })
    })
  })

const buildCommandForScenario = (scenarioPath, runner) => {
  if (runner && runner.trim().length > 0) {
    const parts = runner.trim().split(/\s+/)
    return { cmd: parts[0], args: [...parts.slice(1), scenarioPath] }
  }
  if (/\.(?:test|spec)\.[cm]?[jt]sx?$/i.test(scenarioPath)) {
    return { cmd: "pnpm", args: ["vitest", "run", scenarioPath] }
  }
  if (/\.ts$/i.test(scenarioPath)) {
    return { cmd: process.execPath, args: ["--experimental-strip-types", scenarioPath] }
  }
  return { cmd: process.execPath, args: [scenarioPath] }
}

const withDetachedWorktree = async (repo, sha, side, fn) => {
  const tmpParent = await fs.mkdtemp(path.join(os.tmpdir(), `oa-prove-${side}-`))
  const worktreeDir = path.join(tmpParent, `wt-${shortSha(sha)}`)
  try {
    await gitExec(repo, ["worktree", "add", "--quiet", "--detach", "--force", worktreeDir, sha])
    return await fn(worktreeDir)
  } finally {
    await gitExec(repo, ["worktree", "remove", "--force", worktreeDir]).catch(() => undefined)
    await gitExec(repo, ["worktree", "prune"]).catch(() => undefined)
    await fs.rm(tmpParent, { recursive: true, force: true }).catch(() => undefined)
  }
}

const runSide = async ({ side, rev, repo, scenarioPath, outDir, runner, installCmd, noInstall, timeoutMs }) => {
  let sha
  try {
    sha = await gitExec(repo, ["rev-parse", "--verify", `${rev}^{commit}`])
  } catch (err) {
    return classifyScenarioRun({
      sha: rev,
      rev,
      side,
      title: path.basename(scenarioPath),
      spawnError: `Invalid git revision "${rev}": ${err instanceof Error ? err.message : String(err)}`
    })
  }

  const sideOutDir = path.join(outDir, side)
  await fs.rm(sideOutDir, { recursive: true, force: true })
  await fs.mkdir(sideOutDir, { recursive: true })

  return await withDetachedWorktree(repo, sha, side, async (appDir) => {
    if (!noInstall && installCmd) {
      const parts = installCmd.trim().split(/\s+/)
      const installRes = await runProcess(parts[0], parts.slice(1), {
        cwd: appDir,
        env: process.env,
        timeoutMs
      })
      if (installRes.exitCode !== 0 || installRes.timedOut || installRes.spawnError) {
        return classifyScenarioRun({
          sha,
          rev,
          side,
          title: path.basename(scenarioPath),
          spawnError: `Install command failed on ${side}: ${installRes.stderr || installRes.stdout || installRes.spawnError}`
        })
      }
    }

    const { cmd, args } = buildCommandForScenario(scenarioPath, runner)
    const procRes = await runProcess(cmd, args, {
      cwd: repo,
      env: {
        ...process.env,
        OA_SCENARIO_APP_DIR: appDir,
        OA_SCENARIO_SIDE: side,
        OA_SCENARIO_SHA: sha,
        OA_SCENARIO_OUT_DIR: sideOutDir
      },
      timeoutMs
    })

    let report = undefined
    try {
      const rawReport = await fs.readFile(path.join(sideOutDir, "report.json"), "utf8")
      report = JSON.parse(rawReport)
    } catch {
      // plain script without report.json is fully supported
    }

    const captures = []
    try {
      const entries = await fs.readdir(sideOutDir)
      for (const entry of entries.sort()) {
        if (/\.png$/i.test(entry)) captures.push(path.join(sideOutDir, entry))
      }
    } catch {
      // ignore
    }

    const result = classifyScenarioRun({
      sha,
      rev,
      side,
      title: path.basename(scenarioPath),
      exitCode: procRes.exitCode,
      timedOut: procRes.timedOut,
      spawnError: procRes.spawnError,
      stdout: procRes.stdout,
      stderr: procRes.stderr,
      durationMs: procRes.durationMs,
      report,
      captures
    })

    await fs
      .writeFile(path.join(outDir, `${side}.json`), `${JSON.stringify(result, null, 2)}\n`, "utf8")
      .catch(() => undefined)
    return result
  })
}

export const proveScenario = async (options) => {
  const repo = path.resolve(options.repo ?? process.cwd())
  const scenarioPath = path.resolve(options.scenario)
  try {
    await fs.access(scenarioPath)
  } catch {
    throw new Error(`Scenario file not found: ${scenarioPath}`)
  }

  const outDir =
    options.outDir && options.outDir.length > 0
      ? path.resolve(options.outDir)
      : await fs.mkdtemp(path.join(os.tmpdir(), "oa-scenario-proof-"))
  await fs.mkdir(outDir, { recursive: true })

  const base = await runSide({
    side: "base",
    rev: options.base ?? "origin/main",
    repo,
    scenarioPath,
    outDir,
    runner: options.runner ?? "",
    installCmd: options.installCmd ?? "",
    noInstall: options.noInstall ?? true,
    timeoutMs: options.timeoutMs ?? 120_000
  })

  const head = await runSide({
    side: "head",
    rev: options.head ?? "HEAD",
    repo,
    scenarioPath,
    outDir,
    runner: options.runner ?? "",
    installCmd: options.installCmd ?? "",
    noInstall: options.noInstall ?? true,
    timeoutMs: options.timeoutMs ?? 120_000
  })

  const proof = buildScenarioProof(base, head, (capturePath) => path.relative(outDir, capturePath))
  await fs.writeFile(path.join(outDir, "proof.json"), `${JSON.stringify(proof, null, 2)}\n`, "utf8")
  await fs.writeFile(path.join(outDir, "proof.md"), proof.markdown, "utf8")

  return { proof, exitCode: proof.exitCode, outDir }
}

const HELP_TEXT = `Usage: pnpm scenarios:prove <scenario-script> [options]

Proves a bug fix by executing <scenario-script> against --base and --head in
isolated detached git worktrees. Exits 0 ONLY when the scenario fails via an
assertion on --base and passes on --head.

Options:
  --base <ref>         Base commit showing the bug (default: origin/main)
  --head <ref>         Head commit with the fix (default: HEAD)
  --repo <dir>         Git repository root (default: cwd)
  --out-dir <dir>      Directory to write proof.json and proof.md
  --runner <cmd>       Override runner command (default: node / vitest)
  --install-cmd <cmd>  Optional dependency install command inside worktrees
  --no-install         Skip dependency installation in worktrees (default)
  --timeout-ms <ms>    Per-side execution timeout in ms (default: 120000)
  --json               Print proof JSON to stdout instead of Markdown
  -h, --help           Show this help message

Exit Codes:
  0 = Proven (fails on base via assertion, passes on head)
  1 = Not proven (passes on base, still fails on head, or regresses)
  2 = App / setup error (invalid rev, install failed, timeout, no test ran)
  3 = Scenario error (script crashed before its assertion)
`

const isDirectCli =
  typeof process.argv[1] === "string" &&
  process.argv[1].length > 0 &&
  import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href

if (isDirectCli) {
  const opts = parseProveArgs(process.argv.slice(2))
  if (opts.help || !opts.scenario) {
    process.stdout.write(HELP_TEXT)
    process.exit(opts.help ? 0 : EXIT_APP_ERROR)
  }
  try {
    const { proof, exitCode } = await proveScenario(opts)
    process.stdout.write(opts.json ? `${JSON.stringify(proof, null, 2)}\n` : proof.markdown)
    process.exit(exitCode)
  } catch (err) {
    process.stderr.write(`scenarios:prove failed: ${err instanceof Error ? err.message : String(err)}\n`)
    process.exit(EXIT_APP_ERROR)
  }
}
