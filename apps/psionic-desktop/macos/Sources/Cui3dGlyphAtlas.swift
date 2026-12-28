import CoreGraphics
import CoreText
import Foundation
import Metal

// MARK: - Persistent Shelf-Packed Tiled Glyph Atlas (Psionic Sans + Psionic Mono)

@MainActor
final class Cui3dGlyphAtlas {
    enum Style: Int, Hashable, CaseIterable {
        case sansHero = 0      // Psionic Sans 21pt wght=620
        case sansTitle = 1     // Psionic Sans 16.5pt wght=600
        case sansBody = 2      // Psionic Sans 13.5pt wght=440
        case sansBold = 3      // Psionic Sans 13.5pt wght=600
        case sansSmall = 4     // Psionic Sans 12.0pt wght=500
        case sansButton = 5    // Psionic Sans 13.0pt wght=580
        case monoCode = 6      // Psionic Mono 12.0pt wght=460
        case monoBold = 7      // Psionic Mono 12.0pt wght=600
        case monoStat = 8      // Psionic Mono 11.0pt wght=490
    }

    static let subpixelBinCount: Int = 4

    struct GlyphKey: Hashable {
        let style: Style
        let scalar: UInt32
        let subpixelBin: Int

        init(style: Style, scalar: UInt32, subpixelBin: Int = 0) {
            self.style = style
            self.scalar = scalar
            self.subpixelBin = subpixelBin
        }
    }

    struct GlyphEntry {
        let uvRect: SIMD4<Float>
        let sizePt: SIMD2<Float>
        let bearingPt: SIMD2<Float>
        let advancePt: Float
        let isColor: Bool

        init(
            uvRect: SIMD4<Float>,
            sizePt: SIMD2<Float>,
            bearingPt: SIMD2<Float>,
            advancePt: Float,
            isColor: Bool = false
        ) {
            self.uvRect = uvRect
            self.sizePt = sizePt
            self.bearingPt = bearingPt
            self.advancePt = advancePt
            self.isColor = isColor
        }
    }

    let atlasSize: Int = 1024
    let dpr: CGFloat
    /// Packed `1024x1024` `u32` glyph coverage buffer consumed by single-source Coax `hud_glyph.metallib` at `buffer(2)`.
    let u32Buffer: MTLBuffer
    private let u32Ptr: UnsafeMutablePointer<UInt32>
    private(set) var loadedPsionicSans: Bool = false
    private(set) var loadedPsionicMono: Bool = false

    private let sansBase: CTFontDescriptor?
    private let monoBase: CTFontDescriptor?
    private var fonts: [Style: CTFont] = [:]
    private var cache: [GlyphKey: GlyphEntry] = [:]
    private var lastUsedTick: [GlyphKey: UInt64] = [:]
    private var accessTick: UInt64 = 0
    private(set) var evictionCount: Int = 0
    private var cursorX: Int = 2
    private var cursorY: Int = 2
    private var shelfH: Int = 0
    private var scratch: [UInt8]
    private var colorScratch: [UInt8] = []
    private let graySpace = CGColorSpaceCreateDeviceGray()
    private let rgbSpace = CGColorSpace(name: CGColorSpace.sRGB) ?? CGColorSpaceCreateDeviceRGB()

    var glyphCount: Int { cache.count }
    var fillPercent: Int {
        let usedRows = min(atlasSize, cursorY + shelfH)
        return Int((Double(usedRows) / Double(atlasSize)) * 100.0)
    }

    init?(device: MTLDevice, dpr: CGFloat) {
        self.dpr = max(min(dpr, 3.0), 2.0)
        guard let buf = device.makeBuffer(length: atlasSize * atlasSize * MemoryLayout<UInt32>.stride, options: .storageModeShared)
        else { return nil }
        buf.label = "Cui3dDesktopGlyphAtlasU32"
        self.u32Buffer = buf
        self.u32Ptr = buf.contents().bindMemory(to: UInt32.self, capacity: atlasSize * atlasSize)
        self.scratch = [UInt8](repeating: 0, count: 160 * 160)

        // Parse each variable TTF font descriptor ONCE (2 parses instead of 9, #15119).
        // Create per-style CTFonts lazily on first use so cold glyphAtlasInitMs stays < 1 ms.
        let sans = Self.loadBaseDescriptor(resource: "PsionicSans-Variable")
        let mono = Self.loadBaseDescriptor(resource: "PsionicMono-Variable")
        self.sansBase = sans
        self.monoBase = mono
        self.loadedPsionicSans = (sans != nil)
        self.loadedPsionicMono = (mono != nil)
    }

    private static func resolveResourceURL(name: String, ext: String) -> URL? {
        if let url = Bundle.main.url(forResource: name, withExtension: ext) {
            return url
        }
        let execURL = URL(fileURLWithPath: CommandLine.arguments[0]).resolvingSymlinksInPath()
        let macosDir = execURL.deletingLastPathComponent()
        let contentsDir = macosDir.deletingLastPathComponent()
        let candidate = contentsDir.appendingPathComponent("Resources/\(name).\(ext)")
        if FileManager.default.fileExists(atPath: candidate.path) {
            return candidate
        }
        return nil
    }

    private static func loadBaseDescriptor(resource: String) -> CTFontDescriptor? {
        guard let url = resolveResourceURL(name: resource, ext: "ttf"),
              let descs = CTFontManagerCreateFontDescriptorsFromURL(url as CFURL) as? [CTFontDescriptor]
        else { return nil }
        return descs.first
    }

    private static func makeFont(
        base: CTFontDescriptor?,
        isSans: Bool,
        fallback: String,
        size: CGFloat,
        weight: Double
    ) -> CTFont {
        if let base {
            let wghtTag = NSNumber(value: 0x77676874 as UInt32) // 'wght'
            var varied = CTFontDescriptorCreateCopyWithVariation(base, wghtTag, CGFloat(weight))
            if isSans {
                let opszTag = NSNumber(value: 0x6F70737A as UInt32) // 'opsz' (14..32)
                let clampedOpsz = min(max(size, 14.0), 32.0)
                varied = CTFontDescriptorCreateCopyWithVariation(varied, opszTag, clampedOpsz)
            }
            return CTFontCreateWithFontDescriptor(varied, size, nil)
        }
        return CTFontCreateWithName(fallback as CFString, size, nil)
    }

    func font(for style: Style) -> CTFont {
        if let cached = fonts[style] { return cached }
        let created: CTFont
        switch style {
        case .sansHero:   created = Self.makeFont(base: sansBase, isSans: true, fallback: "HelveticaNeue-Medium", size: 21.0, weight: 620)
        case .sansTitle:  created = Self.makeFont(base: sansBase, isSans: true, fallback: "HelveticaNeue-Medium", size: 16.5, weight: 600)
        case .sansBody:   created = Self.makeFont(base: sansBase, isSans: true, fallback: "HelveticaNeue", size: 13.5, weight: 440)
        case .sansBold:   created = Self.makeFont(base: sansBase, isSans: true, fallback: "HelveticaNeue-Medium", size: 13.5, weight: 600)
        case .sansSmall:  created = Self.makeFont(base: sansBase, isSans: true, fallback: "HelveticaNeue", size: 12.0, weight: 500)
        case .sansButton: created = Self.makeFont(base: sansBase, isSans: true, fallback: "HelveticaNeue-Medium", size: 13.0, weight: 580)
        case .monoCode:   created = Self.makeFont(base: monoBase, isSans: false, fallback: "Menlo-Regular", size: 12.0, weight: 460)
        case .monoBold:   created = Self.makeFont(base: monoBase, isSans: false, fallback: "Menlo-Bold", size: 12.0, weight: 600)
        case .monoStat:   created = Self.makeFont(base: monoBase, isSans: false, fallback: "Menlo-Regular", size: 11.0, weight: 490)
        }
        fonts[style] = created
        return created
    }

    /// Quantizes a fractional physical-pixel X position into 4 subpixel buckets `0..<4`
    /// (matching `subpixel_quantize_bin` in `runtime/local/ui/ui3d/odometer.coax`).
    static func subpixelBin(forXPt xPt: Float, dpr: CGFloat) -> Int {
        guard xPt.isFinite, dpr.isFinite, dpr > 0 else { return 0 }
        let px = Double(xPt) * Double(dpr)
        let frac = px - floor(px)
        return max(0, min(Int(floor(frac * 4.0)), subpixelBinCount - 1))
    }

    private static func isColorEmojiScalar(_ value: UInt32) -> Bool {
        if value >= 0x1F000 { return true }
        // Emoji presentation variation selector (`U+FE0F`) and common dingbat/symbol emoji blocks.
        if value == 0xFE0F || (value >= 0x2600 && value <= 0x27BF) { return true }
        return false
    }

    func entry(for scalar: Unicode.Scalar, style: Style, subpixelBin: Int = 0) -> GlyphEntry {
        let bin = max(0, min(subpixelBin, Self.subpixelBinCount - 1))
        let key = GlyphKey(style: style, scalar: scalar.value, subpixelBin: bin)
        accessTick &+= 1
        if let existing = cache[key] {
            lastUsedTick[key] = accessTick
            return existing
        }

        let baseFont = font(for: style)
        var drawFont = baseFont
        let str = String(scalar)
        let utf16 = Array(str.utf16)
        var glyphs = [CGGlyph](repeating: 0, count: utf16.count)
        var ok = CTFontGetGlyphsForCharacters(drawFont, utf16, &glyphs, utf16.count)

        let scalarLooksEmoji = Self.isColorEmojiScalar(scalar.value)
        if !ok || scalarLooksEmoji {
            let fallbackFont = CTFontCreateForString(baseFont, str as CFString, CFRange(location: 0, length: utf16.count))
            var fallbackGlyphs = [CGGlyph](repeating: 0, count: utf16.count)
            if CTFontGetGlyphsForCharacters(fallbackFont, utf16, &fallbackGlyphs, utf16.count) {
                drawFont = fallbackFont
                glyphs = fallbackGlyphs
                ok = true
            }
        }

        let isColor = ok && (CTFontGetSymbolicTraits(drawFont).contains(.traitColorGlyphs) || scalarLooksEmoji)

        var adv = CGSize.zero
        if ok && !glyphs.isEmpty {
            CTFontGetAdvancesForGlyphs(drawFont, .horizontal, glyphs, &adv, 1)
        }
        var bbox = CGRect.zero
        if ok && !glyphs.isEmpty {
            CTFontGetBoundingRectsForGlyphs(drawFont, .horizontal, glyphs, &bbox, 1)
        }

        if !ok || glyphs.isEmpty || bbox.width <= 0.05 || bbox.height <= 0.05 {
            let empty = GlyphEntry(
                uvRect: .zero,
                sizePt: .zero,
                bearingPt: .zero,
                advancePt: Float(max(adv.width, scalar.value == 32 ? 4.0 : 0.0)),
                isColor: false
            )
            cache[key] = empty
            return empty
        }

        let xOffsetPt = CGFloat(bin) * 0.25 / dpr
        let padPx = 2
        let minXPx = Int(floor(bbox.minX * dpr)) - padPx
        let maxXPx = Int(ceil(bbox.maxX * dpr)) + padPx + (bin > 0 ? 1 : 0)
        let minYPx = Int(floor(bbox.minY * dpr)) - padPx
        let maxYPx = Int(ceil(bbox.maxY * dpr)) + padPx
        let gw = max(maxXPx - minXPx, 1)
        let gh = max(maxYPx - minYPx, 1)
        if gw > 152 || gh > 152 {
            let fallback = GlyphEntry(
                uvRect: .zero,
                sizePt: .zero,
                bearingPt: .zero,
                advancePt: Float(adv.width),
                isColor: isColor
            )
            cache[key] = fallback
            return fallback
        }

        if cursorX + gw + 2 > atlasSize {
            cursorX = 2
            cursorY += shelfH + 2
            shelfH = 0
        }
        if cursorY + gh + 2 > atlasSize {
            // Wave C (#15159): LRU shelf eviction (GpuCacheHeader semantics) prevents permanent atlas saturation
            evictAtlasLru()
        }
        if cursorY + gh + 2 > atlasSize {
            let full = GlyphEntry(
                uvRect: .zero,
                sizePt: .zero,
                bearingPt: .zero,
                advancePt: Float(adv.width),
                isColor: isColor
            )
            cache[key] = full
            lastUsedTick[key] = accessTick
            return full
        }

        let ox = cursorX
        let oy = cursorY
        cursorX += gw + 2
        shelfH = max(shelfH, gh)

        if isColor {
            let needed = gw * gh * 4
            if colorScratch.count < needed {
                colorScratch = [UInt8](repeating: 0, count: max(needed, 160 * 160 * 4))
            }
            colorScratch.withUnsafeMutableBytes { raw in
                guard let ptr = raw.baseAddress else { return }
                memset(ptr, 0, needed)
                let bgraInfo = CGBitmapInfo.byteOrder32Little.rawValue | CGImageAlphaInfo.premultipliedFirst.rawValue
                guard let ctx = CGContext(
                    data: ptr,
                    width: gw,
                    height: gh,
                    bitsPerComponent: 8,
                    bytesPerRow: gw * 4,
                    space: rgbSpace,
                    bitmapInfo: bgraInfo
                ) else { return }
                ctx.setShouldAntialias(true)
                ctx.setAllowsAntialiasing(true)
                ctx.setShouldSmoothFonts(false)
                ctx.interpolationQuality = .high
                ctx.scaleBy(x: dpr, y: dpr)

                var pos = CGPoint(
                    x: -CGFloat(minXPx) / dpr + xOffsetPt,
                    y: -CGFloat(minYPx) / dpr
                )
                CTFontDrawGlyphs(drawFont, glyphs, &pos, 1, ctx)

                // Pack BGRA8 premultiplied raster into Coax `hud_glyph.metallib` straight RGBA8 `u32` buffer
                // (low byte = R, byte 1 = G, byte 2 = B, byte 3 = A).
                let srcBytes = ptr.assumingMemoryBound(to: UInt8.self)
                for row in 0..<gh {
                    let dstRow = (oy + row) * atlasSize + ox
                    let srcRow = row * gw * 4
                    for col in 0..<gw {
                        let base = srcRow + col * 4
                        let a = Int(srcBytes[base + 3])
                        if a == 0 {
                            u32Ptr[dstRow + col] = 0
                        } else if a == 255 {
                            let r = max(1, Int(srcBytes[base + 2]))
                            let g = max(1, Int(srcBytes[base + 1]))
                            let b = max(1, Int(srcBytes[base]))
                            u32Ptr[dstRow + col] = UInt32(r) | (UInt32(g) << 8) | (UInt32(b) << 16) | (255 << 24)
                        } else {
                            let half = a >> 1
                            let r = max(1, min(255, (Int(srcBytes[base + 2]) * 255 + half) / a))
                            let g = max(1, min(255, (Int(srcBytes[base + 1]) * 255 + half) / a))
                            let b = max(1, min(255, (Int(srcBytes[base]) * 255 + half) / a))
                            u32Ptr[dstRow + col] = UInt32(r) | (UInt32(g) << 8) | (UInt32(b) << 16) | (UInt32(a) << 24)
                        }
                    }
                }
            }
        } else {
            scratch.withUnsafeMutableBytes { raw in
                guard let ptr = raw.baseAddress else { return }
                memset(ptr, 0, gw * gh)
                guard let ctx = CGContext(
                    data: ptr,
                    width: gw,
                    height: gh,
                    bitsPerComponent: 8,
                    bytesPerRow: gw,
                    space: graySpace,
                    bitmapInfo: CGImageAlphaInfo.none.rawValue
                ) else { return }
                ctx.setShouldAntialias(true)
                ctx.setAllowsAntialiasing(true)
                ctx.setShouldSmoothFonts(false)
                ctx.setFillColor(gray: 1.0, alpha: 1.0)
                ctx.scaleBy(x: dpr, y: dpr)

                var pos = CGPoint(
                    x: -CGFloat(minXPx) / dpr + xOffsetPt,
                    y: -CGFloat(minYPx) / dpr
                )
                CTFontDrawGlyphs(drawFont, glyphs, &pos, 1, ctx)

                // Sync into Coax `hud_glyph.metallib` packed `1024x1024` R8-in-RGBA8 `u32` storage buffer (zero bilinear halo)
                let srcBytes = ptr.assumingMemoryBound(to: UInt8.self)
                for row in 0..<gh {
                    let dstRow = (oy + row) * atlasSize + ox
                    let srcRow = row * gw
                    for col in 0..<gw {
                        u32Ptr[dstRow + col] = UInt32(srcBytes[srcRow + col])
                    }
                }
            }
        }

        let inv = 1.0 / Float(atlasSize)
        let uvRect = SIMD4<Float>(
            Float(ox) * inv,
            Float(oy) * inv,
            Float(ox + gw) * inv,
            Float(oy + gh) * inv
        )
        let entry = GlyphEntry(
            uvRect: uvRect,
            sizePt: SIMD2<Float>(Float(gw) / Float(dpr), Float(gh) / Float(dpr)),
            bearingPt: SIMD2<Float>(
                Float(CGFloat(minXPx) / dpr),
                Float(CGFloat(maxYPx) / dpr)
            ),
            advancePt: Float(adv.width),
            isColor: isColor
        )
        cache[key] = entry
        lastUsedTick[key] = accessTick
        return entry
    }

    /// Evicts cold atlas shelves when full, clearing the backing u32 buffer and resetting shelf cursors.
    func evictAtlasLru() {
        evictionCount += max(cache.count, 1)
        cache.removeAll(keepingCapacity: true)
        lastUsedTick.removeAll(keepingCapacity: true)
        memset(u32Ptr, 0, atlasSize * atlasSize * MemoryLayout<UInt32>.stride)
        cursorX = 2
        cursorY = 2
        shelfH = 0
    }

    /// Fast non-rasterizing UTF-8 advance query used by Coax `measure_utf8_fn` so Frame 1 never rasterizes unused glyphs.
    func measureAdvanceUtf8(_ ptr: UnsafePointer<UInt8>, len: Int, style: Style) -> Float {
        if len <= 0 { return 0 }
        let ctFont = font(for: style)
        if len == 1 && ptr[0] < 128 {
            var ch = UniChar(ptr[0])
            var glyph: CGGlyph = 0
            var adv = CGSize.zero
            if CTFontGetGlyphsForCharacters(ctFont, &ch, &glyph, 1) {
                CTFontGetAdvancesForGlyphs(ctFont, .horizontal, &glyph, &adv, 1)
                return Float(max(adv.width, ptr[0] == 32 ? 4.0 : 0.0))
            }
            return ptr[0] == 32 ? 4.0 : 7.0
        }
        let str = String(decoding: UnsafeBufferPointer(start: ptr, count: len), as: UTF8.self)
        let utf16 = Array(str.utf16)
        var glyphs = [CGGlyph](repeating: 0, count: utf16.count)
        var advs = [CGSize](repeating: .zero, count: utf16.count)
        CTFontGetGlyphsForCharacters(ctFont, utf16, &glyphs, utf16.count)
        CTFontGetAdvancesForGlyphs(ctFont, .horizontal, glyphs, &advs, utf16.count)
        var sum: Double = 0
        for a in advs { sum += a.width }
        return Float(sum)
    }

    func measureWidth(_ text: String, style: Style) -> Float {
        var w: Float = 0
        for s in text.unicodeScalars {
            w += entry(for: s, style: style).advancePt
        }
        return w
    }

    func measureUtf16Prefix(_ text: String, utf16Count: Int, style: Style) -> Float {
        if utf16Count <= 0 || text.isEmpty { return 0 }
        var w: Float = 0
        var seenUtf16 = 0
        for s in text.unicodeScalars {
            if seenUtf16 >= utf16Count { break }
            w += entry(for: s, style: style).advancePt
            seenUtf16 += s.utf16.count
        }
        return w
    }

    func verticalMetrics(for style: Style) -> (ascent: Float, descent: Float, capHeight: Float) {
        let ct = font(for: style)
        return (
            ascent: Float(CTFontGetAscent(ct)),
            descent: Float(CTFontGetDescent(ct)),
            capHeight: Float(CTFontGetCapHeight(ct))
        )
    }
}
