import { ConvexFunctionDefinitions, RegisteredConvexFunction, type RegisteredFunctions } from "@confect/server";
import databaseSchema from "../schema";
import groupLayer from "../../capabilitiesAndVaults.impl";

const forward = <Ctx, Args, Returns>(handler: (ctx: Ctx, args: Args) => Promise<Returns>) => (ctx: Ctx, args: Args) => handler(ctx, args);

const definitions = ConvexFunctionDefinitions.buildForGroup<typeof import("../../capabilitiesAndVaults.spec")["default"]>(databaseSchema, groupLayer);

export default {
["upsertCapabilityInternal"]: RegisteredConvexFunction.register({ ...definitions["upsertCapabilityInternal"], handler: forward(definitions["upsertCapabilityInternal"].handler) }),
["listCapabilitiesByOwnerInternal"]: RegisteredConvexFunction.register({ ...definitions["listCapabilitiesByOwnerInternal"], handler: forward(definitions["listCapabilitiesByOwnerInternal"].handler) }),
["issueCapabilityGrantInternal"]: RegisteredConvexFunction.register({ ...definitions["issueCapabilityGrantInternal"], handler: forward(definitions["issueCapabilityGrantInternal"].handler) }),
["revokeCapabilityGrantInternal"]: RegisteredConvexFunction.register({ ...definitions["revokeCapabilityGrantInternal"], handler: forward(definitions["revokeCapabilityGrantInternal"].handler) }),
["listGrantsByScopePrincipalInternal"]: RegisteredConvexFunction.register({ ...definitions["listGrantsByScopePrincipalInternal"], handler: forward(definitions["listGrantsByScopePrincipalInternal"].handler) }),
["upsertDisclosurePolicyInternal"]: RegisteredConvexFunction.register({ ...definitions["upsertDisclosurePolicyInternal"], handler: forward(definitions["upsertDisclosurePolicyInternal"].handler) }),
["getDisclosurePolicyInternal"]: RegisteredConvexFunction.register({ ...definitions["getDisclosurePolicyInternal"], handler: forward(definitions["getDisclosurePolicyInternal"].handler) }),
["upsertVaultInternal"]: RegisteredConvexFunction.register({ ...definitions["upsertVaultInternal"], handler: forward(definitions["upsertVaultInternal"].handler) }),
["archiveVaultInternal"]: RegisteredConvexFunction.register({ ...definitions["archiveVaultInternal"], handler: forward(definitions["archiveVaultInternal"].handler) }),
["listVaultsByOwnerInternal"]: RegisteredConvexFunction.register({ ...definitions["listVaultsByOwnerInternal"], handler: forward(definitions["listVaultsByOwnerInternal"].handler) }),
["upsertVaultCredentialInternal"]: RegisteredConvexFunction.register({ ...definitions["upsertVaultCredentialInternal"], handler: forward(definitions["upsertVaultCredentialInternal"].handler) }),
["listVaultCredentialsMetadataInternal"]: RegisteredConvexFunction.register({ ...definitions["listVaultCredentialsMetadataInternal"], handler: forward(definitions["listVaultCredentialsMetadataInternal"].handler) }),
["getVaultCredentialSecretInternal"]: RegisteredConvexFunction.register({ ...definitions["getVaultCredentialSecretInternal"], handler: forward(definitions["getVaultCredentialSecretInternal"].handler) }),
["archiveVaultCredentialInternal"]: RegisteredConvexFunction.register({ ...definitions["archiveVaultCredentialInternal"], handler: forward(definitions["archiveVaultCredentialInternal"].handler) }),
} as RegisteredFunctions.RegisteredFunctionsForGroupSpec<typeof import("../../capabilitiesAndVaults.spec")["default"]>;
