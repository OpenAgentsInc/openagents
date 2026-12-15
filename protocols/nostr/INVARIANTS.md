# Invariants — protocols/nostr/INVARIANTS.md

> Scope: Nostr relays, NIPs, events, signing, NIP-44, sovereign agents & governed RSI (6 invariants). Indexed from root [INVARIANTS.md](../../INVARIANTS.md).

## Native relay TLS verifies the peer before exposing plaintext

`vendor/coax/coax/platform/tls-native.c` is the owner-approved TLS effect: OpenSSL 3 on
Linux, Network.framework and Security on Apple. `cxtls_connect` owns TCP and
TLS under one deadline, with TLS 1.2 minimum, SNI, chain and DNS-name checks.
There is no verification bypass or plaintext fallback. Test anchors require
a separate build macro; production ignores that environment variable.
The scalar bridge has one caller thread per process. Apple callback state is
serialized and generation-fenced, including pending reads after timeout and
callbacks delivered after cancellation. Buffers and connection slots are bounded.

Apple reports `CXTLS_END_UNVERIFIED` rather than claiming that opaque receive
completion proves TLS close_notify. `relay_conn_rules.coax` refuses that end
during ordinary polling; only a parsed authenticated WebSocket close permits
it during the closing handshake. `last_read` preserves the native evidence.
Coax owns URL/transport choice, framing, entropy policy and relay behavior;
the host owns encryption, trust evaluation, clocks and platform effects.

Checks: `vendor/coax/coax/tests/net/tls.sh` and `relay_e2e.py` cover certificates, version
floor, exact stream bytes, timeouts/reuse and actual relay sessions under
ASan/UBSan. Apple pending-callback reuse also passes ThreadSanitizer. iOS
compilation is separate from runtime qualification. Producer hashes, actual
results, Linux regression and the owner-requested focused-check scope are in
the [Apple TLS record](../../docs/verification/2026-10-30-apple-tls.md).

## Published contracts and signed originals retain identity

All `protocols/proto/compatibility/` snapshots and vendor source/license bytes are
immutable. Published names, numbers, types and presence must pass every frozen
descriptor baseline. Nostr/HOST/REACH and other signed/framed protocols retain
their original bytes and authority owners. A decoded DTO grants no authority.

Check: recovery hashes, compatibility mutation tests, isolated vendor builds,
and alpha missing-versus-zero/limits tests in `scripts/proto.sh check`.
These checks do not claim that deleted runtime admission code is installed.

## Engine rename has explicit readers and versions

Legacy IDs live in the migration registry, frozen evidence and byte-exact
recovered or upstream NIP source specifications. Current
asset catalogs use canonical IDs; their other required data is unchanged.
Migrations preserve original input, unknown fields and signatures, reject
collisions and never reinterpret an old signature under a new domain. Other
record/bridge/signature migrations remain gated on actual consumers.

Check: real frozen asset catalog round trip, idempotence, collision tests and
signature-domain refusal in `protocols/proto/tools/test_contracts.py`.
The NIP recovery source/tree identity is recorded in `protocols/proto/nostr/recovery.json`;
restoring historical text does not restore its retired implementation mandates.
Current official/external mirrors may advance beyond that historical tree only
with exact upstream pins and per-file hashes; `protocols/nostr/nips/openagents` is not synced.
Check both online pin parity (`scripts/check-nips-pin.sh --latest`) and offline
inventory/hash parity (`--offline`), including non-Markdown fixtures.

## Nostr projections cannot create authority or replace signed bytes

New `nostr.*.v1alpha1` values are source-pinned projections. A SignedEvent keeps
original JSON alongside ordered string tags and exact content; the published
common.v1 wrapper stays intact behind an explicit adapter. JSON null, missing,
zero and unknown fields remain distinguishable where the source requires it.
No DTO, parsed owner claim, label, command, revision link or decoded JWS counts
as signature verification, owner membership, relay identity, grant, CAS
acceptance or encryption. Decrypted memory/telemetry/metrics and identity
credentials must not be published, logged or placed in a public snapshot.

Check: `protocols/proto/tools/check_nostr_sources.py` and `scripts/proto.sh check` reject
stale mirror pins/hashes and schema inventory drift. Reference tests check real
event ID/original round trips, unknown fields, missing/null/zero cases, token
classes, byte bounds and selected-profile imports. Coax tests consume the actual
Event protobuf fixture through both the narrow reader and actual descriptor-
generated typed codecs. `vendor/coax/coax/tests/proto_import.py` checks presence/oneofs,
repeats, unknown retention, writer capacity/alias errors, policy bounds and
native ASan/UBSan; its explicit protoc oracle checks interoperability. Codecs
borrow input/output storage, allocate no target memory, and reject unsupported
descriptors and duplicate known singular/oneof fields. Domain migration and all
cryptographic/relay admission remain explicit unimplemented gates.

## Sovereign RSI non-collusion, holdout custody isolation, and 4-tripwire treasury bounds

Under `NIP-SOV`, `NIP-OPT`, `NIP-EVAL`, `NIP-POL`, and `NIP-AUTO`, an agent's
self-improvement loop (`openagents.sovereign-rsi-policy.v1`) separates four
non-colluding principals (`explorer`, `proposer`, `judge`, `refinery`). Under
`openagents.sovereign-custody-policy.v2` (`holdout_protected: true`), `explorer`
and `proposer` callers are deterministically refused (`not_admitted`) on
`confirm_holdout` and `vault_holdout` decryption requests, `judge` emits only
aggregate discordant statistics, and `refinery` enforces cross-model-family
review (`reviewer_family != proposer_family`). Background `P3_offline_eval_rsi`
scavenging never downgrades `min_attestation_tier` (`tee-gpu` / `local-only`
workloads never spill onto non-TEE Plane 2/3 endpoints). Treasury v2
(`openagents.sovereign-treasury-policy.v2`) enforces exact `usd_micros` or
`msat` pre-dispatch holds, `85%` `conserve_double` cadence scaling (`L-F` LoRA
block), `reserve_floor` interactive protection, and `auto_resume_on_topup`
strictly within existing unexpired plan and period bounds.

Check: JSON Schema validation across `protocols/nostr/nips/openagents/schemas/*.json`,
`runtime/cloud/rsi-loop-policy.coax` (`#authority`, 0 surviving mutants), and
the `@coax/nostr/{sov,opt,eval,pol,auto}` `#authority` suites in `OpenAgentsInc/coax`.

## FROSTR threshold custody, relay-encrypted state, Spark leaves, and paid NIP-90 compute

Sovereign agents never materialize a complete private key or persist plaintext
state on a runner's disk (`#14724`, `#14725`, `#14726`, `#14727`, Epic `#14728`).
A `t-of-n` BIP-445 FROST keyset (`bfgroup1...`, `bfshare1...`) is generated via
interactive Pedersen DKG (`kind: 38006` + `kind: 3188` `oa:artifact:v1`, zero
trusted dealer) or deterministic dealing, and splits signing and decryption
across independent shares (`Share 1` stateless runner, `Share 2` `#authority`
policy/treasury signer, `Share 3` guardian recovery) coordinating over
NIP-44-encrypted Nostr relay events (`kind: 3188` Bifrost). Proactive Lagrangian
resharing (`kind: 38007` + `kind: 3188`) rotates share cohorts without changing
the agent's `npub` or `bc1p...` Taproot address while invalidating old shares.
Share 2 verifies exact NIP-01 preimages on untweaked Nostr events, enforces
`sov_core_treasury_reserve_admit` (`sovereign-core.wasm` / `liboa_sovereign_core.a`)
and exact UTXO/change sighashes before co-signing BIP-341 Taproot (`bc1p...` /
`bcrt1p...`) spends or `NIP-VAULT` (`kind: 38005`) 2-of-3 FROST Spark leaf
transfers + decremented-timelock refund branches, and enforces immediate runner
revocation plus `Share 3 + Share 2` guardian recovery sweeps. NIP-90 compute
providers (`kind: 5050` -> `7000` -> `6050`) verify both the 64-byte BIP-340
Taproot spend signature and the signed `openagents.sovereign-treasury-receipt.v2`
before running inference.

Check: `runtime/agent/sovereign-bounds.coax` (`#authority`, 86/86 mutants
killed), `runtime/agent/sovereign-core.coax` (`sovereign-core.wasm` +
`sovereign-core-parity`), `packages/agent/tests/sovereign-agent-e2e.test.ts`,
`packages/agent/tests/sovereign-dkg-reshare-spark.test.ts`, and
`./scripts/oa-sovereign.sh run-mvp-e2e`.
