# Sidebar

## Controls

| Control | data-testid | What it does | Where it sits |
|---|---|---|---|
| Team switcher | `sidebar-team-menu` | Switches active team or Personal | Top left |
| Sidebar `···` menu | `sidebar-menu` | Opens Home, Search, Filter, Folder | Top right of sidebar |
| New chat | `sidebar-new-chat` | Starts an empty chat thread | Below team switcher |
| Projects | `sidebar-projects-btn` | Opens `/projects` | Primary nav list |
| Pick project | `sidebar-projects-menu` | Scopes threads to one project (optional) | Right end of Projects row |
| Inbox | `sidebar-inbox-btn` | Opens `/inbox` | Primary nav list |
| Docs | `sidebar-docs-btn` | Opens team docs (optional) | Primary nav list |
| Thread row | `sidebar-conv-*-hit` | Opens that thread | Thread list |
| Thread row `···` | `sidebar-row-menu-*` | Opens Pin / Archive menu for that thread | Right end of thread row |
| Load older threads | `sidebar-load-more-btn` | Loads 10 older threads (optional) | Below thread list |
| Settings | `sidebar-settings` | Opens `/settings` | Sidebar footer |
| Credits | `sidebar-credits` | Opens `/settings/usage` | Sidebar footer |
| Profile | `sidebar-account-menu-trigger` | Opens account popup | Bottom of sidebar footer |

## Findings

- Every thread row `···` button carried identical accessible name `"Thread actions"` — disambiguated to `"Actions for <title>"` in `#14515`.
- Nostr-authenticated sessions without WorkOS hid `sidebar-team-menu` and `sidebar-account-menu-trigger` because `authReady` required `workosEnabled` — fixed in `#14515`.
