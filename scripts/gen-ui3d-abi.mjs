#!/usr/bin/env node
/**
 * Workstream 1 (#15157): Single-Source C11 / Metal / WGSL ABI Header Generator
 * & Drift Checker (modeled on Blood `pkg/ui/gpu/abi.blood` + `gpu_abi_tests.blood`).
 *
 * Parses canonical `@repr(C)` structs directly from Coax sources:
 *   - vendor/coax/coax/lib/ui_core/backend/gpu.coax
 *   - runtime/local/ui/ui3d/frame_emit.coax
 *   - runtime/local/ui/ui3d/tokens.coax
 *   - (and optional future v2 modules: slab_v2.coax, clip_table.coax, gpu_ext.coax)
 *
 * Enforces:
 *   1. Zero `bool` fields (E0707)
 *   2. Strict `nopad` (zero implicit inter-field or tail padding)
 *   3. Exact byte size, alignment, and per-field `offsetof` assertions
 *
 * Emits:
 *   - runtime/local/ui/ui3d/generated/coalesce_ui3d_abi_asserts.h
 *   - runtime/local/ui/ui3d/generated/coalesce_ui3d_types.metal.inc
 *   - runtime/local/ui/ui3d/generated/coalesce_ui3d_types.wgsl.inc
 *
 * Usage:
 *   node scripts/gen-ui3d-abi.mjs          # regenerate headers
 *   node scripts/gen-ui3d-abi.mjs --check  # fail (exit 1) on any 1-byte drift
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { dirname, join, resolve } from "node:path"
import { fileURLToPath } from "node:url"

const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = resolve(SCRIPT_DIR, "..")
const OUT_DIR = join(REPO_ROOT, "runtime/local/ui/ui3d/generated")
const CHECK_MODE = process.argv.includes("--check")

const SOURCE_FILES = [
  "vendor/coax/coax/lib/ui_core/backend/gpu.coax",
  "runtime/local/ui/ui3d/frame_emit.coax",
  "runtime/local/ui/ui3d/tokens.coax",
  "runtime/local/ui/ui3d/slab_v2.coax",
  "runtime/local/ui/ui3d/clip_table.coax",
  "runtime/local/ui/ui3d/gpu_ext.coax",
  "runtime/local/ui/ui3d/shaders/hud_frost.coax",
]

/** Map of Coax struct -> C11 bridge typedef name in `coalesce-ui3d-core-bridge.h` (if mirrored). */
const BRIDGE_TYPEDEFS = {
  Ui3dInstance: "cui3d_core_instance_t",
  InputAirlockRect: "cui3d_core_airlock_rect_t",
  A11yNodeRect: "cui3d_core_a11y_node_t",
  GpuDrawSlabHeader: "cui3d_core_slab_header_t",
  Ui3dPalette: "cui3d_palette_t",
  Ui3dTextRun: "cui3d_text_run_t",
  Ui3dHitRect: "cui3d_hit_rect_t",
  Ui3dFrameCursors: "cui3d_frame_cursors_t",
  Ui3dInputEvent: "cui3d_input_event_t",
  Ui3dAction: "cui3d_ui_action_t",
}

/** Structs that are NOT bridged in `coalesce-ui3d-core-bridge.h` (or not in `coalesce_ui3d_desktop.h`). */
const C11_CORE_ASSERTS = [
  "Ui3dInstance",
  "InputAirlockRect",
  "A11yNodeRect",
  "GpuDrawSlabHeader",
  "Ui3dPalette",
  "Ui3dTextRun",
  "Ui3dHitRect",
  "Ui3dFrameCursors",
  "Ui3dInputEvent",
  "Ui3dAction",
]

/** Structs emitted into Metal & WGSL shader type headers (GPU-shared). */
const GPU_SHADER_STRUCTS = [
  "ThemeGpuGlobals",
  "Ui3dInstance",
  "GlyphQuadInstance",
  "StrokeInstance",
  "TriInstance",
  "ImageInstance",
  "ClipRect",
  "HudFrostQuad",
]

const PRIMITIVE_INFO = {
  f32: { size: 4, cAlign: 4, gpuAlign: 4, metal: "float", wgsl: "f32" },
  u32: { size: 4, cAlign: 4, gpuAlign: 4, metal: "uint", wgsl: "u32" },
  s32: { size: 4, cAlign: 4, gpuAlign: 4, metal: "int", wgsl: "i32" },
  u64: { size: 8, cAlign: 8, gpuAlign: 8, metal: "ulong", wgsl: null },
  V2: { size: 8, cAlign: 4, gpuAlign: 8, metal: "float2", wgsl: "vec2<f32>" },
  V3: { size: 12, cAlign: 4, gpuAlign: 16, metal: "float3", wgsl: "vec3<f32>" },
  V4: { size: 16, cAlign: 4, gpuAlign: 16, metal: "float4", wgsl: "vec4<f32>" },
  U4: { size: 16, cAlign: 4, gpuAlign: 16, metal: "uint4", wgsl: "vec4<u32>" },
}

function parseStructsFromCoax(relPath, structs) {
  const fullPath = join(REPO_ROOT, relPath)
  if (!existsSync(fullPath)) return
  const src = readFileSync(fullPath, "utf8")
  const structRe = /^([A-Za-z_][A-Za-z0-9_]*)\s*::\s*struct\s*\{([\s\S]*?)^\}/gm
  let m
  while ((m = structRe.exec(src)) !== null) {
    const name = m[1]
    const body = m[2]
    const fields = []
    for (const rawLine of body.split("\n")) {
      const line = rawLine.replace(/\/\/.*$/, "").trim()
      if (!line) continue
      const fm = /^([A-Za-z_][A-Za-z0-9_]*)\s*:\s*([A-Za-z0-9_]+)\s*;?$/.exec(line)
      if (!fm) continue
      fields.push({ name: fm[1], type: fm[2] })
    }
    structs.set(name, { name, source: relPath, fields })
  }
}

function alignUp(off, align) {
  const rem = off % align
  return rem === 0 ? off : off + (align - rem)
}

function resolveType(typeName, structs, mode) {
  if (typeName === "bool") {
    throw new Error(`E0707 violation: forbidden 'bool' field in GPU/bridge ABI struct`)
  }
  if (PRIMITIVE_INFO[typeName]) {
    const p = PRIMITIVE_INFO[typeName]
    return { size: p.size, align: mode === "c11" ? p.cAlign : p.gpuAlign, metal: p.metal, wgsl: p.wgsl }
  }
  const nested = structs.get(typeName)
  if (!nested) {
    throw new Error(`Unknown ABI field type: ${typeName}`)
  }
  const layout = computeLayout(nested, structs, mode)
  return { size: layout.size, align: layout.align, metal: typeName, wgsl: typeName }
}

function computeLayout(def, structs, mode) {
  let offset = 0
  let maxAlign = 1
  let padBytes = 0
  const fieldLayouts = []

  for (const f of def.fields) {
    const ti = resolveType(f.type, structs, mode)
    const aligned = alignUp(offset, ti.align)
    padBytes += aligned - offset
    fieldLayouts.push({
      name: f.name,
      type: f.type,
      offset: aligned,
      size: ti.size,
      align: ti.align,
      metal: ti.metal,
      wgsl: ti.wgsl,
    })
    offset = aligned + ti.size
    if (ti.align > maxAlign) maxAlign = ti.align
  }

  const finalSize = alignUp(offset, maxAlign)
  padBytes += finalSize - offset
  return { size: finalSize, align: maxAlign, padBytes, fields: fieldLayouts }
}

function generateC11Asserts(structs) {
  const lines = [
    "// Firm reason: 6 (Auto-generated C11 _Static_assert ABI parity header derived from Coax @repr(C) structs; do not edit by hand — run `node scripts/gen-ui3d-abi.mjs`).",
    "#ifndef COALESCE_UI3D_ABI_ASSERTS_H",
    "#define COALESCE_UI3D_ABI_ASSERTS_H",
    "",
    "#include <stddef.h>",
    "#include <stdint.h>",
    "",
    "// Generated from single-source Coax definitions (`gpu.coax`, `frame_emit.coax`, `tokens.coax`).",
    "// Every struct below is verified strict-nopad (0 implicit holes, 0 tail padding, 0 bool fields).",
    "",
    "_Static_assert(sizeof(cui3d_core_v4_t) == 16, \"V4: bridge size == 16 B\");",
    "_Static_assert(sizeof(coax_t_V4) == 16, \"V4: coax size == 16 B\");",
    "_Static_assert(_Alignof(cui3d_core_v4_t) == 4, \"V4: bridge align == 4 B\");",
    "_Static_assert(_Alignof(coax_t_V4) == 4, \"V4: coax align == 4 B\");",
    "",
  ]

  for (const name of C11_CORE_ASSERTS) {
    const def = structs.get(name)
    if (!def) throw new Error(`Missing required Coax struct ${name}`)
    const layout = computeLayout(def, structs, "c11")
    if (layout.padBytes !== 0) {
      throw new Error(`Strict nopad violation in C11 layout for ${name}: ${layout.padBytes} pad bytes`)
    }
    const bridgeTy = BRIDGE_TYPEDEFS[name]
    const coaxTy = `coax_t_${name}`
    const hasCoaxTy = name !== "Ui3dInputEvent" // Ui3dInputEvent is not referenced in desktop.h root exports

    lines.push(`// ${name} (${def.source}): ${layout.size} B, align ${layout.align} B, 0 pad bytes`)
    lines.push(`_Static_assert(sizeof(${bridgeTy}) == ${layout.size}, "${name}: bridge size == ${layout.size} B");`)
    lines.push(`_Static_assert(_Alignof(${bridgeTy}) == ${layout.align}, "${name}: bridge align == ${layout.align} B");`)
    if (hasCoaxTy) {
      lines.push(`_Static_assert(sizeof(${coaxTy}) == ${layout.size}, "${name}: coax size == ${layout.size} B");`)
      lines.push(`_Static_assert(_Alignof(${coaxTy}) == ${layout.align}, "${name}: coax align == ${layout.align} B");`)
    }
    for (const fl of layout.fields) {
      lines.push(
        `_Static_assert(offsetof(${bridgeTy}, ${fl.name}) == ${fl.offset}, "${name}.${fl.name}: bridge offset == ${fl.offset}");`
      )
      if (hasCoaxTy) {
        lines.push(
          `_Static_assert(offsetof(${coaxTy}, ${fl.name}) == ${fl.offset}, "${name}.${fl.name}: coax offset == ${fl.offset}");`
        )
      }
    }
    lines.push("")
  }

  lines.push("#endif // COALESCE_UI3D_ABI_ASSERTS_H")
  lines.push("")
  return lines.join("\n")
}

function generateMetalHeader(structs) {
  const lines = [
    "// Firm reason: 6 (Auto-generated Metal GPU ABI struct header derived from single-source Coax definitions; do not edit by hand — run `node scripts/gen-ui3d-abi.mjs`).",
    "#ifndef COALESCE_UI3D_TYPES_METAL_INC",
    "#define COALESCE_UI3D_TYPES_METAL_INC",
    "#include <metal_stdlib>",
    "using namespace metal;",
    "",
  ]

  for (const name of GPU_SHADER_STRUCTS) {
    const def = structs.get(name)
    if (!def) continue
    const layout = computeLayout(def, structs, "gpu")
    if (layout.padBytes !== 0) {
      throw new Error(`Strict nopad violation in Metal layout for ${name}: ${layout.padBytes} pad bytes`)
    }
    lines.push(`// ${name} (${def.source}): ${layout.size} B, align ${layout.align} B, 0 pad bytes`)
    lines.push(`struct ${name} {`)
    for (const fl of layout.fields) {
      lines.push(`    ${fl.metal} ${fl.name};`)
    }
    lines.push(`};`)
    lines.push(`static_assert(sizeof(${name}) == ${layout.size}, "${name}: size");`)
    lines.push(`static_assert(alignof(${name}) == ${layout.align}, "${name}: align");`)
    for (const fl of layout.fields) {
      lines.push(`static_assert(__builtin_offsetof(${name}, ${fl.name}) == ${fl.offset}, "${name}.${fl.name}: offset");`)
    }
    lines.push("")
  }

  lines.push("#endif // COALESCE_UI3D_TYPES_METAL_INC")
  lines.push("")
  return lines.join("\n")
}

function generateWgslHeader(structs) {
  const lines = [
    "// Firm reason: 6 (Auto-generated WGSL GPU ABI struct definitions & byte-stride constants derived from single-source Coax definitions; do not edit by hand — run `node scripts/gen-ui3d-abi.mjs`).",
    "",
  ]

  for (const name of GPU_SHADER_STRUCTS) {
    const def = structs.get(name)
    if (!def) continue
    const layout = computeLayout(def, structs, "gpu")
    if (layout.padBytes !== 0) {
      throw new Error(`Strict nopad violation in WGSL layout for ${name}: ${layout.padBytes} pad bytes`)
    }
    const constName = name.replace(/([a-z0-9])([A-Z])/g, "$1_$2").toUpperCase()
    lines.push(`// ${name} (${def.source}): ${layout.size} B, align ${layout.align} B, 0 pad bytes`)
    lines.push(`const ${constName}_STRIDE_BYTES: u32 = ${layout.size}u;`)
    lines.push(`struct ${name} {`)
    for (const fl of layout.fields) {
      if (!fl.wgsl) {
        throw new Error(`Struct ${name}.${fl.name} uses non-WGSL type ${fl.type}`)
      }
      lines.push(`    ${fl.name}: ${fl.wgsl}, // offset ${fl.offset} (${fl.size} B)`)
    }
    lines.push(`};`)
    lines.push("")
  }

  return lines.join("\n")
}

const structs = new Map()
for (const rel of SOURCE_FILES) {
  parseStructsFromCoax(rel, structs)
}

const outputs = new Map([
  [join(OUT_DIR, "coalesce_ui3d_abi_asserts.h"), generateC11Asserts(structs)],
  [join(OUT_DIR, "coalesce_ui3d_types.metal.inc"), generateMetalHeader(structs)],
  [join(OUT_DIR, "coalesce_ui3d_types.wgsl.inc"), generateWgslHeader(structs)],
])

if (CHECK_MODE) {
  let failed = false
  for (const [path, expected] of outputs) {
    if (!existsSync(path)) {
      console.error(`ABI DRIFT: missing generated file ${path}`)
      failed = true
      continue
    }
    const actual = readFileSync(path, "utf8")
    if (actual !== expected) {
      console.error(`ABI DRIFT: ${path} is out of date — run \`node scripts/gen-ui3d-abi.mjs\``)
      failed = true
    }
  }
  if (failed) process.exit(1)
  console.log(`UI3D ABI parity OK (${outputs.size} generated headers verified against Coax sources).`)
} else {
  mkdirSync(OUT_DIR, { recursive: true })
  for (const [path, content] of outputs) {
    writeFileSync(path, content, "utf8")
    console.log(`Wrote ${path} (${content.length} B)`)
  }
}
