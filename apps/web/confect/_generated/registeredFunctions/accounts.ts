import { ConvexFunctionDefinitions, RegisteredConvexFunction, type RegisteredFunctions } from "@confect/server";
import databaseSchema from "../schema";
import groupLayer from "../../accounts.impl";

const forward = <Ctx, Args, Returns>(handler: (ctx: Ctx, args: Args) => Promise<Returns>) => (ctx: Ctx, args: Args) => handler(ctx, args);

const definitions = ConvexFunctionDefinitions.buildForGroup<typeof import("../../accounts.spec")["default"]>(databaseSchema, groupLayer);

export default {
["me"]: RegisteredConvexFunction.register({ ...definitions["me"], handler: forward(definitions["me"].handler) }),
["upsertProfile"]: RegisteredConvexFunction.register({ ...definitions["upsertProfile"], handler: forward(definitions["upsertProfile"].handler) }),
["registerDevice"]: RegisteredConvexFunction.register({ ...definitions["registerDevice"], handler: forward(definitions["registerDevice"].handler) }),
["listDevices"]: RegisteredConvexFunction.register({ ...definitions["listDevices"], handler: forward(definitions["listDevices"].handler) }),
["revokeSession"]: RegisteredConvexFunction.register({ ...definitions["revokeSession"], handler: forward(definitions["revokeSession"].handler) }),
["getBalance"]: RegisteredConvexFunction.register({ ...definitions["getBalance"], handler: forward(definitions["getBalance"].handler) }),
["getCreditStatus"]: RegisteredConvexFunction.register({ ...definitions["getCreditStatus"], handler: forward(definitions["getCreditStatus"].handler) }),
["getReferralStats"]: RegisteredConvexFunction.register({ ...definitions["getReferralStats"], handler: forward(definitions["getReferralStats"].handler) }),
["getCreditStatusInternal"]: RegisteredConvexFunction.register({ ...definitions["getCreditStatusInternal"], handler: forward(definitions["getCreditStatusInternal"].handler) }),
["checkGitHubClaimedInternal"]: RegisteredConvexFunction.register({ ...definitions["checkGitHubClaimedInternal"], handler: forward(definitions["checkGitHubClaimedInternal"].handler) }),
["checkGitHubHeliumClaimedInternal"]: RegisteredConvexFunction.register({ ...definitions["checkGitHubHeliumClaimedInternal"], handler: forward(definitions["checkGitHubHeliumClaimedInternal"].handler) }),
["claimGitHubHeliumCreditsInternal"]: RegisteredConvexFunction.register({ ...definitions["claimGitHubHeliumCreditsInternal"], handler: forward(definitions["claimGitHubHeliumCreditsInternal"].handler) }),
["claimGitHubStarterCreditsInternal"]: RegisteredConvexFunction.register({ ...definitions["claimGitHubStarterCreditsInternal"], handler: forward(definitions["claimGitHubStarterCreditsInternal"].handler) }),
["bumpStarterCreditsTo100Internal"]: RegisteredConvexFunction.register({ ...definitions["bumpStarterCreditsTo100Internal"], handler: forward(definitions["bumpStarterCreditsTo100Internal"].handler) }),
["grantCreditsInternal"]: RegisteredConvexFunction.register({ ...definitions["grantCreditsInternal"], handler: forward(definitions["grantCreditsInternal"].handler) }),
["grantTeamCreditsInternal"]: RegisteredConvexFunction.register({ ...definitions["grantTeamCreditsInternal"], handler: forward(definitions["grantTeamCreditsInternal"].handler) }),
["deductCreditsInternal"]: RegisteredConvexFunction.register({ ...definitions["deductCreditsInternal"], handler: forward(definitions["deductCreditsInternal"].handler) }),
["listCreditLedgerInternal"]: RegisteredConvexFunction.register({ ...definitions["listCreditLedgerInternal"], handler: forward(definitions["listCreditLedgerInternal"].handler) }),
["getUsageSummary"]: RegisteredConvexFunction.register({ ...definitions["getUsageSummary"], handler: forward(definitions["getUsageSummary"].handler) }),
["getNetworkUsageSummary"]: RegisteredConvexFunction.register({ ...definitions["getNetworkUsageSummary"], handler: forward(definitions["getNetworkUsageSummary"].handler) }),
["getUsageSummaryInternal"]: RegisteredConvexFunction.register({ ...definitions["getUsageSummaryInternal"], handler: forward(definitions["getUsageSummaryInternal"].handler) }),
["getNetworkUsageSummaryInternal"]: RegisteredConvexFunction.register({ ...definitions["getNetworkUsageSummaryInternal"], handler: forward(definitions["getNetworkUsageSummaryInternal"].handler) }),
["checkSessionRevoked"]: RegisteredConvexFunction.register({ ...definitions["checkSessionRevoked"], handler: forward(definitions["checkSessionRevoked"].handler) }),
["revokeSessionInternal"]: RegisteredConvexFunction.register({ ...definitions["revokeSessionInternal"], handler: forward(definitions["revokeSessionInternal"].handler) }),
["upsertBalanceInternal"]: RegisteredConvexFunction.register({ ...definitions["upsertBalanceInternal"], handler: forward(definitions["upsertBalanceInternal"].handler) }),
["upsertReferralStatsInternal"]: RegisteredConvexFunction.register({ ...definitions["upsertReferralStatsInternal"], handler: forward(definitions["upsertReferralStatsInternal"].handler) }),
["getAccountProfileInternal"]: RegisteredConvexFunction.register({ ...definitions["getAccountProfileInternal"], handler: forward(definitions["getAccountProfileInternal"].handler) }),
["updateAccountBillingAndPrivacyInternal"]: RegisteredConvexFunction.register({ ...definitions["updateAccountBillingAndPrivacyInternal"], handler: forward(definitions["updateAccountBillingAndPrivacyInternal"].handler) }),
["listCreditGrantsInternal"]: RegisteredConvexFunction.register({ ...definitions["listCreditGrantsInternal"], handler: forward(definitions["listCreditGrantsInternal"].handler) }),
} as RegisteredFunctions.RegisteredFunctionsForGroupSpec<typeof import("../../accounts.spec")["default"]>;
