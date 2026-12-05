# 129. One seed after elliptic curves

[Chapter 121](ch121-one-seed-for-nostr-and-bitcoin.md) derived NIP-06 Nostr keys
and BIP-84/BIP-86 Bitcoin descriptors from one BIP-39 mnemonic. Post-quantum
cryptography changes two load-bearing assumptions in that architecture:

1. **Unhardened `xpub` derivation disappears:** BIP-32 unhardened child public
   keys ([chapter 32](ch032-hierarchical-deterministic-keys.md)) rely on the homomorphism
   `(k + il)·G = K + il·G`. Neither `SHA-256` Merkle trees (`SHRINCS`,
   `SLH-DSA`) nor `Module-LWE` lattices (`ML-DSA-44`) admit unhardened public
   homomorphisms without leaking secret structure. Every post-quantum derivation
   step under `m/360'/coin'/account'/branch'/index'` is **hardened**
   (`index >= 0x80000000`), and watch-only coordination exports bounded **indexed
   `bc1z` keycards** rather than an `xpub`.
2. **Master seed backups must close the Harvest-Now, Decrypt-Later (HNDL) door:**
   If a wallet wraps its 32-byte Vault Master Key (`VMK`) inside a classical
   `secp256k1` NIP-44 `nostr` slot addressed to the owner's public `npub`, an
   adversary recording encrypted backups today can solve `secp256k1` later,
   unwrap `VMK -> DEK -> BIP-39 phrase`, and re-derive **every post-quantum
   `m/360'` key** from the stolen mnemonic.

## Where the code is

| File | Procedure | What it does |
| --- | --- | --- |
| [pq_wallet.coax](../../../vendor/coax/coax/lib/bitcoin/pq_wallet.coax) | `pq_derive_seed_ct`, `pq_derive_shrincs_seed_ct`, `pq_derive_mldsa44_seed_ct` | ECC-free constant-time `HMAC-SHA512` + `secp_scalar` hardened `m/360'` derivation + `HKDF-SHA256` domain expansion |
| | `pq_v2_hybrid_secret` | Mixes BIP-324 `ElligatorSwift` ECDH with `X25519 + ML-KEM-768` for P2P forward secrecy |
| [vault-wallet-pq.coax](../../../vendor/coax/coax/lib/nostr/vault-wallet-pq.coax) | `wb_pq_slots_check`, `wb_pq_verify`, `wb_pq_kem_slot_seal_det`, `wb_pq_kem_slot_open_seed` | Refuses `secp256k1` `nostr` backup slots (`WB_PQ_FORBIDDEN_NOSTR`) and seals `VMK` via `X25519 + ML-KEM-768` |
| [pq-one-seed.coax](../../../protocols/bitcoin/examples/pq-one-seed.coax) | `run_pq_oneseed` | Chapter example deriving `m/360'` `bc1z` addresses, tainting restored state, and checking v2 PQ vault slots |

## ECC-free `m/360'` derivation and v2 backup enforcement

`pq_wallet.coax` computes `HMAC-SHA512("Bitcoin seed", seed64)` and five hardened
`CKDpriv` steps (`360'`, `coin'`, `account'`, `branch'`, `index'`) using only
32-byte scalar modular addition (`secp_scalar.coax`, zero `secp_field` point
operations — bit-for-bit identical to `bip32_master_ct` + `bip32_descend_ct`),
then expands `(priv32 || chain32)` with `HKDF-SHA256` (`salt = "bitcoin.pq.oneseed.salt1"`,
`info = "bitcoin.pq.shrincs.v1"` or `"bitcoin.pq.mldsa44.v1"`) and wipes all
intermediate buffers.

On the backup side, `wb_pq_slots_check` rejects any v2 backup carrying a
classical `nostr` slot (`WB_PQ_FORBIDDEN_NOSTR = 20`) while admitting WebAuthn
`prf`, Argon2id `recovery`, and the `1,203`-byte `hybrid-x25519-mlkem768-xchacha20poly1305`
slot (`wb_pq_kem_slot_seal_det`).

<!-- source: protocols/bitcoin/examples/pq-one-seed.coax pq_oneseed_restore -->
```jai
derive_p2mr_receive_address :: (seed64: [] u8, index: int, addr_out90: [] u8) -> string {
  ps_mini := SlhParams.{
    ok = true, is_shake = false, n = 16, h = 2, d = 2, hp = 1, a = 2, k = 2,
    wots_len = 35, m = 3, md_bytes = 1, tree_bytes = 1, leaf_bytes = 1,
    pk_bytes = 32, sk_bytes = 64, sig_bytes = 1264
  };
  s48: [48] u8; pk33: [33] u8; sk80: [80] u8; ws: [1] SlhDsaWork;
  #assert pq_derive_shrincs_seed_ct(seed64, SW_MAINNET, 0, 0, index, s48[..]) == 48;
  pk33[0] = PQ_KEY_SHRINCS;
  #assert shrincs_keygen_p(ps_mini, ws[..], s48[..], pk33[1..<33], sk80[..]);
  defer { secure_zero(s48[..]); secure_zero(sk80[..]); }

  // Single-key 0xc2 leaf: <33-byte SHRINCS pk> OP_CHECKSIGPQ
  leaf: [35] u8;
  leaf[0] = 33;
  for i: 0..<33 { leaf[1 + i] = pk33[i]; }
  leaf[34] = OP_CHECKSIGPQ;
  leaves: [1][32] u8; depths := [1] int.[0]; tree: [1] P2mrTree;
  #assert p2mr_leaf_hash_vartime(PQ_LEAF_TAPSCRIPT, leaf[..], leaves[0][..]) == P2MR_OK;
  #assert p2mr_tree_vartime(depths[..], leaves[..], tree[..]) == P2MR_OK;
  n := p2mr_address_encode_vartime(SW_MAINNET, tree[0].root[..], addr_out90);
  return cast(string) addr_out90[0..<n];
}

run_pq_oneseed :: () {
  work: [OS_WORK_BYTES] u8; seed_a: [64] u8; seed_b: [64] u8;
  phrase := "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about";
  #assert oneseed_seed_ct(phrase, "TREZOR", work[..], seed_a[..]) == 64;
  #assert oneseed_seed_ct(phrase, "TREZOR", work[..], seed_b[..]) == 64;

  a0: [90] u8; a1: [90] u8; b0: [90] u8;
  addr0 := derive_p2mr_receive_address(seed_a[..], 0, a0[..]);
  addr1 := derive_p2mr_receive_address(seed_a[..], 1, a1[..]);
  restored0 := derive_p2mr_receive_address(seed_b[..], 0, b0[..]);
  #assert addr0 == restored0 && addr0 != addr1;

  // Restored SHRINCS state MUST taint stateful WOTS+ leaves so restored wallets use stateless mode.
  restored_st: [1] ShrincsState;
  #assert shrincs_state_mark_restored(restored_st[..]);

  // Vault v2 backup policy refuses classical secp256k1 NIP-44 slots and seals VMK via X25519 + ML-KEM-768.
  j_slots: [WB_SLOTS_TEXT_MAX] u8;
  nostr_slots := wbt_join(j_slots[..], WBT_SLOT_PRF, WBT_SLOT_RECOVERY, WBT_SLOT_NOSTR);
  nostr_rc := wb_pq_slots_check(nostr_slots);
  clean_slots := wbt_join(j_slots[..], WBT_SLOT_PRF, WBT_SLOT_RECOVERY, "");
  clean_rc := wb_pq_slots_check(clean_slots);

  kem_seed: [96] u8; rnd88: [88] u8; vmk: [32] u8; vmk_rt: [32] u8;
  for i: 0..<96 { kem_seed[i] = cast,trunc(u8) (i * 3 + 7); }
  for i: 0..<88 { rnd88[i] = cast,trunc(u8) (i * 5 + 11); }
  for i: 0..<32 { vmk[i] = cast,trunc(u8) (i * 9 + 1); }
  pub: [PQC_KEM768_PUB_BYTES] u8; dk: [PQC_KEM768_DK_BYTES] u8; box: [WB_PQ_KEM_VMK_BOX_BYTES] u8;
  acct := "acct_aaaaaaaaaaaaaaaaaaaaaaaaaa";
  vid := "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
  #assert pqc_kem768_keygen(kem_seed[..], pub[..], dk[..]);
  #assert wb_pq_kem_slot_seal_det(pub[..], 1, acct, vid, vmk[..], rnd88[..], box[..]);
  #assert wb_pq_kem_slot_open_seed(kem_seed[..], 1, acct, vid, box[..], vmk_rt[..]);

  print("m/360'/0'/0'/0'/0': %\n", addr0);
  print("m/360'/0'/0'/0'/1': %\n", addr1);
  print("restore_match=% restored_state_tainted=%\n", addr0 == restored0, restored_st[0].tainted);
  print("v2_slots_with_nostr=% (FORBIDDEN_NOSTR=%) clean_slots=%\n", nostr_rc, WB_PQ_FORBIDDEN_NOSTR, clean_rc);
  print("mlkem768_vmk_box_bytes=% roundtrip_ok=%\n", WB_PQ_KEM_VMK_BOX_BYTES, cb_ct_equal(vmk[..], vmk_rt[..]) == CB_MAX64);
}
```

```shell
vendor/coax/coax/bin/coax run protocols/bitcoin/examples/pq-one-seed.coax
```
```text
m/360'/0'/0'/0'/0': bc1zryc255e7ckw7tx25mzkz8nvedx9yfln3rynudsxp8gdma5asa26qhjxnll
m/360'/0'/0'/0'/1': bc1zk8ceuajascg0e36c5hm02ftw7r4e8wlufl0r4qs9r04sjejnn53snv2j56
restore_match=true restored_state_tainted=true
v2_slots_with_nostr=20 (FORBIDDEN_NOSTR=20) clean_slots=0
mlkem768_vmk_box_bytes=1203 roundtrip_ok=true
```
