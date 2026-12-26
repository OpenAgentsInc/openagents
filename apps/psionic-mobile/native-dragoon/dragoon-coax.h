#ifndef PSIONIC_MOBILE_DRAGOON_COAX_H
#define PSIONIC_MOBILE_DRAGOON_COAX_H

#include "zealot_gym_bundle.h"
#include "dragoon_dq8.h"

static inline bool dq8_sha256_bytes(coax_rv_u8 data, coax_v_u8 out32) {
    return zc_sha256_bytes(data, out32);
}

#endif
