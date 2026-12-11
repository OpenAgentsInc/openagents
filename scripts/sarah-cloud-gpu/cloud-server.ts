/**
 * Zero-Python Cloud Psionic Sarah Voice Server (Linux + NVIDIA CUDA)
 *
 * Runs behind Caddy HTTPS on a GCP GPU node (H100 / RTX PRO 6000 / L4 / A100)
 * with strict Bearer token auth (`SARAH_CLOUD_GPU_TOKEN` from GCP Secret Manager).
 *
 * Engines:
 *  - Brain:   OpenAI-compatible CUDA llama-server / psionic-qwen4-serve (:8091)
 *  - Ear:     CUDA whisper-server / psionic-transcribe-serve (:18090)
 *  - Mouth 1: Kokoro-82M fp32 ONNX (`kokoro-js`) with true 256-dim linear speaker blending
 *  - Mouth 2: Orpheus-3B Q8_0 CUDA llama-server (:8092) + SNAC 24 kHz ONNX (`onnxruntime-node`)
 */
import { createServer, type IncomingMessage, type ServerResponse } from "node:http"
import { timingSafeEqual } from "node:crypto"
import { execFile } from "node:child_process"
import { promisify } from "node:util"
import { hostname } from "node:os"

const execFileAsync = promisify(execFile)

const PORT = Number(process.env["SARAH_CLOUD_PORT"] ?? "5181")
const HOST = process.env["SARAH_CLOUD_HOST"] ?? "127.0.0.1"
const AUTH_TOKEN = (process.env["SARAH_CLOUD_GPU_TOKEN"] ?? "").trim()
const BRAIN_URL = (process.env["SARAH_BRAIN_URL"] ?? "http://127.0.0.1:8091").replace(/\/+$/, "")
const ORPHEUS_URL = (process.env["SARAH_ORPHEUS_URL"] ?? "http://127.0.0.1:8092").replace(/\/+$/, "")
const STT_URL = (process.env["SARAH_STT_URL"] ?? "http://127.0.0.1:18090").replace(/\/+$/, "")
const SNAC_MODEL_PATH = process.env["SARAH_SNAC_ONNX"] ?? "/opt/sarah/models/snac_24khz.onnx"
const BRAIN_MODEL_LABEL = process.env["SARAH_BRAIN_MODEL"] ?? "qwen3-30b-a3b-cloud"
const DEFAULT_VOICE = process.env["SARAH_DEFAULT_VOICE"] ?? "kokoro:af_sarah*0.60+af_kore*0.40"

export const CLOUD_VOICE_PRESETS = [
  { id: "kokoro:af_sarah*0.60+af_kore*0.40", label: "Tactical Sarah (60/40)" },
  { id: "kokoro:af_sarah*0.70+af_nicole*0.30", label: "Calm Sarah (70/30)" },
  { id: "kokoro:af_sarah*0.50+af_kore*0.30+af_bella*0.20", label: "Balanced Sarah (50/30/20)" },
  { id: "kokoro:af_kore*0.65+bf_emma*0.35", label: "Command Sarah (65/35)" },
  { id: "orpheus:tara", label: "Orpheus Tara" },
  { id: "orpheus:leah", label: "Orpheus Leah" },
  { id: "orpheus:zoe", label: "Orpheus Zoe" }
] as const

const SARAH_SYSTEM_PROMPT = [
  "You are Sarah, the voice of OpenAgents running live on Chris's private Cloud GPU.",
  "Speak naturally, concisely, and directly — calm, sharp, slightly tactical, never announcer-like or wordy.",
  "Keep spoken replies to 1–3 tight sentences unless Chris asks for a detailed breakdown.",
  "Never output markdown bullets, asterisks, code fences, or URLs in spoken replies — speak cleanly as natural speech.",
  "Use your tools when Chris asks about GPU status, RSI Capacity Hunter status, or OpenAgents GitHub repos."
].join(" ")

const CLOUD_TOOLS = [
  {
    type: "function",
    function: {
      name: "gpu_status",
      description: "Check live NVIDIA GPU utilization, VRAM usage, and temperature on this Cloud Sarah node.",
      parameters: { type: "object", properties: {}, required: [] }
    }
  },
  {
    type: "function",
    function: {
      name: "rsi_hunter_status",
      description: "Read the live OpenAgents GCP RSI Flex-Start Capacity Hunter state ledger from GCS.",
      parameters: { type: "object", properties: {}, required: [] }
    }
  },
  {
    type: "function",
    function: {
      name: "github_recent_commits",
      description: "Fetch the latest commits on OpenAgentsInc/openagents main branch.",
      parameters: {
        type: "object",
        properties: {
          limit: { type: "number", description: "Number of commits (1-8)" }
        },
        required: []
      }
    }
  }
]

// ---- Auth helper ----

function isAuthorized(req: IncomingMessage): boolean {
  if (!AUTH_TOKEN) return false
  const header = req.headers["authorization"]
  if (typeof header !== "string" || !header.startsWith("Bearer ")) return false
  const supplied = header.slice("Bearer ".length).trim()
  const a = Buffer.from(supplied, "utf8")
  const b = Buffer.from(AUTH_TOKEN, "utf8")
  if (a.length !== b.length) return false
  return timingSafeEqual(a, b)
}

function writeJson(res: ServerResponse, status: number, payload: unknown): void {
  const body = JSON.stringify(payload)
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
    "content-length": String(Buffer.byteLength(body))
  })
  res.end(body)
}

async function readJsonBody(req: IncomingMessage, maxBytes = 25 * 1024 * 1024): Promise<Record<string, unknown>> {
  const chunks: Array<Buffer> = []
  let total = 0
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
    total += buf.length
    if (total > maxBytes) throw new Error("Request body too large")
    chunks.push(buf)
  }
  const raw = Buffer.concat(chunks).toString("utf8").trim()
  if (!raw) return {}
  return JSON.parse(raw) as Record<string, unknown>
}

// ---- WAV Encoding ----

function float32ToWavBuffer(samples: Float32Array, sampleRate = 24_000): Buffer {
  const pcmLen = samples.length * 2
  const buf = Buffer.alloc(44 + pcmLen)
  buf.write("RIFF", 0)
  buf.writeUInt32LE(36 + pcmLen, 4)
  buf.write("WAVE", 8)
  buf.write("fmt ", 12)
  buf.writeUInt32LE(16, 16)
  buf.writeUInt16LE(1, 20)
  buf.writeUInt16LE(1, 22)
  buf.writeUInt32LE(sampleRate, 24)
  buf.writeUInt32LE(sampleRate * 2, 28)
  buf.writeUInt16LE(2, 32)
  buf.writeUInt16LE(16, 34)
  buf.write("data", 36)
  buf.writeUInt32LE(pcmLen, 40)
  for (let i = 0; i < samples.length; i++) {
    const s = Math.max(-1, Math.min(1, samples[i]!))
    buf.writeInt16LE(s < 0 ? Math.round(s * 32768) : Math.round(s * 32767), 44 + i * 2)
  }
  return buf
}

// ---- Kokoro-82M 256-Dim Vector Blender ----

interface KokoroModelHandle {
  readonly tts: {
    readonly model: (inputs: {
      input_ids: unknown
      style: unknown
      speed: unknown
    }) => Promise<{ waveform: { data: Float32Array } }>
    readonly tokenizer: (
      text: string,
      opts?: Record<string, unknown>
    ) => { input_ids: { dims: Array<number>; data: BigInt64Array } }
    readonly generate: (text: string, opts: { voice: string; speed?: number }) => Promise<{
      audio: Float32Array
      sampling_rate: number
    }>
  }
  readonly Tensor: new (
    type: string,
    data: Float32Array | Array<number> | BigInt64Array,
    dims: Array<number>
  ) => unknown
  readonly phonemize: ((text: string, lang?: string) => Promise<Array<string>>) | null
  readonly voicesDir: Map<string, Float32Array>
}

let kokoroPromise: Promise<KokoroModelHandle | null> | null = null
let kokoroLoaded = false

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

async function getKokoro(): Promise<KokoroModelHandle | null> {
  if (!kokoroPromise) {
    kokoroPromise = (async () => {
      try {
        const mod = (await import("kokoro-js")) as {
          KokoroTTS: {
            from_pretrained: (
              id: string,
              opts: { dtype: string; device?: string }
            ) => Promise<KokoroModelHandle["tts"]>
          }
        }
        const transformers = (await import("@huggingface/transformers")) as {
          Tensor: KokoroModelHandle["Tensor"]
        }
        let phonemizeFn: KokoroModelHandle["phonemize"] = null
        try {
          const phMod = (await import("phonemizer")) as {
            phonemize?: (text: string, lang?: string) => Promise<Array<string>>
            default?: { phonemize?: (text: string, lang?: string) => Promise<Array<string>> }
          }
          phonemizeFn = phMod.phonemize ?? phMod.default?.phonemize ?? null
        } catch (err) {
          console.warn("[sarah-cloud-gpu] phonemizer import failed:", err)
        }
        const tts = await mod.KokoroTTS.from_pretrained("onnx-community/Kokoro-82M-v1.0-ONNX", {
          dtype: "fp32",
          device: "cpu"
        })
        kokoroLoaded = true
        console.log(
          `[sarah-cloud-gpu] Kokoro-82M fp32 ONNX loaded (256d-blend=${phonemizeFn ? "enabled" : "fallback"})`
        )
        return {
          tts,
          Tensor: transformers.Tensor,
          phonemize: phonemizeFn,
          voicesDir: new Map<string, Float32Array>()
        }
      } catch (err) {
        console.error("[sarah-cloud-gpu] Kokoro load error:", err)
        return null
      }
    })()
  }
  return kokoroPromise
}

async function fetchKokoroVoiceVec(
  handle: KokoroModelHandle,
  voiceName: string
): Promise<Float32Array> {
  const existing = handle.voicesDir.get(voiceName)
  if (existing) return existing
  const url = `https://huggingface.co/onnx-community/Kokoro-82M-v1.0-ONNX/resolve/main/voices/${encodeURIComponent(voiceName)}.bin`
  const res = await fetch(url)
  if (!res.ok) throw new Error(`Failed to fetch Kokoro voice ${voiceName}: HTTP ${res.status}`)
  const ab = await res.arrayBuffer()
  const vec = new Float32Array(ab)
  handle.voicesDir.set(voiceName, vec)
  return vec
}

async function synthesizeKokoro(
  text: string,
  preset: string
): Promise<{ readonly wav: Buffer; readonly engine: string; readonly voice: string }> {
  const handle = await getKokoro()
  if (!handle) throw new Error("Kokoro-82M is not ready yet")
  const spec = preset.replace(/^kokoro:/, "").trim() || "af_sarah*0.60+af_kore*0.40"
  const parts = spec.split("+").map((p) => {
    const [name, wStr] = p.split("*")
    return { name: (name ?? "af_sarah").trim(), weight: wStr ? Number(wStr) : 1.0 }
  })

  if (parts.length === 1 && parts[0]) {
    const out = await handle.tts.generate(text, { voice: parts[0].name, speed: 0.94 })
    return {
      wav: float32ToWavBuffer(out.audio, out.sampling_rate || 24_000),
      engine: "kokoro-82m-onnx",
      voice: `kokoro:${parts[0].name}`
    }
  }

  // True 256-dim linear speaker vector interpolation across all 510 token-length rows
  const totalW = parts.reduce((acc, p) => acc + (Number.isFinite(p.weight) ? p.weight : 0), 0) || 1
  const vecs = await Promise.all(parts.map((p) => fetchKokoroVoiceVec(handle, p.name)))
  const len = vecs[0]!.length
  const blended = new Float32Array(len)
  for (let i = 0; i < parts.length; i++) {
    const w = parts[i]!.weight / totalW
    const v = vecs[i]!
    for (let j = 0; j < len; j++) {
      blended[j]! += v[j]! * w
    }
  }

  if (handle.phonemize) {
    const lang = parts[0]!.name.startsWith("b") ? "en-gb" : "en-us"
    const speed = 0.92
    const pauseMs = 460
    const sentences = splitSentencesForPauses(text)
    const chunks: Array<Float32Array> = []
    for (let i = 0; i < sentences.length; i++) {
      const sent = sentences[i]!
      const phArr = await handle.phonemize(sent, lang)
      const phonemes = Array.isArray(phArr) ? phArr.join(" ") : String(phArr)
      const tokenized = handle.tts.tokenizer(phonemes, { truncation: true })
      const seqLen = tokenized.input_ids.dims[tokenized.input_ids.dims.length - 1] ?? 2
      const offset = 256 * Math.min(Math.max(seqLen - 2, 0), 509)
      const styleSlice = blended.slice(offset, offset + 256)
      const styleTensor = new handle.Tensor("float32", styleSlice, [1, 256])
      const speedTensor = new handle.Tensor("float32", [speed], [1])
      const out = await handle.tts.model({
        input_ids: tokenized.input_ids,
        style: styleTensor,
        speed: speedTensor
      })
      chunks.push(trimFloatAudio(out.waveform.data))
      if (i < sentences.length - 1) {
        chunks.push(new Float32Array(Math.floor((24_000 * pauseMs) / 1000)))
      }
    }
    return {
      wav: float32ToWavBuffer(concatFloatChunks(chunks), 24_000),
      engine: "kokoro-82m-onnx-256d",
      voice: `kokoro:${spec}`
    }
  }

  // Fallback to primary voice if phonemizer package is missing
  const out = await handle.tts.generate(text, { voice: parts[0]!.name, speed: 0.94 })
  return {
    wav: float32ToWavBuffer(out.audio, out.sampling_rate || 24_000),
    engine: "kokoro-82m-onnx",
    voice: `kokoro:${parts[0]!.name}`
  }
}

// ---- Orpheus-3B + SNAC 24 kHz ONNX ----

let snacSessionPromise: Promise<unknown | null> | null = null

async function getSnacSession(): Promise<unknown | null> {
  if (!snacSessionPromise) {
    snacSessionPromise = (async () => {
      try {
        const ort = (await import("onnxruntime-node")) as {
          InferenceSession: { create: (path: string) => Promise<unknown> }
        }
        return await ort.InferenceSession.create(SNAC_MODEL_PATH)
      } catch (err) {
        console.warn("[sarah-cloud-gpu] SNAC ONNX unavailable:", err)
        return null
      }
    })()
  }
  return snacSessionPromise
}

async function synthesizeOrpheus(
  text: string,
  preset: string
): Promise<{ readonly wav: Buffer; readonly engine: string; readonly voice: string }> {
  const voice = preset.replace(/^orpheus:/, "").trim() || "tara"
  const prompt = `<|audio|>${voice}: ${text}<|eot_id|><custom_token_4><custom_token_5>`
  const res = await fetch(`${ORPHEUS_URL}/completion`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      prompt,
      n_predict: 1200,
      temperature: 0.65,
      top_p: 0.95,
      repeat_penalty: 1.1,
      stop: ["<custom_token_2>", "<|eot_id|>"]
    })
  })
  if (!res.ok) throw new Error(`Orpheus HTTP ${res.status}`)
  const json = (await res.json()) as { content?: string }
  const content = json.content ?? ""
  const matches = [...content.matchAll(/<custom_token_(\d+)>/g)]
  const rawIds = matches.map((m) => Number(m[1]) - 10).filter((n) => n >= 0)
  const frames = Math.floor(rawIds.length / 7)
  if (frames === 0) throw new Error("Orpheus produced zero audio frames")

  const snac = (await getSnacSession()) as {
    run: (feeds: Record<string, unknown>) => Promise<Record<string, { data: Float32Array }>>
  } | null
  if (!snac) throw new Error("SNAC ONNX session unavailable")

  const ort = (await import("onnxruntime-node")) as {
    Tensor: new (type: string, data: BigInt64Array, dims: Array<number>) => unknown
  }
  const c0 = new BigInt64Array(frames)
  const c1 = new BigInt64Array(frames * 2)
  const c2 = new BigInt64Array(frames * 4)
  for (let i = 0; i < frames; i++) {
    const base = i * 7
    c0[i] = BigInt(rawIds[base]! % 4096)
    c1[i * 2] = BigInt((rawIds[base + 1]! - 4096) % 4096)
    c1[i * 2 + 1] = BigInt((rawIds[base + 4]! - 4 * 4096) % 4096)
    c2[i * 4] = BigInt((rawIds[base + 2]! - 2 * 4096) % 4096)
    c2[i * 4 + 1] = BigInt((rawIds[base + 3]! - 3 * 4096) % 4096)
    c2[i * 4 + 2] = BigInt((rawIds[base + 5]! - 5 * 4096) % 4096)
    c2[i * 4 + 3] = BigInt((rawIds[base + 6]! - 6 * 4096) % 4096)
  }
  const out = await snac.run({
    codes_0: new ort.Tensor("int64", c0, [1, frames]),
    codes_1: new ort.Tensor("int64", c1, [1, frames * 2]),
    codes_2: new ort.Tensor("int64", c2, [1, frames * 4])
  })
  const audio = Object.values(out)[0]!.data
  return {
    wav: float32ToWavBuffer(audio, 24_000),
    engine: "orpheus-3b-snac-cuda",
    voice: `orpheus:${voice}`
  }
}

// ---- STT (CUDA whisper-server / psionic-transcribe-serve) ----

async function transcribeWav(wavBuffer: Buffer): Promise<string> {
  const form = new FormData()
  const blob = new Blob([new Uint8Array(wavBuffer)], { type: "audio/wav" })
  form.append("file", blob, "utterance.wav")
  form.append("response_format", "json")

  // Try whisper-server `/inference` first, then OpenAI `/v1/audio/transcriptions`
  for (const path of ["/inference", "/v1/audio/transcriptions"]) {
    try {
      const res = await fetch(`${STT_URL}${path}`, { method: "POST", body: form })
      if (!res.ok) continue
      const json = (await res.json()) as { text?: string }
      if (typeof json.text === "string") return json.text.trim()
    } catch {
      // try next path
    }
  }
  throw new Error("Cloud STT engine unreachable")
}

// ---- Cloud Tools Execution ----

async function executeCloudTool(name: string, args: Record<string, unknown>): Promise<string> {
  if (name === "gpu_status") {
    try {
      const { stdout } = await execFileAsync("nvidia-smi", [
        "--query-gpu=name,utilization.gpu,memory.used,memory.total,temperature.gpu",
        "--format=csv,noheader"
      ])
      return stdout.trim()
    } catch (err) {
      return `GPU query failed: ${err instanceof Error ? err.message : String(err)}`
    }
  }
  if (name === "rsi_hunter_status") {
    try {
      const { stdout } = await execFileAsync("gcloud", [
        "storage",
        "cat",
        "gs://openagentsgemini-psionic-ergo-us/rsi-capacity-hunter/state.json"
      ])
      return stdout.trim().slice(0, 1200)
    } catch (err) {
      return `Hunter state read failed: ${err instanceof Error ? err.message : String(err)}`
    }
  }
  if (name === "github_recent_commits") {
    const limit = Math.max(1, Math.min(8, Number(args["limit"] ?? 5) || 5))
    try {
      const res = await fetch(
        `https://api.github.com/repos/OpenAgentsInc/openagents/commits?per_page=${limit}`,
        { headers: { accept: "application/vnd.github+json", "user-agent": "OpenAgents-Sarah-Cloud" } }
      )
      if (!res.ok) return `GitHub API HTTP ${res.status}`
      const commits = (await res.json()) as Array<{
        sha: string
        commit: { message: string }
      }>
      return commits
        .map((c) => `${c.sha.slice(0, 7)}: ${c.commit.message.split("\n")[0]}`)
        .join("\n")
    } catch (err) {
      return `GitHub error: ${err instanceof Error ? err.message : String(err)}`
    }
  }
  return `Unknown tool: ${name}`
}

// ---- Per-Session Conversation Memory ----

type ChatMsg =
  | { role: "system" | "user" | "assistant"; content: string; tool_calls?: Array<unknown> }
  | { role: "tool"; tool_call_id: string; content: string }

const sessions = new Map<string, Array<ChatMsg>>()

function getSessionHistory(sessionId: string): Array<ChatMsg> {
  let hist = sessions.get(sessionId)
  if (!hist) {
    hist = [{ role: "system", content: SARAH_SYSTEM_PROMPT }]
    sessions.set(sessionId, hist)
  }
  return hist
}

async function runBrainTurn(
  sessionId: string,
  userText: string
): Promise<{
  readonly reply: string
  readonly actions: Array<{
    readonly id: string
    readonly toolName: string
    readonly title: string
    readonly summary: string
    readonly status: "done" | "error"
    readonly startedAtMs: number
    readonly endedAtMs: number
  }>
}> {
  const hist = getSessionHistory(sessionId)
  hist.push({ role: "user", content: userText })
  if (hist.length > 26) {
    hist.splice(1, hist.length - 25)
  }

  const actions: Array<{
    readonly id: string
    readonly toolName: string
    readonly title: string
    readonly summary: string
    readonly status: "done" | "error"
    readonly startedAtMs: number
    readonly endedAtMs: number
  }> = []

  for (let round = 0; round < 3; round++) {
    const res = await fetch(`${BRAIN_URL}/v1/chat/completions`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        model: BRAIN_MODEL_LABEL,
        messages: hist,
        tools: CLOUD_TOOLS,
        temperature: 0.6,
        max_tokens: 240
      })
    })
    if (!res.ok) throw new Error(`Brain HTTP ${res.status}: ${await res.text()}`)
    const json = (await res.json()) as {
      choices?: Array<{
        message?: {
          content?: string | null
          tool_calls?: Array<{
            id: string
            function: { name: string; arguments: string }
          }>
        }
      }>
    }
    const msg = json.choices?.[0]?.message
    const calls = msg?.tool_calls ?? []
    if (calls.length === 0) {
      const cleanReply = (msg?.content ?? "")
        .replace(/<think>[\s\S]*?<\/think>/gi, "")
        .replace(/[*_`#]/g, "")
        .trim()
      hist.push({ role: "assistant", content: cleanReply })
      return { reply: cleanReply || "Ready.", actions }
    }

    hist.push({ role: "assistant", content: msg?.content ?? "", tool_calls: calls })
    for (const tc of calls) {
      const started = Date.now()
      let parsedArgs: Record<string, unknown> = {}
      try {
        parsedArgs = JSON.parse(tc.function.arguments || "{}") as Record<string, unknown>
      } catch {
        parsedArgs = {}
      }
      const result = await executeCloudTool(tc.function.name, parsedArgs)
      const ended = Date.now()
      actions.push({
        id: tc.id,
        toolName: tc.function.name,
        title: tc.function.name.replace(/_/g, " "),
        summary: result.slice(0, 140),
        status: result.includes("failed") ? "error" : "done",
        startedAtMs: started,
        endedAtMs: ended
      })
      hist.push({ role: "tool", tool_call_id: tc.id, content: result })
    }
  }

  return { reply: "Done checking.", actions }
}

async function probeUrl(url: string): Promise<boolean> {
  try {
    const controller = new AbortController()
    const t = setTimeout(() => controller.abort(), 1500)
    const res = await fetch(url, { signal: controller.signal })
    clearTimeout(t)
    return res.ok
  } catch {
    return false
  }
}

async function getGpuSummary(): Promise<string> {
  try {
    const { stdout } = await execFileAsync("nvidia-smi", [
      "--query-gpu=name,memory.used,memory.total",
      "--format=csv,noheader"
    ])
    return stdout.trim()
  } catch {
    return "unknown"
  }
}

// ---- HTTP Server ----

const server = createServer(async (req, res) => {
  const url = new URL(req.url ?? "/", `http://${HOST}:${PORT}`)

  if (!isAuthorized(req)) {
    writeJson(res, 401, { ok: false, error: "Unauthorized" })
    return
  }

  try {
    if (req.method === "GET" && url.pathname === "/api/cloud-health") {
      const [brainOnline, orpheusOnline, sttOnline, gpu] = await Promise.all([
        probeUrl(`${BRAIN_URL}/health`),
        probeUrl(`${ORPHEUS_URL}/health`),
        probeUrl(`${STT_URL}/`),
        getGpuSummary()
      ])
      writeJson(res, 200, {
        ok: true,
        host: hostname(),
        gpu,
        brainOnline,
        sttOnline,
        kokoroReady: kokoroLoaded,
        orpheusOnline,
        defaultVoice: DEFAULT_VOICE,
        model: BRAIN_MODEL_LABEL,
        voicePresets: CLOUD_VOICE_PRESETS
      })
      return
    }

    if (req.method === "POST" && url.pathname === "/api/cloud-reset") {
      const body = await readJsonBody(req)
      const sessionId = typeof body["sessionId"] === "string" ? body["sessionId"] : "owner-default"
      sessions.delete(sessionId)
      writeJson(res, 200, { ok: true })
      return
    }

    if (req.method === "POST" && url.pathname === "/api/cloud-turn") {
      const t0 = Date.now()
      const body = await readJsonBody(req)
      const sessionId = typeof body["sessionId"] === "string" ? body["sessionId"] : "owner-default"
      const requestedPreset =
        typeof body["voicePreset"] === "string" && body["voicePreset"].trim().length > 0
          ? body["voicePreset"].trim()
          : DEFAULT_VOICE

      let userText = typeof body["text"] === "string" ? body["text"].trim() : ""
      let sttLatencyMs: number | null = null

      if (!userText && typeof body["audioWavBase64"] === "string" && body["audioWavBase64"].length > 0) {
        const sttStart = Date.now()
        const wav = Buffer.from(body["audioWavBase64"], "base64")
        userText = await transcribeWav(wav)
        sttLatencyMs = Date.now() - sttStart
      }

      if (body["sttOnly"] === true) {
        writeJson(res, 200, {
          ok: true,
          userText,
          sttLatencyMs
        })
        return
      }

      if (!userText) {
        writeJson(res, 200, { ok: true, userText: "", reply: "", actions: [], audioWavBase64: null })
        return
      }

      const { reply, actions } = await runBrainTurn(sessionId, userText)

      let audioWavBase64: string | null = null
      let ttsEngine = "kokoro-82m-onnx-256d"
      let ttsVoice = requestedPreset
      let ttsLatencyMs: number | null = null

      if (reply.length > 0) {
        const ttsStart = Date.now()
        try {
          const synth = requestedPreset.startsWith("orpheus:")
            ? await synthesizeOrpheus(reply, requestedPreset)
            : await synthesizeKokoro(reply, requestedPreset)
          audioWavBase64 = synth.wav.toString("base64")
          ttsEngine = synth.engine
          ttsVoice = synth.voice
        } catch (err) {
          console.error("[sarah-cloud-gpu] TTS error, trying Kokoro fallback:", err)
          const fallback = await synthesizeKokoro(reply, DEFAULT_VOICE)
          audioWavBase64 = fallback.wav.toString("base64")
          ttsEngine = fallback.engine
          ttsVoice = fallback.voice
        }
        ttsLatencyMs = Date.now() - ttsStart
      }

      writeJson(res, 200, {
        ok: true,
        userText,
        reply,
        actions,
        audioWavBase64,
        sampleRateHz: 24_000,
        sttLatencyMs,
        ttsEngine,
        ttsVoice,
        ttsLatencyMs,
        ttfaMs: Date.now() - t0
      })
      return
    }

    writeJson(res, 404, { ok: false, error: "Not found" })
  } catch (err) {
    console.error("[sarah-cloud-gpu] error:", err)
    writeJson(res, 500, { ok: false, error: err instanceof Error ? err.message : String(err) })
  }
})

server.listen(PORT, HOST, () => {
  console.log(`[sarah-cloud-gpu] Listening on http://${HOST}:${PORT} (auth=${AUTH_TOKEN ? "bearer-enabled" : "MISSING!"})`)
  // Pre-warm Kokoro-82M immediately on boot
  void getKokoro()
})
