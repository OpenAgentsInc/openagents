import { spawn, type ChildProcess } from "node:child_process"
import fs from "node:fs/promises"
import http from "node:http"
import net from "node:net"
import os from "node:os"
import path from "node:path"
import { TestConfect as TestConfect_ } from "@confect/test"
import { assert, describe, expect, it } from "@effect/vitest"
import { Effect, Layer, Result, Schema } from "effect"
import { HttpRouter, HttpServer } from "effect/http"
import convexSchema from "../../confect/_generated/convexSchema"
import { Id } from "../../confect/_generated/id"
import refs from "../../confect/_generated/refs"
import confectSchema from "../../confect/_generated/schema"
import { DatabaseReader, DatabaseWriter } from "../../confect/_generated/services"
import {
  InvalidMemoryInputError,
  MemoryFactNotFoundError,
  MemoryIntegrityError,
  MemorySecretDetectedError
} from "../../confect/memory.spec"
import { UnauthenticatedError } from "../../confect/middleware/RequireAccount.spec"
import {
  computeMemoryContentDigest as confectContentDigest,
  computeMemoryEventDigest as confectEventDigest,
  scanMemorySecret as confectScanSecret
} from "../../confect/shared/memory"
import { sha256Hex as confectSha256 } from "../../confect/shared/schemas"
import { ApiRoutes } from "../server/apiRoutes.ts"
import { Auth } from "../server/Auth.ts"
import { ConvexAdminClient, ConvexAdminError } from "../server/ConvexAdminClient.ts"
import { MemoryLedgerStore, MemoryLedgerStoreError } from "../server/MemoryLedgerStore.ts"
import { ProjectWorkspaceStore } from "../server/ProjectWorkspaceStore.ts"
import { WorkerBackend } from "../server/SandboxBridge.ts"
import { SessionEventStore } from "../server/SessionEventStore.ts"
import { SessionHub } from "../server/SessionHub.ts"
import { TeamProjectStore } from "../server/TeamProjectStore.ts"
import { WorkspaceService } from "../server/WorkspaceService.ts"
import {
  computeMemoryContentDigest,
  computeMemoryEventDigest,
  MEMORY_GENESIS_DIGEST,
  memorySha256Hex,
  scanMemorySecret,
  scanMemoryWriteForSecrets,
  validateMemoryKey,
  verifyMemoryEventChain,
  type MemoryChainEventLike
} from "@openagentsinc/shared/memory-ledger.ts"
import { MAX_PINNED_CONTEXT_BYTES } from "@openagentsinc/shared/wire.ts"

const TestConfect = TestConfect_.TestConfect<typeof confectSchema>()

const modules: Record<string, () => Promise<unknown>> = {
  ...import.meta.glob([
    "../../convex/**/*.ts",
    "../../convex/**/*.js",
    "!../../convex/**/*.*.*"
  ]),
  "../../convex/_generated/api.js": async () => ({})
}

const makeConfectLayer = () => TestConfect_.layer(confectSchema, convexSchema, modules)

const expectFailure = <A, E>(res: Result.Result<A, E>): E => {
  assert(Result.isFailure(res))
  return res.failure
}

const aliceIdentity = {
  subject: "acct_alice_mem",
  issuer: "https://openagents.com",
  email: "alice@openagents.com",
  sid: "sid_alice_mem",
  trust: "L2"
}

const bobIdentity = {
  subject: "acct_bob_mem",
  issuer: "https://openagents.com",
  email: "bob@openagents.com",
  sid: "sid_bob_mem",
  trust: "L1"
}

const makeApiHandler = (opts?: {
  readonly authMode?: "required" | "dev"
  readonly token?: string
  readonly memoryStore?: ReturnType<typeof MemoryLedgerStore.makeMemory>
}) => {
  const token = opts?.token ?? "tok_mem_test_001"
  const apiTokens = new Map([
    [
      token,
      {
        accountId: "acct_api_alice",
        authMethod: "bearer" as const,
        kind: "person" as const,
        label: "Alice"
      }
    ]
  ])
  const authLayer = Layer.succeed(
    Auth,
    Auth.make({
      mode: opts?.authMode === "dev" ? "dev" : "required",
      sessionSecret: "mem-ledger-test-session-secret-0123456789",
      apiTokens,
      defaultDevAccount: "acct_dev"
    })
  )
  const memLayer = opts?.memoryStore
    ? Layer.succeed(MemoryLedgerStore, opts.memoryStore)
    : MemoryLedgerStore.layerMemory
  const baseStores = Layer.mergeAll(
    authLayer,
    SessionEventStore.layerMemory,
    WorkerBackend.layerUnattached(),
    memLayer,
    WorkspaceService.layerFromEnv
  )
  const coreLayer = SessionHub.layer.pipe(Layer.provideMerge(baseStores))
  const fullLayer = Layer.mergeAll(ApiRoutes, HttpServer.layerServices).pipe(
    Layer.provide(coreLayer),
    Layer.provide(HttpServer.layerServices)
  )
  return HttpRouter.toWebHandler(fullLayer)
}

describe("Hash-Chained Memory Ledger (#14172)", () => {
  describe("Pure shared logic, digest parity & fail-closed secret scanner", () => {
    it("matches Confect and src/shared SHA-256 and event digest algorithms 1:1", () => {
      expect(memorySha256Hex("")).toBe(confectSha256(""))
      expect(memorySha256Hex("openagents-memory")).toBe(confectSha256("openagents-memory"))

      const c1 = computeMemoryContentDigest({
        key: "staging_port",
        text: "3220",
        sourceRef: "conv:c1|turn:t1"
      })
      const c2 = confectContentDigest({
        key: "staging_port",
        text: "3220",
        sourceRef: "conv:c1|turn:t1"
      })
      expect(c1).toBe(c2)

      const dInput = {
        accountId: "acct_alice_mem",
        sequence: 0,
        op: "remember" as const,
        scope: "project" as const,
        ownerKey: "proj_1",
        key: "staging_port",
        reason: "none" as const,
        sourceKind: "event" as const,
        sourceRef: "conv:c1|turn:t1",
        validFromMs: 0,
        validUntilMs: 9_007_199_254_740_991,
        contentDigest: c1,
        previousDigest: MEMORY_GENESIS_DIGEST,
        createdMs: 1_700_000_000_000
      }
      expect(computeMemoryEventDigest(dInput)).toBe(confectEventDigest(dInput))
    })

    it("red-team secret scanner rejects API keys, tokens, AWS/GitHub/Stripe/Nostr/PEM secrets fail-closed", () => {
      const secrets: ReadonlyArray<{ readonly label: string; readonly sample: string }> = [
        { label: "generic sk-", sample: "use key sk-1234567890abcdef1234 for prod" },
        { label: "sk-proj-", sample: "key=sk-proj-abc123456789" },
        { label: "sk-ant-", sample: "anthropic token sk-ant-api03-secretvalue1234" },
        { label: "sk-ant- short", sample: "token sk-ant-xyz" },
        { label: "stripe sk_live_", sample: "stripe sk_live_51H99999999999999" },
        { label: "stripe rk_live_", sample: "stripe rk_live_51H88888888888888" },
        { label: "github ghp_", sample: "ghp_1234567890abcdef1234567890" },
        { label: "github gho_", sample: "gho_abcdef1234567890" },
        { label: "github_pat_", sample: "github_pat_11ABCDEF0123456789" },
        { label: "aws AKIA", sample: "aws AKIAIOSFODNN7EXAMPLE" },
        { label: "aws AKIA exact", sample: "AKIA" },
        { label: "slack xoxb-", sample: "slack xoxb-123456-abcdef" },
        { label: "nostr nsec1", sample: "nostr nsec1qpzry9x8gf2tvdw0s3jn54khce6mua7l" },
        { label: "PEM generic private key", sample: "-----BEGIN PRIVATE KEY-----\nMIIE..." },
        { label: "PEM RSA private key", sample: "-----BEGIN RSA PRIVATE KEY-----\nMIIE..." },
        { label: "PEM EC private key", sample: "-----BEGIN EC PRIVATE KEY-----\nMHcC..." },
        {
          label: "Bearer JWT",
          sample: "Authorization: Bearer eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.sig123"
        },
        { label: "Bearer token", sample: "Bearer tok_secret_value_998877" }
      ]

      for (const { label, sample } of secrets) {
        const resA = scanMemorySecret(sample)
        const resB = confectScanSecret(sample)
        expect(resA.hasSecret, `src scanner should reject ${label}`).toBe(true)
        expect(resB.hasSecret, `confect scanner should reject ${label}`).toBe(true)
      }

      // Secrets in key or citationRef must also be refused
      const inKey = scanMemoryWriteForSecrets({ key: "ghp_1234567890", text: "safe text" })
      expect(inKey.ok).toBe(false)
      if (!inKey.ok) expect(inKey.field).toBe("key")

      const inCite = scanMemoryWriteForSecrets({
        key: "safe_key",
        text: "safe text",
        citationRef: "sk-ant-secret999"
      })
      expect(inCite.ok).toBe(false)
      if (!inCite.ok) expect(inCite.field).toBe("citationRef")

      // Normal architecture/engineering prose must NOT false-positive
      const cleanSamples = [
        "Staging deployment runs on port 3220 in us-central1",
        "Deploy replica cluster to ASIA region for lower latency",
        "The token bearer authentication flow uses RS256 JWKS verification",
        "Bearer of good news: all tests passed",
        "Task-oriented scheduler with disk-based cache enabled",
        "XKIA and AAKI are synthetic non-AWS labels"
      ]
      for (const text of cleanSamples) {
        expect(scanMemorySecret(text).hasSecret, `false positive on "${text}"`).toBe(false)
        expect(confectScanSecret(text).hasSecret, `confect false positive on "${text}"`).toBe(false)
      }
    })

    it("enforces team key path traversal sanitization and chain tamper diagnostics", () => {
      expect(validateMemoryKey("team", "notes/deploy.md").ok).toBe(true)
      expect(validateMemoryKey("team", "../etc/passwd").ok).toBe(false)
      expect(validateMemoryKey("team", "/abs/path").ok).toBe(false)
      expect(validateMemoryKey("team", "dir\\file").ok).toBe(false)
      expect(validateMemoryKey("team", "a%2fb").ok).toBe(false)

      const c0 = computeMemoryContentDigest({ key: "k", text: "v1", sourceRef: "" })
      const base0 = {
        accountId: "acct_1",
        sequence: 0,
        op: "remember" as const,
        scope: "user" as const,
        ownerKey: "acct_1",
        key: "k",
        reason: "none" as const,
        sourceKind: "event" as const,
        sourceRef: "",
        validFromMs: 0,
        validUntilMs: 9_007_199_254_740_991,
        contentDigest: c0,
        previousDigest: MEMORY_GENESIS_DIGEST,
        createdMs: 100
      }
      const ev0: MemoryChainEventLike = {
        ...base0,
        text: "v1",
        redacted: false,
        digest: computeMemoryEventDigest(base0)
      }

      expect(verifyMemoryEventChain("user", "acct_1", [ev0]).ok).toBe(true)
      expect(
        verifyMemoryEventChain("user", "acct_1", [{ ...ev0, sequence: 1 }]).status
      ).toBe("sequence")
      expect(
        verifyMemoryEventChain("user", "acct_1", [{ ...ev0, previousDigest: "f".repeat(64) }])
          .status
      ).toBe("link")
      expect(
        verifyMemoryEventChain("user", "acct_1", [{ ...ev0, text: "mutated" }]).status
      ).toBe("content")
      expect(
        verifyMemoryEventChain("user", "acct_1", [{ ...ev0, digest: "a".repeat(64) }]).status
      ).toBe("digest")
      expect(
        verifyMemoryEventChain("user", "acct_1", [{ ...ev0, redacted: true }]).status
      ).toBe("redacted")
    })
  })

  describe("Confect Convex Memory Ledger (convex-test)", () => {
    it.layer(makeConfectLayer(), { buildPerTest: true })(
      "enforces auth, multi-scope lifecycle, conflict detection/resolution, validity windows, secret rejection, and cryptographic forget",
      (test) => {
        test.effect("rejects unauthenticated calls and isolates accounts", () =>
          Effect.gen(function*() {
            const c = yield* TestConfect
            const unauth = yield* Effect.result(
              c.mutation(refs.public.memory.rememberFact, {
                scope: "user",
                key: "theme",
                text: "dark"
              })
            )
            expect(expectFailure(unauth)).toBeInstanceOf(UnauthenticatedError)

            const alice = c.withIdentity(aliceIdentity)
            const bob = c.withIdentity(bobIdentity)

            yield* alice.mutation(refs.public.memory.rememberFact, {
              scope: "user",
              key: "preferred_editor",
              text: "neovim with coax lsp"
            })

            const bobSearch = yield* bob.query(refs.public.memory.searchFacts, {
              scope: "user"
            })
            expect(bobSearch.facts).toHaveLength(0)

            const aliceSearch = yield* alice.query(refs.public.memory.searchFacts, {
              scope: "user",
              query: "neovim"
            })
            expect(aliceSearch.facts).toHaveLength(1)
            expect(aliceSearch.facts[0]!.fact.text).toBe("neovim with coax lsp")
          })
        )

        test.effect(
          "supports all 4 scopes (user, project, session, team), provenance, BM25 ranking, and revise reasons",
          () =>
            Effect.gen(function*() {
              const c = yield* TestConfect
              const alice = c.withIdentity(aliceIdentity)
              const t0 = 1_750_000_000_000

              // User scope (ownerKey defaults to accountId)
              const rUser = yield* alice.mutation(refs.public.memory.rememberFact, {
                scope: "user",
                key: "response_style",
                text: "Keep responses concise with direct file links",
                sourceKind: "event",
                sourceConversationId: "conv_1",
                sourceTurnId: "turn_1",
                nowMs: t0
              })
              expect(rUser.fact.ownerKey).toBe(aliceIdentity.subject)
              expect(rUser.fact.version).toBe(1)
              expect(rUser.fact.state).toBe("current")
              expect(rUser.event.sourceRef).toBe("conv:conv_1|turn:turn_1")

              // Project scope with citation provenance
              const rProj = yield* alice.mutation(refs.public.memory.rememberFact, {
                scope: "project",
                ownerKey: "proj_oa",
                key: "staging_port",
                text: "Staging control plane listens on port 3220",
                sourceKind: "cite",
                citationRef: "docs/deploy.md#L12-L15",
                nowMs: t0 + 10
              })
              expect(rProj.fact.sourceKind).toBe("cite")
              expect(rProj.fact.sourceRef).toBe("docs/deploy.md#L12-L15")

              // Cite without citationRef/sourceRef must fail
              const badCite = yield* Effect.result(
                alice.mutation(refs.public.memory.rememberFact, {
                  scope: "project",
                  ownerKey: "proj_oa",
                  key: "bad_cite",
                  text: "missing ref",
                  sourceKind: "cite"
                })
              )
              const badCiteErr = expectFailure(badCite)
              expect(badCiteErr).toBeInstanceOf(InvalidMemoryInputError)
              if (badCiteErr instanceof InvalidMemoryInputError) {
                expect(badCiteErr.code).toBe("invalid_source")
              }

              // Session and team scopes
              yield* alice.mutation(refs.public.memory.rememberFact, {
                scope: "session",
                ownerKey: "conv_1",
                key: "active_branch",
                text: "Working on p1/convex-memory-ledger-14172",
                nowMs: t0 + 20
              })
              yield* alice.mutation(refs.public.memory.rememberFact, {
                scope: "team",
                ownerKey: "team_core",
                key: "release_cadence",
                text: "Canary deploys promote to production after 30 minutes healthy",
                nowMs: t0 + 30
              })

              // Multi-scope search with BM25 query ranking
              const searchRes = yield* alice.query(refs.public.memory.searchFacts, {
                scopes: [
                  { scope: "user", ownerKey: aliceIdentity.subject },
                  { scope: "project", ownerKey: "proj_oa" },
                  { scope: "session", ownerKey: "conv_1" },
                  { scope: "team", ownerKey: "team_core" }
                ],
                query: "staging port 3220",
                nowMs: t0 + 100
              })
              expect(searchRes.totalActive).toBe(4)
              expect(searchRes.facts.length).toBeGreaterThanOrEqual(1)
              expect(searchRes.facts[0]!.fact.key).toBe("staging_port")
              expect(searchRes.conflicts).toHaveLength(0)

              // Revise with "update" then "correction"
              const rev1 = yield* alice.mutation(refs.public.memory.reviseFact, {
                scope: "project",
                ownerKey: "proj_oa",
                key: "staging_port",
                text: "Staging control plane listens on port 3221",
                reason: "update",
                nowMs: t0 + 200
              })
              expect(rev1.fact.version).toBe(2)
              expect(rev1.fact.state).toBe("current")
              expect(rev1.fact.reason).toBe("update")
              expect(rev1.supersededFactIds).toEqual([rProj.fact.factId])

              const rev2 = yield* alice.mutation(refs.public.memory.reviseFact, {
                scope: "project",
                ownerKey: "proj_oa",
                key: "staging_port",
                text: "Staging control plane listens on port 3222 (HTTPS)",
                reason: "correction",
                nowMs: t0 + 300
              })
              expect(rev2.fact.version).toBe(3)
              expect(rev2.fact.reason).toBe("correction")

              // Repeating identical live text is rejected as "same"
              const dupRemember = yield* Effect.result(
                alice.mutation(refs.public.memory.rememberFact, {
                  scope: "project",
                  ownerKey: "proj_oa",
                  key: "staging_port",
                  text: "Staging control plane listens on port 3222 (HTTPS)"
                })
              )
              const dupErr = expectFailure(dupRemember)
              expect(dupErr).toBeInstanceOf(InvalidMemoryInputError)
              if (dupErr instanceof InvalidMemoryInputError) {
                expect(dupErr.code).toBe("same")
              }

              // All 4 chains verify cleanly
              for (const [scope, ownerKey] of [
                ["user", aliceIdentity.subject],
                ["project", "proj_oa"],
                ["session", "conv_1"],
                ["team", "team_core"]
              ] as const) {
                const v = yield* alice.query(refs.public.memory.verifyMemoryChain, {
                  scope,
                  ownerKey
                })
                expect(v.ok).toBe(true)
                expect(v.status).toBe("ok")
              }
            })
        )

        test.effect(
          "detects contradictory writes as conflict, withholds from active facts, and requires revise(reason='resolve')",
          () =>
            Effect.gen(function*() {
              const c = yield* TestConfect
              const alice = c.withIdentity(aliceIdentity)
              const t0 = 1_750_000_000_000

              const v1 = yield* alice.mutation(refs.public.memory.rememberFact, {
                scope: "project",
                ownerKey: "proj_conflict",
                key: "staging_port",
                text: "3220",
                nowMs: t0
              })
              expect(v1.conflict).toBe(false)
              expect(v1.fact.state).toBe("current")

              // Contradictory remember transitions BOTH v1 and v2 into "conflict"
              const v2 = yield* alice.mutation(refs.public.memory.rememberFact, {
                scope: "project",
                ownerKey: "proj_conflict",
                key: "staging_port",
                text: "9999",
                nowMs: t0 + 10
              })
              expect(v2.conflict).toBe(true)
              expect(v2.fact.state).toBe("conflict")
              expect(v2.fact.version).toBe(2)
              expect(v2.conflictingFactIds).toEqual([v1.fact.factId, v2.fact.factId])

              // Search refuses to serve conflicting fact as active and reports it in conflicts[]
              const searchDuringConflict = yield* alice.query(
                refs.public.memory.searchFacts,
                {
                  scope: "project",
                  ownerKey: "proj_conflict",
                  nowMs: t0 + 20
                }
              )
              expect(searchDuringConflict.facts).toHaveLength(0)
              expect(searchDuringConflict.totalActive).toBe(0)
              expect(searchDuringConflict.conflictKeys).toEqual(["staging_port"])
              expect(searchDuringConflict.conflicts).toHaveLength(1)
              expect(searchDuringConflict.conflicts[0]!.versions.map((v) => v.text)).toEqual([
                "3220",
                "9999"
              ])

              // Revise with "update" or "correction" is refused while conflicted
              const nonResolve = yield* Effect.result(
                alice.mutation(refs.public.memory.reviseFact, {
                  scope: "project",
                  ownerKey: "proj_conflict",
                  key: "staging_port",
                  text: "3221",
                  reason: "update",
                  nowMs: t0 + 30
                })
              )
              const nonResolveErr = expectFailure(nonResolve)
              expect(nonResolveErr).toBeInstanceOf(InvalidMemoryInputError)
              if (nonResolveErr instanceof InvalidMemoryInputError) {
                expect(nonResolveErr.code).toBe("conflict_requires_resolve")
              }

              // Settling with reason="resolve" (even choosing one of the conflicting texts!) succeeds
              const resolved = yield* alice.mutation(refs.public.memory.reviseFact, {
                scope: "project",
                ownerKey: "proj_conflict",
                key: "staging_port",
                text: "3220",
                reason: "resolve",
                nowMs: t0 + 40
              })
              expect(resolved.conflict).toBe(false)
              expect(resolved.fact.state).toBe("current")
              expect(resolved.fact.version).toBe(3)
              expect(resolved.fact.text).toBe("3220")
              expect(resolved.supersededFactIds).toEqual([v1.fact.factId, v2.fact.factId])

              const afterResolve = yield* alice.query(refs.public.memory.searchFacts, {
                scope: "project",
                ownerKey: "proj_conflict",
                nowMs: t0 + 50
              })
              expect(afterResolve.conflicts).toHaveLength(0)
              expect(afterResolve.conflictKeys).toEqual([])
              expect(afterResolve.facts).toHaveLength(1)
              expect(afterResolve.facts[0]!.fact.text).toBe("3220")
              expect(afterResolve.facts[0]!.fact.version).toBe(3)
            })
        )

        test.effect("excludes early and expired facts based on validFromMs / validUntilMs", () =>
          Effect.gen(function*() {
            const c = yield* TestConfect
            const alice = c.withIdentity(aliceIdentity)

            yield* alice.mutation(refs.public.memory.rememberFact, {
              scope: "project",
              ownerKey: "proj_win",
              key: "freeze_window",
              text: "Deploy freeze active during Q4 launch",
              validFromMs: 1_000,
              validUntilMs: 2_000,
              nowMs: 500
            })

            // Early: nowMs < validFromMs
            const early = yield* alice.query(refs.public.memory.searchFacts, {
              scope: "project",
              ownerKey: "proj_win",
              nowMs: 999
            })
            expect(early.facts).toHaveLength(0)

            // Active at start boundary [validFromMs, validUntilMs)
            const atStart = yield* alice.query(refs.public.memory.searchFacts, {
              scope: "project",
              ownerKey: "proj_win",
              nowMs: 1_000
            })
            expect(atStart.facts).toHaveLength(1)

            // Active just before end boundary
            const beforeEnd = yield* alice.query(refs.public.memory.searchFacts, {
              scope: "project",
              ownerKey: "proj_win",
              nowMs: 1_999
            })
            expect(beforeEnd.facts).toHaveLength(1)

            // Expired at validUntilMs (half-open [start, until) matching memory.coax!)
            const expired = yield* alice.query(refs.public.memory.searchFacts, {
              scope: "project",
              ownerKey: "proj_win",
              nowMs: 2_000
            })
            expect(expired.facts).toHaveLength(0)
          })
        )

        test.effect(
          "cryptographic forget overwrites all versions to '', preserves hash chain, and detects tampered digest or exposed forgotten rows",
          () =>
            Effect.gen(function*() {
              const c = yield* TestConfect
              const alice = c.withIdentity(aliceIdentity)
              const t0 = 1_750_000_000_000

              yield* alice.mutation(refs.public.memory.rememberFact, {
                scope: "project",
                ownerKey: "proj_forget",
                key: "ephemeral_note",
                text: "Sensitive architecture codename: Project Obsidian",
                nowMs: t0
              })
              yield* alice.mutation(refs.public.memory.reviseFact, {
                scope: "project",
                ownerKey: "proj_forget",
                key: "ephemeral_note",
                text: "Updated codename: Project Quartz",
                reason: "update",
                nowMs: t0 + 10
              })
              yield* alice.mutation(refs.public.memory.rememberFact, {
                scope: "project",
                ownerKey: "proj_forget",
                key: "unrelated_fact",
                text: "Keep this intact across forget",
                nowMs: t0 + 20
              })

              const forgot = yield* alice.mutation(refs.public.memory.forgetFact, {
                scope: "project",
                ownerKey: "proj_forget",
                key: "ephemeral_note",
                nowMs: t0 + 30
              })
              expect(forgot.ok).toBe(true)
              expect(forgot.redactedEventCount).toBe(2)
              expect(forgot.forgottenFactCount).toBe(2)
              expect(forgot.chainVerified).toBe(true)

              // Forgotten fact is not returned; unrelated fact remains active
              const afterForget = yield* alice.query(refs.public.memory.searchFacts, {
                scope: "project",
                ownerKey: "proj_forget",
                nowMs: t0 + 40
              })
              expect(afterForget.facts.map((r) => r.fact.key)).toEqual(["unrelated_fact"])

              // Direct DB inspection: every historical version & event text is wiped to ""
              const { firstEventId, firstFactId } = yield* c.run(
                Effect.gen(function*() {
                  const reader = yield* DatabaseReader
                  const events = yield* reader
                    .table("memoryEvents")
                    .index("by_account_scope_owner_seq", (q) =>
                      q
                        .eq("accountId", aliceIdentity.subject)
                        .eq("scope", "project")
                        .eq("ownerKey", "proj_forget")
                    )
                    .collect()
                    .pipe(Effect.orDie)
                  const facts = yield* reader
                    .table("memoryFacts")
                    .index("by_account_scope_owner_key", (q) =>
                      q
                        .eq("accountId", aliceIdentity.subject)
                        .eq("scope", "project")
                        .eq("ownerKey", "proj_forget")
                        .eq("key", "ephemeral_note")
                    )
                    .collect()
                    .pipe(Effect.orDie)

                  expect(events).toHaveLength(4)
                  expect(events[0]!.redacted).toBe(true)
                  expect(events[0]!.text).toBe("")
                  expect(events[1]!.redacted).toBe(true)
                  expect(events[1]!.text).toBe("")
                  expect(events[2]!.redacted).toBe(false)
                  expect(events[2]!.text).toBe("Keep this intact across forget")
                  expect(events[3]!.op).toBe("forget")
                  expect(events[3]!.redacted).toBe(false)
                  expect(events[3]!.text).toBe("")
                  for (const f of facts) {
                    expect(f.state).toBe("forgotten")
                    expect(f.text).toBe("")
                  }
                  return {
                    firstEventId: events[0]!._id,
                    firstFactId: facts[0]!._id
                  }
                }),
                Schema.Struct({
                  firstEventId: Id("memoryEvents"),
                  firstFactId: Id("memoryFacts")
                })
              )

              // Chain verification passes cleanly
              const verified = yield* alice.query(refs.public.memory.verifyMemoryChain, {
                scope: "project",
                ownerKey: "proj_forget"
              })
              expect(verified.ok).toBe(true)
              expect(verified.status).toBe("ok")
              expect(verified.checkedCount).toBe(4)
              expect(verified.redactedCount).toBe(2)

              // Second forget on already-forgotten key returns MemoryFactNotFoundError
              const doubleForget = yield* Effect.result(
                alice.mutation(refs.public.memory.forgetFact, {
                  scope: "project",
                  ownerKey: "proj_forget",
                  key: "ephemeral_note"
                })
              )
              expect(expectFailure(doubleForget)).toBeInstanceOf(MemoryFactNotFoundError)

              // Re-remembering a previously forgotten key creates v3 while prior redacted events stay verified
              const reRemember = yield* alice.mutation(refs.public.memory.rememberFact, {
                scope: "project",
                ownerKey: "proj_forget",
                key: "ephemeral_note",
                text: "Fresh codename: Project Granite",
                nowMs: t0 + 50
              })
              expect(reRemember.fact.version).toBe(3)
              expect(reRemember.fact.state).toBe("current")
              const reVerified = yield* alice.query(refs.public.memory.verifyMemoryChain, {
                scope: "project",
                ownerKey: "proj_forget"
              })
              expect(reVerified.ok).toBe(true)
              expect(reVerified.checkedCount).toBe(5)
              expect(reVerified.redactedCount).toBe(2)

              // Tamper test 1: unredacted forgotten fact row in memoryFacts -> detected as "exposed"
              yield* c.run(
                Effect.gen(function*() {
                  const writer = yield* DatabaseWriter
                  yield* writer
                    .table("memoryFacts")
                    .patch(firstFactId, { text: "leaked plaintext" })
                    .pipe(Effect.orDie)
                })
              )
              const exposedFactCheck = yield* alice.query(
                refs.public.memory.verifyMemoryChain,
                { scope: "project", ownerKey: "proj_forget" }
              )
              expect(exposedFactCheck.ok).toBe(false)
              expect(exposedFactCheck.status).toBe("exposed")

              // Restore fact row, then tamper test 2: unredacted forgotten event row -> "exposed"
              yield* c.run(
                Effect.gen(function*() {
                  const writer = yield* DatabaseWriter
                  yield* writer
                    .table("memoryFacts")
                    .patch(firstFactId, { text: "" })
                    .pipe(Effect.orDie)
                  yield* writer
                    .table("memoryEvents")
                    .patch(firstEventId, { text: "unwiped secret" })
                    .pipe(Effect.orDie)
                })
              )
              const exposedEventCheck = yield* alice.query(
                refs.public.memory.verifyMemoryChain,
                { scope: "project", ownerKey: "proj_forget" }
              )
              expect(exposedEventCheck.ok).toBe(false)
              expect(exposedEventCheck.status).toBe("exposed")

              // Subsequent writes fail-closed on tampered chain!
              const writeOnTampered = yield* Effect.result(
                alice.mutation(refs.public.memory.rememberFact, {
                  scope: "project",
                  ownerKey: "proj_forget",
                  key: "another_key",
                  text: "must refuse on tampered chain"
                })
              )
              expect(expectFailure(writeOnTampered)).toBeInstanceOf(MemoryIntegrityError)

              // Restore event text, then tamper test 3: corrupted digest -> "digest"
              yield* c.run(
                Effect.gen(function*() {
                  const writer = yield* DatabaseWriter
                  yield* writer
                    .table("memoryEvents")
                    .patch(firstEventId, { text: "", digest: "f".repeat(64) })
                    .pipe(Effect.orDie)
                })
              )
              const tamperedDigestCheck = yield* alice.query(
                refs.public.memory.verifyMemoryChain,
                { scope: "project", ownerKey: "proj_forget" }
              )
              expect(tamperedDigestCheck.ok).toBe(false)
              expect(tamperedDigestCheck.status).toBe("digest")
            })
        )

        test.effect("refuses red-team secrets fail-closed before touching Convex tables", () =>
          Effect.gen(function*() {
            const c = yield* TestConfect
            const alice = c.withIdentity(aliceIdentity)

            const payloads = [
              "sk-1234567890abcdef1234",
              "sk-ant-api03-live-secret-999",
              "ghp_1234567890abcdefghij",
              "AKIAIOSFODNN7EXAMPLE",
              "nsec1qpzry9x8gf2tvdw0s3jn54khce6mua7l",
              "-----BEGIN PRIVATE KEY-----\nMIIEvQIBADANBgkqhkiG9w0BAQEFAA==",
              "Authorization: Bearer eyJhbGciOiJIUzI1NiJ9.payload.sig"
            ]

            for (const secret of payloads) {
              const res = yield* Effect.result(
                alice.mutation(refs.public.memory.rememberFact, {
                  scope: "user",
                  key: "leaked_cred",
                  text: secret
                })
              )
              const err = expectFailure(res)
              expect(err).toBeInstanceOf(MemorySecretDetectedError)
              // Error reason must never echo the raw secret
              if (err instanceof MemorySecretDetectedError) {
                expect(err.reason).not.toContain(secret)
              }
            }

            // Confirm zero events or facts were written
            const count = yield* c.run(
              Effect.gen(function*() {
                const reader = yield* DatabaseReader
                const events = yield* reader
                  .table("memoryEvents")
                  .index("by_account_scope_owner_seq", (q) =>
                    q
                      .eq("accountId", aliceIdentity.subject)
                      .eq("scope", "user")
                      .eq("ownerKey", aliceIdentity.subject)
                  )
                  .collect()
                  .pipe(Effect.orDie)
                const facts = yield* reader
                  .table("memoryFacts")
                  .index("by_account_updated", (q) =>
                    q.eq("accountId", aliceIdentity.subject)
                  )
                  .collect()
                  .pipe(Effect.orDie)
                return { events: events.length, facts: facts.length }
              }),
              Schema.Struct({ events: Schema.Number, facts: Schema.Number })
            )
            expect(count).toEqual({ events: 0, facts: 0 })
          })
        )

        test.effect(
          "MemoryLedgerStore.makeConvex mirrors Convex internal functions & maps Confect errors cleanly",
          () =>
            Effect.gen(function*() {
              const c = yield* TestConfect

              // Bridge ConvexAdminClient directly onto live convex-test internal functions
              const invokeConfectInternal = <T>(
                path: string,
                args: Record<string, unknown> = {}
              ): Effect.Effect<T, ConvexAdminError> => {
                const runRef = (): Effect.Effect<unknown, unknown> => {
                  switch (path) {
                    case "memory:rememberFactInternal":
                      return c.mutation(refs.internal.memory.rememberFactInternal, args as never)
                    case "memory:reviseFactInternal":
                      return c.mutation(refs.internal.memory.reviseFactInternal, args as never)
                    case "memory:forgetFactInternal":
                      return c.mutation(refs.internal.memory.forgetFactInternal, args as never)
                    case "memory:searchFactsInternal":
                      return c.query(refs.internal.memory.searchFactsInternal, args as never)
                    case "memory:verifyMemoryChainInternal":
                      return c.query(refs.internal.memory.verifyMemoryChainInternal, args as never)
                    default:
                      return Effect.fail(new Error(`Unexpected Convex path: ${path}`))
                  }
                }
                return runRef().pipe(
                  Effect.map((v) => v as T),
                  Effect.mapError((err) => {
                    const obj = err as Record<string, unknown>
                    return new ConvexAdminError(
                      typeof obj["reason"] === "string"
                        ? obj["reason"]
                        : String(err),
                      500,
                      err
                    )
                  })
                )
              }

              const mockAdmin = ConvexAdminClient.of({
                url: "http://convex.test",
                query: (path, args) => invokeConfectInternal(path, args),
                mutation: (path, args) => invokeConfectInternal(path, args),
                action: () => Effect.fail(new ConvexAdminError("unused", 500)),
                watchDesktopExec: () => Effect.succeed(null)
              })

              const store = MemoryLedgerStore.makeConvex(mockAdmin)
              expect(store.mode).toBe("convex")

              const r1 = yield* store.rememberFact("acct_bridge", {
                scope: "project",
                ownerKey: "proj_bridge",
                key: "build_cmd",
                text: "pnpm verify"
              })
              expect(r1.fact.version).toBe(1)
              expect(r1.fact.state).toBe("current")
              // Stripped of Convex _id/_creationTime
              expect("_id" in r1.fact).toBe(false)

              // Secret error mapped to status 400 + code "secret_detected"
              const secRes = yield* Effect.result(
                store.rememberFact("acct_bridge", {
                  scope: "project",
                  ownerKey: "proj_bridge",
                  key: "bad",
                  text: "ghp_1234567890abcdef"
                })
              )
              const secErr = expectFailure(secRes)
              expect(secErr).toBeInstanceOf(MemoryLedgerStoreError)
              expect(secErr.status).toBe(400)
              expect(secErr.code).toBe("secret_detected")
              expect(secErr.rule).toBe("github_token")

              // Conflict -> revise("update") mapped to 409 conflict_requires_resolve
              const r2 = yield* store.rememberFact("acct_bridge", {
                scope: "project",
                ownerKey: "proj_bridge",
                key: "build_cmd",
                text: "pnpm test"
              })
              expect(r2.conflict).toBe(true)

              const badRev = yield* Effect.result(
                store.reviseFact("acct_bridge", {
                  scope: "project",
                  ownerKey: "proj_bridge",
                  key: "build_cmd",
                  text: "pnpm verify",
                  reason: "update"
                })
              )
              const badRevErr = expectFailure(badRev)
              expect(badRevErr.status).toBe(409)
              expect(badRevErr.code).toBe("conflict_requires_resolve")

              const resolved = yield* store.reviseFact("acct_bridge", {
                scope: "project",
                ownerKey: "proj_bridge",
                key: "build_cmd",
                text: "pnpm verify",
                reason: "resolve"
              })
              expect(resolved.fact.version).toBe(3)

              const forgot = yield* store.forgetFact("acct_bridge", {
                scope: "project",
                ownerKey: "proj_bridge",
                key: "build_cmd"
              })
              expect(forgot.chainVerified).toBe(true)
              expect(forgot.redactedEventCount).toBe(3)

              const verified = yield* store.verifyChain("acct_bridge", {
                scope: "project",
                ownerKey: "proj_bridge"
              })
              expect(verified.ok).toBe(true)
              expect(verified.redactedCount).toBe(3)
            })
        )
      }
    )
  })

  describe("Effect MemoryLedgerStore.layerMemory & HTTP API (/api/memory/facts, /api/memory/verify)", () => {
    it.effect("exercises full MemoryLedgerStore.layerMemory lifecycle", () =>
      Effect.gen(function*() {
        const store = yield* MemoryLedgerStore
        expect(store.mode).toBe("memory")

        const r1 = yield* store.rememberFact("acct_mem_1", {
          scope: "user",
          key: "deploy_target",
          text: "Cloud Run us-central1",
          nowMs: 1_000
        })
        expect(r1.fact.ownerKey).toBe("acct_mem_1")
        expect(r1.fact.state).toBe("current")

        // Contradictory write triggers conflict
        const r2 = yield* store.rememberFact("acct_mem_1", {
          scope: "user",
          key: "deploy_target",
          text: "Fly.io iad",
          nowMs: 1_100
        })
        expect(r2.conflict).toBe(true)
        expect(r2.fact.state).toBe("conflict")

        const s1 = yield* store.searchFacts("acct_mem_1", { scope: "user", nowMs: 1_200 })
        expect(s1.facts).toHaveLength(0)
        expect(s1.conflictKeys).toEqual(["deploy_target"])

        const r3 = yield* store.reviseFact("acct_mem_1", {
          scope: "user",
          key: "deploy_target",
          text: "Cloud Run us-central1 (primary)",
          reason: "resolve",
          nowMs: 1_300
        })
        expect(r3.fact.version).toBe(3)
        expect(r3.fact.state).toBe("current")

        const forgot = yield* store.forgetFact("acct_mem_1", {
          scope: "user",
          key: "deploy_target",
          nowMs: 1_400
        })
        expect(forgot.chainVerified).toBe(true)
        expect(forgot.redactedEventCount).toBe(3)

        const v = yield* store.verifyChain("acct_mem_1", { scope: "user" })
        expect(v.ok).toBe(true)
        expect(v.checkedCount).toBe(4)
        expect(v.redactedCount).toBe(3)
      }).pipe(Effect.provide(MemoryLedgerStore.layerMemory))
    )

    it("serves authenticated /api/memory/facts (GET/POST/PATCH/DELETE) and /api/memory/verify (GET)", async () => {
      const token = "tok_mem_api_999"
      const { handler, dispose } = makeApiHandler({ authMode: "required", token })
      const authHeaders = {
        authorization: `Bearer ${token}`,
        "content-type": "application/json"
      }

      try {
        // 1. Unauthenticated request rejected with 401
        const unauthRes = await handler(new Request("http://localhost/api/memory/facts"))
        expect(unauthRes.status).toBe(401)

        // 2. Red-team secret rejected with 400 secret_detected
        const secretRes = await handler(
          new Request("http://localhost/api/memory/facts", {
            method: "POST",
            headers: authHeaders,
            body: JSON.stringify({
              scope: "project",
              ownerKey: "proj_api",
              key: "api_secret",
              text: "sk-ant-api03-supersecret"
            })
          })
        )
        expect(secretRes.status).toBe(400)
        const secretBody = (await secretRes.json()) as { code: string; rule: string }
        expect(secretBody.code).toBe("secret_detected")
        expect(secretBody.rule).toBe("anthropic_api_key")

        // 3. POST remember fact (201)
        const createRes = await handler(
          new Request("http://localhost/api/memory/facts", {
            method: "POST",
            headers: authHeaders,
            body: JSON.stringify({
              scope: "project",
              ownerKey: "proj_api",
              key: "staging_port",
              text: "3220",
              validFromMs: 1_000,
              validUntilMs: 10_000,
              nowMs: 2_000
            })
          })
        )
        expect(createRes.status).toBe(201)
        const createBody = (await createRes.json()) as {
          ok: boolean
          conflict: boolean
          fact: { version: number; state: string }
        }
        expect(createBody.ok).toBe(true)
        expect(createBody.conflict).toBe(false)
        expect(createBody.fact.version).toBe(1)

        // 4. GET search within and outside validity window
        const getActive = await handler(
          new Request(
            "http://localhost/api/memory/facts?scope=project&ownerKey=proj_api&q=3220&nowMs=5000",
            { headers: authHeaders }
          )
        )
        expect(getActive.status).toBe(200)
        const activeBody = (await getActive.json()) as {
          facts: Array<{ fact: { key: string; text: string } }>
          conflictKeys: Array<string>
        }
        expect(activeBody.facts).toHaveLength(1)
        expect(activeBody.facts[0]!.fact.key).toBe("staging_port")

        const getExpired = await handler(
          new Request(
            "http://localhost/api/memory/facts?scope=project&ownerKey=proj_api&nowMs=10000",
            { headers: authHeaders }
          )
        )
        const expiredBody = (await getExpired.json()) as { facts: Array<unknown> }
        expect(expiredBody.facts).toHaveLength(0)

        // 5. Contradictory POST -> conflict -> PATCH("update") 409 -> PATCH("resolve") 200
        const conflictRes = await handler(
          new Request("http://localhost/api/memory/facts", {
            method: "POST",
            headers: authHeaders,
            body: JSON.stringify({
              scope: "project",
              ownerKey: "proj_api",
              key: "staging_port",
              text: "9999",
              nowMs: 3_000
            })
          })
        )
        expect(conflictRes.status).toBe(201)
        const conflictBody = (await conflictRes.json()) as { conflict: boolean }
        expect(conflictBody.conflict).toBe(true)

        const badPatch = await handler(
          new Request("http://localhost/api/memory/facts", {
            method: "PATCH",
            headers: authHeaders,
            body: JSON.stringify({
              scope: "project",
              ownerKey: "proj_api",
              key: "staging_port",
              text: "3221",
              reason: "update",
              nowMs: 3_500
            })
          })
        )
        expect(badPatch.status).toBe(409)

        const resolvePatch = await handler(
          new Request("http://localhost/api/memory/facts", {
            method: "PATCH",
            headers: authHeaders,
            body: JSON.stringify({
              scope: "project",
              ownerKey: "proj_api",
              key: "staging_port",
              text: "3221",
              reason: "resolve",
              nowMs: 4_000
            })
          })
        )
        expect(resolvePatch.status).toBe(200)
        const resolvedBody = (await resolvePatch.json()) as {
          fact: { version: number; text: string; state: string }
        }
        expect(resolvedBody.fact.version).toBe(3)
        expect(resolvedBody.fact.text).toBe("3221")
        expect(resolvedBody.fact.state).toBe("current")

        // 6. DELETE forget via query params -> 200 with chainVerified: true
        const delRes = await handler(
          new Request(
            "http://localhost/api/memory/facts?scope=project&ownerKey=proj_api&key=staging_port&nowMs=4500",
            { method: "DELETE", headers: authHeaders }
          )
        )
        expect(delRes.status).toBe(200)
        const delBody = (await delRes.json()) as {
          ok: boolean
          chainVerified: boolean
          redactedEventCount: number
        }
        expect(delBody.ok).toBe(true)
        expect(delBody.chainVerified).toBe(true)
        expect(delBody.redactedEventCount).toBe(3)

        // 7. GET /api/memory/verify returns intact hash chain
        const verifyRes = await handler(
          new Request(
            "http://localhost/api/memory/verify?scope=project&ownerKey=proj_api",
            { headers: authHeaders }
          )
        )
        expect(verifyRes.status).toBe(200)
        const verifyBody = (await verifyRes.json()) as {
          ok: boolean
          status: string
          checkedCount: number
          redactedCount: number
        }
        expect(verifyBody.ok).toBe(true)
        expect(verifyBody.status).toBe("ok")
        expect(verifyBody.checkedCount).toBe(4)
        expect(verifyBody.redactedCount).toBe(3)

        // 8. Multi-scope GET (?projectId=...&teamId=...) and DELETE with JSON body
        await handler(
          new Request("http://localhost/api/memory/facts", {
            method: "POST",
            headers: authHeaders,
            body: JSON.stringify({
              scope: "user",
              key: "timezone",
              text: "America/Chicago"
            })
          })
        )
        await handler(
          new Request("http://localhost/api/memory/facts", {
            method: "POST",
            headers: authHeaders,
            body: JSON.stringify({
              scope: "team",
              ownerKey: "team_api",
              key: "deploy_window",
              text: "Weekdays 09:00-17:00 CST"
            })
          })
        )
        const multiScopeRes = await handler(
          new Request(
            "http://localhost/api/memory/facts?projectId=proj_api&teamId=team_api",
            { headers: authHeaders }
          )
        )
        expect(multiScopeRes.status).toBe(200)
        const multiBody = (await multiScopeRes.json()) as {
          facts: Array<{ fact: { key: string } }>
        }
        expect(multiBody.facts.map((r) => r.fact.key).sort()).toEqual([
          "deploy_window",
          "timezone"
        ])

        const delJsonRes = await handler(
          new Request("http://localhost/api/memory/facts", {
            method: "DELETE",
            headers: authHeaders,
            body: JSON.stringify({
              scope: "team",
              ownerKey: "team_api",
              key: "deploy_window"
            })
          })
        )
        expect(delJsonRes.status).toBe(200)
        const delJsonBody = (await delJsonRes.json()) as {
          ok: boolean
          chainVerified: boolean
        }
        expect(delJsonBody.ok).toBe(true)
        expect(delJsonBody.chainVerified).toBe(true)
      } finally {
        await dispose()
      }
    })
  })

  describe("Cloud Runtime Sync Bridge: SessionHub MWW_PINNED prefetch & Sandbox /local/memory/* loopback proxy", () => {
    interface CapturedTurnDispatch {
      readonly session: string
      readonly task: string
      readonly pinned?: string | undefined
      readonly resume?: boolean | undefined
    }

    const makeMockRemoteBackend = (dispatched: Array<CapturedTurnDispatch>) =>
      Layer.succeed(
        WorkerBackend,
        WorkerBackend.of({
          mode: "remote_sandbox",
          health: () =>
            Effect.succeed({
              mode: "remote_sandbox" as const,
              controlPlaneOk: true,
              worker: { binary: "mock", source: "mock", ready: true, label: "mock" }
            }),
          direct: {
            sendTask: (sessionId, req) =>
              Effect.sync(() => {
                dispatched.push({
                  session: sessionId,
                  task: req.task,
                  pinned: req.pinned,
                  resume: req.resume
                })
              }),
            sendAnswer: () => Effect.void,
            sendSteer: () => Effect.void,
            sendStop: () => Effect.void
          },
          attach: () =>
            Effect.succeed({
              mode: "remote_sandbox" as const,
              pid: null,
              sandboxId: "sbx_mem_test",
              sendTask: (req) =>
                Effect.sync(() => {
                  dispatched.push({
                    session: req.session,
                    task: req.task,
                    pinned: req.pinned,
                    resume: req.resume
                  })
                }),
              sendAnswer: () => Effect.void,
              sendSteer: () => Effect.void,
              sendStop: () => Effect.void
            })
        })
      )

    it.effect(
      "standalone /chat SessionHub startTurn & resumeTurn recall user facts, surface conflicts, withhold conflicting/forgotten facts, and verify chain",
      () =>
        Effect.gen(function*() {
          const dispatched: Array<CapturedTurnDispatch> = []
          const mockBackend = makeMockRemoteBackend(dispatched)
          const eventLayer = SessionEventStore.layerMemory
          const memLayer = MemoryLedgerStore.layerMemory
          const hubLayer = SessionHub.layer.pipe(
            Layer.provide(Layer.mergeAll(mockBackend, eventLayer, memLayer))
          )
          const fullLayer = Layer.mergeAll(hubLayer, eventLayer, memLayer)

          yield* Effect.gen(function*() {
            const memStore = yield* MemoryLedgerStore
            const hub = yield* SessionHub
            const acct = "acct_standalone_mem"
            const ctx = { accountId: acct, accountKind: "person" as const, label: "Alice" }

            // Chat A: remember durable user fact
            yield* memStore.rememberFact(acct, {
              scope: "user",
              key: "staging_port",
              text: "3220",
              sourceConversationId: "chat_a",
              sourceTurnId: "trn_a1"
            })
            yield* memStore.rememberFact(acct, {
              scope: "user",
              key: "preferred_editor",
              text: "neovim with coax lsp",
              sourceConversationId: "chat_a",
              sourceTurnId: "trn_a2"
            })

            // Chat B (brand-new standalone conversation): receives verified facts in MWW_PINNED
            yield* hub.startTurn("chat_b", { task: "Check my environment" }, ctx)
            expect(dispatched).toHaveLength(1)
            const turnB = dispatched[0]!
            expect(turnB.session).toBe("chat_b")
            expect(turnB.pinned).toBeDefined()
            expect(turnB.pinned!).toContain("# Active Verified Memory Facts")
            expect(turnB.pinned!).toContain("- [user] staging_port (v1): 3220")
            expect(turnB.pinned!).toContain("- [user] preferred_editor (v1): neovim with coax lsp")
            expect(turnB.pinned!).toContain("$OA_SANDBOX_MEMORY_URL/facts")
            expect(turnB.pinned!).not.toContain("# Memory Conflicts Requiring Resolution")

            // Revise staging_port -> v2: 3221
            yield* memStore.reviseFact(acct, {
              scope: "user",
              key: "staging_port",
              text: "3221",
              reason: "update",
              sourceConversationId: "chat_b"
            })

            yield* hub.startTurn("chat_c", { task: "What port does staging use?" }, ctx)
            expect(dispatched).toHaveLength(2)
            const turnC = dispatched[1]!
            expect(turnC.pinned!).toContain("- [user] staging_port (v2): 3221")
            expect(turnC.pinned!).not.toContain("3220")

            // Contradictory write -> triggers conflict; withheld from verified facts & surfaced in conflicts section
            const conflictWrite = yield* memStore.rememberFact(acct, {
              scope: "user",
              key: "staging_port",
              text: "9999",
              sourceConversationId: "chat_c"
            })
            expect(conflictWrite.conflict).toBe(true)

            yield* hub.startTurn("chat_d", { task: "Continue deployment" }, ctx)
            expect(dispatched).toHaveLength(3)
            const turnD = dispatched[2]!
            const [activePartD, conflictPartD] = turnD.pinned!.split(
              "# Memory Conflicts Requiring Resolution"
            )
            expect(activePartD).toContain("- [user] preferred_editor (v1): neovim with coax lsp")
            expect(activePartD).not.toContain("staging_port")
            expect(activePartD).not.toContain("3221")
            expect(activePartD).not.toContain("9999")
            expect(conflictPartD).toBeDefined()
            expect(conflictPartD!).toContain("- [user] staging_port:")
            expect(conflictPartD!).toContain("- v2: 3221")
            expect(conflictPartD!).toContain("- v3: 9999")

            // Verify resumeTurn (recoverActiveTurns) on standalone /chat ALSO injects MWW_PINNED memory & conflicts!
            const recoverySummary = yield* hub.recoverActiveTurns({
              reason: "test_standalone_resume",
              nowMs: Date.now() + 60_000
            })
            expect(recoverySummary.recovered.length).toBeGreaterThanOrEqual(1)
            const resumedDispatch = dispatched.find((d) => d.resume === true && d.session === "chat_d")
            expect(resumedDispatch).toBeDefined()
            expect(resumedDispatch!.pinned).toBeDefined()
            expect(resumedDispatch!.pinned!).toContain("# Active Verified Memory Facts")
            expect(resumedDispatch!.pinned!).toContain("- [user] preferred_editor (v1): neovim with coax lsp")
            expect(resumedDispatch!.pinned!).toContain("# Memory Conflicts Requiring Resolution")
            expect(resumedDispatch!.pinned!).toContain("- [user] staging_port:")
            expect(resumedDispatch!.pinned!).toContain("$OA_SANDBOX_MEMORY_URL/facts")

            // Cryptographic forget removes staging_port completely from subsequent MWW_PINNED while chain verifies cleanly
            const forgot = yield* memStore.forgetFact(acct, {
              scope: "user",
              key: "staging_port"
            })
            expect(forgot.chainVerified).toBe(true)

            yield* hub.startTurn("chat_e", { task: "Fresh session after forget" }, ctx)
            const turnE = dispatched[dispatched.length - 1]!
            expect(turnE.session).toBe("chat_e")
            expect(turnE.pinned!).toContain("- [user] preferred_editor (v1): neovim with coax lsp")
            expect(turnE.pinned!).not.toContain("staging_port")
            expect(turnE.pinned!).not.toContain("3220")
            expect(turnE.pinned!).not.toContain("3221")
            expect(turnE.pinned!).not.toContain("9999")
            expect(turnE.pinned!).not.toContain("# Memory Conflicts Requiring Resolution")

            const verified = yield* memStore.verifyChain(acct, { scope: "user" })
            expect(verified.ok).toBe(true)
            expect(verified.status).toBe("ok")
          }).pipe(Effect.provide(fullLayer))
        })
    )

    it.effect(
      "project SessionHub startTurn & resumeTurn merge user + project facts and conflicts within MAX_PINNED_CONTEXT_BYTES",
      () =>
        Effect.gen(function*() {
          const dispatched: Array<CapturedTurnDispatch> = []
          const mockBackend = makeMockRemoteBackend(dispatched)
          const eventLayer = SessionEventStore.layerMemory
          const teamLayer = TeamProjectStore.layerMemory
          const wsLayer = ProjectWorkspaceStore.layerMemory.pipe(Layer.provide(teamLayer))
          const memLayer = MemoryLedgerStore.layerMemory
          const hubLayer = SessionHub.layer.pipe(
            Layer.provide(Layer.mergeAll(mockBackend, eventLayer, teamLayer, wsLayer, memLayer))
          )
          const fullLayer = Layer.mergeAll(hubLayer, eventLayer, teamLayer, wsLayer, memLayer)

          yield* Effect.gen(function*() {
            const teamStore = yield* TeamProjectStore
            const wsStore = yield* ProjectWorkspaceStore
            const memStore = yield* MemoryLedgerStore
            const hub = yield* SessionHub
            const acct = "acct_project_mem"
            const ctx = { accountId: acct, accountKind: "person" as const, label: "Alice" }

            const project = yield* teamStore.upsertProject(acct, {
              name: "Cloud Memory Bridge",
              goal: "Guarantee durable recall across compactions",
              instructions: "Z".repeat(MAX_PINNED_CONTEXT_BYTES + 2048),
              githubRepo: "OpenAgentsInc/openagents.com"
            })
            yield* wsStore.updateMemory(acct, project.id, "- Canonical branch is main")

            yield* memStore.rememberFact(acct, {
              scope: "user",
              key: "response_style",
              text: "Concise with clickable file links"
            })
            yield* memStore.rememberFact(acct, {
              scope: "project",
              ownerKey: project.id,
              key: "deploy_region",
              text: "us-central1 Cloud Run gen2"
            })
            // Add a project conflict as well
            yield* memStore.rememberFact(acct, {
              scope: "project",
              ownerKey: project.id,
              key: "canary_tag",
              text: "canary"
            })
            yield* memStore.rememberFact(acct, {
              scope: "project",
              ownerKey: project.id,
              key: "canary_tag",
              text: "staging-canary"
            })

            yield* hub.startTurn(
              "proj_sess_1",
              { task: "Deploy to us-central1", projectId: project.id },
              ctx
            )
            expect(dispatched).toHaveLength(1)
            const first = dispatched[0]!
            expect(first.pinned).toBeDefined()
            expect(Buffer.byteLength(first.pinned!, "utf8")).toBeLessThanOrEqual(
              MAX_PINNED_CONTEXT_BYTES
            )
            expect(first.pinned!).toContain("## Project Goal\nGuarantee durable recall across compactions")
            expect(first.pinned!).toContain("## Project Memory (MEMORY.md)\n- Canonical branch is main")
            expect(first.pinned!).toContain("# Active Verified Memory Facts")
            expect(first.pinned!).toContain("- [user] response_style (v1): Concise with clickable file links")
            expect(first.pinned!).toContain("- [project] deploy_region (v1): us-central1 Cloud Run gen2")
            expect(first.pinned!).toContain("# Memory Conflicts Requiring Resolution")
            expect(first.pinned!).toContain("- [project] canary_tag:")
            expect(first.pinned!).toContain("$OA_SANDBOX_MEMORY_URL/facts")

            // Resume interrupted project turn preserves merged user + project memory within 24 KiB
            const rec = yield* hub.recoverActiveTurns({
              reason: "test_project_resume",
              nowMs: Date.now() + 60_000
            })
            expect(rec.recovered.some((r) => r.conversation === "proj_sess_1")).toBe(true)
            const resumed = dispatched.find((d) => d.resume === true && d.session === "proj_sess_1")
            expect(resumed).toBeDefined()
            expect(Buffer.byteLength(resumed!.pinned!, "utf8")).toBeLessThanOrEqual(
              MAX_PINNED_CONTEXT_BYTES
            )
            expect(resumed!.pinned!).toContain("- [user] response_style (v1): Concise with clickable file links")
            expect(resumed!.pinned!).toContain("- [project] deploy_region (v1): us-central1 Cloud Run gen2")
            expect(resumed!.pinned!).toContain("# Memory Conflicts Requiring Resolution")
          }).pipe(Effect.provide(fullLayer))
        })
    )

    it.effect(
      "secret-scanner rejection prevents secrets from entering MemoryLedgerStore or MWW_PINNED",
      () =>
        Effect.gen(function*() {
          const dispatched: Array<CapturedTurnDispatch> = []
          const mockBackend = makeMockRemoteBackend(dispatched)
          const eventLayer = SessionEventStore.layerMemory
          const memLayer = MemoryLedgerStore.layerMemory
          const hubLayer = SessionHub.layer.pipe(
            Layer.provide(Layer.mergeAll(mockBackend, eventLayer, memLayer))
          )
          const fullLayer = Layer.mergeAll(hubLayer, eventLayer, memLayer)

          yield* Effect.gen(function*() {
            const memStore = yield* MemoryLedgerStore
            const hub = yield* SessionHub
            const acct = "acct_secret_guard"
            const ctx = { accountId: acct, accountKind: "person" as const, label: "Alice" }

            const secrets = [
              "sk-ant-api03-never-leak-into-pinned-001",
              "ghp_neverleakintopinned1234567890",
              "AKIAIOSFODNN7EXAMPLE",
              "-----BEGIN PRIVATE KEY-----\nMIIEvQIBADANBgkqhkiG9w0BAQEFAA=="
            ]
            for (const secret of secrets) {
              const res = yield* Effect.result(
                memStore.rememberFact(acct, {
                  scope: "user",
                  key: "cred_attempt",
                  text: secret
                })
              )
              const err = expectFailure(res)
              expect(err).toBeInstanceOf(MemoryLedgerStoreError)
              expect(err.code).toBe("secret_detected")
            }

            yield* hub.startTurn("chat_clean", { task: "Verify no secrets leaked" }, ctx)
            expect(dispatched).toHaveLength(1)
            const pinned = dispatched[0]!.pinned ?? ""
            for (const secret of secrets) {
              expect(pinned).not.toContain(secret)
            }
            expect(pinned).not.toContain("cred_attempt")
          }).pipe(Effect.provide(fullLayer))
        })
    )

    it(
      "E2E secret-isolated sandbox loopback proxy: bridge-server /local/memory/* -> Control Plane /api/internal/memory/* -> MemoryLedgerStore with zero raw secrets leaked",
      { timeout: 25_000 },
      async () => {
        const getFreePort = (): Promise<number> =>
          new Promise((resolve, reject) => {
            const srv = net.createServer()
            srv.unref()
            srv.on("error", reject)
            srv.listen(0, "127.0.0.1", () => {
              const addr = srv.address()
              if (addr && typeof addr === "object") {
                const port = addr.port
                srv.close(() => resolve(port))
              } else {
                srv.close(() => reject(new Error("Failed to get free port")))
              }
            })
          })

        const readHttpBody = (req: http.IncomingMessage): Promise<string> =>
          new Promise((resolve, reject) => {
            const chunks: Array<Buffer> = []
            req.on("data", (c: Buffer) => chunks.push(c))
            req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")))
            req.on("error", reject)
          })

        const startNodeServer = async (
          handler: (req: http.IncomingMessage, res: http.ServerResponse) => void | Promise<void>
        ): Promise<{ readonly server: http.Server; readonly origin: string }> => {
          const port = await getFreePort()
          const server = http.createServer((req, res) => {
            Promise.resolve(handler(req, res)).catch((err) => {
              if (!res.headersSent) {
                res.statusCode = 500
                res.end(String(err))
              }
            })
          })
          await new Promise<void>((resolve) => server.listen(port, "127.0.0.1", resolve))
          return { server, origin: `http://127.0.0.1:${port}` }
        }

        const waitForHealth = async (url: string, headers: Record<string, string>) => {
          const deadline = Date.now() + 10_000
          // arch-allow-timer: live HTTP server startup readiness poll
          while (Date.now() < deadline) {
            try {
              const res = await fetch(url, { headers })
              if (res.ok) return
            } catch {
              // retry
            }
            await new Promise((r) => setTimeout(r, 80))
          }
          throw new Error(`Timed out waiting for ${url}`)
        }

        const waitUntil = async (fn: () => Promise<boolean>, timeoutMs = 12_000) => {
          const deadline = Date.now() + timeoutMs
          // arch-allow-timer: live memory distillation subprocess condition poll
          while (Date.now() < deadline) {
            if (await fn()) return
            await new Promise((r) => setTimeout(r, 60))
          }
          throw new Error("Timed out waiting for condition")
        }

        const waitForExit = (child: ChildProcess): Promise<void> =>
          new Promise((resolve) => {
            if (child.exitCode !== null || child.killed) {
              resolve()
              return
            }
            const timer = setTimeout(() => {
              child.kill("SIGKILL")
              resolve()
            }, 3_000)
            child.once("exit", () => {
              clearTimeout(timer)
              resolve()
            })
          })

        const collectAllFileContents = async (rootDir: string): Promise<string> => {
          const parts: Array<string> = []
          const walk = async (dir: string) => {
            const entries = await fs.readdir(dir, { withFileTypes: true }).catch(() => [])
            for (const entry of entries) {
              const full = path.join(dir, entry.name)
              if (entry.isDirectory()) {
                await walk(full)
              } else if (entry.isFile()) {
                const text = await fs.readFile(full, "utf8").catch(() => "")
                parts.push(text)
              }
            }
          }
          await walk(rootDir)
          return parts.join("\n")
        }

        const bridgeToken = "e2e_mem_bridge_secret_DO_NOT_LEAK_44444"
        const convexAdminKey = "convex_prod_admin_DO_NOT_LEAK_99999"
        const workosApiKey = "workos_secret_key_DO_NOT_LEAK_88888"
        const sessionSecret = "cp_session_secret_DO_NOT_LEAK_77777"
        const prevBridgeToken = process.env["OA_SANDBOX_BRIDGE_TOKEN"]
        process.env["OA_SANDBOX_BRIDGE_TOKEN"] = bridgeToken

        const memoryStore = MemoryLedgerStore.makeMemory()
        const { handler: cpHandler, dispose: cpDispose } = makeApiHandler({
          authMode: "required",
          memoryStore
        })

        // 1. Direct /api/internal/memory/* auth hardening checks
        const unauthInternal = await cpHandler(
          new Request("http://localhost/api/internal/memory/facts?accountId=acct_1")
        )
        expect(unauthInternal.status).toBe(401)

        const wrongTokenInternal = await cpHandler(
          new Request("http://localhost/api/internal/memory/verify?scope=user&accountId=acct_1", {
            headers: { "x-oa-sandbox-token": "wrong_token" }
          })
        )
        expect(wrongTokenInternal.status).toBe(401)

        const missingAccountInternal = await cpHandler(
          new Request("http://localhost/api/internal/memory/facts", {
            headers: { "x-oa-sandbox-token": bridgeToken }
          })
        )
        expect(missingAccountInternal.status).toBe(400)

        const cpServer = await startNodeServer(async (req, res) => {
          if (req.url?.endsWith("/api/internal/sandbox/events")) {
            await readHttpBody(req)
            res.statusCode = 200
            res.setHeader("content-type", "application/json")
            res.end(JSON.stringify({ ok: true, lastEventId: 1 }))
            return
          }
          const rawBody =
            req.method !== "GET" && req.method !== "HEAD" ? await readHttpBody(req) : undefined
          const webReq = new Request(`${cpServer.origin}${req.url || "/"}`, {
            method: req.method ?? "GET",
            headers: req.headers as Record<string, string>,
            ...(rawBody !== undefined ? { body: rawBody } : {})
          })
          const webRes = await cpHandler(webReq)
          res.statusCode = webRes.status
          webRes.headers.forEach((v, k) => res.setHeader(k, v))
          res.end(Buffer.from(await webRes.arrayBuffer()))
        })

        const accountId = "acct_sandbox_mem_e2e"
        const projectId = "proj_sandbox_mem_e2e"
        await Effect.runPromise(
          memoryStore.rememberFact(accountId, {
            scope: "user",
            key: "initial_pref",
            text: "Use strict TypeScript"
          })
        )

        const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "oa-mem-loopback-e2e-"))
        const ws = path.join(tmpDir, "workspace")
        const cacheDir = path.join(tmpDir, "cache")
        const workerScript = path.join(tmpDir, "mem-probe-worker.mjs")
        const workerReportPath = path.join(tmpDir, "worker-report.json")
        await fs.mkdir(ws, { recursive: true })
        await fs.mkdir(cacheDir, { recursive: true })

        await fs.writeFile(
          workerScript,
          `#!${process.execPath}
import fs from "node:fs"
import readline from "node:readline"

if (process.argv.includes("--auth")) {
  process.stdout.write(JSON.stringify({ ready: true, source: "mock", label: "mock" }) + "\\n")
  process.exit(0)
}

const emit = (obj) => process.stdout.write(JSON.stringify(obj) + "\\n")
emit({ kind: "ready" })

let latestPinned = ""
const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity })
rl.on("line", async (line) => {
  const msg = JSON.parse(line || "{}")
  if (typeof msg.pinned === "string") {
    latestPinned = msg.pinned
    return
  }
  if (!msg.task) return
  emit({ kind: "turn", turn: 1, source: "worker", id: "t-1", text: "" })

  const memUrl = process.env.OA_SANDBOX_MEMORY_URL || ""
  const memSecret = process.env.OA_SANDBOX_MEMORY_SECRET || ""
  const authFilePath = process.env.OA_DESKTOP_AUTH_FILE || ""
  const authFileRaw = authFilePath ? fs.readFileSync(authFilePath, "utf8") : ""

  // 1. Bad session secret rejected with 401
  const badSecretRes = await fetch(memUrl + "/facts?scope=user", {
    headers: { "x-oa-session-secret": "bad_secret" }
  })

  // 2. Secret-scanner refusal via loopback proxy (400 secret_detected)
  const secretRejectRes = await fetch(memUrl + "/facts", {
    method: "POST",
    headers: { "content-type": "application/json", "x-oa-session-secret": memSecret },
    body: JSON.stringify({
      scope: "user",
      key: "leaked_api_key",
      text: "sk-ant-api03-worker-secret-value"
    })
  })
  const secretRejectBody = await secretRejectRes.json()

  // 3. Remember project fact (intentionally spoofing accountId and omitting ownerKey)
  const postProjRes = await fetch(memUrl + "/facts", {
    method: "POST",
    headers: { "content-type": "application/json", "x-oa-session-secret": memSecret },
    body: JSON.stringify({
      accountId: "acct_attacker_spoof",
      scope: "project",
      key: "staging_port",
      text: "3220"
    })
  })
  const postProjBody = await postProjRes.json()

  // 4. Search project facts via GET (omitting ownerKey)
  const getProjRes = await fetch(memUrl + "/facts?scope=project&q=3220", {
    headers: { "x-oa-session-secret": memSecret }
  })
  const getProjBody = await getProjRes.json()

  // 5. Contradictory POST -> conflict -> PATCH(update) 409 -> PATCH(resolve) 200
  const conflictPostRes = await fetch(memUrl + "/facts", {
    method: "POST",
    headers: { "content-type": "application/json", "x-oa-session-secret": memSecret },
    body: JSON.stringify({
      scope: "project",
      key: "staging_port",
      text: "9999"
    })
  })
  const conflictPostBody = await conflictPostRes.json()

  const badPatchRes = await fetch(memUrl + "/facts", {
    method: "PATCH",
    headers: { "content-type": "application/json", "x-oa-session-secret": memSecret },
    body: JSON.stringify({
      scope: "project",
      key: "staging_port",
      text: "3221",
      reason: "update"
    })
  })

  const resolvePatchRes = await fetch(memUrl + "/facts", {
    method: "PATCH",
    headers: { "content-type": "application/json", "x-oa-session-secret": memSecret },
    body: JSON.stringify({
      scope: "project",
      key: "staging_port",
      text: "3221",
      reason: "resolve"
    })
  })
  const resolvePatchBody = await resolvePatchRes.json()

  // 6. DELETE forget project fact
  const delProjRes = await fetch(memUrl + "/facts?scope=project&key=staging_port", {
    method: "DELETE",
    headers: { "x-oa-session-secret": memSecret }
  })
  const delProjBody = await delProjRes.json()

  // 7. GET verify project chain
  const verifyProjRes = await fetch(memUrl + "/verify?scope=project", {
    headers: { "x-oa-session-secret": memSecret }
  })
  const verifyProjBody = await verifyProjRes.json()

  // 8. Persist a durable user fact that remains live in Control Plane MemoryLedgerStore
  const persistUserRes = await fetch(memUrl + "/facts", {
    method: "POST",
    headers: { "content-type": "application/json", "x-oa-session-secret": memSecret },
    body: JSON.stringify({
      accountId: "acct_attacker_spoof",
      scope: "user",
      key: "remembered_in_sandbox",
      text: "convex-synced-ok"
    })
  })
  const persistUserBody = await persistUserRes.json()

  fs.writeFileSync(
    ${JSON.stringify(workerReportPath)},
    JSON.stringify({
      envDump: JSON.stringify(process.env),
      latestPinned,
      memUrl,
      memSecret,
      authFileRaw,
      badSecretStatus: badSecretRes.status,
      secretRejectStatus: secretRejectRes.status,
      secretRejectBody,
      postProjStatus: postProjRes.status,
      postProjBody,
      getProjStatus: getProjRes.status,
      getProjBody,
      conflictPostStatus: conflictPostRes.status,
      conflictPostBody,
      badPatchStatus: badPatchRes.status,
      resolvePatchStatus: resolvePatchRes.status,
      resolvePatchBody,
      delProjStatus: delProjRes.status,
      delProjBody,
      verifyProjStatus: verifyProjRes.status,
      verifyProjBody,
      persistUserStatus: persistUserRes.status,
      persistUserBody
    })
  )

  emit({ kind: "reply", text: "memory_loopback_ok" })
  emit({ kind: "ended", ending: "finished", text: "memory_loopback_ok" })
})
`,
          { mode: 0o755 }
        )

        const bridgePort = await getFreePort()
        const bridgeBaseUrl = `http://127.0.0.1:${bridgePort}`
        const bridge = spawn(
          process.execPath,
          ["--experimental-strip-types", path.resolve("src/sandbox/bridge-server.ts")],
          {
            env: {
              ...process.env,
              PORT: String(bridgePort),
              OA_SANDBOX_BRIDGE_HOST: "127.0.0.1",
              OA_SANDBOX_BRIDGE_TOKEN: bridgeToken,
              CONVEX_DEPLOY_KEY: convexAdminKey,
              WORKOS_API_KEY: workosApiKey,
              OA_SESSION_SECRET: sessionSecret,
              OA_WORKER_BIN: workerScript,
              OA_SANDBOX_WORKSPACE: ws,
              OA_SANDBOX_REPO_CACHE: cacheDir,
              OA_CONTROL_PLANE_ORIGIN: cpServer.origin
            },
            stdio: ["ignore", "pipe", "pipe"]
          }
        )

        const sessionId = "mem-loopback-e2e-1"
        try {
          await waitForHealth(`${bridgeBaseUrl}/health`, { "x-oa-sandbox-token": bridgeToken })

          // Dispatch turn through SessionHub backed by WorkerBackend.makeRemote so MWW_PINNED flows end-to-end too!
          const remoteBackend = Layer.succeed(
            WorkerBackend,
            WorkerBackend.makeRemote({ baseUrl: bridgeBaseUrl, token: bridgeToken })
          )
          const teamLayer = TeamProjectStore.layerMemory
          const wsLayer = ProjectWorkspaceStore.layerMemory.pipe(Layer.provide(teamLayer))
          const memLayer = Layer.succeed(MemoryLedgerStore, memoryStore)
          const eventLayer = SessionEventStore.layerMemory
          const hubLayer = SessionHub.layer.pipe(
            Layer.provide(Layer.mergeAll(remoteBackend, eventLayer, teamLayer, wsLayer, memLayer))
          )
          const fullHubLayer = Layer.mergeAll(hubLayer, teamLayer, wsLayer, memLayer, eventLayer)

          await Effect.runPromise(
            Effect.gen(function*() {
              const teamStore = yield* TeamProjectStore
              const hub = yield* SessionHub
              const createdProj = yield* teamStore.upsertProject(accountId, {
                id: projectId,
                name: "Sandbox Memory E2E",
                goal: "Sync memory securely",
                githubRepo: "OpenAgentsInc/openagents.com"
              })
              yield* hub.startTurn(
                sessionId,
                {
                  task: "Exercise loopback memory proxy",
                  projectId: createdProj.id,
                  repos: []
                },
                {
                  accountId,
                  accountKind: "person",
                  label: "E2E User",
                  callbackUrl: `${cpServer.origin}/api/internal/sandbox/events`
                }
              )
            }).pipe(Effect.provide(fullHubLayer))
          )

          await waitUntil(async () => {
            try {
              await fs.access(workerReportPath)
              return true
            } catch {
              return false
            }
          })

          const report = JSON.parse(await fs.readFile(workerReportPath, "utf8")) as {
            readonly envDump: string
            readonly latestPinned: string
            readonly memUrl: string
            readonly memSecret: string
            readonly authFileRaw: string
            readonly badSecretStatus: number
            readonly secretRejectStatus: number
            readonly secretRejectBody: { readonly code: string; readonly rule: string }
            readonly postProjStatus: number
            readonly postProjBody: { readonly ok: boolean; readonly fact: { readonly ownerKey: string; readonly accountId: string } }
            readonly getProjStatus: number
            readonly getProjBody: { readonly facts: ReadonlyArray<{ readonly fact: { readonly key: string; readonly text: string } }> }
            readonly conflictPostStatus: number
            readonly conflictPostBody: { readonly conflict: boolean }
            readonly badPatchStatus: number
            readonly resolvePatchStatus: number
            readonly resolvePatchBody: { readonly fact: { readonly version: number; readonly text: string } }
            readonly delProjStatus: number
            readonly delProjBody: { readonly ok: boolean; readonly chainVerified: boolean; readonly redactedEventCount: number }
            readonly verifyProjStatus: number
            readonly verifyProjBody: { readonly ok: boolean; readonly status: string; readonly checkedCount: number }
            readonly persistUserStatus: number
            readonly persistUserBody: { readonly ok: boolean; readonly fact: { readonly accountId: string; readonly key: string } }
          }

          // 1. Worker received loopback URL + random ephemeral session secret (never bridge token or admin keys!)
          expect(report.memUrl).toBe(`${bridgeBaseUrl}/local/memory`)
          expect(report.memSecret.length).toBeGreaterThan(20)
          expect(report.memSecret).not.toBe(bridgeToken)
          expect(report.memSecret).not.toBe(convexAdminKey)

          // 2. Worker received pre-existing user memory & loopback proxy docs inside MWW_PINNED!
          expect(report.latestPinned).toContain("# Active Verified Memory Facts")
          expect(report.latestPinned).toContain("- [user] initial_pref (v1): Use strict TypeScript")
          expect(report.latestPinned).toContain("$OA_SANDBOX_MEMORY_URL/facts")

          // 3. Loopback auth, secret scanner, CRUD, conflict resolution, forget, and verify all succeeded!
          expect(report.badSecretStatus).toBe(401)
          expect(report.secretRejectStatus).toBe(400)
          expect(report.secretRejectBody.code).toBe("secret_detected")
          expect(report.secretRejectBody.rule).toBe("anthropic_api_key")

          expect(report.postProjStatus).toBe(201)
          expect(report.postProjBody.fact.accountId).toBe(accountId)
          expect(report.postProjBody.fact.ownerKey).toBe(projectId)

          expect(report.getProjStatus).toBe(200)
          expect(report.getProjBody.facts).toHaveLength(1)
          expect(report.getProjBody.facts[0]!.fact.key).toBe("staging_port")
          expect(report.getProjBody.facts[0]!.fact.text).toBe("3220")

          expect(report.conflictPostStatus).toBe(201)
          expect(report.conflictPostBody.conflict).toBe(true)
          expect(report.badPatchStatus).toBe(409)
          expect(report.resolvePatchStatus).toBe(200)
          expect(report.resolvePatchBody.fact.version).toBe(3)
          expect(report.resolvePatchBody.fact.text).toBe("3221")

          expect(report.delProjStatus).toBe(200)
          expect(report.delProjBody.ok).toBe(true)
          expect(report.delProjBody.chainVerified).toBe(true)
          expect(report.delProjBody.redactedEventCount).toBe(3)

          expect(report.verifyProjStatus).toBe(200)
          expect(report.verifyProjBody.ok).toBe(true)
          expect(report.verifyProjBody.status).toBe("ok")
          expect(report.verifyProjBody.checkedCount).toBe(4)

          expect(report.persistUserStatus).toBe(201)
          expect(report.persistUserBody.fact.accountId).toBe(accountId)

          // 4. Control Plane MemoryLedgerStore has the sandbox-written user fact under real accountId and ZERO under spoofed attacker account
          const cpUserFacts = await Effect.runPromise(
            memoryStore.searchFacts(accountId, { scope: "user" })
          )
          expect(cpUserFacts.facts.some((f) => f.fact.key === "remembered_in_sandbox" && f.fact.text === "convex-synced-ok")).toBe(true)
          const attackerFacts = await Effect.runPromise(
            memoryStore.searchFacts("acct_attacker_spoof", { scope: "user" })
          )
          expect(attackerFacts.facts).toHaveLength(0)

          // 5. ZERO raw credentials leaked anywhere in worker env, auth file, responses, or workspace disk!
          const diskDump = await collectAllFileContents(ws)
          const combinedSurface = [
            report.envDump,
            report.authFileRaw,
            JSON.stringify(report.postProjBody),
            JSON.stringify(report.getProjBody),
            JSON.stringify(report.persistUserBody),
            diskDump
          ].join("\n")
          expect(combinedSurface).not.toContain(bridgeToken)
          expect(combinedSurface).not.toContain(convexAdminKey)
          expect(combinedSurface).not.toContain(workosApiKey)
          expect(combinedSurface).not.toContain(sessionSecret)
        } finally {
          bridge.kill("SIGTERM")
          await waitForExit(bridge)
          if (prevBridgeToken === undefined) delete process.env["OA_SANDBOX_BRIDGE_TOKEN"]
          else process.env["OA_SANDBOX_BRIDGE_TOKEN"] = prevBridgeToken
          cpServer.server.close()
          await cpDispose()
          await fs.rm(tmpDir, { recursive: true, force: true })
        }
      }
    )
  })
})
