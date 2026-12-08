# Credits & Usage

Inherits `sidebar.md` and `header.md`.

## Controls

| Control | data-testid | What it does | Where it sits |
|---|---|---|---|
| Refresh credits | `account-credits-refresh-btn` | Refreshes credit balance | Credits row right |
| Cost view | `usage-view-tabs-cost` | Shows USD spend breakdown | Usage filter bar left |
| Tokens view | `usage-view-tabs-tokens` | Shows token & cache breakdown | Usage filter bar left |
| Limits view | `usage-view-tabs-limits` | Shows rate/quota windows | Usage filter bar left |
| Everywhere filter | `usage-env-filter-all` | Shows Cloud + Desktop usage | Environment filter group |
| Cloud filter | `usage-env-filter-cloud` | Filters to Cloud usage | Environment filter group |
| Desktop filter | `usage-env-filter-desktop` | Filters to Desktop usage | Environment filter group |

## Findings

- Desktop `/settings/usage` rendered a redundant `General | Usage` sidebar duplicating `Settings` and `Credits` in the open main sidebar — fixed in `#14515`.
- `Models` table fabricated hardcoded `claude-sonnet-4-6`, `gpt-5.3-codex`, and `gemini-2.5-pro` rows and showed unused third-party provider filter pills even with zero third-party usage — fixed in `#14515`.
