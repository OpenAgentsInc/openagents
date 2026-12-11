/**
 * Fast tactical AI evaluator & search for World Chess.
 * Understands Monarch value (Queen + Knight) and encourages King marches
 * toward the opponent's back rank when the board opens up.
 */

import {
  applyMove,
  fileOf,
  getAllLegalMoves,
  rankOf,
  type ChessMove,
  type ChessState,
  type PieceColor,
  type PieceKind
} from "./engine.ts"

const PIECE_VALUE: Record<PieceKind, number> = {
  pawn: 100,
  knight: 320,
  bishop: 335,
  rook: 500,
  queen: 920,
  king: 0,
  monarch: 1500
}

const CENTER_BONUS = (file: number, rank: number): number => {
  const df = Math.abs(file - 3.5)
  const dr = Math.abs(rank - 3.5)
  return Math.round((7 - (df + dr)) * 6)
}

export const evaluateState = (state: ChessState, perspective: PieceColor): number => {
  if (state.status === "checkmate") {
    return state.winner === perspective ? 100_000 : -100_000
  }
  if (state.status === "stalemate" || state.status === "draw") {
    return 0
  }

  let totalPieces = 0
  for (let sq = 0; sq < 64; sq++) {
    if (state.board[sq]) totalPieces++
  }
  const endgameFactor = totalPieces <= 16 ? 1.0 : 0.35

  let score = 0
  for (let sq = 0; sq < 64; sq++) {
    const p = state.board[sq]
    if (!p) continue
    const f = fileOf(sq)
    const r = rankOf(sq)
    const progress = p.color === "white" ? r : 7 - r

    let val = PIECE_VALUE[p.kind]
    if (p.kind === "pawn") {
      val += progress * 14 + (f >= 2 && f <= 5 ? 8 : 0)
    } else if (p.kind === "king") {
      // Encourage marching the King toward Ascension!
      val += Math.round(progress * progress * 14 * endgameFactor)
    } else if (p.kind === "monarch") {
      val += CENTER_BONUS(f, r) * 2
    } else {
      val += CENTER_BONUS(f, r)
    }

    score += p.color === perspective ? val : -val
  }

  if (state.inCheckColor === perspective) score -= 45
  else if (state.inCheckColor !== null) score += 45

  return score
}

const scoreMoveOrder = (move: ChessMove): number => {
  let s = 0
  if (move.ascendsKing) s += 2000
  if (move.captured) s += PIECE_VALUE[move.captured.kind] * 4 - PIECE_VALUE[move.pieceKind]
  if (move.promotesPawn) s += 800
  if (move.san.endsWith("#")) s += 5000
  if (move.san.endsWith("+")) s += 120
  return s
}

const alphaBeta = (
  state: ChessState,
  depth: number,
  alpha: number,
  beta: number,
  maximizing: boolean,
  perspective: PieceColor
): number => {
  if (depth === 0 || state.status === "checkmate" || state.status === "stalemate" || state.status === "draw") {
    return evaluateState(state, perspective)
  }

  const moves = getAllLegalMoves(state).sort((a, b) => scoreMoveOrder(b) - scoreMoveOrder(a))
  if (moves.length === 0) return evaluateState(state, perspective)

  if (maximizing) {
    let best = -Infinity
    for (const move of moves) {
      const next = applyMove(state, move)
      const val = alphaBeta(next, depth - 1, alpha, beta, false, perspective)
      if (val > best) best = val
      if (best > alpha) alpha = best
      if (beta <= alpha) break
    }
    return best
  } else {
    let best = Infinity
    for (const move of moves) {
      const next = applyMove(state, move)
      const val = alphaBeta(next, depth - 1, alpha, beta, true, perspective)
      if (val < best) best = val
      if (best < beta) beta = best
      if (beta <= alpha) break
    }
    return best
  }
}

export const chooseAiMove = (
  state: ChessState,
  depth = 2
): ChessMove | null => {
  const moves = getAllLegalMoves(state).sort((a, b) => scoreMoveOrder(b) - scoreMoveOrder(a))
  if (moves.length === 0) return null

  const perspective = state.turn
  let bestMove = moves[0]!
  let bestScore = -Infinity

  for (const move of moves) {
    const next = applyMove(state, move)
    if (next.status === "checkmate") return move
    const score = alphaBeta(next, Math.max(0, depth - 1), -Infinity, Infinity, false, perspective)
    if (score > bestScore) {
      bestScore = score
      bestMove = move
    }
  }

  return bestMove
}
