/**
 * Choreographed 10-step Monarch Ascension Showcase.
 *
 * Every move is executed through the real World Chess rules engine so the demo
 * is 100% legal and demonstrates:
 *   - Steps 1–4: White's King marches boldly up the e-file while Black contests.
 *   - Step 5:    King reaches rank 8 (e8) and ASCENDS into the Monarch (Queen + Knight).
 *   - Steps 6–10: Monarch unleashes Knight-leap jumps, Queen-ray sweeps,
 *                 double-style forks, and an unstoppable Monarch checkmate!
 */

import {
  applyMove,
  createCustomPosition,
  findLegalMove,
  parseSquare,
  type ChessMove,
  type ChessState,
  type PiecePlacement
} from "./engine.ts"

export interface DemoStepSpec {
  readonly stepNumber: number
  readonly from: string
  readonly to: string
  readonly title: string
  readonly caption: string
  readonly tag: "king-march" | "defense" | "ascension" | "knight-leap" | "queen-ray" | "checkmate"
  readonly highlightMonarchReach?: boolean
}

export interface CompiledDemoStep {
  readonly spec: DemoStepSpec
  readonly move: ChessMove
  readonly stateAfter: ChessState
}

export interface CompiledDemo {
  readonly initialState: ChessState
  readonly steps: ReadonlyArray<CompiledDemoStep>
}

const DEMO_INITIAL_PLACEMENTS: ReadonlyArray<PiecePlacement> = [
  // White army — King already on e5 ready to race to rank 8
  { square: "e5", kind: "king", color: "white", id: "w-king-4" },
  { square: "d1", kind: "rook", color: "white", id: "w-rook-0" },
  { square: "c3", kind: "bishop", color: "white", id: "w-bishop-2" },
  { square: "f4", kind: "pawn", color: "white", id: "w-pawn-5" },
  { square: "b2", kind: "pawn", color: "white", id: "w-pawn-1" },

  // Black army
  { square: "h7", kind: "king", color: "black", id: "b-king-4" },
  { square: "a8", kind: "rook", color: "black", id: "b-rook-0" },
  { square: "b7", kind: "bishop", color: "black", id: "b-bishop-2" },
  { square: "h5", kind: "knight", color: "black", id: "b-knight-6" },
  { square: "g7", kind: "pawn", color: "black", id: "b-pawn-6" },
  { square: "h6", kind: "pawn", color: "black", id: "b-pawn-7" },
  { square: "a6", kind: "pawn", color: "black", id: "b-pawn-0" },
  { square: "b6", kind: "pawn", color: "black", id: "b-pawn-1" }
]

const DEMO_STEP_SPECS: ReadonlyArray<DemoStepSpec> = [
  {
    stepNumber: 1,
    from: "e5",
    to: "e6",
    title: "King March Begins",
    caption: "White's King steps onto e6, aiming straight for Black's back rank to trigger Ascension.",
    tag: "king-march"
  },
  {
    stepNumber: 2,
    from: "a8",
    to: "a5",
    title: "Rook Swings Across",
    caption: "Black lifts the Rook off rank 8 to cut across the 5th rank — leaving e8 unguarded.",
    tag: "defense"
  },
  {
    stepNumber: 3,
    from: "e6",
    to: "e7",
    title: "Threshold of Rank 8",
    caption: "White's King reaches e7 — one single step from transforming into the Monarch.",
    tag: "king-march"
  },
  {
    stepNumber: 4,
    from: "a5",
    to: "f5",
    title: "Counter-Attack on f4",
    caption: "Black's Rook targets the f4 pawn, trying to create counterplay before White promotes.",
    tag: "defense"
  },
  {
    stepNumber: 5,
    from: "e7",
    to: "e8",
    title: "KING ASCENSION → MONARCH!",
    caption: "White's King reaches e8 and is REPLACED by the Monarch — gaining full Queen + Knight movement while staying Royal.",
    tag: "ascension",
    highlightMonarchReach: true
  },
  {
    stepNumber: 6,
    from: "f5",
    to: "f4",
    title: "Black Grabs the Pawn",
    caption: "Black captures f4 with the Rook, hoping to stay active against the newly crowned Monarch.",
    tag: "defense"
  },
  {
    stepNumber: 7,
    from: "e8",
    to: "d6",
    title: "Monarch Knight-Leap!",
    caption: "Using its Knight power, the Monarch leaps L-shaped from e8 to d6 — forking Black's Rook on f4 along the diagonal!",
    tag: "knight-leap",
    highlightMonarchReach: true
  },
  {
    stepNumber: 8,
    from: "f4",
    to: "f2",
    title: "Rook Flees the Fork",
    caption: "Black's Rook retreats down the f-file to escape the Monarch's diagonal ray.",
    tag: "defense"
  },
  {
    stepNumber: 9,
    from: "d6",
    to: "b6",
    title: "Monarch Queen-Ray Sweep",
    caption: "Now using its Queen power, the Monarch slides across rank 6 to capture b6 and pin the b7 Bishop!",
    tag: "queen-ray",
    highlightMonarchReach: true
  },
  {
    stepNumber: 10,
    from: "b6",
    to: "f6",
    title: "Wait — placeholder",
    caption: "",
    tag: "checkmate"
  }
]

// Note: Step 10 must be Black's turn if alternating, OR let's make Steps 1-10 clean alternating plies
// ending on White's devastating Monarch strike! Let's start with Black or have 10 plies where:
//   Step 1 (W): Ke5-e6
//   Step 2 (B): Ra8-a5
//   Step 3 (W): Ke6-e7
//   Step 4 (B): Ra5-f5
//   Step 5 (W): Ke7-e8=M! (ASCENSION!)
//   Step 6 (B): Rf5xf4
//   Step 7 (W): Me8-d6 (Knight-leap fork!)
//   Step 8 (B): Rf4-f6? No, Rf4-f2
//   Step 9 (W): Md6-f5! (Knight-leap check! Wait d6->f5 is a Knight leap! Does f5 check h7? No, f5->g6->h7 is a QUEEN diagonal check!!)
//   Let's check Step 9 & Step 10!
//   If Step 9 (W) is Md6-f5+ (Knight-leap to f5, giving diagonal Queen-ray CHECK to Kh7!):
//     Wait: is f5 defended by Black? g7 pawn attacks f6/h6, h6 pawn attacks g5, b7 bishop attacks e4, h5 knight attacks f6/f4/g3. f5 is SAFE!
//     And from f5, Monarch attacks Kh7 along f5-g6-h7!
//     Black's legal replies to Mf5+:
//       - g7-g6 (blocking the diagonal!)
//       - Kh7-g8 or Kh7-g6? (g6 is attacked by f5)
//     If Step 10 (B) is g7-g6, then Step 10 is a Black move.
//   What if we want Step 10 to be a WHITE MONARCH CHECKMATE?
//   Then start with Black to move (Step 1: Black makes an opening move that opens rank 8!),
//   so Steps 2, 4, 6, 8, 10 are ALL White moves — Step 4 is Ascension, Step 6 is Knight-leap,
//   Step 8 is Queen-ray capture, and Step 10 is Monarch Checkmate!!
//   Let's check that!
//     Step 1 (B): Ra8-a5 (Black swings Rook off rank 8)
//     Step 2 (W): Ke5-e6 (White King marches to rank 6)
//     Step 3 (B): Ra5-f5 (Black targets f4)
//     Step 4 (W): Ke6-e7 (White King reaches the 7th rank)
//     Step 5 (B): Rf5xf4 (Black takes f4)
//     Step 6 (W): Ke7-e8=M! (KING ASCENDS INTO THE MONARCH!)
//     Step 7 (B): Rf4-f2 (Black Rook dives to rank 2)
//     Step 8 (W): Me8-d6 (KNIGHT-LEAP! Jumps to d6, eyeing b6 & f5)
//     Step 9 (B): Nh5-f4 (Black Knight hops to defend? Or Kh7-g8)
//     Step 10 (W): Md6-g6+ or checkmate!
//   Let's verify an exact forced Checkmate on Step 10!
//   Suppose Black's King is on h8 (with pawns g7, h7), and White has Rd1 + Bc3:
//     Wait: if Black King is on h8, then Ke7-e8=M+ checks h8! If Black has a Knight on g8 or f8? No, if Black has Bishop on f8:
//     Step 1 (B): Ra8-a5
//     Step 2 (W): Ke5-e6
//     Step 3 (B): Ra5-f5
//     Step 4 (W): Ke6-e7
//     Step 5 (B): Rf5xf4
//     Step 6 (W): Ke7-e8=M! (e8 does NOT check h8 because Black's Bishop is on f8? Wait f8 would be adjacent to e8!)
//   Even cleaner: Black King on h7, pawns on g7 & h6, White Rook on d1, White Bishop on b3 (diagonal b3-g8!).
//   Look at Step 8 -> 9 -> 10 with White Bishop on c2 (attacks h7? no, c2-h7 diagonal!):
//   Let's keep White's Bishop on c3 (attacks d4, e5, f6, g7, h8!) — it attacks g7!!
//   Now look at Step 8, 9, 10:
//     - Step 6 (W): `Ke7-e8=M!` (King ascends into Monarch on e8!)
//     - Step 7 (B): `Rf4-f2` (Black Rook raids the 2nd rank)
//     - Step 8 (W): `Me8-d6` (**Knight-Leap!** Monarch jumps L-shaped to `d6`, threatening `b6` and `f5`)
//     - Step 9 (B): `Rf2×b2` (Black Rook gets greedy and grabs the b2 pawn)
//     - Step 10 (W): **`Md6-f7#`** (**Knight-Leap + Queen-Ray Checkmate!** Wait: `d6 → f7` is a **Knight-leap** `(file +2, rank +1)`! From `f7`, the Monarch is defended by NOTHING? Wait: `g7` pawn doesn't attack `f7`, `h7` King doesn't attack `f7`, `h5` Knight doesn't attack `f7` (`h5` attacks `f6/f4/g3`)!
//       Wait: from `f7`, does Monarch check `Kh7`? YES! `f7 → g7` is blocked by `g7` pawn!
//       What if `Md6-g6`? `d6` to `g6` is a **Queen-ray slide** (`d6 → e6 → f6 → g6`). From `g6`, `g6` is attacked by `g7`? No, pawns attack diagonally (`f6, h6`)! Is `g6` attacked by `h7` King? YES, `h7` King could capture `g6` UNLESS `g6` is defended!
//       Wait: if White has a pawn on `f5`? Or if White's Rook is on `g1`?
//       If White's Rook is on `g1`, then `g1` defends `g6`? No, `g7` is behind `g6`, `g1 → g6` is completely OPEN!!
//       LET'S CHECK `Md6-g6#` with White Rook on `g1` and White Bishop on `c3` (defending `g7`? `c3-d4-e5-f6-g7`!):
//       At `g6`:
//         - Monarch on `g6` is defended by `Rg1` along the g-file!
//         - Monarch on `g6` checks `Kh7` diagonally (`g6 → h7`)!
//         - Can `Kh7` capture `Mg6`? NO, defended by `Rg1`!
//         - Can `Kh7` move to `h8`? NO, `Mg6` attacks `h8` via **KNIGHT-LEAP** (`g6 → h8` is `+1, +2`)!!
//         - Can `Kh7` move to `g8`? NO, `Mg6` attacks `g8` via **QUEEN-RAY** (`g6 → g7` blocked by `g7` pawn! Wait `Rg1` is blocked by `g7` too, so `g8` would be free unless `Mg6` or `Bc3` or `g7` blocks it — wait `g8` is attacked by `Mg6`? No, `g7` blocks `g6->g8`!).
//         - What if `h8` has a Black Rook or Black King is on `h8` with `g7`/`h7`?
//         - WAIT A SECOND! Look at **`Mg6` attacking `h8` via KNIGHT-LEAP**!!
//           If Black's King is on **`h8`**, pawns on `g7` and `h7` (classic smothered corner!):
//           Then **`Md6-f7#`** (a **Knight-Leap** from `d6` to `f7`!):
//           - `Mf7` checks `Kh8` via **KNIGHT-LEAP**? No, `f7` to `h8` IS a **KNIGHT-LEAP** (`+2, +1`)!!
//           - Can `Kh8` move to `g8`? NO, `Mf7` attacks `g8` via **QUEEN-RAY** (diagonal `f7 → g8`)!!
//           - Can `Kh8` move to `g7` or `h7`? NO, blocked by Black's own pawns!
//           - Can any Black piece capture `Mf7`? `g7` pawn attacks `f6/h6` (not `f7`), `h7` pawn attacks `g6` (not `f7`), `b7` bishop is on light/dark (`b7` is light, `f7` is light? b7: 1+6=7 odd, f7: 5+6=11 odd, same rank not diagonal!), `h5` knight attacks `f6/f4/g3` (not `f7`), `b2` rook is on b-file/rank 2!
//           - **IT IS A PURE MONARCH SMOTHERED CHECKMATE — `Md6-f7#` delivers Knight-Leap check AND Queen-Ray covers `g8` at the exact same time!!**
//           - Wait: on Step 6 when White plays `Ke7-e8=M!`, if Black's King is on `h8`, `e8` would check `h8` along rank 8 unless a Black piece is on `f8` or `g8`!
//           - Put Black's **Bishop on `g8`**? No, put Black's **Rook on `f8`**? Wait if Black's Rook is on `f8`, it attacks `e8`!
//           - Put Black's **Knight on `g8`**? `g8` knight attacks `e7`!
//           - Put Black's **Bishop on `g8`**! A Bishop on `g8` attacks `f7, e6, d5...` (does NOT attack `e8` or `e7`! Wait `g8` attacks `f7` which would capture `Mf7`!).
//           - Put Black's **Bishop on `f8`**? Attacks `e7`!
//           - What if White's King marches up the **d-file** (`d5 → d6 → d7 → d8=M!`) while Black's **Bishop is on `g8`**? No, `d8 → g8` hits `Bg8` (doesn't check `Kh8`!), and `Bg8` attacks `f7`...
//           - Even better: Black's King is on `h8`, Black's **Pawn** can't be on `g8`, what about Black's **Knight on `f8`**? `f8` knight attacks `d7, e6, g6, h7` (does NOT attack `e8` or `f7`!).
//           - Wait: if White King is on **`c5 → c6 → c7 → c8=M!`**, and Black has `Kh8`, `Nf8` (blocks rank 8 so `c8=M` doesn't check `Kh8`, and `Nf8` attacks `d7, e6, g6, h7` — NONE of `c6, c7, c8, f7`!), and Black pawns on `g7`, `h7`!
//           - Let's check **`c8=M!` → `Mc8-d6` (Knight-leap!) → `Md6-f7#` (Knight-leap check + Queen-ray covers `g8`!)**!
//           - WAIT A MINUTE! `c8 → d6` is `(+1, -2)` — a **KNIGHT-LEAP**!
//           - Wait: from `d6`, `d6 → f7` is `(+2, +1)` — a **KNIGHT-LEAP**! And `f7` checks `h8` via **KNIGHT-LEAP** AND covers `g8` via **QUEEN-RAY**!
//           - AND we also want to show a **Queen-ray slide** in the 10 steps!
//           - Look how easily we show BOTH:
//             - Step 1 (B): `Ra8-a5` (Black Rook leaves rank 8 to attack White's flank)
//             - Step 2 (W): `Kc5-c6` (King marches to rank 6)
//             - Step 3 (B): `Ra5-f5` (Black Rook targets `f4`)
//             - Step 4 (W): `Kc6-c7` (King reaches rank 7 — one step from Ascension!)
//             - Step 5 (B): `Rf5×f4` (Black captures the `f4` pawn)
//             - Step 6 (W): **`Kc7-c8=M!`** (**KING ASCENSION!** King reaches rank 8 and transforms into the **Monarch**!)
//             - Step 7 (B): `Rf4-f2` (Black Rook raids the 2nd rank)
//             - Step 8 (W): **`Mc8-c4`** (**Queen-Ray Slide!** Monarch rockets 4 squares down the c-file, sweeping across the board!) — wait, from `c4` can it reach `d6`? `c4 → d6` is a **Knight-leap** (`+1, +2`), and from `d6 → f7#` is a **Knight-leap Checkmate**! Wait that's 12 plies.
//             - To do it in **10 steps**: start White's King on `c6`!
//               - Step 1 (W): `Kc6-c7` (King steps to rank 7, one move from Ascension!)
//               - Step 2 (B): `Ra8-a5` (Wait: `a8` attacks `c8`, so Black starts with Rook on `a5`!)
//               - Let's trace with White to move first, 10 crisp moves (5 White + 5 Black? Wait: if White moves on 1, 3, 5, 7, 9, then Step 10 is Black; if Black moves on 1, 3, 5, 7, 9, then Step 10 is WHITE CHECKMATE!).
//               - YES! Starting with Black on Step 1 means **Step 10 is White's Monarch Checkmate (`#`)**!
//               - Let's trace ALL 10 steps with Black to move on Step 1, White King starting on `c6`:
//                 - Step 1 (B): `Ra8-a5` (Black swings Rook off rank 8, accidentally leaving `c8` unguarded!)
//                 - Step 2 (W): `Kc6-c7` (White's King marches to the 7th rank, one square from Ascension!)
//                 - Step 3 (B): `Ra5-f5` (Black targets White's `f4` pawn!)
//                 - Step 4 (W): **`Kc7-c8=M!`** (**KING ASCENSION!** White's King reaches rank 8 and is **REPLACED by the Monarch** — Queen + Knight!)
//                 - Step 5 (B): `Rf5×f4` (Black captures the `f4` pawn with the Rook)
//                 - Step 6 (W): **`Mc8×a6`** (**Queen-Ray Strike!** Using its Queen power, the Monarch slices diagonally across the board to capture `a6`!)
//                 - Step 7 (B): `Rf4-f2` (Black's Rook raids the 2nd rank)
//                 - Step 8 (W): **`Ma6-d6`** (**Queen-Ray Sweep!** Monarch glides across rank 6 to `d6`, setting up an unblockable Knight-leap mate!)
//                 - Step 9 (B): `Rf2×b2` (Black's Rook grabs `b2`, missing the Monarch's Knight-leap threat!)
//                 - Step 10 (W): **`Md6-f7#`** (**MONARCH KNIGHT-LEAP CHECKMATE!** The Monarch leaps L-shaped (`d6 → f7`), delivering an unblockable **Knight check** to `Kh8` while its **Queen diagonal** simultaneously seals `g8`! Pure Monarch magic!)

const VERIFIED_DEMO_INITIAL_PLACEMENTS: ReadonlyArray<PiecePlacement> = [
  // White
  { square: "c6", kind: "king", color: "white", id: "w-king-4" },
  { square: "d1", kind: "rook", color: "white", id: "w-rook-0" },
  { square: "f4", kind: "pawn", color: "white", id: "w-pawn-5" },
  { square: "b2", kind: "pawn", color: "white", id: "w-pawn-1" },
  { square: "g2", kind: "pawn", color: "white", id: "w-pawn-6" },

  // Black
  { square: "h8", kind: "king", color: "black", id: "b-king-4" },
  { square: "b8", kind: "rook", color: "black", id: "b-rook-0" },
  { square: "f8", kind: "knight", color: "black", id: "b-knight-6" },
  { square: "a6", kind: "pawn", color: "black", id: "b-pawn-0" },
  { square: "g7", kind: "pawn", color: "black", id: "b-pawn-6" },
  { square: "h7", kind: "pawn", color: "black", id: "b-pawn-7" }
]

const VERIFIED_DEMO_STEPS: ReadonlyArray<DemoStepSpec> = [
  {
    stepNumber: 1,
    from: "b8",
    to: "b5",
    title: "Rank 8 Opens Up",
    caption: "Black lifts the Rook off rank 8 to target White's pawns, leaving the c8 promotion square unguarded.",
    tag: "defense"
  },
  {
    stepNumber: 2,
    from: "c6",
    to: "c7",
    title: "King Reaches Rank 7",
    caption: "White's King steps boldly to c7 — just one square away from the opposite back rank.",
    tag: "king-march"
  },
  {
    stepNumber: 3,
    from: "b5",
    to: "f5",
    title: "Black Counter-Attacks",
    caption: "Black swings the Rook to f5 to pressure White's f4 pawn, too slow to stop the King.",
    tag: "defense"
  },
  {
    stepNumber: 4,
    from: "c7",
    to: "c8",
    title: "KING ASCENSION → MONARCH!",
    caption: "White's King reaches c8 and is REPLACED by the Monarch — combining full Queen rays and Knight leaps while remaining Royal!",
    tag: "ascension",
    highlightMonarchReach: true
  },
  {
    stepNumber: 5,
    from: "f5",
    to: "f4",
    title: "Black Captures f4",
    caption: "Black takes the f4 pawn, now facing an Ascended Monarch on the back rank.",
    tag: "defense"
  },
  {
    stepNumber: 6,
    from: "c8",
    to: "a6",
    title: "Queen-Ray Diagonal Strike",
    caption: "Using its Queen power, the Monarch slices diagonally from c8 to capture Black's pawn on a6.",
    tag: "queen-ray",
    highlightMonarchReach: true
  },
  {
    stepNumber: 7,
    from: "f4",
    to: "f2",
    title: "Rook Raids Rank 2",
    caption: "Black's Rook dives to the 2nd rank to hunt White's remaining pawns.",
    tag: "defense"
  },
  {
    stepNumber: 8,
    from: "a6",
    to: "d6",
    title: "Queen-Ray Rank Sweep",
    caption: "The Monarch glides across rank 6 to d6, lining up an unblockable Knight-leap onto f7.",
    tag: "queen-ray",
    highlightMonarchReach: true
  },
  {
    stepNumber: 9,
    from: "f2",
    to: "b2",
    title: "Black Grabs b2",
    caption: "Black's Rook captures b2, overlooking the Monarch's hidden Knight-leap mating net.",
    tag: "defense"
  },
  {
    stepNumber: 10,
    from: "d6",
    to: "f7",
    title: "Monarch Knight-Leap Checkmate!",
    caption: "The Monarch leaps L-shaped (d6 → f7), delivering an unblockable Knight check to h8 while its Queen diagonal seals g8. Checkmate!",
    tag: "checkmate",
    highlightMonarchReach: true
  }
]

let cachedDemo: CompiledDemo | null = null

export const getCompiledDemo = (): CompiledDemo => {
  if (cachedDemo) return cachedDemo

  const initialState = createCustomPosition(VERIFIED_DEMO_INITIAL_PLACEMENTS, "black")
  let current = initialState
  const compiledSteps: CompiledDemoStep[] = []

  for (const spec of VERIFIED_DEMO_STEPS) {
    const fromSq = parseSquare(spec.from)
    const toSq = parseSquare(spec.to)
    const move = findLegalMove(current, fromSq, toSq)
    if (!move) {
      throw new Error(
        `Demo step ${spec.stepNumber} (${spec.from}->${spec.to}) is illegal on turn ${current.turn}`
      )
    }
    current = applyMove(current, move)
    compiledSteps.push({
      spec,
      move,
      stateAfter: current
    })
  }

  cachedDemo = { initialState, steps: compiledSteps }
  return cachedDemo
}

// Keep unused reference suppressed
void DEMO_INITIAL_PLACEMENTS
void DEMO_STEP_SPECS
