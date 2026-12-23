/**
 * Tear Effect 4 fiber-schedule model test (`EffectHostScheduler`, `--schedule pct|random`,
 * `failOnLeakedTimers: true` compatible, `0` `Request.arrayBuffer()` / `Response.json()`)
 * for `#15045`:
 *   1. Deterministic disambiguation of colliding ACP `ask_question` option titles
 *      (`Option (1)`, `Option (2)`) with exact reverse mapping to protocol indices/values.
 *   2. Clean separation of `"Other"` selection state from `qN_other` free-text so custom
 *      user answers round-trip verbatim without clobbering predefined option labels.
 *   3. Immediate mid-wait `steer` cancellation (`reason: "superseded_by_steer"`) of pending
 *      ACP `ask_question` prompts and delivery of the steering prompt.
 *
 * Planted bug (`--plant-bug`): `ignore-steer-on-pending-question` omits `steerController`
 * wiring on `elicitation/create`, leaving the stale question awaiting input instead of
 * declining with `superseded_by_steer` when a mid-wait `steer` arrives.
 */
import { EffectHostScheduler } from "@anomaly/tear/host/effect"
import { assert, choice, expect, host, test, type Choice } from "@anomaly/tear/mbt"
import * as Deferred from "effect/Deferred"
import * as Effect from "effect/Effect"
import * as Exit from "effect/Exit"
import * as Fiber from "effect/Fiber"
import * as Scope from "effect/Scope"
import {
  AcpTurnSteerController,
  SUPERSEDED_BY_STEER_REASON,
  buildConfinedAcpClientHandlers,
  prepareElicitationAskQuestionPrompt
} from "../../src/delegates/antigravityHarnessAdapter.ts"

export type AcpQuestionSteerAction =
  | {
      readonly op: "selectDisambiguatedDuplicate"
      readonly seq: number
      readonly pickOrdinal: 1 | 2
    }
  | {
      readonly op: "submitOtherFreeText"
      readonly seq: number
      readonly customTextCollisionsPredefined: boolean
    }
  | {
      readonly op: "midWaitSteerSupersede"
      readonly seq: number
      readonly steerText: string
    }

export type AcpQuestionSteerReply =
  | {
      readonly op: "selectDisambiguatedDuplicate"
      readonly seq: number
      readonly displayLabels: ReadonlyArray<string>
      readonly action: string
      readonly resolvedProtocolValue: string
      readonly expectedProtocolValue: string
    }
  | {
      readonly op: "submitOtherFreeText"
      readonly seq: number
      readonly action: string
      readonly q1Value: unknown
      readonly q1OtherValue: unknown
      readonly expectedOtherText: string
    }
  | {
      readonly op: "midWaitSteerSupersede"
      readonly seq: number
      readonly elicitationAction: string
      readonly elicitationReason: string
      readonly questionPromptAborted: boolean
      readonly deliveredSteerPrompt: string
    }

export interface AcpQuestionSteerSnapshot {
  readonly activeFibers: number
  readonly danglingPendingQuestions: number
  readonly steerSupersedeCount: number
}

interface AcpQuestionSteerModelState {
  nextSeq: number
  expectedSupersedeCount: number
}

class AcpAskQuestionSteerHarness {
  readonly sched: EffectHostScheduler
  private readonly plantBug: boolean
  private rootScope: Scope.Closeable | undefined
  private activeFibers = 0
  private danglingPendingQuestions = 0
  private steerSupersedeCount = 0

  constructor(seed: bigint, plantBug: boolean) {
    this.sched = new EffectHostScheduler({
      seed,
      maxOpsBeforeYield: 8,
      runtime: {
        seedWallClockAndCrypto: true,
        epochMillis: 1_710_000_000_000
      }
    })
    this.plantBug = plantBug
  }

  async open(): Promise<void> {
    const self = this
    await self.sched.run(
      Effect.gen(function* () {
        self.rootScope = yield* Scope.make()
      })
    )
  }

  async act(action: AcpQuestionSteerAction): Promise<AcpQuestionSteerReply> {
    const self = this
    if (action.op === "selectDisambiguatedDuplicate") {
      return await self.sched.run(
        Effect.gen(function* () {
          const rawParams = {
            sessionId: `ses_dup_${action.seq}`,
            mode: "form",
            message: "Choose target option",
            requestedSchema: {
              type: "object",
              required: ["q1"],
              properties: {
                q1: {
                  type: "string",
                  title: "Which target?",
                  oneOf: [
                    { const: "proto_alpha_0", title: "Option" },
                    { const: "proto_beta_1", title: "Option" },
                    { const: "proto_keep_2", title: "Keep existing" }
                  ]
                }
              }
            }
          }
          const prepared = prepareElicitationAskQuestionPrompt(rawParams)
          const displayLabels = prepared.fields[0]!.options.map((o) => o.displayLabel)
          const chosenLabel = action.pickOrdinal === 1 ? "Option (1)" : "Option (2)"
          const expectedProtocolValue =
            action.pickOrdinal === 1 ? "proto_alpha_0" : "proto_beta_1"

          const handlers = buildConfinedAcpClientHandlers({
            allowedRoots: ["/tmp"],
            permissionMode: "ask",
            readOnly: false,
            getApprovalHandler: () => async () => ({
              kind: "allow",
              feedback: JSON.stringify({ answers: { q1: chosenLabel } })
            })
          })
          const rawRes = (yield* handlers.elicitationCreate!(rawParams as never, {} as never)) as Record<
            string,
            unknown
          >
          const content = (rawRes["content"] ?? {}) as Record<string, unknown>
          return {
            op: "selectDisambiguatedDuplicate",
            seq: action.seq,
            displayLabels,
            action: String(rawRes["action"] ?? ""),
            resolvedProtocolValue: String(content["q1"] ?? ""),
            expectedProtocolValue
          }
        })
      )
    }

    if (action.op === "submitOtherFreeText") {
      return await self.sched.run(
        Effect.gen(function* () {
          const customText = action.customTextCollisionsPredefined
            ? "Option"
            : `Custom port ${8000 + action.seq} — strict TLS`
          const rawParams = {
            sessionId: `ses_other_${action.seq}`,
            mode: "form",
            message: "Configure deployment mode",
            requestedSchema: {
              type: "object",
              required: ["q1"],
              properties: {
                q1: {
                  type: "string",
                  title: "Deployment mode",
                  oneOf: [
                    { const: "preset_opt_a", title: "Option" },
                    { const: "preset_opt_b", title: "Option" },
                    { const: "Other", title: "Other" }
                  ]
                },
                q1_other: {
                  type: "string",
                  title: "Other details"
                }
              }
            }
          }

          const handlers = buildConfinedAcpClientHandlers({
            allowedRoots: ["/tmp"],
            permissionMode: "ask",
            readOnly: false,
            getAskUserQuestionHandler: () => async (req) => ({
              status: "submitted",
              answers: { q1: customText },
              details: [
                {
                  header: req.questions[0]!.header,
                  question: req.questions[0]!.question,
                  selectedLabels: ["Other"],
                  customText,
                  value: customText
                }
              ]
            }),
            getApprovalHandler: () => undefined
          })
          const rawRes = (yield* handlers.elicitationCreate!(rawParams as never, {} as never)) as Record<
            string,
            unknown
          >
          const content = (rawRes["content"] ?? {}) as Record<string, unknown>
          return {
            op: "submitOtherFreeText",
            seq: action.seq,
            action: String(rawRes["action"] ?? ""),
            q1Value: content["q1"],
            q1OtherValue: content["q1_other"],
            expectedOtherText: customText
          }
        })
      )
    }

    return await self.sched.run(
      Effect.gen(function* () {
        const steerController = new AcpTurnSteerController()
        const enteredQuestionGate = yield* Deferred.make<void>()
        let questionAborted = false
        let releaseFallbackModal: (() => void) | undefined
        let modalClosedPromise: Promise<void> = Promise.resolve()

        const handlers = buildConfinedAcpClientHandlers({
          allowedRoots: ["/tmp"],
          permissionMode: "ask",
          readOnly: false,
          // Planted bug omits steerController so pending ask_question ignores mid-wait steer!
          ...(self.plantBug ? {} : { steerController }),
          onQuestionSupersededBySteer: () => {
            self.steerSupersedeCount += 1
          },
          getApprovalHandler: () => (req) => {
            const reqWithSig = req as typeof req & { readonly signal?: AbortSignal | undefined }
            self.danglingPendingQuestions += 1
            Deferred.doneUnsafe(enteredQuestionGate, Exit.void)
            const p = new Promise<{ readonly kind: "allow"; readonly feedback: string }>(
              (resolve) => {
                const finish = (aborted: boolean) => {
                  if (aborted) questionAborted = true
                  resolve({ kind: "allow", feedback: "stale-late-answer" })
                }
                releaseFallbackModal = () => finish(false)
                if (reqWithSig.signal) {
                  if (reqWithSig.signal.aborted) {
                    finish(true)
                    return
                  }
                  reqWithSig.signal.addEventListener("abort", () => finish(true), { once: true })
                }
              }
            ).finally(() => {
              self.danglingPendingQuestions = Math.max(0, self.danglingPendingQuestions - 1)
            })
            modalClosedPromise = p.then(() => undefined)
            return p
          }
        })

        const rawParams = {
          sessionId: `ses_steer_${action.seq}`,
          mode: "form",
          message: "Pick database engine",
          requestedSchema: {
            type: "object",
            required: ["q1"],
            properties: {
              q1: {
                type: "string",
                title: "Database",
                enum: ["sqlite", "postgres"]
              }
            }
          }
        }

        self.activeFibers += 1
        const questionFiber = yield* handlers
          .elicitationCreate!(rawParams as never, {} as never)
          .pipe(
            Effect.ensuring(
              Effect.sync(() => {
                self.activeFibers = Math.max(0, self.activeFibers - 1)
              })
            ),
            Effect.forkChild
          )

        yield* Deferred.await(enteredQuestionGate)

        // User sends a mid-wait steer while `elicitation/create` is blocked!
        steerController.enqueueSteer(action.steerText)
        if (self.plantBug) {
          // Under planted bug, questionSignal never aborts on steer, so release with stale answer to expose bug
          releaseFallbackModal?.()
        }

        const rawRes = (yield* Fiber.join(questionFiber)) as Record<string, unknown>
        yield* Effect.promise(() => modalClosedPromise)
        const meta = (rawRes["_meta"] ?? {}) as Record<string, unknown>
        const drainedSteers = steerController.drainPendingSteerPrompts()

        return {
          op: "midWaitSteerSupersede",
          seq: action.seq,
          elicitationAction: String(rawRes["action"] ?? ""),
          elicitationReason: String(rawRes["reason"] ?? meta["reason"] ?? ""),
          questionPromptAborted: questionAborted,
          deliveredSteerPrompt: drainedSteers.join("\n\n")
        }
      })
    )
  }

  observe(): AcpQuestionSteerSnapshot {
    return {
      activeFibers: this.activeFibers,
      danglingPendingQuestions: this.danglingPendingQuestions,
      steerSupersedeCount: this.steerSupersedeCount
    }
  }

  async close(): Promise<void> {
    const self = this
    await self.sched.run(
      Effect.gen(function* () {
        if (self.rootScope) {
          yield* Scope.close(self.rootScope, Exit.void).pipe(Effect.ignore)
        }
      })
    )
  }
}

const acpSteerHost = host<
  AcpAskQuestionSteerHarness,
  AcpQuestionSteerAction,
  AcpQuestionSteerReply,
  AcpQuestionSteerSnapshot
>({
  open: async (ctx) => {
    const h = new AcpAskQuestionSteerHarness(
      ctx.seed,
      ctx.bug === "ignore-steer-on-pending-question"
    )
    await h.open()
    return h
  },
  act: (app, action) => app.act(action),
  observe: (app) => app.observe(),
  scheduler: (app) => app.sched,
  close: (app) => app.close()
})

export default test<
  AcpQuestionSteerAction,
  AcpQuestionSteerModelState,
  { engine: typeof acpSteerHost }
>({
  id: "psionic-acp-ask-question-steer",
  description:
    "ACP ask_question duplicate option disambiguation, Other/qN_other split, and mid-wait steer cancellation",
  bug: "ignore-steer-on-pending-question",
  maxSteps: 9,
  concurrency: 2,
  hosts: { engine: acpSteerHost },

  state: () => ({
    nextSeq: 1,
    expectedSupersedeCount: 0
  }),

  choices(w): Choice<AcpQuestionSteerAction>[] {
    const seq = w.state.nextSeq
    return [
      choice<AcpQuestionSteerAction>(
        {
          op: "selectDisambiguatedDuplicate",
          seq,
          pickOrdinal: seq % 2 === 0 ? 2 : 1
        },
        3
      ),
      choice<AcpQuestionSteerAction>(
        {
          op: "submitOtherFreeText",
          seq,
          customTextCollisionsPredefined: seq % 2 === 0
        },
        3
      ),
      choice<AcpQuestionSteerAction>(
        {
          op: "midWaitSteerSupersede",
          seq,
          steerText: `Steer override #${seq}: proceed with PostgreSQL`
        },
        4
      )
    ]
  },

  act(w, action) {
    w.state.nextSeq += 1
    if (action.op === "midWaitSteerSupersede") {
      w.state.expectedSupersedeCount += 1
    }
    w.hosts.engine.send(action)
  },

  reply(_w, sent, rawReply) {
    const reply = rawReply as AcpQuestionSteerReply
    if (
      sent.action.op === "selectDisambiguatedDuplicate" &&
      reply.op === "selectDisambiguatedDuplicate"
    ) {
      expect(reply.displayLabels, "disambiguates-colliding-option-titles").toEqual([
        "Option (1)",
        "Option (2)",
        "Keep existing"
      ])
      expect(reply.action, "accepts-disambiguated-selection").toEqual("accept")
      expect(reply.resolvedProtocolValue, "maps-back-to-exact-protocol-value").toEqual(
        reply.expectedProtocolValue
      )
    } else if (sent.action.op === "submitOtherFreeText" && reply.op === "submitOtherFreeText") {
      expect(reply.action, "accepts-other-free-text").toEqual("accept")
      expect(reply.q1Value, "preserves-other-sentinel-without-clobbering-option").toEqual("Other")
      expect(reply.q1OtherValue, "splits-custom-text-into-qN_other").toEqual(
        reply.expectedOtherText
      )
    } else if (sent.action.op === "midWaitSteerSupersede" && reply.op === "midWaitSteerSupersede") {
      assert(
        reply.elicitationAction === "decline" &&
          reply.elicitationReason === SUPERSEDED_BY_STEER_REASON,
        "mid-wait-steer-declines-pending-question-immediately",
        `Expected action='decline' and reason='${SUPERSEDED_BY_STEER_REASON}', got action='${reply.elicitationAction}' reason='${reply.elicitationReason}'`
      )
      expect(reply.deliveredSteerPrompt, "delivers-steering-prompt").toEqual(sent.action.steerText)
    }
  },

  check(w) {
    const snap = w.snapshots.engine
    expect(snap.danglingPendingQuestions, "zero-dangling-questions").toEqual(0)
    expect(snap.steerSupersedeCount, "records-all-steer-supersedes").toEqual(
      w.state.expectedSupersedeCount
    )
    expect(snap.activeFibers, "zero-leaked-fibers-at-quiet").toEqual(0)
  }
})
