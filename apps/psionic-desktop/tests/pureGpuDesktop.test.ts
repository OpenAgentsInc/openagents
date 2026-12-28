import { execFileSync, spawnSync } from "node:child_process"
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { describe, expect, it } from "vitest"

const testDir = dirname(fileURLToPath(import.meta.url))
const appDir = resolve(testDir, "..")
const binaryPath = join(appDir, "build", "PsionicCodeDesktop.app", "Contents", "MacOS", "PsionicCodeDesktop")
const infoPlistPath = join(appDir, "build", "PsionicCodeDesktop.app", "Contents", "Info.plist")

interface SelfTestReceipt {
  readonly ok: boolean
  readonly metalDeviceName: string
  readonly initialDefaultTheme: string
  readonly initialDefaultPermissionMode: string
  readonly initialDefaultPermissionLabel: string
  readonly singleWinnerApprovalLockedAt1: boolean
  readonly diffSpringCollapsedAndReexpanded: boolean
  readonly voiceSpectrumToggled: boolean
  readonly promptSubmittedCardsCount: number
  readonly psionicFramePixelWidth: number
  readonly psionicFramePixelHeight: number
  readonly nonBlackPixelRatio: number
  readonly brightGlyphOrRimPixels: number
  readonly accentPixels: number
  readonly windowAirlockMirrorVerified: boolean
  readonly composerCursorTrackingVerified: boolean
  readonly zeratulReducerAndBurstCoalesceVerified: boolean
  readonly onboardingChecklistVerified: boolean
  readonly minimalChatShowcaseVerified: boolean
  readonly minimalSidebarVerified?: boolean
  readonly fenixSandboxVerified?: boolean
  readonly zeronSuiteVerified?: boolean
  readonly sidebarErgonomicsVerified?: boolean
  readonly slabV2PlanesVerified?: boolean
  readonly frostShaderVerified?: boolean
  readonly drawBandsVerified?: boolean
  readonly liveFrostPassVerified?: boolean
  readonly roundedClipsVerified?: boolean
  readonly subpixelEmojiVerified?: boolean
  readonly frameRingSlots?: number
  readonly atlasLruEnabled?: boolean
  readonly v2PlanesLiveVerified?: boolean
  readonly auditGateVerified?: boolean
  readonly clipboardAndSelectionVerified?: boolean
  readonly selectionAndFindVerified?: boolean
  readonly virtualizedTimelineVerified?: boolean
  readonly terminalCellArtVerified?: boolean
  readonly gpuProbeCrashRecoveryVerified?: boolean
  readonly liveWorkspaceParityVerified?: boolean
  readonly sidecarIoSurfaceVerified?: boolean
  readonly pluginShaderAndPlatformVerified?: boolean
  readonly rewindDriveAndDisjointFoldVerified?: boolean
  readonly telemetry: {
    readonly appName: string
    readonly bundleIdentifier: string
    readonly coaxSchemaId: string
    readonly theme: string
    readonly permissionMode: string
    readonly permissionLabel: string
    readonly renderPasses: number
    readonly slabCount: number
    readonly glyphCount: number
    readonly atlasCachedGlyphs: number
    readonly loadedPsionicSans: boolean
    readonly loadedPsionicMono: boolean
    readonly fenwickTotalHeightPt: number
    readonly a11yNodeCount: number
  }
}

function readPngDimensions(pngBytes: Buffer): { width: number; height: number } {
  // PNG signature (8 B) + IHDR length (4 B) + 'IHDR' (4 B) + width (4 B BE) + height (4 B BE)
  const pngSig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
  expect(pngBytes.subarray(0, 8).equals(pngSig)).toBe(true)
  expect(pngBytes.subarray(12, 16).toString("ascii")).toBe("IHDR")
  return {
    width: pngBytes.readUInt32BE(16),
    height: pngBytes.readUInt32BE(20),
  }
}

interface SetupKernelReceipt {
  readonly ok: boolean
  readonly zeroFlashBootVerified: boolean
  readonly notConfiguredExcludedVerified: boolean
  readonly skippedStaysClosedVerified: boolean
  readonly explicitModelAndCmdKOpenVerified: boolean
  readonly escAndBackdropDismissVerified: boolean
  readonly setupSheetOccludedBackground: boolean
  readonly leakedBgGlyphRunsInCard: number
  readonly airlockZeroedWhenCovered: boolean
  readonly airlockMovedToSecureByokInput: boolean
  readonly byokMaskedInGlyphRuns: boolean
  readonly pkceStartAndOpenUrlVerified: boolean
  readonly magicCodeFlowVerified: boolean
  readonly deviceCodeFlowVerified: boolean
  readonly customProbeFlowVerified: boolean
  readonly localQuickstartRailVerified: boolean
  readonly activeJobNullGuardVerified: boolean
  readonly genericHttpResolverVerified: boolean
  readonly skipForNowVerified: boolean
  readonly runtimeCheckRemediationVerified: boolean
  readonly threeThemesCopyCleanVerified: boolean
}

const SETUP_E2E_HARNESS_C = String.raw`
#include <math.h>
#include <stdbool.h>
#include <stdint.h>
#include <stdio.h>
#include <string.h>
#include "coalesce-ui3d-app-bridge.h"

typedef struct {
  cui3d_frame_cursors_t cur;
  cui3d_core_slab_header_t hdr;
  cui3d_core_instance_t slabs[512];
  cui3d_text_run_t runs[256];
  cui3d_hit_rect_t hits[192];
  cui3d_core_a11y_node_t a11y[192];
  uint8_t utf8[32768];
  cui3d_core_airlock_rect_t air;
  cui3d_host_effect_t fx[16];
} FrameBuf;

static void pushStr(cui3d_app_state_t *st, uint32_t kind, const char *s) {
  cui3d_app_push_daemon_bytes(st, kind, (const uint8_t *)s, strlen(s));
}

static void render(cui3d_app_state_t *st, FrameBuf *fb) {
  memset(&fb->cur, 0, sizeof(fb->cur));
  memset(&fb->hdr, 0, sizeof(fb->hdr));
  memset(&fb->air, 0, sizeof(fb->air));
  cui3d_app_render(st, 0.016f, NULL, NULL, &fb->cur, &fb->hdr, fb->slabs, 512, fb->runs, 256, fb->hits, 192, fb->a11y, 192, fb->utf8, 32768, &fb->air);
}

static uint32_t sendKey(cui3d_app_state_t *st, FrameBuf *fb, uint32_t kc, uint32_t mods) {
  cui3d_input_event_t ev = {CUI3D_CORE_EVT_KEY_DOWN, 0.0f, 0.0f, 0.0f, 1280.0f, 840.0f, kc, mods};
  return cui3d_app_push_input(st, ev, fb->fx, 16);
}

static uint32_t clickKindIdx(cui3d_app_state_t *st, FrameBuf *fb, uint32_t kind, int32_t idx) {
  render(st, fb);
  for (uint32_t i = fb->cur.hit_count; i > 0; --i) {
    const cui3d_hit_rect_t *h = &fb->hits[i - 1];
    if (h->target_kind == kind && (idx < 0 || h->target_index == idx)) {
      cui3d_input_event_t ev = {CUI3D_CORE_EVT_MOUSE_UP, h->rect.x + 6.0f, h->rect.y + 6.0f, 0.0f, 1280.0f, 840.0f, 0u, 0u};
      return cui3d_app_push_input(st, ev, fb->fx, 16);
    }
  }
  return 0u;
}

static bool runsContain(const FrameBuf *fb, const char *needle) {
  size_t nlen = strlen(needle);
  for (uint32_t i = 0; i < fb->cur.text_run_count; ++i) {
    uint32_t off = fb->runs[i].utf8_offset, len = fb->runs[i].utf8_len;
    if (len < nlen || off + len > fb->cur.utf8_bytes_used) continue;
    for (size_t p = 0; p + nlen <= len; ++p) {
      if (memcmp(fb->utf8 + off + p, needle, nlen) == 0) return true;
    }
  }
  return false;
}

int main(void) {
  cui3d_app_state_t *st = cui3d_app_state_alloc();
  FrameBuf fb;
  cui3d_app_init(st, 1280.0f, 840.0f, 2.0f, 2u);
  render(st, &fb);
  cui3d_app_snapshot_t s0 = cui3d_app_get_snapshot(st);
  cui3d_setup_snapshot_t ss0 = cui3d_app_get_setup_snapshot(st);
  bool zeroFlash = s0.screen == CUI3D_APP_SCREEN_MINIMAL_CHAT && s0.active_modal == CUI3D_MODAL_NONE &&
    s0.permission_mode == CUI3D_PERM_BYPASS && s0.composer_focused == 1u && s0.loading_indicators_visible == 0u &&
    ss0.hydrated == 0u && ss0.sheet_open == 0u && fb.air.w_pt > 200.0f;

  // Skipped + not_configured excluded from error banner and does NOT auto-reopen
  pushStr(st, CUI3D_DAEMON_KIND_SETUP_JSON, "{\"configured\":false,\"firstRunSkipped\":true,\"local\":{\"hardwareTier\":\"pq4a-ready\",\"reusableBlobSavedBytes\":4294967296}}");
  pushStr(st, CUI3D_DAEMON_KIND_SETUP_JSON, "{\"ok\":false,\"code\":\"not_configured\",\"message\":\"Not configured\"}");
  render(st, &fb);
  cui3d_setup_snapshot_t ssSkip = cui3d_app_get_setup_snapshot(st);
  bool notCfgExcl = ssSkip.has_diag_error == 0u && !runsContain(&fb, "Fix setup");
  bool skippedClosed = ssSkip.hydrated == 1u && ssSkip.sheet_open == 0u;

  // Explicit /model + Esc + Cmd+K "Model setup" + backdrop dismiss
  pushStr(st, CUI3D_DAEMON_KIND_DRAFT_UTF8, "/model");
  sendKey(st, &fb, CUI3D_KEY_ENTER, 0u);
  bool openViaSlash = cui3d_app_get_setup_snapshot(st).sheet_open == 1u;
  sendKey(st, &fb, CUI3D_KEY_ESCAPE, 0u);
  bool escDismiss = cui3d_app_get_setup_snapshot(st).sheet_open == 0u && cui3d_app_get_snapshot(st).composer_focused == 1u;
  sendKey(st, &fb, CUI3D_KEY_CMD_K, CUI3D_MOD_CMD);
  clickKindIdx(st, &fb, CUI3D_CORE_HIT_CMD_PALETTE_ROW, 0);
  bool openViaCmdK = cui3d_app_get_setup_snapshot(st).sheet_open == 1u;
  render(st, &fb);
  // Click inside card shield (640, 285 on card header) -> stays open; click outside card (20, 20) -> dismisses!
  cui3d_input_event_t evIn = {CUI3D_CORE_EVT_MOUSE_UP, 640.0f, 285.0f, 0.0f, 1280.0f, 840.0f, 0u, 0u};
  cui3d_app_push_input(st, evIn, fb.fx, 16);
  bool shieldHeld = cui3d_app_get_setup_snapshot(st).sheet_open == 1u;
  cui3d_input_event_t evOut = {CUI3D_CORE_EVT_MOUSE_UP, 20.0f, 20.0f, 0.0f, 1280.0f, 840.0f, 0u, 0u};
  cui3d_app_push_input(st, evOut, fb.fx, 16);
  bool backdropDismiss = shieldHeld && cui3d_app_get_setup_snapshot(st).sheet_open == 0u;

  // Fresh install + 6 background messages -> Pass-3 occlusion & 3-theme copy hygiene
  cui3d_app_init(st, 1280.0f, 840.0f, 2.0f, 2u);
  for (int m = 0; m < 6; ++m) {
    pushStr(st, CUI3D_DAEMON_KIND_DRAFT_UTF8, "Background chat message spanning behind setup modal");
    sendKey(st, &fb, CUI3D_KEY_ENTER, 0u);
  }
  pushStr(st, CUI3D_DAEMON_KIND_SETUP_JSON, "{\"configured\":false,\"firstRunSkipped\":false,\"local\":{\"hardwareTier\":\"pq4a-ready\",\"reusableBlobSavedBytes\":4294967296}}");
  int leakedBgRuns = 0;
  bool copyCleanAll3 = true;
  bool airZeroed = true;
  for (uint32_t th = 0; th < 3; ++th) {
    cui3d_app_set_view(st, CUI3D_APP_SCREEN_MINIMAL_CHAT, th, CUI3D_MODAL_SETUP, 0u, 0u, 0u, 0u, 0u, 0u);
    render(st, &fb);
    if (fb.cur.has_airlock != 0u || fb.air.w_pt != 0.0f || fb.air.flags != 0u) airZeroed = false;
    // Find card_rect from hit target 72 (UI3D_HIT_SETUP_CARD_SHIELD)
    cui3d_core_v4_t card = {370.0f, 264.0f, 540.0f, 312.0f};
    for (uint32_t h = 0; h < fb.cur.hit_count; ++h) {
      if (fb.hits[h].target_kind == 72u) { card = fb.hits[h].rect; break; }
    }
    int modalRunsInLowerHalf = 0;
    for (uint32_t r = 0; r < fb.cur.text_run_count; ++r) {
      cui3d_text_run_t tr = fb.runs[r];
      bool isModalRun = tr.clip_rect.x >= card.x - 0.5f && tr.clip_rect.z <= card.x + card.z + 0.5f &&
        tr.clip_rect.y >= card.y - 0.5f && tr.clip_rect.w <= card.y + card.w + 0.5f;
      if (isModalRun && tr.utf8_len > 0 && tr.baseline_y_pt > card.y + 80.0f &&
          tr.baseline_y_pt <= tr.clip_rect.w && tr.x_pt + 20.0f <= tr.clip_rect.z) {
        modalRunsInLowerHalf++;
      }
      if (!isModalRun && tr.utf8_len > 0) {
        bool vOverlap = (tr.baseline_y_pt + 6.0f > card.y) && (tr.baseline_y_pt - 18.0f < card.y + card.w);
        bool xCanEnter = (tr.x_pt < card.x + card.z) && (tr.clip_rect.z > card.x + 0.5f) && (tr.x_pt + (float)tr.utf8_len * 7.5f > card.x);
        if (vOverlap && xCanEnter) leakedBgRuns++;
      }
    }
    if (modalRunsInLowerHalf < 6) copyCleanAll3 = false;
    if (!runsContain(&fb, "Log in") || runsContain(&fb, "Sign in") || !runsContain(&fb, "Reuses 4.0 GB on disk") ||
        !runsContain(&fb, "$5.00 credit") || runsContain(&fb, "Bitcoin") || runsContain(&fb, "sats") || runsContain(&fb, "Wallet") ||
        runsContain(&fb, "RECOMMENDED") || runsContain(&fb, "PAUSED")) {
      copyCleanAll3 = false;
    }
  }
  bool occludedOk = cui3d_app_get_setup_snapshot(st).occluded_bg == 1u && leakedBgRuns == 0;

  // Cloud PKCE -> HTTP_POST (CUI3D_HTTP_AUTH_PKCE_START = /api/auth/cloud/start {"method":"browser_pkce"}), NO premature OPEN_URL, then deferred https:// OPEN_URL
  uint32_t nPkce = clickKindIdx(st, &fb, 74u, -1);
  cui3d_http_meta_t hm = {0};
  char hPath[128] = {0}, hBody[1536] = {0}, uOut[256] = {0};
  bool pkcePostOk = nPkce == 2u && fb.fx[0].kind == CUI3D_EFFECT_HTTP_POST && fb.fx[0].arg0 == CUI3D_HTTP_AUTH_PKCE_START &&
    fb.fx[1].kind == CUI3D_EFFECT_REQUEST_FRAME &&
    cui3d_app_resolve_http_effect(st, fb.fx[0], &hm, (uint8_t *)hPath, sizeof(hPath), (uint8_t *)hBody, sizeof(hBody)) == 1u &&
    hm.method == CUI3D_HTTP_METHOD_POST && strcmp(hPath, "/api/auth/cloud/start") == 0 &&
    strcmp(hBody, "{\"method\":\"browser_pkce\"}") == 0 && hm.daemon_kind == CUI3D_DAEMON_KIND_SETUP_JSON;
  pushStr(st, CUI3D_DAEMON_KIND_SETUP_JSON, "{\"attemptId\":\"att_bad\",\"status\":\"awaiting_browser\",\"authUrl\":\"/api/auth/pkce/start\"}");
  bool relRejected = cui3d_app_drain_daemon_effects(st, fb.fx, 16) == 0u;
  clickKindIdx(st, &fb, 74u, -1);
  pushStr(st, CUI3D_DAEMON_KIND_SETUP_JSON, "{\"attemptId\":\"att_pkce_42\",\"status\":\"awaiting_browser\",\"authUrl\":\"https://openagents.com/auth/pkce?state=42\"}");
  uint32_t nDrained = cui3d_app_drain_daemon_effects(st, fb.fx, 16);
  size_t uLen = nDrained >= 1u ? cui3d_app_resolve_open_url(st, fb.fx[0], (uint8_t *)uOut, sizeof(uOut)) : 0u;
  bool pkceOk = pkcePostOk && relRejected && nDrained >= 1u && fb.fx[0].kind == CUI3D_EFFECT_OPEN_URL &&
    uLen > 0u && strcmp(uOut, "https://openagents.com/auth/pkce?state=42") == 0;

  // Magic Code flow (attemptId roundtrip + errorMessage parsing + airlock sync)
  clickKindIdx(st, &fb, 75u, -1);
  render(st, &fb);
  pushStr(st, CUI3D_DAEMON_KIND_DRAFT_UTF8, "dev@openagents.com");
  uint32_t nM1 = sendKey(st, &fb, CUI3D_KEY_ENTER, 0u);
  bool m1Ok = nM1 >= 2u && fb.fx[0].arg0 == CUI3D_HTTP_AUTH_MAGIC_START && fb.fx[1].kind == CUI3D_EFFECT_SYNC_AIRLOCK_TEXT &&
    cui3d_app_resolve_http_effect(st, fb.fx[0], &hm, (uint8_t *)hPath, sizeof(hPath), (uint8_t *)hBody, sizeof(hBody)) == 1u &&
    strcmp(hPath, "/api/auth/cloud/magic/start") == 0 && strcmp(hBody, "{\"email\":\"dev@openagents.com\"}") == 0 &&
    cui3d_app_get_setup_snapshot(st).inline_kind == 1u;
  pushStr(st, CUI3D_DAEMON_KIND_SETUP_JSON, "{\"attemptId\":\"att_magic_77\",\"status\":\"awaiting_magic_code\",\"expiresAtMs\":1900000000}");
  cui3d_app_drain_daemon_effects(st, fb.fx, 16);
  pushStr(st, CUI3D_DAEMON_KIND_DRAFT_UTF8, "482910");
  uint32_t nM2 = sendKey(st, &fb, CUI3D_KEY_ENTER, 0u);
  bool m2PostOk = nM2 >= 2u && fb.fx[0].arg0 == CUI3D_HTTP_AUTH_MAGIC_VERIFY && fb.fx[1].kind == CUI3D_EFFECT_SYNC_AIRLOCK_TEXT &&
    cui3d_app_resolve_http_effect(st, fb.fx[0], &hm, (uint8_t *)hPath, sizeof(hPath), (uint8_t *)hBody, sizeof(hBody)) == 1u &&
    strcmp(hPath, "/api/auth/cloud/magic/verify") == 0 &&
    strcmp(hBody, "{\"attemptId\":\"att_magic_77\",\"code\":\"482910\"}") == 0;
  pushStr(st, CUI3D_DAEMON_KIND_SETUP_JSON, "{\"attemptId\":\"att_magic_77\",\"status\":\"error\",\"errorMessage\":\"Magic code expired\"}");
  render(st, &fb);
  bool magicOk = m1Ok && m2PostOk && cui3d_app_get_setup_snapshot(st).has_diag_error == 1u && runsContain(&fb, "Magic code expired");

  // Device Code flow
  clickKindIdx(st, &fb, 87u, -1);
  uint32_t nDev = clickKindIdx(st, &fb, 76u, -1);
  bool devStarted = nDev >= 1 && fb.fx[0].arg0 == CUI3D_HTTP_AUTH_DEVICE_START &&
    cui3d_app_resolve_http_effect(st, fb.fx[0], &hm, (uint8_t *)hPath, sizeof(hPath), (uint8_t *)hBody, sizeof(hBody)) == 1u &&
    strcmp(hPath, "/api/auth/cloud/start") == 0 && strcmp(hBody, "{\"method\":\"device_code\"}") == 0;
  pushStr(st, CUI3D_DAEMON_KIND_SETUP_JSON, "{\"status\":\"polling_device\",\"userCode\":\"ABCD-EFGH\",\"verificationUri\":\"https://openagents.com/activate\"}");
  render(st, &fb);
  bool hasCode = runsContain(&fb, "ABCD-EFGH");
  uint32_t nOpenDev = clickKindIdx(st, &fb, 89u, -1);
  bool deviceOk = devStarted && hasCode && nOpenDev >= 1 && fb.fx[0].kind == CUI3D_EFFECT_OPEN_URL &&
    cui3d_app_resolve_open_url(st, fb.fx[0], (uint8_t *)uOut, sizeof(uOut)) > 0u &&
    strcmp(uOut, "https://openagents.com/activate") == 0;

  // BYOK Key (secure airlock + masked glyphs + immediate airlock/arena zeroing + pin-blamed invalid key)
  clickKindIdx(st, &fb, 87u, -1);
  clickKindIdx(st, &fb, 81u, -1);
  pushStr(st, CUI3D_DAEMON_KIND_DRAFT_UTF8, "sk-secret-key");
  render(st, &fb);
  bool secureAir = fb.cur.has_airlock == 1u && fb.air.w_pt > 400.0f && (fb.air.flags & 11u) == 11u;
  bool maskedByok = runsContain(&fb, "*************") && !runsContain(&fb, "sk-secret-key");
  uint32_t nByok = sendKey(st, &fb, CUI3D_KEY_ENTER, 0u);
  uint32_t byokOff = fb.fx[0].arg1, byokLen = fb.fx[0].arg2;
  bool byokSyncCleared = nByok >= 2u && fb.fx[1].kind == CUI3D_EFFECT_SYNC_AIRLOCK_TEXT && fb.fx[1].arg1 == 0u;
  bool byokResolved = cui3d_app_resolve_http_effect(st, fb.fx[0], &hm, (uint8_t *)hPath, sizeof(hPath), (uint8_t *)hBody, sizeof(hBody)) == 1u &&
    strcmp(hPath, "/api/auth/byok") == 0 && strcmp(hBody, "{\"provider\":\"anthropic\",\"apiKey\":\"sk-secret-key\"}") == 0;
  uint8_t scrubbed[32] = {1};
  cui3d_app_copy_arena(st, byokOff, byokLen, scrubbed, sizeof(scrubbed));
  bool arenaScrubbed = true;
  for (uint32_t si = 0; si < byokLen && si < 32u; ++si) { if (scrubbed[si] != 0u) arenaScrubbed = false; }
  render(st, &fb);
  bool inlineCleared = !runsContain(&fb, "*************") && !runsContain(&fb, "sk-secret-key");
  pushStr(st, CUI3D_DAEMON_KIND_SETUP_JSON, "{\"ok\":false,\"runtimeCheck\":{\"ok\":false,\"code\":\"byok_key_invalid\",\"message\":\"Invalid Anthropic key\",\"detail\":\"HTTP 401\"}}");
  render(st, &fb);
  bool byokDiag = nByok >= 1 && fb.fx[0].arg0 == CUI3D_HTTP_AUTH_BYOK && byokSyncCleared && byokResolved && arenaScrubbed && inlineCleared &&
    cui3d_app_get_setup_snapshot(st).has_diag_error == 1u && runsContain(&fb, "Invalid Anthropic key");

  // Custom URL /api/auth/custom-probe
  clickKindIdx(st, &fb, 87u, -1);
  clickKindIdx(st, &fb, 78u, -1);
  clickKindIdx(st, &fb, 79u, 5);
  pushStr(st, CUI3D_DAEMON_KIND_DRAFT_UTF8, "http://127.0.0.1:11434");
  uint32_t nCust = sendKey(st, &fb, CUI3D_KEY_ENTER, 0u);
  bool custPost = nCust >= 2u && fb.fx[0].arg0 == CUI3D_HTTP_AUTH_CUSTOM_PROBE && fb.fx[1].kind == CUI3D_EFFECT_SYNC_AIRLOCK_TEXT;
  pushStr(st, CUI3D_DAEMON_KIND_SETUP_JSON, "{\"reachable\":true,\"selectedModel\":\"qwen3-coder:30b\"}");
  render(st, &fb);
  bool customOk = custPost && cui3d_app_get_setup_snapshot(st).view_mode == 2u && runsContain(&fb, "qwen3-coder:30b");

  // GET /api/local-models/jobs activeJob:null guard vs real activeJob object
  clickKindIdx(st, &fb, 87u, -1);
  pushStr(st, CUI3D_DAEMON_KIND_SETUP_JSON, "{\"activeJob\":null,\"recentJobs\":[{\"jobId\":\"j_done\",\"stage\":\"models\",\"percent\":88}]}");
  bool nullJobGuard = cui3d_app_get_setup_snapshot(st).job_stage == 0u && cui3d_app_get_setup_snapshot(st).view_mode == 0u;
  pushStr(st, CUI3D_DAEMON_KIND_SETUP_JSON, "{\"activeJob\":{\"jobId\":\"j_act\",\"stage\":\"models\",\"percent\":35},\"recentJobs\":[{\"jobId\":\"j_done\",\"stage\":\"completed\",\"percent\":100}]}");
  bool actJobBound = nullJobGuard && cui3d_app_get_setup_snapshot(st).job_stage == 2u &&
    cui3d_app_get_setup_snapshot(st).job_percent_bps == 3500u && cui3d_app_get_setup_snapshot(st).view_mode == 1u;

  // 1-Click Local Zeratul Quickstart + QuickstartRail + Pause/Resume + Ready -> Confirm -> Start chatting
  clickKindIdx(st, &fb, 85u, -1); // Cancel active job back to Choice
  uint32_t nQs = clickKindIdx(st, &fb, 77u, -1);
  bool qsStart = nQs >= 1 && fb.fx[0].arg0 == CUI3D_HTTP_LOCAL_QUICKSTART &&
    cui3d_app_resolve_http_effect(st, fb.fx[0], &hm, (uint8_t *)hPath, sizeof(hPath), (uint8_t *)hBody, sizeof(hBody)) == 1u &&
    strcmp(hPath, "/api/local-models/quickstart") == 0;
  pushStr(st, CUI3D_DAEMON_KIND_SSE_EVENT, "{\"type\":\"local_models.job\",\"data\":{\"jobId\":\"job_q9\",\"stage\":\"models\",\"percent\":50,\"bytesPerSec\":148500000,\"etaSec\":12}}");
  render(st, &fb);
  bool qsTel = runsContain(&fb, "148.5 MB/s") && runsContain(&fb, "12s left");
  uint32_t nPause = clickKindIdx(st, &fb, 84u, -1);
  bool qsPause = nPause >= 1 && fb.fx[0].arg0 == CUI3D_HTTP_LOCAL_JOB_PAUSE && cui3d_app_get_setup_snapshot(st).job_mbps_tenths == 0u &&
    cui3d_app_resolve_http_effect(st, fb.fx[0], &hm, (uint8_t *)hPath, sizeof(hPath), (uint8_t *)hBody, sizeof(hBody)) == 1u &&
    strcmp(hPath, "/api/local-models/download/pause") == 0 && strcmp(hBody, "{\"jobId\":\"job_q9\"}") == 0;
  uint32_t nRes = clickKindIdx(st, &fb, 84u, -1);
  bool qsRes = nRes >= 1 && fb.fx[0].arg0 == CUI3D_HTTP_LOCAL_JOB_RESUME;
  pushStr(st, CUI3D_DAEMON_KIND_SSE_EVENT, "{\"type\":\"local_models.job\",\"data\":{\"jobId\":\"job_q9\",\"stage\":\"ready\",\"percent\":100,\"bytesPerSec\":null,\"etaSec\":null}}");
  uint32_t nChat = clickKindIdx(st, &fb, 91u, -1);
  render(st, &fb);
  bool qsOk = qsStart && qsTel && qsPause && qsRes && nChat >= 1 && fb.fx[0].arg0 == CUI3D_HTTP_AUTH_CONFIRM_MODEL &&
    cui3d_app_get_setup_snapshot(st).sheet_open == 0u && fb.air.w_pt > 200.0f;

  // Generic HTTP resolver verification across setup/model/sideload codes
  const char *sidePath = "/tmp/model.gguf";
  cui3d_app_set_sideload_path(st, (const uint8_t *)sidePath, strlen(sidePath));
  cui3d_host_effect_t fxSide = {CUI3D_EFFECT_HTTP_POST, CUI3D_HTTP_LOCAL_SIDELOAD, 0u, 0u, {0}, 0u, 0u};
  cui3d_host_effect_t fxSetM = {CUI3D_EFFECT_HTTP_POST, CUI3D_HTTP_SET_MODEL, 1u, 0u, {0}, 0u, 0u};
  cui3d_host_effect_t fxChk = {CUI3D_EFFECT_HTTP_POST, CUI3D_HTTP_SETUP_RUNTIME_CHK, 0u, 0u, {0}, 0u, 0u};
  bool genSide = cui3d_app_resolve_http_effect(st, fxSide, &hm, (uint8_t *)hPath, sizeof(hPath), (uint8_t *)hBody, sizeof(hBody)) == 1u &&
    strcmp(hPath, "/api/local-models/sideload") == 0 && strcmp(hBody, "{\"filePath\":\"/tmp/model.gguf\"}") == 0;
  bool genSetM = cui3d_app_resolve_http_effect(st, fxSetM, &hm, (uint8_t *)hPath, sizeof(hPath), (uint8_t *)hBody, sizeof(hBody)) == 1u &&
    strcmp(hPath, "/api/auth/confirm-model") == 0;
  bool genChk = cui3d_app_resolve_http_effect(st, fxChk, &hm, (uint8_t *)hPath, sizeof(hPath), (uint8_t *)hBody, sizeof(hBody)) == 1u &&
    strcmp(hPath, "/api/setup/runtime-check") == 0;
  bool genHttpOk = genSide && genSetM && genChk;

  // Configured + real runtimeCheck failure -> re-opens sheet & keeps Minimal Chat remediation banner on Esc
  pushStr(st, CUI3D_DAEMON_KIND_SETUP_JSON, "{\"configured\":true,\"ok\":false,\"code\":\"cloud_token_expired\",\"message\":\"Session expired\"}");
  bool errReopen = cui3d_app_get_setup_snapshot(st).sheet_open == 1u && cui3d_app_get_setup_snapshot(st).has_diag_error == 1u;
  sendKey(st, &fb, CUI3D_KEY_ESCAPE, 0u);
  render(st, &fb);
  bool chatBanner = runsContain(&fb, "Fix setup");
  clickKindIdx(st, &fb, 92u, -1);
  bool bannerReopen = errReopen && chatBanner && cui3d_app_get_setup_snapshot(st).sheet_open == 1u;

  // Skip for now (POST /api/setup/skip)
  clickKindIdx(st, &fb, 87u, -1);
  uint32_t nSkip = clickKindIdx(st, &fb, 80u, -1);
  bool skipOk = nSkip >= 1 && fb.fx[0].arg0 == CUI3D_HTTP_SETUP_SKIP && cui3d_app_get_setup_snapshot(st).first_run_skipped == 1u && cui3d_app_get_setup_snapshot(st).sheet_open == 0u;

  bool allOk = zeroFlash && notCfgExcl && skippedClosed && openViaSlash && openViaCmdK && escDismiss && backdropDismiss &&
    occludedOk && airZeroed && secureAir && maskedByok && pkceOk && magicOk && deviceOk && byokDiag && customOk &&
    qsOk && actJobBound && genHttpOk && skipOk && bannerReopen && copyCleanAll3;

  printf("{\"ok\":%s,\"zeroFlashBootVerified\":%s,\"notConfiguredExcludedVerified\":%s,\"skippedStaysClosedVerified\":%s,"
    "\"explicitModelAndCmdKOpenVerified\":%s,\"escAndBackdropDismissVerified\":%s,\"setupSheetOccludedBackground\":%s,"
    "\"leakedBgGlyphRunsInCard\":%d,\"airlockZeroedWhenCovered\":%s,\"airlockMovedToSecureByokInput\":%s,"
    "\"byokMaskedInGlyphRuns\":%s,\"pkceStartAndOpenUrlVerified\":%s,\"magicCodeFlowVerified\":%s,"
    "\"deviceCodeFlowVerified\":%s,\"customProbeFlowVerified\":%s,\"localQuickstartRailVerified\":%s,"
    "\"activeJobNullGuardVerified\":%s,\"genericHttpResolverVerified\":%s,"
    "\"skipForNowVerified\":%s,\"runtimeCheckRemediationVerified\":%s,\"threeThemesCopyCleanVerified\":%s}\n",
    allOk ? "true" : "false", zeroFlash ? "true" : "false", notCfgExcl ? "true" : "false", skippedClosed ? "true" : "false",
    (openViaSlash && openViaCmdK) ? "true" : "false", (escDismiss && backdropDismiss) ? "true" : "false",
    occludedOk ? "true" : "false", leakedBgRuns, airZeroed ? "true" : "false", secureAir ? "true" : "false",
    (maskedByok && byokDiag) ? "true" : "false", pkceOk ? "true" : "false", magicOk ? "true" : "false",
    deviceOk ? "true" : "false", customOk ? "true" : "false", qsOk ? "true" : "false",
    actJobBound ? "true" : "false", genHttpOk ? "true" : "false",
    skipOk ? "true" : "false", bannerReopen ? "true" : "false", copyCleanAll3 ? "true" : "false");

  cui3d_app_state_free(st);
  return 0;
}
`

function verifySetupKernelEndToEnd(builtBinary: string, objDir: string): void {
  const nmOut = execFileSync("nm", [builtBinary], { encoding: "utf8", timeout: 15_000 })
  expect(nmOut).toContain("cui3d_desktop_app_setup_snapshot")
  expect(nmOut).toContain("cui3d_app_get_setup_snapshot")

  const ui3dDir = resolve(appDir, "..", "..", "runtime", "local", "ui", "ui3d")
  const tmp = mkdtempSync(join(tmpdir(), "psionic-setup-kernel-e2e-"))
  try {
    const srcC = join(tmp, "setup_e2e.c")
    const outBin = join(tmp, "setup_e2e")
    writeFileSync(srcC, SETUP_E2E_HARNESS_C, "utf8")
    const cc = process.platform === "darwin" ? "clang" : "cc"
    execFileSync(
      cc,
      [
        "-std=c11",
        "-O2",
        `-I${ui3dDir}`,
        srcC,
        join(objDir, "coalesce_ui3d_app.o"),
        join(objDir, "coalesce_ui3d_app_ext.o"),
        join(objDir, "coalesce-ui3d-app-bridge.o"),
        join(objDir, "coalesce_ui3d_desktop.o"),
        join(objDir, "coalesce-ui3d-core-bridge.o"),
        join(objDir, "coalesce-ui3d-desktop-bridge.o"),
        "-lm",
        "-o",
        outBin,
      ],
      { stdio: "pipe", timeout: 30_000 },
    )
    const raw = execFileSync(outBin, [], { encoding: "utf8", timeout: 15_000 })
    const r = JSON.parse(raw) as SetupKernelReceipt
    expect(r.zeroFlashBootVerified).toBe(true)
    expect(r.notConfiguredExcludedVerified).toBe(true)
    expect(r.skippedStaysClosedVerified).toBe(true)
    expect(r.explicitModelAndCmdKOpenVerified).toBe(true)
    expect(r.escAndBackdropDismissVerified).toBe(true)
    expect(r.setupSheetOccludedBackground).toBe(true)
    expect(r.leakedBgGlyphRunsInCard).toBe(0)
    expect(r.airlockZeroedWhenCovered).toBe(true)
    expect(r.airlockMovedToSecureByokInput).toBe(true)
    expect(r.byokMaskedInGlyphRuns).toBe(true)
    expect(r.pkceStartAndOpenUrlVerified).toBe(true)
    expect(r.magicCodeFlowVerified).toBe(true)
    expect(r.deviceCodeFlowVerified).toBe(true)
    expect(r.customProbeFlowVerified).toBe(true)
    expect(r.localQuickstartRailVerified).toBe(true)
    expect(r.activeJobNullGuardVerified).toBe(true)
    expect(r.genericHttpResolverVerified).toBe(true)
    expect(r.skipForNowVerified).toBe(true)
    expect(r.runtimeCheckRemediationVerified).toBe(true)
    expect(r.threeThemesCopyCleanVerified).toBe(true)
    expect(r.ok).toBe(true)
  } finally {
    rmSync(tmp, { recursive: true, force: true })
  }
}

describe.runIf(process.platform === "darwin")("Psionic Code Desktop — Coalesce Pure-GPU E2E", () => {
  it(
    "builds native Metal .app with zero WebKit/Electron linkage and passes offscreen GPU + Coax interaction self-test",
    () => {
      execFileSync("bash", ["./build.sh"], {
        cwd: appDir,
        stdio: "pipe",
        timeout: 120_000,
      })

      expect(existsSync(binaryPath)).toBe(true)
      expect(existsSync(infoPlistPath)).toBe(true)

      const otoolOut = execFileSync("otool", ["-L", binaryPath], {
        encoding: "utf8",
        timeout: 15_000,
      })
      expect(otoolOut).toContain("Metal.framework")
      expect(otoolOut).toContain("MetalKit.framework")
      expect(otoolOut).toContain("AppKit.framework")
      expect(otoolOut).toContain("CoreText.framework")
      expect(otoolOut).not.toMatch(/WebKit|JavaScriptCore|Electron/i)

      const plistXml = readFileSync(infoPlistPath, "utf8")
      expect(plistXml).toContain("com.openagents.psionic-desktop")
      expect(plistXml).toContain("<string>Psionic Code</string>")
      expect(plistXml).toContain("<key>CFBundleIconFile</key>")
      expect(plistXml).toContain("<string>AppIcon</string>")

      const icnsPath = join(appDir, "build", "PsionicCodeDesktop.app", "Contents", "Resources", "AppIcon.icns")
      expect(existsSync(icnsPath)).toBe(true)
      expect(readFileSync(icnsPath).byteLength).toBeGreaterThan(10_000)

      const outDir = mkdtempSync(join(tmpdir(), "psionic-desktop-e2e-"))
      try {
        const psionicPng = join(outDir, "psionic.png")
        const darklitPng = join(outDir, "darklit.png")
        const arcadePng = join(outDir, "arcade.png")
        const onboardingPng = join(outDir, "onboarding.png")
        const onboardingDonePng = join(outDir, "onboarding-done.png")
        const minimalChatPng = join(outDir, "minimal-chat.png")
        const cmdPalettePng = join(outDir, "c11-cmd-palette.png")
        const fileTreePng = join(outDir, "c11-file-tree.png")
        const diffViewerPng = join(outDir, "c11-diff-viewer.png")
        const splitPanesPng = join(outDir, "c11-split-panes.png")
        const c12IconRailPng = join(outDir, "c12-icon-rail.png")
        const c12HoverPeekPng = join(outDir, "c12-hover-peek.png")
        const c12RowMenuPng = join(outDir, "c12-row-menu.png")
        const c12SettingsSubnavPng = join(outDir, "c12-settings-subnav.png")
        const setupSheetPng = join(outDir, "m1c-setup-sheet.png")
        const quickstartRailPng = join(outDir, "m1c-quickstart-rail.png")
        const runtimeErrorBannerPng = join(outDir, "m1c-runtime-error-banner.png")
        const receiptJson = join(outDir, "receipt.json")

        execFileSync(
          binaryPath,
          [
            "--self-test",
            "--out-png",
            psionicPng,
            "--out-darklit-png",
            darklitPng,
            "--out-arcade-png",
            arcadePng,
            "--out-onboarding-png",
            onboardingPng,
            "--out-onboarding-done-png",
            onboardingDonePng,
            "--out-minimal-chat-png",
            minimalChatPng,
            "--out-cmd-palette-png",
            cmdPalettePng,
            "--out-file-tree-png",
            fileTreePng,
            "--out-diff-viewer-png",
            diffViewerPng,
            "--out-split-panes-png",
            splitPanesPng,
            "--out-c12-icon-rail-png",
            c12IconRailPng,
            "--out-c12-hover-peek-png",
            c12HoverPeekPng,
            "--out-c12-row-menu-png",
            c12RowMenuPng,
            "--out-c12-settings-subnav-png",
            c12SettingsSubnavPng,
            "--out-setup-sheet-png",
            setupSheetPng,
            "--out-quickstart-rail-png",
            quickstartRailPng,
            "--out-runtime-error-banner-png",
            runtimeErrorBannerPng,
            "--out-json",
            receiptJson,
          ],
          {
            cwd: appDir,
            stdio: "pipe",
            timeout: 30_000,
          },
        )

        const receipt = JSON.parse(readFileSync(receiptJson, "utf8")) as SelfTestReceipt
        expect(receipt.ok).toBe(true)
        expect(receipt.initialDefaultTheme).toBe("psionic")
        expect(receipt.initialDefaultPermissionMode).toBe("bypassPermissions")
        expect(receipt.initialDefaultPermissionLabel).toBe("Allow all")
        expect(receipt.singleWinnerApprovalLockedAt1).toBe(true)
        expect(receipt.diffSpringCollapsedAndReexpanded).toBe(true)
        expect(receipt.voiceSpectrumToggled).toBe(true)
        expect(receipt.windowAirlockMirrorVerified).toBe(true)
        expect(receipt.composerCursorTrackingVerified).toBe(true)
        expect(receipt.zeratulReducerAndBurstCoalesceVerified).toBe(true)
        expect(receipt.onboardingChecklistVerified).toBe(true)
        expect(receipt.minimalChatShowcaseVerified).toBe(true)
        expect(receipt.minimalSidebarVerified).toBe(true)
        expect(receipt.fenixSandboxVerified).toBe(true)
        expect(receipt.zeronSuiteVerified).toBe(true)
        expect(receipt.sidebarErgonomicsVerified).toBe(true)
        expect(receipt.slabV2PlanesVerified).toBe(true)
        expect(receipt.frostShaderVerified).toBe(true)
        expect(receipt.drawBandsVerified).toBe(true)
        expect(receipt.liveFrostPassVerified).toBe(true)
        expect(receipt.roundedClipsVerified).toBe(true)
        expect(receipt.subpixelEmojiVerified).toBe(true)
        expect(receipt.frameRingSlots).toBe(3)
        expect(receipt.atlasLruEnabled).toBe(true)
        expect(receipt.v2PlanesLiveVerified).toBe(true)
        expect(receipt.auditGateVerified).toBe(true)
        expect(receipt.clipboardAndSelectionVerified).toBe(true)
        expect(receipt.selectionAndFindVerified).toBe(true)
        expect(receipt.virtualizedTimelineVerified).toBe(true)
        expect(receipt.terminalCellArtVerified).toBe(true)
        expect(receipt.gpuProbeCrashRecoveryVerified).toBe(true)
        expect(receipt.liveWorkspaceParityVerified).toBe(true)
        expect(receipt.sidecarIoSurfaceVerified).toBe(true)
        expect(receipt.pluginShaderAndPlatformVerified).toBe(true)
        expect(receipt.rewindDriveAndDisjointFoldVerified).toBe(true)
        expect(receipt.promptSubmittedCardsCount).toBe(3)
        expect(receipt.telemetry.loadedPsionicSans).toBe(true)
        expect(receipt.telemetry.loadedPsionicMono).toBe(true)
        expect(receipt.telemetry.renderPasses).toBe(3)
        expect(receipt.telemetry.slabCount).toBeGreaterThanOrEqual(35)
        expect(receipt.telemetry.glyphCount).toBeGreaterThanOrEqual(400)
        expect(receipt.telemetry.fenwickTotalHeightPt).toBeGreaterThan(250)
        expect(receipt.telemetry.a11yNodeCount).toBeGreaterThanOrEqual(10)
        expect(receipt.nonBlackPixelRatio).toBeGreaterThan(0.25)
        expect(receipt.brightGlyphOrRimPixels).toBeGreaterThan(5000)
        expect(receipt.accentPixels).toBeGreaterThan(5000)

        for (const p of [
          psionicPng,
          darklitPng,
          arcadePng,
          onboardingPng,
          onboardingDonePng,
          minimalChatPng,
          cmdPalettePng,
          fileTreePng,
          diffViewerPng,
          splitPanesPng,
          c12IconRailPng,
          c12HoverPeekPng,
          c12RowMenuPng,
          c12SettingsSubnavPng,
          setupSheetPng,
          quickstartRailPng,
          runtimeErrorBannerPng,
        ]) {
          const bytes = readFileSync(p)
          expect(bytes.byteLength).toBeGreaterThan(40_000)
          const dims = readPngDimensions(bytes)
          expect(dims).toEqual({ width: 2560, height: 1680 })
        }
        expect(readFileSync(setupSheetPng).byteLength).toBeGreaterThan(220_000)
        expect(readFileSync(quickstartRailPng).byteLength).toBeGreaterThan(220_000)
        expect(readFileSync(runtimeErrorBannerPng).byteLength).toBeGreaterThan(200_000)
      } finally {
        rmSync(outDir, { recursive: true, force: true })
      }
    },
    150_000,
  )

  it(
    "meets instant-boot zero-loader TTFT and 120Hz keystroke-to-pixel performance ratchet guard (#15119)",
    () => {
      const rawReceipt = JSON.parse(
        execFileSync(binaryPath, ["--perf-bench"], {
          cwd: appDir,
          encoding: "utf8",
          env: { ...process.env, PSIONIC_BENCH_SPAWN_NS: process.hrtime.bigint().toString() },
          timeout: 30_000,
        }),
      ) as {
        readonly schema: string
        readonly surface: string
        readonly ok: boolean
        readonly initialScreen: string
        readonly permissionMode: string
        readonly initialRevealAnim: number
        readonly loadingIndicatorsVisible: number
      }
      expect(rawReceipt.schema).toBe("psionic.perf-receipt.v1")
      expect(rawReceipt.surface).toBe("desktop")
      expect(rawReceipt.ok).toBe(true)
      expect(rawReceipt.initialScreen).toBe("chat")
      expect(rawReceipt.permissionMode).toBe("bypassPermissions")
      expect(rawReceipt.initialRevealAnim).toBeCloseTo(1.0, 2)
      expect(rawReceipt.loadingIndicatorsVisible).toBe(0)

      const guardScript = resolve(appDir, "..", "..", "scripts", "psionic-perf-guard.mjs")
      const guardRun = spawnSync("node", [guardScript, "--check", "--surface", "desktop", "--samples", "5", "--json"], {
        cwd: resolve(appDir, "..", ".."),
        encoding: "utf8",
        timeout: 90_000,
      })
      const report = JSON.parse(guardRun.stdout || "{}") as {
        readonly ok: boolean
        readonly results: {
          readonly desktop: {
            readonly ok: boolean
            readonly measured: Record<string, number>
            readonly failures: ReadonlyArray<string>
          }
        }
      }
      expect(report.results?.desktop?.failures ?? [guardRun.stderr]).toEqual([])
      expect(guardRun.status).toBe(0)
      expect(report.ok).toBe(true)
      expect(report.results.desktop.ok).toBe(true)
      expect(report.results.desktop.measured.ttftMs).toBeLessThanOrEqual(200)
      expect(report.results.desktop.measured.engineTotalInitMs).toBeLessThanOrEqual(10)
      expect(report.results.desktop.measured.fenixSandboxInitMs).toBeLessThanOrEqual(2)
      expect(report.results.desktop.measured.onboardingBackdropMs).toBeLessThanOrEqual(0.1)
      expect(report.results.desktop.measured.keystrokeToPixelP95Ms).toBeLessThanOrEqual(8.33)
    },
    120_000,
  )

  it(
    "verifies #15122 ProviderSetupSheet, QuickstartRail, Pass-3 occlusion & 3-theme flows on compiled Coax C11 kernel",
    () => {
      verifySetupKernelEndToEnd(binaryPath, join(appDir, "build", "obj"))
    },
    60_000,
  )
})

describe.runIf(process.platform === "linux")("Psionic Code Desktop (Linux) — Coalesce Pure-GPU E2E", () => {
  const linuxBin = join(appDir, "build", "linux", "PsionicCodeDesktop")

  it(
    "builds native SDL3 + OpenGL 3.3 Core + FreeType2 binary with zero WebKit/Electron linkage and passes offscreen GPU + Coax self-test",
    () => {
      execFileSync("bash", ["./build.sh"], {
        cwd: appDir,
        stdio: "pipe",
        timeout: 90_000,
      })

      expect(existsSync(linuxBin)).toBe(true)

      const lddOut = execFileSync("ldd", [linuxBin], {
        encoding: "utf8",
        timeout: 15_000,
      })
      expect(lddOut).toMatch(/libSDL3/i)
      expect(lddOut).toMatch(/libfreetype/i)
      expect(lddOut).toMatch(/libGL/i)
      expect(lddOut).not.toMatch(/WebKit|JavaScriptCore|Electron|chromium/i)

      const outDir = mkdtempSync(join(tmpdir(), "psionic-desktop-linux-e2e-"))
      try {
        const psionicPng = join(outDir, "psionic.png")
        const darklitPng = join(outDir, "darklit.png")
        const arcadePng = join(outDir, "arcade.png")
        const onboardingPng = join(outDir, "onboarding.png")
        const onboardingDonePng = join(outDir, "onboarding-done.png")
        const minimalChatPng = join(outDir, "minimal-chat.png")
        const cmdPalettePng = join(outDir, "c11-cmd-palette.png")
        const fileTreePng = join(outDir, "c11-file-tree.png")
        const diffViewerPng = join(outDir, "c11-diff-viewer.png")
        const splitPanesPng = join(outDir, "c11-split-panes.png")
        const c12IconRailPng = join(outDir, "c12-icon-rail.png")
        const c12HoverPeekPng = join(outDir, "c12-hover-peek.png")
        const c12RowMenuPng = join(outDir, "c12-row-menu.png")
        const c12SettingsSubnavPng = join(outDir, "c12-settings-subnav.png")
        const setupSheetPng = join(outDir, "m1c-setup-sheet.png")
        const quickstartRailPng = join(outDir, "m1c-quickstart-rail.png")
        const runtimeErrorBannerPng = join(outDir, "m1c-runtime-error-banner.png")
        const receiptJson = join(outDir, "receipt.json")

        execFileSync(
          linuxBin,
          [
            "--self-test",
            "--out-png",
            psionicPng,
            "--out-darklit-png",
            darklitPng,
            "--out-arcade-png",
            arcadePng,
            "--out-onboarding-png",
            onboardingPng,
            "--out-onboarding-done-png",
            onboardingDonePng,
            "--out-minimal-chat-png",
            minimalChatPng,
            "--out-cmd-palette-png",
            cmdPalettePng,
            "--out-file-tree-png",
            fileTreePng,
            "--out-diff-viewer-png",
            diffViewerPng,
            "--out-split-panes-png",
            splitPanesPng,
            "--out-c12-icon-rail-png",
            c12IconRailPng,
            "--out-c12-hover-peek-png",
            c12HoverPeekPng,
            "--out-c12-row-menu-png",
            c12RowMenuPng,
            "--out-c12-settings-subnav-png",
            c12SettingsSubnavPng,
            "--out-setup-sheet-png",
            setupSheetPng,
            "--out-quickstart-rail-png",
            quickstartRailPng,
            "--out-runtime-error-banner-png",
            runtimeErrorBannerPng,
            "--out-json",
            receiptJson,
          ],
          {
            cwd: appDir,
            stdio: "pipe",
            timeout: 30_000,
          },
        )

        const receipt = JSON.parse(readFileSync(receiptJson, "utf8")) as SelfTestReceipt
        expect(receipt.ok).toBe(true)
        expect(receipt.initialDefaultTheme).toBe("psionic")
        expect(receipt.initialDefaultPermissionMode).toBe("bypassPermissions")
        expect(receipt.initialDefaultPermissionLabel).toBe("Allow all")
        expect(receipt.singleWinnerApprovalLockedAt1).toBe(true)
        expect(receipt.diffSpringCollapsedAndReexpanded).toBe(true)
        expect(receipt.voiceSpectrumToggled).toBe(true)
        expect(receipt.windowAirlockMirrorVerified).toBe(true)
        expect(receipt.composerCursorTrackingVerified).toBe(true)
        expect(receipt.zeratulReducerAndBurstCoalesceVerified).toBe(true)
        expect(receipt.onboardingChecklistVerified).toBe(true)
        expect(receipt.minimalChatShowcaseVerified).toBe(true)
        expect(receipt.minimalSidebarVerified).toBe(true)
        expect(receipt.zeronSuiteVerified).toBe(true)
        expect(receipt.promptSubmittedCardsCount).toBe(3)
        expect(receipt.telemetry.loadedPsionicSans).toBe(true)
        expect(receipt.telemetry.loadedPsionicMono).toBe(true)
        expect(receipt.telemetry.renderPasses).toBe(3)
        expect(receipt.telemetry.slabCount).toBeGreaterThanOrEqual(25)
        expect(receipt.telemetry.glyphCount).toBeGreaterThanOrEqual(400)
        expect(receipt.telemetry.fenwickTotalHeightPt).toBeGreaterThan(250)
        expect(receipt.telemetry.a11yNodeCount).toBeGreaterThanOrEqual(10)
        expect(receipt.nonBlackPixelRatio).toBeGreaterThan(0.20)
        expect(receipt.brightGlyphOrRimPixels).toBeGreaterThan(3000)
        expect(receipt.accentPixels).toBeGreaterThan(3000)

        for (const p of [
          psionicPng,
          darklitPng,
          arcadePng,
          onboardingPng,
          onboardingDonePng,
          minimalChatPng,
          cmdPalettePng,
          fileTreePng,
          diffViewerPng,
          splitPanesPng,
          c12IconRailPng,
          c12HoverPeekPng,
          c12RowMenuPng,
          c12SettingsSubnavPng,
          setupSheetPng,
          quickstartRailPng,
          runtimeErrorBannerPng,
        ]) {
          const bytes = readFileSync(p)
          expect(bytes.byteLength).toBeGreaterThan(40_000)
          const dims = readPngDimensions(bytes)
          expect(dims).toEqual({ width: 2560, height: 1680 })
        }
      } finally {
        rmSync(outDir, { recursive: true, force: true })
      }
    },
    90_000,
  )

  it(
    "emits psionic.perf-receipt.v1 via headless Linux --perf-bench with zero-loader chat boot (#15119)",
    () => {
      const spawnNs = process.hrtime.bigint().toString()
      const raw = execFileSync(linuxBin, ["--perf-bench"], {
        cwd: appDir,
        encoding: "utf8",
        env: { ...process.env, PSIONIC_BENCH_CLOCK: "monotonic", PSIONIC_BENCH_SPAWN_NS: spawnNs },
        timeout: 30_000,
      })
      const receipt = JSON.parse(raw) as {
        readonly schema: string
        readonly surface: string
        readonly ok: boolean
        readonly platform: string
        readonly initialScreen: string
        readonly initialMode: string
        readonly permissionMode: string
        readonly initialRevealAnim: number
        readonly initialComposerFocused: boolean
        readonly composerReadyOnFirstFrame: boolean
        readonly loadingIndicatorsVisible: number
        readonly firstKeystrokeVerified: boolean
        readonly typingBurstVerified: boolean
        readonly ttffMs: number
        readonly ttftMs: number
        readonly keystrokeToPixelP95Ms: number
        readonly phasesMs: Record<string, number>
      }
      expect(receipt.schema).toBe("psionic.perf-receipt.v1")
      expect(receipt.surface).toBe("desktop")
      expect(receipt.ok).toBe(true)
      expect(receipt.platform).toBe("linux-opengl")
      expect(receipt.initialScreen).toBe("chat")
      expect(receipt.initialMode).toBe("live")
      expect(receipt.permissionMode).toBe("bypassPermissions")
      expect(receipt.initialRevealAnim).toBeCloseTo(1.0, 2)
      expect(receipt.initialComposerFocused).toBe(true)
      expect(receipt.composerReadyOnFirstFrame).toBe(true)
      expect(receipt.loadingIndicatorsVisible).toBe(0)
      expect(receipt.firstKeystrokeVerified).toBe(true)
      expect(receipt.typingBurstVerified).toBe(true)
      expect(receipt.ttffMs).toBeGreaterThan(0)
      expect(receipt.ttftMs).toBeGreaterThan(0)
      expect(receipt.keystrokeToPixelP95Ms).toBeLessThanOrEqual(8.33)
      expect(receipt.phasesMs.onboardingBackdropMs).toBeLessThanOrEqual(0.1)
      expect(receipt.phasesMs.seedInitialStreamMs).toBe(0)
    },
    60_000,
  )

  it(
    "verifies #15122 ProviderSetupSheet, QuickstartRail, Pass-3 occlusion & 3-theme flows on compiled Linux Coax C11 kernel",
    () => {
      verifySetupKernelEndToEnd(linuxBin, join(appDir, "build", "linux", "obj"))
    },
    60_000,
  )
})
