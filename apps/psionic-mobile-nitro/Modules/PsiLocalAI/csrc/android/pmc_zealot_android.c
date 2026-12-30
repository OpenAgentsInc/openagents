/* Android CMake translation unit wrapper for apps/psionic-mobile/native-zealot/pmc_zealot.c.
   Preserves pmc_zealot.c's relative #include "../../../vendor/psionic/psionic/platform/zealot-vulkan.c"
   while injecting compatibility prototypes for the 5 zealot-gym-policy.coax Dragoon/Qwen3 pins. */
#ifndef _GNU_SOURCE
#define _GNU_SOURCE 1
#endif
#ifndef _DEFAULT_SOURCE
#define _DEFAULT_SOURCE 1
#endif
#if !defined(__APPLE__) && !defined(_POSIX_C_SOURCE)
#define _POSIX_C_SOURCE 200809L
#endif

#include "zealot_gym_bundle.h"
#include "psi_zgp_pin_compat.h"
#include "../../../../../psionic-mobile/native-zealot/pmc_zealot.c"
