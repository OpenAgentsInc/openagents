import * as Schema from "effect/Schema";
import { CC_TIME_MAX, sha256Hex, utf8ByteLength } from "./schemas";

// ---- Constants (faithful to coax/lib/agent/engine/memory.coax & openagents/core/memory.coax) ----

export const MEMORY_GENESIS_DIGEST = "0".repeat(64);
export const MEMORY_UNBOUNDED_UNTIL_MS = CC_TIME_MAX;
export const MEMORY_MAX_KEY_LEN = 200;
export const MEMORY_MAX_OWNER_KEY_LEN = 200;
export const MEMORY_MAX_TEXT_LEN = 16_000;
export const MEMORY_MAX_SOURCE_REF_LEN = 512;
export const MEMORY_DEFAULT_SEARCH_LIMIT = 50;
export const MEMORY_MAX_SEARCH_LIMIT = 200;

// ---- Schemas ----

export const MemoryScopeSchema = Schema.Literals([
  "session",
  "user",
  "project",
  "team",
]);
export type MemoryScope = typeof MemoryScopeSchema.Type;

export const MemoryOpSchema = Schema.Literals(["remember", "revise", "forget"]);
export type MemoryOp = typeof MemoryOpSchema.Type;

export const MemoryReasonSchema = Schema.Literals([
  "none",
  "correction",
  "update",
  "resolve",
]);
export type MemoryReason = typeof MemoryReasonSchema.Type;

export const MemoryReviseReasonSchema = Schema.Literals([
  "correction",
  "update",
  "resolve",
]);
export type MemoryReviseReason = typeof MemoryReviseReasonSchema.Type;

export const MemorySourceKindSchema = Schema.Literals(["event", "cite"]);
export type MemorySourceKind = typeof MemorySourceKindSchema.Type;

export const MemoryFactStateSchema = Schema.Literals([
  "current",
  "conflict",
  "superseded",
  "forgotten",
]);
export type MemoryFactState = typeof MemoryFactStateSchema.Type;

export const MemoryVerifyStatusSchema = Schema.Literals([
  "ok",
  "shape",
  "sequence",
  "link",
  "content",
  "digest",
  "redacted",
  "exposed",
]);
export type MemoryVerifyStatus = typeof MemoryVerifyStatusSchema.Type;

export const MemoryScopeTargetSchema = Schema.Struct({
  scope: MemoryScopeSchema,
  ownerKey: Schema.String,
});
export type MemoryScopeTarget = typeof MemoryScopeTargetSchema.Type;

export const MemoryConflictVersionSchema = Schema.Struct({
  factId: Schema.String,
  version: Schema.Number,
  text: Schema.String,
  eventSeq: Schema.Number,
  updatedMs: Schema.Number,
});
export type MemoryConflictVersion = typeof MemoryConflictVersionSchema.Type;

export const MemoryConflictSummarySchema = Schema.Struct({
  scope: MemoryScopeSchema,
  ownerKey: Schema.String,
  key: Schema.String,
  versions: Schema.Array(MemoryConflictVersionSchema),
});
export type MemoryConflictSummary = typeof MemoryConflictSummarySchema.Type;

export const MemoryChainVerificationSchema = Schema.Struct({
  ok: Schema.Boolean,
  status: MemoryVerifyStatusSchema,
  index: Schema.Number,
  checkedCount: Schema.Number,
  redactedCount: Schema.Number,
  headDigest: Schema.String,
  scope: MemoryScopeSchema,
  ownerKey: Schema.String,
  reason: Schema.optional(Schema.String),
});
export type MemoryChainVerification = typeof MemoryChainVerificationSchema.Type;

// ---- Fail-Closed Secret Scanner (matching openagents/core/memory.coax) ----

interface SecretRule {
  readonly name: string;
  readonly pattern: RegExp;
}

const SECRET_RULES: ReadonlyArray<SecretRule> = [
  {
    name: "pem_private_key",
    pattern: /-----BEGIN\s+[A-Z0-9 -]*PRIVATE\s+KEY-----/i,
  },
  {
    name: "pem_private_key_header",
    pattern: /-----BEGIN\s+(?:RSA|EC|DSA|OPENSSH|ENCRYPTED|PGP)\s+PRIVATE\s+KEY/i,
  },
  {
    name: "anthropic_api_key",
    pattern: /(?<![A-Za-z0-9_-])sk-ant-[A-Za-z0-9_-]*/,
  },
  {
    name: "stripe_api_key",
    pattern: /(?<![A-Za-z0-9_])(?:sk|rk)_(?:live|test)_[A-Za-z0-9_]*/,
  },
  {
    name: "provider_api_key_prefixed",
    pattern: /(?<![A-Za-z0-9_-])sk-(?:proj|live|test|or|svcacct|admin)-[A-Za-z0-9_-]*/,
  },
  {
    name: "provider_api_key",
    pattern: /(?<![A-Za-z0-9_-])sk-[A-Za-z0-9_-]{8,}\b/,
  },
  {
    name: "aws_access_key",
    pattern: /(?<![A-Za-z0-9])AKIA[0-9A-Z]{0,20}(?![a-z])/,
  },
  {
    name: "aws_sts_key",
    pattern: /(?<![A-Za-z0-9])ASIA[0-9A-Z]{16}(?![A-Za-z0-9])/,
  },
  {
    name: "github_token",
    pattern:
      /(?<![A-Za-z0-9_])(?:ghp_|gho_|ghu_|ghs_|ghr_|github_pat_)[A-Za-z0-9_]*/,
  },
  {
    name: "slack_token",
    pattern: /(?<![A-Za-z0-9_-])xox[baprs]-[A-Za-z0-9-]+/,
  },
  {
    name: "nostr_private_key",
    pattern: /(?<![A-Za-z0-9])nsec1[0-9a-z]{8,}/,
  },
  {
    name: "google_api_key",
    pattern: /(?<![A-Za-z0-9_-])AIza[0-9A-Za-z_-]{20,}/,
  },
  {
    name: "bearer_token",
    pattern:
      /(?:\bAuthorization\s*:\s*Bearer\s+[A-Za-z0-9._~+/=-]{6,}|\bBearer\s+(?=[A-Za-z0-9._~+/=-]*[0-9._~+/=-])[A-Za-z0-9._~+/=-]{8,}|\bBearer\s+[A-Za-z0-9._~+/=-]{20,})/i,
  },
];

export type SecretScanResult =
  | { readonly hasSecret: false }
  | { readonly hasSecret: true; readonly rule: string };

export const scanMemorySecret = (value: string): SecretScanResult => {
  if (value.length === 0) return { hasSecret: false };
  for (const rule of SECRET_RULES) {
    if (rule.pattern.test(value)) {
      return { hasSecret: true, rule: rule.name };
    }
  }
  return { hasSecret: false };
};

export type MemoryWriteSecretCheck =
  | { readonly ok: true }
  | {
      readonly ok: false;
      readonly field: string;
      readonly rule: string;
      readonly reason: string;
    };

export const scanMemoryWriteForSecrets = (fields: {
  readonly key?: string | undefined;
  readonly text?: string | undefined;
  readonly sourceRef?: string | undefined;
  readonly citationRef?: string | undefined;
}): MemoryWriteSecretCheck => {
  const checks: ReadonlyArray<readonly [string, string | undefined]> = [
    ["key", fields.key],
    ["text", fields.text],
    ["sourceRef", fields.sourceRef],
    ["citationRef", fields.citationRef],
  ];
  for (const [field, value] of checks) {
    if (value === undefined || value.length === 0) continue;
    const scanned = scanMemorySecret(value);
    if (scanned.hasSecret) {
      return {
        ok: false,
        field,
        rule: scanned.rule,
        reason: `Secret material detected in memory ${field} (rule: ${scanned.rule}). Refusing to persist.`,
      };
    }
  }
  return { ok: true };
};

// ---- Validation Helpers ----

export const validateTeamMemoryKey = (key: string): boolean => {
  if (key.length === 0 || key.startsWith("/")) return false;
  if (key.includes("\0") || key.includes("\\") || key.includes("%")) return false;
  if (key.includes("..")) return false;
  return true;
};

export const validateMemoryKey = (
  scope: MemoryScope,
  rawKey: string,
):
  | { readonly ok: true; readonly key: string }
  | { readonly ok: false; readonly reason: string } => {
  const key = rawKey.trim();
  if (key.length === 0 || key.length > MEMORY_MAX_KEY_LEN) {
    return {
      ok: false,
      reason: `Memory key must be between 1 and ${MEMORY_MAX_KEY_LEN} characters.`,
    };
  }
  if (/[\0\r\n]/.test(key)) {
    return {
      ok: false,
      reason: "Memory key must not contain control characters or newlines.",
    };
  }
  if (scope === "team" && !validateTeamMemoryKey(key)) {
    return {
      ok: false,
      reason:
        'Team memory key must not start with "/" or contain "\\", "%", or "..".',
    };
  }
  return { ok: true, key };
};

export const resolveMemoryOwnerKey = (
  accountId: string,
  scope: MemoryScope,
  rawOwnerKey?: string | undefined,
):
  | { readonly ok: true; readonly ownerKey: string }
  | { readonly ok: false; readonly reason: string } => {
  const candidate = (rawOwnerKey ?? "").trim();
  const ownerKey =
    candidate.length > 0 ? candidate : scope === "user" ? accountId.trim() : "";
  if (ownerKey.length === 0 || ownerKey.length > MEMORY_MAX_OWNER_KEY_LEN) {
    return {
      ok: false,
      reason: `Memory ownerKey is required for scope "${scope}" and must be 1-${MEMORY_MAX_OWNER_KEY_LEN} characters.`,
    };
  }
  if (/[\0\r\n]/.test(ownerKey)) {
    return {
      ok: false,
      reason: "Memory ownerKey must not contain control characters or newlines.",
    };
  }
  return { ok: true, ownerKey };
};

export const validateMemoryText = (
  rawText: string,
):
  | { readonly ok: true; readonly text: string }
  | { readonly ok: false; readonly reason: string } => {
  const text = rawText.trim();
  if (text.length === 0 || text.length > MEMORY_MAX_TEXT_LEN) {
    return {
      ok: false,
      reason: `Memory text must be between 1 and ${MEMORY_MAX_TEXT_LEN} characters.`,
    };
  }
  if (text.includes("\0")) {
    return {
      ok: false,
      reason: "Memory text must not contain NUL bytes.",
    };
  }
  return { ok: true, text };
};

export const validateMemoryValidityWindow = (params: {
  readonly validFromMs?: number | undefined;
  readonly validUntilMs?: number | undefined;
  readonly ttlMs?: number | undefined;
  readonly nowMs: number;
}):
  | {
      readonly ok: true;
      readonly validFromMs: number;
      readonly validUntilMs: number;
    }
  | { readonly ok: false; readonly reason: string } => {
  const validFromMs =
    params.validFromMs !== undefined ? Math.floor(params.validFromMs) : 0;
  let validUntilMs: number;
  if (params.validUntilMs !== undefined) {
    validUntilMs = Math.floor(params.validUntilMs);
  } else if (params.ttlMs !== undefined) {
    if (!Number.isFinite(params.ttlMs) || params.ttlMs <= 0) {
      return {
        ok: false,
        reason: "Memory ttlMs must be a positive finite number.",
      };
    }
    const base = params.validFromMs !== undefined ? validFromMs : params.nowMs;
    validUntilMs = Math.min(
      MEMORY_UNBOUNDED_UNTIL_MS,
      Math.floor(base + params.ttlMs),
    );
  } else {
    validUntilMs = MEMORY_UNBOUNDED_UNTIL_MS;
  }

  if (
    !Number.isFinite(validFromMs) ||
    !Number.isFinite(validUntilMs) ||
    validFromMs < 0 ||
    validUntilMs <= validFromMs ||
    validUntilMs > MEMORY_UNBOUNDED_UNTIL_MS
  ) {
    return {
      ok: false,
      reason:
        "Invalid memory validity window: require 0 <= validFromMs < validUntilMs.",
    };
  }
  return { ok: true, validFromMs, validUntilMs };
};

export const deriveMemorySourceRef = (params: {
  readonly sourceKind: MemorySourceKind;
  readonly sourceRef?: string | undefined;
  readonly sourceConversationId?: string | undefined;
  readonly sourceTurnId?: string | undefined;
  readonly citationRef?: string | undefined;
}):
  | { readonly ok: true; readonly sourceRef: string }
  | { readonly ok: false; readonly reason: string } => {
  const explicit = (params.sourceRef ?? "").trim();
  const cite = (params.citationRef ?? "").trim();
  const conv = (params.sourceConversationId ?? "").trim();
  const turn = (params.sourceTurnId ?? "").trim();

  let resolved = explicit;
  if (resolved.length === 0) {
    if (params.sourceKind === "cite" && cite.length > 0) {
      resolved = cite;
    } else {
      const parts = [
        conv.length > 0 ? `conv:${conv}` : "",
        turn.length > 0 ? `turn:${turn}` : "",
        cite.length > 0 ? `cite:${cite}` : "",
      ].filter((p) => p.length > 0);
      resolved = parts.join("|");
    }
  }

  if (params.sourceKind === "cite" && resolved.length === 0) {
    return {
      ok: false,
      reason:
        'Facts with sourceKind "cite" require a non-empty citationRef or sourceRef.',
    };
  }
  if (resolved.length > MEMORY_MAX_SOURCE_REF_LEN) {
    return {
      ok: false,
      reason: `Memory sourceRef must be at most ${MEMORY_MAX_SOURCE_REF_LEN} characters.`,
    };
  }
  if (resolved.includes("\0")) {
    return {
      ok: false,
      reason: "Memory sourceRef must not contain NUL bytes.",
    };
  }
  return { ok: true, sourceRef: resolved };
};

// ---- SHA-256 Hash Chain & Cryptographic Forget Verification ----

export interface MemoryEventDigestInput {
  readonly accountId: string;
  readonly sequence: number;
  readonly op: MemoryOp;
  readonly scope: MemoryScope;
  readonly ownerKey: string;
  readonly key: string;
  readonly reason: MemoryReason;
  readonly sourceKind: MemorySourceKind;
  readonly sourceRef: string;
  readonly validFromMs: number;
  readonly validUntilMs: number;
  readonly contentDigest: string;
  readonly previousDigest: string;
  readonly createdMs: number;
}

export interface MemoryChainEventLike extends MemoryEventDigestInput {
  readonly text: string;
  readonly redacted: boolean;
  readonly digest: string;
}

/**
 * Computes the SHA-256 content digest covering `(key, text, sourceRef)` with
 * explicit UTF-8 byte-length framing. Preserved across cryptographic forget
 * so chain digests continue to verify after `text` is overwritten with `""`.
 */
export const computeMemoryContentDigest = (params: {
  readonly key: string;
  readonly text: string;
  readonly sourceRef: string;
}): string => {
  const keyBytes = utf8ByteLength(params.key);
  const textBytes = utf8ByteLength(params.text);
  const refBytes = utf8ByteLength(params.sourceRef);
  return sha256Hex(
    `oa-mem-content-v1\0${keyBytes}:${textBytes}:${refBytes}\0${params.key}\0${params.text}\0${params.sourceRef}`,
  );
};

/**
 * Computes the SHA-256 event digest covering every immutable field EXCEPT
 * `text` (covered via `contentDigest`) and `redacted` (mutated on forget),
 * chained to `previousDigest`.
 */
export const computeMemoryEventDigest = (
  event: MemoryEventDigestInput,
): string => {
  const payload = [
    "oa-mem-event-v1",
    String(event.sequence),
    event.previousDigest,
    event.contentDigest,
    event.accountId,
    event.op,
    event.scope,
    event.ownerKey,
    event.key,
    event.reason,
    event.sourceKind,
    event.sourceRef,
    String(event.validFromMs),
    String(event.validUntilMs),
    String(event.createdMs),
  ].join("\0");
  return sha256Hex(payload);
};

export const makeMemoryFactId = (params: {
  readonly accountId: string;
  readonly scope: MemoryScope;
  readonly ownerKey: string;
  readonly key: string;
  readonly version: number;
  readonly eventSeq: number;
}): string => {
  const hash = sha256Hex(
    `${params.accountId}\0${params.scope}\0${params.ownerKey}\0${params.key}\0${params.version}\0${params.eventSeq}`,
  );
  return `mf_${hash.slice(0, 20)}`;
};

/**
 * Replays and verifies an append-only memory event chain for `(scope, ownerKey)`.
 * Faithful to `mm_verify` in `coax/lib/agent/engine/memory.coax`:
 *   - sequence numbers must be contiguous 0..N-1
 *   - `previousDigest` must equal the prior event's `digest` (or genesis zeros)
 *   - any write event followed by a later `forget` for the same key MUST have
 *     `redacted === true` and `text === ""` (`exposed` otherwise)
 *   - any event NOT followed by a later `forget` MUST have `redacted === false`
 *     (`redacted` otherwise) and its `contentDigest` MUST match `(key, text, sourceRef)`
 *   - every event's `digest` MUST match `computeMemoryEventDigest(event)`
 */
export const verifyMemoryEventChain = (
  scope: MemoryScope,
  ownerKey: string,
  events: ReadonlyArray<MemoryChainEventLike>,
): MemoryChainVerification => {
  let previousDigest = MEMORY_GENESIS_DIGEST;
  let redactedCount = 0;

  for (let i = 0; i < events.length; i++) {
    const e = events[i]!;

    if (
      e.key.length === 0 ||
      e.scope !== scope ||
      e.ownerKey !== ownerKey ||
      e.validFromMs < 0 ||
      e.validUntilMs <= e.validFromMs ||
      (e.op === "forget" && e.text.length > 0)
    ) {
      return {
        ok: false,
        status: "shape",
        index: i,
        checkedCount: i,
        redactedCount,
        headDigest: previousDigest,
        scope,
        ownerKey,
        reason: `Malformed memory event at index ${i}.`,
      };
    }

    if (e.sequence !== i) {
      return {
        ok: false,
        status: "sequence",
        index: i,
        checkedCount: i,
        redactedCount,
        headDigest: previousDigest,
        scope,
        ownerKey,
        reason: `Sequence mismatch at index ${i}: expected ${i}, found ${e.sequence}.`,
      };
    }

    if (e.previousDigest !== previousDigest) {
      return {
        ok: false,
        status: "link",
        index: i,
        checkedCount: i,
        redactedCount,
        headDigest: previousDigest,
        scope,
        ownerKey,
        reason: `Broken hash chain link at sequence ${i}.`,
      };
    }

    let forgottenLater = false;
    if (e.op !== "forget") {
      for (let k = i + 1; k < events.length; k++) {
        const later = events[k]!;
        if (
          later.op === "forget" &&
          later.scope === e.scope &&
          later.ownerKey === e.ownerKey &&
          later.key === e.key
        ) {
          forgottenLater = true;
          break;
        }
      }
    }

    if (e.redacted !== forgottenLater) {
      const status: MemoryVerifyStatus = forgottenLater ? "exposed" : "redacted";
      return {
        ok: false,
        status,
        index: i,
        checkedCount: i,
        redactedCount,
        headDigest: previousDigest,
        scope,
        ownerKey,
        reason: forgottenLater
          ? `Forgotten memory event at sequence ${i} is not marked redacted.`
          : `Unforgotten memory event at sequence ${i} is spuriously marked redacted.`,
      };
    }

    if (forgottenLater) {
      if (e.text !== "") {
        return {
          ok: false,
          status: "exposed",
          index: i,
          checkedCount: i,
          redactedCount,
          headDigest: previousDigest,
          scope,
          ownerKey,
          reason: `Forgotten memory event at sequence ${i} still contains readable text.`,
        };
      }
      redactedCount += 1;
    } else {
      const expectedContent = computeMemoryContentDigest({
        key: e.key,
        text: e.text,
        sourceRef: e.sourceRef,
      });
      if (e.contentDigest !== expectedContent) {
        return {
          ok: false,
          status: "content",
          index: i,
          checkedCount: i,
          redactedCount,
          headDigest: previousDigest,
          scope,
          ownerKey,
          reason: `Content digest mismatch at sequence ${i}.`,
        };
      }
    }

    const expectedDigest = computeMemoryEventDigest(e);
    if (e.digest !== expectedDigest) {
      return {
        ok: false,
        status: "digest",
        index: i,
        checkedCount: i,
        redactedCount,
        headDigest: previousDigest,
        scope,
        ownerKey,
        reason: `Event digest mismatch at sequence ${i}.`,
      };
    }

    previousDigest = e.digest;
  }

  return {
    ok: true,
    status: "ok",
    index: events.length,
    checkedCount: events.length,
    redactedCount,
    headDigest: previousDigest,
    scope,
    ownerKey,
  };
};

// ---- Validity Window, Conflict Grouping, and BM25 Search Ranking ----

export const isFactActiveAt = (
  fact: {
    readonly state: MemoryFactState;
    readonly validFromMs: number;
    readonly validUntilMs: number;
  },
  nowMs: number,
): boolean =>
  fact.state === "current" &&
  nowMs >= fact.validFromMs &&
  nowMs < fact.validUntilMs;

export interface MemoryConflictFactLike {
  readonly factId: string;
  readonly scope: MemoryScope;
  readonly ownerKey: string;
  readonly key: string;
  readonly version: number;
  readonly text: string;
  readonly state: MemoryFactState;
  readonly eventSeq: number;
  readonly updatedMs: number;
}

export const groupMemoryConflicts = (
  facts: ReadonlyArray<MemoryConflictFactLike>,
): {
  readonly conflicts: ReadonlyArray<MemoryConflictSummary>;
  readonly conflictKeys: ReadonlyArray<string>;
} => {
  const groups = new Map<
    string,
    {
      readonly scope: MemoryScope;
      readonly ownerKey: string;
      readonly key: string;
      readonly versions: Array<MemoryConflictVersion>;
    }
  >();

  for (const f of facts) {
    if (f.state !== "conflict") continue;
    const slot = `${f.scope}\0${f.ownerKey}\0${f.key}`;
    let entry = groups.get(slot);
    if (!entry) {
      entry = {
        scope: f.scope,
        ownerKey: f.ownerKey,
        key: f.key,
        versions: [],
      };
      groups.set(slot, entry);
    }
    entry.versions.push({
      factId: f.factId,
      version: f.version,
      text: f.text,
      eventSeq: f.eventSeq,
      updatedMs: f.updatedMs,
    });
  }

  const conflicts: Array<MemoryConflictSummary> = Array.from(groups.values())
    .map((g) => ({
      scope: g.scope,
      ownerKey: g.ownerKey,
      key: g.key,
      versions: [...g.versions].sort((a, b) => a.version - b.version),
    }))
    .sort((a, b) => {
      if (a.scope !== b.scope) return a.scope.localeCompare(b.scope);
      if (a.ownerKey !== b.ownerKey) return a.ownerKey.localeCompare(b.ownerKey);
      return a.key.localeCompare(b.key);
    });

  const conflictKeys = Array.from(new Set(conflicts.map((c) => c.key)));
  return { conflicts, conflictKeys };
};

export interface MemorySearchableFact {
  readonly key: string;
  readonly text: string;
  readonly updatedMs: number;
}

export const tokenizeMemoryQuery = (raw: string): ReadonlyArray<string> => {
  const lower = raw.toLowerCase();
  const tokens = lower.match(/[a-z0-9]+/g);
  if (!tokens) return [];
  return tokens.filter((t) => t.length > 0);
};

/**
 * BM25-style ranking over active memory facts.
 * - Empty query returns active facts sorted by `updatedMs` descending with score `1`.
 * - Non-empty query tokenizes `key` (2.5x field weight) and `text` (1.0x field weight),
 *   applies IDF + TF saturation (`k1=1.2, b=0.75`), plus exact key / phrase boosts.
 */
export const rankMemoryFacts = <T extends MemorySearchableFact>(
  facts: ReadonlyArray<T>,
  query: string | undefined,
  limit = MEMORY_DEFAULT_SEARCH_LIMIT,
): ReadonlyArray<{ readonly fact: T; readonly score: number }> => {
  const cappedLimit = Math.max(
    1,
    Math.min(MEMORY_MAX_SEARCH_LIMIT, Math.floor(limit)),
  );
  const trimmedQuery = (query ?? "").trim();
  if (trimmedQuery.length === 0) {
    return [...facts]
      .sort((a, b) => b.updatedMs - a.updatedMs)
      .slice(0, cappedLimit)
      .map((fact) => ({ fact, score: 1 }));
  }

  const queryTokens = Array.from(new Set(tokenizeMemoryQuery(trimmedQuery)));
  const queryLower = trimmedQuery.toLowerCase();
  if (queryTokens.length === 0) {
    return [...facts]
      .sort((a, b) => b.updatedMs - a.updatedMs)
      .slice(0, cappedLimit)
      .map((fact) => ({ fact, score: 1 }));
  }

  const N = facts.length;
  if (N === 0) return [];

  const docs = facts.map((fact) => {
    const keyTokens = tokenizeMemoryQuery(fact.key);
    const textTokens = tokenizeMemoryQuery(fact.text);
    const tf = new Map<string, number>();
    for (const tok of keyTokens) {
      tf.set(tok, (tf.get(tok) ?? 0) + 2.5);
    }
    for (const tok of textTokens) {
      tf.set(tok, (tf.get(tok) ?? 0) + 1.0);
    }
    const docLen = keyTokens.length * 2.5 + textTokens.length;
    return {
      fact,
      tf,
      docLen: Math.max(1, docLen),
      keyLower: fact.key.toLowerCase(),
      textLower: fact.text.toLowerCase(),
    };
  });

  const avgDocLen =
    docs.reduce((sum, d) => sum + d.docLen, 0) / Math.max(1, docs.length);

  const df = new Map<string, number>();
  for (const qTok of queryTokens) {
    let count = 0;
    for (const d of docs) {
      if (d.tf.has(qTok) || d.keyLower.includes(qTok) || d.textLower.includes(qTok)) {
        count += 1;
      }
    }
    df.set(qTok, count);
  }

  const k1 = 1.2;
  const b = 0.75;

  const scored: Array<{ readonly fact: T; readonly score: number }> = [];
  for (const d of docs) {
    let score = 0;
    for (const qTok of queryTokens) {
      const freq = d.tf.get(qTok) ?? 0;
      const docFreq = df.get(qTok) ?? 0;
      const idf = Math.log((N - docFreq + 0.5) / (docFreq + 0.5) + 1);
      if (freq > 0) {
        const tfNorm =
          (freq * (k1 + 1)) /
          (freq + k1 * (1 - b + (b * d.docLen) / Math.max(1, avgDocLen)));
        score += idf * tfNorm;
      } else if (d.keyLower.includes(qTok)) {
        score += idf * 0.75;
      } else if (d.textLower.includes(qTok)) {
        score += idf * 0.35;
      }
    }

    if (d.keyLower === queryLower) {
      score += 5.0;
    } else if (d.keyLower.includes(queryLower)) {
      score += 2.0;
    } else if (d.textLower.includes(queryLower)) {
      score += 1.0;
    }

    if (score > 0) {
      scored.push({
        fact: d.fact,
        score: Math.round(score * 10_000) / 10_000,
      });
    }
  }

  scored.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    return b.fact.updatedMs - a.fact.updatedMs;
  });

  return scored.slice(0, cappedLimit);
};
