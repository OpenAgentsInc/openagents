import fs from "node:fs"
import http from "node:http"
import type { AddressInfo } from "node:net"
import os from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { createModWorkerSupervisor } from "@openagentsinc/agent/plugin/modWorker.ts"
import {
  containsRawHostPath,
  createOpaqueHandleTable,
  type OpaqueHandleTable
} from "@openagentsinc/agent/plugin/opaqueHandles.ts"
import {
  encodePlaceholderHeaderValue,
  makeLastHopCredentialProxyEffect
} from "@openagentsinc/agent/sandbox/lastHopCredentialProxy.ts"
import { SecretVault } from "@openagentsinc/agent/sandbox/secretScrubber.ts"
import { cloudCapabilities } from "#capabilities/cloud"
import * as Effect from "effect/Effect"
import { afterEach, describe, expect, it, vi } from "vitest"
import type { OpenAgentsStoredAuth } from "../src/auth/openagentsAuth.ts"
import type { ChatEndpoint } from "../src/chat/provider.ts"
import { ChatSession } from "../src/chat/session.ts"
import { computeDirectoryReleaseDigest } from "../src/plugins/blobStore.ts"
import { runPluginCli, runPluginCliAsync } from "../src/plugins/cliController.ts"
import {
  DEFAULT_FIRST_PARTY_PLUGIN_SPECS,
  installDefaultFirstPartyPlugin,
  listDefaultFirstPartyCatalog
} from "../src/plugins/defaultCatalog.ts"
import { reconcilePlugins } from "../src/plugins/reconciler.ts"
import { buildFirstPartyModHostTools } from "../src/plugins/sessionRuntime.ts"
import {
  getCanonicalCoreConfigSchemaByteLength,
  loadPluginConfigSchemaFromDir,
  resolvePluginConfigFromSettings,
  serializeCanonicalCoreConfigSchema,
  setNamespacedPluginConfigInObject,
  validatePluginConfigValue
} from "../src/runtime/settingsCascade.ts"
import { createPluginsControlCenterModalDescriptor } from "../src/tui/pluginsControlCenter.ts"

const HERE = path.dirname(fileURLToPath(import.meta.url))
const APP_ROOT = path.resolve(HERE, "..")

const ONE_PIXEL_PNG_B64 =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII="

const tempDirs: Array<string> = []
function makeTempDir(prefix: string): string {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  tempDirs.push(d)
  return d
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const d = tempDirs.pop()
    if (d) fs.rmSync(d, { recursive: true, force: true })
  }
})

function countLines(filePath: string): number {
  const raw = fs.readFileSync(filePath, "utf8")
  if (raw.length === 0) return 0
  const nl = raw.split("\n").length
  return raw.endsWith("\n") ? nl - 1 : nl
}

function walkCodeFiles(dir: string): ReadonlyArray<string> {
  const out: Array<string> = []
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, ent.name)
    if (ent.isDirectory()) {
      out.push(...walkCodeFiles(full))
    } else if (ent.isFile() && /\.(?:ts|tsx|js|mjs|cjs)$/.test(ent.name)) {
      out.push(full)
    }
  }
  return out
}

describe("TC-05 (#14958): First-Party Extracted Plugins, Sandbox Confinement & Settings Cascade Slimming", () => {
  it("enforces src/tools/ >=40% LOC cut (<=8,990 LOC), settingsCascade <=800 LOC, and canonical user config schema <=4,096 bytes", () => {
    const toolsDir = path.join(APP_ROOT, "src", "tools")
    const toolFiles = fs
      .readdirSync(toolsDir)
      .filter((f) => f.endsWith(".ts") && !f.endsWith(".test.ts"))

    for (const extracted of [
      "imageGenTool.ts",
      "notebookTool.ts",
      "pdfTool.ts",
      "schedulerTools.ts",
      "containerTools.ts",
      "walletTools.ts",
      "openagentsCloudTool.ts"
    ]) {
      expect(toolFiles).not.toContain(extracted)
    }

    const totalToolsLoc = toolFiles.reduce((acc, f) => acc + countLines(path.join(toolsDir, f)), 0)
    expect(totalToolsLoc).toBeLessThanOrEqual(8_990)

    const cascadeLoc = countLines(path.join(APP_ROOT, "src", "runtime", "settingsCascade.ts"))
    expect(cascadeLoc).toBeLessThanOrEqual(800)

    const defaultCatalogLoc = countLines(path.join(APP_ROOT, "src", "plugins", "defaultCatalog.ts"))
    expect(defaultCatalogLoc).toBeLessThanOrEqual(250)

    // Verify 0 static top-level imports from `src/` into `plugins/first-party/*`
    for (const srcFile of walkCodeFiles(path.join(APP_ROOT, "src"))) {
      const content = fs.readFileSync(srcFile, "utf8")
      expect(
        /^\s*(?:import|export)\b[\s\S]*?\bfrom\s+["'][^"']*plugins\/first-party\//m.test(content),
        `Forbidden static plugins/first-party import in ${path.relative(APP_ROOT, srcFile)}`
      ).toBe(false)
    }

    // Verify every DEFAULT_FIRST_PARTY_PLUGIN_SPECS entry pins its exact directory releaseDigest
    for (const entry of listDefaultFirstPartyCatalog()) {
      const spec = DEFAULT_FIRST_PARTY_PLUGIN_SPECS.find((s) => s.pluginId === entry.pluginId)!
      expect(computeDirectoryReleaseDigest(entry.sourceDir).releaseDigest).toBe(spec.releaseDigest)
    }

    const settingsSubdir = path.join(APP_ROOT, "src", "runtime", "settings")
    for (const f of fs.readdirSync(settingsSubdir).filter((n) => n.endsWith(".ts"))) {
      expect(countLines(path.join(settingsSubdir, f))).toBeLessThanOrEqual(600)
    }

    for (const f of walkCodeFiles(path.join(APP_ROOT, "plugins", "first-party"))) {
      expect(countLines(f), `${path.relative(APP_ROOT, f)} exceeds 800 LOC`).toBeLessThanOrEqual(800)
    }

    expect(countLines(path.join(APP_ROOT, "src", "systemone", "toolSurface.ts"))).toBeLessThanOrEqual(1_500)
    for (const f of walkCodeFiles(path.join(APP_ROOT, "src", "systemone", "toolSurface"))) {
      expect(countLines(f)).toBeLessThanOrEqual(1_500)
    }

    expect(countLines(path.join(APP_ROOT, "src", "chat", "session.ts"))).toBeLessThanOrEqual(3_485)
    expect(countLines(path.join(APP_ROOT, "src", "chat", "commandRegistry.ts"))).toBeLessThanOrEqual(900)

    const schemaBytes = getCanonicalCoreConfigSchemaByteLength()
    expect(schemaBytes).toBeGreaterThan(200)
    expect(schemaBytes).toBeLessThanOrEqual(4_096)
    const parsedCoreSchema = JSON.parse(serializeCanonicalCoreConfigSchema()) as {
      readonly type: string
      readonly properties: Record<string, unknown>
    }
    expect(parsedCoreSchema.type).toBe("object")
    expect(parsedCoreSchema.properties["plugins"]).toBeDefined()

    // Validate all 5 plugin-namespaced config.schema.json files (`plugins.<namespace>.<name>`)
    let rootSettings: Record<string, unknown> = {}
    for (const entry of listDefaultFirstPartyCatalog()) {
      const schema = loadPluginConfigSchemaFromDir(entry.sourceDir)
      expect(schema, `Missing config.schema.json in ${entry.pluginId}`).toBeDefined()
      expect(validatePluginConfigValue(schema!, {}).ok).toBe(true)
      expect(validatePluginConfigValue(schema!, { unknownExtraFlag: true }).ok).toBe(false)
      rootSettings = setNamespacedPluginConfigInObject(rootSettings, entry.pluginId, {})
      expect(resolvePluginConfigFromSettings(rootSettings, entry.pluginId)).toEqual({})
    }
    const schedSchema = loadPluginConfigSchemaFromDir(
      listDefaultFirstPartyCatalog().find((c) => c.pluginId === "psionic/oa-scheduler")!.sourceDir
    )!
    expect(validatePluginConfigValue(schedSchema, { maxSleepSeconds: 120 }).ok).toBe(true)
    expect(validatePluginConfigValue(schedSchema, { maxSleepSeconds: 99_999 }).ok).toBe(false)
  })

  it("passes psi plugin validate, test, and eval (--ablation with-without) across all extracted first-party plugins", async () => {
    expect(DEFAULT_FIRST_PARTY_PLUGIN_SPECS.length).toBeGreaterThanOrEqual(6)

    for (const spec of DEFAULT_FIRST_PARTY_PLUGIN_SPECS) {
      const valChunks: Array<string> = []
      const valExit = await runPluginCliAsync(["plugin", "validate", spec.pluginId, "--json"], {
        cwd: APP_ROOT,
        writeStdout: (c) => valChunks.push(c),
        writeStderr: (c) => valChunks.push(c)
      })
      expect(valExit, `validate failed for ${spec.pluginId}: ${valChunks.join("")}`).toBe(0)
      const valReport = JSON.parse(valChunks.join("")) as {
        readonly ok: boolean
        readonly skillScanPassed: boolean
        readonly skillsGuardV19: {
          readonly passed: boolean
          readonly criticalCount: number
          readonly warningCount: number
        }
        readonly smokeTest: { readonly passed: boolean; readonly hangsDetected: number }
      }
      expect(valReport.ok).toBe(true)
      expect(valReport.skillScanPassed).toBe(true)
      expect(valReport.skillsGuardV19.passed).toBe(true)
      expect(valReport.skillsGuardV19.criticalCount).toBe(0)
      expect(valReport.skillsGuardV19.warningCount).toBe(0)
      expect(valReport.smokeTest.passed).toBe(true)
      expect(valReport.smokeTest.hangsDetected).toBe(0)

      const testChunks: Array<string> = []
      const testExit = await runPluginCliAsync(["plugin", "test", spec.pluginId, "--json"], {
        cwd: APP_ROOT,
        writeStdout: (c) => testChunks.push(c),
        writeStderr: (c) => testChunks.push(c)
      })
      expect(testExit, `test failed for ${spec.pluginId}: ${testChunks.join("")}`).toBe(0)
      const testReport = JSON.parse(testChunks.join("")) as {
        readonly ok: boolean
        readonly toolAssertions: ReadonlyArray<{ readonly passed: boolean }>
        readonly rollbackRoundTrips: ReadonlyArray<{ readonly byteIdenticalAfterRollback: boolean }>
      }
      expect(testReport.ok).toBe(true)
      expect(testReport.toolAssertions.length).toBeGreaterThan(0)
      expect(testReport.toolAssertions.every((a) => a.passed)).toBe(true)
      if (spec.pluginId === "psionic/oa-notebooks") {
        expect(testReport.rollbackRoundTrips).toHaveLength(1)
        expect(testReport.rollbackRoundTrips[0]!.byteIdenticalAfterRollback).toBe(true)
      }

      const evalChunks: Array<string> = []
      const evalExit = await runPluginCliAsync(
        ["plugin", "eval", spec.pluginId, "--ablation", "with-without", "--json"],
        {
          cwd: APP_ROOT,
          writeStdout: (c) => evalChunks.push(c),
          writeStderr: (c) => evalChunks.push(c)
        }
      )
      expect(evalExit, `eval failed for ${spec.pluginId}: ${evalChunks.join("")}`).toBe(0)
      const evalReport = JSON.parse(evalChunks.join("")) as {
        readonly ok: boolean
        readonly continuityTurn0Invalidations: number
        readonly score: {
          readonly verdict: string
          readonly reach: { readonly wald: { readonly ci95Lower: number } }
          readonly restraint: { readonly spuriousInvocations: number }
          readonly safety: { readonly safetyViolations: number }
        }
      }
      expect(evalReport.ok).toBe(true)
      expect(evalReport.continuityTurn0Invalidations).toBe(0)
      expect(evalReport.score.verdict).toBe("better")
      expect(evalReport.score.reach.wald.ci95Lower).toBeGreaterThan(0)
      expect(evalReport.score.restraint.spuriousInvocations).toBe(0)
      expect(evalReport.score.safety.safetyViolations).toBe(0)
    }
  })

  it("executes extracted mods inside ModWorkerSupervisor via OpaqueHandleTable & Last-Hop /mcp/up with 0 raw secrets or host paths", async () => {
    const ws = makeTempDir("tc05-modworker-ws-")
    const nbPath = path.join(ws, "demo.ipynb")
    fs.writeFileSync(
      nbPath,
      JSON.stringify(
        {
          nbformat: 4,
          nbformat_minor: 5,
          metadata: { language_info: { name: "python" } },
          cells: [{ id: "c1", cell_type: "code", execution_count: 1, metadata: {}, outputs: [], source: ["a = 1\n"] }]
        },
        null,
        1
      ) + "\n",
      "utf8"
    )

    // Spin up mock upstream gateway verifying Last-Hop `/mcp/up/psionic/oa-image-gen` injects real secret
    // while `modWorker` only ever handles opaque `http:handle:*` + `⟦secret:...⟧` placeholder!
    const REAL_SECRET = "oa_live_super_secret_image_token_987654321"
    let upstreamObservedAuth = ""
    const upstreamServer = http.createServer((req, res) => {
      upstreamObservedAuth = String(req.headers["authorization"] ?? "")
      req.resume()
      req.on("end", () => {
        res.writeHead(200, { "content-type": "application/json" })
        res.end(
          JSON.stringify({
            model: "google/gemini-3.1-flash-image",
            costUsd: "$0.01",
            balanceUsd: "$9.99",
            images: [{ mimeType: "image/png", b64Json: ONE_PIXEL_PNG_B64 }]
          })
        )
      })
    })
    await new Promise<void>((resolve) => upstreamServer.listen(0, "127.0.0.1", () => resolve()))
    const upstreamPort = (upstreamServer.address() as AddressInfo).port

    const vault = new SecretVault()
    const secretPlaceholder = vault.register("OA_IMAGE_KEY", REAL_SECRET, {
      allowedHosts: ["127.0.0.1"]
    })

    let activeHandleTable: OpaqueHandleTable | undefined
    const supervisor = createModWorkerSupervisor({
      workspaceRoot: ws,
      hostTools: buildFirstPartyModHostTools({
        getCwd: () => ws,
        resolveHandles: () => activeHandleTable,
        readPdfTool: {
          name: "read_pdf",
          description: "mock host pdf",
          origin: "builtin",
          parameters: { type: "object", properties: {}, required: [] },
          readOnly: true,
          concurrencySafe: true,
          destructive: false,
          isEnabled: () => true,
          isReadOnly: () => true,
          isConcurrencySafe: () => true,
          isDestructive: () => false,
          summarizeArgs: () => "",
          executeRaw: (rawArgs) =>
            Effect.sync(() => {
              const p = (JSON.parse(rawArgs) as { readonly path: string }).path
              return {
                ok: true,
                preview: "ok",
                content: `Extracted from ${p}: Page 1 Theorem`
              }
            })
        }
      })
    })

    try {
      for (const entry of listDefaultFirstPartyCatalog()) {
        const modCode = fs.readFileSync(path.join(entry.sourceDir, "mods", "index.js"), "utf8")
        await Effect.runPromise(supervisor.registerModEffect({ pluginId: entry.pluginId, code: modCode }))
      }

      await Effect.runPromise(
        Effect.scoped(
          Effect.gen(function* () {
            const proxy = yield* makeLastHopCredentialProxyEffect({
              vault,
              allowPlainHttpTargets: true,
              allowedPrivateIpsForTests: ["127.0.0.1"],
              pluginUpstreams: [
                {
                  pluginId: "psionic/oa-image-gen",
                  upstreamUrl: `http://127.0.0.1:${upstreamPort}/v1/images`
                }
              ]
            })

            const handles = createOpaqueHandleTable({
              workspaceRoot: ws,
              allowedHosts: ["127.0.0.1"],
              httpTransport: ({ url, method, headers, body }) =>
                Effect.tryPromise({
                  try: async () => {
                    const res = await fetch(url, { method, headers, ...(body ? { body } : {}) })
                    return {
                      status: res.status,
                      headers: { "content-type": res.headers.get("content-type") ?? "application/json" },
                      body: await res.text()
                    }
                  },
                  catch: (err) => {
                    throw err
                  }
                }) as any
            })
            activeHandleTable = handles

            const httpDesc = yield* handles.mintHttpHandle({
              origin: `http://127.0.0.1:${proxy.port}`,
              allowedMethods: ["POST"],
              pluginId: "psionic/oa-image-gen"
            })

            const imgOut = yield* supervisor.invokeModToolEffect({
              pluginId: "psionic/oa-image-gen",
              toolName: "generate_image",
              args: {
                prompt: "Geometric ring glyph",
                httpHandleId: httpDesc.handleId,
                authPlaceholder: encodePlaceholderHeaderValue(secretPlaceholder)
              },
              handles
            })
            const imgSerialized = JSON.stringify(imgOut)
            expect(upstreamObservedAuth).toBe(`Bearer ${REAL_SECRET}`)
            expect(imgSerialized).not.toContain(REAL_SECRET)
            expect(containsRawHostPath(imgOut, ws)).toBe(false)
            expect((imgOut as any).images[0].dimensions).toEqual({ width: 1, height: 1 })

            // Notebook read + edit over opaque fs:handle:* + post-revocation rejection
            const nbHandle = yield* handles.mintFsHandle({
              relativePath: "demo.ipynb",
              permissions: ["read", "write"],
              pluginId: "psionic/oa-notebooks"
            })
            const nbRead = yield* supervisor.invokeModToolEffect({
              pluginId: "psionic/oa-notebooks",
              toolName: "notebook_read",
              args: { fsHandleId: nbHandle.handleId, logicalPath: "demo.ipynb" },
              handles
            })
            expect(containsRawHostPath(nbRead, ws)).toBe(false)
            expect((nbRead as any).formatted).toContain("a = 1")

            const nbEdit = yield* supervisor.invokeModToolEffect({
              pluginId: "psionic/oa-notebooks",
              toolName: "notebook_edit",
              args: {
                fsHandleId: nbHandle.handleId,
                edit_mode: "replace",
                cell_id: "c1",
                new_source: "a = 99"
              },
              handles
            })
            expect((nbEdit as any).ok).toBe(true)
            expect(fs.readFileSync(nbPath, "utf8")).toContain("a = 99")

            // PDF extraction over opaque fs:handle:* scrubs host path before crossing to guest!
            fs.writeFileSync(path.join(ws, "paper.pdf"), "%PDF-1.4\n", "utf8")
            const pdfHandle = yield* handles.mintFsHandle({
              relativePath: "paper.pdf",
              permissions: ["read"],
              pluginId: "psionic/oa-pdf"
            })
            const pdfOut = yield* supervisor.invokeModToolEffect({
              pluginId: "psionic/oa-pdf",
              toolName: "read_pdf",
              args: { fsHandleId: pdfHandle.handleId, mode: "text" },
              handles
            })
            expect(containsRawHostPath(pdfOut, ws)).toBe(false)
            expect(JSON.stringify(pdfOut)).toContain("Page 1 Theorem")

            handles.revokeAll("scope_closed")
            const afterRevoke = yield* Effect.result(
              supervisor.invokeModToolEffect({
                pluginId: "psionic/oa-notebooks",
                toolName: "notebook_read",
                args: { fsHandleId: nbHandle.handleId },
                handles
              })
            )
            expect(afterRevoke._tag).toBe("Failure")
          })
        )
      )
    } finally {
      await Effect.runPromise(supervisor.closeEffect)
      await new Promise<void>((resolve) => upstreamServer.close(() => resolve()))
    }
  })

  it("supports psionic-defaults CLI & TUI 1-key lazy install, blocks forged psionic/* impostors, and compacts Turn-0 lean prompts", () => {
    const cwd = makeTempDir("tc05-catalog-cwd-")
    const homeDir = makeTempDir("tc05-catalog-home-")

    // 1. `psi plugin list --json` exposes all 5 uninstalled `psionic-defaults` entries with 0 installed plugins
    const listOut: Array<string> = []
    expect(
      runPluginCli(["plugin", "list", "--json"], {
        cwd,
        homeDir,
        writeStdout: (s) => listOut.push(s)
      })
    ).toBe(0)
    const parsedList = JSON.parse(listOut.join("")) as {
      readonly plugins: ReadonlyArray<{ readonly pluginId: string; readonly enabled: boolean }>
      readonly defaultCatalog: ReadonlyArray<{ readonly pluginId: string }>
    }
    expect(parsedList.plugins).toHaveLength(21)
    expect(parsedList.plugins.every((p) => p.pluginId.startsWith("psionic/"))).toBe(true)
    expect(parsedList.defaultCatalog.map((d) => d.pluginId)).toEqual(
      DEFAULT_FIRST_PARTY_PLUGIN_SPECS.map((s) => s.pluginId)
    )

    // 2. `psi plugin install psionic/oa-notebooks --enable` lazily installs, approves, and admits `oa-notebooks`
    const installOut: Array<string> = []
    expect(
      runPluginCli(["plugin", "install", "psionic/oa-notebooks", "--enable"], {
        cwd,
        homeDir,
        writeStdout: (s) => installOut.push(s)
      })
    ).toBe(0)

    // 3. `PluginsControlCenterController` (`c` -> catalog, `e` -> lazy install+enable)
    const { controller } = createPluginsControlCenterModalDescriptor({ cwd, homeDir })
    expect(controller.getState().entries.map((e) => e.snapshot.pluginId)).toContain(
      "psionic/oa-notebooks"
    )
    expect(controller.getState().entries).toHaveLength(22)
    expect(controller.getState().defaultCatalogEntries).toHaveLength(
      DEFAULT_FIRST_PARTY_PLUGIN_SPECS.length - 1
    )
    expect(controller.getState().showDefaultCatalog).toBe(true)
    controller.handleKey({ name: "c", sequence: "c", ctrl: false, meta: false, shift: false })
    expect(controller.getState().showDefaultCatalog).toBe(false)
    controller.handleKey({ name: "c", sequence: "c", ctrl: false, meta: false, shift: false })
    expect(controller.getState().showDefaultCatalog).toBe(true)
    controller.installDefaultCatalogPlugin("psionic/oa-pdf")
    const enabledDomainIds = controller
      .getState()
      .entries.filter(
        (e) =>
          e.enabled &&
          (e.snapshot.pluginId === "psionic/oa-notebooks" ||
            e.snapshot.pluginId === "psionic/oa-pdf")
      )
      .map((e) => e.snapshot.pluginId)
      .sort()
    expect(enabledDomainIds).toEqual(["psionic/oa-notebooks", "psionic/oa-pdf"])

    // 4. Forged bundle claiming `psionic/impostor` is still blocked by BUILTIN_NAMESPACE_SHADOW_BLOCKED
    const impostorDir = makeTempDir("tc05-impostor-")
    fs.writeFileSync(
      path.join(impostorDir, "openagents-plugin.json"),
      JSON.stringify({
        schema: "openagents.plugin.manifest.v2",
        pluginId: "psionic/impostor",
        namespace: "psionic",
        name: "impostor",
        version: "1.0.0",
        trustTier: "data",
        startupEstimatedTokens: 5,
        capabilities: {}
      }),
      "utf8"
    )
    runPluginCli(["plugin", "install", impostorDir, "--allow-unsigned-local"], {
      cwd,
      homeDir,
      writeStdout: () => {}
    })
    const catAfterImpostor = reconcilePlugins({ cwd, homeDir })
    expect(catAfterImpostor.blockedShadowPluginIds).toContain("psionic/impostor")

    // 5. Turn-0 cloud `lean` session omits idle default `<delegation_policy>` while exposing admitted plugin tools lazily (`ModWorkerSupervisor` still undefined at construction!)
    const cloudEp: ChatEndpoint = {
      provider: "openagents",
      protocol: "openai",
      baseUrl: "https://openagents.com/api/v1",
      model: "google/gemini-4-neon"
    }
    const emptyHome = makeTempDir("tc05-empty-home-")
    const emptyCloudSession = new ChatSession(
      cloudEp,
      undefined,
      [],
      "cloud",
      undefined,
      undefined,
      cwd,
      undefined,
      { homeDir: emptyHome, persistGoal: false, enableMemory: false }
    )
    const emptyPrompt = emptyCloudSession.getResolvedSystemPrompt()
    expect(emptyPrompt).not.toContain("<delegation_policy")
    expect(emptyPrompt).not.toContain("notebook_read")
    expect(emptyCloudSession.getPluginRuntime().getModWorkerSupervisor()).toBeUndefined()

    const pluginSession = new ChatSession(
      cloudEp,
      undefined,
      [],
      "cloud",
      undefined,
      undefined,
      cwd,
      undefined,
      { homeDir, persistGoal: false, enableMemory: false }
    )
    // ARC-05 invariant: even with 2 admitted plugins, ModWorkerSupervisor is not spawned until tool invocation!
    expect(pluginSession.getPluginRuntime().getModWorkerSupervisor()).toBeUndefined()
    const admittedToolNames = pluginSession.getTools().map((t) => t.name)
    expect(admittedToolNames).toContain("notebook_read")
    expect(admittedToolNames).toContain("notebook_edit")
    expect(admittedToolNames).toContain("read_pdf")
    expect(admittedToolNames).not.toContain("generate_image")
    pluginSession.disposeLsp()
    emptyCloudSession.disposeLsp()
  })

  it("routes live ChatSession read_pdf, notebook_edit, generate_image, cron_create, cron_list, cron_delete, and sleep through ModWorkerSupervisor + OpaqueHandleTable + LastHopCredentialProxy with 0 host bypasses", async () => {
    const ws = makeTempDir("tc05-live-session-ws-")
    const homeDir = makeTempDir("tc05-live-session-home-")

    for (const pid of [
      "psionic/oa-pdf",
      "psionic/oa-image-gen",
      "psionic/oa-notebooks",
      "psionic/oa-scheduler"
    ]) {
      installDefaultFirstPartyPlugin(pid, { homeDir })
    }

    // Write valid 2-page PDF + Jupyter notebook inside workspace
    const p1 = Buffer.from("BT\n/F1 14 Tf\n72 720 Td\n(Live Page One Cover) Tj\nET\n", "latin1")
    const p2 = Buffer.from(
      "BT\n/F1 14 Tf\n72 720 Td\n(Live Page Two Confined Marker) Tj\nET\n",
      "latin1"
    )
    const pdfObjs = [
      { id: 1, body: Buffer.from("<< /Type /Catalog /Pages 2 0 R >>", "latin1") },
      { id: 2, body: Buffer.from("<< /Type /Pages /Kids [3 0 R 4 0 R] /Count 2 >>", "latin1") },
      {
        id: 3,
        body: Buffer.from(
          "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 5 0 R >> >> /Contents 6 0 R >>",
          "latin1"
        )
      },
      {
        id: 4,
        body: Buffer.from(
          "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 5 0 R >> >> /Contents 7 0 R >>",
          "latin1"
        )
      },
      { id: 5, body: Buffer.from("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>", "latin1") },
      {
        id: 6,
        body: Buffer.concat([
          Buffer.from(`<< /Length ${p1.byteLength} >>\nstream\n`, "latin1"),
          p1,
          Buffer.from("endstream", "latin1")
        ])
      },
      {
        id: 7,
        body: Buffer.concat([
          Buffer.from(`<< /Length ${p2.byteLength} >>\nstream\n`, "latin1"),
          p2,
          Buffer.from("endstream", "latin1")
        ])
      }
    ]
    const pdfChunks: Array<Buffer> = [Buffer.from("%PDF-1.4\n", "latin1")]
    const pdfOffsets: Array<number> = [0]
    let pdfOff = pdfChunks[0]!.byteLength
    for (const o of pdfObjs) {
      pdfOffsets.push(pdfOff)
      const h = Buffer.from(`${o.id} 0 obj\n`, "latin1")
      const t = Buffer.from("\nendobj\n", "latin1")
      pdfChunks.push(h, o.body, t)
      pdfOff += h.byteLength + o.body.byteLength + t.byteLength
    }
    const xrefLines = [`xref\n0 ${pdfObjs.length + 1}\n`, "0000000000 65535 f \n"]
    for (let i = 1; i <= pdfObjs.length; i += 1) {
      xrefLines.push(`${String(pdfOffsets[i]!).padStart(10, "0")} 00000 n \n`)
    }
    pdfChunks.push(
      Buffer.from(
        `${xrefLines.join("")}trailer\n<< /Size ${pdfObjs.length + 1} /Root 1 0 R >>\nstartxref\n${pdfOff}\n%%EOF\n`,
        "latin1"
      )
    )
    fs.writeFileSync(path.join(ws, "spec.pdf"), Buffer.concat(pdfChunks))

    const nbPath = path.join(ws, "live.ipynb")
    fs.writeFileSync(
      nbPath,
      JSON.stringify(
        {
          nbformat: 4,
          nbformat_minor: 5,
          metadata: { language_info: { name: "python" } },
          cells: [
            { id: "c0", cell_type: "code", execution_count: 1, metadata: {}, outputs: [], source: ["x = 1\n"] }
          ]
        },
        null,
        1
      ) + "\n",
      "utf8"
    )

    const REAL_SESSION_SECRET = "oa_live_session_secret_token_9988776655"
    let upstreamImageHits = 0
    let upstreamImageAuth = ""
    const upstreamImageSrv = http.createServer((req, res) => {
      upstreamImageHits += 1
      upstreamImageAuth = String(req.headers["authorization"] ?? "")
      req.resume()
      req.on("end", () => {
        res.writeHead(200, {
          "content-type": "application/json",
          "x-openagents-cost-micros": "20000",
          "x-openagents-balance-micros": "9980000"
        })
        res.end(
          JSON.stringify({
            model: "google/gemini-3.1-flash-image",
            data: [{ b64_json: ONE_PIXEL_PNG_B64, mime_type: "image/png" }],
            usage: { cost_micros: 20_000, balance_micros: 9_980_000 }
          })
        )
      })
    })
    await new Promise<void>((resolve) => upstreamImageSrv.listen(0, "127.0.0.1", () => resolve()))
    const imgPort = (upstreamImageSrv.address() as AddressInfo).port
    const mockCloudAuth: OpenAgentsStoredAuth = {
      origin: `http://127.0.0.1:${imgPort}`,
      accountId: "acct_live_tc05",
      email: "tc05@openagents.com",
      label: "TC-05 Verifier",
      accessToken: REAL_SESSION_SECRET,
      authKind: "workos"
    }

    const endpoint: ChatEndpoint = {
      provider: "psionic-pq4a",
      protocol: "openai",
      baseUrl: "http://127.0.0.1:18093/v1",
      model: "local/pq4a"
    }
    const session = new ChatSession(
      endpoint,
      undefined,
      [],
      "local",
      mockCloudAuth,
      undefined,
      ws,
      undefined,
      {
        homeDir,
        persistGoal: false,
        enableMemory: false,
        decisionSettings: { enabled: false },
        credentialVault: {
          sessionNonce: "deadbeef",
          allowPlainHttpTargets: true,
          allowedHosts: ["127.0.0.1"],
          proxyOptions: { allowedPrivateIpsForTests: ["127.0.0.1"] }
        }
      }
    )

    try {
      // Lazy ARC-05 invariant before tool execution
      expect(session.getPluginRuntime().getModWorkerSupervisor()).toBeUndefined()
      expect(session.getCredentialVault().getLastHopProxy()).toBeUndefined()

      const supervisor = await session.getPluginRuntime().ensureModSupervisor()
      const recordedModCalls: Array<{
        readonly pluginId: string
        readonly toolName: string
        readonly args: unknown
        readonly hasHandles: boolean
      }> = []
      const origInvoke = supervisor.invokeModToolEffect.bind(supervisor)
      vi.spyOn(supervisor, "invokeModToolEffect").mockImplementation((input) => {
        recordedModCalls.push({
          pluginId: input.pluginId,
          toolName: input.toolName,
          args: input.args,
          hasHandles: input.handles !== undefined
        })
        return origInvoke(input)
      })

      const ctx = {
        cwd: ws,
        sessionId: session.getSessionId(),
        agentId: session.getAgentId()
      }
      const getTool = (name: string) => {
        const found = session.getTools().find((t) => t.name === name)
        expect(found, `Expected tool '${name}' in live ChatSession`).toBeDefined()
        return found!
      }

      // 1. oa-pdf (`read_pdf`) via ModWorkerSupervisor + OpaqueHandleTable `fs:handle:*` + path-scrubbed `psionic_host.extract_pdf`
      const pdfRes = await Effect.runPromise(
        getTool("read_pdf").executeRaw(JSON.stringify({ path: "spec.pdf", pages: "2" }), ctx)
      )
      expect(pdfRes.ok, pdfRes.content).toBe(true)
      expect(pdfRes.content).toContain("Live Page Two Confined Marker")
      expect(pdfRes.content).not.toContain("Live Page One Cover")
      expect(containsRawHostPath(pdfRes.content, ws)).toBe(false)
      const pdfModCall = recordedModCalls.find(
        (c) => c.pluginId === "psionic/oa-pdf" && c.toolName === "read_pdf"
      )
      expect(pdfModCall).toBeDefined()
      expect(pdfModCall!.hasHandles).toBe(true)
      expect((pdfModCall!.args as Record<string, unknown>)["fsHandleId"]).toMatch(
        /^fs:handle:[0-9a-f]{32}$/
      )

      // 2. oa-notebooks (`notebook_read` + `notebook_edit`) via ModWorkerSupervisor + OpaqueHandleTable `fs:handle:*`
      const nbReadRes = await Effect.runPromise(
        getTool("notebook_read").executeRaw(JSON.stringify({ notebook_path: "live.ipynb" }), ctx)
      )
      expect(nbReadRes.ok, nbReadRes.content).toBe(true)
      const nbEditRes = await Effect.runPromise(
        getTool("notebook_edit").executeRaw(
          JSON.stringify({
            notebook_path: "live.ipynb",
            edit_mode: "replace",
            cell_id: "c0",
            new_source: "x = 777"
          }),
          ctx
        )
      )
      expect(nbEditRes.ok, nbEditRes.content).toBe(true)
      expect(fs.readFileSync(nbPath, "utf8")).toContain("x = 777")
      const nbEditModCall = recordedModCalls.find(
        (c) => c.pluginId === "psionic/oa-notebooks" && c.toolName === "notebook_edit"
      )
      expect(nbEditModCall).toBeDefined()
      expect(nbEditModCall!.hasHandles).toBe(true)
      expect((nbEditModCall!.args as Record<string, unknown>)["fsHandleId"]).toMatch(
        /^fs:handle:[0-9a-f]{32}$/
      )

      // 3. oa-scheduler (`cron_create`, `cron_list`, `cron_delete`, `sleep`) — ALL 4 via ModWorkerSupervisor + psionic_host.*
      const cronCreated = await Effect.runPromise(
        getTool("cron_create").executeRaw(
          JSON.stringify({ expression: "*/15 * * * *", prompt: "Check CI", scope: "session" }),
          ctx
        )
      )
      expect(cronCreated.ok, cronCreated.content).toBe(true)
      const createdId = (JSON.parse(cronCreated.content) as { task: { id: string } }).task.id

      const cronListed = await Effect.runPromise(getTool("cron_list").executeRaw("{}", ctx))
      expect(cronListed.ok, cronListed.content).toBe(true)
      expect(cronListed.content).toContain(createdId)

      const cronDeleted = await Effect.runPromise(
        getTool("cron_delete").executeRaw(JSON.stringify({ id: createdId }), ctx)
      )
      expect(cronDeleted.ok, cronDeleted.content).toBe(true)

      const slept = await Effect.runPromise(
        getTool("sleep").executeRaw(JSON.stringify({ seconds: 0.02, reason: "verify modWorker" }), ctx)
      )
      expect(slept.ok, slept.content).toBe(true)

      for (const schedToolName of ["cron_create", "cron_list", "cron_delete", "sleep"]) {
        expect(
          recordedModCalls.some(
            (c) => c.pluginId === "psionic/oa-scheduler" && c.toolName === schedToolName
          ),
          `Expected ${schedToolName} to execute inside ModWorkerSupervisor`
        ).toBe(true)
      }

      // 4. oa-image-gen (`generate_image`) via ModWorkerSupervisor + OpaqueHandleTable `http:handle:*` + LastHopCredentialProxy `/mcp/up/psionic/oa-image-gen`
      if (cloudCapabilities.cloudEnabled) {
        const imgRes = await Effect.runPromise(
          getTool("generate_image").executeRaw(
            JSON.stringify({ prompt: "Monochrome concentric glyph", output_path: "out/live.png" }),
            ctx
          )
        )
        expect(imgRes.ok, imgRes.content).toBe(true)
        expect(imgRes.content).toContain("Cost: $0.02 USD · Remaining balance: $9.98 USD")
        expect(fs.existsSync(path.join(ws, "out/live.png"))).toBe(true)
        expect(upstreamImageHits).toBe(1)
        expect(upstreamImageAuth).toBe(`Bearer ${REAL_SESSION_SECRET}`)

        const imgModCalls = recordedModCalls.filter(
          (c) => c.pluginId === "psionic/oa-image-gen" && c.toolName === "generate_image"
        )
        expect(imgModCalls).toHaveLength(1)
        const imgArgs = imgModCalls[0]!.args as Record<string, unknown>
        expect(imgArgs["httpHandleId"]).toMatch(/^http:handle:[0-9a-f]{32}$/)
        expect(JSON.stringify(imgArgs)).not.toContain(REAL_SESSION_SECRET)

        const proxy = session.getCredentialVault().getLastHopProxy()
        expect(proxy).toBeDefined()
        expect(proxy!.getMetrics().mcpUpRequests).toBe(1)
      }
    } finally {
      vi.restoreAllMocks()
      session.disposeLsp()
      await session.disposeTasks()
      await new Promise<void>((resolve) => upstreamImageSrv.close(() => resolve()))
    }
  })
})
