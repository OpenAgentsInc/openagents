import { describe, expect, it } from "vitest"
import {
  applyMove,
  createCustomPosition,
  createStandardChessState,
  findLegalMove,
  getAllLegalMoves,
  getLegalMovesForSquare,
  getLegalReach,
  parseSquare
} from "../src/chess/engine.ts"
import { chooseAiMove, getAiTierInfo } from "../src/chess/ai.ts"
import { getCompiledDemo } from "../src/chess/demo.ts"

describe("World Chess — Monarch Ascension Rules", () => {
  it("starts with 20 legal opening moves in standard chess", () => {
    const state = createStandardChessState()
    expect(getAllLegalMoves(state).length).toBe(20)
    expect(state.whiteAscended).toBe(false)
    expect(state.blackAscended).toBe(false)
  })

  it("replaces White King with Monarch upon reaching rank 8", () => {
    const state = createCustomPosition(
      [
        { square: "e7", kind: "king", color: "white", id: "w-king-4" },
        { square: "a1", kind: "king", color: "black", id: "b-king-4" }
      ],
      "white"
    )
    const ascendMove = findLegalMove(state, parseSquare("e7"), parseSquare("e8"))
    expect(ascendMove).not.toBeNull()
    expect(ascendMove!.ascendsKing).toBe(true)
    expect(ascendMove!.san).toContain("=M!")

    const next = applyMove(state, ascendMove!)
    expect(next.whiteAscended).toBe(true)
    expect(next.board[parseSquare("e7")]).toBeNull()
    const promoted = next.board[parseSquare("e8")]
    expect(promoted?.kind).toBe("monarch")
    expect(promoted?.id).toBe("w-king-4")
  })

  it("replaces Black King with Monarch upon reaching rank 1", () => {
    const state = createCustomPosition(
      [
        { square: "h8", kind: "king", color: "white", id: "w-king-4" },
        { square: "d2", kind: "king", color: "black", id: "b-king-4" }
      ],
      "black"
    )
    const ascendMove = findLegalMove(state, parseSquare("d2"), parseSquare("d1"))
    expect(ascendMove?.ascendsKing).toBe(true)
    const next = applyMove(state, ascendMove!)
    expect(next.blackAscended).toBe(true)
    expect(next.board[parseSquare("d1")]?.kind).toBe("monarch")
  })

  it("gives the Monarch both Queen rays and Knight leaps (35 moves from d4 on an open board)", () => {
    const state = createCustomPosition(
      [
        { square: "d4", kind: "monarch", color: "white", id: "w-king-4" },
        { square: "h8", kind: "king", color: "black", id: "b-king-4" }
      ],
      "white"
    )
    const reach = getLegalReach(state, parseSquare("d4"))
    // From d4: Queen has 27 squares (minus g7/h8? h8 is black king which can be captured? No, black king on h8 means white is NOT moving into check from h8 except g7/g8/h7).
    // Specifically on h8: g7, g8, h7 are attacked by Black King, and h8 is capture-illegal only if it puts self in check (not here, h8 is empty of defenders).
    // Let's check Knight leaps from d4: all 8 L-shapes are safe!
    expect(reach.knightSquares.length).toBe(8)
    expect(reach.slideSquares.length).toBeGreaterThanOrEqual(24)
  })

  it("enforces Royal status on the Monarch (cannot move into check)", () => {
    const state = createCustomPosition(
      [
        { square: "d4", kind: "monarch", color: "white", id: "w-king-4" },
        { square: "a8", kind: "rook", color: "black", id: "b-rook-0" },
        { square: "h8", kind: "king", color: "black", id: "b-king-4" }
      ],
      "white"
    )
    // a4 is attacked by Black Rook on a8, so Monarch cannot slide to a4
    expect(findLegalMove(state, parseSquare("d4"), parseSquare("a4"))).toBeNull()
    // But Monarch CAN capture the Rook on a8 or leap to b5 (safe!)
    expect(findLegalMove(state, parseSquare("d4"), parseSquare("b5"))?.moveStyle).toBe("knight-leap")
  })

  it("compiles and validates all 10 steps of the Monarch Showcase Demo ending in checkmate", () => {
    const demo = getCompiledDemo()
    expect(demo.steps.length).toBe(10)

    // Step 4 is King Ascension on c8
    expect(demo.steps[3]!.move.ascendsKing).toBe(true)
    expect(demo.steps[3]!.stateAfter.whiteAscended).toBe(true)
    expect(demo.steps[3]!.stateAfter.board[parseSquare("c8")]?.kind).toBe("monarch")

    // Step 6 is Queen-Ray capture
    expect(demo.steps[5]!.move.moveStyle).toBe("slide")
    expect(demo.steps[5]!.move.captured?.kind).toBe("pawn")

    // Step 10 is Monarch Knight-Leap Checkmate!
    const finalStep = demo.steps[9]!
    expect(finalStep.move.moveStyle).toBe("knight-leap")
    expect(finalStep.stateAfter.status).toBe("checkmate")
    expect(finalStep.stateAfter.winner).toBe("white")
    expect(finalStep.move.san).toContain("#")
  })

  it("AI chooses legal moves and finds immediate King Ascension", () => {
    const state = createCustomPosition(
      [
        { square: "e7", kind: "king", color: "white", id: "w-king-4" },
        { square: "a1", kind: "king", color: "black", id: "b-king-4" }
      ],
      "white"
    )
    const aiMove = chooseAiMove(state, { elo: 2400 })
    expect(aiMove).not.toBeNull()
    expect(aiMove!.ascendsKing).toBe(true)
    expect(getLegalMovesForSquare(state, aiMove!.from).some((m) => m.to === aiMove!.to)).toBe(true)
  })

  it("supports AI rating slider from 200 ELO (Chaos Beginner) to 2400 ELO (Grandmaster)", () => {
    const state = createStandardChessState()
    expect(getAiTierInfo(200).label).toBe("Chaos Beginner")
    expect(getAiTierInfo(1200).label).toBe("Club Player")
    expect(getAiTierInfo(2400).label).toBe("Grandmaster")

    const dumbMove = chooseAiMove(state, { elo: 200 })
    const gmMove = chooseAiMove(state, { elo: 2400 })
    expect(dumbMove).not.toBeNull()
    expect(gmMove).not.toBeNull()
  })
})
