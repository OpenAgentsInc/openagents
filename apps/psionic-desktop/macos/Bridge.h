#ifndef PSIONIC_DESKTOP_BRIDGE_H
#define PSIONIC_DESKTOP_BRIDGE_H

#include "coalesce-ui3d-bridge.h"
#include "coalesce-ui3d-desktop-bridge.h"
#include "coalesce-ui3d-zeron-bridge.h"
#include "zeratul-jarvis-bridge.h"
#include "pmc_zstd.h"
#include "fenix-tassadar-bridge.h"

int64_t pmc_bridge_fuzzy_score(const char *candidate, const char *query);

#endif
