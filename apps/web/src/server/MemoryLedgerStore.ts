import { Db, LiveQueryInvalidator } from "@openagentsinc/server-core/server"
import {
  filterMemoryFactsByPredicate,
  rankMemoryFacts,
  resolveMemoryOwnerKey,
  scanMemoryWriteForSecrets,
  validateMemoryKey,
  validateMemoryText,
  type ForgetMemoryFactRequest,
  type MemoryApplicabilityPredicate,
  type MemoryChainVerification,
  type MemoryEventRecord,
  type MemoryFactRecord,
  type MemoryForgetReceipt,
  type MemoryScope,
  type MemoryScopeTarget,
  type MemorySearchResult,
  type MemoryTurnContextDescriptor,
  type MemoryWriteReceipt,
  type RememberMemoryFactRequest,
  type ReviseMemoryFactRequest
} from "@openagentsinc/shared/memory-ledger.ts"
import { Context, Effect, Layer, Option } from "effect"
import { EncryptionKeyService } from "./crypto/EncryptionKeyService.ts"
import { isVaultCryptoV2Envelope } from "./crypto/VaultCryptoV2.ts"
import { BlobRegistryService } from "./db/blobStore.ts"
import { makeMemoryLedgerRepo } from "./domains/d7-d8-agents-vaults-ops/d8MemoryLedgerRepo.ts"
import {
  createLazyMemoryEffuseDeps,
  type EffuseDomainDeps,
  type LegacyRpcClientLike,
  type LegacyRpcConfigLike,
  makeStructuralHttpRpcClient,
  resolveEffuseDbFromEnvOrContext
} from "./domains/d7-d8-agents-vaults-ops/dbRuntime.ts"
import {
  decryptMemoryText,
  encryptMemoryText,
  mapConvexMemoryError,
  MemoryLedgerStoreError,
  stripEventDoc,
  stripFactDoc,
  type ConvexMemoryEventDoc,
  type ConvexMemoryFactDoc,
  type MemoryLedgerStoreOptions
} from "./memoryLedgerHelpers.ts"

export { MemoryLedgerStoreError, type MemoryLedgerStoreOptions }

export interface SearchMemoryFactsInput {
  readonly scope?: MemoryScope | undefined
  readonly ownerKey?: string | undefined
  readonly scopes?: ReadonlyArray<MemoryScopeTarget> | undefined
  readonly query?: string | undefined
  readonly turnContext?: MemoryTurnContextDescriptor | undefined
  readonly nowMs?: number | undefined
  readonly limit?: number | undefined
}

export interface VerifyMemoryChainInput {
  readonly scope: MemoryScope
  readonly ownerKey?: string | undefined
}

export interface MemoryLedgerStoreApi {
  readonly mode: "effuse" | "convex" | "memory"
  readonly rememberFact: (
    accountId: string,
    input: RememberMemoryFactRequest
  ) => Effect.Effect<MemoryWriteReceipt, MemoryLedgerStoreError>
  readonly reviseFact: (
    accountId: string,
    input: ReviseMemoryFactRequest
  ) => Effect.Effect<MemoryWriteReceipt, MemoryLedgerStoreError>
  readonly forgetFact: (
    accountId: string,
    input: ForgetMemoryFactRequest
  ) => Effect.Effect<MemoryForgetReceipt, MemoryLedgerStoreError>
  readonly searchFacts: (
    accountId: string,
    input?: SearchMemoryFactsInput
  ) => Effect.Effect<MemorySearchResult, MemoryLedgerStoreError>
  readonly searchScoped: (
    accountId: string,
    query: string | undefined,
    turnContext: MemoryTurnContextDescriptor,
    options?: Omit<SearchMemoryFactsInput, "query" | "turnContext"> | undefined
  ) => Effect.Effect<MemorySearchResult, MemoryLedgerStoreError>
  readonly verifyChain: (
    accountId: string,
    input: VerifyMemoryChainInput
  ) => Effect.Effect<MemoryChainVerification, MemoryLedgerStoreError>
  readonly getRawStoredForInspection?: (
    accountId: string,
    input: VerifyMemoryChainInput
  ) => Effect.Effect<{
    readonly events: ReadonlyArray<MemoryEventRecord>
    readonly facts: ReadonlyArray<MemoryFactRecord>
  }>
}

export class MemoryLedgerStore extends Context.Service<
  MemoryLedgerStore,
  MemoryLedgerStoreApi
>()("openagents/MemoryLedgerStore") {
  static readonly makeEffuseDb = (
    deps: EffuseDomainDeps & { readonly modeOverride?: "effuse" | "memory" | undefined },
    options?: MemoryLedgerStoreOptions
  ): MemoryLedgerStoreApi => {
    const repo = makeMemoryLedgerRepo(deps, options)
    return MemoryLedgerStore.of({
      mode: deps.modeOverride ?? "effuse",
      rememberFact: repo.rememberFact,
      reviseFact: repo.reviseFact,
      forgetFact: repo.forgetFact,
      searchFacts: repo.searchFacts,
      searchScoped: (accountId, query, turnContext, searchOpts) =>
        repo.searchFacts(accountId, { ...searchOpts, query, turnContext }),
      verifyChain: repo.verifyChain,
      getRawStoredForInspection: repo.getRawStoredForInspection
    })
  }

  static readonly layerEffuseDb = (
    options?: MemoryLedgerStoreOptions
  ): Layer.Layer<MemoryLedgerStore, never, Db> =>
    Layer.effect(
      MemoryLedgerStore,
      Effect.gen(function* () {
        const db = yield* Db
        const blobOpt = yield* Effect.serviceOption(BlobRegistryService)
        const invOpt = yield* Effect.serviceOption(LiveQueryInvalidator)
        const encOpt = yield* Effect.serviceOption(EncryptionKeyService)
        return MemoryLedgerStore.makeEffuseDb(
          {
            db,
            blobRegistry: Option.getOrUndefined(blobOpt),
            liveQueryInvalidator: Option.getOrUndefined(invOpt)
          },
          {
            ...options,
            encryptionService:
              options?.encryptionService !== undefined
                ? options.encryptionService
                : Option.getOrNull(encOpt)
          }
        )
      })
    )

  static readonly makeMemory = (options?: MemoryLedgerStoreOptions): MemoryLedgerStoreApi => {
    const lazy = createLazyMemoryEffuseDeps()
    return MemoryLedgerStore.makeEffuseDb(
      {
        db: lazy.db,
        blobRegistry: lazy.blobRegistry,
        modeOverride: "memory"
      },
      options
    )
  }

  static readonly layerMemory: Layer.Layer<MemoryLedgerStore> = Layer.effect(
    MemoryLedgerStore,
    Effect.gen(function* () {
      const ctxEnc = yield* Effect.serviceOption(EncryptionKeyService)
      return MemoryLedgerStore.makeMemory({
        encryptionService: Option.getOrNull(ctxEnc)
      })
    })
  )

  /** @deprecated Legacy RPC shim retained for unmigrated mock tests; production uses `makeEffuseDb`. */
  static readonly makeConvex = (
    client: LegacyRpcClientLike,
    options?: MemoryLedgerStoreOptions
  ): MemoryLedgerStoreApi => {
    const encryptionService = options?.encryptionService ?? null
    const encryptAtRest = options?.encryptAtRest

    const convexSlotRecordId = (scope: MemoryScope, ownerKey: string, key: string): string =>
      `slot_${scope}_${ownerKey}_${key}`

    const decryptConvexFact = (
      accountId: string,
      doc: ConvexMemoryFactDoc
    ): Effect.Effect<MemoryFactRecord, MemoryLedgerStoreError> => {
      const stripped = stripFactDoc(doc)
      if (!isVaultCryptoV2Envelope(stripped.text)) return Effect.succeed(stripped)
      return decryptMemoryText(encryptionService, {
        accountId,
        scope: stripped.scope,
        ownerKey: stripped.ownerKey,
        recordId: convexSlotRecordId(stripped.scope, stripped.ownerKey, stripped.key),
        stored: stripped.text,
        subPurpose: "convex_text"
      }).pipe(Effect.map((plain) => ({ ...stripped, text: plain })))
    }

    const decryptConvexEvent = (
      accountId: string,
      doc: ConvexMemoryEventDoc
    ): Effect.Effect<MemoryEventRecord, MemoryLedgerStoreError> => {
      const stripped = stripEventDoc(doc)
      if (!isVaultCryptoV2Envelope(stripped.text)) return Effect.succeed(stripped)
      return decryptMemoryText(encryptionService, {
        accountId,
        scope: stripped.scope,
        ownerKey: stripped.ownerKey,
        recordId: convexSlotRecordId(stripped.scope, stripped.ownerKey, stripped.key),
        stored: stripped.text,
        subPurpose: "convex_text"
      }).pipe(Effect.map((plain) => ({ ...stripped, text: plain })))
    }

    interface ConvexWriteReceiptDoc {
      readonly ok: true
      readonly op: "remember" | "revise"
      readonly fact: ConvexMemoryFactDoc
      readonly event: ConvexMemoryEventDoc
      readonly conflict: boolean
      readonly conflictingFactIds: ReadonlyArray<string>
      readonly supersededFactIds: ReadonlyArray<string>
      readonly digestPrefix: string
    }

    interface ConvexForgetReceiptDoc {
      readonly ok: true
      readonly op: "forget"
      readonly scope: MemoryScope
      readonly ownerKey: string
      readonly key: string
      readonly event: ConvexMemoryEventDoc
      readonly redactedEventCount: number
      readonly forgottenFactCount: number
      readonly chainVerified: boolean
      readonly digestPrefix: string
    }

    interface ConvexSearchResultDoc {
      readonly facts: ReadonlyArray<{ readonly fact: ConvexMemoryFactDoc; readonly score: number }>
      readonly conflicts: MemorySearchResult["conflicts"]
      readonly conflictKeys: ReadonlyArray<string>
      readonly totalActive: number
    }

    const prepareConvexText = (
      accountId: string,
      input: {
        readonly scope: MemoryScope
        readonly ownerKey?: string | undefined
        readonly key: string
        readonly text: string
        readonly sourceRef?: string | undefined
        readonly citationRef?: string | undefined
        readonly predicate?: MemoryApplicabilityPredicate | undefined
      }
    ): Effect.Effect<string, MemoryLedgerStoreError> =>
      Effect.gen(function* () {
        if (input.predicate !== undefined) {
          const predCheck = scanMemoryWriteForSecrets({ predicate: input.predicate })
          if (!predCheck.ok) {
            return yield* Effect.fail(
              new MemoryLedgerStoreError(predCheck.reason, 400, "secret_detected", {
                rule: predCheck.rule,
                field: predCheck.field
              })
            )
          }
        }
        if (!encryptionService) return input.text
        const keyRes = validateMemoryKey(input.scope, input.key)
        const ownerRes = resolveMemoryOwnerKey(accountId, input.scope, input.ownerKey)
        const textRes = validateMemoryText(input.text)
        if (!keyRes.ok || !ownerRes.ok || !textRes.ok) {
          return input.text
        }
        const secretCheck = scanMemoryWriteForSecrets({
          key: keyRes.key,
          text: textRes.text,
          sourceRef: input.sourceRef,
          citationRef: input.citationRef,
          ...(input.predicate !== undefined ? { predicate: input.predicate } : {})
        })
        if (!secretCheck.ok) {
          return yield* Effect.fail(
            new MemoryLedgerStoreError(secretCheck.reason, 400, "secret_detected", {
              rule: secretCheck.rule,
              field: secretCheck.field
            })
          )
        }
        const enc = yield* encryptMemoryText(encryptionService, encryptAtRest, {
          accountId,
          scope: input.scope,
          ownerKey: ownerRes.ownerKey,
          recordId: convexSlotRecordId(input.scope, ownerRes.ownerKey, keyRes.key),
          plaintext: textRes.text,
          subPurpose: "convex_text"
        })
        return enc.value
      })

    const searchConvexFactsImpl: MemoryLedgerStoreApi["searchFacts"] = (accountId, input) =>
      Effect.gen(function* () {
        const deferRankingLocally =
          Boolean(encryptionService && input?.query && input.query.trim().length > 0) ||
          input?.turnContext !== undefined
        const res = yield* client
          .query<ConvexSearchResultDoc>("memory:searchFactsInternal", {
            accountId,
            ...(input?.scope !== undefined ? { scope: input.scope } : {}),
            ...(input?.ownerKey !== undefined ? { ownerKey: input.ownerKey } : {}),
            ...(input?.scopes !== undefined ? { scopes: input.scopes } : {}),
            ...(!deferRankingLocally && input?.query !== undefined ? { query: input.query } : {}),
            ...(input?.nowMs !== undefined ? { nowMs: input.nowMs } : {}),
            ...(!deferRankingLocally && input?.limit !== undefined ? { limit: input.limit } : {})
          })
          .pipe(Effect.mapError(mapConvexMemoryError))

        const decryptedFacts = yield* Effect.forEach(res.facts, (r) =>
          decryptConvexFact(accountId, r.fact).pipe(Effect.map((fact) => ({ fact, score: r.score })))
        )
        const decryptedConflicts = yield* Effect.forEach(res.conflicts, (c) =>
          Effect.forEach(c.versions, (v) =>
            decryptMemoryText(encryptionService, {
              accountId,
              scope: c.scope,
              ownerKey: c.ownerKey,
              recordId: convexSlotRecordId(c.scope, c.ownerKey, c.key),
              stored: v.text,
              subPurpose: "convex_text"
            }).pipe(Effect.map((plain) => ({ ...v, text: plain })))
          ).pipe(Effect.map((versions) => ({ ...c, versions })))
        )

        if (deferRankingLocally) {
          const candidateFacts =
            input?.turnContext !== undefined
              ? filterMemoryFactsByPredicate(
                  decryptedFacts.map((r) => r.fact),
                  input.turnContext
                )
              : decryptedFacts.map((r) => r.fact)
          const reranked = rankMemoryFacts(candidateFacts, input?.query, input?.limit)
          return {
            facts: reranked.map((r) => ({ fact: r.fact, score: r.score })),
            conflicts: decryptedConflicts,
            conflictKeys: [...res.conflictKeys],
            totalActive:
              input?.turnContext !== undefined ? candidateFacts.length : res.totalActive
          }
        }

        return {
          facts: decryptedFacts,
          conflicts: decryptedConflicts,
          conflictKeys: [...res.conflictKeys],
          totalActive: res.totalActive
        }
      })

    return MemoryLedgerStore.of({
      mode: "convex",

      rememberFact: (accountId, input) =>
        Effect.gen(function* () {
          const storedText = yield* prepareConvexText(accountId, input)
          const res = yield* client
            .mutation<ConvexWriteReceiptDoc>("memory:rememberFactInternal", {
              accountId,
              scope: input.scope,
              ...(input.ownerKey !== undefined ? { ownerKey: input.ownerKey } : {}),
              key: input.key,
              text: storedText,
              ...(input.sourceKind !== undefined ? { sourceKind: input.sourceKind } : {}),
              ...(input.sourceRef !== undefined ? { sourceRef: input.sourceRef } : {}),
              ...(input.sourceConversationId !== undefined
                ? { sourceConversationId: input.sourceConversationId }
                : {}),
              ...(input.sourceTurnId !== undefined ? { sourceTurnId: input.sourceTurnId } : {}),
              ...(input.citationRef !== undefined ? { citationRef: input.citationRef } : {}),
              ...(input.validFromMs !== undefined ? { validFromMs: input.validFromMs } : {}),
              ...(input.validUntilMs !== undefined ? { validUntilMs: input.validUntilMs } : {}),
              ...(input.ttlMs !== undefined ? { ttlMs: input.ttlMs } : {}),
              ...(input.nowMs !== undefined ? { nowMs: input.nowMs } : {})
            })
            .pipe(Effect.mapError(mapConvexMemoryError))
          const fact = yield* decryptConvexFact(accountId, res.fact)
          const event = yield* decryptConvexEvent(accountId, res.event)
          return {
            ok: true as const,
            op: res.op,
            fact,
            event,
            conflict: res.conflict,
            conflictingFactIds: [...res.conflictingFactIds],
            supersededFactIds: [...res.supersededFactIds],
            digestPrefix: res.digestPrefix
          }
        }),

      reviseFact: (accountId, input) =>
        Effect.gen(function* () {
          const storedText = yield* prepareConvexText(accountId, input)
          const res = yield* client
            .mutation<ConvexWriteReceiptDoc>("memory:reviseFactInternal", {
              accountId,
              scope: input.scope,
              ...(input.ownerKey !== undefined ? { ownerKey: input.ownerKey } : {}),
              key: input.key,
              text: storedText,
              reason: input.reason,
              ...(input.sourceKind !== undefined ? { sourceKind: input.sourceKind } : {}),
              ...(input.sourceRef !== undefined ? { sourceRef: input.sourceRef } : {}),
              ...(input.sourceConversationId !== undefined
                ? { sourceConversationId: input.sourceConversationId }
                : {}),
              ...(input.sourceTurnId !== undefined ? { sourceTurnId: input.sourceTurnId } : {}),
              ...(input.citationRef !== undefined ? { citationRef: input.citationRef } : {}),
              ...(input.validFromMs !== undefined ? { validFromMs: input.validFromMs } : {}),
              ...(input.validUntilMs !== undefined ? { validUntilMs: input.validUntilMs } : {}),
              ...(input.ttlMs !== undefined ? { ttlMs: input.ttlMs } : {}),
              ...(input.nowMs !== undefined ? { nowMs: input.nowMs } : {})
            })
            .pipe(Effect.mapError(mapConvexMemoryError))
          const fact = yield* decryptConvexFact(accountId, res.fact)
          const event = yield* decryptConvexEvent(accountId, res.event)
          return {
            ok: true as const,
            op: res.op,
            fact,
            event,
            conflict: res.conflict,
            conflictingFactIds: [...res.conflictingFactIds],
            supersededFactIds: [...res.supersededFactIds],
            digestPrefix: res.digestPrefix
          }
        }),

      forgetFact: (accountId, input) =>
        client
          .mutation<ConvexForgetReceiptDoc>("memory:forgetFactInternal", {
            accountId,
            scope: input.scope,
            ...(input.ownerKey !== undefined ? { ownerKey: input.ownerKey } : {}),
            key: input.key,
            ...(input.sourceRef !== undefined ? { sourceRef: input.sourceRef } : {}),
            ...(input.sourceConversationId !== undefined
              ? { sourceConversationId: input.sourceConversationId }
              : {}),
            ...(input.sourceTurnId !== undefined ? { sourceTurnId: input.sourceTurnId } : {}),
            ...(input.nowMs !== undefined ? { nowMs: input.nowMs } : {})
          })
          .pipe(
            Effect.map(
              (res): MemoryForgetReceipt => ({
                ok: true,
                op: "forget",
                scope: res.scope,
                ownerKey: res.ownerKey,
                key: res.key,
                event: stripEventDoc(res.event),
                redactedEventCount: res.redactedEventCount,
                forgottenFactCount: res.forgottenFactCount,
                chainVerified: res.chainVerified,
                digestPrefix: res.digestPrefix
              })
            ),
            Effect.mapError(mapConvexMemoryError)
          ),

      searchFacts: searchConvexFactsImpl,

      searchScoped: (accountId, query, turnContext, searchOpts) =>
        searchConvexFactsImpl(accountId, { ...searchOpts, query, turnContext }),

      verifyChain: (accountId, input) =>
        client
          .query<MemoryChainVerification>("memory:verifyMemoryChainInternal", {
            accountId,
            scope: input.scope,
            ...(input.ownerKey !== undefined ? { ownerKey: input.ownerKey } : {})
          })
          .pipe(Effect.mapError(mapConvexMemoryError))
    })
  }

  /** @deprecated Legacy RPC layer shim; production uses `layerEffuseDb` / `layerFromEnv`. */
  static readonly layerConvex = (
    config: LegacyRpcConfigLike,
    options?: MemoryLedgerStoreOptions
  ): Layer.Layer<MemoryLedgerStore> =>
    Layer.effect(
      MemoryLedgerStore,
      Effect.gen(function* () {
        const ctxEnc = yield* Effect.serviceOption(EncryptionKeyService)
        return MemoryLedgerStore.makeConvex(makeStructuralHttpRpcClient(config), {
          ...options,
          encryptionService:
            options?.encryptionService !== undefined
              ? options.encryptionService
              : Option.getOrNull(ctxEnc)
        })
      })
    )

  static readonly layerFromEnv: Layer.Layer<MemoryLedgerStore> = Layer.effect(
    MemoryLedgerStore,
    Effect.gen(function* () {
      const resolved = yield* resolveEffuseDbFromEnvOrContext()
      const ctxEnc = yield* Effect.serviceOption(EncryptionKeyService)
      return MemoryLedgerStore.makeEffuseDb(
        {
          db: resolved.db,
          blobRegistry: resolved.blobRegistry,
          liveQueryInvalidator: resolved.liveQueryInvalidator,
          modeOverride: resolved.mode
        },
        {
          encryptionService: Option.getOrNull(ctxEnc)
        }
      )
    })
  )
}
