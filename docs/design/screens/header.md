# Header

## Controls

| Control | data-testid | What it does | Where it sits |
|---|---|---|---|
| Sidebar toggle | `toggle-sidebar-btn` | Hides or shows the left sidebar | Header left, before title |
| Page actions menu | `workspace-header-menu` | Opens secondary thread/page actions | Header far right |

### Project page

| Control | data-testid | What it does | Where it sits |
|---|---|---|---|
| Right pane toggle | `toggle-project-overview-btn` | Hides or shows the project right pane | Header right, before `···` |

### Chat screen

| Control | data-testid | What it does | Where it sits |
|---|---|---|---|
| Details pane toggle | `toggle-thread-right-sidebar-btn` | Hides or shows the session details pane | Header right, before `···` |

### Thread with messages

| Control | data-testid | What it does | Where it sits |
|---|---|---|---|
| Thread view tab | `thread-view-dock-thread` | Shows conversation transcript | Header right ViewDock |
| Structure view tab | `thread-view-dock-structure` | Shows outline of turns and steps | Header right ViewDock |
| Changes view tab | `thread-view-dock-changes` | Shows workspace git diff | Header right ViewDock |
| Files view tab | `thread-view-dock-files` | Shows workspace file browser | Header right ViewDock |

### Header `···` menu open

| Control | data-testid | What it does | Where it sits |
|---|---|---|---|
| Teams | `sidebar-team-switcher` | Opens `/teams` | Header `···` popup |
| Open project | `workspace-header-project` | Opens thread's project workspace (optional) | Header `···` popup |
| Project settings | `open-project-settings-btn` | Opens project settings modal (optional) | Header `···` popup |
| Copy chat | `header-copy-chat` | Copies transcript markdown (optional) | Header `···` popup |
| Preview | `ide-toggle-preview` | Toggles live preview pane (optional) | Header `···` popup |
| Split | `header-split-compare` | Toggles split thread comparison (optional) | Header `···` popup |
| Side question | `header-open-btw` | Opens `/btw` side-question dialog (optional) | Header `···` popup |
| Focus | `header-focus-mode` | Enters or exits focus mode (optional) | Header `···` popup |

## Findings

- Header `···` menu repeated `New chat` and `Docs` while the desktop sidebar was open right beside it — fixed in `#14515`.
- Header `···` trigger and composer `···` trigger both carried accessible name `"More"` — composer trigger renamed `"Composer options"` in `#14515`.
