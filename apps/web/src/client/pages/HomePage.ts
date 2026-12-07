import { Subscription, UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { Schema, Stream } from "effect"
import { Button } from "@openagentsinc/ui/primitives"

// Kept for backwards-compatible imports across tests and utilities.
export const LAUNCH_TARGET_MS = Date.parse("2026-11-30T13:00:00-06:00")
export const HOME_RELEASE_VERSION = "1.0.0-rc11"
export const HOME_RELEASE_TAG = `v${HOME_RELEASE_VERSION}`
// Tests keep these stamps equal to apps/desktop/VERSION and apps/ios/project.yml.
export const HOME_IOS_TESTFLIGHT_BUILD = "1461"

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

export const HomePlatform = Schema.Literals(["macos", "windows", "linux", "mobile", "web"])
export type HomePlatform = typeof HomePlatform.Type

interface DownloadRowSpec {
  readonly label: string
  readonly detail: string
  readonly mono?: boolean | undefined
  readonly href: string
  readonly external?: boolean | undefined
  readonly kind: "download" | "external" | "arrow"
  readonly primary?: boolean | undefined
  readonly ariaLabel: string
  readonly testId: string
}

interface PlatformConfig {
  readonly id: HomePlatform
  readonly label: string
  readonly rows: readonly [DownloadRowSpec, DownloadRowSpec]
  readonly closingCtaLabel: string
  readonly closingCtaHref: string
  readonly closingCtaExternal?: boolean | undefined
}

const PLATFORM_CONFIGS: Record<HomePlatform, PlatformConfig> = {
  macos: {
    id: "macos",
    label: "macOS",
    rows: [
      {
        label: "Download",
        detail: `Version ${HOME_RELEASE_VERSION} · Apple Silicon (M1–M5), macOS 14+ · Notarized`,
        href: "/download/latest/openagents-desktop-mac-arm64.dmg",
        kind: "download",
        primary: true,
        ariaLabel: "Download OpenAgents for macOS Apple Silicon DMG",
        testId: "home-download-primary"
      },
      {
        label: "Releases",
        detail: "github.com/OpenAgentsInc/openagents/releases",
        mono: true,
        href: `https://github.com/OpenAgentsInc/openagents/releases/tag/${HOME_RELEASE_TAG}`,
        external: true,
        kind: "external",
        ariaLabel: "View OpenAgents releases on GitHub",
        testId: "home-download-secondary"
      }
    ],
    closingCtaLabel: "Download for macOS",
    closingCtaHref: "/download/latest/openagents-desktop-mac-arm64.dmg"
  },
  windows: {
    id: "windows",
    label: "Windows",
    rows: [
      {
        label: "Download",
        detail: `Version ${HOME_RELEASE_VERSION} · Windows 10+ · x64 (Intel / AMD)`,
        href: "/download/latest/openagents-desktop-win-x64.exe",
        kind: "download",
        primary: true,
        ariaLabel: "Download OpenAgents for Windows x64",
        testId: "home-download-primary"
      },
      {
        label: "ARM64",
        detail: `Version ${HOME_RELEASE_VERSION} · Windows 10+ · Snapdragon ARM64`,
        href: "/download/latest/openagents-desktop-win-arm64.exe",
        kind: "download",
        ariaLabel: "Download OpenAgents for Windows ARM64",
        testId: "home-download-secondary"
      }
    ],
    closingCtaLabel: "Download for Windows",
    closingCtaHref: "/download/latest/openagents-desktop-win-x64.exe"
  },
  linux: {
    id: "linux",
    label: "Linux",
    rows: [
      {
        label: "AppImage",
        detail: `Version ${HOME_RELEASE_VERSION} · Linux x86_64 universal bundle`,
        href: "/download/latest/openagents-desktop-linux-x86_64.AppImage",
        kind: "download",
        primary: true,
        ariaLabel: "Download OpenAgents Linux x86_64 AppImage",
        testId: "home-download-primary"
      },
      {
        label: ".deb & ARM64",
        detail: "Debian packages, ARM64 builds & SHA-256 checksums",
        href: "/download",
        kind: "arrow",
        ariaLabel: "View all Linux packages on /download",
        testId: "home-download-secondary"
      }
    ],
    closingCtaLabel: "Download for Linux",
    closingCtaHref: "/download/latest/openagents-desktop-linux-x86_64.AppImage"
  },
  mobile: {
    id: "mobile",
    label: "iOS & Android",
    rows: [
      {
        label: "iOS",
        detail: `TestFlight Beta (Build ${HOME_IOS_TESTFLIGHT_BUILD}) · iOS 18 or later`,
        href: "https://testflight.openagents.com",
        external: true,
        kind: "external",
        primary: true,
        ariaLabel: "Install OpenAgents iOS via TestFlight",
        testId: "home-download-primary"
      },
      {
        label: "Android",
        detail: `Version ${HOME_RELEASE_VERSION} · Signed APK · Android 8+`,
        href: "/download/latest/openagents-android-latest.apk",
        kind: "download",
        ariaLabel: "Download OpenAgents Android signed APK",
        testId: "home-download-secondary"
      }
    ],
    closingCtaLabel: "All Downloads",
    closingCtaHref: "/download"
  },
  web: {
    id: "web",
    label: "Web",
    rows: [
      {
        label: "Web App",
        detail: "Launch immediately in your browser — zero install",
        href: "/chat",
        kind: "arrow",
        primary: true,
        ariaLabel: "Launch OpenAgents Web Workspace",
        testId: "home-download-primary"
      },
      {
        label: "Starter Credits",
        detail: "Log in & connect GitHub to claim $100 in credits (first 50 testers)",
        href: "/login?next=%2Fchat",
        kind: "arrow",
        ariaLabel: "Log in to claim $100 in starter credits",
        testId: "home-download-secondary"
      }
    ],
    closingCtaLabel: "Open Web Workspace",
    closingCtaHref: "/chat"
  }
}

const PLATFORM_ORDER: ReadonlyArray<HomePlatform> = [
  "macos",
  "windows",
  "linux",
  "mobile",
  "web"
]

interface FeatureSectionSpec {
  readonly index: string
  readonly title: string
  readonly copy: string
  readonly imageSrc: string
  readonly imageAlt: string
}

const FEATURE_SECTIONS: ReadonlyArray<FeatureSectionSpec> = [
  {
    index: "01",
    title: "Chat & Tools",
    copy: "Stream live reasoning and compacted tool activity without a wall of noise. Run autonomously or approve commands step by step.",
    imageSrc: "/landing/01-chat-tools.webp",
    imageAlt: "OpenAgents chat showing live reasoning thoughts, compacted tool call batches, and a clean single-row composer"
  },
  {
    index: "02",
    title: "Every Device",
    copy: "Start a task on your Mac, check progress from iOS or Android, and finish in the browser. Every session stays synced live.",
    imageSrc: "/landing/02-every-device.webp",
    imageAlt: "OpenAgents Desktop macOS app and iOS mobile app synced on the same live coding session"
  },
  {
    index: "03",
    title: "Local & Cloud",
    copy: "Work directly inside local folders on your machine, or spin up isolated Linux cloud sandboxes with your GitHub repositories pre-cloned.",
    imageSrc: "/landing/03-local-cloud.webp",
    imageAlt: "OpenAgents Environments & Machines showing connected local MacBook workstation and isolated Linux cloud sandboxes"
  },
  {
    index: "04",
    title: "Clear Usage",
    copy: "Connect GitHub to claim $100 in starter credits (first 50 testers). Track real-time USD balance and per-model token spend right inside the app.",
    imageSrc: "/landing/04-usage-credits.webp",
    imageAlt: "OpenAgents Usage & Credits settings showing $48.72 remaining USD balance and per-model spend breakdown"
  },
  {
    index: "05",
    title: "Open Source",
    copy: "Apache-2.0 workspace UI built with Effect, native desktop and mobile shells, and built-in MCP and REST APIs.",
    imageSrc: "/landing/05-open-source.webp",
    imageAlt: "OpenAgentsInc/openagents open-source architecture and MCP 2026-07-28 configuration"
  }
]

const detectBrowserPlatform = (): HomePlatform => {
  if (typeof navigator === "undefined") return "macos"
  const ua = (navigator.userAgent || "").toLowerCase()
  if (ua.includes("iphone") || ua.includes("ipad") || ua.includes("android")) {
    return "mobile"
  }
  if (ua.includes("windows")) return "windows"
  if (ua.includes("linux") && !ua.includes("android")) return "linux"
  return "macos"
}

const HomePageModel = Schema.Struct({
  platform: HomePlatform
})

const HomePageMessage = UiSchema.TaggedEnum({
  SelectedPlatform: { platform: HomePlatform },
  DetectedPlatform: { platform: HomePlatform }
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

const OpenAgentsMark = <Msg>(h: Html.H<Msg>, size = 20) =>
  h.svg
    .attrs({
      viewBox: "0 0 64 64",
      width: String(size),
      height: String(size),
      fill: "none",
      stroke: "currentColor",
      "stroke-width": "5.5",
      "stroke-linecap": "round",
      "aria-hidden": "true"
    })
    .children(
      h.path.attr("d", "M21 17a19 19 0 1 0 22 0"),
      h.path.attr("d", "M32 8v24")
    )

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
      "stroke-width": "1.9",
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
      "stroke-width": "1.9",
      "stroke-linecap": "round",
      "stroke-linejoin": "round",
      "aria-hidden": "true"
    })
    .children(
      h.rect.attrs({ x: "7", y: "2.5", width: "10", height: "19", rx: "2.2" }),
      h.path.attr("d", "M11 18h2")
    )

const WebGlyph = <Msg>(h: Html.H<Msg>) =>
  h.svg
    .attrs({
      viewBox: "0 0 24 24",
      width: "14",
      height: "14",
      fill: "none",
      stroke: "currentColor",
      "stroke-width": "1.9",
      "stroke-linecap": "round",
      "stroke-linejoin": "round",
      "aria-hidden": "true"
    })
    .children(
      h.circle.attrs({ cx: "12", cy: "12", r: "9" }),
      h.path.attr("d", "M3.6 9h16.8"),
      h.path.attr("d", "M3.6 15h16.8"),
      h.path.attr("d", "M12 3a13.5 13.5 0 0 0 0 18"),
      h.path.attr("d", "M12 3a13.5 13.5 0 0 1 0 18")
    )

const GitHubGlyph = <Msg>(h: Html.H<Msg>, size = 15) =>
  h.svg
    .attrs({ viewBox: "0 0 24 24", width: String(size), height: String(size), fill: "currentColor", "aria-hidden": "true" })
    .children(
      h.path.attrs({
        d: "M12 2C6.48 2 2 6.58 2 12.23c0 4.52 2.87 8.35 6.84 9.7.5.1.68-.22.68-.49 0-.24-.01-1.04-.01-1.88-2.78.62-3.37-1.21-3.37-1.21-.45-1.19-1.11-1.5-1.11-1.5-.91-.64.07-.63.07-.63 1 .07 1.53 1.05 1.53 1.05.9 1.57 2.35 1.12 2.92.85.09-.66.35-1.12.64-1.38-2.22-.26-4.56-1.14-4.56-5.06 0-1.12.39-2.03 1.03-2.75-.1-.26-.45-1.3.1-2.71 0 0 .84-.27 2.75 1.05a9.35 9.35 0 0 1 5 0c1.91-1.32 2.75-1.05 2.75-1.05.55 1.41.2 2.45.1 2.71.64.72 1.03 1.63 1.03 2.75 0 3.93-2.34 4.8-4.57 5.05.36.32.68.94.68 1.9 0 1.37-.01 2.48-.01 2.82 0 .27.18.59.69.49A10.22 10.22 0 0 0 22 12.23C22 6.58 17.52 2 12 2z"
      })
    )

const DownloadGlyph = <Msg>(h: Html.H<Msg>, size = 16) =>
  h.svg
    .attrs({
      viewBox: "0 0 24 24",
      width: String(size),
      height: String(size),
      fill: "none",
      stroke: "currentColor",
      "stroke-width": "2",
      "stroke-linecap": "round",
      "stroke-linejoin": "round",
      "aria-hidden": "true"
    })
    .children(
      h.path.attr("d", "M12 4v11"),
      h.path.attr("d", "m7.5 11.5 4.5 4.5 4.5-4.5"),
      h.path.attr("d", "M5 19.5h14")
    )

const ExternalGlyph = <Msg>(h: Html.H<Msg>, size = 15) =>
  h.svg
    .attrs({
      viewBox: "0 0 24 24",
      width: String(size),
      height: String(size),
      fill: "none",
      stroke: "currentColor",
      "stroke-width": "2",
      "stroke-linecap": "round",
      "stroke-linejoin": "round",
      "aria-hidden": "true"
    })
    .children(
      h.path.attr("d", "M7 17 17 7"),
      h.path.attr("d", "M9 7h8v8")
    )

const ArrowRightGlyph = <Msg>(h: Html.H<Msg>, size = 15) =>
  h.svg
    .attrs({
      viewBox: "0 0 24 24",
      width: String(size),
      height: String(size),
      fill: "none",
      stroke: "currentColor",
      "stroke-width": "2",
      "stroke-linecap": "round",
      "stroke-linejoin": "round",
      "aria-hidden": "true"
    })
    .children(
      h.path.attr("d", "M5 12h14"),
      h.path.attr("d", "m13 6 6 6-6 6")
    )

const platformGlyph = <Msg>(h: Html.H<Msg>, id: HomePlatform) => {
  switch (id) {
    case "macos":
      return AppleGlyph(h)
    case "windows":
      return WindowsGlyph(h)
    case "linux":
      return LinuxGlyph(h)
    case "mobile":
      return MobileGlyph(h)
    case "web":
      return WebGlyph(h)
  }
}

const rowActionGlyph = <Msg>(h: Html.H<Msg>, kind: DownloadRowSpec["kind"]) => {
  switch (kind) {
    case "download":
      return DownloadGlyph(h, 16)
    case "external":
      return ExternalGlyph(h, 15)
    case "arrow":
      return ArrowRightGlyph(h, 15)
  }
}

/**
 * OpenAgents Product-First Landing Page — clear download instructions at top,
 * numbered product features with real screenshots, zero forced sign-in gate.
 */
export const HomePage = Html.component({
  name: "HomePage",
  props: Schema.Struct({}),
  model: HomePageModel,
  message: HomePageMessage
}).make({
  init: () => ({ platform: "macos" as HomePlatform }),
  subscriptions: () => [platformDetectSubscription],
  update: {
    SelectedPlatform: ($, { platform }) => ({ ...$.model, platform }),
    DetectedPlatform: ($, { platform }) => ({ ...$.model, platform })
  },
  view: (h, model) => {
    const active = PLATFORM_CONFIGS[model.platform]

    return h.div
      .attrs({ "data-testid": "launch-homepage" })
      .class("oa-lp-shell")
      .children(
        // Top navigation bar (whisper-quiet, no forced sign-in gate)
        h.header.class("oa-lp-nav").children(
          h.a
            .attrs({ href: "/", "data-native-nav": "true", "aria-label": "OpenAgents Home" })
            .class("oa-lp-nav-brand")
            .children(
              OpenAgentsMark(h, 20),
              h.span("OpenAgents")
            ),
          h.nav.attrs({ "aria-label": "Primary navigation" }).class("oa-lp-nav-links").children(
            h.a
              .attrs({ href: "/p", "data-testid": "home-public-projects-link" })
              .class("oa-lp-nav-link")
              .children("Public Projects"),
            h.a.attrs({ href: "/docs", "data-native-nav": "true" }).class("oa-lp-nav-link").children("Docs"),
            h.a.attrs({ href: "/download", "data-native-nav": "true" }).class("oa-lp-nav-link").children("Download"),
            h.a.attrs({ href: "/changelog", "data-native-nav": "true" }).class("oa-lp-nav-link").children("Changelog"),
            h.a
              .attrs({
                href: "https://github.com/OpenAgentsInc/openagents",
                target: "_blank",
                rel: "noopener noreferrer"
              })
              .class("oa-lp-nav-link oa-lp-nav-gh")
              .children(GitHubGlyph(h, 15), h.span("GitHub")),
            h.a
              .attrs({ href: "/login", "data-native-nav": "true", "data-testid": "home-signin-link" })
              .class("oa-lp-nav-link")
              .children("Log in"),
            h.a
              .attrs({ href: "/chat", "data-native-nav": "true", "data-testid": "home-open-web-nav" })
              .class("oa-lp-nav-cta")
              .children("Open Web")
          )
        ),

        // Main content column
        h.main.class("oa-lp-main").children(
          // Hero + OS Download Switcher
          h.section.attrs({ "aria-label": "Download OpenAgents" }).class("oa-lp-hero").children(
            h.div.attrs({ "aria-hidden": "true" }).class("oa-lp-hero-mark").children(
              OpenAgentsMark(h, 52)
            ),
            h.h1.class("oa-lp-hero-title").children("One coding agent. Every device."),
            h.p.class("oa-lp-hero-subtitle").children(
              "OpenAgents is a minimal coding workspace for Desktop, Web, iOS, and Android. Connect GitHub for $100 in starter credits (first 50 beta testers)."
            ),

            // Segmented OS switcher
            h.div
              .attrs({ role: "tablist", "aria-label": "Select platform", "data-testid": "home-platform-tabs" })
              .class("oa-lp-os-switcher")
              .children(
                ...PLATFORM_ORDER.map((platformId) => {
                  const cfg = PLATFORM_CONFIGS[platformId]
                  const isActive = model.platform === platformId
                  return Button(h, {
                    key: platformId,
                    color: "secondary",
                    variant: "ghost",
                    size: "sm",
                    selected: isActive,
                    className: isActive ? "oa-lp-os-tab is-active" : "oa-lp-os-tab",
                    attrs: {
                      role: "tab",
                      "aria-selected": isActive ? "true" : "false",
                      "data-testid": `home-os-tab-${platformId}`
                    },
                    onClick: HomePageMessage.SelectedPlatform({ platform: platformId }),
                    children: [platformGlyph(h, platformId), h.span(cfg.label)]
                  })
                })
              ),

            // 2-row direct download & releases box
            h.div
              .attrs({ "data-testid": "home-download-box", "data-platform": active.id })
              .class("oa-lp-dl-box")
              .children(
                ...active.rows.map((row) =>
                  h.div.class("oa-lp-dl-row").children(
                    h.span.class("oa-lp-dl-label").children(row.label),
                    h.span
                      .class(row.mono ? "oa-lp-dl-detail is-mono" : "oa-lp-dl-detail")
                      .children(row.detail),
                    h.a
                      .attrs({
                        href: row.href,
                        "data-native-nav": row.external ? undefined : "true",
                        target: row.external ? "_blank" : undefined,
                        rel: row.external ? "noopener noreferrer" : undefined,
                        "aria-label": row.ariaLabel,
                        "data-testid": row.testId
                      })
                      .class(row.primary ? "oa-lp-dl-action is-primary" : "oa-lp-dl-action")
                      .children(rowActionGlyph(h, row.kind))
                  )
                )
              ),

            // Quiet secondary strip below download box
            h.div.class("oa-lp-hero-links").children(
              h.a
                .attrs({ href: "/chat", "data-native-nav": "true", "data-testid": "home-launch-web-link" })
                .class("oa-lp-subtle-link")
                .children("Launch in browser →"),
              h.span.attrs({ "aria-hidden": "true" }).class("oa-lp-dot").children("·"),
              h.a
                .attrs({ href: "/download", "data-native-nav": "true", "data-testid": "home-all-downloads-link" })
                .class("oa-lp-subtle-link")
                .children("All platforms & SHA-256 checksums →")
            )
          ),

          // 5 Numbered Feature Sections (yoji.sh 3-column editorial rhythm)
          h.div.attrs({ "data-testid": "home-feature-sections" }).class("oa-lp-features").children(
            ...FEATURE_SECTIONS.map((sec) =>
              h.section
                .attrs({ "data-testid": `home-feature-${sec.index}` })
                .class("oa-lp-feature")
                .children(
                  h.div.class("oa-lp-feature-head").children(
                    h.div.class("oa-lp-feature-kicker").children(
                      OpenAgentsMark(h, 13),
                      h.span(sec.index)
                    ),
                    h.h2.class("oa-lp-feature-title").children(sec.title)
                  ),
                  h.p.class("oa-lp-feature-copy").children(sec.copy),
                  h.div.class("oa-lp-feature-media").children(
                    h.img.attrs({
                      src: sec.imageSrc,
                      alt: sec.imageAlt,
                      width: "1200",
                      height: "1280",
                      loading: sec.index === "01" ? "eager" : "lazy",
                      decoding: "async"
                    })
                  )
                )
            )
          ),

          // Closing Trust & Download Section
          h.section.attrs({ "aria-label": "Get OpenAgents" }).class("oa-lp-closing").children(
            h.h2.class("oa-lp-closing-title").children("Built in the open."),
            h.p.class("oa-lp-closing-subtitle").children(
              "Apache-2.0 workspace UI, native apps for every platform, and $100 in starter credits for the first 50 testers when you connect GitHub."
            ),
            h.div.class("oa-lp-closing-actions").children(
              h.a
                .attrs({
                  href: active.closingCtaHref,
                  "data-native-nav": active.closingCtaExternal ? undefined : "true",
                  target: active.closingCtaExternal ? "_blank" : undefined,
                  rel: active.closingCtaExternal ? "noopener noreferrer" : undefined,
                  "data-testid": "home-closing-download"
                })
                .class("oa-lp-cta-primary")
                .children(DownloadGlyph(h, 15), h.span(active.closingCtaLabel)),
              h.a
                .attrs({
                  href: "/chat",
                  "data-native-nav": "true",
                  "data-testid": "home-closing-web"
                })
                .class("oa-lp-cta-secondary")
                .children("Open Web App"),
              h.a
                .attrs({
                  href: "https://github.com/OpenAgentsInc/openagents",
                  target: "_blank",
                  rel: "noopener noreferrer",
                  "data-testid": "home-closing-github"
                })
                .class("oa-lp-cta-secondary")
                .children(GitHubGlyph(h, 15), h.span("View on GitHub"))
            ),
            h.div.attrs({ "aria-hidden": "true" }).class("oa-lp-closing-glow").children(
              OpenAgentsMark(h, 240)
            )
          )
        ),

        // Quiet 1-line Footer
        h.footer.class("oa-lp-footer").children(
          h.div.class("oa-lp-footer-brand").children(
            OpenAgentsMark(h, 16),
            h.span("OpenAgents")
          ),
          h.span.class("oa-lp-footer-copy").children("© 2026 OpenAgents, Inc."),
          h.nav.attrs({ "aria-label": "Footer links" }).class("oa-lp-footer-links").children(
            h.a.attrs({ href: "/download", "data-native-nav": "true" }).class("oa-lp-footer-link").children("Download"),
            h.a.attrs({ href: "/changelog", "data-native-nav": "true" }).class("oa-lp-footer-link").children("Changelog"),
            h.a.attrs({ href: "/docs", "data-native-nav": "true" }).class("oa-lp-footer-link").children("Docs"),
            h.a.attrs({ href: "/docs/mcp", "data-native-nav": "true" }).class("oa-lp-footer-link").children("MCP"),
            h.a.attrs({ href: "/docs/api", "data-native-nav": "true" }).class("oa-lp-footer-link").children("API"),
            h.a.attrs({ href: "/pricing", "data-native-nav": "true" }).class("oa-lp-footer-link").children("Pricing"),
            h.a.attrs({ href: "/privacy", "data-native-nav": "true" }).class("oa-lp-footer-link").children("Privacy"),
            h.a.attrs({ href: "/terms", "data-native-nav": "true" }).class("oa-lp-footer-link").children("Terms"),
            h.a
              .attrs({
                href: "https://github.com/OpenAgentsInc/openagents",
                target: "_blank",
                rel: "noopener noreferrer"
              })
              .class("oa-lp-footer-link")
              .children("GitHub")
          )
        )
      )
  }
})
