/**
 * Tear Model-Based Test (`@anomaly/tear/mbt`) for `apps/web` `GitHubWebhookService`
 * primitives (`WebhookDeliveryDeduplicator`, `PrFixIterationTracker`, HMAC-SHA256
 * `computeGitHubWebhookSignature` / `verifyGitHubWebhookSignature`).
 */
import { assert, choice, expect, host, test, type Choice } from "@anomaly/tear/mbt"
import {
  computeGitHubWebhookSignature,
  PrFixIterationTracker,
  verifyGitHubWebhookSignature,
  WebhookDeliveryDeduplicator
} from "../../server/GitHubWebhookService.ts"

const SECRET = "tear_webhook_secret_v1"
const MAX_FIX_ITERS = 3

export type WebhookAction =
  | { readonly op: "deliver"; readonly deliveryId: string; readonly validSig: boolean }
  | { readonly op: "incrementFix"; readonly pr: number }
  | { readonly op: "resetFix"; readonly pr: number }

export interface WebhookReply {
  readonly op: WebhookAction["op"]
  readonly accepted: boolean
  readonly count?: number | undefined
}

export interface WebhookSnapshot {
  readonly acceptedCountByDelivery: Readonly<Record<string, number>>
  readonly invalidSignatureAccepted: number
  readonly maxPrFixCount: number
}

interface WebhookRef {
  seq: number
  recentDeliveries: string[]
}

class GitHubWebhookHarness {
  private readonly acceptDuplicateBug: boolean
  private readonly deduper = new WebhookDeliveryDeduplicator(64)
  private readonly tracker = new PrFixIterationTracker(64)
  private readonly acceptedByDelivery: Record<string, number> = {}
  private invalidSignatureAccepted = 0
  private maxPrFixCount = 0

  constructor(acceptDuplicateBug: boolean) {
    this.acceptDuplicateBug = acceptDuplicateBug
  }

  act(action: WebhookAction): WebhookReply {
    switch (action.op) {
      case "deliver": {
        const body = JSON.stringify({ delivery: action.deliveryId })
        const goodSig = computeGitHubWebhookSignature(body, SECRET)
        const sig = action.validSig ? goodSig : `${goodSig.slice(0, -1)}${goodSig.endsWith("a") ? "b" : "a"}`
        const sigOk = verifyGitHubWebhookSignature({
          rawBody: body,
          signature256Header: sig,
          secret: SECRET
        })
        if (!sigOk) {
          return { op: "deliver", accepted: false }
        }
        const isNew = this.acceptDuplicateBug ? true : this.deduper.recordIfNew(action.deliveryId)
        if (isNew) {
          this.acceptedByDelivery[action.deliveryId] =
            (this.acceptedByDelivery[action.deliveryId] ?? 0) + 1
          if (!action.validSig) {
            this.invalidSignatureAccepted += 1
          }
        }
        return { op: "deliver", accepted: isNew }
      }

      case "incrementFix": {
        const cur = this.tracker.getCount("OpenAgentsInc/openagents", action.pr)
        if (cur >= MAX_FIX_ITERS) {
          return { op: "incrementFix", accepted: false, count: cur }
        }
        const next = this.tracker.setCount("OpenAgentsInc/openagents", action.pr, cur + 1)
        if (next > this.maxPrFixCount) this.maxPrFixCount = next
        return { op: "incrementFix", accepted: true, count: next }
      }

      case "resetFix": {
        this.tracker.reset("OpenAgentsInc/openagents", action.pr)
        return { op: "resetFix", accepted: true, count: 0 }
      }
    }
  }

  observe(): WebhookSnapshot {
    return {
      acceptedCountByDelivery: { ...this.acceptedByDelivery },
      invalidSignatureAccepted: this.invalidSignatureAccepted,
      maxPrFixCount: this.maxPrFixCount
    }
  }
}

const webhookHost = host<GitHubWebhookHarness, WebhookAction, WebhookReply, WebhookSnapshot>({
  open: (ctx) => new GitHubWebhookHarness(ctx.bug === "accept-duplicate-delivery"),
  act: (app, action) => app.act(action),
  observe: (app) => app.observe()
})

export default test<WebhookAction, WebhookRef, { webhook: typeof webhookHost }>({
  id: "web-github-webhook",
  description:
    "GitHubWebhookService HMAC verification, delivery deduplication, and bounded PR fix iteration tracking",
  bug: "accept-duplicate-delivery",
  maxSteps: 14,
  hosts: { webhook: webhookHost },

  state: () => ({ seq: 1, recentDeliveries: [] }),

  choices(w): Choice<WebhookAction>[] {
    const seq = w.state.seq
    const out: Choice<WebhookAction>[] = [
      choice({ op: "deliver", deliveryId: `del_${seq}`, validSig: true }, 4),
      choice({ op: "deliver", deliveryId: `del_${seq}`, validSig: false }, 2),
      choice({ op: "incrementFix", pr: 101 }, 3),
      choice({ op: "incrementFix", pr: 102 }, 2),
      choice({ op: "resetFix", pr: 101 }, 1)
    ]
    if (w.state.recentDeliveries.length > 0) {
      const dup = w.state.recentDeliveries[w.state.recentDeliveries.length - 1]!
      out.push(choice({ op: "deliver", deliveryId: dup, validSig: true }, 5))
    }
    return out
  },

  act(w, action) {
    w.state.seq += 1
    if (action.op === "deliver" && action.validSig) {
      w.state.recentDeliveries = [...w.state.recentDeliveries.slice(-2), action.deliveryId]
    }
    w.hosts.webhook.send(action)
  },

  reply(_w, sent, rawReply) {
    const rep = rawReply as WebhookReply
    if (sent.action.op === "deliver" && !sent.action.validSig) {
      expect(rep.accepted, "invalid-hmac-rejected").toEqual(false)
    }
  },

  check(w) {
    const snap = w.snapshots.webhook
    expect(snap.invalidSignatureAccepted, "zero-invalid-sigs-accepted").toEqual(0)
    for (const [id, count] of Object.entries(snap.acceptedCountByDelivery)) {
      assert(
        count <= 1,
        "delivery-id-deduplicated",
        `delivery ${id} was accepted ${count} times`
      )
    }
    assert(
      snap.maxPrFixCount <= MAX_FIX_ITERS,
      "pr-fix-iterations-bounded",
      `PR fix iteration count ${snap.maxPrFixCount} exceeded cap ${MAX_FIX_ITERS}`
    )
  }
})
