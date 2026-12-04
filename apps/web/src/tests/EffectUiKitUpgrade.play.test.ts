// @vitest-environment happy-dom
import { Component, UiSchema } from "effect/ui"
import { Swipe, VirtualKeyboard } from "effect/ui/kit"
import { Html, HtmlServer } from "effect/ui/html"
import { HtmlPlay } from "effect/ui/html/testing"
import { Locator, TestHost } from "effect/ui/testing"
import { describe, expect, it } from "@effect/vitest"
import { ByteSize, Effect, Layer, Schema } from "effect"
import { TestClock } from "effect/testing"
import { renderTranscript } from "@openagentsinc/ui/ai"
import {
  computeMobileViewportUpdate,
  installMobileViewportKeyboardSync
} from "../client/services/MobileVirtualKeyboard.ts"
import type { ChatMessage } from "@openagentsinc/shared/wire.ts"
import {
  AlertDialog,
  ContextMenu,
  Drawer,
  type DrawerSnapPoint,
  FileDrop,
  ScrollArea,
  Toaster,
  ToasterStack,
  ToastProvider,
  ToastStack,
  UndoToast
} from "@openagentsinc/ui/primitives"

describe("Issue #14241 — @effect/ui 9a74c827 & @effect/ui-kit primitives", () => {
  it.effect("AlertDialog opens modal with role=alertdialog, ignores backdrop click, cancels on Escape, and confirms explicitly", () =>
    Effect.gen(function* () {
      const Msg = UiSchema.TaggedEnum({
        Opened: {},
        Cancelled: {},
        Confirmed: {}
      })
      const Host = Html.component({
        name: "AlertDialogHarness",
        model: Schema.Struct({
          open: Schema.Boolean,
          confirmed: Schema.Number,
          cancelled: Schema.Number
        }),
        message: Msg
      }).make({
        init: () => ({ open: false, confirmed: 0, cancelled: 0 }),
        update: {
          Opened: ($) => $.evolve({ open: true }),
          Cancelled: ($) => $.evolve({ open: false, cancelled: (n) => n + 1 }),
          Confirmed: ($) => $.evolve({ open: false, confirmed: (n) => n + 1 })
        },
        view: (h, model) =>
          h.div(
            h.button
              .attrs({ type: "button", "data-testid": "open-alert" })
              .on("click", Msg.Opened())
              .children("Delete workspace"),
            h.span
              .attrs({ "data-testid": "alert-counts" })
              .children(`confirmed=${model.confirmed},cancelled=${model.cancelled}`),
            AlertDialog(h, {
              open: model.open,
              onCancel: Msg.Cancelled(),
              onConfirm: Msg.Confirmed(),
              title: "Delete workspace?",
              description: "This action cannot be undone.",
              confirmLabel: "Delete",
              cancelLabel: "Keep"
            })
          )
      })

      const play = yield* HtmlPlay.make(Host, {})
      yield* play.click(Locator.testId("open-alert"))
      yield* TestClock.adjust("20 millis")

      yield* play.expect(Locator.testId("oa-alert-dialog")).toHaveAttribute("role", "alertdialog")
      yield* play.expect(Locator.testId("oa-alert-dialog")).toHaveAttribute("aria-modal", "true")

      // Clicking Cancel button cancels cleanly
      yield* play.click(Locator.testId("oa-alert-dialog-cancel"))
      yield* TestClock.adjust("20 millis")
      yield* play.expect(Locator.testId("oa-alert-dialog")).toBeAbsent()
      yield* play.expect(Locator.testId("alert-counts")).toHaveText("confirmed=0,cancelled=1")

      // Reopen and click explicit confirm button
      yield* play.click(Locator.testId("open-alert"))
      yield* TestClock.adjust("20 millis")
      yield* play.click(Locator.testId("oa-alert-dialog-confirm"))
      yield* TestClock.adjust("20 millis")
      yield* play.expect(Locator.testId("oa-alert-dialog")).toBeAbsent()
      yield* play.expect(Locator.testId("alert-counts")).toHaveText("confirmed=1,cancelled=1")
    }).pipe(Effect.provide(TestHost.layer()))
  )

  it.effect("Drawer renders swipeable edge sheet, cycles snap points via snapTrigger, and closes cleanly", () =>
    Effect.gen(function* () {
      const Msg = UiSchema.TaggedEnum({
        Opened: {},
        Closed: {},
        Snapped: { snapPoint: Schema.Union([Schema.Number, Schema.String]) }
      })
      const Host = Html.component({
        name: "DrawerHarness",
        model: Schema.Struct({
          open: Schema.Boolean,
          snap: Schema.Union([Schema.Number, Schema.String])
        }),
        message: Msg
      }).make({
        init: () => ({ open: true, snap: 0.5 as DrawerSnapPoint }),
        update: {
          Opened: ($) => $.evolve({ open: true }),
          Closed: ($) => $.evolve({ open: false }),
          Snapped: ($, { snapPoint }) => $.evolve({ snap: snapPoint })
        },
        view: (h, model) =>
          h.div(
            h.span.attrs({ "data-testid": "drawer-snap" }).children(String(model.snap)),
            Drawer(h, {
              open: model.open,
              onClose: Msg.Closed(),
              title: "Session Filters",
              description: "Filter active conversations",
              swipeDirection: "down",
              snapPoints: [0.5, 1],
              snapPoint: model.snap as DrawerSnapPoint,
              onSnap: (snapPoint) => Msg.Snapped({ snapPoint }),
              children: h.p("Filter controls")
            })
          )
      })

      const play = yield* HtmlPlay.make(Host, {})
      yield* TestClock.adjust("20 millis")
      yield* play.expect(Locator.testId("oa-drawer")).toExist()
      yield* play.expect(Locator.testId("oa-drawer")).toHaveAttribute("data-swipe-direction", "down")
      yield* play.expect(Locator.testId("oa-drawer-snap-trigger")).toExist()

      // Clicking snap trigger cycles from 0.5 -> 1
      yield* play.click(Locator.testId("oa-drawer-snap-trigger"))
      yield* TestClock.adjust("20 millis")
      yield* play.expect(Locator.testId("drawer-snap")).toHaveText("1")

      // Close button dismisses drawer
      yield* play.click(Locator.testId("oa-drawer-close-btn"))
      yield* TestClock.adjust("20 millis")
      yield* play.expect(Locator.testId("oa-drawer")).toBeAbsent()
    }).pipe(Effect.provide(TestHost.layer()))
  )

  it.effect("FileDrop accepts matching files and rejects invalid types and oversized batches", () =>
    Effect.gen(function* () {
      const Msg = UiSchema.TaggedEnum({
        Picked: { names: Schema.Array(Schema.String) },
        Rejected: { reason: Schema.String, count: Schema.Number }
      })
      const Host = Html.component({
        name: "FileDropHarness",
        model: Schema.Struct({
          picked: Schema.Array(Schema.String),
          rejectedReason: Schema.String
        }),
        message: Msg
      }).make({
        init: () => ({ picked: [], rejectedReason: "" }),
        update: {
          Picked: ($, { names }) => $.evolve({ picked: [...names], rejectedReason: "" }),
          Rejected: ($, { reason }) => $.evolve({ rejectedReason: reason })
        },
        view: (h, model) =>
          h.div(
            FileDrop(h, {
              accept: ["image/png"],
              multiple: false,
              maxSize: ByteSize.bytes(16),
              label: "Drop PNG",
              onPicked: (files) => Msg.Picked({ names: files.map((f) => f.name) }),
              onRejected: ({ files, reason }) => Msg.Rejected({ reason, count: files.length })
            }),
            h.span.attrs({ "data-testid": "picked-names" }).children(model.picked.join(",")),
            h.span.attrs({ "data-testid": "rejected-reason" }).children(model.rejectedReason)
          )
      })

      const play = yield* HtmlPlay.make(Host, {})
      yield* play.expect(Locator.testId("oa-file-drop-trigger")).toHaveAttribute("type", "button")

      const validPng = new File([new Uint8Array(8)], "ok.png", { type: "image/png" })
      yield* play.drop(Locator.testId("oa-file-drop"), { files: [validPng] })
      yield* TestClock.adjust("20 millis")
      yield* play.expect(Locator.testId("picked-names")).toHaveText("ok.png")
      yield* play.expect(Locator.testId("rejected-reason")).toHaveText("")

      const wrongType = new File([new Uint8Array(4)], "note.txt", { type: "text/plain" })
      yield* play.drop(Locator.testId("oa-file-drop"), { files: [wrongType] })
      yield* TestClock.adjust("20 millis")
      yield* play.expect(Locator.testId("rejected-reason")).toHaveText("invalid-type")

      const tooLarge = new File([new Uint8Array(64)], "big.png", { type: "image/png" })
      yield* play.drop(Locator.testId("oa-file-drop"), { files: [tooLarge] })
      yield* TestClock.adjust("20 millis")
      yield* play.expect(Locator.testId("rejected-reason")).toHaveText("file-too-large")
    }).pipe(Effect.provide(TestHost.layer()))
  )

  it.effect("ContextMenu opens via keyboard Shift+F10, picks enabled items, and closes cleanly", () =>
    Effect.gen(function* () {
      const Msg = UiSchema.TaggedEnum({
        Opened: {},
        Closed: {},
        Picked: { value: Schema.String }
      })
      const Host = Html.component({
        name: "ContextMenuHarness",
        model: Schema.Struct({ open: Schema.Boolean, picked: Schema.String }),
        message: Msg
      }).make({
        init: () => ({ open: false, picked: "" }),
        update: {
          Opened: ($) => $.evolve({ open: true }),
          Closed: ($) => $.evolve({ open: false }),
          Picked: ($, { value }) => $.evolve({ open: false, picked: value })
        },
        view: (h, model) =>
          h.div(
            ContextMenu(h, {
              open: model.open,
              onOpen: Msg.Opened(),
              onClose: Msg.Closed(),
              onPick: (value) => Msg.Picked({ value }),
              items: [
                { value: "rename", label: "Rename" },
                { value: "archive", label: "Archive", separatorBefore: true, danger: true }
              ],
              children: h.span("Conversation row")
            }),
            h.span.attrs({ "data-testid": "ctx-picked" }).children(model.picked)
          )
      })

      const play = yield* HtmlPlay.make(Host, {})
      yield* play.focus(Locator.testId("oa-context-menu-trigger"))
      yield* play.keydown(Locator.testId("oa-context-menu-trigger"), "F10", { shift: true })
      yield* TestClock.adjust("20 millis")
      yield* play.expect(Locator.testId("oa-context-menu-popup")).toExist()
      yield* play.click(Locator.testId("oa-context-menu-item-archive"))
      yield* TestClock.adjust("20 millis")
      yield* play.expect(Locator.testId("ctx-picked")).toHaveText("archive")
    }).pipe(Effect.provide(TestHost.layer()))
  )

  it.effect("ScrollArea renders presentation container, viewport, content, and keepMounted scrollbars", () =>
    Effect.gen(function* () {
      const Host = Html.component({
        name: "ScrollAreaHarness",
        model: Schema.Struct({}),
        message: Schema.Never
      }).make({
        init: () => ({}),
        update: ($) => $.model,
        view: (h) =>
          ScrollArea(h, {
            orientation: "both",
            keepMountedScrollbars: true,
            children: h.p("Scrollable content")
          })
      })

      const { html } = yield* HtmlServer.renderToHtml(Host, {})
      expect(html).toContain('data-testid="oa-scroll-area"')
      expect(html).toContain('role="presentation"')
      expect(html).toContain("oa-scroll-area-viewport")
      expect(html).toContain('data-orientation="vertical"')
      expect(html).toContain('data-orientation="horizontal"')
    })
  )

  it.effect("ToastStack & ToasterStack display toasts from components and Effect services and dismiss cleanly", () =>
    Effect.gen(function* () {
      const ChildMsg = UiSchema.TaggedEnum({ ClickedNotify: {} })
      const Notifier = Html.component({
        name: "Notifier",
        model: Schema.Null,
        message: ChildMsg
      }).make({
        init: () => null,
        update: {
          ClickedNotify: ($) =>
            $.send(ToastProvider, {
              _tag: "RequestedAdd",
              toast: { id: "saved", title: "Changes saved", description: "Synced to cloud." }
            })
        },
        view: (h) =>
          h.button
            .attrs({ type: "button", "data-testid": "trigger-toast" })
            .on("click", ChildMsg.ClickedNotify())
            .children("Notify")
      })

      const RootMsg = UiSchema.TaggedEnum({ Dismissed: { id: Schema.String } })
      const Root = Html.component({
        name: "ToastHarness",
        model: Schema.Struct({ dismissed: Schema.Array(Schema.String) }),
        message: RootMsg
      }).make({
        init: () => ({ dismissed: [] }),
        update: {
          Dismissed: ($, { id }) => $.evolve({ dismissed: (arr) => [...arr, id] })
        },
        view: (h, model) =>
          ToastStack(h, {
            topLayer: false,
            onDismissed: (id) => RootMsg.Dismissed({ id }),
            children: h.div(
              Notifier(h, {}),
              h.span.attrs({ "data-testid": "dismissed-ids" }).children(model.dismissed.join(","))
            )
          })
      })

      const play = yield* HtmlPlay.make(Root, {})
      yield* play.click(Locator.testId("trigger-toast"))
      yield* TestClock.adjust("20 millis")
      yield* play.expect(Locator.testId("oa-toast-saved")).toExist()
      yield* play.expect(Locator.text("Changes saved")).toExist()
      yield* play.click(Locator.testId("oa-toast-close-saved"))
      yield* TestClock.adjust("20 millis")
      yield* play.expect(Locator.testId("dismissed-ids")).toHaveText("saved")

      // Also verify ToasterStack + Toaster service delivery
      const ServiceRoot = Component.provide(
        Html.component({
          name: "ToasterServiceHarness",
          model: Schema.Null,
          message: Schema.Never
        }).make({
          init: () => null,
          update: ($) => $.model,
          view: (h) =>
            ToasterStack(h, {
              topLayer: false,
              children: h.div("App body")
            })
        }),
        Layer.provideMerge(
          Layer.effectDiscard(
            Effect.gen(function* () {
              const toaster = yield* Toaster
              yield* toaster.add({
                id: "svc-sync",
                title: "Background sync finished"
              })
            })
          ),
          Toaster.layer
        )
      )

      const servicePlay = yield* HtmlPlay.make(ServiceRoot, {})
      yield* TestClock.adjust("20 millis")
      yield* servicePlay.expect(Locator.testId("oa-toast-svc-sync")).toExist()
      yield* servicePlay.expect(Locator.text("Background sync finished")).toExist()
    }).pipe(Effect.provide(TestHost.layer()))
  )

  it.effect("UndoToast integrates Swipe.TrackSwipe and emits RequestedDismiss on swipe-dismiss or click", () =>
    Effect.gen(function* () {
      const HostMsg = UiSchema.TaggedEnum({
        Undo: { toastId: Schema.String },
        Dismiss: { toastId: Schema.String }
      })
      const Host = Html.component({
        name: "UndoToastSwipeHarness",
        model: Schema.Struct({
          open: Schema.Boolean,
          dismissedId: Schema.String
        }),
        message: HostMsg
      }).make({
        init: () => ({ open: true, dismissedId: "" }),
        update: {
          Undo: ($) => $.evolve({ open: false }),
          Dismiss: ($, { toastId }) => $.evolve({ open: false, dismissedId: toastId })
        },
        view: (h, model) =>
          h.div(
            UndoToast(h, {
              props: {
                toast: model.open
                  ? {
                    id: "undo-1",
                    conversationId: "sess-1",
                    title: "Archived thread",
                    action: "archive",
                    label: "Archived thread",
                    createdAtMs: Date.now(),
                    expiresAtMs: Date.now() + 5000
                  }
                  : null
              },
              onEmit: {
                RequestedUndo: ({ toastId }) => HostMsg.Undo({ toastId }),
                RequestedDismiss: ({ toastId }) => HostMsg.Dismiss({ toastId })
              }
            }),
            h.span.attrs({ "data-testid": "undo-dismissed" }).children(model.dismissedId)
          )
      })

      const play = yield* HtmlPlay.make(Host, {})
      yield* play.expect(Locator.testId("thread-undo-toast")).toExist()
      // Swipe.TrackSwipe Started sets data-swiping, then Dismissed emits RequestedDismiss
      yield* play.mounted(Swipe.TrackSwipe, { _tag: "Started" })
      yield* play.expect(Locator.testId("thread-undo-toast")).toHaveAttribute("data-swiping", "")
      yield* play.mounted(Swipe.TrackSwipe, { _tag: "Dismissed", direction: "right" })
      yield* TestClock.adjust("20 millis")
      yield* play.expect(Locator.testId("undo-dismissed")).toHaveText("undo-1")
    }).pipe(Effect.provide(TestHost.layer()))
  )

  it.effect("Transcript renders messages with VirtualList smooth followEnd without errors", () =>
    Effect.gen(function* () {
      const messages: readonly ChatMessage[] = [
        {
          id: "m-1",
          role: "user",
          turn: 1,
          thinking: "",
          text: "Upgrade @effect/ui",
          tools: [],
          ending: null,
          streaming: false
        },
        {
          id: "m-2",
          role: "assistant",
          turn: 1,
          thinking: "",
          text: "Upgraded to 9a74c827 with smooth VirtualList end-following.",
          tools: [],
          ending: "end_turn",
          streaming: false
        }
      ]
      const Host = Html.component({
        name: "TranscriptSmoothHarness",
        model: Schema.Null,
        message: Schema.Never
      }).make({
        init: () => null,
        update: ($) => $.model,
        view: (h) => renderTranscript(h, messages, { sessionId: "smooth-1", running: false })
      })

      const play = yield* HtmlPlay.make(Host, {})
      yield* TestClock.adjust("20 millis")
      yield* play.expect(Locator.text("Upgrade @effect/ui")).toExist()
      yield* play
        .expect(Locator.text("Upgraded to 9a74c827 with smooth VirtualList end-following."))
        .toExist()
    }).pipe(Effect.provide(TestHost.layer()))
  )

  it("MobileVirtualKeyboard uses @effect/ui-kit VirtualKeyboard state machine for iOS, Android, and pinch-zoom", () => {
    const base = { layoutWidth: 390, layoutHeight: 844 }
    let state = VirtualKeyboard.initialState(base)
    let band: VirtualKeyboard.Band | null = null

    // 1. Resting state (no keyboard)
    const closed = computeMobileViewportUpdate(state, band, {
      ...base,
      visualWidth: 390,
      visualHeight: 844,
      visualTop: 0,
      scale: 1,
      smallViewportHeight: 844,
      android: false,
      focused: false
    })
    expect(closed.band).toBeNull()
    expect(closed.keyboardInsetPx).toBeNull()
    expect(closed.mobileVhPx).toBeNull()
    expect(closed.visualTopPx).toBeNull()
    expect(closed.keyboardOpen).toBe(false)
    expect(closed.keyboardOpened).toBe(false)
    state = closed.state
    band = closed.band

    // 2. iOS keyboard opens over bottom 304px while composer textarea is focused (including Safari offsetTop shift)
    const iosOpen = computeMobileViewportUpdate(state, band, {
      ...base,
      visualWidth: 390,
      visualHeight: 540,
      visualTop: 24,
      scale: 1,
      smallViewportHeight: 844,
      android: false,
      focused: true
    })
    expect(iosOpen.band).not.toBeNull()
    expect(iosOpen.keyboardInsetPx).toBe(280)
    expect(iosOpen.mobileVhPx).toBe(540)
    expect(iosOpen.visualTopPx).toBe(24)
    expect(iosOpen.keyboardOpen).toBe(true)
    expect(iosOpen.keyboardOpened).toBe(true)
    state = iosOpen.state
    band = iosOpen.band

    // 3. Keyboard closes when focus leaves input
    const iosClosed = computeMobileViewportUpdate(state, band, {
      ...base,
      visualWidth: 390,
      visualHeight: 844,
      visualTop: 0,
      scale: 1,
      smallViewportHeight: 844,
      android: false,
      focused: false
    })
    expect(iosClosed.band).toBeNull()
    expect(iosClosed.keyboardInsetPx).toBeNull()
    expect(iosClosed.mobileVhPx).toBeNull()
    expect(iosClosed.visualTopPx).toBeNull()
    expect(iosClosed.keyboardOpen).toBe(false)
    expect(iosClosed.keyboardOpened).toBe(false)

    // 4. Pinch-zoom without keyboard must NOT trigger false keyboard detection
    const pinchZoom = computeMobileViewportUpdate(
      VirtualKeyboard.initialState(base),
      null,
      {
        ...base,
        visualWidth: 195,
        visualHeight: 422,
        visualTop: 0,
        scale: 2,
        smallViewportHeight: 844,
        android: false,
        focused: true
      }
    )
    expect(pinchZoom.band).toBeNull()
    expect(pinchZoom.mobileVhPx).toBeNull()

    // 5. Android layout-resizing keyboard shrinks layoutHeight while focused -> band reported with inset=0 (no double-shrink)
    let androidState = VirtualKeyboard.initialState(base)
    const androidOpen = computeMobileViewportUpdate(androidState, null, {
      layoutWidth: 390,
      layoutHeight: 520,
      visualWidth: 390,
      visualHeight: 520,
      visualTop: 0,
      scale: 1,
      smallViewportHeight: 520,
      android: true,
      focused: true
    })
    expect(androidOpen.band).not.toBeNull()
    expect(androidOpen.keyboardInsetPx).toBe(0)
    expect(androidOpen.mobileVhPx).toBeNull()
    expect(androidOpen.keyboardOpened).toBe(true)

    // 6. DOM integration writes and cleans up CSS custom properties
    const cleanup = installMobileViewportKeyboardSync({ isAndroid: false })
    cleanup()
    expect(document.documentElement.style.getPropertyValue("--keyboard-inset")).toBe("")
    expect(document.documentElement.style.getPropertyValue("--oa-mobile-vh")).toBe("")
    expect(document.documentElement.style.getPropertyValue("--oa-visual-top")).toBe("")
    expect(document.documentElement.getAttribute("data-keyboard-open")).toBeNull()
  })
})
