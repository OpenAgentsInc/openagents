/* Zero-allocation wasm32 trampoline face for runtime/agent/sovereign-core.coax
 * (#14724, #14725, #14726, #14727).
 */
#include <stdbool.h>
#include <stdint.h>
#include "sovereign-core.h"

#ifdef __wasm__
#define OA_EXPORT(name) __attribute__((export_name(name)))
#else
#define OA_EXPORT(name)
#endif

#define OA_SOV_SCRATCH_CAP 262144
#define OA_SOV_IDS_CAP     16
#define OA_SOV_OUT_S64_CAP 8

static uint8_t g_scratch[OA_SOV_SCRATCH_CAP];
static int64_t g_ids[OA_SOV_IDS_CAP];
static int64_t g_out_s64[OA_SOV_OUT_S64_CAP];

static int check_span(int32_t off, int32_t len) {
  if (off < 0 || len < 0) return 0;
  if ((int64_t)off + (int64_t)len > OA_SOV_SCRATCH_CAP) return 0;
  return 1;
}

OA_EXPORT("oa_sov_scratch_ptr")
uint32_t oa_sov_scratch_ptr(void) {
  return (uint32_t)(uintptr_t)g_scratch;
}

OA_EXPORT("oa_sov_scratch_cap")
int32_t oa_sov_scratch_cap(void) {
  return OA_SOV_SCRATCH_CAP;
}

OA_EXPORT("oa_sov_ids_ptr")
uint32_t oa_sov_ids_ptr(void) {
  return (uint32_t)(uintptr_t)g_ids;
}

OA_EXPORT("oa_sov_out_s64_ptr")
uint32_t oa_sov_out_s64_ptr(void) {
  return (uint32_t)(uintptr_t)g_out_s64;
}

OA_EXPORT("oa_sov_set_id")
void oa_sov_set_id(int32_t idx, int32_t id_val) {
  if (idx >= 0 && idx < OA_SOV_IDS_CAP) {
    g_ids[idx] = (int64_t)id_val;
  }
}

OA_EXPORT("oa_sov_version")
int32_t oa_sov_version(void) {
  return (int32_t)sov_core_version();
}

OA_EXPORT("oa_sov_deal")
int32_t oa_sov_deal(
    int32_t secret_off,
    int32_t n,
    int32_t t,
    int32_t net,
    int32_t tpk33_off,
    int32_t tap32_off,
    int32_t addr_off,
    int32_t addr_cap,
    int32_t secshares_off,
    int32_t pubshares_off) {
  if (n < 2 || n > OA_SOV_IDS_CAP) return -1;
  if (!check_span(secret_off, 32) || !check_span(tpk33_off, 33) ||
      !check_span(tap32_off, 32) || !check_span(addr_off, addr_cap) ||
      !check_span(secshares_off, 32 * n) || !check_span(pubshares_off, 33 * n)) {
    return -1;
  }
  coax_v_u8 sec = { .data = g_scratch + secret_off, .count = 32 };
  coax_v_u8 tpk = { .data = g_scratch + tpk33_off, .count = 33 };
  coax_v_u8 tap = { .data = g_scratch + tap32_off, .count = 32 };
  coax_v_u8 addr = { .data = g_scratch + addr_off, .count = addr_cap };
  coax_v_u8 secs = { .data = g_scratch + secshares_off, .count = 32 * n };
  coax_v_u8 pubs = { .data = g_scratch + pubshares_off, .count = 33 * n };
  return (int32_t)sov_core_deal(sec, n, t, net, tpk, tap, addr, secs, pubs);
}

OA_EXPORT("oa_sov_dkg_round1")
int32_t oa_sov_dkg_round1(
    int32_t seed32_off,
    int32_t index,
    int32_t n,
    int32_t t,
    int32_t ctx_off,
    int32_t ctx_len,
    int32_t commit_off,
    int32_t pop64_off,
    int32_t shares_off) {
  if (n < 2 || n > OA_SOV_IDS_CAP || t < 2 || t > n) return -1;
  if (!check_span(seed32_off, 32) || !check_span(ctx_off, ctx_len) ||
      !check_span(commit_off, 33 * t) || !check_span(pop64_off, 64) ||
      !check_span(shares_off, 32 * n)) {
    return -1;
  }
  coax_v_u8 seed = { .data = g_scratch + seed32_off, .count = 32 };
  coax_v_u8 ctx = { .data = g_scratch + ctx_off, .count = ctx_len };
  coax_v_u8 com = { .data = g_scratch + commit_off, .count = 33 * t };
  coax_v_u8 pop = { .data = g_scratch + pop64_off, .count = 64 };
  coax_v_u8 sh = { .data = g_scratch + shares_off, .count = 32 * n };
  return (int32_t)sov_core_dkg_round1(seed, index, n, t, ctx, com, pop, sh);
}

OA_EXPORT("oa_sov_dkg_check")
int32_t oa_sov_dkg_check(
    int32_t commit_off,
    int32_t t,
    int32_t pop64_off,
    int32_t ctx_off,
    int32_t ctx_len,
    int32_t sender_index,
    int32_t share32_off,
    int32_t receiver_index) {
  if (t < 2 || t > OA_SOV_IDS_CAP) return -1;
  if (!check_span(commit_off, 33 * t) || !check_span(pop64_off, 64) ||
      !check_span(ctx_off, ctx_len) || !check_span(share32_off, 32)) {
    return -1;
  }
  coax_v_u8 com = { .data = g_scratch + commit_off, .count = 33 * t };
  coax_v_u8 pop = { .data = g_scratch + pop64_off, .count = 64 };
  coax_v_u8 ctx = { .data = g_scratch + ctx_off, .count = ctx_len };
  coax_v_u8 sh = { .data = g_scratch + share32_off, .count = 32 };
  return (int32_t)sov_core_dkg_check(com, pop, ctx, sender_index, sh, receiver_index);
}

OA_EXPORT("oa_sov_dkg_finish")
int32_t oa_sov_dkg_finish(
    int32_t recv_shares_off,
    int32_t all_commits_off,
    int32_t n,
    int32_t t,
    int32_t net,
    int32_t secshare32_off,
    int32_t tpk33_off,
    int32_t tap32_off,
    int32_t addr_off,
    int32_t addr_cap,
    int32_t pubshares_off) {
  if (n < 2 || n > OA_SOV_IDS_CAP || t < 2 || t > n) return -1;
  if (!check_span(recv_shares_off, 32 * n) ||
      !check_span(all_commits_off, 33 * t * n) ||
      !check_span(secshare32_off, 32) || !check_span(tpk33_off, 33) ||
      !check_span(tap32_off, 32) || !check_span(addr_off, addr_cap) ||
      !check_span(pubshares_off, 33 * n)) {
    return -1;
  }
  coax_v_u8 rcv = { .data = g_scratch + recv_shares_off, .count = 32 * n };
  coax_v_u8 coms = { .data = g_scratch + all_commits_off, .count = 33 * t * n };
  coax_v_u8 ss = { .data = g_scratch + secshare32_off, .count = 32 };
  coax_v_u8 tpk = { .data = g_scratch + tpk33_off, .count = 33 };
  coax_v_u8 tap = { .data = g_scratch + tap32_off, .count = 32 };
  coax_v_u8 addr = { .data = g_scratch + addr_off, .count = addr_cap };
  coax_v_u8 pubs = { .data = g_scratch + pubshares_off, .count = 33 * n };
  return (int32_t)sov_core_dkg_finish(rcv, coms, n, t, net, ss, tpk, tap, addr, pubs);
}

OA_EXPORT("oa_sov_reshare_deal")
int32_t oa_sov_reshare_deal(
    int32_t old_secshare32_off,
    int32_t rand32_off,
    int32_t signer_id,
    int32_t u,
    int32_t new_n,
    int32_t new_t,
    int32_t commit_off,
    int32_t subshares_off) {
  if (u < 2 || u > OA_SOV_IDS_CAP || new_n < 2 || new_n > OA_SOV_IDS_CAP || new_t < 2 || new_t > new_n) {
    return -1;
  }
  if (!check_span(old_secshare32_off, 32) || !check_span(rand32_off, 32) ||
      !check_span(commit_off, 33 * new_t) || !check_span(subshares_off, 32 * new_n)) {
    return -1;
  }
  coax_v_u8 oss = { .data = g_scratch + old_secshare32_off, .count = 32 };
  coax_v_u8 rnd = { .data = g_scratch + rand32_off, .count = 32 };
  coax_v_s64 old_ids = { .data = g_ids, .count = u };
  coax_v_u8 com = { .data = g_scratch + commit_off, .count = 33 * new_t };
  coax_v_u8 subs = { .data = g_scratch + subshares_off, .count = 32 * new_n };
  return (int32_t)sov_core_reshare_deal(oss, rnd, signer_id, old_ids, new_n, new_t, com, subs);
}

OA_EXPORT("oa_sov_reshare_check")
int32_t oa_sov_reshare_check(
    int32_t commit_off,
    int32_t old_pubshare33_off,
    int32_t sender_old_id,
    int32_t u,
    int32_t subshare32_off,
    int32_t receiver_index,
    int32_t new_n,
    int32_t new_t) {
  if (u < 2 || u > OA_SOV_IDS_CAP || new_n < 2 || new_n > OA_SOV_IDS_CAP || new_t < 2 || new_t > new_n) {
    return -1;
  }
  if (!check_span(commit_off, 33 * new_t) || !check_span(old_pubshare33_off, 33) ||
      !check_span(subshare32_off, 32)) {
    return -1;
  }
  coax_v_u8 com = { .data = g_scratch + commit_off, .count = 33 * new_t };
  coax_v_u8 ops = { .data = g_scratch + old_pubshare33_off, .count = 33 };
  coax_v_s64 old_ids = { .data = g_ids, .count = u };
  coax_v_u8 sub = { .data = g_scratch + subshare32_off, .count = 32 };
  return (int32_t)sov_core_reshare_check(
      com, ops, sender_old_id, old_ids, sub, receiver_index, new_n, new_t);
}

OA_EXPORT("oa_sov_reshare_finish")
int32_t oa_sov_reshare_finish(
    int32_t recv_subshares_off,
    int32_t all_commits_off,
    int32_t u,
    int32_t new_n,
    int32_t new_t,
    int32_t expected_tpk33_off,
    int32_t new_secshare32_off,
    int32_t new_pubshares_off) {
  if (u < 2 || u > OA_SOV_IDS_CAP || new_n < 2 || new_n > OA_SOV_IDS_CAP || new_t < 2 || new_t > new_n) {
    return -1;
  }
  if (!check_span(recv_subshares_off, 32 * u) ||
      !check_span(all_commits_off, 33 * new_t * u) ||
      !check_span(expected_tpk33_off, 33) ||
      !check_span(new_secshare32_off, 32) ||
      !check_span(new_pubshares_off, 33 * new_n)) {
    return -1;
  }
  coax_v_u8 rcv = { .data = g_scratch + recv_subshares_off, .count = 32 * u };
  coax_v_u8 coms = { .data = g_scratch + all_commits_off, .count = 33 * new_t * u };
  coax_v_u8 tpk = { .data = g_scratch + expected_tpk33_off, .count = 33 };
  coax_v_u8 nss = { .data = g_scratch + new_secshare32_off, .count = 32 };
  coax_v_u8 npubs = { .data = g_scratch + new_pubshares_off, .count = 33 * new_n };
  return (int32_t)sov_core_reshare_finish(rcv, coms, u, new_n, new_t, tpk, nss, npubs);
}

OA_EXPORT("oa_sov_nonce_gen")
int32_t oa_sov_nonce_gen(
    int32_t rand_off,
    int32_t secshare_off,
    int32_t signer_id,
    int32_t pubshare_off,
    int32_t tpk33_off,
    int32_t taproot_tweaked,
    int32_t msg32_off,
    int32_t secnonce64_off,
    int32_t pubnonce66_off) {
  if (!check_span(rand_off, 32) || !check_span(secshare_off, 32) ||
      !check_span(pubshare_off, 33) || !check_span(tpk33_off, 33) ||
      !check_span(msg32_off, 32) || !check_span(secnonce64_off, 64) ||
      !check_span(pubnonce66_off, 66)) {
    return -1;
  }
  coax_v_u8 rnd = { .data = g_scratch + rand_off, .count = 32 };
  coax_v_u8 ss = { .data = g_scratch + secshare_off, .count = 32 };
  coax_v_u8 ps = { .data = g_scratch + pubshare_off, .count = 33 };
  coax_v_u8 tpk = { .data = g_scratch + tpk33_off, .count = 33 };
  coax_v_u8 msg = { .data = g_scratch + msg32_off, .count = 32 };
  coax_v_u8 sn = { .data = g_scratch + secnonce64_off, .count = 64 };
  coax_v_u8 pn = { .data = g_scratch + pubnonce66_off, .count = 66 };
  return (int32_t)sov_core_nonce_gen(
      rnd, ss, signer_id, ps, tpk, taproot_tweaked != 0, msg, sn, pn);
}

OA_EXPORT("oa_sov_nonce_agg")
int32_t oa_sov_nonce_agg(
    int32_t pubnonces_off,
    int32_t u,
    int32_t aggnonce66_off) {
  if (u < 1 || u > OA_SOV_IDS_CAP) return -1;
  if (!check_span(pubnonces_off, 66 * u) || !check_span(aggnonce66_off, 66)) {
    return -1;
  }
  coax_v_u8 pns = { .data = g_scratch + pubnonces_off, .count = 66 * u };
  coax_v_u8 agg = { .data = g_scratch + aggnonce66_off, .count = 66 };
  return (int32_t)sov_core_nonce_agg(pns, agg);
}

OA_EXPORT("oa_sov_partial_sign")
int32_t oa_sov_partial_sign(
    int32_t secnonce64_off,
    int32_t secshare32_off,
    int32_t signer_id,
    int32_t n,
    int32_t t,
    int32_t u,
    int32_t pubshares_off,
    int32_t tpk33_off,
    int32_t aggnonce66_off,
    int32_t taproot_tweaked,
    int32_t msg32_off,
    int32_t psig32_off) {
  if (u < 1 || u > OA_SOV_IDS_CAP) return -1;
  if (!check_span(secnonce64_off, 64) || !check_span(secshare32_off, 32) ||
      !check_span(pubshares_off, 33 * u) || !check_span(tpk33_off, 33) ||
      !check_span(aggnonce66_off, 66) || !check_span(msg32_off, 32) ||
      !check_span(psig32_off, 32)) {
    return -1;
  }
  coax_v_u8 sn = { .data = g_scratch + secnonce64_off, .count = 64 };
  coax_v_u8 ss = { .data = g_scratch + secshare32_off, .count = 32 };
  coax_v_s64 ids = { .data = g_ids, .count = u };
  coax_v_u8 pubs = { .data = g_scratch + pubshares_off, .count = 33 * u };
  coax_v_u8 tpk = { .data = g_scratch + tpk33_off, .count = 33 };
  coax_v_u8 agg = { .data = g_scratch + aggnonce66_off, .count = 66 };
  coax_v_u8 msg = { .data = g_scratch + msg32_off, .count = 32 };
  coax_v_u8 psig = { .data = g_scratch + psig32_off, .count = 32 };
  return (int32_t)sov_core_partial_sign(
      sn, ss, signer_id, n, t, ids, pubs, tpk, agg, taproot_tweaked != 0, msg, psig);
}

OA_EXPORT("oa_sov_partial_verify_and_agg")
int32_t oa_sov_partial_verify_and_agg(
    int32_t psigs_off,
    int32_t pubnonces_off,
    int32_t n,
    int32_t t,
    int32_t u,
    int32_t pubshares_off,
    int32_t tpk33_off,
    int32_t taproot_tweaked,
    int32_t msg32_off,
    int32_t sig64_off) {
  if (u < 1 || u > OA_SOV_IDS_CAP) return -1;
  if (!check_span(psigs_off, 32 * u) || !check_span(pubnonces_off, 66 * u) ||
      !check_span(pubshares_off, 33 * u) || !check_span(tpk33_off, 33) ||
      !check_span(msg32_off, 32) || !check_span(sig64_off, 64)) {
    return -1;
  }
  coax_v_u8 psigs = { .data = g_scratch + psigs_off, .count = 32 * u };
  coax_v_u8 pns = { .data = g_scratch + pubnonces_off, .count = 66 * u };
  coax_v_s64 ids = { .data = g_ids, .count = u };
  coax_v_u8 pubs = { .data = g_scratch + pubshares_off, .count = 33 * u };
  coax_v_u8 tpk = { .data = g_scratch + tpk33_off, .count = 33 };
  coax_v_u8 msg = { .data = g_scratch + msg32_off, .count = 32 };
  coax_v_u8 sig = { .data = g_scratch + sig64_off, .count = 64 };
  return (int32_t)sov_core_partial_verify_and_agg(
      psigs, pns, n, t, ids, pubs, tpk, taproot_tweaked != 0, msg, sig);
}

OA_EXPORT("oa_sov_ecdh_partial")
int32_t oa_sov_ecdh_partial(
    int32_t secshare32_off,
    int32_t signer_id,
    int32_t u,
    int32_t peer_x32_off,
    int32_t partial33_off) {
  if (u < 2 || u > OA_SOV_IDS_CAP) return -1;
  if (!check_span(secshare32_off, 32) || !check_span(peer_x32_off, 32) ||
      !check_span(partial33_off, 33)) {
    return -1;
  }
  coax_v_u8 ss = { .data = g_scratch + secshare32_off, .count = 32 };
  coax_v_s64 ids = { .data = g_ids, .count = u };
  coax_v_u8 peer = { .data = g_scratch + peer_x32_off, .count = 32 };
  coax_v_u8 out = { .data = g_scratch + partial33_off, .count = 33 };
  return (int32_t)sov_core_ecdh_partial(ss, signer_id, ids, peer, out);
}

OA_EXPORT("oa_sov_ecdh_combine_conv_key")
int32_t oa_sov_ecdh_combine_conv_key(
    int32_t partials_off,
    int32_t u,
    int32_t conv_key32_off) {
  if (u < 2 || u > OA_SOV_IDS_CAP) return -1;
  if (!check_span(partials_off, 33 * u) || !check_span(conv_key32_off, 32)) {
    return -1;
  }
  coax_v_u8 parts = { .data = g_scratch + partials_off, .count = 33 * u };
  coax_v_u8 ck = { .data = g_scratch + conv_key32_off, .count = 32 };
  return (int32_t)sov_core_ecdh_combine_conv_key(parts, ck);
}

OA_EXPORT("oa_sov_single_conv_key")
int32_t oa_sov_single_conv_key(
    int32_t secret32_off,
    int32_t peer_x32_off,
    int32_t conv_key32_off) {
  if (!check_span(secret32_off, 32) || !check_span(peer_x32_off, 32) ||
      !check_span(conv_key32_off, 32)) {
    return -1;
  }
  coax_v_u8 sec = { .data = g_scratch + secret32_off, .count = 32 };
  coax_v_u8 peer = { .data = g_scratch + peer_x32_off, .count = 32 };
  coax_v_u8 ck = { .data = g_scratch + conv_key32_off, .count = 32 };
  return (int32_t)sov_core_single_conv_key(sec, peer, ck);
}

OA_EXPORT("oa_sov_nip44_encrypt")
int32_t oa_sov_nip44_encrypt(
    int32_t conv_key32_off,
    int32_t nonce32_off,
    int32_t pt_off,
    int32_t pt_len,
    int32_t work_off,
    int32_t work_len,
    int32_t out_off,
    int32_t out_len) {
  if (!check_span(conv_key32_off, 32) || !check_span(nonce32_off, 32) ||
      !check_span(pt_off, pt_len) || !check_span(work_off, work_len) ||
      !check_span(out_off, out_len)) {
    return -1;
  }
  coax_v_u8 ck = { .data = g_scratch + conv_key32_off, .count = 32 };
  coax_v_u8 nc = { .data = g_scratch + nonce32_off, .count = 32 };
  coax_v_u8 pt = { .data = g_scratch + pt_off, .count = pt_len };
  coax_v_u8 wk = { .data = g_scratch + work_off, .count = work_len };
  coax_v_u8 out = { .data = g_scratch + out_off, .count = out_len };
  return (int32_t)sov_core_nip44_encrypt(ck, nc, pt, wk, out);
}

OA_EXPORT("oa_sov_nip44_decrypt")
int32_t oa_sov_nip44_decrypt(
    int32_t conv_key32_off,
    int32_t payload_off,
    int32_t payload_len,
    int32_t work_off,
    int32_t work_len,
    int32_t out_off,
    int32_t out_len) {
  if (!check_span(conv_key32_off, 32) || !check_span(payload_off, payload_len) ||
      !check_span(work_off, work_len) || !check_span(out_off, out_len)) {
    return -1;
  }
  coax_v_u8 ck = { .data = g_scratch + conv_key32_off, .count = 32 };
  coax_string payload = {
    .data = (const char *)(g_scratch + payload_off),
    .count = payload_len
  };
  coax_v_u8 wk = { .data = g_scratch + work_off, .count = work_len };
  coax_v_u8 out = { .data = g_scratch + out_off, .count = out_len };
  return (int32_t)sov_core_nip44_decrypt(ck, payload, wk, out);
}

OA_EXPORT("oa_sov_schnorr_sign_oneshot")
int32_t oa_sov_schnorr_sign_oneshot(
    int32_t secret32_off,
    int32_t aux32_off,
    int32_t msg32_off,
    int32_t pub32_off,
    int32_t sig64_off) {
  if (!check_span(secret32_off, 32) || !check_span(aux32_off, 32) ||
      !check_span(msg32_off, 32) || !check_span(pub32_off, 32) ||
      !check_span(sig64_off, 64)) {
    return -1;
  }
  coax_v_u8 sec = { .data = g_scratch + secret32_off, .count = 32 };
  coax_v_u8 aux = { .data = g_scratch + aux32_off, .count = 32 };
  coax_v_u8 msg = { .data = g_scratch + msg32_off, .count = 32 };
  coax_v_u8 pub = { .data = g_scratch + pub32_off, .count = 32 };
  coax_v_u8 sig = { .data = g_scratch + sig64_off, .count = 64 };
  return (int32_t)sov_core_schnorr_sign_oneshot(sec, aux, msg, pub, sig);
}

OA_EXPORT("oa_sov_nostr_event_sign")
int32_t oa_sov_nostr_event_sign(
    int32_t secret32_off,
    int32_t aux32_off,
    int64_t created_at,
    int32_t kind,
    int32_t tags_off,
    int32_t tags_len,
    int32_t content_off,
    int32_t content_len,
    int32_t scratch_off,
    int32_t scratch_len,
    int32_t out_off,
    int32_t out_len) {
  if (!check_span(secret32_off, 32) || !check_span(aux32_off, 32) ||
      !check_span(tags_off, tags_len) || !check_span(content_off, content_len) ||
      !check_span(scratch_off, scratch_len) || !check_span(out_off, out_len)) {
    return -1;
  }
  coax_v_u8 sec = { .data = g_scratch + secret32_off, .count = 32 };
  coax_v_u8 aux = { .data = g_scratch + aux32_off, .count = 32 };
  coax_string tags = { .data = (const char *)(g_scratch + tags_off), .count = tags_len };
  coax_string content = { .data = (const char *)(g_scratch + content_off), .count = content_len };
  coax_v_u8 scr = { .data = g_scratch + scratch_off, .count = scratch_len };
  coax_v_u8 out = { .data = g_scratch + out_off, .count = out_len };
  return (int32_t)sov_core_nostr_event_sign(sec, aux, created_at, kind, tags, content, scr, out);
}

OA_EXPORT("oa_sov_schnorr_verify")
int32_t oa_sov_schnorr_verify(
    int32_t msg32_off,
    int32_t pub32_off,
    int32_t sig64_off) {
  if (!check_span(msg32_off, 32) || !check_span(pub32_off, 32) ||
      !check_span(sig64_off, 64)) {
    return 0;
  }
  coax_v_u8 msg = { .data = g_scratch + msg32_off, .count = 32 };
  coax_v_u8 pub = { .data = g_scratch + pub32_off, .count = 32 };
  coax_v_u8 sig = { .data = g_scratch + sig64_off, .count = 64 };
  return sov_core_schnorr_verify(msg, pub, sig) ? 1 : 0;
}

OA_EXPORT("oa_sov_bip39_encode")
int32_t oa_sov_bip39_encode(
    int32_t entropy_off,
    int32_t entropy_len,
    int32_t out_off,
    int32_t out_len) {
  if (!check_span(entropy_off, entropy_len) || !check_span(out_off, out_len)) {
    return -1;
  }
  coax_v_u8 ent = { .data = g_scratch + entropy_off, .count = entropy_len };
  coax_v_u8 out = { .data = g_scratch + out_off, .count = out_len };
  return (int32_t)sov_core_bip39_encode(ent, out);
}

OA_EXPORT("oa_sov_treasury_reserve_admit")
int32_t oa_sov_treasury_reserve_admit(
    int32_t unit,
    int64_t per_op_microunits,
    int64_t fee_ceiling_microunits,
    int64_t allowance_microunits,
    int64_t reserve_floor_microunits,
    int32_t warn_at_bps,
    int32_t conserve_at_bps,
    int64_t spender_cap_microunits,
    int64_t spender_spent_microunits,
    int64_t replenished_microunits,
    int64_t settled_microunits,
    int64_t held_microunits,
    int64_t unknown_microunits,
    int32_t consecutive_failures,
    int64_t amount_microunits,
    int64_t fee_microunits,
    int64_t balance_microunits,
    int64_t now,
    int64_t starts_at,
    int64_t expires_at) {
  coax_v_s64 out = { .data = g_out_s64, .count = 2 };
  return (int32_t)sov_core_treasury_reserve_admit(
      unit,
      per_op_microunits,
      fee_ceiling_microunits,
      allowance_microunits,
      reserve_floor_microunits,
      warn_at_bps,
      conserve_at_bps,
      spender_cap_microunits,
      spender_spent_microunits,
      replenished_microunits,
      settled_microunits,
      held_microunits,
      unknown_microunits,
      consecutive_failures,
      amount_microunits,
      fee_microunits,
      balance_microunits,
      now,
      starts_at,
      expires_at,
      out);
}
