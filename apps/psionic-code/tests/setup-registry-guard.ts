/**
 * Vitest setup guard (#14789): blocks and fails any test that attempts to read/write
 * `~/.openagents/psionic-code/teams` (including `registry.json`, inboxes, lockfiles,
 * and local team configs) in the user's real `os.homedir()` instead of an isolated
 * temporary `homeDir` or `teamsDir`.
 */
import os from "node:os"
import path from "node:path"
import { afterEach, beforeEach } from "vitest"
import { setTeamsWriteGuardForTests } from "../src/agents/mailbox.ts"

const REAL_OPENAGENTS_TEAMS_DIR = path.resolve(
  path.join(os.homedir(), ".openagents", "psionic-code", "teams")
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
