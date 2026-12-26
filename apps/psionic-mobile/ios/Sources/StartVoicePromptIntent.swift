import AppIntents
import Foundation

#if canImport(WidgetKit)
import SwiftUI
import WidgetKit
#endif

extension Notification.Name {
    static let psionicStartVoiceAutostart = Notification.Name(
        "com.openagents.psioniccode.startVoiceAutostart"
    )
}

enum PsionicVoiceQuickEntry {
    struct ParsedVoiceURL: Equatable {
        let isVoice: Bool
        let autostart: Bool
        let callMode: Bool
    }

    static func parseVoiceURL(_ url: URL) -> ParsedVoiceURL {
        let scheme = (url.scheme ?? "").lowercased()
        guard scheme == "psionic" || scheme == "psioniccode" || scheme == "openagents" else {
            return ParsedVoiceURL(isVoice: false, autostart: false, callMode: false)
        }
        let host = (url.host ?? "").lowercased()
        let path = url.path.lowercased()
        guard host == "voice" || path == "/voice" else {
            return ParsedVoiceURL(isVoice: false, autostart: false, callMode: false)
        }
        let items = URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems ?? []
        var autostart = false
        var callMode = false
        for item in items {
            let key = item.name.lowercased()
            let val = (item.value ?? "").lowercased()
            if key == "autostart" && (val == "1" || val == "true" || val == "yes") {
                autostart = true
            }
            if key == "mode" && val == "call" {
                callMode = true
                autostart = true
            }
        }
        return ParsedVoiceURL(isVoice: true, autostart: autostart, callMode: callMode)
    }
}

/// Action Button, Siri, and Control Center AppIntent (`OpenAgentsInc/openagents#15075`).
/// Compiled strictly into the main `PsionicMobile` target (`0` ASR/Zealot symbols in `PlugIns/*.appex`),
/// foregrounding Pure-GPU Zeratul Mode and immediately starting hands-free on-device dictation.
struct StartVoicePromptIntent: AppIntent {
    static var title: LocalizedStringResource = "Start Voice Prompt"
    static var description = IntentDescription("Open Psionic Code and start hands-free voice dictation.")
    static var openAppWhenRun: Bool = true

    @MainActor
    func perform() async throws -> some IntentResult {
        NotificationCenter.default.post(
            name: .psionicStartVoiceAutostart,
            object: nil,
            userInfo: ["autostart": true, "callMode": false]
        )
        return .result()
    }
}

struct PsionicVoiceAppShortcuts: AppShortcutsProvider {
    static var appShortcuts: [AppShortcut] {
        AppShortcut(
            intent: StartVoicePromptIntent(),
            phrases: [
                "Start voice prompt in \(.applicationName)",
                "Dictate in \(.applicationName)"
            ],
            shortTitle: "Voice Prompt",
            systemImageName: "waveform"
        )
    }
}

#if canImport(WidgetKit)
@available(iOS 18.0, *)
struct PsionicStartVoiceControlWidget: ControlWidget {
    static let kind = "com.openagents.psioniccode.voiceControl"

    var body: some ControlWidgetConfiguration {
        StaticControlConfiguration(kind: Self.kind) {
            ControlWidgetButton(action: StartVoicePromptIntent()) {
                Label("Voice Prompt", systemImage: "waveform")
            }
        }
        .displayName("Voice Prompt")
        .description("Open Psionic Code and start voice dictation.")
    }
}
#endif
