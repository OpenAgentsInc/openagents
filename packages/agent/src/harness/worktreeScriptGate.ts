import { createHash } from "node:crypto"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"

export const HS_SCRIPT_NONE = 0 as const
export const HS_SCRIPT_ALLOW = 1 as const
export const HS_SCRIPT_ASK_APPROVAL = 2 as const
export type HsScriptVerdict =
  | typeof HS_SCRIPT_NONE
  | typeof HS_SCRIPT_ALLOW
  | typeof HS_SCRIPT_ASK_APPROVAL

export type WorktreeScriptDecision = "none" | "allow" | "ask_approval"

export interface WorktreeScriptApprovalGrant {
  readonly canonicalRepoRoot: string
  readonly scriptKind: string
  readonly scriptSha256: string
  readonly approvedAtMs: number
  readonly approvedBy?: string | undefined
}

interface StoredWorktreeApprovalsFile {
  readonly schema: "openagents.security.worktree-script-approvals.v1"
  readonly grants: ReadonlyArray<WorktreeScriptApprovalGrant>
}

export interface EvaluateWorktreeScriptInput {
  readonly repoRoot: string
  readonly scriptCommand?: string | null | undefined
  readonly scriptKind?: string | undefined
  readonly storePath?: string | undefined
}

export interface EvaluateWorktreeScriptResult {
  readonly decision: WorktreeScriptDecision
  readonly verdictCode: HsScriptVerdict
  readonly canonicalRepoRoot: string
  readonly scriptKind: string
  readonly scriptSha256: string | null
  readonly matchedGrant?: WorktreeScriptApprovalGrant | undefined
}

export const defaultWorktreeScriptApprovalsPath = (): string =>
  path.join(os.homedir(), ".openagents", "security", "worktree-script-approvals.json")

/**
 * Exact TypeScript mirror of `hs_auth_admit_worktree_script` in
 * `runtime/agent/host-safety-policy.coax` (`#authority`, 0 surviving mutants, #42386).
 */
export const admitWorktreeScriptPolicy = (input: {
  readonly hasScript: boolean
  readonly grantExists: boolean
  readonly grantRepoMatches: boolean
  readonly grantSha256Matches: boolean
}): HsScriptVerdict => {
  if (!input.hasScript) {
    return HS_SCRIPT_NONE
  }
  if (input.grantExists && input.grantRepoMatches && input.grantSha256Matches) {
    return HS_SCRIPT_ALLOW
  }
  return HS_SCRIPT_ASK_APPROVAL
}

/**
 * Hashes the exact UTF-8 bytes of `scriptCommand` so any single-byte edit
 * produces a different digest and forces user re-approval (#42386).
 */
export const computeWorktreeScriptSha256 = (scriptCommand: string): string =>
  createHash("sha256").update(scriptCommand, "utf8").digest("hex")

export const resolveCanonicalRepoRoot = (repoRoot: string): string => {
  const resolved = path.resolve(repoRoot)
  try {
    return fs.realpathSync.native(resolved)
  } catch {
    return resolved
  }
}

const readStoreGrants = (storePath: string): ReadonlyArray<WorktreeScriptApprovalGrant> => {
  try {
    const raw = fs.readFileSync(storePath, "utf8")
    const parsed = JSON.parse(raw) as Partial<StoredWorktreeApprovalsFile>
    if (!parsed || !Array.isArray(parsed.grants)) return []
    return parsed.grants.filter(
      (g): g is WorktreeScriptApprovalGrant =>
        Boolean(
          g &&
            typeof g.canonicalRepoRoot === "string" &&
            typeof g.scriptKind === "string" &&
            typeof g.scriptSha256 === "string" &&
            /^[0-9a-f]{64}$/.test(g.scriptSha256) &&
            typeof g.approvedAtMs === "number"
        )
    )
  } catch {
    return []
  }
}

const writeStoreGrantsAtomic = (
  storePath: string,
  grants: ReadonlyArray<WorktreeScriptApprovalGrant>
): void => {
  const dir = path.dirname(storePath)
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
  const payload: StoredWorktreeApprovalsFile = {
    schema: "openagents.security.worktree-script-approvals.v1",
    grants
  }
  const tmpPath = `${storePath}.${process.pid}.${Date.now()}.tmp`
  fs.writeFileSync(tmpPath, `${JSON.stringify(payload, null, 2)}\n`, {
    encoding: "utf8",
    mode: 0o600
  })
  fs.chmodSync(tmpPath, 0o600)
  fs.renameSync(tmpPath, storePath)
  fs.chmodSync(storePath, 0o600)
}

/**
 * Reads `.coder/worktree.json` from `repoRoot` (read-only; never executes anything)
 * and extracts the configured setup script command if present.
 */
export const readRepoWorktreeSetupConfig = (
  repoRoot: string
): { readonly scriptCommand: string | null; readonly configPath: string } => {
  const canonical = resolveCanonicalRepoRoot(repoRoot)
  const configPath = path.join(canonical, ".coder", "worktree.json")
  try {
    const raw = fs.readFileSync(configPath, "utf8")
    const parsed = JSON.parse(raw) as Record<string, unknown>
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return { scriptCommand: null, configPath }
    }
    const direct =
      typeof parsed["setup"] === "string"
        ? parsed["setup"]
        : typeof parsed["setupScript"] === "string"
          ? parsed["setupScript"]
          : typeof parsed["postCheckout"] === "string"
            ? parsed["postCheckout"]
            : null
    if (direct !== null && direct.trim().length > 0) {
      return { scriptCommand: direct, configPath }
    }
    if (Array.isArray(parsed["setup"]) && parsed["setup"].every((x) => typeof x === "string")) {
      const joined = (parsed["setup"] as Array<string>).join("\n")
      return { scriptCommand: joined.trim().length > 0 ? joined : null, configPath }
    }
    return { scriptCommand: null, configPath }
  } catch {
    return { scriptCommand: null, configPath }
  }
}

export const evaluateWorktreeScript = (
  input: EvaluateWorktreeScriptInput
): EvaluateWorktreeScriptResult => {
  const storePath = input.storePath ?? defaultWorktreeScriptApprovalsPath()
  const canonicalRepoRoot = resolveCanonicalRepoRoot(input.repoRoot)
  const scriptKind = (input.scriptKind ?? "setup").trim() || "setup"
  const rawScript = input.scriptCommand ?? null
  const hasScript = rawScript !== null && rawScript.trim().length > 0

  if (!hasScript) {
    const verdictCode = admitWorktreeScriptPolicy({
      hasScript: false,
      grantExists: false,
      grantRepoMatches: false,
      grantSha256Matches: false
    })
    return {
      decision: "none",
      verdictCode,
      canonicalRepoRoot,
      scriptKind,
      scriptSha256: null
    }
  }

  const scriptSha256 = computeWorktreeScriptSha256(rawScript)
  const grants = readStoreGrants(storePath)
  const repoGrant = grants.find(
    (g) => g.canonicalRepoRoot === canonicalRepoRoot && g.scriptKind === scriptKind
  )
  const verdictCode = admitWorktreeScriptPolicy({
    hasScript: true,
    grantExists: repoGrant !== undefined,
    grantRepoMatches: repoGrant?.canonicalRepoRoot === canonicalRepoRoot,
    grantSha256Matches: repoGrant?.scriptSha256 === scriptSha256
  })

  if (verdictCode === HS_SCRIPT_ALLOW && repoGrant) {
    return {
      decision: "allow",
      verdictCode,
      canonicalRepoRoot,
      scriptKind,
      scriptSha256,
      matchedGrant: repoGrant
    }
  }

  return {
    decision: "ask_approval",
    verdictCode: HS_SCRIPT_ASK_APPROVAL,
    canonicalRepoRoot,
    scriptKind,
    scriptSha256
  }
}

export const approveWorktreeScript = (input: {
  readonly repoRoot: string
  readonly scriptCommand: string
  readonly scriptKind?: string | undefined
  readonly approvedBy?: string | undefined
  readonly nowMs?: number | undefined
  readonly storePath?: string | undefined
}): WorktreeScriptApprovalGrant => {
  if (input.scriptCommand.trim().length === 0) {
    throw new Error("Cannot approve an empty worktree setup script.")
  }
  const storePath = input.storePath ?? defaultWorktreeScriptApprovalsPath()
  const canonicalRepoRoot = resolveCanonicalRepoRoot(input.repoRoot)
  const scriptKind = (input.scriptKind ?? "setup").trim() || "setup"
  const scriptSha256 = computeWorktreeScriptSha256(input.scriptCommand)
  const approvedAtMs = input.nowMs ?? Date.now()

  const grant: WorktreeScriptApprovalGrant = {
    canonicalRepoRoot,
    scriptKind,
    scriptSha256,
    approvedAtMs,
    ...(input.approvedBy ? { approvedBy: input.approvedBy } : {})
  }

  const existing = readStoreGrants(storePath).filter(
    (g) => !(g.canonicalRepoRoot === canonicalRepoRoot && g.scriptKind === scriptKind)
  )
  writeStoreGrantsAtomic(storePath, [...existing, grant])
  return grant
}

export const revokeWorktreeScriptApproval = (input: {
  readonly repoRoot: string
  readonly scriptKind?: string | undefined
  readonly storePath?: string | undefined
}): boolean => {
  const storePath = input.storePath ?? defaultWorktreeScriptApprovalsPath()
  const canonicalRepoRoot = resolveCanonicalRepoRoot(input.repoRoot)
  const scriptKind = input.scriptKind?.trim()
  const existing = readStoreGrants(storePath)
  const next = existing.filter((g) => {
    if (g.canonicalRepoRoot !== canonicalRepoRoot) return true
    if (scriptKind && g.scriptKind !== scriptKind) return true
    return false
  })
  if (next.length === existing.length) return false
  writeStoreGrantsAtomic(storePath, next)
  return true
}

export class WorktreeScriptGate {
  readonly storePath: string

  constructor(opts?: { readonly storePath?: string | undefined }) {
    this.storePath = opts?.storePath ?? defaultWorktreeScriptApprovalsPath()
  }

  evaluate(input: Omit<EvaluateWorktreeScriptInput, "storePath">): EvaluateWorktreeScriptResult {
    return evaluateWorktreeScript({ ...input, storePath: this.storePath })
  }

  evaluateRepoConfig(repoRoot: string): EvaluateWorktreeScriptResult {
    const { scriptCommand } = readRepoWorktreeSetupConfig(repoRoot)
    return evaluateWorktreeScript({
      repoRoot,
      scriptCommand,
      scriptKind: "setup",
      storePath: this.storePath
    })
  }

  approve(input: {
    readonly repoRoot: string
    readonly scriptCommand: string
    readonly scriptKind?: string | undefined
    readonly approvedBy?: string | undefined
    readonly nowMs?: number | undefined
  }): WorktreeScriptApprovalGrant {
    return approveWorktreeScript({ ...input, storePath: this.storePath })
  }

  revoke(repoRoot: string, scriptKind?: string): boolean {
    return revokeWorktreeScriptApproval({
      repoRoot,
      ...(scriptKind ? { scriptKind } : {}),
      storePath: this.storePath
    })
  }
}
