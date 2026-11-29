// Firm reason: 6 (macOS Security.framework Keychain credential storage, loopback socket OAuth 2.1 callback, and URLSession HTTP requests for OpenAgents Desktop MCP auth; GitHub #14175).
// Implements MCP 2026-07-28 OAuth 2.1 authorization:
//   - RFC 9728 Protected Resource Metadata discovery (WWW-Authenticate -> path -> root) + RFC 8707 resource check
//   - RFC 8414 & OIDC Discovery 1.0 Authorization Server metadata + exact issuer & mandatory PKCE S256 check
//   - Client registration priority: Pre-registered -> CIMD -> DCR (with application_type: "native")
//   - PKCE S256 + constant-time state verification + RFC 9207 exact verbatim `iss` verification
//   - Real POST token_endpoint authorization-code exchange & refresh_token grant (never storing raw auth codes)
//   - SEP-2352 issuer+resource-keyed macOS Keychain storage (never plaintext .token files on disk)
//   - Multi-server OA_MCP_SERVERS_JSON environment builder for oa-worker
import CryptoKit
import Darwin
import Foundation
import Security

enum McpOAuthError: LocalizedError, Equatable {
    case invalidURL(String)
    case discoveryFailed(String)
    case resourceMismatch(expected: String, got: String)
    case issuerMismatch(expected: String, got: String)
    case pkceS256Required
    case registrationFailed(String)
    case loopbackBindFailed(String)
    case callbackFailed(String)
    case tokenExchangeFailed(String)

    var errorDescription: String? {
        switch self {
        case .invalidURL(let s): return "Invalid MCP URL: \(s)"
        case .discoveryFailed(let s): return "MCP OAuth discovery failed: \(s)"
        case .resourceMismatch(let e, let g): return "RFC 8707 resource mismatch (expected \(e), got \(g))"
        case .issuerMismatch(let e, let g): return "OAuth issuer mismatch (expected \(e), got \(g))"
        case .pkceS256Required: return "Authorization server does not advertise mandatory PKCE S256 support."
        case .registrationFailed(let s): return "MCP OAuth client registration failed: \(s)"
        case .loopbackBindFailed(let s): return "Could not open loopback OAuth callback listener: \(s)"
        case .callbackFailed(let s): return "MCP OAuth callback validation failed: \(s)"
        case .tokenExchangeFailed(let s): return "MCP OAuth token exchange failed: \(s)"
        }
    }
}

struct McpOAuthCredential: Codable, Equatable {
    var asIssuer: String
    var resource: String
    var clientId: String
    var clientSecret: String?
    var accessToken: String
    var refreshToken: String?
    var scope: String?
    var expiresAt: TimeInterval?
    var tokenEndpoint: String?
    var tokenAuthMethod: String?

    func isFresh(now: TimeInterval = Date().timeIntervalSince1970, marginSeconds: TimeInterval = 300) -> Bool {
        guard !accessToken.isEmpty else { return false }
        guard let exp = expiresAt, exp > 0 else { return true }
        return now + marginSeconds < exp
    }
}

struct McpWWWAuthChallenge: Equatable {
    var hasBearer: Bool = false
    var resourceMetadata: String?
    var scope: String?
    var error: String?
}

struct McpOAuthDiscovery: Equatable {
    var canonicalResource: String
    var authorizationServerIssuer: String
    var authorizationEndpoint: String
    var tokenEndpoint: String
    var registrationEndpoint: String?
    var scopesSupported: [String]
    var cimdSupported: Bool
    var issParamSupported: Bool
    var tokenAuthMethodsSupported: [String]
}

struct McpRegisteredClient: Equatable {
    var clientId: String
    var clientSecret: String?
    var tokenAuthMethod: String
}

struct McpWorkerServerDescriptor: Equatable {
    var name: String
    var transport: String   // "http" or "stdio"
    var endpoint: String
    var enabled: Bool
}

protocol McpCredentialStoring: AnyObject {
    func saveCredential(_ cred: McpOAuthCredential, forServer serverName: String)
    func readCredential(issuer: String, resource: String) -> McpOAuthCredential?
    func readCredential(forServer serverName: String) -> McpOAuthCredential?
    func saveManualBearer(_ token: String, forServer serverName: String)
    func readAccessToken(forServer serverName: String) -> String?
    func deleteCredentials(forServer serverName: String)
}

/// SEP-2352 issuer+resource keyed credential store backed by macOS Keychain (`Security.framework`).
/// Never writes tokens to plaintext disk files and cleans up legacy `.token` files automatically.
final class McpKeychainStore: McpCredentialStoring {
    static let shared = McpKeychainStore()
    private let service = "com.openagents.desktop.mcp-oauth"

    private struct ServerIndexRecord: Codable {
        var asIssuer: String?
        var resource: String?
        var manualBearer: String?
    }

    static var legacyTokensDir: URL {
        FileManager.default.homeDirectoryForCurrentUser
            .appendingPathComponent("Library/Application Support/Coder/mcp-tokens")
    }

    static func sanitizedKey(_ name: String) -> String {
        let allowed = CharacterSet.alphanumerics.union(CharacterSet(charactersIn: "-_"))
        let mapped = name.unicodeScalars.map { allowed.contains($0) ? Character($0) : "_" }
        let s = String(mapped)
        return s.isEmpty ? "default" : s
    }

    private static func credAccount(issuer: String, resource: String) -> String {
        let canonical = McpOAuthClient.canonicalResourceURI(resource) ?? resource
        let digest = SHA256.hash(data: Data((issuer + "\0" + canonical).utf8))
        let hex = digest.map { String(format: "%02x", $0) }.joined()
        return "cred:" + hex
    }

    private static func serverAccount(_ serverName: String) -> String {
        "server:" + sanitizedKey(serverName)
    }

    private func keychainRead(account: String) -> Data? {
        let query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: account,
            kSecReturnData as String: true,
            kSecMatchLimit as String: kSecMatchLimitOne
        ]
        var result: AnyObject?
        let status = SecItemCopyMatching(query as CFDictionary, &result)
        guard status == errSecSuccess, let data = result as? Data else { return nil }
        return data
    }

    private func keychainWrite(_ data: Data, account: String) {
        let query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: account
        ]
        let attrs: [String: Any] = [
            kSecValueData as String: data,
            kSecAttrAccessible as String: kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
        ]
        if SecItemUpdate(query as CFDictionary, attrs as CFDictionary) == errSecItemNotFound {
            var add = query
            add[kSecValueData as String] = data
            add[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
            _ = SecItemAdd(add as CFDictionary, nil)
        }
    }

    private func keychainDelete(account: String) {
        let query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: account
        ]
        _ = SecItemDelete(query as CFDictionary)
    }

    private func removeLegacyTokenFile(forServer serverName: String) {
        let legacyURL = Self.legacyTokensDir.appendingPathComponent(Self.sanitizedKey(serverName) + ".token")
        try? FileManager.default.removeItem(at: legacyURL)
    }

    private func migrateLegacyTokenIfPresent(forServer serverName: String) -> String? {
        let legacyURL = Self.legacyTokensDir.appendingPathComponent(Self.sanitizedKey(serverName) + ".token")
        guard let text = try? String(contentsOf: legacyURL, encoding: .utf8) else { return nil }
        let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        removeLegacyTokenFile(forServer: serverName)
        guard !trimmed.isEmpty else { return nil }
        saveManualBearer(trimmed, forServer: serverName)
        return trimmed
    }

    func saveCredential(_ cred: McpOAuthCredential, forServer serverName: String) {
        let canonical = McpOAuthClient.canonicalResourceURI(cred.resource) ?? cred.resource
        var normalized = cred
        normalized.resource = canonical
        if let data = try? JSONEncoder().encode(normalized) {
            keychainWrite(data, account: Self.credAccount(issuer: cred.asIssuer, resource: canonical))
        }
        let idx = ServerIndexRecord(asIssuer: cred.asIssuer, resource: canonical, manualBearer: nil)
        if let idxData = try? JSONEncoder().encode(idx) {
            keychainWrite(idxData, account: Self.serverAccount(serverName))
        }
        removeLegacyTokenFile(forServer: serverName)
    }

    func readCredential(issuer: String, resource: String) -> McpOAuthCredential? {
        guard let data = keychainRead(account: Self.credAccount(issuer: issuer, resource: resource)) else { return nil }
        return try? JSONDecoder().decode(McpOAuthCredential.self, from: data)
    }

    func readCredential(forServer serverName: String) -> McpOAuthCredential? {
        guard let data = keychainRead(account: Self.serverAccount(serverName)),
              let idx = try? JSONDecoder().decode(ServerIndexRecord.self, from: data),
              let issuer = idx.asIssuer, let resource = idx.resource else {
            return nil
        }
        return readCredential(issuer: issuer, resource: resource)
    }

    func saveManualBearer(_ token: String, forServer serverName: String) {
        let trimmed = token.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return }
        let idx = ServerIndexRecord(asIssuer: nil, resource: nil, manualBearer: trimmed)
        if let idxData = try? JSONEncoder().encode(idx) {
            keychainWrite(idxData, account: Self.serverAccount(serverName))
        }
        removeLegacyTokenFile(forServer: serverName)
    }

    func readAccessToken(forServer serverName: String) -> String? {
        if let data = keychainRead(account: Self.serverAccount(serverName)),
           let idx = try? JSONDecoder().decode(ServerIndexRecord.self, from: data) {
            if let issuer = idx.asIssuer, let resource = idx.resource,
               let cred = readCredential(issuer: issuer, resource: resource) {
                return cred.accessToken.isEmpty ? nil : cred.accessToken
            }
            if let bearer = idx.manualBearer, !bearer.isEmpty {
                return bearer
            }
        }
        return migrateLegacyTokenIfPresent(forServer: serverName)
    }

    func deleteCredentials(forServer serverName: String) {
        if let data = keychainRead(account: Self.serverAccount(serverName)),
           let idx = try? JSONDecoder().decode(ServerIndexRecord.self, from: data),
           let issuer = idx.asIssuer, let resource = idx.resource {
            keychainDelete(account: Self.credAccount(issuer: issuer, resource: resource))
        }
        keychainDelete(account: Self.serverAccount(serverName))
        removeLegacyTokenFile(forServer: serverName)
    }
}

/// Deterministic in-memory credential store for standalone tests (never touches macOS Keychain).
final class InMemoryMcpCredentialStore: McpCredentialStoring {
    private let lock = NSLock()
    private var creds: [String: McpOAuthCredential] = [:]
    private var serverToKey: [String: String] = [:]
    private var manualTokens: [String: String] = [:]

    private func compositeKey(issuer: String, resource: String) -> String {
        let canonical = McpOAuthClient.canonicalResourceURI(resource) ?? resource
        return issuer + "\0" + canonical
    }

    func saveCredential(_ cred: McpOAuthCredential, forServer serverName: String) {
        lock.lock(); defer { lock.unlock() }
        let canonical = McpOAuthClient.canonicalResourceURI(cred.resource) ?? cred.resource
        var normalized = cred
        normalized.resource = canonical
        let key = compositeKey(issuer: cred.asIssuer, resource: canonical)
        creds[key] = normalized
        serverToKey[serverName] = key
        manualTokens.removeValue(forKey: serverName)
    }

    func readCredential(issuer: String, resource: String) -> McpOAuthCredential? {
        lock.lock(); defer { lock.unlock() }
        return creds[compositeKey(issuer: issuer, resource: resource)]
    }

    func readCredential(forServer serverName: String) -> McpOAuthCredential? {
        lock.lock(); defer { lock.unlock() }
        guard let key = serverToKey[serverName] else { return nil }
        return creds[key]
    }

    func saveManualBearer(_ token: String, forServer serverName: String) {
        lock.lock(); defer { lock.unlock() }
        let trimmed = token.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return }
        manualTokens[serverName] = trimmed
        serverToKey.removeValue(forKey: serverName)
    }

    func readAccessToken(forServer serverName: String) -> String? {
        lock.lock(); defer { lock.unlock() }
        if let key = serverToKey[serverName], let cred = creds[key], !cred.accessToken.isEmpty {
            return cred.accessToken
        }
        return manualTokens[serverName]
    }

    func deleteCredentials(forServer serverName: String) {
        lock.lock(); defer { lock.unlock() }
        if let key = serverToKey.removeValue(forKey: serverName) {
            creds.removeValue(forKey: key)
        }
        manualTokens.removeValue(forKey: serverName)
    }
}

/// Builds multi-server worker environment variables for `oa-worker` (`OA_MCP_SERVERS_JSON`),
/// keeping tokens in process environment only (never persisted in plaintext JSON on disk).
enum McpMultiServerEnvBuilder {
    static func build(servers: [McpWorkerServerDescriptor], store: McpCredentialStoring) -> [String: String] {
        let enabled = servers.filter { $0.enabled && !$0.name.isEmpty && !$0.endpoint.isEmpty }
        guard !enabled.isEmpty else { return [:] }

        var entries: [[String: Any]] = []
        entries.reserveCapacity(enabled.count)
        for s in enabled {
            let tr = s.transport.lowercased() == "stdio" ? "stdio" : "http"
            var entry: [String: Any] = [
                "name": s.name,
                "transport": tr,
                "enabled": true
            ]
            if tr == "stdio" {
                entry["command"] = s.endpoint
            } else {
                entry["url"] = s.endpoint
                if let token = store.readAccessToken(forServer: s.name), !token.isEmpty {
                    entry["token"] = token
                }
            }
            entries.append(entry)
        }

        var env: [String: String] = [:]
        if let data = try? JSONSerialization.data(withJSONObject: entries, options: [.sortedKeys]),
           let json = String(data: data, encoding: .utf8) {
            env["OA_MCP_SERVERS_JSON"] = json
        }
        // Backward-compatible single-server env vars for legacy consumers
        if let firstHttp = enabled.first(where: { $0.transport.lowercased() != "stdio" }) {
            env["CODER_MCP_URL"] = firstHttp.endpoint
            if let tok = store.readAccessToken(forServer: firstHttp.name), !tok.isEmpty {
                env["CODER_MCP_TOKEN"] = tok
            }
        }
        if let firstStdio = enabled.first(where: { $0.transport.lowercased() == "stdio" }) {
            env["CODER_MCP_STDIO"] = firstStdio.endpoint
        }
        return env
    }
}

/// Real MCP 2026-07-28 OAuth 2.1 client (RFC 9728 + RFC 8414 + PKCE S256 + RFC 8707 + RFC 9207 + token exchange).
final class McpOAuthClient {
    static let defaultCIMDURL = "https://openagents.com/.well-known/oauth-client.json"
    private let session: URLSession
    private var listenFD: Int32 = -1
    private var cancelled = false

    init(session: URLSession? = nil) {
        if let session {
            self.session = session
        } else {
            let cfg = URLSessionConfiguration.ephemeral
            cfg.timeoutIntervalForRequest = 15
            cfg.timeoutIntervalForResource = 30
            self.session = URLSession(configuration: cfg)
        }
    }

    func cancel() {
        cancelled = true
        if listenFD >= 0 {
            Darwin.close(listenFD)
            listenFD = -1
        }
    }

    // ---- Pure RFC 8707 / RFC 9728 / RFC 8414 / PKCE / RFC 9207 helpers ----

    static func randomBase64URL(bytes count: Int) -> String {
        var bytes = [UInt8](repeating: 0, count: count)
        _ = SecRandomCopyBytes(kSecRandomDefault, count, &bytes)
        return Data(bytes).base64EncodedString()
            .replacingOccurrences(of: "+", with: "-")
            .replacingOccurrences(of: "/", with: "_")
            .replacingOccurrences(of: "=", with: "")
    }

    static func pkceChallenge(for verifier: String) -> String {
        let digest = SHA256.hash(data: Data(verifier.utf8))
        return Data(digest).base64EncodedString()
            .replacingOccurrences(of: "+", with: "-")
            .replacingOccurrences(of: "/", with: "_")
            .replacingOccurrences(of: "=", with: "")
    }

    static func constantTimeEqual(_ a: String, _ b: String) -> Bool {
        let ab = Array(a.utf8)
        let bb = Array(b.utf8)
        guard ab.count == bb.count else { return false }
        var diff: UInt8 = 0
        for i in 0..<ab.count {
            diff |= ab[i] ^ bb[i]
        }
        return diff == 0
    }

    /// Canonicalizes an RFC 8707 resource URI (lowercase scheme & host, strip default port, strip fragment).
    static func canonicalResourceURI(_ raw: String) -> String? {
        guard var comps = URLComponents(string: raw.trimmingCharacters(in: .whitespacesAndNewlines)),
              let scheme = comps.scheme?.lowercased(),
              (scheme == "http" || scheme == "https"),
              let host = comps.host?.lowercased(), !host.isEmpty else {
            return nil
        }
        comps.scheme = scheme
        comps.host = host
        comps.fragment = nil
        if (scheme == "https" && comps.port == 443) || (scheme == "http" && comps.port == 80) {
            comps.port = nil
        }
        if comps.percentEncodedPath == "/" {
            comps.percentEncodedPath = ""
        }
        return comps.string
    }

    static func originString(for rawURL: String) -> String? {
        guard var comps = URLComponents(string: rawURL),
              let scheme = comps.scheme?.lowercased(),
              (scheme == "http" || scheme == "https"),
              let host = comps.host?.lowercased(), !host.isEmpty else {
            return nil
        }
        comps.scheme = scheme
        comps.host = host
        comps.percentEncodedPath = ""
        comps.percentEncodedQuery = nil
        comps.fragment = nil
        if (scheme == "https" && comps.port == 443) || (scheme == "http" && comps.port == 80) {
            comps.port = nil
        }
        return comps.string
    }

    /// Parses RFC 6750 / RFC 9728 `WWW-Authenticate: Bearer ...` challenge parameters.
    static func parseWWWAuthenticate(_ header: String) -> McpWWWAuthChallenge {
        var out = McpWWWAuthChallenge()
        let lower = header.lowercased()
        guard let bearerRange = lower.range(of: "bearer") else { return out }
        out.hasBearer = true
        let tail = String(header[bearerRange.upperBound...])

        func extractParam(_ key: String) -> String? {
            let pattern = "(?i)(?:^|[\\s,])" + NSRegularExpression.escapedPattern(for: key) + "\\s*=\\s*(?:\"([^\"]*)\"|([^\\s,]+))"
            guard let rx = try? NSRegularExpression(pattern: pattern),
                  let m = rx.firstMatch(in: tail, range: NSRange(tail.startIndex..., in: tail)) else {
                return nil
            }
            if let r = Range(m.range(at: 1), in: tail) { return String(tail[r]) }
            if let r = Range(m.range(at: 2), in: tail) { return String(tail[r]) }
            return nil
        }

        out.resourceMetadata = extractParam("resource_metadata")
        out.scope = extractParam("scope")
        out.error = extractParam("error")
        return out
    }

    /// RFC 9728 §3 PRM discovery candidate URLs in normative priority order.
    static func prmDiscoveryURLs(mcpURL: String, wwwAuthHeader: String?) -> [URL] {
        var urls: [URL] = []
        if let hdr = wwwAuthHeader {
            let parsed = parseWWWAuthenticate(hdr)
            if let rm = parsed.resourceMetadata, let u = URL(string: rm) {
                urls.append(u)
            }
        }
        guard let comps = URLComponents(string: mcpURL),
              let origin = originString(for: mcpURL) else {
            return urls
        }
        let path = comps.percentEncodedPath
        if !path.isEmpty && path != "/" {
            let cleanPath = path.hasPrefix("/") ? path : "/" + path
            if let pathInserted = URL(string: origin + "/.well-known/oauth-protected-resource" + cleanPath) {
                if !urls.contains(pathInserted) { urls.append(pathInserted) }
            }
        }
        if let rootPRM = URL(string: origin + "/.well-known/oauth-protected-resource") {
            if !urls.contains(rootPRM) { urls.append(rootPRM) }
        }
        return urls
    }

    /// RFC 8414 & OIDC Discovery 1.0 candidate URLs for an authorization server issuer.
    static func asMetadataDiscoveryURLs(issuer: String) -> [URL] {
        guard let comps = URLComponents(string: issuer),
              let origin = originString(for: issuer) else {
            return []
        }
        let rawPath = comps.percentEncodedPath
        let trimmedIssuer = issuer.hasSuffix("/") ? String(issuer.dropLast()) : issuer
        var urls: [URL] = []
        if !rawPath.isEmpty && rawPath != "/" {
            let cleanPath = rawPath.hasPrefix("/") ? rawPath : "/" + rawPath
            for s in [
                origin + "/.well-known/oauth-authorization-server" + cleanPath,
                origin + "/.well-known/openid-configuration" + cleanPath,
                trimmedIssuer + "/.well-known/openid-configuration"
            ] {
                if let u = URL(string: s), !urls.contains(u) { urls.append(u) }
            }
        } else {
            for s in [
                origin + "/.well-known/oauth-authorization-server",
                origin + "/.well-known/openid-configuration"
            ] {
                if let u = URL(string: s), !urls.contains(u) { urls.append(u) }
            }
        }
        return urls
    }

    /// Verifies RFC 8707 resource ownership: PRM `resource` MUST match `mcpResource` or be a same-origin path prefix.
    static func prmResourceMatches(mcpCanonical: String, prmResourceRaw: String) -> Bool {
        guard let prmCanonical = canonicalResourceURI(prmResourceRaw) else { return false }
        if prmCanonical == mcpCanonical { return true }
        guard let mcpOrigin = originString(for: mcpCanonical),
              let prmOrigin = originString(for: prmCanonical),
              mcpOrigin == prmOrigin else {
            return false
        }
        if prmCanonical == prmOrigin { return true }
        return mcpCanonical.hasPrefix(prmCanonical + "/")
    }

    /// Validates OAuth authorization callback (constant-time `state` + RFC 9207 exact verbatim `iss`).
    static func validateCallback(
        callbackURL: URL,
        expectedState: String,
        expectedIssuer: String,
        issParamSupported: Bool
    ) -> Result<String, McpOAuthError> {
        guard let comps = URLComponents(url: callbackURL, resolvingAgainstBaseURL: false) else {
            return .failure(.callbackFailed("Malformed callback URL."))
        }
        let items = comps.queryItems ?? []
        func q(_ name: String) -> String? { items.first(where: { $0.name == name })?.value }

        if let err = q("error"), !err.isEmpty {
            let desc = q("error_description") ?? err
            return .failure(.callbackFailed("Authorization server returned error: \(desc)"))
        }
        guard let gotState = q("state"), constantTimeEqual(gotState, expectedState) else {
            return .failure(.callbackFailed("OAuth state mismatch."))
        }
        let gotIss = q("iss")
        if issParamSupported {
            guard let iss = gotIss else {
                return .failure(.callbackFailed("Missing mandatory RFC 9207 iss parameter in callback."))
            }
            if iss != expectedIssuer {
                return .failure(.issuerMismatch(expected: expectedIssuer, got: iss))
            }
        } else if let iss = gotIss, iss != expectedIssuer {
            return .failure(.issuerMismatch(expected: expectedIssuer, got: iss))
        }
        guard let code = q("code"), !code.isEmpty else {
            return .failure(.callbackFailed("Missing authorization code in callback."))
        }
        return .success(code)
    }

    // ---- Synchronous HTTP helper ----

    private func syncRequest(_ req: URLRequest) throws -> (Data, HTTPURLResponse) {
        let sem = DispatchSemaphore(value: 0)
        var outData: Data?
        var outResp: URLResponse?
        var outErr: Error?
        let task = session.dataTask(with: req) { data, resp, err in
            outData = data
            outResp = resp
            outErr = err
            sem.signal()
        }
        task.resume()
        if sem.wait(timeout: .now() + 20) == .timedOut {
            task.cancel()
            throw McpOAuthError.discoveryFailed("HTTP request timed out.")
        }
        if let err = outErr {
            throw McpOAuthError.discoveryFailed(err.localizedDescription)
        }
        guard let http = outResp as? HTTPURLResponse else {
            throw McpOAuthError.discoveryFailed("Non-HTTP response received.")
        }
        return (outData ?? Data(), http)
    }

    private func formEncode(_ pairs: [(String, String)]) -> String {
        var allowed = CharacterSet.alphanumerics
        allowed.insert(charactersIn: "-._~")
        return pairs.map { k, v in
            let ek = k.addingPercentEncoding(withAllowedCharacters: allowed) ?? k
            let ev = v.addingPercentEncoding(withAllowedCharacters: allowed) ?? v
            return "\(ek)=\(ev)"
        }.joined(separator: "&")
    }

    // ---- Step 1: RFC 9728 PRM + RFC 8414/OIDC AS Discovery ----

    func discover(mcpURL: String, wwwAuthenticate: String? = nil) throws -> McpOAuthDiscovery {
        guard let canonicalResource = Self.canonicalResourceURI(mcpURL),
              let resourceURL = URL(string: mcpURL) else {
            throw McpOAuthError.invalidURL(mcpURL)
        }

        var effWWWAuth = wwwAuthenticate
        if effWWWAuth == nil {
            // Probe the MCP endpoint once to harvest RFC 9728 WWW-Authenticate resource_metadata if advertised
            var probe = URLRequest(url: resourceURL)
            probe.httpMethod = "POST"
            probe.setValue("application/json", forHTTPHeaderField: "Content-Type")
            probe.setValue("application/json, text/event-stream", forHTTPHeaderField: "Accept")
            probe.setValue("2026-07-28", forHTTPHeaderField: "MCP-Protocol-Version")
            probe.httpBody = Data("{\"jsonrpc\":\"2.0\",\"id\":1,\"method\":\"server/discover\",\"params\":{\"protocolVersion\":\"2026-07-28\"}}".utf8)
            if let (_, http) = try? syncRequest(probe),
               let hdr = http.value(forHTTPHeaderField: "WWW-Authenticate") {
                effWWWAuth = hdr
            }
        }

        // 1. Discover RFC 9728 Protected Resource Metadata
        var prmIssuer: String?
        var prmScopes: [String] = []
        for url in Self.prmDiscoveryURLs(mcpURL: mcpURL, wwwAuthHeader: effWWWAuth) {
            var req = URLRequest(url: url)
            req.httpMethod = "GET"
            req.setValue("application/json", forHTTPHeaderField: "Accept")
            guard let (data, http) = try? syncRequest(req), http.statusCode == 200,
                  let obj = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] else {
                continue
            }
            if let prmRes = obj["resource"] as? String {
                guard Self.prmResourceMatches(mcpCanonical: canonicalResource, prmResourceRaw: prmRes) else {
                    throw McpOAuthError.resourceMismatch(expected: canonicalResource, got: prmRes)
                }
            }
            if let servers = obj["authorization_servers"] as? [String], let first = servers.first, !first.isEmpty {
                prmIssuer = first
                prmScopes = (obj["scopes_supported"] as? [String]) ?? []
                break
            }
        }

        guard let expectedIssuer = prmIssuer ?? Self.originString(for: mcpURL) else {
            throw McpOAuthError.discoveryFailed("No authorization server metadata found for \(mcpURL).")
        }

        // 2. Discover RFC 8414 / OIDC AS Metadata + validate exact issuer & mandatory PKCE S256
        for url in Self.asMetadataDiscoveryURLs(issuer: expectedIssuer) {
            var req = URLRequest(url: url)
            req.httpMethod = "GET"
            req.setValue("application/json", forHTTPHeaderField: "Accept")
            guard let (data, http) = try? syncRequest(req), http.statusCode == 200,
                  let obj = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] else {
                continue
            }
            guard let gotIssuer = obj["issuer"] as? String else { continue }
            guard gotIssuer == expectedIssuer else {
                throw McpOAuthError.issuerMismatch(expected: expectedIssuer, got: gotIssuer)
            }
            let methods = (obj["code_challenge_methods_supported"] as? [String]) ?? []
            guard methods.contains("S256") else {
                throw McpOAuthError.pkceS256Required
            }
            guard let authEp = obj["authorization_endpoint"] as? String, !authEp.isEmpty,
                  let tokEp = obj["token_endpoint"] as? String, !tokEp.isEmpty else {
                throw McpOAuthError.discoveryFailed("AS metadata missing authorization_endpoint or token_endpoint.")
            }
            let regEp = obj["registration_endpoint"] as? String
            let cimd = (obj["client_id_metadata_document_supported"] as? Bool) ?? false
            let issSup = (obj["authorization_response_iss_parameter_supported"] as? Bool) ?? false
            let authMethods = (obj["token_endpoint_auth_methods_supported"] as? [String]) ?? ["none", "client_secret_post", "client_secret_basic"]
            return McpOAuthDiscovery(
                canonicalResource: canonicalResource,
                authorizationServerIssuer: gotIssuer,
                authorizationEndpoint: authEp,
                tokenEndpoint: tokEp,
                registrationEndpoint: regEp,
                scopesSupported: prmScopes,
                cimdSupported: cimd,
                issParamSupported: issSup,
                tokenAuthMethodsSupported: authMethods
            )
        }

        throw McpOAuthError.discoveryFailed("Could not fetch valid RFC 8414 / OIDC metadata for issuer \(expectedIssuer).")
    }

    // ---- Step 2: Registration (Pre-registered -> CIMD -> DCR with application_type: "native") ----

    func registerClient(
        discovery: McpOAuthDiscovery,
        redirectURI: String,
        preClientId: String? = nil,
        preClientSecret: String? = nil,
        cimdURL: String? = defaultCIMDURL
    ) throws -> McpRegisteredClient {
        if let cid = preClientId, !cid.isEmpty {
            let method = (preClientSecret?.isEmpty == false) ? "client_secret_basic" : "none"
            return McpRegisteredClient(clientId: cid, clientSecret: preClientSecret, tokenAuthMethod: method)
        }
        if discovery.cimdSupported, let cimd = cimdURL, cimd.hasPrefix("https://") {
            return McpRegisteredClient(clientId: cimd, clientSecret: nil, tokenAuthMethod: "none")
        }
        guard let regEp = discovery.registrationEndpoint, let regURL = URL(string: regEp) else {
            throw McpOAuthError.registrationFailed("AS supports neither CIMD nor dynamic client registration.")
        }

        let wantMethod: String
        if discovery.tokenAuthMethodsSupported.contains("none") {
            wantMethod = "none"
        } else if discovery.tokenAuthMethodsSupported.contains("client_secret_basic") {
            wantMethod = "client_secret_basic"
        } else {
            wantMethod = "client_secret_post"
        }

        let payload: [String: Any] = [
            "client_name": "OpenAgents Desktop",
            "application_type": "native",
            "redirect_uris": [redirectURI],
            "grant_types": ["authorization_code", "refresh_token"],
            "response_types": ["code"],
            "token_endpoint_auth_method": wantMethod
        ]
        var req = URLRequest(url: regURL)
        req.httpMethod = "POST"
        req.setValue("application/json", forHTTPHeaderField: "Content-Type")
        req.setValue("application/json", forHTTPHeaderField: "Accept")
        req.httpBody = try JSONSerialization.data(withJSONObject: payload)

        let (data, http) = try syncRequest(req)
        guard (200...201).contains(http.statusCode),
              let obj = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any],
              let clientId = obj["client_id"] as? String, !clientId.isEmpty else {
            throw McpOAuthError.registrationFailed("DCR returned HTTP \(http.statusCode).")
        }
        let secret = obj["client_secret"] as? String
        let method = (obj["token_endpoint_auth_method"] as? String) ?? wantMethod
        return McpRegisteredClient(clientId: clientId, clientSecret: secret, tokenAuthMethod: method)
    }

    // ---- Step 3: Build Authorization URL (PKCE S256 + RFC 8707 resource) ----

    func buildAuthorizationURL(
        discovery: McpOAuthDiscovery,
        client: McpRegisteredClient,
        redirectURI: String,
        state: String,
        codeChallenge: String,
        scope: String?
    ) throws -> URL {
        guard var comps = URLComponents(string: discovery.authorizationEndpoint) else {
            throw McpOAuthError.invalidURL(discovery.authorizationEndpoint)
        }
        var items = comps.queryItems ?? []
        items.append(URLQueryItem(name: "response_type", value: "code"))
        items.append(URLQueryItem(name: "client_id", value: client.clientId))
        items.append(URLQueryItem(name: "redirect_uri", value: redirectURI))
        items.append(URLQueryItem(name: "state", value: state))
        items.append(URLQueryItem(name: "code_challenge", value: codeChallenge))
        items.append(URLQueryItem(name: "code_challenge_method", value: "S256"))
        items.append(URLQueryItem(name: "resource", value: discovery.canonicalResource))
        if let sc = scope, !sc.isEmpty {
            items.append(URLQueryItem(name: "scope", value: sc))
        }
        comps.queryItems = items
        guard let url = comps.url else {
            throw McpOAuthError.invalidURL(discovery.authorizationEndpoint)
        }
        return url
    }

    // ---- Step 4: Real POST token_endpoint Authorization Code & Refresh Exchange ----

    func exchangeCode(
        discovery: McpOAuthDiscovery,
        client: McpRegisteredClient,
        code: String,
        redirectURI: String,
        codeVerifier: String,
        requestedScope: String?
    ) throws -> McpOAuthCredential {
        guard let tokURL = URL(string: discovery.tokenEndpoint) else {
            throw McpOAuthError.invalidURL(discovery.tokenEndpoint)
        }
        var pairs: [(String, String)] = [
            ("grant_type", "authorization_code"),
            ("code", code),
            ("redirect_uri", redirectURI),
            ("code_verifier", codeVerifier),
            ("resource", discovery.canonicalResource)
        ]
        var req = URLRequest(url: tokURL)
        req.httpMethod = "POST"
        req.setValue("application/x-www-form-urlencoded", forHTTPHeaderField: "Content-Type")
        req.setValue("application/json", forHTTPHeaderField: "Accept")

        if client.tokenAuthMethod == "client_secret_basic", let secret = client.clientSecret, !secret.isEmpty {
            let raw = "\(client.clientId):\(secret)"
            req.setValue("Basic " + Data(raw.utf8).base64EncodedString(), forHTTPHeaderField: "Authorization")
        } else {
            pairs.append(("client_id", client.clientId))
            if client.tokenAuthMethod == "client_secret_post", let secret = client.clientSecret, !secret.isEmpty {
                pairs.append(("client_secret", secret))
            }
        }
        req.httpBody = Data(formEncode(pairs).utf8)

        let (data, http) = try syncRequest(req)
        guard (200...299).contains(http.statusCode),
              let obj = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any],
              let accessToken = obj["access_token"] as? String, !accessToken.isEmpty else {
            throw McpOAuthError.tokenExchangeFailed("Token endpoint returned HTTP \(http.statusCode).")
        }
        let refreshToken = obj["refresh_token"] as? String
        let scope = (obj["scope"] as? String) ?? requestedScope
        let expiresIn = (obj["expires_in"] as? NSNumber)?.doubleValue
        let expiresAt = expiresIn.map { Date().timeIntervalSince1970 + $0 }
        return McpOAuthCredential(
            asIssuer: discovery.authorizationServerIssuer,
            resource: discovery.canonicalResource,
            clientId: client.clientId,
            clientSecret: client.clientSecret,
            accessToken: accessToken,
            refreshToken: refreshToken,
            scope: scope,
            expiresAt: expiresAt,
            tokenEndpoint: discovery.tokenEndpoint,
            tokenAuthMethod: client.tokenAuthMethod
        )
    }

    func refreshToken(credential: McpOAuthCredential) throws -> McpOAuthCredential {
        guard let rt = credential.refreshToken, !rt.isEmpty,
              let ep = credential.tokenEndpoint, let tokURL = URL(string: ep) else {
            throw McpOAuthError.tokenExchangeFailed("Credential has no refresh_token or token_endpoint.")
        }
        var pairs: [(String, String)] = [
            ("grant_type", "refresh_token"),
            ("refresh_token", rt),
            ("resource", credential.resource)
        ]
        var req = URLRequest(url: tokURL)
        req.httpMethod = "POST"
        req.setValue("application/x-www-form-urlencoded", forHTTPHeaderField: "Content-Type")
        req.setValue("application/json", forHTTPHeaderField: "Accept")

        if credential.tokenAuthMethod == "client_secret_basic", let secret = credential.clientSecret, !secret.isEmpty {
            let raw = "\(credential.clientId):\(secret)"
            req.setValue("Basic " + Data(raw.utf8).base64EncodedString(), forHTTPHeaderField: "Authorization")
        } else {
            pairs.append(("client_id", credential.clientId))
            if credential.tokenAuthMethod == "client_secret_post", let secret = credential.clientSecret, !secret.isEmpty {
                pairs.append(("client_secret", secret))
            }
        }
        req.httpBody = Data(formEncode(pairs).utf8)

        let (data, http) = try syncRequest(req)
        guard (200...299).contains(http.statusCode),
              let obj = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any],
              let accessToken = obj["access_token"] as? String, !accessToken.isEmpty else {
            throw McpOAuthError.tokenExchangeFailed("Refresh returned HTTP \(http.statusCode).")
        }
        let expiresIn = (obj["expires_in"] as? NSNumber)?.doubleValue
        var updated = credential
        updated.accessToken = accessToken
        if let newRT = obj["refresh_token"] as? String, !newRT.isEmpty { updated.refreshToken = newRT }
        if let newScope = obj["scope"] as? String, !newScope.isEmpty { updated.scope = newScope }
        if let exp = expiresIn { updated.expiresAt = Date().timeIntervalSince1970 + exp }
        return updated
    }

    // ---- Step 5: Full Interactive Loopback OAuth 2.1 Flow ----

    func authorizeInteractive(
        serverName: String,
        mcpURL: String,
        store: McpCredentialStoring,
        openBrowser: @escaping (URL) -> Void,
        onComplete: @escaping (Bool, String, String?) -> Void
    ) {
        let verifier = Self.randomBase64URL(bytes: 32)
        let challenge = Self.pkceChallenge(for: verifier)
        let state = Self.randomBase64URL(bytes: 24)

        DispatchQueue.global(qos: .userInitiated).async { [weak self] in
            guard let self else { return }

            // 1. Bind ephemeral loopback 127.0.0.1:0 callback listener
            let fd = Darwin.socket(AF_INET, SOCK_STREAM, 0)
            guard fd >= 0 else {
                DispatchQueue.main.async { onComplete(false, state, McpOAuthError.loopbackBindFailed("socket failed").localizedDescription) }
                return
            }
            var yes: Int32 = 1
            setsockopt(fd, SOL_SOCKET, SO_REUSEADDR, &yes, socklen_t(MemoryLayout<Int32>.size))
            var addr = sockaddr_in()
            addr.sin_len = UInt8(MemoryLayout<sockaddr_in>.size)
            addr.sin_family = sa_family_t(AF_INET)
            addr.sin_port = 0
            addr.sin_addr = in_addr(s_addr: inet_addr("127.0.0.1"))
            let bindRes = withUnsafePointer(to: &addr) {
                $0.withMemoryRebound(to: sockaddr.self, capacity: 1) {
                    Darwin.bind(fd, $0, socklen_t(MemoryLayout<sockaddr_in>.size))
                }
            }
            guard bindRes == 0, Darwin.listen(fd, 4) == 0 else {
                Darwin.close(fd)
                DispatchQueue.main.async { onComplete(false, state, McpOAuthError.loopbackBindFailed("bind/listen failed").localizedDescription) }
                return
            }
            var bound = sockaddr_in()
            var len = socklen_t(MemoryLayout<sockaddr_in>.size)
            _ = withUnsafeMutablePointer(to: &bound) {
                $0.withMemoryRebound(to: sockaddr.self, capacity: 1) {
                    Darwin.getsockname(fd, $0, &len)
                }
            }
            let port = UInt16(bigEndian: bound.sin_port)
            self.listenFD = fd
            let redirectURI = "http://127.0.0.1:\(port)/callback"

            defer {
                if self.listenFD >= 0 {
                    Darwin.close(self.listenFD)
                    self.listenFD = -1
                }
            }

            // 2. RFC 9728 + RFC 8414 discovery + client registration
            let discovery: McpOAuthDiscovery
            let client: McpRegisteredClient
            let authURL: URL
            let requestedScope: String?
            do {
                discovery = try self.discover(mcpURL: mcpURL)
                client = try self.registerClient(discovery: discovery, redirectURI: redirectURI)
                requestedScope = discovery.scopesSupported.isEmpty ? nil : discovery.scopesSupported.joined(separator: " ")
                authURL = try self.buildAuthorizationURL(
                    discovery: discovery,
                    client: client,
                    redirectURI: redirectURI,
                    state: state,
                    codeChallenge: challenge,
                    scope: requestedScope
                )
            } catch {
                let msg = error.localizedDescription
                DispatchQueue.main.async { onComplete(false, state, msg) }
                return
            }

            // 3. Open system browser / test handler on main queue
            DispatchQueue.main.async { openBrowser(authURL) }

            // 4. Wait for loopback callback request
            var clientAddr = sockaddr_in()
            var clientLen = socklen_t(MemoryLayout<sockaddr_in>.size)
            let clientFD = withUnsafeMutablePointer(to: &clientAddr) {
                $0.withMemoryRebound(to: sockaddr.self, capacity: 1) {
                    Darwin.accept(fd, $0, &clientLen)
                }
            }
            guard clientFD >= 0, !self.cancelled else { return }
            defer { Darwin.close(clientFD) }

            var buf = [UInt8](repeating: 0, count: 8192)
            let n = Darwin.read(clientFD, &buf, buf.count)
            let reqStr = n > 0 ? String(decoding: buf[0..<n], as: UTF8.self) : ""

            var resultErr: String?
            var succeeded = false
            if let firstLine = reqStr.split(separator: "\r\n").first {
                let parts = firstLine.split(separator: " ")
                if parts.count >= 2, let cbURL = URL(string: "http://127.0.0.1:\(port)" + String(parts[1])) {
                    switch Self.validateCallback(
                        callbackURL: cbURL,
                        expectedState: state,
                        expectedIssuer: discovery.authorizationServerIssuer,
                        issParamSupported: discovery.issParamSupported
                    ) {
                    case .success(let code):
                        do {
                            let cred = try self.exchangeCode(
                                discovery: discovery,
                                client: client,
                                code: code,
                                redirectURI: redirectURI,
                                codeVerifier: verifier,
                                requestedScope: requestedScope
                            )
                            store.saveCredential(cred, forServer: serverName)
                            succeeded = true
                        } catch {
                            resultErr = error.localizedDescription
                        }
                    case .failure(let err):
                        resultErr = err.localizedDescription
                    }
                } else {
                    resultErr = "Invalid callback HTTP request."
                }
            } else {
                resultErr = "Empty callback HTTP request."
            }

            let html = succeeded
                ? "<html><body style='font-family:-apple-system;padding:32px'><h2>Signed in to \(serverName)</h2><p>OAuth token stored securely in macOS Keychain. You can close this tab and return to OpenAgents Desktop.</p></body></html>"
                : "<html><body style='font-family:-apple-system;padding:32px'><h2>Sign-in failed</h2><p>\(resultErr ?? "OAuth validation failed.")</p></body></html>"
            let resp = "HTTP/1.1 200 OK\r\nContent-Type: text/html; charset=utf-8\r\nContent-Length: \(html.utf8.count)\r\nConnection: close\r\n\r\n\(html)"
            _ = resp.withCString { Darwin.write(clientFD, $0, strlen($0)) }

            DispatchQueue.main.async {
                onComplete(succeeded, state, resultErr)
            }
        }
    }
}
