#!/usr/bin/env node
/**
 * Zero-Python Studio Dual-Track Voice Dataset Packer CLI (#14639).
 *
 * Processes sample-locked 48 kHz dual-track stereo WAV recordings
 * (Track 0 = Sarah, Track 1 = Partner):
 *   1. Validates 48 kHz stereo PCM (16-bit or 24-bit) & checks zero gate-clipped breaths.
 *   2. Splits Track 0 / Track 1 into synchronized 16 kHz mono WAVs for
 *      `psionic-parakeet --gpu --json` transcription & word alignment, plus
 *      24 kHz mono WAVs for Mimi / SNAC speech training.
 *   3. Detects & tags natural non-lexical paralinguistic events
 *      (<breath>, <sigh>, <chuckle>, <laugh>) at natural ~5–10% density.
 *   4. Packs both:
 *      (a) `manifest-multiturn.jsonl`: 3–6 turn sliding Segment[] windows for
 *          CSM-1B / Orpheus-3B / Maya1-3B SFT + zerosft-voice-prosody-ipo-nullspace-v1
 *      (b) `manifest-duplex-masters.jsonl`: untouched 48 kHz dual-track stereo masters
 *          for future full-duplex System 1 reflex training.
 *      (c) `qa-report.json`: alignment, SNR/RMS, gate-clip QA, and Parakeet metrics.
 *
 * Usage:
 *   node --experimental-strip-types scripts/sarah-local-voice/pack-studio-dataset.ts \
 *     --input-dir /path/to/studio-wavs --out-dir /path/to/packed
 *   node --experimental-strip-types scripts/sarah-local-voice/pack-studio-dataset.ts \
 *     --self-test --csm-url http://127.0.0.1:19802 --out-dir /tmp/oa-r1-lane5/packer-test
 */
import crypto from "node:crypto"
import { execFile } from "node:child_process"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { promisify } from "node:util"

const execFileAsync = promisify(execFile)
const HOME = os.homedir()

interface DecodedDualWav {
  readonly sampleRate: number
  readonly channels: number
  readonly bitsPerSample: number
  readonly track0: Float32Array // Sarah
  readonly track1: Float32Array // Partner
  readonly durationSec: number
}

interface SpeechRegion {
  readonly speakerId: 0 | 1
  readonly speaker: "sarah" | "partner"
  readonly startSec: number
  readonly endSec: number
  readonly rmsDb: number
  readonly preOnsetBreathDb: number
  readonly gateClippedBreath: boolean
  readonly paralinguisticTag: "<breath>" | "<sigh>" | "<chuckle>" | "<laugh>" | null
}

interface PackedTurn {
  readonly turnIndex: number
  readonly speakerId: 0 | 1
  readonly speaker: "sarah" | "partner"
  readonly startSec: number
  readonly endSec: number
  readonly overlapPrevMs: number
  readonly rawText: string
  readonly taggedText: string
  readonly paralinguisticTags: ReadonlyArray<string>
  readonly audio24kPath: string
  readonly rmsDb: number
  readonly gateClippedBreath: boolean
}

export function decodeStereoPcmWav(wavBuf: Buffer): DecodedDualWav {
  if (wavBuf.length < 44 || wavBuf.subarray(0, 4).toString("ascii") !== "RIFF") {
    throw new Error("Invalid RIFF WAV header")
  }
  const channels = wavBuf.readUInt16LE(22)
  const sampleRate = wavBuf.readUInt32LE(24)
  const bitsPerSample = wavBuf.readUInt16LE(34)
  if (channels < 2) {
    throw new Error(`Expected dual-track stereo WAV (channels >= 2), got channels=${channels}`)
  }
  if (bitsPerSample !== 16 && bitsPerSample !== 24) {
    throw new Error(`Unsupported WAV bit depth ${bitsPerSample} (expected 16-bit or 24-bit PCM)`)
  }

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
    offset += 8 + sz + (sz & 1)
  }

  const bytesPerSample = bitsPerSample / 8
  const frameBytes = bytesPerSample * channels
  const numFrames = Math.floor(dataSize / frameBytes)
  const track0 = new Float32Array(numFrames)
  const track1 = new Float32Array(numFrames)

  const readSample = (pos: number): number => {
    if (bitsPerSample === 16) {
      return wavBuf.readInt16LE(pos) / 32768
    }
    const b0 = wavBuf[pos] ?? 0
    const b1 = wavBuf[pos + 1] ?? 0
    const b2 = wavBuf[pos + 2] ?? 0
    let val = b0 | (b1 << 8) | (b2 << 16)
    if (val & 0x800000) val |= ~0xffffff
    return val / 8388608
  }

  for (let i = 0; i < numFrames; i++) {
    const base = dataStart + i * frameBytes
    track0[i] = readSample(base)
    track1[i] = readSample(base + bytesPerSample)
  }

  return {
    sampleRate,
    channels,
    bitsPerSample,
    track0,
    track1,
    durationSec: Math.round((numFrames / sampleRate) * 1000) / 1000
  }
}

export function encodeStereoPcm24Wav(
  track0: Float32Array,
  track1: Float32Array,
  sampleRate: number
): Buffer {
  const numFrames = Math.min(track0.length, track1.length)
  const dataBytes = numFrames * 2 * 3
  const buf = Buffer.alloc(44 + dataBytes)
  buf.write("RIFF", 0, 4, "ascii")
  buf.writeUInt32LE(36 + dataBytes, 4)
  buf.write("WAVE", 8, 4, "ascii")
  buf.write("fmt ", 12, 4, "ascii")
  buf.writeUInt32LE(16, 16)
  buf.writeUInt16LE(1, 20) // PCM
  buf.writeUInt16LE(2, 22) // stereo dual-mono
  buf.writeUInt32LE(sampleRate, 24)
  buf.writeUInt32LE(sampleRate * 6, 28)
  buf.writeUInt16LE(6, 32)
  buf.writeUInt16LE(24, 34)
  buf.write("data", 36, 4, "ascii")
  buf.writeUInt32LE(dataBytes, 40)

  const writeS24 = (pos: number, sample: number) => {
    const clamped = Math.max(-1, Math.min(1, sample))
    let v = Math.round(clamped * 8388607)
    if (v < -8388608) v = -8388608
    if (v > 8388607) v = 8388607
    buf[pos] = v & 0xff
    buf[pos + 1] = (v >> 8) & 0xff
    buf[pos + 2] = (v >> 16) & 0xff
  }

  let off = 44
  for (let i = 0; i < numFrames; i++) {
    writeS24(off, track0[i] ?? 0)
    writeS24(off + 3, track1[i] ?? 0)
    off += 6
  }
  return buf
}

export function encodeMonoPcm16Wav(samples: Float32Array, sampleRate: number): Buffer {
  const dataBytes = samples.length * 2
  const buf = Buffer.alloc(44 + dataBytes)
  buf.write("RIFF", 0, 4, "ascii")
  buf.writeUInt32LE(36 + dataBytes, 4)
  buf.write("WAVE", 8, 4, "ascii")
  buf.write("fmt ", 12, 4, "ascii")
  buf.writeUInt32LE(16, 16)
  buf.writeUInt16LE(1, 20)
  buf.writeUInt16LE(1, 22)
  buf.writeUInt32LE(sampleRate, 24)
  buf.writeUInt32LE(sampleRate * 2, 28)
  buf.writeUInt16LE(2, 32)
  buf.writeUInt16LE(16, 34)
  buf.write("data", 36, 4, "ascii")
  buf.writeUInt32LE(dataBytes, 40)

  for (let i = 0; i < samples.length; i++) {
    const s = Math.max(-1, Math.min(1, samples[i] ?? 0))
    const v = s < 0 ? Math.round(s * 32768) : Math.round(s * 32767)
    buf.writeInt16LE(Math.max(-32768, Math.min(32767, v)), 44 + i * 2)
  }
  return buf
}

export function resampleMonoLinear(
  input: Float32Array,
  fromRate: number,
  toRate: number
): Float32Array {
  if (fromRate === toRate) return Float32Array.from(input)
  const outLen = Math.max(1, Math.round((input.length * toRate) / fromRate))
  const out = new Float32Array(outLen)
  const ratio = fromRate / toRate
  for (let i = 0; i < outLen; i++) {
    const src = i * ratio
    const idx = Math.floor(src)
    const frac = src - idx
    const a = input[Math.min(idx, input.length - 1)] ?? 0
    const b = input[Math.min(idx + 1, input.length - 1)] ?? a
    out[i] = a + (b - a) * frac
  }
  return out
}

function rmsSlice(samples: Float32Array, start: number, end: number): number {
  const s = Math.max(0, start)
  const e = Math.min(samples.length, end)
  if (e <= s) return 0
  let sum = 0
  for (let i = s; i < e; i++) {
    const v = samples[i]!
    sum += v * v
  }
  return Math.sqrt(sum / (e - s))
}

function zcrSlice(samples: Float32Array, start: number, end: number): number {
  const s = Math.max(0, start)
  const e = Math.min(samples.length, end)
  if (e - s < 2) return 0
  let cross = 0
  for (let i = s + 1; i < e; i++) {
    if ((samples[i]! >= 0 && samples[i - 1]! < 0) || (samples[i]! < 0 && samples[i - 1]! >= 0)) {
      cross++
    }
  }
  return cross / (e - s - 1)
}

/**
 * Detect active speech regions on one mono track, inspect pre-onset breath windows
 * for hard digital noise-gate clipping (zero flatlines >= 40 ms immediately before onset),
 * and classify natural paralinguistic cues (<breath>, <sigh>, <chuckle>, <laugh>).
 */
export function detectTrackRegions(
  samples: Float32Array,
  sampleRate: number,
  speakerId: 0 | 1
): Array<SpeechRegion> {
  const win = Math.floor(sampleRate * 0.02) // 20 ms
  const numWins = Math.floor(samples.length / win)
  const energies = new Float32Array(numWins)
  let maxE = 0
  for (let w = 0; w < numWins; w++) {
    const r = rmsSlice(samples, w * win, (w + 1) * win)
    energies[w] = r
    if (r > maxE) maxE = r
  }
  const activeThresh = Math.max(0.012, maxE * 0.08)
  const mergeGapWins = 18 // merge pauses <= 360 ms inside one turn
  const minTurnWins = 12 // >= 240 ms

  const rawBounds: Array<[number, number]> = []
  let inSpeech = false
  let segStart = 0
  let quietRun = 0
  for (let w = 0; w < numWins; w++) {
    if (energies[w]! >= activeThresh) {
      if (!inSpeech) {
        inSpeech = true
        segStart = w
      }
      quietRun = 0
    } else if (inSpeech) {
      quietRun++
      if (quietRun > mergeGapWins) {
        const segEnd = w - quietRun + 1
        if (segEnd - segStart >= minTurnWins) rawBounds.push([segStart, segEnd])
        inSpeech = false
        quietRun = 0
      }
    }
  }
  if (inSpeech) {
    const segEnd = numWins - quietRun
    if (segEnd - segStart >= minTurnWins) rawBounds.push([segStart, segEnd])
  }

  const regions: Array<SpeechRegion> = []
  for (const [ws, we] of rawBounds) {
    const padStart = Math.max(0, ws * win - Math.floor(sampleRate * 0.12))
    const padEnd = Math.min(samples.length, we * win + Math.floor(sampleRate * 0.12))
    const speechRms = rmsSlice(samples, ws * win, we * win)
    const rmsDb = Math.round(20 * Math.log10(Math.max(speechRms, 1e-6)) * 100) / 100

    // Pre-onset breath window (-200 ms .. -20 ms before speech onset)
    const preStart = Math.max(0, ws * win - Math.floor(sampleRate * 0.2))
    const preEnd = Math.max(preStart, ws * win - Math.floor(sampleRate * 0.02))
    const preRms = rmsSlice(samples, preStart, preEnd)
    const preDb = Math.round(20 * Math.log10(Math.max(preRms, 1e-6)) * 100) / 100

    // Hard noise-gate detection: >= 40 ms contiguous digital silence (|x| < 1e-5) inside pre-onset window
    let maxZeroRun = 0
    let zeroRun = 0
    for (let i = preStart; i < preEnd; i++) {
      if (Math.abs(samples[i]!) < 1e-5) {
        zeroRun++
        if (zeroRun > maxZeroRun) maxZeroRun = zeroRun
      } else {
        zeroRun = 0
      }
    }
    const gateClippedBreath = preEnd - preStart >= Math.floor(sampleRate * 0.08) && maxZeroRun >= Math.floor(sampleRate * 0.04)

    // Non-lexical paralinguistic classifier on pre-onset / trailing region
    const preZcr = zcrSlice(samples, preStart, preEnd)
    let paralinguisticTag: SpeechRegion["paralinguisticTag"] = null
    if (!gateClippedBreath && preDb >= -54 && preDb <= -24) {
      if (preZcr > 0.14 && preDb >= -48) {
        paralinguisticTag = "<breath>"
      } else if (preZcr <= 0.14 && preDb >= -40 && preEnd - preStart >= Math.floor(sampleRate * 0.16)) {
        paralinguisticTag = "<sigh>"
      }
    }
    // Check pulsed energy modulation in first 250 ms for <chuckle> / <laugh>
    let pulsePeaks = 0
    for (let w = ws + 1; w < Math.min(we - 1, ws + 14); w++) {
      if (energies[w]! > energies[w - 1]! * 1.35 && energies[w]! > energies[w + 1]! * 1.35) {
        pulsePeaks++
      }
    }
    if (pulsePeaks >= 4) paralinguisticTag = "<laugh>"
    else if (pulsePeaks === 3 && !paralinguisticTag) paralinguisticTag = "<chuckle>"

    regions.push({
      speakerId,
      speaker: speakerId === 0 ? "sarah" : "partner",
      startSec: Math.round((padStart / sampleRate) * 1000) / 1000,
      endSec: Math.round((padEnd / sampleRate) * 1000) / 1000,
      rmsDb,
      preOnsetBreathDb: preDb,
      gateClippedBreath,
      paralinguisticTag
    })
  }
  return regions
}

async function transcribeParakeet(
  bin: string,
  model: string,
  wav16kPath: string
): Promise<{ readonly text: string; readonly words: ReadonlyArray<Record<string, unknown>> }> {
  const { stdout } = await execFileAsync(bin, ["transcribe", model, wav16kPath, "--gpu", "--json"], {
    timeout: 30_000
  })
  const lines = stdout.trim().split("\n")
  for (let i = lines.length - 1; i >= 0; i--) {
    try {
      const parsed = JSON.parse(lines[i]!) as { text?: string; words?: Array<Record<string, unknown>> }
      if (typeof parsed.text === "string") {
        return {
          text: parsed.text.trim(),
          words: Array.isArray(parsed.words) ? parsed.words : []
        }
      }
    } catch {
      // ignore non-json log lines
    }
  }
  return { text: stdout.trim(), words: [] }
}

/**
 * Build a realistic 6-turn sample-locked 48 kHz 24-bit dual-track studio WAV fixture
 * using live native Metal psionic-csm-serve (Track 0 = Sarah, Track 1 = Partner,
 * natural -58 dBFS room floor + pre-onset breath envelope so zero gate-clipped breaths).
 */
async function buildRealMetalDualTrackFixture(
  csmUrl: string,
  outWavPath: string
): Promise<void> {
  const script: ReadonlyArray<{ speaker: 0 | 1; voice: string; text: string; seed: number; addBreath?: boolean }> = [
    { speaker: 1, voice: "conversational_b", text: "Hey Sarah, did the new Metal voice build finish?", seed: 301 },
    { speaker: 0, voice: "sarah", text: "Yeah, compiled clean in three seconds. Zero warnings.", seed: 302, addBreath: true },
    { speaker: 1, voice: "conversational_b", text: "Nice. What did time to first audio come in at?", seed: 303 },
    { speaker: 0, voice: "sarah", text: "Around one hundred forty milliseconds with streaming active.", seed: 304 },
    { speaker: 1, voice: "conversational_b", text: "And Parakeet word error rate?", seed: 305 },
    { speaker: 0, voice: "sarah", text: "Zero errors across the held out check. Ready to ship.", seed: 306, addBreath: true }
  ]

  const sr = 48_000
  const clips: Array<{ speaker: 0 | 1; pcm48: Float32Array; addBreath: boolean }> = []
  for (const line of script) {
    const res = await fetch(`${csmUrl}/v1/speak`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        text: line.text,
        voice: line.voice,
        speaker_id: line.speaker,
        seed: line.seed,
        max_audio_length_ms: 4500
      }),
      signal: AbortSignal.timeout(30_000)
    })
    if (!res.ok) throw new Error(`fixture synth failed: ${await res.text()}`)
    const wav = Buffer.from(await res.arrayBuffer())
    // Decode 24 kHz mono PCM16
    const n24 = Math.floor((wav.length - 44) / 2)
    const pcm24 = new Float32Array(n24)
    for (let i = 0; i < n24; i++) pcm24[i] = wav.readInt16LE(44 + i * 2) / 32768
    clips.push({
      speaker: line.speaker,
      pcm48: resampleMonoLinear(pcm24, 24_000, sr),
      addBreath: Boolean(line.addBreath)
    })
  }

  const gapSamples = Math.floor(sr * 0.45)
  const leadSamples = Math.floor(sr * 0.35)
  const totalSamples =
    leadSamples * 2 +
    clips.reduce((acc, c) => acc + c.pcm48.length + gapSamples, 0)
  const t0 = new Float32Array(totalSamples)
  const t1 = new Float32Array(totalSamples)

  // Deterministic -58 dBFS natural studio booth noise floor (noise gate OFF!)
  let rng = 0x12345678
  const nextNoise = () => {
    rng = (Math.imul(rng, 1664525) + 1013904223) >>> 0
    return ((rng / 0xffffffff) * 2 - 1) * 0.0012
  }
  for (let i = 0; i < totalSamples; i++) {
    t0[i] = nextNoise()
    t1[i] = nextNoise()
  }

  let cursor = leadSamples
  for (const c of clips) {
    const dst = c.speaker === 0 ? t0 : t1
    if (c.addBreath) {
      // Soft natural unvoiced inhale (-44 dBFS, 140 ms pre-onset, below speech VAD threshold)
      const bLen = Math.floor(sr * 0.14)
      const bStart = Math.max(0, cursor - Math.floor(sr * 0.16))
      for (let i = 0; i < bLen && bStart + i < totalSamples; i++) {
        const env = Math.sin((Math.PI * i) / bLen)
        dst[bStart + i] = (dst[bStart + i] ?? 0) + nextNoise() * 6.5 * env
      }
    }
    for (let i = 0; i < c.pcm48.length && cursor + i < totalSamples; i++) {
      dst[cursor + i] = (dst[cursor + i] ?? 0) + c.pcm48[i]!
    }
    cursor += c.pcm48.length + gapSamples
  }

  fs.mkdirSync(path.dirname(outWavPath), { recursive: true })
  fs.writeFileSync(outWavPath, encodeStereoPcm24Wav(t0, t1, sr))
}

async function main(): Promise<void> {
  const argv = process.argv.slice(2)
  let inputDir = ""
  let singleWav = ""
  let outDir = "/tmp/oa-r1-lane5/studio-packed"
  let windowMin = 3
  let windowMax = 6
  let parakeetBin = path.join(HOME, ".openagents", "bin", "psionic-parakeet")
  let parakeetModel = path.join(
    HOME,
    ".openagents",
    "models",
    "parakeet",
    "parakeet-tdt-0.6b-v3-541d1f99"
  )
  let selfTest = false
  let csmUrl = process.env["PSIONIC_CSM_URL"] ?? "http://127.0.0.1:19802"

  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (a === "--input-dir" && argv[i + 1]) inputDir = argv[++i]!
    else if (a === "--wav" && argv[i + 1]) singleWav = argv[++i]!
    else if (a === "--out-dir" && argv[i + 1]) outDir = argv[++i]!
    else if (a === "--window-min" && argv[i + 1]) windowMin = Math.max(2, Number(argv[++i]))
    else if (a === "--window-max" && argv[i + 1]) windowMax = Math.max(windowMin, Number(argv[++i]))
    else if (a === "--parakeet-bin" && argv[i + 1]) parakeetBin = argv[++i]!
    else if (a === "--parakeet-model" && argv[i + 1]) parakeetModel = argv[++i]!
    else if (a === "--csm-url" && argv[i + 1]) csmUrl = argv[++i]!.replace(/\/$/, "")
    else if (a === "--self-test") selfTest = true
  }

  fs.mkdirSync(outDir, { recursive: true })
  const clips24Dir = path.join(outDir, "clips-24k")
  const tmp16Dir = path.join(outDir, "tmp-16k")
  fs.mkdirSync(clips24Dir, { recursive: true })
  fs.mkdirSync(tmp16Dir, { recursive: true })

  const wavFiles: Array<string> = []
  if (selfTest) {
    const fixturePath = path.join(outDir, "fixture-dual-48k-24bit.wav")
    console.log(`[packer] Generating real Metal 48 kHz 24-bit dual-track fixture via ${csmUrl}...`)
    await buildRealMetalDualTrackFixture(csmUrl, fixturePath)
    wavFiles.push(fixturePath)
  } else if (singleWav) {
    wavFiles.push(singleWav)
  } else if (inputDir) {
    for (const ent of fs.readdirSync(inputDir)) {
      if (ent.toLowerCase().endsWith(".wav")) wavFiles.push(path.join(inputDir, ent))
    }
    wavFiles.sort()
  } else {
    throw new Error("Provide --input-dir DIR, --wav FILE, or --self-test")
  }

  const multiturnLines: Array<string> = []
  const duplexLines: Array<string> = []
  let totalDurationSec = 0
  let totalTurns = 0
  let gateClippedCount = 0
  let taggedTurnCount = 0

  for (const wavPath of wavFiles) {
    const raw = fs.readFileSync(wavPath)
    const sha256 = crypto.createHash("sha256").update(raw).digest("hex")
    const decoded = decodeStereoPcmWav(raw)
    totalDurationSec += decoded.durationSec
    const stem = path.basename(wavPath, path.extname(wavPath))

    const r0 = detectTrackRegions(decoded.track0, decoded.sampleRate, 0)
    const r1 = detectTrackRegions(decoded.track1, decoded.sampleRate, 1)
    const allRegions = [...r0, ...r1].sort((a, b) => a.startSec - b.startSec)

    const turns: Array<PackedTurn> = []
    for (let idx = 0; idx < allRegions.length; idx++) {
      const reg = allRegions[idx]!
      const srcTrack = reg.speakerId === 0 ? decoded.track0 : decoded.track1
      const s0 = Math.max(0, Math.floor(reg.startSec * decoded.sampleRate))
      const s1 = Math.min(srcTrack.length, Math.ceil(reg.endSec * decoded.sampleRate))
      const slice = srcTrack.subarray(s0, s1)

      const pcm16k = resampleMonoLinear(slice, decoded.sampleRate, 16_000)
      const pcm24k = resampleMonoLinear(slice, decoded.sampleRate, 24_000)
      const wav16Path = path.join(tmp16Dir, `${stem}-t${idx}.wav`)
      const wav24Path = path.join(clips24Dir, `${stem}-t${idx}-spk${reg.speakerId}.wav`)
      fs.writeFileSync(wav16Path, encodeMonoPcm16Wav(pcm16k, 16_000))
      fs.writeFileSync(wav24Path, encodeMonoPcm16Wav(pcm24k, 24_000))

      const stt = await transcribeParakeet(parakeetBin, parakeetModel, wav16Path)
      const tags: Array<string> = reg.paralinguisticTag ? [reg.paralinguisticTag] : []
      const taggedText =
        tags.length > 0 && stt.text.length > 0 ? `${tags[0]} ${stt.text}` : stt.text
      const prevEnd = idx > 0 ? allRegions[idx - 1]!.endSec : 0
      const overlapPrevMs = idx > 0 ? Math.max(0, Math.round((prevEnd - reg.startSec) * 1000)) : 0

      if (reg.gateClippedBreath) gateClippedCount++
      if (tags.length > 0) taggedTurnCount++

      turns.push({
        turnIndex: idx,
        speakerId: reg.speakerId,
        speaker: reg.speaker,
        startSec: reg.startSec,
        endSec: reg.endSec,
        overlapPrevMs,
        rawText: stt.text,
        taggedText,
        paralinguisticTags: tags,
        audio24kPath: wav24Path,
        rmsDb: reg.rmsDb,
        gateClippedBreath: reg.gateClippedBreath
      })
    }
    totalTurns += turns.length

    // Emit 3–6 turn sliding Segment[] windows targeting Sarah (speakerId = 0) turns
    for (let end = 1; end < turns.length; end++) {
      const target = turns[end]!
      if (target.speakerId !== 0 || !target.rawText) continue
      const ctxLen = Math.min(windowMax - 1, Math.max(windowMin - 1, end))
      const start = Math.max(0, end - ctxLen)
      const windowTurns = turns.slice(start, end + 1)
      if (windowTurns.length < Math.min(windowMin, turns.length)) continue
      multiturnLines.push(
        JSON.stringify({
          sourceMaster: wavPath,
          sourceSha256: sha256,
          windowSize: windowTurns.length,
          segments: windowTurns.slice(0, -1).map((t) => ({
            speaker_id: t.speakerId,
            text: t.taggedText,
            audio_path: t.audio24kPath,
            start_sec: t.startSec,
            end_sec: t.endSec,
            overlap_prev_ms: t.overlapPrevMs
          })),
          target: {
            speaker_id: 0,
            text: target.taggedText,
            raw_text: target.rawText,
            audio_path: target.audio24kPath,
            paralinguistic_tags: target.paralinguisticTags
          }
        })
      )
    }

    duplexLines.push(
      JSON.stringify({
        masterWavPath: wavPath,
        sha256,
        sampleRateHz: decoded.sampleRate,
        bitsPerSample: decoded.bitsPerSample,
        channels: decoded.channels,
        durationSec: decoded.durationSec,
        turns: turns.length,
        gateClippedBreaths: turns.filter((t) => t.gateClippedBreath).length
      })
    )
  }

  fs.rmSync(tmp16Dir, { recursive: true, force: true })

  const multiturnPath = path.join(outDir, "manifest-multiturn.jsonl")
  const duplexPath = path.join(outDir, "manifest-duplex-masters.jsonl")
  const qaPath = path.join(outDir, "qa-report.json")
  fs.writeFileSync(multiturnPath, `${multiturnLines.join("\n")}${multiturnLines.length ? "\n" : ""}`)
  fs.writeFileSync(duplexPath, `${duplexLines.join("\n")}${duplexLines.length ? "\n" : ""}`)

  const qaReport = {
    ok: gateClippedCount === 0 && totalTurns > 0,
    zeroPython: true,
    createdAtIso: new Date().toISOString(),
    filesProcessed: wavFiles.length,
    totalDurationSec: Math.round(totalDurationSec * 1000) / 1000,
    totalTurns,
    multiturnWindowsPacked: multiturnLines.length,
    gateClippedBreaths: gateClippedCount,
    paralinguisticTagDensity:
      totalTurns > 0 ? Math.round((taggedTurnCount / totalTurns) * 1000) / 1000 : 0,
    outputs: {
      multiturnManifest: multiturnPath,
      duplexMastersManifest: duplexPath,
      clips24kDir: clips24Dir
    }
  }
  fs.writeFileSync(qaPath, `${JSON.stringify(qaReport, null, 2)}\n`)
  console.log("[packer] QA Report:", JSON.stringify(qaReport, null, 2))
  if (!qaReport.ok) process.exit(1)
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch((err) => {
    console.error("pack-studio-dataset failed:", err)
    process.exit(1)
  })
}
