import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { describe, expect, it } from "vitest"
import {
  BUNDLED_SKILL_NAMES,
  createSkillHotReloadWatcher,
  discoverAllSkills,
  discoverSkills,
  expandSkillPrompt,
  readSkillBody,
  type SkillHotReloadEvent
} from "../src/skills/discovery.ts"
import { discoveredSkillToModalItem } from "../src/tui/modals/skillsModal.ts"

function withTempDirs<T>(
  fn: (dirs: { readonly repo: string; readonly home: string }) => Promise<T> | T
): () => Promise<void> {
  return async () => {
    const base = fs.mkdtempSync(path.join(os.tmpdir(), "psionic-w3g-skills-"))
    const repo = path.join(base, "repo")
    const home = path.join(base, "home")
    fs.mkdirSync(repo, { recursive: true })
    fs.mkdirSync(home, { recursive: true })
    try {
      await fn({ repo, home })
    } finally {
      fs.rmSync(base, { recursive: true, force: true })
    }
  }
}

function writeFile(filePath: string, content: string): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true })
  fs.writeFileSync(filePath, content, "utf8")
}

async function waitForCondition(
  predicate: () => boolean,
  timeoutMs: number = 3_000,
  stepMs: number = 25
): Promise<boolean> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (predicate()) return true
    await new Promise((resolve) => setTimeout(resolve, stepMs))
  }
  return predicate()
}

describe("Wave 3G — Curated Bundled Skills & `fs.watch` Hot-Reload", () => {
  it(
    "registers all 7 curated bundled skills via discoverSkills with source:'bundled' and readable bodies",
    withTempDirs(({ repo, home }) => {
      const skills = discoverSkills(repo, { homeDir: home })
      const byName = new Map(skills.map((s) => [s.name, s]))

      expect(BUNDLED_SKILL_NAMES).toEqual([
        "verify",
        "simplify",
        "debug",
        "batch",
        "loop",
        "skill-creator",
        "skill-installer"
      ])

      for (const name of BUNDLED_SKILL_NAMES) {
        const entry = byName.get(name)
        expect(entry, `bundled skill '${name}' should be registered`).toBeDefined()
        expect(entry?.source).toBe("bundled")
        expect(entry?.sourceDir).toBe("<bundled>")
        expect(entry?.description.length).toBeGreaterThan(20)

        const body = readSkillBody(entry!)
        expect(body).toBeDefined()
        expect(body!).toContain(`name: ${name}`)

        const expanded = expandSkillPrompt(entry!, "run check")
        expect(expanded).toContain(`<skill name="${name}"`)
        expect(expanded).toContain("User request: run check")

        // Compatible with SkillsModal classification
        const modalItem = discoveredSkillToModalItem(entry!)
        expect(modalItem.source).toBe("bundled")
      }

      // Legacy discoverAllSkills stays backward-compatible when includeBundled is omitted
      const legacyDefault = discoverAllSkills(repo, { homeDir: home })
      expect(legacyDefault.some((s) => s.name === "verify")).toBe(false)
      const legacyOptIn = discoverAllSkills(repo, { homeDir: home, includeBundled: true })
      expect(legacyOptIn.some((s) => s.name === "verify" && s.source === "bundled")).toBe(true)
    })
  )

  it(
    "allows user/global and workspace skills to override bundled skills of the same name",
    withTempDirs(({ repo, home }) => {
      writeFile(
        path.join(home, ".agents", "skills", "debug", "SKILL.md"),
        "---\nname: debug\ndescription: Custom global debug workflow\n---\n# Global Debug\nCustom global steps."
      )
      writeFile(
        path.join(repo, ".agents", "skills", "verify", "SKILL.md"),
        "---\nname: verify\ndescription: Custom workspace verify workflow\n---\n# Workspace Verify\nRun repo-specific check."
      )

      const skills = discoverSkills(repo, { homeDir: home })
      const verify = skills.find((s) => s.name === "verify")
      const debug = skills.find((s) => s.name === "debug")
      const simplify = skills.find((s) => s.name === "simplify")

      expect(verify?.source).toBe("workspace")
      expect(verify?.description).toBe("Custom workspace verify workflow")
      expect(readSkillBody(verify!)).toContain("Run repo-specific check.")

      expect(debug?.source).toBe("global")
      expect(debug?.description).toBe("Custom global debug workflow")
      expect(readSkillBody(debug!)).toContain("Custom global steps.")

      // Non-overridden bundled skill remains bundled
      expect(simplify?.source).toBe("bundled")
      // No duplicate names
      expect(skills.filter((s) => s.name === "verify")).toHaveLength(1)
      expect(skills.filter((s) => s.name === "debug")).toHaveLength(1)
    })
  )

  it(
    "hot-reloads SKILL.md additions, edits, and removals via debounced fs.watch and cleans up on dispose()",
    withTempDirs(async ({ repo, home }) => {
      const skillsRoot = path.join(repo, ".agents", "skills")
      const initialSkillPath = path.join(skillsRoot, "alpha", "SKILL.md")
      writeFile(
        initialSkillPath,
        "---\nname: alpha\ndescription: Version 1\n---\n# Alpha\nInitial body."
      )

      const events: Array<SkillHotReloadEvent> = []
      const watcher = createSkillHotReloadWatcher({
        cwd: repo,
        homeDir: home,
        debounceMs: 40,
        onReload: (ev) => events.push(ev)
      })

      try {
        expect(watcher.isDisposed()).toBe(false)
        expect(watcher.getWatchedDirs().length).toBeGreaterThanOrEqual(2)
        expect(watcher.getSkills().find((s) => s.name === "alpha")?.description).toBe("Version 1")

        // Allow macOS FSEvents/kqueue directory stream registration to settle under heavy CPU load
        await new Promise((resolve) => setTimeout(resolve, 50))

        // 1. Edit existing SKILL.md (rapid burst should debounce cleanly)
        writeFile(
          initialSkillPath,
          "---\nname: alpha\ndescription: Version 2a\n---\n# Alpha\nUpdated 2a."
        )
        writeFile(
          initialSkillPath,
          "---\nname: alpha\ndescription: Version 2\n---\n# Alpha\nUpdated 2."
        )

        const sawEdit = await waitForCondition(
          () => watcher.getSkills().find((s) => s.name === "alpha")?.description === "Version 2"
        )
        expect(sawEdit).toBe(true)
        expect(events.length).toBeGreaterThanOrEqual(1)

        // 2. Add a brand-new skill directory + SKILL.md
        const betaPath = path.join(skillsRoot, "beta", "SKILL.md")
        writeFile(
          betaPath,
          "---\nname: beta\ndescription: Newly added skill\n---\n# Beta\nFresh instructions."
        )

        const sawAdd = await waitForCondition(() =>
          watcher.getSkills().some((s) => s.name === "beta" && s.description === "Newly added skill")
        )
        expect(sawAdd).toBe(true)

        // 3. Remove skill directory
        fs.rmSync(path.dirname(betaPath), { recursive: true, force: true })
        const sawRemove = await waitForCondition(
          () => !watcher.getSkills().some((s) => s.name === "beta")
        )
        expect(sawRemove).toBe(true)

        // 4. dispose() stops all watchers and suppresses subsequent callbacks
        const countBeforeDispose = events.length
        watcher.dispose()
        watcher.dispose() // idempotent
        expect(watcher.isDisposed()).toBe(true)
        expect(watcher.getWatchedDirs()).toEqual([])

        writeFile(
          initialSkillPath,
          "---\nname: alpha\ndescription: Version 3 after dispose\n---\n# Alpha\nIgnored."
        )
        await new Promise((resolve) => setTimeout(resolve, 120))
        expect(events.length).toBe(countBeforeDispose)
      } finally {
        watcher.dispose()
      }
    })
  )
})
