set(PSI_MOBILE_ROOT "${CMAKE_CURRENT_LIST_DIR}/../../../../psionic-mobile")
set(PSI_ZEALOT_DIR "${PSI_MOBILE_ROOT}/native-zealot")
set(PSI_DRAGOON_DIR "${PSI_MOBILE_ROOT}/native-dragoon")
set(PSI_GEN_DIR "${PSI_MOBILE_ROOT}/ios/Generated")
set(PSI_CSRC_DIR "${CMAKE_CURRENT_LIST_DIR}/../csrc")

set(PSI_LOCALAI_TARGET "PsiLocalAI")
if(DEFINED NITRO_MODULE_TARGET AND TARGET "${NITRO_MODULE_TARGET}")
  set(PSI_LOCALAI_TARGET "${NITRO_MODULE_TARGET}")
endif()

set(PSI_ZEALOT_BUNDLE_C "${PSI_GEN_DIR}/zealot_gym_bundle.c")
set(PSI_ZEALOT_COMPAT_C "${PSI_CSRC_DIR}/zealot-bundle/psi_zgp_pin_compat.c")
set(PSI_ZEALOT_ANDROID_C "${PSI_CSRC_DIR}/android/pmc_zealot_android.c")
set(PSI_DRAGOON_DQ8_C "${PSI_GEN_DIR}/dragoon_dq8.c")
set(PSI_DRAGOON_C "${PSI_DRAGOON_DIR}/pmc_dragoon.c")

add_library(PsiLocalAiNative STATIC
  "${PSI_ZEALOT_BUNDLE_C}"
  "${PSI_ZEALOT_COMPAT_C}"
  "${PSI_ZEALOT_ANDROID_C}"
  "${PSI_DRAGOON_DQ8_C}"
  "${PSI_DRAGOON_C}"
)

set_target_properties(PsiLocalAiNative PROPERTIES
  C_STANDARD 11
  C_STANDARD_REQUIRED ON
)

target_include_directories(PsiLocalAiNative
  PUBLIC
    "${PSI_ZEALOT_DIR}"
    "${PSI_DRAGOON_DIR}"
  PRIVATE
    "${PSI_GEN_DIR}"
    "${PSI_CSRC_DIR}/zealot-bundle"
)

target_compile_options(PsiLocalAiNative PRIVATE
  -O2
  -Wno-unused-function
  -Wno-unused-variable
  -Wno-unused-parameter
  -Wno-unknown-attributes
  -Wno-unknown-pragmas
  -ffp-contract=off
  -fno-fast-math
)

set_source_files_properties(
  "${PSI_ZEALOT_BUNDLE_C}"
  PROPERTIES
  COMPILE_OPTIONS
    "-Wframe-larger-than=1048576;-Dcb_load_be32=zgb_cb_load_be32;-Dcb_load_be64=zgb_cb_load_be64;-Dcb_load_le32=zgb_cb_load_le32;-Dcb_load_le64=zgb_cb_load_le64;-Dcb_store_be32=zgb_cb_store_be32;-Dcb_store_be64=zgb_cb_store_be64;-Dcb_store_le32=zgb_cb_store_le32;-Dcb_store_le64=zgb_cb_store_le64;-Dcb_ct_equal=zgb_cb_ct_equal;-Dcb_ct_select32=zgb_cb_ct_select32;-Dcb_ct_select64=zgb_cb_ct_select64;-Dcb_mask=zgb_cb_mask;-Dcb_span=zgb_cb_span;-Dsha224=zgb_sha224;-Dsha256_info=zgb_sha256_info;-Dsha256_init=zgb_sha256_init;-Dsha256_state_size=zgb_sha256_state_size;-Dsha256_update_limit=zgb_sha256_update_limit"
)

# ARMv8.2 dotprod accelerates NEON GEMM on arm64-v8a; x86_64 builds use the portable C11 fallback.
if(ANDROID_ABI STREQUAL "arm64-v8a")
  set_source_files_properties(
    "${PSI_ZEALOT_ANDROID_C}"
    "${PSI_DRAGOON_C}"
    PROPERTIES
    COMPILE_OPTIONS "-march=armv8.2-a+dotprod"
  )
endif()

target_include_directories(${PSI_LOCALAI_TARGET} PRIVATE
  "${PSI_ZEALOT_DIR}"
  "${PSI_DRAGOON_DIR}"
)
target_link_libraries(${PSI_LOCALAI_TARGET} PsiLocalAiNative m dl log)

# PsiLocalAI is linked into NitroUIRuntime as a STATIC archive without --whole-archive,
# so lld drops PsiLocalAiJni.cpp.o because its Java_* JNI exports are only resolved via dlsym.
if(TARGET NitroUIRuntime)
  target_sources(
    NitroUIRuntime
    PRIVATE "${CMAKE_CURRENT_LIST_DIR}/src/main/cpp/PsiLocalAiJni.cpp"
  )
  target_include_directories(NitroUIRuntime PRIVATE
    "${PSI_ZEALOT_DIR}"
    "${PSI_DRAGOON_DIR}"
  )
  target_link_libraries(NitroUIRuntime PRIVATE PsiLocalAiNative m dl log)
endif()
