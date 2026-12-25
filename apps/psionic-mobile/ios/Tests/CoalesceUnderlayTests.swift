import CoreVideo
import MetalKit
import UIKit
import WebKit
import XCTest
@testable import PsionicMobile

@MainActor
final class CoalesceUnderlayTests: XCTestCase {
    func testPunchThroughHierarchyAndThemeGroundMatching() {
        let compositor = CoalesceGpuCompositor()
        let rootView = UIView(frame: CGRect(x: 0, y: 0, width: 393, height: 852))
        let webView = WKWebView(frame: rootView.bounds)

        rootView.addSubview(webView)
        compositor.attach(behind: webView, in: rootView, theme: .darklit)

        XCTAssertFalse(webView.isOpaque, "WKWebView must be non-opaque for Tier-2 punch-through")
        XCTAssertEqual(webView.backgroundColor, .clear)

        var r: CGFloat = -1
        var g: CGFloat = -1
        var b: CGFloat = -1
        var a: CGFloat = -1
        rootView.backgroundColor?.getRed(&r, green: &g, blue: &b, alpha: &a)
        XCTAssertEqual(r, 0.0, accuracy: 0.001)
        XCTAssertEqual(g, 0.0, accuracy: 0.001)
        XCTAssertEqual(b, 0.0, accuracy: 0.001)

        compositor.setThemeGround(.arcade)
        rootView.backgroundColor?.getRed(&r, green: &g, blue: &b, alpha: &a)
        XCTAssertEqual(r, 3.0 / 255.0, accuracy: 0.002)
        XCTAssertEqual(g, 3.0 / 255.0, accuracy: 0.002)
        XCTAssertEqual(b, 3.0 / 255.0, accuracy: 0.002)

        if let mtk = compositor.metalView {
            let mtkIndex = rootView.subviews.firstIndex(of: mtk) ?? -1
            let wvIndex = rootView.subviews.firstIndex(of: webView) ?? -1
            XCTAssertGreaterThanOrEqual(mtkIndex, 0)
            XCTAssertLessThan(mtkIndex, wvIndex, "MTKView underlay must sit strictly below WKWebView")
        }
    }

    func testScissorSyncRectClampingAndImmediateHiddenSuspension() {
        let compositor = CoalesceGpuCompositor()
        guard compositor.isAvailable else { return }

        _ = compositor.configure(
            surfaceId: "vision-cutout",
            sceneRaw: "psionic.visionPreview",
            visible: true,
            intensity: 0.9,
            reducedMotion: false,
            accentRgb: SIMD3<Float>(0.357, 0.776, 0.878)
        )
        XCTAssertTrue(compositor.gpuSubmissionGate)

        compositor.syncRect(
            CoalesceGpuCompositor.SyncRect(
                surfaceId: "vision-cutout",
                x: 16,
                y: 80,
                width: 361,
                height: 240,
                clipX: 16,
                clipY: 120,
                clipW: 361,
                clipH: 180,
                dpr: 3.0,
                visible: true
            )
        )

        let scissor = compositor.computeScissorRect(drawableWidth: 1179, drawableHeight: 2556)
        XCTAssertEqual(scissor.x, 48)
        XCTAssertEqual(scissor.y, 360)
        XCTAssertEqual(scissor.width, 1083)
        XCTAssertEqual(scissor.height, 540)

        let vp = compositor.computeViewport(drawableWidth: 1179, drawableHeight: 2556, scissor: scissor)
        XCTAssertEqual(vp.originX, 48.0, accuracy: 0.01)
        XCTAssertEqual(vp.originY, 240.0, accuracy: 0.01)
        XCTAssertEqual(vp.width, 1083.0, accuracy: 0.01)
        XCTAssertEqual(vp.height, 720.0, accuracy: 0.01, "MTLViewport preserves full element height while MTLScissorRect clips")

        XCTAssertTrue(compositor.admitFrameUpload(drawCalls: 1, uploadBytes: 64, maxDraws: 8, maxUploadBytes: 65_536))
        XCTAssertFalse(compositor.admitFrameUpload(drawCalls: 12, uploadBytes: 64, maxDraws: 8, maxUploadBytes: 65_536))
        XCTAssertFalse(compositor.admitFrameUpload(drawCalls: 1, uploadBytes: 131_072, maxDraws: 8, maxUploadBytes: 65_536))

        // Immediate halt when scrolled out of clip container (`clipH == 0`) or backgrounded
        compositor.syncRect(
            CoalesceGpuCompositor.SyncRect(
                surfaceId: "vision-cutout",
                x: 16,
                y: -260,
                width: 361,
                height: 240,
                clipX: 16,
                clipY: 0,
                clipW: 361,
                clipH: 0,
                dpr: 3.0,
                visible: true
            )
        )
        XCTAssertFalse(compositor.isSurfaceVisible)
        XCTAssertFalse(compositor.gpuSubmissionGate)
        XCTAssertEqual(compositor.metalView?.isPaused, true)

        // Re-show and verify immediate `setSubmissionGate(false)` background suspension
        _ = compositor.configure(
            surfaceId: "vision-cutout",
            sceneRaw: "psionic-pair",
            visible: true,
            intensity: 1.0,
            reducedMotion: false,
            accentRgb: nil
        )
        XCTAssertTrue(compositor.gpuSubmissionGate)
        let framesBeforeBg = compositor.submittedFrameCount
        compositor.setSubmissionGate(false)
        XCTAssertFalse(compositor.gpuSubmissionGate)
        if let mtk = compositor.metalView {
            compositor.draw(in: mtk)
        }
        XCTAssertEqual(
            compositor.submittedFrameCount,
            framesBeforeBg,
            "Zero Metal command buffers may submit while gpuSubmissionGate == false"
        )
    }

    func testZeroCopyIOSurfacePixelBufferAndSharedPmBufferBinding() {
        let compositor = CoalesceGpuCompositor()
        guard compositor.isAvailable else { return }

        let attrs: [CFString: Any] = [
            kCVPixelBufferIOSurfacePropertiesKey: [:] as CFDictionary,
            kCVPixelBufferMetalCompatibilityKey: true
        ]
        var pixelBuffer: CVPixelBuffer?
        let status = CVPixelBufferCreate(
            kCFAllocatorDefault,
            64,
            64,
            kCVPixelFormatType_32BGRA,
            attrs as CFDictionary,
            &pixelBuffer
        )
        XCTAssertEqual(status, kCVReturnSuccess)
        guard let pb = pixelBuffer else {
            XCTFail("Failed to allocate IOSurface-backed CVPixelBuffer")
            return
        }

        let bound = compositor.bindZeroCopyPixelBuffer(pb)
        XCTAssertTrue(bound, "Expected zero-copy CVMetalTextureCache/IOSurface import to succeed")
        XCTAssertNotNil(compositor.activeFeedTexture)
        XCTAssertEqual(compositor.zeroCopyFrameImports, 1)
        XCTAssertEqual(compositor.cpuPixelCopyCount, 0)

        // Mach VM page-aligned (`mmap`) & minimumLinearTextureAlignment-aligned zero-copy shared PmBuffer (`bytesNoCopy`)
        let pageSize = max(4096, Int(getpagesize()))
        let minAlign = max(256, MTLCreateSystemDefaultDevice()?.minimumLinearTextureAlignment(for: .bgra8Unorm) ?? 256)
        let rowBytes = ((64 * 4 + minAlign - 1) / minAlign) * minAlign
        let height = 16
        let allocBytes = ((rowBytes * height + pageSize - 1) / pageSize) * pageSize
        let mapped = mmap(nil, allocBytes, PROT_READ | PROT_WRITE, MAP_PRIVATE | MAP_ANON, -1, 0)
        XCTAssertNotEqual(mapped, MAP_FAILED)
        if let ptr = mapped, ptr != MAP_FAILED {
            memset(ptr, 0x7F, allocBytes)
            let bufBound = compositor.bindZeroCopySharedBuffer(
                pointer: ptr,
                byteLength: allocBytes,
                width: 64,
                height: height,
                bytesPerRow: rowBytes,
                deallocator: { p, len in _ = munmap(p, len) }
            )
            XCTAssertTrue(bufBound, "Expected zero-copy mmap MTLBuffer linear texture import to succeed")
            if !bufBound {
                _ = munmap(ptr, allocBytes)
            } else {
                XCTAssertEqual(compositor.zeroCopyFrameImports, 2)
                XCTAssertEqual(compositor.cpuPixelCopyCount, 0)
            }
        }

        compositor.clearZeroCopyFeed()
        XCTAssertNil(compositor.activeFeedTexture)
    }
}
