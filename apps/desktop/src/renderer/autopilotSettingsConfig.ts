export interface AutopilotChannelConfig {
  readonly id: string;
  readonly title: string;
  readonly schedule: string;
  readonly description: string;
  readonly instructions: string;
}

export const DEFAULT_AUTOPILOT_CHANNELS: readonly AutopilotChannelConfig[] = [
  {
    id: "morning-brief",
    title: "Morning Brief",
    schedule: "Daily",
    description: "Priorities, meetings, and drafts waiting for you.",
    instructions:
      "Keep briefs under 6 bullets. Highlight anything urgent first and flag pull requests waiting on my review.",
  },
  {
    id: "inbox",
    title: "Inbox",
    schedule: "Every 30 min",
    description: "Watch email and chat for important messages.",
    instructions:
      "Draft replies and always ask before sending. Skip newsletters and automated receipts.",
  },
  {
    id: "code",
    title: "Code",
    schedule: "When things change",
    description: "Watch active repos, builds, and open pull requests.",
    instructions: "Let me know when builds fail or a pull request needs review.",
  },
];

export const AUTOPILOT_STORAGE_KEY = "openagents.desktop.autopilot.v1";

export interface PersistedAutopilotConfig {
  readonly briefEnabled: boolean;
  readonly briefTime: string;
  readonly instructionsByChannel: Record<string, string>;
  readonly quietHoursEnabled: boolean;
  readonly quietHoursStart: string;
  readonly quietHoursEnd: string;
  readonly maskNotificationsDuringScreenShare: boolean;
}

const DEFAULT_AUTOPILOT_CONFIG: PersistedAutopilotConfig = {
  briefEnabled: true,
  briefTime: "08:00",
  instructionsByChannel: {},
  quietHoursEnabled: true,
  quietHoursStart: "22:00",
  quietHoursEnd: "07:30",
  maskNotificationsDuringScreenShare: true,
};

export function loadAutopilotConfig(): PersistedAutopilotConfig {
  try {
    const raw = window.localStorage.getItem(AUTOPILOT_STORAGE_KEY);
    if (!raw) return DEFAULT_AUTOPILOT_CONFIG;
    const p = JSON.parse(raw) as Partial<PersistedAutopilotConfig>;
    const d = DEFAULT_AUTOPILOT_CONFIG;
    return {
      briefEnabled: typeof p.briefEnabled === "boolean" ? p.briefEnabled : d.briefEnabled,
      briefTime: typeof p.briefTime === "string" && p.briefTime ? p.briefTime : d.briefTime,
      instructionsByChannel:
        p.instructionsByChannel && typeof p.instructionsByChannel === "object"
          ? p.instructionsByChannel
          : {},
      quietHoursEnabled:
        typeof p.quietHoursEnabled === "boolean" ? p.quietHoursEnabled : d.quietHoursEnabled,
      quietHoursStart:
        typeof p.quietHoursStart === "string" && p.quietHoursStart
          ? p.quietHoursStart
          : d.quietHoursStart,
      quietHoursEnd:
        typeof p.quietHoursEnd === "string" && p.quietHoursEnd ? p.quietHoursEnd : d.quietHoursEnd,
      maskNotificationsDuringScreenShare:
        typeof p.maskNotificationsDuringScreenShare === "boolean"
          ? p.maskNotificationsDuringScreenShare
          : d.maskNotificationsDuringScreenShare,
    };
  } catch {
    return DEFAULT_AUTOPILOT_CONFIG;
  }
}

export function saveAutopilotConfig(config: PersistedAutopilotConfig): void {
  try {
    window.localStorage.setItem(AUTOPILOT_STORAGE_KEY, JSON.stringify(config));
  } catch {
    // Ignore storage quota issues.
  }
}
