/**
 * Real bi-temporal cross-session memory bridge for Sarah (`/sarah`),
 * backed by OpenAgents' Convex-persisted `MemoryLedgerStore`.
 *
 * Implements Issues #14629 (MemoryLedgerStore + Memory drawer) and
 * #14630 (Living voice-editable SOUL / USER / LORE blocks).
 */
import { Effect, Option } from "effect"
import {
  formatSarahPinnedMemoryBlock,
  type SarahMemoryCategory,
  type SarahPinnedMemoryEntry
} from "@openagentsinc/voice"
import type { MemoryLedgerStoreApi } from "./MemoryLedgerStore.ts"
import { buildUnifiedDiffPatch } from "./SarahRepoGitHubWrite.ts"

export const SARAH_MEMORY_KEY_PREFIX = "sarah."
export const SARAH_MORNING_PICKUP_KEY = "sarah.pickup.latest"
export const SARAH_MEMORY_TOOLS = new Set([
  "remember_memory",
  "revise_memory",
  "forget_memory",
  "recall_memory"
])

export interface SarahMemoryDrawerItem {
  readonly key: string
  readonly category: SarahMemoryCategory
  readonly text: string
  readonly version: number
  readonly updatedAtIso: string
}

export interface SarahMemoryView {
  readonly items: ReadonlyArray<SarahMemoryDrawerItem>
  readonly morningPickup: string | null
  readonly lastAction: string | null
  readonly lastDiffPatch: string | null
  readonly updatedAtIso: string
}

export function isSarahMemoryTool(toolName: string): boolean {
  return SARAH_MEMORY_TOOLS.has(toolName)
}

function normalizeCategory(raw: unknown): SarahMemoryCategory {
  if (raw === "soul" || raw === "user" || raw === "lore" || raw === "project") {
    return raw
  }
  return "user"
}

export function buildSarahMemoryKey(category: SarahMemoryCategory, rawKey: string): string {
  const trimmed = rawKey.trim().toLowerCase()
  if (
    trimmed.startsWith("sarah.soul.") ||
    trimmed.startsWith("sarah.user.") ||
    trimmed.startsWith("sarah.lore.") ||
    trimmed.startsWith("sarah.project.") ||
    trimmed === SARAH_MORNING_PICKUP_KEY
  ) {
    return trimmed.slice(0, 96)
  }
  const slug = trimmed
    .replace(/^sarah\./, "")
    .replace(/[^a-z0-9._-]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 64)
  return `sarah.${category}.${slug || "note"}`
}

export function parseSarahMemoryCategoryFromKey(key: string): SarahMemoryCategory | null {
  const lower = key.toLowerCase()
  if (lower.startsWith("sarah.soul.")) return "soul"
  if (lower.startsWith("sarah.user.")) return "user"
  if (lower.startsWith("sarah.lore.")) return "lore"
  if (lower.startsWith("sarah.project.")) return "project"
  return null
}

export function loadSarahMemoryState(options: {
  readonly store: Option.Option<MemoryLedgerStoreApi>
  readonly accountId: string | null
  readonly nowMs?: number | undefined
}) {
  return Effect.gen(function* () {
    if (options.store._tag !== "Some" || !options.accountId) {
      return {
        items: [] as ReadonlyArray<SarahMemoryDrawerItem>,
        pinnedBlock: "",
        morningPickup: null as string | null
      }
    }
    const nowMs = options.nowMs ?? Date.now()
    const searchRes = yield* options.store.value
      .searchFacts(options.accountId, {
        scope: "user",
        ownerKey: options.accountId,
        nowMs,
        limit: 64
      })
      .pipe(Effect.orElseSucceed(() => null))

    const items: Array<SarahMemoryDrawerItem> = []
    let morningPickup: string | null = null

    for (const ranked of searchRes?.facts ?? []) {
      const f = ranked.fact
      if (f.state !== "current") continue
      if (f.validUntilMs > 0 && f.validUntilMs < nowMs) continue
      if (f.key === SARAH_MORNING_PICKUP_KEY) {
        morningPickup = f.text.trim() || null
        continue
      }
      const category = parseSarahMemoryCategoryFromKey(f.key)
      if (!category) continue
      items.push({
        key: f.key,
        category,
        text: f.text,
        version: f.version,
        updatedAtIso: new Date(f.createdMs || nowMs).toISOString()
      })
    }

    const pinnedEntries: Array<SarahPinnedMemoryEntry> = items.map((it) => ({
      key: it.key,
      category: it.category,
      text: it.text
    }))
    const pinnedBlock = formatSarahPinnedMemoryBlock({
      entries: pinnedEntries,
      morningPickup
    })

    return { items, pinnedBlock, morningPickup }
  })
}

export function executeSarahMemoryTool(options: {
  readonly store: Option.Option<MemoryLedgerStoreApi>
  readonly accountId: string | null
  readonly toolName: string
  readonly args: Record<string, unknown>
  readonly conversationId?: string | null | undefined
  readonly nowMs?: number | undefined
}) {
  return Effect.gen(function* () {
    const str = (key: string): string | null => {
      const v = options.args[key]
      return typeof v === "string" && v.trim().length > 0 ? v.trim() : null
    }

    if (!options.accountId) {
      return {
        ok: false,
        result: {
          ok: false,
          needsSignIn: true,
          error: "Log in to OpenAgents in the side panel so I can save cross-session memory."
        },
        memoryView: null as SarahMemoryView | null
      }
    }
    if (options.store._tag !== "Some") {
      return {
        ok: false,
        result: { ok: false, error: "Memory ledger is unavailable in this environment." },
        memoryView: null as SarahMemoryView | null
      }
    }

    const store = options.store.value
    const accountId = options.accountId
    const nowMs = options.nowMs ?? Date.now()
    const sourceRef = "sarah:voice"

    const snapshotView = (lastAction: string | null, lastDiffPatch: string | null) =>
      loadSarahMemoryState({ store: options.store, accountId, nowMs }).pipe(
        Effect.map((loaded): SarahMemoryView => ({
          items: loaded.items,
          morningPickup: loaded.morningPickup,
          lastAction,
          lastDiffPatch,
          updatedAtIso: new Date(nowMs).toISOString()
        }))
      )

    switch (options.toolName) {
      case "remember_memory":
      case "revise_memory": {
        const category = normalizeCategory(options.args["category"])
        const rawKey = str("key")
        const text = str("text")
        if (!rawKey || !text) {
          return {
            ok: false,
            result: { ok: false, error: "Both key and text are required." },
            memoryView: null as SarahMemoryView | null
          }
        }
        const key = buildSarahMemoryKey(category, rawKey)
        const prior = yield* loadSarahMemoryState({ store: options.store, accountId, nowMs })
        const existing = prior.items.find((it) => it.key === key) ?? null
        const reasonRaw = str("reason")
        const reviseReason =
          reasonRaw === "correction" || reasonRaw === "resolve" ? reasonRaw : ("update" as const)

        const writeEffect =
          existing || options.toolName === "revise_memory"
            ? store.reviseFact(accountId, {
                scope: "user",
                ownerKey: accountId,
                key,
                text,
                reason: reviseReason,
                sourceKind: "event",
                sourceRef,
                ...(options.conversationId ? { sourceConversationId: options.conversationId } : {}),
                nowMs
              })
            : store.rememberFact(accountId, {
                scope: "user",
                ownerKey: accountId,
                key,
                text,
                sourceKind: "event",
                sourceRef,
                ...(options.conversationId ? { sourceConversationId: options.conversationId } : {}),
                nowMs
              })

        const writeRes = yield* writeEffect.pipe(Effect.result)
        if (writeRes._tag === "Failure") {
          // If revise_memory targeted a non-existent key, create it cleanly.
          if (options.toolName === "revise_memory" && !existing) {
            const fallbackRes = yield* store
              .rememberFact(accountId, {
                scope: "user",
                ownerKey: accountId,
                key,
                text,
                sourceKind: "event",
                sourceRef,
                ...(options.conversationId ? { sourceConversationId: options.conversationId } : {}),
                nowMs
              })
              .pipe(Effect.result)
            if (fallbackRes._tag === "Failure") {
              return {
                ok: false,
                result: { ok: false, error: fallbackRes.failure.message },
                memoryView: null as SarahMemoryView | null
              }
            }
          } else {
            return {
              ok: false,
              result: { ok: false, error: writeRes.failure.message },
              memoryView: null as SarahMemoryView | null
            }
          }
        }

        const diff = buildUnifiedDiffPatch(
          `${category.toUpperCase()}.md`,
          existing ? `${existing.key}: ${existing.text}` : "",
          `${key}: ${text}`
        )
        const actionLabel = existing ? `Updated ${key}` : `Saved ${key}`
        const memoryView = yield* snapshotView(actionLabel, diff.patch || null)
        return {
          ok: true,
          result: {
            ok: true,
            openDrawer: "memory",
            key,
            category,
            text,
            revised: Boolean(existing),
            memoryCount: memoryView.items.length,
            memoryView
          },
          memoryView
        }
      }

      case "forget_memory": {
        const rawKey = str("key")
        if (!rawKey) {
          return {
            ok: false,
            result: { ok: false, error: "key is required." },
            memoryView: null as SarahMemoryView | null
          }
        }
        const prior = yield* loadSarahMemoryState({ store: options.store, accountId, nowMs })
        const exactMatch =
          prior.items.find(
            (it) =>
              it.key === rawKey ||
              it.key.endsWith(`.${rawKey.toLowerCase()}`) ||
              it.text.toLowerCase().includes(rawKey.toLowerCase())
          ) ?? null
        const targetKey =
          exactMatch?.key ??
          buildSarahMemoryKey(normalizeCategory(options.args["category"]), rawKey)

        const forgetRes = yield* store
          .forgetFact(accountId, {
            scope: "user",
            ownerKey: accountId,
            key: targetKey,
            sourceRef,
            ...(options.conversationId ? { sourceConversationId: options.conversationId } : {}),
            nowMs
          })
          .pipe(Effect.result)

        if (forgetRes._tag === "Failure") {
          return {
            ok: false,
            result: { ok: false, error: forgetRes.failure.message },
            memoryView: null as SarahMemoryView | null
          }
        }

        const diff = exactMatch
          ? buildUnifiedDiffPatch(
              `${exactMatch.category.toUpperCase()}.md`,
              `${exactMatch.key}: ${exactMatch.text}`,
              ""
            )
          : null
        const memoryView = yield* snapshotView(`Forgot ${targetKey}`, diff?.patch || null)
        return {
          ok: true,
          result: {
            ok: true,
            openDrawer: "memory",
            forgottenKey: targetKey,
            forgottenCount: forgetRes.success.forgottenFactCount,
            memoryView
          },
          memoryView
        }
      }

      case "recall_memory": {
        const query = str("query")
        const loaded = yield* loadSarahMemoryState({ store: options.store, accountId, nowMs })
        let matched = loaded.items
        if (query) {
          const searchRes = yield* store
            .searchFacts(accountId, {
              scope: "user",
              ownerKey: accountId,
              query,
              nowMs,
              limit: 16
            })
            .pipe(Effect.orElseSucceed(() => null))
          const qLower = query.toLowerCase()
          const ledgerMatches: Array<SarahMemoryDrawerItem> = []
          for (const r of searchRes?.facts ?? []) {
            if (r.fact.state !== "current") continue
            const cat = parseSarahMemoryCategoryFromKey(r.fact.key) ?? "user"
            ledgerMatches.push({
              key: r.fact.key,
              category: cat,
              text: r.fact.text,
              version: r.fact.version,
              updatedAtIso: new Date(r.fact.createdMs || nowMs).toISOString()
            })
          }
          if (ledgerMatches.length > 0) {
            matched = ledgerMatches
          } else {
            matched = loaded.items.filter(
              (it) =>
                it.key.toLowerCase().includes(qLower) ||
                it.text.toLowerCase().includes(qLower) ||
                it.category === qLower
            )
          }
        }

        const memoryView: SarahMemoryView = {
          items: matched.length > 0 ? matched : loaded.items,
          morningPickup: loaded.morningPickup,
          lastAction: query ? `Recalled "${query}"` : "Loaded memories",
          lastDiffPatch: null,
          updatedAtIso: new Date(nowMs).toISOString()
        }
        return {
          ok: true,
          result: {
            ok: true,
            openDrawer: "memory",
            query,
            count: matched.length,
            matches: matched.slice(0, 12).map((m) => ({
              key: m.key,
              category: m.category,
              text: m.text
            })),
            morningPickup: loaded.morningPickup,
            memoryView
          },
          memoryView
        }
      }

      default:
        return {
          ok: false,
          result: { ok: false, error: `Unknown memory tool: ${options.toolName}` },
          memoryView: null as SarahMemoryView | null
        }
    }
  })
}
