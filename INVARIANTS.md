# Invariants

## Invariants by Context

The repository's invariants are partitioned by context (#13845) so agents and humans can read the exact invariants covering the area they are editing without loading a monolith.

| Context File | Invariants | Scope |
| --- | ---: | --- |
| [vendor/psionic/psionic/INVARIANTS.md](vendor/psionic/psionic/INVARIANTS.md) | 90 | Psionic ML, tensors, kernels, models, serving, Pylon, robotics, ASR (`OpenAgentsInc/psionic`) |
| [apps/INVARIANTS.md](apps/INVARIANTS.md) | 15 | Psionic Code, Desktop, Web, Effuse SQL/realtime control plane (`#15139`), Plugin System vNext (`PLG-01`..`PLG-06`), local Psionic sidecars, Stripe/Psionic salts, v0.4+ Trace Seller/Data Broker & sandbox worker tool invariance |
| [vendor/coax/coax/INVARIANTS.md](vendor/coax/coax/INVARIANTS.md) | 105 | Coax language, compiler, runtime, `#authority`, stdlib, `coax/web` host (`OpenAgentsInc/coax`) |
| [docs/INVARIANTS-CROSS-CUTTING.md](docs/INVARIANTS-CROSS-CUTTING.md) | 13 | Cross-cutting UI, Coalesce/Coax-first thin-shell boundary, security, submodule, `#authority`, branding, worktree, E2E verification, macOS Metal/swap admission & OpenAgents-API-only Google inference invariants |

Add new invariants to the matching context file above (or create a new `<context>/INVARIANTS.md` and link it here).
