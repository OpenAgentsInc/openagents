# Invariants

## Invariants by Context

The repository's invariants are partitioned by context (#13845) so agents and humans can read the exact invariants covering the area they are editing without loading a monolith.

| Context File | Invariants | Scope |
| --- | ---: | --- |
| [protocols/bitcoin/INVARIANTS.md](protocols/bitcoin/INVARIANTS.md) | 11 | Bitcoin protocol, explorer, P2P, chainstate, script, PSBT |
| [coax-libs/pay/INVARIANTS.md](coax-libs/pay/INVARIANTS.md) | 5 | Payments, Spark wallet, Lightning, LNURL, tips, voice-meter, capability economy payouts, referrals, promo credit, managed credit conservation |
| [protocols/nostr/INVARIANTS.md](protocols/nostr/INVARIANTS.md) | 5 | Nostr relays, NIPs, events, signing, NIP-44 |
| [vendor/psionic/psionic/INVARIANTS.md](vendor/psionic/psionic/INVARIANTS.md) | 85 | Psionic ML, tensors, kernels, models, serving, Pylon, robotics, ASR (`OpenAgentsInc/psionic`) |
| [apps/INVARIANTS.md](apps/INVARIANTS.md) | 5 | Desktop, iOS, web, CLI, Coder, components, Linux/Vulkan host contract, oa-worker tool invariance |
| [vendor/coax/coax/INVARIANTS.md](vendor/coax/coax/INVARIANTS.md) | 100 | Coax language, compiler, runtime, #authority, stdlib, coax/web host (`OpenAgentsInc/coax`) |
| [docs/INVARIANTS-CROSS-CUTTING.md](docs/INVARIANTS-CROSS-CUTTING.md) | 8 | Cross-cutting & general repository invariants |

Add new invariants to the matching context file above (or create a new `<context>/INVARIANTS.md` and link it here).
