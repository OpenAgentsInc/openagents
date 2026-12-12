# Log In

## Controls

| Control | data-testid | What it does | Where it sits |
|---|---|---|---|
| Brand home link | `site-brand-home` | Navigates to `/` | Top header left |
| Models link | `site-link-models` | Opens `/models` model catalog | Top header nav |
| Playground link | `site-link-playground` | Opens `/playground` model playground | Top header nav |
| Swarm link | `site-link-swarm` | Opens `/swarm` public swarm showcase | Top header nav |
| Docs link | `site-link-docs` | Navigates to `/docs` | Top header nav |
| Pricing link | `site-link-pricing` | Navigates to `/pricing` | Top header nav |
| Download link | `site-link-download` | Navigates to `/download` | Top header nav |
| Continue with Google | `login-oauth-google` | Starts Google OAuth login | Auth card top |
| Continue with Apple | `login-oauth-apple` | Starts Apple OAuth login | Auth card second button |
| Email address | `login-email-input` | Enters email for 6-digit login code | Auth card form |
| Log in | `login-submit-email` | Sends 6-digit login code | Auth card primary CTA |
| Use Nostr | `login-nostr-nip98-link` | Logs in with NIP-98 Nostr key | Below primary CTA |
| Terms of Service | `login-terms-link` | Opens `/terms` | Footer line |
| Privacy Policy | `login-privacy-link` | Opens `/privacy` | Footer line |

## Findings

- Auth card mark (`login-brand`) linked to `/` on web while `SiteHeader` already rendered `"OpenAgents home"` (`href="/"`), creating two `"OpenAgents home"` links — converted card mark to static `div` in `#14515`.
- `SiteHeader` rendered `"Log in"` as a clickable link to `/login` while already on `/login`, competing with `login-submit-email` — rendered as non-clickable `aria-current="page"` label on `/login` in `#14515`.
