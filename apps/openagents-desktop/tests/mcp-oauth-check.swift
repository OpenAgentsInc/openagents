// Standalone end-to-end verification for Desktop MCP OAuth 2.1 (RFC 9728 + RFC 8414 + DCR + PKCE S256 + RFC 8707 + RFC 9207 + token exchange + multi-server OA_MCP_SERVERS_JSON; GitHub #14175).
import CryptoKit
import Darwin
import Foundation

private func check(_ cond: Bool, _ msg: String) {
    if !cond {
        fputs("FAIL: \(msg)\n", stderr)
        exit(1)
    }
}

/// Minimal real HTTP/1.1 loopback OAuth 2.1 + MCP PRM server for deterministic live tests.
private final class MockOAuthServer {
    private var listenFD: Int32 = -1
    private(set) var port: UInt16 = 0
    private var running = true
    private let queue = DispatchQueue(label: "mock-oauth-server")
    private var lastDcrBody: String = ""
    private var lastAuthChallenge: String = ""
    private var lastAuthResource: String = ""
    private var lastTokenBody: String = ""
    private var issuedCode = "auth_code_once_only_999"
    private var issuedAccessToken = "oat_exchanged_bearer_token_abc123"
    private var issuedRefreshToken = "ort_refresh_token_xyz789"
    private var refreshedAccessToken = "oat_refreshed_bearer_token_def456"
    var injectBadIss = false

    var baseURL: String { "http://127.0.0.1:\(port)" }
    var mcpURL: String { "\(baseURL)/mcp" }
    var issuer: String { "\(baseURL)/auth" }

    func start() {
        let fd = Darwin.socket(AF_INET, SOCK_STREAM, 0)
        check(fd >= 0, "mock socket")
        var yes: Int32 = 1
        setsockopt(fd, SOL_SOCKET, SO_REUSEADDR, &yes, socklen_t(MemoryLayout<Int32>.size))
        var addr = sockaddr_in()
        addr.sin_len = UInt8(MemoryLayout<sockaddr_in>.size)
        addr.sin_family = sa_family_t(AF_INET)
        addr.sin_port = 0
        addr.sin_addr = in_addr(s_addr: inet_addr("127.0.0.1"))
        let b = withUnsafePointer(to: &addr) {
            $0.withMemoryRebound(to: sockaddr.self, capacity: 1) {
                Darwin.bind(fd, $0, socklen_t(MemoryLayout<sockaddr_in>.size))
            }
        }
        check(b == 0 && Darwin.listen(fd, 16) == 0, "mock bind/listen")
        var bound = sockaddr_in()
        var len = socklen_t(MemoryLayout<sockaddr_in>.size)
        _ = withUnsafeMutablePointer(to: &bound) {
            $0.withMemoryRebound(to: sockaddr.self, capacity: 1) {
                Darwin.getsockname(fd, $0, &len)
            }
        }
        port = UInt16(bigEndian: bound.sin_port)
        listenFD = fd

        queue.async { [weak self] in
            guard let self else { return }
            while self.running {
                var caddr = sockaddr_in()
                var clen = socklen_t(MemoryLayout<sockaddr_in>.size)
                let cfd = withUnsafeMutablePointer(to: &caddr) {
                    $0.withMemoryRebound(to: sockaddr.self, capacity: 1) {
                        Darwin.accept(fd, $0, &clen)
                    }
                }
                if cfd < 0 { break }
                self.handleClient(cfd)
                Darwin.close(cfd)
            }
        }
    }

    func stop() {
        running = false
        if listenFD >= 0 {
            Darwin.close(listenFD)
            listenFD = -1
        }
    }

    private func readFullRequest(_ cfd: Int32) -> (String, String, String) {
        var raw = Data()
        var buf = [UInt8](repeating: 0, count: 4096)
        var headerEnd: Int?
        var contentLength = 0
        while true {
            let n = Darwin.read(cfd, &buf, buf.count)
            if n <= 0 { break }
            raw.append(contentsOf: buf[0..<n])
            if headerEnd == nil, let range = raw.range(of: Data("\r\n\r\n".utf8)) {
                headerEnd = range.upperBound
                let hdrText = String(decoding: raw[..<range.lowerBound], as: UTF8.self)
                for line in hdrText.split(separator: "\r\n") {
                    if line.lowercased().hasPrefix("content-length:") {
                        contentLength = Int(line.dropFirst(15).trimmingCharacters(in: .whitespaces)) ?? 0
                    }
                }
            }
            if let he = headerEnd, raw.count >= he + contentLength { break }
        }
        let str = String(decoding: raw, as: UTF8.self)
        let parts = str.components(separatedBy: "\r\n\r\n")
        let head = parts.first ?? ""
        let body = parts.count > 1 ? parts.dropFirst().joined(separator: "\r\n\r\n") : ""
        let first = head.components(separatedBy: "\r\n").first ?? ""
        let tok = first.split(separator: " ")
        let method = tok.count > 0 ? String(tok[0]) : "GET"
        let target = tok.count > 1 ? String(tok[1]) : "/"
        return (method, target, body)
    }

    private func send(_ cfd: Int32, status: String, headers: [String] = [], body: String) {
        var lines = ["HTTP/1.1 \(status)", "Content-Length: \(body.utf8.count)", "Connection: close"]
        lines.append(contentsOf: headers)
        let wire = lines.joined(separator: "\r\n") + "\r\n\r\n" + body
        _ = wire.withCString { Darwin.write(cfd, $0, strlen($0)) }
    }

    private func handleClient(_ cfd: Int32) {
        let (method, target, body) = readFullRequest(cfd)
        let pathOnly = target.split(separator: "?").first.map(String.init) ?? target

        if method == "POST" && pathOnly == "/mcp" {
            send(
                cfd,
                status: "401 Unauthorized",
                headers: [
                    "WWW-Authenticate: Bearer resource_metadata=\"\(baseURL)/.well-known/oauth-protected-resource/mcp\", scope=\"mcp:tools\"",
                    "Content-Type: application/json"
                ],
                body: "{\"error\":\"unauthorized\"}"
            )
            return
        }

        if method == "GET" && pathOnly == "/.well-known/oauth-protected-resource/mcp" {
            let prm = "{\"resource\":\"\(mcpURL)\",\"authorization_servers\":[\"\(issuer)\"],\"scopes_supported\":[\"mcp:tools\"]}"
            send(cfd, status: "200 OK", headers: ["Content-Type: application/json"], body: prm)
            return
        }

        if method == "GET" && pathOnly == "/.well-known/oauth-authorization-server/auth" {
            let meta = """
            {"issuer":"\(issuer)","authorization_endpoint":"\(baseURL)/auth/authorize","token_endpoint":"\(baseURL)/auth/token","registration_endpoint":"\(baseURL)/auth/register","code_challenge_methods_supported":["S256"],"authorization_response_iss_parameter_supported":true,"token_endpoint_auth_methods_supported":["none","client_secret_post","client_secret_basic"]}
            """
            send(cfd, status: "200 OK", headers: ["Content-Type: application/json"], body: meta)
            return
        }

        if method == "POST" && pathOnly == "/auth/register" {
            lastDcrBody = body
            let reg = "{\"client_id\":\"dcr_native_client_1\",\"token_endpoint_auth_method\":\"none\"}"
            send(cfd, status: "201 Created", headers: ["Content-Type: application/json"], body: reg)
            return
        }

        if method == "POST" && pathOnly == "/auth/token" {
            lastTokenBody = body
            var params: [String: String] = [:]
            for pair in body.split(separator: "&") {
                let kv = pair.split(separator: "=", maxSplits: 1)
                if kv.count == 2 {
                    let k = String(kv[0]).removingPercentEncoding ?? String(kv[0])
                    let v = String(kv[1]).removingPercentEncoding ?? String(kv[1])
                    params[k] = v
                }
            }
            if params["grant_type"] == "authorization_code" {
                let verifier = params["code_verifier"] ?? ""
                let expectedChallenge = McpOAuthClient.pkceChallenge(for: verifier)
                guard params["code"] == issuedCode,
                      expectedChallenge == lastAuthChallenge,
                      params["resource"] == mcpURL else {
                    send(cfd, status: "400 Bad Request", headers: ["Content-Type: application/json"], body: "{\"error\":\"invalid_grant\"}")
                    return
                }
                let tok = "{\"access_token\":\"\(issuedAccessToken)\",\"refresh_token\":\"\(issuedRefreshToken)\",\"token_type\":\"Bearer\",\"expires_in\":3600,\"scope\":\"mcp:tools\"}"
                send(cfd, status: "200 OK", headers: ["Content-Type: application/json"], body: tok)
                return
            }
            if params["grant_type"] == "refresh_token" && params["refresh_token"] == issuedRefreshToken && params["resource"] == mcpURL {
                let tok = "{\"access_token\":\"\(refreshedAccessToken)\",\"refresh_token\":\"\(issuedRefreshToken)\",\"token_type\":\"Bearer\",\"expires_in\":3600}"
                send(cfd, status: "200 OK", headers: ["Content-Type: application/json"], body: tok)
                return
            }
            send(cfd, status: "400 Bad Request", headers: ["Content-Type: application/json"], body: "{\"error\":\"unsupported_grant_type\"}")
            return
        }

        send(cfd, status: "404 Not Found", body: "not found")
    }

    func simulateBrowserAuthorize(url: URL) {
        guard let comps = URLComponents(url: url, resolvingAgainstBaseURL: false) else { return }
        let items = comps.queryItems ?? []
        func q(_ name: String) -> String? { items.first(where: { $0.name == name })?.value }
        lastAuthChallenge = q("code_challenge") ?? ""
        lastAuthResource = q("resource") ?? ""
        check(q("code_challenge_method") == "S256", "authorize must send S256")
        check(lastAuthResource == mcpURL, "authorize must send RFC 8707 canonical resource")
        guard let redir = q("redirect_uri"), let state = q("state"),
              var cb = URLComponents(string: redir) else { return }
        let issVal = injectBadIss ? (issuer + "/") : issuer
        cb.queryItems = [
            URLQueryItem(name: "code", value: issuedCode),
            URLQueryItem(name: "state", value: state),
            URLQueryItem(name: "iss", value: issVal)
        ]
        if let cbURL = cb.url {
            let sem = DispatchSemaphore(value: 0)
            URLSession.shared.dataTask(with: cbURL) { _, _, _ in sem.signal() }.resume()
            _ = sem.wait(timeout: .now() + 5)
        }
    }

    func verifyDcrAndToken() {
        check(lastDcrBody.contains("\"application_type\":\"native\"") || lastDcrBody.contains("\"application_type\" : \"native\""), "DCR must include application_type: native")
        check(lastTokenBody.contains("grant_type=authorization_code"), "token exchange must POST grant_type=authorization_code")
        check(lastTokenBody.contains("code_verifier="), "token exchange must include PKCE code_verifier")
    }
}

@main
enum McpOAuthCheck {
    static func main() {
        // 1. Pure RFC 8707 canonicalizer, RFC 9728 WWW-Authenticate parser, and RFC 9207 exact iss validation
        check(McpOAuthClient.canonicalResourceURI("HTTPS://MCP.Example.COM:443/mcp#frag") == "https://mcp.example.com/mcp", "canonicalize https:443")
        check(McpOAuthClient.canonicalResourceURI("http://127.0.0.1:80/api") == "http://127.0.0.1/api", "canonicalize http:80")
        check(McpOAuthClient.canonicalResourceURI("ftp://bad.test") == nil, "reject non-http")

        let www = McpOAuthClient.parseWWWAuthenticate("Bearer resource_metadata=\"https://mcp.example.com/.well-known/oauth-protected-resource/mcp\", scope=\"mcp:read mcp:write\", error=\"insufficient_scope\"")
        check(www.hasBearer && www.resourceMetadata == "https://mcp.example.com/.well-known/oauth-protected-resource/mcp" && www.scope == "mcp:read mcp:write" && www.error == "insufficient_scope", "parse WWW-Authenticate")

        check(McpOAuthClient.prmResourceMatches(mcpCanonical: "https://mcp.example.com/v1/mcp", prmResourceRaw: "https://mcp.example.com/v1"), "PRM prefix match")
        check(!McpOAuthClient.prmResourceMatches(mcpCanonical: "https://mcp.example.com/mcp", prmResourceRaw: "https://evil.example.com/mcp"), "PRM mismatch rejected")

        let goodCB = URL(string: "http://127.0.0.1:9999/callback?code=c1&state=st1&iss=https://as.example.com/t1")!
        if case .success(let code) = McpOAuthClient.validateCallback(callbackURL: goodCB, expectedState: "st1", expectedIssuer: "https://as.example.com/t1", issParamSupported: true) {
            check(code == "c1", "good callback code")
        } else {
            check(false, "good callback failed")
        }
        // RFC 9207 exact iss check: trailing slash mismatch MUST fail!
        let badIssCB = URL(string: "http://127.0.0.1:9999/callback?code=c1&state=st1&iss=https://as.example.com/t1/")!
        if case .failure(let err) = McpOAuthClient.validateCallback(callbackURL: badIssCB, expectedState: "st1", expectedIssuer: "https://as.example.com/t1", issParamSupported: true) {
            check(err == .issuerMismatch(expected: "https://as.example.com/t1", got: "https://as.example.com/t1/"), "exact iss mismatch rejected")
        } else {
            check(false, "bad iss should have failed")
        }
        // Missing iss when authorization_response_iss_parameter_supported=true MUST fail!
        let missingIssCB = URL(string: "http://127.0.0.1:9999/callback?code=c1&state=st1")!
        if case .failure = McpOAuthClient.validateCallback(callbackURL: missingIssCB, expectedState: "st1", expectedIssuer: "https://as.example.com/t1", issParamSupported: true) {
            // ok
        } else {
            check(false, "missing iss should have failed")
        }

        // 2. Live end-to-end loopback OAuth 2.1 flow (RFC 9728 + RFC 8414 + DCR native + PKCE S256 + RFC 8707 + RFC 9207 + real token exchange)
        let server = MockOAuthServer()
        server.start()
        defer { server.stop() }

        let store = InMemoryMcpCredentialStore()
        let client = McpOAuthClient()
        let done = DispatchSemaphore(value: 0)
        var gotOk = false
        var gotErr: String?
        client.authorizeInteractive(
            serverName: "github-live",
            mcpURL: server.mcpURL,
            store: store,
            openBrowser: { url in
                DispatchQueue.global().async { server.simulateBrowserAuthorize(url: url) }
            },
            onComplete: { ok, _, err in
                gotOk = ok
                gotErr = err
                done.signal()
            }
        )
        // Pump main RunLoop briefly so DispatchQueue.main.async callbacks execute!
        let deadline = Date().addingTimeInterval(10)
        while Date() < deadline {
            if done.wait(timeout: .now()) == .success { break }
            RunLoop.main.run(until: Date().addingTimeInterval(0.02))
        }
        check(gotOk && gotErr == nil, "live OAuth 2.1 flow failed: \(gotErr ?? "timeout")")
        server.verifyDcrAndToken()

        // Must have stored exchanged access_token (NOT raw auth code!) keyed by (issuer, resource)
        let saved = store.readCredential(issuer: server.issuer, resource: server.mcpURL)
        check(saved != nil, "credential saved under SEP-2352 (issuer, resource) key")
        check(saved?.accessToken == "oat_exchanged_bearer_token_abc123", "exchanged access_token saved, never raw auth code")
        check(saved?.accessToken != "auth_code_once_only_999", "raw auth code must never be stored")
        check(store.readCredential(issuer: server.issuer + "/", resource: server.mcpURL) == nil, "SEP-2352 exact issuer isolation")

        // Verify refresh_token grant works cleanly
        if let cred = saved {
            do {
                let refreshed = try client.refreshToken(credential: cred)
                check(refreshed.accessToken == "oat_refreshed_bearer_token_def456", "refresh_token exchanged")
                store.saveCredential(refreshed, forServer: "github-live")
            } catch {
                check(false, "refresh failed: \(error)")
            }
        }

        // 3. Verify RFC 9207 trailing-slash `iss` spoofing is REJECTED in live loopback flow
        server.injectBadIss = true
        let badDone = DispatchSemaphore(value: 0)
        var badOk = true
        var badErr: String?
        let client2 = McpOAuthClient()
        client2.authorizeInteractive(
            serverName: "spoofed",
            mcpURL: server.mcpURL,
            store: store,
            openBrowser: { url in
                DispatchQueue.global().async { server.simulateBrowserAuthorize(url: url) }
            },
            onComplete: { ok, _, err in
                badOk = ok
                badErr = err
                badDone.signal()
            }
        )
        let deadline2 = Date().addingTimeInterval(10)
        while Date() < deadline2 {
            if badDone.wait(timeout: .now()) == .success { break }
            RunLoop.main.run(until: Date().addingTimeInterval(0.02))
        }
        check(!badOk && (badErr?.contains("issuer mismatch") == true), "RFC 9207 trailing-slash iss mismatch must reject callback")
        check(store.readAccessToken(forServer: "spoofed") == nil, "rejected flow must store zero credentials")

        // 4. Verify multi-server OA_MCP_SERVERS_JSON forwarding (2 HTTP + 2 stdio, skipping disabled)
        store.saveManualBearer("manual_tok_2", forServer: "linear")
        let env = McpMultiServerEnvBuilder.build(servers: [
            McpWorkerServerDescriptor(name: "github-live", transport: "http", endpoint: server.mcpURL, enabled: true),
            McpWorkerServerDescriptor(name: "linear", transport: "http", endpoint: "https://mcp.linear.app/mcp", enabled: true),
            McpWorkerServerDescriptor(name: "disabled-srv", transport: "http", endpoint: "https://off.test/mcp", enabled: false),
            McpWorkerServerDescriptor(name: "local-fs", transport: "stdio", endpoint: "npx -y @mcp/fs", enabled: true),
            McpWorkerServerDescriptor(name: "local-lean", transport: "stdio", endpoint: "lean-run-mcp", enabled: true)
        ], store: store)
        guard let rawJson = env["OA_MCP_SERVERS_JSON"],
              let arr = (try? JSONSerialization.jsonObject(with: Data(rawJson.utf8))) as? [[String: Any]] else {
            check(false, "OA_MCP_SERVERS_JSON missing or invalid")
            return
        }
        check(arr.count == 4, "all 4 enabled servers forwarded (disabled excluded)")
        check((arr[0]["token"] as? String) == "oat_refreshed_bearer_token_def456", "Keychain/store refreshed OAuth token forwarded")
        check((arr[1]["token"] as? String) == "manual_tok_2", "second HTTP server token forwarded")
        check((arr[2]["command"] as? String) == "npx -y @mcp/fs", "first stdio server forwarded")
        check((arr[3]["command"] as? String) == "lean-run-mcp", "second stdio server forwarded")
        check(env["CODER_MCP_URL"] == server.mcpURL && env["CODER_MCP_STDIO"] == "npx -y @mcp/fs", "legacy fallbacks preserved")

        print("mcp-oauth-check: ok (RFC 9728, RFC 8414, DCR native, PKCE S256, RFC 8707, RFC 9207, token exchange & refresh, multi-server OA_MCP_SERVERS_JSON)")
    }
}
