/**
 * Framework-agnostic sci-fi SVG frame geometry engine adapted from Arwes
 * (`@arwes/frames`, MIT) for `@openagentsinc/ui` (Effect v4 / Darklit v2).
 *
 * Uses a pure recursive-descent dimension evaluator (no `eval()`) to resolve
 * Arwes percentage expressions like `"100% - 32"` against live container bounds,
 * and provides all core Arwes frame presets (`kranox`, `octagon`, `nefrex`,
 * `nero`, `corners`, `lines`) plus polygon clip-path helpers.
 */

export type FrameDimension = number | string

export type FramePathCommandName =
  | "M"
  | "m"
  | "L"
  | "l"
  | "H"
  | "h"
  | "V"
  | "v"
  | "C"
  | "c"
  | "S"
  | "s"
  | "Q"
  | "q"
  | "T"
  | "t"
  | "A"
  | "a"

export type FramePathCommand =
  | "Z"
  | "z"
  | readonly [FramePathCommandName, ...ReadonlyArray<FrameDimension>]

export type FramePathDefinition = ReadonlyArray<FramePathCommand>

export type FrameElementRole = "bg" | "line" | "deco"

export type FrameVariant =
  | "kranox"
  | "octagon"
  | "nefrex"
  | "nero"
  | "corners"
  | "lines"

export interface FramePathSpec {
  readonly kind: "path"
  readonly role: FrameElementRole
  readonly path: FramePathDefinition
  readonly strokeWidth?: number | undefined
  readonly fillMode?: "bg" | "deco" | "none" | undefined
  readonly strokeMode?: "line" | "bg-stroke" | "deco" | "none" | undefined
  readonly offsetX?: number | undefined
  readonly offsetY?: number | undefined
}

export interface FrameRectSpec {
  readonly kind: "rect"
  readonly role: FrameElementRole
  readonly x: FrameDimension
  readonly y: FrameDimension
  readonly width: FrameDimension
  readonly height: FrameDimension
  readonly fillMode?: "bg" | "deco" | "none" | undefined
}

export type FrameElementSpec = FramePathSpec | FrameRectSpec

export interface FrameKranoxOptions {
  readonly padding?: number | undefined
  readonly strokeWidth?: number | undefined
  readonly bgStrokeWidth?: number | undefined
  readonly squareSize?: number | undefined
  readonly smallLineLength?: number | undefined
  readonly largeLineLength?: number | undefined
}

export interface FrameOctagonOptions {
  readonly padding?: number | undefined
  readonly strokeWidth?: number | undefined
  readonly squareSize?: number | undefined
  readonly leftTop?: boolean | undefined
  readonly rightTop?: boolean | undefined
  readonly rightBottom?: boolean | undefined
  readonly leftBottom?: boolean | undefined
}

export interface FrameNefrexOptions {
  readonly padding?: number | undefined
  readonly strokeWidth?: number | undefined
  readonly squareSize?: number | undefined
  readonly smallLineLength?: number | undefined
  readonly largeLineLength?: number | undefined
  readonly leftTop?: boolean | undefined
  readonly rightTop?: boolean | undefined
  readonly rightBottom?: boolean | undefined
  readonly leftBottom?: boolean | undefined
}

export interface FrameNeroOptions {
  readonly padding?: number | undefined
  readonly cornerLength?: number | undefined
  readonly cornerWidth?: number | undefined
  readonly includeBg?: boolean | undefined
}

export interface FrameCornersOptions {
  readonly padding?: number | undefined
  readonly strokeWidth?: number | undefined
  readonly cornerLength?: number | undefined
  readonly includeBg?: boolean | undefined
}

export interface FrameLinesOptions {
  readonly padding?: number | undefined
  readonly largeLineWidth?: number | undefined
  readonly smallLineWidth?: number | undefined
  readonly smallLineLength?: number | undefined
  readonly includeBg?: boolean | undefined
}

type Point = readonly [FrameDimension, FrameDimension]

const toPolylinePath = (points: ReadonlyArray<Point>): FramePathDefinition =>
  points.map((point, index) => [index === 0 ? "M" : "L", point[0], point[1]] as const)

// ---------------------------------------------------------------------------
// Safe recursive-descent arithmetic evaluator (replaces eval() in Arwes)
// Supports numbers, percentages (e.g. `100%`, `50%`), `+`, `-`, `*`, `/`, `(...)`.
// ---------------------------------------------------------------------------

type MathToken =
  | { readonly kind: "num"; readonly value: number }
  | { readonly kind: "op"; readonly value: "+" | "-" | "*" | "/" | "(" | ")" }

const tokenizeExpression = (expr: string, size: number): ReadonlyArray<MathToken> => {
  const tokens: Array<MathToken> = []
  let i = 0
  while (i < expr.length) {
    const ch = expr.charAt(i)
    if (ch === " " || ch === "\t" || ch === "\n" || ch === "\r") {
      i += 1
      continue
    }
    if (ch === "+" || ch === "-" || ch === "*" || ch === "/" || ch === "(" || ch === ")") {
      tokens.push({ kind: "op", value: ch })
      i += 1
      continue
    }
    if ((ch >= "0" && ch <= "9") || ch === ".") {
      let end = i + 1
      while (end < expr.length) {
        const next = expr.charAt(end)
        if ((next >= "0" && next <= "9") || next === ".") {
          end += 1
        } else {
          break
        }
      }
      const rawNum = Number.parseFloat(expr.slice(i, end))
      if (!Number.isFinite(rawNum)) {
        throw new Error(`Invalid frame dimension number in "${expr}"`)
      }
      if (end < expr.length && expr.charAt(end) === "%") {
        tokens.push({ kind: "num", value: size * (rawNum / 100) })
        i = end + 1
      } else {
        tokens.push({ kind: "num", value: rawNum })
        i = end
      }
      continue
    }
    throw new Error(`Unsupported character "${ch}" in frame dimension expression "${expr}"`)
  }
  return tokens
}

export const evaluateFrameDimension = (size: number, dimension: FrameDimension): number => {
  if (typeof dimension === "number") {
    return dimension
  }
  const tokens = tokenizeExpression(dimension, size)
  let pos = 0

  const parsePrimary = (): number => {
    const tok = tokens[pos]
    if (tok === undefined) {
      throw new Error(`Unexpected end of frame dimension expression "${dimension}"`)
    }
    if (tok.kind === "op" && tok.value === "+") {
      pos += 1
      return parsePrimary()
    }
    if (tok.kind === "op" && tok.value === "-") {
      pos += 1
      return -parsePrimary()
    }
    if (tok.kind === "op" && tok.value === "(") {
      pos += 1
      const val = parseAddSub()
      const closing = tokens[pos]
      if (closing?.kind !== "op" || closing.value !== ")") {
        throw new Error(`Missing closing parenthesis in frame dimension "${dimension}"`)
      }
      pos += 1
      return val
    }
    if (tok.kind === "num") {
      pos += 1
      return tok.value
    }
    throw new Error(`Unexpected token "${tok.value}" in frame dimension "${dimension}"`)
  }

  const parseMulDiv = (): number => {
    let left = parsePrimary()
    while (pos < tokens.length) {
      const tok = tokens[pos]
      if (tok?.kind === "op" && (tok.value === "*" || tok.value === "/")) {
        pos += 1
        const right = parsePrimary()
        left = tok.value === "*" ? left * right : left / right
      } else {
        break
      }
    }
    return left
  }

  const parseAddSub = (): number => {
    let left = parseMulDiv()
    while (pos < tokens.length) {
      const tok = tokens[pos]
      if (tok?.kind === "op" && (tok.value === "+" || tok.value === "-")) {
        pos += 1
        const right = parseMulDiv()
        left = tok.value === "+" ? left + right : left - right
      } else {
        break
      }
    }
    return left
  }

  const result = parseAddSub()
  if (pos !== tokens.length) {
    throw new Error(`Unexpected trailing tokens in frame dimension "${dimension}"`)
  }
  return Number.isFinite(result) ? result : 0
}

const formatNum = (value: number): string => {
  const rounded = Math.round(value * 100) / 100
  return Object.is(rounded, -0) ? "0" : String(rounded)
}

export const formatFramePath = (
  width: number,
  height: number,
  path: FramePathDefinition
): string =>
  path
    .map((command) => {
      if (!Array.isArray(command)) {
        return command
      }
      const [name, ...dims] = command as readonly [FramePathCommandName, ...Array<FrameDimension>]
      if (name === "H" || name === "h") {
        return `${name} ${formatNum(evaluateFrameDimension(width, dims[0] ?? 0))}`
      }
      if (name === "V" || name === "v") {
        return `${name} ${formatNum(evaluateFrameDimension(height, dims[0] ?? 0))}`
      }
      if (name === "A" || name === "a") {
        const [rx = 0, ry = 0, angle = 0, largeArc = 0, sweep = 0, x = 0, y = 0] = dims
        return `${name} ${[
          formatNum(evaluateFrameDimension(width, rx)),
          formatNum(evaluateFrameDimension(height, ry)),
          String(angle),
          String(largeArc),
          String(sweep),
          formatNum(evaluateFrameDimension(width, x)),
          formatNum(evaluateFrameDimension(height, y))
        ].join(",")}`
      }
      const values = dims
        .map((dim, idx) => formatNum(evaluateFrameDimension(idx % 2 === 0 ? width : height, dim)))
        .join(",")
      return `${name} ${values}`
    })
    .join(" ")

// ---------------------------------------------------------------------------
// Arwes Frame Preset Geometry Builders
// ---------------------------------------------------------------------------

/**
 * Arwes `FrameKranox`: chamfered/notched sci-fi panel with dual opposing
 * animated SVG corner rails (`leftTopLine` and `rightBottomLine`).
 */
export const createFrameKranoxPaths = (
  options?: FrameKranoxOptions
): ReadonlyArray<FrameElementSpec> => {
  const p = options?.padding ?? 0
  const sw = options?.strokeWidth ?? 2
  const bsw = options?.bgStrokeWidth ?? 1
  const ss = options?.squareSize ?? 16
  const sll = options?.smallLineLength ?? 16
  const lll = options?.largeLineLength ?? 64

  const so = sw / 2
  const bso = bsw / 2

  const leftTopBgPolyline: Array<Point> = [
    [p + bso + ss * 2, `100% - ${p + bso + sw * 2}`],
    [p + bso + ss, `100% - ${p + bso + sw * 2 + ss}`],
    [p + bso + ss, p + bso + sw * 2 + lll + ss * 3 + sll],
    [p + bso, p + bso + sw * 2 + lll + ss * 2 + sll],
    [p + bso, p + bso + sw * 2 + ss * 2 + sll],
    [p + bso + ss, p + bso + sw * 2 + sll + ss],
    [p + bso + ss, p + bso + sw + ss],
    [p + bso + ss * 2 - sw, p + bso + sw * 2],
    [`100% - ${p + bso + ss * 2}`, p + bso + sw * 2]
  ]

  const rightBottomBgPolyline: Array<Point> = [
    [`100% - ${p + bso + ss * 2}`, p + bso + sw * 2],
    [`100% - ${p + bso + ss}`, p + bso + sw * 2 + ss],
    [`100% - ${p + bso + ss}`, `100% - ${p + bso + sw * 2 + ss * 3 + sll + lll}`],
    [`100% - ${p + bso}`, `100% - ${p + bso + sw * 2 + ss * 2 + sll + lll}`],
    [`100% - ${p + bso}`, `100% - ${p + bso + sw * 2 + ss * 2 + sll}`],
    [`100% - ${p + bso + ss}`, `100% - ${p + bso + sw * 2 + ss + sll}`],
    [`100% - ${p + bso + ss}`, `100% - ${p + bso + sw + ss}`],
    [`100% - ${p + bso + ss * 2 - sw}`, `100% - ${p + bso + sw * 2}`],
    [bso + p + ss * 2, `100% - ${p + bso + sw * 2}`]
  ]

  const leftTopLine: Array<Point> = [
    [p + so - sw * 2 + ss, p + so + ss + sll],
    [p + so - sw * 2 + ss, p + so + ss],
    [p + so - sw * 2 + ss * 2, p + so],
    [p + so - sw * 2 + ss * 2 + lll, p + so]
  ]

  const rightBottomLine: Array<Point> = [
    [`100% - ${p + so + ss} + ${sw * 2}`, `100% - ${p + so + ss + sll}`],
    [`100% - ${p + so + ss} + ${sw * 2}`, `100% - ${p + so + ss}`],
    [`100% - ${p + so + ss * 2} + ${sw * 2}`, `100% - ${p + so}`],
    [`100% - ${p + so + ss * 2 + lll} + ${sw * 2}`, `100% - ${p + so}`]
  ]

  return [
    {
      kind: "path",
      role: "bg",
      fillMode: "bg",
      strokeMode: bsw > 0 ? "bg-stroke" : "none",
      strokeWidth: bsw,
      path: [...toPolylinePath([...leftTopBgPolyline, ...rightBottomBgPolyline]), "Z"]
    },
    {
      kind: "path",
      role: "line",
      fillMode: "none",
      strokeMode: "line",
      strokeWidth: sw,
      path: toPolylinePath(leftTopLine)
    },
    {
      kind: "path",
      role: "line",
      fillMode: "none",
      strokeMode: "line",
      strokeWidth: sw,
      path: toPolylinePath(rightBottomLine)
    }
  ]
}

/**
 * Arwes `FrameOctagon`: chamfered octagon pane (configurable corners) with
 * dual opposing stroke-draw rails.
 */
export const createFrameOctagonPaths = (
  options?: FrameOctagonOptions
): ReadonlyArray<FrameElementSpec> => {
  const p = options?.padding ?? 0
  const sw = options?.strokeWidth ?? 1
  const ss = options?.squareSize ?? 14
  const leftTop = options?.leftTop ?? true
  const rightTop = options?.rightTop ?? true
  const rightBottom = options?.rightBottom ?? true
  const leftBottom = options?.leftBottom ?? true
  const so = sw / 2

  const bgPath: Array<FramePathCommand> = [
    ...(leftTop
      ? ([
          ["M", p + so, p + so + ss],
          ["l", ss, -ss]
        ] as const)
      : ([["M", p + so, p + so]] as const)),
    ...(rightTop
      ? ([
          ["H", `100% - ${p + so + ss}`],
          ["l", ss, ss]
        ] as const)
      : ([["H", `100% - ${p + so}`]] as const)),
    ...(rightBottom
      ? ([
          ["V", `100% - ${p + so + ss}`],
          ["l", -ss, ss]
        ] as const)
      : ([["V", `100% - ${p + so}`]] as const)),
    ...(leftBottom
      ? ([
          ["H", p + so + ss],
          ["l", -ss, -ss]
        ] as const)
      : ([["H", p + so]] as const)),
    "Z"
  ]

  const topRightLine: Array<FramePathCommand> = [
    ...(leftTop
      ? ([
          ["M", p + so, p + so + ss],
          ["l", ss, -ss]
        ] as const)
      : ([["M", p + so, p + so]] as const)),
    ...(rightTop
      ? ([
          ["H", `100% - ${p + so + ss}`],
          ["l", ss, ss]
        ] as const)
      : ([["H", `100% - ${p + so}`]] as const)),
    ...(rightBottom
      ? ([["V", `100% - ${p + so + ss}`]] as const)
      : ([["V", `100% - ${p + so}`]] as const))
  ]

  const bottomLeftLine: Array<FramePathCommand> = [
    ...(rightBottom
      ? ([
          ["M", `100% - ${p + so}`, `100% - ${p + so + ss}`],
          ["l", -ss, ss]
        ] as const)
      : ([["M", `100% - ${p + so}`, `100% - ${p + so}`]] as const)),
    ...(leftBottom
      ? ([
          ["H", p + so + ss],
          ["l", -ss, -ss]
        ] as const)
      : ([["H", p + so]] as const)),
    ...(leftTop ? ([["V", p + so + ss]] as const) : ([["V", p + so]] as const))
  ]

  return [
    {
      kind: "path",
      role: "bg",
      fillMode: "bg",
      strokeMode: "none",
      strokeWidth: 0,
      path: bgPath
    },
    {
      kind: "path",
      role: "line",
      fillMode: "none",
      strokeMode: "line",
      strokeWidth: sw,
      path: topRightLine
    },
    {
      kind: "path",
      role: "line",
      fillMode: "none",
      strokeMode: "line",
      strokeWidth: sw,
      path: bottomLeftLine
    }
  ]
}

/**
 * Arwes `FrameNefrex`: diagonal-chamfered asymmetrical corner-rail pane.
 */
export const createFrameNefrexPaths = (
  options?: FrameNefrexOptions
): ReadonlyArray<FrameElementSpec> => {
  const p = options?.padding ?? 0
  const sw = options?.strokeWidth ?? 1
  const ss = options?.squareSize ?? 16
  const sll = options?.smallLineLength ?? 16
  const lll = options?.largeLineLength ?? 64
  const leftTop = options?.leftTop ?? true
  const leftBottom = options?.leftBottom ?? false
  const rightTop = options?.rightTop ?? false
  const rightBottom = options?.rightBottom ?? true
  const so = sw / 2

  const bgPath: Array<FramePathCommand> = [
    ...(leftTop
      ? ([
          ["M", p + so, p + so + ss + sll],
          ["v", -sll],
          ["l", ss, -ss],
          ["h", lll]
        ] as const)
      : ([["M", p + so, p + so]] as const)),
    ...(rightTop
      ? ([
          ["L", `100% - ${p + so + ss + lll}`, p + so],
          ["h", lll],
          ["l", ss, ss],
          ["v", sll]
        ] as const)
      : ([["L", `100% - ${p + so}`, p + so]] as const)),
    ...(rightBottom
      ? ([
          ["L", `100% - ${p + so}`, `100% - ${p + so + ss + sll}`],
          ["v", sll],
          ["l", -ss, ss],
          ["h", -lll]
        ] as const)
      : ([["L", `100% - ${p + so}`, `100% - ${p + so}`]] as const)),
    ...(leftBottom
      ? ([
          ["L", p + so + ss + lll, `100% - ${p + so}`],
          ["h", -lll],
          ["l", -ss, -ss],
          ["v", -sll]
        ] as const)
      : ([["L", p + so, `100% - ${p + so}`]] as const)),
    "Z"
  ]

  const elements: Array<FrameElementSpec> = [
    {
      kind: "path",
      role: "bg",
      fillMode: "bg",
      strokeMode: "none",
      strokeWidth: 0,
      path: bgPath
    }
  ]

  if (leftTop) {
    elements.push({
      kind: "path",
      role: "line",
      fillMode: "none",
      strokeMode: "line",
      strokeWidth: sw,
      offsetX: ss,
      path: [
        ["M", p + so, p + so + ss + sll],
        ["v", -sll],
        ["l", ss, -ss],
        ["h", lll]
      ]
    })
  }
  if (leftBottom) {
    elements.push({
      kind: "path",
      role: "line",
      fillMode: "none",
      strokeMode: "line",
      strokeWidth: sw,
      offsetX: ss,
      path: [
        ["M", p + so, `100% - ${p + so + ss + sll}`],
        ["v", sll],
        ["l", ss, ss],
        ["h", lll]
      ]
    })
  }
  if (rightTop) {
    elements.push({
      kind: "path",
      role: "line",
      fillMode: "none",
      strokeMode: "line",
      strokeWidth: sw,
      offsetX: -ss,
      path: [
        ["M", `100% - ${p + so}`, p + so + ss + sll],
        ["v", -sll],
        ["l", -ss, -ss],
        ["h", -lll]
      ]
    })
  }
  if (rightBottom) {
    elements.push({
      kind: "path",
      role: "line",
      fillMode: "none",
      strokeMode: "line",
      strokeWidth: sw,
      offsetX: -ss,
      path: [
        ["M", `100% - ${p + so}`, `100% - ${p + so + ss + sll}`],
        ["v", sll],
        ["l", -ss, ss],
        ["h", -lll]
      ]
    })
  }

  return elements
}

/**
 * Arwes `FrameNero`: 4-corner beveled triangular brackets that lock inward on mount.
 */
export const createFrameNeroPaths = (
  options?: FrameNeroOptions
): ReadonlyArray<FrameElementSpec> => {
  const p = options?.padding ?? 0
  const cornerLength = options?.cornerLength ?? 20
  const cornerWidth = options?.cornerWidth ?? 2
  const includeBg = options?.includeBg ?? true
  const cornerHalf = cornerLength / 2
  const cornerInternal = Math.max(0, cornerLength / 2 - cornerWidth * 2)

  const elements: Array<FrameElementSpec> = []

  if (includeBg) {
    elements.push({
      kind: "rect",
      role: "bg",
      fillMode: "bg",
      x: p,
      y: p,
      width: `100% - ${p * 2}`,
      height: `100% - ${p * 2}`
    })
  }

  elements.push(
    {
      kind: "path",
      role: "deco",
      fillMode: "deco",
      strokeMode: "none",
      offsetX: cornerHalf,
      offsetY: cornerHalf,
      path: [
        ["M", p, p],
        ["h", cornerLength],
        ["l", -cornerWidth, cornerWidth],
        ["h", -cornerHalf],
        ["l", -cornerInternal, cornerInternal],
        ["v", cornerHalf],
        ["l", -cornerWidth, cornerWidth],
        "z"
      ]
    },
    {
      kind: "path",
      role: "deco",
      fillMode: "deco",
      strokeMode: "none",
      offsetX: -cornerHalf,
      offsetY: cornerHalf,
      path: [
        ["M", `100% - ${p}`, p],
        ["v", cornerLength],
        ["l", -cornerWidth, -cornerWidth],
        ["v", -cornerHalf],
        ["l", -cornerInternal, -cornerInternal],
        ["h", -cornerHalf],
        ["l", -cornerWidth, -cornerWidth],
        "z"
      ]
    },
    {
      kind: "path",
      role: "deco",
      fillMode: "deco",
      strokeMode: "none",
      offsetX: -cornerHalf,
      offsetY: -cornerHalf,
      path: [
        ["M", `100% - ${p}`, `100% - ${p}`],
        ["h", -cornerLength],
        ["l", cornerWidth, -cornerWidth],
        ["h", cornerHalf],
        ["l", cornerInternal, -cornerInternal],
        ["v", -cornerHalf],
        ["l", cornerWidth, -cornerWidth],
        "z"
      ]
    },
    {
      kind: "path",
      role: "deco",
      fillMode: "deco",
      strokeMode: "none",
      offsetX: cornerHalf,
      offsetY: -cornerHalf,
      path: [
        ["M", p, `100% - ${p}`],
        ["h", cornerLength],
        ["l", -cornerWidth, -cornerWidth],
        ["h", -cornerHalf],
        ["l", -cornerInternal, -cornerInternal],
        ["v", -cornerHalf],
        ["l", -cornerWidth, -cornerWidth],
        "z"
      ]
    }
  )

  return elements
}

/**
 * Arwes `FrameCorners`: 8-segment tactical corner brackets.
 */
export const createFrameCornersPaths = (
  options?: FrameCornersOptions
): ReadonlyArray<FrameElementSpec> => {
  const p = options?.padding ?? 0
  const cw = options?.strokeWidth ?? 1
  const cl = options?.cornerLength ?? 16
  const includeBg = options?.includeBg ?? true
  const co = cw / 2

  const segments: ReadonlyArray<FramePathDefinition> = [
    [
      ["M", co + p, co + p],
      ["L", co + p, cl + p]
    ],
    [
      ["M", co + p, co + p],
      ["L", cl + p, co + p]
    ],
    [
      ["M", `100% - ${co} - ${p}`, co + p],
      ["L", `100% - ${cl} - ${p}`, co + p]
    ],
    [
      ["M", `100% - ${co} - ${p}`, co + p],
      ["L", `100% - ${co} - ${p}`, cl + p]
    ],
    [
      ["M", `100% - ${co} - ${p}`, `100% - ${co} - ${p}`],
      ["L", `100% - ${co} - ${p}`, `100% - ${cl} - ${p}`]
    ],
    [
      ["M", `100% - ${co} - ${p}`, `100% - ${co} - ${p}`],
      ["L", `100% - ${cl} - ${p}`, `100% - ${co} - ${p}`]
    ],
    [
      ["M", co + p, `100% - ${co} - ${p}`],
      ["L", cl + p, `100% - ${co} - ${p}`]
    ],
    [
      ["M", co + p, `100% - ${co} - ${p}`],
      ["L", co + p, `100% - ${cl} - ${p}`]
    ]
  ]

  const elements: Array<FrameElementSpec> = []
  if (includeBg) {
    elements.push({
      kind: "rect",
      role: "bg",
      fillMode: "bg",
      x: p + cw,
      y: p + cw,
      width: `100% - ${(p + cw) * 2}`,
      height: `100% - ${(p + cw) * 2}`
    })
  }
  for (const path of segments) {
    elements.push({
      kind: "path",
      role: "line",
      fillMode: "none",
      strokeMode: "line",
      strokeWidth: cw,
      path
    })
  }
  return elements
}

/**
 * Arwes `FrameLines`: center-splitting horizontal lines + corner accent ticks.
 */
export const createFrameLinesPaths = (
  options?: FrameLinesOptions
): ReadonlyArray<FrameElementSpec> => {
  const p = options?.padding ?? 0
  const lw = options?.largeLineWidth ?? 1
  const sw = options?.smallLineWidth ?? 1
  const sll = options?.smallLineLength ?? 16
  const includeBg = options?.includeBg ?? true

  const largeLines: ReadonlyArray<FramePathDefinition> = [
    [
      ["M", p, p + lw / 2],
      ["H", "50% + 0.1"]
    ],
    [
      ["M", `100% - ${p + lw / 2}`, p + lw / 2],
      ["H", "50% - 0.1"]
    ],
    [
      ["M", p + lw / 2, `100% - ${p + lw / 2}`],
      ["H", "50% + 0.1"]
    ],
    [
      ["M", `100% - ${p + lw / 2}`, `100% - ${p + lw / 2}`],
      ["H", "50% - 0.1"]
    ]
  ]

  const smallLines: ReadonlyArray<FramePathDefinition> = [
    [
      ["M", p, p + sw / 2],
      ["h", sll]
    ],
    [
      ["M", `100% - ${p}`, p + sw / 2],
      ["h", -sll]
    ],
    [
      ["M", p, `100% - ${p + sw / 2}`],
      ["h", sll]
    ],
    [
      ["M", `100% - ${p}`, `100% - ${p + sw / 2}`],
      ["h", -sll]
    ]
  ]

  const elements: Array<FrameElementSpec> = []
  if (includeBg) {
    elements.push({
      kind: "rect",
      role: "bg",
      fillMode: "bg",
      x: p,
      y: p,
      width: `100% - ${p * 2}`,
      height: `100% - ${p * 2}`
    })
  }
  for (const path of largeLines) {
    elements.push({
      kind: "path",
      role: "line",
      fillMode: "none",
      strokeMode: "line",
      strokeWidth: lw,
      path
    })
  }
  for (const path of smallLines) {
    elements.push({
      kind: "path",
      role: "deco",
      fillMode: "none",
      strokeMode: "deco",
      strokeWidth: sw,
      path
    })
  }
  return elements
}

// ---------------------------------------------------------------------------
// Arwes CSS Clip-Path Helpers
// ---------------------------------------------------------------------------

const toCssSize = (val: number | string): string => (typeof val === "number" ? `${val}px` : val)

export const styleFrameClipOctagon = (options?: {
  readonly squareSize?: number | string | undefined
  readonly leftTop?: boolean | undefined
  readonly rightTop?: boolean | undefined
  readonly rightBottom?: boolean | undefined
  readonly leftBottom?: boolean | undefined
}): string => {
  const ss = toCssSize(options?.squareSize ?? 12)
  const lt = options?.leftTop ?? true
  const rt = options?.rightTop ?? true
  const rb = options?.rightBottom ?? true
  const lb = options?.leftBottom ?? true

  const pts: Array<string> = [
    ...(lt ? [`0 ${ss}`, `${ss} 0`] : ["0 0"]),
    ...(rt ? [`calc(100% - ${ss}) 0`, `100% ${ss}`] : ["100% 0"]),
    ...(rb ? [`100% calc(100% - ${ss})`, `calc(100% - ${ss}) 100%`] : ["100% 100%"]),
    ...(lb ? [`${ss} 100%`, `0 calc(100% - ${ss})`] : ["0 100%"])
  ]
  return `polygon(${pts.join(", ")})`
}

export const styleFrameClipKranox = (options?: {
  readonly squareSize?: number | string | undefined
  readonly strokeWidth?: number | string | undefined
  readonly smallLineLength?: number | string | undefined
  readonly largeLineLength?: number | string | undefined
  readonly padding?: number | string | undefined
}): string => {
  const p = toCssSize(options?.padding ?? 0)
  const ss = toCssSize(options?.squareSize ?? 16)
  const so = `calc(${toCssSize(options?.strokeWidth ?? 1)} / 2)`
  const sll = toCssSize(options?.smallLineLength ?? 16)
  const lll = toCssSize(options?.largeLineLength ?? 64)

  const lines: ReadonlyArray<readonly [string, string]> = [
    [`${so} + ${p} + calc(${ss} * 2)`, `100% - calc(${so} + ${p})`],
    [`${so} + ${p} + ${ss}`, `100% - calc(${so} + ${p} + ${ss})`],
    [`${so} + ${p} + ${ss}`, `${so} + ${p} + ${lll} + calc(${ss} * 3) + ${sll}`],
    [`${so} + ${p}`, `${so} + ${p} + ${lll} + calc(${ss} * 2) + ${sll}`],
    [`${so} + ${p}`, `${so} + ${p} + calc(${ss} * 2) + ${sll}`],
    [`${so} + ${p} + ${ss}`, `${so} + ${p} + ${sll} + ${ss}`],
    [`${so} + ${p} + ${ss}`, `${so} + ${p} + ${ss}`],
    [`${so} + ${p} + calc(${ss} * 2)`, `${so} + ${p}`],
    [`100% - calc(${so} + ${p} + calc(${ss} * 2))`, `${so} + ${p}`],
    [`100% - calc(${so} + ${p} + ${ss})`, `${so} + ${p} + ${ss}`],
    [`100% - calc(${so} + ${p} + ${ss})`, `100% - calc(${so} + ${p} + calc(${ss} * 3) + ${sll} + ${lll})`],
    [`100% - calc(${so} + ${p})`, `100% - calc(${so} + ${p} + calc(${ss} * 2) + ${sll} + ${lll})`],
    [`100% - calc(${so} + ${p})`, `100% - calc(${so} + ${p} + calc(${ss} * 2) + ${sll})`],
    [`100% - calc(${so} + ${p} + ${ss})`, `100% - calc(${so} + ${p} + ${ss} + ${sll})`],
    [`100% - calc(${so} + ${p} + ${ss})`, `100% - calc(${so} + ${p} + ${ss})`],
    [`100% - calc(${so} + ${p} + calc(${ss} * 2))`, `100% - calc(${so} + ${p})`]
  ]

  return `polygon(${lines.map(([x, y]) => `calc(${x}) calc(${y})`).join(", ")})`
}
