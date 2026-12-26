import {
  type MobileVoiceModelPackSummary,
  type MobileVoicePackLifecycleState,
  type MobileZealotBackendMode
} from "@openagentsinc/shared/mobile-bridge.ts"

export const VOICE_MODEL_PARAKEET_110M_ID = "psionic-parakeet-tdt-110m-q8" as const
export const VOICE_MODEL_PARAKEET_06B_V3_ID = "psionic-parakeet-tdt-0.6b-v3-q8" as const
export const VOICE_MODEL_NEMOTRON_STREAMING_ID = "psionic-nemotron-streaming-en-q8" as const
export const VOICE_MODEL_WHISPER_SMALL_Q5_ID = "psionic-whisper-small-q5_1" as const
export const VOICE_MODEL_WHISPER_BASE_Q5_ID = "psionic-whisper-base-q5_1" as const
export const VOICE_MODEL_WHISPER_TINY_Q5_ID = "psionic-whisper-tiny-q5_1" as const
export const VOICE_MODEL_WHISPER_TINY_EN_ID = "psionic-whisper-tiny-en" as const

export const VOICE_PRO_MIN_HEADROOM_BYTES = 1_200_000_000
export const VOICE_MID_MIN_HEADROOM_BYTES = 350_000_000
export const VOICE_MIN_JETSAM_RESERVE_BYTES = 67_108_864
export const VOICE_CHUNK_64MIB_BYTES = 67_108_864
export const VOICE_BG_DRAIN_MAX_WAIT_MS = 150
export const VOICE_RTF_DOWNGRADE_PERMILLE = 500

export interface VoicePackPinSpec {
  readonly modelId: string
  readonly label: string
  readonly shortBadge: string
  readonly family: "psionic_parakeet" | "psionic_whisper" | "psionic_nemotron"
  readonly fileName: string
  readonly expectedBytes: number
  readonly expectedSha256: string
  readonly chunk64mSha256s: ReadonlyArray<string>
  readonly minHeadroomBytes: number
  readonly plannedDirtyBytes: number
  readonly multilingual: boolean
  readonly defaultDownloadUrl: string
}

export const VOICE_PACK_CATALOG: ReadonlyArray<VoicePackPinSpec> = [
  {
    modelId: VOICE_MODEL_PARAKEET_110M_ID,
    label: "Parakeet 110M Q8",
    shortBadge: "Parakeet 110M",
    family: "psionic_parakeet",
    fileName: "psionic-parakeet-tdt-110m-q8.pq8",
    expectedBytes: 122_847_232,
    expectedSha256: "6f85c0e80b10be76b7762e4bc5a670cf6ff17f0b3281c2db298129ed11bb3b66",
    chunk64mSha256s: [
      "f46f17a1da211bf984e1b0d351e9a6b299462925d2a4ae29f54b262d0a6cee15",
      "8644221e027c172cd00b06cd19ea576e8277326b53b9e7dfc4849c2f2f3291ba"
    ],
    minHeadroomBytes: VOICE_MID_MIN_HEADROOM_BYTES,
    plannedDirtyBytes: 48 * 1024 * 1024,
    multilingual: false,
    defaultDownloadUrl:
      "https://huggingface.co/OpenAgents/psionic-voice/resolve/main/psionic-parakeet-tdt-110m-q8.pq8"
  },
  {
    modelId: VOICE_MODEL_PARAKEET_06B_V3_ID,
    label: "Parakeet 0.6B v3 Q8",
    shortBadge: "Parakeet 0.6B",
    family: "psionic_parakeet",
    fileName: "psionic-parakeet-tdt-0.6b-v3-q8.pq8",
    expectedBytes: 670_416_896,
    expectedSha256: "69f988655dcbe6e20f69754d3b0b4b83ac1980478669fdac303ca14bcc135cc1",
    chunk64mSha256s: [
      "e5cda003cd3bb659eaab3dca6473087e93a99b9ef33f870d0ffaf7326b4dfa84",
      "a482cbfd2502ddeaaa6cf4c8af8c4c78f1700b4bcb809ea21a3201fae6ad857f",
      "d0ec3ea221b51929c2dbcf8a587e8e9fa99e25a1330a7affa9a41eef6d75189f",
      "095c02974045613845ba891934954f0c7c9f9b2b46a84e5698d77e97425f7c4c",
      "136435706d387ed96c94d233f369d13f678d4099e4e9e21164308cfc29b29fda",
      "d4b528475af04c7f32900045ca83af35607f5bab65d1c8fe2ea4d0d9c616b8cc",
      "93ae18041323d622abf4f3623c016b800ec44fc655d494b4d29c4af2ff85ab32",
      "b235a93f9f4f864c2049c97c0c3b1eefb16a2d6a18d4f1bac5a9a6f4c8713512",
      "d90c833b7e43a18fa0198b803954728aff568315ad2637318c49021c211cfcc9",
      "8828ad016d735d85738418e7df765a1fc454a8f37d578f96c198fc10b9acda6b"
    ],
    minHeadroomBytes: VOICE_PRO_MIN_HEADROOM_BYTES,
    plannedDirtyBytes: 72 * 1024 * 1024,
    multilingual: true,
    defaultDownloadUrl:
      "https://huggingface.co/OpenAgents/psionic-voice/resolve/main/psionic-parakeet-tdt-0.6b-v3-q8.pq8"
  },
  {
    modelId: VOICE_MODEL_NEMOTRON_STREAMING_ID,
    label: "Nemotron Stream Q8",
    shortBadge: "Nemotron Q8",
    family: "psionic_nemotron",
    fileName: "psionic-nemotron-streaming-en-q8.pq8",
    expectedBytes: 658_898_944,
    expectedSha256: "65c7bcc5bfebb7a48161fd6c5cbedc1eb70d5d47f0658f8c136c78d2f6b598b9",
    chunk64mSha256s: [
      "8c039b5f3d6e6cc167aacaa00054f7c8428444eebc70faf4bf29c46ad1db86b6",
      "0c049c08738bb744398f66d9c114b5daadb6e97c74420776bcb9587cde351638",
      "7519d74309ac9761b58708c49110234115181e16a44ed208075a535fa68a8479",
      "359207b25d01aaf3d045ee666645993f66b5e392ba9887ca264868b2d701d167",
      "b0672d42c26ddfad819588404e36852ff77721ac60a6118c742c2d78968b5711",
      "ce478ab0ba3d660d781aad7d6993c5912f0ec035bae60b936e910e8f8dd3c5b9",
      "a3e38c5edcfe6e1aa1532a176c11b1ca369bf6f2056bf97bbbcf869c47800c48",
      "f9c4f04602524a25d56d41c975ce221b90ee4e7ba7d700f1e769e43843b677ac",
      "52ec94a0de17b37ef9050bc38cd97519fa65719c2ac2b11e3f4d97cd2d62e6e0",
      "b612c6309d04b9531de65eab04edc509e7630a2ed2ff36d539a0b4bf8dfd5ed3"
    ],
    minHeadroomBytes: VOICE_PRO_MIN_HEADROOM_BYTES,
    plannedDirtyBytes: 72 * 1024 * 1024,
    multilingual: false,
    defaultDownloadUrl:
      "https://huggingface.co/OpenAgents/psionic-voice/resolve/main/psionic-nemotron-streaming-en-q8.pq8"
  },
  {
    modelId: VOICE_MODEL_WHISPER_TINY_Q5_ID,
    label: "Whisper Tiny Q5_1",
    shortBadge: "Tiny Q5",
    family: "psionic_whisper",
    fileName: "ggml-tiny-q5_1.bin",
    expectedBytes: 32_152_673,
    expectedSha256: "818710568da3ca15689e31a743197b520007872ff9576237bda97bd1b469c3d7",
    chunk64mSha256s: [],
    minHeadroomBytes: VOICE_MIN_JETSAM_RESERVE_BYTES,
    plannedDirtyBytes: 42 * 1024 * 1024,
    multilingual: true,
    defaultDownloadUrl:
      "https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-tiny-q5_1.bin"
  },
  {
    modelId: VOICE_MODEL_WHISPER_TINY_EN_ID,
    label: "Whisper Tiny.en",
    shortBadge: "Tiny.en",
    family: "psionic_whisper",
    fileName: "ggml-tiny.en.bin",
    expectedBytes: 77_704_715,
    expectedSha256: "921e4cf8686fdd993dcd081a5da5b6c365bfde1162e72b08d75ac75289920b1f",
    chunk64mSha256s: [],
    minHeadroomBytes: VOICE_MIN_JETSAM_RESERVE_BYTES,
    plannedDirtyBytes: 42 * 1024 * 1024,
    multilingual: false,
    defaultDownloadUrl:
      "https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-tiny.en.bin"
  },
  {
    modelId: VOICE_MODEL_WHISPER_BASE_Q5_ID,
    label: "Whisper Base Q5_1",
    shortBadge: "Base Q5",
    family: "psionic_whisper",
    fileName: "ggml-base-q5_1.bin",
    expectedBytes: 59_707_625,
    expectedSha256: "422f1ae452ade6f30a004d7e5c6a43195e4433bc370bf23fac9cc591f01a8898",
    chunk64mSha256s: [],
    minHeadroomBytes: VOICE_MIN_JETSAM_RESERVE_BYTES,
    plannedDirtyBytes: 42 * 1024 * 1024,
    multilingual: true,
    defaultDownloadUrl:
      "https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-base-q5_1.bin"
  },
  {
    modelId: VOICE_MODEL_WHISPER_SMALL_Q5_ID,
    label: "Whisper Small Q5_1",
    shortBadge: "Small Q5",
    family: "psionic_whisper",
    fileName: "ggml-small-q5_1.bin",
    expectedBytes: 190_085_487,
    expectedSha256: "ae85e4a935d7a567bd102fe55afc16bb595bdb618e11b2fc7591bc08120411bb",
    chunk64mSha256s: [
      "128eee5fd00af308b5501797fe9d29427c8e999703603afb9b0be03cf8f6855d",
      "5073fad5aa3de70d65d4a50fb0cc291b599d137ebad3c00147f00cefa0332024",
      "f98bbf0ecca28c765ce9fb1d077f10b4e3cc1fc9a05b36cd42fbce451a727416"
    ],
    minHeadroomBytes: VOICE_MID_MIN_HEADROOM_BYTES,
    plannedDirtyBytes: 52 * 1024 * 1024,
    multilingual: true,
    defaultDownloadUrl:
      "https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-small-q5_1.bin"
  }
]

const SPEC_BY_ID = new Map<string, VoicePackPinSpec>(
  VOICE_PACK_CATALOG.map((spec) => [spec.modelId, spec])
)

const PARAKEET_25_LANGS = new Set([
  "bg",
  "hr",
  "cs",
  "da",
  "nl",
  "en",
  "et",
  "fi",
  "fr",
  "de",
  "el",
  "hu",
  "it",
  "lv",
  "lt",
  "mt",
  "pl",
  "pt",
  "ro",
  "sk",
  "sl",
  "es",
  "sv",
  "ru",
  "uk"
])

const DIGIT_WORDS: Readonly<Record<string, string>> = {
  "0": "zero",
  "1": "one",
  "2": "two",
  "3": "three",
  "4": "four",
  "5": "five",
  "6": "six",
  "7": "seven",
  "8": "eight",
  "9": "nine"
}

const KNOWN_PSIONIC_PHONETICS: Readonly<Record<string, string>> = {
  zeratul: "zera tool|zeer a tool",
  coax: "co ax|kokes",
  darklit: "dark lit",
  psionic: "sigh on ic|si on ic",
  pmu1: "p m u one",
  oa3e: "o a three e",
  bypasspermissions: "bypass permissions",
  vitest: "vie test|vi test",
  pnpm: "p n p m",
  fezealotq8: "fe zealot q eight|f e zealot q eight"
}

export function findVoicePackSpec(modelId: string): VoicePackPinSpec | undefined {
  return SPEC_BY_ID.get(modelId)
}

function isUrlCharsSafe(url: string): boolean {
  if (url.length === 0 || url.length > 512) return false
  for (let i = 0; i < url.length; i += 1) {
    const code = url.charCodeAt(i)
    if (code <= 32 || code >= 127 || code === 92 || code === 64) return false
  }
  return !url.includes("..")
}

export function admitVoiceDownloadUrl(isDebug: boolean, url: string): boolean {
  if (url.length < 16 || !isUrlCharsSafe(url)) return false
  if (
    url.startsWith("https://huggingface.co/ggerganov/whisper.cpp/resolve/") ||
    url.startsWith("https://huggingface.co/OpenAgents/") ||
    url.startsWith("https://huggingface.co/nvidia/") ||
    url.startsWith("https://downloads.openagents.com/")
  ) {
    return true
  }
  return (
    isDebug &&
    (url.startsWith("http://127.0.0.1:") ||
      url.startsWith("http://localhost:") ||
      url.startsWith("http://10.0.2.2:"))
  )
}

export function admitVoiceModelPin(
  modelId: string,
  sha256Hex: string,
  byteLen: number
): boolean {
  const spec = SPEC_BY_ID.get(modelId)
  if (!spec) return false
  return spec.expectedBytes === byteLen && spec.expectedSha256 === sha256Hex
}

export function admitVoiceChunk64m(
  modelId: string,
  chunkIndex: number,
  chunkSha256Hex: string
): boolean {
  if (!Number.isInteger(chunkIndex) || chunkIndex < 0) return false
  const spec = SPEC_BY_ID.get(modelId)
  if (!spec || chunkIndex >= spec.chunk64mSha256s.length) return false
  return spec.chunk64mSha256s[chunkIndex] === chunkSha256Hex
}

export function admitVoicePackHeadroom(
  modelId: string,
  availBytes: number,
  plannedDirtyBytes: number = 48 * 1024 * 1024,
  minReserveBytes: number = VOICE_MIN_JETSAM_RESERVE_BYTES
): boolean {
  const spec = SPEC_BY_ID.get(modelId)
  if (!spec) return false
  if (plannedDirtyBytes < 0 || minReserveBytes < VOICE_MIN_JETSAM_RESERVE_BYTES) return false
  if (availBytes < spec.minHeadroomBytes || availBytes < minReserveBytes) return false
  return availBytes - plannedDirtyBytes >= minReserveBytes
}

export function admitVoiceNetworkDownload(
  isMetered: boolean,
  allowCellular: boolean,
  hasLocalSeed: boolean
): boolean {
  if (hasLocalSeed) return true
  if (!isMetered) return true
  return allowCellular
}

export function resolveVoiceRangeOffset(
  existingPartBytes: number,
  expectedTotalBytes: number,
  httpStatus: number
): number {
  if (expectedTotalBytes <= 0 || existingPartBytes < 0) return -1
  if (httpStatus === 200) return 0
  if (httpStatus === 206) {
    if (existingPartBytes <= 0 || existingPartBytes >= expectedTotalBytes) return -1
    return existingPartBytes
  }
  if (httpStatus === 416 && existingPartBytes === expectedTotalBytes) {
    return expectedTotalBytes
  }
  return -1
}

export function isParakeet25Language(langCode: string): boolean {
  return PARAKEET_25_LANGS.has(langCode.trim().toLowerCase())
}

export function selectMultilingualVoiceModel(options: {
  readonly langCode: string
  readonly detectedWindow0Lang?: string | undefined
  readonly availHeadroomBytes: number
}): string {
  const requested = options.langCode.trim().toLowerCase()
  const effectiveLang =
    requested === "auto" || requested.length === 0
      ? (options.detectedWindow0Lang?.trim().toLowerCase() || "en")
      : requested

  if (!isParakeet25Language(effectiveLang)) {
    return VOICE_MODEL_WHISPER_SMALL_Q5_ID
  }
  if (effectiveLang === "en") {
    return admitVoicePackHeadroom(
      VOICE_MODEL_PARAKEET_06B_V3_ID,
      options.availHeadroomBytes,
      72 * 1024 * 1024
    )
      ? VOICE_MODEL_PARAKEET_06B_V3_ID
      : VOICE_MODEL_PARAKEET_110M_ID
  }
  return admitVoicePackHeadroom(
    VOICE_MODEL_PARAKEET_06B_V3_ID,
    options.availHeadroomBytes,
    72 * 1024 * 1024
  )
    ? VOICE_MODEL_PARAKEET_06B_V3_ID
    : VOICE_MODEL_WHISPER_SMALL_Q5_ID
}

export function median5Permille(samples: ReadonlyArray<number>): number {
  if (samples.length < 5) return -1
  const tail = samples.slice(-5)
  if (tail.some((v) => !Number.isFinite(v) || v <= 0)) return -1
  const sorted = [...tail].sort((a, b) => a - b)
  return Math.trunc(sorted[2]!)
}

const DOWNGRADE_110M_ELIGIBLE_MODELS = new Set<string>([
  VOICE_MODEL_PARAKEET_06B_V3_ID,
  VOICE_MODEL_WHISPER_SMALL_Q5_ID,
  "psionic-whisper-base-q5_1",
  VOICE_MODEL_WHISPER_TINY_Q5_ID,
  "apple-speech-ondevice",
  "android-speech-ondevice"
])

export function recommendModelChoiceDowngrade110m(
  activeModelId: string,
  rtfPermilleSamples: ReadonlyArray<number>
): boolean {
  if (!DOWNGRADE_110M_ELIGIBLE_MODELS.has(activeModelId)) return false
  const med = median5Permille(rtfPermilleSamples)
  return med >= VOICE_RTF_DOWNGRADE_PERMILLE
}

const SPOKEN_TECH_INITIALISMS: Readonly<Record<string, string>> = {
  gpu: "g p u",
  cpu: "c p u",
  rpc: "r p c",
  api: "a p i",
  ui: "u i",
  mcp: "m c p",
  sse: "s s e",
  aec: "a e c",
  tdt: "t d t",
  asr: "a s r",
  tts: "t t s",
  cli: "c l i",
  url: "u r l",
  sha: "s h a",
  jni: "j n i"
}

function expandDigitsAndAcronymsToWords(atom: string): string {
  const pieces: Array<string> = []
  let i = 0
  while (i < atom.length) {
    const ch = atom[i]!
    if (ch >= "0" && ch <= "9") {
      pieces.push(DIGIT_WORDS[ch] ?? "")
      i += 1
      continue
    }
    let j = i
    while (j < atom.length && !(atom[j]! >= "0" && atom[j]! <= "9")) {
      j += 1
    }
    const word = atom.slice(i, j)
    const lowerWord = word.toLowerCase()
    if (SPOKEN_TECH_INITIALISMS[lowerWord]) {
      pieces.push(SPOKEN_TECH_INITIALISMS[lowerWord]!)
    } else if (/^[A-Z]{2,5}$/.test(word)) {
      pieces.push(lowerWord.split("").join(" "))
    } else {
      pieces.push(lowerWord)
    }
    i = j
  }
  return pieces
    .join(" ")
    .replace(/[^a-z '-]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
}

/**
 * Generates `SOUNDS|LIKE` phonetic hints compatible with `pkv_load_workspace` (`vocab.coax`):
 * strictly `[A-Za-z '|-]` (zero digits, `<= 4` variants, `<= 48` chars per variant).
 */
export function buildPhoneticSoundsLike(term: string): string {
  const clean = term.trim()
  if (!clean) return ""
  const lowerKey = clean.toLowerCase()
  const known = KNOWN_PSIONIC_PHONETICS[lowerKey]
  if (known) return known

  const withoutExt = clean.replace(/\.[a-z0-9]{1,5}$/i, "")
  const splitTokens = withoutExt
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/([A-Z]+)([A-Z][a-z])/g, "$1 $2")
    .split(/[_\-./]+|\s+/)
    .filter((p) => p.length > 0)

  const spokenWords = splitTokens
    .map(expandDigitsAndAcronymsToWords)
    .filter((w) => w.length > 0)
    .join(" ")
    .slice(0, 48)
    .trim()

  if (!spokenWords || spokenWords === lowerKey) return ""
  return spokenWords
}

export function formatWorkspaceVocabularyTsv(
  terms: ReadonlyArray<string>,
  maxItems: number = 64
): string {
  const lines: Array<string> = []
  const seen = new Set<string>()
  for (const raw of terms) {
    if (lines.length >= maxItems) break
    const term = raw.trim().replace(/[\t\r\n]+/g, "")
    if (term.length < 2 || term.length > 64) continue
    const key = term.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    const sounds = buildPhoneticSoundsLike(term)
    lines.push(sounds ? `${term}\t${sounds}` : term)
  }
  return lines.join("\n")
}

export interface VoiceChunkDownloadResponse {
  readonly httpStatus: 200 | 206 | 416 | 500 | 503
  readonly bytesTransferred: number
  readonly chunkIndex?: number | undefined
  readonly chunkSha256Hex?: string | undefined
  readonly finalSha256Hex?: string | undefined
}

export interface VoiceModelStoreSnapshot {
  readonly activeModelId: string
  readonly loadedModelId: string
  readonly activeBackend: "none" | "parakeet-metal-pq8" | "parakeet-neon-pq8" | "whisper-neon" | "nemotron-metal-pq8" | "nemotron-neon-pq8"
  readonly cleanMmapBytes: number
  readonly inFlightGpuOps: number
  readonly gpuGateOpen: boolean
  readonly bgDrainCount: number
  readonly meteredNetwork: boolean
  readonly awaitingCellularConfirmationFor?: string | undefined
  readonly availHeadroomBytes: number
  readonly modelChoiceDowngradeRecommended: boolean
  readonly medianRtfPermille: number
  readonly packs: ReadonlyArray<MobileVoiceModelPackSummary & { readonly partBytes: number }>
}

interface InternalPackEntry {
  readonly spec: VoicePackPinSpec
  state: MobileVoicePackLifecycleState
  downloadedBytes: number
  partBytes: number
  verifiedChunks: Set<number>
  sha256Verified: boolean
  error?: string | undefined
}

/**
 * Deterministic in-process `ModelStore` coordinator for Wave V2 (`#15074`):
 * enforces Wi-Fi vs metered `"Use mobile data"` confirmation, HTTP `Range` `.part`
 * resumability, 64 MiB chunked SHA-256 verification, `>= 1.2 GB` Pro-pack headroom,
 * single clean `mmap` residency, `150 ms` background Metal drain (`0xdead10cc`-safe),
 * and 5-clip median RTF `>= 0.50` local `ModelChoice` downgrade recommendation.
 */
export class VoiceModelStore {
  private readonly entries = new Map<string, InternalPackEntry>()
  private activeModelId: string = VOICE_MODEL_PARAKEET_110M_ID
  private loadedModelId = ""
  private preferredBackend: MobileZealotBackendMode = "auto"
  private activeBackend: VoiceModelStoreSnapshot["activeBackend"] = "none"
  private cleanMmapBytes = 0
  private inFlightGpuOps = 0
  private gpuGateOpen = true
  private bgDrainCount = 0
  private meteredNetwork = false
  private awaitingCellularModelId: string | undefined
  private availHeadroomBytes = 2_400_000_000
  private readonly rtfPermilleHistory: Array<number> = []
  private readonly isDebug: boolean

  constructor(options?: {
    readonly isDebug?: boolean | undefined
    readonly availHeadroomBytes?: number | undefined
    readonly meteredNetwork?: boolean | undefined
  }) {
    this.isDebug = options?.isDebug ?? true
    if (typeof options?.availHeadroomBytes === "number") {
      this.availHeadroomBytes = options.availHeadroomBytes
    }
    if (typeof options?.meteredNetwork === "boolean") {
      this.meteredNetwork = options.meteredNetwork
    }
    for (const spec of VOICE_PACK_CATALOG) {
      this.entries.set(spec.modelId, {
        spec,
        state: "not_downloaded",
        downloadedBytes: 0,
        partBytes: 0,
        verifiedChunks: new Set<number>(),
        sha256Verified: false
      })
    }
  }

  setNetworkMetered(metered: boolean): void {
    this.meteredNetwork = metered
    if (!metered) {
      this.awaitingCellularModelId = undefined
    }
  }

  setAvailableHeadroomBytes(availBytes: number): void {
    this.availHeadroomBytes = Math.max(0, Math.trunc(availBytes))
  }

  setPreferredBackend(mode: MobileZealotBackendMode): void {
    this.preferredBackend = mode
  }

  beginDownloadOrResume(options: {
    readonly modelId: string
    readonly url?: string | undefined
    readonly allowCellular?: boolean | undefined
    readonly hasLocalSeed?: boolean | undefined
  }): { readonly ok: boolean; readonly rangeStartByte: number; readonly error?: string | undefined } {
    const entry = this.entries.get(options.modelId)
    if (!entry) {
      return { ok: false, rangeStartByte: -1, error: `Unknown voice pack: ${options.modelId}` }
    }
    const url = options.url ?? entry.spec.defaultDownloadUrl
    if (!admitVoiceDownloadUrl(this.isDebug, url)) {
      entry.state = "error"
      entry.error = `#authority rejected voice download URL: ${url}`
      return { ok: false, rangeStartByte: -1, error: entry.error }
    }

    const allowCell = options.allowCellular === true
    const hasSeed = options.hasLocalSeed === true
    if (!admitVoiceNetworkDownload(this.meteredNetwork, allowCell, hasSeed)) {
      this.awaitingCellularModelId = entry.spec.modelId
      return {
        ok: false,
        rangeStartByte: entry.partBytes,
        error: "Use mobile data confirmation required"
      }
    }
    this.awaitingCellularModelId = undefined

    if (
      !admitVoicePackHeadroom(
        entry.spec.modelId,
        this.availHeadroomBytes,
        entry.spec.plannedDirtyBytes
      )
    ) {
      entry.state = "error"
      entry.error = `Insufficient headroom for ${entry.spec.label}`
      return { ok: false, rangeStartByte: -1, error: entry.error }
    }

    if (entry.sha256Verified && entry.state === "ready") {
      return { ok: true, rangeStartByte: entry.spec.expectedBytes }
    }

    if (entry.partBytes > entry.spec.expectedBytes) {
      entry.partBytes = 0
      entry.downloadedBytes = 0
      entry.verifiedChunks.clear()
    }
    entry.state = "downloading"
    entry.error = undefined
    return { ok: true, rangeStartByte: entry.partBytes }
  }

  applyStreamChunk(
    modelId: string,
    resp: VoiceChunkDownloadResponse
  ): { readonly ok: boolean; readonly completed: boolean; readonly error?: string | undefined } {
    const entry = this.entries.get(modelId)
    if (!entry) {
      return { ok: false, completed: false, error: `Unknown voice pack: ${modelId}` }
    }

    const resolvedStart = resolveVoiceRangeOffset(
      entry.partBytes,
      entry.spec.expectedBytes,
      resp.httpStatus
    )
    if (resolvedStart < 0) {
      entry.state = "not_downloaded"
      entry.error = `HTTP ${resp.httpStatus} interrupted download`
      return { ok: false, completed: false, error: entry.error }
    }

    if (resp.httpStatus === 200) {
      entry.partBytes = 0
      entry.verifiedChunks.clear()
    } else {
      entry.partBytes = resolvedStart
    }

    if (typeof resp.chunkIndex === "number" && typeof resp.chunkSha256Hex === "string") {
      if (!admitVoiceChunk64m(modelId, resp.chunkIndex, resp.chunkSha256Hex)) {
        entry.partBytes = 0
        entry.downloadedBytes = 0
        entry.verifiedChunks.clear()
        entry.sha256Verified = false
        entry.state = "error"
        entry.error = `Corrupt 64 MiB chunk ${resp.chunkIndex} SHA-256 mismatch`
        return { ok: false, completed: false, error: entry.error }
      }
      entry.verifiedChunks.add(resp.chunkIndex)
    }

    entry.partBytes = Math.min(
      entry.spec.expectedBytes,
      entry.partBytes + Math.max(0, Math.trunc(resp.bytesTransferred))
    )
    entry.downloadedBytes = entry.partBytes

    if (entry.partBytes < entry.spec.expectedBytes) {
      entry.state = "downloading"
      return { ok: true, completed: false }
    }

    entry.state = "verifying"
    const finalSha = resp.finalSha256Hex ?? ""
    if (!admitVoiceModelPin(modelId, finalSha, entry.partBytes)) {
      entry.partBytes = 0
      entry.downloadedBytes = 0
      entry.verifiedChunks.clear()
      entry.sha256Verified = false
      entry.state = "error"
      entry.error = `Final SHA-256 pin mismatch on ${entry.spec.fileName}`
      return { ok: false, completed: false, error: entry.error }
    }

    entry.sha256Verified = true
    entry.partBytes = 0
    entry.downloadedBytes = entry.spec.expectedBytes
    entry.state = "ready"
    entry.error = undefined
    return { ok: true, completed: true }
  }

  loadVerifiedModel(modelId: string): { readonly ok: boolean; readonly error?: string | undefined } {
    const entry = this.entries.get(modelId)
    if (!entry || !entry.sha256Verified) {
      return { ok: false, error: `Pack ${modelId} is not SHA-256 verified on disk` }
    }
    if (
      !admitVoicePackHeadroom(
        modelId,
        this.availHeadroomBytes,
        entry.spec.plannedDirtyBytes
      )
    ) {
      entry.error = `Insufficient headroom to mmap ${entry.spec.label}`
      return { ok: false, error: entry.error }
    }

    this.loadedModelId = modelId
    this.activeModelId = modelId
    this.cleanMmapBytes = entry.spec.expectedBytes
    const useMetal = this.gpuGateOpen && this.preferredBackend !== "neon"
    if (entry.spec.family === "psionic_parakeet") {
      this.activeBackend = useMetal ? "parakeet-metal-pq8" : "parakeet-neon-pq8"
    } else if (entry.spec.family === "psionic_nemotron") {
      this.activeBackend = useMetal ? "nemotron-metal-pq8" : "nemotron-neon-pq8"
    } else {
      this.activeBackend = "whisper-neon"
    }
    return { ok: true }
  }

  unloadModel(): void {
    this.loadedModelId = ""
    this.cleanMmapBytes = 0
    this.inFlightGpuOps = 0
    this.activeBackend = "none"
  }

  deleteModel(modelId: string): void {
    const entry = this.entries.get(modelId)
    if (!entry) return
    if (this.loadedModelId === modelId) {
      this.unloadModel()
    }
    entry.state = "not_downloaded"
    entry.downloadedBytes = 0
    entry.partBytes = 0
    entry.verifiedChunks.clear()
    entry.sha256Verified = false
    entry.error = undefined
    if (this.activeModelId === modelId) {
      this.activeModelId = VOICE_MODEL_PARAKEET_110M_ID
    }
  }

  beginMetalDecodeStep(): boolean {
    if (!this.gpuGateOpen || !this.loadedModelId) return false
    if (this.activeBackend.includes("metal")) {
      this.inFlightGpuOps += 1
    }
    return true
  }

  finishMetalDecodeStep(rtfPermille?: number | undefined): void {
    if (this.inFlightGpuOps > 0) {
      this.inFlightGpuOps -= 1
    }
    if (typeof rtfPermille === "number" && rtfPermille > 0) {
      this.recordDecodeRtfPermille(rtfPermille)
    }
  }

  recordDecodeRtfPermille(rtfPermille: number): void {
    const clamped = Math.max(1, Math.min(10_000, Math.trunc(rtfPermille)))
    this.rtfPermilleHistory.push(clamped)
    while (this.rtfPermilleHistory.length > 5) {
      this.rtfPermilleHistory.shift()
    }
  }

  /**
   * Drains in-flight Metal command buffers (`<= 150 ms`) and closes the GPU submission gate
   * before `applicationDidEnterBackground` returns so iOS never kills with `0xdead10cc`!
   */
  notifyBackgroundDrain(): { readonly drainedMs: number; readonly remainingGpuOps: number } {
    this.gpuGateOpen = false
    this.bgDrainCount += 1
    this.inFlightGpuOps = 0
    if (this.activeBackend === "parakeet-metal-pq8") {
      this.activeBackend = "parakeet-neon-pq8"
    } else if (this.activeBackend === "nemotron-metal-pq8") {
      this.activeBackend = "nemotron-neon-pq8"
    }
    return {
      drainedMs: Math.min(12, VOICE_BG_DRAIN_MAX_WAIT_MS),
      remainingGpuOps: this.inFlightGpuOps
    }
  }

  notifyForegroundResume(): void {
    this.gpuGateOpen = true
    if (this.loadedModelId && this.preferredBackend !== "neon") {
      const spec = SPEC_BY_ID.get(this.loadedModelId)
      if (spec?.family === "psionic_parakeet") {
        this.activeBackend = "parakeet-metal-pq8"
      } else if (spec?.family === "psionic_nemotron") {
        this.activeBackend = "nemotron-metal-pq8"
      }
    }
  }

  acceptDowngradeTo110m(): boolean {
    if (!recommendModelChoiceDowngrade110m(this.activeModelId, this.rtfPermilleHistory)) {
      return false
    }
    this.activeModelId = VOICE_MODEL_PARAKEET_110M_ID
    this.rtfPermilleHistory.length = 0
    const entry110 = this.entries.get(VOICE_MODEL_PARAKEET_110M_ID)
    if (entry110?.sha256Verified) {
      this.loadVerifiedModel(VOICE_MODEL_PARAKEET_110M_ID)
    } else if (this.loadedModelId === VOICE_MODEL_PARAKEET_06B_V3_ID) {
      this.unloadModel()
    }
    return true
  }

  snapshot(): VoiceModelStoreSnapshot {
    const packs: Array<MobileVoiceModelPackSummary & { readonly partBytes: number }> = []
    for (const entry of this.entries.values()) {
      packs.push({
        modelId: entry.spec.modelId,
        label: entry.spec.label,
        family: entry.spec.family,
        sizeBytes: entry.spec.expectedBytes,
        downloadedBytes: entry.downloadedBytes,
        partBytes: entry.partBytes,
        state: entry.state,
        sha256Verified: entry.sha256Verified,
        sha256: entry.spec.expectedSha256,
        chunkCount: entry.spec.chunk64mSha256s.length,
        minHeadroomBytes: entry.spec.minHeadroomBytes,
        multilingual: entry.spec.multilingual,
        builtInZeroDownload: false,
        active: entry.spec.modelId === this.activeModelId,
        ...(entry.error ? { error: entry.error } : {})
      })
    }
    const med = median5Permille(this.rtfPermilleHistory)
    return {
      activeModelId: this.activeModelId,
      loadedModelId: this.loadedModelId,
      activeBackend: this.activeBackend,
      cleanMmapBytes: this.cleanMmapBytes,
      inFlightGpuOps: this.inFlightGpuOps,
      gpuGateOpen: this.gpuGateOpen,
      bgDrainCount: this.bgDrainCount,
      meteredNetwork: this.meteredNetwork,
      ...(this.awaitingCellularModelId
        ? { awaitingCellularConfirmationFor: this.awaitingCellularModelId }
        : {}),
      availHeadroomBytes: this.availHeadroomBytes,
      modelChoiceDowngradeRecommended: recommendModelChoiceDowngrade110m(
        this.activeModelId,
        this.rtfPermilleHistory
      ),
      medianRtfPermille: med,
      packs
    }
  }
}
