#include "DesktopEngine.hpp"

#include <SDL3/SDL.h>
#include <EGL/egl.h>

#include <algorithm>
#include <chrono>
#include <cmath>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <ctime>
#include <filesystem>
#include <fstream>
#include <iostream>
#include <string>
#include <thread>
#include <unistd.h>
#include <vector>

using namespace psionic;

static std::string resolveResourcesDir(const char *argv0) {
    namespace fs = std::filesystem;
    char buf[4096];
    ssize_t len = readlink("/proc/self/exe", buf, sizeof(buf) - 1);
    fs::path exePath = (len > 0) ? fs::path(std::string(buf, static_cast<size_t>(len))) : fs::path(argv0 ? argv0 : ".");
    fs::path binDir = exePath.parent_path();

    std::vector<fs::path> candidates = {
        binDir / "Resources",
        binDir.parent_path() / "Resources",
        binDir / ".." / "Resources",
        fs::current_path() / "build" / "linux" / "Resources",
        fs::current_path() / "linux",
    };
    for (const auto &c : candidates) {
        std::error_code ec;
        if (fs::exists(c / "PureGpuDesktopShaders.glsl", ec)) {
            return c.string();
        }
    }
    return (binDir / "Resources").string();
}

// ---------------------------------------------------------------------------
// Headless OpenGL 3.3 Core Context Helper (EGL surfaceless -> SDL hidden window)
// ---------------------------------------------------------------------------

struct HeadlessGlContext {
    EGLDisplay eglDpy = EGL_NO_DISPLAY;
    EGLContext eglCtx = EGL_NO_CONTEXT;
    EGLSurface eglSurf = EGL_NO_SURFACE;
    SDL_Window *sdlWin = nullptr;
    SDL_GLContext sdlCtx = nullptr;

    bool init() {
        // 1. Try EGL headless pbuffer/surfaceless first (works over bare SSH with zero Wayland/X11!)
        if (eglBindAPI(EGL_OPENGL_API)) {
            EGLDisplay dpy = eglGetDisplay(EGL_DEFAULT_DISPLAY);
            EGLint maj = 0, min = 0;
            if (dpy != EGL_NO_DISPLAY && eglInitialize(dpy, &maj, &min)) {
                static const EGLint cfgAttrs[] = {
                    EGL_SURFACE_TYPE, EGL_PBUFFER_BIT,
                    EGL_RENDERABLE_TYPE, EGL_OPENGL_BIT,
                    EGL_RED_SIZE, 8, EGL_GREEN_SIZE, 8, EGL_BLUE_SIZE, 8, EGL_ALPHA_SIZE, 8,
                    EGL_NONE
                };
                EGLConfig cfg = nullptr;
                EGLint numCfg = 0;
                if (eglChooseConfig(dpy, cfgAttrs, &cfg, 1, &numCfg) && numCfg > 0) {
                    static const EGLint pbAttrs[] = { EGL_WIDTH, 64, EGL_HEIGHT, 64, EGL_NONE };
                    EGLSurface surf = eglCreatePbufferSurface(dpy, cfg, pbAttrs);
                    static const EGLint ctxAttrs[] = {
                        EGL_CONTEXT_MAJOR_VERSION, 3,
                        EGL_CONTEXT_MINOR_VERSION, 3,
                        EGL_CONTEXT_OPENGL_PROFILE_MASK, EGL_CONTEXT_OPENGL_CORE_PROFILE_BIT,
                        EGL_NONE
                    };
                    EGLContext ctx = eglCreateContext(dpy, cfg, EGL_NO_CONTEXT, ctxAttrs);
                    if (ctx != EGL_NO_CONTEXT && eglMakeCurrent(dpy, surf, surf, ctx)) {
                        eglDpy = dpy;
                        eglCtx = ctx;
                        eglSurf = surf;
                        return true;
                    }
                    if (ctx != EGL_NO_CONTEXT) eglDestroyContext(dpy, ctx);
                    if (surf != EGL_NO_SURFACE) eglDestroySurface(dpy, surf);
                }
                eglTerminate(dpy);
            }
        }

        // 2. Fallback: SDL3 hidden OpenGL 3.3 Core window
        if (!SDL_Init(SDL_INIT_VIDEO)) {
            std::fprintf(stderr, "ERROR: SDL_Init failed: %s\n", SDL_GetError());
            return false;
        }
        SDL_GL_SetAttribute(SDL_GL_CONTEXT_MAJOR_VERSION, 3);
        SDL_GL_SetAttribute(SDL_GL_CONTEXT_MINOR_VERSION, 3);
        SDL_GL_SetAttribute(SDL_GL_CONTEXT_PROFILE_MASK, SDL_GL_CONTEXT_PROFILE_CORE);
        sdlWin = SDL_CreateWindow("PsionicCodeDesktop-Offscreen", 64, 64, SDL_WINDOW_OPENGL | SDL_WINDOW_HIDDEN);
        if (!sdlWin) {
            std::fprintf(stderr, "ERROR: SDL_CreateWindow failed: %s\n", SDL_GetError());
            return false;
        }
        sdlCtx = SDL_GL_CreateContext(sdlWin);
        if (!sdlCtx) {
            std::fprintf(stderr, "ERROR: SDL_GL_CreateContext failed: %s\n", SDL_GetError());
            return false;
        }
        SDL_GL_MakeCurrent(sdlWin, sdlCtx);
        return true;
    }

    void shutdown() {
        if (eglDpy != EGL_NO_DISPLAY) {
            eglMakeCurrent(eglDpy, EGL_NO_SURFACE, EGL_NO_SURFACE, EGL_NO_CONTEXT);
            if (eglCtx != EGL_NO_CONTEXT) eglDestroyContext(eglDpy, eglCtx);
            if (eglSurf != EGL_NO_SURFACE) eglDestroySurface(eglDpy, eglSurf);
            eglTerminate(eglDpy);
            eglDpy = EGL_NO_DISPLAY;
        }
        if (sdlCtx) { SDL_GL_DestroyContext(sdlCtx); sdlCtx = nullptr; }
        if (sdlWin) { SDL_DestroyWindow(sdlWin); sdlWin = nullptr; SDL_Quit(); }
    }
};

static bool renderOffscreenFrames(
    DesktopEngine &engine,
    int vpW, int vpH, float dpr, int frames,
    OffscreenCapture &outCap
) {
    Cui3dUniforms u{};
    std::vector<SlabInstance> slabs;
    std::vector<GlyphInstance> glyphs;
    bool useOnbBg = false;
    for (int i = 0; i < frames; ++i) {
        engine.prepareFrame(static_cast<float>(vpW), static_cast<float>(vpH), 1.0f / 60.0f, u, slabs, glyphs, useOnbBg);
    }
    int pxW = static_cast<int>(std::round(static_cast<float>(vpW) * dpr));
    int pxH = static_cast<int>(std::round(static_cast<float>(vpH) * dpr));
    return engine.renderer().renderToOffscreenCapture(
        u, pxW, pxH, useOnbBg, slabs, glyphs, engine.atlas().textureId(), outCap
    );
}

// ---------------------------------------------------------------------------
// --self-test (Headless Pure-GPU Render + #authority Coax Interaction Check)
// ---------------------------------------------------------------------------

static int runSelfTest(int argc, char **argv, const std::string &resourcesDir) {
    std::string outPng, outDarklitPng, outArcadePng, outOnbPng, outOnbDonePng, outMinChatPng, outCmdPalPng, outFileTreePng, outDiffPng, outSplitPng, outJson;
    for (int i = 1; i < argc; ++i) {
        std::string a = argv[i];
        if (a == "--out-png" && i + 1 < argc) outPng = argv[++i];
        else if (a == "--out-darklit-png" && i + 1 < argc) outDarklitPng = argv[++i];
        else if (a == "--out-arcade-png" && i + 1 < argc) outArcadePng = argv[++i];
        else if (a == "--out-onboarding-png" && i + 1 < argc) outOnbPng = argv[++i];
        else if (a == "--out-onboarding-done-png" && i + 1 < argc) outOnbDonePng = argv[++i];
        else if (a == "--out-minimal-chat-png" && i + 1 < argc) outMinChatPng = argv[++i];
        else if (a == "--out-cmd-palette-png" && i + 1 < argc) outCmdPalPng = argv[++i];
        else if (a == "--out-file-tree-png" && i + 1 < argc) outFileTreePng = argv[++i];
        else if (a == "--out-diff-viewer-png" && i + 1 < argc) outDiffPng = argv[++i];
        else if (a == "--out-split-panes-png" && i + 1 < argc) outSplitPng = argv[++i];
        else if (a == "--out-json" && i + 1 < argc) outJson = argv[++i];
    }

    HeadlessGlContext gl;
    if (!gl.init()) return 1;

    DesktopEngine engine;
    if (!engine.init(resourcesDir, 2.0f)) {
        gl.shutdown();
        return 1;
    }

    const int vpW = 1280, vpH = 840;
    const float dpr = 2.0f;

    engine.enterWorkbench(false);
    std::string initialTheme = engine.themeName();
    std::string initialPermMode = engine.permissionModeWire();
    std::string initialPermLabel = engine.permissionModeLabel();

    // Verify single-winner #authority Coax approval lock
    engine.setApprovalAction(1); // Allow
    int64_t afterAllow = engine.approvalState();
    engine.setApprovalAction(2); // Deny must be ignored while locked!
    int64_t afterSecond = engine.approvalState();
    bool singleWinnerOk = (afterAllow == 1 && afterSecond == 1);
    engine.setApprovalAction(3); // Reset
    bool resetOk = (engine.approvalState() == 0);

    // Verify Coax diff spring collapse & re-expand
    engine.toggleDiff();
    OffscreenCapture tmpCap;
    renderOffscreenFrames(engine, vpW, vpH, dpr, 45, tmpCap);
    bool collapsedOk = (!engine.diffExpanded() && engine.diffExpandAnim() < 0.08f);
    engine.toggleDiff();
    renderOffscreenFrames(engine, vpW, vpH, dpr, 45, tmpCap);
    bool reexpandedOk = (engine.diffExpanded() && engine.diffExpandAnim() > 0.92f);

    // Verify voice spectrum toggle & prompt submission
    engine.toggleVoiceSpectrum();
    bool voiceToggled = engine.voiceSpectrumLive();
    engine.submitPrompt("Verify Linux Pure-GPU OpenGL 3-pass rendering");

    // Verify composer cursor tracking
    engine.setComposerFocused(true);
    engine.composerInsertText("Hello");
    renderOffscreenFrames(engine, vpW, vpH, dpr, 2, tmpCap);
    float caretBefore = engine.lastComposerCaretRect().x;
    engine.composerInsertText(" Linux!");
    renderOffscreenFrames(engine, vpW, vpH, dpr, 2, tmpCap);
    float caretAfter = engine.lastComposerCaretRect().x;
    bool cursorTrackingOk = (caretAfter > caretBefore + 10.0f);
    bool airlockMirrorOk = (engine.hitComposerRect().w > 100.0f);
    engine.composerClear();
    engine.setComposerFocused(false);

    // Verify Zeratul burst coalesce (#authority Coax C11)
    bool burstOk = cui3d_bridge_zeratul_should_coalesce_burst(CUI3D_ZTURN_TOOL_BURST, CUI3D_ZTOOL_GREP) &&
                   !cui3d_bridge_zeratul_should_coalesce_burst(CUI3D_ZTURN_TOOL_BURST, CUI3D_ZTOOL_EDIT) &&
                   !cui3d_bridge_zeratul_should_coalesce_burst(CUI3D_ZTURN_ASSISTANT, CUI3D_ZTOOL_GREP);

    // Render Psionic Workbench frame
    engine.setTheme(DesktopTheme::Psionic);
    OffscreenCapture psionicCap;
    if (!renderOffscreenFrames(engine, vpW, vpH, dpr, 6, psionicCap)) {
        engine.shutdown();
        gl.shutdown();
        return 1;
    }

    // Compute pixel statistics on Psionic frame
    int nonBlack = 0, brightInk = 0, accentPx = 0;
    const size_t totalPx = static_cast<size_t>(psionicCap.widthPx) * static_cast<size_t>(psionicCap.heightPx);
    for (size_t i = 0; i + 3 < psionicCap.rgbaTopDown.size(); i += 4) {
        int r = psionicCap.rgbaTopDown[i];
        int g = psionicCap.rgbaTopDown[i + 1];
        int b = psionicCap.rgbaTopDown[i + 2];
        if (r > 10 || g > 14 || b > 24) ++nonBlack;
        if (r > 180 && g > 190 && b > 200) ++brightInk;
        if (b > 140 && g > 100 && b > r + 35) ++accentPx;
    }
    double nonBlackRatio = static_cast<double>(nonBlack) / static_cast<double>(std::max<size_t>(1, totalPx));

    TelemetrySnapshot snap = engine.snapshot(vpW, vpH);

    if (!outPng.empty()) GlRenderer::writeRgbaToPng(psionicCap, outPng);
    if (!outDarklitPng.empty()) {
        engine.setTheme(DesktopTheme::Darklit);
        OffscreenCapture darkCap;
        if (renderOffscreenFrames(engine, vpW, vpH, dpr, 3, darkCap)) GlRenderer::writeRgbaToPng(darkCap, outDarklitPng);
    }
    if (!outArcadePng.empty()) {
        engine.setTheme(DesktopTheme::Arcade);
        OffscreenCapture arcCap;
        if (renderOffscreenFrames(engine, vpW, vpH, dpr, 3, arcCap)) GlRenderer::writeRgbaToPng(arcCap, outArcadePng);
    }
    engine.setTheme(DesktopTheme::Psionic);

    // Verify Onboarding checklist screen
    engine.startOnboarding(DesktopRunMode::Demo, false);
    engine.stepOnboardingPhase(); // phase 0 loading
    engine.stepOnboardingPhase(); // phase 0 done, phase 1 loading
    OffscreenCapture onbMidCap;
    renderOffscreenFrames(engine, vpW, vpH, dpr, 6, onbMidCap);
    if (!outOnbPng.empty()) GlRenderer::writeRgbaToPng(onbMidCap, outOnbPng);
    for (int k = 0; k < 6; ++k) engine.stepOnboardingPhase();
    bool onbOk = engine.onboardingAllDone() && (engine.onboardingCompletedCount() == 6);
    OffscreenCapture onbDoneCap;
    renderOffscreenFrames(engine, vpW, vpH, dpr, 8, onbDoneCap);
    if (!outOnbDonePng.empty()) GlRenderer::writeRgbaToPng(onbDoneCap, outOnbDonePng);

    // Verify Zero-Core defaults (opt-in UI plugins OFF, Bare Model Mode keeps only /plugins & /exit, toggle live)
    bool zeroCoreOk = false;
    {
        std::string tmpLedger = "/tmp/psionic-linux-selftest-ledger-" + std::to_string(::getpid()) + ".json";
        std::remove(tmpLedger.c_str());
        engine.setPluginLedgerPathOverride(tmpLedger);
        engine.enterMinimalChat(DesktopRunMode::Live, false);
        OffscreenCapture cleanCap;
        renderOffscreenFrames(engine, vpW, vpH, dpr, 4, cleanCap);
        bool defOffOk = !engine.isPluginEnabled("psionic/oa-tbench") &&
                        !engine.isPluginEnabled("psionic/oa-fenix-sandbox") &&
                        !engine.isPluginEnabled("psionic/desktop-files") &&
                        !engine.isPluginEnabled("psionic/desktop-split") &&
                        !engine.isPluginEnabled("psionic/desktop-triage") &&
                        engine.rectForHit(HitKind::MinimalSidebarTriage, 0).w == 0.0f &&
                        engine.rectForHit(HitKind::ZeronSidebarTab, 1).w == 0.0f &&
                        engine.rectForHit(HitKind::MinimalSidebarNav, 4).w > 0.0f;
        engine.togglePluginsModal();
        OffscreenCapture plugCap;
        renderOffscreenFrames(engine, vpW, vpH, dpr, 3, plugCap);
        bool modalOk = engine.isPluginsModalOpen() && engine.rectForHit(HitKind::PluginsDisableAll, 0).w > 0.0f;
        engine.disableAllPlugins();
        engine.closePluginsModal();
        engine.composerClear();
        engine.composerInsertText("/");
        bool bareOk = engine.isBareModelMode() && engine.slashFilteredCommands().size() == 2;
        engine.composerClear();
        engine.resetDefaultPlugins();
        engine.togglePlugin("psionic/oa-tbench");
        bool togOk = engine.isPluginEnabled("psionic/oa-tbench");
        zeroCoreOk = defOffOk && modalOk && bareOk && togOk;
        engine.enableAllUiPluginsForTesting();
        std::remove(tmpLedger.c_str());
    }

    // Verify Minimal Chat showcase screen & Coax C11 Collapsible Left Sidebar
    engine.enterMinimalChat(DesktopRunMode::Demo, true);
    OffscreenCapture minCap;
    renderOffscreenFrames(engine, vpW, vpH, dpr, 15, minCap);
    bool minChatOk = (minCap.widthPx == 2560 && minCap.heightPx == 1680);
    if (!outMinChatPng.empty()) GlRenderer::writeRgbaToPng(minCap, outMinChatPng);

    bool minimalSidebarOk = false;
    {
        const auto &sb = engine.sidebarState();
        bool sbOuterOk = sb.isOpen && sb.openAnim > 0.95f && sb.sidebarOuterRect.w >= 216.0f;

        bool triageOk = false;
        RectF reviewRect = engine.rectForHit(HitKind::MinimalSidebarTriage, 2);
        if (reviewRect.w > 0.0f) {
            engine.handleClick(reviewRect.x + reviewRect.w * 0.5f, reviewRect.y + reviewRect.h * 0.5f);
            OffscreenCapture tmp;
            renderOffscreenFrames(engine, vpW, vpH, dpr, 3, tmp);
            bool switchedToReview = (engine.sidebarState().triageFilter == CUI3D_DESKTOP_TRIAGE_REVIEW);
            RectF allRect = engine.rectForHit(HitKind::MinimalSidebarTriage, 0);
            if (allRect.w > 0.0f) {
                engine.handleClick(allRect.x + allRect.w * 0.5f, allRect.y + allRect.h * 0.5f);
                renderOffscreenFrames(engine, vpW, vpH, dpr, 3, tmp);
            }
            triageOk = switchedToReview && (engine.sidebarState().triageFilter == CUI3D_DESKTOP_TRIAGE_ALL);
        }

        bool repoToggleOk = false;
        uint64_t psiHash = cui3d_bridge_fnv1a_64("psionic", 7);
        RectF repoRect = engine.rectForHit(HitKind::MinimalSidebarRepoToggle, -1, psiHash);
        if (repoRect.w > 0.0f) {
            engine.handleClick(repoRect.x + repoRect.w * 0.5f, repoRect.y + repoRect.h * 0.5f);
            OffscreenCapture tmp;
            renderOffscreenFrames(engine, vpW, vpH, dpr, 30, tmp);
            auto aIt = engine.sidebarState().repoExpandAnim.find("psionic");
            bool collapsed = (engine.sidebarState().collapsedRepoIds.count("psionic") > 0) &&
                             (aIt != engine.sidebarState().repoExpandAnim.end() && aIt->second < 0.05f);
            engine.handleClick(repoRect.x + repoRect.w * 0.5f, repoRect.y + repoRect.h * 0.5f);
            renderOffscreenFrames(engine, vpW, vpH, dpr, 30, tmp);
            repoToggleOk = collapsed && (engine.sidebarState().collapsedRepoIds.count("psionic") == 0);
        }

        bool rowSelectOk = false;
        uint64_t rowHash = cui3d_bridge_fnv1a_64("mock-oa-tbench", 14);
        RectF rowRect = engine.rectForHit(HitKind::MinimalSidebarMockRow, -1, rowHash);
        if (rowRect.w > 0.0f) {
            engine.handleClick(rowRect.x + rowRect.w * 0.5f, rowRect.y + rowRect.h * 0.5f);
            rowSelectOk = (engine.sidebarState().selectedMockSessionId == "mock-oa-tbench");
        }

        bool toggleSlideOk = false;
        RectF togRect = engine.rectForHit(HitKind::MinimalSidebarToggle, 0);
        if (togRect.w > 0.0f) {
            engine.handleClick(togRect.x + togRect.w * 0.5f, togRect.y + togRect.h * 0.5f);
            OffscreenCapture tmp;
            renderOffscreenFrames(engine, vpW, vpH, dpr, 10, tmp);
            bool inRail = (engine.sidebarState().openMode == CUI3D_SIDEBAR_OPEN_RAIL);
            engine.handleClick(togRect.x + togRect.w * 0.5f, togRect.y + togRect.h * 0.5f);
            renderOffscreenFrames(engine, vpW, vpH, dpr, 35, tmp);
            bool slidClosed = !engine.sidebarState().isOpen && engine.sidebarState().openAnim < 0.05f;
            engine.handleClick(togRect.x + togRect.w * 0.5f, togRect.y + togRect.h * 0.5f);
            renderOffscreenFrames(engine, vpW, vpH, dpr, 35, tmp);
            toggleSlideOk = inRail && slidClosed && engine.sidebarState().isOpen && engine.sidebarState().openAnim > 0.95f;
        }
        minimalSidebarOk = sbOuterOk && triageOk && repoToggleOk && rowSelectOk && toggleSlideOk;
    }

    // Verify Wave C11 Coax Zeron ZGX Component Suite
    bool zeronSuiteOk = false;
    {
        engine.toggleCommandPalette();
        engine.setCommandPaletteQuery("tb");
        bool cmdRankOk = !engine.zeronSuite().cmdFiltered.empty() && engine.zeronSuite().cmdFiltered[0].label == "Terminal-Bench";
        engine.stepCommandPaletteSelection(1);
        engine.stepCommandPaletteSelection(-1);
        OffscreenCapture cmdCap;
        bool cmdRenderOk = renderOffscreenFrames(engine, vpW, vpH, dpr, 3, cmdCap);
        if (!outCmdPalPng.empty() && cmdRenderOk) GlRenderer::writeRgbaToPng(cmdCap, outCmdPalPng);
        bool cmdExecOk = engine.executeSelectedCommandPaletteItem() && !engine.zeronSuite().cmdOpen;

        engine.setSidebarTab(1);
        OffscreenCapture ftCap;
        bool ftRenderOk = renderOffscreenFrames(engine, vpW, vpH, dpr, 3, ftCap);
        if (!outFileTreePng.empty() && ftRenderOk) GlRenderer::writeRgbaToPng(ftCap, outFileTreePng);
        bool ftRollupOk = !engine.zeronSuite().ftEntries.empty() && engine.zeronSuite().ftEntries[0].rollup_status >= CUI3D_FILE_GIT_MODIFIED;

        engine.toggleZeronDiffViewer();
        OffscreenCapture diffCap;
        renderOffscreenFrames(engine, vpW, vpH, dpr, 2, diffCap);
        RectF modeRect = engine.rectForHit(HitKind::ZeronDiffModeToggle, 0);
        if (modeRect.w > 0.0f) engine.handleClick(modeRect.x + modeRect.w * 0.5f, modeRect.y + modeRect.h * 0.5f);
        bool diffOk = (engine.zeronSuite().diffMode == CUI3D_DIFF_MODE_SPLIT) && renderOffscreenFrames(engine, vpW, vpH, dpr, 2, diffCap);
        if (!outDiffPng.empty() && diffOk) GlRenderer::writeRgbaToPng(diffCap, outDiffPng);
        engine.toggleZeronDiffViewer();

        engine.setSidebarTab(0);
        engine.toggleZeronSplitPanes();
        OffscreenCapture splitCap;
        bool splitOk = renderOffscreenFrames(engine, vpW, vpH, dpr, 3, splitCap) && (engine.zeronSuite().splitPaneCount == 2);
        if (!outSplitPng.empty() && splitOk) GlRenderer::writeRgbaToPng(splitCap, outSplitPng);
        bool narrowOk = (engine.computeZeronSplitLayout({0.0f, 0.0f, 620.0f, 600.0f}) == 1u);

        engine.resetTailStream(CUI3D_TAIL_EXPANDED_WINDOW);
        for (uint32_t d = 0; d < 200; ++d) engine.appendTailDelta(16u, 1u, 28u + d * 2u);
        bool tailOk = (engine.zeronSuite().tailState.tail_fenwick_updates >= 200u && engine.zeronSuite().tailState.full_relayout_count == 0u);
        for (int t = 0; t < 33; ++t) engine.commitTailDraft(96u, 24u);
        tailOk = tailOk && (engine.zeronSuite().tailState.folded_turn_count == 1u);

        zeronSuiteOk = cmdRankOk && cmdRenderOk && cmdExecOk && ftRenderOk && ftRollupOk && diffOk && splitOk && narrowOk && tailOk;
    }

    bool allPassed =
        initialTheme == "psionic" &&
        initialPermMode == "bypassPermissions" &&
        initialPermLabel == "Allow all" &&
        snap.loadedPsionicSans &&
        snap.loadedPsionicMono &&
        singleWinnerOk && resetOk &&
        collapsedOk && reexpandedOk &&
        voiceToggled &&
        snap.cardCount == 3 &&
        snap.slabCount >= 25 &&
        snap.glyphCount >= 400 &&
        snap.fenwickTotalHeightPt > 250 &&
        snap.a11yNodeCount >= 10 &&
        nonBlackRatio > 0.20 &&
        brightInk > 3000 &&
        accentPx > 3000 &&
        airlockMirrorOk &&
        cursorTrackingOk &&
        burstOk &&
        onbOk &&
        minChatOk &&
        minimalSidebarOk &&
        zeronSuiteOk &&
        zeroCoreOk;

    char jsonBuf[4096];
    std::snprintf(
        jsonBuf, sizeof(jsonBuf),
        "{\n"
        "  \"ok\": %s,\n"
        "  \"gpuDeviceName\": \"%s\",\n"
        "  \"metalDeviceName\": \"%s\",\n"
        "  \"initialDefaultTheme\": \"%s\",\n"
        "  \"initialDefaultPermissionMode\": \"%s\",\n"
        "  \"initialDefaultPermissionLabel\": \"%s\",\n"
        "  \"singleWinnerApprovalLockedAt1\": %s,\n"
        "  \"diffSpringCollapsedAndReexpanded\": %s,\n"
        "  \"voiceSpectrumToggled\": %s,\n"
        "  \"promptSubmittedCardsCount\": %d,\n"
        "  \"psionicFramePixelWidth\": %d,\n"
        "  \"psionicFramePixelHeight\": %d,\n"
        "  \"nonBlackPixelRatio\": %.4f,\n"
        "  \"brightGlyphOrRimPixels\": %d,\n"
        "  \"accentPixels\": %d,\n"
        "  \"windowAirlockMirrorVerified\": %s,\n"
        "  \"composerCursorTrackingVerified\": %s,\n"
        "  \"zeratulReducerAndBurstCoalesceVerified\": %s,\n"
        "  \"onboardingChecklistVerified\": %s,\n"
        "  \"minimalChatShowcaseVerified\": %s,\n"
        "  \"minimalSidebarVerified\": %s,\n"
        "  \"zeronSuiteVerified\": %s,\n"
        "  \"telemetry\": {\n"
        "    \"appName\": \"%s\",\n"
        "    \"bundleIdentifier\": \"%s\",\n"
        "    \"coaxSchemaId\": \"%s\",\n"
        "    \"theme\": \"%s\",\n"
        "    \"permissionMode\": \"%s\",\n"
        "    \"permissionLabel\": \"%s\",\n"
        "    \"renderPasses\": %d,\n"
        "    \"slabCount\": %d,\n"
        "    \"glyphCount\": %d,\n"
        "    \"atlasCachedGlyphs\": %d,\n"
        "    \"loadedPsionicSans\": %s,\n"
        "    \"loadedPsionicMono\": %s,\n"
        "    \"fenwickTotalHeightPt\": %lld,\n"
        "    \"a11yNodeCount\": %d\n"
        "  }\n"
        "}\n",
        allPassed ? "true" : "false",
        jsonEscape(engine.renderer().deviceName()).c_str(),
        jsonEscape(engine.renderer().deviceName()).c_str(),
        initialTheme.c_str(),
        initialPermMode.c_str(),
        initialPermLabel.c_str(),
        (singleWinnerOk && resetOk) ? "true" : "false",
        (collapsedOk && reexpandedOk) ? "true" : "false",
        voiceToggled ? "true" : "false",
        snap.cardCount,
        psionicCap.widthPx,
        psionicCap.heightPx,
        nonBlackRatio,
        brightInk,
        accentPx,
        airlockMirrorOk ? "true" : "false",
        cursorTrackingOk ? "true" : "false",
        burstOk ? "true" : "false",
        onbOk ? "true" : "false",
        minChatOk ? "true" : "false",
        minimalSidebarOk ? "true" : "false",
        zeronSuiteOk ? "true" : "false",
        snap.appName.c_str(),
        snap.bundleIdentifier.c_str(),
        jsonEscape(snap.coaxSchemaId).c_str(),
        snap.theme.c_str(),
        snap.permissionMode.c_str(),
        snap.permissionLabel.c_str(),
        snap.renderPasses,
        snap.slabCount,
        snap.glyphCount,
        snap.atlasCachedGlyphs,
        snap.loadedPsionicSans ? "true" : "false",
        snap.loadedPsionicMono ? "true" : "false",
        static_cast<long long>(snap.fenwickTotalHeightPt),
        snap.a11yNodeCount
    );

    if (!outJson.empty()) {
        std::ofstream ofs(outJson);
        ofs << jsonBuf;
    } else {
        std::cout << jsonBuf;
    }

    engine.shutdown();
    gl.shutdown();
    return allPassed ? 0 : 2;
}

// ---------------------------------------------------------------------------
// --live-zeratul-check (Real Local CUDA / Daemon Turn + Offscreen PNG)
// ---------------------------------------------------------------------------

static int runLiveZeratulCheck(int argc, char **argv, const std::string &resourcesDir) {
    std::string outPng;
    std::string prompt = "Reply in one crisp sentence confirming you are Local Zeratul running on Linux CUDA.";
    for (int i = 1; i < argc; ++i) {
        std::string a = argv[i];
        if (a == "--out-png" && i + 1 < argc) outPng = argv[++i];
        else if (a == "--prompt" && i + 1 < argc) prompt = argv[++i];
    }

    HeadlessGlContext gl;
    if (!gl.init()) return 1;

    DesktopEngine engine;
    if (!engine.init(resourcesDir, 2.0f)) {
        gl.shutdown();
        return 1;
    }

    auto t0 = std::chrono::steady_clock::now();
    engine.enterMinimalChat(DesktopRunMode::Live, false);

    // Wait up to 8s for bootstrap to connect to daemon / :8093 CUDA
    auto bootDeadline = std::chrono::steady_clock::now() + std::chrono::seconds(8);
    while (std::chrono::steady_clock::now() < bootDeadline && engine.activeSessionId().empty()) {
        engine.pollPendingAsyncCallbacks();
        std::this_thread::sleep_for(std::chrono::milliseconds(50));
    }

    bool turnCompleted = false;
    std::string assistantText;
    if (!engine.activeSessionId().empty()) {
        engine.sendLivePrompt(prompt);
        auto turnDeadline = std::chrono::steady_clock::now() + std::chrono::seconds(45);
        while (std::chrono::steady_clock::now() < turnDeadline) {
            engine.pollPendingAsyncCallbacks();
            if (engine.zeratulTurnStatus() == "idle") {
                for (const auto &it : engine.zeratulItems()) {
                    if (it.kind == ZeratulNodeKind::Assistant && !it.text.empty()) {
                        assistantText = it.text;
                    }
                }
                if (!assistantText.empty()) {
                    turnCompleted = true;
                    break;
                }
            } else if (engine.zeratulTurnStatus() == "error") {
                break;
            }
            std::this_thread::sleep_for(std::chrono::milliseconds(60));
        }
    }

    OffscreenCapture cap;
    renderOffscreenFrames(engine, 1280, 840, 2.0f, 8, cap);
    if (!outPng.empty()) GlRenderer::writeRgbaToPng(cap, outPng);

    // Clean up temporary probe session if created on daemon
    if (!engine.activeSessionId().empty() && !engine.liveDirectFallbackUsed()) {
        engine.daemon().removeSession(engine.activeSessionId());
    }

    int elapsedMs = static_cast<int>(std::chrono::duration<double, std::milli>(std::chrono::steady_clock::now() - t0).count());
    const auto &st = engine.stackStatus();
    bool ok = turnCompleted && !assistantText.empty();

    std::printf(
        "{\n"
        "  \"ok\": %s,\n"
        "  \"gpuDeviceName\": \"%s\",\n"
        "  \"daemonConnected\": %s,\n"
        "  \"qwen4WarmOn8093\": %s,\n"
        "  \"zealotGateReadyOn8094\": %s,\n"
        "  \"dragoonReadyOn8095\": %s,\n"
        "  \"sessionId\": \"%s\",\n"
        "  \"sessionModel\": \"%s\",\n"
        "  \"directCudaFallback\": %s,\n"
        "  \"permissionMode\": \"%s\",\n"
        "  \"turnCompleted\": %s,\n"
        "  \"streamedAssistantText\": \"%s\",\n"
        "  \"elapsedMs\": %d,\n"
        "  \"renderedPngPath\": \"%s\"\n"
        "}\n",
        ok ? "true" : "false",
        jsonEscape(engine.renderer().deviceName()).c_str(),
        st.daemonConnected ? "true" : "false",
        st.qwen4WarmOn8093 ? "true" : "false",
        st.zealotGateReadyOn8094 ? "true" : "false",
        st.dragoonReadyOn8095 ? "true" : "false",
        jsonEscape(engine.activeSessionId()).c_str(),
        jsonEscape(engine.activeSessionModel()).c_str(),
        engine.liveDirectFallbackUsed() ? "true" : "false",
        engine.permissionModeWire().c_str(),
        turnCompleted ? "true" : "false",
        jsonEscape(assistantText).c_str(),
        elapsedMs,
        jsonEscape(outPng).c_str()
    );

    engine.shutdown();
    gl.shutdown();
    return ok ? 0 : 2;
}

// ---------------------------------------------------------------------------
// --perf-bench (Headless Cold-Start & Keystroke Responsiveness Benchmark, #15119)
// ---------------------------------------------------------------------------

static uint64_t psionicMonotonicBenchNs() {
    const char *clkEnv = std::getenv("PSIONIC_BENCH_CLOCK");
    clockid_t cid = (clkEnv && std::strcmp(clkEnv, "monotonic") == 0)
        ? CLOCK_MONOTONIC
        : CLOCK_MONOTONIC_RAW;
    struct timespec ts{};
    clock_gettime(cid, &ts);
    return static_cast<uint64_t>(ts.tv_sec) * 1000000000ULL + static_cast<uint64_t>(ts.tv_nsec);
}

static double psionicElapsedMs(uint64_t startNs, uint64_t endNs) {
    if (endNs <= startNs) return 0.0;
    return static_cast<double>(endNs - startNs) / 1000000.0;
}

static double roundPerfMs(double v) {
    return std::round(v * 1000.0) / 1000.0;
}

static double percentileSorted(const std::vector<double> &sorted, double p) {
    if (sorted.empty()) return 0.0;
    int idx = std::min(static_cast<int>(sorted.size()) - 1,
                       std::max(0, static_cast<int>(std::ceil(static_cast<double>(sorted.size()) * p)) - 1));
    return sorted[static_cast<size_t>(idx)];
}

static int runPerfBench(int argc, char **argv, const std::string &resourcesDir, uint64_t mainEntryNs) {
    uint64_t spawnNs = mainEntryNs;
    if (const char *rawSpawn = std::getenv("PSIONIC_BENCH_SPAWN_NS"); rawSpawn && *rawSpawn) {
        char *endPtr = nullptr;
        unsigned long long parsed = std::strtoull(rawSpawn, &endPtr, 10);
        if (endPtr != rawSpawn && parsed > 0 && parsed <= mainEntryNs) {
            spawnNs = static_cast<uint64_t>(parsed);
        }
    }

    std::string outJson;
    for (int i = 1; i < argc; ++i) {
        std::string a = argv[i];
        if (a == "--out-json" && i + 1 < argc) outJson = argv[++i];
    }

    const int vpW = 1280, vpH = 840;
    const float dpr = 2.0f;
    const int pxW = static_cast<int>(std::round(static_cast<float>(vpW) * dpr));
    const int pxH = static_cast<int>(std::round(static_cast<float>(vpH) * dpr));

    uint64_t tGlCtx0 = psionicMonotonicBenchNs();
    HeadlessGlContext gl;
    if (!gl.init()) {
        std::fprintf(stderr, "ERROR: --perf-bench failed to initialize headless OpenGL 3.3 Core context.\n");
        return 1;
    }
    uint64_t tGlCtx1 = psionicMonotonicBenchNs();

    uint64_t tEng0 = psionicMonotonicBenchNs();
    DesktopEngine engine;
    engine.setSkipDaemonAutostart(true);
    if (!engine.init(resourcesDir, dpr)) {
        std::fprintf(stderr, "ERROR: --perf-bench failed to initialize DesktopEngine.\n");
        gl.shutdown();
        return 1;
    }

    // Parse default launch config (identical to real app open with zero CLI flags!)
    uint64_t tCfg0 = psionicMonotonicBenchNs();
    char *emptyArgv[2] = {argv[0], nullptr};
    DesktopLaunchConfig launchCfg = DesktopLaunchConfig::parse(1, emptyArgv);
    engine.configureLaunch(launchCfg);
    uint64_t tCfg1 = psionicMonotonicBenchNs();

    Cui3dUniforms uniforms{};
    std::vector<SlabInstance> slabs;
    std::vector<GlyphInstance> glyphs;
    slabs.reserve(512);
    glyphs.reserve(4096);

    auto renderOneFrame = [&](float dt, double &outCpuMs, double &outGpuMs, uint64_t &outEndNs) -> bool {
        bool useOnbBg = false;
        uint64_t tPrep0 = psionicMonotonicBenchNs();
        engine.prepareFrame(static_cast<float>(vpW), static_cast<float>(vpH), dt, uniforms, slabs, glyphs, useOnbBg);
        uint64_t tPrep1 = psionicMonotonicBenchNs();
        double glSubmitMs = 0.0, glGpuMs = 0.0;
        if (!engine.renderer().renderToOffscreenNoReadback(
                uniforms, pxW, pxH, useOnbBg, slabs, glyphs, engine.atlas().textureId(), glSubmitMs, glGpuMs)) {
            return false;
        }
        outEndNs = psionicMonotonicBenchNs();
        outCpuMs = psionicElapsedMs(tPrep0, tPrep1) + glSubmitMs;
        outGpuMs = glGpuMs;
        return true;
    };

    // 1. First rendered frame (TTFF)
    double firstCpuMs = 0.0, firstGpuMs = 0.0;
    uint64_t firstEndNs = 0;
    if (!renderOneFrame(1.0f / 120.0f, firstCpuMs, firstGpuMs, firstEndNs)) {
        std::fprintf(stderr, "ERROR: --perf-bench first frame render failed.\n");
        engine.shutdown();
        gl.shutdown();
        return 1;
    }
    double ttffMs = psionicElapsedMs(spawnNs, firstEndNs);
    double engineToFirstFrameMs = psionicElapsedMs(tEng0, firstEndNs);
    int atlasGlyphsAfterFirstFrame = engine.atlas().glyphCount();

    // Inspect zero-loader truth state on Frame 1
    std::string initialScreen = "workbench";
    if (engine.activeScreen() == DesktopScreen::Onboarding) initialScreen = "onboarding";
    else if (engine.activeScreen() == DesktopScreen::MinimalChat) initialScreen = "chat";
    std::string initialMode = (launchCfg.mode == DesktopRunMode::Live) ? "live" : "demo";
    std::string initialPermissionMode = jsonEscape(engine.permissionModeWire());
    double initialRevealAnim = static_cast<double>(engine.minimalRevealAnim());
    bool composerPositioned = (engine.hitComposerRect().w > 100.0f && engine.hitComposerRect().h > 20.0f);
    bool initialComposerFocused = composerPositioned && engine.isComposerFocused();

    int loadingIndicatorsVisible = 0;
    if (engine.activeScreen() == DesktopScreen::Onboarding) loadingIndicatorsVisible += 1;
    if (engine.activeScreen() == DesktopScreen::MinimalChat && initialRevealAnim < 0.99) loadingIndicatorsVisible += 1;
    if (!initialComposerFocused) loadingIndicatorsVisible += 1;

    bool composerReadyOnFirstFrame =
        (initialScreen == "chat") &&
        (initialRevealAnim >= 0.99) &&
        initialComposerFocused &&
        (loadingIndicatorsVisible == 0);

    // 2. First keystroke acceptance & GPU pixel render (TTFT)
    float caretBeforeX = engine.lastComposerCaretRect().x;
    bool firstKeystrokeVerified = false;
    double firstKeystrokeCpuMs = 0.0;
    double firstKeystrokeGpuMs = 0.0;
    double ttftMs = -1.0;

    if (composerReadyOnFirstFrame) {
        uint64_t tKey0 = psionicMonotonicBenchNs();
        engine.composerInsertText("p");
        double kCpu = 0.0, kGpu = 0.0;
        uint64_t kEndNs = 0;
        if (renderOneFrame(1.0f / 120.0f, kCpu, kGpu, kEndNs)) {
            firstKeystrokeCpuMs = std::max(0.0, psionicElapsedMs(tKey0, kEndNs) - kGpu);
            firstKeystrokeGpuMs = kGpu;
            ttftMs = psionicElapsedMs(spawnNs, kEndNs);
            float caretAfterX = engine.lastComposerCaretRect().x;
            firstKeystrokeVerified = (engine.composerText() == "p") && (caretAfterX > caretBeforeX + 1.0f);
        }
    }

    // 3. 30-character keystroke-to-pixel burst latency
    if (engine.activeScreen() != DesktopScreen::MinimalChat) {
        engine.enterMinimalChat(DesktopRunMode::Live, false);
    }
    engine.composerClear();
    engine.setComposerFocused(true);
    {
        double c = 0.0, g = 0.0;
        uint64_t e = 0;
        renderOneFrame(1.0f / 120.0f, c, g, e);
    }

    const std::string burstPhrase = "fix the race condition in auth";
    std::vector<double> keystrokeLatenciesMs;
    keystrokeLatenciesMs.reserve(burstPhrase.size());
    float firstCaretX = -1.0f;
    float prevCaretX = -1.0f;
    bool caretMonotonicOk = true;

    for (char ch : burstPhrase) {
        uint64_t tk0 = psionicMonotonicBenchNs();
        engine.composerInsertText(std::string(1, ch));
        double kCpu = 0.0, kGpu = 0.0;
        uint64_t kEndNs = 0;
        if (!renderOneFrame(1.0f / 120.0f, kCpu, kGpu, kEndNs)) break;
        keystrokeLatenciesMs.push_back(psionicElapsedMs(tk0, kEndNs));
        float cx = engine.lastComposerCaretRect().x;
        if (firstCaretX < 0.0f) firstCaretX = cx;
        if (prevCaretX >= 0.0f && cx < prevCaretX) caretMonotonicOk = false;
        prevCaretX = cx;
    }

    bool typingBurstVerified =
        (engine.composerText() == burstPhrase) &&
        (keystrokeLatenciesMs.size() == burstPhrase.size()) &&
        caretMonotonicOk &&
        (prevCaretX > firstCaretX + 60.0f);

    // 4. 60 steady-state frames (120Hz responsiveness budget check)
    std::vector<double> steadyCpuMs;
    std::vector<double> steadyGpuMs;
    steadyCpuMs.reserve(60);
    steadyGpuMs.reserve(60);
    for (int i = 0; i < 60; ++i) {
        double c = 0.0, g = 0.0;
        uint64_t e = 0;
        if (renderOneFrame(1.0f / 120.0f, c, g, e)) {
            steadyCpuMs.push_back(c);
            steadyGpuMs.push_back(g);
        }
    }

    // 5. Capture strided pixel verification after timed loops complete
    OffscreenCapture verifyCap;
    double nonBlackRatio = 0.0;
    if (renderOffscreenFrames(engine, vpW, vpH, dpr, 1, verifyCap)) {
        size_t sampled = 0, nonBlack = 0;
        const size_t strideRow = static_cast<size_t>(verifyCap.widthPx) * 4;
        for (int py = 0; py < verifyCap.heightPx; py += 4) {
            size_t rowOff = static_cast<size_t>(py) * strideRow;
            for (int px = 0; px < verifyCap.widthPx; px += 4) {
                size_t o = rowOff + static_cast<size_t>(px) * 4;
                if (o + 2 < verifyCap.rgbaTopDown.size()) {
                    if (verifyCap.rgbaTopDown[o] > 8 || verifyCap.rgbaTopDown[o + 1] > 8 || verifyCap.rgbaTopDown[o + 2] > 8) {
                        ++nonBlack;
                    }
                    ++sampled;
                }
            }
        }
        if (sampled > 0) {
            nonBlackRatio = static_cast<double>(nonBlack) / static_cast<double>(sampled);
        }
    }

    std::sort(keystrokeLatenciesMs.begin(), keystrokeLatenciesMs.end());
    std::sort(steadyCpuMs.begin(), steadyCpuMs.end());
    std::sort(steadyGpuMs.begin(), steadyGpuMs.end());

    long long binBytes = 0;
    {
        char exeBuf[4096];
        ssize_t len = readlink("/proc/self/exe", exeBuf, sizeof(exeBuf) - 1);
        std::filesystem::path exePath = (len > 0)
            ? std::filesystem::path(std::string(exeBuf, static_cast<size_t>(len)))
            : std::filesystem::path(argv[0]);
        std::error_code ec;
        auto sz = std::filesystem::file_size(exePath, ec);
        if (!ec) binBytes = static_cast<long long>(sz);
    }

    DesktopBootPhaseTimings phases = engine.bootPhaseTimings();
    phases.dyldAndPreMainMs = roundPerfMs(psionicElapsedMs(spawnNs, mainEntryNs));
    phases.appKitBootstrapMs = roundPerfMs(psionicElapsedMs(tGlCtx0, tGlCtx1));
    phases.configureLaunchMs = roundPerfMs(psionicElapsedMs(tCfg0, tCfg1));
    phases.firstFrameCpuMs = roundPerfMs(firstCpuMs);
    phases.firstFrameGpuMs = roundPerfMs(firstGpuMs);
    phases.firstKeystrokeCpuMs = roundPerfMs(firstKeystrokeCpuMs);
    phases.firstKeystrokeGpuMs = roundPerfMs(firstKeystrokeGpuMs);

    bool shadersLoaded = engine.renderer().shadersLoaded();
    bool sansOk = engine.atlas().loadedPsionicSans();
    bool monoOk = engine.atlas().loadedPsionicMono();
    bool ok = composerReadyOnFirstFrame && (initialPermissionMode == "bypassPermissions") &&
              firstKeystrokeVerified && typingBurstVerified &&
              shadersLoaded && sansOk && monoOk && (nonBlackRatio > 0.02);
    std::string gpuName = jsonEscape(engine.renderer().deviceName());

    char jsonBuf[6144];
    std::snprintf(
        jsonBuf, sizeof(jsonBuf),
        "{\n"
        "  \"schema\": \"psionic.perf-receipt.v1\",\n"
        "  \"surface\": \"desktop\",\n"
        "  \"ok\": %s,\n"
        "  \"platform\": \"linux-opengl\",\n"
        "  \"gpuDeviceName\": \"%s\",\n"
        "  \"metalDeviceName\": \"%s\",\n"
        "  \"metallibLoaded\": %s,\n"
        "  \"shadersLoaded\": %s,\n"
        "  \"binaryBytes\": %lld,\n"
        "  \"viewportWidthPt\": %d,\n"
        "  \"viewportHeightPt\": %d,\n"
        "  \"dpr\": %.1f,\n"
        "  \"initialScreen\": \"%s\",\n"
        "  \"initialMode\": \"%s\",\n"
        "  \"permissionMode\": \"%s\",\n"
        "  \"initialRevealAnim\": %.3f,\n"
        "  \"initialComposerFocused\": %s,\n"
        "  \"composerReadyOnFirstFrame\": %s,\n"
        "  \"loadingIndicatorsVisible\": %d,\n"
        "  \"firstKeystrokeVerified\": %s,\n"
        "  \"typingBurstVerified\": %s,\n"
        "  \"ttffMs\": %.3f,\n"
        "  \"ttftMs\": %.3f,\n"
        "  \"engineToFirstFrameMs\": %.3f,\n"
        "  \"keystrokeToPixelP50Ms\": %.3f,\n"
        "  \"keystrokeToPixelP95Ms\": %.3f,\n"
        "  \"keystrokeToPixelMaxMs\": %.3f,\n"
        "  \"frameCpuP50Ms\": %.3f,\n"
        "  \"frameCpuP95Ms\": %.3f,\n"
        "  \"frameGpuP50Ms\": %.3f,\n"
        "  \"frameGpuP95Ms\": %.3f,\n"
        "  \"nonBlackPixelRatio\": %.3f,\n"
        "  \"atlasGlyphsAfterFirstFrame\": %d,\n"
        "  \"loadedPsionicSans\": %s,\n"
        "  \"loadedPsionicMono\": %s,\n"
        "  \"phasesMs\": {\n"
        "    \"dyldAndPreMainMs\": %.3f,\n"
        "    \"appKitBootstrapMs\": %.3f,\n"
        "    \"fenixSandboxInitMs\": %.3f,\n"
        "    \"metalDeviceAndQueueMs\": %.3f,\n"
        "    \"shaderLibraryAndPipelinesMs\": %.3f,\n"
        "    \"glyphAtlasInitMs\": %.3f,\n"
        "    \"onboardingBackdropMs\": %.3f,\n"
        "    \"seedInitialStreamMs\": %.3f,\n"
        "    \"jarvisBootstrapMs\": %.3f,\n"
        "    \"engineTotalInitMs\": %.3f,\n"
        "    \"configureLaunchMs\": %.3f,\n"
        "    \"viewAndAirlockInitMs\": %.3f,\n"
        "    \"firstFrameCpuMs\": %.3f,\n"
        "    \"firstFrameGpuMs\": %.3f,\n"
        "    \"firstKeystrokeCpuMs\": %.3f,\n"
        "    \"firstKeystrokeGpuMs\": %.3f\n"
        "  }\n"
        "}\n",
        ok ? "true" : "false",
        gpuName.c_str(),
        gpuName.c_str(),
        shadersLoaded ? "true" : "false",
        shadersLoaded ? "true" : "false",
        binBytes,
        vpW,
        vpH,
        static_cast<double>(dpr),
        initialScreen.c_str(),
        initialMode.c_str(),
        initialPermissionMode.c_str(),
        roundPerfMs(initialRevealAnim),
        initialComposerFocused ? "true" : "false",
        composerReadyOnFirstFrame ? "true" : "false",
        loadingIndicatorsVisible,
        firstKeystrokeVerified ? "true" : "false",
        typingBurstVerified ? "true" : "false",
        roundPerfMs(ttffMs),
        ttftMs >= 0.0 ? roundPerfMs(ttftMs) : -1.0,
        roundPerfMs(engineToFirstFrameMs),
        roundPerfMs(percentileSorted(keystrokeLatenciesMs, 0.50)),
        roundPerfMs(percentileSorted(keystrokeLatenciesMs, 0.95)),
        roundPerfMs(keystrokeLatenciesMs.empty() ? 0.0 : keystrokeLatenciesMs.back()),
        roundPerfMs(percentileSorted(steadyCpuMs, 0.50)),
        roundPerfMs(percentileSorted(steadyCpuMs, 0.95)),
        roundPerfMs(percentileSorted(steadyGpuMs, 0.50)),
        roundPerfMs(percentileSorted(steadyGpuMs, 0.95)),
        roundPerfMs(nonBlackRatio),
        atlasGlyphsAfterFirstFrame,
        sansOk ? "true" : "false",
        monoOk ? "true" : "false",
        phases.dyldAndPreMainMs,
        phases.appKitBootstrapMs,
        roundPerfMs(phases.fenixSandboxInitMs),
        roundPerfMs(phases.metalDeviceAndQueueMs),
        roundPerfMs(phases.shaderLibraryAndPipelinesMs),
        roundPerfMs(phases.glyphAtlasInitMs),
        roundPerfMs(phases.onboardingBackdropMs),
        roundPerfMs(phases.seedInitialStreamMs),
        roundPerfMs(phases.jarvisBootstrapMs),
        roundPerfMs(phases.engineTotalInitMs),
        phases.configureLaunchMs,
        roundPerfMs(phases.viewAndAirlockInitMs),
        phases.firstFrameCpuMs,
        phases.firstFrameGpuMs,
        phases.firstKeystrokeCpuMs,
        phases.firstKeystrokeGpuMs
    );

    if (!outJson.empty()) {
        std::filesystem::path p(outJson);
        if (p.has_parent_path()) {
            std::error_code ec;
            std::filesystem::create_directories(p.parent_path(), ec);
        }
        std::ofstream ofs(outJson);
        ofs << jsonBuf;
    }
    std::cout << jsonBuf;

    engine.shutdown();
    gl.shutdown();
    return ok ? 0 : 2;
}

// ---------------------------------------------------------------------------
// Interactive Native SDL3 Wayland/X11 Pure-GPU Window Loop
// ---------------------------------------------------------------------------

int main(int argc, char **argv) {
    const uint64_t mainEntryNs = psionicMonotonicBenchNs();
    std::string resourcesDir = resolveResourcesDir(argc > 0 ? argv[0] : ".");

    for (int i = 1; i < argc; ++i) {
        if (std::strcmp(argv[i], "--perf-bench") == 0) {
            return runPerfBench(argc, argv, resourcesDir, mainEntryNs);
        }
        if (std::strcmp(argv[i], "--self-test") == 0) {
            return runSelfTest(argc, argv, resourcesDir);
        }
        if (std::strcmp(argv[i], "--live-zeratul-check") == 0) {
            return runLiveZeratulCheck(argc, argv, resourcesDir);
        }
    }

    if (!SDL_Init(SDL_INIT_VIDEO)) {
        std::fprintf(stderr, "ERROR: SDL_Init(SDL_INIT_VIDEO) failed: %s\n", SDL_GetError());
        return 1;
    }

    SDL_GL_SetAttribute(SDL_GL_CONTEXT_MAJOR_VERSION, 3);
    SDL_GL_SetAttribute(SDL_GL_CONTEXT_MINOR_VERSION, 3);
    SDL_GL_SetAttribute(SDL_GL_CONTEXT_PROFILE_MASK, SDL_GL_CONTEXT_PROFILE_CORE);
    SDL_GL_SetAttribute(SDL_GL_DOUBLEBUFFER, 1);

    SDL_Window *window = SDL_CreateWindow(
        "Psionic Code",
        1280,
        840,
        SDL_WINDOW_OPENGL | SDL_WINDOW_RESIZABLE | SDL_WINDOW_HIGH_PIXEL_DENSITY
    );
    if (!window) {
        std::fprintf(stderr, "ERROR: SDL_CreateWindow failed: %s\n", SDL_GetError());
        SDL_Quit();
        return 1;
    }

    SDL_GLContext glCtx = SDL_GL_CreateContext(window);
    if (!glCtx) {
        std::fprintf(stderr, "ERROR: SDL_GL_CreateContext failed: %s\n", SDL_GetError());
        SDL_DestroyWindow(window);
        SDL_Quit();
        return 1;
    }
    SDL_GL_MakeCurrent(window, glCtx);
    SDL_GL_SetSwapInterval(1);

    float dpr = SDL_GetWindowDisplayScale(window);
    if (dpr < 1.0f) dpr = 1.0f;

    DesktopEngine engine;
    if (!engine.init(resourcesDir, dpr)) {
        std::fprintf(stderr, "ERROR: DesktopEngine::init failed\n");
        SDL_GL_DestroyContext(glCtx);
        SDL_DestroyWindow(window);
        SDL_Quit();
        return 1;
    }

    DesktopLaunchConfig cfg = DesktopLaunchConfig::parse(argc, argv);
    engine.configureLaunch(cfg);
    SDL_StartTextInput(window);

    SDL_Cursor *curArrow = SDL_CreateSystemCursor(SDL_SYSTEM_CURSOR_DEFAULT);
    SDL_Cursor *curHand  = SDL_CreateSystemCursor(SDL_SYSTEM_CURSOR_POINTER);
    SDL_Cursor *curBeam  = SDL_CreateSystemCursor(SDL_SYSTEM_CURSOR_TEXT);

    auto lastTime = std::chrono::steady_clock::now();
    bool running = true;
    Cui3dUniforms uniforms{};
    std::vector<SlabInstance> slabs;
    std::vector<GlyphInstance> glyphs;
    bool useOnbBg = false;

    while (running) {
        SDL_Event ev;
        while (SDL_PollEvent(&ev)) {
            switch (ev.type) {
                case SDL_EVENT_QUIT:
                    running = false;
                    break;
                case SDL_EVENT_WINDOW_FOCUS_GAINED:
                    engine.setWindowActive(true);
                    break;
                case SDL_EVENT_WINDOW_FOCUS_LOST:
                    engine.setWindowActive(false);
                    break;
                case SDL_EVENT_MOUSE_MOTION: {
                    int winW = 1280, winH = 840;
                    SDL_GetWindowSize(window, &winW, &winH);
                    engine.handleHover(ev.motion.x, ev.motion.y, static_cast<float>(winW));
                    HitEntry h = engine.hitTest(ev.motion.x, ev.motion.y);
                    if (h.kind == HitKind::ComposerInput && curBeam) SDL_SetCursor(curBeam);
                    else if (h.kind != HitKind::None && curHand) SDL_SetCursor(curHand);
                    else if (curArrow) SDL_SetCursor(curArrow);
                    break;
                }
                case SDL_EVENT_MOUSE_BUTTON_DOWN:
                    if (ev.button.button == SDL_BUTTON_LEFT) {
                        engine.handleClick(ev.button.x, ev.button.y, [](const std::string &txt) {
                            SDL_SetClipboardText(txt.c_str());
                        });
                    }
                    break;
                case SDL_EVENT_MOUSE_BUTTON_UP:
                    if (ev.button.button == SDL_BUTTON_LEFT) {
                        engine.handleMouseUp();
                    }
                    break;
                case SDL_EVENT_MOUSE_WHEEL: {
                    float mx = 0, my = 0;
                    SDL_GetMouseState(&mx, &my);
                    int winW = 1280, winH = 840;
                    SDL_GetWindowSize(window, &winW, &winH);
                    engine.handleScroll(ev.wheel.y, mx, my, static_cast<float>(winW));
                    break;
                }
                case SDL_EVENT_TEXT_INPUT:
                    if (engine.activeScreen() != DesktopScreen::Onboarding) {
                        if (engine.isCommandPaletteOpen()) {
                            engine.setCommandPaletteQuery(engine.commandPaletteQuery() + std::string(ev.text.text));
                        } else {
                            engine.setComposerFocused(true);
                            engine.composerInsertText(ev.text.text);
                        }
                    }
                    break;
                case SDL_EVENT_KEY_DOWN: {
                    SDL_Keymod mod = ev.key.mod;
                    bool ctrl = (mod & (SDL_KMOD_CTRL | SDL_KMOD_GUI)) != 0;
                    bool shift = (mod & SDL_KMOD_SHIFT) != 0;
                    SDL_Keycode key = ev.key.key;

                    if (ctrl && key == SDLK_Q) {
                        running = false;
                    } else if (ctrl && shift && key == SDLK_P) {
                        engine.togglePluginsModal();
                    } else if (engine.isPluginsModalOpen()) {
                        if (key == SDLK_ESCAPE) {
                            engine.closePluginsModal();
                        }
                    } else if (ctrl && key == SDLK_K) {
                        engine.toggleCommandPalette();
                    } else if (engine.isCommandPaletteOpen()) {
                        if (key == SDLK_ESCAPE) {
                            engine.toggleCommandPalette();
                        } else if (key == SDLK_DOWN) {
                            engine.stepCommandPaletteSelection(1);
                        } else if (key == SDLK_UP) {
                            engine.stepCommandPaletteSelection(-1);
                        } else if (key == SDLK_RETURN || key == SDLK_KP_ENTER) {
                            engine.executeSelectedCommandPaletteItem();
                        } else if (key == SDLK_BACKSPACE) {
                            std::string q = engine.commandPaletteQuery();
                            if (!q.empty()) {
                                q.pop_back();
                                engine.setCommandPaletteQuery(q);
                            }
                        }
                    } else if (engine.isSlashMenuOpen() && (key == SDLK_DOWN || key == SDLK_UP || key == SDLK_TAB || key == SDLK_RETURN || key == SDLK_KP_ENTER || key == SDLK_ESCAPE)) {
                        if (key == SDLK_DOWN) {
                            engine.stepSlashMenuSelection(1);
                        } else if (key == SDLK_UP) {
                            engine.stepSlashMenuSelection(-1);
                        } else if (key == SDLK_ESCAPE) {
                            engine.dismissSlashMenu();
                        } else if (key == SDLK_TAB) {
                            engine.applySlashCommandSelection(-1, true);
                        } else {
                            engine.applySlashCommandSelection(-1, false);
                        }
                    } else if (key == SDLK_ESCAPE) {
                        if (engine.zeratulTurnStatus() == "running") engine.abortLiveTurn();
                        else engine.setComposerFocused(false);
                    } else if (key == SDLK_RETURN || key == SDLK_KP_ENTER) {
                        if (engine.activeScreen() == DesktopScreen::Onboarding) {
                            engine.stepOnboardingPhase();
                        } else {
                            engine.submitCurrentComposer();
                        }
                    } else if (key == SDLK_TAB) {
                        engine.composerAcceptSuggestion();
                    } else if (key == SDLK_BACKSPACE) {
                        engine.composerBackspace();
                    } else if (key == SDLK_DELETE) {
                        engine.composerDeleteForward();
                    } else if (key == SDLK_LEFT) {
                        engine.composerMoveCursor(-1, shift, ctrl);
                    } else if (key == SDLK_RIGHT) {
                        engine.composerMoveCursor(1, shift, ctrl);
                    } else if (key == SDLK_HOME) {
                        engine.composerMoveCursor(-1, shift, true);
                    } else if (key == SDLK_END) {
                        engine.composerMoveCursor(1, shift, true);
                    } else if (ctrl && key == SDLK_A) {
                        engine.composerSelectAll();
                    } else if (ctrl && key == SDLK_C) {
                        std::string sel = engine.composerSelectedText();
                        if (!sel.empty()) SDL_SetClipboardText(sel.c_str());
                    } else if (ctrl && key == SDLK_V) {
                        if (char *clip = SDL_GetClipboardText()) {
                            engine.setComposerFocused(true);
                            engine.composerInsertText(clip);
                            SDL_free(clip);
                        }
                    } else if (ctrl && key == SDLK_N) {
                        engine.startFreshLiveSession();
                    } else if (ctrl && shift && key == SDLK_D) {
                        engine.toggleZeronDiffViewer();
                    } else if (ctrl && key == SDLK_D) {
                        engine.toggleZeronSplitPanes();
                    } else if (ctrl && shift && key == SDLK_E) {
                        engine.setSidebarTab(engine.sidebarState().activeTab == 1 ? 0 : 1);
                    } else if (ctrl && key == SDLK_1) {
                        engine.setTheme(DesktopTheme::Psionic);
                    } else if (ctrl && key == SDLK_2) {
                        engine.setTheme(DesktopTheme::Darklit);
                    } else if (ctrl && key == SDLK_3) {
                        engine.setTheme(DesktopTheme::Arcade);
                    } else if (ctrl && key == SDLK_BACKSLASH) {
                        engine.cycleSidebarOpenMode();
                    } else if (ctrl && key == SDLK_COMMA) {
                        engine.toggleSettingsSubnav();
                    } else if (ctrl && key == SDLK_LEFTBRACKET) {
                        engine.navigateSessionHistoryBack();
                    } else if (ctrl && key == SDLK_RIGHTBRACKET) {
                        engine.navigateSessionHistoryForward();
                    }
                    break;
                }
                default: break;
            }
        }

        auto now = std::chrono::steady_clock::now();
        float dt = std::chrono::duration<float>(now - lastTime).count();
        lastTime = now;

        int winW = 1280, winH = 840, pxW = 1280, pxH = 840;
        SDL_GetWindowSize(window, &winW, &winH);
        SDL_GetWindowSizeInPixels(window, &pxW, &pxH);

        engine.prepareFrame(static_cast<float>(winW), static_cast<float>(winH), dt, uniforms, slabs, glyphs, useOnbBg);
        engine.renderer().renderFrame(uniforms, pxW, pxH, useOnbBg, slabs, glyphs, engine.atlas().textureId(), 0);
        SDL_GL_SwapWindow(window);
    }

    if (curArrow) SDL_DestroyCursor(curArrow);
    if (curHand)  SDL_DestroyCursor(curHand);
    if (curBeam)  SDL_DestroyCursor(curBeam);
    engine.shutdown();
    SDL_GL_DestroyContext(glCtx);
    SDL_DestroyWindow(window);
    SDL_Quit();
    return 0;
}
