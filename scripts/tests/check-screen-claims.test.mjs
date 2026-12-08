import assert from "node:assert/strict"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import test from "node:test"
import {
  findScreenClaimConflicts,
  runCheckScreenClaimsCli,
  screensForFiles
} from "../check-screen-claims.mjs"

test("screensForFiles maps web client, ui kit, and screen inventory paths to screens", () => {
  assert.deepEqual(
    screensForFiles([
      "apps/web/src/client/pages/ProjectWorkspacePage.ts",
      "packages/ui/styles/darklit-thread.css",
      "docs/design/screens/login.md",
      "runtime/project/project-fold.coax"
    ]),
    ["chat", "login", "model-picker", "project"]
  )
})

test("findScreenClaimConflicts warns on other open claims and ignores resolved or own claims", () => {
  const conflicts = findScreenClaimConflicts({
    touchedScreens: ["project", "header"],
    selfName: "agent-alpha",
    claims: [
      { slug: "fix-pane-toggle", status: "open", claimed_by: "agent-beta", claimed_screen: "project,sidebar" },
      { slug: "my-own-task", status: "open", claimed_by: "agent-alpha", claimed_screen: "header" },
      { slug: "finished-task", status: "resolved", claimed_by: "agent-gamma", claimed_screen: "project" }
    ]
  })
  assert.deepEqual(conflicts, [
    { slug: "fix-pane-toggle", holder: "agent-beta", screens: ["project"] }
  ])
})

test("runCheckScreenClaimsCli prints warning on stderr and exits 0 (never blocks releases)", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "oa-screen-claims-"))
  const claimsFile = path.join(tmpDir, "claims.json")
  fs.writeFileSync(
    claimsFile,
    JSON.stringify([
      {
        slug: "project-overview-cleanup",
        status: "open",
        claimed_by: "claude-2",
        claimed_screen: "project"
      }
    ])
  )

  let out = ""
  let err = ""
  const code = runCheckScreenClaimsCli(
    [
      "--files",
      "apps/web/src/client/pages/ProjectWorkspacePage.ts",
      "--by",
      "antigravity",
      "--claims-json",
      claimsFile
    ],
    {
      out: { write: (s) => { out += s } },
      err: { write: (s) => { err += s } }
    }
  )

  fs.rmSync(tmpDir, { recursive: true, force: true })
  assert.equal(code, 0)
  assert.match(out, /screens touched: project/)
  assert.match(err, /warning: screen "project" is also claimed by claude-2 on project-overview-cleanup/)
})
