import { FunctionImpl, GroupImpl } from "@confect/server";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import schema from "./_generated/schema";
import { DatabaseReader, DatabaseWriter } from "./_generated/services";
import type vaultCredentialsTable from "./_generated/tables/vaultCredentials";
import capabilitiesAndVaultsSpec, {
  VaultConstraintError,
} from "./capabilitiesAndVaults.spec";

const MAX_VAULT_CREDENTIALS = 20;

const toPublicCredentialMetadata = (doc: typeof vaultCredentialsTable.Doc.Type) => ({
  credentialId: doc.credentialId,
  vaultId: doc.vaultId,
  ownerScope: doc.ownerScope,
  ownerId: doc.ownerId,
  displayName: doc.displayName,
  authType: doc.authType,
  ...(doc.mcpServerUrl !== undefined ? { mcpServerUrl: doc.mcpServerUrl } : {}),
  ...(doc.secretName !== undefined ? { secretName: doc.secretName } : {}),
  ...(doc.tokenEndpoint !== undefined ? { tokenEndpoint: doc.tokenEndpoint } : {}),
  ...(doc.clientId !== undefined ? { clientId: doc.clientId } : {}),
  ...(doc.tokenEndpointAuthType !== undefined
    ? { tokenEndpointAuthType: doc.tokenEndpointAuthType }
    : {}),
  networkingType: doc.networkingType,
  allowedHosts: doc.allowedHosts,
  injectHeader: doc.injectHeader,
  injectBody: doc.injectBody,
  keyVersion: doc.keyVersion,
  ...(doc.expiresAtMs !== undefined ? { expiresAtMs: doc.expiresAtMs } : {}),
  status: doc.status,
  ...(doc.lastValidatedMs !== undefined
    ? { lastValidatedMs: doc.lastValidatedMs }
    : {}),
  createdMs: doc.createdMs,
  updatedMs: doc.updatedMs,
  ...(doc.archivedMs !== undefined ? { archivedMs: doc.archivedMs } : {}),
});

const upsertCapabilityInternal = FunctionImpl.make(
  schema,
  capabilitiesAndVaultsSpec,
  "upsertCapabilityInternal",
  (args) =>
    Effect.gen(function* () {
      const reader = yield* DatabaseReader;
      const writer = yield* DatabaseWriter;
      const existing = yield* reader
        .table("capabilities")
        .index("by_capabilityId", (q) => q.eq("capabilityId", args.capabilityId))
        .first()
        .pipe(Effect.orDie);

      const nextRevision = Option.isSome(existing) ? existing.value.revision + 1 : 1;
      const createdMs = Option.isSome(existing) ? existing.value.createdMs : args.nowMs;
      const createdByAccountId = Option.isSome(existing)
        ? existing.value.createdByAccountId
        : args.actorAccountId;

      const doc = {
        capabilityId: args.capabilityId,
        ownerScope: args.ownerScope,
        ownerId: args.ownerId,
        ...(args.projectId !== undefined ? { projectId: args.projectId } : {}),
        ...(args.teamId !== undefined ? { teamId: args.teamId } : {}),
        name: args.name,
        version: args.version,
        revision: nextRevision,
        profile: args.profile,
        transport: args.transport,
        ...(args.endpoint !== undefined ? { endpoint: args.endpoint } : {}),
        ...(args.connectionId !== undefined ? { connectionId: args.connectionId } : {}),
        ...(args.vaultId !== undefined ? { vaultId: args.vaultId } : {}),
        summary: args.summary,
        inputSchemaJson: args.inputSchemaJson,
        ...(args.outputSchemaJson !== undefined
          ? { outputSchemaJson: args.outputSchemaJson }
          : {}),
        declaredEffects: args.declaredEffects,
        redactedFields: args.redactedFields,
        writeApprovalPolicy: args.writeApprovalPolicy,
        implementationKind: args.implementationKind,
        implementationSource: args.implementationSource,
        ...(args.evalCasesJson !== undefined
          ? { evalCasesJson: args.evalCasesJson }
          : {}),
        status: args.status,
        ...(args.activeGrantId !== undefined
          ? { activeGrantId: args.activeGrantId }
          : {}),
        createdByAccountId,
        createdMs,
        updatedMs: args.nowMs,
      };

      if (Option.isSome(existing)) {
        yield* writer
          .table("capabilities")
          .replace(existing.value._id, doc)
          .pipe(Effect.orDie);
        return yield* reader
          .table("capabilities")
          .get(existing.value._id)
          .pipe(Effect.orDie);
      }
      const id = yield* writer.table("capabilities").insert(doc).pipe(Effect.orDie);
      return yield* reader.table("capabilities").get(id).pipe(Effect.orDie);
    }),
);

const listCapabilitiesByOwnerInternal = FunctionImpl.make(
  schema,
  capabilitiesAndVaultsSpec,
  "listCapabilitiesByOwnerInternal",
  ({ ownerScope, ownerId }) =>
    Effect.gen(function* () {
      const reader = yield* DatabaseReader;
      return yield* reader
        .table("capabilities")
        .index(
          "by_owner",
          (q) => q.eq("ownerScope", ownerScope).eq("ownerId", ownerId),
          "desc",
        )
        .collect()
        .pipe(Effect.orDie);
    }),
);

const issueCapabilityGrantInternal = FunctionImpl.make(
  schema,
  capabilitiesAndVaultsSpec,
  "issueCapabilityGrantInternal",
  (args) =>
    Effect.gen(function* () {
      const reader = yield* DatabaseReader;
      const writer = yield* DatabaseWriter;
      const id = yield* writer
        .table("capabilityGrants")
        .insert({
          grantId: args.grantId,
          issuerAccountId: args.issuerAccountId,
          scope: args.scope,
          scopeId: args.scopeId,
          principalKind: args.principalKind,
          principalId: args.principalId,
          capabilityId: args.capabilityId,
          ...(args.capabilityRevision !== undefined
            ? { capabilityRevision: args.capabilityRevision }
            : {}),
          purpose: args.purpose,
          effects: args.effects,
          ...(args.basisEvalRunId !== undefined
            ? { basisEvalRunId: args.basisEvalRunId }
            : {}),
          expiresAtMs: args.expiresAtMs,
          createdMs: args.createdMs,
        })
        .pipe(Effect.orDie);
      return yield* reader.table("capabilityGrants").get(id).pipe(Effect.orDie);
    }),
);

const revokeCapabilityGrantInternal = FunctionImpl.make(
  schema,
  capabilitiesAndVaultsSpec,
  "revokeCapabilityGrantInternal",
  ({ grantId, revokedAtMs }) =>
    Effect.gen(function* () {
      const reader = yield* DatabaseReader;
      const writer = yield* DatabaseWriter;
      const existing = yield* reader
        .table("capabilityGrants")
        .index("by_grantId", (q) => q.eq("grantId", grantId))
        .first()
        .pipe(Effect.orDie);
      if (Option.isNone(existing)) return null;
      yield* writer
        .table("capabilityGrants")
        .patch(existing.value._id, { revokedAtMs })
        .pipe(Effect.orDie);
      return yield* reader
        .table("capabilityGrants")
        .get(existing.value._id)
        .pipe(Effect.orDie);
    }),
);

const listGrantsByScopePrincipalInternal = FunctionImpl.make(
  schema,
  capabilitiesAndVaultsSpec,
  "listGrantsByScopePrincipalInternal",
  ({ scope, scopeId, principalKind, principalId }) =>
    Effect.gen(function* () {
      const reader = yield* DatabaseReader;
      return yield* reader
        .table("capabilityGrants")
        .index("by_scope_principal", (q) =>
          q
            .eq("scope", scope)
            .eq("scopeId", scopeId)
            .eq("principalKind", principalKind)
            .eq("principalId", principalId),
        )
        .collect()
        .pipe(Effect.orDie);
    }),
);

const upsertDisclosurePolicyInternal = FunctionImpl.make(
  schema,
  capabilitiesAndVaultsSpec,
  "upsertDisclosurePolicyInternal",
  (args) =>
    Effect.gen(function* () {
      const reader = yield* DatabaseReader;
      const writer = yield* DatabaseWriter;
      const existing = yield* reader
        .table("disclosurePolicies")
        .index("by_scope", (q) =>
          q.eq("scope", args.scope).eq("scopeId", args.scopeId),
        )
        .first()
        .pipe(Effect.orDie);

      if (Option.isSome(existing)) {
        yield* writer
          .table("disclosurePolicies")
          .patch(existing.value._id, {
            issuerAccountId: args.issuerAccountId,
            revision: existing.value.revision + 1,
            rulesJson: args.rulesJson,
            observerGrantsJson: args.observerGrantsJson,
            requireSignoffForExternal: args.requireSignoffForExternal,
            updatedMs: args.nowMs,
          })
          .pipe(Effect.orDie);
        return yield* reader
          .table("disclosurePolicies")
          .get(existing.value._id)
          .pipe(Effect.orDie);
      }

      const id = yield* writer
        .table("disclosurePolicies")
        .insert({
          policyId: args.policyId,
          scope: args.scope,
          scopeId: args.scopeId,
          issuerAccountId: args.issuerAccountId,
          revision: 1,
          rulesJson: args.rulesJson,
          observerGrantsJson: args.observerGrantsJson,
          requireSignoffForExternal: args.requireSignoffForExternal,
          updatedMs: args.nowMs,
        })
        .pipe(Effect.orDie);
      return yield* reader.table("disclosurePolicies").get(id).pipe(Effect.orDie);
    }),
);

const getDisclosurePolicyInternal = FunctionImpl.make(
  schema,
  capabilitiesAndVaultsSpec,
  "getDisclosurePolicyInternal",
  ({ scope, scopeId }) =>
    Effect.gen(function* () {
      const reader = yield* DatabaseReader;
      const found = yield* reader
        .table("disclosurePolicies")
        .index("by_scope", (q) => q.eq("scope", scope).eq("scopeId", scopeId))
        .first()
        .pipe(Effect.orDie);
      return Option.getOrNull(found);
    }),
);

const upsertVaultInternal = FunctionImpl.make(
  schema,
  capabilitiesAndVaultsSpec,
  "upsertVaultInternal",
  (args) =>
    Effect.gen(function* () {
      const reader = yield* DatabaseReader;
      const writer = yield* DatabaseWriter;
      const existing = yield* reader
        .table("vaults")
        .index("by_vaultId", (q) => q.eq("vaultId", args.vaultId))
        .first()
        .pipe(Effect.orDie);

      if (Option.isSome(existing)) {
        yield* writer
          .table("vaults")
          .patch(existing.value._id, {
            name: args.name,
            ...(args.description !== undefined
              ? { description: args.description }
              : {}),
            ...(args.metadata !== undefined ? { metadata: args.metadata } : {}),
            updatedMs: args.nowMs,
          })
          .pipe(Effect.orDie);
        return yield* reader.table("vaults").get(existing.value._id).pipe(Effect.orDie);
      }

      const id = yield* writer
        .table("vaults")
        .insert({
          vaultId: args.vaultId,
          ownerScope: args.ownerScope,
          ownerId: args.ownerId,
          ...(args.teamId !== undefined ? { teamId: args.teamId } : {}),
          ...(args.projectId !== undefined ? { projectId: args.projectId } : {}),
          name: args.name,
          ...(args.description !== undefined ? { description: args.description } : {}),
          credentialCount: 0,
          status: "active",
          ...(args.metadata !== undefined ? { metadata: args.metadata } : {}),
          createdByAccountId: args.actorAccountId,
          createdMs: args.nowMs,
          updatedMs: args.nowMs,
        })
        .pipe(Effect.orDie);
      return yield* reader.table("vaults").get(id).pipe(Effect.orDie);
    }),
);

const archiveVaultInternal = FunctionImpl.make(
  schema,
  capabilitiesAndVaultsSpec,
  "archiveVaultInternal",
  ({ vaultId, nowMs }) =>
    Effect.gen(function* () {
      const reader = yield* DatabaseReader;
      const writer = yield* DatabaseWriter;
      const existing = yield* reader
        .table("vaults")
        .index("by_vaultId", (q) => q.eq("vaultId", vaultId))
        .first()
        .pipe(Effect.orDie);
      if (Option.isNone(existing)) return null;
      yield* writer
        .table("vaults")
        .patch(existing.value._id, {
          status: "archived",
          archivedMs: nowMs,
          updatedMs: nowMs,
        })
        .pipe(Effect.orDie);
      return yield* reader.table("vaults").get(existing.value._id).pipe(Effect.orDie);
    }),
);

const listVaultsByOwnerInternal = FunctionImpl.make(
  schema,
  capabilitiesAndVaultsSpec,
  "listVaultsByOwnerInternal",
  ({ ownerScope, ownerId, includeArchived }) =>
    Effect.gen(function* () {
      const reader = yield* DatabaseReader;
      const rows = yield* reader
        .table("vaults")
        .index(
          "by_owner",
          (q) => q.eq("ownerScope", ownerScope).eq("ownerId", ownerId),
          "desc",
        )
        .collect()
        .pipe(Effect.orDie);
      return includeArchived ? rows : rows.filter((v) => v.status === "active");
    }),
);

const upsertVaultCredentialInternal = FunctionImpl.make(
  schema,
  capabilitiesAndVaultsSpec,
  "upsertVaultCredentialInternal",
  (args) =>
    Effect.gen(function* () {
      const reader = yield* DatabaseReader;
      const writer = yield* DatabaseWriter;
      const vaultOpt = yield* reader
        .table("vaults")
        .index("by_vaultId", (q) => q.eq("vaultId", args.vaultId))
        .first()
        .pipe(Effect.orDie);
      if (Option.isNone(vaultOpt)) {
        return yield* new VaultConstraintError({
          code: "vault_not_found",
          reason: "Vault not found",
        });
      }
      const vault = vaultOpt.value;
      if (vault.status === "archived") {
        return yield* new VaultConstraintError({
          code: "vault_archived",
          reason: "Vault is archived",
        });
      }

      const existing = yield* reader
        .table("vaultCredentials")
        .index("by_credentialId", (q) => q.eq("credentialId", args.credentialId))
        .first()
        .pipe(Effect.orDie);

      if (Option.isSome(existing)) {
        yield* writer
          .table("vaultCredentials")
          .patch(existing.value._id, {
            displayName: args.displayName,
            allowedHosts: args.allowedHosts,
            injectHeader: args.injectHeader,
            injectBody: args.injectBody,
            secretEnc: args.secretEnc,
            keyVersion: args.keyVersion,
            ...(args.expiresAtMs !== undefined
              ? { expiresAtMs: args.expiresAtMs }
              : {}),
            updatedMs: args.nowMs,
          })
          .pipe(Effect.orDie);
        const updated = yield* reader
          .table("vaultCredentials")
          .get(existing.value._id)
          .pipe(Effect.orDie);
        return toPublicCredentialMetadata(updated);
      }

      const activeCreds = yield* reader
        .table("vaultCredentials")
        .index("by_vault_status", (q) =>
          q.eq("vaultId", args.vaultId).eq("status", "active"),
        )
        .collect()
        .pipe(Effect.orDie);

      if (activeCreds.length >= MAX_VAULT_CREDENTIALS) {
        return yield* new VaultConstraintError({
          code: "vault_credential_limit_exceeded",
          reason: "At most 20 active credentials allowed per vault",
        });
      }
      if (
        args.mcpServerUrl !== undefined &&
        activeCreds.some((c) => c.mcpServerUrl === args.mcpServerUrl)
      ) {
        return yield* new VaultConstraintError({
          code: "duplicate_mcp_server_url",
          reason: "Active credential already exists for mcpServerUrl",
        });
      }
      if (
        args.secretName !== undefined &&
        activeCreds.some((c) => c.secretName === args.secretName)
      ) {
        return yield* new VaultConstraintError({
          code: "duplicate_secret_name",
          reason: "Active credential already exists for secretName",
        });
      }

      const id = yield* writer
        .table("vaultCredentials")
        .insert({
          credentialId: args.credentialId,
          vaultId: args.vaultId,
          ownerScope: vault.ownerScope,
          ownerId: vault.ownerId,
          displayName: args.displayName,
          authType: args.authType,
          ...(args.mcpServerUrl !== undefined
            ? { mcpServerUrl: args.mcpServerUrl }
            : {}),
          ...(args.secretName !== undefined ? { secretName: args.secretName } : {}),
          ...(args.tokenEndpoint !== undefined
            ? { tokenEndpoint: args.tokenEndpoint }
            : {}),
          ...(args.clientId !== undefined ? { clientId: args.clientId } : {}),
          ...(args.tokenEndpointAuthType !== undefined
            ? { tokenEndpointAuthType: args.tokenEndpointAuthType }
            : {}),
          networkingType: args.networkingType,
          allowedHosts: args.allowedHosts,
          injectHeader: args.injectHeader,
          injectBody: args.injectBody,
          secretEnc: args.secretEnc,
          keyVersion: args.keyVersion,
          ...(args.expiresAtMs !== undefined ? { expiresAtMs: args.expiresAtMs } : {}),
          status: "active",
          createdMs: args.nowMs,
          updatedMs: args.nowMs,
        })
        .pipe(Effect.orDie);

      yield* writer
        .table("vaults")
        .patch(vault._id, {
          credentialCount: activeCreds.length + 1,
          updatedMs: args.nowMs,
        })
        .pipe(Effect.orDie);

      const created = yield* reader.table("vaultCredentials").get(id).pipe(Effect.orDie);
      return toPublicCredentialMetadata(created);
    }),
);

const listVaultCredentialsMetadataInternal = FunctionImpl.make(
  schema,
  capabilitiesAndVaultsSpec,
  "listVaultCredentialsMetadataInternal",
  ({ vaultId, includeArchived }) =>
    Effect.gen(function* () {
      const reader = yield* DatabaseReader;
      const rows = includeArchived
        ? yield* reader
            .table("vaultCredentials")
            .index("by_vault_status", (q) => q.eq("vaultId", vaultId))
            .collect()
            .pipe(Effect.orDie)
        : yield* reader
            .table("vaultCredentials")
            .index("by_vault_status", (q) =>
              q.eq("vaultId", vaultId).eq("status", "active"),
            )
            .collect()
            .pipe(Effect.orDie);
      return rows.map(toPublicCredentialMetadata);
    }),
);

const getVaultCredentialSecretInternal = FunctionImpl.make(
  schema,
  capabilitiesAndVaultsSpec,
  "getVaultCredentialSecretInternal",
  ({ credentialId }) =>
    Effect.gen(function* () {
      const reader = yield* DatabaseReader;
      const found = yield* reader
        .table("vaultCredentials")
        .index("by_credentialId", (q) => q.eq("credentialId", credentialId))
        .first()
        .pipe(Effect.orDie);
      return Option.getOrNull(found);
    }),
);

const archiveVaultCredentialInternal = FunctionImpl.make(
  schema,
  capabilitiesAndVaultsSpec,
  "archiveVaultCredentialInternal",
  ({ credentialId, nowMs }) =>
    Effect.gen(function* () {
      const reader = yield* DatabaseReader;
      const writer = yield* DatabaseWriter;
      const existing = yield* reader
        .table("vaultCredentials")
        .index("by_credentialId", (q) => q.eq("credentialId", credentialId))
        .first()
        .pipe(Effect.orDie);
      if (Option.isNone(existing)) return null;

      // Purge secret ciphertext on archive per Managed Agents Vault spec
      yield* writer
        .table("vaultCredentials")
        .patch(existing.value._id, {
          secretEnc: "",
          status: "archived",
          archivedMs: nowMs,
          updatedMs: nowMs,
        })
        .pipe(Effect.orDie);

      if (existing.value.status === "active") {
        const vaultOpt = yield* reader
          .table("vaults")
          .index("by_vaultId", (q) => q.eq("vaultId", existing.value.vaultId))
          .first()
          .pipe(Effect.orDie);
        if (Option.isSome(vaultOpt)) {
          yield* writer
            .table("vaults")
            .patch(vaultOpt.value._id, {
              credentialCount: Math.max(0, vaultOpt.value.credentialCount - 1),
              updatedMs: nowMs,
            })
            .pipe(Effect.orDie);
        }
      }

      const archived = yield* reader
        .table("vaultCredentials")
        .get(existing.value._id)
        .pipe(Effect.orDie);
      return toPublicCredentialMetadata(archived);
    }),
);

export default GroupImpl.make(schema, capabilitiesAndVaultsSpec).pipe(
  Layer.provide(upsertCapabilityInternal),
  Layer.provide(listCapabilitiesByOwnerInternal),
  Layer.provide(issueCapabilityGrantInternal),
  Layer.provide(revokeCapabilityGrantInternal),
  Layer.provide(listGrantsByScopePrincipalInternal),
  Layer.provide(upsertDisclosurePolicyInternal),
  Layer.provide(getDisclosurePolicyInternal),
  Layer.provide(upsertVaultInternal),
  Layer.provide(archiveVaultInternal),
  Layer.provide(listVaultsByOwnerInternal),
  Layer.provide(upsertVaultCredentialInternal),
  Layer.provide(listVaultCredentialsMetadataInternal),
  Layer.provide(getVaultCredentialSecretInternal),
  Layer.provide(archiveVaultCredentialInternal),
  GroupImpl.finalize,
);
