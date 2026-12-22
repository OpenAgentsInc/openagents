import { Effect, Schema } from "effect"
import { Command, UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { CodeBlock, InspectorCard, RingGlyph, Row, RowList } from "@openagentsinc/ui"
import {
  invokeMobileBridgeRpc,
  isNativeIosBridgeAvailable,
  pingCoaxNative,
  readMobileInitSnapshot
} from "./bridge.ts"

export const MobileModel = Schema.Struct({
  hostLabel: Schema.String,
  bridgeSource: Schema.String,
  pingSeq: Schema.Number,
  pinging: Schema.Boolean,
  interactiveMarked: Schema.Boolean,
  fontsReady: Schema.Boolean
})
export type MobileModel = typeof MobileModel.Type

export const MobileProps = Schema.Struct({
  restoredPingSeq: Schema.optional(Schema.Number)
})
export type MobileProps = typeof MobileProps.Type

export const MobileMsg = UiSchema.TaggedEnum({
  BootCompleted: { fontsReady: Schema.Boolean },
  PingRequested: {},
  PingResolved: { seq: Schema.Number, source: Schema.String },
  PingFailed: {}
})
export type MobileMsg = typeof MobileMsg.Type

const BootMobileCommand = Command.make("psionic-mobile/Boot", { mode: "switch" }, () =>
  Effect.tryPromise(async () => {
    await invokeMobileBridgeRpc("boot.markInteractive", { ts: Date.now() })
    let fontsReady = false
    if (typeof document !== "undefined" && document.fonts) {
      await Promise.all([
        document.fonts.load('400 16px "Psionic Sans"'),
        document.fonts.load('400 13px "Psionic Mono"')
      ])
      await document.fonts.ready
      const faces = Array.from(document.fonts)
      const sansLoaded = faces.some(
        (f) =>
          f.family.replaceAll('"', "").replaceAll("'", "") === "Psionic Sans" &&
          f.status === "loaded"
      )
      const monoLoaded = faces.some(
        (f) =>
          f.family.replaceAll('"', "").replaceAll("'", "") === "Psionic Mono" &&
          f.status === "loaded"
      )
      const monoToken = getComputedStyle(document.documentElement)
        .getPropertyValue("--font-mono")
        .trim()
      fontsReady = sansLoaded && monoLoaded && monoToken.includes("Psionic Mono")
    }
    return fontsReady
  }).pipe(
    Effect.map((fontsReady) => MobileMsg.BootCompleted({ fontsReady })),
    Effect.orElseSucceed(() => MobileMsg.BootCompleted({ fontsReady: false }))
  )
)

const PingCoaxCommand = Command.make(
  "psionic-mobile/PingCoax",
  {
    args: { seq: Schema.Number },
    mode: "switch"
  },
  ({ seq }) =>
    Effect.tryPromise(() => pingCoaxNative(seq)).pipe(
      Effect.map(({ seq: nextSeq, source }) => MobileMsg.PingResolved({ seq: nextSeq, source })),
      Effect.orElseSucceed(() => MobileMsg.PingFailed())
    )
)

let lastObservedPingSeq = 1
export const getLastObservedPingSeq = (): number => lastObservedPingSeq

export const PsionicMobileApp = Html.component({
  name: "PsionicMobileApp",
  props: MobileProps,
  model: MobileModel,
  message: MobileMsg,
  restore: false
}).make({
  init: ($) => {
    const snap = readMobileInitSnapshot()
    const nativeIos = isNativeIosBridgeAvailable()
    const initialSeq = $.props.restoredPingSeq ?? snap.initialSeq
    lastObservedPingSeq = initialSeq
    return $.set({
      hostLabel: nativeIos ? "iOS WKWebView" : "Vite HMR",
      bridgeSource: nativeIos ? "coax-c11" : "ts-dev",
      pingSeq: initialSeq,
      pinging: false,
      interactiveMarked: false,
      fontsReady: false
    }).run(BootMobileCommand.make())
  },
  update: {
    BootCompleted: ($, { fontsReady }) =>
      $.set({
        ...$.model,
        interactiveMarked: true,
        fontsReady
      }),
    PingRequested: ($) =>
      $.set({
        ...$.model,
        pinging: true
      }).run(PingCoaxCommand.make({ seq: $.model.pingSeq })),
    PingResolved: ($, { seq, source }) => {
      lastObservedPingSeq = seq
      return $.set({
        ...$.model,
        pingSeq: seq,
        bridgeSource: source,
        pinging: false
      })
    },
    PingFailed: ($) =>
      $.set({
        ...$.model,
        pinging: false
      })
  },
  view: (h, model) => {
    const codeSample = [
      "psi remote --oa3e-v3",
      `# coax #authority ack=${model.pingSeq} (${model.bridgeSource})`
    ].join("\n")

    return h.main
      .class("pm-shell")
      .attrs({ "data-testid": "psionic-mobile-root" })
      .children(
        h.header.class("pm-header").children(
          h.div
            .class("pm-brand")
            .children(
              RingGlyph(h, { state: "mark", size: 14, testId: "brand-mark" }),
              h.h1.class("pm-title").children("Psionic Code")
            ),
          RingGlyph(h, {
            state: model.interactiveMarked ? "semantic" : "working",
            tone: "ok",
            size: 10,
            label: model.interactiveMarked ? "Connected" : "Working",
            testId: "status-ring"
          })
        ),
        InspectorCard(h, {
          name: "Hello world",
          ring: {
            state: model.pinging ? "working" : "semantic",
            tone: "ok",
            size: 12
          },
          bullets: ["Psionic Sans chrome", "Psionic Mono code", "Darklit void ground"],
          summary: "Effect UI over Coax C11 bridge.",
          action: {
            label: "Ping Coax",
            onPress: MobileMsg.PingRequested(),
            disabled: model.pinging,
            testId: "ping-coax-btn"
          },
          className: "pm-card-full",
          testId: "hello-card"
        }),
        RowList(h, {
          label: "Runtime",
          dividers: true,
          testId: "runtime-rows",
          children: [
            Row(h, {
              key: "host",
              size: "settings",
              ring: { state: "active", size: 10 },
              pair: { primary: "Host", muted: model.hostLabel }
            }),
            Row(h, {
              key: "fonts",
              size: "settings",
              ring: { state: "idle", settled: model.fontsReady, size: 10 },
              pair: {
                primary: "Typefaces",
                muted: model.fontsReady ? "Psionic Sans + Mono" : "Loading"
              }
            }),
            Row(h, {
              key: "seq",
              size: "settings",
              ring: {
                state: model.pinging ? "working" : "idle",
                settled: model.pingSeq > 0,
                size: 10
              },
              pair: {
                primary: "Coax sequence",
                muted: String(model.pingSeq),
                mutedTestId: "coax-seq-value"
              },
              testId: "coax-seq-row"
            })
          ]
        }),
        CodeBlock(h, {
          language: "sh",
          code: codeSample,
          showCopyButton: false,
          className: "pm-code",
          testId: "hello-codeblock"
        })
      )
  }
})
