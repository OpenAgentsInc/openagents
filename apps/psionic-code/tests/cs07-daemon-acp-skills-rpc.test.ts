import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import * as Effect from "effect/Effect"
import { afterEach, describe, expect, it } from "vitest"
import {
  makeAcpClient,
  makeMemoryAcpTransportPair,
  type AcpSkillsChangedNotification
} from "@openagentsinc/effect-acp"
import {
  PsionicDaemonClient,
  PsionicDaemonServer,
  type DaemonSkillsChangedEvent
} from "../src/daemon/index.ts"
import { createPsionicAcpServer } from "../src/modes/acp.ts"

const tempRoots: Array<string> = []

function makeSandbox(prefix: string) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)))
  tempRoots.push(root)
  const home = path.join(root, "home")
  const configDir = path.join(home, ".openagents", "psionic-code")
  const daemonDir = path.join(root, "daemon")
  const repo = path.join(root, "repo")
  const extraRoot = path.join(root, "extra-skills")
  fs.mkdirSync(home, { recursive: true })
  fs.mkdirSync(daemonDir, { recursive: true })
  fs.mkdirSync(path.join(repo, ".git"), { recursive: true })
  fs.mkdirSync(extraRoot, { recursive: true })
  return { root, home, configDir, daemonDir, repo, extraRoot }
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
    const d = tempRoots.pop()
    if (d) {
      fs.rmSync(d, { recursive: true, force: true })
    }
  }
})

describe("CS-07 (#14876) — Daemon & ACP Skills RPCs (`skills/list`, `skills/config/write`, `skills/extraRoots/set`, `skills/changed`)", () => {
  it("serves skills/list, skills/config/write, skills/extraRoots/set, and live SSE skills/changed over PsionicDaemonServer + PsionicDaemonClient", async () => {
    const { home, configDir, daemonDir, repo, extraRoot } = makeSandbox("oa-cs07-daemon-")
    writeFile(
      path.join(repo, ".agents", "skills", "repo-lint", "SKILL.md"),
      "---\nname: repo-lint\ndescription: Workspace lint helper\n---\n# Lint\n"
    )
    writeFile(
      path.join(extraRoot, "team-playbook", "SKILL.md"),
      "---\nname: team-playbook\ndescription: Shared team playbook\n---\n# Playbook\n"
    )

    const daemon = new PsionicDaemonServer({
      daemonDir,
      port: 0,
      defaultCwd: repo,
      homeDir: home,
      configDir,
      adminSkillsDir: null,
      managedSettingsPath: null,
      skillsDebounceMs: 25
    })
    const state = await daemon.start()
    const client = new PsionicDaemonClient({
      url: state.url,
      token: state.token,
      directory: repo
    })

    const sseEvents: Array<DaemonSkillsChangedEvent> = []
    const stream = client.subscribeSkillsChanged({
      cwd: repo,
      onEvent: (ev) => sseEvents.push(ev)
    })

    try {
      await stream.ready

      // 1. Initial skills/list includes workspace skill + bundled skills
      const initial = await client.listSkills({ cwd: repo })
      expect(initial.skills.some((s) => s.name === "repo-lint" && s.source === "workspace")).toBe(
        true
      )
      expect(initial.skills.some((s) => s.name === "verify" && s.source === "bundled")).toBe(true)

      // 2. Atomic skills/config/write disables `repo-lint` in project settings and emits SSE skills/changed
      const writeRes = await client.writeSkillConfig({
        cwd: repo,
        scope: "project",
        rule: { name: "repo-lint", enabled: false }
      })
      expect(writeRes.effectiveEnabled).toBe(false)
      expect(writeRes.writtenPath).toBe(path.join(repo, ".openagents", "settings.json"))
      await waitForCondition(() => sseEvents.length >= 1)

      const afterDisable = await client.listSkills({ cwd: repo })
      expect(afterDisable.skills.some((s) => s.name === "repo-lint")).toBe(false)

      const withDisabled = await client.listSkills({ cwd: repo, includeDisabled: true })
      expect(withDisabled.skills.find((s) => s.name === "repo-lint")?.enabled).toBe(false)

      // 3. skills/extraRoots/set adds `extraRoot` and emits SSE skills/changed
      const prevEventsBeforeExtra = sseEvents.length
      const rootsRes = await client.setSkillExtraRoots({
        cwd: repo,
        roots: [extraRoot]
      })
      expect(rootsRes.roots).toHaveLength(1)
      await waitForCondition(() => sseEvents.length > prevEventsBeforeExtra)

      const withExtra = await client.listSkills({ cwd: repo })
      expect(withExtra.skills.some((s) => s.name === "team-playbook")).toBe(true)

      // 4. Real filesystem SKILL.md creation emits debounced SSE skills/changed and invalidates cache
      const prevEventsBeforeFs = sseEvents.length
      writeFile(
        path.join(repo, ".agents", "skills", "hot-reload-skill", "SKILL.md"),
        "---\nname: hot-reload-skill\ndescription: Added live on disk\n---\n# Hot\n"
      )
      await waitForCondition(() => sseEvents.length > prevEventsBeforeFs)

      const afterFsAdd = await client.listSkills({ cwd: repo })
      expect(afterFsAdd.skills.some((s) => s.name === "hot-reload-skill")).toBe(true)
    } finally {
      stream.disconnect()
      await stream.closed
      await daemon.stop()
    }
  })

  it("serves skills/list, skills/config/write, skills/extraRoots/set, and forwards skills/changed JSON-RPC notifications over Psionic ACP server", async () => {
    const { home, configDir, repo, extraRoot } = makeSandbox("oa-cs07-acp-")
    writeFile(
      path.join(repo, ".agents", "skills", "acp-skill", "SKILL.md"),
      "---\nname: acp-skill\ndescription: ACP workspace skill v1\n---\n# v1\n"
    )
    writeFile(
      path.join(extraRoot, "acp-extra", "SKILL.md"),
      "---\nname: acp-extra\ndescription: ACP extra root skill\n---\n# Extra\n"
    )

    const receivedNotifications: Array<AcpSkillsChangedNotification> = []

    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const pair = yield* makeMemoryAcpTransportPair()
          yield* createPsionicAcpServer(pair.server, {
            cwd: repo,
            homeDir: home,
            configDir,
            adminSkillsDir: null,
            managedSettingsPath: null,
            skillsDebounceMs: 25,
            standalone: true
          })

          const client = yield* makeAcpClient(pair.client, {
            onSkillsChanged: (ev) => {
              receivedNotifications.push(ev)
            }
          })

          yield* client.initialize({
            clientInfo: { name: "cs07-ide", version: "1.0.0" }
          })

          // 1. skills/list
          const listed1 = yield* client.skills.list({ cwd: repo })
          expect(listed1.skills.find((s) => s.name === "acp-skill")?.description).toBe(
            "ACP workspace skill v1"
          )

          // 2. skills/config/write -> disables bundled `loop` skill in local scope
          const cfgWrite = yield* client.skills.writeConfig({
            cwd: repo,
            scope: "local",
            rule: { name: "loop", enabled: false }
          })
          expect(cfgWrite.effectiveEnabled).toBe(false)
          expect(cfgWrite.writtenPath).toBe(
            path.join(repo, ".openagents", "settings.local.json")
          )

          yield* Effect.promise(() => waitForCondition(() => receivedNotifications.length >= 1))
          const listedAfterCfg = yield* client.skills.list({ cwd: repo })
          expect(listedAfterCfg.skills.some((s) => s.name === "loop")).toBe(false)

          // 3. skills/extraRoots/set
          const prevCountBeforeExtra = receivedNotifications.length
          const setRoots = yield* client.skills.setExtraRoots({
            cwd: repo,
            roots: [extraRoot]
          })
          expect(setRoots.roots).toHaveLength(1)
          yield* Effect.promise(() =>
            waitForCondition(() => receivedNotifications.length > prevCountBeforeExtra)
          )

          const listedWithExtra = yield* client.skills.list({ cwd: repo })
          expect(listedWithExtra.skills.some((s) => s.name === "acp-extra")).toBe(true)

          // 4. Real filesystem edit on `acp-skill/SKILL.md` forwards `skills/changed` notification
          const prevCountBeforeEdit = receivedNotifications.length
          writeFile(
            path.join(repo, ".agents", "skills", "acp-skill", "SKILL.md"),
            "---\nname: acp-skill\ndescription: ACP workspace skill v2\n---\n# v2\n"
          )
          yield* Effect.promise(() =>
            waitForCondition(() => receivedNotifications.length > prevCountBeforeEdit)
          )

          const listedAfterEdit = yield* client.skills.list({ cwd: repo })
          expect(listedAfterEdit.skills.find((s) => s.name === "acp-skill")?.description).toBe(
            "ACP workspace skill v2"
          )
        })
      )
    )
  })
})
