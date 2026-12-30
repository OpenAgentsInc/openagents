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
      readonly experimentalZq4?: {
        readonly id: string
        readonly gcsUri: string
        readonly expectedBytes: number
        readonly sha256: string
        readonly zstdBytes: number
        readonly zstdSha256: string
        readonly gateOnlyStatus: "experimental_gate_only"
      }
      readonly experimentalZq4Qat?: {
        readonly id: string
        readonly gcsUri: string
        readonly expectedBytes: number
        readonly sha256: string
        readonly zstdBytes: number
        readonly zstdSha256: string
        readonly minHiddenCosine: number
        readonly maxAbsAccDeltaPp: number
        readonly promotedToCanonicalM2: boolean
        readonly status: "experimental_qat_not_promoted" | "promoted_canonical"
      }
      readonly cartridges: ReadonlyArray<PeonPinnedCartridgeV1>
      readonly status: "scheduled_m2" | "active"
    }
    readonly tier2: {
      readonly id: string
      readonly ggufUrl: string
      readonly expectedBytes: number
      readonly customDistilled?: {
        readonly id: string
        readonly fileName: string
        readonly gcsUri: string
        readonly expectedBytes: number
        readonly sha256: string
        readonly maxLayerTensorBytes: number
      }
      readonly customDistilledHighSpec?: {
        readonly id: string
        readonly fileName: string
        readonly gcsUri: string
        readonly expectedBytes: number
        readonly sha256: string
        readonly maxLayerTensorBytes: number
        readonly targetSurfaces: ReadonlyArray<string>
      }
      readonly status: "active"
    }
  }
}

export const PEON_VERIFIED_ZCT1_CARTRIDGES: ReadonlyArray<PeonPinnedCartridgeV1> = Object.freeze([
  {
    id: "oa.zealot.action.v1.1",
    fileName: "oa.zealot.action.v1.1.zct1",
    expectedBytes: 1_748_712,
    sha256: "4c5b8541ce09a8fd8f6e6915ab6b72f7c33861e6362d53ab9dc166c106205de7",
    role: "oarp1_action_gate"
  },
  {
    id: "oa.zealot.peon-steer.v1",
    fileName: "oa.zealot.peon-steer.v1.zct1",
    expectedBytes: 1_751_040,
    sha256: "545b9ef153fc864512e8993cd82422fae184309e2aad207d59bc0340f5f61fd5",
    role: "fast_talker_mid_turn_steer"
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
        experimentalZq4: {
          id: "zealot-gate-96m-q4-v1",
          gcsUri: "gs://openagentsgemini-psionic-ergo-us/zealot-v1/zealot-gate-96m-q4-v1/zealot-gate-96m-q4-v1.zq4",
          expectedBytes: 53_359_808,
          sha256: "11565c06d5d082e15f4a845741478740de02962e01542ee1cf14f13ec53d6e65",
          zstdBytes: 49_748_989,
          zstdSha256: "bc00afa11a8ba35f3914f2b9d70b0a0437719a16c1c067b241c5e7661705c4b1",
          gateOnlyStatus: "experimental_gate_only"
        },
        experimentalZq4Qat: {
          id: "zealot-base-96m-q4-qat-v1",
          gcsUri:
            "gs://openagentsgemini-psionic-ergo-us/zealot-v1/zealot-base-96m-q4-qat-v1/zealot-base-96m-q4-qat-v1.zq4",
          expectedBytes: 53_359_808,
          sha256: "d609b429eb4cf834d293ad65dafb2cc3590d3e813c0067b85ac8a2227e8cb3ed",
          zstdBytes: 49_719_392,
          zstdSha256: "fa171cb4057c329f7b33092b20f978b79534cd0da524b420a83ae3711ea9bb1b",
          minHiddenCosine: 0.959758,
          maxAbsAccDeltaPp: 1.518,
          promotedToCanonicalM2: false,
          status: "experimental_qat_not_promoted"
        },
        cartridges: PEON_VERIFIED_ZCT1_CARTRIDGES,
        status: "active"
      },
      tier2: {
        id: "Qwen3-0.6B-Q4_0",
        ggufUrl: local
          ? `${local}/Qwen3-0.6B-Q8_0.gguf`
          : "https://huggingface.co/unsloth/Qwen3-0.6B-GGUF/resolve/main/Qwen3-0.6B-Q4_0.gguf",
        expectedBytes: local ? 639_446_688 : 382_156_480,
        customDistilled: {
          id: "peon-0.6b-v1-q4_0",
          fileName: "Peon-0.6B-v1-Q4_0.gguf",
          gcsUri: "gs://openagentsgemini-psionic-ergo-us/zealot-v1/peon-0.6b-v1/Peon-0.6B-v1-Q4_0.gguf",
          expectedBytes: 340_843_904,
          sha256: "5ebe3e87c53881672214e1a5a6019381cfaf614530b3dd83b7dabc51f827a143",
          maxLayerTensorBytes: 1_769_472
        },
        customDistilledHighSpec: {
          id: "peon-1.7b-v1-q4_0",
          fileName: "Peon-1.7B-v1-Q4_0.gguf",
          gcsUri: "gs://openagentsgemini-psionic-ergo-us/zealot-v1/peon-1.7b-v1/Peon-1.7B-v1-Q4_0.gguf",
          expectedBytes: 973_589_888,
          sha256: "c30c2d598e4fc86f12956d5d9fb3d69f4fb228e1069dee5d36913b44329f373f",
          maxLayerTensorBytes: 7_077_888,
          targetSurfaces: ["browser_high_spec", "mobile_ios", "mobile_android"]
        },
        status: "active"
      }
    }
  }
}
