import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { AppRoute } from "@openagentsinc/shared/routes.ts"
import { afterEach, describe, expect, it } from "vitest"
import type { ChatEndpoint } from "../src/chat/provider.ts"
import { ChatSession } from "../src/chat/session.ts"
import { runPluginCli } from "../src/plugins/cliController.ts"
import {
  setTestBundledCoreSpecsOverride,
  type BundledCorePluginSpec
} from "../src/plugins/bundledCoreCatalog.ts"
import { installDefaultFirstPartyPlugin } from "../src/plugins/defaultCatalog.ts"
import { reconcilePlugins } from "../src/plugins/reconciler.ts"
import { resolveTrustLedgerPath } from "../src/plugins/trustStore.ts"
import { buildHudFooterSnapshot } from "../src/tui/chromeHelpers.ts"
import { DEFAULT_KEYBINDINGS, isValidKeymapCommand } from "../src/tui/keymap.ts"
import { createPluginsControlCenterModalDescriptor } from "../src/tui/pluginsControlCenter.ts"
import { buildStatusLineSnapshot } from "../src/tui/statusLine.ts"
import { PSIONIC_DARK_THEME } from "../src/tui/theme.ts"

const TEST_CORE_SPECS: ReadonlyArray<BundledCorePluginSpec> = [
  {
    pluginId: "psionic/core-shell",
    name: "core-shell",
    version: "1.0.0",
    description: "Sandboxed shell execution",
    defaultEnabled: true,
    startupEstimatedTokens: 42,
    toolNames: ["bash"]
  },
  {
    pluginId: "psionic/core-filesystem",
    name: "core-filesystem",
    version: "1.0.0",
    description: "Workspace file read/write/edit",
    defaultEnabled: true,
    startupEstimatedTokens: 56,
    toolNames: ["read", "write", "edit"]
  },
  {
    pluginId: "psionic/oa-goals-rsi",
    name: "oa-goals-rsi",
    version: "1.0.0",
    description: "Autonomous goal & RSI loop",
    defaultEnabled: false,
    startupEstimatedTokens: 28,
    toolNames: ["get_goal"]
  }
]

const tempDirs: Array<string> = []
function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  setTestBundledCoreSpecsOverride(undefined)
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir) fs.rmSync(dir, { recursive: true, force: true })
  }
})

describe("ZC-02 (#14969): Zero-copy virtual catalog, Disable All / Reset Defaults, escape hatches & mid-session rebind", () => {
  it("supports zero-copy virtual defaultEnabled floor (0 disk writes), Disable All, single re-enable, and Reset Defaults", () => {
    setTestBundledCoreSpecsOverride(TEST_CORE_SPECS)
    const cwd = makeTempDir("zc02-cwd-")
    const homeDir = makeTempDir("zc02-home-")

    // 1. Fresh homeDir admits defaultEnabled=true virtual plugins with ZERO disk writes
    const initial = reconcilePlugins({ cwd, homeDir })
    expect(fs.existsSync(resolveTrustLedgerPath({ homeDir }))).toBe(false)
    expect(initial.activeSnapshots.map((s) => s.pluginId)).toEqual([
      "psionic/core-filesystem",
      "psionic/core-shell"
    ])
    expect(
      initial.entries.find((e) => e.snapshot.pluginId === "psionic/oa-goals-rsi")?.enabled
    ).toBe(false)

    // 2. CLI `psi plugin disable --all --json` turns off 100% of plugins (Bare Model Mode)
    const disableOut: Array<string> = []
    expect(
      runPluginCli(["plugin", "disable", "--all", "--json"], {
        cwd,
        homeDir,
        writeStdout: (s) => disableOut.push(s)
      })
    ).toBe(0)
    const parsedDisable = JSON.parse(disableOut.join("")) as {
      readonly ok: boolean
      readonly bareModelMode: boolean
      readonly activeCount: number
    }
    expect(parsedDisable).toMatchObject({ ok: true, bareModelMode: true, activeCount: 0 })
    expect(reconcilePlugins({ cwd, homeDir }).activeSnapshots).toHaveLength(0)

    // 3. Re-enabling a SINGLE core plugin activates ONLY that plugin while all other defaults stay off
    expect(
      runPluginCli(["plugin", "enable", "psionic/core-shell"], {
        cwd,
        homeDir,
        writeStdout: () => {}
      })
    ).toBe(0)
    expect(reconcilePlugins({ cwd, homeDir }).activeSnapshots.map((s) => s.pluginId)).toEqual([
      "psionic/core-shell"
    ])

    // 4. `psi plugin reset-defaults --json` restores exact out-of-the-box default enablement
    const resetOut: Array<string> = []
    expect(
      runPluginCli(["plugin", "reset-defaults", "--json"], {
        cwd,
        homeDir,
        writeStdout: (s) => resetOut.push(s)
      })
    ).toBe(0)
    expect(JSON.parse(resetOut.join(""))).toMatchObject({ ok: true, resetDefaults: true, activeCount: 2 })
    expect(reconcilePlugins({ cwd, homeDir }).activeSnapshots.map((s) => s.pluginId)).toEqual([
      "psionic/core-filesystem",
      "psionic/core-shell"
    ])
  })

  it("exposes Ctrl+X P escape hatch, PluginsControlCenter x/D bulk keys, bare-model HUD badge, and /settings/extensions route", () => {
    setTestBundledCoreSpecsOverride(TEST_CORE_SPECS)
    const cwd = makeTempDir("zc02-tui-cwd-")
    const homeDir = makeTempDir("zc02-tui-home-")

    // 1. Permanent TUI keybinding `global.openPluginsControlCenter` (`ctrl+x p`)
    expect(isValidKeymapCommand("global.openPluginsControlCenter")).toBe(true)
    const binding = DEFAULT_KEYBINDINGS.find(
      (kb) => kb.command === "global.openPluginsControlCenter"
    )
    expect(binding).toMatchObject({
      context: "global",
      key: "ctrl+x p",
      command: "global.openPluginsControlCenter"
    })

    // 2. PluginsControlCenter defaults to showDefaultCatalog=true, supports `x` (Disable All) & `D` (Reset Defaults)
    const { controller } = createPluginsControlCenterModalDescriptor({ cwd, homeDir })
    expect(controller.getState().showDefaultCatalog).toBe(true)
    expect(controller.getState().entries.filter((e) => e.enabled)).toHaveLength(2)

    controller.handleKey({ name: "x", sequence: "x", ctrl: false, meta: false, shift: false })
    expect(controller.getState().mutated).toBe(true)
    expect(controller.getState().entries.filter((e) => e.enabled)).toHaveLength(0)

    controller.handleKey({ name: "d", sequence: "D", ctrl: false, meta: false, shift: true })
    expect(controller.getState().entries.filter((e) => e.enabled).map((e) => e.snapshot.pluginId)).toEqual([
      "psionic/core-filesystem",
      "psionic/core-shell"
    ])

    // 3. Bare-model HUD indicator & StatusLine snapshot flag
    const hud = buildHudFooterSnapshot({
      mode: "local",
      bareModelMode: true,
      rightText: "",
      columns: 120,
      theme: PSIONIC_DARK_THEME
    })
    expect(hud.leftPlain).toContain("bare model · ctrl+x p")

    const slSnap = buildStatusLineSnapshot({
      modelId: "local/pq4a",
      cwd,
      usedTokens: 0,
      totalTokens: 32_768,
      bareModelMode: true
    })
    expect(slSnap.mode.bare_model).toBe(true)

    // 4. Desktop/Web `/settings/extensions` route round-trips cleanly
    expect(AppRoute.print(AppRoute.SettingsExtensions())).toBe("/settings/extensions")
  })

  it("atomically rebinds ChatSession frozen prefix, tools, and ModWorkerSupervisor on mid-session plugin reload", async () => {
    const cwd = makeTempDir("zc02-rebind-cwd-")
    const homeDir = makeTempDir("zc02-rebind-home-")

    installDefaultFirstPartyPlugin("psionic/oa-notebooks", { homeDir })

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
      undefined,
      undefined,
      cwd,
      undefined,
      { homeDir, persistGoal: false, enableMemory: false, decisionSettings: { enabled: false } }
    )

    try {
      expect(session.getTools().map((t) => t.name)).toContain("notebook_read")

      // Force ModWorkerSupervisor initialization, then verify mid-session disable tears it down
      await session.getPluginRuntime().ensureModSupervisor()
      expect(session.getPluginRuntime().getModWorkerSupervisor()).toBeDefined()

      // Freeze Turn-0 prefix, then verify non-plugin epoch bump preserves system prompt while plugin reload invalidates BOTH
      session.freezeTurn0Prefix("initial-system-prompt", [
        {
          name: "notebook_read",
          description: "read ipynb",
          parameters: { type: "object", properties: {}, required: [] }
        }
      ])
      expect(session.getFrozenSystemPrompt()).toBe("initial-system-prompt")
      expect(session.getFrozenInlineTools()).toHaveLength(1)

      session.setCodeModeEnabled(!session.isCodeModeEnabled())
      expect(session.getFrozenSystemPrompt()).toBe("initial-system-prompt")
      expect(session.getFrozenInlineTools()).toBeUndefined()

      // Re-freeze and now disable all plugins via `/plugins disable --all`
      session.freezeTurn0Prefix("initial-system-prompt", [
        {
          name: "notebook_read",
          description: "read ipynb",
          parameters: { type: "object", properties: {}, required: [] }
        }
      ])
      const slashRes = session.getPluginRuntime().executePluginsSlashCommand("disable --all")
      expect(slashRes.mutated).toBe(true)

      // All 4 reload invariants hold immediately:
      expect(session.getFrozenSystemPrompt()).toBeUndefined()
      expect(session.getFrozenInlineTools()).toBeUndefined()
      expect(session.getTools().map((t) => t.name)).not.toContain("notebook_read")
      expect(session.getPluginRuntime().getModWorkerSupervisor()).toBeUndefined()

      // Re-enabling `psionic/oa-notebooks` mid-session restores the tool without restarting!
      const reEnableRes = session
        .getPluginRuntime()
        .executePluginsSlashCommand("enable psionic/oa-notebooks")
      expect(reEnableRes.mutated).toBe(true)
      expect(session.getTools().map((t) => t.name)).toContain("notebook_read")
    } finally {
      session.disposeLsp()
      await session.disposeTasks()
    }
  })
})
