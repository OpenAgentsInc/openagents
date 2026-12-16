import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { afterEach, describe, expect, it } from "vitest"
import {
  PermissionsModalController,
  createPermissionsModalDescriptor,
  persistWorkspaceDirectoryToSettings,
  removePermissionRuleFromSettings,
  type PermissionsModalMutation
} from "../src/tui/permissionsModal.ts"
import type { ModalKeyInput } from "../src/tui/modalPrimitives.ts"
import {
  loadPersistedPermissionRules,
  resolvePermissionSettingsFilePath,
  type PermissionRule
} from "../src/chat/permissions.ts"

function k(
  name: string,
  opts: Partial<Omit<ModalKeyInput, "name">> = {}
): ModalKeyInput {
  return {
    name,
    sequence: opts.sequence ?? (name.length === 1 ? name : ""),
    ctrl: opts.ctrl ?? false,
    meta: opts.meta ?? false,
    shift: opts.shift ?? false
  }
}

const tempDirs: Array<string> = []

function makeTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "oa-w3a-perms-"))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

describe("Wave 3A — 5-tab /permissions modal (Allow | Ask | Deny | Workspace | Mode)", () => {
  it("supports full rule Add / Edit / Delete CRUD across scopes with disk persistence & policy read-only protection", () => {
    const root = makeTempDir()
    const cwd = path.join(root, "repo")
    const homeDir = path.join(root, "home")
    fs.mkdirSync(cwd, { recursive: true })
    fs.mkdirSync(homeDir, { recursive: true })

    const initialRules: ReadonlyArray<PermissionRule> = [
      { toolName: "bash", pattern: "rm -rf /*", behavior: "deny", source: "policy" },
      { toolName: "read", behavior: "allow", source: "cli" }
    ]

    const mutations: Array<PermissionsModalMutation> = []
    const ctrl = new PermissionsModalController({
      cwd,
      homeDir,
      currentMode: "auto",
      rules: initialRules,
      persistToDisk: true,
      onMutation: (m) => mutations.push(m)
    })

    // Verify exact 5 tabs
    expect(ctrl.getTabbedFrame().tabs.map((t) => t.id)).toEqual([
      "allow",
      "ask",
      "deny",
      "workspace",
      "mode"
    ])

    // 1. Add an Allow rule in `localSettings` scope (`a` -> type `bash:git status*` -> Enter)
    ctrl.handleKey(k("a"))
    expect(ctrl.getState().inputMode.kind).toBe("rule-form")
    for (const ch of "bash:git status*") {
      ctrl.handleKey(k(ch === " " ? "space" : ch, { sequence: ch }))
    }
    ctrl.handleKey(k("return"))

    const allowRules = ctrl.getVisibleRulesForTab("allow")
    expect(allowRules.map((r) => r.spec)).toContain("bash:git status*")

    // Verify persisted to `.psionic/settings.local.json`
    const loadedAfterAdd = loadPersistedPermissionRules({ cwd, homeDir, trustedWorkspace: true })
    expect(
      loadedAfterAdd.some(
        (r) => r.toolName === "bash" && r.pattern === "git status*" && r.behavior === "allow"
      )
    ).toBe(true)

    // 2. Edit the newly added rule and move it to `projectSettings` via `Tab`
    ctrl.handleKey(k("down")) // move to `bash:git status*`
    ctrl.handleKey(k("e"))
    expect(ctrl.getState().inputMode.kind).toBe("rule-form")
    ctrl.handleKey(k("tab")) // localSettings -> projectSettings
    ctrl.handleKey(k("u", { ctrl: true }))
    for (const ch of "bash:git diff*") {
      ctrl.handleKey(k(ch === " " ? "space" : ch, { sequence: ch }))
    }
    ctrl.handleKey(k("return"))

    const loadedAfterEdit = loadPersistedPermissionRules({ cwd, homeDir, trustedWorkspace: true })
    expect(
      loadedAfterEdit.some(
        (r) =>
          r.toolName === "bash" &&
          r.pattern === "git diff*" &&
          r.source === "projectSettings"
      )
    ).toBe(true)
    expect(
      loadedAfterEdit.some((r) => r.toolName === "bash" && r.pattern === "git status*")
    ).toBe(false)

    // 3. Delete rule with confirmation (`d` -> `y`)
    ctrl.handleKey(k("d"))
    expect(ctrl.getState().inputMode.kind).toBe("confirm-delete-rule")
    ctrl.handleKey(k("y"))
    expect(ctrl.getVisibleRulesForTab("allow").map((r) => r.spec)).not.toContain("bash:git diff*")

    const loadedAfterDelete = loadPersistedPermissionRules({ cwd, homeDir, trustedWorkspace: true })
    expect(
      loadedAfterDelete.some((r) => r.toolName === "bash" && r.pattern === "git diff*")
    ).toBe(false)

    // 4. Switch to Deny tab (`3`) and verify policy rule is read-only
    ctrl.handleKey(k("3"))
    expect(ctrl.getState().activeTab).toBe("deny")
    ctrl.handleKey(k("e"))
    expect(ctrl.getState().inputMode.kind).toBe("browse")
    expect(ctrl.getState().notice).toContain("read-only")
    ctrl.handleKey(k("d"))
    expect(ctrl.getState().inputMode.kind).toBe("browse")
    expect(ctrl.getState().notice).toContain("cannot be deleted")

    expect(mutations.map((m) => m.kind)).toEqual(["add-rule", "edit-rule", "delete-rule"])
  })

  it("manages Workspace additional directories (--add-dir / /add-dir) and switches Mode live", () => {
    const root = makeTempDir()
    const cwd = path.join(root, "repo")
    const extraDir = path.join(root, "shared-libs")
    const homeDir = path.join(root, "home")
    fs.mkdirSync(cwd, { recursive: true })
    fs.mkdirSync(extraDir, { recursive: true })
    fs.mkdirSync(homeDir, { recursive: true })

    const { controller, descriptor } = createPermissionsModalDescriptor({
      cwd,
      homeDir,
      initialTab: "workspace",
      currentMode: "auto",
      rules: [],
      persistToDisk: true
    })

    // Primary cwd is readonly and cannot be deleted
    descriptor.handleKey(k("d"))
    expect(controller.getState().notice).toContain("Primary workspace")

    // Add additional workspace directory via `a`
    descriptor.handleKey(k("a"))
    expect(controller.getState().inputMode.kind).toBe("add-dir-form")
    for (const ch of "../shared-libs") {
      descriptor.handleKey(k(ch))
    }
    descriptor.handleKey(k("return"))

    expect(controller.getState().workspaceDirs.map((d) => d.path)).toContain(path.resolve(extraDir))

    const settingsPath = resolvePermissionSettingsFilePath({
      cwd,
      homeDir,
      scope: "localSettings"
    })
    const savedJson = JSON.parse(fs.readFileSync(settingsPath, "utf8")) as {
      permissions?: { additionalDirectories?: Array<string> }
    }
    expect(savedJson.permissions?.additionalDirectories).toContain(path.resolve(extraDir))

    // Remove the additional directory with confirmation (`d` -> `y`)
    descriptor.handleKey(k("d"))
    expect(controller.getState().inputMode.kind).toBe("confirm-remove-dir")
    descriptor.handleKey(k("y"))
    expect(controller.getState().workspaceDirs.map((d) => d.path)).not.toContain(path.resolve(extraDir))

    // Switch to Mode tab (`5`) and select `acceptEdits`
    descriptor.handleKey(k("5"))
    expect(controller.getState().activeTab).toBe("mode")
    // Move to index 4 (`acceptEdits`)
    descriptor.handleKey(k("home"))
    for (let i = 0; i < 4; i += 1) {
      descriptor.handleKey(k("down"))
    }
    descriptor.handleKey(k("return"))
    expect(controller.getState().currentMode).toBe("acceptEdits")

    // Close modal and verify structured result
    const closed = descriptor.handleKey(k("escape"))
    expect(closed.handled && closed.close).toBe(true)

    // Verify direct helpers are idempotent
    expect(
      removePermissionRuleFromSettings({
        cwd,
        homeDir,
        scope: "userSettings",
        rule: { toolName: "bash", behavior: "allow", source: "userSettings" }
      }).removed
    ).toBe(false)
    expect(
      persistWorkspaceDirectoryToSettings({
        cwd,
        homeDir,
        scope: "userSettings",
        directory: extraDir,
        action: "add"
      }).changed
    ).toBe(true)
  })
})
