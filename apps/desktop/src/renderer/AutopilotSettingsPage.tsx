import * as stylex from "@stylexjs/stylex";
import type { AutopilotPresenceStatus, DesktopBridgeApi } from "@openagentsinc/app-contracts";
import { type ReactNode, useCallback, useEffect, useState } from "react";
import { autopilotSettingsSx as sx } from "./autopilotPanelStyles.ts";
import {
  DEFAULT_AUTOPILOT_CHANNELS,
  type PersistedAutopilotConfig,
  loadAutopilotConfig,
  saveAutopilotConfig,
} from "./autopilotSettingsConfig.ts";

function SettingsRow({
  label,
  description,
  children,
}: {
  readonly label: string;
  readonly description: string;
  readonly children: ReactNode;
}) {
  return (
    <div {...stylex.props(sx.row)}>
      <div>
        <div {...stylex.props(sx.rowLabel)}>{label}</div>
        <div {...stylex.props(sx.rowDesc)}>{description}</div>
      </div>
      {children}
    </div>
  );
}

function SettingsSwitch({
  checked,
  label,
  onToggle,
}: {
  readonly checked: boolean;
  readonly label: string;
  readonly onToggle: () => void;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      className="oa-switch"
      data-checked={checked ? "true" : undefined}
      onClick={onToggle}
    >
      <span className="oa-switch-thumb" />
    </button>
  );
}

export interface AutopilotSettingsPageProps {
  readonly desktopApi: DesktopBridgeApi | undefined;
  readonly onBackToChat: () => void;
}

export function AutopilotSettingsPage({
  desktopApi,
  onBackToChat,
}: AutopilotSettingsPageProps) {
  const [config, setConfig] = useState<PersistedAutopilotConfig>(() => loadAutopilotConfig());
  const [presenceStatus, setPresenceStatus] = useState<AutopilotPresenceStatus | null>(null);
  const [selectedChannelId, setSelectedChannelId] = useState<string>(
    DEFAULT_AUTOPILOT_CHANNELS[0]!.id,
  );

  const refreshPresence = useCallback(async () => {
    if (!desktopApi?.getAutopilotPresence) return;
    try {
      setPresenceStatus(await desktopApi.getAutopilotPresence());
    } catch {
      // Ignore transient IPC errors.
    }
  }, [desktopApi]);

  useEffect(() => {
    if (!desktopApi) return;
    let cancelled = false;
    void desktopApi
      .getAutopilotConfig()
      .then((cfg) => {
        if (!cancelled && cfg) {
          setConfig({
            briefEnabled: cfg.briefEnabled,
            briefTime: cfg.briefTime,
            instructionsByChannel: cfg.instructionsByChannel ?? {},
            quietHoursEnabled: cfg.quietHoursEnabled !== false,
            quietHoursStart: cfg.quietHoursStart ?? "22:00",
            quietHoursEnd: cfg.quietHoursEnd ?? "07:30",
            maskNotificationsDuringScreenShare:
              cfg.maskNotificationsDuringScreenShare !== false,
          });
        }
      })
      .catch(() => {});
    void refreshPresence();
    return () => {
      cancelled = true;
    };
  }, [desktopApi, refreshPresence]);

  const updateConfig = useCallback(
    (updater: (prev: PersistedAutopilotConfig) => PersistedAutopilotConfig) => {
      setConfig((prev) => {
        const next = updater(prev);
        saveAutopilotConfig(next);
        void desktopApi
          ?.setAutopilotConfig(next)
          .then(() => {
            if (
              next.quietHoursEnabled !== prev.quietHoursEnabled ||
              next.quietHoursStart !== prev.quietHoursStart ||
              next.quietHoursEnd !== prev.quietHoursEnd ||
              next.maskNotificationsDuringScreenShare !==
                prev.maskNotificationsDuringScreenShare
            ) {
              void refreshPresence();
            }
          })
          .catch(() => {});
        return next;
      });
    },
    [desktopApi, refreshPresence],
  );

  const selectedChannel =
    DEFAULT_AUTOPILOT_CHANNELS.find((c) => c.id === selectedChannelId) ??
    DEFAULT_AUTOPILOT_CHANNELS[0]!;
  const currentInstructions =
    config.instructionsByChannel[selectedChannel.id] ?? selectedChannel.instructions;
  const presenceDesc = presenceStatus
    ? `${presenceStatus.reason ?? (presenceStatus.allowProactiveNotification ? "Proactive notifications allowed" : "Proactive notifications deferred")}${presenceStatus.pendingNotificationCount > 0 ? ` · ${presenceStatus.pendingNotificationCount} deferred` : ""}`
    : "Checking local presence…";

  return (
    <div {...stylex.props(sx.stack)}>
      <div {...stylex.props(sx.section)}>
        <div {...stylex.props(sx.sectionHeading)}>Morning Brief</div>
        <SettingsRow label="Daily summary" description="Priorities, meetings, and drafts each morning.">
          <div {...stylex.props(sx.controls)}>
            <input
              type="time"
              value={config.briefTime}
              disabled={!config.briefEnabled}
              aria-label="Morning Brief time"
              {...stylex.props(sx.timeInput, !config.briefEnabled && sx.timeInputDisabled)}
              onChange={(e) =>
                updateConfig((prev) => ({ ...prev, briefTime: e.target.value || "08:00" }))
              }
            />
            <SettingsSwitch
              checked={config.briefEnabled}
              label="Toggle daily Morning Brief"
              onToggle={() =>
                updateConfig((prev) => ({ ...prev, briefEnabled: !prev.briefEnabled }))
              }
            />
          </div>
        </SettingsRow>
        <SettingsRow
          label="Run Morning Brief"
          description="Check your calendar, reminders, inbox, and repos right now."
        >
          <button
            type="button"
            className="oa-cta-secondary"
            onClick={() => {
              onBackToChat();
              void desktopApi?.triggerAutopilotBrief();
            }}
          >
            Run now
          </button>
        </SettingsRow>
      </div>

      <div {...stylex.props(sx.section)}>
        <div {...stylex.props(sx.sectionHeading)}>Presence & Quiet Hours</div>
        <SettingsRow label="Live presence" description={presenceDesc}>
          <div {...stylex.props(sx.controls)}>
            <span
              {...stylex.props(
                sx.presenceState,
                presenceStatus?.state === "at-desk" && sx.presenceStateOk,
              )}
            >
              {presenceStatus ? presenceStatus.state : "—"}
            </span>
            <button
              type="button"
              className="oa-msg-action-btn"
              onClick={() => void refreshPresence()}
            >
              Refresh
            </button>
          </div>
        </SettingsRow>
        <SettingsRow
          label="Quiet hours"
          description="Defer non-urgent Autopilot notifications during your quiet window."
        >
          <div {...stylex.props(sx.controlsTight)}>
            <input
              type="time"
              value={config.quietHoursStart}
              disabled={!config.quietHoursEnabled}
              aria-label="Quiet hours start"
              {...stylex.props(sx.timeInput, !config.quietHoursEnabled && sx.timeInputDisabled)}
              onChange={(e) =>
                updateConfig((prev) => ({ ...prev, quietHoursStart: e.target.value || "22:00" }))
              }
            />
            <span {...stylex.props(sx.mutedMeta)}>–</span>
            <input
              type="time"
              value={config.quietHoursEnd}
              disabled={!config.quietHoursEnabled}
              aria-label="Quiet hours end"
              {...stylex.props(sx.timeInput, !config.quietHoursEnabled && sx.timeInputDisabled)}
              onChange={(e) =>
                updateConfig((prev) => ({ ...prev, quietHoursEnd: e.target.value || "07:30" }))
              }
            />
            <SettingsSwitch
              checked={config.quietHoursEnabled}
              label="Toggle quiet hours"
              onToggle={() =>
                updateConfig((prev) => ({ ...prev, quietHoursEnabled: !prev.quietHoursEnabled }))
              }
            />
          </div>
        </SettingsRow>
        <SettingsRow
          label="Screen-share privacy masking"
          description="Hide notification preview text while screen sharing or recording."
        >
          <SettingsSwitch
            checked={config.maskNotificationsDuringScreenShare}
            label="Toggle screen-share privacy masking"
            onToggle={() =>
              updateConfig((prev) => ({
                ...prev,
                maskNotificationsDuringScreenShare: !prev.maskNotificationsDuringScreenShare,
              }))
            }
          />
        </SettingsRow>
      </div>

      <div {...stylex.props(sx.section)}>
        <div {...stylex.props(sx.sectionHeading)}>Channels</div>
        {DEFAULT_AUTOPILOT_CHANNELS.map((channel) => (
          <button
            key={channel.id}
            type="button"
            {...stylex.props(
              sx.channelRow,
              channel.id === selectedChannel.id && sx.channelRowActive,
            )}
            onClick={() => setSelectedChannelId(channel.id)}
          >
            <div {...stylex.props(sx.channelMain)}>
              <div {...stylex.props(sx.rowLabel)}>{channel.title}</div>
              <div {...stylex.props(sx.rowDesc)}>{channel.description}</div>
            </div>
            <span {...stylex.props(sx.mutedMeta)}>{channel.schedule}</span>
          </button>
        ))}
        <div {...stylex.props(sx.instructionsWrap)}>
          <div {...stylex.props(sx.mutedMeta)}>Instructions for {selectedChannel.title}</div>
          <textarea
            value={currentInstructions}
            maxLength={2000}
            placeholder="Add instructions…"
            {...stylex.props(sx.textarea)}
            onChange={(e) =>
              updateConfig((prev) => ({
                ...prev,
                instructionsByChannel: {
                  ...prev.instructionsByChannel,
                  [selectedChannel.id]: e.target.value,
                },
              }))
            }
          />
        </div>
      </div>
    </div>
  );
}
