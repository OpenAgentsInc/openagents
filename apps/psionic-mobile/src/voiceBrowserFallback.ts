import {
  type MobileBridgeRpcParams,
  type MobileBridgeRpcResult,
  type MobileVoiceDictationMode,
  type MobileVoiceDictationResult,
  type MobileVoiceDictationState,
  type MobileVoiceDuplexEvent,
  type MobileVoiceMicPermission,
  type MobileVoiceModelPackSummary,
  type MobileVoicePackLifecycleState,
  type MobileVoiceStatus,
  type MobileVoiceStyle,
  type MobileZealotBackendMode
} from "@openagentsinc/shared/mobile-bridge.ts"

export const VOICE_MODEL_AUTO_ID = "auto" as const
export const VOICE_MODEL_APPLE_SPEECH_ID = "apple-speech-ondevice" as const
export const VOICE_MODEL_PARAKEET_110M_ID = "psionic-parakeet-tdt-110m-q8" as const
export const VOICE_MODEL_PARAKEET_06B_ID = "psionic-parakeet-tdt-0.6b-v3-q8" as const
export const VOICE_MODEL_NEMOTRON_Q8_ID = "psionic-nemotron-streaming-en-q8" as const
export const VOICE_MODEL_WHISPER_TINY_ID = "psionic-whisper-tiny-q5_1" as const
export const VOICE_MODEL_WHISPER_BASE_ID = "psionic-whisper-base-q5_1" as const
export const VOICE_MODEL_WHISPER_SMALL_ID = "psionic-whisper-small-q5_1" as const

export const VOICE_HOLD_THRESHOLD_MS = 300
export const VOICE_MAX_UTTERANCE_MS = 60_000
export const VOICE_LEVEL_GATE_MARGIN_Q15 = 320
export const DEFAULT_VOICE_NOISE_FLOOR_Q15 = 180

export const VOICE_PARAKEET_110M_BYTES = 122_847_232
export const VOICE_PARAKEET_06B_BYTES = 670_416_896
export const VOICE_NEMOTRON_Q8_BYTES = 658_898_944
export const VOICE_WHISPER_TINY_BYTES = 32_152_673
export const VOICE_WHISPER_BASE_BYTES = 59_707_625
export const VOICE_WHISPER_SMALL_BYTES = 190_085_487

const DEFAULT_FALLBACK_UTTERANCE = "Run vitest suite"

const DEFAULT_WAVEFORM_BARS_Q8: ReadonlyArray<number> = [
  28, 64, 112, 168, 210, 148, 96, 184, 232, 176, 120, 88, 152, 196, 108, 52
]

const SURFACE_LOCKED_WORDS = new Set([
  "no",
  "not",
  "never",
  "none",
  "nothing",
  "neither",
  "nor",
  "without",
  "don't",
  "dont",
  "doesn't",
  "doesnt",
  "didn't",
  "didnt",
  "can't",
  "cant",
  "cannot",
  "won't",
  "wont",
  "wouldn't",
  "wouldnt",
  "shouldn't",
  "shouldnt",
  "couldn't",
  "couldnt",
  "isn't",
  "isnt",
  "aren't",
  "arent",
  "wasn't",
  "wasnt",
  "weren't",
  "werent",
  "uh-huh",
  "uh-uh",
  "nuh-uh"
])

const HESITATION_FILLERS = new Set(["um", "uh", "erm", "er", "ah", "hmm"])

const IDENTIFIER_STOP_WORDS = new Set([
  "to",
  "in",
  "into",
  "from",
  "on",
  "at",
  "for",
  "with",
  "and",
  "or",
  "then",
  "is",
  "are",
  "was",
  "were",
  "inside",
  "under",
  "before",
  "after",
  "using",
  "via"
])

export interface BrowserVoiceTestFixture {
  readonly rawText?: string | undefined
  readonly partials?: ReadonlyArray<{
    readonly stable: string
    readonly tentative?: string | undefined
  }> | undefined
  readonly barsQ8?: ReadonlyArray<number> | undefined
  readonly peakRmsQ15?: number | undefined
  readonly noiseFloorQ15?: number | undefined
  readonly durationMs?: number | undefined
  readonly decodeMs?: number | undefined
  readonly decodeDelayMs?: number | undefined
  readonly micPermission?: MobileVoiceMicPermission | undefined
  readonly appleSpeechOnDeviceAvailable?: boolean | undefined
  readonly simulateError?: string | undefined
}

interface PackMutState {
  readonly modelId: string
  readonly label: string
  readonly family: "apple_speech" | "psionic_whisper" | "psionic_parakeet" | "psionic_nemotron"
  readonly sizeBytes: number
  downloadedBytes: number
  state: MobileVoicePackLifecycleState
  sha256Verified: boolean
  readonly multilingual: boolean
  readonly builtInZeroDownload: boolean
  error?: string | undefined
}

interface BrowserVoiceSimState {
  activeModelId: string
  preferredBackend: MobileZealotBackendMode
  micPermission: MobileVoiceMicPermission
  dictationState: MobileVoiceDictationState
  dictationMode: MobileVoiceDictationMode
  activeEpoch: number
  cancelledEpoch: number
  appleSpeechOnDeviceAvailable: boolean
  availHeadroomBytes: number
  vocabularyEntries: Array<string>
  workspacePaths: Array<string>
  startedAtMs: number
  activeStyle: MobileVoiceStyle
  lastRtf?: number | undefined
  lastDecodeMs?: number | undefined
  lastError?: string | undefined
  packs: Array<PackMutState>
}

function createDefaultPacks(appleAvailable: boolean): Array<PackMutState> {
  return [
    {
      modelId: VOICE_MODEL_APPLE_SPEECH_ID,
      label: "On-device",
      family: "apple_speech",
      sizeBytes: 0,
      downloadedBytes: 0,
      state: appleAvailable ? "ready" : "not_downloaded",
      sha256Verified: appleAvailable,
      multilingual: true,
      builtInZeroDownload: true
    },
    {
      modelId: VOICE_MODEL_PARAKEET_110M_ID,
      label: "Parakeet 110M Q8",
      family: "psionic_parakeet",
      sizeBytes: VOICE_PARAKEET_110M_BYTES,
      downloadedBytes: 0,
      state: "not_downloaded",
      sha256Verified: false,
      multilingual: false,
      builtInZeroDownload: false
    },
    {
      modelId: VOICE_MODEL_PARAKEET_06B_ID,
      label: "Parakeet 0.6B v3 Q8",
      family: "psionic_parakeet",
      sizeBytes: VOICE_PARAKEET_06B_BYTES,
      downloadedBytes: 0,
      state: "not_downloaded",
      sha256Verified: false,
      multilingual: true,
      builtInZeroDownload: false
    },
    {
      modelId: VOICE_MODEL_NEMOTRON_Q8_ID,
      label: "Nemotron Stream Q8",
      family: "psionic_nemotron",
      sizeBytes: VOICE_NEMOTRON_Q8_BYTES,
      downloadedBytes: 0,
      state: "not_downloaded",
      sha256Verified: false,
      multilingual: false,
      builtInZeroDownload: false
    },
    {
      modelId: VOICE_MODEL_WHISPER_TINY_ID,
      label: "Whisper Tiny",
      family: "psionic_whisper",
      sizeBytes: VOICE_WHISPER_TINY_BYTES,
      downloadedBytes: 0,
      state: "not_downloaded",
      sha256Verified: false,
      multilingual: true,
      builtInZeroDownload: false
    },
    {
      modelId: VOICE_MODEL_WHISPER_BASE_ID,
      label: "Whisper Base",
      family: "psionic_whisper",
      sizeBytes: VOICE_WHISPER_BASE_BYTES,
      downloadedBytes: 0,
      state: "not_downloaded",
      sha256Verified: false,
      multilingual: true,
      builtInZeroDownload: false
    },
    {
      modelId: VOICE_MODEL_WHISPER_SMALL_ID,
      label: "Whisper Small",
      family: "psionic_whisper",
      sizeBytes: VOICE_WHISPER_SMALL_BYTES,
      downloadedBytes: 0,
      state: "not_downloaded",
      sha256Verified: false,
      multilingual: true,
      builtInZeroDownload: false
    }
  ]
}

function defaultVoiceSimState(): BrowserVoiceSimState {
  const appleAvailable = true
  return {
    activeModelId: VOICE_MODEL_APPLE_SPEECH_ID,
    preferredBackend: "auto",
    micPermission: "authorized",
    dictationState: "idle",
    dictationMode: "hold",
    activeEpoch: 0,
    cancelledEpoch: 0,
    appleSpeechOnDeviceAvailable: appleAvailable,
    availHeadroomBytes: 2_684_354_560,
    vocabularyEntries: [],
    workspacePaths: [],
    startedAtMs: 0,
    activeStyle: "code",
    packs: createDefaultPacks(appleAvailable)
  }
}

let sim: BrowserVoiceSimState = defaultVoiceSimState()
let activeFixture: BrowserVoiceTestFixture | undefined

export function setBrowserVoiceFixtureForTests(
  fixture: BrowserVoiceTestFixture | undefined
): void {
  activeFixture = fixture ? { ...fixture } : undefined
  if (fixture?.micPermission) {
    sim.micPermission = fixture.micPermission
  }
  if (typeof fixture?.appleSpeechOnDeviceAvailable === "boolean") {
    sim.appleSpeechOnDeviceAvailable = fixture.appleSpeechOnDeviceAvailable
    const applePack = sim.packs.find((p) => p.modelId === VOICE_MODEL_APPLE_SPEECH_ID)
    if (applePack) {
      applePack.state = fixture.appleSpeechOnDeviceAvailable ? "ready" : "not_downloaded"
      applePack.sha256Verified = fixture.appleSpeechOnDeviceAvailable
    }
    if (!fixture.appleSpeechOnDeviceAvailable && sim.activeModelId === VOICE_MODEL_APPLE_SPEECH_ID) {
      sim.activeModelId = VOICE_MODEL_WHISPER_TINY_ID
    }
  }
}

export function resetBrowserVoiceFallback(options?: {
  readonly appleSpeechOnDeviceAvailable?: boolean | undefined
  readonly micPermission?: MobileVoiceMicPermission | undefined
}): void {
  sim = defaultVoiceSimState()
  activeFixture = undefined
  if (typeof options?.appleSpeechOnDeviceAvailable === "boolean") {
    sim.appleSpeechOnDeviceAvailable = options.appleSpeechOnDeviceAvailable
    sim.packs = createDefaultPacks(options.appleSpeechOnDeviceAvailable)
    if (!options.appleSpeechOnDeviceAvailable) {
      sim.activeModelId = VOICE_MODEL_WHISPER_TINY_ID
    }
  }
  if (options?.micPermission) {
    sim.micPermission = options.micPermission
  }
}

export function classifyVoiceReleaseGesture(heldMs: number): "invalid" | "tap" | "hold" {
  if (!Number.isFinite(heldMs) || heldMs < 0) return "invalid"
  return heldMs < VOICE_HOLD_THRESHOLD_MS ? "tap" : "hold"
}

export function isVoiceCappedAt60s(elapsedMs: number): boolean {
  return Number.isFinite(elapsedMs) && elapsedMs >= VOICE_MAX_UTTERANCE_MS
}

export function isVoiceLevelGateAdmitted(
  peakRmsQ15: number,
  noiseFloorQ15: number = DEFAULT_VOICE_NOISE_FLOOR_Q15
): boolean {
  if (!Number.isFinite(peakRmsQ15) || peakRmsQ15 < 0 || peakRmsQ15 > 32_768) return false
  if (!Number.isFinite(noiseFloorQ15) || noiseFloorQ15 < 0 || noiseFloorQ15 > 16_384) return false
  const threshold = Math.min(32_768, Math.trunc(noiseFloorQ15) + VOICE_LEVEL_GATE_MARGIN_Q15)
  return Math.trunc(peakRmsQ15) >= threshold
}

export function isVoiceEpochAdmitted(
  ticketEpoch: number,
  currentEpoch: number,
  cancelledEpoch: number
): boolean {
  if (!Number.isSafeInteger(ticketEpoch) || ticketEpoch <= 0) return false
  return ticketEpoch === currentEpoch && ticketEpoch > cancelledEpoch
}

export function isVoiceSurfaceLocked(token: string): boolean {
  const normalized = token
    .trim()
    .toLowerCase()
    .replace(/^[^a-z0-9']+|[^a-z0-9'-]+$/g, "")
  return SURFACE_LOCKED_WORDS.has(normalized)
}

function isAdmittedVoiceModelUrl(url: string): boolean {
  const trimmed = url.trim()
  if (!trimmed) return true
  if (trimmed.includes("..") || trimmed.includes("@") || trimmed.includes("\\")) return false
  return (
    trimmed.startsWith("https://huggingface.co/OpenAgents/") ||
    trimmed.startsWith("https://huggingface.co/ggerganov/whisper.cpp/resolve/") ||
    trimmed.startsWith("https://huggingface.co/nvidia/") ||
    trimmed.startsWith("https://downloads.openagents.com/") ||
    trimmed.startsWith("http://127.0.0.1:") ||
    trimmed.startsWith("http://localhost:") ||
    trimmed.startsWith("http://10.0.2.2:")
  )
}

function normalizeIdentifierAtom(word: string): string {
  return word.toLowerCase().replace(/[^a-z0-9]/g, "")
}

function joinStyledIdentifier(
  mode: "snake" | "camel" | "kebab" | "pascal",
  words: ReadonlyArray<string>
): string {
  const atoms = words.map(normalizeIdentifierAtom).filter((w) => w.length > 0)
  if (atoms.length === 0) {
    return mode === "snake"
      ? "snake_case"
      : mode === "camel"
        ? "camelCase"
        : mode === "kebab"
          ? "kebab-case"
          : "PascalCase"
  }
  if (mode === "snake") return atoms.join("_")
  if (mode === "kebab") return atoms.join("-")
  if (mode === "pascal") {
    return atoms.map((w) => w[0]!.toUpperCase() + w.slice(1)).join("")
  }
  return atoms
    .map((w, idx) => (idx === 0 ? w : w[0]!.toUpperCase() + w.slice(1)))
    .join("")
}

function stripFillersPreservingSurfaceLocks(raw: string): string {
  const tokens = raw.trim().split(/\s+/)
  const kept: Array<string> = []
  for (const tok of tokens) {
    if (!tok) continue
    if (isVoiceSurfaceLocked(tok)) {
      kept.push(tok)
      continue
    }
    const bare = tok
      .toLowerCase()
      .replace(/^[.,!?;:]+|[.,!?;:]+$/g, "")
    if (HESITATION_FILLERS.has(bare)) {
      continue
    }
    kept.push(tok)
  }
  const joined = kept
    .join(" ")
    .replace(/\s+([.,!?;:])/g, "$1")
    .replace(/,\s*,+/g, ",")
    .replace(/^,\s*|\s*,\s*$/g, "")
    .replace(/\s+/g, " ")
    .trim()
  return joined
}

function matchWorkspaceFileCandidate(
  spokenQuery: string,
  workspacePaths: ReadonlyArray<string>
): string | undefined {
  const cleanQuery = spokenQuery
    .trim()
    .replace(/\s+dot\s+/gi, ".")
    .replace(/\s+slash\s+/gi, "/")
    .replace(/\s+dash\s+|\s+hyphen\s+/gi, "-")
    .replace(/\s+underscore\s+/gi, "_")
  const compactQuery = cleanQuery.toLowerCase().replace(/[^a-z0-9./_-]/g, "")
  const collapsedQuery = cleanQuery.toLowerCase().replace(/[^a-z0-9]/g, "")
  if (!collapsedQuery) return undefined

  let bestPath: string | undefined
  let bestRank = -1

  for (const cand of workspacePaths) {
    const trimmed = cand.trim()
    if (!trimmed) continue
    const lowerCand = trimmed.toLowerCase()
    const base = lowerCand.split("/").pop() ?? lowerCand
    const stem = base.replace(/\.[a-z0-9]+$/i, "")
    const collapsedBase = base.replace(/[^a-z0-9]/g, "")
    const collapsedStem = stem.replace(/[^a-z0-9]/g, "")

    let rank = -1
    if (lowerCand === compactQuery || base === compactQuery) {
      rank = 100
    } else if (stem === compactQuery || collapsedBase === collapsedQuery) {
      rank = 90
    } else if (collapsedStem === collapsedQuery && collapsedQuery.length >= 3) {
      rank = 80
    } else if (
      compactQuery.includes(".") &&
      (lowerCand.endsWith(`/${compactQuery}`) || base === compactQuery)
    ) {
      rank = 85
    }

    if (rank > bestRank || (rank === bestRank && bestPath && trimmed.length < bestPath.length)) {
      bestRank = rank
      bestPath = trimmed
    }
  }

  return bestRank >= 80 ? bestPath : undefined
}

function applyCodeConstructs(
  input: string,
  workspacePaths: ReadonlyArray<string>
): string {
  let out = input

  // 1. Paired backticks: "backtick <inner> backtick" or "backtick <inner> end backtick"
  out = out.replace(
    /\bbackticks?\s+(.+?)\s+(?:end\s+)?backticks?\b/gi,
    (_m, inner: string) => `\`${inner.trim()}\``
  )

  // 2. Leading slash command: "slash plan" -> "/plan"
  out = out.replace(/^slash\s+([A-Za-z][A-Za-z0-9_-]*)\b/i, (_m, cmd: string) => `/${cmd.toLowerCase()}`)

  // 3. CLI flags: "dash dash foo dash bar" / "double dash foo" -> "--foo-bar" / "--foo"
  out = out.replace(
    /\b(?:dash\s+dash|double\s+dash|hyphen\s+hyphen)\s+([A-Za-z0-9]+(?:\s+(?:dash|hyphen)\s+[A-Za-z0-9]+)*)/gi,
    (_m, tail: string) => {
      const normalizedFlag = tail
        .replace(/\s+(?:dash|hyphen)\s+/gi, "-")
        .toLowerCase()
      return `--${normalizedFlag}`
    }
  )

  // 4. Casing directives: "snake case ...", "camel case ...", "kebab case ...", "pascal case ..."
  //    Iterative single-match loop so adjacent directives ("snake case x to camel case y") never swallow the next cue.
  const casingRe =
    /\b(snake|camel|kebab|pascal)\s+case(?:\s+([A-Za-z0-9]+(?:\s+[A-Za-z0-9]+){0,3}))?/i
  for (let pass = 0; pass < 16; pass += 1) {
    const match = casingRe.exec(out)
    if (!match || match.index === undefined) break
    const kind = match[1]!.toLowerCase() as "snake" | "camel" | "kebab" | "pascal"
    const rawTail = match[2]
    let replacement: string
    if (!rawTail) {
      replacement = joinStyledIdentifier(kind, [])
    } else {
      const rawWords = rawTail.trim().split(/\s+/)
      const taken: Array<string> = []
      const leftover: Array<string> = []
      let stopped = false
      for (const w of rawWords) {
        const lower = w.toLowerCase()
        if (
          !stopped &&
          taken.length < 3 &&
          !IDENTIFIER_STOP_WORDS.has(lower) &&
          !isVoiceSurfaceLocked(lower) &&
          lower !== "snake" &&
          lower !== "camel" &&
          lower !== "kebab" &&
          lower !== "pascal" &&
          lower !== "backtick" &&
          lower !== "backticks"
        ) {
          taken.push(w)
        } else {
          stopped = true
          leftover.push(w)
        }
      }
      const formatted = joinStyledIdentifier(kind, taken)
      replacement = leftover.length > 0 ? `${formatted} ${leftover.join(" ")}` : formatted
    }
    out = `${out.slice(0, match.index)}${replacement}${out.slice(match.index + match[0].length)}`
  }

  // 5. Inline symbol joiners: underscore, dot extension, path slash, hyphen
  out = out.replace(
    /\b([A-Za-z0-9_]+)\s+underscore\s+([A-Za-z0-9_]+)\b/gi,
    (_m, a: string, b: string) => `${a}_${b}`
  )
  out = out.replace(
    /\b([A-Za-z0-9_/-]+)\s+dot\s+(ts|tsx|js|jsx|mjs|cjs|json|md|css|rs|coax|swift|kt|py|sh|yml|yaml|toml|html)\b/gi,
    (_m, stem: string, ext: string) => `${stem}.${ext.toLowerCase()}`
  )
  out = out.replace(
    /\b([A-Za-z0-9_.-]+)\s+slash\s+([A-Za-z0-9_./-]+)\b/gi,
    (_m, left: string, right: string) => `${left}/${right}`
  )

  // 6. Workspace @file mention matching:
  //    "at file <candidate>" or "at <candidate>" when matching workspacePaths or explicit filename
  out = out.replace(
    /\bat\s+(?:file\s+)?([A-Za-z0-9_./-]+(?:\s+[A-Za-z0-9_./-]+){0,2})/gi,
    (fullMatch, rawCand: string) => {
      const explicitFileCue = /^at\s+file\s+/i.test(fullMatch)
      const words = rawCand.trim().split(/\s+/)
      for (let len = words.length; len >= 1; len -= 1) {
        const prefix = words.slice(0, len).join(" ")
        const suffix = words.slice(len).join(" ")
        const matched = matchWorkspaceFileCandidate(prefix, workspacePaths)
        if (matched) {
          return suffix ? `@${matched} ${suffix}` : `@${matched}`
        }
        if (
          len === 1 &&
          (explicitFileCue || /\.[a-z0-9]{1,5}$/i.test(prefix) || prefix.includes("/"))
        ) {
          return suffix ? `@${prefix} ${suffix}` : `@${prefix}`
        }
      }
      return fullMatch
    }
  )

  // 7. Single prefix backtick ("backtick foo" -> "`foo`") for any remaining unclosed cue
  out = out.replace(/\bbackticks?\s+([`A-Za-z0-9_./:-]+)\b/gi, (_m, tok: string) =>
    tok.startsWith("`") ? tok : `\`${tok}\``
  )

  return out.replace(/\s+/g, " ").trim()
}

export function cleanVoiceDictationText(
  rawText: string,
  style: MobileVoiceStyle = "code",
  workspacePaths: ReadonlyArray<string> = []
): string {
  const normalizedRaw = rawText.replace(/\s+/g, " ").trim()
  if (!normalizedRaw) return ""
  if (style === "verbatim") {
    return normalizedRaw
  }

  const stripped = stripFillersPreservingSurfaceLocks(normalizedRaw)
  // #authority all-delete restoration invariant: never erase a non-empty utterance to ""
  const safeBase = stripped.length > 0 ? stripped : normalizedRaw

  if (style === "prose") {
    const first = safeBase[0]!
    const capitalized =
      first >= "a" && first <= "z" ? first.toUpperCase() + safeBase.slice(1) : safeBase
    return capitalized
  }

  const codeCleaned = applyCodeConstructs(safeBase, workspacePaths)
  return codeCleaned.length > 0 ? codeCleaned : normalizedRaw
}

function resolveRequestedModelId(requested: string | undefined): string {
  if (!requested || requested === VOICE_MODEL_AUTO_ID) {
    if (sim.appleSpeechOnDeviceAvailable) return VOICE_MODEL_APPLE_SPEECH_ID
    return VOICE_MODEL_WHISPER_TINY_ID
  }
  return requested
}

function activeBackendLabel(): string {
  if (sim.activeModelId === VOICE_MODEL_APPLE_SPEECH_ID) {
    return "apple-speech-ondevice"
  }
  if (sim.activeModelId.startsWith("psionic-parakeet-")) {
    return sim.preferredBackend === "neon" ? "parakeet-neon-pq8" : "parakeet-metal-pq8"
  }
  if (sim.activeModelId.startsWith("psionic-nemotron-")) {
    return sim.preferredBackend === "neon" ? "nemotron-neon-pq8" : "nemotron-metal-pq8"
  }
  if (sim.preferredBackend === "neon") {
    return "whisper-neon-q5_1"
  }
  return "whisper-metal-q5_1"
}

export function buildBrowserVoiceStatus(): MobileVoiceStatus {
  const activePack = sim.packs.find((p) => p.modelId === sim.activeModelId)
  const cleanMmapBytes =
    activePack && activePack.state === "ready" ? activePack.sizeBytes : 0
  const models: Array<MobileVoiceModelPackSummary> = sim.packs.map((p) => ({
    modelId: p.modelId,
    label: p.label,
    family: p.family,
    sizeBytes: p.sizeBytes,
    downloadedBytes: p.downloadedBytes,
    state: p.state,
    sha256Verified: p.sha256Verified,
    multilingual: p.multilingual,
    builtInZeroDownload: p.builtInZeroDownload,
    active: p.modelId === sim.activeModelId,
    ...(p.error ? { error: p.error } : {})
  }))

  return {
    activeModelId: sim.activeModelId,
    preferredBackend: sim.preferredBackend,
    activeBackend: activeBackendLabel(),
    micPermission: sim.micPermission,
    dictationState: sim.dictationState,
    activeEpoch: sim.activeEpoch,
    duplexActive: false,
    appleSpeechOnDeviceAvailable: sim.appleSpeechOnDeviceAvailable,
    storagePath: "Application Support/PsionicModels/voice",
    excludedFromBackup: true,
    cleanMmapBytes,
    dirtyRssBytes: cleanMmapBytes > 0 ? 24_117_248 : 8_388_608,
    availHeadroomBytes: sim.availHeadroomBytes,
    vocabularyCount: sim.vocabularyEntries.length,
    ...(sim.lastRtf !== undefined ? { lastRtf: sim.lastRtf } : {}),
    ...(sim.lastDecodeMs !== undefined ? { lastDecodeMs: sim.lastDecodeMs } : {}),
    ...(sim.lastError ? { lastError: sim.lastError } : {}),
    models
  }
}

export async function handleBrowserVoiceRpc(
  method:
    | "voice.getStatus"
    | "voice.prepareModel"
    | "voice.deleteModel"
    | "voice.dictationStart"
    | "voice.dictationFinish"
    | "voice.dictationCancel"
    | "voice.setVocabulary",
  params: MobileBridgeRpcParams,
  emitEvent: (ev: MobileVoiceDuplexEvent) => void
): Promise<MobileBridgeRpcResult> {
  switch (method) {
    case "voice.getStatus": {
      if (params.preferredBackend) {
        sim.preferredBackend = params.preferredBackend
      }
      return { ok: true, voiceStatus: buildBrowserVoiceStatus() }
    }

    case "voice.prepareModel": {
      if (params.baseUrlOverride && !isAdmittedVoiceModelUrl(params.baseUrlOverride)) {
        sim.lastError = "Untrusted model origin"
        throw new Error(sim.lastError)
      }
      if (params.preferredBackend) {
        sim.preferredBackend = params.preferredBackend
      }
      const targetId = resolveRequestedModelId(params.modelId)
      const pack = sim.packs.find((p) => p.modelId === targetId)
      if (!pack) {
        throw new Error(`Unknown voice model: ${targetId}`)
      }
      if (!pack.builtInZeroDownload && pack.state !== "ready") {
        pack.state = "downloading"
        pack.downloadedBytes = Math.floor(pack.sizeBytes * 0.5)
        emitEvent({
          kind: "model_progress",
          modelId: pack.modelId,
          downloadedBytes: pack.downloadedBytes,
          totalBytes: pack.sizeBytes,
          speedMbps: 72.4,
          sha256Verified: false
        })
        pack.downloadedBytes = pack.sizeBytes
        pack.sha256Verified = true
        pack.state = "ready"
        pack.error = undefined
        emitEvent({
          kind: "model_progress",
          modelId: pack.modelId,
          downloadedBytes: pack.sizeBytes,
          totalBytes: pack.sizeBytes,
          speedMbps: 76.8,
          sha256Verified: true
        })
      }
      sim.activeModelId = pack.modelId
      sim.lastError = undefined
      return { ok: true, voiceStatus: buildBrowserVoiceStatus() }
    }

    case "voice.deleteModel": {
      const targetId = params.modelId ?? ""
      const pack = sim.packs.find((p) => p.modelId === targetId)
      if (pack && !pack.builtInZeroDownload) {
        pack.downloadedBytes = 0
        pack.sha256Verified = false
        pack.state = "not_downloaded"
        pack.error = undefined
        if (sim.activeModelId === pack.modelId) {
          sim.activeModelId = sim.appleSpeechOnDeviceAvailable
            ? VOICE_MODEL_APPLE_SPEECH_ID
            : VOICE_MODEL_WHISPER_TINY_ID
        }
      }
      return { ok: true, voiceStatus: buildBrowserVoiceStatus() }
    }

    case "voice.setVocabulary": {
      const rawTsv = params.vocabularyTsv ?? ""
      const entries = rawTsv
        .split(/\r?\n/)
        .map((line) => line.split("\t")[0]?.trim() ?? "")
        .filter((term) => term.length > 0)
        .slice(0, 64)
      sim.vocabularyEntries = entries
      return { ok: true, voiceStatus: buildBrowserVoiceStatus() }
    }

    case "voice.dictationStart": {
      if (activeFixture?.simulateError) {
        sim.dictationState = "error"
        sim.lastError = activeFixture.simulateError
        throw new Error(activeFixture.simulateError)
      }
      if (sim.micPermission === "denied" || sim.micPermission === "restricted") {
        sim.dictationState = "error"
        sim.lastError = "Microphone access denied"
        throw new Error(sim.lastError)
      }
      const nextEpoch =
        typeof params.epoch === "number" && Number.isSafeInteger(params.epoch) && params.epoch > sim.activeEpoch
          ? params.epoch
          : sim.activeEpoch + 1
      sim.activeEpoch = nextEpoch
      sim.dictationMode = params.gesture === "tap" ? "tap" : "hold"
      sim.dictationState = "listening"
      sim.activeStyle = params.voiceStyle ?? "code"
      sim.startedAtMs = Date.now()
      sim.lastError = undefined
      if (params.modelId) {
        sim.activeModelId = resolveRequestedModelId(params.modelId)
      }
      if (Array.isArray(params.workspacePaths)) {
        sim.workspacePaths = [...params.workspacePaths].slice(0, 64)
      }
      if (Array.isArray(params.repoTerms) && params.repoTerms.length > 0) {
        sim.vocabularyEntries = [...params.repoTerms].slice(0, 64)
      }

      const bars = activeFixture?.barsQ8 ?? DEFAULT_WAVEFORM_BARS_Q8
      emitEvent({
        kind: "dictation_state",
        state: "listening",
        epoch: nextEpoch,
        dictationMode: sim.dictationMode,
        elapsedMs: 0,
        barsQ8: bars
      })

      if (activeFixture?.partials && activeFixture.partials.length > 0) {
        for (const p of activeFixture.partials) {
          emitEvent({
            kind: "dictation_partial",
            epoch: nextEpoch,
            stable: p.stable,
            ...(p.tentative ? { tentative: p.tentative } : {}),
            barsQ8: bars
          })
        }
      }

      return {
        ok: true,
        epoch: nextEpoch,
        dictationMode: sim.dictationMode,
        voiceStatus: buildBrowserVoiceStatus()
      }
    }

    case "voice.dictationCancel": {
      const targetEpoch =
        typeof params.epoch === "number" && Number.isSafeInteger(params.epoch) && params.epoch > 0
          ? params.epoch
          : sim.activeEpoch
      sim.cancelledEpoch = Math.max(sim.cancelledEpoch, targetEpoch, sim.activeEpoch)
      sim.activeEpoch = Math.max(sim.activeEpoch, sim.cancelledEpoch) + 1
      sim.dictationState = "idle"
      emitEvent({
        kind: "dictation_state",
        state: "idle",
        epoch: sim.cancelledEpoch,
        reason: params.reason ?? "cancelled"
      })
      return {
        ok: true,
        epoch: sim.activeEpoch,
        voiceStatus: buildBrowserVoiceStatus()
      }
    }

    case "voice.dictationFinish": {
      const reqEpoch =
        typeof params.epoch === "number" && Number.isSafeInteger(params.epoch)
          ? params.epoch
          : sim.activeEpoch
      const style: MobileVoiceStyle = params.voiceStyle ?? sim.activeStyle ?? "code"
      const modelId = sim.activeModelId
      const backend = activeBackendLabel()

      if (!isVoiceEpochAdmitted(reqEpoch, sim.activeEpoch, sim.cancelledEpoch)) {
        const cancelledRes: MobileVoiceDictationResult = {
          epoch: reqEpoch,
          rawText: "",
          cleanedText: "",
          text: "",
          style,
          durationMs: 0,
          decodeMs: 0,
          modelId,
          backend,
          cancelled: true
        }
        return {
          ok: true,
          epoch: reqEpoch,
          dictation: cancelledRes,
          voiceStatus: buildBrowserVoiceStatus()
        }
      }

      // Hold-vs-tap (< 300ms) #authority disambiguation when initial gesture was press/hold
      if (
        typeof params.heldMs === "number" &&
        classifyVoiceReleaseGesture(params.heldMs) === "tap" &&
        sim.dictationState === "listening" &&
        sim.dictationMode === "hold"
      ) {
        sim.dictationMode = "tap"
        emitEvent({
          kind: "dictation_state",
          state: "listening",
          epoch: reqEpoch,
          dictationMode: "tap"
        })
        return {
          ok: true,
          epoch: reqEpoch,
          dictationMode: "tap",
          voiceStatus: buildBrowserVoiceStatus()
        }
      }

      sim.dictationState = "transcribing"
      emitEvent({
        kind: "dictation_state",
        state: "transcribing",
        epoch: reqEpoch,
        dictationMode: sim.dictationMode
      })

      const decodeDelayMs = activeFixture?.decodeDelayMs ?? 0
      if (decodeDelayMs > 0) {
        await new Promise<void>((resolve) => setTimeout(resolve, decodeDelayMs))
      }

      // Re-check monotonic epoch fence after async decode!
      if (!isVoiceEpochAdmitted(reqEpoch, sim.activeEpoch, sim.cancelledEpoch)) {
        const cancelledAfterDecode: MobileVoiceDictationResult = {
          epoch: reqEpoch,
          rawText: "",
          cleanedText: "",
          text: "",
          style,
          durationMs: 0,
          decodeMs: 0,
          modelId,
          backend,
          cancelled: true
        }
        return {
          ok: true,
          epoch: reqEpoch,
          dictation: cancelledAfterDecode,
          voiceStatus: buildBrowserVoiceStatus()
        }
      }

      const rawElapsed =
        activeFixture?.durationMs ?? Math.max(320, Date.now() - (sim.startedAtMs || Date.now()))
      const cappedAt60s = isVoiceCappedAt60s(rawElapsed)
      const durationMs = cappedAt60s ? VOICE_MAX_UTTERANCE_MS : rawElapsed
      const decodeMs = activeFixture?.decodeMs ?? 38
      const noiseFloor =
        params.noiseFloorRms ?? activeFixture?.noiseFloorQ15 ?? DEFAULT_VOICE_NOISE_FLOOR_Q15
      const peakRms = activeFixture?.peakRmsQ15 ?? noiseFloor + VOICE_LEVEL_GATE_MARGIN_Q15 + 1_200
      const levelAdmitted = isVoiceLevelGateAdmitted(peakRms, noiseFloor)

      sim.dictationState = "idle"
      sim.lastDecodeMs = decodeMs
      sim.lastRtf = durationMs > 0 ? Number((decodeMs / durationMs).toFixed(4)) : 0.05

      if (!levelAdmitted) {
        const silentResult: MobileVoiceDictationResult = {
          epoch: reqEpoch,
          rawText: "",
          cleanedText: "",
          text: "",
          style,
          durationMs,
          decodeMs: 0,
          modelId,
          backend,
          silentSkipped: true,
          ...(cappedAt60s ? { cappedAt60s: true } : {})
        }
        emitEvent({
          kind: "dictation_result",
          state: "idle",
          epoch: reqEpoch,
          rawText: "",
          text: "",
          durationMs,
          decodeMs: 0,
          modelId,
          backend,
          silentSkipped: true,
          ...(cappedAt60s ? { cappedAt60s: true } : {})
        })
        return {
          ok: true,
          epoch: reqEpoch,
          dictation: silentResult,
          voiceStatus: buildBrowserVoiceStatus()
        }
      }

      const rawText = activeFixture?.rawText ?? DEFAULT_FALLBACK_UTTERANCE
      const cleanedText = cleanVoiceDictationText(rawText, style, sim.workspacePaths)
      const result: MobileVoiceDictationResult = {
        epoch: reqEpoch,
        rawText,
        cleanedText,
        text: cleanedText,
        style,
        durationMs,
        decodeMs,
        modelId,
        backend,
        ...(cappedAt60s ? { cappedAt60s: true } : {})
      }

      emitEvent({
        kind: "dictation_result",
        state: "idle",
        epoch: reqEpoch,
        rawText,
        text: cleanedText,
        durationMs,
        decodeMs,
        modelId,
        backend,
        ...(cappedAt60s ? { cappedAt60s: true } : {})
      })

      return {
        ok: true,
        epoch: reqEpoch,
        dictation: result,
        voiceStatus: buildBrowserVoiceStatus()
      }
    }
  }
}
