import AppKit
import Foundation
import IOKit.pwr_mgt
import IOSurface
import Metal

// MARK: - W7 (#15160): Zero-Copy macOS IOSurface Out-of-Process Sidecar Surface Pool (OPC-47/48)

final class SidecarSurfaceManager {
    private var slots: [cui3d_sidecar_slot_t] = Array(repeating: cui3d_sidecar_slot_t(), count: 4)
    private var surfaces: [IOSurfaceRef?] = Array(repeating: nil, count: 4)
    private var textures: [MTLTexture?] = Array(repeating: nil, count: 4)
    private(set) var deviceEpoch: UInt32 = 1

    func createZeroCopyIoSurface(device: MTLDevice, slotIdx: Int, width: Int, height: Int) -> MTLTexture? {
        guard slotIdx >= 0 && slotIdx < slots.count && width > 0 && height > 0 else { return nil }
        let bytesPerRow = ((width * 4 + 15) / 16) * 16
        let props: [IOSurfacePropertyKey: Any] = [
            .width: width,
            .height: height,
            .bytesPerElement: 4,
            .bytesPerRow: bytesPerRow,
            .allocSize: bytesPerRow * height,
            .pixelFormat: Int(kCVPixelFormatType_32BGRA)
        ]
        guard let surf = IOSurfaceCreate(props as CFDictionary) else { return nil }
        let published = slots.withUnsafeMutableBufferPointer { sb in
            cui3d_app_sidecar_publish(sb.baseAddress, sb.count, UInt32(slotIdx), deviceEpoch)
        }
        guard published != 0 else { return nil }
        let desc = MTLTextureDescriptor.texture2DDescriptor(pixelFormat: .bgra8Unorm, width: width, height: height, mipmapped: false)
        desc.usage = [.shaderRead]
        desc.storageMode = .shared
        guard let tex = device.makeTexture(descriptor: desc, iosurface: surf, plane: 0) else { return nil }
        let imported = slots.withUnsafeMutableBufferPointer { sb in
            cui3d_app_sidecar_import(sb.baseAddress, sb.count, UInt32(slotIdx), deviceEpoch)
        }
        guard imported != 0 else { return nil }
        surfaces[slotIdx] = surf
        textures[slotIdx] = tex
        return tex
    }

    func retireAndCompleteFrameRead(slotIdx: Int) -> Bool {
        guard slotIdx >= 0 && slotIdx < slots.count else { return false }
        let retired = slots.withUnsafeMutableBufferPointer { sb in
            cui3d_app_sidecar_retire(sb.baseAddress, sb.count, UInt32(slotIdx))
        }
        // Enforces HostMsg::FrameRead fence: publish must fail while AWAITING_FRAME_READ
        let blockedReuse = slots.withUnsafeMutableBufferPointer { sb in
            cui3d_app_sidecar_publish(sb.baseAddress, sb.count, UInt32(slotIdx), deviceEpoch)
        }
        let freed = slots.withUnsafeMutableBufferPointer { sb in
            cui3d_app_sidecar_mark_frame_read(sb.baseAddress, sb.count, UInt32(slotIdx))
        }
        return retired != 0 && blockedReuse == 0 && freed != 0
    }

    func invalidateDeviceEpoch() -> UInt32 {
        deviceEpoch &+= 1
        let inv = slots.withUnsafeMutableBufferPointer { sb in
            cui3d_app_sidecar_invalidate_device(sb.baseAddress, sb.count, deviceEpoch)
        }
        for i in 0..<textures.count {
            DropOffUiQueue.shared.drop(textures[i])
            textures[i] = nil
            surfaces[i] = nil
        }
        return inv
    }
}

// MARK: - W8 (#15160): Capability-Gated Plugin WGSL Shader Registry (OPC-46)

final class PluginShaderRegistry {
    private(set) var quota: cui3d_plugin_shader_quota_t

    init(hasCapability: Bool) {
        self.quota = cui3d_plugin_shader_quota_t(
            has_capability: hasCapability ? 1 : 0,
            shader_count: 0,
            uniform_count: 0,
            window_effect_count: 0,
            rejected_count: 0,
            pad0: 0
        )
    }

    func admitShader(relativePath: String, wgslBytes: Int, entryName: String) -> UInt32 {
        let pBytes = Array(relativePath.utf8)
        return pBytes.withUnsafeBufferPointer { pb in
            cui3d_app_plugin_shader_admit(&quota, UInt32(max(0, wgslBytes)), UInt32(entryName.utf8.count), pb.baseAddress, pBytes.count)
        }
    }

    func admitUniform(value: SIMD4<Float>) -> (code: UInt32, sanitized: SIMD4<Float>) {
        let code = cui3d_app_plugin_uniform_admit(&quota)
        let s = cui3d_app_plugin_uniform_sanitize(cui3d_core_v4_t(x: value.x, y: value.y, z: value.z, w: value.w))
        return (code, SIMD4<Float>(s.x, s.y, s.z, s.w))
    }
}

// MARK: - W8 (#15160): macOS Platform Services (Power.KeepAwake, Context Menus, Open-In, Notifications)

@MainActor
final class DesktopPlatformServices {
    private var keepAwakeAssertionId: IOPMAssertionID = 0
    private(set) var isKeepingAwake: Bool = false

    deinit {
        if keepAwakeAssertionId != 0 {
            IOPMAssertionRelease(keepAwakeAssertionId)
        }
    }

    @discardableResult
    func setKeepAwake(_ active: Bool, reason: String = "Psionic Code active agent turn") -> Bool {
        if active && !isKeepingAwake {
            var aid: IOPMAssertionID = 0
            let res = IOPMAssertionCreateWithName(
                kIOPMAssertionTypePreventUserIdleSystemSleep as CFString,
                IOPMAssertionLevel(kIOPMAssertionLevelOn),
                reason as CFString,
                &aid
            )
            if res == kIOReturnSuccess {
                keepAwakeAssertionId = aid
                isKeepingAwake = true
                return true
            }
            return false
        } else if !active && isKeepingAwake {
            if keepAwakeAssertionId != 0 {
                IOPMAssertionRelease(keepAwakeAssertionId)
                keepAwakeAssertionId = 0
            }
            isKeepingAwake = false
            return true
        }
        return true
    }

    static func openWorkspaceInFinder(_ path: String) {
        NSWorkspace.shared.selectFile(nil, inFileViewerRootedAtPath: path)
    }

    static func openWorkspaceInTerminal(_ path: String) {
        let proc = Process()
        proc.executableURL = URL(fileURLWithPath: "/usr/bin/open")
        proc.arguments = ["-a", "Terminal", path]
        try? proc.run()
    }

    static func notifyTurnCompleteIfBackground(title: String = "Psionic Code", body: String = "Agent turn completed") {
        guard !NSApp.isActive else { return }
        NSSound.beep()
        _ = (title, body)
    }

    static func buildContextMenu(
        hasSelection: Bool,
        onCopy: @escaping () -> Void,
        onPaste: @escaping () -> Void,
        onOpenFinder: @escaping () -> Void,
        onOpenTerminal: @escaping () -> Void,
        onExportRewind: @escaping () -> Void
    ) -> NSMenu {
        let menu = NSMenu(title: "Psionic Context")
        let copyItem = ClosureMenuItem(title: "Copy", actionHandler: onCopy)
        copyItem.isEnabled = hasSelection
        menu.addItem(copyItem)
        menu.addItem(ClosureMenuItem(title: "Paste", actionHandler: onPaste))
        menu.addItem(.separator())
        menu.addItem(ClosureMenuItem(title: "Open Workspace in Finder", actionHandler: onOpenFinder))
        menu.addItem(ClosureMenuItem(title: "Open Workspace in Terminal", actionHandler: onOpenTerminal))
        menu.addItem(.separator())
        menu.addItem(ClosureMenuItem(title: "Export Motion Rewind Snapshot (⌘⇧⌥R)", actionHandler: onExportRewind))
        return menu
    }
}

private final class ClosureMenuItem: NSMenuItem {
    private let handler: () -> Void
    init(title: String, actionHandler: @escaping () -> Void) {
        self.handler = actionHandler
        super.init(title: title, action: #selector(invoke), keyEquivalent: "")
        self.target = self
    }
    required init(coder: NSCoder) { fatalError("unused") }
    @objc private func invoke() { handler() }
}

// MARK: - W9 (#15160): Pixel-Free 60s Rewind Motion Ring + Frame Profiler + PSIONIC_DRIVE (OPC-44/49)

final class RewindMotionRecorder {
    private var header = cui3d_rewind_ring_header_t()
    private var ring: [cui3d_rewind_sample_t]

    init(capacity: Int = 3600) {
        let cap = max(8, capacity)
        self.ring = Array(repeating: cui3d_rewind_sample_t(), count: cap)
        _ = cui3d_app_rewind_init(&header, UInt32(cap))
    }

    func record(frameSeq: UInt32, elementId: UInt32, opacity: Float, rect: SIMD4<Float>) {
        let opU16 = UInt32(max(0.0, min(1.0, opacity)) * 65535.0) & 0xFFFF
        let sample = cui3d_rewind_sample_t(
            frame_seq: frameSeq,
            element_id: elementId,
            opacity_u16_and_flags: opU16,
            pad0: 0,
            rect: cui3d_core_v4_t(x: rect.x, y: rect.y, z: rect.z, w: rect.w)
        )
        ring.withUnsafeMutableBufferPointer { rb in
            _ = cui3d_app_rewind_push(&header, rb.baseAddress, rb.count, sample)
        }
    }

    var count: UInt32 { header.count }
    var dropped: UInt32 { header.dropped }
    var digestHex: String {
        String(format: "%08x%08x", header.digest_hi, header.digest_lo)
    }

    func latest(age: UInt32 = 0) -> cui3d_rewind_sample_t {
        ring.withUnsafeBufferPointer { rb in
            cui3d_app_rewind_get_age(header, rb.baseAddress, rb.count, age)
        }
    }

    @discardableResult
    func exportJson(to url: URL) -> Bool {
        let sampleCount = Int(min(header.count, 120))
        var rows: [[String: Any]] = []
        rows.reserveCapacity(sampleCount)
        for age in 0..<sampleCount {
            let s = latest(age: UInt32(age))
            rows.append([
                "age": age,
                "frameSeq": s.frame_seq,
                "elementId": s.element_id,
                "rect": [s.rect.x, s.rect.y, s.rect.z, s.rect.w]
            ])
        }
        let payload: [String: Any] = [
            "format": "desktop-motion-rewind",
            "pixelFree": true,
            "count": header.count,
            "dropped": header.dropped,
            "digest": digestHex,
            "samples": rows
        ]
        guard let data = try? JSONSerialization.data(withJSONObject: payload, options: [.prettyPrinted, .sortedKeys]) else { return false }
        try? FileManager.default.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
        return (try? data.write(to: url)) != nil
    }
}

final class FrameProfilerLogger {
    let path: String?
    init(path: String? = ProcessInfo.processInfo.environment["PSIONIC_FRAME_LOG"]) {
        self.path = (path?.isEmpty == false) ? path : nil
    }

    func logFrame(seq: UInt32, cpuMs: Double, slabCount: Int, glyphCount: Int, rewindDigest: String) {
        guard let path else { return }
        let line = "{\"seq\":\(seq),\"cpuMs\":\(String(format: "%.3f", cpuMs)),\"slabs\":\(slabCount),\"glyphs\":\(glyphCount),\"rewind\":\"\(rewindDigest)\"}\n"
        guard let data = line.data(using: .utf8) else { return }
        let url = URL(fileURLWithPath: path)
        if FileManager.default.fileExists(atPath: path),
           let fh = try? FileHandle(forWritingTo: url)
        {
            _ = try? fh.seekToEnd()
            try? fh.write(contentsOf: data)
            try? fh.close()
        } else {
            try? data.write(to: url)
        }
    }
}

@MainActor
enum PsionicDriveController {
    /// Executes a deterministic JSON command list (`draft`, `key`, `snapshot`, `audit`) against `CoaxMetalRenderer`
    /// for headless CI / `PSIONIC_DRIVE` automation without macOS Accessibility permissions.
    static func executeCommands(jsonData: Data, renderer: CoaxMetalRenderer) -> [String: Any]? {
        guard let cmds = try? JSONSerialization.jsonObject(with: jsonData) as? [[String: Any]] else { return nil }
        var executed = 0
        var lastAuditIssues: UInt32 = 0
        let vp = CGSize(width: 1280, height: 840)
        for cmd in cmds {
            guard let op = cmd["op"] as? String else { continue }
            switch op {
            case "draft":
                if let text = cmd["text"] as? String {
                    renderer.pushDaemonBytes(kind: CUI3D_DAEMON_KIND_DRAFT_UTF8, data: Data(text.utf8))
                    executed += 1
                }
            case "key":
                if let code = cmd["keyCode"] as? Int {
                    let mods = UInt32((cmd["mods"] as? Int) ?? 0)
                    _ = renderer.pushInput(cui3d_input_event_t(event_kind: 4, x_pt: 0, y_pt: 0, delta_y_pt: 0, viewport_w_pt: 1280, viewport_h_pt: 840, key_code: UInt32(code), modifiers: mods))
                    executed += 1
                }
            case "audit":
                _ = renderer.renderOffscreen(viewportPt: vp, dpr: 2.0, frames: 1)
                let rep = renderer.auditCurrentFrame(viewportPt: vp)
                lastAuditIssues = rep.hit_clipped_out_count + rep.hit_overlap_count + rep.canvas_overflow_count
                executed += 1
            default:
                break
            }
        }
        let snap = cui3d_app_get_snapshot(renderer.state)
        return [
            "ok": true,
            "executed": executed,
            "msgCount": snap.msg_count,
            "draftLen": snap.draft_len,
            "auditIssues": lastAuditIssues
        ]
    }
}
