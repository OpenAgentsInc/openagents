// Firm reason: 6 (Electron main zero-Python Local Psionic Sarah voice orchestrator: Cohere Transcribe 2 Nano STT + Qwen4-35B-A3B tool-calling brain + Kokoro-82M 256d / psionic-csm-serve / Orpheus-3B+SNAC TTS).
import { net } from "electron"
import { execFile } from "node:child_process"
import crypto from "node:crypto"
import fs from "node:fs/promises"
import { createRequire } from "node:module"
import os from "node:os"
import path from "node:path"
import { promisify } from "node:util"
import { recordNonFatalError } from "@openagentsinc/shared/error-format.ts"
import {
  EchoReferenceBargeInGuard,
  SARAH_CANONICAL_SOUL,
  StreamingTtsSynthesisQueue,
  splitStreamingTtsSentences,
  type EchoBargeInEvaluation
} from "@openagentsinc/voice"
import { getDesktopProcessEnv } from "./desktopEnvConfig.ts"
import type { Qwen4LocalSupervisor } from "./psionic/qwen4-local.ts"
import type { TranscribeLocalSupervisor } from "./psionic/transcribe-local.ts"
import {
  SARAH_DESKTOP_ENV_TOOL_DECLARATIONS,
  executeDesktopEnvTool,
  getEnvironmentStatus,
  type DesktopEnvToolContext
} from "./environmentControl.ts"

const execFileAsync = promisify(execFile)
const HOME = os.homedir()

export const DEFAULT_DESKTOP_SARAH_VOICE = "kokoro:af_sarah*0.60+af_kore*0.40" as const
export const DEFAULT_DESKTOP_SARAH_MODEL = "psionic/qwen4-35b-a3b" as const

function readEnvUrl(names: ReadonlyArray<string>, fallback: string): string {
  const env = getDesktopProcessEnv()
  for (const name of names) {
    const val = (env[name] ?? "").trim()
    if (val) return val.replace(/\/$/, "")
  }
  return fallback
}

const EXTERNAL_QWEN4_URL = readEnvUrl(["OA_PSIONIC_QWEN4_URL", "PSIONIC_QWEN4_URL"], "http://127.0.0.1:8091")
const EXTERNAL_COHERE_URL = readEnvUrl(["PSIONIC_TRANSCRIBE_URL"], "http://127.0.0.1:18090")
const ORPHEUS_URL = readEnvUrl(["ORPHEUS_URL"], "http://127.0.0.1:8092")
const PSIONIC_CSM_URL = readEnvUrl(["PSIONIC_CSM_URL"], "http://127.0.0.1:8093")

const LAB_ROOT = path.join(HOME, ".openagents", "sarah-voice-lab")
const ORT_NODE_PKG = path.join(LAB_ROOT, "ort-node", "package.json")
const KOKORO_PKG = path.join(LAB_ROOT, "ort-node", "node_modules", "kokoro-js", "package.json")
const SNAC_ONNX_MODEL = path.join(HOME, ".openagents", "models", "snac-24khz", "decoder_model.onnx")
const PARAKEET_BIN = path.join(HOME, ".openagents", "bin", "psionic-parakeet")
const PARAKEET_MODEL = path.join(HOME, ".openagents", "models", "parakeet", "parakeet-tdt-0.6b-v3-541d1f99")

const KOKORO_VOICES = new Set([
  "af_sarah", "af_kore", "af_nicole", "af_river", "af_aoede", "af_bella",
  "af_nova", "af_heart", "af_sky", "af_jessica", "bf_emma", "bf_isabella", "bf_alice", "bf_lily"
])
const ORPHEUS_VOICES = new Set(["tara", "leah", "jess", "mia", "zoe", "leo", "dan", "zac"])

export interface SarahPsionicStackStatus {
  readonly qwen4Online: boolean
  readonly qwen4Url: string | null
  readonly cohereOnline: boolean
  readonly cohereUrl: string | null
  readonly kokoroReady: boolean
  readonly csmOnline: boolean
  readonly orpheusOnline: boolean
  readonly activeVoicePreset: string
  readonly activeTtsEngine: string
}

export interface SarahVoiceActionEvent {
  readonly id: string
  readonly toolName: string
  readonly title: string
  readonly summary: string
  readonly status: "running" | "done" | "error"
  readonly startedAtMs: number
  readonly endedAtMs: number | null
  readonly targetView: string | null
}

export interface SarahVoiceAudioChunkEvent {
  readonly index: number
  readonly sentence: string
  readonly audioPcm24kBase64: string
  readonly sampleRateHz: number
  readonly engine: string
  readonly voice: string
  readonly ttfaMs: number
}

export interface SarahVoiceTurnResult {
  readonly ok: boolean
  readonly error?: string
  readonly userText: string
  readonly reply: string
  readonly actions: ReadonlyArray<SarahVoiceActionEvent>
  readonly audioPcm24kBase64: string | null
  readonly audioChunksPcm24kBase64?: ReadonlyArray<string> | undefined
  readonly sampleRateHz: number
  readonly sttEngine: string | null
  readonly sttLatencyMs: number | null
  readonly llmModel: string
  readonly llmLatencyMs: number | null
  readonly ttsEngine: string
  readonly ttsVoice: string
  readonly ttsLatencyMs: number | null
  readonly ttfaMs: number | null
}

interface ChatMsg {
  readonly role: "system" | "user" | "assistant" | "tool"
  readonly content: string
  readonly tool_call_id?: string
  readonly name?: string
  readonly tool_calls?: Array<{
    readonly id: string
    readonly type: "function"
    readonly function: { readonly name: string; readonly arguments: string }
  }>
}

interface KokoroRuntime {
  readonly tts: {
    readonly tokenizer: (text: string, opts: { truncation: boolean }) => { input_ids: { dims: ReadonlyArray<number> } }
    readonly model: (inputs: Record<string, unknown>) => Promise<{ waveform: { data: Float32Array } }>
  }
  readonly Tensor: new (type: string, data: Float32Array | Array<number>, dims: ReadonlyArray<number>) => unknown
  readonly phonemize: (text: string, lang: string) => Promise<Array<string>>
  readonly voicesDir: string
}

let cachedKokoroPromise: Promise<KokoroRuntime> | null = null
const kokoroVecCache = new Map<string, Float32Array>()

let cachedOrt: {
  readonly Tensor: new (type: string, data: BigInt64Array, dims: ReadonlyArray<number>) => unknown
  readonly InferenceSession: {
    create(modelPath: string): Promise<{
      run(feeds: Record<string, unknown>): Promise<Record<string, { data: Float32Array }>>
    }>
  }
} | null = null
let cachedSnacPromise: Promise<{
  run(feeds: Record<string, unknown>): Promise<Record<string, { data: Float32Array }>>
}> | null = null

let activeVoicePreset: string = DEFAULT_DESKTOP_SARAH_VOICE
let history: Array<{ role: "user" | "assistant"; content: string }> = []
let activeAbort: AbortController | null = null
let activeTtsQueue: StreamingTtsSynthesisQueue<{
  pcm24k: Buffer
  engine: string
  voice: string
  latencyMs: number
}> | null = null
const desktopBargeInGuard = new EchoReferenceBargeInGuard()

export function recordDesktopSarahPlaybackRms(rms: number, nowMs?: number): void {
  desktopBargeInGuard.recordPlaybackRms(rms, nowMs)
}

export function evaluateDesktopSarahBargeIn(micRms: number, nowMs?: number): EchoBargeInEvaluation {
  return desktopBargeInGuard.evaluateMicFrame(micRms, nowMs)
}

async function pathExists(filePath: string): Promise<boolean> {
  try {
    await fs.access(filePath)
    return true
  } catch (err) {
    recordNonFatalError("sarah-voice-path-access", err)
    return false
  }
}

async function isKokoroInstalled(): Promise<boolean> {
  return pathExists(KOKORO_PKG)
}

async function isSnacInstalled(): Promise<boolean> {
  return (await pathExists(SNAC_ONNX_MODEL)) && (await pathExists(ORT_NODE_PKG))
}

async function loopbackHttp(
  urlStr: string,
  opts: {
    readonly method?: "GET" | "POST"
    readonly contentType?: string
    readonly body?: Buffer | string
    readonly timeoutMs?: number
    readonly signal?: AbortSignal
  } = {}
): Promise<{ readonly status: number; readonly body: Buffer }> {
  const timeoutSignal = AbortSignal.timeout(opts.timeoutMs ?? 15_000)
  const signal = opts.signal ? AbortSignal.any([opts.signal, timeoutSignal]) : timeoutSignal
  const bodyPayload =
    opts.body === undefined
      ? undefined
      : Buffer.isBuffer(opts.body)
        ? new Uint8Array(opts.body)
        : opts.body
  const res = await net.fetch(urlStr, {
    method: opts.method ?? "GET",
    ...(opts.contentType ? { headers: { "content-type": opts.contentType } } : {}),
    ...(bodyPayload !== undefined ? { body: bodyPayload } : {}),
    signal
  })
  const arr = await res.arrayBuffer()
  return { status: res.status, body: Buffer.from(arr) }
}

async function probeJson(url: string, timeoutMs = 1200): Promise<Record<string, unknown> | null> {
  try {
    const res = await loopbackHttp(url, { method: "GET", timeoutMs })
    if (res.status < 200 || res.status >= 300) return null
    return JSON.parse(res.body.toString("utf8")) as Record<string, unknown>
  } catch (err) {
    recordNonFatalError("sarah-voice-probe", err)
    return null
  }
}

async function getKokoroRuntime(): Promise<KokoroRuntime> {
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

async function loadKokoroVec(voicesDir: string, name: string): Promise<Float32Array> {
  const safe = KOKORO_VOICES.has(name) ? name : "af_sarah"
  const cached = kokoroVecCache.get(safe)
  if (cached) return cached
  const buf = await fs.readFile(path.join(voicesDir, `${safe}.bin`))
  const vec = new Float32Array(buf.buffer, buf.byteOffset, buf.byteLength / 4)
  kokoroVecCache.set(safe, vec)
  return vec
}

function parseKokoroSpec(spec: string): Array<{ voice: string; weight: number }> {
  const raw = spec.replace(/^kokoro:/i, "").trim()
  const out: Array<{ voice: string; weight: number }> = []
  for (const part of raw.split("+")) {
    const [vRaw, wRaw] = part.split("*")
    const v = (vRaw ?? "").trim().toLowerCase()
    const w = wRaw !== undefined ? Number.parseFloat(wRaw) : 1
    if (KOKORO_VOICES.has(v) && Number.isFinite(w) && w > 0) {
      out.push({ voice: v, weight: w })
    }
  }
  if (out.length === 0) return [{ voice: "af_sarah", weight: 0.6 }, { voice: "af_kore", weight: 0.4 }]
  const sum = out.reduce((a, x) => a + x.weight, 0)
  return out.map((x) => ({ voice: x.voice, weight: x.weight / sum }))
}

function floatToPcm16Buffer(samples: Float32Array): Buffer {
  const out = Buffer.allocUnsafe(samples.length * 2)
  for (let i = 0; i < samples.length; i++) {
    const s = Math.max(-1, Math.min(1, samples[i] ?? 0))
    out.writeInt16LE(s < 0 ? Math.round(s * 32768) : Math.round(s * 32767), i * 2)
  }
  return out
}

function extractWavPcmData(wavBuf: Buffer): Buffer {
  if (wavBuf.length < 44 || wavBuf.subarray(0, 4).toString("ascii") !== "RIFF") return wavBuf
  let off = 12
  while (off + 8 <= wavBuf.length) {
    const id = wavBuf.subarray(off, off + 4).toString("ascii")
    const sz = wavBuf.readUInt32LE(off + 4)
    if (id === "data") return wavBuf.subarray(off + 8, Math.min(wavBuf.length, off + 8 + sz))
    off += 8 + sz + (sz % 2)
  }
  return wavBuf.subarray(44)
}

function trimFloat(samples: Float32Array, padStart = 360, padEnd = 600): Float32Array {
  let st = 0
  let en = samples.length
  while (st < en && Math.abs(samples[st] ?? 0) < 0.0012) st++
  while (en > st && Math.abs(samples[en - 1] ?? 0) < 0.0012) en--
  if (en - st < 240) return samples
  return samples.subarray(Math.max(0, st - padStart), Math.min(samples.length, en + padEnd))
}

function concatFloats(chunks: ReadonlyArray<Float32Array>): Float32Array {
  const total = chunks.reduce((a, c) => a + c.length, 0)
  const out = new Float32Array(total)
  let p = 0
  for (const c of chunks) {
    out.set(c, p)
    p += c.length
  }
  return out
}

function splitSentences(text: string): Array<string> {
  const clean = text.replace(/<[^>]+>/g, " ").replace(/[*_`#]/g, "").replace(/\s+/g, " ").trim()
  if (!clean) return []
  return (clean.match(/[^.!?]+[.!?]+(?:\s|$)|[^.!?]+$/g) ?? [clean]).map((s) => s.trim()).filter(Boolean)
}

async function synthKokoroPcm24k(text: string, voiceSpec: string): Promise<{ pcm24k: Buffer; voice: string }> {
  const { tts, Tensor, phonemize, voicesDir } = await getKokoroRuntime()
  const recipe = parseKokoroSpec(voiceSpec)
  const vecs = await Promise.all(
    recipe.map(async (r) => ({ vec: await loadKokoroVec(voicesDir, r.voice), w: r.weight }))
  )
  const lang = recipe[0]!.voice.startsWith("b") ? "en-gb" : "en-us"
  const sentences = splitSentences(text)
  const chunks: Array<Float32Array> = []
  for (let i = 0; i < sentences.length; i++) {
    const ph = (await phonemize(sentences[i]!, lang)).join(" ")
    const { input_ids } = tts.tokenizer(ph, { truncation: true })
    const seqLen = input_ids.dims[input_ids.dims.length - 1] ?? 2
    const off = 256 * Math.min(Math.max(seqLen - 2, 0), 509)
    const style = new Float32Array(256)
    for (let k = 0; k < 256; k++) {
      let acc = 0
      for (const { vec, w } of vecs) acc += (vec[off + k] ?? 0) * w
      style[k] = acc
    }
    const { waveform } = await tts.model({
      input_ids,
      style: new Tensor("float32", style, [1, 256]),
      speed: new Tensor("float32", [0.92], [1])
    })
    chunks.push(trimFloat(waveform.data))
    if (i < sentences.length - 1) {
      chunks.push(new Float32Array(Math.floor(24000 * 0.45)))
    }
  }
  const label =
    recipe.length === 1
      ? `kokoro:${recipe[0]!.voice}`
      : `kokoro:${recipe.map((r) => `${r.voice}*${r.weight.toFixed(2)}`).join("+")}`
  return { pcm24k: floatToPcm16Buffer(concatFloats(chunks)), voice: label }
}

async function synthOrpheusPcm24k(text: string, voiceRaw: string, signal?: AbortSignal): Promise<{ pcm24k: Buffer; voice: string }> {
  if (!cachedOrt) {
    const req = createRequire(ORT_NODE_PKG)
    cachedOrt = req("onnxruntime-node")
  }
  if (!cachedSnacPromise) {
    cachedSnacPromise = cachedOrt!.InferenceSession.create(SNAC_ONNX_MODEL)
  }
  const session = await cachedSnacPromise
  const voice = ORPHEUS_VOICES.has(voiceRaw.toLowerCase()) ? voiceRaw.toLowerCase() : "tara"
  const cleanText = text.replace(/[*_`#]/g, "").replace(/\s+/g, " ").trim()
  const sentences = (cleanText.match(/[^.!?]+[.!?]+(?:\s|$)|[^.!?]+$/g) ?? [cleanText])
    .map((s) => s.trim())
    .filter(Boolean)
  const chunks: Array<Float32Array> = []
  for (let i = 0; i < sentences.length; i++) {
    const res = await loopbackHttp(`${ORPHEUS_URL}/v1/completions`, {
      method: "POST",
      contentType: "application/json",
      body: JSON.stringify({
        prompt: `<|audio|>${voice}: ${sentences[i]!}<|eot_id|>`,
        max_tokens: 900,
        temperature: 0.65,
        top_p: 0.95,
        repeat_penalty: 1.1,
        stop: ["<custom_token_2>", "<custom_token_0>"]
      }),
      timeoutMs: 35_000,
      ...(signal ? { signal } : {})
    })
    if (res.status < 200 || res.status >= 300) throw new Error(`Orpheus HTTP ${res.status}`)
    const data = JSON.parse(res.body.toString("utf8")) as { choices?: Array<{ text?: string }> }
    const raw = String(data.choices?.[0]?.text ?? "")
    const codes: Array<number> = []
    const re = /<custom_token_(\d+)>/g
    let m: RegExpExecArray | null
    while ((m = re.exec(raw)) !== null) {
      const n = Number.parseInt(m[1] ?? "0", 10)
      if (n < 10) continue
      const val = n - 10 - (codes.length % 7) * 4096
      if (val >= 0 && val < 4096) codes.push(val)
    }
    const F = Math.floor(codes.length / 7)
    if (F < 1) continue
    const c0 = new BigInt64Array(F)
    const c1 = new BigInt64Array(F * 2)
    const c2 = new BigInt64Array(F * 4)
    for (let j = 0; j < F; j++) {
      const b = j * 7
      c0[j] = BigInt(codes[b]!)
      c1[j * 2] = BigInt(codes[b + 1]!)
      c1[j * 2 + 1] = BigInt(codes[b + 4]!)
      c2[j * 4] = BigInt(codes[b + 2]!)
      c2[j * 4 + 1] = BigInt(codes[b + 3]!)
      c2[j * 4 + 2] = BigInt(codes[b + 5]!)
      c2[j * 4 + 3] = BigInt(codes[b + 6]!)
    }
    const out = await session.run({
      "audio_codes.0": new cachedOrt!.Tensor("int64", c0, [1, F]),
      "audio_codes.1": new cachedOrt!.Tensor("int64", c1, [1, F * 2]),
      "audio_codes.2": new cachedOrt!.Tensor("int64", c2, [1, F * 4])
    })
    const audio = out["audio_values"]?.data
    if (audio && audio.length > 0) chunks.push(trimFloat(audio, 480, 720))
    if (i < sentences.length - 1) chunks.push(new Float32Array(Math.floor(24000 * 0.45)))
  }
  return { pcm24k: floatToPcm16Buffer(concatFloats(chunks)), voice }
}

async function synthesizeDesktopSarahPcm24k(
  text: string,
  voicePreset: string,
  signal?: AbortSignal
): Promise<{ pcm24k: Buffer; engine: string; voice: string; latencyMs: number }> {
  const t0 = performance.now()
  const spec = (voicePreset || activeVoicePreset || DEFAULT_DESKTOP_SARAH_VOICE).trim()
  const lower = spec.toLowerCase()

  // 1. Explicit psionic-csm-serve (:8093)
  if (lower.startsWith("csm:")) {
    const csmHealth = await probeJson(`${PSIONIC_CSM_URL}/health`, 1000)
    if (csmHealth?.["ok"] === true) {
      const voice = spec.slice(4).trim() || "conversational_a"
      const res = await loopbackHttp(`${PSIONIC_CSM_URL}/v1/speak`, {
        method: "POST",
        contentType: "application/json",
        body: JSON.stringify({ text, voice }),
        timeoutMs: 30_000,
        ...(signal ? { signal } : {})
      })
      if (res.status >= 200 && res.status < 300) {
        return {
          pcm24k: extractWavPcmData(res.body),
          engine: "psionic-csm-metal",
          voice: `csm:${voice}`,
          latencyMs: Math.round((performance.now() - t0) * 10) / 10
        }
      }
    }
  }

  // 2. Kokoro-82M 256-dim vector blend (default!)
  if ((lower.startsWith("kokoro:") || lower === "sulafat" || lower === "sarah") && (await isKokoroInstalled())) {
    const kSpec = lower.startsWith("kokoro:") ? spec : DEFAULT_DESKTOP_SARAH_VOICE
    const out = await synthKokoroPcm24k(text, kSpec)
    return {
      pcm24k: out.pcm24k,
      engine: "kokoro-82m-onnx-256d",
      voice: out.voice,
      latencyMs: Math.round((performance.now() - t0) * 10) / 10
    }
  }

  // 3. Orpheus-3B Q8_0 (:8092) + SNAC 24kHz
  if (await isSnacInstalled()) {
    const orphHealth = await probeJson(`${ORPHEUS_URL}/health`, 1000)
    if (orphHealth?.["status"] === "ok") {
      const out = await synthOrpheusPcm24k(text, spec, signal)
      return {
        pcm24k: out.pcm24k,
        engine: "orpheus-3b-metal-snac",
        voice: out.voice,
        latencyMs: Math.round((performance.now() - t0) * 10) / 10
      }
    }
  }

  // 4. Fallback to psionic-csm-serve if online
  const csmHealth = await probeJson(`${PSIONIC_CSM_URL}/health`, 1000)
  if (csmHealth?.["ok"] === true) {
    const res = await loopbackHttp(`${PSIONIC_CSM_URL}/v1/speak`, {
      method: "POST",
      contentType: "application/json",
      body: JSON.stringify({ text, voice: "conversational_a" }),
      timeoutMs: 30_000,
      ...(signal ? { signal } : {})
    })
    if (res.status >= 200 && res.status < 300) {
      return {
        pcm24k: extractWavPcmData(res.body),
        engine: "psionic-csm-metal",
        voice: "csm:conversational_a",
        latencyMs: Math.round((performance.now() - t0) * 10) / 10
      }
    }
  }

  // 5. Graceful macOS native say fallback (24kHz PCM16)
  const tmpWav = path.join(os.tmpdir(), `oa-sarah-say-${crypto.randomUUID()}.wav`)
  try {
    const clean = text.replace(/<[^>]+>/g, " ").replace(/[*_`#]/g, "").trim()
    await execFileAsync(
      "say",
      ["-v", "Samantha", "-r", "178", "-o", tmpWav, "--data-format=LEI16@24000", clean],
      { timeout: 15_000 }
    )
    const wavBuf = await fs.readFile(tmpWav)
    return {
      pcm24k: extractWavPcmData(wavBuf),
      engine: "macos-native-say",
      voice: "Samantha",
      latencyMs: Math.round((performance.now() - t0) * 10) / 10
    }
  } finally {
    await fs.unlink(tmpWav).catch((err) => recordNonFatalError("sarah-say-cleanup", err))
  }
}

async function resolveQwen4BaseUrl(qwen4Local?: Qwen4LocalSupervisor | null): Promise<string> {
  const ext = await probeJson(`${EXTERNAL_QWEN4_URL}/health`, 1200)
  if (ext && (ext["status"] === "ok" || ext["ok"] === true)) {
    return EXTERNAL_QWEN4_URL
  }
  if (qwen4Local) {
    const url = await qwen4Local.ensureServerBaseUrl()
    return url.replace(/\/$/, "")
  }
  throw new Error(
    `Local Psionic Qwen4-35B server is offline (${EXTERNAL_QWEN4_URL}). Start psionic-qwen4-serve or download Qwen4 in Models.`
  )
}

async function transcribeDesktopWav(
  wavBuf: Buffer,
  transcribeLocal?: TranscribeLocalSupervisor | null
): Promise<{ text: string; engine: string; latencyMs: number }> {
  const t0 = performance.now()
  // 1. Prefer resident Cohere Transcribe 2 Nano on :18090
  const ext = await probeJson(`${EXTERNAL_COHERE_URL}/health`, 1000)
  if (ext?.["ok"] === true) {
    const res = await loopbackHttp(
      `${EXTERNAL_COHERE_URL}/v1/audio/transcriptions?language=en&mode=clean`,
      { method: "POST", contentType: "audio/wav", body: wavBuf, timeoutMs: 25_000 }
    )
    if (res.status >= 200 && res.status < 300) {
      const d = JSON.parse(res.body.toString("utf8")) as { text?: string; timing?: { total_ms?: number } }
      return {
        text: String(d.text ?? "").trim(),
        engine: "cohere-transcribe-2-nano",
        latencyMs: Math.round(
          typeof d.timing?.total_ms === "number" ? d.timing.total_ms : performance.now() - t0
        )
      }
    }
  }

  // 2. Desktop's managed TranscribeLocalSupervisor (Cohere Transcribe 2)
  if (transcribeLocal) {
    const res = await transcribeLocal.transcribeAudio({
      audioBytes: wavBuf,
      contentType: "audio/wav",
      mode: "clean",
      language: "en"
    })
    return {
      text: res.text.trim(),
      engine: "cohere-transcribe-2-nano",
      latencyMs: Math.round(performance.now() - t0)
    }
  }

  // 3. Native psionic-parakeet fallback
  if ((await pathExists(PARAKEET_BIN)) && (await pathExists(PARAKEET_MODEL))) {
    const tmp = path.join(os.tmpdir(), `oa-sarah-stt-${crypto.randomUUID()}.wav`)
    await fs.writeFile(tmp, wavBuf)
    try {
      const { stdout } = await execFileAsync(
        PARAKEET_BIN,
        ["transcribe", PARAKEET_MODEL, tmp, "--gpu", "--json"],
        { timeout: 25_000, maxBuffer: 4 * 1024 * 1024 }
      )
      const parsed = JSON.parse(stdout) as { text?: string }
      return {
        text: String(parsed.text ?? "").trim(),
        engine: "parakeet-tdt-0.6b-v3",
        latencyMs: Math.round(performance.now() - t0)
      }
    } finally {
      await fs.unlink(tmp).catch((err) => recordNonFatalError("sarah-stt-cleanup", err))
    }
  }

  throw new Error("No local Psionic STT engine available (Cohere Transcribe 2 Nano / Parakeet offline).")
}

function parseFallbackXmlToolCalls(content: string): Array<{
  id: string
  type: "function"
  function: { name: string; arguments: string }
}> {
  const calls: Array<{
    id: string
    type: "function"
    function: { name: string; arguments: string }
  }> = []
  const re = /<tool_call>\s*(\{[\s\S]*?\})\s*<\/tool_call>/g
  let m: RegExpExecArray | null
  while ((m = re.exec(content)) !== null) {
    try {
      const parsed = JSON.parse(m[1]!) as { name?: string; arguments?: unknown }
      if (typeof parsed.name === "string" && parsed.name.trim()) {
        calls.push({
          id: `tc_${crypto.randomBytes(4).toString("hex")}`,
          type: "function",
          function: {
            name: parsed.name.trim(),
            arguments:
              typeof parsed.arguments === "string"
                ? parsed.arguments
                : JSON.stringify(parsed.arguments ?? {})
          }
        })
      }
    } catch (err) {
      recordNonFatalError("sarah-parse-xml-tool", err)
    }
  }
  return calls
}

export function setDesktopSarahVoicePreset(preset: string): string {
  const trimmed = preset.trim()
  if (trimmed) activeVoicePreset = trimmed
  return activeVoicePreset
}

export function getDesktopSarahVoicePreset(): string {
  return activeVoicePreset
}

export function resetDesktopSarahSession(): void {
  history = []
  activeTtsQueue?.cancel()
  activeTtsQueue = null
  desktopBargeInGuard.reset()
  activeAbort?.abort()
  activeAbort = null
}

export function interruptDesktopSarahTurn(): void {
  activeTtsQueue?.cancel()
  activeTtsQueue = null
  desktopBargeInGuard.reset()
  activeAbort?.abort()
  activeAbort = null
}

export async function probeSarahPsionicStack(): Promise<SarahPsionicStackStatus> {
  const [qwen4, cohere, csm, orph, kokoroReady, snacReady] = await Promise.all([
    probeJson(`${EXTERNAL_QWEN4_URL}/health`, 800),
    probeJson(`${EXTERNAL_COHERE_URL}/health`, 800),
    probeJson(`${PSIONIC_CSM_URL}/health`, 800),
    probeJson(`${ORPHEUS_URL}/health`, 800),
    isKokoroInstalled(),
    isSnacInstalled()
  ])
  const csmOnline = csm?.["ok"] === true
  const orpheusOnline = orph?.["status"] === "ok" && snacReady
  const activeTtsEngine = kokoroReady
    ? "kokoro-82m-onnx-256d"
    : csmOnline
      ? "psionic-csm-metal"
      : orpheusOnline
        ? "orpheus-3b-metal-snac"
        : "macos-native-say"
  return {
    qwen4Online: Boolean(qwen4 && (qwen4["status"] === "ok" || qwen4["ok"] === true)),
    qwen4Url: qwen4 ? EXTERNAL_QWEN4_URL : null,
    cohereOnline: cohere?.["ok"] === true,
    cohereUrl: cohere?.["ok"] === true ? EXTERNAL_COHERE_URL : null,
    kokoroReady,
    csmOnline,
    orpheusOnline,
    activeVoicePreset,
    activeTtsEngine
  }
}

export async function runDesktopSarahTurn(opts: {
  readonly audioWavBase64?: string | undefined
  readonly text?: string | undefined
  readonly voicePreset?: string | undefined
  readonly qwen4Local?: Qwen4LocalSupervisor | null
  readonly transcribeLocal?: TranscribeLocalSupervisor | null
  readonly envCtx: DesktopEnvToolContext
  readonly onActionUpdate?: (action: SarahVoiceActionEvent) => void
  readonly onAudioChunk?: ((chunk: SarahVoiceAudioChunkEvent) => void) | undefined
}): Promise<SarahVoiceTurnResult> {
  const tStart = performance.now()
  activeTtsQueue?.cancel()
  activeTtsQueue = null
  activeAbort?.abort()
  const controller = new AbortController()
  activeAbort = controller

  let userText = (opts.text ?? "").trim()
  let sttEngine: string | null = null
  let sttLatencyMs: number | null = null

  try {
    if (!userText && opts.audioWavBase64) {
      const wavBuf = Buffer.from(opts.audioWavBase64, "base64")
      const stt = await transcribeDesktopWav(wavBuf, opts.transcribeLocal)
      userText = stt.text
      sttEngine = stt.engine
      sttLatencyMs = stt.latencyMs
    }

    if (!userText) {
      return {
        ok: true,
        userText: "",
        reply: "",
        actions: [],
        audioPcm24kBase64: null,
        sampleRateHz: 24000,
        sttEngine,
        sttLatencyMs,
        llmModel: DEFAULT_DESKTOP_SARAH_MODEL,
        llmLatencyMs: null,
        ttsEngine: "none",
        ttsVoice: opts.voicePreset || activeVoicePreset,
        ttsLatencyMs: null,
        ttfaMs: null
      }
    }

    const qwen4BaseUrl = await resolveQwen4BaseUrl(opts.qwen4Local)
    const envSnap = await getEnvironmentStatus(opts.envCtx.cwd).catch((err) => {
      recordNonFatalError("sarah-env-snapshot", err)
      return null
    })
    const envLine = envSnap?.data
      ? `Current desktop state: time=${String(envSnap.data["localTime"] ?? "")}, frontmostApp=${String(envSnap.data["frontmostApp"] ?? "OpenAgents")}, volume=${String(envSnap.data["volumePercent"] ?? "?")}%, darkMode=${String(envSnap.data["darkMode"] ?? "?")}, workspace=${opts.envCtx.cwd}.`
      : `Active OpenAgents workspace: ${opts.envCtx.cwd}.`

    const systemPrompt = [
      SARAH_CANONICAL_SOUL,
      "DESKTOP VOICE & CONTROL RULE: You are Sarah, the live local voice of OpenAgents Desktop running on Psionic.",
      "Reply in 1 to 2 calm, crisp, declarative spoken sentences (under 30 words unless explaining). No markdown, no bullet lists, no corporate filler, no exclamation marks.",
      "When the user asks to open an app, open a website, change volume/mute, toggle dark mode, control Spotify/Music, read/write the clipboard, send a notification, reveal a file, switch desktop views, or run a quick command, CALL THE TOOL IMMEDIATELY instead of saying you cannot.",
      envLine
    ].join("\n\n")

    const messages: Array<ChatMsg> = [{ role: "system", content: systemPrompt }]
    for (const item of history.slice(-10)) {
      messages.push({ role: item.role, content: item.content })
    }
    messages.push({ role: "user", content: userText })

    const actions: Array<SarahVoiceActionEvent> = []
    const tLlmStart = performance.now()
    let reply = ""

    for (let hop = 0; hop < 3; hop++) {
      if (controller.signal.aborted) throw new Error("Turn interrupted")
      const res = await loopbackHttp(`${qwen4BaseUrl}/v1/chat/completions`, {
        method: "POST",
        contentType: "application/json",
        body: JSON.stringify({
          model: "qwen4-35b-a3b",
          messages,
          tools: SARAH_DESKTOP_ENV_TOOL_DECLARATIONS,
          tool_choice: "auto",
          temperature: 0.4,
          top_p: 0.9,
          max_tokens: 180,
          reasoning_effort: "none"
        }),
        timeoutMs: 45_000,
        signal: controller.signal
      })
      if (res.status < 200 || res.status >= 300) {
        throw new Error(`psionic-qwen4-serve HTTP ${res.status}: ${res.body.toString("utf8").slice(0, 180)}`)
      }
      const data = JSON.parse(res.body.toString("utf8")) as {
        choices?: Array<{
          message?: {
            content?: string | null
            tool_calls?: Array<{
              id: string
              type: "function"
              function: { name: string; arguments: string }
            }>
          }
        }>
      }
      const msg = data.choices?.[0]?.message
      const rawContent = String(msg?.content ?? "").trim()
      const nativeCalls = Array.isArray(msg?.tool_calls) ? msg.tool_calls : []
      const calls = nativeCalls.length > 0 ? nativeCalls : parseFallbackXmlToolCalls(rawContent)

      if (calls.length === 0) {
        reply = rawContent.replace(/<tool_call>[\s\S]*?<\/tool_call>/g, "").trim()
        break
      }

      messages.push({ role: "assistant", content: rawContent, tool_calls: calls })

      for (const tc of calls) {
        const startedAtMs = Date.now()
        const actionId = tc.id || `act_${crypto.randomBytes(3).toString("hex")}`
        const toolName = tc.function.name
        let parsedArgs: Record<string, unknown> = {}
        try {
          parsedArgs = JSON.parse(tc.function.arguments || "{}") as Record<string, unknown>
        } catch (err) {
          recordNonFatalError("sarah-parse-tool-args", err)
          parsedArgs = {}
        }
        const runningAction: SarahVoiceActionEvent = {
          id: actionId,
          toolName,
          title: toolName.replace(/_/g, " "),
          summary: `Running ${toolName}…`,
          status: "running",
          startedAtMs,
          endedAtMs: null,
          targetView: null
        }
        opts.onActionUpdate?.(runningAction)

        const toolResult = await executeDesktopEnvTool(toolName, parsedArgs, opts.envCtx)
        const settledAction: SarahVoiceActionEvent = {
          id: actionId,
          toolName,
          title: toolName.replace(/_/g, " "),
          summary: toolResult.summary,
          status: toolResult.ok ? "done" : "error",
          startedAtMs,
          endedAtMs: Date.now(),
          targetView: toolResult.targetView ?? null
        }
        actions.push(settledAction)
        opts.onActionUpdate?.(settledAction)

        messages.push({
          role: "tool",
          tool_call_id: actionId,
          name: toolName,
          content: JSON.stringify(toolResult)
        })
      }
    }

    const llmLatencyMs = Math.round(performance.now() - tLlmStart)
    if (!reply) {
      reply = actions.length > 0 ? `${actions.map((a) => a.summary).join(". ")}.` : "Done."
    }

    history.push({ role: "user", content: userText })
    history.push({ role: "assistant", content: reply })
    if (history.length > 20) history = history.slice(-20)

    if (controller.signal.aborted) throw new Error("Turn interrupted")

    const presetToUse = opts.voicePreset || activeVoicePreset
    const sentences = splitStreamingTtsSentences(reply)
    const tTtsStart = performance.now()
    const synthesizedBuffers: Array<Buffer> = []
    const audioChunksPcm24kBase64: Array<string> = []
    let firstChunkTtfaMs: number | null = null
    let resolvedEngine = "none"
    let resolvedVoice = presetToUse
    let scheduleCursorMs = Date.now()

    const ttsQueue = new StreamingTtsSynthesisQueue<{
      pcm24k: Buffer
      engine: string
      voice: string
      latencyMs: number
    }>({
      synthesize: (sentence, _idx, queueSignal) => {
        if (controller.signal.aborted || queueSignal.aborted) {
          return Promise.reject(new Error("Turn interrupted"))
        }
        return synthesizeDesktopSarahPcm24k(sentence, presetToUse, controller.signal)
      },
      onChunkReady: ({ index, sentence, result }) => {
        if (controller.signal.aborted) return
        if (firstChunkTtfaMs === null) {
          firstChunkTtfaMs = Math.round(performance.now() - tStart)
        }
        resolvedEngine = result.engine
        resolvedVoice = result.voice
        synthesizedBuffers.push(result.pcm24k)
        const chunkB64 = result.pcm24k.toString("base64")
        audioChunksPcm24kBase64.push(chunkB64)
        scheduleCursorMs = desktopBargeInGuard.recordScheduledPcm16Base64(
          chunkB64,
          24_000,
          Math.max(Date.now(), scheduleCursorMs)
        )
        opts.onAudioChunk?.({
          index,
          sentence,
          audioPcm24kBase64: chunkB64,
          sampleRateHz: 24000,
          engine: result.engine,
          voice: result.voice,
          ttfaMs: firstChunkTtfaMs
        })
      }
    })
    activeTtsQueue = ttsQueue
    const onAbortCancelQueue = (): void => {
      ttsQueue.cancel()
    }
    controller.signal.addEventListener("abort", onAbortCancelQueue, { once: true })
    try {
      for (const sentence of sentences) {
        ttsQueue.enqueueSentence(sentence)
      }
      await ttsQueue.drain()
    } finally {
      controller.signal.removeEventListener("abort", onAbortCancelQueue)
      if (activeTtsQueue === ttsQueue) activeTtsQueue = null
    }

    if (controller.signal.aborted) throw new Error("Turn interrupted")

    const combinedPcm =
      synthesizedBuffers.length > 0 ? Buffer.concat(synthesizedBuffers) : Buffer.alloc(0)
    const ttsLatencyMs = Math.round((performance.now() - tTtsStart) * 10) / 10
    const ttfaMs = firstChunkTtfaMs ?? Math.round(performance.now() - tStart)

    return {
      ok: true,
      userText,
      reply,
      actions,
      audioPcm24kBase64: combinedPcm.length > 0 ? combinedPcm.toString("base64") : null,
      audioChunksPcm24kBase64,
      sampleRateHz: 24000,
      sttEngine,
      sttLatencyMs,
      llmModel: DEFAULT_DESKTOP_SARAH_MODEL,
      llmLatencyMs,
      ttsEngine: resolvedEngine,
      ttsVoice: resolvedVoice,
      ttsLatencyMs,
      ttfaMs
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err)
    return {
      ok: false,
      error: msg,
      userText,
      reply: "",
      actions: [],
      audioPcm24kBase64: null,
      sampleRateHz: 24000,
      sttEngine,
      sttLatencyMs,
      llmModel: DEFAULT_DESKTOP_SARAH_MODEL,
      llmLatencyMs: null,
      ttsEngine: "error",
      ttsVoice: opts.voicePreset || activeVoicePreset,
      ttsLatencyMs: null,
      ttfaMs: null
    }
  } finally {
    if (activeAbort === controller) activeAbort = null
  }
}
