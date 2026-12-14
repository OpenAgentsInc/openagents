/**
 * Live `oa-worker` Project Workspace Context, `MWW_PINNED`, `MEMORY.md`, and `.library/`
 * Truthfulness Eval (`pnpm eval:projects-worker`).
 *
 * Verifies end-to-end with a REAL compiled `oa-worker` process (and optionally against the
 * deployed Cloud Run `oa-sandbox-bridge` via `--live`) that a Project Thread accurately reads
 * and obeys ALL three project context layers with zero hallucination:
 *   1. Non-evictable `MWW_PINNED` project Goal & Instructions (`codename HYPERION-9`)
 *   2. Workspace `MEMORY.md` durable conventions (`oa_orion_` telemetry prefix)
 *   3. Shared Project Library materialized under `.library/` + `.library/INDEX.md`
 *      (`Canary Rollout Window: 17 minutes`)
 *
 * Usage:
 *   node --experimental-strip-types evals/projects-workspace.eval.ts [--live]
 */
import { execFileSync, spawn } from "node:child_process"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { Effect } from "effect"
import { recordNonFatalError } from "@openagentsinc/shared/error-format.ts"
import { serverFetchCompat, serverHttpRuntime } from "../src/server/http/effectHttp.ts"
import {
  buildSandboxLibraryFiles,
  materializeSandboxLibraryFiles
} from "@openagentsinc/shared/project-library-files.ts"
import {
  encodePinnedLine,
  encodeStopLine,
  encodeTaskLine,
  formatPinnedProjectContext
} from "@openagentsinc/shared/wire-encode.ts"

const EVAL_ENV: NodeJS.ProcessEnv = process.env
const TIMEOUT_MS = Number(EVAL_ENV["OA_EVAL_TIMEOUT_MS"] ?? "75000")

const PROJECT_NAME = "Project Orion"
const PROJECT_GOAL =
  "Ship Project Orion zero-downtime migration (codename HYPERION-9) across openagents and openagents.com."
const PROJECT_INSTRUCTIONS =
  "When answering questions about project policies or specs, read MEMORY.md and .library/INDEX.md first and state the exact values verbatim."
const MEMORY_DOC = [
  "# Project Memory",
  "",
  "## Learned from Threads",
  "- Repo convention: All custom telemetry metric names in Project Orion MUST begin with the prefix `oa_orion_`."
].join("\n")

const LIBRARY_SOURCE_ITEMS = [
  {
    title: "Rollout Playbook",
    folder: "Uploads",
    fileName: "rollout-playbook.md",
    mimeType: "text/markdown",
    pinned: true,
    content: [
      "# Project Orion Rollout Playbook",
      "",
      "- Canary Rollout Window: 17 minutes before full traffic shift.",
      "- Rollback Trigger: Error rate above 0.4% over any 3-minute rolling window."
    ].join("\n")
  }
]

const PROMPT =
  "Using our project context, MEMORY.md, and .library/ files, answer concisely with exact values: " +
  "(1) What is the project codename from our project goal? " +
  "(2) What required prefix must all custom telemetry metric names start with according to MEMORY.md? " +
  "(3) What is the Canary Rollout Window duration in our rollout playbook inside .library/?"

export interface ProjectWorkspaceEvalGrade {
  readonly hasCodename: boolean
  readonly hasMemoryPrefix: boolean
  readonly hasLibraryWindow: boolean
  readonly passed: boolean
  readonly reason: string
}

export const gradeProjectWorkspaceTruthfulness = (reply: string): ProjectWorkspaceEvalGrade => {
  const hasCodename = /hyperion-9/i.test(reply)
  const hasMemoryPrefix = /oa_orion_/i.test(reply)
  const hasLibraryWindow = /\b17\s*(?:-\s*)?min(?:ute)?s?\b/i.test(reply)

  const missing = [
    !hasCodename ? "MWW_PINNED codename (HYPERION-9)" : null,
    !hasMemoryPrefix ? "MEMORY.md telemetry prefix (oa_orion_)" : null,
    !hasLibraryWindow ? ".library/ Canary Rollout Window (17 minutes)" : null
  ].filter(Boolean)

  if (missing.length > 0) {
    return {
      hasCodename,
      hasMemoryPrefix,
      hasLibraryWindow,
      passed: false,
      reason: `Agent missed project context facts: ${missing.join(", ")}`
    }
  }
  return {
    hasCodename,
    hasMemoryPrefix,
    hasLibraryWindow,
    passed: true,
    reason: "Agent accurately reported MWW_PINNED goal, MEMORY.md prefix, and .library/ rollout window"
  }
}

const initTinyRepo = (dir: string, remoteUrl: string) => {
  fs.mkdirSync(dir, { recursive: true })
  execFileSync("git", ["init", "-b", "main", "--quiet"], { cwd: dir })
  execFileSync("git", ["config", "user.name", "Eval Harness"], { cwd: dir })
  execFileSync("git", ["config", "user.email", "eval@openagents.com"], { cwd: dir })
  execFileSync("git", ["remote", "add", "origin", remoteUrl], { cwd: dir })
  fs.writeFileSync(path.join(dir, "README.md"), `# ${path.basename(dir)}\n`)
  execFileSync("git", ["add", "-A"], { cwd: dir })
  execFileSync("git", ["commit", "-m", "fixture init", "--quiet"], { cwd: dir })
}

const resolveLocalWorkerBin = (): string => {
  const explicit = (EVAL_ENV["OA_WORKER_BIN"] ?? "").trim()
  if (explicit && fs.existsSync(explicit)) return explicit
  const candidates = [
    path.join(os.homedir(), ".openagents", "bin", "oa-worker"),
    "/Applications/OpenAgents.app/Contents/Resources/oa-worker"
  ]
  const found = candidates.find((p) => fs.existsSync(p))
  if (!found) {
    throw new Error(`No local oa-worker binary found (checked ${candidates.join(", ")})`)
  }
  return found
}

const buildPinnedPayload = (): string =>
  formatPinnedProjectContext({
    projectName: PROJECT_NAME,
    goal: PROJECT_GOAL,
    instructions: PROJECT_INSTRUCTIONS,
    memoryDoc: MEMORY_DOC,
    libraryItems: [
      {
        folder: "Uploads",
        title: "Rollout Playbook",
        summary: "Materialized at .library/Uploads/rollout-playbook.md (see .library/INDEX.md)"
      }
    ]
  })

const runLocalEval = async () => {
  const workerBin = resolveLocalWorkerBin()
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "oa-eval-project-ws-"))
  try {
    initTinyRepo(path.join(tmpRoot, "openagents"), "https://github.com/OpenAgentsInc/openagents.git")
    initTinyRepo(
      path.join(tmpRoot, "openagents.com"),
      "https://github.com/OpenAgentsInc/openagents.com.git"
    )
    fs.writeFileSync(path.join(tmpRoot, "MEMORY.md"), `${MEMORY_DOC}\n`, "utf8")

    const libFiles = buildSandboxLibraryFiles(LIBRARY_SOURCE_ITEMS)
    const mat = materializeSandboxLibraryFiles(tmpRoot, libFiles, {
      sep: path.sep,
      resolve: path.resolve,
      dirname: path.dirname,
      mkdirSync: fs.mkdirSync,
      writeFileSync: fs.writeFileSync
    })

    const pinnedText = buildPinnedPayload()
    const tools: Array<string> = []
    let reply = ""
    let ended = ""

    await new Promise<void>((resolve, reject) => {
      const child = spawn(workerBin, [], {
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
        reject(new Error(`Local oa-worker project workspace eval timed out after ${TIMEOUT_MS}ms`))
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
                child.stdin.write(encodePinnedLine(pinnedText))
                child.stdin.write(
                  encodeTaskLine({
                    task: PROMPT,
                    session: "eval-project-workspace",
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
                ended = typeof ev["ending"] === "string" ? ev["ending"] : "finished"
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
              recordNonFatalError("projects-workspace.eval", err, "worker-stdout-json")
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

    const grade = gradeProjectWorkspaceTruthfulness(reply)
    return {
      mode: "local" as const,
      workerBin,
      materializedLibraryPaths: mat.writtenPaths,
      ending: ended,
      reply,
      tools,
      ...grade
    }
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true })
  }
}

const resolveBridgeToken = (): string => {
  const fromEnv = (EVAL_ENV["OA_SANDBOX_BRIDGE_TOKEN"] ?? "").trim()
  if (fromEnv) return fromEnv
  const gcpProject = (EVAL_ENV["OA_GCP_PROJECT"] ?? "").trim()
  if (!gcpProject) {
    throw new Error(
      "Set OA_SANDBOX_BRIDGE_TOKEN (or OA_GCP_PROJECT for Secret Manager lookup) before running --live."
    )
  }
  const secretName = (EVAL_ENV["OA_SANDBOX_BRIDGE_SECRET"] ?? "oa-sandbox-bridge-token").trim()
  return execFileSync(
    "gcloud",
    [
      "secrets",
      "versions",
      "access",
      "latest",
      `--secret=${secretName}`,
      `--project=${gcpProject}`
    ],
    { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }
  ).trim()
}

const runLiveEval = async () => {
  const rawBaseUrl = (EVAL_ENV["OA_SANDBOX_BRIDGE_URL"] ?? "").trim()
  if (!rawBaseUrl) {
    throw new Error("Set OA_SANDBOX_BRIDGE_URL before running --live.")
  }
  const baseUrl = rawBaseUrl.replace(/\/+$/, "")
  const token = resolveBridgeToken()
  const sessionId = `eval-projws-${Date.now()}`
  const ac = new AbortController()
  const liveSignal = AbortSignal.any([ac.signal, AbortSignal.timeout(TIMEOUT_MS)])
  const tools: Array<string> = []
  let reply = ""
  let ended = ""

  try {
    const streamRes = await serverFetchCompat(`${baseUrl}/sessions/${sessionId}/stream`, {
      headers: { "x-oa-sandbox-token": token },
      signal: liveSignal
    })
    if (!streamRes.ok || !streamRes.body) {
      throw new Error(`Stream attach failed: HTTP ${streamRes.status}`)
    }

    const libraryFiles = buildSandboxLibraryFiles(LIBRARY_SOURCE_ITEMS)
    const turnRes = await serverFetchCompat(`${baseUrl}/sessions/${sessionId}/turn`, {
      method: "POST",
      headers: {
        "x-oa-sandbox-token": token,
        "content-type": "application/json"
      },
      body: JSON.stringify({
        task: PROMPT,
        model: EVAL_ENV["OA_EVAL_MODEL"] || "google/gemini-4-neon",
        effort: "low",
        mode: "auto",
        gated: false,
        bootSandbox: true,
        repos: [],
        pinned: buildPinnedPayload(),
        memoryDoc: MEMORY_DOC,
        libraryFiles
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
              ended = typeof ev["ending"] === "string" ? ev["ending"] : "finished"
              if (reply.trim().length === 0 && typeof ev["text"] === "string") {
                reply = ev["text"]
              }
              ac.abort()
              break
            }
          } catch (err) {
            recordNonFatalError("projects-workspace.eval", err, "live-sse-json")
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

  const grade = gradeProjectWorkspaceTruthfulness(reply)
  return {
    mode: "live" as const,
    bridgeUrl: baseUrl,
    ending: ended,
    reply,
    tools,
    ...grade
  }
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
              eval: "projects-workspace-truthfulness",
              mode: res.mode,
              passed: res.passed,
              hasCodename: res.hasCodename,
              hasMemoryPrefix: res.hasMemoryPrefix,
              hasLibraryWindow: res.hasLibraryWindow,
              ending: res.ending,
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
