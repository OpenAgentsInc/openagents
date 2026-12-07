import { describe, expect, it } from "vitest"
import {
  mapDictationIdeEventToMsg,
  parseDictationStatusPayload
} from "../client/app/dictationCommands.ts"
import { AppMsg } from "../client/app/msg.ts"
import { INITIAL_LOCAL_DICTATION_STATE } from "../client/app/schemas.ts"

describe("Local Dictation (Psionic Cohere Transcribe 2)", () => {
  it("parses desktop dictation status payloads cleanly", () => {
    const parsed = parseDictationStatusPayload({
      binaryReady: true,
      config: {
        mode: "verbatim",
        language: "es",
        modelId: "cohere-transcribe-2-2b"
      },
      models: [
        { id: "cohere-transcribe-2-nano", installed: true },
        { id: "cohere-transcribe-2-2b", installed: false }
      ]
    })
    expect(parsed).toEqual({
      binaryReady: true,
      nanoInstalled: true,
      bigInstalled: false,
      mode: "verbatim",
      language: "es",
      modelId: "cohere-transcribe-2-2b"
    })

    expect(parseDictationStatusPayload(null)).toBeNull()
    expect(parseDictationStatusPayload("bad")).toBeNull()
    expect(parseDictationStatusPayload({})).toEqual({
      binaryReady: false,
      nanoInstalled: false,
      bigInstalled: false,
      mode: "clean",
      language: "auto",
      modelId: "cohere-transcribe-2-nano"
    })
  })

  it("maps Desktop IDE dictation events to typed AppMsgs", () => {
    const partial = mapDictationIdeEventToMsg({
      event: { kind: "partial", text: "testing one two" }
    })
    expect(partial).toEqual(AppMsg.LocalDictationPartialReceived({ text: "testing one two" }))

    const finalMsg = mapDictationIdeEventToMsg({
      event: { kind: "final", text: "Testing one two." }
    })
    expect(finalMsg).toEqual(
      AppMsg.LocalDictationSettled({ ok: true, text: "Testing one two.", error: null })
    )

    const progress = mapDictationIdeEventToMsg({
      event: { kind: "download_progress", progress: { percent: 64 } }
    })
    expect(progress).toEqual(AppMsg.LocalDictationDownloadProgress({ percent: 64 }))

    const status = mapDictationIdeEventToMsg({
      event: {
        kind: "status",
        status: {
          binaryReady: true,
          config: { mode: "clean", language: "auto", modelId: "cohere-transcribe-2-nano" },
          models: [{ id: "cohere-transcribe-2-nano", installed: true }]
        }
      }
    })
    expect(status).toEqual(
      AppMsg.LocalDictationStatusReceived({
        binaryReady: true,
        nanoInstalled: true,
        bigInstalled: false,
        mode: "clean",
        language: "auto",
        modelId: "cohere-transcribe-2-nano"
      })
    )

    expect(mapDictationIdeEventToMsg({ event: { kind: "unknown" } })).toBeNull()
    expect(mapDictationIdeEventToMsg({})).toBeNull()
  })

  it("initializes local dictation state with Nano clean auto defaults", () => {
    expect(INITIAL_LOCAL_DICTATION_STATE).toEqual({
      status: "idle",
      partial: "",
      level: 0,
      error: null,
      downloadPercent: null,
      mode: "clean",
      language: "auto",
      modelId: "cohere-transcribe-2-nano",
      nanoInstalled: false,
      bigInstalled: false,
      binaryReady: false
    })
  })
})
