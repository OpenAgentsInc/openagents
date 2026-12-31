import { Sandbox } from "@vercel/sandbox"
import { buildSandboxRunnerScript } from "./runnerScript.ts"
import type {
  BaseSnapshotMetadata,
  CloudAgentGitSummary,
  CloudAgentRecord,
  LiftedAgyAuthPayload
} from "./types.ts"

const BASE_SANDBOX_NAME = "oa-agy-base-v1"
const WORKSPACE_DIR = "/vercel/sandbox/workspace"
const RUNNER_DIR = "/vercel/sandbox/.oa-runner"
const QUEUE_DIR = `${RUNNER_DIR}/queue`
const SANDBOX_TIMEOUT_MS = 10 * 60 * 1000
const SNAPSHOT_RETENTION_MS = 7 * 24 * 60 * 60 * 1000

export interface CloudSandboxController {
  warmBaseSandbox(): Promise<BaseSnapshotMetadata>
  provisionAgentSandbox(params: {
    readonly record: CloudAgentRecord
    readonly auth: LiftedAgyAuthPayload
    readonly syncUrl: string
    readonly initialPrompt: string
    readonly baseSnapshot: BaseSnapshotMetadata | null
  }): Promise<{ readonly sandboxName: string }>
  steerAgentSandbox(params: {
    readonly record: CloudAgentRecord
    readonly auth: LiftedAgyAuthPayload
    readonly syncUrl: string
    readonly prompt: string
    readonly model?: string | undefined
    readonly interrupt?: boolean | undefined
  }): Promise<void>
  stopAgentSandbox(record: CloudAgentRecord): Promise<void>
  sleepAgentSandbox(record: CloudAgentRecord): Promise<void>
  extendAgentSandbox(record: CloudAgentRecord): Promise<void>
  getAgentSandboxDiff(record: CloudAgentRecord): Promise<{
    readonly gitSummary: CloudAgentGitSummary | null
    readonly fullDiff: string
  }>
  deleteAgentSandbox(record: CloudAgentRecord): Promise<void>
}

async function resolveSandboxHome(sandbox: Sandbox): Promise<string> {
  const res = await sandbox.runCommand({
    cmd: "bash",
    args: ["-lc", 'printf "%s" "$HOME"'],
    timeoutMs: 10_000
  })
  const home = (await res.stdout()).trim()
  return home || "/home/vercel-sandbox"
}

async function ensureAgyInstalled(sandbox: Sandbox): Promise<string> {
  const check = await sandbox.runCommand({
    cmd: "bash",
    args: [
      "-lc",
      'export PATH="$HOME/.local/bin:/usr/local/bin:$PATH"; command -v agy >/dev/null 2>&1 && agy --version'
    ],
    timeoutMs: 15_000
  })
  if (check.exitCode === 0) {
    const version = (await check.stdout()).trim()
    if (version) return version
  }

  const install = await sandbox.runCommand({
    cmd: "bash",
    args: [
      "-lc",
      'set -euo pipefail; curl -fsSL https://antigravity.google/cli/install.sh | bash; export PATH="$HOME/.local/bin:/usr/local/bin:$PATH"; agy --version'
    ],
    timeoutMs: 180_000
  })
  if (install.exitCode !== 0) {
    const stderr = (await install.stderr()).trim()
    const stdout = (await install.stdout()).trim()
    throw new Error(
      `Failed to install agy inside sandbox (exit ${String(install.exitCode)}): ${stderr || stdout}`
    )
  }
  const lines = (await install.stdout())
    .trim()
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean)
  return lines[lines.length - 1] ?? "installed"
}

async function hydrateAgyAuthInSandbox(
  sandbox: Sandbox,
  auth: LiftedAgyAuthPayload
): Promise<void> {
  const home = await resolveSandboxHome(sandbox)
  const dirs = [
    `${home}/.gemini/antigravity-cli`,
    `${home}/.gemini/antigravity-acp`,
    `${home}/.gemini/antigravity`,
    `${home}/.gemini/config`
  ]
  await sandbox.runCommand({
    cmd: "bash",
    args: ["-lc", `mkdir -p ${dirs.map((d) => `"${d}"`).join(" ")} && chmod 700 "${home}/.gemini"`],
    timeoutMs: 10_000
  })

  const tokenBuf = Buffer.from(auth.tokenPayloadJson, "utf8")
  const files: Array<{ readonly path: string; readonly content: Buffer }> = [
    { path: `${home}/.gemini/antigravity-cli/antigravity-oauth-token`, content: tokenBuf },
    { path: `${home}/.gemini/antigravity-cli/antigravity-oauth-token-unified`, content: tokenBuf },
    { path: `${home}/.gemini/antigravity-acp/antigravity-oauth-token`, content: tokenBuf },
    { path: `${home}/.gemini/antigravity/antigravity-oauth-token`, content: tokenBuf }
  ]
  if (auth.configJson && auth.configJson.trim()) {
    files.push({
      path: `${home}/.gemini/config/config.json`,
      content: Buffer.from(auth.configJson, "utf8")
    })
  }
  if (auth.githubToken && auth.githubToken.trim()) {
    const ghCredLine = `https://x-access-token:${auth.githubToken.trim()}@github.com\n`
    files.push({
      path: `${home}/.git-credentials`,
      content: Buffer.from(ghCredLine, "utf8")
    })
  }
  await sandbox.writeFiles(files)

  const chmodTargets = [
    `${home}/.gemini/antigravity-cli/antigravity-oauth-token`,
    `${home}/.gemini/antigravity-cli/antigravity-oauth-token-unified`,
    `${home}/.gemini/antigravity-acp/antigravity-oauth-token`,
    `${home}/.gemini/antigravity/antigravity-oauth-token`,
    ...(auth.githubToken && auth.githubToken.trim() ? [`${home}/.git-credentials`] : [])
  ]
  const gitUserName = auth.metadata.githubUser || "OpenAgents Cloud"
  const gitUserEmail = auth.metadata.email || "cloud-agent@openagents.com"
  const ghToken = auth.githubToken?.trim() || ""
  await sandbox.runCommand({
    cmd: "bash",
    args: [
      "-lc",
      [
        `chmod 600 ${chmodTargets.map((p) => `"${p}"`).join(" ")}`,
        `git config --global user.name "${gitUserName.replace(/"/g, "")}"`,
        `git config --global user.email "${gitUserEmail.replace(/"/g, "")}"`,
        ...(ghToken
          ? [
              `git config --global credential.helper "store --file ${home}/.git-credentials"`,
              `git config --global url."https://x-access-token:${ghToken}@github.com/".insteadOf "https://github.com/"`
            ]
          : [])
      ].join(" && ")
    ],
    timeoutMs: 10_000
  })
}

async function ensureRunnerRunning(
  sandbox: Sandbox,
  record: CloudAgentRecord,
  syncUrl: string,
  githubToken?: string | null
): Promise<void> {
  await sandbox.runCommand({
    cmd: "bash",
    args: ["-lc", `mkdir -p "${WORKSPACE_DIR}" "${QUEUE_DIR}"`],
    timeoutMs: 10_000
  })

  let existingConvId = record.agyConversationId
  try {
    const existingBuf = await sandbox.readFileToBuffer({ path: `${RUNNER_DIR}/state.json` })
    if (existingBuf) {
      const parsed = JSON.parse(existingBuf.toString("utf8")) as {
        readonly agyConversationId?: string | null | undefined
      }
      if (parsed.agyConversationId) {
        existingConvId = parsed.agyConversationId
      }
    }
  } catch (_firstBootErr) {
    existingConvId = record.agyConversationId
  }

  await sandbox.writeFiles([
    {
      path: `${RUNNER_DIR}/runner.mjs`,
      content: Buffer.from(buildSandboxRunnerScript(), "utf8")
    },
    {
      path: `${RUNNER_DIR}/state.json`,
      content: Buffer.from(
        JSON.stringify(
          {
            agentId: record.id,
            model: record.model,
            agyConversationId: existingConvId,
            syncUrl,
            runnerToken: record.runnerToken,
            workspaceDir: WORKSPACE_DIR
          },
          null,
          2
        ),
        "utf8"
      )
    }
  ])

  const aliveCheck = await sandbox.runCommand({
    cmd: "bash",
    args: [
      "-lc",
      `if [ -f "${RUNNER_DIR}/runner.pid" ] && kill -0 "$(cat "${RUNNER_DIR}/runner.pid")" 2>/dev/null; then echo ALIVE; else echo DEAD; fi`
    ],
    timeoutMs: 10_000
  })
  const alive = (await aliveCheck.stdout()).trim() === "ALIVE"
  if (!alive) {
    await sandbox.runCommand({
      cmd: "node",
      args: [`${RUNNER_DIR}/runner.mjs`],
      cwd: WORKSPACE_DIR,
      env: {
        AGY_CLI_FORCE_FILE_TOKEN_STORAGE: "1",
        AGY_ACP_FORCE_FILE_STORAGE: "1",
        AGY_CLI_DISABLE_AUTO_UPDATE: "true",
        SSH_CONNECTION: "127.0.0.1 0 127.0.0.1 0",
        GIT_TERMINAL_PROMPT: "0",
        ...(githubToken ? { GH_TOKEN: githubToken, GITHUB_TOKEN: githubToken } : {})
      },
      detached: true
    })
  }
}

async function enqueuePromptInSandbox(
  sandbox: Sandbox,
  prompt: string,
  model?: string,
  interrupt?: boolean
): Promise<void> {
  const filename = `${String(Date.now()).padStart(15, "0")}_${Math.random().toString(36).slice(2, 6)}.json`
  const writes: Array<{ readonly path: string; readonly content: Buffer }> = [
    {
      path: `${QUEUE_DIR}/${filename}`,
      content: Buffer.from(
        JSON.stringify({
          prompt,
          ...(model ? { model } : {}),
          enqueuedAt: new Date().toISOString()
        }),
        "utf8"
      )
    }
  ]
  if (interrupt) {
    writes.push({
      path: `${RUNNER_DIR}/interrupt.signal`,
      content: Buffer.from(new Date().toISOString(), "utf8")
    })
  }
  await sandbox.writeFiles(writes)
}

function isValidRepoUrl(repoUrl: string): boolean {
  try {
    const parsed = new URL(repoUrl)
    return parsed.protocol === "https:" || parsed.protocol === "http:"
  } catch (_err) {
    return false
  }
}

export class VercelSandboxController implements CloudSandboxController {
  async warmBaseSandbox(): Promise<BaseSnapshotMetadata> {
    const sandbox = await Sandbox.getOrCreate({
      name: BASE_SANDBOX_NAME,
      persistent: true,
      timeout: 15 * 60 * 1000,
      resources: { vcpus: 2 },
      resume: true,
      keepLastSnapshots: { count: 2, expiration: 0 }
    })
    const agyVersion = await ensureAgyInstalled(sandbox)
    const snapshot = await sandbox.snapshot({ expiration: 0 })
    return {
      sandboxName: BASE_SANDBOX_NAME,
      snapshotId: snapshot.snapshotId,
      agyVersion,
      updatedAt: new Date().toISOString()
    }
  }

  async provisionAgentSandbox(params: {
    readonly record: CloudAgentRecord
    readonly auth: LiftedAgyAuthPayload
    readonly syncUrl: string
    readonly initialPrompt: string
    readonly baseSnapshot: BaseSnapshotMetadata | null
  }): Promise<{ readonly sandboxName: string }> {
    const { record, auth, syncUrl, initialPrompt, baseSnapshot } = params
    const sandboxName = record.sandboxName
    let sandbox: Sandbox

    if (baseSnapshot?.snapshotId) {
      try {
        sandbox = await Sandbox.create({
          name: sandboxName,
          source: { type: "snapshot", snapshotId: baseSnapshot.snapshotId },
          persistent: true,
          timeout: SANDBOX_TIMEOUT_MS,
          resources: { vcpus: 2 },
          keepLastSnapshots: { count: 1, expiration: SNAPSHOT_RETENTION_MS }
        })
      } catch (_snapErr) {
        sandbox = await Sandbox.create({
          name: sandboxName,
          persistent: true,
          timeout: SANDBOX_TIMEOUT_MS,
          resources: { vcpus: 2 },
          keepLastSnapshots: { count: 1, expiration: SNAPSHOT_RETENTION_MS }
        })
      }
    } else {
      sandbox = await Sandbox.create({
        name: sandboxName,
        persistent: true,
        timeout: SANDBOX_TIMEOUT_MS,
        resources: { vcpus: 2 },
        keepLastSnapshots: { count: 1, expiration: SNAPSHOT_RETENTION_MS }
      })
    }

    await ensureAgyInstalled(sandbox)
    await hydrateAgyAuthInSandbox(sandbox, auth)

    if (record.repoUrl && isValidRepoUrl(record.repoUrl)) {
      const cloneRes = await sandbox.runCommand({
        cmd: "bash",
        args: [
          "-lc",
          `set -euo pipefail; rm -rf "${WORKSPACE_DIR}"; GIT_TERMINAL_PROMPT=0 git clone --depth 50 --single-branch "${record.repoUrl}" "${WORKSPACE_DIR}"`
        ],
        env: {
          GIT_TERMINAL_PROMPT: "0",
          ...(auth.githubToken ? { GH_TOKEN: auth.githubToken, GITHUB_TOKEN: auth.githubToken } : {})
        },
        timeoutMs: 120_000
      })
      if (cloneRes.exitCode !== 0) {
        const stderr = (await cloneRes.stderr()).trim()
        throw new Error(
          `Failed to clone ${record.repoUrl} (exit ${String(cloneRes.exitCode)}): ${stderr || "Ensure GitHub auth is synced via Re-sync Auth."}`
        )
      }
    } else {
      await sandbox.runCommand({
        cmd: "bash",
        args: [
          "-lc",
          `mkdir -p "${WORKSPACE_DIR}" && cd "${WORKSPACE_DIR}" && (git rev-parse --is-inside-work-tree >/dev/null 2>&1 || (git init -q && git config user.name "OpenAgents Cloud" && git config user.email "cloud-agent@openagents.com"))`
        ],
        timeoutMs: 15_000
      })
    }

    await ensureRunnerRunning(sandbox, record, syncUrl, auth.githubToken)
    await enqueuePromptInSandbox(sandbox, initialPrompt, record.model, false)
    return { sandboxName }
  }

  async steerAgentSandbox(params: {
    readonly record: CloudAgentRecord
    readonly auth: LiftedAgyAuthPayload
    readonly syncUrl: string
    readonly prompt: string
    readonly model?: string | undefined
    readonly interrupt?: boolean | undefined
  }): Promise<void> {
    const { record, auth, syncUrl, prompt, model, interrupt } = params
    const existing = await Sandbox.get({
      name: record.sandboxName,
      resume: false
    })
    if (existing.status === "running") {
      let fastPathDelivered = false
      try {
        await enqueuePromptInSandbox(existing, prompt, model ?? record.model, interrupt)
        await existing.extendTimeout(SANDBOX_TIMEOUT_MS).catch((_e) => false)
        const aliveCheck = await existing.runCommand({
          cmd: "bash",
          args: [
            "-lc",
            `if [ -f "${RUNNER_DIR}/runner.pid" ] && kill -0 "$(cat "${RUNNER_DIR}/runner.pid")" 2>/dev/null; then echo ALIVE; else echo DEAD; fi`
          ],
          timeoutMs: 8_000
        })
        if ((await aliveCheck.stdout()).trim() === "ALIVE") {
          fastPathDelivered = true
        }
      } catch (_fastPathErr) {
        fastPathDelivered = false
      }
      if (fastPathDelivered) {
        return
      }
    }

    const sandbox = await Sandbox.get({
      name: record.sandboxName,
      resume: true
    })
    await sandbox.extendTimeout(SANDBOX_TIMEOUT_MS).catch((_e) => false)
    await ensureAgyInstalled(sandbox)
    await hydrateAgyAuthInSandbox(sandbox, auth)
    await ensureRunnerRunning(sandbox, record, syncUrl, auth.githubToken)
    await enqueuePromptInSandbox(sandbox, prompt, model ?? record.model, interrupt)
  }

  async stopAgentSandbox(record: CloudAgentRecord): Promise<void> {
    const sandbox = await Sandbox.get({
      name: record.sandboxName,
      resume: false
    })
    if (sandbox.status !== "running") return
    await sandbox.writeFiles([
      {
        path: `${RUNNER_DIR}/stop.signal`,
        content: Buffer.from(new Date().toISOString(), "utf8")
      }
    ])
  }

  async sleepAgentSandbox(record: CloudAgentRecord): Promise<void> {
    try {
      const sandbox = await Sandbox.get({
        name: record.sandboxName,
        resume: false
      })
      if (sandbox.status === "running") {
        await sandbox.stop()
      }
    } catch (_sleepErr) {
      return
    }
  }

  async extendAgentSandbox(record: CloudAgentRecord): Promise<void> {
    try {
      const sandbox = await Sandbox.get({
        name: record.sandboxName,
        resume: false
      })
      if (sandbox.status === "running") {
        await sandbox.extendTimeout(SANDBOX_TIMEOUT_MS)
      }
    } catch (_extendErr) {
      return
    }
  }

  async getAgentSandboxDiff(record: CloudAgentRecord): Promise<{
    readonly gitSummary: CloudAgentGitSummary | null
    readonly fullDiff: string
  }> {
    try {
      const sandbox = await Sandbox.get({
        name: record.sandboxName,
        resume: false
      })
      if (sandbox.status !== "running") {
        return {
          gitSummary: record.gitSummary,
          fullDiff: record.gitSummary?.diffPreview ?? ""
        }
      }
      const res = await sandbox.runCommand({
        cmd: "bash",
        args: [
          "-lc",
          `cd "${WORKSPACE_DIR}" && echo "___BRANCH___" && (git rev-parse --abbrev-ref HEAD 2>/dev/null || echo "") && echo "___STATUS___" && (git status --short 2>/dev/null || true) && echo "___DIFF___" && (git diff 2>/dev/null || true)`
        ],
        timeoutMs: 15_000
      })
      const out = await res.stdout()
      const branchPart = out.split("___BRANCH___")[1]?.split("___STATUS___")[0]?.trim() || null
      const statusPart = out.split("___STATUS___")[1]?.split("___DIFF___")[0]?.trim() || ""
      const diffPart = out.split("___DIFF___")[1]?.trim() || ""
      const lines = statusPart ? statusPart.split(/\r?\n/).filter(Boolean) : []
      return {
        gitSummary: {
          branch: branchPart,
          statusShort: statusPart.slice(0, 4000),
          changedFiles: lines.length,
          diffPreview: diffPart.slice(0, 8000),
          updatedAt: new Date().toISOString()
        },
        fullDiff: diffPart.slice(0, 64_000)
      }
    } catch (_diffErr) {
      return {
        gitSummary: record.gitSummary,
        fullDiff: record.gitSummary?.diffPreview ?? ""
      }
    }
  }

  async deleteAgentSandbox(record: CloudAgentRecord): Promise<void> {
    try {
      const sandbox = await Sandbox.get({
        name: record.sandboxName,
        resume: false
      })
      await sandbox.stop()
    } catch (_deleteErr) {
      return
    }
  }
}
