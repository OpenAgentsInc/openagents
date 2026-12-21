/**
 * Canonical Meta Muse Glimmer 1.5 (`30B` + `DFlash-2 B=16` + `ViT-G/14`) catalog & BEP-52 swarm locators
 * across `Q4_K` GGUF (`#14847`), `fractional_q4` `INT4 W4A8` Safetensors (`#14849`), and `NVFP4` Blackwell (`#14848`).
 * Note: Fleet `BF16` golden reference (`4bc2b405...`) is strictly internal parity/training-only (`#14850`) and
 * intentionally never exported to end-user model catalogs.
 */
import type {
  PsionicCompanionFile,
  PsionicModelShard,
  PsionicModelVariant,
  SwarmLocator,
} from "./catalog.ts";

const GLIMMER_DISK_HEADROOM_BYTES = 512 * 1024 * 1024;

export const MUSE_GLIMMER_1_5_MODEL_DIR_NAME = "muse-glimmer-1.5";
export const MUSE_GLIMMER_1_5_INT4_MODEL_DIR_NAME = "muse-glimmer-1.5-int4";
export const MUSE_GLIMMER_1_5_NVFP4_MODEL_DIR_NAME = "muse-glimmer-1.5-nvfp4";

const MUSE_GLIMMER_1_5_GGUF_REV = "916bf4e6737f6e99751310a7d4c569f21da516aa";
const MUSE_GLIMMER_1_5_GGUF_BASE_URL =
  `https://huggingface.co/meta-models/Muse-Glimmer-1.5-30B-GGUF/resolve/${MUSE_GLIMMER_1_5_GGUF_REV}`;
const MUSE_GLIMMER_1_5_GGUF_REPO_BTIH = "05bbf4fc261b5277cfb0da3ead19869815165c34";

export const MUSE_GLIMMER_1_5_Q4K_VARIANT: PsionicModelVariant = {
  id: "muse-glimmer-1.5-q4k",
  name: "Muse Glimmer 1.5 — 30B (QAD INT4 Q4_K)",
  shortLabel: "INT4 Q4_K + DFlash2 (24 GB+ Mac / 20 GB+ CUDA)",
  architecture: "Meta Muse Glimmer 1.5 29.6B Dense Hybrid SWA/Global Transformer (muse-glimmer)",
  quantization: "Q4_K",
  fileName: "Muse-Glimmer-1.5-30B-INT4-Q4_K.gguf",
  downloadURL: `${MUSE_GLIMMER_1_5_GGUF_BASE_URL}/Muse-Glimmer-1.5-30B-INT4-Q4_K.gguf`,
  expectedBytes: 15_686_273_440,
  sha256: "ded20b3bb3e98b9872a53e6e4c59b4b2e4c77d793c9559ac5c534d415addeb91",
  diskHeadroomBytes: GLIMMER_DISK_HEADROOM_BYTES,
  minRamGB: 24,
  minVramGB: 20,
  sourceURL: "https://huggingface.co/meta-models/Muse-Glimmer-1.5-30B-GGUF",
  isCustom: false,
  baseVariantId: null,
  requiresHFToken: false,
  httpRangeEnd: null,
  overlayKind: null,
  modelFamily: "muse-glimmer-1.5",
  installDirName: MUSE_GLIMMER_1_5_MODEL_DIR_NAME,
  swarm: {
    piecesRoot: "30cac66c2b4fd12c650992c5a74f0c110049f3afeb33466465a22370bcdc8ae3",
    infohashV2: "aa3a5e1c819aaddc3bf64fbad2e273f195554c154f4a0fb8645405ea4b120aab",
    repoInfohashV1: MUSE_GLIMMER_1_5_GGUF_REPO_BTIH,
    pathInRepoTorrent: "Muse-Glimmer-1.5-30B-INT4-Q4_K.gguf",
  },
};

const MUSE_GLIMMER_1_5_INT4_REV = "a40eef960bfbb0afd41ced4ba1fc168f46d968bf";
const MUSE_GLIMMER_1_5_INT4_BASE_URL =
  `https://huggingface.co/meta-models/Muse-Glimmer-1.5-30B-INT4/resolve/${MUSE_GLIMMER_1_5_INT4_REV}`;

const MUSE_GLIMMER_1_5_INT4_ASSISTANT_REV = "1966a87abdb368b106ae19d1382667ecf6d0b928";
const MUSE_GLIMMER_1_5_INT4_ASSISTANT_BASE_URL =
  `https://huggingface.co/meta-models/Muse-Glimmer-1.5-30B-INT4-assistant/resolve/${MUSE_GLIMMER_1_5_INT4_ASSISTANT_REV}`;

export const MUSE_GLIMMER_1_5_INT4_FQ4_SHARDS: readonly PsionicModelShard[] = [
  {
    fileName: "model-00001-of-00004.safetensors",
    downloadURL: `${MUSE_GLIMMER_1_5_INT4_BASE_URL}/model-00001-of-00004.safetensors`,
    expectedBytes: 5_365_367_904,
    sha256: "86f1da0b23f94cb766313474d805bf10638b0e6fe5506bc3a3562404023b84c5",
    swarm: {
      piecesRoot: "eb6eae4d56fd8673856aefc6bcf3abd666773a9aa97dbafde00e7a048672423b",
      infohashV2: "c70b36a9fcf6f3205712aef7417f21d1bad3a18247a0c32e08dd33685dba0bf7",
      pathInRepoTorrent: "model-00001-of-00004.safetensors",
    },
  },
  {
    fileName: "model-00002-of-00004.safetensors",
    downloadURL: `${MUSE_GLIMMER_1_5_INT4_BASE_URL}/model-00002-of-00004.safetensors`,
    expectedBytes: 5_325_425_088,
    sha256: "2c2ada974242d0d6b67197770fcbe385422a58d6cd1aaa1277f98f2827b3d926",
    swarm: {
      piecesRoot: "016e1a8ccf0a14201993e633f0fa87921698cef0230641248999805713e23dd5",
      infohashV2: "0a4ed92e673a75f615adf985b54ae3dddee65101114045ef7810a555536f79db",
      pathInRepoTorrent: "model-00002-of-00004.safetensors",
    },
  },
  {
    fileName: "model-00003-of-00004.safetensors",
    downloadURL: `${MUSE_GLIMMER_1_5_INT4_BASE_URL}/model-00003-of-00004.safetensors`,
    expectedBytes: 3_674_087_016,
    sha256: "f2e095e0014e501e72918e99f9c3dbd87198326778285f4b4df0ee9c051a0b03",
    swarm: {
      piecesRoot: "043459f0b87335577c321b654fd98380e295f3dd99a2b8c2b8c3f785f99678aa",
      infohashV2: "f81f3249612f6e1d089cbba0b9c788bffc55909a46f854a32ad7201013b2f0ee",
      pathInRepoTorrent: "model-00003-of-00004.safetensors",
    },
  },
  {
    fileName: "model-00004-of-00004.safetensors",
    downloadURL: `${MUSE_GLIMMER_1_5_INT4_BASE_URL}/model-00004-of-00004.safetensors`,
    expectedBytes: 1_655_356_584,
    sha256: "6508c18bc571cbda27c20d9108741641b9ac0cf4bc180efc1cf032512650acd5",
    swarm: {
      piecesRoot: "042efcc990a025be7c2c3adc5407dff2f18a60b75e9de165a9b745d2bc61b9ee",
      infohashV2: "33a9f992700d5ea450e6badeacf3fbe568e3d6dae35466695c6c6f6fb5052ee4",
      pathInRepoTorrent: "model-00004-of-00004.safetensors",
    },
  },
];

export const MUSE_GLIMMER_1_5_INT4_FQ4_VARIANT: PsionicModelVariant = {
  id: "muse-glimmer-1.5-int4-fq4",
  name: "Muse Glimmer 1.5 — 30B (Native fractional_q4 W4A8)",
  shortLabel: "fractional_q4 W4A8 + DFlash2 (24 GB+ M5 Mac / 20 GB+ INT8 CUDA)",
  architecture:
    "Meta Muse Glimmer 1.5 29.6B Dense Hybrid SWA/Global + ViT-G/14 (fractional_q4 gs=256 W4A8 + gs=32 Global KV)",
  quantization: "fractional_q4",
  fileName: "model-00001-of-00004.safetensors",
  downloadURL: MUSE_GLIMMER_1_5_INT4_FQ4_SHARDS[0]!.downloadURL,
  expectedBytes: 16_020_236_592,
  sha256: MUSE_GLIMMER_1_5_INT4_FQ4_SHARDS[0]!.sha256,
  diskHeadroomBytes: GLIMMER_DISK_HEADROOM_BYTES,
  minRamGB: 24,
  minVramGB: 20,
  sourceURL: "https://huggingface.co/meta-models/Muse-Glimmer-1.5-30B-INT4",
  isCustom: false,
  baseVariantId: null,
  requiresHFToken: false,
  httpRangeEnd: null,
  overlayKind: null,
  modelFamily: "muse-glimmer-1.5",
  installDirName: MUSE_GLIMMER_1_5_INT4_MODEL_DIR_NAME,
  shards: MUSE_GLIMMER_1_5_INT4_FQ4_SHARDS,
  swarm: MUSE_GLIMMER_1_5_INT4_FQ4_SHARDS[0]!.swarm,
};

export const MUSE_GLIMMER_1_5_MODEL_CATALOG: readonly PsionicModelVariant[] = [
  MUSE_GLIMMER_1_5_Q4K_VARIANT,
  MUSE_GLIMMER_1_5_INT4_FQ4_VARIANT,
];

export const MUSE_GLIMMER_1_5_DFLASH2_COMPANION: PsionicCompanionFile = {
  id: "muse-glimmer-1.5-dflash2-b16",
  name: "Muse Glimmer 1.5 DFlash2 Speculative Drafter (B=16)",
  baseVariantId: MUSE_GLIMMER_1_5_Q4K_VARIANT.id,
  fileName: "dflash-Muse-Glimmer-1.5-30B-INT4-Q4_K.gguf",
  downloadURL: `${MUSE_GLIMMER_1_5_GGUF_BASE_URL}/dflash-Muse-Glimmer-1.5-30B-INT4-Q4_K.gguf`,
  sourceURL: "https://huggingface.co/meta-models/Muse-Glimmer-1.5-30B-GGUF",
  bytes: 1_883_980_192,
  expectedBytes: 1_883_980_192,
  sha256: "f60ab6dee1087d830cea161e8b9aa0190fe4e1dd857a78caa892aa2664f461d2",
  diskHeadroomBytes: GLIMMER_DISK_HEADROOM_BYTES,
  description:
    "5-layer DFlash2 B=16 (K=15) block-diffusion speculative drafter for 3-4x faster Muse Glimmer 1.5 decode (+1.75 GiB).",
  optional: true,
  modelFamily: "muse-glimmer-1.5",
  installDirName: MUSE_GLIMMER_1_5_MODEL_DIR_NAME,
  swarm: {
    piecesRoot: "e717ae54d6c37a62b2e443b504ac040b880d05c5d5eefb327cbe7b67a30368cd",
    infohashV2: "f8b25c4b4b67d3064a40459c687e2d44a1174c90e8e685d02dcad8e5675b5f0b",
    repoInfohashV1: MUSE_GLIMMER_1_5_GGUF_REPO_BTIH,
    pathInRepoTorrent: "dflash-Muse-Glimmer-1.5-30B-INT4-Q4_K.gguf",
  },
};

export const MUSE_GLIMMER_1_5_MMPROJ_COMPANION: PsionicCompanionFile = {
  id: "muse-glimmer-1.5-mmproj-int4",
  name: "Muse Glimmer 1.5 Vision Projector (ViT-G/14 INT4)",
  baseVariantId: MUSE_GLIMMER_1_5_Q4K_VARIANT.id,
  fileName: "mmproj-Muse-Glimmer-1.5-30B-INT4.gguf",
  downloadURL: `${MUSE_GLIMMER_1_5_GGUF_BASE_URL}/mmproj-Muse-Glimmer-1.5-30B-INT4.gguf`,
  sourceURL: "https://huggingface.co/meta-models/Muse-Glimmer-1.5-30B-GGUF",
  bytes: 1_664_293_760,
  expectedBytes: 1_664_293_760,
  sha256: "7b7ccaf0d05732d42c6c41add16616086cffdf426c7c55b9460db82429da2827",
  diskHeadroomBytes: GLIMMER_DISK_HEADROOM_BYTES,
  description:
    "Optional 50-layer ViT-G/14 multimodal vision projector for Muse Glimmer 1.5 (+1.55 GiB).",
  optional: true,
  modelFamily: "muse-glimmer-1.5",
  installDirName: MUSE_GLIMMER_1_5_MODEL_DIR_NAME,
  swarm: {
    piecesRoot: "544f204edeebeac932d1ba8e48049fd70a07778cbd5c4e9ba94cd8eaa72931c8",
    infohashV2: "c93f6d1953c5d6fccdfbc23f3c20321f79946bac03c771b005ff87e89304bf8e",
    repoInfohashV1: MUSE_GLIMMER_1_5_GGUF_REPO_BTIH,
    pathInRepoTorrent: "mmproj-Muse-Glimmer-1.5-30B-INT4.gguf",
  },
};

export const MUSE_GLIMMER_1_5_INT4_DFLASH2_COMPANION: PsionicCompanionFile = {
  id: "muse-glimmer-1.5-int4-dflash2-b16",
  name: "Muse Glimmer 1.5 DFlash2 Speculative Drafter (fractional_q4 INT4 B=16)",
  baseVariantId: MUSE_GLIMMER_1_5_INT4_FQ4_VARIANT.id,
  fileName: "model.safetensors",
  downloadURL: `${MUSE_GLIMMER_1_5_INT4_ASSISTANT_BASE_URL}/model.safetensors`,
  sourceURL: "https://huggingface.co/meta-models/Muse-Glimmer-1.5-30B-INT4-assistant",
  bytes: 1_750_416_504,
  expectedBytes: 1_750_416_504,
  sha256: "65247c973f2469b9766c89d3792a57f58977aef0231b0509dab86810ba5d962e",
  diskHeadroomBytes: GLIMMER_DISK_HEADROOM_BYTES,
  description:
    "5-layer DFlash2 B=16 (K=15) fractional_q4 W4A8 speculative drafter for Muse Glimmer 1.5 (+1.63 GiB).",
  optional: true,
  modelFamily: "muse-glimmer-1.5",
  installDirName: `${MUSE_GLIMMER_1_5_INT4_MODEL_DIR_NAME}/dflash2`,
  swarm: {
    piecesRoot: "b5eed5b6e5fa24166044b40f422caa6aececd3e6658f2cb26c83227ad46b0637",
    infohashV2: "72de4a43dd8e9de290be0f6bc88d4f419d8c0b5bdc972223b34baa6f11fd2363",
    repoInfohashV1: "cd39ea640eea55d778aa7dae73e20877c885bbc6",
    pathInRepoTorrent: "model.safetensors",
  },
};

export const MUSE_GLIMMER_1_5_INT4_INDEX_COMPANION: PsionicCompanionFile = {
  id: "muse-glimmer-1.5-int4-safetensors-index",
  name: "Muse Glimmer 1.5 INT4 Safetensors Index",
  baseVariantId: MUSE_GLIMMER_1_5_INT4_FQ4_VARIANT.id,
  fileName: "model.safetensors.index.json",
  downloadURL: `${MUSE_GLIMMER_1_5_INT4_BASE_URL}/model.safetensors.index.json`,
  sourceURL: "https://huggingface.co/meta-models/Muse-Glimmer-1.5-30B-INT4",
  bytes: 270_425,
  expectedBytes: 270_425,
  sha256: "c1dc3841b27efd919ea124e048b4222a1091caa250a2caf1ade50bc515a804c0",
  diskHeadroomBytes: 4 * 1024 * 1024,
  description: "Muse Glimmer 1.5 4-shard fractional_q4 safetensors index (270 KB).",
  optional: true,
  modelFamily: "muse-glimmer-1.5",
  installDirName: MUSE_GLIMMER_1_5_INT4_MODEL_DIR_NAME,
};

export const MUSE_GLIMMER_1_5_INT4_QUANT_CONFIG_COMPANION: PsionicCompanionFile = {
  id: "muse-glimmer-1.5-int4-packed-quant-config",
  name: "Muse Glimmer 1.5 fractional_q4 Packed Quant Config",
  baseVariantId: MUSE_GLIMMER_1_5_INT4_FQ4_VARIANT.id,
  fileName: "packed_quant_config.json",
  downloadURL: `${MUSE_GLIMMER_1_5_INT4_BASE_URL}/packed_quant_config.json`,
  sourceURL: "https://huggingface.co/meta-models/Muse-Glimmer-1.5-30B-INT4",
  bytes: 4_524,
  expectedBytes: 4_524,
  sha256: "063f279b034c50326929bfde66c07a1ca3303e14388c5ba735f97a87d63bf791",
  diskHeadroomBytes: 1_048_576,
  description: "Muse Glimmer 1.5 fractional_q4 gs=256 weight + gs=32 global KV spec (4.5 KB).",
  optional: true,
  modelFamily: "muse-glimmer-1.5",
  installDirName: MUSE_GLIMMER_1_5_INT4_MODEL_DIR_NAME,
};

export const MUSE_GLIMMER_1_5_INT4_QAT_SPEC_COMPANION: PsionicCompanionFile = {
  id: "muse-glimmer-1.5-int4-qat-spec",
  name: "Muse Glimmer 1.5 QAD INT4 Quantization Spec",
  baseVariantId: MUSE_GLIMMER_1_5_INT4_FQ4_VARIANT.id,
  fileName: "qat_quantization_spec.json",
  downloadURL: `${MUSE_GLIMMER_1_5_INT4_BASE_URL}/qat_quantization_spec.json`,
  sourceURL: "https://huggingface.co/meta-models/Muse-Glimmer-1.5-30B-INT4",
  bytes: 4_856,
  expectedBytes: 4_856,
  sha256: "2b69af0930bc4a62cf8756f9c9e586fe32a20131d05e2e65ce07030e583fd87a",
  diskHeadroomBytes: 1_048_576,
  description: "Muse Glimmer 1.5 QAD symmetric INT8 activation + fractional_q4 spec (4.9 KB).",
  optional: true,
  modelFamily: "muse-glimmer-1.5",
  installDirName: MUSE_GLIMMER_1_5_INT4_MODEL_DIR_NAME,
};

export const MUSE_GLIMMER_1_5_INT4_TOKENIZER_COMPANION: PsionicCompanionFile = {
  id: "muse-glimmer-1.5-int4-tokenizer",
  name: "Muse Glimmer 1.5 o200k/ATEM Tokenizer",
  baseVariantId: MUSE_GLIMMER_1_5_INT4_FQ4_VARIANT.id,
  fileName: "tokenizer.json",
  downloadURL: `${MUSE_GLIMMER_1_5_INT4_BASE_URL}/tokenizer.json`,
  sourceURL: "https://huggingface.co/meta-models/Muse-Glimmer-1.5-30B-INT4",
  bytes: 28_129_897,
  expectedBytes: 28_129_897,
  sha256: "c9dbee66967b58f31a7c27f723c3760da3526ccd0427578e8905b0abb0031c4d",
  diskHeadroomBytes: 64 * 1024 * 1024,
  description: "Muse Glimmer 1.5 202,048-vocab o200k ATEM tokenizer (28.1 MB).",
  optional: true,
  modelFamily: "muse-glimmer-1.5",
  installDirName: MUSE_GLIMMER_1_5_INT4_MODEL_DIR_NAME,
};

export const MUSE_GLIMMER_1_5_PG15A_RELEASE_BASE_URL =
  "https://github.com/OpenAgentsInc/psionic/releases/download/v0.4.9";
const MUSE_GLIMMER_1_5_PG15A_REPO_BTIH = "8d10db2809ea94ba68e0c55f10742f4f5e31e278";
const MUSE_GLIMMER_1_5_PG15A_INFOHASH_V2 =
  "97b685d01d5921c99a0ea5ca24bce036de1f5ae4cd6670736a1e8a2f8598c731";

export const MUSE_GLIMMER_1_5_PG15A_LORA_COMPANION: PsionicCompanionFile = {
  id: "muse-glimmer-1.5-pg15a-surgical-lora",
  name: "Psionic Glimmer 1.5 Surgical LoRA (PG15A L14..L38)",
  baseVariantId: MUSE_GLIMMER_1_5_Q4K_VARIANT.id,
  fileName: "adapter_model.safetensors",
  downloadURL: `${MUSE_GLIMMER_1_5_PG15A_RELEASE_BASE_URL}/pg15a-adapter_model.safetensors`,
  sourceURL: "https://github.com/OpenAgentsInc/psionic/releases/tag/v0.4.9",
  bytes: 56_555_016,
  expectedBytes: 56_555_016,
  sha256: "2a26e764c27f36ec2e2c693b8246fead3fc3af1f8f37293563e0ec41dfda5d2a",
  diskHeadroomBytes: 128 * 1024 * 1024,
  description:
    "Rank-32 L14..L38 Null(U_0.88) surgical attention LoRA eliminating false-positive binary-audit/RE/fuzzing refusals while preserving harm boundaries (+53.9 MiB).",
  optional: true,
  modelFamily: "muse-glimmer-1.5",
  installDirName: `${MUSE_GLIMMER_1_5_MODEL_DIR_NAME}/psionic-glimmer-1.5-surgical-lora`,
  swarm: {
    piecesRoot: "a894feb2526e5213d0d1b097d9f9896fa98a683ef5256ee15d1e68e8ee189318",
    infohashV2: MUSE_GLIMMER_1_5_PG15A_INFOHASH_V2,
    repoInfohashV1: MUSE_GLIMMER_1_5_PG15A_REPO_BTIH,
    pathInRepoTorrent: "adapter_model.safetensors",
  },
};

export const MUSE_GLIMMER_1_5_PG15A_CONFIG_COMPANION: PsionicCompanionFile = {
  id: "muse-glimmer-1.5-pg15a-surgical-lora-config",
  name: "Psionic Glimmer 1.5 Surgical LoRA Config (PG15A)",
  baseVariantId: MUSE_GLIMMER_1_5_Q4K_VARIANT.id,
  fileName: "adapter_config.json",
  downloadURL: `${MUSE_GLIMMER_1_5_PG15A_RELEASE_BASE_URL}/pg15a-adapter_config.json`,
  sourceURL: "https://github.com/OpenAgentsInc/psionic/releases/tag/v0.4.9",
  bytes: 356,
  expectedBytes: 356,
  sha256: "df112df58dd24474f7e7d41f3d990a21b82ad708a4dc35cf4a5d6cad97bc6990",
  diskHeadroomBytes: 1_048_576,
  description: "PEFT rank-32 L14..L38 configuration manifest for PG15A surgical LoRA (356 B).",
  optional: true,
  modelFamily: "muse-glimmer-1.5",
  installDirName: `${MUSE_GLIMMER_1_5_MODEL_DIR_NAME}/psionic-glimmer-1.5-surgical-lora`,
  swarm: {
    piecesRoot: "df112df58dd24474f7e7d41f3d990a21b82ad708a4dc35cf4a5d6cad97bc6990",
    infohashV2: MUSE_GLIMMER_1_5_PG15A_INFOHASH_V2,
    repoInfohashV1: MUSE_GLIMMER_1_5_PG15A_REPO_BTIH,
    pathInRepoTorrent: "adapter_config.json",
  },
};

export const MUSE_GLIMMER_1_5_PG15A_COMPANIONS: readonly PsionicCompanionFile[] = [
  MUSE_GLIMMER_1_5_PG15A_LORA_COMPANION,
  MUSE_GLIMMER_1_5_PG15A_CONFIG_COMPANION,
];

export const MUSE_GLIMMER_1_5_Q4K_COMPANIONS: readonly PsionicCompanionFile[] = [
  MUSE_GLIMMER_1_5_DFLASH2_COMPANION,
  MUSE_GLIMMER_1_5_MMPROJ_COMPANION,
];

export const MUSE_GLIMMER_1_5_INT4_COMPANIONS: readonly PsionicCompanionFile[] = [
  MUSE_GLIMMER_1_5_INT4_DFLASH2_COMPANION,
  MUSE_GLIMMER_1_5_INT4_INDEX_COMPANION,
  MUSE_GLIMMER_1_5_INT4_QUANT_CONFIG_COMPANION,
  MUSE_GLIMMER_1_5_INT4_QAT_SPEC_COMPANION,
  MUSE_GLIMMER_1_5_INT4_TOKENIZER_COMPANION,
];

export const MUSE_GLIMMER_1_5_COMPANIONS: readonly PsionicCompanionFile[] = [
  ...MUSE_GLIMMER_1_5_Q4K_COMPANIONS,
  ...MUSE_GLIMMER_1_5_PG15A_COMPANIONS,
  ...MUSE_GLIMMER_1_5_INT4_COMPANIONS,
];

export interface PsionicMuseGlimmerNvfp4Spec {
  readonly id: string;
  readonly name: string;
  readonly modelId: string;
  readonly revision: string;
  readonly assistantModelId: string;
  readonly assistantRevision: string;
  readonly assistantBytes: number;
  readonly assistantSha256: string;
  readonly totalBytes: number;
  readonly minVramGB: number;
  readonly defaultPort: number;
  readonly tokenizerSha256: string;
  readonly shards: ReadonlyArray<{
    readonly name: string;
    readonly bytes: number;
    readonly sha256: string;
    readonly swarm?: SwarmLocator | undefined;
  }>;
  readonly sourceURL: string;
}

export const MUSE_GLIMMER_1_5_NVFP4_SPEC: PsionicMuseGlimmerNvfp4Spec = {
  id: "muse-glimmer-1.5-nvfp4",
  name: "Meta Muse Glimmer 1.5 — 30B (Blackwell NVFP4 + DFlash2 B=16)",
  modelId: "meta-models/Muse-Glimmer-1.5-30B-NVFP4",
  revision: "10be8b0abc62ea899ac715f7d9ad29517b203604",
  assistantModelId: "meta-models/Muse-Glimmer-1.5-30B-NVFP4-assistant",
  assistantRevision: "29586efd3008f8df8f0c6fd573ec283e3cd85e43",
  assistantBytes: 1_870_223_840,
  assistantSha256: "afc273ea55477d3a64e32082ad3b06f4b55004146d4f7e96e4f990eef0a07cfe",
  totalBytes: 17_401_429_896,
  minVramGB: 24,
  defaultPort: 8096,
  tokenizerSha256: "c9dbee66967b58f31a7c27f723c3760da3526ccd0427578e8905b0abb0031c4d",
  shards: [
    {
      name: "model-00001-of-00005.safetensors",
      bytes: 4_453_729_620,
      sha256: "577b775ce43d7b3d25bc5e4ee0e7d816ec7ad5c0c9228e1381c6c8bb4c426ebc",
    },
    {
      name: "model-00002-of-00005.safetensors",
      bytes: 4_486_716_256,
      sha256: "902df414111bb503977d1f9b37543d4bd4e97790344dfe4729e61f0952cb383d",
    },
    {
      name: "model-00003-of-00005.safetensors",
      bytes: 4_486_716_240,
      sha256: "e7f1b594a42bf44e5777fd34736b5825ce87b7625dbc70d1577d95623d8dfddd",
    },
    {
      name: "model-00004-of-00005.safetensors",
      bytes: 2_243_357_852,
      sha256: "8d18a0b35eaf0d2d4a0cb6d1bc4a5b5642e4659ae7e1e5b275006110d1aa8b4b",
    },
    {
      name: "model-00005-of-00005.safetensors",
      bytes: 1_730_909_928,
      sha256: "331a47e37b049a1bc10e1c37bcc30ae8558046618ec048a491d5fac7f3fad32b",
    },
  ],
  sourceURL: "https://huggingface.co/meta-models/Muse-Glimmer-1.5-30B-NVFP4",
};
