// Firm reason: 6 (iOS SwiftUI @main application entry point for OpenAgents: 100% OpenAgents Cloud mode over the shared effect/ui WKWebView, Account/Passkey, and Voice).
import SwiftUI
import UIKit

struct MobileColorThemeSpec: Equatable, Sendable {
    let id: String
    let isDark: Bool
    let red: CGFloat
    let green: CGFloat
    let blue: CGFloat

    var polarity: String { isDark ? "dark" : "light" }

    var uiColor: UIColor {
        UIColor(red: red, green: green, blue: blue, alpha: 1.0)
    }

    var swiftUIColor: Color {
        Color(red: Double(red), green: Double(green), blue: Double(blue))
    }

    static let defaultsKey = "OAMobileColorTheme"

    /// Darklit is the only theme. Ground is `#000000` (DESIGN-BIBLE §3.1). There is no light mode.
    static let darklit = MobileColorThemeSpec(
        id: "darklit",
        isDark: true,
        red: DarklitTokens.voidRgb.red,
        green: DarklitTokens.voidRgb.green,
        blue: DarklitTokens.voidRgb.blue
    )

    /// Theme names older builds and the WebUI may still send. Every one maps to Darklit.
    static let legacyIds: Set<String> = [
        "institute-noir", "dark", "dark-midnight", "dark-high-contrast", "dark-colorblind",
        "light", "light-high-contrast", "light-colorblind",
    ]

    static func resolve(_ rawId: String?) -> MobileColorThemeSpec {
        darklit
    }

    static func loadPersisted() -> MobileColorThemeSpec {
        if ProcessInfo.processInfo.arguments.contains("-OAResetStateForTests") {
            UserDefaults.standard.removeObject(forKey: defaultsKey)
            return darklit
        }
        return resolve(UserDefaults.standard.string(forKey: defaultsKey))
    }

    static func savePersisted(_ spec: MobileColorThemeSpec) {
        UserDefaults.standard.set(spec.id, forKey: defaultsKey)
    }
}

@MainActor
final class MobileShellState: ObservableObject {
    @Published var isAccountPresented: Bool = false
    @Published var isEnvironmentsPresented: Bool = false
    @Published var isUsagePresented: Bool = false
    @Published var activeColorTheme: MobileColorThemeSpec = MobileColorThemeSpec.loadPersisted()

    func setColorTheme(_ rawId: String) {
        let spec = MobileColorThemeSpec.resolve(rawId)
        MobileColorThemeSpec.savePersisted(spec)
        if activeColorTheme != spec {
            activeColorTheme = spec
        }
    }

    func previewColorTheme(_ rawId: String) {
        let spec = MobileColorThemeSpec.resolve(rawId)
        if activeColorTheme != spec {
            activeColorTheme = spec
        }
    }
}

final class OpenAgentsAppDelegate: NSObject, UIApplicationDelegate {
    func application(
        _ application: UIApplication,
        didRegisterForRemoteNotificationsWithDeviceToken deviceToken: Data
    ) {
        Task { @MainActor in
            TurnNotifications.shared.didRegisterRemoteDeviceToken(deviceToken)
        }
    }

    func application(
        _ application: UIApplication,
        didFailToRegisterForRemoteNotificationsWithError error: Error
    ) {
        Task { @MainActor in
            TurnNotifications.shared.didFailRemoteRegistration(error)
        }
    }
}

@main
struct OpenAgentsApp: App {
    @UIApplicationDelegateAdaptor(OpenAgentsAppDelegate.self) private var appDelegate
    @StateObject private var account = MobileAccountController.shared
    @StateObject private var shell = MobileShellState()
    @Environment(\.scenePhase) private var scenePhase

    var body: some Scene {
        WindowGroup {
            RootView(
                account: account,
                shell: shell
            )
            .preferredColorScheme(.dark)
            .tint(.white)
            .onAppear {
                account.onAuthChanged = { loggedIn in
                    if !loggedIn {
                        shell.isAccountPresented = false
                        shell.isEnvironmentsPresented = false
                        shell.isUsagePresented = false
                    }
                }
                #if DEBUG
                if UserDefaults.standard.bool(forKey: "OADemoPreview") {
                    account.enableDebugDemoSignedIn()
                }
                #endif
            }
            .onReceive(NotificationCenter.default.publisher(for: UIApplication.willEnterForegroundNotification)) { _ in
                TurnNotifications.shared.endBackgroundGracePeriod()
            }
            .onReceive(NotificationCenter.default.publisher(for: UIApplication.didBecomeActiveNotification)) { _ in
                TurnNotifications.shared.endBackgroundGracePeriod()
            }
            .onOpenURL { url in
                NotificationCenter.default.post(name: .oaMobileDeepLink, object: url)
            }
            .onChange(of: scenePhase, initial: true) { _, phase in
                switch phase {
                case .active:
                    TurnNotifications.shared.endBackgroundGracePeriod()
                case .background:
                    TurnNotifications.shared.beginBackgroundGracePeriod(activeTurnRunning: false)
                default:
                    break
                }
            }
        }
    }
}
