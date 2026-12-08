# Profile Menu

## Controls

| Control | data-testid | What it does | Where it sits |
|---|---|---|---|
| Account trigger | `sidebar-account-menu-trigger` | Opens or closes compact 4-item account popover | Sidebar footer row |
| Workspace switcher | `account-menu-workspace-*` | Switches active team or Personal (optional) | Top of Account popup (when teams exist) |
| Account & Billing | `account-menu-item-billing` | Opens `/settings/usage` | Account popup |
| Recovery Key / Privacy | `account-menu-item-privacy` | Opens `/settings/accounts` | Account popup |
| Version / Update | `account-menu-item-version` | Checks/applies update or opens settings | Account popup |
| Sign out | `account-menu-item-sign-out` | Signs out current session | Account popup bottom |

## Findings

- Simplified in `#14572` to a 4-item escape-hatch popover (`Account & Billing`, `Recovery Key / Privacy`, `Version / Update`, `Sign out` / `Sign in`) with quiet workspace switching when teams exist.
