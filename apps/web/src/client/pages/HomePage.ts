import { Subscription, UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { Effect, Queue, Schema, Stream } from "effect"
import { ExternalLink, InlinePair } from "@openagentsinc/ui"
import { renderMessageRow } from "@openagentsinc/ui/ai"
import { OAComposer } from "@openagentsinc/ui/composer/prosemirror"
import type { ActivityItem, ChatMessage } from "@openagentsinc/shared/wire.ts"
import { OpenAgentsMark as KitOpenAgentsMark } from "@openagentsinc/ui/icons"
import { SiteFooter, SiteHeader } from "../components/SiteChrome.ts"
import { Button, ButtonLink } from "@openagentsinc/ui/primitives"
import { HOME_FEATURES, HOME_HEADLINE, HOME_SUBTITLE } from "@openagentsinc/shared/home-copy.ts"

// The launch time and countdown feed the page's WebMCP launch tool (services/WebMcp.ts).
export const LAUNCH_TARGET_MS = Date.parse("2026-11-30T13:00:00-06:00")

export interface CountdownParts {
  readonly days: string
  readonly hours: string
  readonly mins: string
  readonly secs: string
  readonly launched: boolean
}

const pad2 = (n: number): string => String(n).padStart(2, "0")

export const computeCountdown = (nowMs: number): CountdownParts => {
  const diff = Math.max(0, LAUNCH_TARGET_MS - nowMs)
  const totalSec = Math.floor(diff / 1000)
  return {
    days: pad2(Math.floor(totalSec / 86400)),
    hours: pad2(Math.floor((totalSec % 86400) / 3600)),
    mins: pad2(Math.floor((totalSec % 3600) / 60)),
    secs: pad2(totalSec % 60),
    launched: diff === 0
  }
}

// Tests keep these stamps equal to apps/desktop/VERSION and apps/ios/project.yml.
export const HOME_RELEASE_VERSION = "1.0.0-rc15"
export const HOME_RELEASE_TAG = `v${HOME_RELEASE_VERSION}`
export const HOME_IOS_TESTFLIGHT_BUILD = "1465"

export const HomePlatform = Schema.Literals(["macos", "windows", "linux", "ios", "android"])
export type HomePlatform = typeof HomePlatform.Type

interface DownloadSpec {
  readonly id: HomePlatform
  /** The one download button. At most 3 words. */
  readonly cta: string
  /** The build and what it needs, as one muted line. */
  readonly detail: string
  readonly href: string
  readonly external?: boolean | undefined
  readonly ariaLabel: string
}

export const HOME_DOWNLOADS: Record<HomePlatform, DownloadSpec> = {
  macos: {
    id: "macos",
    cta: "Download for macOS",
    detail: `${HOME_RELEASE_VERSION} · Apple Silicon, macOS 14+`,
    href: "/download/latest/openagents-desktop-mac-arm64.dmg",
    ariaLabel: "Download OpenAgents for macOS on Apple Silicon"
  },
  windows: {
    id: "windows",
    cta: "Download for Windows",
    detail: `${HOME_RELEASE_VERSION} · Windows 10+, x64`,
    href: "/download/latest/openagents-desktop-win-x64.exe",
    ariaLabel: "Download OpenAgents for Windows x64"
  },
  linux: {
    id: "linux",
    cta: "Download for Linux",
    detail: `${HOME_RELEASE_VERSION} · AppImage, x86_64`,
    href: "/download/latest/openagents-desktop-linux-x86_64.AppImage",
    ariaLabel: "Download the OpenAgents AppImage for Linux x86_64"
  },
  ios: {
    id: "ios",
    cta: "Get iOS beta",
    detail: `TestFlight build ${HOME_IOS_TESTFLIGHT_BUILD} · iOS 18+`,
    href: "https://testflight.openagents.com",
    external: true,
    ariaLabel: "Install the OpenAgents iOS beta from TestFlight"
  },
  android: {
    id: "android",
    cta: "Download for Android",
    detail: `${HOME_RELEASE_VERSION} · APK, Android 8+`,
    href: "/download/latest/openagents-android-latest.apk",
    ariaLabel: "Download the OpenAgents APK for Android"
  }
}

interface OtherPlatformLink {
  readonly label: string
  readonly href: string
  readonly external?: boolean | undefined
  readonly testId: string
}

/** Every build, behind the quiet "Other platforms" switch. */
const OTHER_PLATFORM_LINKS: ReadonlyArray<OtherPlatformLink> = [
  { label: "macOS", href: HOME_DOWNLOADS.macos.href, testId: "home-platform-macos" },
  { label: "Windows", href: HOME_DOWNLOADS.windows.href, testId: "home-platform-windows" },
  {
    label: "Windows ARM",
    href: "/download/latest/openagents-desktop-win-arm64.exe",
    testId: "home-platform-windows-arm"
  },
  { label: "Linux", href: HOME_DOWNLOADS.linux.href, testId: "home-platform-linux" },
  { label: "iOS", href: HOME_DOWNLOADS.ios.href, external: true, testId: "home-platform-ios" },
  { label: "Android", href: HOME_DOWNLOADS.android.href, testId: "home-platform-android" },
  {
    label: "Releases",
    href: `https://github.com/OpenAgentsInc/openagents/releases/tag/${HOME_RELEASE_TAG}`,
    external: true,
    testId: "home-platform-releases"
  }
]

const detectBrowserPlatform = (): HomePlatform => {
  if (typeof navigator === "undefined") return "macos"
  const ua = (navigator.userAgent || "").toLowerCase()
  if (ua.includes("iphone") || ua.includes("ipad")) return "ios"
  if (ua.includes("android")) return "android"
  if (ua.includes("windows")) return "windows"
  if (ua.includes("linux")) return "linux"
  return "macos"
}

const HomePageModel = Schema.Struct({
  platform: HomePlatform,
  otherPlatformsOpen: Schema.Boolean,
  /** The example session's script position. */
  demoTick: Schema.Number
})

const HomePageMessage = UiSchema.TaggedEnum({
  DetectedPlatform: { platform: HomePlatform },
  ToggledOtherPlatforms: {},
  DemoTicked: {}
})

const platformDetectSubscription = Subscription.make(
  "openagents/HomePlatformDetect",
  Stream.suspend(() => {
    if (typeof window === "undefined") return Stream.empty
    const detected = detectBrowserPlatform()
    return detected === "macos"
      ? Stream.empty
      : Stream.make(HomePageMessage.DetectedPlatform({ platform: detected }))
  })
)

// Steps the example session. With reduced motion it does not run, and the
// page keeps the finished session it was rendered with.
const demoTickSubscription = Subscription.make(
  "openagents/HomeDemoTick",
  Stream.callback<typeof HomePageMessage.Type>((queue) =>
    Effect.acquireRelease(
      Effect.sync(() => {
        if (typeof window === "undefined") return undefined
        if (typeof window.matchMedia === "function" && window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
          return undefined
        }
        return window.setInterval(() => Queue.offerUnsafe(queue, HomePageMessage.DemoTicked()), DEMO_TICK_MS)
      }),
      (timer) => Effect.sync(() => (timer === undefined ? undefined : window.clearInterval(timer)))
    )
  )
)

// The canonical tile mark from the kit's geometry module (docs/design/MARK.md): the same
// drawing as the app icon, never redrawn here. CSS sets its rendered size.
const MarkTile = <Msg>(h: Html.H<Msg>) =>
  KitOpenAgentsMark(h, { variant: "tile", size: 112, className: "oa-lp-mark-svg" })

const AppleGlyph = <Msg>(h: Html.H<Msg>) =>
  h.svg
    .attrs({ viewBox: "0 0 24 24", width: "14", height: "14", fill: "currentColor", "aria-hidden": "true" })
    .children(
      h.path.attrs({
        d: "M17.05 20.28c-.98.95-2.05.8-3.08.35-1.09-.46-2.09-.48-3.24 0-1.44.62-2.2.44-3.06-.35C2.79 15.25 3.51 7.59 9.05 7.31c1.35.07 2.29.74 3.08.8 1.18-.24 2.31-.93 3.57-.84 1.51.12 2.65.72 3.4 1.8-3.12 1.87-2.38 5.98.48 7.13-.57 1.5-1.31 2.99-2.54 4.09l.01-.01zM12.03 7.25c-.15-2.23 1.66-4.07 3.74-4.25.29 2.58-2.34 4.5-3.74 4.25z"
      })
    )

const WindowsGlyph = <Msg>(h: Html.H<Msg>) =>
  h.svg
    .attrs({ viewBox: "0 0 24 24", width: "13", height: "13", fill: "currentColor", "aria-hidden": "true" })
    .children(
      h.path.attrs({
        d: "M3 5.55 10.35 4.5v7.05H3V5.55zm8.25-1.2L21 3v8.55h-9.75V4.35zM3 12.45h7.35v7.05L3 18.45v-6zm8.25 0H21V21l-9.75-1.35v-7.2z"
      })
    )

const LinuxGlyph = <Msg>(h: Html.H<Msg>) =>
  h.svg
    .attrs({
      viewBox: "0 0 24 24",
      width: "14",
      height: "14",
      fill: "none",
      stroke: "currentColor",
      "stroke-width": "1.5",
      "stroke-linecap": "round",
      "stroke-linejoin": "round",
      "aria-hidden": "true"
    })
    .children(
      h.rect.attrs({ x: "3", y: "4", width: "18", height: "16", rx: "2.5" }),
      h.path.attr("d", "m7 9 3 3-3 3"),
      h.path.attr("d", "M12.5 15H17")
    )

const MobileGlyph = <Msg>(h: Html.H<Msg>) =>
  h.svg
    .attrs({
      viewBox: "0 0 24 24",
      width: "14",
      height: "14",
      fill: "none",
      stroke: "currentColor",
      "stroke-width": "1.5",
      "stroke-linecap": "round",
      "stroke-linejoin": "round",
      "aria-hidden": "true"
    })
    .children(
      h.rect.attrs({ x: "7", y: "2.5", width: "10", height: "19", rx: "2.2" }),
      h.path.attr("d", "M11 18h2")
    )

const platformGlyph = <Msg>(h: Html.H<Msg>, id: HomePlatform) => {
  switch (id) {
    case "macos":
    case "ios":
      return AppleGlyph(h)
    case "windows":
      return WindowsGlyph(h)
    case "linux":
      return LinuxGlyph(h)
    case "android":
      return MobileGlyph(h)
  }
}

// The feature spline: one hairline curve from the mark to each statement.
const SPLINE_ROW = 44
const SPLINE_WIDTH = 168

const featureSplinePath = (index: number, count: number): string => {
  const mid = (count * SPLINE_ROW) / 2
  const y = index * SPLINE_ROW + SPLINE_ROW / 2
  const bend = SPLINE_WIDTH / 2
  return `M0 ${mid}C${bend} ${mid} ${bend} ${y} ${SPLINE_WIDTH} ${y}`
}

const navLink = <Msg>(
  h: Html.H<Msg>,
  label: string,
  href: string,
  options?: { readonly external?: boolean; readonly native?: boolean; readonly testId?: string }
) =>
  options?.external
    ? ExternalLink(h, {
        href,
        className: "oa-lp-link",
        attrs: { "data-testid": options.testId },
        children: label
      })
    : h.a
        .attrs({
          href,
          "data-native-nav": options?.native ? "true" : undefined,
          "data-testid": options?.testId
        })
        .class("oa-lp-link")
        .children(label)

// The example session beside the hero. It is built from the app's own thread
// and composer components, fed one scripted session a step at a time, and
// shown twice: in a Mac window and on a phone, in step. `tick` is the script
// position. It is a picture, so it is inert and assistive technology skips it.
const DEMO_REQUEST = "The login test fails on CI. Fix it."
const DEMO_ANSWER = "The test raced the token refresh. It now waits for the refresh. All 12 tests pass."
// The script runs on a 40 ms clock. The answer streams at about 100 tokens a
// second, the speed of a real reply: 16 characters a tick.
const DEMO_TICK_MS = 40
const DEMO_ANSWER_CHARS_PER_TICK = 16
const demoAt = (ms: number) => Math.round(ms / DEMO_TICK_MS)
const DEMO_REPLY_TICK = demoAt(500)
const DEMO_READ_TICK = demoAt(1300)
const DEMO_TEST_1_TICK = demoAt(1700)
const DEMO_TEST_1_DONE_TICK = demoAt(2900)
const DEMO_TEST_2_TICK = demoAt(3300)
const DEMO_TEST_2_DONE_TICK = demoAt(4700)
const DEMO_ANSWER_TICK = demoAt(4800)
const DEMO_DONE_TICK = DEMO_ANSWER_TICK + Math.ceil(DEMO_ANSWER.length / DEMO_ANSWER_CHARS_PER_TICK)
/** The finished session holds this long, then the script starts again. */
const DEMO_LOOP_TICKS = DEMO_DONE_TICK + demoAt(5000)

const demoActivity = (tick: number, device: string): ReadonlyArray<ActivityItem> => {
  const items: Array<ActivityItem> = []
  if (tick >= DEMO_REPLY_TICK) {
    items.push({ id: `${device}-think`, kind: "thought", text: "Read the test and the session code.", running: tick < DEMO_READ_TICK })
  }
  if (tick >= DEMO_READ_TICK) items.push({ id: `${device}-read-test`, kind: "view", path: "tests/login.test.ts", found: true, output: "", running: false })
  if (tick >= DEMO_TEST_1_TICK) {
    const done = tick >= DEMO_TEST_1_DONE_TICK
    items.push({
      id: `${device}-test-1`,
      kind: "command",
      command: "pnpm test login",
      exit: done ? 1 : null,
      timedOut: false,
      output: done ? "1 failed" : "",
      durationMs: 1800,
      running: !done
    })
  }
  if (tick >= DEMO_TEST_2_TICK) {
    const done = tick >= DEMO_TEST_2_DONE_TICK
    items.push({
      id: `${device}-test-2`,
      kind: "command",
      command: "pnpm test login",
      exit: done ? 0 : null,
      timedOut: false,
      output: done ? "12 passed" : "",
      durationMs: 2100,
      running: !done
    })
  }
  return items
}

// Each device gets its own message ids: the rows are keyed by id, and the two
// devices render in one view.
const demoMessages = (tick: number, device: string): ReadonlyArray<ChatMessage> => {
  const base = { thinking: "", tools: [], ending: null, turn: 1 }
  const user: ChatMessage = { ...base, id: `demo-${device}-user`, role: "user", text: DEMO_REQUEST, streaming: false }
  if (tick < DEMO_REPLY_TICK) return [user]
  const chars = Math.max(0, (tick - DEMO_ANSWER_TICK + 1) * DEMO_ANSWER_CHARS_PER_TICK)
  return [
    user,
    {
      ...base,
      id: `demo-${device}-reply`,
      role: "assistant",
      text: DEMO_ANSWER.slice(0, chars),
      activity: demoActivity(tick, device),
      streaming: tick < DEMO_DONE_TICK
    }
  ]
}

const DEMO_MODELS = [{ id: "agent-q", label: "Agent Q", provider: "OpenAgents", providerIcon: "sparkles" as const }]

// A device is a still of the launch film's model (scripts/home-frames) with
// the app's components laid over its screen at the device's own size.
const DEMO_FRAMES = { mac: "/home/macbook.webp", phone: "/home/iphone.webp" } as const

const demoDevice = <Msg>(h: Html.H<Msg>, device: "mac" | "phone", tick: number) =>
  h.div.class(`oa-lp-demo-device oa-lp-demo-${device}`).children(
    h.img.attrs({ src: DEMO_FRAMES[device], alt: "", decoding: "async", class: "oa-lp-demo-frame" }),
    h.div.class("oa-lp-demo-screen").children(
      h.div.class("oa-lp-demo-app").children(
        h.div
          .class("oa-lp-demo-thread")
          .attrs({ "data-slot": "message-group" })
          .children(...demoMessages(tick, device).map((message) => renderMessageRow(h, message, {}))),
        h.div.class("oa-lp-demo-composer").children(
          OAComposer(h, {
            key: `home-demo-composer-${device}`,
            props: {
              models: DEMO_MODELS,
              model: "agent-q",
              running: tick >= DEMO_REPLY_TICK && tick < DEMO_DONE_TICK,
              showContextStrip: false,
              allowMultiModel: false,
              testId: `home-demo-composer-${device}`
            },
            onEmit: () => undefined
          })
        )
      )
    )
  )

const HomeDemo = <Msg>(h: Html.H<Msg>, tick: number) =>
  h.div
    .attrs({ "aria-hidden": "true", inert: "", "data-testid": "home-demo" })
    .class("oa-lp-demo")
    .children(demoDevice(h, "mac", tick), demoDevice(h, "phone", tick))

/**
 * The public home page: the mark, one headline, one line, one download row
 * for the detected platform, and the features as two-tone statements.
 */
export const HomePage = Html.component({
  name: "HomePage",
  props: Schema.Struct({}),
  model: HomePageModel,
  message: HomePageMessage
}).make({
  // The page is served with the finished session, so it reads whole before
  // the script starts and without JavaScript.
  init: () => ({ platform: "macos" as HomePlatform, otherPlatformsOpen: false, demoTick: DEMO_DONE_TICK + demoAt(2000) }),
  subscriptions: () => [platformDetectSubscription, demoTickSubscription],
  update: {
    DetectedPlatform: ($, { platform }) => ({ ...$.model, platform }),
    ToggledOtherPlatforms: ($) => ({ ...$.model, otherPlatformsOpen: !$.model.otherPlatformsOpen }),
    DemoTicked: ($) => ({ ...$.model, demoTick: ($.model.demoTick + 1) % DEMO_LOOP_TICKS })
  },
  view: (h, model) => {
    const download = HOME_DOWNLOADS[model.platform]
    const splineHeight = HOME_FEATURES.length * SPLINE_ROW

    return h.div
      .attrs({ "data-testid": "launch-homepage" })
      .class("oa-lp-shell")
      .children(
        SiteHeader(h, "/"),

        h.main.class("oa-lp-main").children(
          h.section.attrs({ "aria-label": "Download OpenAgents" }).class("oa-lp-hero").children(
            h.div.class("oa-lp-hero-copy").children(
            h.h1.class("oa-lp-title").children(HOME_HEADLINE),
            h.p.class("oa-lp-subtitle").children(HOME_SUBTITLE),
            h.div
              .attrs({ "data-testid": "home-download-row", "data-platform": download.id })
              .class("oa-lp-actions")
              .children(
                ButtonLink(h, {
                  href: download.href,
                  external: download.external ?? false,
                  native: !download.external,
                  color: "primary",
                  variant: "solid",
                  size: "lg",
                  attrs: { "aria-label": download.ariaLabel, "data-testid": "home-download-primary" },
                  children: [platformGlyph(h, download.id), h.span(download.cta)]
                }),
                ButtonLink(h, {
                  href: "/chat",
                  color: "secondary",
                  variant: "outline",
                  size: "lg",
                  attrs: { "data-testid": "home-open-web" },
                  children: "Open in browser"
                })
              ),
            h.p.attrs({ "data-testid": "home-download-detail" }).class("oa-lp-detail").children(download.detail),
            Button(h, {
              color: "secondary",
              variant: "ghost",
              size: "sm",
              className: "oa-lp-other",
              attrs: {
                "aria-expanded": model.otherPlatformsOpen ? "true" : "false",
                "aria-controls": "home-other-platforms",
                "data-testid": "home-other-platforms-toggle"
              },
              onClick: HomePageMessage.ToggledOtherPlatforms(),
              children: "Other platforms"
            }),
            h.nav
              .attrs({
                id: "home-other-platforms",
                "aria-label": "Other platforms",
                "data-testid": "home-other-platforms",
                hidden: model.otherPlatformsOpen ? undefined : "hidden"
              })
              .class("oa-lp-platforms")
              .children(
                ...OTHER_PLATFORM_LINKS.map((link) =>
                  navLink(h, link.label, link.href, {
                    external: link.external ?? false,
                    native: !link.external,
                    testId: link.testId
                  })
                )
              )
            ),
            HomeDemo(h, model.demoTick)
          ),

          h.section
            .attrs({ "aria-label": "Features", "data-testid": "home-features" })
            .class("oa-lp-features")
            .children(
              h.div.attrs({ "aria-hidden": "true" }).class("oa-lp-spline").children(
                h.div.class("oa-lp-mark").children(MarkTile(h)),
                h.svg
                  .attrs({
                    viewBox: `0 0 ${SPLINE_WIDTH} ${splineHeight}`,
                    width: String(SPLINE_WIDTH),
                    height: String(splineHeight),
                    fill: "none"
                  })
                  .children(
                    ...HOME_FEATURES.map((_, index) =>
                      h.path.attrs({ d: featureSplinePath(index, HOME_FEATURES.length) })
                    )
                  )
              ),
              h.ul.class("oa-lp-statements").children(
                ...HOME_FEATURES.map((feature) =>
                  h.li.children(
                    InlinePair(h, { primary: feature.thing, muted: feature.value, size: "body" })
                  )
                )
              )
            )
        ),

        SiteFooter(h, "/")
      )
  }
})
