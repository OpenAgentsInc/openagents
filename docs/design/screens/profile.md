# Profile Menu

## Controls

| Control | data-testid | What it does | Where it sits |
|---|---|---|---|
| Profile trigger | `sidebar-account-menu-trigger` | Opens or closes account menu | Sidebar footer bottom |
| Settings | `account-menu-item-settings` | Opens `/settings` | Account popup |
| Credits | `account-menu-item-credits` | Opens `/settings/usage` | Account popup |
| Environments | `account-menu-item-environments` | Opens `/environments` | Account popup |
| Teams | `account-menu-item-teams` | Opens `/teams` | Account popup |
| Log out | `account-menu-item-sign-out` | Logs out current session | Account popup bottom |

## Findings

- Account popup repeated the team switcher list (`Personal` / `Northstar`) that already sits at the top of the sidebar — removed duplicate workspace list in `#14515`.
