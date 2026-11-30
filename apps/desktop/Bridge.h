// Firm reason: 6 (C boundary between compiled apps/desktop/core.coax and Swift AppKit host).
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
