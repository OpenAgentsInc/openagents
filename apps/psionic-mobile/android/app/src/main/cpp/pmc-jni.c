// Thin C11 JNI bridge (<150 LOC) forwarding PmcNativeBridge.kt calls into
// #authority Coax C11 compiled in Generated/psionic_mobile_core.c.
#include <jni.h>
#include <stdbool.h>
#include <stdint.h>
#include <stdlib.h>
#include <string.h>
#include "psionic_mobile_core.h"

typedef struct {
  jbyte *elems;
  jsize len;
} pmc_utf8_pin;

static pmc_utf8_pin pmc_pin_bytes(JNIEnv *env, jbyteArray arr) {
  pmc_utf8_pin pin = {NULL, 0};
  if (arr == NULL) {
    return pin;
  }
  pin.len = (*env)->GetArrayLength(env, arr);
  if (pin.len > 0) {
    pin.elems = (*env)->GetByteArrayElements(env, arr, NULL);
  }
  return pin;
}

static void pmc_unpin_bytes(JNIEnv *env, jbyteArray arr, pmc_utf8_pin pin) {
  if (arr != NULL && pin.elems != NULL) {
    (*env)->ReleaseByteArrayElements(env, arr, pin.elems, JNI_ABORT);
  }
}

static coax_string pmc_as_coax_str(pmc_utf8_pin pin) {
  if (pin.elems == NULL || pin.len <= 0) {
    return (coax_string){"", 0};
  }
  return (coax_string){(const char *)pin.elems, (int64_t)pin.len};
}

static coax_v_u8 pmc_as_coax_u8(pmc_utf8_pin pin) {
  static uint8_t empty = 0;
  if (pin.elems == NULL || pin.len <= 0) {
    return (coax_v_u8){&empty, 0};
  }
  return (coax_v_u8){(uint8_t *)pin.elems, (int64_t)pin.len};
}

JNIEXPORT jbyteArray JNICALL
Java_com_openagents_psioniccode_PmcNativeBridge_nativeSchemaId(JNIEnv *env, jobject thiz) {
  (void)thiz;
  coax_string s = pmc_schema_id();
  jsize len = s.count > 0 ? (jsize)s.count : 0;
  jbyteArray out = (*env)->NewByteArray(env, len);
  if (out != NULL && len > 0) {
    (*env)->SetByteArrayRegion(env, out, 0, len, (const jbyte *)s.data);
  }
  return out;
}

JNIEXPORT jboolean JNICALL
Java_com_openagents_psioniccode_PmcNativeBridge_nativeAdmitRpc(
    JNIEnv *env,
    jobject thiz,
    jbyteArray methodUtf8
) {
  (void)thiz;
  pmc_utf8_pin pin = pmc_pin_bytes(env, methodUtf8);
  bool ok = pmc_admit_rpc(pmc_as_coax_str(pin));
  pmc_unpin_bytes(env, methodUtf8, pin);
  return ok ? JNI_TRUE : JNI_FALSE;
}

JNIEXPORT jboolean JNICALL
Java_com_openagents_psioniccode_PmcNativeBridge_nativeAdmitSchemePath(
    JNIEnv *env,
    jobject thiz,
    jbyteArray hostUtf8,
    jbyteArray relPathUtf8
) {
  (void)thiz;
  pmc_utf8_pin hostPin = pmc_pin_bytes(env, hostUtf8);
  pmc_utf8_pin pathPin = pmc_pin_bytes(env, relPathUtf8);
  bool ok = pmc_admit_scheme_path(pmc_as_coax_str(hostPin), pmc_as_coax_str(pathPin));
  pmc_unpin_bytes(env, relPathUtf8, pathPin);
  pmc_unpin_bytes(env, hostUtf8, hostPin);
  return ok ? JNI_TRUE : JNI_FALSE;
}

JNIEXPORT jboolean JNICALL
Java_com_openagents_psioniccode_PmcNativeBridge_nativeAdmitDevOrigin(
    JNIEnv *env,
    jobject thiz,
    jboolean isDebug,
    jbyteArray originUtf8
) {
  (void)thiz;
  pmc_utf8_pin pin = pmc_pin_bytes(env, originUtf8);
  bool ok = pmc_admit_dev_origin(isDebug == JNI_TRUE, pmc_as_coax_str(pin));
  pmc_unpin_bytes(env, originUtf8, pin);
  return ok ? JNI_TRUE : JNI_FALSE;
}

JNIEXPORT jlong JNICALL
Java_com_openagents_psioniccode_PmcNativeBridge_nativePingAck(
    JNIEnv *env,
    jobject thiz,
    jlong seq
) {
  (void)env;
  (void)thiz;
  return (jlong)pmc_ping_ack((int64_t)seq);
}

JNIEXPORT jboolean JNICALL
Java_com_openagents_psioniccode_PmcNativeBridge_nativeLabelIsClean(
    JNIEnv *env,
    jobject thiz,
    jbyteArray labelUtf8
) {
  (void)thiz;
  pmc_utf8_pin pin = pmc_pin_bytes(env, labelUtf8);
  bool ok = pmc_label_is_clean(pmc_as_coax_str(pin));
  pmc_unpin_bytes(env, labelUtf8, pin);
  return ok ? JNI_TRUE : JNI_FALSE;
}

JNIEXPORT jboolean JNICALL
Java_com_openagents_psioniccode_PmcNativeBridge_nativeAdmitCandidateUrl(
    JNIEnv *env,
    jobject thiz,
    jbyteArray urlUtf8
) {
  (void)thiz;
  pmc_utf8_pin pin = pmc_pin_bytes(env, urlUtf8);
  bool ok = pmc_admit_candidate_url(pmc_as_coax_str(pin));
  pmc_unpin_bytes(env, urlUtf8, pin);
  return ok ? JNI_TRUE : JNI_FALSE;
}

JNIEXPORT jboolean JNICALL
Java_com_openagents_psioniccode_PmcNativeBridge_nativeShouldReplaceWinner(
    JNIEnv *env,
    jobject thiz,
    jboolean hasCurrent,
    jlong curRttMs,
    jboolean candAuthed,
    jboolean candServerMatch,
    jlong candRttMs
) {
  (void)env;
  (void)thiz;
  bool ok = pmc_should_replace_winner(
      hasCurrent == JNI_TRUE,
      (int64_t)curRttMs,
      candAuthed == JNI_TRUE,
      candServerMatch == JNI_TRUE,
      (int64_t)candRttMs
  );
  return ok ? JNI_TRUE : JNI_FALSE;
}

JNIEXPORT jboolean JNICALL
Java_com_openagents_psioniccode_PmcNativeBridge_nativeCanInlineApprove(
    JNIEnv *env,
    jobject thiz,
    jboolean isTruncated,
    jboolean hasApprovalId
) {
  (void)env;
  (void)thiz;
  return pmc_can_inline_approve(isTruncated == JNI_TRUE, hasApprovalId == JNI_TRUE)
      ? JNI_TRUE
      : JNI_FALSE;
}

JNIEXPORT jboolean JNICALL
Java_com_openagents_psioniccode_PmcNativeBridge_nativeVerifyHostProof(
    JNIEnv *env,
    jobject thiz,
    jboolean routeIsRemote,
    jboolean hasPinnedKey,
    jbyteArray pinnedPk32,
    jbyteArray msgBytes,
    jbyteArray sig64,
    jboolean serverIdMatch,
    jlong proofAgeSec
) {
  (void)thiz;
  pmc_utf8_pin pkPin = pmc_pin_bytes(env, pinnedPk32);
  pmc_utf8_pin msgPin = pmc_pin_bytes(env, msgBytes);
  pmc_utf8_pin sigPin = pmc_pin_bytes(env, sig64);
  bool ok = pmc_verify_host_proof(
      routeIsRemote == JNI_TRUE,
      hasPinnedKey == JNI_TRUE,
      pmc_as_coax_u8(pkPin),
      pmc_as_coax_u8(msgPin),
      pmc_as_coax_u8(sigPin),
      serverIdMatch == JNI_TRUE,
      (int64_t)proofAgeSec
  );
  pmc_unpin_bytes(env, sig64, sigPin);
  pmc_unpin_bytes(env, msgBytes, msgPin);
  pmc_unpin_bytes(env, pinnedPk32, pkPin);
  return ok ? JNI_TRUE : JNI_FALSE;
}

JNIEXPORT jlong JNICALL
Java_com_openagents_psioniccode_PmcNativeBridge_nativeFuzzyScore(
    JNIEnv *env,
    jobject thiz,
    jbyteArray candidateUtf8,
    jbyteArray queryUtf8
) {
  (void)thiz;
  pmc_utf8_pin candPin = pmc_pin_bytes(env, candidateUtf8);
  pmc_utf8_pin queryPin = pmc_pin_bytes(env, queryUtf8);
  int64_t score = pmc_fuzzy_score(pmc_as_coax_str(candPin), pmc_as_coax_str(queryPin));
  pmc_unpin_bytes(env, queryUtf8, queryPin);
  pmc_unpin_bytes(env, candidateUtf8, candPin);
  return (jlong)score;
}

JNIEXPORT jintArray JNICALL
Java_com_openagents_psioniccode_PmcNativeBridge_nativeFuzzyScoreBatch(
    JNIEnv *env,
    jobject thiz,
    jbyteArray packedNewlineUtf8,
    jint candidateCount,
    jbyteArray queryUtf8
) {
  (void)thiz;
  if (candidateCount <= 0) {
    return (*env)->NewIntArray(env, 0);
  }
  jintArray out = (*env)->NewIntArray(env, candidateCount);
  if (out == NULL) {
    return NULL;
  }
  pmc_utf8_pin packPin = pmc_pin_bytes(env, packedNewlineUtf8);
  pmc_utf8_pin queryPin = pmc_pin_bytes(env, queryUtf8);
  coax_string qStr = pmc_as_coax_str(queryPin);
  jint *scores = (jint *)malloc((size_t)candidateCount * sizeof(jint));
  if (scores != NULL) {
    const char *base = packPin.elems != NULL ? (const char *)packPin.elems : "";
    jsize totalLen = packPin.len;
    jsize lineStart = 0;
    jint idx = 0;
    for (jsize pos = 0; pos <= totalLen && idx < candidateCount; pos++) {
      if (pos == totalLen || base[pos] == '\n') {
        coax_string cand = {base + lineStart, (int64_t)(pos - lineStart)};
        scores[idx++] = (jint)pmc_fuzzy_score(cand, qStr);
        lineStart = pos + 1;
      }
    }
    while (idx < candidateCount) {
      scores[idx++] = -1;
    }
    (*env)->SetIntArrayRegion(env, out, 0, candidateCount, scores);
    free(scores);
  }
  pmc_unpin_bytes(env, queryUtf8, queryPin);
  pmc_unpin_bytes(env, packedNewlineUtf8, packPin);
  return out;
}
