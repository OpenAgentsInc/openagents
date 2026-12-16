# Log In

## Controls

| Control | data-testid | What it does | Where it sits |
|---|---|---|---|
| Brand home link | `login-brand` | Navigates to `/` | Centered auth header |
| Continue with Google | `login-oauth-google` | Starts Google OAuth login | Provider stack |
| Continue with GitHub | `login-oauth-github` | Starts GitHub OAuth login | Provider stack |
| Continue with Apple | `login-oauth-apple` | Starts Apple OAuth login | Provider stack |
| Email address | `login-email-input` | Enters email for 6-digit login code | Auth form |
| Log in | `login-submit-email` | Sends 6-digit login code | Auth form primary CTA |
| Terms | `login-terms-link` | Opens `/terms` | Auth legal line |
| Privacy | `login-privacy-link` | Opens `/privacy` | Auth legal line |

## Findings

- Simplified `/login` to the minimal centered `AuthScreen` (`variant: "simple"`, `brandVariant: "glyph"`) with bare mark on `#000000` void, stacked full-width OAuth buttons (`Google`, `GitHub`, `Apple`), `"Or continue with"` divider, labeled `Email address` field, primary CTA, and legal line.
