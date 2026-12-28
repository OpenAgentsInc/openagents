#if os(iOS)
import Foundation
import UIKit
import WebKit

/// iOS-Only Tier-1 Ephemeral WASI Cartridge Sandbox Host (`FTE-3`, `#15099`, `WNX-A1..A4`).
///
/// Architectural invariants:
/// - **Strictly iOS-only** (`#if os(iOS)` — never linked into `PsionicCodeDesktop.app`, keeping Desktop
///   at `0 WebKit / 0 JavaScriptCore / 0 Electron`).
/// - **Zero `WKWebView`s on boot**: `activeWebViewCount == 0` until the first Tier-1 WASI call.
/// - **Hidden `1×1` `WKWebsiteDataStore.nonPersistent()` `WKWebView`** with strict CSP
///   (`default-src 'none'; script-src 'unsafe-inline' 'wasm-unsafe-eval' psionic-sandbox:; connect-src 'none'`)
///   blocking 100% of outbound `fetch()` / `XHR` / `WebSocket` calls inside cartridges.
/// - **Zero-SAB `CSHM` staging**: transfers verified `PMW1` `.wasm` modules and Fenix `cowfs`
///   snapshots over an isolated `psionic-sandbox://shm/<slotId>?gen=<u64>` `WKURLSchemeHandler`.
/// - **Deterministic teardown (`<= 150 ms`)** on `UIApplication.willResignActiveNotification` or `60 s` idle.
@MainActor
final class MobileWasmSandboxHost: NSObject, WKNavigationDelegate {
    static let shared = MobileWasmSandboxHost()

    static let schemeName = "psionic-sandbox"
    static let engineAbi = "fenix-wasi-webkit-v1"
    static let cshmMagic = Data("CSHM".utf8)
    static let cshmHeaderBytes = 32
    static let strictCspHeader =
        "default-src 'none'; script-src 'unsafe-inline' 'wasm-unsafe-eval' psionic-sandbox: blob:; worker-src blob:; child-src blob:; connect-src 'none'; img-src 'none'; media-src 'none'; frame-src 'none'; base-uri 'none'; form-action 'none'"

    struct ExecutionResult {
        let ok: Bool
        let exitCode: Int
        let stdout: String
        let stderr: String
        let branchId: String
        let writtenPaths: [String]
        let deletedPaths: [String]
        let diffCard: RepoPackWorkspace.BranchDiffReport
        let execMs: Double
        let trapKind: String?
    }

    struct NetworkProbeResult {
        let blocked: Bool
        let errorMessage: String
    }

    private(set) var activeWebViewCount: Int = 0
    private(set) var lastTeardownMs: Double = 0

    private var webView: WKWebView?
    private var hiddenHostView: UIView?
    private var schemeHandler: SandboxSchemeHandler?
    private var idleTimer: Timer?
    private var isRunnerLoaded = false
    private var loadContinuations: [CheckedContinuation<Void, Error>] = []
    private var slotGeneration: UInt64 = 1
    private var cancelledRunIds: Set<String> = []
    private var resignObserver: NSObjectProtocol?
    private let idleTimeoutSeconds: TimeInterval

    init(idleTimeoutSeconds: TimeInterval = 60.0) {
        self.idleTimeoutSeconds = idleTimeoutSeconds
        super.init()
        self.resignObserver = NotificationCenter.default.addObserver(
            forName: UIApplication.willResignActiveNotification,
            object: nil,
            queue: .main
        ) { [weak self] _ in
            if Thread.isMainThread {
                MainActor.assumeIsolated {
                    _ = self?.teardown()
                }
            } else {
                Task { @MainActor in
                    _ = self?.teardown()
                }
            }
        }
    }

    /// Marks a single branch/invocation `cancellationId` as cancelled and terminates ONLY that branch's
    /// isolated Blob `Worker` without killing sibling `K=8` branches (`EXT-A4`).
    func cancelBranch(cancellationId: String) {
        cancelledRunIds.insert(cancellationId)
        if let wv = webView, isRunnerLoaded,
           let idData = try? JSONEncoder().encode(cancellationId),
           let idJson = String(data: idData, encoding: .utf8)
        {
            wv.evaluateJavaScript("window.__fenixCancelWorker && window.__fenixCancelWorker(\(idJson));")
        }
    }

    private static func scrubSecrets(_ raw: String) -> String {
        raw
            .replacingOccurrences(of: "sk-[A-Za-z0-9_-]{8,}", with: "[REDACTED_SECRET]", options: .regularExpression)
            .replacingOccurrences(of: "pss1\\.[A-Za-z0-9._-]+", with: "[REDACTED_SECRET]", options: .regularExpression)
            .replacingOccurrences(of: "(?i)bearer\\s+[A-Za-z0-9._~+/=-]+", with: "Bearer [REDACTED_SECRET]", options: .regularExpression)
    }

    deinit {
        if let obs = resignObserver {
            NotificationCenter.default.removeObserver(obs)
        }
    }

    // MARK: - Lifecycle (`0` WebViews on boot; `<= 150 ms` teardown)

    /// Destroys the hidden `WKWebView`, wipes all `CSHM` slots, and resets `activeWebViewCount = 0`.
    /// Returns elapsed teardown duration in milliseconds.
    @discardableResult
    func teardown() -> Double {
        let t0 = CFAbsoluteTimeGetCurrent()
        idleTimer?.invalidate()
        idleTimer = nil

        if let wv = webView {
            wv.stopLoading()
            wv.navigationDelegate = nil
            wv.removeFromSuperview()
            wv.configuration.websiteDataStore.removeData(
                ofTypes: WKWebsiteDataStore.allWebsiteDataTypes(),
                modifiedSince: .distantPast
            ) {}
        }
        webView = nil
        hiddenHostView?.removeFromSuperview()
        hiddenHostView = nil
        schemeHandler?.clearAllSlots()
        schemeHandler = nil
        isRunnerLoaded = false
        activeWebViewCount = 0

        let pending = loadContinuations
        loadContinuations.removeAll()
        for cont in pending {
            cont.resume(throwing: CancellationError())
        }

        let elapsedMs = (CFAbsoluteTimeGetCurrent() - t0) * 1000.0
        lastTeardownMs = elapsedMs
        return elapsedMs
    }

    private func resetIdleTimer() {
        idleTimer?.invalidate()
        idleTimer = Timer.scheduledTimer(withTimeInterval: idleTimeoutSeconds, repeats: false) { [weak self] _ in
            Task { @MainActor in
                _ = self?.teardown()
            }
        }
    }

    private func ensureWebViewReady() async throws -> (WKWebView, SandboxSchemeHandler) {
        resetIdleTimer()
        if let wv = webView, let handler = schemeHandler, isRunnerLoaded {
            return (wv, handler)
        }

        if webView == nil {
            let handler = SandboxSchemeHandler()
            let config = WKWebViewConfiguration()
            config.websiteDataStore = .nonPersistent()
            config.setURLSchemeHandler(handler, forURLScheme: Self.schemeName)
            config.defaultWebpagePreferences.allowsContentJavaScript = true

            let wv = WKWebView(frame: CGRect(x: 0, y: 0, width: 1, height: 1), configuration: config)
            wv.isHidden = true
            wv.isOpaque = false
            wv.alpha = 0.01
            wv.navigationDelegate = self

            // Attach offscreen to key window if available so WebKit OMG-JIT stays active on iOS
            if let scene = UIApplication.shared.connectedScenes.first as? UIWindowScene,
               let win = scene.windows.first {
                let container = UIView(frame: CGRect(x: -10, y: -10, width: 1, height: 1))
                container.isHidden = true
                container.isUserInteractionEnabled = false
                container.addSubview(wv)
                win.addSubview(container)
                self.hiddenHostView = container
            }

            self.schemeHandler = handler
            self.webView = wv
            self.activeWebViewCount = 1

            let runnerURL = URL(string: "\(Self.schemeName)://app/runner.html")!
            wv.load(URLRequest(url: runnerURL))
        }

        if !isRunnerLoaded {
            try await withCheckedThrowingContinuation { (cont: CheckedContinuation<Void, Error>) in
                loadContinuations.append(cont)
            }
        }
        guard let wv = webView, let handler = schemeHandler else {
            throw CancellationError()
        }
        return (wv, handler)
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        isRunnerLoaded = true
        let pending = loadContinuations
        loadContinuations.removeAll()
        for cont in pending {
            cont.resume(returning: ())
        }
    }

    func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
        let pending = loadContinuations
        loadContinuations.removeAll()
        for cont in pending {
            cont.resume(throwing: error)
        }
    }

    // MARK: - Tier-1 WASI Execution over Zero-SAB `CSHM` + Fenix `cowfs`

    /// Executes a verified WASI `.wasm` or signed `PMW1` cartridge against an isolated `RepoPackWorkspace`
    /// branch (`cowfs`) and returns a clean unified diff card.
    func runCartridge(
        cartridgeId: String,
        rawCartridgeData: Data,
        expectedSha256: String,
        trustedPubkeysHex: [String]? = nil,
        requireSignedPmw1: Bool = false,
        workspace: RepoPackWorkspace,
        stagedPaths: [String] = ["AGENTS.md", "README.md", "package.json"],
        writablePrefixes: [String] = ["fenix-", "out/"],
        args: [String] = [],
        commitOnSuccess: Bool = true,
        explicitBranchId: String? = nil,
        cancellationId: String? = nil,
        initSliceMs: Int32 = 2_000,
        initFuel: Int32 = 65_536,
        callSliceMs: Int32 = 10_000,
        callFuel: Int32 = 32_768,
        dumpOnTrap: Bool = false
    ) async throws -> ExecutionResult {
        let t0 = CFAbsoluteTimeGetCurrent()

        // 0. Validate dual init/call budgets via `#authority fenix-ns-policy.coax` (`EXT-A2`: init illegal without call)
        let budgetStatus = fenix_tassadar_validate_budgets(initSliceMs, callSliceMs, initFuel, callFuel)
        guard budgetStatus == 0 else {
            throw NSError(
                domain: "MobileWasmSandbox",
                code: Int(budgetStatus),
                userInfo: [NSLocalizedDescriptionKey: "Invalid dual WASI budgets (status=\(budgetStatus))"]
            )
        }
        if let cid = cancellationId, cancelledRunIds.remove(cid) != nil {
            throw CancellationError()
        }

        // 1. Verify signature, SHA-256, maxArtifactBytes, and load-time exports BEFORE waking WebView
        let verified = try WasmCartridgeStore.verifyCartridge(
            cartridgeId: cartridgeId,
            rawBytes: rawCartridgeData,
            expectedSha256: expectedSha256,
            trustedPubkeysHex: trustedPubkeysHex,
            requireSignedPmw1: requireSignedPmw1
        )

        // 2. Lazily allocate hidden nonPersistent WKWebView (0 WebViews prior to this call)
        let (wv, handler) = try await ensureWebViewReady()

        // 3. Fork isolated in-memory cowfs branch (or use caller-provided isolated branch)
        let ownsBranch = (explicitBranchId == nil)
        let branchId = explicitBranchId ?? "wasi-\(UUID().uuidString.prefix(8))"
        if ownsBranch {
            try workspace.forkBranch(branchId)
        }

        // 4. Build zero-SAB `CSHM` v1 binary slots (`psionic-sandbox://shm/wasm-<gen>` & `cowfs-<gen>`)
        var snapshotFiles: [String: String] = [:]
        for rel in stagedPaths {
            if let content = workspace.readFile(rel, branchId: branchId) {
                snapshotFiles[rel] = String(content.prefix(65_536))
            }
        }
        let cowfsJson = try JSONSerialization.data(
            withJSONObject: [
                "files": snapshotFiles,
                "args": [cartridgeId] + args,
                "initSliceMs": Int(initSliceMs),
                "callSliceMs": Int(callSliceMs)
            ],
            options: []
        )

        slotGeneration &+= 1
        let gen = slotGeneration
        let wasmSlotId = "wasm-\(gen)"
        let cowfsSlotId = "cowfs-\(gen)"
        handler.putCshmSlot(slotId: wasmSlotId, aliasId: "wasm", generation: gen, payload: verified.wasmBytes)
        handler.putCshmSlot(slotId: cowfsSlotId, aliasId: "cowfs", generation: gen, payload: cowfsJson)
        defer {
            handler.clearSlot(slotId: wasmSlotId)
            handler.clearSlot(slotId: cowfsSlotId)
        }

        if let cid = cancellationId, cancelledRunIds.remove(cid) != nil || Task.isCancelled {
            if ownsBranch { _ = workspace.discardBranch(branchId) }
            throw CancellationError()
        }

        // 5. Execute inside isolated per-branch OMG-JIT Blob Worker via `psionic-sandbox://shm/` CSHM loaders
        //    with `(releaseDigest, engineAbi)` WebAssembly.Module caching & dedicated `initSliceMs` / `callSliceMs` timers.
        let runId = cancellationId ?? branchId
        let jsCall = """
        return await window.__fenixRunWasiFromCshm(runId, releaseDigest, engineAbi, wasmSlot, wasmUrl, cowfsSlot, cowfsUrl, initSliceMs, callSliceMs);
        """
        let effectiveInitMs = max(1, Int(initSliceMs > 0 ? initSliceMs : 500))
        let effectiveCallMs = max(1, Int(callSliceMs))
        let rawResp = try await wv.callAsyncJavaScript(
            jsCall,
            arguments: [
                "runId": runId,
                "releaseDigest": verified.sha256,
                "engineAbi": Self.engineAbi,
                "wasmSlot": wasmSlotId,
                "wasmUrl": "\(Self.schemeName)://shm/\(wasmSlotId)?gen=\(gen)&loader=js",
                "cowfsSlot": cowfsSlotId,
                "cowfsUrl": "\(Self.schemeName)://shm/\(cowfsSlotId)?gen=\(gen)&loader=js",
                "initSliceMs": effectiveInitMs,
                "callSliceMs": effectiveCallMs
            ],
            in: nil,
            contentWorld: .page
        )

        if let cid = cancellationId, cancelledRunIds.remove(cid) != nil || Task.isCancelled {
            if ownsBranch { _ = workspace.discardBranch(branchId) }
            throw CancellationError()
        }
        if let dict = rawResp as? [String: Any], (dict["trapKind"] as? String) == "branch_cancelled" {
            if ownsBranch { _ = workspace.discardBranch(branchId) }
            throw CancellationError()
        }

        guard let dict = rawResp as? [String: Any] else {
            if ownsBranch { _ = workspace.discardBranch(branchId) }
            return ExecutionResult(
                ok: false,
                exitCode: 1,
                stdout: "",
                stderr: "Invalid sandbox response",
                branchId: branchId,
                writtenPaths: [],
                deletedPaths: [],
                diffCard: (try? workspace.diffBranch("main")) ?? RepoPackWorkspace.BranchDiffReport(branchId: "main", changedFiles: 0, entries: [], summary: "", patch: ""),
                execMs: (CFAbsoluteTimeGetCurrent() - t0) * 1000.0,
                trapKind: "invalid_sandbox_response"
            )
        }

        let ok = (dict["ok"] as? Bool) ?? false
        let exitCode = (dict["exitCode"] as? Int) ?? (ok ? 0 : 1)
        let stdout = (dict["stdout"] as? String) ?? ""
        let rawStderr = (dict["stderr"] as? String) ?? ""
        let stderr = dumpOnTrap ? Self.scrubSecrets(rawStderr) : rawStderr
        let trapKind = dict["trapKind"] as? String

        if !ok {
            if ownsBranch { _ = workspace.discardBranch(branchId) }
            return ExecutionResult(
                ok: false,
                exitCode: exitCode,
                stdout: stdout,
                stderr: Self.scrubSecrets(stderr),
                branchId: branchId,
                writtenPaths: [],
                deletedPaths: [],
                diffCard: (try? workspace.diffBranch("main")) ?? RepoPackWorkspace.BranchDiffReport(branchId: "main", changedFiles: 0, entries: [], summary: "", patch: ""),
                execMs: (CFAbsoluteTimeGetCurrent() - t0) * 1000.0,
                trapKind: trapKind ?? "wasi_trap"
            )
        }

        // 6. Apply `{ writes, deletes }` back into the forked cowfs branch with strict rw: prefix confinement
        let writesDict = (dict["writes"] as? [String: String]) ?? [:]
        let deletesList = (dict["deletes"] as? [String]) ?? []
        var writtenPaths: [String] = []
        var deletedPaths: [String] = []

        func isWritableAllowed(_ rel: String) -> Bool {
            guard RepoPackWorkspace.normalizeRelativePath(rel) != nil else { return false }
            return writablePrefixes.contains { prefix in
                rel == prefix || rel.hasPrefix(prefix)
            }
        }

        for (rel, text) in writesDict.sorted(by: { $0.key < $1.key }) {
            guard isWritableAllowed(rel) else {
                _ = workspace.discardBranch(branchId)
                return ExecutionResult(
                    ok: false,
                    exitCode: 13,
                    stdout: stdout,
                    stderr: "readonly_mount_violation: \(rel)",
                    branchId: branchId,
                    writtenPaths: [],
                    deletedPaths: [],
                    diffCard: (try? workspace.diffBranch("main")) ?? RepoPackWorkspace.BranchDiffReport(branchId: "main", changedFiles: 0, entries: [], summary: "", patch: ""),
                    execMs: (CFAbsoluteTimeGetCurrent() - t0) * 1000.0,
                    trapKind: "readonly_mount_violation"
                )
            }
            _ = try workspace.writeFile(rel, content: text, branchId: branchId)
            writtenPaths.append(rel)
        }

        for rel in deletesList.sorted() {
            guard isWritableAllowed(rel) else {
                _ = workspace.discardBranch(branchId)
                return ExecutionResult(
                    ok: false,
                    exitCode: 13,
                    stdout: stdout,
                    stderr: "readonly_mount_violation: delete \(rel)",
                    branchId: branchId,
                    writtenPaths: [],
                    deletedPaths: [],
                    diffCard: (try? workspace.diffBranch("main")) ?? RepoPackWorkspace.BranchDiffReport(branchId: "main", changedFiles: 0, entries: [], summary: "", patch: ""),
                    execMs: (CFAbsoluteTimeGetCurrent() - t0) * 1000.0,
                    trapKind: "readonly_mount_violation"
                )
            }
            _ = try workspace.deleteFile(rel, branchId: branchId)
            deletedPaths.append(rel)
        }

        let diffCard: RepoPackWorkspace.BranchDiffReport
        if commitOnSuccess {
            _ = try workspace.commitBranch(branchId)
            diffCard = try workspace.diffBranch("main")
        } else {
            diffCard = try workspace.diffBranch(branchId)
        }

        return ExecutionResult(
            ok: true,
            exitCode: exitCode,
            stdout: stdout,
            stderr: stderr,
            branchId: branchId,
            writtenPaths: writtenPaths,
            deletedPaths: deletedPaths,
            diffCard: diffCard,
            execMs: (CFAbsoluteTimeGetCurrent() - t0) * 1000.0,
            trapKind: nil
        )
    }

    /// Explicitly probes `fetch(url)` inside the sandbox to verify `connect-src 'none'` CSP enforcement.
    func probeNetworkFetchBlocked(url: String = "https://example.com/") async throws -> NetworkProbeResult {
        let (wv, _) = try await ensureWebViewReady()
        let resp = try await wv.callAsyncJavaScript(
            """
            try {
              const r = await fetch(targetUrl);
              return { blocked: false, error: "unexpected_status_" + r.status };
            } catch (err) {
              return { blocked: true, error: String(err && err.message ? err.message : err) };
            }
            """,
            arguments: ["targetUrl": url],
            in: nil,
            contentWorld: .page
        )
        let dict = resp as? [String: Any]
        return NetworkProbeResult(
            blocked: (dict?["blocked"] as? Bool) ?? false,
            errorMessage: (dict?["error"] as? String) ?? "unknown"
        )
    }

    /// Exposes raw 32-byte `CSHM`-framed slot bytes for unit/E2E assertions.
    func readCurrentCshmSlotFrame(slotId: String) -> Data? {
        schemeHandler?.readFramedSlot(slotId: slotId)
    }
}

// MARK: - Isolated `psionic-sandbox://` WKURLSchemeHandler with Zero-SAB `CSHM` Framing

private final class SandboxSchemeHandler: NSObject, WKURLSchemeHandler {
    private struct SlotRecord {
        let generation: UInt64
        let byteLength: Int
        let framedCshm: Data
    }

    private let lock = NSLock()
    private var slots: [String: SlotRecord] = [:]

    func putCshmSlot(slotId: String, aliasId: String? = nil, generation: UInt64, payload: Data) {
        // Canonical 32-byte CoalesceBinaryPort CSHM v1 frame (`oa.coalesce.shm.v1` + FNV-1a CRC)
        let frame = (try? FenixHttpfsSyncClient.encodeCshmFrame(
            payload: payload,
            generation: max(1, generation),
            dtype: 0,
            flags: FenixHttpfsSyncClient.cshmFlagPayloadCrc
        )) ?? Data()
        let record = SlotRecord(generation: generation, byteLength: payload.count, framedCshm: frame)

        lock.lock()
        slots[slotId] = record
        if let aliasId {
            slots[aliasId] = record
        }
        lock.unlock()
    }

    func clearSlot(slotId: String) {
        lock.lock()
        slots.removeValue(forKey: slotId)
        lock.unlock()
    }

    func clearAllSlots() {
        lock.lock()
        slots.removeAll()
        lock.unlock()
    }

    func readFramedSlot(slotId: String) -> Data? {
        lock.lock()
        defer { lock.unlock() }
        return slots[slotId]?.framedCshm
    }

    func webView(_ webView: WKWebView, start urlSchemeTask: any WKURLSchemeTask) {
        guard let url = urlSchemeTask.request.url else {
            urlSchemeTask.didFailWithError(URLError(.badURL))
            return
        }
        let host = (url.host ?? "").lowercased()
        if host == "app" {
            let html = Data(Self.runnerHTML.utf8)
            respond(task: urlSchemeTask, url: url, status: 200, mime: "text/html; charset=utf-8", data: html)
            return
        }
        if host == "shm" {
            let slotId = url.path.trimmingCharacters(in: CharacterSet(charactersIn: "/"))
            let comps = URLComponents(url: url, resolvingAgainstBaseURL: false)
            let reqGen = comps?.queryItems?.first(where: { $0.name == "gen" })?.value.flatMap(UInt64.init)
            let loader = comps?.queryItems?.first(where: { $0.name == "loader" })?.value

            lock.lock()
            let rec = slots[slotId]
            lock.unlock()

            guard let rec else {
                respond(task: urlSchemeTask, url: url, status: 404, mime: "text/plain", data: Data("Slot Not Found".utf8))
                return
            }
            if let reqGen, reqGen != rec.generation {
                respond(
                    task: urlSchemeTask,
                    url: url,
                    status: 409,
                    mime: "text/plain",
                    data: Data("Stale CSHM Generation".utf8),
                    extraHeaders: ["X-Coalesce-Shm-Active-Gen": "\(rec.generation)"]
                )
                return
            }

            let shmHeaders: [String: String] = [
                "X-Coalesce-Shm-Version": "1",
                "X-Coalesce-Shm-Gen": "\(rec.generation)",
                "X-Coalesce-Shm-Dtype": "0",
                "X-Coalesce-Shm-Flags": "4",
                "X-Coalesce-Shm-Byte-Length": "\(rec.byteLength)"
            ]

            if loader == "js" {
                // Delivered over script-src psionic-sandbox: so CSP `connect-src 'none'` stays 100% intact!
                // Carries the exact 32-byte CoalesceBinaryPort CSHM v1 framed bytes and verifies FNV-1a CRC on the guest side.
                let b64 = rec.framedCshm.base64EncodedString()
                let js = "window.__fenixReceiveCshm('\(slotId)', '\(b64)');\n"
                respond(task: urlSchemeTask, url: url, status: 200, mime: "application/javascript; charset=utf-8", data: Data(js.utf8), extraHeaders: shmHeaders)
            } else {
                respond(task: urlSchemeTask, url: url, status: 200, mime: "application/octet-stream", data: rec.framedCshm, extraHeaders: shmHeaders)
            }
            return
        }
        respond(task: urlSchemeTask, url: url, status: 403, mime: "text/plain", data: Data("Forbidden".utf8))
    }

    func webView(_ webView: WKWebView, stop urlSchemeTask: any WKURLSchemeTask) {}

    private func respond(
        task: any WKURLSchemeTask,
        url: URL,
        status: Int,
        mime: String,
        data: Data,
        extraHeaders: [String: String] = [:]
    ) {
        var headers: [String: String] = [
            "Content-Type": mime,
            "Content-Length": "\(data.count)",
            "Cache-Control": "no-store",
            "Content-Security-Policy": MobileWasmSandboxHost.strictCspHeader
        ]
        for (k, v) in extraHeaders { headers[k] = v }
        let response = HTTPURLResponse(url: url, statusCode: status, httpVersion: "HTTP/1.1", headerFields: headers)!
        task.didReceive(response)
        task.didReceive(data)
        task.didFinish()
    }

    /// Minimal self-contained `wasi_snapshot_preview1` OMG-JIT runtime with:
    /// - `(releaseDigest, engineAbi)` LRU `WebAssembly.Module` cache (`max = 16`)
    /// - Per-branch isolated Blob `Worker` execution (`worker.terminate()` kills ONLY the target branch)
    /// - Enforced dual `initSliceMs` & `callSliceMs` watchdog timers (`0` `SharedArrayBuffer`, `connect-src 'none'`).
    private static let runnerHTML = """
    <!doctype html>
    <html>
    <head>
      <meta charset="utf-8">
      <meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline' 'wasm-unsafe-eval' psionic-sandbox: blob:; worker-src blob:; child-src blob:; connect-src 'none'; img-src 'none'; media-src 'none'; frame-src 'none';">
    </head>
    <body>
    <script>
    (function () {
      const dec = new TextDecoder("utf-8");
      const pendingSlots = new Map();
      const moduleCache = new Map();
      const MAX_MODULE_CACHE = 16;
      const activeWorkers = new Map();
      window.__fenixModuleCache = moduleCache;
      window.__fenixActiveWorkers = activeWorkers;

      function fnv1a32Step(seed, u8) {
        let h = seed >>> 0;
        for (let i = 0; i < u8.byteLength; i++) {
          h = Math.imul((h ^ u8[i]) >>> 0, 0x01000193) >>> 0;
        }
        return h >>> 0;
      }

      window.__fenixReceiveCshm = function(slotId, b64) {
        const bin = atob(b64);
        const frame = new Uint8Array(bin.length);
        for (let i = 0; i < bin.length; i++) frame[i] = bin.charCodeAt(i);
        if (frame.length < 32 || frame[0] !== 0x43 || frame[1] !== 0x53 || frame[2] !== 0x48 || frame[3] !== 0x4d) {
          throw new Error("invalid_cshm_magic");
        }
        const dv = new DataView(frame.buffer, frame.byteOffset, frame.byteLength);
        const ver = dv.getUint16(4, true);
        if (ver !== 1) throw new Error("invalid_cshm_version");
        const flags = dv.getUint8(7);
        const payloadLen = dv.getUint32(16, true);
        if (frame.byteLength !== 32 + payloadLen) throw new Error("invalid_cshm_length");
        const wantCrc = dv.getUint32(20, true);
        const payload = frame.subarray(32, 32 + payloadLen);
        let gotCrc = fnv1a32Step(0x811c9dc5, frame.subarray(0, 20));
        if ((flags & 4) !== 0) gotCrc = fnv1a32Step(gotCrc, payload);
        if ((gotCrc >>> 0) !== (wantCrc >>> 0)) throw new Error("invalid_cshm_crc");
        const waiter = pendingSlots.get(slotId);
        if (waiter) {
          pendingSlots.delete(slotId);
          waiter.resolve(payload);
        }
      };

      function loadCshmSlot(slotId, url) {
        return new Promise((resolve, reject) => {
          pendingSlots.set(slotId, { resolve, reject });
          const s = document.createElement("script");
          s.src = url;
          s.onerror = () => {
            pendingSlots.delete(slotId);
            reject(new Error("cshm_load_failed:" + slotId));
          };
          document.head.appendChild(s);
          s.onload = () => { s.remove(); };
        });
      }

      const workerSource = [
        "const dec = new TextDecoder('utf-8');",
        "const enc = new TextEncoder();",
        "self.onmessage = async function(ev) {",
        "  const msg = ev.data || {};",
        "  try {",
        "    const snap = msg.snap || {};",
        "    const initialFiles = snap.files || {};",
        "    const files = new Map();",
        "    for (const [k, v] of Object.entries(initialFiles)) { files.set(k, enc.encode(String(v))); }",
        "    const writtenSet = new Set();",
        "    const deletedSet = new Set();",
        "    const args = Array.isArray(snap.args) ? snap.args.map(String) : ['cartridge.wasm'];",
        "    let stdoutChunks = [];",
        "    let stderrChunks = [];",
        "    let nextFd = 4;",
        "    const openFds = new Map();",
        "    let memory = null;",
        "    let exitCode = 0;",
        "    function memView() { return new DataView(memory.buffer); }",
        "    function memBytes() { return new Uint8Array(memory.buffer); }",
        "    const wasi = {",
        "      args_sizes_get(argcPtr, argvBufSizePtr) {",
        "        const dv = memView();",
        "        let total = 0;",
        "        for (const a of args) total += enc.encode(a).length + 1;",
        "        dv.setUint32(argcPtr, args.length, true);",
        "        dv.setUint32(argvBufSizePtr, total, true);",
        "        return 0;",
        "      },",
        "      args_get(argvPtr, argvBufPtr) {",
        "        const dv = memView(); const u8 = memBytes(); let bufOff = argvBufPtr;",
        "        for (let i = 0; i < args.length; i++) {",
        "          dv.setUint32(argvPtr + i * 4, bufOff, true);",
        "          const ab = enc.encode(args[i]); u8.set(ab, bufOff); u8[bufOff + ab.length] = 0; bufOff += ab.length + 1;",
        "        }",
        "        return 0;",
        "      },",
        "      environ_sizes_get(cntPtr, bufPtr) { const dv = memView(); dv.setUint32(cntPtr, 0, true); dv.setUint32(bufPtr, 0, true); return 0; },",
        "      environ_get() { return 0; },",
        "      fd_prestat_get(fd, bufPtr) { if (fd !== 3) return 8; const dv = memView(); dv.setUint8(bufPtr, 0); dv.setUint32(bufPtr + 4, 1, true); return 0; },",
        "      fd_prestat_dir_name(fd, pathPtr, pathLen) { if (fd !== 3) return 8; if (pathLen >= 1) memBytes()[pathPtr] = 0x2e; return 0; },",
        "      fd_fdstat_get(fd, statPtr) { const dv = memView(); dv.setUint8(statPtr, fd === 3 ? 3 : 4); dv.setUint16(statPtr + 2, 0, true); dv.setBigUint64(statPtr + 8, 0x1fffffffn, true); dv.setBigUint64(statPtr + 16, 0x1fffffffn, true); return 0; },",
        "      path_open(dirfd, dirflags, pathPtr, pathLen, oflags, rightsBase, rightsInh, fdflags, openedFdPtr) {",
        "        if (dirfd !== 3) return 8;",
        "        const rel = dec.decode(memBytes().subarray(pathPtr, pathPtr + pathLen)).replace(/^\\\\.?\\\\/+/, '');",
        "        if (!rel || rel.includes('..')) return 28;",
        "        const creat = (oflags & 1) !== 0; const trunc = (oflags & 8) !== 0;",
        "        if (!files.has(rel)) { if (!creat) return 44; files.set(rel, new Uint8Array(0)); writtenSet.add(rel); deletedSet.delete(rel); }",
        "        else if (trunc) { files.set(rel, new Uint8Array(0)); writtenSet.add(rel); }",
        "        const fd = nextFd++; openFds.set(fd, { path: rel, offset: 0 }); memView().setUint32(openedFdPtr, fd, true); return 0;",
        "      },",
        "      fd_read(fd, iovsPtr, iovsLen, nreadPtr) {",
        "        const h = openFds.get(fd); if (!h) return 8; const src = files.get(h.path) || new Uint8Array(0);",
        "        const dv = memView(); const u8 = memBytes(); let total = 0;",
        "        for (let i = 0; i < iovsLen; i++) {",
        "          const ptr = dv.getUint32(iovsPtr + i * 8, true); const len = dv.getUint32(iovsPtr + i * 8 + 4, true);",
        "          const take = Math.min(len, Math.max(0, src.length - h.offset));",
        "          if (take > 0) { u8.set(src.subarray(h.offset, h.offset + take), ptr); h.offset += take; total += take; }",
        "        }",
        "        dv.setUint32(nreadPtr, total, true); return 0;",
        "      },",
        "      fd_write(fd, iovsPtr, iovsLen, nwrittenPtr) {",
        "        const dv = memView(); const u8 = memBytes(); let total = 0; const parts = [];",
        "        for (let i = 0; i < iovsLen; i++) {",
        "          const ptr = dv.getUint32(iovsPtr + i * 8, true); const len = dv.getUint32(iovsPtr + i * 8 + 4, true);",
        "          parts.push(u8.slice(ptr, ptr + len)); total += len;",
        "        }",
        "        const merged = new Uint8Array(total); let pos = 0;",
        "        for (const p of parts) { merged.set(p, pos); pos += p.length; }",
        "        if (fd === 1) stdoutChunks.push(merged);",
        "        else if (fd === 2) stderrChunks.push(merged);",
        "        else {",
        "          const h = openFds.get(fd); if (!h) return 8;",
        "          const cur = files.get(h.path) || new Uint8Array(0); const end = h.offset + merged.length;",
        "          const next = new Uint8Array(Math.max(cur.length, end)); next.set(cur, 0); next.set(merged, h.offset);",
        "          h.offset = end; files.set(h.path, next); writtenSet.add(h.path); deletedSet.delete(h.path);",
        "        }",
        "        dv.setUint32(nwrittenPtr, total, true); return 0;",
        "      },",
        "      fd_close(fd) { openFds.delete(fd); return 0; },",
        "      path_unlink_file(dirfd, pathPtr, pathLen) {",
        "        if (dirfd !== 3) return 8;",
        "        const rel = dec.decode(memBytes().subarray(pathPtr, pathPtr + pathLen)).replace(/^\\\\.?\\\\/+/, '');",
        "        if (!files.has(rel)) return 44; files.delete(rel); writtenSet.delete(rel); deletedSet.add(rel); return 0;",
        "      },",
        "      clock_time_get(id, prec, outPtr) { memView().setBigUint64(outPtr, BigInt(Date.now()) * 1000000n, true); return 0; },",
        "      random_get(bufPtr, bufLen) { crypto.getRandomValues(memBytes().subarray(bufPtr, bufPtr + bufLen)); return 0; },",
        "      proc_exit(code) { exitCode = code >>> 0; throw { __wasiExit: true, code: exitCode }; }",
        "    };",
        "    const mod = msg.mod ? msg.mod : await WebAssembly.compile(msg.wasmBytes);",
        "    const inst = await WebAssembly.instantiate(mod, { wasi_snapshot_preview1: wasi });",
        "    memory = inst.exports.memory;",
        "    self.postMessage({ phase: 'init_done' });",
        "    try { inst.exports._start(); } catch (e) { if (!e || !e.__wasiExit) throw e; }",
        "    const joinChunks = (arr) => {",
        "      const len = arr.reduce((a, b) => a + b.length, 0); const out = new Uint8Array(len); let p = 0;",
        "      for (const c of arr) { out.set(c, p); p += c.length; } return dec.decode(out);",
        "    };",
        "    const writes = {};",
        "    for (const p of writtenSet) { writes[p] = dec.decode(files.get(p) || new Uint8Array(0)); }",
        "    self.postMessage({ phase: 'done', result: { ok: exitCode === 0, exitCode, stdout: joinChunks(stdoutChunks), stderr: joinChunks(stderrChunks), writes, deletes: Array.from(deletedSet) } });",
        "  } catch (err) {",
        "    self.postMessage({ phase: 'done', result: { ok: false, exitCode: 1, stdout: '', stderr: String(err && err.message ? err.message : err), trapKind: 'wasm_trap', writes: {}, deletes: [] } });",
        "  }",
        "};"
      ].join("\\n");
      const workerBlobUrl = URL.createObjectURL(new Blob([workerSource], { type: "application/javascript" }));

      window.__fenixCancelWorker = function(runId) {
        const entry = activeWorkers.get(runId);
        if (!entry) return false;
        entry.finish({
          ok: false,
          exitCode: 130,
          stdout: "",
          stderr: "branch_cancelled",
          trapKind: "branch_cancelled",
          writes: {},
          deletes: []
        });
        return true;
      };

      async function getOrCompileCachedModule(cacheKey, wasmSlot, wasmUrl, initBudgetMs) {
        const hit = moduleCache.get(cacheKey);
        if (hit) {
          moduleCache.delete(cacheKey);
          moduleCache.set(cacheKey, hit);
          return { mod: hit.mod, wasmBytes: hit.wasmBytes, cacheHit: true };
        }
        const wasmBytes = await loadCshmSlot(wasmSlot, wasmUrl);
        let timer = null;
        const mod = await Promise.race([
          WebAssembly.compile(wasmBytes),
          new Promise((_, reject) => {
            timer = setTimeout(() => reject(new Error("init_budget_exceeded")), Math.max(1, initBudgetMs));
          })
        ]).finally(() => { if (timer) clearTimeout(timer); });
        const copy = new Uint8Array(wasmBytes);
        if (moduleCache.size >= MAX_MODULE_CACHE) {
          const oldest = moduleCache.keys().next().value;
          if (oldest !== undefined) moduleCache.delete(oldest);
        }
        moduleCache.set(cacheKey, { mod, wasmBytes: copy });
        return { mod, wasmBytes: copy, cacheHit: false };
      }

      window.__fenixRunWasiFromCshm = async function(runId, releaseDigest, engineAbi, wasmSlot, wasmUrl, cowfsSlot, cowfsUrl, initSliceMs, callSliceMs) {
        const initMs = Math.max(1, Number(initSliceMs) || 2000);
        const callMs = Math.max(1, Number(callSliceMs) || 5000);
        const initDeadline = performance.now() + initMs;
        try {
          const cacheKey = String(releaseDigest || wasmSlot) + ":" + String(engineAbi || "fenix-wasi-webkit-v1");
          const [{ mod, wasmBytes, cacheHit }, cowfsBytes] = await Promise.all([
            getOrCompileCachedModule(cacheKey, wasmSlot, wasmUrl, initMs),
            loadCshmSlot(cowfsSlot, cowfsUrl)
          ]);
          const snap = JSON.parse(dec.decode(cowfsBytes));
          const remInitMs = Math.max(1, Math.ceil(initDeadline - performance.now()));

          return await new Promise((resolve) => {
            let settled = false;
            let initTimer = null;
            let callTimer = null;
            const worker = new Worker(workerBlobUrl);

            function finish(res) {
              if (settled) return;
              settled = true;
              if (initTimer) clearTimeout(initTimer);
              if (callTimer) clearTimeout(callTimer);
              activeWorkers.delete(runId);
              try { worker.terminate(); } catch (_) {}
              resolve(Object.assign({}, res, { cacheHit }));
            }

            activeWorkers.set(runId, { worker, finish });

            initTimer = setTimeout(() => {
              finish({
                ok: false,
                exitCode: 124,
                stdout: "",
                stderr: "init_budget_exceeded",
                trapKind: "init_budget_exceeded",
                writes: {},
                deletes: []
              });
            }, remInitMs);

            worker.onmessage = function(ev) {
              const data = ev.data || {};
              if (data.phase === "init_done") {
                if (initTimer) { clearTimeout(initTimer); initTimer = null; }
                callTimer = setTimeout(() => {
                  finish({
                    ok: false,
                    exitCode: 124,
                    stdout: "",
                    stderr: "call_budget_exceeded",
                    trapKind: "call_budget_exceeded",
                    writes: {},
                    deletes: []
                  });
                }, callMs);
                return;
              }
              if (data.phase === "done" && data.result) {
                finish(data.result);
              }
            };

            worker.onerror = function(err) {
              finish({
                ok: false,
                exitCode: 1,
                stdout: "",
                stderr: String(err && err.message ? err.message : "worker_error"),
                trapKind: "wasm_trap",
                writes: {},
                deletes: []
              });
            };

            try {
              worker.postMessage({ mod, snap });
            } catch (_) {
              worker.postMessage({ wasmBytes, snap });
            }
          });
        } catch (err) {
          const msg = String(err && err.message ? err.message : err);
          const isInitTimeout = msg.includes("init_budget_exceeded");
          return {
            ok: false,
            exitCode: isInitTimeout ? 124 : 1,
            stdout: "",
            stderr: msg,
            trapKind: isInitTimeout ? "init_budget_exceeded" : "wasm_trap",
            writes: {},
            deletes: []
          };
        }
      };
    })();
    </script>
    </body>
    </html>
    """
}
#endif
