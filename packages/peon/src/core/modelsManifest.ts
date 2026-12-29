// Canonical manifest builder for Peon's browser model tiers (M1–M4).
// Schema ID is imported from `protocols/proto/peon/models-manifest-v1.json` (single source of truth).

import manifestSchema from "../../../../protocols/proto/peon/models-manifest-v1.json" with { type: "json" }

export const PEON_MODELS_MANIFEST_SCHEMA_ID: string = manifestSchema.$id

export interface PeonPinnedCartridgeV1 {
  readonly id: string
  readonly fileName: string
  readonly expectedBytes: number
  readonly sha256: string
  readonly role: string
}

export interface PeonModelsManifestV1 {
  readonly schema: string
  readonly milestone: string
  readonly tiers: {
    readonly tier0: {
      readonly id: string
      readonly url: string
      readonly demoPackUrl: string
      readonly status: "active"
    }
    readonly tier1: {
      readonly id: string
      readonly zq8Url: string
      readonly zbpeUrl: string
      readonly expectedBytes: number
      readonly zbpeBytes: number
      readonly zq8Sha256: string
      readonly zbpeSha256: string
      readonly cartridges: ReadonlyArray<PeonPinnedCartridgeV1>
      readonly status: "scheduled_m2" | "active"
    }
    readonly tier2: {
      readonly id: string
      readonly ggufUrl: string
      readonly expectedBytes: number
      readonly status: "active"
    }
  }
}

export const PEON_VERIFIED_ZCT1_CARTRIDGES: ReadonlyArray<PeonPinnedCartridgeV1> = Object.freeze([
  {
    id: "oa.zealot.action.v1",
    fileName: "oa.zealot.action.v1.zct1",
    expectedBytes: 1_748_712,
    sha256: "f7dda6d6d58ccb5365ab08339804393f6f98e0b8e51190b62bb054fc069d5419",
    role: "oarp1_action_gate"
  },
  {
    id: "oa.zealot.evidence.v3.7",
    fileName: "oa.zealot.evidence.v3.7.zct1",
    expectedBytes: 1_748_712,
    sha256: "e705320e89361c91b331e1ccdf71445e3b1ddf6f299d31e20af40160934d33b2",
    role: "repo_file_prefetch"
  },
  {
    id: "oa.zealot.verify.v3.8",
    fileName: "oa.zealot.verify.v3.8.zct1",
    expectedBytes: 1_750_264,
    sha256: "48f77291ba2b1cb498b8f65434894d8d20e41aea8ee3fe0be55ad3eda621ef69",
    role: "post_edit_verify"
  },
  {
    id: "oa.zealot.route-agy.v2",
    fileName: "oa.zealot.route-agy.v2.zct1",
    expectedBytes: 1_751_040,
    sha256: "c72d86f6e366f8d10a1ee46327773fad1cf4e2f1334cd328f83634902cbca55e",
    role: "hybrid_local_vs_cloud_router"
  },
  {
    id: "oa.zealot.flag-sec.v3.7",
    fileName: "oa.zealot.flag-sec.v3.7.zct1",
    expectedBytes: 1_753_368,
    sha256: "52fba90187ec8f168ec2dcfe4035ef7499f7ce59ed22c0fa44b45f7e184be1b5",
    role: "bio_secret_redaction"
  },
  {
    id: "oa.zealot.route.v3.4c",
    fileName: "oa.zealot.route.v3.4c.zct1",
    expectedBytes: 1_750_264,
    sha256: "8ae6f3975a08b41b93b30dfe89654ed5fa306259c4c3c5e162b553befd2e82a3",
    role: "safety_dominance_route"
  },
  {
    id: "oa.zealot.meta-attn.v3.5",
    fileName: "oa.zealot.meta-attn.v3.5.zct1",
    expectedBytes: 1_751_040,
    sha256: "0dc7d556fb86d8a4016c0a07b57c322d3af7417cc403f71eaf1cbf7e9d459150",
    role: "evidence_meta_attention"
  }
])

export function buildPeonModelsManifest(options?: {
  readonly localModelsBaseUrl?: string
}): PeonModelsManifestV1 {
  const local = options?.localModelsBaseUrl?.replace(/\/$/, "")
  return {
    schema: PEON_MODELS_MANIFEST_SCHEMA_ID,
    milestone: "M4-MVP",
    tiers: {
      tier0: {
        id: "peon-core-wasm",
        url: "/wasm/peon-core.wasm",
        demoPackUrl: "/demo/openagents-peon-demo.oarp1.zst",
        status: "active"
      },
      tier1: {
        id: "zealot-gate-96m-q8-v1",
        zq8Url: local
          ? `${local}/zealot-gate-96m-q8-v1.zq8`
          : "https://huggingface.co/OpenAgents/zealot-gate-96m-q8-v1/resolve/main/zealot-gate-96m-q8-v1.zq8",
        zbpeUrl: local
          ? `${local}/zealot-bpe-32k.zbpe`
          : "https://huggingface.co/OpenAgents/zealot-gate-96m-q8-v1/resolve/main/zealot-bpe-32k.zbpe",
        expectedBytes: 95_171_520,
        zbpeBytes: 129_962,
        zq8Sha256: "a7674c0e1f7d33844ad6161131f23ac942355454107e077626edfc9f8b1e7a88",
        zbpeSha256: "ada48017a9beaa5f03a521d2d35fb98757dd5f2d67aa332298a3398312244e99",
        cartridges: PEON_VERIFIED_ZCT1_CARTRIDGES,
        status: "active"
      },
      tier2: {
        id: "Qwen3-0.6B-Q4_0",
        ggufUrl: local
          ? `${local}/Qwen3-0.6B-Q8_0.gguf`
          : "https://huggingface.co/unsloth/Qwen3-0.6B-GGUF/resolve/main/Qwen3-0.6B-Q4_0.gguf",
        expectedBytes: local ? 639_446_688 : 382_156_480,
        status: "active"
      }
    }
  }
}
