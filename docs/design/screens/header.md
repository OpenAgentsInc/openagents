# Header

## Controls

| Control | data-testid | What it does | Where it sits |
|---|---|---|---|
| Sidebar toggle | `toggle-sidebar-btn` | Hides or shows the left sidebar | Header left, before title |
| Chat info toggle | `toggle-thread-right-sidebar-btn` | Hides or shows the unified ChatInfoSidebar (`[ⓘ]` / `⌘I`) | Header right, before `···` |
| Page actions menu | `workspace-header-menu` | Opens secondary thread actions | Header far right |

### Header `···` menu open

| Control | data-testid | What it does | Where it sits |
|---|---|---|---|
| Copy chat | `header-copy-chat` | Copies transcript markdown (optional) | Header `···` popup |
| Surgery | `app-header-surgery-btn` | Toggles Behavioral Surgery 3D Studio right pane (`⌘⇧U`) | Header `···` popup |
| Focus | `header-focus-btn` | Enters or exits focus mode (optional) | Header `···` popup |

## Findings

- Header `···` menu repeated `New chat` and `Docs` while the desktop sidebar was open right beside it — fixed in `#14515`.
- Header `···` trigger and composer `···` trigger both carried accessible name `"More"` — composer trigger renamed `"Composer options"` in `#14515`.
