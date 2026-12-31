internal import AVFoundation
internal import Foundation
internal import Network
internal import NitroModules
internal import PhotosUI
internal import SafariServices
internal import Security
internal import UIKit

private let keychainService = "com.openagents.app.host-link"

final class HybridOABridge: HybridOABridgeSpec {
  private static var foregroundObserver: NSObjectProtocol?
  private static var foregroundCallback: (any Callback<(), Void>)?
  private static var backgroundObserver: NSObjectProtocol?
  private static var backgroundCallback: (any Callback<(), Void>)?

  static func deviceName() throws -> String {
    let name = UIDevice.current.name.trimmingCharacters(in: .whitespacesAndNewlines)
    return name.isEmpty ? "iPhone" : name
  }

  static func getSecureItem(key: String) throws -> String? {
    let query: [String: Any] = [
      kSecClass as String: kSecClassGenericPassword,
      kSecAttrService as String: keychainService,
      kSecAttrAccount as String: key,
      kSecReturnData as String: true,
      kSecMatchLimit as String: kSecMatchLimitOne,
    ]
    var item: CFTypeRef?
    let status = SecItemCopyMatching(query as CFDictionary, &item)
    guard status == errSecSuccess, let data = item as? Data else {
      return nil
    }
    return String(data: data, encoding: .utf8)
  }

  static func setSecureItem(key: String, value: String) throws {
    let data = Data(value.utf8)
    let baseQuery: [String: Any] = [
      kSecClass as String: kSecClassGenericPassword,
      kSecAttrService as String: keychainService,
      kSecAttrAccount as String: key,
    ]
    SecItemDelete(baseQuery as CFDictionary)
    var addQuery = baseQuery
    addQuery[kSecValueData as String] = data
    addQuery[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
    let status = SecItemAdd(addQuery as CFDictionary, nil)
    if status != errSecSuccess {
      throw RuntimeError("Keychain write failed (\(status)) for key \(key).")
    }
  }

  static func deleteSecureItem(key: String) throws {
    let query: [String: Any] = [
      kSecClass as String: kSecClassGenericPassword,
      kSecAttrService as String: keychainService,
      kSecAttrAccount as String: key,
    ]
    SecItemDelete(query as CFDictionary)
  }

  static func discoverLanHosts(timeoutMs: Double) throws -> any Promise<String> {
    let clampedMs = max(300.0, min(5000.0, timeoutMs))
    return .async {
      await BonjourScanner.scan(timeoutMs: clampedMs)
    }
  }

  static func resolveReverseDns(ip: String) throws -> any Promise<String> {
    let trimmed = ip.trimmingCharacters(in: .whitespacesAndNewlines)
    return .async {
      guard !trimmed.isEmpty else { return "" }
      return await withCheckedContinuation { continuation in
        DispatchQueue.global(qos: .userInitiated).async {
          var addr4 = sockaddr_in()
          addr4.sin_len = UInt8(MemoryLayout<sockaddr_in>.size)
          addr4.sin_family = sa_family_t(AF_INET)
          let parsed = trimmed.withCString { cstr in
            inet_pton(AF_INET, cstr, &addr4.sin_addr)
          }
          guard parsed == 1 else {
            continuation.resume(returning: "")
            return
          }
          var hostBuf = [CChar](repeating: 0, count: Int(NI_MAXHOST))
          let status = withUnsafePointer(to: &addr4) { ptr in
            ptr.withMemoryRebound(to: sockaddr.self, capacity: 1) { saPtr in
              getnameinfo(
                saPtr,
                socklen_t(MemoryLayout<sockaddr_in>.size),
                &hostBuf,
                socklen_t(hostBuf.count),
                nil,
                0,
                NI_NAMEREQD
              )
            }
          }
          if status == 0 {
            let name = String(cString: hostBuf).trimmingCharacters(in: CharacterSet(charactersIn: ". \t\r\n"))
            continuation.resume(returning: name)
          } else {
            continuation.resume(returning: "")
          }
        }
      }
    }
  }

  static func copyToClipboard(text: String) throws {
    DispatchQueue.main.async {
      UIPasteboard.general.string = text
    }
  }

  static func haptic(kind: String) throws {
    DispatchQueue.main.async {
      switch kind {
      case "medium":
        let g = UIImpactFeedbackGenerator(style: .medium)
        g.prepare()
        g.impactOccurred()
      case "success":
        let g = UINotificationFeedbackGenerator()
        g.prepare()
        g.notificationOccurred(.success)
      case "warning":
        let g = UINotificationFeedbackGenerator()
        g.prepare()
        g.notificationOccurred(.warning)
      case "error":
        let g = UINotificationFeedbackGenerator()
        g.prepare()
        g.notificationOccurred(.error)
      default:
        let g = UIImpactFeedbackGenerator(style: .light)
        g.prepare()
        g.impactOccurred()
      }
    }
  }

  static func openUrl(url: String) throws {
    guard let parsed = URL(string: url),
          let scheme = parsed.scheme?.lowercased(),
          scheme == "http" || scheme == "https" || scheme == "mailto" else {
      return
    }
    DispatchQueue.main.async {
      UIApplication.shared.open(parsed, options: [:], completionHandler: nil)
    }
  }

  static func openInAppBrowser(url: String) throws {
    guard let parsed = URL(string: url),
          let scheme = parsed.scheme?.lowercased(),
          scheme == "http" || scheme == "https" else {
      return
    }
    DispatchQueue.main.async {
      guard let presenter = Self.topViewController() else {
        UIApplication.shared.open(parsed, options: [:], completionHandler: nil)
        return
      }
      let cfg = SFSafariViewController.Configuration()
      cfg.entersReaderIfAvailable = false
      cfg.barCollapsingEnabled = true
      let safari = SFSafariViewController(url: parsed, configuration: cfg)
      safari.preferredBarTintColor = .black
      safari.preferredControlTintColor = UIColor(red: 0.133, green: 0.827, blue: 0.933, alpha: 1.0)
      safari.modalPresentationStyle = .pageSheet
      presenter.present(safari, animated: true, completion: nil)
    }
  }

  private static func topViewController() -> UIViewController? {
    let scenes = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }
    let keyWindow = scenes.flatMap(\.windows).first { $0.isKeyWindow } ?? scenes.first?.windows.first
    var top = keyWindow?.rootViewController
    while let presented = top?.presentedViewController {
      top = presented
    }
    return top
  }

  static func setOnForeground(callback: (any Callback<(), Void>)?) throws {
    if let obs = foregroundObserver {
      NotificationCenter.default.removeObserver(obs)
      foregroundObserver = nil
    }
    foregroundCallback = callback
    guard callback != nil else { return }
    foregroundObserver = NotificationCenter.default.addObserver(
      forName: UIApplication.willEnterForegroundNotification,
      object: nil,
      queue: .main
    ) { _ in
      foregroundCallback?()
    }
  }

  static func setOnBackground(callback: (any Callback<(), Void>)?) throws {
    if let obs = backgroundObserver {
      NotificationCenter.default.removeObserver(obs)
      backgroundObserver = nil
    }
    backgroundCallback = callback
    guard callback != nil else { return }
    backgroundObserver = NotificationCenter.default.addObserver(
      forName: UIApplication.didEnterBackgroundNotification,
      object: nil,
      queue: .main
    ) { _ in
      backgroundCallback?()
    }
  }

  static func pickImage() throws -> any Promise<String> {
    return .async {
      await MainActor.run {
        // Bridging via async continuation on MainActor.
      }
      return await ImagePickerCoordinator.pick()
    }
  }

  static func scanQrCode() throws -> any Promise<String> {
    return .async {
      return await QrScannerCoordinator.scan()
    }
  }

  private static func resolveSafeDocumentUrl(relPath: String) -> URL? {
    let clean = relPath
      .trimmingCharacters(in: .whitespacesAndNewlines)
      .replacingOccurrences(of: "\\", with: "/")
    guard !clean.isEmpty, !clean.hasPrefix("/"), !clean.contains("..") else {
      return nil
    }
    guard let docs = FileManager.default.urls(for: .documentDirectory, in: .userDomainMask).first else {
      return nil
    }
    let target = docs.appendingPathComponent(clean).standardizedFileURL
    let docsPath = docs.standardizedFileURL.path
    guard target.path.hasPrefix(docsPath + "/") else {
      return nil
    }
    return target
  }

  static func readDocumentFileSync(relPath: String) throws -> String? {
    guard let url = resolveSafeDocumentUrl(relPath: relPath),
          FileManager.default.fileExists(atPath: url.path) else {
      return nil
    }
    return try? String(contentsOf: url, encoding: .utf8)
  }

  static func writeDocumentFile(relPath: String, content: String) throws {
    guard let url = resolveSafeDocumentUrl(relPath: relPath) else {
      return
    }
    let fm = FileManager.default
    let parent = url.deletingLastPathComponent()
    if !fm.fileExists(atPath: parent.path) {
      try fm.createDirectory(at: parent, withIntermediateDirectories: true)
    }
    try Data(content.utf8).write(to: url, options: [.atomic])
  }
}

@MainActor
private func topViewController() -> UIViewController? {
  let scenes = UIApplication.shared.connectedScenes
    .compactMap { $0 as? UIWindowScene }
    .filter { $0.activationState == .foregroundActive || $0.activationState == .foregroundInactive }
  let root = scenes.first?.windows.first(where: { $0.isKeyWindow })?.rootViewController
    ?? scenes.first?.windows.first?.rootViewController
  var top = root
  while let presented = top?.presentedViewController {
    top = presented
  }
  return top
}

private final class ImagePickerCoordinator: NSObject, PHPickerViewControllerDelegate, @unchecked Sendable {
  private static var active: ImagePickerCoordinator?
  private var continuation: CheckedContinuation<String, Never>?

  static func pick() async -> String {
    await withCheckedContinuation { cont in
      DispatchQueue.main.async {
        guard let presenter = topViewController() else {
          cont.resume(returning: "")
          return
        }
        let coordinator = ImagePickerCoordinator()
        coordinator.continuation = cont
        active = coordinator

        var config = PHPickerConfiguration(photoLibrary: .shared())
        config.selectionLimit = 1
        config.filter = .images
        let picker = PHPickerViewController(configuration: config)
        picker.delegate = coordinator
        presenter.present(picker, animated: true)
      }
    }
  }

  private func finish(_ result: String) {
    let cont = continuation
    continuation = nil
    ImagePickerCoordinator.active = nil
    cont?.resume(returning: result)
  }

  func picker(_ picker: PHPickerViewController, didFinishPicking results: [PHPickerResult]) {
    picker.dismiss(animated: true)
    guard let item = results.first?.itemProvider, item.canLoadObject(ofClass: UIImage.self) else {
      finish("")
      return
    }
    let suggestedName = item.suggestedName ?? "photo"
    item.loadObject(ofClass: UIImage.self) { [weak self] object, _ in
      guard let self else { return }
      guard let rawImage = object as? UIImage else {
        self.finish("")
        return
      }
      let resized = Self.downscale(rawImage, maxDimension: 1536)
      guard let jpeg = resized.jpegData(compressionQuality: 0.82) else {
        self.finish("")
        return
      }
      let payload: [String: Any] = [
        "name": "\(suggestedName).jpg",
        "mimeType": "image/jpeg",
        "dataBase64": jpeg.base64EncodedString(),
        "width": Int(resized.size.width),
        "height": Int(resized.size.height),
      ]
      if let data = try? JSONSerialization.data(withJSONObject: payload),
         let json = String(data: data, encoding: .utf8) {
        self.finish(json)
      } else {
        self.finish("")
      }
    }
  }

  private static func downscale(_ image: UIImage, maxDimension: CGFloat) -> UIImage {
    let maxSide = max(image.size.width, image.size.height)
    guard maxSide > maxDimension, maxSide > 0 else { return image }
    let scale = maxDimension / maxSide
    let targetSize = CGSize(width: floor(image.size.width * scale), height: floor(image.size.height * scale))
    let format = UIGraphicsImageRendererFormat()
    format.scale = 1.0
    let renderer = UIGraphicsImageRenderer(size: targetSize, format: format)
    return renderer.image { _ in
      image.draw(in: CGRect(origin: .zero, size: targetSize))
    }
  }
}

private final class QrScannerViewController: UIViewController, AVCaptureMetadataOutputObjectsDelegate {
  var onResult: ((String) -> Void)?
  private var session: AVCaptureSession?
  private var previewLayer: AVCaptureVideoPreviewLayer?
  private var finished = false

  override func viewDidLoad() {
    super.viewDidLoad()
    view.backgroundColor = .black

    let cancelBtn = UIButton(type: .system)
    cancelBtn.setTitle("Cancel", for: .normal)
    cancelBtn.setTitleColor(.white, for: .normal)
    cancelBtn.titleLabel?.font = .systemFont(ofSize: 15, weight: .semibold)
    cancelBtn.backgroundColor = UIColor(white: 0.14, alpha: 0.9)
    cancelBtn.layer.cornerRadius = 18
    cancelBtn.contentEdgeInsets = UIEdgeInsets(top: 8, left: 16, bottom: 8, right: 16)
    cancelBtn.translatesAutoresizingMaskIntoConstraints = false
    cancelBtn.addTarget(self, action: #selector(handleCancel), for: .touchUpInside)

    let hint = UILabel()
    hint.text = "Scan OpenAgents pairing QR code"
    hint.textColor = .white
    hint.font = .systemFont(ofSize: 15, weight: .semibold)
    hint.textAlignment = .center
    hint.translatesAutoresizingMaskIntoConstraints = false

    let capSession = AVCaptureSession()
    if let device = AVCaptureDevice.default(for: .video),
       let input = try? AVCaptureDeviceInput(device: device),
       capSession.canAddInput(input) {
      capSession.addInput(input)
      let output = AVCaptureMetadataOutput()
      if capSession.canAddOutput(output) {
        capSession.addOutput(output)
        output.setMetadataObjectsDelegate(self, queue: .main)
        output.metadataObjectTypes = [.qr]
      }
      let preview = AVCaptureVideoPreviewLayer(session: capSession)
      preview.videoGravity = .resizeAspectFill
      preview.frame = view.bounds
      view.layer.addSublayer(preview)
      self.previewLayer = preview
      self.session = capSession
      DispatchQueue.global(qos: .userInitiated).async {
        capSession.startRunning()
      }
    } else {
      hint.text = "Camera unavailable on this device"
    }

    view.addSubview(cancelBtn)
    view.addSubview(hint)
    NSLayoutConstraint.activate([
      cancelBtn.topAnchor.constraint(equalTo: view.safeAreaLayoutGuide.topAnchor, constant: 16),
      cancelBtn.leadingAnchor.constraint(equalTo: view.leadingAnchor, constant: 16),
      hint.bottomAnchor.constraint(equalTo: view.safeAreaLayoutGuide.bottomAnchor, constant: -32),
      hint.centerXAnchor.constraint(equalTo: view.centerXAnchor),
    ])
  }

  override func viewDidLayoutSubviews() {
    super.viewDidLayoutSubviews()
    previewLayer?.frame = view.bounds
  }

  override func viewWillDisappear(_ animated: Bool) {
    super.viewWillDisappear(animated)
    stopCapture()
    if !finished {
      finished = true
      onResult?("")
    }
  }

  private func stopCapture() {
    if let cap = session, cap.isRunning {
      DispatchQueue.global(qos: .userInitiated).async {
        cap.stopRunning()
      }
    }
  }

  @objc private func handleCancel() {
    guard !finished else { return }
    finished = true
    stopCapture()
    dismiss(animated: true) { [weak self] in
      self?.onResult?("")
    }
  }

  func metadataOutput(
    _ output: AVCaptureMetadataOutput,
    didOutput metadataObjects: [AVMetadataObject],
    from connection: AVCaptureConnection
  ) {
    guard !finished,
          let obj = metadataObjects.first as? AVMetadataMachineReadableCodeObject,
          let value = obj.stringValue,
          !value.isEmpty else {
      return
    }
    finished = true
    stopCapture()
    UINotificationFeedbackGenerator().notificationOccurred(.success)
    dismiss(animated: true) { [weak self] in
      self?.onResult?(value)
    }
  }
}

private enum QrScannerCoordinator {
  static func scan() async -> String {
    await withCheckedContinuation { cont in
      DispatchQueue.main.async {
        guard let presenter = topViewController() else {
          cont.resume(returning: "")
          return
        }
        let vc = QrScannerViewController()
        vc.modalPresentationStyle = .pageSheet
        vc.onResult = { scanned in
          cont.resume(returning: scanned)
        }
        presenter.present(vc, animated: true)
      }
    }
  }
}

private final class BonjourScanSession: @unchecked Sendable {
  struct FoundHost: Encodable {
    let hostName: String
    let url: String
    let serverId: String
  }

  private let queue = DispatchQueue(label: "com.openagents.app.bonjour")
  private var results: [String: FoundHost] = [:]
  private var resolvedOnce = false
  private var browser: NWBrowser?

  func start(timeoutMs: Double, completion: @escaping @Sendable (String) -> Void) {
    let params = NWParameters()
    params.includePeerToPeer = true
    let nwBrowser = NWBrowser(
      for: .bonjourWithTXTRecord(type: "_psionic._tcp", domain: "local."),
      using: params
    )
    self.browser = nwBrowser

    let finish: @Sendable () -> Void = {
      guard !self.resolvedOnce else { return }
      self.resolvedOnce = true
      self.browser?.cancel()
      self.browser = nil
      let list = Array(self.results.values)
      if let data = try? JSONEncoder().encode(list), let json = String(data: data, encoding: .utf8) {
        completion(json)
      } else {
        completion("[]")
      }
    }

    nwBrowser.browseResultsChangedHandler = { browseResults, _ in
      for result in browseResults {
        guard case .service(let name, _, _, _) = result.endpoint else { continue }
        var serverId = ""
        var hostLabel = name
        var port = 49375
        var resolvedHost = ""

        if case .bonjour(let txt) = result.metadata {
          if let sid = txt["sid"], !sid.isEmpty { serverId = sid }
          if let h = txt["host"], !h.isEmpty { resolvedHost = h }
          if let hn = txt["name"], !hn.isEmpty { hostLabel = hn }
          if let pStr = txt["port"], let p = Int(pStr), p > 0 { port = p }
        }

        let targetHost = resolvedHost.isEmpty ? "\(name).local" : resolvedHost
        let url = "http://\(targetHost):\(port)"
        let key = serverId.isEmpty ? url : serverId
        self.results[key] = FoundHost(hostName: hostLabel, url: url, serverId: serverId)
      }
    }

    nwBrowser.stateUpdateHandler = { state in
      if case .failed = state {
        finish()
      }
    }

    nwBrowser.start(queue: queue)
    queue.asyncAfter(deadline: .now() + .milliseconds(Int(timeoutMs))) {
      finish()
    }
  }
}

private enum BonjourScanner {
  static func scan(timeoutMs: Double) async -> String {
    await withCheckedContinuation { continuation in
      let session = BonjourScanSession()
      session.start(timeoutMs: timeoutMs) { json in
        continuation.resume(returning: json)
      }
    }
  }
}
