import Foundation
import UserNotifications

/// Zero-WebKit, zero-Hermes `< 4 MB` RSS `UNNotificationServiceExtension` decrypting OpenAgents
/// V2 E2EE push wakes (`ECDH P-256` + `HKDF-SHA256` + `AES-256-GCM`) and enforcing `#authority`
/// Coax `psi_pmc_can_inline_approve(truncated, !approvalId.isEmpty)`.
final class NotificationService: UNNotificationServiceExtension {
  private var contentHandler: ((UNNotificationContent) -> Void)?
  private var bestAttemptContent: UNMutableNotificationContent?

  override func didReceive(
    _ request: UNNotificationRequest,
    withContentHandler contentHandler: @escaping (UNNotificationContent) -> Void
  ) {
    self.contentHandler = contentHandler
    guard let mutable = (request.content.mutableCopy() as? UNMutableNotificationContent) else {
      contentHandler(request.content)
      return
    }
    self.bestAttemptContent = mutable
    let mutated = PsionicNotificationMutator.decryptAndMutateNotification(
      content: mutable,
      vault: KeychainHostVault.shared
    )
    contentHandler(mutated)
  }

  override func serviceExtensionTimeWillExpire() {
    if let contentHandler, let bestAttemptContent {
      bestAttemptContent.categoryIdentifier = PsionicPushCategory.openOnly
      contentHandler(bestAttemptContent)
    }
  }
}
