// Firm reason: 6 (iOS root container presenting the shared effect/ui WKWebView Cloud workspace; legacy Metal GPU fallback retired in #14260).
import SwiftUI

struct RootView: View {
    @ObservedObject var account: MobileAccountController
    @ObservedObject var cloudChat: MobileCloudChat
    @ObservedObject var shell: MobileShellState

    var body: some View {
        // Unified WorkOS Login Gate + Bare Cloud Chat rendered inside effect/ui WKWebView
        // (1:1 parity with Desktop; zero legacy Coax GPU UI).
        MobileWebRootView(
            account: account,
            cloudChat: cloudChat,
            shell: shell
        )
        .ignoresSafeArea()
        .background(Color(red: 9.0 / 255.0, green: 9.0 / 255.0, blue: 10.0 / 255.0).ignoresSafeArea())
        .background(Color.black.ignoresSafeArea())
        .animation(.easeInOut(duration: 0.2), value: account.isLoggedIn)
    }
}
