# Chat

Inherits `sidebar.md`.

## Controls

| Control | data-testid | What it does | Where it sits |
|---|---|---|---|
| Page actions menu | `workspace-header-menu` | Opens secondary thread actions | Chat viewport header far right |
| Copy chat | `header-copy-chat` | Copies transcript markdown (optional) | Header `···` popup |
| Surgery | `app-header-surgery-btn` | Toggles Behavioral Surgery 3D Studio right pane (`⌘⇧U`) (optional) | Header `···` popup |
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
| Approve connector write | `connector-action-approve-*` | Approves paused connector write request via `/api/mcp/gateway/resume` (optional) | Inline connector action card |
| Deny connector write | `connector-action-deny-*` | Denies paused connector write request via `/api/mcp/gateway/resume` (optional) | Inline connector action card |
| Submit connector input | `connector-action-submit-*` | Submits elicitation fields for paused connector call via `/api/mcp/gateway/resume` (optional) | Inline connector action card |
| Cancel connector input | `connector-action-cancel-*` | Cancels paused connector elicitation via `/api/mcp/gateway/resume` (optional) | Inline connector action card |
| Connector input field | `connector-action-input-*` | Edits required elicitation field on paused connector call (optional) | Inline connector action card |

## Findings

- Empty-chat suggestion dismiss buttons all shared accessible name `"Dismiss"` — disambiguated to `"Dismiss <title>"` in `#14515`.
- Question option buttons inside `ApprovalCardView` lacked `data-testid` — added `approve-option-*` in `#14515`.
- Navigating to `/chat?new=1` fired a 404 `GET /api/workspace/tree` before session existence was verified — fixed in `#14515`.
