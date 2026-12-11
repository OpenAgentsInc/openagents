# Sidebar

## Controls

| Control | data-testid | What it does | Where it sits |
|---|---|---|---|
| New chat | `sidebar-new-chat` | Starts an empty chat thread | Top left of sidebar |
| Search chats | `sidebar-search-toggle` | Toggles inline chat search input (`⌘K`) | Top right of sidebar |
| Mesh | `sidebar-mesh-nav` | Opens the Model Mesh workspace | Top navigation of sidebar |
| Docs | `sidebar-docs-nav` | Opens the team Docs index (optional, shown when a team is available) | Top navigation of sidebar |
| Project folder | `sidebar-folder-*` | Expands or collapses a project's chats (optional) | Sidebar body |
| New chat in project | `sidebar-folder-new-*` | Starts a new chat scoped to that project (optional) | Right end of project folder row |
| Thread row | `sidebar-conv-*-hit` | Opens that thread | Thread list |
| Thread row `···` | `sidebar-row-menu-*` | Opens Pin / Rename / Archive menu for that thread | Right end of thread row |
| Load older threads | `sidebar-load-more-btn` | Loads 10 older threads (optional) | Below thread list |
| Account & credits | `sidebar-account-menu-trigger` | Opens 4-item Account escape-hatch popover with USD balance | Single compact footer row |

## Findings

- Simplified in `#14572`: removed top-level `SidebarTeamSwitcher`, `sidebar-menu` (`···` action soup), `Projects` / `Inbox` / `Docs` / `Environments` nav links, external TUI sessions, and redundant stacked `Settings` + `Credits` footer rows. Replaced with `+ New chat`, quiet search toggle (`⌘K`), collapsible project folders, chronological recent chats (`Pin / Rename / Archive`), and 1-row Account + USD credits footer.
