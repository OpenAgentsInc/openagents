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

    static let instituteNoir = MobileColorThemeSpec(
        id: "institute-noir", isDark: true, red: 9.0 / 255.0, green: 9.0 / 255.0, blue: 10.0 / 255.0
    )

    static let all: [String: MobileColorThemeSpec] = [
        "institute-noir": instituteNoir,
        "dark": MobileColorThemeSpec(
            id: "dark", isDark: true, red: 25.0 / 255.0, green: 25.0 / 255.0, blue: 25.0 / 255.0
        ),
        "dark-midnight": MobileColorThemeSpec(
            id: "dark-midnight", isDark: true, red: 30.0 / 255.0, green: 33.0 / 255.0, blue: 39.0 / 255.0
        ),
        "dark-high-contrast": MobileColorThemeSpec(
            id: "dark-high-contrast", isDark: true, red: 10.0 / 255.0, green: 10.0 / 255.0, blue: 10.0 / 255.0
        ),
        "dark-colorblind": MobileColorThemeSpec(
            id: "dark-colorblind", isDark: true, red: 25.0 / 255.0, green: 25.0 / 255.0, blue: 25.0 / 255.0
        ),
        "light": MobileColorThemeSpec(
            id: "light", isDark: false, red: 1.0, green: 1.0, blue: 1.0
        ),
        "light-high-contrast": MobileColorThemeSpec(
            id: "light-high-contrast", isDark: false, red: 252.0 / 255.0, green: 252.0 / 255.0, blue: 252.0 / 255.0
        ),
        "light-colorblind": MobileColorThemeSpec(
            id: "light-colorblind", isDark: false, red: 1.0, green: 1.0, blue: 1.0
        ),
    ]

    static func resolve(_ rawId: String?) -> MobileColorThemeSpec {
        guard let trimmed = rawId?.trimmingCharacters(in: .whitespacesAndNewlines),
              let found = all[trimmed] else {
            return instituteNoir
        }
        return found
    }

    static func loadPersisted() -> MobileColorThemeSpec {
        if ProcessInfo.processInfo.arguments.contains("-OAResetStateForTests") {
            UserDefaults.standard.removeObject(forKey: defaultsKey)
            return instituteNoir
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

@main
struct OpenAgentsApp: App {
    @StateObject private var account = MobileAccountController.shared
    @StateObject private var shell = MobileShellState()
    @Environment(\.scenePhase) private var scenePhase

    var body: some Scene {
        WindowGroup {
            RootView(
                account: account,
                shell: shell
            )
            .preferredColorScheme(shell.activeColorTheme.isDark ? .dark : .light)
            .tint(shell.activeColorTheme.isDark ? .white : .black)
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
