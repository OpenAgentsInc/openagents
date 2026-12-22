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

#ifdef __cplusplus
}
#endif

#endif
