# Log In

## Controls

| Control | data-testid | What it does | Where it sits |
|---|---|---|---|
| Brand home link | `login-brand` | Navigates to `/` | Centered auth header |
| Email address | `login-email-input` | Enters email for 6-digit login code | Auth form |
| Log in | `login-submit-email` | Sends 6-digit login code | Auth form primary CTA |
| Continue with Google | `login-oauth-google` | Starts Google OAuth login | Provider row left |
| Continue with Apple | `login-oauth-apple` | Starts Apple OAuth login | Provider row right |
| Terms | `login-terms-link` | Opens `/terms` | Auth legal line |
| Privacy | `login-privacy-link` | Opens `/privacy` | Auth legal line |

## Findings

- Simplified `/login` to the minimal centered `AuthScreen` (`variant: "simple"`) with zero top nav chrome, zero split showcase panel, and a clickable brand mark returning to `/`.
