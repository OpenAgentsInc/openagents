// Firm reason: 6 (iOS WKWebView GameBuilder native shell bridge exposing window.__OPENAGENTS_GAMEBUILDER_HOST__ with UIActivityViewController share sheet, Application Support worlds storage, and .e3dworld.zip export/import).
import Foundation
import UIKit
import UniformTypeIdentifiers
import WebKit

private final class WeakGameBuilderScriptMessageHandler: NSObject, WKScriptMessageHandler {
    weak var target: WKScriptMessageHandler?
    init(target: WKScriptMessageHandler) {
        self.target = target
    }
    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
        target?.userContentController(userContentController, didReceive: message)
    }
}

/// Persistent file-backed world snapshot storage under Application Support/OpenAgents/Worlds/.
final class GameBuilderWorldsStore {
    static let protocolVersion: Int = 2
    private static let maxWorldBytes = 16 * 1024 * 1024

    let worldsDirectory: URL
    private let metaFileURL: URL

    init(worldsDirectory: URL? = nil) {
        if let customDir = worldsDirectory {
            self.worldsDirectory = customDir.standardizedFileURL
        } else {
            let appSupport = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask).first
                ?? FileManager.default.temporaryDirectory
            self.worldsDirectory = appSupport
                .appendingPathComponent("OpenAgents", isDirectory: true)
                .appendingPathComponent("Worlds", isDirectory: true)
                .standardizedFileURL
        }
        self.metaFileURL = self.worldsDirectory.appendingPathComponent("_meta.json")
    }

    static func sanitizeWorldID(_ raw: String) -> String? {
        let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty, trimmed.count <= 128, trimmed != "_meta", !trimmed.contains("..") else {
            return nil
        }
        let allowed = CharacterSet(charactersIn: "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789._-")
        guard trimmed.unicodeScalars.allSatisfy({ allowed.contains($0) }) else {
            return nil
        }
        if trimmed.hasPrefix(".") || trimmed.hasPrefix("-") {
            return nil
        }
        return trimmed
    }

    static func sanitizeMetaKey(_ raw: String) -> String? {
        let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty, trimmed.count <= 64, !trimmed.contains("..") else {
            return nil
        }
        let allowed = CharacterSet(charactersIn: "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789._-")
        guard trimmed.unicodeScalars.allSatisfy({ allowed.contains($0) }) else {
            return nil
        }
        return trimmed
    }

    private func ensureDirectory() throws {
        try FileManager.default.createDirectory(at: worldsDirectory, withIntermediateDirectories: true)
    }

    private func worldFileURL(for worldID: String) -> URL? {
        guard let safe = Self.sanitizeWorldID(worldID) else { return nil }
        let candidate = worldsDirectory.appendingPathComponent("\(safe).json").standardizedFileURL
        let prefix = worldsDirectory.path.hasSuffix("/") ? worldsDirectory.path : worldsDirectory.path + "/"
        guard candidate.path.hasPrefix(prefix) else { return nil }
        return candidate
    }

    func readWorld(_ worldID: String) -> String? {
        guard let fileURL = worldFileURL(for: worldID),
              FileManager.default.fileExists(atPath: fileURL.path),
              let data = try? Data(contentsOf: fileURL) else {
            return nil
        }
        return String(data: data, encoding: .utf8)
    }

    func writeWorld(_ worldID: String, json: String) throws {
        guard let fileURL = worldFileURL(for: worldID) else {
            throw NSError(domain: "GameBuilderWorldsStore", code: 1, userInfo: [NSLocalizedDescriptionKey: "Invalid worldId"])
        }
        guard let data = json.data(using: .utf8), data.count <= Self.maxWorldBytes else {
            throw NSError(domain: "GameBuilderWorldsStore", code: 2, userInfo: [NSLocalizedDescriptionKey: "World snapshot too large"])
        }
        _ = try JSONSerialization.jsonObject(with: data)
        try ensureDirectory()
        try data.write(to: fileURL, options: .atomic)
    }

    func listWorldIDs() -> [String] {
        guard let urls = try? FileManager.default.contentsOfDirectory(
            at: worldsDirectory,
            includingPropertiesForKeys: [.contentModificationDateKey],
            options: [.skipsHiddenFiles]
        ) else {
            return []
        }
        var items: [(id: String, modified: Date)] = []
        for url in urls where url.pathExtension == "json" && url.lastPathComponent != "_meta.json" {
            let base = url.deletingPathExtension().lastPathComponent
            guard let safe = Self.sanitizeWorldID(base) else { continue }
            let mod = (try? url.resourceValues(forKeys: [.contentModificationDateKey]).contentModificationDate) ?? .distantPast
            items.append((safe, mod))
        }
        items.sort { $0.modified > $1.modified }
        return items.map { $0.id }
    }

    func deleteWorld(_ worldID: String) -> Bool {
        guard let fileURL = worldFileURL(for: worldID),
              FileManager.default.fileExists(atPath: fileURL.path) else {
            return false
        }
        do {
            try FileManager.default.removeItem(at: fileURL)
            return true
        } catch {
            return false
        }
    }

    private func readMetaDict() -> [String: String] {
        guard let data = try? Data(contentsOf: metaFileURL),
              let obj = try? JSONSerialization.jsonObject(with: data) as? [String: String] else {
            return [:]
        }
        return obj
    }

    func readMeta(_ key: String) -> String? {
        guard let safe = Self.sanitizeMetaKey(key) else { return nil }
        return readMetaDict()[safe]
    }

    func writeMeta(_ key: String, value: String) throws {
        guard let safe = Self.sanitizeMetaKey(key) else {
            throw NSError(domain: "GameBuilderWorldsStore", code: 3, userInfo: [NSLocalizedDescriptionKey: "Invalid meta key"])
        }
        try ensureDirectory()
        var dict = readMetaDict()
        dict[safe] = value
        let data = try JSONSerialization.data(withJSONObject: dict, options: [.sortedKeys])
        try data.write(to: metaFileURL, options: .atomic)
    }
}

@MainActor
final class GameBuilderBridge: NSObject, WKScriptMessageHandler, UIDocumentPickerDelegate {
    static let handlerName = "oaGameBuilder"
    static let protocolVersion = GameBuilderWorldsStore.protocolVersion

    private let store: GameBuilderWorldsStore
    private weak var webView: WKWebView?
    private weak var presenter: UIViewController?
    private var pendingImportRequestID: String?

    init(store: GameBuilderWorldsStore = GameBuilderWorldsStore()) {
        self.store = store
        super.init()
    }

    func makeWeakHandler() -> WKScriptMessageHandler {
        WeakGameBuilderScriptMessageHandler(target: self)
    }

    func attach(to webView: WKWebView, presenter: UIViewController) {
        self.webView = webView
        self.presenter = presenter
    }

    /// Injects `window.__OPENAGENTS_GAMEBUILDER_HOST__` at document start for the main frame.
    func makeUserScript() -> WKUserScript {
        let proto = Self.protocolVersion
        let handler = Self.handlerName
        let source = """
        (function() {
          if (window.__OPENAGENTS_GAMEBUILDER_HOST__ && window.__OPENAGENTS_GAMEBUILDER_HOST__.platform === "ios") return;
          var seq = 0;
          var pending = Object.create(null);
          function b64FromBytes(bytes) {
            var arr = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
            var out = "";
            for (var i = 0; i < arr.length; i += 0x8000) {
              out += String.fromCharCode.apply(null, arr.subarray(i, Math.min(i + 0x8000, arr.length)));
            }
            return btoa(out);
          }
          function bytesFromB64(b64) {
            var bin = atob(b64);
            var out = new Uint8Array(bin.length);
            for (var i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
            return out;
          }
          function invoke(method, params) {
            return new Promise(function(resolve, reject) {
              var id = "gb_ios_" + (++seq);
              pending[id] = { resolve: resolve, reject: reject };
              try {
                window.webkit.messageHandlers["\(handler)"].postMessage({
                  id: id,
                  method: method,
                  params: params || {}
                });
              } catch (err) {
                delete pending[id];
                reject(err);
              }
            });
          }
          window.__oaGameBuilderRecv = function(envelope) {
            if (!envelope || !envelope.id) return;
            var entry = pending[envelope.id];
            if (!entry) return;
            delete pending[envelope.id];
            if (envelope.ok) {
              entry.resolve(envelope.result);
            } else {
              entry.reject(new Error(envelope.error || "GameBuilder iOS bridge error"));
            }
          };
          window.__OPENAGENTS_GAMEBUILDER_HOST__ = Object.freeze({
            platform: "ios",
            protocolVersion: \(proto),
            shareInvite: function(payload) {
              return invoke("shareInvite", payload || {});
            },
            exportWorldZip: function(filename, bytes) {
              return invoke("exportWorldZip", {
                filename: String(filename || "world.e3dworld.zip"),
                bytesBase64: b64FromBytes(bytes)
              });
            },
            importWorldZip: function() {
              return invoke("importWorldZip", {}).then(function(res) {
                if (!res || !res.bytesBase64) return null;
                return {
                  filename: res.filename || "world.e3dworld.zip",
                  bytes: bytesFromB64(res.bytesBase64)
                };
              });
            },
            storage: Object.freeze({
              readWorld: function(worldId) {
                return invoke("storage.readWorld", { worldId: String(worldId || "") });
              },
              writeWorld: function(worldId, json) {
                return invoke("storage.writeWorld", { worldId: String(worldId || ""), json: String(json || "") }).then(function() {});
              },
              listWorldIds: function() {
                return invoke("storage.listWorldIds", {});
              },
              deleteWorld: function(worldId) {
                return invoke("storage.deleteWorld", { worldId: String(worldId || "") });
              },
              readMeta: function(key) {
                return invoke("storage.readMeta", { key: String(key || "") });
              },
              writeMeta: function(key, value) {
                return invoke("storage.writeMeta", { key: String(key || ""), value: String(value || "") }).then(function() {});
              }
            })
          });
        })();
        """
        return WKUserScript(source: source, injectionTime: .atDocumentStart, forMainFrameOnly: true)
    }

    // MARK: - WKScriptMessageHandler

    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
        guard message.name == Self.handlerName else { return }
        guard message.frameInfo.isMainFrame,
              let url = message.frameInfo.request.url,
              (url.scheme ?? "").lowercased() == "openagents",
              (url.host ?? "").lowercased() == "app" else {
            return
        }
        guard let body = message.body as? [String: Any],
              let id = body["id"] as? String,
              let method = body["method"] as? String else {
            return
        }
        let params = body["params"] as? [String: Any] ?? [:]

        switch method {
        case "shareInvite":
            handleShareInvite(id: id, params: params)
        case "exportWorldZip":
            handleExportWorldZip(id: id, params: params)
        case "importWorldZip":
            handleImportWorldZip(id: id)
        case "storage.readWorld":
            let worldID = params["worldId"] as? String ?? ""
            let result = store.readWorld(worldID)
            sendReply(id: id, ok: true, result: result ?? NSNull())
        case "storage.writeWorld":
            let worldID = params["worldId"] as? String ?? ""
            let json = params["json"] as? String ?? ""
            do {
                try store.writeWorld(worldID, json: json)
                sendReply(id: id, ok: true, result: ["ok": true])
            } catch {
                sendReply(id: id, ok: false, error: error.localizedDescription)
            }
        case "storage.listWorldIds":
            sendReply(id: id, ok: true, result: store.listWorldIDs())
        case "storage.deleteWorld":
            let worldID = params["worldId"] as? String ?? ""
            sendReply(id: id, ok: true, result: store.deleteWorld(worldID))
        case "storage.readMeta":
            let key = params["key"] as? String ?? ""
            let value = store.readMeta(key)
            sendReply(id: id, ok: true, result: value ?? NSNull())
        case "storage.writeMeta":
            let key = params["key"] as? String ?? ""
            let value = params["value"] as? String ?? ""
            do {
                try store.writeMeta(key, value: value)
                sendReply(id: id, ok: true, result: ["ok": true])
            } catch {
                sendReply(id: id, ok: false, error: error.localizedDescription)
            }
        default:
            sendReply(id: id, ok: false, error: "Unknown GameBuilder bridge method: \(method)")
        }
    }

    private func handleShareInvite(id: String, params: [String: Any]) {
        let title = (params["title"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        let text = (params["text"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        let urlStr = (params["url"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""

        var items: [Any] = []
        if !text.isEmpty {
            items.append(text)
        } else if !title.isEmpty {
            items.append(title)
        }
        if let url = URL(string: urlStr), !urlStr.isEmpty {
            items.append(url)
        }
        guard !items.isEmpty else {
            sendReply(id: id, ok: true, result: ["ok": false, "method": "native", "error": "Empty invite"])
            return
        }
        guard let presenter = resolvePresenter() else {
            if !urlStr.isEmpty {
                UIPasteboard.general.string = urlStr
            }
            sendReply(id: id, ok: true, result: ["ok": true, "method": "native"])
            return
        }

        let sheet = UIActivityViewController(activityItems: items, applicationActivities: nil)
        configurePopover(for: sheet, on: presenter)
        sheet.completionWithItemsHandler = { [weak self] _, completed, _, err in
            Task { @MainActor in
                if let err {
                    self?.sendReply(id: id, ok: true, result: ["ok": false, "method": "native", "error": err.localizedDescription])
                } else {
                    self?.sendReply(id: id, ok: true, result: ["ok": completed, "method": "native", "cancelled": !completed])
                }
            }
        }
        presenter.present(sheet, animated: true)
    }

    private func handleExportWorldZip(id: String, params: [String: Any]) {
        let rawName = (params["filename"] as? String) ?? "world.e3dworld.zip"
        let b64 = (params["bytesBase64"] as? String) ?? ""
        guard let data = Data(base64Encoded: b64), !data.isEmpty else {
            sendReply(id: id, ok: true, result: ["ok": false, "method": "native", "error": "Invalid zip payload"])
            return
        }

        let safeBase = URL(fileURLWithPath: rawName).lastPathComponent
            .replacingOccurrences(of: "[^A-Za-z0-9._-]+", with: "-", options: .regularExpression)
        let finalName = safeBase.hasSuffix(".e3dworld.zip") ? safeBase : "\(safeBase).e3dworld.zip"
        let exportDir = FileManager.default.temporaryDirectory.appendingPathComponent("GameBuilderExports", isDirectory: true)
        do {
            try FileManager.default.createDirectory(at: exportDir, withIntermediateDirectories: true)
            let fileURL = exportDir.appendingPathComponent(finalName)
            try data.write(to: fileURL, options: .atomic)
            guard let presenter = resolvePresenter() else {
                sendReply(id: id, ok: true, result: ["ok": true, "method": "native", "filePath": fileURL.path])
                return
            }
            let sheet = UIActivityViewController(activityItems: [fileURL], applicationActivities: nil)
            configurePopover(for: sheet, on: presenter)
            sheet.completionWithItemsHandler = { [weak self] _, completed, _, err in
                Task { @MainActor in
                    if let err {
                        self?.sendReply(id: id, ok: true, result: ["ok": false, "method": "native", "error": err.localizedDescription])
                    } else {
                        self?.sendReply(id: id, ok: true, result: [
                            "ok": completed,
                            "method": "native",
                            "cancelled": !completed,
                            "filePath": fileURL.path
                        ])
                    }
                }
            }
            presenter.present(sheet, animated: true)
        } catch {
            sendReply(id: id, ok: true, result: ["ok": false, "method": "native", "error": error.localizedDescription])
        }
    }

    private func handleImportWorldZip(id: String) {
        guard let presenter = resolvePresenter() else {
            sendReply(id: id, ok: true, result: NSNull())
            return
        }
        if let existing = pendingImportRequestID {
            sendReply(id: existing, ok: true, result: NSNull())
        }
        pendingImportRequestID = id
        let picker = UIDocumentPickerViewController(forOpeningContentTypes: [.zip], asCopy: true)
        picker.allowsMultipleSelection = false
        picker.delegate = self
        presenter.present(picker, animated: true)
    }

    // MARK: - UIDocumentPickerDelegate

    func documentPicker(_ controller: UIDocumentPickerViewController, didPickDocumentsAt urls: [URL]) {
        guard let requestID = pendingImportRequestID else { return }
        pendingImportRequestID = nil
        guard let url = urls.first, let data = try? Data(contentsOf: url), !data.isEmpty else {
            sendReply(id: requestID, ok: true, result: NSNull())
            return
        }
        sendReply(id: requestID, ok: true, result: [
            "filename": url.lastPathComponent,
            "bytesBase64": data.base64EncodedString()
        ])
    }

    func documentPickerWasCancelled(_ controller: UIDocumentPickerViewController) {
        guard let requestID = pendingImportRequestID else { return }
        pendingImportRequestID = nil
        sendReply(id: requestID, ok: true, result: NSNull())
    }

    // MARK: - Helpers

    private func resolvePresenter() -> UIViewController? {
        if let presenter, presenter.viewIfLoaded?.window != nil {
            return presenter
        }
        return UIApplication.shared.connectedScenes
            .compactMap { $0 as? UIWindowScene }
            .flatMap { $0.windows }
            .first(where: { $0.isKeyWindow })?
            .rootViewController
    }

    private func configurePopover(for controller: UIViewController, on presenter: UIViewController) {
        if let popover = controller.popoverPresentationController {
            popover.sourceView = presenter.view
            popover.sourceRect = CGRect(x: presenter.view.bounds.midX, y: presenter.view.bounds.midY, width: 1, height: 1)
            popover.permittedArrowDirections = []
        }
    }

    private func sendReply(id: String, ok: Bool, result: Any? = nil, error: String? = nil) {
        var envelope: [String: Any] = ["id": id, "ok": ok]
        if let result {
            envelope["result"] = result
        }
        if let error {
            envelope["error"] = error
        }
        guard let data = try? JSONSerialization.data(withJSONObject: envelope),
              let json = String(data: data, encoding: .utf8) else {
            return
        }
        webView?.evaluateJavaScript("window.__oaGameBuilderRecv && window.__oaGameBuilderRecv(\(json));")
    }
}
