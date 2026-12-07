#!/usr/bin/env node
// Generates the OpenAgents mark (the power symbol) as SVG from exact geometry.
// Spec: docs/design/MARK.md. No dependencies.
//
//   node scripts/generate-mark.mjs                       # glyph, 64 px, stdout
//   node scripts/generate-mark.mjs --variant tile --size 512 --out mark.svg
//   node scripts/generate-mark.mjs --variant glyph --outline --color "#F5F5F7"
//   node scripts/generate-mark.mjs --all docs/design/mark  # the standard set
//   node scripts/generate-mark.mjs --rasterize             # regenerate desktop & iOS PNG/ICNS app icons

import { execFileSync } from "node:child_process"
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join, resolve } from "node:path"
import { fileURLToPath } from "node:url"

// ---------------------------------------------------------------------------
// Geometry. All values are in units of a 64-unit square. Do not change them
// without changing docs/design/MARK.md in the same commit.
// ---------------------------------------------------------------------------
export const MARK = Object.freeze({
  box: 64, // the square the mark is drawn in
  cx: 32, // horizontal centre of ring and bar
  ringRadius: 18, // centre-line radius of the ring
  stroke: 5, // stroke width of ring and bar, round caps
  gapHalfWidth: 10, // half the chord between the ring's two ends
  gapY: 18, // y of the ring's two ends
  barTop: 10, // y of the bar's top centre point
  barBottom: 32, // y of the bar's bottom centre point
  tileRadius: 14, // corner radius of the tile
  tileFill: "#000000",
  ink: "#FFFFFF"
})

// Derived values.
const rise = Math.sqrt(MARK.ringRadius ** 2 - MARK.gapHalfWidth ** 2) // √224
export const DERIVED = Object.freeze({
  cy: MARK.gapY + rise, // 32.96663
  gapHalfAngleDeg: (Math.asin(MARK.gapHalfWidth / MARK.ringRadius) * 180) / Math.PI, // 33.749
  ringSweepDeg: 360 - (2 * Math.asin(MARK.gapHalfWidth / MARK.ringRadius) * 180) / Math.PI, // 292.502
  barLength: MARK.barBottom - MARK.barTop, // 22
  inkTop: MARK.barTop - MARK.stroke / 2, // 7.5
  inkBottom: MARK.gapY + rise + MARK.ringRadius + MARK.stroke / 2, // 53.46663
  inkLeft: MARK.cx - MARK.ringRadius - MARK.stroke / 2, // 11.5
  inkRight: MARK.cx + MARK.ringRadius + MARK.stroke / 2 // 52.5
})

const n = (v) => String(Math.round(v * 1000) / 1000)

// Stroked form: two open paths with round caps. This is the canonical drawing.
export const strokePaths = () => {
  const { cx, ringRadius: r, gapHalfWidth: g, gapY, barTop, barBottom } = MARK
  return {
    ring: `M${n(cx - g)} ${n(gapY)}a${n(r)} ${n(r)} 0 1 0 ${n(2 * g)} 0`,
    bar: `M${n(cx)} ${n(barTop)}v${n(barBottom - barTop)}`
  }
}

// Outlined form: the same shapes as closed, filled paths. Use it where strokes
// aren't supported (icon fonts, some native vector formats, cutting, embossing).
export const outlinePaths = (stroke = MARK.stroke) => {
  const { cx, ringRadius: r, gapHalfWidth: g, gapY, barTop, barBottom } = MARK
  const cy = DERIVED.cy
  const h = stroke / 2
  const ro = r + h
  const ri = r - h
  const scale = (px, py, k) => [cx + ((px - cx) * k) / r, cy + ((py - cy) * k) / r]
  const [aox, aoy] = scale(cx - g, gapY, ro)
  const [aix, aiy] = scale(cx - g, gapY, ri)
  const [box, boy] = scale(cx + g, gapY, ro)
  const [bix, biy] = scale(cx + g, gapY, ri)
  const ring =
    `M${n(aox)} ${n(aoy)}` +
    `A${n(ro)} ${n(ro)} 0 1 0 ${n(box)} ${n(boy)}` + // outer edge, through the bottom
    `A${n(h)} ${n(h)} 0 0 0 ${n(bix)} ${n(biy)}` + // round cap at the right end
    `A${n(ri)} ${n(ri)} 0 1 1 ${n(aix)} ${n(aiy)}` + // inner edge, back
    `A${n(h)} ${n(h)} 0 0 0 ${n(aox)} ${n(aoy)}Z` // round cap at the left end
  const bar =
    `M${n(cx - h)} ${n(barTop)}` +
    `A${n(h)} ${n(h)} 0 0 1 ${n(cx + h)} ${n(barTop)}` +
    `V${n(barBottom)}` +
    `A${n(h)} ${n(h)} 0 0 1 ${n(cx - h)} ${n(barBottom)}Z`
  return { ring, bar }
}

/**
 * @param {object} o
 * @param {"glyph"|"tile"} [o.variant] glyph: the symbol alone. tile: on the black rounded square.
 * @param {number} [o.size] rendered width and height in px
 * @param {string} [o.color] ink colour; glyph defaults to currentColor
 * @param {string} [o.background] tile fill
 * @param {boolean} [o.outline] emit filled paths instead of strokes
 * @param {number} [o.stroke] stroke width in 64-unit space (default 5)
 * @param {number} [o.tileRadius] tile corner radius in 64-unit space (0 for a full-bleed square)
 * @param {string} [o.title] accessible name; omitted means decorative
 */
export const markSvg = (o = {}) => {
  const variant = o.variant ?? "glyph"
  const size = o.size ?? 64
  const stroke = o.stroke ?? MARK.stroke
  const ink = o.color ?? (variant === "tile" ? MARK.ink : "currentColor")
  const a11y = o.title
    ? ` role="img" aria-label="${o.title}"`
    : ` aria-hidden="true"`
  const tile =
    variant === "tile"
      ? `<rect width="${MARK.box}" height="${MARK.box}" rx="${n(o.tileRadius ?? MARK.tileRadius)}" fill="${o.background ?? MARK.tileFill}"/>`
      : ""
  let body
  if (o.outline) {
    const p = outlinePaths(stroke)
    body = `<path d="${p.ring}${p.bar}" fill="${ink}"/>`
  } else {
    const p = strokePaths()
    const s = `fill="none" stroke="${ink}" stroke-width="${n(stroke)}" stroke-linecap="round"`
    body = `<path d="${p.ring}" ${s}/><path d="${p.bar}" ${s}/>`
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${MARK.box} ${MARK.box}" width="${size}" height="${size}"${a11y}>${tile}${body}</svg>\n`
}

// The stroke to pass so the mark renders with a given stroke in px at a given size.
export const strokeForPx = (px, size) => (px * MARK.box) / size

/**
 * macOS app icon SVG: 1024-px canvas with Apple HIG ~80.5% rounded squircle tile
 * centered inside a transparent 10% safe-area margin so Dock/Finder icons match macOS shape.
 */
export const macAppIconSvg = (size = 1024) => {
  const p = strokePaths()
  const s = `fill="none" stroke="${MARK.ink}" stroke-width="${n(MARK.stroke)}" stroke-linecap="round"`
  const tileInset = 6.2
  const tileScale = (MARK.box - tileInset * 2) / MARK.box
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${MARK.box} ${MARK.box}" width="${size}" height="${size}">` +
    `<g transform="translate(${n(tileInset)} ${n(tileInset)}) scale(${n(tileScale)})">` +
    `<rect width="${MARK.box}" height="${MARK.box}" rx="${n(MARK.tileRadius)}" fill="${MARK.tileFill}"/>` +
    `<path d="${p.ring}" ${s}/><path d="${p.bar}" ${s}/>` +
    `</g></svg>\n`
  )
}

const rasterizeAppIcons = () => {
  const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..")
  const tmp = mkdtempSync(join(tmpdir(), "oa-mark-raster-"))
  try {
    const macSvg = join(tmp, "mac-icon.svg")
    const iosSvg = join(tmp, "ios-icon.svg")
    writeFileSync(macSvg, macAppIconSvg(1024))
    writeFileSync(iosSvg, markSvg({ variant: "tile", tileRadius: 0, size: 1024 }))

    const renderPng = (svgPath, outPng, px) => {
      mkdirSync(dirname(outPng), { recursive: true })
      execFileSync("rsvg-convert", ["-w", String(px), "-h", String(px), svgPath, "-o", outPng])
    }

    // iOS 1024x1024 full-bleed black tile (iOS applies rounding mask automatically)
    const iosIcon = join(repoRoot, "apps/ios/OpenAgents/Assets.xcassets/AppIcon.appiconset/AppIcon.png")
    renderPng(iosSvg, iosIcon, 1024)

    // Desktop PNG icons (rounded macOS squircle tile)
    const desktopRes = join(repoRoot, "apps/desktop/resources")
    const desktopPng = join(desktopRes, "OpenAgents.png")
    renderPng(macSvg, desktopPng, 1024)
    copyFileSync(desktopPng, join(desktopRes, "icons/icon.png"))

    for (const px of [16, 32, 48, 64, 128, 256, 512]) {
      renderPng(macSvg, join(desktopRes, `icons/${px}x${px}.png`), px)
    }

    // macOS .iconset -> .icns via iconutil
    const iconsetDir = join(tmp, "OpenAgents.iconset")
    mkdirSync(iconsetDir, { recursive: true })
    const icnsEntries = [
      ["icon_16x16.png", 16],
      ["icon_16x16@2x.png", 32],
      ["icon_32x32.png", 32],
      ["icon_32x32@2x.png", 64],
      ["icon_128x128.png", 128],
      ["icon_128x128@2x.png", 256],
      ["icon_256x256.png", 256],
      ["icon_256x256@2x.png", 512],
      ["icon_512x512.png", 512],
      ["icon_512x512@2x.png", 1024]
    ]
    for (const [name, px] of icnsEntries) {
      renderPng(macSvg, join(iconsetDir, name), px)
    }
    const desktopIcns = join(desktopRes, "OpenAgents.icns")
    execFileSync("iconutil", ["-c", "icns", iconsetDir, "-o", desktopIcns])
    copyFileSync(desktopIcns, join(desktopRes, "icons/icon.icns"))
    console.log("Rasterized iOS AppIcon.png + Desktop PNG/ICNS app icons from MARK.md geometry")
  } finally {
    rmSync(tmp, { recursive: true, force: true })
  }
}

// ---------------------------------------------------------------------------
// CLI
// ---------------------------------------------------------------------------
const isMain = process.argv[1] && import.meta.url.endsWith(process.argv[1].split("/").pop())
if (isMain) {
  const args = process.argv.slice(2)
  const flag = (name) => {
    const i = args.indexOf(`--${name}`)
    return i === -1 ? undefined : args[i + 1]
  }
  const has = (name) => args.includes(`--${name}`)

  if (has("all")) {
    const dir = flag("all")
    mkdirSync(dir, { recursive: true })
    const files = {
      "openagents-mark.svg": markSvg({ variant: "tile", title: "OpenAgents" }),
      "openagents-mark-glyph.svg": markSvg({ title: "OpenAgents" }),
      "openagents-mark-glyph-outline.svg": markSvg({ outline: true, title: "OpenAgents" }),
      "openagents-mark-full-bleed.svg": markSvg({ variant: "tile", tileRadius: 0, size: 1024 }),
      "openagents-mark-icon-24.svg": markSvg({ size: 24, stroke: strokeForPx(1.5, 24) })
    }
    for (const s of [16, 32, 48, 64, 128, 180, 192, 256, 512, 1024]) {
      files[`openagents-mark-${s}.svg`] = markSvg({ variant: "tile", size: s })
    }
    for (const [name, svg] of Object.entries(files)) writeFileSync(join(dir, name), svg)
    console.log(`wrote ${Object.keys(files).length} files to ${dir}`)
  } else if (has("rasterize")) {
    rasterizeAppIcons()
  } else if (has("spec")) {
    console.log(JSON.stringify({ MARK, DERIVED }, null, 2))
  } else {
    const svg = markSvg({
      variant: flag("variant"),
      size: flag("size") ? Number(flag("size")) : undefined,
      color: flag("color"),
      background: flag("background"),
      outline: has("outline"),
      stroke: flag("stroke") ? Number(flag("stroke")) : undefined,
      tileRadius: flag("tile-radius") ? Number(flag("tile-radius")) : undefined,
      title: flag("title")
    })
    const out = flag("out")
    if (out) writeFileSync(out, svg)
    else process.stdout.write(svg)
  }
}
