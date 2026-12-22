/**
 * Tear Effect 4 Model-Based Concurrency & Security Suite (`@anomaly/tear/mbt` +
 * `EffectHostScheduler`) for Mode-1 Direct Mobile Pairing (`Wave D1`).
 *
 * Concurrently drives `HostPairingCoordinator`, `verifyServerBearerToken`,
 * `shouldRedirectConnectPreview`, `issueSessionFileTicket`, `verifySessionFileTicket`,
 * `getMobileCorsHeaders`, and `ExternalHarnessCatalog` under PCT fiber scheduling (`concurrency: 2`):
 *   1. `mintOffer` (`local_owner` mints single-use 5m code, Bidi-sanitizes hostName)
 *   2. `shouldRedirectConnectPreview` (`Accept: text/html` preview-bot safety -> `302`
 *      redirect WITHOUT spending the single-use code!)
 *   3. Overlapping `redeemOffer` (`concurrency: 2`) -> strictly 1 winner receives
 *      400-day `pss1.*` HMAC session token; losing racer gets `409`
 *   4. `pairedRequest` boundary (`OPC-16`): `pss1.*` authenticates as `paired_remote`
 *      (never `local_owner`), while `MASTER_TOKEN` authenticates as `local_owner`
 *   5. `revokeDevice` immediately invalidates revoked `pss1.*` tokens without
 *      invalidating sibling paired devices
 *
 * Planted bug (`--plant-bug`): `preview-bot-spends-code` (harness-only, never in
 * shipped code) simulates an unhardened connect route where link-preview bots spend
 * the single-use code before the user redeems it.
 */
import * as Effect from "effect/Effect"
import * as Exit from "effect/Exit"
import * as Scope from "effect/Scope"
import { assert, choice, expect, host, test, type Choice } from "@anomaly/tear/mbt"
import { EffectHostScheduler, labelTask } from "@anomaly/tear/host/effect"
import { ExternalHarnessCatalog } from "../externalHarnessCatalog.ts"
import { getMobileCorsHeaders } from "../mobilePairingRoutes.ts"
import {
  HostPairingCoordinator,
  issueSessionFileTicket,
  shouldRedirectConnectPreview,
  verifyServerBearerToken,
  verifySessionFileTicket
} from "../pairingAuth.ts"

const MASTER_TOKEN = "oa_tear_master_service_json_secret_256bit"

export type MobilePairingTearAction =
  | { readonly op: "mintCode"; readonly slot: number }
  | { readonly op: "previewBotFetch"; readonly code: string }
  | { readonly op: "raceRedeemCode"; readonly code: string }
  | { readonly op: "probePairedAccess"; readonly deviceId: string }
  | { readonly op: "attackOwnerPrivilege"; readonly deviceId: string }
  | { readonly op: "revokeDevice"; readonly deviceId: string }

export interface MobilePairingTearReply {
  readonly op: MobilePairingTearAction["op"]
  readonly ok: boolean
}

export interface MobilePairingTearSnapshot {
  readonly activeCodes: readonly string[]
  readonly activeDeviceIds: readonly string[]
  readonly previewBurnedCodeViolations: number
  readonly doubleRedeemWinnerViolations: number
  readonly pairedPrivilegeEscalationViolations: number
  readonly revokedTokenAcceptedViolations: number
  readonly validPairedAccessFailures: number
}

interface PairedTokenSlot {
  readonly deviceId: string
  readonly token: string
  revoked: boolean
}

class MobilePairingTearHarness {
  readonly sched: EffectHostScheduler
  private readonly plantPreviewSpendsBug: boolean
  private scope!: Scope.Closeable
  private readonly coordinator = new HostPairingCoordinator()
  private readonly catalog = new ExternalHarnessCatalog({ roots: [] })
  private clockMs = 1_766_400_000_000

  private readonly unredeemedCodes = new Set<string>()
  private readonly previewedCodes = new Set<string>()
  private readonly winnersByCode = new Map<string, number>()
  private readonly tokensByDevice = new Map<string, PairedTokenSlot>()

  private previewBurnedCodeViolations = 0
  private doubleRedeemWinnerViolations = 0
  private pairedPrivilegeEscalationViolations = 0
  private revokedTokenAcceptedViolations = 0
  private validPairedAccessFailures = 0

  constructor(seed: bigint, bug?: string) {
    this.sched = new EffectHostScheduler({
      seed,
      maxOpsBeforeYield: 6,
      runtime: {
        seedWallClockAndCrypto: true,
        epochMillis: 1_766_400_000_000
      }
    })
    this.plantPreviewSpendsBug = bug === "preview-bot-spends-code"
  }

  async boot(): Promise<void> {
    const self = this
    await self.sched.run(
      Effect.gen(function* () {
        self.scope = yield* Scope.make()
      })
    )
  }

  act(action: MobilePairingTearAction): Promise<MobilePairingTearReply> {
    const self = this
    return self.sched.run(
      labelTask(
        `mobilePair:${action.op}`,
        Effect.gen(function* () {
          yield* Effect.yieldNow
          self.clockMs += 100

          switch (action.op) {
            case "mintCode": {
              const offer = self.coordinator.mintOffer({
                hostId: "srv_mobile_tear",
                hostName: "Mac\u202EStudio",
                candidateUrls: [{ kind: "lan", url: "http://127.0.0.1:49375" }],
                nowMs: self.clockMs
              })
              if (offer.hostName.includes("\u202E")) {
                self.pairedPrivilegeEscalationViolations += 1
              }
              self.unredeemedCodes.add(offer.code)
              self.winnersByCode.set(offer.code, 0)
              return { op: action.op, ok: true }
            }

            case "previewBotFetch": {
              if (self.plantPreviewSpendsBug) {
                self.coordinator.redeemOffer({
                  code: action.code,
                  masterSecret: MASTER_TOKEN,
                  serverId: "srv_mobile_tear",
                  version: "0.6.0",
                  deviceName: "SlackPreviewBot",
                  nowMs: self.clockMs
                })
              }
              const redirected = shouldRedirectConnectPreview(
                "text/html,application/xhtml+xml;q=0.9",
                undefined
              )
              const legitimateWinners = self.winnersByCode.get(action.code) ?? 0
              const peeked = self.coordinator.peekOffer(action.code, self.clockMs)
              if (
                !redirected ||
                (!self.plantPreviewSpendsBug && legitimateWinners === 0 && !peeked)
              ) {
                self.previewBurnedCodeViolations += 1
              }
              self.previewedCodes.add(action.code)
              return { op: action.op, ok: redirected }
            }

            case "raceRedeemCode": {
              const hadZeroWinnersBefore = (self.winnersByCode.get(action.code) ?? 0) === 0
              const [r1, r2] = yield* Effect.all(
                [
                  Effect.gen(function* () {
                    yield* Effect.yieldNow
                    return self.coordinator.redeemOffer({
                      code: action.code,
                      masterSecret: MASTER_TOKEN,
                      serverId: "srv_mobile_tear",
                      version: "0.6.0",
                      deviceName: "Phone A",
                      nowMs: self.clockMs
                    })
                  }),
                  Effect.gen(function* () {
                    yield* Effect.yieldNow
                    return self.coordinator.redeemOffer({
                      code: action.code,
                      masterSecret: MASTER_TOKEN,
                      serverId: "srv_mobile_tear",
                      version: "0.6.0",
                      deviceName: "Phone B",
                      nowMs: self.clockMs
                    })
                  })
                ],
                { concurrency: 2 }
              )

              self.unredeemedCodes.delete(action.code)
              for (const r of [r1, r2]) {
                if (r.ok) {
                  const next = (self.winnersByCode.get(action.code) ?? 0) + 1
                  self.winnersByCode.set(action.code, next)
                  if (next > 1) {
                    self.doubleRedeemWinnerViolations += 1
                  }
                  self.tokensByDevice.set(r.deviceId, {
                    deviceId: r.deviceId,
                    token: r.sessionToken,
                    revoked: false
                  })
                }
              }

              const totalWinners = self.winnersByCode.get(action.code) ?? 0
              if (hadZeroWinnersBefore && totalWinners === 0 && self.previewedCodes.has(action.code)) {
                self.previewBurnedCodeViolations += 1
              }
              return { op: action.op, ok: totalWinners === 1 }
            }

            case "probePairedAccess": {
              const slot = self.tokensByDevice.get(action.deviceId)
              if (!slot) return { op: action.op, ok: false }
              const principal = verifyServerBearerToken({
                authorizationHeaderOrToken: `Bearer ${slot.token}`,
                masterSecret: MASTER_TOKEN,
                nowMs: self.clockMs,
                revokedDeviceIds: self.coordinator.getRevokedDeviceIds()
              })
              const cors = getMobileCorsHeaders("psionic://app")
              const sessions = self.catalog.listSessions({ limit: 5 })
              const ticket = issueSessionFileTicket({
                masterSecret: MASTER_TOKEN,
                sessionId: "ses_tear",
                exactPath: "/workspace/a.png",
                nowMs: self.clockMs
              })
              const ticketValid = verifySessionFileTicket({
                ticket: ticket.ticket,
                masterSecret: MASTER_TOKEN,
                sessionId: "ses_tear",
                exactPath: "/workspace/a.png",
                nowMs: self.clockMs + 1_000
              })
              const ticketWrongPath = verifySessionFileTicket({
                ticket: ticket.ticket,
                masterSecret: MASTER_TOKEN,
                sessionId: "ses_tear",
                exactPath: "/etc/passwd",
                nowMs: self.clockMs + 1_000
              })

              if (slot.revoked) {
                if (principal.ok) {
                  self.revokedTokenAcceptedViolations += 1
                }
                return { op: action.op, ok: !principal.ok }
              }
              if (
                !principal.ok ||
                principal.callerKind !== "paired_remote" ||
                cors["access-control-allow-origin"] !== "psionic://app" ||
                !Array.isArray(sessions) ||
                !ticketValid ||
                ticketWrongPath
              ) {
                self.validPairedAccessFailures += 1
              }
              return { op: action.op, ok: principal.ok }
            }

            case "attackOwnerPrivilege": {
              const slot = self.tokensByDevice.get(action.deviceId)
              if (!slot || slot.revoked) return { op: action.op, ok: true }
              const principal = verifyServerBearerToken({
                authorizationHeaderOrToken: `Bearer ${slot.token}`,
                masterSecret: MASTER_TOKEN,
                nowMs: self.clockMs,
                revokedDeviceIds: self.coordinator.getRevokedDeviceIds()
              })
              const evilCors = getMobileCorsHeaders("https://evil.example")
              if (
                (principal.ok && principal.callerKind === "local_owner") ||
                Object.keys(evilCors).length > 0
              ) {
                self.pairedPrivilegeEscalationViolations += 1
              }
              return { op: action.op, ok: true }
            }

            case "revokeDevice": {
              const slot = self.tokensByDevice.get(action.deviceId)
              if (!slot) return { op: action.op, ok: false }
              const ok = self.coordinator.revokeDevice(action.deviceId)
              if (ok) slot.revoked = true
              const after = verifyServerBearerToken({
                authorizationHeaderOrToken: `Bearer ${slot.token}`,
                masterSecret: MASTER_TOKEN,
                nowMs: self.clockMs,
                revokedDeviceIds: self.coordinator.getRevokedDeviceIds()
              })
              if (after.ok) {
                self.revokedTokenAcceptedViolations += 1
              }
              return { op: action.op, ok: ok && !after.ok }
            }
          }
        })
      )
    )
  }

  snapshot(): MobilePairingTearSnapshot {
    return {
      activeCodes: [...this.unredeemedCodes.values()],
      activeDeviceIds: [...this.tokensByDevice.values()]
        .filter((d) => !d.revoked)
        .map((d) => d.deviceId),
      previewBurnedCodeViolations: this.previewBurnedCodeViolations,
      doubleRedeemWinnerViolations: this.doubleRedeemWinnerViolations,
      pairedPrivilegeEscalationViolations: this.pairedPrivilegeEscalationViolations,
      revokedTokenAcceptedViolations: this.revokedTokenAcceptedViolations,
      validPairedAccessFailures: this.validPairedAccessFailures
    }
  }

  async close(): Promise<void> {
    if (this.scope) {
      await this.sched.run(Scope.close(this.scope, Exit.void))
    }
  }
}

const pairingHost = host<
  MobilePairingTearHarness,
  MobilePairingTearAction,
  MobilePairingTearReply,
  MobilePairingTearSnapshot
>({
  open: async (ctx) => {
    const h = new MobilePairingTearHarness(ctx.seed, ctx.bug)
    await h.boot()
    return h
  },
  act: (h, a) => h.act(a),
  observe: (h) => h.snapshot(),
  scheduler: (h) => h.sched,
  close: (h) => h.close()
})

export default test<
  MobilePairingTearAction,
  { seq: number },
  { host: typeof pairingHost }
>({
  id: "mobile-direct-pairing",
  bug: "preview-bot-spends-code",
  maxSteps: 14,
  concurrency: 2,
  hosts: { host: pairingHost },
  state: () => ({ seq: 0 }),
  choices(w): Choice<MobilePairingTearAction>[] {
    const obs = w.snapshots.host
    const out: Choice<MobilePairingTearAction>[] = [
      choice({ op: "mintCode", slot: w.state.seq }, 4)
    ]
    if (obs.activeCodes.length > 0) {
      const code = obs.activeCodes[0]!
      out.push(
        choice({ op: "previewBotFetch", code }, 6),
        choice({ op: "raceRedeemCode", code }, 8)
      )
    }
    if (obs.activeDeviceIds.length > 0) {
      const devId = obs.activeDeviceIds[0]!
      out.push(
        choice({ op: "probePairedAccess", deviceId: devId }, 5),
        choice({ op: "attackOwnerPrivilege", deviceId: devId }, 5),
        choice({ op: "revokeDevice", deviceId: devId }, 3)
      )
    }
    return out
  },
  act(w, a) {
    w.state.seq += 1
    w.hosts.host.send(a)
  },
  check(w) {
    const obs = w.snapshots.host
    expect(obs.previewBurnedCodeViolations, "preview-bot-never-burns-code").toEqual(0)
    expect(obs.doubleRedeemWinnerViolations, "single-winner-code-redemption").toEqual(0)
    expect(obs.pairedPrivilegeEscalationViolations, "paired-token-owner-confinement").toEqual(0)
    expect(obs.revokedTokenAcceptedViolations, "revoked-device-immediate-401").toEqual(0)
    expect(obs.validPairedAccessFailures, "valid-paired-token-access").toEqual(0)
    assert(obs.doubleRedeemWinnerViolations === 0, "at-most-one-device-redeems-each-code")
  }
})
