# Chat

Inherits `sidebar.md` and `header.md`.

## Controls

| Control | data-testid | What it does | Where it sits |
|---|---|---|---|
| Composer input | `composer-input` | Edits message prompt | Bottom composer bar |
| Attach file | `oa-attach-btn` | Attaches image or file (optional) | Composer leading icon |
| Local mode | `oa-composer-mode-local` | Switches composer execution mode to Local (optional) | Composer inline mode switcher |
| Cloud mode | `oa-composer-mode-cloud` | Switches composer execution mode to Cloud (optional) | Composer inline mode switcher |
| Voice dictation | `oa-composer-voice` | Starts or stops inline voice | Composer trailing actions |
| Send message | `oa-send-btn` | Submits prompt (optional) | Composer far right |
| Stop run | `composer-stop` | Stops active turn (optional) | Composer far right |
| Environment settings | `right-sidebar-env-settings-btn` | Opens `/environments` (optional) | ChatInfoSidebar, Scope section |
| Session project | `right-sidebar-project-btn` | Opens session's project workspace (optional) | ChatInfoSidebar, Scope section |
| Active work item | `chat-info-work-open-*` | Opens sub-chat or expands job output inline (optional) | ChatInfoSidebar, Active Work section |
| Stop active work | `chat-info-work-stop-*` | Stops running sub-chat or job (optional) | ChatInfoSidebar, Active Work section |
| Connectors fold | `right-sidebar-connectors-toggle` | Expands or collapses Connectors list (optional) | ChatInfoSidebar, Connectors section |
| Connector row | `right-sidebar-connector-*` | Opens Connectors settings (optional) | ChatInfoSidebar, Connectors list |
| Connect tools | `right-sidebar-connect-tools-btn` | Opens Connectors settings when empty (optional) | ChatInfoSidebar, Connectors section |
| Output file | `right-sidebar-output-*` | Expands inline diff or file preview inside ChatInfoSidebar (optional) | ChatInfoSidebar, Files & Outputs section |
| More outputs | `right-sidebar-outputs-toggle` | Expands or collapses extra outputs (optional) | ChatInfoSidebar, Files & Outputs section |
| View PR | `right-sidebar-view-pr-btn` | Opens linked pull request URL (optional) | ChatInfoSidebar, Files & Outputs section |
| View diff | `right-sidebar-inspect-changes-btn` | Expands inline diff preview inside ChatInfoSidebar (optional) | ChatInfoSidebar, Files & Outputs section |
| Switch preview mode | `chat-info-preview-switch-mode` | Switches inline preview between Diff and File (optional) | ChatInfoSidebar, Inline preview drawer |
| Close preview | `chat-info-preview-close` | Closes inline diff/file preview drawer (optional) | ChatInfoSidebar, Inline preview drawer |
| Close chat info | `chat-info-close-btn` | Closes ChatInfoSidebar drawer on mobile (optional) | ChatInfoSidebar, Mobile header |
| RSI pause / resume | `rsi-rail-toggle-pause-btn` | Pauses or resumes RSI loop via direct `/api/v1/invoke` RPC (optional) | ChatInfoSidebar, RSI Loop section |
| RSI raise cap | `rsi-rail-raise-cap-btn` | Raises monthly Cloud USD Credit cap and auto-resumes loop (optional) | ChatInfoSidebar, RSI Loop section |
| RSI outputs toggle | `rsi-rail-outputs-toggle` | Expands or collapses promoted RSI outputs list (optional) | ChatInfoSidebar, RSI Loop section |
| RSI promoted output | `rsi-rail-output-*` | Opens promoted RSI PR, skill, policy, or LoRA artifact (optional) | ChatInfoSidebar, RSI Loop section |

### Empty chat

| Control | data-testid | What it does | Where it sits |
|---|---|---|---|
| Log in | `app-home-login-btn` | Opens account log-in screen on unauthenticated Desktop (optional) | Center empty-state stage |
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
| Approvals drawer toggle | `approvals-drawer-toggle` | Opens or closes Pending Approvals & Access Requests drawer (optional) | Above composer |
| Queue toggle | `waiting-queue-toggle` | Expands or collapses two-lane Up now / Up next waiting queue (optional) | Above composer |
| Queue refresh | `waiting-queue-refresh` | Refreshes two-lane waiting queue revision (optional) | Waiting queue header |
| Queue draft lane | `waiting-draft-lane-*` | Selects Up now (steer) or Up next (follow-up) lane (optional) | Waiting queue bar |
| Queue message input | `waiting-enqueue-input` | Enters queued steer or follow-up prompt (optional) | Waiting queue bar |
| Queue submit | `waiting-enqueue-submit` | Enqueues message into selected lane with CAS revision (optional) | Waiting queue bar |
| Queue move | `waiting-move-*` | Reorders or moves queued message between Up now and Up next (optional) | Waiting queue row |
| Queue remove | `waiting-remove-*` | Removes queued message with CAS revision (optional) | Waiting queue row |
| Approvals refresh | `approvals-refresh-btn` | Refreshes pending governance and browser approvals (optional) | Approvals drawer header |
| Approvals close | `approvals-close-btn` | Closes Pending Approvals drawer (optional) | Approvals drawer header |
| Approve access request | `access-request-approve-*` | Approves k-of-n access request and auto-resumes on quorum (optional) | Approvals drawer card |
| Deny access request | `access-request-deny-*` | Denies k-of-n access request (optional) | Approvals drawer card |
| Resume access request | `access-request-resume-*` | Resumes approved k-of-n access request (optional) | Approvals drawer card |
| Approve browser action | `browser-approval-approve-*` | Approves paused browser ApprovalCard and auto-resumes batch (optional) | Approvals drawer card |
| Deny browser action | `browser-approval-deny-*` | Denies paused browser ApprovalCard (optional) | Approvals drawer card |
| RSI cap preset | `rsi-cal-cap-*` | Selects monthly Cloud USD Credit cap preset via direct RPC (optional) | Inline RSI calibration card |
| RSI start loop | `rsi-cal-start-btn` | Starts calibrated RSI loop via direct `/api/v1/invoke` RPC (optional) | Inline RSI calibration card |
| RSI adjust in chat | `rsi-cal-adjust-btn` | Prefills composer to adjust RSI loop settings in chat (optional) | Inline RSI calibration card |
| RSI receipt action | `rsi-receipt-primary-action` | Opens promoted artifact or raises cap / resumes loop from receipt card (optional) | Inline RSI promotion or cutoff card |

## Findings

- Empty-chat suggestion dismiss buttons all shared accessible name `"Dismiss"` — disambiguated to `"Dismiss <title>"` in `#14515`.
- Question option buttons inside `ApprovalCardView` lacked `data-testid` — added `approve-option-*` in `#14515`.
- Navigating to `/chat?new=1` fired a 404 `GET /api/workspace/tree` before session existence was verified — fixed in `#14515`.
