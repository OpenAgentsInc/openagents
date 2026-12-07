#!/usr/bin/env node
// Firm reason: 3 (Rung 4 privacy-preserving local transcript replay & candidate miner benchmark — outputs ONLY aggregate hit rates, latency savings, and hashed/redacted cluster statistics, never raw user prompts).
import crypto from "node:crypto"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { QFastPathRouter } from "../../packages/agent/src/q/fastpath/router.ts"

function parseArgs(argv) {
  const out = {
    maxConversations: 80,
    coldTtftMs: 17_700,
    outJson: ""
  }
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i]
    if (a === "--max-conversations") out.maxConversations = Number(argv[++i])
    else if (a === "--cold-ttft-ms") out.coldTtftMs = Number(argv[++i])
    else if (a === "--out") out.outJson = argv[++i]
  }
  return out
}

function collectLocalUserPrompts(maxConversations) {
  const brainDir = path.join(os.homedir(), ".gemini", "antigravity", "brain")
  if (!fs.existsSync(brainDir)) return []
  const dirs = fs
    .readdirSync(brainDir, { withFileTypes: true })
    .filter((d) => d.isDirectory())
    .map((d) => {
      const full = path.join(brainDir, d.name, ".system_generated", "logs", "transcript.jsonl")
      if (!fs.existsSync(full)) return null
      return { full, mtimeMs: fs.statSync(full).mtimeMs }
    })
    .filter(Boolean)
    .sort((a, b) => b.mtimeMs - a.mtimeMs)
    .slice(0, maxConversations)

  const turns = []
  for (const entry of dirs) {
    try {
      const raw = fs.readFileSync(entry.full, "utf8")
      const lines = raw.split("\n")
      let turnIndex = 0
      for (const line of lines) {
        if (!line.trim()) continue
        const obj = JSON.parse(line)
        if ((obj.type || obj.role) !== "USER_INPUT") continue
        const rawText = String(obj.content || obj.text || "")
        const match = /<USER_REQUEST>\s*([\s\S]*?)\s*<\/USER_REQUEST>/.exec(rawText)
        const prompt = (match ? match[1] : rawText).trim()
        if (!prompt || prompt.length > 2000) continue
        turns.push({
          prompt,
          turnIndex,
          hasActiveSubgoals: turnIndex > 0
        })
        turnIndex += 1
      }
    } catch {
      // skip malformed log
    }
  }
  return turns
}

async function main() {
  const args = parseArgs(process.argv.slice(2))
  const turns = collectLocalUserPrompts(args.maxConversations)
  const router = new QFastPathRouter({ enabled: true, persistTelemetry: false, loadDiskPacks: false })

  let totalPrompts = 0
  let interceptedTotal = 0
  const byTier = {}
  const byRule = {}
  const shortFallthroughClusters = new Map()

  for (const t of turns) {
    totalPrompts += 1
    const outcome = await router.evaluate({
      prompt: t.prompt,
      turnIndex: t.turnIndex,
      hasAttachments: false,
      hasActiveSubgoals: t.hasActiveSubgoals,
      evalOrTbenchProfile: false,
      userBypassRequested: false,
      lookupContext: {
        cwd: process.cwd(),
        modelId: "agent-q/agent-q",
        profileId: "q-desktop",
        hostLabel: "This computer",
        creditsUsd: 0
      }
    })
    if (outcome.intercepted && outcome.receipt) {
      interceptedTotal += 1
      byTier[outcome.receipt.tier] = (byTier[outcome.receipt.tier] ?? 0) + 1
      byRule[outcome.receipt.ruleId] = (byRule[outcome.receipt.ruleId] ?? 0) + 1
    } else if (t.prompt.length <= 60) {
      // Hash normalized short fallthroughs to inspect repetition without leaking raw text!
      const norm = t.prompt.toLowerCase().replace(/[^a-z0-9\s]/g, "").replace(/\s+/g, " ").trim()
      if (norm.length > 0 && norm.split(" ").length <= 5) {
        const hash = crypto.createHash("sha256").update(norm).digest("hex").slice(0, 10)
        const cur = shortFallthroughClusters.get(hash) ?? { hash, wordCount: norm.split(" ").length, count: 0 }
        cur.count += 1
        shortFallthroughClusters.set(hash, cur)
      }
    }
  }

  const repeatedShortFallthroughs = [...shortFallthroughClusters.values()]
    .filter((c) => c.count >= 2)
    .sort((a, b) => b.count - a.count)
    .slice(0, 15)

  const report = {
    schema: "openagents.agent-q.fastpath-rung4-replay.v1",
    recordedAt: new Date().toISOString(),
    privacyNote: "Raw user prompts are never logged or exported; only aggregate counts and SHA-256 cluster hashes.",
    conversationsScanned: args.maxConversations,
    totalUserPrompts: totalPrompts,
    interceptedTotal,
    hitRatePct: totalPrompts > 0 ? Math.round((interceptedTotal / totalPrompts) * 10000) / 100 : 0,
    estimatedSavedSecAtColdBaseline: Math.round(((interceptedTotal * args.coldTtftMs) / 1000) * 10) / 10,
    byTier,
    byRule,
    repeatedShortFallthroughClusterCount: repeatedShortFallthroughs.length,
    topRepeatedShortFallthroughClusters: repeatedShortFallthroughs
  }

  if (args.outJson) {
    fs.mkdirSync(path.dirname(path.resolve(args.outJson)), { recursive: true })
    fs.writeFileSync(args.outJson, `${JSON.stringify(report, null, 2)}\n`, "utf8")
  }
  console.log(JSON.stringify(report, null, 2))
}

await main()
