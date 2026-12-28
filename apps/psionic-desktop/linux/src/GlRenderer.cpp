#include "GlRenderer.hpp"

#include <algorithm>
#include <chrono>
#include <cstdio>
#include <cstring>
#include <filesystem>
#include <fstream>
#include <sstream>

#include <jpeglib.h>
#include <png.h>

namespace psionic {

GlRenderer::~GlRenderer() {
    shutdown();
}

static std::string extractShaderSection(const std::string &allSrc, const std::string &tag) {
    std::string marker = "// --- SECTION: " + tag + " ---";
    size_t start = allSrc.find(marker);
    if (start == std::string::npos) return "";
    start = allSrc.find('\n', start);
    if (start == std::string::npos) return "";
    start += 1;
    size_t end = allSrc.find("// --- SECTION: ", start);
    if (end == std::string::npos) {
        return allSrc.substr(start);
    }
    return allSrc.substr(start, end - start);
}

static GLuint compileSingleShader(GLenum type, const std::string &src, const char *label) {
    GLuint sh = glCreateShader(type);
    const char *ptr = src.c_str();
    glShaderSource(sh, 1, &ptr, nullptr);
    glCompileShader(sh);
    GLint ok = 0;
    glGetShaderiv(sh, GL_COMPILE_STATUS, &ok);
    if (!ok) {
        char log[2048];
        glGetShaderInfoLog(sh, sizeof(log), nullptr, log);
        std::fprintf(stderr, "ERROR compiling shader [%s]:\n%s\n", label, log);
        glDeleteShader(sh);
        return 0;
    }
    return sh;
}

GLuint GlRenderer::compileProgram(const std::string &vertSrc, const std::string &fragSrc, const char *label) {
    GLuint vs = compileSingleShader(GL_VERTEX_SHADER, vertSrc, label);
    if (!vs) return 0;
    GLuint fs = compileSingleShader(GL_FRAGMENT_SHADER, fragSrc, label);
    if (!fs) {
        glDeleteShader(vs);
        return 0;
    }
    GLuint prog = glCreateProgram();
    glAttachShader(prog, vs);
    glAttachShader(prog, fs);
    glLinkProgram(prog);
    glDeleteShader(vs);
    glDeleteShader(fs);

    GLint ok = 0;
    glGetProgramiv(prog, GL_LINK_STATUS, &ok);
    if (!ok) {
        char log[2048];
        glGetProgramInfoLog(prog, sizeof(log), nullptr, log);
        std::fprintf(stderr, "ERROR linking program [%s]:\n%s\n", label, log);
        glDeleteProgram(prog);
        return 0;
    }

    GLuint uboIdx = glGetUniformBlockIndex(prog, "Cui3dUniforms");
    if (uboIdx != GL_INVALID_INDEX) {
        glUniformBlockBinding(prog, uboIdx, 0);
    }
    return prog;
}

bool GlRenderer::loadOnboardingBackdrop(const std::string &resourcesDir) {
    namespace fs = std::filesystem;
    std::vector<std::string> candidates = {
        resourcesDir + "/zeratul-onboarding-bg.jpg",
        "macos/Assets/zeratul-onboarding-bg.jpg",
        "../macos/Assets/zeratul-onboarding-bg.jpg",
    };
    std::string found;
    for (const auto &c : candidates) {
        std::error_code ec;
        if (fs::exists(c, ec)) {
            found = c;
            break;
        }
    }
    if (found.empty()) return false;

    FILE *fp = std::fopen(found.c_str(), "rb");
    if (!fp) return false;

    jpeg_decompress_struct cinfo{};
    jpeg_error_mgr jerr{};
    cinfo.err = jpeg_std_error(&jerr);
    jpeg_create_decompress(&cinfo);
    jpeg_stdio_src(&cinfo, fp);
    if (jpeg_read_header(&cinfo, TRUE) != JPEG_HEADER_OK) {
        jpeg_destroy_decompress(&cinfo);
        std::fclose(fp);
        return false;
    }
    cinfo.out_color_space = JCS_RGB;
    jpeg_start_decompress(&cinfo);

    int w = static_cast<int>(cinfo.output_width);
    int h = static_cast<int>(cinfo.output_height);
    int stride = w * 3;
    std::vector<uint8_t> rgb(static_cast<size_t>(stride * h));
    while (cinfo.output_scanline < cinfo.output_height) {
        uint8_t *rowPtr = rgb.data() + cinfo.output_scanline * stride;
        jpeg_read_scanlines(&cinfo, &rowPtr, 1);
    }
    jpeg_finish_decompress(&cinfo);
    jpeg_destroy_decompress(&cinfo);
    std::fclose(fp);

    glGenTextures(1, &onboardingBgTex_);
    glBindTexture(GL_TEXTURE_2D, onboardingBgTex_);
    glPixelStorei(GL_UNPACK_ALIGNMENT, 1);
    glTexImage2D(GL_TEXTURE_2D, 0, GL_RGB8, w, h, 0, GL_RGB, GL_UNSIGNED_BYTE, rgb.data());
    glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_MIN_FILTER, GL_LINEAR);
    glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_MAG_FILTER, GL_LINEAR);
    glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_WRAP_S, GL_CLAMP_TO_EDGE);
    glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_WRAP_T, GL_CLAMP_TO_EDGE);
    glBindTexture(GL_TEXTURE_2D, 0);
    return true;
}

bool GlRenderer::init(const std::string &resourcesDir) {
    shutdown();

    const char *rendererStr = reinterpret_cast<const char *>(glGetString(GL_RENDERER));
    const char *vendorStr = reinterpret_cast<const char *>(glGetString(GL_VENDOR));
    deviceName_ = rendererStr ? rendererStr : "OpenGL GPU";
    if (vendorStr && deviceName_.find(vendorStr) == std::string::npos) {
        deviceName_ = std::string(vendorStr) + " " + deviceName_;
    }

    namespace fs = std::filesystem;
    std::vector<std::string> shaderCandidates = {
        resourcesDir + "/PureGpuDesktopShaders.glsl",
        "linux/Shaders/PureGpuDesktopShaders.glsl",
        "../linux/Shaders/PureGpuDesktopShaders.glsl",
    };
    std::string shaderPath;
    for (const auto &c : shaderCandidates) {
        std::error_code ec;
        if (fs::exists(c, ec)) {
            shaderPath = c;
            break;
        }
    }
    if (shaderPath.empty()) {
        std::fprintf(stderr, "ERROR: PureGpuDesktopShaders.glsl not found in %s\n", resourcesDir.c_str());
        return false;
    }

    std::ifstream ifs(shaderPath);
    std::stringstream ss;
    ss << ifs.rdbuf();
    std::string allSrc = ss.str();

    resourcesDir_ = resourcesDir;
    onboardingBackdropAttempted_ = false;
    onboardingBackdropInitMs_ = 0.0;
    bgVertSrc_ = extractShaderSection(allSrc, "BG_VERT");
    std::string bgFrag = extractShaderSection(allSrc, "BG_FRAG");
    onbFragSrc_ = extractShaderSection(allSrc, "ONBOARDING_BG_FRAG");
    std::string slabVert = extractShaderSection(allSrc, "SLAB_VERT");
    std::string slabFrag = extractShaderSection(allSrc, "SLAB_FRAG");
    std::string glyphVert = extractShaderSection(allSrc, "GLYPH_VERT");
    std::string glyphFrag = extractShaderSection(allSrc, "GLYPH_FRAG");

    progBg_ = compileProgram(bgVertSrc_, bgFrag, "BG");
    progSlab_ = compileProgram(slabVert, slabFrag, "SLAB");
    progGlyph_ = compileProgram(glyphVert, glyphFrag, "GLYPH");
    if (!progBg_ || !progSlab_ || !progGlyph_) {
        return false;
    }

    glUseProgram(progGlyph_);
    glUniform1i(glGetUniformLocation(progGlyph_, "uAtlasTex"), 0);
    glUseProgram(0);

    // Uniform buffer
    glGenBuffers(1, &ubo_);
    glBindBuffer(GL_UNIFORM_BUFFER, ubo_);
    glBufferData(GL_UNIFORM_BUFFER, sizeof(Cui3dUniforms), nullptr, GL_DYNAMIC_DRAW);
    glBindBufferBase(GL_UNIFORM_BUFFER, 0, ubo_);

    // Pass 1 VAO (vertex_id only)
    glGenVertexArrays(1, &bgVao_);

    // Pass 2 instanced Slab VAO/VBO (6 x vec4 per instance)
    glGenVertexArrays(1, &slabVao_);
    glGenBuffers(1, &slabVbo_);
    glBindVertexArray(slabVao_);
    glBindBuffer(GL_ARRAY_BUFFER, slabVbo_);
    glBufferData(GL_ARRAY_BUFFER, static_cast<GLsizeiptr>(kMaxSlabs * sizeof(SlabInstance)), nullptr, GL_STREAM_DRAW);
    for (GLuint loc = 0; loc < 6; ++loc) {
        glEnableVertexAttribArray(loc);
        glVertexAttribPointer(loc, 4, GL_FLOAT, GL_FALSE, sizeof(SlabInstance), reinterpret_cast<void *>(static_cast<uintptr_t>(loc * 16)));
        glVertexAttribDivisor(loc, 1);
    }

    // Pass 3 instanced Glyph VAO/VBO (4 x vec4 per instance)
    glGenVertexArrays(1, &glyphVao_);
    glGenBuffers(1, &glyphVbo_);
    glBindVertexArray(glyphVao_);
    glBindBuffer(GL_ARRAY_BUFFER, glyphVbo_);
    glBufferData(GL_ARRAY_BUFFER, static_cast<GLsizeiptr>(kMaxGlyphs * sizeof(GlyphInstance)), nullptr, GL_STREAM_DRAW);
    for (GLuint loc = 0; loc < 4; ++loc) {
        glEnableVertexAttribArray(loc);
        glVertexAttribPointer(loc, 4, GL_FLOAT, GL_FALSE, sizeof(GlyphInstance), reinterpret_cast<void *>(static_cast<uintptr_t>(loc * 16)));
        glVertexAttribDivisor(loc, 1);
    }

    glBindVertexArray(0);
    glBindBuffer(GL_ARRAY_BUFFER, 0);

    // Instant-boot invariant (#15119): keep onboarding backdrop JPEG decode & PSO strictly lazy (0.00ms on chat boot).
    return true;
}

bool GlRenderer::ensureOnboardingBackdrop() {
    if (onboardingBgTex_ != 0 && progOnboardingBg_ != 0) return true;
    if (onboardingBackdropAttempted_) return false;
    onboardingBackdropAttempted_ = true;
    auto t0 = std::chrono::steady_clock::now();
    if (!progOnboardingBg_ && !bgVertSrc_.empty() && !onbFragSrc_.empty()) {
        progOnboardingBg_ = compileProgram(bgVertSrc_, onbFragSrc_, "ONBOARDING_BG");
        if (progOnboardingBg_) {
            glUseProgram(progOnboardingBg_);
            glUniform1i(glGetUniformLocation(progOnboardingBg_, "uBgTex"), 0);
            glUseProgram(0);
        }
    }
    bool ok = progOnboardingBg_ != 0 && loadOnboardingBackdrop(resourcesDir_);
    onboardingBackdropInitMs_ += std::chrono::duration<double, std::milli>(std::chrono::steady_clock::now() - t0).count();
    return ok;
}

void GlRenderer::shutdown() {
    if (offscreenFbo_) { glDeleteFramebuffers(1, &offscreenFbo_); offscreenFbo_ = 0; }
    if (offscreenColorTex_) { glDeleteTextures(1, &offscreenColorTex_); offscreenColorTex_ = 0; }
    offscreenW_ = 0;
    offscreenH_ = 0;
    if (onboardingBgTex_) { glDeleteTextures(1, &onboardingBgTex_); onboardingBgTex_ = 0; }
    if (glyphVbo_) { glDeleteBuffers(1, &glyphVbo_); glyphVbo_ = 0; }
    if (glyphVao_) { glDeleteVertexArrays(1, &glyphVao_); glyphVao_ = 0; }
    if (slabVbo_) { glDeleteBuffers(1, &slabVbo_); slabVbo_ = 0; }
    if (slabVao_) { glDeleteVertexArrays(1, &slabVao_); slabVao_ = 0; }
    if (bgVao_) { glDeleteVertexArrays(1, &bgVao_); bgVao_ = 0; }
    if (ubo_) { glDeleteBuffers(1, &ubo_); ubo_ = 0; }
    if (progGlyph_) { glDeleteProgram(progGlyph_); progGlyph_ = 0; }
    if (progSlab_) { glDeleteProgram(progSlab_); progSlab_ = 0; }
    if (progOnboardingBg_) { glDeleteProgram(progOnboardingBg_); progOnboardingBg_ = 0; }
    if (progBg_) { glDeleteProgram(progBg_); progBg_ = 0; }
}

void GlRenderer::renderFrame(
    const Cui3dUniforms &uniforms,
    int pixelWidth,
    int pixelHeight,
    bool useOnboardingBackdrop,
    const std::vector<SlabInstance> &slabs,
    const std::vector<GlyphInstance> &glyphs,
    uint32_t glyphAtlasTexId,
    GLuint targetFbo
) {
    glBindFramebuffer(GL_FRAMEBUFFER, targetFbo);
    glViewport(0, 0, pixelWidth, pixelHeight);
    glDisable(GL_DEPTH_TEST);
    glDisable(GL_CULL_FACE);
    glClearColor(0.0f, 0.0f, 0.0f, 1.0f);
    glClear(GL_COLOR_BUFFER_BIT);

    glBindBuffer(GL_UNIFORM_BUFFER, ubo_);
    glBufferSubData(GL_UNIFORM_BUFFER, 0, sizeof(Cui3dUniforms), &uniforms);

    // Pass 1: Background (horizon grid OR Zeratul hero backdrop)
    glDisable(GL_BLEND);
    glBindVertexArray(bgVao_);
    if (useOnboardingBackdrop && ensureOnboardingBackdrop()) {
        glUseProgram(progOnboardingBg_);
        glActiveTexture(GL_TEXTURE0);
        glBindTexture(GL_TEXTURE_2D, onboardingBgTex_);
    } else {
        glUseProgram(progBg_);
    }
    glDrawArrays(GL_TRIANGLES, 0, 3);

    // Enable standard alpha blending for Passes 2 & 3
    glEnable(GL_BLEND);
    glBlendFuncSeparate(GL_SRC_ALPHA, GL_ONE_MINUS_SRC_ALPHA, GL_ONE, GL_ONE_MINUS_SRC_ALPHA);

    // Pass 2: Instanced 3D Beveled Slabs, RingGlyphs, Icons, Waveform
    size_t slabCount = std::min(slabs.size(), kMaxSlabs);
    if (slabCount > 0) {
        glUseProgram(progSlab_);
        glBindVertexArray(slabVao_);
        glBindBuffer(GL_ARRAY_BUFFER, slabVbo_);
        glBufferSubData(GL_ARRAY_BUFFER, 0, static_cast<GLsizeiptr>(slabCount * sizeof(SlabInstance)), slabs.data());
        glDrawArraysInstanced(GL_TRIANGLES, 0, 6, static_cast<GLsizei>(slabCount));
    }

    // Pass 3: Instanced FreeType Glyph Atlas Quads
    size_t glyphCount = std::min(glyphs.size(), kMaxGlyphs);
    if (glyphCount > 0 && glyphAtlasTexId != 0) {
        glUseProgram(progGlyph_);
        glActiveTexture(GL_TEXTURE0);
        glBindTexture(GL_TEXTURE_2D, glyphAtlasTexId);
        glBindVertexArray(glyphVao_);
        glBindBuffer(GL_ARRAY_BUFFER, glyphVbo_);
        glBufferSubData(GL_ARRAY_BUFFER, 0, static_cast<GLsizeiptr>(glyphCount * sizeof(GlyphInstance)), glyphs.data());
        glDrawArraysInstanced(GL_TRIANGLES, 0, 6, static_cast<GLsizei>(glyphCount));
    }

    glBindVertexArray(0);
    glUseProgram(0);
}

bool GlRenderer::ensureOffscreenTarget(int pixelWidth, int pixelHeight) {
    if (offscreenFbo_ == 0 || offscreenW_ != pixelWidth || offscreenH_ != pixelHeight) {
        if (offscreenFbo_) glDeleteFramebuffers(1, &offscreenFbo_);
        if (offscreenColorTex_) glDeleteTextures(1, &offscreenColorTex_);
        glGenFramebuffers(1, &offscreenFbo_);
        glGenTextures(1, &offscreenColorTex_);
        glBindTexture(GL_TEXTURE_2D, offscreenColorTex_);
        glTexImage2D(GL_TEXTURE_2D, 0, GL_RGBA8, pixelWidth, pixelHeight, 0, GL_RGBA, GL_UNSIGNED_BYTE, nullptr);
        glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_MIN_FILTER, GL_LINEAR);
        glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_MAG_FILTER, GL_LINEAR);
        glBindFramebuffer(GL_FRAMEBUFFER, offscreenFbo_);
        glFramebufferTexture2D(GL_FRAMEBUFFER, GL_COLOR_ATTACHMENT0, GL_TEXTURE_2D, offscreenColorTex_, 0);
        GLenum status = glCheckFramebufferStatus(GL_FRAMEBUFFER);
        glBindFramebuffer(GL_FRAMEBUFFER, 0);
        if (status != GL_FRAMEBUFFER_COMPLETE) {
            std::fprintf(stderr, "ERROR: Offscreen FBO incomplete (0x%x)\n", status);
            return false;
        }
        offscreenW_ = pixelWidth;
        offscreenH_ = pixelHeight;
    }
    return true;
}

bool GlRenderer::renderToOffscreenNoReadback(
    const Cui3dUniforms &uniforms,
    int pixelWidth,
    int pixelHeight,
    bool useOnboardingBackdrop,
    const std::vector<SlabInstance> &slabs,
    const std::vector<GlyphInstance> &glyphs,
    uint32_t glyphAtlasTexId,
    double &outCpuMs,
    double &outGpuMs
) {
    if (!ensureOffscreenTarget(pixelWidth, pixelHeight)) return false;
    auto t0 = std::chrono::steady_clock::now();
    renderFrame(uniforms, pixelWidth, pixelHeight, useOnboardingBackdrop, slabs, glyphs, glyphAtlasTexId, offscreenFbo_);
    auto t1 = std::chrono::steady_clock::now();
    glFinish();
    auto t2 = std::chrono::steady_clock::now();
    outCpuMs = std::chrono::duration<double, std::milli>(t1 - t0).count();
    outGpuMs = std::chrono::duration<double, std::milli>(t2 - t1).count();
    return true;
}

bool GlRenderer::renderToOffscreenCapture(
    const Cui3dUniforms &uniforms,
    int pixelWidth,
    int pixelHeight,
    bool useOnboardingBackdrop,
    const std::vector<SlabInstance> &slabs,
    const std::vector<GlyphInstance> &glyphs,
    uint32_t glyphAtlasTexId,
    OffscreenCapture &outCapture
) {
    if (!ensureOffscreenTarget(pixelWidth, pixelHeight)) return false;

    renderFrame(uniforms, pixelWidth, pixelHeight, useOnboardingBackdrop, slabs, glyphs, glyphAtlasTexId, offscreenFbo_);
    glFinish();

    std::vector<uint8_t> bottomUp(static_cast<size_t>(pixelWidth * pixelHeight * 4));
    glBindFramebuffer(GL_FRAMEBUFFER, offscreenFbo_);
    glPixelStorei(GL_PACK_ALIGNMENT, 1);
    glReadPixels(0, 0, pixelWidth, pixelHeight, GL_RGBA, GL_UNSIGNED_BYTE, bottomUp.data());
    glBindFramebuffer(GL_FRAMEBUFFER, 0);

    outCapture.widthPx = pixelWidth;
    outCapture.heightPx = pixelHeight;
    outCapture.rgbaTopDown.resize(bottomUp.size());
    size_t rowBytes = static_cast<size_t>(pixelWidth * 4);
    for (int y = 0; y < pixelHeight; ++y) {
        const uint8_t *src = bottomUp.data() + static_cast<size_t>(pixelHeight - 1 - y) * rowBytes;
        uint8_t *dst = outCapture.rgbaTopDown.data() + static_cast<size_t>(y) * rowBytes;
        std::memcpy(dst, src, rowBytes);
    }
    return true;
}

bool GlRenderer::writeRgbaToPng(const OffscreenCapture &cap, const std::string &outPath) {
    if (cap.widthPx <= 0 || cap.heightPx <= 0 || cap.rgbaTopDown.empty()) return false;
    std::filesystem::path p(outPath);
    if (p.has_parent_path()) {
        std::error_code ec;
        std::filesystem::create_directories(p.parent_path(), ec);
    }

    FILE *fp = std::fopen(outPath.c_str(), "wb");
    if (!fp) return false;

    png_structp png = png_create_write_struct(PNG_LIBPNG_VER_STRING, nullptr, nullptr, nullptr);
    if (!png) { std::fclose(fp); return false; }
    png_infop info = png_create_info_struct(png);
    if (!info) { png_destroy_write_struct(&png, nullptr); std::fclose(fp); return false; }
    if (setjmp(png_jmpbuf(png))) {
        png_destroy_write_struct(&png, &info);
        std::fclose(fp);
        return false;
    }

    png_init_io(png, fp);
    png_set_IHDR(
        png, info,
        static_cast<png_uint_32>(cap.widthPx),
        static_cast<png_uint_32>(cap.heightPx),
        8, PNG_COLOR_TYPE_RGBA,
        PNG_INTERLACE_NONE, PNG_COMPRESSION_TYPE_DEFAULT, PNG_FILTER_TYPE_DEFAULT
    );
    png_write_info(png, info);

    std::vector<png_bytep> rows(static_cast<size_t>(cap.heightPx));
    size_t rowBytes = static_cast<size_t>(cap.widthPx * 4);
    for (int y = 0; y < cap.heightPx; ++y) {
        rows[static_cast<size_t>(y)] = const_cast<png_bytep>(cap.rgbaTopDown.data() + static_cast<size_t>(y) * rowBytes);
    }
    png_write_image(png, rows.data());
    png_write_end(png, nullptr);
    png_destroy_write_struct(&png, &info);
    std::fclose(fp);
    return true;
}

} // namespace psionic
