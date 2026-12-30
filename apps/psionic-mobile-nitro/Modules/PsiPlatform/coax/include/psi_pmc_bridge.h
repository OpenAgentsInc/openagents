// Firm reason: 6 (opaque C header exposing #authority Coax mobile core functions to Swift).
#ifndef PSI_PLATFORM_PMC_BRIDGE_H
#define PSI_PLATFORM_PMC_BRIDGE_H

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

bool psi_pmc_label_is_clean(const char *label);
bool psi_pmc_admit_candidate_url(const char *url);
bool psi_pmc_should_replace_winner(
    bool has_current,
    int64_t cur_rtt_ms,
    bool cand_authed,
    bool cand_server_match,
    int64_t cand_rtt_ms
);
bool psi_pmc_can_inline_approve(bool is_truncated, bool has_approval_id);
bool psi_pmc_verify_host_proof(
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
int64_t psi_pmc_fuzzy_score(const char *candidate, const char *query);

#ifdef __cplusplus
}
#endif

#endif /* PSI_PLATFORM_PMC_BRIDGE_H */
