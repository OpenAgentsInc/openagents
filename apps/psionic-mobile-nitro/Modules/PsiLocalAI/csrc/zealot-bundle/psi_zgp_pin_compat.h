/* Compatibility declarations for #authority zealot-gym-policy.coax Dragoon & Qwen3 pin exports.
   Matches runtime/local/mobile/zealot-gym-policy.coax byte-for-byte; idempotent if already
   declared by a regenerated zealot_gym_bundle.h. */
#ifndef PSI_ZGP_PIN_COMPAT_H
#define PSI_ZGP_PIN_COMPAT_H

#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

coax_string zgp_dragoon_dq8_sha256(void);
coax_string zgp_dragoon_manifest_sha256(void);
coax_string zgp_qwen3_gguf_sha256(void);
_Bool zgp_admit_dragoon_pins(
    coax_string dq8_sha,
    int64_t dq8_bytes,
    coax_string manifest_sha,
    int64_t manifest_bytes
);
_Bool zgp_admit_qwen3_pin(
    coax_string gguf_sha,
    int64_t gguf_bytes
);

#ifdef __cplusplus
}
#endif

#endif /* PSI_ZGP_PIN_COMPAT_H */
