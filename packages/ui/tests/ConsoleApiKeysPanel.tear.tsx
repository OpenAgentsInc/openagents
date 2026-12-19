/**
 * Tear Browser Component Model Test (`@anomaly/tear-browser`, `*.tear.tsx`)
 * for `@openagentsinc/ui` `ConsoleApiKeysPanel`.
 *
 * Mounts the real `ConsoleApiKeysPanel` in headless Chromium, explores create-key modal,
 * key minting, status filtering (`active` / `revoked` / `all`), and revocation transitions.
 */
import { Effect, Layer, Schema } from "effect"
import { BrowserHost, Html } from "effect/ui/html"
import { assert, choice, expect, test, type Choice } from "@anomaly/tear/mbt"
import { browser, type MountContext } from "@anomaly/tear-browser"
import {
  ConsoleApiKeysPanel,
  type ConsoleApiKeyStatusFilter
} from "../src/ConsoleApiKeysPanel.ts"

const KeyEntrySchema = Schema.Struct({
  id: Schema.String,
  label: Schema.String,
  prefix: Schema.String,
  revoked: Schema.Boolean
})

const ApiKeysModel = Schema.Struct({
  keys: Schema.Array(KeyEntrySchema),
  statusFilter: Schema.Literals(["active", "revoked", "all"]),
  createModalOpen: Schema.Boolean,
  newKeyName: Schema.String,
  seq: Schema.Number
})

const ApiKeysMsg = Schema.Union([
  Schema.TaggedStruct("OpenCreate", {}),
  Schema.TaggedStruct("CloseCreate", {}),
  Schema.TaggedStruct("SetName", { value: Schema.String }),
  Schema.TaggedStruct("SubmitCreate", {}),
  Schema.TaggedStruct("SetFilter", { filter: Schema.Literals(["active", "revoked", "all"]) }),
  Schema.TaggedStruct("Revoke", { keyId: Schema.String })
])

export function mount(root: HTMLElement, ctx: MountContext): void {
  const dupKeyBug = ctx.bug === "duplicate-key-row"

  const Demo = Html.component({
    name: "TearApiKeysDemo",
    model: ApiKeysModel,
    message: ApiKeysMsg,
    restore: false
  }).make({
    init: () => ({
      keys: [{ id: "key_1", label: "Primary key", prefix: "oa_sk_1111", revoked: false }],
      statusFilter: "active",
      createModalOpen: false,
      newKeyName: "CI Runner",
      seq: 2
    }),
    update: {
      OpenCreate: ($) => $.evolve({ createModalOpen: true }),
      CloseCreate: ($) => $.evolve({ createModalOpen: false }),
      SetName: ($, msg) => $.evolve({ newKeyName: msg.value }),
      SubmitCreate: ($) => {
        const m = $.model
        const nextId = dupKeyBug ? "key_1" : `key_${m.seq}`
        const entry = {
          id: nextId,
          label: m.newKeyName.trim() || `Key ${m.seq}`,
          prefix: `oa_sk_${m.seq}000`,
          revoked: false
        }
        return $.evolve({
          keys: [...m.keys, entry],
          createModalOpen: false,
          seq: m.seq + 1
        })
      },
      SetFilter: ($, msg) => $.evolve({ statusFilter: msg.filter }),
      Revoke: ($, msg) =>
        $.evolve({
          keys: $.model.keys.map((k) => (k.id === msg.keyId ? { ...k, revoked: true } : k))
        })
    },
    view: (h, model) =>
      h.div
        .attrs({
          style: "background:#000;color:#fff;padding:24px;min-height:100vh",
          "data-testid": "tear-apikeys-root",
          "data-key-ids": model.keys.map((k) => k.id).join(","),
          "data-active-count": String(model.keys.filter((k) => !k.revoked).length),
          "data-revoked-count": String(model.keys.filter((k) => k.revoked).length),
          "data-modal-open": model.createModalOpen ? "1" : "0"
        })
        .children(
          ConsoleApiKeysPanel(h, {
            baseUrl: "https://openagents.com",
            keys: model.keys.map((k) => ({
              id: k.id,
              accountId: "acct_tear",
              label: k.label,
              keyPrefix: k.prefix,
              minPrivacyTier: "standard",
              promptCacheMode: "default",
              createdAtMs: 1_750_000_000_000,
              revokedAtMs: k.revoked ? 1_750_001_000_000 : null,
              expiresAtMs: null,
              lastUsedAtMs: null,
              workspaceId: "ws_default",
              createdByEmail: "dev@openagents.com"
            })),
            workspaces: [{ id: "ws_default", name: "Default" }],
            searchQuery: "",
            workspaceFilter: "all",
            statusFilter: model.statusFilter as ConsoleApiKeyStatusFilter,
            createModalOpen: model.createModalOpen,
            newKeyName: model.newKeyName,
            newKeyExpiry: "never",
            newKeyWorkspaceId: "ws_default",
            newKeyMinTier: "standard",
            newKeyCacheMode: "default",
            testId: "tear-apikeys",
            onOpenCreateModal: { _tag: "OpenCreate" },
            onCloseCreateModal: { _tag: "CloseCreate" },
            onChangeNewKeyName: (value) => ({ _tag: "SetName", value }),
            onSubmitCreateKey: { _tag: "SubmitCreate" },
            onChangeStatusFilter: (filter) => ({ _tag: "SetFilter", filter }),
            onRevokeKey: (keyId) => ({ _tag: "Revoke", keyId })
          })
        )
  })

  Layer.launch(BrowserHost.mount(Demo, {}, root, { head: false })).pipe(Effect.runFork)
}

export type ApiKeysUiAction =
  | { readonly op: "openCreate" }
  | { readonly op: "submitCreate" }
  | { readonly op: "revokeFirst" }
  | { readonly op: "filter"; readonly status: "active" | "revoked" | "all" }

export interface ApiKeysUiSnapshot {
  readonly keyIds: readonly string[]
  readonly activeCount: number
  readonly revokedCount: number
  readonly modalOpen: boolean
}

const uiHost = browser<void, ApiKeysUiAction, ApiKeysUiSnapshot>({
  viewport: { width: 1024, height: 720 },
  act: async (page, action) => {
    await page.evaluate((act) => {
      const buttons = [...document.querySelectorAll<HTMLButtonElement>("button")]
      if (act.op === "openCreate") {
        document.querySelector<HTMLButtonElement>('[data-testid="apikeys-create-btn"]')?.click()
      } else if (act.op === "submitCreate") {
        document.querySelector<HTMLButtonElement>('[data-testid="apikeys-modal-submit"]')?.click()
      } else if (act.op === "revokeFirst") {
        buttons.find((b) => /revoke/i.test(b.textContent ?? ""))?.click()
      } else if (act.op === "filter") {
        const selects = [...document.querySelectorAll<HTMLSelectElement>("select")]
        const sel = selects[selects.length - 1]
        if (sel) {
          sel.value = act.status
          sel.dispatchEvent(new Event("change", { bubbles: true }))
        }
      }
    }, action)
    return { ok: true }
  },
  observe: async (page) =>
    page.evaluate(() => {
      const root = document.querySelector('[data-testid="tear-apikeys-root"]')
      const rawIds = root?.getAttribute("data-key-ids") ?? ""
      return {
        keyIds: rawIds.length > 0 ? rawIds.split(",") : [],
        activeCount: Number(root?.getAttribute("data-active-count") ?? "0"),
        revokedCount: Number(root?.getAttribute("data-revoked-count") ?? "0"),
        modalOpen: root?.getAttribute("data-modal-open") === "1"
      }
    })
})

export default test<{ readonly ui: ApiKeysUiAction }, { seq: number }, { ui: typeof uiHost }>({
  id: "ui-console-api-keys",
  description: "Browser UI state-tree exploration of ConsoleApiKeysPanel create/revoke uniqueness",
  bug: "duplicate-key-row",
  maxSteps: 8,
  hosts: { ui: uiHost },

  state: () => ({ seq: 1 }),

  choices(w): Choice<{ readonly ui: ApiKeysUiAction }>[] {
    const snap = w.snapshots.ui
    if (snap.modalOpen) {
      return [choice({ ui: { op: "submitCreate" } }, 8)]
    }
    return [
      choice({ ui: { op: "openCreate" } }, 5),
      choice({ ui: { op: "revokeFirst" } }, 3),
      choice({ ui: { op: "filter", status: "all" } }, 2),
      choice({ ui: { op: "filter", status: "active" } }, 2)
    ]
  },

  check(w) {
    const snap = w.snapshots.ui
    const uniqueCount = new Set(snap.keyIds).size
    expect(uniqueCount, "unique-api-key-ids").toEqual(snap.keyIds.length)
    assert(
      snap.activeCount + snap.revokedCount === snap.keyIds.length,
      "active-plus-revoked-equals-total",
      "key partition mismatch"
    )
  }
})
