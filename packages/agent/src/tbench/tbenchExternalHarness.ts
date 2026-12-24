// Firm reason: 6 (Approved packages/agent TypeScript module — External CLI harness container bridge for /tbench & batch runner).
import { execFileSync, spawn } from "node:child_process"
import crypto from "node:crypto"
import fs from "node:fs"
import fsp from "node:fs/promises"
import http from "node:http"
import os from "node:os"
import path from "node:path"
import { buildDockerEnv } from "./tbenchCommandAndDockerEnv.ts"
import type { TBenchActiveContainerSession } from "./tbenchTypes.ts"

export type ExternalTBenchCliHarnessId = "agy" | "claude" | "codex" | "opencode"

export interface ExternalTBenchCliHarnessOptions {
  readonly harness: ExternalTBenchCliHarnessId
  readonly session: TBenchActiveContainerSession
  readonly model?: string | undefined
  readonly effort?: string | undefined
  readonly timeoutSec?: number | undefined
  readonly traceDir?: string | undefined
  readonly signal?: AbortSignal | undefined
  readonly onToolCall?:
    | ((info: { readonly index: number; readonly name: string; readonly summary: string }) => void)
    | undefined
  readonly onToolResult?:
    | ((info: {
        readonly name: string
        readonly ok: boolean
        readonly durationMs: number
        readonly preview: string
      }) => void)
    | undefined
}

export interface ExternalTBenchCliHarnessResult {
  readonly ok: boolean
  readonly timedOut: boolean
  readonly exitCode: number
  readonly harness: ExternalTBenchCliHarnessId
  readonly harnessVersion: string
  readonly model: string
  readonly tAgentSec: number
  readonly turns: number
  readonly toolCalls: number
  readonly tboxCommands: number
  readonly hostToolMisuseCount: number
  readonly promptTokens: number
  readonly cachedPromptTokens: number
  readonly cacheWritePromptTokens: number
  readonly uncachedPromptTokens: number
  readonly decodeTokens: number
  readonly thinkingTokens: number
  readonly reportedApiCostUsd?: number | undefined
  readonly stopReason?: string | undefined
  readonly finalResponse: string
  readonly error?: string | undefined
}

const STRIPPED_EXTERNAL_CLI_ENV_KEYS = new Set([
  "GEMINI_API_KEY",
  "GOOGLE_API_KEY",
  "GOOGLE_GEMINI_BASE_URL",
  "GOOGLE_GENAI_USE_VERTEXAI",
  "GOOGLE_APPLICATION_CREDENTIALS",
  "GOOGLE_CLOUD_PROJECT",
  "GOOGLE_CLOUD_QUOTA_PROJECT",
  "GOOGLE_CLOUD_LOCATION",
  "AGY_ADC_AUTH",
  "AGY_LLM_GATEWAY_URL",
  "AGY_LLM_GATEWAY_PROXY_URL",
  "AGY_LLM_GATEWAY_MODELS",
  "ANTIGRAVITY_LS_ADDRESS",
  "ANTIGRAVITY_CSRF_TOKEN",
  "ANTIGRAVITY_CONVERSATION_ID",
  "ANTIGRAVITY_PROJECT_ID",
  "CLAUDECODE",
  "CLAUDE_CODE_ENTRYPOINT",
  "CLAUDE_CODE_SSE_PORT"
])

const FORBIDDEN_ANTHROPIC_RE = /\b(?:anthropic|claude)\b/i

export const assertAllowedExternalTBenchHarness = (harness: string, model?: string): void => {
  if (harness !== "claude" && (FORBIDDEN_ANTHROPIC_RE.test(harness) || (model && FORBIDDEN_ANTHROPIC_RE.test(model)))) {
    throw new Error(
      `Refused forbidden model/harness '${model ? `${harness}:${model}` : harness}' unless running isolated '--harness claude' container evaluation.`
    )
  }
}

const isExecutable = (filePath: string): boolean => {
  try {
    const st = fs.statSync(filePath)
    if (!st.isFile()) return false
    fs.accessSync(filePath, fs.constants.X_OK)
    return true
  } catch {
    return false
  }
}

export const resolveExternalCliBinary = (harness: ExternalTBenchCliHarnessId): string => {
  const home = os.homedir()
  const candidatesByHarness: Record<ExternalTBenchCliHarnessId, ReadonlyArray<string>> = {
    agy: [
      process.env["PSIONIC_AGY_BINARY"] ?? "",
      path.join(home, ".local", "bin", "agy"),
      "/opt/homebrew/bin/agy",
      "/usr/local/bin/agy"
    ],
    claude: [
      process.env["PSIONIC_CLAUDE_BINARY"] ?? "",
      path.join(home, ".local", "bin", "claude"),
      path.join(home, ".claude", "local", "claude"),
      "/opt/homebrew/bin/claude",
      "/usr/local/bin/claude"
    ],
    codex: [
      process.env["PSIONIC_CODEX_BINARY"] ?? "",
      "/opt/homebrew/bin/codex",
      "/usr/local/bin/codex"
    ],
    opencode: [
      process.env["PSIONIC_OPENCODE_BINARY"] ?? "",
      path.join(home, ".opencode", "bin", "opencode"),
      path.join(home, ".local", "bin", "opencode"),
      "/opt/homebrew/bin/opencode",
      "/usr/local/bin/opencode"
    ]
  }

  for (const c of candidatesByHarness[harness]) {
    if (c && isExecutable(c)) return c
  }

  const binNames = harness === "agy" ? ["agy"] : [harness]
  for (const dir of (process.env["PATH"] ?? "").split(path.delimiter)) {
    if (!dir) continue
    for (const name of binNames) {
      const full = path.join(dir, name)
      if (isExecutable(full)) return full
    }
  }

  throw new Error(`External CLI harness binary '${harness}' was not found on PATH.`)
}

export const detectExternalCliVersion = (binPath: string): string => {
  try {
    const env = buildSanitizedExternalCliEnv()
    const out = execFileSync(binPath, ["--version"], {
      env,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      timeout: 5_000
    })
    const m = out.match(/\b(\d+\.\d+\.\d+(?:-[A-Za-z0-9._-]+)?)\b/)
    return m?.[1] ?? (out.trim().split(/\r?\n/)[0]?.trim() || "unknown")
  } catch {
    return "unknown"
  }
}

const buildSanitizedExternalCliEnv = (): NodeJS.ProcessEnv => {
  const out: NodeJS.ProcessEnv = {}
  for (const [k, v] of Object.entries(process.env)) {
    if (v === undefined) continue
    if (STRIPPED_EXTERNAL_CLI_ENV_KEYS.has(k)) continue
    out[k] = v
  }
  out["SSH_CONNECTION"] = "1"
  out["AGY_CLI_DISABLE_AUTO_UPDATE"] = "true"
  out["GIT_TERMINAL_PROMPT"] = "0"
  out["CI"] = "1"
  return out
}

const CONTAINER_EXEC_WRAPPER_SH = [
  'out=$(mktemp /tmp/.tbox.XXXXXX)',
  'if [ -x /bin/bash ]; then',
  '  /bin/bash -lc "$1" >"$out" 2>&1 </dev/null',
  'else',
  '  /bin/sh -c "$1" >"$out" 2>&1 </dev/null',
  'fi',
  'rc=$?',
  'sz=$(wc -c < "$out" 2>/dev/null | tr -d " ")',
  'if [ -n "$sz" ] && [ "$sz" -gt 49152 ]; then',
  '  spill="/tmp/tbox-spill-$$.log"',
  '  cp "$out" "$spill" 2>/dev/null || true',
  '  head -c 20480 "$out"',
  '  printf "\\n... [tbox output truncated (%s bytes total; full log saved inside container at %s)] ...\\n" "$sz" "$spill"',
  '  tail -c 24576 "$out"',
  'else',
  '  cat "$out"',
  'fi',
  'rm -f "$out"',
  'exit $rc'
].join("\n")

interface ExecBridgeResponse {
  readonly exitCode: number
  readonly timedOut: boolean
  readonly output: string
}

const execCommandInTBenchContainer = (options: {
  readonly session: TBenchActiveContainerSession
  readonly command: string
  readonly timeoutMs: number
  readonly signal?: AbortSignal | undefined
}): Promise<ExecBridgeResponse> =>
  new Promise((resolve) => {
    const { session, command, timeoutMs, signal } = options
    if (signal?.aborted) {
      resolve({ exitCode: 130, timedOut: false, output: "[tbox] Trial aborted.\n" })
      return
    }
    const env = buildDockerEnv(session.runtime.dockerHost)
    const args = [
      "exec",
      "-i",
      "-w",
      session.containerWorkdir || "/app",
      "-e",
      "DEBIAN_FRONTEND=noninteractive",
      "-e",
      "CI=1",
      "-e",
      "GIT_TERMINAL_PROMPT=0",
      session.containerName,
      "/bin/sh",
      "-c",
      CONTAINER_EXEC_WRAPPER_SH,
      "sh",
      command
    ]

    let settled = false
    let timedOut = false
    const chunks: Array<Buffer> = []

    const child = spawn(session.runtime.dockerBin, args, {
      env,
      stdio: ["ignore", "pipe", "pipe"]
    })

    const killChild = (): void => {
      try {
        child.kill("SIGTERM")
      } catch {
        // ignore
      }
      setTimeout(() => {
        try {
          child.kill("SIGKILL")
        } catch {
          // ignore
        }
      }, 1_000).unref?.()
    }

    const onAbort = (): void => {
      if (settled) return
      killChild()
    }
    signal?.addEventListener("abort", onAbort, { once: true })

    const timer = setTimeout(() => {
      timedOut = true
      killChild()
    }, Math.max(1_000, timeoutMs))
    timer.unref?.()

    child.stdout?.on("data", (d: Buffer) => chunks.push(d))
    child.stderr?.on("data", (d: Buffer) => chunks.push(d))

    const finish = (code: number): void => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      signal?.removeEventListener("abort", onAbort)
      let output = Buffer.concat(chunks).toString("utf8")
      if (timedOut) {
        output += `\n[tbox] Command timed out after ${Math.round(timeoutMs / 1000)}s. If starting a background daemon/server, launch it in the background with '&' so the shell exits promptly.\n`
      }
      resolve({
        exitCode: timedOut ? 124 : code,
        timedOut,
        output
      })
    }

    child.on("error", (err) => {
      chunks.push(Buffer.from(`\n[tbox spawn error] ${err.message}\n`, "utf8"))
      finish(127)
    })
    child.on("close", (code) => finish(typeof code === "number" ? code : 1))
  })

const buildTboxClientScript = (port: number, token: string): string =>
  [
    "#!/usr/bin/env python3",
    "import json, os, shlex, sys, urllib.request, urllib.error",
    "args = sys.argv[1:]",
    "if not args:",
    "    cmd = sys.stdin.read()",
    "elif len(args) == 1:",
    "    cmd = args[0]",
    "elif len(args) == 2 and args[0] in ('-c', '--cmd'):",
    "    cmd = args[1]",
    "else:",
    "    cmd = ' '.join(shlex.quote(a) for a in args)",
    "if not cmd.strip():",
    "    sys.exit(0)",
    "timeout_sec = int(os.environ.get('TBOX_TIMEOUT', '180') or '180')",
    "payload = json.dumps({'command': cmd, 'timeoutSec': timeout_sec}).encode('utf-8')",
    `req = urllib.request.Request('http://127.0.0.1:${port}/exec', data=payload, headers={'Content-Type': 'application/json', 'X-Tbox-Token': '${token}'}, method='POST')`,
    "try:",
    "    with urllib.request.urlopen(req, timeout=max(5, timeout_sec + 15)) as resp:",
    "        body = json.loads(resp.read().decode('utf-8'))",
    "        out = body.get('output', '')",
    "        if out:",
    "            sys.stdout.write(out)",
    "            if not out.endswith('\\n'):",
    "                sys.stdout.write('\\n')",
    "        sys.exit(int(body.get('exitCode', 0)))",
    "except Exception as exc:",
    "    sys.stderr.write(f'[tbox error] {exc}\\n')",
    "    sys.exit(125)"
  ].join("\n") + "\n"

export const buildExternalCliTBenchPrompt = (
  session: TBenchActiveContainerSession,
  timeoutSec: number
): string => {
  const wd = session.containerWorkdir || "/app"
  return [
    "[Terminal-Bench Isolated Linux Container Bridge]",
    `- Task: \`${session.task.name}\` (${session.task.suiteLabel} · ${session.task.category} · ${session.task.difficulty})`,
    `- Container working directory: \`${wd}\``,
    `- Trial wall-clock budget: ${timeoutSec}s`,
    "- IMPORTANT: Your current host working directory is an empty macOS bridge folder containing ONLY `./tbox`. The Linux container filesystem (`/app`, `/etc`, `/var`, `/usr`) is NOT mounted on the host.",
    "- Execute ALL container commands, file reads, file writes/edits, searches, builds, and verifications through shell/command execution using `./tbox`:",
    "  - Single command: `./tbox 'ls -la /app'`",
    "  - Multi-line script / heredoc: `./tbox <<'EOF'\\nset -euo pipefail\\n...\\nEOF`",
    "  - Long builds (up to 300s): `TBOX_TIMEOUT=240 ./tbox 'make -j4'`",
    "  - Background daemons/servers (e.g. `nginx`, `pypiserver`, background workers): start them in the background (`&` or `service ... start`) and verify they are listening in a follow-up `./tbox` call.",
    "- Do NOT use host-local file read/edit/search tools (`view_file`, `write_to_file`, `replace_file_content`, `list_dir`, `grep_search`) — they operate on the empty macOS bridge directory, not `/app` inside the Linux container.",
    "- Official verifier tests are NOT mounted inside this container. Verify every requirement in the task instruction end-to-end inside `/app` (cleaning up any temporary smoke files you create) before finishing.",
    "",
    "Task Instruction:",
    session.task.instruction
  ].join("\n")
}

export const runTBenchExternalCliHarness = async (
  options: ExternalTBenchCliHarnessOptions
): Promise<ExternalTBenchCliHarnessResult> => {
  const { harness, session } = options
  const defaultModelByHarness: Record<ExternalTBenchCliHarnessId, string> = {
    agy: "gemini-helium-high",
    claude: "anthropic/claude-opus-5.6",
    codex: "gpt-6.3-astra",
    opencode: "openagents/pq4a"
  }
  const effectiveModel = options.model?.trim() || defaultModelByHarness[harness]
  assertAllowedExternalTBenchHarness(harness, effectiveModel)

  const binPath = resolveExternalCliBinary(harness)
  const harnessVersion = detectExternalCliVersion(binPath)
  const timeoutSec = Math.max(30, Math.round(options.timeoutSec ?? 420))
  const startedAtMs = Date.now()
  const deadlineMs = startedAtMs + timeoutSec * 1000

  const baseTrialDir =
    session.trialDir ?? path.join(os.tmpdir(), `oa-tbench-ext-${session.containerName}`)
  const bridgeDir = path.join(baseTrialDir, "ext-bridge")
  await fsp.mkdir(bridgeDir, { recursive: true })
  const traceDir = options.traceDir?.trim() || undefined
  if (traceDir) {
    await fsp.mkdir(traceDir, { recursive: true })
  }
  const eventsTracePath = traceDir ? path.join(traceDir, "events.jsonl") : undefined
  const tboxTracePath = traceDir ? path.join(traceDir, "tbox-commands.jsonl") : undefined

  const bridgeToken = crypto.randomBytes(24).toString("hex")
  let tboxCommands = 0

  const server = http.createServer((req, res) => {
    if (req.method !== "POST" || req.url !== "/exec") {
      res.writeHead(404).end()
      return
    }
    if (req.headers["x-tbox-token"] !== bridgeToken) {
      res.writeHead(403).end()
      return
    }
    const bodyChunks: Array<Buffer> = []
    req.on("data", (c: Buffer) => bodyChunks.push(c))
    req.on("end", () => {
      void (async () => {
        try {
          const parsed = JSON.parse(Buffer.concat(bodyChunks).toString("utf8")) as {
            readonly command?: unknown
            readonly timeoutSec?: unknown
          }
          const cmd = typeof parsed.command === "string" ? parsed.command : ""
          const reqTimeoutSec =
            typeof parsed.timeoutSec === "number" && Number.isFinite(parsed.timeoutSec)
              ? Math.max(5, Math.min(300, Math.round(parsed.timeoutSec)))
              : 180
          const remainingMs = Math.max(2_000, deadlineMs - Date.now())
          const effectiveCmdTimeoutMs = Math.min(reqTimeoutSec * 1000, remainingMs)
          tboxCommands += 1
          const cmdIndex = tboxCommands
          const cmdStartMs = Date.now()
          const execRes = await execCommandInTBenchContainer({
            session,
            command: cmd,
            timeoutMs: effectiveCmdTimeoutMs,
            signal: options.signal
          })
          if (tboxTracePath) {
            const traceRow = JSON.stringify({
              index: cmdIndex,
              ts: new Date(cmdStartMs).toISOString(),
              elapsedSec: Number(((cmdStartMs - startedAtMs) / 1000).toFixed(3)),
              durationMs: Date.now() - cmdStartMs,
              command: cmd,
              exitCode: execRes.exitCode,
              timedOut: execRes.timedOut,
              outputBytes: Buffer.byteLength(execRes.output, "utf8"),
              outputPreview: execRes.output.slice(0, 4000)
            })
            await fsp.appendFile(tboxTracePath, `${traceRow}\n`, "utf8").catch(() => {})
          }
          res.writeHead(200, { "Content-Type": "application/json" })
          res.end(JSON.stringify(execRes))
        } catch (err) {
          res.writeHead(500, { "Content-Type": "application/json" })
          res.end(
            JSON.stringify({
              exitCode: 125,
              timedOut: false,
              output: `[tbox bridge error] ${err instanceof Error ? err.message : String(err)}\n`
            })
          )
        }
      })()
    })
  })

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject)
    server.listen(0, "127.0.0.1", () => resolve())
  })

  const address = server.address()
  const port = typeof address === "object" && address ? address.port : 0
  const tboxPath = path.join(bridgeDir, "tbox")
  await fsp.writeFile(tboxPath, buildTboxClientScript(port, bridgeToken), {
    encoding: "utf8",
    mode: 0o755
  })
  await fsp.chmod(tboxPath, 0o755)

  const prompt = buildExternalCliTBenchPrompt(session, timeoutSec)
  const env = buildSanitizedExternalCliEnv()
  if (harness === "claude") {
    const isolatedClaudeHome = path.join(baseTrialDir, "ext-claude-home")
    await fsp.mkdir(isolatedClaudeHome, { recursive: true })
    env["HOME"] = isolatedClaudeHome
    const gatewayKey =
      process.env["AI_GATEWAY_API_KEY"]?.trim() ||
      process.env["VERCEL_AI_GATEWAY_API_KEY"]?.trim() ||
      process.env["ANTHROPIC_AUTH_TOKEN"]?.trim() ||
      ""
    if (gatewayKey) {
      env["ANTHROPIC_BASE_URL"] =
        process.env["ANTHROPIC_BASE_URL"]?.trim() || "https://ai-gateway.vercel.sh"
      env["ANTHROPIC_AUTH_TOKEN"] = gatewayKey
      env["ANTHROPIC_API_KEY"] = ""
    }
  } else if (harness === "codex" && !env["CODEX_HOME"]?.trim()) {
    const codexHomeDir = path.join(baseTrialDir, "codex-home")
    await fsp.mkdir(codexHomeDir, { recursive: true, mode: 0o700 })
    const customBaseUrl = (env["CODEX_BASE_URL"] ?? env["OPENAI_BASE_URL"] ?? "").trim()
    if (customBaseUrl) {
      const envKeyName =
        env["AI_GATEWAY_API_KEY"]?.trim() &&
        !env["CODEX_API_KEY"]?.trim() &&
        (!env["OPENAI_API_KEY"]?.trim() || customBaseUrl.includes("ai-gateway.vercel.sh"))
          ? "AI_GATEWAY_API_KEY"
          : env["CODEX_API_KEY"]?.trim()
            ? "CODEX_API_KEY"
            : "OPENAI_API_KEY"
      const tomlEscapedUrl = customBaseUrl.replace(/\\/g, "\\\\").replace(/"/g, '\\"')
      const configToml = [
        'model_provider = "custom_responses"',
        "",
        "[model_providers.custom_responses]",
        'name = "OpenAI Responses Compatible"',
        `base_url = "${tomlEscapedUrl}"`,
        `env_key = "${envKeyName}"`,
        'wire_api = "responses"',
        ""
      ].join("\n")
      await fsp.writeFile(path.join(codexHomeDir, "config.toml"), configToml, {
        encoding: "utf8",
        mode: 0o600
      })
    } else {
      const defaultAuthPath = path.join(os.homedir(), ".codex", "auth.json")
      if (fs.existsSync(defaultAuthPath)) {
        await fsp.copyFile(defaultAuthPath, path.join(codexHomeDir, "auth.json"))
        await fsp.chmod(path.join(codexHomeDir, "auth.json"), 0o600).catch(() => {})
      }
    }
    env["CODEX_HOME"] = codexHomeDir
  }

  const cliArgs: Array<string> =
    harness === "agy"
      ? [
          "-p",
          prompt,
          "--model",
          effectiveModel,
          ...(options.effort ? ["--effort", options.effort] : []),
          "--output-format",
          "stream-json",
          "--no-server",
          "--disable-slash-commands",
          "--dangerously-skip-permissions",
          "--print-timeout",
          `${Math.max(20, timeoutSec - 5)}s`
        ]
      : harness === "claude"
        ? [
            "-p",
            prompt,
            "--model",
            effectiveModel,
            "--effort",
            options.effort || "high",
            "--setting-sources",
            "",
            "--disable-slash-commands",
            "--no-session-persistence",
            "--exclude-dynamic-system-prompt-sections",
            "--output-format",
            "stream-json",
            "--verbose",
            "--dangerously-skip-permissions"
          ]
        : harness === "codex"
          ? [
              "--no-daemon",
              "exec",
              "--json",
              "--ephemeral",
              "--ignore-rules",
              "--no-read-memories",
              "--dangerously-bypass-approvals-and-sandbox",
              "--skip-git-repo-check",
              "-C",
              bridgeDir,
              "-m",
              effectiveModel,
              ...(options.effort ? ["--effort", options.effort] : []),
              prompt
            ]
          : [
            "run",
            "--format",
            "json",
            "--auto",
            "--dir",
            bridgeDir,
            "-m",
            effectiveModel,
            ...(options.effort ? ["--variant", options.effort] : []),
            prompt
          ]

  let turns = 0
  let toolCalls = 0
  let hostToolMisuseCount = 0
  let stepUncachedInput = 0
  let stepCachedInput = 0
  let stepCacheWriteInput = 0
  let stepOutput = 0
  let stepThinking = 0
  let resultUncachedInput: number | null = null
  let resultCachedInput: number | null = null
  let resultCacheWriteInput: number | null = null
  let resultOutput: number | null = null
  let resultThinking: number | null = null
  let reportedApiCostUsd: number | undefined
  let stopReason: string | undefined
  let finalResponse = ""
  let stderrTail = ""
  let timedOut = false
  let codexAssistantSteps = 0
  let codexActiveToolCalls = 0
  let codexNeedAssistantStep = true
  let codexSawToolCallItems = false
  let codexTurnCompletedCount = 0
  let codexTurnFailedError = ""
  const codexCmdStartMs = new Map<string, number>()

  const parseJsonLine = (line: string): void => {
    const trimmed = line.trim()
    if (!trimmed.startsWith("{")) return
    if (eventsTracePath) {
      try {
        fs.appendFileSync(eventsTracePath, `${trimmed}\n`, "utf8")
      } catch {
        // ignore trace write failure
      }
    }
    let ev: Record<string, unknown>
    try {
      ev = JSON.parse(trimmed) as Record<string, unknown>
    } catch {
      return
    }

    if (harness === "agy") {
      if (ev["event"] === "step_update" && typeof ev["step_update"] === "object" && ev["step_update"] !== null) {
        const su = ev["step_update"] as Record<string, unknown>
        const state = su["state"]
        const stepType = su["step_type"]
        if (stepType === "agent_response" && state === "DONE") {
          turns += 1
          const usage = (su["usage"] as Record<string, unknown> | undefined) ?? {}
          stepUncachedInput += Number(usage["input_tokens"] ?? 0)
          stepCachedInput += Number(usage["cache_read_tokens"] ?? 0)
          stepOutput += Number(usage["output_tokens"] ?? 0)
          stepThinking += Number(usage["thinking_tokens"] ?? 0)
        } else if (stepType === "tool") {
          const toolName = String(su["tool_name"] ?? "tool")
          const toolInfo = (su["tool_info"] as Record<string, unknown> | undefined) ?? {}
          const params = (toolInfo["parameters"] as Record<string, unknown> | undefined) ?? {}
          if (state === "ACTIVE") {
            const cmdPreview = String(
              params["CommandLine"] ?? params["TargetFile"] ?? params["AbsolutePath"] ?? JSON.stringify(params)
            )
              .replace(/\s+/g, " ")
              .slice(0, 120)
            options.onToolCall?.({
              index: toolCalls + 1,
              name: toolName,
              summary: cmdPreview
            })
          } else if (state === "DONE") {
            toolCalls += 1
            if (toolName !== "run_command" && toolName !== "command_status" && toolName !== "send_command_input") {
              hostToolMisuseCount += 1
            }
            const rawOut = String(toolInfo["output"] ?? "")
            const ok = !/exited with code [1-9]/i.test(rawOut)
            const durSec = Number(su["duration_seconds"] ?? 0)
            options.onToolResult?.({
              name: toolName,
              ok,
              durationMs: Math.round(durSec * 1000),
              preview: rawOut.replace(/\s+/g, " ").slice(0, 120)
            })
          }
        }
      } else if (ev["event"] === "result" && typeof ev["result"] === "object" && ev["result"] !== null) {
        const res = ev["result"] as Record<string, unknown>
        if (typeof res["response"] === "string") finalResponse = res["response"]
        const usage = (res["usage"] as Record<string, unknown> | undefined) ?? {}
        if (usage["input_tokens"] !== undefined) resultUncachedInput = Number(usage["input_tokens"] ?? 0)
        if (usage["cache_read_tokens"] !== undefined) resultCachedInput = Number(usage["cache_read_tokens"] ?? 0)
        if (usage["output_tokens"] !== undefined) resultOutput = Number(usage["output_tokens"] ?? 0)
        if (usage["thinking_tokens"] !== undefined) resultThinking = Number(usage["thinking_tokens"] ?? 0)
        if (turns === 0 && typeof res["num_turns"] === "number") {
          turns = Math.max(1, Number(res["num_turns"]))
        }
      }
      return
    }

    if (harness === "claude") {
      if (ev["type"] === "assistant" && typeof ev["message"] === "object" && ev["message"] !== null) {
        turns += 1
        const msg = ev["message"] as Record<string, unknown>
        if (typeof msg["stop_reason"] === "string" && msg["stop_reason"]) {
          stopReason = msg["stop_reason"]
        }
        const msgUsage = (msg["usage"] as Record<string, unknown> | undefined) ?? {}
        const msgIn = Number(msgUsage["input_tokens"] ?? 0)
        const msgCacheWrite = Number(msgUsage["cache_creation_input_tokens"] ?? 0)
        const msgCacheRead = Number(msgUsage["cache_read_input_tokens"] ?? 0)
        const msgOut = Number(msgUsage["output_tokens"] ?? 0)
        if (msgIn > 0 || msgCacheWrite > 0 || msgCacheRead > 0 || msgOut > 0) {
          stepUncachedInput += msgIn + msgCacheWrite
          stepCacheWriteInput += msgCacheWrite
          stepCachedInput += msgCacheRead
          stepOutput += msgOut
        }
        const content = Array.isArray(msg["content"]) ? msg["content"] : []
        for (const rawBlock of content) {
          if (!rawBlock || typeof rawBlock !== "object") continue
          const block = rawBlock as Record<string, unknown>
          if (block["type"] === "tool_use") {
            toolCalls += 1
            const toolName = String(block["name"] ?? "tool")
            if (toolName !== "Bash" && toolName !== "TaskOutput" && toolName !== "TaskStop") {
              hostToolMisuseCount += 1
            }
            const inputObj = (block["input"] as Record<string, unknown> | undefined) ?? {}
            const cmdPreview = String(
              inputObj["command"] ?? inputObj["file_path"] ?? inputObj["pattern"] ?? JSON.stringify(inputObj)
            )
              .replace(/\s+/g, " ")
              .slice(0, 120)
            options.onToolCall?.({
              index: toolCalls,
              name: toolName,
              summary: cmdPreview
            })
          } else if (block["type"] === "text" && typeof block["text"] === "string") {
            finalResponse = block["text"]
          }
        }
      } else if (ev["type"] === "user" && typeof ev["tool_use_result"] === "object" && ev["tool_use_result"] !== null) {
        const tr = ev["tool_use_result"] as Record<string, unknown>
        const stdout = String(tr["stdout"] ?? "")
        const stderr = String(tr["stderr"] ?? "")
        const combined = [stdout, stderr].filter(Boolean).join(" ").replace(/\s+/g, " ").slice(0, 120)
        options.onToolResult?.({
          name: "Bash",
          ok: tr["interrupted"] !== true,
          durationMs: 0,
          preview: combined
        })
      } else if (ev["type"] === "result") {
        if (typeof ev["result"] === "string") finalResponse = ev["result"]
        if (typeof ev["stop_reason"] === "string" && ev["stop_reason"]) stopReason = ev["stop_reason"]
        if (typeof ev["num_turns"] === "number") turns = Math.max(1, Number(ev["num_turns"]))
        if (typeof ev["total_cost_usd"] === "number" && Number.isFinite(ev["total_cost_usd"])) {
          reportedApiCostUsd = Number(ev["total_cost_usd"])
        }
        const u = (ev["usage"] as Record<string, unknown> | undefined) ?? {}
        const rawIn = Number(u["input_tokens"] ?? 0)
        const cacheWrite = Number(u["cache_creation_input_tokens"] ?? 0)
        const cacheRead = Number(u["cache_read_input_tokens"] ?? 0)
        const outTok = Number(u["output_tokens"] ?? 0)
        const outDetails = (u["output_tokens_details"] as Record<string, unknown> | undefined) ?? {}
        const thinkTok = Number(outDetails["thinking_tokens"] ?? 0)
        if (rawIn > 0 || cacheWrite > 0 || cacheRead > 0 || outTok > 0) {
          resultUncachedInput = rawIn + cacheWrite
          resultCacheWriteInput = cacheWrite
          resultCachedInput = cacheRead
          resultOutput = outTok
          resultThinking = thinkTok
        }
      }
      return
    }

    if (harness === "codex") {
      if (ev["type"] === "turn.started") {
        codexActiveToolCalls = 0
        codexNeedAssistantStep = true
      } else if (ev["type"] === "item.started" && typeof ev["item"] === "object" && ev["item"] !== null) {
        const item = ev["item"] as Record<string, unknown>
        const itemType = String(item["type"] ?? "")
        if (codexNeedAssistantStep && itemType !== "error") {
          codexAssistantSteps += 1
          codexNeedAssistantStep = false
        }
        if (itemType === "tool_call") {
          codexSawToolCallItems = true
          codexActiveToolCalls += 1
        } else if (itemType === "command_execution") {
          const itemId = String(item["id"] ?? "")
          if (itemId) codexCmdStartMs.set(itemId, Date.now())
          options.onToolCall?.({
            index: toolCalls + 1,
            name: "bash",
            summary: String(item["command"] ?? "").replace(/\s+/g, " ").slice(0, 120)
          })
        }
      } else if (ev["type"] === "item.completed" && typeof ev["item"] === "object" && ev["item"] !== null) {
        const item = ev["item"] as Record<string, unknown>
        const itemType = String(item["type"] ?? "")
        if (
          codexNeedAssistantStep &&
          itemType !== "error" &&
          itemType !== "tool_call" &&
          itemType !== "command_execution"
        ) {
          codexAssistantSteps += 1
          codexNeedAssistantStep = false
        }
        if (itemType === "tool_call") {
          codexSawToolCallItems = true
          toolCalls += 1
          const toolName = String(item["tool"] ?? "")
          if (
            toolName &&
            toolName !== "exec" &&
            toolName !== "shell" &&
            toolName !== "local_shell" &&
            toolName !== "unified_exec" &&
            toolName !== "write_stdin" &&
            toolName !== "wait"
          ) {
            hostToolMisuseCount += 1
            options.onToolCall?.({
              index: toolCalls,
              name: toolName,
              summary: toolName
            })
          }
          codexActiveToolCalls = Math.max(0, codexActiveToolCalls - 1)
          if (codexActiveToolCalls === 0) {
            codexNeedAssistantStep = true
          }
        } else if (itemType === "command_execution") {
          if (!codexSawToolCallItems) {
            toolCalls += 1
            codexNeedAssistantStep = true
            options.onToolCall?.({
              index: toolCalls,
              name: "bash",
              summary: String(item["command"] ?? "").replace(/\s+/g, " ").slice(0, 120)
            })
          }
          const itemId = String(item["id"] ?? "")
          const startedMs = itemId ? (codexCmdStartMs.get(itemId) ?? Date.now()) : Date.now()
          if (itemId) codexCmdStartMs.delete(itemId)
          const cmdExit = typeof item["exit_code"] === "number" ? item["exit_code"] : 0
          const aggOut = String(item["aggregated_output"] ?? "")
          options.onToolResult?.({
            name: "bash",
            ok: cmdExit === 0,
            durationMs: Math.max(0, Date.now() - startedMs),
            preview: aggOut.replace(/\s+/g, " ").slice(0, 120)
          })
        } else if (
          !codexSawToolCallItems &&
          (itemType === "file_change" || itemType === "mcp_tool_call" || itemType === "web_search")
        ) {
          toolCalls += 1
          hostToolMisuseCount += 1
          codexNeedAssistantStep = true
        } else if (itemType === "agent_message" && typeof item["text"] === "string") {
          finalResponse = item["text"]
        }
      } else if (ev["type"] === "turn.completed" && typeof ev["usage"] === "object" && ev["usage"] !== null) {
        codexTurnCompletedCount += 1
        turns += 1
        const u = ev["usage"] as Record<string, unknown>
        const rawIn = Number(u["input_tokens"] ?? 0)
        const cached = Number(u["cached_input_tokens"] ?? 0)
        const cacheWrite = Number(u["cache_write_input_tokens"] ?? 0)
        stepUncachedInput += Math.max(0, rawIn - cached)
        stepCacheWriteInput += cacheWrite
        stepCachedInput += cached
        stepOutput += Number(u["output_tokens"] ?? 0)
        stepThinking += Number(u["reasoning_output_tokens"] ?? u["thinking_tokens"] ?? 0)
      } else if (ev["type"] === "turn.failed") {
        const errObj = ev["error"] as Record<string, unknown> | undefined
        codexTurnFailedError = String(errObj?.["message"] ?? "codex turn.failed")
      }
      return
    }

    if (harness === "opencode") {
      if (ev["type"] === "step_finish" && typeof ev["part"] === "object" && ev["part"] !== null) {
        turns += 1
        const part = ev["part"] as Record<string, unknown>
        const tokens = (part["tokens"] as Record<string, unknown> | undefined) ?? {}
        const cache = (tokens["cache"] as Record<string, unknown> | undefined) ?? {}
        stepUncachedInput += Number(tokens["input"] ?? 0)
        stepCachedInput += Number(cache["read"] ?? 0)
        stepOutput += Number(tokens["output"] ?? 0) + Number(tokens["reasoning"] ?? 0)
        stepThinking += Number(tokens["reasoning"] ?? 0)
      } else if (ev["type"] === "tool_use") {
        toolCalls += 1
      } else if (ev["type"] === "text" && typeof ev["part"] === "object" && ev["part"] !== null) {
        const p = ev["part"] as Record<string, unknown>
        if (typeof p["text"] === "string") finalResponse += p["text"]
      }
    }
  }

  try {
    const exitCode = await new Promise<number>((resolve) => {
      let settled = false
      let stdoutBuf = ""
      const child = spawn(binPath, cliArgs, {
        cwd: bridgeDir,
        env,
        stdio: ["ignore", "pipe", "pipe"]
      })

      const killChild = (): void => {
        try {
          child.kill(harness === "claude" ? "SIGINT" : "SIGTERM")
        } catch {
          // ignore
        }
        setTimeout(() => {
          try {
            child.kill("SIGTERM")
          } catch {
            // ignore
          }
        }, 1_500).unref?.()
        setTimeout(() => {
          try {
            child.kill("SIGKILL")
          } catch {
            // ignore
          }
        }, 3_500).unref?.()
      }

      const onAbort = (): void => {
        if (settled) return
        timedOut = true
        killChild()
      }
      options.signal?.addEventListener("abort", onAbort, { once: true })

      const hardTimer = setTimeout(() => {
        timedOut = true
        killChild()
      }, timeoutSec * 1000)
      hardTimer.unref?.()

      child.stdout?.on("data", (chunk: Buffer) => {
        stdoutBuf += chunk.toString("utf8")
        let nlIdx = stdoutBuf.indexOf("\n")
        while (nlIdx >= 0) {
          const line = stdoutBuf.slice(0, nlIdx)
          stdoutBuf = stdoutBuf.slice(nlIdx + 1)
          parseJsonLine(line)
          nlIdx = stdoutBuf.indexOf("\n")
        }
      })

      child.stderr?.on("data", (chunk: Buffer) => {
        stderrTail += chunk.toString("utf8")
        if (stderrTail.length > 16_000) stderrTail = stderrTail.slice(-16_000)
      })

      const done = (code: number): void => {
        if (settled) return
        settled = true
        clearTimeout(hardTimer)
        options.signal?.removeEventListener("abort", onAbort)
        if (stdoutBuf.trim().length > 0) parseJsonLine(stdoutBuf)
        resolve(code)
      }

      child.on("error", (err) => {
        stderrTail += `\n${err.message}`
        done(127)
      })
      child.on("close", (code) => done(typeof code === "number" ? code : timedOut ? 124 : 1))
    })

    const uncachedPromptTokens = Math.max(stepUncachedInput, resultUncachedInput ?? 0)
    const cacheWritePromptTokens = Math.max(stepCacheWriteInput, resultCacheWriteInput ?? 0)
    const cachedPromptTokens = Math.max(stepCachedInput, resultCachedInput ?? 0)
    const promptTokens = uncachedPromptTokens + cachedPromptTokens
    const decodeTokens = Math.max(stepOutput, resultOutput ?? 0)
    const thinkingTokens = Math.max(stepThinking, resultThinking ?? 0)
    const tAgentSec = (Date.now() - startedAtMs) / 1000

    const effectiveTurns =
      harness === "codex"
        ? Math.max(1, codexAssistantSteps, codexTurnCompletedCount)
        : Math.max(1, turns)
    const codexFailed =
      harness === "codex" && codexTurnCompletedCount === 0 && codexTurnFailedError.length > 0
    const effectiveOk = exitCode === 0 && !timedOut && !codexFailed
    const effectiveError = codexFailed
      ? codexTurnFailedError.slice(-600)
      : exitCode !== 0 && !timedOut && stderrTail.trim().length > 0
        ? stderrTail.trim().slice(-600)
        : undefined

    return {
      ok: effectiveOk,
      timedOut,
      exitCode: codexFailed && exitCode === 0 ? 1 : exitCode,
      harness,
      harnessVersion,
      model: effectiveModel,
      tAgentSec,
      turns: effectiveTurns,
      toolCalls,
      tboxCommands,
      hostToolMisuseCount,
      promptTokens,
      cachedPromptTokens,
      cacheWritePromptTokens,
      uncachedPromptTokens,
      decodeTokens,
      thinkingTokens,
      ...(reportedApiCostUsd !== undefined ? { reportedApiCostUsd } : {}),
      ...(stopReason !== undefined ? { stopReason } : {}),
      finalResponse,
      ...(effectiveError ? { error: effectiveError } : {})
    }
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()))
  }
}
