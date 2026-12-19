/**
 * Tear Browser Component Model Test (`@anomaly/tear-browser`, `*.tear.tsx`)
 * for `@openagentsinc/ui` `AuthScreen` + `AlertDialog`.
 *
 * Mounts real `AuthScreen` and `AlertDialog` in headless Chromium, explores step transitions
 * (`email` <-> `code`), dialog open/cancel/confirm/Escape interactions, and Darklit v2 copy
 * invariants (`"Log in"` never `"Sign in"`).
 */
import { Effect, Layer, Schema } from "effect"
import { BrowserHost, Html } from "effect/ui/html"
import { choice, expect, test, type Choice } from "@anomaly/tear/mbt"
import { browser, type MountContext } from "@anomaly/tear-browser"
import { AlertDialog } from "../src/AlertDialog.ts"
import { AuthScreen } from "../src/AuthScreen.ts"
import { Button } from "../src/Button.ts"

const AuthModel = Schema.Struct({
  step: Schema.Literals(["email", "code"]),
  dialogOpen: Schema.Boolean,
  confirmCount: Schema.Number
})

const AuthMsg = Schema.Union([
  Schema.TaggedStruct("GoCode", {}),
  Schema.TaggedStruct("GoEmail", {}),
  Schema.TaggedStruct("OpenDialog", {}),
  Schema.TaggedStruct("CancelDialog", {}),
  Schema.TaggedStruct("ConfirmDialog", {})
])

export function mount(root: HTMLElement, ctx: MountContext): void {
  const signInCopyBug = ctx.bug === "render-sign-in-copy"

  const Demo = Html.component({
    name: "TearAuthDemo",
    model: AuthModel,
    message: AuthMsg,
    restore: false
  }).make({
    init: () => ({
      step: "email",
      dialogOpen: false,
      confirmCount: 0
    }),
    update: {
      GoCode: ($) => $.evolve({ step: "code" }),
      GoEmail: ($) => $.evolve({ step: "email" }),
      OpenDialog: ($) => $.evolve({ dialogOpen: true }),
      CancelDialog: ($) => $.evolve({ dialogOpen: false }),
      ConfirmDialog: ($) => $.evolve({ dialogOpen: false, confirmCount: $.model.confirmCount + 1 })
    },
    view: (h, model) =>
      h.div
        .attrs({
          style: "background:#000;color:#fff;padding:24px;min-height:100vh",
          "data-testid": "tear-auth-root",
          "data-step": model.step,
          "data-dialog-open": model.dialogOpen ? "1" : "0",
          "data-confirms": String(model.confirmCount)
        })
        .children(
          AuthScreen(h, {
            variant: "card",
            heading:
              model.step === "code"
                ? "Check your inbox"
                : signInCopyBug
                  ? "Sign in to OpenAgents"
                  : "Log in to OpenAgents",
            subtitle:
              model.step === "code"
                ? "Enter your 6-digit code."
                : "Continue with email or provider.",
            testId: "tear-auth-screen",
            body: h.div.children(
              Button(h, {
                color: "primary",
                variant: "solid",
                attrs: { "data-testid": "auth-toggle-step" },
                onClick: model.step === "email" ? { _tag: "GoCode" } : { _tag: "GoEmail" },
                children: model.step === "email" ? "Log in" : "Back"
              }),
              Button(h, {
                color: "secondary",
                variant: "outline",
                attrs: { "data-testid": "auth-open-dialog" },
                onClick: { _tag: "OpenDialog" },
                children: "Reset session"
              })
            )
          }),
          AlertDialog(h, {
            open: model.dialogOpen,
            title: "Reset local session",
            description: "Clear cached credentials on this device.",
            confirmLabel: "Reset",
            cancelLabel: "Cancel",
            testId: "tear-auth-dialog",
            onCancel: { _tag: "CancelDialog" },
            onConfirm: { _tag: "ConfirmDialog" }
          })
        )
  })

  Layer.launch(BrowserHost.mount(Demo, {}, root, { head: false })).pipe(Effect.runFork)
}

export type AuthUiAction =
  | { readonly op: "toggleStep" }
  | { readonly op: "openDialog" }
  | { readonly op: "cancelDialog" }
  | { readonly op: "confirmDialog" }
  | { readonly op: "pressEscape" }

export interface AuthUiSnapshot {
  readonly step: string
  readonly dialogOpen: boolean
  readonly alertDialogVisible: boolean
  readonly hasForbiddenSignInCopy: boolean
  readonly confirmCount: number
}

const uiHost = browser<void, AuthUiAction, AuthUiSnapshot>({
  viewport: { width: 960, height: 640 },
  act: async (page, action) => {
    await page.evaluate((act) => {
      if (act.op === "toggleStep") {
        document.querySelector<HTMLButtonElement>('[data-testid="auth-toggle-step"]')?.click()
        return
      }
      if (act.op === "openDialog") {
        document.querySelector<HTMLButtonElement>('[data-testid="auth-open-dialog"]')?.click()
        return
      }
      if (act.op === "cancelDialog") {
        document.querySelector<HTMLButtonElement>('[data-testid="oa-alert-dialog-cancel"]')?.click()
        return
      }
      if (act.op === "confirmDialog") {
        const buttons = [...document.querySelectorAll<HTMLButtonElement>("button")]
        buttons.find((b) => /^reset$/i.test((b.textContent ?? "").trim()))?.click()
        return
      }
      document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }))
    }, action)
    return { ok: true }
  },
  observe: async (page) =>
    page.evaluate(() => {
      const root = document.querySelector<HTMLElement>('[data-testid="tear-auth-root"]')
      const text = root?.textContent ?? ""
      return {
        step: root?.getAttribute("data-step") ?? "",
        dialogOpen: root?.getAttribute("data-dialog-open") === "1",
        alertDialogVisible: document.querySelectorAll('[data-testid="tear-auth-dialog"]').length > 0,
        hasForbiddenSignInCopy: /\bsign\s+in\b/i.test(text),
        confirmCount: Number(root?.getAttribute("data-confirms") ?? "0")
      }
    })
})

export default test<{ readonly ui: AuthUiAction }, { seq: number }, { ui: typeof uiHost }>({
  id: "ui-auth-screen-and-dialog",
  description: "Browser UI state-tree exploration of AuthScreen and AlertDialog Darklit v2 invariants",
  bug: "render-sign-in-copy",
  maxSteps: 8,
  hosts: { ui: uiHost },

  state: () => ({ seq: 1 }),

  choices(w): Choice<{ readonly ui: AuthUiAction }>[] {
    const snap = w.snapshots.ui
    if (snap.dialogOpen) {
      return [
        choice({ ui: { op: "cancelDialog" } }, 3),
        choice({ ui: { op: "confirmDialog" } }, 3),
        choice({ ui: { op: "pressEscape" } }, 3)
      ]
    }
    return [
      choice({ ui: { op: "toggleStep" } }, 4),
      choice({ ui: { op: "openDialog" } }, 4)
    ]
  },

  check(w) {
    const snap = w.snapshots.ui
    expect(snap.hasForbiddenSignInCopy, "darklit-log-in-never-sign-in").toEqual(false)
    expect(snap.alertDialogVisible, "dialog-dom-matches-open-state").toEqual(snap.dialogOpen)
  }
})
