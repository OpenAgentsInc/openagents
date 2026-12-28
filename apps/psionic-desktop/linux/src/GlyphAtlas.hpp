#pragma once

#include <cstdint>
#include <string>
#include <unordered_map>
#include <vector>

#include <ft2build.h>
#include FT_FREETYPE_H

namespace psionic {

struct Vec2 {
    float x = 0.0f;
    float y = 0.0f;
};

struct Vec4 {
    float x = 0.0f;
    float y = 0.0f;
    float z = 0.0f;
    float w = 0.0f;
};

enum class FontStyle : int {
    SansHero = 0,   // Psionic Sans 21.0pt wght=620
    SansTitle = 1,  // Psionic Sans 16.5pt wght=600
    SansBody = 2,   // Psionic Sans 13.5pt wght=440
    SansBold = 3,   // Psionic Sans 13.5pt wght=600
    SansSmall = 4,  // Psionic Sans 12.0pt wght=500
    SansButton = 5, // Psionic Sans 13.0pt wght=580
    MonoCode = 6,   // Psionic Mono 12.0pt wght=460
    MonoBold = 7,   // Psionic Mono 12.0pt wght=600
    MonoStat = 8,   // Psionic Mono 11.0pt wght=490
    Count = 9
};

struct GlyphEntry {
    Vec4 uvRect;    // u0, v0, u1, v1
    Vec2 sizePt;    // width, height in pt
    Vec2 bearingPt; // left, top (baseline-relative, +Y up in FreeType -> used as y - bearingPt.y)
    float advancePt = 0.0f;
};

// Decode next UTF-8 codepoint from s[pos..], advancing pos.
uint32_t nextUtf8Codepoint(const std::string &s, size_t &pos);

class GlyphAtlas {
public:
    static constexpr int kAtlasSize = 1024;

    GlyphAtlas();
    ~GlyphAtlas();

    bool init(const std::string &resourcesDir, float dpr);
    void shutdown();

    const GlyphEntry &entry(uint32_t codepoint, FontStyle style);
    float measureWidth(const std::string &text, FontStyle style);

    uint32_t textureId() const { return texId_; }
    float dpr() const { return dpr_; }
    bool loadedPsionicSans() const { return loadedSans_; }
    bool loadedPsionicMono() const { return loadedMono_; }
    int glyphCount() const { return static_cast<int>(cache_.size()); }
    int fillPercent() const;

private:
    struct FaceSlot {
        FT_Face face = nullptr;
        float sizePt = 13.5f;
        float weight = 440.0f;
        bool isSans = true;
    };

    bool loadFaceSlot(FontStyle style, const std::vector<FT_Byte> &fontBytes, float sizePt, float weight, bool isSans);
    void clearAtlas();

    FT_Library ft_ = nullptr;
    std::vector<FT_Byte> sansFontBytes_;
    std::vector<FT_Byte> monoFontBytes_;
    FaceSlot slots_[static_cast<int>(FontStyle::Count)]{};
    uint32_t texId_ = 0;
    float dpr_ = 2.0f;
    bool loadedSans_ = false;
    bool loadedMono_ = false;
    int cursorX_ = 2;
    int cursorY_ = 2;
    int shelfH_ = 0;
    std::unordered_map<uint64_t, GlyphEntry> cache_;
};

} // namespace psionic
