# Invariants

## Invariants by Context

The repository's invariants are partitioned by context (#13845) so agents and humans can read the exact invariants covering the area they are editing without loading a monolith.

| Context File | Invariants | Scope |
| --- | ---: | --- |
| [protocols/bitcoin/INVARIANTS.md](protocols/bitcoin/INVARIANTS.md) | 13 | Bitcoin protocol, explorer, mempool, P2P, chainstate, script, PSBT, post-quantum P2MR & SHRINCS |
| [runtime/pay/INVARIANTS.md](runtime/pay/INVARIANTS.md) | 5 | Payments, Spark wallet, Lightning, LNURL, tips, voice-meter, capability economy payouts, referrals, promo credit, managed credit conservation |
| [protocols/nostr/INVARIANTS.md](protocols/nostr/INVARIANTS.md) | 5 | Nostr relays, NIPs, events, signing, NIP-44, sovereign agents & governed RSI |
| [vendor/psionic/psionic/INVARIANTS.md](vendor/psionic/psionic/INVARIANTS.md) | 89 | Psionic ML, tensors, kernels, models, serving, Pylon, robotics, ASR (`OpenAgentsInc/psionic`) |
| [apps/INVARIANTS.md](apps/INVARIANTS.md) | 9 | Desktop, iOS, Android, web, CLI, daemon, dictation & `oa-worker` tool invariance |
| [vendor/coax/coax/INVARIANTS.md](vendor/coax/coax/INVARIANTS.md) | 105 | Coax language, compiler, runtime, `#authority`, stdlib, `coax/web` host (`OpenAgentsInc/coax`) |
| [docs/INVARIANTS-CROSS-CUTTING.md](docs/INVARIANTS-CROSS-CUTTING.md) | 9 | Cross-cutting UI, security, submodule, `#authority`, branding, worktree, E2E verification & macOS Metal/swap admission invariants |

Add new invariants to the matching context file above (or create a new `<context>/INVARIANTS.md` and link it here).
