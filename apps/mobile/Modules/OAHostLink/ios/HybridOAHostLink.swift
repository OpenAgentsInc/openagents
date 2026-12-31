internal import Dispatch
internal import Foundation
internal import Network
internal import NitroModules
internal import UIKit

private typealias SseFrameCallback = any Callback<(String, String, String, String), Void>
private typealias SseErrorCallback = any Callback<(String, Double, String), Void>
private typealias NetworkChangeCallback = any Callback<(String), Void>

/// Incremental UTF-8 Server-Sent Events (`text/event-stream`) delegate backed by `URLSession`.
private final class NativeSseStreamSession: NSObject, URLSessionDataDelegate, @unchecked Sendable {
  let streamId: String
  private let onFrame: @Sendable (String, String, String, String) -> Void
  private let onError: @Sendable (String, Double, String) -> Void
  private let onFinished: @Sendable (String, NativeSseStreamSession) -> Void

  private let lock = NSLock()
  private var session: URLSession?
  private var task: URLSessionDataTask?
  private var watchdogTimer: DispatchSourceTimer?
  private let watchdogQueue = DispatchQueue(label: "com.openagents.app.oahostlink.sse.watchdog")

  private var lineBuffer = Data()
  private var currentEvent = "message"
  private var currentId = ""
  private var currentDataLines: [String] = []
  private var intentionallyCancelled = false
  private var errorEmitted = false

  init(
    streamId: String,
    onFrame: @escaping @Sendable (String, String, String, String) -> Void,
    onError: @escaping @Sendable (String, Double, String) -> Void,
    onFinished: @escaping @Sendable (String, NativeSseStreamSession) -> Void
  ) {
    self.streamId = streamId
    self.onFrame = onFrame
    self.onError = onError
    self.onFinished = onFinished
    super.init()
  }

  func start(url: URL, authToken: String, lastEventId: String?) {
    let config = URLSessionConfiguration.ephemeral
    config.timeoutIntervalForRequest = 45.0
    config.timeoutIntervalForResource = 0 // Unbounded streaming lifetime
    config.waitsForConnectivity = false
    config.requestCachePolicy = .reloadIgnoringLocalCacheData

    let delegateQueue = OperationQueue()
    delegateQueue.name = "com.openagents.app.oahostlink.sse.\(streamId)"
    delegateQueue.maxConcurrentOperationCount = 1

    let urlSession = URLSession(configuration: config, delegate: self, delegateQueue: delegateQueue)

    var request = URLRequest(url: url)
    request.httpMethod = "GET"
    request.cachePolicy = .reloadIgnoringLocalCacheData
    request.setValue("text/event-stream", forHTTPHeaderField: "Accept")
    request.setValue("gzip", forHTTPHeaderField: "Accept-Encoding")
    request.setValue("no-cache", forHTTPHeaderField: "Cache-Control")
    let trimmedToken = authToken.trimmingCharacters(in: .whitespacesAndNewlines)
    if !trimmedToken.isEmpty {
      request.setValue("Bearer \(trimmedToken)", forHTTPHeaderField: "Authorization")
    }
    if let lastId = lastEventId?.trimmingCharacters(in: .whitespacesAndNewlines), !lastId.isEmpty {
      request.setValue(lastId, forHTTPHeaderField: "Last-Event-ID")
    }

    let dataTask = urlSession.dataTask(with: request)
    lock.lock()
    self.session = urlSession
    self.task = dataTask
    lock.unlock()

    armWatchdog(seconds: 10.0)
    dataTask.resume()
  }

  func cancel() {
    lock.lock()
    intentionallyCancelled = true
    let activeTask = task
    let activeSession = session
    task = nil
    session = nil
    lock.unlock()

    cancelWatchdog()
    activeTask?.cancel()
    activeSession?.invalidateAndCancel()
  }

  private func armWatchdog(seconds: Double) {
    cancelWatchdog()
    let timer = DispatchSource.makeTimerSource(queue: watchdogQueue)
    timer.schedule(deadline: .now() + seconds)
    timer.setEventHandler { [weak self] in
      guard let self else { return }
      let shouldEmit: Bool = self.lock.withLock {
        if self.intentionallyCancelled || self.errorEmitted { return false }
        self.errorEmitted = true
        return true
      }
      if shouldEmit {
        self.emitTerminalError(code: -1001, message: "SSE stream watchdog timeout")
      }
    }
    lock.lock()
    watchdogTimer = timer
    lock.unlock()
    timer.resume()
  }

  private func cancelWatchdog() {
    lock.lock()
    let timer = watchdogTimer
    watchdogTimer = nil
    lock.unlock()
    timer?.cancel()
  }

  private func emitTerminalError(code: Double, message: String) {
    cancelWatchdog()
    lock.lock()
    let activeTask = task
    let activeSession = session
    task = nil
    session = nil
    lock.unlock()

    activeTask?.cancel()
    activeSession?.invalidateAndCancel()
    onFinished(streamId, self)
    onError(streamId, code, message)
  }

  // MARK: - URLSessionDataDelegate

  func urlSession(
    _ session: URLSession,
    dataTask: URLSessionDataTask,
    didReceive response: URLResponse,
    completionHandler: @escaping (URLSession.ResponseDisposition) -> Void
  ) {
    if let http = response as? HTTPURLResponse, (200..<300).contains(http.statusCode) {
      armWatchdog(seconds: 45.0)
      completionHandler(.allow)
    } else {
      let statusCode = Double((response as? HTTPURLResponse)?.statusCode ?? 0)
      let shouldEmit: Bool = lock.withLock {
        if intentionallyCancelled || errorEmitted { return false }
        errorEmitted = true
        return true
      }
      completionHandler(.cancel)
      if shouldEmit {
        emitTerminalError(code: statusCode, message: "SSE HTTP \(Int(statusCode))")
      }
    }
  }

  func urlSession(_ session: URLSession, dataTask: URLSessionDataTask, didReceive data: Data) {
    let cancelled = lock.withLock { intentionallyCancelled }
    if cancelled { return }

    armWatchdog(seconds: 45.0)
    lineBuffer.append(data)

    while let nlIndex = lineBuffer.firstIndex(of: 0x0A) {
      var lineData = lineBuffer[lineBuffer.startIndex..<nlIndex]
      lineBuffer.removeSubrange(lineBuffer.startIndex...nlIndex)
      if lineData.last == 0x0D {
        lineData = lineData.dropLast()
      }
      let line = String(decoding: lineData, as: UTF8.self)
      processLine(line)
    }
  }

  func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: Error?) {
    cancelWatchdog()

    // Flush any trailing unterminated frame when server closes cleanly.
    if error == nil && !lineBuffer.isEmpty {
      var trailing = lineBuffer
      lineBuffer.removeAll(keepingCapacity: false)
      if trailing.last == 0x0D {
        trailing.removeLast()
      }
      processLine(String(decoding: trailing, as: UTF8.self))
      processLine("")
    }

    let (wasCancelled, alreadyErrored, activeSession): (Bool, Bool, URLSession?) = lock.withLock {
      let c = intentionallyCancelled
      let e = errorEmitted
      if !c && !e {
        errorEmitted = true
      }
      let s = self.session
      self.session = nil
      self.task = nil
      return (c, e, s)
    }

    activeSession?.invalidateAndCancel()
    onFinished(streamId, self)

    if wasCancelled || alreadyErrored {
      return
    }

    if let error {
      let nsError = error as NSError
      if nsError.domain == NSURLErrorDomain && nsError.code == NSURLErrorCancelled {
        return
      }
      onError(streamId, Double(nsError.code), nsError.localizedDescription)
    } else {
      onError(streamId, 0.0, "SSE stream closed by peer")
    }
  }

  private func processLine(_ line: String) {
    if line.isEmpty {
      if !currentDataLines.isEmpty {
        let payload = currentDataLines.joined(separator: "\n")
        let eventType = currentEvent.isEmpty ? "message" : currentEvent
        let eventId = currentId
        currentEvent = "message"
        currentDataLines.removeAll(keepingCapacity: true)
        onFrame(streamId, eventType, payload, eventId)
      } else {
        currentEvent = "message"
      }
      return
    }

    if line.hasPrefix(":") {
      // Heartbeat/comment frame — watchdog already refreshed.
      return
    }

    if line.hasPrefix("event:") {
      currentEvent = String(line.dropFirst(6)).trimmingCharacters(in: .whitespaces)
    } else if line.hasPrefix("id:") {
      let candidate = String(line.dropFirst(3)).trimmingCharacters(in: .whitespaces)
      if !candidate.contains("\0") {
        currentId = candidate
      }
    } else if line.hasPrefix("data:") {
      var val = String(line.dropFirst(5))
      if val.hasPrefix(" ") {
        val.removeFirst()
      }
      currentDataLines.append(val)
    }
  }
}

/// Process-wide coordinator for native SSE streams, `NWPathMonitor`, and background duration tracking.
private final class OAHostLinkCoordinator: @unchecked Sendable {
  static let shared = OAHostLinkCoordinator()

  private let lock = NSLock()
  private var streams: [String: NativeSseStreamSession] = [:]
  private var sseFrameListener: SseFrameCallback?
  private var sseErrorListener: SseErrorCallback?
  private var networkChangeListener: NetworkChangeCallback?

  private var lastNetworkStatus: String?
  private let pathMonitor = NWPathMonitor()
  private let pathQueue = DispatchQueue(label: "com.openagents.app.oahostlink.netpath")

  private var backgroundedAtMs: Double?
  private var lastBackgroundDurationMs: Double = 0.0

  private init() {
    installLifecycleObservers()
    startNetworkMonitoring()
  }

  private func installLifecycleObservers() {
    let center = NotificationCenter.default
    let leaveNotifications: [Notification.Name] = [
      UIApplication.willResignActiveNotification,
      UIApplication.didEnterBackgroundNotification,
      UIScene.willDeactivateNotification,
      UIScene.didEnterBackgroundNotification,
    ]
    for name in leaveNotifications {
      center.addObserver(forName: name, object: nil, queue: .main) { [weak self] _ in
        self?.recordBackgroundEntry()
      }
    }

    let resumeNotifications: [Notification.Name] = [
      UIApplication.didBecomeActiveNotification,
      UIScene.didActivateNotification,
    ]
    for name in resumeNotifications {
      center.addObserver(forName: name, object: nil, queue: .main) { [weak self] _ in
        self?.recordForegroundResume()
      }
    }
  }

  private func recordBackgroundEntry() {
    let nowMs = Date().timeIntervalSince1970 * 1000.0
    lock.lock()
    if backgroundedAtMs == nil {
      backgroundedAtMs = nowMs
    }
    lock.unlock()
  }

  private func recordForegroundResume() {
    let nowMs = Date().timeIntervalSince1970 * 1000.0
    lock.lock()
    if let started = backgroundedAtMs {
      lastBackgroundDurationMs = max(0.0, nowMs - started)
      backgroundedAtMs = nil
    }
    lock.unlock()
  }

  private func startNetworkMonitoring() {
    pathMonitor.pathUpdateHandler = { [weak self] path in
      guard let self else { return }
      let nextStatus = Self.describePath(path)
      let callback: NetworkChangeCallback? = self.lock.withLock {
        let prev = self.lastNetworkStatus
        self.lastNetworkStatus = nextStatus
        guard prev != nil, prev != nextStatus else { return nil }
        return self.networkChangeListener
      }
      callback?.callAndForget(nextStatus)
    }
    pathMonitor.start(queue: pathQueue)
  }

  private static func describePath(_ path: NWPath) -> String {
    guard path.status == .satisfied else { return "offline" }
    if path.usesInterfaceType(.wifi) { return "wifi" }
    if path.usesInterfaceType(.cellular) { return "cellular" }
    if path.usesInterfaceType(.wiredEthernet) { return "wired" }
    return "other"
  }

  func openSseStream(streamId: String, url: String, authToken: String, lastEventId: String?) {
    closeSseStream(streamId: streamId)

    guard let parsedUrl = URL(string: url.trimmingCharacters(in: .whitespacesAndNewlines)),
          let scheme = parsedUrl.scheme?.lowercased(),
          scheme == "http" || scheme == "https" else {
      emitError(streamId: streamId, code: 400.0, message: "Invalid SSE URL")
      return
    }

    let stream = NativeSseStreamSession(
      streamId: streamId,
      onFrame: { [weak self] sid, eventType, data, eventId in
        self?.emitFrame(streamId: sid, eventType: eventType, data: data, eventId: eventId)
      },
      onError: { [weak self] sid, code, message in
        self?.emitError(streamId: sid, code: code, message: message)
      },
      onFinished: { [weak self] sid, finishedStream in
        self?.removeStreamIfMatching(streamId: sid, stream: finishedStream)
      }
    )

    lock.lock()
    streams[streamId] = stream
    lock.unlock()

    stream.start(url: parsedUrl, authToken: authToken, lastEventId: lastEventId)
  }

  func closeSseStream(streamId: String) {
    let existing: NativeSseStreamSession? = lock.withLock {
      streams.removeValue(forKey: streamId)
    }
    existing?.cancel()
  }

  private func removeStreamIfMatching(streamId: String, stream: NativeSseStreamSession) {
    lock.lock()
    if streams[streamId] === stream {
      streams.removeValue(forKey: streamId)
    }
    lock.unlock()
  }

  func setSseFrameListener(_ callback: SseFrameCallback?) {
    lock.lock()
    sseFrameListener = callback
    lock.unlock()
  }

  func setSseErrorListener(_ callback: SseErrorCallback?) {
    lock.lock()
    sseErrorListener = callback
    lock.unlock()
  }

  func setNetworkChangeListener(_ callback: NetworkChangeCallback?) {
    lock.lock()
    networkChangeListener = callback
    lock.unlock()
  }

  func getLastBackgroundDurationMs() -> Double {
    lock.withLock { lastBackgroundDurationMs }
  }

  private func emitFrame(streamId: String, eventType: String, data: String, eventId: String) {
    let listener = lock.withLock { sseFrameListener }
    listener?.callAndForget(streamId, eventType, data, eventId)
  }

  private func emitError(streamId: String, code: Double, message: String) {
    let listener = lock.withLock { sseErrorListener }
    listener?.callAndForget(streamId, code, message)
  }
}

final class HybridOAHostLink: HybridOAHostLinkSpec {
  static func openSseStream(
    streamId: String,
    url: String,
    authToken: String,
    lastEventId: String?
  ) throws {
    OAHostLinkCoordinator.shared.openSseStream(
      streamId: streamId,
      url: url,
      authToken: authToken,
      lastEventId: lastEventId
    )
  }

  static func closeSseStream(streamId: String) throws {
    OAHostLinkCoordinator.shared.closeSseStream(streamId: streamId)
  }

  static func setSseFrameListener(
    callback: (any Callback<(String, String, String, String), Void>)?
  ) throws {
    OAHostLinkCoordinator.shared.setSseFrameListener(callback)
  }

  static func setSseErrorListener(
    callback: (any Callback<(String, Double, String), Void>)?
  ) throws {
    OAHostLinkCoordinator.shared.setSseErrorListener(callback)
  }

  static func setNetworkChangeListener(
    callback: (any Callback<(String), Void>)?
  ) throws {
    OAHostLinkCoordinator.shared.setNetworkChangeListener(callback)
  }

  static func getLastBackgroundDurationMs() throws -> Double {
    OAHostLinkCoordinator.shared.getLastBackgroundDurationMs()
  }
}
