import { execFileSync, spawnSync } from "node:child_process"
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { describe, expect, it } from "vitest"

const testDir = dirname(fileURLToPath(import.meta.url))
const appDir = resolve(testDir, "..")
const binaryPath = join(appDir, "build", "PsionicCodeDesktop.app", "Contents", "MacOS", "PsionicCodeDesktop")
const infoPlistPath = join(appDir, "build", "PsionicCodeDesktop.app", "Contents", "Info.plist")

interface SelfTestReceipt {
  readonly ok: boolean
  readonly metalDeviceName: string
  readonly initialDefaultTheme: string
  readonly initialDefaultPermissionMode: string
  readonly initialDefaultPermissionLabel: string
  readonly singleWinnerApprovalLockedAt1: boolean
  readonly diffSpringCollapsedAndReexpanded: boolean
  readonly voiceSpectrumToggled: boolean
  readonly promptSubmittedCardsCount: number
  readonly psionicFramePixelWidth: number
  readonly psionicFramePixelHeight: number
  readonly nonBlackPixelRatio: number
  readonly brightGlyphOrRimPixels: number
  readonly accentPixels: number
  readonly windowAirlockMirrorVerified: boolean
  readonly composerCursorTrackingVerified: boolean
  readonly zeratulReducerAndBurstCoalesceVerified: boolean
  readonly onboardingChecklistVerified: boolean
  readonly minimalChatShowcaseVerified: boolean
  readonly minimalSidebarVerified?: boolean
  readonly fenixSandboxVerified?: boolean
  readonly zeronSuiteVerified?: boolean
  readonly sidebarErgonomicsVerified?: boolean
  readonly slabV2PlanesVerified?: boolean
  readonly frostShaderVerified?: boolean
  readonly drawBandsVerified?: boolean
  readonly liveFrostPassVerified?: boolean
  readonly roundedClipsVerified?: boolean
  readonly subpixelEmojiVerified?: boolean
  readonly frameRingSlots?: number
  readonly atlasLruEnabled?: boolean
  readonly v2PlanesLiveVerified?: boolean
  readonly auditGateVerified?: boolean
  readonly clipboardAndSelectionVerified?: boolean
  readonly selectionAndFindVerified?: boolean
  readonly virtualizedTimelineVerified?: boolean
  readonly terminalCellArtVerified?: boolean
  readonly gpuProbeCrashRecoveryVerified?: boolean
  readonly liveWorkspaceParityVerified?: boolean
  readonly sidecarIoSurfaceVerified?: boolean
  readonly pluginShaderAndPlatformVerified?: boolean
  readonly rewindDriveAndDisjointFoldVerified?: boolean
  readonly telemetry: {
    readonly appName: string
    readonly bundleIdentifier: string
    readonly coaxSchemaId: string
    readonly theme: string
    readonly permissionMode: string
    readonly permissionLabel: string
    readonly renderPasses: number
    readonly slabCount: number
    readonly glyphCount: number
    readonly atlasCachedGlyphs: number
    readonly loadedPsionicSans: boolean
    readonly loadedPsionicMono: boolean
    readonly fenwickTotalHeightPt: number
    readonly a11yNodeCount: number
  }
}

function readPngDimensions(pngBytes: Buffer): { width: number; height: number } {
  // PNG signature (8 B) + IHDR length (4 B) + 'IHDR' (4 B) + width (4 B BE) + height (4 B BE)
  const pngSig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
  expect(pngBytes.subarray(0, 8).equals(pngSig)).toBe(true)
  expect(pngBytes.subarray(12, 16).toString("ascii")).toBe("IHDR")
  return {
    width: pngBytes.readUInt32BE(16),
    height: pngBytes.readUInt32BE(20),
  }
}

describe.runIf(process.platform === "darwin")("Psionic Code Desktop — Coalesce Pure-GPU E2E", () => {
  it(
    "builds native Metal .app with zero WebKit/Electron linkage and passes offscreen GPU + Coax interaction self-test",
    () => {
      execFileSync("bash", ["./build.sh"], {
        cwd: appDir,
        stdio: "pipe",
        timeout: 120_000,
      })

      expect(existsSync(binaryPath)).toBe(true)
      expect(existsSync(infoPlistPath)).toBe(true)

      const otoolOut = execFileSync("otool", ["-L", binaryPath], {
        encoding: "utf8",
        timeout: 15_000,
      })
      expect(otoolOut).toContain("Metal.framework")
      expect(otoolOut).toContain("MetalKit.framework")
      expect(otoolOut).toContain("AppKit.framework")
      expect(otoolOut).toContain("CoreText.framework")
      expect(otoolOut).not.toMatch(/WebKit|JavaScriptCore|Electron/i)

      const plistXml = readFileSync(infoPlistPath, "utf8")
      expect(plistXml).toContain("com.openagents.psionic-desktop")
      expect(plistXml).toContain("<string>Psionic Code</string>")
      expect(plistXml).toContain("<key>CFBundleIconFile</key>")
      expect(plistXml).toContain("<string>AppIcon</string>")

      const icnsPath = join(appDir, "build", "PsionicCodeDesktop.app", "Contents", "Resources", "AppIcon.icns")
      expect(existsSync(icnsPath)).toBe(true)
      expect(readFileSync(icnsPath).byteLength).toBeGreaterThan(10_000)

      const outDir = mkdtempSync(join(tmpdir(), "psionic-desktop-e2e-"))
      try {
        const psionicPng = join(outDir, "psionic.png")
        const darklitPng = join(outDir, "darklit.png")
        const arcadePng = join(outDir, "arcade.png")
        const onboardingPng = join(outDir, "onboarding.png")
        const onboardingDonePng = join(outDir, "onboarding-done.png")
        const minimalChatPng = join(outDir, "minimal-chat.png")
        const cmdPalettePng = join(outDir, "c11-cmd-palette.png")
        const fileTreePng = join(outDir, "c11-file-tree.png")
        const diffViewerPng = join(outDir, "c11-diff-viewer.png")
        const splitPanesPng = join(outDir, "c11-split-panes.png")
        const c12IconRailPng = join(outDir, "c12-icon-rail.png")
        const c12HoverPeekPng = join(outDir, "c12-hover-peek.png")
        const c12RowMenuPng = join(outDir, "c12-row-menu.png")
        const c12SettingsSubnavPng = join(outDir, "c12-settings-subnav.png")
        const receiptJson = join(outDir, "receipt.json")

        execFileSync(
          binaryPath,
          [
            "--self-test",
            "--out-png",
            psionicPng,
            "--out-darklit-png",
            darklitPng,
            "--out-arcade-png",
            arcadePng,
            "--out-onboarding-png",
            onboardingPng,
            "--out-onboarding-done-png",
            onboardingDonePng,
            "--out-minimal-chat-png",
            minimalChatPng,
            "--out-cmd-palette-png",
            cmdPalettePng,
            "--out-file-tree-png",
            fileTreePng,
            "--out-diff-viewer-png",
            diffViewerPng,
            "--out-split-panes-png",
            splitPanesPng,
            "--out-c12-icon-rail-png",
            c12IconRailPng,
            "--out-c12-hover-peek-png",
            c12HoverPeekPng,
            "--out-c12-row-menu-png",
            c12RowMenuPng,
            "--out-c12-settings-subnav-png",
            c12SettingsSubnavPng,
            "--out-json",
            receiptJson,
          ],
          {
            cwd: appDir,
            stdio: "pipe",
            timeout: 30_000,
          },
        )

        const receipt = JSON.parse(readFileSync(receiptJson, "utf8")) as SelfTestReceipt
        expect(receipt.ok).toBe(true)
        expect(receipt.initialDefaultTheme).toBe("psionic")
        expect(receipt.initialDefaultPermissionMode).toBe("bypassPermissions")
        expect(receipt.initialDefaultPermissionLabel).toBe("Allow all")
        expect(receipt.singleWinnerApprovalLockedAt1).toBe(true)
        expect(receipt.diffSpringCollapsedAndReexpanded).toBe(true)
        expect(receipt.voiceSpectrumToggled).toBe(true)
        expect(receipt.windowAirlockMirrorVerified).toBe(true)
        expect(receipt.composerCursorTrackingVerified).toBe(true)
        expect(receipt.zeratulReducerAndBurstCoalesceVerified).toBe(true)
        expect(receipt.onboardingChecklistVerified).toBe(true)
        expect(receipt.minimalChatShowcaseVerified).toBe(true)
        expect(receipt.minimalSidebarVerified).toBe(true)
        expect(receipt.fenixSandboxVerified).toBe(true)
        expect(receipt.zeronSuiteVerified).toBe(true)
        expect(receipt.sidebarErgonomicsVerified).toBe(true)
        expect(receipt.slabV2PlanesVerified).toBe(true)
        expect(receipt.frostShaderVerified).toBe(true)
        expect(receipt.drawBandsVerified).toBe(true)
        expect(receipt.liveFrostPassVerified).toBe(true)
        expect(receipt.roundedClipsVerified).toBe(true)
        expect(receipt.subpixelEmojiVerified).toBe(true)
        expect(receipt.frameRingSlots).toBe(3)
        expect(receipt.atlasLruEnabled).toBe(true)
        expect(receipt.v2PlanesLiveVerified).toBe(true)
        expect(receipt.auditGateVerified).toBe(true)
        expect(receipt.clipboardAndSelectionVerified).toBe(true)
        expect(receipt.selectionAndFindVerified).toBe(true)
        expect(receipt.virtualizedTimelineVerified).toBe(true)
        expect(receipt.terminalCellArtVerified).toBe(true)
        expect(receipt.gpuProbeCrashRecoveryVerified).toBe(true)
        expect(receipt.liveWorkspaceParityVerified).toBe(true)
        expect(receipt.sidecarIoSurfaceVerified).toBe(true)
        expect(receipt.pluginShaderAndPlatformVerified).toBe(true)
        expect(receipt.rewindDriveAndDisjointFoldVerified).toBe(true)
        expect(receipt.promptSubmittedCardsCount).toBe(3)
        expect(receipt.telemetry.loadedPsionicSans).toBe(true)
        expect(receipt.telemetry.loadedPsionicMono).toBe(true)
        expect(receipt.telemetry.renderPasses).toBe(3)
        expect(receipt.telemetry.slabCount).toBeGreaterThanOrEqual(35)
        expect(receipt.telemetry.glyphCount).toBeGreaterThanOrEqual(400)
        expect(receipt.telemetry.fenwickTotalHeightPt).toBeGreaterThan(250)
        expect(receipt.telemetry.a11yNodeCount).toBeGreaterThanOrEqual(10)
        expect(receipt.nonBlackPixelRatio).toBeGreaterThan(0.25)
        expect(receipt.brightGlyphOrRimPixels).toBeGreaterThan(5000)
        expect(receipt.accentPixels).toBeGreaterThan(5000)

        for (const p of [
          psionicPng,
          darklitPng,
          arcadePng,
          onboardingPng,
          onboardingDonePng,
          minimalChatPng,
          cmdPalettePng,
          fileTreePng,
          diffViewerPng,
          splitPanesPng,
          c12IconRailPng,
          c12HoverPeekPng,
          c12RowMenuPng,
          c12SettingsSubnavPng,
        ]) {
          const bytes = readFileSync(p)
          expect(bytes.byteLength).toBeGreaterThan(40_000)
          const dims = readPngDimensions(bytes)
          expect(dims).toEqual({ width: 2560, height: 1680 })
        }
      } finally {
        rmSync(outDir, { recursive: true, force: true })
      }
    },
    150_000,
  )

  it(
    "meets instant-boot zero-loader TTFT and 120Hz keystroke-to-pixel performance ratchet guard (#15119)",
    () => {
      const rawReceipt = JSON.parse(
        execFileSync(binaryPath, ["--perf-bench"], {
          cwd: appDir,
          encoding: "utf8",
          env: { ...process.env, PSIONIC_BENCH_SPAWN_NS: process.hrtime.bigint().toString() },
          timeout: 30_000,
        }),
      ) as {
        readonly schema: string
        readonly surface: string
        readonly ok: boolean
        readonly initialScreen: string
        readonly permissionMode: string
        readonly initialRevealAnim: number
        readonly loadingIndicatorsVisible: number
      }
      expect(rawReceipt.schema).toBe("psionic.perf-receipt.v1")
      expect(rawReceipt.surface).toBe("desktop")
      expect(rawReceipt.ok).toBe(true)
      expect(rawReceipt.initialScreen).toBe("chat")
      expect(rawReceipt.permissionMode).toBe("bypassPermissions")
      expect(rawReceipt.initialRevealAnim).toBeCloseTo(1.0, 2)
      expect(rawReceipt.loadingIndicatorsVisible).toBe(0)

      const guardScript = resolve(appDir, "..", "..", "scripts", "psionic-perf-guard.mjs")
      const guardRun = spawnSync("node", [guardScript, "--check", "--surface", "desktop", "--samples", "5", "--json"], {
        cwd: resolve(appDir, "..", ".."),
        encoding: "utf8",
        timeout: 90_000,
      })
      const report = JSON.parse(guardRun.stdout || "{}") as {
        readonly ok: boolean
        readonly results: {
          readonly desktop: {
            readonly ok: boolean
            readonly measured: Record<string, number>
            readonly failures: ReadonlyArray<string>
          }
        }
      }
      expect(report.results?.desktop?.failures ?? [guardRun.stderr]).toEqual([])
      expect(guardRun.status).toBe(0)
      expect(report.ok).toBe(true)
      expect(report.results.desktop.ok).toBe(true)
      expect(report.results.desktop.measured.ttftMs).toBeLessThanOrEqual(200)
      expect(report.results.desktop.measured.engineTotalInitMs).toBeLessThanOrEqual(10)
      expect(report.results.desktop.measured.fenixSandboxInitMs).toBeLessThanOrEqual(2)
      expect(report.results.desktop.measured.onboardingBackdropMs).toBeLessThanOrEqual(0.1)
      expect(report.results.desktop.measured.keystrokeToPixelP95Ms).toBeLessThanOrEqual(8.33)
    },
    120_000,
  )
})

describe.runIf(process.platform === "linux")("Psionic Code Desktop (Linux) — Coalesce Pure-GPU E2E", () => {
  const linuxBin = join(appDir, "build", "linux", "PsionicCodeDesktop")

  it(
    "builds native SDL3 + OpenGL 3.3 Core + FreeType2 binary with zero WebKit/Electron linkage and passes offscreen GPU + Coax self-test",
    () => {
      execFileSync("bash", ["./build.sh"], {
        cwd: appDir,
        stdio: "pipe",
        timeout: 90_000,
      })

      expect(existsSync(linuxBin)).toBe(true)

      const lddOut = execFileSync("ldd", [linuxBin], {
        encoding: "utf8",
        timeout: 15_000,
      })
      expect(lddOut).toMatch(/libSDL3/i)
      expect(lddOut).toMatch(/libfreetype/i)
      expect(lddOut).toMatch(/libGL/i)
      expect(lddOut).not.toMatch(/WebKit|JavaScriptCore|Electron|chromium/i)

      const outDir = mkdtempSync(join(tmpdir(), "psionic-desktop-linux-e2e-"))
      try {
        const psionicPng = join(outDir, "psionic.png")
        const darklitPng = join(outDir, "darklit.png")
        const arcadePng = join(outDir, "arcade.png")
        const onboardingPng = join(outDir, "onboarding.png")
        const onboardingDonePng = join(outDir, "onboarding-done.png")
        const minimalChatPng = join(outDir, "minimal-chat.png")
        const cmdPalettePng = join(outDir, "c11-cmd-palette.png")
        const fileTreePng = join(outDir, "c11-file-tree.png")
        const diffViewerPng = join(outDir, "c11-diff-viewer.png")
        const splitPanesPng = join(outDir, "c11-split-panes.png")
        const c12IconRailPng = join(outDir, "c12-icon-rail.png")
        const c12HoverPeekPng = join(outDir, "c12-hover-peek.png")
        const c12RowMenuPng = join(outDir, "c12-row-menu.png")
        const c12SettingsSubnavPng = join(outDir, "c12-settings-subnav.png")
        const receiptJson = join(outDir, "receipt.json")

        execFileSync(
          linuxBin,
          [
            "--self-test",
            "--out-png",
            psionicPng,
            "--out-darklit-png",
            darklitPng,
            "--out-arcade-png",
            arcadePng,
            "--out-onboarding-png",
            onboardingPng,
            "--out-onboarding-done-png",
            onboardingDonePng,
            "--out-minimal-chat-png",
            minimalChatPng,
            "--out-cmd-palette-png",
            cmdPalettePng,
            "--out-file-tree-png",
            fileTreePng,
            "--out-diff-viewer-png",
            diffViewerPng,
            "--out-split-panes-png",
            splitPanesPng,
            "--out-c12-icon-rail-png",
            c12IconRailPng,
            "--out-c12-hover-peek-png",
            c12HoverPeekPng,
            "--out-c12-row-menu-png",
            c12RowMenuPng,
            "--out-c12-settings-subnav-png",
            c12SettingsSubnavPng,
            "--out-json",
            receiptJson,
          ],
          {
            cwd: appDir,
            stdio: "pipe",
            timeout: 30_000,
          },
        )

        const receipt = JSON.parse(readFileSync(receiptJson, "utf8")) as SelfTestReceipt
        expect(receipt.ok).toBe(true)
        expect(receipt.initialDefaultTheme).toBe("psionic")
        expect(receipt.initialDefaultPermissionMode).toBe("bypassPermissions")
        expect(receipt.initialDefaultPermissionLabel).toBe("Allow all")
        expect(receipt.singleWinnerApprovalLockedAt1).toBe(true)
        expect(receipt.diffSpringCollapsedAndReexpanded).toBe(true)
        expect(receipt.voiceSpectrumToggled).toBe(true)
        expect(receipt.windowAirlockMirrorVerified).toBe(true)
        expect(receipt.composerCursorTrackingVerified).toBe(true)
        expect(receipt.zeratulReducerAndBurstCoalesceVerified).toBe(true)
        expect(receipt.onboardingChecklistVerified).toBe(true)
        expect(receipt.minimalChatShowcaseVerified).toBe(true)
        expect(receipt.minimalSidebarVerified).toBe(true)
        expect(receipt.zeronSuiteVerified).toBe(true)
        expect(receipt.promptSubmittedCardsCount).toBe(3)
        expect(receipt.telemetry.loadedPsionicSans).toBe(true)
        expect(receipt.telemetry.loadedPsionicMono).toBe(true)
        expect(receipt.telemetry.renderPasses).toBe(3)
        expect(receipt.telemetry.slabCount).toBeGreaterThanOrEqual(25)
        expect(receipt.telemetry.glyphCount).toBeGreaterThanOrEqual(400)
        expect(receipt.telemetry.fenwickTotalHeightPt).toBeGreaterThan(250)
        expect(receipt.telemetry.a11yNodeCount).toBeGreaterThanOrEqual(10)
        expect(receipt.nonBlackPixelRatio).toBeGreaterThan(0.20)
        expect(receipt.brightGlyphOrRimPixels).toBeGreaterThan(3000)
        expect(receipt.accentPixels).toBeGreaterThan(3000)

        for (const p of [
          psionicPng,
          darklitPng,
          arcadePng,
          onboardingPng,
          onboardingDonePng,
          minimalChatPng,
          cmdPalettePng,
          fileTreePng,
          diffViewerPng,
          splitPanesPng,
          c12IconRailPng,
          c12HoverPeekPng,
          c12RowMenuPng,
          c12SettingsSubnavPng,
        ]) {
          const bytes = readFileSync(p)
          expect(bytes.byteLength).toBeGreaterThan(40_000)
          const dims = readPngDimensions(bytes)
          expect(dims).toEqual({ width: 2560, height: 1680 })
        }
      } finally {
        rmSync(outDir, { recursive: true, force: true })
      }
    },
    90_000,
  )

  it(
    "emits psionic.perf-receipt.v1 via headless Linux --perf-bench with zero-loader chat boot (#15119)",
    () => {
      const spawnNs = process.hrtime.bigint().toString()
      const raw = execFileSync(linuxBin, ["--perf-bench"], {
        cwd: appDir,
        encoding: "utf8",
        env: { ...process.env, PSIONIC_BENCH_CLOCK: "monotonic", PSIONIC_BENCH_SPAWN_NS: spawnNs },
        timeout: 30_000,
      })
      const receipt = JSON.parse(raw) as {
        readonly schema: string
        readonly surface: string
        readonly ok: boolean
        readonly platform: string
        readonly initialScreen: string
        readonly initialMode: string
        readonly permissionMode: string
        readonly initialRevealAnim: number
        readonly initialComposerFocused: boolean
        readonly composerReadyOnFirstFrame: boolean
        readonly loadingIndicatorsVisible: number
        readonly firstKeystrokeVerified: boolean
        readonly typingBurstVerified: boolean
        readonly ttffMs: number
        readonly ttftMs: number
        readonly keystrokeToPixelP95Ms: number
        readonly phasesMs: Record<string, number>
      }
      expect(receipt.schema).toBe("psionic.perf-receipt.v1")
      expect(receipt.surface).toBe("desktop")
      expect(receipt.ok).toBe(true)
      expect(receipt.platform).toBe("linux-opengl")
      expect(receipt.initialScreen).toBe("chat")
      expect(receipt.initialMode).toBe("live")
      expect(receipt.permissionMode).toBe("bypassPermissions")
      expect(receipt.initialRevealAnim).toBeCloseTo(1.0, 2)
      expect(receipt.initialComposerFocused).toBe(true)
      expect(receipt.composerReadyOnFirstFrame).toBe(true)
      expect(receipt.loadingIndicatorsVisible).toBe(0)
      expect(receipt.firstKeystrokeVerified).toBe(true)
      expect(receipt.typingBurstVerified).toBe(true)
      expect(receipt.ttffMs).toBeGreaterThan(0)
      expect(receipt.ttftMs).toBeGreaterThan(0)
      expect(receipt.keystrokeToPixelP95Ms).toBeLessThanOrEqual(8.33)
      expect(receipt.phasesMs.onboardingBackdropMs).toBeLessThanOrEqual(0.1)
      expect(receipt.phasesMs.seedInitialStreamMs).toBe(0)
    },
    60_000,
  )
})
