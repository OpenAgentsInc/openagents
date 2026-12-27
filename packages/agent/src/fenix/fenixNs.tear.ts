import { assert, choice, expect, host, test, type Choice } from "@anomaly/tear/mbt"
import {
  FENIX_CORE_EXEC_VM_V1,
  FenixCowfsWorkspace,
  FenixNamespace,
  bindBytes,
  evalExecVmWithBind
} from "./index.ts"

const BRANCHES = ["b0", "b1", "b2", "b3", "b4", "b5", "b6", "b7"] as const

type Act =
  | { tag: "fork"; branch: string }
  | { tag: "write"; branch: string; path: string; body: string }
  | { tag: "delete"; branch: string; path: string }
  | { tag: "rename"; branch: string; from: string; to: string }
  | { tag: "commit"; branch: string }
  | { tag: "discard"; branch: string }
  | { tag: "tassadar"; branch: string; path: string }

interface Reply {
  ok: boolean
  status: string
  overlaySha: string
  vmCommitSha?: string
  lossMask?: number
}

interface Snap {
  mainSha: string
  lastCommittedMainSha: string
  activeBranches: string[]
  mainWorkB: string | undefined
  repoAReadOnlyOk: boolean
  violations: string[]
}

interface HarnessApp {
  ws: FenixCowfsWorkspace
  ns: FenixNamespace
  buggy: boolean
  lastCommittedMainSha: string
  violations: string[]
}

const fenixHost = host<HarnessApp, Act, Reply, Snap>({
  open: (ctx) => {
    const ws = new FenixCowfsWorkspace({
      "repo/a.txt": "hello-fenix",
      "work/b.txt": "initial-b",
      "work/c.txt": "initial-c"
    })
    const ns = new FenixNamespace()
    ns.mount("ro:repo", "repo")
    ns.mount("rw:work", "work")
    return {
      ws,
      ns,
      buggy: ctx.bug === "branch-bleed",
      lastCommittedMainSha: ws.overlaySha256("main"),
      violations: []
    }
  },
  act: (app, a): Reply => {
    if (a.tag === "fork") {
      if (app.ws.hasBranch(a.branch)) {
        return { ok: false, status: "exists", overlaySha: app.ws.overlaySha256("main") }
      }
      app.ws.forkBranch(a.branch)
      return { ok: true, status: "ok", overlaySha: app.ws.overlaySha256(a.branch) }
    }
    if (a.tag === "write") {
      const access = app.ns.resolve(a.path, true)
      if (access.status !== "ok") {
        if (a.path.startsWith("repo/") && access.status !== "readonly") {
          app.violations.push(`ro_unexpected_status:${access.status}`)
        }
        return { ok: false, status: access.status, overlaySha: app.ws.overlaySha256("main") }
      }
      if (a.path.startsWith("repo/")) {
        app.violations.push("ro_mount_allowed_write")
      }
      if (!app.ws.hasBranch(a.branch)) {
        return { ok: false, status: "missing_branch", overlaySha: app.ws.overlaySha256("main") }
      }
      app.ws.writeFile(a.path, a.body, a.branch)
      // Harness-only planted bug: bleeds speculative branch write straight into main!
      if (app.buggy && a.branch !== "main") {
        app.ws.writeFile(a.path, a.body, "main")
      }
      return { ok: true, status: "ok", overlaySha: app.ws.overlaySha256(a.branch) }
    }
    if (a.tag === "delete") {
      const access = app.ns.resolve(a.path, true)
      if (access.status !== "ok") {
        return { ok: false, status: access.status, overlaySha: app.ws.overlaySha256("main") }
      }
      if (!app.ws.hasBranch(a.branch)) {
        return { ok: false, status: "missing_branch", overlaySha: app.ws.overlaySha256("main") }
      }
      const deleted = app.ws.deleteFile(a.path, a.branch)
      return { ok: deleted, status: deleted ? "ok" : "not_found", overlaySha: app.ws.overlaySha256(a.branch) }
    }
    if (a.tag === "rename") {
      const aFrom = app.ns.resolve(a.from, true)
      const aTo = app.ns.resolve(a.to, true)
      if (aFrom.status !== "ok" || aTo.status !== "ok") {
        return { ok: false, status: "readonly", overlaySha: app.ws.overlaySha256("main") }
      }
      if (!app.ws.hasBranch(a.branch) || app.ws.readBytes(a.from, a.branch) === undefined) {
        return { ok: false, status: "not_found", overlaySha: app.ws.overlaySha256("main") }
      }
      app.ws.renameFile(a.from, a.to, a.branch)
      return { ok: true, status: "ok", overlaySha: app.ws.overlaySha256(a.branch) }
    }
    if (a.tag === "commit") {
      if (!app.ws.hasBranch(a.branch) || a.branch === "main") {
        return { ok: false, status: "missing_branch", overlaySha: app.ws.overlaySha256("main") }
      }
      const brSha = app.ws.overlaySha256(a.branch)
      app.ws.commitBranch(a.branch)
      const newMainSha = app.ws.overlaySha256("main")
      if (newMainSha !== brSha) {
        app.violations.push(`commit_sha_mismatch:${newMainSha}!=${brSha}`)
      }
      app.lastCommittedMainSha = newMainSha
      return { ok: true, status: "ok", overlaySha: newMainSha }
    }
    if (a.tag === "discard") {
      const removed = app.ws.discardBranch(a.branch)
      return { ok: removed, status: removed ? "ok" : "missing_branch", overlaySha: app.ws.overlaySha256("main") }
    }
    // tassadar Tier-0A read-only /bind execution
    const access = app.ns.resolve(a.path, false)
    if (access.status !== "ok" || !app.ws.hasBranch(a.branch)) {
      return { ok: false, status: "denied", overlaySha: app.ws.overlaySha256("main") }
    }
    const bytes = app.ws.readBytes(a.path, a.branch)
    if (!bytes) {
      return { ok: false, status: "not_found", overlaySha: app.ws.overlaySha256(a.branch) }
    }
    const proj = bindBytes(bytes, 0, Math.min(bytes.byteLength, 32), "unpacked", FENIX_CORE_EXEC_VM_V1)
    const ev = evalExecVmWithBind("push 0; load; out; ret", proj, {
      workspace: app.ws,
      branchId: a.branch
    })
    if (!ev.ok || ev.receipt.loss_mask !== 0 || !/^[0-9a-f]{64}$/.test(ev.receipt.vm_commit_sha256)) {
      app.violations.push(`tassadar_receipt_invalid:${ev.receipt.trap_kind}`)
    }
    return {
      ok: ev.ok,
      status: ev.receipt.trap_kind,
      overlaySha: ev.receipt.overlay_out_sha256,
      vmCommitSha: ev.receipt.vm_commit_sha256,
      lossMask: ev.receipt.loss_mask
    }
  },
  observe: (app): Snap => ({
    mainSha: app.ws.overlaySha256("main"),
    lastCommittedMainSha: app.lastCommittedMainSha,
    activeBranches: app.ws.listBranches(),
    mainWorkB: app.ws.readFile("work/b.txt", "main"),
    repoAReadOnlyOk: app.ws.readFile("repo/a.txt", "main") === "hello-fenix",
    violations: [...app.violations]
  })
})

export default test<Act, { step: number }, { fenix: typeof fenixHost }>({
  id: "fenix-ns-cowfs-isolation",
  bug: "branch-bleed",
  maxSteps: 18,
  concurrency: 2,
  hosts: { fenix: fenixHost },
  state: () => ({ step: 0 }),
  choices(w): Choice<Act>[] {
    const open = w.snapshots.fenix.activeBranches.filter((b) => b !== "main")
    const out: Choice<Act>[] = []
    for (const b of BRANCHES) {
      if (!open.includes(b)) {
        out.push(choice({ tag: "fork", branch: b }))
      } else {
        out.push(choice({ tag: "write", branch: b, path: "work/b.txt", body: `edit-${b}-${w.state.step}` }))
        out.push(choice({ tag: "write", branch: b, path: "repo/a.txt", body: "illegal-ro-write" }))
        out.push(choice({ tag: "delete", branch: b, path: "work/c.txt" }))
        out.push(choice({ tag: "rename", branch: b, from: "work/c.txt", to: "work/d.txt" }))
        out.push(choice({ tag: "tassadar", branch: b, path: "repo/a.txt" }))
        out.push(choice({ tag: "commit", branch: b }))
        out.push(choice({ tag: "discard", branch: b }))
      }
    }
    if (out.length === 0) {
      out.push(choice({ tag: "fork", branch: "b0" }))
    }
    return out
  },
  act(w, a) {
    w.state.step += 1
    w.hosts.fenix.send(a)
  },
  check(w) {
    const snap = w.snapshots.fenix
    assert(snap.repoAReadOnlyOk, "ro-repo-file-never-mutated")
    expect(snap.violations, "zero-fenix-ns-violations").toEqual([])
    expect(snap.mainSha, "no-cross-branch-bleed-into-main").toEqual(snap.lastCommittedMainSha)
  }
})
