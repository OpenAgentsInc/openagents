# Project Workspace

Inherits `sidebar.md` and `header.md` (`Project page`).

## Controls

| Control | data-testid | What it does | Where it sits |
|---|---|---|---|
| Coordinator input | `coordinator-composer-input` | Edits project chat prompt | Left pane bottom composer |
| Coordinator voice | `oa-composer-voice` | Starts or stops dictation | Left pane composer actions |
| Coordinator options | `oa-composer-more-btn` | Opens composer options (optional) | Left pane composer actions |
| Coordinator send | `coordinator-send-btn` | Sends project prompt (optional) | Left pane composer right |
| Coordinator stop | `coordinator-stop-btn` | Stops active turn (optional) | Left pane composer right |
| Model picker trigger | `oa-model-picker-trigger` | Opens Model & Effort popover | Below left pane composer |
| First-run suggestion | `coordinator-suggestion-*` | Sends starter prompt when chat is empty (optional) | Center of empty left pane |

### Right pane open

| Control | data-testid | What it does | Where it sits |
|---|---|---|---|
| Context tab | `project-tab-context` | Selects Context tab | Right pane header left |
| Scheduled tab | `project-tab-scheduled` | Selects Scheduled tab | Right pane header left |
| Expand pane | `overview-expand-btn` | Expands or restores split width | Right pane header right |

### Context tab

| Control | data-testid | What it does | Where it sits |
|---|---|---|---|
| Search knowledge | `knowledge-search-input` | Enters project/team knowledge query | Context tab top |
| Run knowledge search | `knowledge-search-btn` | Runs semantic search when query is entered (optional) | Context tab top right |
| Open capacity tracker | `open-scope-tracker-btn` | Opens Capacity modal | Context tab Capacity row |
| Edit instructions | `context-edit-memory-btn` | Opens instructions editor | Instructions row right |
| Open artifact | `open-artifact-btn-*` | Opens artifact viewer modal (optional) | Artifacts list |
| Connect Google Drive | `connect-gdrive-btn-project` | Starts Google Drive OAuth | Drive folders section |
| Connectors Advanced | `scoped-connectors-section-project` | Expands connector account controls (optional) | Drive folders section |
| Feed ask reply | `waiting-ask-feed-*` | Sends external reply into thread (optional) | Open asks list |

### Scheduled tab

| Control | data-testid | What it does | Where it sits |
|---|---|---|---|
| New routine | `scheduled-new-btn` | Opens new scheduled routine form | Scheduled header right |
| Toggle routine | `routine-toggle-*` | Enables or pauses routine (optional) | Routine row right |
| Run routine now | `routine-run-btn-*` | Triggers immediate routine run (optional) | Routine row actions |
| Delete routine | `routine-delete-btn-*` | Deletes routine (optional) | Routine row actions |
| Resources tab | `substrate-tab-overview` | Shows project schedules, resources, skills, MCP proxies, and browser recipes | Resources header left |
| Architecture Atlas tab | `substrate-tab-atlas` | Shows live orthogonal Architecture Atlas SVG schematics and blueprint publisher | Resources header left |
| Refresh resources | `substrate-refresh-btn` | Refreshes project schedules and resources | Resources header right |
| Toggle schedule | `substrate-schedule-toggle-*` | Pauses or resumes schedule (optional) | Schedule card actions |
| Run schedule | `substrate-schedule-run-*` | Runs schedule immediately (optional) | Schedule card actions |
| Replay browser recipe | `browser-recipe-replay-*` | Replays a recorded browser recipe at $0.00 (optional) | Browser recipe card actions |
| Filter architecture tag | `arch-tag-filter-*` | Filters Architecture Atlas schematic by tag (optional) | Architecture Atlas filter bar |
| Copy blueprint prompt | `arch-copy-prompt-btn` | Copies starter blueprint prompt for OpenAgents (optional) | Architecture Atlas actions |
| Publish blueprint | `arch-publish-blueprint-btn` | Publishes sanitized schematic blueprint to /sites (optional) | Architecture Atlas actions |

## Findings

- Right pane `Threads` tab repeated the left sidebar's thread list and showed the same open question twice — removed `Threads` tab in `#14515`.
- Right pane header `+` (`overview-new-thread-btn`) duplicated sidebar `+ New chat` and sat directly above `+ New` on `Scheduled` — removed in `#14515`.
- `Context` tab rendered a `"Google Drive"` heading directly above the `"Google Drive"` row — renamed section heading to `"Drive folders"` in `#14515`.
