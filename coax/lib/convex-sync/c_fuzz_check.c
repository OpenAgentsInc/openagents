/* Native C11 ASan/UBSan ABI & adversarial frame fuzz harness for coax/lib/convex-sync/ (#14160). */
#include <assert.h>
#include <stdbool.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#include "convex_sync.h"

static coax_string S(const char *lit) {
  return (coax_string){ .data = lit, .count = (int64_t)strlen(lit) };
}

static coax_v_u8 V8(uint8_t *buf, int64_t n) {
  return (coax_v_u8){ .data = buf, .count = n };
}

static uint64_t xorshift64(uint64_t *st) {
  uint64_t x = *st;
  x ^= x << 13;
  x ^= x >> 7;
  x ^= x << 17;
  *st = x;
  return x;
}

static void test_abi_golden(void) {
  uint8_t ts_b64[16];
  int64_t n = cxs_c_u64_to_b64(72623859790382856ULL, V8(ts_b64, sizeof(ts_b64)));
  assert(n == 12 && memcmp(ts_b64, "CAcGBQQDAgE=", 12) == 0);

  uint64_t decoded = 0;
  coax_v_u64 vts = { .data = &decoded, .count = 1 };
  assert(cxs_c_b64_to_u64((coax_string){ .data = (const char *)ts_b64, .count = 12 }, vts));
  assert(decoded == 72623859790382856ULL);

  uint8_t ws[512];
  n = cxs_c_ws_url(S("https://convex-staging.openagents.com"), false, V8(ws, sizeof(ws)));
  const char *want_ws = "wss://convex-staging.openagents.com/api/1.45.0/sync";
  assert(n == (int64_t)strlen(want_ws) && memcmp(ws, want_ws, (size_t)n) == 0);

  coax_t_CxsSyncToken tok;
  memset(&tok, 0, sizeof(tok));
  coax_v_t_CxsSyncToken vtok = { .data = &tok, .count = 1 };
  const char *tok_json = "{\"token\":\"eyJ.eyJ.sig\",\"deploymentUrl\":\"https://convex-staging.openagents.com\",\"account\":\"acct_01\",\"expiresAt\":1800000000}";
  assert(cxs_c_sync_token_read(S(tok_json), 1799999000, false, vtok));
  assert(tok.token_n == 11 && tok.expires_at == 1800000000);

  coax_t_CxsSession *sess = (coax_t_CxsSession *)calloc(1, sizeof(coax_t_CxsSession));
  assert(sess != NULL);
  coax_v_t_CxsSession vs = { .data = sess, .count = 1 };
  assert(cxs_c_session_init(vs, S("550e8400-e29b-41d4-a716-446655440000")) == 0);
  assert(cxs_c_session_set_auth(vs, 1, S("eyJ.eyJ.sig")) == 0);

  int64_t qid = -1, rid = -1, kind = 0;
  coax_v_s64 vq = { .data = &qid, .count = 1 };
  coax_v_s64 vr = { .data = &rid, .count = 1 };
  coax_v_s64 vk = { .data = &kind, .count = 1 };
  assert(cxs_c_session_subscribe(vs, S("conversations:list"), S("{\"limit\":20}"), vq) == 0 && qid == 0);
  assert(cxs_c_session_mutation(vs, S("conversations:send"), S("{\"text\":\"hi\"}"), vr) == 0 && rid == 0);
  assert(cxs_c_session_on_connected(vs, 1000) == 0);

  uint8_t out[4096];
  assert(cxs_c_session_pop_frame(vs, V8(out, sizeof(out) - 1), vk) > 0 && kind == 1); /* Connect */
  assert(cxs_c_session_pop_frame(vs, V8(out, sizeof(out) - 1), vk) > 0 && kind == 2); /* Authenticate */
  assert(cxs_c_session_pop_frame(vs, V8(out, sizeof(out) - 1), vk) > 0 && kind == 3); /* FullQuerySet */
  assert(cxs_c_session_pop_frame(vs, V8(out, sizeof(out) - 1), vk) > 0 && kind == 6); /* Mutation */
  assert(cxs_c_session_pop_frame(vs, V8(out, sizeof(out) - 1), vk) == 0);

  uint8_t chunk_buf[4096];
  const char *tr = "{\"type\":\"Transition\",\"startVersion\":{\"querySet\":0,\"ts\":\"AAAAAAAAAAA=\",\"identity\":0},\"endVersion\":{\"querySet\":1,\"ts\":\"CAcGBQQDAgE=\",\"identity\":1},\"modifications\":[{\"type\":\"QueryUpdated\",\"queryId\":0,\"value\":[],\"journal\":\"c1\"}]}";
  assert(cxs_c_session_on_frame(vs, S(tr), 65536, V8(chunk_buf, sizeof(chunk_buf)), vk) == 0 && kind == 1);
  assert(sess->has_max_ts && sess->max_observed_ts == 72623859790382856ULL);

  /* Reconnect replay preserves sessionId, maxObservedTimestamp, query journal, and in-flight mutation */
  assert(cxs_c_session_on_disconnected(vs, S("drop")) == 0);
  assert(cxs_c_session_on_connected(vs, 2000) == 0);
  n = cxs_c_session_pop_frame(vs, V8(out, sizeof(out) - 1), vk);
  assert(n > 0 && kind == 1);
  out[n] = '\0';
  assert(strstr((const char *)out, "CAcGBQQDAgE=") != NULL);

  free(sess);
}

static void test_fuzz_5000_frames(void) {
  static const char *seeds[] = {
    "{\"type\":\"Transition\",\"startVersion\":{\"querySet\":0,\"ts\":\"AAAAAAAAAAA=\",\"identity\":0},\"endVersion\":{\"querySet\":1,\"ts\":\"AQAAAAAAAAA=\",\"identity\":0},\"modifications\":[{\"type\":\"QueryUpdated\",\"queryId\":0,\"value\":{\"k\":\"v\"},\"journal\":\"j\"}]}",
    "{\"type\":\"TransitionChunk\",\"chunk\":\"{\\\"type\\\":\\\"Transition\\\"\",\"partNumber\":0,\"totalParts\":2,\"transitionId\":\"t1\"}",
    "{\"type\":\"MutationResponse\",\"requestId\":0,\"success\":true,\"result\":42,\"ts\":\"AQAAAAAAAAA=\"}",
    "{\"type\":\"ActionResponse\",\"requestId\":1,\"success\":false,\"result\":\"err\",\"errorData\":{\"a\":1}}",
    "{\"type\":\"AuthError\",\"error\":\"expired\",\"baseVersion\":0,\"authUpdateAttempted\":true}",
    "{\"type\":\"FatalError\",\"error\":\"fatal\"}",
    "{\"type\":\"Ping\"}"
  };
  const size_t nseeds = sizeof(seeds) / sizeof(seeds[0]);

  coax_t_CxsSession *sess = (coax_t_CxsSession *)calloc(1, sizeof(coax_t_CxsSession));
  assert(sess != NULL);
  coax_v_t_CxsSession vs = { .data = sess, .count = 1 };
  assert(cxs_c_session_init(vs, S("550e8400-e29b-41d4-a716-446655440000")) == 0);
  assert(cxs_c_session_on_connected(vs, 100) == 0);

  uint8_t chunk_buf[4096];
  uint8_t scratch[1024];
  uint64_t rng = 0x5eed14160ULL;
  int64_t kind = 0;
  coax_v_s64 vk = { .data = &kind, .count = 1 };

  for (int iter = 0; iter < 5000; iter++) {
    const char *base = seeds[xorshift64(&rng) % nseeds];
    size_t len = strlen(base);
    assert(len < sizeof(scratch));
    memcpy(scratch, base, len);
    int mode = (int)(xorshift64(&rng) % 4);
    if (mode == 0 && len > 0) {
      /* random truncation */
      len = (size_t)(xorshift64(&rng) % len);
    } else if (mode == 1) {
      /* 1..4 random byte mutations */
      int flips = 1 + (int)(xorshift64(&rng) % 4);
      for (int f = 0; f < flips; f++) {
        scratch[xorshift64(&rng) % len] = (uint8_t)(xorshift64(&rng) & 0xff);
      }
    } else if (mode == 2) {
      /* pure random bytes */
      len = (size_t)(xorshift64(&rng) % 256);
      for (size_t j = 0; j < len; j++) scratch[j] = (uint8_t)(xorshift64(&rng) & 0xff);
    }
    int64_t rc = cxs_c_session_on_frame(
      vs,
      (coax_string){ .data = (const char *)scratch, .count = (int64_t)len },
      65536,
      V8(chunk_buf, sizeof(chunk_buf)),
      vk
    );
    assert(rc >= 0 && rc <= 15);
    if (sess->state == 3) {
      /* Re-init after FatalError so fuzzing keeps exercising live transitions */
      assert(cxs_c_session_init(vs, S("550e8400-e29b-41d4-a716-446655440000")) == 0);
      assert(cxs_c_session_on_connected(vs, 100 + iter) == 0);
    }
  }
  free(sess);
}

int main(void) {
  test_abi_golden();
  test_fuzz_5000_frames();
  printf("convex-sync C11 ASan/UBSan ABI + 5000-frame fuzz check PASSED\n");
  return 0;
}
