/* Native C11 parity oracle for runtime/pay/wallet-core.coax (#14550).
 * Links against liboa_wallet_policy.a and emits a JSON vector of policy verdicts
 * so tests verify wallet-policy.wasm matches native C11 bit-for-bit.
 */
#include <inttypes.h>
#include <stdio.h>
#include <string.h>
#include "wallet-policy.h"

int main(void) {
  int64_t flow_out[3] = {0, 0, 0};
  coax_v_s64 fv = { .data = flow_out, .count = 3 };
  int64_t f1 = oa_wallet_flow_step(0, 0, 0, 0, fv);

  uint8_t root32[32];
  for (int i = 0; i < 32; i++) root32[i] = (uint8_t)(i + 1);
  uint8_t bc1z_buf[96];
  coax_v_u8 rv = { .data = root32, .count = 32 };
  coax_v_u8 bv = { .data = bc1z_buf, .count = (int64_t)sizeof(bc1z_buf) };
  int64_t zn = p2mr_address_encode_vartime(1, rv, bv);
  coax_string bc1z = { .data = (const char *)bc1z_buf, .count = zn };
  coax_string bad_addr = { .data = "bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4", .count = 42 };

  int64_t p2mr_ok = wp_p2mr_sweep(100000, 1000, 500, bc1z, 1000, 0);
  int64_t p2mr_bad = wp_p2mr_sweep(100000, 1000, 500, bad_addr, 1000, 0);
  int64_t p2mr_dust = wp_p2mr_sweep(600, 100, 5000, bc1z, 1000, 0);

  printf(
      "{\"abiVersion\":%" PRId64
      ",\"satToMsat\":%" PRId64
      ",\"maySendOk\":%d"
      ",\"maySendOverCap\":%d"
      ",\"flowQuoteNext\":%" PRId64
      ",\"flowQuoteCount\":%" PRId64
      ",\"rpcNeedApproval\":%d"
      ",\"rpcHttpNeedApproval\":%" PRId64
      ",\"rpcWritesReceipt\":%d"
      ",\"wbMissingStatus\":%" PRId64
      ",\"wbMissingValue\":%" PRId64
      ",\"esUnarmed\":%" PRId64
      ",\"esRelease\":%" PRId64
      ",\"esSplitOk\":%" PRId64
      ",\"esSplitOver\":%" PRId64
      ",\"esTruthfulBad\":%d"
      ",\"p2mrAddr\":\"%.*s\""
      ",\"p2mrOk\":%" PRId64
      ",\"p2mrBad\":%" PRId64
      ",\"p2mrDust\":%" PRId64
      "}\n",
      oa_wallet_core_version(),
      metaverse_wallet_sat_to_msat(250),
      (int)metaverse_wallet_may_send(1, 1000, 10, 50, 5000, 100, 200),
      (int)metaverse_wallet_may_send(1, 1000, 60, 50, 5000, 100, 200),
      f1,
      flow_out[1],
      (int)wallet_rpc_spend_admit(1, 0, 1000, 10, 50, 5000, 100, 200),
      wallet_rpc_http_status(wallet_rpc_spend_admit(1, 0, 1000, 10, 50, 5000, 100, 200)),
      wallet_rpc_writes_receipt(wallet_rpc_spend_admit(1, 0, 1000, 10, 50, 5000, 100, 200)) ? 1 : 0,
      wb_status(2, 0),
      wb_value(2, 0),
      oa_wallet_es_admit_payout(0, 500, 1000, 1200, 20778, 0, 0, 1, 1, 200, 20778, 0),
      oa_wallet_es_admit_payout(1, 500, 1000, 1200, 20778, 900, 750, 1, 1, 200, 20778, 0),
      oa_wallet_es_admit_three_leg_split(200, 50, 25, 2500),
      oa_wallet_es_admit_three_leg_split(200, 50, 100, 2500),
      oa_wallet_es_receipt_truthful(1, 0, 1) ? 1 : 0,
      (int)zn,
      (const char *)bc1z_buf,
      p2mr_ok,
      p2mr_bad,
      p2mr_dust);
  return 0;
}
