#include "DesktopEngine.hpp"

#include <algorithm>
#include <cctype>
#include <chrono>
#include <cmath>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <filesystem>
#include <fstream>
#include <sys/stat.h>
#include <unordered_set>
#include <unistd.h>

namespace psionic {

static const char *kDemoCodeSnippet =
    "// runtime/local/mobile/coalesce-ui3d-demo.coax\n"
    "#authority\n"
    "cui3d_stream_token_lift_pt :: (age_ms: f32, dpr: f32) -> f32 {\n"
    "  a := cui3d_stream_token_alpha(age_ms);\n"
    "  return cui3d_quantize_shift((1.0 - a) * 5.0, dpr);\n"
    "}";

static const char *kDemoRingBufferCode =
    "export class RingBuffer<T> {\n"
    "  private buf: (T | undefined)[]; private head = 0; private tail = 0\n"
    "  private mask: number; private waiters: (() => void)[] = []\n"
    "\n"
    "  constructor(capPow2: number) {\n"
    "    if ((capPow2 & (capPow2 - 1)) !== 0) throw new Error(\"Power of 2 required\")\n"
    "    this.buf = new Array(capPow2); this.mask = capPow2 - 1\n"
    "  }\n"
    "\n"
    "  async push(item: T): Promise<void> {\n"
    "    while (this.tail - this.head >= this.buf.length) {\n"
    "      await new Promise<void>((r) => this.waiters.push(r))\n"
    "    }\n"
    "    this.buf[this.tail++ & this.mask] = item\n"
    "  }\n"
    "\n"
    "  pop(): T | undefined {\n"
    "    if (this.head === this.tail) return undefined\n"
    "    const val = this.buf[this.head & this.mask]\n"
    "    this.buf[this.head++ & this.mask] = undefined\n"
    "    this.waiters.shift()?.()\n"
    "    return val\n"
    "  }\n"
    "}";

static std::string toLowerCopy(std::string s) {
    for (char &c : s) c = static_cast<char>(std::tolower(static_cast<unsigned char>(c)));
    return s;
}

static std::string trimCopy(const std::string &s) {
    size_t a = 0;
    while (a < s.size() && std::isspace(static_cast<unsigned char>(s[a]))) ++a;
    size_t b = s.size();
    while (b > a && std::isspace(static_cast<unsigned char>(s[b - 1]))) --b;
    return s.substr(a, b - a);
}

static bool parseScreenOpt(const std::string &raw, DesktopScreen &out) {
    std::string l = toLowerCopy(trimCopy(raw));
    if (l == "onboarding") { out = DesktopScreen::Onboarding; return true; }
    if (l == "chat" || l == "minimal" || l == "minimal-chat" || l == "minimalchat") { out = DesktopScreen::MinimalChat; return true; }
    if (l == "workbench") { out = DesktopScreen::Workbench; return true; }
    return false;
}

static bool parseModeOpt(const std::string &raw, DesktopRunMode &out) {
    std::string l = toLowerCopy(trimCopy(raw));
    if (l == "live") { out = DesktopRunMode::Live; return true; }
    if (l == "demo") { out = DesktopRunMode::Demo; return true; }
    return false;
}

static bool parseThemeOpt(const std::string &raw, DesktopTheme &out) {
    std::string l = toLowerCopy(trimCopy(raw));
    if (l == "psionic") { out = DesktopTheme::Psionic; return true; }
    if (l == "darklit") { out = DesktopTheme::Darklit; return true; }
    if (l == "arcade") { out = DesktopTheme::Arcade; return true; }
    return false;
}

DesktopLaunchConfig DesktopLaunchConfig::parse(int argc, char **argv) {
    DesktopLaunchConfig cfg{};
    if (const char *v = std::getenv("PSIONIC_DESKTOP_SCREEN")) parseScreenOpt(v, cfg.screen);
    if (const char *v = std::getenv("PSIONIC_DESKTOP_MODE")) parseModeOpt(v, cfg.mode);
    if (const char *v = std::getenv("PSIONIC_DESKTOP_THEME")) {
        DesktopTheme t;
        if (parseThemeOpt(v, t)) { cfg.hasThemeOverride = true; cfg.themeOverride = t; }
    }
    if (const char *v = std::getenv("PSIONIC_DESKTOP_ONBOARDING_MANUAL")) {
        std::string l = toLowerCopy(trimCopy(v));
        if (l == "1" || l == "true") cfg.onboardingAutoAdvance = false;
    }

    for (int i = 1; i < argc; ++i) {
        std::string a = argv[i];
        if (a == "--onboarding") cfg.screen = DesktopScreen::Onboarding;
        else if (a == "--chat" || a == "--minimal") cfg.screen = DesktopScreen::MinimalChat;
        else if (a == "--workbench") cfg.screen = DesktopScreen::Workbench;
        else if (a == "--demo") cfg.mode = DesktopRunMode::Demo;
        else if (a == "--live") cfg.mode = DesktopRunMode::Live;
        else if (a == "--manual") cfg.onboardingAutoAdvance = false;
        else if (a == "--screen" && i + 1 < argc) parseScreenOpt(argv[++i], cfg.screen);
        else if (a == "--mode" && i + 1 < argc) parseModeOpt(argv[++i], cfg.mode);
        else if (a == "--theme" && i + 1 < argc) {
            DesktopTheme t;
            if (parseThemeOpt(argv[++i], t)) { cfg.hasThemeOverride = true; cfg.themeOverride = t; }
        } else if (a.rfind("--screen=", 0) == 0) parseScreenOpt(a.substr(9), cfg.screen);
        else if (a.rfind("--mode=", 0) == 0) parseModeOpt(a.substr(7), cfg.mode);
        else if (a.rfind("--theme=", 0) == 0) {
            DesktopTheme t;
            if (parseThemeOpt(a.substr(8), t)) { cfg.hasThemeOverride = true; cfg.themeOverride = t; }
        }
    }
    return cfg;
}

// ---------------------------------------------------------------------------
// Syntax Highlighter & Markdown Tokenizer
// ---------------------------------------------------------------------------

std::vector<CodeLine> DesktopEngine::highlightCode(const std::string &source) {
    static const std::unordered_set<std::string> kKeywords = {
        "export","import","from","class","interface","type","struct","enum","func","fn",
        "private","public","protected","internal","readonly","static","async","await","function",
        "const","let","var","mut","return","if","else","elif","while","for","of","in","new",
        "throw","throws","try","catch","guard","switch","case","default","break","continue",
        "get","set","this","self","Self","true","false","null","nil","None","True","False",
        "constructor","def","pass","yield","match","pub","impl","trait","use","mod","where"
    };
    static const std::unordered_set<std::string> kTypes = {
        "RingBuffer","Promise","Array","Error","Float32Array","Uint8Array","String","Int",
        "Float","Double","Bool","Data","URL","Task","Result","Option","Vec","Box",
        "number","string","boolean","void","undefined","any","unknown","never",
        "u8","u16","u32","u64","i32","i64","f32","f64","usize","T","K","V"
    };

    std::vector<CodeLine> out;
    size_t pos = 0;
    int lineNum = 1;
    while (pos <= source.size()) {
        size_t nl = source.find('\n', pos);
        std::string line = (nl == std::string::npos) ? source.substr(pos) : source.substr(pos, nl - pos);
        CodeLine cl{};
        cl.number = lineNum++;

        size_t i = 0;
        size_t n = line.size();
        while (i < n) {
            char c = line[i];
            if (c == '/' && i + 1 < n && line[i + 1] == '/') {
                cl.tokens.push_back({line.substr(i), CodeColor::Comment});
                break;
            }
            if (c == '#' && (i + 1 >= n || line[i + 1] == ' ')) {
                cl.tokens.push_back({line.substr(i), CodeColor::Comment});
                break;
            }
            if (c == '"' || c == '\'' || c == '`') {
                char q = c;
                size_t j = i + 1;
                while (j < n) {
                    if (line[j] == '\\' && j + 1 < n) { j += 2; continue; }
                    if (line[j] == q) { ++j; break; }
                    ++j;
                }
                cl.tokens.push_back({line.substr(i, j - i), CodeColor::StringLit});
                i = j;
                continue;
            }
            if (std::isdigit(static_cast<unsigned char>(c))) {
                size_t j = i + 1;
                while (j < n && (std::isalnum(static_cast<unsigned char>(line[j])) || line[j] == '.' || line[j] == '_')) ++j;
                cl.tokens.push_back({line.substr(i, j - i), CodeColor::NumberLit});
                i = j;
                continue;
            }
            if (std::isalpha(static_cast<unsigned char>(c)) || c == '_' || c == '$' || c == '#') {
                size_t j = i + 1;
                while (j < n && (std::isalnum(static_cast<unsigned char>(line[j])) || line[j] == '_' || line[j] == '$')) ++j;
                std::string word = line.substr(i, j - i);
                CodeColor col = CodeColor::Plain;
                if (kKeywords.count(word) || (!word.empty() && word[0] == '#')) col = CodeColor::Keyword;
                else if (kTypes.count(word) || (!word.empty() && std::isupper(static_cast<unsigned char>(word[0])))) col = CodeColor::TypeName;
                else if (j < n && line[j] == '(') col = CodeColor::FunctionName;
                cl.tokens.push_back({std::move(word), col});
                i = j;
                continue;
            }
            if (c == ' ' || c == '\t') {
                size_t j = i + 1;
                while (j < n && (line[j] == ' ' || line[j] == '\t')) ++j;
                cl.tokens.push_back({line.substr(i, j - i), CodeColor::Plain});
                i = j;
                continue;
            }
            cl.tokens.push_back({std::string(1, c), CodeColor::Punct});
            ++i;
        }

        out.push_back(std::move(cl));
        if (nl == std::string::npos) break;
        pos = nl + 1;
    }
    return out;
}

std::vector<StyledToken> DesktopEngine::makeProseTokens(const std::string &text) {
    std::vector<StyledToken> out;
    bool bold = false;
    bool code = false;
    std::string buf;

    auto flushWords = [&]() {
        if (buf.empty()) return;
        size_t p = 0;
        while (p < buf.size()) {
            size_t sp = buf.find(' ', p);
            std::string part = (sp == std::string::npos) ? buf.substr(p) : buf.substr(p, sp - p);
            if (!part.empty()) {
                FontStyle st = code ? FontStyle::MonoCode : (bold ? FontStyle::SansBold : FontStyle::SansBody);
                TokenColorKind ck = code ? TokenColorKind::Accent : (bold ? TokenColorKind::Ice : TokenColorKind::Ink);
                out.push_back({part, st, ck, code, false});
            }
            if (sp != std::string::npos) {
                out.push_back({" ", FontStyle::SansBody, TokenColorKind::Ink, false, false});
                p = sp + 1;
            } else {
                break;
            }
        }
        buf.clear();
    };

    size_t pos = 0;
    while (pos <= text.size()) {
        size_t nl = text.find('\n', pos);
        std::string line = (nl == std::string::npos) ? text.substr(pos) : text.substr(pos, nl - pos);
        bool forceBold = false;
        if (line.rfind("### ", 0) == 0) { line = line.substr(4); forceBold = true; }
        else if (line.rfind("## ", 0) == 0) { line = line.substr(3); forceBold = true; }
        else if (line.rfind("# ", 0) == 0) { line = line.substr(2); forceBold = true; }
        else if (line.rfind("- ", 0) == 0) { line = "\xE2\x80\xA2 " + line.substr(2); }

        if (forceBold) bold = true;
        size_t i = 0;
        while (i < line.size()) {
            if (!code && i + 1 < line.size() && line[i] == '*' && line[i + 1] == '*') {
                flushWords();
                bold = !bold;
                i += 2;
                continue;
            }
            if (line[i] == '`') {
                flushWords();
                code = !code;
                ++i;
                continue;
            }
            buf.push_back(line[i++]);
        }
        flushWords();
        if (forceBold) bold = false;
        code = false;
        if (nl == std::string::npos) break;
        out.push_back({"", FontStyle::SansBody, TokenColorKind::Ink, false, true});
        pos = nl + 1;
    }
    return out;
}

static std::vector<MinimalBlock> parseMarkdownBlocks(const std::string &idPrefix, const std::string &text) {
    std::vector<MinimalBlock> blocks;
    std::string proseBuf;
    std::string codeBuf;
    bool inCode = false;
    std::string codeLang = "code";
    int codeIdx = 0;

    auto flushProse = [&]() {
        std::string t = trimCopy(proseBuf);
        if (!t.empty()) {
            MinimalBlock b{};
            b.isCode = false;
            b.prose = DesktopEngine::makeProseTokens(t);
            blocks.push_back(std::move(b));
        }
        proseBuf.clear();
    };
    auto flushCode = [&]() {
        if (!codeBuf.empty() || inCode) {
            MinimalBlock b{};
            b.isCode = true;
            b.codeId = idPrefix + "_c" + std::to_string(codeIdx++);
            b.filename = codeLang.empty() ? "code" : codeLang;
            b.rawCode = codeBuf;
            b.codeLines = DesktopEngine::highlightCode(codeBuf);
            blocks.push_back(std::move(b));
        }
        codeBuf.clear();
    };

    size_t pos = 0;
    while (pos <= text.size()) {
        size_t nl = text.find('\n', pos);
        std::string line = (nl == std::string::npos) ? text.substr(pos) : text.substr(pos, nl - pos);
        std::string tr = trimCopy(line);
        if (tr.rfind("```", 0) == 0) {
            if (inCode) {
                flushCode();
                inCode = false;
                codeLang = "code";
            } else {
                flushProse();
                inCode = true;
                codeLang = trimCopy(tr.substr(3));
                if (codeLang.empty()) codeLang = "code";
            }
        } else if (inCode) {
            if (!codeBuf.empty()) codeBuf.push_back('\n');
            codeBuf += line;
        } else {
            if (!proseBuf.empty()) proseBuf.push_back('\n');
            proseBuf += line;
        }
        if (nl == std::string::npos) break;
        pos = nl + 1;
    }
    if (inCode) flushCode();
    else flushProse();
    return blocks;
}

static size_t countBlockUnits(const std::vector<MinimalBlock> &blocks) {
    size_t total = 0;
    for (const auto &b : blocks) {
        if (!b.isCode) total += b.prose.size();
        else {
            for (const auto &l : b.codeLines) total += std::max<size_t>(l.tokens.size(), 1);
        }
    }
    return total;
}

// ---------------------------------------------------------------------------
// DesktopEngine Lifecycle & State
// ---------------------------------------------------------------------------

DesktopEngine::DesktopEngine() {
    auto t0 = std::chrono::steady_clock::now();
    approvalBroker_ = cui3d_bridge_zeratul_approval_init(1001, 4200);
    initDefaultSidebarGroups();
    initZeronSuiteDefaults();
    resetOnboardingPhases();
    // Instant-boot invariant (#15119): keep demo Workbench stream strictly lazy (0.00ms on chat boot).
    bootPhases_.jarvisBootstrapMs = std::chrono::duration<double, std::milli>(std::chrono::steady_clock::now() - t0).count();
    bootPhases_.seedInitialStreamMs = 0.0;
}

void DesktopEngine::initDefaultSidebarGroups() {
    cui3d_desktop_bridge_ergo_history_init(&sidebar_.historyStack);
    uint64_t initHash = cui3d_bridge_fnv1a_64(sidebar_.selectedMockSessionId.data(), sidebar_.selectedMockSessionId.size());
    sidebar_.historyHashToId[initHash] = sidebar_.selectedMockSessionId;
    cui3d_desktop_bridge_ergo_history_push(&sidebar_.historyStack, initHash);
    loadLayoutFastSync();
    sidebar_.mockGroups = {
        {
            "openagents", "openagents", "main",
            {
                {"mock-oa-sidebar", "openagents", "Pure-GPU ZGX sidebar rail", "PQ4A · now", "+148", CUI3D_CORE_URGENCY_WORKING, -1},
                {"mock-oa-fenix",   "openagents", "Fenix OARP1 GitHub delta sync", "Zeratul · 14m", "2f", CUI3D_CORE_URGENCY_READY, -1},
                {"mock-oa-tbench",  "openagents", "TBench vllm-deepseek loop", "TB 4.1 · 1h", "6/7", CUI3D_CORE_URGENCY_REVIEW, -1},
                {"mock-oa-metal",   "openagents", "CUDA PQ4A decode tuning", "Local · 3h", "", CUI3D_CORE_URGENCY_IDLE, -1},
            }
        },
        {
            "psionic", "psionic", "main",
            {
                {"mock-psi-zealot", "psionic", "Zealot-Gate 96m FeQ8 parity", "CUDA · 5h", "PASS", CUI3D_CORE_URGENCY_READY, -1},
                {"mock-psi-coax",   "psionic", "Coax C11 Fenwick virtual list", "Coax · 1d", "", CUI3D_CORE_URGENCY_IDLE, -1},
            }
        },
        {
            "psionic-mobile", "psionic-mobile", "build-33",
            {
                {"mock-mob-cow", "psionic-mobile", "iOS RepoPackWorkspace CoW", "iOS · 2d", "", CUI3D_CORE_URGENCY_IDLE, -1},
            }
        },
    };
}

void DesktopEngine::tickMinimalChatSidebar(float dt) {
    uint32_t wantOpen = (sidebar_.openMode == CUI3D_SIDEBAR_OPEN_EXPANDED && sidebar_.isOpen) ? 1u : 0u;
    sidebar_.openAnim = cui3d_desktop_bridge_sidebar_open_step(
        sidebar_.openAnim,
        wantOpen,
        sidebar_.widthPt,
        dt,
        reducedMotion_ ? 1u : 0u
    );
    sidebar_.peekAnim = cui3d_desktop_bridge_sidebar_open_step(
        sidebar_.peekAnim,
        (sidebar_.openMode == CUI3D_SIDEBAR_OPEN_HIDDEN && sidebar_.isPeeking) ? 1u : 0u,
        sidebar_.widthPt,
        dt,
        reducedMotion_ ? 1u : 0u
    );
    for (const auto &grp : sidebar_.mockGroups) {
        bool collapsed = (sidebar_.collapsedRepoIds.count(grp.id) > 0);
        auto it = sidebar_.repoExpandAnim.find(grp.id);
        float cur = (it != sidebar_.repoExpandAnim.end()) ? it->second : (collapsed ? 0.0f : 1.0f);
        sidebar_.repoExpandAnim[grp.id] = cui3d_desktop_bridge_sidebar_repo_fold_step(
            cur, collapsed ? 1u : 0u, dt, reducedMotion_ ? 1u : 0u
        );
    }
    uint32_t springs = (std::fabs(sidebar_.openAnim - (wantOpen ? 1.0f : 0.0f)) > 0.004f ||
                        std::fabs(sidebar_.peekAnim - (sidebar_.isPeeking ? 1.0f : 0.0f)) > 0.004f ||
                        sidebar_.isResizing) ? 1u : 0u;
    uint32_t turnRun = (zeratulTurnStatus_ == "running") ? 1u : 0u;
    uint32_t spinnerVis = (sidebar_.openMode == CUI3D_SIDEBAR_OPEN_EXPANDED || sidebar_.isPeeking) ? 1u : 0u;
    uint32_t demoAct = (activeScreen_ == DesktopScreen::Onboarding) ? 1u : 0u;
    lastStaticPauseEligible_ = (cui3d_desktop_bridge_ergo_static_pause_eligible(
        springs, turnRun, spinnerVis, demoAct, voiceSpectrumLive_ ? 1u : 0u
    ) != 0u);
}

void DesktopEngine::cycleSidebarOpenMode() {
    sidebar_.openMode = cui3d_desktop_bridge_ergo_cycle_open_mode(sidebar_.openMode);
    sidebar_.isOpen = (sidebar_.openMode == CUI3D_SIDEBAR_OPEN_EXPANDED);
    sidebar_.isPeeking = false;
    sidebar_.overflowSessionId.clear();
    saveLayoutAtomicSync();
}

void DesktopEngine::setWorkspaceMode(uint32_t mode) {
    sidebar_.workspaceMode = mode;
    sidebar_.settingsOpen = false;
    if (mode == CUI3D_WORKSPACE_MODE_CODE) {
        setSidebarTab(1);
    } else {
        setSidebarTab(0);
    }
    saveLayoutAtomicSync();
}

bool DesktopEngine::navigateSessionHistoryBack() {
    uint64_t h = cui3d_desktop_bridge_ergo_history_back(&sidebar_.historyStack);
    if (h == 0) return false;
    auto it = sidebar_.historyHashToId.find(h);
    if (it == sidebar_.historyHashToId.end()) return false;
    sidebar_.selectedMockSessionId = it->second;
    sidebar_.unreadIds.erase(it->second);
    return true;
}

bool DesktopEngine::navigateSessionHistoryForward() {
    uint64_t h = cui3d_desktop_bridge_ergo_history_forward(&sidebar_.historyStack);
    if (h == 0) return false;
    auto it = sidebar_.historyHashToId.find(h);
    if (it == sidebar_.historyHashToId.end()) return false;
    sidebar_.selectedMockSessionId = it->second;
    sidebar_.unreadIds.erase(it->second);
    return true;
}

void DesktopEngine::toggleSettingsSubnav() {
    sidebar_.settingsOpen = !sidebar_.settingsOpen;
    if (sidebar_.settingsOpen) {
        sidebar_.overflowSessionId.clear();
    } else {
        sidebar_.settingsSubnavRect = {};
    }
}

bool DesktopEngine::loadLayoutFastSync() {
    std::string path = sidebar_.layoutPathOverride;
    if (path.empty()) {
        const char *home = std::getenv("HOME");
        if (!home || !*home) return false;
        path = std::string(home) + "/.openagents/desktop/layout.json";
    }
    std::FILE *fp = std::fopen(path.c_str(), "rb");
    if (!fp) return false;
    char buf[2048];
    size_t n = std::fread(buf, 1, sizeof(buf) - 1, fp);
    std::fclose(fp);
    buf[n] = '\0';
    std::string s(buf, n);
    auto parseU32 = [&](const char *key, uint32_t &dst) {
        auto pos = s.find(std::string("\"") + key + "\":");
        if (pos != std::string::npos) {
            dst = static_cast<uint32_t>(std::strtoul(s.c_str() + pos + std::strlen(key) + 3, nullptr, 10));
        }
    };
    auto parseF32 = [&](const char *key, float &dst) {
        auto pos = s.find(std::string("\"") + key + "\":");
        if (pos != std::string::npos) {
            dst = std::strtof(s.c_str() + pos + std::strlen(key) + 3, nullptr);
        }
    };
    parseU32("openMode", sidebar_.openMode);
    parseF32("widthPt", sidebar_.widthPt);
    parseU32("workspaceMode", sidebar_.workspaceMode);
    parseU32("triageFilter", sidebar_.triageFilter);
    parseU32("settingsSection", sidebar_.settingsSection);
    sidebar_.widthPt = cui3d_desktop_bridge_sidebar_clamp_width(sidebar_.widthPt, 1280.0f, 0u);
    sidebar_.isOpen = (sidebar_.openMode == CUI3D_SIDEBAR_OPEN_EXPANDED);
    sidebar_.openAnim = (sidebar_.openMode == CUI3D_SIDEBAR_OPEN_HIDDEN) ? 0.0f : 1.0f;
    return true;
}

bool DesktopEngine::saveLayoutAtomicSync() const {
    std::string path = sidebar_.layoutPathOverride;
    if (path.empty()) {
        const char *home = std::getenv("HOME");
        if (!home || !*home) return false;
        path = std::string(home) + "/.openagents/desktop/layout.json";
    }
    std::error_code ec;
    auto slash = path.find_last_of('/');
    if (slash != std::string::npos) {
        std::filesystem::create_directories(path.substr(0, slash), ec);
    }
    std::string tmp = path + ".tmp";
    std::FILE *fp = std::fopen(tmp.c_str(), "wb");
    if (!fp) return false;
    std::fprintf(
        fp,
        "{\"openMode\":%u,\"widthPt\":%.1f,\"workspaceMode\":%u,\"triageFilter\":%u,\"settingsSection\":%u}\n",
        sidebar_.openMode, sidebar_.widthPt, sidebar_.workspaceMode, sidebar_.triageFilter, sidebar_.settingsSection
    );
    std::fclose(fp);
    return std::rename(tmp.c_str(), path.c_str()) == 0;
}

std::string DesktopEngine::truncateSidebarLabel(const std::string &text, float maxWidth, FontStyle style) {
    auto measureCb = [](void *ctx, const char *utf8, size_t len, uint32_t styleId) -> float {
        if (!ctx || !utf8 || len == 0) return 0.0f;
        auto *a = static_cast<GlyphAtlas *>(ctx);
        return a->measureWidth(std::string(utf8, len), static_cast<FontStyle>(styleId));
    };
    char buf[256];
    size_t n = cui3d_bridge_truncate_utf8(
        text.data(), text.size(), maxWidth, static_cast<uint32_t>(style),
        measureCb, &atlas_, buf, sizeof(buf)
    );
    return std::string(buf, n);
}

DesktopEngine::~DesktopEngine() {
    shutdown();
}

bool DesktopEngine::init(const std::string &resourcesDir, float dpr) {
    auto tInit0 = std::chrono::steady_clock::now();
    dpr_ = std::clamp(dpr, 1.0f, 3.0f);

    auto tGl0 = std::chrono::steady_clock::now();
    if (!renderer_.init(resourcesDir)) return false;
    auto tGl1 = std::chrono::steady_clock::now();
    bootPhases_.shaderLibraryAndPipelinesMs = std::chrono::duration<double, std::milli>(tGl1 - tGl0).count();
    bootPhases_.onboardingBackdropMs = renderer_.onboardingBackdropInitMs();

    auto tAtlas0 = std::chrono::steady_clock::now();
    if (!atlas_.init(resourcesDir, dpr_)) return false;
    auto tAtlas1 = std::chrono::steady_clock::now();
    bootPhases_.glyphAtlasInitMs = std::chrono::duration<double, std::milli>(tAtlas1 - tAtlas0).count();

    const char *envCwd = std::getenv("PSIONIC_DESKTOP_CWD");
    if (envCwd && *envCwd) {
        workspaceCwd_ = envCwd;
    } else {
        char buf[1024];
        if (getcwd(buf, sizeof(buf)) && std::string(buf) != "/") {
            workspaceCwd_ = buf;
        } else {
            const char *home = std::getenv("HOME");
            std::string cand = std::string(home ? home : "/tmp") + "/work/openagents";
            std::error_code ec;
            workspaceCwd_ = std::filesystem::exists(cand, ec) ? cand : (home ? home : "/tmp");
        }
    }
    loadPluginLedgerFastSync();
    bootPhases_.engineTotalInitMs = std::chrono::duration<double, std::milli>(std::chrono::steady_clock::now() - tInit0).count();
    return true;
}

void DesktopEngine::shutdown() {
    cancelOnboardingThread_.store(true);
    cancelLiveWorker_.store(true);
    if (onboardingThread_.joinable()) onboardingThread_.join();
    client_.stopLogStream();
    client_.stopDirectStream();
    if (liveWorkerThread_.joinable()) liveWorkerThread_.join();
    if (skipDaemonAutostart_ && !activeSessionId_.empty() && !usedDirectFallback_) {
        client_.removeSession(activeSessionId_);
        activeSessionId_.clear();
    }
    atlas_.shutdown();
    renderer_.shutdown();
}

void DesktopEngine::postUiTask(std::function<void()> fn) {
    std::lock_guard<std::mutex> lk(uiQueueMu_);
    uiQueue_.push_back(std::move(fn));
}

void DesktopEngine::pollPendingAsyncCallbacks() {
    std::vector<std::function<void()>> batch;
    {
        std::lock_guard<std::mutex> lk(uiQueueMu_);
        batch.swap(uiQueue_);
    }
    for (auto &fn : batch) {
        if (fn) fn();
    }
}

std::string DesktopEngine::themeName() const {
    switch (theme_) {
        case DesktopTheme::Psionic: return "psionic";
        case DesktopTheme::Darklit: return "darklit";
        case DesktopTheme::Arcade:  return "arcade";
    }
    return "psionic";
}

std::string DesktopEngine::permissionModeWire() const {
    switch (permissionMode_) {
        case PermissionMode::BypassPermissions: return "bypassPermissions";
        case PermissionMode::AutoEdit:          return "autoEdit";
        case PermissionMode::Plan:              return "plan";
        case PermissionMode::Ask:               return "ask";
    }
    return "bypassPermissions";
}

std::string DesktopEngine::permissionModeLabel() const {
    switch (permissionMode_) {
        case PermissionMode::BypassPermissions: return "Allow all";
        case PermissionMode::AutoEdit:          return "Auto-edit";
        case PermissionMode::Plan:              return "Plan";
        case PermissionMode::Ask:               return "Ask";
    }
    return "Allow all";
}

void DesktopEngine::resetOnboardingPhases() {
    onboardingPhases_ = {
        {"daemon",           0.0f, "Daemon",  0.60, "38ms",   OnboardingStatus::Pending, "", 0.0, 0.0f, 0.0f},
        {"pq4aWeights",      1.0f, "PQ4A",    0.85, "CUDA",   OnboardingStatus::Pending, "", 0.0, 0.0f, 0.0f},
        {"zealotCartridges", 2.0f, "Zealot",  0.70, "8x",     OnboardingStatus::Pending, "", 0.0, 0.0f, 0.0f},
        {"dragoonRuntime",   3.0f, "Dragoon", 0.65, "2x",     OnboardingStatus::Pending, "", 0.0, 0.0f, 0.0f},
        {"voiceCarrier",     4.0f, "Voice",   0.55, "120Hz",  OnboardingStatus::Pending, "", 0.0, 0.0f, 0.0f},
        {"spatialWorkbench", 5.0f, "3D UI",   0.55, "OpenGL", OnboardingStatus::Pending, "", 0.0, 0.0f, 0.0f},
    };
}

int DesktopEngine::onboardingCompletedCount() const {
    int c = 0;
    for (const auto &p : onboardingPhases_) {
        if (p.status == OnboardingStatus::Done || p.status == OnboardingStatus::Fallback) ++c;
    }
    return c;
}

bool DesktopEngine::onboardingAllDone() const {
    return !onboardingPhases_.empty() && onboardingCompletedCount() == static_cast<int>(onboardingPhases_.size());
}

void DesktopEngine::configureLaunch(const DesktopLaunchConfig &cfg) {
    launchCfg_ = cfg;
    if (cfg.hasThemeOverride) theme_ = cfg.themeOverride;
    runMode_ = cfg.mode;
    switch (cfg.screen) {
        case DesktopScreen::Onboarding:
            startOnboarding(cfg.mode, cfg.onboardingAutoAdvance);
            break;
        case DesktopScreen::MinimalChat:
            enterMinimalChat(cfg.mode, cfg.mode == DesktopRunMode::Demo);
            break;
        case DesktopScreen::Workbench:
            enterWorkbench(cfg.mode == DesktopRunMode::Live);
            break;
    }
}

void DesktopEngine::startOnboarding(DesktopRunMode mode, bool autoAdvance) {
    cancelOnboardingThread_.store(true);
    if (onboardingThread_.joinable()) onboardingThread_.join();
    cancelOnboardingThread_.store(false);

    activeScreen_ = DesktopScreen::Onboarding;
    runMode_ = mode;
    onboardingAutoAdvance_ = autoAdvance;
    onboardingStartedAt_ = simClock_;
    onboardingAllDoneAt_ = -1.0;
    onboardingTransitionStart_ = -1.0;
    onboardingTransitionProgress_ = 0.0f;
    resetOnboardingPhases();

    if (mode == DesktopRunMode::Live) {
        startLiveOnboardingProbes();
    }
}

void DesktopEngine::startLiveOnboardingProbes() {
    onboardingThread_ = std::thread([this]() {
        // Phase 0: Daemon
        postUiTask([this]() {
            onboardingPhases_[0].status = OnboardingStatus::Loading;
            onboardingPhases_[0].startedAt = simClock_;
            onboardingPhases_[0].telemetry = "...";
        });
        auto t0 = std::chrono::steady_clock::now();
        ZeratulServiceReg reg;
        std::string err;
        bool dOk = client_.ensureDaemonConnected(true, reg, err);
        int ms = std::max(1, static_cast<int>(std::chrono::duration<double, std::milli>(std::chrono::steady_clock::now() - t0).count()));
        if (cancelOnboardingThread_.load()) return;
        postUiTask([this, dOk, ms]() {
            onboardingPhases_[0].status = dOk ? OnboardingStatus::Done : OnboardingStatus::Fallback;
            onboardingPhases_[0].telemetry = dOk ? (std::to_string(ms) + "ms") : "Direct";
            onboardingPhases_[0].checkPopVel = 4.2f;
        });

        // Probe local CUDA / Zealot / Dragoon stack
        postUiTask([this]() {
            onboardingPhases_[1].status = OnboardingStatus::Loading;
            onboardingPhases_[1].startedAt = simClock_;
            onboardingPhases_[1].telemetry = "...";
        });
        ZeratulStackStatus st = client_.probeStackStatus();
        if (cancelOnboardingThread_.load()) return;
        postUiTask([this, st]() {
            stackStatus_ = st;
            if (st.qwen4WarmOn8093 && !st.qwen4Contested) {
                onboardingPhases_[1].status = OnboardingStatus::Done;
                onboardingPhases_[1].telemetry = (st.qwen4Backend.find("cuda") != std::string::npos) ? "CUDA" : "Local";
            } else if (st.qwen4Contested) {
                onboardingPhases_[1].status = OnboardingStatus::Fallback;
                onboardingPhases_[1].telemetry = "Busy";
            } else {
                onboardingPhases_[1].status = OnboardingStatus::Fallback;
                onboardingPhases_[1].telemetry = "Cloud";
            }
            onboardingPhases_[1].checkPopVel = 4.2f;
        });

        std::this_thread::sleep_for(std::chrono::milliseconds(140));
        if (cancelOnboardingThread_.load()) return;
        postUiTask([this, st]() {
            onboardingPhases_[2].status = st.zealotGateReadyOn8094 ? OnboardingStatus::Done : OnboardingStatus::Fallback;
            onboardingPhases_[2].telemetry = st.zealotGateReadyOn8094 ? (std::to_string(std::max(1, st.zealotCartridgeCount)) + "x") : "Standby";
            onboardingPhases_[2].checkPopVel = 4.2f;
        });

        std::this_thread::sleep_for(std::chrono::milliseconds(140));
        if (cancelOnboardingThread_.load()) return;
        postUiTask([this, st]() {
            onboardingPhases_[3].status = st.dragoonReadyOn8095 ? OnboardingStatus::Done : OnboardingStatus::Fallback;
            if (st.dragoonReadyOn8095) {
                onboardingPhases_[3].telemetry = (st.dragoonCompactLoaded && st.dragoonApplyLoaded) ? "2x" : "1x";
            } else {
                onboardingPhases_[3].telemetry = "Standby";
            }
            onboardingPhases_[3].checkPopVel = 4.2f;
        });

        std::this_thread::sleep_for(std::chrono::milliseconds(120));
        if (cancelOnboardingThread_.load()) return;
        postUiTask([this]() {
            onboardingPhases_[4].status = OnboardingStatus::Done;
            onboardingPhases_[4].telemetry = "120Hz";
            onboardingPhases_[4].checkPopVel = 4.2f;
        });

        std::this_thread::sleep_for(std::chrono::milliseconds(120));
        if (cancelOnboardingThread_.load()) return;
        postUiTask([this]() {
            onboardingPhases_[5].status = OnboardingStatus::Done;
            onboardingPhases_[5].telemetry = "OpenGL";
            onboardingPhases_[5].checkPopVel = 4.2f;
        });
    });
}

void DesktopEngine::stepOnboardingPhase() {
    if (onboardingAllDone()) {
        enterMinimalChat(runMode_, runMode_ == DesktopRunMode::Demo);
        return;
    }
    for (size_t i = 0; i < onboardingPhases_.size(); ++i) {
        if (onboardingPhases_[i].status == OnboardingStatus::Loading) {
            onboardingPhases_[i].status = OnboardingStatus::Done;
            onboardingPhases_[i].telemetry = onboardingPhases_[i].demoTelemetry;
            onboardingPhases_[i].checkPopVel = 4.2f;
            if (i + 1 < onboardingPhases_.size() && onboardingPhases_[i + 1].status == OnboardingStatus::Pending) {
                onboardingPhases_[i + 1].status = OnboardingStatus::Loading;
                onboardingPhases_[i + 1].startedAt = simClock_;
                onboardingPhases_[i + 1].telemetry = "...";
            }
            return;
        }
    }
    for (size_t i = 0; i < onboardingPhases_.size(); ++i) {
        if (onboardingPhases_[i].status == OnboardingStatus::Pending) {
            onboardingPhases_[i].status = OnboardingStatus::Loading;
            onboardingPhases_[i].startedAt = simClock_;
            onboardingPhases_[i].telemetry = "...";
            return;
        }
    }
}

void DesktopEngine::appendLiveGreeting() {
    std::string greeting = "What are we building?";
    MinimalMessage m{};
    m.id = "mc_live_intro";
    m.isUser = false;
    MinimalBlock b{};
    b.isCode = false;
    b.prose = makeProseTokens(greeting);
    m.blocks.push_back(std::move(b));
    m.totalUnits = countBlockUnits(m.blocks);
    m.revealedUnits = m.totalUnits;
    m.unitTimes.assign(m.totalUnits, std::max(0.0, simClock_ - 1.0));
    m.isStreaming = false;
    m.streamStart = simClock_;
    minimalMessages_.clear();
    minimalMessages_.push_back(std::move(m));
    if (composerSuggestion_.empty() && composerText_.empty()) {
        composerSuggestion_ = "Check git status and summarize the current branch";
    }
}

void DesktopEngine::appendDemoMinimalReply(const std::string &prompt) {
    MinimalMessage u{};
    u.id = "mc_u_" + std::to_string(minimalMessages_.size());
    u.isUser = true;
    MinimalBlock ub{};
    ub.isCode = false;
    ub.prose = makeProseTokens(prompt);
    u.blocks.push_back(std::move(ub));
    u.totalUnits = countBlockUnits(u.blocks);
    u.revealedUnits = u.totalUnits;
    u.unitTimes.assign(u.totalUnits, simClock_);
    minimalMessages_.push_back(std::move(u));

    MinimalMessage a{};
    a.id = "mc_a_" + std::to_string(minimalMessages_.size());
    a.isUser = false;
    MinimalBlock p1{};
    p1.isCode = false;
    p1.prose = makeProseTokens("Here's a **lock-free power-of-two `RingBuffer<T>`** with async backpressure, rendered natively in **3 OpenGL Pure-GPU draw calls** on Linux:");
    MinimalBlock cb{};
    cb.isCode = true;
    cb.codeId = a.id + "_code";
    cb.filename = "ring-buffer.ts";
    cb.rawCode = kDemoRingBufferCode;
    cb.codeLines = highlightCode(kDemoRingBufferCode);
    a.blocks.push_back(std::move(p1));
    a.blocks.push_back(std::move(cb));
    a.totalUnits = countBlockUnits(a.blocks);
    a.revealedUnits = a.totalUnits;
    a.unitTimes.assign(a.totalUnits, std::max(0.0, simClock_ - 0.5));
    a.isStreaming = false;
    a.streamStart = simClock_;
    minimalMessages_.push_back(std::move(a));
}

void DesktopEngine::enterMinimalChat(DesktopRunMode mode, bool startDemoScript) {
    cancelOnboardingThread_.store(true);
    activeScreen_ = DesktopScreen::MinimalChat;
    runMode_ = mode;
    composerFocused_ = (mode == DesktopRunMode::Live);
    minimalScrollY_ = 0.0f;
    minimalFollowTail_ = true;
    minimalRevealAnim_ = 1.0f;
    minimalMessages_.clear();

    if (mode == DesktopRunMode::Live) {
        appendLiveGreeting();
        if (!liveZeratulEnabled_) enableLiveZeratul();
    } else {
        MinimalMessage intro{};
        intro.id = "mc_demo_intro";
        intro.isUser = false;
        MinimalBlock b{};
        b.isCode = false;
        b.prose = makeProseTokens("I'm **Zeratul** — local Linux Pure-GPU stack online. What do you want to build?");
        intro.blocks.push_back(std::move(b));
        intro.totalUnits = countBlockUnits(intro.blocks);
        intro.revealedUnits = intro.totalUnits;
        intro.unitTimes.assign(intro.totalUnits, std::max(0.0, simClock_ - 1.0));
        minimalMessages_.push_back(std::move(intro));
        if (startDemoScript) {
            appendDemoMinimalReply("Write a lock-free ring buffer in TypeScript with backpressure.");
        }
    }
}

void DesktopEngine::enterWorkbench(bool enableLive) {
    cancelOnboardingThread_.store(true);
    activeScreen_ = DesktopScreen::Workbench;
    if (cards_.empty()) {
        replayStream();
    }
    if (enableLive && !liveZeratulEnabled_) {
        enableLiveZeratul();
    }
}

void DesktopEngine::replayStream() {
    cards_.clear();
    DemoCard c1{};
    c1.isUser = true;
    c1.label = "You";
    c1.tokens = makeProseTokens("Verify the **Coalesce Tier-3 Pure-GPU** Linux build with `#authority` Coax springs and `Allow all` default.");
    c1.revealedTokens = c1.tokens.size();
    c1.tokenTimes.assign(c1.tokens.size(), 0.0);
    c1.isStreaming = false;
    cards_.push_back(std::move(c1));

    DemoCard c2{};
    c2.isUser = false;
    c2.label = "Zeratul · Pure-GPU Linux";
    c2.tokens = makeProseTokens(
        "Rendering natively in **3 OpenGL 3.3 Core draw calls** (zero WebKit, zero Electron) with a `1024x1024` **FreeType2** variable-font glyph atlas (`PsionicSans` + `PsionicMono`) and `#authority` Coax C11 Fenwick layout, damped springs, and single-winner approval admission."
    );
    c2.revealedTokens = c2.tokens.size();
    c2.tokenTimes.assign(c2.tokens.size(), 0.0);
    c2.isStreaming = false;
    cards_.push_back(std::move(c2));

    scrollY_ = 0.0f;
    isFollowingTail_ = true;
    streamPaused_ = false;
}

void DesktopEngine::submitPrompt(const std::string &prompt) {
    std::string tr = trimCopy(prompt);
    if (tr.empty()) return;

    if (activeScreen_ == DesktopScreen::MinimalChat) {
        if (runMode_ == DesktopRunMode::Live) {
            sendLivePrompt(tr);
        } else {
            appendDemoMinimalReply(tr);
            minimalFollowTail_ = true;
        }
        return;
    }

    if (liveZeratulEnabled_) {
        sendLivePrompt(tr);
        return;
    }

    DemoCard u{};
    u.isUser = true;
    u.label = "You";
    u.tokens = makeProseTokens(tr);
    u.revealedTokens = u.tokens.size();
    u.tokenTimes.assign(u.tokens.size(), simClock_);
    u.isStreaming = false;
    u.streamStart = simClock_;
    cards_.push_back(std::move(u));
    isFollowingTail_ = true;
}

void DesktopEngine::toggleDiff() {
    diffExpanded_ = !diffExpanded_;
}

void DesktopEngine::setApprovalAction(int64_t action) {
    approvalState_ = cui3d_bridge_admit_approval(approvalState_, action);
    if (action == 3) {
        approvalBroker_ = cui3d_bridge_zeratul_approval_init(1001, 4200);
    } else if (action == 1 || action == 2) {
        ++approvalEpoch_;
        cui3d_bridge_zeratul_approval_settle(&approvalBroker_, 1001, static_cast<uint32_t>(action), approvalEpoch_);
    }
}

void DesktopEngine::toggleVoiceSpectrum() {
    voiceSpectrumLive_ = !voiceSpectrumLive_;
}

// ---------------------------------------------------------------------------
// Live Zeratul Integration (Daemon SSE + Direct :8093 CUDA Streaming Fallback)
// ---------------------------------------------------------------------------

void DesktopEngine::enableLiveZeratul() {
    liveZeratulEnabled_ = true;
    liveBootstrapInFlight_ = true;
    cancelLiveWorker_.store(false);
    zeratulActivity_ = "Connecting to local Zeratul stack...";
    if (liveWorkerThread_.joinable()) liveWorkerThread_.join();
    const bool allowAutostart = !skipDaemonAutostart_;
    liveWorkerThread_ = std::thread([this, allowAutostart]() {
        ZeratulServiceReg reg;
        std::string err;
        bool dOk = !cancelLiveWorker_.load() && client_.ensureDaemonConnected(allowAutostart, reg, err);
        if (cancelLiveWorker_.load()) return;
        ZeratulStackStatus st = client_.probeStackStatus();
        if (cancelLiveWorker_.load()) return;
        ZeratulSessionSummary sess{};
        bool sessOk = false;
        std::string sessErr;
        if (dOk && !skipDaemonAutostart_) {
            sessOk = client_.createSession(workspaceCwd_, permissionModeWire(), sess, sessErr);
        }
        if (cancelLiveWorker_.load()) {
            if (sessOk && !sess.id.empty()) client_.removeSession(sess.id);
            return;
        }
        auto sessions = (dOk && !skipDaemonAutostart_) ? client_.listSessions(6) : std::vector<ZeratulSessionSummary>{};
        if (cancelLiveWorker_.load()) return;

        postUiTask([this, st, dOk, sess, sessOk, sessions]() {
            liveBootstrapInFlight_ = false;
            stackStatus_ = st;
            recentSessions_ = sessions;
            if (sessOk && !sess.id.empty()) {
                activeSessionId_ = sess.id;
                activeSessionModel_ = sess.model.empty() ? "psionic/zeratul" : sess.model;
                activeSessionProvider_ = sess.provider.empty() ? "psionic-local" : sess.provider;
                zeratulActivity_.clear();
                client_.startLogStream(
                    activeSessionId_,
                    0,
                    [this](const std::string &jsonLine) {
                        postUiTask([this, jsonLine]() { ingestDaemonEventJson(jsonLine); });
                    },
                    [this](bool) {
                        postUiTask([this]() {
                            if (zeratulTurnStatus_ == "running") zeratulTurnStatus_ = "idle";
                        });
                    }
                );
            } else if (st.qwen4WarmOn8093) {
                activeSessionId_ = "direct-cuda-8093";
                activeSessionModel_ = "qwen4-35b-a3b (local CUDA)";
                activeSessionProvider_ = "psionic-cuda";
                usedDirectFallback_ = true;
                zeratulActivity_.clear();
            } else {
                zeratulActivity_ = dOk ? "Session unavailable" : "Local daemon offline";
            }
            if (activeScreen_ == DesktopScreen::MinimalChat && runMode_ == DesktopRunMode::Live && minimalMessages_.size() <= 1 && zeratulItems_.empty()) {
                appendLiveGreeting();
            }
            if (!pendingLivePrompts_.empty()) {
                std::vector<std::string> queued;
                queued.swap(pendingLivePrompts_);
                for (const auto &q : queued) {
                    dispatchLivePromptNow(q);
                }
            }
        });
    });
}

void DesktopEngine::startFreshLiveSession() {
    client_.stopLogStream();
    client_.stopDirectStream();
    zeronSuite_.cmdOpen = false;
    zeronSuite_.diffOpen = false;
    slashMenuOpen_ = false;
    slashPopoverRect_ = {};
    composerClear();
    composerFocused_ = true;
    lastCaretActivityAt_ = simClock_;
    zeratulItems_.clear();
    lastDaemonSeq_ = 0;
    zeratulTurnStatus_ = "idle";
    zeratulActivity_.clear();
    activeSessionId_.clear();
    usedDirectFallback_ = false;
    appendLiveGreeting();
    enableLiveZeratul();
}

void DesktopEngine::abortLiveTurn() {
    if (!activeSessionId_.empty() && !usedDirectFallback_) {
        std::string sid = activeSessionId_;
        std::thread([this, sid]() { client_.abortTurn(sid); }).detach();
    }
    client_.stopDirectStream();
    for (auto &it : zeratulItems_) it.isStreaming = false;
    zeratulTurnStatus_ = "idle";
    zeratulActivity_.clear();
}

void DesktopEngine::sendLivePrompt(const std::string &prompt) {
    std::string tr = trimCopy(prompt);
    if (tr.empty()) return;

    // Optimistic user turn card appended immediately on Frame N (#15119 zero-drop instant submit).
    ZeratulItem u{};
    u.id = "u_local_" + std::to_string(zeratulItems_.size());
    u.kind = ZeratulNodeKind::User;
    u.title = "You";
    u.text = tr;
    u.startedAt = simClock_;
    zeratulItems_.push_back(std::move(u));

    zeratulTurnStatus_ = "running";
    minimalFollowTail_ = true;
    isFollowingTail_ = true;

    if (activeSessionId_.empty() && liveBootstrapInFlight_) {
        zeratulActivity_ = "Routing via S1 Zealot...";
        pendingLivePrompts_.push_back(tr);
        return;
    }
    dispatchLivePromptNow(tr);
}

void DesktopEngine::dispatchLivePromptNow(const std::string &tr) {
    zeratulActivity_ = "Streaming via local CUDA...";
    bool useDirect = usedDirectFallback_ || activeSessionId_.empty() || activeSessionId_ == "direct-cuda-8093";
    if (!useDirect) {
        std::string sid = activeSessionId_;
        std::string perm = permissionModeWire();
        std::thread([this, sid, tr, perm]() {
            std::string err;
            if (!client_.sendPrompt(sid, tr, perm, err)) {
                // Automatic direct local CUDA fallback if daemon prompt endpoint fails
                postUiTask([this, tr]() {
                    usedDirectFallback_ = true;
                    activeSessionModel_ = "qwen4-35b-a3b (local CUDA)";
                    activeSessionProvider_ = "psionic-cuda";
                    client_.startDirectLocalChatStream(
                        tr,
                        [this](const std::string &delta) {
                            postUiTask([this, delta]() {
                                if (!zeratulItems_.empty() && zeratulItems_.back().kind == ZeratulNodeKind::Assistant && zeratulItems_.back().isStreaming) {
                                    zeratulItems_.back().text += delta;
                                } else {
                                    ZeratulItem a{};
                                    a.id = "a_dir_" + std::to_string(zeratulItems_.size());
                                    a.kind = ZeratulNodeKind::Assistant;
                                    a.title = "Zeratul · Local CUDA";
                                    a.text = delta;
                                    a.isStreaming = true;
                                    a.startedAt = simClock_;
                                    zeratulItems_.push_back(std::move(a));
                                }
                            });
                        },
                        [this](const std::string &rDelta) {
                            postUiTask([this, rDelta]() {
                                if (!zeratulItems_.empty() && zeratulItems_.back().kind == ZeratulNodeKind::Thinking && zeratulItems_.back().isStreaming) {
                                    zeratulItems_.back().text += rDelta;
                                } else {
                                    ZeratulItem th{};
                                    th.id = "th_dir_" + std::to_string(zeratulItems_.size());
                                    th.kind = ZeratulNodeKind::Thinking;
                                    th.title = "Reasoning";
                                    th.text = rDelta;
                                    th.expanded = false;
                                    th.expandAnim = 0.0f;
                                    th.isStreaming = true;
                                    th.startedAt = simClock_;
                                    zeratulItems_.push_back(std::move(th));
                                }
                            });
                        },
                        [this](bool ok, const std::string &e, double ttftMs, double elapsedMs, int outTok) {
                            postUiTask([this, ok, e, ttftMs, elapsedMs, outTok]() {
                                for (auto &it : zeratulItems_) {
                                    if (it.kind == ZeratulNodeKind::Assistant && it.isStreaming) {
                                        char buf[160];
                                        double tps = (elapsedMs > 50.0 && outTok > 0) ? (static_cast<double>(outTok) * 1000.0 / elapsedMs) : 0.0;
                                        std::snprintf(buf, sizeof(buf), "qwen4-35b-a3b · %.1f tok/s · %.0fms TTFT · %d chunks", tps, ttftMs, outTok);
                                        it.metricsSummary = buf;
                                    }
                                    it.isStreaming = false;
                                }
                                zeratulTurnStatus_ = ok ? "idle" : "error";
                                zeratulActivity_.clear();
                                if (!ok && !e.empty()) {
                                    ZeratulItem er{};
                                    er.id = "err_" + std::to_string(zeratulItems_.size());
                                    er.kind = ZeratulNodeKind::Error;
                                    er.title = "Error";
                                    er.text = e;
                                    zeratulItems_.push_back(std::move(er));
                                }
                            });
                        }
                    );
                });
            }
        }).detach();
        return;
    }

    // Direct local CUDA streaming on 127.0.0.1:8093
    client_.startDirectLocalChatStream(
        tr,
        [this](const std::string &delta) {
            postUiTask([this, delta]() {
                if (!zeratulItems_.empty() && zeratulItems_.back().kind == ZeratulNodeKind::Thinking) {
                    zeratulItems_.back().isStreaming = false;
                }
                if (!zeratulItems_.empty() && zeratulItems_.back().kind == ZeratulNodeKind::Assistant && zeratulItems_.back().isStreaming) {
                    zeratulItems_.back().text += delta;
                } else {
                    ZeratulItem a{};
                    a.id = "a_dir_" + std::to_string(zeratulItems_.size());
                    a.kind = ZeratulNodeKind::Assistant;
                    a.title = "Zeratul · Local CUDA";
                    a.text = delta;
                    a.isStreaming = true;
                    a.startedAt = simClock_;
                    zeratulItems_.push_back(std::move(a));
                }
            });
        },
        [this](const std::string &rDelta) {
            postUiTask([this, rDelta]() {
                if (!zeratulItems_.empty() && zeratulItems_.back().kind == ZeratulNodeKind::Thinking && zeratulItems_.back().isStreaming) {
                    zeratulItems_.back().text += rDelta;
                } else {
                    ZeratulItem th{};
                    th.id = "th_dir_" + std::to_string(zeratulItems_.size());
                    th.kind = ZeratulNodeKind::Thinking;
                    th.title = "Reasoning";
                    th.text = rDelta;
                    th.expanded = false;
                    th.expandAnim = 0.0f;
                    th.isStreaming = true;
                    th.startedAt = simClock_;
                    zeratulItems_.push_back(std::move(th));
                }
            });
        },
        [this](bool ok, const std::string &e, double ttftMs, double elapsedMs, int outTok) {
            postUiTask([this, ok, e, ttftMs, elapsedMs, outTok]() {
                for (auto &it : zeratulItems_) {
                    if (it.kind == ZeratulNodeKind::Assistant && it.isStreaming) {
                        char buf[160];
                        double tps = (elapsedMs > 50.0 && outTok > 0) ? (static_cast<double>(outTok) * 1000.0 / elapsedMs) : 0.0;
                        std::snprintf(buf, sizeof(buf), "qwen4-35b-a3b · %.1f tok/s · %.0fms TTFT · %d chunks", tps, ttftMs, outTok);
                        it.metricsSummary = buf;
                    }
                    it.isStreaming = false;
                }
                zeratulTurnStatus_ = ok ? "idle" : "error";
                zeratulActivity_.clear();
                if (!ok && !e.empty()) {
                    ZeratulItem er{};
                    er.id = "err_" + std::to_string(zeratulItems_.size());
                    er.kind = ZeratulNodeKind::Error;
                    er.title = "Error";
                    er.text = e;
                    zeratulItems_.push_back(std::move(er));
                }
            });
        }
    );
}

void DesktopEngine::ingestDaemonEventJson(const std::string &rawJson) {
    int seq = 0;
    if (jsonGetInt(rawJson, "seq", seq)) {
        if (seq > 0 && seq <= lastDaemonSeq_) return;
        if (seq > lastDaemonSeq_) lastDaemonSeq_ = seq;
    }

    std::string type;
    if (!jsonGetString(rawJson, "type", type)) return;

    if (type == "turn_start") {
        zeratulTurnStatus_ = "running";
        zeratulActivity_ = "Thinking...";
        return;
    }
    if (type == "turn_end" || type == "turn_complete" || type == "turn_aborted") {
        for (auto &it : zeratulItems_) it.isStreaming = false;
        if (zeronSuite_.tailState.draft_active != 0u) {
            size_t finalLen = zeratulItems_.empty() ? 40 : zeratulItems_.back().text.size();
            commitTailDraft(static_cast<uint32_t>(std::max<size_t>(44, finalLen / 3 + 44)), 28u);
        }
        zeratulTurnStatus_ = "idle";
        zeratulActivity_.clear();
        return;
    }
    if (type == "turn_error") {
        for (auto &it : zeratulItems_) it.isStreaming = false;
        zeratulTurnStatus_ = "error";
        zeratulActivity_.clear();
        std::string msg;
        if (!jsonGetString(rawJson, "error", msg)) jsonGetString(rawJson, "message", msg);
        ZeratulItem er{};
        er.id = "err_" + std::to_string(seq);
        er.kind = ZeratulNodeKind::Error;
        er.title = "Error";
        er.text = msg.empty() ? "Turn error" : msg;
        zeratulItems_.push_back(std::move(er));
        return;
    }
    if (type != "turn_event") return;

    std::string evObj;
    if (!jsonGetObject(rawJson, "event", evObj)) return;
    std::string tag;
    if (!jsonGetString(evObj, "_tag", tag)) return;

    if (tag == "SystemOneNotice") {
        std::string sum;
        if (jsonGetString(evObj, "summary", sum) && !sum.empty()) {
            zeratulActivity_ = sum;
            stackStatus_.lastSystemOneSummary = sum;
        }
    } else if (tag == "ReasoningDelta") {
        std::string delta;
        if (!jsonGetString(evObj, "text", delta) || delta.empty()) return;
        zeratulTurnStatus_ = "running";
        zeratulActivity_ = "Reasoning · Local Zeratul...";
        if (!zeratulItems_.empty() && zeratulItems_.back().kind == ZeratulNodeKind::Thinking && zeratulItems_.back().isStreaming) {
            zeratulItems_.back().text += delta;
        } else {
            ZeratulItem th{};
            th.id = "th_" + std::to_string(seq);
            th.kind = ZeratulNodeKind::Thinking;
            th.title = "Reasoning";
            th.text = delta;
            th.expanded = false;
            th.expandAnim = 0.0f;
            th.isStreaming = true;
            th.startedAt = simClock_;
            zeratulItems_.push_back(std::move(th));
        }
    } else if (tag == "Delta") {
        std::string delta;
        if (!jsonGetString(evObj, "text", delta) || delta.empty()) return;
        for (auto &it : zeratulItems_) {
            if (it.kind == ZeratulNodeKind::Thinking) it.isStreaming = false;
        }
        zeratulTurnStatus_ = "running";
        zeratulActivity_ = "Streaming · Zeratul...";
        if (!zeratulItems_.empty() && zeratulItems_.back().kind == ZeratulNodeKind::Assistant && zeratulItems_.back().isStreaming) {
            zeratulItems_.back().text += delta;
        } else {
            ZeratulItem a{};
            a.id = "a_" + std::to_string(seq);
            a.kind = ZeratulNodeKind::Assistant;
            a.title = "Zeratul · Local CUDA";
            a.text = delta;
            a.isStreaming = true;
            a.startedAt = simClock_;
            zeratulItems_.push_back(std::move(a));
        }
        uint32_t dLines = static_cast<uint32_t>(std::count(delta.begin(), delta.end(), '\n'));
        uint32_t estH = static_cast<uint32_t>(std::max<size_t>(28, zeratulItems_.back().text.size() / 3 + 28));
        appendTailDelta(static_cast<uint32_t>(delta.size()), dLines, estH);
        isFollowingTail_ = cui3d_bridge_zeratul_scroll_follow_next(isFollowingTail_, true, CUI3D_SCROLL_EVT_STREAM_DELTA);
    } else if (tag == "ToolCall" || tag == "ToolStart") {
        std::string tName, summary;
        jsonGetString(evObj, "toolName", tName);
        if (tName.empty()) jsonGetString(evObj, "name", tName);
        jsonGetString(evObj, "summary", summary);
        ZeratulItem ti{};
        ti.id = "tl_" + std::to_string(seq);
        ti.kind = ZeratulNodeKind::Tool;
        ti.title = tName.empty() ? "Tool" : tName;
        ti.text = summary;
        ti.expanded = false;
        ti.expandAnim = 0.0f;
        ti.isStreaming = true;
        ti.startedAt = simClock_;
        zeratulItems_.push_back(std::move(ti));
    } else if (tag == "ToolResult") {
        for (auto it = zeratulItems_.rbegin(); it != zeratulItems_.rend(); ++it) {
            if (it->kind == ZeratulNodeKind::Tool && it->isStreaming) {
                it->isStreaming = false;
                std::string out;
                if (jsonGetString(evObj, "output", out) && !out.empty()) {
                    if (!it->text.empty()) it->text += "\n";
                    it->text += out.substr(0, 600);
                }
                break;
            }
        }
    } else if (tag == "Done") {
        std::string fullText;
        jsonGetString(evObj, "text", fullText);
        if (!zeratulItems_.empty() && zeratulItems_.back().kind == ZeratulNodeKind::Assistant) {
            if (!fullText.empty() && fullText.size() >= zeratulItems_.back().text.size()) {
                zeratulItems_.back().text = fullText;
            }
            zeratulItems_.back().isStreaming = false;
        } else if (!fullText.empty()) {
            ZeratulItem a{};
            a.id = "a_done_" + std::to_string(seq);
            a.kind = ZeratulNodeKind::Assistant;
            a.title = "Zeratul · Local CUDA";
            a.text = fullText;
            a.isStreaming = false;
            a.startedAt = simClock_;
            zeratulItems_.push_back(std::move(a));
        }
        size_t finalLen = !fullText.empty() ? fullText.size() : (zeratulItems_.empty() ? 40 : zeratulItems_.back().text.size());
        commitTailDraft(static_cast<uint32_t>(std::max<size_t>(44, finalLen / 3 + 44)), 28u);
        zeratulTurnStatus_ = "idle";
        zeratulActivity_.clear();
    }
}

// ---------------------------------------------------------------------------
// Composer Editing (UTF-8 aware cursor + selection)
// ---------------------------------------------------------------------------

static size_t prevUtf8Char(const std::string &s, size_t idx) {
    if (idx == 0) return 0;
    size_t i = idx - 1;
    while (i > 0 && (static_cast<unsigned char>(s[i]) & 0xC0) == 0x80) --i;
    return i;
}

static size_t nextUtf8Char(const std::string &s, size_t idx) {
    if (idx >= s.size()) return s.size();
    size_t i = idx + 1;
    while (i < s.size() && (static_cast<unsigned char>(s[i]) & 0xC0) == 0x80) ++i;
    return i;
}

void DesktopEngine::composerInsertText(const std::string &utf8) {
    if (utf8.empty()) return;
    size_t lo = std::min(composerCursor_, composerAnchor_);
    size_t hi = std::max(composerCursor_, composerAnchor_);
    if (lo != hi) {
        composerText_.erase(lo, hi - lo);
        composerCursor_ = lo;
    }
    composerText_.insert(composerCursor_, utf8);
    composerCursor_ += utf8.size();
    composerAnchor_ = composerCursor_;
    composerSuggestion_.clear();
    lastCaretActivityAt_ = simClock_;
    updateSlashMenuForComposer();
}

void DesktopEngine::composerBackspace() {
    size_t lo = std::min(composerCursor_, composerAnchor_);
    size_t hi = std::max(composerCursor_, composerAnchor_);
    if (lo != hi) {
        composerText_.erase(lo, hi - lo);
        composerCursor_ = composerAnchor_ = lo;
    } else if (composerCursor_ > 0) {
        size_t prev = prevUtf8Char(composerText_, composerCursor_);
        composerText_.erase(prev, composerCursor_ - prev);
        composerCursor_ = composerAnchor_ = prev;
    }
    if (composerText_.empty()) composerScrollX_ = 0.0f;
    lastCaretActivityAt_ = simClock_;
    updateSlashMenuForComposer();
}

void DesktopEngine::composerDeleteForward() {
    size_t lo = std::min(composerCursor_, composerAnchor_);
    size_t hi = std::max(composerCursor_, composerAnchor_);
    if (lo != hi) {
        composerText_.erase(lo, hi - lo);
        composerCursor_ = composerAnchor_ = lo;
    } else if (composerCursor_ < composerText_.size()) {
        size_t nxt = nextUtf8Char(composerText_, composerCursor_);
        composerText_.erase(composerCursor_, nxt - composerCursor_);
    }
    lastCaretActivityAt_ = simClock_;
    updateSlashMenuForComposer();
}

void DesktopEngine::composerMoveCursor(int dir, bool select, bool toEdge) {
    if (toEdge) {
        composerCursor_ = (dir < 0) ? 0 : composerText_.size();
    } else if (dir < 0) {
        composerCursor_ = prevUtf8Char(composerText_, composerCursor_);
    } else if (dir > 0) {
        composerCursor_ = nextUtf8Char(composerText_, composerCursor_);
    }
    if (!select) composerAnchor_ = composerCursor_;
    lastCaretActivityAt_ = simClock_;
}

void DesktopEngine::composerSelectAll() {
    composerAnchor_ = 0;
    composerCursor_ = composerText_.size();
    lastCaretActivityAt_ = simClock_;
}

std::string DesktopEngine::composerSelectedText() const {
    size_t lo = std::min(composerCursor_, composerAnchor_);
    size_t hi = std::max(composerCursor_, composerAnchor_);
    return composerText_.substr(lo, hi - lo);
}

void DesktopEngine::composerClear() {
    composerText_.clear();
    composerCursor_ = 0;
    composerAnchor_ = 0;
    composerScrollX_ = 0.0f;
    lastCaretActivityAt_ = simClock_;
    updateSlashMenuForComposer();
}

bool DesktopEngine::composerAcceptSuggestion() {
    if (!composerText_.empty() || composerSuggestion_.empty()) return false;
    composerText_ = composerSuggestion_;
    composerCursor_ = composerAnchor_ = composerText_.size();
    composerSuggestion_.clear();
    lastCaretActivityAt_ = simClock_;
    return true;
}

void DesktopEngine::submitCurrentComposer() {
    std::string tr = trimCopy(composerText_);
    if (!tr.empty()) {
        composerClear();
        submitPrompt(tr);
    }
}

// ---------------------------------------------------------------------------
// Hit Testing & Interaction
// ---------------------------------------------------------------------------

void DesktopEngine::registerHit(HitKind kind, int index, float x, float y, float w, float h, const std::string &label, uint64_t idHash) {
    hitList_.push_back({kind, index, idHash, {x, y, w, h}, label});
}

RectF DesktopEngine::rectForHit(HitKind kind, int index, uint64_t idHash) const {
    for (auto it = hitList_.rbegin(); it != hitList_.rend(); ++it) {
        if (it->kind == kind && (index < 0 || it->index == index) && (idHash == 0 || it->idHash == idHash)) {
            return it->rect;
        }
    }
    return {};
}

HitEntry DesktopEngine::hitTest(float x, float y) const {
    for (auto it = hitList_.rbegin(); it != hitList_.rend(); ++it) {
        if (it->rect.contains(x, y)) return *it;
    }
    return {};
}

void DesktopEngine::handleHover(float x, float y, float viewportW) {
    if (sidebar_.isResizing) {
        sidebar_.widthPt = cui3d_desktop_bridge_sidebar_resize_from_pointer(x, viewportW);
        return;
    }
    if (zeronSuite_.splitDraggingSashNode >= 0 && static_cast<size_t>(zeronSuite_.splitDraggingSashNode) < zeronSuite_.splitNodes.size()) {
        auto &nd = zeronSuite_.splitNodes[static_cast<size_t>(zeronSuite_.splitDraggingSashNode)];
        bool isVert = (nd.kind == CUI3D_SPLIT_KIND_VERT);
        float origin = isVert ? zeronSuite_.splitViewportV4.y : zeronSuite_.splitViewportV4.x;
        float extent = isVert ? zeronSuite_.splitViewportV4.w : zeronSuite_.splitViewportV4.z;
        nd.ratio = cui3d_zeron_bridge_split_drag_ratio(origin, extent, isVert ? y : x);
        return;
    }
    hoveredHit_ = hitTest(x, y);
    if (activeScreen_ == DesktopScreen::MinimalChat && viewportW >= CUI3D_SIDEBAR_NARROW_VW_PT) {
        sidebar_.isPeeking = (cui3d_desktop_bridge_ergo_peek_step(
            sidebar_.openMode, x, y, 42.0f, sidebar_.widthPt, sidebar_.isPeeking ? 1u : 0u
        ) != 0u);
    } else {
        sidebar_.isPeeking = false;
    }
}

void DesktopEngine::handleMouseUp() {
    if (sidebar_.isResizing) {
        sidebar_.isResizing = false;
        saveLayoutAtomicSync();
    }
    zeronSuite_.splitDraggingSashNode = -1;
}

HitEntry DesktopEngine::handleClick(float x, float y, std::function<void(const std::string &)> setClipboard) {
    if (plugins_.modalOpen && plugins_.modalRect.w > 0.0f && !plugins_.modalRect.contains(x, y)) {
        closePluginsModal();
        return {};
    }
    HitEntry hit = hitTest(x, y);
    if (hit.kind == HitKind::ComposerInput) {
        composerFocused_ = true;
        lastCaretActivityAt_ = simClock_;
        return hit;
    }
    composerFocused_ = false;

    switch (hit.kind) {
        case HitKind::ThemePsionic: theme_ = DesktopTheme::Psionic; break;
        case HitKind::ThemeDarklit: theme_ = DesktopTheme::Darklit; break;
        case HitKind::ThemeArcade:  theme_ = DesktopTheme::Arcade; break;
        case HitKind::PermissionChip: {
            int next = (static_cast<int>(permissionMode_) + 1) % 4;
            permissionMode_ = static_cast<PermissionMode>(next);
            break;
        }
        case HitKind::ScreenOnboarding: startOnboarding(runMode_, false); break;
        case HitKind::ScreenChat:       enterMinimalChat(runMode_, false); break;
        case HitKind::ScreenWorkbench:  enterWorkbench(runMode_ == DesktopRunMode::Live); break;
        case HitKind::NewSession:       startFreshLiveSession(); break;
        case HitKind::StopTurn:         abortLiveTurn(); break;
        case HitKind::RefreshStack: {
            std::thread([this]() {
                auto st = client_.probeStackStatus();
                postUiTask([this, st]() { stackStatus_ = st; });
            }).detach();
            break;
        }
        case HitKind::Replay:           replayStream(); break;
        case HitKind::Pause:            streamPaused_ = !streamPaused_; break;
        case HitKind::DemoPrompt:       submitPrompt("Render 120 Hz OpenGL slabs with Coax springs"); break;
        case HitKind::DiffToggle:       toggleDiff(); break;
        case HitKind::CopyCode:
            if (setClipboard) setClipboard(kDemoCodeSnippet);
            copiedDemoAt_ = simClock_;
            break;
        case HitKind::AllowApproval:    setApprovalAction(1); break;
        case HitKind::DenyApproval:     setApprovalAction(2); break;
        case HitKind::ResetApproval:    setApprovalAction(3); break;
        case HitKind::VoiceRibbon:      toggleVoiceSpectrum(); break;
        case HitKind::LatestPill:
            isFollowingTail_ = cui3d_bridge_scroll_follow_next(isFollowingTail_, false, true, maxScrollY_ - scrollY_);
            scrollY_ = maxScrollY_;
            break;
        case HitKind::SendButton:
            if (!trimCopy(composerText_).empty()) {
                submitCurrentComposer();
            } else if (zeratulTurnStatus_ == "running") {
                abortLiveTurn();
            } else if (activeScreen_ == DesktopScreen::Workbench && !liveZeratulEnabled_) {
                replayStream();
            }
            break;
        case HitKind::OnboardingStep:       stepOnboardingPhase(); break;
        case HitKind::OnboardingReplay:     startOnboarding(runMode_, runMode_ == DesktopRunMode::Demo); break;
        case HitKind::OnboardingModeToggle: startOnboarding(runMode_ == DesktopRunMode::Demo ? DesktopRunMode::Live : DesktopRunMode::Demo, true); break;
        case HitKind::OnboardingEnter:      enterMinimalChat(runMode_, runMode_ == DesktopRunMode::Demo); break;
        case HitKind::MinimalChatReplay:    startOnboarding(runMode_, true); break;
        case HitKind::MinimalChatCopyCode:
            if (hit.index >= 0 && static_cast<size_t>(hit.index) < minimalCopySlots_.size()) {
                const auto &slot = minimalCopySlots_[static_cast<size_t>(hit.index)];
                if (setClipboard) setClipboard(slot.second);
                copiedCodeAt_[slot.first] = simClock_;
            }
            break;
        case HitKind::ZeratulToggle:
            if (hit.index >= 0 && static_cast<size_t>(hit.index) < zeratulItems_.size()) {
                zeratulItems_[static_cast<size_t>(hit.index)].expanded = !zeratulItems_[static_cast<size_t>(hit.index)].expanded;
            }
            break;
        case HitKind::ZeratulCopy:
            if (hit.index >= 0 && static_cast<size_t>(hit.index) < zeratulItems_.size()) {
                auto &it = zeratulItems_[static_cast<size_t>(hit.index)];
                if (setClipboard) setClipboard(it.text);
                it.copiedAt = simClock_;
            }
            break;
        case HitKind::StarterPrompt: {
            static const char *kStarters[3] = {
                "Give a crisp 3-bullet summary of this workspace and its current git branch.",
                "Run git status -sb and summarize any modified or untracked files.",
                "Confirm you are running as Local Zeratul on Linux CUDA."
            };
            if (hit.index >= 0 && hit.index < 3) submitPrompt(kStarters[hit.index]);
            break;
        }
        case HitKind::MinimalSidebarToggle:
            cycleSidebarOpenMode();
            break;
        case HitKind::MinimalSidebarResizeSash:
            sidebar_.isResizing = true;
            break;
        case HitKind::MinimalSidebarNav:
            if (hit.index == 0) {
                if (runMode_ == DesktopRunMode::Live) startFreshLiveSession();
                else startOnboarding(runMode_, true);
            } else if (hit.index == 1) {
                toggleCommandPalette();
            } else if (hit.index == 2) {
                if (isPluginEnabled("psionic/oa-tbench")) enterWorkbench(runMode_ == DesktopRunMode::Live);
            } else if (hit.index == 4) {
                togglePluginsModal();
            }
            break;
        case HitKind::MinimalSidebarTriage:
            if (hit.index >= 0 && hit.index < static_cast<int>(CUI3D_TRIAGE6_COUNT)) {
                sidebar_.triageFilter = static_cast<uint32_t>(hit.index);
                sidebar_.scrollY = 0.0f;
                saveLayoutAtomicSync();
            }
            break;
        case HitKind::MinimalSidebarRepoToggle: {
            auto it = sidebar_.repoHashToId.find(hit.idHash);
            if (it != sidebar_.repoHashToId.end()) {
                if (sidebar_.collapsedRepoIds.count(it->second) > 0) {
                    sidebar_.collapsedRepoIds.erase(it->second);
                } else {
                    sidebar_.collapsedRepoIds.insert(it->second);
                }
            }
            break;
        }
        case HitKind::MinimalSidebarMockRow: {
            auto it = sidebar_.sessionHashToId.find(hit.idHash);
            if (it != sidebar_.sessionHashToId.end()) {
                sidebar_.selectedMockSessionId = it->second;
                sidebar_.unreadIds.erase(it->second);
                sidebar_.historyHashToId[hit.idHash] = it->second;
                cui3d_desktop_bridge_ergo_history_push(&sidebar_.historyStack, hit.idHash);
            }
            break;
        }
        case HitKind::ErgoRailButton:
            if (hit.index == 0) startFreshLiveSession();
            else if (hit.index == 1) toggleCommandPalette();
            else if (hit.index == 2) { setWorkspaceMode(CUI3D_WORKSPACE_MODE_CODE); sidebar_.openMode = CUI3D_SIDEBAR_OPEN_EXPANDED; sidebar_.isOpen = true; }
            else if (hit.index == 3) { setWorkspaceMode(CUI3D_WORKSPACE_MODE_WORKBENCH); sidebar_.openMode = CUI3D_SIDEBAR_OPEN_EXPANDED; sidebar_.isOpen = true; }
            else if (hit.index == 4) toggleSettingsSubnav();
            break;
        case HitKind::ErgoHistoryBack:
            navigateSessionHistoryBack();
            break;
        case HitKind::ErgoHistoryForward:
            navigateSessionHistoryForward();
            break;
        case HitKind::ErgoModeSwitch:
            setWorkspaceMode(static_cast<uint32_t>(std::max(0, hit.index)));
            break;
        case HitKind::ErgoRowOverflowBtn: {
            auto it = sidebar_.sessionHashToId.find(hit.idHash);
            if (it != sidebar_.sessionHashToId.end()) {
                sidebar_.overflowSessionId = (sidebar_.overflowSessionId == it->second) ? "" : it->second;
                sidebar_.overflowAnchorX = x + 6.0f;
                sidebar_.overflowAnchorY = y;
            }
            break;
        }
        case HitKind::ErgoRowOverflowAct: {
            auto it = sidebar_.sessionHashToId.find(hit.idHash);
            std::string sid = (it != sidebar_.sessionHashToId.end()) ? it->second : sidebar_.overflowSessionId;
            sidebar_.overflowSessionId.clear();
            if (!sid.empty()) {
                if (hit.index == 0) {
                    sidebar_.renamingSessionId = sid;
                    sidebar_.renameDraft = sidebar_.renamedTitles.count(sid) ? sidebar_.renamedTitles[sid] : sid;
                } else if (hit.index == 1) {
                    if (sidebar_.pinnedIds.count(sid)) sidebar_.pinnedIds.erase(sid);
                    else sidebar_.pinnedIds.insert(sid);
                } else if (hit.index == 2) {
                    if (sidebar_.archivedIds.count(sid)) sidebar_.archivedIds.erase(sid);
                    else { sidebar_.archivedIds.insert(sid); sidebar_.pinnedIds.erase(sid); }
                } else if (hit.index == 3) {
                    sidebar_.deletedIds.insert(sid);
                    sidebar_.pinnedIds.erase(sid);
                    sidebar_.archivedIds.erase(sid);
                }
                saveLayoutAtomicSync();
            }
            break;
        }
        case HitKind::ErgoSettingsItem:
            sidebar_.settingsSection = static_cast<uint32_t>(std::max(0, hit.index));
            saveLayoutAtomicSync();
            break;
        case HitKind::ErgoSettingsClose:
            sidebar_.settingsOpen = false;
            sidebar_.settingsSubnavRect = {};
            break;
        case HitKind::MinimalSidebarThemeCycle:
            if (theme_ == DesktopTheme::Psionic) theme_ = DesktopTheme::Darklit;
            else if (theme_ == DesktopTheme::Darklit) theme_ = DesktopTheme::Arcade;
            else theme_ = DesktopTheme::Psionic;
            break;
        case HitKind::ZeronCmdScopeTab:
            setCommandPaletteScope(static_cast<uint32_t>(std::max(0, hit.index)));
            break;
        case HitKind::ZeronCmdPaletteRow:
            executeCommandPaletteRow(hit.index);
            break;
        case HitKind::ZeronSlashCommandRow:
            applySlashCommandSelection(hit.index, false);
            break;
        case HitKind::ZeronSidebarTab:
            setSidebarTab(hit.index);
            break;
        case HitKind::ZeronFileTreeRow:
            if (hit.index >= 0 && static_cast<size_t>(hit.index) < zeronSuite_.ftEntries.size()) {
                auto &ent = zeronSuite_.ftEntries[static_cast<size_t>(hit.index)];
                zeronSuite_.ftSelectedPath = zeronSuite_.ftPaths[static_cast<size_t>(hit.index)];
                if (ent.is_dir != 0u) {
                    ent.expanded = (ent.expanded != 0u) ? 0u : 1u;
                } else {
                    zeronSuite_.diffOpen = true;
                    populateZeronDiffViewer();
                }
            }
            break;
        case HitKind::ZeronDiffToggle:
            toggleZeronDiffViewer();
            break;
        case HitKind::ZeronDiffModeToggle:
            toggleZeronDiffMode();
            break;
        case HitKind::ZeronDiffClose:
            zeronSuite_.diffOpen = false;
            zeronSuite_.diffPanelRect = {};
            break;
        case HitKind::ZeronSplitToggle:
            toggleZeronSplitPanes();
            break;
        case HitKind::ZeronSplitSash:
            zeronSuite_.splitDraggingSashNode = hit.index;
            break;
        case HitKind::ZeronSplitPaneFocus:
            zeronSuite_.splitFocusedPaneId = static_cast<uint32_t>(std::max(1, hit.index));
            break;
        case HitKind::PluginsOpenButton:
            togglePluginsModal();
            break;
        case HitKind::PluginsModalClose:
            closePluginsModal();
            break;
        case HitKind::PluginsDisableAll:
            disableAllPlugins();
            break;
        case HitKind::PluginsResetDefaults:
            resetDefaultPlugins();
            break;
        case HitKind::PluginsFilterTab:
            setPluginsModalFilter(hit.index);
            break;
        case HitKind::PluginToggleRow: {
            auto items = filteredPluginDescriptors();
            if (hit.index >= 0 && static_cast<size_t>(hit.index) < items.size()) {
                togglePlugin(items[static_cast<size_t>(hit.index)].id);
            }
            break;
        }
        default: break;
    }
    return hit;
}

void DesktopEngine::handleScroll(float deltaY, float x, float y, float) {
    if (plugins_.modalOpen && plugins_.modalRect.contains(x, y)) {
        if (plugins_.modalMaxScrollY > 0.5f) {
            plugins_.modalScrollY = std::clamp(plugins_.modalScrollY - deltaY * 32.0f, 0.0f, plugins_.modalMaxScrollY);
        }
        return;
    }
    if (activeScreen_ == DesktopScreen::MinimalChat) {
        if (zeronSuite_.diffOpen && zeronSuite_.diffPanelRect.contains(x, y)) {
            zeronSuite_.diffScrollY = std::clamp<int64_t>(zeronSuite_.diffScrollY - static_cast<int64_t>(deltaY * 32.0f), 0, zeronSuite_.diffMaxScrollY);
            return;
        }
        if (sidebar_.openAnim > 0.5f && sidebar_.scrollAreaRect.contains(x, y)) {
            if (sidebar_.activeTab == 1) {
                if (zeronSuite_.ftMaxScrollY > 0.5f) {
                    zeronSuite_.ftScrollY = std::clamp(zeronSuite_.ftScrollY - deltaY * 32.0f, 0.0f, zeronSuite_.ftMaxScrollY);
                }
                return;
            }
            if (sidebar_.maxScrollY > 0.5f) {
                sidebar_.scrollY = std::clamp(sidebar_.scrollY - deltaY * 32.0f, 0.0f, sidebar_.maxScrollY);
            }
            return;
        }
        auto step = cui3d_desktop_bridge_activity_inner_scroll_step(
            0.0f, 0.0f, 0u,
            minimalScrollY_, minimalMaxScrollY_, minimalFollowTail_ ? 1u : 0u,
            deltaY * 32.0f
        );
        minimalScrollY_ = step.outer_scroll;
        minimalFollowTail_ = (step.outer_following_tail != 0u);
    } else if (activeScreen_ == DesktopScreen::Workbench) {
        scrollY_ = std::clamp(scrollY_ - deltaY * 32.0f, 0.0f, maxScrollY_);
        bool scrolledUp = deltaY > 0.1f;
        isFollowingTail_ = cui3d_bridge_scroll_follow_next(isFollowingTail_, scrolledUp, false, maxScrollY_ - scrollY_);
    }
}

// ---------------------------------------------------------------------------
// Text & Geometry Rendering Helpers
// ---------------------------------------------------------------------------

static void pushSlab(
    std::vector<SlabInstance> &slabs,
    float x, float y, float w, float h,
    const Vec4 &clip, const Vec4 &fill, const Vec4 &accent,
    float radius, float bevel, float press, float kind,
    float ex0 = 0.0f, float ex1 = 0.0f, float ex2 = 0.0f, float ex3 = 0.0f
) {
    if (slabs.size() >= GlRenderer::kMaxSlabs) return;
    slabs.push_back({
        {x, y, w, h},
        clip,
        fill,
        accent,
        {radius, bevel, press, kind},
        {ex0, ex1, ex2, ex3},
    });
}

void DesktopEngine::pushText(
    const std::string &text, float x, float y, FontStyle style,
    const Vec4 &color, const Vec4 &clip,
    std::vector<GlyphInstance> &glyphs,
    float liftPt
) {
    Vec4 drawCol = modalOccludeDim_
        ? Vec4{color.x, color.y, color.z, color.w * 0.34f}
        : color;
    float cx = x;
    size_t pos = 0;
    while (pos < text.size() && glyphs.size() < GlRenderer::kMaxGlyphs) {
        uint32_t cp = nextUtf8Codepoint(text, pos);
        const GlyphEntry &e = atlas_.entry(cp, style);
        if (e.sizePt.x > 0.0f && e.sizePt.y > 0.0f) {
            float gx = std::floor((cx + e.bearingPt.x) * dpr_ + 0.5f) / dpr_;
            float gy = std::floor((y - e.bearingPt.y - liftPt) * dpr_ + 0.5f) / dpr_;
            bool occluded = false;
            if (modalOccludeActive_) {
                float gx2 = gx + e.sizePt.x;
                float gy2 = gy + e.sizePt.y;
                if (gx2 > modalOccludeRect_.x && gx < modalOccludeRect_.z &&
                    gy2 > modalOccludeRect_.y && gy < modalOccludeRect_.w) {
                    occluded = true;
                }
            }
            if (!occluded) {
                glyphs.push_back({
                    {gx, gy, e.sizePt.x, e.sizePt.y},
                    e.uvRect,
                    drawCol,
                    clip,
                });
            }
        }
        cx += e.advancePt;
    }
}

// ---------------------------------------------------------------------------
// Frame Tick & 3-Pass Draw List Generation
// ---------------------------------------------------------------------------

void DesktopEngine::prepareFrame(
    float viewportW,
    float viewportH,
    float rawDt,
    Cui3dUniforms &outUniforms,
    std::vector<SlabInstance> &outSlabs,
    std::vector<GlyphInstance> &outGlyphs,
    bool &outUseOnboardingBackdrop
) {
    pollPendingAsyncCallbacks();

    float dt = std::clamp(rawDt, 0.001f, 0.05f);
    simClock_ += static_cast<double>(dt);

    float vw = std::max(viewportW, 320.0f);
    float vh = std::max(viewportH, 240.0f);

    // Pull canonical theme tokens from #authority Coax C11!
    cui3d_theme_globals_t tg = cui3d_bridge_theme_globals(
        static_cast<uint32_t>(theme_),
        vw * dpr_,
        vh * dpr_,
        dpr_,
        static_cast<float>(simClock_),
        dt,
        reducedMotion_ ? 1u : 0u,
        voiceSpectrumLive_ ? 0.82f : 0.12f
    );

    Vec4 cGround{0.0f, 0.0f, 0.0f, 1.0f};
    Vec4 cCard{0.042f, 0.047f, 0.058f, 0.92f};
    Vec4 cCardUser{0.058f, 0.072f, 0.095f, 0.92f};
    Vec4 cWell{0.020f, 0.024f, 0.032f, 0.96f};
    Vec4 cBtn{0.068f, 0.078f, 0.098f, 0.92f};
    Vec4 cBtnPrim{0.055f, 0.165f, 0.245f, 0.96f};
    Vec4 cInk{tg.ink_primary.x, tg.ink_primary.y, tg.ink_primary.z, 1.0f};
    Vec4 cMuted{tg.ink_muted.x, tg.ink_muted.y, tg.ink_muted.z, 1.0f};
    Vec4 cAccent{tg.accent_tint.x, tg.accent_tint.y, tg.accent_tint.z, 1.0f};
    Vec4 cIce{0.92f, 0.96f, 1.0f, 1.0f};
    Vec4 cOk{tg.sem_ok.x, tg.sem_ok.y, tg.sem_ok.z, 1.0f};
    Vec4 cWarn{tg.sem_warn.x, tg.sem_warn.y, tg.sem_warn.z, 1.0f};
    Vec4 cAlert{tg.sem_alert.x, tg.sem_alert.y, tg.sem_alert.z, 1.0f};

    if (theme_ == DesktopTheme::Darklit) {
        cGround   = {0.000f, 0.000f, 0.000f, 1.0f};
        cCard     = {0.048f, 0.050f, 0.055f, 0.94f};
        cCardUser = {0.068f, 0.072f, 0.080f, 0.94f};
        cWell     = {0.022f, 0.024f, 0.028f, 0.96f};
        cBtn      = {0.078f, 0.082f, 0.090f, 0.94f};
        cBtnPrim  = {0.110f, 0.125f, 0.155f, 0.96f};
    } else if (theme_ == DesktopTheme::Arcade) {
        cGround   = {0.008f, 0.004f, 0.020f, 1.0f};
        cCard     = {0.052f, 0.036f, 0.085f, 0.92f};
        cCardUser = {0.085f, 0.048f, 0.120f, 0.92f};
        cWell     = {0.024f, 0.016f, 0.045f, 0.96f};
        cBtn      = {0.090f, 0.058f, 0.145f, 0.92f};
        cBtnPrim  = {0.145f, 0.080f, 0.240f, 0.96f};
    }

    // Step Coax spring physics for diff card
    float diffTarget = diffExpanded_ ? 1.0f : 0.0f;
    if (reducedMotion_) {
        diffExpandAnim_ = diffTarget;
        diffExpandVel_ = 0.0f;
    } else {
        auto sp = cui3d_bridge_spring_step(diffExpandAnim_, diffExpandVel_, diffTarget, 320.0f, 28.0f, dt);
        diffExpandAnim_ = std::clamp(sp.pos, 0.0f, 1.0f);
        diffExpandVel_ = sp.vel;
    }

    // Step Coax springs for collapsible Zeratul items
    for (auto &it : zeratulItems_) {
        float tgt = it.expanded ? 1.0f : 0.0f;
        auto sp = cui3d_bridge_spring_step(it.expandAnim, it.expandVel, tgt, 320.0f, 28.0f, dt);
        it.expandAnim = std::clamp(sp.pos, 0.0f, 1.0f);
        it.expandVel = sp.vel;
    }

    // Tick onboarding springs & auto-stepper via Coax C11 `composer_chrome.coax`
    if (activeScreen_ == DesktopScreen::Onboarding) {
        for (auto &ph : onboardingPhases_) {
            auto pop = cui3d_desktop_bridge_onboarding_pop_step(
                ph.checkPopAnim, ph.checkPopVel, 0.0f,
                static_cast<uint32_t>(ph.status), dt, reducedMotion_ ? 1u : 0u
            );
            ph.checkPopAnim = pop.check_pop_anim;
            ph.checkPopVel = pop.check_pop_vel;
            if (ph.status == OnboardingStatus::Loading && runMode_ == DesktopRunMode::Demo) {
                int ms = std::max(1, static_cast<int>((simClock_ - ph.startedAt) * 1000.0));
                ph.telemetry = std::to_string(ms) + "ms";
            }
        }
        if (onboardingAllDone()) {
            if (onboardingAllDoneAt_ < 0.0) onboardingAllDoneAt_ = simClock_;
            if (onboardingAutoAdvance_) {
                if (onboardingTransitionStart_ < 0.0 && (simClock_ - onboardingAllDoneAt_) >= 0.65) {
                    onboardingTransitionStart_ = simClock_;
                }
                if (onboardingTransitionStart_ >= 0.0) {
                    float t = static_cast<float>(std::max(0.0, simClock_ - onboardingTransitionStart_)) / 0.50f;
                    float cl = std::min(1.0f, t);
                    onboardingTransitionProgress_ = 1.0f - std::pow(1.0f - cl, 3.0f);
                    if (cl >= 1.0f) {
                        enterMinimalChat(runMode_, runMode_ == DesktopRunMode::Demo);
                    }
                }
            }
        } else if (runMode_ == DesktopRunMode::Demo && onboardingAutoAdvance_) {
            int loadingIdx = -1;
            for (size_t i = 0; i < onboardingPhases_.size(); ++i) {
                if (onboardingPhases_[i].status == OnboardingStatus::Loading) { loadingIdx = static_cast<int>(i); break; }
            }
            if (loadingIdx >= 0) {
                if (simClock_ - onboardingPhases_[static_cast<size_t>(loadingIdx)].startedAt >= onboardingPhases_[static_cast<size_t>(loadingIdx)].demoDurationSec) {
                    stepOnboardingPhase();
                }
            } else if (simClock_ - onboardingStartedAt_ >= 0.45) {
                stepOnboardingPhase();
            }
        }
    }

    // Build uniforms
    outUniforms = {};
    outUniforms.viewportPt[0] = vw;
    outUniforms.viewportPt[1] = vh;
    outUniforms.time = static_cast<float>(simClock_);
    outUniforms.reducedMotion = reducedMotion_ ? 1.0f : 0.0f;
    outUniforms.accentR = cAccent.x;
    outUniforms.accentG = cAccent.y;
    outUniforms.accentB = cAccent.z;
    outUniforms.voiceEnergy = voiceSpectrumLive_ ? 0.72f : 0.14f;
    outUniforms.groundR = cGround.x;
    outUniforms.groundG = cGround.y;
    outUniforms.groundB = cGround.z;
    outUniforms.themeCode = static_cast<float>(static_cast<uint32_t>(theme_));
    for (int i = 0; i < 4; ++i) {
        outUniforms.voiceBars0[i] = -1.0f;
        outUniforms.voiceBars1[i] = -1.0f;
        outUniforms.voiceBars2[i] = -1.0f;
        outUniforms.voiceBars3[i] = -1.0f;
    }

    outSlabs.clear();
    outGlyphs.clear();
    hitList_.clear();
    outUseOnboardingBackdrop = (activeScreen_ == DesktopScreen::Onboarding && renderer_.ensureOnboardingBackdrop());

    switch (activeScreen_) {
        case DesktopScreen::Onboarding:
            renderOnboarding(vw, vh, cAccent, cIce, cInk, cMuted, cOk, cWarn, cBtn, cBtnPrim, outSlabs, outGlyphs);
            break;
        case DesktopScreen::MinimalChat:
            tickMinimalChatSidebar(dt);
            renderMinimalChat(vw, vh, cAccent, cIce, cInk, cMuted, cOk, cWarn, cAlert, cCard, cCardUser, cWell, cBtn, cBtnPrim, outSlabs, outGlyphs);
            break;
        case DesktopScreen::Workbench:
            renderWorkbench(vw, vh, cAccent, cIce, cInk, cMuted, cOk, cWarn, cAlert, cCard, cCardUser, cWell, cBtn, cBtnPrim, outSlabs, outGlyphs);
            break;
    }

    lastSlabCount_ = static_cast<int>(outSlabs.size());
    lastGlyphCount_ = static_cast<int>(outGlyphs.size());
}

// ---------------------------------------------------------------------------
// Screen 1: Onboarding (Matches macOS PureGpuOnboardingController.swift)
// ---------------------------------------------------------------------------

void DesktopEngine::renderOnboarding(
    float vw, float vh,
    const Vec4 &cAccent, const Vec4 &cIce, const Vec4 &cInk, const Vec4 &cMuted,
    const Vec4 &cOk, const Vec4 &cWarn, const Vec4 &cBtn, const Vec4 &cBtnPrim,
    std::vector<SlabInstance> &slabs, std::vector<GlyphInstance> &glyphs
) {
    Vec4 fullClip{0.0f, 0.0f, vw, vh};
    float fade = 1.0f - onboardingTransitionProgress_;
    float lift = -onboardingTransitionProgress_ * 18.0f;
    auto withFade = [fade](Vec4 c) -> Vec4 { c.w *= fade; return c; };

    Vec4 cIceF = withFade(cIce), cInkF = withFade(cInk), cMutedF = withFade(cMuted);
    Vec4 cAccentF = withFade(cAccent), cOkF = withFade(cOk), cWarnF = withFade(cWarn);

    if (onboardingTransitionProgress_ > 0.001f) {
        pushSlab(slabs, 0, 0, vw, vh, fullClip, {0, 0, 0, onboardingTransitionProgress_ * 0.96f}, cAccent, 0, 0, 0, 6);
    }

    // Top bar hairline
    float topH = 38.0f;
    pushSlab(slabs, 0, 0, vw, topH, fullClip, {0.035f, 0.040f, 0.052f, 0.64f}, cAccent, 0, 0, 0, 6);
    pushSlab(slabs, 0, topH - 1, vw, 1, fullClip, {1, 1, 1, 0.10f}, cAccent, 0, 0, 0, 6);

    float cardW = std::min(460.0f, std::max(vw - 72.0f, 360.0f));
    float headerH = 56.0f, progressH = 3.0f, rowH = 46.0f, footerH = 56.0f;
    float tableH = static_cast<float>(onboardingPhases_.size()) * rowH;
    float cardH = headerH + progressH + tableH + footerH;
    float cardX = std::floor((vw - cardW) * 0.5f);
    float cardY = std::floor(std::max(62.0f, (vh - cardH) * 0.5f + 8.0f)) + lift;

    bool allDone = onboardingAllDone();
    Vec4 cardAccent = allDone ? cOkF : cAccentF;
    pushSlab(slabs, cardX, cardY, cardW, cardH, fullClip, {0.031f, 0.035f, 0.046f, 0.84f * fade}, cardAccent, 16, 0.90f, 0, 0, 0, 0, (allDone ? 0.66f : 0.48f) * fade);

    // Header: Brand Emblem + Title + Mode Pill + Counter
    float iconX = cardX + 20.0f, iconY = cardY + (headerH - 26.0f) * 0.5f;
    pushSlab(slabs, iconX, iconY, 26, 26, fullClip, {0.01f, 0.03f, 0.08f, fade}, cAccentF, 7, 0.6f, 0, 9, 0, 0, 0.40f * fade);
    pushText(allDone ? "Ready" : "Zeratul", iconX + 36.0f, cardY + 34.0f, FontStyle::SansTitle, cIceF, fullClip, glyphs);

    std::string countStr = std::to_string(onboardingCompletedCount()) + "/" + std::to_string(onboardingPhases_.size());
    float countW = atlas_.measureWidth(countStr, FontStyle::MonoBold) + 16.0f;
    float countX = cardX + cardW - 20.0f - countW;
    float countY = cardY + (headerH - 24.0f) * 0.5f;
    pushSlab(slabs, countX, countY, countW, 24, fullClip, {0.04f, 0.05f, 0.07f, 0.90f * fade}, cardAccent, 7, 0.4f, 0, 6, 0, 0, 0.34f * fade);
    pushText(countStr, countX + 8.0f, countY + 16.0f, FontStyle::MonoBold, allDone ? cOkF : cIceF, fullClip, glyphs);

    std::string modeStr = (runMode_ == DesktopRunMode::Demo) ? "Demo" : "Live";
    float modeW = atlas_.measureWidth(modeStr, FontStyle::SansSmall) + 18.0f;
    float modeX = countX - 8.0f - modeW;
    float modeHov = (hoveredHit_.kind == HitKind::OnboardingModeToggle) ? 0.30f : 0.0f;
    pushSlab(slabs, modeX, countY, modeW, 24, fullClip, withFade(cBtn), cAccentF, 7, 0.55f, modeHov, 2, 0, 0, 0.40f * fade);
    pushText(modeStr, modeX + 9.0f, countY + 16.0f, FontStyle::SansSmall, cIceF, fullClip, glyphs);
    registerHit(HitKind::OnboardingModeToggle, 0, modeX, countY, modeW, 24, "Switch mode");

    // Progress rail
    float progFrac = 0.0f;
    for (const auto &p : onboardingPhases_) {
        if (p.status == OnboardingStatus::Done || p.status == OnboardingStatus::Fallback) progFrac += 1.0f;
        else if (p.status == OnboardingStatus::Loading) progFrac += 0.42f;
    }
    progFrac = std::min(1.0f, progFrac / std::max<float>(1.0f, static_cast<float>(onboardingPhases_.size())));
    float progY = cardY + headerH;
    pushSlab(slabs, cardX + 1, progY, cardW - 2, progressH, fullClip, {0.10f, 0.12f, 0.16f, 0.72f * fade}, cAccentF, 0, 0, 0, 6);
    float fillW = (cardW - 2.0f) * progFrac;
    if (fillW > 1.0f) {
        pushSlab(slabs, cardX + 1, progY, fillW, progressH, fullClip, cardAccent, cardAccent, 0, 0, 0, 6);
    }

    // 6 Checklist Rows
    float rowY = progY + progressH;
    for (size_t idx = 0; idx < onboardingPhases_.size(); ++idx) {
        const auto &ph = onboardingPhases_[idx];
        bool isLoading = (ph.status == OnboardingStatus::Loading);
        bool isDone = (ph.status == OnboardingStatus::Done);
        bool isFallback = (ph.status == OnboardingStatus::Fallback);

        Vec4 rowFill{0.055f, 0.062f, 0.078f, ((idx % 2 == 1) ? 0.26f : 0.10f) * fade};
        if (isLoading) rowFill = {cAccent.x * 0.16f, cAccent.y * 0.16f, cAccent.z * 0.16f, 0.56f * fade};
        else if (isDone) rowFill = {0.032f, 0.065f, 0.048f, 0.22f * fade};
        pushSlab(slabs, cardX + 1, rowY, cardW - 2, rowH, fullClip, rowFill, isLoading ? cAccentF : cOkF, 0, 0, 0, 6);

        if (isLoading) {
            pushSlab(slabs, cardX + 1, rowY + 6, 3, rowH - 12, fullClip, cAccentF, cAccentF, 1.5f, 0, 0, 6);
        }
        if (idx + 1 < onboardingPhases_.size()) {
            pushSlab(slabs, cardX + 16, rowY + rowH - 1, cardW - 32, 1, fullClip, {1, 1, 1, 0.065f * fade}, cAccentF, 0, 0, 0, 6);
        }

        // Kind 10 status indicator
        Vec4 indFill{0.025f, 0.028f, 0.038f, 0.85f * fade}, indAcc{0.42f, 0.48f, 0.58f, fade};
        if (isLoading) { indFill = {0.08f, 0.14f, 0.20f, 0.90f * fade}; indAcc = cAccentF; }
        else if (isDone) { indFill = {0.03f, 0.12f, 0.07f, 0.95f * fade}; indAcc = {0.18f, 0.84f, 0.44f, fade}; }
        else if (isFallback) { indFill = {0.14f, 0.10f, 0.03f, 0.95f * fade}; indAcc = cWarnF; }
        pushSlab(slabs, cardX + 20, rowY + (rowH - 20) * 0.5f, 20, 20, fullClip, indFill, indAcc, 5, 0, 0, 10, static_cast<float>(ph.status), ph.checkPopAnim, 0);

        // Kind 11 subsystem icon
        Vec4 iconCol = isLoading ? cAccentF : (isDone ? cIceF : (isFallback ? cWarnF : cMutedF));
        pushSlab(slabs, cardX + 56, rowY + (rowH - 19) * 0.5f, 19, 19, fullClip, {0.18f, 0.22f, 0.28f, fade}, iconCol, 0, 0, 0, 11, ph.iconIndex, (isLoading || isDone) ? 1.0f : 0.0f, 0);

        Vec4 tCol = (ph.status == OnboardingStatus::Pending) ? Vec4{cInkF.x, cInkF.y, cInkF.z, 0.68f * fade} : cIceF;
        pushText(ph.title, cardX + 88, rowY + 28.0f, FontStyle::SansBold, tCol, fullClip, glyphs);

        if (!ph.telemetry.empty()) {
            float tw = atlas_.measureWidth(ph.telemetry, FontStyle::MonoStat);
            Vec4 telCol = isDone ? Vec4{0.34f, 0.88f, 0.54f, fade} : (isLoading ? cAccentF : (isFallback ? cWarnF : cMutedF));
            float pw = tw + 16.0f, px = cardX + cardW - 20.0f - pw, py = rowY + (rowH - 21.0f) * 0.5f;
            Vec4 pBg = isDone ? Vec4{0.04f, 0.14f, 0.08f, 0.72f * fade} : Vec4{0.04f, 0.11f, 0.16f, 0.76f * fade};
            pushSlab(slabs, px, py, pw, 21, fullClip, pBg, telCol, 6, 0, 0, 6, 0, 0, 0.34f * fade);
            pushText(ph.telemetry, px + 8.0f, py + 14.0f, FontStyle::MonoStat, telCol, fullClip, glyphs);
        }
        rowY += rowH;
    }

    // Footer buttons
    pushSlab(slabs, cardX + 1, rowY, cardW - 2, 1, fullClip, {1, 1, 1, 0.09f * fade}, cAccentF, 0, 0, 0, 6);
    float btnY = rowY + 12.0f, btnH = 32.0f, lx = cardX + 20.0f;

    if (runMode_ == DesktopRunMode::Demo && !onboardingAutoAdvance_ && !allDone) {
        float sw = atlas_.measureWidth("Step", FontStyle::SansButton) + 22.0f;
        pushSlab(slabs, lx, btnY, sw, btnH, fullClip, withFade(cBtn), cAccentF, 9, 0.6f, hoveredHit_.kind == HitKind::OnboardingStep ? 0.32f : 0.0f, 2, 0, 0, 0.45f * fade);
        pushText("Step", lx + 11.0f, btnY + 20.5f, FontStyle::SansButton, cIceF, fullClip, glyphs);
        registerHit(HitKind::OnboardingStep, 0, lx, btnY, sw, btnH, "Step");
        lx += sw + 8.0f;
    }

    float rw = atlas_.measureWidth("Replay", FontStyle::SansButton) + 22.0f;
    pushSlab(slabs, lx, btnY, rw, btnH, fullClip, withFade(cBtn), cAccentF, 9, 0.6f, hoveredHit_.kind == HitKind::OnboardingReplay ? 0.32f : 0.0f, 2, 0, 0, 0.34f * fade);
    pushText("Replay", lx + 11.0f, btnY + 20.5f, FontStyle::SansButton, cMutedF, fullClip, glyphs);
    registerHit(HitKind::OnboardingReplay, 0, lx, btnY, rw, btnH, "Replay");

    std::string ctaLbl = allDone ? (onboardingAutoAdvance_ ? "Opening..." : "Enter Psionic Code") : "Skip";
    float cw = atlas_.measureWidth(ctaLbl, FontStyle::SansButton) + 26.0f;
    float cx = cardX + cardW - 20.0f - cw;
    pushSlab(slabs, cx, btnY, cw, btnH, fullClip, withFade(allDone ? cBtnPrim : cBtn), allDone ? cAccentF : Vec4{0.50f, 0.56f, 0.66f, fade}, 9, 0.72f, hoveredHit_.kind == HitKind::OnboardingEnter ? 0.35f : 0.0f, 2, 0, 0, (allDone ? 0.78f : 0.36f) * fade);
    pushText(ctaLbl, cx + 13.0f, btnY + 20.5f, FontStyle::SansButton, allDone ? cIceF : cMutedF, fullClip, glyphs);
    registerHit(HitKind::OnboardingEnter, 0, cx, btnY, cw, btnH, ctaLbl);
}

// ---------------------------------------------------------------------------
// Composer Bar (Shared by Minimal Chat & Workbench)
// ---------------------------------------------------------------------------

void DesktopEngine::renderComposerBar(
    float x, float y, float w, float h,
    const Vec4 &fullClip,
    const Vec4 &cAccent, const Vec4 &cIce, const Vec4 &cInk, const Vec4 &cMuted,
    const Vec4 &cWell, const Vec4 &cBtnPrim,
    const std::string &placeholder,
    bool isRunning,
    std::vector<SlabInstance> &slabs, std::vector<GlyphInstance> &glyphs
) {
    float sendW = 84.0f;
    float wellW = std::max(140.0f, w - sendW - 10.0f);
    hitComposerRect_ = {x, y, wellW, h};

    pushSlab(slabs, x, y, wellW, h, fullClip, cWell, cAccent, 12, 0.65f, composerFocused_ ? 0.16f : 0.0f, 1, 0, 0, composerFocused_ ? 0.64f : 0.28f);
    registerHit(HitKind::ComposerInput, 0, x, y, wellW, h, "Ask Psionic Code");

    float textX = x + 14.0f;
    float textY = y + h * 0.5f + 5.0f;
    float innerW = std::max(40.0f, wellW - 28.0f);
    Vec4 textClip{x + 10.0f, y + 4.0f, x + wellW - 10.0f, y + h - 4.0f};

    std::string beforeCursor = composerText_.substr(0, std::min(composerCursor_, composerText_.size()));
    float caretXRel = atlas_.measureWidth(beforeCursor, FontStyle::SansBody);
    if (caretXRel - composerScrollX_ > innerW - 8.0f) {
        composerScrollX_ = caretXRel - (innerW - 8.0f);
    } else if (caretXRel - composerScrollX_ < 0.0f) {
        composerScrollX_ = std::max(0.0f, caretXRel - 16.0f);
    }
    if (composerText_.empty()) composerScrollX_ = 0.0f;

    // Selection highlight slab
    size_t selLo = std::min(composerCursor_, composerAnchor_);
    size_t selHi = std::max(composerCursor_, composerAnchor_);
    if (selLo != selHi && composerFocused_) {
        float x0 = textX - composerScrollX_ + atlas_.measureWidth(composerText_.substr(0, selLo), FontStyle::SansBody);
        float x1 = textX - composerScrollX_ + atlas_.measureWidth(composerText_.substr(0, selHi), FontStyle::SansBody);
        pushSlab(slabs, x0, y + 10.0f, std::max(2.0f, x1 - x0), h - 20.0f, textClip, {cAccent.x, cAccent.y, cAccent.z, 0.30f}, cAccent, 3, 0, 0, 6);
    }

    if (composerText_.empty()) {
        std::string hint = !composerSuggestion_.empty() ? (composerSuggestion_ + "  [Tab]") : placeholder;
        pushText(hint, textX, textY, FontStyle::SansBody, {cMuted.x, cMuted.y, cMuted.z, 0.68f}, textClip, glyphs);
    } else {
        pushText(composerText_, textX - composerScrollX_, textY, FontStyle::SansBody, cIce, textClip, glyphs);
    }

    // Pixel-snapped GPU caret
    float caretScreenX = std::floor((textX - composerScrollX_ + caretXRel) * dpr_ + 0.5f) / dpr_;
    lastComposerCaretRect_ = {caretScreenX, y + 10.0f, 2.0f, h - 20.0f};
    if (composerFocused_) {
        double sinceEdit = simClock_ - lastCaretActivityAt_;
        bool blinkOn = (sinceEdit < 0.5) || (std::fmod(simClock_, 1.0) < 0.58) || reducedMotion_;
        if (blinkOn) {
            pushSlab(slabs, lastComposerCaretRect_.x, lastComposerCaretRect_.y, lastComposerCaretRect_.w, lastComposerCaretRect_.h, textClip, cAccent, cAccent, 1, 0, 0, 6);
        }
    }

    // Send / Stop button
    float sx = x + wellW + 10.0f;
    std::string btnLbl = (isRunning && trimCopy(composerText_).empty()) ? "Stop" : "Send";
    float hov = (hoveredHit_.kind == HitKind::SendButton) ? 0.30f : 0.0f;
    pushSlab(slabs, sx, y, sendW, h, fullClip, cBtnPrim, cAccent, 11, 0.72f, hov, 2, 0, 0, 0.65f);
    float lw = atlas_.measureWidth(btnLbl, FontStyle::SansButton);
    pushText(btnLbl, sx + (sendW - lw) * 0.5f, y + h * 0.5f + 5.0f, FontStyle::SansButton, cIce, fullClip, glyphs);
    registerHit(HitKind::SendButton, 0, sx, y, sendW, h, btnLbl);
}

// ---------------------------------------------------------------------------
// Screen 2: Minimal Chat (Single-Column Live Local Zeratul + Demo Showcase)
// ---------------------------------------------------------------------------

static Vec4 syntaxColorFor(CodeColor c) {
    switch (c) {
        case CodeColor::Keyword:      return {0.30f, 0.78f, 0.99f, 1.0f};
        case CodeColor::TypeName:     return {0.68f, 0.74f, 0.99f, 1.0f};
        case CodeColor::FunctionName: return {0.72f, 0.91f, 0.99f, 1.0f};
        case CodeColor::StringLit:    return {0.34f, 0.88f, 0.54f, 1.0f};
        case CodeColor::NumberLit:    return {0.98f, 0.76f, 0.30f, 1.0f};
        case CodeColor::Comment:      return {0.44f, 0.50f, 0.58f, 1.0f};
        case CodeColor::Punct:        return {0.62f, 0.68f, 0.78f, 1.0f};
        case CodeColor::Plain:        return {0.91f, 0.94f, 0.98f, 1.0f};
    }
    return {0.91f, 0.94f, 0.98f, 1.0f};
}

void DesktopEngine::renderMinimalChat(
    float vw, float vh,
    const Vec4 &cAccent, const Vec4 &cIce, const Vec4 &cInk, const Vec4 &cMuted,
    const Vec4 &cOk, const Vec4 &cWarn, const Vec4 &cAlert, const Vec4 &cCard,
    const Vec4 &cCardUser, const Vec4 &cWell, const Vec4 &cBtn, const Vec4 &cBtnPrim,
    std::vector<SlabInstance> &slabs, std::vector<GlyphInstance> &glyphs
) {
    Vec4 fullClip{0, 0, vw, vh};
    minimalCopySlots_.clear();

    // Top bar
    float topH = 42.0f;
    pushSlab(slabs, 0, 0, vw, topH, fullClip, {0.038f, 0.043f, 0.054f, 0.94f}, cAccent, 0, 0, 0, 6);
    pushSlab(slabs, 0, topH - 1, vw, 1, fullClip, {1, 1, 1, 0.10f}, cAccent, 0, 0, 0, 6);

    // Sidebar toggle button + Brand emblem + title
    float togX = 12.0f;
    bool togHov = (hoveredHit_.kind == HitKind::MinimalSidebarToggle);
    pushSlab(slabs, togX, 9, 26, 24, fullClip, togHov ? cBtn : Vec4{0.22f, 0.74f, 0.97f, 0.08f}, cAccent, 6, 0.0f, togHov ? 0.25f : 0.0f, 12, 0, 0, sidebar_.isOpen ? 0.70f : 0.35f);
    pushSlab(slabs, togX + 6, 14, 14, 14, fullClip, {0, 0, 0, 0}, sidebar_.isOpen ? cIce : cMuted, 0, 0, 0, 15, 19.0f);
    registerHit(HitKind::MinimalSidebarToggle, 0, togX, 9, 26, 24, "Toggle sidebar");

    pushSlab(slabs, 46, 9, 24, 24, fullClip, {0.01f, 0.03f, 0.08f, 1.0f}, cAccent, 6, 0.5f, 0, 9, 0, 0, 0.4f);
    pushText("Psionic Code", 78, 26, FontStyle::SansBold, cIce, fullClip, glyphs);

    // Right controls (Zero-Core: show + New only when sidebar not expanded or Demo; Workbench only when oa-tbench ON)
    float rx = vw - 14.0f;
    bool showTopNew = (runMode_ == DesktopRunMode::Demo) || (sidebar_.openMode != CUI3D_SIDEBAR_OPEN_EXPANDED);
    if (showTopNew) {
        std::string actLbl = (runMode_ == DesktopRunMode::Live) ? "+ New" : "Replay";
        float actW = atlas_.measureWidth(actLbl, FontStyle::SansSmall) + 18.0f;
        rx -= actW;
        pushSlab(slabs, rx, 9, actW, 24, fullClip, cBtn, cAccent, 7, 0.45f, 0, 2, 0, 0, 0.30f);
        pushText(actLbl, rx + 9, 25, FontStyle::SansSmall, cIce, fullClip, glyphs);
        registerHit(runMode_ == DesktopRunMode::Live ? HitKind::NewSession : HitKind::MinimalChatReplay, 0, rx, 9, actW, 24, actLbl);
        rx -= 8.0f;
    }

    if (isPluginEnabled("psionic/oa-tbench")) {
        float wbW = atlas_.measureWidth("Workbench", FontStyle::SansSmall) + 18.0f;
        rx -= wbW;
        pushSlab(slabs, rx, 9, wbW, 24, fullClip, cBtn, cAccent, 7, 0.45f, hoveredHit_.kind == HitKind::ScreenWorkbench ? 0.30f : 0.0f, 2, 0, 0, 0.30f);
        pushText("Workbench", rx + 9, 25, FontStyle::SansSmall, cMuted, fullClip, glyphs);
        registerHit(HitKind::ScreenWorkbench, 0, rx, 9, wbW, 24, "Workbench");
        rx -= 8.0f;
    }

    if (isBareModelMode()) {
        std::string bareLbl = "Bare model · Plugins";
        float bareW = atlas_.measureWidth(bareLbl, FontStyle::SansSmall) + 18.0f;
        rx -= bareW;
        pushSlab(slabs, rx, 9, bareW, 24, fullClip, cBtn, cAccent, 7, 0.45f, hoveredHit_.kind == HitKind::PluginsOpenButton ? 0.30f : 0.0f, 2, 0, 0, 0.44f);
        pushText(bareLbl, rx + 9, 25, FontStyle::SansSmall, cIce, fullClip, glyphs);
        registerHit(HitKind::PluginsOpenButton, 0, rx, 9, bareW, 24, "Plugins");
    } else {
        std::string permLbl = permissionModeLabel();
        float permW = atlas_.measureWidth(permLbl, FontStyle::SansSmall) + 18.0f;
        rx -= permW;
        Vec4 permAcc = (permissionMode_ == PermissionMode::BypassPermissions) ? cOk : cWarn;
        pushSlab(slabs, rx, 9, permW, 24, fullClip, cBtn, permAcc, 7, 0.45f, hoveredHit_.kind == HitKind::PermissionChip ? 0.30f : 0.0f, 2, 0, 0, 0.44f);
        pushText(permLbl, rx + 9, 25, FontStyle::SansSmall, permAcc, fullClip, glyphs);
        registerHit(HitKind::PermissionChip, 0, rx, 9, permW, 24, "Permission mode");
    }

    // Centered canvas column via shared Coax C11 `sidebar_ergonomics.coax` (zero chat shift on hover-peek!)
    float resAnim = (sidebar_.openMode == CUI3D_SIDEBAR_OPEN_EXPANDED) ? sidebar_.openAnim : ((sidebar_.openMode == CUI3D_SIDEBAR_OPEN_RAIL) ? 1.0f : 0.0f);
    cui3d_canvas_col_t canvasCol = cui3d_desktop_bridge_ergo_canvas_col(
        vw, sidebar_.openMode, sidebar_.widthPt, resAnim, 740.0f
    );
    // Top-bar Wave C12 < > history arrows + [Chat | Code | Workbench] mode switcher (Zero-Core gated!)
    if (isPluginEnabled("psionic/desktop-files") || isPluginEnabled("psionic/oa-tbench")) {
        cui3d_palette_t pal = cui3d_desktop_bridge_palette(CUI3D_CORE_THEME_PSIONIC_UNN);
        cui3d_core_v4_t fcV4{0.0f, 0.0f, vw, vh};
        cui3d_frame_cursors_t eCur{};
        cui3d_core_slab_header_t eHdr{};
        sidebar_.coaxFrameSeq++;
        cui3d_bridge_frame_begin(&eCur, &eHdr, sidebar_.coaxFrameSeq, 1u);
        uint32_t winAct = windowIsActive_ ? 1u : 0u;
        float nx = cui3d_desktop_bridge_ergo_emit_history_arrows(
            &eCur, &eHdr, sidebar_.coaxSlabs.data(), sidebar_.coaxSlabs.size(),
            sidebar_.coaxHits.data(), sidebar_.coaxHits.size(),
            sidebar_.coaxA11y.data(), sidebar_.coaxA11y.size(),
            sidebar_.coaxUtf8.data(), sidebar_.coaxUtf8.size(),
            pal, fcV4, 186.0f, 9.0f, 1.0f,
            cui3d_desktop_bridge_ergo_history_can_back(&sidebar_.historyStack),
            cui3d_desktop_bridge_ergo_history_can_forward(&sidebar_.historyStack),
            hoveredHit_.kind == HitKind::ErgoHistoryBack ? 1u : 0u,
            hoveredHit_.kind == HitKind::ErgoHistoryForward ? 1u : 0u,
            winAct
        );
        cui3d_desktop_bridge_ergo_emit_mode_switcher(
            &eCur, &eHdr, sidebar_.coaxSlabs.data(), sidebar_.coaxSlabs.size(),
            sidebar_.coaxTextRuns.data(), sidebar_.coaxTextRuns.size(),
            sidebar_.coaxHits.data(), sidebar_.coaxHits.size(),
            sidebar_.coaxA11y.data(), sidebar_.coaxA11y.size(),
            sidebar_.coaxUtf8.data(), sidebar_.coaxUtf8.size(),
            pal, fcV4, nx, 9.0f, 1.0f, sidebar_.workspaceMode,
            hoveredHit_.kind == HitKind::ErgoModeSwitch ? hoveredHit_.index : -1,
            atlas_.measureWidth("Chat", FontStyle::SansSmall),
            atlas_.measureWidth("Code", FontStyle::SansSmall),
            atlas_.measureWidth("Workbench", FontStyle::SansSmall),
            winAct
        );
        for (uint32_t i = 0; i < eCur.slab_count; ++i) {
            const auto &s = sidebar_.coaxSlabs[i];
            pushSlab(slabs, s.rect.x, s.rect.y, s.rect.z, s.rect.w, {s.clip_rect.x, s.clip_rect.y, s.clip_rect.z, s.clip_rect.w}, {s.fill_color.x, s.fill_color.y, s.fill_color.z, s.fill_color.w}, {s.accent_color.x, s.accent_color.y, s.accent_color.z, s.accent_color.w}, s.params.x, s.params.y, s.params.z, s.params.w, s.extra.x, s.extra.y, s.extra.z, s.extra.w);
        }
        for (uint32_t i = 0; i < eCur.text_run_count; ++i) {
            const auto &r = sidebar_.coaxTextRuns[i];
            if (r.utf8_len == 0 || r.utf8_offset + r.utf8_len > sidebar_.coaxUtf8.size()) continue;
            std::string txt(reinterpret_cast<const char *>(sidebar_.coaxUtf8.data() + r.utf8_offset), r.utf8_len);
            pushText(txt, r.x_pt, r.baseline_y_pt, static_cast<FontStyle>(r.style_id), {r.color.x, r.color.y, r.color.z, r.color.w}, {r.clip_rect.x, r.clip_rect.y, r.clip_rect.z, r.clip_rect.w}, glyphs);
        }
        for (uint32_t i = 0; i < eCur.hit_count; ++i) {
            const auto &h = sidebar_.coaxHits[i];
            HitKind hk = (h.target_kind == CUI3D_HIT_ERGO_HISTORY_BACK) ? HitKind::ErgoHistoryBack
                : (h.target_kind == CUI3D_HIT_ERGO_HISTORY_FWD ? HitKind::ErgoHistoryForward : HitKind::ErgoModeSwitch);
            registerHit(hk, h.target_index, h.rect.x, h.rect.y, h.rect.z, h.rect.w, "Top bar ergonomics", h.target_id_hash);
        }
    }
    float colW = canvasCol.col_w;
    float colX = canvasCol.col_x;
    float composerH = 48.0f;
    float composerY = vh - composerH - 18.0f;
    float streamTop = topH + 14.0f;
    float slashH = (slashMenuOpen_ && !zeronSuite_.cmdOpen) ? (computeSlashPopoverHeight(vh) + 12.0f) : 0.0f;
    float streamBottom = std::max(streamTop + 40.0f, composerY - 14.0f - slashH);
    float streamH = std::max(100.0f, streamBottom - streamTop);
    Vec4 streamClip{colX - 8.0f, streamTop, colX + colW + 8.0f, streamBottom};

    if (plugins_.modalOpen) {
        float mw = std::min(660.0f, std::max(400.0f, vw - 80.0f));
        float mh = std::min(580.0f, std::max(340.0f, vh - 96.0f));
        float mx = std::floor((vw - mw) * 0.5f);
        float my = std::floor((vh - mh) * 0.5f);
        modalOccludeActive_ = true;
        modalOccludeDim_ = true;
        modalOccludeRect_ = {mx - 2.0f, my - 2.0f, mx + mw + 2.0f, my + mh + 2.0f};
    } else if (zeronSuite_.cmdOpen) {
        refreshCommandPaletteResults();
        uint32_t vis = static_cast<uint32_t>(std::max<size_t>(1, std::min<size_t>(zeronSuite_.cmdFiltered.size(), 8)));
        cui3d_core_v4_t modal = cui3d_zeron_bridge_cmd_modal_rect(vw, vh, vis);
        modalOccludeActive_ = true;
        modalOccludeDim_ = true;
        modalOccludeRect_ = {modal.x - 2.0f, modal.y - 2.0f, modal.x + modal.z + 2.0f, modal.y + modal.w + 2.0f};
    } else {
        modalOccludeActive_ = false;
        modalOccludeDim_ = false;
    }

    // Assemble display messages
    struct DisplayEntry {
        bool isUser = false;
        bool isCollapsible = false;
        bool isError = false;
        int zeratulIdx = -1;
        std::string title;
        std::vector<MinimalBlock> blocks;
        std::string footerMeta;
        bool isStreaming = false;
    };
    std::vector<DisplayEntry> entries;

    if (runMode_ == DesktopRunMode::Demo) {
        for (const auto &m : minimalMessages_) {
            entries.push_back({m.isUser, false, false, -1, m.isUser ? "You" : "Zeratul", m.blocks, "", m.isStreaming});
        }
    } else {
        if (!minimalMessages_.empty()) {
            const auto &intro = minimalMessages_.front();
            entries.push_back({false, false, false, -1, "Zeratul", intro.blocks, "", false});
        }
        for (size_t i = 0; i < zeratulItems_.size(); ++i) {
            const auto &it = zeratulItems_[i];
            if (it.kind == ZeratulNodeKind::User) {
                MinimalBlock b{};
                b.isCode = false;
                b.prose = makeProseTokens(it.text);
                entries.push_back({true, false, false, static_cast<int>(i), "You", {std::move(b)}, "", false});
            } else if (it.kind == ZeratulNodeKind::Assistant) {
                auto blks = parseMarkdownBlocks(it.id, it.text);
                entries.push_back({false, false, false, static_cast<int>(i), it.title, std::move(blks), it.metricsSummary, it.isStreaming});
            } else if (it.kind == ZeratulNodeKind::Thinking || it.kind == ZeratulNodeKind::Tool) {
                DisplayEntry de{};
                de.isCollapsible = true;
                de.zeratulIdx = static_cast<int>(i);
                de.title = it.title;
                de.isStreaming = it.isStreaming;
                if (it.expanded) {
                    MinimalBlock b{};
                    b.isCode = false;
                    b.prose = makeProseTokens(it.text.substr(0, 800));
                    de.blocks.push_back(std::move(b));
                }
                entries.push_back(std::move(de));
            } else if (it.kind == ZeratulNodeKind::Error) {
                MinimalBlock b{};
                b.isCode = false;
                b.prose = makeProseTokens(it.text);
                entries.push_back({false, false, true, static_cast<int>(i), "Error", {std::move(b)}, "", false});
            }
        }
    }

    // Measure & render entries
    float yCursor = streamTop - minimalScrollY_;
    float totalContentH = 0.0f;

    auto resolveTokenCol = [&](TokenColorKind k) -> Vec4 {
        switch (k) {
            case TokenColorKind::Ink:    return cInk;
            case TokenColorKind::Muted:  return cMuted;
            case TokenColorKind::Accent: return cAccent;
            case TokenColorKind::Ice:    return cIce;
            case TokenColorKind::Ok:     return cOk;
            case TokenColorKind::Warn:   return cWarn;
        }
        return cInk;
    };

    for (const auto &e : entries) {
        float startY = yCursor;
        if (e.isCollapsible) {
            float barH = 32.0f;
            float drawH = barH;
            if (!e.blocks.empty()) drawH += 56.0f;
            if (yCursor + drawH >= streamTop && yCursor <= streamBottom) {
                pushSlab(slabs, colX, yCursor, colW, drawH, streamClip, cWell, e.isStreaming ? cAccent : cOk, 10, 0.4f, 0, 1, 0, 0, 0.30f);
                pushSlab(slabs, colX + 12, yCursor + 8, 16, 16, streamClip, cWell, e.isStreaming ? cAccent : cOk, 4, 0, 0, 3, static_cast<float>(simClock_ * 4.5), 0, 0, e.isStreaming ? 0.65f : 1.0f);
                pushText(e.title, colX + 36, yCursor + 21, FontStyle::SansSmall, cMuted, streamClip, glyphs);
                registerHit(HitKind::ZeratulToggle, e.zeratulIdx, colX, yCursor, colW, barH, e.title);
                if (!e.blocks.empty()) {
                    float px = colX + 14.0f, py = yCursor + 46.0f;
                    for (const auto &tok : e.blocks[0].prose) {
                        if (tok.isNewline) { px = colX + 14.0f; py += 18.0f; continue; }
                        float tw = atlas_.measureWidth(tok.text, FontStyle::SansSmall);
                        if (px + tw > colX + colW - 14.0f) { px = colX + 14.0f; py += 18.0f; }
                        if (py < yCursor + drawH - 6.0f) pushText(tok.text, px, py, FontStyle::SansSmall, cMuted, streamClip, glyphs);
                        px += tw;
                    }
                }
            }
            yCursor += drawH + 10.0f;
            totalContentH += (yCursor - startY);
            continue;
        }

        if (e.isUser) {
            float bubbleW = std::min(colW * 0.78f, 520.0f);
            float padX = 14.0f, lineH = 21.0f;
            float lx = 0.0f, ly = 18.0f;
            if (!e.blocks.empty()) {
                for (const auto &tok : e.blocks[0].prose) {
                    if (tok.isNewline) { lx = 0; ly += lineH; continue; }
                    float tw = atlas_.measureWidth(tok.text, tok.style);
                    if (lx > 0 && lx + tw > bubbleW - padX * 2) { lx = 0; ly += lineH; }
                    lx += tw;
                }
            }
            float bh = ly + 14.0f;
            float bx = colX + colW - bubbleW;
            if (yCursor + bh >= streamTop && yCursor <= streamBottom) {
                pushSlab(slabs, bx, yCursor, bubbleW, bh, streamClip, cCardUser, cAccent, 12, 0.65f, 0, 0, 0, 0, 0.36f);
                float tx = bx + padX, ty = yCursor + 21.0f;
                if (!e.blocks.empty()) {
                    for (const auto &tok : e.blocks[0].prose) {
                        if (tok.isNewline) { tx = bx + padX; ty += lineH; continue; }
                        float tw = atlas_.measureWidth(tok.text, tok.style);
                        if (tx > bx + padX && tx + tw > bx + bubbleW - padX) { tx = bx + padX; ty += lineH; }
                        pushText(tok.text, tx, ty, tok.style, cIce, streamClip, glyphs);
                        tx += tw;
                    }
                }
            }
            yCursor += bh + 14.0f;
            totalContentH += (yCursor - startY);
            continue;
        }

        // Assistant / Error turn
        for (const auto &blk : e.blocks) {
            if (!blk.isCode) {
                float lx = colX + 4.0f, ly = yCursor + 17.0f, maxX = colX + colW - 8.0f, lineH = 22.0f;
                for (const auto &tok : blk.prose) {
                    if (tok.isNewline) { lx = colX + 4.0f; ly += lineH; continue; }
                    float tw = atlas_.measureWidth(tok.text, tok.style);
                    float pPad = tok.isPill ? 5.0f : 0.0f;
                    bool isSp = (trimCopy(tok.text).empty());
                    if (!isSp && lx > colX + 4.0f && lx + tw + pPad * 2 > maxX) { lx = colX + 4.0f; ly += lineH; }
                    if (isSp && lx == colX + 4.0f) continue;
                    if (ly >= streamTop - 24.0f && ly <= streamBottom + 24.0f) {
                        if (tok.isPill && !isSp) {
                            pushSlab(slabs, lx, ly - 13.5f, tw + pPad * 2, 18.0f, streamClip, {0.06f, 0.09f, 0.14f, 0.90f}, cAccent, 5, 0, 0, 6, 0, 0, 0.25f);
                        }
                        Vec4 col = e.isError ? cAlert : resolveTokenCol(tok.colorKind);
                        pushText(tok.text, lx + pPad, ly, tok.style, col, streamClip, glyphs);
                    }
                    lx += tw + pPad * 2;
                }
                yCursor = ly + 12.0f;
            } else {
                float hdrH = 30.0f, codeLineH = 18.5f;
                float bodyH = static_cast<float>(std::max<size_t>(1, blk.codeLines.size())) * codeLineH + 16.0f;
                float boxH = hdrH + bodyH;
                if (yCursor + boxH >= streamTop && yCursor <= streamBottom) {
                    pushSlab(slabs, colX, yCursor, colW, boxH, streamClip, cWell, cAccent, 10, 0.6f, 0, 1, 0, 0, 0.34f);
                    pushSlab(slabs, colX + 1, yCursor + hdrH, colW - 2, 1, streamClip, {1, 1, 1, 0.08f}, cAccent, 0, 0, 0, 6);
                    pushText(blk.filename, colX + 14, yCursor + 19.5f, FontStyle::MonoBold, cMuted, streamClip, glyphs);

                    int slotIdx = static_cast<int>(minimalCopySlots_.size());
                    minimalCopySlots_.push_back({blk.codeId, blk.rawCode});
                    float copyX = colX + colW - 34.0f, copyY = yCursor + 5.0f;
                    float morph = 0.0f;
                    auto cit = copiedCodeAt_.find(blk.codeId);
                    if (cit != copiedCodeAt_.end() && (simClock_ - cit->second) < 1.6) morph = 1.0f;
                    pushSlab(slabs, copyX, copyY, 22, 20, streamClip, cMuted, morph > 0.5f ? cOk : cAccent, 4, 0, 0, 4, morph, 0, 0);
                    registerHit(HitKind::MinimalChatCopyCode, slotIdx, copyX - 4, copyY - 2, 30, 24, "Copy code");

                    float cy = yCursor + hdrH + 17.0f;
                    for (const auto &cl : blk.codeLines) {
                        if (cy >= streamTop - 20.0f && cy <= streamBottom + 20.0f) {
                            char numBuf[12];
                            std::snprintf(numBuf, sizeof(numBuf), "%2d", cl.number);
                            pushText(numBuf, colX + 12, cy, FontStyle::MonoStat, {cMuted.x, cMuted.y, cMuted.z, 0.52f}, streamClip, glyphs);
                            float cx = colX + 40.0f;
                            for (const auto &ct : cl.tokens) {
                                pushText(ct.text, cx, cy, FontStyle::MonoCode, syntaxColorFor(ct.color), streamClip, glyphs);
                                cx += atlas_.measureWidth(ct.text, FontStyle::MonoCode);
                            }
                        }
                        cy += codeLineH;
                    }
                }
                yCursor += boxH + 12.0f;
            }
        }
        if (!e.footerMeta.empty()) {
            if (yCursor >= streamTop && yCursor <= streamBottom) {
                pushText(e.footerMeta, colX + 4, yCursor + 4, FontStyle::MonoStat, {cMuted.x, cMuted.y, cMuted.z, 0.72f}, streamClip, glyphs);
            }
            yCursor += 18.0f;
        }
        yCursor += 8.0f;
        totalContentH += (yCursor - startY);
    }

    if (zeratulTurnStatus_ == "running" && !zeratulActivity_.empty()) {
        pushSlab(slabs, colX + 4, yCursor, 14, 14, streamClip, cWell, cAccent, 4, 0, 0, 3, static_cast<float>(simClock_ * 5.0), 0, 0, 0.65f);
        pushText(zeratulActivity_, colX + 24, yCursor + 12, FontStyle::SansSmall, cAccent, streamClip, glyphs);
        totalContentH += 24.0f;
    }

    minimalMaxScrollY_ = std::max(0.0f, totalContentH - streamH + 18.0f);
    if (minimalFollowTail_) minimalScrollY_ = minimalMaxScrollY_;

    renderComposerBar(
        colX, composerY, colW, composerH, fullClip,
        cAccent, cIce, cInk, cMuted, cWell, cBtnPrim,
        "Ask anything…",
        zeratulTurnStatus_ == "running",
        slabs, glyphs
    );

    if (slashMenuOpen_ && !zeronSuite_.cmdOpen && !plugins_.modalOpen) {
        renderSlashCommandPopover(colX, colW, composerY - 8.0f, vh, slabs, glyphs);
    }

    if (isPluginEnabled("psionic/desktop-split") && zeronSuite_.splitEnabled && !zeronSuite_.diffOpen) {
        cui3d_core_v4_t splitVp{canvasCol.canvas_left + 12.0f, topH + 10.0f, std::max(200.0f, canvasCol.canvas_w - 24.0f), std::max(180.0f, composerY - topH - 22.0f)};
        computeZeronSplitLayout(splitVp);
        renderZeronSplitChrome(vw, vh, slabs, glyphs);
    }
    if (isPluginEnabled("psionic/desktop-files") && zeronSuite_.diffOpen) {
        renderZeronDiffViewer(canvasCol.canvas_left, canvasCol.canvas_w, topH + 6.0f, composerY - 6.0f, slabs, glyphs);
    }

    renderMinimalChatSidebar(vw, vh, topH, 1.0f, slabs, glyphs);

    modalOccludeActive_ = false;
    modalOccludeDim_ = false;

    if (zeronSuite_.cmdOpen) {
        renderZeronCommandPalette(vw, vh, slabs, glyphs);
    }
    if (plugins_.modalOpen) {
        renderPluginsControlCenterModal(vw, vh, slabs, glyphs);
    }
}

void DesktopEngine::renderMinimalChatSidebar(
    float vw, float vh, float topH, float fadeA,
    std::vector<SlabInstance> &slabs, std::vector<GlyphInstance> &glyphs
) {
    sidebar_.scrollAreaRect = {};
    sidebar_.sidebarOuterRect = {};
    cui3d_palette_t pal = cui3d_desktop_bridge_palette(CUI3D_CORE_THEME_PSIONIC_UNN);
    uint32_t winAct = windowIsActive_ ? 1u : 0u;
    float dimFade = fadeA * (windowIsActive_ ? 1.0f : 0.72f);

    // 60pt Collapsed Icon Rail via Coax C11
    if (sidebar_.openMode == CUI3D_SIDEBAR_OPEN_RAIL && vw >= CUI3D_SIDEBAR_NARROW_VW_PT) {
        cui3d_frame_cursors_t rCur{};
        cui3d_core_slab_header_t rHdr{};
        sidebar_.coaxFrameSeq++;
        cui3d_bridge_frame_begin(&rCur, &rHdr, sidebar_.coaxFrameSeq, 1u);
        cui3d_core_v4_t rr = cui3d_desktop_bridge_ergo_emit_rail(
            &rCur, &rHdr,
            sidebar_.coaxSlabs.data(), sidebar_.coaxSlabs.size(),
            sidebar_.coaxTextRuns.data(), sidebar_.coaxTextRuns.size(),
            sidebar_.coaxHits.data(), sidebar_.coaxHits.size(),
            sidebar_.coaxA11y.data(), sidebar_.coaxA11y.size(),
            sidebar_.coaxUtf8.data(), sidebar_.coaxUtf8.size(),
            pal, vw, vh, topH, fadeA, sidebar_.settingsOpen ? 4 : -1,
            hoveredHit_.kind == HitKind::ErgoRailButton ? hoveredHit_.index : -1, 1u, winAct
        );
        sidebar_.sidebarOuterRect = {rr.x, rr.y, rr.z, rr.w};
        for (uint32_t i = 0; i < rCur.slab_count; ++i) {
            const auto &s = sidebar_.coaxSlabs[i];
            pushSlab(slabs, s.rect.x, s.rect.y, s.rect.z, s.rect.w, {s.clip_rect.x, s.clip_rect.y, s.clip_rect.z, s.clip_rect.w}, {s.fill_color.x, s.fill_color.y, s.fill_color.z, s.fill_color.w}, {s.accent_color.x, s.accent_color.y, s.accent_color.z, s.accent_color.w}, s.params.x, s.params.y, s.params.z, s.params.w, s.extra.x, s.extra.y, s.extra.z, s.extra.w);
        }
        for (uint32_t i = 0; i < rCur.text_run_count; ++i) {
            const auto &r = sidebar_.coaxTextRuns[i];
            if (r.utf8_len == 0 || r.utf8_offset + r.utf8_len > sidebar_.coaxUtf8.size()) continue;
            std::string txt(reinterpret_cast<const char *>(sidebar_.coaxUtf8.data() + r.utf8_offset), r.utf8_len);
            pushText(txt, r.x_pt, r.baseline_y_pt, static_cast<FontStyle>(r.style_id), {r.color.x, r.color.y, r.color.z, r.color.w}, {r.clip_rect.x, r.clip_rect.y, r.clip_rect.z, r.clip_rect.w}, glyphs);
        }
        for (uint32_t i = 0; i < rCur.hit_count; ++i) {
            const auto &h = sidebar_.coaxHits[i];
            registerHit(HitKind::ErgoRailButton, h.target_index, h.rect.x, h.rect.y, h.rect.z, h.rect.w, "Rail button", h.target_id_hash);
        }
        return;
    }

    float activeAnim = (sidebar_.openMode == CUI3D_SIDEBAR_OPEN_HIDDEN) ? sidebar_.peekAnim : sidebar_.openAnim;
    cui3d_sidebar_metrics_t m = cui3d_desktop_bridge_sidebar_layout(
        sidebar_.widthPt, activeAnim, vw, vh, topH, dimFade
    );
    if (m.panel_w <= 0.0f || m.vis_alpha <= 0.0f) return;

    sidebar_.sidebarOuterRect = {m.panel_x, m.panel_y, m.panel_w, m.panel_h};
    float effectiveListTop = m.list_top + 30.0f;
    float listH = std::max(0.0f, m.list_bottom - effectiveListTop);
    sidebar_.scrollAreaRect = {m.panel_x, effectiveListTop, m.panel_w, listH};
    sidebar_.repoHashToId.clear();
    sidebar_.sessionHashToId.clear();

    cui3d_core_v4_t fullClipV4{0.0f, 0.0f, vw, vh};
    cui3d_frame_cursors_t cur{};
    cui3d_core_slab_header_t hdr{};
    sidebar_.coaxFrameSeq++;
    cui3d_bridge_frame_begin(&cur, &hdr, sidebar_.coaxFrameSeq, 1u);

    if (sidebar_.openMode == CUI3D_SIDEBAR_OPEN_HIDDEN) {
        cui3d_desktop_bridge_ergo_emit_overlay_chrome(
            &cur, &hdr, sidebar_.coaxSlabs.data(), sidebar_.coaxSlabs.size(), pal,
            {m.panel_x, m.panel_y, m.panel_w, m.panel_h}, fullClipV4, topH, m.vis_alpha, 0u, winAct
        );
    }
    float curY = cui3d_desktop_bridge_sidebar_emit_chrome(
        &cur, &hdr, sidebar_.coaxSlabs.data(), sidebar_.coaxSlabs.size(), m, pal, fullClipV4
    );

    struct NavDef { int navIdx; float icon; std::string label; std::string badge; };
    std::vector<NavDef> navs;
    navs.push_back({0, 0.0f, "New session", "Ctrl+N"});
    navs.push_back({1, 8.0f, "Search",      "Ctrl+K"});
    navs.push_back({4, 7.0f, "Plugins",     std::to_string(enabledPluginCount()) + "/" + std::to_string(totalPluginCount())});
    if (isPluginEnabled("psionic/oa-tbench")) {
        navs.push_back({2, 5.0f, "Workbench", "15"});
    }
    if (isPluginEnabled("psionic/oa-fenix-sandbox")) {
        navs.push_back({3, 11.0f, "Fenix repo", "demo"});
    }
    for (const auto &nv : navs) {
        bool hov = (hoveredHit_.kind == HitKind::MinimalSidebarNav && hoveredHit_.index == nv.navIdx);
        float bw = atlas_.measureWidth(nv.badge, FontStyle::MonoStat);
        curY = cui3d_desktop_bridge_sidebar_emit_nav_row(
            &cur, &hdr,
            sidebar_.coaxSlabs.data(), sidebar_.coaxSlabs.size(),
            sidebar_.coaxTextRuns.data(), sidebar_.coaxTextRuns.size(),
            sidebar_.coaxHits.data(), sidebar_.coaxHits.size(),
            sidebar_.coaxA11y.data(), sidebar_.coaxA11y.size(),
            sidebar_.coaxUtf8.data(), sidebar_.coaxUtf8.size(),
            m, pal, vw, curY, nv.navIdx, nv.icon, (nv.navIdx == 4 && plugins_.modalOpen) ? 1u : 0u, hov ? 1u : 0u, 0u, bw,
            nv.label.data(), nv.label.size(), nv.badge.data(), nv.badge.size()
        );
    }

    // Build thread groups: live daemon sessions in Live mode (0 fake rows!), demo groups in Demo mode
    std::vector<SidebarMockRepoGroup> displayGroups;
    if (runMode_ == DesktopRunMode::Demo) {
        displayGroups = sidebar_.mockGroups;
    } else if (!recentSessions_.empty()) {
        SidebarMockRepoGroup liveGrp{};
        liveGrp.id = "live-workspace";
        liveGrp.name = "Sessions";
        liveGrp.branch = "live";
        for (size_t i = 0; i < recentSessions_.size(); ++i) {
            const auto &rs = recentSessions_[i];
            SidebarMockSession row{};
            row.id = rs.id;
            row.repoId = liveGrp.id;
            row.title = rs.title.empty() ? "Session" : rs.title;
            row.subtitle = rs.model.empty() ? "zeratul" : rs.model;
            row.badge = (rs.id == activeSessionId_) ? "LIVE" : "";
            row.urgency = (rs.id == activeSessionId_ && zeratulTurnStatus_ == "running")
                ? CUI3D_CORE_URGENCY_WORKING : CUI3D_CORE_URGENCY_IDLE;
            row.liveSessionIndex = static_cast<int>(i);
            liveGrp.items.push_back(std::move(row));
        }
        displayGroups.push_back(std::move(liveGrp));
    }

    if (isPluginEnabled("psionic/desktop-triage")) {
        static const char *kT6Short[6] = {"All", "Input", "Review", "Work", "Done", "Arch"};
        uint32_t t6Counts[6] = {0, 0, 0, 0, 0, 0};
        for (const auto &g : displayGroups) {
            for (const auto &it : g.items) {
                if (sidebar_.deletedIds.count(it.id)) continue;
                uint32_t isArch = sidebar_.archivedIds.count(it.id) ? 1u : 0u;
                for (uint32_t fi = 0; fi < CUI3D_TRIAGE6_COUNT; ++fi) {
                    if (cui3d_desktop_bridge_ergo_triage6_matches(fi, it.urgency, isArch) != 0u) t6Counts[fi]++;
                }
            }
        }
        std::string packedT6;
        uint32_t t6Offs[6]{}, t6Lens[6]{};
        float t6Widths[6]{};
        for (uint32_t fi = 0; fi < CUI3D_TRIAGE6_COUNT; ++fi) {
            std::string l = (t6Counts[fi] > 0) ? (std::string(kT6Short[fi]) + " " + std::to_string(t6Counts[fi])) : std::string(kT6Short[fi]);
            t6Offs[fi] = static_cast<uint32_t>(packedT6.size());
            t6Lens[fi] = static_cast<uint32_t>(l.size());
            t6Widths[fi] = atlas_.measureWidth(l, FontStyle::MonoStat);
            packedT6 += l;
        }
        int32_t hovTriage = (hoveredHit_.kind == HitKind::MinimalSidebarTriage) ? hoveredHit_.index : -1;
        curY = cui3d_desktop_bridge_ergo_emit_triage6_bar(
            &cur, &hdr,
            sidebar_.coaxSlabs.data(), sidebar_.coaxSlabs.size(),
            sidebar_.coaxTextRuns.data(), sidebar_.coaxTextRuns.size(),
            sidebar_.coaxHits.data(), sidebar_.coaxHits.size(),
            sidebar_.coaxA11y.data(), sidebar_.coaxA11y.size(),
            sidebar_.coaxUtf8.data(), sidebar_.coaxUtf8.size(),
            m, pal, vw, curY, sidebar_.triageFilter, hovTriage,
            packedT6.data(), packedT6.size(), t6Offs, t6Lens, t6Widths, winAct
        );
    }
    bool showFilesTabs = isPluginEnabled("psionic/desktop-files");
    if (!showFilesTabs && sidebar_.activeTab != 0) sidebar_.activeTab = 0;
    float tabY = curY + 2.0f;
    float tabH = 24.0f;
    effectiveListTop = showFilesTabs ? (tabY + tabH + 6.0f) : (tabY + 2.0f);
    m.list_top = effectiveListTop;
    listH = std::max(0.0f, m.list_bottom - effectiveListTop);
    sidebar_.scrollAreaRect = {m.panel_x, effectiveListTop, m.panel_w, listH};

    float contentY = effectiveListTop - sidebar_.scrollY;
    float startContentY = contentY;
    float rowW = m.inner_w - 6.0f;
    if (sidebar_.activeTab == 0) {
    for (size_t gi = 0; gi < displayGroups.size(); ++gi) {
        const auto &grp = displayGroups[gi];
        std::vector<const SidebarMockSession *> filtered;
        for (const auto &it : grp.items) {
            if (sidebar_.deletedIds.count(it.id)) continue;
            uint32_t isArch = sidebar_.archivedIds.count(it.id) ? 1u : 0u;
            if (cui3d_desktop_bridge_ergo_triage6_matches(sidebar_.triageFilter, it.urgency, isArch) != 0u) {
                filtered.push_back(&it);
            }
        }
        if (filtered.empty() && sidebar_.triageFilter != CUI3D_DESKTOP_TRIAGE_ALL) continue;

        uint64_t rHash = cui3d_bridge_fnv1a_64(grp.id.data(), grp.id.size());
        sidebar_.repoHashToId[rHash] = grp.id;
        auto animIt = sidebar_.repoExpandAnim.find(grp.id);
        float expAnim = (animIt != sidebar_.repoExpandAnim.end())
            ? animIt->second
            : (sidebar_.collapsedRepoIds.count(grp.id) > 0 ? 0.0f : 1.0f);
        std::string rTitle = truncateSidebarLabel(grp.name, std::max(40.0f, m.inner_w - 96.0f), FontStyle::SansSmall);
        float brW = atlas_.measureWidth(grp.branch, FontStyle::MonoStat);
        bool rHov = (hoveredHit_.kind == HitKind::MinimalSidebarRepoToggle && hoveredHit_.idHash == rHash);

        contentY = cui3d_desktop_bridge_sidebar_emit_repo_header(
            &cur, &hdr,
            sidebar_.coaxSlabs.data(), sidebar_.coaxSlabs.size(),
            sidebar_.coaxTextRuns.data(), sidebar_.coaxTextRuns.size(),
            sidebar_.coaxHits.data(), sidebar_.coaxHits.size(),
            sidebar_.coaxA11y.data(), sidebar_.coaxA11y.size(),
            sidebar_.coaxUtf8.data(), sidebar_.coaxUtf8.size(),
            m, pal, vw, contentY, static_cast<int32_t>(gi), rHash, expAnim, rHov ? 1u : 0u, brW,
            rTitle.data(), rTitle.size(), grp.branch.data(), grp.branch.size()
        );

        if (expAnim > 0.02f) {
            float fullGroupH = static_cast<float>(filtered.size()) * 40.0f;
            float visibleGroupH = fullGroupH * expAnim;
            float groupBottom = contentY + visibleGroupH;
            cui3d_core_v4_t groupClip{
                std::max(0.0f, m.panel_x + 2.0f),
                m.list_top,
                std::min(vw, m.panel_x + m.panel_w - 2.0f),
                std::min(m.list_bottom, groupBottom)
            };
            for (const SidebarMockSession *it : filtered) {
                uint64_t sHash = cui3d_bridge_fnv1a_64(it->id.data(), it->id.size());
                sidebar_.sessionHashToId[sHash] = it->id;
                float bW = it->badge.empty() ? 0.0f : atlas_.measureWidth(it->badge, FontStyle::MonoStat);
                float badgeReserve = (bW > 0.0f) ? (bW + 22.0f) : 10.0f;
                std::string tStr = truncateSidebarLabel(it->title, std::max(60.0f, rowW - 27.0f - badgeReserve), FontStyle::SansSmall);
                std::string sStr = truncateSidebarLabel(it->subtitle, std::max(60.0f, rowW - 34.0f), FontStyle::MonoStat);
                bool isSel = (sidebar_.selectedMockSessionId == it->id);
                bool isHov = (hoveredHit_.kind == HitKind::MinimalSidebarMockRow && hoveredHit_.idHash == sHash);
                contentY = cui3d_desktop_bridge_sidebar_emit_session_row(
                    &cur, &hdr,
                    sidebar_.coaxSlabs.data(), sidebar_.coaxSlabs.size(),
                    sidebar_.coaxTextRuns.data(), sidebar_.coaxTextRuns.size(),
                    sidebar_.coaxHits.data(), sidebar_.coaxHits.size(),
                    sidebar_.coaxA11y.data(), sidebar_.coaxA11y.size(),
                    sidebar_.coaxUtf8.data(), sidebar_.coaxUtf8.size(),
                    m, pal, groupClip, groupBottom, contentY, it->liveSessionIndex, sHash,
                    it->urgency, isSel ? 1u : 0u, isHov ? 1u : 0u, expAnim, bW,
                    tStr.data(), tStr.size(), sStr.data(), sStr.size(), it->badge.data(), it->badge.size()
                );
            }
            contentY = startContentY + (contentY - startContentY) - (fullGroupH - visibleGroupH);
        }
        contentY += 8.0f;
    }
    }

    float totalContentH = std::max(0.0f, contentY - startContentY);
    sidebar_.maxScrollY = std::max(0.0f, totalContentH - listH);
    sidebar_.scrollY = std::clamp(sidebar_.scrollY, 0.0f, sidebar_.maxScrollY);

    std::string stackTitle = "Psionic Code";
    std::string permSub = isBareModelMode()
        ? "Bare Model"
        : (std::to_string(enabledPluginCount()) + "/" + std::to_string(totalPluginCount()) + " plugins");
    std::string themeLbl = themeName();
    if (!themeLbl.empty()) themeLbl[0] = static_cast<char>(std::toupper(static_cast<unsigned char>(themeLbl[0])));
    cui3d_desktop_bridge_sidebar_emit_footer_and_sash(
        &cur, &hdr,
        sidebar_.coaxSlabs.data(), sidebar_.coaxSlabs.size(),
        sidebar_.coaxTextRuns.data(), sidebar_.coaxTextRuns.size(),
        sidebar_.coaxHits.data(), sidebar_.coaxHits.size(),
        sidebar_.coaxA11y.data(), sidebar_.coaxA11y.size(),
        sidebar_.coaxUtf8.data(), sidebar_.coaxUtf8.size(),
        m, pal, vw, fullClipV4,
        sidebar_.scrollY, sidebar_.maxScrollY, totalContentH,
        1u,
        (hoveredHit_.kind == HitKind::MinimalSidebarThemeCycle) ? 1u : 0u,
        (sidebar_.isResizing || hoveredHit_.kind == HitKind::MinimalSidebarResizeSash) ? 1u : 0u,
        atlas_.measureWidth(themeLbl, FontStyle::MonoStat),
        stackTitle.data(), stackTitle.size(),
        permSub.data(), permSub.size(),
        themeLbl.data(), themeLbl.size()
    );

    // Drain Coax-emitted Slabs -> OpenGL Pass 2
    for (uint32_t i = 0; i < cur.slab_count; ++i) {
        const auto &s = sidebar_.coaxSlabs[i];
        pushSlab(
            slabs,
            s.rect.x, s.rect.y, s.rect.z, s.rect.w,
            {s.clip_rect.x, s.clip_rect.y, s.clip_rect.z, s.clip_rect.w},
            {s.fill_color.x, s.fill_color.y, s.fill_color.z, s.fill_color.w},
            {s.accent_color.x, s.accent_color.y, s.accent_color.z, s.accent_color.w},
            s.params.x, s.params.y, s.params.z, s.params.w,
            s.extra.x, s.extra.y, s.extra.z, s.extra.w
        );
    }

    // Drain Coax-emitted TextRuns -> OpenGL Pass 3
    for (uint32_t i = 0; i < cur.text_run_count; ++i) {
        const auto &r = sidebar_.coaxTextRuns[i];
        if (r.utf8_len == 0 || r.utf8_offset + r.utf8_len > sidebar_.coaxUtf8.size()) continue;
        std::string txt(reinterpret_cast<const char *>(sidebar_.coaxUtf8.data() + r.utf8_offset), r.utf8_len);
        pushText(
            txt, r.x_pt, r.baseline_y_pt, static_cast<FontStyle>(r.style_id),
            {r.color.x, r.color.y, r.color.z, r.color.w},
            {r.clip_rect.x, r.clip_rect.y, r.clip_rect.z, r.clip_rect.w},
            glyphs
        );
    }

    // Drain Coax-emitted HitRects -> Engine Hit Table
    for (uint32_t i = 0; i < cur.hit_count; ++i) {
        const auto &h = sidebar_.coaxHits[i];
        std::string lbl = (h.label_len > 0 && h.label_offset + h.label_len <= sidebar_.coaxUtf8.size())
            ? std::string(reinterpret_cast<const char *>(sidebar_.coaxUtf8.data() + h.label_offset), h.label_len)
            : "Sidebar control";
        HitKind hk = HitKind::None;
        switch (h.target_kind) {
            case CUI3D_CORE_HIT_SIDEBAR_NAV:          hk = HitKind::MinimalSidebarNav; break;
            case CUI3D_CORE_HIT_SIDEBAR_TRIAGE:
            case CUI3D_HIT_ERGO_TRIAGE6:              hk = HitKind::MinimalSidebarTriage; break;
            case CUI3D_CORE_HIT_SIDEBAR_REPO_TOGGLE:  hk = HitKind::MinimalSidebarRepoToggle; break;
            case CUI3D_CORE_HIT_SIDEBAR_SESSION_ROW:  hk = HitKind::MinimalSidebarMockRow; break;
            case CUI3D_CORE_HIT_SIDEBAR_THEME_CYCLE:  hk = HitKind::MinimalSidebarThemeCycle; break;
            case CUI3D_HIT_ERGO_ROW_MENU_BTN:         hk = HitKind::ErgoRowOverflowBtn; break;
            case CUI3D_CORE_HIT_SIDEBAR_RESIZE_SASH:  hk = HitKind::MinimalSidebarResizeSash; break;
            default: break;
        }
        if (hk != HitKind::None) {
            registerHit(hk, h.target_index, h.rect.x, h.rect.y, h.rect.z, h.rect.w, lbl, h.target_id_hash);
        }
    }

    // Wave C11: Compact 2-Tab Switch (`Threads` | `Files`) + Coax File Tree Content (Zero-Core gated!)
    if (showFilesTabs) {
        Vec4 sbClip{std::max(0.0f, m.panel_x), m.panel_y, std::min(vw, m.panel_x + m.panel_w), m.panel_y + m.panel_h};
        float tabGap = 4.0f;
        float tabW = std::max(48.0f, std::floor((m.inner_w - tabGap) * 0.5f));
        static const char *kTabLabels[2] = {"Threads", "Files"};
        for (int ti = 0; ti < 2; ++ti) {
            float tx = m.inner_x + static_cast<float>(ti) * (tabW + tabGap);
            bool active = (sidebar_.activeTab == ti);
            pushSlab(slabs, tx, tabY, tabW, tabH, sbClip,
                     active ? Vec4{0.05f, 0.16f, 0.24f, 0.85f} : Vec4{0.04f, 0.05f, 0.07f, 0.65f},
                     active ? Vec4{0.25f, 0.78f, 0.98f, 0.90f} : Vec4{0.20f, 0.24f, 0.30f, 0.45f},
                     5.0f, 0.0f, 0.0f, 12.0f, 0.0f, 0.0f, active ? 0.75f : 0.35f, 0.0f);
            float lw = atlas_.measureWidth(kTabLabels[ti], FontStyle::SansSmall);
            pushText(kTabLabels[ti], tx + (tabW - lw) * 0.5f, tabY + 16.0f, FontStyle::SansSmall,
                     active ? Vec4{0.78f, 0.95f, 1.0f, 1.0f} : Vec4{0.62f, 0.68f, 0.76f, 1.0f}, sbClip, glyphs);
            registerHit(HitKind::ZeronSidebarTab, ti, tx, tabY, tabW, tabH, kTabLabels[ti]);
        }
        if (sidebar_.activeTab == 1) {
            renderZeronFileTreeSidebarContent(m, pal, vw, effectiveListTop, slabs, glyphs);
        }
    }

    // Secondary Settings 220pt inner sub-nav & Row Overflow Menu emitted via Coax C11
    if (sidebar_.settingsOpen || !sidebar_.overflowSessionId.empty()) {
        cui3d_frame_cursors_t oCur{};
        cui3d_core_slab_header_t oHdr{};
        sidebar_.coaxFrameSeq++;
        cui3d_bridge_frame_begin(&oCur, &oHdr, sidebar_.coaxFrameSeq, 1u);
        if (sidebar_.settingsOpen) {
            float canvasLeft = cui3d_desktop_bridge_ergo_reserved_width(vw, sidebar_.openMode, sidebar_.widthPt, activeAnim);
            cui3d_core_v4_t sn = cui3d_desktop_bridge_ergo_emit_settings_subnav(
                &oCur, &oHdr,
                sidebar_.coaxSlabs.data(), sidebar_.coaxSlabs.size(),
                sidebar_.coaxTextRuns.data(), sidebar_.coaxTextRuns.size(),
                sidebar_.coaxHits.data(), sidebar_.coaxHits.size(),
                sidebar_.coaxA11y.data(), sidebar_.coaxA11y.size(),
                sidebar_.coaxUtf8.data(), sidebar_.coaxUtf8.size(),
                pal, canvasLeft, topH, vw, vh, fadeA, sidebar_.settingsSection,
                hoveredHit_.kind == HitKind::ErgoSettingsItem ? hoveredHit_.index : -1,
                "", 0, winAct
            );
            sidebar_.settingsSubnavRect = {sn.x, sn.y, sn.z, sn.w};
        }
        if (!sidebar_.overflowSessionId.empty()) {
            uint64_t sh = cui3d_bridge_fnv1a_64(sidebar_.overflowSessionId.data(), sidebar_.overflowSessionId.size());
            sidebar_.sessionHashToId[sh] = sidebar_.overflowSessionId;
            cui3d_core_v4_t om = cui3d_desktop_bridge_ergo_emit_overflow_menu(
                &oCur, &oHdr,
                sidebar_.coaxSlabs.data(), sidebar_.coaxSlabs.size(),
                sidebar_.coaxTextRuns.data(), sidebar_.coaxTextRuns.size(),
                sidebar_.coaxHits.data(), sidebar_.coaxHits.size(),
                sidebar_.coaxA11y.data(), sidebar_.coaxA11y.size(),
                sidebar_.coaxUtf8.data(), sidebar_.coaxUtf8.size(),
                pal, sidebar_.overflowAnchorX, sidebar_.overflowAnchorY, vw, vh, sh,
                sidebar_.pinnedIds.count(sidebar_.overflowSessionId) ? 1u : 0u,
                sidebar_.archivedIds.count(sidebar_.overflowSessionId) ? 1u : 0u,
                hoveredHit_.kind == HitKind::ErgoRowOverflowAct ? hoveredHit_.index : -1, winAct
            );
            sidebar_.overflowMenuRect = {om.x, om.y, om.z, om.w};
        }
        for (uint32_t i = 0; i < oCur.slab_count; ++i) {
            const auto &s = sidebar_.coaxSlabs[i];
            pushSlab(slabs, s.rect.x, s.rect.y, s.rect.z, s.rect.w, {s.clip_rect.x, s.clip_rect.y, s.clip_rect.z, s.clip_rect.w}, {s.fill_color.x, s.fill_color.y, s.fill_color.z, s.fill_color.w}, {s.accent_color.x, s.accent_color.y, s.accent_color.z, s.accent_color.w}, s.params.x, s.params.y, s.params.z, s.params.w, s.extra.x, s.extra.y, s.extra.z, s.extra.w);
        }
        for (uint32_t i = 0; i < oCur.text_run_count; ++i) {
            const auto &r = sidebar_.coaxTextRuns[i];
            if (r.utf8_len == 0 || r.utf8_offset + r.utf8_len > sidebar_.coaxUtf8.size()) continue;
            std::string txt(reinterpret_cast<const char *>(sidebar_.coaxUtf8.data() + r.utf8_offset), r.utf8_len);
            pushText(txt, r.x_pt, r.baseline_y_pt, static_cast<FontStyle>(r.style_id), {r.color.x, r.color.y, r.color.z, r.color.w}, {r.clip_rect.x, r.clip_rect.y, r.clip_rect.z, r.clip_rect.w}, glyphs);
        }
        for (uint32_t i = 0; i < oCur.hit_count; ++i) {
            const auto &h = sidebar_.coaxHits[i];
            HitKind hk = (h.target_kind == CUI3D_HIT_ERGO_SETTINGS_ITEM) ? HitKind::ErgoSettingsItem
                : (h.target_kind == CUI3D_HIT_ERGO_SETTINGS_CLOSE ? HitKind::ErgoSettingsClose : HitKind::ErgoRowOverflowAct);
            registerHit(hk, h.target_index, h.rect.x, h.rect.y, h.rect.z, h.rect.w, "Ergo overlay", h.target_id_hash);
        }
    }
}

// ---------------------------------------------------------------------------
// Wave C11 (#15117): Thin Linux C++20 Coax Zeron Component Suite Bindings
// ---------------------------------------------------------------------------

void DesktopEngine::initZeronSuiteDefaults() {
    zeronSuite_.splitNodes[0] = {CUI3D_SPLIT_KIND_HORIZ, 0u, 1, 2, 0.5f, 0u, 0u, 0u};
    zeronSuite_.splitNodes[1] = {CUI3D_SPLIT_KIND_LEAF, 1u, -1, -1, 0.5f, 0u, 0u, 0u};
    zeronSuite_.splitNodes[2] = {CUI3D_SPLIT_KIND_LEAF, 2u, -1, -1, 0.5f, 1u, 0u, 0u};
    resetTailStream(CUI3D_TAIL_EXPANDED_WINDOW);
    populateZeronFileTree();
    populateZeronDiffViewer();
    refreshCommandPaletteResults();
}

void DesktopEngine::resetTailStream(uint32_t windowSize) {
    cui3d_zeron_bridge_tail_init(
        &zeronSuite_.tailState,
        zeronSuite_.tailTree.data(), zeronSuite_.tailTree.size(),
        zeronSuite_.tailHeights.data(), zeronSuite_.tailHeights.size(),
        static_cast<uint32_t>(ZeronSuiteState::kTailCap), windowSize
    );
}

bool DesktopEngine::appendTailDelta(uint32_t deltaBytes, uint32_t deltaLines, uint32_t newDraftHeightPx) {
    return cui3d_zeron_bridge_tail_append_delta(
        &zeronSuite_.tailState,
        zeronSuite_.tailTree.data(), zeronSuite_.tailTree.size(),
        zeronSuite_.tailHeights.data(), zeronSuite_.tailHeights.size(),
        static_cast<uint32_t>(ZeronSuiteState::kTailCap),
        deltaBytes, deltaLines, std::max<uint32_t>(1u, newDraftHeightPx)
    );
}

bool DesktopEngine::commitTailDraft(uint32_t finalHeightPx, uint32_t foldedRowHeightPx) {
    return cui3d_zeron_bridge_tail_commit_draft(
        &zeronSuite_.tailState,
        zeronSuite_.tailTree.data(), zeronSuite_.tailTree.size(),
        zeronSuite_.tailHeights.data(), zeronSuite_.tailHeights.size(),
        static_cast<uint32_t>(ZeronSuiteState::kTailCap),
        std::max<uint32_t>(1u, finalHeightPx), foldedRowHeightPx
    );
}

void DesktopEngine::refreshCommandPaletteResults() {
    static const struct { const char *id; uint32_t scope; const char *label; const char *sc; const char *pluginId; } kCatalog[] = {
        {"kernel:plugins",CUI3D_CMD_SCOPE_ACTIONS,  "Plugins",            "Ctrl+Shift+P", ""},
        {"tbench:open",   CUI3D_CMD_SCOPE_TBENCH,   "Terminal-Bench",     "^T",           "psionic/oa-tbench"},
        {"action:diff",   CUI3D_CMD_SCOPE_ACTIONS,  "Open Diff Viewer",   "Ctrl+Shift+D", "psionic/desktop-files"},
        {"action:split",  CUI3D_CMD_SCOPE_ACTIONS,  "Split Chat Pane",    "Ctrl+D",       "psionic/desktop-split"},
        {"action:files",  CUI3D_CMD_SCOPE_ACTIONS,  "Toggle File Tree",   "Ctrl+Shift+E", "psionic/desktop-files"},
        {"action:sidebar",CUI3D_CMD_SCOPE_ACTIONS,  "Toggle Sidebar",     "Ctrl+\\",      ""},
        {"theme:psionic", CUI3D_CMD_SCOPE_THEMES,   "Theme: Psionic",     "Ctrl+1",       ""},
        {"theme:darklit", CUI3D_CMD_SCOPE_THEMES,   "Theme: Darklit",     "Ctrl+2",       ""},
        {"theme:arcade",  CUI3D_CMD_SCOPE_THEMES,   "Theme: Arcade",      "Ctrl+3",       ""},
    };
    struct Scored { ZeronCommandEntry e; int32_t score; size_t ord; };
    std::vector<Scored> scored;
    for (size_t i = 0; i < sizeof(kCatalog) / sizeof(kCatalog[0]); ++i) {
        if (kCatalog[i].pluginId[0] != '\0' && !isPluginEnabled(kCatalog[i].pluginId)) continue;
        if (zeronSuite_.cmdScope != CUI3D_CMD_SCOPE_ALL && kCatalog[i].scope != zeronSuite_.cmdScope) continue;
        std::string lbl(kCatalog[i].label);
        int32_t sc = cui3d_zeron_bridge_cmd_fuzzy_score(
            zeronSuite_.cmdQuery.data(), zeronSuite_.cmdQuery.size(), lbl.data(), lbl.size()
        );
        if (sc >= 0) {
            ZeronCommandEntry e{
                kCatalog[i].id, kCatalog[i].scope, lbl, kCatalog[i].sc,
                cui3d_bridge_fnv1a_64(kCatalog[i].id, std::strlen(kCatalog[i].id))
            };
            scored.push_back({std::move(e), sc, i});
        }
    }
    std::sort(scored.begin(), scored.end(), [](const Scored &a, const Scored &b) {
        return (a.score != b.score) ? (a.score > b.score) : (a.ord < b.ord);
    });
    zeronSuite_.cmdFiltered.clear();
    for (auto &s : scored) zeronSuite_.cmdFiltered.push_back(std::move(s.e));
    if (zeronSuite_.cmdFiltered.empty()) zeronSuite_.cmdSelectedIndex = -1;
    else zeronSuite_.cmdSelectedIndex = std::clamp<int32_t>(zeronSuite_.cmdSelectedIndex, 0, static_cast<int32_t>(zeronSuite_.cmdFiltered.size() - 1));
}

void DesktopEngine::toggleCommandPalette() {
    zeronSuite_.cmdOpen = !zeronSuite_.cmdOpen;
    if (zeronSuite_.cmdOpen) {
        zeronSuite_.cmdQuery.clear();
        zeronSuite_.cmdScope = CUI3D_CMD_SCOPE_ALL;
        zeronSuite_.cmdSelectedIndex = 0;
        refreshCommandPaletteResults();
    }
}

void DesktopEngine::setCommandPaletteQuery(const std::string &q) {
    zeronSuite_.cmdQuery = q;
    zeronSuite_.cmdSelectedIndex = 0;
    refreshCommandPaletteResults();
}

void DesktopEngine::setCommandPaletteScope(uint32_t scope) {
    zeronSuite_.cmdScope = std::min<uint32_t>(scope, CUI3D_CMD_SCOPE_COUNT - 1u);
    zeronSuite_.cmdSelectedIndex = 0;
    refreshCommandPaletteResults();
}

void DesktopEngine::stepCommandPaletteSelection(int32_t delta) {
    refreshCommandPaletteResults();
    int32_t cnt = static_cast<int32_t>(std::min<size_t>(zeronSuite_.cmdFiltered.size(), 8));
    zeronSuite_.cmdSelectedIndex = cui3d_zeron_bridge_cmd_step_selection(zeronSuite_.cmdSelectedIndex, cnt, delta);
}

bool DesktopEngine::executeCommandPaletteRow(int rowIndex) {
    refreshCommandPaletteResults();
    if (rowIndex < 0 || static_cast<size_t>(rowIndex) >= zeronSuite_.cmdFiltered.size()) return false;
    std::string id = zeronSuite_.cmdFiltered[static_cast<size_t>(rowIndex)].id;
    zeronSuite_.cmdLastExecutedId = id;
    zeronSuite_.cmdOpen = false;
    if (id == "kernel:plugins") togglePluginsModal();
    else if (id == "action:diff") toggleZeronDiffViewer();
    else if (id == "action:split") toggleZeronSplitPanes();
    else if (id == "action:files") setSidebarTab(sidebar_.activeTab == 1 ? 0 : 1);
    else if (id == "action:sidebar") sidebar_.isOpen = !sidebar_.isOpen;
    else if (id == "theme:psionic") theme_ = DesktopTheme::Psionic;
    else if (id == "theme:darklit") theme_ = DesktopTheme::Darklit;
    else if (id == "theme:arcade") theme_ = DesktopTheme::Arcade;
    return true;
}

bool DesktopEngine::executeSelectedCommandPaletteItem() {
    return executeCommandPaletteRow(zeronSuite_.cmdSelectedIndex);
}

void DesktopEngine::setSidebarTab(int tab) {
    sidebar_.activeTab = (tab == 1) ? 1 : 0;
    if (sidebar_.activeTab == 1 && zeronSuite_.ftEntries.empty()) {
        populateZeronFileTree();
    }
}

void DesktopEngine::toggleZeronDiffViewer() {
    zeronSuite_.diffOpen = !zeronSuite_.diffOpen;
    if (zeronSuite_.diffOpen && zeronSuite_.diffRows.empty()) populateZeronDiffViewer();
}

void DesktopEngine::toggleZeronDiffMode() {
    zeronSuite_.diffMode = (zeronSuite_.diffMode == CUI3D_DIFF_MODE_UNIFIED) ? CUI3D_DIFF_MODE_SPLIT : CUI3D_DIFF_MODE_UNIFIED;
}

void DesktopEngine::toggleZeronSplitPanes() {
    zeronSuite_.splitEnabled = !zeronSuite_.splitEnabled;
    if (zeronSuite_.splitEnabled) zeronSuite_.diffOpen = false;
}

uint32_t DesktopEngine::computeZeronSplitLayout(cui3d_core_v4_t vp) {
    zeronSuite_.splitViewportV4 = vp;
    uint32_t sashCnt = 0;
    zeronSuite_.splitPaneCount = cui3d_zeron_bridge_split_compute_rects(
        zeronSuite_.splitNodes.data(), zeronSuite_.splitNodes.size(),
        static_cast<uint32_t>(zeronSuite_.splitNodes.size()), 0,
        vp, zeronSuite_.splitFocusedPaneId,
        zeronSuite_.splitOutPanes.data(), zeronSuite_.splitOutPanes.size(),
        zeronSuite_.splitOutSashes.data(), zeronSuite_.splitOutSashes.size(),
        &sashCnt
    );
    zeronSuite_.splitSashCount = sashCnt;
    return zeronSuite_.splitPaneCount;
}

void DesktopEngine::populateZeronFileTree() {
    zeronSuite_.ftEntries.clear();
    zeronSuite_.ftNames.clear();
    zeronSuite_.ftPaths.clear();
    auto pushNode = [&](int32_t parent, uint32_t depth, uint32_t isDir, uint32_t exp, uint32_t st, const char *name, const char *path) {
        cui3d_file_tree_entry_t e{parent, depth, isDir, exp, st, 0u, cui3d_bridge_fnv1a_64(path, std::strlen(path))};
        zeronSuite_.ftEntries.push_back(e);
        zeronSuite_.ftNames.emplace_back(name);
        zeronSuite_.ftPaths.emplace_back(path);
    };
    pushNode(-1, 0, 1, 1, CUI3D_FILE_GIT_CLEAN,    "openagents",                "openagents");
    pushNode( 0, 1, 1, 1, CUI3D_FILE_GIT_CLEAN,    "apps",                      "apps");
    pushNode( 1, 2, 1, 1, CUI3D_FILE_GIT_CLEAN,    "psionic-desktop",           "apps/psionic-desktop");
    pushNode( 2, 3, 1, 1, CUI3D_FILE_GIT_CLEAN,    "linux",                     "apps/psionic-desktop/linux");
    pushNode( 3, 4, 0, 0, CUI3D_FILE_GIT_MODIFIED, "DesktopEngine.cpp",         "apps/psionic-desktop/linux/src/DesktopEngine.cpp");
    pushNode( 0, 1, 1, 1, CUI3D_FILE_GIT_CLEAN,    "runtime",                   "runtime");
    pushNode( 5, 2, 1, 1, CUI3D_FILE_GIT_CLEAN,    "ui3d",                      "runtime/local/ui/ui3d");
    pushNode( 6, 3, 0, 0, CUI3D_FILE_GIT_ADDED,    "coalesce-ui3d-zeron.coax",  "runtime/local/ui/ui3d/coalesce-ui3d-zeron.coax");
    cui3d_zeron_bridge_ft_rollup_status(
        zeronSuite_.ftEntries.data(), zeronSuite_.ftEntries.size(), static_cast<uint32_t>(zeronSuite_.ftEntries.size())
    );
}

void DesktopEngine::populateZeronDiffViewer() {
    zeronSuite_.diffRows.clear();
    zeronSuite_.diffMeta.clear();
    zeronSuite_.diffFenwickTree.fill(0);
    zeronSuite_.diffFenwickHeights.fill(0);
    auto add = [&](uint32_t kind, uint32_t ol, uint32_t nl, uint32_t fi, uint32_t h, const char *ln, const char *code, const char *fp, const char *st) {
        zeronSuite_.diffRows.push_back({kind, ol, nl, fi, 0u, 0u, h, 0u});
        zeronSuite_.diffMeta.push_back({ln, code, fp, st});
    };
    const char *fp = "runtime/local/ui/ui3d/coalesce-ui3d-zeron.coax";
    add(CUI3D_DIFF_LINE_FILE_HDR, 0, 0, 0, 36, "",   fp, fp, "+4 -2");
    add(CUI3D_DIFF_LINE_HUNK,    18,18, 0, 24, "@@", "@@ -18,6 +18,8 @@ cui3d_zeron_cmd_fuzzy_score", fp, "+4 -2");
    add(CUI3D_DIFF_LINE_REMOVED, 20, 0, 0, 22, "20", "-  return legacy_scan(query, label);", fp, "+4 -2");
    add(CUI3D_DIFF_LINE_ADDED,    0,20, 0, 22, "20", "+  return cmd_fuzzy_score(query, label);", fp, "+4 -2");
    add(CUI3D_DIFF_LINE_CONTEXT, 21,21, 0, 22, "21", "}", fp, "+4 -2");
    uint32_t n = static_cast<uint32_t>(zeronSuite_.diffRows.size());
    for (uint32_t i = 0; i < n; ++i) {
        cui3d_zeron_bridge_diff_set_row(
            zeronSuite_.diffFenwickTree.data(), zeronSuite_.diffFenwickTree.size(),
            zeronSuite_.diffFenwickHeights.data(), zeronSuite_.diffFenwickHeights.size(),
            n, i, zeronSuite_.diffRows[i].height_px
        );
    }
}

void DesktopEngine::drainZeronDrawList(
    const cui3d_frame_cursors_t &cur, FontStyle monoStyle, bool slabsUseXywhClip,
    std::vector<SlabInstance> &slabs, std::vector<GlyphInstance> &glyphs
) {
    for (uint32_t i = 0; i < cur.slab_count; ++i) {
        const auto &s = zeronSuite_.coaxSlabs[i];
        Vec4 sc = slabsUseXywhClip
            ? Vec4{s.clip_rect.x, s.clip_rect.y, s.clip_rect.x + s.clip_rect.z, s.clip_rect.y + s.clip_rect.w}
            : Vec4{s.clip_rect.x, s.clip_rect.y, s.clip_rect.z, s.clip_rect.w};
        pushSlab(slabs, s.rect.x, s.rect.y, s.rect.z, s.rect.w,
                 sc,
                 {s.fill_color.x, s.fill_color.y, s.fill_color.z, s.fill_color.w},
                 {s.accent_color.x, s.accent_color.y, s.accent_color.z, s.accent_color.w},
                 s.params.x, s.params.y, s.params.z, s.params.w,
                 s.extra.x, s.extra.y, s.extra.z, s.extra.w);
    }
    for (uint32_t i = 0; i < cur.text_run_count; ++i) {
        const auto &r = zeronSuite_.coaxTextRuns[i];
        if (r.utf8_len == 0 || r.utf8_offset + r.utf8_len > zeronSuite_.coaxUtf8.size()) continue;
        std::string txt(reinterpret_cast<const char *>(zeronSuite_.coaxUtf8.data() + r.utf8_offset), r.utf8_len);
        FontStyle st = (r.style_id == 0u) ? FontStyle::SansSmall : ((r.style_id == 1u) ? monoStyle : static_cast<FontStyle>(r.style_id));
        Vec4 rc{r.clip_rect.x, r.clip_rect.y, r.clip_rect.x + r.clip_rect.z, r.clip_rect.y + r.clip_rect.w};
        pushText(txt, r.x_pt, r.baseline_y_pt, st,
                 {r.color.x, r.color.y, r.color.z, r.color.w},
                 rc, glyphs);
    }
    for (uint32_t i = 0; i < cur.hit_count; ++i) {
        const auto &h = zeronSuite_.coaxHits[i];
        std::string lbl = (h.label_len > 0 && h.label_offset + h.label_len <= zeronSuite_.coaxUtf8.size())
            ? std::string(reinterpret_cast<const char *>(zeronSuite_.coaxUtf8.data() + h.label_offset), h.label_len)
            : "Zeron control";
        switch (h.target_kind) {
            case CUI3D_CORE_HIT_CMD_PALETTE_ROW:
                if (h.target_index < 0) registerHit(HitKind::ZeronCmdScopeTab, -h.target_index - 1, h.rect.x, h.rect.y, h.rect.z, h.rect.w, lbl, h.target_id_hash);
                else registerHit(HitKind::ZeronCmdPaletteRow, h.target_index, h.rect.x, h.rect.y, h.rect.z, h.rect.w, lbl, h.target_id_hash);
                break;
            case CUI3D_CORE_HIT_FILE_TREE_ROW:
                registerHit(HitKind::ZeronFileTreeRow, h.target_index, h.rect.x, h.rect.y, h.rect.z, h.rect.w, lbl, h.target_id_hash);
                break;
            case CUI3D_CORE_HIT_DIFF_MODE_TOGGLE:
                registerHit(HitKind::ZeronDiffModeToggle, h.target_index, h.rect.x, h.rect.y, h.rect.z, h.rect.w, lbl, h.target_id_hash);
                break;
            case CUI3D_CORE_HIT_SPLIT_SASH:
                registerHit(HitKind::ZeronSplitSash, h.target_index, h.rect.x, h.rect.y, h.rect.z, h.rect.w, lbl, h.target_id_hash);
                break;
            default: break;
        }
    }
}

void DesktopEngine::renderZeronFileTreeSidebarContent(
    const cui3d_sidebar_metrics_t &m, const cui3d_palette_t &pal, float vw, float listTopY,
    std::vector<SlabInstance> &slabs, std::vector<GlyphInstance> &glyphs
) {
    uint32_t count = static_cast<uint32_t>(zeronSuite_.ftEntries.size());
    if (count == 0) return;
    uint32_t visCount = cui3d_zeron_bridge_ft_visible_count(zeronSuite_.ftEntries.data(), zeronSuite_.ftEntries.size(), count);
    float listH = std::max(40.0f, m.list_bottom - listTopY);
    zeronSuite_.ftMaxScrollY = std::max(0.0f, static_cast<float>(visCount) * CUI3D_FILE_TREE_ROW_H - listH);
    zeronSuite_.ftScrollY = std::clamp(zeronSuite_.ftScrollY, 0.0f, zeronSuite_.ftMaxScrollY);

    cui3d_frame_cursors_t cur{};
    cui3d_core_slab_header_t hdr{};
    zeronSuite_.coaxFrameSeq++;
    cui3d_bridge_frame_begin(&cur, &hdr, zeronSuite_.coaxFrameSeq, 1u);
    cui3d_core_v4_t clip{std::max(0.0f, m.panel_x + 2.0f), listTopY, std::min(vw, m.panel_x + m.panel_w - 2.0f), m.list_bottom};
    for (uint32_t rank = 0; rank < visCount; ++rank) {
        int32_t flatIdx = cui3d_zeron_bridge_ft_nth_visible(zeronSuite_.ftEntries.data(), zeronSuite_.ftEntries.size(), count, rank);
        if (flatIdx < 0 || static_cast<size_t>(flatIdx) >= zeronSuite_.ftEntries.size()) continue;
        float ry = listTopY + static_cast<float>(rank) * CUI3D_FILE_TREE_ROW_H - zeronSuite_.ftScrollY;
        if (ry + CUI3D_FILE_TREE_ROW_H < listTopY || ry > m.list_bottom) continue;
        const auto &nm = zeronSuite_.ftNames[static_cast<size_t>(flatIdx)];
        uint32_t sel = (zeronSuite_.ftPaths[static_cast<size_t>(flatIdx)] == zeronSuite_.ftSelectedPath) ? 1u : 0u;
        cui3d_zeron_bridge_ft_emit_row(
            &cur, &hdr,
            zeronSuite_.coaxSlabs.data(), zeronSuite_.coaxSlabs.size(),
            zeronSuite_.coaxTextRuns.data(), zeronSuite_.coaxTextRuns.size(),
            zeronSuite_.coaxHits.data(), zeronSuite_.coaxHits.size(),
            zeronSuite_.coaxA11y.data(), zeronSuite_.coaxA11y.size(),
            zeronSuite_.coaxUtf8.data(), zeronSuite_.coaxUtf8.size(),
            pal, zeronSuite_.ftEntries[static_cast<size_t>(flatIdx)], flatIdx,
            m.inner_x, ry, m.inner_w, clip, sel, nm.data(), nm.size()
        );
    }
    drainZeronDrawList(cur, FontStyle::MonoStat, false, slabs, glyphs);
}

void DesktopEngine::renderZeronDiffViewer(
    float canvasLeft, float canvasW, float topY, float bottomY,
    std::vector<SlabInstance> &slabs, std::vector<GlyphInstance> &glyphs
) {
    if (zeronSuite_.diffRows.empty()) populateZeronDiffViewer();
    float px = canvasLeft + 16.0f, py = topY + 4.0f;
    float pw = std::max(360.0f, canvasW - 32.0f), ph = std::max(220.0f, bottomY - py - 8.0f);
    zeronSuite_.diffPanelRect = {px, py, pw, ph};
    cui3d_palette_t pal = cui3d_desktop_bridge_palette(CUI3D_CORE_THEME_PSIONIC_UNN);
    cui3d_frame_cursors_t cur{};
    cui3d_core_slab_header_t hdr{};
    zeronSuite_.coaxFrameSeq++;
    cui3d_bridge_frame_begin(&cur, &hdr, zeronSuite_.coaxFrameSeq, 1u);
    uint32_t rc = static_cast<uint32_t>(zeronSuite_.diffRows.size());
    int32_t fv = cui3d_zeron_bridge_diff_first_visible(zeronSuite_.diffFenwickTree.data(), zeronSuite_.diffFenwickTree.size(), rc, zeronSuite_.diffScrollY);
    int32_t sh = cui3d_zeron_bridge_diff_sticky_header(zeronSuite_.diffRows.data(), zeronSuite_.diffRows.size(), rc, std::max(0, fv));
    const auto &hm = zeronSuite_.diffMeta[sh >= 0 ? static_cast<size_t>(sh) : 0];
    cui3d_core_v4_t hdrRect{px + 10.0f, py + 10.0f, pw - 20.0f, 36.0f};
    cui3d_core_v4_t bodyClip{px + 10.0f, py + 52.0f, px + pw - 10.0f, py + ph - 10.0f};
    cui3d_zeron_bridge_diff_emit_header(
        &cur, &hdr,
        zeronSuite_.coaxSlabs.data(), zeronSuite_.coaxSlabs.size(),
        zeronSuite_.coaxTextRuns.data(), zeronSuite_.coaxTextRuns.size(),
        zeronSuite_.coaxHits.data(), zeronSuite_.coaxHits.size(),
        zeronSuite_.coaxA11y.data(), zeronSuite_.coaxA11y.size(),
        zeronSuite_.coaxUtf8.data(), zeronSuite_.coaxUtf8.size(),
        pal, hdrRect, zeronSuite_.diffMode,
        hm.filePath.data(), hm.filePath.size(), hm.statsLabel.data(), hm.statsLabel.size()
    );
    drainZeronDrawList(cur, FontStyle::MonoCode, true, slabs, glyphs);

    zeronSuite_.coaxFrameSeq++;
    cui3d_bridge_frame_begin(&cur, &hdr, zeronSuite_.coaxFrameSeq, 1u);
    float ry = py + 52.0f - static_cast<float>(zeronSuite_.diffScrollY);
    for (uint32_t i = 0; i < rc; ++i) {
        const auto &r = zeronSuite_.diffRows[i];
        const auto &rm = zeronSuite_.diffMeta[i];
        cui3d_zeron_bridge_diff_emit_row(
            &cur, &hdr,
            zeronSuite_.coaxSlabs.data(), zeronSuite_.coaxSlabs.size(),
            zeronSuite_.coaxTextRuns.data(), zeronSuite_.coaxTextRuns.size(),
            zeronSuite_.coaxUtf8.data(), zeronSuite_.coaxUtf8.size(),
            pal, r, px + 10.0f, ry, pw - 20.0f, bodyClip, zeronSuite_.diffMode,
            rm.lineNum.data(), rm.lineNum.size(), rm.code.data(), rm.code.size()
        );
        ry += std::max(18.0f, static_cast<float>(r.height_px));
    }
    drainZeronDrawList(cur, FontStyle::MonoCode, false, slabs, glyphs);
}

void DesktopEngine::renderZeronSplitChrome(
    float vw, float vh,
    std::vector<SlabInstance> &slabs, std::vector<GlyphInstance> &glyphs
) {
    cui3d_palette_t pal = cui3d_desktop_bridge_palette(CUI3D_CORE_THEME_PSIONIC_UNN);
    cui3d_frame_cursors_t cur{};
    cui3d_core_slab_header_t hdr{};
    zeronSuite_.coaxFrameSeq++;
    cui3d_bridge_frame_begin(&cur, &hdr, zeronSuite_.coaxFrameSeq, 1u);
    int32_t hovSash = (hoveredHit_.kind == HitKind::ZeronSplitSash) ? hoveredHit_.index : -1;
    cui3d_zeron_bridge_split_emit_chrome(
        &cur, &hdr,
        zeronSuite_.coaxSlabs.data(), zeronSuite_.coaxSlabs.size(),
        zeronSuite_.coaxHits.data(), zeronSuite_.coaxHits.size(),
        zeronSuite_.coaxA11y.data(), zeronSuite_.coaxA11y.size(),
        zeronSuite_.coaxUtf8.data(), zeronSuite_.coaxUtf8.size(),
        pal,
        zeronSuite_.splitOutPanes.data(), zeronSuite_.splitOutPanes.size(), zeronSuite_.splitPaneCount,
        zeronSuite_.splitOutSashes.data(), zeronSuite_.splitOutSashes.size(), zeronSuite_.splitSashCount,
        hovSash, {0.0f, 0.0f, vw, vh}
    );
    drainZeronDrawList(cur, FontStyle::MonoStat, false, slabs, glyphs);
}

void DesktopEngine::renderZeronCommandPalette(
    float vw, float vh,
    std::vector<SlabInstance> &slabs, std::vector<GlyphInstance> &glyphs
) {
    refreshCommandPaletteResults();
    uint32_t vis = static_cast<uint32_t>(std::max<size_t>(1, std::min<size_t>(zeronSuite_.cmdFiltered.size(), 8)));
    cui3d_core_v4_t modal = cui3d_zeron_bridge_cmd_modal_rect(vw, vh, vis);
    zeronSuite_.cmdModalRect = {modal.x, modal.y, modal.z, modal.w};
    cui3d_palette_t pal = cui3d_desktop_bridge_palette(CUI3D_CORE_THEME_PSIONIC_UNN);
    cui3d_frame_cursors_t cur{};
    cui3d_core_slab_header_t hdr{};
    zeronSuite_.coaxFrameSeq++;
    cui3d_bridge_frame_begin(&cur, &hdr, zeronSuite_.coaxFrameSeq, 1u);
    cui3d_zeron_bridge_cmd_emit_frame(
        &cur, &hdr,
        zeronSuite_.coaxSlabs.data(), zeronSuite_.coaxSlabs.size(),
        zeronSuite_.coaxTextRuns.data(), zeronSuite_.coaxTextRuns.size(),
        zeronSuite_.coaxHits.data(), zeronSuite_.coaxHits.size(),
        zeronSuite_.coaxA11y.data(), zeronSuite_.coaxA11y.size(),
        zeronSuite_.coaxUtf8.data(), zeronSuite_.coaxUtf8.size(),
        pal, vw, vh, zeronSuite_.cmdScope, vis,
        zeronSuite_.cmdQuery.data(), zeronSuite_.cmdQuery.size()
    );
    size_t limit = std::min<size_t>(zeronSuite_.cmdFiltered.size(), 8);
    for (size_t i = 0; i < limit; ++i) {
        const auto &it = zeronSuite_.cmdFiltered[i];
        uint32_t sel = (static_cast<int32_t>(i) == zeronSuite_.cmdSelectedIndex) ? 1u : 0u;
        cui3d_zeron_bridge_cmd_emit_row(
            &cur, &hdr,
            zeronSuite_.coaxSlabs.data(), zeronSuite_.coaxSlabs.size(),
            zeronSuite_.coaxTextRuns.data(), zeronSuite_.coaxTextRuns.size(),
            zeronSuite_.coaxHits.data(), zeronSuite_.coaxHits.size(),
            zeronSuite_.coaxA11y.data(), zeronSuite_.coaxA11y.size(),
            zeronSuite_.coaxUtf8.data(), zeronSuite_.coaxUtf8.size(),
            pal, modal, static_cast<uint32_t>(i), sel,
            it.label.data(), it.label.size(), it.shortcut.data(), it.shortcut.size(), it.hash
        );
    }
    if (cur.slab_count >= 1) {
        zeronSuite_.coaxSlabs[0].fill_color.w = 0.78f;
    }
    if (cur.slab_count >= 2) {
        zeronSuite_.coaxSlabs[1].fill_color = {0.024f, 0.048f, 0.092f, 1.0f};
    }
    drainZeronDrawList(cur, FontStyle::MonoStat, true, slabs, glyphs);
}

// ---------------------------------------------------------------------------
// OpenAgents Desktop Slash Command Preview Box Above Composer
// ---------------------------------------------------------------------------

void DesktopEngine::updateSlashMenuForComposer() {
    if (activeScreen_ != DesktopScreen::MinimalChat || zeronSuite_.cmdOpen) {
        slashMenuOpen_ = false;
        slashPopoverRect_ = {};
        return;
    }
    if (!slashDismissedDraft_.empty() && slashDismissedDraft_ != composerText_) {
        slashDismissedDraft_.clear();
    }
    if (composerText_.find('\n') != std::string::npos || composerText_ == slashDismissedDraft_) {
        slashMenuOpen_ = false;
        slashPopoverRect_ = {};
        return;
    }
    size_t start = 0;
    while (start < composerText_.size() && (composerText_[start] == ' ' || composerText_[start] == '\t')) ++start;
    if (start >= composerText_.size() || composerText_[start] != '/') {
        slashMenuOpen_ = false;
        slashPopoverRect_ = {};
        return;
    }
    std::string tok = composerText_.substr(start);
    if (tok.find(' ') != std::string::npos || tok.find('\t') != std::string::npos) {
        slashMenuOpen_ = false;
        slashPopoverRect_ = {};
        return;
    }
    std::string q = tok.substr(1);
    std::string qLow = q;
    for (char &ch : qLow) ch = static_cast<char>(std::tolower(static_cast<unsigned char>(ch)));

    static const std::vector<SlashCommandEntry> kSlashCatalog = {
        {"plugins",  "/plugins",  "",                       "Open Plugins Control Center (toggle any plugin live)", false, ""},
        {"exit",     "/exit",     "",                       "Close the current session", false, ""},
        {"tbench",   "/tbench",   "[task | verify | stop]", "Load a Terminal-Bench container task with live verifier", true, "psionic/oa-tbench"},
        {"plan",     "/plan",     "[task]",                 "Switch to Plan mode for read-only exploration & planning", true, "psionic/core-coding-harness"},
        {"compact",  "/compact",  "[focus]",                "Summarize and compact conversation context", true, "psionic/core-session-commands"},
        {"model",    "/model",    "[name]",                 "Switch active model (Local CUDA PQ4A or Cloud TEE)", true, "psionic/core-session-commands"},
        {"diff",     "/diff",     "",                       "Open unified or split workspace diff viewer", false, "psionic/desktop-files"},
        {"split",    "/split",    "",                       "Toggle binary split chat panes", false, "psionic/desktop-split"},
        {"files",    "/files",    "",                       "Toggle workspace file tree in sidebar", false, "psionic/desktop-files"},
        {"settings", "/settings", "",                       "Open desktop settings and sidebar preferences", false, "psionic/core-session-commands"},
        {"infer",    "/infer",    "[local | cloud]",        "Route inference to Local CUDA PQ4A or Cloud TEE", true, "psionic/core-session-commands"},
        {"rsi",      "/rsi",      "[goal | status]",        "Recursively self-improve a repo, agent, or workflow", true, "psionic/oa-goals-rsi"},
        {"clear",    "/clear",    "",                       "Clear draft and start a fresh conversation", false, "psionic/core-session-commands"},
        {"docs",     "/docs",     "[prompt]",               "Open or draft a living team doc alongside this thread", true, "psionic/core-filesystem"},
        {"remember", "/remember", "<instruction>",          "Save a standing instruction across sessions", true, "psionic/core-memory"},
        {"help",     "/help",     "",                       "Open command palette and keyboard shortcuts", false, "psionic/core-session-commands"},
    };

    std::vector<SlashCommandEntry> prefix;
    std::vector<SlashCommandEntry> sub;
    for (const auto &c : kSlashCatalog) {
        if (!c.ownerPluginId.empty() && !isPluginEnabled(c.ownerPluginId)) continue;
        if (qLow.empty() || c.id.rfind(qLow, 0) == 0) {
            prefix.push_back(c);
        } else {
            std::string dl = c.description;
            for (char &ch : dl) ch = static_cast<char>(std::tolower(static_cast<unsigned char>(ch)));
            if (c.id.find(qLow) != std::string::npos || dl.find(qLow) != std::string::npos) {
                sub.push_back(c);
            }
        }
    }
    slashFiltered_.clear();
    slashFiltered_.insert(slashFiltered_.end(), prefix.begin(), prefix.end());
    slashFiltered_.insert(slashFiltered_.end(), sub.begin(), sub.end());

    if (slashFiltered_.empty()) {
        slashMenuOpen_ = false;
        slashPopoverRect_ = {};
        return;
    }
    bool changed = (!slashMenuOpen_ || slashQuery_ != q);
    slashQuery_ = q;
    slashMenuOpen_ = true;
    if (changed) slashSelectedIndex_ = 0;
    else slashSelectedIndex_ = std::clamp(slashSelectedIndex_, 0, static_cast<int>(slashFiltered_.size()) - 1);
}

void DesktopEngine::stepSlashMenuSelection(int32_t delta) {
    if (!slashMenuOpen_ || slashFiltered_.empty()) return;
    int n = static_cast<int>(slashFiltered_.size());
    slashSelectedIndex_ = ((slashSelectedIndex_ + delta) % n + n) % n;
}

void DesktopEngine::dismissSlashMenu() {
    slashMenuOpen_ = false;
    slashDismissedDraft_ = composerText_;
    slashPopoverRect_ = {};
}

bool DesktopEngine::applySlashCommandSelection(int index, bool fillOnly) {
    if (index < 0) index = slashSelectedIndex_;
    if (index < 0 || static_cast<size_t>(index) >= slashFiltered_.size()) return false;
    SlashCommandEntry cmd = slashFiltered_[static_cast<size_t>(index)];
    slashMenuOpen_ = false;
    slashPopoverRect_ = {};
    if (fillOnly || cmd.insertsWithSpace) {
        if (!fillOnly && cmd.id == "plan") permissionMode_ = PermissionMode::Plan;
        composerText_ = cmd.label + " ";
        composerCursor_ = composerAnchor_ = composerText_.size();
        lastCaretActivityAt_ = simClock_;
        return true;
    }
    composerClear();
    if (cmd.id == "plugins") togglePluginsModal();
    else if (cmd.id == "exit") { /* no-op in headless; interactive host exits via Ctrl+Q */ }
    else if (cmd.id == "diff") toggleZeronDiffViewer();
    else if (cmd.id == "split") toggleZeronSplitPanes();
    else if (cmd.id == "files") { sidebar_.isOpen = true; setSidebarTab(1); }
    else if (cmd.id == "settings") toggleSettingsSubnav();
    else if (cmd.id == "clear") startFreshLiveSession();
    else if (cmd.id == "help") toggleCommandPalette();
    else submitPrompt(cmd.label);
    return true;
}

float DesktopEngine::computeSlashPopoverHeight(float vh) const {
    if (!slashMenuOpen_ || slashFiltered_.empty()) return 0.0f;
    int vis = std::min<int>(static_cast<int>(slashFiltered_.size()), 7);
    float rawH = 30.0f + static_cast<float>(vis) * 34.0f + 6.0f;
    return std::min(rawH, std::max(120.0f, vh - 160.0f));
}

void DesktopEngine::renderSlashCommandPopover(
    float colX, float colW, float anchorBottomY, float vh,
    std::vector<SlabInstance> &slabs, std::vector<GlyphInstance> &glyphs
) {
    if (!slashMenuOpen_ || slashFiltered_.empty()) {
        slashPopoverRect_ = {};
        return;
    }
    int total = static_cast<int>(slashFiltered_.size());
    int maxVis = 7;
    int vis = std::min(total, maxVis);
    float popH = computeSlashPopoverHeight(vh);
    float popW = colW;
    float popX = colX;
    float popY = anchorBottomY - popH;
    slashPopoverRect_ = {popX, popY, popW, popH};
    Vec4 fullClip{0.0f, 0.0f, popX + popW + 40.0f, vh};

    pushSlab(slabs, popX, popY, popW, popH, fullClip,
             {0.024f, 0.048f, 0.092f, 1.0f}, {0.498f, 0.847f, 1.0f, 0.82f},
             10.0f, 22.0f, 0.0f, 12.0f, 1.0f, 0.0f, 0.92f, 0.0f);

    std::string hdrLeft = slashQuery_.empty() ? "Commands" : ("Commands · " + std::to_string(total));
    pushText(hdrLeft, popX + 14.0f, popY + 19.5f, FontStyle::SansBold, {0.686f, 0.816f, 0.910f, 0.95f}, fullClip, glyphs);
    const char *hdrHint = "Up/Down move · Tab fill · Enter pick";
    float hintW = atlas_.measureWidth(hdrHint, FontStyle::MonoStat);
    if (popW > hintW + 130.0f) {
        pushText(hdrHint, popX + popW - 14.0f - hintW, popY + 19.5f, FontStyle::MonoStat, {0.478f, 0.651f, 0.780f, 0.75f}, fullClip, glyphs);
    }
    pushSlab(slabs, popX + 10.0f, popY + 29.0f, popW - 20.0f, 1.0f, fullClip, {0.420f, 0.765f, 0.847f, 0.16f}, {0, 0, 0, 0}, 0, 0, 0, 6, 0, 0, 0, 0);

    int sel = std::clamp(slashSelectedIndex_, 0, total - 1);
    int startIdx = (total <= maxVis) ? 0 : std::clamp(sel - maxVis / 2, 0, total - maxVis);
    float listTopY = popY + 32.0f;
    float rowH = 34.0f;
    Vec4 listClip{popX + 6.0f, listTopY, popX + popW - 8.0f, popY + popH - 4.0f};

    for (int off = 0; off < vis; ++off) {
        int idx = startIdx + off;
        const auto &cmd = slashFiltered_[static_cast<size_t>(idx)];
        float ry = listTopY + static_cast<float>(off) * rowH;
        bool isSel = (idx == sel);
        bool isHov = (hoveredHit_.kind == HitKind::ZeronSlashCommandRow && hoveredHit_.index == idx);
        if (isSel || isHov) {
            pushSlab(slabs, popX + 8.0f, ry + 1.0f, popW - 16.0f, rowH - 2.0f, listClip,
                     isSel ? Vec4{0.220f, 0.741f, 0.973f, 0.21f} : Vec4{0.220f, 0.741f, 0.973f, 0.12f},
                     isSel ? Vec4{0.498f, 0.847f, 1.0f, 0.85f} : Vec4{0.420f, 0.765f, 0.847f, 0.35f},
                     5.0f, 0.0f, 0.0f, 12.0f, 2.0f, isSel ? 1.0f : 0.0f, isSel ? 0.78f : 0.40f, 0.0f);
        }
        float lblX = popX + 18.0f;
        float lblW = atlas_.measureWidth(cmd.label, FontStyle::SansBold);
        pushText(cmd.label, lblX, ry + 21.5f, FontStyle::SansBold,
                 isSel ? Vec4{0.498f, 0.847f, 1.0f, 1.0f} : Vec4{0.945f, 0.965f, 0.985f, 1.0f}, listClip, glyphs);

        float detailX = lblX + lblW + 8.0f;
        if (!cmd.usage.empty()) {
            float uw = atlas_.measureWidth(cmd.usage, FontStyle::MonoStat);
            Vec4 uClip{detailX, ry, std::min(popX + popW * 0.56f, detailX + uw + 4.0f), ry + rowH};
            if (uClip.z > uClip.x + 12.0f) {
                pushText(cmd.usage, detailX, ry + 21.0f, FontStyle::MonoStat, {0.478f, 0.651f, 0.780f, 0.78f}, uClip, glyphs);
                detailX = uClip.z + 10.0f;
            }
        } else {
            detailX = std::max(detailX, popX + 116.0f);
        }
        Vec4 dClip{detailX, ry, popX + popW - 18.0f, ry + rowH};
        if (dClip.z > dClip.x + 30.0f) {
            pushText(cmd.description, detailX, ry + 21.5f, FontStyle::SansSmall,
                     isSel ? Vec4{0.945f, 0.965f, 0.985f, 0.95f} : Vec4{0.686f, 0.816f, 0.910f, 0.82f}, dClip, glyphs);
        }
        registerHit(HitKind::ZeronSlashCommandRow, idx, popX + 8.0f, ry + 1.0f, popW - 16.0f, rowH - 2.0f, cmd.label);
    }
}

// ---------------------------------------------------------------------------
// Screen 3: Workbench (Full 2-Column Pure-GPU Workbench + Coax Fenwick/Springs)
// ---------------------------------------------------------------------------

void DesktopEngine::renderWorkbench(
    float vw, float vh,
    const Vec4 &cAccent, const Vec4 &cIce, const Vec4 &cInk, const Vec4 &cMuted,
    const Vec4 &cOk, const Vec4 &cWarn, const Vec4 &cAlert, const Vec4 &cCard,
    const Vec4 &cCardUser, const Vec4 &cWell, const Vec4 &cBtn, const Vec4 &cBtnPrim,
    std::vector<SlabInstance> &slabs, std::vector<GlyphInstance> &glyphs
) {
    Vec4 fullClip{0, 0, vw, vh};

    // ---- Top Chrome Bar ----
    float topH = 54.0f;
    pushSlab(slabs, 14, 10, vw - 28, topH - 10, fullClip, cCard, cAccent, 12, 0.72f, 0, 0, 0, 0, 0.34f);
    pushSlab(slabs, 26, 19, 26, 26, fullClip, {0.01f, 0.03f, 0.08f, 1.0f}, cAccent, 6, 0.5f, 0, 9, 0, 0, 0.42f);
    pushText("Psionic Code", 62, 37, FontStyle::SansTitle, cIce, fullClip, glyphs);

    // Theme pills (Psionic / Darklit / Arcade)
    float tx = 205.0f;
    struct ThemeBtn { const char *lbl; DesktopTheme th; HitKind hk; };
    ThemeBtn tBtns[3] = {
        {"Psionic", DesktopTheme::Psionic, HitKind::ThemePsionic},
        {"Darklit", DesktopTheme::Darklit, HitKind::ThemeDarklit},
        {"Arcade",  DesktopTheme::Arcade,  HitKind::ThemeArcade},
    };
    for (const auto &tb : tBtns) {
        bool active = (theme_ == tb.th);
        float bw = atlas_.measureWidth(tb.lbl, FontStyle::SansSmall) + 18.0f;
        pushSlab(slabs, tx, 19, bw, 26, fullClip, active ? cBtnPrim : cBtn, cAccent, 8, 0.6f, active ? 0.25f : 0.0f, 2, 0, 0, active ? 0.70f : 0.28f);
        pushText(tb.lbl, tx + 9, 36, FontStyle::SansSmall, active ? cIce : cMuted, fullClip, glyphs);
        registerHit(tb.hk, 0, tx, 19, bw, 26, tb.lbl);
        tx += bw + 6.0f;
    }

    // Right side of top bar: Permission Mode Chip ("Allow all" default) + Screen buttons + Replay
    float rx = vw - 26.0f;
    auto pushTopBtn = [&](const std::string &lbl, HitKind hk, Vec4 acc, float borderA) {
        float bw = atlas_.measureWidth(lbl, FontStyle::SansSmall) + 18.0f;
        rx -= bw;
        float hov = (hoveredHit_.kind == hk) ? 0.28f : 0.0f;
        pushSlab(slabs, rx, 19, bw, 26, fullClip, cBtn, acc, 8, 0.55f, hov, 2, 0, 0, borderA);
        pushText(lbl, rx + 9, 36, FontStyle::SansSmall, borderA > 0.40f ? acc : cIce, fullClip, glyphs);
        registerHit(hk, 0, rx, 19, bw, 26, lbl);
        rx -= 6.0f;
    };

    pushTopBtn("Replay", HitKind::Replay, cAccent, 0.32f);
    pushTopBtn("Chat", HitKind::ScreenChat, cAccent, 0.32f);
    pushTopBtn("Onboarding", HitKind::ScreenOnboarding, cAccent, 0.32f);
    pushTopBtn(permissionModeLabel(), HitKind::PermissionChip, permissionMode_ == PermissionMode::BypassPermissions ? cOk : cWarn, 0.52f);

    // ---- 2-Column Layout ----
    float pad = 14.0f;
    float contentTop = topH + 10.0f;
    bool twoCol = vw >= 900.0f;
    float leftW = twoCol ? std::floor((vw - pad * 3.0f) * 0.56f) : (vw - pad * 2.0f);
    float rightX = pad + leftW + pad;
    float rightW = vw - rightX - pad;

    float composerH = 46.0f;
    float composerY = vh - composerH - pad;
    float streamBottom = composerY - 12.0f;
    float streamH = std::max(120.0f, streamBottom - contentTop);
    Vec4 leftClip{pad, contentTop, pad + leftW, streamBottom};

    // ---- Left Column: Coax Fenwick Virtual-List Chat Cards ----
    const size_t nCards = cards_.size();
    std::vector<int64_t> fenwickTree(nCards + 2, 0);
    std::vector<int64_t> fenwickHeights(nCards + 2, 0);
    cui3d_bridge_zeratul_fenwick_clear(fenwickTree.data(), fenwickTree.size(), fenwickHeights.data(), fenwickHeights.size());

    auto resolveTokCol = [&](TokenColorKind k) -> Vec4 {
        switch (k) {
            case TokenColorKind::Ink:    return cInk;
            case TokenColorKind::Muted:  return cMuted;
            case TokenColorKind::Accent: return cAccent;
            case TokenColorKind::Ice:    return cIce;
            case TokenColorKind::Ok:     return cOk;
            case TokenColorKind::Warn:   return cWarn;
        }
        return cInk;
    };

    float yCur = contentTop - scrollY_;
    for (size_t ci = 0; ci < nCards; ++ci) {
        const auto &card = cards_[ci];
        float innerW = leftW - 28.0f;
        float lx = 14.0f, ly = 44.0f, lineH = 20.5f;
        for (const auto &tok : card.tokens) {
            if (tok.isNewline) { lx = 14.0f; ly += lineH; continue; }
            float tw = atlas_.measureWidth(tok.text, tok.style);
            float pPad = tok.isPill ? 4.5f : 0.0f;
            if (lx > 14.0f && lx + tw + pPad * 2 > 14.0f + innerW) { lx = 14.0f; ly += lineH; }
            lx += tw + pPad * 2;
        }
        float cardH = std::max(84.0f, ly + 22.0f);
        cui3d_bridge_zeratul_fenwick_set_height(
            fenwickTree.data(), fenwickTree.size(),
            fenwickHeights.data(), fenwickHeights.size(),
            static_cast<int64_t>(ci + 1),
            static_cast<int64_t>(cardH + 12.0f)
        );

        if (yCur + cardH >= contentTop && yCur <= streamBottom) {
            pushSlab(slabs, pad, yCur, leftW, cardH, leftClip, card.isUser ? cCardUser : cCard, card.isUser ? cIce : cAccent, 12, 0.80f, 0, 0, 0, 0, card.isUser ? 0.34f : 0.50f);
            pushSlab(slabs, pad + 14, yCur + 12, 16, 16, leftClip, cWell, card.isUser ? cIce : cOk, 4, 0, 0, 3, static_cast<float>(simClock_ * 3.0), 0, 0, 1.0f);
            pushText(card.label, pad + 38, yCur + 25, FontStyle::SansBold, cIce, leftClip, glyphs);

            float gx = pad + 14.0f, gy = yCur + 48.0f;
            for (size_t ti = 0; ti < card.tokens.size(); ++ti) {
                const auto &tok = card.tokens[ti];
                if (tok.isNewline) { gx = pad + 14.0f; gy += lineH; continue; }
                float tw = atlas_.measureWidth(tok.text, tok.style);
                float pPad = tok.isPill ? 4.5f : 0.0f;
                bool isSp = trimCopy(tok.text).empty();
                if (!isSp && gx > pad + 14.0f && gx + tw + pPad * 2 > pad + leftW - 14.0f) { gx = pad + 14.0f; gy += lineH; }
                if (isSp && gx == pad + 14.0f) continue;

                float ageMs = static_cast<float>(std::max(0.0, (simClock_ - (ti < card.tokenTimes.size() ? card.tokenTimes[ti] : 0.0)) * 1000.0));
                float tAlpha = cui3d_bridge_stream_token_alpha(ageMs);
                float liftPt = cui3d_bridge_stream_token_lift_pt(ageMs, dpr_);
                if (tok.isPill && !isSp) {
                    pushSlab(slabs, gx, gy - 13.0f, tw + pPad * 2, 17.5f, leftClip, {0.06f, 0.09f, 0.14f, 0.88f * tAlpha}, cAccent, 5, 0, 0, 6, 0, 0, 0.28f);
                }
                Vec4 tc = resolveTokCol(tok.colorKind);
                tc.w *= tAlpha;
                pushText(tok.text, gx + pPad, gy, tok.style, tc, leftClip, glyphs, liftPt);
                gx += tw + pPad * 2;
            }
        }
        yCur += cardH + 12.0f;
    }

    lastFenwickTotalPt_ = cui3d_bridge_zeratul_fenwick_prefix(
        fenwickTree.data(), fenwickTree.size(),
        static_cast<int64_t>(nCards),
        static_cast<int64_t>(nCards)
    );
    maxScrollY_ = std::max(0.0f, static_cast<float>(lastFenwickTotalPt_) - streamH + 20.0f);
    if (isFollowingTail_) scrollY_ = maxScrollY_;

    // Composer at bottom of left column
    renderComposerBar(
        pad, composerY, leftW, composerH, fullClip,
        cAccent, cIce, cInk, cMuted, cWell, cBtnPrim,
        "Ask Psionic Code...",
        zeratulTurnStatus_ == "running",
        slabs, glyphs
    );

    // ---- Right Column: Stack Status + Spring Diff Card + #authority Approval + 120Hz Voice Ribbon ----
    if (twoCol) {
        float ry = contentTop;
        Vec4 rightClip{rightX, contentTop, rightX + rightW, vh - pad};

        // 1. Live Linux Stack Card
        float stackH = 114.0f;
        pushSlab(slabs, rightX, ry, rightW, stackH, rightClip, cCard, cAccent, 12, 0.78f, 0, 0, 0, 0, 0.48f);
        pushText("Local Linux CUDA Stack", rightX + 14, ry + 24, FontStyle::SansBold, cIce, rightClip, glyphs);
        pushText(renderer_.deviceName().substr(0, 42), rightX + 14, ry + 44, FontStyle::MonoStat, cAccent, rightClip, glyphs);
        auto drawPill = [&](float px, float py, const std::string &lbl, bool ok) {
            float pw = atlas_.measureWidth(lbl, FontStyle::MonoStat) + 16.0f;
            Vec4 col = ok ? cOk : cMuted;
            pushSlab(slabs, px, py, pw, 22, rightClip, cWell, col, 6, 0, 0, 6, 0, 0, 0.42f);
            pushText(lbl, px + 8, py + 15, FontStyle::MonoStat, col, rightClip, glyphs);
            return pw + 8.0f;
        };
        float px = rightX + 14.0f;
        px += drawPill(px, ry + 62, stackStatus_.qwen4WarmOn8093 ? "PQ4A :8093" : "PQ4A off", stackStatus_.qwen4WarmOn8093);
        px += drawPill(px, ry + 62, stackStatus_.zealotGateReadyOn8094 ? "Zealot :8094" : "Zealot off", stackStatus_.zealotGateReadyOn8094);
        drawPill(px, ry + 62, stackStatus_.dragoonReadyOn8095 ? "Dragoon :8095" : "Dragoon off", stackStatus_.dragoonReadyOn8095);
        registerHit(HitKind::RefreshStack, 0, rightX, ry, rightW, stackH, "Refresh stack");
        ry += stackH + 12.0f;

        // 2. Collapsible Coax-Spring Diff / Code Card with Copy->Check morph
        float diffBodyH = 128.0f * diffExpandAnim_;
        float diffH = 44.0f + diffBodyH;
        pushSlab(slabs, rightX, ry, rightW, diffH, rightClip, cCard, cAccent, 12, 0.78f, 0, 0, 0, 0, 0.42f);
        pushSlab(slabs, rightX + 14, ry + 14, 16, 16, rightClip, cWell, cAccent, 4, 0, 0, 7, 0, 0, 0);
        pushText("coalesce-ui3d-demo.coax", rightX + 38, ry + 27, FontStyle::MonoBold, cIce, rightClip, glyphs);
        registerHit(HitKind::DiffToggle, 0, rightX, ry, rightW - 44, 42, "Toggle diff");

        float copyMorph = (simClock_ - copiedDemoAt_ < 1.5) ? 1.0f : 0.0f;
        pushSlab(slabs, rightX + rightW - 34, ry + 11, 22, 22, rightClip, cMuted, copyMorph > 0.5f ? cOk : cAccent, 4, 0, 0, 4, copyMorph, 0, 0);
        registerHit(HitKind::CopyCode, 0, rightX + rightW - 38, ry + 8, 30, 28, "Copy Coax snippet");

        if (diffExpandAnim_ > 0.05f) {
            Vec4 codeClip{rightX + 12, ry + 42, rightX + rightW - 12, ry + diffH - 8};
            pushSlab(slabs, rightX + 12, ry + 42, rightW - 24, std::max(4.0f, diffBodyH - 10.0f), codeClip, cWell, cAccent, 8, 0.5f, 0, 1, 0, 0, 0.25f);
            auto lines = highlightCode(kDemoCodeSnippet);
            float cy = ry + 60.0f;
            for (const auto &cl : lines) {
                float cx = rightX + 20.0f;
                for (const auto &ct : cl.tokens) {
                    pushText(ct.text, cx, cy, FontStyle::MonoStat, syntaxColorFor(ct.color), codeClip, glyphs);
                    cx += atlas_.measureWidth(ct.text, FontStyle::MonoStat);
                }
                cy += 17.5f;
            }
        }
        ry += diffH + 12.0f;

        // 3. Single-Winner #authority Coax Approval Admission Card
        float appH = 104.0f;
        Vec4 appAcc = (approvalState_ == 1) ? cOk : ((approvalState_ == 2) ? cAlert : cWarn);
        pushSlab(slabs, rightX, ry, rightW, appH, rightClip, cCard, appAcc, 12, 0.78f, 0, 0, 0, 0, 0.54f);
        std::string appStateStr = (approvalState_ == 1) ? "Allowed (locked)" : ((approvalState_ == 2) ? "Denied (locked)" : "Pending admission");
        pushText("#authority Approval Broker", rightX + 14, ry + 25, FontStyle::SansBold, cIce, rightClip, glyphs);
        pushText(appStateStr, rightX + 14, ry + 45, FontStyle::MonoStat, appAcc, rightClip, glyphs);

        float bx = rightX + 14.0f, by = ry + 60.0f, bh = 30.0f;
        auto drawAppBtn = [&](const char *lbl, HitKind hk, Vec4 fill, Vec4 acc) {
            float bw = atlas_.measureWidth(lbl, FontStyle::SansButton) + 22.0f;
            pushSlab(slabs, bx, by, bw, bh, rightClip, fill, acc, 8, 0.65f, hoveredHit_.kind == hk ? 0.30f : 0.0f, 2, 0, 0, 0.55f);
            pushText(lbl, bx + 11, by + 19.5f, FontStyle::SansButton, cIce, rightClip, glyphs);
            registerHit(hk, 0, bx, by, bw, bh, lbl);
            bx += bw + 8.0f;
        };
        drawAppBtn("Allow", HitKind::AllowApproval, cBtnPrim, cOk);
        drawAppBtn("Deny",  HitKind::DenyApproval,  {0.185f, 0.045f, 0.058f, 0.94f}, cAlert);
        drawAppBtn("Reset", HitKind::ResetApproval, cBtn, cMuted);
        ry += appH + 12.0f;

        // 4. 120 Hz 16-bar Voice & Telemetry Spectrum Ribbon (Kind 5)
        float voiceH = 82.0f;
        pushSlab(slabs, rightX, ry, rightW, voiceH, rightClip, cWell, voiceSpectrumLive_ ? cAccent : cMuted, 12, 0.6f, 0, 5, voiceSpectrumLive_ ? 0.85f : 0.25f, 0, voiceSpectrumLive_ ? 0.58f : 0.30f);
        pushText(voiceSpectrumLive_ ? "120 Hz Spectrum · Active" : "120 Hz Spectrum · Standby", rightX + 14, ry + 20, FontStyle::MonoStat, voiceSpectrumLive_ ? cIce : cMuted, rightClip, glyphs);
        registerHit(HitKind::VoiceRibbon, 0, rightX, ry, rightW, voiceH, "Voice spectrum ribbon");
    }
}

// ---------------------------------------------------------------------------
// Zero-Core Plugin Registry & Pure-GPU Plugins Control Center
// ---------------------------------------------------------------------------

static const std::vector<DesktopPluginDescriptor> &desktopPluginCatalog() {
    static const std::vector<DesktopPluginDescriptor> kCatalog = {
        {"psionic/oa-tbench",        "Terminal-Bench",          "Workbench nav, /tbench picker, task brief, telemetry",  true,  false},
        {"psionic/oa-fenix-sandbox", "Fenix Repo Sandbox",      "Repo nav, CoW diff/reset bar, starter cards, /fenix",   true,  false},
        {"psionic/desktop-files",    "File Tree & Diff Viewer", "Sidebar Threads/Files tabs, file tree, Diff viewer",    true,  false},
        {"psionic/desktop-split",    "Split Chat Panes",        "Top-bar Split toggle and binary split sash panes",      true,  false},
        {"psionic/desktop-triage",   "Sidebar Triage Filters",  "6-state urgency filter bar in left sidebar",            true,  false},
        {"psionic/oa-voice",         "Voice & Audio",           "Composer microphone button and voice spectrum ribbon",  true,  false},
        {"psionic/desktop-perf-hud", "GPU Frame HUD",           "Corner FPS and idle telemetry badge",                   true,  false},
        {"psionic/core-shell",            "Shell Execution",         "Run bash commands in the active workspace",             false, true},
        {"psionic/core-filesystem",       "File Operations",         "Read, write, and edit workspace files",                 false, true},
        {"psionic/core-search",           "Code Search",             "Glob and grep workspace files",                         false, true},
        {"psionic/core-web",              "Web Search & Fetch",      "Search the web and read documentation pages",           false, true},
        {"psionic/core-subagents",        "Subagents",               "Delegate parallel work to specialist subagents",        false, true},
        {"psionic/core-coding-harness",   "Coding Harness & Plan",   "Read-only planning, patches, and verification (/plan)", false, true},
        {"psionic/core-mcp",              "MCP Servers",             "Connect external Model Context Protocol tools",         false, true},
        {"psionic/oa-goals-rsi",          "Goals & RSI",             "Autonomous experiment loops (/rsi, /goal)",             false, true},
        {"psionic/core-memory",           "Session Memory",          "Standing instructions across sessions (/remember)",     false, true},
        {"psionic/core-session-commands", "Session Commands",        "Model switch, compact, infer, clear, and help",         false, true},
    };
    return kCatalog;
}

static std::string resolveDefaultPluginLedgerPath() {
    const char *home = std::getenv("HOME");
    return std::string(home && *home ? home : "/tmp") + "/.openagents/plugins/trust-ledger.json";
}

static void parseJsonStringArrayAfterKey(const std::string &json, const std::string &key, size_t startPos, std::set<std::string> &out) {
    size_t kPos = json.find("\"" + key + "\"", startPos);
    if (kPos == std::string::npos) return;
    size_t openBr = json.find('[', kPos);
    size_t closeBr = (openBr != std::string::npos) ? json.find(']', openBr) : std::string::npos;
    if (openBr == std::string::npos || closeBr == std::string::npos) return;
    size_t p = openBr + 1;
    while (p < closeBr) {
        size_t q1 = json.find('"', p);
        if (q1 == std::string::npos || q1 >= closeBr) break;
        size_t q2 = json.find('"', q1 + 1);
        if (q2 == std::string::npos || q2 >= closeBr) break;
        std::string item = json.substr(q1 + 1, q2 - q1 - 1);
        if (!item.empty()) out.insert(item);
        p = q2 + 1;
    }
}

void DesktopEngine::loadPluginLedgerFastSync() {
    plugins_.enabledIds.clear();
    plugins_.disabledIds.clear();
    plugins_.disableAllDefaults = false;

    std::string path = plugins_.ledgerPathOverride.empty() ? resolveDefaultPluginLedgerPath() : plugins_.ledgerPathOverride;
    std::ifstream ifs(path);
    if (!ifs.is_open()) return;
    std::string raw((std::istreambuf_iterator<char>(ifs)), std::istreambuf_iterator<char>());
    if (raw.empty()) return;

    size_t daPos = raw.find("\"disableAllDefaults\"");
    if (daPos != std::string::npos) {
        size_t tPos = raw.find("true", daPos);
        size_t nlPos = raw.find('\n', daPos);
        if (tPos != std::string::npos && (nlPos == std::string::npos || tPos < nlPos)) {
            plugins_.disableAllDefaults = true;
        }
    }
    size_t userPos = raw.find("\"user\"");
    size_t searchFrom = (userPos != std::string::npos) ? userPos : 0;
    parseJsonStringArrayAfterKey(raw, "enabled", searchFrom, plugins_.enabledIds);
    parseJsonStringArrayAfterKey(raw, "disabled", searchFrom, plugins_.disabledIds);
}

void DesktopEngine::savePluginLedgerAtomicSync() const {
    std::string path = plugins_.ledgerPathOverride.empty() ? resolveDefaultPluginLedgerPath() : plugins_.ledgerPathOverride;
    namespace fs = std::filesystem;
    std::error_code ec;
    fs::path p(path);
    if (p.has_parent_path()) fs::create_directories(p.parent_path(), ec);

    auto writeSet = [](std::string &s, const std::set<std::string> &items) {
        s += "[";
        bool first = true;
        for (const auto &it : items) {
            if (!first) s += ", ";
            first = false;
            s += "\"" + jsonEscape(it) + "\"";
        }
        s += "]";
    };

    std::string out = "{\n";
    out += "  \"schemaVersion\": 1,\n";
    out += "  \"disableAllDefaults\": ";
    out += plugins_.disableAllDefaults ? "true" : "false";
    out += ",\n";
    out += "  \"scopedRules\": {\n";
    out += "    \"user\": {\n";
    out += "      \"enabled\": ";
    writeSet(out, plugins_.enabledIds);
    out += ",\n      \"disabled\": ";
    writeSet(out, plugins_.disabledIds);
    out += "\n    }\n  }\n}\n";

    std::string tmpPath = path + ".tmp";
    {
        std::ofstream ofs(tmpPath, std::ios::trunc);
        if (!ofs.is_open()) return;
        ofs << out;
    }
    ::chmod(tmpPath.c_str(), 0600);
    ::rename(tmpPath.c_str(), path.c_str());
}

void DesktopEngine::setPluginLedgerPathOverride(const std::string &path) {
    plugins_.ledgerPathOverride = path;
    loadPluginLedgerFastSync();
    reconcileUiAfterPluginChange();
}

bool DesktopEngine::isPluginEnabled(const std::string &pluginId) const {
    if (plugins_.disabledIds.count(pluginId) > 0) return false;
    if (plugins_.enabledIds.count(pluginId) > 0) return true;
    if (plugins_.disableAllDefaults) return false;
    for (const auto &d : desktopPluginCatalog()) {
        if (d.id == pluginId) return d.defaultEnabled;
    }
    return false;
}

int DesktopEngine::enabledPluginCount() const {
    int n = 0;
    for (const auto &d : desktopPluginCatalog()) {
        if (isPluginEnabled(d.id)) ++n;
    }
    return n;
}

int DesktopEngine::totalPluginCount() const {
    return static_cast<int>(desktopPluginCatalog().size());
}

bool DesktopEngine::isBareModelMode() const {
    return enabledPluginCount() == 0;
}

void DesktopEngine::reconcileUiAfterPluginChange() {
    if (!isPluginEnabled("psionic/desktop-files")) {
        if (sidebar_.activeTab == 1) sidebar_.activeTab = 0;
        zeronSuite_.diffOpen = false;
        zeronSuite_.diffPanelRect = {};
    }
    if (!isPluginEnabled("psionic/desktop-split")) {
        zeronSuite_.splitEnabled = false;
    }
    if (!isPluginEnabled("psionic/desktop-triage")) {
        sidebar_.triageFilter = CUI3D_DESKTOP_TRIAGE_ALL;
    }
    if (!isPluginEnabled("psionic/oa-tbench") && activeScreen_ == DesktopScreen::Workbench) {
        activeScreen_ = DesktopScreen::MinimalChat;
    }
    if (slashMenuOpen_) updateSlashMenuForComposer();
    if (zeronSuite_.cmdOpen) refreshCommandPaletteResults();
}

void DesktopEngine::setPluginEnabled(const std::string &pluginId, bool enabled) {
    bool isDefaultOn = false;
    for (const auto &d : desktopPluginCatalog()) {
        if (d.id == pluginId) { isDefaultOn = d.defaultEnabled; break; }
    }
    if (enabled) {
        plugins_.disabledIds.erase(pluginId);
        if (!isDefaultOn || plugins_.disableAllDefaults) plugins_.enabledIds.insert(pluginId);
        else plugins_.enabledIds.erase(pluginId);
    } else {
        plugins_.enabledIds.erase(pluginId);
        if (isDefaultOn && !plugins_.disableAllDefaults) plugins_.disabledIds.insert(pluginId);
        else plugins_.disabledIds.erase(pluginId);
    }
    reconcileUiAfterPluginChange();
    savePluginLedgerAtomicSync();
}

void DesktopEngine::togglePlugin(const std::string &pluginId) {
    setPluginEnabled(pluginId, !isPluginEnabled(pluginId));
}

void DesktopEngine::disableAllPlugins() {
    plugins_.disableAllDefaults = true;
    plugins_.enabledIds.clear();
    plugins_.disabledIds.clear();
    reconcileUiAfterPluginChange();
    savePluginLedgerAtomicSync();
}

void DesktopEngine::resetDefaultPlugins() {
    plugins_.disableAllDefaults = false;
    plugins_.enabledIds.clear();
    plugins_.disabledIds.clear();
    reconcileUiAfterPluginChange();
    savePluginLedgerAtomicSync();
}

void DesktopEngine::enableAllUiPluginsForTesting() {
    plugins_.disableAllDefaults = false;
    plugins_.disabledIds.clear();
    for (const auto &d : desktopPluginCatalog()) {
        if (d.isUi) plugins_.enabledIds.insert(d.id);
    }
    reconcileUiAfterPluginChange();
}

void DesktopEngine::togglePluginsModal() {
    plugins_.modalOpen = !plugins_.modalOpen;
    if (plugins_.modalOpen) {
        zeronSuite_.cmdOpen = false;
        slashMenuOpen_ = false;
        plugins_.modalScrollY = 0.0f;
    } else {
        plugins_.modalRect = {};
    }
}

void DesktopEngine::closePluginsModal() {
    plugins_.modalOpen = false;
    plugins_.modalRect = {};
}

void DesktopEngine::setPluginsModalFilter(int filterIdx) {
    plugins_.modalFilter = std::clamp(filterIdx, 0, 2);
    plugins_.modalScrollY = 0.0f;
}

std::vector<DesktopPluginDescriptor> DesktopEngine::filteredPluginDescriptors() const {
    std::vector<DesktopPluginDescriptor> out;
    for (const auto &d : desktopPluginCatalog()) {
        if (plugins_.modalFilter == 1 && !d.isUi) continue;
        if (plugins_.modalFilter == 2 && d.isUi) continue;
        out.push_back(d);
    }
    return out;
}

void DesktopEngine::renderPluginsControlCenterModal(
    float vw, float vh,
    std::vector<SlabInstance> &slabs, std::vector<GlyphInstance> &glyphs
) {
    Vec4 fullClip{0.0f, 0.0f, vw, vh};
    float mw = std::min(660.0f, std::max(400.0f, vw - 80.0f));
    float mh = std::min(580.0f, std::max(340.0f, vh - 96.0f));
    float mx = std::floor((vw - mw) * 0.5f);
    float my = std::floor((vh - mh) * 0.5f);
    plugins_.modalRect = {mx, my, mw, mh};

    // Full-screen obsidian scrim + opaque obsidian card
    pushSlab(slabs, 0.0f, 0.0f, vw, vh, fullClip, {0.010f, 0.015f, 0.025f, 0.78f}, {0, 0, 0, 0}, 0, 0, 0, 6);
    pushSlab(slabs, mx, my, mw, mh, fullClip, {0.024f, 0.048f, 0.092f, 1.0f}, {0.498f, 0.847f, 1.0f, 0.85f}, 12.0f, 22.0f, 0.0f, 12.0f, 1.0f, 0.0f, 0.92f, 0.0f);

    std::string hdr = "Plugins · " + std::to_string(enabledPluginCount()) + "/" + std::to_string(totalPluginCount()) + " enabled";
    pushText(hdr, mx + 18.0f, my + 28.0f, FontStyle::SansBold, {0.945f, 0.965f, 0.985f, 1.0f}, fullClip, glyphs);

    // Header action buttons: Close (x), Defaults, Bare Model
    float bx = mx + mw - 16.0f;
    float closeW = 26.0f;
    bx -= closeW;
    pushSlab(slabs, bx, my + 12.0f, closeW, 24.0f, fullClip, {0.05f, 0.08f, 0.13f, 0.95f}, {0.42f, 0.76f, 0.85f, 0.45f}, 6.0f, 0, 0, 12.0f, 0, 0, 0.45f);
    pushText("x", bx + 9.5f, my + 27.5f, FontStyle::SansSmall, {0.75f, 0.86f, 0.95f, 1.0f}, fullClip, glyphs);
    registerHit(HitKind::PluginsModalClose, 0, bx, my + 12.0f, closeW, 24.0f, "Close plugins");

    float defW = atlas_.measureWidth("Defaults", FontStyle::SansSmall) + 16.0f;
    bx -= (defW + 8.0f);
    pushSlab(slabs, bx, my + 12.0f, defW, 24.0f, fullClip, {0.05f, 0.08f, 0.13f, 0.95f}, {0.42f, 0.76f, 0.85f, 0.55f}, 6.0f, 0, 0, 12.0f, 0, 0, 0.55f);
    pushText("Defaults", bx + 8.0f, my + 27.5f, FontStyle::SansSmall, {0.78f, 0.92f, 1.0f, 1.0f}, fullClip, glyphs);
    registerHit(HitKind::PluginsResetDefaults, 0, bx, my + 12.0f, defW, 24.0f, "Reset default plugins");

    float bareW = atlas_.measureWidth("Bare Model", FontStyle::SansSmall) + 16.0f;
    bx -= (bareW + 8.0f);
    bool bareActive = isBareModelMode();
    pushSlab(slabs, bx, my + 12.0f, bareW, 24.0f, fullClip,
             bareActive ? Vec4{0.20f, 0.07f, 0.08f, 0.95f} : Vec4{0.05f, 0.08f, 0.13f, 0.95f},
             bareActive ? Vec4{0.96f, 0.45f, 0.45f, 0.85f} : Vec4{0.96f, 0.65f, 0.35f, 0.55f},
             6.0f, 0, 0, 12.0f, 0, 0, 0.60f);
    pushText("Bare Model", bx + 8.0f, my + 27.5f, FontStyle::SansSmall,
             bareActive ? Vec4{1.0f, 0.72f, 0.72f, 1.0f} : Vec4{0.96f, 0.78f, 0.52f, 1.0f}, fullClip, glyphs);
    registerHit(HitKind::PluginsDisableAll, 0, bx, my + 12.0f, bareW, 24.0f, "Disable all plugins (Bare Model)");

    // Filter tabs: All | UI & Workspace | Core Tools
    static const char *kTabs[3] = {"All", "UI & Workspace", "Core Tools"};
    float tx = mx + 18.0f;
    float ty = my + 48.0f;
    for (int ti = 0; ti < 3; ++ti) {
        float tw = atlas_.measureWidth(kTabs[ti], FontStyle::SansSmall) + 18.0f;
        bool active = (plugins_.modalFilter == ti);
        pushSlab(slabs, tx, ty, tw, 24.0f, fullClip,
                 active ? Vec4{0.06f, 0.20f, 0.30f, 0.95f} : Vec4{0.04f, 0.06f, 0.10f, 0.85f},
                 active ? Vec4{0.498f, 0.847f, 1.0f, 0.90f} : Vec4{0.25f, 0.35f, 0.45f, 0.45f},
                 6.0f, 0, 0, 12.0f, 0, 0, active ? 0.80f : 0.35f);
        pushText(kTabs[ti], tx + 9.0f, ty + 16.0f, FontStyle::SansSmall,
                 active ? Vec4{0.84f, 0.96f, 1.0f, 1.0f} : Vec4{0.62f, 0.72f, 0.82f, 1.0f}, fullClip, glyphs);
        registerHit(HitKind::PluginsFilterTab, ti, tx, ty, tw, 24.0f, kTabs[ti]);
        tx += tw + 8.0f;
    }

    pushSlab(slabs, mx + 14.0f, my + 80.0f, mw - 28.0f, 1.0f, fullClip, {0.42f, 0.76f, 0.85f, 0.18f}, {0, 0, 0, 0}, 0, 0, 0, 6);

    auto items = filteredPluginDescriptors();
    float listTop = my + 88.0f;
    float listBottom = my + mh - 36.0f;
    float listH = std::max(80.0f, listBottom - listTop);
    float rowH = 48.0f;
    float totalH = static_cast<float>(items.size()) * rowH;
    plugins_.modalMaxScrollY = std::max(0.0f, totalH - listH);
    plugins_.modalScrollY = std::clamp(plugins_.modalScrollY, 0.0f, plugins_.modalMaxScrollY);
    Vec4 listClip{mx + 12.0f, listTop, mx + mw - 12.0f, listBottom};

    for (size_t i = 0; i < items.size(); ++i) {
        float ry = listTop + static_cast<float>(i) * rowH - plugins_.modalScrollY;
        if (ry + rowH < listTop || ry > listBottom) continue;
        const auto &d = items[i];
        bool on = isPluginEnabled(d.id);
        bool hov = (hoveredHit_.kind == HitKind::PluginToggleRow && hoveredHit_.index == static_cast<int>(i));
        pushSlab(slabs, mx + 16.0f, ry + 2.0f, mw - 32.0f, rowH - 5.0f, listClip,
                 hov ? Vec4{0.06f, 0.12f, 0.19f, 0.95f} : Vec4{0.032f, 0.056f, 0.095f, 0.90f},
                 on ? Vec4{0.25f, 0.82f, 0.56f, 0.55f} : Vec4{0.26f, 0.34f, 0.44f, 0.35f},
                 7.0f, 0, 0, 12.0f, 0, 0, on ? 0.55f : 0.30f);

        pushText(d.title, mx + 28.0f, ry + 20.0f, FontStyle::SansBold, {0.93f, 0.96f, 0.99f, 1.0f}, listClip, glyphs);
        float titleW = atlas_.measureWidth(d.title, FontStyle::SansBold);
        pushText(d.id, mx + 36.0f + titleW, ry + 20.0f, FontStyle::MonoStat, {0.48f, 0.65f, 0.78f, 0.78f}, listClip, glyphs);
        pushText(d.summary, mx + 28.0f, ry + 36.0f, FontStyle::SansSmall, {0.64f, 0.74f, 0.84f, 0.85f}, listClip, glyphs);

        // ON / OFF pill
        float pillW = 46.0f;
        float pillX = mx + mw - 28.0f - pillW;
        float pillY = ry + 11.0f;
        pushSlab(slabs, pillX, pillY, pillW, 24.0f, listClip,
                 on ? Vec4{0.06f, 0.24f, 0.17f, 0.98f} : Vec4{0.06f, 0.08f, 0.12f, 0.95f},
                 on ? Vec4{0.25f, 0.88f, 0.58f, 0.90f} : Vec4{0.35f, 0.42f, 0.52f, 0.50f},
                 12.0f, 0, 0, 12.0f, 0, 0, on ? 0.85f : 0.35f);
        const char *stLbl = on ? "ON" : "OFF";
        float stW = atlas_.measureWidth(stLbl, FontStyle::MonoStat);
        pushText(stLbl, pillX + (pillW - stW) * 0.5f, pillY + 15.5f, FontStyle::MonoStat,
                 on ? Vec4{0.58f, 0.98f, 0.76f, 1.0f} : Vec4{0.62f, 0.70f, 0.80f, 0.90f}, listClip, glyphs);
        registerHit(HitKind::PluginToggleRow, static_cast<int>(i), mx + 16.0f, ry + 2.0f, mw - 32.0f, rowH - 5.0f, d.title);
    }

    pushSlab(slabs, mx + 14.0f, my + mh - 32.0f, mw - 28.0f, 1.0f, fullClip, {0.42f, 0.76f, 0.85f, 0.15f}, {0, 0, 0, 0}, 0, 0, 0, 6);
    pushText("Synced to ~/.openagents/plugins/trust-ledger.json  ·  Esc to close", mx + 18.0f, my + mh - 12.0f, FontStyle::MonoStat, {0.48f, 0.65f, 0.78f, 0.80f}, fullClip, glyphs);
}

TelemetrySnapshot DesktopEngine::snapshot(int viewportW, int viewportH) const {
    TelemetrySnapshot s{};
    s.coaxSchemaId = cui3d_bridge_schema_id();
    s.theme = themeName();
    s.permissionMode = permissionModeWire();
    s.permissionLabel = permissionModeLabel();
    s.viewportWidthPt = viewportW;
    s.viewportHeightPt = viewportH;
    s.dpr = static_cast<double>(dpr_);
    s.renderPasses = 3;
    s.slabCount = lastSlabCount_;
    s.glyphCount = lastGlyphCount_;
    s.atlasCachedGlyphs = atlas_.glyphCount();
    s.atlasFillPercent = atlas_.fillPercent();
    s.loadedPsionicSans = atlas_.loadedPsionicSans();
    s.loadedPsionicMono = atlas_.loadedPsionicMono();
    s.approvalState = approvalState_;
    s.diffExpanded = diffExpanded_;
    s.voiceSpectrumLive = voiceSpectrumLive_;
    s.cardCount = static_cast<int>(cards_.size());
    s.fenwickTotalHeightPt = lastFenwickTotalPt_;
    s.a11yNodeCount = static_cast<int>(hitList_.size());
    return s;
}

} // namespace psionic
