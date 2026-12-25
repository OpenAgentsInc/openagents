import Foundation
import WebKit

/// Zero-port local asset & shared-memory loader serving `Bundle.main/WebUI/` over `psionic://app/`
/// and zero-base64 `CSHM` binary slots over `psionic://shm/<slotId>?gen=<u64>`,
/// gated on every request by `#authority` Coax (`pmc_bridge_admit_scheme_path` & `pmc_shm_read_slot`).
final class MobileWebSchemeHandler: NSObject, WKURLSchemeHandler {
    static let cshmMagic = "CSHM"
    static let cshmHeaderBytes = 32
    static let cshmMaxSlotBytes = 67_108_864

    private let rootURLProvider: () -> URL
    private let fallbackRootURL: URL?

    init(rootURLProvider: @escaping () -> URL, fallbackRootURL: URL? = nil) {
        self.rootURLProvider = rootURLProvider
        self.fallbackRootURL = fallbackRootURL?.standardizedFileURL
        super.init()
    }

    convenience init(rootURL: URL) {
        let std = rootURL.standardizedFileURL
        self.init(rootURLProvider: { std }, fallbackRootURL: std)
    }

    func webView(_ webView: WKWebView, start urlSchemeTask: any WKURLSchemeTask) {
        guard let url = urlSchemeTask.request.url else {
            urlSchemeTask.didFailWithError(URLError(.badURL))
            return
        }
        let rawAbsLower = url.absoluteString.lowercased()
        let host = (url.host ?? "").lowercased()
        if host == "shm" {
            serveShmBinarySlot(task: urlSchemeTask, url: url, rawAbsLower: rawAbsLower)
            return
        }
        if rawAbsLower.contains("%00") {
            respond(task: urlSchemeTask, url: url, status: 400, mime: "text/plain; charset=utf-8", data: Data("Bad Request".utf8))
            return
        }

        let rootURL = rootURLProvider().standardizedFileURL
        var relPath = url.path
        while relPath.hasPrefix("/") {
            relPath.removeFirst()
        }
        if relPath.isEmpty {
            relPath = "index.html"
        }

        guard host.withCString({ hostPtr in
            relPath.withCString { pathPtr in
                pmc_bridge_admit_scheme_path(hostPtr, pathPtr)
            }
        }) else {
            respond(task: urlSchemeTask, url: url, status: 403, mime: "text/plain; charset=utf-8", data: Data("Forbidden".utf8))
            return
        }

        let candidate = rootURL.appendingPathComponent(relPath).standardizedFileURL
        let rootPrefix = rootURL.path.hasSuffix("/") ? rootURL.path : rootURL.path + "/"
        guard candidate.path.hasPrefix(rootPrefix) else {
            respond(task: urlSchemeTask, url: url, status: 403, mime: "text/plain; charset=utf-8", data: Data("Forbidden".utf8))
            return
        }

        let resolved: URL
        var isDir: ObjCBool = false
        if FileManager.default.fileExists(atPath: candidate.path, isDirectory: &isDir), !isDir.boolValue {
            resolved = candidate
        } else {
            resolved = rootURL.appendingPathComponent("index.html")
        }

        var finalResolved = resolved
        var data = try? Data(contentsOf: finalResolved)
        if data == nil, let fallbackRoot = fallbackRootURL, fallbackRoot != rootURL {
            let fbCandidate = fallbackRoot.appendingPathComponent(relPath).standardizedFileURL
            let fbPrefix = fallbackRoot.path.hasSuffix("/") ? fallbackRoot.path : fallbackRoot.path + "/"
            var fbIsDir: ObjCBool = false
            if fbCandidate.path.hasPrefix(fbPrefix),
               FileManager.default.fileExists(atPath: fbCandidate.path, isDirectory: &fbIsDir),
               !fbIsDir.boolValue,
               let fbData = try? Data(contentsOf: fbCandidate)
            {
                finalResolved = fbCandidate
                data = fbData
            } else {
                let fbIndex = fallbackRoot.appendingPathComponent("index.html")
                if let fbData = try? Data(contentsOf: fbIndex) {
                    finalResolved = fbIndex
                    data = fbData
                }
            }
        }

        guard let payload = data else {
            respond(task: urlSchemeTask, url: url, status: 404, mime: "text/plain; charset=utf-8", data: Data("Not Found".utf8))
            return
        }

        respond(
            task: urlSchemeTask,
            url: url,
            status: 200,
            mime: Self.mimeType(for: finalResolved.pathExtension.lowercased()),
            data: payload
        )
    }

    func webView(_ webView: WKWebView, stop urlSchemeTask: any WKURLSchemeTask) {}

    private func serveShmBinarySlot(task: any WKURLSchemeTask, url: URL, rawAbsLower: String) {
        if rawAbsLower.contains("%00") {
            respond(task: task, url: url, status: 400, mime: "text/plain; charset=utf-8", data: Data("Bad Slot ID".utf8))
            return
        }
        let components = URLComponents(url: url, resolvingAgainstBaseURL: false)
        if let pctPath = components?.percentEncodedPath.lowercased(), pctPath.contains("%00") {
            respond(task: task, url: url, status: 400, mime: "text/plain; charset=utf-8", data: Data("Bad Slot ID".utf8))
            return
        }
        if let pctQuery = components?.percentEncodedQuery?.lowercased(), pctQuery.contains("%00") {
            respond(task: task, url: url, status: 400, mime: "text/plain; charset=utf-8", data: Data("Bad Query".utf8))
            return
        }

        var slotId = url.path
        if slotId.hasPrefix("/") {
            slotId.removeFirst()
        }
        let slotUtf8 = Array(slotId.utf8)
        if slotUtf8.isEmpty || slotUtf8.count > 64 || slotUtf8.contains(0) {
            respond(task: task, url: url, status: 400, mime: "text/plain; charset=utf-8", data: Data("Bad Slot ID".utf8))
            return
        }

        var expectedGen: UInt64 = 0
        var seenGen = false
        var framed = false
        for item in components?.queryItems ?? [] {
            if item.name == "gen" {
                if seenGen {
                    respond(task: task, url: url, status: 400, mime: "text/plain; charset=utf-8", data: Data("Duplicate Generation".utf8))
                    return
                }
                seenGen = true
                guard let raw = item.value,
                      !raw.isEmpty,
                      raw.allSatisfy({ $0 >= "0" && $0 <= "9" }),
                      let parsed = UInt64(raw)
                else {
                    respond(task: task, url: url, status: 400, mime: "text/plain; charset=utf-8", data: Data("Bad Generation".utf8))
                    return
                }
                expectedGen = parsed
            } else if item.name == "framed", let raw = item.value {
                framed = (raw == "1" || raw.lowercased() == "true")
            }
        }

        var rawPtr: UnsafeMutablePointer<UInt8>? = nil
        var outLen: Int = 0
        var activeGen: UInt64 = 0
        var dtype: UInt8 = 0
        var flags: UInt8 = 0
        var dim0: UInt32 = 0
        var dim1: UInt32 = 0

        let status = slotUtf8.withUnsafeBufferPointer { buf -> Int32 in
            guard let base = buf.baseAddress else { return 400 }
            return base.withMemoryRebound(to: CChar.self, capacity: buf.count) { cSlot in
                pmc_shm_read_slot_n(
                    cSlot,
                    buf.count,
                    expectedGen,
                    framed,
                    &rawPtr,
                    &outLen,
                    &activeGen,
                    &dtype,
                    &flags,
                    &dim0,
                    &dim1
                )
            }
        }

        if status == 409 {
            respond(
                task: task,
                url: url,
                status: 409,
                mime: "text/plain; charset=utf-8",
                data: Data("Conflict".utf8),
                extraHeaders: ["X-Coalesce-Shm-Gen": "\(activeGen)"]
            )
            return
        }
        if status == 404 {
            respond(task: task, url: url, status: 404, mime: "text/plain; charset=utf-8", data: Data("Not Found".utf8))
            return
        }
        if status != 200 {
            if let rawPtr {
                pmc_shm_free_bytes(rawPtr)
            }
            respond(
                task: task,
                url: url,
                status: Int(status),
                mime: "text/plain; charset=utf-8",
                data: Data("Forbidden".utf8)
            )
            return
        }

        let payload: Data
        if let rawPtr, outLen > 0 {
            payload = Data(
                bytesNoCopy: rawPtr,
                count: outLen,
                deallocator: .custom { ptr, _ in
                    pmc_shm_free_bytes(ptr.assumingMemoryBound(to: UInt8.self))
                }
            )
        } else {
            if let rawPtr {
                pmc_shm_free_bytes(rawPtr)
            }
            payload = Data()
        }

        respond(
            task: task,
            url: url,
            status: 200,
            mime: "application/octet-stream",
            data: payload,
            extraHeaders: [
                "X-Coalesce-Shm-Gen": "\(activeGen)",
                "X-Coalesce-Shm-Dtype": "\(dtype)",
                "X-Coalesce-Shm-Flags": "\(flags)",
                "X-Coalesce-Shm-Dim0": "\(dim0)",
                "X-Coalesce-Shm-Dim1": "\(dim1)"
            ]
        )
    }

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
            "Cache-Control": "no-cache",
            "Access-Control-Allow-Origin": "*",
            "Access-Control-Expose-Headers": "X-Coalesce-Shm-Gen, X-Coalesce-Shm-Dtype, X-Coalesce-Shm-Flags, X-Coalesce-Shm-Dim0, X-Coalesce-Shm-Dim1"
        ]
        for (k, v) in extraHeaders {
            headers[k] = v
        }
        if let response = HTTPURLResponse(url: url, statusCode: status, httpVersion: "HTTP/1.1", headerFields: headers) {
            task.didReceive(response)
            task.didReceive(data)
            task.didFinish()
        } else {
            task.didFailWithError(URLError(.cannotParseResponse))
        }
    }

    private static func mimeType(for ext: String) -> String {
        switch ext {
        case "html", "htm": return "text/html; charset=utf-8"
        case "js", "mjs": return "application/javascript; charset=utf-8"
        case "css": return "text/css; charset=utf-8"
        case "json": return "application/json; charset=utf-8"
        case "wgsl": return "text/wgsl; charset=utf-8"
        case "woff2": return "font/woff2"
        case "otf": return "font/otf"
        case "svg": return "image/svg+xml"
        case "png": return "image/png"
        case "webp": return "image/webp"
        default: return "application/octet-stream"
        }
    }
}
