import Foundation
import UIKit
import WebKit

/// Symmetric JSON-RPC bridge (`oa.psionic.mobile.v1`) between `@openagentsinc/ui`
/// in `WKWebView` and `#authority` Coax C11 (`pmc_bridge_*`).
@MainActor
final class MobileBridgeHost: NSObject, WKScriptMessageHandler {
    static let channelName = "psionicMobile"
    weak var webView: WKWebView?
    private(set) var markedInteractive = false

    func userContentController(
        _ userContentController: WKUserContentController,
        didReceive message: WKScriptMessage
    ) {
        guard message.name == Self.channelName,
              let body = message.body as? [String: Any],
              let callId = body["id"] as? String,
              let method = body["method"] as? String
        else {
            return
        }

        let admitted = method.withCString { pmc_bridge_admit_rpc($0) }
        guard admitted else {
            sendReply(id: callId, ok: false, result: nil, error: "Forbidden RPC method: \(method)")
            return
        }

        let params = (body["params"] as? [String: Any]) ?? [:]

        switch method {
        case "boot.getInitSnapshot":
            sendReply(
                id: callId,
                ok: true,
                result: Self.makeInitSnapshot(delivery: "embedded"),
                error: nil
            )
        case "boot.markInteractive":
            markedInteractive = true
            sendReply(id: callId, ok: true, result: ["ok": true], error: nil)
        case "core.ping":
            let rawSeq = (params["seq"] as? NSNumber)?.int64Value ?? 0
            let nextSeq = pmc_bridge_ping_ack(rawSeq)
            if nextSeq < 0 {
                sendReply(id: callId, ok: false, result: nil, error: "Coax sequence out of bounds")
            } else {
                sendReply(
                    id: callId,
                    ok: true,
                    result: [
                        "seq": nextSeq,
                        "source": "coax-c11"
                    ],
                    error: nil
                )
            }
        case "device.haptic":
            let generator = UIImpactFeedbackGenerator(style: .light)
            generator.impactOccurred()
            sendReply(id: callId, ok: true, result: ["ok": true], error: nil)
        default:
            sendReply(id: callId, ok: false, result: nil, error: "Unhandled RPC method: \(method)")
        }
    }

    static func makeInitSnapshot(delivery: String) -> [String: Any] {
        let version = (Bundle.main.infoDictionary?["CFBundleShortVersionString"] as? String) ?? "0.1.0"
        let build = (Bundle.main.infoDictionary?["CFBundleVersion"] as? String) ?? "1"
        return [
            "schema": String(cString: pmc_bridge_schema_id()),
            "os": "ios",
            "appVersion": version,
            "buildNumber": build,
            "delivery": delivery,
            "initialSeq": 1
        ]
    }

    private func sendReply(id: String, ok: Bool, result: Any?, error: String?) {
        var payload: [String: Any] = [
            "id": id,
            "ok": ok
        ]
        if let result {
            payload["result"] = result
        }
        if let error {
            payload["error"] = error
        }
        guard let data = try? JSONSerialization.data(withJSONObject: payload, options: []),
              let json = String(data: data, encoding: .utf8)
        else {
            return
        }
        webView?.evaluateJavaScript(
            "window.__psionicMobileRecv && window.__psionicMobileRecv(\(json));",
            completionHandler: nil
        )
    }
}
