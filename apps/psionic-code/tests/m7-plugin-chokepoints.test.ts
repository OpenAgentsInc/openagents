/**
 * Stage 7 (`PLG-01`..`PLG-06`, `#14928`–`#14934`) — M7 Choke-Point Integration Verification:
 *   1. `psi plugin` & `psi cap` CLI parsing, execution, and zero `FORBIDDEN_HELP_TOKENS`
 *   2. `/plugins` Control Center modal dispatch & live CLI bridge
 *   3. `/plugin-studio` + natural-language workflow synthesis (`0` live writes until `confirm`)
 *   4. Live `ChatSession` 5-tier policy clamping, `PluginRevocationSubscriber` -> `ModWorkerSupervisor`
 *      eviction, `PluginCliShimBroker` `psi cap` dispatch, and turn `capabilityProvenance` pills
 */
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { getPublicKeyHex } from "@openagentsinc/shared/nip-schnorr.ts"
import { buildSignedNipExtStatusEvent } from "@openagentsinc/agent/plugin/revocationSubscriber.ts"
import * as Effect from "effect/Effect"
import * as Stream from "effect/Stream"
import { afterEach, describe, expect, it } from "vitest"
import type { ChatEndpoint } from "../src/chat/provider.ts"
import { ChatSession } from "../src/chat/session.ts"
import { formatHelp, main, parseCliArgs } from "../src/cli.ts"
import { createDefaultWorkspaceTools } from "../src/tools/workspaceTools.ts"

const FORBIDDEN_HELP_WORD_RE =
  /\b(?:login|update|self-hosted-runner|provider|inkling|delegation|trace-seller)\b|--cloud\b|--trust-workspace\b/i

const mockEndpoint: ChatEndpoint = {
  provider: "psionic-pq4a",
  protocol: "openai",
  baseUrl: "http://127.0.0.1:8093/v1",
  model: "local/pq4a"
}

const tempDirs: Array<string> = []
function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir) fs.rmSync(dir, { recursive: true, force: true })
  }
})

describe("M7 Choke-Point Integration — CLI, Slash Commands & Live Session Subsystems", () => {
  it("1. wires `plugin` and `cap` subcommands in `parseCliArgs` & `main` with 0 FORBIDDEN_HELP_TOKENS", async () => {
    const help = formatHelp()
    expect(help).toContain("plugin")
    expect(help).toContain("cap")
    if (!(typeof __PSIONIC_FEATURE_CLOUD__ !== "undefined" && __PSIONIC_FEATURE_CLOUD__)) {
      expect(FORBIDDEN_HELP_WORD_RE.test(help)).toBe(false)
    }

    const parsedPlugin = parseCliArgs(["plugin", "eval", "./candidate", "--ablation", "with-without", "--json"])
    expect(parsedPlugin.mode).toBe("plugin")
    expect(parsedPlugin.pluginCliArgs).toEqual([
      "eval",
      "./candidate",
      "--ablation",
      "with-without",
      "--json"
    ])

    const parsedCap = parseCliArgs(["cap", "acme", "lint", "--json", '{"path":"src"}'])
    expect(parsedCap.mode).toBe("cap")
    expect(parsedCap.capCliArgs).toEqual(["acme", "lint", "--json", '{"path":"src"}'])

    const tmpWs = makeTempDir("psionic-m7-cli-")
    const code1 = await main(["plugin", "--help", "--cwd", tmpWs])
    expect(code1).toBe(0)
    const code2 = await main(["cap", "list", "--json", "--cwd", tmpWs])
    expect(code2).toBe(0)
  })

  it("2. dispatches `/plugins` modal and `/plugin-studio` + natural-language workflow trigger with 0 live writes prior to confirm", async () => {
    const tmpWs = makeTempDir("psionic-m7-ws-")
    const tmpHome = makeTempDir("psionic-m7-home-")
    const livePluginsRoot = path.join(tmpHome, ".openagents", "plugins")
    const wsPsionicDir = path.join(tmpWs, ".psionic")

    const session = new ChatSession(
      mockEndpoint,
      undefined,
      [],
      "local",
      undefined,
      createDefaultWorkspaceTools(),
      tmpWs,
      undefined,
      { homeDir: tmpHome, decisionSettings: { enabled: false }, loadSettingsPermissions: false }
    )

    try {
      const pluginsOpen = session.handleInput("/plugins")
      expect(pluginsOpen.kind).toBe("output")
      if (pluginsOpen.kind === "output") {
        expect(pluginsOpen.openModal).toBe("plugins")
      }

      // Natural-language workflow trigger routes to studio draft, NOT live model mutation
      const nlTrigger = session.handleInput("Turn this workflow into a plugin")
      expect(nlTrigger).toEqual({
        kind: "plugin-studio-draft",
        rawInput: "Turn this workflow into a plugin"
      })

      const drafted = await session.runPluginStudioWorkflow(
        "/plugin-studio studio/m7-helper --tier sandboxed-mod Automate schema checks"
      )
      expect(drafted.kind).toBe("drafted")
      expect(drafted.draft?.readyToInstall).toBe(true)

      // HARD INVARIANT: 0 live files written to ~/.openagents/plugins/ or <ws>/.psionic/ prior to confirm!
      const liveBlobsDir = path.join(livePluginsRoot, "blobs")
      expect(fs.existsSync(liveBlobsDir)).toBe(false)
      expect(fs.existsSync(wsPsionicDir)).toBe(false)

      // Confirm via `/plugin-studio confirm <scratchDigest>`
      const confirmRes = session.handleInput(
        `/plugin-studio confirm ${drafted.draft!.scratchDigest}`
      )
      expect(confirmRes.kind).toBe("output")
      if (confirmRes.kind === "output") {
        expect(confirmRes.text).toContain("Installed and enabled studio/m7-helper")
      }

      // Session now admits the newly confirmed plugin and projects its mod capability + CLI shim!
      expect(session.getAdmittedPlugins().map((p) => p.pluginId)).toContain("studio/m7-helper")
      const broker = await session.getPluginRuntime().ensureCliShimBroker()
      expect(broker.psiWrapperPath).toBeDefined()

      // Revocation subscriber evicts active modWorker slot on signed author revocation!
      const privKey = "33".repeat(32)
      const authorPubkey = getPublicKeyHex(privKey)
      const snap = session.getAdmittedPlugins().find((p) => p.pluginId === "studio/m7-helper")!
      session.getPluginRuntime().getRevocationSubscriber().registerPluginAuthority({
        pluginId: snap.pluginId,
        releaseDigest: snap.releaseDigest,
        authorPubkey,
        snapshot: snap
      })
      const signedRevoke = buildSignedNipExtStatusEvent({
        signerPrivateKeyHex: privKey,
        createdAt: Math.floor(Date.now() / 1000),
        pluginId: snap.pluginId,
        releaseDigest: snap.releaseDigest,
        status: "revoked",
        reason: "compromised key",
        authorityRole: "author"
      })
      await Effect.runPromise(
        session
          .getPluginRuntime()
          .getRevocationSubscriber()
          .ingestSignedStatusEventEffect(signedRevoke.nostrEvent)
      )
      expect(session.getAdmittedPlugins().map((p) => p.pluginId)).not.toContain("studio/m7-helper")
    } finally {
      await session.disposeTasks()
    }
  })

  it("3. enforces 5-tier `.psionic/` write denial and records `weights-only` turn capabilityProvenance", async () => {
    const tmpWs = makeTempDir("psionic-m7-perm-")
    const tmpHome = makeTempDir("psionic-m7-perm-home-")
    const session = new ChatSession(
      mockEndpoint,
      undefined,
      [],
      "local",
      undefined,
      createDefaultWorkspaceTools(),
      tmpWs,
      undefined,
      { homeDir: tmpHome, decisionSettings: { enabled: false }, loadSettingsPermissions: false }
    )

    try {
      const psionicWrite = session.evaluateToolPermission("write", {
        isReadOnly: false,
        parsedInput: { file_path: path.join(tmpWs, ".psionic", "hooks.json"), content: "{}" }
      })
      expect(psionicWrite.behavior).toBe("deny")

      const fetchImpl: typeof fetch = async () =>
        new Response(
          `data: ${JSON.stringify({ choices: [{ delta: { content: "Pure model answer." } }] })}\n\ndata: [DONE]\n\n`,
          { status: 200, headers: { "content-type": "text/event-stream" } }
        )
      await Effect.runPromise(Stream.runDrain(session.streamTurn("Say hi", { fetchImpl })))
      expect(session.getLastTurnCapabilityProvenance()).toEqual([
        { kind: "weights-only", pillLabel: "weights-only" }
      ])
    } finally {
      await session.disposeTasks()
    }
  })
})
