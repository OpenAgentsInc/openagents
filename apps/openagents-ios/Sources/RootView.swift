// Firm reason: 6 (iOS root container enforcing a strict full-screen Login Gate until signed in, then presenting the shared @effect/ui WKWebView Cloud workspace with pure-black native modal sheets and legacy Metal GPU fallback).
import SwiftUI

enum MobileUIHostMode {
    static var useLegacyGpuUI: Bool {
        if ProcessInfo.processInfo.environment["OA_IOS_LEGACY_GPU_UI"] == "1" {
            return true
        }
        return UserDefaults.standard.bool(forKey: "OALegacyGpuUI")
    }
}

struct RootView: View {
    @ObservedObject var account: MobileAccountController
    @ObservedObject var cloudChat: MobileCloudChat
    @ObservedObject var shell: MobileShellState

    var body: some View {
        Group {
            if account.isLoggedIn {
                Group {
                    if MobileUIHostMode.useLegacyGpuUI {
                        GpuRootHostView(
                            account: account,
                            cloudChat: cloudChat,
                            shell: shell
                        )
                        .sheet(isPresented: $shell.isAccountPresented) {
                            AccountView(account: account, cloudChat: cloudChat)
                                .preferredColorScheme(.dark)
                        }
                        .sheet(isPresented: $shell.isEnvironmentsPresented) {
                            EnvironmentsView(account: account, cloudChat: cloudChat)
                                .preferredColorScheme(.dark)
                        }
                        .sheet(isPresented: $shell.isUsagePresented) {
                            UsageDashboardView(account: account, cloudChat: cloudChat)
                                .preferredColorScheme(.dark)
                        }
                    } else {
                        MobileWebRootView(
                            account: account,
                            cloudChat: cloudChat,
                            shell: shell
                        )
                    }
                }
                .ignoresSafeArea()
                .background(Color(red: 9.0 / 255.0, green: 9.0 / 255.0, blue: 10.0 / 255.0).ignoresSafeArea())
            } else {
                LoginGateView(account: account)
            }
        }
        .background(Color.black.ignoresSafeArea())
        .animation(.easeInOut(duration: 0.2), value: account.isLoggedIn)
    }
}
