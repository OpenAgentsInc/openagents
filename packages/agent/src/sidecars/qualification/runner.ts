// Firm reason: 6 (Approved packages/ & apps/ TypeScript Effect v4 workspace exception #14360)
import { execFile as nodeExecFile } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { Clock, Context, Effect, Layer } from "effect";
import { recordNonFatalError } from "@openagentsinc/shared/error-format.ts";
import type { GgufThinkingMode } from "../ggufInspector.ts";
import { sidecarSharedRuntime } from "../httpSidecarDrainAndTelemetry.ts";
import {
  buildModelProfileKey,
  formatQualificationBadgeSummary,
  type ModelQualificationCapabilities,
  type ModelQualificationReceipt,
  type QualificationPerformanceMetrics,
  type QualificationProbeId,
  type QualificationProbeResult,
  type QualificationProbeStatus,
} from "../modelProfileStore.ts";
import {
  MAX_FULL_CONTEXT_QUALIFICATION_BUDGET_MS,
  MAX_QUALIFICATION_BUDGET_MS,
  ModelQualificationError,
  QUALIFICATION_SEED,
  QUALIFICATION_TEMPERATURE,
  type QualifyModelOptions,
} from "./hygieneAndNeedles.ts";
import { normalizeApiV1Url, withDeadlineAbortEffect } from "./httpTransport.ts";
import { runProbesP1ToP6Effect } from "./probesP1ToP6.ts";
import { runExtendedProbesP7ToP8Effect } from "./probesP7ToP8.ts";
import { parseSidecarQualifyReceiptJson } from "./receiptParser.ts";

const execFileAsync = promisify(nodeExecFile);

/**
 * Runs the bounded `P1–P6` capability qualification battery (`<= 90s` monotonic deadline)
 * as a fiber-native Effect program using `Clock`, `Effect.timeoutOption`, and cooperative
 * `AbortController` cancellation on fiber interruption.
 */
export const qualifyLocalModelEffect = (
  opts: QualifyModelOptions,
): Effect.Effect<ModelQualificationReceipt, ModelQualificationError> =>
  Effect.gen(function* () {
    const wantsExtendedGate = Boolean(opts.fullContext || (opts.soakSlots ?? 0) > 1);
    const maxBudgetCeiling = wantsExtendedGate
      ? MAX_FULL_CONTEXT_QUALIFICATION_BUDGET_MS
      : MAX_QUALIFICATION_BUDGET_MS;
    const defaultBudget = wantsExtendedGate
      ? MAX_FULL_CONTEXT_QUALIFICATION_BUDGET_MS
      : MAX_QUALIFICATION_BUDGET_MS;
    const budgetMs = Math.min(
      maxBudgetCeiling,
      Math.max(500, Math.floor(opts.timeoutMs ?? defaultBudget)),
    );
    const suiteStarted = yield* Clock.currentTimeMillis;
    const deadlineMs = suiteStarted + budgetMs;

    let engineBuild = opts.engineBuild?.trim() || "psionic-local";
    const gpuId = opts.gpuId?.trim() || "gpu0";
    const modelId = opts.modelId?.trim() || "qwen4-35b-a3b";

    // Path A: CLI `--qualify-json <tmpFile>` when `sidecarBin` is provided without `baseUrl`.
    if (opts.sidecarBin && !opts.baseUrl) {
      const sidecarBin = opts.sidecarBin;
      const tmpOut = path.join(
        os.tmpdir(),
        `oa-qualify-${process.pid}-${crypto.randomBytes(6).toString("hex")}.json`,
      );
      const args: string[] = ["--qualify-json", tmpOut];
      if (opts.fullContext) args.push("--qualify-full-ctx");
      if (opts.soakSlots && opts.soakSlots > 1) {
        args.push("--qualify-soak-slots", String(Math.floor(opts.soakSlots)));
      }
      if (opts.weightsPath) args.push("--model", opts.weightsPath);
      if (opts.loraPath) args.push("--lora", opts.loraPath);
      if (opts.mmprojPath) args.push("--mmproj", opts.mmprojPath);
      if (opts.chatTemplatePath) args.push("--chat-template-file", opts.chatTemplatePath);

      const runExec =
        opts.execFileFn ??
        (async (file, execArgs, execOpts) => {
          const res = await execFileAsync(file, [...execArgs], {
            timeout: execOpts.timeout,
            windowsHide: execOpts.windowsHide,
            encoding: "utf8",
          });
          return { stdout: res.stdout, stderr: res.stderr };
        });

      return yield* Effect.tryPromise({
        try: async () => {
          const { stdout } = await runExec(sidecarBin, args, {
            timeout: budgetMs,
            windowsHide: true,
          });
          const jsonText = fs.existsSync(tmpOut) ? await fsp.readFile(tmpOut, "utf8") : stdout;
          return parseSidecarQualifyReceiptJson(jsonText, {
            weightsSha256: opts.weightsSha256,
            loraSha256: opts.loraSha256,
            engineBuild,
            gpuId,
            modelId,
          });
        },
        catch: (err) =>
          err instanceof ModelQualificationError
            ? err
            : new ModelQualificationError(err instanceof Error ? err.message : String(err), err),
      }).pipe(
        Effect.ensuring(
          Effect.tryPromise({
            try: () => fsp.rm(tmpOut, { force: true }),
            catch: (err) =>
              new ModelQualificationError(err instanceof Error ? err.message : String(err), err),
          }).pipe(
            Effect.catch((err) =>
              Effect.sync(() => recordNonFatalError("modelQualification.rmTmpOut", err)),
            ),
          ),
        ),
      );
    }

    if (!opts.baseUrl) {
      return yield* new ModelQualificationError(
        "qualifyLocalModel requires either baseUrl or sidecarBin.",
      );
    }

    const fetchImpl = opts.fetchFn ?? fetch;
    const v1Url = normalizeApiV1Url(opts.baseUrl);
    const rootUrl = v1Url.slice(0, -3);

    // Optional `POST /v1/qualify` delegation when supported by sidecar.
    if (opts.preferSidecarQualifyEndpoint) {
      const now = yield* Clock.currentTimeMillis;
      const remaining = Math.max(250, Math.floor(deadlineMs - now));
      const sidecarReceipt = yield* withDeadlineAbortEffect(
        remaining,
        "Qualification deadline exceeded during /v1/qualify.",
        async (signal) => {
          const res = await fetchImpl(`${v1Url}/qualify`, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({
              seed: QUALIFICATION_SEED,
              temperature: QUALIFICATION_TEMPERATURE,
              ...(opts.fullContext ? { full_context: true } : {}),
              ...(opts.soakSlots && opts.soakSlots > 1
                ? { soak_slots: Math.floor(opts.soakSlots) }
                : {}),
              ...(opts.admittedCapBytes && opts.admittedCapBytes > 0
                ? { admitted_cap_bytes: Math.floor(opts.admittedCapBytes) }
                : {}),
            }),
            signal,
          });
          if (!res.ok) return null;
          const payload = (await res.json()) as Record<string, unknown>;
          return parseSidecarQualifyReceiptJson(payload, {
            weightsSha256: opts.weightsSha256,
            loraSha256: opts.loraSha256,
            engineBuild,
            gpuId,
            modelId,
          });
        },
      ).pipe(
        Effect.catch((err) => {
          recordNonFatalError("modelQualification.sidecarQualifyFallback", err);
          return Effect.succeed(null);
        }),
      );
      if (sidecarReceipt !== null) {
        return sidecarReceipt;
      }
    }

    // Optional `GET /props` introspection for `engine_build`, `vision_ready`, and `thinking_control`.
    let thinkingMode: GgufThinkingMode = opts.thinkingMode ?? "enable_thinking";
    let visionReady = opts.visionReady ?? false;
    let probedMaxCtxTokens: number | undefined;
    {
      const now = yield* Clock.currentTimeMillis;
      const propsTimeout = Math.min(2_000, Math.max(200, Math.floor(deadlineMs - now)));
      const props = yield* withDeadlineAbortEffect(
        propsTimeout,
        "Qualification /props introspection deadline exceeded.",
        async (signal) => {
          const propsRes = await fetchImpl(`${rootUrl}/props`, {
            method: "GET",
            signal,
          });
          if (!propsRes.ok) return null;
          return (await propsRes.json()) as Record<string, unknown>;
        },
      ).pipe(
        Effect.catch((err) => {
          recordNonFatalError("modelQualification.propsFallback", err);
          return Effect.succeed(null);
        }),
      );
      if (props) {
        if (!opts.engineBuild && typeof props["engine_build"] === "string" && props["engine_build"]) {
          engineBuild = props["engine_build"];
        }
        if (opts.visionReady === undefined && typeof props["vision_ready"] === "boolean") {
          visionReady = props["vision_ready"];
        }
        if (opts.thinkingMode === undefined && typeof props["thinking_control"] === "string") {
          const tc = props["thinking_control"];
          if (tc === "enable_thinking" || tc === "always" || tc === "tags" || tc === "none") {
            thinkingMode = tc;
          }
        }
        const rawMaxCtx = props["max_ctx"] ?? props["context_tokens"] ?? props["n_ctx"];
        if (typeof rawMaxCtx === "number" && Number.isFinite(rawMaxCtx) && rawMaxCtx >= 1_024) {
          probedMaxCtxTokens = Math.floor(rawMaxCtx);
        }
      }
    }

    const coreRes = yield* runProbesP1ToP6Effect({
      v1Url,
      fetchImpl,
      deadlineMs,
      modelId,
      thinkingMode,
      visionReady,
    });
    const extendedRes = yield* runExtendedProbesP7ToP8Effect({
      opts,
      v1Url,
      rootUrl,
      fetchImpl,
      deadlineMs,
      suiteStarted,
      modelId,
      thinkingMode,
      probedMaxCtxTokens,
    });

    const probes: QualificationProbeResult[] = [...coreRes.probes, ...extendedRes.extraProbes];
    const profileKey = buildModelProfileKey({
      weightsSha256: opts.weightsSha256,
      loraSha256: opts.loraSha256,
      engineBuild,
      gpuId,
    });

    const probeStatus = (id: QualificationProbeId): QualificationProbeStatus =>
      probes.find((p) => p.id === id)?.status ?? "fail";
    const hasProbeId = (id: QualificationProbeId): boolean =>
      probes.some((p) => p.id === id);

    const mandatoryPassed = probes
      .filter((p) => p.mandatory)
      .every((p) => p.status === "pass");
    const passed = probes.every((p) => p.status === "pass" || p.status === "skipped");

    const capabilities: ModelQualificationCapabilities = {
      chatReady: probeStatus("P1") === "pass",
      toolsVerified: probeStatus("P2") === "pass" && probeStatus("P3") === "pass",
      thinkingVerified: probeStatus("P4") === "pass",
      visionVerified: probeStatus("P5") === "pass",
      ...(hasProbeId("P7") ? { longContextVerified: probeStatus("P7") === "pass" } : {}),
      ...(hasProbeId("P8") ? { concurrentSoakVerified: probeStatus("P8") === "pass" } : {}),
    };

    const firstFail = probes.find((p) => p.status === "fail");
    const metrics: QualificationPerformanceMetrics = {
      coldTtftMs: coreRes.coldTtftMs,
      warmTtftMs: coreRes.warmTtftMs,
      prefillTokPerSec: coreRes.prefillTokPerSec,
      decodeTokPerSec: coreRes.decodeTokPerSec,
      ...(extendedRes.coldPrefillTokPerSec !== undefined
        ? { coldPrefillTokPerSec: extendedRes.coldPrefillTokPerSec }
        : {}),
      ...(extendedRes.warmCachedTtftMs !== undefined
        ? { warmCachedTtftMs: extendedRes.warmCachedTtftMs }
        : {}),
      ...(extendedRes.testedCtxTokens !== undefined
        ? { testedCtxTokens: extendedRes.testedCtxTokens }
        : {}),
      ...(extendedRes.needleHits50Pct !== undefined
        ? { needleHits50Pct: extendedRes.needleHits50Pct }
        : {}),
      ...(extendedRes.needleHits85Pct !== undefined
        ? { needleHits85Pct: extendedRes.needleHits85Pct }
        : {}),
      ...(extendedRes.soakSlots !== undefined ? { soakSlots: extendedRes.soakSlots } : {}),
      ...(extendedRes.soakNeedleHits !== undefined
        ? { soakNeedleHits: extendedRes.soakNeedleHits }
        : {}),
      ...(extendedRes.soakNeedleTotal !== undefined
        ? { soakNeedleTotal: extendedRes.soakNeedleTotal }
        : {}),
      ...(extendedRes.peakGpuResidentBytes !== undefined
        ? { peakGpuResidentBytes: extendedRes.peakGpuResidentBytes }
        : {}),
      ...(extendedRes.peakHostAnonBytes !== undefined
        ? { peakHostAnonBytes: extendedRes.peakHostAnonBytes }
        : {}),
      ...(extendedRes.peakFootprintBytes !== undefined
        ? { peakFootprintBytes: extendedRes.peakFootprintBytes }
        : {}),
      ...(extendedRes.admittedCapBytes !== undefined
        ? { admittedCapBytes: extendedRes.admittedCapBytes }
        : {}),
    };
    const suiteEnded = yield* Clock.currentTimeMillis;

    return {
      profileKey,
      weightsSha256: opts.weightsSha256.trim().toLowerCase(),
      loraSha256:
        opts.loraSha256 && opts.loraSha256.trim().length > 0
          ? opts.loraSha256.trim().toLowerCase()
          : null,
      engineBuild,
      gpuId,
      modelId,
      qualifiedAt: suiteEnded,
      durationMs: Math.round(suiteEnded - suiteStarted),
      passed,
      mandatoryPassed,
      capabilities,
      metrics,
      probes,
      failureCode: firstFail?.failureCode ?? null,
      badgeSummary: formatQualificationBadgeSummary({
        capabilities,
        decodeTokPerSec: coreRes.decodeTokPerSec,
      }),
    };
  });

export interface ModelQualificationServiceShape {
  readonly qualifyLocalModel: (
    opts: QualifyModelOptions,
  ) => Effect.Effect<ModelQualificationReceipt, ModelQualificationError>;
}

export class ModelQualificationService extends Context.Service<
  ModelQualificationService,
  ModelQualificationServiceShape
>()("@openagentsinc/agent/sidecars/ModelQualificationService") {
  static readonly Live: Layer.Layer<ModelQualificationService> = Layer.succeed(
    ModelQualificationService,
    ModelQualificationService.of({
      qualifyLocalModel: qualifyLocalModelEffect,
    }),
  );
}

/**
 * Runs the bounded `P1–P6` capability qualification battery (`<= 90s` monotonic deadline).
 */
export function qualifyLocalModel(
  opts: QualifyModelOptions,
): Promise<ModelQualificationReceipt> {
  return sidecarSharedRuntime.runPromise(qualifyLocalModelEffect(opts));
}
