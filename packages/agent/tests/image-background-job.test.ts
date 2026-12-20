import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { afterEach, describe, expect, it } from "vitest"
import {
  createOpenAgentsEngineContext,
  type OpenAgentsEngineContext
} from "../src/engine/engineInternals.ts"
import { handleOpenCodeEvent } from "../src/engine/eventProjector.ts"
import type { OpenAgentsEngineEvent } from "../src/OpenAgentsEngine.ts"

const tempDirs: Array<string> = []
const makeTempDir = (): string => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "oa-agent-img-job-"))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

describe("OpenAgentsEngine jobKind='image' background-job tracking (#14911)", () => {
  it("projects deferred call_dynamic_tool(generate_image) lifecycle into running -> completed image background jobs", () => {
    const cwd = makeTempDir()
    const configDir = path.join(cwd, ".config")
    const events: Array<OpenAgentsEngineEvent> = []

    let ctx!: OpenAgentsEngineContext
    ctx = createOpenAgentsEngineContext(
      {
        cwd,
        configDir,
        databasePath: path.join(configDir, "test.db"),
        requireAuth: false
      },
      {
        start: () => Promise.reject(new Error("unused")),
        setAuthHeader: () => undefined,
        emit: (ev) => {
          events.push(ev)
        },
        resolveActiveProviderAndContext: () => ({
          providerID: "openagents",
          contextTokens: 128_000
        }),
        resolveConversationForSession: () => "conv_img_1",
        getTrackedTools: (sid) => {
          let m = ctx.trackedToolsBySession.get(sid)
          if (!m) {
            m = new Map()
            ctx.trackedToolsBySession.set(sid, m)
          }
          return m
        },
        beginActiveTurn: (sid) => {
          ctx.activeSessions.add(sid)
        },
        recordHttpTurnTelemetry: () => undefined,
        recordTurnDeltaTiming: () => undefined,
        finalizeTurnStats: () => undefined,
        markTurnInactive: () => undefined,
        resolveTurnDone: () => undefined,
        finishActiveTurn: () => undefined
      }
    )

    ctx.activeSessionId = "sess_img_1"
    ctx.activeConversationId = "conv_img_1"
    ctx.managedSessions.add("sess_img_1")
    ctx.sessionToConv.set("sess_img_1", "conv_img_1")

    handleOpenCodeEvent(ctx, {
      type: "session.tool.called",
      data: {
        id: "call_42",
        sessionID: "sess_img_1",
        name: "call_dynamic_tool",
        input: {
          toolName: "generate_image",
          arguments: {
            prompt: "darklit isometric server rack",
            output_path: "assets/rack.png",
            model: "google/imagen-4"
          }
        }
      }
    })

    const runningJob = ctx.backgroundJobs.get("img_call_42")
    expect(runningJob).toBeDefined()
    expect(runningJob?.kind).toBe("image")
    expect(runningJob?.status).toBe("running")
    expect(runningJob?.path).toBe("assets/rack.png")
    expect(runningJob?.model).toBe("google/imagen-4")

    handleOpenCodeEvent(ctx, {
      type: "session.tool.success",
      data: {
        id: "call_42",
        sessionID: "sess_img_1",
        content: [
          {
            type: "text",
            text: [
              "Generated 1 image with google/imagen-4.0-generate-001",
              "Cost: $0.04 USD · Remaining balance: $9.96 USD",
              "- assets/rack.png (image/png, 1024x1024, 182,400 bytes)"
            ].join("\n")
          }
        ]
      }
    })

    const completedJob = ctx.backgroundJobs.get("img_call_42")
    expect(completedJob?.kind).toBe("image")
    expect(completedJob?.status).toBe("completed")
    expect(completedJob?.path).toBe("assets/rack.png")
    expect(completedJob?.model).toBe("google/imagen-4.0-generate-001")
    expect(completedJob?.endedAtMs).not.toBeNull()

    const jobEvents = events.filter((e) => e.kind === "job_update")
    expect(jobEvents.length).toBe(2)
  })
})
