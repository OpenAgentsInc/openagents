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
    case jarvisWorkbench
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
    let subtitle: String
    let demoDurationSec: Double
    let demoTelemetry: String
    var status: OnboardingPhaseStatus = .pending
    var telemetry: String = "Queued"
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
                title: "Local Daemon & Workspace",
                subtitle: "PsionicDaemonServer loopback IPC & session store",
                demoDurationSec: 0.80,
                demoTelemetry: ":54904 · 38ms"
            ),
            OnboardingPhaseItem(
                id: .pq4aWeights,
                iconIndex: 1,
                title: "System 2 · PQ4A Weights",
                subtitle: "Qwen4-35B-A3B Q4_K_M + DFlash2 Metal GPU",
                demoDurationSec: 1.15,
                demoTelemetry: "Metal :8093 · 680ms"
            ),
            OnboardingPhaseItem(
                id: .zealotCartridges,
                iconIndex: 2,
                title: "System 1 · Zealot Cartridges",
                subtitle: "Zealot-96M FeQ8 · route, verify & security gates",
                demoDurationSec: 0.88,
                demoTelemetry: "8 carts · :8094"
            ),
            OnboardingPhaseItem(
                id: .dragoonRuntime,
                iconIndex: 3,
                title: "System 1.5 · Dragoon Runtime",
                subtitle: "Dragoon-300M Compact & Apply specialists",
                demoDurationSec: 0.84,
                demoTelemetry: "compact+apply · :8095"
            ),
            OnboardingPhaseItem(
                id: .voiceCarrier,
                iconIndex: 4,
                title: "Native Voice & 120 Hz Carrier",
                subtitle: "CoreAudio pipeline & Metal spectrum carrier",
                demoDurationSec: 0.76,
                demoTelemetry: "120 Hz · ready"
            ),
            OnboardingPhaseItem(
                id: .jarvisWorkbench,
                iconIndex: 5,
                title: "JARVIS 3D Spatial UI",
                subtitle: "#authority Coax C11 + 3-pass Metal workbench",
                demoDurationSec: 0.72,
                demoTelemetry: "3 passes · ready"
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
            onboarding.phases[idx].telemetry = "Queued"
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
        onboarding.phases[idx].telemetry = "Loading…"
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
                    onboarding.phases[i].telemetry = "\(elapsedMs)ms…"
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

    // MARK: - Live Real Zeratul Stack Hook (Daemon, PQ4A, Zealot, Dragoon, Voice, JARVIS)

    func startLiveOnboardingSequence() {
        onboarding.liveProbeTask?.cancel()
        onboarding.liveProbeTask = Task { @MainActor [weak self] in
            guard let self else { return }

            // Phase 0: Local Daemon & Workspace
            self.beginOnboardingPhase(at: 0)
            let t0 = Date()
            var daemonReady = false
            do {
                let reg = try await self.daemonClient.ensureConnected(allowAutostart: true)
                let ms = max(1, Int(Date().timeIntervalSince(t0) * 1000.0))
                let port = URL(string: reg.url)?.port.map { ":\($0)" } ?? "loopback"
                self.completeOnboardingPhase(at: 0, status: .done, telemetry: "\(port) · \(ms)ms")
                daemonReady = true
            } catch {
                self.completeOnboardingPhase(at: 0, status: .fallback, telemetry: "Offline · local demo")
            }
            guard !Task.isCancelled else { return }

            // Phase 1: System 2 · PQ4A Weights (respects Metal lock / benchmark safety!)
            self.beginOnboardingPhase(at: 1)
            let t1 = Date()
            let ensured = daemonReady
                ? await self.daemonClient.ensureStackReady(action: "check", allowDaemonRestart: false)
                : ZeratulStackEnsureResult(ok: false, s1ZealotReady: false, s15DragoonReady: false, s2Mode: "cloud", s2Model: "openagents/pq4a", contested: false, holderPid: 0, holderCmd: "", reason: "Daemon offline")
            let st = await self.daemonClient.probeStackStatus()
            self.stackStatus = st
            let ms1 = max(1, Int(Date().timeIntervalSince(t1) * 1000.0))
            if st.qwen4WarmOn8093 && !ensured.contested {
                self.completeOnboardingPhase(at: 1, status: .done, telemetry: "Metal :8093 · \(ms1)ms")
            } else if ensured.contested || st.qwen4Contested {
                self.completeOnboardingPhase(at: 1, status: .fallback, telemetry: "Busy -> Cloud PQ4A")
                self.onboarding.statusBanner = "Metal GPU busy (pid \(ensured.holderPid)) — Cloud PQ4A standby"
            } else {
                self.completeOnboardingPhase(at: 1, status: .done, telemetry: "Cloud PQ4A · \(ms1)ms")
            }
            guard !Task.isCancelled else { return }

            // Phase 2: System 1 · Zealot Cartridges (:8094)
            self.beginOnboardingPhase(at: 2)
            try? await Task.sleep(nanoseconds: 180_000_000)
            guard !Task.isCancelled else { return }
            if st.zealotGateReadyOn8094 {
                self.completeOnboardingPhase(at: 2, status: .done, telemetry: "\(max(st.zealotCartridgeCount, 1)) carts · :8094")
            } else {
                self.completeOnboardingPhase(at: 2, status: .fallback, telemetry: ":8094 standby")
            }

            // Phase 3: System 1.5 · Dragoon Runtime (:8095)
            self.beginOnboardingPhase(at: 3)
            try? await Task.sleep(nanoseconds: 180_000_000)
            guard !Task.isCancelled else { return }
            if st.dragoonReadyOn8095 {
                let detail = (st.dragoonCompactLoaded && st.dragoonApplyLoaded) ? "compact+apply · :8095" : "ready · :8095"
                self.completeOnboardingPhase(at: 3, status: .done, telemetry: detail)
            } else {
                self.completeOnboardingPhase(at: 3, status: .fallback, telemetry: ":8095 standby")
            }

            // Phase 4: Native Voice & 120 Hz Carrier (CoreAudio default output check)
            self.beginOnboardingPhase(at: 4)
            try? await Task.sleep(nanoseconds: 160_000_000)
            guard !Task.isCancelled else { return }
            let hasAudioOut = Self.hasDefaultAudioOutputDevice()
            self.completeOnboardingPhase(at: 4, status: .done, telemetry: hasAudioOut ? "120 Hz · audio ready" : "120 Hz · visual only")

            // Phase 5: JARVIS 3D Spatial UI (#authority Coax C11 + CoreText Atlas)
            self.beginOnboardingPhase(at: 5)
            try? await Task.sleep(nanoseconds: 160_000_000)
            guard !Task.isCancelled else { return }
            let fontsOk = self.atlas.loadedPsionicSans && self.atlas.loadedPsionicMono
            self.completeOnboardingPhase(at: 5, status: .done, telemetry: fontsOk ? "3 passes · Coax C11" : "3 passes · ready")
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

        let flagLabel = onboarding.mode == .demo ? "Onboarding · Demo" : "Onboarding · Live"
        let flagW = atlas.measureWidth(flagLabel, style: .monoStat) + 18
        let flagX = brandX + 34 + atlas.measureWidth("Psionic Code", style: .sansTitle) + 12
        pushSlab(flagX, 18, flagW, 22, fullClip, SIMD4<Float>(0.03, 0.04, 0.06, 0.78), cAccent, 7, 0.35, 0, 6, 0, 0, 0.28)
        pushText(flagLabel, flagX + 9, 32.5, .monoStat, cMuted, fullClip)

        // Centered frosted-obsidian chamfered checklist table card
        let cardW: Float = min(640, max(vw - 72, 420))
        let headerH: Float = 66
        let progressH: Float = 3
        let colHdrH: Float = 30
        let rowH: Float = 54
        let tableH: Float = Float(onboarding.phases.count) * rowH
        let bannerH: Float = onboarding.statusBanner.isEmpty ? 0 : 26
        let footerH: Float = 60
        let cardH: Float = headerH + progressH + colHdrH + tableH + bannerH + footerH

        let cardX: Float = floor((vw - cardW) * 0.5)
        let cardY: Float = floor(max(62, (vh - cardH) * 0.5 + 8))

        let cardFill = SIMD4<Float>(0.031, 0.035, 0.046, 0.84)
        let cardBorder: Float = onboarding.allDone ? 0.66 : 0.48
        let cardAccent = onboarding.allDone ? cOk : cAccent

        // Outer glass slab
        pushSlab(cardX, cardY, cardW, cardH, fullClip, cardFill, cardAccent, 16, 0.90, 0, 0, 0, 0, cardBorder)

        // --- Header ---
        let iconBoxX = cardX + 20
        let iconBoxY = cardY + 19
        pushSlab(iconBoxX, iconBoxY, 28, 28, fullClip, SIMD4<Float>(0.01, 0.03, 0.08, 1.0), cAccent, 7, 0.6, 0, 9, 0, 0, 0.40)

        let titleStr = onboarding.allDone ? "Zeratul Ready" : "Initializing Zeratul"
        pushText(titleStr, iconBoxX + 38, cardY + 32, .sansTitle, cIce, fullClip)
        let subStr = onboarding.allDone
            ? "All subsystems online · pure-GPU Metal stack verified"
            : (onboarding.mode == .demo
                ? "Stepping through hybrid S1/S1.5/S2 boot sequence"
                : "Probing live local daemon, weights, Zealot & Dragoon")
        pushText(subStr, iconBoxX + 38, cardY + 50, .sansSmall, cMuted, fullClip)

        // Header right controls: [Demo / Live] pill + [N / 6] progress counter
        let countStr = "\(onboarding.completedCount) / \(onboarding.phases.count)"
        let countW = atlas.measureWidth(countStr, style: .monoBold) + 18
        let countX = cardX + cardW - 20 - countW
        let countY = cardY + 20
        let countCol = onboarding.allDone ? cOk : cAccent
        pushSlab(countX, countY, countW, 26, fullClip, SIMD4<Float>(0.04, 0.05, 0.07, 0.90), countCol, 8, 0.4, 0, 6, 0, 0, 0.36)
        pushText(countStr, countX + 9, countY + 17, .monoBold, onboarding.allDone ? cOk : cIce, fullClip)

        let modeStr = onboarding.mode == .demo ? "Mode: Demo" : "Mode: Live"
        let modeW = atlas.measureWidth(modeStr, style: .sansSmall) + 20
        let modeX = countX - 8 - modeW
        let modeHov: Float = currentHoveredHit == .onboardingModeToggle ? 0.30 : 0.0
        pushSlab(modeX, countY, modeW, 26, fullClip, cBtn, cAccent, 8, 0.55, modeHov, 2, 0, 0, 0.42)
        pushText(modeStr, modeX + 10, countY + 17, .sansSmall, cIce, fullClip)
        registerHit(.onboardingModeToggle, modeX, countY, modeW, 26, .button, "Switch onboarding mode between Demo and Live")

        // --- Animated Progress Rail ---
        let progY = cardY + headerH
        pushSlab(cardX + 1, progY, cardW - 2, progressH, fullClip, SIMD4<Float>(0.10, 0.12, 0.16, 0.72), cAccent, 0, 0, 0, 6, 0, 0, 0)
        let fillW = max(0, (cardW - 2) * onboarding.progressFraction)
        if fillW > 1 {
            let barCol = onboarding.allDone ? cOk : cAccent
            pushSlab(cardX + 1, progY, fillW, progressH, fullClip, barCol, barCol, 0, 0, 0, 6, 0, 0, 0)
        }

        // --- Table Column Header Bar ---
        let colHdrY = progY + progressH
        pushSlab(cardX + 1, colHdrY, cardW - 2, colHdrH, fullClip, SIMD4<Float>(0.018, 0.021, 0.028, 0.88), cAccent, 0, 0, 0, 6, 0, 0, 0)
        pushSlab(cardX + 1, colHdrY + colHdrH - 1, cardW - 2, 1, fullClip, SIMD4<Float>(1, 1, 1, 0.08), cAccent, 0, 0, 0, 6, 0, 0, 0)

        let statusColX = cardX + 20
        let iconColX = cardX + 58
        let textColX = cardX + 90
        let rightEdgeX = cardX + cardW - 20

        pushText("State", statusColX - 2, colHdrY + 19.5, .sansSmall, cMuted, fullClip)
        pushText("Subsystem", iconColX, colHdrY + 19.5, .sansSmall, cMuted, fullClip)
        let telHdr = "Telemetry"
        pushText(telHdr, rightEdgeX - atlas.measureWidth(telHdr, style: .sansSmall), colHdrY + 19.5, .sansSmall, cMuted, fullClip)

        // --- 6 Checklist Table Rows ---
        var rowY = colHdrY + colHdrH
        for (idx, phase) in onboarding.phases.enumerated() {
            let isRowHovered = (currentHoveredHit == .onboardingRow(idx))
            let isLoading = (phase.status == .loading)
            let isDone = (phase.status == .done)
            let isFallback = (phase.status == .fallback)

            // Subtle zebra tint + active/hover row highlight
            let baseAlpha: Float = (idx % 2 == 1) ? 0.30 : 0.12
            var rowFill = SIMD4<Float>(0.055, 0.062, 0.078, baseAlpha)
            if isLoading {
                rowFill = SIMD4<Float>(cAccent.x * 0.16, cAccent.y * 0.16, cAccent.z * 0.16, 0.56)
            } else if isRowHovered {
                rowFill = SIMD4<Float>(0.085, 0.095, 0.118, 0.52)
            } else if isDone {
                rowFill = SIMD4<Float>(0.032, 0.065, 0.048, 0.24)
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
            let indSize: Float = 22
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
            let iconSize: Float = 20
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

            // Phase Title + Subtitle
            let titleCol: SIMD4<Float> = (phase.status == .pending) ? SIMD4<Float>(cInk.x, cInk.y, cInk.z, 0.72) : cIce
            pushText(phase.title, textColX, rowY + 23.5, .sansBold, titleCol, fullClip)
            pushText(phase.subtitle, textColX, rowY + 41.0, .sansSmall, cMuted, fullClip)

            // Right-aligned Telemetry Badge / Readout
            let telText = phase.telemetry
            let telW = atlas.measureWidth(telText, style: .monoStat)
            let telCol: SIMD4<Float> = isDone
                ? SIMD4<Float>(0.34, 0.88, 0.54, 1.0)
                : (isLoading ? cAccent : (isFallback ? cWarn : cMuted))
            let pillPadX: Float = 8
            let pillW = telW + pillPadX * 2
            let pillX = rightEdgeX - pillW
            let pillY = rowY + (rowH - 22) * 0.5
            let pillBg: SIMD4<Float> = isDone
                ? SIMD4<Float>(0.04, 0.14, 0.08, 0.72)
                : (isLoading ? SIMD4<Float>(0.04, 0.11, 0.16, 0.76) : SIMD4<Float>(0.03, 0.035, 0.048, 0.65))
            pushSlab(pillX, pillY, pillW, 22, fullClip, pillBg, telCol, 6, 0, 0, 6, 0, 0, (isLoading || isDone || isFallback) ? 0.34 : 0.14)
            pushText(telText, pillX + pillPadX, pillY + 14.5, .monoStat, telCol, fullClip)

            registerHit(.onboardingRow(idx), cardX + 4, rowY, cardW - 8, rowH, .button, "\(phase.title): \(phase.telemetry)")
            rowY += rowH
        }

        // Optional status banner (e.g. Metal contested info in live mode)
        if !onboarding.statusBanner.isEmpty {
            pushSlab(cardX + 1, rowY, cardW - 2, bannerH, fullClip, SIMD4<Float>(0.14, 0.10, 0.03, 0.55), cWarn, 0, 0, 0, 6, 0, 0, 0)
            pushText(onboarding.statusBanner, cardX + 20, rowY + 17, .sansSmall, cWarn, fullClip)
            rowY += bannerH
        }

        // --- Footer Action Bar ---
        pushSlab(cardX + 1, rowY, cardW - 2, 1, fullClip, SIMD4<Float>(1, 1, 1, 0.09), cAccent, 0, 0, 0, 6, 0, 0, 0)
        let btnY = rowY + 14
        let btnH: Float = 32
        var lx = cardX + 20

        if onboarding.mode == .demo && !onboarding.allDone {
            let stepLbl = "Step →"
            let stepW = atlas.measureWidth(stepLbl, style: .sansButton) + 24
            let hovStep: Float = currentHoveredHit == .onboardingStep ? 0.32 : 0.0
            pushSlab(lx, btnY, stepW, btnH, fullClip, cBtn, cAccent, 9, 0.6, hovStep, 2, 0, 0, 0.45)
            pushText(stepLbl, lx + 12, btnY + 20.5, .sansButton, cIce, fullClip)
            registerHit(.onboardingStep, lx, btnY, stepW, btnH, .button, "Step to next onboarding phase")
            lx += stepW + 8

            let autoLbl = onboarding.autoAdvance ? "Pause" : "Auto"
            let autoW = atlas.measureWidth(autoLbl, style: .sansButton) + 24
            let hovAuto: Float = currentHoveredHit == .onboardingAutoToggle ? 0.32 : 0.0
            pushSlab(lx, btnY, autoW, btnH, fullClip, cBtn, cAccent, 9, 0.6, hovAuto, 2, 0, 0, 0.34)
            pushText(autoLbl, lx + 12, btnY + 20.5, .sansButton, cMuted, fullClip)
            registerHit(.onboardingAutoToggle, lx, btnY, autoW, btnH, .button, onboarding.autoAdvance ? "Pause auto stepping" : "Resume auto stepping")
            lx += autoW + 8
        }

        let replayLbl = "Replay"
        let replayW = atlas.measureWidth(replayLbl, style: .sansButton) + 24
        let hovReplay: Float = currentHoveredHit == .onboardingReplay ? 0.32 : 0.0
        pushSlab(lx, btnY, replayW, btnH, fullClip, cBtn, cAccent, 9, 0.6, hovReplay, 2, 0, 0, 0.34)
        pushText(replayLbl, lx + 12, btnY + 20.5, .sansButton, cMuted, fullClip)
        registerHit(.onboardingReplay, lx, btnY, replayW, btnH, .button, "Replay onboarding checklist")

        // Right primary CTA: Skip -> / Enter Zeratul ->
        let ctaLbl = onboarding.allDone ? "Enter Zeratul →" : "Skip to Workbench →"
        let ctaW = atlas.measureWidth(ctaLbl, style: .sansButton) + 28
        let ctaX = cardX + cardW - 20 - ctaW
        let hovCta: Float = currentHoveredHit == .onboardingEnterWorkbench ? 0.35 : 0.0
        let ctaFill = onboarding.allDone ? cBtnPrim : cBtn
        let ctaAccent = onboarding.allDone ? cAccent : SIMD4<Float>(0.50, 0.56, 0.66, 1.0)
        pushSlab(ctaX, btnY, ctaW, btnH, fullClip, ctaFill, ctaAccent, 9, 0.72, hovCta, 2, 0, 0, onboarding.allDone ? 0.78 : 0.36)
        pushText(ctaLbl, ctaX + 14, btnY + 20.5, .sansButton, onboarding.allDone ? cIce : cMuted, fullClip)
        registerHit(.onboardingEnterWorkbench, ctaX, btnY, ctaW, btnH, .button, ctaLbl)
    }
}
