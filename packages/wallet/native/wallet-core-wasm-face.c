/* Zero-allocation wasm32 trampoline face for runtime/pay/wallet-core.coax (#14550).
 *
 * Exposes static linear-memory scratch buffers + flat scalar/pointer exports so
 * Node.js, Electron Main, Web/PWA, and Cloud servers invoke Coax #authority
 * money policies synchronously via WebAssembly.Instance with zero heap allocation
 * and zero secrets crossing the boundary.
 */
#include <stdbool.h>
#include <stdint.h>
#include "wallet-policy.h"

#ifdef __wasm__
#define OA_EXPORT(name) __attribute__((export_name(name)))
#else
#define OA_EXPORT(name)
#endif

#define OA_WASM_SCRATCH_CAP 16384
#define OA_WASM_OUT_S64_CAP 8
#define OA_WASM_OUT_U8_CAP  64

static uint8_t g_scratch[OA_WASM_SCRATCH_CAP];
static int64_t g_out_s64[OA_WASM_OUT_S64_CAP];
static uint8_t g_out_u8[OA_WASM_OUT_U8_CAP];

OA_EXPORT("oa_wasm_scratch_ptr")
uint32_t oa_wasm_scratch_ptr(void) {
  return (uint32_t)(uintptr_t)g_scratch;
}

OA_EXPORT("oa_wasm_scratch_cap")
int32_t oa_wasm_scratch_cap(void) {
  return OA_WASM_SCRATCH_CAP;
}

OA_EXPORT("oa_wasm_out_s64_ptr")
uint32_t oa_wasm_out_s64_ptr(void) {
  return (uint32_t)(uintptr_t)g_out_s64;
}

OA_EXPORT("oa_wasm_out_u8_ptr")
uint32_t oa_wasm_out_u8_ptr(void) {
  return (uint32_t)(uintptr_t)g_out_u8;
}

OA_EXPORT("oa_wallet_core_version")
int64_t wasm_oa_wallet_core_version(void) {
  return oa_wallet_core_version();
}

OA_EXPORT("oa_wallet_sat_to_msat")
int64_t wasm_oa_wallet_sat_to_msat(int64_t sat) {
  return metaverse_wallet_sat_to_msat(sat);
}

OA_EXPORT("oa_wallet_msat_up")
int64_t wasm_oa_wallet_msat_up(int64_t msat) {
  return metaverse_wallet_msat_up(msat);
}

OA_EXPORT("oa_wallet_msat_down")
int64_t wasm_oa_wallet_msat_down(int64_t msat) {
  return metaverse_wallet_msat_down(msat);
}

OA_EXPORT("oa_wallet_fee_high")
int32_t wasm_oa_wallet_fee_high(int64_t amount, int64_t fee) {
  return metaverse_wallet_fee_high(amount, fee) ? 1 : 0;
}

OA_EXPORT("oa_wallet_expiring")
int32_t wasm_oa_wallet_expiring(int64_t now, int64_t expires) {
  return metaverse_wallet_expiring(now, expires) ? 1 : 0;
}

OA_EXPORT("oa_wallet_claim_fee_max")
int64_t wasm_oa_wallet_claim_fee_max(int64_t fastest) {
  return metaverse_wallet_claim_fee_max(fastest);
}

OA_EXPORT("oa_wallet_may_send")
int32_t wasm_oa_wallet_may_send(
    int32_t state,
    int64_t amount,
    int64_t fee,
    int64_t cap,
    int64_t left,
    int64_t now,
    int64_t expires) {
  return (int32_t)metaverse_wallet_may_send(
      (coax_t_Pay)state, amount, fee, cap, left, now, expires);
}

OA_EXPORT("oa_wallet_flow_step")
int64_t wasm_oa_wallet_flow_step(int64_t state, int64_t quote, int64_t sends, int64_t event) {
  coax_v_s64 out = { .data = g_out_s64, .count = 3 };
  return oa_wallet_flow_step(state, quote, sends, event, out);
}

OA_EXPORT("oa_wallet_moonpay_page")
int32_t wasm_oa_wallet_moonpay_page(int32_t url_off, int32_t url_len, int32_t addr_off, int32_t addr_len) {
  if (url_off < 0 || url_len < 0 || addr_off < 0 || addr_len < 0) return 0;
  if (url_off + url_len > OA_WASM_SCRATCH_CAP || addr_off + addr_len > OA_WASM_SCRATCH_CAP) return 0;
  coax_v_u8 raw = { .data = g_scratch + url_off, .count = url_len };
  coax_v_u8 addr = { .data = g_scratch + addr_off, .count = addr_len };
  return metaverse_wallet_moonpay_page(raw, addr) ? 1 : 0;
}

OA_EXPORT("oa_wallet_cashapp_page")
int32_t wasm_oa_wallet_cashapp_page(int32_t url_off, int32_t url_len, int64_t amount, int64_t invoice_sats) {
  if (url_off < 0 || url_len < 0 || url_off + url_len > OA_WASM_SCRATCH_CAP) return 0;
  coax_v_u8 raw = { .data = g_scratch + url_off, .count = url_len };
  return metaverse_wallet_cashapp_page(raw, amount, invoice_sats) ? 1 : 0;
}

OA_EXPORT("oa_wallet_rpc_spend_admit")
int32_t wasm_oa_wallet_rpc_spend_admit(
    int32_t ready,
    int32_t approved,
    int64_t amount,
    int64_t fee,
    int64_t fee_cap,
    int64_t daily_remaining,
    int64_t now,
    int64_t expires) {
  return (int32_t)wallet_rpc_spend_admit(
      ready != 0, approved != 0, amount, fee, fee_cap, daily_remaining, now, expires);
}

OA_EXPORT("oa_wallet_rpc_http_status")
int64_t wasm_oa_wallet_rpc_http_status(int32_t verdict) {
  return wallet_rpc_http_status((coax_t_WrpcVerdict)verdict);
}

OA_EXPORT("oa_wallet_rpc_writes_receipt")
int32_t wasm_oa_wallet_rpc_writes_receipt(int32_t verdict) {
  return wallet_rpc_writes_receipt((coax_t_WrpcVerdict)verdict) ? 1 : 0;
}

OA_EXPORT("oa_wallet_wp_p2mr_sweep")
int64_t wasm_oa_wallet_wp_p2mr_sweep(
    int64_t balance_sat,
    int64_t fee_sat,
    int64_t max_fee_bps,
    int32_t addr_off,
    int32_t addr_len,
    int64_t l2_age_ms,
    int32_t limited) {
  if (addr_off < 0 || addr_len < 0 || addr_off + addr_len > OA_WASM_SCRATCH_CAP) return 3;
  coax_string dest = { .data = (const char *)(g_scratch + addr_off), .count = addr_len };
  return wp_p2mr_sweep(balance_sat, fee_sat, max_fee_bps, dest, l2_age_ms, limited != 0);
}

OA_EXPORT("oa_wallet_wp_status")
int64_t wasm_oa_wallet_wp_status(int64_t verdict) {
  return wp_status(verdict);
}

OA_EXPORT("oa_wallet_wb_status")
int64_t wasm_oa_wallet_wb_status(int64_t status, uint64_t sats) {
  return wb_status(status, sats);
}

OA_EXPORT("oa_wallet_wb_value")
int64_t wasm_oa_wallet_wb_value(int64_t status, uint64_t sats) {
  return wb_value(status, sats);
}

OA_EXPORT("oa_wallet_backup_card")
int64_t wasm_oa_wallet_backup_card(
    int64_t balance,
    int32_t logged_in,
    int32_t backup,
    int32_t counts,
    int32_t mine,
    int32_t later) {
  return metaverse_backup_card(
      balance, logged_in != 0, backup != 0, counts != 0, mine != 0, later != 0);
}

OA_EXPORT("oa_wallet_backup_newer")
int32_t wasm_oa_wallet_backup_newer(int64_t seen, int64_t epoch) {
  return metaverse_backup_newer(seen, epoch) ? 1 : 0;
}

OA_EXPORT("oa_wallet_limit_local")
int64_t wasm_oa_wallet_limit_local(int64_t amount, int64_t spent, int64_t limit, int32_t logged_in) {
  return metaverse_limit_local(amount, spent, limit, logged_in != 0);
}

OA_EXPORT("oa_wallet_bolt11_verify")
int64_t wasm_oa_wallet_bolt11_verify(int32_t text_off, int32_t text_len) {
  if (text_off < 0 || text_len < 0 || text_off + text_len > OA_WASM_SCRATCH_CAP) return -1;
  coax_string text = { .data = (const char *)(g_scratch + text_off), .count = text_len };
  coax_v_s64 fields = { .data = g_out_s64, .count = 5 };
  coax_v_u8 hash32 = { .data = g_out_u8, .count = 32 };
  return oa_wallet_bolt11_verify(text, fields, hash32);
}

OA_EXPORT("oa_wallet_es_admit_payout")
int64_t wasm_oa_wallet_es_admit_payout(
    int32_t owner_armed,
    int64_t per_payout_cap_sat,
    int64_t per_pubkey_daily_cap_sat,
    int64_t global_daily_cap_sat,
    int64_t state_utc_day,
    int64_t global_spent_sat,
    int64_t pubkey_spent_sat,
    int64_t leg,
    int64_t verdict,
    int64_t amount_sat,
    int64_t req_utc_day,
    int32_t already_paid_leg) {
  return oa_wallet_es_admit_payout(
      owner_armed != 0,
      per_payout_cap_sat,
      per_pubkey_daily_cap_sat,
      global_daily_cap_sat,
      state_utc_day,
      global_spent_sat,
      pubkey_spent_sat,
      leg,
      verdict,
      amount_sat,
      req_utc_day,
      already_paid_leg != 0);
}

OA_EXPORT("oa_wallet_es_admit_three_leg_split")
int64_t wasm_oa_wallet_es_admit_three_leg_split(
    int64_t worker_sat,
    int64_t validator_sat,
    int64_t author_sat,
    int64_t max_royalty_bps) {
  return oa_wallet_es_admit_three_leg_split(
      worker_sat, validator_sat, author_sat, max_royalty_bps);
}

OA_EXPORT("oa_wallet_es_receipt_truthful")
int32_t wasm_oa_wallet_es_receipt_truthful(
    int32_t real_bitcoin_moved,
    int64_t settled_sat,
    int32_t has_payment_id) {
  return oa_wallet_es_receipt_truthful(
      real_bitcoin_moved != 0, settled_sat, has_payment_id != 0) ? 1 : 0;
}
