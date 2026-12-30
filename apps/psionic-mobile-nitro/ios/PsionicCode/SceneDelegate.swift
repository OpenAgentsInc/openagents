import NitroUIRuntime
import PsiPlatform
import UIKit

final class SceneDelegate: NitroUISceneDelegate {
  override func scene(
    _ scene: UIScene,
    willConnectTo session: UISceneSession,
    options connectionOptions: UIScene.ConnectionOptions
  ) {
    AppDelegate.markStartupPhase("Scene connecting")
    super.scene(scene, willConnectTo: session, options: connectionOptions)
    let background = UIColor(named: "LaunchBackground") ?? .black
    window?.backgroundColor = background
    window?.rootViewController?.view.backgroundColor = background
    for context in connectionOptions.urlContexts { PsiAppEvents.shared.open(context.url) }
    for activity in connectionOptions.userActivities { openUniversalLink(activity) }
    if let shortcutItem = connectionOptions.shortcutItem {
      PsiAppEvents.shared.openShortcut(shortcutItem)
    }
  }

  func scene(_ scene: UIScene, openURLContexts URLContexts: Set<UIOpenURLContext>) {
    for context in URLContexts { PsiAppEvents.shared.open(context.url) }
  }

  func scene(_ scene: UIScene, continue userActivity: NSUserActivity) {
    openUniversalLink(userActivity)
  }

  func windowScene(
    _ windowScene: UIWindowScene,
    performActionFor shortcutItem: UIApplicationShortcutItem,
    completionHandler: @escaping (Bool) -> Void
  ) {
    PsiAppEvents.shared.openShortcut(shortcutItem)
    completionHandler(true)
  }

  private func openUniversalLink(_ userActivity: NSUserActivity) {
    guard userActivity.activityType == NSUserActivityTypeBrowsingWeb,
      let url = userActivity.webpageURL
    else { return }
    PsiAppEvents.shared.open(url)
  }
}
