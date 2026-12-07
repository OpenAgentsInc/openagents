import { Effect, Schema } from "effect"
import { Command } from "effect/ui"
import { localDictationClient } from "../services/LocalDictationService.ts"
import { getAppIdeBridge } from "./bridge.ts"
import { AppMsg } from "./msg.ts"

let localDictationLevelSink: ((level: number) => void) | null = null

export function setLocalDictationLevelSink(sink: ((level: number) => void) | null): void {
  localDictationLevelSink = sink
}

export function parseDictationStatusPayload(raw: unknown): {
  readonly binaryReady: boolean
  readonly nanoInstalled: boolean
  readonly bigInstalled: boolean
  readonly mode: "clean" | "verbatim"
  readonly language: string
  readonly modelId: string
} | null {
  if (typeof raw !== "object" || raw === null) return null
  const r = raw as Record<string, unknown>
  const cfg = (typeof r["config"] === "object" && r["config"] !== null
    ? r["config"]
    : {}) as Record<string, unknown>
  const models = Array.isArray(r["models"]) ? (r["models"] as Array<Record<string, unknown>>) : []
  const nano = models.find((m) => m["id"] === "cohere-transcribe-2-nano")
  const big = models.find((m) => m["id"] === "cohere-transcribe-2-2b")
  return {
    binaryReady: r["binaryReady"] === true,
    nanoInstalled: nano?.["installed"] === true,
    bigInstalled: big?.["installed"] === true,
    mode: cfg["mode"] === "verbatim" ? "verbatim" : "clean",
    language: typeof cfg["language"] === "string" ? cfg["language"] : "auto",
    modelId:
      cfg["modelId"] === "cohere-transcribe-2-2b"
        ? "cohere-transcribe-2-2b"
        : "cohere-transcribe-2-nano"
  }
}

export function mapDictationIdeEventToMsg(ev: Record<string, unknown>): AppMsg | null {
  const dev =
    typeof ev["event"] === "object" && ev["event"] !== null
      ? (ev["event"] as Record<string, unknown>)
      : null
  if (!dev) return null
  if (dev["kind"] === "partial" && typeof dev["text"] === "string") {
    return AppMsg.LocalDictationPartialReceived({ text: dev["text"] })
  }
  if (dev["kind"] === "final" && typeof dev["text"] === "string") {
    return AppMsg.LocalDictationSettled({ ok: true, text: dev["text"], error: null })
  }
  if (dev["kind"] === "download_progress") {
    const prog =
      typeof dev["progress"] === "object" && dev["progress"] !== null
        ? (dev["progress"] as Record<string, unknown>)
        : null
    const pct = typeof prog?.["percent"] === "number" ? prog["percent"] : 0
    return AppMsg.LocalDictationDownloadProgress({ percent: pct })
  }
  if (dev["kind"] === "status") {
    const parsed = parseDictationStatusPayload(dev["status"])
    return parsed ? AppMsg.LocalDictationStatusReceived(parsed) : null
  }
  return null
}

export const localDictationStartCmd = Command.make("openagents/LocalDictationStart", {}, () =>
  Effect.promise<AppMsg>(async () => {
    const outcome = await localDictationClient.start({
      onLevel: (level) => {
        localDictationLevelSink?.(level)
      }
    })
    return AppMsg.LocalDictationStarted({
      ok: outcome.ok,
      needsDownload: outcome.needsDownload === true,
      error: outcome.error ?? null
    })
  })
)

export const localDictationStopCmd = Command.make("openagents/LocalDictationStop", {}, () =>
  Effect.promise<AppMsg>(async () => {
    const outcome = await localDictationClient.stop()
    return AppMsg.LocalDictationSettled({
      ok: outcome.ok,
      text: outcome.text,
      error: outcome.error ?? null
    })
  })
)

export const localDictationCancelCmd = Command.make("openagents/LocalDictationCancel", {}, () =>
  Effect.promise<AppMsg>(async () => {
    await localDictationClient.cancel()
    return AppMsg.LocalDictationSettled({ ok: true, text: "", error: null })
  })
)

export const localDictationDownloadCmd = Command.make(
  "openagents/LocalDictationDownload",
  { args: { modelId: Schema.String } },
  ({ modelId }) =>
    Effect.promise<AppMsg>(async () => {
      const bridge = getAppIdeBridge()
      if (!bridge?.invokeIde) {
        return AppMsg.LocalDictationDownloadSettled({
          ok: false,
          error: "Desktop bridge unavailable."
        })
      }
      const res = await bridge
        .invokeIde<Record<string, unknown>>("dictationDownloadModel", { modelId })
        .catch((err: unknown) => ({
          ok: false,
          error: err instanceof Error ? err.message : String(err)
        }))
      return AppMsg.LocalDictationDownloadSettled({
        ok: res?.["ok"] === true,
        error: typeof res?.["error"] === "string" ? res["error"] : null
      })
    })
)

export const localDictationSetConfigCmd = Command.make(
  "openagents/LocalDictationSetConfig",
  {
    args: {
      mode: Schema.optional(Schema.Literals(["clean", "verbatim"])),
      language: Schema.optional(Schema.String),
      modelId: Schema.optional(Schema.String)
    }
  },
  ({ language, mode, modelId }) =>
    Effect.promise<AppMsg>(async () => {
      const bridge = getAppIdeBridge()
      const res = await bridge
        ?.invokeIde?.<Record<string, unknown>>("dictationSetConfig", {
          ...(mode !== undefined ? { mode } : {}),
          ...(language !== undefined ? { language } : {}),
          ...(modelId !== undefined ? { modelId } : {})
        })
        .catch(() => null)
      const parsed = parseDictationStatusPayload(res?.["status"])
      if (parsed) return AppMsg.LocalDictationStatusReceived(parsed)
      return AppMsg.LocalDictationLevelChanged({ level: 0 })
    })
)
