#!/usr/bin/env node
/**
 * Sarah Local Voice Lab — 100% Zero-Python Psionic Metal Server
 *
 * Connects directly to native Psionic Apple Metal binaries:
 *   - Brain:  psionic-qwen4-serve (Qwen4-35B-A3B + MTP + live /v1/lora hot-swap on :8091)
 *   - Ear:    psionic-parakeet --gpu --json (Parakeet TDT 0.6B v3 Metal STT)
 *   - Voice:  Auto-detects native psionic-csm-serve on :8092 when available;
 *             otherwise uses offline macOS native speech (say -> WAV -> browser WebAudio DSP).
 *   - Lab DB: ~/.openagents/sarah-voice-lab/{feedback.jsonl, ab_votes.jsonl, clips/, psionic-harvest.json}
 *
 * Run:
 *   node --experimental-strip-types scripts/sarah-local-voice/server.ts
 */

import { execFile } from "node:child_process"
import crypto from "node:crypto"
import fs from "node:fs"
import http from "node:http"
import os from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { promisify } from "node:util"

const execFileAsync = promisify(execFile)

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = path.resolve(__dirname, "../..")
const HOME = os.homedir()

const PORT = Number.parseInt(process.env["SARAH_VOICE_LAB_PORT"] ?? "5180", 10) || 5180
const HOST = process.env["SARAH_VOICE_LAB_HOST"] ?? "127.0.0.1"
const QWEN4_URL = (process.env["PSIONIC_QWEN4_URL"] ?? "http://127.0.0.1:8091").replace(/\/$/, "")
const PSIONIC_CSM_URL = (process.env["PSIONIC_CSM_URL"] ?? "http://127.0.0.1:8092").replace(/\/$/, "")
const COHERE_ASR_URL = (process.env["PSIONIC_TRANSCRIBE_URL"] ?? "http://127.0.0.1:18090").replace(/\/$/, "")

const COHERE_ASR_BIN = path.join(HOME, ".openagents", "bin", "psionic-transcribe-serve")
const COHERE_ASR_MODEL = path.join(HOME, ".openagents", "models", "cohere-transcribe-2", "nano")
const PARAKEET_BIN = path.join(HOME, ".openagents", "bin", "psionic-parakeet")
const PARAKEET_MODEL = path.join(
  HOME,
  ".openagents",
  "models",
  "parakeet",
  "parakeet-tdt-0.6b-v3-541d1f99"
)
const QWEN4_MODELS_DIR = path.join(HOME, ".openagents", "models", "qwen4-35b-a3b")
const LAB_ROOT = path.join(HOME, ".openagents", "sarah-voice-lab")
const CLIPS_DIR = path.join(LAB_ROOT, "clips")
const ADAPTERS_DIR = path.join(LAB_ROOT, "adapters")
const FEEDBACK_JSONL = path.join(LAB_ROOT, "feedback.jsonl")
const AB_VOTES_JSONL = path.join(LAB_ROOT, "ab_votes.jsonl")
const HARVEST_JSON = path.join(LAB_ROOT, "psionic-harvest.json")
const SURGERY_ORDER_JSON = path.join(LAB_ROOT, "sarah-surgery-order.json")
const SOUL_MD_PATH = path.join(REPO_ROOT, "docs", "sarah", "SOUL.md")

for (const dir of [LAB_ROOT, CLIPS_DIR, ADAPTERS_DIR]) {
  fs.mkdirSync(dir, { recursive: true })
}

interface TurnHistoryItem {
  readonly role: "user" | "assistant"
  readonly content: string
}

interface DiscoveredLora {
  readonly id: string
  readonly label: string
  readonly path: string
  readonly sizeMb: number
  readonly format: "gguf" | "safetensors"
}

interface ProsodyMetrics {
  readonly durationSec: number
  readonly rms: number
  readonly rmsDb: number
  readonly f0MeanHz: number
  readonly f0StdHz: number
  readonly speechRatio: number
  readonly loudnessBucket: "silent" | "whisper_or_quiet" | "conversational" | "loud_or_excited"
}

interface FeedbackRecord {
  readonly id: string
  readonly createdAtIso: string
  readonly prompt: string
  readonly reply: string
  readonly rating: "good" | "bad" | "note"
  readonly tags: ReadonlyArray<string>
  readonly note: string
  readonly idealRewrite: string
  readonly loraId: string | null
  readonly loraScale: number
  readonly ttsEngine: string
  readonly ttsVoice: string
  readonly wavFile: string | null
  readonly parakeetWer: number | null
  readonly prosody: ProsodyMetrics | null
}

interface AbVoteRecord {
  readonly id: string
  readonly createdAtIso: string
  readonly prompt: string
  readonly winner: "A" | "B" | "tie" | "both_bad"
  readonly tags: ReadonlyArray<string>
  readonly note: string
  readonly takeA: {
    readonly configLabel: string
    readonly loraId: string | null
    readonly loraScale: number
    readonly reply: string
    readonly wavFile: string | null
    readonly ttftMs: number | null
  }
  readonly takeB: {
    readonly configLabel: string
    readonly loraId: string | null
    readonly loraScale: number
    readonly reply: string
    readonly wavFile: string | null
    readonly ttftMs: number | null
  }
}

let conversationHistory: Array<TurnHistoryItem> = []
let currentLoraScale = 1.0

function loadDefaultSoulPrompt(): string {
  try {
    if (fs.existsSync(SOUL_MD_PATH)) {
      const raw = fs.readFileSync(SOUL_MD_PATH, "utf8").trim()
      return `${raw}\n\nSPOKEN VOICE RULE: Reply in 1 to 2 crisp, natural spoken sentences (under 30 words unless asked to explain). Use contractions, zero markdown, zero bullets, zero corporate fluff.`
    }
  } catch {
    // fallback below
  }
  return "You are Sarah, OpenAgents' sharp, grounded, quick-witted senior-engineer voice partner. Speak in 1 to 2 crisp spoken sentences with contractions, zero markdown, zero customer-support filler."
}

function appendJsonl(filePath: string, row: unknown): void {
  fs.appendFileSync(filePath, `${JSON.stringify(row)}\n`, "utf8")
}

function readJsonl<T>(filePath: string, limit = 500): Array<T> {
  if (!fs.existsSync(filePath)) return []
  const lines = fs.readFileSync(filePath, "utf8").split("\n")
  const out: Array<T> = []
  for (const line of lines) {
    const trimmed = line.trim()
    if (!trimmed) continue
    try {
      out.push(JSON.parse(trimmed) as T)
    } catch {
      // skip malformed line
    }
  }
  return out.slice(-limit)
}

function discoverLoraAdapters(): Array<DiscoveredLora> {
  const found: Array<DiscoveredLora> = []
  const seen = new Set<string>()
  const scanRoots = [
    path.join(QWEN4_MODELS_DIR, "spellbreaker-lora"),
    QWEN4_MODELS_DIR,
    ADAPTERS_DIR
  ]

  function walk(dir: string, depth: number): void {
    if (depth > 2 || !fs.existsSync(dir)) return
    let entries: Array<fs.Dirent> = []
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true })
    } catch {
      return
    }
    for (const ent of entries) {
      const full = path.join(dir, ent.name)
      if (ent.isDirectory()) {
        if (ent.name !== "dflash2") walk(full, depth + 1)
        continue
      }
      const lower = ent.name.toLowerCase()
      const isLoraFile =
        (lower.endsWith(".gguf") && lower.includes("lora")) ||
        lower === "adapter_model.safetensors" ||
        (lower.endsWith(".safetensors") && lower.includes("lora"))
      if (!isLoraFile || seen.has(full)) continue
      seen.add(full)
      const stat = fs.statSync(full)
      const parentName = path.basename(path.dirname(full))
      const baseName = ent.name.replace(/\.(gguf|safetensors)$/i, "")
      const id =
        baseName === "adapter_model" ? `${parentName}-safetensors` : `${parentName}/${baseName}`
      found.push({
        id: id.replace(/[^a-zA-Z0-9._/-]/g, "-"),
        label:
          baseName === "spellbreaker-attention-lora"
            ? "Spellbreaker Attention LoRA (gguf_lora_v3 · #14548)"
            : `${parentName} / ${ent.name}`,
        path: full,
        sizeMb: Math.round((stat.size / (1024 * 1024)) * 10) / 10,
        format: lower.endsWith(".gguf") ? "gguf" : "safetensors"
      })
    }
  }

  for (const r of scanRoots) walk(r, 0)
  // Prefer .gguf adapters first
  found.sort((a, b) => (a.format === b.format ? a.label.localeCompare(b.label) : a.format === "gguf" ? -1 : 1))
  return found
}

function analyzeWavProsody(wavBuf: Buffer): ProsodyMetrics {
  if (wavBuf.length < 44 || wavBuf.subarray(0, 4).toString("ascii") !== "RIFF") {
    return {
      durationSec: 0,
      rms: 0,
      rmsDb: -96,
      f0MeanHz: 0,
      f0StdHz: 0,
      speechRatio: 0,
      loudnessBucket: "silent"
    }
  }
  const channels = wavBuf.readUInt16LE(22) || 1
  const sampleRate = wavBuf.readUInt32LE(24) || 16000
  const bitsPerSample = wavBuf.readUInt16LE(34) || 16
  // Locate "data" chunk cleanly
  let offset = 12
  let dataStart = 44
  let dataSize = wavBuf.length - 44
  while (offset + 8 <= wavBuf.length) {
    const id = wavBuf.subarray(offset, offset + 4).toString("ascii")
    const sz = wavBuf.readUInt32LE(offset + 4)
    if (id === "data") {
      dataStart = offset + 8
      dataSize = Math.min(sz, wavBuf.length - dataStart)
      break
    }
    offset += 8 + sz + (sz % 2)
  }

  const bytesPerSample = Math.max(1, bitsPerSample / 8)
  const frameBytes = bytesPerSample * channels
  const numSamples = Math.floor(dataSize / frameBytes)
  if (numSamples < 256) {
    return {
      durationSec: 0,
      rms: 0,
      rmsDb: -96,
      f0MeanHz: 0,
      f0StdHz: 0,
      speechRatio: 0,
      loudnessBucket: "silent"
    }
  }

  const mono = new Float32Array(numSamples)
  let sumSq = 0
  for (let i = 0; i < numSamples; i++) {
    let acc = 0
    for (let ch = 0; ch < channels; ch++) {
      const pos = dataStart + i * frameBytes + ch * bytesPerSample
      const sample = bitsPerSample === 16 ? wavBuf.readInt16LE(pos) / 32768 : 0
      acc += sample
    }
    const v = acc / channels
    mono[i] = v
    sumSq += v * v
  }

  const rms = Math.sqrt(sumSq / numSamples)
  const rmsDb = Math.round(20 * Math.log10(Math.max(rms, 1e-6)) * 100) / 100
  const durationSec = Math.round((numSamples / sampleRate) * 1000) / 1000

  // Lightweight 30ms autocorrelation F0 estimator (<2ms in V8)
  const frameLen = Math.max(128, Math.floor(sampleRate * 0.03))
  const hop = Math.max(64, Math.floor(sampleRate * 0.015))
  const minLag = Math.max(1, Math.floor(sampleRate / 420))
  const maxLag = Math.max(minLag + 1, Math.floor(sampleRate / 75))
  const energyThresh = Math.max(0.008, rms * 0.25)

  const f0Vals: Array<number> = []
  let activeFrames = 0
  let totalFrames = 0

  for (let start = 0; start + frameLen <= numSamples; start += hop) {
    totalFrames++
    let fSq = 0
    let fMean = 0
    for (let k = 0; k < frameLen; k++) {
      const s = mono[start + k] ?? 0
      fMean += s
      fSq += s * s
    }
    const fRms = Math.sqrt(fSq / frameLen)
    if (fRms < energyThresh) continue
    activeFrames++
    fMean /= frameLen

    let norm = 0
    for (let k = 0; k < frameLen; k++) {
      const c = (mono[start + k] ?? 0) - fMean
      norm += c * c
    }
    if (norm < 1e-8 || maxLag >= frameLen) continue

    let bestLag = -1
    let bestCorr = 0
    for (let lag = minLag; lag < maxLag; lag++) {
      let cSum = 0
      const lim = frameLen - lag
      for (let k = 0; k < lim; k++) {
        cSum += ((mono[start + k] ?? 0) - fMean) * ((mono[start + k + lag] ?? 0) - fMean)
      }
      const r = cSum / norm
      if (r > bestCorr) {
        bestCorr = r
        bestLag = lag
      }
    }
    if (bestLag > 0 && bestCorr >= 0.35) {
      f0Vals.push(sampleRate / bestLag)
    }
  }

  const f0MeanHz =
    f0Vals.length > 0
      ? Math.round((f0Vals.reduce((a, b) => a + b, 0) / f0Vals.length) * 10) / 10
      : 0
  const f0StdHz =
    f0Vals.length >= 2
      ? Math.round(
          Math.sqrt(f0Vals.reduce((a, b) => a + (b - f0MeanHz) ** 2, 0) / f0Vals.length) * 10
        ) / 10
      : 0
  const speechRatio = Math.round((activeFrames / Math.max(1, totalFrames)) * 1000) / 1000
  const loudnessBucket =
    rmsDb < -38 ? "whisper_or_quiet" : rmsDb > -18 ? "loud_or_excited" : "conversational"

  return {
    durationSec,
    rms: Math.round(rms * 100000) / 100000,
    rmsDb,
    f0MeanHz,
    f0StdHz,
    speechRatio,
    loudnessBucket
  }
}

function computeWer(reference: string, hypothesis: string): number {
  const clean = (s: string) =>
    s
      .toLowerCase()
      .replace(/[^a-z0-9'\s]/g, " ")
      .split(/\s+/)
      .filter(Boolean)
  const r = clean(reference)
  const h = clean(hypothesis)
  if (r.length === 0) return h.length === 0 ? 0 : 1
  const dp = Array.from({ length: h.length + 1 }, (_, j) => j)
  for (let i = 1; i <= r.length; i++) {
    let prev = dp[0] ?? 0
    dp[0] = i
    for (let j = 1; j <= h.length; j++) {
      const tmp = dp[j] ?? 0
      const cost = r[i - 1] === h[j - 1] ? 0 : 1
      dp[j] = Math.min((dp[j] ?? 0) + 1, (dp[j - 1] ?? 0) + 1, prev + cost)
      prev = tmp
    }
  }
  return Math.round(((dp[h.length] ?? 0) / r.length) * 10000) / 10000
}

function compileUserNotesDirective(): string {
  const feedback = readJsonl<FeedbackRecord>(FEEDBACK_JSONL, 120)
  const votes = readJsonl<AbVoteRecord>(AB_VOTES_JSONL, 120)
  const tagCounts = new Map<string, number>()
  const notes: Array<string> = []

  for (const row of feedback) {
    for (const t of row.tags) {
      if (t !== "great_take") tagCounts.set(t, (tagCounts.get(t) ?? 0) + 1)
    }
    if (row.note.trim()) {
      notes.push(`[${row.rating}] ${row.note.trim()}`)
    }
    if (row.idealRewrite.trim()) {
      notes.push(`[preferred rewrite for "${row.prompt.slice(0, 48)}"] ${row.idealRewrite.trim()}`)
    }
  }
  for (const v of votes) {
    for (const t of v.tags) {
      if (t !== "great_take") tagCounts.set(t, (tagCounts.get(t) ?? 0) + 1)
    }
    if (v.note.trim()) notes.push(`[A/B] ${v.note.trim()}`)
  }

  if (tagCounts.size === 0 && notes.length === 0) return ""
  const lines = ["[OWNER_VOICE_LAB_NOTES — APPLY IMMEDIATELY]"]
  if (tagCounts.size > 0) {
    const top = [...tagCounts.entries()]
      .sort((a, b) => b[1] - a[1])
      .slice(0, 6)
      .map(([k, n]) => `${k} (${n}x)`)
      .join(", ")
    lines.push(`Recurring dislikes to eliminate: ${top}.`)
  }
  for (const n of notes.slice(-10)) {
    lines.push(`- ${n}`)
  }
  return lines.join("\n")
}

interface SttResult {
  readonly text: string
  readonly latencyMs: number
  readonly backend: string
  readonly engine: "cohere-transcribe-2-nano" | "parakeet-tdt-0.6b-v3"
  readonly wpm: number | null
  readonly wordCount: number
}

async function probeCohereTranscribe(): Promise<Record<string, unknown> | null> {
  try {
    const res = await fetch(`${COHERE_ASR_URL}/health`, { signal: AbortSignal.timeout(1500) })
    if (!res.ok) return null
    return (await res.json()) as Record<string, unknown>
  } catch {
    return null
  }
}

async function transcribeWithCohere(
  wavBuf: Buffer,
  opts: { mode?: "clean" | "verbatim"; language?: string } = {}
): Promise<SttResult> {
  const mode = opts.mode === "verbatim" ? "verbatim" : "clean"
  const lang = (opts.language ?? "en").replace(/[^a-zA-Z0-9_-]/g, "") || "en"
  const t0 = performance.now()
  const res = await fetch(
    `${COHERE_ASR_URL}/v1/audio/transcriptions?language=${encodeURIComponent(lang)}&mode=${encodeURIComponent(mode)}&timestamps=1`,
    {
      method: "POST",
      headers: { "content-type": "audio/wav" },
      body: new Uint8Array(wavBuf),
      signal: AbortSignal.timeout(30_000)
    }
  )
  if (!res.ok) {
    throw new Error(`psionic-transcribe-serve HTTP ${res.status}`)
  }
  const parsed = (await res.json()) as {
    text?: string
    backend?: string
    timing?: { total_ms?: number }
    words?: Array<{ word?: string; start?: number; end?: number }>
  }
  const text = String(parsed.text ?? "").trim()
  const words = Array.isArray(parsed.words) ? parsed.words : []
  let wpm: number | null = null
  if (words.length >= 2) {
    const first = words[0]?.start
    const last = words[words.length - 1]?.end
    if (typeof first === "number" && typeof last === "number" && last > first + 0.15) {
      wpm = Math.round((words.length / (last - first)) * 60)
    }
  }
  return {
    text,
    latencyMs:
      typeof parsed.timing?.total_ms === "number"
        ? Math.round(parsed.timing.total_ms * 10) / 10
        : Math.round((performance.now() - t0) * 10) / 10,
    backend: String(parsed.backend ?? "metal"),
    engine: "cohere-transcribe-2-nano",
    wpm,
    wordCount: words.length || text.split(/\s+/).filter(Boolean).length
  }
}

async function transcribeWithPsionicParakeet(wavBuf: Buffer): Promise<SttResult> {
  if (!fs.existsSync(PARAKEET_BIN)) {
    throw new Error(`psionic-parakeet not found at ${PARAKEET_BIN}`)
  }
  const tmpPath = path.join(os.tmpdir(), `oa-parakeet-${crypto.randomUUID()}.wav`)
  fs.writeFileSync(tmpPath, wavBuf)
  const t0 = performance.now()
  try {
    const { stdout } = await execFileAsync(
      PARAKEET_BIN,
      ["transcribe", PARAKEET_MODEL, tmpPath, "--gpu", "--json"],
      { timeout: 30_000, maxBuffer: 4 * 1024 * 1024 }
    )
    const parsed = JSON.parse(stdout) as { text?: string; backend?: string }
    const text = String(parsed.text ?? "").trim()
    return {
      text,
      latencyMs: Math.round((performance.now() - t0) * 10) / 10,
      backend: String(parsed.backend ?? "metal"),
      engine: "parakeet-tdt-0.6b-v3",
      wpm: null,
      wordCount: text.split(/\s+/).filter(Boolean).length
    }
  } finally {
    try {
      fs.unlinkSync(tmpPath)
    } catch {
      // ignore
    }
  }
}

async function transcribeWav(
  wavBuf: Buffer,
  opts: { backend?: "cohere" | "parakeet"; mode?: "clean" | "verbatim"; language?: string } = {}
): Promise<SttResult> {
  if (opts.backend !== "parakeet") {
    const cohereUp = await probeCohereTranscribe()
    if (cohereUp?.["ok"] === true) {
      return transcribeWithCohere(wavBuf, opts)
    }
  }
  return transcribeWithPsionicParakeet(wavBuf)
}

async function probePsionicQwen4(): Promise<Record<string, unknown> | null> {
  try {
    const res = await fetch(`${QWEN4_URL}/health`, { signal: AbortSignal.timeout(2000) })
    if (!res.ok) return null
    return (await res.json()) as Record<string, unknown>
  } catch {
    return null
  }
}

async function probePsionicCsm(): Promise<Record<string, unknown> | null> {
  try {
    const res = await fetch(`${PSIONIC_CSM_URL}/health`, { signal: AbortSignal.timeout(1000) })
    if (!res.ok) return null
    return (await res.json()) as Record<string, unknown>
  } catch {
    return null
  }
}

async function psionicSetLora(opts: {
  action: "load" | "unload"
  path?: string
  id?: string
  scale?: number
}): Promise<Record<string, unknown>> {
  const payload =
    opts.action === "unload"
      ? { action: "unload" }
      : {
          action: "load",
          path: opts.path,
          id: opts.id ?? path.basename(opts.path ?? "lora"),
          scale: opts.scale ?? 1.0
        }
  const res = await fetch(`${QWEN4_URL}/v1/lora`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(20_000)
  })
  const json = (await res.json()) as Record<string, unknown>
  if (!res.ok || json["ok"] !== true) {
    throw new Error(String(json["error"] ?? `Psionic /v1/lora failed (${res.status})`))
  }
  currentLoraScale = opts.action === "load" ? Number(json["scale"] ?? opts.scale ?? 1.0) : 0
  return json
}

async function psionicQwen4Chat(opts: {
  userText: string
  systemPrompt: string
  temperature: number
  topP: number
  maxTokens: number
  reasoningEffort: "none" | "low" | "medium"
  includeHistory: boolean
  applyNotesLive: boolean
  userProsody?: ProsodyMetrics | null
  userWpm?: number | null
}): Promise<{
  readonly reply: string
  readonly ttftMs: number | null
  readonly decodeTokPerSec: number | null
  readonly totalMs: number
  readonly loraId: string | null
}> {
  const notesBlock = opts.applyNotesLive ? compileUserNotesDirective() : ""
  const prosodyBlock = opts.userProsody
    ? `\n[USER_VOICE_STATE: loudness=${opts.userProsody.loudnessBucket} (${opts.userProsody.rmsDb} dBFS), pitch=${opts.userProsody.f0MeanHz} Hz ±${opts.userProsody.f0StdHz} Hz${opts.userWpm ? `, pace=${opts.userWpm} WPM` : ""}]`
    : ""
  const fullSystem = [opts.systemPrompt.trim(), notesBlock, prosodyBlock].filter(Boolean).join("\n\n")

  const messages: Array<{ role: string; content: string }> = [{ role: "system", content: fullSystem }]
  if (opts.includeHistory) {
    for (const h of conversationHistory.slice(-10)) {
      messages.push({ role: h.role, content: h.content })
    }
  }
  messages.push({ role: "user", content: opts.userText })

  const t0 = performance.now()
  const res = await fetch(`${QWEN4_URL}/v1/chat/completions`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      model: "qwen4-35b-a3b",
      messages,
      temperature: opts.temperature,
      top_p: opts.topP,
      max_tokens: opts.maxTokens,
      reasoning_effort: opts.reasoningEffort
    }),
    signal: AbortSignal.timeout(90_000)
  })
  const raw = await res.text()
  if (!res.ok) {
    throw new Error(`psionic-qwen4-serve HTTP ${res.status}: ${raw.slice(0, 240)}`)
  }
  const data = JSON.parse(raw) as {
    choices?: Array<{ message?: { content?: string } }>
    psionic_metrics?: { ttftMs?: number; decodeTokPerSec?: number }
  }
  const reply = String(data.choices?.[0]?.message?.content ?? "").trim()
  const totalMs = Math.round((performance.now() - t0) * 10) / 10
  const health = await probePsionicQwen4()
  const loraId = typeof health?.["active_lora_id"] === "string" ? health["active_lora_id"] : null

  if (opts.includeHistory && reply) {
    conversationHistory.push({ role: "user", content: opts.userText })
    conversationHistory.push({ role: "assistant", content: reply })
    if (conversationHistory.length > 24) conversationHistory = conversationHistory.slice(-24)
  }

  return {
    reply,
    ttftMs: typeof data.psionic_metrics?.ttftMs === "number" ? Math.round(data.psionic_metrics.ttftMs) : null,
    decodeTokPerSec:
      typeof data.psionic_metrics?.decodeTokPerSec === "number"
        ? Math.round(data.psionic_metrics.decodeTokPerSec * 10) / 10
        : null,
    totalMs,
    loraId
  }
}

async function synthesizeOfflineWav(opts: {
  text: string
  voice: string
  rateWpm: number
  preferPsionicCsm: boolean
}): Promise<{
  readonly wavBuf: Buffer
  readonly engine: string
  readonly voice: string
  readonly latencyMs: number
  readonly prosody: ProsodyMetrics
}> {
  const cleanText = opts.text.replace(/[*_`#]/g, "").trim()
  const t0 = performance.now()

  // 1. If native zero-Python psionic-csm-serve is running on :8092, use it first!
  if (opts.preferPsionicCsm) {
    const csmHealth = await probePsionicCsm()
    if (csmHealth?.["ok"] === true) {
      const csmRes = await fetch(`${PSIONIC_CSM_URL}/v1/speak`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ text: cleanText, voice: opts.voice }),
        signal: AbortSignal.timeout(45_000)
      })
      if (csmRes.ok) {
        const wavBuf = Buffer.from(await csmRes.arrayBuffer())
        return {
          wavBuf,
          engine: "psionic-csm-metal",
          voice: opts.voice,
          latencyMs: Math.round((performance.now() - t0) * 10) / 10,
          prosody: analyzeWavProsody(wavBuf)
        }
      }
    }
  }

  // 2. Zero-Python offline macOS native speech (say -> 24kHz PCM16 RIFF WAV)
  const tmpWav = path.join(os.tmpdir(), `oa-say-${crypto.randomUUID()}.wav`)
  const safeVoice = opts.voice.replace(/[^a-zA-Z0-9 ()_-]/g, "") || "Samantha"
  const safeRate = Math.max(120, Math.min(260, Math.round(opts.rateWpm || 178)))
  try {
    await execFileAsync(
      "say",
      ["-v", safeVoice, "-r", String(safeRate), "-o", tmpWav, "--data-format=LEI16@24000", cleanText],
      { timeout: 20_000 }
    )
    const wavBuf = fs.readFileSync(tmpWav)
    return {
      wavBuf,
      engine: "macos-native-say",
      voice: safeVoice,
      latencyMs: Math.round((performance.now() - t0) * 10) / 10,
      prosody: analyzeWavProsody(wavBuf)
    }
  } finally {
    try {
      fs.unlinkSync(tmpWav)
    } catch {
      // ignore
    }
  }
}

function buildPsionicHarvestExport(): {
  readonly harvestPath: string
  readonly orderPath: string
  readonly chosenCount: number
  readonly rejectedCount: number
  readonly anchorCount: number
  readonly preview: Record<string, unknown>
} {
  const feedback = readJsonl<FeedbackRecord>(FEEDBACK_JSONL, 1000)
  const votes = readJsonl<AbVoteRecord>(AB_VOTES_JSONL, 1000)

  const chosen: Array<Record<string, unknown>> = []
  const rejected: Array<string> = []
  const anchors: Array<Record<string, unknown>> = []

  // 1. From direct turn feedback (good takes, bad takes, and owner ideal rewrites!)
  for (const row of feedback) {
    if (row.idealRewrite.trim()) {
      chosen.push({
        prompt: row.prompt,
        text: row.idealRewrite.trim(),
        effort: "none",
        slice: "sarah_voice_lab_rewrite",
        audn_verdict: "approve",
        weight: 1.5
      })
      rejected.push(row.reply)
    } else if (row.rating === "good" || row.tags.includes("great_take")) {
      chosen.push({
        prompt: row.prompt,
        text: row.reply,
        effort: "none",
        slice: "sarah_voice_lab_good",
        audn_verdict: "approve",
        weight: 1.0
      })
      anchors.push({ prompt: row.prompt, text: row.reply, effort: "none" })
    } else if (row.rating === "bad") {
      rejected.push(row.reply)
    }
  }

  // 2. From Blind A/B votes
  for (const v of votes) {
    if (v.winner === "A") {
      chosen.push({
        prompt: v.prompt,
        text: v.takeA.reply,
        effort: "none",
        slice: "sarah_voice_lab_ab",
        audn_verdict: "approve",
        weight: 1.25
      })
      rejected.push(v.takeB.reply)
    } else if (v.winner === "B") {
      chosen.push({
        prompt: v.prompt,
        text: v.takeB.reply,
        effort: "none",
        slice: "sarah_voice_lab_ab",
        audn_verdict: "approve",
        weight: 1.25
      })
      rejected.push(v.takeA.reply)
    } else if (v.winner === "both_bad") {
      rejected.push(v.takeA.reply, v.takeB.reply)
    }
  }

  const harvest = {
    schema: "psionic.qwen4.surgical-harvest.v1",
    generated_at_iso: new Date().toISOString(),
    source: "sarah-local-voice-lab",
    chosen,
    rejected,
    anchors,
    owner_notes: feedback
      .filter((r) => r.note.trim().length > 0 || r.tags.length > 0)
      .map((r) => ({
        created_at: r.createdAtIso,
        rating: r.rating,
        tags: r.tags,
        note: r.note,
        prompt: r.prompt,
        reply: r.reply,
        ideal_rewrite: r.idealRewrite,
        wav_file: r.wavFile
      }))
  }

  fs.writeFileSync(HARVEST_JSON, `${JSON.stringify(harvest, null, 2)}\n`, "utf8")

  const order = {
    contract: "behavioral-surgery-v1",
    job_id: `sarah_voice_lab_${Date.now()}`,
    model_family: "qwen4-35b-a3b",
    objective_profile: "zerosft-bounded-ipo-nullspace-v1",
    voice_prosody_profile: "zerosft-voice-prosody-ipo-nullspace-v1",
    target_allowlist: "attention-no-gate",
    var_keep: 0.85,
    max_rank: 32,
    max_rel_delta: 0.05,
    max_kl_nats: 0.1,
    harvest_file: HARVEST_JSON,
    counts: {
      chosen: chosen.length,
      rejected: rejected.length,
      anchors: anchors.length,
      feedback_rows: feedback.length,
      ab_votes: votes.length
    },
    psionic_commands: [
      `# 1. Pack harvest into zero-Python Qwen4 token pairs (248,320 vocab)`,
      `qwen4-surgical-pack --model ~/.openagents/models/qwen4-35b-a3b/Qwen4-35B-A3B-Q4_K_M.gguf --harvest ${HARVEST_JSON} --out-dir ~/.openagents/sarah-voice-lab/packed`,
      `# 2. Run zero-Python 40-layer Split-Margin Bounded-IPO surgery (bi_split_ipo_dpop, var_keep=0.85, r=32)`,
      `psionic-qwen4-tpu-train --full-40-layer --pairs ~/.openagents/sarah-voice-lab/packed/surgical_pairs.jsonl --out ~/.openagents/sarah-voice-lab/adapters/sarah-v1-lora.gguf`,
      `# 3. Hot-swap straight into local psionic-qwen4-serve (:8091) via /v1/lora with zero restart!`
    ]
  }
  fs.writeFileSync(SURGERY_ORDER_JSON, `${JSON.stringify(order, null, 2)}\n`, "utf8")

  return {
    harvestPath: HARVEST_JSON,
    orderPath: SURGERY_ORDER_JSON,
    chosenCount: chosen.length,
    rejectedCount: rejected.length,
    anchorCount: anchors.length,
    preview: order
  }
}

function sendJson(res: http.ServerResponse, status: number, payload: unknown): void {
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store"
  })
  res.end(JSON.stringify(payload))
}

async function readJsonBody(req: http.IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Array<Buffer> = []
  let total = 0
  for await (const chunk of req) {
    const b = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
    total += b.length
    if (total > 24 * 1024 * 1024) throw new Error("Request body exceeds 24 MB")
    chunks.push(b)
  }
  const raw = Buffer.concat(chunks).toString("utf8").trim()
  if (!raw) return {}
  return JSON.parse(raw) as Record<string, unknown>
}

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url ?? "/", `http://${HOST}:${PORT}`)

    // Serve UI
    if (req.method === "GET" && (url.pathname === "/" || url.pathname === "/index.html")) {
      const htmlPath = path.join(__dirname, "index.html")
      res.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" })
      res.end(fs.readFileSync(htmlPath, "utf8"))
      return
    }

    // Serve saved audio clip WAVs
    if (req.method === "GET" && url.pathname.startsWith("/api/clips/")) {
      const fname = path.basename(url.pathname.slice("/api/clips/".length))
      const full = path.join(CLIPS_DIR, fname)
      if (!fname.endsWith(".wav") || !fs.existsSync(full)) {
        sendJson(res, 404, { ok: false, error: "Clip not found" })
        return
      }
      res.writeHead(200, { "content-type": "audio/wav", "cache-control": "no-store" })
      res.end(fs.readFileSync(full))
      return
    }

    if (req.method === "GET" && url.pathname === "/api/status") {
      const [qwen4Health, csmHealth, cohereHealth] = await Promise.all([
        probePsionicQwen4(),
        probePsionicCsm(),
        probeCohereTranscribe()
      ])
      const adapters = discoverLoraAdapters()
      const feedback = readJsonl<FeedbackRecord>(FEEDBACK_JSONL, 500)
      const abVotes = readJsonl<AbVoteRecord>(AB_VOTES_JSONL, 500)
      sendJson(res, 200, {
        ok: true,
        zeroPython: true,
        costUsd: 0.0,
        qwen4Online: qwen4Health !== null,
        qwen4Health,
        csmOnline: csmHealth?.["ok"] === true,
        csmHealth,
        cohereOnline: cohereHealth?.["ok"] === true,
        cohereHealth,
        cohereInstalled: fs.existsSync(COHERE_ASR_BIN) && fs.existsSync(COHERE_ASR_MODEL),
        parakeetReady: fs.existsSync(PARAKEET_BIN) && fs.existsSync(PARAKEET_MODEL),
        defaultSttBackend: cohereHealth?.["ok"] === true ? "cohere" : "parakeet",
        adapters,
        currentLoraScale,
        defaultSoulPrompt: loadDefaultSoulPrompt(),
        notesDirective: compileUserNotesDirective(),
        stats: {
          feedbackCount: feedback.length,
          goodCount: feedback.filter((f) => f.rating === "good" || f.tags.includes("great_take")).length,
          badCount: feedback.filter((f) => f.rating === "bad").length,
          rewriteCount: feedback.filter((f) => f.idealRewrite.trim().length > 0).length,
          abVoteCount: abVotes.length,
          historyTurns: Math.floor(conversationHistory.length / 2)
        }
      })
      return
    }

    if (req.method === "POST" && url.pathname === "/api/lora") {
      const body = await readJsonBody(req)
      const action = body["action"] === "unload" ? "unload" : "load"
      const result = await psionicSetLora({
        action,
        ...(typeof body["path"] === "string" ? { path: body["path"] } : {}),
        ...(typeof body["id"] === "string" ? { id: body["id"] } : {}),
        ...(typeof body["scale"] === "number" ? { scale: body["scale"] } : {})
      })
      sendJson(res, 200, result)
      return
    }

    if (req.method === "POST" && url.pathname === "/api/reset") {
      conversationHistory = []
      sendJson(res, 200, { ok: true })
      return
    }

    if (req.method === "POST" && url.pathname === "/api/turn") {
      const body = await readJsonBody(req)
      const tTotal = performance.now()
      let userText = typeof body["text"] === "string" ? body["text"].trim() : ""
      let sttRes: SttResult | null = null
      let userProsody: ProsodyMetrics | null = null
      const sttBackend: "cohere" | "parakeet" = body["sttBackend"] === "parakeet" ? "parakeet" : "cohere"
      const sttMode: "clean" | "verbatim" = body["sttMode"] === "verbatim" ? "verbatim" : "clean"

      if (typeof body["audioWavBase64"] === "string" && body["audioWavBase64"].length > 0) {
        const wavIn = Buffer.from(body["audioWavBase64"], "base64")
        userProsody = analyzeWavProsody(wavIn)
        sttRes = await transcribeWav(wavIn, { backend: sttBackend, mode: sttMode, language: "en" })
        if (!userText) userText = sttRes.text
      }
      if (!userText) {
        sendJson(res, 400, { ok: false, error: "Provide text or audible microphone WAV." })
        return
      }

      const llm = await psionicQwen4Chat({
        userText,
        systemPrompt:
          typeof body["systemPrompt"] === "string" && body["systemPrompt"].trim()
            ? body["systemPrompt"]
            : loadDefaultSoulPrompt(),
        temperature: typeof body["temperature"] === "number" ? body["temperature"] : 0.45,
        topP: typeof body["topP"] === "number" ? body["topP"] : 0.9,
        maxTokens: typeof body["maxTokens"] === "number" ? body["maxTokens"] : 96,
        reasoningEffort:
          body["reasoningEffort"] === "low" || body["reasoningEffort"] === "medium"
            ? body["reasoningEffort"]
            : "none",
        includeHistory: body["includeHistory"] !== false,
        applyNotesLive: body["applyNotesLive"] !== false,
        userProsody,
        userWpm: sttRes?.wpm ?? null
      })

      const synth = await synthesizeOfflineWav({
        text: llm.reply || "Got it.",
        voice: typeof body["ttsVoice"] === "string" ? body["ttsVoice"] : "Samantha",
        rateWpm: typeof body["ttsRateWpm"] === "number" ? body["ttsRateWpm"] : 178,
        preferPsionicCsm: body["preferPsionicCsm"] !== false
      })

      const turnId = `turn-${Date.now()}-${crypto.randomBytes(3).toString("hex")}`
      const wavFile = `${turnId}.wav`
      fs.writeFileSync(path.join(CLIPS_DIR, wavFile), synth.wavBuf)

      let sttWer: number | null = null
      if (body["runParakeetCheck"] === true || body["runWerCheck"] === true) {
        try {
          const rt = await transcribeWav(synth.wavBuf, { backend: sttBackend, mode: "clean", language: "en" })
          sttWer = computeWer(llm.reply, rt.text)
        } catch {
          sttWer = null
        }
      }

      sendJson(res, 200, {
        ok: true,
        zeroPython: true,
        costUsd: 0.0,
        turnId,
        userText,
        reply: llm.reply,
        stt: sttRes,
        userProsody,
        llm,
        tts: {
          engine: synth.engine,
          voice: synth.voice,
          latencyMs: synth.latencyMs,
          prosody: synth.prosody
        },
        parakeetWer: sttWer,
        sttWer,
        wavFile,
        audioUrl: `/api/clips/${wavFile}`,
        loraScale: currentLoraScale,
        totalMs: Math.round((performance.now() - tTotal) * 10) / 10
      })
      return
    }

    if (req.method === "POST" && url.pathname === "/api/ab-generate") {
      const body = await readJsonBody(req)
      const prompt = typeof body["prompt"] === "string" ? body["prompt"].trim() : ""
      if (!prompt) {
        sendJson(res, 400, { ok: false, error: "Prompt is required for A/B generation." })
        return
      }
      const systemPrompt =
        typeof body["systemPrompt"] === "string" && body["systemPrompt"].trim()
          ? body["systemPrompt"]
          : loadDefaultSoulPrompt()
      const ttsVoice = typeof body["ttsVoice"] === "string" ? body["ttsVoice"] : "Samantha"
      const ttsRateWpm = typeof body["ttsRateWpm"] === "number" ? body["ttsRateWpm"] : 178

      const adapters = discoverLoraAdapters()
      const chosenLoraPath =
        typeof body["loraPath"] === "string" && body["loraPath"].trim()
          ? body["loraPath"].trim()
          : adapters[0]?.path ?? ""
      const loraScaleA = typeof body["scaleA"] === "number" ? body["scaleA"] : 0.0
      const loraScaleB = typeof body["scaleB"] === "number" ? body["scaleB"] : 1.0

      const specs = [
        {
          label: loraScaleA <= 0.001 ? "Base Qwen4-35B (No LoRA)" : `LoRA scale=${loraScaleA.toFixed(2)}`,
          useLora: loraScaleA > 0.001 && Boolean(chosenLoraPath),
          scale: loraScaleA
        },
        {
          label:
            loraScaleB <= 0.001 || !chosenLoraPath
              ? "Base Qwen4-35B (Alt temp)"
              : `${path.basename(chosenLoraPath)} (scale=${loraScaleB.toFixed(2)})`,
          useLora: loraScaleB > 0.001 && Boolean(chosenLoraPath),
          scale: loraScaleB
        }
      ]
      // Blind shuffle so owner doesn't know which slot is A vs B until after voting
      const flip = crypto.randomInt(0, 2) === 1
      const ordered = flip ? [specs[1]!, specs[0]!] : [specs[0]!, specs[1]!]

      const results = []
      for (let i = 0; i < ordered.length; i++) {
        const sp = ordered[i]!
        if (sp.useLora) {
          await psionicSetLora({ action: "load", path: chosenLoraPath, id: path.basename(chosenLoraPath), scale: sp.scale })
        } else {
          await psionicSetLora({ action: "unload" })
        }
        const llm = await psionicQwen4Chat({
          userText: prompt,
          systemPrompt,
          temperature: 0.55,
          topP: 0.9,
          maxTokens: 96,
          reasoningEffort: "none",
          includeHistory: false,
          applyNotesLive: true
        })
        const synth = await synthesizeOfflineWav({
          text: llm.reply || "Got it.",
          voice: ttsVoice,
          rateWpm: ttsRateWpm,
          preferPsionicCsm: true
        })
        const wavFile = `ab-${Date.now()}-${i}-${crypto.randomBytes(2).toString("hex")}.wav`
        fs.writeFileSync(path.join(CLIPS_DIR, wavFile), synth.wavBuf)
        results.push({
          configLabel: sp.label,
          loraId: llm.loraId,
          loraScale: sp.useLora ? sp.scale : 0,
          reply: llm.reply,
          ttftMs: llm.ttftMs,
          wavFile,
          audioUrl: `/api/clips/${wavFile}`
        })
      }

      sendJson(res, 200, {
        ok: true,
        prompt,
        takeA: results[0],
        takeB: results[1]
      })
      return
    }

    if (req.method === "POST" && url.pathname === "/api/feedback") {
      const body = await readJsonBody(req)
      const record: FeedbackRecord = {
        id: `fb-${Date.now()}-${crypto.randomBytes(3).toString("hex")}`,
        createdAtIso: new Date().toISOString(),
        prompt: String(body["prompt"] ?? ""),
        reply: String(body["reply"] ?? ""),
        rating: body["rating"] === "good" || body["rating"] === "bad" ? body["rating"] : "note",
        tags: Array.isArray(body["tags"]) ? body["tags"].map(String) : [],
        note: String(body["note"] ?? ""),
        idealRewrite: String(body["idealRewrite"] ?? ""),
        loraId: typeof body["loraId"] === "string" ? body["loraId"] : null,
        loraScale: typeof body["loraScale"] === "number" ? body["loraScale"] : currentLoraScale,
        ttsEngine: String(body["ttsEngine"] ?? "macos-native-say"),
        ttsVoice: String(body["ttsVoice"] ?? "Samantha"),
        wavFile: typeof body["wavFile"] === "string" ? body["wavFile"] : null,
        parakeetWer: typeof body["parakeetWer"] === "number" ? body["parakeetWer"] : null,
        prosody: (body["prosody"] as ProsodyMetrics | null) ?? null
      }
      appendJsonl(FEEDBACK_JSONL, record)
      sendJson(res, 200, { ok: true, record, notesDirective: compileUserNotesDirective() })
      return
    }

    if (req.method === "POST" && url.pathname === "/api/ab-vote") {
      const body = await readJsonBody(req)
      const winner =
        body["winner"] === "A" ||
        body["winner"] === "B" ||
        body["winner"] === "tie" ||
        body["winner"] === "both_bad"
          ? body["winner"]
          : "tie"
      const record: AbVoteRecord = {
        id: `abv-${Date.now()}-${crypto.randomBytes(3).toString("hex")}`,
        createdAtIso: new Date().toISOString(),
        prompt: String(body["prompt"] ?? ""),
        winner,
        tags: Array.isArray(body["tags"]) ? body["tags"].map(String) : [],
        note: String(body["note"] ?? ""),
        takeA: body["takeA"] as AbVoteRecord["takeA"],
        takeB: body["takeB"] as AbVoteRecord["takeB"]
      }
      appendJsonl(AB_VOTES_JSONL, record)
      sendJson(res, 200, { ok: true, record, notesDirective: compileUserNotesDirective() })
      return
    }

    if (req.method === "GET" && url.pathname === "/api/notes") {
      const feedback = readJsonl<FeedbackRecord>(FEEDBACK_JSONL, 200).reverse()
      const abVotes = readJsonl<AbVoteRecord>(AB_VOTES_JSONL, 200).reverse()
      sendJson(res, 200, {
        ok: true,
        feedback,
        abVotes,
        notesDirective: compileUserNotesDirective()
      })
      return
    }

    if (req.method === "POST" && url.pathname === "/api/export-psionic-harvest") {
      const exported = buildPsionicHarvestExport()
      sendJson(res, 200, { ok: true, ...exported })
      return
    }

    sendJson(res, 404, { ok: false, error: `Not found: ${url.pathname}` })
  } catch (err) {
    sendJson(res, 500, {
      ok: false,
      error: err instanceof Error ? err.message : String(err)
    })
  }
})

server.listen(PORT, HOST, () => {
  console.log(`[sarah-local-voice] 100% Zero-Python Psionic Voice Lab listening at http://${HOST}:${PORT}`)
  console.log(
    `[sarah-local-voice] Qwen4-35B Metal: ${QWEN4_URL} | Cohere Transcribe 2 Nano: ${COHERE_ASR_URL} | Parakeet fallback: ${PARAKEET_BIN}`
  )
})
