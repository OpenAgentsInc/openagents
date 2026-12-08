# Chat

Inherits `sidebar.md` and `header.md`.

## Controls

| Control | data-testid | What it does | Where it sits |
|---|---|---|---|
| Composer input | `composer-input` | Edits message prompt | Bottom composer bar |
| Attach file | `oa-attach-btn` | Attaches image or file (optional) | Composer leading icon |
| Voice dictation | `oa-composer-voice` | Starts or stops voice dictation | Composer trailing actions |
| Composer options | `oa-composer-more-btn` | Opens permissions / runtime tray (optional) | Composer trailing actions |
| Send message | `oa-send-btn` | Submits prompt (optional) | Composer far right |
| Stop run | `composer-stop` | Stops active turn (optional) | Composer far right |
| Model picker trigger | `oa-model-picker-trigger` | Opens Model & Effort popover | Below composer, bottom left |
| Environment settings | `right-sidebar-env-settings-btn` | Opens `/environments` (optional) | Session right rail, Environment row |
| Session project | `right-sidebar-project-btn` | Opens session's project workspace (optional) | Session right rail, Context section |
| Connectors fold | `right-sidebar-connectors-toggle` | Expands or collapses Connectors list (optional) | Session right rail, Connectors section |
| Connector row | `right-sidebar-connector-*` | Opens Connectors settings (optional) | Session right rail, Connectors list |
| Connect tools | `right-sidebar-connect-tools-btn` | Opens Connectors settings when empty (optional) | Session right rail, Connectors section |
| Output file | `right-sidebar-output-*` | Opens output file or diff (optional) | Session right rail, Outputs section |
| More outputs | `right-sidebar-outputs-toggle` | Expands or collapses extra outputs (optional) | Session right rail, Outputs section |
| View PR | `right-sidebar-view-pr-btn` | Opens linked pull request URL (optional) | Session right rail, Changes section |
| Create PR | `right-sidebar-create-pr-btn` | Opens Changes review when diff exists (optional) | Session right rail, Changes section |

### Empty chat

| Control | data-testid | What it does | Where it sits |
|---|---|---|---|
| Open suggestion | `empty-chat-suggestion-*-open` | Fills and runs suggested prompt | Center empty-state stack |
| Dismiss suggestion | `empty-chat-suggestion-*-dismiss` | Dismisses suggestion card | Left of suggestion card |

### Active thread

| Control | data-testid | What it does | Where it sits |
|---|---|---|---|
| Question choice | `approve-option-*` | Answers pending agent question (optional) | Above composer |
| Allow action | `approve-allow` | Approves pending tool request (optional) | Above composer |
| Deny action | `approve-deny` | Denies pending tool request (optional) | Above composer |
| Approval details | `approval-details` | Expands request details (optional) | Inside approval card |
| Fork message | `message-fork-*` | Forks thread from assistant turn (optional) | Message hover bar |

## Findings

- Empty-chat suggestion dismiss buttons all shared accessible name `"Dismiss"` — disambiguated to `"Dismiss <title>"` in `#14515`.
- Question option buttons inside `ApprovalCardView` lacked `data-testid` — added `approve-option-*` in `#14515`.
- Navigating to `/chat?new=1` fired a 404 `GET /api/workspace/tree` before session existence was verified — fixed in `#14515`.
