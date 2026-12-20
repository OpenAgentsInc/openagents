import type { Meta, StoryObj } from "@openagentsinc/storybook-effect-ui"
import { codexCatalogArgTypes } from "../../../src/tui/TuiComparisonStage.ts"
import { makeTuiStoryTarget } from "../../../src/tui/TuiSceneStage.ts"

interface CodexCellsArgs extends Record<string, unknown> {
  readonly codexTheme: string
  readonly cols: number
  readonly rows: number
  readonly variant:
    | "exec-three-modes"
    | "diff-and-cua"
    | "plan-and-directives"
    | "mermaid-five"
    | "sixel-viz"
  readonly diagramFamily: "classDiagram" | "erDiagram" | "flowchart-lr" | "sequence" | "state"
}

const meta: Meta<CodexCellsArgs> = {
  title: "Codex TUI/Component Catalog/03. History Cells, Diffs & Mermaid",
  tags: ["autodocs"],
  args: {
    codexTheme: "codex-dark",
    cols: 108,
    rows: 24,
    variant: "exec-three-modes",
    diagramFamily: "classDiagram"
  },
  argTypes: {
    ...codexCatalogArgTypes(60, 148, 16, 42),
    variant: {
      control: { type: "select" },
      options: ["exec-three-modes", "diff-and-cua", "plan-and-directives", "mermaid-five", "sixel-viz"],
      description: "Codex `history_cell/*`, `exec_cell/*`, `mermaid`, or `inline_visualization` variant"
    },
    diagramFamily: {
      control: { type: "select" },
      options: ["classDiagram", "erDiagram", "flowchart-lr", "sequence", "state"],
      description: "Diagram family when variant is `mermaid-five`"
    }
  },
  render: () =>
    makeTuiStoryTarget("codex-history-cells-and-mermaid", {
      title: "Codex TUI — History Cells (28 Modules), ExecCell, Mermaid & Sixel",
      interactive: true
    })
}

export default meta
type Story = StoryObj<CodexCellsArgs>

export const ExecCellThreeRepresentations: Story = {
  args: { variant: "exec-three-modes", rows: 22 }
}

export const UnifiedDiffComputerUseAndGuardianCells: Story = {
  args: { variant: "diff-and-cua", rows: 21 }
}

export const ProposedPlanCardAndInlineDirectives: Story = {
  args: { variant: "plan-and-directives", rows: 23 }
}

export const MermaidClassAndEntityRelationship: Story = {
  args: { variant: "mermaid-five", diagramFamily: "classDiagram", rows: 16 }
}

export const InlineSixelVisualizationAndViewer: Story = {
  args: { variant: "sixel-viz", rows: 19 }
}
