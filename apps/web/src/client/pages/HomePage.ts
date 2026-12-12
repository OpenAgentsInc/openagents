import { Schema } from "effect"
import { Html } from "effect/ui/html"
import { LandingPage, type LandingBentoSection } from "@openagentsinc/ui/showcase"
import landerContent from "../content/lander.json" with { type: "json" }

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
export const HOME_IOS_TESTFLIGHT_BUILD = "1466"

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

/**
 * The public home page on `/`: spacious edge-to-edge Darklit hero, release
 * announcement pill, featured blog card, and quiet footer.
 */
export const HomePage = Html.component({
  name: "HomePage",
  props: Schema.Struct({}),
  model: Schema.Struct({}),
  message: Schema.Never
}).make({
  init: () => ({}),
  update: {},
  view: (h) =>
    LandingPage(h, {
      ...landerContent,
      bentos: landerContent.bentos as ReadonlyArray<LandingBentoSection>,
      standalone: true,
      testId: "launch-homepage"
    })
})
