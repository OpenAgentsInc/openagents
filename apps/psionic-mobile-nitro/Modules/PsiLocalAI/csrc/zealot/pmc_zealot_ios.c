/* SwiftPM translation unit wrapper for vendored pmc_zealot.c with pin compat declarations. */
#ifndef _GNU_SOURCE
#define _GNU_SOURCE 1
#endif
#ifndef _DEFAULT_SOURCE
#define _DEFAULT_SOURCE 1
#endif
#ifndef _DARWIN_C_SOURCE
#define _DARWIN_C_SOURCE 1
#endif
#if !defined(__APPLE__) && !defined(_POSIX_C_SOURCE)
#define _POSIX_C_SOURCE 200809L
#endif

#include "psi_zealot_api.h"
#include "zealot_gym_bundle.h"
#include "psi_zgp_pin_compat.h"
#include "../../vendor-native/zealot/pmc_zealot.c"
