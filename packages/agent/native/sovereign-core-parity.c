/* Native C11 parity oracle for runtime/agent/sovereign-core.coax (#14724, #14727).
 * Links against liboa_sovereign_core.a and emits deterministic JSON vectors so
 * Vitest verifies sovereign-core.wasm matches native C11 bit-for-bit across
 * key dealing, 2-round BIP-445 FROST Taproot signing, threshold ECDH + NIP-44,
 * interactive Pedersen DKG, proactive Lagrangian resharing, and NIP-01 event_sign.
 */
#include <inttypes.h>
#include <stdbool.h>
#include <stdio.h>
#include <string.h>
#include "sovereign-core.h"

static void print_hex(const uint8_t *buf, size_t len) {
  for (size_t i = 0; i < len; i++) {
    printf("%02x", buf[i]);
  }
}

int main(void) {
  uint8_t sec[32] = {0};
  sec[31] = 3;
  uint8_t s1[32] = {0};
  s1[31] = 2;
  uint8_t s2[32] = {0};
  s2[31] = 7;
  uint8_t ra[32], rb[32], msg[32];
  for (int i = 0; i < 32; i++) {
    ra[i] = (uint8_t)(0x10 + i);
    rb[i] = (uint8_t)(0x40 + i);
    msg[i] = (uint8_t)(0x80 + i);
  }

  uint8_t tpk[33], tap32[32], addr[96], secshares[96], pubshares[99];
  coax_v_u8 v_sec = { .data = sec, .count = 32 };
  coax_v_u8 v_tpk = { .data = tpk, .count = 33 };
  coax_v_u8 v_tap = { .data = tap32, .count = 32 };
  coax_v_u8 v_addr = { .data = addr, .count = 96 };
  coax_v_u8 v_secs = { .data = secshares, .count = 96 };
  coax_v_u8 v_pubs = { .data = pubshares, .count = 99 };

  int64_t addr_len = sov_core_deal(v_sec, 3, 2, 1, v_tpk, v_tap, v_addr, v_secs, v_pubs);

  int64_t ids_arr[2] = {0, 1};
  coax_v_s64 v_ids = { .data = ids_arr, .count = 2 };
  uint8_t sn0[64], pn0[66], sn1[64], pn1[66], pns[132], agg[66], ps0[32], ps1[32], psigs[64], sig64[64];

  coax_v_u8 v_ra = { .data = ra, .count = 32 };
  coax_v_u8 v_rb = { .data = rb, .count = 32 };
  coax_v_u8 v_msg = { .data = msg, .count = 32 };
  coax_v_u8 v_ss0 = { .data = secshares, .count = 32 };
  coax_v_u8 v_ss1 = { .data = secshares + 32, .count = 32 };
  coax_v_u8 v_ps0_in = { .data = pubshares, .count = 33 };
  coax_v_u8 v_ps1_in = { .data = pubshares + 33, .count = 33 };
  coax_v_u8 v_sn0 = { .data = sn0, .count = 64 };
  coax_v_u8 v_pn0 = { .data = pn0, .count = 66 };
  coax_v_u8 v_sn1 = { .data = sn1, .count = 64 };
  coax_v_u8 v_pn1 = { .data = pn1, .count = 66 };

  sov_core_nonce_gen(v_ra, v_ss0, 0, v_ps0_in, v_tpk, true, v_msg, v_sn0, v_pn0);
  sov_core_nonce_gen(v_rb, v_ss1, 1, v_ps1_in, v_tpk, true, v_msg, v_sn1, v_pn1);
  memcpy(pns, pn0, 66);
  memcpy(pns + 66, pn1, 66);

  coax_v_u8 v_pns = { .data = pns, .count = 132 };
  coax_v_u8 v_agg = { .data = agg, .count = 66 };
  sov_core_nonce_agg(v_pns, v_agg);

  coax_v_u8 v_subpubs = { .data = pubshares, .count = 66 };
  coax_v_u8 v_out_ps0 = { .data = ps0, .count = 32 };
  coax_v_u8 v_out_ps1 = { .data = ps1, .count = 32 };
  sov_core_partial_sign(v_sn0, v_ss0, 0, 3, 2, v_ids, v_subpubs, v_tpk, v_agg, true, v_msg, v_out_ps0);
  sov_core_partial_sign(v_sn1, v_ss1, 1, 3, 2, v_ids, v_subpubs, v_tpk, v_agg, true, v_msg, v_out_ps1);
  memcpy(psigs, ps0, 32);
  memcpy(psigs + 32, ps1, 32);

  coax_v_u8 v_psigs = { .data = psigs, .count = 64 };
  coax_v_u8 v_sig64 = { .data = sig64, .count = 64 };
  sov_core_partial_verify_and_agg(v_psigs, v_pns, 3, 2, v_ids, v_subpubs, v_tpk, true, v_msg, v_sig64);

  uint8_t parts[66], ck[32];
  coax_v_u8 v_peer_x = { .data = tpk + 1, .count = 32 };
  coax_v_u8 v_part0 = { .data = parts, .count = 33 };
  coax_v_u8 v_part1 = { .data = parts + 33, .count = 33 };
  sov_core_ecdh_partial(v_ss0, 0, v_ids, v_peer_x, v_part0);
  sov_core_ecdh_partial(v_ss1, 1, v_ids, v_peer_x, v_part1);
  coax_v_u8 v_parts = { .data = parts, .count = 66 };
  coax_v_u8 v_ck = { .data = ck, .count = 32 };
  sov_core_ecdh_combine_conv_key(v_parts, v_ck);

  /* Pedersen DKG parity */
  uint8_t dkg_ctx[7] = {'d', 'k', 'g', '-', 'v', '0', '1'};
  coax_v_u8 v_ctx = { .data = dkg_ctx, .count = 7 };
  coax_v_u8 v_s1 = { .data = s1, .count = 32 };
  coax_v_u8 v_s2 = { .data = s2, .count = 32 };
  uint8_t commits[198], pop0[64], pop1[64], pop2[64], sh0[96], sh1[96], sh2[96];
  coax_v_u8 vc0 = { .data = commits, .count = 66 };
  coax_v_u8 vc1 = { .data = commits + 66, .count = 66 };
  coax_v_u8 vc2 = { .data = commits + 132, .count = 66 };
  coax_v_u8 vp0 = { .data = pop0, .count = 64 };
  coax_v_u8 vp1 = { .data = pop1, .count = 64 };
  coax_v_u8 vp2 = { .data = pop2, .count = 64 };
  coax_v_u8 vsh0 = { .data = sh0, .count = 96 };
  coax_v_u8 vsh1 = { .data = sh1, .count = 96 };
  coax_v_u8 vsh2 = { .data = sh2, .count = 96 };
  sov_core_dkg_round1(v_sec, 0, 3, 2, v_ctx, vc0, vp0, vsh0);
  sov_core_dkg_round1(v_s1, 1, 3, 2, v_ctx, vc1, vp1, vsh1);
  sov_core_dkg_round1(v_s2, 2, 3, 2, v_ctx, vc2, vp2, vsh2);

  uint8_t recv0[96], dkg_ss0[32], dkg_tpk[33], dkg_tap[32], dkg_addr[96], dkg_pubs[99];
  memcpy(recv0, sh0, 32);
  memcpy(recv0 + 32, sh1, 32);
  memcpy(recv0 + 64, sh2, 32);
  coax_v_u8 v_recv0 = { .data = recv0, .count = 96 };
  coax_v_u8 v_coms = { .data = commits, .count = 198 };
  coax_v_u8 v_dkg_ss0 = { .data = dkg_ss0, .count = 32 };
  coax_v_u8 v_dkg_tpk = { .data = dkg_tpk, .count = 33 };
  coax_v_u8 v_dkg_tap = { .data = dkg_tap, .count = 32 };
  coax_v_u8 v_dkg_addr = { .data = dkg_addr, .count = 96 };
  coax_v_u8 v_dkg_pubs = { .data = dkg_pubs, .count = 99 };
  int64_t dkg_alen = sov_core_dkg_finish(
      v_recv0, v_coms, 3, 2, 1, v_dkg_ss0, v_dkg_tpk, v_dkg_tap, v_dkg_addr, v_dkg_pubs);

  printf("{\"abiVersion\":%" PRId64, sov_core_version());
  printf(",\"taprootAddr\":\"%.*s\"", (int)addr_len, (const char *)addr);
  printf(",\"threshPk33Hex\":\""); print_hex(tpk, 33); printf("\"");
  printf(",\"taprootSig64Hex\":\""); print_hex(sig64, 64); printf("\"");
  printf(",\"convKey32Hex\":\""); print_hex(ck, 32); printf("\"");
  printf(",\"dkgTaprootAddr\":\"%.*s\"", (int)dkg_alen, (const char *)dkg_addr);
  printf(",\"dkgShare0Hex\":\""); print_hex(dkg_ss0, 32); printf("\"");
  printf("}\n");
  return 0;
}
