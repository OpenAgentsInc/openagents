# Profile Menu

## Controls

| Control | data-testid | What it does | Where it sits |
|---|---|---|---|
| Account trigger | `sidebar-account-menu-trigger` | Opens or closes compact 5-item account escape-hatch popover | Sidebar footer row |
| Workspace switcher | `account-menu-workspace-*` | Switches active team or Personal (optional) | Top of Account popup (when teams exist) |
| Open Settings in chat | `account-menu-item-settings` | Opens active chat with `/settings` prefilled | Account popup |
| Account & Billing | `account-menu-item-billing` | Shows USD credits balance and opens `/settings` in chat | Account popup |
| Recovery Key / Privacy | `account-menu-item-privacy` | Opens the Recovery Key & Privacy modal | Account popup |
| Version / Update | `account-menu-item-version` | Checks/applies update or opens `/settings` in chat | Account popup |
| Sign out | `account-menu-item-sign-out` | Signs out current session | Account popup bottom |

## Findings

- Simplified in `#14572` and `#14575` to a 5-item escape-hatch popover (`Open Settings in chat`, `Account & Billing`, `Recovery Key / Privacy`, `Version / Update`, `Sign out` / `Sign in`) with quiet workspace switching when teams exist. Standalone Settings, Local Models, and Swarm admin pages were retired in `#14575`.
