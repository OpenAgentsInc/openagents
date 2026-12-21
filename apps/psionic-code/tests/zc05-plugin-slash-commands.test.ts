import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { afterEach, describe, expect, it } from "vitest"
import {
  BUILTIN_SLASH_COMMANDS as COMPOSER_BUILTIN_SLASH_COMMANDS,
  EXTERNAL_DELEGATE_SLASH_COMMANDS,
  buildMentionPopoverItems,
  detectComposerTrigger,
  filterComposerSlashCommands,
  isComposerSlashCommandEnabled
} from "@openagentsinc/shared/composer.ts"
import {
  CORE_PLUGIN_IDS,
  getSlashCommandOwnerPluginId,
  isIrreducibleKernelSlashCommand
} from "@openagentsinc/shared/core-plugin-catalog.ts"
import { ChatSession } from "../src/chat/session.ts"
import {
  BUILTIN_COMMANDS,
  TRUST_COMMAND_DESCRIPTOR
} from "../src/contracts/command.ts"
import { VOICE_COMMAND_DESCRIPTOR } from "../src/modes/voiceCommands.ts"
import {
  FIRST_PARTY_SLASH_COMMAND_CONTRIBUTIONS,
  isHostSlashCommandEnabled
} from "../src/plugins/coreCommandContributors.ts"
import {
  disableAllPlugins,
  resetDefaultPluginEnablement
} from "../src/plugins/trustStore.ts"
import { BUNDLED_SKILL_NAMES } from "../src/skills/bundled/index.ts"
import { computeAutocompleteItems } from "../src/tui/autocomplete.ts"
import { handleClientSlashInput } from "../src/tui/clientSession.ts"
import { isSafeImmediateSlashCommand } from "../src/tui/promptQueue.ts"
import { GoalStore } from "../src/chat/goalMode.ts"
import { TodoStore } from "../src/tools/extraTools.ts"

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

describe("ZC-05 (#14972): Plugin-Owned Slash Commands & Bypass Elimination", () => {
  it("maps 100% of built-in CLI/TUI commands, bundled slash skills, and Web/Desktop composer commands to plugins except kernel /plugins and /exit", () => {
    for (const cmd of [
      ...BUILTIN_COMMANDS,
      TRUST_COMMAND_DESCRIPTOR,
      VOICE_COMMAND_DESCRIPTOR
    ]) {
      if (isIrreducibleKernelSlashCommand(cmd.name)) {
        expect(["plugins", "exit"]).toContain(cmd.name)
        continue
      }
      const owner = getSlashCommandOwnerPluginId(cmd.name)
      expect(owner, `expected owning plugin for /${cmd.name}`).toBeDefined()
      const contrib = FIRST_PARTY_SLASH_COMMAND_CONTRIBUTIONS.find(
        (c) => c.descriptor.name === cmd.name
      )
      expect(contrib, `expected programmatic contribution for /${cmd.name}`).toBeDefined()
      expect(contrib?.pluginId).toBe(owner)
    }

    for (const skillName of BUNDLED_SKILL_NAMES) {
      expect(getSlashCommandOwnerPluginId(skillName)).toBe(CORE_PLUGIN_IDS.skills)
    }

    for (const webCmd of [
      ...COMPOSER_BUILTIN_SLASH_COMMANDS,
      ...EXTERNAL_DELEGATE_SLASH_COMMANDS
    ]) {
      expect(
        getSlashCommandOwnerPluginId(webCmd.command),
        `expected owning plugin for composer /${webCmd.command}`
      ).toBeDefined()
    }
  })

  it("reduces registered commands to ONLY ['/plugins', '/exit'] in Bare Model Mode and blocks all TUI, queue, client, and studio bypasses", () => {
    const homeDir = makeTempDir("zc05-home-")
    const cwd = makeTempDir("zc05-cwd-")
    disableAllPlugins({ homeDir })

    const session = new ChatSession(
      {
        provider: "openai-compatible",
        protocol: "openai",
        baseUrl: "http://127.0.0.1:8093/v1",
        model: "local/pq4a"
      },
      undefined,
      [],
      "local",
      undefined,
      undefined,
      cwd,
      undefined,
      { homeDir, trustedWorkspace: true }
    )

    expect(session.getCommandRegistry().listDescriptors().map((d) => d.name)).toEqual([
      "plugins",
      "exit"
    ])
    expect(session.getSlashCommandDescriptors().map((d) => d.name)).toEqual([
      "plugins",
      "exit"
    ])

    // Slash autocomplete shows ONLY /plugins and /exit
    const slashItems = computeAutocompleteItems("/", {
      commands: session.getSlashCommandDescriptors()
    })
    expect(slashItems.map((i) => i.replacement.trim()).sort()).toEqual(["/exit", "/plugins"])

    // Irreducible kernel commands execute normally
    const pluginsRes = session.handleInput("/plugins")
    expect(pluginsRes.kind).toBe("output")
    if (pluginsRes.kind === "output") {
      expect(pluginsRes.openModal).toBe("plugins")
    }
    expect(session.handleInput("/plugin").kind).toBe("output")
    expect(session.handleInput("/exit")).toEqual({ kind: "exit" })
    expect(session.handleInput("/quit")).toEqual({ kind: "exit" })
    expect(session.handleInput("/q")).toEqual({ kind: "exit" })

    // Disabled commands & bundled skills do NOT execute or open modals
    for (const disabled of ["/help", "/status", "/rewind", "/undo", "/usage", "/verify", "/clear"]) {
      const res = session.handleInput(disabled)
      expect(res.kind).toBe("output")
      if (res.kind === "output") {
        expect(res.openModal).toBeUndefined()
        expect(res.openPicker).toBeUndefined()
        expect(res.text).toContain("is disabled")
        expect(res.text).toContain("/plugins")
      }
    }

    // Natural-language workflow prompts do NOT trigger plugin-studio-draft in Bare Model Mode
    const nlPrompt = "Every Monday morning summarize open pull requests and post a report"
    expect(session.handleInput(nlPrompt)).toEqual({
      kind: "prompt",
      prompt: nlPrompt
    })

    // chatApp.ts modal bypass guards return false
    expect(isHostSlashCommandEnabled("rewind", session)).toBe(false)
    expect(isHostSlashCommandEnabled("status", session)).toBe(false)
    expect(isHostSlashCommandEnabled("usage", session)).toBe(false)
    expect(isHostSlashCommandEnabled("plugins", session)).toBe(true)
    expect(isHostSlashCommandEnabled("exit", session)).toBe(true)

    // promptQueue.ts safe-immediate classifier blocks disabled commands while keeping /plugins and /exit immediate
    const activeSlash = session.getSlashCommandDescriptors()
    expect(isSafeImmediateSlashCommand("/status", activeSlash)).toBe(false)
    expect(isSafeImmediateSlashCommand("/help", activeSlash)).toBe(false)
    expect(isSafeImmediateSlashCommand("/rewind list", activeSlash)).toBe(false)
    expect(isSafeImmediateSlashCommand("/plugins", activeSlash)).toBe(true)
    expect(isSafeImmediateSlashCommand("/plugin", activeSlash)).toBe(true)
    expect(isSafeImmediateSlashCommand("/exit", activeSlash)).toBe(true)
    expect(isSafeImmediateSlashCommand("/q", activeSlash)).toBe(true)

    // clientSession.ts blocks disabled commands while preserving /plugins and /exit
    const clientHelp = handleClientSlashInput("/help", {
      getEndpoint: () => session.getEndpoint(),
      setEndpoint: () => {},
      getCatalog: () => [],
      getPermissionMode: () => "ask",
      setPermissionMode: () => {},
      getReasoningEffort: () => "low",
      setReasoningEffort: () => {},
      isPersistentMode: () => false,
      setPersistentMode: () => {},
      isCoordinatorMode: () => false,
      setCoordinatorMode: () => {},
      goalStore: new GoalStore({ sessionId: "zc05-client", persist: false }),
      todoStore: new TodoStore(),
      commands: session.getCommandRegistry().listDescriptors()
    })
    expect(clientHelp.kind).toBe("output")
    if (clientHelp.kind === "output") {
      expect(clientHelp.openModal).toBeUndefined()
      expect(clientHelp.text).toContain("Command '/help' is disabled")
    }

    // Live mid-session restore brings back all default commands & bundled slash skills without restart
    resetDefaultPluginEnablement({ homeDir })
    session.reloadPlugins()
    expect(session.getCommandRegistry().resolve("help")).toBeDefined()
    expect(session.getCommandRegistry().resolve("rewind")).toBeDefined()
    expect(session.getCommandRegistry().resolve("verify")).toBeDefined()
    expect(isHostSlashCommandEnabled("rewind", session)).toBe(true)
    expect(isSafeImmediateSlashCommand("/status", session.getSlashCommandDescriptors())).toBe(true)
  })

  it("supports granular per-plugin slash command & composer filtering", () => {
    const homeDir = makeTempDir("zc05-granular-home-")
    const cwd = makeTempDir("zc05-granular-cwd-")
    fs.mkdirSync(path.join(cwd, ".openagents"), { recursive: true })
    fs.writeFileSync(
      path.join(cwd, ".openagents", "settings.json"),
      JSON.stringify({
        disabledPlugins: [CORE_PLUGIN_IDS.codingHarness, CORE_PLUGIN_IDS.skills]
      }),
      "utf8"
    )

    const session = new ChatSession(
      {
        provider: "openai-compatible",
        protocol: "openai",
        baseUrl: "http://127.0.0.1:8093/v1",
        model: "local/pq4a"
      },
      undefined,
      [],
      "local",
      undefined,
      undefined,
      cwd,
      undefined,
      { homeDir, trustedWorkspace: true }
    )

    const reg = session.getCommandRegistry()
    // Harness & skill commands are off
    expect(reg.resolve("rewind")).toBeUndefined()
    expect(reg.resolve("undo")).toBeUndefined()
    expect(reg.resolve("compact")).toBeUndefined()
    expect(reg.resolve("permissions")).toBeUndefined()
    expect(reg.resolve("skills")).toBeUndefined()
    expect(reg.resolve("verify")).toBeUndefined()
    expect(reg.resolve("simplify")).toBeUndefined()

    // Session & filesystem & kernel commands remain on
    expect(reg.resolve("help")).toBeDefined()
    expect(reg.resolve("model")).toBeDefined()
    expect(reg.resolve("diff")).toBeDefined()
    expect(reg.resolve("plugins")).toBeDefined()
    expect(reg.resolve("exit")).toBeDefined()

    // Web/Desktop OAComposer popover & leading-slash parser respect bareModelMode and enabledPluginIds
    const trigger = detectComposerTrigger("/")!
    expect(
      buildMentionPopoverItems({
        trigger,
        files: [],
        prs: [],
        threads: [],
        models: [],
        bareModelMode: true
      })
    ).toEqual([])
    expect(isComposerSlashCommandEnabled("plan", [])).toBe(false)

    const sessionOnlyComposer = filterComposerSlashCommands(COMPOSER_BUILTIN_SLASH_COMMANDS, [
      CORE_PLUGIN_IDS.sessionCommands
    ])
    expect(sessionOnlyComposer.map((c) => c.command)).toEqual([
      "side",
      "btw",
      "clear",
      "model",
      "settings"
    ])
    expect(isComposerSlashCommandEnabled("plan", [CORE_PLUGIN_IDS.sessionCommands])).toBe(false)
    expect(isComposerSlashCommandEnabled("model", [CORE_PLUGIN_IDS.sessionCommands])).toBe(true)
  })
})
