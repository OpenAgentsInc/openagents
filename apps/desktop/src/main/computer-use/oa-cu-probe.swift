// Firm reason: 6 (macOS Carbon SecureInput + CoreGraphics HID/Window + AXUIElement Swift probe SDK has no portable C API)
import ApplicationServices
import Carbon
import CoreGraphics
import Foundation

struct ProbeRect: Codable {
  let x: Double
  let y: Double
  let width: Double
  let height: Double
}

struct ProbeWindowLayer: Codable {
  let windowId: Int
  let ownerPid: Int
  let ownerName: String
  let zOrder: Int
  let bounds: ProbeRect
  let onActiveSpace: Bool
}

struct ProbeSnapshot: Codable {
  let secureEventInputEnabled: Bool
  let focusedElementRole: String?
  let lastHumanHidAgeMs: Double
  let windowsFrontToBack: [ProbeWindowLayer]
}

func queryFocusedRole() -> String? {
  guard AXIsProcessTrusted() else { return nil }
  let sysWide = AXUIElementCreateSystemWide()
  var focusedObj: CFTypeRef?
  let err = AXUIElementCopyAttributeValue(sysWide, kAXFocusedUIElementAttribute as CFString, &focusedObj)
  guard err == .success, let focused = focusedObj else { return nil }
  var roleObj: CFTypeRef?
  let roleErr = AXUIElementCopyAttributeValue(focused as! AXUIElement, kAXRoleAttribute as CFString, &roleObj)
  guard roleErr == .success, let roleStr = roleObj as? String else { return nil }
  return roleStr
}

func queryLastHidAgeMs() -> Double {
  let eventTypes: [CGEventType] = [
    .keyDown,
    .keyUp,
    .flagsChanged,
    .leftMouseDown,
    .rightMouseDown,
    .mouseMoved,
    .scrollWheel
  ]
  var minSeconds = Double.greatestFiniteMagnitude
  for ev in eventTypes {
    let secs = CGEventSource.secondsSinceLastEventType(.combinedSessionState, eventType: ev)
    if secs >= 0 && secs < minSeconds {
      minSeconds = secs
    }
  }
  if minSeconds == Double.greatestFiniteMagnitude {
    return 60_000.0
  }
  return minSeconds * 1000.0
}

func queryWindowsFrontToBack() -> [ProbeWindowLayer] {
  let options: CGWindowListOption = [.excludeDesktopElements]
  guard let rawList = CGWindowListCopyWindowInfo(options, kCGNullWindowID) as? [[String: Any]] else {
    return []
  }
  var out: [ProbeWindowLayer] = []
  var z = 0
  for info in rawList {
    let layer = (info[kCGWindowLayer as String] as? Int) ?? 0
    if layer < 0 { continue }
    let alpha = (info[kCGWindowAlpha as String] as? Double) ?? 1.0
    if alpha <= 0.01 { continue }
    guard
      let winId = info[kCGWindowNumber as String] as? Int,
      let ownerPid = info[kCGWindowOwnerPID as String] as? Int,
      let boundsDict = info[kCGWindowBounds as String] as? NSDictionary
    else {
      continue
    }
    var rect = CGRect.zero
    guard CGRectMakeWithDictionaryRepresentation(boundsDict, &rect), rect.width > 1, rect.height > 1 else {
      continue
    }
    let ownerName = (info[kCGWindowOwnerName as String] as? String) ?? ""
    let onScreen = (info[kCGWindowIsOnscreen as String] as? Bool) ?? false
    out.append(
      ProbeWindowLayer(
        windowId: winId,
        ownerPid: ownerPid,
        ownerName: ownerName,
        zOrder: z,
        bounds: ProbeRect(
          x: Double(rect.origin.x),
          y: Double(rect.origin.y),
          width: Double(rect.size.width),
          height: Double(rect.size.height)
        ),
        onActiveSpace: onScreen
      )
    )
    z += 1
  }
  return out
}

@main
struct OpenAgentsComputerUseProbeMain {
  static func main() {
    let snap = ProbeSnapshot(
      secureEventInputEnabled: IsSecureEventInputEnabled(),
      focusedElementRole: queryFocusedRole(),
      lastHumanHidAgeMs: queryLastHidAgeMs(),
      windowsFrontToBack: queryWindowsFrontToBack()
    )
    let encoder = JSONEncoder()
    if let data = try? encoder.encode(snap), let text = String(data: data, encoding: .utf8) {
      print(text)
    } else {
      print("{\"secureEventInputEnabled\":true,\"focusedElementRole\":null,\"lastHumanHidAgeMs\":0,\"windowsFrontToBack\":[]}")
    }
  }
}
