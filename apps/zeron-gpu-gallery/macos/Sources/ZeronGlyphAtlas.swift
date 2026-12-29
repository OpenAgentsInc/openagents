import CoreGraphics
import CoreText
import Foundation
import Metal

// Thin OS Glyph Rasterizer for Zeron Coalesce GPU Component Library (`ZeronGlyphAtlas`).
// Implements all 16 exact Zeron v0.3.39 typography sizes/weights into a 1024x1024 Metal storage buffer
// consumed directly by single-source Coax `zeron_glyph.metallib`.

@MainActor
final class ZeronGlyphAtlas {
    enum Style: Int, CaseIterable {
        case display = 0     // 40pt wght=600
        case title = 1       // 28pt wght=600
        case h1 = 2          // 22pt wght=600
        case h2 = 3          // 18pt wght=600
        case heading = 4     // 15pt wght=520
        case prose = 5       // 15pt wght=420
        case body = 6        // 13pt wght=420
        case bodyMed = 7     // 13pt wght=520
        case bodySemi = 8    // 13pt wght=620
        case caption = 9     // 12pt wght=420
        case captionMed = 10 // 12pt wght=520
        case label = 11      // 11pt wght=520
        case labelSemi = 12  // 11pt wght=620
        case mono = 13       // 13pt mono wght=440
        case monoSm = 14     // 12pt mono wght=440
        case monoXs = 15     // 11pt mono wght=500
    }

    struct Key: Hashable {
        let style: Int
        let scalar: UInt32
    }

    struct Entry {
        let uvRect: SIMD4<Float>
        let sizePt: SIMD2<Float>
        let bearingPt: SIMD2<Float>
        let advancePt: Float
    }

    let atlasSize: Int = 1024
    let dpr: CGFloat
    let u32Buffer: MTLBuffer
    private let u32Ptr: UnsafeMutablePointer<UInt32>
    private let sansBase: CTFontDescriptor?
    private let monoBase: CTFontDescriptor?
    private var fonts: [Int: CTFont] = [:]
    private var cache: [Key: Entry] = [:]
    private var cursorX: Int = 2
    private var cursorY: Int = 2
    private var shelfH: Int = 0
    private var grayScratch = [UInt8](repeating: 0, count: 160 * 160)
    private var colorScratch = [UInt8](repeating: 0, count: 160 * 160 * 4)
    private let graySpace = CGColorSpaceCreateDeviceGray()
    private let rgbSpace = CGColorSpace(name: CGColorSpace.sRGB) ?? CGColorSpaceCreateDeviceRGB()

    init?(device: MTLDevice, dpr: CGFloat) {
        self.dpr = max(min(dpr, 3.0), 2.0)
        guard let buf = device.makeBuffer(length: atlasSize * atlasSize * MemoryLayout<UInt32>.stride, options: .storageModeShared) else {
            return nil
        }
        buf.label = "ZeronGlyphAtlasU32"
        self.u32Buffer = buf
        self.u32Ptr = buf.contents().bindMemory(to: UInt32.self, capacity: atlasSize * atlasSize)
        memset(self.u32Ptr, 0, atlasSize * atlasSize * MemoryLayout<UInt32>.stride)
        self.sansBase = Self.loadDescriptor("PsionicSans-Variable")
        self.monoBase = Self.loadDescriptor("PsionicMono-Variable")
    }

    private static func loadDescriptor(_ name: String) -> CTFontDescriptor? {
        let execURL = URL(fileURLWithPath: CommandLine.arguments[0]).resolvingSymlinksInPath()
        let resURL = execURL.deletingLastPathComponent().deletingLastPathComponent().appendingPathComponent("Resources/\(name).ttf")
        guard FileManager.default.fileExists(atPath: resURL.path),
              let descs = CTFontManagerCreateFontDescriptorsFromURL(resURL as CFURL) as? [CTFontDescriptor] else {
            return nil
        }
        return descs.first
    }

    private func makeFont(isMono: Bool, size: CGFloat, weight: Double) -> CTFont {
        if let base = (isMono ? monoBase : sansBase) {
            let wghtTag = NSNumber(value: 0x77676874 as UInt32)
            var desc = CTFontDescriptorCreateCopyWithVariation(base, wghtTag, CGFloat(weight))
            if !isMono {
                let opszTag = NSNumber(value: 0x6F70737A as UInt32)
                desc = CTFontDescriptorCreateCopyWithVariation(desc, opszTag, min(max(size, 14.0), 32.0))
            }
            return CTFontCreateWithFontDescriptor(desc, size, nil)
        }
        return CTFontCreateWithName((isMono ? "Menlo-Regular" : "HelveticaNeue") as CFString, size, nil)
    }

    func font(for rawStyle: Int) -> CTFont {
        if let f = fonts[rawStyle] { return f }
        let st = Style(rawValue: rawStyle) ?? .body
        let f: CTFont
        switch st {
        case .display:    f = makeFont(isMono: false, size: 40.0, weight: 600)
        case .title:      f = makeFont(isMono: false, size: 28.0, weight: 600)
        case .h1:         f = makeFont(isMono: false, size: 22.0, weight: 600)
        case .h2:         f = makeFont(isMono: false, size: 18.0, weight: 600)
        case .heading:    f = makeFont(isMono: false, size: 15.0, weight: 520)
        case .prose:      f = makeFont(isMono: false, size: 15.0, weight: 420)
        case .body:       f = makeFont(isMono: false, size: 13.0, weight: 420)
        case .bodyMed:    f = makeFont(isMono: false, size: 13.0, weight: 520)
        case .bodySemi:   f = makeFont(isMono: false, size: 13.0, weight: 620)
        case .caption:    f = makeFont(isMono: false, size: 12.0, weight: 420)
        case .captionMed: f = makeFont(isMono: false, size: 12.0, weight: 520)
        case .label:      f = makeFont(isMono: false, size: 11.0, weight: 520)
        case .labelSemi:  f = makeFont(isMono: false, size: 11.0, weight: 620)
        case .mono:       f = makeFont(isMono: true,  size: 13.0, weight: 440)
        case .monoSm:     f = makeFont(isMono: true,  size: 12.0, weight: 440)
        case .monoXs:     f = makeFont(isMono: true,  size: 11.0, weight: 500)
        }
        fonts[rawStyle] = f
        return f
    }

    private static func isColorEmoji(_ v: UInt32) -> Bool {
        return v >= 0x1F000 || v == 0xFE0F || (v >= 0x2600 && v <= 0x27BF)
    }

    func reset() {
        cache.removeAll(keepingCapacity: true)
        memset(u32Ptr, 0, atlasSize * atlasSize * MemoryLayout<UInt32>.stride)
        cursorX = 2
        cursorY = 2
        shelfH = 0
    }

    func entry(for scalar: Unicode.Scalar, style: Int) -> Entry {
        let key = Key(style: style, scalar: scalar.value)
        if let hit = cache[key] { return hit }

        let baseFont = font(for: style)
        var drawFont = baseFont
        let str = String(scalar)
        let utf16 = Array(str.utf16)
        var glyphs = [CGGlyph](repeating: 0, count: utf16.count)
        var ok = CTFontGetGlyphsForCharacters(drawFont, utf16, &glyphs, utf16.count)
        let emojiHint = Self.isColorEmoji(scalar.value)
        if !ok || emojiHint {
            let fb = CTFontCreateForString(baseFont, str as CFString, CFRange(location: 0, length: utf16.count))
            var fbGlyphs = [CGGlyph](repeating: 0, count: utf16.count)
            if CTFontGetGlyphsForCharacters(fb, utf16, &fbGlyphs, utf16.count) {
                drawFont = fb
                glyphs = fbGlyphs
                ok = true
            }
        }
        let isColor = ok && (CTFontGetSymbolicTraits(drawFont).contains(.traitColorGlyphs) || emojiHint)
        var adv = CGSize.zero
        var bbox = CGRect.zero
        if ok && !glyphs.isEmpty {
            CTFontGetAdvancesForGlyphs(drawFont, .horizontal, glyphs, &adv, 1)
            CTFontGetBoundingRectsForGlyphs(drawFont, .horizontal, glyphs, &bbox, 1)
        }
        if !ok || glyphs.isEmpty || bbox.width <= 0.05 || bbox.height <= 0.05 {
            let empty = Entry(uvRect: .zero, sizePt: .zero, bearingPt: .zero, advancePt: Float(max(adv.width, scalar.value == 32 ? 4.0 : 0.0)))
            cache[key] = empty
            return empty
        }

        let padPx = 2
        let minXPx = Int(floor(bbox.minX * dpr)) - padPx
        let maxXPx = Int(ceil(bbox.maxX * dpr)) + padPx
        let minYPx = Int(floor(bbox.minY * dpr)) - padPx
        let maxYPx = Int(ceil(bbox.maxY * dpr)) + padPx
        let gw = max(maxXPx - minXPx, 1)
        let gh = max(maxYPx - minYPx, 1)
        if gw > 152 || gh > 152 {
            let e = Entry(uvRect: .zero, sizePt: .zero, bearingPt: .zero, advancePt: Float(adv.width))
            cache[key] = e
            return e
        }
        if cursorX + gw + 2 > atlasSize {
            cursorX = 2
            cursorY += shelfH + 2
            shelfH = 0
        }
        if cursorY + gh + 2 > atlasSize {
            reset()
        }
        let ox = cursorX
        let oy = cursorY
        cursorX += gw + 2
        shelfH = max(shelfH, gh)

        if isColor {
            let needed = gw * gh * 4
            if colorScratch.count < needed { colorScratch = [UInt8](repeating: 0, count: max(needed, 160 * 160 * 4)) }
            colorScratch.withUnsafeMutableBytes { raw in
                guard let ptr = raw.baseAddress else { return }
                memset(ptr, 0, needed)
                let info = CGBitmapInfo.byteOrder32Little.rawValue | CGImageAlphaInfo.premultipliedFirst.rawValue
                guard let ctx = CGContext(data: ptr, width: gw, height: gh, bitsPerComponent: 8, bytesPerRow: gw * 4, space: rgbSpace, bitmapInfo: info) else { return }
                ctx.setShouldAntialias(true)
                ctx.setAllowsAntialiasing(true)
                ctx.setShouldSmoothFonts(false)
                ctx.scaleBy(x: dpr, y: dpr)
                var pos = CGPoint(x: -CGFloat(minXPx) / dpr, y: -CGFloat(minYPx) / dpr)
                CTFontDrawGlyphs(drawFont, glyphs, &pos, 1, ctx)
                let src = ptr.assumingMemoryBound(to: UInt8.self)
                for row in 0..<gh {
                    let dstRow = (oy + row) * atlasSize + ox
                    let srcRow = row * gw * 4
                    for col in 0..<gw {
                        let b = srcRow + col * 4
                        let a = Int(src[b + 3])
                        if a == 0 {
                            u32Ptr[dstRow + col] = 0
                        } else {
                            let half = a >> 1
                            let r = max(1, min(255, (Int(src[b + 2]) * 255 + half) / a))
                            let g = max(1, min(255, (Int(src[b + 1]) * 255 + half) / a))
                            let bl = max(1, min(255, (Int(src[b]) * 255 + half) / a))
                            u32Ptr[dstRow + col] = UInt32(r) | (UInt32(g) << 8) | (UInt32(bl) << 16) | (UInt32(a) << 24)
                        }
                    }
                }
            }
        } else {
            grayScratch.withUnsafeMutableBytes { raw in
                guard let ptr = raw.baseAddress else { return }
                memset(ptr, 0, gw * gh)
                guard let ctx = CGContext(data: ptr, width: gw, height: gh, bitsPerComponent: 8, bytesPerRow: gw, space: graySpace, bitmapInfo: CGImageAlphaInfo.none.rawValue) else { return }
                ctx.setShouldAntialias(true)
                ctx.setAllowsAntialiasing(true)
                ctx.setShouldSmoothFonts(false)
                ctx.setFillColor(gray: 1.0, alpha: 1.0)
                ctx.scaleBy(x: dpr, y: dpr)
                var pos = CGPoint(x: -CGFloat(minXPx) / dpr, y: -CGFloat(minYPx) / dpr)
                CTFontDrawGlyphs(drawFont, glyphs, &pos, 1, ctx)
                let src = ptr.assumingMemoryBound(to: UInt8.self)
                for row in 0..<gh {
                    let dstRow = (oy + row) * atlasSize + ox
                    let srcRow = row * gw
                    for col in 0..<gw {
                        u32Ptr[dstRow + col] = UInt32(src[srcRow + col])
                    }
                }
            }
        }

        let inv = 1.0 / Float(atlasSize)
        let e = Entry(
            uvRect: SIMD4<Float>(Float(ox) * inv, Float(oy) * inv, Float(ox + gw) * inv, Float(oy + gh) * inv),
            sizePt: SIMD2<Float>(Float(gw) / Float(dpr), Float(gh) / Float(dpr)),
            bearingPt: SIMD2<Float>(Float(CGFloat(minXPx) / dpr), Float(CGFloat(maxYPx) / dpr)),
            advancePt: Float(adv.width)
        )
        cache[key] = e
        return e
    }
}
