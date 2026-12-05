# 127. Pay-to-Merkle-Root (BIP-360) and post-quantum tapscript

Taproot (`OP_1 <32-byte Q>`, [chapter 41](ch041-the-key-tweak-and-the-key-path.md) and
[chapter 42](ch042-script-trees-tapleaves-and-tapbranches.md)) hides script
branches inside a tweaked x-only `secp256k1` output key `Q = P + H_TapTweak(P || m)·G`.
Against a quantum adversary that output key is a liability: `Q` sits in plain
sight in the UTXO set before the coin is ever spent, so Shor's algorithm can
recover the discrete logarithm `q` of `Q` offline and sweep the coin through the
key path regardless of how strong the script leaves were.

**BIP-360 Pay-to-Merkle-Root (`P2MR`, SegWit version 2)** removes the internal
`secp256k1` key altogether. Its 34-byte `scriptPubKey` places the 32-byte
`TapBranch` Merkle root directly on-chain behind `OP_2` (`0x52`), encoded with
BIP-350 Bech32m ([chapter 28](ch028-bech32m.md)) as `bc1z...` on
mainnet (`tb1z...` on testnet/signet, `bcrt1z...` on regtest). Spending a `P2MR`
coin reveals a leaf script and a `1 + 32·m`-byte control block (`0 <= m <= 128`,
no 32-byte internal pubkey, parity bit cleared). Paired with post-quantum
tapscript leaf version `0xc2` (`PQ_LEAF_TAPSCRIPT`), `P2MR` verifies hash-based
(`SHRINCS`, `SLH-DSA-SHA2-128s`) and lattice (`ML-DSA-44`) signatures with zero
elliptic-curve operations.

## Where the code is

| File | Procedure | What it does |
| --- | --- | --- |
| [p2mr.coax](../../../vendor/coax/coax/lib/bitcoin/p2mr.coax) | `p2mr_script_vartime`, `p2mr_address_encode_vartime`, `p2mr_address_decode_vartime` | Builds `OP_2 0x20 <32B>` and encodes/decodes `bc1z` / `tb1z` / `bcrt1z` addresses |
| | `p2mr_leaf_hash_vartime`, `p2mr_tree_vartime`, `p2mr_control_block_vartime`, `p2mr_commitment_vartime` | ECC-free `TapLeaf` / sorted `TapBranch` tree builder and `1 + 32·m` control-block verifier |
| [pq_sighash.coax](../../../vendor/coax/coax/lib/bitcoin/pq_sighash.coax) | `pq_tapscript_sighash_vartime` | Streaming BIP-342 `TapSighash` (`epoch = 0`, `ext_flag = 1`, `leaf_version = 0xc2`) without 4 KB transaction caps |
| [pq_tapscript.coax](../../../vendor/coax/coax/lib/bitcoin/pq_tapscript.coax) | `pq_verify_tapscript_with_cb_vartime` | `0xc2` tapscript interpreter (`OP_CHECKSIGPQ` `0xbb`, `OP_CHECKSIGPQVERIFY` `0xbc`, `OP_CHECKSIGPQADD` `0xbd`, `1,313`-byte script pushes, `17,089`-byte witness items) |
| [pq_script.coax](../../../vendor/coax/coax/lib/bitcoin/pq_script.coax) | `pq_sign_shrincs`, `pq_sign_slh128s`, `pq_sign_mldsa44`, `pq_verify_p2mr_spend_vartime` | Domain-tagged PQ signing and `P2MR` consensus spend verification under `"BIP360-PQ-Tapscript-v1"` |
| [post-quantum-p2mr.coax](../../../protocols/bitcoin/examples/post-quantum-p2mr.coax) | `run_p2mr_spend` | Chapter example spending a hash+lattice (`SHRINCS` + `ML-DSA-44`) `bc1z` output and refusing a 1-item key-path witness |

## Tagged keys, `0xc2` opcodes, and soft-fork isolation

All 21 standard Bitcoin Core script flags (`bits 0..20`) keep their exact
behavior ([chapter 36](ch036-the-script-interpreter.md) and
[chapter 44](ch044-tapscript.md)). BIP-360 and `0xc2` rules activate strictly
under `SCRIPT_VERIFY_P2MR` (`1 << 21`) and `SCRIPT_VERIFY_PQ_TAPSCRIPT`
(`1 << 22`):

```text
Tagged Public Keys:
  0x01 || pk32   (33 B)    SHRINCS dual-mode (659 B stateful / 4321 B stateless)
  0x02 || pk32   (33 B)    NIST FIPS 205 SLH-DSA-SHA2-128s (7856 B)
  0x03 || pk1312 (1313 B)  NIST FIPS 204 ML-DSA-44 (2420 B)
  > 0x03                   Upgradable pubkey type (DISCOURAGE_UPGRADABLE_PUBKEYTYPE)
```

Because `P2MR` has no internal key, any witness stack with fewer than two
non-annex items (`<leaf_script, control_block>`) fails immediately with
`PQS_ERR_WITNESS_PROGRAM_MISMATCH` (`40`). Inside a `0xc2` leaf, `OP_PUSHDATA2`
admits up to `PQ_MAX_SCRIPT_ELEMENT = 1,313` bytes so a vault can demand **both**
an `ML-DSA-44` lattice signature and a `SHRINCS` hash signature in one script.

## Hash-plus-lattice `bc1z` spend and checked transcript

<!-- source: protocols/bitcoin/examples/post-quantum-p2mr.coax p2mr_hybrid_leaf -->
```jai
build_hash_plus_lattice_leaf :: (mldsa_pk1313: [] u8, shrincs_pk33: [] u8, out: [] u8) -> int {
  // <1313-byte ML-DSA-44 key> OP_CHECKSIGPQVERIFY <33-byte SHRINCS key> OP_CHECKSIGPQ
  out[0] = 0x4d; // OP_PUSHDATA2
  out[1] = cast,trunc(u8) PQ_MLDSA44_PK_LEN;
  out[2] = cast,trunc(u8) (PQ_MLDSA44_PK_LEN >> 8);
  for i: 0..<PQ_MLDSA44_PK_LEN { out[3 + i] = mldsa_pk1313[i]; }
  at := 3 + PQ_MLDSA44_PK_LEN;
  out[at] = OP_CHECKSIGPQVERIFY;
  out[at + 1] = 33;
  for i: 0..<33 { out[at + 2 + i] = shrincs_pk33[i]; }
  out[at + 35] = OP_CHECKSIGPQ;
  return at + 36;
}

run_p2mr_spend :: () {
  slh_ws: [1] SlhDsaWork;
  ml_ws: [1] MlDsaWork;
  pw: [1] PqScriptWork;

  // Fast mini SLH fallback parameter for keygen; stateful path signs a real 659 B XMSS witness.
  ps_mini := SlhParams.{
    ok = true, is_shake = false, n = 16, h = 2, d = 2, hp = 1, a = 2, k = 2,
    wots_len = 35, m = 3, md_bytes = 1, tree_bytes = 1, leaf_bytes = 1,
    pk_bytes = 32, sk_bytes = 64, sig_bytes = 1264
  };
  s48: [48] u8; ml_seed: [32] u8;
  for i: 0..<48 { s48[i] = cast,trunc(u8) (i * 5 + 9); }
  for i: 0..<32 { ml_seed[i] = cast,trunc(u8) (i * 11 + 3); }

  sh_pk33: [33] u8; sh_sk80: [80] u8; sh_st: [1] ShrincsState;
  sh_pk33[0] = PQ_KEY_SHRINCS;
  #assert shrincs_keygen_p(ps_mini, slh_ws[..], s48[..], sh_pk33[1..<33], sh_sk80[..]);
  #assert shrincs_state_init_fresh(sh_st[..]);

  ml_pk1313: [1313] u8; ml_sk2560: [2560] u8;
  ml_pk1313[0] = PQ_KEY_MLDSA_44;
  #assert mldsa44_keygen(ml_ws[..], ml_seed[..], ml_pk1313[1..<1313], ml_sk2560[..]);

  leaf_buf: [1400] u8;
  leaf_n := build_hash_plus_lattice_leaf(ml_pk1313[..], sh_pk33[..], leaf_buf[..]);
  leaf := leaf_buf[0..<leaf_n];

  leaves: [1][32] u8;
  depths := [1] int.[0];
  tree: [1] P2mrTree;
  #assert p2mr_leaf_hash_vartime(PQ_LEAF_TAPSCRIPT, leaf, leaves[0][..]) == P2MR_OK;
  #assert p2mr_tree_vartime(depths[..], leaves[..], tree[..]) == P2MR_OK;

  spk: [34] u8; addr_buf: [90] u8; cb: [1] u8;
  #assert p2mr_script_vartime(tree[0].root[..], spk[..]) == 34;
  addr_n := p2mr_address_encode_vartime(SW_MAINNET, tree[0].root[..], addr_buf[..]);
  #assert p2mr_control_block_vartime(tree[..], 0, PQ_LEAF_TAPSCRIPT, cb[..]) == 1;

  // Build unsigned 1-in, 2-out spend and compute streaming BIP-342 TapSighash.
  empty := s48[0..<0];
  dummy_wit := [2] u8.[1, 0];
  utx: [256] u8; uins: [2] TxIn; uouts: [2] TxOut; uitems: [4] TxItem;
  un := pq_build_1in_tx(dummy_wit[..], 90000, spk[..], 9500, spk[..], 0xffffffff, utx[..]);
  ut := tx_read_vartime(utx[0..<un], true, uins[..], uouts[..], uitems[..]);
  spent := [1] PqSpentCoin.[PqSpentCoin.{ amount = 100000, spk = spk[..] }];
  usc := PqSpendCtx.{ tx_bytes = utx[0..<un], t = ut, ins = uins[..], outs = uouts[..], items = uitems[..], index = 0, spent = spent[..] };

  sighash: [32] u8;
  #assert pq_tapscript_sighash_vartime(usc, PQ_LEAF_TAPSCRIPT, leaf, empty, PQS_NO_CODESEP, PQS_HT_DEFAULT, sighash[..]);

  sig_sh: [659] u8; sig_ml: [2420] u8;
  #assert pq_sign_shrincs(slh_ws[..], sh_st[..], sh_sk80[..], sighash[..], PQS_HT_DEFAULT, sig_sh[..]) == 659;
  #assert pq_sign_mldsa44(ml_ws[..], ml_sk2560[..], sighash[..], PQS_HT_DEFAULT, sig_ml[..]) == 2420;

  // Stack bottom-to-top: [sig_shrincs, sig_mldsa44] so OP_CHECKSIGPQVERIFY pops ML-DSA-44 first.
  stk := [2] [] u8.[sig_sh[..], sig_ml[..]];
  wit: [5000] u8; tx: [5400] u8; ins: [2] TxIn; outs: [2] TxOut; items: [8] TxItem;
  wn := p2mr_witness_vartime(stk[..], leaf, cb[..], empty, wit[..]);
  tn := pq_build_1in_tx(wit[0..<wn], 90000, spk[..], 9500, spk[..], 0xffffffff, tx[..]);
  t := tx_read_vartime(tx[0..<tn], true, ins[..], outs[..], items[..]);
  sc := PqSpendCtx.{ tx_bytes = tx[0..<tn], t = t, ins = ins[..], outs = outs[..], items = items[..], index = 0, spent = spent[..] };

  flags := PQS_VERIFY_MINIMALDATA | SCRIPT_VERIFY_P2MR | SCRIPT_VERIFY_PQ_TAPSCRIPT;
  err_ok := pq_verify_p2mr_spend_vartime(sc, flags, pw[..], slh_ws[..], ml_ws[..]);

  // Refusal 1: P2MR has no key path (1-item Schnorr-style witness fails).
  kp_wit := [3] u8.[1, 1, 0xaa];
  ktx: [256] u8; kins: [2] TxIn; kouts: [2] TxOut; kitems: [4] TxItem;
  kn := pq_build_1in_tx(kp_wit[..], 90000, spk[..], 9500, spk[..], 0xffffffff, ktx[..]);
  kt := tx_read_vartime(ktx[0..<kn], true, kins[..], kouts[..], kitems[..]);
  ksc := PqSpendCtx.{ tx_bytes = ktx[0..<kn], t = kt, ins = kins[..], outs = kouts[..], items = kitems[..], index = 0, spent = spent[..] };
  err_kp := pq_verify_p2mr_spend_vartime(ksc, flags, pw[..], slh_ws[..], ml_ws[..]);

  print("p2mr_address=% spk_op=0x52 len=%\n", cast(string) addr_buf[0..<addr_n], spk.count);
  print("hybrid_leaf_bytes=% control_bytes=% witness_bytes=% tx_bytes=%\n", leaf_n, cb.count, wn, tn);
  print("verify_hybrid_p2mr=% (PQS_ERR_OK=0)\n", err_ok);
  print("refuse_keypath_witness=% (WITNESS_PROGRAM_MISMATCH=%)\n", err_kp, PQS_ERR_WITNESS_PROGRAM_MISMATCH);
}
```

```shell
vendor/coax/coax/bin/coax run protocols/bitcoin/examples/post-quantum-p2mr.coax
```
```text
p2mr_address=bc1zat3rht3chey6pxpdj34lat6njn4r4cnmxnqjj93dkwc88kl3pqsqfpp2rd spk_op=0x52 len=34
hybrid_leaf_bytes=1352 control_bytes=1 witness_bytes=4443 tx_bytes=4582
verify_hybrid_p2mr=0 (PQS_ERR_OK=0)
refuse_keypath_witness=40 (WITNESS_PROGRAM_MISMATCH=40)
```
