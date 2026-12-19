import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { afterEach, describe, expect, it } from "vitest"
import {
  SkillConfigWriteError,
  createSkillsRegistry,
  createSkillsWatcher,
  writeSkillConfigRule,
  type SkillsChangedEvent
} from "../src/skills/index.ts"

const tempRoots: Array<string> = []

function makeSandbox() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "oa-skills-watcher-"))
  tempRoots.push(root)
  const home = path.join(root, "home")
  const configDir = path.join(home, ".openagents", "psionic-code")
  const repo = path.join(root, "repo")
  fs.mkdirSync(home, { recursive: true })
  fs.mkdirSync(path.join(repo, ".git"), { recursive: true })
  return { root, home, configDir, repo }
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

describe("Debounced SkillsWatcher, SkillsRegistry & writeSkillConfigRule (#14876 CS-07)", () => {
  it("emits debounced SkillsChangedEvent and invalidates listSkills cache on real SKILL.md add, edit, and delete (even when .agents/skills starts missing)", async () => {
    const { home, configDir, repo } = makeSandbox()
    const events: Array<SkillsChangedEvent> = []

    const registry = createSkillsRegistry({
      defaultCwd: repo,
      homeDir: home,
      configDir,
      adminSkillsDir: null,
      managedSettingsPath: null,
      debounceMs: 30
    })
    registry.onChanged((ev) => {
      events.push(ev)
    })

    try {
      // Initial list populates cache on an empty repo where `.agents/skills` does not exist yet
      const initial = registry.listSkills({ cwd: repo })
      expect(initial.skills).toEqual([])
      expect(registry.getCacheSize()).toBe(1)

      // 1. Add SKILL.md + sidecar
      const skillDir = path.join(repo, ".agents", "skills", "alpha-deploy")
      const skillMd = path.join(skillDir, "SKILL.md")
      writeFile(
        skillMd,
        "---\nname: alpha-deploy\ndescription: Initial deploy skill\nwhen_to_use: Deploying v1\n---\n# Alpha\n"
      )
      writeFile(
        path.join(skillDir, "agents", "openai.yaml"),
        'interface:\n  display_name: "Alpha Deploy"\n  short_description: "Deploy v1"\n'
      )

      await waitForCondition(() => events.length >= 1)
      const afterAdd = registry.listSkills({ cwd: repo })
      expect(afterAdd.skills).toHaveLength(1)
      expect(afterAdd.skills[0]).toMatchObject({
        name: "alpha-deploy",
        description: "Initial deploy skill",
        displayName: "Alpha Deploy",
        shortDescription: "Deploy v1",
        scope: "workspace",
        source: "workspace",
        enabled: true
      })

      // 2. Edit SKILL.md
      const prevCountBeforeEdit = events.length
      writeFile(
        skillMd,
        "---\nname: alpha-deploy\ndescription: Updated deploy skill v2\n---\n# Alpha v2\n"
      )

      await waitForCondition(() => events.length > prevCountBeforeEdit)
      const afterEdit = registry.listSkills({ cwd: repo })
      expect(afterEdit.skills).toHaveLength(1)
      expect(afterEdit.skills[0]?.description).toBe("Updated deploy skill v2")

      // 3. Delete SKILL.md / directory
      const prevCountBeforeDelete = events.length
      fs.rmSync(skillDir, { recursive: true, force: true })

      await waitForCondition(() => events.length > prevCountBeforeDelete)
      const afterDelete = registry.listSkills({ cwd: repo })
      expect(afterDelete.skills).toEqual([])

      // Verify monotonic revisions
      for (let i = 1; i < events.length; i += 1) {
        expect(events[i]!.revision).toBeGreaterThan(events[i - 1]!.revision)
      }
    } finally {
      registry.dispose()
    }

    expect(registry.isDisposed()).toBe(true)
    expect(registry.getWatcherCount()).toBe(0)
    expect(registry.getCacheSize()).toBe(0)
  })

  it("writes user, project, and local skills.rules atomically with .bak rotation and layered precedence", () => {
    const { home, configDir, repo } = makeSandbox()
    const projectSettings = path.join(repo, ".openagents", "settings.json")
    writeFile(
      projectSettings,
      JSON.stringify({ schemaVersion: 2, model: "psionic/qwen4-35b-a3b" }, null, 2)
    )

    // User layer disables `lint-check`
    const userRes = writeSkillConfigRule({
      cwd: repo,
      scope: "user",
      rule: { name: "lint-check", enabled: false },
      homeDir: home,
      configDir,
      managedSettingsPath: null
    })
    expect(userRes.effectiveEnabled).toBe(false)
    expect(userRes.writtenPath).toBe(path.join(configDir, "settings.json"))

    // Project layer enables `lint-check` (overrides user layer) and preserves existing keys + creates `.bak`
    const projRes = writeSkillConfigRule({
      cwd: repo,
      scope: "project",
      rule: { name: "lint-check", enabled: true },
      homeDir: home,
      configDir,
      managedSettingsPath: null
    })
    expect(projRes.effectiveEnabled).toBe(true)
    expect(projRes.writtenPath).toBe(projectSettings)
    expect(fs.existsSync(`${projectSettings}.bak`)).toBe(true)

    const parsedProject = JSON.parse(fs.readFileSync(projectSettings, "utf8")) as {
      schemaVersion?: number
      model?: string
      skills?: { rules?: Array<{ name?: string; enabled: boolean }> }
    }
    expect(parsedProject.model).toBe("psionic/qwen4-35b-a3b")
    expect(parsedProject.skills?.rules).toEqual([{ name: "lint-check", enabled: true }])

    // Updating the same rule in project layer replaces in place without duplicate bloat
    const projRes2 = writeSkillConfigRule({
      cwd: repo,
      scope: "project",
      rule: { name: "lint-check", enabled: false },
      homeDir: home,
      configDir,
      managedSettingsPath: null
    })
    expect(projRes2.effectiveEnabled).toBe(false)
    const parsedProject2 = JSON.parse(fs.readFileSync(projectSettings, "utf8")) as {
      skills?: { rules?: Array<{ name?: string; enabled: boolean }> }
    }
    expect(parsedProject2.skills?.rules).toEqual([{ name: "lint-check", enabled: false }])

    // Local layer overrides project layer; subsequent user write reflects local override in effectiveEnabled
    const localRes = writeSkillConfigRule({
      cwd: repo,
      scope: "local",
      rule: { name: "lint-check", enabled: true },
      homeDir: home,
      configDir,
      managedSettingsPath: null
    })
    expect(localRes.effectiveEnabled).toBe(true)

    const userDisableWhileLocalEnabled = writeSkillConfigRule({
      cwd: repo,
      scope: "user",
      rule: { name: "lint-check", enabled: false },
      homeDir: home,
      configDir,
      managedSettingsPath: null
    })
    expect(userDisableWhileLocalEnabled.effectiveEnabled).toBe(true)

    // Reject empty selector
    expect(() =>
      writeSkillConfigRule({
        cwd: repo,
        scope: "project",
        rule: { enabled: false },
        homeDir: home,
        configDir,
        managedSettingsPath: null
      })
    ).toThrow(SkillConfigWriteError)
  })

  it("supports setExtraRoots live updates and stops emitting events after watcher.dispose()", async () => {
    const { home, configDir, repo } = makeSandbox()
    const extraDir = path.join(repo, "..", "shared-extra-skills")
    writeFile(
      path.join(extraDir, "custom-extra", "SKILL.md"),
      "---\nname: custom-extra\ndescription: Extra root skill\n---\nBody\n"
    )

    const events: Array<SkillsChangedEvent> = []
    const registry = createSkillsRegistry({
      defaultCwd: repo,
      homeDir: home,
      configDir,
      adminSkillsDir: null,
      managedSettingsPath: null,
      debounceMs: 25
    })
    registry.onChanged((ev) => events.push(ev))

    try {
      expect(registry.listSkills({ cwd: repo }).skills).toEqual([])

      const setRes = registry.setExtraRoots({ cwd: repo, roots: [extraDir] })
      expect(setRes.roots).toHaveLength(1)
      expect(events).toHaveLength(1)

      const listed = registry.listSkills({ cwd: repo })
      expect(listed.skills.map((s) => s.name)).toEqual(["custom-extra"])

      // Direct SkillsWatcher dispose prevents any further notifications
      const standaloneWatcher = createSkillsWatcher({
        cwd: repo,
        homeDir: home,
        adminSkillsDir: null,
        debounceMs: 25,
        watchFs: false
      })
      const standaloneEvents: Array<SkillsChangedEvent> = []
      standaloneWatcher.subscribe((ev) => standaloneEvents.push(ev))
      standaloneWatcher.notifyChange("/fake/SKILL.md")
      expect(standaloneWatcher.hasPendingDebounce()).toBe(true)
      standaloneWatcher.dispose()
      expect(standaloneWatcher.hasPendingDebounce()).toBe(false)
      await new Promise((r) => setTimeout(r, 50))
      expect(standaloneEvents).toEqual([])
    } finally {
      registry.dispose()
    }
  })
})
