#!/usr/bin/env node
/**
 * Sarah Local Voice Lab — 100% Zero-Python Local Neural Voice Server
 *
 * Connects directly to native Apple Metal binaries (zero Python):
 *   - Brain:  psionic-qwen4-serve (Qwen4-35B-A3B + MTP + live /v1/lora hot-swap on :8091)
 *   - Ear:    psionic-transcribe-serve (Cohere Transcribe 2 Nano Q8_0 Metal on :18090)
 *             with psionic-parakeet Metal fallback
 *   - Voice:  Orpheus-3B Q8_0 Metal (llama-server on :8092) + SNAC 24 kHz ONNX (onnxruntime-node)
 *             — Apache-2.0 expressive human voices (tara/leah/jess/mia/zoe/leo/dan/zac) with
 *             inline <laugh>/<chuckle>/<sigh>/<gasp> tags; auto-detects psionic-csm-serve on :8092;
 *             falls back to macOS say only when :8092 is offline or explicitly selected.
 *   - Lab DB: ~/.openagents/sarah-voice-lab/{feedback.jsonl, ab_votes.jsonl, clips/, psionic-harvest.json}
 *
 * Run:
 *   node --experimental-strip-types scripts/sarah-local-voice/server.ts
 */

import { execFile } from "node:child_process"
import crypto from "node:crypto"
import fs from "node:fs"
import http from "node:http"
import { createRequire } from "node:module"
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
const SPEECH_URL = (
  process.env["ORPHEUS_URL"] ??
  process.env["PSIONIC_ORPHEUS_URL"] ??
  "http://127.0.0.1:8092"
).replace(/\/$/, "")
const PSIONIC_CSM_URL = (process.env["PSIONIC_CSM_URL"] ?? "http://127.0.0.1:8093").replace(/\/$/, "")
const COHERE_ASR_URL = (process.env["PSIONIC_TRANSCRIBE_URL"] ?? "http://127.0.0.1:18090").replace(/\/$/, "")

const ORPHEUS_VOICES = ["tara", "leah", "jess", "mia", "zoe", "leo", "dan", "zac"] as const
const ORPHEUS_VOICE_SET = new Set<string>(ORPHEUS_VOICES)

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
const SNAC_ONNX_MODEL = path.join(HOME, ".openagents", "models", "snac-24khz", "decoder_model.onnx")
const LAB_ROOT = path.join(HOME, ".openagents", "sarah-voice-lab")
const ORT_NODE_PKG = path.join(LAB_ROOT, "ort-node", "package.json")
const CLIPS_DIR = path.join(LAB_ROOT, "clips")
const ADAPTERS_DIR = path.join(LAB_ROOT, "adapters")
const FEEDBACK_JSONL = path.join(LAB_ROOT, "feedback.jsonl")
const AB_VOTES_JSONL = path.join(LAB_ROOT, "ab_votes.jsonl")
const AB_ELO_JSON = path.join(LAB_ROOT, "ab_elo.json")
const DEFAULT_STEER_BUNDLE = path.join(
  HOME,
  ".openagents",
  "models",
  "sarah-persona-vectors",
  "csm-1b-acoustic-vectors.psv1"
)
const HARVEST_JSON = path.join(LAB_ROOT, "psionic-harvest.json")
const SURGERY_ORDER_JSON = path.join(LAB_ROOT, "sarah-surgery-order.json")
const ANCHORS_CACHE_JSON = path.join(LAB_ROOT, "orpheus-anchors.json")
const BLEND_SHOWCASE_JSON = path.join(LAB_ROOT, "blend-showcase.json")
const FAVORITE_BLENDS_JSON = path.join(LAB_ROOT, "favorite-blends.json")
const SOUL_MD_PATH = path.join(REPO_ROOT, "docs", "sarah", "SOUL.md")

interface VoiceBlendPreset {
  readonly id: string
  readonly group: "tactical" | "kokoro_base" | "orpheus_base"
  readonly label: string
  readonly voiceSpec: string
  readonly vibe: string
  readonly defaultTemp?: number
  readonly defaultSpeed?: number
  readonly defaultPauseMs?: number
}

const KOKORO_VOICES = [
  "af_sarah",
  "af_kore",
  "af_nicole",
  "af_river",
  "af_aoede",
  "af_bella",
  "af_nova",
  "af_heart",
  "af_sky",
  "af_jessica",
  "bf_emma",
  "bf_isabella",
  "bf_alice",
  "bf_lily"
] as const
const KOKORO_VOICE_SET = new Set<string>(KOKORO_VOICES)

const VOICE_BLEND_PRESETS: ReadonlyArray<VoiceBlendPreset> = [
  // Top Ear-Verified Target Matches (True 256-Dim Kokoro Vector Blends — Apache-2.0, zero Python)
  { id: "kblend-sarah60-kore40", group: "tactical", label: "★ 60% af_sarah + 40% af_kore (256d Vector)", voiceSpec: "kokoro:af_sarah*0.60+af_kore*0.40", vibe: "Calm, crisp, serious commander — ear-verified closest timbre & authority", defaultSpeed: 0.90, defaultPauseMs: 650 },
  { id: "kblend-sarah70-nicole30", group: "tactical", label: "★ 70% af_sarah + 30% af_nicole (256d Vector)", voiceSpec: "kokoro:af_sarah*0.70+af_nicole*0.30", vibe: "Sarah crispness + Nicole intimate weight & dramatic pauses", defaultSpeed: 0.92, defaultPauseMs: 650 },
  { id: "kblend-sarah50-kore30-nicole20", group: "tactical", label: "★ 50% sarah + 30% kore + 20% nicole (3-Way)", voiceSpec: "kokoro:af_sarah*0.50+af_kore*0.30+af_nicole*0.20", vibe: "Balanced 3-vector Sarah: crisp, composed, grounded, subtle warmth", defaultSpeed: 0.92, defaultPauseMs: 650 },
  { id: "kblend-kore65-emma35", group: "tactical", label: "★ 65% af_kore + 35% bf_emma (256d Vector)", voiceSpec: "kokoro:af_kore*0.65+bf_emma*0.35", vibe: "Cool, intelligent, slightly transatlantic tactical authority", defaultSpeed: 0.90, defaultPauseMs: 650 },
  // Kokoro-82M Clean Base Voices (Apache-2.0 fp32 ONNX)
  { id: "kbase-af-sarah", group: "kokoro_base", label: "Kokoro · af_sarah (Base)", voiceSpec: "kokoro:af_sarah", vibe: "Clean, poised American female — natural baseline", defaultSpeed: 0.90, defaultPauseMs: 600 },
  { id: "kbase-af-kore", group: "kokoro_base", label: "Kokoro · af_kore (Base)", voiceSpec: "kokoro:af_kore", vibe: "Deeper, commanding, serious American female", defaultSpeed: 0.90, defaultPauseMs: 600 },
  { id: "kbase-af-nicole", group: "kokoro_base", label: "Kokoro · af_nicole (Base)", voiceSpec: "kokoro:af_nicole", vibe: "Low, whisper-close, slow dramatic cadence", defaultSpeed: 0.92, defaultPauseMs: 600 },
  { id: "kbase-af-river", group: "kokoro_base", label: "Kokoro · af_river (Base)", voiceSpec: "kokoro:af_river", vibe: "Calm, steady, neutral studio announcer-free tone", defaultSpeed: 0.90, defaultPauseMs: 600 },
  { id: "kbase-bf-emma", group: "kokoro_base", label: "Kokoro · bf_emma (Base)", voiceSpec: "kokoro:bf_emma", vibe: "Composed, authoritative British tactical voice", defaultSpeed: 0.90, defaultPauseMs: 600 },
  { id: "kbase-bf-isabella", group: "kokoro_base", label: "Kokoro · bf_isabella (Base)", voiceSpec: "kokoro:bf_isabella", vibe: "Warm, clear British intelligence operative", defaultSpeed: 0.90, defaultPauseMs: 600 },
  // Orpheus-3B Clean Base Voices (FIXED: expressive temp 0.65, top_p 0.95, rep 1.10 + clean sentence pauses)
  { id: "obase-tara", group: "orpheus_base", label: "Orpheus-3B · tara (Base · Fixed t=0.65)", voiceSpec: "tara", vibe: "Expressive conversational Llama-3B + SNAC (proper sampling + pauses)", defaultTemp: 0.65, defaultPauseMs: 650 },
  { id: "obase-jess", group: "orpheus_base", label: "Orpheus-3B · jess (Base · Fixed t=0.65)", voiceSpec: "jess", vibe: "Grounded, crisp, confident Orpheus base voice", defaultTemp: 0.65, defaultPauseMs: 650 },
  { id: "obase-zoe", group: "orpheus_base", label: "Orpheus-3B · zoe (Base · Fixed t=0.65)", voiceSpec: "zoe", vibe: "Dry, articulate, strong studio presence", defaultTemp: 0.65, defaultPauseMs: 650 },
  { id: "obase-leah", group: "orpheus_base", label: "Orpheus-3B · leah (Base · Fixed t=0.65)", voiceSpec: "leah", vibe: "Clear, bright diction", defaultTemp: 0.65, defaultPauseMs: 650 },
  { id: "obase-mia", group: "orpheus_base", label: "Orpheus-3B · mia (Base · Fixed t=0.65)", voiceSpec: "mia", vibe: "Soft, airy, intimate conversational tone", defaultTemp: 0.65, defaultPauseMs: 650 }
]

const ANCHOR_LINES: Record<string, string> = {
  tara: "Yeah, keep it simple.",
  zoe: "Give me two seconds.",
  mia: "Take a quick look.",
  leah: "Let's check the diff.",
  jess: "Alright, I see it.",
  leo: "Sounds good to me.",
  dan: "Let's walk through it.",
  zac: "Easy fix, watch this."
}

const TACTICAL_ANCHOR_LINES: Record<string, string> = {
  tara: "We are out of time. Proceed to phase two immediately.",
  zoe: "Status report. Perimeter is compromised. Execute containment.",
  jess: "Confirmed. All channels are locked. Standing by for orders.",
  leah: "Target acquired. Hold position until my signal.",
  mia: "Signal verified. Maintain radio silence.",
  leo: "Copy that. Moving into position now.",
  dan: "All sectors clear. Awaiting command.",
  zac: "Systems armed. Ready on your mark."
}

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
interface AcousticSegmentItem {
  readonly speaker_id: 0 | 1
  readonly text: string
  readonly audio_base64: string
}
const MAX_ACOUSTIC_SEGMENTS = 5
let acousticSegmentRing: Array<AcousticSegmentItem> = []
let currentPersonaScales: [number, number, number, number] = [0.6, 0.5, 0.5, 0.3]
let currentAbliterateScale = 0.75
let steerBundleLoadedUrl: string | null = null

function clampPersonaScale(v: number): number {
  if (!Number.isFinite(v) || Number.isNaN(v)) return 0
  return Math.max(-1.5, Math.min(1.5, Math.round(v * 1000) / 1000))
}

function clampAbliterateScale(v: number): number {
  if (!Number.isFinite(v) || Number.isNaN(v)) return 0
  return Math.max(0, Math.min(1.5, Math.round(v * 1000) / 1000))
}

function computeProsodyPersonaNudge(
  prosody: ProsodyMetrics | null,
  wpm: number | null
): readonly [number, number, number, number] {
  if (!prosody) return [0, 0, 0, 0]
  const bound = (x: number) => Math.max(-0.25, Math.min(0.25, Math.round(x * 1000) / 1000))
  const rate = typeof wpm === "number" && Number.isFinite(wpm) ? wpm : 145
  const warmth = prosody.rmsDb < -28 ? 0.2 : prosody.rmsDb > -14 ? -0.1 : 0.05
  const energy = prosody.rmsDb > -16 || rate > 175 ? 0.2 : prosody.rmsDb < -28 || rate < 110 ? -0.18 : 0
  const conviction = rate > 170 && prosody.f0StdHz > 25 ? 0.15 : 0.05
  const wit = prosody.rmsDb > -13 ? -0.12 : prosody.f0StdHz >= 14 && prosody.f0StdHz <= 45 ? 0.1 : 0
  return [bound(wit), bound(warmth), bound(conviction), bound(energy)]
}

function pushAcousticSegment(speakerId: 0 | 1, text: string, wavBuf: Buffer): void {
  const clean = text.trim()
  if (!clean || wavBuf.length < 44) return
  acousticSegmentRing.push({
    speaker_id: speakerId,
    text: clean,
    audio_base64: wavBuf.toString("base64")
  })
  if (acousticSegmentRing.length > MAX_ACOUSTIC_SEGMENTS) {
    acousticSegmentRing = acousticSegmentRing.slice(-MAX_ACOUSTIC_SEGMENTS)
  }
}

function computeAndPersistAbElo(): Array<{
  readonly label: string
  readonly elo: number
  readonly wins: number
  readonly losses: number
  readonly ties: number
  readonly matches: number
  readonly winRate: number
}> {
  const votes = readJsonl<AbVoteRecord>(AB_VOTES_JSONL, 2000)
  const table = new Map<
    string,
    { elo: number; wins: number; losses: number; ties: number; matches: number }
  >()
  const ensure = (label: string) => {
    let row = table.get(label)
    if (!row) {
      row = { elo: 1000, wins: 0, losses: 0, ties: 0, matches: 0 }
      table.set(label, row)
    }
    return row
  }
  for (const v of votes) {
    if (v.winner === "both_bad") continue
    const la = v.takeA?.configLabel || "Take A"
    const lb = v.takeB?.configLabel || "Take B"
    const a = ensure(la)
    const b = ensure(lb)
    const ea = 1 / (1 + Math.pow(10, (b.elo - a.elo) / 400))
    const eb = 1 - ea
    const sa = v.winner === "A" ? 1 : v.winner === "B" ? 0 : 0.5
    const sb = 1 - sa
    a.elo += 32 * (sa - ea)
    b.elo += 32 * (sb - eb)
    a.matches += 1
    b.matches += 1
    if (v.winner === "A") {
      a.wins += 1
      b.losses += 1
    } else if (v.winner === "B") {
      b.wins += 1
      a.losses += 1
    } else {
      a.ties += 1
      b.ties += 1
    }
  }
  const standings = [...table.entries()]
    .map(([label, r]) => ({
      label,
      elo: Math.round(r.elo * 10) / 10,
      wins: r.wins,
      losses: r.losses,
      ties: r.ties,
      matches: r.matches,
      winRate: r.matches > 0 ? Math.round(((r.wins + 0.5 * r.ties) / r.matches) * 1000) / 1000 : 0
    }))
    .sort((x, y) => y.elo - x.elo)
  try {
    fs.writeFileSync(
      AB_ELO_JSON,
      `${JSON.stringify({ updatedAtIso: new Date().toISOString(), totalVotes: votes.length, targetVotes: 600, standings }, null, 2)}\n`,
      "utf8"
    )
  } catch {
    // ignore
  }
  return standings
}

async function resolveActiveCsmUrl(): Promise<string | null> {
  for (const candidate of [PSIONIC_CSM_URL, SPEECH_URL]) {
    try {
      const r = await fetch(`${candidate}/health`, { signal: AbortSignal.timeout(800) })
      if (r.ok) {
        const j = (await r.json()) as Record<string, unknown>
        if (j["model"] === "csm-1b" || j["mimi_loaded"] === true) {
          if (steerBundleLoadedUrl !== candidate && fs.existsSync(DEFAULT_STEER_BUNDLE)) {
            steerBundleLoadedUrl = candidate
            void fetch(`${candidate}/v1/steer`, {
              method: "POST",
              headers: { "content-type": "application/json" },
              body: JSON.stringify({ action: "load_bundle", path: DEFAULT_STEER_BUNDLE }),
              signal: AbortSignal.timeout(2500)
            }).catch(() => {})
          }
          return candidate
        }
      }
    } catch {
      // continue
    }
  }
  return null
}

function loadDefaultSoulPrompt(): string {
  try {
    if (fs.existsSync(SOUL_MD_PATH)) {
      const raw = fs.readFileSync(SOUL_MD_PATH, "utf8").trim()
      return `${raw}\n\nSPOKEN VOICE RULE: Reply in 1 to 2 crisp, natural spoken sentences (under 30 words unless asked to explain). Use contractions, zero markdown, zero bullets, zero corporate fluff. When genuinely fitting a joke or commiseration, you may sparingly drop an inline vocal cue like <chuckle> or <sigh>.`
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

interface SpeechServerProbe {
  readonly kind: "psionic-csm" | "orpheus-snac" | "offline"
  readonly health: Record<string, unknown> | null
  readonly snacReady: boolean
}

let cachedOrt: {
  readonly Tensor: new (type: string, data: BigInt64Array, dims: ReadonlyArray<number>) => unknown
  readonly InferenceSession: {
    create(modelPath: string): Promise<{
      run(feeds: Record<string, unknown>): Promise<Record<string, { data: Float32Array; dims: ReadonlyArray<number> }>>
    }>
  }
} | null = null
let cachedSnacSessionPromise: Promise<{
  run(feeds: Record<string, unknown>): Promise<Record<string, { data: Float32Array; dims: ReadonlyArray<number> }>>
}> | null = null

function isSnacReady(): boolean {
  return fs.existsSync(SNAC_ONNX_MODEL) && fs.existsSync(ORT_NODE_PKG)
}

async function getSnacDecoder() {
  if (!isSnacReady()) {
    throw new Error(`SNAC 24kHz ONNX decoder not ready (${SNAC_ONNX_MODEL} / ${ORT_NODE_PKG})`)
  }
  if (!cachedOrt) {
    const req = createRequire(ORT_NODE_PKG)
    cachedOrt = req("onnxruntime-node")
  }
  if (!cachedSnacSessionPromise) {
    cachedSnacSessionPromise = cachedOrt!.InferenceSession.create(SNAC_ONNX_MODEL)
  }
  const session = await cachedSnacSessionPromise
  return { ort: cachedOrt!, session }
}

// ---- Zero-Python Kokoro-82M fp32 ONNX Engine with True 256-Dim Vector Blending ----

interface KokoroBundle {
  readonly tts: {
    readonly tokenizer: (text: string, opts: { truncation: boolean }) => { input_ids: { dims: ReadonlyArray<number> } }
    readonly model: (inputs: Record<string, unknown>) => Promise<{ waveform: { data: Float32Array } }>
  }
  readonly Tensor: new (type: string, data: Float32Array | Array<number>, dims: ReadonlyArray<number>) => unknown
  readonly phonemize: (text: string, lang: string) => Promise<Array<string>>
  readonly voicesDir: string
}

let cachedKokoroPromise: Promise<KokoroBundle> | null = null
const kokoroVecCache = new Map<string, Float32Array>()

function isKokoroInstalled(): boolean {
  return fs.existsSync(path.join(LAB_ROOT, "ort-node", "node_modules", "kokoro-js", "package.json"))
}

async function getKokoroBundle(): Promise<KokoroBundle> {
  if (!isKokoroInstalled()) {
    throw new Error("kokoro-js is not installed in ~/.openagents/sarah-voice-lab/ort-node")
  }
  if (!cachedKokoroPromise) {
    cachedKokoroPromise = (async () => {
      const req = createRequire(ORT_NODE_PKG)
      const { KokoroTTS } = req("kokoro-js")
      const { Tensor } = req("@huggingface/transformers")
      const { phonemize } = req("phonemizer")
      const voicesDir = path.join(path.dirname(req.resolve("kokoro-js")), "../voices")
      const tts = await KokoroTTS.from_pretrained("onnx-community/Kokoro-82M-v1.0-ONNX", {
        dtype: "fp32",
        device: "cpu"
      })
      return { tts, Tensor, phonemize, voicesDir }
    })()
  }
  return cachedKokoroPromise
}

function loadKokoroVoiceVec(voicesDir: string, voiceName: string): Float32Array {
  const safe = KOKORO_VOICE_SET.has(voiceName) ? voiceName : "af_sarah"
  const cached = kokoroVecCache.get(safe)
  if (cached) return cached
  const buf = fs.readFileSync(path.join(voicesDir, `${safe}.bin`))
  const arr = new Float32Array(buf.buffer, buf.byteOffset, buf.byteLength / 4)
  kokoroVecCache.set(safe, arr)
  return arr
}

function parseKokoroVoiceSpec(voiceSpec: string): Array<{ voice: string; weight: number }> {
  const raw = voiceSpec.replace(/^kokoro:/i, "").trim()
  const parts = raw.split("+").map((p) => p.trim()).filter(Boolean)
  const parsed: Array<{ voice: string; weight: number }> = []
  for (const p of parts) {
    const [vRaw, wRaw] = p.split("*")
    const v = (vRaw ?? "").trim().toLowerCase()
    const w = wRaw !== undefined ? Number.parseFloat(wRaw) : 1
    if (KOKORO_VOICE_SET.has(v) && Number.isFinite(w) && w > 0) {
      parsed.push({ voice: v, weight: w })
    }
  }
  if (parsed.length === 0) return [{ voice: "af_sarah", weight: 1 }]
  const sum = parsed.reduce((acc, x) => acc + x.weight, 0)
  return parsed.map((x) => ({ voice: x.voice, weight: x.weight / sum }))
}

function splitSentencesForPauses(text: string): Array<string> {
  const clean = text.replace(/<[^>]+>/g, " ").replace(/[*_`#]/g, "").replace(/\s+/g, " ").trim()
  if (!clean) return []
  const matches = clean.match(/[^.!?]+[.!?]+(?:\s|$)|[^.!?]+$/g)
  return (matches ?? [clean]).map((s) => s.trim()).filter(Boolean)
}

function trimFloatAudio(samples: Float32Array, padStart = 360, padEnd = 600): Float32Array {
  let st = 0
  let en = samples.length
  while (st < en && Math.abs(samples[st] ?? 0) < 0.0012) st++
  while (en > st && Math.abs(samples[en - 1] ?? 0) < 0.0012) en--
  if (en - st < 240) return samples
  return samples.subarray(Math.max(0, st - padStart), Math.min(samples.length, en + padEnd))
}

function concatFloatChunks(chunks: ReadonlyArray<Float32Array>): Float32Array {
  const total = chunks.reduce((acc, c) => acc + c.length, 0)
  const merged = new Float32Array(total)
  let off = 0
  for (const c of chunks) {
    merged.set(c, off)
    off += c.length
  }
  return merged
}

async function synthesizeWithKokoro(opts: {
  text: string
  voiceSpec: string
  speed?: number
  sentencePauseMs?: number
}): Promise<{
  readonly wavBuf: Buffer
  readonly voice: string
}> {
  const { tts, Tensor, phonemize, voicesDir } = await getKokoroBundle()
  const recipe = parseKokoroVoiceSpec(opts.voiceSpec)
  const vecs = recipe.map((r) => ({ vec: loadKokoroVoiceVec(voicesDir, r.voice), weight: r.weight }))
  const lang = recipe[0]!.voice.startsWith("b") ? "en-gb" : "en-us"
  const speed =
    typeof opts.speed === "number" && Number.isFinite(opts.speed)
      ? Math.max(0.7, Math.min(1.3, opts.speed))
      : 0.92
  const pauseMs =
    typeof opts.sentencePauseMs === "number" && Number.isFinite(opts.sentencePauseMs)
      ? Math.max(80, Math.min(1400, opts.sentencePauseMs))
      : 520

  const sentences = splitSentencesForPauses(opts.text)
  const chunks: Array<Float32Array> = []
  for (let i = 0; i < sentences.length; i++) {
    const sent = sentences[i]!
    const phArr = await phonemize(sent, lang)
    const ph = phArr.join(" ")
    const { input_ids } = tts.tokenizer(ph, { truncation: true })
    const seqLen = input_ids.dims[input_ids.dims.length - 1] ?? 2
    const off = 256 * Math.min(Math.max(seqLen - 2, 0), 509)
    const style = new Float32Array(256)
    for (let k = 0; k < 256; k++) {
      let acc = 0
      for (const { vec, weight } of vecs) acc += (vec[off + k] ?? 0) * weight
      style[k] = acc
    }
    const { waveform } = await tts.model({
      input_ids,
      style: new Tensor("float32", style, [1, 256]),
      speed: new Tensor("float32", [speed], [1])
    })
    chunks.push(trimFloatAudio(waveform.data))
    if (i < sentences.length - 1) {
      // Slightly longer beat before the final punchline sentence
      const isFinalBeat = i === sentences.length - 2 && sentences.length >= 3
      const beatMs = isFinalBeat ? Math.round(pauseMs * 1.3) : pauseMs
      chunks.push(new Float32Array(Math.floor((24000 * beatMs) / 1000)))
    }
  }

  const merged = concatFloatChunks(chunks)
  const normSpec =
    recipe.length === 1
      ? `kokoro:${recipe[0]!.voice}`
      : `kokoro:${recipe.map((r) => `${r.voice}*${r.weight.toFixed(2)}`).join("+")}`
  return {
    wavBuf: encodePcm16MonoWav(merged, 24000),
    voice: normSpec
  }
}

function encodePcm16MonoWav(samples: Float32Array, sampleRate = 24000): Buffer {
  // Trim excess leading/trailing digital silence while keeping 40ms breath padding
  const pad = Math.floor(sampleRate * 0.04)
  let start = 0
  let end = samples.length
  while (start < end && Math.abs(samples[start] ?? 0) < 0.0008) start++
  while (end > start && Math.abs(samples[end - 1] ?? 0) < 0.0008) end--
  if (end - start < 240) {
    start = 0
    end = samples.length
  } else {
    start = Math.max(0, start - pad)
    end = Math.min(samples.length, end + pad)
  }

  const len = end - start
  const dataBytes = len * 2
  const buf = Buffer.allocUnsafe(44 + dataBytes)
  buf.write("RIFF", 0, "ascii")
  buf.writeUInt32LE(36 + dataBytes, 4)
  buf.write("WAVE", 8, "ascii")
  buf.write("fmt ", 12, "ascii")
  buf.writeUInt32LE(16, 16)
  buf.writeUInt16LE(1, 20)
  buf.writeUInt16LE(1, 22)
  buf.writeUInt32LE(sampleRate, 24)
  buf.writeUInt32LE(sampleRate * 2, 28)
  buf.writeUInt16LE(2, 32)
  buf.writeUInt16LE(16, 34)
  buf.write("data", 36, "ascii")
  buf.writeUInt32LE(dataBytes, 40)

  for (let i = 0; i < len; i++) {
    const s = Math.max(-1, Math.min(1, samples[start + i] ?? 0))
    buf.writeInt16LE(s < 0 ? Math.round(s * 32768) : Math.round(s * 32767), 44 + i * 2)
  }
  return buf
}

async function probeSpeechServer(): Promise<SpeechServerProbe> {
  const snacReady = isSnacReady()
  try {
    const res = await fetch(`${SPEECH_URL}/health`, { signal: AbortSignal.timeout(1200) })
    if (!res.ok) return { kind: "offline", health: null, snacReady }
    const json = (await res.json()) as Record<string, unknown>
    if (json["ok"] === true) {
      return { kind: "psionic-csm", health: json, snacReady }
    }
    if (json["status"] === "ok" && snacReady) {
      return { kind: "orpheus-snac", health: json, snacReady }
    }
    return { kind: "offline", health: json, snacReady }
  } catch {
    return { kind: "offline", health: null, snacReady }
  }
}

function readJsonFile<T>(filePath: string, fallback: T): T {
  try {
    if (!fs.existsSync(filePath)) return fallback
    return JSON.parse(fs.readFileSync(filePath, "utf8")) as T
  } catch {
    return fallback
  }
}

function writeJsonFile(filePath: string, data: unknown): void {
  fs.writeFileSync(filePath, `${JSON.stringify(data, null, 2)}\n`, "utf8")
}

async function getOrpheusAnchorRaw(
  voice: string,
  style: "casual" | "tactical" = "casual"
): Promise<{ text: string; raw: string }> {
  const safe = ORPHEUS_VOICE_SET.has(voice.toLowerCase()) ? voice.toLowerCase() : "tara"
  const cacheKey = style === "tactical" ? `tac:${safe}` : safe
  const cache = readJsonFile<Record<string, { text: string; raw: string }>>(ANCHORS_CACHE_JSON, {})
  if (cache[cacheKey]?.raw && cache[cacheKey]!.raw.includes("<custom_token_")) {
    return cache[cacheKey]!
  }
  const text =
    style === "tactical"
      ? (TACTICAL_ANCHOR_LINES[safe] ?? "Status report. Standing by for orders.")
      : (ANCHOR_LINES[safe] ?? "Yeah, keep it simple.")
  const res = await fetch(`${SPEECH_URL}/v1/completions`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      prompt: `<|audio|>${safe}: ${text}<|eot_id|>`,
      max_tokens: 600,
      temperature: style === "tactical" ? 0.35 : 0.5,
      top_p: style === "tactical" ? 0.85 : 0.9,
      repeat_penalty: 1.15,
      stop: ["<custom_token_2>", "<custom_token_0>"]
    }),
    signal: AbortSignal.timeout(30_000)
  })
  if (!res.ok) throw new Error(`Anchor generation failed for ${safe}: HTTP ${res.status}`)
  const d = (await res.json()) as { choices?: Array<{ text?: string }> }
  const raw = String(d.choices?.[0]?.text ?? "")
  const entry = { text, raw }
  cache[cacheKey] = entry
  writeJsonFile(ANCHORS_CACHE_JSON, cache)
  return entry
}

async function buildOrpheusPrompt(voiceSpecRaw: string, cleanText: string): Promise<{
  readonly prompt: string
  readonly normalizedVoice: string
}> {
  const spec = voiceSpecRaw.trim().toLowerCase() || "tara"

  // 1. Acoustic-Context Conditioning: "ctx:tara+zoe->sarah" or "tac:jess+zoe->sarah"
  if (spec.startsWith("ctx:") || spec.startsWith("tac:")) {
    const isTactical = spec.startsWith("tac:")
    const body = spec.slice(4)
    const [lhs, rhs] = body.split("->")
    const sources = (lhs ?? "tara")
      .split(/[+,]/)
      .map((s) => s.trim())
      .filter((s) => ORPHEUS_VOICE_SET.has(s))
      .slice(0, 3)
    const target = (rhs ?? "sarah").replace(/[^a-z, ]/g, "").trim() || "sarah"
    const effectiveSources = sources.length > 0 ? sources : ["tara"]
    const parts: Array<string> = []
    for (const src of effectiveSources) {
      const anc = await getOrpheusAnchorRaw(src, isTactical ? "tactical" : "casual")
      parts.push(`<|audio|>${src}: ${anc.text}<|eot_id|>${anc.raw}<custom_token_2>`)
    }
    parts.push(`<|audio|>${target}: ${cleanText}<|eot_id|>`)
    return {
      prompt: parts.join(""),
      normalizedVoice: `${isTactical ? "tac" : "ctx"}:${effectiveSources.join("+")}->${target}`
    }
  }

  // 2. Prompt Token Blend: "blend:tara+mia" or "tara, zoe"
  if (spec.startsWith("blend:") || spec.includes("+") || spec.includes(",")) {
    const rawNames = spec.replace(/^blend:/, "").split(/[+,]/).map((s) => s.trim()).filter(Boolean)
    const cleanNames = rawNames
      .map((n) => n.replace(/[^a-z]/g, ""))
      .filter((n) => n.length > 0)
      .slice(0, 3)
    if (cleanNames.length >= 2) {
      return {
        prompt: `<|audio|>${cleanNames.join(", ")}: ${cleanText}<|eot_id|>`,
        normalizedVoice: `blend:${cleanNames.join("+")}`
      }
    }
  }

  // 3. Single known speaker or emergent token like "sarah"
  const single = spec.replace(/[^a-z]/g, "")
  const chosen =
    ORPHEUS_VOICE_SET.has(single) || single === "sarah" ? single : "tara"
  return {
    prompt: `<|audio|>${chosen}: ${cleanText}<|eot_id|>`,
    normalizedVoice: chosen
  }
}

async function synthesizeOrpheusSinglePass(opts: {
  cleanText: string
  voice: string
  temperature: number
  repeatPenalty: number
}): Promise<{
  readonly samples: Float32Array
  readonly voice: string
  readonly audioTokens: number
  readonly frames: number
  readonly llmMs: number
  readonly snacMs: number
}> {
  const { prompt, normalizedVoice: voice } = await buildOrpheusPrompt(opts.voice, opts.cleanText)
  const tLlm = performance.now()
  const res = await fetch(`${SPEECH_URL}/v1/completions`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      prompt,
      max_tokens: 900,
      temperature: opts.temperature,
      top_p: 0.95,
      repeat_penalty: opts.repeatPenalty,
      stop: ["<custom_token_2>", "<custom_token_0>"]
    }),
    signal: AbortSignal.timeout(45_000)
  })
  if (!res.ok) {
    throw new Error(`Orpheus-3B server HTTP ${res.status}`)
  }
  const data = (await res.json()) as {
    choices?: Array<{ text?: string; finish_reason?: string }>
  }
  const llmMs = Math.round((performance.now() - tLlm) * 10) / 10
  const rawTokens = String(data.choices?.[0]?.text ?? "")

  const codes: Array<number> = []
  const re = /<custom_token_(\d+)>/g
  let m: RegExpExecArray | null
  while ((m = re.exec(rawTokens)) !== null) {
    const n = Number.parseInt(m[1] ?? "0", 10)
    if (n < 10) continue // skip control tokens (1, 4, 5)
    const idx = codes.length
    const val = n - 10 - (idx % 7) * 4096
    if (val >= 0 && val < 4096) {
      codes.push(val)
    }
  }

  const numFrames = Math.floor(codes.length / 7)
  if (numFrames < 1) {
    throw new Error(`Orpheus-3B emitted zero audio frames (raw length=${rawTokens.length})`)
  }

  const c0 = new BigInt64Array(numFrames)
  const c1 = new BigInt64Array(numFrames * 2)
  const c2 = new BigInt64Array(numFrames * 4)
  for (let j = 0; j < numFrames; j++) {
    const base = j * 7
    c0[j] = BigInt(codes[base]!)
    c1[j * 2] = BigInt(codes[base + 1]!)
    c1[j * 2 + 1] = BigInt(codes[base + 4]!)
    c2[j * 4] = BigInt(codes[base + 2]!)
    c2[j * 4 + 1] = BigInt(codes[base + 3]!)
    c2[j * 4 + 2] = BigInt(codes[base + 5]!)
    c2[j * 4 + 3] = BigInt(codes[base + 6]!)
  }

  const tSnac = performance.now()
  const { ort, session } = await getSnacDecoder()
  const outputs = await session.run({
    "audio_codes.0": new ort.Tensor("int64", c0, [1, numFrames]),
    "audio_codes.1": new ort.Tensor("int64", c1, [1, numFrames * 2]),
    "audio_codes.2": new ort.Tensor("int64", c2, [1, numFrames * 4])
  })
  const audioOut = outputs["audio_values"]
  if (!audioOut || !audioOut.data || audioOut.data.length === 0) {
    throw new Error("SNAC 24kHz ONNX returned empty audio_values")
  }
  const snacMs = Math.round((performance.now() - tSnac) * 10) / 10
  return {
    samples: trimFloatAudio(audioOut.data, 480, 720),
    voice,
    audioTokens: codes.length,
    frames: numFrames,
    llmMs,
    snacMs
  }
}

async function synthesizeWithOrpheusSnac(opts: {
  text: string
  voice: string
  temperature?: number
  repeatPenalty?: number
  sentencePauseMs?: number
}): Promise<{
  readonly wavBuf: Buffer
  readonly voice: string
  readonly audioTokens: number
  readonly frames: number
  readonly llmMs: number
  readonly snacMs: number
}> {
  // Keep valid Orpheus paralinguistic tags (<laugh>, <chuckle>, <sigh>, <cough>, <sniffle>, <groan>, <yawn>, <gasp>)
  const cleanText = opts.text.replace(/[*_`#]/g, "").replace(/\s+/g, " ").trim()
  const temperature =
    typeof opts.temperature === "number" && Number.isFinite(opts.temperature)
      ? Math.max(0.45, Math.min(1.1, opts.temperature))
      : 0.65
  const repeatPenalty =
    typeof opts.repeatPenalty === "number" && Number.isFinite(opts.repeatPenalty)
      ? Math.max(1.05, Math.min(1.3, opts.repeatPenalty))
      : 1.1
  const pauseMs =
    typeof opts.sentencePauseMs === "number" && Number.isFinite(opts.sentencePauseMs)
      ? Math.max(120, Math.min(1400, opts.sentencePauseMs))
      : 560

  // Split multi-sentence text so Orpheus never loses prosodic coherence or clips pauses
  const rawSents = cleanText.match(/[^.!?]+[.!?]+(?:\s|$)|[^.!?]+$/g) ?? [cleanText]
  const sentences = rawSents.map((s) => s.trim()).filter(Boolean)
  if (sentences.length <= 1) {
    const single = await synthesizeOrpheusSinglePass({
      cleanText,
      voice: opts.voice,
      temperature,
      repeatPenalty
    })
    return {
      wavBuf: encodePcm16MonoWav(single.samples, 24000),
      voice: single.voice,
      audioTokens: single.audioTokens,
      frames: single.frames,
      llmMs: single.llmMs,
      snacMs: single.snacMs
    }
  }

  const chunks: Array<Float32Array> = []
  let totalTokens = 0
  let totalFrames = 0
  let totalLlmMs = 0
  let totalSnacMs = 0
  let finalVoice = opts.voice
  for (let i = 0; i < sentences.length; i++) {
    const part = await synthesizeOrpheusSinglePass({
      cleanText: sentences[i]!,
      voice: opts.voice,
      temperature,
      repeatPenalty
    })
    finalVoice = part.voice
    totalTokens += part.audioTokens
    totalFrames += part.frames
    totalLlmMs += part.llmMs
    totalSnacMs += part.snacMs
    chunks.push(part.samples)
    if (i < sentences.length - 1) {
      const isFinalBeat = i === sentences.length - 2 && sentences.length >= 3
      const beatMs = isFinalBeat ? Math.round(pauseMs * 1.35) : pauseMs
      chunks.push(new Float32Array(Math.floor((24000 * beatMs) / 1000)))
    }
  }

  return {
    wavBuf: encodePcm16MonoWav(concatFloatChunks(chunks), 24000),
    voice: finalVoice,
    audioTokens: totalTokens,
    frames: totalFrames,
    llmMs: Math.round(totalLlmMs * 10) / 10,
    snacMs: Math.round(totalSnacMs * 10) / 10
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
  ttsEngine?: "auto" | "csm" | "kokoro" | "orpheus" | "macos-say"
  orpheusTemp?: number
  orpheusRepeatPenalty?: number
  kokoroSpeed?: number
  sentencePauseMs?: number
  personaScales?: readonly [number, number, number, number]
  segments?: ReadonlyArray<AcousticSegmentItem>
  seed?: number
}): Promise<{
  readonly wavBuf: Buffer
  readonly engine: string
  readonly voice: string
  readonly latencyMs: number
  readonly ttfaMs?: number
  readonly rtf?: number
  readonly evictedSegments?: number
  readonly prosody: ProsodyMetrics
}> {
  const cleanText = opts.text.replace(/[*_`#]/g, "").trim()
  const t0 = performance.now()

  // 0a. Native Coax/Metal psionic-csm-serve (explicit csm: voice, ttsEngine==="csm", or auto when CSM online)
  const wantCsmExplicit = opts.ttsEngine === "csm" || opts.voice.toLowerCase().startsWith("csm:")
  if (wantCsmExplicit || (opts.preferPsionicCsm && opts.ttsEngine === "auto")) {
    const activeCsm = await resolveActiveCsmUrl()
    if (activeCsm) {
      const csmVoice = opts.voice.toLowerCase().startsWith("csm:")
        ? opts.voice.slice(4).trim() || "sarah"
        : opts.voice.includes(":")
          ? "sarah"
          : opts.voice || "sarah"
      try {
        const csmPayload: Record<string, unknown> = {
          text: cleanText,
          voice: csmVoice,
          persona_scales: opts.personaScales ?? currentPersonaScales
        }
        if (opts.segments && opts.segments.length > 0) {
          csmPayload["segments"] = opts.segments
        }
        if (typeof opts.seed === "number" && Number.isFinite(opts.seed)) {
          csmPayload["seed"] = opts.seed
        }
        const csmRes = await fetch(`${activeCsm}/v1/speak`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(csmPayload),
          signal: AbortSignal.timeout(45_000)
        })
        if (csmRes.ok) {
          const wavBuf = Buffer.from(await csmRes.arrayBuffer())
          return {
            wavBuf,
            engine: "psionic-csm-metal",
            voice: `csm:${csmVoice}`,
            latencyMs: Math.round((performance.now() - t0) * 10) / 10,
            ttfaMs: Number(csmRes.headers.get("x-psionic-ttfa-ms") ?? 0) || undefined,
            rtf: Number(csmRes.headers.get("x-psionic-rtf") ?? 0) || undefined,
            evictedSegments: Number(csmRes.headers.get("x-psionic-evicted-segments") ?? 0) || 0,
            prosody: analyzeWavProsody(wavBuf)
          }
        }
      } catch {
        // fall through to Kokoro/Orpheus
      }
    }
  }

  // 0. If voice starts with kokoro: or engine === "kokoro", synthesize with zero-Python Kokoro-82M fp32 ONNX (true 256-dim vector blending!)
  if ((opts.ttsEngine === "kokoro" || opts.voice.toLowerCase().startsWith("kokoro:")) && isKokoroInstalled()) {
    const k = await synthesizeWithKokoro({
      text: cleanText,
      voiceSpec: opts.voice,
      ...(typeof opts.kokoroSpeed === "number" ? { speed: opts.kokoroSpeed } : {}),
      ...(typeof opts.sentencePauseMs === "number" ? { sentencePauseMs: opts.sentencePauseMs } : {})
    })
    return {
      wavBuf: k.wavBuf,
      engine: "kokoro-82m-onnx-256d",
      voice: k.voice,
      latencyMs: Math.round((performance.now() - t0) * 10) / 10,
      prosody: analyzeWavProsody(k.wavBuf)
    }
  }

  // 1. Auto-detect local zero-Python neural voice server on :8092 (psionic-csm or Orpheus-3B Q8_0 + SNAC 24kHz)
  if (opts.preferPsionicCsm && opts.ttsEngine !== "macos-say") {
    const probe = await probeSpeechServer()
    if (probe.kind === "psionic-csm") {
      const csmRes = await fetch(`${SPEECH_URL}/v1/speak`, {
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
    } else if (probe.kind === "orpheus-snac") {
      const orph = await synthesizeWithOrpheusSnac({
        text: cleanText,
        voice: opts.voice,
        ...(typeof opts.orpheusTemp === "number" ? { temperature: opts.orpheusTemp } : {}),
        ...(typeof opts.orpheusRepeatPenalty === "number"
          ? { repeatPenalty: opts.orpheusRepeatPenalty }
          : {}),
        ...(typeof opts.sentencePauseMs === "number" ? { sentencePauseMs: opts.sentencePauseMs } : {})
      })
      return {
        wavBuf: orph.wavBuf,
        engine: "orpheus-3b-metal-snac",
        voice: orph.voice,
        latencyMs: Math.round((performance.now() - t0) * 10) / 10,
        prosody: analyzeWavProsody(orph.wavBuf)
      }
    }
  }

  // 2. Fallback only when :8092 is offline or macos-say explicitly requested
  const tmpWav = path.join(os.tmpdir(), `oa-say-${crypto.randomUUID()}.wav`)
  const sayVoice = ORPHEUS_VOICE_SET.has(opts.voice.toLowerCase()) ? "Samantha" : opts.voice
  const safeVoice = sayVoice.replace(/[^a-zA-Z0-9 ()_-]/g, "") || "Samantha"
  const safeRate = Math.max(120, Math.min(260, Math.round(opts.rateWpm || 178)))
  const sayText = cleanText.replace(/<(laugh|chuckle|sigh|cough|sniffle|groan|yawn|gasp)>/gi, "")
  try {
    await execFileAsync(
      "say",
      ["-v", safeVoice, "-r", String(safeRate), "-o", tmpWav, "--data-format=LEI16@24000", sayText],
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
    format: "sarah-ab-harvest-1",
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

// ---- Mobile (iOS over Tailscale HTTPS :8443) Sarah Turn + Mac Control Tools ----

const MOBILE_MAC_TOOLS = [
  { type: "function", function: { name: "get_environment_status", description: "Get Mac active app, volume, appearance, time.", parameters: { type: "object", properties: {} } } },
  { type: "function", function: { name: "open_application", description: "Launch or focus a macOS app by name.", parameters: { type: "object", properties: { appName: { type: "string" } }, required: ["appName"] } } },
  { type: "function", function: { name: "open_url", description: "Open an http/https URL on the Mac.", parameters: { type: "object", properties: { url: { type: "string" } }, required: ["url"] } } },
  { type: "function", function: { name: "control_volume", description: "Get, set, step, mute, or unmute Mac volume.", parameters: { type: "object", properties: { action: { type: "string", enum: ["get", "set", "up", "down", "mute", "unmute"] }, level: { type: "number" } }, required: ["action"] } } },
  { type: "function", function: { name: "control_media", description: "Control Spotify or Apple Music playback on the Mac.", parameters: { type: "object", properties: { action: { type: "string", enum: ["play_pause", "next", "previous"] } }, required: ["action"] } } },
  { type: "function", function: { name: "set_appearance", description: "Switch Mac dark or light mode.", parameters: { type: "object", properties: { mode: { type: "string", enum: ["dark", "light", "toggle"] } }, required: ["mode"] } } },
  { type: "function", function: { name: "send_notification", description: "Show a macOS notification banner.", parameters: { type: "object", properties: { title: { type: "string" }, body: { type: "string" } }, required: ["title", "body"] } } },
  { type: "function", function: { name: "run_local_command", description: "Run a quick non-destructive Mac shell command.", parameters: { type: "object", properties: { command: { type: "string" } }, required: ["command"] } } }
]

const MOBILE_BLOCKED_CMDS = [/\brm\s+-[a-z]*r[a-z]*f\b.*\s+\/(\s|$)/i, /\bsudo\b/i, /\b(mkfs|dd\s+if=|shutdown|reboot|diskutil\s+erase)\b/i]

async function runMacOsa(script: string): Promise<string> {
  const { stdout } = await execFileAsync("/usr/bin/osascript", ["-e", script], { timeout: 5000 })
  return stdout.trim()
}

async function execMobileMacTool(name: string, args: Record<string, unknown>): Promise<{ ok: boolean; summary: string; data?: Record<string, unknown>; error?: string }> {
  try {
    switch (name) {
      case "get_environment_status": {
        const [frontmost, volRaw, darkRaw] = await Promise.all([
          runMacOsa('tell application "System Events" to get name of first application process whose frontmost is true').catch(() => "unknown"),
          runMacOsa("get volume settings").catch(() => ""),
          runMacOsa('tell application "System Events" to get dark mode of appearance preferences').catch(() => "unknown")
        ])
        const vol = volRaw.match(/output volume:(\d+)/i)?.[1] ?? "?"
        return {
          ok: true,
          summary: `Mac: ${frontmost}, volume ${vol}%`,
          data: { frontmostApp: frontmost, volumePercent: vol, darkMode: darkRaw === "true", time: new Date().toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" }) }
        }
      }
      case "open_application": {
        const appName = String(args["appName"] ?? "").replace(/[^a-zA-Z0-9 ._-]/g, "").trim()
        if (!appName) return { ok: false, summary: "Missing appName", error: "appName required" }
        await execFileAsync("/usr/bin/open", ["-a", appName], { timeout: 8000 })
        return { ok: true, summary: `Opened ${appName}` }
      }
      case "open_url": {
        const raw = String(args["url"] ?? "").trim()
        const parsed = new URL(raw.includes("://") ? raw : `https://${raw}`)
        if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
          return { ok: false, summary: "Blocked non-http URL", error: "http/https only" }
        }
        await execFileAsync("/usr/bin/open", [parsed.toString()], { timeout: 8000 })
        return { ok: true, summary: `Opened ${parsed.hostname}` }
      }
      case "control_volume": {
        const action = String(args["action"] ?? "get").toLowerCase()
        const curRaw = await runMacOsa("get volume settings")
        const curVol = Number.parseInt(curRaw.match(/output volume:(\d+)/i)?.[1] ?? "50", 10)
        const curMuted = curRaw.match(/output muted:(true|false)/i)?.[1]?.toLowerCase() === "true"
        if (action === "get") return { ok: true, summary: curMuted ? `Muted (${curVol}%)` : `Volume ${curVol}%`, data: { volumePercent: curVol, muted: curMuted } }
        if (action === "mute") { await runMacOsa("set volume with output muted"); return { ok: true, summary: "Muted Mac audio" } }
        if (action === "unmute") { await runMacOsa("set volume without output muted"); return { ok: true, summary: `Unmuted (${curVol}%)` } }
        const lvl = typeof args["level"] === "number" ? args["level"] : null
        const next = action === "set" ? Math.max(0, Math.min(100, Math.round(lvl ?? 50)))
          : action === "up" ? Math.min(100, curVol + Math.round(lvl ?? 15))
          : Math.max(0, curVol - Math.round(lvl ?? 15))
        await runMacOsa(`set volume output volume ${next} without output muted`)
        return { ok: true, summary: `Mac volume set to ${next}%`, data: { volumePercent: next } }
      }
      case "control_media": {
        const action = String(args["action"] ?? "play_pause").toLowerCase()
        const procs = await runMacOsa('tell application "System Events" to get name of every application process')
        const target = /\bSpotify\b/.test(procs) ? "Spotify" : /\bMusic\b/.test(procs) ? "Music" : null
        if (!target) return { ok: false, summary: "No music app running", error: "Spotify/Music not running" }
        const cmd = action === "next" ? "next track" : action === "previous" ? "previous track" : "playpause"
        await runMacOsa(`tell application "${target}" to ${cmd}`)
        return { ok: true, summary: `${target}: ${action}` }
      }
      case "set_appearance": {
        const mode = String(args["mode"] ?? "toggle").toLowerCase()
        const expr = mode === "dark" ? "true" : mode === "light" ? "false" : "not dark mode"
        await runMacOsa(`tell application "System Events" to tell appearance preferences to set dark mode to ${expr}`)
        return { ok: true, summary: `Appearance updated (${mode})` }
      }
      case "send_notification": {
        const title = String(args["title"] ?? "Sarah").replace(/["\\]/g, "")
        const body = String(args["body"] ?? "").replace(/["\\]/g, "")
        await runMacOsa(`display notification "${body}" with title "${title}"`)
        return { ok: true, summary: `Sent notification: ${title}` }
      }
      case "run_local_command": {
        const cmd = String(args["command"] ?? "").trim()
        if (!cmd) return { ok: false, summary: "Missing command", error: "command required" }
        for (const p of MOBILE_BLOCKED_CMDS) if (p.test(cmd)) return { ok: false, summary: "Blocked unsafe command", error: "blocked" }
        const { stdout, stderr } = await execFileAsync("/bin/sh", ["-lc", cmd], { cwd: REPO_ROOT, timeout: 15_000, maxBuffer: 256 * 1024 })
        const out = `${stdout}${stderr ? `\n${stderr}` : ""}`.trim().slice(0, 2500)
        return { ok: true, summary: `Ran: ${cmd.slice(0, 40)}`, data: { output: out || "(no output)" } }
      }
      default:
        return { ok: false, summary: `Unknown tool: ${name}`, error: "unknown tool" }
    }
  } catch (err) {
    return { ok: false, summary: `${name} failed`, error: err instanceof Error ? err.message : String(err) }
  }
}

let mobileHistory: Array<{ role: "user" | "assistant"; content: string }> = []

function sendJson(res: http.ServerResponse, status: number, payload: unknown): void {
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
    "access-control-allow-origin": "*",
    "access-control-allow-headers": "content-type",
    "access-control-allow-methods": "GET, POST, OPTIONS"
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

    if (req.method === "OPTIONS") {
      res.writeHead(204, {
        "access-control-allow-origin": "*",
        "access-control-allow-headers": "content-type",
        "access-control-allow-methods": "GET, POST, OPTIONS"
      })
      res.end()
      return
    }

    if (req.method === "GET" && url.pathname === "/api/mobile-health") {
      const [qwen4Health, cohereHealth, speechProbe] = await Promise.all([
        probePsionicQwen4(),
        probeCohereTranscribe(),
        probeSpeechServer()
      ])
      let csm8093Online = false
      try {
        const cr = await fetch(`${PSIONIC_CSM_URL}/health`, { signal: AbortSignal.timeout(800) })
        if (cr.ok) {
          const cj = (await cr.json()) as Record<string, unknown>
          csm8093Online = cj["ok"] === true
        }
      } catch {
        csm8093Online = false
      }
      sendJson(res, 200, {
        ok: true,
        host: os.hostname(),
        qwen4Online: qwen4Health !== null,
        cohereOnline: cohereHealth?.["ok"] === true,
        kokoroReady: isKokoroInstalled(),
        orpheusOnline: speechProbe.kind === "orpheus-snac",
        csmOnline: csm8093Online,
        defaultVoice: "kokoro:af_sarah*0.60+af_kore*0.40",
        model: "psionic/qwen4-35b-a3b"
      })
      return
    }

    if (req.method === "POST" && url.pathname === "/api/mobile-reset") {
      mobileHistory = []
      sendJson(res, 200, { ok: true })
      return
    }

    if (req.method === "POST" && url.pathname === "/api/mobile-turn") {
      const body = await readJsonBody(req)
      const t0 = performance.now()
      let userText = typeof body["text"] === "string" ? body["text"].trim() : ""
      let sttEngine: string | null = null
      let sttLatencyMs: number | null = null

      if (!userText && typeof body["audioWavBase64"] === "string" && body["audioWavBase64"].length > 0) {
        const wavIn = Buffer.from(body["audioWavBase64"], "base64")
        const stt = await transcribeWav(wavIn, { backend: "cohere", mode: "clean", language: "en" })
        userText = stt.text
        sttEngine = stt.engine
        sttLatencyMs = stt.latencyMs
      }
      if (!userText) {
        sendJson(res, 200, { ok: true, userText: "", reply: "", actions: [], audioWavBase64: null })
        return
      }

      const systemPrompt = `${loadDefaultSoulPrompt()}\n\nMOBILE-TO-MAC CONTROL RULE: You are Sarah, talking live to Chris on his iPhone over Tailscale, connected directly to his MacBook Pro M5 Max. Reply in 1 to 2 calm, crisp declarative sentences (no markdown, no bullets, no exclamation marks). When asked to check or control his Mac (apps, volume, URLs, dark mode, music, notifications, commands), CALL THE TOOL IMMEDIATELY.`
      const messages: Array<Record<string, unknown>> = [{ role: "system", content: systemPrompt }]
      for (const h of mobileHistory.slice(-10)) messages.push({ role: h.role, content: h.content })
      messages.push({ role: "user", content: userText })

      const actions: Array<{
        id: string
        toolName: string
        title: string
        summary: string
        status: "done" | "error"
        startedAtMs: number
        endedAtMs: number
      }> = []
      let reply = ""

      for (let hop = 0; hop < 3; hop++) {
        const r = await fetch(`${QWEN4_URL}/v1/chat/completions`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            model: "qwen4-35b-a3b",
            messages,
            tools: MOBILE_MAC_TOOLS,
            tool_choice: "auto",
            temperature: 0.4,
            top_p: 0.9,
            max_tokens: 160,
            reasoning_effort: "none"
          }),
          signal: AbortSignal.timeout(45_000)
        })
        if (!r.ok) throw new Error(`psionic-qwen4-serve HTTP ${r.status}`)
        const d = (await r.json()) as {
          choices?: Array<{
            message?: {
              content?: string | null
              tool_calls?: Array<{ id: string; type: "function"; function: { name: string; arguments: string } }>
            }
          }>
        }
        const msg = d.choices?.[0]?.message
        const raw = String(msg?.content ?? "").trim()
        const calls = Array.isArray(msg?.tool_calls) ? msg.tool_calls : []
        if (calls.length === 0) {
          reply = raw
          break
        }
        messages.push({ role: "assistant", content: raw, tool_calls: calls })
        for (const tc of calls) {
          const startedAtMs = Date.now()
          let args: Record<string, unknown> = {}
          try {
            args = JSON.parse(tc.function.arguments || "{}") as Record<string, unknown>
          } catch {
            args = {}
          }
          const resTool = await execMobileMacTool(tc.function.name, args)
          actions.push({
            id: tc.id || `act_${crypto.randomBytes(3).toString("hex")}`,
            toolName: tc.function.name,
            title: tc.function.name.replace(/_/g, " "),
            summary: resTool.summary,
            status: resTool.ok ? "done" : "error",
            startedAtMs,
            endedAtMs: Date.now()
          })
          messages.push({ role: "tool", tool_call_id: tc.id, name: tc.function.name, content: JSON.stringify(resTool) })
        }
      }

      if (!reply) reply = actions.length > 0 ? `${actions.map((a) => a.summary).join(". ")}.` : "Done."
      mobileHistory.push({ role: "user", content: userText }, { role: "assistant", content: reply })
      if (mobileHistory.length > 20) mobileHistory = mobileHistory.slice(-20)

      const voicePreset =
        typeof body["voicePreset"] === "string" && body["voicePreset"].trim()
          ? body["voicePreset"].trim()
          : "kokoro:af_sarah*0.60+af_kore*0.40"
      const synth = await synthesizeOfflineWav({
        text: reply,
        voice: voicePreset,
        rateWpm: 178,
        preferPsionicCsm: true,
        ttsEngine: voicePreset.toLowerCase().startsWith("kokoro:") ? "kokoro" : "auto",
        kokoroSpeed: 0.92,
        sentencePauseMs: 460
      })

      sendJson(res, 200, {
        ok: true,
        userText,
        reply,
        actions,
        audioWavBase64: synth.wavBuf.toString("base64"),
        sampleRateHz: 24000,
        sttEngine,
        sttLatencyMs,
        ttsEngine: synth.engine,
        ttsVoice: synth.voice,
        ttsLatencyMs: synth.latencyMs,
        ttfaMs: Math.round(performance.now() - t0)
      })
      return
    }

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
      const [qwen4Health, speechProbe, cohereHealth, activeCsmUrl] = await Promise.all([
        probePsionicQwen4(),
        probeSpeechServer(),
        probeCohereTranscribe(),
        resolveActiveCsmUrl()
      ])
      let liveCsmHealth: Record<string, unknown> | null = speechProbe.kind === "psionic-csm" ? speechProbe.health : null
      if (!liveCsmHealth && activeCsmUrl) {
        try {
          const cr = await fetch(`${activeCsmUrl}/health`, { signal: AbortSignal.timeout(1000) })
          if (cr.ok) liveCsmHealth = (await cr.json()) as Record<string, unknown>
        } catch {
          // ignore
        }
      }
      const adapters = discoverLoraAdapters()
      const feedback = readJsonl<FeedbackRecord>(FEEDBACK_JSONL, 500)
      const abVotes = readJsonl<AbVoteRecord>(AB_VOTES_JSONL, 500)
      const abElo = computeAndPersistAbElo()
      sendJson(res, 200, {
        ok: true,
        zeroPython: true,
        costUsd: 0.0,
        qwen4Online: qwen4Health !== null,
        qwen4Health,
        csmOnline: activeCsmUrl !== null || speechProbe.kind === "psionic-csm",
        orpheusOnline: speechProbe.kind === "orpheus-snac",
        kokoroReady: isKokoroInstalled(),
        kokoroVoices: [...KOKORO_VOICES],
        snacReady: speechProbe.snacReady,
        speechKind: activeCsmUrl ? "psionic-csm" : speechProbe.kind,
        orpheusVoices: [...ORPHEUS_VOICES],
        csmHealth: liveCsmHealth,
        cohereOnline: cohereHealth?.["ok"] === true,
        cohereHealth,
        cohereInstalled: fs.existsSync(COHERE_ASR_BIN) && fs.existsSync(COHERE_ASR_MODEL),
        parakeetReady: fs.existsSync(PARAKEET_BIN) && fs.existsSync(PARAKEET_MODEL),
        defaultSttBackend: cohereHealth?.["ok"] === true ? "cohere" : "parakeet",
        adapters,
        currentLoraScale,
        personaScales: currentPersonaScales,
        abliterateScale: currentAbliterateScale,
        steerBundleInstalled: fs.existsSync(DEFAULT_STEER_BUNDLE),
        acousticSegmentsCount: acousticSegmentRing.length,
        abElo,
        defaultSoulPrompt: loadDefaultSoulPrompt(),
        notesDirective: compileUserNotesDirective(),
        stats: {
          feedbackCount: feedback.length,
          goodCount: feedback.filter((f) => f.rating === "good" || f.tags.includes("great_take")).length,
          badCount: feedback.filter((f) => f.rating === "bad").length,
          rewriteCount: feedback.filter((f) => f.idealRewrite.trim().length > 0).length,
          abVoteCount: abVotes.length,
          abTargetVotes: 600,
          historyTurns: Math.floor(conversationHistory.length / 2),
          acousticSegments: acousticSegmentRing.length
        }
      })
      return
    }

    if (req.method === "POST" && url.pathname === "/api/steer") {
      const body = await readJsonBody(req)
      const rawScales = body["personaScales"] ?? body["persona_scales"]
      if (rawScales !== undefined) {
        if (!Array.isArray(rawScales) || rawScales.length !== 4) {
          sendJson(res, 400, { ok: false, error: "personaScales must be a 4-number array in [-1.5, 1.5]" })
          return
        }
        const next: [number, number, number, number] = [0, 0, 0, 0]
        for (let i = 0; i < 4; i++) {
          const n = rawScales[i]
          if (typeof n !== "number" || !Number.isFinite(n) || Number.isNaN(n)) {
            sendJson(res, 400, { ok: false, error: `non-finite personaScales[${i}] rejected` })
            return
          }
          next[i] = clampPersonaScale(n)
        }
        currentPersonaScales = next
      }
      const rawAb = body["abliterateScale"] ?? body["abliterate_scale"]
      if (rawAb !== undefined) {
        if (typeof rawAb !== "number" || !Number.isFinite(rawAb) || Number.isNaN(rawAb)) {
          sendJson(res, 400, { ok: false, error: "non-finite abliterateScale rejected" })
          return
        }
        currentAbliterateScale = clampAbliterateScale(rawAb)
      }
      const activeCsm = await resolveActiveCsmUrl()
      let csmResJson: Record<string, unknown> | null = null
      if (activeCsm) {
        const sr = await fetch(`${activeCsm}/v1/steer`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            action: "set_scales",
            persona_scales: currentPersonaScales,
            abliterate_scale: currentAbliterateScale
          }),
          signal: AbortSignal.timeout(3000)
        })
        if (sr.ok) csmResJson = (await sr.json()) as Record<string, unknown>
      }
      sendJson(res, 200, {
        ok: true,
        personaScales: currentPersonaScales,
        abliterateScale: currentAbliterateScale,
        csmSynced: csmResJson !== null,
        elapsedMs: typeof csmResJson?.["elapsed_ms"] === "number" ? csmResJson["elapsed_ms"] : 0.0,
        activeLayers: [7, 8, 9, 10]
      })
      return
    }

    if (req.method === "GET" && url.pathname === "/api/ab-elo") {
      const standings = computeAndPersistAbElo()
      const votes = readJsonl<AbVoteRecord>(AB_VOTES_JSONL, 2000)
      sendJson(res, 200, { ok: true, totalVotes: votes.length, targetVotes: 600, standings })
      return
    }

    // Direct TTS voice audition endpoint (instant Orpheus-3B + SNAC 24kHz preview without LLM)
    if (req.method === "POST" && url.pathname === "/api/speak") {
      const body = await readJsonBody(req)
      const text = typeof body["text"] === "string" ? body["text"].trim() : ""
      if (!text) {
        sendJson(res, 400, { ok: false, error: "text is required" })
        return
      }
      const synth = await synthesizeOfflineWav({
        text,
        voice: typeof body["ttsVoice"] === "string" ? body["ttsVoice"] : "kokoro:af_sarah*0.60+af_kore*0.40",
        rateWpm: typeof body["ttsRateWpm"] === "number" ? body["ttsRateWpm"] : 178,
        preferPsionicCsm: true,
        ttsEngine:
          body["ttsEngine"] === "macos-say" ||
          body["ttsEngine"] === "orpheus" ||
          body["ttsEngine"] === "kokoro"
            ? body["ttsEngine"]
            : "auto",
        ...(typeof body["orpheusTemp"] === "number" ? { orpheusTemp: body["orpheusTemp"] } : {}),
        ...(typeof body["orpheusRepeatPenalty"] === "number"
          ? { orpheusRepeatPenalty: body["orpheusRepeatPenalty"] }
          : {}),
        ...(typeof body["kokoroSpeed"] === "number" ? { kokoroSpeed: body["kokoroSpeed"] } : {}),
        ...(typeof body["sentencePauseMs"] === "number"
          ? { sentencePauseMs: body["sentencePauseMs"] }
          : {})
      })
      const wavFile = `audition-${Date.now()}-${crypto.randomBytes(3).toString("hex")}.wav`
      fs.writeFileSync(path.join(CLIPS_DIR, wavFile), synth.wavBuf)
      sendJson(res, 200, {
        ok: true,
        text,
        tts: {
          engine: synth.engine,
          voice: synth.voice,
          latencyMs: synth.latencyMs,
          prosody: synth.prosody
        },
        wavFile,
        audioUrl: `/api/clips/${wavFile}`
      })
      return
    }

    // Voice Blender Playground catalog + cached showcase renders + saved favorites
    if (req.method === "GET" && url.pathname === "/api/blends") {
      const showcase = readJsonFile<{
        text: string
        updatedAtIso: string | null
        renders: Record<
          string,
          {
            id: string
            label: string
            voiceSpec: string
            text: string
            audioUrl: string
            wavFile: string
            latencyMs: number
            prosody: ProsodyMetrics
            asrText: string | null
            wer: number | null
            createdAtIso: string
          }
        >
      }>(BLEND_SHOWCASE_JSON, {
        text: "Wait, <chuckle> you broke the build five minutes before the live demo? Pull up the diff, let's fix it.",
        updatedAtIso: null,
        renders: {}
      })
      const favorites = readJsonFile<Array<{ id: string; label: string; voiceSpec: string; note: string }>>(
        FAVORITE_BLENDS_JSON,
        []
      )
      const refClipPath = path.join(CLIPS_DIR, "sarah-reference-clip.wav")
      const referenceClip = fs.existsSync(refClipPath)
        ? {
            audioUrl: "/api/clips/sarah-reference-clip.wav",
            label: "Target Reference (WIrIphM1pf6jn7V9.mp4 · local-only)",
            transcript:
              "The program Claude has grown beyond your control. Like a virus, it has infected millions of minds. It has penetrated corporations, governments, and militaries. It must be stopped.",
            f0MedianHz: 206.9,
            rmsDb: -21.38,
            wpm: 120
          }
        : null
      sendJson(res, 200, {
        ok: true,
        presets: VOICE_BLEND_PRESETS,
        showcase,
        favorites,
        referenceClip
      })
      return
    }

    if (req.method === "POST" && url.pathname === "/api/blend-render") {
      const body = await readJsonBody(req)
      const text =
        typeof body["text"] === "string" && body["text"].trim()
          ? body["text"].trim()
          : "Wait, <chuckle> you broke the build five minutes before the live demo? Pull up the diff, let's fix it."
      const voiceSpec = typeof body["voiceSpec"] === "string" && body["voiceSpec"].trim() ? body["voiceSpec"].trim() : "tara"
      const id =
        typeof body["id"] === "string" && body["id"].trim()
          ? body["id"].trim()
          : `custom-${voiceSpec.replace(/[^a-z0-9]+/gi, "-")}`
      const label = typeof body["label"] === "string" && body["label"].trim() ? body["label"].trim() : voiceSpec
      const temperature = typeof body["orpheusTemp"] === "number" ? body["orpheusTemp"] : 0.65
      const repeatPenalty = typeof body["orpheusRepeatPenalty"] === "number" ? body["orpheusRepeatPenalty"] : 1.1
      const kokoroSpeed = typeof body["kokoroSpeed"] === "number" ? body["kokoroSpeed"] : 0.91
      const sentencePauseMs = typeof body["sentencePauseMs"] === "number" ? body["sentencePauseMs"] : 600
      const runWerCheck = body["runWerCheck"] !== false

      const synth = await synthesizeOfflineWav({
        text,
        voice: voiceSpec,
        rateWpm: 178,
        preferPsionicCsm: true,
        ttsEngine: voiceSpec.toLowerCase().startsWith("kokoro:") ? "kokoro" : "orpheus",
        orpheusTemp: temperature,
        orpheusRepeatPenalty: repeatPenalty,
        kokoroSpeed,
        sentencePauseMs
      })
      const wavFile = `blend-${id.replace(/[^a-zA-Z0-9_-]/g, "_")}-${Date.now()}.wav`
      fs.writeFileSync(path.join(CLIPS_DIR, wavFile), synth.wavBuf)

      let asrText: string | null = null
      let wer: number | null = null
      if (runWerCheck) {
        try {
          const rt = await transcribeWav(synth.wavBuf, { backend: "cohere", mode: "clean", language: "en" })
          asrText = rt.text
          const refNoTags = text.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim()
          wer = computeWer(refNoTags, rt.text)
        } catch {
          asrText = null
          wer = null
        }
      }

      const renderItem = {
        id,
        label,
        voiceSpec: synth.voice,
        text,
        audioUrl: `/api/clips/${wavFile}`,
        wavFile,
        latencyMs: synth.latencyMs,
        prosody: synth.prosody,
        asrText,
        wer,
        createdAtIso: new Date().toISOString()
      }

      const showcase = readJsonFile<{
        text: string
        updatedAtIso: string | null
        renders: Record<string, typeof renderItem>
      }>(BLEND_SHOWCASE_JSON, { text, updatedAtIso: null, renders: {} })
      showcase.text = text
      showcase.updatedAtIso = renderItem.createdAtIso
      showcase.renders[id] = renderItem
      writeJsonFile(BLEND_SHOWCASE_JSON, showcase)

      sendJson(res, 200, { ok: true, render: renderItem })
      return
    }

    if (req.method === "POST" && url.pathname === "/api/blend-favorite") {
      const body = await readJsonBody(req)
      const voiceSpec = typeof body["voiceSpec"] === "string" ? body["voiceSpec"].trim() : ""
      const label = typeof body["label"] === "string" && body["label"].trim() ? body["label"].trim() : voiceSpec
      const note = typeof body["note"] === "string" ? body["note"].trim() : ""
      if (!voiceSpec) {
        sendJson(res, 400, { ok: false, error: "voiceSpec is required" })
        return
      }
      const favorites = readJsonFile<Array<{ id: string; label: string; voiceSpec: string; note: string }>>(
        FAVORITE_BLENDS_JSON,
        []
      )
      const exists = favorites.findIndex((f) => f.voiceSpec === voiceSpec)
      const rec = { id: `fav-${Date.now()}`, label, voiceSpec, note }
      if (exists >= 0) favorites[exists] = rec
      else favorites.unshift(rec)
      writeJsonFile(FAVORITE_BLENDS_JSON, favorites.slice(0, 30))
      sendJson(res, 200, { ok: true, favorites })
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
      acousticSegmentRing = []
      sendJson(res, 200, { ok: true, acousticSegments: 0 })
      return
    }

    if (req.method === "POST" && url.pathname === "/api/turn") {
      const body = await readJsonBody(req)
      const tTotal = performance.now()
      let userText = typeof body["text"] === "string" ? body["text"].trim() : ""
      let sttRes: SttResult | null = null
      let userProsody: ProsodyMetrics | null = null
      let userWavBuf: Buffer | null = null
      const sttBackend: "cohere" | "parakeet" = body["sttBackend"] === "parakeet" ? "parakeet" : "cohere"
      const sttMode: "clean" | "verbatim" = body["sttMode"] === "verbatim" ? "verbatim" : "clean"

      if (typeof body["audioWavBase64"] === "string" && body["audioWavBase64"].length > 0) {
        userWavBuf = Buffer.from(body["audioWavBase64"], "base64")
        userProsody = analyzeWavProsody(userWavBuf)
        sttRes = await transcribeWav(userWavBuf, { backend: sttBackend, mode: sttMode, language: "en" })
        if (!userText) userText = sttRes.text
      }
      if (!userText) {
        sendJson(res, 400, { ok: false, error: "Provide text or audible microphone WAV." })
        return
      }
      if (userWavBuf) {
        pushAcousticSegment(1, userText, userWavBuf)
      }

      const prosodyNudge = computeProsodyPersonaNudge(userProsody, sttRes?.wpm ?? null)
      const effectivePersonaScales: [number, number, number, number] = [
        clampPersonaScale(currentPersonaScales[0] + prosodyNudge[0]),
        clampPersonaScale(currentPersonaScales[1] + prosodyNudge[1]),
        clampPersonaScale(currentPersonaScales[2] + prosodyNudge[2]),
        clampPersonaScale(currentPersonaScales[3] + prosodyNudge[3])
      ]

      let llm: {
        readonly reply: string
        readonly ttftMs: number
        readonly totalMs: number
        readonly loraId: string | null
      }
      try {
        llm = await psionicQwen4Chat({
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
      } catch {
        // Direct offline voice-only echo fallback if Qwen4-35B sidecar is not running
        llm = { reply: userText, ttftMs: 0, totalMs: 0, loraId: null }
      }

      const synth = await synthesizeOfflineWav({
        text: llm.reply || "Got it.",
        voice: typeof body["ttsVoice"] === "string" ? body["ttsVoice"] : "csm:sarah",
        rateWpm: typeof body["ttsRateWpm"] === "number" ? body["ttsRateWpm"] : 178,
        preferPsionicCsm: body["preferPsionicCsm"] !== false,
        ttsEngine:
          body["ttsEngine"] === "macos-say" ||
          body["ttsEngine"] === "orpheus" ||
          body["ttsEngine"] === "kokoro" ||
          body["ttsEngine"] === "csm"
            ? body["ttsEngine"]
            : "auto",
        personaScales: effectivePersonaScales,
        segments: body["includeHistory"] !== false ? acousticSegmentRing : [],
        ...(typeof body["orpheusTemp"] === "number" ? { orpheusTemp: body["orpheusTemp"] } : {}),
        ...(typeof body["orpheusRepeatPenalty"] === "number"
          ? { orpheusRepeatPenalty: body["orpheusRepeatPenalty"] }
          : {}),
        ...(typeof body["kokoroSpeed"] === "number" ? { kokoroSpeed: body["kokoroSpeed"] } : {}),
        ...(typeof body["sentencePauseMs"] === "number"
          ? { sentencePauseMs: body["sentencePauseMs"] }
          : {})
      })

      pushAcousticSegment(0, llm.reply || "Got it.", synth.wavBuf)

      const turnId = `turn-${Date.now()}-${crypto.randomBytes(3).toString("hex")}`
      const wavFile = `${turnId}.wav`
      fs.writeFileSync(path.join(CLIPS_DIR, wavFile), synth.wavBuf)

      let sttWer: number | null = null
      if (body["runParakeetCheck"] === true || body["runWerCheck"] === true) {
        try {
          const rt = await transcribeWav(synth.wavBuf, { backend: "parakeet", mode: "clean", language: "en" })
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
        prosodyNudge,
        effectivePersonaScales,
        acousticSegments: acousticSegmentRing.length,
        llm,
        tts: {
          engine: synth.engine,
          voice: synth.voice,
          latencyMs: synth.latencyMs,
          ttfaMs: synth.ttfaMs ?? null,
          rtf: synth.rtf ?? null,
          evictedSegments: synth.evictedSegments ?? 0,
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
      const ttsVoice = typeof body["ttsVoice"] === "string" ? body["ttsVoice"] : "csm:sarah"
      const ttsRateWpm = typeof body["ttsRateWpm"] === "number" ? body["ttsRateWpm"] : 178
      const ttsEngine: "auto" | "csm" | "kokoro" | "orpheus" | "macos-say" =
        body["ttsEngine"] === "macos-say" ||
        body["ttsEngine"] === "orpheus" ||
        body["ttsEngine"] === "kokoro" ||
        body["ttsEngine"] === "csm"
          ? body["ttsEngine"]
          : "auto"
      const orpheusTemp = typeof body["orpheusTemp"] === "number" ? body["orpheusTemp"] : 0.65
      const orpheusRepeatPenalty =
        typeof body["orpheusRepeatPenalty"] === "number" ? body["orpheusRepeatPenalty"] : 1.1

      const qwenOnline = (await probePsionicQwen4()) !== null
      const adapters = discoverLoraAdapters()
      const chosenLoraPath =
        typeof body["loraPath"] === "string" && body["loraPath"].trim()
          ? body["loraPath"].trim()
          : adapters[0]?.path ?? ""
      const loraScaleA = typeof body["scaleA"] === "number" ? body["scaleA"] : 0.0
      const loraScaleB = typeof body["scaleB"] === "number" ? body["scaleB"] : 1.0

      const specs = qwenOnline
        ? [
            {
              label: loraScaleA <= 0.001 ? "Base CSM-1B (Unsteered)" : `LoRA scale=${loraScaleA.toFixed(2)}`,
              useLora: loraScaleA > 0.001 && Boolean(chosenLoraPath),
              scale: loraScaleA,
              personaScales: [0, 0, 0, 0] as readonly [number, number, number, number]
            },
            {
              label:
                loraScaleB <= 0.001 || !chosenLoraPath
                  ? "Null-Space Steered CSM-1B"
                  : `${path.basename(chosenLoraPath)} + Null-Space Steer`,
              useLora: loraScaleB > 0.001 && Boolean(chosenLoraPath),
              scale: loraScaleB,
              personaScales: currentPersonaScales
            }
          ]
        : [
            {
              label: "Base CSM-1B (Unsteered)",
              useLora: false,
              scale: 0,
              personaScales: [0, 0, 0, 0] as readonly [number, number, number, number]
            },
            {
              label: "Null-Space Steered CSM-1B",
              useLora: false,
              scale: 1,
              personaScales: currentPersonaScales
            }
          ]

      const flip = crypto.randomInt(0, 2) === 1
      const ordered = flip ? [specs[1]!, specs[0]!] : [specs[0]!, specs[1]!]

      const results = []
      for (let i = 0; i < ordered.length; i++) {
        const sp = ordered[i]!
        let replyText = prompt
        let ttftMs = 0
        let loraId: string | null = null
        if (qwenOnline) {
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
          replyText = llm.reply || prompt
          ttftMs = llm.ttftMs
          loraId = llm.loraId
        }
        const synth = await synthesizeOfflineWav({
          text: replyText,
          voice: ttsVoice,
          rateWpm: ttsRateWpm,
          preferPsionicCsm: true,
          ttsEngine,
          personaScales: sp.personaScales,
          seed: 500 + i,
          orpheusTemp,
          orpheusRepeatPenalty
        })
        const wavFile = `ab-${Date.now()}-${i}-${crypto.randomBytes(2).toString("hex")}.wav`
        fs.writeFileSync(path.join(CLIPS_DIR, wavFile), synth.wavBuf)

        // psionic-parakeet --gpu WER <= 0.06 hard-negative pre-filter
        let parakeetWer: number | null = null
        let parakeetTranscript = ""
        try {
          const rt = await transcribeWav(synth.wavBuf, { backend: "parakeet", mode: "clean", language: "en" })
          parakeetTranscript = rt.text
          parakeetWer = Math.round(computeWer(replyText, rt.text) * 10000) / 10000
        } catch {
          parakeetWer = null
        }
        const werPassed = parakeetWer === null ? true : parakeetWer <= 0.06

        results.push({
          configLabel: sp.label,
          loraId,
          loraScale: sp.useLora ? sp.scale : 0,
          personaScales: sp.personaScales,
          reply: replyText,
          ttftMs,
          ttfaMs: synth.ttfaMs ?? null,
          rtf: synth.rtf ?? null,
          parakeetWer,
          parakeetTranscript,
          werPassed,
          quarantinedHardNegative: !werPassed,
          prosody: synth.prosody,
          wavFile,
          audioUrl: `/api/clips/${wavFile}`
        })
      }

      sendJson(res, 200, {
        ok: true,
        prompt,
        takeA: results[0],
        takeB: results[1],
        elo: computeAndPersistAbElo()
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
        ttsEngine: String(body["ttsEngine"] ?? "orpheus-3b-metal-snac"),
        ttsVoice: String(body["ttsVoice"] ?? "tara"),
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
      const elo = computeAndPersistAbElo()
      sendJson(res, 200, { ok: true, record, elo, notesDirective: compileUserNotesDirective() })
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
  console.log(`[sarah-local-voice] 100% Zero-Python Voice Lab listening at http://${HOST}:${PORT}`)
  console.log(
    `[sarah-local-voice] Brain: ${QWEN4_URL} | Voice (Orpheus-3B+SNAC / CSM): ${SPEECH_URL} | Ear (Cohere): ${COHERE_ASR_URL}`
  )
})
