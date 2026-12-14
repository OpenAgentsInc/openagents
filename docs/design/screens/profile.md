# Profile & Team Menu

## Controls

| Control | data-testid | What it does | Where it sits |
|---|---|---|---|
| Team & account trigger | `dashboard-team-switcher` | Opens or closes Personal / team workspace and account menu | Sidebar top left |
| Personal workspace | `menu-item-team-personal` | Switches active workspace to Personal | Team switcher popup |
| Team workspace | `menu-item-team-*` | Switches active workspace to selected team (optional) | Team switcher popup |
| Manage teams | `menu-item-teams` | Opens Teams management view | Team switcher popup |
| Settings | `menu-item-settings` | Navigates to Settings (`/settings`) | Team switcher popup |
| Log out | `menu-item-sign-out` | Logs out current session | Team switcher popup bottom |

## Findings

- Consolidated into `SidebarTeamSwitcher` (`dashboard-team-switcher`) at top-left of `WorkspaceDashboard` (`ef6ace8213`), pairing Personal/team workspace switching with `Manage teams`, `Settings`, and `Log out` while USD balance and direct Settings link sit in the sidebar footer.
