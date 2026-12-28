#include "GlyphAtlas.hpp"
#include "GlRenderer.hpp"

#include <algorithm>
#include <cmath>
#include <cstdio>
#include <filesystem>
#include <fstream>
#include <vector>

#include FT_MULTIPLE_MASTERS_H

namespace psionic {

uint32_t nextUtf8Codepoint(const std::string &s, size_t &pos) {
    if (pos >= s.size()) return 0;
    unsigned char c0 = static_cast<unsigned char>(s[pos]);
    if (c0 < 0x80) {
        pos += 1;
        return c0;
    }
    if ((c0 & 0xE0) == 0xC0 && pos + 1 < s.size()) {
        uint32_t cp = ((c0 & 0x1Fu) << 6) | (static_cast<unsigned char>(s[pos + 1]) & 0x3Fu);
        pos += 2;
        return cp;
    }
    if ((c0 & 0xF0) == 0xE0 && pos + 2 < s.size()) {
        uint32_t cp = ((c0 & 0x0Fu) << 12) |
                      ((static_cast<unsigned char>(s[pos + 1]) & 0x3Fu) << 6) |
                      (static_cast<unsigned char>(s[pos + 2]) & 0x3Fu);
        pos += 3;
        return cp;
    }
    if ((c0 & 0xF8) == 0xF0 && pos + 3 < s.size()) {
        uint32_t cp = ((c0 & 0x07u) << 18) |
                      ((static_cast<unsigned char>(s[pos + 1]) & 0x3Fu) << 12) |
                      ((static_cast<unsigned char>(s[pos + 2]) & 0x3Fu) << 6) |
                      (static_cast<unsigned char>(s[pos + 3]) & 0x3Fu);
        pos += 4;
        return cp;
    }
    pos += 1;
    return 0xFFFDu;
}

GlyphAtlas::GlyphAtlas() = default;

GlyphAtlas::~GlyphAtlas() {
    shutdown();
}

static std::string findFontFile(const std::string &resourcesDir, const std::string &filename, const std::vector<std::string> &fallbacks) {
    namespace fs = std::filesystem;
    std::vector<std::string> candidates = {
        resourcesDir + "/" + filename,
        resourcesDir + "/fonts/" + filename,
        "docs/design/psionic-typeface/fonts/" + filename,
        "../../docs/design/psionic-typeface/fonts/" + filename,
    };
    for (const auto &c : candidates) {
        std::error_code ec;
        if (fs::exists(c, ec)) return c;
    }
    for (const auto &fb : fallbacks) {
        std::error_code ec;
        if (fs::exists(fb, ec)) return fb;
    }
    return "";
}

static std::vector<FT_Byte> readFontBytesOnce(const std::string &path) {
    if (path.empty()) return {};
    std::ifstream ifs(path, std::ios::binary | std::ios::ate);
    if (!ifs) return {};
    auto sz = ifs.tellg();
    if (sz <= 0) return {};
    std::vector<FT_Byte> buf(static_cast<size_t>(sz));
    ifs.seekg(0, std::ios::beg);
    if (!ifs.read(reinterpret_cast<char *>(buf.data()), sz)) return {};
    return buf;
}

bool GlyphAtlas::loadFaceSlot(FontStyle style, const std::vector<FT_Byte> &fontBytes, float sizePt, float weight, bool isSans) {
    auto &slot = slots_[static_cast<int>(style)];
    slot.sizePt = sizePt;
    slot.weight = weight;
    slot.isSans = isSans;
    if (fontBytes.empty()) return false;

    if (FT_New_Memory_Face(ft_, fontBytes.data(), static_cast<FT_Long>(fontBytes.size()), 0, &slot.face) != 0) {
        slot.face = nullptr;
        return false;
    }

    // Apply variable font axes ('wght' and optional 'opsz') matching macOS CoreText setup
    FT_MM_Var *mm = nullptr;
    if (FT_Get_MM_Var(slot.face, &mm) == 0 && mm != nullptr) {
        std::vector<FT_Fixed> coords(mm->num_axis);
        for (FT_UInt i = 0; i < mm->num_axis; ++i) {
            coords[i] = mm->axis[i].def;
            FT_ULong tag = mm->axis[i].tag;
            if (tag == FT_MAKE_TAG('w', 'g', 'h', 't')) {
                FT_Fixed w = static_cast<FT_Fixed>(std::lround(weight * 65536.0));
                coords[i] = std::clamp(w, mm->axis[i].minimum, mm->axis[i].maximum);
            } else if (tag == FT_MAKE_TAG('o', 'p', 's', 'z') && isSans) {
                float opsz = std::clamp(sizePt, 14.0f, 32.0f);
                FT_Fixed o = static_cast<FT_Fixed>(std::lround(opsz * 65536.0));
                coords[i] = std::clamp(o, mm->axis[i].minimum, mm->axis[i].maximum);
            }
        }
        FT_Set_Var_Design_Coordinates(slot.face, mm->num_axis, coords.data());
        FT_Done_MM_Var(ft_, mm);
    }

    FT_UInt pxSize = static_cast<FT_UInt>(std::max(8.0f, std::round(sizePt * dpr_)));
    FT_Set_Pixel_Sizes(slot.face, 0, pxSize);
    return true;
}

bool GlyphAtlas::init(const std::string &resourcesDir, float dpr) {
    shutdown();
    dpr_ = std::clamp(dpr, 1.0f, 3.0f);

    if (FT_Init_FreeType(&ft_) != 0) {
        std::fprintf(stderr, "ERROR: FT_Init_FreeType failed\n");
        return false;
    }

    std::string sansPath = findFontFile(resourcesDir, "PsionicSans-Variable.ttf", {
        "/usr/share/fonts/TTF/DejaVuSans.ttf",
        "/usr/share/fonts/noto/NotoSans-Regular.ttf",
        "/usr/share/fonts/liberation/LiberationSans-Regular.ttf",
    });
    std::string monoPath = findFontFile(resourcesDir, "PsionicMono-Variable.ttf", {
        "/usr/share/fonts/TTF/DejaVuSansMono.ttf",
        "/usr/share/fonts/TTF/JetBrainsMono-Regular.ttf",
        "/usr/share/fonts/liberation/LiberationMono-Regular.ttf",
    });

    loadedSans_ = (sansPath.find("PsionicSans-Variable.ttf") != std::string::npos);
    loadedMono_ = (monoPath.find("PsionicMono-Variable.ttf") != std::string::npos);

    // Cache TTF bytes in memory (2 file reads instead of 9 FT_New_Face disk opens, #15119).
    sansFontBytes_ = readFontBytesOnce(sansPath);
    monoFontBytes_ = readFontBytesOnce(monoPath);

    loadFaceSlot(FontStyle::SansHero,   sansFontBytes_, 21.0f, 620.0f, true);
    loadFaceSlot(FontStyle::SansTitle,  sansFontBytes_, 16.5f, 600.0f, true);
    loadFaceSlot(FontStyle::SansBody,   sansFontBytes_, 13.5f, 440.0f, true);
    loadFaceSlot(FontStyle::SansBold,   sansFontBytes_, 13.5f, 600.0f, true);
    loadFaceSlot(FontStyle::SansSmall,  sansFontBytes_, 12.0f, 500.0f, true);
    loadFaceSlot(FontStyle::SansButton, sansFontBytes_, 13.0f, 580.0f, true);
    loadFaceSlot(FontStyle::MonoCode,   monoFontBytes_, 12.0f, 460.0f, false);
    loadFaceSlot(FontStyle::MonoBold,   monoFontBytes_, 12.0f, 600.0f, false);
    loadFaceSlot(FontStyle::MonoStat,   monoFontBytes_, 11.0f, 490.0f, false);

    glGenTextures(1, &texId_);
    glBindTexture(GL_TEXTURE_2D, texId_);
    glPixelStorei(GL_UNPACK_ALIGNMENT, 1);
    std::vector<uint8_t> zeros(kAtlasSize * kAtlasSize, 0);
    glTexImage2D(GL_TEXTURE_2D, 0, GL_R8, kAtlasSize, kAtlasSize, 0, GL_RED, GL_UNSIGNED_BYTE, zeros.data());
    glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_MIN_FILTER, GL_LINEAR);
    glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_MAG_FILTER, GL_LINEAR);
    glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_WRAP_S, GL_CLAMP_TO_EDGE);
    glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_WRAP_T, GL_CLAMP_TO_EDGE);
    glBindTexture(GL_TEXTURE_2D, 0);

    cursorX_ = 2;
    cursorY_ = 2;
    shelfH_ = 0;
    cache_.clear();
    return slots_[static_cast<int>(FontStyle::SansBody)].face != nullptr;
}

void GlyphAtlas::shutdown() {
    for (int i = 0; i < static_cast<int>(FontStyle::Count); ++i) {
        if (slots_[i].face) {
            FT_Done_Face(slots_[i].face);
            slots_[i].face = nullptr;
        }
    }
    if (ft_) {
        FT_Done_FreeType(ft_);
        ft_ = nullptr;
    }
    sansFontBytes_.clear();
    monoFontBytes_.clear();
    if (texId_) {
        glDeleteTextures(1, &texId_);
        texId_ = 0;
    }
    cache_.clear();
}

void GlyphAtlas::clearAtlas() {
    cache_.clear();
    cursorX_ = 2;
    cursorY_ = 2;
    shelfH_ = 0;
    if (texId_) {
        glBindTexture(GL_TEXTURE_2D, texId_);
        glPixelStorei(GL_UNPACK_ALIGNMENT, 1);
        std::vector<uint8_t> zeros(kAtlasSize * kAtlasSize, 0);
        glTexSubImage2D(GL_TEXTURE_2D, 0, 0, 0, kAtlasSize, kAtlasSize, GL_RED, GL_UNSIGNED_BYTE, zeros.data());
        glBindTexture(GL_TEXTURE_2D, 0);
    }
}

int GlyphAtlas::fillPercent() const {
    int usedRows = std::min(kAtlasSize, cursorY_ + shelfH_);
    return static_cast<int>((static_cast<double>(usedRows) / static_cast<double>(kAtlasSize)) * 100.0);
}

const GlyphEntry &GlyphAtlas::entry(uint32_t codepoint, FontStyle style) {
    uint64_t key = (static_cast<uint64_t>(static_cast<uint32_t>(style)) << 32) | static_cast<uint64_t>(codepoint);
    auto it = cache_.find(key);
    if (it != cache_.end()) {
        return it->second;
    }

    GlyphEntry e{};
    const auto &slot = slots_[static_cast<int>(style)];
    FT_Face face = slot.face;
    if (!face) {
        e.advancePt = slot.sizePt * 0.55f;
        return cache_.emplace(key, e).first->second;
    }

    FT_UInt gIndex = FT_Get_Char_Index(face, codepoint);
    if (gIndex == 0 && codepoint == 0x2026u) {
        // Fallback if ellipsis missing
        gIndex = FT_Get_Char_Index(face, '.');
    } else if (gIndex == 0 && codepoint == 0x00B7u) {
        gIndex = FT_Get_Char_Index(face, '.');
    } else if (gIndex == 0 && codepoint == 0x2022u) {
        gIndex = FT_Get_Char_Index(face, '*');
    } else if (gIndex == 0 && codepoint == 0x2014u) {
        gIndex = FT_Get_Char_Index(face, '-');
    }

    if (FT_Load_Glyph(face, gIndex, FT_LOAD_RENDER | FT_LOAD_TARGET_NORMAL) != 0) {
        e.advancePt = slot.sizePt * 0.55f;
        return cache_.emplace(key, e).first->second;
    }

    FT_GlyphSlot g = face->glyph;
    int bw = static_cast<int>(g->bitmap.width);
    int bh = static_cast<int>(g->bitmap.rows);
    e.advancePt = static_cast<float>(g->advance.x) / (64.0f * dpr_);

    if (bw > 0 && bh > 0 && bw < kAtlasSize - 4 && bh < kAtlasSize - 4) {
        if (cursorX_ + bw + 2 >= kAtlasSize) {
            cursorX_ = 2;
            cursorY_ += shelfH_ + 2;
            shelfH_ = 0;
        }
        if (cursorY_ + bh + 2 >= kAtlasSize) {
            clearAtlas();
        }

        // Handle non-contiguous bitmap pitch cleanly
        std::vector<uint8_t> tight(static_cast<size_t>(bw * bh), 0);
        int pitch = std::abs(g->bitmap.pitch);
        for (int row = 0; row < bh; ++row) {
            const uint8_t *src = g->bitmap.buffer + row * pitch;
            uint8_t *dst = tight.data() + row * bw;
            std::copy(src, src + bw, dst);
        }

        glBindTexture(GL_TEXTURE_2D, texId_);
        glPixelStorei(GL_UNPACK_ALIGNMENT, 1);
        glTexSubImage2D(GL_TEXTURE_2D, 0, cursorX_, cursorY_, bw, bh, GL_RED, GL_UNSIGNED_BYTE, tight.data());
        glBindTexture(GL_TEXTURE_2D, 0);

        float inv = 1.0f / static_cast<float>(kAtlasSize);
        e.uvRect = {
            static_cast<float>(cursorX_) * inv,
            static_cast<float>(cursorY_) * inv,
            static_cast<float>(cursorX_ + bw) * inv,
            static_cast<float>(cursorY_ + bh) * inv,
        };
        e.sizePt = {
            static_cast<float>(bw) / dpr_,
            static_cast<float>(bh) / dpr_,
        };
        e.bearingPt = {
            static_cast<float>(g->bitmap_left) / dpr_,
            static_cast<float>(g->bitmap_top) / dpr_,
        };

        cursorX_ += bw + 2;
        shelfH_ = std::max(shelfH_, bh);
    }

    return cache_.emplace(key, e).first->second;
}

float GlyphAtlas::measureWidth(const std::string &text, FontStyle style) {
    float w = 0.0f;
    size_t pos = 0;
    while (pos < text.size()) {
        uint32_t cp = nextUtf8Codepoint(text, pos);
        w += entry(cp, style).advancePt;
    }
    return w;
}

} // namespace psionic
