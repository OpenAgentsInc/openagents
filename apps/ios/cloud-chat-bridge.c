// Firm reason: 6 (thin C wrapper forwarding Swift Cloud Chat v2, durable turn, Tier 1 tools, placement, Full Auto, and Voice Duplex calls into #authority Coax compiled in Generated/gallery.c).
#include "cloud-chat-bridge.h"
#include "gallery.h"
#include <string.h>

static coax_string cc_s(const char *s) {
  return (coax_string){s ? s : "", s ? (int64_t)strlen(s) : 0};
}

bool oa_cc_compute_valid(const char *compute, int64_t cost_msat) {
  return cc_compute_valid(cc_s(compute), cost_msat);
}

int64_t oa_cc_meta_write(
    const char *operation,
    bool has_title, const char *title,
    bool has_pinned, bool pinned,
    bool has_archived, bool archived,
    uint8_t *out, int64_t out_cap) {
  if (!out || out_cap < 1) return -1;
  coax_t_CcMetaReq req = {0};
  req.operation = cc_s(operation);
  req.has_title = has_title;
  req.title = cc_s(title);
  req.has_pinned = has_pinned;
  req.pinned = pinned;
  req.has_archived = has_archived;
  req.archived = archived;
  return cc_meta_write((coax_v_t_CcMetaReq){&req, 1}, (coax_v_u8){out, out_cap});
}

int64_t oa_cc_submit_write(
    const char *operation,
    const char *conversation,
    int64_t revision,
    const char *project,
    int64_t project_revision,
    const char *prompt,
    uint8_t *out, int64_t out_cap) {
  if (!out || out_cap < 1) return -1;
  return ios_cc_submit_write(
      cc_s(operation),
      cc_s(conversation),
      revision,
      cc_s(project),
      project_revision,
      cc_s(prompt),
      (coax_v_u8){out, out_cap});
}

int64_t oa_cc_stop_write(
    const char *operation,
    const char *turn,
    uint8_t *out, int64_t out_cap) {
  if (!out || out_cap < 1) return -1;
  return ios_cc_stop_write(cc_s(operation), cc_s(turn), (coax_v_u8){out, out_cap});
}

bool oa_cc_tool_kind_valid(const char *tool) {
  return ios_cc_tool_kind_valid(cc_s(tool));
}

int64_t oa_cc_web_tools_json(uint8_t *out, int64_t out_cap) {
  if (!out || out_cap < 1) return -1;
  return ios_cc_web_tools_json((coax_v_u8){out, out_cap});
}

int64_t oa_cc_classify_prompt(const char *prompt) {
  return ios_cc_classify_prompt(cc_s(prompt));
}

bool oa_cc_fa_should_gate(bool full_auto, bool approval_mode) {
  return ios_cc_fa_should_gate(full_auto, approval_mode);
}

int64_t oa_cc_fa_decide_prompt(bool full_auto, bool auto_answer_questions, int64_t kind) {
  return ios_cc_fa_decide_prompt(full_auto, auto_answer_questions, kind);
}

int64_t oa_cc_vd_vad_step(int64_t state_io[7], int64_t rms_bp, int64_t dt_ms) {
  if (!state_io) return 0;
  return ios_cc_vd_vad_step((coax_v_s64){state_io, 7}, rms_bp, dt_ms);
}

int64_t oa_cc_vd_sanitize_speech(const char *src, uint8_t *out, int64_t out_cap) {
  if (!out || out_cap < 1) return 0;
  return ios_cc_vd_sanitize_speech(cc_s(src), (coax_v_u8){out, out_cap});
}

int64_t oa_cc_vd_sentence_end(const char *src) {
  return ios_cc_vd_sentence_end(cc_s(src));
}

int64_t oa_cc_wallet_may_send(int64_t state, int64_t amount, int64_t fee, int64_t cap, int64_t left, int64_t now, int64_t expires) {
  return ios_cc_wallet_may_send(state, amount, fee, cap, left, now, expires);
}

int64_t oa_cc_wallet_rpc_spend_admit(bool ready, bool approved, int64_t amount, int64_t fee, int64_t fee_cap, int64_t daily_remaining, int64_t now, int64_t expires) {
  return ios_cc_wallet_rpc_spend_admit(ready, approved, amount, fee, fee_cap, daily_remaining, now, expires);
}

int64_t oa_cc_wallet_wb_status(int64_t status, uint64_t sats) {
  return ios_cc_wallet_wb_status(status, sats);
}

int64_t oa_cc_wallet_wb_value(int64_t status, uint64_t sats) {
  return ios_cc_wallet_wb_value(status, sats);
}

int64_t oa_cc_wallet_wp_p2mr_sweep(int64_t balance_sat, int64_t fee_sat, int64_t max_fee_bps, const char *dest_address, int64_t l2_age_ms, bool limited) {
  return ios_cc_wallet_wp_p2mr_sweep(balance_sat, fee_sat, max_fee_bps, cc_s(dest_address), l2_age_ms, limited);
}
