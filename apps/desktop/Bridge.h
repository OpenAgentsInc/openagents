// Firm reason: 6 (Cross-platform C ABI boundary between compiled apps/desktop/core.coax and native desktop hosts on macOS/Linux/Windows).
#pragma once
#include <stdint.h>

#ifndef COAX_STRING_DEFINED
#define COAX_STRING_DEFINED
typedef struct { const char *data; int64_t count; } coax_string;
#endif

#ifndef COAX_coax_v_u8_DEFINED
#define COAX_coax_v_u8_DEFINED
typedef struct { uint8_t *data; int64_t count; } coax_v_u8;
#endif

int64_t oa_bare_accept_prompt(coax_string input, coax_v_u8 out_trimmed);

// Unified auto-updater schema & channel decision (#14189):
//   oa_bare_is_update_manifest_schema: 1 = matches canonical update manifest schema, 0 = mismatch.
//   oa_bare_check_update: 1 = update available, 0 = up to date, -1 = invalid input.
int64_t oa_bare_is_update_manifest_schema(coax_string schema);
int64_t oa_bare_check_update(
    coax_string channel,
    coax_string current_version,
    int64_t current_build,
    coax_string current_commit,
    coax_string remote_version,
    int64_t remote_build,
    coax_string remote_commit);
