/**
 * Shared Confect Effect v4 HttpClient helper (#14582).
 *
 * Replaces raw `fetch()` and manual `AbortController`/`setTimeout` timers in
 * Confect actions (`notifications.impl.ts`, `projectWorkspace.impl.ts`) with
 * Effect `HttpClient` (`FetchHttpClient.layer`) and `Effect.timeoutOption`.
 */
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as ManagedRuntime from "effect/ManagedRuntime";
import * as Option from "effect/Option";
import { FetchHttpClient, HttpBody, HttpClient, HttpClientRequest } from "effect/http";

export type ConfectHttpPostOutcome =
  | {
      readonly transported: true;
      readonly status: number;
      readonly ok: boolean;
      readonly text: string;
    }
  | {
      readonly transported: false;
      readonly timedOut: boolean;
      readonly message: string;
    };

export const confectPostJsonEffect = (opts: {
  readonly url: string;
  readonly headers: Readonly<Record<string, string>>;
  readonly body: unknown;
  readonly timeoutMs?: number | undefined;
}): Effect.Effect<ConfectHttpPostOutcome> => {
  let req = HttpClientRequest.post(opts.url);
  for (const [k, v] of Object.entries(opts.headers)) {
    req = HttpClientRequest.setHeader(req, k, v);
  }
  req = HttpClientRequest.setBody(
    req,
    HttpBody.raw(JSON.stringify(opts.body), {
      contentType: "application/json",
    }),
  );

  const attempt: Effect.Effect<ConfectHttpPostOutcome> = Effect.gen(
    function* () {
      const http = yield* HttpClient.HttpClient;
      const res = yield* http.execute(req).pipe(
        Effect.provideService(HttpClient.TracerPropagationEnabled, false),
      );
      const text = yield* res.text.pipe(Effect.orElseSucceed(() => ""));
      return {
        transported: true as const,
        status: res.status,
        ok: res.status >= 200 && res.status < 300,
        text,
      };
    },
  ).pipe(
    Effect.provide(FetchHttpClient.layer),
    Effect.catch((err) =>
      Effect.succeed<ConfectHttpPostOutcome>({
        transported: false,
        timedOut: false,
        message: err instanceof Error ? err.message : String(err),
      }),
    ),
  );

  if (opts.timeoutMs === undefined || opts.timeoutMs <= 0) {
    return attempt;
  }

  return attempt.pipe(
    Effect.timeoutOption(Duration.millis(opts.timeoutMs)),
    Effect.map((opt) =>
      Option.isSome(opt)
        ? opt.value
        : {
            transported: false as const,
            timedOut: true,
            message: `HTTP POST ${opts.url} timed out after ${opts.timeoutMs}ms`,
          },
    ),
  );
};

const confectHttpRuntime = ManagedRuntime.make(FetchHttpClient.layer);

export const confectPostJson = (opts: {
  readonly url: string;
  readonly headers: Readonly<Record<string, string>>;
  readonly body: unknown;
  readonly timeoutMs?: number | undefined;
}): Promise<ConfectHttpPostOutcome> =>
  confectHttpRuntime.runPromise(confectPostJsonEffect(opts));
