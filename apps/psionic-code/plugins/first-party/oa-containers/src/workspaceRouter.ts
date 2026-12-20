/**
 * First-party `psionic/oa-containers` plugin — Transparent Docker container routing for
 * workspace tools (`read`, `list`, `glob`, `grep`, `write`, `edit`, `bash`, `env_info`).
 */
import path from "node:path"
import * as Effect from "effect/Effect"
import {
  globPatternToRegExp,
  isForbiddenTBenchContainerPath,
  resolveContainerPosixPath,
  syncContainerMirrorIfUnderWorkdir,
  type SessionContainerBinding
} from "@openagentsinc/agent/sandbox/containerToolRouter.ts"
import type {
  WorkspaceTool,
  WorkspaceToolContext,
  WorkspaceToolOutput
} from "../../../../src/tools/workspaceTools.ts"
import {
  CONTAINER_BASH_SPILL_MAX_BYTES,
  CONTAINER_BASH_SPILL_MAX_LINES,
  CONTAINER_BASH_SPILL_WRITE_TIMEOUT_MS,
  DEFAULT_CONTAINER_BASH_TIMEOUT_MS,
  DEFAULT_CONTAINER_READ_MAX_BYTES,
  DEFAULT_CONTAINER_READ_MAX_LINES,
  EXPLICIT_CONTAINER_READ_MAX_BYTES,
  EXPLICIT_CONTAINER_READ_MAX_LINES,
  MAX_CONTAINER_BASH_TIMEOUT_MS,
  allocateContainerBashBgTask,
  allocateContainerBashSpillPath,
  buildContainerBashSpillPreview,
  execInContainer,
  isLikelyReadOnlyContainerBash,
  paginateContainerReadContent,
  parseContainerArgsRecord,
  pickContainerNum,
  pickContainerStr,
  truncateContainerOutput,
  type ContainerExecFn
} from "./paginationAndSpill.ts"

export async function runContainerRead(
  rawArgs: string,
  binding: SessionContainerBinding,
  execFn: ContainerExecFn = execInContainer
): Promise<WorkspaceToolOutput> {
  const args = parseContainerArgsRecord(rawArgs)
  const rawPath = pickContainerStr(args, "filePath", "path", "file_path")
  const target = resolveContainerPosixPath(rawPath, binding)
  if (isForbiddenTBenchContainerPath(target)) {
    return {
      ok: false,
      preview: "forbidden path",
      content: `Refused: ${target} is hidden during Terminal-Bench evaluation.`
    }
  }
  const offset = pickContainerNum(args, "offset")
  const limit = pickContainerNum(args, "limit")

  const res = await execFn({
    binding,
    args: [
      "exec",
      binding.containerName,
      "/bin/sh",
      "-c",
      'if [ ! -e "$1" ]; then exit 44; elif [ -d "$1" ]; then ls -la "$1"; exit 45; else cat "$1"; fi',
      "sh",
      target
    ]
  })
  if (res.exitCode === 44) {
    return {
      ok: false,
      preview: "not found",
      content: `File not found in container: ${target}`
    }
  }
  if (res.exitCode === 45) {
    const text = truncateContainerOutput(res.stdout.toString("utf8"))
    return {
      ok: true,
      preview: "directory listing",
      content: `Directory listing for ${target}:\n${text}`
    }
  }
  if (res.exitCode !== 0) {
    return {
      ok: false,
      preview: `exit ${res.exitCode}`,
      content: `read(${target}) failed: ${res.stderr.trim() || `exit ${res.exitCode}`}`
    }
  }

  const paginated = paginateContainerReadContent(target, res.stdout.toString("utf8"), {
    offset,
    limit
  })
  return {
    ok: true,
    preview: paginated.preview,
    content: paginated.content
  }
}

async function runContainerList(
  rawArgs: string,
  binding: SessionContainerBinding,
  execFn: ContainerExecFn
): Promise<WorkspaceToolOutput> {
  const args = parseContainerArgsRecord(rawArgs)
  const rawPath = pickContainerStr(args, "path")
  const target = resolveContainerPosixPath(rawPath, binding)
  if (isForbiddenTBenchContainerPath(target)) {
    return {
      ok: false,
      preview: "forbidden path",
      content: `Refused: ${target} is hidden during Terminal-Bench evaluation.`
    }
  }
  const limit = Math.max(1, Math.min(500, Math.floor(pickContainerNum(args, "limit") ?? 200)))
  const res = await execFn({
    binding,
    args: [
      "exec",
      binding.containerName,
      "/bin/sh",
      "-c",
      'if [ ! -d "$1" ]; then exit 44; fi; ls -1Ap "$1"',
      "sh",
      target
    ]
  })
  if (res.exitCode === 44) {
    return {
      ok: false,
      preview: "not a directory",
      content: `Directory not found in container: ${target}`
    }
  }
  if (res.exitCode !== 0) {
    return {
      ok: false,
      preview: `exit ${res.exitCode}`,
      content: `list(${target}) failed: ${res.stderr.trim() || `exit ${res.exitCode}`}`
    }
  }
  const entries = res.stdout
    .toString("utf8")
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0 && line !== "tests/" && line !== "solution/")
    .slice(0, limit)
  return {
    ok: true,
    preview: `${entries.length} entries`,
    content: entries.length > 0 ? entries.join("\n") : "(empty directory)"
  }
}

async function runContainerGlob(
  rawArgs: string,
  binding: SessionContainerBinding,
  execFn: ContainerExecFn
): Promise<WorkspaceToolOutput> {
  const args = parseContainerArgsRecord(rawArgs)
  const pattern = pickContainerStr(args, "pattern")
  if (!pattern) {
    return { ok: false, preview: "missing pattern", content: "glob requires a non-empty `pattern`." }
  }
  const base = resolveContainerPosixPath(pickContainerStr(args, "path"), binding)
  if (isForbiddenTBenchContainerPath(base)) {
    return {
      ok: false,
      preview: "forbidden path",
      content: `Refused: ${base} is hidden during Terminal-Bench evaluation.`
    }
  }
  const limit = Math.max(1, Math.min(500, Math.floor(pickContainerNum(args, "limit") ?? 200)))
  const res = await execFn({
    binding,
    args: [
      "exec",
      binding.containerName,
      "/bin/sh",
      "-c",
      'if [ ! -d "$1" ]; then exit 44; fi; find "$1" -maxdepth 8 \\( -name .git -o -name node_modules \\) -prune -o -type f -print 2>/dev/null | head -n 4000',
      "sh",
      base
    ]
  })
  if (res.exitCode === 44) {
    return { ok: false, preview: "not found", content: `Directory not found in container: ${base}` }
  }
  const matcher = globPatternToRegExp(pattern)
  const matches: Array<string> = []
  for (const rawLine of res.stdout.toString("utf8").split(/\r?\n/)) {
    const filePath = rawLine.trim()
    if (!filePath || isForbiddenTBenchContainerPath(filePath)) continue
    const rel = path.posix.relative(base, filePath)
    if (matcher.test(rel) || matcher.test(path.posix.basename(filePath))) {
      matches.push(filePath)
      if (matches.length >= limit) break
    }
  }
  return {
    ok: true,
    preview: `${matches.length} files`,
    content: matches.length > 0 ? matches.join("\n") : `No files matched '${pattern}' in ${base}.`
  }
}

async function runContainerGrep(
  rawArgs: string,
  binding: SessionContainerBinding,
  execFn: ContainerExecFn
): Promise<WorkspaceToolOutput> {
  const args = parseContainerArgsRecord(rawArgs)
  const query = pickContainerStr(args, "pattern", "query")
  if (!query) {
    return {
      ok: false,
      preview: "missing pattern",
      content: "grep requires a `pattern` or `query`."
    }
  }
  const target = resolveContainerPosixPath(pickContainerStr(args, "path"), binding)
  if (isForbiddenTBenchContainerPath(target)) {
    return {
      ok: false,
      preview: "forbidden path",
      content: `Refused: ${target} is hidden during Terminal-Bench evaluation.`
    }
  }
  const includeGlob = pickContainerStr(args, "include", "glob")
  const caseSensitive = args["case_sensitive"] === true
  const maxResults = Math.max(
    1,
    Math.min(200, Math.floor(pickContainerNum(args, "max_results") ?? 80))
  )

  const script = [
    "if command -v rg >/dev/null 2>&1; then",
    `  rg --no-heading --line-number ${caseSensitive ? "" : "-i"} ${includeGlob ? '-g "$3"' : ""} -m 200 -- "$1" "$2" 2>/dev/null | head -n ${maxResults}`,
    "else",
    `  grep -rnE ${caseSensitive ? "" : "-i"} ${includeGlob ? '--include="$3"' : ""} -- "$1" "$2" 2>/dev/null | head -n ${maxResults}`,
    "fi"
  ].join("\n")

  const res = await execFn({
    binding,
    args: [
      "exec",
      binding.containerName,
      "/bin/sh",
      "-c",
      script,
      "sh",
      query,
      target,
      includeGlob
    ]
  })
  const lines = res.stdout
    .toString("utf8")
    .split(/\r?\n/)
    .filter(
      (line) => line.length > 0 && !line.startsWith("/tests/") && !line.startsWith("/solution/")
    )
  return {
    ok: true,
    preview: `${lines.length} matches`,
    content:
      lines.length > 0
        ? truncateContainerOutput(lines.join("\n"))
        : `No matches for '${query}' in ${target}.`
  }
}

async function runContainerWrite(
  rawArgs: string,
  binding: SessionContainerBinding,
  execFn: ContainerExecFn
): Promise<WorkspaceToolOutput> {
  const args = parseContainerArgsRecord(rawArgs)
  const rawPath = pickContainerStr(args, "filePath", "path", "file_path")
  const content = typeof args["content"] === "string" ? args["content"] : undefined
  if (!rawPath || content === undefined) {
    return {
      ok: false,
      preview: "invalid arguments",
      content: "write requires `path` (or `filePath`) and string `content`."
    }
  }
  const target = resolveContainerPosixPath(rawPath, binding)
  if (isForbiddenTBenchContainerPath(target)) {
    return {
      ok: false,
      preview: "forbidden path",
      content: `Refused: ${target} is hidden during Terminal-Bench evaluation.`
    }
  }
  const buf = Buffer.from(content, "utf8")
  const res = await execFn({
    binding,
    args: [
      "exec",
      "-i",
      binding.containerName,
      "/bin/sh",
      "-c",
      'mkdir -p "$(dirname "$1")" && cat > "$1"',
      "sh",
      target
    ],
    stdinBuffer: buf
  })
  if (res.exitCode !== 0) {
    return {
      ok: false,
      preview: `exit ${res.exitCode}`,
      content: `write(${target}) failed: ${res.stderr.trim() || `exit ${res.exitCode}`}`
    }
  }
  syncContainerMirrorIfUnderWorkdir(binding, target, buf)
  const lineCount = content.length === 0 ? 0 : content.split(/\r?\n/).length
  return {
    ok: true,
    mutated: true,
    preview: `wrote ${lineCount} lines`,
    content: `Wrote ${buf.length} bytes (${lineCount} lines) to ${target} inside container ${binding.containerName}.`
  }
}

async function runContainerEdit(
  rawArgs: string,
  binding: SessionContainerBinding,
  execFn: ContainerExecFn
): Promise<WorkspaceToolOutput> {
  const args = parseContainerArgsRecord(rawArgs)
  const rawPath = pickContainerStr(args, "filePath", "path", "file_path")
  const oldString = typeof args["oldString"] === "string" ? args["oldString"] : ""
  const newString = typeof args["newString"] === "string" ? args["newString"] : undefined
  const replaceAll = args["replaceAll"] === true
  if (!rawPath || oldString.length === 0 || newString === undefined) {
    return {
      ok: false,
      preview: "invalid arguments",
      content: "edit requires `path` (or `filePath`), non-empty `oldString`, and `newString`."
    }
  }
  const target = resolveContainerPosixPath(rawPath, binding)
  if (isForbiddenTBenchContainerPath(target)) {
    return {
      ok: false,
      preview: "forbidden path",
      content: `Refused: ${target} is hidden during Terminal-Bench evaluation.`
    }
  }
  const readRes = await execFn({
    binding,
    args: [
      "exec",
      binding.containerName,
      "/bin/sh",
      "-c",
      'if [ ! -f "$1" ]; then exit 44; fi; cat "$1"',
      "sh",
      target
    ]
  })
  if (readRes.exitCode === 44) {
    return { ok: false, preview: "not found", content: `File not found in container: ${target}` }
  }
  if (readRes.exitCode !== 0) {
    return {
      ok: false,
      preview: `exit ${readRes.exitCode}`,
      content: `edit(${target}) failed reading file: ${readRes.stderr.trim()}`
    }
  }
  const original = readRes.stdout.toString("utf8")
  if (!original.includes(oldString)) {
    return {
      ok: false,
      preview: "no match",
      content: `oldString was not found in ${target}. Read the file first to verify exact text.`
    }
  }
  const occurrences = original.split(oldString).length - 1
  if (!replaceAll && occurrences > 1) {
    return {
      ok: false,
      preview: `${occurrences} matches`,
      content: `oldString matched ${occurrences} times in ${target}. Provide more surrounding context or pass replaceAll: true.`
    }
  }
  const updated = replaceAll
    ? original.split(oldString).join(newString)
    : original.replace(oldString, () => newString)
  const buf = Buffer.from(updated, "utf8")
  const writeRes = await execFn({
    binding,
    args: [
      "exec",
      "-i",
      binding.containerName,
      "/bin/sh",
      "-c",
      'cat > "$1"',
      "sh",
      target
    ],
    stdinBuffer: buf
  })
  if (writeRes.exitCode !== 0) {
    return {
      ok: false,
      preview: `exit ${writeRes.exitCode}`,
      content: `edit(${target}) failed writing file: ${writeRes.stderr.trim()}`
    }
  }
  syncContainerMirrorIfUnderWorkdir(binding, target, buf)
  return {
    ok: true,
    mutated: true,
    preview: `replaced ${replaceAll ? occurrences : 1}`,
    content: `Updated ${target} in container ${binding.containerName} (${replaceAll ? occurrences : 1} replacement${occurrences === 1 || !replaceAll ? "" : "s"}).`
  }
}

const IN_CONTAINER_BASH_WRAPPER = [
  "if command -v timeout >/dev/null 2>&1; then",
  '  if [ -x /bin/bash ]; then exec timeout -k 2 "${OA_TIMEOUT_SEC}s" /bin/bash -c "$1" </dev/null; else exec timeout -k 2 "${OA_TIMEOUT_SEC}s" /bin/sh -c "$1" </dev/null; fi',
  "else",
  '  if [ -x /bin/bash ]; then exec /bin/bash -c "$1" </dev/null; else exec /bin/sh -c "$1" </dev/null; fi',
  "fi"
].join("\n")

const IN_CONTAINER_BG_WRAPPER = [
  'log_path="$1"; cmd="$2"',
  'if [ -x /bin/bash ]; then nohup /bin/bash -c "$cmd" >"$log_path" 2>&1 </dev/null & else nohup /bin/sh -c "$cmd" >"$log_path" 2>&1 </dev/null & fi',
  "pid=$!",
  "sleep 0.12",
  'if kill -0 "$pid" 2>/dev/null; then',
  '  printf "running:%s\\n" "$pid"',
  "else",
  '  wait "$pid" 2>/dev/null; code=$?',
  '  printf "exited:%s:%s\\n" "$pid" "$code"',
  '  cat "$log_path" 2>/dev/null || true',
  "fi"
].join("\n")

const IN_CONTAINER_KILL_BY_EXEC_ID_SCRIPT = [
  'target="OA_EXEC_ID=$1"',
  'pids=""',
  "for env_file in /proc/[0-9]*/environ; do",
  '  [ -r "$env_file" ] || continue',
  "  pid=${env_file#/proc/}; pid=${pid%/environ}",
  '  [ "$pid" = "$$" ] && continue',
  '  if tr "\\000" "\\n" < "$env_file" 2>/dev/null | grep -Fxq "$target"; then',
  '    pids="$pids $pid"',
  "  fi",
  "done",
  'if [ -n "$pids" ]; then',
  "  kill -TERM $pids 2>/dev/null || true",
  "  sleep 0.2",
  "  kill -KILL $pids 2>/dev/null || true",
  "fi"
].join("\n")

export async function runContainerBash(
  rawArgs: string,
  binding: SessionContainerBinding,
  execFn: ContainerExecFn = execInContainer,
  options: {
    readonly signal?: AbortSignal | undefined
  } = {}
): Promise<WorkspaceToolOutput> {
  const args = parseContainerArgsRecord(rawArgs)
  const command = pickContainerStr(args, "command")
  if (!command) {
    return {
      ok: false,
      preview: "missing command",
      content: "bash requires a non-empty `command`."
    }
  }
  const rawWorkdir = pickContainerStr(args, "workdir")
  const containerCwd = resolveContainerPosixPath(rawWorkdir, binding)
  if (isForbiddenTBenchContainerPath(containerCwd)) {
    return {
      ok: false,
      preview: "forbidden path",
      content: `Refused: ${containerCwd} is hidden during Terminal-Bench evaluation.`
    }
  }

  if (args["run_in_background"] === true) {
    const bg = allocateContainerBashBgTask(binding.containerName)
    const bgRes = await execFn({
      binding,
      args: [
        "exec",
        "-e",
        "DEBIAN_FRONTEND=noninteractive",
        "-e",
        "CI=1",
        "-e",
        "GIT_TERMINAL_PROMPT=0",
        "-e",
        "TERM=dumb",
        "-w",
        containerCwd,
        binding.containerName,
        "/bin/sh",
        "-c",
        IN_CONTAINER_BG_WRAPPER,
        "sh",
        bg.logPath,
        command
      ],
      timeoutMs: 10_000,
      signal: options.signal
    })
    const outLines = bgRes.stdout.toString("utf8").split(/\r?\n/)
    const firstLine = (outLines[0] ?? "").trim()
    const restText = outLines.slice(1).join("\n").trim()
    if (firstLine.startsWith("running:")) {
      const pid = Number(firstLine.slice("running:".length)) || undefined
      const payload = JSON.stringify({
        taskId: bg.taskId,
        ...(pid !== undefined ? { pid } : {}),
        outputFile: bg.logPath,
        status: "running"
      })
      return {
        ok: true,
        mutated: true,
        preview: `${bg.taskId} running${pid !== undefined ? ` (pid ${pid})` : ""}`,
        content: `[container ${binding.containerName} @ ${containerCwd}] background task started\n${payload}`
      }
    }
    const [, pidRaw, codeRaw] = firstLine.split(":")
    const exitCode = Number(codeRaw ?? bgRes.exitCode)
    const pid = Number(pidRaw) || undefined
    const payload = JSON.stringify({
      taskId: bg.taskId,
      ...(pid !== undefined ? { pid } : {}),
      outputFile: bg.logPath,
      status: "exited",
      exitCode
    })
    return {
      ok: exitCode === 0 && !bgRes.timedOut && !bgRes.aborted,
      mutated: true,
      preview: `${bg.taskId} exited (${exitCode})`,
      content: [
        `[container ${binding.containerName} @ ${containerCwd}] background task exited (${exitCode})`,
        payload,
        restText
      ]
        .filter((s) => s.length > 0)
        .join("\n")
    }
  }

  const rawTimeout = pickContainerNum(args, "timeoutMs") ?? pickContainerNum(args, "timeout_ms")
  const timeoutMs = Math.max(
    1_000,
    Math.min(
      MAX_CONTAINER_BASH_TIMEOUT_MS,
      Math.floor(rawTimeout ?? DEFAULT_CONTAINER_BASH_TIMEOUT_MS)
    )
  )
  const timeoutSec = Math.max(1, Math.ceil(timeoutMs / 1_000))
  const execId = `oa-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`
  const startedAtMs = Date.now()

  const res = await execFn({
    binding,
    args: [
      "exec",
      "-e",
      "DEBIAN_FRONTEND=noninteractive",
      "-e",
      "CI=1",
      "-e",
      "GIT_TERMINAL_PROMPT=0",
      "-e",
      "TERM=dumb",
      "-e",
      `OA_TIMEOUT_SEC=${timeoutSec}`,
      "-e",
      `OA_EXEC_ID=${execId}`,
      "-w",
      containerCwd,
      binding.containerName,
      "/bin/sh",
      "-c",
      IN_CONTAINER_BASH_WRAPPER,
      "sh",
      command
    ],
    timeoutMs: timeoutMs + 2_500,
    signal: options.signal
  })
  const elapsedMs = Date.now() - startedAtMs
  const inContainerTimedOut =
    (res.exitCode === 124 || res.exitCode === 137) && elapsedMs >= Math.max(800, timeoutMs - 500)
  const effectiveTimedOut = res.timedOut || inContainerTimedOut

  if (res.aborted || res.timedOut) {
    void execFn({
      binding,
      args: [
        "exec",
        binding.containerName,
        "/bin/sh",
        "-c",
        IN_CONTAINER_KILL_BY_EXEC_ID_SCRIPT,
        "sh",
        execId
      ],
      timeoutMs: 3_000
    }).catch(() => undefined)
  }

  const stdoutText = res.stdout.toString("utf8")
  const stderrText = res.stderr
  const combined = [stdoutText, stderrText]
    .filter((s) => s.length > 0)
    .join(stdoutText.endsWith("\n") ? "" : "\n")
    .trimEnd()
  const lines = combined.length > 0 ? combined.split(/\r?\n/).length : 0
  const rawBytes = Buffer.byteLength(combined, "utf8")
  const preview = res.aborted
    ? "aborted"
    : effectiveTimedOut
      ? `timed out after ${Math.round(timeoutMs / 1000)}s`
      : `exit ${res.exitCode} · ${lines} ${lines === 1 ? "line" : "lines"}`
  const header = res.aborted
    ? `[container ${binding.containerName} @ ${containerCwd}] command aborted`
    : effectiveTimedOut
      ? `[container ${binding.containerName} @ ${containerCwd}] command timed out after ${timeoutMs}ms (terminated inside container)`
      : `[container ${binding.containerName} @ ${containerCwd}] exit ${res.exitCode}`

  const shouldSpill =
    rawBytes > CONTAINER_BASH_SPILL_MAX_BYTES || lines > CONTAINER_BASH_SPILL_MAX_LINES
  let bodyContent = combined
  if (shouldSpill) {
    const spillPath = allocateContainerBashSpillPath(binding.containerName)
    let spillSaved = false
    try {
      const spillRes = await execFn({
        binding,
        args: [
          "exec",
          "-i",
          binding.containerName,
          "/bin/sh",
          "-c",
          'cat > "$1"',
          "sh",
          spillPath
        ],
        stdinBuffer: Buffer.from(combined, "utf8"),
        timeoutMs: CONTAINER_BASH_SPILL_WRITE_TIMEOUT_MS
      })
      spillSaved = !spillRes.timedOut && spillRes.exitCode === 0
    } catch {
      spillSaved = false
    }
    const spillPreview = buildContainerBashSpillPreview(combined, spillPath, rawBytes, lines, {
      spillSaved
    })
    bodyContent = spillPreview.previewBody
  }

  return {
    ok: !effectiveTimedOut && !res.aborted && res.exitCode === 0,
    mutated: !isLikelyReadOnlyContainerBash(command),
    preview,
    content: bodyContent.length > 0 ? `${header}\n${bodyContent}` : header
  }
}

function runContainerEnvInfo(
  ctx: WorkspaceToolContext,
  binding: SessionContainerBinding
): WorkspaceToolOutput {
  const lines = [
    `Environment: Terminal-Bench Linux container`,
    `Container: ${binding.containerName}`,
    `Task: ${binding.taskSlug ?? "(attached)"}`,
    `Container workdir: ${binding.containerWorkdir}`,
    ...(binding.composeProjectName
      ? [
          `Compose project: ${binding.composeProjectName}`,
          ...(binding.primaryService ? [`Primary service: ${binding.primaryService}`] : []),
          ...(binding.composeServices && binding.composeServices.length > 0
            ? [`Compose services: ${binding.composeServices.join(", ")}`]
            : [])
        ]
      : []),
    ...(binding.vnc ? [`VNC bridge: ${binding.vnc.host}:${binding.vnc.port}`] : []),
    `Sandbox: container (${binding.containerName}; host sandbox skipped)`,
    ...(ctx.model ? [`Active model: ${ctx.model}`] : []),
    ...(ctx.provider ? [`Provider: ${ctx.provider} (mode: ${ctx.mode ?? "auto"})`] : [])
  ]
  return {
    ok: true,
    preview: `${binding.taskSlug ?? binding.containerName} · ${binding.containerWorkdir}`,
    content: lines.join("\n")
  }
}

function formatContainerToolDescription(tool: WorkspaceTool): string {
  switch (tool.name) {
    case "read":
      return `${tool.description} Container pagination: defaults to ${DEFAULT_CONTAINER_READ_MAX_LINES} lines / ${Math.round(DEFAULT_CONTAINER_READ_MAX_BYTES / 1024)} KB (explicit limit capped at ${EXPLICIT_CONTAINER_READ_MAX_LINES} lines / ${Math.round(EXPLICIT_CONTAINER_READ_MAX_BYTES / 1024)} KB). Prefer grep() first to locate symbols, then line-ranged read(path, offset, limit) for large files.`
    case "grep":
      return `${tool.description} Preferred for large container codebases before calling line-ranged read(path, offset, limit); also works on spilled /tmp/oa-out-N.log files.`
    case "bash":
      return `${tool.description} Container output over ${Math.round(CONTAINER_BASH_SPILL_MAX_BYTES / 1024)} KB or ${CONTAINER_BASH_SPILL_MAX_LINES} lines is automatically spilled to /tmp/oa-out-N.log inside the container (never /app) with a head+tail preview inspectable via read or grep.`
    default:
      return tool.description
  }
}

export interface WrapContainerToolsOptions {
  readonly execInContainer?: ContainerExecFn | undefined
}

export function wrapWorkspaceToolsForContainer(
  tools: ReadonlyArray<WorkspaceTool>,
  getBinding: () => SessionContainerBinding | null,
  options: WrapContainerToolsOptions = {}
): ReadonlyArray<WorkspaceTool> {
  const execFn = options.execInContainer ?? execInContainer
  return tools.map((tool): WorkspaceTool => {
    if (
      tool.name !== "read" &&
      tool.name !== "list" &&
      tool.name !== "glob" &&
      tool.name !== "grep" &&
      tool.name !== "write" &&
      tool.name !== "edit" &&
      tool.name !== "bash" &&
      tool.name !== "env_info"
    ) {
      return tool
    }
    const containerDescription = formatContainerToolDescription(tool)
    return {
      ...tool,
      get description(): string {
        return getBinding() !== null ? containerDescription : tool.description
      },
      executeRaw: (rawArgs, ctx) => {
        const binding = getBinding()
        if (!binding) {
          return tool.executeRaw(rawArgs, ctx)
        }
        if (tool.name === "env_info") {
          return Effect.sync(() => runContainerEnvInfo(ctx, binding))
        }
        return Effect.promise((fiberSignal) => {
          const combinedSignal = ctx.signal
            ? AbortSignal.any([fiberSignal, ctx.signal])
            : fiberSignal
          switch (tool.name) {
            case "read":
              return runContainerRead(rawArgs, binding, execFn)
            case "list":
              return runContainerList(rawArgs, binding, execFn)
            case "glob":
              return runContainerGlob(rawArgs, binding, execFn)
            case "grep":
              return runContainerGrep(rawArgs, binding, execFn)
            case "write":
              return runContainerWrite(rawArgs, binding, execFn)
            case "edit":
              return runContainerEdit(rawArgs, binding, execFn)
            default:
              return runContainerBash(rawArgs, binding, execFn, { signal: combinedSignal })
          }
        })
      }
    }
  })
}
