// Thin JNI bridge forwarding PsiPmcBridge.kt calls into #authority Coax C11 compiled in
// coax/generated/psionic_mobile_core.c.
#include <jni.h>
#include <stdbool.h>
#include <stdint.h>

#include "psionic_mobile_core.h"

namespace {

struct PmcUtf8Pin {
  jbyte* elems = nullptr;
  jsize len = 0;
};

PmcUtf8Pin pinBytes(JNIEnv* env, jbyteArray arr) {
  PmcUtf8Pin pin;
  if (arr == nullptr) {
    return pin;
  }
  pin.len = env->GetArrayLength(arr);
  if (pin.len > 0) {
    pin.elems = env->GetByteArrayElements(arr, nullptr);
  }
  return pin;
}

void unpinBytes(JNIEnv* env, jbyteArray arr, PmcUtf8Pin pin) {
  if (arr != nullptr && pin.elems != nullptr) {
    env->ReleaseByteArrayElements(arr, pin.elems, JNI_ABORT);
  }
}

coax_string asCoaxStr(PmcUtf8Pin pin) {
  if (pin.elems == nullptr || pin.len <= 0) {
    return coax_string{"", 0};
  }
  return coax_string{reinterpret_cast<const char*>(pin.elems), static_cast<int64_t>(pin.len)};
}

coax_v_u8 asCoaxU8(PmcUtf8Pin pin) {
  static uint8_t empty = 0;
  if (pin.elems == nullptr || pin.len <= 0) {
    return coax_v_u8{&empty, 0};
  }
  return coax_v_u8{reinterpret_cast<uint8_t*>(pin.elems), static_cast<int64_t>(pin.len)};
}

}  // namespace

extern "C" {

JNIEXPORT jboolean JNICALL
Java_com_margelo_nitro_psi_platform_PsiPmcBridge_nativeLabelIsClean(
    JNIEnv* env,
    jclass,
    jbyteArray labelUtf8) {
  PmcUtf8Pin pin = pinBytes(env, labelUtf8);
  bool ok = pmc_label_is_clean(asCoaxStr(pin));
  unpinBytes(env, labelUtf8, pin);
  return ok ? JNI_TRUE : JNI_FALSE;
}

JNIEXPORT jboolean JNICALL
Java_com_margelo_nitro_psi_platform_PsiPmcBridge_nativeAdmitCandidateUrl(
    JNIEnv* env,
    jclass,
    jbyteArray urlUtf8) {
  PmcUtf8Pin pin = pinBytes(env, urlUtf8);
  bool ok = pmc_admit_candidate_url(asCoaxStr(pin));
  unpinBytes(env, urlUtf8, pin);
  return ok ? JNI_TRUE : JNI_FALSE;
}

JNIEXPORT jboolean JNICALL
Java_com_margelo_nitro_psi_platform_PsiPmcBridge_nativeShouldReplaceWinner(
    JNIEnv*,
    jclass,
    jboolean hasCurrent,
    jlong curRttMs,
    jboolean candAuthed,
    jboolean candServerMatch,
    jlong candRttMs) {
  bool ok = pmc_should_replace_winner(
      hasCurrent == JNI_TRUE,
      static_cast<int64_t>(curRttMs),
      candAuthed == JNI_TRUE,
      candServerMatch == JNI_TRUE,
      static_cast<int64_t>(candRttMs));
  return ok ? JNI_TRUE : JNI_FALSE;
}

JNIEXPORT jboolean JNICALL
Java_com_margelo_nitro_psi_platform_PsiPmcBridge_nativeCanInlineApprove(
    JNIEnv*,
    jclass,
    jboolean isTruncated,
    jboolean hasApprovalId) {
  return pmc_can_inline_approve(isTruncated == JNI_TRUE, hasApprovalId == JNI_TRUE)
      ? JNI_TRUE
      : JNI_FALSE;
}

JNIEXPORT jboolean JNICALL
Java_com_margelo_nitro_psi_platform_PsiPmcBridge_nativeVerifyHostProof(
    JNIEnv* env,
    jclass,
    jboolean routeIsRemote,
    jboolean hasPinnedKey,
    jbyteArray pinnedPk32,
    jbyteArray msgBytes,
    jbyteArray sig64,
    jboolean serverIdMatch,
    jlong proofAgeSec) {
  PmcUtf8Pin pkPin = pinBytes(env, pinnedPk32);
  PmcUtf8Pin msgPin = pinBytes(env, msgBytes);
  PmcUtf8Pin sigPin = pinBytes(env, sig64);
  bool ok = pmc_verify_host_proof(
      routeIsRemote == JNI_TRUE,
      hasPinnedKey == JNI_TRUE,
      asCoaxU8(pkPin),
      asCoaxU8(msgPin),
      asCoaxU8(sigPin),
      serverIdMatch == JNI_TRUE,
      static_cast<int64_t>(proofAgeSec));
  unpinBytes(env, sig64, sigPin);
  unpinBytes(env, msgBytes, msgPin);
  unpinBytes(env, pinnedPk32, pkPin);
  return ok ? JNI_TRUE : JNI_FALSE;
}

JNIEXPORT jlong JNICALL
Java_com_margelo_nitro_psi_platform_PsiPmcBridge_nativeFuzzyScore(
    JNIEnv* env,
    jclass,
    jbyteArray candidateUtf8,
    jbyteArray queryUtf8) {
  PmcUtf8Pin candPin = pinBytes(env, candidateUtf8);
  PmcUtf8Pin queryPin = pinBytes(env, queryUtf8);
  int64_t score = pmc_fuzzy_score(asCoaxStr(candPin), asCoaxStr(queryPin));
  unpinBytes(env, queryUtf8, queryPin);
  unpinBytes(env, candidateUtf8, candPin);
  return static_cast<jlong>(score);
}

}  // extern "C"
