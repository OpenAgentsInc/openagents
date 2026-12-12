/**
 * Scalable tactical AI evaluator & search for World Chess (200–2400 ELO).
 *
 * - 200–400  (Chaos Beginner): mostly random moves, blunders freely
 * - 500–800  (Novice):         depth 1 with high eval noise
 * - 900–1200 (Club Player):    depth 2 with moderate noise
 * - 1300–1600 (Tactician):     depth 2 + capture quiescence, low noise
 * - 1700–2000 (Master):        depth 3 alpha-beta + quiescence
 * - 2100–2400 (Grandmaster):   depth 3–4 alpha-beta + quiescence, zero noise,
 *                              sharp Monarch & King Ascension evaluation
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

export const MIN_AI_ELO = 200
export const MAX_AI_ELO = 2400
export const DEFAULT_AI_ELO = 1200

export interface AiTierInfo {
  readonly label: string
  readonly tone: "dumb" | "casual" | "strong" | "max"
}

export const getAiTierInfo = (elo: number): AiTierInfo => {
  if (elo <= 400) return { label: "Chaos Beginner", tone: "dumb" }
  if (elo <= 800) return { label: "Novice", tone: "dumb" }
  if (elo <= 1200) return { label: "Club Player", tone: "casual" }
  if (elo <= 1600) return { label: "Tactician", tone: "strong" }
  if (elo <= 2000) return { label: "Master", tone: "strong" }
  return { label: "Grandmaster", tone: "max" }
}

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
  return Math.round((7 - (df + dr)) * 7)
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
      val += progress * 15 + (f >= 2 && f <= 5 ? 10 : 0)
    } else if (p.kind === "king") {
      // Encourage marching the King toward Ascension on the opponent's back rank
      val += Math.round(progress * progress * 15 * endgameFactor)
    } else if (p.kind === "monarch") {
      val += CENTER_BONUS(f, r) * 2
    } else {
      val += CENTER_BONUS(f, r)
    }

    score += p.color === perspective ? val : -val
  }

  if (state.inCheckColor === perspective) score -= 50
  else if (state.inCheckColor !== null) score += 50

  return score
}

const scoreMoveOrder = (move: ChessMove): number => {
  let s = 0
  if (move.ascendsKing) s += 2400
  if (move.captured) s += PIECE_VALUE[move.captured.kind] * 5 - PIECE_VALUE[move.pieceKind]
  if (move.promotesPawn) s += 900
  if (move.san.endsWith("#")) s += 8000
  if (move.san.endsWith("+")) s += 140
  return s
}

interface SearchBudget {
  nodes: number
  readonly maxNodes: number
}

const quiescence = (
  state: ChessState,
  alpha: number,
  beta: number,
  maximizing: boolean,
  perspective: PieceColor,
  qDepth: number,
  budget: SearchBudget
): number => {
  budget.nodes++
  const standPat = evaluateState(state, perspective)
  if (
    qDepth <= 0 ||
    budget.nodes >= budget.maxNodes ||
    state.status === "checkmate" ||
    state.status === "stalemate" ||
    state.status === "draw"
  ) {
    return standPat
  }

  if (maximizing) {
    if (standPat >= beta) return beta
    if (standPat > alpha) alpha = standPat
  } else {
    if (standPat <= alpha) return alpha
    if (standPat < beta) beta = standPat
  }

  const tactical = getAllLegalMoves(state)
    .filter((m) => m.captured !== undefined || m.ascendsKing === true || m.promotesPawn !== undefined)
    .sort((a, b) => scoreMoveOrder(b) - scoreMoveOrder(a))

  if (tactical.length === 0) return standPat

  if (maximizing) {
    let best = standPat
    for (const move of tactical) {
      const next = applyMove(state, move)
      const val = quiescence(next, alpha, beta, false, perspective, qDepth - 1, budget)
      if (val > best) best = val
      if (best > alpha) alpha = best
      if (beta <= alpha || budget.nodes >= budget.maxNodes) break
    }
    return best
  } else {
    let best = standPat
    for (const move of tactical) {
      const next = applyMove(state, move)
      const val = quiescence(next, alpha, beta, true, perspective, qDepth - 1, budget)
      if (val < best) best = val
      if (best < beta) beta = best
      if (beta <= alpha || budget.nodes >= budget.maxNodes) break
    }
    return best
  }
}

const alphaBeta = (
  state: ChessState,
  depth: number,
  alpha: number,
  beta: number,
  maximizing: boolean,
  perspective: PieceColor,
  useQuiescence: boolean,
  budget: SearchBudget
): number => {
  budget.nodes++
  if (
    state.status === "checkmate" ||
    state.status === "stalemate" ||
    state.status === "draw" ||
    budget.nodes >= budget.maxNodes
  ) {
    // Prefer faster checkmates when winning
    const raw = evaluateState(state, perspective)
    if (raw > 50_000) return raw + depth * 50
    if (raw < -50_000) return raw - depth * 50
    return raw
  }

  if (depth === 0) {
    return useQuiescence
      ? quiescence(state, alpha, beta, maximizing, perspective, 2, budget)
      : evaluateState(state, perspective)
  }

  const moves = getAllLegalMoves(state).sort((a, b) => scoreMoveOrder(b) - scoreMoveOrder(a))
  if (moves.length === 0) return evaluateState(state, perspective)

  if (maximizing) {
    let best = -Infinity
    for (const move of moves) {
      const next = applyMove(state, move)
      const val = alphaBeta(next, depth - 1, alpha, beta, false, perspective, useQuiescence, budget)
      if (val > best) best = val
      if (best > alpha) alpha = best
      if (beta <= alpha || budget.nodes >= budget.maxNodes) break
    }
    return best
  } else {
    let best = Infinity
    for (const move of moves) {
      const next = applyMove(state, move)
      const val = alphaBeta(next, depth - 1, alpha, beta, true, perspective, useQuiescence, budget)
      if (val < best) best = val
      if (best < beta) beta = best
      if (beta <= alpha || budget.nodes >= budget.maxNodes) break
    }
    return best
  }
}

export interface ChooseAiMoveOptions {
  readonly elo?: number | undefined
  readonly depth?: number | undefined
}

export const chooseAiMove = (
  state: ChessState,
  options?: ChooseAiMoveOptions | number
): ChessMove | null => {
  const moves = getAllLegalMoves(state).sort((a, b) => scoreMoveOrder(b) - scoreMoveOrder(a))
  if (moves.length === 0) return null

  const elo =
    typeof options === "number"
      ? 1600
      : Math.max(MIN_AI_ELO, Math.min(MAX_AI_ELO, options?.elo ?? DEFAULT_AI_ELO))

  // Super dumb tier (200–400): mostly random legal moves!
  if (typeof options !== "number" && elo <= 400) {
    const randomChance = elo <= 200 ? 0.92 : elo <= 300 ? 0.8 : 0.65
    if (Math.random() < randomChance) {
      return moves[Math.floor(Math.random() * moves.length)]!
    }
  }

  // Map ELO -> search depth, quiescence, node budget, and centipawn noise
  let depth: number
  let useQuiescence = false
  let noiseCp = 0
  let maxNodes = 8_000

  if (typeof options === "number") {
    depth = Math.max(1, options)
    useQuiescence = depth >= 2
    noiseCp = 0
    maxNodes = 16_000
  } else if (options?.depth !== undefined) {
    depth = Math.max(1, options.depth)
    useQuiescence = elo >= 1300
    noiseCp = 0
    maxNodes = 20_000
  } else if (elo <= 800) {
    depth = 1
    useQuiescence = false
    noiseCp = Math.round(((900 - elo) / 500) * 340) // 68..340 cp
    maxNodes = 2_000
  } else if (elo <= 1200) {
    depth = 2
    useQuiescence = false
    noiseCp = Math.round(((1300 - elo) / 400) * 110) // 28..110 cp
    maxNodes = 6_000
  } else if (elo <= 1600) {
    depth = 2
    useQuiescence = true
    noiseCp = Math.round(((1700 - elo) / 400) * 35) // 9..35 cp
    maxNodes = 12_000
  } else if (elo <= 2000) {
    depth = 3
    useQuiescence = true
    noiseCp = Math.round(((2100 - elo) / 400) * 10) // 2..10 cp
    maxNodes = 22_000
  } else {
    // 2100–2400 Grandmaster: deep search + quiescence + zero noise!
    depth = moves.length <= 16 && elo >= 2300 ? 4 : 3
    useQuiescence = true
    noiseCp = 0
    maxNodes = elo >= 2300 ? 45_000 : 32_000
  }

  const perspective = state.turn
  const budget: SearchBudget = { nodes: 0, maxNodes }
  let bestMove = moves[0]!
  let bestScore = -Infinity

  for (const move of moves) {
    const next = applyMove(state, move)
    if (next.status === "checkmate") return move
    let score = alphaBeta(
      next,
      Math.max(0, depth - 1),
      -Infinity,
      Infinity,
      false,
      perspective,
      useQuiescence,
      budget
    )
    if (noiseCp > 0) {
      score += (Math.random() * 2 - 1) * noiseCp
    }
    if (score > bestScore) {
      bestScore = score
      bestMove = move
    }
    if (budget.nodes >= budget.maxNodes) break
  }

  return bestMove
}
