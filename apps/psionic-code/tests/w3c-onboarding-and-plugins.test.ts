import { execFileSync } from "node:child_process"
import crypto from "node:crypto"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { describe, expect, it } from "vitest"
import type { PsionicHardwareSelectionReport } from "@openagentsinc/agent/sidecars/catalog.ts"
import { planFirstRunLocalPack } from "@openagentsinc/agent/sidecars/modelPacks.ts"
import { readStoredPreferences } from "../src/chat/preferences.ts"
import { isCloudFeatureEnabled } from "../src/features.ts"
import { parsePluginCliArgs, runPluginCli } from "../src/modes/pluginCli.ts"
import {
  ONBOARDING_THEME_OPTIONS,
  OnboardingWizardController,
  buildOnboardingModelChoices,
  collectTerminalCompatibilityReport,
  runFirstRunOnboarding,
  type OnboardingWizardResult
} from "../src/modes/setupCli.ts"
import { loadDeclarativePlugins } from "../src/plugins/loader.ts"
import {
  addMarketplace,
  disablePlugin,
  discoverMarketplacePlugins,
  enablePlugin,
  installPlugin,
  listInstalledPlugins,
  listMarketplaces,
  removeMarketplace,
  uninstallPlugin,
  updatePlugins,
  validatePluginDirectory
} from "../src/plugins/marketplace.ts"
import {
  createModalStackController,
  type ModalKeyInput
} from "../src/tui/modalPrimitives.ts"
import type { ResolvedThemePreset, ThemePreferenceName } from "../src/tui/theme.ts"

function makeMacHw(ramGB: number, freeDiskGB = 140): PsionicHardwareSelectionReport {
  return {
    platform: "darwin",
    arch: "arm64",
    backend: "metal",
    systemRamGB: ramGB,
    systemRamMB: ramGB * 1024,
    workingSetMB: Math.round(ramGB * 1024 * 0.75),
    gpuVramTotalGB: 0,
    gpuVramTotalMB: 0,
    gpuVramFreeMB: 0,
    freeDiskBytes: freeDiskGB * 1024 ** 3,
    unifiedMemory: true
  }
}

function key(
  name: string,
  extra: Partial<ModalKeyInput> = {}
): ModalKeyInput {
  return {
    name,
    sequence: extra.sequence ?? (name.length === 1 ? name : ""),
    ctrl: extra.ctrl ?? false,
    meta: extra.meta ?? false,
    shift: extra.shift ?? false,
    ...(extra.raw !== undefined ? { raw: extra.raw } : {})
  }
}

function createSamplePluginDir(
  dir: string,
  overrides: {
    readonly name?: string
    readonly version?: string
    readonly description?: string
    readonly extraManifest?: Record<string, unknown>
  } = {}
): string {
  const name = overrides.name ?? "demo-kit"
  const version = overrides.version ?? "1.0.0"
  fs.mkdirSync(path.join(dir, "commands"), { recursive: true })
  fs.mkdirSync(path.join(dir, "skills", "lint"), { recursive: true })
  fs.writeFileSync(
    path.join(dir, "commands", "hello.md"),
    "---\nname: hello\ndescription: Say hello\n---\nGreet the user concisely.\n",
    "utf8"
  )
  fs.writeFileSync(
    path.join(dir, "skills", "lint", "SKILL.md"),
    "---\nname: lint\ndescription: Run quick lint checks\n---\nCheck modified files.\n",
    "utf8"
  )
  const manifest = {
    schemaVersion: 1,
    name,
    version,
    description: overrides.description ?? "Demo local plugin",
    commands: ["commands"],
    skills: ["skills"],
    ...(overrides.extraManifest ?? {})
  }
  fs.writeFileSync(path.join(dir, "plugin.json"), `${JSON.stringify(manifest, null, 2)}\n`, "utf8")
  return dir
}

describe("W3C — OpenTUI First-Run Onboarding Wizard", () => {
  it("supports arrow-key live theme preview across Dark/Light/Daltonized/ANSI presets", async () => {
    const hw = makeMacHw(64)
    const rec = planFirstRunLocalPack(hw)
    const report = await collectTerminalCompatibilityReport({
      env: { TERM: "xterm-ghostty", TERM_PROGRAM: "ghostty", COLORTERM: "truecolor" },
      columns: 120,
      probeTerminalCapabilitiesFn: async () => ({
        responded: true,
        rawXtVersion: "ghostty 1.2.3",
        terminalName: "ghostty",
        terminalVersion: "1.2.3",
        isXtermJs: false,
        supportsOsc8: true,
        supportsKittyKeyboard: true,
        supportsOsc94: true
      })
    })

    const previewEvents: Array<{ pref: ThemePreferenceName; ground: string; accent: string }> = []
    const controller = new OnboardingWizardController({
      hardware: hw,
      recommendation: rec,
      terminalReport: report,
      env: { COLORTERM: "truecolor" },
      initialTheme: "dark",
      cloudEnabled: false,
      onThemePreview: (resolved: ResolvedThemePreset, pref: ThemePreferenceName) => {
        previewEvents.push({
          pref,
          ground: resolved.tokens.surface.ground,
          accent: resolved.tokens.text.accent
        })
      }
    })

    expect(controller.getState().step).toBe("theme")
    expect(controller.getState().selectedTheme).toBe("dark")
    expect(controller.getActiveTheme().tokens.surface.ground).toBe("#000000")

    // Step through Light, Dark Daltonized, Light Daltonized, Dark ANSI, Light ANSI via arrow keys
    controller.handleKey(key("down"))
    expect(controller.getState().selectedTheme).toBe("light")
    expect(controller.getActiveTheme().tokens.surface.ground).toBe("#fafafa")

    controller.handleKey(key("down"))
    expect(controller.getState().selectedTheme).toBe("dark-daltonized")
    expect(controller.getActiveTheme().tokens.text.accent).toBe("#56b4e9")

    controller.handleKey(key("down"))
    expect(controller.getState().selectedTheme).toBe("light-daltonized")
    expect(controller.getActiveTheme().tokens.text.accent).toBe("#0072b2")

    controller.handleKey(key("down"))
    expect(controller.getState().selectedTheme).toBe("dark-ansi")
    expect(controller.getActiveTheme().tokens.text.accent).toBe("#00ffff")

    controller.handleKey(key("down"))
    expect(controller.getState().selectedTheme).toBe("light-ansi")
    expect(controller.getActiveTheme().tokens.surface.ground).toBe("#ffffff")

    expect(previewEvents.map((e) => e.pref)).toEqual([
      "light",
      "dark-daltonized",
      "light-daltonized",
      "dark-ansi",
      "light-ansi"
    ])
    expect(ONBOARDING_THEME_OPTIONS.length).toBeGreaterThanOrEqual(7)

    // Enter advances Theme -> Terminal -> Model, Left/Backspace goes back
    controller.handleKey(key("return"))
    expect(controller.getState().step).toBe("terminal")

    controller.handleKey(key("left"))
    expect(controller.getState().step).toBe("theme")

    controller.handleKey(key("return"))
    controller.handleKey(key("return"))
    expect(controller.getState().step).toBe("model")

    // Select first local model via Enter
    const res = controller.handleKey(key("return"))
    expect(res.handled).toBe(true)
    expect("close" in res && res.close).toBe(true)
    const wizardRes = "result" in res ? res.result : undefined
    expect(wizardRes?.action).toBe("install-local")
    if (wizardRes?.action === "install-local") {
      expect(wizardRes.theme).toBe("light-ansi")
      expect(wizardRes.planned.pack.id).toBe("pq4a")
      expect(wizardRes.includeDecision).toBe(true)
    }
  })

  it("checks Kitty keyboard, truecolor, OSC 8/9;4, and tmux compatibility accurately", async () => {
    const kittyReport = await collectTerminalCompatibilityReport({
      env: {
        TERM: "xterm-kitty",
        KITTY_WINDOW_ID: "1",
        COLORTERM: "truecolor"
      },
      columns: 120,
      probeTerminalCapabilitiesFn: async () => ({
        responded: true,
        rawXtVersion: "kitty(0.36.0)",
        terminalName: "kitty",
        terminalVersion: "0.36.0",
        isXtermJs: false,
        supportsOsc8: true,
        supportsKittyKeyboard: true,
        supportsOsc94: false
      })
    })
    expect(kittyReport.colorDepth).toBe("truecolor")
    expect(kittyReport.keyboardProtocol.useKittyKeyboard).toBe(true)
    expect(kittyReport.screenMode.screenMode).toBe("alternate-screen")
    expect(kittyReport.inTmux).toBe(false)
    expect(kittyReport.hasWarnings).toBe(false)

    // tmux with mouse off + tmux -CC control mode triggers actionable warnings
    const tmuxReport = await collectTerminalCompatibilityReport({
      env: {
        TERM: "tmux-256color",
        TMUX: "/tmp/tmux-501/default,123,0"
      },
      columns: 100,
      probeTerminalCapabilitiesFn: async () => ({
        responded: false,
        isXtermJs: false,
        supportsOsc8: false,
        supportsKittyKeyboard: false,
        supportsOsc94: false
      }),
      probeTmuxControlMode: () => true,
      probeTmuxMouseFn: () => false
    })
    expect(tmuxReport.inTmux).toBe(true)
    expect(tmuxReport.colorDepth).toBe("ansi256")
    expect(tmuxReport.screenMode.screenMode).toBe("split-footer")
    expect(tmuxReport.keyboardProtocol.useKittyKeyboard).toBe(false)
    expect(tmuxReport.keyboardProtocol.useModifyOtherKeys).toBe(true)
    expect(tmuxReport.tmuxMouseHint).toContain("tmux set -g mouse on")
    expect(tmuxReport.hasWarnings).toBe(true)
    expect(tmuxReport.checks.some((c) => c.id === "color-depth" && c.hint?.includes("PSIONIC_TMUX_TRUECOLOR"))).toBe(true)
  })

  it("has ZERO Cloud login or BYOK choices in local profile while keeping HF/PirateFace/NostrFace/Swarm downloads intact", async () => {
    const hw = makeMacHw(64)
    const rec = planFirstRunLocalPack(hw)
    const localChoices = buildOnboardingModelChoices(rec, false)
    expect(localChoices.length).toBeGreaterThanOrEqual(2)
    expect(localChoices.every((c) => c.kind === "local")).toBe(true)
    expect(localChoices.some((c) => c.label.toLowerCase().includes("cloud"))).toBe(false)
    expect(localChoices[0]!.sourcesLabel).toContain("HF")
    expect(localChoices[0]!.sourcesLabel).toContain("PirateFace")
    expect(localChoices[0]!.sourcesLabel).toContain("NostrFace")
    expect(localChoices[0]!.sourcesLabel).toContain("Swarm")

    // Verify modal stack compatibility
    const report = await collectTerminalCompatibilityReport({
      env: { TERM: "xterm-256color", COLORTERM: "truecolor" },
      columns: 100,
      probeTerminalCapabilitiesFn: async () => ({
        responded: false,
        isXtermJs: false,
        supportsOsc8: true,
        supportsKittyKeyboard: false,
        supportsOsc94: false
      })
    })
    const stack = createModalStackController()
    const resolved: Array<OnboardingWizardResult> = []
    const controller = new OnboardingWizardController({
      hardware: hw,
      recommendation: rec,
      terminalReport: report,
      cloudEnabled: false,
      onResolve: (r) => resolved.push(r)
    })
    stack.push(controller.toModalDescriptor())
    expect(stack.isOpen()).toBe(true)
    // Pressing Esc cancels cleanly
    stack.dispatchKey(key("escape"))
    expect(stack.isOpen()).toBe(false)
    expect(resolved[0]).toEqual({ action: "cancelled" })
  })

  it("persists theme & local Psionic preferences through runFirstRunOnboarding with OpenTUI wizard", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "oa-w3c-tui-onboard-"))
    try {
      const downloadedPacks: Array<string> = []
      const outcome = await runFirstRunOnboarding({
        homeDir: tmp,
        env: { COLORTERM: "truecolor", TERM: "xterm-ghostty" },
        useTuiWizard: true,
        probeHardwareFn: async () => makeMacHw(64),
        probeTerminalCapabilitiesFn: async () => ({
          responded: true,
          rawXtVersion: "ghostty 1.2.3",
          isXtermJs: false,
          supportsOsc8: true,
          supportsKittyKeyboard: true,
          supportsOsc94: true
        }),
        runTuiWizardFn: async (opts) => {
          const ctrl = new OnboardingWizardController(opts)
          // Pick dark-daltonized theme (index 2), step through terminal check, pick PQ4A + Decision 8B
          ctrl.handleKey(key("down"))
          ctrl.handleKey(key("down"))
          expect(ctrl.getState().selectedTheme).toBe("dark-daltonized")
          ctrl.handleKey(key("return")) // -> terminal
          ctrl.handleKey(key("return")) // -> model
          const res = ctrl.handleKey(key("return"))
          return ("result" in res && res.result) || { action: "cancelled" }
        },
        writeOut: () => {},
        writeErr: () => {},
        ensureBinariesFn: async () => ({ installed: true, binDir: path.join(tmp, ".openagents", "bin") }),
        downloadPackFn: async (planned) => {
          downloadedPacks.push(planned.pack.id)
        }
      })

      expect(outcome).toEqual({
        action: "local-ready",
        mode: isCloudFeatureEnabled() ? "auto" : "local",
        model: "local/pq4a",
        theme: "dark-daltonized"
      })
      expect(downloadedPacks).toEqual(["pq4a", "nemotron-decision-8b"])
      const prefs = readStoredPreferences(tmp)
      expect(prefs?.theme).toBe("dark-daltonized")
      expect(prefs?.model).toBe("local/pq4a")
      expect(prefs?.onboardingCompleted).toBe(true)
      expect(prefs?.swarmSeeding).toBe(true)
      if (!isCloudFeatureEnabled()) {
        expect(prefs?.mode).toBe("local")
      }
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true })
    }
  })

  it("falls back cleanly to readline prompts if OpenTUI wizard initialization throws", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "oa-w3c-tui-fallback-"))
    try {
      const downloadedPacks: Array<string> = []
      const outcome = await runFirstRunOnboarding({
        homeDir: tmp,
        env: {},
        useTuiWizard: true,
        probeHardwareFn: async () => makeMacHw(64),
        probeTerminalCapabilitiesFn: async () => ({
          responded: false,
          isXtermJs: false,
          supportsOsc8: false,
          supportsKittyKeyboard: false,
          supportsOsc94: false
        }),
        runTuiWizardFn: async () => {
          throw new Error("Simulated OpenTUI native lib unavailable")
        },
        askFn: async () => "1",
        writeOut: () => {},
        writeErr: () => {},
        ensureBinariesFn: async () => ({ installed: true, binDir: path.join(tmp, ".openagents", "bin") }),
        downloadPackFn: async (planned) => {
          downloadedPacks.push(planned.pack.id)
        }
      })

      expect(outcome.action).toBe("local-ready")
      expect(downloadedPacks).toEqual(["pq4a", "nemotron-decision-8b"])
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true })
    }
  })
})

describe("W3C — Plugin Manifest Validation & Marketplace Registry", () => {
  it("validates valid manifests and rejects path escapes, homographs, and bad schemas", () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "oa-w3c-plugin-val-"))
    try {
      const validDir = createSamplePluginDir(path.join(tmp, "valid-plugin"), {
        name: "acme-tools",
        version: "1.2.3",
        extraManifest: {
          lspServers: [
            {
              id: "rust-lsp",
              command: "rust-analyzer",
              extensions: [".rs"]
            }
          ]
        }
      })
      const okRes = validatePluginDirectory(validDir)
      expect(okRes.ok).toBe(true)
      expect(okRes.canonicalName).toBe("acme-tools")
      expect(okRes.summary?.commands).toBe(1)
      expect(okRes.summary?.skills).toBe(1)
      expect(okRes.summary?.lspServers).toBe(1)
      expect(okRes.errors).toEqual([])

      // Path traversal inside commands
      const escapeDir = path.join(tmp, "escape-plugin")
      fs.mkdirSync(escapeDir, { recursive: true })
      fs.writeFileSync(
        path.join(escapeDir, "plugin.json"),
        JSON.stringify({
          schemaVersion: 1,
          name: "escape-plugin",
          version: "1.0.0",
          commands: ["../../etc/passwd"]
        })
      )
      const escapeRes = validatePluginDirectory(escapeDir)
      expect(escapeRes.ok).toBe(false)
      expect(escapeRes.errors.some((e) => e.code === "path_escape")).toBe(true)

      // Cyrillic homograph name rejection
      const homographDir = path.join(tmp, "homograph-plugin")
      fs.mkdirSync(homographDir, { recursive: true })
      fs.writeFileSync(
        path.join(homographDir, "plugin.json"),
        JSON.stringify({
          schemaVersion: 1,
          name: "p\u0430y-helper", // Cyrillic 'а'
          version: "1.0.0"
        })
      )
      const homoRes = validatePluginDirectory(homographDir)
      expect(homoRes.ok).toBe(false)
      expect(homoRes.errors.some((e) => e.code === "invalid_name")).toBe(true)

      // Missing manifest
      const missingRes = validatePluginDirectory(path.join(tmp, "does-not-exist"))
      expect(missingRes.ok).toBe(false)
      expect(missingRes.errors[0]?.code).toBe("missing_manifest")
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true })
    }
  })

  it("installs, disables, enables, updates, and uninstalls plugins while staying 100% compatible with loadDeclarativePlugins", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "oa-w3c-plugin-life-"))
    const homeDir = path.join(tmp, "home")
    const cwd = path.join(tmp, "workspace")
    const srcPlugin = path.join(tmp, "src-demo")
    fs.mkdirSync(homeDir, { recursive: true })
    fs.mkdirSync(cwd, { recursive: true })

    try {
      createSamplePluginDir(srcPlugin, { name: "demo-kit", version: "1.0.0" })

      // Install from local directory
      const installed = await installPlugin(srcPlugin, { homeDir, cwd, scope: "user" })
      expect(installed.ok).toBe(true)
      expect(installed.record?.name).toBe("demo-kit")
      expect(installed.record?.version).toBe("1.0.0")
      expect(installed.record?.enabled).toBe(true)

      // Duplicate install without --force fails cleanly
      const dup = await installPlugin(srcPlugin, { homeDir, cwd, scope: "user" })
      expect(dup.ok).toBe(false)
      expect(dup.error).toContain("already installed")

      // Loader sees the enabled plugin with strict plugin:command namespacing
      const loaded1 = loadDeclarativePlugins({ cwd, homeDir, strictNamespacing: true })
      expect(loaded1.plugins.map((p) => p.name)).toEqual(["demo-kit"])
      expect(loaded1.commands.map((c) => c.name)).toEqual(["demo-kit:hello"])

      // Disable moves plugin out of loader path without deleting files or triggering rejections
      const dis = disablePlugin("demo-kit", { homeDir, cwd, scope: "user" })
      expect(dis.ok).toBe(true)
      expect(dis.enabled).toBe(false)
      expect(dis.changed).toBe(true)

      const loadedDisabled = loadDeclarativePlugins({ cwd, homeDir, strictNamespacing: true })
      expect(loadedDisabled.plugins).toEqual([])
      expect(loadedDisabled.rejected).toEqual([])

      const listedDisabled = listInstalledPlugins({ homeDir, cwd })
      expect(listedDisabled.length).toBe(1)
      expect(listedDisabled[0]?.enabled).toBe(false)

      // Update while disabled bumps version AND preserves disabled state!
      createSamplePluginDir(srcPlugin, {
        name: "demo-kit",
        version: "1.1.0",
        description: "Updated demo plugin"
      })
      const updRes = await updatePlugins("demo-kit", { homeDir, cwd })
      expect(updRes).toHaveLength(1)
      expect(updRes[0]?.ok).toBe(true)
      expect(updRes[0]?.updated).toBe(true)
      expect(updRes[0]?.previousVersion).toBe("1.0.0")
      expect(updRes[0]?.nextVersion).toBe("1.1.0")
      expect(listInstalledPlugins({ homeDir, cwd })[0]?.enabled).toBe(false)

      // Re-enable restores loader visibility with updated v1.1.0
      const en = enablePlugin("demo-kit", { homeDir, cwd, scope: "user" })
      expect(en.ok).toBe(true)
      expect(en.enabled).toBe(true)

      const loaded2 = loadDeclarativePlugins({ cwd, homeDir, strictNamespacing: true })
      expect(loaded2.plugins.map((p) => `${p.name}@${p.version}`)).toEqual(["demo-kit@1.1.0"])

      // Uninstall cleans up directory and state
      const un = uninstallPlugin("demo-kit", { homeDir, cwd, scope: "user" })
      expect(un.ok).toBe(true)
      expect(listInstalledPlugins({ homeDir, cwd })).toEqual([])
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true })
    }
  })

  it("supports local marketplace.json discovery, install by name@marketplace, update detection, HTTP tarball + SHA-256, and git clone", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "oa-w3c-mkt-"))
    const homeDir = path.join(tmp, "home")
    const cwd = path.join(tmp, "workspace")
    const mktDir = path.join(tmp, "local-marketplace")
    const mktPluginDir = path.join(mktDir, "plugins", "sql-helper")
    fs.mkdirSync(homeDir, { recursive: true })
    fs.mkdirSync(cwd, { recursive: true })

    try {
      createSamplePluginDir(mktPluginDir, {
        name: "sql-helper",
        version: "2.0.0",
        description: "SQL query inspector"
      })
      fs.writeFileSync(
        path.join(mktDir, "marketplace.json"),
        JSON.stringify(
          {
            schemaVersion: 1,
            name: "team-local",
            description: "Local team marketplace",
            plugins: [
              {
                name: "sql-helper",
                version: "2.0.0",
                description: "SQL query inspector",
                source: "./plugins/sql-helper",
                tags: ["database", "sql"]
              }
            ]
          },
          null,
          2
        )
      )

      const added = addMarketplace("team-local", mktDir, { homeDir, cwd })
      expect(added.ok).toBe(true)
      expect(listMarketplaces({ homeDir }).map((m) => m.name)).toEqual(["team-local"])

      const disc1 = await discoverMarketplacePlugins({ homeDir, cwd, query: "sql" })
      expect(disc1.errors).toEqual([])
      expect(disc1.plugins).toHaveLength(1)
      expect(disc1.plugins[0]?.installed).toBe(false)

      // Install via `sql-helper@team-local`
      const inst = await installPlugin("sql-helper@team-local", { homeDir, cwd })
      expect(inst.ok).toBe(true)
      expect(inst.record?.marketplace).toBe("team-local")
      expect(inst.record?.sourceType).toBe("marketplace")

      // Bump marketplace version to 2.1.0 and confirm updateAvailable detection
      createSamplePluginDir(mktPluginDir, {
        name: "sql-helper",
        version: "2.1.0",
        description: "SQL query inspector v2.1"
      })
      fs.writeFileSync(
        path.join(mktDir, "marketplace.json"),
        JSON.stringify({
          schemaVersion: 1,
          name: "team-local",
          plugins: [
            {
              name: "sql-helper",
              version: "2.1.0",
              description: "SQL query inspector v2.1",
              source: "./plugins/sql-helper"
            }
          ]
        })
      )
      const disc2 = await discoverMarketplacePlugins({ homeDir, cwd })
      expect(disc2.plugins[0]?.installed).toBe(true)
      expect(disc2.plugins[0]?.updateAvailable).toBe(true)

      // HTTP tarball install with SHA-256 verification
      const tarSrcParent = path.join(tmp, "tar-src")
      createSamplePluginDir(path.join(tarSrcParent, "http-plug"), {
        name: "http-plug",
        version: "0.4.0"
      })
      const tgzPath = path.join(tmp, "http-plug.tar.gz")
      execFileSync("tar", ["-czf", tgzPath, "-C", tarSrcParent, "http-plug"])
      const tgzBytes = fs.readFileSync(tgzPath)
      const tgzSha = crypto.createHash("sha256").update(tgzBytes).digest("hex")

      const httpMktJson = JSON.stringify({
        schemaVersion: 1,
        name: "remote-http",
        plugins: [
          {
            name: "http-plug",
            version: "0.4.0",
            source: "https://plugins.example.test/http-plug.tar.gz",
            sha256: tgzSha
          },
          {
            name: "bad-sha-plug",
            version: "0.4.0",
            source: "https://plugins.example.test/http-plug.tar.gz",
            sha256: "0".repeat(64)
          }
        ]
      })

      const fakeFetch = (async (input: string | URL | Request) => {
        const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url
        if (url.endsWith("/marketplace.json")) {
          return new Response(httpMktJson, {
            status: 200,
            headers: { "content-type": "application/json" }
          })
        }
        if (url.endsWith("/http-plug.tar.gz")) {
          return new Response(tgzBytes, {
            status: 200,
            headers: { "content-type": "application/gzip" }
          })
        }
        return new Response("not found", { status: 404 })
      }) as typeof fetch

      addMarketplace("remote-http", "https://plugins.example.test", { homeDir, cwd })
      const httpInst = await installPlugin("http-plug@remote-http", {
        homeDir,
        cwd,
        fetchImpl: fakeFetch
      })
      expect(httpInst.ok).toBe(true)
      expect(httpInst.record?.name).toBe("http-plug")
      expect(httpInst.record?.version).toBe("0.4.0")

      // Bad SHA-256 must fail closed
      const badShaInst = await installPlugin("bad-sha-plug@remote-http", {
        homeDir,
        cwd,
        fetchImpl: fakeFetch
      })
      expect(badShaInst.ok).toBe(false)
      expect(badShaInst.error).toContain("SHA-256")

      // Git clone install via injectable execFileImpl with --ref and --subdir
      const gitCalls: Array<readonly string[]> = []
      const gitInst = await installPlugin("https://git.example.test/org/monorepo.git", {
        homeDir,
        cwd,
        ref: "v3.0.0",
        subdir: "packages/my-git-plugin",
        execFileImpl: async (file, args) => {
          gitCalls.push([file, ...args])
          const destDir = args[args.length - 1]!
          createSamplePluginDir(path.join(destDir, "packages", "my-git-plugin"), {
            name: "git-plug",
            version: "3.0.0"
          })
          return { stdout: "", stderr: "" }
        }
      })
      expect(gitInst.ok).toBe(true)
      expect(gitInst.record?.name).toBe("git-plug")
      expect(gitInst.record?.sourceType).toBe("git")
      expect(gitCalls[0]).toContain("--branch")
      expect(gitCalls[0]).toContain("v3.0.0")

      expect(removeMarketplace("team-local", { homeDir }).ok).toBe(true)
      expect(removeMarketplace("team-local", { homeDir }).ok).toBe(false)
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true })
    }
  })
})

describe("W3C — Plugin CLI (`psionic-code plugin ...`)", () => {
  it("parses and executes validate, list, install, disable, enable, update, uninstall, and marketplace commands", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "oa-w3c-plugin-cli-"))
    const homeDir = path.join(tmp, "home")
    const cwd = path.join(tmp, "workspace")
    const srcDir = path.join(tmp, "cli-plug-src")
    const mktDir = path.join(tmp, "cli-mkt")
    fs.mkdirSync(homeDir, { recursive: true })
    fs.mkdirSync(cwd, { recursive: true })
    fs.mkdirSync(mktDir, { recursive: true })

    const run = async (args: ReadonlyArray<string>) => {
      let stdout = ""
      let stderr = ""
      const code = await runPluginCli(args, {
        homeDir,
        cwd,
        writeStdout: (s) => {
          stdout += s
        },
        writeStderr: (s) => {
          stderr += s
        }
      })
      return { code, stdout, stderr }
    }

    try {
      createSamplePluginDir(srcDir, { name: "cli-demo", version: "1.0.0" })

      // Help & invalid usage
      expect(parsePluginCliArgs(["--help"]).action).toBe("help")
      const helpRes = await run(["--help"])
      expect(helpRes.code).toBe(0)
      expect(helpRes.stdout).toContain("validate")
      expect(helpRes.stdout).toContain("marketplace")

      const badRes = await run(["unknown-cmd"])
      expect(badRes.code).toBe(2)
      expect(badRes.stderr).toContain("Unknown plugin subcommand")

      // validate
      const valRes = await run(["validate", srcDir, "--json"])
      expect(valRes.code).toBe(0)
      expect(JSON.parse(valRes.stdout).ok).toBe(true)

      // install (project scope)
      const instRes = await run(["install", srcDir, "--scope", "project"])
      expect(instRes.code).toBe(0)
      expect(instRes.stdout).toContain("Installed plugin 'cli-demo' v1.0.0 (project)")

      // list
      const listRes = await run(["list", "--scope", "project", "--json"])
      expect(listRes.code).toBe(0)
      const listed = JSON.parse(listRes.stdout) as Array<{ name: string; enabled: boolean }>
      expect(listed).toHaveLength(1)
      expect(listed[0]?.name).toBe("cli-demo")
      expect(listed[0]?.enabled).toBe(true)

      // disable & list --disabled
      const disRes = await run(["disable", "cli-demo", "--scope", "project"])
      expect(disRes.code).toBe(0)
      expect(disRes.stdout).toContain("Disabled plugin 'cli-demo'")

      const listEnabled = await run(["list", "--enabled", "--json"])
      expect(JSON.parse(listEnabled.stdout)).toEqual([])
      const listDisabled = await run(["list", "--disabled", "--json"])
      expect(JSON.parse(listDisabled.stdout)).toHaveLength(1)

      // enable
      const enRes = await run(["enable", "cli-demo", "--scope", "project"])
      expect(enRes.code).toBe(0)
      expect(enRes.stdout).toContain("Enabled plugin 'cli-demo'")

      // update --all after bumping source version
      createSamplePluginDir(srcDir, { name: "cli-demo", version: "1.2.0" })
      const updRes = await run(["update", "--all", "--scope", "project"])
      expect(updRes.code).toBe(0)
      expect(updRes.stdout).toContain("1.0.0 -> 1.2.0")

      // marketplace add / list / search / remove
      fs.writeFileSync(
        path.join(mktDir, "marketplace.json"),
        JSON.stringify({
          schemaVersion: 1,
          name: "local-reg",
          plugins: [
            {
              name: "cli-demo",
              version: "1.5.0",
              description: "CLI demo from marketplace",
              source: srcDir
            }
          ]
        })
      )
      expect((await run(["marketplace", "add", "local-reg", mktDir])).code).toBe(0)
      const mktList = await run(["marketplace", "list"])
      expect(mktList.code).toBe(0)
      expect(mktList.stdout).toContain("local-reg")

      const mktSearch = await run(["marketplace", "search", "demo"])
      expect(mktSearch.code).toBe(0)
      expect(mktSearch.stdout).toContain("cli-demo@1.5.0")
      expect(mktSearch.stdout).toContain("update available")

      expect((await run(["marketplace", "remove", "local-reg"])).code).toBe(0)

      // uninstall
      const unRes = await run(["uninstall", "cli-demo", "--scope", "project"])
      expect(unRes.code).toBe(0)
      expect(unRes.stdout).toContain("Uninstalled plugin 'cli-demo'")
      expect((await run(["list"])).stdout).toContain("No plugins installed.")
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true })
    }
  })
})
