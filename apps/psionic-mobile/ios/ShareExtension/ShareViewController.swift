import Foundation
import Security
import UIKit
import UniformTypeIdentifiers

private final class ShareNoRedirectSessionDelegate: NSObject, URLSessionTaskDelegate {
    func urlSession(
        _ session: URLSession,
        task: URLSessionTask,
        willPerformHTTPRedirection response: HTTPURLResponse,
        newRequest request: URLRequest,
        completionHandler: @escaping (URLRequest?) -> Void
    ) {
        completionHandler(nil)
    }
}

@MainActor
final class ShareViewController: UIViewController {
    private struct RemoteSessionOption {
        let id: String
        let title: String
    }

    private var pairedHosts: [StoredPairedHost] = []
    private var selectedHostIndex: Int = 0
    private var sessionOptions: [RemoteSessionOption] = []
    private var selectedSessionIndex: Int = 0 // 0 == New thread
    private var extractedAttachments: [PickedAttachmentRecord] = []
    private var extractedSharedText: String = ""
    private var submitting = false

    private let titleLabel = UILabel()
    private let summaryLabel = UILabel()
    private let hostButton = UIButton(type: .system)
    private let threadButton = UIButton(type: .system)
    private let noteField = UITextField()
    private let sendButton = UIButton(type: .system)
    private let cancelButton = UIButton(type: .system)
    private let statusLabel = UILabel()

    override func viewDidLoad() {
        super.viewDidLoad()
        overrideUserInterfaceStyle = .dark
        view.backgroundColor = .black

        pairedHosts = KeychainHostVault.shared.loadHosts()
        buildInterface()

        Task { @MainActor in
            await self.loadSharedItems()
            await self.refreshRecentSessionsForSelectedHost()
        }
    }

    private func buildInterface() {
        let card = UIView()
        card.translatesAutoresizingMaskIntoConstraints = false
        card.backgroundColor = UIColor(white: 0.05, alpha: 1.0)
        card.layer.cornerRadius = 14
        card.layer.borderWidth = 1
        card.layer.borderColor = UIColor(white: 0.2, alpha: 1.0).cgColor
        view.addSubview(card)

        titleLabel.text = "Psionic Code"
        titleLabel.font = .systemFont(ofSize: 18, weight: .semibold)
        titleLabel.textColor = .white

        cancelButton.setTitle("Cancel", for: .normal)
        cancelButton.setTitleColor(UIColor(white: 0.72, alpha: 1.0), for: .normal)
        cancelButton.titleLabel?.font = .systemFont(ofSize: 15, weight: .medium)
        cancelButton.addTarget(self, action: #selector(handleCancel), for: .touchUpInside)

        let headerRow = UIStackView(arrangedSubviews: [titleLabel, UIView(), cancelButton])
        headerRow.axis = .horizontal
        headerRow.alignment = .center

        summaryLabel.text = "Preparing shared items"
        summaryLabel.font = .systemFont(ofSize: 13, weight: .regular)
        summaryLabel.textColor = UIColor(white: 0.65, alpha: 1.0)
        summaryLabel.numberOfLines = 2

        configurePickerButton(hostButton, title: pairedHosts.first?.displayName ?? "No paired computer")
        hostButton.addTarget(self, action: #selector(cycleHost), for: .touchUpInside)

        configurePickerButton(threadButton, title: "New thread")
        threadButton.addTarget(self, action: #selector(cycleThread), for: .touchUpInside)

        noteField.placeholder = "Add note"
        noteField.textColor = .white
        noteField.font = .systemFont(ofSize: 15)
        noteField.backgroundColor = UIColor(white: 0.09, alpha: 1.0)
        noteField.layer.cornerRadius = 8
        noteField.layer.borderWidth = 1
        noteField.layer.borderColor = UIColor(white: 0.22, alpha: 1.0).cgColor
        noteField.leftView = UIView(frame: CGRect(x: 0, y: 0, width: 12, height: 1))
        noteField.leftViewMode = .always
        noteField.heightAnchor.constraint(equalToConstant: 42).isActive = true

        sendButton.setTitle("Send", for: .normal)
        sendButton.setTitleColor(.black, for: .normal)
        sendButton.backgroundColor = .white
        sendButton.titleLabel?.font = .systemFont(ofSize: 15, weight: .semibold)
        sendButton.layer.cornerRadius = 8
        sendButton.heightAnchor.constraint(equalToConstant: 44).isActive = true
        sendButton.isEnabled = !pairedHosts.isEmpty
        sendButton.alpha = pairedHosts.isEmpty ? 0.45 : 1.0
        sendButton.addTarget(self, action: #selector(handleSend), for: .touchUpInside)

        statusLabel.text = pairedHosts.isEmpty ? "Pair a computer in Psionic Code first" : ""
        statusLabel.font = .systemFont(ofSize: 12, weight: .regular)
        statusLabel.textColor = UIColor(white: 0.65, alpha: 1.0)
        statusLabel.numberOfLines = 2

        let stack = UIStackView(arrangedSubviews: [
            headerRow,
            summaryLabel,
            hostButton,
            threadButton,
            noteField,
            sendButton,
            statusLabel
        ])
        stack.translatesAutoresizingMaskIntoConstraints = false
        stack.axis = .vertical
        stack.spacing = 12
        card.addSubview(stack)

        NSLayoutConstraint.activate([
            card.leadingAnchor.constraint(equalTo: view.leadingAnchor, constant: 16),
            card.trailingAnchor.constraint(equalTo: view.trailingAnchor, constant: -16),
            card.centerYAnchor.constraint(equalTo: view.centerYAnchor),
            stack.topAnchor.constraint(equalTo: card.topAnchor, constant: 18),
            stack.leadingAnchor.constraint(equalTo: card.leadingAnchor, constant: 16),
            stack.trailingAnchor.constraint(equalTo: card.trailingAnchor, constant: -16),
            stack.bottomAnchor.constraint(equalTo: card.bottomAnchor, constant: -18)
        ])
    }

    private func configurePickerButton(_ button: UIButton, title: String) {
        button.setTitle(title, for: .normal)
        button.setTitleColor(.white, for: .normal)
        button.contentHorizontalAlignment = .left
        button.contentEdgeInsets = UIEdgeInsets(top: 10, left: 12, bottom: 10, right: 12)
        button.backgroundColor = UIColor(white: 0.09, alpha: 1.0)
        button.layer.cornerRadius = 8
        button.layer.borderWidth = 1
        button.layer.borderColor = UIColor(white: 0.22, alpha: 1.0).cgColor
    }

    @objc private func handleCancel() {
        extensionContext?.cancelRequest(
            withError: NSError(domain: "com.openagents.psioniccode.share", code: 0)
        )
    }

    @objc private func cycleHost() {
        guard pairedHosts.count > 1 else { return }
        selectedHostIndex = (selectedHostIndex + 1) % pairedHosts.count
        selectedSessionIndex = 0
        hostButton.setTitle(pairedHosts[selectedHostIndex].displayName, for: .normal)
        threadButton.setTitle("New thread", for: .normal)
        Task { @MainActor in
            await self.refreshRecentSessionsForSelectedHost()
        }
    }

    @objc private func cycleThread() {
        let total = 1 + sessionOptions.count
        selectedSessionIndex = (selectedSessionIndex + 1) % total
        if selectedSessionIndex == 0 {
            threadButton.setTitle("New thread", for: .normal)
        } else {
            let sess = sessionOptions[selectedSessionIndex - 1]
            threadButton.setTitle(sess.title, for: .normal)
        }
    }

    @objc private func handleSend() {
        guard !submitting, selectedHostIndex < pairedHosts.count else { return }
        submitting = true
        sendButton.isEnabled = false
        sendButton.setTitle("Sending", for: .normal)

        let host = pairedHosts[selectedHostIndex]
        let note = (noteField.text ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        let combinedText = [note, extractedSharedText]
            .filter { !$0.isEmpty }
            .joined(separator: "\n\n")
        let finalPrompt = combinedText.isEmpty
            ? (extractedAttachments.isEmpty ? "Shared from iOS" : "Attached \(extractedAttachments.count) file(s)")
            : combinedText

        let nowMs = Int64(Date().timeIntervalSince1970 * 1000.0)
        let isNew = selectedSessionIndex == 0
        let sessionId = isNew
            ? PendingShareQueueStore.mintSortableId(prefix: "ses", nowMs: nowMs)
            : sessionOptions[selectedSessionIndex - 1].id
        let msgId = PendingShareQueueStore.mintSortableId(prefix: "msg", nowMs: nowMs)
        let shareRecord = PendingShareRecord(
            shareId: "shr_\(msgId)",
            hostId: host.hostId,
            sessionId: sessionId,
            clientMessageId: msgId,
            isNewSession: isNew,
            sessionTitle: String(finalPrompt.prefix(48)),
            prompt: finalPrompt,
            attachments: extractedAttachments,
            createdAtMs: nowMs
        )

        Task { @MainActor in
            let deliveredOnline = await Self.tryDeliverShareWithinDeadline(
                host: host,
                share: shareRecord,
                deadlineSec: 3.5
            )
            if !deliveredOnline {
                _ = try? PendingShareQueueStore.stagePendingShare(shareRecord)
                self.statusLabel.text = "Queued for Send Later"
            }
            self.extensionContext?.completeRequest(returningItems: nil)
        }
    }

    private func loadSharedItems() async {
        guard let items = extensionContext?.inputItems as? [NSExtensionItem] else { return }
        var attachments: [PickedAttachmentRecord] = []
        var textParts: [String] = []

        for extItem in items {
            for provider in extItem.attachments ?? [] {
                if attachments.count < 8 && provider.hasItemConformingToTypeIdentifier(UTType.image.identifier) {
                    if let raw = await Self.loadData(provider, typeId: UTType.image.identifier),
                       let norm = AttachmentMediaNormalizer.normalizeImageData(
                           raw,
                           fileName: (provider.suggestedName ?? "shared") + ".jpg"
                       )
                    {
                        attachments.append(norm)
                        continue
                    }
                }
                if attachments.count < 8 && provider.hasItemConformingToTypeIdentifier(UTType.pdf.identifier) {
                    if let raw = await Self.loadData(provider, typeId: UTType.pdf.identifier),
                       let norm = AttachmentMediaNormalizer.normalizeFileData(
                           raw,
                           fileName: (provider.suggestedName ?? "document") + ".pdf",
                           explicitMimeType: "application/pdf"
                       )
                    {
                        attachments.append(norm)
                        continue
                    }
                }
                if provider.hasItemConformingToTypeIdentifier(UTType.url.identifier) {
                    if let urlStr = await Self.loadUrlString(provider) {
                        textParts.append(urlStr)
                        continue
                    }
                }
                if provider.hasItemConformingToTypeIdentifier(UTType.plainText.identifier) {
                    if let text = await Self.loadText(provider) {
                        textParts.append(text)
                    }
                }
            }
        }

        extractedAttachments = attachments
        extractedSharedText = textParts.joined(separator: "\n")
        if !attachments.isEmpty {
            summaryLabel.text = "\(attachments.count) attachment(s) ready"
        } else if !extractedSharedText.isEmpty {
            summaryLabel.text = String(extractedSharedText.prefix(80))
        } else {
            summaryLabel.text = "Ready to share"
        }
    }

    private func refreshRecentSessionsForSelectedHost() async {
        guard selectedHostIndex < pairedHosts.count else { return }
        let host = pairedHosts[selectedHostIndex]
        let cfg = URLSessionConfiguration.ephemeral
        cfg.timeoutIntervalForRequest = 2.0
        cfg.timeoutIntervalForResource = 2.5
        let session = URLSession(configuration: cfg, delegate: ShareNoRedirectSessionDelegate(), delegateQueue: nil)
        defer { session.finishTasksAndInvalidate() }

        var verifiedBase: String?
        for cand in host.candidateUrls {
            if let okBase = await Self.verifyCandidateHostProof(session: session, host: host, candidate: cand) {
                verifiedBase = okBase
                break
            }
        }
        guard let base = verifiedBase,
              let url = URL(string: "\(base)/api/session")
        else { return }

        var req = URLRequest(url: url)
        req.httpMethod = "GET"
        req.timeoutInterval = 2.0
        req.setValue("Bearer \(host.sessionToken)", forHTTPHeaderField: "Authorization")
        req.setValue("application/json", forHTTPHeaderField: "Accept")

        guard let (data, resp) = try? await session.data(for: req),
              let http = resp as? HTTPURLResponse,
              http.statusCode == 200,
              let json = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any],
              let rawSessions = json["sessions"] as? [[String: Any]]
        else { return }

        sessionOptions = rawSessions.prefix(8).compactMap { row in
            guard let id = row["id"] as? String, !id.isEmpty else { return nil }
            let title = (row["title"] as? String) ?? "Thread"
            return RemoteSessionOption(id: id, title: title)
        }
    }

    private nonisolated static func tryDeliverShareWithinDeadline(
        host: StoredPairedHost,
        share: PendingShareRecord,
        deadlineSec: TimeInterval
    ) async -> Bool {
        await withTaskGroup(of: Bool.self) { group in
            group.addTask {
                await deliverShareOnline(host: host, share: share)
            }
            group.addTask {
                try? await Task.sleep(nanoseconds: UInt64(deadlineSec * 1_000_000_000))
                return false
            }
            let first = await group.next() ?? false
            group.cancelAll()
            return first
        }
    }

    private nonisolated static let ed25519SpkiPrefix: [UInt8] = [
        0x30, 0x2a, 0x30, 0x05, 0x06, 0x03, 0x2b, 0x65, 0x70, 0x03, 0x21, 0x00
    ]

    private nonisolated static func decodeBase64Url(_ input: String) -> Data? {
        var b64 = input
            .replacingOccurrences(of: "-", with: "+")
            .replacingOccurrences(of: "_", with: "/")
        let rem = b64.count % 4
        if rem > 0 {
            b64 += String(repeating: "=", count: 4 - rem)
        }
        return Data(base64Encoded: b64)
    }

    private nonisolated static func extractEd25519Raw32(_ spkiOrRawB64Url: String) -> [UInt8]? {
        guard let data = decodeBase64Url(spkiOrRawB64Url) else { return nil }
        let bytes = [UInt8](data)
        if bytes.count == 44 && Array(bytes.prefix(12)) == ed25519SpkiPrefix {
            return Array(bytes[12..<44])
        }
        if bytes.count == 32 {
            return bytes
        }
        return nil
    }

    private nonisolated static func mintChallengeNonce() -> String {
        var bytes = [UInt8](repeating: 0, count: 18)
        _ = SecRandomCopyBytes(kSecRandomDefault, bytes.count, &bytes)
        return Data(bytes).base64EncodedString()
            .replacingOccurrences(of: "+", with: "-")
            .replacingOccurrences(of: "/", with: "_")
            .replacingOccurrences(of: "=", with: "")
    }

    nonisolated static func verifyHostProofHeader(
        routeKind: String,
        pinnedHostKey: String?,
        expectedServerId: String,
        actualServerId: String,
        expectedChallenge: String,
        hostProofHeader: String?,
        nowUnixSec: Int64 = Int64(Date().timeIntervalSince1970)
    ) -> Bool {
        let routeIsRemote = (routeKind == "blind_tunnel" || routeKind == "custom")
        let serverMatches = !expectedServerId.isEmpty && actualServerId == expectedServerId
        let trimmedPinned = pinnedHostKey?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        let hasPinnedKey = !trimmedPinned.isEmpty
        if !routeIsRemote && !hasPinnedKey {
            return pmc_bridge_verify_host_proof(false, false, nil, 0, nil, 0, nil, 0, serverMatches, 0)
        }
        let pkBytes = hasPinnedKey ? (extractEd25519Raw32(trimmedPinned) ?? []) : []
        let rawProof = hostProofHeader?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        let parts = rawProof.split(separator: ".", omittingEmptySubsequences: false).map(String.init)
        guard parts.count == 3,
              let tsSec = Int64(parts[0]),
              parts[1] == expectedChallenge,
              let sigData = decodeBase64Url(parts[2])
        else {
            return pkBytes.withUnsafeBufferPointer { pkPtr in
                pmc_bridge_verify_host_proof(
                    routeIsRemote,
                    hasPinnedKey,
                    pkPtr.baseAddress,
                    Int64(pkBytes.count),
                    nil,
                    0,
                    nil,
                    0,
                    serverMatches,
                    0
                )
            }
        }
        let proofAgeSec = nowUnixSec - tsSec
        let msgBytes = [UInt8]("psionic-host-proof-v1:\(actualServerId):\(tsSec):\(expectedChallenge)".utf8)
        let sigBytes = [UInt8](sigData)
        return pkBytes.withUnsafeBufferPointer { pkPtr in
            msgBytes.withUnsafeBufferPointer { msgPtr in
                sigBytes.withUnsafeBufferPointer { sigPtr in
                    pmc_bridge_verify_host_proof(
                        routeIsRemote,
                        hasPinnedKey,
                        pkPtr.baseAddress,
                        Int64(pkBytes.count),
                        msgPtr.baseAddress,
                        Int64(msgBytes.count),
                        sigPtr.baseAddress,
                        Int64(sigBytes.count),
                        serverMatches,
                        proofAgeSec
                    )
                }
            }
        }
    }

    private nonisolated static func verifyCandidateHostProof(
        session: URLSession,
        host: StoredPairedHost,
        candidate: CandidateUrlRecord
    ) async -> String? {
        let base = candidate.url.trimmingCharacters(in: CharacterSet(charactersIn: "/"))
        guard base.withCString({ pmc_bridge_admit_candidate_url($0) }),
              let healthUrl = URL(string: "\(base)/api/health")
        else {
            return nil
        }
        let challenge = mintChallengeNonce()
        var healthReq = URLRequest(url: healthUrl)
        healthReq.httpMethod = "GET"
        healthReq.timeoutInterval = 2.0
        healthReq.setValue("application/json", forHTTPHeaderField: "Accept")
        healthReq.setValue(challenge, forHTTPHeaderField: "X-Psionic-Challenge")
        // Deliberately NO Authorization bearer header on pre-auth host-proof probe!
        guard let (hData, hResp) = try? await session.data(for: healthReq),
              let hHttp = hResp as? HTTPURLResponse,
              hHttp.statusCode == 200,
              let hJson = (try? JSONSerialization.jsonObject(with: hData)) as? [String: Any],
              let actualServerId = hJson["id"] as? String
        else {
            return nil
        }
        let proofHeader = hHttp.value(forHTTPHeaderField: "X-Psionic-Host-Proof")
        guard verifyHostProofHeader(
            routeKind: candidate.kind,
            pinnedHostKey: host.pinnedHostKey,
            expectedServerId: host.hostId,
            actualServerId: actualServerId,
            expectedChallenge: challenge,
            hostProofHeader: proofHeader
        ) else {
            return nil
        }
        return base
    }

    private nonisolated static func deliverShareOnline(
        host: StoredPairedHost,
        share: PendingShareRecord
    ) async -> Bool {
        let cfg = URLSessionConfiguration.ephemeral
        cfg.timeoutIntervalForRequest = 3.2
        cfg.timeoutIntervalForResource = 3.5
        let session = URLSession(configuration: cfg, delegate: ShareNoRedirectSessionDelegate(), delegateQueue: nil)
        defer { session.finishTasksAndInvalidate() }

        for cand in host.candidateUrls {
            guard let base = await verifyCandidateHostProof(
                session: session,
                host: host,
                candidate: cand
            ) else {
                continue
            }
            if share.isNewSession {
                guard let createUrl = URL(string: "\(base)/api/session") else { continue }
                var createReq = URLRequest(url: createUrl)
                createReq.httpMethod = "POST"
                createReq.setValue("Bearer \(host.sessionToken)", forHTTPHeaderField: "Authorization")
                createReq.setValue("application/json", forHTTPHeaderField: "Content-Type")
                let createBody: [String: Any] = [
                    "sessionID": share.sessionId,
                    "title": share.sessionTitle ?? "Shared thread"
                ]
                createReq.httpBody = try? JSONSerialization.data(withJSONObject: createBody)
                guard let (_, cResp) = try? await session.data(for: createReq),
                      let cHttp = cResp as? HTTPURLResponse,
                      (200..<300).contains(cHttp.statusCode)
                else { continue }
            }

            var uploadedImages: [[String: Any]] = []
            var contextPaths: [String] = []
            var uploadFailed = false
            for att in share.attachments {
                guard let upUrl = URL(string: "\(base)/api/session/\(share.sessionId)/upload") else {
                    uploadFailed = true
                    break
                }
                var upReq = URLRequest(url: upUrl)
                upReq.httpMethod = "POST"
                upReq.setValue("Bearer \(host.sessionToken)", forHTTPHeaderField: "Authorization")
                upReq.setValue("application/json", forHTTPHeaderField: "Content-Type")
                var upBody: [String: Any] = [
                    "fileName": att.fileName,
                    "mediaType": att.mediaType,
                    "base64Data": att.base64Data
                ]
                if let w = att.width { upBody["width"] = w }
                if let h = att.height { upBody["height"] = h }
                upReq.httpBody = try? JSONSerialization.data(withJSONObject: upBody)
                guard let (uData, uResp) = try? await session.data(for: upReq),
                      let uHttp = uResp as? HTTPURLResponse,
                      uHttp.statusCode == 200,
                      let uJson = (try? JSONSerialization.jsonObject(with: uData)) as? [String: Any],
                      let attObj = uJson["attachment"] as? [String: Any]
                else {
                    uploadFailed = true
                    break
                }
                if let imgObj = attObj["image"] as? [String: Any] {
                    uploadedImages.append(imgObj)
                } else if let stored = attObj["storedPath"] as? String {
                    contextPaths.append(stored)
                }
            }
            if uploadFailed { continue }

            guard let promptUrl = URL(string: "\(base)/api/session/\(share.sessionId)/prompt") else {
                continue
            }
            var promptReq = URLRequest(url: promptUrl)
            promptReq.httpMethod = "POST"
            promptReq.setValue("Bearer \(host.sessionToken)", forHTTPHeaderField: "Authorization")
            promptReq.setValue("application/json", forHTTPHeaderField: "Content-Type")
            let promptText = contextPaths.isEmpty
                ? share.prompt
                : "\(share.prompt)\n\nAttached files:\n" + contextPaths.map { "- \($0)" }.joined(separator: "\n")
            var promptBody: [String: Any] = [
                "prompt": promptText,
                "clientMessageId": share.clientMessageId,
                "metadata": [
                    "clientMessageId": share.clientMessageId,
                    "source": "psionic-mobile-share"
                ]
            ]
            if !uploadedImages.isEmpty {
                promptBody["images"] = uploadedImages
            }
            promptReq.httpBody = try? JSONSerialization.data(withJSONObject: promptBody)
            if let (_, pResp) = try? await session.data(for: promptReq),
               let pHttp = pResp as? HTTPURLResponse,
               (200..<300).contains(pHttp.statusCode)
            {
                return true
            }
        }
        return false
    }

    private nonisolated static func loadData(_ provider: NSItemProvider, typeId: String) async -> Data? {
        await withCheckedContinuation { cont in
            provider.loadDataRepresentation(forTypeIdentifier: typeId) { data, _ in
                cont.resume(returning: data)
            }
        }
    }

    private nonisolated static func loadUrlString(_ provider: NSItemProvider) async -> String? {
        await withCheckedContinuation { cont in
            provider.loadItem(forTypeIdentifier: UTType.url.identifier, options: nil) { item, _ in
                if let url = item as? URL {
                    cont.resume(returning: url.absoluteString)
                } else if let data = item as? Data, let str = String(data: data, encoding: .utf8) {
                    cont.resume(returning: str)
                } else {
                    cont.resume(returning: nil)
                }
            }
        }
    }

    private nonisolated static func loadText(_ provider: NSItemProvider) async -> String? {
        await withCheckedContinuation { cont in
            provider.loadItem(forTypeIdentifier: UTType.plainText.identifier, options: nil) { item, _ in
                if let str = item as? String {
                    cont.resume(returning: str)
                } else if let data = item as? Data, let str = String(data: data, encoding: .utf8) {
                    cont.resume(returning: str)
                } else {
                    cont.resume(returning: nil)
                }
            }
        }
    }
}
