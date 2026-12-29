cmake_minimum_required(VERSION 3.22.1)
project(psionic_mobile_core LANGUAGES C)

set(GENERATED_COAX_C "${CMAKE_CURRENT_SOURCE_DIR}/Generated/psionic_mobile_core.c")
set(GENERATED_COALESCE_C "${CMAKE_CURRENT_SOURCE_DIR}/Generated/coalesce_core.c")
set(GENERATED_EDGE_C "${CMAKE_CURRENT_SOURCE_DIR}/Generated/edge_decoder_policy.c")
set(GENERATED_UI3D_C "${CMAKE_CURRENT_SOURCE_DIR}/Generated/coalesce_ui3d_demo.c")
set(GENERATED_ZEALOT_C "${CMAKE_CURRENT_SOURCE_DIR}/Generated/zealot_gym_bundle.c")
set(GENERATED_VOICE_C "${CMAKE_CURRENT_SOURCE_DIR}/Generated/voice_whisper_bundle.c")
set(GENERATED_VOICE_CALL_C "${CMAKE_CURRENT_SOURCE_DIR}/Generated/voice_call_policy.c")
set(GENERATED_ZLL_C "${CMAKE_CURRENT_SOURCE_DIR}/Generated/zeratul_local_loop.c")
set(GENERATED_PARAKEET_C "${CMAKE_CURRENT_SOURCE_DIR}/Generated/parakeet_rescore_gen.c")
set(GENERATED_INCREMENTAL_C "${CMAKE_CURRENT_SOURCE_DIR}/Generated/incremental_runtime_gen.c")
set(NATIVE_ZSTD_DIR "${CMAKE_CURRENT_SOURCE_DIR}/../../../../../native-zstd")
set(NATIVE_ZEALOT_DIR "${CMAKE_CURRENT_SOURCE_DIR}/../../../../../native-zealot")
set(NATIVE_VOICE_DIR "${CMAKE_CURRENT_SOURCE_DIR}/../../../../../native-voice")
set(PSIONIC_PLATFORM_DIR "${CMAKE_CURRENT_SOURCE_DIR}/../../../../../../../vendor/psionic/psionic/platform")
if(NOT EXISTS "${GENERATED_COAX_C}" OR NOT EXISTS "${GENERATED_COALESCE_C}" OR NOT EXISTS "${GENERATED_EDGE_C}" OR NOT EXISTS "${GENERATED_UI3D_C}" OR NOT EXISTS "${GENERATED_ZEALOT_C}" OR NOT EXISTS "${GENERATED_VOICE_C}" OR NOT EXISTS "${GENERATED_VOICE_CALL_C}" OR NOT EXISTS "${GENERATED_ZLL_C}" OR NOT EXISTS "${GENERATED_PARAKEET_C}" OR NOT EXISTS "${GENERATED_INCREMENTAL_C}")
    message(FATAL_ERROR "Missing Generated Coax C11 sources. Run apps/psionic-mobile/android/build.sh to generate #authority Coax C11 sources.")
endif()

add_library(
    psionic_mobile_core
    SHARED
    pmc-jni.c
    coalesce-ui3d-jni.c
    coalesce-underlay-jni.c
    coalesce-edge-jni.c
    zeratul-local-loop-jni.c
    "${NATIVE_ZSTD_DIR}/pmc_zstd.c"
    "${NATIVE_ZEALOT_DIR}/pmc_zealot.c"
    "${NATIVE_VOICE_DIR}/pmc_voice.c"
    "${PSIONIC_PLATFORM_DIR}/parakeet-pq8.c"
    "${PSIONIC_PLATFORM_DIR}/incremental-native.c"
    "${GENERATED_COAX_C}"
    "${GENERATED_COALESCE_C}"
    "${GENERATED_EDGE_C}"
    "${GENERATED_UI3D_C}"
    "${GENERATED_ZEALOT_C}"
    "${GENERATED_VOICE_C}"
    "${GENERATED_VOICE_CALL_C}"
    "${GENERATED_ZLL_C}"
    "${GENERATED_PARAKEET_C}"
    "${GENERATED_INCREMENTAL_C}"
)

set_source_files_properties(
    "${GENERATED_COAX_C}"
    "${GENERATED_UI3D_C}"
    "${GENERATED_ZLL_C}"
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

set_source_files_properties(
    "${GENERATED_VOICE_CALL_C}"
    PROPERTIES
    COMPILE_OPTIONS "-Wno-unused-function;-Wno-unused-variable;-Wno-unknown-attributes;-ffp-contract=off;-fno-fast-math;-Wframe-larger-than=262144;-Dpsionic_ops_admit=vcp_psionic_ops_admit;-Dpsionic_ops_checked=vcp_psionic_ops_checked;-Dpsionic_ops_plan=vcp_psionic_ops_plan;-Dpsionic_tensor_copy_checked=vcp_psionic_tensor_copy_checked;-Dpsionic_tensor_index=vcp_psionic_tensor_index;-Dpsionic_tensor_layout=vcp_psionic_tensor_layout"
)

set_source_files_properties(
    "${GENERATED_PARAKEET_C}"
    PROPERTIES
    COMPILE_OPTIONS "-Wno-unused-function;-Wno-unused-variable;-Wno-unknown-attributes;-ffp-contract=off;-fno-fast-math;-Wframe-larger-than=262144;-DS_hash=pkr_S_hash;-DS_hex=pkr_S_hex;-Dcoax_default_t_ToRequest=pkr_coax_default_t_ToRequest;-Dpsionic_ops_admit=pkr_psionic_ops_admit;-Dpsionic_ops_checked=pkr_psionic_ops_checked;-Dpsionic_ops_plan=pkr_psionic_ops_plan;-Dpsionic_tensor_copy_checked=pkr_psionic_tensor_copy_checked;-Dpsionic_tensor_index=pkr_psionic_tensor_index;-Dpsionic_tensor_layout=pkr_psionic_tensor_layout;-Dto_arity=pkr_to_arity;-Dto_differentiable=pkr_to_differentiable;-Dto_forward_checked=pkr_to_forward_checked;-Dto_known_tag=pkr_to_known_tag;-Dto_name=pkr_to_name;-Dto_plan=pkr_to_plan;-Dtv_alias=pkr_tv_alias;-Dtv_broadcast=pkr_tv_broadcast;-Dtv_contiguous=pkr_tv_contiguous;-Dtv_elements=pkr_tv_elements;-Dtv_gather_checked=pkr_tv_gather_checked;-Dtv_index=pkr_tv_index;-Dtv_layout=pkr_tv_layout;-Dtv_owner=pkr_tv_owner;-Dtv_retire=pkr_tv_retire;-Dtv_save=pkr_tv_save;-Dtv_saved_status=pkr_tv_saved_status;-Dtv_scatter_checked=pkr_tv_scatter_checked;-Dtv_slice=pkr_tv_slice;-Dtv_transpose=pkr_tv_transpose;-Dsha224=pkr_sha224;-Dsha256=pkr_sha256;-Dsha256_bip340=pkr_sha256_bip340;-Dsha256_final=pkr_sha256_final;-Dsha256_hash=pkr_sha256_hash;-Dsha256_info=pkr_sha256_info;-Dsha256_init=pkr_sha256_init;-Dsha256_state_size=pkr_sha256_state_size;-Dsha256_tagged=pkr_sha256_tagged;-Dsha256_update=pkr_sha256_update;-Dsha256_update_limit=pkr_sha256_update_limit"
)

set_source_files_properties(
    "${GENERATED_INCREMENTAL_C}"
    PROPERTIES
    COMPILE_OPTIONS "-Wno-unused-function;-Wno-unused-variable;-Wno-unknown-attributes;-ffp-contract=off;-fno-fast-math;-Wframe-larger-than=262144;-DS_hash=ias_S_hash;-DS_hex=ias_S_hex;-Dcoax_default_t_ToRequest=ias_coax_default_t_ToRequest;-Dpq8_admit_header=ias_pq8_admit_header;-Dpq8_admit_vocab_table=ias_pq8_admit_vocab_table;-Dpq8_align_page=ias_pq8_align_page;-Dpq8_arch_matches=ias_pq8_arch_matches;-Dpq8_arch_of=ias_pq8_arch_of;-Dpq8_chunk_count=ias_pq8_chunk_count;-Dpq8_chunk_end=ias_pq8_chunk_end;-Dpq8_chunk_match=ias_pq8_chunk_match;-Dpq8_counts=ias_pq8_counts;-Dpq8_dot_row_w8a32=ias_pq8_dot_row_w8a32;-Dpq8_dot_row_w8a8=ias_pq8_dot_row_w8a8;-Dpq8_f16_to_f32=ias_pq8_f16_to_f32;-Dpq8_f16_valid=ias_pq8_f16_valid;-Dpq8_f32_to_f16=ias_pq8_f32_to_f16;-Dpq8_parakeet_dec_at=ias_pq8_parakeet_dec_at;-Dpq8_parakeet_layer_at=ias_pq8_parakeet_layer_at;-Dpq8_parakeet_sub_at=ias_pq8_parakeet_sub_at;-Dpq8_plan_file=ias_pq8_plan_file;-Dpq8_quantize_act_blocks=ias_pq8_quantize_act_blocks;-Dpq8_quantize_blocks=ias_pq8_quantize_blocks;-Dpq8_sdot4=ias_pq8_sdot4;-Dpq8_validate_blocks=ias_pq8_validate_blocks;-Dpq8_write_header=ias_pq8_write_header;-Dpsionic_ops_admit=ias_psionic_ops_admit;-Dpsionic_ops_checked=ias_psionic_ops_checked;-Dpsionic_ops_plan=ias_psionic_ops_plan;-Dpsionic_tensor_copy_checked=ias_psionic_tensor_copy_checked;-Dpsionic_tensor_index=ias_psionic_tensor_index;-Dpsionic_tensor_layout=ias_psionic_tensor_layout;-Dto_arity=ias_to_arity;-Dto_differentiable=ias_to_differentiable;-Dto_forward_checked=ias_to_forward_checked;-Dto_known_tag=ias_to_known_tag;-Dto_name=ias_to_name;-Dto_plan=ias_to_plan;-Dtv_alias=ias_tv_alias;-Dtv_broadcast=ias_tv_broadcast;-Dtv_contiguous=ias_tv_contiguous;-Dtv_elements=ias_tv_elements;-Dtv_gather_checked=ias_tv_gather_checked;-Dtv_index=ias_tv_index;-Dtv_layout=ias_tv_layout;-Dtv_owner=ias_tv_owner;-Dtv_retire=ias_tv_retire;-Dtv_save=ias_tv_save;-Dtv_saved_status=ias_tv_saved_status;-Dtv_scatter_checked=ias_tv_scatter_checked;-Dtv_slice=ias_tv_slice;-Dtv_transpose=ias_tv_transpose;-Dsha224=ias_sha224;-Dsha256=ias_sha256;-Dsha256_bip340=ias_sha256_bip340;-Dsha256_final=ias_sha256_final;-Dsha256_hash=ias_sha256_hash;-Dsha256_info=ias_sha256_info;-Dsha256_init=ias_sha256_init;-Dsha256_state_size=ias_sha256_state_size;-Dsha256_tagged=ias_sha256_tagged;-Dsha256_update=ias_sha256_update;-Dsha256_update_limit=ias_sha256_update_limit"
)

if(ANDROID_ABI STREQUAL "arm64-v8a")
    set_source_files_properties(
        "${NATIVE_ZEALOT_DIR}/pmc_zealot.c"
        "${NATIVE_VOICE_DIR}/pmc_voice.c"
        "${PSIONIC_PLATFORM_DIR}/parakeet-pq8.c"
        "${PSIONIC_PLATFORM_DIR}/incremental-native.c"
        PROPERTIES
        COMPILE_OPTIONS "-march=armv8.2-a+dotprod;-Wno-unused-function;-Wno-unused-variable;-Wno-unknown-pragmas"
    )
else()
    set_source_files_properties(
        "${PSIONIC_PLATFORM_DIR}/parakeet-pq8.c"
        "${PSIONIC_PLATFORM_DIR}/incremental-native.c"
        PROPERTIES
        COMPILE_OPTIONS "-Wno-unused-function;-Wno-unused-variable;-Wno-unknown-pragmas"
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
    "${PSIONIC_PLATFORM_DIR}"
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
