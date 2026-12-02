import { ConvexFunctionDefinitions, RegisteredConvexFunction, type RegisteredFunctions } from "@confect/server";
import databaseSchema from "../schema";
import groupLayer from "../../projectWorkspace.impl";

const forward = <Ctx, Args, Returns>(handler: (ctx: Ctx, args: Args) => Promise<Returns>) => (ctx: Ctx, args: Args) => handler(ctx, args);

const definitions = ConvexFunctionDefinitions.buildForGroup<typeof import("../../projectWorkspace.spec")["default"]>(databaseSchema, groupLayer);

export default {
["getWorkspace"]: RegisteredConvexFunction.register({ ...definitions["getWorkspace"], handler: forward(definitions["getWorkspace"].handler) }),
["ensureCoordinator"]: RegisteredConvexFunction.register({ ...definitions["ensureCoordinator"], handler: forward(definitions["ensureCoordinator"].handler) }),
["spawnThread"]: RegisteredConvexFunction.register({ ...definitions["spawnThread"], handler: forward(definitions["spawnThread"].handler) }),
["updateThreadState"]: RegisteredConvexFunction.register({ ...definitions["updateThreadState"], handler: forward(definitions["updateThreadState"].handler) }),
["upsertPullRequest"]: RegisteredConvexFunction.register({ ...definitions["upsertPullRequest"], handler: forward(definitions["upsertPullRequest"].handler) }),
["updatePullRequest"]: RegisteredConvexFunction.register({ ...definitions["updatePullRequest"], handler: forward(definitions["updatePullRequest"].handler) }),
["upsertLibraryItem"]: RegisteredConvexFunction.register({ ...definitions["upsertLibraryItem"], handler: forward(definitions["upsertLibraryItem"].handler) }),
["addLibraryComment"]: RegisteredConvexFunction.register({ ...definitions["addLibraryComment"], handler: forward(definitions["addLibraryComment"].handler) }),
["removeLibraryItem"]: RegisteredConvexFunction.register({ ...definitions["removeLibraryItem"], handler: forward(definitions["removeLibraryItem"].handler) }),
["upsertRoutine"]: RegisteredConvexFunction.register({ ...definitions["upsertRoutine"], handler: forward(definitions["upsertRoutine"].handler) }),
["listRoutineRuns"]: RegisteredConvexFunction.register({ ...definitions["listRoutineRuns"], handler: forward(definitions["listRoutineRuns"].handler) }),
["toggleRoutine"]: RegisteredConvexFunction.register({ ...definitions["toggleRoutine"], handler: forward(definitions["toggleRoutine"].handler) }),
["removeRoutine"]: RegisteredConvexFunction.register({ ...definitions["removeRoutine"], handler: forward(definitions["removeRoutine"].handler) }),
["toggleConnector"]: RegisteredConvexFunction.register({ ...definitions["toggleConnector"], handler: forward(definitions["toggleConnector"].handler) }),
["updateMemory"]: RegisteredConvexFunction.register({ ...definitions["updateMemory"], handler: forward(definitions["updateMemory"].handler) }),
["getWorkspaceInternal"]: RegisteredConvexFunction.register({ ...definitions["getWorkspaceInternal"], handler: forward(definitions["getWorkspaceInternal"].handler) }),
["ensureCoordinatorInternal"]: RegisteredConvexFunction.register({ ...definitions["ensureCoordinatorInternal"], handler: forward(definitions["ensureCoordinatorInternal"].handler) }),
["spawnThreadInternal"]: RegisteredConvexFunction.register({ ...definitions["spawnThreadInternal"], handler: forward(definitions["spawnThreadInternal"].handler) }),
["updateThreadStateInternal"]: RegisteredConvexFunction.register({ ...definitions["updateThreadStateInternal"], handler: forward(definitions["updateThreadStateInternal"].handler) }),
["upsertPullRequestInternal"]: RegisteredConvexFunction.register({ ...definitions["upsertPullRequestInternal"], handler: forward(definitions["upsertPullRequestInternal"].handler) }),
["updatePullRequestInternal"]: RegisteredConvexFunction.register({ ...definitions["updatePullRequestInternal"], handler: forward(definitions["updatePullRequestInternal"].handler) }),
["upsertLibraryItemInternal"]: RegisteredConvexFunction.register({ ...definitions["upsertLibraryItemInternal"], handler: forward(definitions["upsertLibraryItemInternal"].handler) }),
["addLibraryCommentInternal"]: RegisteredConvexFunction.register({ ...definitions["addLibraryCommentInternal"], handler: forward(definitions["addLibraryCommentInternal"].handler) }),
["removeLibraryItemInternal"]: RegisteredConvexFunction.register({ ...definitions["removeLibraryItemInternal"], handler: forward(definitions["removeLibraryItemInternal"].handler) }),
["upsertRoutineInternal"]: RegisteredConvexFunction.register({ ...definitions["upsertRoutineInternal"], handler: forward(definitions["upsertRoutineInternal"].handler) }),
["listRoutineRunsInternal"]: RegisteredConvexFunction.register({ ...definitions["listRoutineRunsInternal"], handler: forward(definitions["listRoutineRunsInternal"].handler) }),
["toggleRoutineInternal"]: RegisteredConvexFunction.register({ ...definitions["toggleRoutineInternal"], handler: forward(definitions["toggleRoutineInternal"].handler) }),
["removeRoutineInternal"]: RegisteredConvexFunction.register({ ...definitions["removeRoutineInternal"], handler: forward(definitions["removeRoutineInternal"].handler) }),
["recordRoutineRunInternal"]: RegisteredConvexFunction.register({ ...definitions["recordRoutineRunInternal"], handler: forward(definitions["recordRoutineRunInternal"].handler) }),
["toggleConnectorInternal"]: RegisteredConvexFunction.register({ ...definitions["toggleConnectorInternal"], handler: forward(definitions["toggleConnectorInternal"].handler) }),
["updateMemoryInternal"]: RegisteredConvexFunction.register({ ...definitions["updateMemoryInternal"], handler: forward(definitions["updateMemoryInternal"].handler) }),
["claimDueRoutinesInternal"]: RegisteredConvexFunction.register({ ...definitions["claimDueRoutinesInternal"], handler: forward(definitions["claimDueRoutinesInternal"].handler) }),
["reapExpiredRoutineLeasesInternal"]: RegisteredConvexFunction.register({ ...definitions["reapExpiredRoutineLeasesInternal"], handler: forward(definitions["reapExpiredRoutineLeasesInternal"].handler) }),
["dispatchDueRoutinesInternal"]: RegisteredConvexFunction.register({ ...definitions["dispatchDueRoutinesInternal"], handler: forward(definitions["dispatchDueRoutinesInternal"].handler) }),
["beginRoutineRunAttemptInternal"]: RegisteredConvexFunction.register({ ...definitions["beginRoutineRunAttemptInternal"], handler: forward(definitions["beginRoutineRunAttemptInternal"].handler) }),
["recordRoutineRunAttemptErrorInternal"]: RegisteredConvexFunction.register({ ...definitions["recordRoutineRunAttemptErrorInternal"], handler: forward(definitions["recordRoutineRunAttemptErrorInternal"].handler) }),
["executeRoutineRunInternal"]: RegisteredConvexFunction.register({ ...definitions["executeRoutineRunInternal"], handler: forward(definitions["executeRoutineRunInternal"].handler) }),
["onRoutineWorkCompleteInternal"]: RegisteredConvexFunction.register({ ...definitions["onRoutineWorkCompleteInternal"], handler: forward(definitions["onRoutineWorkCompleteInternal"].handler) }),
["generateLibraryUploadUrlInternal"]: RegisteredConvexFunction.register({ ...definitions["generateLibraryUploadUrlInternal"], handler: forward(definitions["generateLibraryUploadUrlInternal"].handler) }),
["getLibraryBlobUrlInternal"]: RegisteredConvexFunction.register({ ...definitions["getLibraryBlobUrlInternal"], handler: forward(definitions["getLibraryBlobUrlInternal"].handler) }),
["findPullRequestsByRepoInternal"]: RegisteredConvexFunction.register({ ...definitions["findPullRequestsByRepoInternal"], handler: forward(definitions["findPullRequestsByRepoInternal"].handler) }),
["listMergeQueueCandidateProjectsInternal"]: RegisteredConvexFunction.register({ ...definitions["listMergeQueueCandidateProjectsInternal"], handler: forward(definitions["listMergeQueueCandidateProjectsInternal"].handler) }),
["dispatchMergeQueueTickInternal"]: RegisteredConvexFunction.register({ ...definitions["dispatchMergeQueueTickInternal"], handler: forward(definitions["dispatchMergeQueueTickInternal"].handler) }),
} as RegisteredFunctions.RegisteredFunctionsForGroupSpec<typeof import("../../projectWorkspace.spec")["default"]>;
