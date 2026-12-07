import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { describe, expect, it } from "vitest"
import { createLocalMemoryBridge } from "./localMemoryBridge.ts"
import { discoverLocalEnvironments } from "./localEnvironmentsProvider.ts"
import { createLocalProjectsStore } from "./localProjectsStore.ts"

describe("Local-First Parity Stores (Wave T3, #14461)", () => {
  it("persists Local Projects, Library artifacts, Work checklist, and Local Routines offline at $0.00", () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "oa-local-projects-"))
    try {
      const dbPath = path.join(tmp, "projects.sqlite")
      const store = createLocalProjectsStore(dbPath)

      const proj = store.createProject({
        name: "Two-Track Core",
        folders: ["/tmp/repo-a", "/tmp/repo-b", "/tmp/repo-a"],
        instructions: "Always keep local mode $0.00."
      })
      expect(proj.folders).toEqual(["/tmp/repo-a", "/tmp/repo-b"])
      expect(proj.syncState).toBe("local_only")

      const lib1 = store.upsertLibraryItem({
        projectId: proj.projectId,
        title: "Architecture Canvas",
        kind: "artifact",
        content: "<div>canvas v1</div>"
      })
      expect(lib1.revision).toBe(1)
      expect(lib1.mimeType).toBe("text/html;profile=mcp-app")

      const lib2 = store.upsertLibraryItem({
        itemId: lib1.itemId,
        projectId: proj.projectId,
        title: "Architecture Canvas",
        kind: "artifact",
        content: "<div>canvas v2</div>"
      })
      expect(lib2.revision).toBe(2)

      const work = store.upsertWorkItem({
        projectId: proj.projectId,
        title: "Close local egress leaks",
        kind: "milestone",
        state: "done"
      })
      expect(work.state).toBe("done")

      const routine = store.upsertRoutine({
        projectId: proj.projectId,
        name: "Nightly check",
        scheduleCron: "0 2 * * *",
        prompt: "Run unit tests",
        cwd: "/tmp/repo-a"
      })
      expect(routine.enabled).toBe(true)
      expect(routine.syncState).toBe("local_only")

      store.close()

      const reopened = createLocalProjectsStore(dbPath)
      expect(reopened.listProjects()).toHaveLength(1)
      expect(reopened.listLibraryItems(proj.projectId)[0]?.revision).toBe(2)
      expect(reopened.listWorkItems(proj.projectId)[0]?.title).toBe("Close local egress leaks")
      expect(reopened.listRoutines(proj.projectId)).toHaveLength(1)
      expect(reopened.deleteProject(proj.projectId)).toBe(true)
      expect(reopened.listLibraryItems(proj.projectId)).toHaveLength(0)
      reopened.close()
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true })
    }
  })

  it("exposes hash-chained VerifiedMemory offline and blocks secrets from Pro promotion", () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "oa-local-memory-"))
    try {
      const logPath = path.join(tmp, "events.jsonl")
      const mem = createLocalMemoryBridge(logPath)

      const r1 = mem.remember({
        key: "ui_theme",
        value: "Darklit #000000 obsidian void",
        scope: "user"
      })
      expect(r1.ok).toBe(true)

      const secretAttempt = mem.remember({
        key: "bad_secret",
        value: "sk_live_1234567890abcdef123456",
        scope: "user"
      })
      expect(secretAttempt.ok).toBe(false)

      expect(mem.listFacts({ scope: "user" })).toHaveLength(1)
      expect(mem.searchFacts("obsidian")).toHaveLength(1)

      const revised = mem.revise({
        key: "ui_theme",
        value: "Darklit Inter Variable",
        scope: "user"
      })
      expect(revised.ok).toBe(true)
      expect(mem.listFacts()[0]?.value).toBe("Darklit Inter Variable")

      const exportRes = mem.exportPromotableFacts(["ui_theme"])
      expect(exportRes.clean).toHaveLength(1)
      expect(exportRes.blocked).toHaveLength(0)

      const forgotten = mem.forget({ key: "ui_theme", scope: "user" })
      expect(forgotten.ok).toBe(true)
      expect(mem.listFacts()).toHaveLength(0)
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true })
    }
  })

  it("discovers Local Environments offline (host, micro-VM, docker socket, and local peers) at $0.00", () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "oa-local-envs-"))
    try {
      const vmDir = path.join(tmp, ".openagents", "cowork")
      fs.mkdirSync(vmDir, { recursive: true })
      fs.writeFileSync(path.join(vmDir, "rootfs.img"), "stub")
      const fakeDockerSock = path.join(tmp, "docker.sock")
      fs.writeFileSync(fakeDockerSock, "")
      const peersPath = path.join(tmp, ".openagents", "peers.json")
      fs.writeFileSync(
        peersPath,
        JSON.stringify([{ id: "studio", name: "Mac Studio", endpoint: "100.64.0.2:7433", online: true }])
      )

      const envs = discoverLocalEnvironments({
        homeDir: tmp,
        dockerSocketPaths: [fakeDockerSock],
        peerRegistryPath: peersPath
      })
      expect(envs.map((e) => e.kind)).toEqual(["host_mac", "local_microvm", "local_docker", "tailnet_peer"])
      expect(envs.every((e) => e.track === "local" && e.costUsd === 0)).toBe(true)
      expect(envs.find((e) => e.kind === "local_microvm")?.status).toBe("ready")
      expect(envs.find((e) => e.kind === "tailnet_peer")?.name).toBe("Mac Studio")
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true })
    }
  })
})
