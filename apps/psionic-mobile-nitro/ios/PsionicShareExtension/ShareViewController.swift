import CoreGraphics
import Foundation
import ImageIO
import UIKit
import UniformTypeIdentifiers

/// Pure-OLED Share Extension for Psionic Code (`com.openagents.psioniccode.ShareExtension`).
///
/// Extracts shared text, URLs (up to 4), images (up to 8), and files (up to 8), strips EXIF GPS
/// and location metadata from every image via `ImageIO` before copying into the shared App Group
/// `incoming-shares/` container, and lets the user either queue offline (`Send Later`) or hand off
/// directly to the host app (`Open in Psionic Code` -> `psionic://share`).
final class ShareViewController: UIViewController {
  // MARK: - Constants

  private enum Store {
    static let appGroupId = "group.com.openagents.psioniccode"
    static let incomingSharesFolder = "incoming-shares"
    static let queueDefaultsKey = "psi.incomingShare.queue"
    static let payloadsDefaultsKey = "psi.incomingShare.payloads"
    static let stagedDefaultsKey = "psi.incomingShare.staged"
    static let hostShareURL = URL(string: "psionic://share")!

    static let maxWebURLs = 4
    static let maxImages = 8
    static let maxFiles = 8
    static let maxQueuedBatches = 50
  }

  private enum Palette {
    static let background = UIColor.black
    static let surface = UIColor(red: 11 / 255, green: 13 / 255, blue: 16 / 255, alpha: 1)
    static let surfaceElevated = UIColor(red: 18 / 255, green: 22 / 255, blue: 28 / 255, alpha: 1)
    static let border = UIColor(red: 30 / 255, green: 36 / 255, blue: 45 / 255, alpha: 1)
    static let cyan = UIColor(red: 34 / 255, green: 211 / 255, blue: 238 / 255, alpha: 1)
    static let cyanSurface = UIColor(red: 20 / 255, green: 38 / 255, blue: 50 / 255, alpha: 1)
    static let amber = UIColor(red: 251 / 255, green: 191 / 255, blue: 36 / 255, alpha: 1)
    static let textPrimary = UIColor.white
    static let textSecondary = UIColor(red: 148 / 255, green: 163 / 255, blue: 184 / 255, alpha: 1)
    static let textMuted = UIColor(red: 100 / 255, green: 116 / 255, blue: 139 / 255, alpha: 1)
  }

  private struct ExtractedItem {
    let shareType: String // "text" | "url" | "image" | "file"
    let value: String
    let mimeType: String
    let originalName: String
    let sizeBytes: Int64
    let thumbnail: UIImage?
    let gpsStripped: Bool

    func toPayloadDictionary() -> [String: Any] {
      [
        "shareType": shareType,
        "value": value,
        "mimeType": mimeType,
        "originalName": originalName,
        "sizeBytes": sizeBytes,
        "gpsStripped": gpsStripped,
      ]
    }
  }

  // MARK: - State

  private var extractedItems: [ExtractedItem] = []
  private var isLoadingItems = true
  private var isCommitting = false

  // MARK: - UI Elements

  private let headerStack = UIStackView()
  private let cancelButton = UIButton(type: .system)
  private let titleLabel = UILabel()
  private let badgeLabel = UILabel()

  private let scrollView = UIScrollView()
  private let contentStack = UIStackView()

  private let loadingIndicator = UIActivityIndicatorView(style: .medium)
  private let statusLabel = UILabel()
  private let previewStack = UIStackView()

  private let noteHeaderLabel = UILabel()
  private let noteTextView = UITextView()
  private let notePlaceholderLabel = UILabel()

  private let privacyFootnoteLabel = UILabel()

  private let footerStack = UIStackView()
  private let sendLaterButton = UIButton(type: .system)
  private let openAppButton = UIButton(type: .system)

  // MARK: - Lifecycle

  override func viewDidLoad() {
    super.viewDidLoad()
    overrideUserInterfaceStyle = .dark
    view.backgroundColor = Palette.background

    buildUI()
    loadSharedAttachments()
  }

  // MARK: - UI Construction

  private func buildUI() {
    // Header
    cancelButton.setTitle("Cancel", for: .normal)
    cancelButton.setTitleColor(Palette.textSecondary, for: .normal)
    cancelButton.titleLabel?.font = .systemFont(ofSize: 15, weight: .medium)
    cancelButton.addTarget(self, action: #selector(handleCancel), for: .touchUpInside)

    titleLabel.text = "Psionic Code"
    titleLabel.textColor = Palette.textPrimary
    titleLabel.font = .systemFont(ofSize: 17, weight: .bold)
    titleLabel.textAlignment = .center

    badgeLabel.text = "SHARE"
    badgeLabel.textColor = Palette.cyan
    badgeLabel.font = .monospacedSystemFont(ofSize: 11, weight: .bold)
    badgeLabel.textAlignment = .right

    headerStack.axis = .horizontal
    headerStack.alignment = .center
    headerStack.distribution = .equalCentering
    headerStack.translatesAutoresizingMaskIntoConstraints = false
    headerStack.addArrangedSubview(cancelButton)
    headerStack.addArrangedSubview(titleLabel)
    headerStack.addArrangedSubview(badgeLabel)

    let divider = UIView()
    divider.backgroundColor = Palette.border
    divider.translatesAutoresizingMaskIntoConstraints = false

    // Scrollable body
    scrollView.translatesAutoresizingMaskIntoConstraints = false
    scrollView.alwaysBounceVertical = true
    scrollView.keyboardDismissMode = .interactive

    contentStack.axis = .vertical
    contentStack.spacing = 14
    contentStack.translatesAutoresizingMaskIntoConstraints = false
    scrollView.addSubview(contentStack)

    // Loading & status row
    loadingIndicator.color = Palette.cyan
    loadingIndicator.hidesWhenStopped = true
    loadingIndicator.startAnimating()

    statusLabel.text = "Preparing shared items..."
    statusLabel.textColor = Palette.textSecondary
    statusLabel.font = .systemFont(ofSize: 13, weight: .medium)
    statusLabel.numberOfLines = 0

    let statusRow = UIStackView(arrangedSubviews: [loadingIndicator, statusLabel])
    statusRow.axis = .horizontal
    statusRow.spacing = 8
    statusRow.alignment = .center
    contentStack.addArrangedSubview(statusRow)

    // Preview cards container
    previewStack.axis = .vertical
    previewStack.spacing = 8
    contentStack.addArrangedSubview(previewStack)

    // Optional prompt note
    noteHeaderLabel.text = "PROMPT NOTE (OPTIONAL)"
    noteHeaderLabel.textColor = Palette.textMuted
    noteHeaderLabel.font = .monospacedSystemFont(ofSize: 11, weight: .semibold)
    contentStack.addArrangedSubview(noteHeaderLabel)

    noteTextView.backgroundColor = Palette.surface
    noteTextView.textColor = Palette.textPrimary
    noteTextView.tintColor = Palette.cyan
    noteTextView.font = .systemFont(ofSize: 15, weight: .regular)
    noteTextView.layer.cornerRadius = 12
    noteTextView.layer.borderWidth = 1
    noteTextView.layer.borderColor = Palette.border.cgColor
    noteTextView.textContainerInset = UIEdgeInsets(top: 12, left: 10, bottom: 12, right: 10)
    noteTextView.isScrollEnabled = true
    noteTextView.delegate = self
    noteTextView.translatesAutoresizingMaskIntoConstraints = false
    noteTextView.heightAnchor.constraint(equalToConstant: 92).isActive = true

    notePlaceholderLabel.text = "Add instructions for your agent..."
    notePlaceholderLabel.textColor = Palette.textMuted
    notePlaceholderLabel.font = .systemFont(ofSize: 15, weight: .regular)
    notePlaceholderLabel.translatesAutoresizingMaskIntoConstraints = false
    noteTextView.addSubview(notePlaceholderLabel)
    NSLayoutConstraint.activate([
      notePlaceholderLabel.topAnchor.constraint(equalTo: noteTextView.topAnchor, constant: 12),
      notePlaceholderLabel.leadingAnchor.constraint(equalTo: noteTextView.leadingAnchor, constant: 15),
      notePlaceholderLabel.trailingAnchor.constraint(equalTo: noteTextView.trailingAnchor, constant: -12),
    ])
    contentStack.addArrangedSubview(noteTextView)

    privacyFootnoteLabel.text = "Shared images are re-encoded locally with EXIF GPS metadata removed."
    privacyFootnoteLabel.textColor = Palette.textMuted
    privacyFootnoteLabel.font = .systemFont(ofSize: 12, weight: .regular)
    privacyFootnoteLabel.numberOfLines = 0
    contentStack.addArrangedSubview(privacyFootnoteLabel)

    // Footer action buttons
    sendLaterButton.setTitle("Send Later", for: .normal)
    sendLaterButton.setTitleColor(Palette.textPrimary, for: .normal)
    sendLaterButton.setTitleColor(Palette.textMuted, for: .disabled)
    sendLaterButton.titleLabel?.font = .systemFont(ofSize: 15, weight: .semibold)
    sendLaterButton.backgroundColor = Palette.surfaceElevated
    sendLaterButton.layer.cornerRadius = 12
    sendLaterButton.layer.borderWidth = 1
    sendLaterButton.layer.borderColor = Palette.border.cgColor
    sendLaterButton.heightAnchor.constraint(equalToConstant: 48).isActive = true
    sendLaterButton.addTarget(self, action: #selector(handleSendLater), for: .touchUpInside)

    openAppButton.setTitle("Open in Psionic Code", for: .normal)
    openAppButton.setTitleColor(Palette.background, for: .normal)
    openAppButton.setTitleColor(Palette.textMuted, for: .disabled)
    openAppButton.titleLabel?.font = .systemFont(ofSize: 15, weight: .bold)
    openAppButton.backgroundColor = Palette.cyan
    openAppButton.layer.cornerRadius = 12
    openAppButton.heightAnchor.constraint(equalToConstant: 48).isActive = true
    openAppButton.addTarget(self, action: #selector(handleOpenInApp), for: .touchUpInside)

    footerStack.axis = .vertical
    footerStack.spacing = 10
    footerStack.translatesAutoresizingMaskIntoConstraints = false
    footerStack.addArrangedSubview(openAppButton)
    footerStack.addArrangedSubview(sendLaterButton)

    view.addSubview(headerStack)
    view.addSubview(divider)
    view.addSubview(scrollView)
    view.addSubview(footerStack)

    let guide = view.safeAreaLayoutGuide
    NSLayoutConstraint.activate([
      headerStack.topAnchor.constraint(equalTo: guide.topAnchor, constant: 12),
      headerStack.leadingAnchor.constraint(equalTo: guide.leadingAnchor, constant: 16),
      headerStack.trailingAnchor.constraint(equalTo: guide.trailingAnchor, constant: -16),

      divider.topAnchor.constraint(equalTo: headerStack.bottomAnchor, constant: 12),
      divider.leadingAnchor.constraint(equalTo: view.leadingAnchor),
      divider.trailingAnchor.constraint(equalTo: view.trailingAnchor),
      divider.heightAnchor.constraint(equalToConstant: 1),

      scrollView.topAnchor.constraint(equalTo: divider.bottomAnchor),
      scrollView.leadingAnchor.constraint(equalTo: guide.leadingAnchor),
      scrollView.trailingAnchor.constraint(equalTo: guide.trailingAnchor),
      scrollView.bottomAnchor.constraint(equalTo: footerStack.topAnchor, constant: -12),

      contentStack.topAnchor.constraint(equalTo: scrollView.contentLayoutGuide.topAnchor, constant: 16),
      contentStack.leadingAnchor.constraint(equalTo: scrollView.frameLayoutGuide.leadingAnchor, constant: 16),
      contentStack.trailingAnchor.constraint(equalTo: scrollView.frameLayoutGuide.trailingAnchor, constant: -16),
      contentStack.bottomAnchor.constraint(equalTo: scrollView.contentLayoutGuide.bottomAnchor, constant: -16),

      footerStack.leadingAnchor.constraint(equalTo: guide.leadingAnchor, constant: 16),
      footerStack.trailingAnchor.constraint(equalTo: guide.trailingAnchor, constant: -16),
      footerStack.bottomAnchor.constraint(equalTo: view.keyboardLayoutGuide.topAnchor, constant: -14),
    ])

    updateActionButtons()
  }

  private func updateActionButtons() {
    let hasNote = !(noteTextView.text?.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ?? true)
    let canSubmit = !isLoadingItems && !isCommitting && (!extractedItems.isEmpty || hasNote)
    sendLaterButton.isEnabled = canSubmit
    openAppButton.isEnabled = canSubmit
    openAppButton.alpha = canSubmit ? 1.0 : 0.45
    sendLaterButton.alpha = canSubmit ? 1.0 : 0.45
  }

  private func renderPreviews() {
    for subview in previewStack.arrangedSubviews {
      previewStack.removeArrangedSubview(subview)
      subview.removeFromSuperview()
    }

    loadingIndicator.stopAnimating()

    if extractedItems.isEmpty {
      statusLabel.text = "No attachments detected. You can still type a note to send."
    } else {
      let count = extractedItems.count
      let strippedCount = extractedItems.filter(\.gpsStripped).count
      if strippedCount > 0 {
        statusLabel.text =
          "\(count) item\(count == 1 ? "" : "s") ready • \(strippedCount) image\(strippedCount == 1 ? "" : "s") GPS-scrubbed"
      } else {
        statusLabel.text = "\(count) item\(count == 1 ? "" : "s") ready to share"
      }
    }

    for item in extractedItems {
      previewStack.addArrangedSubview(makePreviewCard(for: item))
    }

    updateActionButtons()
  }

  private func makePreviewCard(for item: ExtractedItem) -> UIView {
    let card = UIView()
    card.backgroundColor = Palette.surface
    card.layer.cornerRadius = 12
    card.layer.borderWidth = 1
    card.layer.borderColor = Palette.border.cgColor

    let row = UIStackView()
    row.axis = .horizontal
    row.spacing = 12
    row.alignment = .center
    row.translatesAutoresizingMaskIntoConstraints = false
    card.addSubview(row)

    NSLayoutConstraint.activate([
      row.topAnchor.constraint(equalTo: card.topAnchor, constant: 10),
      row.bottomAnchor.constraint(equalTo: card.bottomAnchor, constant: -10),
      row.leadingAnchor.constraint(equalTo: card.leadingAnchor, constant: 12),
      row.trailingAnchor.constraint(equalTo: card.trailingAnchor, constant: -12),
    ])

    let thumbView = UIImageView()
    thumbView.translatesAutoresizingMaskIntoConstraints = false
    thumbView.widthAnchor.constraint(equalToConstant: 44).isActive = true
    thumbView.heightAnchor.constraint(equalToConstant: 44).isActive = true
    thumbView.layer.cornerRadius = 8
    thumbView.clipsToBounds = true
    thumbView.backgroundColor = Palette.surfaceElevated

    if let image = item.thumbnail {
      thumbView.image = image
      thumbView.contentMode = .scaleAspectFill
    } else {
      let symbolName: String
      switch item.shareType {
      case "url": symbolName = "link"
      case "image": symbolName = "photo"
      case "file": symbolName = "doc.fill"
      default: symbolName = "text.alignleft"
      }
      thumbView.image = UIImage(systemName: symbolName)
      thumbView.tintColor = Palette.cyan
      thumbView.contentMode = .center
    }
    row.addArrangedSubview(thumbView)

    let textStack = UIStackView()
    textStack.axis = .vertical
    textStack.spacing = 3

    let primary = UILabel()
    primary.textColor = Palette.textPrimary
    primary.font = .systemFont(ofSize: 14, weight: .semibold)
    primary.numberOfLines = 2
    if item.shareType == "text" || item.shareType == "url" {
      primary.text = item.value
    } else {
      primary.text = item.originalName.isEmpty ? "Attachment" : item.originalName
    }

    let secondary = UILabel()
    secondary.textColor = item.gpsStripped ? Palette.cyan : Palette.textSecondary
    secondary.font = .monospacedSystemFont(ofSize: 11, weight: .medium)
    var metaParts: [String] = [item.shareType.uppercased()]
    if item.sizeBytes > 0 {
      metaParts.append(ByteCountFormatter.string(fromByteCount: item.sizeBytes, countStyle: .file))
    }
    if item.gpsStripped {
      metaParts.append("NO GPS")
    }
    secondary.text = metaParts.joined(separator: " • ")

    textStack.addArrangedSubview(primary)
    textStack.addArrangedSubview(secondary)
    row.addArrangedSubview(textStack)

    return card
  }

  // MARK: - Actions

  @objc private func handleCancel() {
    cleanupStagedFiles()
    extensionContext?.cancelRequest(
      withError: NSError(domain: "com.openagents.psioniccode.ShareExtension", code: NSUserCancelledError)
    )
  }

  @objc private func handleSendLater() {
    guard !isCommitting else { return }
    isCommitting = true
    updateActionButtons()

    let batch = buildBatchPayload(mode: "send_later")
    appendToQueue(batch)
    extensionContext?.completeRequest(returningItems: nil, completionHandler: nil)
  }

  @objc private func handleOpenInApp() {
    guard !isCommitting else { return }
    isCommitting = true
    updateActionButtons()

    let batch = buildBatchPayload(mode: "open_now")
    stageForHostApp(batch)

    openHostURL(Store.hostShareURL) { [weak self] in
      self?.extensionContext?.completeRequest(returningItems: nil, completionHandler: nil)
    }
  }

  // MARK: - Persistence (App Group)

  private func buildBatchPayload(mode: String) -> [String: Any] {
    let trimmedNote = noteTextView.text?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
    var payloads = extractedItems.map { $0.toPayloadDictionary() }
    if !trimmedNote.isEmpty {
      payloads.insert(
        [
          "shareType": "text",
          "value": trimmedNote,
          "mimeType": "text/plain",
          "originalName": "prompt-note.txt",
          "sizeBytes": Int64(trimmedNote.utf8.count),
          "gpsStripped": false,
        ],
        at: 0
      )
    }
    return [
      "id": UUID().uuidString,
      "createdAtMs": Int64(Date().timeIntervalSince1970 * 1000),
      "mode": mode,
      "note": trimmedNote,
      "items": payloads,
    ]
  }

  private func appendToQueue(_ batch: [String: Any]) {
    guard let defaults = UserDefaults(suiteName: Store.appGroupId) else { return }
    var queue: [[String: Any]] = []
    if let existingRaw = defaults.string(forKey: Store.queueDefaultsKey),
      let data = existingRaw.data(using: .utf8),
      let parsed = try? JSONSerialization.jsonObject(with: data) as? [[String: Any]]
    {
      queue = parsed
    }
    queue.append(batch)
    if queue.count > Store.maxQueuedBatches {
      queue = Array(queue.suffix(Store.maxQueuedBatches))
    }
    if let encoded = try? JSONSerialization.data(withJSONObject: queue),
      let json = String(data: encoded, encoding: .utf8)
    {
      defaults.set(json, forKey: Store.queueDefaultsKey)
    }
  }

  private func stageForHostApp(_ batch: [String: Any]) {
    guard let defaults = UserDefaults(suiteName: Store.appGroupId) else { return }
    if let items = batch["items"] as? [[String: Any]],
      let itemsData = try? JSONSerialization.data(withJSONObject: items),
      let itemsJson = String(data: itemsData, encoding: .utf8)
    {
      defaults.set(itemsJson, forKey: Store.payloadsDefaultsKey)
    }
    if let batchData = try? JSONSerialization.data(withJSONObject: batch),
      let batchJson = String(data: batchData, encoding: .utf8)
    {
      defaults.set(batchJson, forKey: Store.stagedDefaultsKey)
    }
  }

  private func cleanupStagedFiles() {
    for item in extractedItems where item.shareType == "image" || item.shareType == "file" {
      if let url = URL(string: item.value), url.isFileURL {
        try? FileManager.default.removeItem(at: url)
      }
    }
  }

  /// Opens `psionic://share` without referencing `UIApplication.shared` (unavailable under
  /// `APPLICATION_EXTENSION_API_ONLY = YES`).
  private func openHostURL(_ url: URL, completion: @escaping () -> Void) {
    let openWithOptionsSelector = NSSelectorFromString("openURL:options:completionHandler:")
    let legacyOpenSelector = NSSelectorFromString("openURL:")

    var responder: UIResponder? = self
    while let current = responder {
      if current.responds(to: openWithOptionsSelector),
        let imp = current.method(for: openWithOptionsSelector)
      {
        typealias OpenWithOptionsFn = @convention(c) (
          AnyObject, Selector, NSURL, NSDictionary, (@convention(block) (Bool) -> Void)?
        ) -> Void
        let fn = unsafeBitCast(imp, to: OpenWithOptionsFn.self)
        fn(current, openWithOptionsSelector, url as NSURL, NSDictionary()) { _ in
          DispatchQueue.main.async { completion() }
        }
        return
      }
      if current.responds(to: legacyOpenSelector) {
        _ = current.perform(legacyOpenSelector, with: url)
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.1) { completion() }
        return
      }
      responder = current.next
    }

    if let context = extensionContext {
      context.open(url) { _ in
        DispatchQueue.main.async { completion() }
      }
    } else {
      completion()
    }
  }

  // MARK: - Attachment Extraction

  private func loadSharedAttachments() {
    guard let inputItems = extensionContext?.inputItems as? [NSExtensionItem] else {
      isLoadingItems = false
      renderPreviews()
      return
    }

    let providers = inputItems.flatMap { $0.attachments ?? [] }
    guard !providers.isEmpty else {
      isLoadingItems = false
      renderPreviews()
      return
    }

    let group = DispatchGroup()
    let lock = NSLock()
    var collected: [ExtractedItem] = []
    var urlCount = 0
    var imageCount = 0
    var fileCount = 0

    for provider in providers {
      // Check images BEFORE generic URLs/files so every image goes through EXIF GPS stripping.
      if provider.hasItemConformingToTypeIdentifier(UTType.image.identifier) {
        var allowed = false
        lock.withLock {
          if imageCount < Store.maxImages {
            imageCount += 1
            allowed = true
          }
        }
        guard allowed else { continue }
        group.enter()
        extractImage(from: provider) { item in
          if let item { lock.withLock { collected.append(item) } }
          group.leave()
        }
      } else if provider.hasItemConformingToTypeIdentifier(UTType.fileURL.identifier) {
        var allowed = false
        lock.withLock {
          if fileCount < Store.maxFiles {
            fileCount += 1
            allowed = true
          }
        }
        guard allowed else { continue }
        group.enter()
        extractFile(from: provider) { item in
          if let item { lock.withLock { collected.append(item) } }
          group.leave()
        }
      } else if provider.hasItemConformingToTypeIdentifier(UTType.url.identifier) {
        var allowed = false
        lock.withLock {
          if urlCount < Store.maxWebURLs {
            urlCount += 1
            allowed = true
          }
        }
        guard allowed else { continue }
        group.enter()
        extractURL(from: provider) { item in
          if let item { lock.withLock { collected.append(item) } }
          group.leave()
        }
      } else if provider.hasItemConformingToTypeIdentifier(UTType.plainText.identifier) {
        group.enter()
        extractText(from: provider) { item in
          if let item { lock.withLock { collected.append(item) } }
          group.leave()
        }
      } else if provider.hasItemConformingToTypeIdentifier(UTType.data.identifier) {
        var allowed = false
        lock.withLock {
          if fileCount < Store.maxFiles {
            fileCount += 1
            allowed = true
          }
        }
        guard allowed else { continue }
        group.enter()
        extractFile(from: provider) { item in
          if let item { lock.withLock { collected.append(item) } }
          group.leave()
        }
      }
    }

    group.notify(queue: .main) { [weak self] in
      guard let self else { return }
      self.extractedItems = collected
      self.isLoadingItems = false
      self.renderPreviews()
    }
  }

  private func extractText(from provider: NSItemProvider, completion: @escaping (ExtractedItem?) -> Void) {
    provider.loadItem(forTypeIdentifier: UTType.plainText.identifier, options: nil) { raw, _ in
      let text: String?
      if let str = raw as? String {
        text = str
      } else if let data = raw as? Data {
        text = String(data: data, encoding: .utf8)
      } else {
        text = nil
      }
      guard let text = text?.trimmingCharacters(in: .whitespacesAndNewlines), !text.isEmpty else {
        completion(nil)
        return
      }
      completion(
        ExtractedItem(
          shareType: "text",
          value: text,
          mimeType: "text/plain",
          originalName: provider.suggestedName ?? "shared-text.txt",
          sizeBytes: Int64(text.utf8.count),
          thumbnail: nil,
          gpsStripped: false
        )
      )
    }
  }

  private func extractURL(from provider: NSItemProvider, completion: @escaping (ExtractedItem?) -> Void) {
    provider.loadItem(forTypeIdentifier: UTType.url.identifier, options: nil) { raw, _ in
      let resolvedURL: URL?
      if let url = raw as? URL {
        resolvedURL = url
      } else if let str = raw as? String {
        resolvedURL = URL(string: str)
      } else if let data = raw as? Data, let str = String(data: data, encoding: .utf8) {
        resolvedURL = URL(string: str)
      } else {
        resolvedURL = nil
      }
      guard let url = resolvedURL else {
        completion(nil)
        return
      }
      if url.isFileURL {
        let item = self.persistFileOrImage(at: url, suggestedName: provider.suggestedName)
        completion(item)
        return
      }
      let urlString = url.absoluteString
      completion(
        ExtractedItem(
          shareType: "url",
          value: urlString,
          mimeType: "text/uri-list",
          originalName: provider.suggestedName ?? (url.host ?? "link"),
          sizeBytes: Int64(urlString.utf8.count),
          thumbnail: nil,
          gpsStripped: false
        )
      )
    }
  }

  private func extractImage(from provider: NSItemProvider, completion: @escaping (ExtractedItem?) -> Void) {
    let typeId = provider.registeredTypeIdentifiers.first(where: {
      UTType($0)?.conforms(to: .image) == true
    }) ?? UTType.image.identifier

    provider.loadItem(forTypeIdentifier: typeId, options: nil) { [weak self] raw, _ in
      guard let self else {
        completion(nil)
        return
      }
      if let sourceURL = raw as? URL {
        let item = self.stripGPSAndCopyImage(
          fromURL: sourceURL,
          suggestedName: provider.suggestedName ?? sourceURL.lastPathComponent
        )
        completion(item)
      } else if let data = raw as? Data {
        let item = self.stripGPSAndSaveImage(
          fromData: data,
          preferredUTType: UTType(typeId),
          suggestedName: provider.suggestedName ?? "shared-image.jpg"
        )
        completion(item)
      } else if let image = raw as? UIImage {
        let item = self.stripGPSAndSaveUIImage(
          image,
          suggestedName: provider.suggestedName ?? "shared-image.jpg"
        )
        completion(item)
      } else {
        completion(nil)
      }
    }
  }

  private func extractFile(from provider: NSItemProvider, completion: @escaping (ExtractedItem?) -> Void) {
    let typeId = provider.hasItemConformingToTypeIdentifier(UTType.fileURL.identifier)
      ? UTType.fileURL.identifier
      : (provider.registeredTypeIdentifiers.first ?? UTType.data.identifier)

    provider.loadFileRepresentation(forTypeIdentifier: typeId) { [weak self] tempURL, _ in
      guard let self, let tempURL else {
        completion(nil)
        return
      }
      let item = self.persistFileOrImage(
        at: tempURL,
        suggestedName: provider.suggestedName ?? tempURL.lastPathComponent
      )
      completion(item)
    }
  }

  private func persistFileOrImage(at sourceURL: URL, suggestedName: String?) -> ExtractedItem? {
    let ext = sourceURL.pathExtension
    if !ext.isEmpty, let fileUTType = UTType(filenameExtension: ext), fileUTType.conforms(to: .image) {
      return stripGPSAndCopyImage(
        fromURL: sourceURL,
        suggestedName: suggestedName ?? sourceURL.lastPathComponent
      )
    }
    guard let folder = ensureIncomingSharesDirectory() else { return nil }
    let cleanName = sanitizeFilename(suggestedName ?? sourceURL.lastPathComponent, fallback: "shared-file")
    let destinationURL = folder.appendingPathComponent("\(UUID().uuidString)-\(cleanName)")
    do {
      try FileManager.default.copyItem(at: sourceURL, to: destinationURL)
      let attrs = try? FileManager.default.attributesOfItem(atPath: destinationURL.path)
      let size = (attrs?[.size] as? NSNumber)?.int64Value ?? 0
      let mime = UTType(filenameExtension: destinationURL.pathExtension)?.preferredMIMEType
        ?? "application/octet-stream"
      return ExtractedItem(
        shareType: "file",
        value: destinationURL.absoluteString,
        mimeType: mime,
        originalName: cleanName,
        sizeBytes: size,
        thumbnail: nil,
        gpsStripped: false
      )
    } catch {
      return nil
    }
  }

  // MARK: - Mandatory EXIF GPS Stripping (ImageIO)

  private func stripGPSAndCopyImage(fromURL sourceURL: URL, suggestedName: String) -> ExtractedItem? {
    let options: [CFString: Any] = [kCGImageSourceShouldCache: false]
    guard let source = CGImageSourceCreateWithURL(sourceURL as CFURL, options as CFDictionary) else {
      return nil
    }
    return stripGPSAndWrite(
      source: source,
      preferredUTType: UTType(filenameExtension: sourceURL.pathExtension),
      suggestedName: suggestedName
    )
  }

  private func stripGPSAndSaveImage(
    fromData data: Data,
    preferredUTType: UTType?,
    suggestedName: String
  ) -> ExtractedItem? {
    let options: [CFString: Any] = [kCGImageSourceShouldCache: false]
    guard let source = CGImageSourceCreateWithData(data as CFData, options as CFDictionary) else {
      return nil
    }
    return stripGPSAndWrite(
      source: source,
      preferredUTType: preferredUTType,
      suggestedName: suggestedName
    )
  }

  private func stripGPSAndSaveUIImage(_ image: UIImage, suggestedName: String) -> ExtractedItem? {
    guard let cgImage = image.cgImage, let folder = ensureIncomingSharesDirectory() else {
      return nil
    }
    let outputType = UTType.jpeg
    let baseName = sanitizeFilename(suggestedName, fallback: "shared-image.jpg")
    let finalName = ensureExtension(baseName, utType: outputType)
    let destinationURL = folder.appendingPathComponent("\(UUID().uuidString)-\(finalName)")

    guard let destination = CGImageDestinationCreateWithURL(
      destinationURL as CFURL,
      outputType.identifier as CFString,
      1,
      nil
    ) else {
      return nil
    }

    let properties: [CFString: Any] = [
      kCGImagePropertyOrientation: Self.cgOrientation(from: image.imageOrientation).rawValue,
      kCGImageDestinationLossyCompressionQuality: 0.92,
      kCGImagePropertyGPSDictionary: kCFNull as Any,
    ]
    CGImageDestinationAddImage(destination, cgImage, properties as CFDictionary)
    guard CGImageDestinationFinalize(destination) else {
      try? FileManager.default.removeItem(at: destinationURL)
      return nil
    }

    let attrs = try? FileManager.default.attributesOfItem(atPath: destinationURL.path)
    let size = (attrs?[.size] as? NSNumber)?.int64Value ?? 0
    return ExtractedItem(
      shareType: "image",
      value: destinationURL.absoluteString,
      mimeType: outputType.preferredMIMEType ?? "image/jpeg",
      originalName: finalName,
      sizeBytes: size,
      thumbnail: makeThumbnail(from: destinationURL),
      gpsStripped: true
    )
  }

  /// Re-encodes a `CGImageSource` into the App Group `incoming-shares/` directory while preserving
  /// pixel fidelity and EXIF orientation and stripping `kCGImagePropertyGPSDictionary` plus all
  /// TIFF/EXIF/IPTC location subfields.
  private func stripGPSAndWrite(
    source: CGImageSource,
    preferredUTType: UTType?,
    suggestedName: String
  ) -> ExtractedItem? {
    return autoreleasepool {
      guard let folder = ensureIncomingSharesDirectory() else { return nil }
      let decodeOptions: [CFString: Any] = [kCGImageSourceShouldCache: false]
      guard let cgImage = CGImageSourceCreateImageAtIndex(source, 0, decodeOptions as CFDictionary) else {
        return nil
      }

      let sourceProps =
        (CGImageSourceCopyPropertiesAtIndex(source, 0, nil) as? [CFString: Any]) ?? [:]
      let sanitizedProps = Self.sanitizedImageProperties(from: sourceProps)

      let sourceTypeId = CGImageSourceGetType(source) as String?
      let outputType = Self.resolveWritableImageType(
        sourceTypeId: sourceTypeId,
        preferred: preferredUTType,
        hasAlpha: Self.hasAlphaChannel(cgImage)
      )

      let baseName = sanitizeFilename(suggestedName, fallback: "shared-image")
      let finalName = ensureExtension(baseName, utType: outputType)
      let destinationURL = folder.appendingPathComponent("\(UUID().uuidString)-\(finalName)")

      if writeImage(cgImage, properties: sanitizedProps, to: destinationURL, utType: outputType) {
        let attrs = try? FileManager.default.attributesOfItem(atPath: destinationURL.path)
        let size = (attrs?[.size] as? NSNumber)?.int64Value ?? 0
        return ExtractedItem(
          shareType: "image",
          value: destinationURL.absoluteString,
          mimeType: outputType.preferredMIMEType ?? "image/jpeg",
          originalName: finalName,
          sizeBytes: size,
          thumbnail: makeThumbnail(from: destinationURL),
          gpsStripped: true
        )
      }

      // Fallback to JPEG if the source format was read-only (e.g., RAW).
      let fallbackType = UTType.jpeg
      let fallbackName = ensureExtension(baseName, utType: fallbackType)
      let fallbackURL = folder.appendingPathComponent("\(UUID().uuidString)-\(fallbackName)")
      guard writeImage(cgImage, properties: sanitizedProps, to: fallbackURL, utType: fallbackType) else {
        return nil
      }
      let attrs = try? FileManager.default.attributesOfItem(atPath: fallbackURL.path)
      let size = (attrs?[.size] as? NSNumber)?.int64Value ?? 0
      return ExtractedItem(
        shareType: "image",
        value: fallbackURL.absoluteString,
        mimeType: "image/jpeg",
        originalName: fallbackName,
        sizeBytes: size,
        thumbnail: makeThumbnail(from: fallbackURL),
        gpsStripped: true
      )
    }
  }

  private func writeImage(
    _ cgImage: CGImage,
    properties: [CFString: Any],
    to url: URL,
    utType: UTType
  ) -> Bool {
    guard let destination = CGImageDestinationCreateWithURL(
      url as CFURL,
      utType.identifier as CFString,
      1,
      nil
    ) else {
      return false
    }
    CGImageDestinationAddImage(destination, cgImage, properties as CFDictionary)
    guard CGImageDestinationFinalize(destination) else {
      try? FileManager.default.removeItem(at: url)
      return false
    }
    return true
  }

  /// Constructs a clean ImageIO properties dictionary that preserves orientation and DPI while
  /// explicitly removing `kCGImagePropertyGPSDictionary` and TIFF/EXIF/IPTC location subfields.
  private static func sanitizedImageProperties(from sourceProps: [CFString: Any]) -> [CFString: Any] {
    var clean: [CFString: Any] = [
      kCGImageDestinationLossyCompressionQuality: 0.92,
      kCGImagePropertyGPSDictionary: kCFNull as Any,
      kCGImagePropertyIPTCDictionary: kCFNull as Any,
    ]

    if let orientation = sourceProps[kCGImagePropertyOrientation] as? NSNumber {
      clean[kCGImagePropertyOrientation] = orientation
    } else if let tiff = sourceProps[kCGImagePropertyTIFFDictionary] as? [CFString: Any],
      let tiffOrientation = tiff[kCGImagePropertyTIFFOrientation] as? NSNumber
    {
      clean[kCGImagePropertyOrientation] = tiffOrientation
    }

    if let dpiWidth = sourceProps[kCGImagePropertyDPIWidth] as? NSNumber {
      clean[kCGImagePropertyDPIWidth] = dpiWidth
    }
    if let dpiHeight = sourceProps[kCGImagePropertyDPIHeight] as? NSNumber {
      clean[kCGImagePropertyDPIHeight] = dpiHeight
    }

    // Preserve only non-identifying orientation in TIFF and strip all location/description fields.
    if let orientation = clean[kCGImagePropertyOrientation] {
      clean[kCGImagePropertyTIFFDictionary] = [
        kCGImagePropertyTIFFOrientation: orientation,
      ]
    }
    // Explicitly strip EXIF location/comment subfields by omitting EXIF dictionary.
    clean[kCGImagePropertyExifDictionary] = kCFNull as Any

    return clean
  }

  private static func resolveWritableImageType(
    sourceTypeId: String?,
    preferred: UTType?,
    hasAlpha: Bool
  ) -> UTType {
    let candidates: [UTType] = [
      sourceTypeId.flatMap { UTType($0) },
      preferred,
    ].compactMap { $0 }

    let writableTypes: [UTType] = [.jpeg, .png, .heic, .webP, .tiff]
    for candidate in candidates {
      if let matched = writableTypes.first(where: { candidate.conforms(to: $0) }) {
        return matched
      }
    }
    return hasAlpha ? .png : .jpeg
  }

  private static func hasAlphaChannel(_ image: CGImage) -> Bool {
    switch image.alphaInfo {
    case .first, .last, .premultipliedFirst, .premultipliedLast:
      return true
    default:
      return false
    }
  }

  private static func cgOrientation(from uiOrientation: UIImage.Orientation) -> CGImagePropertyOrientation {
    switch uiOrientation {
    case .up: return .up
    case .down: return .down
    case .left: return .left
    case .right: return .right
    case .upMirrored: return .upMirrored
    case .downMirrored: return .downMirrored
    case .leftMirrored: return .leftMirrored
    case .rightMirrored: return .rightMirrored
    @unknown default: return .up
    }
  }

  private func makeThumbnail(from fileURL: URL) -> UIImage? {
    let options: [CFString: Any] = [
      kCGImageSourceCreateThumbnailFromImageAlways: true,
      kCGImageSourceCreateThumbnailWithTransform: true,
      kCGImageSourceThumbnailMaxPixelSize: 120,
      kCGImageSourceShouldCacheImmediately: true,
    ]
    guard let source = CGImageSourceCreateWithURL(fileURL as CFURL, nil),
      let cgThumb = CGImageSourceCreateThumbnailAtIndex(source, 0, options as CFDictionary)
    else {
      return nil
    }
    return UIImage(cgImage: cgThumb)
  }

  // MARK: - File Helpers

  private func ensureIncomingSharesDirectory() -> URL? {
    guard let container = FileManager.default.containerURL(
      forSecurityApplicationGroupIdentifier: Store.appGroupId
    ) else {
      return nil
    }
    let dir = container.appendingPathComponent(Store.incomingSharesFolder, isDirectory: true)
    try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
    return dir
  }

  private func sanitizeFilename(_ raw: String, fallback: String) -> String {
    let base = URL(fileURLWithPath: raw).lastPathComponent
    let allowed = CharacterSet.alphanumerics.union(CharacterSet(charactersIn: "._-"))
    let sanitized = base.unicodeScalars.map { allowed.contains($0) ? Character($0) : "_" }
    let result = String(sanitized).trimmingCharacters(in: CharacterSet(charactersIn: "."))
    return result.isEmpty ? fallback : String(result.prefix(96))
  }

  private func ensureExtension(_ filename: String, utType: UTType) -> String {
    guard let preferredExt = utType.preferredFilenameExtension else { return filename }
    let currentExt = URL(fileURLWithPath: filename).pathExtension.lowercased()
    if !currentExt.isEmpty,
      let currentType = UTType(filenameExtension: currentExt),
      currentType.conforms(to: utType)
    {
      return filename
    }
    let stem = URL(fileURLWithPath: filename).deletingPathExtension().lastPathComponent
    let safeStem = stem.isEmpty ? "shared-image" : stem
    return "\(safeStem).\(preferredExt)"
  }
}

extension ShareViewController: UITextViewDelegate {
  func textViewDidChange(_ textView: UITextView) {
    notePlaceholderLabel.isHidden = !textView.text.isEmpty
    updateActionButtons()
  }
}
