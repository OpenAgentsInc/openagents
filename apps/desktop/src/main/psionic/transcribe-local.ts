// Firm reason: 6 (Electron desktop main-process Psionic Cohere Transcribe 2 model catalog, downloader, and HTTP sidecar supervisor #14454).

import crypto from "node:crypto"
import fs from "node:fs"
import http from "node:http"
import os from "node:os"
import path from "node:path"
import { Context, Data, Effect, Layer, ManagedRuntime, Stream } from "effect"
import { FetchHttpClient, HttpClient, HttpClientRequest } from "effect/http"
import { defaultApiHttpBoundary } from "@openagentsinc/shared/effect-http-client.ts"
import {
  HttpSidecarSupervisor,
  SidecarSpawnError,
  findFreeLocalPort
} from "@openagentsinc/agent"
import type { PsionicBackend } from "./hardware.ts"

export type CohereTranscribeModelId = "cohere-transcribe-2-nano" | "cohere-transcribe-2-2b"
export type CohereTranscribeMode = "clean" | "verbatim"
export type CohereTranscribeQuant = "bf16" | "q8_0"

export interface CohereTranscribeModelFile {
  readonly relativePath: string
  readonly downloadURL: string
  readonly expectedBytes: number | null
  readonly sha256: string | null
  readonly required: boolean
}

export interface CohereTranscribeModelVariant {
  readonly id: CohereTranscribeModelId
  readonly name: string
  readonly shortLabel: string
  readonly paramsLabel: string
  readonly license: string
  readonly repoId: string
  readonly installDirName: string
  readonly expectedBytes: number
  readonly minRamGB: number
  readonly minVramGB: number
  readonly recommendedQuant: CohereTranscribeQuant
  readonly files: ReadonlyArray<CohereTranscribeModelFile>
}

export const COHERE_TRANSCRIBE_LANGUAGES: ReadonlyArray<{
  readonly code: string
  readonly label: string
}> = [
  { code: "auto", label: "Auto-detect (14 languages)" },
  { code: "en", label: "English" },
  { code: "es", label: "Spanish" },
  { code: "fr", label: "French" },
  { code: "de", label: "German" },
  { code: "it", label: "Italian" },
  { code: "pt", label: "Portuguese" },
  { code: "nl", label: "Dutch" },
  { code: "pl", label: "Polish" },
  { code: "el", label: "Greek" },
  { code: "zh", label: "Chinese (Mandarin)" },
  { code: "ja", label: "Japanese" },
  { code: "ko", label: "Korean" },
  { code: "vi", label: "Vietnamese" },
  { code: "ar", label: "Arabic" }
]

export const COHERE_TRANSCRIBE_2_NANO: CohereTranscribeModelVariant = {
  id: "cohere-transcribe-2-nano",
  name: "Cohere Transcribe 2 Nano (450M)",
  shortLabel: "Default · Fast offline dictation (912 MB BF16 / 485 MB Q8_0)",
  paramsLabel: "450M",
  license: "Apache-2.0",
  repoId: "CohereLabs/cohere-transcribe-2.0-nano",
  installDirName: "nano",
  expectedBytes: 912_147_414,
  minRamGB: 8,
  minVramGB: 4,
  recommendedQuant: "bf16",
  files: [
    {
      relativePath: "config.json",
      downloadURL: "https://huggingface.co/CohereLabs/cohere-transcribe-2.0-nano/resolve/main/config.json",
      expectedBytes: null,
      sha256: "257e3681520efc671c34dc065cb04efdb93cb0688ace7654ea2662e5ee506d95",
      required: true
    },
    {
      relativePath: "processor_config.json",
      downloadURL: "https://huggingface.co/CohereLabs/cohere-transcribe-2.0-nano/resolve/main/processor_config.json",
      expectedBytes: null,
      sha256: null,
      required: false
    },
    {
      relativePath: "tokenizer.json",
      downloadURL: "https://huggingface.co/CohereLabs/cohere-transcribe-2.0-nano/resolve/main/tokenizer.json",
      expectedBytes: null,
      sha256: "e1d0e811976d86979b8d4320d26b52c626b45588b1d9bb39846613bdb054fee5",
      required: true
    },
    {
      relativePath: "alignment_tokenizer/tokenizer.json",
      downloadURL:
        "https://huggingface.co/CohereLabs/cohere-transcribe-2.0-nano/resolve/main/alignment_tokenizer/tokenizer.json",
      expectedBytes: null,
      sha256: null,
      required: false
    },
    {
      relativePath: "model.safetensors",
      downloadURL:
        "https://huggingface.co/CohereLabs/cohere-transcribe-2.0-nano/resolve/main/model.safetensors",
      expectedBytes: 912_147_414,
      sha256: "4b59b6cec716eb988ac7e2e519293d42c5ddd6c615f58914849508f6d2bedc14",
      required: true
    }
  ]
}

export const COHERE_TRANSCRIBE_2_2B: CohereTranscribeModelVariant = {
  id: "cohere-transcribe-2-2b",
  name: "Cohere Transcribe 2 (2B)",
  shortLabel: "High Accuracy · Noisy audio & accents (4.29 GB BF16 / 2.25 GB Q8_0)",
  paramsLabel: "2B",
  license: "Apache-2.0",
  repoId: "CohereLabs/cohere-transcribe-2.0",
  installDirName: "2b",
  expectedBytes: 4_294_823_566,
  minRamGB: 16,
  minVramGB: 8,
  recommendedQuant: "q8_0",
  files: [
    {
      relativePath: "config.json",
      downloadURL: "https://huggingface.co/CohereLabs/cohere-transcribe-2.0/resolve/main/config.json",
      expectedBytes: null,
      sha256: null,
      required: true
    },
    {
      relativePath: "processor_config.json",
      downloadURL: "https://huggingface.co/CohereLabs/cohere-transcribe-2.0/resolve/main/processor_config.json",
      expectedBytes: null,
      sha256: null,
      required: false
    },
    {
      relativePath: "tokenizer.json",
      downloadURL: "https://huggingface.co/CohereLabs/cohere-transcribe-2.0/resolve/main/tokenizer.json",
      expectedBytes: null,
      sha256: null,
      required: true
    },
    {
      relativePath: "alignment_tokenizer/tokenizer.json",
      downloadURL:
        "https://huggingface.co/CohereLabs/cohere-transcribe-2.0/resolve/main/alignment_tokenizer/tokenizer.json",
      expectedBytes: null,
      sha256: null,
      required: false
    },
    {
      relativePath: "model.safetensors",
      downloadURL: "https://huggingface.co/CohereLabs/cohere-transcribe-2.0/resolve/main/model.safetensors",
      expectedBytes: 4_294_823_566,
      sha256: null,
      required: true
    }
  ]
}

export const COHERE_TRANSCRIBE_2_CATALOG: ReadonlyArray<CohereTranscribeModelVariant> = [
  COHERE_TRANSCRIBE_2_NANO,
  COHERE_TRANSCRIBE_2_2B
]

export function getCohereTranscribeVariant(id: string): CohereTranscribeModelVariant {
  return COHERE_TRANSCRIBE_2_CATALOG.find((v) => v.id === id) ?? COHERE_TRANSCRIBE_2_NANO
}

export interface TranscribeLocalResolvedPaths {
  readonly supported: boolean
  readonly backend: PsionicBackend
  readonly binaryPath: string | null
  readonly kernelPath: string | null
  readonly modelsRootDir: string
}

export interface TranscribeModelInstallStatus {
  readonly id: CohereTranscribeModelId
  readonly name: string
  readonly shortLabel: string
  readonly paramsLabel: string
  readonly expectedBytes: number
  readonly installed: boolean
  readonly modelDir: string
  readonly bytesOnDisk: number
}

export interface TranscribeLocalDownloadProgress {
  readonly modelId: CohereTranscribeModelId
  readonly fileName: string
  readonly bytesDownloaded: number
  readonly totalBytes: number
  readonly percent: number
}

export interface TranscribeWordTimestamp {
  readonly word: string
  readonly start: number
  readonly end: number
}

export interface TranscribeLocalResult {
  readonly text: string
  readonly model: string
  readonly backend: string
  readonly quant: string
  readonly duration: number
  readonly tokens: number
  readonly words?: ReadonlyArray<TranscribeWordTimestamp> | undefined
  readonly timing: {
    readonly mel_ms: number
    readonly encode_ms: number
    readonly decode_ms: number
    readonly align_ms: number
    readonly total_ms: number
  }
}

export interface TranscribeLocalSupervisorOptions {
  readonly resourcesPath?: string | undefined
  readonly appPath?: string | undefined
  readonly isPackaged?: boolean | undefined
  readonly repoRoot?: string | undefined
  readonly modelsRootDir?: string | undefined
  readonly idleUnloadSeconds?: number | undefined
  readonly logInfo?: ((msg: string) => void) | undefined
  readonly logWarn?: ((msg: string) => void) | undefined
}

function isExecutable(filePath: string): boolean {
  try {
    const st = fs.statSync(filePath)
    if (!st.isFile()) return false
    if (process.platform === "win32") return true
    fs.accessSync(filePath, fs.constants.X_OK)
    return true
  } catch {
    return false
  }
}

function allocateLoopbackPort(): Promise<number> {
  return findFreeLocalPort({ allowEphemeralFallback: true, label: "psionic-transcribe-serve" })
}

const transcribeHttpRuntime = ManagedRuntime.make(FetchHttpClient.layer)

class TranscribeDownloadError extends Data.TaggedError("TranscribeDownloadError")<{
  readonly message: string
}> {}

async function fetchFileWithProgress(
  url: string,
  destPath: string,
  expectedSha256: string | null,
  onProgress?: (downloaded: number, total: number) => void,
  signal?: AbortSignal
): Promise<void> {
  fs.mkdirSync(path.dirname(destPath), { recursive: true })
  const tmpPath = `${destPath}.tmp-${process.pid}-${Date.now()}`
  let ws: fs.WriteStream | null = null
  try {
    const hash = crypto.createHash("sha256")
    ws = fs.createWriteStream(tmpPath)
    const writeStream = ws
    let downloaded = 0
    await transcribeHttpRuntime.runPromise(
      Effect.gen(function*() {
        const client = yield* HttpClient.HttpClient
        const response = yield* client.execute(HttpClientRequest.get(url)).pipe(
          Effect.provideService(HttpClient.TracerPropagationEnabled, false),
          Effect.provideService(FetchHttpClient.RequestInit, {
            redirect: "follow",
            ...(signal ? { signal } : {})
          })
        )
        if (response.status < 200 || response.status >= 300) {
          return yield* Effect.fail(
            new TranscribeDownloadError({ message: `HTTP ${response.status} downloading ${url}` })
          )
        }
        const total = Number(response.headers["content-length"] ?? "0")
        yield* Stream.runForEach(response.stream, (value) =>
          Effect.sync(() => {
            hash.update(value)
            writeStream.write(value)
            downloaded += value.byteLength
            onProgress?.(downloaded, total)
          })
        )
      })
    )
    await new Promise<void>((resolve, reject) => {
      writeStream.on("finish", resolve)
      writeStream.on("error", reject)
      writeStream.end()
    })
    if (expectedSha256) {
      const actual = hash.digest("hex")
      if (actual !== expectedSha256) {
        throw new Error(
          `SHA-256 mismatch for ${path.basename(destPath)}: expected ${expectedSha256}, got ${actual}`
        )
      }
    }
    fs.renameSync(tmpPath, destPath)
  } catch (err) {
    ws?.destroy()
    try {
      if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath)
    } catch {
      // ignore cleanup error
    }
    throw err
  }
}

export class TranscribeLocalSupervisor {
  private readonly opts: TranscribeLocalSupervisorOptions
  private readonly modelsRootDir: string
  private readonly authToken: string
  private readonly httpSupervisor: HttpSidecarSupervisor<{ readonly ok: true }>
  private activePort: number | null = null
  private activeModelId: CohereTranscribeModelId | null = null
  private activeQuant: CohereTranscribeQuant | null = null
  private downloadInFlight: Map<CohereTranscribeModelId, Promise<void>> = new Map()
  private downloadAbort: Map<CohereTranscribeModelId, AbortController> = new Map()
  private lastDownloadProgress: TranscribeLocalDownloadProgress | null = null

  constructor(opts: TranscribeLocalSupervisorOptions = {}) {
    this.opts = opts
    this.modelsRootDir =
      opts.modelsRootDir ?? path.join(os.homedir(), ".openagents", "models", "cohere-transcribe-2")
    this.authToken = crypto.randomBytes(24).toString("hex")
    this.httpSupervisor = new HttpSidecarSupervisor<{ readonly ok: true }>({
      name: "psionic-transcribe-serve",
      allowEphemeralPortFallback: true,
      healthPollMs: 100,
      bootTimeoutMs: 30_000,
      stopTimeoutMs: 2_000,
      fetchFn: async (input, init) => {
        const headers = new Headers(init?.headers)
        headers.set("Authorization", `Bearer ${this.authToken}`)
        const url =
          typeof input === "string"
            ? input
            : input instanceof URL
              ? input.toString()
              : input.url
        return await defaultApiHttpBoundary.fetch(url, { ...init, headers })
      },
      parseHealth: (body) => {
        if (body && typeof body === "object" && (body as Record<string, unknown>)["ok"] === true) {
          return { ok: true }
        }
        return null
      }
    })
  }

  resolvePaths(): TranscribeLocalResolvedPaths {
    const plat = process.platform
    const arch = process.arch
    const isMetal = plat === "darwin" && arch === "arm64"
    const isCuda = (plat === "linux" && (arch === "x64" || arch === "arm64")) || (plat === "win32" && arch === "x64")
    const backend: PsionicBackend = isMetal ? "metal" : isCuda ? "cuda" : "none"
    const supported = backend !== "none"

    const binName = plat === "win32" ? "psionic-transcribe-serve.exe" : "psionic-transcribe-serve"
    const kernelName = isMetal ? "cohere-asr-kernels.metal" : "cohere-asr-kernels-cuda.cu"

    const candidateDirs: Array<string> = []
    const envDir = process.env["OA_PSIONIC_TRANSCRIBE_DIR"]?.trim()
    if (envDir) candidateDirs.push(envDir)

    const targetDir = `${plat}-${arch}`
    if (this.opts.resourcesPath) {
      candidateDirs.push(path.join(this.opts.resourcesPath, "psionic", targetDir))
    }
    if (this.opts.appPath) {
      candidateDirs.push(path.join(this.opts.appPath, "resources", "psionic", targetDir))
    }
    if (this.opts.repoRoot) {
      candidateDirs.push(path.join(this.opts.repoRoot, "apps", "desktop", "resources", "psionic", targetDir))
      candidateDirs.push(path.join(this.opts.repoRoot, "vendor", "psionic", "psionic", "build", `stage-${targetDir}`))
      candidateDirs.push(path.join(this.opts.repoRoot, "vendor", "psionic", "psionic", "build"))
    }
    const psionicDirEnv = process.env["PSIONIC_DIR"]?.trim()
    if (psionicDirEnv) {
      candidateDirs.push(path.join(psionicDirEnv, "psionic", "build"))
    }
    candidateDirs.push(path.join(os.homedir(), "work", "psionic", "psionic", "build"))
    candidateDirs.push(path.join(os.homedir(), ".openagents", "bin"))

    let binaryPath: string | null = null
    let kernelPath: string | null = null
    for (const dir of candidateDirs) {
      const b = path.join(dir, binName)
      const k = path.join(dir, kernelName)
      if (isExecutable(b) && fs.existsSync(k)) {
        binaryPath = b
        kernelPath = k
        break
      }
    }

    return {
      supported,
      backend,
      binaryPath,
      kernelPath,
      modelsRootDir: this.modelsRootDir
    }
  }

  getModelDir(modelId: CohereTranscribeModelId): string {
    const variant = getCohereTranscribeVariant(modelId)
    return path.join(this.modelsRootDir, variant.installDirName)
  }

  getModelStatuses(): ReadonlyArray<TranscribeModelInstallStatus> {
    return COHERE_TRANSCRIBE_2_CATALOG.map((variant) => {
      const modelDir = this.getModelDir(variant.id)
      let bytesOnDisk = 0
      let installed = true
      for (const file of variant.files) {
        const fp = path.join(modelDir, file.relativePath)
        try {
          const st = fs.statSync(fp)
          if (st.isFile() && st.size > 0) {
            bytesOnDisk += st.size
          } else if (file.required) {
            installed = false
          }
        } catch {
          if (file.required) installed = false
        }
      }
      return {
        id: variant.id,
        name: variant.name,
        shortLabel: variant.shortLabel,
        paramsLabel: variant.paramsLabel,
        expectedBytes: variant.expectedBytes,
        installed,
        modelDir,
        bytesOnDisk
      }
    })
  }

  isModelInstalled(modelId: CohereTranscribeModelId): boolean {
    return this.getModelStatuses().find((m) => m.id === modelId)?.installed ?? false
  }

  getActiveDownloadProgress(): TranscribeLocalDownloadProgress | null {
    return this.lastDownloadProgress
  }

  async downloadModel(
    modelId: CohereTranscribeModelId,
    onProgress?: (progress: TranscribeLocalDownloadProgress) => void
  ): Promise<void> {
    const existing = this.downloadInFlight.get(modelId)
    if (existing) return existing

    const variant = getCohereTranscribeVariant(modelId)
    const modelDir = this.getModelDir(modelId)
    const ac = new AbortController()
    this.downloadAbort.set(modelId, ac)

    const task = (async () => {
      try {
        for (const file of variant.files) {
          const dest = path.join(modelDir, file.relativePath)
          if (fs.existsSync(dest)) {
            const st = fs.statSync(dest)
            if (st.isFile() && st.size > 0 && (!file.expectedBytes || st.size === file.expectedBytes)) {
              continue
            }
          }
          await fetchFileWithProgress(
            file.downloadURL,
            dest,
            file.sha256,
            (bytesDownloaded, total) => {
              const totalBytes = total > 0 ? total : (file.expectedBytes ?? variant.expectedBytes)
              const percent = totalBytes > 0 ? Math.min(100, Math.round((bytesDownloaded / totalBytes) * 100)) : 0
              const progress: TranscribeLocalDownloadProgress = {
                modelId,
                fileName: file.relativePath,
                bytesDownloaded,
                totalBytes,
                percent
              }
              this.lastDownloadProgress = progress
              onProgress?.(progress)
            },
            ac.signal
          )
        }
      } finally {
        this.downloadInFlight.delete(modelId)
        this.downloadAbort.delete(modelId)
        if (this.lastDownloadProgress?.modelId === modelId) {
          this.lastDownloadProgress = null
        }
      }
    })()

    this.downloadInFlight.set(modelId, task)
    return task
  }

  cancelDownload(modelId: CohereTranscribeModelId): void {
    this.downloadAbort.get(modelId)?.abort()
  }

  async ensureServerBaseUrl(
    modelId: CohereTranscribeModelId = "cohere-transcribe-2-nano",
    quant: CohereTranscribeQuant = "bf16"
  ): Promise<string> {
    if (
      this.httpSupervisor.childProcess &&
      this.httpSupervisor.childProcess.exitCode === null &&
      this.activePort !== null &&
      this.activeModelId === modelId &&
      this.activeQuant === quant
    ) {
      return `http://127.0.0.1:${this.activePort}`
    }

    return await this.httpSupervisor.runSingleFlight(`${modelId}:${quant}`, async () => {
      await this.stopServer()
      const paths = this.resolvePaths()
      if (!paths.supported || !paths.binaryPath || !paths.kernelPath) {
        throw new Error(
          "psionic-transcribe-serve binary or kernels not found. Build with psionic/platform/transcribe-build.sh or stage Psionic resources."
        )
      }
      if (!this.isModelInstalled(modelId)) {
        throw new Error(`Model ${modelId} is not installed yet`)
      }
      const modelDir = this.getModelDir(modelId)
      const port = await allocateLoopbackPort()
      const idleUnload = this.opts.idleUnloadSeconds ?? 120
      const logFilePath = path.join(os.homedir(), ".openagents", "logs", "psionic-transcribe-serve.log")
      const args = [
        "--model-dir",
        modelDir,
        "--kernel",
        paths.kernelPath,
        "--host",
        "127.0.0.1",
        "--port",
        String(port),
        "--quant",
        quant,
        "--idle-unload",
        String(idleUnload),
        "--token",
        this.authToken
      ]
      this.opts.logInfo?.(`Starting psionic-transcribe-serve (${modelId}, ${quant}) on 127.0.0.1:${port}`)

      const booted = await this.httpSupervisor.spawnAndWaitForHealth({
        command: paths.binaryPath,
        args,
        port,
        logFilePath,
        logTailLines: 5,
        onExitAfterReady: (code, sig) => {
          this.activePort = null
          this.activeModelId = null
          this.activeQuant = null
          if (code !== 0 && sig !== "SIGTERM" && sig !== "SIGINT") {
            this.opts.logWarn?.(`psionic-transcribe-serve exited (code=${code}, sig=${sig})`)
          }
        }
      })

      this.activePort = booted.port
      this.activeModelId = modelId
      this.activeQuant = quant
      return `http://127.0.0.1:${booted.port}`
    })
  }

  async transcribeAudio(opts: {
    readonly audioBytes: Buffer
    readonly contentType: "audio/pcm" | "audio/wav"
    readonly modelId?: CohereTranscribeModelId | undefined
    readonly quant?: CohereTranscribeQuant | undefined
    readonly mode?: CohereTranscribeMode | undefined
    readonly language?: string | undefined
    readonly timestamps?: boolean | undefined
  }): Promise<TranscribeLocalResult> {
    const modelId = opts.modelId ?? "cohere-transcribe-2-nano"
    const quant = opts.quant ?? "bf16"
    const baseUrl = await this.ensureServerBaseUrl(modelId, quant)
    const params = new URLSearchParams()
    params.set("mode", opts.mode ?? "clean")
    params.set("language", opts.language && opts.language.trim() ? opts.language.trim() : "auto")
    params.set("response_format", "verbose_json")
    if (opts.timestamps) {
      params.set("timestamps", "word")
    }
    const raw = await this.httpBinaryPost(
      `${baseUrl}/v1/audio/transcriptions?${params.toString()}`,
      opts.contentType,
      opts.audioBytes
    )
    return raw as unknown as TranscribeLocalResult
  }

  async unload(): Promise<void> {
    const child = this.httpSupervisor.childProcess
    if (!child || child.exitCode !== null || this.activePort === null) return
    try {
      await this.httpJson("POST", `http://127.0.0.1:${this.activePort}/v1/unload`)
    } catch (err) {
      Effect.runFork(
        Effect.logDebug("TranscribeLocalSupervisor.unload skipped", {
          reason: err instanceof Error ? err.message : String(err)
        })
      )
    }
  }

  async stopServer(): Promise<void> {
    this.activePort = null
    this.activeModelId = null
    this.activeQuant = null
    await this.httpSupervisor.stopProcess()
  }

  async dispose(): Promise<void> {
    for (const ac of this.downloadAbort.values()) ac.abort()
    await this.stopServer()
  }

  readonly ensureServerBaseUrlEffect = Effect.fn("TranscribeLocalSupervisor.ensureServerBaseUrl")(
    function* (
      this: TranscribeLocalSupervisor,
      modelId: CohereTranscribeModelId = "cohere-transcribe-2-nano",
      quant: CohereTranscribeQuant = "bf16"
    ) {
      return yield* Effect.tryPromise({
        try: () => this.ensureServerBaseUrl(modelId, quant),
        catch: (err) =>
          new SidecarSpawnError({
            sidecarName: "psionic-transcribe-serve",
            command: "psionic-transcribe-serve",
            message: err instanceof Error ? err.message : String(err),
            cause: err
          })
      })
    }
  )

  readonly disposeEffect = Effect.fn("TranscribeLocalSupervisor.dispose")(function* (
    this: TranscribeLocalSupervisor
  ) {
    yield* Effect.tryPromise({
      try: () => this.dispose(),
      catch: (err) => (err instanceof Error ? err.message : String(err))
    }).pipe(
      Effect.catch((reason) =>
        Effect.logDebug("TranscribeLocalSupervisor.dispose ignored teardown error", {
          reason
        })
      )
    )
  })

  private httpJson(method: string, urlStr: string): Promise<Record<string, unknown>> {
    return new Promise((resolve, reject) => {
      const url = new URL(urlStr)
      const req = http.request(
        {
          hostname: url.hostname,
          port: url.port,
          path: url.pathname + url.search,
          method,
          headers: { Authorization: `Bearer ${this.authToken}` },
          timeout: 5000
        },
        (res) => {
          const chunks: Array<Buffer> = []
          res.on("data", (c: Buffer) => chunks.push(c))
          res.on("end", () => {
            try {
              const parsed = JSON.parse(Buffer.concat(chunks).toString("utf8")) as Record<string, unknown>
              if ((res.statusCode ?? 500) >= 400) {
                reject(new Error(`HTTP ${res.statusCode}: ${JSON.stringify(parsed)}`))
              } else {
                resolve(parsed)
              }
            } catch (err) {
              reject(err)
            }
          })
        }
      )
      req.on("error", reject)
      req.on("timeout", () => {
        req.destroy(new Error("HTTP request timeout"))
      })
      req.end()
    })
  }

  private httpBinaryPost(
    urlStr: string,
    contentType: string,
    body: Buffer
  ): Promise<Record<string, unknown>> {
    return new Promise((resolve, reject) => {
      const url = new URL(urlStr)
      const req = http.request(
        {
          hostname: url.hostname,
          port: url.port,
          path: url.pathname + url.search,
          method: "POST",
          headers: {
            Authorization: `Bearer ${this.authToken}`,
            "Content-Type": contentType,
            "Content-Length": String(body.byteLength)
          },
          timeout: 60_000
        },
        (res) => {
          const chunks: Array<Buffer> = []
          res.on("data", (c: Buffer) => chunks.push(c))
          res.on("end", () => {
            const text = Buffer.concat(chunks).toString("utf8")
            try {
              const parsed = JSON.parse(text) as Record<string, unknown>
              if ((res.statusCode ?? 500) >= 400) {
                reject(new Error(`HTTP ${res.statusCode}: ${JSON.stringify(parsed)}`))
              } else {
                resolve(parsed)
              }
            } catch {
              reject(new Error(`Invalid JSON from psionic-transcribe-serve (${res.statusCode}): ${text.slice(0, 200)}`))
            }
          })
        }
      )
      req.on("error", reject)
      req.on("timeout", () => {
        req.destroy(new Error("Transcription request timed out"))
      })
      req.write(body)
      req.end()
    })
  }
}

export class TranscribeLocalSupervisorService extends Context.Service<
  TranscribeLocalSupervisorService,
  TranscribeLocalSupervisor
>()("@openagentsinc/desktop/TranscribeLocalSupervisorService") {}

/**
 * Builds a scoped Effect `Layer` providing `TranscribeLocalSupervisorService`,
 * automatically stopping `psionic-transcribe-serve` when the enclosing `Scope` closes (#14499).
 */
export const makeTranscribeLocalSupervisorLayer = (
  opts: TranscribeLocalSupervisorOptions = {}
): Layer.Layer<TranscribeLocalSupervisorService> =>
  Layer.effect(
    TranscribeLocalSupervisorService,
    Effect.acquireRelease(
      Effect.sync(() => new TranscribeLocalSupervisor(opts)),
      (supervisor) => supervisor.disposeEffect()
    )
  )
