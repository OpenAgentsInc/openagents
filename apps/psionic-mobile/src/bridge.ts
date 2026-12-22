import {
  type MobileBridgeRpcMethod,
  type MobileBridgeRpcParams,
  type MobileBridgeRpcResult,
  type MobileInitSnapshot,
  PSIONIC_MOBILE_BRIDGE_SCHEMA_V1
} from "@openagentsinc/shared/mobile-bridge.ts"

export type {
  MobileBridgeRpcMethod,
  MobileBridgeRpcParams,
  MobileBridgeRpcResult,
  MobileInitSnapshot
}

interface BridgeReplyEnvelope {
  readonly id: string
  readonly ok: boolean
  readonly result?: unknown
  readonly error?: string
}

interface PsionicMobileWindow extends Window {
  __PSIONIC_MOBILE_INIT__?: Partial<MobileInitSnapshot>
  __psionicMobileRecv?: (payload: BridgeReplyEnvelope) => void
  webkit?: {
    readonly messageHandlers?: {
      readonly psionicMobile?: {
        readonly postMessage: (msg: unknown) => void
      }
    }
  }
}

const pendingCalls = new Map<
  string,
  {
    readonly resolve: (value: unknown) => void
    readonly reject: (reason: Error) => void
    readonly timer: ReturnType<typeof setTimeout>
  }
>()

let nextCallCounter = 0
let receiverInstalled = false

const ensureReceiverInstalled = (): void => {
  if (receiverInstalled || typeof window === "undefined") return
  const w = window as PsionicMobileWindow
  w.__psionicMobileRecv = (payload: BridgeReplyEnvelope) => {
    const entry = pendingCalls.get(payload.id)
    if (!entry) return
    pendingCalls.delete(payload.id)
    clearTimeout(entry.timer)
    if (payload.ok) {
      entry.resolve(payload.result)
    } else {
      entry.reject(new Error(payload.error ?? "Native bridge call failed"))
    }
  }
  receiverInstalled = true
}

export const readMobileInitSnapshot = (): MobileInitSnapshot => {
  const raw =
    typeof window !== "undefined"
      ? (window as PsionicMobileWindow).__PSIONIC_MOBILE_INIT__
      : undefined
  const hasIosHandler =
    typeof window !== "undefined" &&
    typeof (window as PsionicMobileWindow).webkit?.messageHandlers?.psionicMobile?.postMessage ===
      "function"
  return {
    schema: PSIONIC_MOBILE_BRIDGE_SCHEMA_V1,
    os: raw?.os === "ios" || hasIosHandler ? "ios" : raw?.os === "android" ? "android" : "web",
    appVersion: typeof raw?.appVersion === "string" ? raw.appVersion : "0.6.0",
    buildNumber: typeof raw?.buildNumber === "string" ? raw.buildNumber : "1",
    delivery:
      raw?.delivery === "embedded" || raw?.delivery === "hmr"
        ? raw.delivery
        : hasIosHandler
          ? "embedded"
          : "browser",
    initialSeq: typeof raw?.initialSeq === "number" ? raw.initialSeq : 1
  }
}

export const isNativeIosBridgeAvailable = (): boolean =>
  typeof window !== "undefined" &&
  typeof (window as PsionicMobileWindow).webkit?.messageHandlers?.psionicMobile?.postMessage ===
    "function"

const parseBridgeRpcResult = (raw: unknown): MobileBridgeRpcResult => {
  if (typeof raw !== "object" || raw === null) return {}
  const ok = "ok" in raw && typeof raw.ok === "boolean" ? raw.ok : undefined
  const seq = "seq" in raw && typeof raw.seq === "number" ? raw.seq : undefined
  const source = "source" in raw && typeof raw.source === "string" ? raw.source : undefined
  return { ok, seq, source }
}

export const invokeMobileBridgeRpc = (
  method: "boot.getInitSnapshot" | "boot.markInteractive" | "core.ping" | "device.haptic",
  params: MobileBridgeRpcParams = {}
): Promise<MobileBridgeRpcResult> => {
  ensureReceiverInstalled()
  if (!isNativeIosBridgeAvailable()) {
    // Deterministic browser/Vite dev fallback when running outside WKWebView.
    if (method === "core.ping") {
      const seq = typeof params.seq === "number" ? params.seq : 0
      const nextSeq = seq >= 0 && seq < 1_000_000 ? seq + 1 : -1
      return Promise.resolve({ seq: nextSeq, source: "ts-dev-fallback" })
    }
    if (method === "boot.getInitSnapshot") {
      const snap = readMobileInitSnapshot()
      return Promise.resolve({ ok: true, seq: snap.initialSeq, source: snap.delivery })
    }
    return Promise.resolve({ ok: true })
  }

  const w = window as PsionicMobileWindow
  const handler = w.webkit?.messageHandlers?.psionicMobile
  const id = `pmc-${++nextCallCounter}`

  return new Promise<MobileBridgeRpcResult>((resolve, reject) => {
    const timer = setTimeout(() => {
      pendingCalls.delete(id)
      reject(new Error(`Mobile bridge timeout on ${method}`))
    }, 5_000)

    pendingCalls.set(id, {
      resolve: (val) => resolve(parseBridgeRpcResult(val)),
      reject,
      timer
    })

    handler?.postMessage({ id, method, params })
  })
}

export const pingCoaxNative = async (
  currentSeq: number
): Promise<{ readonly seq: number; readonly source: string }> => {
  const res = await invokeMobileBridgeRpc("core.ping", { seq: currentSeq })
  const seq = typeof res.seq === "number" && res.seq > 0 ? res.seq : currentSeq + 1
  const source = typeof res.source === "string" ? res.source : "coax-c11"
  void invokeMobileBridgeRpc("device.haptic", { style: "light" }).catch(() => undefined)
  return { seq, source }
}
