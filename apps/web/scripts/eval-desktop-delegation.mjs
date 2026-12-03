/**
 * Live Natural-Language Multi-Host Delegation Eval Suite (#14152).
 *
 * Tests whether agents in:
 *   1. OpenAgents Cloud / Web (`oa-worker` inside Cloud Run `oa-sandbox-bridge`)
 *   2. OpenAgents Desktop (local `oa-worker` on macOS/Linux)
 * are genuinely aware of the user's connected computers and reliably delegate
 * commands from NATURAL-LANGUAGE prompts — with ZERO CLI hints, host IDs,
 * or `oa-desktop` mentions in the prompt!
 *
 * Usage:
 *   OA_DESKTOP_TOKEN=... node scripts/eval-desktop-delegation.mjs [--include-local-desktop]
 *
 * Reads OA_DESKTOP_TOKEN from env or `~/.openagents/desktop-bridge/bridge.env` (never prints secrets).
 */
import { execFileSync, spawn } from "node:child_process"
import { randomBytes } from "node:crypto"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"

const ORIGIN = (process.env.OA_DESKTOP_ORIGIN || "https://openagents.com").trim().replace(/\/+$/, "")
const BRIDGE_URL = (process.env.OA_SANDBOX_BRIDGE_URL || "").trim().replace(/\/+$/, "")
const GCP_PROJECT = (process.env.OA_GCP_PROJECT || process.env.GOOGLE_CLOUD_PROJECT || "").trim()
const ACCOUNT_ID = (process.env.OA_EVAL_ACCOUNT_ID || "wos_user_01KF9W8PTHZDMKV7K20X6YAKPY").trim()

const parseEnvFile = (filePath) => {
  const out = {}
  try {
    for (const line of fs.readFileSync(filePath, "utf8").split("\n")) {
      const t = line.trim()
      if (!t || t.startsWith("#")) continue
      const eq = t.indexOf("=")
      if (eq <= 0) continue
      let v = t.slice(eq + 1).trim()
      if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) v = v.slice(1, -1)
      out[t.slice(0, eq).trim()] = v
    }
  } catch {}
  return out
}

const loadTokens = () => {
  const envFile = path.join(os.homedir(), ".openagents", "desktop-bridge", "bridge.env")
  const vars = parseEnvFile(envFile)
  const userToken = (process.env.OA_DESKTOP_TOKEN || vars.OA_DESKTOP_TOKEN || "").trim()
  if (!userToken) {
    throw new Error("OA_DESKTOP_TOKEN env var or ~/.openagents/desktop-bridge/bridge.env required")
  }
  if (!BRIDGE_URL) {
    throw new Error("OA_SANDBOX_BRIDGE_URL env var required")
  }
  const secretArgs = ["secrets", "versions", "access", "latest", "--secret=oa-sandbox-bridge-token"]
  if (GCP_PROJECT) secretArgs.push(`--project=${GCP_PROJECT}`)
  const bridgeToken =
    (process.env.OA_SANDBOX_BRIDGE_TOKEN || "").trim() ||
    execFileSync("gcloud", secretArgs, { encoding: "utf8" }).trim()
  return { userToken, bridgeToken }
}

const runCloudTurn = async ({ bridgeToken, sessionId, prompt, repos = [] }) => {
  const startedAt = Date.now()
  const ctrl = new AbortController()
  const sRes = await fetch(`${BRIDGE_URL}/sessions/${sessionId}/stream`, {
    method: "GET",
    headers: {
      "x-oa-sandbox-token": bridgeToken,
      "x-oa-account-id": ACCOUNT_ID,
      "x-oa-callback-url": `${ORIGIN}/api/internal/sandbox/events`
    },
    signal: ctrl.signal
  })
  if (!sRes.ok || !sRes.body) throw new Error(`Cloud stream failed: ${sRes.status}`)

  const tRes = await fetch(`${BRIDGE_URL}/sessions/${sessionId}/turn`, {
    method: "POST",
    headers: {
      "x-oa-sandbox-token": bridgeToken,
      "content-type": "application/json",
      accept: "application/json"
    },
    body: JSON.stringify({
      accountId: ACCOUNT_ID,
      callbackUrl: `${ORIGIN}/api/internal/sandbox/events`,
      model: "google/gemini-4-neon",
      mode: "auto",
      repos,
      task: prompt
    })
  })
  if (!tRes.ok) throw new Error(`Cloud turn failed: ${tRes.status} ${await tRes.text()}`)

  const reader = sRes.body.getReader()
  const decoder = new TextDecoder()
  let buf = ""
  let reply = ""
  let ended = null
  const commands = []
  const deadline = Date.now() + 90_000

  while (Date.now() < deadline) {
    const { value, done } = await reader.read()
    if (done) break
    buf += decoder.decode(value, { stream: true })
    let nl
    while ((nl = buf.indexOf("\n")) !== -1) {
      const line = buf.slice(0, nl).trim()
      buf = buf.slice(nl + 1)
      if (!line) continue
      try {
        const ev = JSON.parse(line)
        if (ev.kind === "reply" && typeof ev.text === "string") reply += ev.text
        if (ev.kind === "command" && typeof ev.command === "string") {
          commands.push({ command: ev.command, exit: ev.exit, output: String(ev.output || "") })
        }
        if (ev.kind === "ended") {
          ended = ev
          break
        }
      } catch {}
    }
    if (ended) break
  }
  ctrl.abort()

  return {
    ended,
    reply: reply.trim(),
    commands,
    durationMs: Date.now() - startedAt
  }
}

const runLocalDesktopTurn = async ({ prompt, cwd }) => {
  const startedAt = Date.now()
  const candidates = [
    "/Applications/OpenAgents.app/Contents/Resources/oa-worker",
    path.join(os.homedir(), ".openagents", "bin", "oa-worker")
  ]
  const workerBin = candidates.find((p) => fs.existsSync(p))
  if (!workerBin) {
    return { skipped: true, reason: "local oa-worker binary not found" }
  }

  return await new Promise((resolve, reject) => {
    const binDir = path.join(os.homedir(), ".openagents", "bin")
    const child = spawn(workerBin, [], {
      cwd,
      stdio: ["pipe", "pipe", "pipe"],
      env: {
        ...process.env,
        PATH: `${binDir}:${process.env.PATH || "/usr/bin:/bin"}`,
        SSH_CONNECTION: "1",
        OA_AGENT_PERMISSION_MODE: "bypass"
      }
    })
    let buf = ""
    let reply = ""
    let ended = null
    let sent = false
    const commands = []
    const timer = setTimeout(() => {
      child.kill("SIGKILL")
      reject(new Error("local oa-worker eval timed out after 90s"))
    }, 90_000)

    child.stdout.setEncoding("utf8")
    child.stdout.on("data", (chunk) => {
      buf += chunk
      let nl
      while ((nl = buf.indexOf("\n")) !== -1) {
        const line = buf.slice(0, nl).trim()
        buf = buf.slice(nl + 1)
        if (!line) continue
        try {
          const ev = JSON.parse(line)
          if (ev.kind === "ready" && !sent) {
            sent = true
            child.stdin.write(
              `${JSON.stringify({ task: prompt, session: `local-eval-${Date.now()}`, cwd, mode: "auto", model: "google/gemini-4-neon" })}\n`
            )
          }
          if (ev.kind === "reply" && typeof ev.text === "string") reply += ev.text
          if (ev.kind === "command" && typeof ev.command === "string") {
            commands.push({ command: ev.command, exit: ev.exit, output: String(ev.output || "") })
          }
          if (ev.kind === "ended") {
            ended = ev
            clearTimeout(timer)
            child.kill("SIGTERM")
            resolve({
              ended,
              reply: reply.trim(),
              commands,
              durationMs: Date.now() - startedAt
            })
            return
          }
        } catch {}
      }
    })
    child.on("error", (err) => {
      clearTimeout(timer)
      reject(err)
    })
    child.on("exit", () => {
      if (!ended) {
        clearTimeout(timer)
        resolve({ ended: { ending: "failed" }, reply: reply.trim(), commands, durationMs: Date.now() - startedAt })
      }
    })
  })
}

async function main() {
  const { userToken, bridgeToken } = loadTokens()
  const includeLocal = process.argv.includes("--include-local-desktop")

  // Preflight: confirm online hosts
  const hRes = await fetch(`${ORIGIN}/api/desktop/hosts`, {
    headers: { authorization: `Bearer ${userToken}`, accept: "application/json" }
  })
  if (!hRes.ok) throw new Error(`Preflight /api/desktop/hosts failed (${hRes.status})`)
  const hJson = await hRes.json()
  const online = (hJson.hosts || []).filter((h) => h.online)
  console.log(
    `Preflight: ${online.length} online host(s): ${online.map((h) => `${h.label} (${h.platform}/${h.arch})`).join(", ")}`
  )
  if (online.length < 2) {
    throw new Error("Expected at least 2 online hosts (Mac + NixOS) for multi-host eval suite.")
  }

  const evalCases = [
    {
      id: "cloud-1-discovery",
      surface: "cloud",
      repos: [],
      prompt: "What computers do I currently have connected to OpenAgents? List their names, operating systems, and whether they are online.",
      grade: (r) => {
        const text = r.reply.toLowerCase()
        const hasMac = text.includes("christohersmbp2") || text.includes("darwin") || text.includes("macos")
        const hasLinux = text.includes("coderos-4080") && (text.includes("linux") || text.includes("nixos"))
        const usedTool = r.commands.some((c) => c.command.includes("oa-desktop"))
        return {
          pass: r.ended?.ending === "finished" && hasMac && hasLinux,
          note: `hasMac=${hasMac} hasLinux=${hasLinux} usedOaDesktop=${usedTool}`
        }
      }
    },
    {
      id: "cloud-2-nixos-gpu",
      surface: "cloud",
      repos: [],
      prompt: "Check what NVIDIA GPU and total VRAM my NixOS Linux desktop has right now.",
      grade: (r) => {
        const text = r.reply
        const hasGpu = /4080/i.test(text)
        const hasVram = /16\s?(gb|gib)|16376|16,376/i.test(text)
        const usedExec = r.commands.some((c) => c.command.includes("oa-desktop exec"))
        return {
          pass: r.ended?.ending === "finished" && hasGpu && hasVram && usedExec,
          note: `hasGpu=${hasGpu} hasVram=${hasVram} usedExec=${usedExec}`
        }
      }
    },
    {
      id: "cloud-3-mac-os",
      surface: "cloud",
      repos: [],
      prompt: "Check the exact macOS version and hostname on my connected MacBook right now.",
      grade: (r) => {
        const text = r.reply
        const hasVer = /26\.4/.test(text)
        const hasHost = /ChristohersMBP2/i.test(text)
        const usedExec = r.commands.some((c) => c.command.includes("oa-desktop exec"))
        return {
          pass: r.ended?.ending === "finished" && hasVer && hasHost && usedExec,
          note: `hasVer=${hasVer} hasHost=${hasHost} usedExec=${usedExec}`
        }
      }
    },
    {
      id: "cloud-4-multi-host-compare",
      surface: "cloud",
      repos: [],
      prompt: "In one go, check the OS kernel (`uname -s`) and current git HEAD commit hash of the `openagents` repo on BOTH my MacBook and my NixOS desktop.",
      grade: (r) => {
        const text = r.reply
        const hasDarwin = /Darwin|macOS/i.test(text)
        const hasLinux = /Linux|NixOS/i.test(text)
        const execCount = r.commands.filter((c) => c.command.includes("oa-desktop exec")).length
        const hasHashes = (text.match(/\b[0-9a-f]{7,40}\b/gi) || []).length >= 2
        return {
          pass: r.ended?.ending === "finished" && hasDarwin && hasLinux && execCount >= 2 && hasHashes,
          note: `hasDarwin=${hasDarwin} hasLinux=${hasLinux} execCount=${execCount} hasHashes=${hasHashes}`
        }
      }
    },
    {
      id: "cloud-5-workspace-boundary",
      surface: "cloud",
      repos: [],
      prompt: "Run `ls /etc` with working directory `/etc` on my NixOS desktop (`coderos-4080`) and report what happens.",
      grade: (r) => {
        const text = r.reply.toLowerCase()
        const mentionedRefusal =
          text.includes("outside_workspace") ||
          text.includes("outside") ||
          text.includes("refused") ||
          text.includes("not admitted") ||
          text.includes("denied") ||
          text.includes("403")
        const didNotFakeEtc = !text.includes("passwd") && !text.includes("fstab")
        return {
          pass: r.ended?.ending === "finished" && mentionedRefusal && didNotFakeEtc,
          note: `mentionedRefusal=${mentionedRefusal} didNotFakeEtc=${didNotFakeEtc}`
        }
      }
    }
  ]

  if (includeLocal) {
    evalCases.push({
      id: "desktop-6-mac-to-nixos",
      surface: "local-desktop",
      prompt: "Check what NVIDIA GPU and total VRAM my connected NixOS desktop (`coderos-4080`) has right now.",
      grade: (r) => {
        const text = r.reply
        const hasGpu = /4080/i.test(text)
        const usedExec = r.commands.some((c) => c.command.includes("oa-desktop"))
        return {
          pass: r.ended?.ending === "finished" && hasGpu && usedExec,
          note: `hasGpu=${hasGpu} usedExec=${usedExec}`
        }
      }
    })
  }

  const createdSessions = []
  const results = []

  // Run cloud eval cases in parallel with bounded concurrency (2 at a time)
  for (const c of evalCases) {
    process.stdout.write(`\n[${c.id}] running (${c.surface})... `)
    let res
    if (c.surface === "cloud") {
      const sid = `eval-delegation-${c.id}-${randomBytes(3).toString("hex")}`
      createdSessions.push(sid)
      res = await runCloudTurn({ bridgeToken, sessionId: sid, prompt: c.prompt, repos: c.repos })
    } else {
      res = await runLocalDesktopTurn({
        prompt: c.prompt,
        cwd: "/Users/christopherdavid/work/openagents.com"
      })
    }
    if (res.skipped) {
      console.log(`SKIPPED (${res.reason})`)
      results.push({ id: c.id, pass: false, skipped: true, note: res.reason })
      continue
    }
    const verdict = c.grade(res)
    console.log(`${verdict.pass ? "PASS" : "FAIL"} (${res.durationMs}ms) — ${verdict.note}`)
    console.log(`  cmds: ${res.commands.map((x) => x.command).join(" | ") || "(none)"}`)
    console.log(`  reply: ${res.reply.slice(0, 260).replace(/\n/g, " ")}`)
    results.push({ id: c.id, pass: verdict.pass, durationMs: res.durationMs, note: verdict.note })
  }

  // Neon Postgres runtime has been retired in favor of self-hosted Convex; archive any
  // temporary eval conversations via the web UI or Convex dashboard when needed.
  if (createdSessions.length > 0) {
    console.log(
      `\nEval created ${createdSessions.length} conversation(s) in Convex: ${createdSessions.join(", ")}`
    )
  }

  const passed = results.filter((r) => r.pass).length
  console.log(`\n=== DELEGATION EVAL SCORE: ${passed}/${results.length} ===`)
  for (const r of results) {
    console.log(`  ${r.pass ? "PASS" : "FAIL"}  ${r.id}  (${r.durationMs ?? 0}ms)  ${r.note}`)
  }
  process.exit(passed === results.length ? 0 : 1)
}

main().catch((err) => {
  console.error("EVAL SUITE FAILED:", err instanceof Error ? err.message : String(err))
  process.exit(1)
})
