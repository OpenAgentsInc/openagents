/**
 * Matrix-style printable ASCII code rain canvas renderer for `/psionic-code`.
 *
 * Strictly printable ASCII glyphs (`0x21..0x7E`) rendered in Darklit's monochrome
 * black/white ladder paired with Psionic Code's electric blue spectrum read from
 * `--oa-psionic-*` CSS tokens. Pre-warms deterministically so frame 0 renders a
 * full, balanced field immediately (including under `prefers-reduced-motion`).
 */
import { Effect, Stream } from "effect"
import { Mount } from "effect/ui"

interface MatrixPalette {
  readonly voidBg: string
  readonly inkPrimary: string
  readonly inkBody: string
  readonly inkMuted: string
  readonly inkFaint: string
  readonly psiVoid: string
  readonly psiSapphire: string
  readonly psiElectric: string
  readonly psiAccent: string
  readonly psiCyan: string
  readonly psiPlasma: string
  readonly psiCore: string
}

interface MatrixStream {
  readonly colIdx: number
  headRow: number
  speedRowsPerSec: number
  trailLen: number
  electric: boolean
  seed: number
  snippetOffset: number
  snippetIdx: number
}

const ASCII_GLYPHS = "01/:;+-=*<>[]{}()#$%&~^_|.0123456789abcdef"

const ASCII_CODE_TOKENS: ReadonlyArray<string> = [
  "psi",
  "0x3b",
  "fn()",
  "=>io",
  "::ok",
  "mcp",
  "git",
  "diff",
  "tok",
  "run",
  "sh",
  "tty",
  "ctx",
  "ast",
  "rpc",
  "eff",
  "cfg",
  "sys",
  "0101",
  ">>0x",
  "tui",
  "eval"
]

const CELL_W = 14
const CELL_H = 18

const nextRand = (state: { value: number }): number => {
  state.value = (Math.imul(state.value, 1664525) + 1013904223) >>> 0
  return state.value / 4294967296
}

const readCssVar = (styles: CSSStyleDeclaration, name: string, fallback: string): string => {
  const val = styles.getPropertyValue(name).trim()
  return val.length > 0 ? val : fallback
}

const readPalette = (el: HTMLElement): MatrixPalette => {
  const styles = window.getComputedStyle(el)
  return {
    voidBg: readCssVar(styles, "--oa-void", "rgb(0, 0, 0)"),
    inkPrimary: readCssVar(styles, "--oa-ink-primary", "rgb(245, 245, 247)"),
    inkBody: readCssVar(styles, "--oa-ink-body", "rgb(161, 161, 166)"),
    inkMuted: readCssVar(styles, "--oa-ink-muted", "rgb(120, 120, 126)"),
    inkFaint: readCssVar(styles, "--oa-ink-faint", "rgb(72, 72, 77)"),
    psiVoid: readCssVar(styles, "--oa-psionic-void", "rgb(29, 78, 216)"),
    psiSapphire: readCssVar(styles, "--oa-psionic-sapphire", "rgb(37, 99, 235)"),
    psiElectric: readCssVar(styles, "--oa-psionic-electric", "rgb(59, 130, 246)"),
    psiAccent: readCssVar(styles, "--oa-psionic-accent", "rgb(96, 165, 250)"),
    psiCyan: readCssVar(styles, "--oa-psionic-cyan", "rgb(56, 189, 248)"),
    psiPlasma: readCssVar(styles, "--oa-psionic-plasma", "rgb(125, 211, 252)"),
    psiCore: readCssVar(styles, "--oa-psionic-core", "rgb(224, 242, 254)")
  }
}

const pickGlyph = (stream: MatrixStream, row: number, tick: number): string => {
  const token = ASCII_CODE_TOKENS[stream.snippetIdx % ASCII_CODE_TOKENS.length] ?? "psi"
  const period = token.length + 5
  const mod = ((row + stream.snippetOffset) % period + period) % period
  if (mod < token.length) {
    return token.charAt(mod)
  }
  const flickerBucket = Math.floor(tick * 2.6 + stream.seed * 13 + row * 0.7)
  const hash =
    (Math.imul(stream.seed ^ (row * 2654435761), 2246822519) + flickerBucket * 3266489917) >>> 0
  return ASCII_GLYPHS.charAt(hash % ASCII_GLYPHS.length)
}

const createStreams = (colCount: number, rowCount: number): Array<MatrixStream> => {
  const rng = { value: 0x50534907 }
  const streams: Array<MatrixStream> = []
  for (let i = 0; i < colCount; i += 1) {
    const electricPrimary = nextRand(rng) < 0.44
    const baseHead = nextRand(rng) * (rowCount + 18) - 4
    streams.push({
      colIdx: i,
      headRow: baseHead,
      speedRowsPerSec: electricPrimary ? 4.4 + nextRand(rng) * 6.4 : 2.8 + nextRand(rng) * 4.8,
      trailLen: Math.floor((electricPrimary ? 18 : 14) + nextRand(rng) * 18),
      electric: electricPrimary,
      seed: ((i + 1) * 7919) >>> 0,
      snippetOffset: Math.floor(nextRand(rng) * 32),
      snippetIdx: Math.floor(nextRand(rng) * ASCII_CODE_TOKENS.length)
    })

    // Add a staggered second stream on ~55% of columns for lush, even Matrix coverage
    if (nextRand(rng) < 0.55) {
      const electricSecondary = !electricPrimary && nextRand(rng) < 0.6
      const staggeredHead = ((baseHead + rowCount * 0.52 + nextRand(rng) * 10) % (rowCount + 22)) - 6
      streams.push({
        colIdx: i,
        headRow: staggeredHead,
        speedRowsPerSec: electricSecondary ? 4.0 + nextRand(rng) * 5.6 : 2.5 + nextRand(rng) * 4.2,
        trailLen: Math.floor((electricSecondary ? 15 : 12) + nextRand(rng) * 14),
        electric: electricSecondary,
        seed: ((i + 1) * 15485863) >>> 0,
        snippetOffset: Math.floor(nextRand(rng) * 32),
        snippetIdx: Math.floor(nextRand(rng) * ASCII_CODE_TOKENS.length)
      })
    }
  }
  return streams
}

export const AttachPsionicCodeMatrix = Mount.makeStream(
  "openagents/AttachPsionicCodeMatrix",
  {},
  (hostEl: HTMLElement) =>
    Stream.callback<never>(() =>
      Effect.acquireRelease(
        Effect.sync(() => {
          if (typeof window === "undefined" || typeof document === "undefined") {
            return () => {}
          }

          const canvas = document.createElement("canvas")
          canvas.className = "oa-psi-matrix-canvas"
          canvas.setAttribute("aria-hidden", "true")
          hostEl.replaceChildren(canvas)

          const ctx = canvas.getContext("2d")
          if (ctx === null) {
            return () => {
              hostEl.replaceChildren()
            }
          }

          const palette = readPalette(hostEl)
          const reducedMotion =
            typeof window.matchMedia === "function" &&
            window.matchMedia("(prefers-reduced-motion: reduce)").matches

          let width = 0
          let height = 0
          let dpr = 1
          let colCount = 0
          let rowCount = 0
          let streams: Array<MatrixStream> = []
          let rafId: number | null = null
          let lastTimeMs = 0
          let elapsedSec = 4.2

          const resize = () => {
            const rect = hostEl.getBoundingClientRect()
            width = Math.max(1, Math.floor(rect.width || window.innerWidth))
            height = Math.max(1, Math.floor(rect.height || window.innerHeight))
            dpr = Math.min(2, Math.max(1, window.devicePixelRatio || 1))
            canvas.width = Math.floor(width * dpr)
            canvas.height = Math.floor(height * dpr)
            colCount = Math.ceil(width / CELL_W) + 1
            rowCount = Math.ceil(height / CELL_H) + 2
            streams = createStreams(colCount, rowCount)
          }

          const step = (dtSec: number) => {
            elapsedSec += dtSec
            for (let i = 0; i < streams.length; i += 1) {
              const s = streams[i]!
              s.headRow += s.speedRowsPerSec * dtSec
              if (s.headRow - s.trailLen > rowCount + 2) {
                s.headRow = -(1 + ((s.seed + Math.floor(elapsedSec * 7)) % 8))
                s.snippetIdx = (s.snippetIdx + 3) % ASCII_CODE_TOKENS.length
              }
            }
          }

          const draw = () => {
            ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
            ctx.fillStyle = palette.voidBg
            ctx.fillRect(0, 0, width, height)

            ctx.font = '400 13px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace'
            ctx.textAlign = "center"
            ctx.textBaseline = "middle"

            const cx = width * 0.5
            const cy = height * 0.5
            const voidRx = Math.min(310, width * 0.44)
            const voidRy = Math.min(185, height * 0.34)
            const pulseRow = Math.floor((elapsedSec * 5.5) % Math.max(1, rowCount))

            for (let i = 0; i < streams.length; i += 1) {
              const s = streams[i]!
              const x = s.colIdx * CELL_W + CELL_W * 0.5
              const headInt = Math.floor(s.headRow)
              const startRow = Math.max(0, headInt - s.trailLen)
              const endRow = Math.min(rowCount - 1, headInt)

              for (let r = startRow; r <= endRow; r += 1) {
                const distFromHead = headInt - r
                const norm = distFromHead / s.trailLen
                const y = r * CELL_H + CELL_H * 0.5

                const dx = (x - cx) / voidRx
                const dy = (y - cy) / voidRy
                const radial = Math.hypot(dx, dy)

                // Keep the central reading area calm while framing it vividly
                let zoneScale = 1
                if (radial < 0.86) {
                  zoneScale = 0.08
                } else if (radial < 1.18) {
                  const t = (radial - 0.86) / 0.32
                  zoneScale = 0.08 + t * 0.92
                }

                const haloBoost = s.electric && radial >= 0.96 && radial <= 1.38 ? 0.16 : 0
                const scanLift = s.electric && Math.abs(r - pulseRow) <= 1 ? 0.18 : 0

                let color: string
                let alpha: number

                if (s.electric) {
                  if (distFromHead === 0) {
                    color = palette.psiCore
                    alpha = 1
                  } else if (distFromHead <= 2) {
                    color = palette.psiPlasma
                    alpha = 0.92
                  } else if (distFromHead <= 5) {
                    color = palette.psiCyan
                    alpha = 0.82
                  } else if (distFromHead <= 9) {
                    color = palette.psiAccent
                    alpha = 0.68
                  } else if (distFromHead <= 14) {
                    color = palette.psiElectric
                    alpha = 0.54
                  } else if (norm < 0.84) {
                    color = palette.psiSapphire
                    alpha = 0.38 * (1 - norm * 0.45)
                  } else {
                    color = palette.psiVoid
                    alpha = 0.24 * (1 - norm)
                  }
                } else {
                  if (distFromHead === 0) {
                    color = palette.inkPrimary
                    alpha = 0.86
                  } else if (distFromHead <= 3) {
                    color = palette.inkBody
                    alpha = 0.52
                  } else if (distFromHead <= 9) {
                    color = palette.inkMuted
                    alpha = 0.32 * (1 - norm * 0.35)
                  } else {
                    color = palette.inkFaint
                    alpha = 0.22 * (1 - norm)
                  }
                }

                const finalAlpha = Math.min(1, Math.max(0, (alpha + haloBoost + scanLift) * zoneScale))
                if (finalAlpha < 0.03) continue

                ctx.globalAlpha = finalAlpha
                ctx.fillStyle = color
                ctx.fillText(pickGlyph(s, r, elapsedSec), x, y)
              }
            }

            ctx.globalAlpha = 1
          }

          resize()
          for (let i = 0; i < 60; i += 1) {
            step(0.08)
          }
          draw()

          const observer =
            typeof ResizeObserver !== "undefined"
              ? new ResizeObserver(() => {
                  resize()
                  draw()
                })
              : null
          observer?.observe(hostEl)

          const frame = (nowMs: number) => {
            if (lastTimeMs === 0) lastTimeMs = nowMs
            const dtSec = Math.min(0.06, Math.max(0.008, (nowMs - lastTimeMs) / 1000))
            lastTimeMs = nowMs
            step(dtSec)
            draw()
            rafId = window.requestAnimationFrame(frame)
          }

          if (!reducedMotion && typeof window.requestAnimationFrame === "function") {
            rafId = window.requestAnimationFrame(frame)
          }

          return () => {
            if (rafId !== null && typeof window.cancelAnimationFrame === "function") {
              window.cancelAnimationFrame(rafId)
            }
            observer?.disconnect()
            hostEl.replaceChildren()
          }
        }),
        (cleanup) => Effect.sync(cleanup)
      )
    )
)
