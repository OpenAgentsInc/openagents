/**
 * Tear Concurrent Model-Based Test (`@anomaly/tear/mbt`, `concurrency: 2`) for
 * Spark Wallet send idempotency (`SparkSendIdempotencyGuard`) and exact BigInt
 * keypad amount input (`applyAmountKey`).
 *
 * Harness-only planted bug (`--plant-bug`): `double-spend-race` (strictly
 * inside this test harness, never in shipped code) bypasses `acquire()` so
 * concurrent/rapid duplicate taps for the same send key execute twice.
 */
import { assert, choice, expect, host, test, type Choice } from "@anomaly/tear/mbt";
import {
  type AmountInputState,
  type AmountKey,
  applyAmountKey,
  createAmountInputState,
  MAX_INPUT_SATS,
} from "./amountInput.ts";
import { buildSparkSendKey, SparkSendIdempotencyGuard } from "./sparkSendKey.ts";

const BUG_ID = "double-spend-race";
const DEDUPE_WINDOW_MS = 30_000;

type WalletAction =
  | { readonly op: "key"; readonly key: AmountKey }
  | { readonly op: "send"; readonly dest: string; readonly amountSats: number; readonly nonce: string; readonly shouldFail: boolean }
  | { readonly op: "advanceClock"; readonly ms: number };

interface WalletReply {
  readonly op: WalletAction["op"];
  readonly allowed?: boolean;
  readonly sats: number;
}

interface WalletSnapshot {
  readonly sats: number;
  readonly doubleSendWithinWindow: number;
  readonly blockedRetryAfterFailure: number;
  readonly invalidSatsInvariant: boolean;
}

interface ModelState {
  step: number;
}

class SparkWalletHarness {
  private readonly plantBug: boolean;
  private nowMs = 1_700_000_000_000;
  private readonly guard: SparkSendIdempotencyGuard;
  private amountState: AmountInputState = createAmountInputState(0, "sats");
  private readonly lastSuccessAtByKey = new Map<string, number>();
  private readonly lastOutcomeFailedByKey = new Set<string>();
  private doubleSendWithinWindow = 0;
  private blockedRetryAfterFailure = 0;

  constructor(plantBug: boolean) {
    this.plantBug = plantBug;
    this.guard = new SparkSendIdempotencyGuard({
      dedupeWindowMs: DEDUPE_WINDOW_MS,
      now: () => this.nowMs,
    });
  }

  observe(): WalletSnapshot {
    const sats = this.amountState.sats;
    const invalidSatsInvariant =
      !Number.isInteger(sats) || sats < 0 || sats > MAX_INPUT_SATS;
    return {
      sats,
      doubleSendWithinWindow: this.doubleSendWithinWindow,
      blockedRetryAfterFailure: this.blockedRetryAfterFailure,
      invalidSatsInvariant,
    };
  }

  act(action: WalletAction): WalletReply {
    switch (action.op) {
      case "key": {
        this.amountState = applyAmountKey(this.amountState, action.key, {
          maxSats: MAX_INPUT_SATS,
        });
        return { op: "key", sats: this.amountState.sats };
      }
      case "advanceClock": {
        this.nowMs += action.ms;
        return { op: "advanceClock", sats: this.amountState.sats };
      }
      case "send": {
        const key = buildSparkSendKey({
          destination: action.dest,
          amountSats: action.amountSats,
          clientNonce: action.nonce,
        });

        if (this.plantBug) {
          // Harness-only planted bug: skips SparkSendIdempotencyGuard.acquire().
          const prevSuccess = this.lastSuccessAtByKey.get(key);
          if (prevSuccess !== undefined && this.nowMs - prevSuccess < DEDUPE_WINDOW_MS) {
            this.doubleSendWithinWindow += 1;
          }
          if (!action.shouldFail) {
            this.lastSuccessAtByKey.set(key, this.nowMs);
          }
          return { op: "send", allowed: true, sats: this.amountState.sats };
        }

        const grant = this.guard.acquire(key);
        if (!grant.allowed) {
          if (this.lastOutcomeFailedByKey.has(key)) {
            this.blockedRetryAfterFailure += 1;
          }
          return { op: "send", allowed: false, sats: this.amountState.sats };
        }

        const prevSuccess = this.lastSuccessAtByKey.get(key);
        if (prevSuccess !== undefined && this.nowMs - prevSuccess < DEDUPE_WINDOW_MS) {
          this.doubleSendWithinWindow += 1;
        }

        if (action.shouldFail) {
          this.guard.complete(key, "failed");
          this.lastOutcomeFailedByKey.add(key);
        } else {
          this.guard.complete(key, "succeeded");
          this.lastOutcomeFailedByKey.delete(key);
          this.lastSuccessAtByKey.set(key, this.nowMs);
        }
        return { op: "send", allowed: true, sats: this.amountState.sats };
      }
    }
  }
}

const walletHost = host<SparkWalletHarness, WalletAction, WalletReply, WalletSnapshot>({
  open: (ctx) => new SparkWalletHarness(ctx.bug === BUG_ID),
  act: (app, action) => app.act(action),
  observe: (app) => app.observe(),
});

export default test<WalletAction, ModelState, { wallet: typeof walletHost }>({
  id: "spark-wallet-send-idempotency-and-keypad",
  description:
    "SparkSendIdempotencyGuard prevents accidental double-sends within dedupeWindowMs while allowing immediate retry after failure, and amountInput stays exact integer sats",
  bug: BUG_ID,
  maxSteps: 18,
  concurrency: 2,
  hosts: { wallet: walletHost },

  state: () => ({ step: 0 }),

  choices(): Choice<WalletAction>[] {
    return [
      choice({ op: "key", key: "1" }, 2),
      choice({ op: "key", key: "5" }, 2),
      choice({ op: "key", key: "000" }, 2),
      choice({ op: "key", key: "backspace" }, 1),
      choice({ op: "key", key: "clear" }, 1),
      choice({ op: "send", dest: "lnbc2100n1test", amountSats: 2100, nonce: "n1", shouldFail: false }, 4),
      choice({ op: "send", dest: "lnbc2100n1test", amountSats: 2100, nonce: "n1", shouldFail: true }, 2),
      choice({ op: "send", dest: "sp1alice", amountSats: 5000, nonce: "n2", shouldFail: false }, 3),
      choice({ op: "advanceClock", ms: 5_000 }, 2),
      choice({ op: "advanceClock", ms: 35_000 }, 2),
    ];
  },

  act(w, action) {
    w.state.step += 1;
    w.hosts.wallet.send(action);
  },

  check(w) {
    const snap = w.snapshots.wallet;
    expect(snap.doubleSendWithinWindow, "zero-double-sends-within-dedupe-window").toEqual(0);
    expect(snap.blockedRetryAfterFailure, "failed-send-never-blocks-immediate-retry").toEqual(0);
    assert(!snap.invalidSatsInvariant, "amount-input-always-valid-integer-sats");
  },
});
