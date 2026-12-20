import * as React from "react"

export type RingTone = "idle" | "ok" | "alert" | "info" | "warn" | "active"

const strokeColorForTone = (tone: RingTone): string => {
  switch (tone) {
    case "ok":
      return "var(--oa-sem-ok, #4ade80)"
    case "alert":
      return "var(--oa-sem-alert, #f06458)"
    case "info":
      return "var(--oa-sem-info, #7aa2c4)"
    case "warn":
      return "var(--oa-sem-warn, #f59e0b)"
    case "active":
      return "var(--oa-ink-primary, #f5f5f7)"
    case "idle":
      return "var(--oa-ink-faint, #48484d)"
  }
}

export const renderRingSvg = (tone: RingTone, label: string, size = 10): React.ReactElement =>
  React.createElement(
    "svg",
    {
      width: size,
      height: size,
      viewBox: "0 0 12 12",
      fill: "none",
      role: "img",
      "aria-label": label,
      style: { flex: "none", display: "inline-block" }
    },
    React.createElement("circle", {
      cx: 6,
      cy: 6,
      r: 4.75,
      stroke: strokeColorForTone(tone),
      strokeWidth: 1.25
    })
  )

export const safeJsonStringify = (value: unknown): string => {
  try {
    return JSON.stringify(value, null, 2)
  } catch {
    return String(value)
  }
}
