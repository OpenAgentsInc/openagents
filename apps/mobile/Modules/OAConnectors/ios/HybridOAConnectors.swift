internal import AuthenticationServices
internal import Contacts
internal import EventKit
internal import Foundation
internal import NitroModules
internal import UIKit

private let maxCalendarDaysAhead = 30
private let defaultCalendarDaysAhead = 7
private let maxBoundedItems = 25
private let defaultBoundedItems = 10
private let maxContactsItems = 10
private let defaultContactsItems = 5
private let minContactQueryLength = 2

final class HybridOAConnectors: HybridOAConnectorsSpec {
  static func startOAuthSession(authorizeUrl: String, callbackScheme: String) throws -> any Promise<String> {
    let trimmedUrl = authorizeUrl.trimmingCharacters(in: .whitespacesAndNewlines)
    let trimmedScheme = callbackScheme.trimmingCharacters(in: .whitespacesAndNewlines)
      .replacingOccurrences(of: "://", with: "")
      .replacingOccurrences(of: ":", with: "")
    return .async {
      guard !trimmedScheme.isEmpty,
            let url = URL(string: trimmedUrl),
            let scheme = url.scheme?.lowercased(),
            scheme == "https" || (scheme == "http" && Self.isLoopbackHost(url.host)) else {
        return ""
      }
      return await OAuthSessionCoordinator.start(url: url, callbackScheme: trimmedScheme)
    }
  }

  static func getPhoneConnectorPermission(kind: String) throws -> any Promise<String> {
    let normalized = kind.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
    return .async {
      return Self.permissionStatus(for: normalized)
    }
  }

  static func requestPhoneConnectorPermission(kind: String) throws -> any Promise<String> {
    let normalized = kind.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
    return .async {
      switch normalized {
      case "calendar":
        let store = EKEventStore()
        do {
          _ = try await store.requestFullAccessToEvents()
        } catch {
          // Fall through and return actual OS authorization status.
        }
        return Self.permissionStatus(for: "calendar")

      case "reminders":
        let store = EKEventStore()
        do {
          _ = try await store.requestFullAccessToReminders()
        } catch {
          // Fall through and return actual OS authorization status.
        }
        return Self.permissionStatus(for: "reminders")

      case "contacts":
        let store = CNContactStore()
        _ = await withCheckedContinuation { (cont: CheckedContinuation<Bool, Never>) in
          store.requestAccess(for: .contacts) { granted, _ in
            cont.resume(returning: granted)
          }
        }
        return Self.permissionStatus(for: "contacts")

      default:
        return "unavailable"
      }
    }
  }

  static func queryPhoneConnectorOnDemand(kind: String, queryJson: String) throws -> any Promise<String> {
    let normalized = kind.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
    return .async {
      let status = Self.permissionStatus(for: normalized)
      guard status == "granted" else {
        return Self.encodeResult([
          "ok": false,
          "kind": normalized,
          "permission": status,
          "error": "permission_not_granted",
          "items": [],
          "count": 0,
          "truncated": false,
        ])
      }

      let params = Self.parseQueryObject(queryJson)
      switch normalized {
      case "calendar":
        return Self.queryCalendarOnDemand(params: params)
      case "reminders":
        return await Self.queryRemindersOnDemand(params: params)
      case "contacts":
        return Self.queryContactsOnDemand(params: params)
      default:
        return Self.encodeResult([
          "ok": false,
          "kind": normalized,
          "error": "unsupported_connector_kind",
          "items": [],
          "count": 0,
          "truncated": false,
        ])
      }
    }
  }

  private static func isLoopbackHost(_ host: String?) -> Bool {
    guard let lower = host?.lowercased() else { return false }
    return lower == "localhost" || lower == "127.0.0.1" || lower == "::1"
  }

  private static func permissionStatus(for kind: String) -> String {
    switch kind {
    case "calendar":
      return mapEventKitStatus(EKEventStore.authorizationStatus(for: .event))
    case "reminders":
      return mapEventKitStatus(EKEventStore.authorizationStatus(for: .reminder))
    case "contacts":
      return mapContactsStatus(CNContactStore.authorizationStatus(for: .contacts))
    default:
      return "unavailable"
    }
  }

  private static func mapEventKitStatus(_ status: EKAuthorizationStatus) -> String {
    switch status {
    case .fullAccess, .authorized:
      return "granted"
    case .writeOnly:
      return "restricted"
    case .denied:
      return "denied"
    case .restricted:
      return "restricted"
    case .notDetermined:
      return "not_determined"
    @unknown default:
      return "not_determined"
    }
  }

  private static func mapContactsStatus(_ status: CNAuthorizationStatus) -> String {
    switch status {
    case .authorized:
      return "granted"
    case .denied:
      return "denied"
    case .restricted:
      return "restricted"
    case .notDetermined:
      return "not_determined"
    case .limited:
      return "granted"
    @unknown default:
      return "not_determined"
    }
  }

  private static func parseQueryObject(_ raw: String) -> [String: Any] {
    guard let data = raw.data(using: .utf8),
          let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any] else {
      return [:]
    }
    return obj
  }

  private static func clampInt(_ raw: Any?, defaultValue: Int, minValue: Int, maxValue: Int) -> Int {
    let val: Int
    if let n = raw as? Int {
      val = n
    } else if let d = raw as? Double, d.isFinite {
      val = Int(d.rounded())
    } else if let s = raw as? String, let parsed = Int(s) {
      val = parsed
    } else {
      val = defaultValue
    }
    return max(minValue, min(maxValue, val))
  }

  private static func queryCalendarOnDemand(params: [String: Any]) -> String {
    let daysAhead = clampInt(
      params["daysAhead"],
      defaultValue: defaultCalendarDaysAhead,
      minValue: 1,
      maxValue: maxCalendarDaysAhead
    )
    let limit = clampInt(
      params["limit"],
      defaultValue: defaultBoundedItems,
      minValue: 1,
      maxValue: maxBoundedItems
    )
    let filterText = (params["query"] as? String)?
      .trimmingCharacters(in: .whitespacesAndNewlines)
      .lowercased() ?? ""

    let store = EKEventStore()
    let now = Date()
    let end = Calendar.current.date(byAdding: .day, value: daysAhead, to: now)
      ?? now.addingTimeInterval(Double(daysAhead) * 86_400.0)
    let predicate = store.predicateForEvents(withStart: now, end: end, calendars: nil)
    var events = store.events(matching: predicate).sorted { $0.startDate < $1.startDate }

    if !filterText.isEmpty {
      events = events.filter { ev in
        let title = (ev.title ?? "").lowercased()
        let location = (ev.location ?? "").lowercased()
        return title.contains(filterText) || location.contains(filterText)
      }
    }

    let truncated = events.count > limit
    let sliced = events.prefix(limit)
    let iso = ISO8601DateFormatter()
    let items: [[String: Any]] = sliced.map { ev in
      [
        "id": ev.eventIdentifier ?? "",
        "title": ev.title ?? "(Untitled event)",
        "startIso": iso.string(from: ev.startDate),
        "endIso": iso.string(from: ev.endDate),
        "isAllDay": ev.isAllDay,
        "location": ev.location ?? "",
        "calendar": ev.calendar.title,
      ]
    }
    return encodeResult([
      "ok": true,
      "kind": "calendar",
      "daysAhead": daysAhead,
      "limit": limit,
      "count": items.count,
      "truncated": truncated,
      "items": items,
    ])
  }

  private static func queryRemindersOnDemand(params: [String: Any]) async -> String {
    let limit = clampInt(
      params["limit"],
      defaultValue: defaultBoundedItems,
      minValue: 1,
      maxValue: maxBoundedItems
    )
    let includeCompleted = (params["includeCompleted"] as? Bool) ?? false
    let filterText = (params["query"] as? String)?
      .trimmingCharacters(in: .whitespacesAndNewlines)
      .lowercased() ?? ""

    let store = EKEventStore()
    let predicate: NSPredicate = includeCompleted
      ? store.predicateForReminders(in: nil)
      : store.predicateForIncompleteReminders(withDueDateStarting: nil, ending: nil, calendars: nil)

    let fetched: [EKReminder] = await withCheckedContinuation { cont in
      store.fetchReminders(matching: predicate) { reminders in
        cont.resume(returning: reminders ?? [])
      }
    }

    var filtered = fetched
    if !filterText.isEmpty {
      filtered = filtered.filter { ($0.title ?? "").lowercased().contains(filterText) }
    }

    let truncated = filtered.count > limit
    let sliced = filtered.prefix(limit)
    let iso = ISO8601DateFormatter()
    let items: [[String: Any]] = sliced.map { rem in
      let dueIso: String
      if let comps = rem.dueDateComponents, let date = Calendar.current.date(from: comps) {
        dueIso = iso.string(from: date)
      } else {
        dueIso = ""
      }
      return [
        "id": rem.calendarItemIdentifier,
        "title": rem.title ?? "(Untitled reminder)",
        "dueIso": dueIso,
        "completed": rem.isCompleted,
        "list": rem.calendar.title,
      ]
    }

    return encodeResult([
      "ok": true,
      "kind": "reminders",
      "limit": limit,
      "count": items.count,
      "truncated": truncated,
      "items": items,
    ])
  }

  private static func queryContactsOnDemand(params: [String: Any]) -> String {
    // Privacy invariant: NEVER dump the entire address book; require a specific search query.
    let query = (params["query"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
    guard query.count >= minContactQueryLength else {
      return encodeResult([
        "ok": false,
        "kind": "contacts",
        "error": "query_required_min_2_chars",
        "items": [],
        "count": 0,
        "truncated": false,
      ])
    }

    let limit = clampInt(
      params["limit"],
      defaultValue: defaultContactsItems,
      minValue: 1,
      maxValue: maxContactsItems
    )

    let store = CNContactStore()
    let keysToFetch: [CNKeyDescriptor] = [
      CNContactIdentifierKey as CNKeyDescriptor,
      CNContactGivenNameKey as CNKeyDescriptor,
      CNContactFamilyNameKey as CNKeyDescriptor,
      CNContactOrganizationNameKey as CNKeyDescriptor,
      CNContactEmailAddressesKey as CNKeyDescriptor,
      CNContactPhoneNumbersKey as CNKeyDescriptor,
    ]
    let predicate = CNContact.predicateForContacts(matchingName: query)
    let contacts: [CNContact]
    do {
      contacts = try store.unifiedContacts(matching: predicate, keysToFetch: keysToFetch)
    } catch {
      return encodeResult([
        "ok": false,
        "kind": "contacts",
        "error": "contacts_query_failed",
        "items": [],
        "count": 0,
        "truncated": false,
      ])
    }

    let truncated = contacts.count > limit
    let sliced = contacts.prefix(limit)
    let items: [[String: Any]] = sliced.map { c in
      let fullName = [c.givenName, c.familyName]
        .map { $0.trimmingCharacters(in: .whitespacesAndNewlines) }
        .filter { !$0.isEmpty }
        .joined(separator: " ")
      return [
        "id": c.identifier,
        "name": fullName.isEmpty ? c.organizationName : fullName,
        "organization": c.organizationName,
        "email": (c.emailAddresses.first?.value as String?) ?? "",
        "phone": c.phoneNumbers.first?.value.stringValue ?? "",
      ]
    }

    return encodeResult([
      "ok": true,
      "kind": "contacts",
      "limit": limit,
      "count": items.count,
      "truncated": truncated,
      "items": items,
    ])
  }

  private static func encodeResult(_ dict: [String: Any]) -> String {
    guard let data = try? JSONSerialization.data(withJSONObject: dict),
          let json = String(data: data, encoding: .utf8) else {
      return "{\"ok\":false,\"error\":\"serialization_failed\",\"items\":[],\"count\":0,\"truncated\":false}"
    }
    return json
  }
}

private final class OAuthSessionCoordinator: NSObject, ASWebAuthenticationPresentationContextProviding, @unchecked Sendable {
  private static var active: OAuthSessionCoordinator?
  private var session: ASWebAuthenticationSession?
  private var continuation: CheckedContinuation<String, Never>?

  static func start(url: URL, callbackScheme: String) async -> String {
    await withCheckedContinuation { cont in
      DispatchQueue.main.async {
        let coordinator = OAuthSessionCoordinator()
        coordinator.continuation = cont
        active = coordinator

        let authSession = ASWebAuthenticationSession(
          url: url,
          callbackURLScheme: callbackScheme
        ) { callbackURL, _ in
          coordinator.finish(callbackURL?.absoluteString ?? "")
        }
        authSession.presentationContextProvider = coordinator
        authSession.prefersEphemeralWebBrowserSession = false
        coordinator.session = authSession

        if !authSession.start() {
          coordinator.finish("")
        }
      }
    }
  }

  private func finish(_ result: String) {
    let cont = continuation
    continuation = nil
    session = nil
    OAuthSessionCoordinator.active = nil
    cont?.resume(returning: result)
  }

  func presentationAnchor(for session: ASWebAuthenticationSession) -> ASPresentationAnchor {
    let scenes = UIApplication.shared.connectedScenes
      .compactMap { $0 as? UIWindowScene }
      .filter { $0.activationState == .foregroundActive || $0.activationState == .foregroundInactive }
    if let keyWindow = scenes.first?.windows.first(where: { $0.isKeyWindow }) {
      return keyWindow
    }
    if let firstWindow = scenes.first?.windows.first {
      return firstWindow
    }
    return ASPresentationAnchor()
  }
}
