/**
 * Shared Tear `effectHost` client logic for `tuiClientHost` and `desktopClientHost`,
 * driving real `PsionicClient` over Tear's virtual HTTP/SSE switch.
 */
import { effect, effectHost } from "@anomaly/tear/host/effect"
import { PsionicClient } from "@openagentsinc/agent/client/index.ts"
import type { ApprovalDecision, SessionLogEntry } from "@openagentsinc/agent/protocol/index.ts"
import { Config, Context, Effect, Layer, Ref, Stream } from "effect"
import { HttpClient } from "effect/http"
import { SHARED_BEARER_TOKEN, SHARED_SESSION_ID } from "./psionicServerHost.ts"

export type ClientHostAction =
  | { readonly kind: "ensureSession" }
  | { readonly kind: "submitTurn"; readonly prompt: string; readonly wait: boolean }
  | { readonly kind: "abortTurn" }
  | {
      readonly kind: "settleApproval"
      readonly approvalID: string
      readonly decision: ApprovalDecision
    }
  | { readonly kind: "dropAndReconnectLog" }
  | { readonly kind: "syncLog" }

export type ClientHostReply =
  | { readonly kind: "ensureSession"; readonly ok: boolean }
  | {
      readonly kind: "submitTurn"
      readonly status: "accepted" | "busy_409" | "shutting_down_503" | "error"
    }
  | { readonly kind: "abortTurn"; readonly ok: boolean }
  | {
      readonly kind: "settleApproval"
      readonly approvalID: string
      readonly httpStatus: 200 | 409 | 404 | 503
    }
  | { readonly kind: "dropAndReconnectLog"; readonly resumedFromSeq: number }
  | { readonly kind: "syncLog"; readonly highestSeq: number }

export interface ClientHostSnapshot {
  readonly highestSeq: number
  readonly seqs: readonly number[]
  readonly digest: readonly string[]
  readonly postShutdownAccepted: number
  readonly settle200ByApproval: Readonly<Record<string, number>>
  readonly settle409ByApproval: Readonly<Record<string, number>>
}

interface InternalClientState {
  readonly highestSeq: number
  readonly entries: readonly SessionLogEntry[]
  readonly postShutdownAccepted: number
  readonly settle200ByApproval: Readonly<Record<string, number>>
  readonly settle409ByApproval: Readonly<Record<string, number>>
}

export function createPsionicClientProcessHost(role: "tui" | "desktop") {
  class ClientDriver extends Context.Service<
    ClientDriver,
    {
      readonly act: (action: ClientHostAction) => Effect.Effect<ClientHostReply>
      readonly snapshot: Effect.Effect<ClientHostSnapshot>
    }
  >()(`tear/PsionicClientDriver/${role}`) {
    static readonly layer = Layer.effect(
      ClientDriver,
      Effect.gen(function* () {
        const serverUrl = yield* Config.String("SERVER_URL")
        const plantedBug = yield* Config.String("PLANTED_BUG").pipe(Config.withDefault(""))
        const envBug = yield* Config.String("TEAR_PLANT_BUG").pipe(Config.withDefault(""))
        const bugActive = plantedBug === "double-approval-and-dup-seq" || envBug === "1"
        const httpClient = yield* HttpClient.HttpClient

        const psionic = PsionicClient.make({
          baseUrl: serverUrl,
          token: SHARED_BEARER_TOKEN,
          directory: "/workspace/shared",
          strictLoopback: false,
          httpClient
        })

        const stateRef = yield* Ref.make<InternalClientState>({
          highestSeq: 0,
          entries: [],
          postShutdownAccepted: 0,
          settle200ByApproval: {},
          settle409ByApproval: {}
        })

        const pullLogSince = (simulateBuggyDrop: boolean): Effect.Effect<number> =>
          Effect.gen(function* () {
            const cur = yield* Ref.get(stateRef)
            const cursor =
              bugActive && simulateBuggyDrop && cur.highestSeq > 0
                ? cur.highestSeq - 1
                : cur.highestSeq

            const collected = yield* psionic
              .followSessionLog(SHARED_SESSION_ID, {
                afterSeq: cursor,
                follow: false
              })
              .pipe(
                Stream.runCollect,
                Effect.orElseSucceed((): ReadonlyArray<SessionLogEntry> => [])
              )

            if (collected.length > 0) {
              yield* Ref.update(stateRef, (prev) => {
                const nextEntries = [...prev.entries]
                let maxSeq = prev.highestSeq
                for (const item of collected) {
                  if (bugActive && simulateBuggyDrop) {
                    nextEntries.push(item)
                    if (item.seq > maxSeq) maxSeq = item.seq
                  } else if (item.seq > maxSeq) {
                    nextEntries.push(item)
                    maxSeq = item.seq
                  }
                }
                return {
                  ...prev,
                  highestSeq: maxSeq,
                  entries: nextEntries
                }
              })
            }
            return cursor
          })

        const act = (action: ClientHostAction): Effect.Effect<ClientHostReply> => {
          switch (action.kind) {
            case "ensureSession":
              return psionic
                .createSession({
                  sessionID: SHARED_SESSION_ID,
                  cwd: "/workspace/shared",
                  permissionMode: "ask"
                })
                .pipe(
                  Effect.andThen(pullLogSince(false)),
                  Effect.as({ kind: "ensureSession" as const, ok: true }),
                  Effect.orElseSucceed(() => ({ kind: "ensureSession" as const, ok: true }))
                )

            case "submitTurn":
              return psionic
                .prompt(SHARED_SESSION_ID, {
                  prompt: action.prompt,
                  wait: action.wait
                })
                .pipe(
                  Effect.andThen(pullLogSince(false)),
                  Effect.as<ClientHostReply>({
                    kind: "submitTurn",
                    status: "accepted"
                  }),
                  Effect.catch(
                    (err): Effect.Effect<ClientHostReply> => {
                      if (err._tag === "SessionBusyError") {
                        return Effect.succeed({
                          kind: "submitTurn",
                          status: "busy_409"
                        })
                      }
                      if (err._tag === "ServerShuttingDownError") {
                        return Effect.succeed({
                          kind: "submitTurn",
                          status: "shutting_down_503"
                        })
                      }
                      return Effect.succeed({
                        kind: "submitTurn",
                        status: "error"
                      })
                    }
                  )
                )

            case "abortTurn":
              return psionic
                .abort(SHARED_SESSION_ID, { reason: "user", stopSession: false })
                .pipe(
                  Effect.andThen(pullLogSince(false)),
                  Effect.as({ kind: "abortTurn" as const, ok: true }),
                  Effect.orElseSucceed(() => ({ kind: "abortTurn" as const, ok: false }))
                )

            case "settleApproval":
              return psionic
                .settleApproval(SHARED_SESSION_ID, action.approvalID, {
                  decision: action.decision,
                  source: role
                })
                .pipe(
                  Effect.tap(() =>
                    Ref.update(stateRef, (prev) => ({
                      ...prev,
                      settle200ByApproval: {
                        ...prev.settle200ByApproval,
                        [action.approvalID]:
                          (prev.settle200ByApproval[action.approvalID] ?? 0) + 1
                      }
                    }))
                  ),
                  Effect.andThen(pullLogSince(false)),
                  Effect.as<ClientHostReply>({
                    kind: "settleApproval",
                    approvalID: action.approvalID,
                    httpStatus: 200
                  }),
                  Effect.catch(
                    (err): Effect.Effect<ClientHostReply> => {
                      if (err._tag === "ApprovalAlreadySettledError") {
                        return Ref.update(stateRef, (prev) => ({
                          ...prev,
                          settle409ByApproval: {
                            ...prev.settle409ByApproval,
                            [action.approvalID]:
                              (prev.settle409ByApproval[action.approvalID] ?? 0) + 1
                          }
                        })).pipe(
                          Effect.andThen(pullLogSince(false)),
                          Effect.as<ClientHostReply>({
                            kind: "settleApproval",
                            approvalID: action.approvalID,
                            httpStatus: 409
                          })
                        )
                      }
                      if (
                        err._tag === "ApprovalNotFoundError" ||
                        err._tag === "SessionNotFoundError"
                      ) {
                        return Effect.succeed({
                          kind: "settleApproval",
                          approvalID: action.approvalID,
                          httpStatus: 404
                        })
                      }
                      return Effect.succeed({
                        kind: "settleApproval",
                        approvalID: action.approvalID,
                        httpStatus: 503
                      })
                    }
                  )
                )

            case "dropAndReconnectLog":
              return pullLogSince(true).pipe(
                Effect.map((resumedFromSeq) => ({
                  kind: "dropAndReconnectLog" as const,
                  resumedFromSeq
                }))
              )

            case "syncLog":
              return pullLogSince(false).pipe(
                Effect.andThen(Ref.get(stateRef)),
                Effect.map((st) => ({
                  kind: "syncLog" as const,
                  highestSeq: st.highestSeq
                }))
              )
          }
        }

        const snapshot = Ref.get(stateRef).pipe(
          Effect.map(
            (st): ClientHostSnapshot => ({
              highestSeq: st.highestSeq,
              seqs: st.entries.map((e) => e.seq),
              digest: st.entries.map((e) => `${e.seq}:${e.type}`),
              postShutdownAccepted: st.postShutdownAccepted,
              settle200ByApproval: st.settle200ByApproval,
              settle409ByApproval: st.settle409ByApproval
            })
          )
        )

        return ClientDriver.of({ act, snapshot })
      })
    )
  }

  return effectHost({
    runtime: effect({ patchBuiltins: true }),
    layer: (tear) =>
      ClientDriver.layer.pipe(
        Layer.provide(tear.httpClient),
        Layer.provideMerge(tear.runtime)
      ),
    env: ({ urls, bug }) => ({
      SERVER_URL: urls["server"] ?? "",
      PLANTED_BUG: bug ?? "",
      TEAR_PLANT_BUG: process.env["TEAR_PLANT_BUG"] ?? ""
    }),
    act: (action: ClientHostAction) => ClientDriver.use((c) => c.act(action)),
    observe: () => ClientDriver.use((c) => c.snapshot)
  })
}
