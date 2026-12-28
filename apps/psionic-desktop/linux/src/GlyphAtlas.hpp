// Wave TD-3 / #15157 W6: Thin Linux FreeType2 4-Subpixel-Bin R8 Shelf-Packed Glyph Atlas API.
// Platform hardware/font plumbing ONLY — zero UI state, layout, or business logic.

#pragma once

#include <cmath>
#include <cstddef>
#include <cstdint>

namespace psionic {

static constexpr uint32_t kGlyphSubpixelBins = 4u;

struct AtlasGlyphEntry {
    float uv[4]{};
    float sizePt[2]{};
    float bearingPt[2]{};
    float advancePt = 0.0f;
    bool isColor = false;
};

/// Packs `(styleId, subpixelBin, codepoint)` into a collision-free 64-bit atlas cache key.
/// `subpixelBin` defaults to `0` and is clamped to `0..<4` (quarter-pixel X phases).
inline uint64_t glyph_atlas_make_key(uint32_t styleId, uint32_t cp, uint32_t subpixelBin = 0u) {
    uint32_t bin = subpixelBin < kGlyphSubpixelBins ? subpixelBin : (kGlyphSubpixelBins - 1u);
    return (static_cast<uint64_t>(styleId & 0xFFu) << 40)
        | (static_cast<uint64_t>(bin & 0x3u) << 32)
        | static_cast<uint64_t>(cp);
}

/// Quantizes a fractional physical-pixel X position into 4 subpixel buckets `0..3`
/// (matching `subpixel_quantize_bin` in `runtime/local/ui/ui3d/odometer.coax`).
inline uint32_t glyph_atlas_subpixel_bin(float xPt, float dpr) {
    if (!std::isfinite(xPt) || !std::isfinite(dpr) || dpr <= 0.0f) {
        return 0u;
    }
    double px = static_cast<double>(xPt) * static_cast<double>(dpr);
    double frac = px - std::floor(px);
    int raw = static_cast<int>(std::floor(frac * 4.0));
    if (raw < 0) return 0u;
    if (raw >= static_cast<int>(kGlyphSubpixelBins)) return kGlyphSubpixelBins - 1u;
    return static_cast<uint32_t>(raw);
}

void *glyph_atlas_create(const char *resourcesDir, float dpr, bool *outSans, bool *outMono);
void glyph_atlas_destroy(void *raw);
uint32_t glyph_atlas_tex_id(const void *raw);
int glyph_atlas_count(const void *raw);
float glyph_atlas_measure_utf8(void *ctx, uint32_t styleId, const uint8_t *ptr, size_t len);

size_t glyph_atlas_rasterize_run(
    void *raw,
    uint32_t styleId,
    const uint8_t *utf8,
    size_t len,
    float xPt,
    float baseYPt,
    const float color[4],
    const float clip[4],
    float *outQuadsF32,
    size_t maxQuads
);

size_t glyph_atlas_rasterize_run_subpixel(
    void *raw,
    uint32_t styleId,
    const uint8_t *utf8,
    size_t len,
    float xPt,
    float baseYPt,
    uint32_t subpixelBin,
    const float color[4],
    const float clip[4],
    float *outQuadsF32,
    size_t maxQuads
);

} // namespace psionic
