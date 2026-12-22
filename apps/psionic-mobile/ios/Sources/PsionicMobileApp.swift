import SwiftUI
import UIKit

@main
struct PsionicMobileApp: App {
    @State private var incomingUrl: URL?

    var body: some Scene {
        WindowGroup {
            MobileWebRootView(incomingUrl: $incomingUrl)
                .ignoresSafeArea()
                .background(Color.black)
                .preferredColorScheme(.dark)
                .onOpenURL { url in
                    incomingUrl = url
                }
        }
    }
}

struct MobileWebRootView: UIViewControllerRepresentable {
    @Binding var incomingUrl: URL?

    func makeUIViewController(context: Context) -> MobileWebViewController {
        MobileWebViewController()
    }

    func updateUIViewController(_ uiViewController: MobileWebViewController, context: Context) {
        if let url = incomingUrl {
            DispatchQueue.main.async {
                incomingUrl = nil
                uiViewController.handleIncomingURL(url)
            }
        }
    }
}
