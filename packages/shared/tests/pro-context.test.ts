// Firm reason: 1 (Unit & property tests for Wave 2 /remember parser, ACL-before-rank hybrid RAG, EvidenceGraph, and secret scanning).
import { describe, expect, it } from "vitest"
import {
  assertCleanContextText,
  parseRememberSlashCommand,
  selectContextWithEvidenceGraph,
  type ContextChunkRecord
} from "../src/pro-context.ts"

describe("pro-context (Wave 2)", () => {
  it("parses /remember slash commands across scopes and derives deterministic standing keys", () => {
    const userRes = parseRememberSlashCommand(
      "/remember Always run pnpm check:packages before pushing workspace changes"
    )
    expect(userRes).not.toBeNull()
    expect(userRes?.scope).toBe("user")
    expect(userRes?.key).toBe("standing/always-run-pnpm-check-packages-before")

    const teamRes = parseRememberSlashCommand(
      "/remember --scope team --key ops/deploy-window Deploy migrations Tuesdays 14:00 UTC"
    )
    expect(teamRes).toEqual({
      scope: "team",
      key: "ops/deploy-window",
      text: "Deploy migrations Tuesdays 14:00 UTC"
    })
  })

  it("rejects plaintext secrets before persisting context or memory store writes", () => {
    const bad = assertCleanContextText(
      "Use api key sk-ant-api03-abcdefghijklmnopqrstuvwxyz0123456789ABCDEFGH for staging"
    )
    expect(bad.ok).toBe(false)

    const good = assertCleanContextText("Prefer Effect v4 Layer.unwrap for optional services")
    expect(good.ok).toBe(true)
  })

  it("enforces ACL-before-rank isolation and builds supersedes + contradicts EvidenceGraph edges", () => {
    const chunks: ReadonlyArray<ContextChunkRecord> = [
      {
        chunkId: "chk_other_user_secret_note",
        scope: "user",
        ownerId: "acct_other",
        visibility: "private",
        sourceKind: "memory_fact",
        sourceId: "fact_other",
        title: "deploymentdatabase rollout policy",
        pathOrUrl: "standing/db-rollout",
        text: "Always use dual-write for database migrations in production",
        sha256: "a".repeat(64),
        tokenCount: 20,
        authorityTier: "memory",
        updatedMs: 5_000
      },
      {
        chunkId: "chk_old_doc",
        scope: "project",
        ownerId: "prj_1",
        projectId: "prj_1",
        visibility: "team",
        sourceKind: "library_item",
        sourceId: "lib_1",
        title: "DB Rollout Spec",
        pathOrUrl: "specs/db-rollout.md",
        text: "Use dual-write migration window for schema transitions",
        sha256: "b".repeat(64),
        tokenCount: 16,
        authorityTier: "document",
        updatedMs: 1_000
      },
      {
        chunkId: "chk_new_doc",
        scope: "project",
        ownerId: "prj_1",
        projectId: "prj_1",
        visibility: "team",
        sourceKind: "library_item",
        sourceId: "lib_1",
        title: "DB Rollout Spec",
        pathOrUrl: "specs/db-rollout.md",
        text: "Always use lazy backfill migration window for schema transitions",
        sha256: "c".repeat(64),
        tokenCount: 18,
        authorityTier: "approved_spec",
        updatedMs: 3_000
      },
      {
        chunkId: "chk_user_override",
        scope: "user",
        ownerId: "acct_alice",
        visibility: "private",
        sourceKind: "memory_fact",
        sourceId: "fact_alice",
        title: "DB Rollout Spec",
        pathOrUrl: "specs/db-rollout.md",
        text: "Never use lazy backfill migration window without a dry-run snapshot",
        sha256: "d".repeat(64),
        tokenCount: 18,
        authorityTier: "policy",
        updatedMs: 4_000
      }
    ]

    const res = selectContextWithEvidenceGraph({
      projectId: "prj_1",
      candidates: chunks,
      request: {
        query: "database migration rollout lazy backfill",
        includeSuperseded: true
      },
      acl: {
        accountId: "acct_alice",
        authorizedProjectIds: new Set(["prj_1"]),
        authorizedTeamIds: new Set(["team_1"])
      }
    })

    // Other user's private memory was stripped BEFORE ranking!
    expect(res.totalCandidateCount).toBe(4)
    expect(res.aclPermittedCount).toBe(3)
    expect(res.selected.some((s) => s.chunk.chunkId === "chk_other_user_secret_note")).toBe(false)

    // EvidenceGraph detects both supersedes (new_doc -> old_doc) and contradicts (user_override <-> new_doc)
    expect(res.evidenceGraph.hasContradictions).toBe(true)
    expect(res.evidenceGraph.supersededChunkIds).toContain("chk_old_doc")
  })
})
