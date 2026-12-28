import Darwin
import Foundation
import Metal
import MetalKit
import QuartzCore
import UIKit

// MARK: - Monotonic Nanosecond Clock (`CLOCK_MONOTONIC_RAW` == macOS host `process.hrtime.bigint()`)

@inline(__always)
func psionicMobileMonotonicRawNs() -> UInt64 {
    clock_gettime_nsec_np(CLOCK_MONOTONIC_RAW)
}

@inline(__always)
private func mobileElapsedMs(from startNs: UInt64, to endNs: UInt64) -> Double {
    guard endNs >= startNs else { return 0.0 }
    return Double(endNs - startNs) / 1_000_000.0
}

@inline(__always)
private func roundMobileMs(_ v: Double) -> Double {
    (v * 1000.0).rounded() / 1000.0
}

private func mobilePercentile(_ sorted: [Double], _ p: Double) -> Double {
    guard !sorted.isEmpty else { return 0.0 }
    let idx = min(sorted.count - 1, max(0, Int(ceil(Double(sorted.count) * p)) - 1))
    return sorted[idx]
}

// Captured as early as Swift static initializer load in the app binary.
private let psionicMobileProcessLoadNs: UInt64 = psionicMobileMonotonicRawNs()

// MARK: - Structured `psionic.perf-receipt.v1` Mobile Schema (#15119)

struct MobileBootPhaseTimings: Codable, Sendable {
    var dyldAndPreMainMs: Double = 0
    var inProcessLaunchToFirstFrameMs: Double = 0
    var uiKitAndSceneBootstrapMs: Double = 0
    var zeratulControllerInitMs: Double = 0
    var windowAttachAndLayoutMs: Double = 0
    var firstFrameCpuMs: Double = 0
    var firstFrameGpuMs: Double = 0
    var firstKeystrokeCpuMs: Double = 0
    var firstKeystrokeGpuMs: Double = 0
}

struct MobilePerfBenchReceipt: Codable, Sendable {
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

    // Zero-splash & instant-typing truth gates
    let initialScreen: String
    let uiMode: String
    let permissionMode: String
    let webViewMounted: Bool
    let initialRevealAnim: Double
    let initialComposerFocused: Bool
    let composerReadyOnFirstFrame: Bool
    let loadingIndicatorsVisible: Int
    let firstKeystrokeVerified: Bool
    let typingBurstVerified: Bool

    // Primary user-facing latency metrics (ms, from cold spawn)
    let ttffMs: Double
    let ttftMs: Double
    let controllerToFirstFrameMs: Double

    // Input & 120Hz frame responsiveness metrics (ms)
    let keystrokeToPixelP50Ms: Double
    let keystrokeToPixelP95Ms: Double
    let keystrokeToPixelMaxMs: Double
    let frameCpuP50Ms: Double
    let frameCpuP95Ms: Double
    let frameGpuP50Ms: Double
    let frameGpuP95Ms: Double

    // Rendering & glyph diagnostics
    let atlasGlyphsAfterFirstFrame: Int
    let phasesMs: MobileBootPhaseTimings
}

// MARK: - Cold-Start & Keystroke Responsiveness Benchmark Runner (`--perf-bench` / `PSIONIC_MOBILE_PERF_BENCH=1`)

@MainActor
enum PureGpuMobilePerfBench {
    static var didFinishLaunchingNs: UInt64 = 0
    private static var rootInitStartNs: UInt64 = 0
    private static var rootInitEndNs: UInt64 = 0
    private static var started = false

    nonisolated static func isEnabled() -> Bool {
        let args = CommandLine.arguments
        if args.contains("--perf-bench") { return true }
        let env = ProcessInfo.processInfo.environment
        if let raw = env["PSIONIC_MOBILE_PERF_BENCH"]?.trimmingCharacters(in: .whitespacesAndNewlines).lowercased(),
           raw == "1" || raw == "true" || raw == "yes"
        {
            return true
        }
        return false
    }

    nonisolated private static func resolveOutJsonPath() -> String {
        let args = CommandLine.arguments
        var i = 0
        while i < args.count {
            if args[i] == "--out-json", i + 1 < args.count {
                return args[i + 1]
            }
            if args[i].hasPrefix("--out-json=") {
                return String(args[i].dropFirst("--out-json=".count))
            }
            i += 1
        }
        if let envOut = ProcessInfo.processInfo.environment["PSIONIC_MOBILE_PERF_OUT"]?
            .trimmingCharacters(in: .whitespacesAndNewlines),
           !envOut.isEmpty
        {
            return envOut
        }
        return ""
    }

    static func recordRootViewDidLoad(startNs: UInt64, endNs: UInt64) {
        if rootInitStartNs == 0 { rootInitStartNs = startNs }
        if rootInitEndNs == 0 { rootInitEndNs = endNs }
    }

    static func notifyRootDidAppear(
        rootVC: PsionicRootContainerViewController,
        zeratulVC: PureGpuZeratulViewController?
    ) {
        guard isEnabled(), !started else { return }
        started = true
        // Run on the immediate next main-actor turn once UIWindow & CAMetalLayer bounds are active.
        DispatchQueue.main.async {
            let code = execute(rootVC: rootVC, zeratulVC: zeratulVC)
            fflush(stdout)
            fflush(stderr)
            exit(code)
        }
    }

    private static func execute(
        rootVC: PsionicRootContainerViewController,
        zeratulVC: PureGpuZeratulViewController?
    ) -> Int32 {
        let env = ProcessInfo.processInfo.environment
        let earliestInProcNs = min(
            psionicMobileProcessLoadNs,
            didFinishLaunchingNs > 0 ? didFinishLaunchingNs : psionicMobileProcessLoadNs
        )
        let spawnNs: UInt64 = {
            if let raw = env["PSIONIC_BENCH_SPAWN_NS"],
               let parsed = UInt64(raw),
               parsed > 0,
               parsed <= earliestInProcNs
            {
                return parsed
            }
            return earliestInProcNs
        }()

        guard let vc = zeratulVC,
              let mtkView = vc.metalView,
              let device = vc.device,
              let queue = vc.commandQueue,
              let atlas = vc.atlas
        else {
            fputs("ERROR: PureGpuMobilePerfBench missing PureGpuZeratulViewController Metal pipeline.\n", stderr)
            return 1
        }

        let tAttachDoneNs = psionicMobileMonotonicRawNs()
        if vc.view.bounds.width < 100 || vc.view.bounds.height < 100 {
            vc.view.frame = CGRect(x: 0, y: 0, width: 390, height: 844)
        }
        vc.view.layoutIfNeeded()
        mtkView.layoutIfNeeded()

        // Drive MTKView deterministically with GPU completion barriers so every frame's
        // CPU encode and Metal GPU execution latency are measured accurately.
        mtkView.isPaused = true
        mtkView.enableSetNeedsDisplay = false
        let metalLayer = mtkView.layer as? CAMetalLayer
        metalLayer?.allowsNextDrawableTimeout = false
        let displaySyncSel = Selector(("setDisplaySyncEnabled:"))
        var unthrottledSwapchain = false
        if let ml = metalLayer, ml.responds(to: displaySyncSel) {
            ml.setValue(false, forKey: "displaySyncEnabled")
            unthrottledSwapchain = true
        }

        // Wait briefly only if CAMetalLayer drawableSize is still settling on frame 0
        // (never touch mtkView.currentDrawable here, which would hold swapchain slot #0).
        var waitTicks = 0
        while mtkView.drawableSize.width < 64 && waitTicks < 20 {
            RunLoop.current.run(until: Date(timeIntervalSinceNow: 0.002))
            vc.view.layoutIfNeeded()
            mtkView.layoutIfNeeded()
            waitTicks += 1
        }

        // Simulator backboardd recycles triple-buffered CAMetalLayer drawables on 60Hz (16.67ms)
        // XPC compositor cadence regardless of displaySyncEnabled; keep MTKView's CADisplayLink
        // paused so it never steals drawables, and pace inter-frame harness dispatch outside the
        // timed [cpu0, gpu1] / [tk0, endNs] window so swapchain slots never starve artificially.
        func paceSwapchainBetweenFrames() {
            mtkView.isPaused = true
            #if targetEnvironment(simulator)
            RunLoop.current.run(until: Date(timeIntervalSinceNow: 0.019))
            #else
            if !unthrottledSwapchain {
                RunLoop.current.run(until: Date(timeIntervalSinceNow: 0.006))
            }
            #endif
            mtkView.isPaused = true
        }

        func renderOneMetalFrame() -> (cpuMs: Double, gpuMs: Double, endNs: UInt64)? {
            var cpu0: UInt64 = 0
            var cpu1: UInt64 = 0
            var gpu1: UInt64 = 0
            var ok = false
            autoreleasepool {
                cpu0 = psionicMobileMonotonicRawNs()
                mtkView.draw()
                cpu1 = psionicMobileMonotonicRawNs()
                if let barrier = queue.makeCommandBuffer() {
                    barrier.commit()
                    barrier.waitUntilCompleted()
                    gpu1 = psionicMobileMonotonicRawNs()
                    ok = true
                }
            }
            guard ok else { return nil }
            return (
                cpuMs: mobileElapsedMs(from: cpu0, to: cpu1),
                gpuMs: mobileElapsedMs(from: cpu1, to: gpu1),
                endNs: gpu1
            )
        }

        // Focus composer airlock immediately (zero-splash instant typing invariant)
        _ = vc.composerTextView.becomeFirstResponder()
        vc.isComposerFocused = true
        vc.updateComposerFrame()

        // 1. First rendered Metal frame (TTFF)
        guard let firstFrame = renderOneMetalFrame() else {
            fputs("ERROR: PureGpuMobilePerfBench failed to render Frame 1 on Metal.\n", stderr)
            return 1
        }
        let ttffMs = mobileElapsedMs(from: spawnNs, to: firstFrame.endNs)
        let controllerStart = rootInitStartNs > 0 ? rootInitStartNs : earliestInProcNs
        let controllerToFirstFrameMs = mobileElapsedMs(from: controllerStart, to: firstFrame.endNs)
        let atlasGlyphsAfterFirstFrame = atlas.glyphCount

        // Inspect zero-splash / zero-loader invariants on Frame 1
        let webViewMounted = rootVC.hasWebViewMounted
        let pairMounted = rootVC.hasPairViewMounted
        let initialScreen = (!webViewMounted && !pairMounted) ? "chat" : (pairMounted ? "pair" : "web")
        let initialRevealAnim = Double(vc.view.alpha)
        let metallibLoaded = (vc.bgPipeline != nil && vc.slabPipeline != nil && vc.glyphPipeline != nil)
        let composerPositioned = !vc.composerTextView.isHidden && vc.hitComposerRect.width > 100 && vc.hitComposerRect.height >= 36
        let initialComposerFocused = composerPositioned && vc.isComposerFocused

        var loadingIndicatorsVisible = 0
        if vc.isBusyBoot { loadingIndicatorsVisible += 1 }
        if webViewMounted || pairMounted { loadingIndicatorsVisible += 1 }
        if initialRevealAnim < 0.99 { loadingIndicatorsVisible += 1 }
        if !initialComposerFocused { loadingIndicatorsVisible += 1 }

        let composerReadyOnFirstFrame =
            (initialScreen == "chat") &&
            !webViewMounted &&
            (initialRevealAnim >= 0.99) &&
            initialComposerFocused &&
            (loadingIndicatorsVisible == 0)

        // 2. First keystroke acceptance & Metal GPU render (TTFT)
        var firstKeystrokeVerified = false
        var firstKeystrokeCpuMs = 0.0
        var firstKeystrokeGpuMs = 0.0
        var ttftMs = -1.0

        if composerReadyOnFirstFrame {
            let tKey0 = psionicMobileMonotonicRawNs()
            vc.composerTextView.insertText("p")
            mtkView.isPaused = true
            if let keyFrame = renderOneMetalFrame() {
                firstKeystrokeCpuMs = max(0.0, mobileElapsedMs(from: tKey0, to: keyFrame.endNs) - keyFrame.gpuMs)
                firstKeystrokeGpuMs = keyFrame.gpuMs
                ttftMs = mobileElapsedMs(from: spawnNs, to: keyFrame.endNs)
                firstKeystrokeVerified =
                    (vc.composerText == "p") &&
                    (vc.composerTextView.text == "p") &&
                    !vc.hitSendRect.isEmpty &&
                    (atlas.measureWidth("p", style: .sansBody) > 2.0)
            }
        }

        // 3. 30-character keystroke-to-pixel burst latency (via real UITextInput.insertText)
        vc.setComposerDraftAndSelection("", selectedRange: NSRange(location: 0, length: 0))
        paceSwapchainBetweenFrames()
        _ = renderOneMetalFrame()

        let burstPhrase = "fix the race condition in auth"
        var keystrokeLatenciesMs: [Double] = []
        keystrokeLatenciesMs.reserveCapacity(burstPhrase.count)
        var typedSoFar = ""
        var firstAdvanceWidth: Float = -1
        var prevAdvanceWidth: Float = -1
        var advanceMonotonicOk = true

        for ch in burstPhrase {
            paceSwapchainBetweenFrames()
            let tk0 = psionicMobileMonotonicRawNs()
            let chStr = String(ch)
            typedSoFar.append(ch)
            vc.composerTextView.insertText(chStr)
            mtkView.isPaused = true
            guard let f = renderOneMetalFrame() else { break }
            keystrokeLatenciesMs.append(mobileElapsedMs(from: tk0, to: f.endNs))
            let curWidth = atlas.measureWidth(typedSoFar, style: .sansBody)
            if firstAdvanceWidth < 0 { firstAdvanceWidth = curWidth }
            if prevAdvanceWidth >= 0 && curWidth < prevAdvanceWidth {
                advanceMonotonicOk = false
            }
            prevAdvanceWidth = curWidth
        }

        let typingBurstVerified =
            (vc.composerText == burstPhrase) &&
            (keystrokeLatenciesMs.count == burstPhrase.count) &&
            advanceMonotonicOk &&
            (prevAdvanceWidth > firstAdvanceWidth + 60.0)

        // 4. 60 steady-state 120Hz frames
        var steadyCpuMs: [Double] = []
        var steadyGpuMs: [Double] = []
        steadyCpuMs.reserveCapacity(60)
        steadyGpuMs.reserveCapacity(60)
        for _ in 0..<60 {
            paceSwapchainBetweenFrames()
            if let f = renderOneMetalFrame() {
                steadyCpuMs.append(f.cpuMs)
                steadyGpuMs.append(f.gpuMs)
            }
        }

        let sortedKey = keystrokeLatenciesMs.sorted()
        let sortedCpu = steadyCpuMs.sorted()
        let sortedGpu = steadyGpuMs.sorted()

        let execPath = Bundle.main.executablePath ?? CommandLine.arguments[0]
        let binBytes: Int64 = (try? FileManager.default.attributesOfItem(atPath: execPath)[.size] as? Int64) ?? 0

        let didLaunch = didFinishLaunchingNs > 0 ? didFinishLaunchingNs : earliestInProcNs
        let rStart = rootInitStartNs > 0 ? rootInitStartNs : didLaunch
        let rEnd = rootInitEndNs >= rStart ? rootInitEndNs : rStart
        let phases = MobileBootPhaseTimings(
            dyldAndPreMainMs: roundMobileMs(mobileElapsedMs(from: spawnNs, to: earliestInProcNs)),
            inProcessLaunchToFirstFrameMs: roundMobileMs(mobileElapsedMs(from: earliestInProcNs, to: firstFrame.endNs)),
            uiKitAndSceneBootstrapMs: roundMobileMs(mobileElapsedMs(from: earliestInProcNs, to: rStart)),
            zeratulControllerInitMs: roundMobileMs(mobileElapsedMs(from: rStart, to: rEnd)),
            windowAttachAndLayoutMs: roundMobileMs(mobileElapsedMs(from: rEnd, to: max(rEnd, tAttachDoneNs))),
            firstFrameCpuMs: roundMobileMs(firstFrame.cpuMs),
            firstFrameGpuMs: roundMobileMs(firstFrame.gpuMs),
            firstKeystrokeCpuMs: roundMobileMs(firstKeystrokeCpuMs),
            firstKeystrokeGpuMs: roundMobileMs(firstKeystrokeGpuMs)
        )

        #if targetEnvironment(simulator)
        let platformId = "ios-metal-simulator"
        #else
        let platformId = "ios-metal"
        #endif

        let ok = composerReadyOnFirstFrame && metallibLoaded && firstKeystrokeVerified && typingBurstVerified
        let receipt = MobilePerfBenchReceipt(
            schema: "psionic.perf-receipt.v1",
            surface: "mobile",
            ok: ok,
            platform: platformId,
            metalDeviceName: device.name,
            metallibLoaded: metallibLoaded,
            binaryBytes: binBytes,
            viewportWidthPt: Int(vc.view.bounds.width.rounded()),
            viewportHeightPt: Int(vc.view.bounds.height.rounded()),
            dpr: Double(atlas.dpr),
            initialScreen: initialScreen,
            uiMode: "zeratul",
            permissionMode: "bypassPermissions",
            webViewMounted: webViewMounted,
            initialRevealAnim: roundMobileMs(initialRevealAnim),
            initialComposerFocused: initialComposerFocused,
            composerReadyOnFirstFrame: composerReadyOnFirstFrame,
            loadingIndicatorsVisible: loadingIndicatorsVisible,
            firstKeystrokeVerified: firstKeystrokeVerified,
            typingBurstVerified: typingBurstVerified,
            ttffMs: roundMobileMs(ttffMs),
            ttftMs: ttftMs >= 0 ? roundMobileMs(ttftMs) : -1.0,
            controllerToFirstFrameMs: roundMobileMs(controllerToFirstFrameMs),
            keystrokeToPixelP50Ms: roundMobileMs(mobilePercentile(sortedKey, 0.50)),
            keystrokeToPixelP95Ms: roundMobileMs(mobilePercentile(sortedKey, 0.95)),
            keystrokeToPixelMaxMs: roundMobileMs(sortedKey.last ?? 0.0),
            frameCpuP50Ms: roundMobileMs(mobilePercentile(sortedCpu, 0.50)),
            frameCpuP95Ms: roundMobileMs(mobilePercentile(sortedCpu, 0.95)),
            frameGpuP50Ms: roundMobileMs(mobilePercentile(sortedGpu, 0.50)),
            frameGpuP95Ms: roundMobileMs(mobilePercentile(sortedGpu, 0.95)),
            atlasGlyphsAfterFirstFrame: atlasGlyphsAfterFirstFrame,
            phasesMs: phases
        )

        let enc = JSONEncoder()
        enc.outputFormatting = [.prettyPrinted, .sortedKeys]
        if let data = try? enc.encode(receipt), let jsonStr = String(data: data, encoding: .utf8) {
            let outPath = resolveOutJsonPath()
            if !outPath.isEmpty {
                let outURL = URL(fileURLWithPath: outPath)
                try? FileManager.default.createDirectory(at: outURL.deletingLastPathComponent(), withIntermediateDirectories: true)
                try? data.write(to: outURL)
            }
            let tmpDefault = URL(fileURLWithPath: NSTemporaryDirectory()).appendingPathComponent("psionic-mobile-perf-receipt.json")
            try? data.write(to: tmpDefault)
            print("PSIONIC_PERF_RECEIPT_BEGIN")
            print(jsonStr)
            print("PSIONIC_PERF_RECEIPT_END")
        }
        return ok ? 0 : 2
    }
}
