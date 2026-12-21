import crypto from "node:crypto"
import { recordNonFatalError } from "@openagentsinc/shared/error-format.ts"
import { makeDeferredPromise, startCancellableDeadline } from "./asyncRuntime.ts"
import { SovereignRelayError } from "./errors.ts"
import type { SignedNostrEvent } from "./credentials.ts"
import type { SovereignCoreEngine } from "./sovereignCoreWasm.ts"

export interface NostrFilter {
  readonly ids?: ReadonlyArray<string>
  readonly authors?: ReadonlyArray<string>
  readonly kinds?: ReadonlyArray<number>
  readonly since?: number
  readonly until?: number
  readonly limit?: number
  readonly [tagQuery: `#${string}`]: ReadonlyArray<string> | undefined
}

export interface NostrSubscriptionHandle {
  readonly subId: string
  readonly close: () => void
}

export interface NostrPublishResult {
  readonly accepted: boolean
  readonly message: string
  readonly confirmedRelays?: ReadonlyArray<string> | undefined
  readonly independentConfirmedCount?: number | undefined
  readonly relayReceipts?: ReadonlyArray<{
    readonly relayUrl: string
    readonly accepted: boolean
    readonly message: string
    readonly latencyMs: number
  }> | undefined
}

/**
 * Shared transport contract implemented by both `NostrRelayClient` (single WebSocket)
 * and `MultiRelayPool` (quorum-replicated, deduplicated multi-relay pool).
 */
export interface NostrRelayLike {
  readonly relayUrl: string
  readonly relayUrls?: ReadonlyArray<string> | undefined
  readonly isMultiRelayPool?: boolean | undefined
  publishEvent(ev: SignedNostrEvent, timeoutMs?: number): Promise<NostrPublishResult>
  subscribe(
    filters: ReadonlyArray<NostrFilter>,
    onEvent: (ev: SignedNostrEvent) => void,
    onEose?: () => void
  ): NostrSubscriptionHandle
  queryEvents(
    filters: ReadonlyArray<NostrFilter>,
    timeoutMs?: number
  ): Promise<ReadonlyArray<SignedNostrEvent>>
  close(): void
}

export type NostrRelayTarget = string | ReadonlyArray<string> | NostrRelayLike

export function isNostrRelayLike(value: unknown): value is NostrRelayLike {
  return (
    typeof value === "object" &&
    value !== null &&
    !Array.isArray(value) &&
    typeof (value as NostrRelayLike).publishEvent === "function" &&
    typeof (value as NostrRelayLike).subscribe === "function" &&
    typeof (value as NostrRelayLike).queryEvents === "function" &&
    typeof (value as NostrRelayLike).close === "function"
  )
}

/**
 * Lightweight NIP-01 WebSocket Nostr relay client backed by Node >= 24 native `WebSocket`
 * and `SovereignCoreEngine` BIP-340 verification. Every network wait carries a hard timeout.
 */
export class NostrRelayClient implements NostrRelayLike {
  readonly relayUrl: string
  readonly isMultiRelayPool = false
  private readonly core: SovereignCoreEngine
  private readonly connAuthSecretHex: string
  private ws: WebSocket | null = null
  private authPromise: Promise<void> | null = null
  private onAuthChallengeArrived: (() => void) | null = null
  private readonly okWaiters = new Map<
    string,
    {
      readonly resolve: (res: NostrPublishResult) => void
      readonly reject: (err: Error) => void
      readonly cancelTimer: () => void
    }
  >()
  private readonly subs = new Map<
    string,
    {
      readonly onEvent: (ev: SignedNostrEvent) => void
      readonly onEose?: () => void
    }
  >()

  private constructor(relayUrl: string, core: SovereignCoreEngine, authSecretHex?: string) {
    this.relayUrl = relayUrl
    this.core = core
    this.connAuthSecretHex = authSecretHex ?? core.deriveKeypairFromSecret().secretHex
  }

  get relayUrls(): ReadonlyArray<string> {
    return [this.relayUrl]
  }

  get isOpen(): boolean {
    return this.ws !== null && this.ws.readyState === WebSocket.OPEN
  }

  static async connect(
    relayUrl: string,
    core: SovereignCoreEngine,
    optsOrTimeout?: number | { readonly timeoutMs?: number; readonly authSecretHex?: string }
  ): Promise<NostrRelayClient> {
    const timeoutMs =
      typeof optsOrTimeout === "number" ? optsOrTimeout : (optsOrTimeout?.timeoutMs ?? 8_000)
    const authSecretHex =
      typeof optsOrTimeout === "object" ? optsOrTimeout.authSecretHex : undefined
    const client = new NostrRelayClient(relayUrl, core, authSecretHex)
    await client.open(timeoutMs)
    const isLocal =
      relayUrl.startsWith("ws://127.0.0.1") || relayUrl.startsWith("ws://localhost")
    await client.waitForInitialAuthChallenge(isLocal ? 35 : 350)
    if (client.authPromise) {
      await client.authPromise
    }
    return client
  }

  private async waitForInitialAuthChallenge(maxWaitMs: number): Promise<void> {
    if (this.authPromise) return
    const { promise, resolve } = makeDeferredPromise<void>()
    const timer = startCancellableDeadline(maxWaitMs, () => {
      this.onAuthChallengeArrived = null
      resolve()
    })
    this.onAuthChallengeArrived = () => {
      timer.cancel()
      this.onAuthChallengeArrived = null
      resolve()
    }
    await promise
  }

  private async open(timeoutMs: number): Promise<void> {
    const { promise, resolve, reject } = makeDeferredPromise<void>()
    const ws = new WebSocket(this.relayUrl)
    const timer = startCancellableDeadline(timeoutMs, () => {
      try {
        ws.close()
      } catch (closeErr) {
        recordNonFatalError("sovereign/nostrRelayClient", closeErr, "open-timeout-close")
      }
      reject(
        new SovereignRelayError({
          relayUrl: this.relayUrl,
          code: "connect_timeout",
          message: `Timed out connecting to relay after ${timeoutMs}ms`
        })
      )
    })

    ws.addEventListener("open", () => {
      timer.cancel()
      this.ws = ws
      resolve()
    })

    ws.addEventListener("error", () => {
      timer.cancel()
      reject(
        new SovereignRelayError({
          relayUrl: this.relayUrl,
          code: "ws_error",
          message: `WebSocket error connecting to ${this.relayUrl}`
        })
      )
    })

    ws.addEventListener("message", (msg) => {
      const raw =
        typeof msg.data === "string"
          ? msg.data
          : msg.data instanceof ArrayBuffer
            ? Buffer.from(msg.data).toString("utf8")
            : String(msg.data)
      this.handleRawFrame(raw)
    })

    ws.addEventListener("close", () => {
      for (const [, w] of this.okWaiters) {
        w.cancelTimer()
        w.reject(
          new SovereignRelayError({
            relayUrl: this.relayUrl,
            code: "closed_before_ok",
            message: "Relay WebSocket closed before OK confirmation"
          })
        )
      }
      this.okWaiters.clear()
    })
    await promise
  }

  private handleRawFrame(raw: string): void {
    let parsed: unknown
    try {
      parsed = JSON.parse(raw)
    } catch {
      return
    }
    if (!Array.isArray(parsed) || parsed.length < 2) return
    const verb = parsed[0]

    if (verb === "AUTH" && typeof parsed[1] === "string") {
      const challenge = parsed[1]
      this.authPromise = this.respondNip42Auth(challenge).catch((err) => {
        recordNonFatalError("sovereign/nostrRelayClient", err, "respondNip42Auth")
      })
      this.onAuthChallengeArrived?.()
      return
    }

    if (verb === "OK" && typeof parsed[1] === "string") {
      const eventId = parsed[1]
      const accepted = Boolean(parsed[2])
      const message = typeof parsed[3] === "string" ? parsed[3] : ""
      const waiter = this.okWaiters.get(eventId)
      if (waiter) {
        waiter.cancelTimer()
        this.okWaiters.delete(eventId)
        waiter.resolve({
          accepted,
          message,
          confirmedRelays: accepted ? [this.relayUrl] : []
        })
      }
      return
    }

    if (verb === "EVENT" && typeof parsed[1] === "string" && parsed[2]) {
      const subId = parsed[1]
      const sub = this.subs.get(subId)
      if (!sub) return
      const ev = parsed[2] as SignedNostrEvent
      if (
        typeof ev.id === "string" &&
        typeof ev.pubkey === "string" &&
        typeof ev.sig === "string" &&
        typeof ev.kind === "number" &&
        typeof ev.created_at === "number" &&
        Array.isArray(ev.tags) &&
        typeof ev.content === "string" &&
        this.core.verifyNostrEvent(ev)
      ) {
        sub.onEvent(ev)
      }
      return
    }

    if (verb === "EOSE" && typeof parsed[1] === "string") {
      const sub = this.subs.get(parsed[1])
      sub?.onEose?.()
    }
  }

  private sendJson(frame: ReadonlyArray<unknown>): void {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) {
      throw new SovereignRelayError({
        relayUrl: this.relayUrl,
        code: "ws_not_open",
        message: "Relay WebSocket is not open"
      })
    }
    this.ws.send(JSON.stringify(frame))
  }

  private async respondNip42Auth(challenge: string): Promise<void> {
    const authEv = this.core.signNostrEventSingleKey(this.connAuthSecretHex, {
      created_at: Math.floor(Date.now() / 1000),
      kind: 22242,
      tags: [
        ["relay", this.relayUrl],
        ["challenge", challenge]
      ],
      content: ""
    })
    const { promise, resolve, reject } = makeDeferredPromise<void>()
    const timer = startCancellableDeadline(5_000, () => {
      this.okWaiters.delete(authEv.id)
      reject(
        new SovereignRelayError({
          relayUrl: this.relayUrl,
          code: "nip42_timeout",
          message: "Timed out awaiting NIP-42 AUTH OK"
        })
      )
    })
    this.okWaiters.set(authEv.id, {
      resolve: (res) => {
        if (res.accepted) resolve()
        else
          reject(
            new SovereignRelayError({
              relayUrl: this.relayUrl,
              code: "nip42_rejected",
              message: `NIP-42 AUTH rejected: ${res.message}`
            })
          )
      },
      reject,
      cancelTimer: timer.cancel
    })
    this.sendJson(["AUTH", authEv])
    await promise
  }

  async publishEvent(ev: SignedNostrEvent, timeoutMs = 8_000): Promise<NostrPublishResult> {
    if (this.authPromise) {
      await this.authPromise
    }
    const attempt = async (): Promise<NostrPublishResult> => {
      const { promise, resolve, reject } = makeDeferredPromise<NostrPublishResult>()
      const timer = startCancellableDeadline(timeoutMs, () => {
        this.okWaiters.delete(ev.id)
        reject(
          new SovereignRelayError({
            relayUrl: this.relayUrl,
            code: "ok_timeout",
            message: `Timed out awaiting OK for event ${ev.id}`
          })
        )
      })
      this.okWaiters.set(ev.id, { resolve, reject, cancelTimer: timer.cancel })
      try {
        this.sendJson(["EVENT", ev])
      } catch (err) {
        timer.cancel()
        this.okWaiters.delete(ev.id)
        reject(err instanceof Error ? err : new Error(String(err)))
      }
      return await promise
    }

    const first = await attempt()
    if (!first.accepted && first.message.startsWith("auth-required:") && this.authPromise) {
      await this.authPromise
      return await attempt()
    }
    return first
  }

  subscribe(
    filters: ReadonlyArray<NostrFilter>,
    onEvent: (ev: SignedNostrEvent) => void,
    onEose?: () => void
  ): NostrSubscriptionHandle {
    const subId = `sub-${crypto.randomUUID().slice(0, 12)}`
    this.subs.set(subId, {
      onEvent,
      ...(onEose ? { onEose } : {})
    })
    this.sendJson(["REQ", subId, ...filters])
    return {
      subId,
      close: () => {
        if (this.subs.delete(subId)) {
          if (this.ws && this.ws.readyState === WebSocket.OPEN) {
            this.ws.send(JSON.stringify(["CLOSE", subId]))
          }
        }
      }
    }
  }

  async queryEvents(
    filters: ReadonlyArray<NostrFilter>,
    timeoutMs = 8_000
  ): Promise<ReadonlyArray<SignedNostrEvent>> {
    const { promise, resolve, reject } = makeDeferredPromise<ReadonlyArray<SignedNostrEvent>>()
    const collected: Array<SignedNostrEvent> = []
    let handle: NostrSubscriptionHandle | null = null
    const timer = startCancellableDeadline(timeoutMs, () => {
      handle?.close()
      reject(
        new SovereignRelayError({
          relayUrl: this.relayUrl,
          code: "eose_timeout",
          message: `Timed out awaiting EOSE after ${timeoutMs}ms`
        })
      )
    })
    try {
      handle = this.subscribe(
        filters,
        (ev) => {
          collected.push(ev)
        },
        () => {
          timer.cancel()
          handle?.close()
          resolve(collected)
        }
      )
    } catch (err) {
      timer.cancel()
      handle?.close()
      reject(err instanceof Error ? err : new Error(String(err)))
    }
    return await promise
  }

  close(): void {
    for (const [, w] of this.okWaiters) {
      w.cancelTimer()
    }
    this.okWaiters.clear()
    this.subs.clear()
    if (this.ws) {
      try {
        this.ws.close()
      } catch (err) {
        recordNonFatalError("sovereign/nostrRelayClient", err, "close")
      }
      this.ws = null
    }
  }
}
