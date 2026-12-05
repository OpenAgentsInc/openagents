# 128. Block weight, witness discounts and throughput

Replacing 64-byte Schnorr witnesses with post-quantum signatures shifts Bitcoin's
dominant bottleneck from elliptic-curve scalar multiplications to witness byte
count and `SHA-256` compression rounds. Under BIP-141 ([chapter 40](ch040-weight-vsize-and-fees.md)),
every non-witness byte costs `4` weight units (`WU`) and every witness byte costs
`1 WU` (`witness_scale = 4`, `4,000,000 WU` per block). When a single stateless
hash signature weighs `4,321` to `7,856` bytes, block capacity and validation
cpu-time per byte must be accounted together.

This chapter models 1-input, 2-output `P2MR` transaction weights, block
milli-transactions-per-second (`mTPS` over a 600-second block interval), and
`0xc2` validation-weight sigop budgets ([chapter 53](ch053-sigops-weight-and-block-limits.md))
in `#authority` Coax ([pq_policy.coax](../../../vendor/coax/coax/lib/bitcoin/pq_policy.coax)),
alongside empirical native C11 `-O3` and Apple M5 Max Metal 4 batch verification
measurements.

## Where the code is

| File | Procedure | What it does |
| --- | --- | --- |
| [pq_policy.coax](../../../vendor/coax/coax/lib/bitcoin/pq_policy.coax) | `pq_spend_weight_vartime` | Computes transaction weight `4 · non_witness + ceil(witness / (scale / 4))` for `scale` in `{4, 8, 16}` |
| | `pq_block_mtps_vartime` | Computes `floor(4_000_000 / wu) * 1000 / 600` (`mTPS`) in a full block |
| [pq-sha256-kernels.coax](../../../vendor/psionic/psionic/lib/device/pq-sha256-kernels.coax) | `pqs_batch_wots_verify`, `pqs_batch_wots_pk_compress` | Data-parallel Metal 4 and CUDA `u32` `SHA-256` WOTS+ kernels for `ConnectBlock` |
| [pq-throughput.coax](../../../protocols/bitcoin/examples/pq-throughput.coax) | `run_throughput_model` | Chapter example computing exact witness sizes, weights, `mTPS`, and sigop budgets |

## Empirical verification cost and why dual-mode SHRINCS matters

Measured natively in `vendor/coax/coax/tests/bitcoin/pq_bitcoin.sh` (`clang -O3`)
and `vendor/psionic/psionic/tests/check_pq_hash_device.sh` (Metal 4 on Apple M5 Max):

| Scheme | Public key | Signature | CPU verify (`-O3`) | Metal 4 batch (`64` sigs) | 1-in/2-out `WU` (`s=4`) | Max TPS (`s=4`) | Max TPS (`s=16`) |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| `BIP-340 Schnorr` (`bc1p`) | `32` B | `64` B | `18.21` µs | — | `606` WU | `11.00` TPS | — |
| `SHRINCS` stateful (`0x01`) | `33` B | `659` B | `45.73` µs | `11.8` µs/sig (`0.28` ms kernel) | `1,241` WU | `5.37` TPS | `9.31` TPS |
| `ML-DSA-44` (`FIPS 204`) | `1,313` B | `2,420` B | `94.48` µs | — | `4,286` WU | `1.56` TPS | `4.51` TPS |
| `SHRINCS` stateless (`0x02`) | `33` B | `4,321` B | `202.41` µs | — | `4,903` WU | `1.36` TPS | `4.09` TPS |
| `SLH-DSA-SHA2-128s` (`FIPS 205`) | `33` B | `7,856` B | `444.25` µs | — | `8,438` WU | `0.79` TPS | `2.65` TPS |

Two quantitative conclusions stand out:

1. **Routine `SHRINCS` spends preserve half of Taproot's throughput with zero new
   discount:** At today's `witness_scale = 4`, a single-leaf stateful `SHRINCS`
   `P2MR` spend (`135` B non-witness, `701` B witness: `1` item count + `3 + 659`
   sig + `1 + 35` script + `1 + 1` control block) weighs `1,241 WU` (`5.37` TPS)
   and verifies in `45.73` µs on one CPU core or `11.8` µs per witness in GPU
   `ConnectBlock` batches — reserving the `4,321`-byte stateless fallback strictly
   for post-restore recovery.
2. **Validation weight scales naturally with witness bytes:** Deducting
   `PQ_WEIGHT_PER_SIGOP = 300` from `witness_bytes + 50` permits `2` sigops on a
   `701`-byte stateful witness and `26` sigops on a `7,898`-byte `SLH-DSA-128s`
   witness without letting empty-witness scripts spin the verifier.

## Weight and throughput model

<!-- source: protocols/bitcoin/examples/pq-throughput.coax pq_throughput_table -->
```jai
print_scheme_row :: (name: string, pk_bytes: int, sig_bytes: int) {
  // 1-in, 2-out P2MR spend: 135 B non-witness; witness = count(1) + sig + script(<pk> OP_CHECKSIGPQ) + ctrl(0xc2)
  non_wit := 135;
  script_bytes := (ifx pk_bytes <= 75 then 1 else 3) + pk_bytes + 1;
  sig_varint := ifx sig_bytes < 253 then 1 else 3;
  scr_varint := ifx script_bytes < 253 then 1 else 3;
  wit_bytes := 1 + sig_varint + sig_bytes + scr_varint + script_bytes + 2;

  wu4 := pq_spend_weight_vartime(non_wit, wit_bytes, 4);
  wu8 := pq_spend_weight_vartime(non_wit, wit_bytes, 8);
  wu16 := pq_spend_weight_vartime(non_wit, wit_bytes, 16);

  mtps4 := pq_block_mtps_vartime(wu4);
  mtps16 := pq_block_mtps_vartime(wu16);
  val_budget := wit_bytes + 50;

  print("%: wit=%B wu(s=4)=% wu(s=8)=% wu(s=16)=% mtps(s=4)=% mtps(s=16)=% sigop_budget=%\n",
        name, wit_bytes, wu4, wu8, wu16, mtps4, mtps16, val_budget / PQ_WEIGHT_PER_SIGOP);
}

run_throughput_model :: () {
  // Classical BIP-340 Taproot key-path baseline: 135 B non-witness, 66 B witness
  tr_wu := pq_spend_weight_vartime(135, 66, 4);
  print("bip340_keypath: wit=66B wu(s=4)=% mtps(s=4)=%\n", tr_wu, pq_block_mtps_vartime(tr_wu));
  print_scheme_row("shrincs_stateful", PQ_SHRINCS_PK_LEN, PQ_SHRINCS_SF_SIG_RAW);
  print_scheme_row("mldsa44_fips204", PQ_MLDSA44_PK_LEN, PQ_MLDSA44_SIG_RAW);
  print_scheme_row("shrincs_stateless", PQ_SHRINCS_PK_LEN, PQ_SHRINCS_SL_SIG_RAW);
  print_scheme_row("slh_dsa_sha2_128s", PQ_SLH128S_PK_LEN, PQ_SLH128S_SIG_RAW);
}
```

```shell
vendor/coax/coax/bin/coax run protocols/bitcoin/examples/pq-throughput.coax
```
```text
bip340_keypath: wit=66B wu(s=4)=606 mtps(s=4)=11000
shrincs_stateful: wit=701B wu(s=4)=1241 wu(s=8)=891 wu(s=16)=716 mtps(s=4)=5371 mtps(s=16)=9310 sigop_budget=2
mldsa44_fips204: wit=3746B wu(s=4)=4286 wu(s=8)=2413 wu(s=16)=1477 mtps(s=4)=1555 mtps(s=16)=4513 sigop_budget=12
shrincs_stateless: wit=4363B wu(s=4)=4903 wu(s=8)=2722 wu(s=16)=1631 mtps(s=4)=1358 mtps(s=16)=4086 sigop_budget=14
slh_dsa_sha2_128s: wit=7898B wu(s=4)=8438 wu(s=8)=4489 wu(s=16)=2515 mtps(s=4)=790 mtps(s=16)=2650 sigop_budget=26
```
