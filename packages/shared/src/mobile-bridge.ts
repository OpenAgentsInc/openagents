export const PSIONIC_MOBILE_BRIDGE_SCHEMA_V1 = "oa.psionic.mobile.v1" as const

export const PSIONIC_MOBILE_RPC_METHODS = [
  "boot.getInitSnapshot",
  "boot.markInteractive",
  "core.ping",
  "device.haptic"
] as const

export type MobileBridgeRpcMethod = (typeof PSIONIC_MOBILE_RPC_METHODS)[number]

export interface MobileInitSnapshot {
  readonly schema: typeof PSIONIC_MOBILE_BRIDGE_SCHEMA_V1
  readonly os: "ios" | "android" | "web"
  readonly appVersion: string
  readonly buildNumber: string
  readonly delivery: "embedded" | "hmr" | "browser"
  readonly initialSeq: number
}

export interface MobileBridgeRpcParams {
  readonly ts?: number | undefined
  readonly seq?: number | undefined
  readonly style?: "light" | "medium" | "heavy" | undefined
}

export interface MobileBridgeRpcResult {
  readonly ok?: boolean | undefined
  readonly seq?: number | undefined
  readonly source?: string | undefined
}
