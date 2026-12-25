cmake_minimum_required(VERSION 3.22.1)
project(psionic_mobile_core LANGUAGES C)

set(GENERATED_COAX_C "${CMAKE_CURRENT_SOURCE_DIR}/Generated/psionic_mobile_core.c")
set(GENERATED_COALESCE_C "${CMAKE_CURRENT_SOURCE_DIR}/Generated/coalesce_core.c")
set(GENERATED_EDGE_C "${CMAKE_CURRENT_SOURCE_DIR}/Generated/edge_decoder_policy.c")
set(GENERATED_UI3D_C "${CMAKE_CURRENT_SOURCE_DIR}/Generated/coalesce_ui3d_demo.c")
set(GENERATED_ZEALOT_C "${CMAKE_CURRENT_SOURCE_DIR}/Generated/zealot_gym_bundle.c")
set(GENERATED_VOICE_C "${CMAKE_CURRENT_SOURCE_DIR}/Generated/voice_whisper_bundle.c")
set(NATIVE_ZSTD_DIR "${CMAKE_CURRENT_SOURCE_DIR}/../../../../../native-zstd")
set(NATIVE_ZEALOT_DIR "${CMAKE_CURRENT_SOURCE_DIR}/../../../../../native-zealot")
set(NATIVE_VOICE_DIR "${CMAKE_CURRENT_SOURCE_DIR}/../../../../../native-voice")
if(NOT EXISTS "${GENERATED_COAX_C}" OR NOT EXISTS "${GENERATED_COALESCE_C}" OR NOT EXISTS "${GENERATED_EDGE_C}" OR NOT EXISTS "${GENERATED_UI3D_C}" OR NOT EXISTS "${GENERATED_ZEALOT_C}" OR NOT EXISTS "${GENERATED_VOICE_C}")
    message(FATAL_ERROR "Missing Generated Coax C11 sources. Run apps/psionic-mobile/android/build.sh to generate #authority Coax C11 sources.")
endif()

add_library(
    psionic_mobile_core
    SHARED
    pmc-jni.c
    coalesce-ui3d-jni.c
    coalesce-underlay-jni.c
    coalesce-edge-jni.c
    "${NATIVE_ZSTD_DIR}/pmc_zstd.c"
    "${NATIVE_ZEALOT_DIR}/pmc_zealot.c"
    "${NATIVE_VOICE_DIR}/pmc_voice.c"
    "${GENERATED_COAX_C}"
    "${GENERATED_COALESCE_C}"
    "${GENERATED_EDGE_C}"
    "${GENERATED_UI3D_C}"
    "${GENERATED_ZEALOT_C}"
    "${GENERATED_VOICE_C}"
)

set_source_files_properties(
    "${GENERATED_COAX_C}"
    "${GENERATED_UI3D_C}"
    PROPERTIES
    COMPILE_OPTIONS "-Wno-unused-function;-Wno-unused-variable;-Wno-unknown-attributes;-ffp-contract=off;-fno-fast-math"
)

set_source_files_properties(
    "${GENERATED_COALESCE_C}"
    PROPERTIES
    COMPILE_OPTIONS "-Wno-unused-function;-Wno-unused-variable;-Wno-unknown-attributes;-ffp-contract=off;-fno-fast-math;-Dcb_load_be32=cc_cb_load_be32;-Dcb_load_be64=cc_cb_load_be64;-Dcb_load_le32=cc_cb_load_le32;-Dcb_load_le64=cc_cb_load_le64;-Dcb_store_be32=cc_cb_store_be32;-Dcb_store_be64=cc_cb_store_be64;-Dcb_store_le32=cc_cb_store_le32;-Dcb_store_le64=cc_cb_store_le64;-Dcb_ct_equal=cc_cb_ct_equal;-Dcb_ct_select32=cc_cb_ct_select32;-Dcb_ct_select64=cc_cb_ct_select64;-Dcb_mask=cc_cb_mask;-Dcb_span=cc_cb_span;-Dcb_copy=cc_cb_copy;-Dcb_ct_select_bytes=cc_cb_ct_select_bytes;-Ded25519_public_key_ok=cc_ed25519_public_key_ok;-Ded25519_public_key=cc_ed25519_public_key;-Ded25519_sign=cc_ed25519_sign;-Ded25519_verify=cc_ed25519_verify;-Ded25519ctx_sign=cc_ed25519ctx_sign;-Ded25519ctx_verify=cc_ed25519ctx_verify;-Ded25519ph_sign=cc_ed25519ph_sign;-Ded25519ph_verify=cc_ed25519ph_verify;-Dsha512_state_size=cc_sha512_state_size;-Dsha512_update_limit=cc_sha512_update_limit;-Dsha512_init=cc_sha512_init;-Dsha512_info=cc_sha512_info;-Dsha512_two=cc_sha512_two;-Dsha512=cc_sha512;-Dsha384=cc_sha384;-Dsha512_224=cc_sha512_224;-Dsha512_256=cc_sha512_256;-Dhmac_sha512=cc_hmac_sha512;-Dpbkdf2_hmac_sha512=cc_pbkdf2_hmac_sha512;-Dsha512_update=cc_sha512_update;-Dsha512_final=cc_sha512_final;-Dsha512_hash=cc_sha512_hash;-DS512_hash=cc_S512_hash;-DS_hash=cc_S_hash;-DS_hex=cc_S_hex;-Dsha256_update=cc_sha256_update;-Dsha256_final=cc_sha256_final;-Dsha256_hash=cc_sha256_hash;-Dsha256_tagged=cc_sha256_tagged;-Dsha256_bip340=cc_sha256_bip340;-Dsha256=cc_sha256;-Dsha224=cc_sha224;-Dsha256_info=cc_sha256_info;-Dsha256_init=cc_sha256_init;-Dsha256_state_size=cc_sha256_state_size;-Dsha256_update_limit=cc_sha256_update_limit"
)

set_source_files_properties(
    "${GENERATED_EDGE_C}"
    PROPERTIES
    COMPILE_OPTIONS "-Wno-unused-function;-Wno-unused-variable;-Wno-unknown-attributes;-ffp-contract=off;-fno-fast-math;-Dpsionic_ops_admit=edp_psionic_ops_admit;-Dpsionic_ops_checked=edp_psionic_ops_checked;-Dpsionic_ops_plan=edp_psionic_ops_plan;-Dpsionic_tensor_copy_checked=edp_psionic_tensor_copy_checked;-Dpsionic_tensor_index=edp_psionic_tensor_index;-Dpsionic_tensor_layout=edp_psionic_tensor_layout;-Dcb_load_be32=edp_cb_load_be32;-Dcb_load_be64=edp_cb_load_be64;-Dcb_load_le32=edp_cb_load_le32;-Dcb_load_le64=edp_cb_load_le64;-Dcb_store_be32=edp_cb_store_be32;-Dcb_store_be64=edp_cb_store_be64;-Dcb_store_le32=edp_cb_store_le32;-Dcb_store_le64=edp_cb_store_le64;-Dcb_ct_equal=edp_cb_ct_equal;-Dcb_ct_select32=edp_cb_ct_select32;-Dcb_ct_select64=edp_cb_ct_select64;-Dcb_mask=edp_cb_mask;-Dcb_span=edp_cb_span;-Dcb_copy=edp_cb_copy;-Dcb_ct_select_bytes=edp_cb_ct_select_bytes;-Ded25519_public_key_ok=edp_ed25519_public_key_ok;-Ded25519_public_key=edp_ed25519_public_key;-Ded25519_sign=edp_ed25519_sign;-Ded25519_verify=edp_ed25519_verify;-Dsha512_state_size=edp_sha512_state_size;-Dsha512_update_limit=edp_sha512_update_limit;-Dsha512_init=edp_sha512_init;-Dsha512_info=edp_sha512_info;-Dsha512_two=edp_sha512_two;-Dsha512=edp_sha512;-Dsha384=edp_sha384;-Dsha512_224=edp_sha512_224;-Dsha512_256=edp_sha512_256;-Dhmac_sha512=edp_hmac_sha512;-Dpbkdf2_hmac_sha512=edp_pbkdf2_hmac_sha512;-Dsha512_update=edp_sha512_update;-Dsha512_final=edp_sha512_final;-Dsha512_hash=edp_sha512_hash;-DS512_hash=edp_S512_hash;-DS_hash=edp_S_hash;-DS_hex=edp_S_hex;-Dsha256_update=edp_sha256_update;-Dsha256_final=edp_sha256_final;-Dsha256_hash=edp_sha256_hash;-Dsha256_tagged=edp_sha256_tagged;-Dsha256_bip340=edp_sha256_bip340;-Dsha256=edp_sha256;-Dsha224=edp_sha224;-Dsha256_info=edp_sha256_info;-Dsha256_init=edp_sha256_init;-Dsha256_state_size=edp_sha256_state_size;-Dsha256_update_limit=edp_sha256_update_limit"
)

set_source_files_properties(
    "${GENERATED_ZEALOT_C}"
    PROPERTIES
    COMPILE_OPTIONS "-Wno-unused-function;-Wno-unused-variable;-Wno-unknown-attributes;-ffp-contract=off;-fno-fast-math;-Wframe-larger-than=1048576;-Dcb_load_be32=zgb_cb_load_be32;-Dcb_load_be64=zgb_cb_load_be64;-Dcb_load_le32=zgb_cb_load_le32;-Dcb_load_le64=zgb_cb_load_le64;-Dcb_store_be32=zgb_cb_store_be32;-Dcb_store_be64=zgb_cb_store_be64;-Dcb_store_le32=zgb_cb_store_le32;-Dcb_store_le64=zgb_cb_store_le64;-Dcb_ct_equal=zgb_cb_ct_equal;-Dcb_ct_select32=zgb_cb_ct_select32;-Dcb_ct_select64=zgb_cb_ct_select64;-Dcb_mask=zgb_cb_mask;-Dcb_span=zgb_cb_span;-Dsha224=zgb_sha224;-Dsha256_info=zgb_sha256_info;-Dsha256_init=zgb_sha256_init;-Dsha256_state_size=zgb_sha256_state_size;-Dsha256_update_limit=zgb_sha256_update_limit"
)

set_source_files_properties(
    "${GENERATED_VOICE_C}"
    PROPERTIES
    COMPILE_OPTIONS "-Wno-unused-function;-Wno-unused-variable;-Wno-unknown-attributes;-ffp-contract=off;-fno-fast-math;-Wframe-larger-than=262144;-Dpsionic_ops_admit=vwb_psionic_ops_admit;-Dpsionic_ops_checked=vwb_psionic_ops_checked;-Dpsionic_ops_plan=vwb_psionic_ops_plan;-Dpsionic_tensor_copy_checked=vwb_psionic_tensor_copy_checked;-Dpsionic_tensor_index=vwb_psionic_tensor_index;-Dpsionic_tensor_layout=vwb_psionic_tensor_layout;-Dcb_load_be32=vwb_cb_load_be32;-Dcb_load_be64=vwb_cb_load_be64;-Dcb_load_le32=vwb_cb_load_le32;-Dcb_load_le64=vwb_cb_load_le64;-Dcb_store_be32=vwb_cb_store_be32;-Dcb_store_be64=vwb_cb_store_be64;-Dcb_store_le32=vwb_cb_store_le32;-Dcb_store_le64=vwb_cb_store_le64;-Dcb_ct_equal=vwb_cb_ct_equal;-Dcb_ct_select32=vwb_cb_ct_select32;-Dcb_ct_select64=vwb_cb_ct_select64;-Dcb_mask=vwb_cb_mask;-Dcb_span=vwb_cb_span"
)

if(ANDROID_ABI STREQUAL "arm64-v8a")
    set_source_files_properties(
        "${NATIVE_ZEALOT_DIR}/pmc_zealot.c"
        "${NATIVE_VOICE_DIR}/pmc_voice.c"
        PROPERTIES
        COMPILE_OPTIONS "-march=armv8.2-a+dotprod"
    )
endif()

set_target_properties(
    psionic_mobile_core
    PROPERTIES
    C_STANDARD 11
    C_STANDARD_REQUIRED ON
)

target_include_directories(
    psionic_mobile_core
    PRIVATE
    "${CMAKE_CURRENT_SOURCE_DIR}/Generated"
    "${NATIVE_ZSTD_DIR}"
    "${NATIVE_ZEALOT_DIR}"
    "${NATIVE_VOICE_DIR}"
)

# Enforce <= 256 KiB stack frames (#13747) and Android 15+ 16 KB page alignment.
target_compile_options(
    psionic_mobile_core
    PRIVATE
    -O2
    -fvisibility=hidden
    -Wframe-larger-than=262144
    -Werror=frame-larger-than
)

target_link_options(
    psionic_mobile_core
    PRIVATE
    "-Wl,-z,max-page-size=16384"
)

find_library(log-lib log)
if(log-lib)
    target_link_libraries(psionic_mobile_core PRIVATE "${log-lib}" m)
else()
    target_link_libraries(psionic_mobile_core PRIVATE m)
endif()
