import SwiftUI
import UIKit

@main
struct PsionicMobileApp: App {
    var body: some Scene {
        WindowGroup {
            MobileWebRootView()
                .ignoresSafeArea()
                .background(Color.black)
                .preferredColorScheme(.dark)
        }
    }
}

struct MobileWebRootView: UIViewControllerRepresentable {
    func makeUIViewController(context: Context) -> MobileWebViewController {
        MobileWebViewController()
    }

    func updateUIViewController(_ uiViewController: MobileWebViewController, context: Context) {}
}
