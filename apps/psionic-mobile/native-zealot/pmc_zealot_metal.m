/* Firm reason: 5 (Apple Silicon / iOS Metal 4 & Metal 3.1 W8A8 compute host + iOS background
   GPU scratch drain for apps/psionic-mobile Zealot Gym, Issue #15059). */
#import <Foundation/Foundation.h>
#import <Metal/Metal.h>
#include <TargetConditionals.h>
#include "pmc_zealot_metal.h"
#include "zealot_gate_metal_src.h"
#include <math.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

typedef struct { uint32_t T, T_pad; } PmcZgEmbedParams;
typedef struct { uint32_t T, T_pad; float eps; uint32_t has_res, out_f32_only; } PmcZgNormI8Params;
typedef struct { uint32_t T_pad, N, K, K_stride; } PmcZgGemmParams;
typedef struct { uint32_t T, T_pad; float eps, x0_alpha, q_attn_scale; } PmcZgQkvRopeParams;
typedef struct { uint32_t T, T_pad, state_len, window, is_global; } PmcZgAttnParams;
typedef struct { uint32_t T, T_pad, ffn_dim; } PmcZgSwigluParams;

typedef struct {
    id<MTLBuffer> rms_a, rms_f, rms_q, rms_k;
    id<MTLBuffer> wqkv_sc, wo_sc, wgate_sc, wffgu_sc, wfd_sc;
    id<MTLBuffer> wqkv_i8, wo_i8, wgate_i8, wffgu_i8, wfd_i8;
    float x0_alpha;
} PmcZgLayerBufs;

struct PmcZgMetalEngine {
    id<MTLDevice> device;
    id<MTLCommandQueue> queue;
    id<MTLLibrary> lib;
    int has_metal4;
    char dev_name[128];

    id<MTLComputePipelineState> p_embed;
    id<MTLComputePipelineState> p_res_norm_i8;
    id<MTLComputePipelineState> p_gemm_m4;
    id<MTLComputePipelineState> p_gemm_m4_64x32;
    id<MTLComputePipelineState> p_gemm_m4_32x32;
    id<MTLComputePipelineState> p_gemm_m3;
    id<MTLComputePipelineState> p_gemm_m3_64x64;
    id<MTLComputePipelineState> p_gate12;
    id<MTLComputePipelineState> p_qkv_rope;
    id<MTLComputePipelineState> p_attn_m4;
    id<MTLComputePipelineState> p_attn_m3;
    id<MTLComputePipelineState> p_quant_h768;
    id<MTLComputePipelineState> p_swiglu_i8;
    id<MTLComputePipelineState> p_heads26;

    uint32_t window;
    float rope_theta;
    float eps;

    id<MTLBuffer> b_emb_c, b_emb_s, b_inv_freq, b_fnorm, b_wheads, b_bheads;
    PmcZgLayerBufs layers[16];

    int cap_tpad;
    size_t scratch_bytes;
    id<MTLBuffer> b_tok, b_doc, b_cnd, b_pos;
    id<MTLBuffer> b_xh, b_x0kv, b_act768_i8, b_act1280_i8, b_act_sc;
    id<MTLBuffer> b_qkv_i32, b_res_i32, b_ffgu_i32;
    id<MTLBuffer> b_gate_sig, b_q_h, b_k_h, b_v_h, b_ogated_h;
    id<MTLBuffer> b_norm_f32, b_logits;
};

static void pmc_zg_set_err(char *err, size_t cap, const char *msg) {
    if (err && cap > 0) snprintf(err, cap, "%s", msg ? msg : "metal error");
}

static id<MTLComputePipelineState> pmc_zg_make_pipe(
    id<MTLDevice> dev, id<MTLLibrary> lib, NSString *name, int req, char *err, size_t cap
) {
    id<MTLFunction> fn = [lib newFunctionWithName:name];
    if (!fn) {
        if (req) pmc_zg_set_err(err, cap, [[NSString stringWithFormat:@"missing Metal kernel %@", name] UTF8String]);
        return nil;
    }
    NSError *nsErr = nil;
    id<MTLComputePipelineState> ps = [dev newComputePipelineStateWithFunction:fn error:&nsErr];
    if (!ps && req) {
        pmc_zg_set_err(err, cap, nsErr ? [[nsErr localizedDescription] UTF8String] : "pipeline build failed");
    }
    return ps;
}

static id<MTLBuffer> pmc_zg_buf_shared_alloc(id<MTLDevice> dev, size_t bytes, size_t *acc) {
    size_t sz = bytes ? bytes : 4;
    if (acc) *acc += sz;
    return [dev newBufferWithLength:sz options:MTLResourceStorageModeShared];
}

static id<MTLBuffer> pmc_zg_buf_priv_alloc(id<MTLDevice> dev, size_t bytes, size_t *acc) {
    size_t sz = bytes ? bytes : 4;
    if (acc) *acc += sz;
    return [dev newBufferWithLength:sz options:MTLResourceStorageModePrivate];
}

static id<MTLBuffer> pmc_zg_buf_priv_copy(id<MTLDevice> dev, id<MTLBlitCommandEncoder> blit, const void *src, size_t bytes) {
    size_t sz = bytes ? bytes : 4;
    id<MTLBuffer> stg = [dev newBufferWithBytes:src length:sz options:MTLResourceStorageModeShared];
    id<MTLBuffer> dst = [dev newBufferWithLength:sz options:MTLResourceStorageModePrivate];
    [blit copyFromBuffer:stg sourceOffset:0 toBuffer:dst destinationOffset:0 size:sz];
    return dst;
}

PmcZgMetalEngine *pmc_zg_metal_open(char *err, size_t errcap) {
    @autoreleasepool {
        id<MTLDevice> dev = MTLCreateSystemDefaultDevice();
        if (!dev) { pmc_zg_set_err(err, errcap, "no Metal GPU device"); return NULL; }
#if TARGET_OS_SIMULATOR
        BOOL family_ok = [dev supportsFamily:MTLGPUFamilyApple7] ||
                         [dev supportsFamily:MTLGPUFamilyMetal3] ||
                         [dev supportsFamily:MTLGPUFamilyCommon3];
#else
        BOOL family_ok = [dev supportsFamily:MTLGPUFamilyApple7];
#endif
        if (!family_ok) {
            pmc_zg_set_err(err, errcap, "Metal GPU lacks Apple7/Metal3 simdgroup_matrix support");
            return NULL;
        }
        id<MTLCommandQueue> q = [dev newCommandQueue];
        if (!q) { pmc_zg_set_err(err, errcap, "cannot create Metal command queue"); return NULL; }

        NSString *src = [[NSString alloc] initWithBytes:PMC_ZG_METAL_SHADER_SRC
                                                 length:strlen(PMC_ZG_METAL_SHADER_SRC)
                                               encoding:NSUTF8StringEncoding];
        if (!src) {
            pmc_zg_set_err(err, errcap, "cannot decode embedded zealot-gate-metal shader");
            return NULL;
        }

        NSError *nsErr = nil;
        MTLCompileOptions *opts = [[MTLCompileOptions alloc] init];
        int has_m4 = 0;
        if (@available(iOS 26.0, macOS 26.0, *)) {
            opts.languageVersion = MTLLanguageVersion4_0;
            has_m4 = 1;
        } else {
            opts.languageVersion = MTLLanguageVersion3_1;
        }
        id<MTLLibrary> lib = [dev newLibraryWithSource:src options:opts error:&nsErr];
        if (!lib && has_m4) {
            has_m4 = 0;
            opts.languageVersion = MTLLanguageVersion3_1;
            nsErr = nil;
            lib = [dev newLibraryWithSource:src options:opts error:&nsErr];
        }
        if (!lib) {
            pmc_zg_set_err(err, errcap, nsErr ? [[nsErr localizedDescription] UTF8String] : "Metal compile failed");
            return NULL;
        }

        PmcZgMetalEngine *eng = (PmcZgMetalEngine *)calloc(1, sizeof(PmcZgMetalEngine));
        if (!eng) { pmc_zg_set_err(err, errcap, "oom"); return NULL; }
        eng->device = dev;
        eng->queue = q;
        eng->lib = lib;
        eng->has_metal4 = has_m4;

        eng->p_embed         = pmc_zg_make_pipe(dev, lib, @"zg_embed", 1, err, errcap);
        eng->p_res_norm_i8   = pmc_zg_make_pipe(dev, lib, @"zg_res_rmsnorm_i8", 1, err, errcap);
        eng->p_gemm_m3       = pmc_zg_make_pipe(dev, lib, @"zg_gemm_m3_i8_tiled", 1, err, errcap);
        eng->p_gemm_m3_64x64 = pmc_zg_make_pipe(dev, lib, @"zg_gemm_m3_i8_64x64", 0, err, errcap);
        eng->p_gate12        = pmc_zg_make_pipe(dev, lib, @"zg_gate12_i8", 1, err, errcap);
        eng->p_qkv_rope      = pmc_zg_make_pipe(dev, lib, @"zg_qkv_rmsnorm_rope", 1, err, errcap);
        eng->p_attn_m3       = pmc_zg_make_pipe(dev, lib, @"zg_attn_m3_hd64", 1, err, errcap);
        eng->p_quant_h768    = pmc_zg_make_pipe(dev, lib, @"zg_quant_h768_i8", 1, err, errcap);
        eng->p_swiglu_i8     = pmc_zg_make_pipe(dev, lib, @"zg_swiglu_i32_i8", 1, err, errcap);
        eng->p_heads26       = pmc_zg_make_pipe(dev, lib, @"zg_heads26", 1, err, errcap);
        if (has_m4) {
            char m4err[256] = {0};
            eng->p_gemm_m4       = pmc_zg_make_pipe(dev, lib, @"zg_gemm_m4_i8_64x64", 1, m4err, sizeof(m4err));
            eng->p_gemm_m4_64x32 = pmc_zg_make_pipe(dev, lib, @"zg_gemm_m4_i8_64x32", 0, m4err, sizeof(m4err));
            eng->p_gemm_m4_32x32 = pmc_zg_make_pipe(dev, lib, @"zg_gemm_m4_i8_32x32", 0, m4err, sizeof(m4err));
            eng->p_attn_m4       = pmc_zg_make_pipe(dev, lib, @"zg_attn_flash_m4_hd64", 1, m4err, sizeof(m4err));
            if (!eng->p_gemm_m4 || !eng->p_attn_m4) {
                eng->has_metal4 = 0;
                eng->p_gemm_m4 = nil;
                eng->p_gemm_m4_64x32 = nil;
                eng->p_gemm_m4_32x32 = nil;
                eng->p_attn_m4 = nil;
            }
        }
        snprintf(eng->dev_name, sizeof(eng->dev_name), "%s%s",
                 [[dev name] UTF8String], eng->has_metal4 ? " (Metal 4 W8A8)" : " (Metal 3.1 W8A8)");

        if (!eng->p_embed || !eng->p_res_norm_i8 || !eng->p_gemm_m3 || !eng->p_gate12 ||
            !eng->p_qkv_rope || !eng->p_attn_m3 || !eng->p_quant_h768 || !eng->p_swiglu_i8 || !eng->p_heads26) {
            pmc_zg_metal_close(eng);
            return NULL;
        }
        return eng;
    }
}

void pmc_zg_metal_drain_scratch(PmcZgMetalEngine *eng) {
    if (!eng) return;
    @autoreleasepool {
        eng->b_tok = nil; eng->b_doc = nil; eng->b_cnd = nil; eng->b_pos = nil;
        eng->b_xh = nil; eng->b_x0kv = nil; eng->b_act768_i8 = nil; eng->b_act1280_i8 = nil; eng->b_act_sc = nil;
        eng->b_qkv_i32 = nil; eng->b_res_i32 = nil; eng->b_ffgu_i32 = nil;
        eng->b_gate_sig = nil; eng->b_q_h = nil; eng->b_k_h = nil; eng->b_v_h = nil; eng->b_ogated_h = nil;
        eng->b_norm_f32 = nil; eng->b_logits = nil;
        eng->cap_tpad = 0;
        eng->scratch_bytes = 0;
    }
}

void pmc_zg_metal_close(PmcZgMetalEngine *eng) {
    if (!eng) return;
    @autoreleasepool {
        pmc_zg_metal_drain_scratch(eng);
        for (int l = 0; l < 16; l++) {
            eng->layers[l].rms_a = nil; eng->layers[l].rms_f = nil;
            eng->layers[l].rms_q = nil; eng->layers[l].rms_k = nil;
            eng->layers[l].wqkv_sc = nil; eng->layers[l].wo_sc = nil;
            eng->layers[l].wgate_sc = nil; eng->layers[l].wffgu_sc = nil; eng->layers[l].wfd_sc = nil;
            eng->layers[l].wqkv_i8 = nil; eng->layers[l].wo_i8 = nil;
            eng->layers[l].wgate_i8 = nil; eng->layers[l].wffgu_i8 = nil; eng->layers[l].wfd_i8 = nil;
        }
        eng->b_emb_c = nil; eng->b_emb_s = nil; eng->b_inv_freq = nil;
        eng->b_fnorm = nil; eng->b_wheads = nil; eng->b_bheads = nil;
        eng->p_embed = nil; eng->p_res_norm_i8 = nil;
        eng->p_gemm_m4 = nil; eng->p_gemm_m4_64x32 = nil; eng->p_gemm_m4_32x32 = nil;
        eng->p_gemm_m3 = nil; eng->p_gemm_m3_64x64 = nil;
        eng->p_gate12 = nil; eng->p_qkv_rope = nil; eng->p_attn_m4 = nil; eng->p_attn_m3 = nil;
        eng->p_quant_h768 = nil; eng->p_swiglu_i8 = nil; eng->p_heads26 = nil;
        eng->lib = nil; eng->queue = nil; eng->device = nil;
        free(eng);
    }
}

const char *pmc_zg_metal_device_name(const PmcZgMetalEngine *eng) {
    return eng ? eng->dev_name : "none";
}

int pmc_zg_metal_has_m4(const PmcZgMetalEngine *eng) {
    return eng ? eng->has_metal4 : 0;
}

size_t pmc_zg_metal_scratch_bytes(const PmcZgMetalEngine *eng) {
    return eng ? eng->scratch_bytes : 0;
}

static int pmc_zg_ensure_scratch(PmcZgMetalEngine *eng, int T_pad) {
    if (T_pad <= eng->cap_tpad) return 0;
    int cap = 512;
    while (cap < T_pad && cap < 4096) cap <<= 1;
    if (T_pad > cap) cap = (T_pad + 127) & ~127;
    pmc_zg_metal_drain_scratch(eng);
    id<MTLDevice> d = eng->device;
    size_t acc = 0;
    eng->b_tok        = pmc_zg_buf_shared_alloc(d, (size_t)cap * sizeof(int32_t), &acc);
    eng->b_doc        = pmc_zg_buf_shared_alloc(d, (size_t)cap * sizeof(int32_t), &acc);
    eng->b_cnd        = pmc_zg_buf_shared_alloc(d, (size_t)cap * sizeof(int32_t), &acc);
    eng->b_pos        = pmc_zg_buf_shared_alloc(d, (size_t)cap * sizeof(int32_t), &acc);
    eng->b_xh         = pmc_zg_buf_priv_alloc(d, (size_t)cap * 768 * sizeof(float), &acc);
    eng->b_x0kv       = pmc_zg_buf_priv_alloc(d, (size_t)cap * 128 * sizeof(uint16_t), &acc);
    eng->b_act768_i8  = pmc_zg_buf_priv_alloc(d, (size_t)cap * 768, &acc);
    eng->b_act1280_i8 = pmc_zg_buf_priv_alloc(d, (size_t)cap * 1280, &acc);
    eng->b_act_sc     = pmc_zg_buf_priv_alloc(d, (size_t)cap * sizeof(float), &acc);
    eng->b_qkv_i32    = pmc_zg_buf_priv_alloc(d, (size_t)cap * 1088 * sizeof(int32_t), &acc);
    eng->b_res_i32    = pmc_zg_buf_priv_alloc(d, (size_t)cap * 768 * sizeof(int32_t), &acc);
    eng->b_ffgu_i32   = pmc_zg_buf_priv_alloc(d, (size_t)cap * 2560 * sizeof(int32_t), &acc);
    eng->b_gate_sig   = pmc_zg_buf_priv_alloc(d, (size_t)cap * 12 * sizeof(uint16_t), &acc);
    eng->b_q_h        = pmc_zg_buf_priv_alloc(d, (size_t)12 * cap * 64 * sizeof(uint16_t), &acc);
    eng->b_k_h        = pmc_zg_buf_priv_alloc(d, (size_t)(2 * cap + 128) * 64 * sizeof(uint16_t), &acc);
    eng->b_v_h        = pmc_zg_buf_priv_alloc(d, (size_t)(2 * cap + 128) * 64 * sizeof(uint16_t), &acc);
    eng->b_ogated_h   = pmc_zg_buf_priv_alloc(d, (size_t)cap * 768 * sizeof(uint16_t), &acc);
    eng->b_norm_f32   = pmc_zg_buf_shared_alloc(d, (size_t)cap * 768 * sizeof(float), &acc);
    eng->b_logits     = pmc_zg_buf_shared_alloc(d, (size_t)cap * 26 * sizeof(float), &acc);
    eng->cap_tpad = cap;
    eng->scratch_bytes = acc;
    return 0;
}

int pmc_zg_metal_bind_zq8(
    PmcZgMetalEngine *eng,
    uint32_t window,
    float rope_theta,
    float eps,
    const int8_t *emb_codes,
    const float  *emb_scales,
    const PmcZgMetalLayerView *layers,
    const float  *final_norm,
    const float  *w_heads,
    const float  *b_heads,
    char *err,
    size_t errcap
) {
    @autoreleasepool {
        if (!eng) { pmc_zg_set_err(err, errcap, "null engine"); return -1; }
        eng->window = window;
        eng->rope_theta = rope_theta;
        eng->eps = eps;

        float inv_f[32];
        for (int k = 0; k < 32; k++) {
            inv_f[k] = 1.0f / powf(rope_theta, (float)(2 * k) / 64.0f);
        }
        id<MTLDevice> d = eng->device;
        id<MTLCommandBuffer> bcmd = [eng->queue commandBuffer];
        id<MTLBlitCommandEncoder> blit = [bcmd blitCommandEncoder];
        eng->b_emb_c    = pmc_zg_buf_priv_copy(d, blit, emb_codes,  32768ULL * 768ULL);
        eng->b_emb_s    = pmc_zg_buf_priv_copy(d, blit, emb_scales, 32768ULL * sizeof(float));
        eng->b_inv_freq = pmc_zg_buf_priv_copy(d, blit, inv_f,      sizeof(inv_f));
        eng->b_fnorm    = pmc_zg_buf_priv_copy(d, blit, final_norm, 768ULL * sizeof(float));
        eng->b_wheads   = pmc_zg_buf_priv_copy(d, blit, w_heads,    26ULL * 768ULL * sizeof(float));
        eng->b_bheads   = pmc_zg_buf_priv_copy(d, blit, b_heads,    26ULL * sizeof(float));

        for (int l = 0; l < 16; l++) {
            const float *nm = layers[l].norms;
            const float *sc = layers[l].scales;
            eng->layers[l].rms_a    = pmc_zg_buf_priv_copy(d, blit, nm + 0,    768 * sizeof(float));
            eng->layers[l].rms_f    = pmc_zg_buf_priv_copy(d, blit, nm + 768,  768 * sizeof(float));
            eng->layers[l].rms_q    = pmc_zg_buf_priv_copy(d, blit, nm + 1536, 64 * sizeof(float));
            eng->layers[l].rms_k    = pmc_zg_buf_priv_copy(d, blit, nm + 1600, 64 * sizeof(float));
            eng->layers[l].x0_alpha = nm[1664];

            float *qkvg_sc = (float *)malloc(1036 * sizeof(float));
            memcpy(qkvg_sc, sc + 0, 1024 * sizeof(float));
            memcpy(qkvg_sc + 1024, sc + 1792, 12 * sizeof(float));
            eng->layers[l].wqkv_sc  = pmc_zg_buf_priv_copy(d, blit, qkvg_sc,   1036 * sizeof(float));
            free(qkvg_sc);
            eng->layers[l].wo_sc    = pmc_zg_buf_priv_copy(d, blit, sc + 1024, 768 * sizeof(float));
            eng->layers[l].wgate_sc = pmc_zg_buf_priv_copy(d, blit, sc + 1792, 12 * sizeof(float));
            /* Pack wffgu into MatFormer prefix-first layout (0 extra VRAM):
               [0..639]=gate[0..639], [640..1279]=up[0..639], [1280..1919]=gate[640..1279], [1920..2559]=up[640..1279] */
            float *ffgu_sc_mf = (float *)malloc(2560 * sizeof(float));
            memcpy(ffgu_sc_mf + 0,    sc + 1804 + 0,    640 * sizeof(float));
            memcpy(ffgu_sc_mf + 640,  sc + 1804 + 1280, 640 * sizeof(float));
            memcpy(ffgu_sc_mf + 1280, sc + 1804 + 640,  640 * sizeof(float));
            memcpy(ffgu_sc_mf + 1920, sc + 1804 + 1920, 640 * sizeof(float));
            eng->layers[l].wffgu_sc = pmc_zg_buf_priv_copy(d, blit, ffgu_sc_mf, 2560 * sizeof(float));
            free(ffgu_sc_mf);
            eng->layers[l].wfd_sc   = pmc_zg_buf_priv_copy(d, blit, sc + 4364, 768 * sizeof(float));

            int8_t *qkvg_i8 = (int8_t *)calloc(1088ULL * 768ULL, 1);
            memcpy(qkvg_i8, layers[l].wqkv_i8, 1024ULL * 768ULL);
            memcpy(qkvg_i8 + 1024ULL * 768ULL, layers[l].wgate_i8, 12ULL * 768ULL);
            eng->layers[l].wqkv_i8  = pmc_zg_buf_priv_copy(d, blit, qkvg_i8, 1088ULL * 768ULL);
            free(qkvg_i8);
            eng->layers[l].wo_i8    = pmc_zg_buf_priv_copy(d, blit, layers[l].wo_i8,    768ULL * 768ULL);
            eng->layers[l].wgate_i8 = pmc_zg_buf_priv_copy(d, blit, layers[l].wgate_i8, 12ULL * 768ULL);
            int8_t *ffgu_i8_mf = (int8_t *)malloc(2560ULL * 768ULL);
            memcpy(ffgu_i8_mf + 0ULL * 768ULL,    layers[l].wffgu_i8 + 0ULL * 768ULL,    640ULL * 768ULL);
            memcpy(ffgu_i8_mf + 640ULL * 768ULL,  layers[l].wffgu_i8 + 1280ULL * 768ULL, 640ULL * 768ULL);
            memcpy(ffgu_i8_mf + 1280ULL * 768ULL, layers[l].wffgu_i8 + 640ULL * 768ULL,  640ULL * 768ULL);
            memcpy(ffgu_i8_mf + 1920ULL * 768ULL, layers[l].wffgu_i8 + 1920ULL * 768ULL, 640ULL * 768ULL);
            eng->layers[l].wffgu_i8 = pmc_zg_buf_priv_copy(d, blit, ffgu_i8_mf, 2560ULL * 768ULL);
            free(ffgu_i8_mf);
            eng->layers[l].wfd_i8   = pmc_zg_buf_priv_copy(d, blit, layers[l].wfd_i8,   768ULL * 1280ULL);
        }
        [blit endEncoding];
        [bcmd commit];
        [bcmd waitUntilCompleted];
        return pmc_zg_ensure_scratch(eng, 512);
    }
}

static void pmc_zg_encode_gemm_i8(
    PmcZgMetalEngine *eng,
    id<MTLComputeCommandEncoder> enc,
    id<MTLBuffer> x_i8,
    id<MTLBuffer> w_i8,
    id<MTLBuffer> y_i32,
    uint32_t T_pad,
    uint32_t N,
    uint32_t K,
    uint32_t K_stride
) {
    PmcZgGemmParams gp = {T_pad, N, K, K_stride};
    if (eng->has_metal4) {
        if (T_pad <= 32u && eng->p_gemm_m4_32x32) {
            [enc setComputePipelineState:eng->p_gemm_m4_32x32];
            [enc setBuffer:x_i8  offset:0 atIndex:0];
            [enc setBuffer:w_i8  offset:0 atIndex:1];
            [enc setBuffer:y_i32 offset:0 atIndex:2];
            [enc setBytes:&gp    length:sizeof(gp) atIndex:3];
            [enc dispatchThreadgroups:MTLSizeMake(N >> 5, T_pad >> 5, 1) threadsPerThreadgroup:MTLSizeMake(64, 1, 1)];
        } else if (T_pad <= 64u && eng->p_gemm_m4_64x32) {
            [enc setComputePipelineState:eng->p_gemm_m4_64x32];
            [enc setBuffer:x_i8  offset:0 atIndex:0];
            [enc setBuffer:w_i8  offset:0 atIndex:1];
            [enc setBuffer:y_i32 offset:0 atIndex:2];
            [enc setBytes:&gp    length:sizeof(gp) atIndex:3];
            [enc dispatchThreadgroups:MTLSizeMake(N >> 5, T_pad >> 6, 1) threadsPerThreadgroup:MTLSizeMake(64, 1, 1)];
        } else {
            [enc setComputePipelineState:eng->p_gemm_m4];
            [enc setBuffer:x_i8  offset:0 atIndex:0];
            [enc setBuffer:w_i8  offset:0 atIndex:1];
            [enc setBuffer:y_i32 offset:0 atIndex:2];
            [enc setBytes:&gp    length:sizeof(gp) atIndex:3];
            [enc dispatchThreadgroups:MTLSizeMake(N >> 6, T_pad >> 6, 1) threadsPerThreadgroup:MTLSizeMake(128, 1, 1)];
        }
    } else {
        if (T_pad >= 128u && (T_pad & 63u) == 0u && eng->p_gemm_m3_64x64) {
            [enc setComputePipelineState:eng->p_gemm_m3_64x64];
            [enc setBuffer:x_i8  offset:0 atIndex:0];
            [enc setBuffer:w_i8  offset:0 atIndex:1];
            [enc setBuffer:y_i32 offset:0 atIndex:2];
            [enc setBytes:&gp    length:sizeof(gp) atIndex:3];
            [enc dispatchThreadgroups:MTLSizeMake(N >> 6, T_pad >> 6, 1) threadsPerThreadgroup:MTLSizeMake(128, 1, 1)];
        } else {
            [enc setComputePipelineState:eng->p_gemm_m3];
            [enc setBuffer:x_i8  offset:0 atIndex:0];
            [enc setBuffer:w_i8  offset:0 atIndex:1];
            [enc setBuffer:y_i32 offset:0 atIndex:2];
            [enc setBytes:&gp    length:sizeof(gp) atIndex:3];
            [enc dispatchThreadgroups:MTLSizeMake(N >> 6, T_pad >> 5, 1) threadsPerThreadgroup:MTLSizeMake(128, 1, 1)];
        }
    }
}

int pmc_zg_metal_forward_ex(
    PmcZgMetalEngine *eng,
    const int32_t *token_ids,
    const int32_t *doc_ids,
    const int32_t *cand_ids,
    const int32_t *rope_pos,
    int n_tokens,
    int state_len,
    int ffn_dim,
    float *out_logits,
    double *out_gpu_ms,
    char *err,
    size_t errcap
) {
    if (!eng || n_tokens < 1 || n_tokens > 4096) {
        pmc_zg_set_err(err, errcap, "invalid token count for Metal forward");
        return -1;
    }
    uint32_t f_dim = (ffn_dim == 640) ? 640u : 1280u;
    @autoreleasepool {
        uint32_t T = (uint32_t)n_tokens;
        uint32_t T_pad;
        if (eng->has_metal4) {
            T_pad = (T <= 32u && eng->p_gemm_m4_32x32) ? 32u : ((T + 63u) & ~63u);
        } else {
            T_pad = (T >= 128u && eng->p_gemm_m3_64x64) ? ((T + 63u) & ~63u) : ((T + 31u) & ~31u);
        }
        pmc_zg_ensure_scratch(eng, (int)T_pad);

        int32_t *p_tok = (int32_t *)[eng->b_tok contents];
        int32_t *p_doc = (int32_t *)[eng->b_doc contents];
        int32_t *p_cnd = (int32_t *)[eng->b_cnd contents];
        int32_t *p_pos = (int32_t *)[eng->b_pos contents];
        memcpy(p_tok, token_ids, T * sizeof(int32_t));
        memcpy(p_doc, doc_ids,   T * sizeof(int32_t));
        memcpy(p_cnd, cand_ids,  T * sizeof(int32_t));
        memcpy(p_pos, rope_pos,  T * sizeof(int32_t));
        if (T_pad > T) {
            memset(p_tok + T, 0, (T_pad - T) * sizeof(int32_t));
            memset(p_doc + T, 0, (T_pad - T) * sizeof(int32_t));
            memset(p_cnd + T, 0, (T_pad - T) * sizeof(int32_t));
            memset(p_pos + T, 0, (T_pad - T) * sizeof(int32_t));
        }

        id<MTLCommandBuffer> cmd = [eng->queue commandBufferWithUnretainedReferences];
        id<MTLComputeCommandEncoder> enc = [cmd computeCommandEncoder];

        PmcZgEmbedParams ep = {T, T_pad};
        [enc setComputePipelineState:eng->p_embed];
        [enc setBuffer:eng->b_emb_c offset:0 atIndex:0];
        [enc setBuffer:eng->b_emb_s offset:0 atIndex:1];
        [enc setBuffer:eng->b_tok   offset:0 atIndex:2];
        [enc setBuffer:eng->b_xh    offset:0 atIndex:3];
        [enc setBuffer:eng->b_x0kv  offset:0 atIndex:4];
        [enc setBytes:&ep length:sizeof(ep) atIndex:5];
        uint32_t emb_th = T_pad * 768u;
        [enc dispatchThreadgroups:MTLSizeMake((emb_th + 255u) >> 8, 1, 1) threadsPerThreadgroup:MTLSizeMake(256, 1, 1)];

        /* Use FP32-accumulating zg_attn_m3_hd64 on compact candidate-scoring sequences (<= 383 tokens)
           and Metal 4 FP32-accumulating FlashAttention (`ct_O` in float) for 384..4096-token sweeps! */
        const int use_m4_attn = eng->has_metal4 && (n_tokens >= 384);
        const float q_scale = use_m4_attn ? (0.125f * 1.4426950408889634f) : 0.125f;
        const uint32_t qkv_rows = use_m4_attn ? T_pad : T;

        for (int l = 0; l < 16; l++) {
            const PmcZgLayerBufs *lb = &eng->layers[l];
            PmcZgNormI8Params np1 = {T, T_pad, eng->eps, (l > 0) ? 1u : 0u, 0u};
            [enc setComputePipelineState:eng->p_res_norm_i8];
            [enc setBuffer:eng->b_xh        offset:0 atIndex:0];
            [enc setBuffer:eng->b_res_i32   offset:0 atIndex:1];
            [enc setBuffer:eng->b_act_sc    offset:0 atIndex:2];
            [enc setBuffer:(l > 0 ? eng->layers[l - 1].wfd_sc : lb->wfd_sc) offset:0 atIndex:3];
            [enc setBuffer:lb->rms_a        offset:0 atIndex:4];
            [enc setBuffer:eng->b_norm_f32  offset:0 atIndex:5];
            [enc setBuffer:eng->b_act768_i8 offset:0 atIndex:6];
            [enc setBuffer:eng->b_act_sc    offset:0 atIndex:7];
            [enc setBytes:&np1 length:sizeof(np1) atIndex:8];
            [enc dispatchThreadgroups:MTLSizeMake(T_pad, 1, 1) threadsPerThreadgroup:MTLSizeMake(192, 1, 1)];

            pmc_zg_encode_gemm_i8(eng, enc, eng->b_act768_i8, lb->wqkv_i8, eng->b_qkv_i32, T_pad, 1088u, 768u, 768u);

            PmcZgQkvRopeParams rp = {T, T_pad, eng->eps, lb->x0_alpha, q_scale};
            [enc setComputePipelineState:eng->p_qkv_rope];
            [enc setBuffer:eng->b_qkv_i32  offset:0 atIndex:0];
            [enc setBuffer:eng->b_act_sc   offset:0 atIndex:1];
            [enc setBuffer:lb->wqkv_sc     offset:0 atIndex:2];
            [enc setBuffer:lb->rms_q       offset:0 atIndex:3];
            [enc setBuffer:lb->rms_k       offset:0 atIndex:4];
            [enc setBuffer:eng->b_x0kv     offset:0 atIndex:5];
            [enc setBuffer:eng->b_pos      offset:0 atIndex:6];
            [enc setBuffer:eng->b_inv_freq offset:0 atIndex:7];
            [enc setBuffer:eng->b_q_h      offset:0 atIndex:8];
            [enc setBuffer:eng->b_k_h      offset:0 atIndex:9];
            [enc setBuffer:eng->b_v_h      offset:0 atIndex:10];
            [enc setBuffer:eng->b_gate_sig offset:0 atIndex:11];
            [enc setBytes:&rp length:sizeof(rp) atIndex:12];
            [enc dispatchThreadgroups:MTLSizeMake(2, qkv_rows, 1) threadsPerThreadgroup:MTLSizeMake(256, 1, 1)];

            uint32_t is_glb = (l >= 3 && (l % 4) == 3) ? 1u : 0u;
            PmcZgAttnParams ap = {T, T_pad, (uint32_t)(state_len > 0 ? state_len : 0), eng->window, is_glb};
            if (use_m4_attn) {
                [enc setComputePipelineState:eng->p_attn_m4];
                [enc setBuffer:eng->b_q_h      offset:0 atIndex:0];
                [enc setBuffer:eng->b_k_h      offset:0 atIndex:1];
                [enc setBuffer:eng->b_v_h      offset:0 atIndex:2];
                [enc setBuffer:eng->b_gate_sig offset:0 atIndex:3];
                [enc setBuffer:eng->b_doc      offset:0 atIndex:4];
                [enc setBuffer:eng->b_cnd      offset:0 atIndex:5];
                [enc setBuffer:eng->b_pos      offset:0 atIndex:6];
                [enc setBuffer:eng->b_ogated_h offset:0 atIndex:7];
                [enc setBytes:&ap length:sizeof(ap) atIndex:8];
                [enc dispatchThreadgroups:MTLSizeMake(12, (T + 31u) >> 5, 1) threadsPerThreadgroup:MTLSizeMake(128, 1, 1)];
            } else {
                [enc setComputePipelineState:eng->p_attn_m3];
                [enc setBuffer:eng->b_q_h      offset:0 atIndex:0];
                [enc setBuffer:eng->b_k_h      offset:0 atIndex:1];
                [enc setBuffer:eng->b_v_h      offset:0 atIndex:2];
                [enc setBuffer:eng->b_gate_sig offset:0 atIndex:3];
                [enc setBuffer:eng->b_doc      offset:0 atIndex:4];
                [enc setBuffer:eng->b_cnd      offset:0 atIndex:5];
                [enc setBuffer:eng->b_pos      offset:0 atIndex:6];
                [enc setBuffer:eng->b_ogated_h offset:0 atIndex:7];
                [enc setBytes:&ap length:sizeof(ap) atIndex:8];
                [enc dispatchThreadgroups:MTLSizeMake(12, T, 1) threadsPerThreadgroup:MTLSizeMake(32, 1, 1)];
            }

            [enc setComputePipelineState:eng->p_quant_h768];
            [enc setBuffer:eng->b_ogated_h  offset:0 atIndex:0];
            [enc setBuffer:eng->b_act768_i8 offset:0 atIndex:1];
            [enc setBuffer:eng->b_act_sc    offset:0 atIndex:2];
            [enc setBytes:&ep length:sizeof(ep) atIndex:3];
            [enc dispatchThreadgroups:MTLSizeMake(T_pad, 1, 1) threadsPerThreadgroup:MTLSizeMake(192, 1, 1)];

            pmc_zg_encode_gemm_i8(eng, enc, eng->b_act768_i8, lb->wo_i8, eng->b_res_i32, T_pad, 768u, 768u, 768u);

            PmcZgNormI8Params np2 = {T, T_pad, eng->eps, 1u, 0u};
            [enc setComputePipelineState:eng->p_res_norm_i8];
            [enc setBuffer:eng->b_xh        offset:0 atIndex:0];
            [enc setBuffer:eng->b_res_i32   offset:0 atIndex:1];
            [enc setBuffer:eng->b_act_sc    offset:0 atIndex:2];
            [enc setBuffer:lb->wo_sc        offset:0 atIndex:3];
            [enc setBuffer:lb->rms_f        offset:0 atIndex:4];
            [enc setBuffer:eng->b_norm_f32  offset:0 atIndex:5];
            [enc setBuffer:eng->b_act768_i8 offset:0 atIndex:6];
            [enc setBuffer:eng->b_act_sc    offset:0 atIndex:7];
            [enc setBytes:&np2 length:sizeof(np2) atIndex:8];
            [enc dispatchThreadgroups:MTLSizeMake(T_pad, 1, 1) threadsPerThreadgroup:MTLSizeMake(192, 1, 1)];

            pmc_zg_encode_gemm_i8(eng, enc, eng->b_act768_i8, lb->wffgu_i8, eng->b_ffgu_i32, T_pad, f_dim * 2u, 768u, 768u);

            PmcZgSwigluParams sp = {T, T_pad, f_dim};
            [enc setComputePipelineState:eng->p_swiglu_i8];
            [enc setBuffer:eng->b_ffgu_i32   offset:0 atIndex:0];
            [enc setBuffer:eng->b_act_sc     offset:0 atIndex:1];
            [enc setBuffer:lb->wffgu_sc      offset:0 atIndex:2];
            [enc setBuffer:eng->b_act1280_i8 offset:0 atIndex:3];
            [enc setBuffer:eng->b_act_sc     offset:0 atIndex:4];
            [enc setBytes:&sp length:sizeof(sp) atIndex:5];
            [enc dispatchThreadgroups:MTLSizeMake(T_pad, 1, 1)
                 threadsPerThreadgroup:MTLSizeMake(f_dim == 640u ? 160u : 256u, 1, 1)];

            pmc_zg_encode_gemm_i8(eng, enc, eng->b_act1280_i8, lb->wfd_i8, eng->b_res_i32, T_pad, 768u, f_dim, 1280u);
        }

        PmcZgNormI8Params np_fin = {T, T_pad, eng->eps, 1u, 1u};
        [enc setComputePipelineState:eng->p_res_norm_i8];
        [enc setBuffer:eng->b_xh              offset:0 atIndex:0];
        [enc setBuffer:eng->b_res_i32         offset:0 atIndex:1];
        [enc setBuffer:eng->b_act_sc          offset:0 atIndex:2];
        [enc setBuffer:eng->layers[15].wfd_sc offset:0 atIndex:3];
        [enc setBuffer:eng->b_fnorm           offset:0 atIndex:4];
        [enc setBuffer:eng->b_norm_f32        offset:0 atIndex:5];
        [enc setBuffer:eng->b_act768_i8       offset:0 atIndex:6];
        [enc setBuffer:eng->b_act_sc          offset:0 atIndex:7];
        [enc setBytes:&np_fin length:sizeof(np_fin) atIndex:8];
        [enc dispatchThreadgroups:MTLSizeMake(T_pad, 1, 1) threadsPerThreadgroup:MTLSizeMake(192, 1, 1)];

        [enc setComputePipelineState:eng->p_heads26];
        [enc setBuffer:eng->b_norm_f32 offset:0 atIndex:0];
        [enc setBuffer:eng->b_wheads   offset:0 atIndex:1];
        [enc setBuffer:eng->b_bheads   offset:0 atIndex:2];
        [enc setBuffer:eng->b_logits   offset:0 atIndex:3];
        [enc setBytes:&T length:sizeof(T) atIndex:4];
        [enc dispatchThreadgroups:MTLSizeMake(7, T, 1) threadsPerThreadgroup:MTLSizeMake(128, 1, 1)];

        [enc endEncoding];
        [cmd commit];
        [cmd waitUntilCompleted];
        if ([cmd status] != MTLCommandBufferStatusCompleted) {
            pmc_zg_set_err(err, errcap, [[cmd error] localizedDescription] ? [[[cmd error] localizedDescription] UTF8String] : "Metal command failed");
            return -1;
        }
        if (out_gpu_ms) {
            double gs = [cmd GPUStartTime], ge = [cmd GPUEndTime];
            *out_gpu_ms = (ge > gs && gs > 0.0) ? ((ge - gs) * 1000.0) : 0.0;
        }
        memcpy(out_logits, [eng->b_logits contents], (size_t)T * 26ULL * sizeof(float));
        return 0;
    }
}

int pmc_zg_metal_forward(
    PmcZgMetalEngine *eng,
    const int32_t *token_ids,
    const int32_t *doc_ids,
    const int32_t *cand_ids,
    const int32_t *rope_pos,
    int n_tokens,
    int state_len,
    float *out_logits,
    double *out_gpu_ms,
    char *err,
    size_t errcap
) {
    return pmc_zg_metal_forward_ex(
        eng, token_ids, doc_ids, cand_ids, rope_pos,
        n_tokens, state_len, 1280, out_logits, out_gpu_ms, err, errcap
    );
}

int pmc_zg_metal_copy_last_norm_f32(
    PmcZgMetalEngine *eng,
    int n_tokens,
    float *out_xn
) {
    if (!eng || !eng->b_norm_f32 || !out_xn || n_tokens < 1 || n_tokens > eng->cap_tpad) return -1;
    const void *src = [eng->b_norm_f32 contents];
    if (!src) return -1;
    memcpy(out_xn, src, (size_t)n_tokens * 768ULL * sizeof(float));
    return 0;
}
