// Firm reason: 6 (macOS AppKit NSWindow + WKWebView + WorkOS auth + oa-worker process host for the bare Coax + @effect/ui desktop app).
import AppKit
import AuthenticationServices
import CryptoKit
import Foundation
import Security
import WebKit

private final class BareSchemeHandler: NSObject, WKURLSchemeHandler {
    private let rootURL: URL

    init(rootURL: URL) {
        self.rootURL = rootURL.standardizedFileURL
        super.init()
    }

    private static func mimeType(for ext: String) -> String {
        switch ext.lowercased() {
        case "html", "htm": return "text/html; charset=utf-8"
        case "js", "mjs": return "application/javascript; charset=utf-8"
        case "css": return "text/css; charset=utf-8"
        case "json": return "application/json; charset=utf-8"
        case "svg": return "image/svg+xml"
        case "png": return "image/png"
        case "woff2": return "font/woff2"
        default: return "application/octet-stream"
        }
    }

    private func resolveURL(_ requestURL: URL) -> URL {
        var rel = requestURL.path
        while rel.hasPrefix("/") { rel.removeFirst() }
        if rel.isEmpty { rel = "index.html" }
        let candidate = rootURL.appendingPathComponent(rel).standardizedFileURL
        guard candidate.path.hasPrefix(rootURL.path + "/") || candidate.path == rootURL.path else {
            return rootURL.appendingPathComponent("index.html")
        }
        var isDir: ObjCBool = false
        if FileManager.default.fileExists(atPath: candidate.path, isDirectory: &isDir), !isDir.boolValue {
            return candidate
        }
        return rootURL.appendingPathComponent("index.html")
    }

    func webView(_ webView: WKWebView, start urlSchemeTask: any WKURLSchemeTask) {
        guard let url = urlSchemeTask.request.url else {
            urlSchemeTask.didFailWithError(NSError(domain: "OpenAgents", code: 400))
            return
        }
        let fileURL = resolveURL(url)
        guard let data = try? Data(contentsOf: fileURL) else {
            let resp = HTTPURLResponse(url: url, statusCode: 404, httpVersion: "HTTP/1.1", headerFields: nil)!
            urlSchemeTask.didReceive(resp)
            urlSchemeTask.didFinish()
            return
        }
        let headers: [String: String] = [
            "Content-Type": Self.mimeType(for: fileURL.pathExtension),
            "Content-Length": String(data.count),
            "Cache-Control": fileURL.pathExtension.lowercased() == "html" ? "no-cache" : "public, max-age=3600"
        ]
        let resp = HTTPURLResponse(url: url, statusCode: 200, httpVersion: "HTTP/1.1", headerFields: headers)!
        urlSchemeTask.didReceive(resp)
        urlSchemeTask.didReceive(data)
        urlSchemeTask.didFinish()
    }

    func webView(_ webView: WKWebView, stop urlSchemeTask: any WKURLSchemeTask) {}
}

// MARK: - WorkOS Account Auth + Convex Sync Token Manager

private struct BareAuthSession: Codable, Equatable {
    var origin: String
    var accountId: String
    var email: String
    var label: String
    var workosUserId: String?
    var accessToken: String
    var refreshToken: String
    var expiresAtMs: Int64
}

private struct BareSyncGrant {
    let token: String
    let expiresAtMs: Int64
    let accountId: String
    let convexUrl: String
}

private final class BareWebAuthPresentationContext: NSObject, ASWebAuthenticationPresentationContextProviding {
    private weak var window: NSWindow?
    init(window: NSWindow) { self.window = window }
    func presentationAnchor(for session: ASWebAuthenticationSession) -> ASPresentationAnchor {
        window ?? NSApp.keyWindow ?? ASPresentationAnchor()
    }
}

private final class BareAuthManager {
    private static let redirectURI = "openagents://auth/callback"
    private static let workosOrigin = "https://api.workos.com"
    private static let defaultConvexUrl = "https://convex.openagents.com"

    let apiOrigin: String
    private let lock = NSLock()
    private var session: BareAuthSession?
    private var cachedSyncGrant: BareSyncGrant?
    private var pendingMagicToken: String = ""
    private var pendingMagicEmail: String = ""
    private var activeOAuthSession: ASWebAuthenticationSession?
    private var activePresentationCtx: BareWebAuthPresentationContext?

    init() {
        let envOrigin = (ProcessInfo.processInfo.environment["OPENAGENTS_API_ORIGIN"] ?? "")
            .trimmingCharacters(in: .whitespacesAndNewlines)
        if envOrigin == "https://staging.openagents.com"
            || envOrigin.hasPrefix("http://127.0.0.1:")
            || envOrigin.hasPrefix("http://localhost:") {
            self.apiOrigin = envOrigin.hasSuffix("/") ? String(envOrigin.dropLast()) : envOrigin
        } else {
            self.apiOrigin = "https://openagents.com"
        }
        self.session = Self.loadStoredSession(expectedOrigin: self.apiOrigin)
    }

    var currentSession: BareAuthSession? {
        lock.lock()
        defer { lock.unlock() }
        return session
    }

    var isAuthenticated: Bool {
        guard let s = currentSession else { return false }
        return !s.accountId.isEmpty && !s.accessToken.isEmpty
    }

    private static func configDirectoryURL() -> URL {
        if let xdg = ProcessInfo.processInfo.environment["XDG_CONFIG_HOME"]?
            .trimmingCharacters(in: .whitespacesAndNewlines),
           !xdg.isEmpty {
            return URL(fileURLWithPath: xdg).appendingPathComponent("openagents", isDirectory: true)
        }
        return FileManager.default.homeDirectoryForCurrentUser
            .appendingPathComponent(".config", isDirectory: true)
            .appendingPathComponent("openagents", isDirectory: true)
    }

    private static func authFileURL() -> URL {
        configDirectoryURL().appendingPathComponent("desktop-auth.json")
    }

    private static func loadStoredSession(expectedOrigin: String) -> BareAuthSession? {
        let url = authFileURL()
        guard let data = try? Data(contentsOf: url),
              let decoded = try? JSONDecoder().decode(BareAuthSession.self, from: data),
              decoded.origin == expectedOrigin,
              !decoded.accountId.isEmpty,
              !decoded.accessToken.isEmpty else {
            return nil
        }
        return decoded
    }

    private func persistSession(_ next: BareAuthSession) {
        lock.lock()
        session = next
        cachedSyncGrant = nil
        lock.unlock()

        let dir = Self.configDirectoryURL()
        let url = Self.authFileURL()
        try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.prettyPrinted, .sortedKeys]
        if let data = try? encoder.encode(next) {
            try? data.write(to: url, options: .atomic)
            chmod(url.path, 0o600)
        }
    }

    func clearSession() {
        lock.lock()
        session = nil
        cachedSyncGrant = nil
        pendingMagicToken = ""
        pendingMagicEmail = ""
        lock.unlock()
        try? FileManager.default.removeItem(at: Self.authFileURL())
    }

    private static func nowMs() -> Int64 {
        Int64(Date().timeIntervalSince1970 * 1000)
    }

    private static func b64url(_ data: Data) -> String {
        data.base64EncodedString()
            .replacingOccurrences(of: "+", with: "-")
            .replacingOccurrences(of: "/", with: "_")
            .replacingOccurrences(of: "=", with: "")
    }

    private static func constantTimeEqual(_ a: String, _ b: String) -> Bool {
        let ab = Array(a.utf8), bb = Array(b.utf8)
        guard ab.count == bb.count, !ab.isEmpty else { return false }
        var diff: UInt8 = 0
        for i in 0..<ab.count { diff |= ab[i] ^ bb[i] }
        return diff == 0
    }

    private static func extractErrorMessage(_ data: Data, fallback: String) -> String {
        if let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any] {
            if let err = obj["error"] as? String, !err.isEmpty { return err }
            if let msg = obj["message"] as? String, !msg.isEmpty { return msg }
        }
        return fallback
    }

    private func httpJSON(
        method: String,
        path: String,
        body: [String: Any]? = nil,
        bearerToken: String? = nil
    ) async -> (status: Int, json: [String: Any]?, raw: Data) {
        guard let url = URL(string: apiOrigin + path) else {
            return (0, nil, Data())
        }
        var req = URLRequest(url: url, cachePolicy: .reloadIgnoringLocalAndRemoteCacheData, timeoutInterval: 25)
        req.httpMethod = method
        req.setValue("application/json", forHTTPHeaderField: "Accept")
        if let token = bearerToken, !token.isEmpty {
            req.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
        }
        if let body {
            req.setValue("application/json", forHTTPHeaderField: "Content-Type")
            req.httpBody = try? JSONSerialization.data(withJSONObject: body)
        }
        do {
            let (data, response) = try await URLSession.shared.data(for: req)
            let status = (response as? HTTPURLResponse)?.statusCode ?? 0
            let json = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any]
            return (status, json, data)
        } catch {
            return (0, nil, Data())
        }
    }

    private func refreshTokensIfPossible(_ current: BareAuthSession) async -> BareAuthSession? {
        guard !current.refreshToken.isEmpty else { return nil }
        let res = await httpJSON(
            method: "POST",
            path: "/api/auth/refresh",
            body: ["refresh_token": current.refreshToken]
        )
        guard (200..<300).contains(res.status),
              let obj = res.json,
              let nextAccess = obj["access_token"] as? String, !nextAccess.isEmpty else {
            return nil
        }
        let nextRefresh = (obj["refresh_token"] as? String).flatMap { $0.isEmpty ? nil : $0 } ?? current.refreshToken
        let expiresIn = (obj["expires_in"] as? NSNumber)?.int64Value ?? 3600
        let updated = BareAuthSession(
            origin: apiOrigin,
            accountId: (obj["account"] as? String) ?? current.accountId,
            email: current.email,
            label: current.label,
            workosUserId: current.workosUserId,
            accessToken: nextAccess,
            refreshToken: nextRefresh,
            expiresAtMs: Self.nowMs() + expiresIn * 1000
        )
        persistSession(updated)
        return updated
    }

    /// Verifies persisted tokens live against `/api/auth/account` (refreshing once if needed).
    /// Returns nil and clears stored tokens if unauthenticated, expired, or revoked.
    func verifyOrRefreshSession() async -> BareAuthSession? {
        guard var candidate = currentSession else { return nil }
        if candidate.expiresAtMs <= Self.nowMs() + 90_000 {
            if let refreshed = await refreshTokensIfPossible(candidate) {
                candidate = refreshed
            }
        }

        for attempt in 0..<2 {
            let res = await httpJSON(method: "GET", path: "/api/auth/account", bearerToken: candidate.accessToken)
            if (200..<300).contains(res.status),
               let obj = res.json,
               (obj["logged_in"] as? Bool) == true,
               let acct = obj["account"] as? String, !acct.isEmpty {
                let email = (obj["email"] as? String) ?? candidate.email
                let label = (obj["label"] as? String) ?? candidate.label
                let workosId = (obj["workos_user_id"] as? String) ?? candidate.workosUserId
                let verified = BareAuthSession(
                    origin: apiOrigin,
                    accountId: acct,
                    email: email,
                    label: label.isEmpty ? email : label,
                    workosUserId: workosId,
                    accessToken: candidate.accessToken,
                    refreshToken: candidate.refreshToken,
                    expiresAtMs: candidate.expiresAtMs
                )
                persistSession(verified)
                return verified
            }
            if attempt == 0, let refreshed = await refreshTokensIfPossible(candidate) {
                candidate = refreshed
                continue
            }
            break
        }

        clearSession()
        return nil
    }

    func startMagicAuth(email: String) async -> [String: Any] {
        let clean = email.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        guard !clean.isEmpty else {
            return ["ok": false, "message": "Enter a valid email address."]
        }
        let res = await httpJSON(method: "POST", path: "/api/auth/workos/magic/start", body: ["email": clean])
        guard (200..<300).contains(res.status), let obj = res.json, (obj["ok"] as? Bool) == true else {
            let msg = res.status == 0
                ? "Could not reach openagents.com. Check your connection and try again."
                : Self.extractErrorMessage(res.raw, fallback: "Could not send log-in code. Try again.")
            return ["ok": false, "message": msg]
        }
        lock.withLock {
            pendingMagicToken = (obj["pending"] as? String) ?? ""
            pendingMagicEmail = clean
        }
        return ["ok": true]
    }

    private func decodeSessionFromAuthResponse(_ obj: [String: Any], fallbackEmail: String) -> BareAuthSession? {
        guard let access = obj["access_token"] as? String, !access.isEmpty,
              let account = obj["account"] as? String, !account.isEmpty else {
            return nil
        }
        let refresh = (obj["refresh_token"] as? String) ?? ""
        let expiresIn = (obj["expires_in"] as? NSNumber)?.int64Value ?? 3600
        let userObj = obj["user"] as? [String: Any]
        let email = (userObj?["email"] as? String) ?? fallbackEmail
        let label = (userObj?["label"] as? String) ?? email
        let workosId = userObj?["id"] as? String
        return BareAuthSession(
            origin: apiOrigin,
            accountId: account,
            email: email,
            label: label.isEmpty ? email : label,
            workosUserId: workosId,
            accessToken: access,
            refreshToken: refresh,
            expiresAtMs: Self.nowMs() + expiresIn * 1000
        )
    }

    func verifyMagicAuth(email: String, code: String) async -> (ack: [String: Any], session: BareAuthSession?) {
        let (pending, savedEmail) = lock.withLock { (pendingMagicToken, pendingMagicEmail) }
        let cleanEmail = email.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        let resolvedEmail = cleanEmail.isEmpty ? savedEmail : cleanEmail
        let digits = code.filter(\.isNumber)
        guard !resolvedEmail.isEmpty, digits.count >= 4 else {
            return (["ok": false, "message": "Enter the 6-digit verification code from your email."], nil)
        }
        var body: [String: Any] = ["email": resolvedEmail, "code": digits]
        if !pending.isEmpty { body["pending"] = pending }
        let res = await httpJSON(method: "POST", path: "/api/auth/workos/magic/verify", body: body)
        guard (200..<300).contains(res.status),
              let obj = res.json,
              let sess = decodeSessionFromAuthResponse(obj, fallbackEmail: resolvedEmail) else {
            let msg = res.status == 0
                ? "Could not reach openagents.com. Check your connection and try again."
                : Self.extractErrorMessage(res.raw, fallback: "That code didn't work. Check it and try again.")
            return (["ok": false, "message": msg], nil)
        }
        lock.withLock {
            pendingMagicToken = ""
            pendingMagicEmail = ""
        }
        persistSession(sess)
        return ([
            "ok": true,
            "accountId": sess.accountId,
            "email": sess.email,
            "label": sess.label
        ], sess)
    }

    @MainActor
    func startOAuth(
        provider: String,
        emailHint: String?,
        anchorWindow: NSWindow
    ) async -> (ack: [String: Any], session: BareAuthSession?) {
        let cfgRes = await httpJSON(method: "GET", path: "/api/auth/workos/config")
        guard (200..<300).contains(cfgRes.status),
              let cfg = cfgRes.json,
              (cfg["enabled"] as? Bool) == true,
              let clientID = cfg["client_id"] as? String, !clientID.isEmpty else {
            return (["ok": false, "message": "WorkOS sign-in is not available right now."], nil)
        }

        var vBytes = Data(count: 32)
        var sBytes = Data(count: 32)
        let r1 = vBytes.withUnsafeMutableBytes { SecRandomCopyBytes(kSecRandomDefault, 32, $0.baseAddress!) }
        let r2 = sBytes.withUnsafeMutableBytes { SecRandomCopyBytes(kSecRandomDefault, 32, $0.baseAddress!) }
        guard r1 == errSecSuccess, r2 == errSecSuccess else {
            return (["ok": false, "message": "Could not start sign-in."], nil)
        }
        let verifier = Self.b64url(vBytes)
        let challenge = Self.b64url(Data(SHA256.hash(data: Data(verifier.utf8))))
        let state = Self.b64url(sBytes)

        guard var comps = URLComponents(string: Self.workosOrigin + "/user_management/authorize") else {
            return (["ok": false, "message": "Invalid WorkOS authorize URL."], nil)
        }
        var items: [URLQueryItem] = [
            URLQueryItem(name: "client_id", value: clientID),
            URLQueryItem(name: "redirect_uri", value: Self.redirectURI),
            URLQueryItem(name: "response_type", value: "code"),
            URLQueryItem(name: "code_challenge", value: challenge),
            URLQueryItem(name: "code_challenge_method", value: "S256"),
            URLQueryItem(name: "state", value: state),
            URLQueryItem(name: "provider", value: provider)
        ]
        if let hint = emailHint?.trimmingCharacters(in: .whitespacesAndNewlines), !hint.isEmpty {
            items.append(URLQueryItem(name: "login_hint", value: hint))
        }
        comps.queryItems = items
        guard let authorizeURL = comps.url else {
            return (["ok": false, "message": "Could not construct WorkOS sign-in URL."], nil)
        }

        let callbackResult: Result<URL, Error> = await withCheckedContinuation { cont in
            let ctx = BareWebAuthPresentationContext(window: anchorWindow)
            self.activePresentationCtx = ctx
            let authSession = ASWebAuthenticationSession(
                url: authorizeURL,
                callbackURLScheme: "openagents"
            ) { [weak self] callbackURL, error in
                self?.activeOAuthSession = nil
                self?.activePresentationCtx = nil
                if let callbackURL {
                    cont.resume(returning: .success(callbackURL))
                } else {
                    cont.resume(returning: .failure(error ?? NSError(domain: "OpenAgents", code: -1)))
                }
            }
            authSession.presentationContextProvider = ctx
            authSession.prefersEphemeralWebBrowserSession = false
            self.activeOAuthSession = authSession
            if !authSession.start() {
                self.activeOAuthSession = nil
                self.activePresentationCtx = nil
                cont.resume(returning: .failure(NSError(domain: "OpenAgents", code: -2)))
            }
        }

        let callbackURL: URL
        switch callbackResult {
        case .success(let u):
            callbackURL = u
        case .failure(let err):
            let nsErr = err as NSError
            if nsErr.domain == ASWebAuthenticationSessionErrorDomain &&
                nsErr.code == ASWebAuthenticationSessionError.canceledLogin.rawValue {
                return (["ok": false, "cancelled": true], nil)
            }
            return (["ok": false, "message": "Sign-in was cancelled or did not finish."], nil)
        }

        guard let qItems = URLComponents(url: callbackURL, resolvingAgainstBaseURL: false)?.queryItems else {
            return (["ok": false, "message": "Sign-in did not return an authorization code."], nil)
        }
        let qMap = Dictionary(qItems.compactMap { i in i.value.map { (i.name, $0) } }, uniquingKeysWith: { a, _ in a })
        if let errStr = qMap["error"], !errStr.isEmpty {
            return (["ok": false, "message": qMap["error_description"] ?? "Sign-in was denied."], nil)
        }
        guard let gotState = qMap["state"], Self.constantTimeEqual(gotState, state) else {
            return (["ok": false, "message": "Sign-in state did not match. Try again."], nil)
        }
        guard let code = qMap["code"], !code.isEmpty else {
            return (["ok": false, "message": "Sign-in did not return an authorization code."], nil)
        }

        let exRes = await httpJSON(
            method: "POST",
            path: "/api/auth/workos/exchange",
            body: [
                "client": "app",
                "code": code,
                "code_verifier": verifier,
                "redirect_uri": Self.redirectURI
            ]
        )
        guard (200..<300).contains(exRes.status),
              let obj = exRes.json,
              let sess = decodeSessionFromAuthResponse(obj, fallbackEmail: emailHint ?? "") else {
            let msg = exRes.status == 0
                ? "Could not reach openagents.com. Try again."
                : Self.extractErrorMessage(exRes.raw, fallback: "Log-in did not finish. Try again.")
            return (["ok": false, "message": msg], nil)
        }
        persistSession(sess)
        return ([
            "ok": true,
            "accountId": sess.accountId,
            "email": sess.email,
            "label": sess.label
        ], sess)
    }

    func getSyncToken(forceRefresh: Bool) async -> [String: Any] {
        let cached = lock.withLock { cachedSyncGrant }
        if !forceRefresh, let cached, cached.expiresAtMs > Self.nowMs() + 60_000 {
            return [
                "ok": true,
                "token": cached.token,
                "expiresAtMs": cached.expiresAtMs,
                "accountId": cached.accountId,
                "convexUrl": cached.convexUrl
            ]
        }

        guard var sess = currentSession else {
            return ["ok": false, "message": "Not signed in."]
        }
        if sess.expiresAtMs <= Self.nowMs() + 90_000 {
            if let refreshed = await refreshTokensIfPossible(sess) {
                sess = refreshed
            }
        }

        for attempt in 0..<2 {
            let res = await httpJSON(method: "POST", path: "/api/auth/sync-token", bearerToken: sess.accessToken)
            if (200..<300).contains(res.status),
               let obj = res.json,
               let tok = obj["token"] as? String, !tok.isEmpty,
               let exp = (obj["expiresAtMs"] as? NSNumber)?.int64Value,
               let acct = obj["accountId"] as? String, !acct.isEmpty {
                let convexUrl = (obj["convexUrl"] as? String).flatMap { $0.isEmpty ? nil : $0 } ?? Self.defaultConvexUrl
                let grant = BareSyncGrant(token: tok, expiresAtMs: exp, accountId: acct, convexUrl: convexUrl)
                lock.withLock { cachedSyncGrant = grant }
                return [
                    "ok": true,
                    "token": grant.token,
                    "expiresAtMs": grant.expiresAtMs,
                    "accountId": grant.accountId,
                    "convexUrl": grant.convexUrl
                ]
            }
            if attempt == 0 && (res.status == 401 || res.status == 403),
               let refreshed = await refreshTokensIfPossible(sess) {
                sess = refreshed
                continue
            }
            break
        }
        return ["ok": false, "message": "Could not mint Convex sync token."]
    }

    func logout() async {
        if let token = currentSession?.accessToken, !token.isEmpty {
            _ = await httpJSON(method: "POST", path: "/api/auth/logout", bearerToken: token)
        }
        clearSession()
    }
}

/// Thin child-process bridge to the bundled compiled Coax `oa-worker` binary running
/// `google/gemini-4-neon` with full permissions inside the selected working directory and MCP disabled.
/// Strictly refuses to spawn or process any inference without a verified OpenAgents account token.
private final class NeonWorkerSession {
    private let queue = DispatchQueue(label: "openagents.bare.neon-worker", qos: .userInitiated)
    private let workerPath: String
    private let authOrigin: String
    private var cwd: String
    private var accessToken: String?
    private var sessionID: String
    private let onEvent: ([String: Any]) -> Void

    private var process: Process?
    private var stdinHandle: FileHandle?
    private var stdoutBuf = Data()
    private var stderrTail = ""
    private var isReady = false
    private var turnActive = false
    private var pendingLines: [String] = []
    private var shuttingDown = false
    private var restarting = false

    init(workerPath: String, authOrigin: String, cwd: String, onEvent: @escaping ([String: Any]) -> Void) {
        self.workerPath = workerPath
        self.authOrigin = authOrigin
        self.cwd = cwd
        self.sessionID = "bare-\(UUID().uuidString.lowercased().prefix(12))"
        self.onEvent = onEvent
    }

    func currentCwd() -> String {
        queue.sync { cwd }
    }

    func isTurnActive() -> Bool {
        queue.sync { turnActive }
    }

    func setAuthenticatedToken(_ token: String?) {
        queue.async { [weak self] in
            guard let self else { return }
            let clean = token?.trimmingCharacters(in: .whitespacesAndNewlines)
            let normalized = (clean?.isEmpty == false) ? clean : nil
            if self.accessToken == normalized {
                if normalized != nil { _ = self.ensureStartedLocked() }
                return
            }
            self.restarting = true
            self.stopProcessLocked()
            self.accessToken = normalized
            self.sessionID = "bare-\(UUID().uuidString.lowercased().prefix(12))"
            self.restarting = false
            if normalized != nil {
                _ = self.ensureStartedLocked()
            }
        }
    }

    @discardableResult
    func setCwd(_ nextCwd: String) -> Bool {
        queue.sync {
            if turnActive {
                return false
            }
            if nextCwd == cwd {
                return true
            }
            restarting = true
            stopProcessLocked()
            cwd = nextCwd
            sessionID = "bare-\(UUID().uuidString.lowercased().prefix(12))"
            restarting = false
            if accessToken != nil {
                _ = ensureStartedLocked()
            }
            return true
        }
    }

    func setConversation(_ rawId: String) {
        let trimmed = rawId.trimmingCharacters(in: .whitespacesAndNewlines)
        queue.sync {
            if turnActive {
                return
            }
            let nextSession = trimmed.isEmpty
                ? "bare-\(UUID().uuidString.lowercased().prefix(12))"
                : String(trimmed.prefix(60))
            if !trimmed.isEmpty && nextSession == sessionID {
                return
            }
            restarting = true
            stopProcessLocked()
            sessionID = nextSession
            restarting = false
            if accessToken != nil {
                _ = ensureStartedLocked()
            }
        }
    }

    func sendPrompt(_ prompt: String, attachments: [[String: String]] = []) {
        queue.async { [weak self] in
            guard let self else { return }
            guard self.accessToken != nil else {
                self.emit([
                    "kind": "ended",
                    "ending": "auth_required",
                    "text": "Sign in to OpenAgents to send messages."
                ])
                return
            }
            guard self.ensureStartedLocked() else {
                self.emit([
                    "kind": "ended",
                    "ending": "error",
                    "text": "Failed to launch oa-worker at \(self.workerPath)"
                ])
                return
            }
            var payload: [String: Any] = [
                "task": prompt,
                "session": self.sessionID,
                "cwd": self.cwd,
                "model": "google/gemini-4-neon"
            ]
            if !attachments.isEmpty {
                payload["attachments"] = attachments
            }
            guard let data = try? JSONSerialization.data(withJSONObject: payload),
                  let json = String(data: data, encoding: .utf8) else {
                return
            }
            self.turnActive = true
            let line = json + "\n"
            if self.isReady {
                self.writeRawLocked(line)
            } else {
                self.pendingLines.append(line)
            }
        }
    }

    func interrupt() {
        queue.async { [weak self] in
            guard let self else { return }
            self.writeRawLocked("{\"interrupt\":true}\n")
        }
    }

    func shutdown() {
        queue.sync {
            shuttingDown = true
            stopProcessLocked()
            accessToken = nil
            turnActive = false
        }
    }

    private func stopProcessLocked() {
        writeRawLocked("{\"stop\":true}\n")
        try? stdinHandle?.close()
        stdinHandle = nil
        if let proc = process, proc.isRunning {
            proc.terminate()
        }
        process = nil
        stdoutBuf.removeAll(keepingCapacity: true)
        stderrTail = ""
        isReady = false
        pendingLines.removeAll()
    }

    @discardableResult
    private func ensureStartedLocked() -> Bool {
        guard let token = accessToken, !token.isEmpty else {
            return false
        }
        if let proc = process, proc.isRunning {
            return true
        }
        guard FileManager.default.isExecutableFile(atPath: workerPath) else {
            return false
        }

        let proc = Process()
        proc.executableURL = URL(fileURLWithPath: workerPath)
        proc.currentDirectoryURL = URL(fileURLWithPath: cwd)
        proc.environment = Self.workerEnvironment(accessToken: token, authOrigin: authOrigin)

        let inPipe = Pipe()
        let outPipe = Pipe()
        let errPipe = Pipe()
        proc.standardInput = inPipe
        proc.standardOutput = outPipe
        proc.standardError = errPipe

        stdoutBuf.removeAll(keepingCapacity: true)
        stderrTail = ""
        isReady = false

        outPipe.fileHandleForReading.readabilityHandler = { [weak self] handle in
            let chunk = handle.availableData
            guard let self else { return }
            if chunk.isEmpty {
                handle.readabilityHandler = nil
                return
            }
            self.queue.async {
                self.consumeStdoutLocked(chunk)
            }
        }

        errPipe.fileHandleForReading.readabilityHandler = { [weak self] handle in
            let chunk = handle.availableData
            guard let self else { return }
            if chunk.isEmpty {
                handle.readabilityHandler = nil
                return
            }
            if let str = String(data: chunk, encoding: .utf8) {
                self.queue.async {
                    self.stderrTail = String((self.stderrTail + str).suffix(4096))
                }
            }
        }

        proc.terminationHandler = { [weak self] terminated in
            guard let self else { return }
            outPipe.fileHandleForReading.readabilityHandler = nil
            errPipe.fileHandleForReading.readabilityHandler = nil
            self.queue.async {
                guard self.process === terminated else { return }
                let wasActive = self.turnActive
                let wasShuttingDown = self.shuttingDown || self.restarting
                let detail = self.stderrTail.trimmingCharacters(in: .whitespacesAndNewlines)
                self.process = nil
                self.stdinHandle = nil
                self.isReady = false
                self.turnActive = false
                self.pendingLines.removeAll()
                if wasActive && !wasShuttingDown {
                    let msg = detail.isEmpty
                        ? "oa-worker exited (status \(terminated.terminationStatus))"
                        : detail
                    self.emit([
                        "kind": "ended",
                        "ending": "error",
                        "text": msg
                    ])
                }
            }
        }

        do {
            try proc.run()
            self.process = proc
            self.stdinHandle = inPipe.fileHandleForWriting
            return true
        } catch {
            return false
        }
    }

    private func consumeStdoutLocked(_ chunk: Data) {
        stdoutBuf.append(chunk)
        let newline: UInt8 = 0x0A
        while let idx = stdoutBuf.firstIndex(of: newline) {
            let lineData = stdoutBuf[stdoutBuf.startIndex..<idx]
            stdoutBuf.removeSubrange(stdoutBuf.startIndex...idx)
            guard !lineData.isEmpty,
                  let obj = try? JSONSerialization.jsonObject(with: lineData) as? [String: Any],
                  let kind = obj["kind"] as? String else {
                continue
            }
            handleWorkerEventLocked(kind: kind, obj: obj)
        }
    }

    private func handleWorkerEventLocked(kind: String, obj: [String: Any]) {
        switch kind {
        case "ready":
            isReady = true
            if !pendingLines.isEmpty {
                let queued = pendingLines
                pendingLines.removeAll()
                for line in queued {
                    writeRawLocked(line)
                }
            }
        case "permit":
            if let ticket = obj["ticket"] as? NSNumber {
                let answer: [String: Any] = [
                    "answer": true,
                    "ticket": ticket.intValue,
                    "option": "allow_session"
                ]
                if let data = try? JSONSerialization.data(withJSONObject: answer),
                   let json = String(data: data, encoding: .utf8) {
                    writeRawLocked(json + "\n")
                }
            }
        case "thought", "ask", "command", "view", "reply", "phase":
            emit(obj)
        case "ended":
            turnActive = false
            emit(obj)
        default:
            break
        }
    }

    private func writeRawLocked(_ line: String) {
        guard let handle = stdinHandle, let data = line.data(using: .utf8) else { return }
        try? handle.write(contentsOf: data)
    }

    private func emit(_ event: [String: Any]) {
        DispatchQueue.main.async { [onEvent] in
            onEvent(event)
        }
    }

    private static func workerEnvironment(accessToken: String, authOrigin: String) -> [String: String] {
        var env = ProcessInfo.processInfo.environment
        let home = FileManager.default.homeDirectoryForCurrentUser.path
        let extraPaths = [
            "/opt/homebrew/bin",
            "/usr/local/bin",
            "\(home)/.nix-profile/bin",
            "\(home)/google-cloud-sdk/bin",
            "\(home)/.local/bin",
            "/usr/bin",
            "/bin",
            "/usr/sbin",
            "/sbin"
        ]
        var merged = (env["PATH"] ?? "").split(separator: ":").map(String.init)
        for p in extraPaths where !merged.contains(p) {
            merged.append(p)
        }
        env["PATH"] = merged.joined(separator: ":")
        env["SSH_CONNECTION"] = "1"
        env["OA_AGENT_MODEL"] = "google/gemini-4-neon"
        env["OA_AGENT_BARE_MODE"] = "1"
        env["OA_AGENT_REQUIRE_AUTH"] = "1"
        env["OA_ACCOUNT_ACCESS_TOKEN"] = accessToken
        env["OA_CLOUD_ORIGIN"] = authOrigin
        env["OA_AGENT_ALLOWED_TOOLS"] = "Read,Edit,Write,Bash,Glob,Grep"
        env["OA_AGENT_SUBAGENTS"] = "0"
        env["OA_AGENT_PERMISSION_MODE"] = "bypass"
        env["OA_AGENT_BYPASS_PERMISSIONS"] = "1"
        env["OA_AGENT_CONFINE_CWD"] = "1"
        env["OA_AGENT_SANDBOX_MODE"] = "enforced"
        env["OA_AGENT_GIT_GUARD"] = "0"
        env["OA_AGENT_HOOKS_MODE"] = "off"
        env["OA_AGENT_AUTO_MEMORY"] = "0"
        env["OA_MCP_ALLOWLIST_EMPTY"] = "1"
        env["OA_MCP_SERVERS_JSON"] = "[]"
        env.removeValue(forKey: "OA_DESKTOP_AUTH_FILE")
        return env
    }
}

private struct BareBuildInfo {
    let channel: String
    let version: String
    let build: Int64
    let commit: String
    let shortCommit: String
    let arch: String
    let repoPath: String

    static func load() -> BareBuildInfo {
        #if arch(arm64)
        let defaultArch = "arm64"
        #else
        let defaultArch = "x64"
        #endif

        if let resURL = Bundle.main.resourceURL {
            let infoURL = resURL.appendingPathComponent("build-info.json")
            if let data = try? Data(contentsOf: infoURL),
               let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any] {
                let rawChannel = (obj["channel"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines).lowercased() ?? "dev"
                let channel = rawChannel == "production" ? "production" : "dev"
                let version = (obj["version"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines) ?? "1.0.0"
                let build = (obj["build"] as? NSNumber)?.int64Value ?? 1
                let commit = (obj["commit"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines).lowercased() ?? ""
                let shortCommit = (obj["shortCommit"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
                    ?? String(commit.prefix(10))
                let arch = (obj["arch"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines) ?? defaultArch
                let repoPath = (obj["repoPath"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
                return BareBuildInfo(
                    channel: channel,
                    version: version.isEmpty ? "1.0.0" : version,
                    build: max(1, build),
                    commit: commit,
                    shortCommit: shortCommit,
                    arch: arch.isEmpty ? defaultArch : arch,
                    repoPath: repoPath
                )
            }
        }

        let plist = Bundle.main.infoDictionary ?? [:]
        let rawChannel = (plist["OAChannel"] as? String)?.lowercased() ?? "dev"
        let channel = rawChannel == "production" ? "production" : "dev"
        let version = (plist["CFBundleShortVersionString"] as? String) ?? "1.0.0"
        let build = (plist["OABuild"] as? NSNumber)?.int64Value
            ?? Int64((plist["CFBundleVersion"] as? String) ?? "1")
            ?? 1
        let commit = ((plist["OACommit"] as? String) ?? "").lowercased()
        let repoPath = (plist["OARepoRoot"] as? String) ?? ""
        return BareBuildInfo(
            channel: channel,
            version: version,
            build: max(1, build),
            commit: commit,
            shortCommit: String(commit.prefix(10)),
            arch: defaultArch,
            repoPath: repoPath
        )
    }
}

private enum BareUpdaterError: LocalizedError {
    case failed(String)
    var errorDescription: String? {
        switch self {
        case .failed(let message): return message
        }
    }
}

private final class BareUpdater {
    let buildInfo: BareBuildInfo
    private let apiOrigin: String
    private let onStateChange: ([String: Any]) -> Void
    private let onAutoApply: () -> Void

    private var status: String = "idle"
    private var latestVersion: String = ""
    private var latestBuild: Int64 = 0
    private var latestCommit: String = ""
    private var summary: String = ""
    private var artifactUrl: String = ""
    private var artifactSha256: String = ""
    private var artifactFormat: String = "none"
    private var canAutoApply: Bool = false
    private var autoApplyMode: String = "none"
    private var detail: String = ""
    private var pollIntervalSec: TimeInterval
    private var checkInFlight = false
    private var applyInFlight = false
    private var deferredUntilTurnEnd = false
    private var lastCheckAt: Date?
    private var timer: Timer?

    init(
        apiOrigin: String,
        onStateChange: @escaping ([String: Any]) -> Void,
        onAutoApply: @escaping () -> Void
    ) {
        self.buildInfo = BareBuildInfo.load()
        if let override = ProcessInfo.processInfo.environment["OA_UPDATE_ORIGIN"]?
            .trimmingCharacters(in: .whitespacesAndNewlines),
           !override.isEmpty,
           (override.hasPrefix("https://") || override.hasPrefix("http://127.0.0.1:") || override.hasPrefix("http://localhost:")) {
            self.apiOrigin = override.hasSuffix("/") ? String(override.dropLast()) : override
        } else {
            self.apiOrigin = apiOrigin
        }
        self.onStateChange = onStateChange
        self.onAutoApply = onAutoApply
        self.pollIntervalSec = self.buildInfo.channel == "production" ? 300 : 60
        self.latestVersion = self.buildInfo.version
        self.latestBuild = self.buildInfo.build
        self.latestCommit = self.buildInfo.shortCommit
    }

    func start() {
        pushCurrentState()
        let initialDelaySec: TimeInterval = {
            if let raw = ProcessInfo.processInfo.environment["OA_UPDATE_INITIAL_DELAY_MS"],
               let ms = Double(raw), ms >= 0 {
                return ms / 1000.0
            }
            return 2.0
        }()
        DispatchQueue.main.asyncAfter(deadline: .now() + initialDelaySec) { [weak self] in
            self?.checkNow(force: true)
        }
        scheduleTimer()
    }

    func stop() {
        timer?.invalidate()
        timer = nil
    }

    func checkIfStale() {
        guard !applyInFlight else { return }
        if let last = lastCheckAt, Date().timeIntervalSince(last) < 30 {
            return
        }
        checkNow(force: false)
    }

    func pushCurrentState() {
        onStateChange(makePayload())
    }

    func makePayload() -> [String: Any] {
        [
            "kind": "update",
            "status": status,
            "channel": buildInfo.channel,
            "currentVersion": buildInfo.version,
            "currentBuild": buildInfo.build,
            "currentCommit": buildInfo.shortCommit,
            "latestVersion": latestVersion,
            "latestBuild": latestBuild,
            "latestCommit": latestCommit,
            "summary": summary,
            "canAutoApply": canAutoApply,
            "autoApplyMode": autoApplyMode,
            "detail": detail
        ]
    }

    func checkNow(force: Bool) {
        guard !checkInFlight, !applyInFlight else { return }
        if !force, let last = lastCheckAt, Date().timeIntervalSince(last) < 15 {
            return
        }
        checkInFlight = true
        lastCheckAt = Date()
        if status == "idle" {
            status = "checking"
            pushCurrentState()
        }

        let origin = self.apiOrigin
        let info = self.buildInfo
        Task { @MainActor [weak self] in
            let urlStr = "\(origin)/api/updates/manifest?app=desktop-bare&channel=\(info.channel)&platform=macos&arch=\(info.arch)"
            guard let url = URL(string: urlStr) else {
                guard let self else { return }
                self.checkInFlight = false
                self.status = "error"
                self.detail = "Invalid update manifest URL"
                self.pushCurrentState()
                return
            }

            var req = URLRequest(url: url, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 12)
            req.httpMethod = "GET"
            req.setValue("application/json", forHTTPHeaderField: "Accept")
            req.setValue("OpenAgents-Desktop/\(info.version) (macos;\(info.arch);\(info.channel))", forHTTPHeaderField: "User-Agent")

            do {
                let (data, resp) = try await URLSession.shared.data(for: req)
                guard let http = resp as? HTTPURLResponse, (200..<300).contains(http.statusCode),
                      let json = try JSONSerialization.jsonObject(with: data) as? [String: Any],
                      let schema = json["schema"] as? String,
                      Self.isUpdateManifestSchemaWithCoax(schema),
                      let latest = json["latest"] as? [String: Any] else {
                    guard let self else { return }
                    self.checkInFlight = false
                    if self.status == "checking" {
                        self.status = "idle"
                        self.pushCurrentState()
                    }
                    return
                }

                let rVersion = (latest["version"] as? String) ?? info.version
                let rBuild = (latest["build"] as? NSNumber)?.int64Value ?? 0
                let rCommit = ((latest["commit"] as? String) ?? "").lowercased()
                let rShort = ((latest["shortCommit"] as? String) ?? String(rCommit.prefix(10))).lowercased()
                let rSummary = (latest["summary"] as? String) ?? ""
                let poll = (json["pollIntervalSec"] as? NSNumber)?.doubleValue ?? (info.channel == "production" ? 300 : 60)

                let art = json["artifact"] as? [String: Any]
                let aUrl = (art?["url"] as? String) ?? ""
                let aSha = ((art?["sha256"] as? String) ?? "").lowercased()
                let aFmt = (art?["format"] as? String) ?? "none"

                let decision = Self.checkUpdateWithCoax(
                    channel: info.channel,
                    currentVersion: info.version,
                    currentBuild: info.build,
                    currentCommit: info.commit,
                    remoteVersion: rVersion,
                    remoteBuild: rBuild,
                    remoteCommit: rCommit
                )

                guard let self else { return }
                self.checkInFlight = false
                let clampedPoll = min(3600, max(15, poll))
                if abs(clampedPoll - self.pollIntervalSec) > 1 {
                    self.pollIntervalSec = clampedPoll
                    self.scheduleTimer()
                }
                self.latestVersion = rVersion
                self.latestBuild = rBuild
                self.latestCommit = rShort
                self.summary = rSummary
                self.artifactUrl = aUrl
                self.artifactSha256 = aSha
                self.artifactFormat = aFmt

                if decision == 1 {
                    let (canApply, mode) = self.computeApplyCapability(url: aUrl, sha256: aSha, format: aFmt)
                    self.canAutoApply = canApply
                    self.autoApplyMode = mode
                    if !self.applyInFlight {
                        self.status = self.deferredUntilTurnEnd ? "ready" : "available"
                        if !self.deferredUntilTurnEnd {
                            self.detail = ""
                        }
                    }
                    self.pushCurrentState()
                    if ProcessInfo.processInfo.environment["OA_AUTO_APPLY_UPDATE"] == "1",
                       self.canAutoApply, !self.applyInFlight, !self.deferredUntilTurnEnd {
                        self.onAutoApply()
                    }
                } else if decision == 0 {
                    self.canAutoApply = false
                    self.autoApplyMode = "none"
                    self.deferredUntilTurnEnd = false
                    self.status = "up_to_date"
                    self.detail = ""
                    self.pushCurrentState()
                } else {
                    self.canAutoApply = false
                    self.autoApplyMode = "none"
                    self.status = "error"
                    self.detail = "Manifest validation failed"
                    self.pushCurrentState()
                }
            } catch {
                guard let self else { return }
                self.checkInFlight = false
                if self.status == "checking" {
                    self.status = "idle"
                    self.pushCurrentState()
                }
            }
        }
    }

    func applyUpdate(isTurnActive: Bool, onReadyToTerminate: @escaping () -> Void) {
        guard !applyInFlight else { return }
        guard status == "available" || status == "ready" || status == "error" else { return }
        let (canApply, mode) = computeApplyCapability(url: artifactUrl, sha256: artifactSha256, format: artifactFormat)
        self.canAutoApply = canApply
        self.autoApplyMode = mode
        guard canApply else {
            status = "error"
            detail = "Automatic update is not available for this installation"
            pushCurrentState()
            return
        }
        if isTurnActive {
            deferredUntilTurnEnd = true
            status = "ready"
            detail = "Will update once current turn finishes"
            pushCurrentState()
            return
        }

        deferredUntilTurnEnd = false
        applyInFlight = true
        status = "updating"
        detail = mode == "rebuild" ? "Building latest main..." : "Downloading update..."
        pushCurrentState()

        let info = self.buildInfo
        let appBundleURL = Bundle.main.bundleURL
        let urlStr = self.artifactUrl
        let expectedSha = self.artifactSha256
        let format = self.artifactFormat

        Task.detached(priority: .userInitiated) {
            do {
                if mode == "rebuild" {
                    try Self.runLocalDevRebuild(info: info, appBundleURL: appBundleURL)
                } else {
                    try await Self.runArtifactDownloadAndSwap(
                        urlString: urlStr,
                        expectedSha256: expectedSha,
                        format: format,
                        appBundleURL: appBundleURL
                    )
                }
                await MainActor.run { [weak self] in
                    guard let self else { return }
                    self.status = "ready"
                    self.detail = "Restarting OpenAgents..."
                    self.pushCurrentState()
                    Self.spawnDetachedRelauncher(appPath: appBundleURL.path)
                    onReadyToTerminate()
                }
            } catch {
                await MainActor.run { [weak self] in
                    guard let self else { return }
                    self.applyInFlight = false
                    self.status = "error"
                    self.detail = error.localizedDescription
                    self.pushCurrentState()
                }
            }
        }
    }

    func handleTurnEnded(isTurnActive: Bool, onReadyToTerminate: @escaping () -> Void) {
        if deferredUntilTurnEnd && !isTurnActive && !applyInFlight {
            applyUpdate(isTurnActive: false, onReadyToTerminate: onReadyToTerminate)
        }
    }

    private func scheduleTimer() {
        timer?.invalidate()
        let interval = pollIntervalSec
        timer = Timer.scheduledTimer(withTimeInterval: interval, repeats: true) { [weak self] _ in
            Task { @MainActor [weak self] in
                self?.checkNow(force: false)
            }
        }
    }

    private func computeApplyCapability(url: String, sha256: String, format: String) -> (Bool, String) {
        if buildInfo.channel == "dev" && Self.isValidGitRepo(buildInfo.repoPath) {
            return (true, "rebuild")
        }
        if url.hasPrefix("https://") && Self.isSha256Hex(sha256) && (format == "zip" || format == "tar.gz") {
            return (true, "download")
        }
        return (false, "none")
    }

    private static func isValidGitRepo(_ path: String) -> Bool {
        guard !path.isEmpty else { return false }
        let gitPath = (path as NSString).appendingPathComponent(".git")
        return FileManager.default.fileExists(atPath: gitPath)
    }

    private static func isSha256Hex(_ s: String) -> Bool {
        guard s.count == 64 else { return false }
        for scalar in s.unicodeScalars {
            let v = scalar.value
            let ok = (v >= 48 && v <= 57) || (v >= 97 && v <= 102)
            if !ok { return false }
        }
        return true
    }

    private static func runLocalDevRebuild(info: BareBuildInfo, appBundleURL: URL) throws {
        let repoPath = info.repoPath
        let appParent = appBundleURL.deletingLastPathComponent().path
        let home = FileManager.default.homeDirectoryForCurrentUser.path
        let extraPaths = [
            "/opt/homebrew/bin",
            "/usr/local/bin",
            "\(home)/.nix-profile/bin",
            "\(home)/.local/bin",
            "/usr/bin",
            "/bin",
            "/usr/sbin",
            "/sbin"
        ]
        var env = ProcessInfo.processInfo.environment
        var merged = (env["PATH"] ?? "").split(separator: ":").map(String.init)
        for p in extraPaths where !merged.contains(p) {
            merged.append(p)
        }
        env["PATH"] = merged.joined(separator: ":")
        env["OA_UPDATE_REPO"] = repoPath
        env["OA_UPDATE_APP_PARENT"] = appParent
        env["OA_UPDATE_CUR_COMMIT"] = info.commit

        let script = """
        set -euo pipefail
        git -C "$OA_UPDATE_REPO" fetch origin main
        wt="$(mktemp -d /tmp/oa-updater-XXXXXX)"
        cleanup() {
          git -C "$OA_UPDATE_REPO" worktree remove --force "$wt" >/dev/null 2>&1 || rm -rf "$wt"
        }
        trap cleanup EXIT
        git -C "$OA_UPDATE_REPO" worktree add --detach "$wt" origin/main >/dev/null
        if [ -d "$OA_UPDATE_REPO/web/node_modules" ] && cmp -s "$OA_UPDATE_REPO/web/pnpm-lock.yaml" "$wt/web/pnpm-lock.yaml"; then
          ln -s "$OA_UPDATE_REPO/web/node_modules" "$wt/web/node_modules"
          export npm_config_verify_deps_before_run=false
        else
          pnpm --dir "$wt/web" install --frozen-lockfile
        fi
        if [ -x "$OA_UPDATE_REPO/coax/bin/coax" ] && git -C "$OA_UPDATE_REPO" diff --quiet "$OA_UPDATE_CUR_COMMIT" origin/main -- coax/src coax/lib/compiler 2>/dev/null; then
          export COAX="$OA_UPDATE_REPO/coax/bin/coax"
        fi
        OA_DESKTOP_BUILD="$OA_UPDATE_APP_PARENT" OA_BUILD_CHANNEL=dev "$wt/apps/desktop/macos/build.sh"
        """

        let proc = Process()
        proc.executableURL = URL(fileURLWithPath: "/bin/bash")
        proc.arguments = ["-c", script]
        proc.environment = env
        let errPipe = Pipe()
        proc.standardOutput = FileHandle.nullDevice
        proc.standardError = errPipe
        try proc.run()
        let errData = errPipe.fileHandleForReading.readDataToEndOfFile()
        proc.waitUntilExit()
        if proc.terminationStatus != 0 {
            let msg = String(data: errData, encoding: .utf8)?
                .trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
            let tail = msg.split(separator: "\n").suffix(2).joined(separator: " ")
            throw BareUpdaterError.failed(tail.isEmpty ? "Rebuild failed (exit \(proc.terminationStatus))" : tail)
        }
    }

    private static func runArtifactDownloadAndSwap(
        urlString: String,
        expectedSha256: String,
        format: String,
        appBundleURL: URL
    ) async throws {
        guard let url = URL(string: urlString), url.scheme == "https" else {
            throw BareUpdaterError.failed("Refusing non-HTTPS update URL")
        }
        let (tmpFile, resp) = try await URLSession.shared.download(from: url)
        guard let http = resp as? HTTPURLResponse, (200..<300).contains(http.statusCode) else {
            throw BareUpdaterError.failed("Download failed")
        }
        let archiveData = try Data(contentsOf: tmpFile)
        let digest = SHA256.hash(data: archiveData).map { String(format: "%02x", $0) }.joined()
        guard digest == expectedSha256 else {
            try? FileManager.default.removeItem(at: tmpFile)
            throw BareUpdaterError.failed("Update checksum verification failed")
        }

        let fm = FileManager.default
        let stageDir = fm.temporaryDirectory.appendingPathComponent("oa-update-\(UUID().uuidString)", isDirectory: true)
        try fm.createDirectory(at: stageDir, withIntermediateDirectories: true)
        defer {
            try? fm.removeItem(at: tmpFile)
            try? fm.removeItem(at: stageDir)
        }

        let extractProc = Process()
        if format == "tar.gz" {
            extractProc.executableURL = URL(fileURLWithPath: "/usr/bin/tar")
            extractProc.arguments = ["-xzf", tmpFile.path, "-C", stageDir.path]
        } else {
            extractProc.executableURL = URL(fileURLWithPath: "/usr/bin/ditto")
            extractProc.arguments = ["-xk", tmpFile.path, stageDir.path]
        }
        try extractProc.run()
        extractProc.waitUntilExit()
        guard extractProc.terminationStatus == 0 else {
            throw BareUpdaterError.failed("Failed to extract update archive")
        }

        let directApp = stageDir.appendingPathComponent("OpenAgents.app")
        let candidateApp: URL? = {
            if fm.fileExists(atPath: directApp.path) { return directApp }
            if let items = try? fm.contentsOfDirectory(at: stageDir, includingPropertiesForKeys: nil) {
                return items.first { $0.pathExtension == "app" }
            }
            return nil
        }()
        guard let newApp = candidateApp else {
            throw BareUpdaterError.failed("Update archive missing OpenAgents.app")
        }

        let xattrProc = Process()
        xattrProc.executableURL = URL(fileURLWithPath: "/usr/bin/xattr")
        xattrProc.arguments = ["-dr", "com.apple.quarantine", newApp.path]
        try? xattrProc.run()
        xattrProc.waitUntilExit()

        let parent = appBundleURL.deletingLastPathComponent()
        let backupURL = parent.appendingPathComponent("OpenAgents.app.old")
        try? fm.removeItem(at: backupURL)
        if fm.fileExists(atPath: appBundleURL.path) {
            try fm.moveItem(at: appBundleURL, to: backupURL)
        }
        do {
            try fm.moveItem(at: newApp, to: appBundleURL)
            try? fm.removeItem(at: backupURL)
        } catch {
            if fm.fileExists(atPath: backupURL.path) {
                try? fm.moveItem(at: backupURL, to: appBundleURL)
            }
            throw error
        }
    }

    private static func spawnDetachedRelauncher(appPath: String) {
        let pid = ProcessInfo.processInfo.processIdentifier
        let proc = Process()
        proc.executableURL = URL(fileURLWithPath: "/bin/bash")
        proc.arguments = [
            "-c",
            "nohup /bin/bash -c 'pid=\"$1\"; app=\"$2\"; for _ in $(seq 1 50); do kill -0 \"$pid\" 2>/dev/null || break; sleep 0.1; done; open -n \"$app\"' _ \"$1\" \"$2\" >/dev/null 2>&1 </dev/null &",
            "_",
            "\(pid)",
            appPath
        ]
        proc.standardInput = FileHandle.nullDevice
        proc.standardOutput = FileHandle.nullDevice
        proc.standardError = FileHandle.nullDevice
        try? proc.run()
    }

    private static func withCoaxString<R>(_ s: String, _ body: (coax_string) -> R) -> R {
        let bytes = Array(s.utf8)
        return bytes.withUnsafeBufferPointer { ptr in
            let raw = ptr.baseAddress.map { UnsafePointer<CChar>(OpaquePointer($0)) }
            return body(coax_string(data: raw, count: Int64(ptr.count)))
        }
    }

    private static func isUpdateManifestSchemaWithCoax(_ schema: String) -> Bool {
        withCoaxString(schema) { s in
            oa_bare_is_update_manifest_schema(s) == 1
        }
    }

    private static func checkUpdateWithCoax(
        channel: String,
        currentVersion: String,
        currentBuild: Int64,
        currentCommit: String,
        remoteVersion: String,
        remoteBuild: Int64,
        remoteCommit: String
    ) -> Int64 {
        withCoaxString(channel) { ch in
            withCoaxString(currentVersion) { cv in
                withCoaxString(currentCommit) { cc in
                    withCoaxString(remoteVersion) { rv in
                        withCoaxString(remoteCommit) { rc in
                            oa_bare_check_update(ch, cv, currentBuild, cc, rv, remoteBuild, rc)
                        }
                    }
                }
            }
        }
    }
}

private final class BareWindowController: NSObject, NSWindowDelegate, WKNavigationDelegate, WKUIDelegate, WKScriptMessageHandler {
    private static let cwdDefaultsKey = "oa.bare.cwd"
    private static let recentCwdsDefaultsKey = "oa.bare.recentCwds"
    private static let maxRecentCwds = 8

    let window: NSWindow
    let webView: WKWebView
    private let schemeHandler: BareSchemeHandler
    private let authManager: BareAuthManager
    private let worker: NeonWorkerSession
    private var updater: BareUpdater?
    private var recentCwds: [String]
    private var authVerified = false
    private var authCheckInFlight = false

    private static func canonicalExistingDirectory(_ rawPath: String) -> String? {
        let trimmed = rawPath.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return nil }
        let expanded = (trimmed as NSString).expandingTildeInPath
        let canonical = URL(fileURLWithPath: expanded).resolvingSymlinksInPath().standardizedFileURL.path
        var isDir: ObjCBool = false
        guard FileManager.default.fileExists(atPath: canonical, isDirectory: &isDir), isDir.boolValue else {
            return nil
        }
        return canonical
    }

    private static func desktopStateFileURL() -> URL {
        if let xdg = ProcessInfo.processInfo.environment["XDG_CONFIG_HOME"]?
            .trimmingCharacters(in: .whitespacesAndNewlines),
           !xdg.isEmpty {
            return URL(fileURLWithPath: xdg)
                .appendingPathComponent("openagents", isDirectory: true)
                .appendingPathComponent("desktop-state.json")
        }
        return FileManager.default.homeDirectoryForCurrentUser
            .appendingPathComponent(".config", isDirectory: true)
            .appendingPathComponent("openagents", isDirectory: true)
            .appendingPathComponent("desktop-state.json")
    }

    private static func loadPersistedState() -> (cwd: String?, recent: [String]) {
        let url = desktopStateFileURL()
        if let data = try? Data(contentsOf: url),
           let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any] {
            let cwd = obj["cwd"] as? String
            let recent = obj["recentCwds"] as? [String] ?? []
            return (cwd, recent)
        }
        let legacyCwd = UserDefaults.standard.string(forKey: cwdDefaultsKey)
        let legacyRecent = UserDefaults.standard.stringArray(forKey: recentCwdsDefaultsKey) ?? []
        return (legacyCwd, legacyRecent)
    }

    private static func parseCliCwdArgument() -> String? {
        let args = CommandLine.arguments
        var i = 1
        while i < args.count {
            if (args[i] == "--cwd" || args[i] == "--folder"), i + 1 < args.count {
                return args[i + 1]
            }
            i += 1
        }
        return nil
    }

    @discardableResult
    private static func savePersistedState(cwd: String, recent: [String]) -> [String] {
        // Merge existing on-disk recent directories so concurrent windows do not clobber each other.
        let existing = loadPersistedState()
        var merged: [String] = []
        if let canonActive = canonicalExistingDirectory(cwd) {
            merged.append(canonActive)
        } else if !cwd.isEmpty {
            merged.append(cwd)
        }
        for entry in recent + existing.recent {
            if let canon = canonicalExistingDirectory(entry), !merged.contains(canon) {
                merged.append(canon)
                if merged.count >= maxRecentCwds { break }
            }
        }

        let url = desktopStateFileURL()
        let dir = url.deletingLastPathComponent()
        try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        let payload: [String: Any] = ["cwd": cwd, "recentCwds": merged]
        if let data = try? JSONSerialization.data(withJSONObject: payload, options: [.prettyPrinted, .sortedKeys]) {
            try? data.write(to: url, options: .atomic)
        }
        UserDefaults.standard.set(cwd, forKey: cwdDefaultsKey)
        UserDefaults.standard.set(merged, forKey: recentCwdsDefaultsKey)
        return merged
    }

    private static func loadInitialDirectories() -> (cwd: String, recent: [String]) {
        let home = canonicalExistingDirectory(FileManager.default.homeDirectoryForCurrentUser.path)
            ?? FileManager.default.homeDirectoryForCurrentUser.path
        let cliCwd = parseCliCwdArgument().flatMap(canonicalExistingDirectory)
        let envCwd = ProcessInfo.processInfo.environment["OA_DESKTOP_CWD"]
            .flatMap(canonicalExistingDirectory)
        let persisted = loadPersistedState()
        let savedCwd = persisted.cwd.flatMap(canonicalExistingDirectory)
        let validSavedRecent = persisted.recent.compactMap(canonicalExistingDirectory)
        let active = cliCwd ?? envCwd ?? savedCwd ?? validSavedRecent.first ?? home

        var recent: [String] = [active]
        for canon in validSavedRecent {
            if !recent.contains(canon) {
                recent.append(canon)
                if recent.count >= maxRecentCwds { break }
            }
        }
        let merged = savePersistedState(cwd: active, recent: recent)
        return (active, merged)
    }

    private static func initialWindowFrame() -> (frame: NSRect, hasScreenOrigin: Bool) {
        let fallback = NSRect(x: 0, y: 0, width: 1480, height: 960)
        guard let visible = (NSScreen.main ?? NSScreen.screens.first)?.visibleFrame,
              visible.width > 0, visible.height > 0 else {
            return (fallback, false)
        }
        let targetWidth = min(1680, max(1280, (visible.width * 0.88).rounded()))
        let targetHeight = min(1120, max(860, (visible.height * 0.90).rounded()))
        let width = min(visible.width, targetWidth)
        let height = min(visible.height, targetHeight)
        let originX = (visible.minX + (visible.width - width) / 2.0).rounded()
        let originY = (visible.minY + (visible.height - height) / 2.0).rounded()
        return (NSRect(x: originX, y: originY, width: width, height: height), true)
    }

    init(webUIRoot: URL, workerPath: String) {
        self.schemeHandler = BareSchemeHandler(rootURL: webUIRoot)
        self.authManager = BareAuthManager()

        let initialWindow = Self.initialWindowFrame()
        let style: NSWindow.StyleMask = [.titled, .closable, .miniaturizable, .resizable, .fullSizeContentView]
        let win = NSWindow(contentRect: initialWindow.frame, styleMask: style, backing: .buffered, defer: false)
        win.title = "OpenAgents"
        win.titleVisibility = .hidden
        win.titlebarAppearsTransparent = true
        win.isMovableByWindowBackground = true
        win.backgroundColor = NSColor(srgbRed: 0.0353, green: 0.0353, blue: 0.0392, alpha: 1.0)
        win.appearance = NSAppearance(named: .darkAqua)
        win.minSize = NSSize(width: 520, height: 360)
        win.tabbingMode = .disallowed
        if initialWindow.hasScreenOrigin {
            win.setFrame(initialWindow.frame, display: false)
        } else {
            win.center()
        }
        self.window = win

        let initial = Self.loadInitialDirectories()
        self.recentCwds = initial.recent

        let cfg = WKWebViewConfiguration()
        cfg.websiteDataStore = .default()
        cfg.setURLSchemeHandler(self.schemeHandler, forURLScheme: "openagents")
        let ucc = WKUserContentController()
        let initialCwdPayload: [String: Any] = [
            "kind": "cwd",
            "cwd": initial.cwd,
            "recentCwds": initial.recent
        ]
        let initialCwdJSON: String = {
            guard let data = try? JSONSerialization.data(withJSONObject: initialCwdPayload, options: []),
                  let json = String(data: data, encoding: .utf8) else {
                return "{\"kind\":\"cwd\",\"cwd\":\"\",\"recentCwds\":[]}"
            }
            return json
        }()
        let osScript = WKUserScript(
            source: """
            window.__oaBareInitialCwd = \(initialCwdJSON);
            if (document.documentElement) { document.documentElement.setAttribute('data-desktop-os', 'macos'); }
            """,
            injectionTime: .atDocumentStart,
            forMainFrameOnly: true
        )
        ucc.addUserScript(osScript)
        cfg.userContentController = ucc

        let wv = WKWebView(
            frame: win.contentView?.bounds ?? NSRect(origin: .zero, size: initialWindow.frame.size),
            configuration: cfg
        )
        wv.autoresizingMask = [.width, .height]
        wv.setValue(false, forKey: "drawsBackground")
        if #available(macOS 13.3, *) {
            wv.isInspectable = true
        }
        self.webView = wv

        var dispatchToWeb: (([String: Any]) -> Void)?
        self.worker = NeonWorkerSession(
            workerPath: workerPath,
            authOrigin: authManager.apiOrigin,
            cwd: initial.cwd
        ) { event in
            dispatchToWeb?(event)
        }

        super.init()

        dispatchToWeb = { [weak self] event in
            guard let self else { return }
            self.pushEventToWeb(event)
            if (event["kind"] as? String) == "ended" {
                self.updater?.handleTurnEnded(isTurnActive: self.worker.isTurnActive()) { [weak self] in
                    self?.terminateForUpdate()
                }
            }
        }

        self.updater = BareUpdater(
            apiOrigin: authManager.apiOrigin,
            onStateChange: { [weak self] payload in
                self?.pushEventToWeb(payload)
            },
            onAutoApply: { [weak self] in
                guard let self else { return }
                self.updater?.applyUpdate(isTurnActive: self.worker.isTurnActive()) { [weak self] in
                    self?.terminateForUpdate()
                }
            }
        )

        win.delegate = self
        wv.navigationDelegate = self
        wv.uiDelegate = self
        ucc.add(self, name: "oaDesktop")
        win.contentView?.addSubview(wv)
        win.initialFirstResponder = wv

        if let url = URL(string: "openagents://app/index.html") {
            wv.load(URLRequest(url: url))
        }
        win.makeKeyAndOrderFront(nil)
        win.makeFirstResponder(wv)
        // Do NOT warm-start oa-worker before authentication is verified.
        verifyAuthStateAsync()
        updater?.start()
    }

    func show() {
        window.makeKeyAndOrderFront(nil)
        NSApp.activate(ignoringOtherApps: true)
        focusWebInput()
    }

    func performLogout() {
        authVerified = false
        worker.setAuthenticatedToken(nil)
        pushAuthStateToWeb(session: nil)
        Task { @MainActor [weak self] in
            guard let self else { return }
            await self.authManager.logout()
            self.pushAuthStateToWeb(session: nil)
            self.focusWebInput()
        }
    }

    func windowDidBecomeKey(_ notification: Notification) {
        focusWebInput()
        updater?.checkIfStale()
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        pushCwdStateToWeb()
        updater?.pushCurrentState()
        if authVerified, let sess = authManager.currentSession {
            pushAuthStateToWeb(session: sess)
        } else {
            verifyAuthStateAsync()
        }
        focusWebInput()
    }

    private func verifyAuthStateAsync() {
        guard !authCheckInFlight else { return }
        authCheckInFlight = true
        Task { @MainActor [weak self] in
            guard let self else { return }
            let verified = await self.authManager.verifyOrRefreshSession()
            self.authCheckInFlight = false
            if let verified {
                self.authVerified = true
                self.worker.setAuthenticatedToken(verified.accessToken)
                self.pushAuthStateToWeb(session: verified)
            } else {
                self.authVerified = false
                self.worker.setAuthenticatedToken(nil)
                self.pushAuthStateToWeb(session: nil)
            }
            self.focusWebInput()
        }
    }

    private func focusWebInput() {
        window.makeFirstResponder(webView)
        webView.evaluateJavaScript("window.__oaBareFocus && window.__oaBareFocus();", completionHandler: nil)
    }

    private func pushAuthStateToWeb(session: BareAuthSession?) {
        if let session {
            pushEventToWeb([
                "kind": "auth",
                "state": "signed_in",
                "accountId": session.accountId,
                "email": session.email,
                "label": session.label
            ])
        } else {
            pushEventToWeb([
                "kind": "auth",
                "state": "signed_out",
                "accountId": "",
                "email": "",
                "label": ""
            ])
        }
    }

    private func pushCwdStateToWeb() {
        let active = worker.currentCwd()
        pushEventToWeb([
            "kind": "cwd",
            "cwd": active,
            "recentCwds": recentCwds
        ])
    }

    private func applyWorkingDirectory(_ rawPath: String) {
        guard let canonical = Self.canonicalExistingDirectory(rawPath) else {
            pushCwdStateToWeb()
            return
        }
        guard worker.setCwd(canonical) else {
            pushCwdStateToWeb()
            return
        }
        var updated = recentCwds.filter { $0 != canonical }
        updated.insert(canonical, at: 0)
        if updated.count > Self.maxRecentCwds {
            updated = Array(updated.prefix(Self.maxRecentCwds))
        }
        recentCwds = Self.savePersistedState(cwd: canonical, recent: updated)
        pushCwdStateToWeb()
        focusWebInput()
    }

    private func pickWorkingDirectory() {
        let panel = NSOpenPanel()
        panel.canChooseDirectories = true
        panel.canChooseFiles = false
        panel.allowsMultipleSelection = false
        panel.canCreateDirectories = true
        panel.prompt = "Select"
        panel.message = "Choose a working directory for OpenAgents"
        panel.directoryURL = URL(fileURLWithPath: worker.currentCwd())
        panel.beginSheetModal(for: window) { [weak self] response in
            guard let self else { return }
            if response == .OK, let path = panel.url?.path {
                self.applyWorkingDirectory(path)
            } else {
                self.focusWebInput()
            }
        }
    }

    func shutdown() {
        updater?.stop()
        worker.shutdown()
    }

    private func terminateForUpdate() {
        updater?.stop()
        worker.shutdown()
        NSApp.terminate(nil)
    }

    private func pushEventToWeb(_ event: [String: Any]) {
        guard let data = try? JSONSerialization.data(withJSONObject: event),
              let json = String(data: data, encoding: .utf8) else { return }
        webView.evaluateJavaScript("window.__oaBareEvent && window.__oaBareEvent(\(json));", completionHandler: nil)
    }

    private func pushRpcReplyToWeb(id: String, payload: [String: Any]) {
        guard !id.isEmpty,
              let idData = try? JSONSerialization.data(withJSONObject: [id]),
              let idList = String(data: idData, encoding: .utf8),
              let resData = try? JSONSerialization.data(withJSONObject: payload),
              let resJSON = String(data: resData, encoding: .utf8) else { return }
        let js = "window.__oaBareRpc && window.__oaBareRpc(\(idList)[0], \(resJSON));"
        webView.evaluateJavaScript(js, completionHandler: nil)
    }

    private func pushSubmitAckToWeb(id: String, accepted: Bool) {
        guard let idJSON = try? JSONSerialization.data(withJSONObject: [id]),
              let idList = String(data: idJSON, encoding: .utf8) else { return }
        let js = "window.__oaBareAck && window.__oaBareAck(\(idList)[0], \(accepted ? "true" : "false"));"
        webView.evaluateJavaScript(js, completionHandler: nil)
    }

    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
        guard let body = message.body as? [String: Any],
              let method = body["method"] as? String else { return }
        let id = body["id"] as? String ?? ""

        if method == "drag" {
            if let event = NSApp.currentEvent {
                window.performDrag(with: event)
            }
            return
        }

        if method == "getAuth" {
            if authVerified, let sess = authManager.currentSession {
                pushAuthStateToWeb(session: sess)
            } else {
                verifyAuthStateAsync()
            }
            return
        }

        if method == "authMagicStart" {
            let email = body["email"] as? String ?? ""
            Task { @MainActor [weak self] in
                guard let self else { return }
                let res = await self.authManager.startMagicAuth(email: email)
                self.pushRpcReplyToWeb(id: id, payload: res)
            }
            return
        }

        if method == "authMagicVerify" {
            let email = body["email"] as? String ?? ""
            let code = body["code"] as? String ?? ""
            Task { @MainActor [weak self] in
                guard let self else { return }
                let (ack, sess) = await self.authManager.verifyMagicAuth(email: email, code: code)
                if let sess {
                    self.authVerified = true
                    self.worker.setAuthenticatedToken(sess.accessToken)
                    self.pushAuthStateToWeb(session: sess)
                }
                self.pushRpcReplyToWeb(id: id, payload: ack)
            }
            return
        }

        if method == "authOAuth" {
            let provider = body["provider"] as? String ?? "GoogleOAuth"
            let emailHint = body["emailHint"] as? String
            Task { @MainActor [weak self] in
                guard let self else { return }
                let (ack, sess) = await self.authManager.startOAuth(
                    provider: provider,
                    emailHint: emailHint,
                    anchorWindow: self.window
                )
                if let sess {
                    self.authVerified = true
                    self.worker.setAuthenticatedToken(sess.accessToken)
                    self.pushAuthStateToWeb(session: sess)
                }
                self.pushRpcReplyToWeb(id: id, payload: ack)
            }
            return
        }

        if method == "authSyncToken" {
            let forceRefresh = (body["forceRefresh"] as? Bool) == true
            Task { @MainActor [weak self] in
                guard let self else { return }
                guard self.authVerified else {
                    self.pushRpcReplyToWeb(id: id, payload: ["ok": false, "message": "Not signed in."])
                    return
                }
                let res = await self.authManager.getSyncToken(forceRefresh: forceRefresh)
                self.pushRpcReplyToWeb(id: id, payload: res)
            }
            return
        }

        if method == "authLogout" {
            performLogout()
            if !id.isEmpty {
                pushRpcReplyToWeb(id: id, payload: ["ok": true])
            }
            return
        }

        if method == "interrupt" {
            guard authVerified else { return }
            worker.interrupt()
            return
        }

        if method == "getCwd" {
            pushCwdStateToWeb()
            return
        }

        if method == "getUpdateState" {
            updater?.pushCurrentState()
            return
        }

        if method == "checkForUpdate" {
            updater?.checkNow(force: true)
            return
        }

        if method == "applyUpdate" {
            updater?.applyUpdate(isTurnActive: worker.isTurnActive()) { [weak self] in
                self?.terminateForUpdate()
            }
            return
        }

        if method == "pickCwd" {
            guard authVerified else { return }
            pickWorkingDirectory()
            return
        }

        if method == "setCwd" {
            guard authVerified else { return }
            if let path = body["path"] as? String {
                applyWorkingDirectory(path)
            }
            return
        }

        if method == "setConversation" {
            guard authVerified else { return }
            let conversationId = body["conversationId"] as? String ?? ""
            worker.setConversation(conversationId)
            return
        }

        if method == "submit" {
            // Strict server-verified auth gate: never process inference for unauthenticated users.
            guard authVerified, authManager.isAuthenticated else {
                pushAuthStateToWeb(session: nil)
                pushSubmitAckToWeb(id: id, accepted: false)
                return
            }
            let rawText = body["text"] as? String ?? ""
            let attachments = Self.sanitizeImageAttachments(body["attachments"])
            let candidateText: String
            if rawText.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty && !attachments.isEmpty {
                candidateText = attachments.count == 1
                    ? "Analyze the attached image."
                    : "Analyze the attached images."
            } else {
                candidateText = rawText
            }
            let validated = Self.validatePromptWithCoax(candidateText)
            let accepted = validated != nil
            if let prompt = validated {
                worker.sendPrompt(prompt, attachments: attachments)
            }
            pushSubmitAckToWeb(id: id, accepted: accepted)
        }
    }

    func webView(
        _ webView: WKWebView,
        runOpenPanelWith parameters: WKOpenPanelParameters,
        initiatedByFrame frame: WKFrameInfo,
        completionHandler: @escaping ([URL]?) -> Void
    ) {
        let panel = NSOpenPanel()
        panel.canChooseFiles = true
        panel.canChooseDirectories = parameters.allowsDirectories
        panel.allowsMultipleSelection = parameters.allowsMultipleSelection
        panel.beginSheetModal(for: window) { response in
            completionHandler(response == .OK ? panel.urls : nil)
        }
    }

    private static let allowedImageMimes: Set<String> = [
        "image/png",
        "image/jpeg",
        "image/webp",
        "image/gif"
    ]

    private static func sanitizeImageAttachments(_ raw: Any?) -> [[String: String]] {
        guard let list = raw as? [[String: Any]], !list.isEmpty else { return [] }
        var out: [[String: String]] = []
        out.reserveCapacity(min(list.count, 4))
        for item in list {
            if out.count >= 4 { break }
            let rawMime = ((item["mime_type"] as? String) ?? (item["mimeType"] as? String) ?? "")
                .trimmingCharacters(in: .whitespacesAndNewlines)
                .lowercased()
            let mime = rawMime == "image/jpg" ? "image/jpeg" : rawMime
            guard allowedImageMimes.contains(mime) else { continue }
            var data = ((item["data"] as? String) ?? "")
                .trimmingCharacters(in: .whitespacesAndNewlines)
            if data.hasPrefix("data:"), let commaIdx = data.firstIndex(of: ",") {
                data = String(data[data.index(after: commaIdx)...])
            }
            guard !data.isEmpty, data.utf8.count <= 524_288 else { continue }
            let rawName = ((item["name"] as? String) ?? "")
                .trimmingCharacters(in: .whitespacesAndNewlines)
            var entry: [String: String] = [
                "mime_type": mime,
                "data": data
            ]
            if !rawName.isEmpty {
                entry["name"] = String(rawName.prefix(128))
            }
            out.append(entry)
        }
        return out
    }

    private static func validatePromptWithCoax(_ text: String) -> String? {
        let inputBytes = Array(text.utf8)
        var outBuf = [UInt8](repeating: 0, count: max(64, inputBytes.count + 1))
        let count: Int64 = inputBytes.withUnsafeBufferPointer { inPtr in
            outBuf.withUnsafeMutableBufferPointer { outPtr in
                let rawPtr = inPtr.baseAddress.map { UnsafePointer<CChar>(OpaquePointer($0)) }
                let coaxIn = coax_string(data: rawPtr, count: Int64(inPtr.count))
                let coaxOut = coax_v_u8(data: outPtr.baseAddress, count: Int64(outPtr.count))
                return oa_bare_accept_prompt(coaxIn, coaxOut)
            }
        }
        guard count > 0 else { return nil }
        return String(decoding: outBuf[0..<Int(count)], as: UTF8.self)
    }
}

private final class BareAppDelegate: NSObject, NSApplicationDelegate {
    private var controller: BareWindowController?

    func applicationDidFinishLaunching(_ notification: Notification) {
        installStandardMenus()
        guard let resURL = Bundle.main.resourceURL else {
            NSApp.terminate(nil)
            return
        }
        let webUIRoot = resURL.appendingPathComponent("WebUI")
        let workerPath = resURL.appendingPathComponent("oa-worker").path
        controller = BareWindowController(webUIRoot: webUIRoot, workerPath: workerPath)
        NSApp.activate(ignoringOtherApps: true)
    }

    func applicationWillTerminate(_ notification: Notification) {
        controller?.shutdown()
    }

    func applicationShouldHandleReopen(_ sender: NSApplication, hasVisibleWindows flag: Bool) -> Bool {
        controller?.show()
        return true
    }

    func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool {
        true
    }

    @objc private func logOutAction(_ sender: Any?) {
        controller?.performLogout()
    }

    private func installStandardMenus() {
        let mainMenu = NSMenu()

        let appItem = NSMenuItem()
        let appMenu = NSMenu(title: "OpenAgents")
        let logoutItem = NSMenuItem(title: "Log Out", action: #selector(logOutAction(_:)), keyEquivalent: "")
        logoutItem.target = self
        appMenu.addItem(logoutItem)
        appMenu.addItem(.separator())
        appMenu.addItem(withTitle: "Hide OpenAgents", action: #selector(NSApplication.hide(_:)), keyEquivalent: "h")
        appMenu.addItem(.separator())
        appMenu.addItem(withTitle: "Quit OpenAgents", action: #selector(NSApplication.terminate(_:)), keyEquivalent: "q")
        appItem.submenu = appMenu
        mainMenu.addItem(appItem)

        let editItem = NSMenuItem()
        let editMenu = NSMenu(title: "Edit")
        editMenu.addItem(withTitle: "Undo", action: Selector(("undo:")), keyEquivalent: "z")
        editMenu.addItem(withTitle: "Redo", action: Selector(("redo:")), keyEquivalent: "Z")
        editMenu.addItem(.separator())
        editMenu.addItem(withTitle: "Cut", action: #selector(NSText.cut(_:)), keyEquivalent: "x")
        editMenu.addItem(withTitle: "Copy", action: #selector(NSText.copy(_:)), keyEquivalent: "c")
        editMenu.addItem(withTitle: "Paste", action: #selector(NSText.paste(_:)), keyEquivalent: "v")
        editMenu.addItem(withTitle: "Select All", action: #selector(NSText.selectAll(_:)), keyEquivalent: "a")
        editItem.submenu = editMenu
        mainMenu.addItem(editItem)

        let windowItem = NSMenuItem()
        let windowMenu = NSMenu(title: "Window")
        windowMenu.addItem(withTitle: "Close", action: #selector(NSWindow.performClose(_:)), keyEquivalent: "w")
        windowMenu.addItem(withTitle: "Minimize", action: #selector(NSWindow.performMiniaturize(_:)), keyEquivalent: "m")
        windowItem.submenu = windowMenu
        mainMenu.addItem(windowItem)

        NSApp.mainMenu = mainMenu
    }
}

@main
enum OpenAgentsBareApp {
    static func main() {
        let app = NSApplication.shared
        app.setActivationPolicy(.regular)
        let delegate = BareAppDelegate()
        app.delegate = delegate
        app.run()
    }
}
