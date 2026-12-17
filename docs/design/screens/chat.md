# Chat

Inherits `sidebar.md`.

## Controls

| Control | data-testid | What it does | Where it sits |
|---|---|---|---|
| Page actions menu | `workspace-header-menu` | Opens secondary thread actions | Chat viewport header far right |
| Copy chat | `header-copy-chat` | Copies transcript markdown (optional) | Header `···` popup |
| Focus | `header-focus-btn` | Enters or exits focus mode (optional) | Header `···` popup |
| Composer input | `composer-input` | Edits message prompt | Bottom composer bar |
| Attach file | `oa-attach-btn` | Attaches image or file (optional) | Composer leading icon |
| Local mode | `oa-composer-mode-local` | Switches composer execution mode to Local (optional) | Composer inline mode switcher |
| Cloud mode | `oa-composer-mode-cloud` | Switches composer execution mode to Cloud (optional) | Composer inline mode switcher |
| Voice dictation | `oa-composer-voice` | Starts or stops inline voice | Composer trailing actions |
| Send message | `oa-send-btn` | Submits prompt (optional) | Composer far right |
| Stop run | `composer-stop` | Stops active turn (optional) | Composer far right |

### Empty chat

| Control | data-testid | What it does | Where it sits |
|---|---|---|---|
| Log in | `app-home-login-btn` | Opens account log-in screen on unauthenticated Desktop (optional) | Center empty-state stage |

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
