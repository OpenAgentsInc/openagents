import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { describe, expect, it } from "vitest"
import { OA_SCHEMA_AUDIO_TRANSCRIPT } from "@openagentsinc/shared/mode.ts"
import { createLocalTranscriptsStore } from "./localTranscriptsStore.ts"

describe("LocalTranscriptsStore (Wave T2, #14460)", () => {
  it("persists, searches, updates syncState, and deletes audio transcript records offline at $0.00", () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "oa-local-transcripts-"))
    try {
      const dbPath = path.join(tmp, "transcripts.sqlite")
      const store = createLocalTranscriptsStore(dbPath)
      const saved = store.saveTranscript({
        source: "dictation",
        modelTier: "cohere-transcribe-2-nano",
        language: "en",
        text: "Refactor the placement policy for local mode",
        segments: [
          { startMs: 0, endMs: 1800, text: "Refactor the placement policy" },
          { startMs: 1800, endMs: 3100, text: "for local mode" }
        ],
        durationMs: 3100
      })

      expect(saved.schema).toBe(OA_SCHEMA_AUDIO_TRANSCRIPT)
      expect(saved.mode).toBe("local")
      expect(saved.costUsdMicros).toBe(0)
      expect(saved.syncState).toBe("local_only")
      expect(saved.segments).toHaveLength(2)

      expect(store.getTranscript(saved.transcriptId)?.text).toContain("placement policy")
      expect(store.searchTranscripts("placement")).toHaveLength(1)
      expect(store.listTranscripts({ syncState: "local_only" })).toHaveLength(1)

      const promoted = store.markSyncState(saved.transcriptId, "synced")
      expect(promoted?.syncState).toBe("synced")
      expect(store.listTranscripts({ syncState: "synced" })).toHaveLength(1)
      expect(store.listTranscripts({ syncState: "local_only" })).toHaveLength(0)

      store.close()

      // Verify persistence across reopen
      const reopened = createLocalTranscriptsStore(dbPath)
      expect(reopened.getTranscript(saved.transcriptId)?.syncState).toBe("synced")
      expect(reopened.deleteTranscript(saved.transcriptId)).toBe(true)
      expect(reopened.getTranscript(saved.transcriptId)).toBeNull()
      reopened.close()
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true })
    }
  })
})
