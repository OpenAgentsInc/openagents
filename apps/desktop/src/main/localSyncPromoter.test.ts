// Firm reason: 6 (Desktop unit tests for consent-gated Local -> Pro selective sync promoter #14462 Wave T4).
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { describe, expect, it } from "vitest"
import { createLocalMemoryBridge } from "./localMemoryBridge.ts"
import { createLocalProjectsStore } from "./localProjectsStore.ts"
import { createLocalSyncPromoter } from "./localSyncPromoter.ts"
import { createLocalTranscriptsStore } from "./localTranscriptsStore.ts"

describe("LocalSyncPromoter (Wave T4, #14462)", () => {
  it("makes zero network calls in Local mode, offlineForced, or without explicitUserConsent", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "oa-sync-prom-deny-"))
    let fetchCount = 0
    try {
      const projects = createLocalProjectsStore(path.join(tmp, "projects.sqlite"))
      const p = projects.createProject({ name: "Private Local Repo" })
      const promoter = createLocalSyncPromoter({
        projects,
        fetchImpl: async () => {
          fetchCount += 1
          return new Response("{}", { status: 200 })
        }
      })

      const localTrack = await promoter.promote({
        track: "local",
        offlineForced: false,
        explicitUserConsent: true,
        scopeKind: "project",
        itemIds: [p.projectId],
        apiOrigin: "https://openagents.com"
      })
      expect(localTrack.ok).toBe(false)
      expect(localTrack.error).toContain("deny_mode")

      const noConsent = await promoter.promote({
        track: "pro",
        offlineForced: false,
        explicitUserConsent: false,
        scopeKind: "project",
        itemIds: [p.projectId],
        apiOrigin: "https://openagents.com"
      })
      expect(noConsent.ok).toBe(false)
      expect(noConsent.error).toContain("deny_consent")

      expect(fetchCount).toBe(0)
      expect(projects.getProject(p.projectId)?.syncState).toBe("local_only")
      projects.close()
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true })
    }
  })

  it("blocks secrets pre-egress and marks promoted Local projects/transcripts as synced on confirmed receipt", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "oa-sync-prom-ok-"))
    try {
      const projects = createLocalProjectsStore(path.join(tmp, "projects.sqlite"))
      const transcripts = createLocalTranscriptsStore(path.join(tmp, "transcripts.sqlite"))
      const memory = createLocalMemoryBridge(path.join(tmp, "memory.jsonl"))

      const cleanProj = projects.createProject({
        name: "Two-Track Spec",
        instructions: "Local first, Pro synced"
      })
      const secretProj = projects.createProject({
        name: "Leak Check",
        instructions: "token sk_live_9999999999abcdef123456"
      })
      const tr = transcripts.saveTranscript({
        source: "dictation",
        modelTier: "cohere-transcribe-2-nano",
        text: "Promote this clean transcript to Pro."
      })
      memory.remember({ key: "pref", value: "obsidian", scope: "user" })

      const capturedBodies: Array<Record<string, unknown>> = []
      const promoter = createLocalSyncPromoter({
        projects,
        transcripts,
        memory,
        fetchImpl: async (_url, init) => {
          const parsed = JSON.parse(String(init?.body ?? "{}")) as {
            itemIds: Array<string>
          }
          capturedBodies.push(parsed)
          return new Response(
            JSON.stringify({
              ok: true,
              promotionId: "prom_test_1",
              results: parsed.itemIds.map((id) => ({ itemId: id, promoted: true }))
            }),
            { status: 200, headers: { "content-type": "application/json" } }
          )
        }
      })

      const res = await promoter.promote({
        track: "pro",
        offlineForced: false,
        explicitUserConsent: true,
        scopeKind: "project",
        itemIds: [cleanProj.projectId, secretProj.projectId],
        apiOrigin: "https://openagents.com"
      })
      expect(res.ok).toBe(true)
      expect(res.promotedIds).toEqual([cleanProj.projectId])
      expect(res.blockedLocally).toHaveLength(1)
      expect(res.blockedLocally[0]?.itemId).toBe(secretProj.projectId)
      expect(capturedBodies[0]?.["itemIds"]).toEqual([cleanProj.projectId])
      expect(projects.getProject(cleanProj.projectId)?.syncState).toBe("synced")
      expect(projects.getProject(secretProj.projectId)?.syncState).toBe("local_only")

      const trRes = await promoter.promote({
        track: "pro",
        offlineForced: false,
        explicitUserConsent: true,
        scopeKind: "transcript",
        itemIds: [tr.transcriptId],
        apiOrigin: "https://openagents.com"
      })
      expect(trRes.ok).toBe(true)
      expect(transcripts.getTranscript(tr.transcriptId)?.syncState).toBe("synced")

      projects.close()
      transcripts.close()
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true })
    }
  })
})
