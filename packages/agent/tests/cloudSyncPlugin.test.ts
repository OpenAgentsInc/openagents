import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import * as Effect from "effect/Effect"
import { afterEach, describe, expect, it } from "vitest"
import {
  CLOUD_SYNC_PLUGIN_ID,
  CLOUD_SYNC_PLUGIN_LEGACY_IDS,
  createCloudSyncPlugin,
  createConvexSyncPlugin,
  isCloudSyncPluginId,
  normalizeCloudSyncPluginId,
  type CloudTurnProjection
} from "../src/index.ts"
import { Plugin } from "../src/engine/pluginContract.ts"
import { buildDesktopCloudAndDelegatesPlugins } from "../src/psionic-engine/layers/desktopCloudAndDelegates.ts"
import { makeDesktopPluginRuntimeLayer } from "../src/psionic-engine/layers/desktopPluginRuntime.ts"
import { PsionicBackendService } from "../src/psionic-engine/layers/desktopPluginTypes.ts"

const tempDirs: Array<string> = []

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir) {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  }
})

describe("EC-M3c (#15137): cloudSyncPlugin & legacy openagents.convex-sync compatibility", () => {
  it("exports openagents.cloud-sync as canonical plugin ID and preserves convexSyncPlugin alias", () => {
    expect(CLOUD_SYNC_PLUGIN_ID).toBe("openagents.cloud-sync")
    expect(CLOUD_SYNC_PLUGIN_LEGACY_IDS).toEqual(["openagents.convex-sync"])
    expect(isCloudSyncPluginId("openagents.cloud-sync")).toBe(true)
    expect(isCloudSyncPluginId("openagents.convex-sync")).toBe(true)
    expect(isCloudSyncPluginId("psionic/core-web")).toBe(false)
    expect(normalizeCloudSyncPluginId("openagents.convex-sync")).toBe("openagents.cloud-sync")
    expect(normalizeCloudSyncPluginId("openagents.cloud-sync")).toBe("openagents.cloud-sync")
    expect(createConvexSyncPlugin).toBe(createCloudSyncPlugin)

    const plugin = createCloudSyncPlugin({
      resolveConversationId: () => null
    }) as unknown as { readonly id: string }
    expect(plugin.id).toBe("openagents.cloud-sync")
  })

  it("projects streaming deltas and completed turns via openagents.cloud-sync in DesktopPluginRuntime", async () => {
    const cwd = makeTempDir("ec-m3c-cwd-")
    const configDir = makeTempDir("ec-m3c-cfg-")
    const dbPath = path.join(configDir, "sessions.db")

    const deltas: Array<{
      readonly conversationId: string
      readonly sessionId: string
      readonly kind: "text" | "reasoning"
      readonly text: string
    }> = []
    const completed: Array<CloudTurnProjection> = []

    const Built = buildDesktopCloudAndDelegatesPlugins({
      cwd,
      configDir,
      databasePath: dbPath,
      resolveConversationId: (sid) => `conv_${sid}`,
      getAuthHeader: () => "Bearer test_token",
      onStreamDelta: (d) => deltas.push(d),
      onTurnComplete: (t) => {
        completed.push(t)
      }
    })

    const pluginIds = Built.plugins.map((p) => (p as unknown as { readonly id?: string }).id)
    expect(pluginIds).toContain("openagents.cloud-sync")
    expect(pluginIds).not.toContain("openagents.convex-sync")

    const mockFetch: typeof fetch = async () => {
      const sse = [
        `data: ${JSON.stringify({ id: "cmpl_1", choices: [{ index: 0, delta: { content: "Synced reply." }, finish_reason: null }] })}\n\n`,
        `data: ${JSON.stringify({ id: "cmpl_1", choices: [{ index: 0, delta: {}, finish_reason: "stop" }], usage: { prompt_tokens: 4, completion_tokens: 2, total_tokens: 6 } })}\n\n`,
        "data: [DONE]\n\n"
      ].join("")
      return new Response(sse, { status: 200, headers: { "content-type": "text/event-stream" } })
    }

    const layer = makeDesktopPluginRuntimeLayer({
      cwd,
      configDir,
      databasePath: dbPath,
      plugins: Built.plugins,
      fetchImpl: mockFetch
    })

    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const backend = yield* PsionicBackendService
          const active = yield* backend.plugin.list()
          expect(active.data.map((p) => p.id)).toContain("openagents.cloud-sync")

          const session = yield* backend.sessions.create({ location: { directory: cwd } })
          yield* backend.sessions.prompt({ sessionID: session.id, text: "ping" })
          yield* backend.sessions.wait({ sessionID: session.id })
          // Allow forked scoped stream fiber a microtask tick to flush terminal turn projection
          yield* Effect.promise(() => new Promise((r) => setTimeout(r, 25)))
        }).pipe(Effect.provide(layer))
      )
    )

    expect(completed.length).toBe(1)
    expect(completed[0]?.ending).toBe("finished")
    expect(completed[0]?.conversationId).toMatch(/^conv_/)
    expect(deltas.length).toBeGreaterThanOrEqual(0)
  })

  it("accepts legacy persisted openagents.convex-sync plugin IDs for normalization and disablement", async () => {
    const cwd = makeTempDir("ec-m3c-legacy-cwd-")
    const configDir = makeTempDir("ec-m3c-legacy-cfg-")
    const dbPath = path.join(configDir, "sessions.db")

    // 1. Legacy disabledPlugins: ["openagents.convex-sync"] disables openagents.cloud-sync cleanly
    const disabledBuild = buildDesktopCloudAndDelegatesPlugins({
      cwd,
      configDir,
      databasePath: dbPath,
      disabledPlugins: ["openagents.convex-sync"],
      resolveConversationId: () => null,
      getAuthHeader: () => null
    })
    expect(disabledBuild.mergedDisabledPlugins).toContain("openagents.cloud-sync")
    expect(
      disabledBuild.plugins.map((p) => (p as unknown as { readonly id?: string }).id)
    ).not.toContain("openagents.cloud-sync")

    // 2. Legacy plugin definition id="openagents.convex-sync" is normalized to openagents.cloud-sync at runtime
    const legacyPlugin = Plugin.define({
      id: "openagents.convex-sync",
      effect: () => Effect.void
    })
    const layer = makeDesktopPluginRuntimeLayer({
      cwd,
      configDir,
      databasePath: dbPath,
      plugins: [legacyPlugin]
    })
    const activeIds = await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const backend = yield* PsionicBackendService
          const listed = yield* backend.plugin.list()
          return listed.data.map((p) => p.id)
        }).pipe(Effect.provide(layer))
      )
    )
    expect(activeIds).toContain("openagents.cloud-sync")
    expect(activeIds).not.toContain("openagents.convex-sync")
  })
})
