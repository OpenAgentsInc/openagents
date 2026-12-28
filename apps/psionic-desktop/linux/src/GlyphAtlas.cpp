// Wave TD-3 (#15152): Thin Linux FreeType2 R8 Shelf-Packed Glyph Atlas & UTF-8 Advance Callback.
// Platform hardware/font plumbing ONLY — zero UI state, layout, or business logic.

#include "GlyphAtlas.hpp"

#define GL_GLEXT_PROTOTYPES 1
#include <GL/gl.h>
#include <GL/glext.h>

#include <ft2build.h>
#include FT_FREETYPE_H
#include FT_MULTIPLE_MASTERS_H
#include FT_OUTLINE_H

#include <algorithm>
#include <cmath>
#include <cstdint>
#include <cstdio>
#include <cstring>
#include <filesystem>
#include <fstream>
#include <string>
#include <unordered_map>
#include <vector>

namespace psionic {

struct FaceSpec {
    float sizePt;
    float weight;
    bool isSans;
};

static constexpr FaceSpec kFaceSpecs[9] = {
    {21.0f, 620.0f, true},  // 0: SansHero
    {16.5f, 600.0f, true},  // 1: SansTitle
    {13.5f, 440.0f, true},  // 2: SansBody
    {13.5f, 600.0f, true},  // 3: SansBold
    {12.0f, 500.0f, true},  // 4: SansSmall
    {13.0f, 580.0f, true},  // 5: SansButton
    {12.0f, 460.0f, false}, // 6: MonoCode
    {12.0f, 600.0f, false}, // 7: MonoBold
    {11.0f, 490.0f, false}, // 8: MonoStat
};

static uint32_t decodeUtf8(const uint8_t *buf, size_t len, size_t &pos) {
    if (pos >= len) return 0;
    uint8_t c0 = buf[pos];
    if (c0 < 0x80) { pos += 1; return c0; }
    if ((c0 & 0xE0) == 0xC0 && pos + 1 < len) {
        uint32_t cp = ((c0 & 0x1Fu) << 6) | (buf[pos + 1] & 0x3Fu);
        pos += 2;
        return cp;
    }
    if ((c0 & 0xF0) == 0xE0 && pos + 2 < len) {
        uint32_t cp = ((c0 & 0x0Fu) << 12) | ((buf[pos + 1] & 0x3Fu) << 6) | (buf[pos + 2] & 0x3Fu);
        pos += 3;
        return cp;
    }
    if ((c0 & 0xF8) == 0xF0 && pos + 3 < len) {
        uint32_t cp = ((c0 & 0x07u) << 18) | ((buf[pos + 1] & 0x3Fu) << 12) |
                      ((buf[pos + 2] & 0x3Fu) << 6) | (buf[pos + 3] & 0x3Fu);
        pos += 4;
        return cp;
    }
    pos += 1;
    return 0xFFFDu;
}

static std::string findFontFile(const std::string &resDir, const std::string &name, const std::vector<std::string> &fallbacks) {
    namespace fs = std::filesystem;
    std::vector<std::string> paths = {
        resDir + "/" + name,
        resDir + "/fonts/" + name,
        "docs/design/psionic-typeface/fonts/" + name,
        "../../docs/design/psionic-typeface/fonts/" + name,
    };
    for (const auto &p : paths) {
        std::error_code ec;
        if (fs::exists(p, ec)) return p;
    }
    for (const auto &p : fallbacks) {
        std::error_code ec;
        if (fs::exists(p, ec)) return p;
    }
    return "";
}

static std::vector<FT_Byte> readBytesOnce(const std::string &path) {
    if (path.empty()) return {};
    std::ifstream ifs(path, std::ios::binary | std::ios::ate);
    if (!ifs) return {};
    auto sz = ifs.tellg();
    if (sz <= 0) return {};
    std::vector<FT_Byte> out(static_cast<size_t>(sz));
    ifs.seekg(0, std::ios::beg);
    if (!ifs.read(reinterpret_cast<char *>(out.data()), sz)) return {};
    return out;
}

struct LinuxGlyphAtlas {
    static constexpr int kAtlasSize = 1024;
    FT_Library ft = nullptr;
    std::vector<FT_Byte> sansBytes;
    std::vector<FT_Byte> monoBytes;
    FT_Face faces[9]{};
    GLuint texId = 0;
    float dpr = 2.0f;
    bool loadedSans = false;
    bool loadedMono = false;
    int cursorX = 2;
    int cursorY = 2;
    int shelfH = 0;
    std::unordered_map<uint64_t, AtlasGlyphEntry> cache;
    std::vector<uint8_t> tightBuf;

    FT_Face ensureFace(uint32_t styleId) {
        uint32_t idx = styleId < 9u ? styleId : 2u;
        if (faces[idx]) return faces[idx];
        const auto &spec = kFaceSpecs[idx];
        const auto &bytes = spec.isSans ? sansBytes : monoBytes;
        if (!ft || bytes.empty()) return nullptr;
        FT_Face face = nullptr;
        if (FT_New_Memory_Face(ft, bytes.data(), static_cast<FT_Long>(bytes.size()), 0, &face) != 0) {
            return nullptr;
        }
        FT_MM_Var *mm = nullptr;
        if (FT_Get_MM_Var(face, &mm) == 0 && mm != nullptr) {
            std::vector<FT_Fixed> coords(mm->num_axis);
            for (FT_UInt i = 0; i < mm->num_axis; ++i) {
                coords[i] = mm->axis[i].def;
                FT_ULong tag = mm->axis[i].tag;
                if (tag == FT_MAKE_TAG('w', 'g', 'h', 't')) {
                    FT_Fixed w = static_cast<FT_Fixed>(std::lround(spec.weight * 65536.0));
                    coords[i] = std::clamp(w, mm->axis[i].minimum, mm->axis[i].maximum);
                } else if (tag == FT_MAKE_TAG('o', 'p', 's', 'z') && spec.isSans) {
                    float opsz = std::clamp(spec.sizePt, 14.0f, 32.0f);
                    FT_Fixed o = static_cast<FT_Fixed>(std::lround(opsz * 65536.0));
                    coords[i] = std::clamp(o, mm->axis[i].minimum, mm->axis[i].maximum);
                }
            }
            FT_Set_Var_Design_Coordinates(face, mm->num_axis, coords.data());
            FT_Done_MM_Var(ft, mm);
        }
        FT_UInt px = static_cast<FT_UInt>(std::max(8.0f, std::round(spec.sizePt * dpr)));
        FT_Set_Pixel_Sizes(face, 0, px);
        faces[idx] = face;
        return face;
    }

    void resetTexture() {
        cache.clear();
        cursorX = 2;
        cursorY = 2;
        shelfH = 0;
        if (texId) {
            std::vector<uint8_t> zeros(kAtlasSize * kAtlasSize, 0);
            glBindTexture(GL_TEXTURE_2D, texId);
            glPixelStorei(GL_UNPACK_ALIGNMENT, 1);
            glTexSubImage2D(GL_TEXTURE_2D, 0, 0, 0, kAtlasSize, kAtlasSize, GL_RED, GL_UNSIGNED_BYTE, zeros.data());
            glBindTexture(GL_TEXTURE_2D, 0);
        }
    }

    const AtlasGlyphEntry &entry(uint32_t cp, uint32_t styleId, uint32_t subpixelBin = 0u) {
        uint32_t sid = styleId < 9u ? styleId : 2u;
        uint32_t bin = subpixelBin < kGlyphSubpixelBins ? subpixelBin : (kGlyphSubpixelBins - 1u);
        uint64_t key = glyph_atlas_make_key(sid, cp, bin);
        auto it = cache.find(key);
        if (it != cache.end()) return it->second;

        AtlasGlyphEntry e{};
        FT_Face face = ensureFace(sid);
        if (!face) {
            e.advancePt = kFaceSpecs[sid].sizePt * 0.55f;
            return cache.emplace(key, e).first->second;
        }
        FT_UInt gi = FT_Get_Char_Index(face, cp);
        if (gi == 0 && (cp == 0x2026u || cp == 0x00B7u)) gi = FT_Get_Char_Index(face, '.');
        else if (gi == 0 && cp == 0x2022u) gi = FT_Get_Char_Index(face, '*');
        else if (gi == 0 && cp == 0x2014u) gi = FT_Get_Char_Index(face, '-');

        if (bin == 0u) {
            if (FT_Load_Glyph(face, gi, FT_LOAD_RENDER | FT_LOAD_TARGET_NORMAL) != 0) {
                e.advancePt = kFaceSpecs[sid].sizePt * 0.55f;
                return cache.emplace(key, e).first->second;
            }
        } else {
            if (FT_Load_Glyph(face, gi, FT_LOAD_DEFAULT | FT_LOAD_TARGET_NORMAL) != 0) {
                e.advancePt = kFaceSpecs[sid].sizePt * 0.55f;
                return cache.emplace(key, e).first->second;
            }
            if (face->glyph->format == FT_GLYPH_FORMAT_OUTLINE) {
                // Translate outline by `bin * 0.25 px` in FreeType 26.6 fixed-point coordinates (`16 == 0.25 * 64`).
                FT_Outline_Translate(&face->glyph->outline, static_cast<FT_Pos>(bin) * 16, 0);
            }
            if (FT_Render_Glyph(face->glyph, FT_RENDER_MODE_NORMAL) != 0) {
                e.advancePt = kFaceSpecs[sid].sizePt * 0.55f;
                return cache.emplace(key, e).first->second;
            }
        }
        FT_GlyphSlot g = face->glyph;
        int bw = static_cast<int>(g->bitmap.width);
        int bh = static_cast<int>(g->bitmap.rows);
        e.advancePt = static_cast<float>(g->advance.x) / (64.0f * dpr);

        if (bw > 0 && bh > 0 && bw < kAtlasSize - 4 && bh < kAtlasSize - 4) {
            if (cursorX + bw + 2 >= kAtlasSize) {
                cursorX = 2;
                cursorY += shelfH + 2;
                shelfH = 0;
            }
            if (cursorY + bh + 2 >= kAtlasSize) resetTexture();
            tightBuf.resize(static_cast<size_t>(bw * bh));
            int pitch = std::abs(g->bitmap.pitch);
            for (int r = 0; r < bh; ++r) {
                std::memcpy(tightBuf.data() + static_cast<size_t>(r * bw), g->bitmap.buffer + r * pitch, static_cast<size_t>(bw));
            }
            glBindTexture(GL_TEXTURE_2D, texId);
            glPixelStorei(GL_UNPACK_ALIGNMENT, 1);
            glTexSubImage2D(GL_TEXTURE_2D, 0, cursorX, cursorY, bw, bh, GL_RED, GL_UNSIGNED_BYTE, tightBuf.data());
            glBindTexture(GL_TEXTURE_2D, 0);

            float inv = 1.0f / static_cast<float>(kAtlasSize);
            e.uv[0] = static_cast<float>(cursorX) * inv;
            e.uv[1] = static_cast<float>(cursorY) * inv;
            e.uv[2] = static_cast<float>(cursorX + bw) * inv;
            e.uv[3] = static_cast<float>(cursorY + bh) * inv;
            e.sizePt[0] = static_cast<float>(bw) / dpr;
            e.sizePt[1] = static_cast<float>(bh) / dpr;
            e.bearingPt[0] = static_cast<float>(g->bitmap_left) / dpr;
            e.bearingPt[1] = static_cast<float>(g->bitmap_top) / dpr;
            cursorX += bw + 2;
            shelfH = std::max(shelfH, bh);
        }
        return cache.emplace(key, e).first->second;
    }

    // Fast non-rasterizing UTF-8 advance query for Coax `measure_utf8_fn` (zero atlas writes on Frame 1).
    float measureAdvance(uint32_t styleId, const uint8_t *ptr, size_t len) {
        if (!ptr || len == 0) return 0.0f;
        uint32_t sid = styleId < 9u ? styleId : 2u;
        FT_Face face = ensureFace(sid);
        if (!face) return static_cast<float>(len) * kFaceSpecs[sid].sizePt * 0.55f;
        float sum = 0.0f;
        size_t pos = 0;
        while (pos < len) {
            uint32_t cp = decodeUtf8(ptr, len, pos);
            FT_UInt gi = FT_Get_Char_Index(face, cp);
            if (FT_Load_Glyph(face, gi, FT_LOAD_DEFAULT | FT_LOAD_NO_BITMAP) == 0) {
                sum += static_cast<float>(face->glyph->advance.x) / (64.0f * dpr);
            } else {
                sum += kFaceSpecs[sid].sizePt * 0.55f;
            }
        }
        return sum;
    }
};

void *glyph_atlas_create(const char *resourcesDir, float dpr, bool *outSans, bool *outMono) {
    auto *a = new LinuxGlyphAtlas();
    a->dpr = std::clamp(dpr, 1.0f, 3.0f);
    if (FT_Init_FreeType(&a->ft) != 0) {
        delete a;
        return nullptr;
    }
    std::string res = resourcesDir ? resourcesDir : "";
    std::string sansPath = findFontFile(res, "PsionicSans-Variable.ttf", {
        "/usr/share/fonts/TTF/DejaVuSans.ttf",
        "/usr/share/fonts/noto/NotoSans-Regular.ttf",
        "/usr/share/fonts/liberation/LiberationSans-Regular.ttf",
    });
    std::string monoPath = findFontFile(res, "PsionicMono-Variable.ttf", {
        "/usr/share/fonts/TTF/DejaVuSansMono.ttf",
        "/usr/share/fonts/TTF/JetBrainsMono-Regular.ttf",
        "/usr/share/fonts/liberation/LiberationMono-Regular.ttf",
    });
    a->loadedSans = (sansPath.find("PsionicSans-Variable.ttf") != std::string::npos);
    a->loadedMono = (monoPath.find("PsionicMono-Variable.ttf") != std::string::npos);
    a->sansBytes = readBytesOnce(sansPath);
    a->monoBytes = readBytesOnce(monoPath);
    if (outSans) *outSans = a->loadedSans;
    if (outMono) *outMono = a->loadedMono;

    glGenTextures(1, &a->texId);
    glBindTexture(GL_TEXTURE_2D, a->texId);
    glPixelStorei(GL_UNPACK_ALIGNMENT, 1);
    std::vector<uint8_t> zeros(LinuxGlyphAtlas::kAtlasSize * LinuxGlyphAtlas::kAtlasSize, 0);
    glTexImage2D(GL_TEXTURE_2D, 0, GL_R8, LinuxGlyphAtlas::kAtlasSize, LinuxGlyphAtlas::kAtlasSize, 0, GL_RED, GL_UNSIGNED_BYTE, zeros.data());
    glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_MIN_FILTER, GL_LINEAR);
    glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_MAG_FILTER, GL_LINEAR);
    glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_WRAP_S, GL_CLAMP_TO_EDGE);
    glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_WRAP_T, GL_CLAMP_TO_EDGE);
    glBindTexture(GL_TEXTURE_2D, 0);
    return a;
}

void glyph_atlas_destroy(void *raw) {
    auto *a = static_cast<LinuxGlyphAtlas *>(raw);
    if (!a) return;
    for (int i = 0; i < 9; ++i) {
        if (a->faces[i]) FT_Done_Face(a->faces[i]);
    }
    if (a->ft) FT_Done_FreeType(a->ft);
    if (a->texId) glDeleteTextures(1, &a->texId);
    delete a;
}

uint32_t glyph_atlas_tex_id(const void *raw) {
    auto *a = static_cast<const LinuxGlyphAtlas *>(raw);
    return a ? a->texId : 0u;
}

int glyph_atlas_count(const void *raw) {
    auto *a = static_cast<const LinuxGlyphAtlas *>(raw);
    return a ? static_cast<int>(a->cache.size()) : 0;
}

float glyph_atlas_measure_utf8(void *ctx, uint32_t styleId, const uint8_t *ptr, size_t len) {
    auto *a = static_cast<LinuxGlyphAtlas *>(ctx);
    return a ? a->measureAdvance(styleId, ptr, len) : 0.0f;
}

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
) {
    auto *a = static_cast<LinuxGlyphAtlas *>(raw);
    if (!a || !utf8 || len == 0 || !outQuadsF32 || maxQuads == 0) return 0;
    size_t written = 0;
    size_t pos = 0;
    float penX = xPt;
    while (pos < len && written < maxQuads) {
        uint32_t cp = decodeUtf8(utf8, len, pos);
        const auto &e = a->entry(cp, styleId, subpixelBin);
        if (e.sizePt[0] > 0.1f && e.sizePt[1] > 0.1f) {
            float *dst = outQuadsF32 + written * 16;
            dst[0] = penX + e.bearingPt[0];
            dst[1] = baseYPt - e.bearingPt[1];
            dst[2] = e.sizePt[0];
            dst[3] = e.sizePt[1];
            std::memcpy(dst + 4, e.uv, 4 * sizeof(float));
            std::memcpy(dst + 8, color, 4 * sizeof(float));
            std::memcpy(dst + 12, clip, 4 * sizeof(float));
            written += 1;
        }
        penX += e.advancePt;
    }
    return written;
}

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
) {
    return glyph_atlas_rasterize_run_subpixel(
        raw, styleId, utf8, len, xPt, baseYPt, 0u, color, clip, outQuadsF32, maxQuads
    );
}

} // namespace psionic
