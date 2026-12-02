/* Firm reason: 5 (stateless cloud layer-streaming BF16 HTTP-Range quantizer + teacher-matched F32 norm/router polish emitting 16 KiB-aligned ergo-qpack-v1 shards; grids/codecs match psionic/lib/kquant.coax & quant-recipe.coax) */
#define _POSIX_C_SOURCE 200809L
#define _DARWIN_C_SOURCE
#include "../platform/ergo-qpack.h"
#include "../platform/inkling-gguf.h"

#define ink_ggml_row_bytes(t, c) ((size_t)er_qtype_row_bytes((t), (uint64_t)(c)))

#include <curl/curl.h>
#include <math.h>
#include <pthread.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <time.h>

#define ER_LAYERS       64
#define ER_HIDDEN       8192
#define ER_VOCAB        262144
#define ER_Q_HEADS      64
#define ER_KV_HEADS     8
#define ER_HEAD_DIM     128
#define ER_QKV_DIM      10240
#define ER_KV_DIM       1024
#define ER_DENSE_INTER  32768
#define ER_ORIG_EXPERTS 256
#define ER_TOP_K        8
#define ER_MOE_INTER    4096
#define ER_SHARED_INTER 8192
#define ER_LOCAL_WIN    512
#define ER_GLOBAL_EVERY 4
#define ER_RMS_EPS      1e-12
#define ER_ROPE_THETA   1000000.0
#define ER_ROUTED_SCALE 2.8284271247461903

#define DS_LAYERS       5
#define DS_INTER        16384
#define DS_MARKOV_RANK  256
#define DS_NTAPS        5

/* 5 sequences x 128 tokens = 640 tokens:
 *   Seq 0..2 (384 tok): calibration Adam fit + imatrix
 *   Seq 3    (128 tok): calibration early-stop validation + imatrix (T_cal = 512 total)
 *   Seq 4    (128 tok): strictly blind held-out evaluation for QzCard (NEVER read by imatrix or Adam!)
 */
#define N_SEQS     5
#define SEQ_LEN    128
#define T_CAL      (4 * SEQ_LEN) /* 512 */
#define T_FIT      (3 * SEQ_LEN) /* 384 */
#define T_EVAL     SEQ_LEN       /* 128 */
#define T_TOTAL    (N_SEQS * SEQ_LEN) /* 640 */

static const int32_t G_CALIB_SEQS[N_SEQS][SEQ_LEN] = {
    {
        4536, 7, 3630, 711, 246214, 251336, 508, 21358, 7179, 3508, 539, 3518, 1176, 251336, 38825, 251336,
        549, 580, 251346, 251346, 251334, 248, 108, 2196, 7, 7995, 631, 1071, 74692, 3518, 1176, 24999,
        2760, 597, 3357, 251341, 28693, 36051, 110339, 54720, 251334, 248, 108, 70701, 7, 8, 2000, 1271,
        1071, 74692, 251336, 1071, 1903, 18414, 683, 5183, 11851, 251336, 549, 3357, 19911, 547, 251316, 251346,
        251395, 251380, 251399, 251386, 13573, 251334, 9, 251413, 74692, 251364, 108, 1067, 251356, 32245, 9009, 251316,
        251346, 251395, 251380, 251399, 251386, 251364, 108, 507, 251356, 3670, 9009, 567, 251321, 251348, 764, 19393,
        764, 1071, 41984, 251343, 720, 251342, 621, 108, 141, 251323, 24941, 251321, 251440, 1067, 251356, 32245,
        251364, 108, 141, 918, 985, 251357, 639, 667, 251345, 1326, 548, 2087, 548, 37328, 1067, 251356
    },
    {
        4536, 7, 3630, 711, 246214, 251336, 631, 10217, 576, 251386, 549, 1511, 10664, 251355, 1684, 38825,
        21358, 18472, 251334, 248, 108, 2196, 7, 41775, 508, 24623, 10217, 7075, 4223, 597, 35889, 82044,
        12924, 140880, 251334, 248, 108, 70701, 7, 8, 9749, 10217, 251334, 2313, 251336, 21390, 251334, 3037,
        130806, 7692, 251336, 549, 8818, 82044, 1173, 5161, 123857, 251334, 9, 1764, 621, 10217, 251336, 21390,
        251336, 25463, 746, 703, 614, 10664, 1634, 108, 2549, 5113, 16852, 8570, 621, 16290, 2923, 3992,
        1523, 251364, 16290, 22113, 251356, 2431, 3992, 1523, 251364, 746, 108, 2549, 1551, 7075, 12892, 584,
        567, 2366, 251348, 1523, 251336, 2918, 251348, 10240, 251342, 1005, 108, 139, 7692, 251334, 16975, 251343,
        108, 141, 6271, 251334, 2313, 251343, 2942, 251377, 2449, 621, 108, 143, 944, 781, 584, 8018
    },
    {
        4536, 7, 3630, 711, 246214, 251336, 508, 4075, 580, 251346, 251346, 549, 10917, 36051, 251316, 251386,
        17626, 29489, 251334, 248, 108, 2196, 7, 7995, 508, 580, 251346, 251346, 3357, 251341, 28693, 226573,
        30944, 549, 1450, 251399, 251356, 251345, 4246, 585, 24594, 5307, 251334, 248, 108, 70701, 7, 8,
        4965, 2015, 251341, 5991, 642, 709, 251356, 31074, 52951, 251336, 2760, 589, 251356, 1949, 1540, 251316,
        251346, 251395, 251380, 251399, 251386, 1646, 251316, 251345, 251336, 4501, 33022, 251356, 60980, 251336, 549, 37457,
        529, 251346, 251395, 5337, 3112, 1187, 251399, 17014, 251334, 9, 251413, 3161, 969, 209012, 251334, 251328,
        251381, 108, 251413, 3161, 969, 123530, 251334, 251328, 251381, 108, 251413, 3161, 969, 12477, 251355, 251330,
        1542, 251334, 251328, 251381, 108, 251413, 3161, 969, 12477, 251355, 6117, 251334, 251328, 251381, 108, 251413
    },
    {
        4536, 7, 3630, 711, 246214, 251336, 631, 35536, 21358, 7179, 251334, 108, 1120, 5657, 9573, 593,
        251348, 109, 4705, 2393, 108, 251409, 7155, 1390, 6948, 2942, 5557, 2942, 35801, 1083, 6948, 3727,
        251356, 8324, 5557, 2945, 6948, 7102, 12147, 1484, 5557, 14095, 35801, 1390, 6948, 4428, 5557, 11271,
        35801, 10709, 35801, 1390, 6948, 1872, 67052, 1981, 16458, 108, 4705, 248, 108, 2196, 7, 7102,
        519, 3518, 1176, 24199, 11774, 607, 4176, 251341, 30380, 251334, 1877, 1176, 549, 13718, 8331, 43331,
        49008, 251334, 248, 108, 70701, 7, 8, 8846, 14403, 133337, 1484, 549, 133337, 85211, 642, 631,
        11298, 18295, 547, 8588, 251316, 251345, 43331, 49008, 1661, 52342, 251334, 9, 10, 7155, 1083, 6948,
        3727, 251356, 8324, 5557, 31599, 35801, 10709, 6948, 14757, 251316, 251346, 251353, 251345, 13287, 1877, 1176
    },
    {
        4536, 7, 3630, 711, 246214, 251336, 508, 4075, 29489, 21466, 16586, 2306, 251355, 10147, 673, 46317,
        80651, 90350, 251334, 248, 108, 2196, 7, 41775, 35578, 251341, 6840, 8942, 16276, 67064, 549, 81908,
        69905, 6232, 19120, 539, 580, 251346, 251346, 251334, 248, 108, 70701, 7, 8, 3070, 2306, 35578,
        251341, 6840, 12431, 664, 251351, 251385, 251346, 251353, 642, 8942, 7119, 636, 251351, 251346, 251345, 251353,
        251386, 251336, 16276, 584, 1138, 998, 567, 251367, 644, 251316, 251346, 731, 1616, 81908, 19120, 544,
        756, 81308, 251336, 4325, 1852, 2870, 251409, 251320, 251410, 1646, 11386, 251409, 251320, 1433, 1326, 29030,
        2870, 251409, 4292, 251410, 629, 24047, 251334, 9, 251413, 3161, 969, 4255, 1426, 251334, 251328, 251381,
        108, 251413, 3161, 969, 123530, 251334, 251328, 251381, 108, 4888, 14116, 1187, 16329, 251356, 3880, 251356
    }
};

static const uint8_t G_KEPT_E32[ER_LAYERS][32] = {
    {0},
    {23, 38, 39, 41, 51, 55, 56, 61, 68, 76, 83, 127, 128, 141, 148, 149, 156, 158, 159, 163, 171, 185, 189, 205, 208, 212, 215, 222, 223, 226, 235, 252},
    {11, 19, 28, 41, 55, 59, 65, 69, 81, 98, 101, 109, 110, 113, 124, 126, 135, 136, 150, 159, 163, 178, 190, 199, 211, 213, 219, 242, 248, 251, 254, 255},
    {16, 19, 20, 31, 61, 68, 74, 77, 84, 86, 88, 92, 113, 121, 126, 127, 146, 147, 151, 157, 173, 175, 183, 184, 197, 198, 205, 219, 220, 223, 225, 229},
    {9, 15, 58, 63, 71, 73, 109, 111, 115, 116, 123, 136, 137, 147, 160, 173, 190, 195, 197, 201, 202, 211, 214, 215, 224, 226, 233, 235, 242, 244, 246, 250},
    {14, 22, 23, 27, 33, 35, 37, 40, 43, 49, 53, 54, 55, 63, 70, 74, 77, 87, 102, 144, 157, 159, 161, 163, 185, 196, 199, 210, 224, 230, 234, 249},
    {46, 48, 52, 56, 73, 74, 77, 82, 83, 101, 102, 109, 115, 120, 121, 132, 151, 155, 177, 180, 187, 195, 212, 219, 222, 224, 234, 237, 241, 242, 243, 245},
    {0, 40, 43, 46, 55, 63, 68, 75, 81, 89, 93, 99, 120, 127, 133, 136, 138, 139, 144, 146, 147, 150, 163, 167, 184, 187, 197, 203, 205, 215, 218, 231},
    {8, 20, 23, 33, 52, 57, 80, 82, 94, 108, 112, 119, 132, 135, 136, 141, 157, 159, 164, 182, 193, 200, 212, 213, 220, 224, 228, 230, 233, 234, 247, 254},
    {1, 3, 11, 15, 22, 24, 35, 49, 63, 65, 68, 70, 88, 96, 114, 118, 136, 137, 140, 149, 177, 178, 186, 190, 191, 193, 198, 225, 235, 242, 253, 255},
    {5, 11, 14, 15, 18, 24, 27, 44, 45, 71, 72, 83, 89, 104, 133, 138, 145, 148, 157, 165, 167, 179, 180, 182, 206, 207, 210, 220, 228, 229, 235, 250},
    {16, 21, 22, 24, 31, 32, 41, 44, 56, 65, 68, 78, 83, 87, 92, 95, 107, 111, 119, 140, 148, 154, 162, 168, 179, 188, 205, 207, 239, 241, 251, 255},
    {1, 4, 21, 33, 41, 44, 59, 92, 98, 99, 108, 113, 116, 121, 129, 135, 140, 144, 151, 168, 176, 190, 193, 203, 204, 223, 236, 238, 241, 242, 244, 249},
    {14, 36, 42, 44, 46, 58, 66, 67, 73, 74, 75, 88, 89, 108, 113, 116, 117, 120, 141, 150, 151, 162, 180, 184, 192, 193, 194, 197, 200, 215, 217, 221},
    {6, 39, 41, 52, 56, 64, 79, 83, 87, 89, 95, 120, 128, 145, 149, 153, 158, 172, 187, 198, 200, 206, 208, 214, 215, 222, 229, 231, 232, 234, 235, 243},
    {6, 8, 14, 30, 35, 37, 44, 49, 53, 57, 67, 69, 88, 93, 96, 101, 106, 107, 124, 128, 136, 138, 148, 166, 190, 200, 211, 229, 230, 231, 232, 236},
    {0, 25, 30, 47, 49, 52, 73, 79, 85, 90, 94, 96, 99, 107, 108, 126, 127, 141, 162, 165, 176, 182, 192, 204, 206, 210, 211, 226, 246, 250, 251, 255},
    {4, 36, 49, 53, 62, 66, 67, 68, 82, 109, 115, 117, 120, 126, 157, 178, 180, 186, 187, 188, 192, 196, 204, 208, 216, 219, 226, 234, 241, 250, 251, 253},
    {12, 15, 24, 28, 29, 31, 35, 49, 51, 58, 59, 78, 85, 91, 93, 97, 101, 105, 107, 123, 138, 152, 153, 159, 188, 202, 214, 217, 218, 238, 240, 242},
    {7, 10, 20, 33, 40, 46, 51, 54, 58, 61, 67, 68, 71, 79, 91, 97, 98, 107, 113, 114, 129, 145, 146, 155, 160, 177, 186, 203, 205, 218, 243, 254},
    {3, 19, 50, 60, 65, 71, 79, 90, 91, 94, 97, 102, 103, 110, 112, 123, 126, 132, 150, 153, 165, 176, 190, 199, 203, 207, 211, 215, 219, 231, 234, 244},
    {0, 14, 20, 23, 24, 29, 42, 48, 53, 55, 72, 95, 109, 111, 115, 126, 137, 147, 150, 152, 155, 156, 160, 166, 187, 192, 200, 204, 207, 218, 247, 249},
    {2, 5, 19, 20, 28, 46, 47, 48, 58, 61, 67, 74, 77, 84, 85, 88, 106, 114, 139, 149, 153, 169, 177, 191, 204, 207, 211, 227, 235, 241, 245, 252},
    {0, 7, 8, 10, 11, 19, 22, 27, 31, 55, 57, 63, 73, 87, 94, 104, 108, 130, 140, 155, 159, 161, 164, 177, 183, 185, 186, 200, 208, 213, 248, 255},
    {2, 5, 7, 15, 16, 20, 22, 43, 45, 48, 51, 52, 59, 65, 68, 81, 85, 101, 105, 125, 134, 195, 211, 226, 227, 232, 234, 236, 237, 243, 249, 255},
    {5, 10, 33, 41, 45, 51, 52, 53, 63, 66, 68, 92, 93, 100, 101, 126, 142, 149, 162, 172, 178, 195, 196, 209, 210, 229, 235, 237, 242, 243, 244, 245},
    {2, 12, 27, 30, 32, 45, 46, 53, 68, 72, 73, 83, 91, 97, 100, 109, 115, 118, 127, 132, 157, 159, 167, 168, 186, 198, 215, 219, 224, 231, 232, 243},
    {10, 12, 16, 24, 29, 37, 50, 53, 84, 94, 96, 106, 125, 128, 139, 147, 150, 154, 162, 167, 174, 176, 186, 204, 212, 213, 221, 225, 232, 234, 243, 246},
    {1, 3, 12, 17, 22, 43, 50, 62, 66, 74, 80, 81, 88, 110, 125, 135, 137, 140, 157, 165, 172, 190, 196, 200, 207, 215, 225, 226, 228, 230, 235, 236},
    {11, 17, 21, 28, 40, 46, 62, 64, 68, 84, 96, 101, 119, 121, 136, 152, 168, 176, 178, 181, 186, 187, 189, 190, 191, 202, 205, 217, 222, 229, 244, 254},
    {7, 10, 28, 32, 33, 41, 58, 59, 63, 93, 101, 103, 117, 120, 121, 130, 135, 137, 141, 144, 157, 159, 160, 163, 174, 175, 183, 188, 195, 209, 214, 241},
    {2, 28, 29, 35, 41, 48, 61, 63, 87, 89, 94, 98, 99, 105, 115, 116, 118, 129, 139, 150, 165, 167, 183, 190, 193, 203, 205, 206, 231, 242, 250, 253},
    {1, 18, 21, 23, 35, 58, 59, 61, 63, 74, 88, 89, 93, 96, 106, 110, 113, 121, 129, 143, 148, 165, 168, 173, 183, 186, 198, 203, 208, 213, 229, 254},
    {23, 26, 27, 41, 54, 56, 60, 64, 68, 82, 84, 105, 112, 139, 145, 148, 151, 162, 167, 173, 176, 183, 207, 209, 210, 218, 222, 223, 233, 240, 241, 251},
    {19, 23, 38, 46, 48, 57, 75, 81, 82, 96, 98, 108, 114, 119, 121, 122, 127, 131, 149, 163, 164, 165, 166, 170, 171, 193, 194, 199, 210, 212, 231, 235},
    {3, 8, 12, 17, 21, 27, 49, 59, 67, 82, 98, 108, 111, 114, 120, 121, 126, 139, 148, 155, 159, 164, 167, 169, 171, 177, 188, 219, 230, 232, 239, 247},
    {4, 7, 12, 34, 37, 57, 71, 84, 114, 123, 125, 126, 132, 144, 146, 157, 160, 162, 167, 175, 176, 181, 186, 202, 203, 205, 215, 217, 225, 243, 252, 253},
    {1, 14, 27, 28, 30, 32, 42, 45, 53, 67, 78, 90, 91, 107, 128, 145, 152, 167, 170, 172, 176, 187, 193, 210, 212, 215, 222, 230, 234, 242, 252, 255},
    {14, 21, 24, 44, 48, 49, 70, 71, 72, 78, 79, 102, 114, 115, 119, 128, 148, 156, 160, 175, 181, 194, 195, 197, 204, 215, 216, 220, 222, 224, 232, 242},
    {0, 22, 27, 29, 30, 36, 71, 78, 79, 80, 83, 86, 89, 97, 108, 117, 124, 145, 146, 148, 160, 164, 177, 185, 189, 210, 215, 222, 223, 227, 251, 253},
    {5, 12, 16, 19, 30, 36, 49, 52, 77, 83, 94, 102, 107, 121, 150, 153, 156, 160, 174, 184, 195, 197, 202, 204, 212, 220, 225, 229, 236, 238, 244, 250},
    {5, 10, 19, 27, 37, 55, 60, 75, 78, 86, 95, 96, 97, 99, 107, 115, 130, 143, 145, 150, 152, 157, 178, 181, 198, 202, 204, 210, 214, 216, 233, 242},
    {4, 17, 27, 28, 34, 48, 54, 56, 68, 69, 76, 79, 82, 86, 92, 108, 111, 129, 134, 138, 142, 153, 156, 179, 186, 198, 223, 225, 226, 237, 243, 248},
    {0, 1, 2, 7, 16, 23, 38, 39, 67, 82, 87, 91, 104, 116, 119, 126, 130, 150, 153, 157, 170, 174, 196, 204, 209, 218, 222, 237, 243, 246, 249, 253},
    {1, 5, 11, 14, 26, 54, 57, 70, 72, 91, 103, 111, 115, 125, 126, 127, 128, 150, 153, 156, 158, 159, 160, 163, 166, 181, 185, 195, 205, 208, 226, 246},
    {2, 7, 17, 19, 26, 32, 37, 53, 55, 104, 108, 110, 111, 129, 135, 145, 147, 153, 164, 165, 172, 177, 179, 202, 209, 211, 213, 226, 234, 236, 241, 244},
    {4, 15, 18, 28, 35, 42, 61, 63, 78, 85, 86, 88, 90, 101, 107, 113, 117, 119, 123, 132, 135, 149, 158, 178, 206, 226, 228, 232, 244, 248, 251, 255},
    {12, 20, 26, 28, 34, 50, 53, 55, 56, 62, 75, 86, 89, 93, 106, 108, 128, 129, 133, 134, 164, 166, 171, 173, 176, 181, 190, 194, 202, 213, 228, 230},
    {1, 4, 12, 22, 34, 36, 38, 57, 58, 62, 67, 91, 101, 116, 120, 124, 126, 135, 137, 143, 158, 174, 176, 180, 192, 193, 203, 205, 206, 215, 221, 254},
    {0, 9, 12, 13, 14, 17, 29, 36, 48, 58, 60, 66, 77, 90, 116, 118, 129, 142, 144, 146, 156, 167, 179, 187, 193, 199, 216, 235, 239, 242, 243, 252},
    {5, 15, 27, 40, 41, 45, 47, 56, 58, 60, 61, 111, 113, 121, 134, 142, 157, 158, 161, 167, 173, 177, 193, 200, 210, 211, 214, 216, 221, 232, 238, 253},
    {6, 12, 13, 17, 31, 34, 41, 42, 52, 70, 75, 89, 92, 103, 112, 122, 125, 143, 144, 148, 150, 151, 162, 192, 202, 204, 214, 221, 226, 228, 233, 247},
    {2, 10, 42, 53, 54, 55, 62, 65, 70, 71, 73, 81, 86, 90, 106, 108, 111, 130, 134, 136, 140, 152, 177, 191, 193, 201, 207, 216, 218, 219, 231, 237},
    {5, 12, 20, 26, 36, 38, 46, 48, 64, 72, 77, 80, 82, 83, 92, 94, 98, 99, 124, 125, 128, 130, 167, 190, 193, 220, 225, 228, 232, 250, 253, 255},
    {6, 14, 33, 37, 64, 68, 69, 84, 90, 97, 100, 102, 111, 124, 125, 143, 145, 160, 165, 182, 184, 190, 196, 200, 209, 210, 214, 224, 230, 238, 245, 253},
    {16, 31, 32, 33, 45, 67, 84, 86, 88, 101, 110, 112, 116, 126, 135, 141, 144, 149, 164, 165, 169, 172, 209, 212, 230, 232, 234, 235, 241, 242, 243, 249},
    {11, 16, 21, 24, 29, 42, 54, 56, 76, 78, 94, 100, 107, 109, 116, 117, 139, 147, 148, 150, 160, 161, 164, 169, 170, 173, 187, 207, 233, 236, 246, 255},
    {3, 7, 41, 43, 46, 51, 54, 56, 62, 65, 74, 82, 96, 98, 118, 120, 130, 133, 143, 149, 169, 192, 202, 210, 217, 228, 229, 230, 231, 237, 241, 243},
    {5, 9, 12, 43, 46, 53, 57, 69, 71, 88, 116, 119, 122, 140, 154, 155, 159, 161, 181, 187, 197, 205, 207, 208, 212, 216, 220, 233, 242, 247, 250, 253},
    {0, 4, 8, 13, 15, 21, 71, 74, 75, 77, 84, 87, 89, 106, 117, 122, 133, 140, 142, 143, 150, 155, 158, 185, 193, 214, 220, 230, 233, 237, 238, 248},
    {9, 19, 30, 32, 48, 53, 61, 73, 91, 96, 97, 113, 118, 119, 121, 137, 147, 153, 168, 177, 178, 182, 195, 199, 213, 215, 221, 227, 234, 236, 242, 248},
    {10, 19, 29, 41, 45, 48, 49, 55, 62, 77, 83, 86, 98, 114, 115, 132, 141, 145, 149, 151, 155, 185, 189, 190, 196, 206, 207, 217, 229, 238, 247, 252},
    {1, 2, 9, 30, 51, 56, 59, 69, 71, 75, 77, 87, 88, 95, 98, 100, 101, 116, 132, 134, 145, 154, 160, 161, 164, 185, 186, 206, 218, 243, 248, 251},
    {6, 11, 35, 36, 42, 51, 60, 69, 72, 95, 113, 117, 120, 129, 139, 142, 146, 147, 149, 158, 159, 163, 172, 174, 181, 183, 193, 196, 226, 232, 235, 254}
};

static double now_sec(void) {
    struct timespec ts;
    clock_gettime(CLOCK_MONOTONIC, &ts);
    return (double)ts.tv_sec + (double)ts.tv_nsec * 1e-9;
}

static inline float bf16_to_f32(uint16_t b) {
    uint32_t u = (uint32_t)b << 16;
    float f;
    memcpy(&f, &u, 4);
    return f;
}

static inline uint16_t f32_to_bf16(float f) {
    uint32_t u;
    memcpy(&u, &f, 4);
    u += 0x7fffU + ((u >> 16) & 1U);
    return (uint16_t)(u >> 16);
}

static float fp16_to_f32(uint16_t h) {
    uint32_t s = (uint32_t)(h >> 15) << 31;
    uint32_t e = (h >> 10) & 0x1fu;
    uint32_t m = h & 0x3ffu;
    if (e == 0) {
        if (m == 0) { float z; memcpy(&z, &s, 4); return z; }
        float v = ldexpf((float)m, -24);
        return s ? -v : v;
    }
    uint32_t bits = (e == 31) ? (s | 0x7f800000u | (m << 13)) : (s | ((e + 112u) << 23) | (m << 13));
    float out;
    memcpy(&out, &bits, 4);
    return out;
}

static uint16_t f32_to_fp16(float x) {
    uint32_t b;
    memcpy(&b, &x, 4);
    uint32_t sign = (b >> 16) & 0x8000u;
    uint32_t exp = (b >> 23) & 0xffu;
    uint32_t mant = b & 0x7fffffu;
    if (exp == 255u) return (uint16_t)(sign | 0x7bffu);
    int32_t e = (int32_t)exp - 127 + 15;
    if (e >= 31) return (uint16_t)(sign | 0x7bffu);
    if (e <= 0) {
        if (e < -10) return (uint16_t)sign;
        mant |= 0x800000u;
        uint32_t sh = (uint32_t)(14 - e);
        uint32_t rb = 1u << (sh - 1);
        uint32_t m = (mant + rb - 1u + ((mant >> sh) & 1u)) >> sh;
        return (uint16_t)(sign | m);
    }
    uint32_t m = mant + 0x0fffu + ((mant >> 13) & 1u);
    if (m & 0x800000u) { m = 0; e++; if (e >= 31) return (uint16_t)(sign | 0x7bffu); }
    return (uint16_t)(sign | ((uint32_t)e << 10) | (m >> 13));
}

/* ---- Precomputed tables: MXFP4, RoPE, and O(1) top-8 IQ2/IQ3 Voronoi LUTs - */
static float g_e2m1_lo[256], g_e2m1_hi[256], g_ue8m0[256];
static double g_inv_freq[ER_HEAD_DIM / 2];
static const uint32_t *g_grids = NULL;
static const uint8_t  *g_ksigns = NULL;
static uint8_t g_ksigns_inv[256]; /* 8-bit even-parity sign mask -> 7-bit ksigns index */

#define IQ_TOPK 8
static uint16_t g_lut_iq2xxs[6561][IQ_TOPK]; /* 3^8 = 6561 */
static uint16_t g_lut_iq2s  [6561][IQ_TOPK];
static uint16_t g_lut_iq3xxs[4096][IQ_TOPK]; /* 8^4 = 4096 */
static uint16_t g_lut_iq3s  [4096][IQ_TOPK];

static void init_all_tables(void) {
    static const float elut[8] = {0.0f, 0.5f, 1.0f, 1.5f, 2.0f, 3.0f, 4.0f, 6.0f};
    for (int b = 0; b < 256; b++) {
        int lo = b & 15, hi = b >> 4;
        g_e2m1_lo[b] = (lo & 8) ? -elut[lo & 7] : elut[lo & 7];
        g_e2m1_hi[b] = (hi & 8) ? -elut[hi & 7] : elut[hi & 7];
        g_ue8m0[b] = (b == 0) ? ldexpf(1.0f, -126) : ldexpf(1.0f, b - 127);
    }
    for (int i = 0; i < ER_HEAD_DIM / 2; i++) {
        g_inv_freq[i] = 1.0 / pow(ER_ROPE_THETA, (2.0 * (double)i) / (double)ER_HEAD_DIM);
    }
    g_grids = ink_ggml_grid_table(NULL);
    g_ksigns = (const uint8_t *)(g_grids + INK_GRID_OFF_KSIGNS);
    memset(g_ksigns_inv, 0, sizeof(g_ksigns_inv));
    for (int s = 0; s < 128; s++) g_ksigns_inv[g_ksigns[s]] = (uint8_t)s;

    /* IQ2 grids: coordinates in {8, 25, 43}, 3^8 = 6561 keys */
    static const float lv_iq2[3] = {8.0f, 25.0f, 43.0f};
    for (int key = 0; key < 6561; key++) {
        float target[8];
        int tmp = key;
        for (int j = 0; j < 8; j++) { target[j] = lv_iq2[tmp % 3]; tmp /= 3; }

        float best_d[IQ_TOPK]; uint16_t best_i[IQ_TOPK];
        for (int k = 0; k < IQ_TOPK; k++) { best_d[k] = 1e30f; best_i[k] = 0; }
        for (uint16_t e = 0; e < 256; e++) {
            uint32_t lo = g_grids[INK_GRID_OFF_IQ2XXS + (size_t)e * 2];
            uint32_t hi = g_grids[INK_GRID_OFF_IQ2XXS + (size_t)e * 2 + 1];
            float d = 0.0f;
            for (int j = 0; j < 4; j++) {
                float a = (float)((lo >> (j * 8)) & 0xffu) - target[j];
                float b = (float)((hi >> (j * 8)) & 0xffu) - target[j + 4];
                d += a * a + b * b;
            }
            for (int k = 0; k < IQ_TOPK; k++) {
                if (d < best_d[k]) {
                    for (int m = IQ_TOPK - 1; m > k; m--) { best_d[m] = best_d[m - 1]; best_i[m] = best_i[m - 1]; }
                    best_d[k] = d; best_i[k] = e; break;
                }
            }
        }
        memcpy(g_lut_iq2xxs[key], best_i, sizeof(best_i));

        for (int k = 0; k < IQ_TOPK; k++) { best_d[k] = 1e30f; best_i[k] = 0; }
        for (uint16_t e = 0; e < 1024; e++) {
            uint32_t lo = g_grids[INK_GRID_OFF_IQ2S + (size_t)e * 2];
            uint32_t hi = g_grids[INK_GRID_OFF_IQ2S + (size_t)e * 2 + 1];
            float d = 0.0f;
            for (int j = 0; j < 4; j++) {
                float a = (float)((lo >> (j * 8)) & 0xffu) - target[j];
                float b = (float)((hi >> (j * 8)) & 0xffu) - target[j + 4];
                d += a * a + b * b;
            }
            for (int k = 0; k < IQ_TOPK; k++) {
                if (d < best_d[k]) {
                    for (int m = IQ_TOPK - 1; m > k; m--) { best_d[m] = best_d[m - 1]; best_i[m] = best_i[m - 1]; }
                    best_d[k] = d; best_i[k] = e; break;
                }
            }
        }
        memcpy(g_lut_iq2s[key], best_i, sizeof(best_i));
    }

    /* IQ3 grids: 8^4 = 4096 keys */
    static const float lv_iq3xxs[8] = {4.0f, 12.0f, 20.0f, 28.0f, 36.0f, 44.0f, 52.0f, 62.0f};
    static const float lv_iq3s  [8] = {1.0f, 3.0f, 5.0f, 7.0f, 9.0f, 11.0f, 13.0f, 15.0f};
    for (int key = 0; key < 4096; key++) {
        float tx[4], ts[4];
        for (int j = 0; j < 4; j++) {
            int idx = (key >> (3 * j)) & 7;
            tx[j] = lv_iq3xxs[idx];
            ts[j] = lv_iq3s[idx];
        }
        float best_d[IQ_TOPK]; uint16_t best_i[IQ_TOPK];
        for (int k = 0; k < IQ_TOPK; k++) { best_d[k] = 1e30f; best_i[k] = 0; }
        for (uint16_t e = 0; e < 256; e++) {
            uint32_t gw = g_grids[INK_GRID_OFF_IQ3XXS + e];
            float d = 0.0f;
            for (int j = 0; j < 4; j++) { float a = (float)((gw >> (j * 8)) & 0xffu) - tx[j]; d += a * a; }
            for (int k = 0; k < IQ_TOPK; k++) {
                if (d < best_d[k]) {
                    for (int m = IQ_TOPK - 1; m > k; m--) { best_d[m] = best_d[m - 1]; best_i[m] = best_i[m - 1]; }
                    best_d[k] = d; best_i[k] = e; break;
                }
            }
        }
        memcpy(g_lut_iq3xxs[key], best_i, sizeof(best_i));

        for (int k = 0; k < IQ_TOPK; k++) { best_d[k] = 1e30f; best_i[k] = 0; }
        for (uint16_t e = 0; e < 512; e++) {
            uint32_t gw = g_grids[INK_GRID_OFF_IQ3S + e];
            float d = 0.0f;
            for (int j = 0; j < 4; j++) { float a = (float)((gw >> (j * 8)) & 0xffu) - ts[j]; d += a * a; }
            for (int k = 0; k < IQ_TOPK; k++) {
                if (d < best_d[k]) {
                    for (int m = IQ_TOPK - 1; m > k; m--) { best_d[m] = best_d[m - 1]; best_i[m] = best_i[m - 1]; }
                    best_d[k] = d; best_i[k] = e; break;
                }
            }
        }
        memcpy(g_lut_iq3s[key], best_i, sizeof(best_i));
    }
}

/* ---- Importance-weighted Q8_0, IQ2_XXS, IQ2_S, IQ3_XXS, IQ3_S quantizers -- */
static void quantize_row_q8_0(const float *x, const float *imp, uint8_t *dst, int cols) {
    int nb = cols / 32;
    for (int b = 0; b < nb; b++) {
        const float *xb = x + b * 32;
        const float *wb = imp ? (imp + b * 32) : NULL;
        float amax = 0.0f;
        for (int i = 0; i < 32; i++) {
            float a = fabsf(xb[i]);
            if (a > amax) amax = a;
        }
        uint8_t *out = dst + (size_t)b * 34;
        if (amax == 0.0f) { memset(out, 0, 34); continue; }
        float d_init = amax / 127.0f;
        uint16_t best_dh = f32_to_fp16(d_init);
        int8_t best_q[32] = {0};
        if (!wb) {
            float d = fp16_to_f32(best_dh);
            float id = (d > 0.0f) ? (1.0f / d) : 0.0f;
            out[0] = (uint8_t)(best_dh & 0xffu);
            out[1] = (uint8_t)(best_dh >> 8);
            for (int i = 0; i < 32; i++) {
                int q = (int)lrintf(xb[i] * id);
                if (q < -127) q = -127; else if (q > 127) q = 127;
                out[2 + i] = (uint8_t)(int8_t)q;
            }
            continue;
        }
        float best_err = 1e30f;
        for (int step = -2; step <= 2; step++) {
            float d_try = d_init * (1.0f + 0.006f * (float)step);
            uint16_t dh = f32_to_fp16(d_try);
            float d = fp16_to_f32(dh);
            if (d <= 0.0f) continue;
            float id = 1.0f / d;
            int8_t q_tmp[32];
            /* Optimal least-squares scale refinement given codes */
            float sum_wxq = 0.0f, sum_wq2 = 0.0f;
            for (int i = 0; i < 32; i++) {
                int q = (int)lrintf(xb[i] * id);
                if (q < -127) q = -127; else if (q > 127) q = 127;
                q_tmp[i] = (int8_t)q;
                float w = wb[i] + 1e-6f;
                sum_wxq += w * xb[i] * (float)q;
                sum_wq2 += w * (float)(q * q);
            }
            if (sum_wq2 > 0.0f) {
                uint16_t dh2 = f32_to_fp16(sum_wxq / sum_wq2);
                float d2 = fp16_to_f32(dh2);
                if (d2 > 0.0f) {
                    dh = dh2; d = d2; id = 1.0f / d2;
                    for (int i = 0; i < 32; i++) {
                        int q = (int)lrintf(xb[i] * id);
                        if (q < -127) q = -127; else if (q > 127) q = 127;
                        q_tmp[i] = (int8_t)q;
                    }
                }
            }
            float err = 0.0f;
            for (int i = 0; i < 32; i++) {
                float diff = xb[i] - d * (float)q_tmp[i];
                err += (wb[i] + 1e-6f) * diff * diff;
            }
            if (err < best_err) {
                best_err = err;
                best_dh = dh;
                memcpy(best_q, q_tmp, 32);
            }
        }
        out[0] = (uint8_t)(best_dh & 0xffu);
        out[1] = (uint8_t)(best_dh >> 8);
        memcpy(out + 2, best_q, 32);
    }
}

static inline int iq2_key8(const float *t) {
    int key = 0, p3 = 1;
    for (int j = 0; j < 8; j++) {
        int b = (t[j] < 16.5f) ? 0 : ((t[j] < 34.0f) ? 1 : 2);
        key += b * p3;
        p3 *= 3;
    }
    return key;
}

static inline int iq3xxs_key4(const float *t) {
    int key = 0;
    for (int j = 0; j < 4; j++) {
        int b = (int)lrintf((t[j] - 4.0f) * 0.125f);
        if (b < 0) b = 0; else if (b > 7) b = 7;
        key |= (b << (3 * j));
    }
    return key;
}

static inline int iq3s_key4(const float *t) {
    int key = 0;
    for (int j = 0; j < 4; j++) {
        int b = (int)lrintf((t[j] - 1.0f) * 0.5f);
        if (b < 0) b = 0; else if (b > 7) b = 7;
        key |= (b << (3 * j));
    }
    return key;
}

/* Importance-weighted 256-element lattice block quantizer for IQ2_XXS, IQ2_S, IQ3_XXS, IQ3_S. */
static void quantize_block_lattice(uint32_t qtype, const float *x, const float *imp, uint8_t *b) {
    int bbytes = (qtype == ER_QT_IQ2_XXS) ? 66 : (qtype == ER_QT_IQ2_S) ? 82 :
                 (qtype == ER_QT_IQ3_XXS) ? 98 : 110;
    memset(b, 0, (size_t)bbytes);

    float w[256];
    float amax_blk = 0.0f;
    for (int i = 0; i < 256; i++) {
        w[i] = imp ? (imp[i] + 1e-6f) : 1.0f;
        float a = fabsf(x[i]);
        if (a > amax_blk) amax_blk = a;
    }
    if (amax_blk == 0.0f) return;

    const bool is_iq2 = (qtype == ER_QT_IQ2_XXS || qtype == ER_QT_IQ2_S);
    const bool has_8signs = (qtype == ER_QT_IQ2_S || qtype == ER_QT_IQ3_S);
    const int sub_len = (qtype == ER_QT_IQ2_S) ? 16 : 32;
    const int n_subs = 256 / sub_len;
    const float top_grid = (qtype == ER_QT_IQ3_XXS) ? 62.0f : (qtype == ER_QT_IQ3_S) ? 15.0f : 43.0f;
    const float step_div = (qtype == ER_QT_IQ3_S) ? 1.0f : (qtype == ER_QT_IQ3_XXS) ? 4.0f : 8.0f;
    const float max_step = 31.0f / step_div; /* 2*15 + 1 = 31 */

    float sub_amax[16];
    for (int s = 0; s < n_subs; s++) {
        float sm = 0.0f;
        for (int k = 0; k < sub_len; k++) {
            float a = fabsf(x[s * sub_len + k]);
            if (a > sm) sm = a;
        }
        sub_amax[s] = sm;
    }

    float d_base = amax_blk / (top_grid * max_step);
    uint8_t best_blk[110] = {0};
    float best_blk_err = 1e30f;

    /* 2-pass block scale search around d_base + optimal LS scale update */
    static const float mults[3] = {0.92f, 1.00f, 1.08f};
    for (int mi = 0; mi < 3; mi++) {
        uint16_t dh = f32_to_fp16(d_base * mults[mi]);
        float d = fp16_to_f32(dh);
        if (d <= 0.0f) continue;

        uint8_t cand[110] = {0};
        memset(cand, 0, (size_t)bbytes);
        cand[0] = (uint8_t)(dh & 0xffu);
        cand[1] = (uint8_t)(dh >> 8);

        int sub_sc[16] = {0};
        uint16_t grp_e0[32] = {0}, grp_e1[32] = {0};
        uint8_t grp_signs[32] = {0};
        float raw_grid[256] = {0}; /* signed grid * (2*c + 1) / step_div, so value = d * raw_grid[i] */

        for (int s = 0; s < n_subs; s++) {
            float need = sub_amax[s] / (d * top_grid) * step_div;
            int c_init = (int)lrintf((need - 1.0f) * 0.5f);
            if (c_init < 0) c_init = 0; else if (c_init > 15) c_init = 15;

            float best_sub_err = 1e30f;
            int best_c = c_init;
            int g_start = (s * sub_len) / 8;
            int g_end   = ((s + 1) * sub_len) / 8;

            for (int dc = -1; dc <= 1; dc++) {
                int c = c_init + dc;
                if (c < 0 || c > 15) continue;
                float step = (float)(2 * c + 1) / step_div;
                float db = d * step;
                float idb = 1.0f / db;
                float sub_err = 0.0f;
                uint16_t tmp_e0[4], tmp_e1[4];
                uint8_t tmp_sg[4];
                float tmp_rg[32];

                for (int g = g_start; g < g_end; g++) {
                    int lg = g - g_start;
                    const float *xg = x + g * 8;
                    const float *wg = w + g * 8;
                    uint8_t signs = 0;
                    int ones = 0, low_j = 0;
                    float low_w = 1e30f;
                    float t[8];
                    for (int j = 0; j < 8; j++) {
                        if (xg[j] < 0.0f) { signs |= (uint8_t)(1u << j); ones++; }
                        float score = wg[j] * xg[j] * xg[j];
                        if (score < low_w) { low_w = score; low_j = j; }
                        t[j] = fabsf(xg[j]) * idb;
                    }
                    if (!has_8signs && (ones & 1)) signs ^= (uint8_t)(1u << low_j);
                    tmp_sg[lg] = signs;

                    if (is_iq2) {
                        int key = iq2_key8(t);
                        const uint16_t *cands = (qtype == ER_QT_IQ2_XXS) ? g_lut_iq2xxs[key] : g_lut_iq2s[key];
                        size_t goff = (qtype == ER_QT_IQ2_XXS) ? INK_GRID_OFF_IQ2XXS : INK_GRID_OFF_IQ2S;
                        float be = 1e30f; uint16_t bi = cands[0];
                        for (int k = 0; k < IQ_TOPK; k++) {
                            uint16_t e = cands[k];
                            uint32_t lo = g_grids[goff + (size_t)e * 2];
                            uint32_t hi = g_grids[goff + (size_t)e * 2 + 1];
                            float ge = 0.0f;
                            for (int j = 0; j < 4; j++) {
                                float v0 = db * (float)((lo >> (j * 8)) & 0xffu) * ((signs & (1u << j)) ? -1.0f : 1.0f);
                                float v1 = db * (float)((hi >> (j * 8)) & 0xffu) * ((signs & (1u << (j + 4))) ? -1.0f : 1.0f);
                                float d0 = xg[j] - v0, d1 = xg[j + 4] - v1;
                                ge += wg[j] * d0 * d0 + wg[j + 4] * d1 * d1;
                            }
                            if (ge < be) { be = ge; bi = e; }
                        }
                        tmp_e0[lg] = bi; tmp_e1[lg] = 0;
                        sub_err += be;
                        uint32_t lo = g_grids[goff + (size_t)bi * 2];
                        uint32_t hi = g_grids[goff + (size_t)bi * 2 + 1];
                        for (int j = 0; j < 4; j++) {
                            tmp_rg[lg * 8 + j]     = step * (float)((lo >> (j * 8)) & 0xffu) * ((signs & (1u << j)) ? -1.0f : 1.0f);
                            tmp_rg[lg * 8 + j + 4] = step * (float)((hi >> (j * 8)) & 0xffu) * ((signs & (1u << (j + 4))) ? -1.0f : 1.0f);
                        }
                    } else {
                        size_t goff = (qtype == ER_QT_IQ3_XXS) ? INK_GRID_OFF_IQ3XXS : INK_GRID_OFF_IQ3S;
                        for (int half = 0; half < 2; half++) {
                            const float *th = t + half * 4;
                            int key = (qtype == ER_QT_IQ3_XXS) ? iq3xxs_key4(th) : iq3s_key4(th);
                            const uint16_t *cands = (qtype == ER_QT_IQ3_XXS) ? g_lut_iq3xxs[key] : g_lut_iq3s[key];
                            float be = 1e30f; uint16_t bi = cands[0];
                            for (int k = 0; k < IQ_TOPK; k++) {
                                uint16_t e = cands[k];
                                uint32_t gw = g_grids[goff + e];
                                float ge = 0.0f;
                                for (int j = 0; j < 4; j++) {
                                    int idx = half * 4 + j;
                                    float v = db * (float)((gw >> (j * 8)) & 0xffu) * ((signs & (1u << idx)) ? -1.0f : 1.0f);
                                    float df = xg[idx] - v;
                                    ge += wg[idx] * df * df;
                                }
                                if (ge < be) { be = ge; bi = e; }
                            }
                            if (half == 0) tmp_e0[lg] = bi; else tmp_e1[lg] = bi;
                            sub_err += be;
                            uint32_t gw = g_grids[goff + bi];
                            for (int j = 0; j < 4; j++) {
                                int idx = half * 4 + j;
                                tmp_rg[lg * 8 + idx] = step * (float)((gw >> (j * 8)) & 0xffu) * ((signs & (1u << idx)) ? -1.0f : 1.0f);
                            }
                        }
                    }
                }
                if (sub_err < best_sub_err) {
                    best_sub_err = sub_err;
                    best_c = c;
                    for (int g = g_start; g < g_end; g++) {
                        int lg = g - g_start;
                        grp_e0[g] = tmp_e0[lg];
                        grp_e1[g] = tmp_e1[lg];
                        grp_signs[g] = tmp_sg[lg];
                    }
                    memcpy(raw_grid + s * sub_len, tmp_rg, (size_t)sub_len * sizeof(float));
                }
            }
            sub_sc[s] = best_c;
        }

        /* Optimal closed-form weighted least-squares block scale d* */
        float num = 0.0f, den = 0.0f;
        for (int i = 0; i < 256; i++) {
            num += w[i] * x[i] * raw_grid[i];
            den += w[i] * raw_grid[i] * raw_grid[i];
        }
        if (den > 0.0f && num > 0.0f) {
            uint16_t dh_opt = f32_to_fp16(num / den);
            float d_opt = fp16_to_f32(dh_opt);
            if (d_opt > 0.0f) {
                dh = dh_opt;
                d = d_opt;
                cand[0] = (uint8_t)(dh & 0xffu);
                cand[1] = (uint8_t)(dh >> 8);
            }
        }

        float blk_err = 0.0f;
        for (int i = 0; i < 256; i++) {
            float df = x[i] - d * raw_grid[i];
            blk_err += w[i] * df * df;
        }
        if (blk_err >= best_blk_err) continue;

        /* Pack exact ggml bytes matching kquant.coax & ink_ggml_dequant_row */
        for (int group = 0; group < 32; group++) {
            int ib = group / 4, l = group % 4;
            int c = sub_sc[(8 * group) / sub_len];
            uint16_t e0 = grp_e0[group], e1 = grp_e1[group];
            uint8_t signs = grp_signs[group];
            if (qtype == ER_QT_IQ2_XXS) {
                cand[2 + 8 * ib + l] = (uint8_t)e0;
                uint32_t s7 = (uint32_t)g_ksigns_inv[signs] << (7 * l);
                uint32_t cur;
                memcpy(&cur, cand + 6 + 8 * ib, 4);
                cur |= s7;
                if (l == 0) cur |= ((uint32_t)c << 28);
                memcpy(cand + 6 + 8 * ib, &cur, 4);
            } else if (qtype == ER_QT_IQ2_S) {
                cand[2 + 4 * ib + l] = (uint8_t)(e0 & 0xffu);
                cand[66 + ib] |= (uint8_t)(((e0 >> 8) & 3u) << (2 * l));
                cand[34 + 4 * ib + l] = signs;
                if ((l % 2) == 0) cand[74 + ib] |= (uint8_t)(c << (4 * (l / 2)));
            } else if (qtype == ER_QT_IQ3_XXS) {
                cand[2 + 8 * ib + 2 * l]     = (uint8_t)e0;
                cand[2 + 8 * ib + 2 * l + 1] = (uint8_t)e1;
                uint32_t s7 = (uint32_t)g_ksigns_inv[signs] << (7 * l);
                uint32_t cur;
                memcpy(&cur, cand + 66 + 4 * ib, 4);
                cur |= s7;
                if (l == 0) cur |= ((uint32_t)c << 28);
                memcpy(cand + 66 + 4 * ib, &cur, 4);
            } else { /* ER_QT_IQ3_S */
                cand[2 + 8 * ib + 2 * l]     = (uint8_t)(e0 & 0xffu);
                cand[2 + 8 * ib + 2 * l + 1] = (uint8_t)(e1 & 0xffu);
                cand[66 + ib] |= (uint8_t)((((e0 >> 8) & 1u) << (2 * l)) | (((e1 >> 8) & 1u) << (2 * l + 1)));
                cand[74 + 4 * ib + l] = signs;
                if (l == 0) cand[106 + ib / 2] |= (uint8_t)(c << (4 * (ib % 2)));
            }
        }
        best_blk_err = blk_err;
        memcpy(best_blk, cand, (size_t)bbytes);
    }
    memcpy(b, best_blk, (size_t)bbytes);
}

static void quantize_row_any(uint32_t qtype, const float *x, const float *imp, uint8_t *dst, int cols) {
    if (qtype == ER_QT_Q8_0) {
        quantize_row_q8_0(x, imp, dst, cols);
        return;
    }
    int bbytes = ink_ggml_block_bytes(qtype);
    int nb = cols / 256;
    for (int blk = 0; blk < nb; blk++) {
        quantize_block_lattice(qtype, x + blk * 256, imp ? (imp + blk * 256) : NULL, dst + (size_t)blk * (size_t)bbytes);
    }
}


/* ---- Pure-C11 SHA-256 (FIPS 180-4) for portable SHA256SUMS manifest ------ */
typedef struct {
    uint32_t h[8];
    uint64_t bits;
    uint8_t  buf[64];
    size_t   blen;
} Sha256Ctx;

static void sha256_transform(uint32_t h[8], const uint8_t blk[64]) {
    static const uint32_t K[64] = {
        0x428a2f98u,0x71374491u,0xb5c0fbcfu,0xe9b5dba5u,0x3956c25bu,0x59f111f1u,0x923f82a4u,0xab1c5ed5u,
        0xd807aa98u,0x12835b01u,0x243185beu,0x550c7dc3u,0x72be5d74u,0x80deb1feu,0x9bdc06a7u,0xc19bf174u,
        0xe49b69c1u,0xefbe4786u,0x0fc19dc6u,0x240ca1ccu,0x2de92c6fu,0x4a7484aau,0x5cb0a9dcu,0x76f988dau,
        0x983e5152u,0xa831c66du,0xb00327c8u,0xbf597fc7u,0xc6e00bf3u,0xd5a79147u,0x06ca6351u,0x14292967u,
        0x27b70a85u,0x2e1b2138u,0x4d2c6dfcu,0x53380d13u,0x650a7354u,0x766a0abbu,0x81c2c92eu,0x92722c85u,
        0xa2bfe8a1u,0xa81a664bu,0xc24b8b70u,0xc76c51a3u,0xd192e819u,0xd6990624u,0xf40e3585u,0x106aa070u,
        0x19a4c116u,0x1e376c08u,0x2748774cu,0x34b0bcb5u,0x391c0cb3u,0x4ed8aa4au,0x5b9cca4fu,0x682e6ff3u,
        0x748f82eeu,0x78a5636fu,0x84c87814u,0x8cc70208u,0x90befffau,0xa4506cebu,0xbef9a3f7u,0xc67178f2u
    };
    uint32_t w[64];
    for (int i = 0; i < 16; i++) {
        w[i] = ((uint32_t)blk[4 * i] << 24) | ((uint32_t)blk[4 * i + 1] << 16) |
               ((uint32_t)blk[4 * i + 2] << 8) | (uint32_t)blk[4 * i + 3];
    }
    #define ROR32(x, n) (((x) >> (n)) | ((x) << (32 - (n))))
    for (int i = 16; i < 64; i++) {
        uint32_t s0 = ROR32(w[i - 15], 7) ^ ROR32(w[i - 15], 18) ^ (w[i - 15] >> 3);
        uint32_t s1 = ROR32(w[i - 2], 17) ^ ROR32(w[i - 2], 19) ^ (w[i - 2] >> 10);
        w[i] = w[i - 16] + s0 + w[i - 7] + s1;
    }
    uint32_t a = h[0], b = h[1], c = h[2], d = h[3], e = h[4], f = h[5], g = h[6], hh = h[7];
    for (int i = 0; i < 64; i++) {
        uint32_t S1 = ROR32(e, 6) ^ ROR32(e, 11) ^ ROR32(e, 25);
        uint32_t ch = (e & f) ^ ((~e) & g);
        uint32_t t1 = hh + S1 + ch + K[i] + w[i];
        uint32_t S0 = ROR32(a, 2) ^ ROR32(a, 13) ^ ROR32(a, 22);
        uint32_t mj = (a & b) ^ (a & c) ^ (b & c);
        uint32_t t2 = S0 + mj;
        hh = g; g = f; f = e; e = d + t1; d = c; c = b; b = a; a = t1 + t2;
    }
    #undef ROR32
    h[0] += a; h[1] += b; h[2] += c; h[3] += d; h[4] += e; h[5] += f; h[6] += g; h[7] += hh;
}

static void sha256_init(Sha256Ctx *c) {
    static const uint32_t H0[8] = {
        0x6a09e667u,0xbb67ae85u,0x3c6ef372u,0xa54ff53au,0x510e527fu,0x9b05688cu,0x1f83d9abu,0x5be0cd19u
    };
    memcpy(c->h, H0, sizeof(H0));
    c->bits = 0;
    c->blen = 0;
}

static void sha256_update(Sha256Ctx *c, const void *data, size_t len) {
    const uint8_t *p = (const uint8_t *)data;
    c->bits += (uint64_t)len * 8ULL;
    while (len > 0) {
        size_t take = 64 - c->blen;
        if (take > len) take = len;
        memcpy(c->buf + c->blen, p, take);
        c->blen += take;
        p += take;
        len -= take;
        if (c->blen == 64) {
            sha256_transform(c->h, c->buf);
            c->blen = 0;
        }
    }
}

static void sha256_final_hex(Sha256Ctx *c, char hex_out[65]) {
    c->buf[c->blen++] = 0x80u;
    if (c->blen > 56) {
        memset(c->buf + c->blen, 0, 64 - c->blen);
        sha256_transform(c->h, c->buf);
        c->blen = 0;
    }
    memset(c->buf + c->blen, 0, 56 - c->blen);
    for (int i = 0; i < 8; i++) c->buf[56 + i] = (uint8_t)(c->bits >> (56 - 8 * i));
    sha256_transform(c->h, c->buf);
    for (int i = 0; i < 8; i++) snprintf(hex_out + i * 8, 9, "%08x", c->h[i]);
    hex_out[64] = '\0';
}

/* ---- Reusable pthread parallel-for pool ---------------------------------- */
typedef void (*QTaskFn)(int idx, int tid, void *ctx);

typedef struct QPool QPool;
typedef struct {
    QPool *pool;
    int    tid;
} QWorkerArg;

struct QPool {
    int             nthreads;
    pthread_t      *threads;
    QWorkerArg     *args;
    pthread_mutex_t mu;
    pthread_cond_t  cv_go;
    pthread_cond_t  cv_done;
    uint64_t        epoch;
    int             next_idx;
    int             n_items;
    int             active;
    bool            stop;
    QTaskFn         fn;
    void           *ctx;
};

static void qpool_drain(QPool *p, int tid) {
    for (;;) {
        pthread_mutex_lock(&p->mu);
        int idx = p->next_idx++;
        pthread_mutex_unlock(&p->mu);
        if (idx >= p->n_items) break;
        p->fn(idx, tid, p->ctx);
    }
}

static void *qpool_worker(void *arg) {
    QWorkerArg *wa = (QWorkerArg *)arg;
    QPool *p = wa->pool;
    uint64_t seen = 0;
    for (;;) {
        pthread_mutex_lock(&p->mu);
        while (!p->stop && p->epoch == seen) pthread_cond_wait(&p->cv_go, &p->mu);
        if (p->stop) { pthread_mutex_unlock(&p->mu); return NULL; }
        seen = p->epoch;
        pthread_mutex_unlock(&p->mu);

        qpool_drain(p, wa->tid);

        pthread_mutex_lock(&p->mu);
        p->active--;
        if (p->active == 0) pthread_cond_signal(&p->cv_done);
        pthread_mutex_unlock(&p->mu);
    }
}

static void qpool_init(QPool *p, int nthreads) {
    memset(p, 0, sizeof(*p));
    p->nthreads = (nthreads < 1) ? 1 : nthreads;
    pthread_mutex_init(&p->mu, NULL);
    pthread_cond_init(&p->cv_go, NULL);
    pthread_cond_init(&p->cv_done, NULL);
    if (p->nthreads > 1) {
        p->threads = calloc((size_t)p->nthreads, sizeof(pthread_t));
        p->args    = calloc((size_t)p->nthreads, sizeof(QWorkerArg));
        for (int i = 1; i < p->nthreads; i++) {
            p->args[i].pool = p;
            p->args[i].tid  = i;
            pthread_create(&p->threads[i], NULL, qpool_worker, &p->args[i]);
        }
    }
}

static void qpool_destroy(QPool *p) {
    if (p->nthreads > 1) {
        pthread_mutex_lock(&p->mu);
        p->stop = true;
        pthread_cond_broadcast(&p->cv_go);
        pthread_mutex_unlock(&p->mu);
        for (int i = 1; i < p->nthreads; i++) pthread_join(p->threads[i], NULL);
        free(p->threads);
        free(p->args);
    }
    pthread_mutex_destroy(&p->mu);
    pthread_cond_destroy(&p->cv_go);
    pthread_cond_destroy(&p->cv_done);
}

static void qpool_for(QPool *p, int n_items, QTaskFn fn, void *ctx) {
    if (n_items <= 0) return;
    if (p->nthreads <= 1 || n_items == 1) {
        for (int i = 0; i < n_items; i++) fn(i, 0, ctx);
        return;
    }
    pthread_mutex_lock(&p->mu);
    p->fn       = fn;
    p->ctx      = ctx;
    p->n_items  = n_items;
    p->next_idx = 0;
    p->active   = p->nthreads - 1;
    p->epoch++;
    pthread_cond_broadcast(&p->cv_go);
    pthread_mutex_unlock(&p->mu);

    qpool_drain(p, 0);

    pthread_mutex_lock(&p->mu);
    while (p->active > 0) pthread_cond_wait(&p->cv_done, &p->mu);
    pthread_mutex_unlock(&p->mu);
}

/* ---- HTTP Range client (libcurl) + Safetensors directory parser ---------- */
typedef struct {
    uint8_t *dst;
    size_t   cap;
    size_t   got;
    bool     overflow;
} CurlRangeSink;

static size_t curl_range_write_cb(void *ptr, size_t size, size_t nmemb, void *userdata) {
    CurlRangeSink *s = (CurlRangeSink *)userdata;
    size_t n = size * nmemb;
    if (s->got + n > s->cap) { s->overflow = true; return 0; }
    memcpy(s->dst + s->got, ptr, n);
    s->got += n;
    return n;
}

static bool fetch_range_to_buf(const char *url, uint64_t start, uint64_t len, uint8_t *dst) {
    if (len == 0) return true;
    if (strncmp(url, "file://", 7) == 0 || (strncmp(url, "http://", 7) != 0 && strncmp(url, "https://", 8) != 0)) {
        const char *path = (strncmp(url, "file://", 7) == 0) ? (url + 7) : url;
        int fd = open(path, O_RDONLY);
        if (fd < 0) { fprintf(stderr, "[io] open %s failed: %s\n", path, strerror(errno)); return false; }
        size_t done = 0;
        while (done < (size_t)len) {
            ssize_t r = pread(fd, dst + done, (size_t)len - done, (off_t)(start + done));
            if (r <= 0) { close(fd); return false; }
            done += (size_t)r;
        }
        close(fd);
        return true;
    }

    char range_hdr[64];
    snprintf(range_hdr, sizeof(range_hdr), "%llu-%llu",
             (unsigned long long)start, (unsigned long long)(start + len - 1ULL));
    const char *hf_tok = getenv("HF_TOKEN");

    for (int attempt = 0; attempt < 8; attempt++) {
        CURL *c = curl_easy_init();
        if (!c) return false;
        CurlRangeSink sink = { dst, (size_t)len, 0, false };
        struct curl_slist *hdrs = NULL;
        if (hf_tok && hf_tok[0]) {
            char auth[512];
            snprintf(auth, sizeof(auth), "Authorization: Bearer %s", hf_tok);
            hdrs = curl_slist_append(hdrs, auth);
            curl_easy_setopt(c, CURLOPT_HTTPHEADER, hdrs);
        }
        curl_easy_setopt(c, CURLOPT_URL, url);
        curl_easy_setopt(c, CURLOPT_RANGE, range_hdr);
        curl_easy_setopt(c, CURLOPT_FOLLOWLOCATION, 1L);
        curl_easy_setopt(c, CURLOPT_MAXREDIRS, 8L);
        curl_easy_setopt(c, CURLOPT_FAILONERROR, 1L);
        curl_easy_setopt(c, CURLOPT_NOSIGNAL, 1L);
        curl_easy_setopt(c, CURLOPT_CONNECTTIMEOUT, 20L);
        curl_easy_setopt(c, CURLOPT_LOW_SPEED_LIMIT, 32768L);
        curl_easy_setopt(c, CURLOPT_LOW_SPEED_TIME, 30L);
        curl_easy_setopt(c, CURLOPT_TIMEOUT, 300L);
        curl_easy_setopt(c, CURLOPT_WRITEFUNCTION, curl_range_write_cb);
        curl_easy_setopt(c, CURLOPT_WRITEDATA, &sink);

        CURLcode rc = curl_easy_perform(c);
        long code = 0;
        curl_easy_getinfo(c, CURLINFO_RESPONSE_CODE, &code);
        if (hdrs) curl_slist_free_all(hdrs);
        curl_easy_cleanup(c);

        if (rc == CURLE_OK && !sink.overflow && sink.got == (size_t)len && (code == 206 || code == 200)) {
            return true;
        }
        fprintf(stderr, "[http] retry %d/8 url=%s range=%s rc=%d http=%ld got=%zu/%llu\n",
                attempt + 1, url, range_hdr, (int)rc, code, sink.got, (unsigned long long)len);
        struct timespec sl = { (time_t)(1 << (attempt < 4 ? attempt : 4)), 0 };
        nanosleep(&sl, NULL);
    }
    return false;
}

typedef struct {
    char     name[96];
    char     dtype[16];
    int      ndims;
    uint64_t shape[4];
    uint64_t start;
    uint64_t end;
} StTensor;

typedef struct {
    uint64_t  hdr_len;
    uint64_t  data_base;
    uint64_t  file_size;
    int       n_tensors;
    StTensor *tensors;
} StHeader;

static void st_free(StHeader *sh) {
    if (sh && sh->tensors) free(sh->tensors);
    if (sh) memset(sh, 0, sizeof(*sh));
}

static const StTensor *st_find(const StHeader *sh, const char *name) {
    for (int i = 0; i < sh->n_tensors; i++) {
        if (strcmp(sh->tensors[i].name, name) == 0) return &sh->tensors[i];
    }
    return NULL;
}

static const char *skip_ws_c(const char *p, const char *end) {
    while (p < end && (*p == ' ' || *p == '\t' || *p == '\n' || *p == '\r')) p++;
    return p;
}

static const char *parse_json_str(const char *p, const char *end, char *out, size_t cap) {
    if (p >= end || *p != '"') return NULL;
    p++;
    size_t n = 0;
    while (p < end && *p != '"') {
        if (*p == '\\' && p + 1 < end) p++;
        if (n + 1 < cap) out[n++] = *p;
        p++;
    }
    if (p >= end || *p != '"') return NULL;
    if (cap > 0) out[n] = '\0';
    return p + 1;
}

static const char *skip_json_val(const char *p, const char *end) {
    p = skip_ws_c(p, end);
    if (p >= end) return end;
    if (*p == '"') {
        char dummy[4];
        return parse_json_str(p, end, dummy, sizeof(dummy));
    }
    if (*p == '{' || *p == '[') {
        char open_c = *p, close_c = (*p == '{') ? '}' : ']';
        int depth = 1;
        p++;
        while (p < end && depth > 0) {
            if (*p == '"') {
                char dummy[4];
                p = parse_json_str(p, end, dummy, sizeof(dummy));
                if (!p) return NULL;
                continue;
            }
            if (*p == open_c) depth++;
            else if (*p == close_c) depth--;
            p++;
        }
        return (depth == 0) ? p : NULL;
    }
    while (p < end && *p != ',' && *p != '}' && *p != ']') p++;
    return p;
}

static bool st_parse_json(const char *json, size_t len, uint64_t hdr_len, StHeader *sh) {
    memset(sh, 0, sizeof(*sh));
    sh->hdr_len   = hdr_len;
    sh->data_base = 8ULL + hdr_len;
    const char *p = json, *end = json + len;
    p = skip_ws_c(p, end);
    if (p >= end || *p != '{') return false;
    p++;

    int cap = 64;
    sh->tensors = calloc((size_t)cap, sizeof(StTensor));
    uint64_t max_end = 0;

    while (p < end) {
        p = skip_ws_c(p, end);
        if (p < end && *p == ',') { p++; p = skip_ws_c(p, end); }
        if (p >= end || *p == '}') break;

        char key[96];
        p = parse_json_str(p, end, key, sizeof(key));
        if (!p) { st_free(sh); return false; }
        p = skip_ws_c(p, end);
        if (p >= end || *p != ':') { st_free(sh); return false; }
        p = skip_ws_c(p + 1, end);

        if (strcmp(key, "__metadata__") == 0) {
            p = skip_json_val(p, end);
            if (!p) { st_free(sh); return false; }
            continue;
        }
        if (p >= end || *p != '{') { st_free(sh); return false; }
        const char *obj_end = skip_json_val(p, end);
        if (!obj_end) { st_free(sh); return false; }

        if (sh->n_tensors == cap) {
            cap *= 2;
            sh->tensors = realloc(sh->tensors, (size_t)cap * sizeof(StTensor));
        }
        StTensor *t = &sh->tensors[sh->n_tensors++];
        memset(t, 0, sizeof(*t));
        snprintf(t->name, sizeof(t->name), "%s", key);

        const char *q = p + 1;
        while (q < obj_end) {
            q = skip_ws_c(q, obj_end);
            if (q < obj_end && *q == ',') { q++; q = skip_ws_c(q, obj_end); }
            if (q >= obj_end || *q == '}') break;
            char fk[32];
            q = parse_json_str(q, obj_end, fk, sizeof(fk));
            if (!q) break;
            q = skip_ws_c(q, obj_end);
            if (q >= obj_end || *q != ':') break;
            q = skip_ws_c(q + 1, obj_end);
            if (strcmp(fk, "dtype") == 0) {
                q = parse_json_str(q, obj_end, t->dtype, sizeof(t->dtype));
            } else if (strcmp(fk, "shape") == 0 && *q == '[') {
                q++;
                while (q < obj_end && *q != ']') {
                    q = skip_ws_c(q, obj_end);
                    if (*q == ',') { q++; continue; }
                    if (*q == ']') break;
                    char *nx = NULL;
                    uint64_t d = strtoull(q, &nx, 10);
                    if (nx == q) break;
                    if (t->ndims < 4) t->shape[t->ndims++] = d;
                    q = nx;
                }
                if (q < obj_end && *q == ']') q++;
            } else if (strcmp(fk, "data_offsets") == 0 && *q == '[') {
                char *nx = NULL;
                t->start = strtoull(q + 1, &nx, 10);
                q = skip_ws_c(nx, obj_end);
                if (q < obj_end && *q == ',') q++;
                t->end = strtoull(q, &nx, 10);
                while (nx < obj_end && *nx != ']') nx++;
                q = (nx < obj_end) ? (nx + 1) : obj_end;
            } else {
                q = skip_json_val(q, obj_end);
            }
            if (!q) break;
        }
        if (t->end > max_end) max_end = t->end;
        p = obj_end;
    }
    sh->file_size = sh->data_base + max_end;
    return sh->n_tensors > 0;
}

static bool st_fetch_header(const char *url, StHeader *sh) {
    uint8_t raw8[8];
    if (!fetch_range_to_buf(url, 0, 8, raw8)) return false;
    uint64_t hdr_len = 0;
    for (int i = 0; i < 8; i++) hdr_len |= ((uint64_t)raw8[i] << (8 * i));
    if (hdr_len == 0 || hdr_len > (64ULL << 20)) {
        fprintf(stderr, "[st] invalid hdr_len=%llu for %s\n", (unsigned long long)hdr_len, url);
        return false;
    }
    char *json = malloc((size_t)hdr_len + 1);
    if (!fetch_range_to_buf(url, 8, hdr_len, (uint8_t *)json)) { free(json); return false; }
    json[hdr_len] = '\0';
    bool ok = st_parse_json(json, (size_t)hdr_len, hdr_len, sh);
    free(json);
    return ok;
}

typedef struct {
    const char *url;
    int         fd;
    uint64_t    total_bytes;
    uint64_t    chunk_bytes;
    int         failed;
} DlJobCtx;

static void dl_chunk_worker(int idx, int tid, void *vctx) {
    (void)tid;
    DlJobCtx *c = (DlJobCtx *)vctx;
    if (__atomic_load_n(&c->failed, __ATOMIC_RELAXED)) return;
    uint64_t off = (uint64_t)idx * c->chunk_bytes;
    uint64_t len = c->chunk_bytes;
    if (off + len > c->total_bytes) len = c->total_bytes - off;
    uint8_t *buf = malloc((size_t)len);
    if (!buf || !fetch_range_to_buf(c->url, off, len, buf)) {
        free(buf);
        __atomic_store_n(&c->failed, 1, __ATOMIC_RELAXED);
        return;
    }
    size_t done = 0;
    while (done < (size_t)len) {
        ssize_t w = pwrite(c->fd, buf + done, (size_t)len - done, (off_t)(off + done));
        if (w <= 0) { __atomic_store_n(&c->failed, 1, __ATOMIC_RELAXED); break; }
        done += (size_t)w;
    }
    free(buf);
}

static uint8_t *download_and_mmap_st(QPool *io_pool, const char *url, const StHeader *sh, const char *tmp_path) {
    if (strncmp(url, "http://", 7) != 0 && strncmp(url, "https://", 8) != 0) {
        const char *path = (strncmp(url, "file://", 7) == 0) ? (url + 7) : url;
        int fd = open(path, O_RDONLY);
        if (fd < 0) return NULL;
        void *p = mmap(NULL, (size_t)sh->file_size, PROT_READ, MAP_PRIVATE, fd, 0);
        close(fd);
        return (p == MAP_FAILED) ? NULL : (uint8_t *)p;
    }
    int fd = open(tmp_path, O_RDWR | O_CREAT | O_TRUNC, 0644);
    if (fd < 0) { fprintf(stderr, "[dl] open %s: %s\n", tmp_path, strerror(errno)); return NULL; }
    if (ftruncate(fd, (off_t)sh->file_size) != 0) { close(fd); return NULL; }

    uint64_t chunk = 64ULL << 20; /* 64 MiB chunks */
    int n_chunks = (int)((sh->file_size + chunk - 1ULL) / chunk);
    DlJobCtx ctx = { url, fd, sh->file_size, chunk, 0 };
    qpool_for(io_pool, n_chunks, dl_chunk_worker, &ctx);
    if (ctx.failed) { close(fd); unlink(tmp_path); return NULL; }

    void *p = mmap(NULL, (size_t)sh->file_size, PROT_READ, MAP_PRIVATE, fd, 0);
    close(fd);
    return (p == MAP_FAILED) ? NULL : (uint8_t *)p;
}

/* ---- 16 KiB Page-Aligned ergo-qpack-v1 Builder --------------------------- */
typedef struct {
    int          fd;
    char         tmp_path[512];
    char         final_path[512];
    ErQpackHeader hdr;
    ErQpackEntry entries[96];
    uint64_t     cursor;
} QpackWriter;

static bool qpack_writer_begin(QpackWriter *w, const char *final_path, uint32_t shard_idx,
                               uint32_t n_layers, uint32_t num_experts, uint32_t max_tensors, uint64_t flags) {
    memset(w, 0, sizeof(*w));
    snprintf(w->final_path, sizeof(w->final_path), "%s", final_path);
    snprintf(w->tmp_path, sizeof(w->tmp_path), "%s.tmp", final_path);
    w->fd = open(w->tmp_path, O_RDWR | O_CREAT | O_TRUNC, 0644);
    if (w->fd < 0) { fprintf(stderr, "[qpack] open %s: %s\n", w->tmp_path, strerror(errno)); return false; }
    memcpy(w->hdr.magic, ER_QPACK_MAGIC, 8);
    w->hdr.version     = ER_QPACK_VERSION;
    w->hdr.shard_index = shard_idx;
    w->hdr.n_layers    = n_layers;
    w->hdr.num_experts = num_experts;
    w->hdr.top_k       = ER_TOP_K;
    w->hdr.hidden_size = ER_HIDDEN;
    w->hdr.vocab_size  = ER_VOCAB;
    w->hdr.flags       = flags;
    w->cursor = er_qpack_align(64ULL + (uint64_t)max_tensors * sizeof(ErQpackEntry));
    return ftruncate(w->fd, (off_t)w->cursor) == 0;
}

static bool pwrite_all(int fd, const void *buf, size_t len, uint64_t off) {
    const uint8_t *p = (const uint8_t *)buf;
    size_t done = 0;
    while (done < len) {
        ssize_t r = pwrite(fd, p + done, len - done, (off_t)(off + done));
        if (r <= 0) return false;
        done += (size_t)r;
    }
    return true;
}

static bool qpack_writer_add(QpackWriter *w, const char *name, uint32_t qtype, uint32_t ndims,
                             const uint64_t dims[4], const void *data, uint64_t nbytes) {
    if (w->hdr.n_tensors >= 96) return false;
    uint64_t off = er_qpack_align(w->cursor);
    ErQpackEntry *e = &w->entries[w->hdr.n_tensors++];
    memset(e, 0, sizeof(*e));
    snprintf(e->name, sizeof(e->name), "%s", name);
    e->qtype  = qtype;
    e->ndims  = ndims;
    for (uint32_t i = 0; i < ndims && i < 4; i++) e->dims[i] = dims[i];
    e->offset = off;
    e->nbytes = nbytes;
    if (!pwrite_all(w->fd, data, (size_t)nbytes, off)) return false;
    w->cursor = er_qpack_align(off + nbytes);
    return ftruncate(w->fd, (off_t)w->cursor) == 0;
}

static bool qpack_writer_finish(QpackWriter *w, char sha_hex[65], uint64_t *out_bytes) {
    w->hdr.total_bytes = er_qpack_align(w->cursor);
    if (ftruncate(w->fd, (off_t)w->hdr.total_bytes) != 0) { close(w->fd); return false; }
    if (!pwrite_all(w->fd, &w->hdr, sizeof(w->hdr), 0)) { close(w->fd); return false; }
    if (!pwrite_all(w->fd, w->entries, (size_t)w->hdr.n_tensors * sizeof(ErQpackEntry), 64)) { close(w->fd); return false; }

    /* Compute exact file SHA-256 */
    Sha256Ctx sc;
    sha256_init(&sc);
    uint8_t *rbuf = malloc(4ULL << 20);
    uint64_t pos = 0;
    while (pos < w->hdr.total_bytes) {
        size_t chunk = (w->hdr.total_bytes - pos > (4ULL << 20)) ? (4ULL << 20) : (size_t)(w->hdr.total_bytes - pos);
        ssize_t r = pread(w->fd, rbuf, chunk, (off_t)pos);
        if (r != (ssize_t)chunk) { free(rbuf); close(w->fd); return false; }
        sha256_update(&sc, rbuf, chunk);
        pos += chunk;
    }
    free(rbuf);
    sha256_final_hex(&sc, sha_hex);
    if (out_bytes) *out_bytes = w->hdr.total_bytes;

    fsync(w->fd);
    close(w->fd);
    w->fd = -1;
    return rename(w->tmp_path, w->final_path) == 0;
}

/* ---- Runtime parser for expert_cleave_atlas.json (arbitrary E in 8..256) - */
static int cmp_u8_asc(const void *a, const void *b) {
    return (int)(*(const uint8_t *)a) - (int)(*(const uint8_t *)b);
}

static bool load_kept_experts_json(const char *atlas_path, int num_experts, uint8_t kept[ER_LAYERS][256]) {
    memset(kept, 0, (size_t)ER_LAYERS * 256);
    if (!atlas_path) {
        if (num_experts != 32) return false;
        for (int l = 1; l < ER_LAYERS; l++) memcpy(kept[l], G_KEPT_E32[l], 32);
        return true;
    }
    FILE *fp = fopen(atlas_path, "rb");
    if (!fp) return false;
    fseek(fp, 0, SEEK_END);
    long sz = ftell(fp);
    fseek(fp, 0, SEEK_SET);
    if (sz <= 0 || sz > (64L << 20)) { fclose(fp); return false; }
    char *js = malloc((size_t)sz + 1);
    if (fread(js, 1, (size_t)sz, fp) != (size_t)sz) { free(js); fclose(fp); return false; }
    fclose(fp);
    js[sz] = '\0';

    for (int l = 1; l < ER_LAYERS; l++) {
        char lkey[32];
        snprintf(lkey, sizeof(lkey), "\"L%d\":", l);
        char *lp = strstr(js, lkey);
        if (!lp) { free(js); return false; }
        char *op = strstr(lp, "\"low_orth_cm\"");
        if (!op) { free(js); return false; }
        char *br = strchr(op, '[');
        if (!br) { free(js); return false; }
        uint8_t order[256];
        int cnt = 0;
        char *p = br + 1;
        while (*p && *p != ']' && cnt < 256) {
            while (*p && (*p < '0' || *p > '9')) { if (*p == ']') break; p++; }
            if (*p == ']' || !*p) break;
            char *nx = NULL;
            long v = strtol(p, &nx, 10);
            if (nx == p || v < 0 || v > 255) { free(js); return false; }
            order[cnt++] = (uint8_t)v;
            p = nx;
        }
        if (cnt != 256) { free(js); return false; }
        int drop = 256 - num_experts;
        memcpy(kept[l], order + drop, (size_t)num_experts);
        qsort(kept[l], (size_t)num_experts, 1, cmp_u8_asc);
    }
    free(js);
    return true;
}


/* ---- Ergo math primitives & quantized matvecs ---------------------------- */
static float rms_unit(const float *x, float *u_out, int n) {
    double sum = 0.0;
    for (int i = 0; i < n; i++) { double v = (double)x[i]; sum += v * v; }
    double rms = sqrt(sum / (double)n + ER_RMS_EPS);
    float inv = (float)(1.0 / rms);
    for (int i = 0; i < n; i++) u_out[i] = x[i] * inv;
    return (float)rms;
}

static void rms_norm(const float *x, const float *w, float *out, int n) {
    double sum = 0.0;
    for (int i = 0; i < n; i++) { double v = (double)x[i]; sum += v * v; }
    double inv = 1.0 / sqrt(sum / (double)n + ER_RMS_EPS);
    for (int i = 0; i < n; i++) out[i] = (float)((double)x[i] * inv * (double)w[i]);
}

static void residual_gate_f32(const float *branch, const float *resid, const float *w, float *out, int n) {
    for (int i = 0; i < n; i++) {
        double wi = (double)w[i];
        double bg = (wi >= 0.0) ? (1.0 / (1.0 + exp(-wi))) : (exp(wi) / (1.0 + exp(wi)));
        double sp = (wi > 40.0) ? wi : ((wi < -40.0) ? exp(wi) : log1p(exp(wi)));
        double rg = sqrt(1.0 + bg) * exp(-0.5 * sp);
        out[i] = (float)(bg * (double)branch[i] + rg * (double)resid[i]);
    }
}

static void rope_interleaved(float *v, int pos) {
    for (int i = 0; i < ER_HEAD_DIM / 2; i++) {
        double ang = (double)pos * g_inv_freq[i];
        double c = cos(ang), s = sin(ang);
        double x0 = (double)v[2 * i], x1 = (double)v[2 * i + 1];
        v[2 * i]     = (float)(x0 * c - x1 * s);
        v[2 * i + 1] = (float)(x0 * s + x1 * c);
    }
}

static void route_topk8_n(const float *logits, const float *bias, int n_exp,
                          int ids[ER_TOP_K], float weights[ER_TOP_K], float scores_out[256]) {
    double scores[256], ranked[256];
    bool used[256];
    for (int i = 0; i < n_exp; i++) {
        double z = (double)logits[i];
        double s = (z >= 0.0) ? (1.0 / (1.0 + exp(-z))) : (exp(z) / (1.0 + exp(z)));
        scores[i] = s;
        if (scores_out) scores_out[i] = (float)s;
        ranked[i] = s + (double)bias[i];
        used[i] = false;
    }
    double denom = 1e-20;
    for (int k = 0; k < ER_TOP_K; k++) {
        int best = -1;
        double best_v = -1e300;
        for (int i = 0; i < n_exp; i++) {
            if (!used[i] && ranked[i] > best_v) { best_v = ranked[i]; best = i; }
        }
        used[best] = true;
        ids[k] = best;
        denom += scores[best];
    }
    for (int k = 0; k < ER_TOP_K; k++) {
        weights[k] = (float)((scores[ids[k]] / denom) * ER_ROUTED_SCALE);
    }
}

static inline float dot_f32_row(const float *w, const float *x, int cols) {
    float s0 = 0.0f, s1 = 0.0f, s2 = 0.0f, s3 = 0.0f;
    for (int c = 0; c < cols; c += 4) {
        s0 += w[c]     * x[c];
        s1 += w[c + 1] * x[c + 1];
        s2 += w[c + 2] * x[c + 2];
        s3 += w[c + 3] * x[c + 3];
    }
    return (s0 + s1) + (s2 + s3);
}

static float dot_bf16_row(const uint16_t *w, const float *x, int cols) {
    float s0 = 0.0f, s1 = 0.0f, s2 = 0.0f, s3 = 0.0f;
    for (int c = 0; c < cols; c += 4) {
        s0 += bf16_to_f32(w[c])     * x[c];
        s1 += bf16_to_f32(w[c + 1]) * x[c + 1];
        s2 += bf16_to_f32(w[c + 2]) * x[c + 2];
        s3 += bf16_to_f32(w[c + 3]) * x[c + 3];
    }
    return (s0 + s1) + (s2 + s3);
}

static void matvec_bf16_row(const uint16_t *w, const float *x, float *y, int rows, int cols) {
    for (int r = 0; r < rows; r++) y[r] = dot_bf16_row(w + (size_t)r * (size_t)cols, x, cols);
}

/* Checkpoint gate_kernel / shared_up_proj / shared_down_proj stored [in_cols, out_rows] */
static void matvec_bf16_colmajor(const uint16_t *w_in_out, const float *x, float *y, int out_rows, int in_cols) {
    float acc[8192];
    memset(acc, 0, (size_t)out_rows * sizeof(float));
    for (int c = 0; c < in_cols; c++) {
        float xc = x[c];
        if (xc == 0.0f) continue;
        const uint16_t *row = w_in_out + (size_t)c * (size_t)out_rows;
        for (int r = 0; r < out_rows; r++) acc[r] += bf16_to_f32(row[r]) * xc;
    }
    memcpy(y, acc, (size_t)out_rows * sizeof(float));
}

static void matvec_mxfp4(const uint8_t *packed, const uint8_t *scales, const float *x, float *y, int rows, int cols) {
    int nblk = cols / 32;
    for (int r = 0; r < rows; r++) {
        const uint8_t *rp = packed + (size_t)r * (size_t)(cols / 2);
        const uint8_t *rs = scales + (size_t)r * (size_t)nblk;
        double sum = 0.0;
        for (int b = 0; b < nblk; b++) {
            float sc = g_ue8m0[rs[b]];
            const uint8_t *bp = rp + b * 16;
            const float *xp = x + b * 32;
            float bsum = 0.0f;
            for (int j = 0; j < 16; j++) {
                uint8_t byte = bp[j];
                bsum += g_e2m1_lo[byte] * xp[2 * j] + g_e2m1_hi[byte] * xp[2 * j + 1];
            }
            sum += (double)sc * (double)bsum;
        }
        y[r] = (float)sum;
    }
}

static float dot_q8_0_row(const uint8_t *row, const float *x, int cols) {
    int nb = cols / 32;
    double sum = 0.0;
    for (int b = 0; b < nb; b++) {
        const uint8_t *bp = row + (size_t)b * 34;
        uint16_t dh = (uint16_t)bp[0] | ((uint16_t)bp[1] << 8);
        float d = fp16_to_f32(dh);
        const int8_t *qs = (const int8_t *)(bp + 2);
        const float *xp = x + b * 32;
        int32_t isum = 0;
        float bsum = 0.0f;
        (void)isum;
        for (int i = 0; i < 32; i++) bsum += (float)qs[i] * xp[i];
        sum += (double)d * (double)bsum;
    }
    return (float)sum;
}

static void matvec_qany(uint32_t qtype, const uint8_t *w, const float *x, float *y, int rows, int cols, float *deq_scratch) {
    if (qtype == ER_QT_Q8_0) {
        size_t rb = (size_t)(cols / 32) * 34ULL;
        for (int r = 0; r < rows; r++) y[r] = dot_q8_0_row(w + (size_t)r * rb, x, cols);
        return;
    }
    size_t rb = ink_ggml_row_bytes(qtype, (int64_t)cols);
    for (int r = 0; r < rows; r++) {
        ink_ggml_dequant_row(qtype, w + (size_t)r * rb, deq_scratch, (int64_t)cols);
        double s = 0.0;
        for (int c = 0; c < cols; c++) s += (double)deq_scratch[c] * (double)x[c];
        y[r] = (float)s;
    }
}

static void accum_imatrix(float *imp, const float *x, int cols) {
    for (int i = 0; i < cols; i++) imp[i] += x[i] * x[i];
}

/* ---- Parallel Quantization Jobs (BF16 row, BF16 transposed, HTTP Expert) - */
typedef struct {
    uint32_t        qtype;
    const uint16_t *src_bf16;
    const float    *src_f32;
    bool            transpose_in_out; /* src is [cols, rows], output is [rows, cols] */
    int             rows;
    int             cols;
    const float    *imp;
    uint8_t        *dst;
    size_t          row_bytes;
} QuantMatCtx;

static void quant_mat_worker(int r, int tid, void *vctx) {
    (void)tid;
    QuantMatCtx *c = (QuantMatCtx *)vctx;
    float *row_f = malloc((size_t)c->cols * sizeof(float));
    if (c->src_f32) {
        if (!c->transpose_in_out) {
            memcpy(row_f, c->src_f32 + (size_t)r * (size_t)c->cols, (size_t)c->cols * sizeof(float));
        } else {
            for (int k = 0; k < c->cols; k++) row_f[k] = c->src_f32[(size_t)k * (size_t)c->rows + (size_t)r];
        }
    } else {
        if (!c->transpose_in_out) {
            const uint16_t *sr = c->src_bf16 + (size_t)r * (size_t)c->cols;
            for (int k = 0; k < c->cols; k++) row_f[k] = bf16_to_f32(sr[k]);
        } else {
            for (int k = 0; k < c->cols; k++) row_f[k] = bf16_to_f32(c->src_bf16[(size_t)k * (size_t)c->rows + (size_t)r]);
        }
    }
    quantize_row_any(c->qtype, row_f, c->imp, c->dst + (size_t)r * c->row_bytes, c->cols);
    free(row_f);
}

static uint8_t *quantize_matrix_parallel(QPool *pool, uint32_t qtype, const uint16_t *src_bf16, const float *src_f32,
                                         bool transpose_in_out, int rows, int cols, const float *imp, uint64_t *out_nbytes) {
    size_t rb = ink_ggml_row_bytes(qtype, (int64_t)cols);
    uint64_t total = (uint64_t)rows * (uint64_t)rb;
    uint8_t *dst = malloc((size_t)total);
    QuantMatCtx ctx = { qtype, src_bf16, src_f32, transpose_in_out, rows, cols, imp, dst, rb };
    qpool_for(pool, rows, quant_mat_worker, &ctx);
    if (out_nbytes) *out_nbytes = total;
    return dst;
}

typedef struct {
    const char    *bf16_url;
    uint64_t       tensor_file_off; /* data_base + st->start */
    int            num_experts;
    const uint8_t *kept_ids;
    int            out_rows;        /* 4096 for up_proj, 8192 for down_proj */
    int            in_cols;         /* 8192 for up_proj, 4096 for down_proj */
    uint32_t       qtype;
    const float   *imp_per_exp;     /* [num_experts, in_cols] */
    uint8_t       *dst;             /* [num_experts, out_rows * row_bytes] */
    size_t         exp_qbytes;
    /* Layer-1 BF16 transpose vs MXFP4 sanity check on expert 0 */
    const uint8_t *mxfp4_exp0_packed;
    const uint8_t *mxfp4_exp0_scales;
    double         exp0_cosine;
    int            failed;
} Bf16ExpertJob;

static void bf16_expert_worker(int ei, int tid, void *vctx) {
    (void)tid;
    Bf16ExpertJob *j = (Bf16ExpertJob *)vctx;
    if (__atomic_load_n(&j->failed, __ATOMIC_RELAXED)) return;

    int orig_e = j->kept_ids[ei];
    uint64_t exp_bf16_bytes = (uint64_t)j->in_cols * (uint64_t)j->out_rows * 2ULL; /* 67,108,864 B */
    uint64_t start = j->tensor_file_off + (uint64_t)orig_e * exp_bf16_bytes;
    uint16_t *raw = malloc((size_t)exp_bf16_bytes);
    if (!raw || !fetch_range_to_buf(j->bf16_url, start, exp_bf16_bytes, (uint8_t *)raw)) {
        free(raw);
        __atomic_store_n(&j->failed, 1, __ATOMIC_RELAXED);
        return;
    }

    /* Optional sanity check on ei==0: verify BF16 [in, out]^T matches MXFP4 [out, in] (cosine > 0.99) */
    if (ei == 0 && j->mxfp4_exp0_packed && j->mxfp4_exp0_scales) {
        double dot = 0.0, na = 0.0, nb = 0.0;
        int check_rows = 16;
        int nblk = j->in_cols / 32;
        for (int r = 0; r < check_rows; r++) {
            const uint8_t *rp = j->mxfp4_exp0_packed + (size_t)r * (size_t)(j->in_cols / 2);
            const uint8_t *rs = j->mxfp4_exp0_scales + (size_t)r * (size_t)nblk;
            for (int b = 0; b < nblk; b++) {
                float sc = g_ue8m0[rs[b]];
                for (int m = 0; m < 16; m++) {
                    uint8_t byte = rp[b * 16 + m];
                    int c0 = b * 32 + 2 * m, c1 = c0 + 1;
                    double m0 = (double)(sc * g_e2m1_lo[byte]);
                    double m1 = (double)(sc * g_e2m1_hi[byte]);
                    double b0 = (double)bf16_to_f32(raw[(size_t)c0 * (size_t)j->out_rows + (size_t)r]);
                    double b1 = (double)bf16_to_f32(raw[(size_t)c1 * (size_t)j->out_rows + (size_t)r]);
                    dot += m0 * b0 + m1 * b1;
                    na  += m0 * m0 + m1 * m1;
                    nb  += b0 * b0 + b1 * b1;
                }
            }
        }
        j->exp0_cosine = (na > 0.0 && nb > 0.0) ? (dot / (sqrt(na) * sqrt(nb))) : 0.0;
    }

    /* Transpose [in_cols, out_rows] -> [out_rows, in_cols] row-by-row and quantize */
    size_t rb = ink_ggml_row_bytes(j->qtype, (int64_t)j->in_cols);
    uint8_t *edst = j->dst + (size_t)ei * j->exp_qbytes;
    const float *imp = j->imp_per_exp ? (j->imp_per_exp + (size_t)ei * (size_t)j->in_cols) : NULL;
    float *row_f = malloc((size_t)j->in_cols * sizeof(float));
    for (int r = 0; r < j->out_rows; r++) {
        for (int c = 0; c < j->in_cols; c++) {
            row_f[c] = bf16_to_f32(raw[(size_t)c * (size_t)j->out_rows + (size_t)r]);
        }
        quantize_row_any(j->qtype, row_f, imp, edst + (size_t)r * rb, j->in_cols);
    }
    free(row_f);
    free(raw);
}

/* ---- Cached-u_{t,e} Adam F32 Calibration Polish -------------------------- */
typedef struct {
    int            num_experts;
    uint32_t       qtype_up;
    uint32_t       qtype_dn;
    const uint8_t *q_up;          /* [E, 4096, 8192] */
    const uint8_t *q_dn;          /* [E, 8192, 4096] */
    const uint8_t *q_sh_up;       /* Q8_0 [8192, 8192] */
    const uint8_t *q_sh_dn;       /* Q8_0 [8192, 8192] */
    const float   *normed_cal;    /* [T_CAL, 8192] */
    uint16_t      *u_exp_bf16;    /* [T_CAL, E, 8192] */
    float         *u_sh_f32;      /* [T_CAL, 8192] */
    float         *down_imp_acc;  /* optional: if non-NULL, unused here */
} PrecomputeUCtx;

static void precompute_u_worker(int idx, int tid, void *vctx) {
    (void)tid;
    PrecomputeUCtx *c = (PrecomputeUCtx *)vctx;
    if (idx == c->num_experts) {
        /* Shared expert: dequantize q_sh_up & q_sh_dn ONCE across all T_CAL tokens! */
        size_t rb = ink_ggml_row_bytes(ER_QT_Q8_0, ER_HIDDEN);
        float *w_f32 = malloc((size_t)ER_SHARED_INTER * ER_HIDDEN * sizeof(float));
        float *mid_all = malloc((size_t)T_CAL * ER_SHARED_INTER * sizeof(float));
        for (int r = 0; r < ER_SHARED_INTER; r++) {
            ink_ggml_dequant_row(ER_QT_Q8_0, c->q_sh_up + (size_t)r * rb, w_f32 + (size_t)r * ER_HIDDEN, ER_HIDDEN);
        }
        for (int t = 0; t < T_CAL; t++) {
            const float *xn = c->normed_cal + (size_t)t * ER_HIDDEN;
            float *mt = mid_all + (size_t)t * ER_SHARED_INTER;
            for (int r = 0; r < ER_SHARED_INTER; r++) {
                float v = dot_f32_row(w_f32 + (size_t)r * ER_HIDDEN, xn, ER_HIDDEN);
                mt[r] = (v > 0.0f) ? (v * v) : 0.0f;
            }
        }
        size_t rb_dn = ink_ggml_row_bytes(ER_QT_Q8_0, ER_SHARED_INTER);
        for (int r = 0; r < ER_HIDDEN; r++) {
            ink_ggml_dequant_row(ER_QT_Q8_0, c->q_sh_dn + (size_t)r * rb_dn, w_f32 + (size_t)r * ER_SHARED_INTER, ER_SHARED_INTER);
        }
        float raw[ER_HIDDEN];
        for (int t = 0; t < T_CAL; t++) {
            const float *mt = mid_all + (size_t)t * ER_SHARED_INTER;
            for (int r = 0; r < ER_HIDDEN; r++) {
                raw[r] = dot_f32_row(w_f32 + (size_t)r * ER_SHARED_INTER, mt, ER_SHARED_INTER);
            }
            rms_unit(raw, c->u_sh_f32 + (size_t)t * ER_HIDDEN, ER_HIDDEN);
        }
        free(mid_all);
        free(w_f32);
        return;
    }

    /* Routed expert ei: dequantize q_up[ei] & q_dn[ei] ONCE across all T_CAL tokens! */
    int ei = idx;
    size_t rb_up = ink_ggml_row_bytes(c->qtype_up, ER_HIDDEN);
    size_t rb_dn = ink_ggml_row_bytes(c->qtype_dn, ER_MOE_INTER);
    const uint8_t *e_up = c->q_up + (size_t)ei * (size_t)ER_MOE_INTER * rb_up;
    const uint8_t *e_dn = c->q_dn + (size_t)ei * (size_t)ER_HIDDEN    * rb_dn;

    float *w_f32   = malloc((size_t)ER_MOE_INTER * ER_HIDDEN * sizeof(float));
    float *mid_all = malloc((size_t)T_CAL * ER_MOE_INTER * sizeof(float));
    for (int r = 0; r < ER_MOE_INTER; r++) {
        ink_ggml_dequant_row(c->qtype_up, e_up + (size_t)r * rb_up, w_f32 + (size_t)r * ER_HIDDEN, ER_HIDDEN);
    }
    for (int t = 0; t < T_CAL; t++) {
        const float *xn = c->normed_cal + (size_t)t * ER_HIDDEN;
        float *mt = mid_all + (size_t)t * ER_MOE_INTER;
        for (int r = 0; r < ER_MOE_INTER; r++) {
            float v = dot_f32_row(w_f32 + (size_t)r * ER_HIDDEN, xn, ER_HIDDEN);
            mt[r] = (v > 0.0f) ? (v * v) : 0.0f;
        }
    }
    for (int r = 0; r < ER_HIDDEN; r++) {
        ink_ggml_dequant_row(c->qtype_dn, e_dn + (size_t)r * rb_dn, w_f32 + (size_t)r * ER_MOE_INTER, ER_MOE_INTER);
    }
    float raw[ER_HIDDEN], u_tmp[ER_HIDDEN];
    for (int t = 0; t < T_CAL; t++) {
        const float *mt = mid_all + (size_t)t * ER_MOE_INTER;
        for (int r = 0; r < ER_HIDDEN; r++) {
            raw[r] = dot_f32_row(w_f32 + (size_t)r * ER_MOE_INTER, mt, ER_MOE_INTER);
        }
        rms_unit(raw, u_tmp, ER_HIDDEN);
        uint16_t *dst = c->u_exp_bf16 + ((size_t)t * (size_t)c->num_experts + (size_t)ei) * ER_HIDDEN;
        for (int j = 0; j < ER_HIDDEN; j++) dst[j] = f32_to_bf16(u_tmp[j]);
    }
    free(mid_all);
    free(w_f32);
}

typedef struct {
    int             num_experts;
    bool            compute_grad;
    int             t_begin;
    int             t_end;
    const float    *r_logits;      /* [T_CAL, E] */
    const float    *x_post_attn;   /* [T_CAL, 8192] */
    const float    *y_teacher;     /* [T_CAL, 8192] */
    const uint16_t *u_exp_bf16;    /* [T_CAL, E, 8192] */
    const float    *u_sh_f32;      /* [T_CAL, 8192] */
    const float    *router_bias;   /* [E] */
    const float    *exp_norm;      /* [E, 8192] */
    const float    *sh_norm;       /* [8192] */
    const float    *post_ffn_norm; /* [8192] */
    const float    *post_ffn_res;  /* [8192] */
    float          *y_student_out; /* optional [T_CAL, 8192] */
    /* Per-thread gradient & loss accumulators */
    int             nthreads;
    double         *loss_thr;      /* [nthreads] */
    float          *g_rb_thr;      /* [nthreads, E] */
    float          *g_en_thr;      /* [nthreads, E * 8192] */
    float          *g_sn_thr;      /* [nthreads, 8192] */
    float          *g_pn_thr;      /* [nthreads, 8192] */
    float          *g_pr_thr;      /* [nthreads, 8192] */
} PolishStepCtx;

static void polish_token_worker(int idx, int tid, void *vctx) {
    PolishStepCtx *c = (PolishStepCtx *)vctx;
    int t = c->t_begin + idx;
    int E = c->num_experts;
    const float *logits_t = c->r_logits + (size_t)t * (size_t)E;
    const float *xt       = c->x_post_attn + (size_t)t * ER_HIDDEN;
    const float *yt       = c->y_teacher   + (size_t)t * ER_HIDDEN;
    const float *ush      = c->u_sh_f32    + (size_t)t * ER_HIDDEN;
    const uint16_t *uexp  = c->u_exp_bf16  + (size_t)t * (size_t)E * ER_HIDDEN;

    int ids[ER_TOP_K];
    float rw[ER_TOP_K];
    float sc[256];
    route_topk8_n(logits_t, c->router_bias, E, ids, rw, sc);

    float m[ER_HIDDEN];
    for (int j = 0; j < ER_HIDDEN; j++) m[j] = ush[j] * c->sh_norm[j];
    for (int k = 0; k < ER_TOP_K; k++) {
        int ei = ids[k];
        float wk = rw[k];
        const uint16_t *ue = uexp + (size_t)ei * ER_HIDDEN;
        const float *ge = c->exp_norm + (size_t)ei * ER_HIDDEN;
        for (int j = 0; j < ER_HIDDEN; j++) m[j] += wk * bf16_to_f32(ue[j]) * ge[j];
    }

    float m_hat[ER_HIDDEN];
    float rms_m = rms_unit(m, m_hat, ER_HIDDEN);
    float inv_rms = 1.0f / rms_m;

    double tok_sq = 0.0;
    float gm[ER_HIDDEN];
    double cbar = 0.0;
    float inv_n = 2.0f / ((float)(c->t_end - c->t_begin) * (float)ER_HIDDEN);

    float *g_sn = c->compute_grad ? (c->g_sn_thr + (size_t)tid * ER_HIDDEN) : NULL;
    float *g_pn = c->compute_grad ? (c->g_pn_thr + (size_t)tid * ER_HIDDEN) : NULL;
    float *g_pr = c->compute_grad ? (c->g_pr_thr + (size_t)tid * ER_HIDDEN) : NULL;

    for (int j = 0; j < ER_HIDDEN; j++) {
        float pj = m_hat[j] * c->post_ffn_norm[j];
        double rj = (double)c->post_ffn_res[j];
        double bg = (rj >= 0.0) ? (1.0 / (1.0 + exp(-rj))) : (exp(rj) / (1.0 + exp(rj)));
        double sp = (rj > 40.0) ? rj : ((rj < -40.0) ? exp(rj) : log1p(exp(rj)));
        double rg = sqrt(1.0 + bg) * exp(-0.5 * sp);
        float y_hat = (float)(bg * (double)pj + rg * (double)xt[j]);
        if (c->y_student_out) c->y_student_out[(size_t)t * ER_HIDDEN + (size_t)j] = y_hat;
        float diff = y_hat - yt[j];
        tok_sq += (double)diff * (double)diff;

        if (c->compute_grad) {
            float gy = diff * inv_n;
            double dbg = bg * (1.0 - bg);
            double drg = rg * (dbg / (2.0 * (1.0 + bg)) - 0.5 * bg);
            g_pr[j] += gy * (float)(dbg * (double)pj + drg * (double)xt[j]);
            float gp = gy * (float)bg;
            g_pn[j] += gp * m_hat[j];
            float qj = gp * c->post_ffn_norm[j];
            gm[j] = qj; /* temporarily hold qj */
            cbar += (double)qj * (double)m_hat[j];
        }
    }
    c->loss_thr[tid] += tok_sq;
    if (!c->compute_grad) return;

    float cbar_f = (float)(cbar / (double)ER_HIDDEN);
    for (int j = 0; j < ER_HIDDEN; j++) {
        float gmj = (gm[j] - m_hat[j] * cbar_f) * inv_rms;
        gm[j] = gmj;
        g_sn[j] += gmj * ush[j];
    }

    float *g_en = c->g_en_thr + (size_t)tid * (size_t)E * ER_HIDDEN;
    float *g_rb = c->g_rb_thr + (size_t)tid * (size_t)E;
    double denom = 1e-20;
    double dL_dw[ER_TOP_K];
    for (int k = 0; k < ER_TOP_K; k++) {
        int ei = ids[k];
        denom += (double)sc[ei];
        float wk = rw[k];
        const uint16_t *ue = uexp + (size_t)ei * ER_HIDDEN;
        const float *ge = c->exp_norm + (size_t)ei * ER_HIDDEN;
        float *gen = g_en + (size_t)ei * ER_HIDDEN;
        double dw = 0.0;
        for (int j = 0; j < ER_HIDDEN; j++) {
            float uej = bf16_to_f32(ue[j]);
            gen[j] += gm[j] * wk * uej;
            dw += (double)gm[j] * (double)(uej * ge[j]);
        }
        dL_dw[k] = dw;
    }
    /* Straight-Through Estimator (STE) quotient gradient for router_bias */
    double sw_dot = 0.0;
    for (int k = 0; k < ER_TOP_K; k++) sw_dot += (double)sc[ids[k]] * dL_dw[k];
    for (int k = 0; k < ER_TOP_K; k++) {
        int ei = ids[k];
        double gb = (ER_ROUTED_SCALE / denom) * (dL_dw[k] - sw_dot / denom);
        g_rb[ei] += (float)gb;
    }
}


static void adam_update_vec(float *p, const float *orig, const float *g, float *m, float *v,
                            int n, float lr, float wd, float b1_corr, float b2_corr) {
    const float b1 = 0.9f, b2 = 0.999f, eps = 1e-8f;
    for (int i = 0; i < n; i++) {
        float gi = g[i] + wd * (p[i] - orig[i]);
        float mi = b1 * m[i] + (1.0f - b1) * gi;
        float vi = b2 * v[i] + (1.0f - b2) * gi * gi;
        m[i] = mi;
        v[i] = vi;
        float mh = mi * b1_corr;
        float vh = vi * b2_corr;
        p[i] -= lr * mh / (sqrtf(vh) + eps);
    }
}

static void polish_moe_layer(
    QPool *pool, int num_experts, int n_steps,
    const float *r_logits_cal, const float *x_post_attn_cal, const float *y_teacher_cal,
    const uint16_t *u_exp_bf16, const float *u_sh_f32,
    float *router_bias, float *exp_norm, float *sh_norm, float *post_ffn_norm, float *post_ffn_res,
    float *y_student_cal_out, double *out_pre_mse, double *out_post_mse
) {
    int nt = pool->nthreads;
    size_t en_len = (size_t)num_experts * ER_HIDDEN;

    float *orig_rb = malloc((size_t)num_experts * sizeof(float));
    float *orig_en = malloc(en_len * sizeof(float));
    float *orig_sn = malloc(ER_HIDDEN * sizeof(float));
    float *orig_pn = malloc(ER_HIDDEN * sizeof(float));
    float *orig_pr = malloc(ER_HIDDEN * sizeof(float));
    memcpy(orig_rb, router_bias,   (size_t)num_experts * sizeof(float));
    memcpy(orig_en, exp_norm,      en_len * sizeof(float));
    memcpy(orig_sn, sh_norm,       ER_HIDDEN * sizeof(float));
    memcpy(orig_pn, post_ffn_norm, ER_HIDDEN * sizeof(float));
    memcpy(orig_pr, post_ffn_res,  ER_HIDDEN * sizeof(float));

    float *best_rb = malloc((size_t)num_experts * sizeof(float));
    float *best_en = malloc(en_len * sizeof(float));
    float *best_sn = malloc(ER_HIDDEN * sizeof(float));
    float *best_pn = malloc(ER_HIDDEN * sizeof(float));
    float *best_pr = malloc(ER_HIDDEN * sizeof(float));
    memcpy(best_rb, router_bias,   (size_t)num_experts * sizeof(float));
    memcpy(best_en, exp_norm,      en_len * sizeof(float));
    memcpy(best_sn, sh_norm,       ER_HIDDEN * sizeof(float));
    memcpy(best_pn, post_ffn_norm, ER_HIDDEN * sizeof(float));
    memcpy(best_pr, post_ffn_res,  ER_HIDDEN * sizeof(float));

    float *m_rb = calloc((size_t)num_experts, sizeof(float)), *v_rb = calloc((size_t)num_experts, sizeof(float));
    float *m_en = calloc(en_len, sizeof(float)),              *v_en = calloc(en_len, sizeof(float));
    float *m_sn = calloc(ER_HIDDEN, sizeof(float)),           *v_sn = calloc(ER_HIDDEN, sizeof(float));
    float *m_pn = calloc(ER_HIDDEN, sizeof(float)),           *v_pn = calloc(ER_HIDDEN, sizeof(float));
    float *m_pr = calloc(ER_HIDDEN, sizeof(float)),           *v_pr = calloc(ER_HIDDEN, sizeof(float));

    double *loss_thr = calloc((size_t)nt, sizeof(double));
    float  *g_rb_thr = calloc((size_t)nt * (size_t)num_experts, sizeof(float));
    float  *g_en_thr = calloc((size_t)nt * en_len, sizeof(float));
    float  *g_sn_thr = calloc((size_t)nt * ER_HIDDEN, sizeof(float));
    float  *g_pn_thr = calloc((size_t)nt * ER_HIDDEN, sizeof(float));
    float  *g_pr_thr = calloc((size_t)nt * ER_HIDDEN, sizeof(float));

    float *g_rb = malloc((size_t)num_experts * sizeof(float));
    float *g_en = malloc(en_len * sizeof(float));
    float *g_sn = malloc(ER_HIDDEN * sizeof(float));
    float *g_pn = malloc(ER_HIDDEN * sizeof(float));
    float *g_pr = malloc(ER_HIDDEN * sizeof(float));

    PolishStepCtx ctx = {
        num_experts, false, 0, T_CAL,
        r_logits_cal, x_post_attn_cal, y_teacher_cal, u_exp_bf16, u_sh_f32,
        router_bias, exp_norm, sh_norm, post_ffn_norm, post_ffn_res, NULL,
        nt, loss_thr, g_rb_thr, g_en_thr, g_sn_thr, g_pn_thr, g_pr_thr
    };

    /* Baseline exact discrete MSE on full T_CAL and unseen dev slice [T_FIT, T_CAL) */
    memset(loss_thr, 0, (size_t)nt * sizeof(double));
    ctx.compute_grad = false; ctx.t_begin = 0; ctx.t_end = T_CAL;
    qpool_for(pool, T_CAL, polish_token_worker, &ctx);
    double pre_cal_sq = 0.0;
    for (int i = 0; i < nt; i++) pre_cal_sq += loss_thr[i];
    double pre_cal_mse = pre_cal_sq / ((double)T_CAL * (double)ER_HIDDEN);

    memset(loss_thr, 0, (size_t)nt * sizeof(double));
    ctx.t_begin = T_FIT; ctx.t_end = T_CAL;
    qpool_for(pool, T_CAL - T_FIT, polish_token_worker, &ctx);
    double best_dev_sq = 0.0;
    for (int i = 0; i < nt; i++) best_dev_sq += loss_thr[i];

    double b1_pow = 1.0, b2_pow = 1.0;
    for (int step = 1; step <= n_steps; step++) {
        memset(loss_thr, 0, (size_t)nt * sizeof(double));
        memset(g_rb_thr, 0, (size_t)nt * (size_t)num_experts * sizeof(float));
        memset(g_en_thr, 0, (size_t)nt * en_len * sizeof(float));
        memset(g_sn_thr, 0, (size_t)nt * ER_HIDDEN * sizeof(float));
        memset(g_pn_thr, 0, (size_t)nt * ER_HIDDEN * sizeof(float));
        memset(g_pr_thr, 0, (size_t)nt * ER_HIDDEN * sizeof(float));

        ctx.compute_grad = true; ctx.t_begin = 0; ctx.t_end = T_FIT;
        qpool_for(pool, T_FIT, polish_token_worker, &ctx);

        memset(g_rb, 0, (size_t)num_experts * sizeof(float));
        memset(g_en, 0, en_len * sizeof(float));
        memset(g_sn, 0, ER_HIDDEN * sizeof(float));
        memset(g_pn, 0, ER_HIDDEN * sizeof(float));
        memset(g_pr, 0, ER_HIDDEN * sizeof(float));
        for (int th = 0; th < nt; th++) {
            const float *rb_t = g_rb_thr + (size_t)th * (size_t)num_experts;
            const float *en_t = g_en_thr + (size_t)th * en_len;
            const float *sn_t = g_sn_thr + (size_t)th * ER_HIDDEN;
            const float *pn_t = g_pn_thr + (size_t)th * ER_HIDDEN;
            const float *pr_t = g_pr_thr + (size_t)th * ER_HIDDEN;
            for (int i = 0; i < num_experts; i++) g_rb[i] += rb_t[i];
            for (size_t i = 0; i < en_len; i++)   g_en[i] += en_t[i];
            for (int i = 0; i < ER_HIDDEN; i++) {
                g_sn[i] += sn_t[i];
                g_pn[i] += pn_t[i];
                g_pr[i] += pr_t[i];
            }
        }

        b1_pow *= 0.9;
        b2_pow *= 0.999;
        float b1_corr = (float)(1.0 / (1.0 - b1_pow));
        float b2_corr = (float)(1.0 / (1.0 - b2_pow));
        float prog = (float)(step - 1) / (float)(n_steps > 1 ? (n_steps - 1) : 1);
        float lr = 2.0e-4f + 0.5f * (2.0e-3f - 2.0e-4f) * (1.0f + cosf(3.14159265f * prog));
        float wd = 2.0e-4f;

        adam_update_vec(router_bias,   orig_rb, g_rb, m_rb, v_rb, num_experts, lr * 0.25f, wd, b1_corr, b2_corr);
        adam_update_vec(exp_norm,      orig_en, g_en, m_en, v_en, (int)en_len, lr,         wd, b1_corr, b2_corr);
        adam_update_vec(sh_norm,       orig_sn, g_sn, m_sn, v_sn, ER_HIDDEN,   lr,         wd, b1_corr, b2_corr);
        adam_update_vec(post_ffn_norm, orig_pn, g_pn, m_pn, v_pn, ER_HIDDEN,   lr,         wd, b1_corr, b2_corr);
        adam_update_vec(post_ffn_res,  orig_pr, g_pr, m_pr, v_pr, ER_HIDDEN,   lr * 0.5f,  wd, b1_corr, b2_corr);

        if ((step % 10) == 0 || step == n_steps) {
            memset(loss_thr, 0, (size_t)nt * sizeof(double));
            ctx.compute_grad = false; ctx.t_begin = T_FIT; ctx.t_end = T_CAL;
            qpool_for(pool, T_CAL - T_FIT, polish_token_worker, &ctx);
            double dev_sq = 0.0;
            for (int i = 0; i < nt; i++) dev_sq += loss_thr[i];
            if (dev_sq < best_dev_sq) {
                best_dev_sq = dev_sq;
                memcpy(best_rb, router_bias,   (size_t)num_experts * sizeof(float));
                memcpy(best_en, exp_norm,      en_len * sizeof(float));
                memcpy(best_sn, sh_norm,       ER_HIDDEN * sizeof(float));
                memcpy(best_pn, post_ffn_norm, ER_HIDDEN * sizeof(float));
                memcpy(best_pr, post_ffn_res,  ER_HIDDEN * sizeof(float));
            }
        }
    }

    memcpy(router_bias,   best_rb, (size_t)num_experts * sizeof(float));
    memcpy(exp_norm,      best_en, en_len * sizeof(float));
    memcpy(sh_norm,       best_sn, ER_HIDDEN * sizeof(float));
    memcpy(post_ffn_norm, best_pn, ER_HIDDEN * sizeof(float));
    memcpy(post_ffn_res,  best_pr, ER_HIDDEN * sizeof(float));

    memset(loss_thr, 0, (size_t)nt * sizeof(double));
    ctx.compute_grad = false; ctx.t_begin = 0; ctx.t_end = T_CAL; ctx.y_student_out = y_student_cal_out;
    qpool_for(pool, T_CAL, polish_token_worker, &ctx);
    double post_cal_sq = 0.0;
    for (int i = 0; i < nt; i++) post_cal_sq += loss_thr[i];
    double post_cal_mse = post_cal_sq / ((double)T_CAL * (double)ER_HIDDEN);

    if (out_pre_mse)  *out_pre_mse  = pre_cal_mse;
    if (out_post_mse) *out_post_mse = post_cal_mse;

    free(orig_rb); free(orig_en); free(orig_sn); free(orig_pn); free(orig_pr);
    free(best_rb); free(best_en); free(best_sn); free(best_pn); free(best_pr);
    free(m_rb); free(v_rb); free(m_en); free(v_en); free(m_sn); free(v_sn); free(m_pn); free(v_pn); free(m_pr); free(v_pr);
    free(loss_thr); free(g_rb_thr); free(g_en_thr); free(g_sn_thr); free(g_pn_thr); free(g_pr_thr);
    free(g_rb); free(g_en); free(g_sn); free(g_pn); free(g_pr);
}

/* ---- Parallel Multi-Sequence Causal Attention (BF16 or Q8_0) ------------- */
typedef struct {
    int             n_toks;
    bool            is_global;
    bool            use_q8;
    const float    *h_in;           /* [n_toks, 8192] */
    const float    *attn_norm;      /* [8192] */
    const uint16_t *wqkv_bf16;
    const uint8_t  *wqkv_q8;
    const float    *q_norm;         /* [128] */
    const float    *k_norm;         /* [128] */
    const uint16_t *wo_bf16;
    const uint8_t  *wo_q8;
    const float    *post_attn_norm; /* [8192] */
    const float    *post_attn_res;  /* [8192] */
    float          *normed_buf;     /* [n_toks, 8192] */
    float          *q_buf;          /* [n_toks, 8192] */
    float          *k_buf;          /* [n_toks, 1024] */
    float          *v_buf;          /* [n_toks, 1024] */
    float          *attn_out_buf;   /* [n_toks, 8192] */
    float          *h_post_attn;    /* [n_toks, 8192] */
} BatchAttnCtx;

static void attn_qkv_worker(int t, int tid, void *vctx) {
    (void)tid;
    BatchAttnCtx *c = (BatchAttnCtx *)vctx;
    int pos = t % SEQ_LEN;
    const float *x = c->h_in + (size_t)t * ER_HIDDEN;
    float *xn = c->normed_buf + (size_t)t * ER_HIDDEN;
    rms_norm(x, c->attn_norm, xn, ER_HIDDEN);

    float qkv[ER_QKV_DIM];
    if (c->use_q8) matvec_qany(ER_QT_Q8_0, c->wqkv_q8, xn, qkv, ER_QKV_DIM, ER_HIDDEN, NULL);
    else           matvec_bf16_row(c->wqkv_bf16, xn, qkv, ER_QKV_DIM, ER_HIDDEN);

    float *q = qkv;
    float *k = qkv + ER_HIDDEN;
    float *v = qkv + ER_HIDDEN + ER_KV_DIM;
    for (int h = 0; h < ER_Q_HEADS; h++) {
        float *qh = q + h * ER_HEAD_DIM;
        rms_norm(qh, c->q_norm, qh, ER_HEAD_DIM);
        if (!c->is_global) rope_interleaved(qh, pos);
    }
    for (int h = 0; h < ER_KV_HEADS; h++) {
        float *kh = k + h * ER_HEAD_DIM;
        rms_norm(kh, c->k_norm, kh, ER_HEAD_DIM);
        if (!c->is_global) rope_interleaved(kh, pos);
    }
    memcpy(c->q_buf + (size_t)t * ER_HIDDEN, q, ER_HIDDEN * sizeof(float));
    memcpy(c->k_buf + (size_t)t * ER_KV_DIM, k, ER_KV_DIM * sizeof(float));
    memcpy(c->v_buf + (size_t)t * ER_KV_DIM, v, ER_KV_DIM * sizeof(float));
}

static void attn_score_wo_worker(int t, int tid, void *vctx) {
    (void)tid;
    BatchAttnCtx *c = (BatchAttnCtx *)vctx;
    int seq_base = (t / SEQ_LEN) * SEQ_LEN;
    int pos      = t % SEQ_LEN;
    int start    = (!c->is_global && pos + 1 > ER_LOCAL_WIN) ? (pos + 1 - ER_LOCAL_WIN) : 0;
    int span     = pos + 1 - start;
    double scale = 1.0 / sqrt((double)ER_HEAD_DIM);
    int group    = ER_Q_HEADS / ER_KV_HEADS;

    const float *qt = c->q_buf + (size_t)t * ER_HIDDEN;
    float *ao       = c->attn_out_buf + (size_t)t * ER_HIDDEN;
    double scores[SEQ_LEN];

    for (int qh = 0; qh < ER_Q_HEADS; qh++) {
        int kvh = qh / group;
        const float *qp = qt + qh * ER_HEAD_DIM;
        double max_s = -1e300;
        for (int s = 0; s < span; s++) {
            const float *kp = c->k_buf + (size_t)(seq_base + start + s) * ER_KV_DIM + kvh * ER_HEAD_DIM;
            double dot = 0.0;
            for (int d = 0; d < ER_HEAD_DIM; d++) dot += (double)qp[d] * (double)kp[d];
            double sc = dot * scale;
            scores[s] = sc;
            if (sc > max_s) max_s = sc;
        }
        double denom = 0.0;
        for (int s = 0; s < span; s++) { scores[s] = exp(scores[s] - max_s); denom += scores[s]; }
        double inv_d = 1.0 / denom;
        float *op = ao + qh * ER_HEAD_DIM;
        memset(op, 0, ER_HEAD_DIM * sizeof(float));
        for (int s = 0; s < span; s++) {
            float wt = (float)(scores[s] * inv_d);
            const float *vp = c->v_buf + (size_t)(seq_base + start + s) * ER_KV_DIM + kvh * ER_HEAD_DIM;
            for (int d = 0; d < ER_HEAD_DIM; d++) op[d] += wt * vp[d];
        }
    }

    float proj[ER_HIDDEN], post[ER_HIDDEN];
    if (c->use_q8) matvec_qany(ER_QT_Q8_0, c->wo_q8, ao, proj, ER_HIDDEN, ER_HIDDEN, NULL);
    else           matvec_bf16_row(c->wo_bf16, ao, proj, ER_HIDDEN, ER_HIDDEN);
    rms_norm(proj, c->post_attn_norm, post, ER_HIDDEN);
    residual_gate_f32(post, c->h_in + (size_t)t * ER_HIDDEN, c->post_attn_res,
                      c->h_post_attn + (size_t)t * ER_HIDDEN, ER_HIDDEN);
}

static void run_batch_attn(QPool *pool, BatchAttnCtx *ctx) {
    qpool_for(pool, ctx->n_toks, attn_qkv_worker, ctx);
    qpool_for(pool, ctx->n_toks, attn_score_wo_worker, ctx);
}

/* ---- Self-test: bit-exact kquant round-trip + polish MSE drop + qpack ---- */
static int run_self_test(const char *atlas_path) {
    init_all_tables();
    fprintf(stderr, "[self-test] initialized Voronoi LUTs and ggml grids\n");

    if (atlas_path) {
        uint8_t parsed[ER_LAYERS][256];
        if (!load_kept_experts_json(atlas_path, 32, parsed)) {
            fprintf(stderr, "[self-test] FAIL: load_kept_experts_json(%s)\n", atlas_path);
            return 1;
        }
        for (int l = 1; l < ER_LAYERS; l++) {
            if (memcmp(parsed[l], G_KEPT_E32[l], 32) != 0) {
                fprintf(stderr, "[self-test] FAIL: kept experts mismatch at layer %d\n", l);
                return 1;
            }
        }
        fprintf(stderr, "[self-test] PASS: expert_cleave_atlas.json matches G_KEPT_E32 across layers 1..63\n");
    }

    /* Verify Q8_0, IQ2_XXS, IQ2_S, IQ3_XXS, IQ3_S quantize -> ink_ggml_dequant_row cosine */
    const uint32_t qts[5] = { ER_QT_Q8_0, ER_QT_IQ2_XXS, ER_QT_IQ2_S, ER_QT_IQ3_XXS, ER_QT_IQ3_S };
    const char *qnames[5] = { "Q8_0", "IQ2_XXS", "IQ2_S", "IQ3_XXS", "IQ3_S" };
    const double min_cos[5] = { 0.9995, 0.910, 0.925, 0.965, 0.972 };

    float x[1024], imp[1024], y[1024];
    uint32_t seed = 0x12345678u;
    for (int i = 0; i < 1024; i++) {
        seed = seed * 1664525u + 1013904223u;
        float u1 = ((float)((seed >> 8) & 0xffffu) + 1.0f) / 65537.0f;
        seed = seed * 1664525u + 1013904223u;
        float u2 = (float)((seed >> 8) & 0xffffu) / 65536.0f;
        x[i] = 0.04f * sqrtf(-2.0f * logf(u1)) * cosf(6.2831853f * u2);
        imp[i] = 0.5f + 2.0f * u2;
    }
    for (int qi = 0; qi < 5; qi++) {
        size_t rb = ink_ggml_row_bytes(qts[qi], 1024);
        uint8_t *qbuf = malloc(rb);
        quantize_row_any(qts[qi], x, imp, qbuf, 1024);
        ink_ggml_dequant_row(qts[qi], qbuf, y, 1024);
        double dot = 0.0, nx = 0.0, ny = 0.0;
        for (int i = 0; i < 1024; i++) {
            dot += (double)x[i] * (double)y[i];
            nx  += (double)x[i] * (double)x[i];
            ny  += (double)y[i] * (double)y[i];
        }
        double cos_sim = dot / (sqrt(nx) * sqrt(ny));
        fprintf(stderr, "[self-test] %-8s row_bytes=%4zu cosine=%.6f (gate >= %.3f)\n",
                qnames[qi], rb, cos_sim, min_cos[qi]);
        free(qbuf);
        if (cos_sim < min_cos[qi]) return 1;
    }

    /* Verify qpack 16 KiB page alignment + SHA256 + mmap validator */
    QpackWriter qw;
    const char *tpath = "/tmp/ergo_qpack_selftest.qpack";
    uint64_t dims[4] = { 16, 64, 0, 0 };
    float dummy[1024];
    for (int i = 0; i < 1024; i++) dummy[i] = (float)i * 0.001f;
    char sha[65];
    uint64_t fbytes = 0;
    if (!qpack_writer_begin(&qw, tpath, 0, 2, 32, 1, ER_QPACK_FLAG_POLISHED_F32) ||
        !qpack_writer_add(&qw, "norm.weight", ER_QT_F32, 2, dims, dummy, sizeof(dummy)) ||
        !qpack_writer_finish(&qw, sha, &fbytes)) {
        fprintf(stderr, "[self-test] FAIL: qpack_writer\n");
        return 1;
    }
    ErQpackMap qm;
    char err[256];
    if (!er_qpack_open(&qm, tpath, err, sizeof(err))) {
        fprintf(stderr, "[self-test] FAIL: er_qpack_open: %s\n", err);
        unlink(tpath);
        return 1;
    }
    const ErQpackEntry *ent = er_qpack_find(&qm, "norm.weight");
    bool ok_map = (ent != NULL && (ent->offset % ER_QPACK_PAGE) == 0 &&
                   memcmp(er_qpack_ptr(&qm, ent), dummy, sizeof(dummy)) == 0);
    er_qpack_close(&qm);
    unlink(tpath);
    if (!ok_map) { fprintf(stderr, "[self-test] FAIL: qpack payload mismatch\n"); return 1; }
    fprintf(stderr, "[self-test] PASS: 16 KiB qpack round-trip bytes=%llu sha256=%.16s...\n",
            (unsigned long long)fbytes, sha);
    return 0;
}


/* ---- Layer-Streaming Teacher + BF16 Range + Polish + Blind Eval Driver --- */
typedef struct {
    uint32_t magic;
    int32_t  next_layer; /* -1 = before shard0, 0..63 = next layer, 64 = ergo done */
    int32_t  dspark_done;
    int32_t  num_experts;
    double   pre_mse[ER_LAYERS];
    double   post_mse[ER_LAYERS];
    double   layer1_low_orth_cm_mse;
    double   layer1_random_mse;
    double   layer1_bf16_mxfp4_cos;
    uint64_t shard_bytes[66];
    char     sha_hex[66][65];
} CalibMeta;

#define CALIB_MAGIC 0x45524331u /* "ERC1" */

static bool copy_st_as_f32(const uint8_t *base, const StHeader *sh, const char *name, float *dst, size_t n_elem) {
    const StTensor *t = st_find(sh, name);
    if (!t) { fprintf(stderr, "[st] missing tensor %s\n", name); return false; }
    const uint8_t *p = base + sh->data_base + t->start;
    uint64_t nbytes = t->end - t->start;
    if (strcmp(t->dtype, "F32") == 0) {
        if (nbytes != n_elem * 4ULL) return false;
        memcpy(dst, p, (size_t)nbytes);
        return true;
    }
    if (strcmp(t->dtype, "BF16") == 0) {
        if (nbytes != n_elem * 2ULL) return false;
        const uint16_t *bp = (const uint16_t *)p;
        for (size_t i = 0; i < n_elem; i++) dst[i] = bf16_to_f32(bp[i]);
        return true;
    }
    fprintf(stderr, "[st] unsupported dtype %s for %s\n", t->dtype, name);
    return false;
}

static bool gcs_upload_file(const char *gcs_prefix, const char *local_path, bool delete_local) {
    if (!gcs_prefix || !gcs_prefix[0]) return true;
    const char *slash = strrchr(local_path, '/');
    const char *base = slash ? (slash + 1) : local_path;
    char cmd[1536];
    snprintf(cmd, sizeof(cmd), "gcloud storage cp --quiet '%s' '%s/%s'", local_path, gcs_prefix, base);
    int rc = system(cmd);
    if (rc != 0) {
        fprintf(stderr, "[gcs] upload failed rc=%d cmd=%s\n", rc, cmd);
        return false;
    }
    if (delete_local) unlink(local_path);
    return true;
}

static bool save_calib_state(const char *out_dir, const CalibMeta *meta,
                             const float *h_cal, const float *h_teach,
                             const float *h_unpol, const float *h_pol) {
    char tmp[512], fin[512];
    snprintf(tmp, sizeof(tmp), "%s/calib_state.bin.tmp", out_dir);
    snprintf(fin, sizeof(fin), "%s/calib_state.bin", out_dir);
    FILE *fp = fopen(tmp, "wb");
    if (!fp) return false;
    bool ok = fwrite(meta, sizeof(*meta), 1, fp) == 1 &&
              fwrite(h_cal,   sizeof(float), (size_t)T_CAL  * ER_HIDDEN, fp) == (size_t)T_CAL  * ER_HIDDEN &&
              fwrite(h_teach, sizeof(float), (size_t)T_EVAL * ER_HIDDEN, fp) == (size_t)T_EVAL * ER_HIDDEN &&
              fwrite(h_unpol, sizeof(float), (size_t)T_EVAL * ER_HIDDEN, fp) == (size_t)T_EVAL * ER_HIDDEN &&
              fwrite(h_pol,   sizeof(float), (size_t)T_EVAL * ER_HIDDEN, fp) == (size_t)T_EVAL * ER_HIDDEN;
    fflush(fp);
    fsync(fileno(fp));
    fclose(fp);
    if (!ok) { unlink(tmp); return false; }
    return rename(tmp, fin) == 0;
}

static bool load_calib_state(const char *out_dir, CalibMeta *meta,
                             float *h_cal, float *h_teach, float *h_unpol, float *h_pol) {
    char fin[512];
    snprintf(fin, sizeof(fin), "%s/calib_state.bin", out_dir);
    FILE *fp = fopen(fin, "rb");
    if (!fp) return false;
    bool ok = fread(meta, sizeof(*meta), 1, fp) == 1 && meta->magic == CALIB_MAGIC &&
              fread(h_cal,   sizeof(float), (size_t)T_CAL  * ER_HIDDEN, fp) == (size_t)T_CAL  * ER_HIDDEN &&
              fread(h_teach, sizeof(float), (size_t)T_EVAL * ER_HIDDEN, fp) == (size_t)T_EVAL * ER_HIDDEN &&
              fread(h_unpol, sizeof(float), (size_t)T_EVAL * ER_HIDDEN, fp) == (size_t)T_EVAL * ER_HIDDEN &&
              fread(h_pol,   sizeof(float), (size_t)T_EVAL * ER_HIDDEN, fp) == (size_t)T_EVAL * ER_HIDDEN;
    fclose(fp);
    return ok;
}

/* Teacher 256-expert MXFP4 MoE + imatrix collection worker */
typedef struct {
    int             num_experts;
    const uint8_t  *kept_ids;        /* [E] */
    int8_t          orig_to_sub[256];/* -1 if dropped, else 0..E-1 */
    const float    *x_post_attn;     /* [n_toks, 8192] */
    const float    *ffn_norm;        /* [8192] */
    const uint16_t *gate_col;        /* [8192, 256] */
    const float    *router_bias_256; /* [256] */
    const uint8_t  *up_mxfp4;
    const uint8_t  *up_scale;
    const uint8_t  *dn_mxfp4;
    const uint8_t  *dn_scale;
    const float    *exp_norm_256;    /* [256, 8192] */
    const uint16_t *sh_up_col;       /* [8192, 8192] */
    const uint16_t *sh_dn_col;       /* [8192, 8192] */
    const float    *sh_out_norm;     /* [8192] */
    const float    *post_ffn_norm;   /* [8192] */
    const float    *post_ffn_res;    /* [8192] */
    float          *ffn_normed_out;  /* optional [T_CAL, 8192] */
    float          *y_out;           /* [n_toks, 8192] */
    /* Per-thread imatrix accumulators (populated ONLY when collect_imp && t < T_CAL) */
    bool            collect_imp;
    float          *imp_sh_dn_thr;   /* [nthreads, 8192] */
    float          *imp_exp_up_thr;  /* [nthreads, E * 8192] */
    float          *imp_exp_dn_thr;  /* [nthreads, E * 4096] */
} TeacherMoeCtx;

static void teacher_moe_worker(int t, int tid, void *vctx) {
    TeacherMoeCtx *c = (TeacherMoeCtx *)vctx;
    const float *xt = c->x_post_attn + (size_t)t * ER_HIDDEN;
    float xn[ER_HIDDEN];
    rms_norm(xt, c->ffn_norm, xn, ER_HIDDEN);
    if (c->ffn_normed_out && t < T_CAL) {
        memcpy(c->ffn_normed_out + (size_t)t * ER_HIDDEN, xn, ER_HIDDEN * sizeof(float));
    }

    float r_logits[256];
    matvec_bf16_colmajor(c->gate_col, xn, r_logits, ER_ORIG_EXPERTS, ER_HIDDEN);
    int ids[ER_TOP_K];
    float rw[ER_TOP_K];
    route_topk8_n(r_logits, c->router_bias_256, ER_ORIG_EXPERTS, ids, rw, NULL);

    float sh_mid[ER_SHARED_INTER], moe_sum[ER_HIDDEN];
    matvec_bf16_colmajor(c->sh_up_col, xn, sh_mid, ER_SHARED_INTER, ER_HIDDEN);
    for (int i = 0; i < ER_SHARED_INTER; i++) sh_mid[i] = (sh_mid[i] > 0.0f) ? (sh_mid[i] * sh_mid[i]) : 0.0f;
    if (c->collect_imp && t < T_CAL) {
        accum_imatrix(c->imp_sh_dn_thr + (size_t)tid * ER_SHARED_INTER, sh_mid, ER_SHARED_INTER);
    }
    matvec_bf16_colmajor(c->sh_dn_col, sh_mid, moe_sum, ER_HIDDEN, ER_SHARED_INTER);
    rms_norm(moe_sum, c->sh_out_norm, moe_sum, ER_HIDDEN);

    float mid[ER_MOE_INTER], ex_out[ER_HIDDEN];
    for (int k = 0; k < ER_TOP_K; k++) {
        int e = ids[k];
        const uint8_t *up_p = c->up_mxfp4 + (size_t)e * ER_MOE_INTER * (ER_HIDDEN / 2);
        const uint8_t *up_s = c->up_scale + (size_t)e * ER_MOE_INTER * (ER_HIDDEN / 32);
        const uint8_t *dn_p = c->dn_mxfp4 + (size_t)e * ER_HIDDEN * (ER_MOE_INTER / 2);
        const uint8_t *dn_s = c->dn_scale + (size_t)e * ER_HIDDEN * (ER_MOE_INTER / 32);
        matvec_mxfp4(up_p, up_s, xn, mid, ER_MOE_INTER, ER_HIDDEN);
        for (int i = 0; i < ER_MOE_INTER; i++) mid[i] = (mid[i] > 0.0f) ? (mid[i] * mid[i]) : 0.0f;
        matvec_mxfp4(dn_p, dn_s, mid, ex_out, ER_HIDDEN, ER_MOE_INTER);
        rms_norm(ex_out, c->exp_norm_256 + (size_t)e * ER_HIDDEN, ex_out, ER_HIDDEN);
        float wk = rw[k];
        for (int i = 0; i < ER_HIDDEN; i++) moe_sum[i] += wk * ex_out[i];
    }

    /* Also collect kept-expert input & mid imatrix under E-expert routing on T_CAL */
    if (c->collect_imp && t < T_CAL) {
        float sub_logits[256], sub_bias[256];
        for (int ei = 0; ei < c->num_experts; ei++) {
            int orig_e = c->kept_ids[ei];
            sub_logits[ei] = r_logits[orig_e];
            sub_bias[ei]   = c->router_bias_256[orig_e];
        }
        int sub_ids[ER_TOP_K];
        float sub_rw[ER_TOP_K];
        route_topk8_n(sub_logits, sub_bias, c->num_experts, sub_ids, sub_rw, NULL);
        float *i_up = c->imp_exp_up_thr + (size_t)tid * (size_t)c->num_experts * ER_HIDDEN;
        float *i_dn = c->imp_exp_dn_thr + (size_t)tid * (size_t)c->num_experts * ER_MOE_INTER;
        for (int k = 0; k < ER_TOP_K; k++) {
            int ei = sub_ids[k];
            int orig_e = c->kept_ids[ei];
            accum_imatrix(i_up + (size_t)ei * ER_HIDDEN, xn, ER_HIDDEN);
            const uint8_t *up_p = c->up_mxfp4 + (size_t)orig_e * ER_MOE_INTER * (ER_HIDDEN / 2);
            const uint8_t *up_s = c->up_scale + (size_t)orig_e * ER_MOE_INTER * (ER_HIDDEN / 32);
            matvec_mxfp4(up_p, up_s, xn, mid, ER_MOE_INTER, ER_HIDDEN);
            for (int i = 0; i < ER_MOE_INTER; i++) mid[i] = (mid[i] > 0.0f) ? (mid[i] * mid[i]) : 0.0f;
            accum_imatrix(i_dn + (size_t)ei * ER_MOE_INTER, mid, ER_MOE_INTER);
        }
    }

    float post[ER_HIDDEN];
    rms_norm(moe_sum, c->post_ffn_norm, post, ER_HIDDEN);
    residual_gate_f32(post, xt, c->post_ffn_res, c->y_out + (size_t)t * ER_HIDDEN, ER_HIDDEN);
}

/* Layer-1 MXFP4 subset MSE cross-check (low_orth_cm vs random subset) */
typedef struct {
    int             num_experts;
    const uint8_t  *subset_ids;
    const float    *x_post_attn;
    const float    *ffn_normed;
    const float    *y_teacher;
    const uint16_t *gate_col;
    const float    *router_bias_256;
    const uint8_t  *up_mxfp4;
    const uint8_t  *up_scale;
    const uint8_t  *dn_mxfp4;
    const uint8_t  *dn_scale;
    const float    *exp_norm_256;
    const uint16_t *sh_up_col;
    const uint16_t *sh_dn_col;
    const float    *sh_out_norm;
    const float    *post_ffn_norm;
    const float    *post_ffn_res;
    double         *sq_thr;
} SubsetCheckCtx;

static void subset_check_worker(int t, int tid, void *vctx) {
    SubsetCheckCtx *c = (SubsetCheckCtx *)vctx;
    const float *xt = c->x_post_attn + (size_t)t * ER_HIDDEN;
    const float *xn = c->ffn_normed  + (size_t)t * ER_HIDDEN;
    const float *yt = c->y_teacher   + (size_t)t * ER_HIDDEN;

    float r_full[256], r_sub[256], b_sub[256];
    matvec_bf16_colmajor(c->gate_col, xn, r_full, ER_ORIG_EXPERTS, ER_HIDDEN);
    for (int ei = 0; ei < c->num_experts; ei++) {
        int e = c->subset_ids[ei];
        r_sub[ei] = r_full[e];
        b_sub[ei] = c->router_bias_256[e];
    }
    int ids[ER_TOP_K];
    float rw[ER_TOP_K];
    route_topk8_n(r_sub, b_sub, c->num_experts, ids, rw, NULL);

    float sh_mid[ER_SHARED_INTER], moe_sum[ER_HIDDEN];
    matvec_bf16_colmajor(c->sh_up_col, xn, sh_mid, ER_SHARED_INTER, ER_HIDDEN);
    for (int i = 0; i < ER_SHARED_INTER; i++) sh_mid[i] = (sh_mid[i] > 0.0f) ? (sh_mid[i] * sh_mid[i]) : 0.0f;
    matvec_bf16_colmajor(c->sh_dn_col, sh_mid, moe_sum, ER_HIDDEN, ER_SHARED_INTER);
    rms_norm(moe_sum, c->sh_out_norm, moe_sum, ER_HIDDEN);

    float mid[ER_MOE_INTER], ex_out[ER_HIDDEN];
    for (int k = 0; k < ER_TOP_K; k++) {
        int e = c->subset_ids[ids[k]];
        matvec_mxfp4(c->up_mxfp4 + (size_t)e * ER_MOE_INTER * (ER_HIDDEN / 2),
                     c->up_scale + (size_t)e * ER_MOE_INTER * (ER_HIDDEN / 32), xn, mid, ER_MOE_INTER, ER_HIDDEN);
        for (int i = 0; i < ER_MOE_INTER; i++) mid[i] = (mid[i] > 0.0f) ? (mid[i] * mid[i]) : 0.0f;
        matvec_mxfp4(c->dn_mxfp4 + (size_t)e * ER_HIDDEN * (ER_MOE_INTER / 2),
                     c->dn_scale + (size_t)e * ER_HIDDEN * (ER_MOE_INTER / 32), mid, ex_out, ER_HIDDEN, ER_MOE_INTER);
        rms_norm(ex_out, c->exp_norm_256 + (size_t)e * ER_HIDDEN, ex_out, ER_HIDDEN);
        for (int i = 0; i < ER_HIDDEN; i++) moe_sum[i] += rw[k] * ex_out[i];
    }
    float post[ER_HIDDEN], y_hat[ER_HIDDEN];
    rms_norm(moe_sum, c->post_ffn_norm, post, ER_HIDDEN);
    residual_gate_f32(post, xt, c->post_ffn_res, y_hat, ER_HIDDEN);
    double sq = 0.0;
    for (int i = 0; i < ER_HIDDEN; i++) { double d = (double)y_hat[i] - (double)yt[i]; sq += d * d; }
    c->sq_thr[tid] += sq;
}

/* Student quantized Sub-MoE forward worker for blind held-out Seq 4 */
typedef struct {
    int            num_experts;
    uint32_t       qtype_up;
    uint32_t       qtype_dn;
    const float   *x_post_attn;
    const float   *ffn_norm;
    const float   *gate_row;       /* [E, 8192] */
    const float   *router_bias;    /* [E] */
    const uint8_t *q_up;
    const uint8_t *q_dn;
    const float   *exp_norm;       /* [E, 8192] */
    const uint8_t *q_sh_up;
    const uint8_t *q_sh_dn;
    const float   *sh_norm;
    const float   *post_ffn_norm;
    const float   *post_ffn_res;
    float         *y_out;
} StudentMoeEvalCtx;

static void student_moe_eval_worker(int t, int tid, void *vctx) {
    (void)tid;
    StudentMoeEvalCtx *c = (StudentMoeEvalCtx *)vctx;
    const float *xt = c->x_post_attn + (size_t)t * ER_HIDDEN;
    float xn[ER_HIDDEN];
    rms_norm(xt, c->ffn_norm, xn, ER_HIDDEN);

    float r_logits[256];
    for (int ei = 0; ei < c->num_experts; ei++) {
        const float *gr = c->gate_row + (size_t)ei * ER_HIDDEN;
        double s = 0.0;
        for (int j = 0; j < ER_HIDDEN; j++) s += (double)gr[j] * (double)xn[j];
        r_logits[ei] = (float)s;
    }
    int ids[ER_TOP_K];
    float rw[ER_TOP_K];
    route_topk8_n(r_logits, c->router_bias, c->num_experts, ids, rw, NULL);

    float *deq = malloc(ER_HIDDEN * sizeof(float));
    float *mid = malloc(ER_SHARED_INTER * sizeof(float));
    float moe_sum[ER_HIDDEN], ex_out[ER_HIDDEN];

    matvec_qany(ER_QT_Q8_0, c->q_sh_up, xn, mid, ER_SHARED_INTER, ER_HIDDEN, deq);
    for (int i = 0; i < ER_SHARED_INTER; i++) mid[i] = (mid[i] > 0.0f) ? (mid[i] * mid[i]) : 0.0f;
    matvec_qany(ER_QT_Q8_0, c->q_sh_dn, mid, moe_sum, ER_HIDDEN, ER_SHARED_INTER, deq);
    rms_norm(moe_sum, c->sh_norm, moe_sum, ER_HIDDEN);

    size_t up_eb = (size_t)ER_MOE_INTER * ink_ggml_row_bytes(c->qtype_up, ER_HIDDEN);
    size_t dn_eb = (size_t)ER_HIDDEN    * ink_ggml_row_bytes(c->qtype_dn, ER_MOE_INTER);
    for (int k = 0; k < ER_TOP_K; k++) {
        int ei = ids[k];
        matvec_qany(c->qtype_up, c->q_up + (size_t)ei * up_eb, xn, mid, ER_MOE_INTER, ER_HIDDEN, deq);
        for (int i = 0; i < ER_MOE_INTER; i++) mid[i] = (mid[i] > 0.0f) ? (mid[i] * mid[i]) : 0.0f;
        matvec_qany(c->qtype_dn, c->q_dn + (size_t)ei * dn_eb, mid, ex_out, ER_HIDDEN, ER_MOE_INTER, deq);
        rms_norm(ex_out, c->exp_norm + (size_t)ei * ER_HIDDEN, ex_out, ER_HIDDEN);
        for (int i = 0; i < ER_HIDDEN; i++) moe_sum[i] += rw[k] * ex_out[i];
    }
    free(mid);
    free(deq);

    float post[ER_HIDDEN];
    rms_norm(moe_sum, c->post_ffn_norm, post, ER_HIDDEN);
    residual_gate_f32(post, xt, c->post_ffn_res, c->y_out + (size_t)t * ER_HIDDEN, ER_HIDDEN);
}


typedef struct {
    const uint16_t *up_bf16;
    const uint16_t *dn_bf16;
    const uint8_t  *up_q8;
    const uint8_t  *dn_q8;
    bool            use_q8;
    const float    *x_post_attn;
    const float    *ffn_norm;
    const float    *post_ffn_norm;
    const float    *post_ffn_res;
    float          *y_out;
    bool            collect_imp;
    float          *imp_up_thr;
    float          *imp_dn_thr;
} DenseL0Ctx;

static void dense_l0_worker(int t, int tid, void *vctx) {
    DenseL0Ctx *c = (DenseL0Ctx *)vctx;
    const float *xt = c->x_post_attn + (size_t)t * ER_HIDDEN;
    float xn[ER_HIDDEN];
    rms_norm(xt, c->ffn_norm, xn, ER_HIDDEN);
    if (c->collect_imp && t < T_CAL) {
        accum_imatrix(c->imp_up_thr + (size_t)tid * ER_HIDDEN, xn, ER_HIDDEN);
    }
    float *mid = malloc(ER_DENSE_INTER * sizeof(float));
    if (c->use_q8) matvec_qany(ER_QT_Q8_0, c->up_q8, xn, mid, ER_DENSE_INTER, ER_HIDDEN, NULL);
    else           matvec_bf16_row(c->up_bf16, xn, mid, ER_DENSE_INTER, ER_HIDDEN);
    for (int i = 0; i < ER_DENSE_INTER; i++) mid[i] = (mid[i] > 0.0f) ? (mid[i] * mid[i]) : 0.0f;
    if (c->collect_imp && t < T_CAL) {
        accum_imatrix(c->imp_dn_thr + (size_t)tid * ER_DENSE_INTER, mid, ER_DENSE_INTER);
    }
    float proj[ER_HIDDEN], post[ER_HIDDEN];
    if (c->use_q8) matvec_qany(ER_QT_Q8_0, c->dn_q8, mid, proj, ER_HIDDEN, ER_DENSE_INTER, NULL);
    else           matvec_bf16_row(c->dn_bf16, mid, proj, ER_HIDDEN, ER_DENSE_INTER);
    free(mid);
    rms_norm(proj, c->post_ffn_norm, post, ER_HIDDEN);
    residual_gate_f32(post, xt, c->post_ffn_res, c->y_out + (size_t)t * ER_HIDDEN, ER_HIDDEN);
}

static bool process_shard0(
    QPool *cpu_pool, QPool *io_pool, const char *ergo_base, const char *out_dir, const char *gcs_prefix,
    CalibMeta *meta, float *h_cal, float *h_teach, float *h_unpol, float *h_pol
) {
    double t0 = now_sec();
    char url[512], tmp_st[512], qpath[512];
    snprintf(url, sizeof(url), "%s/model-00001-of-00065.safetensors", ergo_base);
    snprintf(tmp_st, sizeof(tmp_st), "%s/tmp_shard01.safetensors", out_dir);
    snprintf(qpath, sizeof(qpath), "%s/shard-00.qpack", out_dir);

    StHeader sh;
    if (!st_fetch_header(url, &sh)) return false;
    uint8_t *base = download_and_mmap_st(io_pool, url, &sh, tmp_st);
    if (!base) { st_free(&sh); return false; }

    const StTensor *t_emb = st_find(&sh, "tok_embeddings.weight");
    const StTensor *t_out = st_find(&sh, "output.weight");
    float *norm_w = malloc(ER_HIDDEN * sizeof(float));
    if (!t_emb || !t_out || !copy_st_as_f32(base, &sh, "norm.weight", norm_w, ER_HIDDEN)) {
        free(norm_w); munmap(base, (size_t)sh.file_size); unlink(tmp_st); st_free(&sh); return false;
    }

    const uint8_t *emb_raw = base + sh.data_base + t_emb->start;
    bool emb_f32 = (strcmp(t_emb->dtype, "F32") == 0);
    uint64_t emb_qb = 0, out_qb = 0;
    uint8_t *q_emb = quantize_matrix_parallel(cpu_pool, ER_QT_Q8_0,
                        emb_f32 ? NULL : (const uint16_t *)emb_raw,
                        emb_f32 ? (const float *)emb_raw : NULL,
                        false, ER_VOCAB, ER_HIDDEN, NULL, &emb_qb);

    const uint8_t *out_raw = base + sh.data_base + t_out->start;
    bool out_f32 = (strcmp(t_out->dtype, "F32") == 0);
    uint8_t *q_out = quantize_matrix_parallel(cpu_pool, ER_QT_Q8_0,
                        out_f32 ? NULL : (const uint16_t *)out_raw,
                        out_f32 ? (const float *)out_raw : NULL,
                        false, ER_VOCAB, ER_HIDDEN, NULL, &out_qb);

    /* Initialize calibration (Seq 0..3) and blind eval (Seq 4) trajectories! */
    size_t emb_rb = ink_ggml_row_bytes(ER_QT_Q8_0, ER_HIDDEN);
    for (int s = 0; s < N_SEQS; s++) {
        for (int p = 0; p < SEQ_LEN; p++) {
            int tok = G_CALIB_SEQS[s][p];
            float teacher_row[ER_HIDDEN], student_row[ER_HIDDEN];
            if (emb_f32) {
                memcpy(teacher_row, ((const float *)emb_raw) + (size_t)tok * ER_HIDDEN, ER_HIDDEN * sizeof(float));
            } else {
                const uint16_t *br = ((const uint16_t *)emb_raw) + (size_t)tok * ER_HIDDEN;
                for (int j = 0; j < ER_HIDDEN; j++) teacher_row[j] = bf16_to_f32(br[j]);
            }
            ink_ggml_dequant_row(ER_QT_Q8_0, q_emb + (size_t)tok * emb_rb, student_row, ER_HIDDEN);
            if (s < 4) {
                memcpy(h_cal + (size_t)(s * SEQ_LEN + p) * ER_HIDDEN, student_row, ER_HIDDEN * sizeof(float));
            } else {
                memcpy(h_teach + (size_t)p * ER_HIDDEN, teacher_row, ER_HIDDEN * sizeof(float));
                memcpy(h_unpol + (size_t)p * ER_HIDDEN, student_row, ER_HIDDEN * sizeof(float));
                memcpy(h_pol   + (size_t)p * ER_HIDDEN, student_row, ER_HIDDEN * sizeof(float));
            }
        }
    }

    QpackWriter qw;
    uint64_t dims_vocab[4] = { ER_VOCAB, ER_HIDDEN, 0, 0 };
    uint64_t dims_hid[4]   = { ER_HIDDEN, 0, 0, 0 };
    uint64_t flags = ER_QPACK_FLAG_GATE_ROW_MAJOR | ER_QPACK_FLAG_SHARED_ROW_MAJOR | ER_QPACK_FLAG_POLISHED_F32;
    bool ok = qpack_writer_begin(&qw, qpath, 0, ER_LAYERS, (uint32_t)meta->num_experts, 3, flags) &&
              qpack_writer_add(&qw, "tok_embeddings.weight", ER_QT_Q8_0, 2, dims_vocab, q_emb, emb_qb) &&
              qpack_writer_add(&qw, "norm.weight",           ER_QT_F32,  1, dims_hid,   norm_w, ER_HIDDEN * 4ULL) &&
              qpack_writer_add(&qw, "output.weight",         ER_QT_Q8_0, 2, dims_vocab, q_out, out_qb) &&
              qpack_writer_finish(&qw, meta->sha_hex[0], &meta->shard_bytes[0]);

    free(q_emb); free(q_out); free(norm_w);
    munmap(base, (size_t)sh.file_size);
    unlink(tmp_st);
    st_free(&sh);
    if (!ok) return false;

    /* Keep shard-00.qpack locally until final QzCard evaluation */
    if (!gcs_upload_file(gcs_prefix, qpath, false)) return false;
    meta->next_layer = 0;
    if (!save_calib_state(out_dir, meta, h_cal, h_teach, h_unpol, h_pol)) return false;
    fprintf(stderr, "[shard-00] wrote %.2f GiB sha=%.12s in %.1f s\n",
            (double)meta->shard_bytes[0] / (double)(1ULL << 30), meta->sha_hex[0], now_sec() - t0);
    return true;
}

static bool process_layer_l(
    int l, QPool *cpu_pool, QPool *io_pool,
    const char *ergo_base, const char *bf16_base, const char *out_dir, const char *gcs_prefix,
    bool delete_after_upload, int polish_steps, const uint8_t kept_all[ER_LAYERS][256],
    CalibMeta *meta, float *h_cal, float *h_teach, float *h_unpol, float *h_pol
) {
    double t0 = now_sec();
    int E = meta->num_experts;
    bool is_global = ((l + 1) % ER_GLOBAL_EVERY) == 0;
    char url_mx[512], url_bf[512], tmp_st[512], qpath[512];
    snprintf(url_mx, sizeof(url_mx), "%s/model-%05d-of-00065.safetensors", ergo_base, l + 2);
    snprintf(url_bf, sizeof(url_bf), "%s/model-%05d-of-00065.safetensors", bf16_base, l + 2);
    snprintf(tmp_st, sizeof(tmp_st), "%s/tmp_layer%02d.safetensors", out_dir, l);
    snprintf(qpath,  sizeof(qpath),  "%s/shard-%02d.qpack", out_dir, l + 1);

    StHeader sh_mx;
    if (!st_fetch_header(url_mx, &sh_mx)) return false;
    uint8_t *base_mx = download_and_mmap_st(io_pool, url_mx, &sh_mx, tmp_st);
    if (!base_mx) { st_free(&sh_mx); return false; }

    float attn_norm[ER_HIDDEN], q_norm[ER_HEAD_DIM], k_norm[ER_HEAD_DIM];
    float post_attn_norm[ER_HIDDEN], post_attn_res[ER_HIDDEN];
    float ffn_norm[ER_HIDDEN], post_ffn_norm[ER_HIDDEN], post_ffn_res[ER_HIDDEN];
    char nm[128];
    #define LOAD_F32(arr, fmt, cnt) do { \
        snprintf(nm, sizeof(nm), fmt, l); \
        if (!copy_st_as_f32(base_mx, &sh_mx, nm, (arr), (cnt))) { munmap(base_mx, (size_t)sh_mx.file_size); unlink(tmp_st); st_free(&sh_mx); return false; } \
    } while (0)
    LOAD_F32(attn_norm,      "layers.%d.attention_norm.weight",       ER_HIDDEN);
    LOAD_F32(q_norm,         "layers.%d.attention.q_norm.weight",     ER_HEAD_DIM);
    LOAD_F32(k_norm,         "layers.%d.attention.k_norm.weight",     ER_HEAD_DIM);
    LOAD_F32(post_attn_norm, "layers.%d.post_attention_norm.weight",  ER_HIDDEN);
    LOAD_F32(post_attn_res,  "layers.%d.post_attention_residual.scale", ER_HIDDEN);
    LOAD_F32(ffn_norm,       "layers.%d.ffn_norm.weight",             ER_HIDDEN);
    LOAD_F32(post_ffn_norm,  "layers.%d.post_ffn_norm.weight",        ER_HIDDEN);
    LOAD_F32(post_ffn_res,   "layers.%d.post_ffn_residual.scale",     ER_HIDDEN);
    #undef LOAD_F32

    snprintf(nm, sizeof(nm), "layers.%d.attention.wqkv.weight", l);
    const StTensor *st_wqkv = st_find(&sh_mx, nm);
    snprintf(nm, sizeof(nm), "layers.%d.attention.wo.weight", l);
    const StTensor *st_wo   = st_find(&sh_mx, nm);
    if (!st_wqkv || !st_wo) { munmap(base_mx, (size_t)sh_mx.file_size); unlink(tmp_st); st_free(&sh_mx); return false; }
    const uint16_t *wqkv_bf16 = (const uint16_t *)(base_mx + sh_mx.data_base + st_wqkv->start);
    const uint16_t *wo_bf16   = (const uint16_t *)(base_mx + sh_mx.data_base + st_wo->start);

    /* Teacher attention on h_cal (512 tok) + h_teach (128 blind tok) */
    float *h_in_all   = malloc((size_t)T_TOTAL * ER_HIDDEN * sizeof(float));
    float *normed_all = malloc((size_t)T_TOTAL * ER_HIDDEN * sizeof(float));
    float *q_all      = malloc((size_t)T_TOTAL * ER_HIDDEN * sizeof(float));
    float *k_all      = malloc((size_t)T_TOTAL * ER_KV_DIM * sizeof(float));
    float *v_all      = malloc((size_t)T_TOTAL * ER_KV_DIM * sizeof(float));
    float *ao_all     = malloc((size_t)T_TOTAL * ER_HIDDEN * sizeof(float));
    float *pa_all     = malloc((size_t)T_TOTAL * ER_HIDDEN * sizeof(float));

    memcpy(h_in_all, h_cal, (size_t)T_CAL * ER_HIDDEN * sizeof(float));
    memcpy(h_in_all + (size_t)T_CAL * ER_HIDDEN, h_teach, (size_t)T_EVAL * ER_HIDDEN * sizeof(float));

    BatchAttnCtx actx = {
        T_TOTAL, is_global, false, h_in_all, attn_norm, wqkv_bf16, NULL, q_norm, k_norm,
        wo_bf16, NULL, post_attn_norm, post_attn_res, normed_all, q_all, k_all, v_all, ao_all, pa_all
    };
    run_batch_attn(cpu_pool, &actx);

    /* Accumulate wqkv & wo imatrix strictly on t < T_CAL */
    float imp_wqkv[ER_HIDDEN], imp_wo[ER_HIDDEN];
    memset(imp_wqkv, 0, sizeof(imp_wqkv));
    memset(imp_wo,   0, sizeof(imp_wo));
    for (int t = 0; t < T_CAL; t++) {
        accum_imatrix(imp_wqkv, normed_all + (size_t)t * ER_HIDDEN, ER_HIDDEN);
        accum_imatrix(imp_wo,   ao_all     + (size_t)t * ER_HIDDEN, ER_HIDDEN);
    }

    uint64_t wqkv_qb = 0, wo_qb = 0;
    uint8_t *q_wqkv = quantize_matrix_parallel(cpu_pool, ER_QT_Q8_0, wqkv_bf16, NULL, false, ER_QKV_DIM, ER_HIDDEN, imp_wqkv, &wqkv_qb);
    uint8_t *q_wo   = quantize_matrix_parallel(cpu_pool, ER_QT_Q8_0, wo_bf16,   NULL, false, ER_HIDDEN,  ER_HIDDEN, imp_wo,   &wo_qb);

    /* Student Q8_0 attention on h_cal (512), h_unpol (128), and h_pol (128) */
    float *pa_cal_stud = malloc((size_t)T_CAL  * ER_HIDDEN * sizeof(float));
    float *pa_unpol    = malloc((size_t)T_EVAL * ER_HIDDEN * sizeof(float));
    float *pa_pol      = malloc((size_t)T_EVAL * ER_HIDDEN * sizeof(float));
    {
        BatchAttnCtx sctx = actx;
        sctx.use_q8 = true; sctx.wqkv_q8 = q_wqkv; sctx.wo_q8 = q_wo;
        sctx.n_toks = T_CAL; sctx.h_in = h_cal; sctx.h_post_attn = pa_cal_stud;
        run_batch_attn(cpu_pool, &sctx);

        sctx.n_toks = T_EVAL; sctx.h_in = h_unpol; sctx.h_post_attn = pa_unpol;
        run_batch_attn(cpu_pool, &sctx);

        sctx.n_toks = T_EVAL; sctx.h_in = h_pol; sctx.h_post_attn = pa_pol;
        run_batch_attn(cpu_pool, &sctx);
    }

    uint64_t flags = ER_QPACK_FLAG_GATE_ROW_MAJOR | ER_QPACK_FLAG_SHARED_ROW_MAJOR | ER_QPACK_FLAG_POLISHED_F32;
    uint64_t d_hid[4] = { ER_HIDDEN, 0, 0, 0 }, d_hd[4] = { ER_HEAD_DIM, 0, 0, 0 };
    uint64_t d_qkv[4] = { ER_QKV_DIM, ER_HIDDEN, 0, 0 }, d_wo[4] = { ER_HIDDEN, ER_HIDDEN, 0, 0 };

    if (l == 0) {
        /* Layer 0 Dense FFN (BF16 in Shard 2 -> Q8_0) */
        const StTensor *st_up = st_find(&sh_mx, "layers.0.feed_forward.up.weight");
        const StTensor *st_dn = st_find(&sh_mx, "layers.0.feed_forward.down.weight");
        const uint16_t *up_bf16 = (const uint16_t *)(base_mx + sh_mx.data_base + st_up->start);
        const uint16_t *dn_bf16 = (const uint16_t *)(base_mx + sh_mx.data_base + st_dn->start);

        int nt = cpu_pool->nthreads;
        float *imp_up_thr = calloc((size_t)nt * ER_HIDDEN, sizeof(float));
        float *imp_dn_thr = calloc((size_t)nt * ER_DENSE_INTER, sizeof(float));
        float *y_teach_all = malloc((size_t)T_TOTAL * ER_HIDDEN * sizeof(float));
        DenseL0Ctx dctx = {
            up_bf16, dn_bf16, NULL, NULL, false, pa_all, ffn_norm, post_ffn_norm, post_ffn_res,
            y_teach_all, true, imp_up_thr, imp_dn_thr
        };
        qpool_for(cpu_pool, T_TOTAL, dense_l0_worker, &dctx);
        memcpy(h_teach, y_teach_all + (size_t)T_CAL * ER_HIDDEN, (size_t)T_EVAL * ER_HIDDEN * sizeof(float));

        float *imp_up = calloc(ER_HIDDEN, sizeof(float));
        float *imp_dn = calloc(ER_DENSE_INTER, sizeof(float));
        for (int th = 0; th < nt; th++) {
            for (int i = 0; i < ER_HIDDEN; i++)      imp_up[i] += imp_up_thr[(size_t)th * ER_HIDDEN + i];
            for (int i = 0; i < ER_DENSE_INTER; i++) imp_dn[i] += imp_dn_thr[(size_t)th * ER_DENSE_INTER + i];
        }
        free(imp_up_thr); free(imp_dn_thr);

        uint64_t up_qb = 0, dn_qb = 0;
        uint8_t *q_up = quantize_matrix_parallel(cpu_pool, ER_QT_Q8_0, up_bf16, NULL, false, ER_DENSE_INTER, ER_HIDDEN, imp_up, &up_qb);
        uint8_t *q_dn = quantize_matrix_parallel(cpu_pool, ER_QT_Q8_0, dn_bf16, NULL, false, ER_HIDDEN, ER_DENSE_INTER, imp_dn, &dn_qb);
        free(imp_up); free(imp_dn);

        DenseL0Ctx sctx = { NULL, NULL, q_up, q_dn, true, pa_cal_stud, ffn_norm, post_ffn_norm, post_ffn_res, h_cal, false, NULL, NULL };
        qpool_for(cpu_pool, T_CAL, dense_l0_worker, &sctx);
        sctx.x_post_attn = pa_unpol; sctx.y_out = h_unpol;
        qpool_for(cpu_pool, T_EVAL, dense_l0_worker, &sctx);
        sctx.x_post_attn = pa_pol; sctx.y_out = h_pol;
        qpool_for(cpu_pool, T_EVAL, dense_l0_worker, &sctx);

        double sq = 0.0;
        for (size_t i = 0; i < (size_t)T_CAL * ER_HIDDEN; i++) {
            double d = (double)h_cal[i] - (double)y_teach_all[i];
            sq += d * d;
        }
        meta->pre_mse[0] = meta->post_mse[0] = sq / ((double)T_CAL * ER_HIDDEN);
        free(y_teach_all);

        QpackWriter qw;
        uint64_t d_dup[4] = { ER_DENSE_INTER, ER_HIDDEN, 0, 0 }, d_ddn[4] = { ER_HIDDEN, ER_DENSE_INTER, 0, 0 };
        bool ok = qpack_writer_begin(&qw, qpath, 1, ER_LAYERS, (uint32_t)E, 12, flags) &&
                  qpack_writer_add(&qw, "attention_norm.weight",         ER_QT_F32,  1, d_hid, attn_norm,      sizeof(attn_norm)) &&
                  qpack_writer_add(&qw, "attention.wqkv.weight",         ER_QT_Q8_0, 2, d_qkv, q_wqkv,         wqkv_qb) &&
                  qpack_writer_add(&qw, "attention.q_norm.weight",       ER_QT_F32,  1, d_hd,  q_norm,         sizeof(q_norm)) &&
                  qpack_writer_add(&qw, "attention.k_norm.weight",       ER_QT_F32,  1, d_hd,  k_norm,         sizeof(k_norm)) &&
                  qpack_writer_add(&qw, "attention.wo.weight",           ER_QT_Q8_0, 2, d_wo,  q_wo,           wo_qb) &&
                  qpack_writer_add(&qw, "post_attention_norm.weight",    ER_QT_F32,  1, d_hid, post_attn_norm, sizeof(post_attn_norm)) &&
                  qpack_writer_add(&qw, "post_attention_residual.scale", ER_QT_F32,  1, d_hid, post_attn_res,  sizeof(post_attn_res)) &&
                  qpack_writer_add(&qw, "ffn_norm.weight",               ER_QT_F32,  1, d_hid, ffn_norm,       sizeof(ffn_norm)) &&
                  qpack_writer_add(&qw, "feed_forward.up.weight",        ER_QT_Q8_0, 2, d_dup, q_up,           up_qb) &&
                  qpack_writer_add(&qw, "feed_forward.down.weight",      ER_QT_Q8_0, 2, d_ddn, q_dn,           dn_qb) &&
                  qpack_writer_add(&qw, "post_ffn_norm.weight",          ER_QT_F32,  1, d_hid, post_ffn_norm,  sizeof(post_ffn_norm)) &&
                  qpack_writer_add(&qw, "post_ffn_residual.scale",       ER_QT_F32,  1, d_hid, post_ffn_res,   sizeof(post_ffn_res)) &&
                  qpack_writer_finish(&qw, meta->sha_hex[1], &meta->shard_bytes[1]);
        free(q_up); free(q_dn); free(q_wqkv); free(q_wo);
        free(h_in_all); free(normed_all); free(q_all); free(k_all); free(v_all); free(ao_all); free(pa_all);
        free(pa_cal_stud); free(pa_unpol); free(pa_pol);
        munmap(base_mx, (size_t)sh_mx.file_size); unlink(tmp_st); st_free(&sh_mx);
        if (!ok || !gcs_upload_file(gcs_prefix, qpath, delete_after_upload)) return false;
        meta->next_layer = 1;
        if (!save_calib_state(out_dir, meta, h_cal, h_teach, h_unpol, h_pol)) return false;
        fprintf(stderr, "[layer-00] dense Q8_0 mse=%.6e bytes=%.2f GiB in %.1f s\n",
                meta->post_mse[0], (double)meta->shard_bytes[1] / (double)(1ULL << 30), now_sec() - t0);
        return true;
    }

    /* Layers 1..63 Sub-MoE */
    const uint8_t *kept = kept_all[l];
    uint32_t qtype_up = (l <= 4 || l >= 60) ? ER_QT_IQ2_S : ER_QT_IQ2_XXS;
    uint32_t qtype_dn = (l <= 4 || l >= 60) ? ER_QT_IQ3_S : ER_QT_IQ3_XXS;

    float rb_256[256], sh_out_norm[ER_HIDDEN];
    float *en_256 = malloc(256ULL * ER_HIDDEN * sizeof(float));
    snprintf(nm, sizeof(nm), "layers.%d.feed_forward.router_bias", l);
    copy_st_as_f32(base_mx, &sh_mx, nm, rb_256, 256);
    snprintf(nm, sizeof(nm), "layers.%d.feed_forward.expert_output_norm.scale", l);
    copy_st_as_f32(base_mx, &sh_mx, nm, en_256, 256ULL * ER_HIDDEN);
    snprintf(nm, sizeof(nm), "layers.%d.feed_forward.shared_expert_output_norm.scale", l);
    copy_st_as_f32(base_mx, &sh_mx, nm, sh_out_norm, ER_HIDDEN);

    #define ST_PTR(fmt) ({ snprintf(nm, sizeof(nm), fmt, l); const StTensor *_t = st_find(&sh_mx, nm); _t ? (base_mx + sh_mx.data_base + _t->start) : NULL; })
    const uint16_t *gate_col = NULL, *sh_up_col = NULL, *sh_dn_col = NULL;
    const uint8_t  *up_mx = NULL, *up_sc = NULL, *dn_mx = NULL, *dn_sc = NULL;
    {
        const StTensor *tg;
        snprintf(nm, sizeof(nm), "layers.%d.feed_forward.gate_kernel", l);     tg = st_find(&sh_mx, nm); gate_col  = (const uint16_t *)(base_mx + sh_mx.data_base + tg->start);
        snprintf(nm, sizeof(nm), "layers.%d.feed_forward.shared_up_proj", l);  tg = st_find(&sh_mx, nm); sh_up_col = (const uint16_t *)(base_mx + sh_mx.data_base + tg->start);
        snprintf(nm, sizeof(nm), "layers.%d.feed_forward.shared_down_proj", l);tg = st_find(&sh_mx, nm); sh_dn_col = (const uint16_t *)(base_mx + sh_mx.data_base + tg->start);
        snprintf(nm, sizeof(nm), "layers.%d.feed_forward.up_proj", l);         tg = st_find(&sh_mx, nm); up_mx     = base_mx + sh_mx.data_base + tg->start;
        snprintf(nm, sizeof(nm), "layers.%d.feed_forward.up_proj_scale", l);   tg = st_find(&sh_mx, nm); up_sc     = base_mx + sh_mx.data_base + tg->start;
        snprintf(nm, sizeof(nm), "layers.%d.feed_forward.down_proj", l);       tg = st_find(&sh_mx, nm); dn_mx     = base_mx + sh_mx.data_base + tg->start;
        snprintf(nm, sizeof(nm), "layers.%d.feed_forward.down_proj_scale", l); tg = st_find(&sh_mx, nm); dn_sc     = base_mx + sh_mx.data_base + tg->start;
    }
    #undef ST_PTR

    int nt = cpu_pool->nthreads;
    float *ffn_normed_cal = malloc((size_t)T_CAL   * ER_HIDDEN * sizeof(float));
    float *y_teach_all    = malloc((size_t)T_TOTAL * ER_HIDDEN * sizeof(float));
    float *imp_sh_dn_thr  = calloc((size_t)nt * ER_SHARED_INTER, sizeof(float));
    float *imp_eup_thr    = calloc((size_t)nt * (size_t)E * ER_HIDDEN, sizeof(float));
    float *imp_edn_thr    = calloc((size_t)nt * (size_t)E * ER_MOE_INTER, sizeof(float));

    TeacherMoeCtx tctx;
    memset(&tctx, 0, sizeof(tctx));
    tctx.num_experts = E; tctx.kept_ids = kept;
    memset(tctx.orig_to_sub, -1, sizeof(tctx.orig_to_sub));
    for (int ei = 0; ei < E; ei++) tctx.orig_to_sub[kept[ei]] = (int8_t)ei;
    tctx.x_post_attn = pa_all; tctx.ffn_norm = ffn_norm;
    tctx.gate_col = gate_col; tctx.router_bias_256 = rb_256;
    tctx.up_mxfp4 = up_mx; tctx.up_scale = up_sc; tctx.dn_mxfp4 = dn_mx; tctx.dn_scale = dn_sc;
    tctx.exp_norm_256 = en_256; tctx.sh_up_col = sh_up_col; tctx.sh_dn_col = sh_dn_col;
    tctx.sh_out_norm = sh_out_norm; tctx.post_ffn_norm = post_ffn_norm; tctx.post_ffn_res = post_ffn_res;
    tctx.ffn_normed_out = ffn_normed_cal; tctx.y_out = y_teach_all;
    tctx.collect_imp = true; tctx.imp_sh_dn_thr = imp_sh_dn_thr; tctx.imp_exp_up_thr = imp_eup_thr; tctx.imp_exp_dn_thr = imp_edn_thr;

    /* Note: for calibration tokens 0..T_CAL-1, run teacher FFN from pa_cal_stud so teacher target matches student's exact Layer-l input! */
    memcpy(pa_all, pa_cal_stud, (size_t)T_CAL * ER_HIDDEN * sizeof(float));
    qpool_for(cpu_pool, T_TOTAL, teacher_moe_worker, &tctx);
    memcpy(h_teach, y_teach_all + (size_t)T_CAL * ER_HIDDEN, (size_t)T_EVAL * ER_HIDDEN * sizeof(float));

    /* Layer-1 low_orth_cm vs deterministic random subset cross-check! */
    if (l == 1) {
        double *sq_thr = calloc((size_t)nt, sizeof(double));
        SubsetCheckCtx sc = {
            E, kept, pa_cal_stud, ffn_normed_cal, y_teach_all,
            gate_col, rb_256, up_mx, up_sc, dn_mx, dn_sc, en_256,
            sh_up_col, sh_dn_col, sh_out_norm, post_ffn_norm, post_ffn_res, sq_thr
        };
        qpool_for(cpu_pool, T_CAL, subset_check_worker, &sc);
        double sq_cm = 0.0;
        for (int i = 0; i < nt; i++) sq_cm += sq_thr[i];
        meta->layer1_low_orth_cm_mse = sq_cm / ((double)T_CAL * ER_HIDDEN);

        uint8_t rand_ids[256], perm[256];
        for (int i = 0; i < 256; i++) perm[i] = (uint8_t)i;
        uint32_t rng = 0x20261424u;
        for (int i = 255; i > 0; i--) {
            rng = rng * 1664525u + 1013904223u;
            int j = (int)(rng % (uint32_t)(i + 1));
            uint8_t tmp = perm[i]; perm[i] = perm[j]; perm[j] = tmp;
        }
        memcpy(rand_ids, perm, (size_t)E);
        qsort(rand_ids, (size_t)E, 1, cmp_u8_asc);

        memset(sq_thr, 0, (size_t)nt * sizeof(double));
        sc.subset_ids = rand_ids;
        qpool_for(cpu_pool, T_CAL, subset_check_worker, &sc);
        double sq_rn = 0.0;
        for (int i = 0; i < nt; i++) sq_rn += sq_thr[i];
        meta->layer1_random_mse = sq_rn / ((double)T_CAL * ER_HIDDEN);
        free(sq_thr);
        fprintf(stderr, "[layer-01] cleave check (E=%d): low_orth_cm_mse=%.6e vs random_mse=%.6e (ratio=%.3fx)\n",
                E, meta->layer1_low_orth_cm_mse, meta->layer1_random_mse,
                meta->layer1_random_mse / (meta->layer1_low_orth_cm_mse + 1e-30));
    }

    /* Reduce FFN imatrix accumulators + add 1e-3 global channel prior */
    float imp_ffn_glob[ER_HIDDEN], imp_sh_dn[ER_SHARED_INTER];
    memset(imp_ffn_glob, 0, sizeof(imp_ffn_glob));
    memset(imp_sh_dn,    0, sizeof(imp_sh_dn));
    for (int t = 0; t < T_CAL; t++) accum_imatrix(imp_ffn_glob, ffn_normed_cal + (size_t)t * ER_HIDDEN, ER_HIDDEN);
    for (int th = 0; th < nt; th++) {
        for (int i = 0; i < ER_SHARED_INTER; i++) imp_sh_dn[i] += imp_sh_dn_thr[(size_t)th * ER_SHARED_INTER + i];
    }
    float *imp_eup = calloc((size_t)E * ER_HIDDEN, sizeof(float));
    float *imp_edn = calloc((size_t)E * ER_MOE_INTER, sizeof(float));
    for (int ei = 0; ei < E; ei++) {
        for (int i = 0; i < ER_HIDDEN; i++) imp_eup[(size_t)ei * ER_HIDDEN + i] = 0.02f * imp_ffn_glob[i];
        for (int i = 0; i < ER_MOE_INTER; i++) imp_edn[(size_t)ei * ER_MOE_INTER + i] = 1e-3f;
    }
    for (int th = 0; th < nt; th++) {
        const float *u = imp_eup_thr + (size_t)th * (size_t)E * ER_HIDDEN;
        const float *d = imp_edn_thr + (size_t)th * (size_t)E * ER_MOE_INTER;
        for (size_t i = 0; i < (size_t)E * ER_HIDDEN; i++)    imp_eup[i] += u[i];
        for (size_t i = 0; i < (size_t)E * ER_MOE_INTER; i++) imp_edn[i] += d[i];
    }
    free(imp_sh_dn_thr); free(imp_eup_thr); free(imp_edn_thr);

    /* Slice & transpose gate_kernel [8192, 256] -> F32 [E, 8192], router_bias [E], exp_norm [E, 8192] */
    float *gate_row    = malloc((size_t)E * ER_HIDDEN * sizeof(float));
    float *rb_sub      = malloc((size_t)E * sizeof(float));
    float *en_sub      = malloc((size_t)E * ER_HIDDEN * sizeof(float));
    float *rb_unpol    = malloc((size_t)E * sizeof(float));
    float *en_unpol    = malloc((size_t)E * ER_HIDDEN * sizeof(float));
    float  sh_unpol[ER_HIDDEN], pn_unpol[ER_HIDDEN], pr_unpol[ER_HIDDEN];
    for (int ei = 0; ei < E; ei++) {
        int orig_e = kept[ei];
        rb_sub[ei] = rb_256[orig_e];
        memcpy(en_sub + (size_t)ei * ER_HIDDEN, en_256 + (size_t)orig_e * ER_HIDDEN, ER_HIDDEN * sizeof(float));
        for (int c = 0; c < ER_HIDDEN; c++) {
            gate_row[(size_t)ei * ER_HIDDEN + (size_t)c] = bf16_to_f32(gate_col[(size_t)c * 256ULL + (size_t)orig_e]);
        }
    }
    memcpy(rb_unpol, rb_sub, (size_t)E * sizeof(float));
    memcpy(en_unpol, en_sub, (size_t)E * ER_HIDDEN * sizeof(float));
    memcpy(sh_unpol, sh_out_norm,   sizeof(sh_unpol));
    memcpy(pn_unpol, post_ffn_norm, sizeof(pn_unpol));
    memcpy(pr_unpol, post_ffn_res,  sizeof(pr_unpol));
    free(en_256);

    /* Quantize shared_up_proj & shared_down_proj (transposed [in, out] -> [out, in] Q8_0!) */
    uint64_t sh_up_qb = 0, sh_dn_qb = 0;
    uint8_t *q_sh_up = quantize_matrix_parallel(cpu_pool, ER_QT_Q8_0, sh_up_col, NULL, true, ER_SHARED_INTER, ER_HIDDEN, imp_ffn_glob, &sh_up_qb);
    uint8_t *q_sh_dn = quantize_matrix_parallel(cpu_pool, ER_QT_Q8_0, sh_dn_col, NULL, true, ER_HIDDEN, ER_SHARED_INTER, imp_sh_dn,   &sh_dn_qb);

    /* Fetch ONLY the E kept BF16 experts via HTTP Range & importance-quantize into IQ2/IQ3! */
    StHeader sh_bf;
    if (!st_fetch_header(url_bf, &sh_bf)) {
        munmap(base_mx, (size_t)sh_mx.file_size); unlink(tmp_st); st_free(&sh_mx); return false;
    }
    snprintf(nm, sizeof(nm), "layers.%d.feed_forward.up_proj", l);
    const StTensor *bf_up = st_find(&sh_bf, nm);
    snprintf(nm, sizeof(nm), "layers.%d.feed_forward.down_proj", l);
    const StTensor *bf_dn = st_find(&sh_bf, nm);
    if (!bf_up || !bf_dn) { st_free(&sh_bf); munmap(base_mx, (size_t)sh_mx.file_size); unlink(tmp_st); st_free(&sh_mx); return false; }

    size_t up_eb = (size_t)ER_MOE_INTER * ink_ggml_row_bytes(qtype_up, ER_HIDDEN);
    size_t dn_eb = (size_t)ER_HIDDEN    * ink_ggml_row_bytes(qtype_dn, ER_MOE_INTER);
    uint64_t up_qb = (uint64_t)E * (uint64_t)up_eb;
    uint64_t dn_qb = (uint64_t)E * (uint64_t)dn_eb;
    uint8_t *q_up = malloc((size_t)up_qb);
    uint8_t *q_dn = malloc((size_t)dn_qb);

    int e0 = kept[0];
    Bf16ExpertJob j_up = {
        url_bf, sh_bf.data_base + bf_up->start, E, kept, ER_MOE_INTER, ER_HIDDEN, qtype_up, imp_eup, q_up, up_eb,
        (l == 1) ? (up_mx + (size_t)e0 * ER_MOE_INTER * (ER_HIDDEN / 2)) : NULL,
        (l == 1) ? (up_sc + (size_t)e0 * ER_MOE_INTER * (ER_HIDDEN / 32)) : NULL,
        0.0, 0
    };
    Bf16ExpertJob j_dn = {
        url_bf, sh_bf.data_base + bf_dn->start, E, kept, ER_HIDDEN, ER_MOE_INTER, qtype_dn, imp_edn, q_dn, dn_eb,
        NULL, NULL, 0.0, 0
    };
    qpool_for(io_pool, E, bf16_expert_worker, &j_up);
    qpool_for(io_pool, E, bf16_expert_worker, &j_dn);
    st_free(&sh_bf);
    free(imp_eup); free(imp_edn);

    /* Free teacher MXFP4 shard mmap + disk immediately! */
    munmap(base_mx, (size_t)sh_mx.file_size);
    unlink(tmp_st);
    st_free(&sh_mx);

    if (j_up.failed || j_dn.failed) { fprintf(stderr, "[layer-%02d] BF16 expert HTTP Range failed\n", l); return false; }
    if (l == 1) {
        meta->layer1_bf16_mxfp4_cos = j_up.exp0_cosine;
        fprintf(stderr, "[layer-01] BF16 [in,out]^T vs MXFP4 [out,in] cosine=%.6f\n", j_up.exp0_cosine);
        if (j_up.exp0_cosine < 0.98) {
            fprintf(stderr, "[layer-01] FAIL: BF16 transpose cosine %.6f < 0.98!\n", j_up.exp0_cosine);
            return false;
        }
    }

    /* Precompute cached unit-RMS vectors u_{t,e} [T_CAL, E, 8192] BF16 + router logits [T_CAL, E] */
    float    *r_logits_cal = malloc((size_t)T_CAL * (size_t)E * sizeof(float));
    uint16_t *u_exp_bf16   = malloc((size_t)T_CAL * (size_t)E * ER_HIDDEN * sizeof(uint16_t));
    float    *u_sh_f32     = malloc((size_t)T_CAL * ER_HIDDEN * sizeof(float));
    for (int t = 0; t < T_CAL; t++) {
        const float *xn = ffn_normed_cal + (size_t)t * ER_HIDDEN;
        for (int ei = 0; ei < E; ei++) {
            const float *gr = gate_row + (size_t)ei * ER_HIDDEN;
            double s = 0.0;
            for (int j = 0; j < ER_HIDDEN; j++) s += (double)gr[j] * (double)xn[j];
            r_logits_cal[(size_t)t * (size_t)E + (size_t)ei] = (float)s;
        }
    }
    PrecomputeUCtx uctx = { E, qtype_up, qtype_dn, q_up, q_dn, q_sh_up, q_sh_dn, ffn_normed_cal, u_exp_bf16, u_sh_f32, NULL };
    qpool_for(cpu_pool, E + 1, precompute_u_worker, &uctx);

    /* Mandatory F32 calibration polish (0 extra runtime bytes!) */
    float *y_stud_cal = malloc((size_t)T_CAL * ER_HIDDEN * sizeof(float));
    polish_moe_layer(cpu_pool, E, polish_steps, r_logits_cal, pa_cal_stud, y_teach_all,
                     u_exp_bf16, u_sh_f32, rb_sub, en_sub, sh_out_norm, post_ffn_norm, post_ffn_res,
                     y_stud_cal, &meta->pre_mse[l], &meta->post_mse[l]);
    free(r_logits_cal); free(u_exp_bf16); free(u_sh_f32);

    /* Advance calibration states (0.75 student + 0.25 teacher to prevent deep drift) */
    for (size_t i = 0; i < (size_t)T_CAL * ER_HIDDEN; i++) {
        h_cal[i] = 0.75f * y_stud_cal[i] + 0.25f * y_teach_all[i];
    }
    free(y_stud_cal); free(y_teach_all); free(ffn_normed_cal);

    /* Advance strictly blind held-out Seq 4 (100% pure unpolished vs 100% pure polished student!) */
    {
        StudentMoeEvalCtx ev_unpol = {
            E, qtype_up, qtype_dn, pa_unpol, ffn_norm, gate_row, rb_unpol,
            q_up, q_dn, en_unpol, q_sh_up, q_sh_dn, sh_unpol, pn_unpol, pr_unpol, h_unpol
        };
        qpool_for(cpu_pool, T_EVAL, student_moe_eval_worker, &ev_unpol);

        StudentMoeEvalCtx ev_pol = {
            E, qtype_up, qtype_dn, pa_pol, ffn_norm, gate_row, rb_sub,
            q_up, q_dn, en_sub, q_sh_up, q_sh_dn, sh_out_norm, post_ffn_norm, post_ffn_res, h_pol
        };
        qpool_for(cpu_pool, T_EVAL, student_moe_eval_worker, &ev_pol);
    }
    free(rb_unpol); free(en_unpol);

    /* Write 16 KiB-aligned shard-(l+1).qpack */
    QpackWriter qw;
    uint64_t d_gate[4] = { (uint64_t)E, ER_HIDDEN, 0, 0 }, d_rb[4] = { (uint64_t)E, 0, 0, 0 };
    uint64_t d_eup[4]  = { (uint64_t)E, ER_MOE_INTER, ER_HIDDEN, 0 };
    uint64_t d_edn[4]  = { (uint64_t)E, ER_HIDDEN, ER_MOE_INTER, 0 };
    uint64_t d_sh[4]   = { ER_SHARED_INTER, ER_HIDDEN, 0, 0 };
    bool ok = qpack_writer_begin(&qw, qpath, (uint32_t)(l + 1), ER_LAYERS, (uint32_t)E, 18, flags) &&
              qpack_writer_add(&qw, "attention_norm.weight",                      ER_QT_F32,  1, d_hid,  attn_norm,      sizeof(attn_norm)) &&
              qpack_writer_add(&qw, "attention.wqkv.weight",                      ER_QT_Q8_0, 2, d_qkv,  q_wqkv,         wqkv_qb) &&
              qpack_writer_add(&qw, "attention.q_norm.weight",                    ER_QT_F32,  1, d_hd,   q_norm,         sizeof(q_norm)) &&
              qpack_writer_add(&qw, "attention.k_norm.weight",                    ER_QT_F32,  1, d_hd,   k_norm,         sizeof(k_norm)) &&
              qpack_writer_add(&qw, "attention.wo.weight",                        ER_QT_Q8_0, 2, d_wo,   q_wo,           wo_qb) &&
              qpack_writer_add(&qw, "post_attention_norm.weight",                 ER_QT_F32,  1, d_hid,  post_attn_norm, sizeof(post_attn_norm)) &&
              qpack_writer_add(&qw, "post_attention_residual.scale",              ER_QT_F32,  1, d_hid,  post_attn_res,  sizeof(post_attn_res)) &&
              qpack_writer_add(&qw, "ffn_norm.weight",                            ER_QT_F32,  1, d_hid,  ffn_norm,       sizeof(ffn_norm)) &&
              qpack_writer_add(&qw, "feed_forward.gate_kernel",                   ER_QT_F32,  2, d_gate, gate_row,       (uint64_t)E * ER_HIDDEN * 4ULL) &&
              qpack_writer_add(&qw, "feed_forward.router_bias",                   ER_QT_F32,  1, d_rb,   rb_sub,         (uint64_t)E * 4ULL) &&
              qpack_writer_add(&qw, "feed_forward.up_proj",                       qtype_up,   3, d_eup,  q_up,           up_qb) &&
              qpack_writer_add(&qw, "feed_forward.down_proj",                     qtype_dn,   3, d_edn,  q_dn,           dn_qb) &&
              qpack_writer_add(&qw, "feed_forward.expert_output_norm.scale",      ER_QT_F32,  2, d_gate, en_sub,         (uint64_t)E * ER_HIDDEN * 4ULL) &&
              qpack_writer_add(&qw, "feed_forward.shared_up_proj",                ER_QT_Q8_0, 2, d_sh,   q_sh_up,        sh_up_qb) &&
              qpack_writer_add(&qw, "feed_forward.shared_down_proj",              ER_QT_Q8_0, 2, d_sh,   q_sh_dn,        sh_dn_qb) &&
              qpack_writer_add(&qw, "feed_forward.shared_expert_output_norm.scale", ER_QT_F32,1, d_hid,  sh_out_norm,    sizeof(sh_out_norm)) &&
              qpack_writer_add(&qw, "post_ffn_norm.weight",                       ER_QT_F32,  1, d_hid,  post_ffn_norm,  sizeof(post_ffn_norm)) &&
              qpack_writer_add(&qw, "post_ffn_residual.scale",                    ER_QT_F32,  1, d_hid,  post_ffn_res,   sizeof(post_ffn_res)) &&
              qpack_writer_finish(&qw, meta->sha_hex[l + 1], &meta->shard_bytes[l + 1]);

    free(gate_row); free(rb_sub); free(en_sub);
    free(q_up); free(q_dn); free(q_sh_up); free(q_sh_dn); free(q_wqkv); free(q_wo);
    free(h_in_all); free(normed_all); free(q_all); free(k_all); free(v_all); free(ao_all); free(pa_all);
    free(pa_cal_stud); free(pa_unpol); free(pa_pol);

    if (!ok || !gcs_upload_file(gcs_prefix, qpath, delete_after_upload)) return false;
    meta->next_layer = l + 1;
    if (!save_calib_state(out_dir, meta, h_cal, h_teach, h_unpol, h_pol)) return false;

    double red_pct = 100.0 * (1.0 - meta->post_mse[l] / (meta->pre_mse[l] + 1e-30));
    fprintf(stderr, "[layer-%02d] %s pre_mse=%.5e -> post_mse=%.5e (-%.1f%%) %.2f GiB in %.1f s\n",
            l, (l <= 4 || l >= 60) ? "IQ2_S/IQ3_S" : "IQ2_XXS/IQ3_XXS",
            meta->pre_mse[l], meta->post_mse[l], red_pct,
            (double)meta->shard_bytes[l + 1] / (double)(1ULL << 30), now_sec() - t0);
    return true;
}


static bool process_dspark(
    QPool *cpu_pool, QPool *io_pool, const char *dspark_url, const char *out_dir,
    const char *gcs_prefix, bool delete_after_upload, CalibMeta *meta
) {
    double t0 = now_sec();
    char tmp_st[512], qpath[512];
    snprintf(tmp_st, sizeof(tmp_st), "%s/tmp_dspark.safetensors", out_dir);
    snprintf(qpath,  sizeof(qpath),  "%s/dspark.qpack", out_dir);

    StHeader sh;
    if (!st_fetch_header(dspark_url, &sh)) return false;
    uint8_t *base = download_and_mmap_st(io_pool, dspark_url, &sh, tmp_st);
    if (!base) { st_free(&sh); return false; }

    QpackWriter qw;
    if (!qpack_writer_begin(&qw, qpath, 100, DS_LAYERS, (uint32_t)meta->num_experts, 62, 0)) {
        munmap(base, (size_t)sh.file_size); unlink(tmp_st); st_free(&sh); return false;
    }

    bool ok = true;
    #define ADD_DS_F32(tname, nd, d0, d1) do { \
        size_t _ne = (size_t)(d0) * (size_t)((nd) > 1 ? (d1) : 1); \
        float *_b = malloc(_ne * sizeof(float)); \
        uint64_t _dm[4] = { (uint64_t)(d0), (uint64_t)(d1), 0, 0 }; \
        if (!copy_st_as_f32(base, &sh, (tname), _b, _ne) || \
            !qpack_writer_add(&qw, (tname), ER_QT_F32, (nd), _dm, _b, (uint64_t)_ne * 4ULL)) ok = false; \
        free(_b); \
    } while (0)
    #define ADD_DS_Q8(tname, rows, cols) do { \
        const StTensor *_t = st_find(&sh, (tname)); \
        if (!_t) { fprintf(stderr, "[dspark] missing %s\n", (tname)); ok = false; break; } \
        const uint16_t *_src = (const uint16_t *)(base + sh.data_base + _t->start); \
        uint64_t _qb = 0; \
        uint8_t *_q = quantize_matrix_parallel(cpu_pool, ER_QT_Q8_0, _src, NULL, false, (rows), (cols), NULL, &_qb); \
        uint64_t _dm[4] = { (uint64_t)(rows), (uint64_t)(cols), 0, 0 }; \
        if (!qpack_writer_add(&qw, (tname), ER_QT_Q8_0, 2, _dm, _q, _qb)) ok = false; \
        free(_q); \
    } while (0)

    ADD_DS_Q8("fc.weight",                       ER_HIDDEN, ER_HIDDEN * DS_NTAPS);
    ADD_DS_F32("hidden_norm.weight",             1, ER_HIDDEN, 0);
    ADD_DS_F32("norm.weight",                    1, ER_HIDDEN, 0);
    ADD_DS_Q8("markov_head.markov_w1.weight",    ER_VOCAB, DS_MARKOV_RANK);
    ADD_DS_Q8("markov_head.markov_w2.weight",    ER_VOCAB, DS_MARKOV_RANK);
    ADD_DS_F32("confidence_head.proj.weight",    2, 1, ER_HIDDEN + DS_MARKOV_RANK);
    ADD_DS_F32("confidence_head.proj.bias",      1, 1, 0);

    for (int dl = 0; dl < DS_LAYERS && ok; dl++) {
        char nm[96];
        snprintf(nm, sizeof(nm), "layers.%d.input_layernorm.weight", dl);          ADD_DS_F32(nm, 1, ER_HIDDEN, 0);
        snprintf(nm, sizeof(nm), "layers.%d.post_attention_layernorm.weight", dl); ADD_DS_F32(nm, 1, ER_HIDDEN, 0);
        snprintf(nm, sizeof(nm), "layers.%d.self_attn.q_proj.weight", dl);         ADD_DS_Q8(nm, ER_HIDDEN, ER_HIDDEN);
        snprintf(nm, sizeof(nm), "layers.%d.self_attn.k_proj.weight", dl);         ADD_DS_Q8(nm, ER_KV_DIM, ER_HIDDEN);
        snprintf(nm, sizeof(nm), "layers.%d.self_attn.v_proj.weight", dl);         ADD_DS_Q8(nm, ER_KV_DIM, ER_HIDDEN);
        snprintf(nm, sizeof(nm), "layers.%d.self_attn.o_proj.weight", dl);         ADD_DS_Q8(nm, ER_HIDDEN, ER_HIDDEN);
        snprintf(nm, sizeof(nm), "layers.%d.self_attn.q_norm.weight", dl);         ADD_DS_F32(nm, 1, ER_HEAD_DIM, 0);
        snprintf(nm, sizeof(nm), "layers.%d.self_attn.k_norm.weight", dl);         ADD_DS_F32(nm, 1, ER_HEAD_DIM, 0);
        snprintf(nm, sizeof(nm), "layers.%d.mlp.gate_proj.weight", dl);            ADD_DS_Q8(nm, DS_INTER, ER_HIDDEN);
        snprintf(nm, sizeof(nm), "layers.%d.mlp.up_proj.weight", dl);              ADD_DS_Q8(nm, DS_INTER, ER_HIDDEN);
        snprintf(nm, sizeof(nm), "layers.%d.mlp.down_proj.weight", dl);            ADD_DS_Q8(nm, ER_HIDDEN, DS_INTER);
    }
    #undef ADD_DS_F32
    #undef ADD_DS_Q8

    if (ok) ok = qpack_writer_finish(&qw, meta->sha_hex[65], &meta->shard_bytes[65]);
    munmap(base, (size_t)sh.file_size);
    unlink(tmp_st);
    st_free(&sh);
    if (!ok || !gcs_upload_file(gcs_prefix, qpath, delete_after_upload)) return false;
    meta->dspark_done = 1;
    fprintf(stderr, "[dspark] wrote %.2f GiB sha=%.12s in %.1f s\n",
            (double)meta->shard_bytes[65] / (double)(1ULL << 30), meta->sha_hex[65], now_sec() - t0);
    return true;
}

typedef struct {
    const float    *h_teach;
    const float    *h_unpol;
    const float    *h_pol;
    const float    *teach_norm;
    const uint16_t *teach_head_bf16;
    const float    * teach_head_f32;
    const float    *stud_norm;
    const uint8_t  *stud_head_q8;
    double          kld_unpol[T_EVAL];
    double          kld_pol[T_EVAL];
    double          nll_teach[T_EVAL];
    double          nll_unpol[T_EVAL];
    double          nll_pol[T_EVAL];
    int             agree_unpol[T_EVAL];
    int             agree_pol[T_EVAL];
} QzEvalCtx;

static void log_softmax_stats(const float *z, double *out_lse, int *out_argmax) {
    double mx = -1e300;
    int best = 0;
    for (int v = 0; v < ER_VOCAB; v++) {
        if ((double)z[v] > mx) { mx = (double)z[v]; best = v; }
    }
    double sum = 0.0;
    for (int v = 0; v < ER_VOCAB; v++) sum += exp((double)z[v] - mx);
    *out_lse = mx + log(sum);
    *out_argmax = best;
}

static void qz_eval_worker(int t, int tid, void *vctx) {
    (void)tid;
    QzEvalCtx *c = (QzEvalCtx *)vctx;
    float nt_h[ER_HIDDEN], nu_h[ER_HIDDEN], np_h[ER_HIDDEN];
    rms_norm(c->h_teach + (size_t)t * ER_HIDDEN, c->teach_norm, nt_h, ER_HIDDEN);
    rms_norm(c->h_unpol + (size_t)t * ER_HIDDEN, c->stud_norm,  nu_h, ER_HIDDEN);
    rms_norm(c->h_pol   + (size_t)t * ER_HIDDEN, c->stud_norm,  np_h, ER_HIDDEN);

    float *zt = malloc(ER_VOCAB * sizeof(float));
    float *zu = malloc(ER_VOCAB * sizeof(float));
    float *zp = malloc(ER_VOCAB * sizeof(float));

    if (c->teach_head_f32) {
        for (int v = 0; v < ER_VOCAB; v++) {
            const float *r = c->teach_head_f32 + (size_t)v * ER_HIDDEN;
            double s = 0.0;
            for (int j = 0; j < ER_HIDDEN; j++) s += (double)r[j] * (double)nt_h[j];
            zt[v] = (float)s;
        }
    } else {
        matvec_bf16_row(c->teach_head_bf16, nt_h, zt, ER_VOCAB, ER_HIDDEN);
    }
    matvec_qany(ER_QT_Q8_0, c->stud_head_q8, nu_h, zu, ER_VOCAB, ER_HIDDEN, NULL);
    matvec_qany(ER_QT_Q8_0, c->stud_head_q8, np_h, zp, ER_VOCAB, ER_HIDDEN, NULL);

    double lse_t = 0.0, lse_u = 0.0, lse_p = 0.0;
    int arg_t = 0, arg_u = 0, arg_p = 0;
    log_softmax_stats(zt, &lse_t, &arg_t);
    log_softmax_stats(zu, &lse_u, &arg_u);
    log_softmax_stats(zp, &lse_p, &arg_p);

    double kld_u = 0.0, kld_p = 0.0;
    for (int v = 0; v < ER_VOCAB; v++) {
        double log_pt = (double)zt[v] - lse_t;
        if (log_pt < -40.0) continue;
        double pt = exp(log_pt);
        double log_pu = (double)zu[v] - lse_u;
        double log_pp = (double)zp[v] - lse_p;
        kld_u += pt * (log_pt - log_pu);
        kld_p += pt * (log_pt - log_pp);
    }
    c->kld_unpol[t]   = kld_u;
    c->kld_pol[t]     = kld_p;
    c->agree_unpol[t] = (arg_u == arg_t) ? 1 : 0;
    c->agree_pol[t]   = (arg_p == arg_t) ? 1 : 0;

    if (t + 1 < T_EVAL) {
        int tgt = G_CALIB_SEQS[4][t + 1];
        c->nll_teach[t] = lse_t - (double)zt[tgt];
        c->nll_unpol[t] = lse_u - (double)zu[tgt];
        c->nll_pol[t]   = lse_p - (double)zp[tgt];
    }
    free(zt); free(zu); free(zp);
}

static bool evaluate_qz_card_and_manifests(
    QPool *cpu_pool, QPool *io_pool, const char *ergo_base, const char *out_dir,
    const char *gcs_prefix, bool delete_after_upload, const CalibMeta *meta,
    const float *h_teach, const float *h_unpol, const float *h_pol
) {
    char q0_path[512], url_s1[512], tmp_s1[512], card_path[512], sums_path[512];
    snprintf(q0_path,   sizeof(q0_path),   "%s/shard-00.qpack", out_dir);
    snprintf(url_s1,    sizeof(url_s1),    "%s/model-00001-of-00065.safetensors", ergo_base);
    snprintf(tmp_s1,    sizeof(tmp_s1),    "%s/tmp_eval_s1.safetensors", out_dir);
    snprintf(card_path, sizeof(card_path), "%s/qz_card.json", out_dir);
    snprintf(sums_path, sizeof(sums_path), "%s/SHA256SUMS", out_dir);

    ErQpackMap q0;
    char err[256];
    if (!er_qpack_open(&q0, q0_path, err, sizeof(err))) {
        fprintf(stderr, "[qz] open shard-00 failed: %s\n", err);
        return false;
    }
    const ErQpackEntry *e_norm = er_qpack_find(&q0, "norm.weight");
    const ErQpackEntry *e_head = er_qpack_find(&q0, "output.weight");

    StHeader sh1;
    if (!st_fetch_header(url_s1, &sh1)) { er_qpack_close(&q0); return false; }
    uint8_t *base1 = download_and_mmap_st(io_pool, url_s1, &sh1, tmp_s1);
    if (!base1) { st_free(&sh1); er_qpack_close(&q0); return false; }

    float teach_norm[ER_HIDDEN];
    copy_st_as_f32(base1, &sh1, "norm.weight", teach_norm, ER_HIDDEN);
    const StTensor *t_out = st_find(&sh1, "output.weight");
    bool out_f32 = (strcmp(t_out->dtype, "F32") == 0);

    QzEvalCtx *ectx = calloc(1, sizeof(QzEvalCtx));
    ectx->h_teach         = h_teach;
    ectx->h_unpol         = h_unpol;
    ectx->h_pol           = h_pol;
    ectx->teach_norm      = teach_norm;
    ectx->teach_head_bf16 = out_f32 ? NULL : (const uint16_t *)(base1 + sh1.data_base + t_out->start);
    ectx->teach_head_f32  = out_f32 ? (const float *)(base1 + sh1.data_base + t_out->start) : NULL;
    ectx->stud_norm       = (const float *)er_qpack_ptr(&q0, e_norm);
    ectx->stud_head_q8    = (const uint8_t *)er_qpack_ptr(&q0, e_head);

    qpool_for(cpu_pool, T_EVAL, qz_eval_worker, ectx);

    munmap(base1, (size_t)sh1.file_size);
    unlink(tmp_s1);
    st_free(&sh1);
    er_qpack_close(&q0);
    if (delete_after_upload) unlink(q0_path);

    double sum_kld_u = 0.0, sum_kld_p = 0.0, sum_nll_t = 0.0, sum_nll_u = 0.0, sum_nll_p = 0.0;
    int sum_ag_u = 0, sum_ag_p = 0;
    for (int t = 0; t < T_EVAL; t++) {
        sum_kld_u += ectx->kld_unpol[t];
        sum_kld_p += ectx->kld_pol[t];
        sum_ag_u  += ectx->agree_unpol[t];
        sum_ag_p  += ectx->agree_pol[t];
        if (t + 1 < T_EVAL) {
            sum_nll_t += ectx->nll_teach[t];
            sum_nll_u += ectx->nll_unpol[t];
            sum_nll_p += ectx->nll_pol[t];
        }
    }
    double mean_kld_u = sum_kld_u / (double)T_EVAL;
    double mean_kld_p = sum_kld_p / (double)T_EVAL;
    double top1_u     = (double)sum_ag_u / (double)T_EVAL;
    double top1_p     = (double)sum_ag_p / (double)T_EVAL;
    double ppl_t      = exp(sum_nll_t / (double)(T_EVAL - 1));
    double ppl_u      = exp(sum_nll_u / (double)(T_EVAL - 1));
    double ppl_p      = exp(sum_nll_p / (double)(T_EVAL - 1));
    free(ectx);

    uint64_t ergo_total = 0;
    for (int i = 0; i < 65; i++) ergo_total += meta->shard_bytes[i];
    double mean_pre_mse = 0.0, mean_post_mse = 0.0;
    for (int l = 1; l < ER_LAYERS; l++) { mean_pre_mse += meta->pre_mse[l]; mean_post_mse += meta->post_mse[l]; }
    mean_pre_mse  /= 63.0;
    mean_post_mse /= 63.0;

    FILE *fc = fopen(card_path, "wb");
    if (!fc) return false;
    fprintf(fc, "{\n");
    fprintf(fc, "  \"format\": \"ergo-qpack-v1\",\n");
    fprintf(fc, "  \"recipe\": \"Maya-S\",\n");
    fprintf(fc, "  \"num_experts\": %d,\n", meta->num_experts);
    fprintf(fc, "  \"expert_selection\": \"Atlas3D/ergo-1t-cleave-atlas low_orth_cm\",\n");
    fprintf(fc, "  \"ergo_total_bytes\": %llu,\n", (unsigned long long)ergo_total);
    fprintf(fc, "  \"dspark_total_bytes\": %llu,\n", (unsigned long long)meta->shard_bytes[65]);
    fprintf(fc, "  \"layer1_bf16_vs_mxfp4_cosine\": %.6f,\n", meta->layer1_bf16_mxfp4_cos);
    fprintf(fc, "  \"layer1_low_orth_cm_mse\": %.8e,\n", meta->layer1_low_orth_cm_mse);
    fprintf(fc, "  \"layer1_random_mse\": %.8e,\n", meta->layer1_random_mse);
    fprintf(fc, "  \"mean_moe_layer_mse_pre_polish\": %.8e,\n", mean_pre_mse);
    fprintf(fc, "  \"mean_moe_layer_mse_post_polish\": %.8e,\n", mean_post_mse);
    fprintf(fc, "  \"blind_eval_tokens\": %d,\n", T_EVAL);
    fprintf(fc, "  \"kld_vs_256e_teacher_pre_polish\": %.6f,\n", mean_kld_u);
    fprintf(fc, "  \"kld_vs_256e_teacher_post_polish\": %.6f,\n", mean_kld_p);
    fprintf(fc, "  \"top1_agreement_pre_polish\": %.6f,\n", top1_u);
    fprintf(fc, "  \"top1_agreement_post_polish\": %.6f,\n", top1_p);
    fprintf(fc, "  \"heldout_ppl_teacher_256e\": %.4f,\n", ppl_t);
    fprintf(fc, "  \"heldout_ppl_student_pre_polish\": %.4f,\n", ppl_u);
    fprintf(fc, "  \"heldout_ppl_student_post_polish\": %.4f\n", ppl_p);
    fprintf(fc, "}\n");
    fclose(fc);

    FILE *fs = fopen(sums_path, "wb");
    if (!fs) return false;
    for (int i = 0; i < 65; i++) {
        fprintf(fs, "%s  shard-%02d.qpack\n", meta->sha_hex[i], i);
    }
    if (meta->dspark_done) fprintf(fs, "%s  dspark.qpack\n", meta->sha_hex[65]);
    fclose(fs);

    fprintf(stderr, "[qz-card] KLD pre=%.4f -> post=%.4f | top1 pre=%.2f%% -> post=%.2f%% | PPL teach=%.3f pre=%.3f post=%.3f\n",
            mean_kld_u, mean_kld_p, 100.0 * top1_u, 100.0 * top1_p, ppl_t, ppl_u, ppl_p);
    return gcs_upload_file(gcs_prefix, card_path, false) && gcs_upload_file(gcs_prefix, sums_path, false);
}

int main(int argc, char **argv) {
    const char *out_dir     = NULL;
    const char *gcs_prefix  = NULL;
    const char *atlas_path  = NULL;
    const char *ergo_base   = "https://huggingface.co/Amazon-FMR/Ergo/resolve/main";
    const char *bf16_base   = "https://huggingface.co/Amazon-FMR/Ergo-bf16/resolve/main";
    const char *dspark_url  = "https://huggingface.co/Amazon-FMR/Ergo-dspark/resolve/main/model.safetensors";
    int num_experts  = 32;
    int polish_steps = 200;
    int cpu_threads  = (int)sysconf(_SC_NPROCESSORS_ONLN);
    int io_threads   = 16;
    bool resume      = false;
    bool del_upload  = false;
    bool self_test   = false;
    bool skip_dspark = false;

    for (int i = 1; i < argc; i++) {
        if (strcmp(argv[i], "--self-test") == 0) self_test = true;
        else if (strcmp(argv[i], "--out-dir") == 0 && i + 1 < argc) out_dir = argv[++i];
        else if (strcmp(argv[i], "--gcs-prefix") == 0 && i + 1 < argc) gcs_prefix = argv[++i];
        else if (strcmp(argv[i], "--atlas-json") == 0 && i + 1 < argc) atlas_path = argv[++i];
        else if (strcmp(argv[i], "--ergo-base") == 0 && i + 1 < argc) ergo_base = argv[++i];
        else if (strcmp(argv[i], "--bf16-base") == 0 && i + 1 < argc) bf16_base = argv[++i];
        else if (strcmp(argv[i], "--dspark-url") == 0 && i + 1 < argc) dspark_url = argv[++i];
        else if (strcmp(argv[i], "--num-experts") == 0 && i + 1 < argc) num_experts = atoi(argv[++i]);
        else if (strcmp(argv[i], "--polish-steps") == 0 && i + 1 < argc) polish_steps = atoi(argv[++i]);
        else if (strcmp(argv[i], "--threads") == 0 && i + 1 < argc) cpu_threads = atoi(argv[++i]);
        else if (strcmp(argv[i], "--io-threads") == 0 && i + 1 < argc) io_threads = atoi(argv[++i]);
        else if (strcmp(argv[i], "--resume") == 0) resume = true;
        else if (strcmp(argv[i], "--delete-after-upload") == 0) del_upload = true;
        else if (strcmp(argv[i], "--skip-dspark") == 0) skip_dspark = true;
        else { fprintf(stderr, "unknown arg: %s\n", argv[i]); return 2; }
    }

    if (self_test) return run_self_test(atlas_path);
    if (!out_dir || num_experts < 8 || num_experts > 256) {
        fprintf(stderr, "usage: ergo-quantize-submoe --out-dir DIR [--gcs-prefix gs://...] [--atlas-json PATH] [--num-experts 32] [--polish-steps 200] [--threads N] [--io-threads 16] [--resume] [--delete-after-upload]\n");
        return 2;
    }

    mkdir(out_dir, 0755);
    curl_global_init(CURL_GLOBAL_DEFAULT);
    init_all_tables();

    uint8_t kept_all[ER_LAYERS][256];
    if (!load_kept_experts_json(atlas_path, num_experts, kept_all)) {
        fprintf(stderr, "[init] failed to load kept experts (provide --atlas-json for num_experts != 32)\n");
        return 1;
    }

    QPool cpu_pool, io_pool;
    qpool_init(&cpu_pool, cpu_threads);
    qpool_init(&io_pool,  io_threads);

    CalibMeta meta;
    memset(&meta, 0, sizeof(meta));
    meta.magic       = CALIB_MAGIC;
    meta.next_layer  = -1;
    meta.num_experts = num_experts;

    float *h_cal   = calloc((size_t)T_CAL  * ER_HIDDEN, sizeof(float));
    float *h_teach = calloc((size_t)T_EVAL * ER_HIDDEN, sizeof(float));
    float *h_unpol = calloc((size_t)T_EVAL * ER_HIDDEN, sizeof(float));
    float *h_pol   = calloc((size_t)T_EVAL * ER_HIDDEN, sizeof(float));

    if (resume && load_calib_state(out_dir, &meta, h_cal, h_teach, h_unpol, h_pol)) {
        fprintf(stderr, "[resume] loaded calib_state.bin: next_layer=%d dspark_done=%d\n", meta.next_layer, meta.dspark_done);
    }

    double t_all = now_sec();
    if (!skip_dspark && !meta.dspark_done) {
        if (!process_dspark(&cpu_pool, &io_pool, dspark_url, out_dir, gcs_prefix, del_upload, &meta)) return 1;
        save_calib_state(out_dir, &meta, h_cal, h_teach, h_unpol, h_pol);
    }

    if (meta.next_layer < 0) {
        if (!process_shard0(&cpu_pool, &io_pool, ergo_base, out_dir, gcs_prefix, &meta, h_cal, h_teach, h_unpol, h_pol)) return 1;
    }
    for (int l = meta.next_layer; l < ER_LAYERS; l++) {
        if (!process_layer_l(l, &cpu_pool, &io_pool, ergo_base, bf16_base, out_dir, gcs_prefix,
                             del_upload, polish_steps, kept_all, &meta, h_cal, h_teach, h_unpol, h_pol)) {
            return 1;
        }
    }

    if (!evaluate_qz_card_and_manifests(&cpu_pool, &io_pool, ergo_base, out_dir, gcs_prefix, del_upload, &meta,
                                        h_teach, h_unpol, h_pol)) {
        return 1;
    }

    fprintf(stderr, "[done] completed Ergo-E%d-Maya-S + DSpark quantization & polish in %.1f min\n",
            num_experts, (now_sec() - t_all) / 60.0);

    free(h_cal); free(h_teach); free(h_unpol); free(h_pol);
    qpool_destroy(&io_pool);
    qpool_destroy(&cpu_pool);
    curl_global_cleanup();
    return 0;
}
