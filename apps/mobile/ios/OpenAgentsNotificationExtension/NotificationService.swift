import Foundation
import UserNotifications

/// Zero-Hermes, zero-Nitro JS runtime `UNNotificationServiceExtension` (`< 4 MB` RSS)
/// decrypting OpenAgents V2 E2EE push payloads (`ECDH P-256` + `HKDF-SHA256` + `AES-256-GCM`)
/// using the shared `group.com.openagents.app` Keychain keypair.
///
/// Strictly fails closed to generic `"Agent update"` if decryption fails or expires —
/// NEVER falls back to plaintext APNs alert fields.
final class NotificationService: UNNotificationServiceExtension {
  private var contentHandler: ((UNNotificationContent) -> Void)?
  private var bestAttemptContent: UNMutableNotificationContent?

  override func didReceive(
    _ request: UNNotificationRequest,
    withContentHandler contentHandler: @escaping (UNNotificationContent) -> Void
  ) {
    self.contentHandler = contentHandler
    guard let mutable = (request.content.mutableCopy() as? UNMutableNotificationContent) else {
      let fallback = UNMutableNotificationContent()
      contentHandler(OAPushNotificationMutator.applyFailClosedFallback(fallback))
      return
    }
    self.bestAttemptContent = mutable
    let mutated = OAPushNotificationMutator.decryptAndMutateNotification(
      content: mutable,
      store: OAPushKeychainStore.shared
    )
    contentHandler(mutated)
  }

  override func serviceExtensionTimeWillExpire() {
    if let contentHandler {
      let content = bestAttemptContent ?? UNMutableNotificationContent()
      contentHandler(OAPushNotificationMutator.applyFailClosedFallback(content))
    }
  }
}
