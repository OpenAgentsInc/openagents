import Foundation
import WebKit

/// Zero-port local asset loader serving `Bundle.main/WebUI/` over `psionic://app/`,
/// gated on every request by `#authority` Coax `pmc_bridge_admit_scheme_path`.
final class MobileWebSchemeHandler: NSObject, WKURLSchemeHandler {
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
        let rootURL = rootURLProvider().standardizedFileURL
        guard let url = urlSchemeTask.request.url else {
            urlSchemeTask.didFailWithError(URLError(.badURL))
            return
        }
        let host = (url.host ?? "").lowercased()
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

    private func respond(task: any WKURLSchemeTask, url: URL, status: Int, mime: String, data: Data) {
        let headers: [String: String] = [
            "Content-Type": mime,
            "Content-Length": "\(data.count)",
            "Cache-Control": "no-cache",
            "Access-Control-Allow-Origin": "*"
        ]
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
        case "woff2": return "font/woff2"
        case "otf": return "font/otf"
        case "svg": return "image/svg+xml"
        case "png": return "image/png"
        case "webp": return "image/webp"
        default: return "application/octet-stream"
        }
    }
}
