import { Ref } from "@confect/core";
import { FunctionImpl, GroupImpl } from "@confect/server";
import {
  NonRetryableError,
  type OnCompleteArgs,
  type WorkId,
  Workpool,
} from "@convex-dev/workpool";
import type { FunctionReference } from "convex/server";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import { components } from "./_generated/components";
import refs from "./_generated/refs";
import schema from "./_generated/schema";
import {
  DatabaseReader,
  DatabaseWriter,
  MutationCtx,
  MutationRunner,
  QueryRunner,
  Storage,
} from "./_generated/services";
import RequireAccount from "./middleware/RequireAccount.impl";
import { CurrentAccount } from "./middleware/RequireAccount.spec";
import projectWorkspaceSpec, {
  type ClaimedDueRoutine,
  InvalidWorkspaceActionError,
  type RoutineExecutionOutcome,
  type RoutineWorkCompleteContext,
} from "./projectWorkspace.spec";
import {
  ProjectAccessDeniedError,
  ProjectNotFoundError,
} from "./projects.spec";
import { filterVisibleProjectConversations, findAccessibleConversationDoc } from "./shared/conversationAccess";
import {
  computeNextCronRunMs,
  inferCronFromScheduleLabel,
} from "./shared/cron";
import { scheduleNotificationTransition } from "./shared/notificationTrigger";
import {
  canWriteTeamRole,
  DEFAULT_ROUTINE_MAX_RETRIES,
  DEFAULT_ROUTINE_MISFIRE_WINDOW_MS,
  DEFAULT_ROUTINE_OVERLAP_POLICY,
  MAX_ROUTINE_MAX_RETRIES,
  MAX_ROUTINE_MISFIRE_WINDOW_MS,
  PROJECT_OVERVIEW_CONVERSATION_SCAN_LIMIT,
  PROJECT_OVERVIEW_MAX_ACTIVITY,
  PROJECT_OVERVIEW_MAX_CONNECTORS,
  PROJECT_OVERVIEW_MAX_LIBRARY_ITEMS,
  PROJECT_OVERVIEW_MAX_PULL_REQUESTS,
  PROJECT_OVERVIEW_MAX_ROUTINES,
  PROJECT_OVERVIEW_MAX_THREADS,
  PROJECT_OVERVIEW_TURN_SCAN_LIMIT,
  ROUTINE_EXECUTION_LEASE_MS,
  ROUTINE_RETRY_INITIAL_BACKOFF_MS,
  slugifyName,
  type EffortLevel,
  type LibraryItemKind,
  type ProjectActivityAction,
  type ProviderCapabilities,
  type ProviderHarness,
  type PullRequestStatus,
  type RoutineOverlapPolicy,
  type RoutineRunState,
  type ThreadExecutionTarget,
  type ThreadTriageState,
} from "./shared/schemas";

const getTeamMembership = (accountId: string, teamId: string) =>
  Effect.gen(function* () {
    const reader = yield* DatabaseReader;
    return yield* reader
      .table("teamMembers")
      .index("by_team_account", (q) =>
        q.eq("teamId", teamId).eq("accountId", accountId),
      )
      .first()
      .pipe(Effect.orDie);
  });

const findProjectAccessible = (accountId: string, projectId: string) =>
  Effect.gen(function* () {
    const reader = yield* DatabaseReader;
    const byId = yield* reader
      .table("projects")
      .index("by_projectId", (q) => q.eq("projectId", projectId))
      .first()
      .pipe(Effect.orDie);

    if (Option.isNone(byId)) return { doc: null, role: null } as const;
    const doc = byId.value;
    if (doc.teamId !== undefined && doc.teamId.length > 0) {
      const m = yield* getTeamMembership(accountId, doc.teamId);
      if (Option.isNone(m)) return { doc: null, role: null } as const;
      return { doc, role: m.value.role } as const;
    }
    if (doc.accountId !== accountId) {
      return { doc: null, role: null } as const;
    }
    return { doc, role: "owner" as const } as const;
  });

const requireProjectWrite = (accountId: string, projectId: string) =>
  Effect.gen(function* () {
    const found = yield* findProjectAccessible(accountId, projectId);
    if (found.doc === null) {
      return yield* ProjectNotFoundError.make({ projectId });
    }
    if (found.role === null || !canWriteTeamRole(found.role)) {
      return yield* ProjectAccessDeniedError.make({
        reason: "Not authorized to modify this project workspace.",
      });
    }
    return found.doc;
  });

const recordActivity = (params: {
  readonly projectId: string;
  readonly teamId?: string | undefined;
  readonly actorAccountId: string;
  readonly action: ProjectActivityAction;
  readonly summary: string;
  readonly createdMs: number;
}) =>
  Effect.gen(function* () {
    const writer = yield* DatabaseWriter;
    yield* writer
      .table("projectActivity")
      .insert({
        projectId: params.projectId,
        ...(params.teamId !== undefined ? { teamId: params.teamId } : {}),
        actorAccountId: params.actorAccountId,
        action: params.action,
        summary: params.summary,
        createdMs: params.createdMs,
      })
      .pipe(Effect.orDie);
  });

const defaultCoordinatorId = (projectId: string): string =>
  `coord_${projectId}`;

const ensureCoordinatorForAccount = (accountId: string, projectId: string) =>
  Effect.gen(function* () {
    const project = yield* requireProjectWrite(accountId, projectId);
    const reader = yield* DatabaseReader;
    const writer = yield* DatabaseWriter;
    let coordId =
      project.coordinatorConversationId &&
      project.coordinatorConversationId.trim().length > 0
        ? project.coordinatorConversationId.trim()
        : globalThis.crypto.randomUUID();

    const existingConvs = yield* reader
      .table("conversations")
      .index("by_externalId", (q) => q.eq("externalId", coordId))
      .take(64)
      .pipe(Effect.orDie);

    const matchingProjectConv = existingConvs.find(
      (doc) => doc.deleting !== true && doc.projectId === project.projectId,
    );
    const hasForeignCollision =
      matchingProjectConv === undefined &&
      existingConvs.some((doc) => doc.deleting !== true);
    if (hasForeignCollision) {
      // Never reuse or hijack a conversation externalId belonging to another tenant/project.
      coordId = globalThis.crypto.randomUUID();
    }

    const now = Date.now();
    if (matchingProjectConv === undefined) {
      yield* writer
        .table("conversations")
        .insert({
          accountId,
          externalId: coordId,
          ...(project.teamId !== undefined && project.teamId.length > 0
            ? { teamId: project.teamId }
            : {}),
          projectId: project.projectId,
          threadRole: "project_coordinator",
          title: project.name,
          pinned: false,
          archived: false,
          revision: 1,
          sourceDevice: "web",
          workspace: "",
          lastEventSeq: 0,
          createdMs: now,
          updatedMs: now,
        })
        .pipe(Effect.orDie);
    }

    if (project.coordinatorConversationId !== coordId) {
      yield* writer
        .table("projects")
        .patch(project._id, {
          coordinatorConversationId: coordId,
          updatedMs: now,
        })
        .pipe(Effect.orDie);
    }

    return coordId;
  });

const getWorkspaceForAccount = (accountId: string, projectId: string) =>
  Effect.gen(function* () {
    const reader = yield* DatabaseReader;
    const found = yield* findProjectAccessible(accountId, projectId);
    if (found.doc === null) return null;
    const project = found.doc;
    const coordId =
      project.coordinatorConversationId &&
      project.coordinatorConversationId.trim().length > 0
        ? project.coordinatorConversationId.trim()
        : defaultCoordinatorId(project.projectId);

    const [
      allConvs,
      pullRequests,
      libraryItems,
      routines,
      connectors,
      activity,
    ] = yield* Effect.all([
      reader
        .table("conversations")
        .index("by_project", (q) => q.eq("projectId", projectId), "desc")
        .take(PROJECT_OVERVIEW_CONVERSATION_SCAN_LIMIT)
        .pipe(Effect.orDie),
      reader
        .table("projectPullRequests")
        .index("by_project", (q) => q.eq("projectId", projectId), "desc")
        .take(PROJECT_OVERVIEW_MAX_PULL_REQUESTS)
        .pipe(Effect.orDie),
      reader
        .table("projectLibraryItems")
        .index("by_project", (q) => q.eq("projectId", projectId), "desc")
        .take(PROJECT_OVERVIEW_MAX_LIBRARY_ITEMS)
        .pipe(Effect.orDie),
      reader
        .table("projectRoutines")
        .index("by_project", (q) => q.eq("projectId", projectId), "desc")
        .take(PROJECT_OVERVIEW_MAX_ROUTINES)
        .pipe(Effect.orDie),
      reader
        .table("projectConnectors")
        .index("by_project", (q) => q.eq("projectId", projectId), "desc")
        .take(PROJECT_OVERVIEW_MAX_CONNECTORS)
        .pipe(Effect.orDie),
      reader
        .table("projectActivity")
        .index("by_project", (q) => q.eq("projectId", projectId), "desc")
        .take(PROJECT_OVERVIEW_MAX_ACTIVITY)
        .pipe(Effect.orDie),
    ]);

    const liveConvs = filterVisibleProjectConversations(allConvs, accountId, found.role, project.teamId);
    const threads = liveConvs
      .filter(
        (c) =>
          c.externalId !== coordId &&
          c.threadRole !== "project_coordinator" &&
          (c.lastEventSeq > 0 ||
            (c.threadRole === "project_thread" && c.title.trim().length > 0)),
      )
      .slice(0, PROJECT_OVERVIEW_MAX_THREADS);

    let totalTurns = 0;
    for (const c of liveConvs.slice(0, 32)) {
      const convTurns = yield* reader
        .table("turns")
        .index("by_conv_ordinal", (q) =>
          q.eq("accountId", c.accountId).eq("conversationId", c.externalId),
        )
        .take(PROJECT_OVERVIEW_TURN_SCAN_LIMIT)
        .pipe(Effect.orDie);
      totalTurns += convTurns.length;
    }

    return {
      project,
      coordinatorConversationId: coordId,
      threads,
      pullRequests,
      libraryItems,
      routines,
      connectors,
      activity,
      totalTurns,
    };
  });

const spawnThreadForAccount = (params: {
  readonly accountId: string;
  readonly projectId: string;
  readonly externalId?: string | undefined;
  readonly title: string;
  readonly branchName?: string | undefined;
  readonly executionTarget?: ThreadExecutionTarget | undefined;
  readonly desktopHostId?: string | undefined;
  readonly triageState?: ThreadTriageState | undefined;
  readonly triageSummary?: string | undefined;
  readonly blockedQuestion?: string | undefined;
  readonly progressDone?: number | undefined;
  readonly progressTotal?: number | undefined;
  readonly threadModel?: string | undefined;
  readonly threadEffort?: EffortLevel | undefined;
  readonly providerAccountId?: string | undefined;
  readonly harness?: ProviderHarness | undefined;
  readonly providerCapabilities?: ProviderCapabilities | undefined;
}) =>
  Effect.gen(function* () {
    const project = yield* requireProjectWrite(
      params.accountId,
      params.projectId,
    );
    const title = params.title.trim();
    if (title.length === 0 || title.length > 160) {
      return yield* InvalidWorkspaceActionError.make({
        reason: "Thread title must be between 1 and 160 characters.",
      });
    }

    const reader = yield* DatabaseReader;
    const writer = yield* DatabaseWriter;
    const coordId = yield* ensureCoordinatorForAccount(
      params.accountId,
      params.projectId,
    );
    const now = Date.now();
    const externalId =
      params.externalId && params.externalId.trim().length > 0
        ? params.externalId.trim()
        : globalThis.crypto.randomUUID();

    const existingCandidates = yield* reader
      .table("conversations")
      .index("by_externalId", (q) => q.eq("externalId", externalId))
      .take(64)
      .pipe(Effect.orDie);

    const activeExistingCandidates = existingCandidates.filter(
      (doc) => doc.deleting !== true,
    );
    let existingDoc: (typeof existingCandidates)[number] | null = null;
    if (activeExistingCandidates.length > 0) {
      // Strict cross-tenant protection: never allow createThread to attach or hijack
      // an externalId owned by another account, team, or different project.
      const accessible = yield* findAccessibleConversationDoc(
        params.accountId,
        externalId,
        true,
      );
      if (accessible === null) {
        return yield* ProjectAccessDeniedError.make({
          reason: "Conversation belongs to a different account or team.",
        });
      }
      if (
        accessible.projectId !== undefined &&
        accessible.projectId.length > 0 &&
        accessible.projectId !== project.projectId
      ) {
        return yield* ProjectAccessDeniedError.make({
          reason: "Conversation already belongs to a different project.",
        });
      }
      existingDoc = accessible;
    }

    const branchName =
      params.branchName && params.branchName.trim().length > 0
        ? params.branchName.trim()
        : `oa/${slugifyName(title, "task")}`;
    const executionTarget: ThreadExecutionTarget =
      params.executionTarget ??
      (project.defaultExecutionTarget === "desktop" ? "desktop" : "cloud");
    const triageState: ThreadTriageState = params.triageState ?? "working";
    const resolvedProviderAccountId =
      params.providerAccountId && params.providerAccountId.trim().length > 0
        ? params.providerAccountId.trim()
        : project.threadProviderAccountId && project.threadProviderAccountId.trim().length > 0
          ? project.threadProviderAccountId.trim()
          : undefined;
    const resolvedHarness: ProviderHarness | undefined =
      params.harness ??
      (project.threadHarness !== undefined && project.threadHarness !== "auto"
        ? project.threadHarness
        : undefined);

    if (existingDoc !== null) {
      yield* writer
        .table("conversations")
        .patch(existingDoc._id, {
          projectId: project.projectId,
          ...(project.teamId !== undefined && project.teamId.length > 0
            ? { teamId: project.teamId }
            : {}),
          threadRole: "project_thread",
          parentCoordinatorId: coordId,
          title,
          branchName,
          executionTarget,
          ...(params.desktopHostId !== undefined
            ? { desktopHostId: params.desktopHostId }
            : {}),
          triageState,
          ...(params.triageSummary !== undefined
            ? { triageSummary: params.triageSummary }
            : {}),
          ...(params.blockedQuestion !== undefined
            ? { blockedQuestion: params.blockedQuestion }
            : {}),
          ...(params.progressDone !== undefined
            ? { progressDone: params.progressDone }
            : {}),
          ...(params.progressTotal !== undefined
            ? { progressTotal: params.progressTotal }
            : {}),
          ...(params.threadModel !== undefined
            ? { threadModel: params.threadModel }
            : {}),
          ...(params.threadEffort !== undefined
            ? { threadEffort: params.threadEffort }
            : {}),
          ...(resolvedProviderAccountId !== undefined
            ? { providerAccountId: resolvedProviderAccountId }
            : {}),
          ...(resolvedHarness !== undefined ? { harness: resolvedHarness } : {}),
          ...(params.providerCapabilities !== undefined
            ? { providerCapabilities: params.providerCapabilities }
            : {}),
          unread: false,
          updatedMs: now,
        })
        .pipe(Effect.orDie);

      return yield* reader
        .table("conversations")
        .get(existingDoc._id)
        .pipe(Effect.orDie);
    }

    const id = yield* writer
      .table("conversations")
      .insert({
        accountId: params.accountId,
        externalId,
        ...(project.teamId !== undefined && project.teamId.length > 0
          ? { teamId: project.teamId }
          : {}),
        projectId: project.projectId,
        threadRole: "project_thread",
        parentCoordinatorId: coordId,
        branchName,
        executionTarget,
        ...(params.desktopHostId !== undefined
          ? { desktopHostId: params.desktopHostId }
          : {}),
        triageState,
        triageSummary: params.triageSummary ?? "Starting thread",
        ...(params.blockedQuestion !== undefined
          ? { blockedQuestion: params.blockedQuestion }
          : {}),
        progressDone: params.progressDone ?? 0,
        progressTotal: params.progressTotal ?? 0,
        ...(params.threadModel !== undefined
          ? { threadModel: params.threadModel }
          : project.threadModel !== undefined
            ? { threadModel: project.threadModel }
            : {}),
        threadEffort: params.threadEffort ?? project.threadEffort ?? "medium",
        ...(resolvedProviderAccountId !== undefined
          ? { providerAccountId: resolvedProviderAccountId }
          : {}),
        ...(resolvedHarness !== undefined ? { harness: resolvedHarness } : {}),
        ...(params.providerCapabilities !== undefined
          ? { providerCapabilities: params.providerCapabilities }
          : {}),
        unread: false,
        title,
        pinned: false,
        archived: false,
        revision: 1,
        sourceDevice: "web",
        workspace: "",
        lastEventSeq: 0,
        createdMs: now,
        updatedMs: now,
      })
      .pipe(Effect.orDie);

    yield* recordActivity({
      projectId: project.projectId,
      teamId: project.teamId,
      actorAccountId: params.accountId,
      action: "thread_spawned",
      summary: `Spawned thread "${title}" on ${branchName}`,
      createdMs: now,
    });

    return yield* reader.table("conversations").get(id).pipe(Effect.orDie);
  });

const updateThreadStateForAccount = (params: {
  readonly accountId: string;
  readonly projectId: string;
  readonly conversationId: string;
  readonly title?: string | undefined;
  readonly branchName?: string | undefined;
  readonly executionTarget?: ThreadExecutionTarget | undefined;
  readonly desktopHostId?: string | null | undefined;
  readonly triageState?: ThreadTriageState | undefined;
  readonly triageSummary?: string | undefined;
  readonly blockedQuestion?: string | null | undefined;
  readonly progressDone?: number | undefined;
  readonly progressTotal?: number | undefined;
  readonly threadModel?: string | undefined;
  readonly threadEffort?: EffortLevel | undefined;
  readonly providerAccountId?: string | null | undefined;
  readonly harness?: ProviderHarness | undefined;
  readonly providerCapabilities?: ProviderCapabilities | undefined;
  readonly unread?: boolean | undefined;
  readonly snoozedUntilMs?: number | null | undefined;
  readonly settledAtMs?: number | null | undefined;
}) =>
  Effect.gen(function* () {
    const project = yield* requireProjectWrite(
      params.accountId,
      params.projectId,
    );
    const reader = yield* DatabaseReader;
    const writer = yield* DatabaseWriter;
    const foundCandidates = yield* reader
      .table("conversations")
      .index("by_externalId", (q) => q.eq("externalId", params.conversationId))
      .take(64)
      .pipe(Effect.orDie);
    const activeCandidates = foundCandidates.filter((doc) => doc.deleting !== true);
    if (activeCandidates.length === 0) return null;
    const prev = activeCandidates.find((doc) => doc.projectId === project.projectId);
    if (prev === undefined) {
      return yield* ProjectAccessDeniedError.make({
        reason: "Thread does not belong to this project.",
      });
    }
    const now = Date.now();
    const patchedTitle =
      params.title !== undefined && params.title.trim().length > 0
        ? params.title.trim().slice(0, 160)
        : undefined;

    yield* writer
      .table("conversations")
      .patch(prev._id, {
        updatedMs: now,
        ...(patchedTitle !== undefined ? { title: patchedTitle } : {}),
        ...(params.branchName !== undefined && params.branchName.trim().length > 0
          ? { branchName: params.branchName.trim().slice(0, 120) }
          : {}),
        ...(params.executionTarget !== undefined
          ? { executionTarget: params.executionTarget }
          : {}),
        ...(params.desktopHostId !== undefined
          ? {
              desktopHostId:
                params.desktopHostId === null || params.desktopHostId.trim().length === 0
                  ? undefined
                  : params.desktopHostId.trim(),
            }
          : {}),
        ...(params.triageState !== undefined ? { triageState: params.triageState } : {}),
        ...(params.triageSummary !== undefined
          ? { triageSummary: params.triageSummary.slice(0, 400) }
          : {}),
        ...(params.blockedQuestion !== undefined
          ? {
              blockedQuestion:
                params.blockedQuestion === null
                  ? undefined
                  : params.blockedQuestion.slice(0, 500),
            }
          : {}),
        ...(params.progressDone !== undefined
          ? { progressDone: Math.max(0, Math.floor(params.progressDone)) }
          : {}),
        ...(params.progressTotal !== undefined
          ? { progressTotal: Math.max(0, Math.floor(params.progressTotal)) }
          : {}),
        ...(params.threadModel !== undefined && params.threadModel.trim().length > 0
          ? { threadModel: params.threadModel.trim() }
          : {}),
        ...(params.threadEffort !== undefined ? { threadEffort: params.threadEffort } : {}),
        ...(params.providerAccountId !== undefined
          ? {
              providerAccountId:
                params.providerAccountId === null ||
                params.providerAccountId.trim().length === 0
                  ? undefined
                  : params.providerAccountId.trim(),
            }
          : {}),
        ...(params.harness !== undefined ? { harness: params.harness } : {}),
        ...(params.providerCapabilities !== undefined
          ? { providerCapabilities: params.providerCapabilities }
          : {}),
        ...(params.unread !== undefined ? { unread: params.unread } : {}),
        ...(params.snoozedUntilMs !== undefined
          ? {
              snoozedUntilMs:
                params.snoozedUntilMs === null ? undefined : params.snoozedUntilMs,
            }
          : {}),
        ...(params.settledAtMs !== undefined
          ? { settledAtMs: params.settledAtMs === null ? undefined : params.settledAtMs }
          : {}),
      })
      .pipe(Effect.orDie);

    const nextTriage = params.triageState ?? prev.triageState;
    const nextTitle = patchedTitle ?? (prev.title || "Project thread");
    const nextQuestion =
      params.blockedQuestion !== undefined
        ? params.blockedQuestion ?? undefined
        : prev.blockedQuestion;
    const nextSummary =
      params.triageSummary !== undefined
        ? params.triageSummary
        : prev.triageSummary;
    const nextSnoozedUntilMs =
      params.snoozedUntilMs !== undefined
        ? params.snoozedUntilMs ?? undefined
        : prev.snoozedUntilMs;

    const triageChanged =
      params.triageState !== undefined &&
      params.triageState !== prev.triageState;
    const questionChanged =
      nextTriage === "waiting_on_user" &&
      params.blockedQuestion !== undefined &&
      params.blockedQuestion !== null &&
      params.blockedQuestion !== prev.blockedQuestion;

    if (
      (triageChanged || questionChanged) &&
      nextTriage === "waiting_on_user"
    ) {
      yield* scheduleNotificationTransition({
        accountId: prev.accountId,
        conversationId: prev.externalId,
        projectId: project.projectId,
        threadTitle: nextTitle,
        projectTitle: project.name,
        triggerKind: "waiting_on_user",
        detail: nextQuestion ?? nextSummary ?? "Needs your input",
        ...(nextSnoozedUntilMs !== undefined
          ? { snoozedUntilMs: nextSnoozedUntilMs }
          : {}),
        nowMs: now,
      });
    } else if (triageChanged && nextTriage === "ready_for_review") {
      yield* scheduleNotificationTransition({
        accountId: prev.accountId,
        conversationId: prev.externalId,
        projectId: project.projectId,
        threadTitle: nextTitle,
        projectTitle: project.name,
        triggerKind: "ready_for_review",
        detail: nextSummary ?? "Ready for review",
        ...(nextSnoozedUntilMs !== undefined
          ? { snoozedUntilMs: nextSnoozedUntilMs }
          : {}),
        nowMs: now,
      });
    } else if (triageChanged && nextTriage === "resolved") {
      yield* scheduleNotificationTransition({
        accountId: prev.accountId,
        conversationId: prev.externalId,
        projectId: project.projectId,
        threadTitle: nextTitle,
        projectTitle: project.name,
        triggerKind: "resolved",
        nowMs: now,
      });
    } else if (triageChanged && nextTriage === "working") {
      yield* scheduleNotificationTransition({
        accountId: prev.accountId,
        conversationId: prev.externalId,
        projectId: project.projectId,
        threadTitle: nextTitle,
        projectTitle: project.name,
        triggerKind: "turn_started",
        detail: nextSummary ?? "Working",
        nowMs: now,
      });
    }

    return yield* reader
      .table("conversations")
      .get(prev._id)
      .pipe(Effect.orDie);
  });

const syncThreadTriageFromPr = (
  projectId: string,
  conversationId: string,
  status: PullRequestStatus,
  now: number,
) =>
  Effect.gen(function* () {
    const reader = yield* DatabaseReader;
    const writer = yield* DatabaseWriter;
    const convCandidates = yield* reader
      .table("conversations")
      .index("by_externalId", (q) => q.eq("externalId", conversationId))
      .take(64)
      .pipe(Effect.orDie);
    const conv = convCandidates.find(
      (doc) => doc.deleting !== true && doc.projectId === projectId,
    );
    if (conv === undefined) return;
    if (status === "open" || status === "approved") {
      if (conv.triageState !== "waiting_on_user") {
        const nextSummary =
          status === "approved"
            ? "PR approved and ready to merge"
            : "PR ready for review";
        const wasReady = conv.triageState === "ready_for_review";
        yield* writer
          .table("conversations")
          .patch(conv._id, {
            triageState: "ready_for_review",
            triageSummary: nextSummary,
            unread: true,
            updatedMs: now,
          })
          .pipe(Effect.orDie);
        if (!wasReady) {
          yield* scheduleNotificationTransition({
            accountId: conv.accountId,
            conversationId: conv.externalId,
            ...(conv.projectId !== undefined
              ? { projectId: conv.projectId }
              : {}),
            threadTitle: conv.title || "Project thread",
            triggerKind: "ready_for_review",
            detail: nextSummary,
            discriminator: `pr:${status}`,
            ...(conv.snoozedUntilMs !== undefined
              ? { snoozedUntilMs: conv.snoozedUntilMs }
              : {}),
            nowMs: now,
          });
        }
      }
    } else if (status === "merged") {
      const siblingPrs = yield* reader
        .table("projectPullRequests")
        .index("by_conversation", (q) => q.eq("conversationId", conversationId))
        .collect()
        .pipe(Effect.orDie);
      const anyStillOpen = siblingPrs.some(
        (p) => p.status === "draft" || p.status === "open" || p.status === "approved",
      );
      if (!anyStillOpen) {
        yield* writer
          .table("conversations")
          .patch(conv._id, {
            triageState: "resolved",
            triageSummary: "Pull request merged",
            unread: false,
            updatedMs: now,
          })
          .pipe(Effect.orDie);
        yield* scheduleNotificationTransition({
          accountId: conv.accountId,
          conversationId: conv.externalId,
          ...(conv.projectId !== undefined
            ? { projectId: conv.projectId }
            : {}),
          threadTitle: conv.title || "Project thread",
          triggerKind: "resolved",
          nowMs: now,
        });
      }
    }
  });

const upsertPullRequestForAccount = (params: {
  readonly accountId: string;
  readonly projectId: string;
  readonly prId?: string | undefined;
  readonly conversationId: string;
  readonly repoSlug: string;
  readonly prNumber: number;
  readonly title: string;
  readonly url?: string | undefined;
  readonly branchName?: string | undefined;
  readonly status?: PullRequestStatus | undefined;
  readonly additions?: number | undefined;
  readonly deletions?: number | undefined;
  readonly ciPassed?: number | undefined;
  readonly ciInProgress?: number | undefined;
  readonly ciFailed?: number | undefined;
  readonly autoFixCi?: boolean | undefined;
  readonly autoMerge?: boolean | undefined;
}) =>
  Effect.gen(function* () {
    const project = yield* requireProjectWrite(
      params.accountId,
      params.projectId,
    );
    const reader = yield* DatabaseReader;
    const writer = yield* DatabaseWriter;
    const repoSlug = params.repoSlug.trim();
    const title = params.title.trim();
    if (repoSlug.length === 0 || title.length === 0) {
      return yield* InvalidWorkspaceActionError.make({
        reason: "Pull request requires repoSlug and title.",
      });
    }
    const now = Date.now();
    const prNum = Math.floor(params.prNumber);
    const explicitPrId = params.prId?.trim() ?? "";
    const status: PullRequestStatus = params.status ?? "open";
    const url =
      params.url && params.url.trim().length > 0
        ? params.url.trim()
        : `https://github.com/${repoSlug}/pull/${prNum}`;

    const existingById =
      explicitPrId.length > 0
        ? yield* reader
            .table("projectPullRequests")
            .index("by_prId", (q) => q.eq("prId", explicitPrId))
            .first()
            .pipe(Effect.orDie)
        : Option.none();

    const existing = Option.isSome(existingById)
      ? existingById
      : yield* reader
          .table("projectPullRequests")
          .index("by_repo_pr", (q) =>
            q.eq("repoSlug", repoSlug).eq("prNumber", prNum),
          )
          .collect()
          .pipe(
            Effect.map((rows) => {
              const match = rows.find((r) => r.projectId === project.projectId);
              return match ? Option.some(match) : Option.none();
            }),
            Effect.orDie,
          );

    const prId = Option.isSome(existing)
      ? existing.value.prId
      : explicitPrId.length > 0
        ? explicitPrId
        : globalThis.crypto.randomUUID();

    if (Option.isSome(existing)) {
      yield* writer
        .table("projectPullRequests")
        .patch(existing.value._id, {
          title,
          url,
          ...(params.branchName !== undefined
            ? { branchName: params.branchName }
            : {}),
          status,
          ...(params.additions !== undefined
            ? { additions: params.additions }
            : {}),
          ...(params.deletions !== undefined
            ? { deletions: params.deletions }
            : {}),
          ...(params.ciPassed !== undefined ? { ciPassed: params.ciPassed } : {}),
          ...(params.ciInProgress !== undefined
            ? { ciInProgress: params.ciInProgress }
            : {}),
          ...(params.ciFailed !== undefined ? { ciFailed: params.ciFailed } : {}),
          ...(params.autoFixCi !== undefined
            ? { autoFixCi: params.autoFixCi }
            : {}),
          ...(params.autoMerge !== undefined
            ? { autoMerge: params.autoMerge }
            : {}),
          updatedMs: now,
        })
        .pipe(Effect.orDie);
      yield* syncThreadTriageFromPr(project.projectId, params.conversationId, status, now);
      return yield* reader
        .table("projectPullRequests")
        .get(existing.value._id)
        .pipe(Effect.orDie);
    }

    const id = yield* writer
      .table("projectPullRequests")
      .insert({
        prId,
        projectId: project.projectId,
        conversationId: params.conversationId,
        repoSlug,
        prNumber: Math.floor(params.prNumber),
        title,
        url,
        branchName: params.branchName ?? "",
        status,
        additions: params.additions ?? 0,
        deletions: params.deletions ?? 0,
        ciPassed: params.ciPassed ?? 0,
        ciInProgress: params.ciInProgress ?? 0,
        ciFailed: params.ciFailed ?? 0,
        autoFixCi: params.autoFixCi ?? true,
        autoMerge: params.autoMerge ?? false,
        createdMs: now,
        updatedMs: now,
      })
      .pipe(Effect.orDie);

    yield* recordActivity({
      projectId: project.projectId,
      teamId: project.teamId,
      actorAccountId: params.accountId,
      action: status === "merged" ? "pr_merged" : "pr_opened",
      summary: `${status === "merged" ? "Merged" : "Opened"} PR #${Math.floor(params.prNumber)} (${repoSlug}): ${title}`,
      createdMs: now,
    });
    yield* syncThreadTriageFromPr(project.projectId, params.conversationId, status, now);
    return yield* reader
      .table("projectPullRequests")
      .get(id)
      .pipe(Effect.orDie);
  });

const updatePullRequestForAccount = (params: {
  readonly accountId: string;
  readonly projectId: string;
  readonly prId: string;
  readonly status?: PullRequestStatus | undefined;
  readonly title?: string | undefined;
  readonly additions?: number | undefined;
  readonly deletions?: number | undefined;
  readonly ciPassed?: number | undefined;
  readonly ciInProgress?: number | undefined;
  readonly ciFailed?: number | undefined;
  readonly autoFixCi?: boolean | undefined;
  readonly autoMerge?: boolean | undefined;
}) =>
  Effect.gen(function* () {
    const project = yield* requireProjectWrite(
      params.accountId,
      params.projectId,
    );
    const reader = yield* DatabaseReader;
    const writer = yield* DatabaseWriter;
    const existing = yield* reader
      .table("projectPullRequests")
      .index("by_prId", (q) => q.eq("prId", params.prId))
      .first()
      .pipe(Effect.orDie);
    if (Option.isNone(existing)) return null;
    if (existing.value.projectId !== project.projectId) {
      return yield* ProjectAccessDeniedError.make({
        reason: "Pull request does not belong to this project.",
      });
    }

    const now = Date.now();
    yield* writer
      .table("projectPullRequests")
      .patch(existing.value._id, {
        ...(params.status !== undefined ? { status: params.status } : {}),
        ...(params.title !== undefined && params.title.trim().length > 0
          ? { title: params.title.trim() }
          : {}),
        ...(params.additions !== undefined ? { additions: params.additions } : {}),
        ...(params.deletions !== undefined ? { deletions: params.deletions } : {}),
        ...(params.ciPassed !== undefined ? { ciPassed: params.ciPassed } : {}),
        ...(params.ciInProgress !== undefined
          ? { ciInProgress: params.ciInProgress }
          : {}),
        ...(params.ciFailed !== undefined ? { ciFailed: params.ciFailed } : {}),
        ...(params.autoFixCi !== undefined
          ? { autoFixCi: params.autoFixCi }
          : {}),
        ...(params.autoMerge !== undefined
          ? { autoMerge: params.autoMerge }
          : {}),
        updatedMs: now,
      })
      .pipe(Effect.orDie);

    if (params.status !== undefined) {
      yield* syncThreadTriageFromPr(
        project.projectId,
        existing.value.conversationId,
        params.status,
        now,
      );
      if (params.status === "merged" && existing.value.status !== "merged") {
        yield* recordActivity({
          projectId: project.projectId,
          teamId: project.teamId,
          actorAccountId: params.accountId,
          action: "pr_merged",
          summary: `Merged PR #${existing.value.prNumber} (${existing.value.repoSlug}): ${existing.value.title}`,
          createdMs: now,
        });
      }
    }

    return yield* reader
      .table("projectPullRequests")
      .get(existing.value._id)
      .pipe(Effect.orDie);
  });

const upsertLibraryItemForAccount = (params: {
  readonly accountId: string;
  readonly projectId: string;
  readonly itemId?: string | undefined;
  readonly kind: LibraryItemKind;
  readonly folder?: string | undefined;
  readonly title: string;
  readonly mimeType?: string | undefined;
  readonly content: string;
  readonly summary?: string | undefined;
  readonly sourceConversationId?: string | undefined;
  readonly storageId?: string | undefined;
  readonly byteLength?: number | undefined;
  readonly fileName?: string | undefined;
  readonly pinned?: boolean | undefined;
}) =>
  Effect.gen(function* () {
    const project = yield* requireProjectWrite(
      params.accountId,
      params.projectId,
    );
    const title = params.title.trim();
    if (title.length === 0 || title.length > 180) {
      return yield* InvalidWorkspaceActionError.make({
        reason: "Library item title must be between 1 and 180 characters.",
      });
    }
    const reader = yield* DatabaseReader;
    const writer = yield* DatabaseWriter;
    const now = Date.now();
    const itemId =
      params.itemId && params.itemId.trim().length > 0
        ? params.itemId.trim()
        : globalThis.crypto.randomUUID();
    const content = params.content.slice(0, 120000);
    const summary =
      params.summary !== undefined
        ? params.summary.slice(0, 400)
        : content.replace(/\s+/g, " ").trim().slice(0, 160);
    const folder =
      params.folder !== undefined && params.folder.trim().length > 0
        ? params.folder.trim()
        : params.kind === "artifact"
          ? "Artifacts"
          : "Uploads";
    const mimeType =
      params.mimeType !== undefined && params.mimeType.trim().length > 0
        ? params.mimeType.trim()
        : "text/markdown";

    const existing = yield* reader
      .table("projectLibraryItems")
      .index("by_itemId", (q) => q.eq("itemId", itemId))
      .first()
      .pipe(Effect.orDie);

    if (Option.isSome(existing)) {
      if (existing.value.projectId !== project.projectId) {
        return yield* ProjectAccessDeniedError.make({
          reason: "Library item does not belong to this project.",
        });
      }
      yield* writer
        .table("projectLibraryItems")
        .patch(existing.value._id, {
          kind: params.kind,
          folder,
          title,
          mimeType,
          content,
          summary,
          ...(params.sourceConversationId !== undefined
            ? { sourceConversationId: params.sourceConversationId }
            : {}),
          ...(params.storageId !== undefined && params.storageId.trim().length > 0
            ? { storageId: params.storageId.trim() }
            : {}),
          ...(params.byteLength !== undefined
            ? { byteLength: params.byteLength }
            : {}),
          ...(params.fileName !== undefined && params.fileName.trim().length > 0
            ? { fileName: params.fileName.trim().slice(0, 180) }
            : {}),
          ...(params.pinned !== undefined ? { pinned: params.pinned } : {}),
          updatedMs: now,
        })
        .pipe(Effect.orDie);
      return yield* reader
        .table("projectLibraryItems")
        .get(existing.value._id)
        .pipe(Effect.orDie);
    }

    const id = yield* writer
      .table("projectLibraryItems")
      .insert({
        itemId,
        projectId: project.projectId,
        kind: params.kind,
        folder,
        title,
        mimeType,
        content,
        summary,
        ...(params.sourceConversationId !== undefined &&
        params.sourceConversationId.trim().length > 0
          ? { sourceConversationId: params.sourceConversationId.trim() }
          : {}),
        ...(params.storageId !== undefined && params.storageId.trim().length > 0
          ? { storageId: params.storageId.trim() }
          : {}),
        ...(params.byteLength !== undefined
          ? { byteLength: params.byteLength }
          : {}),
        ...(params.fileName !== undefined && params.fileName.trim().length > 0
          ? { fileName: params.fileName.trim().slice(0, 180) }
          : {}),
        pinned: params.pinned ?? false,
        comments: [],
        createdByAccountId: params.accountId,
        createdMs: now,
        updatedMs: now,
      })
      .pipe(Effect.orDie);

    yield* recordActivity({
      projectId: project.projectId,
      teamId: project.teamId,
      actorAccountId: params.accountId,
      action: "artifact_created",
      summary: `Added ${params.kind} "${title}" to Library`,
      createdMs: now,
    });

    return yield* reader
      .table("projectLibraryItems")
      .get(id)
      .pipe(Effect.orDie);
  });

const addLibraryCommentForAccount = (params: {
  readonly accountId: string;
  readonly projectId: string;
  readonly itemId: string;
  readonly authorLabel: string;
  readonly text: string;
}) =>
  Effect.gen(function* () {
    const project = yield* requireProjectWrite(
      params.accountId,
      params.projectId,
    );
    const text = params.text.trim();
    if (text.length === 0) {
      return yield* InvalidWorkspaceActionError.make({
        reason: "Comment text cannot be empty.",
      });
    }
    const reader = yield* DatabaseReader;
    const writer = yield* DatabaseWriter;
    const existing = yield* reader
      .table("projectLibraryItems")
      .index("by_itemId", (q) => q.eq("itemId", params.itemId))
      .first()
      .pipe(Effect.orDie);
    if (Option.isNone(existing)) return null;
    if (existing.value.projectId !== project.projectId) {
      return yield* ProjectAccessDeniedError.make({
        reason: "Library item does not belong to this project.",
      });
    }
    const now = Date.now();
    const comment = {
      id: globalThis.crypto.randomUUID(),
      authorLabel: params.authorLabel.trim() || "Member",
      text: text.slice(0, 4000),
      createdAtMs: now,
    };
    yield* writer
      .table("projectLibraryItems")
      .patch(existing.value._id, {
        comments: [...existing.value.comments, comment],
        updatedMs: now,
      })
      .pipe(Effect.orDie);

    return yield* reader
      .table("projectLibraryItems")
      .get(existing.value._id)
      .pipe(Effect.orDie);
  });

const removeLibraryItemForAccount = (
  accountId: string,
  projectId: string,
  itemId: string,
) =>
  Effect.gen(function* () {
    const project = yield* requireProjectWrite(accountId, projectId);
    const reader = yield* DatabaseReader;
    const writer = yield* DatabaseWriter;
    const existing = yield* reader
      .table("projectLibraryItems")
      .index("by_itemId", (q) => q.eq("itemId", itemId))
      .first()
      .pipe(Effect.orDie);
    if (Option.isNone(existing)) return false;
    if (existing.value.projectId !== project.projectId) {
      return yield* ProjectAccessDeniedError.make({
        reason: "Library item does not belong to this project.",
      });
    }
    yield* writer.table("projectLibraryItems").delete(existing.value._id);
    return true;
  });

const FALLBACK_ROUTINE_INTERVAL_MS = 24 * 60 * 60 * 1000;
const ROUTINE_DISPATCH_TIMEOUT_MS = 25_000;
const DEFAULT_APP_BASE_URL = "https://openagents.com";

const routineWorkpool = new Workpool(components.workpool, {
  maxParallelism: 5,
  retryActionsByDefault: true,
  defaultRetryBehavior: {
    maxAttempts: DEFAULT_ROUTINE_MAX_RETRIES,
    initialBackoffMs: ROUTINE_RETRY_INITIAL_BACKOFF_MS,
    base: 2,
  },
  logLevel: "WARN",
});

const alignToMinuteUtc = (ms: number): number =>
  Math.floor(ms / 60_000) * 60_000;

const clampMisfireWindowMs = (
  raw: number | undefined,
): number | undefined => {
  if (raw === undefined || !Number.isFinite(raw)) return undefined;
  return Math.max(0, Math.min(Math.floor(raw), MAX_ROUTINE_MISFIRE_WINDOW_MS));
};

const clampMaxRetries = (raw: number | undefined): number | undefined => {
  if (raw === undefined || !Number.isFinite(raw)) return undefined;
  return Math.max(1, Math.min(Math.floor(raw), MAX_ROUTINE_MAX_RETRIES));
};

const resolveMisfireWindowMs = (raw: number | undefined): number =>
  clampMisfireWindowMs(raw) ?? DEFAULT_ROUTINE_MISFIRE_WINDOW_MS;

const resolveOverlapPolicy = (
  raw: RoutineOverlapPolicy | undefined,
): RoutineOverlapPolicy => raw ?? DEFAULT_ROUTINE_OVERLAP_POLICY;

const resolveMaxAttempts = (raw: number | undefined): number =>
  clampMaxRetries(raw) ?? DEFAULT_ROUTINE_MAX_RETRIES;

const isActiveRoutineRunState = (state: RoutineRunState): boolean =>
  state === "scheduled" ||
  state === "queued" ||
  state === "running" ||
  state === "verifying";

const isTerminalRoutineRunState = (state: RoutineRunState): boolean =>
  state === "succeeded" ||
  state === "dead_letter" ||
  state === "skipped_overlap" ||
  state === "skipped_misfire";

const computeRoutineNextRunMs = (
  cronExpression: string,
  timezone: string,
  fromMs: number,
): number =>
  computeNextCronRunMs(cronExpression, timezone, fromMs) ??
  fromMs + FALLBACK_ROUTINE_INTERVAL_MS;

const upsertRoutineForAccount = (params: {
  readonly accountId: string;
  readonly projectId: string;
  readonly routineId?: string | undefined;
  readonly name: string;
  readonly scheduleLabel?: string | undefined;
  readonly cronExpression?: string | undefined;
  readonly timezone?: string | undefined;
  readonly prompt: string;
  readonly enabled?: boolean | undefined;
  readonly nextRunMs?: number | undefined;
  readonly misfireWindowMs?: number | undefined;
  readonly overlapPolicy?: RoutineOverlapPolicy | undefined;
  readonly maxRetries?: number | undefined;
}) =>
  Effect.gen(function* () {
    const project = yield* requireProjectWrite(
      params.accountId,
      params.projectId,
    );
    const name = params.name.trim();
    const prompt = params.prompt.trim();
    if (name.length === 0 || prompt.length === 0) {
      return yield* InvalidWorkspaceActionError.make({
        reason: "Routine requires both a name and a prompt.",
      });
    }
    const reader = yield* DatabaseReader;
    const writer = yield* DatabaseWriter;
    const now = Date.now();
    const routineId =
      params.routineId && params.routineId.trim().length > 0
        ? params.routineId.trim()
        : globalThis.crypto.randomUUID();
    const normalizedMisfireWindowMs = clampMisfireWindowMs(
      params.misfireWindowMs,
    );
    const normalizedMaxRetries = clampMaxRetries(params.maxRetries);

    const existing = yield* reader
      .table("projectRoutines")
      .index("by_routineId", (q) => q.eq("routineId", routineId))
      .first()
      .pipe(Effect.orDie);

    if (Option.isSome(existing)) {
      if (existing.value.projectId !== project.projectId) {
        return yield* ProjectAccessDeniedError.make({
          reason: "Routine does not belong to this project.",
        });
      }
      const nextCron =
        params.cronExpression !== undefined
          ? params.cronExpression.trim().slice(0, 80)
          : existing.value.cronExpression;
      const nextTimezone =
        params.timezone !== undefined
          ? params.timezone.trim().slice(0, 64)
          : existing.value.timezone;
      const scheduleChanged =
        params.cronExpression !== undefined ||
        params.timezone !== undefined ||
        (params.enabled === true && !existing.value.enabled);
      const computedNextRunMs =
        params.nextRunMs !== undefined
          ? params.nextRunMs
          : scheduleChanged
            ? computeRoutineNextRunMs(nextCron, nextTimezone, now)
            : undefined;

      yield* writer
        .table("projectRoutines")
        .patch(existing.value._id, {
          name: name.slice(0, 120),
          ...(params.scheduleLabel !== undefined
            ? { scheduleLabel: params.scheduleLabel.slice(0, 120) }
            : {}),
          ...(params.cronExpression !== undefined
            ? { cronExpression: nextCron }
            : {}),
          ...(params.timezone !== undefined
            ? { timezone: nextTimezone }
            : {}),
          prompt: prompt.slice(0, 8000),
          ...(params.enabled !== undefined ? { enabled: params.enabled } : {}),
          ...(computedNextRunMs !== undefined
            ? { nextRunMs: computedNextRunMs }
            : {}),
          ...(normalizedMisfireWindowMs !== undefined
            ? { misfireWindowMs: normalizedMisfireWindowMs }
            : {}),
          ...(params.overlapPolicy !== undefined
            ? { overlapPolicy: params.overlapPolicy }
            : {}),
          ...(normalizedMaxRetries !== undefined
            ? { maxRetries: normalizedMaxRetries }
            : {}),
          updatedMs: now,
        })
        .pipe(Effect.orDie);
      return yield* reader
        .table("projectRoutines")
        .get(existing.value._id)
        .pipe(Effect.orDie);
    }

    const inferred =
      params.cronExpression === undefined && params.scheduleLabel !== undefined
        ? inferCronFromScheduleLabel(params.scheduleLabel)
        : null;
    const scheduleLabel = (
      params.scheduleLabel?.trim() ||
      inferred?.scheduleLabel ||
      "Daily at 9:00 AM"
    ).slice(0, 120);
    const cronExpression = (
      params.cronExpression?.trim() ||
      inferred?.cronExpression ||
      "0 9 * * *"
    ).slice(0, 80);
    const timezone = (params.timezone?.trim() || "UTC").slice(0, 64);
    const nextRunMs =
      params.nextRunMs ??
      computeRoutineNextRunMs(cronExpression, timezone, now);

    const id = yield* writer
      .table("projectRoutines")
      .insert({
        routineId,
        projectId: project.projectId,
        name: name.slice(0, 120),
        scheduleLabel,
        cronExpression,
        timezone,
        prompt: prompt.slice(0, 8000),
        enabled: params.enabled ?? true,
        nextRunMs,
        lastStatus: "scheduled",
        ...(normalizedMisfireWindowMs !== undefined
          ? { misfireWindowMs: normalizedMisfireWindowMs }
          : {}),
        ...(params.overlapPolicy !== undefined
          ? { overlapPolicy: params.overlapPolicy }
          : {}),
        ...(normalizedMaxRetries !== undefined
          ? { maxRetries: normalizedMaxRetries }
          : {}),
        createdMs: now,
        updatedMs: now,
      })
      .pipe(Effect.orDie);

    yield* recordActivity({
      projectId: project.projectId,
      teamId: project.teamId,
      actorAccountId: params.accountId,
      action: "routine_created",
      summary: `Created routine "${name}" (${scheduleLabel})`,
      createdMs: now,
    });

    return yield* reader.table("projectRoutines").get(id).pipe(Effect.orDie);
  });

const listRoutineRunsForAccount = (params: {
  readonly accountId: string;
  readonly projectId: string;
  readonly routineId?: string | undefined;
  readonly limit?: number | undefined;
}) =>
  Effect.gen(function* () {
    const found = yield* findProjectAccessible(
      params.accountId,
      params.projectId,
    );
    if (found.doc === null) return [];
    const reader = yield* DatabaseReader;
    const takeLimit =
      params.limit !== undefined &&
      Number.isFinite(params.limit) &&
      params.limit >= 1
        ? Math.min(Math.floor(params.limit), 200)
        : 50;

    if (params.routineId !== undefined && params.routineId.trim().length > 0) {
      const targetRoutineId = params.routineId.trim();
      const runs = yield* reader
        .table("routineRuns")
        .index(
          "by_routine_created",
          (q) => q.eq("routineId", targetRoutineId),
          "desc",
        )
        .take(takeLimit)
        .pipe(Effect.orDie);
      return runs.filter((r) => r.projectId === found.doc.projectId);
    }

    return yield* reader
      .table("routineRuns")
      .index(
        "by_project_created",
        (q) => q.eq("projectId", found.doc.projectId),
        "desc",
      )
      .take(takeLimit)
      .pipe(Effect.orDie);
  });

const toggleRoutineForAccount = (
  accountId: string,
  projectId: string,
  routineId: string,
  enabled: boolean,
) =>
  Effect.gen(function* () {
    const project = yield* requireProjectWrite(accountId, projectId);
    const reader = yield* DatabaseReader;
    const writer = yield* DatabaseWriter;
    const existing = yield* reader
      .table("projectRoutines")
      .index("by_routineId", (q) => q.eq("routineId", routineId))
      .first()
      .pipe(Effect.orDie);
    if (Option.isNone(existing)) return null;
    if (existing.value.projectId !== project.projectId) {
      return yield* ProjectAccessDeniedError.make({
        reason: "Routine does not belong to this project.",
      });
    }
    const now = Date.now();
    const nextRunMs = enabled
      ? computeRoutineNextRunMs(
          existing.value.cronExpression,
          existing.value.timezone,
          now,
        )
      : undefined;
    yield* writer
      .table("projectRoutines")
      .patch(existing.value._id, {
        enabled,
        ...(nextRunMs !== undefined ? { nextRunMs } : {}),
        updatedMs: now,
      })
      .pipe(Effect.orDie);
    return yield* reader
      .table("projectRoutines")
      .get(existing.value._id)
      .pipe(Effect.orDie);
  });

const removeRoutineForAccount = (
  accountId: string,
  projectId: string,
  routineId: string,
) =>
  Effect.gen(function* () {
    const project = yield* requireProjectWrite(accountId, projectId);
    const reader = yield* DatabaseReader;
    const writer = yield* DatabaseWriter;
    const existing = yield* reader
      .table("projectRoutines")
      .index("by_routineId", (q) => q.eq("routineId", routineId))
      .first()
      .pipe(Effect.orDie);
    if (Option.isNone(existing)) return false;
    if (existing.value.projectId !== project.projectId) {
      return yield* ProjectAccessDeniedError.make({
        reason: "Routine does not belong to this project.",
      });
    }
    yield* writer.table("projectRoutines").delete(existing.value._id);
    return true;
  });

const recordRoutineRunForAccount = (params: {
  readonly accountId: string;
  readonly projectId: string;
  readonly routineId: string;
  readonly status: string;
  readonly spawnedConversationId?: string | undefined;
  readonly nextRunMs?: number | undefined;
}) =>
  Effect.gen(function* () {
    const project = yield* requireProjectWrite(
      params.accountId,
      params.projectId,
    );
    const reader = yield* DatabaseReader;
    const writer = yield* DatabaseWriter;
    const existing = yield* reader
      .table("projectRoutines")
      .index("by_routineId", (q) => q.eq("routineId", params.routineId))
      .first()
      .pipe(Effect.orDie);
    if (Option.isNone(existing)) return null;
    if (existing.value.projectId !== project.projectId) {
      return yield* ProjectAccessDeniedError.make({
        reason: "Routine does not belong to this project.",
      });
    }
    const now = Date.now();
    const nextRunMs =
      params.nextRunMs ??
      computeRoutineNextRunMs(
        existing.value.cronExpression,
        existing.value.timezone,
        now,
      );
    yield* writer
      .table("projectRoutines")
      .patch(existing.value._id, {
        lastRunMs: now,
        lastStatus: params.status,
        ...(params.spawnedConversationId !== undefined
          ? { lastSpawnedConversationId: params.spawnedConversationId }
          : {}),
        nextRunMs,
        updatedMs: now,
      })
      .pipe(Effect.orDie);

    yield* recordActivity({
      projectId: project.projectId,
      teamId: project.teamId,
      actorAccountId: params.accountId,
      action: "routine_triggered",
      summary: `Ran routine "${existing.value.name}"`,
      createdMs: now,
    });

    return yield* reader
      .table("projectRoutines")
      .get(existing.value._id)
      .pipe(Effect.orDie);
  });

const toggleConnectorForAccount = (params: {
  readonly accountId: string;
  readonly projectId: string;
  readonly connectorSlug: string;
  readonly enabled: boolean;
  readonly name?: string | undefined;
  readonly category?: string | undefined;
  readonly description?: string | undefined;
  readonly configJson?: string | undefined;
}) =>
  Effect.gen(function* () {
    const project = yield* requireProjectWrite(
      params.accountId,
      params.projectId,
    );
    const slug = params.connectorSlug.trim().toLowerCase();
    if (slug.length === 0) {
      return yield* InvalidWorkspaceActionError.make({
        reason: "Connector slug is required.",
      });
    }
    const reader = yield* DatabaseReader;
    const writer = yield* DatabaseWriter;
    const now = Date.now();

    const existing = yield* reader
      .table("projectConnectors")
      .index("by_project_slug", (q) =>
        q.eq("projectId", project.projectId).eq("connectorSlug", slug),
      )
      .first()
      .pipe(Effect.orDie);

    if (Option.isSome(existing)) {
      yield* writer
        .table("projectConnectors")
        .patch(existing.value._id, {
          enabled: params.enabled,
          ...(params.name !== undefined ? { name: params.name } : {}),
          ...(params.category !== undefined
            ? { category: params.category }
            : {}),
          ...(params.description !== undefined
            ? { description: params.description }
            : {}),
          ...(params.configJson !== undefined
            ? { configJson: params.configJson }
            : {}),
          updatedMs: now,
        })
        .pipe(Effect.orDie);

      yield* recordActivity({
        projectId: project.projectId,
        teamId: project.teamId,
        actorAccountId: params.accountId,
        action: "connector_updated",
        summary: `${params.enabled ? "Enabled" : "Disabled"} connector ${params.name ?? existing.value.name}`,
        createdMs: now,
      });

      return yield* reader
        .table("projectConnectors")
        .get(existing.value._id)
        .pipe(Effect.orDie);
    }

    const connectorId = globalThis.crypto.randomUUID();
    const name = params.name ?? slug;
    const id = yield* writer
      .table("projectConnectors")
      .insert({
        connectorId,
        projectId: project.projectId,
        connectorSlug: slug,
        name,
        category: params.category ?? "Developer Tools",
        description: params.description ?? "",
        enabled: params.enabled,
        configJson: params.configJson ?? "{}",
        connectedMs: now,
        updatedMs: now,
      })
      .pipe(Effect.orDie);

    yield* recordActivity({
      projectId: project.projectId,
      teamId: project.teamId,
      actorAccountId: params.accountId,
      action: "connector_updated",
      summary: `${params.enabled ? "Connected" : "Configured"} connector ${name}`,
      createdMs: now,
    });

    return yield* reader.table("projectConnectors").get(id).pipe(Effect.orDie);
  });

const updateMemoryForAccount = (
  accountId: string,
  projectId: string,
  memoryDoc: string,
) =>
  Effect.gen(function* () {
    const project = yield* requireProjectWrite(accountId, projectId);
    const reader = yield* DatabaseReader;
    const writer = yield* DatabaseWriter;
    const now = Date.now();
    yield* writer
      .table("projects")
      .patch(project._id, {
        memoryDoc: memoryDoc.slice(0, 32000),
        memoryUpdatedMs: now,
        updatedMs: now,
      })
      .pipe(Effect.orDie);

    yield* recordActivity({
      projectId: project.projectId,
      teamId: project.teamId,
      actorAccountId: accountId,
      action: "memory_updated",
      summary: "Updated MEMORY.md",
      createdMs: now,
    });

    return yield* reader
      .table("projects")
      .get(project._id)
      .pipe(Effect.orDie);
  });

// ---- Public implementations ----

const getWorkspace = FunctionImpl.make(
  schema,
  projectWorkspaceSpec,
  "getWorkspace",
  ({ projectId }) =>
    Effect.gen(function* () {
      const account = yield* CurrentAccount;
      return yield* getWorkspaceForAccount(account.accountId, projectId);
    }),
);

const ensureCoordinator = FunctionImpl.make(
  schema,
  projectWorkspaceSpec,
  "ensureCoordinator",
  ({ projectId }) =>
    Effect.gen(function* () {
      const account = yield* CurrentAccount;
      return yield* ensureCoordinatorForAccount(account.accountId, projectId);
    }),
);

const spawnThread = FunctionImpl.make(
  schema,
  projectWorkspaceSpec,
  "spawnThread",
  (args) =>
    Effect.gen(function* () {
      const account = yield* CurrentAccount;
      return yield* spawnThreadForAccount({
        accountId: account.accountId,
        ...args,
      });
    }),
);

const updateThreadState = FunctionImpl.make(
  schema,
  projectWorkspaceSpec,
  "updateThreadState",
  (args) =>
    Effect.gen(function* () {
      const account = yield* CurrentAccount;
      return yield* updateThreadStateForAccount({
        accountId: account.accountId,
        ...args,
      });
    }),
);

const upsertPullRequest = FunctionImpl.make(
  schema,
  projectWorkspaceSpec,
  "upsertPullRequest",
  (args) =>
    Effect.gen(function* () {
      const account = yield* CurrentAccount;
      return yield* upsertPullRequestForAccount({
        accountId: account.accountId,
        ...args,
      });
    }),
);

const updatePullRequest = FunctionImpl.make(
  schema,
  projectWorkspaceSpec,
  "updatePullRequest",
  (args) =>
    Effect.gen(function* () {
      const account = yield* CurrentAccount;
      return yield* updatePullRequestForAccount({
        accountId: account.accountId,
        ...args,
      });
    }),
);

const upsertLibraryItem = FunctionImpl.make(
  schema,
  projectWorkspaceSpec,
  "upsertLibraryItem",
  (args) =>
    Effect.gen(function* () {
      const account = yield* CurrentAccount;
      return yield* upsertLibraryItemForAccount({
        accountId: account.accountId,
        ...args,
      });
    }),
);

const addLibraryComment = FunctionImpl.make(
  schema,
  projectWorkspaceSpec,
  "addLibraryComment",
  (args) =>
    Effect.gen(function* () {
      const account = yield* CurrentAccount;
      return yield* addLibraryCommentForAccount({
        accountId: account.accountId,
        ...args,
      });
    }),
);

const removeLibraryItem = FunctionImpl.make(
  schema,
  projectWorkspaceSpec,
  "removeLibraryItem",
  ({ itemId, projectId }) =>
    Effect.gen(function* () {
      const account = yield* CurrentAccount;
      return yield* removeLibraryItemForAccount(
        account.accountId,
        projectId,
        itemId,
      );
    }),
);

const upsertRoutine = FunctionImpl.make(
  schema,
  projectWorkspaceSpec,
  "upsertRoutine",
  (args) =>
    Effect.gen(function* () {
      const account = yield* CurrentAccount;
      return yield* upsertRoutineForAccount({
        accountId: account.accountId,
        ...args,
      });
    }),
);

const listRoutineRuns = FunctionImpl.make(
  schema,
  projectWorkspaceSpec,
  "listRoutineRuns",
  (args) =>
    Effect.gen(function* () {
      const account = yield* CurrentAccount;
      return yield* listRoutineRunsForAccount({
        accountId: account.accountId,
        ...args,
      });
    }),
);

const toggleRoutine = FunctionImpl.make(
  schema,
  projectWorkspaceSpec,
  "toggleRoutine",
  ({ enabled, projectId, routineId }) =>
    Effect.gen(function* () {
      const account = yield* CurrentAccount;
      return yield* toggleRoutineForAccount(
        account.accountId,
        projectId,
        routineId,
        enabled,
      );
    }),
);

const removeRoutine = FunctionImpl.make(
  schema,
  projectWorkspaceSpec,
  "removeRoutine",
  ({ projectId, routineId }) =>
    Effect.gen(function* () {
      const account = yield* CurrentAccount;
      return yield* removeRoutineForAccount(
        account.accountId,
        projectId,
        routineId,
      );
    }),
);

const toggleConnector = FunctionImpl.make(
  schema,
  projectWorkspaceSpec,
  "toggleConnector",
  (args) =>
    Effect.gen(function* () {
      const account = yield* CurrentAccount;
      return yield* toggleConnectorForAccount({
        accountId: account.accountId,
        ...args,
      });
    }),
);

const updateMemory = FunctionImpl.make(
  schema,
  projectWorkspaceSpec,
  "updateMemory",
  ({ memoryDoc, projectId }) =>
    Effect.gen(function* () {
      const account = yield* CurrentAccount;
      return yield* updateMemoryForAccount(
        account.accountId,
        projectId,
        memoryDoc,
      );
    }),
);

// ---- Internal server bridge implementations ----

const getWorkspaceInternal = FunctionImpl.make(
  schema,
  projectWorkspaceSpec,
  "getWorkspaceInternal",
  ({ accountId, projectId }) => getWorkspaceForAccount(accountId, projectId),
);

const ensureCoordinatorInternal = FunctionImpl.make(
  schema,
  projectWorkspaceSpec,
  "ensureCoordinatorInternal",
  ({ accountId, projectId }) =>
    ensureCoordinatorForAccount(accountId, projectId),
);

const spawnThreadInternal = FunctionImpl.make(
  schema,
  projectWorkspaceSpec,
  "spawnThreadInternal",
  (args) => spawnThreadForAccount(args),
);

const updateThreadStateInternal = FunctionImpl.make(
  schema,
  projectWorkspaceSpec,
  "updateThreadStateInternal",
  (args) => updateThreadStateForAccount(args),
);

const upsertPullRequestInternal = FunctionImpl.make(
  schema,
  projectWorkspaceSpec,
  "upsertPullRequestInternal",
  (args) => upsertPullRequestForAccount(args),
);

const updatePullRequestInternal = FunctionImpl.make(
  schema,
  projectWorkspaceSpec,
  "updatePullRequestInternal",
  (args) => updatePullRequestForAccount(args),
);

const upsertLibraryItemInternal = FunctionImpl.make(
  schema,
  projectWorkspaceSpec,
  "upsertLibraryItemInternal",
  (args) => upsertLibraryItemForAccount(args),
);

const addLibraryCommentInternal = FunctionImpl.make(
  schema,
  projectWorkspaceSpec,
  "addLibraryCommentInternal",
  (args) => addLibraryCommentForAccount(args),
);

const removeLibraryItemInternal = FunctionImpl.make(
  schema,
  projectWorkspaceSpec,
  "removeLibraryItemInternal",
  ({ accountId, itemId, projectId }) =>
    removeLibraryItemForAccount(accountId, projectId, itemId),
);

const upsertRoutineInternal = FunctionImpl.make(
  schema,
  projectWorkspaceSpec,
  "upsertRoutineInternal",
  (args) => upsertRoutineForAccount(args),
);

const listRoutineRunsInternal = FunctionImpl.make(
  schema,
  projectWorkspaceSpec,
  "listRoutineRunsInternal",
  (args) => listRoutineRunsForAccount(args),
);

const toggleRoutineInternal = FunctionImpl.make(
  schema,
  projectWorkspaceSpec,
  "toggleRoutineInternal",
  ({ accountId, enabled, projectId, routineId }) =>
    toggleRoutineForAccount(accountId, projectId, routineId, enabled),
);

const removeRoutineInternal = FunctionImpl.make(
  schema,
  projectWorkspaceSpec,
  "removeRoutineInternal",
  ({ accountId, projectId, routineId }) =>
    removeRoutineForAccount(accountId, projectId, routineId),
);

const recordRoutineRunInternal = FunctionImpl.make(
  schema,
  projectWorkspaceSpec,
  "recordRoutineRunInternal",
  (args) => recordRoutineRunForAccount(args),
);

const toggleConnectorInternal = FunctionImpl.make(
  schema,
  projectWorkspaceSpec,
  "toggleConnectorInternal",
  (args) => toggleConnectorForAccount(args),
);

const updateMemoryInternal = FunctionImpl.make(
  schema,
  projectWorkspaceSpec,
  "updateMemoryInternal",
  ({ accountId, memoryDoc, projectId }) =>
    updateMemoryForAccount(accountId, projectId, memoryDoc),
);

type ExecuteRoutineRunArgs = {
  readonly runId: string;
  readonly routineId: string;
  readonly projectId: string;
  readonly accountId: string;
  readonly name: string;
  readonly prompt: string;
  readonly cronExpression: string;
  readonly timezone: string;
  readonly scheduledSlotUtc: number;
  readonly idempotencyKey: string;
  readonly nextRunMs: number;
};

const getExecuteRoutineRunRef = () =>
  Ref.getFunctionReference(
    refs.internal.projectWorkspace.executeRoutineRunInternal,
  ) as FunctionReference<
    "action",
    "internal",
    ExecuteRoutineRunArgs,
    RoutineExecutionOutcome
  >;

const getOnRoutineWorkCompleteRef = () =>
  Ref.getFunctionReference(
    refs.internal.projectWorkspace.onRoutineWorkCompleteInternal,
  ) as FunctionReference<
    "mutation",
    "internal",
    OnCompleteArgs<RoutineWorkCompleteContext, RoutineExecutionOutcome>,
    null
  >;

const resolveRetryBackoffMs = (raw: number | undefined): number =>
  raw !== undefined && Number.isFinite(raw) && raw >= 1
    ? Math.min(Math.floor(raw), 60_000)
    : ROUTINE_RETRY_INITIAL_BACKOFF_MS;

const cancelWorkpoolJobBestEffort = (
  mutationCtx: Parameters<typeof routineWorkpool.cancel>[0],
  workId: string | undefined,
) =>
  workId !== undefined && workId.length > 0
    ? Effect.promise(async () => {
        try {
          await routineWorkpool.cancel(mutationCtx, workId as WorkId);
        } catch {
          // Work item may already be finished or absent; never abort the parent mutation.
        }
      })
    : Effect.void;

const enqueueRoutineRunInWorkpool = (
  mutationCtx: Parameters<typeof routineWorkpool.enqueueAction>[0],
  params: {
    readonly args: ExecuteRoutineRunArgs;
    readonly maxAttempts: number;
    readonly retryInitialBackoffMs: number;
    readonly totalMaxAttempts: number;
  },
) =>
  Effect.promise(() =>
    routineWorkpool.enqueueAction(
      mutationCtx,
      getExecuteRoutineRunRef(),
      params.args,
      {
        name: `routine:${params.args.routineId}`,
        retry: {
          maxAttempts: Math.max(1, params.maxAttempts),
          initialBackoffMs: params.retryInitialBackoffMs,
          base: 2,
        },
        onComplete: getOnRoutineWorkCompleteRef(),
        context: {
          runId: params.args.runId,
          routineId: params.args.routineId,
          projectId: params.args.projectId,
          accountId: params.args.accountId,
          routineName: params.args.name,
          maxAttempts: params.totalMaxAttempts,
        },
      },
    ),
  );

const reapExpiredRoutineLeasesCore = (params: {
  readonly now: number;
  readonly limit: number;
  readonly retryInitialBackoffMs: number;
}) =>
  Effect.gen(function* () {
    const reader = yield* DatabaseReader;
    const writer = yield* DatabaseWriter;
    const mutationCtx = yield* MutationCtx;
    const recoveredRunIds: Array<string> = [];
    const deadLetteredRunIds: Array<string> = [];
    let processed = 0;

    const statesToSweep = ["running", "verifying", "queued"] as const;
    for (const state of statesToSweep) {
      if (processed >= params.limit) break;
      const remaining = params.limit - processed;
      const expired = yield* reader
        .table("routineRuns")
        .index(
          "by_state_lease",
          (q) => q.eq("state", state).lte("leaseExpiresMs", params.now),
          "asc",
        )
        .take(remaining)
        .pipe(Effect.orDie);

      for (const run of expired) {
        if (processed >= params.limit) break;
        processed += 1;

        yield* cancelWorkpoolJobBestEffort(mutationCtx, run.workId);

        const [routineOpt, projectOpt] = yield* Effect.all([
          reader
            .table("projectRoutines")
            .index("by_routineId", (q) => q.eq("routineId", run.routineId))
            .first()
            .pipe(Effect.orDie),
          reader
            .table("projects")
            .index("by_projectId", (q) => q.eq("projectId", run.projectId))
            .first()
            .pipe(Effect.orDie),
        ]);

        if (
          Option.isNone(routineOpt) ||
          Option.isNone(projectOpt) ||
          projectOpt.value.archived === true ||
          projectOpt.value.paused === true ||
          !routineOpt.value.enabled
        ) {
          yield* writer
            .table("routineRuns")
            .patch(run._id, {
              state: "failed",
              error: "routine_or_project_unavailable",
              leaseExpiresMs: params.now,
              updatedMs: params.now,
            })
            .pipe(Effect.orDie);
          continue;
        }

        const routine = routineOpt.value;
        const project = projectOpt.value;
        const effectiveAttempt =
          run.state === "queued" ? run.attempt + 1 : run.attempt;

        if (effectiveAttempt >= run.maxAttempts) {
          const reason =
            run.state === "queued"
              ? "lease_expired_in_queue_max_attempts"
              : "lease_expired_max_attempts";
          yield* writer
            .table("routineRuns")
            .patch(run._id, {
              state: "dead_letter",
              attempt: effectiveAttempt,
              error: reason,
              receiptSummary: `Expired lease after exhausting ${effectiveAttempt}/${run.maxAttempts} attempts`,
              leaseExpiresMs: params.now,
              updatedMs: params.now,
            })
            .pipe(Effect.orDie);

          yield* writer
            .table("projectRoutines")
            .patch(routine._id, {
              lastStatus: "dead_letter",
              updatedMs: params.now,
            })
            .pipe(Effect.orDie);

          yield* recordActivity({
            projectId: project.projectId,
            teamId: project.teamId,
            actorAccountId: run.accountId,
            action: "routine_dead_letter",
            summary: `Routine "${routine.name}" moved to dead_letter after expired lease (${effectiveAttempt}/${run.maxAttempts} attempts, run ${run.runId})`,
            createdMs: params.now,
          });

          deadLetteredRunIds.push(run.runId);
          continue;
        }

        const remainingAttempts = run.maxAttempts - effectiveAttempt;
        const nextRunMs =
          routine.nextRunMs ??
          computeRoutineNextRunMs(
            routine.cronExpression,
            routine.timezone,
            params.now,
          );

        const newWorkId = yield* enqueueRoutineRunInWorkpool(mutationCtx, {
          args: {
            runId: run.runId,
            routineId: routine.routineId,
            projectId: routine.projectId,
            accountId: run.accountId,
            name: routine.name,
            prompt: routine.prompt,
            cronExpression: routine.cronExpression,
            timezone: routine.timezone,
            scheduledSlotUtc: run.scheduledSlotUtc,
            idempotencyKey: run.idempotencyKey,
            nextRunMs,
          },
          maxAttempts: remainingAttempts,
          retryInitialBackoffMs: params.retryInitialBackoffMs,
          totalMaxAttempts: run.maxAttempts,
        });

        yield* writer
          .table("routineRuns")
          .patch(run._id, {
            state: "queued",
            attempt: effectiveAttempt,
            leaseExpiresMs: params.now + ROUTINE_EXECUTION_LEASE_MS,
            workId: newWorkId,
            error: "lease_expired_recovered",
            updatedMs: params.now,
          })
          .pipe(Effect.orDie);

        yield* writer
          .table("projectRoutines")
          .patch(routine._id, {
            lastStatus: "queued",
            updatedMs: params.now,
          })
          .pipe(Effect.orDie);

        yield* recordActivity({
          projectId: project.projectId,
          teamId: project.teamId,
          actorAccountId: run.accountId,
          action: "routine_recovered",
          summary: `Recovered expired lease for routine "${routine.name}" (run ${run.runId}, attempt ${effectiveAttempt}/${run.maxAttempts})`,
          createdMs: params.now,
        });

        recoveredRunIds.push(run.runId);
      }
    }

    return {
      recovered: recoveredRunIds.length,
      deadLettered: deadLetteredRunIds.length,
      recoveredRunIds,
      deadLetteredRunIds,
    };
  });

const claimAndDispatchDueRoutinesCore = (params: {
  readonly now: number;
  readonly batchLimit: number;
  readonly enqueueWorkpool: boolean;
  readonly retryInitialBackoffMs: number;
}) =>
  Effect.gen(function* () {
    const reader = yield* DatabaseReader;
    const writer = yield* DatabaseWriter;
    const mutationCtx = yield* MutationCtx;

    const reapStats = params.enqueueWorkpool
      ? yield* reapExpiredRoutineLeasesCore({
          now: params.now,
          limit: Math.min(params.batchLimit * 2, 50),
          retryInitialBackoffMs: params.retryInitialBackoffMs,
        })
      : {
          recovered: 0,
          deadLettered: 0,
          recoveredRunIds: [],
          deadLetteredRunIds: [],
        };

    const scanLimit = Math.min(params.batchLimit * 3, 150);
    const candidates = yield* reader
      .table("projectRoutines")
      .index(
        "by_enabled_nextRun",
        (q) =>
          q.eq("enabled", true).gte("nextRunMs", 0).lte("nextRunMs", params.now),
        "asc",
      )
      .take(scanLimit)
      .pipe(Effect.orDie);

    const claimed: Array<ClaimedDueRoutine> = [];
    const enqueuedRunIds: Array<string> = [];
    let deduplicated = 0;
    let skippedMisfire = 0;
    let skippedOverlap = 0;
    let cancelledPrevious = 0;

    for (const routine of candidates) {
      if (claimed.length >= params.batchLimit) break;
      if (
        !routine.enabled ||
        routine.nextRunMs === undefined ||
        routine.nextRunMs > params.now
      ) {
        continue;
      }

      const projectOpt = yield* reader
        .table("projects")
        .index("by_projectId", (q) => q.eq("projectId", routine.projectId))
        .first()
        .pipe(Effect.orDie);
      if (Option.isNone(projectOpt)) continue;

      const project = projectOpt.value;
      if (project.archived === true || project.paused === true) {
        continue;
      }

      const accountId =
        project.createdByAccountId !== undefined &&
        project.createdByAccountId.trim().length > 0
          ? project.createdByAccountId.trim()
          : project.accountId;

      const scheduledSlotUtc = alignToMinuteUtc(routine.nextRunMs);
      const idempotencyKey = `${routine.routineId}:${scheduledSlotUtc}`;
      const nextRunMs = computeRoutineNextRunMs(
        routine.cronExpression,
        routine.timezone,
        Math.max(params.now, scheduledSlotUtc),
      );
      const maxAttempts = resolveMaxAttempts(routine.maxRetries);
      const misfireWindowMs = resolveMisfireWindowMs(routine.misfireWindowMs);
      const overlapPolicy = resolveOverlapPolicy(routine.overlapPolicy);

      // 1. Transactional at-most-once idempotency ledger check
      const existingRunOpt = yield* reader
        .table("routineRuns")
        .index("by_idempotencyKey", (q) =>
          q.eq("idempotencyKey", idempotencyKey),
        )
        .first()
        .pipe(Effect.orDie);

      if (Option.isSome(existingRunOpt)) {
        // Never double-fire this scheduled slot; advance nextRunMs past now so we don't re-scan it.
        yield* writer
          .table("projectRoutines")
          .patch(routine._id, {
            nextRunMs,
            updatedMs: params.now,
          })
          .pipe(Effect.orDie);
        deduplicated += 1;
        continue;
      }

      // 2. Enforce misfire window policy
      const lagMs = params.now - scheduledSlotUtc;
      if (lagMs > misfireWindowMs) {
        const skipRunId = globalThis.crypto.randomUUID();
        yield* writer
          .table("routineRuns")
          .insert({
            runId: skipRunId,
            routineId: routine.routineId,
            projectId: routine.projectId,
            accountId,
            scheduledSlotUtc,
            idempotencyKey,
            state: "skipped_misfire",
            attempt: 0,
            maxAttempts,
            leaseExpiresMs: params.now,
            error: "misfire_window_exceeded",
            receiptSummary: `Skipped misfired slot (${Math.round(lagMs / 1000)}s late > ${Math.round(misfireWindowMs / 1000)}s window)`,
            createdMs: params.now,
            updatedMs: params.now,
          })
          .pipe(Effect.orDie);

        yield* writer
          .table("projectRoutines")
          .patch(routine._id, {
            nextRunMs,
            lastStatus: "skipped_misfire",
            updatedMs: params.now,
          })
          .pipe(Effect.orDie);

        yield* recordActivity({
          projectId: project.projectId,
          teamId: project.teamId,
          actorAccountId: accountId,
          action: "routine_skipped",
          summary: `Skipped misfired routine "${routine.name}" (${Math.round(lagMs / 60_000)}m late, window ${Math.round(misfireWindowMs / 60_000)}m)`,
          createdMs: params.now,
        });

        skippedMisfire += 1;
        continue;
      }

      // 3. Enforce overlap policy against unexpired active runs for this routine
      const recentRuns = yield* reader
        .table("routineRuns")
        .index(
          "by_routine_created",
          (q) => q.eq("routineId", routine.routineId),
          "desc",
        )
        .take(25)
        .pipe(Effect.orDie);

      const activeRuns = recentRuns.filter(
        (r) =>
          isActiveRoutineRunState(r.state) && r.leaseExpiresMs > params.now,
      );

      if (activeRuns.length > 0 && overlapPolicy === "skip_if_running") {
        const blocker = activeRuns[0]!;
        const skipRunId = globalThis.crypto.randomUUID();
        yield* writer
          .table("routineRuns")
          .insert({
            runId: skipRunId,
            routineId: routine.routineId,
            projectId: routine.projectId,
            accountId,
            scheduledSlotUtc,
            idempotencyKey,
            state: "skipped_overlap",
            attempt: 0,
            maxAttempts,
            leaseExpiresMs: params.now,
            error: "skipped_overlap_active_run",
            receiptSummary: `Skipped due to active run ${blocker.runId} (${blocker.state})`,
            createdMs: params.now,
            updatedMs: params.now,
          })
          .pipe(Effect.orDie);

        yield* writer
          .table("projectRoutines")
          .patch(routine._id, {
            nextRunMs,
            lastStatus: "skipped_overlap",
            updatedMs: params.now,
          })
          .pipe(Effect.orDie);

        yield* recordActivity({
          projectId: project.projectId,
          teamId: project.teamId,
          actorAccountId: accountId,
          action: "routine_skipped",
          summary: `Skipped overlapping routine "${routine.name}" while run ${blocker.runId} is ${blocker.state}`,
          createdMs: params.now,
        });

        skippedOverlap += 1;
        continue;
      }

      if (activeRuns.length > 0 && overlapPolicy === "cancel_previous") {
        for (const prior of activeRuns) {
          yield* writer
            .table("routineRuns")
            .patch(prior._id, {
              state: "failed",
              error: "cancelled_by_overlap_policy",
              receiptSummary: `Cancelled by cancel_previous overlap policy for slot ${scheduledSlotUtc}`,
              leaseExpiresMs: params.now,
              updatedMs: params.now,
            })
            .pipe(Effect.orDie);
          if (params.enqueueWorkpool) {
            yield* cancelWorkpoolJobBestEffort(mutationCtx, prior.workId);
          }
          cancelledPrevious += 1;
        }
      }

      // 4. Transactionally insert routineRuns row, advance nextRunMs, and enqueue into @convex-dev/workpool
      const runId = globalThis.crypto.randomUUID();
      const initialState: RoutineRunState = params.enqueueWorkpool
        ? "queued"
        : "scheduled";
      const runDocId = yield* writer
        .table("routineRuns")
        .insert({
          runId,
          routineId: routine.routineId,
          projectId: routine.projectId,
          accountId,
          scheduledSlotUtc,
          idempotencyKey,
          state: initialState,
          attempt: 0,
          maxAttempts,
          leaseExpiresMs: params.now + ROUTINE_EXECUTION_LEASE_MS,
          createdMs: params.now,
          updatedMs: params.now,
        })
        .pipe(Effect.orDie);

      yield* writer
        .table("projectRoutines")
        .patch(routine._id, {
          nextRunMs,
          lastStatus: params.enqueueWorkpool ? "queued" : "dispatching",
          updatedMs: params.now,
        })
        .pipe(Effect.orDie);

      const claimedItem: ClaimedDueRoutine = {
        runId,
        routineId: routine.routineId,
        projectId: routine.projectId,
        accountId,
        name: routine.name,
        prompt: routine.prompt,
        cronExpression: routine.cronExpression,
        timezone: routine.timezone,
        scheduledSlotUtc,
        idempotencyKey,
        attempt: 0,
        maxAttempts,
        nextRunMs,
      };

      if (params.enqueueWorkpool) {
        const workId = yield* enqueueRoutineRunInWorkpool(mutationCtx, {
          args: {
            runId,
            routineId: routine.routineId,
            projectId: routine.projectId,
            accountId,
            name: routine.name,
            prompt: routine.prompt,
            cronExpression: routine.cronExpression,
            timezone: routine.timezone,
            scheduledSlotUtc,
            idempotencyKey,
            nextRunMs,
          },
          maxAttempts,
          retryInitialBackoffMs: params.retryInitialBackoffMs,
          totalMaxAttempts: maxAttempts,
        });
        yield* writer
          .table("routineRuns")
          .patch(runDocId, { workId })
          .pipe(Effect.orDie);
        enqueuedRunIds.push(runId);
      }

      claimed.push(claimedItem);
    }

    return {
      claimed,
      summary: {
        claimed: claimed.length,
        enqueued: enqueuedRunIds.length,
        deduplicated,
        skippedMisfire,
        skippedOverlap,
        cancelledPrevious,
        recoveredExpiredLeases: reapStats.recovered,
        deadLetteredExpiredLeases: reapStats.deadLettered,
        enqueuedRunIds,
      },
    };
  });

const claimDueRoutinesInternal = FunctionImpl.make(
  schema,
  projectWorkspaceSpec,
  "claimDueRoutinesInternal",
  ({ limit, nowMs }) =>
    Effect.gen(function* () {
      const now =
        nowMs !== undefined && Number.isFinite(nowMs) ? nowMs : Date.now();
      const batchLimit =
        limit !== undefined && Number.isFinite(limit) && limit >= 1
          ? Math.min(Math.floor(limit), 50)
          : 20;
      const { claimed } = yield* claimAndDispatchDueRoutinesCore({
        now,
        batchLimit,
        enqueueWorkpool: false,
        retryInitialBackoffMs: ROUTINE_RETRY_INITIAL_BACKOFF_MS,
      });
      return claimed;
    }),
);

const reapExpiredRoutineLeasesInternal = FunctionImpl.make(
  schema,
  projectWorkspaceSpec,
  "reapExpiredRoutineLeasesInternal",
  ({ limit, nowMs, retryInitialBackoffMs }) =>
    Effect.gen(function* () {
      const now =
        nowMs !== undefined && Number.isFinite(nowMs) ? nowMs : Date.now();
      const batchLimit =
        limit !== undefined && Number.isFinite(limit) && limit >= 1
          ? Math.min(Math.floor(limit), 100)
          : 25;
      return yield* reapExpiredRoutineLeasesCore({
        now,
        limit: batchLimit,
        retryInitialBackoffMs: resolveRetryBackoffMs(retryInitialBackoffMs),
      });
    }),
);

const dispatchDueRoutinesInternal = FunctionImpl.make(
  schema,
  projectWorkspaceSpec,
  "dispatchDueRoutinesInternal",
  ({ limit, nowMs, retryInitialBackoffMs }) =>
    Effect.gen(function* () {
      const now =
        nowMs !== undefined && Number.isFinite(nowMs) ? nowMs : Date.now();
      const batchLimit =
        limit !== undefined && Number.isFinite(limit) && limit >= 1
          ? Math.min(Math.floor(limit), 50)
          : 20;
      const { summary } = yield* claimAndDispatchDueRoutinesCore({
        now,
        batchLimit,
        enqueueWorkpool: true,
        retryInitialBackoffMs: resolveRetryBackoffMs(retryInitialBackoffMs),
      });
      return summary;
    }),
);

const beginRoutineRunAttemptInternal = FunctionImpl.make(
  schema,
  projectWorkspaceSpec,
  "beginRoutineRunAttemptInternal",
  ({ nowMs, runId }) =>
    Effect.gen(function* () {
      const reader = yield* DatabaseReader;
      const writer = yield* DatabaseWriter;
      const now =
        nowMs !== undefined && Number.isFinite(nowMs) ? nowMs : Date.now();

      const runOpt = yield* reader
        .table("routineRuns")
        .index("by_runId", (q) => q.eq("runId", runId))
        .first()
        .pipe(Effect.orDie);
      if (Option.isNone(runOpt)) {
        return {
          proceed: false,
          attempt: 0,
          maxAttempts: 0,
          reason: "run_not_found",
        };
      }

      const run = runOpt.value;
      if (isTerminalRoutineRunState(run.state)) {
        return {
          proceed: false,
          attempt: run.attempt,
          maxAttempts: run.maxAttempts,
          reason: `already_${run.state}`,
        };
      }
      if (
        run.state === "failed" &&
        run.error === "cancelled_by_overlap_policy"
      ) {
        return {
          proceed: false,
          attempt: run.attempt,
          maxAttempts: run.maxAttempts,
          reason: "cancelled_by_overlap_policy",
        };
      }
      if (run.attempt >= run.maxAttempts) {
        return {
          proceed: false,
          attempt: run.attempt,
          maxAttempts: run.maxAttempts,
          reason: "max_attempts_exceeded",
        };
      }

      const nextAttempt = run.attempt + 1;
      yield* writer
        .table("routineRuns")
        .patch(run._id, {
          state: "running",
          attempt: nextAttempt,
          leaseExpiresMs: now + ROUTINE_EXECUTION_LEASE_MS,
          updatedMs: now,
        })
        .pipe(Effect.orDie);

      const routineOpt = yield* reader
        .table("projectRoutines")
        .index("by_routineId", (q) => q.eq("routineId", run.routineId))
        .first()
        .pipe(Effect.orDie);
      if (Option.isSome(routineOpt)) {
        yield* writer
          .table("projectRoutines")
          .patch(routineOpt.value._id, {
            lastStatus: "running",
            updatedMs: now,
          })
          .pipe(Effect.orDie);
      }

      return {
        proceed: true,
        attempt: nextAttempt,
        maxAttempts: run.maxAttempts,
      };
    }),
);

const recordRoutineRunAttemptErrorInternal = FunctionImpl.make(
  schema,
  projectWorkspaceSpec,
  "recordRoutineRunAttemptErrorInternal",
  ({ error, nowMs, retryable, runId }) =>
    Effect.gen(function* () {
      const reader = yield* DatabaseReader;
      const writer = yield* DatabaseWriter;
      const now =
        nowMs !== undefined && Number.isFinite(nowMs) ? nowMs : Date.now();
      const runOpt = yield* reader
        .table("routineRuns")
        .index("by_runId", (q) => q.eq("runId", runId))
        .first()
        .pipe(Effect.orDie);
      if (Option.isNone(runOpt)) return null;
      const run = runOpt.value;
      if (isTerminalRoutineRunState(run.state)) return run;

      const safeError = error.slice(0, 1000);
      const willRetry = retryable && run.attempt < run.maxAttempts;
      yield* writer
        .table("routineRuns")
        .patch(run._id, {
          ...(willRetry
            ? {
                state: "queued" as const,
                leaseExpiresMs: Math.max(
                  run.leaseExpiresMs,
                  now + ROUTINE_EXECUTION_LEASE_MS,
                ),
              }
            : {}),
          error: safeError,
          updatedMs: now,
        })
        .pipe(Effect.orDie);

      return yield* reader
        .table("routineRuns")
        .get(run._id)
        .pipe(Effect.orDie);
    }),
);

const scrubSecretFromMessage = (message: string, secret: string): string =>
  secret.length > 0 ? message.split(secret).join("[redacted]") : message;

const executeRoutineRunInternal = FunctionImpl.make(
  schema,
  projectWorkspaceSpec,
  "executeRoutineRunInternal",
  (args) =>
    Effect.gen(function* () {
      const { runMutation } = yield* MutationRunner;
      const begin = yield* runMutation(
        refs.internal.projectWorkspace.beginRoutineRunAttemptInternal,
        { runId: args.runId },
      ).pipe(Effect.orDie);

      if (!begin.proceed) {
        return {
          outcome: "skipped" as const,
          runId: args.runId,
          attempt: begin.attempt,
          ...(begin.reason !== undefined ? { reason: begin.reason } : {}),
        };
      }

      const secret = (process.env["OA_CONVEX_INTERNAL_SECRET"] ?? "").trim();
      if (secret.length === 0) {
        return {
          outcome: "unconfigured" as const,
          runId: args.runId,
          attempt: begin.attempt,
          reason: "internal_secret_unconfigured",
        };
      }

      const rawBaseUrl = (process.env["OA_APP_BASE_URL"] ?? "").trim();
      const baseUrl = (
        rawBaseUrl.length > 0 ? rawBaseUrl : DEFAULT_APP_BASE_URL
      ).replace(/\/+$/, "");
      const endpoint = `${baseUrl}/api/internal/projects/routines/tick`;

      const fetchResult = yield* Effect.promise(async () => {
        const controller = new AbortController();
        const timer = setTimeout(
          () => controller.abort(),
          ROUTINE_DISPATCH_TIMEOUT_MS,
        );
        try {
          const response = await fetch(endpoint, {
            method: "POST",
            headers: {
              "content-type": "application/json",
              "x-oa-convex-secret": secret,
              "x-idempotency-key": args.idempotencyKey,
            },
            body: JSON.stringify({
              routines: [
                {
                  runId: args.runId,
                  idempotencyKey: args.idempotencyKey,
                  scheduledSlotUtc: args.scheduledSlotUtc,
                  attempt: begin.attempt,
                  routineId: args.routineId,
                  projectId: args.projectId,
                  accountId: args.accountId,
                  name: args.name,
                  prompt: args.prompt,
                  cronExpression: args.cronExpression,
                  timezone: args.timezone,
                  nextRunMs: args.nextRunMs,
                },
              ],
            }),
            signal: controller.signal,
          });

          if (!response.ok) {
            const retryable =
              response.status === 408 ||
              response.status === 429 ||
              response.status >= 500;
            return {
              ok: false as const,
              retryable,
              error: `tick_http_${response.status}`,
              httpStatus: response.status,
            };
          }

          const payload = (await response.json().catch(() => null)) as Record<
            string,
            unknown
          > | null;
          const failedList =
            payload !== null && Array.isArray(payload["failed"])
              ? (payload["failed"] as Array<Record<string, unknown>>)
              : [];
          const dispatchedCount =
            payload !== null &&
            typeof payload["dispatched"] === "number" &&
            Number.isFinite(payload["dispatched"])
              ? payload["dispatched"]
              : 1;

          if (dispatchedCount <= 0 || failedList.length > 0) {
            const rawErr =
              failedList.length > 0 &&
              typeof failedList[0]?.["error"] === "string" &&
              failedList[0]["error"].trim().length > 0
                ? failedList[0]["error"].trim()
                : "tick_dispatch_failed";
            return {
              ok: false as const,
              retryable: true,
              error: scrubSecretFromMessage(rawErr, secret).slice(0, 240),
              httpStatus: response.status,
            };
          }

          const resultsList =
            payload !== null && Array.isArray(payload["results"])
              ? (payload["results"] as Array<Record<string, unknown>>)
              : [];
          const conversationId =
            resultsList.length > 0 &&
            typeof resultsList[0]?.["conversationId"] === "string" &&
            resultsList[0]["conversationId"].trim().length > 0
              ? resultsList[0]["conversationId"].trim()
              : payload !== null &&
                  typeof payload["conversationId"] === "string" &&
                  payload["conversationId"].trim().length > 0
                ? payload["conversationId"].trim()
                : undefined;

          return {
            ok: true as const,
            httpStatus: response.status,
            ...(conversationId !== undefined ? { conversationId } : {}),
          };
        } catch (err) {
          const isTimeout =
            err instanceof Error && err.name === "AbortError";
          return {
            ok: false as const,
            retryable: true,
            error: isTimeout ? "tick_timeout" : "tick_network_error",
          };
        } finally {
          clearTimeout(timer);
        }
      });

      if (!fetchResult.ok) {
        yield* runMutation(
          refs.internal.projectWorkspace.recordRoutineRunAttemptErrorInternal,
          {
            runId: args.runId,
            error: fetchResult.error,
            retryable: fetchResult.retryable,
          },
        ).pipe(Effect.orDie);

        if (fetchResult.retryable) {
          return yield* Effect.die(new Error(fetchResult.error));
        }
        return yield* Effect.die(new NonRetryableError(fetchResult.error));
      }

      const receiptSummary =
        fetchResult.conversationId !== undefined
          ? `Dispatched routine run (HTTP ${fetchResult.httpStatus}, thread ${fetchResult.conversationId})`
          : `Dispatched routine run (HTTP ${fetchResult.httpStatus})`;

      return {
        outcome: "succeeded" as const,
        runId: args.runId,
        attempt: begin.attempt,
        httpStatus: fetchResult.httpStatus,
        ...(fetchResult.conversationId !== undefined
          ? { conversationId: fetchResult.conversationId }
          : {}),
        receiptSummary,
      };
    }),
);

const onRoutineWorkCompleteInternal = FunctionImpl.make(
  schema,
  projectWorkspaceSpec,
  "onRoutineWorkCompleteInternal",
  ({ context, result, workId }) =>
    Effect.gen(function* () {
      const reader = yield* DatabaseReader;
      const writer = yield* DatabaseWriter;
      const now = Date.now();

      const runOpt = yield* reader
        .table("routineRuns")
        .index("by_runId", (q) => q.eq("runId", context.runId))
        .first()
        .pipe(Effect.orDie);
      if (Option.isNone(runOpt)) return null;

      const run = runOpt.value;
      // Ignore stale completion callbacks from superseded/recovered workpool jobs.
      if (run.workId !== undefined && run.workId !== workId) {
        return null;
      }
      if (isTerminalRoutineRunState(run.state)) {
        return null;
      }

      const [routineOpt, projectOpt] = yield* Effect.all([
        reader
          .table("projectRoutines")
          .index("by_routineId", (q) => q.eq("routineId", run.routineId))
          .first()
          .pipe(Effect.orDie),
        reader
          .table("projects")
          .index("by_projectId", (q) => q.eq("projectId", run.projectId))
          .first()
          .pipe(Effect.orDie),
      ]);

      if (result.kind === "success") {
        const ret =
          result.returnValue !== null &&
          typeof result.returnValue === "object"
            ? (result.returnValue as Record<string, unknown>)
            : null;
        const outcome =
          ret !== null && typeof ret["outcome"] === "string"
            ? ret["outcome"]
            : "succeeded";

        if (outcome === "skipped") {
          return null;
        }

        if (outcome === "unconfigured") {
          yield* writer
            .table("routineRuns")
            .patch(run._id, {
              state: "failed",
              error: "internal_secret_unconfigured",
              receiptSummary:
                "Dispatch skipped: OA_CONVEX_INTERNAL_SECRET is unconfigured",
              leaseExpiresMs: now,
              updatedMs: now,
            })
            .pipe(Effect.orDie);
          if (Option.isSome(routineOpt)) {
            yield* writer
              .table("projectRoutines")
              .patch(routineOpt.value._id, {
                lastStatus: "failed",
                updatedMs: now,
              })
              .pipe(Effect.orDie);
          }
          return null;
        }

        const conversationId =
          ret !== null &&
          typeof ret["conversationId"] === "string" &&
          ret["conversationId"].trim().length > 0
            ? ret["conversationId"].trim()
            : undefined;
        const receiptSummary =
          ret !== null &&
          typeof ret["receiptSummary"] === "string" &&
          ret["receiptSummary"].trim().length > 0
            ? ret["receiptSummary"].trim().slice(0, 500)
            : "Dispatched routine run";

        yield* writer
          .table("routineRuns")
          .patch(run._id, {
            state: "succeeded",
            ...(conversationId !== undefined ? { conversationId } : {}),
            receiptSummary,
            leaseExpiresMs: now,
            updatedMs: now,
          })
          .pipe(Effect.orDie);

        if (Option.isSome(routineOpt)) {
          yield* writer
            .table("projectRoutines")
            .patch(routineOpt.value._id, {
              lastRunMs: now,
              lastStatus: "succeeded",
              ...(conversationId !== undefined
                ? { lastSpawnedConversationId: conversationId }
                : {}),
              updatedMs: now,
            })
            .pipe(Effect.orDie);
        }

        return null;
      }

      if (result.kind === "canceled") {
        if (run.state !== "failed") {
          yield* writer
            .table("routineRuns")
            .patch(run._id, {
              state: "failed",
              error: run.error ?? "cancelled",
              leaseExpiresMs: now,
              updatedMs: now,
            })
            .pipe(Effect.orDie);
        }
        return null;
      }

      // Terminal failure after bounded retries exhausted (or NonRetryableError) -> dead_letter + alert
      const safeError = (
        run.error && run.error.trim().length > 0 ? run.error : result.error
      ).slice(0, 1000);
      const receiptSummary = `Exhausted ${run.attempt}/${run.maxAttempts} attempts: ${safeError.slice(0, 240)}`;

      yield* writer
        .table("routineRuns")
        .patch(run._id, {
          state: "dead_letter",
          error: safeError,
          receiptSummary,
          leaseExpiresMs: now,
          updatedMs: now,
        })
        .pipe(Effect.orDie);

      if (Option.isSome(routineOpt)) {
        yield* writer
          .table("projectRoutines")
          .patch(routineOpt.value._id, {
            lastRunMs: now,
            lastStatus: "dead_letter",
            updatedMs: now,
          })
          .pipe(Effect.orDie);
      }

      yield* recordActivity({
        projectId: run.projectId,
        teamId: Option.isSome(projectOpt) ? projectOpt.value.teamId : undefined,
        actorAccountId: run.accountId,
        action: "routine_dead_letter",
        summary: `Routine "${context.routineName}" moved to dead_letter after ${run.attempt}/${run.maxAttempts} attempts (run ${run.runId}): ${safeError.slice(0, 240)}`,
        createdMs: now,
      });

      return null;
    }),
);

const generateLibraryUploadUrlInternal = FunctionImpl.make(
  schema,
  projectWorkspaceSpec,
  "generateLibraryUploadUrlInternal",
  ({ accountId, projectId }) =>
    Effect.gen(function* () {
      yield* requireProjectWrite(accountId, projectId);
      const storage = yield* Storage;
      const url = yield* storage.generateUploadUrl;
      return url.toString();
    }),
);

const getLibraryBlobUrlInternal = FunctionImpl.make(
  schema,
  projectWorkspaceSpec,
  "getLibraryBlobUrlInternal",
  ({ accountId, projectId, storageId }) =>
    Effect.gen(function* () {
      const access = yield* findProjectAccessible(accountId, projectId);
      if (access === null) return null;
      const storage = yield* Storage;
      return yield* storage.getUrl(storageId).pipe(
        Effect.map((url) => url.toString()),
        Effect.catchTag("BlobNotFoundError", () => Effect.succeed(null)),
      );
    }),
);

const findPullRequestsByRepoInternal = FunctionImpl.make(
  schema,
  projectWorkspaceSpec,
  "findPullRequestsByRepoInternal",
  ({ branchName, prNumber, repoSlug }) =>
    Effect.gen(function* () {
      const reader = yield* DatabaseReader;
      const cleanRepo = repoSlug.trim();
      if (cleanRepo.length === 0) return [];
      const docs =
        prNumber !== undefined && Number.isFinite(prNumber) && prNumber > 0
          ? yield* reader
              .table("projectPullRequests")
              .index("by_repo_pr", (q) =>
                q.eq("repoSlug", cleanRepo).eq("prNumber", Math.floor(prNumber)),
              )
              .take(25)
              .pipe(Effect.orDie)
          : branchName !== undefined && branchName.trim().length > 0
            ? yield* reader
                .table("projectPullRequests")
                .index("by_repo_branch", (q) =>
                  q.eq("repoSlug", cleanRepo).eq("branchName", branchName.trim()),
                )
                .take(25)
                .pipe(Effect.orDie)
            : [];

      const out: Array<{
        readonly pr: (typeof docs)[number];
        readonly ownerAccountId: string;
      }> = [];
      for (const pr of docs) {
        const projectOpt = yield* reader
          .table("projects")
          .index("by_projectId", (q) => q.eq("projectId", pr.projectId))
          .first()
          .pipe(Effect.orDie);
        if (Option.isNone(projectOpt)) continue;
        const proj = projectOpt.value;
        if (proj.archived) continue;
        const ownerAccountId =
          proj.createdByAccountId && proj.createdByAccountId.trim().length > 0
            ? proj.createdByAccountId
            : proj.accountId;
        out.push({ pr, ownerAccountId });
      }
      return out;
    }),
);

const listMergeQueueCandidateProjectsInternal = FunctionImpl.make(
  schema,
  projectWorkspaceSpec,
  "listMergeQueueCandidateProjectsInternal",
  ({ limit }) =>
    Effect.gen(function* () {
      const reader = yield* DatabaseReader;
      const maxProjects =
        limit !== undefined && Number.isFinite(limit) && limit >= 1
          ? Math.min(Math.floor(limit), 50)
          : 20;

      const allPrs = yield* reader
        .table("projectPullRequests")
        .index("by_creation_time")
        .take(250)
        .pipe(Effect.orDie);

      const readyCountByProject = new Map<string, number>();
      for (const pr of allPrs) {
        if (
          pr.autoMerge === true &&
          pr.status === "approved" &&
          pr.ciFailed === 0 &&
          pr.ciInProgress === 0 &&
          pr.ciPassed > 0
        ) {
          readyCountByProject.set(
            pr.projectId,
            (readyCountByProject.get(pr.projectId) ?? 0) + 1,
          );
        }
      }

      const out: Array<{
        readonly projectId: string;
        readonly accountId: string;
        readonly readyPrCount: number;
      }> = [];

      for (const [projectId, readyPrCount] of readyCountByProject.entries()) {
        if (out.length >= maxProjects) break;
        const projectOpt = yield* reader
          .table("projects")
          .index("by_projectId", (q) => q.eq("projectId", projectId))
          .first()
          .pipe(Effect.orDie);
        if (Option.isNone(projectOpt)) continue;
        const proj = projectOpt.value;
        if (proj.archived || proj.paused === true) continue;
        const accountId =
          proj.createdByAccountId && proj.createdByAccountId.trim().length > 0
            ? proj.createdByAccountId
            : proj.accountId;
        out.push({ projectId, accountId, readyPrCount });
      }

      return out;
    }),
);

const MERGE_QUEUE_TICK_TIMEOUT_MS = 20_000;

const dispatchMergeQueueTickInternal = FunctionImpl.make(
  schema,
  projectWorkspaceSpec,
  "dispatchMergeQueueTickInternal",
  ({ limit }) =>
    Effect.gen(function* () {
      const { runQuery } = yield* QueryRunner;
      const projects = yield* runQuery(
        refs.internal.projectWorkspace.listMergeQueueCandidateProjectsInternal,
        limit !== undefined ? { limit } : {},
      ).pipe(Effect.orDie);

      if (projects.length === 0) {
        return {
          outcome: "idle" as const,
          checkedProjects: 0,
          dispatchedProjects: 0,
          mergedCount: 0,
        };
      }

      const secret = (process.env["OA_CONVEX_INTERNAL_SECRET"] ?? "").trim();
      if (secret.length === 0) {
        return {
          outcome: "unconfigured" as const,
          checkedProjects: projects.length,
          dispatchedProjects: 0,
          mergedCount: 0,
          reason: "internal_secret_unconfigured",
        };
      }

      const rawBaseUrl = (process.env["OA_APP_BASE_URL"] ?? "").trim();
      const baseUrl = (
        rawBaseUrl.length > 0 ? rawBaseUrl : DEFAULT_APP_BASE_URL
      ).replace(/\/+$/, "");
      const endpoint = `${baseUrl}/api/internal/projects/merge-queue/tick`;

      const fetchResult = yield* Effect.promise(async () => {
        const controller = new AbortController();
        const timer = setTimeout(
          () => controller.abort(),
          MERGE_QUEUE_TICK_TIMEOUT_MS,
        );
        try {
          const response = await fetch(endpoint, {
            method: "POST",
            headers: {
              "content-type": "application/json",
              "x-oa-convex-secret": secret,
            },
            body: JSON.stringify({
              projects: projects.map((p) => ({
                projectId: p.projectId,
                accountId: p.accountId,
              })),
            }),
            signal: controller.signal,
          });
          if (!response.ok) {
            return {
              ok: false as const,
              mergedCount: 0,
              dispatchedProjects: 0,
              reason: `merge_queue_tick_http_${response.status}`,
            };
          }
          const payload = (await response.json().catch(() => null)) as Record<
            string,
            unknown
          > | null;
          const mergedCount =
            payload !== null &&
            typeof payload["mergedCount"] === "number" &&
            Number.isFinite(payload["mergedCount"])
              ? payload["mergedCount"]
              : 0;
          const processedCount =
            payload !== null &&
            typeof payload["processedProjects"] === "number" &&
            Number.isFinite(payload["processedProjects"])
              ? payload["processedProjects"]
              : projects.length;
          return {
            ok: true as const,
            mergedCount,
            dispatchedProjects: processedCount,
          };
        } catch (err) {
          const isTimeout =
            err instanceof Error && err.name === "AbortError";
          return {
            ok: false as const,
            mergedCount: 0,
            dispatchedProjects: 0,
            reason: isTimeout ? "merge_queue_tick_timeout" : "merge_queue_tick_network_error",
          };
        } finally {
          clearTimeout(timer);
        }
      });

      if (!fetchResult.ok) {
        return {
          outcome: "failed" as const,
          checkedProjects: projects.length,
          dispatchedProjects: 0,
          mergedCount: 0,
          reason: scrubSecretFromMessage(fetchResult.reason, secret),
        };
      }

      return {
        outcome: "dispatched" as const,
        checkedProjects: projects.length,
        dispatchedProjects: fetchResult.dispatchedProjects,
        mergedCount: fetchResult.mergedCount,
      };
    }),
);

export default GroupImpl.make(schema, projectWorkspaceSpec)
  .pipe(
    Layer.provide(getWorkspace),
    Layer.provide(ensureCoordinator),
    Layer.provide(spawnThread),
    Layer.provide(updateThreadState),
    Layer.provide(upsertPullRequest),
    Layer.provide(updatePullRequest),
    Layer.provide(upsertLibraryItem),
    Layer.provide(addLibraryComment),
    Layer.provide(removeLibraryItem),
    Layer.provide(upsertRoutine),
    Layer.provide(listRoutineRuns),
    Layer.provide(toggleRoutine),
    Layer.provide(removeRoutine),
    Layer.provide(toggleConnector),
    Layer.provide(updateMemory),
  )
  .pipe(
    Layer.provide(getWorkspaceInternal),
    Layer.provide(ensureCoordinatorInternal),
    Layer.provide(spawnThreadInternal),
    Layer.provide(updateThreadStateInternal),
    Layer.provide(upsertPullRequestInternal),
    Layer.provide(updatePullRequestInternal),
    Layer.provide(upsertLibraryItemInternal),
    Layer.provide(addLibraryCommentInternal),
    Layer.provide(removeLibraryItemInternal),
    Layer.provide(upsertRoutineInternal),
    Layer.provide(listRoutineRunsInternal),
    Layer.provide(toggleRoutineInternal),
    Layer.provide(removeRoutineInternal),
    Layer.provide(recordRoutineRunInternal),
    Layer.provide(toggleConnectorInternal),
    Layer.provide(updateMemoryInternal),
  )
  .pipe(
    Layer.provide(claimDueRoutinesInternal),
    Layer.provide(reapExpiredRoutineLeasesInternal),
    Layer.provide(dispatchDueRoutinesInternal),
    Layer.provide(beginRoutineRunAttemptInternal),
    Layer.provide(recordRoutineRunAttemptErrorInternal),
    Layer.provide(executeRoutineRunInternal),
    Layer.provide(onRoutineWorkCompleteInternal),
  )
  .pipe(
    Layer.provide(generateLibraryUploadUrlInternal),
    Layer.provide(getLibraryBlobUrlInternal),
    Layer.provide(findPullRequestsByRepoInternal),
    Layer.provide(listMergeQueueCandidateProjectsInternal),
    Layer.provide(dispatchMergeQueueTickInternal),
    Layer.provide(RequireAccount),
    GroupImpl.finalize,
  );
