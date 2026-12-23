import crypto from "node:crypto"
export * from "@openagentsinc/agent/psionic-engine/subagent/worktreeIsolation.ts"

/**
 * Derive a deterministic, git-ref-safe worktree slug from a clientMessageId
 * so idempotent retries reuse the exact same worktree directory and branch.
 */
export function buildDeterministicWorktreeName(
  clientMessageId: string,
  prefix = "mobile"
): string {
  const cleanPrefix = prefix
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 32)
  const digest = crypto
    .createHash("sha256")
    .update(clientMessageId.trim())
    .digest("hex")
    .slice(0, 12)
  return `${cleanPrefix || "mobile"}-${digest}`
}

export function buildDeterministicWorktreeBranch(
  clientMessageId: string,
  prefix = "mobile"
): string {
  return `psi/${buildDeterministicWorktreeName(clientMessageId, prefix)}`
}
