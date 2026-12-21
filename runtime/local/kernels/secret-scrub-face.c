/* Freestanding Wasm32 C11 ABI bridge for runtime/local/kernels/secret-scrub.coax (#14966). */
#include "secret-scrub.h"

_Noreturn void coax_os_trap(const char *file, int32_t line, const char *what) {
  (void)file;
  (void)line;
  (void)what;
  __builtin_trap();
}

__attribute__((export_name("coax_secret_scrub_scan")))
int32_t coax_secret_scrub_scan_wasm(
    const uint8_t *buf_ptr,
    int32_t buf_len,
    int32_t *out_ptr,
    int32_t out_len) {
  if (buf_len < 0 || out_len < 0) {
    return -1;
  }
  coax_rv_u8 buf = { buf_ptr, (int64_t)buf_len };
  coax_v_s32 out = { out_ptr, (int64_t)out_len };
  return secret_scrub_scan_flat(buf, out);
}
