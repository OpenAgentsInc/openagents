import NitroUIApp
import NitroUIDev
import NitroUIRuntime
import OAPush
import UIKit
import UserNotifications
import os

@main
final class AppDelegate: NitroUIAppDelegate, UNUserNotificationCenterDelegate {
  private static let startupLog = OSLog(
    subsystem: "com.openagents.app",
    category: .pointsOfInterest
  )

  static func markStartupPhase(_ phase: String) {
    os_signpost(.event, log: startupLog, name: "Startup phase", "%{public}@", phase)
  }

  override func application(
    _ application: UIApplication,
    didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]?
  ) -> Bool {
    Self.markStartupPhase("App delegate entered")
    UNUserNotificationCenter.current().delegate = self
    nitroUIRegisterAppModules()
    registerDevLoader()

    let barAppearance = UINavigationBarAppearance()
    if #available(iOS 26.0, *) {
      barAppearance.configureWithTransparentBackground()
    } else {
      barAppearance.configureWithOpaqueBackground()
      barAppearance.backgroundColor = UIColor(red: 10.0 / 255.0, green: 10.0 / 255.0, blue: 10.0 / 255.0, alpha: 1.0)
    }
    barAppearance.shadowColor = .clear
    let noirInk = UIColor(red: 237.0 / 255.0, green: 237.0 / 255.0, blue: 237.0 / 255.0, alpha: 1.0)
    let titleFont =
      UIFont(name: "Psionic-SansVariable-Bold", size: 18)
      ?? UIFont(name: "PsionicSans-Regular", size: 18)
      ?? UIFont.systemFont(ofSize: 18, weight: .bold)
    barAppearance.titleTextAttributes = [
      .font: titleFont,
      .foregroundColor: noirInk,
    ]
    let largeTitleFont =
      UIFont(name: "Psionic-SansVariable-Bold", size: 32)
      ?? UIFont(name: "PsionicSans-Regular", size: 32)
      ?? UIFont.systemFont(ofSize: 32, weight: .bold)
    barAppearance.largeTitleTextAttributes = [
      .font: largeTitleFont,
      .foregroundColor: noirInk,
    ]
    let navigationBar = UINavigationBar.appearance()
    navigationBar.titleTextAttributes = barAppearance.titleTextAttributes
    navigationBar.largeTitleTextAttributes = barAppearance.largeTitleTextAttributes
    navigationBar.standardAppearance = barAppearance
    navigationBar.scrollEdgeAppearance = barAppearance
    navigationBar.compactAppearance = barAppearance
    navigationBar.compactScrollEdgeAppearance = barAppearance

    // Collapse the keyboard smoothly whenever the user drags any ScrollView across the app.
    UIScrollView.appearance().keyboardDismissMode = .onDrag

    Self.markStartupPhase("Native runtime starting")
    return super.application(application, didFinishLaunchingWithOptions: launchOptions)
  }

  func application(
    _ application: UIApplication,
    didRegisterForRemoteNotificationsWithDeviceToken deviceToken: Data
  ) {
    OAPushAppDelegateBridge.handleDeviceToken(deviceToken)
  }

  nonisolated func userNotificationCenter(
    _ center: UNUserNotificationCenter,
    willPresent notification: UNNotification,
    withCompletionHandler completionHandler: @escaping (UNNotificationPresentationOptions) -> Void
  ) {
    completionHandler([.banner, .sound, .badge])
  }

  nonisolated func userNotificationCenter(
    _ center: UNUserNotificationCenter,
    didReceive response: UNNotificationResponse,
    withCompletionHandler completionHandler: @escaping () -> Void
  ) {
    OAPushAppDelegateBridge.handleNotificationActionResponse(
      response,
      completionHandler: completionHandler
    )
  }
}
