# 130. Commit-reveal migration and post-quantum agent treasuries

Migrating legacy `secp256k1` outputs and autonomous agent treasuries
([chapter 122](ch122-agent-treasuries.md)) into a post-quantum chain introduces
two distinct attack surfaces:

1. **Mempool key-recovery sniping during legacy sweeps:** Even when an unspent
   `P2PKH` or `P2WPKH` output keeps its public key hidden behind `HASH160` at
   rest ([chapter 29](ch029-addresses.md)), broadcasting the sweep
   transaction reveals the raw `secp256k1` public key in the mempool. A fast
   quantum adversary watching unconfirmed transactions could solve the key before
   the sweep confirms and RBF-snipe the coin to its own address.
2. **Agent treasury migration:** Before `SCRIPT_VERIFY_P2MR` activates on mainnet,
   wallets can already lock a post-quantum `0xc2` recovery leaf inside a standard
   Taproot (`bc1p`) output ("commit now, spend later"); once `P2MR` activates and
   Taproot key-path spends sunset, treasuries move to pure `bc1z` outputs with
   zero elliptic curves.

## Where the code is

| File | Procedure | What it does |
| --- | --- | --- |
| [pq_policy.coax](../../../vendor/coax/coax/lib/bitcoin/pq_policy.coax) | `pq_migration_commit_hash_vartime`, `pq_migration_verify_reveal_vartime` | Two-phase `"BIP360.migration.v1"` outpoint-to-`P2MR` commitment and `min_confs` reveal check |
| | `pq_treasury_p2mr_vartime` | Pure `bc1z` 2-leaf Merkle treasury (`multi_pq(2, A, O, R)` + `CSV(delay) && pk_pq(R)`) |
| | `pq_treasury_refill_admit_coins_vartime` | `#authority` refill admission checking foreign inputs, payment outputs, fees, and hot-wallet ceilings |
| [pq_bridge.coax](../../../vendor/coax/coax/lib/bitcoin/pq_bridge.coax) | `pq_treasury_hybrid_tr_vartime` | Corallo-style Hybrid `P2TR` (`bc1p`) combining `MuSig2(A, O)` key path, depth-2 `0xc0` leaves, and depth-2 `0xc2` PQ leaves |
| | `pq_verify_spend_vartime` | Unified consensus/policy verifier across `P2MR`, Hybrid `P2TR` `0xc2` leaves, and classical scripts |
| [pq-migration-treasury.coax](../../../protocols/bitcoin/examples/pq-migration-treasury.coax) | `run_migration_and_treasuries` | Chapter example verifying commit-reveal maturity, pure `P2MR` 2-of-3 refills, ceiling refusal, and Hybrid `P2TR` |

## Anti-sniping commit-reveal and `#authority` treasury refills

Before revealing a legacy public key in the mempool, the owner anchors a salted
commitment `SHA256("BIP360.migration.v1" || legacy_outpoint36 || dest_p2mr_spk34 || salt32)`
from an already quantum-safe fee input and waits `min_confs` (for example `6`
blocks). Under a commit-reveal sunset rule, a legacy spend is valid only when accompanied
by a matured commitment binding its exact 36-byte outpoint to the destination
`OP_2 <32B>` `scriptPubKey` — making any attacker replacement to a different
destination consensus-invalid even if the attacker recovers the `secp256k1`
private key in zero seconds.

Once inside the `P2MR` treasury, `pq_treasury_refill_admit_vartime` enforces the
same separation of powers as chapter 122 without `secp256k1`: the agent co-signs
a `2-of-3` (`OP_CHECKSIGPQ` + `OP_CHECKSIGPQADD` + `OP_2 OP_NUMEQUAL`) spend only
when every input belongs to the treasury, every output goes to the hot wallet or
back to the treasury, `fee <= max_fee`, and `hot_balance + refill <= hot_ceiling`.

<!-- source: protocols/bitcoin/examples/pq-migration-treasury.coax pq_migration_and_treasury -->
```jai
run_migration_and_treasuries :: () {
  ps_mini := SlhParams.{
    ok = true, is_shake = false, n = 16, h = 2, d = 2, hp = 1, a = 2, k = 2,
    wots_len = 35, m = 3, md_bytes = 1, tree_bytes = 1, leaf_bytes = 1,
    pk_bytes = 32, sk_bytes = 64, sig_bytes = 1264
  };
  slh_ws: [1] SlhDsaWork; ml_ws: [1] MlDsaWork; sw: [1] ScriptWork;
  s_a: [48] u8; s_o: [48] u8; s_r: [48] u8;
  for i: 0..<48 {
    s_a[i] = cast,trunc(u8) (i * 3 + 1);
    s_o[i] = cast,trunc(u8) (i * 5 + 2);
    s_r[i] = cast,trunc(u8) (i * 7 + 4);
  }
  pk_a: [33] u8; sk_a: [80] u8; st_a: [1] ShrincsState;
  pk_o: [33] u8; sk_o: [80] u8; st_o: [1] ShrincsState;
  pk_r: [33] u8; sk_r: [80] u8; st_r: [1] ShrincsState;
  pk_a[0] = PQ_KEY_SHRINCS; pk_o[0] = PQ_KEY_SHRINCS; pk_r[0] = PQ_KEY_SHRINCS;
  #assert shrincs_keygen_p(ps_mini, slh_ws[..], s_a[..], pk_a[1..<33], sk_a[..]);
  #assert shrincs_keygen_p(ps_mini, slh_ws[..], s_o[..], pk_o[1..<33], sk_o[..]);
  #assert shrincs_keygen_p(ps_mini, slh_ws[..], s_r[..], pk_r[1..<33], sk_r[..]);
  #assert shrincs_state_init_fresh(st_a[..]) && shrincs_state_init_fresh(st_o[..]) && shrincs_state_init_fresh(st_r[..]);

  // 1. Pure BIP-360 P2MR (bc1z) 2-of-3 + CSV(4320) Agent Treasury
  tr_pq: [1] PqTreasuryP2mr;
  #assert pq_treasury_p2mr_vartime(pk_a[..], pk_o[..], pk_r[..], 4320, tr_pq[..]) == PQW_OK;
  z_buf: [90] u8;
  zn := p2mr_address_encode_vartime(SW_MAINNET, tr_pq[0].tree[0].root[..], z_buf[..]);

  // 2. Two-phase Commit-Reveal migration from an exposed legacy UTXO into the P2MR treasury
  outpoint36: [36] u8; salt32: [32] u8; commit32: [32] u8;
  for i: 0..<32 { outpoint36[i] = 0x55; salt32[i] = cast(u8) (0x90 + i); }
  #assert pq_migration_commit_hash_vartime(outpoint36[..], tr_pq[0].spk[..], salt32[..], commit32[..]);
  early_ok := pq_migration_verify_reveal_vartime(commit32[..], 5, 6, outpoint36[..], tr_pq[0].spk[..], salt32[..]);
  mature_ok := pq_migration_verify_reveal_vartime(commit32[..], 6, 6, outpoint36[..], tr_pq[0].spk[..], salt32[..]);

  // 3. Treasury -> Hot wallet refill admission & consensus verification
  hot_spk: [34] u8;
  #assert p2mr_script_vartime(pk_a[1..<33], hot_spk[..]) == 34;
  cb0: [33] u8;
  #assert p2mr_control_block_vartime(tr_pq[0].tree[..], 0, PQ_LEAF_TAPSCRIPT, cb0[..]) == 33;

  empty := s_a[0..<0]; dummy_wit := [2] u8.[1, 0];
  utx: [256] u8; uins: [2] TxIn; uouts: [2] TxOut; uitems: [4] TxItem;
  un := pq_build_1in_tx(dummy_wit[..], 25000, hot_spk[..], 74500, tr_pq[0].spk[..], 0xffffffff, utx[..]);
  ut := tx_read_vartime(utx[0..<un], true, uins[..], uouts[..], uitems[..]);
  spent := [1] ScriptSpent.[ScriptSpent.{ amount = 100000, spk = tr_pq[0].spk[..] }];
  usp := ScriptSpend.{ b = utx[0..<un], t = ut, ins = uins[..], outs = uouts[..], items = uitems[..], index = 0, amount = 100000, spk = tr_pq[0].spk[..], spent = spent[..] };

  sh0: [32] u8; sig_a: [659] u8; sig_o: [659] u8;
  leaf0 := tr_pq[0].multi[0..<tr_pq[0].multi_n];
  #assert pq_sighash_tapscript_vartime(usp, PQ_LEAF_TAPSCRIPT, leaf0, empty, PQS_NO_CODESEP, BT_DEFAULT, sh0[..]);
  #assert pq_sign_shrincs(slh_ws[..], st_a[..], sk_a[..], sh0[..], BT_DEFAULT, sig_a[..]) == 659;
  #assert pq_sign_shrincs(slh_ws[..], st_o[..], sk_o[..], sh0[..], BT_DEFAULT, sig_o[..]) == 659;

  stk0 := [3] [] u8.[empty, sig_o[..], sig_a[..]];
  wit0: [2048] u8; tx0: [2400] u8; ins0: [2] TxIn; outs0: [2] TxOut; items0: [8] TxItem;
  wn0 := p2mr_witness_vartime(stk0[..], leaf0, cb0[..], empty, wit0[..]);
  tn0 := pq_build_1in_tx(wit0[0..<wn0], 25000, hot_spk[..], 74500, tr_pq[0].spk[..], 0xffffffff, tx0[..]);

  admit_ok := pq_treasury_refill_admit_vartime(tx0[0..<tn0], spent[..], tr_pq[0].spk[..], hot_spk[..], 5000, 30000, 1000);
  admit_ceil := pq_treasury_refill_admit_vartime(tx0[0..<tn0], spent[..], tr_pq[0].spk[..], hot_spk[..], 10000, 30000, 1000);

  t0 := tx_read_vartime(tx0[0..<tn0], true, ins0[..], outs0[..], items0[..]);
  sp0 := ScriptSpend.{ b = tx0[0..<tn0], t = t0, ins = ins0[..], outs = outs0[..], items = items0[..], index = 0, amount = 100000, spk = tr_pq[0].spk[..], spent = spent[..] };
  flags := SCRIPT_VERIFY_P2SH | SCRIPT_VERIFY_WITNESS | SCRIPT_VERIFY_CLEANSTACK | SCRIPT_VERIFY_TAPROOT |
           SCRIPT_VERIFY_MINIMALDATA | SCRIPT_VERIFY_CHECKSEQUENCEVERIFY | SCRIPT_VERIFY_P2MR | SCRIPT_VERIFY_PQ_TAPSCRIPT;
  spend_err := pq_verify_spend_vartime(sp0, flags, sw[..], slh_ws[..], ml_ws[..]);

  // 4. Corallo-style Hybrid P2TR (bc1p) treasury committing both 0xc0 and 0xc2 leaves
  sk_ec_a: [32] u8; sk_ec_o: [32] u8; sk_ec_r: [32] u8;
  pk_ec_a: [33] u8; pk_ec_o: [33] u8; pk_ec_r: [33] u8;
  sk_ec_a[31] = 1; sk_ec_o[31] = 2; sk_ec_r[31] = 3;
  #assert bip32_public(sk_ec_a[..], pk_ec_a[..]) && bip32_public(sk_ec_o[..], pk_ec_o[..]) && bip32_public(sk_ec_r[..], pk_ec_r[..]);
  hyb: [1] PqTreasuryHybridTr;
  #assert pq_treasury_hybrid_tr_vartime(pk_ec_a[..], pk_ec_o[..], pk_ec_r[..], pk_a[..], pk_o[..], pk_r[..], 4320, hyb[..]) == PQW_OK;
  p_buf: [90] u8;
  pn := segwit_encode_vartime(SW_MAINNET, 1, hyb[0].output[..], p_buf[..]);

  print("p2mr_treasury=%\n", cast(string) z_buf[0..<zn]);
  print("hybrid_p2tr_treasury=%\n", cast(string) p_buf[0..<pn]);
  print("migration_reveal_5confs=% migration_reveal_6confs=%\n", early_ok, mature_ok);
  print("refill_admit_within_ceiling=% over_ceiling=% (OVER_CEILING=%)\n", admit_ok, admit_ceil, PQW_OVER_CEILING);
  print("p2mr_2of3_spend_verify=%\n", spend_err);
}
```

```shell
vendor/coax/coax/bin/coax run protocols/bitcoin/examples/pq-migration-treasury.coax
```
```text
p2mr_treasury=bc1zryjx58qkx9ujpkanw0nurlls9urvsnchc6edqakn2yw58ujjlccqvvzz8p
hybrid_p2tr_treasury=bc1punyn080fq09jmxkp4h00wjj5k0djfmym967l734hf4yqhgf88khskg0y9e
migration_reveal_5confs=false migration_reveal_6confs=true
refill_admit_within_ceiling=0 over_ceiling=-9 (OVER_CEILING=-9)
p2mr_2of3_spend_verify=0
```
