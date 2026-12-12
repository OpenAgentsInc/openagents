/**
 * Crisp 2D Tactical Chess Board & Custom SVG Piece Renderer for World Chess.
 *
 * Renders unmistakable 2D Staunton vector icons for all 7 piece types — including
 * a bespoke Monarch emblem (Queen crown + Knight silhouette + radiant core) —
 * plus coordinate labels, Ascension rank markers, legal move highlights, and
 * SVG Queen-ray / Knight-leap trajectory overlays.
 */

import {
  FILES,
  RANKS,
  fileOf,
  findRoyalSquare,
  getLegalReach,
  rankOf,
  squareOf,
  type ChessState,
  type PieceColor,
  type PieceKind
} from "../chess/engine.ts"

const SVG_NS = "http://www.w3.org/2000/svg"

/**
 * Returns crisp, unmistakable 2D vector SVG markup (45x45 viewBox) for each chess piece.
 * White pieces use luminous ivory with slate-obsidian strokes;
 * Black pieces use obsidian-slate with bright silver-ivory strokes;
 * Monarch pieces gleam with radiant gold + cyan/amber accents!
 */
const pieceSvgInner = (kind: PieceKind, color: PieceColor): string => {
  const isWhite = color === "white"
  const fill = isWhite ? "#f4f2ec" : "#1d2230"
  const stroke = isWhite ? "#1c2230" : "#cdd6e8"
  const detail = isWhite ? "#3a465c" : "#9aa8c4"
  const gold = "#ffdf52"
  const accent = isWhite ? "#38e0ff" : "#f9b62c"

  switch (kind) {
    case "pawn":
      return `
        <g fill="${fill}" stroke="${stroke}" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
          <circle cx="22.5" cy="13" r="5.2" />
          <path d="M16.5 20.5 C16.5 18 28.5 18 28.5 20.5 C26.2 23 26 27.5 29.5 32.5 L15.5 32.5 C19 27.5 18.8 23 16.5 20.5 Z" />
          <rect x="11.5" y="33" width="22" height="5" rx="2.2" />
        </g>`

    case "rook":
      return `
        <g fill="${fill}" stroke="${stroke}" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
          <path d="M12 10 L16 10 L16 14 L20 14 L20 10 L25 10 L25 14 L29 14 L29 10 L33 10 L33 18 L30 20.5 L30 31 L34 34 L34 38 L11 38 L11 34 L15 31 L15 20.5 L12 18 Z" />
          <line x1="15" y1="20.5" x2="30" y2="20.5" stroke="${detail}" stroke-width="1.5" />
          <line x1="15" y1="31" x2="30" y2="31" stroke="${detail}" stroke-width="1.5" />
        </g>`

    case "knight":
      return `
        <g fill="${fill}" stroke="${stroke}" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
          <path d="M13 38 L34 38 L34 34 C32 30 33 20 29 13 C27 9.5 23 8 20.5 8 L19 10.5 C15.5 11.5 12 15.5 10.5 20.5 C10 22.2 11.5 24 13.5 23.5 L17.5 21.5 C18.5 21 19.5 21.8 18.5 23.5 C16.5 26.5 14.5 29.5 13 34 Z" />
          <path d="M24 10.5 C27 14 28.5 20 28 29" fill="none" stroke="${detail}" stroke-width="1.6" />
          <circle cx="17.5" cy="15.5" r="1.3" fill="${stroke}" stroke="none" />
          <path d="M11 34 L34 34" stroke="${detail}" stroke-width="1.5" />
        </g>`

    case "bishop":
      return `
        <g fill="${fill}" stroke="${stroke}" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
          <circle cx="22.5" cy="8.5" r="2.6" />
          <path d="M15.5 28 C12.5 23 14.5 15.5 22.5 11.5 C30.5 15.5 32.5 23 29.5 28 Z" />
          <line x1="18.5" y1="18" x2="26.5" y2="23.5" stroke="${accent}" stroke-width="2" />
          <path d="M15 28 L30 28 L31 32.5 L14 32.5 Z" />
          <path d="M10.5 37.5 C15 35.5 30 35.5 34.5 37.5 L33 33 L12 33 Z" />
        </g>`

    case "queen":
      return `
        <g fill="${fill}" stroke="${stroke}" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round">
          <circle cx="8.5" cy="14" r="2.3" fill="${accent}" />
          <circle cx="15" cy="10.5" r="2.3" fill="${accent}" />
          <circle cx="22.5" cy="9" r="2.5" fill="${accent}" />
          <circle cx="30" cy="10.5" r="2.3" fill="${accent}" />
          <circle cx="36.5" cy="14" r="2.3" fill="${accent}" />
          <path d="M10 16.5 L14.5 27 L16 13 L21 26 L22.5 11.5 L24 26 L29 13 L30.5 27 L35 16.5 L32 32 L13 32 Z" />
          <rect x="11.5" y="32.5" width="22" height="5.5" rx="2" />
        </g>`

    case "king":
      return `
        <g fill="${fill}" stroke="${stroke}" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
          <path d="M22.5 5.5 L22.5 13.5 M18.5 9 L26.5 9" stroke="${gold}" stroke-width="2.6" />
          <path d="M12.5 29 C9 23.5 9.5 16 15.5 15.5 C19.5 15.2 21.5 18 22.5 20 C23.5 18 25.5 15.2 29.5 15.5 C35.5 16 36 23.5 32.5 29 Z" />
          <rect x="12" y="29" width="21" height="4" rx="1.5" fill="${gold}" stroke="${stroke}" />
          <rect x="10.5" y="33.5" width="24" height="4.8" rx="2" />
        </g>`

    case "monarch":
      // Bespoke Monarch Emblem: Gilded Queen Coronet + Sculpted Knight Crest + Radiant Star Core!
      return `
        <g stroke-linecap="round" stroke-linejoin="round">
          <circle cx="22.5" cy="22.5" r="19" fill="rgba(255, 223, 82, 0.14)" stroke="${gold}" stroke-width="1.4" stroke-dasharray="3 2.5" />
          <!-- Gilded Queen Crown Points -->
          <path d="M9 17 L13.5 28 L15.5 12 L22.5 23 L29.5 12 L31.5 28 L36 17 L33 32.5 L12 32.5 Z"
                fill="${fill}" stroke="${gold}" stroke-width="1.9" />
          <circle cx="8.5" cy="15" r="2.2" fill="${accent}" stroke="${stroke}" stroke-width="1" />
          <circle cx="15.5" cy="10" r="2.3" fill="${gold}" stroke="${stroke}" stroke-width="1" />
          <circle cx="29.5" cy="10" r="2.3" fill="${gold}" stroke="${stroke}" stroke-width="1" />
          <circle cx="36.5" cy="15" r="2.2" fill="${accent}" stroke="${stroke}" stroke-width="1" />
          <!-- Radiant Sovereign Star Apex -->
          <path d="M22.5 4.5 L24.5 9.5 L29.5 11.5 L24.5 13.5 L22.5 18.5 L20.5 13.5 L15.5 11.5 L20.5 9.5 Z"
                fill="${accent}" stroke="${stroke}" stroke-width="1.1" />
          <!-- Central Knight Crest Silhouette -->
          <path d="M18.5 30 L26.5 30 C26.2 26 26.8 22.5 24.5 20.5 C23 19.3 20.2 20 18.5 22.5 L21 23.2 C20.2 25.2 19 27.2 18.5 30 Z"
                fill="${gold}" stroke="${stroke}" stroke-width="1.1" />
          <rect x="11" y="33" width="23" height="5" rx="2" fill="${gold}" stroke="${stroke}" stroke-width="1.5" />
        </g>`
  }
}

export interface Board2DOptions {
  readonly container: HTMLElement
  readonly onSquareClick: (sq: number) => void
}

export class Board2DController {
  private readonly container: HTMLElement
  private readonly onSquareClick: (sq: number) => void
  private flipped = false
  private lastState: ChessState | null = null
  private lastSelected: number | null = null
  private showMonarchReach = false

  constructor(options: Board2DOptions) {
    this.container = options.container
    this.onSquareClick = options.onSquareClick
  }

  setFlipped(flipped: boolean): void {
    this.flipped = flipped
    if (this.lastState) {
      this.render(this.lastState, this.lastSelected, this.showMonarchReach)
    }
  }

  isFlipped(): boolean {
    return this.flipped
  }

  render(
    state: ChessState,
    selectedSquare: number | null,
    showMonarchReach: boolean
  ): void {
    this.lastState = state
    this.lastSelected = selectedSquare
    this.showMonarchReach = showMonarchReach

    // Compute highlights
    const slideSet = new Set<number>()
    const knightSet = new Set<number>()
    const captureSet = new Set<number>()
    const ascendSet = new Set<number>()

    let reachSource = selectedSquare
    if (reachSource === null && showMonarchReach) {
      const wRoyal = findRoyalSquare(state.board, "white")
      if (wRoyal >= 0 && state.board[wRoyal]?.kind === "monarch") reachSource = wRoyal
      else {
        const bRoyal = findRoyalSquare(state.board, "black")
        if (bRoyal >= 0 && state.board[bRoyal]?.kind === "monarch") reachSource = bRoyal
      }
    }

    if (reachSource !== null) {
      const piece = state.board[reachSource]
      if (piece) {
        const tempState: ChessState =
          piece.color === state.turn ? state : { ...state, turn: piece.color }
        const reach = getLegalReach(tempState, reachSource)
        for (const sq of reach.slideSquares) slideSet.add(sq)
        for (const sq of reach.knightSquares) knightSet.add(sq)
        for (const sq of reach.captureSquares) captureSet.add(sq)
        for (const sq of reach.ascendSquares) ascendSet.add(sq)
      }
    }

    // Build grid DOM
    this.container.innerHTML = ""

    const frame = document.createElement("div")
    frame.className = "board2d-frame"

    const grid = document.createElement("div")
    grid.className = "board2d-grid"

    // Map square -> (col 0..7, row 0..7) in visual order
    const sqToColRow = (sq: number): [number, number] => {
      const f = fileOf(sq)
      const r = rankOf(sq)
      return this.flipped ? [7 - f, r] : [f, 7 - r]
    }

    for (let row = 0; row < 8; row++) {
      for (let col = 0; col < 8; col++) {
        const f = this.flipped ? 7 - col : col
        const r = this.flipped ? row : 7 - row
        const sq = squareOf(f, r)
        const isLight = (f + r) % 2 === 1

        const cell = document.createElement("button")
        cell.type = "button"
        cell.className = `sq2d ${isLight ? "sq2d-light" : "sq2d-dark"}`
        cell.dataset.sq = String(sq)

        // Subtle golden ascension rank border on rank 8 & rank 1
        if (r === 7) cell.classList.add("sq2d-ascend-top")
        if (r === 0) cell.classList.add("sq2d-ascend-bottom")

        if (state.lastMove && (state.lastMove.from === sq || state.lastMove.to === sq)) {
          cell.classList.add(
            state.lastMove.ascendsKing && state.lastMove.to === sq ? "sq2d-ascend" : "sq2d-last"
          )
        }
        if (selectedSquare === sq) cell.classList.add("sq2d-selected")
        if (slideSet.has(sq)) cell.classList.add("sq2d-slide")
        if (knightSet.has(sq)) cell.classList.add("sq2d-knight")
        if (captureSet.has(sq)) cell.classList.add("sq2d-capture")
        if (ascendSet.has(sq)) cell.classList.add("sq2d-ascend")

        // Rank & file labels along edges
        if (col === 0) {
          const rankLbl = document.createElement("span")
          rankLbl.className = "sq2d-coord sq2d-rank"
          rankLbl.textContent = RANKS[r]!
          cell.appendChild(rankLbl)
        }
        if (row === 7) {
          const fileLbl = document.createElement("span")
          fileLbl.className = "sq2d-coord sq2d-file"
          fileLbl.textContent = FILES[f]!
          cell.appendChild(fileLbl)
        }

        // Legal move target pip (when empty square is reachable)
        const piece = state.board[sq]
        if (!piece && (slideSet.has(sq) || knightSet.has(sq) || ascendSet.has(sq))) {
          const pip = document.createElement("span")
          pip.className = ascendSet.has(sq)
            ? "sq2d-pip sq2d-pip-gold"
            : knightSet.has(sq)
              ? "sq2d-pip sq2d-pip-amber"
              : "sq2d-pip sq2d-pip-cyan"
          cell.appendChild(pip)
        }

        // Piece SVG
        if (piece) {
          const svg = document.createElementNS(SVG_NS, "svg")
          svg.setAttribute("viewBox", "0 0 45 45")
          svg.setAttribute("class", `piece2d-svg piece2d-${piece.kind}`)
          svg.setAttribute("aria-label", `${piece.color} ${piece.kind}`)
          svg.innerHTML = pieceSvgInner(piece.kind, piece.color)
          cell.appendChild(svg)
        }

        cell.addEventListener("click", () => this.onSquareClick(sq))
        grid.appendChild(cell)
      }
    }

    // SVG Overlay for Queen rays, Knight-leap arcs & last move arrow
    const overlay = document.createElementNS(SVG_NS, "svg")
    overlay.setAttribute("viewBox", "0 0 800 800")
    overlay.setAttribute("class", "board2d-overlay")

    const sqCenter = (sq: number): [number, number] => {
      const [col, row] = sqToColRow(sq)
      return [col * 100 + 50, row * 100 + 50]
    }

    const addRay = (fromSq: number, toSq: number, color: string, width = 5, opacity = 0.72) => {
      const [x1, y1] = sqCenter(fromSq)
      const [x2, y2] = sqCenter(toSq)
      const line = document.createElementNS(SVG_NS, "line")
      line.setAttribute("x1", String(x1))
      line.setAttribute("y1", String(y1))
      line.setAttribute("x2", String(x2))
      line.setAttribute("y2", String(y2))
      line.setAttribute("stroke", color)
      line.setAttribute("stroke-width", String(width))
      line.setAttribute("stroke-linecap", "round")
      line.setAttribute("opacity", String(opacity))
      overlay.appendChild(line)
    }

    const addKnightArc = (fromSq: number, toSq: number, color: string, width = 5, opacity = 0.85) => {
      const [x1, y1] = sqCenter(fromSq)
      const [x2, y2] = sqCenter(toSq)
      const mx = (x1 + x2) / 2
      const my = (y1 + y2) / 2
      const dx = x2 - x1
      const dy = y2 - y1
      // Perpendicular control offset so every L-leap arcs gracefully
      const cx = mx - dy * 0.22
      const cy = my + dx * 0.22
      const path = document.createElementNS(SVG_NS, "path")
      path.setAttribute("d", `M ${x1} ${y1} Q ${cx} ${cy} ${x2} ${y2}`)
      path.setAttribute("fill", "none")
      path.setAttribute("stroke", color)
      path.setAttribute("stroke-width", String(width))
      path.setAttribute("stroke-linecap", "round")
      path.setAttribute("stroke-dasharray", "12 7")
      path.setAttribute("opacity", String(opacity))
      overlay.appendChild(path)
    }

    // 1. Reach rays & arcs for Monarch / selected piece
    if (reachSource !== null) {
      const piece = state.board[reachSource]
      if (piece) {
        if (
          piece.kind === "monarch" ||
          piece.kind === "queen" ||
          piece.kind === "rook" ||
          piece.kind === "bishop"
        ) {
          for (const toSq of slideSet) {
            addRay(reachSource, toSq, "#38e0ff", 4, 0.48)
          }
        }
        for (const toSq of knightSet) {
          addKnightArc(reachSource, toSq, "#f9b62c", 4.5, 0.78)
        }
      }
    }

    // 2. Last move trajectory
    if (state.lastMove) {
      const lm = state.lastMove
      if (lm.ascendsKing) {
        addRay(lm.from, lm.to, "#ffdf52", 8, 0.92)
      } else if (lm.moveStyle === "knight-leap") {
        addKnightArc(lm.from, lm.to, "#f9b62c", 7, 0.95)
      } else {
        addRay(lm.from, lm.to, lm.captured ? "#f44a5a" : "#38e0ff", 6, 0.85)
      }
    }

    frame.append(grid, overlay)
    this.container.appendChild(frame)
  }
}
