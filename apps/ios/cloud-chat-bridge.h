// Firm reason: 6 (opaque C bridge for #authority Cloud Chat v2, durable turns, Tier 1 Cloud Tools, Auto placement, Full Auto, and Voice Duplex policies on iOS).
#ifndef OPENAGENTS_IOS_CLOUD_CHAT_BRIDGE_H
#define OPENAGENTS_IOS_CLOUD_CHAT_BRIDGE_H

#include <stdbool.h>
#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

bool oa_cc_compute_valid(const char *compute, int64_t cost_msat);

int64_t oa_cc_meta_write(
    const char *operation,
    bool has_title, const char *title,
    bool has_pinned, bool pinned,
    bool has_archived, bool archived,
    uint8_t *out, int64_t out_cap);

int64_t oa_cc_submit_write(
    const char *operation,
    const char *conversation,
    int64_t revision,
    const char *project,
    int64_t project_revision,
    const char *prompt,
    uint8_t *out, int64_t out_cap);

int64_t oa_cc_stop_write(
    const char *operation,
    const char *turn,
    uint8_t *out, int64_t out_cap);

bool oa_cc_tool_kind_valid(const char *tool);
int64_t oa_cc_web_tools_json(uint8_t *out, int64_t out_cap);
int64_t oa_cc_classify_prompt(const char *prompt);

bool oa_cc_fa_should_gate(bool full_auto, bool approval_mode);
int64_t oa_cc_fa_decide_prompt(bool full_auto, bool auto_answer_questions, int64_t kind);

int64_t oa_cc_vd_vad_step(int64_t state_io[7], int64_t rms_bp, int64_t dt_ms);
int64_t oa_cc_vd_sanitize_speech(const char *src, uint8_t *out, int64_t out_cap);
int64_t oa_cc_vd_sentence_end(const char *src);

int64_t oa_cc_wallet_may_send(int64_t state, int64_t amount, int64_t fee, int64_t cap, int64_t left, int64_t now, int64_t expires);
int64_t oa_cc_wallet_rpc_spend_admit(bool ready, bool approved, int64_t amount, int64_t fee, int64_t fee_cap, int64_t daily_remaining, int64_t now, int64_t expires);
int64_t oa_cc_wallet_wb_status(int64_t status, uint64_t sats);
int64_t oa_cc_wallet_wb_value(int64_t status, uint64_t sats);
int64_t oa_cc_wallet_wp_p2mr_sweep(int64_t balance_sat, int64_t fee_sat, int64_t max_fee_bps, const char *dest_address, int64_t l2_age_ms, bool limited);

#ifdef __cplusplus
}
#endif

#endif
