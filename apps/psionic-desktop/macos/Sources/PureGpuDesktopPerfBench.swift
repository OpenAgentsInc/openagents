import AppKit
import CoreGraphics
import Darwin
import Foundation
import Metal
import QuartzCore

// MARK: - Monotonic Nanosecond Clock (`CLOCK_MONOTONIC_RAW` == Node `process.hrtime.bigint()` on macOS)

@inline(__always)
func psionicMonotonicRawNs() -> UInt64 {
    clock_gettime_nsec_np(CLOCK_MONOTONIC_RAW)
}

@inline(__always)
func psionicElapsedMs(from startNs: UInt64, to endNs: UInt64) -> Double {
    guard endNs >= startNs else { return 0.0 }
    return Double(endNs - startNs) / 1_000_000.0
}

@inline(__always)
private func roundMs(_ v: Double) -> Double {
    (v * 1000.0).rounded() / 1000.0
}

private func percentile(_ sorted: [Double], _ p: Double) -> Double {
    guard !sorted.isEmpty else { return 0.0 }
    let idx = min(sorted.count - 1, max(0, Int(ceil(Double(sorted.count) * p)) - 1))
    return sorted[idx]
}

// MARK: - Engine Init Phase Telemetry

struct DesktopBootPhaseTimings: Codable, Sendable {
    var dyldAndPreMainMs: Double = 0
    var appKitBootstrapMs: Double = 0
    var fenixSandboxInitMs: Double = 0
    var metalDeviceAndQueueMs: Double = 0
    var shaderLibraryAndPipelinesMs: Double = 0
    var glyphAtlasInitMs: Double = 0
    var onboardingBackdropMs: Double = 0
    var seedInitialStreamMs: Double = 0
    var jarvisBootstrapMs: Double = 0
    var engineTotalInitMs: Double = 0
    var configureLaunchMs: Double = 0
    var viewAndAirlockInitMs: Double = 0
    var firstFrameCpuMs: Double = 0
    var firstFrameGpuMs: Double = 0
    var firstKeystrokeCpuMs: Double = 0
    var firstKeystrokeGpuMs: Double = 0
}

struct DesktopPerfBenchReceipt: Codable, Sendable {
    let schema: String
    let surface: String
    let ok: Bool
    let platform: String
    let metalDeviceName: String
    let metallibLoaded: Bool
    let binaryBytes: Int64
    let viewportWidthPt: Int
    let viewportHeightPt: Int
    let dpr: Double

    // Zero-loader & instant-typing truth gates
    let initialScreen: String
    let initialMode: String
    let permissionMode: String
    let initialRevealAnim: Double
    let initialComposerFocused: Bool
    let composerReadyOnFirstFrame: Bool
    let loadingIndicatorsVisible: Int
    let firstKeystrokeVerified: Bool
    let typingBurstVerified: Bool

    // Primary user-facing latency metrics (ms, from parent process spawn)
    let ttffMs: Double
    let ttftMs: Double
    let engineToFirstFrameMs: Double

    // Input & frame responsiveness metrics (ms)
    let keystrokeToPixelP50Ms: Double
    let keystrokeToPixelP95Ms: Double
    let keystrokeToPixelMaxMs: Double
    let frameCpuP50Ms: Double
    let frameCpuP95Ms: Double
    let frameGpuP50Ms: Double
    let frameGpuP95Ms: Double

    // Rendering & font diagnostics
    let nonBlackPixelRatio: Double
    let atlasGlyphsAfterFirstFrame: Int
    let loadedPsionicSans: Bool
    let loadedPsionicMono: Bool

    // Microsecond-granularity phase breakdown
    let phasesMs: DesktopBootPhaseTimings
}

// MARK: - Headless Cold-Start & Keystroke Responsiveness Benchmark (`--perf-bench`)

@MainActor
func runPerfBench(args: [String], mainEntryNs: UInt64) -> Int32 {
    let env = ProcessInfo.processInfo.environment
    let spawnNs: UInt64 = {
        if let raw = env["PSIONIC_BENCH_SPAWN_NS"], let parsed = UInt64(raw), parsed > 0, parsed <= mainEntryNs {
            return parsed
        }
        return mainEntryNs
    }()

    var outJsonPath = ""
    var i = 0
    while i < args.count {
        if args[i] == "--out-json", i + 1 < args.count {
            outJsonPath = args[i + 1]
            i += 1
        }
        i += 1
    }

    let tAppKit0 = psionicMonotonicRawNs()
    _ = NSApplication.shared
    NSApplication.shared.setActivationPolicy(.prohibited)

    let viewport = CGSize(width: 1280, height: 840)
    let dpr: CGFloat = 2.0
    let offscreenWin = NSWindow(
        contentRect: NSRect(origin: .zero, size: viewport),
        styleMask: [.titled, .closable, .miniaturizable, .resizable, .fullSizeContentView],
        backing: .buffered,
        defer: true
    )
    offscreenWin.isReleasedWhenClosed = false
    let tAppKit1 = psionicMonotonicRawNs()

    // Measure full PureGpuDesktopView + PureGpuDesktopEngine cold initialization
    let tView0 = psionicMonotonicRawNs()
    guard let hostView = PureGpuDesktopView(frame: NSRect(origin: .zero, size: viewport), dpr: dpr) else {
        fputs("ERROR: --perf-bench failed to initialize PureGpuDesktopView / Metal.\n", stderr)
        return 1
    }
    let engine = hostView.engine
    engine.windowTrafficLightsInsetPt = 68

    // Parse default launch config (identical to real app open with zero CLI flags!)
    let tCfg0 = psionicMonotonicRawNs()
    let launchCfg = DesktopLaunchConfig.parse(args: [], env: [:])
    engine.configureLaunch(launchCfg)
    let tCfg1 = psionicMonotonicRawNs()

    hostView.autoresizingMask = [.width, .height]
    offscreenWin.contentView = hostView
    hostView.layoutSubtreeIfNeeded()
    if launchCfg.screen == .onboarding {
        offscreenWin.makeFirstResponder(hostView)
    } else if launchCfg.screen == .minimalChat && launchCfg.mode == .demo {
        offscreenWin.makeFirstResponder(hostView)
    } else {
        hostView.focusComposerImmediately()
    }
    let tView1 = psionicMonotonicRawNs()

    // Offscreen 2560x1680 BGRA8 Metal render target matching real Retina window backing store
    let widthPx = Int(viewport.width * dpr)
    let heightPx = Int(viewport.height * dpr)
    let texDesc = MTLTextureDescriptor.texture2DDescriptor(
        pixelFormat: .bgra8Unorm,
        width: widthPx,
        height: heightPx,
        mipmapped: false
    )
    texDesc.usage = [.renderTarget, .shaderRead]
    texDesc.storageMode = .shared
    guard let targetTex = engine.device.makeTexture(descriptor: texDesc) else {
        fputs("ERROR: --perf-bench failed to allocate offscreen Metal texture.\n", stderr)
        return 1
    }

    func renderOneFrame(dt: Float = 1.0 / 120.0) -> (cpuMs: Double, gpuMs: Double, endNs: UInt64)? {
        let rpd = MTLRenderPassDescriptor()
        rpd.colorAttachments[0].texture = targetTex
        rpd.colorAttachments[0].loadAction = .clear
        rpd.colorAttachments[0].storeAction = .store
        rpd.colorAttachments[0].clearColor = MTLClearColor(red: 0, green: 0, blue: 0, alpha: 1)

        guard let cmd = engine.commandQueue.makeCommandBuffer() else { return nil }
        let tCpu0 = psionicMonotonicRawNs()
        engine.encodeFrame(into: rpd, commandBuffer: cmd, viewportPt: viewport, dt: dt)
        let tCpu1 = psionicMonotonicRawNs()
        cmd.commit()
        cmd.waitUntilCompleted()
        let tGpu1 = psionicMonotonicRawNs()
        hostView.syncAirlockFrameAfterBenchRender()
        return (
            cpuMs: psionicElapsedMs(from: tCpu0, to: tCpu1),
            gpuMs: psionicElapsedMs(from: tCpu1, to: tGpu1),
            endNs: tGpu1
        )
    }

    // 1. First rendered frame (TTFF)
    guard let firstFrame = renderOneFrame(dt: 1.0 / 120.0) else {
        fputs("ERROR: --perf-bench first frame render failed.\n", stderr)
        return 1
    }
    let ttffMs = psionicElapsedMs(from: spawnNs, to: firstFrame.endNs)
    let engineToFirstFrameMs = psionicElapsedMs(from: tView0, to: firstFrame.endNs)

    // Sample non-black pixel ratio on frame 1 (strided 4x4 for sub-millisecond verification)
    let bpr = widthPx * 4
    var pixelBuf = [UInt8](repeating: 0, count: bpr * heightPx)
    targetTex.getBytes(&pixelBuf, bytesPerRow: bpr, from: MTLRegionMake2D(0, 0, widthPx, heightPx), mipmapLevel: 0)
    var sampled = 0
    var nonBlack = 0
    var py = 0
    while py < heightPx {
        var px = 0
        let rowOff = py * bpr
        while px < widthPx {
            let o = rowOff + px * 4
            if pixelBuf[o] > 8 || pixelBuf[o + 1] > 8 || pixelBuf[o + 2] > 8 {
                nonBlack += 1
            }
            sampled += 1
            px += 4
        }
        py += 4
    }
    let nonBlackRatio = sampled > 0 ? Double(nonBlack) / Double(sampled) : 0.0
    let atlasGlyphsAfterFirstFrame = engine.atlas.glyphCount

    // Inspect zero-loader truth state on frame 1
    let initialScreen = engine.activeScreen.rawValue
    let initialMode = launchCfg.mode.rawValue
    let initialPermissionMode = engine.permissionMode.rawValue
    let initialRevealAnim = Double(engine.minimalChat.revealAnim)
    let isOnboarding = (engine.activeScreen == .onboarding)
    let composerVisibleAndPositioned = !hostView.composerField.isHidden && !engine.hitComposerTextInnerRect.isEmpty
    let isEditorFirstResponder =
        (offscreenWin.firstResponder === hostView.composerField) ||
        (hostView.composerField.currentEditor() != nil && offscreenWin.firstResponder === hostView.composerField.currentEditor())
    let initialComposerFocused = composerVisibleAndPositioned && engine.isComposerFocused && isEditorFirstResponder

    var loadingIndicatorsVisible = 0
    if isOnboarding { loadingIndicatorsVisible += 1 }
    if initialScreen == DesktopScreen.minimalChat.rawValue && initialRevealAnim < 0.99 { loadingIndicatorsVisible += 1 }
    if !initialComposerFocused { loadingIndicatorsVisible += 1 }

    let composerReadyOnFirstFrame = (initialScreen == DesktopScreen.minimalChat.rawValue)
        && initialRevealAnim >= 0.99
        && initialComposerFocused
        && loadingIndicatorsVisible == 0

    // 2. First keystroke acceptance & GPU pixel render (TTFT)
    let caretBefore = engine.lastComposerCaretRectPt
    var firstKeystrokeVerified = false
    var firstKeystrokeCpuMs = 0.0
    var firstKeystrokeGpuMs = 0.0
    var ttftMs = ttffMs

    if composerReadyOnFirstFrame {
        let tKey0 = psionicMonotonicRawNs()
        let firstChar = "p"
        if let editor = hostView.composerField.currentEditor() as? NSTextView {
            editor.string = firstChar
            editor.setSelectedRange(NSRange(location: 1, length: 0))
            hostView.composerField.stringValue = firstChar
            engine.syncComposerState(text: firstChar, selection: NSRange(location: 1, length: 0), focused: true)
        } else {
            hostView.composerField.stringValue = firstChar
            engine.syncComposerState(text: firstChar, selection: NSRange(location: 1, length: 0), focused: true)
        }
        if let keyFrame = renderOneFrame(dt: 1.0 / 120.0) {
            firstKeystrokeCpuMs = psionicElapsedMs(from: tKey0, to: keyFrame.endNs) - keyFrame.gpuMs
            firstKeystrokeGpuMs = keyFrame.gpuMs
            ttftMs = psionicElapsedMs(from: spawnNs, to: keyFrame.endNs)
            let caretAfter = engine.lastComposerCaretRectPt
            firstKeystrokeVerified = (engine.composerText == firstChar) && (caretAfter.minX > caretBefore.minX + 1.0)
        }
    } else {
        // Default launch blocked typing (e.g. onboarding screen or hidden composer); report blocked TTFT honestly.
        ttftMs = -1.0
    }

    // 3. 30-character keystroke-to-pixel burst latency (ensure minimalChat is active for apples-to-apples comparison)
    if engine.activeScreen != .minimalChat {
        engine.enterMinimalChat(mode: .live, startDemoScript: false)
        engine.minimalChat.revealAnim = 1.0
        hostView.focusComposerImmediately()
        _ = renderOneFrame(dt: 1.0 / 120.0)
    }

    let burstPhrase = "fix the race condition in auth"
    var keystrokeLatenciesMs: [Double] = []
    keystrokeLatenciesMs.reserveCapacity(burstPhrase.count)
    var typedSoFar = ""
    var firstCaretX: CGFloat = -1
    var prevCaretX: CGFloat = -1
    var caretMonotonicOk = true

    for ch in burstPhrase {
        let tk0 = psionicMonotonicRawNs()
        typedSoFar.append(ch)
        let nsLen = (typedSoFar as NSString).length
        let sel = NSRange(location: nsLen, length: 0)
        if let editor = hostView.composerField.currentEditor() as? NSTextView {
            editor.string = typedSoFar
            editor.setSelectedRange(sel)
        }
        hostView.composerField.stringValue = typedSoFar
        engine.syncComposerState(text: typedSoFar, selection: sel, focused: true)
        engine.handleComposerTextChangedForTBench()
        guard let f = renderOneFrame(dt: 1.0 / 120.0) else { break }
        keystrokeLatenciesMs.append(psionicElapsedMs(from: tk0, to: f.endNs))
        let cx = engine.lastComposerCaretRectPt.minX
        if firstCaretX < 0 {
            firstCaretX = cx
        }
        if prevCaretX >= 0 && cx < prevCaretX {
            caretMonotonicOk = false
        }
        prevCaretX = cx
    }
    let typingBurstVerified =
        (engine.composerText == burstPhrase) &&
        (keystrokeLatenciesMs.count == burstPhrase.count) &&
        caretMonotonicOk &&
        (prevCaretX > firstCaretX + 60.0)

    // 4. 60 steady-state frames (120Hz responsiveness budget check)
    var steadyCpuMs: [Double] = []
    var steadyGpuMs: [Double] = []
    steadyCpuMs.reserveCapacity(60)
    steadyGpuMs.reserveCapacity(60)
    for _ in 0..<60 {
        if let f = renderOneFrame(dt: 1.0 / 120.0) {
            steadyCpuMs.append(f.cpuMs)
            steadyGpuMs.append(f.gpuMs)
        }
    }

    // Cancel any background live Zeratul tasks cleanly before exit
    engine.shutdownLiveZeratul()

    let sortedKey = keystrokeLatenciesMs.sorted()
    let sortedCpu = steadyCpuMs.sorted()
    let sortedGpu = steadyGpuMs.sorted()

    let execPath = URL(fileURLWithPath: CommandLine.arguments[0]).resolvingSymlinksInPath().path
    let binBytes: Int64 = (try? FileManager.default.attributesOfItem(atPath: execPath)[.size] as? Int64) ?? 0

    var phases = engine.bootPhaseTimings
    phases.dyldAndPreMainMs = roundMs(psionicElapsedMs(from: spawnNs, to: mainEntryNs))
    phases.appKitBootstrapMs = roundMs(psionicElapsedMs(from: tAppKit0, to: tAppKit1))
    phases.configureLaunchMs = roundMs(psionicElapsedMs(from: tCfg0, to: tCfg1))
    phases.viewAndAirlockInitMs = roundMs(max(0.0, psionicElapsedMs(from: tView0, to: tView1) - phases.engineTotalInitMs - phases.configureLaunchMs))
    phases.firstFrameCpuMs = roundMs(firstFrame.cpuMs)
    phases.firstFrameGpuMs = roundMs(firstFrame.gpuMs)
    phases.firstKeystrokeCpuMs = roundMs(max(0.0, firstKeystrokeCpuMs))
    phases.firstKeystrokeGpuMs = roundMs(max(0.0, firstKeystrokeGpuMs))

    let ok = composerReadyOnFirstFrame && initialPermissionMode == "bypassPermissions" && firstKeystrokeVerified && typingBurstVerified && nonBlackRatio > 0.02

    let receipt = DesktopPerfBenchReceipt(
        schema: "psionic.perf-receipt.v1",
        surface: "desktop",
        ok: ok,
        platform: "macos-metal",
        metalDeviceName: engine.device.name,
        metallibLoaded: engine.loadedPrecompiledMetallib,
        binaryBytes: binBytes,
        viewportWidthPt: Int(viewport.width),
        viewportHeightPt: Int(viewport.height),
        dpr: Double(dpr),
        initialScreen: initialScreen,
        initialMode: initialMode,
        permissionMode: initialPermissionMode,
        initialRevealAnim: roundMs(initialRevealAnim),
        initialComposerFocused: initialComposerFocused,
        composerReadyOnFirstFrame: composerReadyOnFirstFrame,
        loadingIndicatorsVisible: loadingIndicatorsVisible,
        firstKeystrokeVerified: firstKeystrokeVerified,
        typingBurstVerified: typingBurstVerified,
        ttffMs: roundMs(ttffMs),
        ttftMs: ttftMs >= 0 ? roundMs(ttftMs) : -1.0,
        engineToFirstFrameMs: roundMs(engineToFirstFrameMs),
        keystrokeToPixelP50Ms: roundMs(percentile(sortedKey, 0.50)),
        keystrokeToPixelP95Ms: roundMs(percentile(sortedKey, 0.95)),
        keystrokeToPixelMaxMs: roundMs(sortedKey.last ?? 0.0),
        frameCpuP50Ms: roundMs(percentile(sortedCpu, 0.50)),
        frameCpuP95Ms: roundMs(percentile(sortedCpu, 0.95)),
        frameGpuP50Ms: roundMs(percentile(sortedGpu, 0.50)),
        frameGpuP95Ms: roundMs(percentile(sortedGpu, 0.95)),
        nonBlackPixelRatio: roundMs(nonBlackRatio),
        atlasGlyphsAfterFirstFrame: atlasGlyphsAfterFirstFrame,
        loadedPsionicSans: engine.atlas.loadedPsionicSans,
        loadedPsionicMono: engine.atlas.loadedPsionicMono,
        phasesMs: phases
    )

    let enc = JSONEncoder()
    enc.outputFormatting = [.prettyPrinted, .sortedKeys]
    if let data = try? enc.encode(receipt) {
        if !outJsonPath.isEmpty {
            let outURL = URL(fileURLWithPath: outJsonPath)
            try? FileManager.default.createDirectory(at: outURL.deletingLastPathComponent(), withIntermediateDirectories: true)
            try? data.write(to: outURL)
        }
        if let s = String(data: data, encoding: .utf8) {
            print(s)
        }
    }
    return 0
}
