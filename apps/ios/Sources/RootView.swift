// Firm reason: 6 (iOS root container presenting the shared effect/ui WKWebView Cloud workspace; legacy Metal GPU fallback retired in #14260).
import SwiftUI

struct RootView: View {
    @ObservedObject var account: MobileAccountController
    @ObservedObject var shell: MobileShellState

    var body: some View {
        // Unified WorkOS Login Gate + Bare Cloud Chat rendered inside effect/ui WKWebView
        // (1:1 parity with Desktop; zero legacy Coax GPU UI).
        MobileWebRootView(
            account: account,
            shell: shell
        )
        .ignoresSafeArea()
        .background(shell.activeColorTheme.swiftUIColor.ignoresSafeArea())
        .animation(.easeInOut(duration: 0.2), value: account.isLoggedIn)
    }
}
