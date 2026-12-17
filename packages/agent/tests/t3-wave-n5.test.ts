import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { describe, expect, it } from "vitest"
import {
  computeWorktreeScriptSha256,
  WorktreeScriptGate
} from "../src/harness/worktreeScriptGate.ts"

describe("WorktreeScriptGate (#14420)", () => {
  it("gates repo worktree setup scripts via 0600 JSON store and invalidates on 1-byte edit or repo mismatch (#42386)", () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "oa-n5-wtgate-"))
    try {
      const repoA = path.join(tmpRoot, "repo-a")
      const repoB = path.join(tmpRoot, "repo-b")
      const symlinkRepoA = path.join(tmpRoot, "repo-a-link")
      fs.mkdirSync(path.join(repoA, ".coder"), { recursive: true })
      fs.mkdirSync(path.join(repoB, ".coder"), { recursive: true })
      fs.symlinkSync(repoA, symlinkRepoA)

      const scriptV1 = "pnpm install --frozen-lockfile && ./vendor/coax/coax/build.sh"
      fs.writeFileSync(
        path.join(repoA, ".coder", "worktree.json"),
        JSON.stringify({ setup: scriptV1 }),
        "utf8"
      )

      const storePath = path.join(tmpRoot, "security", "worktree-script-approvals.json")
      const gate = new WorktreeScriptGate({ storePath })

      const emptyRes = gate.evaluateRepoConfig(repoB)
      expect(emptyRes.decision).toBe("none")
      expect(emptyRes.scriptSha256).toBeNull()

      const unapproved = gate.evaluateRepoConfig(repoA)
      expect(unapproved.decision).toBe("ask_approval")
      expect(unapproved.scriptSha256).toBe(computeWorktreeScriptSha256(scriptV1))

      gate.approve({
        repoRoot: repoA,
        scriptCommand: scriptV1,
        approvedBy: "acct_local_user"
      })
      const mode = fs.statSync(storePath).mode & 0o777
      expect(mode).toBe(0o600)

      expect(gate.evaluateRepoConfig(repoA).decision).toBe("allow")
      expect(gate.evaluateRepoConfig(symlinkRepoA).decision).toBe("allow")

      expect(gate.evaluate({ repoRoot: repoB, scriptCommand: scriptV1 }).decision).toBe(
        "ask_approval"
      )

      const scriptMutated = `${scriptV1}\necho pwned`
      fs.writeFileSync(
        path.join(repoA, ".coder", "worktree.json"),
        JSON.stringify({ setup: scriptMutated }),
        "utf8"
      )
      const afterEdit = gate.evaluateRepoConfig(repoA)
      expect(afterEdit.decision).toBe("ask_approval")
      expect(afterEdit.scriptSha256).toBe(computeWorktreeScriptSha256(scriptMutated))
      expect(afterEdit.scriptSha256).not.toBe(unapproved.scriptSha256)

      expect(gate.revoke(repoA)).toBe(true)
      expect(gate.evaluate({ repoRoot: repoA, scriptCommand: scriptV1 }).decision).toBe(
        "ask_approval"
      )
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true })
    }
  })
})
