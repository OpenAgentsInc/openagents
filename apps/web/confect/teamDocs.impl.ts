/**
 * Team docs (docs/team-docs/README.md). The server is the single authority:
 * `pushSteps` checks the version, applies the steps to the stored document and
 * records them in one transaction.
 */
import { FunctionImpl, GroupImpl } from "@confect/server";
import {
  normalizeTeamDocMembers,
  normalizeTeamDocTitle,
  TEAM_DOC_JSON_MAX_BYTES,
  TEAM_DOC_STEPS_PER_PUSH_MAX,
  teamDocImageProblem,
  teamDocJsonByteLength,
  teamDocPermission,
} from "@openagentsinc/shared/team-doc-access";
import {
  EMPTY_TEAM_DOC_JSON,
  TEAM_DOC_RESET_STEP,
  TEAM_DOC_STEPS_KEPT,
  type TeamDocActorKind,
} from "@openagentsinc/shared/team-docs";

type ApplyTeamDocStepsResult =
  | { readonly ok: true; readonly docJson: string }
  | { readonly ok: false; readonly reason: string };

const parseTeamDocJson = (docJson: string): { readonly toJSON: () => unknown } => {
  const parsed: unknown = JSON.parse(docJson);
  if (
    typeof parsed !== "object" ||
    parsed === null ||
    Array.isArray(parsed) ||
    (parsed as { readonly type?: unknown }).type !== "doc"
  ) {
    throw new Error("invalid doc json");
  }
  return { toJSON: () => parsed };
};

const applyTeamDocSteps = (
  docJson: string,
  stepJsons: ReadonlyArray<string>,
): ApplyTeamDocStepsResult => {
  try {
    let current = JSON.stringify(parseTeamDocJson(docJson).toJSON());
    for (const stepJson of stepJsons) {
      const step: unknown = JSON.parse(stepJson);
      if (typeof step !== "object" || step === null || Array.isArray(step)) {
        return { ok: false, reason: "invalid step" };
      }
      const rec = step as { readonly docJson?: unknown };
      if (typeof rec.docJson === "string") {
        current = JSON.stringify(parseTeamDocJson(rec.docJson).toJSON());
      }
    }
    return { ok: true, docJson: current };
  } catch (error) {
    return { ok: false, reason: error instanceof Error ? error.message : "invalid step" };
  }
};

const diffTeamDocToSteps = (
  currentDocJson: string,
  targetDocJson: string,
): ReadonlyArray<string> => {
  const cur = JSON.stringify(parseTeamDocJson(currentDocJson).toJSON());
  const next = JSON.stringify(parseTeamDocJson(targetDocJson).toJSON());
  if (cur === next) return [];
  return [JSON.stringify({ stepType: "replaceDoc", docJson: next })];
};
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import type { Id } from "./_generated/id";
import schema from "./_generated/schema";
import {
  DatabaseReader,
  DatabaseWriter,
  Storage,
} from "./_generated/services";
import RequireAccount from "./middleware/RequireAccount.impl";
import { CurrentAccount } from "./middleware/RequireAccount.spec";
import type { TeamDocAccess } from "./shared/schemas";
import { findTeamRole } from "./shared/teamAccess";
import teamDocsSpec, {
  InvalidTeamDocError,
  TeamDocAccessDeniedError,
  TeamDocNotFoundError,
  type TeamDocDetailResult,
  type TeamDocImageResult,
  type TeamDocStepsSinceResult,
  type TeamDocSummaryResult,
} from "./teamDocs.spec";

const MAX_DOCS_LISTED = 500;
const MAX_PEOPLE = 200;
const MAX_CLIENT_ID_LENGTH = 200;
const MAX_ACTOR_META_LENGTH = 120;
/** Old steps deleted per push; more than a push can add, so the log shrinks. */
const PRUNE_BATCH = TEAM_DOC_STEPS_PER_PUSH_MAX * 2;

const newId = (prefix: string): string =>
  `${prefix}_${globalThis.crypto.randomUUID().replace(/-/g, "")}`;

const invalid = (reason: string) => InvalidTeamDocError.make({ reason });

const findDoc = (docId: string) =>
  Effect.gen(function* () {
    const reader = yield* DatabaseReader;
    return yield* reader
      .table("teamDocs")
      .index("by_docId", (q) => q.eq("docId", docId))
      .first()
      .pipe(Effect.orDie);
  });

/** The doc and what the caller may do with it; null when they cannot see it. */
const findVisibleDoc = (accountId: string, docId: string) =>
  Effect.gen(function* () {
    const found = yield* findDoc(docId);
    if (Option.isNone(found)) return null;
    const doc = found.value;
    const role = yield* findTeamRole(accountId, doc.teamId);
    const permission = teamDocPermission(doc, accountId, role);
    if (!permission.canRead) return null;
    return { doc, canWrite: permission.canWrite } as const;
  });

const requireVisibleDoc = (accountId: string, docId: string) =>
  Effect.gen(function* () {
    const visible = yield* findVisibleDoc(accountId, docId);
    if (visible === null) return yield* TeamDocNotFoundError.make({ docId });
    return visible;
  });

const requireWritableDoc = (accountId: string, docId: string) =>
  Effect.gen(function* () {
    const visible = yield* requireVisibleDoc(accountId, docId);
    if (!visible.canWrite) {
      return yield* TeamDocAccessDeniedError.make({
        reason: "Viewers cannot change docs.",
      });
    }
    return visible.doc;
  });

/** Display name or email of each member of a team, by account id. */
const memberNames = (teamId: string) =>
  Effect.gen(function* () {
    const reader = yield* DatabaseReader;
    const members = yield* reader
      .table("teamMembers")
      .index("by_team", (q) => q.eq("teamId", teamId))
      .collect()
      .pipe(Effect.orDie);
    const names = new Map<string, string>();
    for (const member of members) {
      const name = member.displayName ?? member.email;
      if (name !== undefined && name.length > 0) {
        names.set(member.accountId, name);
      }
    }
    return names;
  });

const requireTeamMembers = (
  teamId: string,
  accountIds: ReadonlyArray<string>,
) =>
  Effect.gen(function* () {
    if (accountIds.length > MAX_PEOPLE) {
      return yield* invalid(`A doc can list at most ${MAX_PEOPLE} people.`);
    }
    for (const accountId of accountIds) {
      const role = yield* findTeamRole(accountId, teamId);
      if (role === null) {
        return yield* invalid("Everyone listed must be a member of the team.");
      }
    }
    return accountIds;
  });

/** The document as stored: checked against the schema and within the limit. */
const OA_V2_CIPHERTEXT_PREFIX = "oa_v2:";
const MAX_ENCRYPTED_DOC_BYTES = TEAM_DOC_JSON_MAX_BYTES * 2;
const MAX_ENCRYPTED_TITLE_BYTES = 8_192;

const checkedDocJson = (docJson: string, allowEncrypted = false) =>
  Effect.gen(function* () {
    if (allowEncrypted && docJson.startsWith(OA_V2_CIPHERTEXT_PREFIX)) {
      if (teamDocJsonByteLength(docJson) > MAX_ENCRYPTED_DOC_BYTES) {
        return yield* invalid("The doc is too large.");
      }
      return docJson;
    }
    if (teamDocJsonByteLength(docJson) > TEAM_DOC_JSON_MAX_BYTES) {
      return yield* invalid("The doc is too large.");
    }
    const parsed = yield* Effect.try({
      try: () => JSON.stringify(parseTeamDocJson(docJson).toJSON()),
      catch: () => invalid("The content is not a valid doc."),
    });
    if (teamDocJsonByteLength(parsed) > TEAM_DOC_JSON_MAX_BYTES) {
      return yield* invalid("The doc is too large.");
    }
    return parsed;
  });

const checkedTitle = (rawTitle: string, allowEncrypted = false): string | null => {
  if (allowEncrypted && rawTitle.startsWith(OA_V2_CIPHERTEXT_PREFIX)) {
    return teamDocJsonByteLength(rawTitle) <= MAX_ENCRYPTED_TITLE_BYTES
      ? rawTitle
      : null;
  }
  return normalizeTeamDocTitle(rawTitle);
};

const toSummary = (
  doc: {
    readonly docId: string;
    readonly teamId: string;
    readonly title: string;
    readonly access: TeamDocAccess;
    readonly updatedMs: number;
    readonly updatedByAccountId: string;
  },
  names: ReadonlyMap<string, string>,
): TeamDocSummaryResult => ({
  docId: doc.docId,
  teamId: doc.teamId,
  title: doc.title,
  access: doc.access,
  updatedMs: doc.updatedMs,
  updatedByName: names.get(doc.updatedByAccountId) ?? null,
});

const blobUrl = (storageId: string) =>
  Effect.gen(function* () {
    const storage = yield* Storage;
    return yield* storage.getUrl(storageId as Id<"_storage">).pipe(
      Effect.map((url): string | null => url.toString()),
      Effect.catchTag("BlobNotFoundError", () => Effect.succeed(null)),
    );
  });

// ---- Operations, by account ----

const listForAccount = (accountId: string, teamId: string) =>
  Effect.gen(function* () {
    const role = yield* findTeamRole(accountId, teamId);
    if (role === null) return [];
    const reader = yield* DatabaseReader;
    const docs = yield* reader
      .table("teamDocs")
      .index("by_team_updated", (q) => q.eq("teamId", teamId), "desc")
      .take(MAX_DOCS_LISTED)
      .pipe(Effect.orDie);
    const names = yield* memberNames(teamId);
    const out: Array<TeamDocSummaryResult> = [];
    for (const doc of docs) {
      if (doc.archived === true) continue;
      if (!teamDocPermission(doc, accountId, role).canRead) continue;
      out.push(toSummary(doc, names));
    }
    return out;
  });

const getForAccount = (accountId: string, docId: string) =>
  Effect.gen(function* () {
    const visible = yield* findVisibleDoc(accountId, docId);
    if (visible === null) return null;
    const { canWrite, doc } = visible;
    const reader = yield* DatabaseReader;
    const imageDocs = yield* reader
      .table("teamDocImages")
      .index("by_doc", (q) => q.eq("docId", docId))
      .collect()
      .pipe(Effect.orDie);
    const images: Array<TeamDocImageResult> = [];
    for (const image of imageDocs) {
      const url = yield* blobUrl(image.storageId);
      if (url === null) continue;
      images.push({ imageId: image.imageId, url, mimeType: image.mimeType });
    }
    const names = yield* memberNames(doc.teamId);
    const detail: TeamDocDetailResult = {
      ...toSummary(doc, names),
      memberAccountIds: doc.memberAccountIds,
      docJson: doc.docJson,
      version: doc.version,
      canWrite,
      archived: doc.archived ?? false,
      createdByAccountId: doc.createdByAccountId,
      images,
    };
    return detail;
  });

const stepsSinceForAccount = (
  accountId: string,
  docId: string,
  version: number,
) =>
  Effect.gen(function* () {
    const { doc } = yield* requireVisibleDoc(accountId, docId);
    if (version >= doc.version) {
      const upToDate: TeamDocStepsSinceResult = {
        version: doc.version,
        steps: [],
      };
      return upToDate;
    }
    const reader = yield* DatabaseReader;
    const rows = yield* reader
      .table("teamDocSteps")
      .index(
        "by_doc_version",
        (q) => q.eq("docId", docId).gt("version", version),
        "asc",
      )
      .take(TEAM_DOC_STEPS_KEPT)
      .pipe(Effect.orDie);
    const last = rows[rows.length - 1];
    const complete =
      rows[0]?.version === version + 1 && last?.version === doc.version;
    // The log no longer reaches back to the caller's version: reload.
    const result: TeamDocStepsSinceResult = complete
      ? {
          version: doc.version,
          steps: rows.map((row) => ({
            version: row.version,
            stepJson: row.stepJson,
            clientId: row.clientId,
            ...(row.actorKind !== undefined ? { actorKind: row.actorKind } : {}),
            ...(row.actorLabel !== undefined
              ? { actorLabel: row.actorLabel }
              : {}),
            ...(row.agentRunId !== undefined
              ? { agentRunId: row.agentRunId }
              : {}),
          })),
        }
      : {
          version: doc.version,
          steps: [
            {
              version: doc.version,
              stepJson: TEAM_DOC_RESET_STEP,
              clientId: "",
            },
          ],
        };
    return result;
  });

const pruneSteps = (docId: string, version: number) =>
  Effect.gen(function* () {
    const cutoff = version - TEAM_DOC_STEPS_KEPT;
    if (cutoff <= 0) return;
    const reader = yield* DatabaseReader;
    const writer = yield* DatabaseWriter;
    const old = yield* reader
      .table("teamDocSteps")
      .index(
        "by_doc_version",
        (q) => q.eq("docId", docId).lte("version", cutoff),
        "asc",
      )
      .take(PRUNE_BATCH)
      .pipe(Effect.orDie);
    for (const row of old) {
      yield* writer.table("teamDocSteps").delete(row._id).pipe(Effect.orDie);
    }
  });

const pushStepsForAccount = (params: {
  readonly accountId: string;
  readonly docId: string;
  readonly version: number;
  readonly steps: ReadonlyArray<string>;
  readonly clientId: string;
  readonly actorKind?: TeamDocActorKind | undefined;
  readonly actorLabel?: string | undefined;
  readonly agentRunId?: string | undefined;
}) =>
  Effect.gen(function* () {
    const doc = yield* requireWritableDoc(params.accountId, params.docId);
    if (params.steps.length > TEAM_DOC_STEPS_PER_PUSH_MAX) {
      return yield* invalid(
        `Send at most ${TEAM_DOC_STEPS_PER_PUSH_MAX} steps at a time.`,
      );
    }
    if (params.clientId.length > MAX_CLIENT_ID_LENGTH) {
      return yield* invalid("The client id is too long.");
    }
    const actorLabel = params.actorLabel?.trim();
    const agentRunId = params.agentRunId?.trim();
    if (actorLabel !== undefined && actorLabel.length > MAX_ACTOR_META_LENGTH) {
      return yield* invalid("The actor label is too long.");
    }
    if (agentRunId !== undefined && agentRunId.length > MAX_ACTOR_META_LENGTH) {
      return yield* invalid("The agent run id is too long.");
    }
    if (params.version !== doc.version) {
      return { ok: false, version: doc.version };
    }
    if (params.steps.length === 0) {
      return { ok: true, version: doc.version };
    }
    for (const stepJson of params.steps) {
      if (teamDocJsonByteLength(stepJson) > TEAM_DOC_JSON_MAX_BYTES) {
        return yield* invalid("The doc is too large.");
      }
    }
    const applied = applyTeamDocSteps(doc.docJson, params.steps);
    if (!applied.ok) {
      return yield* invalid(`The change does not apply: ${applied.reason}`);
    }
    if (teamDocJsonByteLength(applied.docJson) > TEAM_DOC_JSON_MAX_BYTES) {
      return yield* invalid("The doc is too large.");
    }
    const writer = yield* DatabaseWriter;
    const now = Date.now();
    let version = doc.version;
    for (const stepJson of params.steps) {
      version += 1;
      yield* writer
        .table("teamDocSteps")
        .insert({
          docId: doc.docId,
          version,
          stepJson,
          clientId: params.clientId,
          accountId: params.accountId,
          ...(params.actorKind !== undefined
            ? { actorKind: params.actorKind }
            : {}),
          ...(actorLabel !== undefined && actorLabel.length > 0
            ? { actorLabel }
            : {}),
          ...(agentRunId !== undefined && agentRunId.length > 0
            ? { agentRunId }
            : {}),
          createdMs: now,
        })
        .pipe(Effect.orDie);
    }
    yield* writer
      .table("teamDocs")
      .patch(doc._id, {
        docJson: applied.docJson,
        version,
        updatedMs: now,
        updatedByAccountId: params.accountId,
      })
      .pipe(Effect.orDie);
    yield* pruneSteps(doc.docId, version);
    return { ok: true, version };
  });

const createForAccount = (params: {
  readonly accountId: string;
  readonly teamId: string;
  readonly title: string;
  readonly access: TeamDocAccess;
  readonly memberAccountIds: ReadonlyArray<string>;
  readonly docId?: string | undefined;
  readonly docJson?: string | undefined;
  readonly allowEncrypted?: boolean | undefined;
}) =>
  Effect.gen(function* () {
    const role = yield* findTeamRole(params.accountId, params.teamId);
    if (role === null) {
      return yield* TeamDocAccessDeniedError.make({
        reason: "Not a member of this team.",
      });
    }
    if (role === "viewer") {
      return yield* TeamDocAccessDeniedError.make({
        reason: "Viewers cannot create docs.",
      });
    }
    const title = checkedTitle(params.title, params.allowEncrypted === true);
    if (title === null) {
      return yield* invalid("A title must be 1 to 120 characters.");
    }
    const memberAccountIds = yield* requireTeamMembers(
      params.teamId,
      normalizeTeamDocMembers(
        params.access,
        params.memberAccountIds,
        params.accountId,
      ),
    );
    const docJson =
      params.docJson === undefined
        ? EMPTY_TEAM_DOC_JSON
        : yield* checkedDocJson(params.docJson, params.allowEncrypted === true);
    const writer = yield* DatabaseWriter;
    const now = Date.now();
    const docId =
      params.docId && params.docId.trim().length > 0
        ? params.docId.trim()
        : newId("doc");
    yield* writer
      .table("teamDocs")
      .insert({
        docId,
        teamId: params.teamId,
        title,
        access: params.access,
        memberAccountIds: [...memberAccountIds],
        docJson,
        version: 0,
        createdByAccountId: params.accountId,
        updatedByAccountId: params.accountId,
        createdMs: now,
        updatedMs: now,
      })
      .pipe(Effect.orDie);
    return { docId };
  });

const updateForAccount = (params: {
  readonly accountId: string;
  readonly docId: string;
  readonly title?: string | undefined;
  readonly access?: TeamDocAccess | undefined;
  readonly memberAccountIds?: ReadonlyArray<string> | undefined;
  readonly archived?: boolean | undefined;
  readonly allowEncrypted?: boolean | undefined;
}) =>
  Effect.gen(function* () {
    const doc = yield* requireWritableDoc(params.accountId, params.docId);
    let title = doc.title;
    if (params.title !== undefined) {
      const clean = checkedTitle(params.title, params.allowEncrypted === true);
      if (clean === null) {
        return yield* invalid("A title must be 1 to 120 characters.");
      }
      title = clean;
    }
    const access = params.access ?? doc.access;
    let memberAccountIds: ReadonlyArray<string> = doc.memberAccountIds;
    if (params.access !== undefined || params.memberAccountIds !== undefined) {
      memberAccountIds = yield* requireTeamMembers(
        doc.teamId,
        normalizeTeamDocMembers(
          access,
          params.memberAccountIds ?? doc.memberAccountIds,
          doc.createdByAccountId,
        ),
      );
    }
    const writer = yield* DatabaseWriter;
    yield* writer
      .table("teamDocs")
      .patch(doc._id, {
        title,
        access,
        memberAccountIds: [...memberAccountIds],
        ...(params.archived !== undefined ? { archived: params.archived } : {}),
        updatedMs: Date.now(),
        updatedByAccountId: params.accountId,
      })
      .pipe(Effect.orDie);
    return { ok: true };
  });

const replaceContentForAccount = (
  accountId: string,
  docId: string,
  docJson: string,
  allowEncrypted = false,
) =>
  Effect.gen(function* () {
    const doc = yield* requireWritableDoc(accountId, docId);
    const checked = yield* checkedDocJson(docJson, allowEncrypted);
    const writer = yield* DatabaseWriter;
    const now = Date.now();
    const version = doc.version + 1;
    yield* writer
      .table("teamDocSteps")
      .insert({
        docId,
        version,
        stepJson: TEAM_DOC_RESET_STEP,
        clientId: "",
        accountId,
        createdMs: now,
      })
      .pipe(Effect.orDie);
    yield* writer
      .table("teamDocs")
      .patch(doc._id, {
        docJson: checked,
        version,
        updatedMs: now,
        updatedByAccountId: accountId,
      })
      .pipe(Effect.orDie);
    yield* pruneSteps(docId, version);
    return { ok: true, version };
  });

/**
 * Non-locking edit: diffs the current authoritative doc against `docJson`
 * inside one transaction and appends real ProseMirror steps (not `"reset"`),
 * so concurrent human editors rebase cleanly without losing typed text.
 */
const applyEditForAccount = (params: {
  readonly accountId: string;
  readonly docId: string;
  readonly docJson: string;
  readonly clientId?: string | undefined;
  readonly actorKind?: TeamDocActorKind | undefined;
  readonly actorLabel?: string | undefined;
  readonly agentRunId?: string | undefined;
}) =>
  Effect.gen(function* () {
    const doc = yield* requireWritableDoc(params.accountId, params.docId);
    const checked = yield* checkedDocJson(params.docJson);
    const steps = yield* Effect.try({
      try: () => diffTeamDocToSteps(doc.docJson, checked),
      catch: () => invalid("Could not compute document edit steps."),
    });
    if (steps.length === 0) {
      return { ok: true, version: doc.version, stepsApplied: 0 };
    }
    const clientId = (params.clientId ?? "agent").trim() || "agent";
    const pushed = yield* pushStepsForAccount({
      accountId: params.accountId,
      docId: params.docId,
      version: doc.version,
      steps,
      clientId,
      actorKind: params.actorKind ?? "agent",
      actorLabel: params.actorLabel,
      agentRunId: params.agentRunId,
    });
    return {
      ok: pushed.ok,
      version: pushed.version,
      stepsApplied: pushed.ok ? steps.length : 0,
    };
  });

const generateImageUploadUrlForAccount = (accountId: string, docId: string) =>
  Effect.gen(function* () {
    yield* requireWritableDoc(accountId, docId);
    const storage = yield* Storage;
    const url = yield* storage.generateUploadUrl;
    return { uploadUrl: url.toString() };
  });

const attachImageForAccount = (params: {
  readonly accountId: string;
  readonly docId: string;
  readonly storageId: string;
  readonly mimeType: string;
  readonly byteLength: number;
}) =>
  Effect.gen(function* () {
    const doc = yield* requireWritableDoc(params.accountId, params.docId);
    const callerProblem = teamDocImageProblem(
      params.mimeType.trim().toLowerCase(),
      params.byteLength,
    );
    if (callerProblem !== null) return yield* invalid(callerProblem);
    const reader = yield* DatabaseReader;
    const storedMeta = yield* reader
      .table("_storage")
      .get(params.storageId as Id<"_storage">)
      .pipe(
        Effect.catchTag("GetByIdFailure", () => Effect.succeed(null)),
        Effect.orDie,
      );
    if (storedMeta === null) {
      return yield* invalid("The upload was not found.");
    }
    // Enforce authoritative _storage metadata instead of trusting caller-reported size or MIME type.
    const authoritativeByteLength = storedMeta.size;
    const authoritativeMimeType =
      storedMeta.contentType !== undefined &&
      storedMeta.contentType.trim().length > 0
        ? storedMeta.contentType.split(";")[0]!.trim().toLowerCase()
        : params.mimeType.trim().toLowerCase();
    const problem = teamDocImageProblem(
      authoritativeMimeType,
      authoritativeByteLength,
    );
    if (problem !== null) return yield* invalid(problem);
    const url = yield* blobUrl(params.storageId);
    if (url === null) return yield* invalid("The upload was not found.");
    const writer = yield* DatabaseWriter;
    const imageId = newId("img");
    yield* writer
      .table("teamDocImages")
      .insert({
        imageId,
        docId: doc.docId,
        teamId: doc.teamId,
        storageId: params.storageId,
        mimeType: authoritativeMimeType,
        byteLength: authoritativeByteLength,
        createdByAccountId: params.accountId,
        createdMs: Date.now(),
      })
      .pipe(Effect.orDie);
    return { imageId, url };
  });

// ---- Public ----

const list = FunctionImpl.make(schema, teamDocsSpec, "list", ({ teamId }) =>
  Effect.gen(function* () {
    const account = yield* CurrentAccount;
    return yield* listForAccount(account.accountId, teamId);
  }),
);

const get = FunctionImpl.make(schema, teamDocsSpec, "get", ({ docId }) =>
  Effect.gen(function* () {
    const account = yield* CurrentAccount;
    return yield* getForAccount(account.accountId, docId);
  }),
);

const stepsSince = FunctionImpl.make(
  schema,
  teamDocsSpec,
  "stepsSince",
  ({ docId, version }) =>
    Effect.gen(function* () {
      const account = yield* CurrentAccount;
      return yield* stepsSinceForAccount(account.accountId, docId, version);
    }),
);

const pushSteps = FunctionImpl.make(
  schema,
  teamDocsSpec,
  "pushSteps",
  ({ actorKind, actorLabel, agentRunId, clientId, docId, steps, version }) =>
    Effect.gen(function* () {
      const account = yield* CurrentAccount;
      return yield* pushStepsForAccount({
        accountId: account.accountId,
        docId,
        version,
        steps,
        clientId,
        actorKind,
        actorLabel,
        agentRunId,
      });
    }),
);

const create = FunctionImpl.make(
  schema,
  teamDocsSpec,
  "create",
  ({ access, memberAccountIds, teamId, title }) =>
    Effect.gen(function* () {
      const account = yield* CurrentAccount;
      return yield* createForAccount({
        accountId: account.accountId,
        teamId,
        title,
        access,
        memberAccountIds,
      });
    }),
);

const update = FunctionImpl.make(
  schema,
  teamDocsSpec,
  "update",
  ({ access, archived, docId, memberAccountIds, title }) =>
    Effect.gen(function* () {
      const account = yield* CurrentAccount;
      return yield* updateForAccount({
        accountId: account.accountId,
        docId,
        title,
        access,
        memberAccountIds,
        archived,
      });
    }),
);

const replaceContent = FunctionImpl.make(
  schema,
  teamDocsSpec,
  "replaceContent",
  ({ docId, docJson }) =>
    Effect.gen(function* () {
      const account = yield* CurrentAccount;
      return yield* replaceContentForAccount(account.accountId, docId, docJson);
    }),
);

const applyEdit = FunctionImpl.make(
  schema,
  teamDocsSpec,
  "applyEdit",
  ({ actorKind, actorLabel, agentRunId, clientId, docId, docJson }) =>
    Effect.gen(function* () {
      const account = yield* CurrentAccount;
      return yield* applyEditForAccount({
        accountId: account.accountId,
        docId,
        docJson,
        clientId,
        actorKind,
        actorLabel,
        agentRunId,
      });
    }),
);

const generateImageUploadUrl = FunctionImpl.make(
  schema,
  teamDocsSpec,
  "generateImageUploadUrl",
  ({ docId }) =>
    Effect.gen(function* () {
      const account = yield* CurrentAccount;
      return yield* generateImageUploadUrlForAccount(account.accountId, docId);
    }),
);

const attachImage = FunctionImpl.make(
  schema,
  teamDocsSpec,
  "attachImage",
  ({ byteLength, docId, mimeType, storageId }) =>
    Effect.gen(function* () {
      const account = yield* CurrentAccount;
      return yield* attachImageForAccount({
        accountId: account.accountId,
        docId,
        storageId,
        mimeType,
        byteLength,
      });
    }),
);

// ---- Internal twins ----

const listInternal = FunctionImpl.make(
  schema,
  teamDocsSpec,
  "listInternal",
  ({ accountId, teamId }) => listForAccount(accountId, teamId),
);

const getInternal = FunctionImpl.make(
  schema,
  teamDocsSpec,
  "getInternal",
  ({ accountId, docId }) => getForAccount(accountId, docId),
);

const stepsSinceInternal = FunctionImpl.make(
  schema,
  teamDocsSpec,
  "stepsSinceInternal",
  ({ accountId, docId, version }) =>
    stepsSinceForAccount(accountId, docId, version),
);

const pushStepsInternal = FunctionImpl.make(
  schema,
  teamDocsSpec,
  "pushStepsInternal",
  ({
    accountId,
    actorKind,
    actorLabel,
    agentRunId,
    clientId,
    docId,
    steps,
    version,
  }) =>
    pushStepsForAccount({
      accountId,
      docId,
      version,
      steps,
      clientId,
      actorKind,
      actorLabel,
      agentRunId,
    }),
);

const commitEncryptedStepsForAccount = (params: {
  readonly accountId: string;
  readonly docId: string;
  readonly expectedVersion: number;
  readonly newDocJson: string;
  readonly encryptedSteps: ReadonlyArray<string>;
  readonly clientId: string;
  readonly actorKind?: TeamDocActorKind | undefined;
  readonly actorLabel?: string | undefined;
  readonly agentRunId?: string | undefined;
}) =>
  Effect.gen(function* () {
    const doc = yield* requireWritableDoc(params.accountId, params.docId);
    if (params.encryptedSteps.length > TEAM_DOC_STEPS_PER_PUSH_MAX) {
      return yield* invalid(
        `Send at most ${TEAM_DOC_STEPS_PER_PUSH_MAX} steps at a time.`,
      );
    }
    if (params.clientId.length > MAX_CLIENT_ID_LENGTH) {
      return yield* invalid("The client id is too long.");
    }
    const actorLabel = params.actorLabel?.trim();
    const agentRunId = params.agentRunId?.trim();
    if (actorLabel !== undefined && actorLabel.length > MAX_ACTOR_META_LENGTH) {
      return yield* invalid("The actor label is too long.");
    }
    if (agentRunId !== undefined && agentRunId.length > MAX_ACTOR_META_LENGTH) {
      return yield* invalid("The agent run id is too long.");
    }
    if (params.expectedVersion !== doc.version) {
      return { ok: false, version: doc.version };
    }
    if (params.encryptedSteps.length === 0) {
      return { ok: true, version: doc.version };
    }
    const checked = yield* checkedDocJson(params.newDocJson, true);
    const writer = yield* DatabaseWriter;
    const now = Date.now();
    let version = doc.version;
    for (const stepJson of params.encryptedSteps) {
      if (teamDocJsonByteLength(stepJson) > MAX_ENCRYPTED_DOC_BYTES) {
        return yield* invalid("The doc is too large.");
      }
      version += 1;
      yield* writer
        .table("teamDocSteps")
        .insert({
          docId: doc.docId,
          version,
          stepJson,
          clientId: params.clientId,
          accountId: params.accountId,
          ...(params.actorKind !== undefined
            ? { actorKind: params.actorKind }
            : {}),
          ...(actorLabel !== undefined && actorLabel.length > 0
            ? { actorLabel }
            : {}),
          ...(agentRunId !== undefined && agentRunId.length > 0
            ? { agentRunId }
            : {}),
          createdMs: now,
        })
        .pipe(Effect.orDie);
    }
    yield* writer
      .table("teamDocs")
      .patch(doc._id, {
        docJson: checked,
        version,
        updatedMs: now,
        updatedByAccountId: params.accountId,
      })
      .pipe(Effect.orDie);
    yield* pruneSteps(doc.docId, version);
    return { ok: true, version };
  });

const createInternal = FunctionImpl.make(
  schema,
  teamDocsSpec,
  "createInternal",
  ({ access, accountId, docId, docJson, memberAccountIds, teamId, title }) =>
    createForAccount({
      accountId,
      teamId,
      title,
      access,
      memberAccountIds,
      docId,
      docJson,
      allowEncrypted: true,
    }),
);

const commitEncryptedStepsInternal = FunctionImpl.make(
  schema,
  teamDocsSpec,
  "commitEncryptedStepsInternal",
  (args) => commitEncryptedStepsForAccount(args),
);

const updateInternal = FunctionImpl.make(
  schema,
  teamDocsSpec,
  "updateInternal",
  ({ access, accountId, archived, docId, memberAccountIds, title }) =>
    updateForAccount({
      accountId,
      docId,
      title,
      access,
      memberAccountIds,
      archived,
      allowEncrypted: true,
    }),
);

const replaceContentInternal = FunctionImpl.make(
  schema,
  teamDocsSpec,
  "replaceContentInternal",
  ({ accountId, docId, docJson }) =>
    replaceContentForAccount(accountId, docId, docJson, true),
);

const applyEditInternal = FunctionImpl.make(
  schema,
  teamDocsSpec,
  "applyEditInternal",
  ({
    accountId,
    actorKind,
    actorLabel,
    agentRunId,
    clientId,
    docId,
    docJson,
  }) =>
    applyEditForAccount({
      accountId,
      docId,
      docJson,
      clientId,
      actorKind,
      actorLabel,
      agentRunId,
    }),
);

const generateImageUploadUrlInternal = FunctionImpl.make(
  schema,
  teamDocsSpec,
  "generateImageUploadUrlInternal",
  ({ accountId, docId }) => generateImageUploadUrlForAccount(accountId, docId),
);

const attachImageInternal = FunctionImpl.make(
  schema,
  teamDocsSpec,
  "attachImageInternal",
  ({ accountId, byteLength, docId, mimeType, storageId }) =>
    attachImageForAccount({
      accountId,
      docId,
      storageId,
      mimeType,
      byteLength,
    }),
);

export default GroupImpl.make(schema, teamDocsSpec)
  .pipe(
    Layer.provide(list),
    Layer.provide(get),
    Layer.provide(stepsSince),
    Layer.provide(pushSteps),
    Layer.provide(create),
    Layer.provide(update),
    Layer.provide(replaceContent),
    Layer.provide(applyEdit),
    Layer.provide(generateImageUploadUrl),
    Layer.provide(attachImage),
  )
  .pipe(
    Layer.provide(listInternal),
    Layer.provide(getInternal),
    Layer.provide(stepsSinceInternal),
    Layer.provide(pushStepsInternal),
    Layer.provide(createInternal),
    Layer.provide(commitEncryptedStepsInternal),
    Layer.provide(updateInternal),
    Layer.provide(replaceContentInternal),
    Layer.provide(applyEditInternal),
    Layer.provide(generateImageUploadUrlInternal),
    Layer.provide(attachImageInternal),
    Layer.provide(RequireAccount),
    GroupImpl.finalize,
  );
