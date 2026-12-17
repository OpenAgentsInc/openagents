#!/usr/bin/env node
/**
 * Browser Render / Memory Soak Profiler for OpenAgents (`pnpm report:client`) (#39).
 *
 * Drives headless Chrome/Chromium directly over Chrome DevTools Protocol (CDP)
 * using Node 24's built-in WebSocket (zero external Playwright/Puppeteer deps),
 * OR runs in structured deterministic `--dry-run` / `--self-test` mode when
 * Chrome is unavailable or omitted.
 *
 * Measures:
 *  1. Thread-switch latency (first visit + revisits, paint/settle p50/p95/max)
 *  2. DOM node census (document nodes, VirtualList transcript nodes, sidebar, top tags)
 *  3. VirtualList streaming frame timing (rAF frame deltas, dropped %, long tasks)
 *  4. Long-session JS heap / DOM / listener soak growth (OLS slope after warm-up)
 *
 * Emits structured JSON + Markdown reports.
 */
import { spawn } from "node:child_process"
import fs from "node:fs/promises"
import http from "node:http"
import os from "node:os"
import path from "node:path"
import { pathToFileURL } from "node:url"

export const DEFAULT_CLIENT_METRIC_BUDGETS = {
  maxSwitchP95Ms: 250,
  maxDocumentDomNodes: 4_000,
  maxTranscriptDomNodes: 1_500,
  maxAvgFrameMs: 22,
  maxP95FrameMs: 36,
  maxDroppedFramePct: 25,
  maxHeapGrowthMBPerIter: 1.5,
  maxDomNodeGrowthPerIter: 25,
  maxListenerGrowthPerIter: 25
}

export const DOM_CENSUS_EXPRESSION = `(() => {
  const all = document.getElementsByTagName("*").length;
  const transcript =
    document.querySelector('[data-testid="transcript-viewport"]') ||
    document.querySelector('[data-slot="transcript-wrap"]') ||
    document.querySelector("main");
  const sidebar =
    document.querySelector('[data-slot="sidebar"]') ||
    document.querySelector("aside") ||
    document.querySelector("nav");
  const size = (el) => (el ? el.getElementsByTagName("*").length + 1 : 0);
  const describe = (el) => {
    const data = [...el.attributes]
      .filter((a) => a.name.startsWith("data-"))
      .slice(0, 3)
      .map((a) => "[" + a.name + "]")
      .join("");
    const cls = (el.getAttribute("class") || "")
      .split(/\\s+/)
      .filter(Boolean)
      .slice(0, 2)
      .map((c) => "." + c)
      .join("");
    return el.tagName.toLowerCase() + data + cls;
  };
  const root = transcript || document.body;
  const heaviestPath = [];
  let cur = root;
  for (let depth = 0; cur && depth < 6; depth += 1) {
    const kids = [...cur.children].map((k) => [k, size(k)]).sort((a, b) => b[1] - a[1]);
    heaviestPath.push({
      node: describe(cur),
      nodes: size(cur),
      children: kids.slice(0, 4).map(([k, n]) => ({ node: describe(k), nodes: n }))
    });
    cur = kids[0] ? kids[0][0] : null;
  }
  const tagCounts = new Map();
  for (const el of document.getElementsByTagName("*")) {
    const t = el.tagName.toLowerCase();
    tagCounts.set(t, (tagCounts.get(t) || 0) + 1);
  }
  const topTags = [...tagCounts.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 12)
    .map(([name, count]) => ({ name, count }));
  return {
    documentNodes: all,
    transcriptNodes: size(transcript),
    sidebarNodes: size(sidebar),
    svgCount: document.querySelectorAll("svg").length,
    buttonCount: document.querySelectorAll("button").length,
    codeBlockCount: document.querySelectorAll("pre").length,
    topTags,
    heaviestPath
  };
})()`

export const FRAME_TIMING_PROBE_EXPRESSION = `(() => {
  if (window.__oaMetricsFrames) return true;
  let running = false;
  let rafId = 0;
  let lastTs = 0;
  let deltas = [];
  let longTasks = [];
  let observer = null;
  const tick = (ts) => {
    if (!running) return;
    if (lastTs > 0) deltas.push(ts - lastTs);
    lastTs = ts;
    rafId = requestAnimationFrame(tick);
  };
  window.__oaMetricsFrames = {
    start() {
      running = true;
      lastTs = 0;
      deltas = [];
      longTasks = [];
      if (typeof PerformanceObserver !== "undefined") {
        try {
          observer = new PerformanceObserver((list) => {
            for (const entry of list.getEntries()) {
              longTasks.push(entry.duration);
            }
          });
          observer.observe({ entryTypes: ["longtask"] });
        } catch {}
      }
      rafId = requestAnimationFrame(tick);
    },
    stop() {
      running = false;
      if (rafId) cancelAnimationFrame(rafId);
      if (observer) {
        try { observer.disconnect(); } catch {}
        observer = null;
      }
      const droppedFrames = deltas.filter((d) => d > 25).length;
      const longTaskTotalMs = longTasks.reduce((a, b) => a + b, 0);
      return {
        frameCount: deltas.length,
        frameDeltasMs: deltas,
        droppedFrames,
        longTaskCount: longTasks.length,
        longTaskTotalMs
      };
    }
  };
  return true;
})()`

const round = (n, digits = 2) => {
  if (!Number.isFinite(n)) return 0
  const factor = 10 ** digits
  return Math.round(n * factor) / factor
}

export const computePercentiles = (values) => {
  const nums = values.filter((v) => typeof v === "number" && Number.isFinite(v)).sort((a, b) => a - b)
  if (nums.length === 0) {
    return { count: 0, min: 0, p50: 0, p95: 0, max: 0, mean: 0 }
  }
  const pick = (p) => {
    const idx = Math.min(nums.length - 1, Math.max(0, Math.ceil((p / 100) * nums.length) - 1))
    return nums[idx]
  }
  const sum = nums.reduce((acc, v) => acc + v, 0)
  return {
    count: nums.length,
    min: round(nums[0]),
    p50: round(pick(50)),
    p95: round(pick(95)),
    max: round(nums[nums.length - 1]),
    mean: round(sum / nums.length)
  }
}

export const computeLinearSlope = (points) => {
  if (points.length < 2) return 0
  let sumX = 0
  let sumY = 0
  let sumXY = 0
  let sumXX = 0
  const n = points.length
  for (const [x, y] of points) {
    sumX += x
    sumY += y
    sumXY += x * y
    sumXX += x * x
  }
  const denom = n * sumXX - sumX * sumX
  if (Math.abs(denom) < 1e-12) return 0
  return round((n * sumXY - sumX * sumY) / denom, 4)
}

/**
 * Fits per-iteration growth slopes over the settled second half of the soak so
 * initial JIT/cache warm-up never masquerades as a steady-state memory leak.
 */
export const computeSoakSlopes = (samples) => {
  if (!Array.isArray(samples) || samples.length < 2) {
    return { heapMBPerIter: 0, domNodesPerIter: 0, listenersPerIter: 0 }
  }
  const lastIter = samples[samples.length - 1].iteration
  const halfCutoff = lastIter / 2
  const settled = samples.filter((s) => s.iteration >= halfCutoff)
  const slice = settled.length >= 2 ? settled : samples
  return {
    heapMBPerIter: computeLinearSlope(slice.map((s) => [s.iteration, s.heapMB])),
    domNodesPerIter: computeLinearSlope(slice.map((s) => [s.iteration, s.domNodes])),
    listenersPerIter: computeLinearSlope(slice.map((s) => [s.iteration, s.listeners]))
  }
}

export const detectSoakLeaks = (samples, budgets = DEFAULT_CLIENT_METRIC_BUDGETS) => {
  const slopes = computeSoakSlopes(samples)
  const leaks = []
  if (slopes.heapMBPerIter > budgets.maxHeapGrowthMBPerIter) {
    leaks.push({
      metric: "heapMBPerIter",
      slope: slopes.heapMBPerIter,
      ceiling: budgets.maxHeapGrowthMBPerIter
    })
  }
  if (slopes.domNodesPerIter > budgets.maxDomNodeGrowthPerIter) {
    leaks.push({
      metric: "domNodesPerIter",
      slope: slopes.domNodesPerIter,
      ceiling: budgets.maxDomNodeGrowthPerIter
    })
  }
  if (slopes.listenersPerIter > budgets.maxListenerGrowthPerIter) {
    leaks.push({
      metric: "listenersPerIter",
      slope: slopes.listenersPerIter,
      ceiling: budgets.maxListenerGrowthPerIter
    })
  }
  return { slopes, leaks }
}

export const evaluateClientMetricsReport = (report, budgets = DEFAULT_CLIENT_METRIC_BUDGETS) => {
  const violations = []
  const switchSummary = report.threadSwitch?.summary
  if (switchSummary && switchSummary.p95 > budgets.maxSwitchP95Ms) {
    violations.push(
      `threadSwitch.p95Ms (${switchSummary.p95} ms) exceeds budget (${budgets.maxSwitchP95Ms} ms)`
    )
  }
  if (report.domCensus) {
    if (report.domCensus.documentNodes > budgets.maxDocumentDomNodes) {
      violations.push(
        `domCensus.documentNodes (${report.domCensus.documentNodes}) exceeds budget (${budgets.maxDocumentDomNodes})`
      )
    }
    if (report.domCensus.transcriptNodes > budgets.maxTranscriptDomNodes) {
      violations.push(
        `domCensus.transcriptNodes (${report.domCensus.transcriptNodes}) exceeds budget (${budgets.maxTranscriptDomNodes})`
      )
    }
  }
  if (report.streamingFrames) {
    if (report.streamingFrames.avgFrameMs > budgets.maxAvgFrameMs) {
      violations.push(
        `streamingFrames.avgFrameMs (${report.streamingFrames.avgFrameMs} ms) exceeds budget (${budgets.maxAvgFrameMs} ms)`
      )
    }
    if (report.streamingFrames.p95FrameMs > budgets.maxP95FrameMs) {
      violations.push(
        `streamingFrames.p95FrameMs (${report.streamingFrames.p95FrameMs} ms) exceeds budget (${budgets.maxP95FrameMs} ms)`
      )
    }
    if (report.streamingFrames.droppedFramePct > budgets.maxDroppedFramePct) {
      violations.push(
        `streamingFrames.droppedFramePct (${report.streamingFrames.droppedFramePct}%) exceeds budget (${budgets.maxDroppedFramePct}%)`
      )
    }
  }
  if (Array.isArray(report.soak?.samples) && report.soak.samples.length >= 2) {
    const { leaks } = detectSoakLeaks(report.soak.samples, budgets)
    for (const leak of leaks) {
      violations.push(
        `soak.${leak.metric} (${leak.slope}/iter) exceeds leak ceiling (${leak.ceiling}/iter)`
      )
    }
  }
  return { ok: violations.length === 0, violations }
}

export const compareClientMetricsReports = (
  baseline,
  candidate,
  tolerances = {
    switchP95RegressionMs: 25,
    domNodesRegression: 150,
    avgFrameRegressionMs: 4,
    heapSlopeRegressionMB: 0.5
  }
) => {
  const regressions = []
  const deltas = {
    switchP95Ms: round(
      (candidate.threadSwitch?.summary?.p95 ?? 0) - (baseline.threadSwitch?.summary?.p95 ?? 0)
    ),
    documentDomNodes:
      (candidate.domCensus?.documentNodes ?? 0) - (baseline.domCensus?.documentNodes ?? 0),
    avgFrameMs: round(
      (candidate.streamingFrames?.avgFrameMs ?? 0) - (baseline.streamingFrames?.avgFrameMs ?? 0)
    ),
    heapMBPerIter: round(
      (candidate.soak?.slopes?.heapMBPerIter ?? 0) - (baseline.soak?.slopes?.heapMBPerIter ?? 0),
      4
    )
  }
  if (deltas.switchP95Ms > tolerances.switchP95RegressionMs) {
    regressions.push(`Thread-switch p95 regressed by +${deltas.switchP95Ms} ms`)
  }
  if (deltas.documentDomNodes > tolerances.domNodesRegression) {
    regressions.push(`Document DOM nodes regressed by +${deltas.documentDomNodes} nodes`)
  }
  if (deltas.avgFrameMs > tolerances.avgFrameRegressionMs) {
    regressions.push(`VirtualList streaming avg frame time regressed by +${deltas.avgFrameMs} ms`)
  }
  if (deltas.heapMBPerIter > tolerances.heapSlopeRegressionMB) {
    regressions.push(`Soak heap slope regressed by +${deltas.heapMBPerIter} MB/iter`)
  }
  return { ok: regressions.length === 0, deltas, regressions }
}

export const formatClientMetricsMarkdown = (report) => {
  const lines = [
    "# OpenAgents Client Render & Memory Soak Report",
    "",
    `- **Mode:** \`${report.meta.mode}\``,
    `- **Target:** \`${report.meta.targetUrl}\``,
    `- **Generated At:** \`${report.meta.generatedAt}\``,
    `- **Status:** ${report.gate.ok ? "PASS" : "FAIL"}`,
    "",
    "## 1. Thread-Switch Latency",
    "",
    "| Metric | Observed | Budget |",
    "| --- | ---: | ---: |",
    `| Samples | ${report.threadSwitch.summary.count} | — |`,
    `| p50 | ${report.threadSwitch.summary.p50} ms | — |`,
    `| p95 | ${report.threadSwitch.summary.p95} ms | ${report.budgets.maxSwitchP95Ms} ms |`,
    `| Max | ${report.threadSwitch.summary.max} ms | — |`,
    "",
    "## 2. DOM Node Census",
    "",
    "| Metric | Observed | Budget |",
    "| --- | ---: | ---: |",
    `| Document DOM nodes | ${report.domCensus.documentNodes} | ${report.budgets.maxDocumentDomNodes} |`,
    `| Transcript (VirtualList) nodes | ${report.domCensus.transcriptNodes} | ${report.budgets.maxTranscriptDomNodes} |`,
    `| Sidebar nodes | ${report.domCensus.sidebarNodes} | — |`,
    `| SVGs / Buttons / Code blocks | ${report.domCensus.svgCount} / ${report.domCensus.buttonCount} / ${report.domCensus.codeBlockCount} | — |`,
    "",
    "## 3. VirtualList Streaming Frame Timing",
    "",
    "| Metric | Observed | Budget |",
    "| --- | ---: | ---: |",
    `| Frames sampled | ${report.streamingFrames.frameCount} | — |`,
    `| Average frame time | ${report.streamingFrames.avgFrameMs} ms | ${report.budgets.maxAvgFrameMs} ms |`,
    `| p95 frame time | ${report.streamingFrames.p95FrameMs} ms | ${report.budgets.maxP95FrameMs} ms |`,
    `| Dropped frames (>25ms) | ${report.streamingFrames.droppedFramePct}% | ${report.budgets.maxDroppedFramePct}% |`,
    `| Long tasks total | ${report.streamingFrames.longTaskTotalMs} ms (${report.streamingFrames.longTaskCount}) | — |`,
    "",
    "## 4. Long-Session Soak Growth (Post-GC, Settled Second Half)",
    "",
    "| Metric | Slope / Iteration | Leak Ceiling |",
    "| --- | ---: | ---: |",
    `| JS Heap Used | ${report.soak.slopes.heapMBPerIter} MB/iter | ${report.budgets.maxHeapGrowthMBPerIter} MB/iter |`,
    `| DOM Nodes | ${report.soak.slopes.domNodesPerIter} nodes/iter | ${report.budgets.maxDomNodeGrowthPerIter} nodes/iter |`,
    `| JS Event Listeners | ${report.soak.slopes.listenersPerIter} listeners/iter | ${report.budgets.maxListenerGrowthPerIter} listeners/iter |`
  ]

  if (report.gate.violations.length > 0) {
    lines.push("", "## Gate Violations", "")
    for (const v of report.gate.violations) {
      lines.push(`- ${v}`)
    }
  }

  return `${lines.join("\n")}\n`
}

export const formatClientMetricsJson = (report) => `${JSON.stringify(report, null, 2)}\n`

export const discoverChromeBinary = async (explicitPath) => {
  const candidates = [
    explicitPath,
    process.env.CHROME_BIN,
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    "/Applications/Chromium.app/Contents/MacOS/Chromium",
    "/Applications/Google Chrome Canary.app/Contents/MacOS/Google Chrome Canary",
    "/usr/bin/google-chrome",
    "/usr/bin/chromium",
    "/usr/bin/chromium-browser"
  ].filter((c) => typeof c === "string" && c.trim().length > 0)

  for (const candidate of candidates) {
    try {
      await fs.access(candidate)
      return candidate
    } catch {
      // try next candidate
    }
  }
  return null
}

export const parseClientMetricsArgs = (argv) => {
  const opts = {
    help: false,
    dryRun: false,
    fixtureServer: false,
    strict: false,
    url: "",
    chrome: "",
    rounds: 3,
    soak: 6,
    outDir: "",
    jsonPath: "",
    markdownPath: "",
    compare: null
  }
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]
    if (arg === "--help" || arg === "-h") opts.help = true
    else if (arg === "--dry-run" || arg === "--self-test") opts.dryRun = true
    else if (arg === "--fixture-server") opts.fixtureServer = true
    else if (arg === "--strict") opts.strict = true
    else if (arg === "--url" && argv[i + 1]) opts.url = argv[++i]
    else if (arg === "--chrome" && argv[i + 1]) opts.chrome = argv[++i]
    else if (arg === "--rounds" && argv[i + 1]) opts.rounds = Math.max(1, Number(argv[++i]) || 3)
    else if (arg === "--soak" && argv[i + 1]) opts.soak = Math.max(2, Number(argv[++i]) || 6)
    else if (arg === "--out-dir" && argv[i + 1]) opts.outDir = argv[++i]
    else if (arg === "--json" && argv[i + 1]) opts.jsonPath = argv[++i]
    else if (arg === "--markdown" && argv[i + 1]) opts.markdownPath = argv[++i]
    else if (arg === "--compare" && argv[i + 1] && argv[i + 2]) {
      opts.compare = [argv[++i], argv[++i]]
    }
  }
  return opts
}

const FIXTURE_HARNESS_HTML = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <title>OpenAgents Client Metrics Harness</title>
  <style>
    body { margin: 0; font-family: "Psionic Sans", sans-serif; display: flex; height: 100vh; background: #0a0a0a; color: #fafafa; }
    aside { width: 240px; border-right: 1px solid #262626; padding: 12px; display: flex; flex-direction: column; gap: 6px; }
    aside button { text-align: left; padding: 8px 10px; background: #141414; color: #fafafa; border: 1px solid #262626; cursor: pointer; }
    main { flex: 1; display: flex; flex-direction: column; min-height: 0; }
    [data-testid="transcript-viewport"] { flex: 1; overflow-y: auto; padding: 16px; }
    ol { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 8px; }
    li { padding: 10px 12px; border: 1px solid #262626; background: #111; }
  </style>
</head>
<body>
  <aside data-slot="sidebar" id="sidebar"></aside>
  <main>
    <div data-slot="transcript-wrap">
      <div data-testid="transcript-viewport" role="log">
        <ol id="virtual-list"></ol>
      </div>
    </div>
  </main>
  <script>
    const THREADS = [
      { id: "short", title: "Short thread", count: 16 },
      { id: "long", title: "Long thread (2000 rows)", count: 2000 },
      { id: "working", title: "Streaming working thread", count: 180 },
      { id: "approval", title: "Approval gate thread", count: 48 }
    ];
    const WINDOW_SIZE = 28;
    const sidebar = document.getElementById("sidebar");
    const list = document.getElementById("virtual-list");
    let activeThread = THREADS[0];
    let liveStreamText = "";

    function renderWindow(thread) {
      const start = Math.max(0, thread.count - WINDOW_SIZE);
      const frag = document.createDocumentFragment();
      for (let i = start; i < thread.count; i += 1) {
        const li = document.createElement("li");
        li.dataset.rowIndex = String(i);
        li.textContent = thread.id + " message #" + (i + 1) + (i === thread.count - 1 && liveStreamText ? " " + liveStreamText : "");
        frag.appendChild(li);
      }
      list.replaceChildren(frag);
    }

    function switchThread(id) {
      const found = THREADS.find((t) => t.id === id) || THREADS[0];
      activeThread = found;
      liveStreamText = "";
      renderWindow(found);
      return found.id;
    }

    for (const thread of THREADS) {
      const btn = document.createElement("button");
      btn.dataset.testid = "sidebar-thread-" + thread.id;
      btn.textContent = thread.title;
      btn.addEventListener("click", () => switchThread(thread.id));
      sidebar.appendChild(btn);
    }

    renderWindow(activeThread);

    window.__oaMetricsHarness = {
      threadIds: THREADS.map((t) => t.id),
      switchThread,
      async streamBurst(chunks = 24) {
        switchThread("working");
        for (let i = 0; i < chunks; i += 1) {
          liveStreamText += "tok" + i + " ";
          const tail = list.lastElementChild;
          if (tail) tail.textContent = "working message #" + activeThread.count + " " + liveStreamText;
          await new Promise((r) => requestAnimationFrame(r));
        }
        return chunks;
      }
    };
  </script>
</body>
</html>`

export const startBuiltInFixtureServer = async () => {
  const server = http.createServer((_req, res) => {
    res.writeHead(200, { "content-type": "text/html; charset=utf-8" })
    res.end(FIXTURE_HARNESS_HTML)
  })
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve))
  const addr = server.address()
  const port = typeof addr === "object" && addr ? addr.port : 0
  return {
    url: `http://127.0.0.1:${port}/`,
    close: () => new Promise((resolve) => server.close(() => resolve()))
  }
}

class CdpSession {
  constructor(ws) {
    this.ws = ws
    this.nextId = 1
    this.pending = new Map()
    ws.addEventListener("message", (event) => {
      let msg
      try {
        msg = JSON.parse(String(event.data))
      } catch {
        return
      }
      if (typeof msg.id === "number" && this.pending.has(msg.id)) {
        const entry = this.pending.get(msg.id)
        this.pending.delete(msg.id)
        clearTimeout(entry.timer)
        if (msg.error) entry.reject(new Error(msg.error.message || JSON.stringify(msg.error)))
        else entry.resolve(msg.result ?? {})
      }
    })
  }

  send(method, params = {}, timeoutMs = 15_000) {
    const id = this.nextId++
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id)
        reject(new Error(`CDP timeout on ${method}`))
      }, timeoutMs)
      this.pending.set(id, { resolve, reject, timer })
      this.ws.send(JSON.stringify({ id, method, params }))
    })
  }

  async evaluate(expression) {
    const res = await this.send("Runtime.evaluate", {
      expression,
      awaitPromise: true,
      returnByValue: true
    })
    if (res.exceptionDetails) {
      throw new Error(
        res.exceptionDetails.exception?.description ||
          res.exceptionDetails.text ||
          "CDP evaluate exception"
      )
    }
    return res.result?.value
  }

  close() {
    try {
      this.ws.close()
    } catch {
      // ignore
    }
  }
}

const launchHeadlessChrome = async (chromeBin) => {
  const userDataDir = await fs.mkdtemp(path.join(os.tmpdir(), "oa-client-metrics-chrome-"))
  const proc = spawn(
    chromeBin,
    [
      "--headless=new",
      "--no-first-run",
      "--no-default-browser-check",
      "--use-mock-keychain",
      "--password-store=basic",
      "--disable-gpu",
      "--no-sandbox",
      "--disable-dev-shm-usage",
      "--disable-background-timer-throttling",
      "--disable-renderer-backgrounding",
      "--remote-debugging-port=0",
      `--user-data-dir=${userDataDir}`,
      "--js-flags=--expose-gc",
      "about:blank"
    ],
    { stdio: ["ignore", "pipe", "pipe"] }
  )

  const wsUrl = await new Promise((resolve, reject) => {
    let stderr = ""
    const timer = setTimeout(() => {
      reject(new Error(`Timed out waiting for Chrome DevTools endpoint. stderr=${stderr.slice(0, 400)}`))
    }, 15_000)
    proc.stderr.on("data", (chunk) => {
      stderr += chunk.toString("utf8")
      const match = /DevTools listening on (ws:\/\/[^\s]+)/.exec(stderr)
      if (match) {
        clearTimeout(timer)
        resolve(match[1])
      }
    })
    proc.once("exit", (code) => {
      clearTimeout(timer)
      reject(new Error(`Chrome exited early (${code}). stderr=${stderr.slice(0, 400)}`))
    })
  })

  const httpBase = wsUrl.replace(/^ws:/, "http:").replace(/\/devtools\/browser\/.*$/, "")
  const targetsRes = await fetch(`${httpBase}/json/list`)
  const targets = await targetsRes.json()
  const pageTarget = targets.find((t) => t.type === "page" && t.webSocketDebuggerUrl)
  if (!pageTarget) {
    throw new Error("No inspectable Chrome page target found")
  }

  const ws = new WebSocket(pageTarget.webSocketDebuggerUrl)
  await new Promise((resolve, reject) => {
    ws.addEventListener("open", () => resolve(), { once: true })
    ws.addEventListener("error", (err) => reject(err), { once: true })
  })

  const cdp = new CdpSession(ws)
  const dispose = async () => {
    cdp.close()
    try {
      proc.kill("SIGKILL")
    } catch {
      // ignore
    }
    await new Promise((resolve) => proc.once("exit", () => resolve()))
    await fs.rm(userDataDir, { recursive: true, force: true }).catch(() => undefined)
  }

  return { cdp, dispose }
}

const sampleCdpMemory = async (cdp, iteration) => {
  await cdp.send("HeapProfiler.collectGarbage").catch(() => undefined)
  const metricsRes = await cdp.send("Performance.getMetrics")
  const map = new Map((metricsRes.metrics ?? []).map((m) => [m.name, m.value]))
  return {
    iteration,
    heapMB: round((map.get("JSHeapUsedSize") ?? 0) / (1024 * 1024), 3),
    domNodes: Math.round(map.get("Nodes") ?? 0),
    listeners: Math.round(map.get("JSEventListeners") ?? 0)
  }
}

export const runDryRunSelfTest = (opts = {}) => {
  const rounds = opts.rounds ?? 3
  const soakIterations = opts.soak ?? 6
  const budgets = { ...DEFAULT_CLIENT_METRIC_BUDGETS, ...(opts.budgets ?? {}) }

  const switchSamples = []
  const cases = ["short", "long", "working", "approval"]
  for (let r = 1; r <= rounds; r += 1) {
    for (let i = 0; i < cases.length; i += 1) {
      const baseMs = r === 1 ? 18.4 + i * 3.1 : 9.2 + i * 1.4
      switchSamples.push({
        case: cases[i],
        visit: r === 1 ? "first" : "revisit",
        round: r,
        latencyMs: round(baseMs)
      })
    }
  }

  const frameDeltasMs = [
    16.6, 16.7, 16.5, 16.8, 16.6, 16.6, 16.9, 16.5, 16.7, 16.6, 16.6, 16.7, 16.5, 16.6, 16.8, 16.6
  ]
  const frameStats = computePercentiles(frameDeltasMs)
  const droppedFrames = frameDeltasMs.filter((d) => d > 25).length

  const soakSamples = []
  for (let i = 1; i <= soakIterations; i += 1) {
    // Realistic initial JIT warm-up in first half, flat steady state in second half
    const warmup = i <= Math.ceil(soakIterations / 2) ? i * 0.45 : Math.ceil(soakIterations / 2) * 0.45
    soakSamples.push({
      iteration: i,
      heapMB: round(14.2 + warmup + (i % 2 === 0 ? 0.04 : -0.02), 3),
      domNodes: 312 + (i % 2),
      listeners: 48
    })
  }
  const { slopes, leaks } = detectSoakLeaks(soakSamples, budgets)

  const report = {
    schemaVersion: 1,
    meta: {
      mode: "dry-run",
      targetUrl: opts.url || "dry-run://self-test",
      chromeBinary: null,
      rounds,
      soakIterations,
      generatedAt: opts.generatedAt ?? new Date().toISOString()
    },
    budgets,
    threadSwitch: {
      samples: switchSamples,
      summary: computePercentiles(switchSamples.map((s) => s.latencyMs))
    },
    domCensus: {
      documentNodes: 312,
      transcriptNodes: 148,
      sidebarNodes: 64,
      svgCount: 14,
      buttonCount: 22,
      codeBlockCount: 3,
      topTags: [
        { name: "div", count: 142 },
        { name: "span", count: 86 },
        { name: "li", count: 28 },
        { name: "button", count: 22 }
      ],
      heaviestPath: [{ node: "div[data-testid]", nodes: 148, children: [] }]
    },
    streamingFrames: {
      frameCount: frameDeltasMs.length,
      avgFrameMs: frameStats.mean,
      p50FrameMs: frameStats.p50,
      p95FrameMs: frameStats.p95,
      maxFrameMs: frameStats.max,
      droppedFrames,
      droppedFramePct: round((droppedFrames / frameDeltasMs.length) * 100),
      longTaskCount: 0,
      longTaskTotalMs: 0
    },
    soak: {
      samples: soakSamples,
      slopes,
      leaks
    }
  }
  report.gate = evaluateClientMetricsReport(report, budgets)
  return report
}

export const runLiveChromeMetrics = async (opts) => {
  const chromeBin = await discoverChromeBinary(opts.chrome)
  if (!chromeBin) {
    throw new Error(
      "Chrome/Chromium binary not found. Pass --chrome <path>, set CHROME_BIN, or use --dry-run."
    )
  }

  let fixtureServer = null
  let targetUrl = opts.url
  if (opts.fixtureServer || !targetUrl) {
    fixtureServer = await startBuiltInFixtureServer()
    targetUrl = fixtureServer.url
  }

  const budgets = { ...DEFAULT_CLIENT_METRIC_BUDGETS, ...(opts.budgets ?? {}) }
  const rounds = opts.rounds ?? 3
  const soakIterations = opts.soak ?? 6

  const { cdp, dispose } = await launchHeadlessChrome(chromeBin)
  try {
    await cdp.send("Page.enable")
    await cdp.send("Runtime.enable")
    await cdp.send("Performance.enable")
    await cdp.send("HeapProfiler.enable")

    await cdp.send("Page.navigate", { url: targetUrl })
    // Wait for document readyState === 'complete' and paint settle
    await cdp.evaluate(`new Promise((resolve) => {
      const done = () => requestAnimationFrame(() => requestAnimationFrame(resolve));
      if (document.readyState === "complete") done();
      else window.addEventListener("load", done, { once: true });
    })`)

    await cdp.evaluate(FRAME_TIMING_PROBE_EXPRESSION)

    // 1. Thread-switch latency measurement
    const switchSamples = []
    for (let r = 1; r <= rounds; r += 1) {
      const roundMeasures = await cdp.evaluate(`(async () => {
        const results = [];
        const buttons = [...document.querySelectorAll('[data-testid^="sidebar-thread-"], [data-testid^="sidebar-session-"]')];
        if (buttons.length > 0) {
          for (const btn of buttons.slice(0, 6)) {
            const label = btn.getAttribute("data-testid") || "thread";
            const t0 = performance.now();
            btn.click();
            await new Promise((res) => requestAnimationFrame(() => requestAnimationFrame(res)));
            results.push({ case: label, latencyMs: performance.now() - t0 });
          }
        } else {
          // Generic fallback if target page has no seeded sidebar rows yet: measure navigation/paint settle
          const t0 = performance.now();
          await new Promise((res) => requestAnimationFrame(() => requestAnimationFrame(res)));
          results.push({ case: "initial-shell", latencyMs: performance.now() - t0 });
        }
        return results;
      })()`)
      for (const m of roundMeasures ?? []) {
        switchSamples.push({
          case: m.case,
          visit: r === 1 ? "first" : "revisit",
          round: r,
          latencyMs: round(m.latencyMs)
        })
      }
    }

    // 2. DOM Node Census
    const domCensus = await cdp.evaluate(DOM_CENSUS_EXPRESSION)

    // 3. VirtualList streaming frame timing
    await cdp.evaluate("window.__oaMetricsFrames.start()")
    await cdp.evaluate(`(async () => {
      if (window.__oaMetricsHarness && typeof window.__oaMetricsHarness.streamBurst === "function") {
        await window.__oaMetricsHarness.streamBurst(20);
      } else {
        for (let i = 0; i < 16; i += 1) {
          await new Promise((r) => requestAnimationFrame(r));
        }
      }
    })()`)
    const rawFrames = await cdp.evaluate("window.__oaMetricsFrames.stop()")
    const frameDeltasMs = Array.isArray(rawFrames?.frameDeltasMs) ? rawFrames.frameDeltasMs : []
    const frameStats = computePercentiles(frameDeltasMs)
    const droppedFrames = rawFrames?.droppedFrames ?? 0
    const droppedFramePct =
      frameDeltasMs.length > 0 ? round((droppedFrames / frameDeltasMs.length) * 100) : 0

    // 4. Long-session soak loop (post-GC heap, DOM nodes, listeners)
    const soakSamples = []
    for (let i = 1; i <= soakIterations; i += 1) {
      await cdp.evaluate(`(async () => {
        if (window.__oaMetricsHarness) {
          window.__oaMetricsHarness.switchThread("long");
          await new Promise((r) => requestAnimationFrame(r));
          window.__oaMetricsHarness.switchThread("short");
          await new Promise((r) => requestAnimationFrame(r));
        } else {
          const buttons = [...document.querySelectorAll('[data-testid^="sidebar-thread-"], [data-testid^="sidebar-session-"]')];
          for (const btn of buttons.slice(0, 2)) {
            btn.click();
            await new Promise((r) => requestAnimationFrame(r));
          }
        }
      })()`)
      soakSamples.push(await sampleCdpMemory(cdp, i))
    }

    const { slopes, leaks } = detectSoakLeaks(soakSamples, budgets)

    const report = {
      schemaVersion: 1,
      meta: {
        mode: opts.fixtureServer ? "chrome-cdp-fixture" : "chrome-cdp",
        targetUrl,
        chromeBinary: chromeBin,
        rounds,
        soakIterations,
        generatedAt: new Date().toISOString()
      },
      budgets,
      threadSwitch: {
        samples: switchSamples,
        summary: computePercentiles(switchSamples.map((s) => s.latencyMs))
      },
      domCensus,
      streamingFrames: {
        frameCount: frameDeltasMs.length,
        avgFrameMs: frameStats.mean,
        p50FrameMs: frameStats.p50,
        p95FrameMs: frameStats.p95,
        maxFrameMs: frameStats.max,
        droppedFrames,
        droppedFramePct,
        longTaskCount: rawFrames?.longTaskCount ?? 0,
        longTaskTotalMs: round(rawFrames?.longTaskTotalMs ?? 0)
      },
      soak: {
        samples: soakSamples,
        slopes,
        leaks
      }
    }
    report.gate = evaluateClientMetricsReport(report, budgets)
    return report
  } finally {
    await dispose()
    if (fixtureServer) await fixtureServer.close()
  }
}

export const runClientMetrics = async (opts) => {
  const report = opts.dryRun ? runDryRunSelfTest(opts) : await runLiveChromeMetrics(opts)
  const markdown = formatClientMetricsMarkdown(report)
  const json = formatClientMetricsJson(report)

  if (opts.outDir) {
    await fs.mkdir(opts.outDir, { recursive: true })
    await fs.writeFile(path.join(opts.outDir, "client-metrics.json"), json, "utf8")
    await fs.writeFile(path.join(opts.outDir, "client-metrics.md"), markdown, "utf8")
  }
  if (opts.jsonPath) {
    await fs.mkdir(path.dirname(path.resolve(opts.jsonPath)), { recursive: true })
    await fs.writeFile(opts.jsonPath, json, "utf8")
  }
  if (opts.markdownPath) {
    await fs.mkdir(path.dirname(path.resolve(opts.markdownPath)), { recursive: true })
    await fs.writeFile(opts.markdownPath, markdown, "utf8")
  }

  return { report, markdown, json }
}

const HELP_TEXT = `Usage: pnpm report:client [options]

Options:
  --url <url>           Target running app URL (e.g. http://127.0.0.1:5173)
  --fixture-server      Drive headless Chrome against built-in VirtualList harness
  --chrome <path>       Path to Chrome/Chromium binary (or CHROME_BIN env var)
  --dry-run, --self-test Run deterministic self-test mode without Chrome
  --rounds <n>          Measured switch rounds (default: 3)
  --soak <n>            Soak iterations with post-GC heap/DOM sampling (default: 6)
  --out-dir <dir>       Write client-metrics.json and client-metrics.md to <dir>
  --json <path>         Write JSON report to <path>
  --markdown <path>     Write Markdown report to <path>
  --compare <a> <b>     Compare two client-metrics JSON reports for regressions
  --strict              Exit non-zero when any metric budget or soak ceiling fails
  -h, --help            Show this help message
`

const isDirectCli =
  typeof process.argv[1] === "string" &&
  process.argv[1].length > 0 &&
  import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href

if (isDirectCli) {
  const opts = parseClientMetricsArgs(process.argv.slice(2))
  if (opts.help) {
    process.stdout.write(HELP_TEXT)
    process.exit(0)
  }
  if (opts.compare) {
    const [basePath, candPath] = opts.compare
    const baseline = JSON.parse(await fs.readFile(basePath, "utf8"))
    const candidate = JSON.parse(await fs.readFile(candPath, "utf8"))
    const comparison = compareClientMetricsReports(baseline, candidate)
    process.stdout.write(`${JSON.stringify(comparison, null, 2)}\n`)
    process.exit(comparison.ok ? 0 : 1)
  }

  // Default to dry-run self-test if neither --url nor --fixture-server nor --chrome is specified
  const effectiveOpts =
    !opts.dryRun && !opts.url && !opts.fixtureServer && !opts.chrome
      ? { ...opts, dryRun: true }
      : opts

  try {
    const { report, markdown } = await runClientMetrics(effectiveOpts)
    process.stdout.write(markdown)
    if (effectiveOpts.strict && !report.gate.ok) {
      process.exit(1)
    }
  } catch (err) {
    process.stderr.write(`report:client failed: ${err instanceof Error ? err.message : String(err)}\n`)
    process.exit(2)
  }
}
