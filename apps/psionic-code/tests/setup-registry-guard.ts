/**
 * Vitest setup guard (#14789): blocks and fails any test that attempts to read/write
 * `~/.openagents/psionic-code/teams` (including `registry.json`, inboxes, lockfiles,
 * and local team configs) in the user's real `os.homedir()` instead of an isolated
 * temporary `homeDir` or `teamsDir`.
 */
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { afterAll, afterEach, beforeEach } from "vitest"
import { setTeamsWriteGuardForTests } from "../src/agents/mailbox.ts"

const REAL_USER_HOME = path.resolve(os.homedir())
const ISOLATED_VITEST_PLUGINS_ROOT = fs.mkdtempSync(
  path.join(os.tmpdir(), "psionic-vitest-plugins-root-")
)
process.env["PSIONIC_REAL_USER_HOME"] = REAL_USER_HOME
process.env["PSIONIC_DEFAULT_PLUGINS_ROOT_DIR"] = ISOLATED_VITEST_PLUGINS_ROOT

afterAll(() => {
  try {
    fs.rmSync(ISOLATED_VITEST_PLUGINS_ROOT, { recursive: true, force: true })
  } catch {
    // Best-effort cleanup
  }
})

const REAL_OPENAGENTS_TEAMS_DIR = path.resolve(
  path.join(REAL_USER_HOME, ".openagents", "psionic-code", "teams")
)

interface TeamsGuardViolation {
  readonly targetPath: string
  readonly operation: string
  readonly stack: string
}

const violations: Array<TeamsGuardViolation> = []

function isUnderRealTeamsDir(targetPath: string): boolean {
  const resolved = path.resolve(targetPath)
  return (
    resolved === REAL_OPENAGENTS_TEAMS_DIR ||
    resolved.startsWith(`${REAL_OPENAGENTS_TEAMS_DIR}${path.sep}`)
  )
}

setTeamsWriteGuardForTests((targetPath, operation) => {
  if (!isUnderRealTeamsDir(targetPath)) return
  const message =
    `Blocked unisolated Vitest ${operation} targeting real user teams directory: ${targetPath}. ` +
    `Pass an isolated temporary homeDir or teamsDir in the test.`
  const stack = new Error(message).stack ?? message
  violations.push({ targetPath, operation, stack })
  throw new Error(message)
})

beforeEach(() => {
  violations.length = 0
  try {
    fs.rmSync(ISOLATED_VITEST_PLUGINS_ROOT, { recursive: true, force: true })
    fs.mkdirSync(ISOLATED_VITEST_PLUGINS_ROOT, { recursive: true })
  } catch {
    // Best-effort per-test default plugin root reset
  }
})

afterEach(() => {
  if (violations.length === 0) return
  const report = violations
    .map((v) => `- [${v.operation}] ${v.targetPath}\n${v.stack}`)
    .join("\n\n")
  violations.length = 0
  throw new Error(
    `Test attempted to touch the live ~/.openagents/psionic-code/teams directory instead of an isolated temp homeDir (#14789):\n${report}`
  )
})
