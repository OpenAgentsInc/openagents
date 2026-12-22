/* Freestanding Wasm32 C11 ABI bridge for runtime/local/kernels/explorer-conservation.coax (#15018). */
#include "explorer-conservation.h"

_Noreturn void coax_os_trap(const char *file, int32_t line, const char *what) {
  (void)file;
  (void)line;
  (void)what;
  __builtin_trap();
}

__attribute__((export_name("coax_explorer_conservation_verify")))
int32_t coax_explorer_conservation_verify_wasm(const int64_t *args_ptr, int32_t args_len) {
  if (args_len < 0) {
    return -1;
  }
  coax_rv_s64 args = { args_ptr, (int64_t)args_len };
  return (int32_t)explorer_conservation_verify_flat(args);
}
