import { createHash, randomBytes } from "node:crypto"
import surfaceMapData from "../generated/docs/surface-map.json" with { type: "json" }
import { Context, Effect, Layer } from "effect"

const DOCS_SURFACE_MAP = surfaceMapData as {
  readonly surfaces: ReadonlyArray<{
    readonly id: string
    readonly codePrefixes: ReadonlyArray<string>
    readonly generatedArtifacts: ReadonlyArray<string>
    readonly docPages: ReadonlyArray<string>
  }>
}

const resolveMappedDocsTargetPath = (touchedFiles: ReadonlyArray<string>): string => {
  for (const surface of DOCS_SURFACE_MAP.surfaces) {
    const matched = touchedFiles.some((file) =>
      surface.codePrefixes.some((p) => (p.endsWith("/") ? file.startsWith(p) : file === p))
    )
    if (matched && surface.docPages[0]) {
      const slug = surface.docPages[0].replace(/^apps\/web\/content\/docs\//, "")
      return `/workspace/docs/${slug}`
    }
  }
  return "/workspace/docs/REPO_SYNC_NOTES.md"
}
import type { ActionScopeKind } from "@openagentsinc/shared/action-catalog.ts"
import { isHardCutoffDecision } from "@openagentsinc/shared/autonomous-substrate.ts"
import {
  admitRefineryMergeHop,
  evaluateDocsMaintainerPreflight,
  evaluatePostDeployVerdict
} from "@openagentsinc/shared/dogfood-systems.ts"
import {
  type ActionCallerContext,
  ActionInvokeError,
  ActionInvokeService,
  type ActionInvokeServiceApi,
  type RegisteredActionHandlerSpec
} from "./ActionInvokeService.ts"
import {
  AutonomousSubstrateService,
  type AutonomousSubstrateServiceApi
} from "./AutonomousSubstrateService.ts"
import { InteractionService, type InteractionServiceApi } from "./InteractionService.ts"
import {
  makeDogfoodReliabilitySpecs,
  type StoredReliabilityBootstrapDoc
} from "./dogfoodReliabilitySpecs.ts"
import {
  makeDogfoodSupportSpecs,
  type StoredSupportBootstrapDoc
} from "./dogfoodSupportSpecs.ts"
import { PersistedMap, type SubstratePersistenceAdapter } from "./substrateSqliteStore.ts"

interface StoredRefineryChangeDoc {
  readonly changeId: string
  readonly scope: ActionScopeKind
  readonly scopeId: string
  readonly title: string
  readonly branchRef: string
  readonly authorAccountId: string
  readonly approvedSpecSha256: string
  readonly baselineP95Ms: number
  hop1Verified: boolean
  hop1HadPushSecret: boolean
  hop1ExitCode: number | null
  hop1Stdout: string
  reviewerAccountId: string | null
  reviewApproved: boolean
  merged: boolean
  mergeCommitSha: string | null
  postDeployVerdict: string | null
  readonly websiteSlug: string | null
  readonly createdAtMs: number
  updatedAtMs: number
}

interface StoredDogfoodBootstrapDoc {
  readonly scope: ActionScopeKind
  readonly scopeId: string
  readonly databaseSlug: string
  readonly verifyMachineSlug: string
  readonly websiteSlug: string
  readonly scheduleId: string
  lastDocsTreeSha256: string | null
  readonly bootstrappedAtMs: number
}

export interface DogfoodSystemsServiceApi {
  readonly getBootstrapState: (
    scope: ActionScopeKind,
    scopeId: string
  ) => StoredDogfoodBootstrapDoc | undefined
  readonly listReliabilityBootstrapsSync: () => ReadonlyArray<StoredReliabilityBootstrapDoc>
  readonly listSupportBootstrapsSync: () => ReadonlyArray<StoredSupportBootstrapDoc>
}

const objSchema = (required: ReadonlyArray<string> = []): Record<string, unknown> => ({
  type: "object",
  additionalProperties: true,
  ...(required.length > 0 ? { required } : {})
})

const sha256Hex = (text: string): string =>
  createHash("sha256").update(text, "utf8").digest("hex")

const sanitizeSiteSlugPart = (raw: string): string => {
  const cleaned = raw
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 24)
  return cleaned.length >= 2 ? cleaned : "ws"
}

export const makeDogfoodSystemsServiceImpl = (deps: {
  readonly actionInvoke: ActionInvokeServiceApi
  readonly autonomousSubstrate: AutonomousSubstrateServiceApi
  readonly interactionService?: InteractionServiceApi | undefined
  readonly persistence?: SubstratePersistenceAdapter | undefined
}): DogfoodSystemsServiceApi => {
  const { actionInvoke, autonomousSubstrate, interactionService, persistence } = deps
  const store = persistence ?? actionInvoke.persistence

  const bootstraps = new PersistedMap<StoredDogfoodBootstrapDoc>(
    store,
    "dogfood_p2.bootstraps"
  )
  const refineryChanges = new PersistedMap<StoredRefineryChangeDoc>(
    store,
    "dogfood_p2.refinery_changes"
  )

  const callAction = (
    caller: ActionCallerContext,
    scope: ActionScopeKind,
    scopeId: string,
    action: string,
    input: Record<string, unknown>
  ) =>
    actionInvoke
      .invoke({
        caller,
        request: {
          action,
          scope,
          scope_id: scopeId,
          input,
          options: { version: 1 }
        }
      })
      .pipe(Effect.map((env) => (env.result ?? {}) as Record<string, any>))

  const refreshScorecardWebsite = (params: {
    readonly caller: ActionCallerContext
    readonly scope: ActionScopeKind
    readonly scopeId: string
    readonly boot: StoredDogfoodBootstrapDoc
    readonly lastVerdict: string
    readonly lastDocsDecision: string
  }) =>
    Effect.gen(function*() {
      const scopeChanges = Array.from(refineryChanges.values()).filter(
        (c) => c.scope === params.scope && c.scopeId === params.scopeId
      )
      const mergedCount = scopeChanges.filter((c) => c.merged).length
      const html = [
        "<!doctype html><html><body>",
        "<h1>OpenAgents Dogfood Refinery &amp; Docs Scorecard</h1>",
        `<p>Merged releases: ${mergedCount} / ${scopeChanges.length}</p>`,
        `<p>Latest post-deploy verdict: ${params.lastVerdict}</p>`,
        `<p>Latest docs preflight: ${params.lastDocsDecision}</p>`,
        "</body></html>"
      ].join("")

      yield* callAction(
        params.caller,
        params.scope,
        params.scopeId,
        "openagents.website.upsert_route",
        {
          website: params.boot.websiteSlug,
          path_prefix: "/",
          access_mode: "authenticated",
          target_kind: "static",
          content_type: "text/html; charset=utf-8",
          body: html
        }
      )

      const publicHealthJson = JSON.stringify({
        systems: ["release-refinery", "docs-maintainer"],
        merged_releases: mergedCount,
        total_changes: scopeChanges.length,
        latest_verdict: params.lastVerdict,
        latest_docs_decision: params.lastDocsDecision
      })
      yield* callAction(
        params.caller,
        params.scope,
        params.scopeId,
        "openagents.website.upsert_route",
        {
          website: params.boot.websiteSlug,
          path_prefix: "/ext/health",
          access_mode: "public",
          target_kind: "static",
          content_type: "application/json; charset=utf-8",
          body: publicHealthJson
        }
      )
    })

  const specs: ReadonlyArray<RegisteredActionHandlerSpec> = [
    {
      name: "openagents.dogfood.bootstrap_systems",
      version: 1,
      description:
        "Idempotently bootstrap System A (`sys:release-refinery` Two-Hop Change & Release Refinery) and System B (`sys:docs-maintainer` Deploy-Triggered Books & Docs Maintainer) in a workspace scope.",
      effect: "manage",
      idempotency: "idempotency_key",
      inputSchema: objSchema(),
      invoke: ({ caller, input, scope, scopeId }) =>
        Effect.gen(function*() {
          const existing = bootstraps.get(`${scope}:${scopeId}`)
          if (existing) {
            return {
              already_bootstrapped: true,
              database_slug: existing.databaseSlug,
              verify_machine_slug: existing.verifyMachineSlug,
              website_slug: existing.websiteSlug,
              serve_path: `/sites/${existing.websiteSlug}`,
              schedule_id: existing.scheduleId
            }
          }

          const databaseSlug = "dogfood_ops"
          const verifyMachineSlug = "refinery-verify-vm"
          const requestedSiteSlug =
            typeof input["website_slug"] === "string" && input["website_slug"].trim()
              ? input["website_slug"].trim()
              : `dogfood-${sanitizeSiteSlugPart(scopeId)}`

          // 1. Provision SQL database + schema v1
          const dbRes = yield* callAction(caller, scope, scopeId, "openagents.database.create", {
            slug: databaseSlug,
            description: "Two-Hop Release Refinery & Docs Maintainer ledger"
          })
          const databaseId = String(dbRes.database?.database_id ?? databaseSlug)

          yield* callAction(caller, scope, scopeId, "openagents.database.migrate", {
            database: databaseSlug,
            migration_name: "001_dogfood_ledgers",
            expected_schema_version: 0,
            sql: `
              CREATE TABLE refinery_runs (
                change_id TEXT PRIMARY KEY,
                title TEXT NOT NULL,
                spec_sha256 TEXT NOT NULL,
                hop1_passed INTEGER NOT NULL,
                merged INTEGER NOT NULL,
                post_deploy_verdict TEXT NOT NULL,
                updated_at_ms INTEGER NOT NULL
              );
              CREATE TABLE docs_maintainer_runs (
                run_id TEXT PRIMARY KEY,
                tree_sha256 TEXT NOT NULL,
                decision TEXT NOT NULL,
                llm_calls INTEGER NOT NULL,
                target_path TEXT,
                interaction_id TEXT,
                created_at_ms INTEGER NOT NULL
              );
            `
          })

          // 2. Provision unprivileged Hop-1 verify machine (0 push secrets)
          const machRes = yield* callAction(caller, scope, scopeId, "openagents.machine.create", {
            slug: verifyMachineSlug,
            backend_kind: "cloud_sandbox",
            vcpu: 4,
            memory_mib: 8_192,
            auto_wake: true
          })
          const machineId = String(machRes.machine?.machine_id ?? verifyMachineSlug)

          // 3. Provision daily 9am Docs Maintainer RRULE schedule
          const schedRes = yield* callAction(
            caller,
            scope,
            scopeId,
            "openagents.schedule.create",
            {
              name: "docs-drift-9am",
              rrule: "FREQ=DAILY;INTERVAL=1",
              timezone: "America/Chicago",
              payload: { system: "docs-maintainer" }
            }
          )
          const scheduleId = String(schedRes.schedule?.schedule_id ?? "")

          // 4. Configure USD tag spend caps ($25.00 refinery, $10.00 docs-maintainer)
          yield* callAction(caller, scope, scopeId, "openagents.guard.configure_cutoff", {
            tag: "sys:release-refinery",
            tag_monthly_cap_usd_micros: 25_000_000
          })
          yield* callAction(caller, scope, scopeId, "openagents.guard.configure_cutoff", {
            tag: "sys:docs-maintainer",
            tag_monthly_cap_usd_micros: 10_000_000
          })

          // 5. Seed /workspace/docs/SYSTEMS_SCORECARD.md & live split-access website
          yield* callAction(caller, scope, scopeId, "openagents.file.write", {
            path: "/workspace/docs/SYSTEMS_SCORECARD.md",
            text: "# OpenAgents Autonomous Dogfood Systems\n\n- `sys:release-refinery`: Active\n- `sys:docs-maintainer`: Active\n"
          })

          const siteRes = yield* callAction(caller, scope, scopeId, "openagents.website.create", {
            slug: requestedSiteSlug,
            title: "Dogfood Refinery & Docs Scorecard"
          })
          const websiteId = String(siteRes.website?.website_id ?? requestedSiteSlug)

          // 6. Group resources under system tags
          yield* callAction(caller, scope, scopeId, "openagents.tag.assign", {
            tag: "sys:release-refinery",
            targets: [
              { resource_type: "database", resource_id: databaseId },
              { resource_type: "machine", resource_id: machineId },
              { resource_type: "website", resource_id: websiteId }
            ]
          })
          yield* callAction(caller, scope, scopeId, "openagents.tag.assign", {
            tag: "sys:docs-maintainer",
            targets: [
              { resource_type: "database", resource_id: databaseId },
              { resource_type: "schedule", resource_id: scheduleId },
              { resource_type: "website", resource_id: websiteId }
            ]
          })

          const bootDoc: StoredDogfoodBootstrapDoc = {
            scope,
            scopeId,
            databaseSlug,
            verifyMachineSlug,
            websiteSlug: requestedSiteSlug,
            scheduleId,
            lastDocsTreeSha256: null,
            bootstrappedAtMs: Date.now()
          }
          bootstraps.set(`${scope}:${scopeId}`, bootDoc)

          yield* refreshScorecardWebsite({
            caller,
            scope,
            scopeId,
            boot: bootDoc,
            lastVerdict: "healthy",
            lastDocsDecision: "ready"
          })

          return {
            already_bootstrapped: false,
            database_slug: databaseSlug,
            verify_machine_slug: verifyMachineSlug,
            website_slug: requestedSiteSlug,
            serve_path: `/sites/${requestedSiteSlug}`,
            schedule_id: scheduleId
          }
        })
    },
    {
      name: "openagents.dogfood.refinery_submit",
      version: 1,
      description:
        "Submit a SHA-256 spec-pinned candidate change to the Two-Hop Release Refinery.",
      effect: "use",
      idempotency: "idempotency_key",
      inputSchema: objSchema(["title", "spec_markdown"]),
      invoke: ({ caller, input, scope, scopeId }) =>
        Effect.gen(function*() {
          const boot = bootstraps.get(`${scope}:${scopeId}`)
          if (!boot) {
            return yield* Effect.fail(
              new ActionInvokeError({
                status: 409,
                code: "not_bootstrapped",
                message: "Run openagents.dogfood.bootstrap_systems in this scope first."
              })
            )
          }
          const title = typeof input["title"] === "string" ? input["title"].trim() : ""
          const specMd = typeof input["spec_markdown"] === "string" ? input["spec_markdown"] : ""
          if (!title || !specMd.trim()) {
            return yield* Effect.fail(
              new ActionInvokeError({
                status: 400,
                code: "invalid_input",
                message: "Both title and spec_markdown are required."
              })
            )
          }
          const changeId =
            typeof input["change_id"] === "string" && input["change_id"].trim()
              ? input["change_id"].trim()
              : `chg_${randomBytes(6).toString("hex")}`
          const branchRef =
            typeof input["branch_ref"] === "string" && input["branch_ref"].trim()
              ? input["branch_ref"].trim()
              : `oa/${changeId}`
          const baselineP95Ms =
            typeof input["baseline_p95_ms"] === "number"
              ? Math.max(0, Math.trunc(input["baseline_p95_ms"]))
              : 100
          const approvedSpecSha256 = sha256Hex(specMd)
          const nowMs = Date.now()

          const doc: StoredRefineryChangeDoc = {
            changeId,
            scope,
            scopeId,
            title,
            branchRef,
            authorAccountId: caller.accountId,
            approvedSpecSha256,
            baselineP95Ms,
            hop1Verified: false,
            hop1HadPushSecret: false,
            hop1ExitCode: null,
            hop1Stdout: "",
            reviewerAccountId: null,
            reviewApproved: false,
            merged: false,
            mergeCommitSha: null,
            postDeployVerdict: null,
            websiteSlug: boot.websiteSlug,
            createdAtMs: nowMs,
            updatedAtMs: nowMs
          }
          refineryChanges.set(`${scope}:${scopeId}:${changeId}`, doc)

          yield* callAction(caller, scope, scopeId, "openagents.database.execute", {
            database: boot.databaseSlug,
            sql: "INSERT OR REPLACE INTO refinery_runs (change_id, title, spec_sha256, hop1_passed, merged, post_deploy_verdict, updated_at_ms) VALUES (?, ?, ?, ?, ?, ?, ?)",
            params: [changeId, title, approvedSpecSha256, 0, 0, "pending", nowMs]
          })

          return {
            change_id: changeId,
            approved_spec_sha256: approvedSpecSha256,
            author_account_id: caller.accountId,
            branch_ref: branchRef
          }
        })
    },
    {
      name: "openagents.dogfood.refinery_verify_hop",
      version: 1,
      description:
        "Execute Hop 1 of the Two-Hop Refinery inside the unprivileged verification machine (`0` push secrets).",
      effect: "use",
      idempotency: "idempotency_key",
      inputSchema: objSchema(["change_id", "verify_command"]),
      invoke: ({ caller, input, scope, scopeId }) =>
        Effect.gen(function*() {
          const boot = bootstraps.get(`${scope}:${scopeId}`)
          const changeId =
            typeof input["change_id"] === "string" ? input["change_id"].trim() : ""
          const doc = refineryChanges.get(`${scope}:${scopeId}:${changeId}`)
          if (!boot || !doc) {
            return yield* Effect.fail(
              new ActionInvokeError({
                status: 404,
                code: "resource_not_found",
                message: `Refinery change '${changeId}' not found.`
              })
            )
          }
          const verifyCommand =
            typeof input["verify_command"] === "string" ? input["verify_command"] : ""
          const injectedEnv =
            input["env"] && typeof input["env"] === "object" && !Array.isArray(input["env"])
              ? (input["env"] as Record<string, unknown>)
              : {}
          const hasPushSecretInEnv = Object.keys(injectedEnv).some((k) =>
            /(?:GITHUB_TOKEN|GH_TOKEN|GIT_PUSH|MAIN_PUSH|PRIVATE_KEY)/i.test(k)
          )

          const execRes = yield* callAction(caller, scope, scopeId, "openagents.machine.exec", {
            machine: boot.verifyMachineSlug,
            command: verifyCommand,
            timeout_seconds: 30,
            env: injectedEnv
          })

          const exitCode = typeof execRes["exit_code"] === "number" ? execRes["exit_code"] : 1
          const timedOut = Boolean(execRes["timed_out"])
          const passed = exitCode === 0 && !timedOut

          doc.hop1ExitCode = exitCode
          doc.hop1Verified = passed
          doc.hop1HadPushSecret = hasPushSecretInEnv
          doc.hop1Stdout = String(execRes["stdout"] ?? "").slice(0, 4_096)
          doc.updatedAtMs = Date.now()
          refineryChanges.set(`${scope}:${scopeId}:${changeId}`, doc)

          yield* callAction(caller, scope, scopeId, "openagents.database.execute", {
            database: boot.databaseSlug,
            sql: "UPDATE refinery_runs SET hop1_passed = ?, updated_at_ms = ? WHERE change_id = ?",
            params: [passed ? 1 : 0, doc.updatedAtMs, changeId]
          })

          return {
            change_id: changeId,
            hop1_verify_passed: passed,
            hop1_had_push_secret: hasPushSecretInEnv,
            exit_code: exitCode,
            stdout: doc.hop1Stdout
          }
        })
    },
    {
      name: "openagents.dogfood.refinery_review",
      version: 1,
      description:
        "Record an independent reviewer verdict (`approved: boolean`) on a Refinery candidate change.",
      effect: "use",
      idempotency: "idempotency_key",
      inputSchema: objSchema(["change_id", "approved"]),
      invoke: ({ caller, input, scope, scopeId }) =>
        Effect.sync(() => {
          const changeId =
            typeof input["change_id"] === "string" ? input["change_id"].trim() : ""
          const doc = refineryChanges.get(`${scope}:${scopeId}:${changeId}`)
          if (!doc) {
            throw new ActionInvokeError({
              status: 404,
              code: "resource_not_found",
              message: `Refinery change '${changeId}' not found.`
            })
          }
          doc.reviewerAccountId = caller.accountId
          doc.reviewApproved = Boolean(input["approved"])
          doc.updatedAtMs = Date.now()
          refineryChanges.set(`${scope}:${scopeId}:${changeId}`, doc)
          return {
            change_id: changeId,
            reviewer_account_id: doc.reviewerAccountId,
            review_approved: doc.reviewApproved
          }
        })
    },
    {
      name: "openagents.dogfood.refinery_merge_hop",
      version: 1,
      description:
        "Execute Hop 2 of the Two-Hop Refinery: `#authority` spec-hash check, independent-reviewer gate, unprivileged Hop-1 receipt verification, and post-deploy 24-bin telemetry verdict.",
      effect: "manage",
      idempotency: "idempotency_key",
      inputSchema: objSchema(["change_id", "current_spec_markdown"]),
      invoke: ({ caller, input, scope, scopeId }) =>
        Effect.gen(function*() {
          const boot = bootstraps.get(`${scope}:${scopeId}`)
          const changeId =
            typeof input["change_id"] === "string" ? input["change_id"].trim() : ""
          const doc = refineryChanges.get(`${scope}:${scopeId}:${changeId}`)
          if (!boot || !doc) {
            return yield* Effect.fail(
              new ActionInvokeError({
                status: 404,
                code: "resource_not_found",
                message: `Refinery change '${changeId}' not found.`
              })
            )
          }
          const currentSpecMd =
            typeof input["current_spec_markdown"] === "string"
              ? input["current_spec_markdown"]
              : ""
          const currentSha = sha256Hex(currentSpecMd)
          const cutoffTier = autonomousSubstrate.getScopeCutoffTier(scope, scopeId)

          const admission = admitRefineryMergeHop({
            cutoffTripped: isHardCutoffDecision(cutoffTier),
            specHashesMatch: currentSha === doc.approvedSpecSha256,
            hop1HadPushSecret: doc.hop1HadPushSecret,
            hop1VerifyPassed: doc.hop1Verified,
            independentReviewPassed: doc.reviewApproved && doc.reviewerAccountId !== null,
            reviewerSameAsAuthor: doc.reviewerAccountId === doc.authorAccountId
          })

          if (admission !== "admit") {
            const statusByReason: Record<string, number> = {
              refuse_cutoff: 429,
              refuse_spec_drift: 409,
              refuse_hop1_privileged: 403,
              refuse_unverified: 409,
              refuse_self_review: 403
            }
            return yield* Effect.fail(
              new ActionInvokeError({
                status: statusByReason[admission] ?? 403,
                code: admission,
                message: `Refinery Hop 2 refused merge (${admission}).`
              })
            )
          }

          // Query live 24-bin telemetry & compute #authority post-deploy verdict!
          const telem = yield* callAction(
            caller,
            scope,
            scopeId,
            "openagents.telemetry.query_aggregate",
            { hop_kind: "http" }
          )
          const p95Ms = typeof telem["p95_ms"] === "number" ? telem["p95_ms"] : 0
          const rate5xxBps = typeof telem["rate_5xx_bps"] === "number" ? telem["rate_5xx_bps"] : 0
          const verdict = evaluatePostDeployVerdict({
            p95Ms,
            baselineP95Ms: doc.baselineP95Ms,
            rate5xxBps
          })

          const mergeCommitSha = sha256Hex(`${changeId}:${doc.approvedSpecSha256}:${Date.now()}`).slice(
            0,
            40
          )
          doc.merged = verdict !== "rollback_required"
          doc.mergeCommitSha = doc.merged ? mergeCommitSha : null
          doc.postDeployVerdict = verdict
          doc.updatedAtMs = Date.now()
          refineryChanges.set(`${scope}:${scopeId}:${changeId}`, doc)

          yield* callAction(caller, scope, scopeId, "openagents.database.execute", {
            database: boot.databaseSlug,
            sql: "UPDATE refinery_runs SET merged = ?, post_deploy_verdict = ?, updated_at_ms = ? WHERE change_id = ?",
            params: [doc.merged ? 1 : 0, verdict, doc.updatedAtMs, changeId]
          })

          yield* refreshScorecardWebsite({
            caller,
            scope,
            scopeId,
            boot,
            lastVerdict: verdict,
            lastDocsDecision: "synced"
          })

          return {
            change_id: changeId,
            merged: doc.merged,
            merge_commit_sha: doc.mergeCommitSha,
            post_deploy_verdict: verdict,
            telemetry_p95_ms: p95Ms,
            telemetry_rate_5xx_bps: rate5xxBps
          }
        })
    },
    {
      name: "openagents.dogfood.docs_preflight_and_sync",
      version: 1,
      description:
        "Run the Deploy-Triggered Repository Books & Docs Maintainer: zero-LLM tree-hash preflight (`0` tokens when unchanged), lease-fenced `/workspace/docs/...` updates on clean drift, or `InteractionService` maintainer `[ASK]` escalation on ambiguity.",
      effect: "use",
      idempotency: "idempotency_key",
      inputSchema: objSchema(["tree_sha256"]),
      invoke: ({ caller, input, scope, scopeId }) =>
        Effect.gen(function*() {
          const boot = bootstraps.get(`${scope}:${scopeId}`)
          if (!boot) {
            return yield* Effect.fail(
              new ActionInvokeError({
                status: 409,
                code: "not_bootstrapped",
                message: "Run openagents.dogfood.bootstrap_systems in this scope first."
              })
            )
          }
          const treeSha =
            typeof input["tree_sha256"] === "string" ? input["tree_sha256"].trim() : ""
          if (!treeSha) {
            return yield* Effect.fail(
              new ActionInvokeError({
                status: 400,
                code: "invalid_input",
                message: "tree_sha256 is required."
              })
            )
          }
          const touchedFiles = Array.isArray(input["touched_watched_files"])
            ? (input["touched_watched_files"] as Array<unknown>).map(String)
            : []
          const bookCheckFailed = input["book_check_failed"] === true
          const ambiguityBps =
            typeof input["ambiguity_bps"] === "number"
              ? Math.max(0, Math.min(10_000, Math.trunc(input["ambiguity_bps"])))
              : 0

          const decision = evaluateDocsMaintainerPreflight({
            treeHashesEqual: boot.lastDocsTreeSha256 === treeSha,
            touchedWatchedFiles: touchedFiles.length,
            bookCheckFailed,
            ambiguityBps
          })

          const runId = `docrun_${randomBytes(6).toString("hex")}`
          const nowMs = Date.now()
          let targetPath: string | null = null
          let fileVersion: number | null = null
          let interactionId: string | null = null

          if (decision === "noop_zero_tokens") {
            boot.lastDocsTreeSha256 = treeSha
            bootstraps.set(`${scope}:${scopeId}`, boot)
          } else if (decision === "auto_propose_patch") {
            targetPath =
              typeof input["target_doc_path"] === "string" && input["target_doc_path"].trim()
                ? input["target_doc_path"].trim()
                : resolveMappedDocsTargetPath(touchedFiles)
            const summaryMd =
              typeof input["proposed_markdown"] === "string" && input["proposed_markdown"].trim()
                ? input["proposed_markdown"]
                : `# Automated Docs Sync (${treeSha.slice(0, 12)})\n\nUpdated watched paths:\n${touchedFiles.map((f) => `- \`${f}\``).join("\n")}\n`

            const lease = yield* callAction(
              caller,
              scope,
              scopeId,
              "openagents.file.acquire_lease",
              {
                path: targetPath,
                ttl_seconds: 120
              }
            )
            const written = yield* callAction(caller, scope, scopeId, "openagents.file.write", {
              path: targetPath,
              lease_id: lease["lease_id"],
              release_lease: true,
              text: summaryMd,
              provenance: {
                function_id: "dogfood.docs_maintainer",
                run_id: runId
              }
            })
            fileVersion = typeof written["version"] === "number" ? written["version"] : 1
            boot.lastDocsTreeSha256 = treeSha
            bootstraps.set(`${scope}:${scopeId}`, boot)
          } else if (interactionService && scope === "project") {
            const questionPrompt =
              typeof input["ambiguity_question"] === "string" &&
              input["ambiguity_question"].trim()
                ? input["ambiguity_question"].trim()
                : `Commit tree ${treeSha.slice(0, 12)} modified ${touchedFiles.join(", ") || "book chapters"} (${bookCheckFailed ? "check-books failed" : `ambiguity ${ambiguityBps} bps`}). How should Docs Maintainer reconcile the specification?`

            const createdAsk = yield* interactionService
              .createInteraction(caller.accountId, scopeId, {
                kind: "question",
                title: "Docs Maintainer: Clarify architectural drift",
                prompt: questionPrompt,
                choices: [
                  { id: "update_docs", label: "Update docs to match code" },
                  { id: "keep_spec", label: "Keep current spec & revert drift" }
                ],
                allowFreeform: true
              })
              .pipe(Effect.orElseSucceed(() => null))
            interactionId = createdAsk?.interaction.interactionId ?? `ask_fallback_${runId}`
          } else {
            interactionId = `ask_pending_${runId}`
          }

          const llmCalls = decision === "noop_zero_tokens" ? 0 : 1
          yield* callAction(caller, scope, scopeId, "openagents.database.execute", {
            database: boot.databaseSlug,
            sql: "INSERT INTO docs_maintainer_runs (run_id, tree_sha256, decision, llm_calls, target_path, interaction_id, created_at_ms) VALUES (?, ?, ?, ?, ?, ?, ?)",
            params: [runId, treeSha, decision, llmCalls, targetPath, interactionId, nowMs]
          })

          yield* refreshScorecardWebsite({
            caller,
            scope,
            scopeId,
            boot,
            lastVerdict: "healthy",
            lastDocsDecision: decision
          })

          return {
            run_id: runId,
            decision,
            llm_calls: llmCalls,
            target_path: targetPath,
            file_version: fileVersion,
            interaction_id: interactionId
          }
        })
    }
  ]

  let listReliabilityBootstraps: () => ReadonlyArray<StoredReliabilityBootstrapDoc> = () => []
  let listSupportBootstraps: () => ReadonlyArray<StoredSupportBootstrapDoc> = () => []

  const reliabilitySpecs = makeDogfoodReliabilitySpecs({
    actionInvoke,
    interactionService,
    persistence: store,
    onBootstrapRegistryReady: (fn) => {
      listReliabilityBootstraps = fn
    }
  })
  const supportSpecs = makeDogfoodSupportSpecs({
    actionInvoke,
    interactionService,
    persistence: store,
    onBootstrapRegistryReady: (fn) => {
      listSupportBootstraps = fn
    }
  })

  actionInvoke.registerActions([...specs, ...reliabilitySpecs, ...supportSpecs])

  return {
    getBootstrapState: (scope, scopeId) => bootstraps.get(`${scope}:${scopeId}`),
    listReliabilityBootstrapsSync: () => listReliabilityBootstraps(),
    listSupportBootstrapsSync: () => listSupportBootstraps()
  }
}

export class DogfoodSystemsService extends Context.Service<
  DogfoodSystemsService,
  DogfoodSystemsServiceApi
>()("openagents/server/DogfoodSystemsService") {
  static readonly makeMemory = makeDogfoodSystemsServiceImpl

  static readonly layerFromEnv = Layer.effect(
    DogfoodSystemsService,
    Effect.gen(function*() {
      const actionInvoke = yield* ActionInvokeService
      const autonomousSubstrate = yield* AutonomousSubstrateService
      const interactionOpt = yield* Effect.serviceOption(InteractionService)
      return makeDogfoodSystemsServiceImpl({
        actionInvoke,
        autonomousSubstrate,
        interactionService: interactionOpt._tag === "Some" ? interactionOpt.value : undefined
      })
    })
  )
}
