# Settings (General)

Inherits `sidebar.md` and `header.md`.

## Controls

| Control | data-testid | What it does | Where it sits |
|---|---|---|---|
| Log out | `account-modal-signout-btn` | Logs out current session | Account row right |
| Disconnect GitHub | `account-github-disconnect-btn` | Disconnects GitHub OAuth (optional) | GitHub row right |
| Full Auto mode | `account-mode-control-auto` | Sets default execution mode to Full Auto | Mode segmented control |
| Ask mode | `account-mode-control-ask` | Sets default execution mode to Ask | Mode segmented control |
| Plan mode | `account-mode-control-plan` | Sets default execution mode to Plan | Mode segmented control |
| Room layout | `settings-advanced-project-view-toggle` | Toggles room layout | Preferences row right |
| Environments | `account-open-environments-btn` | Opens `/environments` | Workspace rows |
| Teams | `account-open-teams-btn` | Opens `/teams` | Workspace rows |
| Sync encryption status | `encryption-status-refresh-btn` | Refreshes KMS / device status | Encryption Custody row |
| Enable PQ sync | `e2ee-enable-pq-sync-btn` | Starts post-quantum E2EE setup | Encryption PQ sync row |
| KMS provider | `team-cmek-provider-select` | Picks GCP KMS or AWS KMS (optional) | CMEK Provider row |
| KMS key URI | `team-cmek-uri-input` | Enters customer KMS key URI (optional) | CMEK card |
| KMS principal | `team-cmek-sa-input` | Enters service account principal (optional) | CMEK card |
| Personal memory note | `personal-memory-input` | Enters cross-project memory note | Personal Memory row |
| Add memory | `personal-memory-add-btn` | Saves personal memory note (optional) | Personal Memory row right |
| Forget memory | `personal-memory-forget-*` | Deletes saved personal memory (optional) | Personal Memory list |
| Require consult approval | `disclosure-require-signoff-toggle` | Requires approval before `/consult` shares context | Consult Policy section |
| Redacted fields | `disclosure-redacted-fields-input` | Lists redacted field names | Consult Policy section |
| Max citations | `disclosure-max-rows-input` | Caps `/consult` citation count | Consult Policy section |
| Save consult policy | `disclosure-save-btn` | Saves `/consult` disclosure policy | Consult Policy bottom right |

## Findings

- Desktop `/settings` rendered a second 2-item `General | Usage` sidebar right next to the main sidebar's `Settings | Credits` — collapsed to single-column stack when main sidebar is open in `#14515`.
