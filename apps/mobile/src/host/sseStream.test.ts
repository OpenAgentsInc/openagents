import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { PairedHostRecord } from "./hostClient.ts";
import {
  buildSessionSseUrl,
  createSessionEventStream,
  DEFAULT_COMPRESSED_HEADERS,
  raceRoutesOnForegroundWake,
  SessionSseController,
  setNativeHostLink,
  type NativeOAHostLink,
} from "./sseStream.ts";
import type { RawSseSessionEvent } from "./transcriptParser.ts";

function makeTestHost(overrides?: Partial<PairedHostRecord>): PairedHostRecord {
  return {
    serverId: "srv_test_1",
    hostName: "Mac Studio",
    version: "0.7.0",
    activeUrl: "https://mac.tailnet.ts.net:49375",
    activeKind: "tailscale",
    sessionToken: "tok_secret_123",
    deviceId: "dev_iphone_1",
    expiresAt: "2027-01-01T00:00:00Z",
    candidateUrls: [
      { kind: "lan", url: "http://192.168.1.42:49375" },
      { kind: "tailscale", url: "https://mac.tailnet.ts.net:49375" },
      { kind: "public", url: "https://relay.openagents.example" },
    ],
    ...overrides,
  };
}

class FakeNativeHostLink implements NativeOAHostLink {
  readonly openCalls: Array<{
    readonly streamId: string;
    readonly url: string;
    readonly authToken: string;
    readonly lastEventId?: string;
  }> = [];
  readonly closeCalls: string[] = [];
  backgroundDurationMs = 0;

  private frameListener?: (
    streamId: string,
    eventType: string,
    data: string,
    eventId: string,
  ) => void;
  private errorListener?: (streamId: string, code: number, message: string) => void;
  private networkListener?: (status: string) => void;

  openSseStream(streamId: string, url: string, authToken: string, lastEventId?: string): void {
    this.openCalls.push({ streamId, url, authToken, lastEventId });
  }

  closeSseStream(streamId: string): void {
    this.closeCalls.push(streamId);
  }

  setSseFrameListener(
    callback:
      | ((streamId: string, eventType: string, data: string, eventId: string) => void)
      | undefined,
  ): void {
    this.frameListener = callback;
  }

  setSseErrorListener(
    callback: ((streamId: string, code: number, message: string) => void) | undefined,
  ): void {
    this.errorListener = callback;
  }

  setNetworkChangeListener(callback: ((status: string) => void) | undefined): void {
    this.networkListener = callback;
  }

  getLastBackgroundDurationMs(): number {
    return this.backgroundDurationMs;
  }

  emitFrame(streamId: string, eventType: string, data: string, eventId = ""): void {
    this.frameListener?.(streamId, eventType, data, eventId);
  }

  emitError(streamId: string, code: number, message: string): void {
    this.errorListener?.(streamId, code, message);
  }

  emitNetworkChange(status: string): void {
    this.networkListener?.(status);
  }
}

afterEach(() => {
  vi.useRealTimers();
  setNativeHostLink(undefined);
});

describe("sseStream", () => {
  it("exports compressed headers and builds follow=true SSE URLs", () => {
    expect(DEFAULT_COMPRESSED_HEADERS).toEqual({
      "Accept-Encoding": "zstd, gzip",
    });
    expect(buildSessionSseUrl("http://192.168.1.42:49375/", "sess/42", 17)).toBe(
      "http://192.168.1.42:49375/api/session/sess%2F42/log?after=17&follow=true",
    );
  });

  it("emits incremental SSE frames immediately with zero HTTP fallback polling while healthy", () => {
    vi.useFakeTimers();
    const fakeBridge = new FakeNativeHostLink();
    const host = makeTestHost();
    const received: RawSseSessionEvent[] = [];
    const fallbackFetch = vi.fn(async () => ({ ok: true, events: [] }));

    const controller = new SessionSseController({
      host,
      sessionId: "sess_1",
      initialSeq: 0,
      nativeBridge: fakeBridge,
      fallbackFetch,
      jitterRatio: 0,
      onEvents: (events) => received.push(...events),
    });

    controller.start();
    expect(controller.getMode()).toBe("sse");
    expect(controller.isNativeSseActive()).toBe(true);
    expect(fakeBridge.openCalls).toHaveLength(1);
    expect(fakeBridge.openCalls[0]?.url).toBe(
      "https://mac.tailnet.ts.net:49375/api/session/sess_1/log?after=0&follow=true",
    );
    expect(fakeBridge.openCalls[0]?.authToken).toBe("tok_secret_123");

    const streamId = controller.getStreamId();
    fakeBridge.emitFrame(
      streamId,
      "message",
      JSON.stringify({ type: "turn_start", turnNumber: 1, prompt: "Hello", seq: 1 }),
      "1",
    );
    fakeBridge.emitFrame(
      streamId,
      "message",
      JSON.stringify({
        type: "turn_event",
        turnNumber: 1,
        seq: 2,
        event: { _tag: "Delta", text: "Hi there" },
      }),
      "2",
    );

    expect(received.map((e) => e.seq)).toEqual([1, 2]);
    expect(controller.getLastSeq()).toBe(2);

    // Advance well past old 320ms polling interval — zero HTTP fallback calls should happen.
    vi.advanceTimersByTime(5_000);
    expect(fallbackFetch).not.toHaveBeenCalled();

    controller.stop();
    expect(controller.getMode()).toBe("closed");
    expect(fakeBridge.closeCalls).toContain(streamId);
  });

  it("deduplicates seq across reconnect (?after=<seq>) and network transitions", () => {
    vi.useFakeTimers();
    const fakeBridge = new FakeNativeHostLink();
    const host = makeTestHost();
    const received: RawSseSessionEvent[] = [];

    const controller = new SessionSseController({
      host,
      sessionId: "sess_reconnect",
      initialSeq: 0,
      nativeBridge: fakeBridge,
      baseBackoffMs: 200,
      jitterRatio: 0,
      onEvents: (events) => received.push(...events),
    });

    controller.start();
    const streamId = controller.getStreamId();

    fakeBridge.emitFrame(
      streamId,
      "message",
      JSON.stringify({ type: "turn_start", seq: 10, turnNumber: 1, prompt: "Run tests" }),
      "10",
    );
    fakeBridge.emitFrame(
      streamId,
      "message",
      JSON.stringify({ type: "turn_event", seq: 11, event: { _tag: "Delta", text: "Running" } }),
      "11",
    );
    expect(received.map((e) => e.seq)).toEqual([10, 11]);

    // First transient error triggers exponential backoff reconnect with ?after=11 and Last-Event-ID=11.
    fakeBridge.emitError(streamId, -1005, "Network connection lost");
    expect(controller.getMode()).toBe("reconnecting");
    expect(fakeBridge.openCalls).toHaveLength(1);

    vi.advanceTimersByTime(200);
    expect(fakeBridge.openCalls).toHaveLength(2);
    expect(fakeBridge.openCalls[1]?.url).toBe(
      "https://mac.tailnet.ts.net:49375/api/session/sess_reconnect/log?after=11&follow=true",
    );
    expect(fakeBridge.openCalls[1]?.lastEventId).toBe("11");

    // Server replays overlapping seq 10 & 11 plus new seq 12 — duplicates must be dropped.
    fakeBridge.emitFrame(
      streamId,
      "message",
      JSON.stringify({ type: "turn_start", seq: 10, turnNumber: 1, prompt: "Run tests" }),
      "10",
    );
    fakeBridge.emitFrame(
      streamId,
      "message",
      JSON.stringify({ type: "turn_event", seq: 11, event: { _tag: "Delta", text: "Running" } }),
      "11",
    );
    fakeBridge.emitFrame(
      streamId,
      "message",
      JSON.stringify({ type: "turn_event", seq: 12, event: { _tag: "Done", text: "Passed" } }),
      "12",
    );

    expect(received.map((e) => e.seq)).toEqual([10, 11, 12]);
    expect(controller.getLastSeq()).toBe(12);

    // Wi-Fi -> cellular transition immediately reconnects with ?after=12.
    fakeBridge.emitNetworkChange("cellular");
    expect(fakeBridge.openCalls).toHaveLength(3);
    expect(fakeBridge.openCalls[2]?.url).toBe(
      "https://mac.tailnet.ts.net:49375/api/session/sess_reconnect/log?after=12&follow=true",
    );

    controller.stop();
  });

  it("falls back automatically to HTTP fetch when native SSE is unavailable", async () => {
    vi.useFakeTimers();
    const host = makeTestHost();
    const received: RawSseSessionEvent[] = [];
    const modes: string[] = [];

    let fetchCount = 0;
    const fallbackFetch = vi.fn(async (_h: PairedHostRecord, _sid: string, afterSeq: number) => {
      fetchCount += 1;
      if (fetchCount === 1) {
        expect(afterSeq).toBe(0);
        return {
          ok: true,
          events: [{ type: "turn_start", seq: 1, prompt: "Ping" }],
        };
      }
      expect(afterSeq).toBe(1);
      return {
        ok: true,
        events: [
          { type: "turn_start", seq: 1, prompt: "Ping" }, // duplicate should be filtered
          { type: "turn_complete", seq: 2 },
        ],
      };
    });

    const controller = new SessionSseController({
      host,
      sessionId: "sess_fallback",
      nativeBridge: null,
      fallbackFetch,
      fallbackPollIntervalMs: 500,
      onModeChange: (m) => modes.push(m),
      onEvents: (events) => received.push(...events),
    });

    controller.start();
    await vi.advanceTimersByTimeAsync(0);

    expect(controller.getMode()).toBe("fallback");
    expect(modes).toEqual(["fallback"]);
    expect(received.map((e) => e.seq)).toEqual([1]);

    await vi.advanceTimersByTimeAsync(500);
    expect(fallbackFetch).toHaveBeenCalledTimes(2);
    expect(received.map((e) => e.seq)).toEqual([1, 2]);

    controller.stop();
  });

  it("degrades to HTTP fallback after 3 consecutive native SSE failures", async () => {
    vi.useFakeTimers();
    const fakeBridge = new FakeNativeHostLink();
    const host = makeTestHost();
    const received: RawSseSessionEvent[] = [];
    const fallbackFetch = vi.fn(async () => ({
      ok: true,
      events: [{ type: "turn_complete", seq: 5 }],
    }));

    const controller = new SessionSseController({
      host,
      sessionId: "sess_3fail",
      nativeBridge: fakeBridge,
      fallbackFetch,
      baseBackoffMs: 100,
      maxConsecutiveFailures: 3,
      jitterRatio: 0,
      onEvents: (events) => received.push(...events),
    });

    controller.start();
    const streamId = controller.getStreamId();

    // Failure 1 -> reconnect after 100ms
    fakeBridge.emitError(streamId, 502, "Bad Gateway");
    expect(controller.getMode()).toBe("reconnecting");
    expect(fallbackFetch).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(100);
    expect(fakeBridge.openCalls).toHaveLength(2);

    // Failure 2 -> reconnect after 200ms
    fakeBridge.emitError(streamId, 502, "Bad Gateway");
    expect(controller.getMode()).toBe("reconnecting");
    expect(fallbackFetch).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(200);
    expect(fakeBridge.openCalls).toHaveLength(3);

    // Failure 3 -> degrades to HTTP fallback immediately
    fakeBridge.emitError(streamId, 502, "Bad Gateway");
    await vi.advanceTimersByTimeAsync(0);

    expect(controller.getMode()).toBe("fallback");
    expect(fallbackFetch).toHaveBeenCalledTimes(1);
    expect(received.map((e) => e.seq)).toEqual([5]);

    controller.stop();
  });

  it("skips foreground wake route-race when background duration <= 3000ms unless network changed", async () => {
    const host = makeTestHost();
    const probeFn = vi.fn(async () => ({ ok: true, rttMs: 10 }));

    const skipped = await raceRoutesOnForegroundWake(host, 2_500, probeFn);
    expect(skipped.raced).toBe(false);
    expect(skipped.switched).toBe(false);
    expect(probeFn).not.toHaveBeenCalled();

    const forced = await raceRoutesOnForegroundWake(host, 100, probeFn, {
      networkPathChanged: true,
    });
    expect(forced.raced).toBe(true);
    expect(probeFn).toHaveBeenCalledTimes(3);
  });

  it("races all candidate routes on >3000ms foreground wake with 150ms fast-winner window and picks fastest healthy route", async () => {
    vi.useFakeTimers();
    const host = makeTestHost();
    const abortedUrls: string[] = [];

    const probeFn = vi.fn(
      (url: string, _host: PairedHostRecord, signal: AbortSignal) =>
        new Promise<{ readonly ok: boolean; readonly rttMs: number; readonly version: string } | null>(
          (resolve) => {
            signal.addEventListener("abort", () => {
              abortedUrls.push(url);
              resolve(null);
            });

            if (url === "https://mac.tailnet.ts.net:49375") {
              // Responds first at 60ms with 60ms RTT
              setTimeout(() => resolve({ ok: true, rttMs: 60, version: "0.7.1" }), 60);
            } else if (url === "http://192.168.1.42:49375") {
              // Responds at 90ms (within the 150ms fast-winner window!) with lower reported RTT 14ms
              setTimeout(() => resolve({ ok: true, rttMs: 14, version: "0.7.1" }), 90);
            } else {
              // Public relay stalls past the 150ms window (at 1800ms) — should be aborted at 60 + 150 = 210ms!
              setTimeout(() => resolve({ ok: true, rttMs: 5, version: "0.7.1" }), 1_800);
            }
          },
        ),
    );

    const racePromise = raceRoutesOnForegroundWake(host, 4_500, probeFn);

    // At 60ms tailscale resolves, starting the 150ms fast-winner window (expires at 210ms).
    // At 90ms LAN resolves with 14ms RTT.
    // At 210ms fast-winner window closes, aborting the stalled public relay probe.
    await vi.advanceTimersByTimeAsync(220);
    const outcome = await racePromise;

    expect(outcome.raced).toBe(true);
    expect(outcome.switched).toBe(true);
    expect(outcome.winnerUrl).toBe("http://192.168.1.42:49375");
    expect(outcome.winnerKind).toBe("lan");
    expect(outcome.rttMs).toBe(14);
    expect(outcome.host.activeUrl).toBe("http://192.168.1.42:49375");
    expect(outcome.host.activeKind).toBe("lan");
    expect(outcome.host.version).toBe("0.7.1");
    expect(abortedUrls).toContain("https://relay.openagents.example");
  });

  it("respects the 2200ms hard timeout when all routes hang", async () => {
    vi.useFakeTimers();
    const host = makeTestHost();
    let abortCount = 0;

    const hangingProbe = vi.fn(
      (_url: string, _host: PairedHostRecord, signal: AbortSignal) =>
        new Promise<null>((resolve) => {
          signal.addEventListener("abort", () => {
            abortCount += 1;
            resolve(null);
          });
        }),
    );

    const racePromise = raceRoutesOnForegroundWake(host, 10_000, hangingProbe);
    await vi.advanceTimersByTimeAsync(2_200);
    const outcome = await racePromise;

    expect(outcome.raced).toBe(true);
    expect(outcome.switched).toBe(false);
    expect(outcome.winnerUrl).toBe(host.activeUrl);
    expect(outcome.rttMs).toBeNull();
    expect(abortCount).toBe(3);
  });

  it("createSessionEventStream delivers Scope-managed native SSE frames and closes native stream on take", async () => {
    const fakeBridge = new FakeNativeHostLink();
    const host = makeTestHost();

    const streamPromise = Effect.runPromise(
      createSessionEventStream({
        host,
        sessionId: "sess_effect_stream",
        nativeBridge: fakeBridge,
      }).pipe(Stream.take(1), Stream.runCollect),
    );

    // Wait a tick for Stream.callback acquireRelease to register & open native stream.
    await new Promise((r) => setTimeout(r, 10));
    expect(fakeBridge.openCalls).toHaveLength(1);
    const streamId = fakeBridge.openCalls[0]!.streamId;
    fakeBridge.emitFrame(
      streamId,
      "message",
      JSON.stringify({ type: "turn_start", seq: 1, prompt: "Effect stream hello" }),
      "1",
    );

    const batches = await streamPromise;
    expect(batches).toHaveLength(1);
    expect(batches[0]?.[0]?.seq).toBe(1);
    expect(fakeBridge.closeCalls).toContain(streamId);
  });
});
