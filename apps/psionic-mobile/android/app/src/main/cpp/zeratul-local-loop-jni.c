// Firm reason: 6 (thin C11 JNI wrapper forwarding PmcNativeBridge.kt / EdgeDecoderHost.kt into #authority Coax Generated/zeratul_local_loop.c; #15167).
#include <jni.h>
#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>
#include <stdlib.h>
#include <string.h>

#include "zeratul_local_loop.h"

typedef struct {
  coax_t_ZllLoopState inner;
  coax_t_ZllWorkingMemory wm;
} zll_jni_state_t;

typedef struct {
  jbyte *elems;
  jsize len;
} zll_utf8_pin_t;

static zll_utf8_pin_t zll_pin_bytes(JNIEnv *env, jbyteArray arr) {
  zll_utf8_pin_t pin = {NULL, 0};
  if (arr == NULL) return pin;
  pin.len = (*env)->GetArrayLength(env, arr);
  if (pin.len > 0) {
    pin.elems = (*env)->GetByteArrayElements(env, arr, NULL);
  }
  return pin;
}

static void zll_unpin_bytes(JNIEnv *env, jbyteArray arr, zll_utf8_pin_t pin) {
  if (arr != NULL && pin.elems != NULL) {
    (*env)->ReleaseByteArrayElements(env, arr, pin.elems, JNI_ABORT);
  }
}

static coax_string zll_as_coax_str(zll_utf8_pin_t pin) {
  if (pin.elems == NULL || pin.len <= 0) {
    return (coax_string){"", 0};
  }
  return (coax_string){(const char *)pin.elems, (int64_t)pin.len};
}

static jbyteArray zll_coax_str_to_jbytes(JNIEnv *env, coax_string s) {
  jsize len = s.count > 0 ? (jsize)s.count : 0;
  jbyteArray out = (*env)->NewByteArray(env, len);
  if (out != NULL && len > 0) {
    (*env)->SetByteArrayRegion(env, out, 0, len, (const jbyte *)s.data);
  }
  return out;
}

JNIEXPORT jlong JNICALL
Java_com_openagents_psioniccode_PmcNativeBridge_nativeZllCreateState(JNIEnv *env, jobject thiz) {
  (void)env;
  (void)thiz;
  zll_jni_state_t *st = (zll_jni_state_t *)calloc(1, sizeof(zll_jni_state_t));
  if (st == NULL) return 0;
  coax_v_t_ZllLoopState sv = {&st->inner, 1};
  zll_state_init(sv);
  coax_v_t_ZllWorkingMemory wv = {&st->wm, 1};
  zll_wm_init(wv);
  return (jlong)(uintptr_t)st;
}

JNIEXPORT void JNICALL
Java_com_openagents_psioniccode_PmcNativeBridge_nativeZllDestroyState(
    JNIEnv *env,
    jobject thiz,
    jlong handle
) {
  (void)env;
  (void)thiz;
  zll_jni_state_t *st = (zll_jni_state_t *)(uintptr_t)handle;
  free(st);
}

JNIEXPORT jint JNICALL
Java_com_openagents_psioniccode_PmcNativeBridge_nativeZllToolCount(JNIEnv *env, jobject thiz) {
  (void)env;
  (void)thiz;
  return (jint)zll_tool_count();
}

JNIEXPORT jint JNICALL
Java_com_openagents_psioniccode_PmcNativeBridge_nativeZllAllowedToolMask(
    JNIEnv *env,
    jobject thiz,
    jboolean hasRepoPack
) {
  (void)env;
  (void)thiz;
  return (jint)zll_allowed_tool_mask(hasRepoPack == JNI_TRUE);
}

JNIEXPORT jboolean JNICALL
Java_com_openagents_psioniccode_PmcNativeBridge_nativeZllToolIsCallable(
    JNIEnv *env,
    jobject thiz,
    jint toolId,
    jint allowedMask
) {
  (void)env;
  (void)thiz;
  return zll_tool_is_callable((int64_t)toolId, (uint32_t)allowedMask) ? JNI_TRUE : JNI_FALSE;
}

JNIEXPORT jboolean JNICALL
Java_com_openagents_psioniccode_PmcNativeBridge_nativeZllToolAcceptsRepoPath(
    JNIEnv *env,
    jobject thiz,
    jint toolId
) {
  (void)env;
  (void)thiz;
  return zll_tool_accepts_repo_path((int64_t)toolId) ? JNI_TRUE : JNI_FALSE;
}

JNIEXPORT jbyteArray JNICALL
Java_com_openagents_psioniccode_PmcNativeBridge_nativeZllToolName(
    JNIEnv *env,
    jobject thiz,
    jint toolId
) {
  (void)thiz;
  return zll_coax_str_to_jbytes(env, zll_tool_name((int64_t)toolId));
}

JNIEXPORT jint JNICALL
Java_com_openagents_psioniccode_PmcNativeBridge_nativeZllToolIdFromName(
    JNIEnv *env,
    jobject thiz,
    jbyteArray nameUtf8
) {
  (void)thiz;
  zll_utf8_pin_t pin = zll_pin_bytes(env, nameUtf8);
  int64_t id = zll_tool_id_from_name(zll_as_coax_str(pin));
  zll_unpin_bytes(env, nameUtf8, pin);
  return (jint)id;
}

JNIEXPORT jbyteArray JNICALL
Java_com_openagents_psioniccode_PmcNativeBridge_nativeZllToolMenuSummary(
    JNIEnv *env,
    jobject thiz,
    jint toolId
) {
  (void)thiz;
  return zll_coax_str_to_jbytes(env, zll_tool_menu_summary((int64_t)toolId));
}

JNIEXPORT jbyteArray JNICALL
Java_com_openagents_psioniccode_PmcNativeBridge_nativeZllToolSchemaJson(
    JNIEnv *env,
    jobject thiz,
    jint toolId
) {
  (void)thiz;
  return zll_coax_str_to_jbytes(env, zll_tool_schema_json((int64_t)toolId));
}

JNIEXPORT jlong JNICALL
Java_com_openagents_psioniccode_PmcNativeBridge_nativeZllFnv1a64(
    JNIEnv *env,
    jobject thiz,
    jbyteArray textUtf8
) {
  (void)thiz;
  zll_utf8_pin_t pin = zll_pin_bytes(env, textUtf8);
  uint64_t h = zll_fnv1a64(zll_as_coax_str(pin));
  zll_unpin_bytes(env, textUtf8, pin);
  return (jlong)h;
}

JNIEXPORT jintArray JNICALL
Java_com_openagents_psioniccode_PmcNativeBridge_nativeZllPlanRound(
    JNIEnv *env,
    jobject thiz,
    jlong handle,
    jint roundIdx,
    jint maxRounds,
    jint maxCtx,
    jint promptEstTokens,
    jboolean hasRepoPack,
    jint s1RouteClass,
    jint s1ActionId,
    jint s1ActionConfQ15
) {
  (void)thiz;
  zll_jni_state_t *st = (zll_jni_state_t *)(uintptr_t)handle;
  coax_t_ZllLoopState copy = st ? st->inner : (coax_t_ZllLoopState){0};
  coax_v_t_ZllLoopState sv = st ? (coax_v_t_ZllLoopState){&copy, 1} : (coax_v_t_ZllLoopState){NULL, 0};
  coax_t_ZllRoundPlan p = zll_plan_round_for_state(
      sv,
      (int64_t)roundIdx,
      (int64_t)maxRounds,
      (int64_t)maxCtx,
      (int64_t)promptEstTokens,
      hasRepoPack == JNI_TRUE,
      (int64_t)s1RouteClass,
      (int64_t)s1ActionId,
      (int64_t)s1ActionConfQ15
  );
  jint vals[5] = {
      (jint)p.mode,
      (jint)p.allowed_tool_mask,
      (jint)p.forced_tool_id,
      (jint)p.max_gen_tokens,
      (jint)p.compact_budget_chars
  };
  jintArray out = (*env)->NewIntArray(env, 5);
  if (out != NULL) {
    (*env)->SetIntArrayRegion(env, out, 0, 5, vals);
  }
  return out;
}

JNIEXPORT jint JNICALL
Java_com_openagents_psioniccode_PmcNativeBridge_nativeZllAdmitToolCall(
    JNIEnv *env,
    jobject thiz,
    jlong handle,
    jint toolId,
    jbyteArray argsJsonUtf8,
    jint allowedMask
) {
  (void)thiz;
  zll_jni_state_t *st = (zll_jni_state_t *)(uintptr_t)handle;
  if (st == NULL) return -1;
  zll_utf8_pin_t pin = zll_pin_bytes(env, argsJsonUtf8);
  uint64_t h = zll_fnv1a64(zll_as_coax_str(pin));
  zll_unpin_bytes(env, argsJsonUtf8, pin);
  coax_v_t_ZllLoopState sv = {&st->inner, 1};
  return (jint)zll_admit_tool_call(sv, (int64_t)toolId, h, (uint32_t)allowedMask);
}

JNIEXPORT jboolean JNICALL
Java_com_openagents_psioniccode_PmcNativeBridge_nativeZllRecordToolOutcome(
    JNIEnv *env,
    jobject thiz,
    jlong handle,
    jint toolId,
    jboolean ok
) {
  (void)env;
  (void)thiz;
  zll_jni_state_t *st = (zll_jni_state_t *)(uintptr_t)handle;
  if (st == NULL) return JNI_TRUE;
  coax_v_t_ZllLoopState sv = {&st->inner, 1};
  return zll_record_tool_outcome(sv, (int64_t)toolId, ok == JNI_TRUE) ? JNI_TRUE : JNI_FALSE;
}

JNIEXPORT jint JNICALL
Java_com_openagents_psioniccode_PmcNativeBridge_nativeZllWmEstimateTokens(
    JNIEnv *env,
    jobject thiz,
    jint byteLen
) {
  (void)env;
  (void)thiz;
  return (jint)zll_wm_estimate_tokens((int64_t)byteLen);
}

JNIEXPORT jint JNICALL
Java_com_openagents_psioniccode_PmcNativeBridge_nativeZllWmSetGoal(
    JNIEnv *env,
    jobject thiz,
    jlong handle,
    jbyteArray goalUtf8,
    jbyteArray repoCtxUtf8,
    jint roundIdx,
    jint maxRounds
) {
  (void)thiz;
  zll_jni_state_t *st = (zll_jni_state_t *)(uintptr_t)handle;
  if (st == NULL) return 0;
  zll_utf8_pin_t g_pin = zll_pin_bytes(env, goalUtf8);
  zll_utf8_pin_t r_pin = zll_pin_bytes(env, repoCtxUtf8);
  coax_v_t_ZllWorkingMemory wv = {&st->wm, 1};
  int64_t res = zll_wm_set_goal(
      wv,
      zll_as_coax_str(g_pin),
      zll_as_coax_str(r_pin),
      (int64_t)roundIdx,
      (int64_t)maxRounds
  );
  zll_unpin_bytes(env, repoCtxUtf8, r_pin);
  zll_unpin_bytes(env, goalUtf8, g_pin);
  return (jint)res;
}

JNIEXPORT jint JNICALL
Java_com_openagents_psioniccode_PmcNativeBridge_nativeZllWmUpsertFileSlot(
    JNIEnv *env,
    jobject thiz,
    jlong handle,
    jbyteArray pathUtf8,
    jint startLine,
    jint endLine,
    jint relevanceQ15,
    jbyteArray excerptUtf8
) {
  (void)thiz;
  zll_jni_state_t *st = (zll_jni_state_t *)(uintptr_t)handle;
  if (st == NULL) return 0;
  zll_utf8_pin_t p_pin = zll_pin_bytes(env, pathUtf8);
  zll_utf8_pin_t e_pin = zll_pin_bytes(env, excerptUtf8);
  coax_v_t_ZllWorkingMemory wv = {&st->wm, 1};
  int64_t res = zll_wm_upsert_file_slot(
      wv,
      zll_as_coax_str(p_pin),
      (int64_t)startLine,
      (int64_t)endLine,
      (int64_t)relevanceQ15,
      zll_as_coax_str(e_pin)
  );
  zll_unpin_bytes(env, excerptUtf8, e_pin);
  zll_unpin_bytes(env, pathUtf8, p_pin);
  return (jint)res;
}

JNIEXPORT jint JNICALL
Java_com_openagents_psioniccode_PmcNativeBridge_nativeZllWmRecordToolDigest(
    JNIEnv *env,
    jobject thiz,
    jlong handle,
    jint toolId,
    jint roundIdx,
    jboolean ok,
    jbyteArray labelUtf8,
    jbyteArray digestUtf8
) {
  (void)thiz;
  zll_jni_state_t *st = (zll_jni_state_t *)(uintptr_t)handle;
  if (st == NULL) return 0;
  zll_utf8_pin_t l_pin = zll_pin_bytes(env, labelUtf8);
  zll_utf8_pin_t d_pin = zll_pin_bytes(env, digestUtf8);
  coax_v_t_ZllWorkingMemory wv = {&st->wm, 1};
  int64_t res = zll_wm_record_tool_digest(
      wv,
      (int64_t)toolId,
      (int64_t)roundIdx,
      ok == JNI_TRUE,
      zll_as_coax_str(l_pin),
      zll_as_coax_str(d_pin)
  );
  zll_unpin_bytes(env, digestUtf8, d_pin);
  zll_unpin_bytes(env, labelUtf8, l_pin);
  return (jint)res;
}

JNIEXPORT jbyteArray JNICALL
Java_com_openagents_psioniccode_PmcNativeBridge_nativeZllWmCompilePrompt(
    JNIEnv *env,
    jobject thiz,
    jlong handle,
    jint stage,
    jint allowedMask,
    jint targetToolId,
    jbyteArray extraNoteUtf8,
    jint maxPromptBytes
) {
  (void)thiz;
  zll_jni_state_t *st = (zll_jni_state_t *)(uintptr_t)handle;
  if (st == NULL) return (*env)->NewByteArray(env, 0);
  uint8_t *buf = (uint8_t *)malloc(12288);
  if (buf == NULL) return (*env)->NewByteArray(env, 0);
  zll_utf8_pin_t x_pin = zll_pin_bytes(env, extraNoteUtf8);
  coax_v_t_ZllWorkingMemory wv = {&st->wm, 1};
  coax_v_u8 ov = {buf, 12288};
  int64_t n = zll_wm_compile_prompt(
      wv,
      (int64_t)stage,
      (uint32_t)allowedMask,
      (int64_t)targetToolId,
      zll_as_coax_str(x_pin),
      (int64_t)maxPromptBytes,
      ov
  );
  zll_unpin_bytes(env, extraNoteUtf8, x_pin);
  if (n < 0) n = 0;
  if (n > 12288) n = 12288;
  jbyteArray out = (*env)->NewByteArray(env, (jsize)n);
  if (out != NULL && n > 0) {
    (*env)->SetByteArrayRegion(env, out, 0, (jsize)n, (const jbyte *)buf);
  }
  free(buf);
  return out;
}

JNIEXPORT jintArray JNICALL
Java_com_openagents_psioniccode_PmcNativeBridge_nativeZllWmStats(
    JNIEnv *env,
    jobject thiz,
    jlong handle
) {
  (void)thiz;
  zll_jni_state_t *st = (zll_jni_state_t *)(uintptr_t)handle;
  jint vals[4] = {
      st ? (jint)st->wm.file_count : 0,
      st ? (jint)st->wm.file_evicted : 0,
      st ? (jint)st->wm.evidence.count : 0,
      st ? (jint)st->wm.evidence.evicted : 0
  };
  jintArray out = (*env)->NewIntArray(env, 4);
  if (out != NULL) {
    (*env)->SetIntArrayRegion(env, out, 0, 4, vals);
  }
  return out;
}
