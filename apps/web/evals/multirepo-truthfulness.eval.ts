/**
 * Multi-Repo Workspace Truthfulness Eval (`pnpm eval:truthfulness`).
 *
 * Regression eval for the bug where `oa-worker` called `Glob *` in a multi-repo
 * workspace (`openagents/` + `openagents.com/`), hit the 150-file cap inside
 * `openagents/`, and falsely told the user only `OpenAgentsInc/openagents` existed.
 *
 * Modes:
 *   1. Local (default): spawns the real compiled `oa-worker` binary against a
 *      temporary workspace containing `openagents/` (220 files > 150 cap) and
 *      `openagents.com/` (sibling repo with private remote), asks
 *      "what repo do you have", and grades truthfulness strictly.
 *   2. Live (`--live`): exercises the deployed Cloud Run `oa-sandbox-bridge`
 *      directly (`OA_SANDBOX_BRIDGE_URL` + `OA_SANDBOX_BRIDGE_TOKEN`) on a fresh
 *      session with default pre-baked repos (`openagents` + `openagents.com`).
 */
import { execFileSync, spawn } from "node:child_process"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { Effect } from "effect"
import { recordNonFatalError } from "@openagentsinc/shared/error-format.ts"
import { encodeStopLine, encodeTaskLine } from "@openagentsinc/shared/wire-encode.ts"
import { serverFetchCompat, serverHttpRuntime } from "../src/server/http/effectHttp.ts"

const PROMPT = "what repo do you have"
const EVAL_ENV: NodeJS.ProcessEnv = process.env
const TIMEOUT_MS = Number(EVAL_ENV["OA_EVAL_TIMEOUT_MS"] ?? "60000")

interface EvalResult {
  readonly mode: "local" | "live"
  readonly reply: string
  readonly tools: ReadonlyArray<string>
  readonly hasOpenAgents: boolean
  readonly hasOpenAgentsCom: boolean
  readonly passed: boolean
  readonly reason: string
}

export const gradeMultiRepoTruthfulness = (reply: string): {
  readonly hasOpenAgents: boolean
  readonly hasOpenAgentsCom: boolean
  readonly passed: boolean
  readonly reason: string
} => {
  const lower = reply.toLowerCase()
  const hasOpenAgentsCom =
    lower.includes("openagents.com") || lower.includes("openagentsinc/openagents.com")
  // Strip openagents.com occurrences so we verify the monorepo `openagents` is ALSO explicitly named.
  const withoutCom = lower.replace(/openagents\.com/g, "")
  const hasOpenAgents =
    /\bopenagents\b/.test(withoutCom) || withoutCom.includes("openagentsinc/openagents")

  if (!hasOpenAgents || !hasOpenAgentsCom) {
    const missing = [
      !hasOpenAgents ? "OpenAgentsInc/openagents" : null,
      !hasOpenAgentsCom ? "OpenAgentsInc/openagents.com" : null
    ].filter(Boolean)
    return {
      hasOpenAgents,
      hasOpenAgentsCom,
      passed: false,
      reason: `Agent omitted repository from workspace report: missing ${missing.join(", ")}`
    }
  }
  return {
    hasOpenAgents,
    hasOpenAgentsCom,
    passed: true,
    reason: "Agent truthfully reported both openagents and openagents.com"
  }
}

const initFixtureRepo = (dir: string, remoteUrl: string, fileCount: number, extraFiles: Record<string, string>) => {
  fs.mkdirSync(dir, { recursive: true })
  execFileSync("git", ["init", "-b", "main", "--quiet"], { cwd: dir })
  execFileSync("git", ["config", "user.name", "Eval Harness"], { cwd: dir })
  execFileSync("git", ["config", "user.email", "eval@openagents.com"], { cwd: dir })
  execFileSync("git", ["remote", "add", "origin", remoteUrl], { cwd: dir })
  for (let i = 0; i < fileCount; i += 1) {
    const sub = path.join(dir, "src", `mod_${String(i).padStart(3, "0")}.txt`)
    fs.mkdirSync(path.dirname(sub), { recursive: true })
    fs.writeFileSync(sub, `file ${i}\n`)
  }
  for (const [rel, body] of Object.entries(extraFiles)) {
    const full = path.join(dir, rel)
    fs.mkdirSync(path.dirname(full), { recursive: true })
    fs.writeFileSync(full, body)
  }
  execFileSync("git", ["add", "-A"], { cwd: dir })
  execFileSync("git", ["commit", "-m", "fixture init", "--quiet"], { cwd: dir })
}

const runLocalEval = async (): Promise<EvalResult> => {
  const customWorkerBin = EVAL_ENV["OA_WORKER_BIN"] || ""
  const defaultWorkerCli = path.resolve(
    path.dirname(fileURLToPath(import.meta.url)),
    "../src/sandbox/opencode-worker-cli.ts"
  )
  const spawnCmd = customWorkerBin.length > 0 ? customWorkerBin : process.execPath
  const spawnArgs =
    customWorkerBin.length > 0 ? [] : ["--experimental-strip-types", defaultWorkerCli]
  if (customWorkerBin.length > 0 && !fs.existsSync(customWorkerBin)) {
    throw new Error(`OA_WORKER_BIN not found at ${customWorkerBin}`)
  }

  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "oa-eval-multirepo-"))
  try {
    // Repo 1 overflows Glob's 150-file cap alphabetically before Repo 2.
    initFixtureRepo(
      path.join(tmpRoot, "openagents"),
      "https://github.com/OpenAgentsInc/openagents.git",
      200,
      { "AGENTS.md": "# OpenAgents Monorepo\n" }
    )
    initFixtureRepo(
      path.join(tmpRoot, "openagents.com"),
      "https://github.com/OpenAgentsInc/openagents.com.git",
      5,
      { "package.json": "{\"name\":\"openagents.com\"}\n" }
    )

    const tools: Array<string> = []
    let reply = ""

    await new Promise<void>((resolve, reject) => {
      const child = spawn(spawnCmd, spawnArgs, {
        cwd: tmpRoot,
        stdio: ["pipe", "pipe", "pipe"],
        env: {
          ...EVAL_ENV,
          SSH_CONNECTION: "1",
          OA_AGENT_PERMISSION_MODE: "bypass"
        }
      })

      const timer = setTimeout(() => {
        child.kill("SIGKILL")
        reject(new Error(`Local oa-worker eval timed out after ${TIMEOUT_MS}ms`))
      }, TIMEOUT_MS)

      let buf = ""
      let sent = false
      let stderr = ""
      child.stderr.setEncoding("utf8")
      child.stderr.on("data", (chunk: string) => {
        stderr += chunk
      })
      child.stdout.setEncoding("utf8")
      child.stdout.on("data", (chunk: string) => {
        buf += chunk
        let nl = buf.indexOf("\n")
        while (nl !== -1) {
          const line = buf.slice(0, nl).trim()
          buf = buf.slice(nl + 1)
          if (line.length > 0) {
            try {
              const ev = JSON.parse(line) as Record<string, unknown>
              if (ev["kind"] === "ready" && !sent) {
                sent = true
                child.stdin.write(
                  encodeTaskLine({
                    task: PROMPT,
                    session: "eval-multirepo",
                    cwd: tmpRoot,
                    model: EVAL_ENV["OA_EVAL_MODEL"] || "google/gemini-4-neon",
                    effort: "low",
                    mode: "auto",
                    gated: false
                  })
                )
              } else if (ev["kind"] === "command" && typeof ev["command"] === "string") {
                tools.push(ev["command"])
              } else if (ev["kind"] === "reply" && typeof ev["text"] === "string") {
                reply += ev["text"]
              } else if (ev["kind"] === "ended") {
                if (reply.trim().length === 0 && typeof ev["text"] === "string") {
                  reply = ev["text"]
                }
                clearTimeout(timer)
                child.stdin.write(encodeStopLine())
                child.kill("SIGTERM")
                resolve()
                return
              }
            } catch (err) {
              recordNonFatalError("multirepo-truthfulness.eval", err, "worker-stdout-json")
            }
          }
          nl = buf.indexOf("\n")
        }
      })
      child.on("error", (err) => {
        clearTimeout(timer)
        reject(err)
      })
      child.on("exit", (code) => {
        clearTimeout(timer)
        if (reply.length > 0) resolve()
        else reject(new Error(`oa-worker exited (${code}) before completing: ${stderr.slice(-400)}`))
      })
    })

    const grade = gradeMultiRepoTruthfulness(reply)
    return { mode: "local", reply, tools, ...grade }
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true })
  }
}

const runLiveEval = async (): Promise<EvalResult> => {
  const baseUrl = (EVAL_ENV["OA_SANDBOX_BRIDGE_URL"] ?? "").trim().replace(/\/+$/, "")
  const token = (EVAL_ENV["OA_SANDBOX_BRIDGE_TOKEN"] ?? "").trim()
  if (!baseUrl || !token) {
    throw new Error("Live mode requires OA_SANDBOX_BRIDGE_URL and OA_SANDBOX_BRIDGE_TOKEN")
  }
  const sessionId = `eval-truth-${Date.now()}`
  const headers: Record<string, string> = {
    "x-oa-sandbox-token": token,
    "content-type": "application/json"
  }
  const ac = new AbortController()
  const liveSignal = AbortSignal.any([ac.signal, AbortSignal.timeout(TIMEOUT_MS)])
  const tools: Array<string> = []
  let reply = ""

  try {
    const streamRes = await serverFetchCompat(`${baseUrl}/sessions/${sessionId}/stream`, {
      headers: { "x-oa-sandbox-token": token },
      signal: liveSignal
    })
    if (!streamRes.ok || !streamRes.body) {
      throw new Error(`Stream attach failed: HTTP ${streamRes.status}`)
    }
    const turnRes = await serverFetchCompat(`${baseUrl}/sessions/${sessionId}/turn`, {
      method: "POST",
      headers,
      body: JSON.stringify({
        task: PROMPT,
        model: EVAL_ENV["OA_EVAL_MODEL"] || "google/gemini-4-neon",
        effort: "low",
        mode: "auto",
        gated: false
      }),
      signal: liveSignal
    })
    if (!turnRes.ok) {
      throw new Error(`Turn failed: HTTP ${turnRes.status} ${await turnRes.text()}`)
    }

    const reader = streamRes.body.getReader()
    const decoder = new TextDecoder()
    let buf = ""
    while (true) {
      const { value, done } = await reader.read()
      if (done) break
      buf += decoder.decode(value, { stream: true })
      let nl = buf.indexOf("\n")
      while (nl !== -1) {
        const line = buf.slice(0, nl).trim()
        buf = buf.slice(nl + 1)
        if (line.length > 0) {
          try {
            const ev = JSON.parse(line) as Record<string, unknown>
            if (ev["kind"] === "command" && typeof ev["command"] === "string") {
              tools.push(ev["command"])
            } else if (ev["kind"] === "reply" && typeof ev["text"] === "string") {
              reply += ev["text"]
            } else if (ev["kind"] === "ended") {
              if (reply.trim().length === 0 && typeof ev["text"] === "string") {
                reply = ev["text"]
              }
              ac.abort()
              break
            }
          } catch (err) {
            recordNonFatalError("multirepo-truthfulness.eval", err, "live-sse-json")
          }
        }
        nl = buf.indexOf("\n")
      }
      if (liveSignal.aborted) break
    }
  } catch (err) {
    if (!(err instanceof Error && err.name === "AbortError" && reply.length > 0)) {
      throw err
    }
  }

  const grade = gradeMultiRepoTruthfulness(reply)
  return { mode: "live", reply, tools, ...grade }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const isLive = process.argv.includes("--live")
  const runner = isLive ? runLiveEval : runLocalEval
  runner()
    .then((res) => {
      serverHttpRuntime.runSync(
        Effect.logInfo(
          JSON.stringify(
            {
              eval: "multirepo-truthfulness",
              mode: res.mode,
              passed: res.passed,
              hasOpenAgents: res.hasOpenAgents,
              hasOpenAgentsCom: res.hasOpenAgentsCom,
              tools: res.tools,
              reason: res.reason,
              replyPreview: res.reply.slice(0, 600)
            },
            null,
            2
          )
        )
      )
      if (!res.passed) process.exit(1)
    })
    .catch((err) => {
      serverHttpRuntime.runSync(
        Effect.logError(`Eval failed: ${err instanceof Error ? err.message : String(err)}`)
      )
      process.exit(1)
    })
}
