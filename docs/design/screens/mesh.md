# Mesh

## Controls

| Control | data-testid | What it does | Where it sits |
|---|---|---|---|
| Back to chat | `mesh-back-chat` | Returns to Chat workspace (optional) | Top-left of Mesh header |
| Toggle sidebar | `pg-toggle-left` | Collapses or expands PlatformConsoleShell left rail (optional) | Console top bar |
| Close panel backdrop | `console-drawer-backdrop` | Closes mobile left rail drawer overlay (optional) | Mobile drawer overlay |
| Mesh navigation tabs | `mesh-workspace-nav*` | Switches between Network, Playground, API, and Credits (optional) | Mesh header bar |
| Dismiss notice | `mesh-notice-dismiss` | Dismisses status alert banner (optional) | Above active Mesh tab |

### Logged-out overview

| Control | data-testid | What it does | Where it sits |
|---|---|---|---|
| Log in | `mesh-login-cta` | Navigates to `/login?next=/mesh` (optional) | Overview header right |
| Brand home | `landing-brand` | Returns to OpenAgents home (optional) | Public top navigation |
| Public top nav links | `landing-nav-*` | Navigates to Docs, Pricing, Download (optional) | Public top navigation |
| Public showcase Log in | `landing-login` | Opens `/login` from unauthenticated `/mesh` `SwarmShowcasePage` (optional) | Public top navigation |
| Hero CTAs | `swarm-cta-*` | Opens Network, Playground, or Desktop Download (optional) | Swarm showcase hero |
| Graph mode toggle | `swarm-graph-toggle-*` | Switches between Compute planes and PirateFace weights (optional) | Swarm graph stage |
| Compute plane nodes | `swarm-planes-graph-node-*` | Selects Plane 0..3 or hub node inspector (optional) | Compute planes graph |
| Bento card actions | `swarm-bento-*-cta` | Opens Playground, weights section, Network, or Models (optional) | Bento mosaic |
| Catalog category filter | `swarm-catalog-category-*` | Filters BEP 52 catalog by category (optional) | Catalog toolbar |
| Catalog search | `swarm-catalog-search` | Filters BEP 52 catalog by name or btmh (optional) | Catalog toolbar |
| Catalog model link | `swarm-catalog-model-*` | Opens model detail page (optional) | Catalog row |
| Copy BEP 52 root | `swarm-copy-btmh-*` | Copies verified BEP 52 root hash (optional) | Catalog row |
| Try in Playground | `swarm-try-playground-*` | Opens model in `/playground` (optional) | Catalog row |
| Seed in Desktop | `swarm-seed-desktop-*` | Launches Desktop BEP 52 seeder deep-link (optional) | Catalog row |
| Public footer links | `landing-footer-*` | Opens Models, Playground (log in required), Swarm, docs, resources, or legal links (optional) | Public footer |

### Network tab

| Control | data-testid | What it does | Where it sits |
|---|---|---|---|
| Network sub-view | `mesh-network-subview*` | Switches between Graph, Swarm, and Fleets (optional) | Network sub-header |
| Pair device | `mesh-pair-device-cta` | Initiates Desktop machine pairing code (optional) | Empty graph state |
| Pair fleet device | `mesh-fleets-pair-cta` | Initiates Desktop pairing from empty Fleets view (optional) | Empty fleets state |
| Pair another device | `mesh-fleets-pair-secondary` | Initiates Desktop pairing when fleet has devices (optional) | Fleets header |
| Sync delta | `mesh-fleet-sync-cta` | Syncs preferences to online paired workstations (optional) | Fleets header |
| Copy pairing code | `mesh-pairing-code-copy` | Copies 6-digit pairing code (optional) | Pairing code banner |
| Dismiss pairing code | `mesh-pairing-code-dismiss` | Dismisses pairing code banner (optional) | Pairing code banner |
| Install Desktop | `mesh-install-desktop-link` | Opens Desktop download link when seeding from web (optional) | Swarm sub-view |
| Seed model toggle | `mesh-swarm-seed-*` | Starts or pauses local Desktop seeder for a model (optional) | Swarm model row |
| PirateFace catalog search | `pf-search-input` | Filters live PirateFace BEP 52 catalog (optional) | PirateFace sub-view |
| PirateFace search submit | `pf-search-submit` | Queries `/api/mesh/pirateface/search` (optional) | PirateFace sub-view |
| Pair device (global swarm) | `swarm-pair-device-btn` | Generates 6-digit pairing code from PirateFace view (optional) | PirateFace header |
| Copy magnet (btmh) | `swarm-copy-magnet-*` | Copies sanitized BEP 52 magnet URI (optional) | PirateFace catalog row |
| Remote seed on Desktop | `swarm-remote-seed-*` | Dispatches remote Seed command via DesktopHostHub (optional) | PirateFace catalog row |
| Remote pause on Desktop | `swarm-remote-pause-*` | Dispatches remote Pause command via DesktopHostHub (optional) | Paired host transfer row |
| Remote resume on Desktop | `swarm-remote-resume-*` | Dispatches remote Resume command via DesktopHostHub (optional) | Paired host transfer row |

### Playground tab

| Control | data-testid | What it does | Where it sits |
|---|---|---|---|
| Show / Hide code | `mesh-playground-code-toggle` | Toggles copyable curl snippet (optional) | Playground header |
| Run prompt | `mesh-playground-run` | Streams completion via `/api/v1/chat/completions` (optional) | Playground header |
| Prompt input | `mesh-playground-prompt` | Edits prompt text (optional) | Playground main column |
| Model selector | `mesh-playground-model*` | Picks target inference model (optional) | Playground right panel |
| Privacy tier selector | `mesh-playground-tier*` | Picks minimum privacy tier floor (optional) | Playground right panel |
| Temperature slider | `mesh-playground-temperature*` | Adjusts sampling temperature (optional) | Playground right panel |
| Max tokens slider | `mesh-playground-max-tokens*` | Adjusts max completion tokens (optional) | Playground right panel |

### API tab

| Control | data-testid | What it does | Where it sits |
|---|---|---|---|
| Create / New key | `mesh-api-create-key` | Mints a new `oa_live_...` API key (optional) | API header |
| Copy new secret | `mesh-api-copy-secret` | Copies one-time plaintext API key (optional) | Newly minted key banner |
| Dismiss new secret | `mesh-api-dismiss-secret` | Dismisses one-time secret banner (optional) | Newly minted key banner |
| Copy base URL | `mesh-api-copy-base-url` | Copies OpenAI-compatible API base URL (optional) | Credentials section |
| Default min tier | `mesh-api-default-tier*` | Sets default minimum privacy tier for new keys (optional) | Credentials section |
| Key min tier | `mesh-api-key-tier-*` | Updates minimum privacy tier on an existing key (optional) | API keys list |
| Rotate key | `mesh-api-rotate-*` | Atomically rotates an API key (optional) | API keys list |
| Revoke key | `mesh-api-revoke-*` | Immediately revokes an API key (optional) | API keys list |

### Credits tab

| Control | data-testid | What it does | Where it sits |
|---|---|---|---|
| Add preset credits | `mesh-credits-add-*` | Starts Stripe Checkout top-up for preset USD amount (optional) | Credits header |
| Add $25 | `mesh-credits-add-25` | Starts Stripe Checkout top-up for $25 (optional) | Credits header |

## Findings

- Mounted in `#14628`: Darklit `/mesh` workspace covering unauthenticated overview and v1.0 USD-credits tabs (`Network`, `Playground`, `API`, `Credits`).
