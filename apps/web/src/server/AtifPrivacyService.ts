import {
  createCipheriv,
  createDecipheriv,
  createHash,
  hkdfSync,
  randomBytes,
  scryptSync
} from "node:crypto"
import { Data, Context, Effect, Layer, Option } from "effect"
import {
  ATIF_V2_SCHEMA_VERSION,
  computeSha256Hex,
  parseAtifJsonlRecords,
  redactAtifContent,
  scanAtifForSecrets,
  serializeAtifRecordsToJsonl,
  upgradeAnyAtifToV2Jsonl,
  type AtifRecord,
  type AtifRedactionInfo
} from "@openagentsinc/shared/atif-traces.ts"
import {
  NIP_ATIF_ENCRYPTED_FORMAT,
  NIP_ATIF_REDACTED_EVAL_FORMAT,
  NIP_ATIF_TRAJECTORY_EVENT_KIND,
  type AtifKdfKind,
  type AtifRedactionSummary,
  type EncryptedAtifBundle,
  type ExportAtifRequest,
  type NipAtifBundleKind,
  type RedactedAtifExport
} from "@openagentsinc/shared/sovereign-identity.ts"
import { isProductionEnvironment } from "./Auth.ts"
import {
  NostrIdentityService,
  type NostrIdentityServiceApi
} from "./NostrIdentityService.ts"
import { TraceArchiveStore, type TraceArchiveStoreApi } from "./TraceArchiveStore.ts"

/**
 * Owner-Encrypted `NIP-ATIF` (`kind: 3198` / `3199`) Trajectory Privacy & Export Service
 * (#55 / ADE-7).
 *
 * Security & data-rights invariants:
 *  1. Owner-encrypted private trajectories are the STRICT DEFAULT (`ownerEncryptedDefault: true`).
 *  2. AES-256-GCM encryption binds AAD to `nip-atif-encrypted.v1:${accountId}:${bundleKind}:${canonicalDigestSha256}`
 *     using a key derived via `scryptSync` or `hkdfSync` with a fresh random salt + 12-byte IV.
 *  3. Unencrypted redacted eval exports are strictly REJECTED unless the account has explicitly
 *     opted in (`allowRedactedEvalSharing: true`).
 *  4. Deterministic PII & secret redaction composes `redactAtifContent` from `src/shared/atif-traces.ts`
 *     plus stripping email addresses, `Cookie:` / `Set-Cookie:` / `Authorization:` headers,
 *     bearer/session tokens, and local user paths before any opt-in eval export.
 */

export type AtifPrivacyErrorCode =
  | "consent_required"
  | "invalid_input"
  | "decrypt_failed"
  | "not_found"
  | "crypto_error"

export class AtifPrivacyError extends Data.TaggedError("AtifPrivacyError")<{
  readonly status: number
  readonly code: AtifPrivacyErrorCode
  readonly message: string
}> {
  constructor(message: string, status = 400, code: AtifPrivacyErrorCode = "invalid_input") {
    super({ message, status, code })
  }
}

export interface EncryptAtifBundleInput {
  readonly accountId: string
  readonly rawAtif: string
  readonly passphrase: string
  readonly traceCount?: number | undefined
  readonly bundleKind?: NipAtifBundleKind | undefined
  readonly kdf?: AtifKdfKind | undefined
  readonly ownerNpub?: string | null | undefined
  readonly nowMs?: number | undefined
}

export interface DecryptAtifBundleOptions {
  readonly passphrase: string
  readonly expectedAccountId?: string | undefined
}

export interface RedactAtifForEvalResult {
  readonly redactedAtifJsonl: string
  readonly canonicalDigestSha256: string
  readonly redactionSummary: AtifRedactionSummary
}

export type ExportAtifResult =
  | {
      readonly mode: "encrypted"
      readonly bundle: EncryptedAtifBundle
    }
  | {
      readonly mode: "redacted_eval"
      readonly export: RedactedAtifExport
    }

export interface AtifPrivacyServiceDeps {
  readonly identityService?: NostrIdentityServiceApi | undefined
  readonly traceStore?: TraceArchiveStoreApi | undefined
  readonly defaultAccountSecret?: string | undefined
  readonly env?: Readonly<Record<string, string | undefined>> | undefined
}

export interface AtifPrivacyServiceApi {
  readonly exportTraces: (
    accountId: string,
    input?: ExportAtifRequest,
    opts?: { readonly nowMs?: number | undefined }
  ) => Effect.Effect<ExportAtifResult, AtifPrivacyError>
  readonly decryptBundle: (
    bundle: EncryptedAtifBundle,
    opts: DecryptAtifBundleOptions
  ) => Effect.Effect<{ readonly rawAtif: string; readonly canonicalDigestSha256: string }, AtifPrivacyError>
  readonly redactForEval: (
    rawAtif: string
  ) => Effect.Effect<RedactAtifForEvalResult, AtifPrivacyError>
}

const EMAIL_RE = /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g
const AUTH_OR_COOKIE_HEADER_RE =
  /((?:authorization|set-cookie|cookie)\s*:\s*)(?!\[REDACTED)(?:(?!\\n|[\r\n"',}]).)+/gi
const JSON_AUTH_OR_COOKIE_FIELD_RE =
  /(\\"?(?:authorization|set-cookie|cookie|x-session-token|session_cookie)\\"?\s*:\s*\\?")(?!\[REDACTED)((?:\\.|[^"\\])*)(\\"?)/gi
const SESSION_OR_BEARER_TOKEN_RE =
  /(?:\b(?:oa_session|session_id|session_token|sid|csrf_token)\s*=\s*(?!\[REDACTED)[^\s;,"'&\\]+|\b(?:Bearer|Nostr)\s+(?!\[REDACTED)[A-Za-z0-9._~+/=-]{12,})/gi
const LOCAL_USER_PATH_RE =
  /(?:file:\/\/)?(?:\/Users\/[^\s"'`,;)\]}\\]+|\/home\/[^\s"'`,;)\]}\\]+|[A-Za-z]:\\Users\\[^\s"'`,;)\]}]+)/g

const countAndReplace = (
  input: string,
  pattern: RegExp,
  replacer: string | ((...args: Array<string>) => string)
): { readonly text: string; readonly count: number } => {
  let count = 0
  const re = new RegExp(pattern.source, pattern.flags.includes("g") ? pattern.flags : `${pattern.flags}g`)
  const text = input.replace(re, (...args: Array<unknown>) => {
    count += 1
    if (typeof replacer === "string") {
      // Handle $1, $2, $3 capture substitutions cleanly
      const match = String(args[0] ?? "")
      const groups = args.slice(1, -2).map((g) => (typeof g === "string" ? g : ""))
      return replacer.replace(/\$(\d+)/g, (_, idxStr: string) => {
        const idx = Number.parseInt(idxStr, 10)
        return idx === 0 ? match : (groups[idx - 1] ?? "")
      })
    }
    return replacer(...(args.map((a) => String(a ?? ""))))
  })
  return { text, count }
}

/**
 * Deterministic PII & secret redaction pipeline for opt-in ATIF eval exports.
 * Composes `redactAtifContent` from `src/shared/atif-traces.ts` plus strips
 * email addresses, `Cookie:` / `Set-Cookie:` / `Authorization:` headers,
 * session/bearer tokens, and local user paths.
 */
export const redactAtifForEval = (rawAtif: string): RedactAtifForEvalResult => {
  // 1. Strip & count explicit HTTP auth/cookie headers (plain and JSON-escaped) first
  let cur = rawAtif
  const h1 = countAndReplace(cur, AUTH_OR_COOKIE_HEADER_RE, "$1[REDACTED_HEADER]")
  cur = h1.text
  const h2 = countAndReplace(cur, JSON_AUTH_OR_COOKIE_FIELD_RE, "$1[REDACTED_HEADER]$3")
  cur = h2.text
  const headersScrubbed = h1.count + h2.count

  // 2. Strip & count session/bearer tokens, email addresses, and local machine paths
  const tok = countAndReplace(cur, SESSION_OR_BEARER_TOKEN_RE, "[REDACTED_SESSION_TOKEN]")
  cur = tok.text

  const em = countAndReplace(cur, EMAIL_RE, "[REDACTED_EMAIL]")
  cur = em.text

  const pth = countAndReplace(cur, LOCAL_USER_PATH_RE, "[REDACTED_LOCAL_PATH]")
  cur = pth.text

  // 3. Compose canonical `redactAtifContent` from `src/shared/atif-traces.ts` for all API keys,
  //    PEM private keys, OpenAgents tokens, Nostr nsec1, xprv, JWTs, and env secret assignments
  const beforeMarkers = (cur.match(/\[REDACTED/g) ?? []).length
  const scrubbedAtif = redactAtifContent(cur)
  const afterMarkers = (scrubbedAtif.match(/\[REDACTED/g) ?? []).length
  const secretsScrubbed = Math.max(scrubbedAtif !== cur ? 1 : 0, afterMarkers - beforeMarkers)

  const secretLikeCount = secretsScrubbed + headersScrubbed + tok.count
  const piiCount = em.count + pth.count

  // 4. Normalize valid ATIF payloads to `ATIF-v2.0` `.atif.jsonl` and stamp `Trajectory.modified_fields`
  let finalAtif = scrubbedAtif
  const upgraded = upgradeAnyAtifToV2Jsonl(scrubbedAtif, {
    createTime: "1970-01-01T00:00:00Z"
  })
  if (upgraded.ok) {
    const redactions: Array<AtifRedactionInfo> = []
    if (secretLikeCount > 0) {
      redactions.push({
        strategy: "masked",
        reason: "secret",
        code: "openagents.eval_secret_scrubber",
        count: secretLikeCount
      })
    }
    if (piiCount > 0) {
      redactions.push({
        strategy: "masked",
        reason: "pii",
        code: "openagents.eval_pii_scrubber",
        count: piiCount
      })
    }
    const nextRecords: ReadonlyArray<AtifRecord> =
      redactions.length > 0
        ? upgraded.records.map((rec) =>
            rec.type === "trajectory"
              ? {
                  ...rec,
                  trajectory: {
                    ...rec.trajectory,
                    modified_fields: {
                      ...(rec.trajectory.modified_fields ?? {}),
                      trajectory: {
                        ...(rec.trajectory.modified_fields?.["trajectory"] ?? {}),
                        redactions: [
                          ...(rec.trajectory.modified_fields?.["trajectory"]?.redactions ?? []),
                          ...redactions
                        ]
                      }
                    }
                  }
                }
              : rec
          )
        : upgraded.records
    finalAtif = serializeAtifRecordsToJsonl(nextRecords)
  }

  const canonicalDigestSha256 = computeSha256Hex(finalAtif)

  return {
    redactedAtifJsonl: finalAtif,
    canonicalDigestSha256,
    redactionSummary: {
      secretsScrubbed,
      emailsScrubbed: em.count,
      headersScrubbed,
      tokensScrubbed: tok.count,
      pathsScrubbed: pth.count
    }
  }
}

const buildBundleAad = (
  accountId: string,
  bundleKind: NipAtifBundleKind,
  canonicalDigestSha256: string
): string => `${NIP_ATIF_ENCRYPTED_FORMAT}:${accountId}:${bundleKind}:${canonicalDigestSha256}`

export const ATIF_SCRYPT_PARAMS = {
  N: 131_072,
  r: 8,
  p: 1,
  maxmem: 256 * 1024 * 1024
} as const

const LEGACY_ATIF_SCRYPT_PARAMS = {
  N: 16_384,
  r: 8,
  p: 1
} as const

const deriveEncryptionKey = (
  passphrase: string,
  salt: Buffer,
  kdf: AtifKdfKind,
  accountId: string,
  bundleKind: NipAtifBundleKind,
  scryptParams: { readonly N: number; readonly r: number; readonly p: number; readonly maxmem?: number } = ATIF_SCRYPT_PARAMS
): Buffer => {
  if (kdf === "scrypt") {
    return scryptSync(Buffer.from(passphrase, "utf8"), salt, 32, scryptParams)
  }
  const info = Buffer.from(`${NIP_ATIF_ENCRYPTED_FORMAT}:${accountId}:${bundleKind}`, "utf8")
  return Buffer.from(hkdfSync("sha256", Buffer.from(passphrase, "utf8"), salt, info, 32))
}

/**
 * Encrypts a canonical ATIF trajectory payload into an owner-encrypted
 * `NIP-ATIF` (`nip-atif-encrypted.v1`) AES-256-GCM envelope with AAD bound to
 * `accountId`, `bundleKind`, and `canonicalDigestSha256`.
 */
export const encryptAtifBundle = (input: EncryptAtifBundleInput): EncryptedAtifBundle => {
  const accountId = input.accountId.trim()
  if (accountId.length === 0) {
    throw new AtifPrivacyError("accountId is required to encrypt ATIF bundle.", 400, "invalid_input")
  }
  if (input.passphrase.length === 0) {
    throw new AtifPrivacyError("Owner passphrase or key material is required.", 400, "invalid_input")
  }
  const bundleKind: NipAtifBundleKind = input.bundleKind ?? NIP_ATIF_TRAJECTORY_EVENT_KIND
  const kdf: AtifKdfKind = input.kdf ?? "scrypt"
  const canonicalPayload = input.rawAtif.endsWith("\n") ? input.rawAtif : `${input.rawAtif}\n`
  const canonicalDigestSha256 = computeSha256Hex(canonicalPayload)
  const aad = buildBundleAad(accountId, bundleKind, canonicalDigestSha256)

  const salt = randomBytes(16)
  const iv = randomBytes(12)
  const key = deriveEncryptionKey(input.passphrase, salt, kdf, accountId, bundleKind)

  const cipher = createCipheriv("aes-256-gcm", key, iv, { authTagLength: 16 })
  cipher.setAAD(Buffer.from(aad, "utf8"))
  const ciphertext = Buffer.concat([
    cipher.update(Buffer.from(canonicalPayload, "utf8")),
    cipher.final()
  ])
  const authTag = cipher.getAuthTag()

  return {
    format: NIP_ATIF_ENCRYPTED_FORMAT,
    bundleKind,
    accountId,
    traceCount: input.traceCount ?? 1,
    canonicalDigestSha256,
    algorithm: "aes-256-gcm",
    kdf,
    kdfSaltBase64: salt.toString("base64"),
    ivBase64: iv.toString("base64"),
    authTagBase64: authTag.toString("base64"),
    ciphertextBase64: ciphertext.toString("base64"),
    aad,
    exportedAtMs: input.nowMs ?? Date.now(),
    ownerNpub: input.ownerNpub ?? null
  }
}

/**
 * Deterministic owner-side decryption helper for `nip-atif-encrypted.v1` bundles.
 * Verifies AAD binding, GCM authentication tag, and decrypted canonical SHA-256 digest.
 */
export const decryptAtifBundle = (
  bundle: EncryptedAtifBundle,
  opts: DecryptAtifBundleOptions
): { readonly rawAtif: string; readonly canonicalDigestSha256: string } => {
  if (bundle.format !== NIP_ATIF_ENCRYPTED_FORMAT || bundle.algorithm !== "aes-256-gcm") {
    throw new AtifPrivacyError("Unsupported encrypted ATIF bundle format.", 400, "invalid_input")
  }
  if (opts.expectedAccountId && opts.expectedAccountId.trim() !== bundle.accountId) {
    throw new AtifPrivacyError(
      "Encrypted ATIF bundle accountId does not match expected owner account.",
      403,
      "decrypt_failed"
    )
  }
  const expectedAad = buildBundleAad(
    bundle.accountId,
    bundle.bundleKind,
    bundle.canonicalDigestSha256
  )
  if (bundle.aad !== expectedAad) {
    throw new AtifPrivacyError(
      "Encrypted ATIF bundle AAD does not match canonical header binding.",
      403,
      "decrypt_failed"
    )
  }

  try {
    const salt = Buffer.from(bundle.kdfSaltBase64, "base64")
    const iv = Buffer.from(bundle.ivBase64, "base64")
    const authTag = Buffer.from(bundle.authTagBase64, "base64")
    const ciphertext = Buffer.from(bundle.ciphertextBase64, "base64")
    if (iv.length !== 12 || authTag.length !== 16 || salt.length < 8) {
      throw new AtifPrivacyError("Malformed encrypted ATIF bundle parameters.", 400, "decrypt_failed")
    }
    const decryptWithKey = (key: Buffer): string => {
      const decipher = createDecipheriv("aes-256-gcm", key, iv, { authTagLength: 16 })
      decipher.setAAD(Buffer.from(expectedAad, "utf8"))
      decipher.setAuthTag(authTag)
      return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString("utf8")
    }
    let plaintext: string
    const primaryKey = deriveEncryptionKey(
      opts.passphrase,
      salt,
      bundle.kdf,
      bundle.accountId,
      bundle.bundleKind
    )
    try {
      plaintext = decryptWithKey(primaryKey)
    } catch (primaryErr) {
      if (bundle.kdf === "scrypt") {
        // Backward-compatible read for pre-hardening scrypt bundles (N=16384)
        const legacyKey = deriveEncryptionKey(
          opts.passphrase,
          salt,
          "scrypt",
          bundle.accountId,
          bundle.bundleKind,
          LEGACY_ATIF_SCRYPT_PARAMS
        )
        plaintext = decryptWithKey(legacyKey)
      } else {
        throw primaryErr
      }
    }
    const actualDigest = computeSha256Hex(plaintext)
    if (actualDigest !== bundle.canonicalDigestSha256) {
      throw new AtifPrivacyError(
        "Decrypted ATIF payload failed canonical SHA-256 integrity check.",
        403,
        "decrypt_failed"
      )
    }
    return {
      rawAtif: plaintext,
      canonicalDigestSha256: actualDigest
    }
  } catch (err) {
    if (err instanceof AtifPrivacyError) throw err
    throw new AtifPrivacyError(
      "Failed to decrypt NIP-ATIF bundle: invalid owner key or tampered envelope.",
      403,
      "decrypt_failed"
    )
  }
}

const buildEmptyAtifExport = (accountId: string, nowMs: number): string => {
  const iso = new Date(nowMs).toISOString()
  const tid = `export_${accountId}_${nowMs}`
  const records: ReadonlyArray<AtifRecord> = [
    {
      type: "meta",
      meta: {
        schema_version: ATIF_V2_SCHEMA_VERSION,
        document_type: "trajectories",
        create_time: iso
      }
    },
    {
      type: "trajectory",
      trajectory_id: tid,
      trajectory: {
        status: "completed",
        start_time: iso,
        end_time: iso,
        step_count: 0,
        agent: { name: "openagents" }
      }
    }
  ]
  return serializeAtifRecordsToJsonl(records)
}

const mergeExportedAtifChunksToV2Jsonl = (
  chunks: ReadonlyArray<string>,
  nowMs: number
): string => {
  if (chunks.length === 1) {
    const single = upgradeAnyAtifToV2Jsonl(chunks[0]!, {
      createTime: new Date(nowMs).toISOString()
    })
    return single.ok ? single.jsonl : `${chunks[0]!.trimEnd()}\n`
  }
  const iso = new Date(nowMs).toISOString()
  const merged: Array<AtifRecord> = [
    {
      type: "meta",
      meta: {
        schema_version: ATIF_V2_SCHEMA_VERSION,
        document_type: "trajectories",
        create_time: iso
      }
    }
  ]
  for (const chunk of chunks) {
    const up = upgradeAnyAtifToV2Jsonl(chunk, { createTime: iso })
    if (up.ok) {
      for (const rec of up.records) {
        if (rec.type !== "meta") merged.push(rec)
      }
    } else {
      const parsed = parseAtifJsonlRecords(chunk)
      if (parsed.ok) {
        for (const rec of parsed.records) {
          if (rec.type !== "meta") merged.push(rec)
        }
      }
    }
  }
  return merged.length > 1
    ? serializeAtifRecordsToJsonl(merged)
    : `${chunks.join("\n")}\n`
}

const deriveOwnerAccountKeyMaterial = (
  accountId: string,
  linkedPubkeyHex: string | null,
  fallbackSecret: string
): string =>
  createHash("sha256")
    .update(
      `openagents.owner-atif-key.v1:${accountId}:${linkedPubkeyHex ?? "unlinked"}:${fallbackSecret}`,
      "utf8"
    )
    .digest("hex")

export const makeAtifPrivacyService = (
  deps: AtifPrivacyServiceDeps = {}
): AtifPrivacyServiceApi => {
  const env = deps.env ?? process.env
  const configuredSecret =
    deps.defaultAccountSecret?.trim() ||
    (env["OA_PROVIDER_VAULT_KEY"] ?? env["OA_SESSION_SECRET"] ?? "").trim()
  if (configuredSecret.length === 0 && isProductionEnvironment(env)) {
    throw new AtifPrivacyError(
      "OA_PROVIDER_VAULT_KEY or OA_SESSION_SECRET is required in production for ATIF owner encryption.",
      500,
      "crypto_error"
    )
  }
  const fallbackSecret = configuredSecret || "openagents-local-dev-owner-atif-key"

  return AtifPrivacyService.of({
    exportTraces: (accountId, input = {}, opts = {}) =>
      Effect.gen(function*() {
        const cleanAcct = accountId.trim()
        const nowMs = opts.nowMs ?? Date.now()
        const prefs =
          deps.identityService !== undefined
            ? yield* deps.identityService.getDataRights(cleanAcct)
            : {
                ownerEncryptedDefault: true,
                allowRedactedEvalSharing: false,
                linkedNpub: null,
                linkedPubkeyHex: null,
                updatedAtMs: 0
              }

        const requestedMode = input.mode ?? (prefs.ownerEncryptedDefault ? "encrypted" : "encrypted")
        const bundleKind: NipAtifBundleKind = input.bundleKind ?? NIP_ATIF_TRAJECTORY_EVENT_KIND

        // Strict explicit opt-in consent gate for any unencrypted redacted eval export
        if (requestedMode === "redacted_eval" && prefs.allowRedactedEvalSharing !== true) {
          return yield* Effect.fail(
            new AtifPrivacyError(
              "Unencrypted redacted eval export requires explicit opt-in consent (allowRedactedEvalSharing: true).",
              403,
              "consent_required"
            )
          )
        }

        // Gather canonical ATIF JSONL from explicit rawAtif or account's TraceArchiveStore
        let rawAtif = ""
        let traceCount = 0
        if (typeof input.rawAtif === "string" && input.rawAtif.trim().length > 0) {
          rawAtif = input.rawAtif
          traceCount = 1
        } else if (deps.traceStore !== undefined) {
          const requestedIds =
            input.traceIds && input.traceIds.length > 0
              ? input.traceIds
              : (yield* deps.traceStore
                  .listTraces(cleanAcct, { limit: 25 })
                  .pipe(Effect.orElseSucceed(() => []))).map((t) => t.id)
          const chunks: Array<string> = []
          for (const id of requestedIds) {
            const rawRec = yield* deps.traceStore
              .getTraceRaw(cleanAcct, id)
              .pipe(Effect.orElseSucceed(() => null))
            if (rawRec) {
              chunks.push(rawRec.rawAtif.trimEnd())
              traceCount += 1
            }
          }
          if (chunks.length > 0) {
            rawAtif = mergeExportedAtifChunksToV2Jsonl(chunks, nowMs)
          } else if (input.traceIds && input.traceIds.length > 0) {
            return yield* Effect.fail(
              new AtifPrivacyError(
                "None of the requested traceIds were found for this account.",
                404,
                "not_found"
              )
            )
          }
        }

        if (rawAtif.length === 0) {
          rawAtif = buildEmptyAtifExport(cleanAcct, nowMs)
        }

        if (requestedMode === "redacted_eval") {
          const redacted = redactAtifForEval(rawAtif)
          const scan = scanAtifForSecrets(redacted.redactedAtifJsonl)
          if (!scan.ok) {
            return yield* Effect.fail(
              new AtifPrivacyError(
                `Redacted eval export blocked by fail-closed secret tripwire (${scan.rule}).`,
                422,
                "crypto_error"
              )
            )
          }
          if (deps.identityService !== undefined) {
            yield* deps.identityService.markExported(cleanAcct, nowMs)
          }
          return {
            mode: "redacted_eval" as const,
            export: {
              format: NIP_ATIF_REDACTED_EVAL_FORMAT,
              bundleKind,
              consentVerified: true as const,
              traceCount,
              canonicalDigestSha256: redacted.canonicalDigestSha256,
              redactionSummary: redacted.redactionSummary,
              redactedAtifJsonl: redacted.redactedAtifJsonl,
              exportedAtMs: nowMs
            }
          }
        }

        const hasUserPassphrase = Boolean(input.passphrase && input.passphrase.length > 0)
        const effectivePassphrase = hasUserPassphrase
          ? input.passphrase!
          : deriveOwnerAccountKeyMaterial(
              cleanAcct,
              prefs.linkedPubkeyHex ?? null,
              fallbackSecret
            )

        const bundle = yield* Effect.try({
          try: () =>
            encryptAtifBundle({
              accountId: cleanAcct,
              rawAtif,
              passphrase: effectivePassphrase,
              traceCount,
              bundleKind,
              kdf: input.kdf ?? (hasUserPassphrase ? "scrypt" : "hkdf-sha256"),
              ownerNpub: prefs.linkedNpub,
              nowMs
            }),
          catch: (err) =>
            err instanceof AtifPrivacyError
              ? err
              : new AtifPrivacyError(`ATIF encryption failed: ${String(err)}`, 500, "crypto_error")
        })

        if (deps.identityService !== undefined) {
          yield* deps.identityService.markExported(cleanAcct, nowMs)
        }

        return {
          mode: "encrypted" as const,
          bundle
        }
      }),

    decryptBundle: (bundle, opts) =>
      Effect.try({
        try: () => decryptAtifBundle(bundle, opts),
        catch: (err) =>
          err instanceof AtifPrivacyError
            ? err
            : new AtifPrivacyError(`ATIF decryption failed: ${String(err)}`, 403, "decrypt_failed")
      }),

    redactForEval: (rawAtif) =>
      Effect.try({
        try: () => redactAtifForEval(rawAtif),
        catch: (err) =>
          err instanceof AtifPrivacyError
            ? err
            : new AtifPrivacyError(`ATIF redaction failed: ${String(err)}`, 500, "crypto_error")
      })
  })
}

export class AtifPrivacyService extends Context.Service<
  AtifPrivacyService,
  AtifPrivacyServiceApi
>()("openagents/AtifPrivacyService") {
  static readonly make = makeAtifPrivacyService

  static readonly layerMemory: Layer.Layer<AtifPrivacyService> = Layer.sync(
    AtifPrivacyService,
    () => makeAtifPrivacyService()
  )

  static readonly layerLive: Layer.Layer<AtifPrivacyService> = Layer.effect(
    AtifPrivacyService,
    Effect.gen(function*() {
      const identityOpt = yield* Effect.serviceOption(NostrIdentityService)
      const traceOpt = yield* Effect.serviceOption(TraceArchiveStore)
      return makeAtifPrivacyService({
        identityService: Option.getOrUndefined(identityOpt),
        traceStore: Option.getOrUndefined(traceOpt)
      })
    })
  )
}
