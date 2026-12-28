#pragma once

#include "GlyphAtlas.hpp"

#include <cstdint>
#include <string>
#include <vector>

#define GL_GLEXT_PROTOTYPES 1
#include <GL/gl.h>
#include <GL/glext.h>

namespace psionic {

struct alignas(16) Cui3dUniforms {
    float viewportPt[2];
    float time;
    float reducedMotion;
    float accentR;
    float accentG;
    float accentB;
    float voiceEnergy;
    float groundR;
    float groundG;
    float groundB;
    float themeCode;
    float voiceBars0[4];
    float voiceBars1[4];
    float voiceBars2[4];
    float voiceBars3[4];
};
static_assert(sizeof(Cui3dUniforms) == 112, "Cui3dUniforms must be 112 bytes matching Metal/GLSL std140");

struct SlabInstance {
    Vec4 rect;
    Vec4 clipRect;
    Vec4 fillColor;
    Vec4 accentColor;
    Vec4 params;
    Vec4 extra;
};
static_assert(sizeof(SlabInstance) == 96, "SlabInstance must be 96 bytes");

struct GlyphInstance {
    Vec4 dstRect;
    Vec4 uvRect;
    Vec4 color;
    Vec4 clipRect;
};
static_assert(sizeof(GlyphInstance) == 64, "GlyphInstance must be 64 bytes");

struct OffscreenCapture {
    int widthPx = 0;
    int heightPx = 0;
    std::vector<uint8_t> rgbaTopDown;
};

class GlRenderer {
public:
    static constexpr size_t kMaxSlabs = 2048;
    static constexpr size_t kMaxGlyphs = 32768;

    GlRenderer() = default;
    ~GlRenderer();

    bool init(const std::string &resourcesDir);
    void shutdown();

    void renderFrame(
        const Cui3dUniforms &uniforms,
        int pixelWidth,
        int pixelHeight,
        bool useOnboardingBackdrop,
        const std::vector<SlabInstance> &slabs,
        const std::vector<GlyphInstance> &glyphs,
        uint32_t glyphAtlasTexId,
        GLuint targetFbo = 0
    );

    bool renderToOffscreenNoReadback(
        const Cui3dUniforms &uniforms,
        int pixelWidth,
        int pixelHeight,
        bool useOnboardingBackdrop,
        const std::vector<SlabInstance> &slabs,
        const std::vector<GlyphInstance> &glyphs,
        uint32_t glyphAtlasTexId,
        double &outCpuMs,
        double &outGpuMs
    );

    bool renderToOffscreenCapture(
        const Cui3dUniforms &uniforms,
        int pixelWidth,
        int pixelHeight,
        bool useOnboardingBackdrop,
        const std::vector<SlabInstance> &slabs,
        const std::vector<GlyphInstance> &glyphs,
        uint32_t glyphAtlasTexId,
        OffscreenCapture &outCapture
    );

    static bool writeRgbaToPng(const OffscreenCapture &cap, const std::string &outPath);

    std::string deviceName() const { return deviceName_; }
    bool ensureOnboardingBackdrop();
    bool hasOnboardingBackdrop() const { return onboardingBgTex_ != 0; }
    bool shadersLoaded() const { return progBg_ != 0 && progSlab_ != 0 && progGlyph_ != 0; }
    double onboardingBackdropInitMs() const { return onboardingBackdropInitMs_; }

private:
    bool ensureOffscreenTarget(int pixelWidth, int pixelHeight);
    GLuint compileProgram(const std::string &vertSrc, const std::string &fragSrc, const char *label);
    bool loadOnboardingBackdrop(const std::string &resourcesDir);

    std::string resourcesDir_;
    std::string bgVertSrc_;
    std::string onbFragSrc_;
    bool onboardingBackdropAttempted_ = false;
    double onboardingBackdropInitMs_ = 0.0;

    GLuint progBg_ = 0;
    GLuint progOnboardingBg_ = 0;
    GLuint progSlab_ = 0;
    GLuint progGlyph_ = 0;

    GLuint ubo_ = 0;
    GLuint bgVao_ = 0;
    GLuint slabVao_ = 0;
    GLuint slabVbo_ = 0;
    GLuint glyphVao_ = 0;
    GLuint glyphVbo_ = 0;

    GLuint onboardingBgTex_ = 0;
    GLuint offscreenFbo_ = 0;
    GLuint offscreenColorTex_ = 0;
    int offscreenW_ = 0;
    int offscreenH_ = 0;

    std::string deviceName_;
};

} // namespace psionic
