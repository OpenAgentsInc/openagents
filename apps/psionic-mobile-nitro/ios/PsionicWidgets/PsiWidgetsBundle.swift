import SwiftUI
import WidgetKit

/// Shared App Group identifier and OLED palette for `PsionicWidgets`.
enum PsiWidgetConstants {
  static let appGroupId = "group.com.openagents.psioniccode"
  static let agentsSnapshotKey = "psi.widget.agents"
  static let checklistSnapshotKey = "psi.widget.checklist"
  static let homeWidgetEditsPrefix = "psi.widget.HomeWidget.edits."

  static func sharedDefaults() -> UserDefaults? {
    UserDefaults(suiteName: appGroupId)
  }
}

enum PsiWidgetPalette {
  static let oledBlack = Color.black
  static let surface = Color(red: 11 / 255, green: 13 / 255, blue: 16 / 255)
  static let surfaceElevated = Color(red: 18 / 255, green: 22 / 255, blue: 28 / 255)
  static let border = Color(red: 30 / 255, green: 36 / 255, blue: 45 / 255)
  static let cyan = Color(red: 34 / 255, green: 211 / 255, blue: 238 / 255)
  static let cyanSurface = Color(red: 20 / 255, green: 38 / 255, blue: 50 / 255)
  static let amber = Color(red: 251 / 255, green: 191 / 255, blue: 36 / 255)
  static let amberSurface = Color(red: 43 / 255, green: 33 / 255, blue: 16 / 255)
  static let emerald = Color(red: 52 / 255, green: 211 / 255, blue: 153 / 255)
  static let textPrimary = Color.white
  static let textSecondary = Color(red: 148 / 255, green: 163 / 255, blue: 184 / 255)
  static let textMuted = Color(red: 100 / 255, green: 116 / 255, blue: 139 / 255)
}

@main
struct PsiWidgetsBundle: WidgetBundle {
  var body: some Widget {
    PsiAgentActivityWidget()
    PsiHomeWidget()
    PsiLiveActivityWidget()
  }
}
