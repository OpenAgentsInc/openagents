# NIP-OBLIVIOUS — Metadata-Blind Meeting-Space Relays and Oblivious Mailboxes

`draft` `optional` — v1, 2026-12-09.
**Implementation status:** Normative specification authored for
[`RFC-003 · Post-Lattice Sovereign Meeting Spaces (OASM v1)`](../../../../docs/encryption/RFC-003-sovereign-meeting-spaces.md)
(tracking [`OpenAgentsInc/openagents#14615`](https://github.com/OpenAgentsInc/openagents/issues/14615)).
Target `#authority` relay admission and delivery live in
`protocols/nostr/relay/relay_oblivious.coax` (paired with `@coax/p2p/pq_sphinx.coax`
from `OpenAgentsInc/coax#16`, `PQ-MLS` `0xF003` from `#14614`, and `PQ-RLN`
hash-only ZK admission in `runtime/crypto/pq_zk_membership.coax` from `#14616`).
The [shared contracts](contracts.md) are normative.

Standard private Nostr relay profiles (`protocols/nostr/relay/relay_private.coax`
and `relay_groups.coax`) authenticate readers with classical **`secp256k1`
NIP-42** keys and route stored and live events via plaintext `p` recipient tags,
`h` group tags, persistent author pubkeys, and variable ciphertext lengths. Even
when payloads use post-quantum encryption (`OA3E` / `PQ-MLS`), those metadata
fields expose social graphs, room rosters, posting cadences, and message types to
relays and global passive observers.

**NIP-OBLIVIOUS** defines a metadata-blind relay and mailbox contract where
relays store and route room traffic without learning who is in a room, who sent
a message, which room two consecutive epochs belong to, or what kind of message
an envelope contains. It specifies:

- **self-certifying room capabilities** derived from hash-only `SLH-DSA` /
  `SHRINCS` root keys (zero DNS/IP locators or persistent `secp256k1` pubkeys);
- **epoch-rotated opaque mailbox tags** derived from the `PQ-MLS` `0xF003`
  `exporter_secret`, replacing all plaintext `p`-tags and `h`-tags;
- **strict fixed-bucket envelope padding** (`4 KiB`, `16 KiB`, `64 KiB`) so
  message length never leaks message class or membership events;
- **post-quantum & anonymous relay admission** replacing `secp256k1` NIP-42 auth
  with hash-only **`PQ-RLN` nullifier proofs** (or `SLH-DSA`/`SHRINCS`/`ML-DSA-87`
  unlinkable capability auth);
- **blinded-path (`PQ-Sphinx`) transport & PIR-ready bucket retrieval** so
  relays never observe client IP locators or exact single-mailbox subscription
  sets.

A relay forwarding or storing an oblivious envelope cannot read its payload,
cannot verify room membership beyond the anonymous `PQ-RLN` Merkle root `R`, and
cannot grant execution authority.

## Relationship to existing contracts

| Existing contract | Reuse and boundary |
| --- | --- |
| [`RFC-003` (`OASM v1`)](../../../../docs/encryption/RFC-003-sovereign-meeting-spaces.md) | Supplies the `PQ-MLS` `0xF003` epoch `exporter_secret`, hash-only root identity (`room_id`), `banned_family_mask`, `PQ-Sphinx` blinded paths, and `PQ-RLN` proof formulas. |
| [`RFC-002` (`OACI v1`)](../../../../docs/encryption/RFC-002-confidential-inference.md) & [ATT](NIP-ATT.md) | Confidential AI agents inside oblivious rooms authenticate via `NIP-ATT` (`30203`) inside the encrypted room context and stream paced replies over `PQ-Sphinx` SURBs. |
| [POL](NIP-POL.md) | Controls `min_tier`, `banned_family_mask`, and whether a workspace/room requires oblivious relay carriage vs. standard sync. |
| [XP](NIP-XP.md) | `kind: 3193` / `13195` standing snapshots MAY supply the Merkle root `R` for anonymous Sybil-resistant `PQ-RLN` admission without linking posts to trainer pubkeys. |
| [contracts](contracts.md) `3188` | Legacy `3188` private artifacts rely on plaintext `p`/`h` tags and `NIP-42` `secp256k1` auth; `NIP-OBLIVIOUS` replaces `3188` for metadata-blind sovereign meeting spaces. |
| NIP-42, NIP-44, NIP-59 | **Not used** for oblivious room carriage. `secp256k1` NIP-42 auth MUST NOT be required to publish or fetch oblivious kinds (`3206`, `24300`, `30206`). |

## Kinds

These are OpenAgents draft assignments, not upstream registrations.

| Kind | Class | Record |
| --- | --- | --- |
| `3206` | Regular | Stored oblivious mailbox envelope (fixed-bucket padded `4 / 16 / 64 KiB` ciphertext) |
| `24300` | Ephemeral | Live oblivious cell / decoy / SURB rendezvous frame (unstored, in-memory fan-out only) |
| `30206` | Addressable | Epoch-scoped oblivious mailbox checkpoint (hash-signed `PQ-RLN` root `R`, `banned_family_mask`, bucket policy) |

Advertise support in NIP-11 `supported_extensions` as `"openagents.oblivious.v1"`
(never in numeric `supported_nips`).

## Self-certifying room capabilities and opaque mailbox tags

### Room identity (`room_id`)

A sovereign meeting space has no canonical relay URL, DNS name, IP address, or
`secp256k1` pubkey. Its immutable 32-byte identifier is derived solely from its
hash-only root public key (`SLH-DSA-SHAKE-256s` or `SHRINCS`, [`RFC-003` §5.2](../../../../docs/encryption/RFC-003-sovereign-meeting-spaces.md#52-hash-only-root-identity-anchors-slh-dsa--shrincs)):

```text
room_id = BLAKE3("oa.room.id.v1" || u8(hash_sig_alg) || hash_root_pk)   // 32 bytes
```

### Epoch-rotated opaque mailbox tag (`m`-tag)

For every `PQ-MLS` epoch `epoch` (`u64`), members derive a fresh 32-byte opaque
routing identifier from the epoch's 32-byte `exporter_secret` produced by
`pq_mls_derive_epoch_secrets`:

```text
mailbox_tag = BLAKE3-DeriveKey(exporter_secret, "oa.oblivious.v1.mailbox" || be64(epoch) || room_id)
```

*(In `@coax/crypto/blake3.coax` terms: 32-byte key material = `exporter_secret`,
domain-separated context/info = `"oa.oblivious.v1.mailbox" || be64(epoch) || room_id`,
output = 32 bytes encoded on wire as 64 lowercase hexadecimal characters in the
single-letter routing tag `["m", "<64-hex>"]`.)*

Normative properties:

1. **Zero Cross-Epoch Linkability:** Rotating from `epoch` to `epoch + 1` changes
   both `exporter_secret` and `be64(epoch)`, producing a pseudorandom `mailbox_tag`
   that a relay cannot link to the prior epoch without holding the room's
   `PQ-MLS` state.
2. **Grace Overlap Window:** During an epoch transition, clients MAY briefly
   listen to both `mailbox_tag(epoch)` and `mailbox_tag(epoch + 1)` over
   independent blinded paths/pull batches to avoid dropping in-flight commits,
   then unsubscribe from `mailbox_tag(epoch)` once `epoch + 1` stabilizes.
3. **Forbidden Identifying Tags:** Oblivious events (`3206`, `24300`, `30206`)
   MUST NOT include `p`, `h`, `e`, `a`, `t`, or `alt` tags. Any relay receiving
   an oblivious kind carrying a `p` or `h` tag MUST reject it fail-closed
   (`invalid: forbidden_metadata_tag`).

## Fixed-bucket envelope padding

Every `kind: 3206` and `kind: 24300` event carries a base64-encoded (standard
base64, no whitespace) opaque ciphertext payload (`OA3E` `0x0301` or `PQ-MLS`
`0xF003` ciphertext frame) padded prior to encryption to an exact canonical
bucket size:

| Bucket Constant | Decoded Byte Length | Tag Value | Intended Traffic Class |
| :--- | :---: | :---: | :--- |
| `OBLIVIOUS_BUCKET_4K` | `4096` (4 KiB) | `"4096"` | Interactive chat, reactions, presence, decoy frames, small control events |
| `OBLIVIOUS_BUCKET_16K` | `16384` (16 KiB) | `"16384"` | `PQ-MLS` `0xF003` epoch commits (`FrodoKEM`/`HQC` paths), tool calls, medium docs |
| `OBLIVIOUS_BUCKET_64K` | `65536` (64 KiB) | `"65536"` | `PQ-MLS` Welcome bundles, `SLH-DSA` root checkpoints, attachments, batch proofs |

### Inner padding layout (inside ciphertext)

Before encryption, the sender frames the plaintext bytes as:

```text
padded_plaintext = u32_be(real_len) || u8(frame_kind) || plaintext[real_len] || csprng_or_zero_pad
```

where `frame_kind` is `0x01` (`application`), `0x02` (`decoy`), or `0x03`
(`mls_control`), such that `len(ciphertext_envelope) == bucket_bytes` exactly.
Relays (`relay_oblivious.coax`) MUST verify `decoded_len(content) == bucket_bytes`
and `bucket_bytes in {4096, 16384, 65536}` before admission; any mismatch fails
closed with `invalid: bucket_size_mismatch`.

## Wire formats

### Stored oblivious mailbox envelope — kind `3206`

When carried over Nostr JSON WebSocket frames (over `PQ-Sphinx` or TLS):

```json
{
  "id": "<64-hex sha256>",
  "pubkey": "<64-hex single-use random ephemeral key>",
  "created_at": 1796800000,
  "kind": 3206,
  "tags": [
    ["m", "<64-hex mailbox_tag>"],
    ["b", "4096"],
    ["n", "<64-hex pq-rln nullifier>"],
    ["z", "<base64 pq-rln proof or pq-cap token>"],
    ["expiration", "1797404800"]
  ],
  "content": "<base64 of exact 4096 / 16384 / 65536 byte ciphertext>",
  "sig": "<128-hex ephemeral sig (transport wrapper only; zero identity weight)>"
}
```

Normative rules:

- **Ephemeral Unlinkable `pubkey`:** Senders MUST generate a fresh single-use
  ephemeral outer `pubkey` per event (never a persistent user or device key).
  Relays MUST NOT index or correlate `kind: 3206` events by `pubkey` for read
  access control.
- **Coarse Timestamp Rounding:** Senders SHOULD round `created_at` to a
  60-second boundary (or jitter within `±30 s`) to reduce timing correlation.
- **Exact Tag Set:** Allowed tags are `m` (exactly one, 64 lowercase hex), `b`
  (exactly one, `"4096" | "16384" | "65536"`), `n` (optional/required when
  `PQ-RLN` checkpoint is active, 64 lowercase hex nullifier), `z` (base64
  `PQ-RLN` proof or PQ capability token), and optional `expiration` (Unix
  seconds). Unknown tags or any `p`/`h`/`e` tag MUST be rejected.
- **Zero Search Indexing:** Relays MUST NEVER include `3206` in NIP-50 search
  indexes, author feeds, or public timelines.

### Live oblivious cell — kind `24300`

Ephemeral (`20000–29999`), unstored, in-memory pub/sub fan-out only:

- Uses the identical strict tag grammar as `3206` (`m`, `b`, optional `n`/`z`,
  no `p`/`h`/`e`).
- `b` MAY additionally carry `"1024"` or `"2048"` when relaying raw `PQ-Sphinx`
  cells (`CELL_TYPE_DATA` / `CELL_TYPE_DECOY` / SURB replies) directly over a
  Nostr WebSocket carrier.
- Relays MUST NOT persist `24300` to durable storage, disk logs, or replay
  archives.

### Epoch mailbox checkpoint — kind `30206`

Addressable event keyed by `["d", "<64-hex mailbox_tag>"]` configuring relay
admission for one epoch of one oblivious mailbox without revealing `room_id` or
member identities:

```json
{
  "v": "openagents.oblivious.checkpoint.v1",
  "requires": [],
  "mailbox_tag": "<64-hex>",
  "pq_rln_root": "<64-hex 32-byte Merkle root R>",
  "merkle_depth": 20,
  "k_slots_per_epoch": 64,
  "allowed_buckets": [4096, 16384, 65536],
  "banned_family_mask": 0,
  "max_ttl_seconds": 604800,
  "sig_alg": "slh-dsa-shake-256s",
  "checkpoint_sig": "<base64 hash-only signature over canonical JCS body without checkpoint_sig>"
}
```

- `pq_rln_root` is the hash-only Merkle root `R` (`BLAKE3("oa.zk.rln.v1.merkle" || left || right)`)
  against which the relay verifies `PQ-RLN` proofs in `kind: 3206`/`24300` `z`
  tags.
- `banned_family_mask` echoes the room's monotonic [`RFC-003` §2](../../../../docs/encryption/RFC-003-sovereign-meeting-spaces.md#2-canonical-cryptographic-family-bitmask--cbom-model)
  crypto-family kill switch (`CLASSICAL_ECC = 0x01`, `STRUCTURED_LATTICE = 0x02`,
  `UNSTRUCTURED_LATTICE = 0x04`, `CODE_BASED = 0x08`, `HASH_SYMMETRIC = 0x10`).
- `checkpoint_sig` is a hash-only `SLH-DSA-SHAKE-256s` or `SHRINCS` signature
  verifiable against a per-epoch unlinkable checkpoint verification key (derived
  or delegated from the room's hash-only root), ensuring relays can verify
  checkpoint authenticity without linking consecutive epochs' checkpoints.

## Post-quantum and anonymous relay admission (replacing `secp256k1` NIP-42)

Oblivious relays (`protocols/nostr/relay/relay_oblivious.coax`) MUST NEVER
require classical `secp256k1` NIP-42 `AUTH` for oblivious rooms. Instead, relays
enforce one of two post-quantum admission modes:

### Mode A — Anonymous `PQ-RLN` nullifier admission (default)

For every `3206` / `24300` submission targeting a mailbox with an active
`kind: 30206` checkpoint:

1. Relay verifies the `PQ-RLN` proof in tag `z` via `#authority pq_zk_admit_signal`
   (`runtime/crypto/pq_zk_membership.coax`) against `pq_rln_root`, `merkle_depth`,
   `k_slots_per_epoch`, the declared `nullifier` (`n` tag), and
   `payload_digest32 = BLAKE3(decoded_content)`.
2. Relay checks `(mailbox_tag, nullifier)` against its bounded per-epoch
   nullifier table:
   - **Unseen:** Admit event, record `(nullifier, signal_x, y_share)`.
   - **Seen with identical `payload_digest32`:** Idempotent duplicate drop (`duplicate: already_admitted`).
   - **Seen with different `payload_digest32`:** Refuse fail-closed (`invalid: nullifier_replay`)
     and optionally publish the colliding `(x_1, y_1), (x_2, y_2)` slashing pair
     so the room recovers and revokes the spamming leaf from `R` without
     learning any honest member's identity.

### Mode B — Unlinkable PQ capability challenge (`OBLIVIOUS-AUTH`)

For private/paid mailbox rentals where the relay requires explicit connection
admission without `PQ-RLN`:

1. Relay sends `["OBLIVIOUS-CHALLENGE", "<64-hex 32-byte random nonce>", "<unix-expiry>"]`.
2. Client replies `["OBLIVIOUS-AUTH", "<alg>", "<base64 cap_pk>", "<base64 sig>"]`
   signing `"oa.oblivious.auth.v1" || relay_origin || nonce32 || be64(expiry)`
   with **`slh-dsa-shake-256s`**, **`shrincs`**, or **`ml-dsa-87`** (rejected if
   `banned_family_mask & 0x02 != 0`).
3. **`secp256k1` (`NIP-42`) is strictly forbidden** in `OBLIVIOUS-AUTH`.

## Blinded-path transport and PIR-ready bucket retrieval

### Multi-hop `PQ-Sphinx` carriage

Clients SHOULD NOT connect directly from their home IP to an oblivious relay.
Instead, clients route publish (`EVENT`) and fetch (`OBLIVIOUS-PULL` / `REQ`)
frames across 3-hop `@coax/p2p/pq_sphinx.coax` blinded paths (generalizing the
blinded-path pattern in `protocols/bitcoin/examples/lightning-onion.coax`) and
receive replies via Single-Use Reply Blocks (SURBs).

### Batch / prefix-bucket pull (`OBLIVIOUS-PULL`)

To prevent a relay from observing exact single-mailbox subscriptions and to
prepare directly for Private Information Retrieval (PIR) / Oblivious Message
Retrieval (OMR):

```json
["OBLIVIOUS-PULL", "<sub_id>", {
  "prefix_bits": 12,
  "prefixes": ["a4f", "19c", "7e0"],
  "kinds": [3206],
  "since": 1796799900,
  "limit": 128
}]
```

- `prefix_bits` $\in [8, 256]$ specifies how many leading bits of `mailbox_tag`
  the relay matches (`prefix_bits < 256` returns a privacy-preserving anonymity
  set of envelopes sharing the prefix; clients filter locally by exact
  32-byte `mailbox_tag` and discard non-matching buckets).
- Clients MAY include randomly sampled decoy prefixes alongside their real
  mailbox prefix so the relay cannot distinguish real subscriptions from cover
  pulls.
- Relays MUST enforce bounded `limit` (max `256` envelopes per pull) and
  constant-shape error codes so pull queries do not become DoS oracles.

## `#authority` Relay Admission Contract (`relay_oblivious.coax`)

`protocols/nostr/relay/relay_oblivious.coax` (`#authority`, target `0` surviving
mutants under `coax mutate`) enforces the following fail-closed admission codes:

| Code | Constant | Condition |
| :---: | :--- | :--- |
| `0` | `OBL_ADMIT_ALLOW` | Valid kind (`3206`/`24300`/`30206`), valid `m`-tag, exact bucket size, zero forbidden tags, valid `PQ-RLN` or `OBLIVIOUS-AUTH` admission. |
| `1` | `OBL_DENY_FORBIDDEN_TAG` | Event contains `p`, `h`, `e`, `a`, `t`, `alt`, or any unknown tag. |
| `2` | `OBL_DENY_INVALID_MAILBOX` | Missing or malformed 64-hex `m`-tag (or `d`-tag for `30206`). |
| `3` | `OBL_DENY_BUCKET_MISMATCH` | Decoded ciphertext length does not equal declared `b`-tag or is not in `{4096, 16384, 65536}` (plus `{1024, 2048}` for `24300`). |
| `4` | `OBL_DENY_ZK_INVALID` | Missing or invalid `PQ-RLN` membership/nullifier proof against active `kind: 30206` root `R`. |
| `5` | `OBL_DENY_NULLIFIER_REPLAY` | `(mailbox_tag, nullifier)` already consumed for a different `payload_digest32`. |
| `6` | `OBL_DENY_AUTH_CLASSICAL` | Client attempted classical `secp256k1` NIP-42 auth or a banned crypto family (`banned_family_mask`) in `OBLIVIOUS-AUTH`. |
| `7` | `OBL_DENY_CHECKPOINT_ROLLBACK` | `kind: 30206` checkpoint attempts to clear a previously latched bit in `banned_family_mask` or carries an invalid hash-only signature. |

## Security considerations

- **Traffic Confirmation by Colluding Relays:** `NIP-OBLIVIOUS` eliminates
  payload inspection, persistent-key linkage, size fingerprinting, and
  cross-epoch linkage, but a relay observing direct client IPs could still
  correlate connection timing. Pairing `NIP-OBLIVIOUS` with `PQ-Sphinx` blinded
  paths + Poisson cover traffic ([`RFC-003` §7](../../../../docs/encryption/RFC-003-sovereign-meeting-spaces.md#7-narrow-waist-blinded-transport-pq-sphinx-coax16))
  is REQUIRED for full locator and timing immunity.
- **Retention & Crypto-Shredding:** Relays SHOULD honor `expiration` tags and
  enforce bounded retention (`max_ttl_seconds`, default 7 days) on `kind: 3206`
  buckets. Because epoch keys ratchet forward via `PQ-MLS` `0xF003` with Post-Compromise
  Security, expired buckets remain opaque even under future device compromise.
- **No Silent Fallback:** A client configured for a `NIP-OBLIVIOUS` room MUST
  NEVER silently fall back to plaintext `p`/`h`-tagged `kind: 3188` or `NIP-29`
  events when an oblivious relay is unreachable.
