import type { DecisionEndpoint } from "../../providers/systemOneDecision.ts"
import {
  compactHistoryWithDecision,
  type CompactionHostState,
  type ManualCompactionOptions
} from "./coordinatorHost.ts"
import { compactMidTurnMessages } from "./midTurn.ts"
import { compactConversationWithDecision } from "./overflowAndDecision.ts"
import {
  buildSessionCompactionHost,
  resolveEffectiveEndpointContextWindow,
  type SessionCompactionTarget
} from "./sessionHelpers.ts"
import type { FileStateCacheValuesLike, PostCompactionTodoItem } from "./restoration.ts"
import type { TrackedFileStateCacheLike } from "./speculative.ts"
import { planProgressiveShakeCompaction, type ProgressiveShakeOptions } from "./shake.ts"
import { foldMiddleMessagesIntoLedger } from "./shakeLedger.ts"
import {
  requestSmolscanMarks,
  runSmolscanCompaction,
  type SmolscanCompactionOptions
} from "./smolscan.ts"
import {
  PsionicSpeculativeCompactionController,
  createPsionicBackgroundSummarizer,
  requestResponsesCompactEndpoint,
  type CreatePsionicBackgroundSummarizerOptions,
  type PsionicSpeculativeCompactionOptions
} from "./speculative.ts"
import { compactConversationHistory } from "./summarize.ts"
import type {
  CompactionDecisionSettingsLike,
  CompactionDecisionStoreLike,
  CompactionEndpointLike,
  CompactionMessageLike,
  CompactionRuntimeBindings
} from "./types.ts"

export function bindCompactionRuntime(bindings: CompactionRuntimeBindings) {
  class BoundPsionicSpeculativeCompactionController extends PsionicSpeculativeCompactionController {
    constructor(options: PsionicSpeculativeCompactionOptions = {}) {
      super({ ...options, bindings: options.bindings ?? bindings })
    }
  }

  return Object.freeze({
    PsionicSpeculativeCompactionController: BoundPsionicSpeculativeCompactionController,
    createPsionicBackgroundSummarizer: (options: CreatePsionicBackgroundSummarizerOptions = {}) =>
      createPsionicBackgroundSummarizer({ ...options, bindings: options.bindings ?? bindings }),
    requestResponsesCompactEndpoint: (
      endpoint: CompactionEndpointLike,
      historyMessages: ReadonlyArray<CompactionMessageLike>,
      options: Parameters<typeof requestResponsesCompactEndpoint>[2] = {}
    ) =>
      requestResponsesCompactEndpoint(endpoint, historyMessages, {
        ...options,
        bindings: options.bindings ?? bindings
      }),
    compactConversationHistory: <TMessage extends CompactionMessageLike = CompactionMessageLike>(
      endpoint: CompactionEndpointLike,
      history: ReadonlyArray<TMessage>,
      options: Parameters<typeof compactConversationHistory>[2] = {}
    ) =>
      compactConversationHistory(endpoint, history, {
        ...options,
        bindings: options.bindings ?? bindings
      }),
    compactConversationWithDecision: <
      TMessage extends CompactionMessageLike = CompactionMessageLike
    >(
      endpoint: CompactionEndpointLike,
      decisionEndpoint: DecisionEndpoint | undefined,
      history: ReadonlyArray<TMessage>,
      options: {
        readonly focus?: string | undefined
        readonly keepRecentCount?: number | undefined
        readonly decisionSettings?: CompactionDecisionSettingsLike | undefined
        readonly store?: CompactionDecisionStoreLike | undefined
        readonly signal?: AbortSignal | undefined
        readonly fetchImpl?: typeof fetch | undefined
        readonly retry?: unknown
        readonly bindings?: CompactionRuntimeBindings | undefined
      } = {}
    ) =>
      compactConversationWithDecision(endpoint, decisionEndpoint, history, {
        ...options,
        bindings: options.bindings ?? bindings
      }),
    compactHistoryWithDecision: <TMessage extends CompactionMessageLike = any>(
      host: CompactionHostState<TMessage>,
      focus?: string,
      options: ManualCompactionOptions<TMessage> = {}
    ) =>
      compactHistoryWithDecision(host, focus, {
        ...options,
        bindings: options.bindings ?? host.bindings ?? bindings
      }),
    runSmolscanCompaction: <TMessage extends CompactionMessageLike = CompactionMessageLike>(
      history: ReadonlyArray<TMessage>,
      options: SmolscanCompactionOptions<TMessage> = {}
    ) =>
      runSmolscanCompaction(history, {
        ...options,
        bindings: options.bindings ?? bindings
      }),
    requestSmolscanMarks: <TMessage extends CompactionMessageLike = CompactionMessageLike>(
      input: Parameters<typeof requestSmolscanMarks<TMessage>>[0]
    ) =>
      requestSmolscanMarks({
        ...input,
        bindings: input.bindings ?? bindings
      }),
    foldMiddleMessagesIntoLedger: (
      middleMessages: ReadonlyArray<CompactionMessageLike>,
      opts: Parameters<typeof foldMiddleMessagesIntoLedger>[1]
    ) =>
      foldMiddleMessagesIntoLedger(middleMessages, {
        ...opts,
        bindings: opts.bindings ?? bindings
      }),
    planProgressiveShakeCompaction: <
      TMessage extends CompactionMessageLike = CompactionMessageLike
    >(
      messages: ReadonlyArray<TMessage>,
      options: ProgressiveShakeOptions = {}
    ) =>
      planProgressiveShakeCompaction(messages, {
        ...options,
        bindings: options.bindings ?? bindings
      }),
    compactMidTurnMessages: <TMessage extends CompactionMessageLike = CompactionMessageLike>(
      turnMessages: ReadonlyArray<TMessage>,
      options: Parameters<typeof compactMidTurnMessages>[1] = {}
    ) =>
      compactMidTurnMessages(turnMessages, {
        ...options,
        bindings: options.bindings ?? bindings
      }),
    resolveEffectiveEndpointContextWindow: (
      endpoint: CompactionEndpointLike,
      contextWindowOverride?: number,
      overrideBindings?: CompactionRuntimeBindings | undefined
    ) =>
      resolveEffectiveEndpointContextWindow(
        endpoint,
        contextWindowOverride,
        overrideBindings ?? bindings
      ),
    buildSessionCompactionHost: <
      TMessage extends CompactionMessageLike = any,
      TEndpoint extends CompactionEndpointLike = any,
      TCloudAuth = any,
      TFileCache extends FileStateCacheValuesLike & TrackedFileStateCacheLike = any,
      TTodoStore extends { list(): ReadonlyArray<PostCompactionTodoItem> } = any,
      TGoalStore extends { getGoal(): { readonly objective: string } | undefined } = any
    >(
      session: SessionCompactionTarget<TEndpoint, TCloudAuth, TFileCache, TTodoStore, TGoalStore>,
      priv: Parameters<
        typeof buildSessionCompactionHost<
          TMessage,
          TEndpoint,
          TCloudAuth,
          TFileCache,
          TTodoStore,
          TGoalStore
        >
      >[1]
    ) =>
      buildSessionCompactionHost<
        TMessage,
        TEndpoint,
        TCloudAuth,
        TFileCache,
        TTodoStore,
        TGoalStore
      >(session, {
        ...priv,
        bindings: priv.bindings ?? bindings
      })
  })
}
