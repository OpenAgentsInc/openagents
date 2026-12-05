# 126. Hash-based signatures: SLH-DSA and dual-mode SHRINCS

Parts II through XIX built Bitcoin's spend authorization on `secp256k1`
([chapter 24](ch024-sign-with-schnorr.md)): a 32-byte x-only public key and a
64-byte Schnorr signature whose security rests on the elliptic-curve discrete
logarithm problem. A cryptographically relevant quantum computer running Shor's
algorithm recovers the private scalar from any on-chain `secp256k1` public key
in polynomial time, whereas Bitcoin's other pillar — `SHA-256` preimage and
second-preimage resistance ([chapter 5](ch005-sha-256d-and-tagged-hashes.md)) — retains exponential
security against Grover search.

This chapter builds post-quantum spend authorization from `SHA-256` alone,
combining NIST FIPS 205 `SLH-DSA-SHA2-128s` ([slh_dsa.coax](../../../vendor/coax/coax/lib/crypto/slh_dsa.coax))
with dual-mode **SHRINCS** ([shrincs.coax](../../../vendor/coax/coax/lib/crypto/shrincs.coax)):
one 32-byte public key commits to **both** a compact 16-leaf stateful XMSS tree
(`659` bytes — initial spend plus 15 RBF fee bumps) and a stateless `SLH-DSA`
hypertree fallback (`4,321` bytes) that requires zero persistent counter state
after a BIP-39 seed restore.

## Where the code is

| File | Procedure | What it does |
| --- | --- | --- |
| [shrincs.coax](../../../vendor/coax/coax/lib/crypto/shrincs.coax) | `shrincs_keygen` | Derives the 32-byte dual-root public key and 80-byte secret key from a 48-byte seed |
| | `shrincs_state_init_fresh` | Initializes an untainted `ShrincsState` counter at `next_leaf = 0` |
| | `shrincs_state_mark_restored` | Marks a seed-restored wallet `tainted = true` (`next_leaf = 16`) so WOTS+ leaves never repeat |
| | `shrincs_sign_stateful` | Atomically increments `next_leaf`, signs a `659`-byte XMSS witness (`0x01`), and fault-checks `root_xmss` |
| | `shrincs_sign_stateless` | Signs a `4,321`-byte stateless `SLH-DSA` witness (`0x02`) with zero mutable state |
| | `shrincs_sign_auto` | Selects `0x01` when untainted with leaves remaining, otherwise falls back to `0x02` |
| | `shrincs_verify` | Verifies either `0x01` (`659` B) or `0x02` (`4,321` B) against the same 32-byte `pk32` |
| [shrincs-dual-mode.coax](../../../protocols/bitcoin/examples/shrincs-dual-mode.coax) | `run_shrincs_lifecycle` | Chapter example exercising fresh stateful spends, leaf exhaustion, restore tainting, and tamper refusal |

## Dual-root key layout and `#authority` state safety

Both modes share a 16-byte public tweak seed `PK.seed` (`n = 16`, Winternitz
width `w = 16`, `wots_len = 35` chains of 16 bytes = `560` bytes per WOTS+
signature) and commit their respective roots into a single tweakable hash:

```text
Seed (48 B):        SK.seed (16 B) || SK.prf (16 B) || PK.seed (16 B)
Secret Key (80 B):  SK.seed (16 B) || SK.prf (16 B) || PK.seed (16 B) || root_xmss (16 B) || root_slh (16 B)
Public Key (32 B):  PK.seed (16 B) || T_dual(PK.seed, ADRS_DUAL_ROOT, root_xmss || root_slh)
Stateful (659 B):   0x01 || leaf_be16 (2 B) || R (16 B) || root_slh (16 B) || wots (560 B) || auth (64 B)
Stateless (4321 B): 0x02 || root_xmss (16 B) || root_slh (16 B) || slh_core (4288 B)
```

Signing two different messages with the same stateful WOTS+ leaf leaks chain
preimages, while a hardware fault during tree recomputation in stateless
hypertrees can leak FORS/WOTS+ keys if the root is not checked. `shrincs.coax`
enforces three `#authority` rules (`429` mutants, `0` survived):

1. **Advance before derive:** `shrincs_sign_stateful` increments `st[0].next_leaf`
   before deriving any secret chain and refuses when `!initialized`, `tainted`,
   or `next_leaf >= 16`.
2. **Fault-attack self-check:** Before returning a stateful signature, the signer
   recomputes the XMSS root from the signature and refuses (zeroizing `sig_out`)
   if it differs from `sk80[48..<64]`.
3. **Stateless restore tainting:** Recovering a wallet from a 12-word or 24-word
   seed phrase cannot recover how many stateful leaves an earlier device consumed.
   `shrincs_state_mark_restored` sets `tainted = true` and `next_leaf = 16`, so
   `shrincs_sign_auto` unconditionally emits mode `0x02` (`4,321` bytes) while
   verifiers check the exact same `pk32`.

## Lifecycle walkthrough and checked transcript

<!-- source: protocols/bitcoin/examples/shrincs-dual-mode.coax shrincs_lifecycle -->
```jai
run_shrincs_lifecycle :: () {
  ws: [1] SlhDsaWork;
  st: [1] ShrincsState;
  seed48: [SHRINCS_SEED_BYTES] u8;
  for i: 0..<SHRINCS_SEED_BYTES { seed48[i] = cast,trunc(u8) (i * 7 + 3); }

  pk32: [SHRINCS_PK_BYTES] u8;
  sk80: [SHRINCS_SK_BYTES] u8;
  #assert shrincs_keygen(ws[..], seed48[..], pk32[..], sk80[..]);
  #assert shrincs_state_init_fresh(st[..]);

  msg_s := "BIP-360 spend sighash 0000000001";
  ctx_s := "BIP360-PQ-Tapscript-v1";
  msg_b: [32] u8; ctx_b: [22] u8;
  for i: 0..<32 { msg_b[i] = msg_s[i]; }
  for i: 0..<22 { ctx_b[i] = ctx_s[i]; }
  msg := msg_b[..];
  ctx := ctx_b[..];
  sig_sf0: [SHRINCS_STATEFUL_SIG_BYTES] u8;
  sig_sf15: [SHRINCS_STATEFUL_SIG_BYTES] u8;
  sig_sl: [SHRINCS_STATELESS_SIG_BYTES] u8;

  // 1. Fresh stateful spend uses leaf 0 (659 B) and advances next_leaf to 1.
  n0 := shrincs_sign_auto(ws[..], st[..], sk80[..], msg, ctx, sig_sf0[..]);
  #assert n0 == SHRINCS_STATEFUL_SIG_BYTES && st[0].next_leaf == 1;
  #assert shrincs_verify(ws[..], pk32[..], msg, ctx, sig_sf0[..]);

  // 2. Final RBF bump at leaf 15 succeeds; leaf 16 refuses stateful signing.
  st[0].next_leaf = 15;
  n15 := shrincs_sign_stateful(ws[..], st[..], sk80[..], msg, ctx, sig_sf15[..]);
  #assert n15 && st[0].next_leaf == SHRINCS_XMSS_LEAVES;
  #assert !shrincs_sign_stateful(ws[..], st[..], sk80[..], msg, ctx, sig_sf15[..]);

  // 3. Restoring from a stateless seed marks state tainted; auto switches to 4,321 B SLH-DSA.
  restored: [1] ShrincsState;
  #assert shrincs_state_mark_restored(restored[..]);
  #assert restored[0].tainted && restored[0].next_leaf == SHRINCS_XMSS_LEAVES;
  n_sl := shrincs_sign_auto(ws[..], restored[..], sk80[..], msg, ctx, sig_sl[..]);
  #assert n_sl == SHRINCS_STATELESS_SIG_BYTES;
  #assert shrincs_verify(ws[..], pk32[..], msg, ctx, sig_sl[..]);

  // 4. Single-bit witness tamper refuses under the same 32-byte public key.
  tampered := sig_sf0;
  tampered[120] ^= 0x01;
  tamper_ok := shrincs_verify(ws[..], pk32[..], msg, ctx, tampered[..]);

  hbuf: [8] u8;
  print("pk32_prefix=% pk_bytes=% sk_bytes=%\n", hex4(pk32[..], hbuf[..]), SHRINCS_PK_BYTES, SHRINCS_SK_BYTES);
  print("stateful_leaf0: mode=% bytes=% next_leaf=% verify=true\n", sig_sf0[0], n0, 1);
  print("stateful_leaf15: leaf=% exhausted_next=% leaf16_refused=true\n", sig_sf15[2], st[0].next_leaf);
  print("restored_tainted=% stateless_mode=% bytes=% verify=true\n", restored[0].tainted, sig_sl[0], n_sl);
  print("tampered_stateful_verify=%\n", tamper_ok);
}
```

```shell
vendor/coax/coax/bin/coax run protocols/bitcoin/examples/shrincs-dual-mode.coax
```
```text
pk32_prefix=e3eaf1f8 pk_bytes=32 sk_bytes=80
stateful_leaf0: mode=1 bytes=659 next_leaf=1 verify=true
stateful_leaf15: leaf=15 exhausted_next=16 leaf16_refused=true
restored_tainted=true stateless_mode=2 bytes=4321 verify=true
tampered_stateful_verify=false
```
