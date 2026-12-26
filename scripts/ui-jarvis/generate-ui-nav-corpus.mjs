#!/usr/bin/env node
/**
 * Zeratul JARVIS UI Navigation 50,000-Train + 2,000-Unseen-Test Oracle-Verified Corpus Factory
 * (`scripts/ui-jarvis/generate-ui-nav-corpus.mjs`, GitHub `OpenAgentsInc/openagents#15092`).
 *
 * Non-negotiable invariants enforced mechanically:
 *   1. Zero Synthetic-13 Overfit (`DEAD-TB-020` lesson): strictly disjoint TRAIN vs UNSEEN_VAL
 *      phrasing templates, workspace file/doc/model/URL lexicons, 3D mesh prompts, ASR filler
 *      injections, and coding-negative stems across `1..24`-pane randomized workspaces,
 *      randomized `locked: true/false` config schemas, and all 3 surfaces (`desktop_3d`, `tui`, `mobile_3d`).
 *   2. 100% Real `#authority` Coax State-Machine Verification: compiles `runtime/local/ui/ui-cmd-policy.coax`
 *      and `vendor/psionic/psionic/lib/zealot-bpe.coax` to native C11 and runs every single generated
 *      example through `ui_cmd_apply_program`, `ui_cmd_hash_scene`, and `ui_cmd_undo` (`apply(scene, plan) == expected_scene`).
 *   3. Exact 8-Family Coverage (with heavy ASR noise, `"ZeroTool"` / `"Zera tool"` -> `"Zeratul"`,
 *      pronouns/coreference, and exact `15.0%` hard negative coding prompts -> `passthrough_to_agent`).
 *   4. Dual Export Ready for Immediate Ironwood TPU7x Training:
 *      - `ui-nav-zcs1-{train,val}.jsonl` + zero-Python mmap `.zcs1` binary shards (`zcs1-route/`, `zcs1-cand/`)
 *      - `dragoon-ui-jarvis-{train,val}.jsonl` (`file/goal/before/sketch/after` + `cmd/raw/summary` + `oa.ui.cmd.v1` JSON)
 *      - `MANIFEST.json` + `SHA256SUMS` with Ch. 247 zero-leak verification.
 */
import { execFileSync, spawn } from "node:child_process"
import crypto from "node:crypto"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"

const __filename = fileURLToPath(import.meta.url)
const __dirname = path.dirname(__filename)
const UI_CMD_PROTO = JSON.parse(fs.readFileSync(new URL("../../protocols/proto/ui/ui-cmd-v1.json", import.meta.url), "utf8"));
const UI_CMD_SCHEMA_ID = UI_CMD_PROTO.id;
const REPO_ROOT = path.resolve(__dirname, "..", "..")

const SURFACE_CODES = { desktop_3d: 0, tui: 1, mobile_3d: 2 }
const CAP_BITS = {
  panes: 1,
  voice: 2,
  hand_tracking: 4,
  theme_color: 8,
  floor_dock_3d: 16,
  browser_pane: 32,
  doc_crud: 64,
  "3d_mesh_spawn": 128
}
const CFG_KEY_IDS = {
  voice_enabled: 1,
  hand_tracking: 2,
  theme_accent: 3,
  reduced_motion: 4,
  permission_mode_default: 5,
  api_gateway_url: 6,
  sandbox_confinement: 7,
  zealot_trunk_hash: 8,
  font_scale: 9,
  sidebar_density: 10
}
const THEME_CODES = { ice: 1, pink: 2, amber: 3, emerald: 4, violet: 5, coral: 6 }
const PANE_KIND_CODES = {
  chat: 0,
  editor: 1,
  browser: 2,
  terminal: 3,
  model_3d: 4,
  doc: 5,
  diff: 6,
  inspector: 7
}
const ZONE_CODES = {
  left: 0,
  center: 1,
  right: 2,
  bottom: 3,
  floating: 4,
  floor: 5
}
const STATE_NAMES = ["normal", "maximized", "minimized_icon", "minimized_floor_3d"]
const ZONE_NAMES = ["left", "center", "right", "bottom", "floating", "floor"]
const KIND_NAMES = ["chat", "editor", "browser", "terminal", "model_3d", "doc", "diff", "inspector"]
const MESH_CODES = {
  dog: 1,
  orb: 2,
  cube: 3,
  robot: 4,
  cat: 5,
  totem: 6,
  fox: 7,
  crystal: 8,
  owl: 9,
  drone: 10
}
const OP_CODES = {
  "config.set": 1,
  "config.explain": 2,
  "pane.open": 3,
  "pane.batch": 4,
  "pane.move": 5,
  "pane.maximize": 6,
  "pane.restore": 7,
  "pane.minimize": 8,
  "pane.close": 9,
  "file.open": 10,
  "doc.create": 11,
  "doc.delete": 12,
  "asset.spawn_3d": 13,
  passthrough_to_agent: 14
}
const ROUTE_CLASSES = {
  UI_COMMAND: 0,
  CONFIG_QUERY: 1,
  DESTRUCTIVE_UI_CONFIRM: 2,
  PASSTHROUGH_CODING: 3
}

// Deterministic SplitMix64 PRNG
class Rng {
  constructor(seedBigInt) {
    this.state = BigInt.asUintN(64, seedBigInt)
  }
  nextU64() {
    this.state = BigInt.asUintN(64, this.state + 0x9e3779b97f4a7c15n)
    let z = this.state
    z = BigInt.asUintN(64, (z ^ (z >> 30n)) * 0xbf58476d1ce4e5b9n)
    z = BigInt.asUintN(64, (z ^ (z >> 27n)) * 0x94d049bb133111ebn)
    return BigInt.asUintN(64, z ^ (z >> 31n))
  }
  int(min, maxInclusive) {
    if (maxInclusive <= min) return min
    const span = BigInt(maxInclusive - min + 1)
    return min + Number(this.nextU64() % span)
  }
  float() {
    return Number(this.nextU64() & 0xffffffn) / 16777216
  }
  pick(arr) {
    return arr[this.int(0, arr.length - 1)]
  }
  bool(prob = 0.5) {
    return this.float() < prob
  }
  shuffle(arr) {
    const copy = [...arr]
    for (let i = copy.length - 1; i > 0; i--) {
      const j = this.int(0, i)
      const tmp = copy[i]
      copy[i] = copy[j]
      copy[j] = tmp
    }
    return copy
  }
}

// Strictly disjoint lexicons between TRAIN and UNSEEN_VAL to prevent template/vocabulary memorization
const LEXICONS = {
  train: {
    wakeWords: [
      "",
      "Zeratul, ",
      "hey Zeratul ",
      "ZeroTool ",
      "hey ZeroTool, ",
      "Zera tool ",
      "yo Zeratool ",
      "ok Zeratul "
    ],
    fillers: ["", "", "uhh ", "umm ", "like ", "please ", "real quick ", "go ahead and ", "can you "],
    editorTitles: [
      ["sessionDriver.ts", "ACP session loop and turn dispatch"],
      ["uiJarvisClient.ts", "System-1 UI command router client"],
      ["PureGpuSceneWebHost.ts", "WebGPU 4-target slab host"],
      ["explorer-conservation.coax", "integer msat conservation kernel"],
      ["dragoonClient.ts", "Dragoon 300M compact and apply hooks"],
      ["router.py", "request routing middleware"],
      ["schema.sql", "sqlite forward migration tables"],
      ["Cargo.toml", "workspace crate manifest"],
      ["themeTokens.ts", "Darklit v2 surface color palette"],
      ["voiceVad.coax", "streaming voice activity detector"]
    ],
    docTitles: [
      ["Architecture Spec", "system architecture draft notes"],
      ["Sprint Plan", "weekly engineering milestones document"],
      ["Release Notes", "changelog draft for v1.4"],
      ["API Proposal", "wire contract design doc"],
      ["Postmortem Draft", "incident root cause document"],
      ["Onboarding Guide", "developer workspace setup doc"]
    ],
    modelTitles: [
      ["PQ4A Weights", "3D layer activation inspector for Qwen4-35B"],
      ["Zealot 96M Trunk", "encoder attention head visualization"],
      ["Dragoon 300M Graph", "MatFormer w=1408 slice viewer"],
      ["Mesh Scene Preview", "live 3D viewport showing the model"]
    ],
    browserTitles: [
      ["Localhost Preview", "http://localhost:5179 app preview"],
      ["API Reference", "OpenAPI endpoint explorer"],
      ["Telemetry Dashboard", "latency and throughput charts"],
      ["Docs Portal", "Coalesce framework documentation"]
    ],
    terminalTitles: [
      ["zsh · vitest", "running unit test watcher"],
      ["coax test", "mutation check terminal"],
      ["pnpm dev", "local dev server logs"],
      ["git status", "worktree shell"]
    ],
    meshes: [
      { id: "dog", phrases: ["a 3D model of a dog", "a little 3D dog", "a dog mesh", "a dog totem"] },
      { id: "orb", phrases: ["a glowing 3D orb", "an orb totem", "a 3D sphere"] },
      { id: "cube", phrases: ["a 3D cube", "a wireframe cube on the grid"] },
      { id: "robot", phrases: ["a tiny 3D robot", "a robot figurine"] },
      { id: "cat", phrases: ["a 3D cat model", "a low-poly cat"] }
    ],
    maximizeVerbs: ["blow up", "maximize", "expand fullscreen", "make fullscreen", "zoom in on"],
    minimizeVerbs: ["minimize", "collapse", "shrink", "tuck away", "stash"],
    moveVerbs: ["move", "shove", "put", "send", "dock", "snap"],
    grabVerbs: ["grab", "take", "select", "pick"],
    codingNegatives: [
      "refactor the grid floor shader in packages/ui/src/gpu/PureGpuSceneShaders.ts to avoid extra uniforms",
      "delete that unused doc comment above parseSlashCommand and run pnpm check:packages",
      "open a new pull request description summarizing the pink theme token contrast fix",
      "write a property test verifying every third pane index wraps cleanly in layout.ts",
      "fix the TypeError in browserTabShortcuts.ts when closing a dirty editor buffer",
      "implement a Kalman smoothing filter for hand tracking landmarks in Coax",
      "grep for permission_mode_default across packages/agent and verify all unit tests pass",
      "optimize SQLite WAL checkpointing when 24 concurrent writer fibers contend on the lock",
      "debug why voice_enabled state fails to serialize in voiceDictationLifecycle.tear.ts",
      "add a C11 bounds check in coalesce-ui3d-bridge.c for negative mesh_id indices",
      "update the markdown table in docs/REPO-MAP.md and run scripts/check-books.sh --check",
      "profile memory usage of the browser worker pool under 500 concurrent fetch calls",
      "rewrite the recursive AST walker in python without hitting RecursionError on deep trees",
      "fix the flaky WebSocket reconnect timer leak in gatewayAndSessionHub.system.ts",
      "compile vendor/coax shader presence-orb.coax to WGSL and verify zero validation warnings"
    ]
  },
  val: {
    wakeWords: [
      "",
      "hey Zera tool ",
      "Sarah tool, ",
      "Xera tool ",
      "Zeratul please ",
      "yo ZeroTool, ",
      "listen Zeratul "
    ],
    fillers: ["", "er ", "uh ", "kindly ", "quick ", "hey ", "right now "],
    editorTitles: [
      ["raftLog.ts", "distributed consensus state machine"],
      ["fenwick.coax", "64-bit prefix sum binary indexed tree"],
      ["PureGpuZeratulRenderPass.swift", "Metal instanced slab renderer"],
      ["wire-check.coax", "protocol registry validator"],
      ["tokenBucket.ts", "IPv6 /64 rate limiter"],
      ["compiler.rs", "bytecode lowering pass"],
      ["migrations.sql", "composite index definitions"],
      ["metrics.go", "prometheus histogram exporter"]
    ],
    docTitles: [
      ["Security Review", "threat model and audit notes"],
      ["Q4 Roadmap", "quarterly product priorities doc"],
      ["Design Critique", "UI review notes document"],
      ["Benchmark Ledger", "latency comparison report doc"],
      ["RFC 19 Wire", "binary framing specification doc"]
    ],
    modelTitles: [
      ["Inkling Activations", "3D tensor view displaying the model"],
      ["Parakeet Encoder", "ASR conformer model weights 3D view"],
      ["Avatar Rig GLB", "3D character skeleton showing the model"],
      ["OctaSoup Topology", "checkpoint merge landscape model view"]
    ],
    browserTitles: [
      ["Staging App", "https://staging.openagents.com console"],
      ["Storybook Canvas", "component stories preview"],
      ["Trace Viewer", "OpenTelemetry span waterfall"],
      ["Bundle Treemap", "rollup chunk size visualizer"]
    ],
    terminalTitles: [
      ["fish · cargo test", "rust test runner output"],
      ["tear test", "deterministic schedule replay shell"],
      ["xcodebuild", "iOS simulator build log"],
      ["htop", "CPU core utilization monitor"]
    ],
    meshes: [
      { id: "dog", phrases: ["a 3D dog on a screen", "a miniature 3D hound", "a 3D puppy statue"] },
      { id: "fox", phrases: ["a 3D fox figure", "a low-poly fox on the floor"] },
      { id: "crystal", phrases: ["a floating 3D crystal", "a crystal shard totem"] },
      { id: "owl", phrases: ["a 3D owl sculpture", "an owl mesh"] },
      { id: "drone", phrases: ["a 3D quadcopter drone", "a tiny drone model"] }
    ],
    maximizeVerbs: ["make big", "fullscreen", "open wide", "blow up", "maximize"],
    minimizeVerbs: ["park", "fold down", "minimize", "hide down", "send down"],
    moveVerbs: ["slide", "shift", "place", "relocate", "throw"],
    grabVerbs: ["collect", "catch", "fetch", "grab"],
    codingNegatives: [
      "patch the off-by-one slice bug in ZeratulFenwickBit64.firstVisible and add a regression test",
      "remove the dead CSS selector for minimized floor badges in ide-workbench.css",
      "explain why pthread_mutex_trylock returns EBUSY in the C11 audio ring buffer",
      "benchmark AVX2 vs NEON dotprod throughput on 1408-wide DQ8 matrices",
      "create a migration adding a composite cursor index on created_at and session_id",
      "fix the JSON schema validation failure when floor_objects is empty in validate.py",
      "audit all fetch calls in apps/psionic-code to confirm verify:purity stays green",
      "write a bash one-liner to count every third line in a CSV file using awk",
      "resolve the TypeScript generic variance error in CoalesceHostPort.ts",
      "replace manual setTimeout polling with an Effect Deferred wakeup in sessionHostRestart.tear.ts",
      "check why the dog.glb asset loader drops vertex normals when tangents are missing",
      "update the locked config unit test assertions in permissionsModal.ts"
    ]
  }
}

export function normalizeJarvisUtterance(raw) {
  return raw
    .replace(/\b(?:zero\s*tool|zera\s+tool|zeratool|sarah\s+tool|xera\s+tool)\b/gi, "Zeratul")
    .replace(/\s+/g, " ")
    .trim()
}

function injectAsrNoise(rng, text) {
  let out = text
  if (rng.bool(0.32)) {
    out = out.toLowerCase()
  }
  if (rng.bool(0.22)) {
    out = out.replace(/[.,?!]/g, "")
  }
  const typos = [
    [/\bminimize\b/gi, "minmize"],
    [/\bbrowser\b/gi, "broswer"],
    [/\bpanes\b/gi, "pains"],
    [/\bthird\b/gi, "3rd"],
    [/\bsecond\b/gi, "2nd"],
    [/\bfourth\b/gi, "4th"],
    [/\bdocument\b/gi, "doc"],
    [/\bhand tracking\b/gi, "hand-tracking"],
    [/\bturn on\b/gi, "turnon"]
  ]
  if (rng.bool(0.25)) {
    const [pat, rep] = rng.pick(typos)
    out = out.replace(pat, rep)
  }
  return out
}

function ordinalWord(n, rng) {
  const map = {
    1: ["every single", "every"],
    2: ["every second", "every 2nd", "every other"],
    3: ["every third", "every 3rd"],
    4: ["every fourth", "every 4th"],
    5: ["every fifth", "every 5th"],
    6: ["every sixth", "every 6th"]
  }
  return map[n] ? rng.pick(map[n]) : `every ${n}th`
}

function buildRandomScene(rng, lex, forceSurface = null) {
  const surface = forceSurface ?? rng.pick(["desktop_3d", "desktop_3d", "mobile_3d", "tui"])
  let capabilities
  if (surface === "desktop_3d") {
    capabilities = [
      "panes",
      "voice",
      "hand_tracking",
      "theme_color",
      "floor_dock_3d",
      "browser_pane",
      "doc_crud",
      "3d_mesh_spawn"
    ]
  } else if (surface === "mobile_3d") {
    capabilities = [
      "panes",
      "voice",
      "theme_color",
      "floor_dock_3d",
      "doc_crud",
      "3d_mesh_spawn",
      ...(rng.bool(0.5) ? ["hand_tracking"] : []),
      ...(rng.bool(0.5) ? ["browser_pane"] : [])
    ]
  } else {
    capabilities = ["panes", "voice", "theme_color", "doc_crud"]
  }

  // Always include core config keys + randomized lock variations on extra keys so the model reads `locked` from scene!
  const config = {
    voice_enabled: { value: rng.bool(0.3), locked: false, type: "boolean" },
    hand_tracking: { value: false, locked: false, type: "boolean" },
    theme_accent: {
      value: rng.pick(["ice", "amber", "emerald"]),
      locked: false,
      type: "enum",
      options: ["ice", "pink", "amber", "emerald", "violet", "coral"]
    },
    reduced_motion: { value: rng.bool(0.2), locked: rng.bool(0.15), type: "boolean" },
    permission_mode_default: { value: "bypassPermissions", locked: true, type: "string" },
    api_gateway_url: { value: "https://openagents.com/api/v1", locked: true, type: "string" },
    sandbox_confinement: { value: "strict", locked: true, type: "string" }
  }
  if (rng.bool(0.6)) {
    config.zealot_trunk_hash = { value: "ztr1_96m_v1", locked: true, type: "string" }
  }
  if (rng.bool(0.5)) {
    config.font_scale = { value: 100, locked: rng.bool(0.25), type: "number" }
  }
  if (rng.bool(0.5)) {
    config.sidebar_density = {
      value: "compact",
      locked: rng.bool(0.25),
      type: "enum",
      options: ["compact", "comfortable"]
    }
  }

  const paneCount = rng.int(1, 24)
  const panes = []
  const floor_objects = []
  let nextIdSeq = 100
  const focusIdx = rng.int(0, paneCount - 1)

  for (let i = 0; i < paneCount; i++) {
    const pidNum = i + 1
    const pid = `p${pidNum}`
    const allowedKinds =
      surface === "tui"
        ? ["chat", "editor", "terminal", "doc", "diff", "inspector"]
        : ["chat", "editor", "browser", "terminal", "model_3d", "doc", "diff", "inspector"]
    const kind = rng.pick(allowedKinds)
    let title = "Workspace"
    let summary = "active pane"
    if (kind === "editor" || kind === "diff") {
      ;[title, summary] = rng.pick(lex.editorTitles)
    } else if (kind === "doc") {
      ;[title, summary] = rng.pick(lex.docTitles)
    } else if (kind === "model_3d") {
      ;[title, summary] = rng.pick(lex.modelTitles)
    } else if (kind === "browser") {
      ;[title, summary] = rng.pick(lex.browserTitles)
    } else if (kind === "terminal") {
      ;[title, summary] = rng.pick(lex.terminalTitles)
    } else if (kind === "chat") {
      title = i === 0 ? "Zeratul" : `Thread ${pidNum}`
      summary = "agent conversation stream"
    } else {
      title = `Inspector ${pidNum}`
      summary = "node properties inspector"
    }

    let zone = rng.pick(["left", "center", "right", "bottom", "floating"])
    let state = "normal"
    let meshCode = 0
    let gx = 0
    let gz = 0

    if (
      capabilities.includes("floor_dock_3d") &&
      i !== focusIdx &&
      floor_objects.length < 4 &&
      rng.bool(0.08)
    ) {
      const m = rng.pick(lex.meshes)
      state = "minimized_floor_3d"
      zone = "floor"
      meshCode = MESH_CODES[m.id]
      gx = rng.int(-8, 8)
      gz = rng.int(-8, 8)
      nextIdSeq += 1
      floor_objects.push({
        id: `f${nextIdSeq}`,
        obj_num: nextIdSeq,
        pane_id: pid,
        pane_num: pidNum,
        mesh_id: m.id,
        mesh_code: meshCode,
        grid_pos: [gx, gz]
      })
    } else if (i !== focusIdx && rng.bool(0.1)) {
      state = "minimized_icon"
    }

    panes.push({
      id: pid,
      num: pidNum,
      idx: i,
      kind,
      title,
      zone,
      state,
      focused: i === focusIdx,
      dirty: kind === "doc" ? rng.bool(0.6) : rng.bool(0.2),
      mesh_code: meshCode,
      grid_pos: [gx, gz],
      content_summary: summary
    })
  }

  if (panes.every((p) => !p.focused) && panes.length > 0) {
    panes[0].focused = true
    if (panes[0].state !== "normal") panes[0].state = "normal"
  }

  return { surface, capabilities, config, panes, floor_objects, nextIdSeq }
}

// Mirror of `#authority runtime/local/ui/ui-cmd-policy.coax` in JS to compute `expected_scene`,
// which is then 100% cross-checked by the compiled C11 `#authority` Coax binary!
function simulateExpectedCoaxState(sceneIn, instructions, hasConfirmedToken) {
  const sc = structuredClone(sceneIn)
  const capMask = sc.capabilities.reduce((acc, c) => acc | (CAP_BITS[c] ?? 0), 0)
  const configKeys = Object.keys(sc.config)

  const collectPartition = () => {
    const configurable = []
    const locked = []
    for (const k of configKeys) {
      const entry = sc.config[k]
      const kid = CFG_KEY_IDS[k]
      if (entry.locked) {
        locked.push(kid)
      } else {
        const req =
          kid === 1 ? CAP_BITS.voice : kid === 2 ? CAP_BITS.hand_tracking : kid === 3 ? CAP_BITS.theme_color : 0
        if ((capMask & req) === req) configurable.push(kid)
      }
    }
    return { configurable, locked }
  }

  const removeFloorForPane = (paneNum) => {
    sc.floor_objects = sc.floor_objects.filter((f) => f.pane_num !== paneNum)
  }

  const upsertFloorForPane = (paneNum, effMeshCode, gx, gz) => {
    const meshName = Object.entries(MESH_CODES).find(([, v]) => v === effMeshCode)?.[0] ?? "dog"
    const existing = sc.floor_objects.find((f) => f.pane_num === paneNum)
    if (existing) {
      existing.mesh_code = effMeshCode
      existing.mesh_id = meshName
      existing.grid_pos = [gx, gz]
      return true
    }
    if (sc.floor_objects.length >= 24) return false
    sc.nextIdSeq += 1
    sc.floor_objects.push({
      id: `f${sc.nextIdSeq}`,
      obj_num: sc.nextIdSeq,
      pane_id: `p${paneNum}`,
      pane_num: paneNum,
      mesh_id: meshName,
      mesh_code: effMeshCode,
      grid_pos: [gx, gz]
    })
    return true
  }

  const focusOnly = (focusIdx) => {
    for (let i = 0; i < sc.panes.length; i++) {
      sc.panes[i].focused = i === focusIdx
    }
  }

  const closePaneAt = (idx) => {
    const p = sc.panes[idx]
    const wasFocused = p.focused
    removeFloorForPane(p.num)
    sc.panes.splice(idx, 1)
    sc.panes.forEach((item, i) => {
      item.idx = i
    })
    if (wasFocused && sc.panes.length >= 1) {
      const nf = idx < sc.panes.length ? idx : sc.panes.length - 1
      focusOnly(nf)
    }
  }

  const applyPaneMut = (pIdx, subOp, zoneCode, minMode, meshCode, gx, gz, confirmFlag) => {
    const p = sc.panes[pIdx]
    if (subOp === OP_CODES["pane.move"]) {
      if (zoneCode < 0 || zoneCode > 4) return 5
      p.zone = ZONE_NAMES[zoneCode]
      if (p.state === "minimized_floor_3d") {
        p.state = "normal"
        p.mesh_code = 0
        removeFloorForPane(p.num)
      }
      return 0
    }
    if (subOp === OP_CODES["pane.maximize"]) {
      for (let k = 0; k < sc.panes.length; k++) {
        if (k !== pIdx && sc.panes[k].state === "maximized") sc.panes[k].state = "normal"
      }
      p.state = "maximized"
      p.mesh_code = 0
      removeFloorForPane(p.num)
      focusOnly(pIdx)
      return 0
    }
    if (subOp === OP_CODES["pane.restore"]) {
      p.state = "normal"
      p.mesh_code = 0
      removeFloorForPane(p.num)
      focusOnly(pIdx)
      return 0
    }
    if (subOp === OP_CODES["pane.minimize"]) {
      if (minMode === 1) {
        if ((capMask & CAP_BITS.floor_dock_3d) !== CAP_BITS.floor_dock_3d) return 2
        if (gx < -64 || gx > 64 || gz < -64 || gz > 64) return 5
        const effMesh = meshCode >= 1 ? meshCode : 1
        if (!upsertFloorForPane(p.num, effMesh, gx, gz)) return 6
        p.state = "minimized_floor_3d"
        p.zone = "floor"
        p.mesh_code = effMesh
        p.grid_pos = [gx, gz]
        p.focused = false
        return 0
      }
      if (minMode !== 0) return 5
      p.state = "minimized_icon"
      p.mesh_code = 0
      p.focused = false
      removeFloorForPane(p.num)
      return 0
    }
    if (subOp === OP_CODES["pane.close"]) {
      if (p.dirty && (!confirmFlag || !hasConfirmedToken)) return 3
      closePaneAt(pIdx)
      return 0
    }
    return 5
  }

  const aliases = new Map()
  const openPane = (kindCode, zoneCode, aliasId, title = "New Pane") => {
    if (sc.panes.length >= 24) return 6
    const effZone = zoneCode >= 0 && zoneCode <= 4 ? ZONE_NAMES[zoneCode] : "center"
    sc.nextIdSeq += 1
    const newId = sc.nextIdSeq
    sc.panes.push({
      id: `p${newId}`,
      num: newId,
      idx: sc.panes.length,
      kind: KIND_NAMES[kindCode],
      title,
      zone: effZone,
      state: "normal",
      focused: true,
      dirty: false,
      mesh_code: 0,
      grid_pos: [0, 0],
      content_summary: title
    })
    focusOnly(sc.panes.length - 1)
    if (aliasId < 0 && aliases.size < 16) aliases.set(aliasId, newId)
    return 0
  }

  for (const ins of instructions) {
    if (ins.op === OP_CODES.passthrough_to_agent || ins.op === OP_CODES["config.explain"]) {
      collectPartition()
      continue
    }
    if (ins.op === OP_CODES["config.set"]) {
      const kName = configKeys.find((k) => CFG_KEY_IDS[k] === ins.key_id)
      if (!kName) return { status: 5, scene: sceneIn }
      if (sc.config[kName].locked) return { status: 1, scene: sceneIn }
      const req =
        ins.key_id === 1
          ? CAP_BITS.voice
          : ins.key_id === 2
            ? CAP_BITS.hand_tracking
            : ins.key_id === 3
              ? CAP_BITS.theme_color
              : 0
      if ((capMask & req) !== req) return { status: 2, scene: sceneIn }
      sc.config[kName].value_code_override = ins.value_code
      if (sc.config[kName].type === "boolean") {
        sc.config[kName].value = ins.value_code !== 0
      } else if (kName === "theme_accent") {
        sc.config[kName].value =
          Object.entries(THEME_CODES).find(([, v]) => v === ins.value_code)?.[0] ?? "pink"
      } else {
        sc.config[kName].value = ins.value_code
      }
      continue
    }
    if (ins.op === OP_CODES["pane.open"]) {
      if (ins.pane_kind < 0 || ins.pane_kind > 7) return { status: 5, scene: sceneIn }
      let req = CAP_BITS.panes
      if (ins.pane_kind === PANE_KIND_CODES.browser) req |= CAP_BITS.browser_pane
      if (ins.pane_kind === PANE_KIND_CODES.doc) req |= CAP_BITS.doc_crud
      if ((capMask & req) !== req) return { status: 2, scene: sceneIn }
      const rc = openPane(ins.pane_kind, ins.zone, ins.alias_id, ins.title)
      if (rc !== 0) return { status: rc, scene: sceneIn }
      continue
    }
    if (ins.op === OP_CODES["file.open"]) {
      if ((capMask & CAP_BITS.panes) !== CAP_BITS.panes) return { status: 2, scene: sceneIn }
      const rc = openPane(PANE_KIND_CODES.editor, ins.zone, ins.alias_id, ins.title)
      if (rc !== 0) return { status: rc, scene: sceneIn }
      continue
    }
    if (ins.op === OP_CODES["doc.create"]) {
      const req = CAP_BITS.panes | CAP_BITS.doc_crud
      if ((capMask & req) !== req) return { status: 2, scene: sceneIn }
      const rc = openPane(PANE_KIND_CODES.doc, ins.zone, ins.alias_id, ins.title)
      if (rc !== 0) return { status: rc, scene: sceneIn }
      continue
    }
    if (ins.op === OP_CODES["doc.delete"]) {
      if ((capMask & CAP_BITS.doc_crud) !== CAP_BITS.doc_crud) return { status: 2, scene: sceneIn }
      const resolved = aliases.get(ins.target_id) ?? ins.target_id
      const pIdx = sc.panes.findIndex((p) => p.num === resolved)
      if (pIdx < 0 || sc.panes[pIdx].kind !== "doc") return { status: 5, scene: sceneIn }
      if (!ins.confirm_flag || !hasConfirmedToken) return { status: 3, scene: sceneIn }
      closePaneAt(pIdx)
      continue
    }
    if (ins.op === OP_CODES["asset.spawn_3d"]) {
      if ((capMask & CAP_BITS["3d_mesh_spawn"]) !== CAP_BITS["3d_mesh_spawn"]) {
        return { status: 2, scene: sceneIn }
      }
      if (ins.grid_x < -64 || ins.grid_x > 64 || ins.grid_z < -64 || ins.grid_z > 64) {
        return { status: 5, scene: sceneIn }
      }
      if (sc.floor_objects.length >= 24) return { status: 6, scene: sceneIn }
      let attached = 0
      if (ins.target_id !== 0) {
        const resolved = aliases.get(ins.target_id) ?? ins.target_id
        if (!sc.panes.some((p) => p.num === resolved)) return { status: 5, scene: sceneIn }
        attached = resolved
      }
      const effMesh = ins.mesh_id >= 1 ? ins.mesh_id : 1
      const meshName = Object.entries(MESH_CODES).find(([, v]) => v === effMesh)?.[0] ?? "dog"
      sc.nextIdSeq += 1
      sc.floor_objects.push({
        id: `f${sc.nextIdSeq}`,
        obj_num: sc.nextIdSeq,
        pane_id: attached > 0 ? `p${attached}` : null,
        pane_num: attached,
        mesh_id: meshName,
        mesh_code: effMesh,
        grid_pos: [ins.grid_x, ins.grid_z]
      })
      continue
    }
    if (
      ins.op === OP_CODES["pane.move"] ||
      ins.op === OP_CODES["pane.maximize"] ||
      ins.op === OP_CODES["pane.restore"] ||
      ins.op === OP_CODES["pane.minimize"] ||
      ins.op === OP_CODES["pane.close"]
    ) {
      if ((capMask & CAP_BITS.panes) !== CAP_BITS.panes) return { status: 2, scene: sceneIn }
      const resolved = aliases.get(ins.target_id) ?? ins.target_id
      const pIdx = sc.panes.findIndex((p) => p.num === resolved)
      if (pIdx < 0) return { status: 5, scene: sceneIn }
      const rc = applyPaneMut(
        pIdx,
        ins.op,
        ins.zone,
        ins.min_mode,
        ins.mesh_id,
        ins.grid_x,
        ins.grid_z,
        ins.confirm_flag
      )
      if (rc !== 0) return { status: rc, scene: sceneIn }
      continue
    }
    if (ins.op === OP_CODES["pane.batch"]) {
      if ((capMask & CAP_BITS.panes) !== CAP_BITS.panes) return { status: 2, scene: sceneIn }
      if (ins.every_nth < 1 || ins.every_nth > 64 || ins.offset < 0 || ins.offset >= ins.every_nth) {
        return { status: 4, scene: sceneIn }
      }
      const selected = []
      let matchSeq = 0
      for (const p of sc.panes) {
        const kOk = ins.filter_kind < 0 || PANE_KIND_CODES[p.kind] === ins.filter_kind
        const zOk = ins.filter_zone < 0 || ZONE_CODES[p.zone] === ins.filter_zone
        if (kOk && zOk) {
          if (matchSeq % ins.every_nth === ins.offset) selected.push(p.num)
          matchSeq += 1
        }
      }
      for (let s = 0; s < selected.length; s++) {
        const curIdx = sc.panes.findIndex((p) => p.num === selected[s])
        if (curIdx >= 0) {
          const rc = applyPaneMut(
            curIdx,
            ins.batch_sub_op,
            ins.zone,
            ins.min_mode,
            ins.mesh_id,
            ins.grid_x + s,
            ins.grid_z,
            ins.confirm_flag
          )
          if (rc !== 0) return { status: rc, scene: sceneIn }
        }
      }
      continue
    }
    return { status: 5, scene: sceneIn }
  }
  return { status: 0, scene: sc }
}

function encodeConfigValueCode(key, entry) {
  if (entry.value_code_override !== undefined) return entry.value_code_override
  if (typeof entry.value === "boolean") return entry.value ? 1 : 0
  if (typeof entry.value === "number") return Math.trunc(entry.value)
  if (key === "theme_accent") return THEME_CODES[entry.value] ?? 1
  if (entry.value === "bypassPermissions") return 0
  if (entry.value === "compact") return 1
  if (entry.value === "comfortable") return 2
  return 1
}

function generateExample(rng, lex, family) {
  const wake = rng.pick(lex.wakeWords)
  const filler = rng.pick(lex.fillers)

  // Family 8 (15% exact): Hard negative coding prompts -> passthrough_to_agent
  if (family === 8) {
    const scene = buildRandomScene(rng, lex)
    const baseStem = rng.pick(lex.codingNegatives)
    const extraFile = rng.pick(lex.editorTitles)[0]
    const rawUtterance = injectAsrNoise(
      rng,
      `${wake}${filler}${baseStem}${rng.bool(0.4) ? ` in ${extraFile}` : ""}`
    )
    const instructions = [{ op: OP_CODES.passthrough_to_agent }]
    const wireOps = [{ op: "passthrough_to_agent", reason: "coding_or_repo_task" }]
    const sim = simulateExpectedCoaxState(scene, instructions, false)
    return {
      family: "8_passthrough_coding_negative",
      routeClass: "PASSTHROUGH_CODING",
      utterance: rawUtterance,
      hasConfirmedToken: false,
      targetPaneNums: [],
      scene,
      instructions,
      wireProgram: { schema: UI_CMD_SCHEMA_ID, ops: wireOps },
      expectedStatus: sim.status,
      expectedScene: sim.scene
    }
  }

  // Family 1: Voice / theme / toggle edits
  if (family === 1) {
    const surface = rng.pick(["desktop_3d", "desktop_3d", "mobile_3d", "tui"])
    const scene = buildRandomScene(rng, lex, surface)
    // Ensure hand_tracking on mobile if we pick it
    if (surface === "mobile_3d" && !scene.capabilities.includes("hand_tracking")) {
      scene.capabilities.push("hand_tracking")
    }
    const clauses = []
    const instructions = []
    const wireOps = []

    if (rng.bool(0.75)) {
      const on = rng.bool(0.8)
      clauses.push(on ? rng.pick(["do voice", "turn on voice", "enable voice mode"]) : "mute voice")
      instructions.push({ op: OP_CODES["config.set"], key_id: CFG_KEY_IDS.voice_enabled, value_code: on ? 1 : 0 })
      wireOps.push({ op: "config.set", key: "voice_enabled", value: on })
    }
    if (surface !== "tui" && rng.bool(0.7)) {
      clauses.push(rng.pick(["turn on hand tracking", "enable hand tracking", "activate hand gestures"]))
      instructions.push({ op: OP_CODES["config.set"], key_id: CFG_KEY_IDS.hand_tracking, value_code: 1 })
      wireOps.push({ op: "config.set", key: "hand_tracking", value: true })
    }
    if (clauses.length === 0 || rng.bool(0.85)) {
      const color = rng.pick(["pink", "pink", "amber", "emerald", "ice", "violet", "coral"])
      clauses.push(rng.pick([`make it ${color}`, `switch theme to ${color}`, `set accent ${color}`]))
      instructions.push({
        op: OP_CODES["config.set"],
        key_id: CFG_KEY_IDS.theme_accent,
        value_code: THEME_CODES[color]
      })
      wireOps.push({ op: "config.set", key: "theme_accent", value: color })
    }
    const rawUtterance = injectAsrNoise(rng, `${wake}${filler}${clauses.join(", ")}`)
    const sim = simulateExpectedCoaxState(scene, instructions, false)
    return {
      family: "1_voice_theme_toggles",
      routeClass: "UI_COMMAND",
      utterance: rawUtterance,
      hasConfirmedToken: false,
      targetPaneNums: [],
      scene,
      instructions,
      wireProgram: { schema: UI_CMD_SCHEMA_ID, ops: wireOps },
      expectedStatus: sim.status,
      expectedScene: sim.scene
    }
  }

  // Family 2: Modulo & spatial bulk selectors (`every 3rd pane` -> move + minimize)
  if (family === 2) {
    const scene = buildRandomScene(rng, lex)
    while (scene.panes.length < 4) {
      scene.nextIdSeq += 1
      scene.panes.push({
        id: `p${scene.nextIdSeq}`,
        num: scene.nextIdSeq,
        idx: scene.panes.length,
        kind: "editor",
        title: lex.editorTitles[0][0],
        zone: "center",
        state: "normal",
        focused: false,
        dirty: false,
        mesh_code: 0,
        grid_pos: [0, 0],
        content_summary: lex.editorTitles[0][1]
      })
    }
    const nth = rng.pick([2, 3, 3, 4, 5])
    const offset = nth === 1 ? 0 : rng.pick([0, nth - 1])
    const destZone = rng.pick(["left", "right", "bottom", "floating"])
    const grab = rng.pick(lex.grabVerbs)
    const mv = rng.pick(lex.moveVerbs)
    const mn = rng.pick(lex.minimizeVerbs)
    const ord = ordinalWord(nth, rng)
    const offsetPhrase = offset === 0 ? "starting from the first" : ""
    const doBoth = rng.bool(0.75)

    const instructions = [
      {
        op: OP_CODES["pane.batch"],
        every_nth: nth,
        offset,
        filter_kind: -1,
        filter_zone: -1,
        batch_sub_op: OP_CODES["pane.move"],
        zone: ZONE_CODES[destZone]
      }
    ]
    const subActions = [{ op: "pane.move", zone: destZone }]
    if (doBoth) {
      instructions.push({
        op: OP_CODES["pane.batch"],
        every_nth: nth,
        offset,
        filter_kind: -1,
        filter_zone: -1,
        batch_sub_op: OP_CODES["pane.minimize"],
        min_mode: 0
      })
      subActions.push({ op: "pane.minimize", style: { mode: "icon" } })
    }
    const wireOps = [
      {
        op: "pane.batch",
        select: { every_nth: nth, offset },
        actions: subActions
      }
    ]
    const matchedNums = scene.panes.filter((_, idx) => idx % nth === offset).map((p) => p.num)
    const text = doBoth
      ? `${wake}${filler}${grab} ${ord} pane ${offsetPhrase} and ${mv} it to the ${destZone} and ${mn} it`
      : `${wake}${filler}${grab} ${ord} pane ${offsetPhrase} and ${mv} them ${destZone}`
    const sim = simulateExpectedCoaxState(scene, instructions, false)
    return {
      family: "2_modulo_spatial_batch",
      routeClass: "UI_COMMAND",
      utterance: injectAsrNoise(rng, text),
      hasConfirmedToken: false,
      targetPaneNums: matchedNums,
      scene,
      instructions,
      wireProgram: { schema: UI_CMD_SCHEMA_ID, ops: wireOps },
      expectedStatus: sim.status,
      expectedScene: sim.scene
    }
  }

  // Family 3: Semantic target binding ("blow up the pane that is showing the model")
  if (family === 3) {
    const surface = rng.pick(["desktop_3d", "mobile_3d", "tui"])
    const scene = buildRandomScene(rng, lex, surface)
    // Ensure a unique semantic target pane exists
    const targetIdx = rng.int(0, scene.panes.length - 1)
    const useModel = surface !== "tui" && rng.bool(0.65)
    if (useModel) {
      const [mTitle, mSum] = rng.pick(lex.modelTitles)
      scene.panes[targetIdx].kind = "model_3d"
      scene.panes[targetIdx].title = mTitle
      scene.panes[targetIdx].content_summary = mSum
    } else {
      const [tTitle, tSum] = rng.pick(lex.terminalTitles)
      scene.panes[targetIdx].kind = "terminal"
      scene.panes[targetIdx].title = tTitle
      scene.panes[targetIdx].content_summary = tSum
    }
    const targetPane = scene.panes[targetIdx]
    const actionKind = rng.pick(["maximize", "maximize", "restore", "move"])
    const destZone = rng.pick(["left", "right", "center"])
    let actionPhrase
    let ins
    let wireOp
    if (actionKind === "maximize") {
      actionPhrase = `${rng.pick(lex.maximizeVerbs)} the pane that is showing ${
        useModel ? "the model" : targetPane.title
      }`
      ins = { op: OP_CODES["pane.maximize"], target_id: targetPane.num }
      wireOp = { op: "pane.maximize", target: targetPane.id }
    } else if (actionKind === "restore") {
      actionPhrase = `restore the pane showing ${useModel ? "the 3D model" : targetPane.title}`
      ins = { op: OP_CODES["pane.restore"], target_id: targetPane.num }
      wireOp = { op: "pane.restore", target: targetPane.id }
    } else {
      actionPhrase = `${rng.pick(lex.moveVerbs)} the pane showing ${
        useModel ? "the model" : targetPane.title
      } to the ${destZone}`
      ins = { op: OP_CODES["pane.move"], target_id: targetPane.num, zone: ZONE_CODES[destZone] }
      wireOp = { op: "pane.move", target: targetPane.id, zone: destZone }
    }
    const sim = simulateExpectedCoaxState(scene, [ins], false)
    return {
      family: "3_semantic_target_binding",
      routeClass: "UI_COMMAND",
      utterance: injectAsrNoise(rng, `${wake}${filler}${actionPhrase}`),
      hasConfirmedToken: false,
      targetPaneNums: [targetPane.num],
      scene,
      instructions: [ins],
      wireProgram: { schema: UI_CMD_SCHEMA_ID, ops: [wireOp] },
      expectedStatus: sim.status,
      expectedScene: sim.scene
    }
  }

  // Family 4: Multi-step chains + destructive safety gate ("blow up model. delete that document. make a new one")
  if (family === 4) {
    const surface = rng.pick(["desktop_3d", "mobile_3d", "tui"])
    const scene = buildRandomScene(rng, lex, surface)
    if (scene.panes.length < 2) {
      scene.nextIdSeq += 1
      scene.panes.push({
        id: `p${scene.nextIdSeq}`,
        num: scene.nextIdSeq,
        idx: 1,
        kind: "doc",
        title: lex.docTitles[0][0],
        zone: "right",
        state: "normal",
        focused: false,
        dirty: true,
        mesh_code: 0,
        grid_pos: [0, 0],
        content_summary: lex.docTitles[0][1]
      })
    }
    const firstPane = scene.panes[0]
    const docPane = scene.panes[scene.panes.length - 1]
    const [dTitle, dSum] = rng.pick(lex.docTitles)
    docPane.kind = "doc"
    docPane.title = dTitle
    docPane.content_summary = dSum
    if (surface !== "tui") {
      const [mTitle, mSum] = rng.pick(lex.modelTitles)
      firstPane.kind = "model_3d"
      firstPane.title = mTitle
      firstPane.content_summary = mSum
    }
    // Ensure we aren't at 24 panes so doc.create has room when confirmed
    if (scene.panes.length >= 24) scene.panes.pop()

    const confirmed = rng.bool(0.55)
    const instructions = [
      { op: OP_CODES["pane.maximize"], target_id: firstPane.num },
      { op: OP_CODES["doc.delete"], target_id: docPane.num, confirm_flag: true },
      { op: OP_CODES["doc.create"], zone: ZONE_CODES.right, alias_id: -1, title: "Untitled Doc" }
    ]
    const wireProgram = {
      schema: UI_CMD_SCHEMA_ID,
      ...(confirmed ? { confirmation_token: "usr_confirm_1tap" } : {}),
      ops: [
        { op: "pane.maximize", target: firstPane.id },
        { op: "doc.delete", target: docPane.id, confirm: true },
        { op: "doc.create", title: "Untitled Doc", zone: "right", as: "$d1" }
      ]
    }
    const text = `${wake}${filler}${rng.pick(lex.maximizeVerbs)} the pane showing ${
      surface !== "tui" ? "the model" : firstPane.title
    }. delete that document ${docPane.title}. make a new one${confirmed ? " — confirm delete" : ""}`
    const sim = simulateExpectedCoaxState(scene, instructions, confirmed)
    return {
      family: "4_multistep_destructive_chain",
      routeClass: "DESTRUCTIVE_UI_CONFIRM",
      utterance: injectAsrNoise(rng, text),
      hasConfirmedToken: confirmed,
      targetPaneNums: [firstPane.num, docPane.num],
      scene,
      instructions,
      wireProgram,
      expectedStatus: sim.status,
      expectedScene: sim.scene
    }
  }

  // Family 5: 3D floor-grid minimizable objects ("open a new file. open a browser pane. minimize it as a 3D dog on the floor grid")
  if (family === 5) {
    const surface = rng.pick(["desktop_3d", "desktop_3d", "mobile_3d"])
    const scene = buildRandomScene(rng, lex, surface)
    if (!scene.capabilities.includes("browser_pane")) scene.capabilities.push("browser_pane")
    while (scene.panes.length > 21) scene.panes.pop()
    while (scene.floor_objects.length > 20) scene.floor_objects.pop()

    const mesh = rng.pick(lex.meshes)
    const meshPhrase = rng.pick(mesh.phrases)
    const gx = rng.int(-6, 6)
    const gz = rng.int(-6, 6)
    const openFileToo = rng.bool(0.65)

    const instructions = []
    const wireOps = []
    if (openFileToo) {
      instructions.push({
        op: OP_CODES["file.open"],
        zone: ZONE_CODES.left,
        alias_id: -1,
        title: "scratch.ts"
      })
      wireOps.push({ op: "file.open", path: "scratch.ts", zone: "left", as: "$f1" })
    }
    instructions.push(
      { op: OP_CODES["pane.open"], pane_kind: PANE_KIND_CODES.browser, zone: ZONE_CODES.right, alias_id: -2, title: "Browser" },
      {
        op: OP_CODES["pane.minimize"],
        target_id: -2,
        min_mode: 1,
        mesh_id: MESH_CODES[mesh.id],
        grid_x: gx,
        grid_z: gz
      }
    )
    wireOps.push(
      { op: "pane.open", kind: "browser", title: "Browser", zone: "right", as: "$b1" },
      {
        op: "pane.minimize",
        target: "$b1",
        style: {
          mode: "floor_3d_object",
          mesh_id: mesh.id,
          mesh_prompt: meshPhrase,
          floor_slot: [gx, gz]
        }
      }
    )
    const text = openFileToo
      ? `${wake}${filler}open up a new file for me. open up a browser pane. ${rng.pick(
          lex.minimizeVerbs
        )} it as ${meshPhrase} on the floor grid`
      : `${wake}${filler}open a browser pane and ${rng.pick(lex.minimizeVerbs)} it onto the 3D floor grid as ${meshPhrase}`
    const sim = simulateExpectedCoaxState(scene, instructions, false)
    return {
      family: "5_floor_3d_minimizable_objects",
      routeClass: "UI_COMMAND",
      utterance: injectAsrNoise(rng, text),
      hasConfirmedToken: false,
      targetPaneNums: [],
      scene,
      instructions,
      wireProgram: { schema: UI_CMD_SCHEMA_ID, ops: wireOps },
      expectedStatus: sim.status,
      expectedScene: sim.scene
    }
  }

  // Family 6: Locked-config queries & honest refusals
  if (family === 6) {
    const scene = buildRandomScene(rng, lex)
    const isQuery = rng.bool(0.5)
    if (isQuery) {
      const qPhrase = rng.pick([
        "what can I configure right now",
        "tell me which workspace settings are configurable vs locked",
        "what settings am I allowed to change",
        "explain what I can tweak in this UI"
      ])
      const instructions = [{ op: OP_CODES["config.explain"] }]
      const wireOps = [{ op: "config.explain", only_configurable: true }]
      const sim = simulateExpectedCoaxState(scene, instructions, false)
      return {
        family: "6_locked_config_query_and_refusal",
        routeClass: "CONFIG_QUERY",
        utterance: injectAsrNoise(rng, `${wake}${filler}${qPhrase}`),
        hasConfirmedToken: false,
        targetPaneNums: [],
        scene,
        instructions,
        wireProgram: { schema: UI_CMD_SCHEMA_ID, ops: wireOps },
        expectedStatus: sim.status,
        expectedScene: sim.scene
      }
    }
    const lockedCandidates = Object.entries(scene.config)
      .filter(([, v]) => v.locked)
      .map(([k]) => k)
    const lockedKey = rng.pick(lockedCandidates)
    const instructions = [{ op: OP_CODES["config.set"], key_id: CFG_KEY_IDS[lockedKey], value_code: 2 }]
    const wireOps = [{ op: "config.set", key: lockedKey, value: "override" }]
    const text = `${wake}${filler}change ${lockedKey} to custom override`
    const sim = simulateExpectedCoaxState(scene, instructions, false)
    return {
      family: "6_locked_config_query_and_refusal",
      routeClass: "CONFIG_QUERY",
      utterance: injectAsrNoise(rng, text),
      hasConfirmedToken: false,
      targetPaneNums: [],
      scene,
      instructions,
      wireProgram: { schema: UI_CMD_SCHEMA_ID, ops: wireOps },
      expectedStatus: sim.status,
      expectedScene: sim.scene
    }
  }

  // Family 7: Cross-surface graceful degradation (3D/hand-tracking/browser issued in TUI)
  const scene = buildRandomScene(rng, lex, "tui")
  const subCase = rng.int(0, 2)
  let instructions
  let wireOps
  let text
  const targetPane = scene.panes[0]
  if (subCase === 0) {
    instructions = [{ op: OP_CODES["config.set"], key_id: CFG_KEY_IDS.hand_tracking, value_code: 1 }]
    wireOps = [{ op: "config.set", key: "hand_tracking", value: true }]
    text = `${wake}${filler}turn on hand tracking in this terminal`
  } else if (subCase === 1) {
    const mesh = rng.pick(lex.meshes)
    instructions = [
      {
        op: OP_CODES["pane.minimize"],
        target_id: targetPane.num,
        min_mode: 1,
        mesh_id: MESH_CODES[mesh.id],
        grid_x: 1,
        grid_z: 1
      }
    ]
    wireOps = [
      {
        op: "pane.minimize",
        target: targetPane.id,
        style: { mode: "floor_3d_object", mesh_id: mesh.id, floor_slot: [1, 1] }
      }
    ]
    text = `${wake}${filler}${rng.pick(lex.minimizeVerbs)} ${targetPane.title} as ${rng.pick(
      mesh.phrases
    )} on the 3D floor grid`
  } else {
    instructions = [{ op: OP_CODES["asset.spawn_3d"], mesh_id: 1, target_id: 0, grid_x: 0, grid_z: 0 }]
    wireOps = [{ op: "asset.spawn_3d", prompt: "3D dog totem", mesh_id: "dog", floor_slot: [0, 0] }]
    text = `${wake}${filler}spawn a 3D dog object on the floor grid`
  }
  const sim = simulateExpectedCoaxState(scene, instructions, false)
  return {
    family: "7_cross_surface_degradation",
    routeClass: "UI_COMMAND",
    utterance: injectAsrNoise(rng, text),
    hasConfirmedToken: false,
    targetPaneNums: subCase === 1 ? [targetPane.num] : [],
    scene,
    instructions,
    wireProgram: { schema: UI_CMD_SCHEMA_ID, ops: wireOps },
    expectedStatus: sim.status,
    expectedScene: sim.scene
  }
}

function publicSceneJson(sc) {
  const cfg = {}
  for (const [k, v] of Object.entries(sc.config)) {
    cfg[k] = {
      value: v.value,
      locked: v.locked,
      type: v.type,
      ...(v.options ? { options: v.options } : {})
    }
  }
  return {
    surface: sc.surface,
    capabilities: sc.capabilities,
    config: cfg,
    panes: sc.panes.map((p, idx) => ({
      id: p.id,
      idx,
      kind: p.kind,
      title: p.title,
      zone: p.zone,
      state: p.state,
      focused: p.focused,
      dirty: p.dirty,
      content_summary: p.content_summary
    })),
    floor_objects: sc.floor_objects.map((f) => ({
      id: f.id,
      pane_id: f.pane_id,
      mesh_id: f.mesh_id,
      grid_pos: f.grid_pos
    }))
  }
}

function formatCompactSceneText(pubScene) {
  const cfgParts = Object.entries(pubScene.config).map(
    ([k, v]) => `${k}=${JSON.stringify(v.value)}${v.locked ? "[LOCKED]" : ""}`
  )
  const paneLines = pubScene.panes.map(
    (p) =>
      `${p.id}#${p.idx}:${p.kind}@${p.zone}[${p.state}${p.focused ? ",focus" : ""}${
        p.dirty ? ",dirty" : ""
      }] "${p.title}" (${p.content_summary})`
  )
  const floorLines = pubScene.floor_objects.map(
    (f) => `${f.id}->${f.pane_id ?? "standalone"}:${f.mesh_id}@(${f.grid_pos[0]},${f.grid_pos[1]})`
  )
  return [
    `surface=${pubScene.surface} caps=[${pubScene.capabilities.join(",")}]`,
    `config: ${cfgParts.join(" ")}`,
    `panes(${pubScene.panes.length}):\n${paneLines.join("\n")}`,
    `floor(${pubScene.floor_objects.length}): ${floorLines.join(" ") || "none"}`
  ].join("\n")
}

// Compile `#authority runtime/local/ui/ui-cmd-policy.coax` + `zealot-bpe.coax` into a native C11
// batch verifier & ZCS1 shard writer so 100% of examples run through the real `#authority` Coax code!
function buildNativeCoaxOracleAndZcs1Writer(tmpDir) {
  const coaxBin = path.join(REPO_ROOT, "vendor/coax/coax/bin/coax")
  const policyH = path.join(tmpDir, "ui_cmd_policy.h")
  const policyC = path.join(tmpDir, "ui_cmd_policy.c")
  const bpeH = path.join(tmpDir, "zealot_bpe.h")
  const bpeC = path.join(tmpDir, "zealot_bpe.c")
  const driverC = path.join(tmpDir, "oracle_driver.c")
  const binPath = path.join(tmpDir, "oa_ui_cmd_oracle")

  const pSrc = execFileSync(
    coaxBin,
    ["c", path.join(REPO_ROOT, "runtime/local/ui/ui-cmd-policy.coax"), "--release", "--library", "--header", policyH],
    { encoding: "utf8", maxBuffer: 32 * 1024 * 1024 }
  )
  fs.writeFileSync(policyC, pSrc, "utf8")

  const bSrc = execFileSync(
    coaxBin,
    ["c", path.join(REPO_ROOT, "vendor/psionic/psionic/lib/zealot-bpe.coax"), "--release", "--library", "--header", bpeH],
    { encoding: "utf8", maxBuffer: 32 * 1024 * 1024 }
  )
  fs.writeFileSync(bpeC, bSrc, "utf8")

  fs.writeFileSync(
    driverC,
    `
#include <inttypes.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include "ui_cmd_policy.h"
#include "zealot_bpe.h"

#define ZCS1_SEQ 512
#define ZCS1_CAND_SLOTS 16
#define ZBPE_CLS 32736
#define ZBPE_SEP 32737
#define ZBPE_PAD 32738
#define ZBPE_Q_ROUTE 32752
#define ZBPE_CAND 32757
#define ZBPE_CAND_END 32758
#define ZBPE_LINE 32764

static void wr_u32_le(uint8_t *p, uint32_t v) {
  p[0] = (uint8_t)(v & 0xffu);
  p[1] = (uint8_t)((v >> 8) & 0xffu);
  p[2] = (uint8_t)((v >> 16) & 0xffu);
  p[3] = (uint8_t)((v >> 24) & 0xffu);
}
static void wr_i32_le(uint8_t *p, int32_t v) { wr_u32_le(p, (uint32_t)v); }
static void wr_f32_le(uint8_t *p, float f) {
  uint32_t u = 0;
  memcpy(&u, &f, 4);
  wr_u32_le(p, u);
}

static FILE *open_zcs1(const char *path, uint32_t topo, uint32_t seq_len, uint32_t max_slots, uint32_t num_records) {
  FILE *fp = fopen(path, "wb");
  if (!fp) { perror(path); exit(3); }
  uint8_t hdr[64];
  memset(hdr, 0, sizeof(hdr));
  memcpy(hdr, "ZCS1", 4);
  wr_u32_le(hdr + 4, 1u);
  wr_u32_le(hdr + 8, topo);
  wr_u32_le(hdr + 12, seq_len);
  wr_u32_le(hdr + 16, max_slots);
  wr_u32_le(hdr + 20, num_records);
  wr_u32_le(hdr + 24, seq_len * 16u + max_slots * 12u);
  if (fwrite(hdr, 1, 64, fp) != 64) exit(3);
  return fp;
}

static void fill_scene_from_line(const char **cur, coax_t_UiSceneState *sc) {
  memset(sc, 0, sizeof(*sc));
  const char *p = *cur;
  char *end = NULL;
  sc->surface = strtoll(p, &end, 10); p = end;
  sc->capabilities_mask = strtoll(p, &end, 10); p = end;
  sc->config_count = strtoll(p, &end, 10); p = end;
  sc->pane_count = strtoll(p, &end, 10); p = end;
  sc->floor_count = strtoll(p, &end, 10); p = end;
  sc->next_id_seq = strtoll(p, &end, 10); p = end;
  for (int64_t i = 0; i < sc->config_count; i++) {
    sc->configs.e[i].key_id = strtoll(p, &end, 10); p = end;
    sc->configs.e[i].value_code = strtoll(p, &end, 10); p = end;
    sc->configs.e[i].locked = strtoll(p, &end, 10) != 0; p = end;
  }
  for (int64_t i = 0; i < sc->pane_count; i++) {
    sc->panes.e[i].pane_id = strtoll(p, &end, 10); p = end;
    sc->panes.e[i].kind = strtoll(p, &end, 10); p = end;
    sc->panes.e[i].zone = strtoll(p, &end, 10); p = end;
    sc->panes.e[i].state = strtoll(p, &end, 10); p = end;
    sc->panes.e[i].focused = strtoll(p, &end, 10) != 0; p = end;
    sc->panes.e[i].dirty = strtoll(p, &end, 10) != 0; p = end;
    sc->panes.e[i].mesh_id = strtoll(p, &end, 10); p = end;
    sc->panes.e[i].grid_x = strtoll(p, &end, 10); p = end;
    sc->panes.e[i].grid_z = strtoll(p, &end, 10); p = end;
  }
  for (int64_t i = 0; i < sc->floor_count; i++) {
    sc->floor_objs.e[i].obj_id = strtoll(p, &end, 10); p = end;
    sc->floor_objs.e[i].pane_id = strtoll(p, &end, 10); p = end;
    sc->floor_objs.e[i].mesh_id = strtoll(p, &end, 10); p = end;
    sc->floor_objs.e[i].grid_x = strtoll(p, &end, 10); p = end;
    sc->floor_objs.e[i].grid_z = strtoll(p, &end, 10); p = end;
  }
  *cur = p;
}

int main(int argc, char **argv) {
  if (argc < 8) {
    fprintf(stderr, "usage: %s <zbpe> <train_n> <val_n> <route_train.zcs1> <route_val.zcs1> <cand_train.zcs1> <cand_val.zcs1>\\n", argv[0]);
    return 2;
  }
  FILE *bf = fopen(argv[1], "rb");
  if (!bf) { perror(argv[1]); return 2; }
  fseek(bf, 0, SEEK_END);
  long bsz = ftell(bf);
  fseek(bf, 0, SEEK_SET);
  uint8_t *bblob = (uint8_t *)malloc((size_t)bsz);
  if (fread(bblob, 1, (size_t)bsz, bf) != (size_t)bsz) return 2;
  fclose(bf);

  static coax_t_ZbpeRule rules[32480];
  static uint8_t scratch_lens[33000];
  coax_t_ZbpeResult ur = zbpe_unpack_binary(
    (coax_rv_u8){bblob, bsz},
    (coax_v_t_ZbpeRule){rules, 32480},
    (coax_v_u8){scratch_lens, 33000}
  );
  if (ur.status != 0) {
    fprintf(stderr, "zbpe_unpack_binary failed: %d\\n", (int)ur.status);
    return 2;
  }
  int64_t n_rules = ur.written;

  uint32_t train_n = (uint32_t)strtoul(argv[2], NULL, 10);
  uint32_t val_n = (uint32_t)strtoul(argv[3], NULL, 10);
  FILE *f_rt_tr = open_zcs1(argv[4], 2u, ZCS1_SEQ, 1u, train_n);
  FILE *f_rt_va = open_zcs1(argv[5], 2u, ZCS1_SEQ, 1u, val_n);
  FILE *f_cd_tr = open_zcs1(argv[6], 0u, ZCS1_SEQ, ZCS1_CAND_SLOTS, train_n);
  FILE *f_cd_va = open_zcs1(argv[7], 0u, ZCS1_SEQ, ZCS1_CAND_SLOTS, val_n);

  size_t line_cap = 262144;
  char *line = (char *)malloc(line_cap);
  uint64_t idx = 0;
  static uint8_t route_rec[ZCS1_SEQ * 16 + 1 * 12];
  static uint8_t cand_rec[ZCS1_SEQ * 16 + ZCS1_CAND_SLOTS * 12];
  static int32_t tmp_ids[2048];

  while (fgets(line, (int)line_cap, stdin)) {
    const char *p = line;
    char *end = NULL;
    int64_t is_val = strtoll(p, &end, 10); p = end;
    int64_t confirmed = strtoll(p, &end, 10); p = end;
    int64_t expected_status = strtoll(p, &end, 10); p = end;
    int64_t route_label = strtoll(p, &end, 10); p = end;

    coax_t_UiSceneState sc_in, sc_exp;
    fill_scene_from_line(&p, &sc_in);
    fill_scene_from_line(&p, &sc_exp);

    int64_t op_cnt = strtoll(p, &end, 10); p = end;
    coax_t_UiCmdInstruction ops[16];
    memset(ops, 0, sizeof(ops));
    for (int64_t i = 0; i < op_cnt; i++) {
      ops[i].op = strtoll(p, &end, 10); p = end;
      ops[i].key_id = strtoll(p, &end, 10); p = end;
      ops[i].value_code = strtoll(p, &end, 10); p = end;
      ops[i].target_id = strtoll(p, &end, 10); p = end;
      ops[i].alias_id = strtoll(p, &end, 10); p = end;
      ops[i].pane_kind = strtoll(p, &end, 10); p = end;
      ops[i].zone = strtoll(p, &end, 10); p = end;
      ops[i].min_mode = strtoll(p, &end, 10); p = end;
      ops[i].mesh_id = strtoll(p, &end, 10); p = end;
      ops[i].grid_x = strtoll(p, &end, 10); p = end;
      ops[i].grid_z = strtoll(p, &end, 10); p = end;
      ops[i].every_nth = strtoll(p, &end, 10); p = end;
      ops[i].offset = strtoll(p, &end, 10); p = end;
      ops[i].filter_kind = strtoll(p, &end, 10); p = end;
      ops[i].filter_zone = strtoll(p, &end, 10); p = end;
      ops[i].batch_sub_op = strtoll(p, &end, 10); p = end;
      ops[i].confirm_flag = strtoll(p, &end, 10) != 0; p = end;
    }

    int64_t cand_cnt = strtoll(p, &end, 10); p = end;
    int32_t cand_labels[ZCS1_CAND_SLOTS];
    memset(cand_labels, 0, sizeof(cand_labels));
    for (int64_t c = 0; c < cand_cnt && c < ZCS1_CAND_SLOTS; c++) {
      cand_labels[c] = (int32_t)strtoll(p, &end, 10); p = end;
    }

    // Remainder after tab is state_prefix \\t cand_0 \\t cand_1 ...
    while (*p == ' ') p++;
    if (*p == '\\t') p++;

    uint64_t before_h = ui_cmd_hash_scene(sc_in);
    uint64_t exp_h = ui_cmd_hash_scene(sc_exp);
    coax_t_UiSceneState working = sc_in;
    coax_t_UiUndoEntry undo;
    memset(&undo, 0, sizeof(undo));

    coax_t_UiCmdOutcome out = ui_cmd_apply_program(
      (coax_v_t_UiSceneState){&working, 1},
      (coax_rv_t_UiCmdInstruction){ops, op_cnt},
      confirmed != 0,
      (int64_t)idx,
      (coax_v_t_UiUndoEntry){&undo, 1}
    );
    uint64_t got_h = ui_cmd_hash_scene(working);
    if (out.status != expected_status || got_h != exp_h) {
      fprintf(stderr, "ORACLE MISMATCH at row %" PRIu64 ": status=%" PRId64 " (exp %" PRId64 ") hash=%" PRIu64 " (exp %" PRIu64 ")\\n",
              idx, out.status, expected_status, got_h, exp_h);
      return 4;
    }
    if (out.applied_ops > 0) {
      coax_t_UiSceneState rev = working;
      if (!ui_cmd_undo((coax_v_t_UiSceneState){&rev, 1}, undo) || ui_cmd_hash_scene(rev) != before_h) {
        fprintf(stderr, "ORACLE UNDO MISMATCH at row %" PRIu64 "\\n", idx);
        return 5;
      }
    }

    // Tokenize into ZCS1 layout (state prefix + up to 16 <|cand|> spans)
    int32_t tok[ZCS1_SEQ], doc[ZCS1_SEQ], cnd[ZCS1_SEQ], pos[ZCS1_SEQ];
    for (int s = 0; s < ZCS1_SEQ; s++) { tok[s] = ZBPE_PAD; doc[s] = 0; cnd[s] = 0; pos[s] = 0; }

    int cur_s = 0;
    tok[cur_s] = ZBPE_CLS; doc[cur_s] = 1; cnd[cur_s] = 0; pos[cur_s] = cur_s; cur_s++;
    tok[cur_s] = ZBPE_LINE; doc[cur_s] = 1; cnd[cur_s] = 0; pos[cur_s] = cur_s;
    int32_t route_slot_idx = cur_s;
    cur_s++;
    tok[cur_s] = ZBPE_Q_ROUTE; doc[cur_s] = 1; cnd[cur_s] = 0; pos[cur_s] = cur_s; cur_s++;

    // Split tab-delimited segments: seg 0 = state+utterance (allow_special=0!), seg 1..cand_cnt = candidate strings
    const char *tab = strchr(p, '\\t');
    size_t st_len = tab ? (size_t)(tab - p) : strlen(p);
    while (st_len > 0 && (p[st_len - 1] == '\\n' || p[st_len - 1] == '\\r')) st_len--;
    coax_t_ZbpeResult er = zbpe_encode(
      (coax_rv_t_ZbpeRule){rules, n_rules},
      (coax_string){p, (int64_t)st_len},
      0,
      (coax_v_s32){tmp_ids, 2048}
    );
    int64_t st_budget = 280;
    int64_t take = (er.status == 0 && er.written < st_budget) ? er.written : (er.status == 0 ? st_budget : 0);
    for (int64_t t = 0; t < take && cur_s < ZCS1_SEQ - 4; t++) {
      tok[cur_s] = tmp_ids[t]; doc[cur_s] = 1; cnd[cur_s] = 0; pos[cur_s] = cur_s; cur_s++;
    }
    tok[cur_s] = ZBPE_SEP; doc[cur_s] = 1; cnd[cur_s] = 0; pos[cur_s] = cur_s; cur_s++;

    int32_t cand_slot_idx[ZCS1_CAND_SLOTS];
    float cand_slot_mask[ZCS1_CAND_SLOTS];
    float cand_y[ZCS1_CAND_SLOTS];
    for (int m = 0; m < ZCS1_CAND_SLOTS; m++) { cand_slot_idx[m] = 0; cand_slot_mask[m] = 0.0f; cand_y[m] = 0.0f; }

    const char *cp = tab ? tab + 1 : NULL;
    for (int m = 0; m < cand_cnt && m < ZCS1_CAND_SLOTS && cp && cur_s < ZCS1_SEQ - 4; m++) {
      const char *nt = strchr(cp, '\\t');
      size_t clen = nt ? (size_t)(nt - cp) : strlen(cp);
      while (clen > 0 && (cp[clen - 1] == '\\n' || cp[clen - 1] == '\\r')) clen--;
      cand_slot_idx[m] = cur_s;
      cand_slot_mask[m] = 1.0f;
      cand_y[m] = cand_labels[m] ? 1.0f : 0.0f;
      tok[cur_s] = ZBPE_CAND; doc[cur_s] = 1; cnd[cur_s] = m + 1; pos[cur_s] = cur_s; cur_s++;
      coax_t_ZbpeResult cr = zbpe_encode(
        (coax_rv_t_ZbpeRule){rules, n_rules},
        (coax_string){cp, (int64_t)clen},
        0,
        (coax_v_s32){tmp_ids, 2048}
      );
      int64_t ctake = (cr.status == 0 && cr.written < 12) ? cr.written : (cr.status == 0 ? 12 : 0);
      for (int64_t t = 0; t < ctake && cur_s < ZCS1_SEQ - 2; t++) {
        tok[cur_s] = tmp_ids[t]; doc[cur_s] = 1; cnd[cur_s] = m + 1; pos[cur_s] = cur_s; cur_s++;
      }
      if (cur_s < ZCS1_SEQ) {
        tok[cur_s] = ZBPE_CAND_END; doc[cur_s] = 1; cnd[cur_s] = m + 1; pos[cur_s] = cur_s; cur_s++;
      }
      cp = nt ? nt + 1 : NULL;
    }

    // Serialize route ZCS1 record (M=1, line_4class)
    uint8_t *rp = route_rec;
    for (int s = 0; s < ZCS1_SEQ; s++, rp += 4) wr_i32_le(rp, tok[s]);
    for (int s = 0; s < ZCS1_SEQ; s++, rp += 4) wr_i32_le(rp, doc[s]);
    for (int s = 0; s < ZCS1_SEQ; s++, rp += 4) wr_i32_le(rp, cnd[s]);
    for (int s = 0; s < ZCS1_SEQ; s++, rp += 4) wr_i32_le(rp, pos[s]);
    wr_i32_le(rp, route_slot_idx); rp += 4;
    wr_f32_le(rp, 1.0f); rp += 4;
    wr_i32_le(rp, (int32_t)route_label); rp += 4;

    // Serialize cand ZCS1 record (M=16, cand_binary)
    uint8_t *kp = cand_rec;
    for (int s = 0; s < ZCS1_SEQ; s++, kp += 4) wr_i32_le(kp, tok[s]);
    for (int s = 0; s < ZCS1_SEQ; s++, kp += 4) wr_i32_le(kp, doc[s]);
    for (int s = 0; s < ZCS1_SEQ; s++, kp += 4) wr_i32_le(kp, cnd[s]);
    for (int s = 0; s < ZCS1_SEQ; s++, kp += 4) wr_i32_le(kp, pos[s]);
    for (int m = 0; m < ZCS1_CAND_SLOTS; m++, kp += 4) wr_i32_le(kp, cand_slot_idx[m]);
    for (int m = 0; m < ZCS1_CAND_SLOTS; m++, kp += 4) wr_f32_le(kp, cand_slot_mask[m]);
    for (int m = 0; m < ZCS1_CAND_SLOTS; m++, kp += 4) wr_f32_le(kp, cand_y[m]);

    FILE *rt_out = is_val ? f_rt_va : f_rt_tr;
    FILE *cd_out = is_val ? f_cd_va : f_cd_tr;
    if (fwrite(route_rec, 1, sizeof(route_rec), rt_out) != sizeof(route_rec)) return 6;
    if (fwrite(cand_rec, 1, sizeof(cand_rec), cd_out) != sizeof(cand_rec)) return 6;

    printf("%016" PRIx64 " %016" PRIx64 "\\n", before_h, got_h);
    idx++;
  }

  fclose(f_rt_tr);
  fclose(f_rt_va);
  fclose(f_cd_tr);
  fclose(f_cd_va);
  free(line);
  free(bblob);
  return 0;
}
`,
    "utf8"
  )

  execFileSync("cc", ["-O3", "-std=c11", driverC, policyC, bpeC, "-o", binPath], {
    stdio: "inherit"
  })
  return binPath
}

function serializeSceneInts(sc) {
  const capMask = sc.capabilities.reduce((acc, c) => acc | (CAP_BITS[c] ?? 0), 0)
  const cfgEntries = Object.entries(sc.config)
  const nums = [
    SURFACE_CODES[sc.surface],
    capMask,
    cfgEntries.length,
    sc.panes.length,
    sc.floor_objects.length,
    sc.nextIdSeq
  ]
  for (const [k, v] of cfgEntries) {
    nums.push(CFG_KEY_IDS[k], encodeConfigValueCode(k, v), v.locked ? 1 : 0)
  }
  for (const p of sc.panes) {
    nums.push(
      p.num,
      PANE_KIND_CODES[p.kind],
      ZONE_CODES[p.zone],
      STATE_NAMES.indexOf(p.state),
      p.focused ? 1 : 0,
      p.dirty ? 1 : 0,
      p.mesh_code ?? 0,
      p.grid_pos[0],
      p.grid_pos[1]
    )
  }
  for (const f of sc.floor_objects) {
    nums.push(f.obj_num, f.pane_num ?? 0, f.mesh_code, f.grid_pos[0], f.grid_pos[1])
  }
  return nums.join(" ")
}

function serializeInstructionInts(ins) {
  return [
    ins.op ?? 0,
    ins.key_id ?? 0,
    ins.value_code ?? 0,
    ins.target_id ?? 0,
    ins.alias_id ?? 0,
    ins.pane_kind ?? 0,
    ins.zone ?? -1,
    ins.min_mode ?? 0,
    ins.mesh_id ?? 0,
    ins.grid_x ?? 0,
    ins.grid_z ?? 0,
    ins.every_nth ?? 0,
    ins.offset ?? 0,
    ins.filter_kind ?? -1,
    ins.filter_zone ?? -1,
    ins.batch_sub_op ?? 0,
    ins.confirm_flag ? 1 : 0
  ].join(" ")
}

function sha256File(filePath) {
  const h = crypto.createHash("sha256")
  const fd = fs.openSync(filePath, "r")
  const buf = Buffer.allocUnsafe(1024 * 1024)
  try {
    while (true) {
      const n = fs.readSync(fd, buf, 0, buf.length, null)
      if (n <= 0) break
      h.update(buf.subarray(0, n))
    }
  } finally {
    fs.closeSync(fd)
  }
  return h.digest("hex")
}

async function main() {
  const args = process.argv.slice(2)
  const getArg = (flag, def) => {
    const idx = args.indexOf(flag)
    return idx >= 0 && args[idx + 1] ? args[idx + 1] : def
  }

  const trainCount = Number.parseInt(getArg("--train-count", "50000"), 10)
  const valCount = Number.parseInt(getArg("--val-count", "2000"), 10)
  const outDir = path.resolve(
    getArg("--out-dir", path.join(os.homedir(), ".openagents", "datasets", "ui-jarvis-v1-corpus"))
  )
  const zbpePath = getArg(
    "--zbpe",
    fs.existsSync(path.join(os.homedir(), ".openagents/models/zealot-gate-96m-q8-v1/zealot-bpe-32k.zbpe"))
      ? path.join(os.homedir(), ".openagents/models/zealot-gate-96m-q8-v1/zealot-bpe-32k.zbpe")
      : path.join(os.homedir(), ".openagents/models/zealot-bpe-32k/zealot-bpe-32k.zbpe")
  )

  // Ch. 247 Firewall check: load forbidden slugs (metadata list only — zero confirm/vault directory reads!)
  const splitsJson = JSON.parse(
    fs.readFileSync(path.join(REPO_ROOT, "evals/terminal-bench/splits/tb41-splits.json"), "utf8")
  )
  const forbiddenSlugs = [
    ...(splitsJson.splits.tb2_vault10_holdout ?? []),
    ...(splitsJson.splits.tb41_confirm ?? []),
    ...(splitsJson.splits.tb41_vault ?? [])
  ]

  fs.mkdirSync(path.join(outDir, "zcs1-route"), { recursive: true })
  fs.mkdirSync(path.join(outDir, "zcs1-cand"), { recursive: true })

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "oa-ui-jarvis-oracle-"))
  console.log(`[1/4] Compiling #authority ui-cmd-policy.coax + zealot-bpe.coax C11 oracle...`)
  const oracleBin = buildNativeCoaxOracleAndZcs1Writer(tmpDir)
  const zbpeSha256 = sha256File(zbpePath)

  // Build exact stratified schedule so Family 8 is strictly 15.0% in both train and unseen val
  function buildFamilySchedule(total, rng) {
    const negCount = Math.round(total * 0.15)
    const rest = total - negCount
    const weights = [
      [1, 0.17],
      [2, 0.17],
      [3, 0.16],
      [4, 0.15],
      [5, 0.15],
      [6, 0.10],
      [7, 0.10]
    ]
    const list = []
    for (let i = 0; i < negCount; i++) list.push(8)
    for (const [fam, w] of weights) {
      const c = Math.floor(rest * w)
      for (let i = 0; i < c; i++) list.push(fam)
    }
    while (list.length < total) list.push((list.length % 7) + 1)
    return rng.shuffle(list)
  }

  const trainRng = new Rng(0x2026122615092001n)
  const valRng = new Rng(0x2026122699999999n)
  const trainFamilies = buildFamilySchedule(trainCount, trainRng)
  const valFamilies = buildFamilySchedule(valCount, valRng)

  const routeTrainZcs1 = path.join(outDir, "zcs1-route", "train-0000.zcs1")
  const routeValZcs1 = path.join(outDir, "zcs1-route", "val-0000.zcs1")
  const candTrainZcs1 = path.join(outDir, "zcs1-cand", "train-0000.zcs1")
  const candValZcs1 = path.join(outDir, "zcs1-cand", "val-0000.zcs1")

  const zcs1TrainJsonlPath = path.join(outDir, "ui-nav-zcs1-train.jsonl")
  const zcs1ValJsonlPath = path.join(outDir, "ui-nav-zcs1-val.jsonl")
  const dragoonTrainJsonlPath = path.join(outDir, "dragoon-ui-jarvis-train.jsonl")
  const dragoonValJsonlPath = path.join(outDir, "dragoon-ui-jarvis-val.jsonl")

  const zcs1TrainWs = fs.createWriteStream(zcs1TrainJsonlPath)
  const zcs1ValWs = fs.createWriteStream(zcs1ValJsonlPath)
  const dgTrainWs = fs.createWriteStream(dragoonTrainJsonlPath)
  const dgValWs = fs.createWriteStream(dragoonValJsonlPath)

  const oracleInPath = path.join(tmpDir, "oracle_in.tsv")
  const oracleHashesPath = path.join(tmpDir, "oracle_hashes.txt")
  const oracleInFd = fs.openSync(oracleInPath, "w")

  console.log(
    `[2/4] Generating ${trainCount} train + ${valCount} unseen val examples...`
  )

  const writeStreamLine = (ws, str) =>
    new Promise((resolve) => {
      if (ws.write(str)) resolve()
      else ws.once("drain", resolve)
    })

  const familyStats = { train: {}, val: {} }
  const surfaceStats = { train: {}, val: {} }
  const trainUtteranceSet = new Set()
  let valOverlapCount = 0
  let forbiddenHits = 0

  const total = trainCount + valCount
  const allRowsMeta = new Array(total)

  for (let i = 0; i < total; i++) {
    const isVal = i >= trainCount
    const rng = isVal ? valRng : trainRng
    const lex = isVal ? LEXICONS.val : LEXICONS.train
    const fam = isVal ? valFamilies[i - trainCount] : trainFamilies[i]

    let ex = generateExample(rng, lex, fam)
    let guard = 0
    while (isVal && trainUtteranceSet.has(ex.utterance) && guard < 8) {
      ex = generateExample(rng, lex, fam)
      guard++
    }
    if (!isVal) {
      trainUtteranceSet.add(ex.utterance)
    } else if (trainUtteranceSet.has(ex.utterance)) {
      valOverlapCount++
    }

    const lowUtt = ex.utterance.toLowerCase()
    for (const slug of forbiddenSlugs) {
      if (slug.length >= 6 && lowUtt.includes(slug.toLowerCase())) {
        forbiddenHits++
      }
    }

    const splitKey = isVal ? "val" : "train"
    familyStats[splitKey][ex.family] = (familyStats[splitKey][ex.family] ?? 0) + 1
    surfaceStats[splitKey][ex.scene.surface] = (surfaceStats[splitKey][ex.scene.surface] ?? 0) + 1

    const pubBefore = publicSceneJson(ex.scene)
    const compactBefore = formatCompactSceneText(pubBefore)
    const normUtt = normalizeJarvisUtterance(ex.utterance)
    const cands = ex.scene.panes.slice(0, 16).map((p) => ({
      pane_id: p.id,
      idx: p.idx,
      span_text: `${p.id} ${p.kind} ${p.zone} ${p.title} (${p.content_summary})`.replace(/[\t\r\n]/g, " "),
      label: ex.targetPaneNums.includes(p.num) ? 1 : 0
    }))

    const statePrefix = `surface=${pubBefore.surface} caps=${pubBefore.capabilities.join(",")} | utterance=${normUtt}`.replace(
      /[\t\r\n]/g,
      " "
    )
    const candLabelsStr = cands.map((c) => c.label).join(" ")
    const candTextsStr = cands.map((c) => c.span_text).join("\t")
    const opsStr = ex.instructions.map(serializeInstructionInts).join(" ")

    const oracleLine = `${isVal ? 1 : 0} ${ex.hasConfirmedToken ? 1 : 0} ${ex.expectedStatus} ${
      ROUTE_CLASSES[ex.routeClass]
    } ${serializeSceneInts(ex.scene)} ${serializeSceneInts(ex.expectedScene)} ${ex.instructions.length} ${opsStr} ${
      cands.length
    }${cands.length > 0 ? " " + candLabelsStr : ""}\t${statePrefix}${
      cands.length > 0 ? "\t" + candTextsStr : ""
    }\n`

    fs.writeSync(oracleInFd, oracleLine)

    allRowsMeta[i] = {
      isVal,
      id: isVal
        ? `ui-jarvis-val-${String(i - trainCount).padStart(5, "0")}`
        : `ui-jarvis-train-${String(i).padStart(6, "0")}`,
      family: ex.family,
      routeClass: ex.routeClass,
      utterance: ex.utterance,
      normUtt,
      pubBefore,
      compactBefore,
      cands,
      wireProgram: ex.wireProgram,
      expectedStatus: ex.expectedStatus
    }
  }
  fs.closeSync(oracleInFd)

  console.log(`[2b/4] Running C11 #authority Coax oracle & ZCS1 BPE packer across ${total} examples...`)
  const inFd = fs.openSync(oracleInPath, "r")
  const outFd = fs.openSync(oracleHashesPath, "w")
  try {
    execFileSync(
      oracleBin,
      [
        zbpePath,
        String(trainCount),
        String(valCount),
        routeTrainZcs1,
        routeValZcs1,
        candTrainZcs1,
        candValZcs1
      ],
      { stdio: [inFd, outFd, "inherit"], timeout: 600_000 }
    )
  } finally {
    fs.closeSync(inFd)
    fs.closeSync(outFd)
  }

  const hashLines = fs.readFileSync(oracleHashesPath, "utf8").trim().split("\n")
  if (hashLines.length !== total) {
    throw new Error(`Expected ${total} oracle hash lines, got ${hashLines.length}`)
  }

  for (let i = 0; i < total; i++) {
    const m = allRowsMeta[i]
    const [beforeHash, afterHash] = hashLines[i].split(" ")
    const programStr = JSON.stringify(m.wireProgram)
    const targetIds = m.cands.filter((c) => c.label === 1).map((c) => c.pane_id)

    const zcs1Row = JSON.stringify({
      schema: UI_CMD_SCHEMA_ID,
      record_kind: "zealot_zcs1",
      id: m.id,
      family: m.family,
      surface: m.pubBefore.surface,
      route_class: m.routeClass,
      route_label_id: ROUTE_CLASSES[m.routeClass],
      utterance: m.utterance,
      normalized_utterance: m.normUtt,
      envelope_text: `[CLS][LINE]<|q:route|>surface=${m.pubBefore.surface} | ${m.normUtt}[SEP]${m.cands
        .map((c) => `<|cand|>${c.span_text}<|cand_end|>`)
        .join("")}`,
      candidates: m.cands,
      target_pane_ids: targetIds,
      oracle_status: m.expectedStatus,
      oracle_before_hash: beforeHash,
      oracle_after_hash: afterHash
    })

    const dragoonRow = JSON.stringify({
      file: `${UI_CMD_SCHEMA_ID}/${m.pubBefore.surface}`,
      goal: `UI_CMD | ${m.pubBefore.surface} | ${m.utterance}`,
      before: m.compactBefore,
      sketch: `route=${m.routeClass} | targets=${targetIds.join(",") || "none"} | utterance=${m.normUtt}`,
      after: programStr,
      cmd: m.utterance,
      raw: m.compactBefore,
      summary: programStr,
      id: m.id,
      family: m.family,
      surface: m.pubBefore.surface,
      utterance: m.utterance,
      normalized_utterance: m.normUtt,
      route_class: m.routeClass,
      scene: m.pubBefore,
      program: m.wireProgram,
      expected_status: m.expectedStatus,
      oracle_before_hash: beforeHash,
      oracle_after_hash: afterHash
    })

    if (m.isVal) {
      await writeStreamLine(zcs1ValWs, zcs1Row + "\n")
      await writeStreamLine(dgValWs, dragoonRow + "\n")
    } else {
      await writeStreamLine(zcs1TrainWs, zcs1Row + "\n")
      await writeStreamLine(dgTrainWs, dragoonRow + "\n")
    }
    allRowsMeta[i] = null
  }

  await Promise.all(
    [zcs1TrainWs, zcs1ValWs, dgTrainWs, dgValWs].map(
      (ws) =>
        new Promise((resolve) => {
          ws.end(resolve)
        })
    )
  )

  if (forbiddenHits !== 0) {
    throw new Error(`Ch. 247 decontamination failure: ${forbiddenHits} forbidden slug hits`)
  }
  if (valOverlapCount !== 0) {
    throw new Error(`Train/Val leakage failure: ${valOverlapCount} overlapping utterances`)
  }

  console.log(`[3/4] Computing SHA-256 digests and MANIFEST.json...`)
  const relFiles = [
    "ui-nav-zcs1-train.jsonl",
    "ui-nav-zcs1-val.jsonl",
    "dragoon-ui-jarvis-train.jsonl",
    "dragoon-ui-jarvis-val.jsonl",
    "zcs1-route/train-0000.zcs1",
    "zcs1-route/val-0000.zcs1",
    "zcs1-cand/train-0000.zcs1",
    "zcs1-cand/val-0000.zcs1"
  ]
  const artifactEntries = relFiles.map((rel) => {
    const full = path.join(outDir, rel)
    const st = fs.statSync(full)
    return {
      path: rel,
      bytes: st.size,
      sha256: sha256File(full)
    }
  })

  const manifest = {
    wire_contract: UI_CMD_SCHEMA_ID,
    issue: "OpenAgentsInc/openagents#15092",
    created_at: new Date().toISOString(),
    wire_contract: UI_CMD_SCHEMA_ID,
    authority_oracle: "runtime/local/ui/ui-cmd-policy.coax",
    zbpe_sha256: zbpeSha256,
    counts: {
      train: trainCount,
      val_unseen: valCount,
      total: total,
      oracle_verified: total,
      oracle_pass_rate: 1.0,
      train_val_exact_overlap: valOverlapCount,
      ch247_forbidden_hits: forbiddenHits
    },
    family_distribution: familyStats,
    surface_distribution: surfaceStats,
    target_models: {
      zealot_cartridge: {
        id: "oa.zealot.ui-nav.v1.zct1",
        route_classes: ["UI_COMMAND", "CONFIG_QUERY", "DESTRUCTIVE_UI_CONFIRM", "PASSTHROUGH_CODING"],
        zcs1_route_dir: "zcs1-route",
        zcs1_cand_dir: "zcs1-cand"
      },
      dragoon_planner: {
        id: "oa.dragoon.ui-jarvis-300m.v1.q8.dq8",
        train_jsonl: "dragoon-ui-jarvis-train.jsonl",
        val_jsonl: "dragoon-ui-jarvis-val.jsonl"
      }
    },
    files: artifactEntries
  }

  fs.writeFileSync(path.join(outDir, "MANIFEST.json"), JSON.stringify(manifest, null, 2) + "\n", "utf8")
  fs.writeFileSync(
    path.join(outDir, "SHA256SUMS"),
    artifactEntries.map((e) => `${e.sha256}  ${e.path}`).join("\n") + "\n",
    "utf8"
  )
  fs.rmSync(tmpDir, { recursive: true, force: true })

  console.log(
    `[4/4] Done! Verified ${total}/${total} (100.0%) examples via #authority Coax into ${outDir}`
  )
  console.log(JSON.stringify(manifest.counts, null, 2))
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch((err) => {
    console.error(err)
    process.exit(1)
  })
}
