# Sidebar

## Controls

| Control | data-testid | What it does | Where it sits |
|---|---|---|---|
| Team switcher | `dashboard-team-switcher` | Opens Personal / team workspace and account menu | Top left of sidebar |
| Search & commands | `dashboard-search-trigger` | Opens command palette and thread search (`⌘K`) | Top right of sidebar |
| New chat | `dashboard-new-chat` | Starts a fresh chat on Home (`/`) | Top right of sidebar |
| Toggle sidebar | `dashboard-sidebar-toggle` | Hides or shows the left sidebar | Top right of sidebar (or collapsed rail) |
| Home | `dashboard-nav-home` | Navigates to Home (`/`) | Primary sidebar navigation |
| Projects | `dashboard-nav-projects` | Navigates to Projects (`/projects`) | Primary sidebar navigation |
| Playground | `dashboard-nav-playground` | Navigates to Playground (`/playground`) | Primary sidebar navigation |
| API keys | `dashboard-nav-api-keys` | Navigates to API keys settings (`/settings/api-keys`) | Primary sidebar navigation |
| Usage | `dashboard-nav-usage` | Navigates to Usage settings (`/settings/usage`) | Primary sidebar navigation |
| Billing | `dashboard-nav-billing` | Navigates to Billing settings (`/settings/billing`) | Primary sidebar navigation |
| Project folder | `sidebar-folder-*` | Expands or collapses a project's chats (optional) | Sidebar thread inbox |
| New chat in project | `sidebar-folder-new-*` | Starts a new chat scoped to that project (optional) | Right end of project folder row |
| Inbox shelf | `sidebar-shelf-*` | Expands or collapses Pinned / Threads / Snoozed / Settled shelf (optional) | Sidebar thread inbox |
| Thread row | `sidebar-conv-*-hit` | Opens that thread (optional) | Sidebar thread inbox |
| Pin thread | `sidebar-row-pin-*` | Pins or unpins that thread (optional) | Thread row hover actions |
| Snooze thread | `sidebar-row-snooze-*` | Snoozes or wakes that thread (optional) | Thread row hover actions |
| Settle thread | `sidebar-row-settle-*` | Marks thread settled (optional) | Thread row hover actions |
| Restore thread | `sidebar-row-restore-*` | Restores settled thread back to active shelf (optional) | Settled thread row hover actions |
| USD balance card | `dashboard-balance-card` | Displays USD credits balance and links to `/settings/billing` (optional) | Sidebar footer |
| Settings | `dashboard-settings-link` | Navigates to Settings (`/settings`) | Sidebar footer |

## Findings

- Unified onto `WorkspaceDashboard` + `renderSidebarThreadList` (`ef6ace8213`, `5ff3543e21`): top bar holds `SidebarTeamSwitcher` (`dashboard-team-switcher`), `⌘K` search trigger, New chat (`/`), and sidebar toggle; primary nav links cover Home, Projects, Playground, API keys, Usage, and Billing; scrollable body renders Pinned / Threads / Snoozed / Settled shelves with inline Pin / Snooze / Settle / Restore actions; footer shows USD Balance card and Settings link.
