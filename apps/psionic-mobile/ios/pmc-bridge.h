// Firm reason: 6 (opaque C header exposing #authority Coax mobile core functions to Swift).
#ifndef PSIONIC_MOBILE_PMC_BRIDGE_H
#define PSIONIC_MOBILE_PMC_BRIDGE_H

#include <stdbool.h>
#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

const char *pmc_bridge_schema_id(void);
bool pmc_bridge_admit_rpc(const char *method);
bool pmc_bridge_admit_scheme_path(const char *host, const char *rel_path);
bool pmc_bridge_admit_dev_origin(bool is_debug, const char *origin);
int64_t pmc_bridge_ping_ack(int64_t seq);
bool pmc_bridge_label_is_clean(const char *label);
bool pmc_bridge_admit_candidate_url(const char *url);
bool pmc_bridge_should_replace_winner(
    bool has_current,
    int64_t cur_rtt_ms,
    bool cand_authed,
    bool cand_server_match,
    int64_t cand_rtt_ms
);
bool pmc_bridge_can_inline_approve(bool is_truncated, bool has_approval_id);
bool pmc_bridge_verify_host_proof(
    bool route_is_remote,
    bool has_pinned_key,
    const uint8_t *pinned_pk32,
    int64_t pinned_pk32_len,
    const uint8_t *msg_bytes,
    int64_t msg_bytes_len,
    const uint8_t *sig64,
    int64_t sig64_len,
    bool server_id_match,
    int64_t proof_age_sec
);
int64_t pmc_bridge_fuzzy_score(const char *candidate, const char *query);

#ifdef __cplusplus
}
#endif

#endif
