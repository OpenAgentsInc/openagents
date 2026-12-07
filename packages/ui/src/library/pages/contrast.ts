/** WCAG 2 contrast between two computed CSS colours. Used by the Colour page. */

type Rgb = readonly [number, number, number]

/** Parses the forms `getComputedStyle` returns for a custom property: hex, `rgb()` and `rgba()`. */
export const parseColor = (value: string): Rgb | undefined => {
  const text = value.trim().toLowerCase()
  const hex = /^#([0-9a-f]{3}|[0-9a-f]{6})(?:[0-9a-f]{2})?$/.exec(text)?.[1]
  if (hex !== undefined) {
    const full = hex.length === 3 ? [...hex].map((digit) => digit + digit).join("") : hex
    return [0, 2, 4].map((at) => Number.parseInt(full.slice(at, at + 2), 16)) as unknown as Rgb
  }
  const parts = /^rgba?\(([^)]+)\)$/.exec(text)?.[1]?.split(/[\s,/]+/).filter((part) => part !== "")
  if (parts !== undefined && parts.length >= 3) {
    const channels = parts.slice(0, 3).map(Number)
    if (channels.every((channel) => Number.isFinite(channel))) return channels as unknown as Rgb
  }
  return undefined
}

const luminance = ([r, g, b]: Rgb): number => {
  const linear = (channel: number): number => {
    const unit = channel / 255
    return unit <= 0.04045 ? unit / 12.92 : ((unit + 0.055) / 1.055) ** 2.4
  }
  return 0.2126 * linear(r) + 0.7152 * linear(g) + 0.0722 * linear(b)
}

/** The contrast ratio, from 1 to 21, or `undefined` when either colour can't be parsed. */
export const contrastRatio = (foreground: string, background: string): number | undefined => {
  const fg = parseColor(foreground)
  const bg = parseColor(background)
  if (fg === undefined || bg === undefined) return undefined
  const a = luminance(fg)
  const b = luminance(bg)
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05)
}

export const formatRatio = (ratio: number | undefined): string =>
  ratio === undefined ? "" : `${ratio.toFixed(1)}:1`
