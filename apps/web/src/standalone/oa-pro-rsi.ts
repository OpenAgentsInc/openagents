// Firm reason: 6 (Approved apps/web strict TypeScript source for standalone oa-pro rsi CLI subcommands, #14619).
import path from "node:path"
import { redactChatControlSecrets } from "@openagentsinc/shared/chat-control-tools.ts"
import { formatRsiUsdCredits } from "@openagentsinc/shared/rsi-service.ts"
import { asOptionalString, asString, isRecord, parseJsonSafe } from "./env-utils.ts"
import type { FetchLike, OaProRuntimeOptions, ProAuthConfig } from "./oa-pro-arch-skills.ts"

export interface RsiParsedFlags {
  readonly bools: ReadonlySet<string>
  readonly positional: ReadonlyArray<string>
  readonly getOne: (key: string) => string | undefined
}

export interface RsiCliDeps {
  readonly parsed: RsiParsedFlags; readonly opts: OaProRuntimeOptions; readonly envOrigin?: string | undefined
  readonly defaultCwd: string; readonly defaultOrigin: string; readonly httpTimeoutMs: number
  readonly fetchImpl: FetchLike; readonly stdout: (text: string) => void; readonly stderr: (text: string) => void
  readonly resolveProAuth: (explicitOrigin: string | undefined, opts: OaProRuntimeOptions) => ProAuthConfig
  readonly redactSecrets: (text: string, auth?: ProAuthConfig) => string
  readonly mapRpcExitCode: (httpStatus: number) => number
}

const TEMPLATE_SHORTHAND_MAP: Readonly<Record<string, string>> = {
  t1: "T1_repo_performance", t2: "T2_pr_replay_harbor", t3: "T3_support_ops",
  t4: "T4_company_operator", t5: "T5_browser_workflow", t6: "T6_custom_scorer"
}

export const normalizeRsiTemplateArg = (raw: string | undefined): string | undefined => {
  const clean = (raw ?? "").trim()
  return clean.length > 0 ? (TEMPLATE_SHORTHAND_MAP[clean.toLowerCase()] ?? clean) : undefined
}

export const parseUsdDollarsToMicros = (raw: string | undefined): number | null => {
  const clean = (raw ?? "").trim().replace(/^\$/, "").trim()
  if (clean.length === 0) return null
  const num = Number(clean)
  return Number.isFinite(num) && num > 0 ? Math.round(num * 1_000_000) : null
}

const asNum = (value: unknown): number | undefined =>
  typeof value === "number" && Number.isFinite(value) ? value : undefined

const formatScoreBps = (bps: number | undefined, unitLabel?: string | undefined): string => {
  if (bps === undefined) return "—"
  return unitLabel === "ms" || unitLabel === "latency_ms" ? `${bps} ms` : `${(bps / 100).toFixed(2)}%`
}

const printRsiUsage = (write: (s: string) => void) =>
  write(
    [
      "Usage: oa-pro rsi <subcommand> [options]",
      "",
      "Subcommands:",
      "  onboard     Synthesize or mine benchmark, verify 403 holdouts & run Day-Zero calibration (--goal <text> [--mine-git [dir]] [--mine-atif <path>] [--mine-support <path>] [--workspace <dir>] [--json])",
      "  mine        Cold-start mine an RSI benchmark from git history, ATIF sessions, or support exports (--source git|atif|support [--workspace <dir>] [--path <file>] [--json])",
      "  calibrate   Run Day-Zero Null/Oracle/CV calibration (--loop <id|slug> [--json])",
      "  start       Arm autonomous shift schedule (--loop <id|slug> [--cap-usd <dollars>] [--json])",
      "  run-shift   Execute one bounded 5-stage RSI shift (--loop <id|slug> [--workspace <dir>] [--json])",
      "  status      Query RSI loop trajectory & Cloud credit spend ([--loop <id|slug>] [--json])",
      "  pause       Pause autonomous RSI shifts (--loop <id|slug> [--json])",
      "  resume      Resume paused RSI shifts (--loop <id|slug> [--json])",
      "  cap         Update monthly Cloud credit cap (--loop <id|slug> --usd <dollars> [--json])",
      "  scorecard   Render auditable Markdown or JSON scorecard ([--loop <id|slug>] [--json])",
      ""
    ].join("\n")
  )

const extractRpcError = (body: unknown, status: number): string => {
  if (isRecord(body)) {
    if (isRecord(body["error"]) && typeof body["error"]["message"] === "string") return body["error"]["message"]
    if (typeof body["error"] === "string") return body["error"]
    if (typeof body["message"] === "string") return body["message"]
  }
  return `HTTP ${status}`
}

const renderScorecardMarkdown = (card: Readonly<Record<string, unknown>>): string => {
  const promos = Array.isArray(card["promotions"]) ? card["promotions"] : []
  const entries = Array.isArray(card["ledgerEntries"]) ? card["ledgerEntries"] : []
  const lines: Array<string> = [
    `# RSI Scorecard · ${asString(card["title"], "RSI Loop")} (\`${asString(card["loopId"], "—")}\`)`,
    "",
    `- **Slug:** \`${asString(card["slug"], "—")}\``,
    `- **Status:** \`${asString(card["status"], "ready")}\` (cutoff: \`${asString(card["cutoffDecision"], "ok")}\`)`,
    `- **Trajectory:** Baseline **${asString(card["baselineFormatted"], "—")}** -> Champion **${asString(card["championFormatted"], "—")}** (Net Gain: **${asString(card["netGainFormatted"], "+0.00%")}**)`,
    `- **Cloud Credits:** **${asString(card["periodSpendUsd"], "$0.00")}** / **${asString(card["monthlyCapUsd"], "$25.00")}** (Reserve floor: **${asString(card["reserveFloorUsd"], "$5.00")}**)`,
    `- **Experiments:** ${String(card["experimentsCount"] ?? 0)} total · **Promotions:** ${String(card["promotionsCount"] ?? promos.length)}`,
    ""
  ]
  if (promos.length > 0) {
    lines.push("## Verified Champion Promotions", "")
    lines.push("| Promotion | Lever | Baseline -> Champion | Delta | McNemar p | Regressions | Spend (USD) |")
    lines.push("| --- | --- | --- | --- | --- | --- | --- |")
    for (const raw of promos) {
      if (!isRecord(raw)) continue
      const unit = asOptionalString(card["unitLabel"])
      const prev = formatScoreBps(asNum(raw["previousScoreBps"] ?? raw["previous_score_bps"]), unit)
      const next = formatScoreBps(asNum(raw["newChampionScoreBps"] ?? raw["new_champion_score_bps"]), unit)
      const delta = asNum(raw["confirmDeltaBps"] ?? raw["confirm_delta_bps"]) ?? 0
      const deltaFmt = `${delta >= 0 ? "+" : ""}${(delta / 100).toFixed(2)}%`
      const pVal = asNum(raw["pMcNemarOneSided"] ?? raw["p_mcnemar_one_sided"])
      const regs = asNum(raw["regressionsN10"] ?? raw["regressions_n10"]) ?? 0
      const spend = formatRsiUsdCredits(asNum(raw["spentUsdMicros"] ?? raw["spent_usd_micros"]) ?? 0)
      lines.push(
        `| \`${asString(raw["promotionId"] ?? raw["promotion_id"], "promo")}\` | \`${asString(raw["lever"], "L-C")}\` | ${prev} -> ${next} | ${deltaFmt} | ${pVal !== undefined ? pVal.toFixed(4) : "—"} | ${regs} | ${spend} |`
      )
    }
    lines.push("")
  } else {
    lines.push("_No Champion promotions recorded yet._", "")
  }
  if (entries.length > 0) {
    lines.push(`## Recent Ledger Receipts (${entries.length})`, "")
    for (const raw of entries.slice(0, 10)) {
      if (!isRecord(raw)) continue
      const kind = asString(raw["kind"] ?? raw["outcome"] ?? raw["status"], "entry")
      const id = asString(raw["claimId"] ?? raw["promotionId"] ?? raw["experimentId"] ?? raw["id"], "exp")
      const summary = asString(raw["hypothesisSummary"] ?? raw["reason"] ?? raw["lever"], "")
      lines.push(`- \`${id}\` [${kind}]${summary ? ` — ${summary}` : ""}`)
    }
    lines.push("")
  }
  return lines.join("\n")
}

export const runRsiCommand = async (deps: RsiCliDeps): Promise<number> => {
  const { parsed, opts, envOrigin, defaultCwd, defaultOrigin, httpTimeoutMs, fetchImpl, stdout, stderr, resolveProAuth, redactSecrets, mapRpcExitCode } = deps
  const verb = (parsed.positional[0] ?? "").trim().toLowerCase()
  if (!verb || verb === "help") {
    printRsiUsage(stdout)
    return 0
  }

  const explicitOriginFlag = parsed.getOne("origin")
  const explicitToken = (parsed.getOne("token") ?? "").trim()
  let auth: ProAuthConfig | undefined
  let origin = (
    explicitOriginFlag || opts.env?.["OA_CONTROL_PLANE_ORIGIN"] || opts.env?.["OA_DESKTOP_ORIGIN"] ||
    opts.env?.["OA_API_ORIGIN"] || envOrigin || defaultOrigin
  ).trim().replace(/\/+$/, "")
  const headers: Record<string, string> = { accept: "application/json", "content-type": "application/json" }

  if (explicitToken) {
    try { origin = resolveProAuth(explicitOriginFlag, opts).origin } catch { origin = origin.trim() }
    auth = { origin, headers: { authorization: `Bearer ${explicitToken}` } }
    headers["authorization"] = `Bearer ${explicitToken}`
  } else {
    try {
      auth = resolveProAuth(explicitOriginFlag, opts); origin = auth.origin; Object.assign(headers, auth.headers)
    } catch (err) {
      if (origin === defaultOrigin) {
        stderr(`oa-pro rsi auth error: ${redactSecrets(err instanceof Error ? err.message : String(err), auth)}\n`)
        return 3
      }
      auth = { origin, headers: {} }
    }
  }

  const scope = parsed.getOne("scope")
  const scopeId = parsed.getOne("scope-id")
  const isJson = parsed.bools.has("json")
  const emitOut = (text: string) => stdout(redactSecrets(text, auth))
  const emitErr = (text: string) => stderr(redactSecrets(text, auth))

  const explicitTimeoutMs = asNum(parsed.getOne("timeout-ms"))
  const effectiveTimeoutMs =
    explicitTimeoutMs !== undefined && explicitTimeoutMs >= 1_000
      ? Math.trunc(explicitTimeoutMs)
      : verb === "run-shift" || verb === "calibrate" || verb === "onboard"
        ? Math.max(httpTimeoutMs, 180_000)
        : httpTimeoutMs

  const invokeAction = async (action: string, input: Record<string, unknown>) => {
    try {
      const res = await fetchImpl(`${origin}/api/v1/invoke`, {
        method: "POST",
        headers,
        body: JSON.stringify({
          action,
          ...(scope ? { scope } : {}),
          ...(scopeId ? { scope_id: scopeId } : {}),
          input,
          options: { version: 1 }
        }),
        signal: AbortSignal.timeout(effectiveTimeoutMs)
      })
      const decoded = parseJsonSafe(await res.text())
      const body = decoded.ok ? decoded.value : {}
      if (!res.ok) return { ok: false as const, status: res.status, error: extractRpcError(body, res.status) }
      const rawResult = isRecord(body) && isRecord(body["result"]) ? body["result"] : isRecord(body) ? body : {}
      return { ok: true as const, status: res.status, result: redactChatControlSecrets(rawResult) }
    } catch (err) {
      return { ok: false as const, status: 503, error: err instanceof Error ? err.message : String(err) }
    }
  }

  const resolveLoopFlag = (): string => (parsed.getOne("loop") ?? parsed.positional[1] ?? "").trim()
  const requireLoopFlag = (cmd: string): string | null => {
    const ref = resolveLoopFlag()
    if (!ref) emitErr(`oa-pro rsi ${cmd} requires --loop <id|slug>.\n`)
    return ref || null
  }
  const parseOptionalCapFlag = (cmd: string, flagLabel = "--cap-usd"): { readonly ok: true; readonly micros: number | undefined } | { readonly ok: false } => {
    const raw = parsed.getOne("cap-usd") ?? parsed.getOne("usd")
    if (raw === undefined) return { ok: true, micros: undefined }
    const micros = parseUsdDollarsToMicros(raw)
    if (micros === null) {
      emitErr(`oa-pro rsi ${cmd}: invalid ${flagLabel} "${raw}" (expected positive USD amount).\n`)
      return { ok: false }
    }
    return { ok: true, micros }
  }
  const printJsonOrLine = (result: Record<string, unknown>, humanLine: string): number => {
    emitOut(isJson ? `${JSON.stringify(result, null, 2)}\n` : `${humanLine}\n`)
    return 0
  }

  if (verb === "onboard") {
    const goal = (parsed.getOne("goal") ?? parsed.positional.slice(1).join(" ")).trim()
    if (!goal) {
      emitErr("oa-pro rsi onboard requires --goal <text>.\n")
      return 2
    }
    const cap = parseOptionalCapFlag("onboard")
    if (!cap.ok) return 2
    const slug = parsed.getOne("slug")
    const title = parsed.getOne("title")
    const template = normalizeRsiTemplateArg(parsed.getOne("template"))
    const benchmarkId = parsed.getOne("benchmark")
    const direction = parsed.getOne("direction")
    const unitLabel = parsed.getOne("unit")
    const workspaceRaw = parsed.getOne("workspace")
    const mineGitArg = parsed.getOne("mine-git")
    const mineGitBool = parsed.bools.has("mine-git") || mineGitArg !== undefined
    const mineAtifRaw = parsed.getOne("mine-atif")
    const mineSupportRaw = parsed.getOne("mine-support")
    const effectiveWorkspace =
      mineGitArg !== undefined
        ? path.resolve(defaultCwd, mineGitArg)
        : workspaceRaw !== undefined
          ? path.resolve(defaultCwd, workspaceRaw)
          : mineGitBool
            ? defaultCwd
            : undefined
    const realScorer = parsed.bools.has("real-scorer")
    const mutatorSpecRaw = parsed.getOne("mutator-spec")
    let mutatorSpecObj: Record<string, unknown> | undefined
    if (mutatorSpecRaw !== undefined) {
      const parsedSpec = parseJsonSafe(mutatorSpecRaw)
      if (!parsedSpec.ok || !isRecord(parsedSpec.value)) {
        emitErr("oa-pro rsi onboard: --mutator-spec must be a valid JSON object.\n")
        return 2
      }
      mutatorSpecObj = parsedSpec.value
    }
    const res = await invokeAction("openagents.rsi_chat.onboard", {
      goalStatement: goal,
      ...(slug ? { slug } : {}),
      ...(title ? { title } : {}),
      ...(template ? { template } : {}),
      ...(benchmarkId ? { benchmarkId } : {}),
      ...(direction ? { direction } : {}),
      ...(unitLabel ? { unitLabel } : {}),
      ...(realScorer ? { realScorer: true } : {}),
      ...(mineGitBool ? { mineSource: "git", mineGit: true } : {}),
      ...(mineAtifRaw ? { mineSource: "atif", mineAtifPath: path.resolve(defaultCwd, mineAtifRaw) } : {}),
      ...(mineSupportRaw ? { mineSource: "support", mineSupportPath: path.resolve(defaultCwd, mineSupportRaw) } : {}),
      ...(cap.micros !== undefined ? { monthlyCapUsdMicros: cap.micros } : {}),
      ...(effectiveWorkspace ? { workspaceDir: effectiveWorkspace } : {}),
      ...(mutatorSpecObj ? { autonomousMutatorSpec: mutatorSpecObj } : {})
    })
    if (!res.ok) {
      emitErr(`oa-pro rsi onboard failed: ${res.error}\n`)
      return mapRpcExitCode(res.status)
    }
    const r = res.result
    return printJsonOrLine(
      r,
      [
        `Onboarded RSI Loop ${asString(r["loopId"], "rsi_?")} (${asString(r["slug"], "loop")})`,
        `  Benchmark:   ${asString(r["benchmarkName"], asString(r["benchmarkId"], "synthesized"))}`,
        `  Status:      ${asString(r["status"], "ready")} · 403 Holdout Sealed: ${Boolean(r["confirmHoldoutSealed"] ?? true)}`,
        `  Baseline:    ${asString(r["baselineFormatted"], "—")} (Noise CV: ${asString(r["noiseCv"], "0.0%")})`,
        `  Monthly Cap: ${asString(r["monthlyCapUsd"], "$25.00")} USD (Reserve floor: ${asString(r["reserveFloorUsd"], "$5.00")} USD)`
      ].join("\n")
    )
  }

  if (verb === "mine") {
    const source = (parsed.getOne("source") ?? "git").trim().toLowerCase()
    const slug = parsed.getOne("slug")
    const workspaceRaw = parsed.getOne("workspace") ?? parsed.getOne("repo-dir")
    const filePathRaw = parsed.getOne("path")
    const targetTemplate = normalizeRsiTemplateArg(parsed.getOne("template"))
    const res = await invokeAction("openagents.rsi.mine_benchmark", {
      source,
      ...(slug ? { slug } : {}),
      ...(workspaceRaw ? { repo_dir: path.resolve(defaultCwd, workspaceRaw) } : { repo_dir: defaultCwd }),
      ...(filePathRaw
        ? source === "atif"
          ? { atif_path: path.resolve(defaultCwd, filePathRaw) }
          : { export_path: path.resolve(defaultCwd, filePathRaw) }
        : {}),
      ...(targetTemplate ? { target_template: targetTemplate } : {})
    })
    if (!res.ok) {
      emitErr(`oa-pro rsi mine failed: ${res.error}\n`)
      return mapRpcExitCode(res.status)
    }
    return printJsonOrLine(
      res.result,
      `Mined RSI Benchmark ${asString(res.result["benchmark_id"], "rsib_?")} (source=${asString(res.result["source"], source)}, records=${String(res.result["mined_record_count"] ?? 0)}, template=${asString(res.result["template"], "T2_pr_replay_harbor")})`
    )
  }

  if (verb === "calibrate") {
    const loopRef = requireLoopFlag("calibrate")
    if (!loopRef) return 2
    const trialsRaw = parsed.getOne("trials")
    const trials = trialsRaw !== undefined ? Number.parseInt(trialsRaw, 10) : undefined
    const workspaceRaw = parsed.getOne("workspace")
    const res = await invokeAction("openagents.rsi.calibrate", {
      loop_id: loopRef,
      ...(workspaceRaw ? { workspace_dir: path.resolve(defaultCwd, workspaceRaw) } : {}),
      ...(trials !== undefined && Number.isInteger(trials) && trials > 0 ? { calibration_trials: trials } : {})
    })
    if (!res.ok) {
      emitErr(`oa-pro rsi calibrate failed: ${res.error}\n`)
      return mapRpcExitCode(res.status)
    }
    const loopObj = isRecord(res.result["loop"]) ? res.result["loop"] : {}
    const receipt = isRecord(res.result["receipt"]) ? res.result["receipt"] : {}
    const debited = formatRsiUsdCredits(asNum(res.result["debited_usd_micros"]) ?? 0)
    return printJsonOrLine(
      res.result,
      `Calibrated RSI Loop ${asString(loopObj["loopId"], loopRef)} -> status=${asString(loopObj["status"], "ready")} (admitted=${Boolean(receipt["admitted"] ?? res.result["admitted"] ?? true)}, spend=${debited} USD)`
    )
  }

  if (verb === "start") {
    const loopRef = requireLoopFlag("start")
    if (!loopRef) return 2
    const cap = parseOptionalCapFlag("start")
    if (!cap.ok) return 2
    const rrule = parsed.getOne("rrule")
    const res = await invokeAction("openagents.rsi_chat.start", {
      loopId: loopRef,
      ...(cap.micros !== undefined ? { monthlyCapUsdMicros: cap.micros } : {}),
      ...(rrule ? { rrule } : {})
    })
    if (!res.ok) {
      emitErr(`oa-pro rsi start failed: ${res.error}\n`)
      return mapRpcExitCode(res.status)
    }
    return printJsonOrLine(
      res.result,
      `Started RSI Loop ${asString(res.result["loopId"], loopRef)} (status=${asString(res.result["status"], "active")}, cap=${asString(res.result["monthlyCapUsd"], "$25.00")} USD, schedule=${asString(res.result["scheduleId"], "armed")})`
    )
  }

  if (verb === "run-shift") {
    const loopRef = requireLoopFlag("run-shift")
    if (!loopRef) return 2
    const workspaceRaw = parsed.getOne("workspace")
    const res = await invokeAction("openagents.rsi.run_shift", {
      loop_id: loopRef,
      ...(workspaceRaw ? { workspace_dir: path.resolve(defaultCwd, workspaceRaw) } : {})
    })
    if (!res.ok) {
      emitErr(`oa-pro rsi run-shift failed: ${res.error}\n`)
      return mapRpcExitCode(res.status)
    }
    const shift = isRecord(res.result["shift"]) ? res.result["shift"] : res.result
    const promoted = Boolean(shift["promoted"])
    const spend = formatRsiUsdCredits(asNum(shift["spentUsdMicros"] ?? shift["spent_usd_micros"]) ?? 0)
    return printJsonOrLine(
      res.result,
      `Completed RSI shift on ${asString(shift["loopId"] ?? res.result["loop_id"], loopRef)}: outcome=${asString(shift["outcome"] ?? shift["status"], promoted ? "promoted" : "evaluated")} promoted=${promoted} spend=${spend} USD`
    )
  }

  if (verb === "status") {
    const loopRef = resolveLoopFlag()
    const res = await invokeAction("openagents.rsi_chat.status", { ...(loopRef ? { loopId: loopRef } : {}) })
    if (!res.ok) {
      emitErr(`oa-pro rsi status failed: ${res.error}\n`)
      return mapRpcExitCode(res.status)
    }
    if (res.result["status"] === "no_loops") {
      return printJsonOrLine(res.result, "No RSI loops configured in this account.")
    }
    const loopObj = isRecord(res.result["loop"]) ? res.result["loop"] : {}
    const rsiLoop = isRecord(res.result["rsiLoop"]) ? res.result["rsiLoop"] : {}
    const spend = formatRsiUsdCredits(asNum(rsiLoop["periodSpendUsdMicros"]) ?? 0)
    const cap = formatRsiUsdCredits(asNum(rsiLoop["monthlyCapUsdMicros"]) ?? 25_000_000)
    return printJsonOrLine(
      res.result,
      `RSI Loop ${asString(res.result["loopId"], loopRef)} (${asString(res.result["slug"], "—")}): status=${asString(res.result["status"], "ready")} baseline=${formatScoreBps(asNum(loopObj["baselineScoreBps"]))} champion=${formatScoreBps(asNum(loopObj["championScoreBps"]))} spend=${spend} / ${cap} USD`
    )
  }

  if (verb === "pause" || verb === "resume") {
    const loopRef = requireLoopFlag(verb)
    if (!loopRef) return 2
    const res = await invokeAction(
      verb === "pause" ? "openagents.rsi_chat.pause" : "openagents.rsi_chat.resume",
      { loopId: loopRef }
    )
    if (!res.ok) {
      emitErr(`oa-pro rsi ${verb} failed: ${res.error}\n`)
      return mapRpcExitCode(res.status)
    }
    return printJsonOrLine(
      res.result,
      `${verb === "pause" ? "Paused" : "Resumed"} RSI Loop ${asString(res.result["loopId"], loopRef)} -> status=${asString(res.result["status"], verb === "pause" ? "paused_user" : "active")}`
    )
  }

  if (verb === "cap") {
    const loopRef = resolveLoopFlag()
    const rawUsd = parsed.getOne("usd") ?? parsed.getOne("cap-usd")
    if (!loopRef || rawUsd === undefined) {
      emitErr("oa-pro rsi cap requires --loop <id|slug> --usd <dollars>.\n")
      return 2
    }
    const cap = parseOptionalCapFlag("cap", "--usd")
    if (!cap.ok || cap.micros === undefined) return 2
    const res = await invokeAction("openagents.rsi_chat.set_cap", {
      loopId: loopRef,
      monthlyCapUsdMicros: cap.micros
    })
    if (!res.ok) {
      emitErr(`oa-pro rsi cap failed: ${res.error}\n`)
      return mapRpcExitCode(res.status)
    }
    return printJsonOrLine(
      res.result,
      `Updated RSI Loop ${asString(res.result["loopId"], loopRef)} monthly cap -> ${asString(res.result["monthlyCapUsd"], formatRsiUsdCredits(cap.micros))} USD (status=${asString(res.result["status"], "ready")})`
    )
  }

  if (verb === "scorecard") {
    let loopRef = resolveLoopFlag()
    if (!loopRef) {
      const probe = await invokeAction("openagents.rsi_chat.status", {})
      if (!probe.ok) {
        emitErr(`oa-pro rsi scorecard failed: ${probe.error}\n`)
        return mapRpcExitCode(probe.status)
      }
      if (probe.result["status"] === "no_loops") {
        return printJsonOrLine(
          { schema: "openagents.rsi.scorecard.v1", status: "no_loops", currency: "USD", promotions: [], ledgerEntries: [] },
          "No RSI loops configured in this account."
        )
      }
      loopRef = asString(probe.result["loopId"], "")
    }
    const statusRes = await invokeAction("openagents.rsi.status", { loop_id: loopRef })
    if (!statusRes.ok) {
      emitErr(`oa-pro rsi scorecard failed: ${statusRes.error}\n`)
      return mapRpcExitCode(statusRes.status)
    }
    const ledgerRes = await invokeAction("openagents.rsi.ledger", { loop_id: loopRef, limit: 20 })
    const s = statusRes.result
    const loopObj = isRecord(s["loop"]) ? s["loop"] : {}
    const benchObj = isRecord(loopObj["benchmark"]) ? loopObj["benchmark"] : {}
    const budgetObj = isRecord(loopObj["budget"]) ? loopObj["budget"] : {}
    const usdSpend = isRecord(s["usd_spend"]) ? s["usd_spend"] : {}
    const unitLabel = asOptionalString(benchObj["unitLabel"])
    const baseBps = asNum(s["baseline_score_bps"] ?? loopObj["baselineScoreBps"]) ?? 0
    const champBps = asNum(s["champion_score_bps"] ?? loopObj["championScoreBps"]) ?? baseBps
    const netGainBps = asNum(s["net_gain_bps"]) ?? champBps - baseBps
    const capMicros = asNum(s["monthly_cap_usd_micros"] ?? budgetObj["monthlyCapUsdMicros"]) ?? 25_000_000
    const floorMicros = asNum(budgetObj["minAccountFloorUsdMicros"]) ?? 5_000_000
    const spendMicros = asNum(s["tag_period_spend_micros"] ?? usdSpend["period_spend_usd_micros"]) ?? 0
    const promotions = Array.isArray(s["recent_promotions"]) ? s["recent_promotions"] : []
    const ledgerEntries =
      ledgerRes.ok && Array.isArray(ledgerRes.result["entries"])
        ? ledgerRes.result["entries"]
        : ledgerRes.ok && Array.isArray(ledgerRes.result["items"])
          ? ledgerRes.result["items"]
          : []
    const scorecardBase = redactChatControlSecrets({
      schema: "openagents.rsi.scorecard.v1",
      loopId: asString(loopObj["loopId"], loopRef), slug: asString(loopObj["slug"], loopRef),
      title: asString(loopObj["title"], "RSI Loop"), status: asString(loopObj["status"], "ready"),
      currency: "USD", unitLabel: unitLabel ?? "score_bps",
      baselineScoreBps: baseBps, championScoreBps: champBps, netGainBps,
      baselineFormatted: formatScoreBps(baseBps, unitLabel), championFormatted: formatScoreBps(champBps, unitLabel),
      netGainFormatted: `${netGainBps >= 0 ? "+" : ""}${(netGainBps / 100).toFixed(2)}%`,
      promotionsCount: asNum(s["promotions_count"]) ?? promotions.length,
      experimentsCount: asNum(s["experiments_count"]) ?? 0,
      monthlyCapUsdMicros: capMicros, monthlyCapUsd: formatRsiUsdCredits(capMicros),
      reserveFloorUsdMicros: floorMicros, reserveFloorUsd: formatRsiUsdCredits(floorMicros),
      periodSpendUsdMicros: spendMicros, periodSpendUsd: formatRsiUsdCredits(spendMicros),
      cutoffDecision: asString(usdSpend["cutoff_decision"], "ok"), promotions, ledgerEntries
    })
    const markdown = renderScorecardMarkdown(scorecardBase)
    return printJsonOrLine({ ...scorecardBase, markdown }, markdown)
  }

  emitErr(`Unknown oa-pro rsi subcommand: "${verb}". Run "oa-pro rsi help" for usage.\n`)
  return 2
}
