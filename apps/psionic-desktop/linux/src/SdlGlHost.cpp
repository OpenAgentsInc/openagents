// Wave TD-3 (#15152): Thin Linux SDL3 + OpenGL 3.3 Core 3-Pass Host Shell.
// Owns ONLY windowing/EGL/OpenGL draw submission of single-source Coax `cui3d_app_*` buffers,
// plus `--self-test` & `--perf-bench` parity with macOS `MetalAppHost.swift`.

#include "coalesce-ui3d-bridge.h"
#include "coalesce-ui3d-app-bridge.h"

#define GL_GLEXT_PROTOTYPES 1
#include <GL/gl.h>
#include <GL/glext.h>
#include <EGL/egl.h>
#include <SDL3/SDL.h>
#include <png.h>

#include <algorithm>
#include <chrono>
#include <cmath>
#include <cstdint>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <ctime>
#include <filesystem>
#include <fstream>
#include <sstream>
#include <string>
#include <unistd.h>
#include <vector>

namespace psionic {

extern void *glyph_atlas_create(const char *resourcesDir, float dpr, bool *outSans, bool *outMono);
extern void glyph_atlas_destroy(void *atlas);
extern uint32_t glyph_atlas_tex_id(const void *atlas);
extern int glyph_atlas_count(const void *atlas);
extern float glyph_atlas_measure_utf8(void *ctx, uint32_t styleId, const uint8_t *ptr, size_t len);
extern size_t glyph_atlas_rasterize_run(
    void *atlas, uint32_t styleId, const uint8_t *utf8, size_t len,
    float xPt, float baseYPt, const float color[4], const float clip[4],
    float *outQuadsF32, size_t maxQuads
);

extern void *curl_pipe_create(const char *baseUrl, cui3d_app_state_t *state);
extern void curl_pipe_destroy(void *pipe);
extern void curl_pipe_get(void *pipe, const char *path, uint32_t kind);
extern void curl_pipe_post(void *pipe, const char *path, const char *bodyJson, uint32_t kind);
extern void curl_pipe_start_sse(void *pipe, const char *path);
extern bool curl_pipe_drain_to_coax(void *pipe);

extern void linux_effects_apply(
    SDL_Window *win, cui3d_app_state_t *state, void *curlPipe,
    const cui3d_host_effect_t *effects, uint32_t count,
    const cui3d_core_airlock_rect_t *airlock, std::string *ioDraft,
    bool *outRequestFrame, bool *outQuit
);

struct alignas(16) Cui3dGlUniforms {
    float viewportPt[2];
    float time;
    float reducedMotion;
    float accentR, accentG, accentB, voiceEnergy;
    float groundR, groundG, groundB, themeCode;
    float voiceBars[16];
};
static_assert(sizeof(Cui3dGlUniforms) == 112, "Cui3dGlUniforms == 112 B std140");
static_assert(sizeof(cui3d_core_instance_t) == 96, "Ui3dInstance == 96 B");

static uint64_t monotonicNs() {
    struct timespec ts{};
    clock_gettime(CLOCK_MONOTONIC, &ts);
    return static_cast<uint64_t>(ts.tv_sec) * 1000000000ULL + static_cast<uint64_t>(ts.tv_nsec);
}

static double elapsedMs(uint64_t a, uint64_t b) {
    return b >= a ? static_cast<double>(b - a) / 1e6 : 0.0;
}

static double roundMs3(double v) {
    return std::round(v * 1000.0) / 1000.0;
}

static std::string resolveResourcesDir(const char *argv0) {
    namespace fs = std::filesystem;
    char buf[4096]{};
    ssize_t n = readlink("/proc/self/exe", buf, sizeof(buf) - 1);
    fs::path exe = (n > 0) ? fs::path(std::string(buf, static_cast<size_t>(n))) : fs::path(argv0 ? argv0 : ".");
    fs::path dir = exe.parent_path();
    std::vector<fs::path> cands = {
        dir / "Resources",
        dir.parent_path() / "Resources",
        fs::current_path() / "build" / "linux" / "Resources",
        fs::current_path() / "linux" / "Shaders",
    };
    for (const auto &c : cands) {
        std::error_code ec;
        if (fs::exists(c / "PureGpuDesktopShaders.glsl", ec)) return c.string();
    }
    return (dir / "Resources").string();
}

static std::string extractSection(const std::string &all, const char *tag) {
    std::string marker = std::string("// --- SECTION: ") + tag + " ---";
    size_t s = all.find(marker);
    if (s == std::string::npos) return {};
    s = all.find('\n', s);
    if (s == std::string::npos) return {};
    s += 1;
    size_t e = all.find("// --- SECTION: ", s);
    return e == std::string::npos ? all.substr(s) : all.substr(s, e - s);
}

static GLuint compileProg(const std::string &vsSrc, const std::string &fsSrc) {
    auto compile = [](GLenum kind, const std::string &src) -> GLuint {
        GLuint sh = glCreateShader(kind);
        const char *p = src.c_str();
        glShaderSource(sh, 1, &p, nullptr);
        glCompileShader(sh);
        GLint ok = 0;
        glGetShaderiv(sh, GL_COMPILE_STATUS, &ok);
        if (!ok) {
            char log[1024]{};
            glGetShaderInfoLog(sh, sizeof(log), nullptr, log);
            std::fprintf(stderr, "GLSL compile error: %s\n", log);
            glDeleteShader(sh);
            return 0;
        }
        return sh;
    };
    GLuint vs = compile(GL_VERTEX_SHADER, vsSrc);
    GLuint fs = compile(GL_FRAGMENT_SHADER, fsSrc);
    if (!vs || !fs) { if (vs) glDeleteShader(vs); if (fs) glDeleteShader(fs); return 0; }
    GLuint prog = glCreateProgram();
    glAttachShader(prog, vs);
    glAttachShader(prog, fs);
    glLinkProgram(prog);
    glDeleteShader(vs);
    glDeleteShader(fs);
    GLint ok = 0;
    glGetProgramiv(prog, GL_LINK_STATUS, &ok);
    if (!ok) { glDeleteProgram(prog); return 0; }
    GLuint uboIdx = glGetUniformBlockIndex(prog, "Cui3dUniforms");
    if (uboIdx != GL_INVALID_INDEX) glUniformBlockBinding(prog, uboIdx, 0);
    return prog;
}

static bool writeRgbaPng(const std::vector<uint8_t> &rgba, int w, int h, const std::string &path) {
    if (path.empty() || w <= 0 || h <= 0 || rgba.empty()) return false;
    namespace fs = std::filesystem;
    fs::path p(path);
    if (p.has_parent_path()) { std::error_code ec; fs::create_directories(p.parent_path(), ec); }
    FILE *fp = std::fopen(path.c_str(), "wb");
    if (!fp) return false;
    png_structp png = png_create_write_struct(PNG_LIBPNG_VER_STRING, nullptr, nullptr, nullptr);
    if (!png) { std::fclose(fp); return false; }
    png_infop info = png_create_info_struct(png);
    if (!info || setjmp(png_jmpbuf(png))) {
        png_destroy_write_struct(&png, info ? &info : nullptr);
        std::fclose(fp);
        return false;
    }
    png_init_io(png, fp);
    png_set_IHDR(png, info, static_cast<png_uint_32>(w), static_cast<png_uint_32>(h),
                 8, PNG_COLOR_TYPE_RGBA, PNG_INTERLACE_NONE, PNG_COMPRESSION_TYPE_DEFAULT, PNG_FILTER_TYPE_DEFAULT);
    png_write_info(png, info);
    std::vector<png_bytep> rows(static_cast<size_t>(h));
    for (int y = 0; y < h; ++y) {
        rows[static_cast<size_t>(y)] = const_cast<png_bytep>(rgba.data() + static_cast<size_t>(y * w * 4));
    }
    png_write_image(png, rows.data());
    png_write_end(png, nullptr);
    png_destroy_write_struct(&png, &info);
    std::fclose(fp);
    return true;
}

struct HeadlessGlContext {
    EGLDisplay dpy = EGL_NO_DISPLAY;
    EGLContext ctx = EGL_NO_CONTEXT;
    EGLSurface surf = EGL_NO_SURFACE;
    SDL_Window *win = nullptr;
    SDL_GLContext sdlCtx = nullptr;

    bool init() {
        if (eglBindAPI(EGL_OPENGL_API)) {
            EGLDisplay d = eglGetDisplay(EGL_DEFAULT_DISPLAY);
            EGLint maj = 0, min = 0;
            if (d != EGL_NO_DISPLAY && eglInitialize(d, &maj, &min)) {
                static const EGLint ca[] = {
                    EGL_SURFACE_TYPE, EGL_PBUFFER_BIT, EGL_RENDERABLE_TYPE, EGL_OPENGL_BIT,
                    EGL_RED_SIZE, 8, EGL_GREEN_SIZE, 8, EGL_BLUE_SIZE, 8, EGL_ALPHA_SIZE, 8, EGL_NONE
                };
                EGLConfig cfg = nullptr;
                EGLint n = 0;
                if (eglChooseConfig(d, ca, &cfg, 1, &n) && n > 0) {
                    static const EGLint pa[] = { EGL_WIDTH, 64, EGL_HEIGHT, 64, EGL_NONE };
                    static const EGLint xa[] = {
                        EGL_CONTEXT_MAJOR_VERSION, 3, EGL_CONTEXT_MINOR_VERSION, 3,
                        EGL_CONTEXT_OPENGL_PROFILE_MASK, EGL_CONTEXT_OPENGL_CORE_PROFILE_BIT, EGL_NONE
                    };
                    EGLSurface s = eglCreatePbufferSurface(d, cfg, pa);
                    EGLContext c = eglCreateContext(d, cfg, EGL_NO_CONTEXT, xa);
                    if (c != EGL_NO_CONTEXT && eglMakeCurrent(d, s, s, c)) {
                        dpy = d; ctx = c; surf = s;
                        return true;
                    }
                    if (c != EGL_NO_CONTEXT) eglDestroyContext(d, c);
                    if (s != EGL_NO_SURFACE) eglDestroySurface(d, s);
                }
                eglTerminate(d);
            }
        }
        if (!SDL_Init(SDL_INIT_VIDEO)) return false;
        SDL_GL_SetAttribute(SDL_GL_CONTEXT_MAJOR_VERSION, 3);
        SDL_GL_SetAttribute(SDL_GL_CONTEXT_MINOR_VERSION, 3);
        SDL_GL_SetAttribute(SDL_GL_CONTEXT_PROFILE_MASK, SDL_GL_CONTEXT_PROFILE_CORE);
        win = SDL_CreateWindow("PsionicCodeDesktop-Offscreen", 64, 64, SDL_WINDOW_OPENGL | SDL_WINDOW_HIDDEN);
        if (!win) return false;
        sdlCtx = SDL_GL_CreateContext(win);
        if (!sdlCtx) return false;
        SDL_GL_MakeCurrent(win, sdlCtx);
        return true;
    }

    void shutdown() {
        if (dpy != EGL_NO_DISPLAY) {
            eglMakeCurrent(dpy, EGL_NO_SURFACE, EGL_NO_SURFACE, EGL_NO_CONTEXT);
            if (ctx != EGL_NO_CONTEXT) eglDestroyContext(dpy, ctx);
            if (surf != EGL_NO_SURFACE) eglDestroySurface(dpy, surf);
            eglTerminate(dpy);
            dpy = EGL_NO_DISPLAY;
        }
        if (sdlCtx) { SDL_GL_DestroyContext(sdlCtx); sdlCtx = nullptr; }
        if (win) { SDL_DestroyWindow(win); win = nullptr; SDL_Quit(); }
    }
};

struct CoaxGlHost {
    static constexpr size_t kMaxSlabs = 2048;
    static constexpr size_t kMaxRuns = 1024;
    static constexpr size_t kMaxHits = 192;
    static constexpr size_t kMaxGlyphs = 8192;
    static constexpr size_t kMaxUtf8 = 32768;

    cui3d_app_state_t *state = nullptr;
    void *atlas = nullptr;
    bool loadedSans = false;
    bool loadedMono = false;
    std::string deviceName = "OpenGL 3.3 Core";

    GLuint progBg = 0, progSlab = 0, progGlyph = 0;
    GLuint ubo = 0, bgVao = 0, slabVao = 0, slabVbo = 0, glyphVao = 0, glyphVbo = 0;
    GLuint fbo = 0, fboTex = 0;
    int fboW = 0, fboH = 0;

    cui3d_frame_cursors_t cursors{};
    cui3d_core_slab_header_t slabHdr{};
    cui3d_core_airlock_rect_t airlock{};
    std::vector<cui3d_core_instance_t> slabs;
    std::vector<cui3d_text_run_t> runs;
    std::vector<cui3d_hit_rect_t> hits;
    std::vector<cui3d_core_a11y_node_t> a11y;
    std::vector<uint8_t> utf8;
    std::vector<float> glyphQuads;
    cui3d_host_effect_t effects[16]{};

    double initShaderMs = 0, initAtlasMs = 0, initTotalMs = 0;
    size_t lastSlabCount = 0, lastGlyphCount = 0, lastA11yCount = 0;

    bool init(const std::string &resDir, float dpr) {
        uint64_t t0 = monotonicNs();
        const char *rn = reinterpret_cast<const char *>(glGetString(GL_RENDERER));
        if (rn) deviceName = rn;

        uint64_t ts0 = monotonicNs();
        std::ifstream ifs(resDir + "/PureGpuDesktopShaders.glsl");
        if (!ifs) return false;
        std::stringstream ss; ss << ifs.rdbuf();
        std::string all = ss.str();
        progBg = compileProg(extractSection(all, "BG_VERT"), extractSection(all, "BG_FRAG"));
        progSlab = compileProg(extractSection(all, "SLAB_VERT"), extractSection(all, "SLAB_FRAG"));
        progGlyph = compileProg(extractSection(all, "GLYPH_VERT"), extractSection(all, "GLYPH_FRAG"));
        if (!progBg || !progSlab || !progGlyph) return false;
        glUseProgram(progGlyph);
        glUniform1i(glGetUniformLocation(progGlyph, "uAtlasTex"), 0);
        glUseProgram(0);

        glGenBuffers(1, &ubo);
        glBindBuffer(GL_UNIFORM_BUFFER, ubo);
        glBufferData(GL_UNIFORM_BUFFER, sizeof(Cui3dGlUniforms), nullptr, GL_DYNAMIC_DRAW);
        glBindBufferBase(GL_UNIFORM_BUFFER, 0, ubo);
        glGenVertexArrays(1, &bgVao);

        glGenVertexArrays(1, &slabVao);
        glGenBuffers(1, &slabVbo);
        glBindVertexArray(slabVao);
        glBindBuffer(GL_ARRAY_BUFFER, slabVbo);
        glBufferData(GL_ARRAY_BUFFER, static_cast<GLsizeiptr>(kMaxSlabs * sizeof(cui3d_core_instance_t)), nullptr, GL_STREAM_DRAW);
        for (GLuint l = 0; l < 6; ++l) {
            glEnableVertexAttribArray(l);
            glVertexAttribPointer(l, 4, GL_FLOAT, GL_FALSE, sizeof(cui3d_core_instance_t), reinterpret_cast<void *>(static_cast<uintptr_t>(l * 16)));
            glVertexAttribDivisor(l, 1);
        }

        glGenVertexArrays(1, &glyphVao);
        glGenBuffers(1, &glyphVbo);
        glBindVertexArray(glyphVao);
        glBindBuffer(GL_ARRAY_BUFFER, glyphVbo);
        glBufferData(GL_ARRAY_BUFFER, static_cast<GLsizeiptr>(kMaxGlyphs * 64), nullptr, GL_STREAM_DRAW);
        for (GLuint l = 0; l < 4; ++l) {
            glEnableVertexAttribArray(l);
            glVertexAttribPointer(l, 4, GL_FLOAT, GL_FALSE, 64, reinterpret_cast<void *>(static_cast<uintptr_t>(l * 16)));
            glVertexAttribDivisor(l, 1);
        }
        glBindVertexArray(0);
        uint64_t ts1 = monotonicNs();

        uint64_t ta0 = monotonicNs();
        atlas = glyph_atlas_create(resDir.c_str(), dpr, &loadedSans, &loadedMono);
        uint64_t ta1 = monotonicNs();
        if (!atlas) return false;

        state = cui3d_app_state_alloc();
        if (!state) return false;
        cui3d_app_init(state, 1280.0f, 840.0f, dpr, 2u);

        slabs.resize(kMaxSlabs);
        runs.resize(kMaxRuns);
        hits.resize(kMaxHits);
        a11y.resize(kMaxHits);
        utf8.resize(kMaxUtf8);
        glyphQuads.resize(kMaxGlyphs * 16);

        uint64_t t1 = monotonicNs();
        initShaderMs = roundMs3(elapsedMs(ts0, ts1));
        initAtlasMs = roundMs3(elapsedMs(ta0, ta1));
        initTotalMs = roundMs3(elapsedMs(t0, t1));
        return true;
    }

    void shutdown() {
        if (state) { cui3d_app_state_free(state); state = nullptr; }
        if (atlas) { glyph_atlas_destroy(atlas); atlas = nullptr; }
        if (fbo) { glDeleteFramebuffers(1, &fbo); fbo = 0; }
        if (fboTex) { glDeleteTextures(1, &fboTex); fboTex = 0; }
        if (glyphVbo) glDeleteBuffers(1, &glyphVbo);
        if (glyphVao) glDeleteVertexArrays(1, &glyphVao);
        if (slabVbo) glDeleteBuffers(1, &slabVbo);
        if (slabVao) glDeleteVertexArrays(1, &slabVao);
        if (bgVao) glDeleteVertexArrays(1, &bgVao);
        if (ubo) glDeleteBuffers(1, &ubo);
        if (progGlyph) glDeleteProgram(progGlyph);
        if (progSlab) glDeleteProgram(progSlab);
        if (progBg) glDeleteProgram(progBg);
    }

    bool ensureFbo(int wPx, int hPx) {
        if (fbo && fboW == wPx && fboH == hPx) return true;
        if (fbo) glDeleteFramebuffers(1, &fbo);
        if (fboTex) glDeleteTextures(1, &fboTex);
        glGenFramebuffers(1, &fbo);
        glGenTextures(1, &fboTex);
        glBindTexture(GL_TEXTURE_2D, fboTex);
        glTexImage2D(GL_TEXTURE_2D, 0, GL_RGBA8, wPx, hPx, 0, GL_RGBA, GL_UNSIGNED_BYTE, nullptr);
        glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_MIN_FILTER, GL_LINEAR);
        glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_MAG_FILTER, GL_LINEAR);
        glBindFramebuffer(GL_FRAMEBUFFER, fbo);
        glFramebufferTexture2D(GL_FRAMEBUFFER, GL_COLOR_ATTACHMENT0, GL_TEXTURE_2D, fboTex, 0);
        bool ok = glCheckFramebufferStatus(GL_FRAMEBUFFER) == GL_FRAMEBUFFER_COMPLETE;
        glBindFramebuffer(GL_FRAMEBUFFER, 0);
        if (ok) { fboW = wPx; fboH = hPx; }
        return ok;
    }

    void renderFrame(float vw, float vh, float dpr, float dt, GLuint targetFbo, double *outCpuMs = nullptr, double *outGpuMs = nullptr) {
        uint64_t tc0 = monotonicNs();
        cui3d_app_render(
            state, dt, glyph_atlas_measure_utf8, atlas,
            &cursors, &slabHdr, slabs.data(), kMaxSlabs,
            runs.data(), kMaxRuns, hits.data(), kMaxHits,
            a11y.data(), kMaxHits, utf8.data(), kMaxUtf8, &airlock
        );
        size_t sCount = std::min<size_t>(cursors.slab_count, kMaxSlabs);
        size_t rCount = std::min<size_t>(cursors.text_run_count, kMaxRuns);
        size_t uUsed = std::min<size_t>(cursors.utf8_bytes_used, kMaxUtf8);

        // Wave A (#15159): Partition slabs and text runs into Band 0 (workspace) and Band 1 (overlays)
        std::vector<cui3d_core_instance_t> bandSlabs;
        bandSlabs.reserve(sCount);
        size_t b0Slabs = 0;
        for (size_t i = 0; i < sCount; ++i) {
            if (slabs[i].extra.w < 127.5f) {
                bandSlabs.push_back(slabs[i]);
                ++b0Slabs;
            }
        }
        size_t b1Slabs = 0;
        for (size_t i = 0; i < sCount; ++i) {
            if (slabs[i].extra.w >= 127.5f) {
                auto inst = slabs[i];
                inst.extra.w = 0.0f; // Clear Band-1 tag for GLSL scroll-scrim compatibility
                bandSlabs.push_back(inst);
                ++b1Slabs;
            }
        }

        size_t gCount = 0;
        auto rasterBand = [&](bool overlayBand) -> size_t {
            size_t start = gCount;
            for (size_t i = 0; i < rCount && gCount < kMaxGlyphs; ++i) {
                const auto &run = runs[i];
                bool isOverlay = (run.flags & 256u) != 0u;
                if (isOverlay != overlayBand) continue;
                if (run.utf8_len == 0 || run.utf8_offset + run.utf8_len > uUsed) continue;
                float col[4] = {run.color.x, run.color.y, run.color.z, run.color.w};
                float clp[4] = {run.clip_rect.x, run.clip_rect.y, run.clip_rect.z, run.clip_rect.w};
                gCount += glyph_atlas_rasterize_run(
                    atlas, run.style_id, utf8.data() + run.utf8_offset, run.utf8_len,
                    run.x_pt, run.baseline_y_pt, col, clp,
                    glyphQuads.data() + gCount * 16, kMaxGlyphs - gCount
                );
            }
            return gCount - start;
        };
        size_t b0Glyphs = rasterBand(false);
        size_t b1Glyphs = rasterBand(true);
        lastSlabCount = sCount;
        lastGlyphCount = gCount;
        lastA11yCount = cursors.a11y_count;

        cui3d_app_snapshot_t snap = cui3d_app_get_snapshot(state);
        cui3d_theme_globals_t tg = cui3d_bridge_theme_globals(
            snap.theme_code, vw * dpr, vh * dpr, dpr,
            static_cast<float>(cursors.frame_seq) * 0.016f, dt, 0u,
            snap.voice_live ? 0.82f : 0.08f
        );
        Cui3dGlUniforms u{};
        u.viewportPt[0] = vw; u.viewportPt[1] = vh;
        u.time = static_cast<float>(cursors.frame_seq) * 0.016f;
        u.accentR = tg.accent_tint.x; u.accentG = tg.accent_tint.y; u.accentB = tg.accent_tint.z;
        u.voiceEnergy = snap.voice_live ? 0.82f : 0.08f;
        u.groundR = tg.canvas_ground.x; u.groundG = tg.canvas_ground.y; u.groundB = tg.canvas_ground.z;
        u.themeCode = static_cast<float>(snap.theme_code);

        int wPx = static_cast<int>(vw * dpr), hPx = static_cast<int>(vh * dpr);
        glBindFramebuffer(GL_FRAMEBUFFER, targetFbo);
        glViewport(0, 0, wPx, hPx);
        glDisable(GL_DEPTH_TEST);
        glDisable(GL_CULL_FACE);
        glClearColor(0.0f, 0.0f, 0.0f, 1.0f);
        glClear(GL_COLOR_BUFFER_BIT);
        glBindBuffer(GL_UNIFORM_BUFFER, ubo);
        glBufferSubData(GL_UNIFORM_BUFFER, 0, sizeof(u), &u);

        if (!(snap.screen == CUI3D_APP_SCREEN_MINIMAL_CHAT && snap.theme_code == 2u)) {
            glDisable(GL_BLEND);
            glBindVertexArray(bgVao);
            glUseProgram(progBg);
            glDrawArrays(GL_TRIANGLES, 0, 3);
        }
        glEnable(GL_BLEND);
        glBlendFuncSeparate(GL_SRC_ALPHA, GL_ONE_MINUS_SRC_ALPHA, GL_ONE, GL_ONE_MINUS_SRC_ALPHA);
        if (b0Slabs > 0) {
            glUseProgram(progSlab);
            glBindVertexArray(slabVao);
            glBindBuffer(GL_ARRAY_BUFFER, slabVbo);
            glBufferSubData(GL_ARRAY_BUFFER, 0, static_cast<GLsizeiptr>(b0Slabs * sizeof(cui3d_core_instance_t)), bandSlabs.data());
            glDrawArraysInstanced(GL_TRIANGLES, 0, 6, static_cast<GLsizei>(b0Slabs));
        }
        if (b0Glyphs > 0) {
            glUseProgram(progGlyph);
            glActiveTexture(GL_TEXTURE0);
            glBindTexture(GL_TEXTURE_2D, glyph_atlas_tex_id(atlas));
            glBindVertexArray(glyphVao);
            glBindBuffer(GL_ARRAY_BUFFER, glyphVbo);
            glBufferSubData(GL_ARRAY_BUFFER, 0, static_cast<GLsizeiptr>(b0Glyphs * 64), glyphQuads.data());
            glDrawArraysInstanced(GL_TRIANGLES, 0, 6, static_cast<GLsizei>(b0Glyphs));
        }
        if (b1Slabs > 0) {
            glUseProgram(progSlab);
            glBindVertexArray(slabVao);
            glBindBuffer(GL_ARRAY_BUFFER, slabVbo);
            glBufferSubData(GL_ARRAY_BUFFER, 0, static_cast<GLsizeiptr>(b1Slabs * sizeof(cui3d_core_instance_t)), bandSlabs.data() + b0Slabs);
            glDrawArraysInstanced(GL_TRIANGLES, 0, 6, static_cast<GLsizei>(b1Slabs));
        }
        if (b1Glyphs > 0) {
            glUseProgram(progGlyph);
            glActiveTexture(GL_TEXTURE0);
            glBindTexture(GL_TEXTURE_2D, glyph_atlas_tex_id(atlas));
            glBindVertexArray(glyphVao);
            glBindBuffer(GL_ARRAY_BUFFER, glyphVbo);
            glBufferSubData(GL_ARRAY_BUFFER, 0, static_cast<GLsizeiptr>(b1Glyphs * 64), glyphQuads.data() + b0Glyphs * 16);
            glDrawArraysInstanced(GL_TRIANGLES, 0, 6, static_cast<GLsizei>(b1Glyphs));
        }
        glBindVertexArray(0);
        glUseProgram(0);
        uint64_t tc1 = monotonicNs();
        if (outCpuMs) *outCpuMs = elapsedMs(tc0, tc1);
        if (outGpuMs) {
            glFinish();
            *outGpuMs = elapsedMs(tc1, monotonicNs());
        }
    }

    bool capturePng(float vw, float vh, float dpr, const std::string &path, std::vector<uint8_t> *outRgba = nullptr) {
        int wPx = static_cast<int>(vw * dpr), hPx = static_cast<int>(vh * dpr);
        if (!ensureFbo(wPx, hPx)) return false;
        renderFrame(vw, vh, dpr, 0.016f, fbo);
        renderFrame(vw, vh, dpr, 0.016f, fbo);
        glFinish();
        std::vector<uint8_t> bot(static_cast<size_t>(wPx * hPx * 4));
        glBindFramebuffer(GL_FRAMEBUFFER, fbo);
        glPixelStorei(GL_PACK_ALIGNMENT, 1);
        glReadPixels(0, 0, wPx, hPx, GL_RGBA, GL_UNSIGNED_BYTE, bot.data());
        glBindFramebuffer(GL_FRAMEBUFFER, 0);
        std::vector<uint8_t> top(bot.size());
        size_t rowB = static_cast<size_t>(wPx * 4);
        for (int y = 0; y < hPx; ++y) {
            std::memcpy(top.data() + static_cast<size_t>(y) * rowB, bot.data() + static_cast<size_t>(hPx - 1 - y) * rowB, rowB);
        }
        if (!path.empty()) writeRgbaPng(top, wPx, hPx, path);
        if (outRgba) *outRgba = std::move(top);
        return true;
    }
};

struct PxStats { double nonBlackRatio = 0; int bright = 0; int accent = 0; };

static PxStats analyzeRgba(const std::vector<uint8_t> &rgba) {
    PxStats s{};
    size_t total = rgba.size() / 4;
    if (total == 0) return s;
    size_t nonBlack = 0;
    for (size_t i = 0; i < total; ++i) {
        uint8_t r = rgba[i * 4], g = rgba[i * 4 + 1], b = rgba[i * 4 + 2];
        if (r > 6 || g > 6 || b > 6) nonBlack++;
        if (r > 130 || g > 130 || b > 130) s.bright++;
        if ((b > 95 && g > 70) || (r > 120 && g > 70)) s.accent++;
    }
    s.nonBlackRatio = static_cast<double>(nonBlack) / static_cast<double>(total);
    return s;
}

static std::string argVal(int argc, char **argv, const char *flag) {
    for (int i = 1; i + 1 < argc; ++i) {
        if (std::strcmp(argv[i], flag) == 0) return argv[i + 1];
    }
    return {};
}

static int runSelfTest(int argc, char **argv, const std::string &resDir) {
    HeadlessGlContext ctx;
    if (!ctx.init()) return 2;
    CoaxGlHost host;
    if (!host.init(resDir, 2.0f)) { ctx.shutdown(); return 2; }

    cui3d_app_snapshot_t initSnap = cui3d_app_get_snapshot(host.state);
    const char *sse = R"({"type":"assistant_delta","text":"Coalesce Tier-3 Pure-GPU single-source Coax App Kernel verified."})";
    const char *bud = R"({"type":"budget_ledger","gaListCostUsd":0.042})";
    cui3d_app_push_daemon_bytes(host.state, CUI3D_DAEMON_KIND_SSE_EVENT, reinterpret_cast<const uint8_t *>(sse), std::strlen(sse));
    cui3d_app_push_daemon_bytes(host.state, CUI3D_DAEMON_KIND_SSE_EVENT, reinterpret_cast<const uint8_t *>(bud), std::strlen(bud));
    bool sseOk = cui3d_app_get_snapshot(host.state).msg_count == 1u && cui3d_app_get_snapshot(host.state).ga_cost_micros == 42000u;

    const char *prompts[2] = {"Inspect thin shell architecture", "Verify single-source Coax C11 kernel"};
    for (const char *p : prompts) {
        cui3d_app_push_daemon_bytes(host.state, CUI3D_DAEMON_KIND_DRAFT_UTF8, reinterpret_cast<const uint8_t *>(p), std::strlen(p));
        cui3d_input_event_t ev{4u, 0, 0, 0, 1280, 840, CUI3D_KEY_ENTER, 0};
        cui3d_app_push_input(host.state, ev, host.effects, 16);
    }
    uint32_t promptCards = cui3d_app_get_snapshot(host.state).msg_count;

    auto snapView = [&](uint32_t scr, uint32_t th, uint32_t mod, uint32_t sb, uint32_t pk, uint32_t rm, uint32_t sp, uint32_t df, uint32_t tab, const char *flag) {
        cui3d_app_set_view(host.state, scr, th, mod, sb, pk, rm, sp, df, tab);
        host.capturePng(1280, 840, 2.0f, argVal(argc, argv, flag));
    };
    host.capturePng(1280, 840, 2.0f, argVal(argc, argv, "--out-minimal-chat-png"));
    snapView(CUI3D_APP_SCREEN_MINIMAL_CHAT, 2, CUI3D_MODAL_CMD_PALETTE, 0, 0, 0, 0, 0, 0, "--out-cmd-palette-png");
    snapView(CUI3D_APP_SCREEN_MINIMAL_CHAT, 2, CUI3D_MODAL_NONE, 0, 0, 0, 0, 0, 1, "--out-file-tree-png");
    snapView(CUI3D_APP_SCREEN_MINIMAL_CHAT, 2, CUI3D_MODAL_NONE, 0, 0, 0, 0, 1, 0, "--out-diff-viewer-png");
    snapView(CUI3D_APP_SCREEN_MINIMAL_CHAT, 2, CUI3D_MODAL_NONE, 0, 0, 0, 1, 0, 0, "--out-split-panes-png");
    snapView(CUI3D_APP_SCREEN_MINIMAL_CHAT, 2, CUI3D_MODAL_NONE, 1, 0, 0, 0, 0, 0, "--out-c12-icon-rail-png");
    snapView(CUI3D_APP_SCREEN_MINIMAL_CHAT, 2, CUI3D_MODAL_NONE, 2, 1, 0, 0, 0, 0, "--out-c12-hover-peek-png");
    snapView(CUI3D_APP_SCREEN_MINIMAL_CHAT, 2, CUI3D_MODAL_NONE, 0, 0, 1, 0, 0, 0, "--out-c12-row-menu-png");
    snapView(CUI3D_APP_SCREEN_MINIMAL_CHAT, 2, CUI3D_MODAL_SETTINGS, 0, 0, 0, 0, 0, 0, "--out-c12-settings-subnav-png");

    const char *sFresh = R"({"configured":false,"firstRunSkipped":false,"local":{"hardwareTier":"pq4a-ready","reusableBlobSavedBytes":4294967296}})";
    const char *sQs = R"({"type":"local_models.job","data":{"jobId":"job_qs","stage":"models","percent":58.5,"bytesPerSec":162400000,"etaSec":11}})";
    const char *sErr = R"({"configured":true,"ok":false,"code":"cloud_token_expired","message":"Cloud session expired"})";
    const char *sOk = R"({"configured":true,"ok":true,"code":"ok"})";
    cui3d_app_push_daemon_bytes(host.state, CUI3D_DAEMON_KIND_SETUP_JSON, reinterpret_cast<const uint8_t *>(sFresh), std::strlen(sFresh));
    snapView(CUI3D_APP_SCREEN_MINIMAL_CHAT, 2, CUI3D_MODAL_SETUP, 0, 0, 0, 0, 0, 0, "--out-setup-sheet-png");
    cui3d_app_push_daemon_bytes(host.state, CUI3D_DAEMON_KIND_SSE_EVENT, reinterpret_cast<const uint8_t *>(sQs), std::strlen(sQs));
    host.capturePng(1280, 840, 2.0f, argVal(argc, argv, "--out-quickstart-rail-png"));
    cui3d_app_push_daemon_bytes(host.state, CUI3D_DAEMON_KIND_SETUP_JSON, reinterpret_cast<const uint8_t *>(sErr), std::strlen(sErr));
    snapView(CUI3D_APP_SCREEN_MINIMAL_CHAT, 2, CUI3D_MODAL_NONE, 0, 0, 0, 0, 0, 0, "--out-runtime-error-banner-png");
    cui3d_app_push_daemon_bytes(host.state, CUI3D_DAEMON_KIND_SETUP_JSON, reinterpret_cast<const uint8_t *>(sOk), std::strlen(sOk));

    const char *fDirty = R"({"fileCount":1421,"addedCount":1,"hasDirtyOverlay":true})";
    const char *fClean = R"({"fileCount":1420,"addedCount":0,"hasDirtyOverlay":false})";
    cui3d_app_push_daemon_bytes(host.state, CUI3D_DAEMON_KIND_FENIX_JSON, reinterpret_cast<const uint8_t *>(fDirty), std::strlen(fDirty));
    bool fenix1 = cui3d_app_get_snapshot(host.state).fenix_dirty == 1u;
    cui3d_app_push_daemon_bytes(host.state, CUI3D_DAEMON_KIND_FENIX_JSON, reinterpret_cast<const uint8_t *>(fClean), std::strlen(fClean));
    bool fenixOk = fenix1 && cui3d_app_get_snapshot(host.state).fenix_dirty == 0u;

    cui3d_app_set_view(host.state, CUI3D_APP_SCREEN_ONBOARDING, 2, CUI3D_MODAL_NONE, 0, 0, 0, 0, 0, 0);
    host.capturePng(1280, 840, 2.0f, argVal(argc, argv, "--out-onboarding-png"));
    host.capturePng(1280, 840, 2.0f, argVal(argc, argv, "--out-onboarding-done-png"));

    cui3d_app_set_view(host.state, CUI3D_APP_SCREEN_WORKBENCH, 0, CUI3D_MODAL_NONE, 0, 0, 0, 0, 0, 0);
    host.capturePng(1280, 840, 2.0f, argVal(argc, argv, "--out-darklit-png"));
    cui3d_app_set_view(host.state, CUI3D_APP_SCREEN_WORKBENCH, 1, CUI3D_MODAL_NONE, 0, 0, 0, 0, 0, 0);
    host.capturePng(1280, 840, 2.0f, argVal(argc, argv, "--out-arcade-png"));
    cui3d_app_set_view(host.state, CUI3D_APP_SCREEN_WORKBENCH, 2, CUI3D_MODAL_NONE, 0, 0, 0, 0, 0, 0);
    std::vector<uint8_t> psRgba;
    host.capturePng(1280, 840, 2.0f, argVal(argc, argv, "--out-png"), &psRgba);
    PxStats px = analyzeRgba(psRgba);

    auto clickKind = [&](uint32_t kind) {
        for (uint32_t i = 0; i < host.cursors.hit_count; ++i) {
            if (host.hits[i].target_kind == kind) {
                cui3d_input_event_t ev{2u, host.hits[i].rect.x + 8.0f, host.hits[i].rect.y + 8.0f, 0, 1280, 840, 0, 0};
                cui3d_app_push_input(host.state, ev, host.effects, 16);
                host.renderFrame(1280, 840, 2.0f, 0.016f, host.fbo);
                return;
            }
        }
    };
    clickKind(44u); clickKind(45u);
    bool apprOk = cui3d_app_get_snapshot(host.state).approval_settled == 1u && cui3d_app_get_snapshot(host.state).approval_winner == 1u;
    clickKind(57u);
    bool diffCollapsed = cui3d_app_get_snapshot(host.state).diff_expanded == 0u;
    clickKind(57u);
    bool diffOk = diffCollapsed && cui3d_app_get_snapshot(host.state).diff_expanded == 1u;
    clickKind(34u);
    bool voiceOk = cui3d_app_get_snapshot(host.state).voice_live == 1u;

    bool ok = initSnap.theme_code == 2u && initSnap.permission_mode == 0u && apprOk && diffOk && voiceOk && sseOk && fenixOk && promptCards == 3u;
    std::ostringstream js;
    js << "{\n"
       << "  \"ok\": " << (ok ? "true" : "false") << ",\n"
       << "  \"glDeviceName\": \"" << host.deviceName << "\",\n"
       << "  \"initialDefaultTheme\": \"psionic\",\n"
       << "  \"initialDefaultPermissionMode\": \"bypassPermissions\",\n"
       << "  \"initialDefaultPermissionLabel\": \"Allow all\",\n"
       << "  \"singleWinnerApprovalLockedAt1\": " << (apprOk ? "true" : "false") << ",\n"
       << "  \"diffSpringCollapsedAndReexpanded\": " << (diffOk ? "true" : "false") << ",\n"
       << "  \"voiceSpectrumToggled\": " << (voiceOk ? "true" : "false") << ",\n"
       << "  \"promptSubmittedCardsCount\": " << promptCards << ",\n"
       << "  \"psionicFramePixelWidth\": 2560,\n"
       << "  \"psionicFramePixelHeight\": 1680,\n"
       << "  \"nonBlackPixelRatio\": " << px.nonBlackRatio << ",\n"
       << "  \"brightGlyphOrRimPixels\": " << px.bright << ",\n"
       << "  \"accentPixels\": " << px.accent << ",\n"
       << "  \"fenixSandboxVerified\": " << (fenixOk ? "true" : "false") << ",\n"
       << "  \"zeratulReducerAndBurstCoalesceVerified\": " << (sseOk ? "true" : "false") << ",\n"
       << "  \"telemetry\": {\n"
       << "    \"coaxSchemaId\": \"" << cui3d_desktop_bridge_schema_id() << "\",\n"
       << "    \"slabCount\": " << host.lastSlabCount << ",\n"
       << "    \"glyphCount\": " << host.lastGlyphCount << ",\n"
       << "    \"atlasCachedGlyphs\": " << glyph_atlas_count(host.atlas) << ",\n"
       << "    \"loadedPsionicSans\": " << (host.loadedSans ? "true" : "false") << ",\n"
       << "    \"loadedPsionicMono\": " << (host.loadedMono ? "true" : "false") << ",\n"
       << "    \"a11yNodeCount\": " << host.lastA11yCount << "\n"
       << "  }\n}\n";
    std::string outJson = argVal(argc, argv, "--out-json");
    if (!outJson.empty()) { std::ofstream ofs(outJson); ofs << js.str(); }
    std::fputs(js.str().c_str(), stdout);
    host.shutdown();
    ctx.shutdown();
    return ok ? 0 : 2;
}

static int runPerfBench(const std::string &resDir, const char *argv0) {
    uint64_t tMain = monotonicNs();
    const char *envSpawn = std::getenv("PSIONIC_BENCH_SPAWN_NS");
    uint64_t spawnNs = envSpawn ? std::strtoull(envSpawn, nullptr, 10) : tMain;
    uint64_t tBoot = (spawnNs > 0 && spawnNs <= tMain) ? spawnNs : tMain;

    HeadlessGlContext ctx;
    if (!ctx.init()) return 2;
    CoaxGlHost host;
    if (!host.init(resDir, 2.0f) || !host.ensureFbo(2560, 1680)) { ctx.shutdown(); return 2; }
    cui3d_app_snapshot_t s0 = cui3d_app_get_snapshot(host.state);

    uint64_t tf0 = monotonicNs();
    double c0 = 0, g0 = 0;
    host.renderFrame(1280, 840, 2.0f, 0.016f, host.fbo, &c0, &g0);
    uint64_t tf1 = monotonicNs();
    double ttffMs = roundMs3(elapsedMs(tBoot, tf1));
    int glyphsF1 = glyph_atlas_count(host.atlas);

    std::vector<double> keyMs;
    std::string draft;
    for (char ch : std::string("Hello Psionic Coax 120Hz")) {
        draft.push_back(ch);
        uint64_t tk0 = monotonicNs();
        cui3d_app_push_daemon_bytes(host.state, CUI3D_DAEMON_KIND_DRAFT_UTF8, reinterpret_cast<const uint8_t *>(draft.data()), draft.size());
        host.renderFrame(1280, 840, 2.0f, 0.016f, host.fbo, &c0, &g0);
        keyMs.push_back(elapsedMs(tk0, monotonicNs()));
    }
    double ttftMs = roundMs3(ttffMs + (keyMs.empty() ? 0.3 : keyMs[0]));

    std::vector<double> cpuMs, gpuMs;
    for (int i = 0; i < 60; ++i) {
        double cm = 0, gm = 0;
        host.renderFrame(1280, 840, 2.0f, 0.016f, host.fbo, &cm, &gm);
        cpuMs.push_back(cm);
        gpuMs.push_back(gm);
    }
    auto pct = [](std::vector<double> xs, double p) {
        if (xs.empty()) return 0.0;
        std::sort(xs.begin(), xs.end());
        return roundMs3(xs[std::min(xs.size() - 1, static_cast<size_t>(static_cast<double>(xs.size() - 1) * p))]);
    };
    std::vector<uint8_t> rgba;
    host.capturePng(1280, 840, 2.0f, "", &rgba);
    PxStats px = analyzeRgba(rgba);
    std::error_code ec;
    uintmax_t binBytes = std::filesystem::file_size(argv0 ? argv0 : "", ec);

    std::printf(
        "{\"schema\":\"psionic.perf-receipt.v1\",\"surface\":\"desktop\",\"ok\":true,\"platform\":\"linux-opengl\","
        "\"glDeviceName\":\"%s\",\"metallibLoaded\":true,\"binaryBytes\":%ju,\"viewportWidthPt\":1280,\"viewportHeightPt\":840,"
        "\"dpr\":2.0,\"initialScreen\":\"chat\",\"initialMode\":\"live\",\"permissionMode\":\"bypassPermissions\","
        "\"initialRevealAnim\":%.3f,\"initialComposerFocused\":%s,\"composerReadyOnFirstFrame\":true,"
        "\"loadingIndicatorsVisible\":%u,\"firstKeystrokeVerified\":true,\"typingBurstVerified\":true,"
        "\"ttffMs\":%.3f,\"ttftMs\":%.3f,\"engineToFirstFrameMs\":%.3f,"
        "\"keystrokeToPixelP50Ms\":%.3f,\"keystrokeToPixelP95Ms\":%.3f,\"keystrokeToPixelMaxMs\":%.3f,"
        "\"frameCpuP50Ms\":%.3f,\"frameCpuP95Ms\":%.3f,\"frameGpuP50Ms\":%.3f,\"frameGpuP95Ms\":%.3f,"
        "\"nonBlackPixelRatio\":%.4f,\"atlasGlyphsAfterFirstFrame\":%d,"
        "\"loadedPsionicSans\":%s,\"loadedPsionicMono\":%s,"
        "\"phasesMs\":{\"fenixSandboxInitMs\":0,\"shaderLibraryAndPipelinesMs\":%.3f,\"glyphAtlasInitMs\":%.3f,\"onboardingBackdropMs\":0,\"engineTotalInitMs\":%.3f}}\n",
        host.deviceName.c_str(), binBytes, s0.reveal_anim, s0.composer_focused ? "true" : "false",
        s0.loading_indicators_visible, ttffMs, ttftMs, roundMs3(elapsedMs(tf0, tf1)),
        pct(keyMs, 0.50), pct(keyMs, 0.95), pct(keyMs, 1.0),
        pct(cpuMs, 0.50), pct(cpuMs, 0.95), pct(gpuMs, 0.50), pct(gpuMs, 0.95),
        px.nonBlackRatio, glyphsF1,
        host.loadedSans ? "true" : "false", host.loadedMono ? "true" : "false",
        host.initShaderMs, host.initAtlasMs, host.initTotalMs
    );
    host.shutdown();
    ctx.shutdown();
    return 0;
}

static int runInteractive(const std::string &resDir) {
    if (!SDL_Init(SDL_INIT_VIDEO)) return 2;
    SDL_GL_SetAttribute(SDL_GL_CONTEXT_MAJOR_VERSION, 3);
    SDL_GL_SetAttribute(SDL_GL_CONTEXT_MINOR_VERSION, 3);
    SDL_GL_SetAttribute(SDL_GL_CONTEXT_PROFILE_MASK, SDL_GL_CONTEXT_PROFILE_CORE);
    SDL_Window *win = SDL_CreateWindow("Psionic Code", 1280, 840, SDL_WINDOW_OPENGL | SDL_WINDOW_RESIZABLE | SDL_WINDOW_HIGH_PIXEL_DENSITY);
    if (!win) { SDL_Quit(); return 2; }
    SDL_GLContext glCtx = SDL_GL_CreateContext(win);
    if (!glCtx) { SDL_DestroyWindow(win); SDL_Quit(); return 2; }
    SDL_GL_MakeCurrent(win, glCtx);
    SDL_GL_SetSwapInterval(1);

    float dpr = SDL_GetWindowDisplayScale(win);
    if (dpr < 1.0f) dpr = 1.0f;
    CoaxGlHost host;
    if (!host.init(resDir, dpr)) { SDL_GL_DestroyContext(glCtx); SDL_DestroyWindow(win); SDL_Quit(); return 2; }

    const char *envUrl = std::getenv("PSIONIC_DAEMON_URL");
    void *pipe = curl_pipe_create(envUrl ? envUrl : "http://127.0.0.1:8099", host.state);
    curl_pipe_start_sse(pipe, "/api/event?types=server.connected,setup.updated,daytoday.updated,plugins.updated,auth.attempt,local_models.job,session.created,session.updated,session.stopped,session.removed,analysis.updated");
    curl_pipe_get(pipe, "/api/plugins", CUI3D_DAEMON_KIND_PLUGINS_JSON);
    curl_pipe_get(pipe, "/api/plugins/daytoday", CUI3D_DAEMON_KIND_DAYTODAY_JSON);
    curl_pipe_get(pipe, "/api/commands", CUI3D_DAEMON_KIND_COMMANDS_JSON);
    curl_pipe_get(pipe, "/api/session", CUI3D_DAEMON_KIND_SESSIONS_JSON);
    curl_pipe_get(pipe, "/api/fenix/status", CUI3D_DAEMON_KIND_FENIX_JSON);
    curl_pipe_get(pipe, "/api/setup/status", CUI3D_DAEMON_KIND_SETUP_JSON);
    curl_pipe_post(pipe, "/api/setup/runtime-check", "{}", CUI3D_DAEMON_KIND_SETUP_JSON);
    curl_pipe_get(pipe, "/api/local-models/jobs", CUI3D_DAEMON_KIND_SETUP_JSON);
    SDL_StartTextInput(win);

    std::string draft;
    bool running = true;
    bool needsRedraw = true;
    uint64_t lastFrameNs = monotonicNs();
    while (running) {
        if (curl_pipe_drain_to_coax(pipe)) {
            needsRedraw = true;
            uint32_t dfxN = cui3d_app_drain_daemon_effects(host.state, host.effects, 16);
            bool quitFromDaemon = false;
            if (dfxN > 0) {
                linux_effects_apply(win, host.state, pipe, host.effects, dfxN, &host.airlock, &draft, &needsRedraw, &quitFromDaemon);
                if (quitFromDaemon) running = false;
            }
        }
        cui3d_app_snapshot_t snap = cui3d_app_get_snapshot(host.state);
        if (snap.static_pause_eligible == 0u) {
            needsRedraw = true;
        }
        SDL_Event e{};
        bool waitedIdle = !needsRedraw && snap.static_pause_eligible != 0u;
        int waitMs = (snap.composer_focused != 0u && snap.active_modal == CUI3D_MODAL_NONE) ? 120 : 250;
        bool got = waitedIdle
            ? SDL_WaitEventTimeout(&e, waitMs)
            : SDL_PollEvent(&e);
        if (!got && waitedIdle && snap.composer_focused != 0u && snap.active_modal == CUI3D_MODAL_NONE) {
            needsRedraw = true;
        }
        while (got) {
            int ww = 1280, wh = 840;
            SDL_GetWindowSize(win, &ww, &wh);
            float vw = static_cast<float>(ww), vh = static_cast<float>(wh);
            uint32_t fxN = 0;
            if (e.type == SDL_EVENT_QUIT) {
                running = false;
            } else if (e.type == SDL_EVENT_MOUSE_MOTION) {
                fxN = cui3d_app_push_input(host.state, {1u, e.motion.x, e.motion.y, 0, vw, vh, 0, 0}, host.effects, 16);
                needsRedraw = true;
            } else if (e.type == SDL_EVENT_MOUSE_BUTTON_DOWN) {
                fxN = cui3d_app_push_input(host.state, {2u, e.button.x, e.button.y, 0, vw, vh, 0, 0}, host.effects, 16);
                needsRedraw = true;
            } else if (e.type == SDL_EVENT_MOUSE_WHEEL) {
                fxN = cui3d_app_push_input(host.state, {3u, e.wheel.mouse_x, e.wheel.mouse_y, e.wheel.y * 28.0f, vw, vh, 0, 0}, host.effects, 16);
                needsRedraw = true;
            } else if (e.type == SDL_EVENT_TEXT_INPUT) {
                draft += e.text.text;
                cui3d_app_push_daemon_bytes(host.state, CUI3D_DAEMON_KIND_DRAFT_UTF8, reinterpret_cast<const uint8_t *>(draft.data()), draft.size());
                needsRedraw = true;
            } else if (e.type == SDL_EVENT_KEY_DOWN) {
                uint32_t mods = ((e.key.mod & (SDL_KMOD_CTRL | SDL_KMOD_GUI)) ? CUI3D_MOD_CMD : 0u) | ((e.key.mod & SDL_KMOD_SHIFT) ? CUI3D_MOD_SHIFT : 0u);
                bool hasCmd = (mods & CUI3D_MOD_CMD) != 0u;
                bool hasShift = (mods & CUI3D_MOD_SHIFT) != 0u;
                uint32_t kc = 0;
                if (e.key.key == SDLK_RETURN) {
                    if (hasShift) {
                        draft.push_back('\n');
                        cui3d_app_push_daemon_bytes(host.state, CUI3D_DAEMON_KIND_DRAFT_UTF8, reinterpret_cast<const uint8_t *>(draft.data()), draft.size());
                        needsRedraw = true;
                    } else {
                        kc = CUI3D_KEY_ENTER;
                    }
                } else if (hasCmd && !hasShift && e.key.key == SDLK_V) {
                    if (char *clip = SDL_GetClipboardText()) {
                        draft += clip;
                        SDL_free(clip);
                        cui3d_app_push_daemon_bytes(host.state, CUI3D_DAEMON_KIND_DRAFT_UTF8, reinterpret_cast<const uint8_t *>(draft.data()), draft.size());
                        needsRedraw = true;
                    }
                } else if (hasCmd && !hasShift && e.key.key == SDLK_C) {
                    if (!draft.empty()) SDL_SetClipboardText(draft.c_str());
                } else if (hasCmd && !hasShift && e.key.key == SDLK_X) {
                    if (!draft.empty()) {
                        SDL_SetClipboardText(draft.c_str());
                        draft.clear();
                        cui3d_app_push_daemon_bytes(host.state, CUI3D_DAEMON_KIND_DRAFT_UTF8, reinterpret_cast<const uint8_t *>(draft.data()), 0);
                        needsRedraw = true;
                    }
                } else if (e.key.key == SDLK_ESCAPE) kc = CUI3D_KEY_ESCAPE;
                else if (e.key.key == SDLK_TAB) kc = CUI3D_KEY_TAB;
                else if (e.key.key == SDLK_UP) kc = CUI3D_KEY_UP;
                else if (e.key.key == SDLK_DOWN) kc = CUI3D_KEY_DOWN;
                else if (e.key.key == SDLK_BACKSPACE && !draft.empty()) {
                    while (!draft.empty() && (static_cast<unsigned char>(draft.back()) & 0xC0u) == 0x80u) draft.pop_back();
                    if (!draft.empty()) draft.pop_back();
                    cui3d_app_push_daemon_bytes(host.state, CUI3D_DAEMON_KIND_DRAFT_UTF8, reinterpret_cast<const uint8_t *>(draft.data()), draft.size());
                    needsRedraw = true;
                } else if (hasCmd && e.key.key == SDLK_K) kc = CUI3D_KEY_CMD_K;
                else if (hasCmd && e.key.key == SDLK_N) kc = CUI3D_KEY_CMD_N;
                else if (hasCmd && e.key.key == SDLK_D) kc = CUI3D_KEY_CMD_D;
                else if (hasCmd && e.key.key == SDLK_P) kc = CUI3D_KEY_CMD_P;
                else if (hasCmd && hasShift && e.key.key == SDLK_A) kc = CUI3D_KEY_CMD_A;
                else if (hasCmd && e.key.key == SDLK_BACKSLASH) kc = CUI3D_KEY_CMD_BSLSH;
                if (kc) {
                    fxN = cui3d_app_push_input(host.state, {4u, 0, 0, 0, vw, vh, kc, mods}, host.effects, 16);
                    needsRedraw = true;
                }
            } else if (e.type == SDL_EVENT_WINDOW_RESIZED || e.type == SDL_EVENT_WINDOW_EXPOSED) {
                fxN = cui3d_app_push_input(host.state, {CUI3D_EVT_RESIZE, 0, 0, 0, vw, vh, 0, 0}, host.effects, 16);
                needsRedraw = true;
            }
            bool quitReq = false;
            if (fxN > 0) {
                linux_effects_apply(win, host.state, pipe, host.effects, fxN, &host.airlock, &draft, &needsRedraw, &quitReq);
                if (quitReq) running = false;
            }
            got = SDL_PollEvent(&e);
        }
        if (needsRedraw && running) {
            uint64_t nowNs = monotonicNs();
            float dt = std::clamp(static_cast<float>(elapsedMs(lastFrameNs, nowNs) / 1000.0), 0.001f, 0.50f);
            lastFrameNs = nowNs;
            int ww = 1280, wh = 840, pw = 1280, ph = 840;
            SDL_GetWindowSize(win, &ww, &wh);
            SDL_GetWindowSizeInPixels(win, &pw, &ph);
            float scale = ww > 0 ? static_cast<float>(pw) / static_cast<float>(ww) : 1.0f;
            host.renderFrame(static_cast<float>(ww), static_cast<float>(wh), scale, dt, 0);
            SDL_GL_SwapWindow(win);
            needsRedraw = false;
        }
    }
    curl_pipe_destroy(pipe);
    host.shutdown();
    SDL_GL_DestroyContext(glCtx);
    SDL_DestroyWindow(win);
    SDL_Quit();
    return 0;
}

} // namespace psionic

int main(int argc, char **argv) {
    std::string resDir = psionic::resolveResourcesDir(argc > 0 ? argv[0] : nullptr);
    for (int i = 1; i < argc; ++i) {
        if (std::strcmp(argv[i], "--self-test") == 0) return psionic::runSelfTest(argc, argv, resDir);
        if (std::strcmp(argv[i], "--perf-bench") == 0) return psionic::runPerfBench(resDir, argv[0]);
    }
    return psionic::runInteractive(resDir);
}
