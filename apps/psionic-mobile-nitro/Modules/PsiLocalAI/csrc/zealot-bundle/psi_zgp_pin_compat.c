/* Weak compatibility definitions for #authority zealot-gym-policy.coax Dragoon & Qwen3 pin
   exports. Automatically overridden by strong symbols whenever zealot_gym_bundle.c is
   regenerated from runtime/local/mobile/zealot-gym-policy.coax. */
#include "zealot_gym_bundle.h"
#include "psi_zgp_pin_compat.h"

#include <string.h>

#define PSI_ZGP_DRAGOON_DQ8_EXPECTED_BYTES      INT64_C(305292864)
#define PSI_ZGP_DRAGOON_MANIFEST_EXPECTED_BYTES INT64_C(46803)
#define PSI_ZGP_QWEN3_GGUF_EXPECTED_BYTES       INT64_C(1056782912)

static const char PSI_ZGP_DRAGOON_DQ8_SHA256[] =
    "b26ae8ceb4103893818bb5c287adf9dd0f89f0046c737e3b416a42ad07843981";
static const char PSI_ZGP_DRAGOON_MANIFEST_SHA256[] =
    "6a8caf173ef64881c80328495fd8ff6d27bd58b84b464f0e0e6ac02b6b662565";
static const char PSI_ZGP_QWEN3_GGUF_SHA256[] =
    "c876f159707a4e4f70e045106c69db15bfc935a4981706fd4f65c6e7ea1e81c5";

static _Bool psi_zgp_str_eq(coax_string a, const char *lit, int64_t lit_len) {
    if (!a.data || a.count != lit_len) return 0;
    return memcmp(a.data, lit, (size_t)lit_len) == 0 ? 1 : 0;
}

__attribute__((weak))
coax_string zgp_dragoon_dq8_sha256(void) {
    return (coax_string){PSI_ZGP_DRAGOON_DQ8_SHA256, 64};
}

__attribute__((weak))
coax_string zgp_dragoon_manifest_sha256(void) {
    return (coax_string){PSI_ZGP_DRAGOON_MANIFEST_SHA256, 64};
}

__attribute__((weak))
coax_string zgp_qwen3_gguf_sha256(void) {
    return (coax_string){PSI_ZGP_QWEN3_GGUF_SHA256, 64};
}

__attribute__((weak))
_Bool zgp_admit_dragoon_pins(
    coax_string dq8_sha,
    int64_t dq8_bytes,
    coax_string manifest_sha,
    int64_t manifest_bytes
) {
    if (dq8_bytes != PSI_ZGP_DRAGOON_DQ8_EXPECTED_BYTES) return 0;
    if (manifest_bytes != PSI_ZGP_DRAGOON_MANIFEST_EXPECTED_BYTES) return 0;
    return psi_zgp_str_eq(dq8_sha, PSI_ZGP_DRAGOON_DQ8_SHA256, 64)
        && psi_zgp_str_eq(manifest_sha, PSI_ZGP_DRAGOON_MANIFEST_SHA256, 64);
}

__attribute__((weak))
_Bool zgp_admit_qwen3_pin(
    coax_string gguf_sha,
    int64_t gguf_bytes
) {
    if (gguf_bytes != PSI_ZGP_QWEN3_GGUF_EXPECTED_BYTES) return 0;
    return psi_zgp_str_eq(gguf_sha, PSI_ZGP_QWEN3_GGUF_SHA256, 64);
}
