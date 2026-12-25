// Firm reason: 6 (thin C11 JNI wrapper forwarding CoalesceEdgeNative.kt into #authority Coax Generated/{coalesce_core,edge_decoder_policy}.c and mobile-pq4a-decode.c; #15081).
#include <jni.h>
#include <pthread.h>
#include <stdbool.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#include "coalesce_core.h"
#include "edge_decoder_policy.h"
#include "../../../../../../../vendor/psionic/psionic/platform/mobile-pq4a-decode.c"

static coax_string cej_jstr_open(JNIEnv *env, jstring jstr, const char **out_chars) {
  if (jstr == NULL) {
    *out_chars = NULL;
    return (coax_string){"", 0};
  }
  const char *cstr = (*env)->GetStringUTFChars(env, jstr, NULL);
  *out_chars = cstr;
  if (cstr == NULL) return (coax_string){"", 0};
  return (coax_string){cstr, (int64_t)strlen(cstr)};
}

static void cej_jstr_close(JNIEnv *env, jstring jstr, const char *chars) {
  if (jstr != NULL && chars != NULL) {
    (*env)->ReleaseStringUTFChars(env, jstr, chars);
  }
}

static coax_rv_u8 cej_ru8_open(JNIEnv *env, jbyteArray arr, jbyte **out_elems) {
  static const uint8_t dummy = 0;
  if (arr == NULL) {
    *out_elems = NULL;
    return (coax_rv_u8){&dummy, 0};
  }
  jsize len = (*env)->GetArrayLength(env, arr);
  if (len <= 0) {
    *out_elems = NULL;
    return (coax_rv_u8){&dummy, 0};
  }
  jbyte *elems = (*env)->GetByteArrayElements(env, arr, NULL);
  *out_elems = elems;
  if (elems == NULL) return (coax_rv_u8){&dummy, 0};
  return (coax_rv_u8){(const uint8_t *)elems, (int64_t)len};
}

static coax_v_u8 cej_u8_open(JNIEnv *env, jbyteArray arr, jbyte **out_elems) {
  static uint8_t dummy = 0;
  if (arr == NULL) {
    *out_elems = NULL;
    return (coax_v_u8){&dummy, 0};
  }
  jsize len = (*env)->GetArrayLength(env, arr);
  if (len <= 0) {
    *out_elems = NULL;
    return (coax_v_u8){&dummy, 0};
  }
  jbyte *elems = (*env)->GetByteArrayElements(env, arr, NULL);
  *out_elems = elems;
  if (elems == NULL) return (coax_v_u8){&dummy, 0};
  return (coax_v_u8){(uint8_t *)elems, (int64_t)len};
}

static void cej_bytes_close(JNIEnv *env, jbyteArray arr, jbyte *elems) {
  if (arr != NULL && elems != NULL) {
    (*env)->ReleaseByteArrayElements(env, arr, elems, JNI_ABORT);
  }
}

JNIEXPORT jbyteArray JNICALL
Java_com_openagents_psioniccode_CoalesceEdgeNative_nativeSchemaId(JNIEnv *env, jobject thiz) {
  (void)thiz;
  coax_string s = edp_schema_id();
  jsize len = s.count > 0 ? (jsize)s.count : 0;
  jbyteArray out = (*env)->NewByteArray(env, len);
  if (out != NULL && len > 0) {
    (*env)->SetByteArrayRegion(env, out, 0, len, (const jbyte *)s.data);
  }
  return out;
}

JNIEXPORT jboolean JNICALL
Java_com_openagents_psioniccode_CoalesceEdgeNative_nativeAdmitPackSize(
    JNIEnv *env,
    jobject thiz,
    jlong packBytes,
    jlong pleMmapBytes
) {
  (void)env;
  (void)thiz;
  return edp_admit_pack_size((int64_t)packBytes, (int64_t)pleMmapBytes) ? JNI_TRUE : JNI_FALSE;
}

static const uint8_t k_cej_release_pubkey32[32] = {
    0x3f, 0xdb, 0x2d, 0x79, 0xab, 0x13, 0x29, 0x1c,
    0x7a, 0x82, 0xbf, 0x50, 0x42, 0x56, 0xda, 0x87,
    0x89, 0x17, 0x9b, 0x5e, 0xda, 0x02, 0x1d, 0xb0,
    0x2c, 0x72, 0xc0, 0x2f, 0xe4, 0xf1, 0xc1, 0xa9
};

JNIEXPORT jboolean JNICALL
Java_com_openagents_psioniccode_CoalesceEdgeNative_nativePmuAdmitAssetPath(
    JNIEnv *env,
    jobject thiz,
    jstring relPath
) {
  (void)thiz;
  const char *p_chars = NULL;
  coax_string p_s = cej_jstr_open(env, relPath, &p_chars);
  bool ok = coalesce_pmu_path_safe(p_s);
  cej_jstr_close(env, relPath, p_chars);
  return ok ? JNI_TRUE : JNI_FALSE;
}

JNIEXPORT jint JNICALL
Java_com_openagents_psioniccode_CoalesceEdgeNative_nativePmuSelectBootSlot(
    JNIEnv *env,
    jobject thiz,
    jlong embeddedGen,
    jlong activeGen,
    jlong stagedGen,
    jlong stagedStrikes,
    jlong quarantinedGen
) {
  (void)env;
  (void)thiz;
  return (jint)coalesce_pmu_select_boot_slot(
      (int64_t)embeddedGen,
      (int64_t)activeGen,
      (int64_t)stagedGen,
      (int64_t)stagedStrikes,
      (int64_t)quarantinedGen
  );
}

JNIEXPORT jboolean JNICALL
Java_com_openagents_psioniccode_CoalesceEdgeNative_nativePmuCanApplySafeBoundary(
    JNIEnv *env,
    jobject thiz,
    jboolean voiceActive,
    jboolean turnActive,
    jboolean approvalPending,
    jboolean psb1SavedOrNoDraft
) {
  (void)env;
  (void)thiz;
  return coalesce_pmu_can_apply_safe_boundary(
      voiceActive == JNI_TRUE,
      turnActive == JNI_TRUE,
      approvalPending == JNI_TRUE,
      psb1SavedOrNoDraft == JNI_TRUE
  ) ? JNI_TRUE : JNI_FALSE;
}

JNIEXPORT jboolean JNICALL
Java_com_openagents_psioniccode_CoalesceEdgeNative_nativePmuVerifyManifest(
    JNIEnv *env,
    jobject thiz,
    jbyteArray pubkey32OrNull,
    jbyteArray canonicalMsg,
    jbyteArray sig64,
    jstring manifestFp,
    jstring hostFp,
    jlong generation,
    jlong embeddedGen,
    jlong activeGen,
    jlong quarantinedGen,
    jstring pathsNewlineSep
) {
  (void)thiz;
  jbyte *pk_e = NULL;
  jbyte *m_e = NULL;
  jbyte *s_e = NULL;
  const char *mfp_c = NULL;
  const char *hfp_c = NULL;
  const char *paths_c = NULL;

  coax_v_u8 m_s = cej_u8_open(env, canonicalMsg, &m_e);
  coax_v_u8 s_s = cej_u8_open(env, sig64, &s_e);
  coax_string mfp_s = cej_jstr_open(env, manifestFp, &mfp_c);
  coax_string hfp_s = cej_jstr_open(env, hostFp, &hfp_c);
  coax_string paths_s = cej_jstr_open(env, pathsNewlineSep, &paths_c);

  bool ok = false;
  if (pubkey32OrNull != NULL) {
    coax_v_u8 pk_s = cej_u8_open(env, pubkey32OrNull, &pk_e);
    ok = coalesce_pmu_verify_manifest_with_key(
        pk_s,
        m_s,
        s_s,
        mfp_s,
        hfp_s,
        (int64_t)generation,
        (int64_t)embeddedGen,
        (int64_t)activeGen,
        (int64_t)quarantinedGen,
        paths_s
    );
    cej_bytes_close(env, pubkey32OrNull, pk_e);
  } else {
    ok = coalesce_pmu_verify_manifest(
        m_s,
        s_s,
        mfp_s,
        hfp_s,
        (int64_t)generation,
        (int64_t)embeddedGen,
        (int64_t)activeGen,
        (int64_t)quarantinedGen,
        paths_s
    );
  }

  cej_jstr_close(env, pathsNewlineSep, paths_c);
  cej_jstr_close(env, hostFp, hfp_c);
  cej_jstr_close(env, manifestFp, mfp_c);
  cej_bytes_close(env, sig64, s_e);
  cej_bytes_close(env, canonicalMsg, m_e);
  return ok ? JNI_TRUE : JNI_FALSE;
}

JNIEXPORT jboolean JNICALL
Java_com_openagents_psioniccode_CoalesceEdgeNative_nativeVerifyReleaseEd25519(
    JNIEnv *env,
    jobject thiz,
    jbyteArray msg,
    jbyteArray sig64
) {
  (void)thiz;
  jbyte *m_e = NULL;
  jbyte *s_e = NULL;
  coax_v_u8 m_s = cej_u8_open(env, msg, &m_e);
  coax_v_u8 s_s = cej_u8_open(env, sig64, &s_e);
  coax_v_u8 pk_s = {(uint8_t *)(uintptr_t)k_cej_release_pubkey32, 32};
  bool ok = coalesce_pmu_ed25519_verify(pk_s, m_s, s_s);
  cej_bytes_close(env, sig64, s_e);
  cej_bytes_close(env, msg, m_e);
  return ok ? JNI_TRUE : JNI_FALSE;
}

JNIEXPORT jboolean JNICALL
Java_com_openagents_psioniccode_CoalesceEdgeNative_nativePmuAdmitAsset(
    JNIEnv *env,
    jobject thiz,
    jstring relPath,
    jbyteArray rawBytes
) {
  (void)thiz;
  const char *p_chars = NULL;
  jbyte *b_elems = NULL;
  coax_string p_s = cej_jstr_open(env, relPath, &p_chars);
  coax_rv_u8 b_s = cej_ru8_open(env, rawBytes, &b_elems);
  bool ok = coalesce_pmu_admit_asset(p_s, b_s);
  cej_bytes_close(env, rawBytes, b_elems);
  cej_jstr_close(env, relPath, p_chars);
  return ok ? JNI_TRUE : JNI_FALSE;
}

JNIEXPORT jboolean JNICALL
Java_com_openagents_psioniccode_CoalesceEdgeNative_nativePmuHasExecMagic(
    JNIEnv *env,
    jobject thiz,
    jbyteArray rawBytes
) {
  (void)thiz;
  jbyte *b_elems = NULL;
  coax_rv_u8 b_s = cej_ru8_open(env, rawBytes, &b_elems);
  bool ok = coalesce_pmu_has_exec_magic(b_s);
  cej_bytes_close(env, rawBytes, b_elems);
  return ok ? JNI_TRUE : JNI_FALSE;
}

JNIEXPORT jlong JNICALL
Java_com_openagents_psioniccode_CoalesceEdgeNative_nativePsb1Fnv1a64(
    JNIEnv *env,
    jobject thiz,
    jbyteArray payload
) {
  (void)thiz;
  jbyte *b_elems = NULL;
  coax_rv_u8 b_s = cej_ru8_open(env, payload, &b_elems);
  uint64_t h = coalesce_psb1_fnv1a64(b_s);
  cej_bytes_close(env, payload, b_elems);
  return (jlong)h;
}

JNIEXPORT jboolean JNICALL
Java_com_openagents_psioniccode_CoalesceEdgeNative_nativePsb1VerifyEnvelope(
    JNIEnv *env,
    jobject thiz,
    jbyteArray envelope
) {
  (void)thiz;
  jbyte *b_elems = NULL;
  coax_rv_u8 b_s = cej_ru8_open(env, envelope, &b_elems);
  bool ok = coalesce_psb1_verify_envelope(b_s);
  cej_bytes_close(env, envelope, b_elems);
  return ok ? JNI_TRUE : JNI_FALSE;
}

JNIEXPORT jboolean JNICALL
Java_com_openagents_psioniccode_CoalesceEdgeNative_nativeEd25519Verify(
    JNIEnv *env,
    jobject thiz,
    jbyteArray pubkey32,
    jbyteArray msg,
    jbyteArray sig64
) {
  (void)thiz;
  jbyte *pk_e = NULL;
  jbyte *m_e = NULL;
  jbyte *s_e = NULL;
  coax_v_u8 pk_s = cej_u8_open(env, pubkey32, &pk_e);
  coax_v_u8 m_s = cej_u8_open(env, msg, &m_e);
  coax_v_u8 s_s = cej_u8_open(env, sig64, &s_e);
  bool ok = coalesce_pmu_ed25519_verify(pk_s, m_s, s_s);
  cej_bytes_close(env, sig64, s_e);
  cej_bytes_close(env, msg, m_e);
  cej_bytes_close(env, pubkey32, pk_e);
  return ok ? JNI_TRUE : JNI_FALSE;
}

JNIEXPORT jintArray JNICALL
Java_com_openagents_psioniccode_CoalesceEdgeNative_nativeEvalHealthWindow(
    JNIEnv *env,
    jobject thiz,
    jlong embeddedGen,
    jlong activeGen,
    jlong stagedGen,
    jlong prevStrikes,
    jlong quarantinedGen,
    jboolean bootInteractive,
    jboolean wgslCompileOk,
    jlong elapsedMs
) {
  (void)thiz;
  coax_t_OtaHealthEval r = coalesce_pmu_eval_health_window(
      (int64_t)embeddedGen,
      (int64_t)activeGen,
      (int64_t)stagedGen,
      (int64_t)prevStrikes,
      (int64_t)quarantinedGen,
      bootInteractive == JNI_TRUE,
      wgslCompileOk == JNI_TRUE,
      (int64_t)elapsedMs
  );
  jint vals[5] = {
      r.promoted ? 1 : 0,
      r.rolled_back ? 1 : 0,
      r.quarantined ? 1 : 0,
      (jint)r.next_strikes,
      (jint)r.selected_slot
  };
  jintArray out = (*env)->NewIntArray(env, 5);
  if (out != NULL) {
    (*env)->SetIntArrayRegion(env, out, 0, 5, vals);
  }
  return out;
}

JNIEXPORT jstring JNICALL
Java_com_openagents_psioniccode_CoalesceEdgeNative_nativeSha256File(
    JNIEnv *env,
    jobject thiz,
    jstring filePath
) {
  (void)thiz;
  const char *p_chars = NULL;
  (void)cej_jstr_open(env, filePath, &p_chars);
  char hex[65];
  int64_t bytes = 0;
  bool ok = (p_chars != NULL) ? mpd_sha256_file_hex(p_chars, hex, &bytes) : false;
  cej_jstr_close(env, filePath, p_chars);
  if (!ok) return NULL;
  return (*env)->NewStringUTF(env, hex);
}

#define CEJ_MAX_DECODERS 8
static pthread_mutex_t g_cej_mu = PTHREAD_MUTEX_INITIALIZER;
static mpd_decoder_t *g_cej_decoders[CEJ_MAX_DECODERS];

JNIEXPORT jlong JNICALL
Java_com_openagents_psioniccode_CoalesceEdgeNative_nativeOpenDecoder(
    JNIEnv *env,
    jobject thiz,
    jstring packPath,
    jstring optionalPlePath,
    jlong explicitPleBytes,
    jlong availableJetsamBytes,
    jlong workingSetBytes,
    jlong reserveBytes,
    jlong kvBytesPerToken,
    jlong requestedCtxTokens,
    jlong thermalState,
    jboolean sha256Verified,
    jboolean manifestSigVerified
) {
  (void)thiz;
  const char *p_chars = NULL;
  const char *ple_chars = NULL;
  (void)cej_jstr_open(env, packPath, &p_chars);
  (void)cej_jstr_open(env, optionalPlePath, &ple_chars);

  mpd_pack_info_t info;
  if (p_chars == NULL || !mpd_inspect_pack(p_chars, (int64_t)explicitPleBytes, &info) || !info.valid) {
    cej_jstr_close(env, optionalPlePath, ple_chars);
    cej_jstr_close(env, packPath, p_chars);
    return 0;
  }
  int64_t ple_b = info.ple_mmap_bytes;
  if (ple_chars != NULL && ple_chars[0] != '\0') {
    struct stat pst;
    if (stat(ple_chars, &pst) == 0 && pst.st_size > 0) {
      ple_b = (int64_t)pst.st_size;
    }
  }
  int64_t total_pack = info.trunk_gpu_bytes + ple_b;
  coax_t_EdgeDecoderAdmission adm = edp_admit_edge_decoder_load(
      (int64_t)availableJetsamBytes,
      (int64_t)workingSetBytes,
      (int64_t)reserveBytes,
      total_pack,
      info.trunk_gpu_bytes,
      ple_b,
      (int64_t)kvBytesPerToken,
      (int64_t)requestedCtxTokens,
      (int64_t)thermalState,
      sha256Verified == JNI_TRUE,
      manifestSigVerified == JNI_TRUE
  );
  if (!adm.admitted) {
    cej_jstr_close(env, optionalPlePath, ple_chars);
    cej_jstr_close(env, packPath, p_chars);
    return 0;
  }

  int64_t est_layers = info.n_layers >= 1 ? (int64_t)info.n_layers : 24;
  int64_t est_head_kv = info.n_head_kv >= 1 ? (int64_t)info.n_head_kv : 2;
  int64_t est_embd = info.n_embd >= 64 ? (int64_t)info.n_embd : 1024;
  int64_t est_ctx = adm.max_safe_ctx_tokens >= 64 ? (int64_t)adm.max_safe_ctx_tokens : 256;
  coax_t_Qwen4MemEstimate q4_est = q4_mobile_edge_estimate(
      info.trunk_gpu_bytes >= 1 ? info.trunk_gpu_bytes : 1,
      ple_b >= 0 ? ple_b : 0,
      est_ctx,
      1, // QWEN4_KV_Q8_0
      est_layers,
      est_head_kv,
      128,
      est_embd,
      151936
  );
  coax_t_Q4MobileEdgeVerdict q4_verdict = q4_mobile_edge_admit(
      q4_est,
      (int64_t)availableJetsamBytes,
      (int64_t)workingSetBytes
  );
  if (!q4_verdict.admitted || q4_verdict.device_gpu_bytes > adm.safe_budget_bytes) {
    cej_jstr_close(env, optionalPlePath, ple_chars);
    cej_jstr_close(env, packPath, p_chars);
    return 0;
  }
  int64_t admitted_dirty = adm.dirty_gpu_bytes >= q4_verdict.device_gpu_bytes
      ? adm.dirty_gpu_bytes
      : q4_verdict.device_gpu_bytes;

  mpd_decoder_t *dec = mpd_open_decoder(
      p_chars,
      ple_chars,
      (int64_t)explicitPleBytes,
      admitted_dirty,
      adm.safe_budget_bytes,
      adm.max_safe_ctx_tokens
  );
  cej_jstr_close(env, optionalPlePath, ple_chars);
  cej_jstr_close(env, packPath, p_chars);
  if (dec == NULL) return 0;

  pthread_mutex_lock(&g_cej_mu);
  int64_t handle = 0;
  for (int i = 0; i < CEJ_MAX_DECODERS; i++) {
    if (g_cej_decoders[i] == NULL) {
      g_cej_decoders[i] = dec;
      handle = (int64_t)(i + 1);
      break;
    }
  }
  pthread_mutex_unlock(&g_cej_mu);
  if (handle == 0) {
    mpd_close_decoder(dec);
  }
  return (jlong)handle;
}

JNIEXPORT void JNICALL
Java_com_openagents_psioniccode_CoalesceEdgeNative_nativeCloseDecoder(
    JNIEnv *env,
    jobject thiz,
    jlong handle
) {
  (void)env;
  (void)thiz;
  if (handle < 1 || handle > CEJ_MAX_DECODERS) return;
  pthread_mutex_lock(&g_cej_mu);
  mpd_decoder_t *dec = g_cej_decoders[handle - 1];
  g_cej_decoders[handle - 1] = NULL;
  pthread_mutex_unlock(&g_cej_mu);
  if (dec != NULL) {
    mpd_close_decoder(dec);
  }
}

JNIEXPORT jstring JNICALL
Java_com_openagents_psioniccode_CoalesceEdgeNative_nativeGetDecoderStatsJson(
    JNIEnv *env,
    jobject thiz,
    jlong handle
) {
  (void)thiz;
  if (handle < 1 || handle > CEJ_MAX_DECODERS) return NULL;
  pthread_mutex_lock(&g_cej_mu);
  mpd_decoder_t *dec = g_cej_decoders[handle - 1];
  mpd_decoder_stats_t s;
  if (dec != NULL) {
    mpd_get_stats(dec, &s);
  }
  pthread_mutex_unlock(&g_cej_mu);
  if (dec == NULL) return NULL;

  char json[512];
  snprintf(
      json,
      sizeof(json),
      "{\"loaded\":true,\"containerKind\":%d,\"quantFormat\":%d,\"packBytes\":%lld,"
      "\"dirtyGpuBytes\":%lld,\"wiredGpuPleBytes\":%lld,\"cpuLazyPleMmapBytes\":%lld,"
      "\"safeBudgetBytes\":%lld,\"maxSafeCtxTokens\":%d,\"bgFgCycles\":%lld,"
      "\"gpuKillCount\":%lld,\"lastDrainMs\":%lld,\"maxDrainMs\":%lld,"
      "\"parameterCount\":%lld,\"arch\":\"%s\"}",
      (int)s.container_kind,
      (int)s.quant_format,
      (long long)s.pack_bytes,
      (long long)s.dirty_gpu_bytes,
      (long long)s.wired_gpu_ple_bytes,
      (long long)s.cpu_lazy_ple_mmap_bytes,
      (long long)s.safe_budget_bytes,
      (int)s.max_safe_ctx_tokens,
      (long long)s.bg_fg_cycles,
      (long long)s.gpu_kill_count,
      (long long)s.last_drain_ms,
      (long long)s.max_drain_ms,
      (long long)s.parameter_count,
      s.arch
  );
  return (*env)->NewStringUTF(env, json);
}

JNIEXPORT jlong JNICALL
Java_com_openagents_psioniccode_CoalesceEdgeNative_nativeDrainBackground(
    JNIEnv *env,
    jobject thiz,
    jlong handle
) {
  (void)env;
  (void)thiz;
  if (handle < 1 || handle > CEJ_MAX_DECODERS) return -1;
  pthread_mutex_lock(&g_cej_mu);
  mpd_decoder_t *dec = g_cej_decoders[handle - 1];
  int64_t drain_ms = -1;
  bool ok = dec != NULL ? mpd_drain_background(dec, &drain_ms) : false;
  pthread_mutex_unlock(&g_cej_mu);
  if (!ok || !edp_admit_bg_drain(drain_ms, 0)) return -1;
  return (jlong)drain_ms;
}

JNIEXPORT jboolean JNICALL
Java_com_openagents_psioniccode_CoalesceEdgeNative_nativeResumeForeground(
    JNIEnv *env,
    jobject thiz,
    jlong handle
) {
  (void)env;
  (void)thiz;
  if (handle < 1 || handle > CEJ_MAX_DECODERS) return JNI_FALSE;
  pthread_mutex_lock(&g_cej_mu);
  mpd_decoder_t *dec = g_cej_decoders[handle - 1];
  bool ok = dec != NULL ? mpd_resume_foreground(dec) : false;
  pthread_mutex_unlock(&g_cej_mu);
  return ok ? JNI_TRUE : JNI_FALSE;
}

JNIEXPORT jstring JNICALL
Java_com_openagents_psioniccode_CoalesceEdgeNative_nativeSummarizeDiff(
    JNIEnv *env,
    jobject thiz,
    jlong handle,
    jstring diffText
) {
  (void)thiz;
  if (handle < 1 || handle > CEJ_MAX_DECODERS || diffText == NULL) return NULL;
  const char *d_chars = NULL;
  coax_string d_s = cej_jstr_open(env, diffText, &d_chars);
  char buf[512];
  int64_t ple_rows = 0;
  pthread_mutex_lock(&g_cej_mu);
  mpd_decoder_t *dec = g_cej_decoders[handle - 1];
  size_t n = (dec != NULL && d_chars != NULL)
      ? mpd_summarize_diff(dec, d_chars, (size_t)d_s.count, buf, sizeof(buf), &ple_rows)
      : 0u;
  pthread_mutex_unlock(&g_cej_mu);
  cej_jstr_close(env, diffText, d_chars);
  if (n == 0u) return NULL;
  return (*env)->NewStringUTF(env, buf);
}
