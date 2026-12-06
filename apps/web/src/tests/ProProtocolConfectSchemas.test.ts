import { Ref } from "@confect/core";
import workpoolTest from "@convex-dev/workpool/test";
import { describe, expect, it } from "@effect/vitest";
import { convexTest } from "convex-test";
import type { UserIdentity } from "convex/server";
import * as Effect from "effect/Effect";
import convexSchema from "../../confect/_generated/convexSchema";
import refs from "../../confect/_generated/refs";

const confectModules: Record<string, () => Promise<unknown>> = {
  ...import.meta.glob([
    "../../convex/**/*.ts",
    "../../convex/**/*.js",
    "!../../convex/**/*.*.*",
  ]),
  "../../convex/_generated/api.js": async () => ({}),
};

const ownerIdentity: Partial<UserIdentity> = {
  subject: "acct_pro_owner",
  issuer: "https://openagents.com",
  email: "owner@example.com",
  sid: "sid_pro_owner",
  tokenIdentifier: "https://openagents.com|acct_pro_owner",
};

const peerIdentity: Partial<UserIdentity> = {
  subject: "acct_pro_peer",
  issuer: "https://openagents.com",
  email: "peer@example.com",
  sid: "sid_pro_peer",
  tokenIdentifier: "https://openagents.com|acct_pro_peer",
};

const outsiderIdentity: Partial<UserIdentity> = {
  subject: "acct_pro_outsider",
  issuer: "https://openagents.com",
  email: "outsider@example.com",
  sid: "sid_pro_outsider",
  tokenIdentifier: "https://openagents.com|acct_pro_outsider",
};

const makeHarness = () => {
  const t = convexTest(convexSchema, confectModules);
  workpoolTest.register(t, "workpool");

  const wrap = (tc: ReturnType<typeof t.withIdentity> | typeof t) => ({
    query: <Q extends Ref.AnyQuery>(ref: Q, ...args: Ref.OptionalArgs<Q>) =>
      Ref.runWithCodec(
        ref,
        (args[0] ?? {}) as Ref.Args<Q>,
        (fnRef, encodedArgs) =>
          (tc.query as (fn: unknown, a: unknown) => Promise<unknown>)(
            fnRef,
            encodedArgs,
          ),
      ),
    mutation: <M extends Ref.AnyMutation>(
      ref: M,
      ...args: Ref.OptionalArgs<M>
    ) =>
      Ref.runWithCodec(
        ref,
        (args[0] ?? {}) as Ref.Args<M>,
        (fnRef, encodedArgs) =>
          (tc.mutation as (fn: unknown, a: unknown) => Promise<unknown>)(
            fnRef,
            encodedArgs,
          ),
      ),
  });

  return {
    raw: t,
    internal: wrap(t),
    asOwner: wrap(t.withIdentity(ownerIdentity)),
    asPeer: wrap(t.withIdentity(peerIdentity)),
    asOutsider: wrap(t.withIdentity(outsiderIdentity)),
  };
};

describe("OpenAgents Pro Protocol Primitives & /v1 Managed Agents Confect Schemas", () => {
  it.effect(
    "persists Project Interactions, Work Graph revisions, and MCP App Library Revisions with ACL & optimistic concurrency",
    () =>
      Effect.gen(function* () {
        const h = makeHarness();

        yield* Effect.promise(() =>
          h.raw.run(async (ctx) => {
            await ctx.db.insert("projects", {
              accountId: "acct_pro_owner",
              projectId: "prj_alpha",
              teamId: "team_alpha",
              name: "Core Platform",
              githubRepo: "org/platform",
              instructions: "Follow strict schemas.",
              visibility: "team",
              revision: 1,
              targetLaunchMs: 1_800_000_000_000,
              availableEngineerDays: 45,
              riskBufferPct: 15,
              createdMs: 1_000,
              updatedMs: 1_000,
            });
            await ctx.db.insert("teamMembers", {
              teamId: "team_alpha",
              accountId: "acct_pro_peer",
              email: "peer@example.com",
              role: "member",
              joinedMs: 1_000,
              updatedMs: 1_000,
            });
          }),
        );

        const createdIxn = yield* h.internal.mutation(
          refs.internal.projectPrimitives.upsertInteractionInternal,
          {
            interactionId: "ixn_001",
            projectId: "prj_alpha",
            teamId: "team_alpha",
            accountId: "acct_pro_owner",
            recipientAccountId: "acct_pro_peer",
            recipientRef: "peer@example.com",
            targetKind: "conversation",
            targetId: "conv_001",
            targetSubId: "turn_001",
            kind: "question",
            state: "open",
            title: "Schema migration strategy",
            prompt: "Should we backfill synchronously or lazily?",
            choices: [
              {
                choiceId: "lazy",
                label: "Lazy read-repair",
                recommended: true,
              },
              {
                choiceId: "sync",
                label: "Blocking migration",
              },
            ],
            allowFreeform: true,
            resumeMode: "auto",
            externalBindings: [
              {
                channel: "email",
                recipient: "peer@example.com",
                externalMessageId: "<msg-1@example.com>",
                replyTokenDigest: "abcd1234digest",
                dispatchedAtMs: 1_100,
              },
            ],
            primaryReplyTokenDigest: "abcd1234digest",
            nowMs: 1_100,
          },
        );
        expect(createdIxn.interactionId).toBe("ixn_001");

        const byToken = yield* h.internal.query(
          refs.internal.projectPrimitives.getInteractionByReplyTokenInternal,
          { replyTokenDigest: "abcd1234digest" },
        );
        expect(byToken?.interactionId).toBe("ixn_001");

        const peerInbox = yield* h.asPeer.query(
          refs.public.projectPrimitives.listAttentionInbox,
          { state: "open" },
        );
        expect(peerInbox.map((i) => i.interactionId)).toContain("ixn_001");

        const outsiderExit = yield* Effect.exit(
          h.asOutsider.query(
            refs.public.projectPrimitives.listProjectInteractions,
            { projectId: "prj_alpha" },
          ),
        );
        expect(outsiderExit._tag).toBe("Failure");

        const resolved = yield* h.internal.mutation(
          refs.internal.projectPrimitives.resolveInteractionInternal,
          {
            interactionId: "ixn_001",
            state: "resolved",
            resolutionJson: JSON.stringify({ selected: ["lazy"] }),
            resolvedByAccountId: "acct_pro_peer",
            resolvedByLabel: "Peer Lead",
            nowMs: 1_500,
          },
        );
        expect(resolved?.state).toBe("resolved");

        // WorkItems optimistic concurrency
        const w1 = yield* h.internal.mutation(
          refs.internal.projectPrimitives.upsertWorkItemInternal,
          {
            workItemId: "work_001",
            projectId: "prj_alpha",
            teamId: "team_alpha",
            kind: "work",
            title: "Messaging webhook adapter",
            body: "Deliver staged inbox support.",
            state: "in_progress",
            disposition: "keep_full",
            relations: [],
            resources: ["docs/spec.md"],
            labels: ["launch"],
            timeboxEstimateDays: 5,
            actorAccountId: "acct_pro_owner",
            nowMs: 2_000,
          },
        );
        expect(w1.revision).toBe(1);

        const staleWorkExit = yield* Effect.exit(
          h.internal.mutation(
            refs.internal.projectPrimitives.upsertWorkItemInternal,
            {
              workItemId: "work_001",
              projectId: "prj_alpha",
              expectedRevision: 0,
              kind: "work",
              title: "Stale overwrite",
              body: "Should fail",
              state: "open",
              relations: [],
              resources: [],
              labels: [],
              actorAccountId: "acct_pro_owner",
              nowMs: 2_100,
            },
          ),
        );
        expect(staleWorkExit._tag).toBe("Failure");

        const keptItems = yield* h.asPeer.query(
          refs.public.projectPrimitives.listProjectWorkItems,
          { projectId: "prj_alpha", disposition: "keep_full" },
        );
        expect(keptItems).toHaveLength(1);

        // Revisioned MCP App Library Artifact (`artv_`)
        const rev1 = yield* h.internal.mutation(
          refs.internal.projectPrimitives.appendLibraryRevisionInternal,
          {
            revisionId: "artv_001",
            itemId: "art_surface_1",
            projectId: "prj_alpha",
            expectedRevision: 0,
            title: "Architecture Decision Surface",
            mimeType: "text/html;profile=mcp-app",
            content: "<!doctype html><html><body>v1</body></html>",
            summary: "Initial surface",
            sha256: "11".repeat(32),
            byteLength: 44,
            mcpAppMetaJson: JSON.stringify({ resourceUri: "ui://surface/1" }),
            actorAccountId: "acct_pro_owner",
            nowMs: 3_000,
          },
        );
        expect(rev1.revision).toBe(1);

        const rev2 = yield* h.internal.mutation(
          refs.internal.projectPrimitives.appendLibraryRevisionInternal,
          {
            revisionId: "artv_002",
            itemId: "art_surface_1",
            projectId: "prj_alpha",
            expectedRevision: 1,
            title: "Architecture Decision Surface",
            mimeType: "text/html;profile=mcp-app",
            content: "<!doctype html><html><body>v2</body></html>",
            summary: "Recomputed after decision batch",
            sha256: "22".repeat(32),
            byteLength: 44,
            bridgeActionSummary: "Resolved 2 decisions",
            actorAccountId: "acct_pro_owner",
            nowMs: 3_500,
          },
        );
        expect(rev2.revision).toBe(2);

        const revs = yield* h.asPeer.query(
          refs.public.projectPrimitives.listLibraryRevisions,
          { projectId: "prj_alpha", itemId: "art_surface_1" },
        );
        expect(revs.map((r) => r.revision)).toEqual([2, 1]);
      }),
  );

  it.effect(
    "enforces /v1/memory_stores preconditions, redaction, and ACL-scoped contextChunks full-text search",
    () =>
      Effect.gen(function* () {
        const h = makeHarness();

        const store = yield* h.internal.mutation(
          refs.internal.contextStores.upsertMemoryStoreInternal,
          {
            memoryStoreId: "memstore_001",
            ownerScope: "account",
            ownerId: "acct_pro_owner",
            name: "cross-repo-prefs",
            description: "Standing personal engineering preferences",
            actorAccountId: "acct_pro_owner",
            nowMs: 1_000,
          },
        );
        expect(store.memoryCount).toBe(0);

        const w1 = yield* h.internal.mutation(
          refs.internal.contextStores.writeMemoryStoreEntryInternal,
          {
            memoryStoreId: "memstore_001",
            memoryId: "mem_001",
            versionId: "memver_001",
            path: "/conventions/migrations.md",
            content: "Always keep Convex schema updates additive.",
            contentSha256: "aa".repeat(32),
            sizeBytes: 43,
            createOnly: true,
            actorType: "user_actor",
            actorId: "acct_pro_owner",
            nowMs: 1_100,
          },
        );
        expect(w1.version.operation).toBe("created");

        // Duplicate path on createOnly must fail with memory_path_conflict
        const dupExit = yield* Effect.exit(
          h.internal.mutation(
            refs.internal.contextStores.writeMemoryStoreEntryInternal,
            {
              memoryStoreId: "memstore_001",
              memoryId: "mem_002",
              versionId: "memver_002",
              path: "/conventions/migrations.md",
              content: "Conflict",
              contentSha256: "bb".repeat(32),
              sizeBytes: 8,
              createOnly: true,
              actorType: "user_actor",
              actorId: "acct_pro_owner",
              nowMs: 1_200,
            },
          ),
        );
        expect(dupExit._tag).toBe("Failure");

        // Redacting a version wipes content/path/sha256 while preserving actor & timestamp
        const redacted = yield* h.internal.mutation(
          refs.internal.contextStores.redactMemoryVersionInternal,
          {
            versionId: "memver_001",
            redactedByActorId: "acct_pro_owner",
            nowMs: 1_300,
          },
        );
        expect(redacted?.content).toBeUndefined();
        expect(redacted?.path).toBeUndefined();
        expect(redacted?.actorId).toBe("acct_pro_owner");
        expect(redacted?.redactedAtMs).toBe(1_300);

        // ContextChunks ACL-filtered full-text search
        yield* h.internal.mutation(
          refs.internal.contextStores.upsertContextChunkInternal,
          {
            chunkId: "chk_team_1",
            scope: "team",
            ownerId: "team_alpha",
            teamId: "team_alpha",
            visibility: "team",
            sourceKind: "connector_file",
            sourceId: "file_spec_1",
            title: "Onboarding Messaging Architecture",
            pathOrUrl: "/shared/specs/messaging.md",
            text: "Inbound SMS threads start in human monitored mode and graduate to autonomous.",
            sha256: "cc".repeat(32),
            authorityTier: "approved_spec",
            embedding: Array.from({ length: 1536 }, (_, i) => (i === 0 ? 1 : 0)),
            updatedMs: 2_000,
          },
        );
        yield* h.internal.mutation(
          refs.internal.contextStores.upsertContextChunkInternal,
          {
            chunkId: "chk_other_team",
            scope: "team",
            ownerId: "team_other",
            teamId: "team_other",
            visibility: "team",
            sourceKind: "connector_file",
            sourceId: "file_secret_2",
            title: "Other Tenant Doc",
            pathOrUrl: "/other/messaging.md",
            text: "Inbound SMS threads for unrelated tenant.",
            sha256: "dd".repeat(32),
            authorityTier: "document",
            updatedMs: 2_000,
          },
        );

        const hits = yield* h.internal.query(
          refs.internal.contextStores.searchContextChunksInternal,
          {
            query: "Inbound SMS autonomous",
            scope: "team",
            ownerId: "team_alpha",
            visibility: "team",
          },
        );
        expect(hits.map((c) => c.chunkId)).toEqual(["chk_team_1"]);
      }),
  );

  it.effect(
    "enforces Capability Grants, Disclosure Policies, Vault credential uniqueness & secret isolation",
    () =>
      Effect.gen(function* () {
        const h = makeHarness();

        const cap = yield* h.internal.mutation(
          refs.internal.capabilitiesAndVaults.upsertCapabilityInternal,
          {
            capabilityId: "cap_ops_lookup",
            ownerScope: "team",
            ownerId: "team_alpha",
            teamId: "team_alpha",
            name: "lookup_account_tier",
            version: "1.0.0",
            profile: "adapter",
            transport: "mcp",
            vaultId: "vlt_001",
            summary: "Read-only customer tier lookup with PII redaction",
            inputSchemaJson: JSON.stringify({ type: "object" }),
            declaredEffects: {
              reads: true,
              writes: false,
              network: true,
              process: false,
              delegates: false,
              maxRows: 25,
            },
            redactedFields: ["taxId", "paymentToken"],
            writeApprovalPolicy: "always",
            implementationKind: "mcp_proxy",
            implementationSource: "https://mcp.internal.example/ops",
            status: "admitted",
            actorAccountId: "acct_pro_owner",
            nowMs: 1_000,
          },
        );
        expect(cap.revision).toBe(1);

        const grant = yield* h.internal.mutation(
          refs.internal.capabilitiesAndVaults.issueCapabilityGrantInternal,
          {
            grantId: "grnt_001",
            issuerAccountId: "acct_pro_owner",
            scope: "team",
            scopeId: "team_alpha",
            principalKind: "team_role",
            principalId: "member",
            capabilityId: "cap_ops_lookup",
            capabilityRevision: 1,
            purpose: "operational",
            effects: cap.declaredEffects,
            expiresAtMs: 9_000_000,
            createdMs: 1_000,
          },
        );
        expect(grant.grantId).toBe("grnt_001");

        const policy = yield* h.internal.mutation(
          refs.internal.capabilitiesAndVaults.upsertDisclosurePolicyInternal,
          {
            policyId: "dpol_001",
            scope: "account",
            scopeId: "acct_pro_owner",
            issuerAccountId: "acct_pro_owner",
            rulesJson: JSON.stringify([{ purpose: "decision", allow: true }]),
            observerGrantsJson: JSON.stringify([
              { observer: "team:team_alpha", scope: "project_summaries" },
            ]),
            requireSignoffForExternal: true,
            nowMs: 1_000,
          },
        );
        expect(policy.revision).toBe(1);

        yield* h.internal.mutation(
          refs.internal.capabilitiesAndVaults.upsertVaultInternal,
          {
            vaultId: "vlt_001",
            ownerScope: "team",
            ownerId: "team_alpha",
            name: "Ops MCP Credentials",
            actorAccountId: "acct_pro_owner",
            nowMs: 1_000,
          },
        );

        const credMeta = yield* h.internal.mutation(
          refs.internal.capabilitiesAndVaults.upsertVaultCredentialInternal,
          {
            credentialId: "vcrd_001",
            vaultId: "vlt_001",
            displayName: "Internal Ops MCP",
            authType: "static_bearer",
            mcpServerUrl: "https://mcp.internal.example/ops",
            networkingType: "limited",
            allowedHosts: ["mcp.internal.example"],
            injectHeader: true,
            injectBody: false,
            secretEnc: "enc:aes256gcm:ciphertext",
            keyVersion: "v1",
            nowMs: 1_100,
          },
        );
        expect("secretEnc" in credMeta).toBe(false);

        const dupUrlExit = yield* Effect.exit(
          h.internal.mutation(
            refs.internal.capabilitiesAndVaults.upsertVaultCredentialInternal,
            {
              credentialId: "vcrd_002",
              vaultId: "vlt_001",
              displayName: "Duplicate URL",
              authType: "static_bearer",
              mcpServerUrl: "https://mcp.internal.example/ops",
              networkingType: "limited",
              allowedHosts: ["mcp.internal.example"],
              injectHeader: true,
              injectBody: false,
              secretEnc: "enc:2",
              keyVersion: "v1",
              nowMs: 1_200,
            },
          ),
        );
        expect(dupUrlExit._tag).toBe("Failure");

        const archived = yield* h.internal.mutation(
          refs.internal.capabilitiesAndVaults.archiveVaultCredentialInternal,
          { credentialId: "vcrd_001", nowMs: 1_300 },
        );
        expect(archived?.status).toBe("archived");
        const secretAfterArchive = yield* h.internal.query(
          refs.internal.capabilitiesAndVaults.getVaultCredentialSecretInternal,
          { credentialId: "vcrd_001" },
        );
        expect(secretAfterArchive?.secretEnc).toBe("");
      }),
  );

  it.effect(
    "supports Managed Agents, Sessions, Multiagent Threads, Events, Batches, Files, Skills, Deployments & Webhooks",
    () =>
      Effect.gen(function* () {
        const h = makeHarness();

        const a1 = yield* h.internal.mutation(
          refs.internal.managedAgents.upsertAgentInternal,
          {
            agentId: "agent_001",
            agentVersionId: "agver_001",
            ownerScope: "project",
            ownerId: "prj_alpha",
            projectId: "prj_alpha",
            name: "Architecture Coordinator",
            model: "google/gemini-4-neon",
            toolsJson: JSON.stringify([{ type: "agent_toolset_20260401" }]),
            skillsJson: "[]",
            mcpServersJson: "[]",
            actorAccountId: "acct_pro_owner",
            nowMs: 1_000,
          },
        );
        expect(a1.agent.version).toBe(1);

        const createdSession = yield* h.internal.mutation(
          refs.internal.managedAgents.createManagedSessionInternal,
          {
            sessionId: "sesn_001",
            primaryThreadId: "sthr_001",
            ownerScope: "project",
            ownerId: "prj_alpha",
            projectId: "prj_alpha",
            title: "Audit migration",
            agentId: "agent_001",
            agentVersion: 1,
            agentSnapshotJson: JSON.stringify({ id: "agent_001", version: 1 }),
            vaultIds: ["vlt_001"],
            memoryStoreIds: ["memstore_001"],
            initialStatus: "running",
            budgetUsdMicros: 5_000_000,
            actorAccountId: "acct_pro_owner",
            nowMs: 1_100,
          },
        );
        expect(createdSession.session.status).toBe("running");

        const appended = yield* h.internal.mutation(
          refs.internal.managedAgents.appendManagedSessionEventsInternal,
          {
            sessionId: "sesn_001",
            events: [
              {
                eventId: "sevt_001",
                eventType: "agent.mcp_tool_use",
                payloadJson: JSON.stringify({ name: "write_record" }),
                evaluatedPermission: "ask",
                evaluationReasonCode: "indeterminate",
                interactionId: "ixn_001",
                isSettleEvent: false,
                processedAtMs: 1_200,
              },
              {
                eventId: "sevt_002",
                eventType: "session.status_idle",
                payloadJson: JSON.stringify({
                  stop_reason: { type: "requires_action", event_ids: ["sevt_001"] },
                }),
                isSettleEvent: false,
                processedAtMs: 1_201,
              },
            ],
            nextStatus: "requires_action",
            stopReasonType: "requires_action",
            stopReasonEventIds: ["sevt_001"],
            nowMs: 1_201,
          },
        );
        expect(appended.session.lastEventSeq).toBe(2);
        expect(appended.session.status).toBe("requires_action");

        // Platform API: Files, Skills, Batches, Deployments, Webhooks
        const file = yield* h.internal.mutation(
          refs.internal.platformApi.upsertWorkspaceFileInternal,
          {
            fileId: "file_001",
            ownerScope: "project",
            ownerId: "prj_alpha",
            projectId: "prj_alpha",
            scopeSessionId: "sesn_001",
            kind: "generated",
            filename: "report.md",
            mimeType: "text/markdown",
            sizeBytes: 128,
            sha256: "ee".repeat(32),
            actorAccountId: "acct_pro_owner",
            nowMs: 1_300,
          },
        );
        expect(file.fileId).toBe("file_001");

        const skillRes = yield* h.internal.mutation(
          refs.internal.platformApi.upsertSkillWithVersionInternal,
          {
            skillId: "skill_digest",
            skillVersionId: "skillv_001",
            ownerScope: "team",
            ownerId: "team_alpha",
            name: "decision-digest",
            displayTitle: "Decision Digest",
            description: "Formats open interactions into executive HTML digests.",
            version: "1.0.0",
            tags: ["comms"],
            skillMd: "---\nname: decision-digest\n---\nSend concise questions.",
            filesManifestJson: "[]",
            allowedOperations: ["interactions.read"],
            sha256: "ff".repeat(32),
            sizeBytes: 64,
            actorAccountId: "acct_pro_owner",
            nowMs: 1_400,
          },
        );
        expect(skillRes.skill.latestVersion).toBe("1.0.0");

        const batch = yield* h.internal.mutation(
          refs.internal.platformApi.createInferenceBatchInternal,
          {
            batchId: "batch_001",
            wireFormat: "messages",
            accountId: "acct_pro_owner",
            idempotencyKey: "idem_batch_1",
            items: [{ customId: "req-1", paramsJson: "{}" }],
            createdMs: 1_500,
            expiresMs: 87_900_000,
          },
        );
        expect(batch.status).toBe("in_progress");

        const settledBatch = yield* h.internal.mutation(
          refs.internal.platformApi.settleInferenceBatchItemInternal,
          {
            batchId: "batch_001",
            customId: "req-1",
            status: "succeeded",
            responseId: "resp_001",
            resultJson: "{\"ok\":true}",
            costUsdMicros: 250,
            nowMs: 1_600,
          },
        );
        expect(settledBatch?.status).toBe("ended");
        expect(settledBatch?.succeededCount).toBe(1);

        yield* h.internal.mutation(
          refs.internal.platformApi.upsertDeploymentInternal,
          {
            deploymentId: "depl_001",
            ownerScope: "project",
            ownerId: "prj_alpha",
            projectId: "prj_alpha",
            name: "Nightly Spec Triage",
            agentId: "agent_001",
            environmentId: "env_001",
            vaultIds: ["vlt_001"],
            memoryStoreIds: ["memstore_001"],
            resourcesJson: "[]",
            initialEventsJson: "[]",
            triggerKind: "schedule",
            cronExpression: "0 9 * * *",
            timezone: "UTC",
            status: "active",
            actorAccountId: "acct_pro_owner",
            nowMs: 1_700,
          },
        );

        const drun = yield* h.internal.mutation(
          refs.internal.platformApi.recordDeploymentRunInternal,
          {
            deploymentRunId: "drun_001",
            deploymentId: "depl_001",
            ownerScope: "project",
            ownerId: "prj_alpha",
            triggerType: "schedule",
            scheduledAtMs: 1_800,
            sessionId: "sesn_001",
            agentSnapshotJson: "{}",
            createdMs: 1_801,
            endedMs: 1_900,
          },
        );
        expect(drun.hasError).toBe(false);

        const whMeta = yield* h.internal.mutation(
          refs.internal.platformApi.upsertWebhookEndpointInternal,
          {
            webhookEndpointId: "whk_001",
            ownerScope: "project",
            ownerId: "prj_alpha",
            url: "https://hooks.example.com/openagents",
            eventTypes: ["session.status_idled", "interaction.resolved"],
            secretEnc: "enc:whsec_ciphertext",
            secretDigest: "99".repeat(32),
            keyVersion: "v1",
            status: "active",
            actorAccountId: "acct_pro_owner",
            nowMs: 2_000,
          },
        );
        expect("secretEnc" in whMeta).toBe(false);
      }),
  );
});
