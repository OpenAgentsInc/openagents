/**
 * Tear Effect 4 Concurrent Model Suite (`@anomaly/tear/mbt` + `EffectHostScheduler`)
 * for `#15080` (`M5`: Phase 4 Zeratul Mode Pure-GPU Coax 3D Workbench, `s64` Fenwick BIT
 * Virtualized Scrollback, Collapsible Tool Bursts, `SingleWinnerApprovalBroker`,
 * `setRangeText` Dictation + 1-Tap `Undo`, `Zealot Gym` 3D Telemetry Sheet, and
 * Legacy `"full" -> "zeratul"` Coercion).
 *
 * Directly exercises the real shipped production modules:
 *   1. `@openagentsinc/coalesce` (`packages/coalesce/src/index.ts` -> `ZeratulWorkbenchModel.ts`)
 *   2. `apps/psionic-mobile/src/zeratulMode.ts` (`normalizeMobileUiMode`, `loadPersistedUiMode`,
 *      `savePersistedUiMode`, `ZERATUL_MODE_PERMISSION_UI`, `ZERATUL_MODE_PERMISSION_WIRE`)
 *   3. `apps/psionic-mobile/src/voiceDictationController.ts` (`insertDictatedTextAtSelection`,
 *      `restoreUndoInsertionRecord`, `VOICE_UNDO_TTL_MS`)
 *   4. Compiled C11 `apps/psionic-mobile/ios/coalesce-ui3d-bridge.c` +
 *      `apps/psionic-mobile/ios/Generated/coalesce_ui3d_demo.c` (`cui3d_bridge_zeratul_*`)
 *
 * Planted bug (`--plant-bug`): `detach-tail-follow-on-keyboard-spring` (strictly
 * harness-only, never in shipped production code) conflates user scroll-follow intent
 * (`isFollowingTail`) with transient viewport geometry (`atBottom`) when a software
 * keyboard spring or streaming delta arrives mid-frame, detaching tail follow.
 */
import { spawnSync } from "node:child_process"
import { createHash } from "node:crypto"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { EffectHostScheduler } from "@anomaly/tear/host/effect"
import { assert, choice, expect, host, test, type Choice } from "@anomaly/tear/mbt"
import * as Effect from "effect/Effect"
import {
  insertDictatedTextAtSelection,
  restoreUndoInsertionRecord,
  VOICE_UNDO_TTL_MS,
  type ComposerTextareaTarget,
  type VoiceUndoInsertionRecord
} from "../../../apps/psionic-mobile/src/voiceDictationController.ts"
import {
  loadPersistedUiMode,
  normalizeMobileUiMode,
  savePersistedUiMode,
  UI_MODE_STORAGE_KEY,
  UI_MODE_STORAGE_KEY_V2,
  ZERATUL_MODE_PERMISSION_UI,
  ZERATUL_MODE_PERMISSION_WIRE
} from "../../../apps/psionic-mobile/src/zeratulMode.ts"
import {
  A11Y_NODE_RECT_BYTES,
  GLYPH_QUAD_INSTANCE_STRIDE_BYTES,
  GPU_DRAW_SLAB_HEADER_BYTES,
  INPUT_AIRLOCK_RECT_BYTES,
  THEME_GPU_GLOBALS_STRIDE_BYTES,
  UI3D_INSTANCE_STRIDE_BYTES,
  verifyGpuDrawSlabHeader
} from "../../ui/src/gpu/PureGpuSceneWebHost.ts"
import {
  ZeratulFenwickBit64,
  applyZeratulDictationRange,
  coerceZeratulUiMode,
  computeZeratulTurnHeightPx,
  encodeZeratulSlabHeader,
  isZeratulExploratoryTool,
  settleZeratulApprovalSlot,
  undoZeratulDictation,
  ZERATUL_DICTATION_UNDO_TTL_MS,
  zeratulComputeScrollTargetTop,
  zeratulScrollFollowNext,
  type ZeratulApprovalSlot,
  type ZeratulDictationUndoSlot,
  type ZeratulScrollEvent,
  type ZeratulToolName,
  type ZeratulTurnKind,
  type ZeratulWorkbenchTurn
} from "../src/index.js"

const HERE = path.dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = path.resolve(HERE, "../../..")
const IOS_BRIDGE_DIR = path.join(REPO_ROOT, "apps/psionic-mobile/ios")
const IOS_GENERATED_DIR = path.join(IOS_BRIDGE_DIR, "Generated")
const BRIDGE_C_FILE = path.join(IOS_BRIDGE_DIR, "coalesce-ui3d-bridge.c")
const DEMO_C_FILE = path.join(IOS_GENERATED_DIR, "coalesce_ui3d_demo.c")

const C11_ORACLE_MAIN_SRC = `
#include <inttypes.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include "coalesce-ui3d-bridge.h"

static uint8_t hex_nibble(char c) {
  if (c >= '0' && c <= '9') return (uint8_t)(c - '0');
  if (c >= 'a' && c <= 'f') return (uint8_t)(c - 'a' + 10);
  if (c >= 'A' && c <= 'F') return (uint8_t)(c - 'A' + 10);
  return 0;
}

static size_t decode_hex(const char *hex, uint8_t *out, size_t cap) {
  size_t len = strlen(hex);
  if (strcmp(hex, "-") == 0) return 0;
  size_t pairs = len / 2;
  if (pairs > cap) pairs = cap;
  for (size_t i = 0; i < pairs; i++) {
    out[i] = (uint8_t)((hex_nibble(hex[i * 2]) << 4) | hex_nibble(hex[i * 2 + 1]));
  }
  return pairs;
}

static void print_hex(const uint8_t *buf, size_t len) {
  if (len == 0) {
    fputc('-', stdout);
    return;
  }
  for (size_t i = 0; i < len; i++) {
    printf("%02x", buf[i]);
  }
}

int main(int argc, char **argv) {
  if (argc < 2) return 2;
  const char *op = argv[1];
  if (strcmp(op, "mode") == 0 && argc >= 3) {
    uint32_t raw = (uint32_t)strtoul(argv[2], NULL, 10);
    printf("%u\\n", cui3d_bridge_zeratul_coerce_ui_mode(raw));
    return 0;
  }
  if (strcmp(op, "scroll") == 0 && argc >= 8) {
    bool follow = atoi(argv[2]) != 0;
    bool at_bot = atoi(argv[3]) != 0;
    uint32_t evt = (uint32_t)strtoul(argv[4], NULL, 10);
    int64_t cur_top = strtoll(argv[5], NULL, 10);
    int64_t vp_h = strtoll(argv[6], NULL, 10);
    int64_t kb_in = strtoll(argv[7], NULL, 10);
    int64_t total_h = argc >= 9 ? strtoll(argv[8], NULL, 10) : 0;
    bool next_follow = cui3d_bridge_zeratul_scroll_follow_next(follow, at_bot, evt);
    int64_t target_top = cui3d_bridge_zeratul_scroll_target_top(next_follow, cur_top, vp_h, kb_in, total_h);
    printf("%d %" PRId64 "\\n", next_follow ? 1 : 0, target_top);
    return 0;
  }
  if (strcmp(op, "turn_h") == 0 && argc >= 7) {
    cui3d_zeratul_turn_item_t item;
    memset(&item, 0, sizeof(item));
    item.kind = (uint32_t)strtoul(argv[2], NULL, 10);
    item.expanded = (uint32_t)strtoul(argv[3], NULL, 10);
    item.burst_count = (uint32_t)strtoul(argv[4], NULL, 10);
    item.approval_state = (uint32_t)strtoul(argv[5], NULL, 10);
    item.base_height_px = (uint32_t)strtoul(argv[6], NULL, 10);
    printf("%" PRId64 "\\n", cui3d_bridge_zeratul_turn_height_px(&item));
    return 0;
  }
  if (strcmp(op, "dictate") == 0 && argc >= 8) {
    uint8_t draft[4096];
    uint8_t backup[4096];
    uint8_t ins[1024];
    size_t cur_len = decode_hex(argv[2], draft, sizeof(draft));
    int64_t start = strtoll(argv[3], NULL, 10);
    int64_t end = strtoll(argv[4], NULL, 10);
    size_t ins_len = decode_hex(argv[5], ins, sizeof(ins));
    uint64_t now_ms = strtoull(argv[6], NULL, 10);
    uint64_t undo_ms = strtoull(argv[7], NULL, 10);
    cui3d_zeratul_dictation_undo_t undo;
    memset(&undo, 0, sizeof(undo));
    int64_t next_len = cui3d_bridge_zeratul_apply_dictation_range(
      draft, sizeof(draft), (int64_t)cur_len, start, end,
      (const char *)ins, ins_len, now_ms, &undo, backup, sizeof(backup)
    );
    if (next_len < 0) {
      printf("ERR\\n");
      return 0;
    }
    print_hex(draft, (size_t)next_len);
    printf(" %u %" PRIu64 " ", undo.cursor_after, undo.expires_ms);
    int64_t undone_len = cui3d_bridge_zeratul_undo_dictation(
      draft, sizeof(draft), next_len, undo_ms, &undo, backup, sizeof(backup)
    );
    print_hex(draft, (size_t)(undone_len >= 0 ? undone_len : 0));
    printf("\\n");
    return 0;
  }
  if (strcmp(op, "slab") == 0 && argc >= 3) {
    static uint8_t full_slab[524288];
    memset(full_slab, 0, sizeof(full_slab));
    size_t n = decode_hex(argv[2], full_slab, 64);
    if (n < 64) {
      printf("0\\n");
      return 0;
    }
    const cui3d_slab_header_t *hdr = (const cui3d_slab_header_t *)full_slab;
    size_t total_bytes = 64u
      + (size_t)hdr->instance_count * sizeof(cui3d_instance_t)
      + (size_t)hdr->glyph_count * sizeof(cui3d_glyph_quad_t)
      + (size_t)hdr->a11y_count * sizeof(cui3d_a11y_node_rect_t);
    if (total_bytes > sizeof(full_slab)) total_bytes = sizeof(full_slab);
    bool ok = cui3d_bridge_slab_verify_bytes(full_slab, total_bytes, 4096, 8192, 1024);
    printf("%d\\n", ok ? 1 : 0);
    return 0;
  }
  if (strcmp(op, "fenwick") == 0 && argc >= 4) {
    int64_t scroll_top = strtoll(argv[2], NULL, 10);
    int count = argc - 3;
    if (count < 1 || count > 2048) return 3;
    int64_t tree[2050];
    int64_t heights[2050];
    cui3d_bridge_zeratul_fenwick_clear(tree, (size_t)(count + 1), heights, (size_t)(count + 1));
    for (int i = 0; i < count; i++) {
      int64_t h = strtoll(argv[3 + i], NULL, 10);
      cui3d_bridge_zeratul_fenwick_set_height(
        tree, (size_t)(count + 1), heights, (size_t)(count + 1), (int64_t)(i + 1), h
      );
    }
    int64_t total = cui3d_bridge_zeratul_fenwick_prefix(tree, (size_t)(count + 1), count, count);
    int64_t first = cui3d_bridge_zeratul_fenwick_first_visible(tree, (size_t)(count + 1), count, scroll_top);
    printf("%" PRId64 " %" PRId64 "\\n", total, first);
    return 0;
  }
  return 2;
}
`

let cachedOracleBin: string | null = null
const c11Memo = new Map<string, string>()

const ensureC11ZeratulOracle = (): string => {
  if (cachedOracleBin !== null && fs.existsSync(cachedOracleBin)) {
    return cachedOracleBin
  }
  const bridgeStat = fs.statSync(BRIDGE_C_FILE)
  const demoStat = fs.statSync(DEMO_C_FILE)
  const digest = createHash("sha256")
    .update(C11_ORACLE_MAIN_SRC)
    .update(`${bridgeStat.mtimeMs}:${bridgeStat.size}:${demoStat.mtimeMs}:${demoStat.size}`)
    .digest("hex")
    .slice(0, 16)
  const dir = path.join(os.tmpdir(), "oa-zeratul-c11-oracle")
  fs.mkdirSync(dir, { recursive: true })
  const srcPath = path.join(dir, `oracle_${digest}.c`)
  const binPath = path.join(dir, `oracle_${digest}`)
  if (!fs.existsSync(binPath)) {
    const tmpBin = `${binPath}.${process.pid}.tmp`
    fs.writeFileSync(srcPath, C11_ORACLE_MAIN_SRC, "utf8")
    const cc = spawnSync(
      "/usr/bin/cc",
      [
        "-std=c11",
        "-O2",
        `-I${IOS_BRIDGE_DIR}`,
        `-I${IOS_GENERATED_DIR}`,
        srcPath,
        BRIDGE_C_FILE,
        DEMO_C_FILE,
        "-lm",
        "-o",
        tmpBin
      ],
      { encoding: "utf8", timeout: 30_000 }
    )
    if (cc.status !== 0) {
      throw new Error(`Failed to compile C11 Zeratul oracle: ${cc.stderr || cc.stdout}`)
    }
    fs.renameSync(tmpBin, binPath)
  }
  cachedOracleBin = binPath
  return binPath
}

const queryC11Oracle = (args: ReadonlyArray<string>): string => {
  const key = args.join("\u0001")
  const hit = c11Memo.get(key)
  if (hit !== undefined) return hit
  const bin = ensureC11ZeratulOracle()
  const res = spawnSync(bin, [...args], { encoding: "utf8", timeout: 5_000 })
  if (res.status !== 0) {
    throw new Error(`C11 Zeratul oracle failed (${args[0] ?? ""}): ${res.stderr || res.stdout}`)
  }
  const out = res.stdout.trim()
  c11Memo.set(key, out)
  return out
}

const toHexUtf8 = (value: string): string =>
  value.length === 0 ? "-" : Buffer.from(value, "utf8").toString("hex")

const fromHexUtf8 = (hex: string): string =>
  hex === "-" ? "" : Buffer.from(hex, "hex").toString("utf8")

const scrollEventCode = (ev: ZeratulScrollEvent): number => {
  switch (ev) {
    case "stream_delta":
      return 0
    case "keyboard_spring":
      return 1
    case "user_scroll_up":
      return 2
    case "user_scroll_to_bottom":
      return 3
    case "user_drag_settle":
      return 4
  }
}

const turnKindCode = (kind: ZeratulTurnKind): number => {
  switch (kind) {
    case "user":
      return 0
    case "assistant":
      return 1
    case "toolBurst":
      return 2
    case "diffCard":
      return 3
    case "approvalCard":
      return 4
  }
}

const approvalStateCode = (state: "pending" | "allowed" | "denied"): number => {
  switch (state) {
    case "pending":
      return 0
    case "allowed":
      return 1
    case "denied":
      return 2
  }
}

const initialTurnKindForIndex = (mod: number): ZeratulTurnKind => {
  switch (mod) {
    case 0:
      return "user"
    case 2:
      return "toolBurst"
    case 4:
      return "diffCard"
    default:
      return "assistant"
  }
}

class MemoryStorage implements Storage {
  private readonly map = new Map<string, string>()

  get length(): number {
    return this.map.size
  }

  clear(): void {
    this.map.clear()
  }

  getItem(key: string): string | null {
    return this.map.get(key) ?? null
  }

  key(index: number): string | null {
    return [...this.map.keys()][index] ?? null
  }

  removeItem(key: string): void {
    this.map.delete(key)
  }

  setItem(key: string, value: string): void {
    this.map.set(key, String(value))
  }
}

interface UncontrolledTextareaHarness {
  readonly target: ComposerTextareaTarget
  readonly getSetRangeCalls: () => number
  readonly getInputEvents: () => number
}

const createUncontrolledTextarea = (): UncontrolledTextareaHarness => {
  let setRangeCalls = 0
  let inputEvents = 0
  const target: ComposerTextareaTarget = {
    value: "",
    selectionStart: 0,
    selectionEnd: 0,
    scrollHeight: 36,
    style: { height: "36px" },
    setRangeText(replacement, start, end, selectionMode = "preserve") {
      setRangeCalls += 1
      const before = target.value.slice(0, start)
      const after = target.value.slice(end)
      target.value = `${before}${replacement}${after}`
      if (selectionMode === "end") {
        const cursor = start + replacement.length
        target.selectionStart = cursor
        target.selectionEnd = cursor
      }
    },
    setSelectionRange(start, end) {
      target.selectionStart = start
      target.selectionEnd = end
    },
    dispatchEvent(ev) {
      if (ev.type === "input") {
        inputEvents += 1
      }
      return true
    }
  }
  return {
    target,
    getSetRangeCalls: () => setRangeCalls,
    getInputEvents: () => inputEvents
  }
}

type Act =
  | { readonly tag: "streamAssistantDelta"; readonly growPx: number }
  | { readonly tag: "pushToolCall"; readonly tool: ZeratulToolName }
  | { readonly tag: "toggleBurstExpand"; readonly offsetFromEnd: number }
  | { readonly tag: "keyboardSpring"; readonly insetPt: number }
  | { readonly tag: "userScrollUp"; readonly deltaPx: number }
  | { readonly tag: "jumpToLatest" }
  | { readonly tag: "enqueueApproval" }
  | { readonly tag: "raceApprovalSettlement" }
  | { readonly tag: "dictateAtRange"; readonly text: string }
  | { readonly tag: "tapDictationUndo" }
  | { readonly tag: "toggleZealotGymSheet"; readonly open: boolean }
  | { readonly tag: "feedVoicePcm"; readonly rmsQ15: number; readonly active: boolean }

type Reply = {
  readonly tag: "ok"
  readonly turnCount: number
  readonly frameSeq: number
  readonly isFollowingTail: boolean
}

interface ZeratulWorkbenchSnapshot {
  readonly uiMode: "zeratul"
  readonly permissionMode: "allow-all"
  readonly permissionWire: "bypassPermissions"
  readonly turnCount: number
  readonly visibleInstanceCount: number
  readonly keyboardInsetPx: number
  readonly isFollowingTail: boolean
  readonly expectedFollowTail: boolean
  readonly followIntentViolations: number
  readonly fenwickOracleMismatches: number
  readonly approvalDoubleSettleViolations: number
  readonly airlockGateViolations: number
  readonly dictationUndoViolations: number
  readonly slabHeaderViolations: number
  readonly mobileShippedContractViolations: number
  readonly c11ParityViolations: number
  readonly zealotGymOpen: boolean
  readonly hasInputAirlock: boolean
}

class ZeratulWorkbenchTearHarness {
  readonly scheduler = new EffectHostScheduler()
  private readonly plantBug: boolean
  private readonly fenwick = new ZeratulFenwickBit64(2048)
  private readonly turns: ZeratulWorkbenchTurn[] = []
  private readonly storage = new MemoryStorage()
  private readonly textarea = createUncontrolledTextarea()
  private nextTurnId = 1
  private nextApprovalId = 900
  private activeApproval: ZeratulApprovalSlot | null = null

  private uiMode: "zeratul"
  private readonly permissionMode = ZERATUL_MODE_PERMISSION_UI
  private readonly permissionWire = ZERATUL_MODE_PERMISSION_WIRE
  private readonly viewportW = 393
  private readonly viewportH = 852
  private keyboardInsetPx = 0n
  private sawNonZeroKeyboardInset = false
  private scrollTopPx = 0n
  private isFollowingTail = true
  private expectedFollowTail = true
  private isStreaming = false
  private voiceOpen = false
  private zealotGymOpen = false
  private draft = ""
  private undo: ZeratulDictationUndoSlot = {
    active: false,
    previousDraft: "",
    cursorAfter: 0,
    expiresMs: 0
  }
  private voiceUndoRecord: VoiceUndoInsertionRecord | null = null
  private nowMs = 1_000
  private frameSeq = 0
  private lastVisibleInstances = 0
  private lastHasInputAirlock = true

  private followIntentViolations = 0
  private fenwickOracleMismatches = 0
  private approvalDoubleSettleViolations = 0
  private airlockGateViolations = 0
  private dictationUndoViolations = 0
  private slabHeaderViolations = 0
  private mobileShippedContractViolations = 0
  private c11ParityViolations = 0

  constructor(plantBug: boolean) {
    this.plantBug = plantBug

    // Verify shipped `zeratulMode.ts` migration + C11 `cui3d_bridge_zeratul_coerce_ui_mode` parity
    const prevStorage = Object.getOwnPropertyDescriptor(globalThis, "localStorage")
    Object.defineProperty(globalThis, "localStorage", {
      value: this.storage,
      configurable: true,
      writable: true
    })
    try {
      this.storage.setItem(UI_MODE_STORAGE_KEY, "full")
      const loaded = loadPersistedUiMode()
      const normalized = normalizeMobileUiMode("full")
      savePersistedUiMode("full")
      this.uiMode = loaded
      if (
        loaded !== "zeratul" ||
        normalized !== coerceZeratulUiMode("full") ||
        this.storage.getItem(UI_MODE_STORAGE_KEY_V2) !== "zeratul" ||
        this.storage.getItem(UI_MODE_STORAGE_KEY) !== "zeratul" ||
        VOICE_UNDO_TTL_MS !== ZERATUL_DICTATION_UNDO_TTL_MS
      ) {
        this.mobileShippedContractViolations += 1
      }
    } finally {
      if (prevStorage) {
        Object.defineProperty(globalThis, "localStorage", prevStorage)
      }
    }

    if (queryC11Oracle(["mode", "1"]) !== "0") {
      this.c11ParityViolations += 1
    }

    for (let i = 0; i < 1000; i += 1) {
      const kind = initialTurnKindForIndex(i % 5)
      const turn: ZeratulWorkbenchTurn = {
        turnId: this.nextTurnId++,
        kind,
        expanded: false,
        burstCount: kind === "toolBurst" ? 3 : 0,
        baseHeightPx: 52 + ((i * 17) % 96),
        approvalState: "allowed"
      }
      const tsHeight = computeZeratulTurnHeightPx(turn)
      if (i < 8) {
        const c11Height = BigInt(
          queryC11Oracle([
            "turn_h",
            String(turnKindCode(turn.kind)),
            turn.expanded ? "1" : "0",
            String(turn.burstCount),
            String(approvalStateCode(turn.approvalState)),
            String(turn.baseHeightPx)
          ])
        )
        if (c11Height !== tsHeight) {
          this.c11ParityViolations += 1
        }
      }
      this.turns.push(turn)
      this.fenwick.setHeight(this.turns.length, tsHeight, this.turns.length)
    }

    // Verify 16-turn Fenwick BIT prefix & firstVisible parity against C11 `cui3d_bridge_zeratul_fenwick_*`
    const sampleCount = 16
    const sampleFenwick = new ZeratulFenwickBit64(32)
    const sampleHeightsArgs: string[] = []
    for (let i = 0; i < sampleCount; i += 1) {
      const row = this.turns[i]
      const h = row ? computeZeratulTurnHeightPx(row) : 44n
      sampleFenwick.setHeight(i + 1, h, sampleCount)
      sampleHeightsArgs.push(h.toString())
    }
    const probeScroll = 420n
    const c11Fenwick = queryC11Oracle(["fenwick", probeScroll.toString(), ...sampleHeightsArgs]).split(" ")
    if (
      BigInt(c11Fenwick[0] ?? "-1") !== sampleFenwick.prefix(sampleCount, sampleCount) ||
      Number(c11Fenwick[1] ?? "-1") !== sampleFenwick.firstVisible(probeScroll, sampleCount)
    ) {
      this.c11ParityViolations += 1
    }

    this.stepFrame("stream_delta", true)
  }

  private layoutMetrics() {
    const composerLines = Math.max(1, Math.min(5, Math.ceil(Math.max(1, this.draft.length) / 32)))
    const compH = 44 + (composerLines - 1) * 22
    const baseBotPad = 34
    const activeBotPad = Math.max(baseBotPad, Number(this.keyboardInsetPx))
    const baseCompY = this.viewportH - baseBotPad - compH - 10
    const compY = this.viewportH - activeBotPad - compH - 10
    const txTop = 59 + 52 + 6
    const baseTxBot = Math.max(txTop + 60, baseCompY - 8)
    const baseTxH = BigInt(Math.max(60, Math.floor(baseTxBot - txTop)))
    const safeKb = this.keyboardInsetPx > 0n ? this.keyboardInsetPx : 0n
    const visTxH = baseTxH - safeKb > 1n ? baseTxH - safeKb : 1n
    return {
      baseTxH,
      visTxH,
      compY,
      compH
    }
  }

  private stepFrame(lastEvent: ZeratulScrollEvent, atBottomHint: boolean): void {
    this.frameSeq += 1
    this.nowMs += 16
    this.uiMode = normalizeMobileUiMode(this.uiMode)

    const n = this.turns.length
    const totalH = this.fenwick.prefix(n, n)
    const { baseTxH, visTxH, compY, compH } = this.layoutMetrics()
    const prevScrollTop = this.scrollTopPx

    this.scrollTopPx = zeratulComputeScrollTargetTop(
      this.isFollowingTail,
      prevScrollTop,
      baseTxH,
      this.keyboardInsetPx,
      totalH
    )

    // Cross-check C11 `cui3d_bridge_zeratul_scroll_follow_next` + `cui3d_bridge_zeratul_scroll_target_top`
    // with the dynamic `this.keyboardInsetPx` value (including non-zero 280n / 336n springs!)
    const c11Scroll = queryC11Oracle([
      "scroll",
      this.isFollowingTail ? "1" : "0",
      atBottomHint ? "1" : "0",
      String(scrollEventCode(lastEvent)),
      prevScrollTop.toString(),
      baseTxH.toString(),
      this.keyboardInsetPx.toString(),
      totalH.toString()
    ]).split(" ")
    const c11TargetTop = BigInt(c11Scroll[1] ?? "-1")
    if (c11TargetTop !== this.scrollTopPx) {
      this.c11ParityViolations += 1
    }

    if (this.isFollowingTail !== this.expectedFollowTail) {
      this.followIntentViolations += 1
    }

    const first1b = this.fenwick.firstVisible(this.scrollTopPx, n)
    const oracle1b = this.fenwick.linearFirstVisibleOracle(this.scrollTopPx, n)
    if (first1b !== oracle1b) {
      this.fenwickOracleMismatches += 1
    }

    let curY = this.fenwick.prefix(first1b - 1, n)
    const endY = this.scrollTopPx + visTxH + 64n
    let visRows = 0
    for (let idx0 = first1b - 1; idx0 < Math.min(n, first1b - 1 + 64) && curY < endY; idx0 += 1) {
      const item = this.turns[idx0]
      if (item === undefined) continue
      curY += computeZeratulTurnHeightPx(item)
      visRows += 1
    }

    const hasAirlock = !this.zealotGymOpen
    const settled = !this.isStreaming && !this.voiceOpen && !this.zealotGymOpen
    const instCount = 3 + visRows + (this.voiceOpen ? 17 : 0) + (this.zealotGymOpen ? 1 : 0)

    const rawHdr = encodeZeratulSlabHeader({
      viewportW: this.viewportW,
      viewportH: this.viewportH,
      composerY: compY,
      composerH: compH,
      instanceCount: instCount,
      glyphCount: visRows * 2,
      a11yCount: 5 + visRows,
      hasInputAirlock: hasAirlock,
      isStatic: settled,
      frameSeq: this.frameSeq
    })
    if (!verifyGpuDrawSlabHeader(rawHdr)) {
      this.slabHeaderViolations += 1
    }
    if (this.frameSeq <= 4) {
      const c11SlabOk = queryC11Oracle(["slab", Buffer.from(rawHdr).toString("hex")])
      if (c11SlabOk !== "1") {
        this.c11ParityViolations += 1
      }
    }

    if (this.zealotGymOpen && hasAirlock) {
      this.airlockGateViolations += 1
    }
    if (!this.zealotGymOpen && !hasAirlock) {
      this.airlockGateViolations += 1
    }

    this.lastVisibleInstances = instCount
    this.lastHasInputAirlock = hasAirlock
  }

  act(act: Act): Promise<Reply> {
    const self = this
    return this.scheduler.run(
      Effect.gen(function* () {
        let lastScrollEvent: ZeratulScrollEvent = "stream_delta"
        let lastAtBottom = false

        switch (act.tag) {
          case "streamAssistantDelta": {
            self.isStreaming = true
            const last = self.turns[self.turns.length - 1]
            if (last !== undefined && last.kind === "assistant") {
              last.baseHeightPx = Math.min(320, last.baseHeightPx + act.growPx)
              self.fenwick.setHeight(
                self.turns.length,
                computeZeratulTurnHeightPx(last),
                self.turns.length
              )
            } else {
              const t: ZeratulWorkbenchTurn = {
                turnId: self.nextTurnId++,
                kind: "assistant",
                expanded: false,
                burstCount: 0,
                baseHeightPx: 56 + act.growPx,
                approvalState: "allowed"
              }
              self.turns.push(t)
              self.fenwick.setHeight(
                self.turns.length,
                computeZeratulTurnHeightPx(t),
                self.turns.length
              )
            }
            self.isFollowingTail = zeratulScrollFollowNext(
              self.isFollowingTail,
              false,
              "stream_delta"
            )
            self.expectedFollowTail = zeratulScrollFollowNext(
              self.expectedFollowTail,
              false,
              "stream_delta"
            )
            break
          }
          case "pushToolCall": {
            const last = self.turns[self.turns.length - 1]
            if (
              last !== undefined &&
              last.kind === "toolBurst" &&
              isZeratulExploratoryTool(act.tool)
            ) {
              last.burstCount += 1
              self.fenwick.setHeight(
                self.turns.length,
                computeZeratulTurnHeightPx(last),
                self.turns.length
              )
            } else if (isZeratulExploratoryTool(act.tool)) {
              const t: ZeratulWorkbenchTurn = {
                turnId: self.nextTurnId++,
                kind: "toolBurst",
                expanded: false,
                burstCount: 1,
                baseHeightPx: 44,
                approvalState: "allowed"
              }
              self.turns.push(t)
              self.fenwick.setHeight(
                self.turns.length,
                computeZeratulTurnHeightPx(t),
                self.turns.length
              )
            } else {
              const t: ZeratulWorkbenchTurn = {
                turnId: self.nextTurnId++,
                kind: "diffCard",
                expanded: false,
                burstCount: 0,
                baseHeightPx: 88,
                approvalState: "allowed"
              }
              self.turns.push(t)
              self.fenwick.setHeight(
                self.turns.length,
                computeZeratulTurnHeightPx(t),
                self.turns.length
              )
            }
            break
          }
          case "toggleBurstExpand": {
            for (
              let i = self.turns.length - 1;
              i >= Math.max(0, self.turns.length - 12);
              i -= 1
            ) {
              const row = self.turns[i]
              if (row !== undefined && row.kind === "toolBurst") {
                row.expanded = !row.expanded
                const nextH = computeZeratulTurnHeightPx(row)
                const c11H = BigInt(
                  queryC11Oracle([
                    "turn_h",
                    String(turnKindCode(row.kind)),
                    row.expanded ? "1" : "0",
                    String(row.burstCount),
                    String(approvalStateCode(row.approvalState)),
                    String(row.baseHeightPx)
                  ])
                )
                if (c11H !== nextH) {
                  self.c11ParityViolations += 1
                }
                self.fenwick.setHeight(i + 1, nextH, self.turns.length)
                break
              }
            }
            break
          }
          case "keyboardSpring": {
            lastScrollEvent = "keyboard_spring"
            const prevVisH = self.layoutMetrics().visTxH
            self.keyboardInsetPx = BigInt(Math.max(0, act.insetPt))
            if (self.keyboardInsetPx > 0n) {
              self.sawNonZeroKeyboardInset = true
            }
            const newVisH = self.layoutMetrics().visTxH
            const totalH = self.fenwick.prefix(self.turns.length, self.turns.length)
            const transientMaxScroll = totalH > newVisH ? totalH - newVisH : 0n
            const transientAtBottom = self.scrollTopPx >= transientMaxScroll
            lastAtBottom = transientAtBottom

            self.expectedFollowTail = zeratulScrollFollowNext(
              self.expectedFollowTail,
              transientAtBottom,
              "keyboard_spring"
            )
            if (self.plantBug && newVisH < prevVisH) {
              // Harness-only planted bug: overwrite `isFollowingTail` from transient `atBottom`
              // BEFORE layout re-anchors scrollTopPx, detaching tail follow when keyboard opens!
              self.isFollowingTail = transientAtBottom
            } else {
              self.isFollowingTail = zeratulScrollFollowNext(
                self.isFollowingTail,
                transientAtBottom,
                "keyboard_spring"
              )
            }
            break
          }
          case "userScrollUp": {
            lastScrollEvent = "user_scroll_up"
            lastAtBottom = false
            const sub = BigInt(Math.max(24, act.deltaPx))
            self.scrollTopPx = self.scrollTopPx > sub ? self.scrollTopPx - sub : 0n
            self.isFollowingTail = zeratulScrollFollowNext(
              self.isFollowingTail,
              false,
              "user_scroll_up"
            )
            self.expectedFollowTail = zeratulScrollFollowNext(
              self.expectedFollowTail,
              false,
              "user_scroll_up"
            )
            break
          }
          case "jumpToLatest": {
            lastScrollEvent = "user_scroll_to_bottom"
            lastAtBottom = true
            self.isFollowingTail = zeratulScrollFollowNext(
              self.isFollowingTail,
              true,
              "user_scroll_to_bottom"
            )
            self.expectedFollowTail = zeratulScrollFollowNext(
              self.expectedFollowTail,
              true,
              "user_scroll_to_bottom"
            )
            break
          }
          case "enqueueApproval": {
            if (self.activeApproval === null || self.activeApproval.state !== "pending") {
              const id = self.nextApprovalId++
              self.activeApproval = {
                approvalId: id,
                state: "pending",
                winnerEpoch: 0,
                settlementCount: 0
              }
              const t: ZeratulWorkbenchTurn = {
                turnId: self.nextTurnId++,
                kind: "approvalCard",
                expanded: false,
                burstCount: 0,
                baseHeightPx: 116,
                approvalState: "pending"
              }
              self.turns.push(t)
              self.fenwick.setHeight(
                self.turns.length,
                computeZeratulTurnHeightPx(t),
                self.turns.length
              )
            }
            break
          }
          case "raceApprovalSettlement": {
            const slot = self.activeApproval
            if (slot !== null && slot.state === "pending") {
              const settleOne = (decision: "allowed" | "denied", epoch: number) =>
                Effect.gen(function* () {
                  yield* Effect.yieldNow
                  return settleZeratulApprovalSlot(slot, slot.approvalId, decision, epoch)
                })

              const [wonAllow, wonDeny] = yield* Effect.all(
                [settleOne("allowed", 101), settleOne("denied", 102)],
                { concurrency: "unbounded" }
              )
              const winCount = (wonAllow ? 1 : 0) + (wonDeny ? 1 : 0)
              if (winCount !== 1 || slot.settlementCount !== 1) {
                self.approvalDoubleSettleViolations += 1
              }
              const last = self.turns[self.turns.length - 1]
              if (last !== undefined && last.kind === "approvalCard") {
                last.approvalState = slot.state
                self.fenwick.setHeight(
                  self.turns.length,
                  computeZeratulTurnHeightPx(last),
                  self.turns.length
                )
              }
            }
            break
          }
          case "dictateAtRange": {
            const prev = self.draft
            const start = Math.floor(prev.length / 2)
            const end = Math.min(prev.length, start + 3)

            self.textarea.target.value = prev
            self.textarea.target.selectionStart = start
            self.textarea.target.selectionEnd = end
            const prevSetRangeCalls = self.textarea.getSetRangeCalls()

            // Exercise the REAL shipped `insertDictatedTextAtSelection` in `voiceDictationController.ts`
            const record = insertDictatedTextAtSelection({
              text: act.text,
              textarea: self.textarea.target,
              savedSelectionStart: start,
              savedSelectionEnd: end,
              nowMs: self.nowMs
            })
            if (!record) {
              self.mobileShippedContractViolations += 1
              break
            }
            if (
              self.textarea.getSetRangeCalls() <= prevSetRangeCalls ||
              self.textarea.target.value !== record.afterValue ||
              record.expiresAtMs !== self.nowMs + VOICE_UNDO_TTL_MS
            ) {
              self.mobileShippedContractViolations += 1
            }

            // Cross-check `@openagentsinc/coalesce` `applyZeratulDictationRange` AND C11 `cui3d_bridge_zeratul_apply_dictation_range`
            const applied = applyZeratulDictationRange({
              draft: prev,
              rangeStart: start,
              rangeEnd: end,
              insertText: record.insertedText,
              nowMs: self.nowMs
            })
            if (!applied || applied.nextDraft !== record.afterValue) {
              self.dictationUndoViolations += 1
            } else {
              const c11Dict = queryC11Oracle([
                "dictate",
                toHexUtf8(prev),
                String(start),
                String(end),
                toHexUtf8(record.insertedText),
                String(self.nowMs),
                String(self.nowMs + 16)
              ]).split(" ")
              const c11NextDraft = fromHexUtf8(c11Dict[0] ?? "")
              const c11Cursor = Number(c11Dict[1] ?? "-1")
              const c11Expires = Number(c11Dict[2] ?? "-1")
              const c11UndoneDraft = fromHexUtf8(c11Dict[3] ?? "")
              if (
                c11NextDraft !== record.afterValue ||
                c11Cursor !== record.insertEnd ||
                c11Expires !== record.expiresAtMs ||
                c11UndoneDraft !== prev
              ) {
                self.c11ParityViolations += 1
              }
              self.draft = record.afterValue
              self.undo = applied.undo
              self.voiceUndoRecord = record
            }
            break
          }
          case "tapDictationUndo": {
            if (self.undo.active && self.nowMs <= self.undo.expiresMs && self.voiceUndoRecord) {
              const expected = self.undo.previousDraft
              // Exercise REAL shipped `restoreUndoInsertionRecord` in `voiceDictationController.ts`
              const restored = restoreUndoInsertionRecord(
                self.voiceUndoRecord,
                self.textarea.target
              )
              const modelUndone = undoZeratulDictation(self.draft, self.undo, self.nowMs)
              if (
                restored.restoredValue !== expected ||
                modelUndone !== expected ||
                self.textarea.target.value !== expected ||
                restored.selectionStart !== self.voiceUndoRecord.prevSelectionStart ||
                restored.selectionEnd !== self.voiceUndoRecord.prevSelectionEnd
              ) {
                self.dictationUndoViolations += 1
              }
              self.draft = restored.restoredValue
              self.voiceUndoRecord = null
            }
            break
          }
          case "toggleZealotGymSheet": {
            self.zealotGymOpen = act.open
            break
          }
          case "feedVoicePcm": {
            self.voiceOpen = act.active
            if (!act.active) {
              self.isStreaming = false
            }
            break
          }
        }

        self.stepFrame(lastScrollEvent, lastAtBottom)
        void self.sawNonZeroKeyboardInset
        return {
          tag: "ok",
          turnCount: self.turns.length,
          frameSeq: self.frameSeq,
          isFollowingTail: self.isFollowingTail
        } satisfies Reply
      })
    )
  }

  observe(): ZeratulWorkbenchSnapshot {
    return {
      uiMode: this.uiMode,
      permissionMode: this.permissionMode,
      permissionWire: this.permissionWire,
      turnCount: this.turns.length,
      visibleInstanceCount: this.lastVisibleInstances,
      keyboardInsetPx: Number(this.keyboardInsetPx),
      isFollowingTail: this.isFollowingTail,
      expectedFollowTail: this.expectedFollowTail,
      followIntentViolations: this.followIntentViolations,
      fenwickOracleMismatches: this.fenwickOracleMismatches,
      approvalDoubleSettleViolations: this.approvalDoubleSettleViolations,
      airlockGateViolations: this.airlockGateViolations,
      dictationUndoViolations: this.dictationUndoViolations,
      slabHeaderViolations: this.slabHeaderViolations,
      mobileShippedContractViolations: this.mobileShippedContractViolations,
      c11ParityViolations: this.c11ParityViolations,
      zealotGymOpen: this.zealotGymOpen,
      hasInputAirlock: this.lastHasInputAirlock
    }
  }
}

const workbenchHost = host<ZeratulWorkbenchTearHarness, Act, Reply, ZeratulWorkbenchSnapshot>({
  scheduler: (h) => h.scheduler,
  open: (ctx) => new ZeratulWorkbenchTearHarness(ctx.bug === "detach-tail-follow-on-keyboard-spring"),
  act: (h, a) => h.act(a),
  observe: (h) => h.observe()
})

interface ModelState {
  steps: number
}

export default test<Act, ModelState, { wb: typeof workbenchHost }>({
  id: "zeratul-pure-gpu-workbench",
  description:
    "Stateful Effect 4 MBT verification of 1,000-turn Fenwick VList scrollback, dynamic keyboardInsetPx spring tail-follow separation, tool-burst collapse, SingleWinnerApprovalBroker, shipped zeratulMode + voiceDictationController Undo, and C11 coalesce-ui3d-bridge parity",
  bug: "detach-tail-follow-on-keyboard-spring",
  maxSteps: 16,
  concurrency: 2,
  hosts: { wb: workbenchHost },
  state: () => ({ steps: 0 }),
  choices(w): Choice<Act>[] {
    const snap = w.snapshots.wb
    const out: Choice<Act>[] = [
      choice({ tag: "streamAssistantDelta", growPx: 36 }, 4),
      choice({ tag: "pushToolCall", tool: "Read" }, 3),
      choice({ tag: "pushToolCall", tool: "Grep" }, 3),
      choice({ tag: "pushToolCall", tool: "Bash" }, 3),
      choice({ tag: "pushToolCall", tool: "Edit" }, 2),
      choice({ tag: "toggleBurstExpand", offsetFromEnd: 1 }, 3),
      choice({ tag: "keyboardSpring", insetPt: 336 }, 4),
      choice({ tag: "keyboardSpring", insetPt: 280 }, 3),
      choice({ tag: "keyboardSpring", insetPt: 0 }, 3),
      choice({ tag: "userScrollUp", deltaPx: 240 }, 2),
      choice({ tag: "jumpToLatest" }, 3),
      choice({ tag: "enqueueApproval" }, 3),
      choice({ tag: "raceApprovalSettlement" }, 4),
      choice({ tag: "dictateAtRange", text: "refactor gpu.coax " }, 3),
      choice({ tag: "tapDictationUndo" }, 3),
      choice({ tag: "toggleZealotGymSheet", open: !(snap?.zealotGymOpen ?? false) }, 2),
      choice({ tag: "feedVoicePcm", rmsQ15: 18_400, active: true }, 2),
      choice({ tag: "feedVoicePcm", rmsQ15: 0, active: false }, 2)
    ]
    return out
  },
  act(w, a) {
    w.state.steps += 1
    w.hosts.wb.send(a)
  },
  check(w) {
    assert(THEME_GPU_GLOBALS_STRIDE_BYTES === 192, "abi-ThemeGpuGlobals-192B")
    assert(UI3D_INSTANCE_STRIDE_BYTES === 96, "abi-Ui3dInstance-96B")
    assert(GLYPH_QUAD_INSTANCE_STRIDE_BYTES === 64, "abi-GlyphQuadInstance-64B")
    assert(INPUT_AIRLOCK_RECT_BYTES === 32, "abi-InputAirlockRect-32B")
    assert(A11Y_NODE_RECT_BYTES === 48, "abi-A11yNodeRect-48B")
    assert(GPU_DRAW_SLAB_HEADER_BYTES === 64, "abi-GpuDrawSlabHeader-64B")

    const snap = w.snapshots.wb
    expect(snap.uiMode, "legacy-full-coerced-to-zeratul").toEqual("zeratul")
    expect(snap.permissionMode, "default-permission-allow-all-preserved").toEqual("allow-all")
    expect(snap.permissionWire, "default-permission-wire-bypassPermissions-preserved").toEqual(
      "bypassPermissions"
    )
    assert(snap.keyboardInsetPx >= 0, "dynamic-keyboard-inset-non-negative")
    assert(snap.turnCount >= 1000, "1000-turn-virtualized-scrollback")
    assert(snap.visibleInstanceCount <= 88, "virtualized-visible-slab-bounded")
    expect(snap.followIntentViolations, "keyboard-spring-never-detaches-tail-follow").toEqual(0)
    expect(snap.fenwickOracleMismatches, "fenwick-first-visible-matches-linear-oracle").toEqual(0)
    expect(snap.approvalDoubleSettleViolations, "single-winner-approval-exclusivity").toEqual(0)
    expect(snap.airlockGateViolations, "composer-airlock-hidden-when-gym-sheet-open").toEqual(0)
    expect(snap.dictationUndoViolations, "dictation-range-splice-and-1tap-undo").toEqual(0)
    expect(snap.slabHeaderViolations, "slab-header-magic-and-bounds").toEqual(0)
    expect(
      snap.mobileShippedContractViolations,
      "shipped-zeratulMode-and-voiceDictationController-contracts"
    ).toEqual(0)
    expect(snap.c11ParityViolations, "c11-coalesce-ui3d-bridge-parity").toEqual(0)
  }
})
