# Mesh

## Controls

| Control | data-testid | What it does | Where it sits |
|---|---|---|---|
| Back to chat | `mesh-back-chat` | Returns to Chat workspace (optional) | Top-left of Mesh header |
| Mesh navigation tabs | `mesh-workspace-nav*` | Switches between Earn, Network, Playground, Forge, API, and Credits (optional) | Mesh header bar |
| Dismiss notice | `mesh-notice-dismiss` | Dismisses status alert banner (optional) | Above active Mesh tab |

### Logged-out overview

| Control | data-testid | What it does | Where it sits |
|---|---|---|---|
| Log in | `mesh-login-cta` | Navigates to `/login?next=/mesh` | Overview header right |

### Earn tab

| Control | data-testid | What it does | Where it sits |
|---|---|---|---|
| Claim rewards | `mesh-earn-claim` | Claims accrued Pro USD credits (optional) | Earn status header |
| Pause / Start earning | `mesh-earn-toggle` | Toggles account Earn Mode preference (optional) | Earn status header |
| Workload switch | `mesh-earn-class-*` | Enables or disables an individual Earn workload class (optional) | Workloads section |
| Activity item | `mesh-earn-activity-rail*` | Expands or collapses payout/award receipt details (optional) | Activity section |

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

### Forge tab

| Control | data-testid | What it does | Where it sits |
|---|---|---|---|
| Job status filter | `mesh-forge-filter*` | Filters jobs by All, Running, Done, or Failed (optional) | Forge header |
| New job toggle | `mesh-forge-new-toggle` | Opens or closes new Forge job form (optional) | Forge header |
| Adapter name | `mesh-forge-new-name` | Enters adapter name (optional) | New job form |
| Base model | `mesh-forge-new-base-model*` | Picks base model for fine-tuning (optional) | New job form |
| Training mode | `mesh-forge-new-mode*` | Picks Surgical LoRA or JSONL Fine-Tune (optional) | New job form |
| Queue job | `mesh-forge-queue` | Submits new Forge job (optional) | New job form |
| Select job | `mesh-forge-job-*` | Opens job inspector and stage rail (optional) | Forge job list |
| Test in Playground | `mesh-forge-test` | Jumps to Playground with job's model preselected (optional) | Forge job inspector |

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

- Mounted in `#14628`: Darklit `/mesh` workspace covering unauthenticated overview and all 6 v1.0 USD-credits / NIP-XP tabs (`Earn`, `Network`, `Playground`, `Forge`, `API`, `Credits`). Optional 7th Wallet tab stays strictly hidden behind `isDevWalletUiEnabled()`.
