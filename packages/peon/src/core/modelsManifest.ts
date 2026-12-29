// Canonical manifest builder for Peon's browser model tiers.
// Schema ID is imported from `protocols/proto/peon/models-manifest-v1.json` (single source of truth).

import manifestSchema from "../../../../protocols/proto/peon/models-manifest-v1.json" with { type: "json" }

export const PEON_MODELS_MANIFEST_SCHEMA_ID: string = manifestSchema.$id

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
      readonly expectedBytes: number
      readonly zq8Sha256: string
      readonly status: "scheduled_m2" | "active"
    }
    readonly tier2: {
      readonly id: string
      readonly expectedBytes: number
      readonly status: "scheduled_m3" | "active"
    }
  }
}

export function buildPeonModelsManifest(): PeonModelsManifestV1 {
  return {
    schema: PEON_MODELS_MANIFEST_SCHEMA_ID,
    milestone: "M1",
    tiers: {
      tier0: {
        id: "peon-core-wasm",
        url: "/wasm/peon-core.wasm",
        demoPackUrl: "/demo/openagents-peon-demo.oarp1.zst",
        status: "active"
      },
      tier1: {
        id: "zealot-gate-96m-q8-v1",
        expectedBytes: 95_171_520,
        zq8Sha256: "a7674c0e1f7d33844ad6161131f23ac942355454107e077626edfc9f8b1e7a88",
        status: "scheduled_m2"
      },
      tier2: {
        id: "qwen3-0.6b-q4_0",
        expectedBytes: 382_000_000,
        status: "scheduled_m3"
      }
    }
  }
}
