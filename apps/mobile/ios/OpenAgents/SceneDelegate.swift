import NitroUIRuntime
import UIKit

/// Global non-blocking tap recognizer that dismisses the software keyboard whenever
/// the user taps anywhere outside an editable text input (`UITextField` or editable `UITextView`).
/// Because `cancelsTouchesInView = false`, buttons, rows, and switches still handle the tap normally.
private final class OAGlobalKeyboardDismissDelegate: NSObject, UIGestureRecognizerDelegate {
  func gestureRecognizer(_ gestureRecognizer: UIGestureRecognizer, shouldReceive touch: UITouch) -> Bool {
    var current: UIView? = touch.view
    while let view = current {
      if view is UITextField {
        return false
      }
      if let textView = view as? UITextView, textView.isEditable {
        return false
      }
      current = view.superview
    }
    return true
  }

  func gestureRecognizer(
    _ gestureRecognizer: UIGestureRecognizer,
    shouldRecognizeSimultaneouslyWith otherGestureRecognizer: UIGestureRecognizer
  ) -> Bool {
    return true
  }
}

final class SceneDelegate: NitroUISceneDelegate {
  private let keyboardDismissDelegate = OAGlobalKeyboardDismissDelegate()

  override func scene(
    _ scene: UIScene,
    willConnectTo session: UISceneSession,
    options connectionOptions: UIScene.ConnectionOptions
  ) {
    AppDelegate.markStartupPhase("Scene connecting")
    if let firstUrl = connectionOptions.urlContexts.first?.url {
      Self.persistPendingDeepLink(firstUrl)
    }
    super.scene(scene, willConnectTo: session, options: connectionOptions)
    let background = UIColor(named: "LaunchBackground") ?? .black
    window?.backgroundColor = background
    window?.rootViewController?.view.backgroundColor = background

    if let targetWindow = window {
      let dismissTap = UITapGestureRecognizer(
        target: self,
        action: #selector(handleGlobalOutsideTap)
      )
      dismissTap.cancelsTouchesInView = false
      dismissTap.delaysTouchesBegan = false
      dismissTap.delaysTouchesEnded = false
      dismissTap.delegate = keyboardDismissDelegate
      targetWindow.addGestureRecognizer(dismissTap)
    }
  }

  override func scene(_ scene: UIScene, openURLContexts URLContexts: Set<UIOpenURLContext>) {
    if let firstUrl = URLContexts.first?.url {
      Self.persistPendingDeepLink(firstUrl)
    }
    super.scene(scene, openURLContexts: URLContexts)
  }

  private static func persistPendingDeepLink(_ url: URL) {
    guard let scheme = url.scheme?.lowercased(),
          scheme == "openagents" || scheme == "com.openagents.app" else {
      return
    }
    guard let docsDir = FileManager.default.urls(for: .documentDirectory, in: .userDomainMask).first else {
      return
    }
    let target = docsDir.appendingPathComponent("oa-pending-deep-link.txt")
    try? url.absoluteString.write(to: target, atomically: true, encoding: .utf8)
  }

  @objc private func handleGlobalOutsideTap() {
    window?.endEditing(true)
  }
}
