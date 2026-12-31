set(OA_LOCALAI_ROOT "${CMAKE_CURRENT_LIST_DIR}/..")
set(OA_ZEALOT_DIR "${OA_LOCALAI_ROOT}/vendor-native/zealot")
set(OA_DRAGOON_DIR "${OA_LOCALAI_ROOT}/vendor-native/dragoon")
set(OA_CSRC_DIR "${OA_LOCALAI_ROOT}/csrc")

set(OA_LOCALAI_TARGET "OALocalAI")
if(DEFINED NITRO_MODULE_TARGET AND TARGET "${NITRO_MODULE_TARGET}")
  set(OA_LOCALAI_TARGET "${NITRO_MODULE_TARGET}")
endif()

set(OA_ZEALOT_BUNDLE_C "${OA_ZEALOT_DIR}/zealot_gym_bundle.c")
set(OA_ZEALOT_COMPAT_C "${OA_CSRC_DIR}/zealot-bundle/oa_zgp_pin_compat.c")
set(OA_ZEALOT_ANDROID_C "${OA_CSRC_DIR}/android/pmc_zealot_android.c")
set(OA_DRAGOON_DQ8_C "${OA_DRAGOON_DIR}/dragoon_dq8.c")
set(OA_DRAGOON_C "${OA_DRAGOON_DIR}/pmc_dragoon.c")

add_library(OALocalAiNative STATIC
  "${OA_ZEALOT_BUNDLE_C}"
  "${OA_ZEALOT_COMPAT_C}"
  "${OA_ZEALOT_ANDROID_C}"
  "${OA_DRAGOON_DQ8_C}"
  "${OA_DRAGOON_C}"
)

set_target_properties(OALocalAiNative PROPERTIES
  C_STANDARD 11
  C_STANDARD_REQUIRED ON
)

target_include_directories(OALocalAiNative
  PUBLIC
    "${OA_ZEALOT_DIR}/include"
    "${OA_DRAGOON_DIR}/include"
  PRIVATE
    "${OA_ZEALOT_DIR}"
    "${OA_CSRC_DIR}/zealot-bundle"
)

target_compile_options(OALocalAiNative PRIVATE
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
  "${OA_ZEALOT_BUNDLE_C}"
  PROPERTIES
  COMPILE_OPTIONS
    "-Wframe-larger-than=1048576;-Dcb_load_be32=zgb_cb_load_be32;-Dcb_load_be64=zgb_cb_load_be64;-Dcb_load_le32=zgb_cb_load_le32;-Dcb_load_le64=zgb_cb_load_le64;-Dcb_store_be32=zgb_cb_store_be32;-Dcb_store_be64=zgb_cb_store_be64;-Dcb_store_le32=zgb_cb_store_le32;-Dcb_store_le64=zgb_cb_store_le64;-Dcb_ct_equal=zgb_cb_ct_equal;-Dcb_ct_select32=zgb_cb_ct_select32;-Dcb_ct_select64=zgb_cb_ct_select64;-Dcb_mask=zgb_cb_mask;-Dcb_span=zgb_cb_span;-Dsha224=zgb_sha224;-Dsha256_info=zgb_sha256_info;-Dsha256_init=zgb_sha256_init;-Dsha256_state_size=zgb_sha256_state_size;-Dsha256_update_limit=zgb_sha256_update_limit"
)

# ARMv8.2 dotprod accelerates NEON GEMM on arm64-v8a; x86_64 builds use the portable C11 fallback.
if(ANDROID_ABI STREQUAL "arm64-v8a")
  set_source_files_properties(
    "${OA_ZEALOT_ANDROID_C}"
    "${OA_DRAGOON_C}"
    PROPERTIES
    COMPILE_OPTIONS "-march=armv8.2-a+dotprod"
  )
endif()

target_include_directories(${OA_LOCALAI_TARGET} PRIVATE
  "${OA_ZEALOT_DIR}/include"
  "${OA_DRAGOON_DIR}/include"
)
target_link_libraries(${OA_LOCALAI_TARGET} OALocalAiNative m dl log)

# OALocalAI is linked into NitroUIRuntime as a STATIC archive without --whole-archive,
# so lld drops OALocalAiJni.cpp.o because its Java_* JNI exports are only resolved via dlsym.
if(TARGET NitroUIRuntime)
  target_sources(
    NitroUIRuntime
    PRIVATE "${CMAKE_CURRENT_LIST_DIR}/src/main/cpp/OALocalAiJni.cpp"
  )
  target_include_directories(NitroUIRuntime PRIVATE
    "${OA_ZEALOT_DIR}/include"
    "${OA_DRAGOON_DIR}/include"
  )
  target_link_libraries(NitroUIRuntime PRIVATE OALocalAiNative m dl log)
endif()
