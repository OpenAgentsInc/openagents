/**
 * GameBuilder World manifest for World Chess.
 * Structured to integrate cleanly with `@openagentsinc/worlds` and the
 * OpenAgents Desktop GameBuilder right-side pane.
 */

export interface WorldChessManifest {
  readonly id: string
  readonly title: string
  readonly subtitle: string
  readonly version: string
  readonly engine: "@openagentsinc/effect-3d"
  readonly gameType: "board-strategy"
  readonly boardSize: readonly [8, 8]
  readonly customPieces: ReadonlyArray<{
    readonly id: string
    readonly name: string
    readonly replaces: string
    readonly trigger: string
    readonly movement: string
    readonly royal: boolean
  }>
  readonly modes: ReadonlyArray<{
    readonly id: "full" | "demo"
    readonly label: string
    readonly summary: string
  }>
}

export const WORLD_CHESS_MANIFEST: WorldChessManifest = {
  id: "world-chess-monarch-v1",
  title: "World Chess",
  subtitle: "GameBuilder · Monarch Ascension",
  version: "0.1.0",
  engine: "@openagentsinc/effect-3d",
  gameType: "board-strategy",
  boardSize: [8, 8],
  customPieces: [
    {
      id: "monarch",
      name: "Monarch",
      replaces: "king",
      trigger: "King reaches the opponent's back rank (rank 8 for White, rank 1 for Black)",
      movement: "Queen rays (any orthogonal or diagonal distance) + Knight leaps (L-shape jump over pieces)",
      royal: true
    }
  ],
  modes: [
    {
      id: "full",
      label: "Full Game",
      summary: "Play or simulate full chess with King → Monarch ascension"
    },
    {
      id: "demo",
      label: "10-Step Demo",
      summary: "Step through King march, rank-8 Ascension, and Monarch Queen + Knight tactics"
    }
  ]
}
