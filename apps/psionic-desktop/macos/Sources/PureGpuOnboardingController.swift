import AppKit
import CoreAudio
import CoreGraphics
import Foundation
import ImageIO
import Metal

// MARK: - Feature-Flag Screen & Mode Router (CLI args + env vars)

enum DesktopScreen: String, Codable, CaseIterable {
    case workbench = "workbench"
    case onboarding = "onboarding"
}

enum DesktopRunMode: String, Codable, CaseIterable {
    case live = "live"
    case demo = "demo"
}

struct DesktopLaunchConfig: Equatable {
    var screen: DesktopScreen = .workbench
    var mode: DesktopRunMode = .live
    var themeOverride: PureGpuDesktopEngine.DesktopTheme? = nil
    var onboardingAutoAdvance: Bool = true

    static func parse(args: [String], env: [String: String] = ProcessInfo.processInfo.environment) -> DesktopLaunchConfig {
        var cfg = DesktopLaunchConfig()

        if let rawScreen = env["PSIONIC_DESKTOP_SCREEN"]?.trimmingCharacters(in: .whitespacesAndNewlines).lowercased(),
           let parsed = DesktopScreen(rawValue: rawScreen)
        {
            cfg.screen = parsed
        }
        if let rawMode = env["PSIONIC_DESKTOP_MODE"]?.trimmingCharacters(in: .whitespacesAndNewlines).lowercased(),
           let parsed = DesktopRunMode(rawValue: rawMode)
        {
            cfg.mode = parsed
        }
        if let rawTheme = env["PSIONIC_DESKTOP_THEME"]?.trimmingCharacters(in: .whitespacesAndNewlines).lowercased() {
            cfg.themeOverride = parseTheme(rawTheme)
        }
        if let rawManual = env["PSIONIC_DESKTOP_ONBOARDING_MANUAL"]?.trimmingCharacters(in: .whitespacesAndNewlines).lowercased(),
           rawManual == "1" || rawManual == "true"
        {
            cfg.onboardingAutoAdvance = false
        }

        var i = 0
        while i < args.count {
            let arg = args[i]
            switch arg {
            case "--onboarding":
                cfg.screen = .onboarding
            case "--workbench":
                cfg.screen = .workbench
            case "--demo":
                cfg.mode = .demo
            case "--live":
                cfg.mode = .live
            case "--manual":
                cfg.onboardingAutoAdvance = false
            case "--screen":
                if i + 1 < args.count {
                    if let parsed = DesktopScreen(rawValue: args[i + 1].lowercased()) {
                        cfg.screen = parsed
                    }
                    i += 1
                }
            case "--mode":
                if i + 1 < args.count {
                    if let parsed = DesktopRunMode(rawValue: args[i + 1].lowercased()) {
                        cfg.mode = parsed
                    }
                    i += 1
                }
            case "--theme":
                if i + 1 < args.count {
                    cfg.themeOverride = parseTheme(args[i + 1].lowercased())
                    i += 1
                }
            default:
                if arg.hasPrefix("--screen=") {
                    let val = String(arg.dropFirst("--screen=".count)).lowercased()
                    if let parsed = DesktopScreen(rawValue: val) { cfg.screen = parsed }
                } else if arg.hasPrefix("--mode=") {
                    let val = String(arg.dropFirst("--mode=".count)).lowercased()
                    if let parsed = DesktopRunMode(rawValue: val) { cfg.mode = parsed }
                } else if arg.hasPrefix("--theme=") {
                    let val = String(arg.dropFirst("--theme=".count)).lowercased()
                    cfg.themeOverride = parseTheme(val)
                }
            }
            i += 1
        }
        return cfg
    }

    private static func parseTheme(_ raw: String) -> PureGpuDesktopEngine.DesktopTheme? {
        switch raw {
        case "psionic": return .psionic
        case "darklit": return .darklit
        case "arcade": return .arcade
        default: return nil
        }
    }
}

// MARK: - Onboarding Checklist Model & Real Zeratul Stack Phases

enum OnboardingPhaseId: String, CaseIterable {
    case daemon
    case pq4aWeights
    case zealotCartridges
    case dragoonRuntime
    case voiceCarrier
    case spatialWorkbench
}

enum OnboardingPhaseStatus: Int, Equatable {
    case pending = 0   // Empty rounded checkbox
    case loading = 1   // Spinning cyan arc spinner
    case done = 2      // Emerald green checkmark
    case fallback = 3  // Amber fallback (e.g. local Metal contested -> Cloud PQ4A)
}

struct OnboardingPhaseItem: Equatable {
    let id: OnboardingPhaseId
    let iconIndex: Float
    let title: String
    let demoDurationSec: Double
    let demoTelemetry: String
    var status: OnboardingPhaseStatus = .pending
    var telemetry: String = ""
    var startedAt: Double = 0
    var completedAt: Double = 0
    var checkPopAnim: Float = 0.0
    var checkPopVel: Float = 0.0
    var highlightAnim: Float = 0.0
}

@MainActor
final class PureGpuOnboardingState {
    var mode: DesktopRunMode = .demo
    var autoAdvance: Bool = true
    var phases: [OnboardingPhaseItem] = PureGpuOnboardingState.makeDefaultPhases()
    var activeIndex: Int = -1
    var phaseEnteredAt: Double = 0
    var initialDelaySec: Double = 0.48
    var startedAt: Double = 0
    var selectedRow: Int = -1
    var liveProbeTask: Task<Void, Never>? = nil
    var statusBanner: String = ""

    var completedCount: Int {
        phases.filter { $0.status == .done || $0.status == .fallback }.count
    }

    var allDone: Bool {
        !phases.isEmpty && completedCount == phases.count
    }

    var progressFraction: Float {
        guard !phases.isEmpty else { return 0 }
        var total: Float = 0
        for p in phases {
            switch p.status {
            case .done, .fallback: total += 1.0
            case .loading: total += 0.42
            case .pending: break
            }
        }
        return min(1.0, total / Float(phases.count))
    }

    static func makeDefaultPhases() -> [OnboardingPhaseItem] {
        [
            OnboardingPhaseItem(
                id: .daemon,
                iconIndex: 0,
                title: "Daemon",
                demoDurationSec: 0.78,
                demoTelemetry: "38ms"
            ),
            OnboardingPhaseItem(
                id: .pq4aWeights,
                iconIndex: 1,
                title: "PQ4A",
                demoDurationSec: 1.08,
                demoTelemetry: "Metal"
            ),
            OnboardingPhaseItem(
                id: .zealotCartridges,
                iconIndex: 2,
                title: "Zealot",
                demoDurationSec: 0.85,
                demoTelemetry: "8x"
            ),
            OnboardingPhaseItem(
                id: .dragoonRuntime,
                iconIndex: 3,
                title: "Dragoon",
                demoDurationSec: 0.82,
                demoTelemetry: "2x"
            ),
            OnboardingPhaseItem(
                id: .voiceCarrier,
                iconIndex: 4,
                title: "Voice",
                demoDurationSec: 0.74,
                demoTelemetry: "120Hz"
            ),
            OnboardingPhaseItem(
                id: .spatialWorkbench,
                iconIndex: 5,
                title: "3D UI",
                demoDurationSec: 0.70,
                demoTelemetry: "Metal"
            )
        ]
    }

    func reset(now: Double, mode: DesktopRunMode, autoAdvance: Bool) {
        liveProbeTask?.cancel()
        liveProbeTask = nil
        self.mode = mode
        self.autoAdvance = autoAdvance
        self.phases = Self.makeDefaultPhases()
        self.activeIndex = -1
        self.startedAt = now
        self.phaseEnteredAt = now
        self.selectedRow = -1
        self.statusBanner = ""
    }
}

// MARK: - Metal Backdrop Loader & Onboarding Screen Extension

extension PureGpuDesktopEngine {
    static func loadOnboardingBackdropTexture(device: MTLDevice) -> MTLTexture? {
        let execURL = URL(fileURLWithPath: CommandLine.arguments[0]).resolvingSymlinksInPath()
        let resourcesDir = execURL
            .deletingLastPathComponent()
            .deletingLastPathComponent()
            .appendingPathComponent("Resources")

        let candidates: [URL?] = [
            Bundle.main.url(forResource: "zeratul-onboarding-bg", withExtension: "jpg"),
            Bundle.main.url(forResource: "zeratul-onboarding-bg", withExtension: "png"),
            resourcesDir.appendingPathComponent("zeratul-onboarding-bg.jpg"),
            resourcesDir.appendingPathComponent("zeratul-onboarding-bg.png")
        ]

        guard let imgURL = candidates.compactMap({ $0 }).first(where: { FileManager.default.fileExists(atPath: $0.path) }),
              let src = CGImageSourceCreateWithURL(imgURL as CFURL, nil),
              let cgImage = CGImageSourceCreateImageAtIndex(src, 0, nil)
        else { return nil }

        let width = cgImage.width
        let height = cgImage.height
        guard width > 0 && height > 0 else { return nil }

        let bytesPerRow = width * 4
        var rgba = [UInt8](repeating: 0, count: bytesPerRow * height)
        let colorSpace = CGColorSpaceCreateDeviceRGB()
        guard let ctx = CGContext(
            data: &rgba,
            width: width,
            height: height,
            bitsPerComponent: 8,
            bytesPerRow: bytesPerRow,
            space: colorSpace,
            bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue | CGBitmapInfo.byteOrder32Big.rawValue
        ) else { return nil }

        ctx.interpolationQuality = .high
        ctx.draw(cgImage, in: CGRect(x: 0, y: 0, width: width, height: height))

        let desc = MTLTextureDescriptor.texture2DDescriptor(
            pixelFormat: .rgba8Unorm,
            width: width,
            height: height,
            mipmapped: false
        )
        desc.usage = .shaderRead
        guard let tex = device.makeTexture(descriptor: desc) else { return nil }
        tex.label = "ZeratulOnboardingBackdrop"
        tex.replace(
            region: MTLRegionMake2D(0, 0, width, height),
            mipmapLevel: 0,
            withBytes: &rgba,
            bytesPerRow: bytesPerRow
        )
        return tex
    }

    func configureLaunch(_ cfg: DesktopLaunchConfig) {
        launchConfig = cfg
        if let th = cfg.themeOverride {
            theme = th
        }
        activeScreen = cfg.screen
        if cfg.screen == .onboarding {
            startOnboarding(mode: cfg.mode, autoAdvance: cfg.onboardingAutoAdvance)
        } else if cfg.mode == .live {
            enableLiveZeratul()
        }
    }

    func startOnboarding(mode: DesktopRunMode, autoAdvance: Bool = true) {
        activeScreen = .onboarding
        onboarding.reset(now: simClock, mode: mode, autoAdvance: autoAdvance)
        if mode == .live {
            startLiveOnboardingSequence()
        }
    }

    func toggleOnboardingMode() {
        let nextMode: DesktopRunMode = (onboarding.mode == .demo) ? .live : .demo
        startOnboarding(mode: nextMode, autoAdvance: true)
    }

    func replayOnboarding() {
        startOnboarding(mode: onboarding.mode, autoAdvance: onboarding.mode == .demo)
    }

    func toggleOnboardingAutoAdvance() {
        guard onboarding.mode == .demo else { return }
        onboarding.autoAdvance.toggle()
        if onboarding.autoAdvance {
            onboarding.phaseEnteredAt = simClock
        }
    }

    /// Manual click-through step: empty box -> loadspinner -> green check -> next phase.
    func stepOnboardingPhase() {
        if onboarding.mode == .live {
            if onboarding.allDone {
                exitOnboardingToWorkbench()
            }
            return
        }

        if onboarding.allDone {
            exitOnboardingToWorkbench()
            return
        }

        // If any phase is currently loading, complete it with a green check and start the next one
        if let loadingIdx = onboarding.phases.firstIndex(where: { $0.status == .loading }) {
            completeOnboardingPhase(
                at: loadingIdx,
                status: .done,
                telemetry: onboarding.phases[loadingIdx].demoTelemetry
            )
            if loadingIdx + 1 < onboarding.phases.count,
               onboarding.phases[loadingIdx + 1].status == .pending
            {
                beginOnboardingPhase(at: loadingIdx + 1)
            }
            return
        }

        // Otherwise start the first pending phase
        if let nextPending = onboarding.phases.firstIndex(where: { $0.status == .pending }) {
            beginOnboardingPhase(at: nextPending)
        }
    }

    /// Clicking an individual row lets the user interactively step or inspect that specific phase.
    func handleOnboardingRowClick(_ idx: Int) {
        guard idx >= 0 && idx < onboarding.phases.count else { return }
        onboarding.selectedRow = idx
        guard onboarding.mode == .demo else { return }

        // Pause auto-stepping when user manually clicks a specific row so they control the flow
        onboarding.autoAdvance = false
        switch onboarding.phases[idx].status {
        case .pending:
            // Finish any other spinning row cleanly, then spin this row
            for i in onboarding.phases.indices where onboarding.phases[i].status == .loading {
                completeOnboardingPhase(at: i, status: .done, telemetry: onboarding.phases[i].demoTelemetry)
            }
            beginOnboardingPhase(at: idx)
        case .loading:
            completeOnboardingPhase(at: idx, status: .done, telemetry: onboarding.phases[idx].demoTelemetry)
        case .done, .fallback:
            // Re-run this row on click so you can re-watch empty -> spinner -> green check
            onboarding.phases[idx].status = .pending
            onboarding.phases[idx].telemetry = ""
            onboarding.phases[idx].checkPopAnim = 0
            onboarding.phases[idx].checkPopVel = 0
        }
    }

    func exitOnboardingToWorkbench() {
        onboarding.liveProbeTask?.cancel()
        onboarding.liveProbeTask = nil
        activeScreen = .workbench
        if !liveZeratulEnabled {
            enableLiveZeratul()
        }
    }

    private func beginOnboardingPhase(at idx: Int) {
        guard idx >= 0 && idx < onboarding.phases.count else { return }
        onboarding.activeIndex = idx
        onboarding.phaseEnteredAt = simClock
        onboarding.phases[idx].status = .loading
        onboarding.phases[idx].startedAt = simClock
        onboarding.phases[idx].telemetry = "…"
    }

    private func completeOnboardingPhase(at idx: Int, status: OnboardingPhaseStatus, telemetry: String) {
        guard idx >= 0 && idx < onboarding.phases.count else { return }
        onboarding.phases[idx].status = status
        onboarding.phases[idx].completedAt = simClock
        onboarding.phases[idx].telemetry = telemetry
        onboarding.phases[idx].checkPopAnim = 0.0
        onboarding.phases[idx].checkPopVel = 4.2
        onboarding.phaseEnteredAt = simClock
    }

    func tickOnboarding(dt: Float) {
        guard activeScreen == .onboarding else { return }

        // Animate checkmark pop springs and active row highlight glow
        for i in onboarding.phases.indices {
            let isDone = (onboarding.phases[i].status == .done || onboarding.phases[i].status == .fallback)
            let popTarget: Float = isDone ? 1.0 : 0.0
            if reducedMotion {
                onboarding.phases[i].checkPopAnim = popTarget
                onboarding.phases[i].checkPopVel = 0
            } else {
                let r = cui3d_bridge_spring_step(
                    onboarding.phases[i].checkPopAnim,
                    onboarding.phases[i].checkPopVel,
                    popTarget,
                    320,
                    24,
                    dt
                )
                onboarding.phases[i].checkPopAnim = min(1.15, max(0.0, r.pos))
                onboarding.phases[i].checkPopVel = r.vel
            }

            let hlTarget: Float = (onboarding.phases[i].status == .loading || onboarding.selectedRow == i) ? 1.0 : 0.0
            onboarding.phases[i].highlightAnim += (hlTarget - onboarding.phases[i].highlightAnim) * min(dt * 12.0, 1.0)

            // Live elapsed millisecond counter while loading
            if onboarding.phases[i].status == .loading {
                let elapsedMs = max(1, Int((simClock - onboarding.phases[i].startedAt) * 1000.0))
                if onboarding.mode == .demo {
                    onboarding.phases[i].telemetry = "\(elapsedMs)ms"
                }
            }
        }

        // Demo auto-stepper: empty boxes -> phase 0 spin -> check -> phase 1 spin -> check ...
        guard onboarding.mode == .demo, onboarding.autoAdvance, !onboarding.allDone else { return }

        if let loadingIdx = onboarding.phases.firstIndex(where: { $0.status == .loading }) {
            let elapsed = simClock - onboarding.phases[loadingIdx].startedAt
            if elapsed >= onboarding.phases[loadingIdx].demoDurationSec {
                completeOnboardingPhase(
                    at: loadingIdx,
                    status: .done,
                    telemetry: onboarding.phases[loadingIdx].demoTelemetry
                )
                if loadingIdx + 1 < onboarding.phases.count,
                   onboarding.phases[loadingIdx + 1].status == .pending
                {
                    beginOnboardingPhase(at: loadingIdx + 1)
                }
            }
        } else if simClock - onboarding.startedAt >= onboarding.initialDelaySec {
            if let firstPending = onboarding.phases.firstIndex(where: { $0.status == .pending }) {
                beginOnboardingPhase(at: firstPending)
            }
        }
    }

    // MARK: - Live Real Zeratul Stack Hook (Daemon, PQ4A, Zealot, Dragoon, Voice, 3D UI)

    func startLiveOnboardingSequence() {
        onboarding.liveProbeTask?.cancel()
        onboarding.liveProbeTask = Task { @MainActor [weak self] in
            guard let self else { return }

            // Phase 0: Daemon
            self.beginOnboardingPhase(at: 0)
            let t0 = Date()
            var daemonReady = false
            do {
                _ = try await self.daemonClient.ensureConnected(allowAutostart: true)
                let ms = max(1, Int(Date().timeIntervalSince(t0) * 1000.0))
                self.completeOnboardingPhase(at: 0, status: .done, telemetry: "\(ms)ms")
                daemonReady = true
            } catch {
                self.completeOnboardingPhase(at: 0, status: .fallback, telemetry: "Offline")
            }
            guard !Task.isCancelled else { return }

            // Phase 1: PQ4A (respects Metal lock / benchmark safety)
            self.beginOnboardingPhase(at: 1)
            let ensured = daemonReady
                ? await self.daemonClient.ensureStackReady(action: "check", allowDaemonRestart: false)
                : ZeratulStackEnsureResult(ok: false, s1ZealotReady: false, s15DragoonReady: false, s2Mode: "cloud", s2Model: "openagents/pq4a", contested: false, holderPid: 0, holderCmd: "", reason: "Daemon offline")
            let st = await self.daemonClient.probeStackStatus()
            self.stackStatus = st
            if st.qwen4WarmOn8093 && !ensured.contested {
                self.completeOnboardingPhase(at: 1, status: .done, telemetry: "Metal")
            } else if ensured.contested || st.qwen4Contested {
                self.completeOnboardingPhase(at: 1, status: .fallback, telemetry: "Cloud")
            } else {
                self.completeOnboardingPhase(at: 1, status: .done, telemetry: "Cloud")
            }
            guard !Task.isCancelled else { return }

            // Phase 2: Zealot (:8094)
            self.beginOnboardingPhase(at: 2)
            try? await Task.sleep(nanoseconds: 160_000_000)
            guard !Task.isCancelled else { return }
            if st.zealotGateReadyOn8094 {
                self.completeOnboardingPhase(at: 2, status: .done, telemetry: "\(max(st.zealotCartridgeCount, 1))x")
            } else {
                self.completeOnboardingPhase(at: 2, status: .fallback, telemetry: "Standby")
            }

            // Phase 3: Dragoon (:8095)
            self.beginOnboardingPhase(at: 3)
            try? await Task.sleep(nanoseconds: 160_000_000)
            guard !Task.isCancelled else { return }
            if st.dragoonReadyOn8095 {
                let count = (st.dragoonCompactLoaded && st.dragoonApplyLoaded) ? "2x" : "1x"
                self.completeOnboardingPhase(at: 3, status: .done, telemetry: count)
            } else {
                self.completeOnboardingPhase(at: 3, status: .fallback, telemetry: "Standby")
            }

            // Phase 4: Voice
            self.beginOnboardingPhase(at: 4)
            try? await Task.sleep(nanoseconds: 140_000_000)
            guard !Task.isCancelled else { return }
            let hasAudioOut = Self.hasDefaultAudioOutputDevice()
            self.completeOnboardingPhase(at: 4, status: .done, telemetry: hasAudioOut ? "120Hz" : "Visual")

            // Phase 5: 3D UI
            self.beginOnboardingPhase(at: 5)
            try? await Task.sleep(nanoseconds: 140_000_000)
            guard !Task.isCancelled else { return }
            self.completeOnboardingPhase(at: 5, status: .done, telemetry: "Metal")
        }
    }

    private static func hasDefaultAudioOutputDevice() -> Bool {
        var deviceId = AudioDeviceID(0)
        var size = UInt32(MemoryLayout<AudioDeviceID>.size)
        var addr = AudioObjectPropertyAddress(
            mSelector: kAudioHardwarePropertyDefaultOutputDevice,
            mScope: kAudioObjectPropertyScopeGlobal,
            mElement: kAudioObjectPropertyElementMain
        )
        let status = AudioObjectGetPropertyData(
            AudioObjectID(kAudioObjectSystemObject),
            &addr,
            0,
            nil,
            &size,
            &deviceId
        )
        return status == noErr && deviceId != kAudioObjectUnknown
    }

    // MARK: - Pure-GPU Metal Render for Full-Screen Zeratul Onboarding

    func renderOnboardingScreen(
        vw: Float,
        vh: Float,
        fullClip: SIMD4<Float>,
        cAccent: SIMD4<Float>,
        cIce: SIMD4<Float>,
        cInk: SIMD4<Float>,
        cMuted: SIMD4<Float>,
        cOk: SIMD4<Float>,
        cWarn: SIMD4<Float>,
        cBtn: SIMD4<Float>,
        cBtnPrim: SIMD4<Float>,
        pushSlab: (Float, Float, Float, Float, SIMD4<Float>, SIMD4<Float>, SIMD4<Float>, Float, Float, Float, Float, Float, Float, Float) -> Void,
        pushText: (String, Float, Float, Cui3dGlyphAtlas.Style, SIMD4<Float>, SIMD4<Float>) -> Void,
        registerHit: (HitTarget, Float, Float, Float, Float, NSAccessibility.Role, String) -> Void
    ) {
        // Minimal floating top-left Psionic Code brand mark (clears macOS traffic lights)
        let brandX: Float = windowTrafficLightsInsetPt + 14
        pushSlab(brandX, 16, 24, 24, fullClip, SIMD4<Float>(0.01, 0.03, 0.08, 1.0), cAccent, 6, 0.6, 0, 9, 0, 0, 0.35)
        pushText("Psionic Code", brandX + 34, 33.5, .sansTitle, cIce, fullClip)

        // Centered frosted-obsidian chamfered checklist table card (minimal Darklit v2 copy)
        let cardW: Float = min(460, max(vw - 72, 360))
        let headerH: Float = 56
        let progressH: Float = 3
        let rowH: Float = 46
        let tableH: Float = Float(onboarding.phases.count) * rowH
        let footerH: Float = 56
        let cardH: Float = headerH + progressH + tableH + footerH

        let cardX: Float = floor((vw - cardW) * 0.5)
        let cardY: Float = floor(max(62, (vh - cardH) * 0.5 + 8))

        let cardFill = SIMD4<Float>(0.031, 0.035, 0.046, 0.82)
        let cardBorder: Float = onboarding.allDone ? 0.66 : 0.48
        let cardAccent = onboarding.allDone ? cOk : cAccent

        // Outer glass slab
        pushSlab(cardX, cardY, cardW, cardH, fullClip, cardFill, cardAccent, 16, 0.90, 0, 0, 0, 0, cardBorder)

        // --- Header (single line, zero subheadline) ---
        let iconBoxX = cardX + 20
        let iconBoxY = cardY + (headerH - 26) * 0.5
        pushSlab(iconBoxX, iconBoxY, 26, 26, fullClip, SIMD4<Float>(0.01, 0.03, 0.08, 1.0), cAccent, 7, 0.6, 0, 9, 0, 0, 0.40)

        let titleStr = onboarding.allDone ? "Ready" : "Zeratul"
        pushText(titleStr, iconBoxX + 36, cardY + 34, .sansTitle, cIce, fullClip)

        // Header right controls: [Demo / Live] pill + [N/6] counter
        let countStr = "\(onboarding.completedCount)/\(onboarding.phases.count)"
        let countW = atlas.measureWidth(countStr, style: .monoBold) + 16
        let countX = cardX + cardW - 20 - countW
        let countY = cardY + (headerH - 24) * 0.5
        let countCol = onboarding.allDone ? cOk : cAccent
        pushSlab(countX, countY, countW, 24, fullClip, SIMD4<Float>(0.04, 0.05, 0.07, 0.90), countCol, 7, 0.4, 0, 6, 0, 0, 0.34)
        pushText(countStr, countX + 8, countY + 16, .monoBold, onboarding.allDone ? cOk : cIce, fullClip)

        let modeStr = onboarding.mode == .demo ? "Demo" : "Live"
        let modeW = atlas.measureWidth(modeStr, style: .sansSmall) + 18
        let modeX = countX - 8 - modeW
        let modeHov: Float = currentHoveredHit == .onboardingModeToggle ? 0.30 : 0.0
        pushSlab(modeX, countY, modeW, 24, fullClip, cBtn, cAccent, 7, 0.55, modeHov, 2, 0, 0, 0.40)
        pushText(modeStr, modeX + 9, countY + 16, .sansSmall, cIce, fullClip)
        registerHit(.onboardingModeToggle, modeX, countY, modeW, 24, .button, "Switch mode")

        // --- Animated Progress Rail ---
        let progY = cardY + headerH
        pushSlab(cardX + 1, progY, cardW - 2, progressH, fullClip, SIMD4<Float>(0.10, 0.12, 0.16, 0.72), cAccent, 0, 0, 0, 6, 0, 0, 0)
        let fillW = max(0, (cardW - 2) * onboarding.progressFraction)
        if fillW > 1 {
            let barCol = onboarding.allDone ? cOk : cAccent
            pushSlab(cardX + 1, progY, fillW, progressH, fullClip, barCol, barCol, 0, 0, 0, 6, 0, 0, 0)
        }

        let statusColX = cardX + 20
        let iconColX = cardX + 56
        let textColX = cardX + 88
        let rightEdgeX = cardX + cardW - 20

        // --- 6 Single-Line Checklist Table Rows (zero subheadlines) ---
        var rowY = progY + progressH
        for (idx, phase) in onboarding.phases.enumerated() {
            let isRowHovered = (currentHoveredHit == .onboardingRow(idx))
            let isLoading = (phase.status == .loading)
            let isDone = (phase.status == .done)
            let isFallback = (phase.status == .fallback)

            // Subtle zebra tint + active/hover row highlight
            let baseAlpha: Float = (idx % 2 == 1) ? 0.26 : 0.10
            var rowFill = SIMD4<Float>(0.055, 0.062, 0.078, baseAlpha)
            if isLoading {
                rowFill = SIMD4<Float>(cAccent.x * 0.16, cAccent.y * 0.16, cAccent.z * 0.16, 0.56)
            } else if isRowHovered {
                rowFill = SIMD4<Float>(0.085, 0.095, 0.118, 0.50)
            } else if isDone {
                rowFill = SIMD4<Float>(0.032, 0.065, 0.048, 0.22)
            }
            pushSlab(cardX + 1, rowY, cardW - 2, rowH, fullClip, rowFill, isLoading ? cAccent : cOk, 0, 0, 0, 6, 0, 0, 0)

            // Left accent indicator bar on currently loading row
            if isLoading {
                pushSlab(cardX + 1, rowY + 6, 3, rowH - 12, fullClip, cAccent, cAccent, 1.5, 0, 0, 6, 0, 0, 0)
            }

            // Row divider hairline
            if idx + 1 < onboarding.phases.count {
                pushSlab(cardX + 16, rowY + rowH - 1, cardW - 32, 1, fullClip, SIMD4<Float>(1, 1, 1, 0.065), cAccent, 0, 0, 0, 6, 0, 0, 0)
            }

            // Left-hand Loading Indicator (Kind 10): Empty Box -> Loadspinner -> Green Check
            let indSize: Float = 20
            let indY = rowY + (rowH - indSize) * 0.5
            let indFill: SIMD4<Float>
            let indAccent: SIMD4<Float>
            switch phase.status {
            case .pending:
                indFill = SIMD4<Float>(0.025, 0.028, 0.038, 0.85)
                indAccent = SIMD4<Float>(0.42, 0.48, 0.58, 1.0)
            case .loading:
                indFill = SIMD4<Float>(0.08, 0.14, 0.20, 0.90)
                indAccent = cAccent
            case .done:
                indFill = SIMD4<Float>(0.03, 0.12, 0.07, 0.95)
                indAccent = SIMD4<Float>(0.18, 0.84, 0.44, 1.0) // Vivid emerald green check
            case .fallback:
                indFill = SIMD4<Float>(0.14, 0.10, 0.03, 0.95)
                indAccent = cWarn
            }
            pushSlab(
                statusColX, indY, indSize, indSize,
                fullClip, indFill, indAccent,
                5, 0, 0,
                10, // Kind 10: OnboardingStatusIndicator
                Float(phase.status.rawValue),
                phase.checkPopAnim,
                0
            )

            // Crisp Analytic SDF Subsystem Icon (Kind 11)
            let iconSize: Float = 19
            let iconY = rowY + (rowH - iconSize) * 0.5
            let iconColor: SIMD4<Float> = isLoading ? cAccent : (isDone ? cIce : (isFallback ? cWarn : cMuted))
            let iconAnim: Float = (isLoading || isDone) ? 1.0 : 0.0
            pushSlab(
                iconColX, iconY, iconSize, iconSize,
                fullClip, SIMD4<Float>(0.18, 0.22, 0.28, 1.0), iconColor,
                0, 0, 0,
                11, // Kind 11: OnboardingPhaseIcon
                phase.iconIndex,
                iconAnim,
                0
            )

            // Single-line centered Phase Title (Psionic Sans)
            let titleCol: SIMD4<Float> = (phase.status == .pending) ? SIMD4<Float>(cInk.x, cInk.y, cInk.z, 0.68) : cIce
            pushText(phase.title, textColX, rowY + 28.0, .sansBold, titleCol, fullClip)

            // Right-aligned compact metric pill (hidden when pending for zero noise)
            let telText = phase.telemetry
            if !telText.isEmpty {
                let telW = atlas.measureWidth(telText, style: .monoStat)
                let telCol: SIMD4<Float> = isDone
                    ? SIMD4<Float>(0.34, 0.88, 0.54, 1.0)
                    : (isLoading ? cAccent : (isFallback ? cWarn : cMuted))
                let pillPadX: Float = 8
                let pillW = telW + pillPadX * 2
                let pillX = rightEdgeX - pillW
                let pillY = rowY + (rowH - 21) * 0.5
                let pillBg: SIMD4<Float> = isDone
                    ? SIMD4<Float>(0.04, 0.14, 0.08, 0.72)
                    : (isLoading ? SIMD4<Float>(0.04, 0.11, 0.16, 0.76) : SIMD4<Float>(0.03, 0.035, 0.048, 0.65))
                pushSlab(pillX, pillY, pillW, 21, fullClip, pillBg, telCol, 6, 0, 0, 6, 0, 0, 0.34)
                pushText(telText, pillX + pillPadX, pillY + 14.0, .monoStat, telCol, fullClip)
            }

            registerHit(.onboardingRow(idx), cardX + 4, rowY, cardW - 8, rowH, .button, phase.title)
            rowY += rowH
        }

        // --- Footer Action Bar ---
        pushSlab(cardX + 1, rowY, cardW - 2, 1, fullClip, SIMD4<Float>(1, 1, 1, 0.09), cAccent, 0, 0, 0, 6, 0, 0, 0)
        let btnY = rowY + 12
        let btnH: Float = 32
        var lx = cardX + 20

        if onboarding.mode == .demo && !onboarding.allDone {
            let stepLbl = "Step"
            let stepW = atlas.measureWidth(stepLbl, style: .sansButton) + 22
            let hovStep: Float = currentHoveredHit == .onboardingStep ? 0.32 : 0.0
            pushSlab(lx, btnY, stepW, btnH, fullClip, cBtn, cAccent, 9, 0.6, hovStep, 2, 0, 0, 0.45)
            pushText(stepLbl, lx + 11, btnY + 20.5, .sansButton, cIce, fullClip)
            registerHit(.onboardingStep, lx, btnY, stepW, btnH, .button, "Step")
            lx += stepW + 8

            let autoLbl = onboarding.autoAdvance ? "Pause" : "Auto"
            let autoW = atlas.measureWidth(autoLbl, style: .sansButton) + 22
            let hovAuto: Float = currentHoveredHit == .onboardingAutoToggle ? 0.32 : 0.0
            pushSlab(lx, btnY, autoW, btnH, fullClip, cBtn, cAccent, 9, 0.6, hovAuto, 2, 0, 0, 0.34)
            pushText(autoLbl, lx + 11, btnY + 20.5, .sansButton, cMuted, fullClip)
            registerHit(.onboardingAutoToggle, lx, btnY, autoW, btnH, .button, autoLbl)
            lx += autoW + 8
        }

        let replayLbl = "Replay"
        let replayW = atlas.measureWidth(replayLbl, style: .sansButton) + 22
        let hovReplay: Float = currentHoveredHit == .onboardingReplay ? 0.32 : 0.0
        pushSlab(lx, btnY, replayW, btnH, fullClip, cBtn, cAccent, 9, 0.6, hovReplay, 2, 0, 0, 0.34)
        pushText(replayLbl, lx + 11, btnY + 20.5, .sansButton, cMuted, fullClip)
        registerHit(.onboardingReplay, lx, btnY, replayW, btnH, .button, "Replay")

        // Right primary CTA: Skip -> Enter Psionic Code
        let ctaLbl = onboarding.allDone ? "Enter Psionic Code" : "Skip"
        let ctaW = atlas.measureWidth(ctaLbl, style: .sansButton) + 26
        let ctaX = cardX + cardW - 20 - ctaW
        let hovCta: Float = currentHoveredHit == .onboardingEnterWorkbench ? 0.35 : 0.0
        let ctaFill = onboarding.allDone ? cBtnPrim : cBtn
        let ctaAccent = onboarding.allDone ? cAccent : SIMD4<Float>(0.50, 0.56, 0.66, 1.0)
        pushSlab(ctaX, btnY, ctaW, btnH, fullClip, ctaFill, ctaAccent, 9, 0.72, hovCta, 2, 0, 0, onboarding.allDone ? 0.78 : 0.36)
        pushText(ctaLbl, ctaX + 13, btnY + 20.5, .sansButton, onboarding.allDone ? cIce : cMuted, fullClip)
        registerHit(.onboardingEnterWorkbench, ctaX, btnY, ctaW, btnH, .button, ctaLbl)
    }
}
