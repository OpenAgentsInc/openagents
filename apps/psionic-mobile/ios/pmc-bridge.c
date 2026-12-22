// Firm reason: 6 (thin C wrapper forwarding Swift MobileBridgeHost calls into #authority Coax compiled in Generated/psionic_mobile_core.c).
#include "pmc-bridge.h"
#include "psionic_mobile_core.h"
#include <string.h>

static coax_string pmc_s(const char *s) {
  return (coax_string){s ? s : "", s ? (int64_t)strlen(s) : 0};
}

const char *pmc_bridge_schema_id(void) {
  return pmc_schema_id().data;
}

bool pmc_bridge_admit_rpc(const char *method) {
  return pmc_admit_rpc(pmc_s(method));
}

bool pmc_bridge_admit_scheme_path(const char *host, const char *rel_path) {
  return pmc_admit_scheme_path(pmc_s(host), pmc_s(rel_path));
}

bool pmc_bridge_admit_dev_origin(bool is_debug, const char *origin) {
  return pmc_admit_dev_origin(is_debug, pmc_s(origin));
}

int64_t pmc_bridge_ping_ack(int64_t seq) {
  return pmc_ping_ack(seq);
}

bool pmc_bridge_label_is_clean(const char *label) {
  return pmc_label_is_clean(pmc_s(label));
}

bool pmc_bridge_admit_candidate_url(const char *url) {
  return pmc_admit_candidate_url(pmc_s(url));
}

bool pmc_bridge_should_replace_winner(
    bool has_current,
    int64_t cur_rtt_ms,
    bool cand_authed,
    bool cand_server_match,
    int64_t cand_rtt_ms
) {
  return pmc_should_replace_winner(
      has_current,
      cur_rtt_ms,
      cand_authed,
      cand_server_match,
      cand_rtt_ms
  );
}

bool pmc_bridge_can_inline_approve(bool is_truncated, bool has_approval_id) {
  return pmc_can_inline_approve(is_truncated, has_approval_id);
}
