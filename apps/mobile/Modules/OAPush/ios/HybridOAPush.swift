internal import Foundation
internal import NitroModules
internal import UIKit
public import UserNotifications

/// Native iOS HybridObject for OpenAgents E2EE Push Notifications (`OAPush`).
/// - Hardware-backed per-device ECDH P-256 keypair in shared Keychain (`group.com.openagents.app`)
/// - Lock Screen & Apple Watch `APPROVAL_REQUIRED` category (`APPROVE_ACTION` + destructive `DENY_ACTION`)
/// - Fail-closed V2 E2EE envelope decryption (`ECDH P-256` + `HKDF-SHA256` + `AES-256-GCM`)
final class HybridOAPush: HybridOAPushSpec {
  /// NotificationCenter event posted when a user taps Approve or Deny from Lock Screen / Apple Watch.
  static let approvalActionNotification = Notification.Name("com.openagents.app.pushApprovalAction")

  static func getDevicePublicKeyBase64() throws -> String {
    return OAPushKeychainStore.shared.getOrCreateKeyPair().publicKeySpkiBase64Url
  }

  static func getPermissionStatus() throws -> any Promise<String> {
    return .async {
      let settings = await UNUserNotificationCenter.current().notificationSettings()
      switch settings.authorizationStatus {
      case .authorized:
        return "authorized"
      case .denied:
        return "denied"
      case .provisional:
        return "provisional"
      case .ephemeral:
        return "ephemeral"
      case .notDetermined:
        return "not_determined"
      @unknown default:
        return "not_determined"
      }
    }
  }

  static func requestPermission() throws -> any Promise<Bool> {
    return .async {
      try? Self.registerNotificationCategories()
      let granted = (try? await UNUserNotificationCenter.current().requestAuthorization(
        options: [.alert, .badge, .sound]
      )) ?? false
      if granted {
        await MainActor.run {
          UIApplication.shared.registerForRemoteNotifications()
        }
      }
      return granted
    }
  }

  static func getPushToken() throws -> any Promise<String> {
    return .async {
      return OAPushKeychainStore.shared.getCachedPushToken() ?? ""
    }
  }

  static func registerNotificationCategories() throws {
    // Background actions (no `.foreground`) usable directly from Lock Screen & Apple Watch.
    // `APPROVE_ACTION` requires device authentication (Face ID / unlocked Apple Watch) while
    // executing silently in the background; `DENY_ACTION` is destructive and runs in background.
    let approveAction = UNNotificationAction(
      identifier: OAPushConstants.actionApprove,
      title: "Approve",
      options: [.authenticationRequired]
    )
    let denyAction = UNNotificationAction(
      identifier: OAPushConstants.actionDeny,
      title: "Deny",
      options: [.destructive]
    )

    let approvalCategory = UNNotificationCategory(
      identifier: OAPushConstants.categoryApprovalRequired,
      actions: [approveAction, denyAction],
      intentIdentifiers: [],
      options: [.customDismissAction]
    )
    let updateCategory = UNNotificationCategory(
      identifier: OAPushConstants.categoryAgentUpdate,
      actions: [],
      intentIdentifiers: [],
      options: [.customDismissAction]
    )

    UNUserNotificationCenter.current().setNotificationCategories([
      approvalCategory,
      updateCategory,
    ])
  }

  static func decryptTestEnvelope(envelopeJson: String) throws -> String {
    let keyPair = OAPushKeychainStore.shared.getOrCreateKeyPair()
    return OAPushE2eeCrypto.decryptEnvelopeJsonFailClosed(envelopeJson, keyPair: keyPair)
  }

  // MARK: - AppDelegate Hooks (called by host app upon APNs registration & action callbacks)

  static func handleDeviceToken(_ tokenData: Data) {
    let hex = tokenData.map { String(format: "%02x", $0) }.joined()
    guard !hex.isEmpty else { return }
    OAPushKeychainStore.shared.setCachedPushToken(hex)
  }

  static func handleNotificationActionResponse(
    _ response: UNNotificationResponse,
    completionHandler: @escaping () -> Void
  ) {
    let actionId = response.actionIdentifier
    let userInfo = response.notification.request.content.userInfo
    let context = userInfo["oaActionContext"] as? [String: Any] ?? [:]

    if actionId == OAPushConstants.actionApprove || actionId == OAPushConstants.actionDeny {
      let decision = (actionId == OAPushConstants.actionApprove) ? "allow" : "deny"
      let canInlineApprove = (context["canInlineApprove"] as? Bool) == true
      // Refuse blind approval if payload was truncated or missing approvalId.
      if decision == "allow" && !canInlineApprove {
        completionHandler()
        return
      }
      var eventPayload = context
      eventPayload["actionIdentifier"] = actionId
      eventPayload["decision"] = decision
      NotificationCenter.default.post(
        name: Self.approvalActionNotification,
        object: nil,
        userInfo: eventPayload
      )
    }
    completionHandler()
  }
}

/// Public entrypoints invoked from the host app's `AppDelegate` for APNs device token caching
/// and Lock Screen / Apple Watch notification action routing.
public enum OAPushAppDelegateBridge {
  public static func handleDeviceToken(_ tokenData: Data) {
    HybridOAPush.handleDeviceToken(tokenData)
  }

  public static func handleNotificationActionResponse(
    _ response: UNNotificationResponse,
    completionHandler: @escaping () -> Void
  ) {
    HybridOAPush.handleNotificationActionResponse(response, completionHandler: completionHandler)
  }
}
