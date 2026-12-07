// Firm reason: 6 (iOS zero-secret local + APNs remote notification registration & background grace window via UserNotifications and UIApplication, #14438).
import Foundation
import UIKit
import UserNotifications

extension Notification.Name {
    static let oaPushTokenRotated = Notification.Name("oa.mobile.pushTokenRotated")
}

@MainActor
final class TurnNotifications {
    static let shared = TurnNotifications()

    private static let apnsTokenDefaultsKey = "OAApnsDeviceTokenHexV1"

    private var backgroundTaskID: UIBackgroundTaskIdentifier = .invalid
    private var requestedAuthorization = false
    private(set) var apnsDeviceTokenHex: String? = {
        let saved = UserDefaults.standard.string(forKey: apnsTokenDefaultsKey)?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        return saved.isEmpty ? nil : saved
    }()
    private(set) var lastRegistrationError: String?

    var apsEnvironment: String {
        #if DEBUG
        return "sandbox"
        #else
        return "production"
        #endif
    }

    private var isUITestEnvironment: Bool {
        let env = ProcessInfo.processInfo.environment
        let args = ProcessInfo.processInfo.arguments
        return args.contains("-OAResetStateForTests")
            || env["XCTestConfigurationFilePath"] != nil
    }

    static func encodeDeviceTokenHex(_ data: Data) -> String {
        data.map { String(format: "%02x", $0) }.joined()
    }

    func didRegisterRemoteDeviceToken(_ data: Data) {
        let hex = Self.encodeDeviceTokenHex(data)
        guard !hex.isEmpty else { return }
        apnsDeviceTokenHex = hex
        lastRegistrationError = nil
        UserDefaults.standard.set(hex, forKey: Self.apnsTokenDefaultsKey)
        NotificationCenter.default.post(name: .oaPushTokenRotated, object: hex)
    }

    func didFailRemoteRegistration(_ error: Error) {
        lastRegistrationError = error.localizedDescription
    }

    func authorizationStatusString() async -> String {
        let settings = await UNUserNotificationCenter.current().notificationSettings()
        switch settings.authorizationStatus {
        case .authorized: return "authorized"
        case .denied: return "denied"
        case .provisional: return "provisional"
        case .ephemeral: return "authorized"
        case .notDetermined: return "not_determined"
        @unknown default: return "not_determined"
        }
    }

    func requestPushRegistration(requestPermission: Bool) async -> String {
        if requestPermission && !isUITestEnvironment {
            requestedAuthorization = true
            _ = try? await UNUserNotificationCenter.current().requestAuthorization(options: [.alert, .sound, .badge])
        }
        let status = await authorizationStatusString()
        if (status == "authorized" || status == "provisional") && !isUITestEnvironment {
            UIApplication.shared.registerForRemoteNotifications()
        }
        return status
    }

    func requestAuthorizationIfNeeded() {
        guard !requestedAuthorization, !isUITestEnvironment else { return }
        requestedAuthorization = true
        UNUserNotificationCenter.current().requestAuthorization(options: [.alert, .sound, .badge]) { granted, _ in
            guard granted else { return }
            Task { @MainActor in
                UIApplication.shared.registerForRemoteNotifications()
            }
        }
    }

    /// Posts strictly zero-secret local notifications when the app is backgrounded.
    func notifyBackgroundEvent(kind: String, title: String) {
        guard !isUITestEnvironment else { return }
        guard UIApplication.shared.applicationState != .active else { return }

        let content = UNMutableNotificationContent()
        content.title = "OpenAgents"
        if kind == "approval" {
            content.body = "OpenAgents is waiting for your approval."
        } else {
            content.body = title.isEmpty ? "OpenAgents finished your turn." : title
        }
        content.sound = .default

        let request = UNNotificationRequest(
            identifier: "oa-turn-\(kind)-\(UUID().uuidString)",
            content: content,
            trigger: nil
        )
        UNUserNotificationCenter.current().add(request)
    }

    func beginBackgroundGracePeriod(activeTurnRunning: Bool) {
        guard activeTurnRunning, !isUITestEnvironment else { return }
        requestAuthorizationIfNeeded()
        endBackgroundGracePeriod()
        backgroundTaskID = UIApplication.shared.beginBackgroundTask(withName: "OpenAgentsActiveTurn") { [weak self] in
            Task { @MainActor in
                self?.endBackgroundGracePeriod()
            }
        }
    }

    func endBackgroundGracePeriod() {
        if backgroundTaskID != .invalid {
            UIApplication.shared.endBackgroundTask(backgroundTaskID)
            backgroundTaskID = .invalid
        }
    }
}
