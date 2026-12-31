import { Android, iOS, type HybridObject } from "nitro-core";

export * from "#nitro/OAConnectors";

@iOS({ language: "swift", implementation: { className: "HybridOAConnectors" } })
@Android({ language: "kotlin", implementation: { className: "HybridOAConnectors" } })
export declare class OAConnectors extends HybridObject {
  /**
   * Launches a native OAuth browser session (`ASWebAuthenticationSession` on iOS,
   * Chrome Custom Tabs `CustomTabsIntent` on Android) returning the full callback URL
   * (e.g. `openagents://oauth/callback?code=...&state=...`) or `""` on cancel.
   */
  static startOAuthSession(authorizeUrl: string, callbackScheme: string): Promise<string>;

  /**
   * Returns current OS permission status for a native phone connector
   * (`"calendar" | "reminders" | "contacts"`):
   * `"granted" | "denied" | "not_determined" | "restricted" | "unavailable"`.
   */
  static getPhoneConnectorPermission(kind: string): Promise<string>;

  /**
   * Requests OS permission for a native phone connector (`EventKit` `EKEventStore` +
   * `CNContactStore` on iOS; `READ_CALENDAR` / `READ_CONTACTS` on Android) and returns
   * the resulting permission status string.
   */
  static requestPhoneConnectorPermission(kind: string): Promise<string>;

  /**
   * Runs a strictly bounded, privacy-first on-demand query against a native phone
   * connector (`"calendar" | "reminders" | "contacts"`). Never bulk-dumps entire stores
   * or uploads in background. Returns compact JSON `{ ok, kind, items, count, truncated }`.
   */
  static queryPhoneConnectorOnDemand(kind: string, queryJson: string): Promise<string>;
}
