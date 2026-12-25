#ifndef PSI_COAX_HOST_H
#define PSI_COAX_HOST_H

#include <stdint.h>

#ifdef COAX_coax_v_u8_DEFINED
#ifndef COAX_SCHEMA_coax_v_u8_31343a636f61782d632d747970652d7631343a76696577393a636f61785f765f7538323a3136313a38373a75696e74385f74
#error "incompatible Coax C type coax_v_u8"
#endif
#else
#define COAX_coax_v_u8_DEFINED
#define COAX_SCHEMA_coax_v_u8_31343a636f61782d632d747970652d7631343a76696577393a636f61785f765f7538323a3136313a38373a75696e74385f74
typedef struct {
  uint8_t *data;
  int64_t count;
} coax_v_u8;
#endif

#ifdef __cplusplus
extern "C" {
#endif

int64_t psi_host_argc(void);
int64_t psi_host_arg_copy(int64_t idx, coax_v_u8 dst);
int64_t psi_host_getenv_copy(coax_v_u8 name, coax_v_u8 dst);
int64_t psi_host_getcwd_copy(coax_v_u8 dst);

int64_t psi_host_mono_ns(void);
int64_t psi_host_wall_ms(void);
int64_t psi_host_now_iso8601(coax_v_u8 dst);
int64_t psi_host_max_rss_bytes(void);
int64_t psi_host_heap_blocks_in_use(void);

int64_t psi_host_write_fd(int64_t fd, coax_v_u8 data);
int64_t psi_host_path_kind(coax_v_u8 path);
int64_t psi_host_file_size(coax_v_u8 path);
int64_t psi_host_read_guarded(coax_v_u8 path, coax_v_u8 dst);
int64_t psi_host_read_owner_0600(coax_v_u8 path, coax_v_u8 dst);
int64_t psi_host_mmap_run(coax_v_u8 path, int64_t op_kind);
int64_t psi_host_export_alloc_run(int64_t cap_bytes, int64_t is_md, coax_v_u8 out_path);
int64_t psi_host_mkdir_all(coax_v_u8 path);
int64_t psi_host_write_file(coax_v_u8 path, coax_v_u8 data, int64_t append_flag, int64_t mode_octal);
int64_t psi_host_list_dir(coax_v_u8 dir, coax_v_u8 dst);

int64_t psi_host_loopback_connect(int64_t host_kind, int64_t port, int64_t timeout_ms);
int64_t psi_host_sock_send(int64_t fd, coax_v_u8 data);
int64_t psi_host_sock_recv(int64_t fd, coax_v_u8 dst, int64_t timeout_ms);
int64_t psi_host_sock_close(int64_t fd);

int64_t psi_host_sql_open(coax_v_u8 path, int64_t readonly_flag);
int64_t psi_host_sql_close(int64_t packed_db);
int64_t psi_host_sql_exec(int64_t packed_db, coax_v_u8 sql);
int64_t psi_host_sql_prepare(int64_t packed_db, coax_v_u8 sql);
int64_t psi_host_sql_bind_text(int64_t packed_stmt, int64_t idx1, coax_v_u8 val);
int64_t psi_host_sql_bind_int64(int64_t packed_stmt, int64_t idx1, int64_t val);
int64_t psi_host_sql_bind_double(int64_t packed_stmt, int64_t idx1, double val);
int64_t psi_host_sql_step(int64_t packed_stmt);
int64_t psi_host_sql_col_int64(int64_t packed_stmt, int64_t col0);
int64_t psi_host_sql_col_text(int64_t packed_stmt, int64_t col0, coax_v_u8 dst);
int64_t psi_host_sql_last_rowid(int64_t packed_db);
int64_t psi_host_sql_finalize(int64_t packed_stmt);

int64_t psi_host_tty_raw(int64_t on);
int64_t psi_host_tty_size(void);
int64_t psi_host_tty_poll_byte(int64_t timeout_ms);
int64_t psi_host_tty_watch_signals(uint64_t secret_cookie);
uint64_t psi_host_tty_take_winch_cookie(void);
int64_t psi_host_tty_take_stop_sig(void);

#ifdef __cplusplus
}
#endif

#endif
