import { createHash } from "node:crypto"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { afterEach, describe, expect, it } from "vitest"
import * as Effect from "effect/Effect"
import {
  buildRoundWireManifest,
  createSessionTranscript,
  resolveAtifEventStreamPath
} from "@openagentsinc/agent/psionic-engine/transcript/index.ts"
import { makeEventFeedLayer, EventFeed } from "@openagentsinc/agent/server/eventFeed.ts"
import {
  QWEN4_PQ4A_OCTASOUP_V46_LORA_REL_PATH,
  QWEN4_PQ4A_V72_ORTH_A070_LORA_REL_PATH,
  QWEN4_PQ4A_ULTRA_V69_LORA_REL_PATH,
  QWEN4_PQ4A_ULTRA_V69_LORA_SHA256
} from "@openagentsinc/agent/sidecars/catalog.ts"
import { resolveSharedQwen4Paths } from "@openagentsinc/agent/sidecars/qwen4LocalPaths.ts"
import { ATIF_EXT_PSIONIC_CODE } from "@openagentsinc/shared/atif-v2.ts"
import { handleDaemonPluginRequest } from "../src/server/pluginRoutes.ts"
import { handleDaemonCommandRequest } from "../src/server/commandRoutes.ts"

const tempDirs: Array<string> = []
function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const d = tempDirs.pop()!
    fs.rmSync(d, { recursive: true, force: true })
  }
})

describe("#15162 Single Wire Truth, Desktop Balanced Pill SSE Binding & PQ4A v69 Catalog", () => {
  it("emits exact wireManifest in both ses_*.jsonl round_usage and ATIF-v2.0 event stream", async () => {
    const homeDir = makeTempDir("oa-wire-manifest-15162-")
    const sessionsDir = path.join(homeDir, ".openagents", "psionic-code", "sessions")
    const writer = createSessionTranscript({
      sessionId: "ses_wire15162",
      cwd: homeDir,
      endpoint: {
        provider: "psionic-local",
        model: "psionic/zeratul",
        baseUrl: "http://127.0.0.1:8093/v1",
        protocol: "openai"
      },
      sessionsDir
    })
    expect(writer).toBeDefined()
    if (!writer) throw new Error("expected writer")

    const sentPrompt = "You are Zeratul, Psionic's local coding agent."
    const expectedSha = createHash("sha256").update(sentPrompt, "utf8").digest("hex")
    const manifest = buildRoundWireManifest({
      systemPrompt: sentPrompt,
      toolNames: ["read", "grep", "edit", "bash"],
      model: "psionic/zeratul",
      loraSha256: QWEN4_PQ4A_ULTRA_V69_LORA_SHA256,
      profileId: "balanced"
    })

    writer.recordUserPrompt(1, "Check the workspace")
    writer.recordRoundUsage?.({
      turn: 1,
      round: 1,
      model: "psionic/zeratul",
      provider: "psionic-local",
      inputTokens: 1200,
      cachedInputTokens: 960,
      outputTokens: 84,
      cacheHitPct: 80,
      wireManifest: manifest
    })
    writer.flushSync()

    const jsonlLines = fs
      .readFileSync(writer.filePath, "utf8")
      .trim()
      .split("\n")
      .map((l) => JSON.parse(l) as Record<string, unknown>)
    const roundRec = jsonlLines.find((r) => r["type"] === "round_usage")
    expect(roundRec).toBeDefined()
    expect(roundRec?.["wireManifest"]).toEqual({
      systemPromptSha256: expectedSha,
      systemPromptChars: sentPrompt.length,
      toolNames: ["read", "grep", "edit", "bash"],
      model: "psionic/zeratul",
      loraSha256: QWEN4_PQ4A_ULTRA_V69_LORA_SHA256,
      profileId: "balanced"
    })

    const atifPath = resolveAtifEventStreamPath(sessionsDir, writer.sessionId)
    expect(fs.existsSync(atifPath)).toBe(true)
    const atifLines = fs
      .readFileSync(atifPath, "utf8")
      .trim()
      .split("\n")
      .map((l) => JSON.parse(l) as Record<string, unknown>)
    const atifWireEvent = atifLines.find((ev) => {
      const e = ev["event"] as Record<string, unknown> | undefined
      const step = e?.["step"] as Record<string, unknown> | undefined
      const ext = step?.["extensions"] as Record<string, unknown> | undefined
      const pc = ext?.[ATIF_EXT_PSIONIC_CODE] as Record<string, unknown> | undefined
      return pc?.["wire_manifest"] !== undefined
    })
    expect(atifWireEvent).toBeDefined()
    const pcExt = (
      (
        (atifWireEvent!["event"] as Record<string, unknown>)["step"] as Record<string, unknown>
      )["extensions"] as Record<string, unknown>
    )[ATIF_EXT_PSIONIC_CODE] as Record<string, unknown>
    expect(pcExt["wire_manifest"]).toEqual({
      system_prompt_sha256: expectedSha,
      system_prompt_chars: sentPrompt.length,
      tool_names: ["read", "grep", "edit", "bash"],
      model: "psionic/zeratul",
      lora_sha256: QWEN4_PQ4A_ULTRA_V69_LORA_SHA256,
      profile_id: "balanced"
    })
  })

  it("broadcasts daytoday.updated on daemon EventFeed across Frugal / Balanced / Max-Speed pill switches", async () => {
    const homeDir = makeTempDir("oa-daytoday-sse-15162-")
    const received: Array<Record<string, unknown>> = []

    const eventFeed = await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const feed = yield* EventFeed
          return feed
        }).pipe(Effect.provide(makeEventFeedLayer()))
      )
    )
    const spyFeed = {
      ...eventFeed,
      publishSync: (ev: { readonly type: string; readonly data: Readonly<Record<string, unknown>> }) => {
        received.push({ type: ev.type, data: ev.data })
        return eventFeed.publishSync(ev as never)
      }
    }

    for (const profile of ["frugal", "balanced", "max-speed"] as const) {
      const res = await handleDaemonPluginRequest(
        new Request("http://127.0.0.1/api/plugins/daytoday", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ enabled: true, profile, budgetUsd: 25 })
        }),
        { homeDir, eventFeed: spyFeed }
      )
      expect(res?.status).toBe(200)
      const body = (await res!.json()) as { profile: string; artifactDigest: string | null }
      expect(body.profile).toBe(profile)
      expect(body.artifactDigest).toBeTruthy()
    }

    expect(received.filter((e) => e["type"] === "daytoday.updated")).toHaveLength(3)
    expect(
      received.map((e) => (e["data"] as Record<string, unknown>)["profile"])
    ).toEqual(["frugal", "balanced", "max-speed"])

    const slashRes = await handleDaemonCommandRequest(
      new Request("http://127.0.0.1/api/commands/dispatch", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ command: "/daytoday", args: "profile frugal" })
      }),
      { homeDir, eventFeed: spyFeed }
    )
    expect(slashRes?.status).toBe(200)
    expect(received.filter((e) => e["type"] === "daytoday.updated")).toHaveLength(4)
    expect((received[3]!["data"] as Record<string, unknown>)["profile"]).toBe("frugal")
  })

  it("prefers PQ4A v69 (ultra_v69best_55_45) over Octa-Soup v46 in resolveSharedQwen4Paths", () => {
    const homeDir = makeTempDir("oa-pq4a-v69-15162-")
    const modelDir = path.join(homeDir, ".openagents", "models", "qwen4-35b-a3b")
    const v46Path = path.join(modelDir, QWEN4_PQ4A_OCTASOUP_V46_LORA_REL_PATH)
    const v69Path = path.join(modelDir, QWEN4_PQ4A_ULTRA_V69_LORA_REL_PATH)
    fs.mkdirSync(path.dirname(v46Path), { recursive: true })
    fs.mkdirSync(path.dirname(v69Path), { recursive: true })
    fs.writeFileSync(v46Path, "v46-stub")
    fs.writeFileSync(v69Path, "v69-stub")

    const resolved = resolveSharedQwen4Paths({ homeDir })
    expect(resolved.pq4aLoraPresent).toBe(true)
    expect(resolved.pq4aLoraPath).toBe(v69Path)

    const v72Path = path.join(modelDir, QWEN4_PQ4A_V72_ORTH_A070_LORA_REL_PATH)
    fs.mkdirSync(path.dirname(v72Path), { recursive: true })
    fs.writeFileSync(v72Path, "v72-orth-a070-stub")
    const resolvedV72 = resolveSharedQwen4Paths({ homeDir })
    expect(resolvedV72.pq4aLoraPresent).toBe(true)
    expect(resolvedV72.pq4aLoraPath).toBe(v72Path)
  })
})
