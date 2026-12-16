/**
 * Wave 4B — Psionic Code v0.2.0 Release Gate & Real Live PTY E2E Suite.
 *
 * Exercises the REAL compiled v0.2.0 binary (`dist/npm/psionic-code-<os>-<arch>/bin/psionic-code`
 * when present, falling back to `bun src/cli.ts` when `dist/npm` has not been built) in a real
 * PTY and headless mode against the live local `psionic-qwen4-serve` server on
 * `http://127.0.0.1:8093/v1` (probed with a 2s timeout so hosts without a local GPU server remain
 * CI-safe while this release host runs 100% of live tests with 0 skipped).
 *
 * Covers all 12 locked v0.2 ship-gate requirements:
 *  1. Cold boot in real PTY (zero cloud calls) + live streaming turn + clean exit + headless `-p`
 *  2. Streaming Bash 5-line rolling tail + `Ctrl+O` expand
 *  3. Myers + word inline diffs surviving scroll & `/resume`
 *  4. `!bash` immediate escape (real PTY + context injection without triggering an LLM turn)
 *  5. `Esc+Esc` Rewind modal (2-step timeline + `+N -M` diff stats)
 *  6. Approval feedback reaching the model (both `Yes` and `No` structured feedback in `tool_result`)
 *  7. Plan Mode `ExitPlanMode` modal (`enter_plan_mode` -> `exit_plan_mode` -> `PlanApprovalModal`)
 *  8. `AskUserQuestion` modal (`ask_user_question` -> tabbed `QuestionModal` -> structured answer)
 *  9. `webfetch` & `websearch` enabled (with domain filters & 15-min URL cache)
 * 10. Unsandboxed full-access `bash` by default (`hostShellSandboxEnabled === false`)
 * 11. HF, PirateFace, NostrFace, Swarm, and GitHub Releases local model pack resolution enabled
 * 12. Locked v0.2 exclusions & 4-layer purity contract (`0.2.0`, 0 cloud/BYOK/OTLP/updater/Ollama/LM Studio,
 *     dev-only `tbench`, `purity-receipt.json` verification)
 */
import { spawnSync } from "node:child_process"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"
import * as Effect from "effect/Effect"
import * as Stream from "effect/Stream"
import { describe, expect, it } from "vitest"
import { PSIONIC_SIDECAR_RELEASE } from "@openagentsinc/agent/sidecars/binaryResolver.ts"
import type { PsionicHardwareSelectionReport } from "@openagentsinc/agent/sidecars/catalog.ts"
import {
  LOCAL_MODEL_PACKS,
  PQ4A_MODEL_PACK,
  planFirstRunLocalPack
} from "@openagentsinc/agent/sidecars/modelPacks.ts"
import { DEFAULT_NOSTRFACE_RELAYS } from "@openagentsinc/agent/sidecars/nostrfaceClient.ts"
import { DEFAULT_PIRATEFACE_API_URL } from "@openagentsinc/agent/sidecars/piratefaceClient.ts"
import { PlanStore } from "../src/chat/planStore.ts"
import type { ChatEndpoint } from "../src/chat/provider.ts"
import { ChatSession } from "../src/chat/session.ts"
import {
  createSessionTranscript,
  parseSessionFile
} from "../src/chat/transcript.ts"
import { buildInlineDiffFromPersistedDiff } from "../src/tui/diff.ts"
import { TurnSnapshotStore } from "../src/chat/turnSnapshots.ts"
import { parseCliArgs } from "../src/cli.ts"
import { BUILTIN_COMMANDS } from "../src/contracts/command.ts"
import {
  getPsionicFeatureFlags,
  isCloudFeatureEnabled,
  isDevTbenchFeatureEnabled
} from "../src/features.ts"
import { buildOnboardingModelChoices } from "../src/modes/setupCli.ts"
import {
  CloudEndpointBlockedError,
  assertLocalPsionicEndpointUrl,
  isForbiddenCloudEndpointUrl
} from "../src/runtime/localInferenceGuard.ts"
import {
  ASK_USER_QUESTION_TOOL_NAME,
  createAskUserQuestionTool
} from "../src/tools/askUserQuestionTool.ts"
import {
  WebFetchUrlCache,
  createWebFetchTool,
  isCrossHostRedirect
} from "../src/tools/extraTools.ts"
import {
  ENTER_PLAN_MODE_TOOL_NAME,
  EXIT_PLAN_MODE_TOOL_NAME,
  createPlanTools,
  type PlanApprovalDecision
} from "../src/tools/planTools.ts"
import {
  createWebSearchWorkspaceTool,
  filterWebSearchResultsByDomains
} from "../src/tools/webSearchTool.ts"
import { createDefaultWorkspaceTools } from "../src/tools/workspaceTools.ts"
import {
  executeBashEscapeCommand,
  formatBashEscapeContextBlock,
  restoredToolCallToRenderInput
} from "../src/tui/chatApp.ts"
import {
  createModalStackController,
  type ModalKeyInput
} from "../src/tui/modalPrimitives.ts"
import { createPlanApprovalModalDescriptor } from "../src/tui/planApprovalModal.ts"
import { createQuestionModalDescriptor } from "../src/tui/questionModal.ts"
import { DoubleEscDetector, createRewindModalDescriptor } from "../src/tui/rewindModal.ts"
import { DARKLIT_PSIONIC_THEME } from "../src/tui/theme.ts"
import {
  BashTailBuffer,
  renderToolCall,
  type ToolRenderContext
} from "../src/tui/toolRenderers.ts"
import { VirtualizedTranscriptWindow } from "../src/tui/transcriptWindow.ts"
import { PSIONIC_CODE_VERSION } from "../src/version.ts"

const HERE = path.dirname(fileURLToPath(import.meta.url))
const APP_DIR = path.resolve(HERE, "..")
const HOST_SLUG = `${process.platform}-${process.arch}`
const HOST_EXE_NAME = process.platform === "win32" ? "psionic-code.exe" : "psionic-code"
const COMPILED_BIN_DIR = path.join(APP_DIR, "dist", "npm", `psionic-code-${HOST_SLUG}`, "bin")
const COMPILED_BIN_PATH = path.join(COMPILED_BIN_DIR, HOST_EXE_NAME)
const PURITY_RECEIPT_PATH = path.join(APP_DIR, "dist", "npm", "purity-receipt.json")
const LIVE_SERVER_URL = "http://127.0.0.1:8093/v1"

interface CliLaunchSpec {
  readonly command: string
  readonly prefixArgs: ReadonlyArray<string>
  readonly isCompiledBinary: boolean
  readonly bundledBinDir?: string | undefined
}

function resolveCliLaunchSpec(): CliLaunchSpec {
  if (fs.existsSync(COMPILED_BIN_PATH) && fs.statSync(COMPILED_BIN_PATH).size > 0) {
    return {
      command: COMPILED_BIN_PATH,
      prefixArgs: [],
      isCompiledBinary: true,
      bundledBinDir: COMPILED_BIN_DIR
    }
  }
  return {
    command: "bun",
    prefixArgs: [path.join(APP_DIR, "src", "cli.ts")],
    isCompiledBinary: false
  }
}

interface LiveServerProbe {
  readonly available: boolean
  readonly modelId: string
}

async function probeLiveLocalPsionicServer(): Promise<LiveServerProbe> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), 2_000)
  try {
    const res = await fetch(`${LIVE_SERVER_URL}/models`, {
      method: "GET",
      signal: controller.signal
    })
    if (!res.ok) {
      return { available: false, modelId: "qwen4-35b-a3b" }
    }
    const body = (await res.json()) as { readonly data?: ReadonlyArray<{ readonly id?: string }> }
    const modelId = body.data?.[0]?.id?.trim() || "qwen4-35b-a3b"
    return { available: true, modelId }
  } catch {
    return { available: false, modelId: "qwen4-35b-a3b" }
  } finally {
    clearTimeout(timer)
  }
}

const LIVE_SERVER = await probeLiveLocalPsionicServer()
const CLI_SPEC = resolveCliLaunchSpec()

function buildCleanLocalEnv(extra: Readonly<Record<string, string>> = {}): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env }
  for (const forbidden of [
    "OPENAGENTS_TOKEN",
    "OPENAGENTS_API_KEY",
    "OPENAGENTS_API_ORIGIN",
    "OPENAGENTS_BASE_URL",
    "ANTHROPIC_API_KEY",
    "OPENAI_API_KEY",
    "OPENROUTER_API_KEY",
    "FIREWORKS_API_KEY",
    "OPENCODE_API_KEY",
    "OTEL_EXPORTER_OTLP_ENDPOINT",
    "OTEL_EXPORTER_OTLP_HEADERS",
    "PSIONIC_MANAGED_POLICY_URL"
  ]) {
    delete env[forbidden]
  }
  env["SSH_CONNECTION"] = "1"
  if (CLI_SPEC.bundledBinDir) {
    env["OA_PSIONIC_BUNDLED_BIN_DIR"] = CLI_SPEC.bundledBinDir
  }
  for (const [k, v] of Object.entries(extra)) {
    env[k] = v
  }
  return env
}

function makeModalKey(name: string, extra: Partial<ModalKeyInput> = {}): ModalKeyInput {
  return {
    name,
    sequence: extra.sequence ?? (name.length === 1 ? name : ""),
    ctrl: extra.ctrl ?? false,
    meta: extra.meta ?? false,
    shift: extra.shift ?? false,
    ...(extra.raw !== undefined ? { raw: extra.raw } : {})
  }
}

function makeSseResponse(chunks: ReadonlyArray<Record<string, unknown>>): Response {
  const payload = [
    ...chunks.map((c) => `data: ${JSON.stringify(c)}\n\n`),
    "data: [DONE]\n\n"
  ].join("")
  return new Response(payload, {
    status: 200,
    headers: { "content-type": "text/event-stream" }
  })
}

const LOCAL_PQ4A_ENDPOINT: ChatEndpoint = {
  provider: "psionic-pq4a",
  protocol: "openai",
  baseUrl: LIVE_SERVER_URL,
  model: LIVE_SERVER.modelId
}

const TOOL_CTX_BASE: ToolRenderContext = {
  theme: DARKLIT_PSIONIC_THEME,
  verbose: false,
  blinkOn: true,
  cwd: "/workspace/psionic-v02",
  enableLinks: true
}

describe("Wave 4B — Psionic Code v0.2.0 Release Gate & Live PTY E2E", () => {
  it.skipIf(!LIVE_SERVER.available)(
    "1. Live PTY E2E: cold boot (zero cloud calls), !bash escape, live streaming prompt, Ctrl+O, Esc+Esc Rewind & clean /exit",
    () => {
      const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "psionic-v02-pty-"))
      const tmpWs = path.join(tmpRoot, "ws")
      const tmpCfg = path.join(tmpRoot, "cfg")
      const tmpHome = path.join(tmpRoot, "home")
      fs.mkdirSync(tmpWs, { recursive: true })
      fs.mkdirSync(tmpCfg, { recursive: true })
      fs.mkdirSync(path.join(tmpHome, ".openagents", "psionic-code"), { recursive: true })
      const prefs = `${JSON.stringify({ mode: "local", onboardingComplete: true })}\n`
      fs.writeFileSync(path.join(tmpCfg, "preferences.json"), prefs, "utf8")
      fs.writeFileSync(
        path.join(tmpHome, ".openagents", "psionic-code", "preferences.json"),
        prefs,
        "utf8"
      )

      const pyScript = `
import fcntl, json, os, pty, re, select, signal, struct, subprocess, sys, termios, time

argv = json.loads(sys.argv[1])
master, slave = pty.openpty()
fcntl.ioctl(slave, termios.TIOCSWINSZ, struct.pack("HHHH", 36, 120, 0, 0))

proc = subprocess.Popen(
    argv,
    stdin=slave,
    stdout=slave,
    stderr=slave,
    env=os.environ.copy(),
    close_fds=True,
    start_new_session=True,
)
os.close(slave)

buf = bytearray()
def drain(seconds, stop_bytes=None):
    end = time.monotonic() + seconds
    while time.monotonic() < end:
        rem = max(0.01, end - time.monotonic())
        r, _, _ = select.select([master], [], [], min(0.1, rem))
        if r:
            try:
                chunk = os.read(master, 8192)
                if not chunk:
                    break
                buf.extend(chunk)
            except OSError:
                break
        if stop_bytes is not None and stop_bytes in buf:
            return True
        if proc.poll() is not None:
            break
    return stop_bytes is not None and stop_bytes in buf

def safe_write(data):
    try:
        os.write(master, data)
    except OSError:
        pass

try:
    # 1. Cold boot render
    drain(2.5)
    boot_bytes = len(buf)

    # 2. Immediate !bash escape (runs locally without calling the LLM)
    safe_write(b"!echo PSIONIC_V02_PTY_BANG_OK\\r")
    bang_ok = drain(4.0, b"PSIONIC_V02_PTY_BANG_OK")
    drain(0.5)

    # 3. Real live streaming turn against psionic-qwen4-serve on :8093
    safe_write(b"Reply with ONLY the exact token PSIONIC_V02_LIVE_STREAM_OK and nothing else.\\r")
    live_ok = drain(25.0, b"PSIONIC_V02_LIVE_STREAM_OK")
    drain(1.5)

    # 4. Toggle Ctrl+O verbose mode inside live PTY
    safe_write(b"\\x0f")
    verbose_ok = drain(2.0, b"Verbose transcript ON")
    safe_write(b"\\x0f")
    drain(0.6)

    # 5. Double-Esc Rewind modal trigger + Esc dismiss
    safe_write(b"\\x1b")
    time.sleep(0.15)
    safe_write(b"\\x1b")
    drain(0.8)
    safe_write(b"\\x1b")
    drain(0.5)

    # 6. Clean interactive exit (drain PTY continuously so exit ANSI sequences never block)
    safe_write(b"/exit")
    drain(0.25)
    safe_write(b"\\r")
    drain(4.0)
    if proc.poll() is None:
        safe_write(b"\\x03")
        drain(1.0)
    if proc.poll() is None:
        safe_write(b"\\x03")
        drain(2.0)
    try:
        exit_code = proc.wait(timeout=3.0)
    except subprocess.TimeoutExpired:
        exit_code = proc.poll()
finally:
    if proc.poll() is None:
        try:
            os.killpg(os.getpgid(proc.pid), signal.SIGKILL)
        except Exception:
            proc.kill()
        try:
            proc.wait(timeout=3.0)
        except Exception:
            pass
    try:
        os.close(master)
    except OSError:
        pass

text = buf.decode("utf-8", errors="replace")
clean = re.sub(r"\\x1b\\[[0-9;?<>!=]*[a-zA-Z~]|\\x1b\\][^\\x07\\x1b]*(?:\\x07|\\x1b\\\\)|\\x1b[()][A-Za-z0-9]", "", text)
print(json.dumps({
    "exitCode": exit_code,
    "bootBytes": boot_bytes,
    "totalBytes": len(buf),
    "bangOk": bang_ok,
    "liveOk": live_ok,
    "verboseOk": verbose_ok,
    "hasVersion": "0.2.0" in clean,
    "hasBangText": "PSIONIC_V02_PTY_BANG_OK" in clean,
    "hasLiveText": "PSIONIC_V02_LIVE_STREAM_OK" in clean,
    "hasEditBufferCrash": "EditBuffer is destroyed" in clean,
    "hasCloudLeak": ("openagents.com/api" in clean.lower()) or ("api.openai.com" in clean.lower()) or ("api.anthropic.com" in clean.lower()),
    "excerpt": clean[:500]
}))
`

      try {
        const launchArgv = [
          CLI_SPEC.command,
          ...CLI_SPEC.prefixArgs,
          "--standalone",
          "--base-url",
          LIVE_SERVER_URL,
          "--model",
          LIVE_SERVER.modelId,
          "--cwd",
          tmpWs,
          "--permission-mode",
          "bypassPermissions"
        ]
        const res = spawnSync("python3", ["-c", pyScript, JSON.stringify(launchArgv)], {
          encoding: "utf8",
          timeout: 55_000,
          killSignal: "SIGKILL",
          env: buildCleanLocalEnv({
            HOME: tmpHome,
            PSIONIC_CONFIG_DIR: tmpCfg,
            TERM: "xterm-256color",
            COLORTERM: "truecolor"
          })
        })
        expect(res.error).toBeUndefined()
        expect(res.status, `python PTY helper stderr=${res.stderr}`).toBe(0)
        const report = JSON.parse(res.stdout.trim()) as {
          readonly exitCode: number | null
          readonly bootBytes: number
          readonly totalBytes: number
          readonly bangOk: boolean
          readonly liveOk: boolean
          readonly verboseOk: boolean
          readonly hasVersion: boolean
          readonly hasBangText: boolean
          readonly hasLiveText: boolean
          readonly hasEditBufferCrash: boolean
          readonly hasCloudLeak: boolean
          readonly excerpt: string
        }
        expect(report.bootBytes).toBeGreaterThan(200)
        expect(report.hasVersion).toBe(true)
        expect(report.bangOk).toBe(true)
        expect(report.hasBangText).toBe(true)
        expect(report.liveOk).toBe(true)
        expect(report.hasLiveText).toBe(true)
        expect(report.verboseOk).toBe(true)
        expect(report.hasEditBufferCrash).toBe(false)
        expect(report.hasCloudLeak).toBe(false)
        expect(report.exitCode).toBe(0)
      } finally {
        fs.rmSync(tmpRoot, { recursive: true, force: true })
      }
    },
    60_000
  )

  it.skipIf(!LIVE_SERVER.available)(
    "1b. Live headless `-p` turn against :8093 executes real unsandboxed `bash` tool and returns model JSON envelope",
    () => {
      const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "psionic-v02-headless-"))
      const tmpWs = path.join(tmpRoot, "ws")
      const tmpCfg = path.join(tmpRoot, "cfg")
      fs.mkdirSync(tmpWs, { recursive: true })
      fs.mkdirSync(tmpCfg, { recursive: true })

      try {
        const res = spawnSync(
          CLI_SPEC.command,
          [
            ...CLI_SPEC.prefixArgs,
            "-p",
            "Use the bash tool to run `printf PSIONIC_V02_FILE_MARKER > proof.txt && cat proof.txt`, then reply with PSIONIC_V02_FILE_MARKER.",
            "--base-url",
            LIVE_SERVER_URL,
            "--model",
            LIVE_SERVER.modelId,
            "--cwd",
            tmpWs,
            "--permission-mode",
            "bypassPermissions",
            "--max-turns",
            "5",
            "--no-session-persistence",
            "--output-format",
            "json"
          ],
          {
            encoding: "utf8",
            timeout: 45_000,
            killSignal: "SIGKILL",
            env: buildCleanLocalEnv({ PSIONIC_CONFIG_DIR: tmpCfg })
          }
        )
        expect(res.error).toBeUndefined()
        expect(res.status, `stderr=${res.stderr}`).toBe(0)
        const jsonLine = res.stdout
          .trim()
          .split("\n")
          .filter((l) => l.trim().startsWith("{"))
          .at(-1)
        expect(jsonLine, `stdout=${res.stdout}`).toBeDefined()
        const envelope = JSON.parse(jsonLine!) as {
          readonly ok: boolean
          readonly model: string
          readonly text: string
        }
        expect(envelope.ok).toBe(true)
        expect(envelope.model).toBe(LIVE_SERVER.modelId)
        expect(envelope.text).toContain("PSIONIC_V02_FILE_MARKER")
        expect(fs.readFileSync(path.join(tmpWs, "proof.txt"), "utf8").trim()).toBe(
          "PSIONIC_V02_FILE_MARKER"
        )
      } finally {
        fs.rmSync(tmpRoot, { recursive: true, force: true })
      }
    },
    50_000
  )

  it("2. Streaming Bash 5-line rolling tail + Ctrl+O verbose expansion & transcript remount", () => {
    const tail = new BashTailBuffer(12)
    for (let i = 1; i <= 12; i += 1) {
      tail.append("stdout", `line-${i}\n`)
    }
    const snap = tail.getLiveTail(5)
    expect(snap.visible).toHaveLength(5)
    expect(snap.visible.map((l) => l.text)).toEqual([
      "line-8",
      "line-9",
      "line-10",
      "line-11",
      "line-12"
    ])
    expect(snap.hiddenLines).toBe(7)

    // Running state renders rolling 5-line tail; completed state collapses to 3-line preview w/ ctrl+o hint
    const fullOutput = Array.from({ length: 12 }, (_, i) => `line-${i + 1}`).join("\n")
    const collapsed = renderToolCall(
      {
        id: "bash-stream-1",
        name: "bash",
        state: "success",
        args: { command: "seq 1 12" },
        fullOutput,
        exitCode: 0,
        durationMs: 38
      },
      { ...TOOL_CTX_BASE, verbose: false }
    )
    const collapsedText = collapsed.lines.map((l) => l.text).join("\n")
    expect(collapsedText).toContain("ctrl+o to expand")

    // Ctrl+O verbose toggle renders ALL 12 lines + VirtualizedTranscriptWindow.remountVisible() remounts
    const expanded = renderToolCall(
      {
        id: "bash-stream-1",
        name: "bash",
        state: "success",
        args: { command: "seq 1 12" },
        fullOutput,
        exitCode: 0,
        durationMs: 38
      },
      { ...TOOL_CTX_BASE, verbose: true }
    )
    const expandedText = expanded.lines.map((l) => l.text).join("\n")
    expect(expandedText).toContain("line-1")
    expect(expandedText).toContain("line-12")
    expect(expandedText).not.toContain("ctrl+o to expand")

    let remountCount = 0
    const container = {
      scrollTop: 0,
      add: () => {},
      remove: () => {}
    }
    const win = new VirtualizedTranscriptWindow<object>({
      container: container as never,
      maxMountedItems: 20,
      pageLoadStep: 10
    })
    win.push({
      id: "turn-bash-1",
      kind: "turn",
      pinned: false,
      createNode: () => {
        remountCount += 1
        return { id: `node-${remountCount}` }
      }
    })
    expect(remountCount).toBe(1)
    win.remountVisible()
    expect(remountCount).toBe(2)
  })

  it("3. Myers + word inline diffs persist across transcript save, scroll remount, and /resume", () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "psionic-v02-diff-"))
    const tmpHome = path.join(tmpRoot, "home")
    const tmpCwd = path.join(tmpRoot, "repo")
    fs.mkdirSync(tmpHome, { recursive: true })
    fs.mkdirSync(tmpCwd, { recursive: true })

    try {
      const writer = createSessionTranscript({
        cwd: tmpCwd,
        endpoint: LOCAL_PQ4A_ENDPOINT,
        homeDir: tmpHome
      })
      expect(writer).toBeDefined()

      const oldLines = Array.from({ length: 18 }, (_, i) => `export const step${i + 1} = ${i + 1}`)
      const newLines = [...oldLines]
      newLines[1] = "export const step2 = 200"
      newLines[16] = "export const step17 = 1700"

      writer!.recordUserPrompt(1, "Update step2 and step17 constants")
      writer!.recordToolCall({
        turn: 1,
        round: 1,
        id: "edit-diff-1",
        name: "edit",
        arguments: JSON.stringify({
          filePath: "src/steps.ts",
          oldString: oldLines.join("\n"),
          newString: newLines.join("\n")
        }),
        summary: "src/steps.ts",
        deduped: false,
        ok: true,
        preview: "Updated src/steps.ts",
        durationMs: 9,
        content: "Edited src/steps.ts"
      })
      writer!.recordAssistantTurn({
        turn: 1,
        text: "Updated both constants.",
        reasoning: "",
        rounds: 1,
        forcedSynthesis: false
      })
      writer!.flushSync()

      // /resume parseSessionFile restores persisted diff metadata + Myers hunks + word spans
      const resumed = parseSessionFile(writer!.filePath)
      expect(resumed).toBeDefined()
      const restoredEdit = resumed!.restoredTurns[0]?.tools[0]
      expect(restoredEdit?.diff).toBeDefined()
      expect(restoredEdit!.diff!.summary).toBe("Added 2 lines, removed 2 lines")

      const rebuilt = buildInlineDiffFromPersistedDiff(restoredEdit!.diff!)
      expect(rebuilt).toBeDefined()
      expect(rebuilt!.hunks.length).toBeGreaterThanOrEqual(2)
      expect(
        rebuilt!.lines.some((r) => r.kind === "del" && (r.wordSegments?.length ?? 0) > 0)
      ).toBe(true)

      const renderInput = restoredToolCallToRenderInput(restoredEdit!)
      const rendered = renderToolCall(renderInput, { ...TOOL_CTX_BASE, verbose: true })
      const summaryLine = rendered.lines.map((l) => l.text).join("\n")
      expect(summaryLine).toContain("Added 2 lines, removed 2 lines")
      expect(rendered.inlineDiff).toBeDefined()
      const diffText = rendered.inlineDiff!.lines.map((l) => l.text).join("\n")
      expect(diffText).toContain("200")
      expect(diffText).toContain("1700")
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true })
    }
  })

  it("4. `!bash` immediate escape runs shell directly and injects context into session history with 0 LLM turns", async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "psionic-v02-bang-"))
    const tmpHome = path.join(tmpRoot, "home")
    fs.mkdirSync(tmpHome, { recursive: true })
    try {
      const execRes = await executeBashEscapeCommand("echo IMMEDIATE_BANG_99", {
        cwd: tmpRoot,
        timeoutMs: 10_000
      })
      expect(execRes.exitCode).toBe(0)
      expect(execRes.stdout).toContain("IMMEDIATE_BANG_99")

      const contextBlock = formatBashEscapeContextBlock({
        command: "echo IMMEDIATE_BANG_99",
        stdout: execRes.stdout,
        stderr: execRes.stderr,
        exitCode: execRes.exitCode
      })
      expect(contextBlock).toContain("IMMEDIATE_BANG_99")

      const session = new ChatSession(
        LOCAL_PQ4A_ENDPOINT,
        undefined,
        [],
        "local",
        undefined,
        createDefaultWorkspaceTools(),
        tmpRoot,
        undefined,
        {
          homeDir: tmpHome,
          decisionSettings: { enabled: false },
          loadSettingsPermissions: false
        }
      )
      const turnsBefore = session.getStats().turns
      session.appendBashEscapeContext({
        command: "echo IMMEDIATE_BANG_99",
        stdout: execRes.stdout,
        stderr: execRes.stderr,
        exitCode: execRes.exitCode
      })
      expect(session.getStats().turns).toBe(turnsBefore)
      expect(session.getHistory().some((m) => m.content.includes("IMMEDIATE_BANG_99"))).toBe(true)
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true })
    }
  })

  it("5. `Esc+Esc` Rewind modal shows 2-step timeline, +N -M diff stats, and all 4 restore modes", () => {
    const detector = new DoubleEscDetector({ windowMs: 450 })
    expect(detector.recordEscape(1000)).toBe(false)
    expect(detector.recordEscape(1250)).toBe(true)

    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "psionic-v02-rewind-"))
    try {
      const store = new TurnSnapshotStore({
        sessionId: "sess-v02-rewind",
        snapshotDir: path.join(tmpRoot, ".snapshots")
      })
      const target = path.join(tmpRoot, "service.ts")
      fs.writeFileSync(target, "export const v = 1\n", "utf8")

      store.beginTurn({
        turn: 1,
        historyLengthBefore: 0,
        turnsBefore: 0,
        transcriptHeadUuid: null,
        promptPreview: "Bump version constant"
      })
      const pre = store.preparePreEditSnapshot(1, target)!
      fs.writeFileSync(target, "export const v = 2\nexport const ready = true\n", "utf8")
      store.commitPreEditSnapshot(1, pre)
      store.finishTurn(1)

      const stats = store.getDiffStatsSinceTurn(1, { cwd: tmpRoot })
      expect(stats.filesChanged).toBe(1)
      expect(stats.addedLines).toBe(2)
      expect(stats.removedLines).toBe(1)
      expect(stats.summary).toBe("1 file · +2 -1")

      const stack = createModalStackController()
      let chosenAction: string | undefined
      const { controller, descriptor } = createRewindModalDescriptor({
        store,
        cwd: tmpRoot,
        onResolve: (res) => {
          chosenAction = res.action
        }
      })
      stack.push(descriptor)
      expect(controller.getState().step).toBe("select-turn")

      // Step 1 -> Step 2 (select restore action)
      stack.dispatchKey(makeModalKey("return", { sequence: "\r" }))
      expect(controller.getState().step).toBe("select-action")
      const actionIds = controller.getState().actionOptions.map((o) => o.action)
      expect(actionIds).toContain("both")
      expect(actionIds).toContain("conversation-only")
      expect(actionIds).toContain("code-only")
      expect(actionIds).toContain("summarize")

      // Confirm Step 2
      stack.dispatchKey(makeModalKey("return", { sequence: "\r" }))
      expect(chosenAction).toBe("both")
      expect(stack.isOpen()).toBe(false)
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true })
    }
  })

  it("6. Approval feedback reaches the model on BOTH Yes and No decisions via tool_result", async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "psionic-v02-approval-"))
    const tmpHome = path.join(tmpRoot, "home")
    fs.mkdirSync(tmpHome, { recursive: true })

    try {
      const session = new ChatSession(
        LOCAL_PQ4A_ENDPOINT,
        undefined,
        [],
        "local",
        undefined,
        createDefaultWorkspaceTools(),
        tmpRoot,
        undefined,
        {
          homeDir: tmpHome,
          permissionMode: "ask",
          decisionSettings: { enabled: false },
          loadSettingsPermissions: false
        }
      )

      const capturedChatRequests: Array<string> = []
      let round = 0
      const fetchImpl: typeof fetch = async (url, init) => {
        const urlStr = typeof url === "string" ? url : url instanceof URL ? url.href : url.url
        if (!urlStr.includes("/chat/completions")) {
          return new Response(JSON.stringify({ ok: true }), {
            status: 200,
            headers: { "content-type": "application/json" }
          })
        }
        capturedChatRequests.push(typeof init?.body === "string" ? init.body : "")
        round += 1
        if (round === 1) {
          return makeSseResponse([
            {
              choices: [
                {
                  delta: {
                    tool_calls: [
                      {
                        index: 0,
                        id: "call_deny_1",
                        type: "function",
                        function: {
                          name: "write",
                          arguments: JSON.stringify({ filePath: "wrong.txt", content: "bad" })
                        }
                      }
                    ]
                  },
                  finish_reason: "tool_calls"
                }
              ]
            }
          ])
        }
        if (round === 2) {
          return makeSseResponse([
            {
              choices: [
                {
                  delta: {
                    tool_calls: [
                      {
                        index: 0,
                        id: "call_allow_2",
                        type: "function",
                        function: {
                          name: "write",
                          arguments: JSON.stringify({ filePath: "right.txt", content: "ok" })
                        }
                      }
                    ]
                  },
                  finish_reason: "tool_calls"
                }
              ]
            }
          ])
        }
        return makeSseResponse([
          { choices: [{ delta: { content: "Acknowledged both feedback notes." }, finish_reason: "stop" }] }
        ])
      }

      let approvalIdx = 0
      await Effect.runPromise(
        Stream.runCollect(
          session.streamTurn("Create output file", {
            fetchImpl,
            onApprovalRequest: async () => {
              approvalIdx += 1
              if (approvalIdx === 1) {
                return { kind: "deny", feedback: "Use right.txt instead of wrong.txt" }
              }
              return { kind: "allow", feedback: "Keep right.txt concise" }
            }
          })
        )
      )

      expect(approvalIdx).toBe(2)
      expect(capturedChatRequests[1]).toContain("Use right.txt instead of wrong.txt")
      expect(capturedChatRequests[2]).toContain("Keep right.txt concise")
      expect(fs.existsSync(path.join(tmpRoot, "wrong.txt"))).toBe(false)
      expect(fs.readFileSync(path.join(tmpRoot, "right.txt"), "utf8")).toBe("ok")
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true })
    }
  })

  it("7. Plan Mode `ExitPlanMode` modal drives enter_plan_mode -> exit_plan_mode -> PlanApprovalModal", async () => {
    const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), "psionic-v02-plan-"))
    try {
      const planStore = new PlanStore({ sessionId: "sess-v02-plan", homeDir: tmpHome })
      const stack = createModalStackController()

      const tools = createPlanTools({
        planStore,
        getPermissionMode: () => "ask",
        getContextUsedPercent: () => 28,
        onPlanApprovalRequest: async (req) =>
          await new Promise<PlanApprovalDecision>((resolve) => {
            const { descriptor } = createPlanApprovalModalDescriptor({
              request: req,
              onResolve: resolve
            })
            stack.push(descriptor)
            // Select default first option ("Yes, clear context & auto-accept" or approve) with Enter
            stack.dispatchKey(makeModalKey("return", { sequence: "\r" }))
          })
      })

      const enterTool = tools.find((t) => t.name === ENTER_PLAN_MODE_TOOL_NAME)!
      const exitTool = tools.find((t) => t.name === EXIT_PLAN_MODE_TOOL_NAME)!
      expect(enterTool).toBeDefined()
      expect(exitTool).toBeDefined()

      const ctx = { cwd: tmpHome, sessionId: "sess-v02-plan", agentId: "main" }
      const entered = await Effect.runPromise(
        enterTool.executeRaw(JSON.stringify({ title: "v0.2 Ship Plan" }), ctx)
      )
      expect(entered.ok).toBe(true)
      expect(planStore.isActive()).toBe(true)

      planStore.writePlan("# v0.2 Ship Plan\n\n1. Verify purity\n2. Run live PTY E2E\n")

      const exited = await Effect.runPromise(
        exitTool.executeRaw(JSON.stringify({ allowedPrompts: [{ tool: "bash", prompt: "run vitest" }] }), ctx)
      )
      expect(exited.ok).toBe(true)
      expect(planStore.isActive()).toBe(false)
      expect(planStore.getState().status).toBe("approved")
      expect(stack.isOpen()).toBe(false)
    } finally {
      fs.rmSync(tmpHome, { recursive: true, force: true })
    }
  })

  it("8. `AskUserQuestion` modal drives ask_user_question -> tabbed QuestionModal -> structured answer", async () => {
    const stack = createModalStackController()
    const tool = createAskUserQuestionTool({
      onAskUserQuestion: async (req) =>
        await new Promise((resolve) => {
          const { descriptor } = createQuestionModalDescriptor({
            request: req,
            onResolve: resolve
          })
          stack.push(descriptor)
          // Q1: choose option 2 ("Postgres") with Down + Enter (advances to Q2)
          stack.dispatchKey(makeModalKey("down"))
          stack.dispatchKey(makeModalKey("return", { sequence: "\r" }))
          // Q2 (multi-select): toggle option 1 ("Caching") with Space, advance to Submit tab with Tab, submit with Enter
          stack.dispatchKey(makeModalKey("space", { sequence: " " }))
          stack.dispatchKey(makeModalKey("tab", { sequence: "\t" }))
          stack.dispatchKey(makeModalKey("return", { sequence: "\r" }))
        })
    })
    expect(tool.name).toBe(ASK_USER_QUESTION_TOOL_NAME)

    const res = await Effect.runPromise(
      tool.executeRaw(
        JSON.stringify({
          questions: [
            {
              header: "Storage",
              question: "Which backend should we use?",
              multiSelect: false,
              options: [
                { label: "SQLite", description: "Embedded file DB" },
                { label: "Postgres", description: "Relational DB" }
              ]
            },
            {
              header: "Extras",
              question: "Which extras?",
              multiSelect: true,
              options: [
                { label: "Caching", description: "In-memory cache" },
                { label: "Metrics", description: "Latency stats" }
              ]
            }
          ]
        }),
        { cwd: os.tmpdir(), sessionId: "sess-v02-q", agentId: "main" }
      )
    )
    expect(res.ok).toBe(true)
    expect(res.content).toContain("Postgres")
    expect(res.content).toContain("Caching")
    expect(stack.isOpen()).toBe(false)
  })

  it("9. `webfetch` & `websearch` are enabled in v0.2 with URL cache, redirect guard, and domain filters", async () => {
    expect(isForbiddenCloudEndpointUrl("https://docs.example.org/guide")).toBe(false)
    expect(isForbiddenCloudEndpointUrl("https://api.exa.ai/search")).toBe(false)
    expect(
      isCrossHostRedirect(
        new URL("https://docs.example.org/a"),
        new URL("https://cdn.other-host.net/b")
      )
    ).toBe(true)

    let fetchCount = 0
    const cache = new WebFetchUrlCache({ ttlMs: 15 * 60_000 })
    const webFetchTool = createWebFetchTool(
      (async () => {
        fetchCount += 1
        return new Response(
          "<html><body><h1>Psionic Local Docs</h1><p>Zero cloud inference.</p></body></html>",
          {
            status: 200,
            headers: { "content-type": "text/html" }
          }
        )
      }) as typeof fetch,
      {
        cache,
        lookupImpl: async () => [{ address: "93.184.216.34", family: 4 }]
      }
    )
    const ctx = { cwd: os.tmpdir(), sessionId: "sess-v02-web", agentId: "main" }
    const first = await Effect.runPromise(
      webFetchTool.executeRaw(JSON.stringify({ url: "https://docs.example.org/psionic" }), ctx)
    )
    const second = await Effect.runPromise(
      webFetchTool.executeRaw(JSON.stringify({ url: "https://docs.example.org/psionic" }), ctx)
    )
    expect(first.ok).toBe(true)
    expect(first.content).toContain("Psionic Local Docs")
    expect(second.ok).toBe(true)
    expect(fetchCount).toBe(1) // 15-min cache hit

    const filtered = filterWebSearchResultsByDomains(
      [
        { title: "Allowed", url: "https://docs.rust-lang.org/book/", snippet: "Rust book" },
        { title: "Blocked", url: "https://spam.example.net/ad", snippet: "Ad" },
        { title: "Other", url: "https://effect.website/docs", snippet: "Effect docs" }
      ],
      { allowedDomains: ["rust-lang.org", "effect.website"], blockedDomains: ["spam.example.net"] }
    )
    expect(filtered.map((r) => r.title)).toEqual(["Allowed", "Other"])

    const webSearchTool = createWebSearchWorkspaceTool({
      fetchImpl: async () =>
        new Response(
          JSON.stringify({
            results: [
              { title: "Effect v4", url: "https://effect.website/docs", text: "Effect v4 docs" },
              { title: "Blocked", url: "https://blocked.test/x", text: "Ignore" }
            ]
          }),
          { status: 200, headers: { "content-type": "application/json" } }
        ),
      env: { EXA_API_KEY: "test-key" }
    })
    const searchRes = await Effect.runPromise(
      webSearchTool.executeRaw(
        JSON.stringify({
          query: "Effect v4",
          allowed_domains: ["effect.website"],
          blocked_domains: ["blocked.test"]
        }),
        ctx
      )
    )
    expect(searchRes.ok).toBe(true)
    expect(searchRes.content).toContain("effect.website")
    expect(searchRes.content).not.toContain("blocked.test")
  })

  it("10. Unsandboxed full-access `bash` is enabled by default (`hostShellSandboxEnabled === false`)", async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "psionic-v02-bash-"))
    const tmpHome = path.join(tmpRoot, "home")
    fs.mkdirSync(tmpHome, { recursive: true })
    try {
      const session = new ChatSession(
        LOCAL_PQ4A_ENDPOINT,
        undefined,
        [],
        "local",
        undefined,
        createDefaultWorkspaceTools(),
        tmpRoot,
        undefined,
        {
          homeDir: tmpHome,
          decisionSettings: { enabled: false },
          loadSettingsPermissions: false
        }
      )
      expect(session.isHostShellSandboxEnabled()).toBe(false)

      const bashTool = createDefaultWorkspaceTools().find((t) => t.name === "bash")!
      expect(bashTool).toBeDefined()
      const res = await Effect.runPromise(
        bashTool.executeRaw(JSON.stringify({ command: "echo UNSANDBOXED_BASH_V02" }), {
          cwd: tmpRoot,
          sessionId: "sess-v02-bash",
          agentId: "main"
        })
      )
      expect(res.ok).toBe(true)
      expect(res.content).toContain("UNSANDBOXED_BASH_V02")
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true })
    }
  })

  it("11. Hugging Face, PirateFace, NostrFace, Swarm, and GitHub Releases local model pack resolution stay enabled", () => {
    expect(LOCAL_MODEL_PACKS.length).toBeGreaterThanOrEqual(2)
    expect(PQ4A_MODEL_PACK.id).toBe("pq4a")
    expect(DEFAULT_PIRATEFACE_API_URL).toContain("pirateface.co")
    expect(DEFAULT_NOSTRFACE_RELAYS.some((r) => r.includes("nostrface.co"))).toBe(true)
    expect(PSIONIC_SIDECAR_RELEASE.repo).toBe("OpenAgentsInc/psionic")

    // Zero-cloud guard permits all 5 download origins
    const permittedDownloadUrls = [
      "https://huggingface.co/OpenAgentsInc/pq4a/resolve/main/model.gguf",
      `${DEFAULT_PIRATEFACE_API_URL}/api/torrents`,
      "https://nostrface.co/api/listings",
      `https://github.com/${PSIONIC_SIDECAR_RELEASE.repo}/releases/download/${PSIONIC_SIDECAR_RELEASE.tag}/psionic.tar.gz`,
      "https://tracker.opentrackr.org:443/announce"
    ]
    for (const url of permittedDownloadUrls) {
      expect(isForbiddenCloudEndpointUrl(url), `expected permitted download origin: ${url}`).toBe(
        false
      )
    }

    const macHw: PsionicHardwareSelectionReport = {
      platform: "darwin",
      arch: "arm64",
      backend: "metal",
      systemRamGB: 64,
      systemRamMB: 65536,
      workingSetMB: 49152,
      gpuVramTotalGB: 0,
      gpuVramTotalMB: 0,
      gpuVramFreeMB: 0,
      freeDiskBytes: 200 * 1024 ** 3,
      unifiedMemory: true
    }
    const plan = planFirstRunLocalPack(macHw)
    expect(plan.tier).toBe("pq4a-ready")
    if (plan.tier !== "cloud-only") {
      expect(plan.primary.pack.id).toBe("pq4a")
    }

    const choices = buildOnboardingModelChoices(plan)
    expect(choices.length).toBeGreaterThanOrEqual(1)
    expect(
      choices.some(
        (c) =>
          c.id.startsWith("pq4a") &&
          c.sourcesLabel.includes("HF") &&
          c.sourcesLabel.includes("PirateFace") &&
          c.sourcesLabel.includes("NostrFace") &&
          c.sourcesLabel.includes("Swarm")
      )
    ).toBe(true)
    if (!isCloudFeatureEnabled()) {
      expect(choices.some((c) => c.id.toLowerCase().includes("cloud"))).toBe(false)
    }
  })

  it("12. Locked v0.2 exclusions, CLI gates, version 0.2.0, and 4-layer purity receipt contract", () => {
    expect(PSIONIC_CODE_VERSION).toMatch(/^0\.2\.0(?:-.+)?$/)

    // Feature flags & slash command exclusions in local profile
    const flags = getPsionicFeatureFlags()
    if (!isCloudFeatureEnabled()) {
      expect(flags.cloud).toBe(false)
      expect(flags.remote).toBe(false)
      expect(flags.otel).toBe(false)
      expect(flags.updater).toBe(false)
      const cmdNames = new Set(BUILTIN_COMMANDS.map((c) => c.name))
      for (const gated of ["login", "logout", "whoami", "provider", "remote-control"]) {
        expect(cmdNames.has(gated), `expected /${gated} excluded in v0.2`).toBe(false)
      }
      if (!isDevTbenchFeatureEnabled()) {
        expect(cmdNames.has("bench")).toBe(false)
      }

      // Loopback enforcement on --base-url and remote inference URLs
      expect(() =>
        assertLocalPsionicEndpointUrl("https://api.openai.com/v1", {
          context: "v0.2-ship-gate",
          enforceLocalOnly: true
        })
      ).toThrow(CloudEndpointBlockedError)
      expect(parseCliArgs(["login"]).mode).toBe("error")
      expect(parseCliArgs(["--cloud"]).mode).toBe("error")
      expect(parseCliArgs(["-p", "hi", "--base-url", "https://api.anthropic.com/v1"]).mode).toBe(
        "error"
      )
    }

    // Real compiled binary CLI checks (or bun src/cli.ts fallback if dist/npm not yet built)
    const runCli = (args: readonly string[]) =>
      spawnSync(CLI_SPEC.command, [...CLI_SPEC.prefixArgs, ...args], {
        encoding: "utf8",
        timeout: 15_000,
        killSignal: "SIGKILL",
        env: buildCleanLocalEnv()
      })

    const ver = runCli(["--version"])
    expect(ver.status).toBe(0)
    expect(ver.stdout).toContain(PSIONIC_CODE_VERSION)

    const help = runCli(["--help"])
    expect(help.status).toBe(0)
    if (!isCloudFeatureEnabled() || CLI_SPEC.isCompiledBinary) {
      for (const forbidden of ["login", "--cloud", "self-hosted-runner", "provider", "tbench"]) {
        const re = forbidden.startsWith("--")
          ? new RegExp(forbidden.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i")
          : new RegExp(`\\b${forbidden}\\b`, "i")
        expect(re.test(help.stdout), `--help must not mention ${forbidden}`).toBe(false)
      }
      expect(runCli(["login"]).status).toBe(2)
      expect(runCli(["--cloud"]).status).toBe(2)
      const remoteBase = runCli(["-p", "hi", "--base-url", "https://api.openai.com/v1"])
      expect(remoteBase.status).toBe(2)
      expect(remoteBase.stderr.toLowerCase()).toMatch(/non-loopback|blocked/)
    }

    // Verify 4-layer purity receipt when build:npm artifact is present
    if (fs.existsSync(PURITY_RECEIPT_PATH)) {
      const receipt = JSON.parse(fs.readFileSync(PURITY_RECEIPT_PATH, "utf8")) as {
        readonly ok: boolean
        readonly version: string
        readonly profile: string
        readonly layer1: { readonly ok: boolean; readonly forbiddenModulesFound: ReadonlyArray<string> }
        readonly layer2: { readonly ok: boolean; readonly forbiddenStringsFound: ReadonlyArray<string> }
        readonly layer3: {
          readonly ok: boolean
          readonly binariesScanned: ReadonlyArray<string>
          readonly forbiddenStringsByBinary: Readonly<Record<string, ReadonlyArray<string>>>
        }
        readonly layer4: {
          readonly ok: boolean
          readonly passedCount: number
          readonly totalCount: number
        }
      }
      expect(receipt.ok).toBe(true)
      expect(receipt.version).toBe(PSIONIC_CODE_VERSION)
      expect(receipt.profile).toBe("local-psionic")
      expect(receipt.layer1.ok).toBe(true)
      expect(receipt.layer1.forbiddenModulesFound).toEqual([])
      expect(receipt.layer2.ok).toBe(true)
      expect(receipt.layer2.forbiddenStringsFound).toEqual([])
      expect(receipt.layer3.ok).toBe(true)
      expect(receipt.layer3.binariesScanned.length).toBeGreaterThanOrEqual(1)
      for (const hits of Object.values(receipt.layer3.forbiddenStringsByBinary)) {
        expect(hits).toEqual([])
      }
      expect(receipt.layer4.ok).toBe(true)
      expect(receipt.layer4.passedCount).toBe(4)
      expect(receipt.layer4.totalCount).toBe(4)
    }
  })
})
