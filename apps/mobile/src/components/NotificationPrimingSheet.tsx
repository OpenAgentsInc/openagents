import { useState } from "react";
import { Text, View } from "nitro-ui-renderer";
import { Button } from "../ui/Button.tsx";
import { PSIONIC_FONTS } from "../ui/fonts.ts";
import { Icon } from "../ui/Icon.tsx";
import { THEME } from "../ui/theme.ts";
import type { PushPermissionStatus } from "../host/pushNotifications.ts";

export interface NotificationPrimingSheetProps {
  /** Invoked when the user taps the primary "Turn on" button. */
  readonly onTurnOn: () => Promise<boolean | void> | boolean | void;
  /** Invoked when the user dismisses priming with "Not now". */
  readonly onNotNow: () => void;
  /** Optional current OS permission state to show a calm Settings hint if denied. */
  readonly permissionStatus?: PushPermissionStatus;
}

/**
 * Pre-permission notification priming sheet matching `docs/mvp-spec.md` (`IMG_5592`):
 * - Pure OLED `#000000` ground with `#14161A` card surface and Psionic Sans typography
 * - `"Stay up to date!"` badge + `"Turn on notifications"` headline
 * - Full-width white `"Turn on"` CTA + quiet `"Not now"` dismissal
 */
export function NotificationPrimingSheet(props: NotificationPrimingSheetProps) {
  const [requesting, setRequesting] = useState(false);

  const handleTurnOn = () => {
    if (requesting) return;
    setRequesting(true);
    Promise.resolve(props.onTurnOn())
      .catch(() => {
        // Caller surfaces any error state if needed.
      })
      .finally(() => {
        setRequesting(false);
      });
  };

  const isDenied = props.permissionStatus === "denied";

  return (
    <View
      layout={{
        flex: 1,
        justifyContent: "space-between",
        paddingHorizontal: 24,
        paddingTop: 40,
        paddingBottom: 32,
        gap: 24,
      }}
      style={{ background: THEME.bg }}
    >
      <View layout={{ flex: 1, justifyContent: "center", alignItems: "center", gap: 20 }}>
        {/* Status pill */}
        <View
          layout={{
            flexDirection: "row",
            alignItems: "center",
            gap: 6,
            paddingHorizontal: 14,
            paddingVertical: 6,
            borderWidth: 1,
          }}
          style={{
            background: THEME.surface1,
            borderColor: THEME.border,
            cornerRadius: 999,
          }}
        >
          <Icon name="bell.badge" size={14} color={THEME.accent} />
          <Text
            color={THEME.inkPrimary}
            font={PSIONIC_FONTS.sans.medium}
            fontSize={13}
            numberOfLines={1}
            iosRenderer="core-text"
          >
            Stay up to date!
          </Text>
        </View>

        {/* Emblem */}
        <View
          layout={{
            width: 84,
            height: 84,
            alignItems: "center",
            justifyContent: "center",
            borderWidth: 1,
          }}
          style={{
            background: THEME.accentBg,
            borderColor: THEME.accentBorder,
            cornerRadius: 28,
          }}
        >
          <Icon name="bell.badge" size={38} color={THEME.accent} />
        </View>

        {/* Headline & copy */}
        <View layout={{ alignItems: "center", gap: 10, paddingHorizontal: 8 }}>
          <Text
            color={THEME.inkPrimary}
            font={PSIONIC_FONTS.sans.bold}
            fontSize={26}
            lineHeight={32}
            textAlign="center"
          >
            Turn on notifications
          </Text>
          <Text
            color={THEME.inkSecondary}
            font={PSIONIC_FONTS.sans.regular}
            fontSize={15}
            lineHeight={22}
            textAlign="center"
          >
            Let your agents notify you when something needs your attention or is ready for review.
          </Text>
        </View>

        {/* Feature & privacy highlights */}
        <View
          layout={{
            alignSelf: "stretch",
            padding: 16,
            gap: 12,
            borderWidth: 1,
          }}
          style={{
            background: THEME.surface1,
            borderColor: THEME.border,
            cornerRadius: 18,
          }}
        >
          <PrimingRow
            icon="checkmark.circle"
            color={THEME.ok}
            label="Approve or deny from Lock Screen and Watch"
          />
          <PrimingRow
            icon="lock.fill"
            color={THEME.accent}
            label="End-to-end encrypted and decrypted on device"
          />
          <PrimingRow
            icon="shield"
            color={THEME.verified}
            label="Zero plaintext prompts sent to push relays"
          />
        </View>

        {isDenied ? (
          <Text
            color={THEME.warn}
            font={PSIONIC_FONTS.sans.medium}
            fontSize={13}
            lineHeight={18}
            textAlign="center"
          >
            Notifications are currently turned off in Settings.
          </Text>
        ) : null}
      </View>

      {/* Actions */}
      <View layout={{ gap: 10, alignSelf: "stretch" }}>
        <Button
          label={requesting ? "Turning on..." : "Turn on"}
          onPress={handleTurnOn}
          variant="primary"
          size="lg"
          fullWidth={true}
          disabled={requesting}
        />
        <Button
          label="Not now"
          onPress={props.onNotNow}
          variant="ghost"
          size="md"
          fullWidth={true}
          disabled={requesting}
        />
      </View>
    </View>
  );
}

function PrimingRow(props: {
  readonly icon: string;
  readonly color: string;
  readonly label: string;
}) {
  return (
    <View layout={{ flexDirection: "row", alignItems: "center", gap: 12 }}>
      <View
        layout={{
          width: 28,
          height: 28,
          alignItems: "center",
          justifyContent: "center",
        }}
        style={{
          background: THEME.surface2,
          cornerRadius: 8,
        }}
      >
        <Icon name={props.icon} size={15} color={props.color} />
      </View>
      <Text
        color={THEME.inkPrimary}
        font={PSIONIC_FONTS.sans.medium}
        fontSize={14}
        lineHeight={20}
        layout={{ flex: 1 }}
      >
        {props.label}
      </Text>
    </View>
  );
}
