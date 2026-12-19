import * as fs from "node:fs"
import * as os from "node:os"
import * as path from "node:path"
import { afterEach, describe, expect, it, vi } from "vitest"

vi.mock("electron", () => ({
  app: { getVersion: () => "1.0.0", isPackaged: false, getPath: () => "/tmp" },
  protocol: { isProtocolHandled: () => false, handle: () => {} },
  Notification: { isSupported: () => false },
  safeStorage: { isEncryptionAvailable: () => false },
  shell: { openExternal: async () => {} }
}))
vi.mock("electron-updater", () => ({
  default: {
    autoUpdater: { on: () => {}, checkForUpdates: async () => null, quitAndInstall: () => {} }
  }
}))

import type { DesktopRuntime } from "../desktopRuntime.ts"
import { handleDesktopMessageWithContext } from "./desktopMessageRouter.ts"
import { handleIdeInvokeWithContext } from "./ideInvokeHandlers.ts"
import type { IdeInvokeContext } from "./ipcTypes.ts"
import {
  DESKTOP_SKILLS_CHANNELS,
  createDesktopSkillsBridge,
  isSkillsIdeMethod,
  registerDesktopSkillsIpcHandlers
} from "./skillsIpc.ts"

const tempRoots: Array<string> = []

function makeSandbox() {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "oa-desktop-skills-ipc-")))
  tempRoots.push(root)
  const home = path.join(root, "home")
  const configDir = path.join(home, ".openagents", "psionic-code")
  const repo = path.join(root, "repo")
  const extraDir = path.join(root, "extra-skills")
  fs.mkdirSync(home, { recursive: true })
  fs.mkdirSync(path.join(repo, ".git"), { recursive: true })
  fs.mkdirSync(extraDir, { recursive: true })
  return { root, home, configDir, repo, extraDir }
}

function writeFile(filePath: string, content: string): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true })
  fs.writeFileSync(filePath, content, "utf8")
}

async function waitForCondition(
  predicate: () => boolean,
  timeoutMs = 3_000,
  pollMs = 15
): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (!predicate()) {
    if (Date.now() >= deadline) {
      throw new Error(`Timed out after ${timeoutMs}ms waiting for condition`)
    }
    await new Promise((resolve) => setTimeout(resolve, pollMs))
  }
}

afterEach(() => {
  while (tempRoots.length > 0) {
    const dir = tempRoots.pop()
    if (dir) {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  }
})

describe("Desktop skillsIpc (#14876 CS-07)", () => {
  it("recognizes all colon and slash skills IPC method names", () => {
    expect(isSkillsIdeMethod("skills:list")).toBe(true)
    expect(isSkillsIdeMethod("skills/list")).toBe(true)
    expect(isSkillsIdeMethod("skills:config:write")).toBe(true)
    expect(isSkillsIdeMethod("skills/config/write")).toBe(true)
    expect(isSkillsIdeMethod("skills:extraRoots:set")).toBe(true)
    expect(isSkillsIdeMethod("skills/extraRoots/set")).toBe(true)
    expect(isSkillsIdeMethod("unrelatedMethod")).toBe(false)
  })

  it("handles skills:list, skills:config:write, skills:extraRoots:set, and pushes skills:changed on live SKILL.md mutations", async () => {
    const { home, configDir, repo, extraDir } = makeSandbox()
    writeFile(
      path.join(repo, ".agents", "skills", "desktop-ui-audit", "SKILL.md"),
      "---\nname: desktop-ui-audit\ndescription: Audit desktop views\n---\n# Audit\n"
    )
    writeFile(
      path.join(extraDir, "design-tokens", "SKILL.md"),
      "---\nname: design-tokens\ndescription: Token guidelines\n---\n# Tokens\n"
    )

    const pushedIdeEvents: Array<Record<string, unknown>> = []
    const rpcReplies: Array<{ readonly id: string; readonly result: Record<string, unknown> }> = []

    const skillsBridge = createDesktopSkillsBridge({
      getDefaultCwd: () => repo,
      homeDir: home,
      configDir,
      adminSkillsDir: null,
      managedSettingsPath: null,
      debounceMs: 25,
      onSkillsChanged: (ev) => {
        pushedIdeEvents.push({
          kind: DESKTOP_SKILLS_CHANNELS.changed,
          method: "skills/changed",
          ...ev
        })
      }
    })

    const fakeRuntime = {
      activeCwd: repo,
      authVerified: true,
      localOnlyMode: true,
      prefs: { selectedModel: "psionic/qwen4-35b-a3b" },
      skillsBridge,
      localModels: {
        handleInvoke: async () => null
      },
      windowBus: {
        refreshGitStatusAndPush: async () => ({
          isGitRepo: true,
          cwd: repo,
          branch: "main",
          totalAdditions: 0,
          totalDeletions: 0,
          files: []
        })
      }
    } as unknown as DesktopRuntime

    const ideCtx: IdeInvokeContext = {
      ensureRuntime: () => fakeRuntime,
      pushIdeEventToWeb: (ev) => pushedIdeEvents.push(ev),
      refreshGitStatusAndPush: async () => fakeRuntime.windowBus.refreshGitStatusAndPush(),
      applyWorkingDirectory: () => true,
      pickWorkingDirectory: async () => {},
      handleExportDiagnostics: async () => ({}),
      attachWindowListeners: () => {}
    }

    try {
      // 1. IDE invoke `skills:list`
      const listRes = await handleIdeInvokeWithContext(ideCtx, {
        method: "skills:list",
        params: { cwd: repo }
      })
      expect(listRes["ok"]).toBe(true)
      const initialSkills = listRes["skills"] as Array<{ name: string; enabled: boolean }>
      expect(initialSkills.map((s) => s.name)).toEqual(["desktop-ui-audit"])

      // 2. IDE invoke `skills/config/write`
      const writeRes = await handleIdeInvokeWithContext(ideCtx, {
        method: "skills/config/write",
        params: {
          cwd: repo,
          scope: "project",
          rule: { name: "desktop-ui-audit", enabled: false }
        }
      })
      expect(writeRes).toEqual({
        ok: true,
        effectiveEnabled: false,
        writtenPath: path.join(repo, ".openagents", "settings.json")
      })
      expect(pushedIdeEvents.some((e) => e["kind"] === "skills:changed")).toBe(true)

      const listAfterDisable = await handleIdeInvokeWithContext(ideCtx, {
        method: "skills/list",
        params: { cwd: repo }
      })
      expect(listAfterDisable["skills"]).toEqual([])

      // 3. Message router RPC `skills:extraRoots:set`
      handleDesktopMessageWithContext(
        {
          ensureRuntime: () => fakeRuntime,
          primaryWindow: () => null,
          pushEventToWeb: () => {},
          pushIdeEventToWeb: (ev) => pushedIdeEvents.push(ev),
          pushRpcReplyToWeb: (id, result) => rpcReplies.push({ id, result }),
          pushSubmitAckToWeb: () => {},
          pushAuthLocalOnlyToWeb: () => {},
          pushAuthStateToWeb: () => {},
          pushCwdStateToWeb: () => {},
          verifyAuthStateAsync: async () => {},
          pickWorkingDirectory: async () => {},
          performLogout: async () => {}
        },
        {
          id: "rpc_extra_1",
          method: "skills:extraRoots:set",
          params: { cwd: repo, roots: [extraDir] }
        }
      )
      await waitForCondition(() => rpcReplies.length === 1)
      expect(rpcReplies[0]?.result["ok"]).toBe(true)

      const listWithExtra = await handleIdeInvokeWithContext(ideCtx, {
        method: "skills:list",
        params: { cwd: repo }
      })
      expect((listWithExtra["skills"] as Array<{ name: string }>).map((s) => s.name)).toEqual([
        "design-tokens"
      ])

      // 4. Live filesystem SKILL.md addition pushes `skills:changed`
      const beforeFsEvents = pushedIdeEvents.length
      writeFile(
        path.join(repo, ".agents", "skills", "live-added", "SKILL.md"),
        "---\nname: live-added\ndescription: Added live\n---\n# Live\n"
      )
      await waitForCondition(() => pushedIdeEvents.length > beforeFsEvents)
      const listAfterFs = await handleIdeInvokeWithContext(ideCtx, {
        method: "skills:list",
        params: { cwd: repo }
      })
      expect((listAfterFs["skills"] as Array<{ name: string }>).map((s) => s.name)).toContain(
        "live-added"
      )

      // 5. Direct `ipcMain.handle` registration rejects untrusted sender frames
      const handlers = new Map<
        string,
        (event: unknown, payload?: unknown) => Promise<Record<string, unknown>> | Record<string, unknown>
      >()
      let rejectedChannel: string | undefined
      const unregister = registerDesktopSkillsIpcHandlers(
        {
          removeHandler: (ch) => {
            handlers.delete(ch)
          },
          handle: (ch, fn) => {
            handlers.set(ch, fn as (event: unknown, payload?: unknown) => Record<string, unknown>)
          }
        },
        {
          getBridge: () => skillsBridge,
          onUntrustedSender: (ch) => {
            rejectedChannel = ch
          }
        }
      )
      const untrustedResult = await handlers.get("skills:list")?.(
        { senderFrame: { url: "https://evil.example.com" } },
        { cwd: repo }
      )
      expect(untrustedResult).toEqual({ ok: false, error: "Untrusted sender." })
      expect(rejectedChannel).toBe("skills:list")
      unregister()
      expect(handlers.size).toBe(0)
    } finally {
      skillsBridge.dispose()
    }

    expect(skillsBridge.registry.isDisposed()).toBe(true)
    expect(skillsBridge.registry.getWatcherCount()).toBe(0)
  })
})
