// Firm reason: 6 (thin C11 bridge forwarding Swift PsiPlatform calls into #authority Coax compiled in coax/generated/psionic_mobile_core.c).
#include "psi_pmc_bridge.h"
#include "psionic_mobile_core.h"
#include <string.h>

static coax_string psi_pmc_s(const char *s) {
  return (coax_string){s ? s : "", s ? (int64_t)strlen(s) : 0};
}

static coax_v_u8 psi_pmc_u8(const uint8_t *ptr, int64_t len) {
  static uint8_t empty = 0;
  if (!ptr || len <= 0) {
    return (coax_v_u8){&empty, 0};
  }
  return (coax_v_u8){(uint8_t *)(uintptr_t)ptr, len};
}

bool psi_pmc_label_is_clean(const char *label) {
  return pmc_label_is_clean(psi_pmc_s(label));
}

bool psi_pmc_admit_candidate_url(const char *url) {
  return pmc_admit_candidate_url(psi_pmc_s(url));
}

bool psi_pmc_should_replace_winner(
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

bool psi_pmc_can_inline_approve(bool is_truncated, bool has_approval_id) {
  return pmc_can_inline_approve(is_truncated, has_approval_id);
}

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
) {
  return pmc_verify_host_proof(
      route_is_remote,
      has_pinned_key,
      psi_pmc_u8(pinned_pk32, pinned_pk32_len),
      psi_pmc_u8(msg_bytes, msg_bytes_len),
      psi_pmc_u8(sig64, sig64_len),
      server_id_match,
      proof_age_sec
  );
}

int64_t psi_pmc_fuzzy_score(const char *candidate, const char *query) {
  return pmc_fuzzy_score(psi_pmc_s(candidate), psi_pmc_s(query));
}
