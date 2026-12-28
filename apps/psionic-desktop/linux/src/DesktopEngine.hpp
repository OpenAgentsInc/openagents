#pragma once

#include "GlRenderer.hpp"
#include "GlyphAtlas.hpp"
#include "ZeratulClient.hpp"
#include "coalesce-ui3d-bridge.h"
#include "coalesce-ui3d-desktop-bridge.h"
#include "coalesce-ui3d-zeron-bridge.h"

#include <array>
#include <cstdint>
#include <functional>
#include <mutex>
#include <set>
#include <string>
#include <thread>
#include <unordered_map>
#include <vector>

namespace psionic {

enum class DesktopTheme : uint32_t {
    Darklit = CUI3D_THEME_DARKLIT,
    Arcade  = CUI3D_THEME_ARCADE,
    Psionic = CUI3D_THEME_PSIONIC,
};

enum class DesktopScreen {
    Onboarding = 0,
    MinimalChat = 1,
    Workbench = 2,
};

enum class DesktopRunMode {
    Live = 0,
    Demo = 1,
};

enum class PermissionMode {
    BypassPermissions = 0, // Default everywhere per OpenAgents governance ("Allow all")
    AutoEdit = 1,
    Plan = 2,
    Ask = 3,
};

struct DesktopLaunchConfig {
    // Instant-boot invariant (#15119): open directly into interactive live chat (zero onboarding loader).
    DesktopScreen screen = DesktopScreen::MinimalChat;
    DesktopRunMode mode = DesktopRunMode::Live;
    bool hasThemeOverride = false;
    DesktopTheme themeOverride = DesktopTheme::Psionic;
    bool onboardingAutoAdvance = true;

    static DesktopLaunchConfig parse(int argc, char **argv);
};

struct RectF {
    float x = 0, y = 0, w = 0, h = 0;
    bool contains(float px, float py) const {
        return px >= x && px <= x + w && py >= y && py <= y + h;
    }
};

enum class HitKind {
    None = 0,
    ThemePsionic,
    ThemeDarklit,
    ThemeArcade,
    PermissionChip,
    ScreenOnboarding,
    ScreenChat,
    ScreenWorkbench,
    NewSession,
    StopTurn,
    RefreshStack,
    Replay,
    Pause,
    DemoPrompt,
    DiffToggle,
    CopyCode,
    AllowApproval,
    DenyApproval,
    ResetApproval,
    VoiceRibbon,
    LatestPill,
    SendButton,
    ComposerInput,
    OnboardingStep,
    OnboardingReplay,
    OnboardingModeToggle,
    OnboardingEnter,
    MinimalChatReplay,
    MinimalChatCopyCode,
    ZeratulToggle,
    ZeratulCopy,
    StarterPrompt,
    MinimalSidebarToggle,
    MinimalSidebarResizeSash,
    MinimalSidebarNav,
    MinimalSidebarTriage,
    MinimalSidebarRepoToggle,
    MinimalSidebarMockRow,
    MinimalSidebarThemeCycle,
    ZeronCmdScopeTab,
    ZeronCmdPaletteRow,
    ZeronSlashCommandRow,
    ZeronSidebarTab,
    ZeronFileTreeRow,
    ZeronDiffToggle,
    ZeronDiffModeToggle,
    ZeronDiffClose,
    ZeronSplitToggle,
    ZeronSplitSash,
    ZeronSplitPaneFocus,
    ErgoRailButton,
    ErgoHistoryBack,
    ErgoHistoryForward,
    ErgoModeSwitch,
    ErgoRowOverflowBtn,
    ErgoRowOverflowAct,
    ErgoSettingsItem,
    ErgoSettingsClose,
    PluginsOpenButton,
    PluginsModalClose,
    PluginsDisableAll,
    PluginsResetDefaults,
    PluginsFilterTab,
    PluginToggleRow,
};

struct HitEntry {
    HitKind kind = HitKind::None;
    int index = 0;
    uint64_t idHash = 0;
    RectF rect{};
    std::string a11yLabel;
};

struct SidebarMockSession {
    std::string id;
    std::string repoId;
    std::string title;
    std::string subtitle;
    std::string badge;
    uint32_t urgency = CUI3D_CORE_URGENCY_IDLE;
    int liveSessionIndex = -1;
};

struct SidebarMockRepoGroup {
    std::string id;
    std::string name;
    std::string branch;
    std::vector<SidebarMockSession> items;
};

struct SidebarState {
    bool isOpen = true;
    float openAnim = 1.0f;
    float widthPt = CUI3D_DESKTOP_SIDEBAR_DEFAULT_W_PT;
    bool isResizing = false;
    float scrollY = 0.0f;
    float maxScrollY = 0.0f;
    RectF scrollAreaRect{};
    RectF sidebarOuterRect{};
    uint32_t triageFilter = CUI3D_DESKTOP_TRIAGE_ALL;
    std::set<std::string> collapsedRepoIds;
    std::unordered_map<std::string, float> repoExpandAnim;
    std::string selectedMockSessionId = "mock-oa-sidebar";
    std::vector<SidebarMockRepoGroup> mockGroups;
    std::unordered_map<uint64_t, std::string> repoHashToId;
    std::unordered_map<uint64_t, std::string> sessionHashToId;

    uint32_t coaxFrameSeq = 0;
    std::array<cui3d_core_instance_t, 256> coaxSlabs{};
    std::array<cui3d_text_run_t, 256> coaxTextRuns{};
    std::array<cui3d_hit_rect_t, 128> coaxHits{};
    std::array<cui3d_core_a11y_node_t, 128> coaxA11y{};
    std::array<uint8_t, 8192> coaxUtf8{};
    int activeTab = 0; // 0 = Threads, 1 = Files

    // Wave C12 (#15118) Ergonomics state (driven by Coax `sidebar_ergonomics.coax`)
    uint32_t openMode = CUI3D_SIDEBAR_OPEN_EXPANDED;
    bool isPeeking = false;
    float peekAnim = 0.0f;
    uint32_t workspaceMode = CUI3D_WORKSPACE_MODE_CHAT;
    cui3d_history_stack_t historyStack{};
    std::unordered_map<uint64_t, std::string> historyHashToId;
    std::set<std::string> pinnedIds = {"mock-oa-sidebar"};
    std::set<std::string> archivedIds;
    std::set<std::string> deletedIds;
    std::set<std::string> unreadIds = {"mock-oa-tbench", "mock-psi-zealot"};
    std::unordered_map<std::string, std::string> renamedTitles;
    std::string overflowSessionId;
    float overflowAnchorX = 0.0f;
    float overflowAnchorY = 0.0f;
    RectF overflowMenuRect{};
    std::string renamingSessionId;
    std::string renameDraft;
    RectF renameAirlockRect{};
    bool settingsOpen = false;
    uint32_t settingsSection = CUI3D_SETTINGS_GENERAL;
    RectF settingsSubnavRect{};
    std::string layoutPathOverride;
};

struct ZeronCommandEntry {
    std::string id;
    uint32_t scope = CUI3D_CMD_SCOPE_ALL;
    std::string label;
    std::string shortcut;
    uint64_t hash = 0;
};

struct SlashCommandEntry {
    std::string id;
    std::string label;
    std::string usage;
    std::string description;
    bool insertsWithSpace = false;
    std::string ownerPluginId;
};

struct DesktopPluginDescriptor {
    std::string id;
    std::string title;
    std::string summary;
    bool isUi = false;
    bool defaultEnabled = false;
};

struct DesktopPluginState {
    std::set<std::string> enabledIds;
    std::set<std::string> disabledIds;
    bool disableAllDefaults = false;
    std::string ledgerPathOverride;
    bool modalOpen = false;
    int modalFilter = 0; // 0 = All, 1 = UI & Workspace, 2 = Core Tools
    float modalScrollY = 0.0f;
    float modalMaxScrollY = 0.0f;
    RectF modalRect{};
};

struct ZeronDiffRowMeta {
    std::string lineNum;
    std::string code;
    std::string filePath;
    std::string statsLabel;
};

struct ZeronSuiteState {
    static constexpr size_t kDiffCap = 256;
    static constexpr size_t kTailCap = 256;

    uint32_t coaxFrameSeq = 0;
    std::array<cui3d_core_instance_t, 512> coaxSlabs{};
    std::array<cui3d_text_run_t, 512> coaxTextRuns{};
    std::array<cui3d_hit_rect_t, 192> coaxHits{};
    std::array<cui3d_core_a11y_node_t, 192> coaxA11y{};
    std::array<uint8_t, 16384> coaxUtf8{};

    // Command Palette
    bool cmdOpen = false;
    std::string cmdQuery;
    uint32_t cmdScope = CUI3D_CMD_SCOPE_ALL;
    int32_t cmdSelectedIndex = 0;
    RectF cmdModalRect{};
    std::string cmdLastExecutedId;
    std::vector<ZeronCommandEntry> cmdFiltered;

    // File Tree
    std::vector<cui3d_file_tree_entry_t> ftEntries;
    std::vector<std::string> ftNames;
    std::vector<std::string> ftPaths;
    std::string ftSelectedPath = "runtime/local/ui/ui3d/coalesce-ui3d-zeron.coax";
    float ftScrollY = 0.0f;
    float ftMaxScrollY = 0.0f;

    // Diff Viewer
    bool diffOpen = false;
    uint32_t diffMode = CUI3D_DIFF_MODE_UNIFIED;
    int64_t diffScrollY = 0;
    int64_t diffMaxScrollY = 0;
    RectF diffPanelRect{};
    std::vector<cui3d_diff_row_spec_t> diffRows;
    std::vector<ZeronDiffRowMeta> diffMeta;
    std::array<int64_t, kDiffCap + 1> diffFenwickTree{};
    std::array<int64_t, kDiffCap + 1> diffFenwickHeights{};

    // Split Panes
    bool splitEnabled = false;
    std::array<cui3d_split_node_t, 3> splitNodes{};
    uint32_t splitFocusedPaneId = 1;
    int32_t splitDraggingSashNode = -1;
    cui3d_core_v4_t splitViewportV4{};
    std::array<cui3d_split_pane_rect_t, CUI3D_SPLIT_MAX_PANES> splitOutPanes{};
    std::array<cui3d_split_sash_rect_t, CUI3D_SPLIT_MAX_PANES> splitOutSashes{};
    uint32_t splitPaneCount = 0;
    uint32_t splitSashCount = 0;

    // Dual-Channel Tail Streaming (ZRN-A2)
    cui3d_tail_stream_state_t tailState{};
    std::array<int64_t, kTailCap + 1> tailTree{};
    std::array<int64_t, kTailCap + 1> tailHeights{};
};

enum class OnboardingStatus : int {
    Pending = 0,
    Loading = 1,
    Done = 2,
    Fallback = 3,
};

struct OnboardingPhase {
    std::string id;
    float iconIndex = 0.0f;
    std::string title;
    double demoDurationSec = 0.75;
    std::string demoTelemetry;
    OnboardingStatus status = OnboardingStatus::Pending;
    std::string telemetry;
    double startedAt = 0.0;
    float checkPopAnim = 0.0f;
    float checkPopVel = 0.0f;
};

enum class TokenColorKind {
    Ink,
    Muted,
    Accent,
    Ice,
    Ok,
    Warn,
};

struct StyledToken {
    std::string text;
    FontStyle style = FontStyle::SansBody;
    TokenColorKind colorKind = TokenColorKind::Ink;
    bool isPill = false;
    bool isNewline = false;
};

struct DemoCard {
    bool isUser = false;
    std::string label;
    std::vector<StyledToken> tokens;
    size_t revealedTokens = 0;
    std::vector<double> tokenTimes;
    bool isStreaming = false;
    double streamStart = 0.0;
};

enum class CodeColor {
    Plain,
    Keyword,
    TypeName,
    FunctionName,
    StringLit,
    NumberLit,
    Comment,
    Punct,
};

struct CodeToken {
    std::string text;
    CodeColor color = CodeColor::Plain;
};

struct CodeLine {
    int number = 1;
    std::vector<CodeToken> tokens;
};

struct MinimalBlock {
    bool isCode = false;
    std::vector<StyledToken> prose;
    std::string codeId;
    std::string filename;
    std::string rawCode;
    std::vector<CodeLine> codeLines;
};

struct MinimalMessage {
    std::string id;
    bool isUser = false;
    std::vector<MinimalBlock> blocks;
    size_t revealedUnits = 0;
    std::vector<double> unitTimes;
    size_t totalUnits = 0;
    bool isStreaming = false;
    double streamStart = 0.0;
};

enum class ZeratulNodeKind {
    User,
    Thinking,
    Assistant,
    Tool,
    Error,
};

struct ZeratulItem {
    std::string id;
    ZeratulNodeKind kind = ZeratulNodeKind::Assistant;
    std::string title;
    std::string text;
    bool expanded = true;
    float expandAnim = 1.0f;
    float expandVel = 0.0f;
    bool isStreaming = false;
    double startedAt = 0.0;
    double copiedAt = -10.0;
    std::string metricsSummary;
};

struct DesktopBootPhaseTimings {
    double dyldAndPreMainMs = 0.0;
    double appKitBootstrapMs = 0.0;
    double fenixSandboxInitMs = 0.0;
    double metalDeviceAndQueueMs = 0.0;
    double shaderLibraryAndPipelinesMs = 0.0;
    double glyphAtlasInitMs = 0.0;
    double onboardingBackdropMs = 0.0;
    double seedInitialStreamMs = 0.0;
    double jarvisBootstrapMs = 0.0;
    double engineTotalInitMs = 0.0;
    double configureLaunchMs = 0.0;
    double viewAndAirlockInitMs = 0.0;
    double firstFrameCpuMs = 0.0;
    double firstFrameGpuMs = 0.0;
    double firstKeystrokeCpuMs = 0.0;
    double firstKeystrokeGpuMs = 0.0;
};

struct TelemetrySnapshot {
    std::string appName = "Psionic Code Desktop";
    std::string bundleIdentifier = "com.openagents.psionic-desktop";
    std::string coaxSchemaId;
    std::string theme;
    std::string permissionMode;
    std::string permissionLabel;
    int viewportWidthPt = 1280;
    int viewportHeightPt = 840;
    double dpr = 2.0;
    int renderPasses = 3;
    int slabCount = 0;
    int glyphCount = 0;
    int atlasCachedGlyphs = 0;
    int atlasFillPercent = 0;
    bool loadedPsionicSans = false;
    bool loadedPsionicMono = false;
    int64_t approvalState = 0;
    bool diffExpanded = true;
    bool voiceSpectrumLive = false;
    int cardCount = 0;
    int64_t fenwickTotalHeightPt = 0;
    int a11yNodeCount = 0;
};

class DesktopEngine {
public:
    DesktopEngine();
    ~DesktopEngine();

    bool init(const std::string &resourcesDir, float dpr);
    void shutdown();

    void configureLaunch(const DesktopLaunchConfig &cfg);
    void startOnboarding(DesktopRunMode mode, bool autoAdvance);
    void enterMinimalChat(DesktopRunMode mode, bool startDemoScript);
    void enterWorkbench(bool enableLive);

    // Step simulation & build GPU draw lists + uniforms for current frame
    void prepareFrame(
        float viewportW,
        float viewportH,
        float dt,
        Cui3dUniforms &outUniforms,
        std::vector<SlabInstance> &outSlabs,
        std::vector<GlyphInstance> &outGlyphs,
        bool &outUseOnboardingBackdrop
    );

    // Input & interaction
    HitEntry hitTest(float x, float y) const;
    void handleHover(float x, float y, float viewportW = 1280.0f);
    HitEntry handleClick(float x, float y, std::function<void(const std::string &)> setClipboard = nullptr);
    void handleMouseUp();
    void handleScroll(float deltaY, float x, float y, float viewportW);
    RectF rectForHit(HitKind kind, int index = 0, uint64_t idHash = 0) const;
    const SidebarState &sidebarState() const { return sidebar_; }
    const ZeronSuiteState &zeronSuite() const { return zeronSuite_; }

    // Wave C11 Coax Zeron Component Suite API
    bool isCommandPaletteOpen() const { return zeronSuite_.cmdOpen; }
    const std::string &commandPaletteQuery() const { return zeronSuite_.cmdQuery; }
    void toggleCommandPalette();
    void setCommandPaletteQuery(const std::string &q);
    void setCommandPaletteScope(uint32_t scope);
    void stepCommandPaletteSelection(int32_t delta);
    bool executeCommandPaletteRow(int rowIndex);
    bool executeSelectedCommandPaletteItem();
    void setSidebarTab(int tab);
    void toggleZeronDiffViewer();
    void toggleZeronDiffMode();
    void toggleZeronSplitPanes();
    uint32_t computeZeronSplitLayout(cui3d_core_v4_t vp);
    void resetTailStream(uint32_t windowSize = CUI3D_TAIL_EXPANDED_WINDOW);
    bool appendTailDelta(uint32_t deltaBytes, uint32_t deltaLines, uint32_t newDraftHeightPx);
    bool commitTailDraft(uint32_t finalHeightPx, uint32_t foldedRowHeightPx = 28);

    // Wave C12 (#15118) Sidebar Ergonomics API (thin wrapper over Coax C11)
    void cycleSidebarOpenMode();
    void setWorkspaceMode(uint32_t mode);
    bool navigateSessionHistoryBack();
    bool navigateSessionHistoryForward();
    void toggleSettingsSubnav();
    void setWindowActive(bool active) { windowIsActive_ = active; }
    bool windowIsActive() const { return windowIsActive_; }
    bool staticPauseEligible() const { return lastStaticPauseEligible_; }
    bool loadLayoutFastSync();
    bool saveLayoutAtomicSync() const;
    void setLayoutPathOverride(const std::string &path) { sidebar_.layoutPathOverride = path; }

    // Zero-Core Plugin Registry & Plugins Control Center
    bool isPluginEnabled(const std::string &pluginId) const;
    bool isBareModelMode() const;
    int enabledPluginCount() const;
    int totalPluginCount() const;
    void togglePlugin(const std::string &pluginId);
    void setPluginEnabled(const std::string &pluginId, bool enabled);
    void disableAllPlugins();
    void resetDefaultPlugins();
    void enableAllUiPluginsForTesting();
    void setPluginLedgerPathOverride(const std::string &path);
    bool isPluginsModalOpen() const { return plugins_.modalOpen; }
    void togglePluginsModal();
    void closePluginsModal();
    void setPluginsModalFilter(int filterIdx);
    const std::vector<SlashCommandEntry> &slashFilteredCommands() const { return slashFiltered_; }
    void reconcileUiAfterPluginChange();

    // Composer editing (UTF-8 byte cursor + selection)
    void composerInsertText(const std::string &utf8);
    void composerBackspace();
    void composerDeleteForward();
    void composerMoveCursor(int dir, bool select, bool toEdge);
    void composerSelectAll();
    std::string composerSelectedText() const;
    void composerClear();
    bool composerAcceptSuggestion();
    void submitCurrentComposer();
    bool isSlashMenuOpen() const { return slashMenuOpen_; }
    void stepSlashMenuSelection(int32_t delta);
    void dismissSlashMenu();
    bool applySlashCommandSelection(int index, bool fillOnly);

    // Workbench / Demo actions
    void replayStream();
    void submitPrompt(const std::string &prompt);
    void stepOnboardingPhase();
    void toggleDiff();
    void setApprovalAction(int64_t action);
    void toggleVoiceSpectrum();

    // Live Zeratul daemon & CUDA stack
    void enableLiveZeratul();
    void sendLivePrompt(const std::string &prompt);
    void abortLiveTurn();
    void startFreshLiveSession();
    void pollPendingAsyncCallbacks();
    void ingestDaemonEventJson(const std::string &rawJson);

    // Accessors for self-test & host loop
    GlyphAtlas &atlas() { return atlas_; }
    GlRenderer &renderer() { return renderer_; }
    ZeratulClient &daemon() { return client_; }

    DesktopTheme theme() const { return theme_; }
    void setTheme(DesktopTheme t) { theme_ = t; }
    std::string themeName() const;

    PermissionMode permissionMode() const { return permissionMode_; }
    std::string permissionModeWire() const;
    std::string permissionModeLabel() const;

    DesktopScreen activeScreen() const { return activeScreen_; }
    DesktopRunMode runMode() const { return runMode_; }
    float minimalRevealAnim() const { return minimalRevealAnim_; }
    const DesktopBootPhaseTimings &bootPhaseTimings() const { return bootPhases_; }
    void setSkipDaemonAutostart(bool s) { skipDaemonAutostart_ = s; }
    bool isComposerFocused() const { return composerFocused_; }
    void setComposerFocused(bool f) { composerFocused_ = f; }
    const std::string &composerText() const { return composerText_; }
    size_t composerCursorByte() const { return composerCursor_; }
    RectF lastComposerCaretRect() const { return lastComposerCaretRect_; }
    RectF hitComposerRect() const { return hitComposerRect_; }

    int64_t approvalState() const { return approvalState_; }
    bool diffExpanded() const { return diffExpanded_; }
    float diffExpandAnim() const { return diffExpandAnim_; }
    bool voiceSpectrumLive() const { return voiceSpectrumLive_; }
    size_t demoCardCount() const { return cards_.size(); }
    int onboardingCompletedCount() const;
    bool onboardingAllDone() const;
    const std::vector<ZeratulItem> &zeratulItems() const { return zeratulItems_; }
    const std::string &zeratulTurnStatus() const { return zeratulTurnStatus_; }
    const ZeratulStackStatus &stackStatus() const { return stackStatus_; }
    const std::string &activeSessionId() const { return activeSessionId_; }
    const std::string &activeSessionModel() const { return activeSessionModel_; }
    const std::string &composerSuggestion() const { return composerSuggestion_; }
    bool liveDirectFallbackUsed() const { return usedDirectFallback_; }
    void setReducedMotion(bool r) { reducedMotion_ = r; }

    TelemetrySnapshot snapshot(int viewportW, int viewportH) const;

    static std::vector<CodeLine> highlightCode(const std::string &source);
    static std::vector<StyledToken> makeProseTokens(const std::string &text);

private:
    void postUiTask(std::function<void()> fn);
    void dispatchLivePromptNow(const std::string &tr);
    void resetOnboardingPhases();
    void startLiveOnboardingProbes();
    void appendLiveGreeting();
    void appendDemoMinimalReply(const std::string &prompt);

    void renderOnboarding(
        float vw, float vh,
        const Vec4 &cAccent, const Vec4 &cIce, const Vec4 &cInk, const Vec4 &cMuted,
        const Vec4 &cOk, const Vec4 &cWarn, const Vec4 &cBtn, const Vec4 &cBtnPrim,
        std::vector<SlabInstance> &slabs, std::vector<GlyphInstance> &glyphs
    );
    void renderMinimalChat(
        float vw, float vh,
        const Vec4 &cAccent, const Vec4 &cIce, const Vec4 &cInk, const Vec4 &cMuted,
        const Vec4 &cOk, const Vec4 &cWarn, const Vec4 &cAlert, const Vec4 &cCard,
        const Vec4 &cCardUser, const Vec4 &cWell, const Vec4 &cBtn, const Vec4 &cBtnPrim,
        std::vector<SlabInstance> &slabs, std::vector<GlyphInstance> &glyphs
    );
    void renderWorkbench(
        float vw, float vh,
        const Vec4 &cAccent, const Vec4 &cIce, const Vec4 &cInk, const Vec4 &cMuted,
        const Vec4 &cOk, const Vec4 &cWarn, const Vec4 &cAlert, const Vec4 &cCard,
        const Vec4 &cCardUser, const Vec4 &cWell, const Vec4 &cBtn, const Vec4 &cBtnPrim,
        std::vector<SlabInstance> &slabs, std::vector<GlyphInstance> &glyphs
    );
    void renderComposerBar(
        float x, float y, float w, float h,
        const Vec4 &fullClip,
        const Vec4 &cAccent, const Vec4 &cIce, const Vec4 &cInk, const Vec4 &cMuted,
        const Vec4 &cWell, const Vec4 &cBtnPrim,
        const std::string &placeholder,
        bool isRunning,
        std::vector<SlabInstance> &slabs, std::vector<GlyphInstance> &glyphs
    );

    void pushText(
        const std::string &text, float x, float y, FontStyle style,
        const Vec4 &color, const Vec4 &clip,
        std::vector<GlyphInstance> &glyphs,
        float liftPt = 0.0f
    );
    void initDefaultSidebarGroups();
    void initZeronSuiteDefaults();
    void refreshCommandPaletteResults();
    void populateZeronFileTree();
    void populateZeronDiffViewer();
    void renderZeronFileTreeSidebarContent(
        const cui3d_sidebar_metrics_t &m, const cui3d_palette_t &pal, float vw, float listTopY,
        std::vector<SlabInstance> &slabs, std::vector<GlyphInstance> &glyphs
    );
    void renderZeronDiffViewer(
        float canvasLeft, float canvasW, float topY, float bottomY,
        std::vector<SlabInstance> &slabs, std::vector<GlyphInstance> &glyphs
    );
    void renderZeronSplitChrome(
        float vw, float vh,
        std::vector<SlabInstance> &slabs, std::vector<GlyphInstance> &glyphs
    );
    void renderZeronCommandPalette(
        float vw, float vh,
        std::vector<SlabInstance> &slabs, std::vector<GlyphInstance> &glyphs
    );
    void loadPluginLedgerFastSync();
    void savePluginLedgerAtomicSync() const;
    std::vector<DesktopPluginDescriptor> filteredPluginDescriptors() const;
    void renderPluginsControlCenterModal(
        float vw, float vh,
        std::vector<SlabInstance> &slabs, std::vector<GlyphInstance> &glyphs
    );
    void updateSlashMenuForComposer();
    float computeSlashPopoverHeight(float vh) const;
    void renderSlashCommandPopover(
        float colX, float colW, float anchorBottomY, float vh,
        std::vector<SlabInstance> &slabs, std::vector<GlyphInstance> &glyphs
    );
    void drainZeronDrawList(
        const cui3d_frame_cursors_t &cur, FontStyle monoStyle, bool slabsUseXywhClip,
        std::vector<SlabInstance> &slabs, std::vector<GlyphInstance> &glyphs
    );
    void tickMinimalChatSidebar(float dt);
    void renderMinimalChatSidebar(
        float vw, float vh, float topH, float fadeA,
        std::vector<SlabInstance> &slabs, std::vector<GlyphInstance> &glyphs
    );
    std::string truncateSidebarLabel(const std::string &text, float maxWidth, FontStyle style);
    void registerHit(HitKind kind, int index, float x, float y, float w, float h, const std::string &label, uint64_t idHash = 0);

    GlyphAtlas atlas_;
    GlRenderer renderer_;
    ZeratulClient client_;

    DesktopLaunchConfig launchCfg_{};
    DesktopScreen activeScreen_ = DesktopScreen::Onboarding;
    DesktopRunMode runMode_ = DesktopRunMode::Live;
    DesktopTheme theme_ = DesktopTheme::Psionic;
    PermissionMode permissionMode_ = PermissionMode::BypassPermissions;
    bool reducedMotion_ = false;
    bool windowIsActive_ = true;
    bool lastStaticPauseEligible_ = false;

    double simClock_ = 0.0;
    float dpr_ = 2.0f;
    int lastSlabCount_ = 0;
    int lastGlyphCount_ = 0;
    int64_t lastFenwickTotalPt_ = 0;

    // Onboarding state
    std::vector<OnboardingPhase> onboardingPhases_;
    bool onboardingAutoAdvance_ = true;
    double onboardingStartedAt_ = 0.0;
    double onboardingAllDoneAt_ = -1.0;
    double onboardingTransitionStart_ = -1.0;
    float onboardingTransitionProgress_ = 0.0f;
    std::thread onboardingThread_;
    std::atomic<bool> cancelOnboardingThread_{false};

    // Minimal chat & Coax C11 sidebar + Wave C11 Zeron suite state
    SidebarState sidebar_{};
    ZeronSuiteState zeronSuite_{};
    DesktopPluginState plugins_{};
    std::vector<MinimalMessage> minimalMessages_;
    float minimalScrollY_ = 0.0f;
    float minimalMaxScrollY_ = 0.0f;
    bool minimalFollowTail_ = true;
    float minimalRevealAnim_ = 1.0f;
    double nextMinimalStreamAt_ = 0.0;
    std::vector<std::pair<std::string, std::string>> minimalCopySlots_;
    std::unordered_map<std::string, double> copiedCodeAt_;

    // Workbench demo state
    std::vector<DemoCard> cards_;
    bool streamPaused_ = false;
    double nextTokenAt_ = 0.04;
    float scrollY_ = 0.0f;
    float maxScrollY_ = 0.0f;
    bool isFollowingTail_ = true;
    bool diffExpanded_ = true;
    float diffExpandAnim_ = 1.0f;
    float diffExpandVel_ = 0.0f;
    int64_t approvalState_ = 0;
    cui3d_zeratul_approval_broker_t approvalBroker_{};
    uint64_t approvalEpoch_ = 1;
    double copiedDemoAt_ = -10.0;
    bool voiceSpectrumLive_ = false;

    // Composer state
    std::string composerText_;
    size_t composerCursor_ = 0;
    size_t composerAnchor_ = 0;
    bool composerFocused_ = false;
    float composerScrollX_ = 0.0f;
    double lastCaretActivityAt_ = 0.0;
    std::string composerSuggestion_;
    RectF hitComposerRect_{};
    RectF lastComposerCaretRect_{};

    // Modal Pass-3 glyph occlusion & OA Desktop slash command preview popover
    bool modalOccludeActive_ = false;
    bool modalOccludeDim_ = false;
    Vec4 modalOccludeRect_{0, 0, 0, 0};
    bool slashMenuOpen_ = false;
    std::string slashQuery_;
    std::string slashDismissedDraft_;
    int slashSelectedIndex_ = 0;
    RectF slashPopoverRect_{};
    std::vector<SlashCommandEntry> slashFiltered_;

    // Hover & hits
    HitEntry hoveredHit_{};
    std::vector<HitEntry> hitList_;

    // Live Zeratul state
    bool liveZeratulEnabled_ = false;
    bool liveBootstrapInFlight_ = false;
    bool skipDaemonAutostart_ = false;
    bool usedDirectFallback_ = false;
    std::atomic<bool> cancelLiveWorker_{false};
    std::vector<std::string> pendingLivePrompts_;
    DesktopBootPhaseTimings bootPhases_{};
    std::string workspaceCwd_;
    ZeratulStackStatus stackStatus_{};
    std::vector<ZeratulSessionSummary> recentSessions_;
    std::string activeSessionId_;
    std::string activeSessionModel_ = "psionic/zeratul";
    std::string activeSessionProvider_ = "psionic-local";
    std::string zeratulTurnStatus_ = "idle";
    std::string zeratulActivity_;
    std::vector<ZeratulItem> zeratulItems_;
    int lastDaemonSeq_ = 0;
    std::thread liveWorkerThread_;

    std::mutex uiQueueMu_;
    std::vector<std::function<void()>> uiQueue_;
};

} // namespace psionic
