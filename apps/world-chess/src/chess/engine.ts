/**
 * World Chess rules engine — full legal chess + Royal King Ascension.
 *
 * Signature mechanic:
 *   When either side's King reaches the opponent's back rank (rank 8 for White,
 *   rank 1 for Black), the King is immediately REPLACED by the **Monarch** —
 *   a Queen + Knight hybrid that retains Royal status (check & checkmate apply).
 */

export type PieceColor = "white" | "black"

export type PieceKind =
  | "pawn"
  | "knight"
  | "bishop"
  | "rook"
  | "queen"
  | "king"
  | "monarch"

export type MoveStyle = "step" | "slide" | "knight-leap" | "castle" | "en-passant"

export type GameStatus = "playing" | "check" | "checkmate" | "stalemate" | "draw"

export interface ChessPiece {
  readonly id: string
  readonly kind: PieceKind
  readonly color: PieceColor
  readonly hasMoved: boolean
}

export interface ChessMove {
  readonly from: number
  readonly to: number
  readonly pieceId: string
  readonly pieceKind: PieceKind
  readonly color: PieceColor
  readonly moveStyle: MoveStyle
  readonly captured?: ChessPiece | undefined
  readonly enPassantCaptureSquare?: number | undefined
  readonly castleRookFrom?: number | undefined
  readonly castleRookTo?: number | undefined
  readonly promotesPawn?: PieceKind | undefined
  readonly ascendsKing?: boolean | undefined
  readonly san: string
}

export interface ChessState {
  readonly board: ReadonlyArray<ChessPiece | null>
  readonly turn: PieceColor
  readonly enPassantTarget: number | null
  readonly halfmoveClock: number
  readonly fullmoveNumber: number
  readonly status: GameStatus
  readonly winner: PieceColor | null
  readonly inCheckColor: PieceColor | null
  readonly lastMove: ChessMove | null
  readonly history: ReadonlyArray<ChessMove>
  readonly whiteAscended: boolean
  readonly blackAscended: boolean
}

export const FILES = ["a", "b", "c", "d", "e", "f", "g", "h"] as const
export const RANKS = ["1", "2", "3", "4", "5", "6", "7", "8"] as const

export const squareOf = (file: number, rank: number): number => rank * 8 + file
export const fileOf = (sq: number): number => sq & 7
export const rankOf = (sq: number): number => sq >> 3
export const inBounds = (file: number, rank: number): boolean =>
  file >= 0 && file < 8 && rank >= 0 && rank < 8

export const opponentOf = (color: PieceColor): PieceColor =>
  color === "white" ? "black" : "white"

export const squareName = (sq: number): string =>
  `${FILES[fileOf(sq)]}${RANKS[rankOf(sq)]}`

export const parseSquare = (name: string): number => {
  const file = FILES.indexOf(name[0]?.toLowerCase() as (typeof FILES)[number])
  const rank = RANKS.indexOf(name[1] as (typeof RANKS)[number])
  if (file < 0 || rank < 0) {
    throw new Error(`Invalid square name: ${name}`)
  }
  return squareOf(file, rank)
}

export const PIECE_LABEL: Record<PieceKind, string> = {
  pawn: "Pawn",
  knight: "Knight",
  bishop: "Bishop",
  rook: "Rook",
  queen: "Queen",
  king: "King",
  monarch: "Monarch"
}

export const PIECE_SYMBOL: Record<PieceKind, string> = {
  pawn: "",
  knight: "N",
  bishop: "B",
  rook: "R",
  queen: "Q",
  king: "K",
  monarch: "M"
}

export const PIECE_GLYPH: Record<PieceColor, Record<PieceKind, string>> = {
  white: {
    pawn: "♙",
    knight: "♘",
    bishop: "♗",
    rook: "♖",
    queen: "♕",
    king: "♔",
    monarch: "✦"
  },
  black: {
    pawn: "♟",
    knight: "♞",
    bishop: "♝",
    rook: "♜",
    queen: "♛",
    king: "♚",
    monarch: "✦"
  }
}

const KNIGHT_DELTAS: ReadonlyArray<readonly [number, number]> = [
  [-2, -1],
  [-2, 1],
  [-1, -2],
  [-1, 2],
  [1, -2],
  [1, 2],
  [2, -1],
  [2, 1]
]

const ORTHO_DIRS: ReadonlyArray<readonly [number, number]> = [
  [1, 0],
  [-1, 0],
  [0, 1],
  [0, -1]
]

const DIAG_DIRS: ReadonlyArray<readonly [number, number]> = [
  [1, 1],
  [1, -1],
  [-1, 1],
  [-1, -1]
]

const QUEEN_DIRS: ReadonlyArray<readonly [number, number]> = [...ORTHO_DIRS, ...DIAG_DIRS]

export const isRoyalPiece = (piece: ChessPiece | null): boolean =>
  piece !== null && (piece.kind === "king" || piece.kind === "monarch")

export const findRoyalSquare = (
  board: ReadonlyArray<ChessPiece | null>,
  color: PieceColor
): number => {
  for (let i = 0; i < 64; i++) {
    const p = board[i]
    if (p && p.color === color && (p.kind === "king" || p.kind === "monarch")) {
      return i
    }
  }
  return -1
}

export const isSquareAttacked = (
  board: ReadonlyArray<ChessPiece | null>,
  sq: number,
  byColor: PieceColor
): boolean => {
  const f = fileOf(sq)
  const r = rankOf(sq)

  // 1. Pawn attacks
  const pawnFromRank = byColor === "white" ? r - 1 : r + 1
  if (pawnFromRank >= 0 && pawnFromRank < 8) {
    for (const df of [-1, 1]) {
      const pf = f + df
      if (pf >= 0 && pf < 8) {
        const p = board[squareOf(pf, pawnFromRank)]
        if (p && p.color === byColor && p.kind === "pawn") return true
      }
    }
  }

  // 2. Knight AND Monarch knight-leap attacks
  for (const [df, dr] of KNIGHT_DELTAS) {
    const nf = f + df
    const nr = r + dr
    if (inBounds(nf, nr)) {
      const p = board[squareOf(nf, nr)]
      if (p && p.color === byColor && (p.kind === "knight" || p.kind === "monarch")) {
        return true
      }
    }
  }

  // 3. Orthogonal sliders (Rook, Queen, Monarch)
  for (const [df, dr] of ORTHO_DIRS) {
    let nf = f + df
    let nr = r + dr
    while (inBounds(nf, nr)) {
      const p = board[squareOf(nf, nr)]
      if (p) {
        if (
          p.color === byColor &&
          (p.kind === "rook" || p.kind === "queen" || p.kind === "monarch")
        ) {
          return true
        }
        break
      }
      nf += df
      nr += dr
    }
  }

  // 4. Diagonal sliders (Bishop, Queen, Monarch)
  for (const [df, dr] of DIAG_DIRS) {
    let nf = f + df
    let nr = r + dr
    while (inBounds(nf, nr)) {
      const p = board[squareOf(nf, nr)]
      if (p) {
        if (
          p.color === byColor &&
          (p.kind === "bishop" || p.kind === "queen" || p.kind === "monarch")
        ) {
          return true
        }
        break
      }
      nf += df
      nr += dr
    }
  }

  // 5. Adjacent King (Monarch already covered by sliders)
  for (const [df, dr] of QUEEN_DIRS) {
    const nf = f + df
    const nr = r + dr
    if (inBounds(nf, nr)) {
      const p = board[squareOf(nf, nr)]
      if (p && p.color === byColor && p.kind === "king") return true
    }
  }

  return false
}

export const isInCheck = (
  board: ReadonlyArray<ChessPiece | null>,
  color: PieceColor
): boolean => {
  const royalSq = findRoyalSquare(board, color)
  if (royalSq < 0) return false
  return isSquareAttacked(board, royalSq, opponentOf(color))
}

interface RawMove {
  from: number
  to: number
  piece: ChessPiece
  moveStyle: MoveStyle
  captured?: ChessPiece | undefined
  enPassantCaptureSquare?: number | undefined
  castleRookFrom?: number | undefined
  castleRookTo?: number | undefined
  promotesPawn?: PieceKind | undefined
  ascendsKing?: boolean | undefined
}

const applyRawMoveToBoard = (
  board: ReadonlyArray<ChessPiece | null>,
  move: RawMove
): Array<ChessPiece | null> => {
  const next = board.slice()
  next[move.from] = null

  if (move.enPassantCaptureSquare !== undefined) {
    next[move.enPassantCaptureSquare] = null
  }

  if (move.castleRookFrom !== undefined && move.castleRookTo !== undefined) {
    const rook = next[move.castleRookFrom]
    next[move.castleRookFrom] = null
    if (rook) {
      next[move.castleRookTo] = { ...rook, hasMoved: true }
    }
  }

  const nextKind: PieceKind = move.ascendsKing
    ? "monarch"
    : move.promotesPawn
      ? move.promotesPawn
      : move.piece.kind

  next[move.to] = {
    ...move.piece,
    kind: nextKind,
    hasMoved: true
  }

  return next
}

const generatePseudoMovesForSquare = (
  state: Pick<ChessState, "board" | "enPassantTarget">,
  from: number
): RawMove[] => {
  const piece = state.board[from]
  if (!piece) return []

  const moves: RawMove[] = []
  const f = fileOf(from)
  const r = rankOf(from)
  const enemy = opponentOf(piece.color)

  const addRay = (dirs: ReadonlyArray<readonly [number, number]>) => {
    for (const [df, dr] of dirs) {
      let nf = f + df
      let nr = r + dr
      while (inBounds(nf, nr)) {
        const to = squareOf(nf, nr)
        const target = state.board[to]
        if (!target) {
          moves.push({ from, to, piece, moveStyle: "slide" })
        } else {
          if (target.color === enemy) {
            moves.push({ from, to, piece, moveStyle: "slide", captured: target })
          }
          break
        }
        nf += df
        nr += dr
      }
    }
  }

  const addKnightLeaps = () => {
    for (const [df, dr] of KNIGHT_DELTAS) {
      const nf = f + df
      const nr = r + dr
      if (!inBounds(nf, nr)) continue
      const to = squareOf(nf, nr)
      const target = state.board[to]
      if (!target) {
        moves.push({ from, to, piece, moveStyle: "knight-leap" })
      } else if (target.color === enemy) {
        moves.push({ from, to, piece, moveStyle: "knight-leap", captured: target })
      }
    }
  }

  switch (piece.kind) {
    case "pawn": {
      const dir = piece.color === "white" ? 1 : -1
      const startRank = piece.color === "white" ? 1 : 6
      const promoRank = piece.color === "white" ? 7 : 0

      // 1-step forward
      const r1 = r + dir
      if (inBounds(f, r1)) {
        const sq1 = squareOf(f, r1)
        if (!state.board[sq1]) {
          moves.push({
            from,
            to: sq1,
            piece,
            moveStyle: "step",
            promotesPawn: r1 === promoRank ? "queen" : undefined
          })
          // 2-step forward from start rank
          const r2 = r + dir * 2
          if (r === startRank && inBounds(f, r2)) {
            const sq2 = squareOf(f, r2)
            if (!state.board[sq2]) {
              moves.push({ from, to: sq2, piece, moveStyle: "step" })
            }
          }
        }
      }

      // Diagonal captures + en passant
      for (const df of [-1, 1]) {
        const nf = f + df
        if (!inBounds(nf, r1)) continue
        const to = squareOf(nf, r1)
        const target = state.board[to]
        if (target && target.color === enemy) {
          moves.push({
            from,
            to,
            piece,
            moveStyle: "step",
            captured: target,
            promotesPawn: r1 === promoRank ? "queen" : undefined
          })
        } else if (state.enPassantTarget === to) {
          const capSq = squareOf(nf, r)
          const capPiece = state.board[capSq]
          if (capPiece && capPiece.color === enemy && capPiece.kind === "pawn") {
            moves.push({
              from,
              to,
              piece,
              moveStyle: "en-passant",
              captured: capPiece,
              enPassantCaptureSquare: capSq
            })
          }
        }
      }
      break
    }

    case "knight":
      addKnightLeaps()
      break

    case "bishop":
      addRay(DIAG_DIRS)
      break

    case "rook":
      addRay(ORTHO_DIRS)
      break

    case "queen":
      addRay(QUEEN_DIRS)
      break

    case "king": {
      const ascendRank = piece.color === "white" ? 7 : 0
      for (const [df, dr] of QUEEN_DIRS) {
        const nf = f + df
        const nr = r + dr
        if (!inBounds(nf, nr)) continue
        const to = squareOf(nf, nr)
        const target = state.board[to]
        if (!target || target.color === enemy) {
          moves.push({
            from,
            to,
            piece,
            moveStyle: "step",
            captured: target ?? undefined,
            ascendsKing: nr === ascendRank
          })
        }
      }

      // Castling (only for unmoved King on home rank)
      const homeRank = piece.color === "white" ? 0 : 7
      if (!piece.hasMoved && r === homeRank && f === 4 && !isSquareAttacked(state.board, from, enemy)) {
        // Kingside
        const ksRookSq = squareOf(7, homeRank)
        const ksRook = state.board[ksRookSq]
        if (
          ksRook &&
          ksRook.color === piece.color &&
          ksRook.kind === "rook" &&
          !ksRook.hasMoved &&
          !state.board[squareOf(5, homeRank)] &&
          !state.board[squareOf(6, homeRank)] &&
          !isSquareAttacked(state.board, squareOf(5, homeRank), enemy) &&
          !isSquareAttacked(state.board, squareOf(6, homeRank), enemy)
        ) {
          moves.push({
            from,
            to: squareOf(6, homeRank),
            piece,
            moveStyle: "castle",
            castleRookFrom: ksRookSq,
            castleRookTo: squareOf(5, homeRank)
          })
        }

        // Queenside
        const qsRookSq = squareOf(0, homeRank)
        const qsRook = state.board[qsRookSq]
        if (
          qsRook &&
          qsRook.color === piece.color &&
          qsRook.kind === "rook" &&
          !qsRook.hasMoved &&
          !state.board[squareOf(1, homeRank)] &&
          !state.board[squareOf(2, homeRank)] &&
          !state.board[squareOf(3, homeRank)] &&
          !isSquareAttacked(state.board, squareOf(3, homeRank), enemy) &&
          !isSquareAttacked(state.board, squareOf(2, homeRank), enemy)
        ) {
          moves.push({
            from,
            to: squareOf(2, homeRank),
            piece,
            moveStyle: "castle",
            castleRookFrom: qsRookSq,
            castleRookTo: squareOf(3, homeRank)
          })
        }
      }
      break
    }

    case "monarch":
      // Queen rays + Knight leaps!
      addRay(QUEEN_DIRS)
      addKnightLeaps()
      break
  }

  return moves
}

const formatSan = (
  move: RawMove,
  givesCheck: boolean,
  givesMate: boolean
): string => {
  if (move.moveStyle === "castle") {
    const base = fileOf(move.to) === 6 ? "O-O" : "O-O-O"
    return `${base}${givesMate ? "#" : givesCheck ? "+" : ""}`
  }

  const captureStr = move.captured ? "×" : ""
  const fromPrefix =
    move.piece.kind === "pawn"
      ? move.captured
        ? FILES[fileOf(move.from)]
        : ""
      : `${PIECE_SYMBOL[move.piece.kind]}${squareName(move.from)}`

  const dest = squareName(move.to)
  const promo = move.ascendsKing
    ? "=M!"
    : move.promotesPawn
      ? `=${PIECE_SYMBOL[move.promotesPawn]}`
      : ""
  const suffix = givesMate ? "#" : givesCheck ? "+" : ""

  if (move.piece.kind === "pawn") {
    return `${fromPrefix}${captureStr}${dest}${promo}${suffix}`
  }
  return `${fromPrefix}${captureStr || "-"}${dest}${promo}${suffix}`
}

export const getLegalMovesForSquare = (
  state: ChessState,
  from: number
): ChessMove[] => {
  const piece = state.board[from]
  if (!piece || piece.color !== state.turn) return []

  const pseudo = generatePseudoMovesForSquare(state, from)
  const legal: ChessMove[] = []
  const enemy = opponentOf(piece.color)

  for (const raw of pseudo) {
    const nextBoard = applyRawMoveToBoard(state.board, raw)
    if (isInCheck(nextBoard, piece.color)) continue

    const givesCheck = isInCheck(nextBoard, enemy)
    // Check if enemy has any legal reply (only if in check for `#` marker)
    let givesMate = false
    if (givesCheck) {
      givesMate = !hasAnyLegalMove(nextBoard, enemy, null)
    }

    legal.push({
      from: raw.from,
      to: raw.to,
      pieceId: raw.piece.id,
      pieceKind: raw.piece.kind,
      color: raw.piece.color,
      moveStyle: raw.moveStyle,
      captured: raw.captured,
      enPassantCaptureSquare: raw.enPassantCaptureSquare,
      castleRookFrom: raw.castleRookFrom,
      castleRookTo: raw.castleRookTo,
      promotesPawn: raw.promotesPawn,
      ascendsKing: raw.ascendsKing,
      san: formatSan(raw, givesCheck, givesMate)
    })
  }

  return legal
}

const hasAnyLegalMove = (
  board: ReadonlyArray<ChessPiece | null>,
  color: PieceColor,
  enPassantTarget: number | null
): boolean => {
  for (let sq = 0; sq < 64; sq++) {
    const p = board[sq]
    if (!p || p.color !== color) continue
    const pseudo = generatePseudoMovesForSquare({ board, enPassantTarget }, sq)
    for (const raw of pseudo) {
      const nextBoard = applyRawMoveToBoard(board, raw)
      if (!isInCheck(nextBoard, color)) return true
    }
  }
  return false
}

export const getAllLegalMoves = (state: ChessState): ChessMove[] => {
  const all: ChessMove[] = []
  for (let sq = 0; sq < 64; sq++) {
    const p = state.board[sq]
    if (p && p.color === state.turn) {
      all.push(...getLegalMovesForSquare(state, sq))
    }
  }
  return all
}

export const applyMove = (state: ChessState, move: ChessMove): ChessState => {
  const piece = state.board[move.from]
  if (!piece) {
    throw new Error(`No piece at ${squareName(move.from)}`)
  }

  const nextBoard = applyRawMoveToBoard(state.board, {
    from: move.from,
    to: move.to,
    piece,
    moveStyle: move.moveStyle,
    captured: move.captured,
    enPassantCaptureSquare: move.enPassantCaptureSquare,
    castleRookFrom: move.castleRookFrom,
    castleRookTo: move.castleRookTo,
    promotesPawn: move.promotesPawn,
    ascendsKing: move.ascendsKing
  })

  let nextEnPassant: number | null = null
  if (piece.kind === "pawn" && Math.abs(rankOf(move.to) - rankOf(move.from)) === 2) {
    nextEnPassant = squareOf(fileOf(move.from), (rankOf(move.from) + rankOf(move.to)) / 2)
  }

  const nextTurn = opponentOf(state.turn)
  const nextHalfmove =
    piece.kind === "pawn" || move.captured !== undefined || move.ascendsKing
      ? 0
      : state.halfmoveClock + 1
  const nextFullmove = state.turn === "black" ? state.fullmoveNumber + 1 : state.fullmoveNumber

  const opponentChecked = isInCheck(nextBoard, nextTurn)
  const opponentHasMoves = hasAnyLegalMove(nextBoard, nextTurn, nextEnPassant)

  let status: GameStatus = "playing"
  let winner: PieceColor | null = null
  if (!opponentHasMoves) {
    if (opponentChecked) {
      status = "checkmate"
      winner = state.turn
    } else {
      status = "stalemate"
    }
  } else if (nextHalfmove >= 100) {
    status = "draw"
  } else if (opponentChecked) {
    status = "check"
  }

  return {
    board: nextBoard,
    turn: nextTurn,
    enPassantTarget: nextEnPassant,
    halfmoveClock: nextHalfmove,
    fullmoveNumber: nextFullmove,
    status,
    winner,
    inCheckColor: opponentChecked ? nextTurn : null,
    lastMove: move,
    history: [...state.history, move],
    whiteAscended: state.whiteAscended || (move.ascendsKing === true && state.turn === "white"),
    blackAscended: state.blackAscended || (move.ascendsKing === true && state.turn === "black")
  }
}

export const findLegalMove = (
  state: ChessState,
  fromSq: number,
  toSq: number
): ChessMove | null => {
  const moves = getLegalMovesForSquare(state, fromSq)
  return moves.find((m) => m.to === toSq) ?? null
}

export interface PiecePlacement {
  readonly square: string
  readonly kind: PieceKind
  readonly color: PieceColor
  readonly id?: string
  readonly hasMoved?: boolean
}

export const createCustomPosition = (
  placements: ReadonlyArray<PiecePlacement>,
  turn: PieceColor = "white"
): ChessState => {
  const board: Array<ChessPiece | null> = new Array(64).fill(null)
  const counters: Record<string, number> = {}
  let whiteAscended = false
  let blackAscended = false

  for (const item of placements) {
    const sq = parseSquare(item.square)
    const key = `${item.color[0]}-${item.kind}`
    counters[key] = (counters[key] ?? 0) + 1
    const id = item.id ?? `${key}-${counters[key]}`
    board[sq] = {
      id,
      kind: item.kind,
      color: item.color,
      hasMoved: item.hasMoved ?? true
    }
    if (item.kind === "monarch") {
      if (item.color === "white") whiteAscended = true
      else blackAscended = true
    }
  }

  const inCheckNow = isInCheck(board, turn)
  const hasMoves = hasAnyLegalMove(board, turn, null)
  let status: GameStatus = "playing"
  let winner: PieceColor | null = null
  if (!hasMoves) {
    if (inCheckNow) {
      status = "checkmate"
      winner = opponentOf(turn)
    } else {
      status = "stalemate"
    }
  } else if (inCheckNow) {
    status = "check"
  }

  return {
    board,
    turn,
    enPassantTarget: null,
    halfmoveClock: 0,
    fullmoveNumber: 1,
    status,
    winner,
    inCheckColor: inCheckNow ? turn : null,
    lastMove: null,
    history: [],
    whiteAscended,
    blackAscended
  }
}

export const createStandardChessState = (): ChessState => {
  const backRank: ReadonlyArray<PieceKind> = [
    "rook",
    "knight",
    "bishop",
    "queen",
    "king",
    "bishop",
    "knight",
    "rook"
  ]

  const placements: PiecePlacement[] = []
  for (let f = 0; f < 8; f++) {
    placements.push({
      square: `${FILES[f]}1`,
      kind: backRank[f]!,
      color: "white",
      id: `w-${backRank[f]}-${f}`,
      hasMoved: false
    })
    placements.push({
      square: `${FILES[f]}2`,
      kind: "pawn",
      color: "white",
      id: `w-pawn-${f}`,
      hasMoved: false
    })
    placements.push({
      square: `${FILES[f]}7`,
      kind: "pawn",
      color: "black",
      id: `b-pawn-${f}`,
      hasMoved: false
    })
    placements.push({
      square: `${FILES[f]}8`,
      kind: backRank[f]!,
      color: "black",
      id: `b-${backRank[f]}-${f}`,
      hasMoved: false
    })
  }

  return createCustomPosition(placements, "white")
}

/**
 * Endgame preset where both Kings can race for Ascension right away.
 */
export const createKingMarchPreset = (): ChessState =>
  createCustomPosition(
    [
      { square: "e5", kind: "king", color: "white", id: "w-king-4" },
      { square: "a1", kind: "rook", color: "white", id: "w-rook-0" },
      { square: "c4", kind: "bishop", color: "white", id: "w-bishop-2" },
      { square: "d4", kind: "pawn", color: "white", id: "w-pawn-3" },
      { square: "f4", kind: "pawn", color: "white", id: "w-pawn-5" },
      { square: "g2", kind: "pawn", color: "white", id: "w-pawn-6" },
      { square: "h2", kind: "pawn", color: "white", id: "w-pawn-7" },

      { square: "b7", kind: "king", color: "black", id: "b-king-4" },
      { square: "h8", kind: "rook", color: "black", id: "b-rook-7" },
      { square: "f6", kind: "knight", color: "black", id: "b-knight-6" },
      { square: "a6", kind: "pawn", color: "black", id: "b-pawn-0" },
      { square: "b6", kind: "pawn", color: "black", id: "b-pawn-1" },
      { square: "g7", kind: "pawn", color: "black", id: "b-pawn-6" },
      { square: "h6", kind: "pawn", color: "black", id: "b-pawn-7" }
    ],
    "white"
  )

/**
 * Monarch Duel preset: both sides already have an Ascended Monarch!
 */
export const createMonarchDuelPreset = (): ChessState =>
  createCustomPosition(
    [
      { square: "d3", kind: "monarch", color: "white", id: "w-king-4" },
      { square: "a1", kind: "rook", color: "white", id: "w-rook-0" },
      { square: "f1", kind: "bishop", color: "white", id: "w-bishop-5" },
      { square: "b2", kind: "pawn", color: "white", id: "w-pawn-1" },
      { square: "c2", kind: "pawn", color: "white", id: "w-pawn-2" },
      { square: "g2", kind: "pawn", color: "white", id: "w-pawn-6" },

      { square: "e6", kind: "monarch", color: "black", id: "b-king-4" },
      { square: "h8", kind: "rook", color: "black", id: "b-rook-7" },
      { square: "c8", kind: "bishop", color: "black", id: "b-bishop-2" },
      { square: "b7", kind: "pawn", color: "black", id: "b-pawn-1" },
      { square: "f7", kind: "pawn", color: "black", id: "b-pawn-5" },
      { square: "g7", kind: "pawn", color: "black", id: "b-pawn-6" }
    ],
    "white"
  )

/**
 * Computes the complete Queen-ray + Knight-leap reach of a Monarch (or any piece)
 * for 3D visualization overlays.
 */
export interface PieceReach {
  readonly slideSquares: ReadonlyArray<number>
  readonly knightSquares: ReadonlyArray<number>
  readonly captureSquares: ReadonlyArray<number>
  readonly ascendSquares: ReadonlyArray<number>
}

export const getLegalReach = (state: ChessState, sq: number): PieceReach => {
  const moves = getLegalMovesForSquare(state, sq)
  const slideSquares: number[] = []
  const knightSquares: number[] = []
  const captureSquares: number[] = []
  const ascendSquares: number[] = []

  for (const m of moves) {
    if (m.ascendsKing) ascendSquares.push(m.to)
    if (m.captured) captureSquares.push(m.to)
    if (m.moveStyle === "knight-leap") {
      knightSquares.push(m.to)
    } else {
      slideSquares.push(m.to)
    }
  }

  return { slideSquares, knightSquares, captureSquares, ascendSquares }
}
