# Command Palette

## Controls

| Control | data-testid | What it does | Where it sits |
|---|---|---|---|
| Search input | `command-palette-input` | Filters commands, threads, projects, and settings | Top of palette dialog |
| Clear search | `command-palette-input-clear` | Clears current search query (optional) | End of search input |
| Command item | `palette-item-*` | Runs selected navigation or thread action | Results list |
| Search hit | `palette-hit-*` | Opens matched thread, project, or setting (optional) | Results list when query non-empty |

## Findings

- Palette rendered a `ConnectorTree` (`Threads`, `Projects`, `Agents`, `Settings`) directly above action buttons that repeated `Projects` and `Settings`, and showed a retired `Agents` group — removed redundant tree in `#14515`.
- Palette listed `Gemini 4 Neon`, `Gemini 4 Carbon`, and `Gemini 4 Hydrogen` actions that did nothing in Agent Q mode — removed dead items in `#14515`.
