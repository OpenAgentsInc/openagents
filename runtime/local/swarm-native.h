/* Firm reason: 5 (thin non-blocking stdin poll, stdout flush, and streaming file SHA-256 C bridge for openagents-swarm) */
#ifndef OPENAGENTS_SWARM_NATIVE_H
#define OPENAGENTS_SWARM_NATIVE_H
#include <stdint.h>
#ifdef COAX_coax_v_u8_DEFINED
#ifndef COAX_SCHEMA_coax_v_u8_31343a636f61782d632d747970652d7631343a76696577393a636f61785f765f7538323a3136313a38373a75696e74385f74
#error "incompatible Coax C type coax_v_u8"
#endif
#else
#define COAX_coax_v_u8_DEFINED
#define COAX_SCHEMA_coax_v_u8_31343a636f61782d632d747970652d7631343a76696577393a636f61785f765f7538323a3136313a38373a75696e74385f74
typedef struct {uint8_t *data;int64_t count;} coax_v_u8;
#endif
#ifdef __cplusplus
extern "C" {
#endif
int64_t cxswarm_stdin_line(coax_v_u8 out, int64_t wait_ms);
int64_t cxswarm_flush_stdout(void);
int64_t cxswarm_sha256_path(coax_v_u8 path, coax_v_u8 out32);
int64_t cxswarm_lstat_regular_owned(coax_v_u8 path);
int64_t cxswarm_realpath(coax_v_u8 path, coax_v_u8 out);
int64_t cxswarm_symlink(coax_v_u8 target, coax_v_u8 link_path);
int64_t cxswarm_unix_now_s(void);
#ifdef __cplusplus
}
#endif
#endif
