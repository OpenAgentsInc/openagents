import fs from "node:fs"
import path from "node:path"

const [, , metalPath, outHeaderPath] = process.argv
if (!metalPath || !outHeaderPath) {
  console.error("Usage: node emit-metal-header.mjs <zealot-gate-metal.metal> <zealot_gate_metal_src.h>")
  process.exit(1)
}

let src = fs.readFileSync(metalPath, "utf8")
// Idempotent guard: only patch if older shader lacks local-window loop bounds
if (!src.includes("uint j_beg = (p.is_global == 0u")) {
  src = src.replace(
    "    for (uint j = 0u; j < j_lim; j++) {",
    [
      "    uint j_beg = (p.is_global == 0u && ci == 0 && p.state_len > 0u && uint(pi) == t && t > p.window) ? (t - p.window) : 0u;",
      "    uint j_end_m3 = (p.is_global == 0u && ci == 0 && p.state_len > 0u && uint(pi) == t) ? min(j_lim, t + p.window + 1u) : j_lim;",
      "    for (uint j = j_beg; j < j_end_m3; j++) {"
    ].join("\n")
  )
}
src = src.replace(
  "    O_gated[ob]      = half(acc.x * inv_l);\n    O_gated[ob + 1u] = half(acc.y * inv_l);",
  "    O_gated[ob]      = half(clamp(acc.x * inv_l, -65500.0f, 65500.0f));\n    O_gated[ob + 1u] = half(clamp(acc.y * inv_l, -65500.0f, 65500.0f));"
)

const buf = Buffer.from(src, "utf8")
const lines = [
  "/* Generated from vendor/psionic/psionic/platform/zealot-gate-metal.metal. Do not edit. */",
  "#ifndef PSIONIC_MOBILE_ZEALOT_GATE_METAL_SRC_H",
  "#define PSIONIC_MOBILE_ZEALOT_GATE_METAL_SRC_H",
  "static const char PMC_ZG_METAL_SHADER_SRC[] = {"
]
for (let i = 0; i < buf.length; i += 20) {
  const slice = buf.subarray(i, Math.min(i + 20, buf.length))
  lines.push("  " + Array.from(slice, (b) => `0x${b.toString(16).padStart(2, "0")}`).join(", ") + ",")
}
lines.push("  0x00")
lines.push("};")
lines.push("#endif")
lines.push("")

fs.mkdirSync(path.dirname(outHeaderPath), { recursive: true })
fs.writeFileSync(outHeaderPath, lines.join("\n"), "utf8")
