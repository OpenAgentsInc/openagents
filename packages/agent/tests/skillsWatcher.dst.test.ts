/**
 * Vitest DST suite (`vitest.tear.config.ts`, `tearVitestPlugin({ failOnLeakedTimers: true })`)
 * for debounced `SkillsWatcher` and `SkillsRegistryService` timer hygiene (`#14876` CS-07).
 */
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { dst } from "@anomaly/tear/vitest"
import * as Effect from "effect/Effect"
import * as Exit from "effect/Exit"
import * as Scope from "effect/Scope"
import { afterEach, describe, expect, it } from "vitest"
import {
  createSkillsWatcher,
  makeSkillsRegistryService,
  makeSkillsWatcherScoped,
  type SkillsChangedEvent
} from "../src/skills/index.ts"

const tempDirs: Array<string> = []

function makeDstSandbox() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "oa-skills-dst-"))
  tempDirs.push(root)
  const home = path.join(root, "home")
  const configDir = path.join(home, ".openagents", "psionic-code")
  const repoA = path.join(root, "repo-a")
  const repoB = path.join(root, "repo-b")
  const extraDir = path.join(root, "extra-skills")
  fs.mkdirSync(home, { recursive: true })
  fs.mkdirSync(path.join(repoA, ".git"), { recursive: true })
  fs.mkdirSync(path.join(repoB, ".git"), { recursive: true })
  fs.mkdirSync(path.join(extraDir, "shared-skill"), { recursive: true })
  fs.writeFileSync(
    path.join(extraDir, "shared-skill", "SKILL.md"),
    "---\nname: shared-skill\ndescription: Shared DST skill\n---\n# Shared\n",
    "utf8"
  )
  return { root, home, configDir, repoA, repoB, extraDir }
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const d = tempDirs.pop()
    if (d) {
      fs.rmSync(d, { recursive: true, force: true })
    }
  }
})

describe("SkillsWatcher & SkillsRegistryService timer hygiene under Tear DST (#14876 CS-07)", () => {
  it("coalesces rapid change bursts into one debounced event and leaves zero pending timers", async () => {
    const { home, repoA } = makeDstSandbox()
    const received: Array<SkillsChangedEvent> = []

    const watcher = createSkillsWatcher({
      cwd: repoA,
      homeDir: home,
      adminSkillsDir: null,
      managedSettingsPath: null,
      debounceMs: 250,
      watchFs: false
    })
    watcher.subscribe((ev) => {
      received.push(ev)
    })

    // Fire 20 rapid simulated SKILL.md mutations spaced 20ms apart (< 250ms debounce window)
    for (let i = 0; i < 20; i += 1) {
      watcher.notifyChange(path.join(repoA, ".agents", "skills", `skill-${i}`, "SKILL.md"))
      expect(dst.pendingTimerCount()).toBe(1)
      await dst.advanceMs(20)
      expect(received).toHaveLength(0)
    }

    // Advance virtual clock past the 250ms quiet window
    await dst.advanceMs(250)
    expect(received).toHaveLength(1)
    expect(received[0]?.revision).toBe(1)
    expect(received[0]?.changedPath).toContain("skill-19")
    expect(dst.pendingTimerCount()).toBe(0)

    watcher.dispose()
    expect(dst.pendingTimerCount()).toBe(0)
  })

  it("cancels in-flight debounce timers immediately on mid-debounce dispose() with zero leaked timers", async () => {
    const { home, repoA } = makeDstSandbox()
    const received: Array<SkillsChangedEvent> = []

    const watcher = createSkillsWatcher({
      cwd: repoA,
      homeDir: home,
      adminSkillsDir: null,
      managedSettingsPath: null,
      debounceMs: 500,
      watchFs: false
    })
    watcher.subscribe((ev) => received.push(ev))

    watcher.notifyChange(path.join(repoA, ".agents", "skills", "pending", "SKILL.md"))
    expect(watcher.hasPendingDebounce()).toBe(true)
    expect(dst.pendingTimerCount()).toBe(1)

    await dst.advanceMs(120)
    expect(received).toHaveLength(0)

    // Dispose mid-debounce: pending timer must be cleared immediately
    watcher.dispose()
    expect(watcher.hasPendingDebounce()).toBe(false)
    expect(dst.pendingTimerCount()).toBe(0)

    await dst.runAllTimers()
    expect(received).toHaveLength(0)
    expect(dst.pendingTimerCount()).toBe(0)
  })

  it("cleans up Effect Scope-managed SkillsRegistryService & SkillsWatcher across bursts, setExtraRoots, and writeConfigRule with zero leaked timers", async () => {
    const { home, configDir, repoA, repoB, extraDir } = makeDstSandbox()
    const events: Array<SkillsChangedEvent> = []

    const scope = Effect.runSync(Scope.make())
    const service = await Effect.runPromise(
      makeSkillsRegistryService({
        defaultCwd: repoA,
        homeDir: home,
        configDir,
        adminSkillsDir: null,
        managedSettingsPath: null,
        debounceMs: 300,
        watchFs: false
      }).pipe(Scope.provide(scope))
    )
    const scopedWatcher = await Effect.runPromise(
      makeSkillsWatcherScoped({
        cwd: repoB,
        homeDir: home,
        adminSkillsDir: null,
        managedSettingsPath: null,
        debounceMs: 400,
        watchFs: false
      }).pipe(Scope.provide(scope))
    )

    service.addChangeListener((ev) => events.push(ev))

    // Interleave setExtraRoots + writeConfigRule + listSkills + simulated FS burst
    const setRootsRes = await Effect.runPromise(
      service.setExtraRoots({ cwd: repoA, roots: [extraDir] })
    )
    expect(setRootsRes.roots).toHaveLength(1)

    const listedBeforeDisable = await Effect.runPromise(service.listSkills({ cwd: repoA }))
    expect(listedBeforeDisable.skills.map((s) => s.name)).toEqual(["shared-skill"])

    const writeRes = await Effect.runPromise(
      service.writeConfigRule({
        cwd: repoA,
        scope: "project",
        rule: { name: "shared-skill", enabled: false }
      })
    )
    expect(writeRes.effectiveEnabled).toBe(false)

    const listedAfterDisable = await Effect.runPromise(service.listSkills({ cwd: repoA }))
    expect(listedAfterDisable.skills).toEqual([])

    // Queue pending debounce timers on both the registry's watcher and the standalone scoped watcher
    const regWatcher = await Effect.runPromise(service.watch(repoA))
    regWatcher.notifyChange(path.join(extraDir, "shared-skill", "SKILL.md"))
    scopedWatcher.notifyChange(path.join(repoB, ".agents", "skills", "other", "SKILL.md"))
    expect(dst.pendingTimerCount()).toBe(2)

    await dst.advanceMs(50)
    expect(dst.pendingTimerCount()).toBe(2)

    // Close the Effect Scope mid-debounce — both timers must be cancelled immediately
    await Effect.runPromise(Scope.close(scope, Exit.void))
    expect(dst.pendingTimerCount()).toBe(0)
    expect(regWatcher.isDisposed()).toBe(true)
    expect(scopedWatcher.isDisposed()).toBe(true)

    const eventCountAtClose = events.length
    await dst.runAllTimers()
    expect(events.length).toBe(eventCountAtClose)
    expect(dst.pendingTimerCount()).toBe(0)
  })
})
