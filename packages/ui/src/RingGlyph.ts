import type { Html } from "effect/ui/html"

/**
 * The universal ring (docs/design/DESIGN-SYSTEM.md §3.2,
 * docs/design/COMPONENT-LIBRARY.md §4.1).
 *
 * One status primitive for agents, threads, steps and graph nodes. It replaces
 * spinners, status pills, status dots and row avatars. Semantic colour is a
 * stroke only, never a fill. Every state has its own shape or motion, and every
 * ring carries an accessible name unless it is marked decorative.
 */

export type RingGlyphState =
  | "idle"
  | "working"
  | "active"
  | "semantic"
  | "person"
  | "phase"
  | "mark"

export type RingGlyphTone = "ok" | "alert" | "info" | "warn"

export type RingGlyphSize = 10 | 12 | 14

export interface RingGlyphOptions {
  /** Defaults to `idle`. */
  readonly state?: RingGlyphState | undefined
  /** The stroke hue of a `semantic` ring. Defaults to `ok`. */
  readonly tone?: RingGlyphTone | undefined
  /** Diameter in px. Defaults to 10. */
  readonly size?: RingGlyphSize | undefined
  /** `active` draws a solid dot by default, or a heavier bright ring. */
  readonly activeForm?: "dot" | "ring" | undefined
  /** Finished phases of a `phase` ring, 1 to 3. Defaults to 1. */
  readonly phases?: 1 | 2 | 3 | undefined
  /** An `idle` ring one step brighter: a finished step on a rail. */
  readonly settled?: boolean | undefined
  /** The accessible name. Defaults to a name for the state. */
  readonly label?: string | undefined
  /** Hides the ring from assistive technology when adjacent text says the same. */
  readonly decorative?: boolean | undefined
  readonly className?: string | undefined
  readonly testId?: string | undefined
}

const toneLabels: Record<RingGlyphTone, string> = {
  ok: "Connected",
  alert: "Failed",
  info: "Subagent",
  warn: "Waiting"
}

/** The default accessible name of a ring. */
export const ringGlyphLabel = (options?: RingGlyphOptions | undefined): string => {
  if (options?.label !== undefined) return options.label
  switch (options?.state ?? "idle") {
    case "idle":
      return options?.settled ? "Done" : "Idle"
    case "working":
      return "Working"
    case "active":
      return "Current"
    case "semantic":
      return toneLabels[options?.tone ?? "ok"]
    case "person":
      return "Person"
    case "phase": {
      const phases = options?.phases ?? 1
      return phases === 1 ? "1 phase done" : `${phases} phases done`
    }
    case "mark":
      return "OpenAgents"
  }
}

const STROKE = 1.25

const phaseRings = <Msg>(h: Html.H<Msg>, size: number, phases: number) => {
  const centre = size / 2
  const outer = centre - STROKE / 2
  const gap = outer / 3
  // The newest finished phase is the outermost ring, and it draws in.
  const radii = [outer, outer - gap, outer - gap * 2].slice(0, phases)
  return h.svg
    .class("oa-ring-svg")
    .attrs({
      viewBox: `0 0 ${size} ${size}`,
      width: String(size),
      height: String(size),
      fill: "none",
      "aria-hidden": "true"
    })
    .children(
      ...radii.map((r, index) =>
        h.circle.attrs({
          class: index === 0 ? "oa-ring-phase oa-ring-phase-outer" : "oa-ring-phase",
          cx: String(centre),
          cy: String(centre),
          r: r.toFixed(3),
          pathLength: "1",
          "stroke-width": index === 0 ? String(STROKE) : "1"
        })
      )
    )
}

// The power symbol, from the `OpenAgentsMark` geometry (docs/design/MARK.md):
// a ring open at the top with a vertical bar through the gap. Never a plain
// circle.
const markGlyph = <Msg>(h: Html.H<Msg>, size: number) =>
  h.svg
    .class("oa-ring-svg")
    .attrs({
      viewBox: "0 0 64 64",
      width: String(size),
      height: String(size),
      fill: "none",
      "aria-hidden": "true",
      "data-no-autosize": "true"
    })
    .children(
      h.path.attrs({
        class: "oa-ring-mark",
        d: "M22 18a18 18 0 1 0 20 0"
      }),
      h.path.attrs({
        class: "oa-ring-mark",
        d: "M32 10v22"
      })
    )

export const RingGlyph = <Msg>(
  h: Html.H<Msg>,
  options?: RingGlyphOptions | undefined
) => {
  const state = options?.state ?? "idle"
  const size = options?.size ?? 10
  const phases = Math.max(1, Math.min(3, options?.phases ?? 1))
  const decorative = options?.decorative === true
  const el = h.span
    .class(options?.className ? `oa-ring ${options.className}` : "oa-ring")
    .attrs({
      "data-state": state,
      "data-tone": state === "semantic" ? (options?.tone ?? "ok") : undefined,
      "data-size": String(size),
      "data-form": state === "active" ? (options?.activeForm ?? "dot") : undefined,
      "data-phases": state === "phase" ? String(phases) : undefined,
      "data-settled": state === "idle" && options?.settled ? "true" : undefined,
      "data-testid": options?.testId,
      role: decorative ? undefined : "img",
      "aria-label": decorative ? undefined : ringGlyphLabel(options),
      "aria-hidden": decorative ? "true" : undefined
    })
  if (state === "phase") return el.children(phaseRings(h, size, phases))
  if (state === "mark") return el.children(markGlyph(h, size))
  return el
}
