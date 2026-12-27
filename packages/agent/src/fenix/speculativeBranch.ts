import type { FenixBranchDiff, FenixCowfsWorkspace } from "./fenixCowfs.ts"
import type { FenixExecReceiptV1 } from "./tassadarBind.ts"

export interface FenixBranchMutation {
  readonly kind: "write" | "delete" | "rename"
  readonly path: string
  readonly content?: string | Uint8Array | undefined
  readonly toPath?: string | undefined
}

export interface SpeculativeBranchCandidate {
  readonly id: string
  readonly mutations: ReadonlyArray<FenixBranchMutation>
}

export interface SpeculativeBranchVerification {
  readonly passed: boolean
  readonly receipt?: FenixExecReceiptV1 | undefined
  readonly note?: string | undefined
}

export interface SpeculativeBranchEvaluation {
  readonly branchId: string
  readonly candidateId: string
  readonly overlaySha256: string
  readonly diff: FenixBranchDiff
  readonly verification: SpeculativeBranchVerification
  readonly prmScore: number
}

export interface RunSpeculativeFenixBranchesInput {
  readonly workspace: FenixCowfsWorkspace
  readonly candidates: ReadonlyArray<SpeculativeBranchCandidate>
  readonly verifier: (
    workspace: FenixCowfsWorkspace,
    branchId: string,
    candidate: SpeculativeBranchCandidate
  ) => Promise<SpeculativeBranchVerification> | SpeculativeBranchVerification
  readonly prmScoreFn: (ctx: {
    readonly branchId: string
    readonly candidate: SpeculativeBranchCandidate
    readonly diff: FenixBranchDiff
    readonly verification: SpeculativeBranchVerification
  }) => Promise<number> | number
  readonly parentBranchId?: string | undefined
  readonly commitWinner?: boolean | undefined
  readonly branchPrefix?: string | undefined
}

export interface RunSpeculativeFenixBranchesResult {
  readonly winner?: SpeculativeBranchEvaluation | undefined
  readonly committed: boolean
  readonly mainOverlayShaBefore: string
  readonly mainOverlayShaAfter: string
  readonly evaluations: ReadonlyArray<SpeculativeBranchEvaluation>
}

/**
 * Speculative `K=4..8` Fenix `cowfs` branching + deterministic Tier-0A verification +
 * `Zealot-PRM` scoring:
 * - Forks each candidate purely in-memory (`0` disk I/O, `0` cross-branch bleed).
 * - Verifies and scores all branches deterministically.
 * - Commits ONLY the highest-scoring passing branch (tie-broken by `candidateId`),
 *   discarding every losing branch cleanly.
 * - On all-fail, discards every branch and leaves `main` byte-for-byte untouched.
 */
export async function runSpeculativeFenixBranches(
  input: RunSpeculativeFenixBranchesInput
): Promise<RunSpeculativeFenixBranchesResult> {
  const { workspace, candidates, verifier, prmScoreFn } = input
  const parentBranch = input.parentBranchId ?? "main"
  const prefix = input.branchPrefix ?? "spec"
  const shouldCommit = input.commitWinner ?? true
  const mainOverlayShaBefore = workspace.overlaySha256("main")

  if (candidates.length === 0) {
    return {
      committed: false,
      mainOverlayShaBefore,
      mainOverlayShaAfter: mainOverlayShaBefore,
      evaluations: []
    }
  }

  const forkedIds: string[] = []
  const evaluations: SpeculativeBranchEvaluation[] = []

  try {
    // 1. Fork all K branches from the exact same parent snapshot
    for (let i = 0; i < candidates.length; i++) {
      const c = candidates[i]!
      const branchId = `${prefix}-${i}-${c.id.replace(/[^a-zA-Z0-9._-]/g, "_")}`
      workspace.forkBranch(branchId, parentBranch)
      forkedIds.push(branchId)

      for (const m of c.mutations) {
        if (m.kind === "write") {
          workspace.writeFile(m.path, m.content ?? "", branchId)
        } else if (m.kind === "delete") {
          workspace.deleteFile(m.path, branchId)
        } else if (m.kind === "rename" && m.toPath) {
          workspace.renameFile(m.path, m.toPath, branchId)
        }
      }
    }

    // 2. Verify + score all K branches independently
    for (let i = 0; i < candidates.length; i++) {
      const c = candidates[i]!
      const branchId = forkedIds[i]!
      const diff = workspace.diffBranch(branchId)
      const overlaySha256 = workspace.overlaySha256(branchId)
      const verification = await verifier(workspace, branchId, c)
      const rawScore = await prmScoreFn({ branchId, candidate: c, diff, verification })
      const prmScore = Number.isFinite(rawScore) ? rawScore : -Infinity
      evaluations.push({
        branchId,
        candidateId: c.id,
        overlaySha256,
        diff,
        verification,
        prmScore
      })
    }

    // 3. Deterministic winner selection among passing candidates (highest PRM score, then candidateId)
    const passing = evaluations
      .filter((e) => e.verification.passed)
      .sort((a, b) => {
        if (b.prmScore !== a.prmScore) return b.prmScore - a.prmScore
        return a.candidateId < b.candidateId ? -1 : a.candidateId > b.candidateId ? 1 : 0
      })

    const winner = passing[0]
    let committed = false
    if (winner && shouldCommit) {
      workspace.commitBranch(winner.branchId)
      committed = true
    }

    // 4. Discard every remaining branch cleanly
    for (const bid of forkedIds) {
      if (workspace.hasBranch(bid)) {
        workspace.discardBranch(bid)
      }
    }

    return {
      winner,
      committed,
      mainOverlayShaBefore,
      mainOverlayShaAfter: workspace.overlaySha256("main"),
      evaluations
    }
  } catch (err) {
    // Fail-closed rollback: discard all speculative branches on unexpected exception
    for (const bid of forkedIds) {
      if (workspace.hasBranch(bid)) {
        workspace.discardBranch(bid)
      }
    }
    throw err
  }
}
