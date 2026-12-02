import { MiddlewareImpl } from "@confect/server";
import type { UserIdentity } from "convex/server";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import refs from "../_generated/refs";
import schema from "../_generated/schema";
import { Auth, DatabaseReader, QueryRunner } from "../_generated/services";
import RequireAccount, {
  CurrentAccount,
  type CurrentAccountShape,
  SessionRevokedError,
  UnauthenticatedError,
} from "./RequireAccount.spec";

const parseIdentity = (
  identity: UserIdentity,
): Effect.Effect<CurrentAccountShape, UnauthenticatedError> => {
  const accountId = identity.subject;
  if (
    typeof accountId !== "string" ||
    (!accountId.startsWith("acct_") && !accountId.startsWith("wos_"))
  ) {
    return Effect.fail(
      UnauthenticatedError.make({ reason: "invalid_account_subject" }),
    );
  }

  const raw = identity as Record<string, unknown>;
  const sid = typeof raw["sid"] === "string" ? raw["sid"] : "";
  const trust =
    typeof raw["trust"] === "string" && raw["trust"].length > 0
      ? raw["trust"]
      : "L1";
  const email =
    typeof identity.email === "string" && identity.email.length > 0
      ? identity.email
      : undefined;
  const rawOrgId = raw["orgId"] ?? raw["org_id"];
  const orgId =
    typeof rawOrgId === "string" && rawOrgId.length > 0 ? rawOrgId : undefined;

  return Effect.succeed({
    accountId,
    sid,
    trust,
    ...(email !== undefined ? { email } : {}),
    ...(orgId !== undefined ? { orgId } : {}),
  });
};

const resolveInTransaction = Effect.gen(function* () {
  const auth = yield* Auth;
  const reader = yield* DatabaseReader;

  const identity = yield* auth.getUserIdentity.pipe(
    Effect.mapError(() =>
      UnauthenticatedError.make({ reason: "missing_identity" }),
    ),
  );
  const account = yield* parseIdentity(identity);

  if (account.sid.length > 0) {
    const revoked = yield* reader
      .table("revokedSessions")
      .index("by_sid", (q) => q.eq("sid", account.sid))
      .first()
      .pipe(Effect.orDie);

    if (Option.isSome(revoked)) {
      return yield* SessionRevokedError.make({
        sid: account.sid,
        revokedAtMs: revoked.value.revokedAtMs,
      });
    }
  }

  return account;
});

const resolveInAction = Effect.gen(function* () {
  const auth = yield* Auth;
  const { runQuery } = yield* QueryRunner;

  const identity = yield* auth.getUserIdentity.pipe(
    Effect.mapError(() =>
      UnauthenticatedError.make({ reason: "missing_identity" }),
    ),
  );
  const account = yield* parseIdentity(identity);

  if (account.sid.length > 0) {
    const revokedAtMs = yield* runQuery(
      refs.internal.accounts.checkSessionRevoked,
      { sid: account.sid },
    ).pipe(Effect.orDie);

    if (revokedAtMs !== null) {
      return yield* SessionRevokedError.make({
        sid: account.sid,
        revokedAtMs,
      });
    }
  }

  return account;
});

export default MiddlewareImpl.makeByFunctionType(schema, RequireAccount, {
  query: (effect) =>
    Effect.provideServiceEffect(effect, CurrentAccount, resolveInTransaction),
  mutation: (effect) =>
    Effect.provideServiceEffect(effect, CurrentAccount, resolveInTransaction),
  action: (effect) =>
    Effect.provideServiceEffect(effect, CurrentAccount, resolveInAction),
});
