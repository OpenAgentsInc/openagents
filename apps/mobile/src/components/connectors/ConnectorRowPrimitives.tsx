import type { ReactNode } from "react";
import { Text, View } from "nitro-ui-renderer";
import {
  PHONE_CONNECTOR_PRIVACY_SUBTITLE,
  type ConnectorCatalogItem,
  type PhoneConnectorKind,
} from "../../host/connectors.ts";
import { permissionLabel, permissionTone } from "../../host/useConnectAppsController.ts";
import { PillBadge } from "../../ui/Badge.tsx";
import { PSIONIC_FONTS } from "../../ui/fonts.ts";
import { TogglePill } from "../../ui/Grouped.tsx";
import { Icon } from "../../ui/Icon.tsx";
import { Pressable } from "../../ui/Pressable.tsx";
import { THEME } from "../../ui/theme.ts";

export function ConnectorIconBadge(props: { readonly item: ConnectorCatalogItem }) {
  return (
    <View
      layout={{
        width: 44,
        height: 44,
        alignItems: "center",
        justifyContent: "center",
        borderWidth: 1,
      }}
      style={{
        background: THEME.surface2,
        borderColor: THEME.borderStrong,
        cornerRadius: 13,
      }}
    >
      <Icon name={props.item.iconName} size={20} color={props.item.accentColor} />
    </View>
  );
}

export function SectionHeading(props: {
  readonly title: string;
  readonly subtitle?: string;
  readonly showChevron?: boolean;
  readonly onPress?: () => void;
}) {
  const content = (
    <View layout={{ gap: 2, paddingHorizontal: 2 }}>
      <View layout={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
        <Text
          color={THEME.inkPrimary}
          font={PSIONIC_FONTS.sans.semibold}
          fontSize={16}
          numberOfLines={1}
          iosRenderer="core-text"
        >
          {props.title}
        </Text>
        {props.showChevron ? (
          <Icon name="chevron.right" size={12} color={THEME.inkMuted} />
        ) : null}
      </View>
      {props.subtitle ? (
        <Text
          color={THEME.inkMuted}
          font={PSIONIC_FONTS.sans.regular}
          fontSize={12}
          numberOfLines={1}
          iosRenderer="core-text"
        >
          {props.subtitle}
        </Text>
      ) : null}
    </View>
  );

  if (props.onPress) {
    return <Pressable onPress={props.onPress}>{content}</Pressable>;
  }
  return content;
}

export function ConnectorCardRow(props: {
  readonly item: ConnectorCatalogItem;
  readonly busy: boolean;
  readonly showReason?: boolean;
  readonly actionLabelOverride?: string;
  readonly onAction: (item: ConnectorCatalogItem) => void;
}) {
  const { item, busy } = props;
  const actionLabel = busy
    ? "Working"
    : props.actionLabelOverride
      ? props.actionLabelOverride
      : item.connected
        ? "Connected"
        : item.needsAuth
          ? "Reconnect"
          : "Connect";

  return (
    <View
      layout={{
        flexDirection: "row",
        alignItems: "center",
        gap: 12,
        paddingHorizontal: 14,
        paddingVertical: 13,
      }}
    >
      <ConnectorIconBadge item={item} />

      <View layout={{ flex: 1, gap: 3 }}>
        <View layout={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
          <Text
            color={THEME.inkPrimary}
            font={PSIONIC_FONTS.sans.semibold}
            fontSize={15}
            numberOfLines={1}
            iosRenderer="core-text"
          >
            {item.name}
          </Text>
          {item.verified ? (
            <Icon name="checkmark.circle.fill" size={13} color={THEME.verified} />
          ) : null}
        </View>

        <Text
          color={THEME.inkSecondary}
          font={PSIONIC_FONTS.sans.regular}
          fontSize={13}
          lineHeight={18}
          numberOfLines={2}
        >
          {item.description}
        </Text>

        {props.showReason && item.reason ? (
          <Text
            color={THEME.inkMuted}
            font={PSIONIC_FONTS.sans.medium}
            fontSize={12}
            numberOfLines={1}
            iosRenderer="core-text"
          >
            {item.reason}
          </Text>
        ) : null}
      </View>

      <Pressable
        disabled={busy}
        onPress={() => props.onAction(item)}
        layout={{
          paddingHorizontal: 14,
          paddingVertical: 7,
          borderWidth: item.connected ? 1 : 0,
        }}
        style={{
          background: item.connected ? THEME.surface2 : "#FFFFFF",
          borderColor: item.connected ? THEME.borderStrong : "#FFFFFF",
          cornerRadius: 999,
          opacity: busy ? 0.55 : 1,
        }}
      >
        <Text
          color={item.connected ? THEME.inkPrimary : THEME.inkInverse}
          font={PSIONIC_FONTS.sans.semibold}
          fontSize={13}
          numberOfLines={1}
          iosRenderer="core-text"
        >
          {actionLabel}
        </Text>
      </Pressable>
    </View>
  );
}

export function PhoneConnectorRow(props: {
  readonly item: ConnectorCatalogItem;
  readonly busy: boolean;
  readonly onToggle: (kind: PhoneConnectorKind, nextEnabled: boolean) => void;
}) {
  const { item, busy } = props;
  const phoneKind = item.phoneKind;
  if (!phoneKind) return null;

  const isOn = item.phoneToggleEnabled === true && item.phonePermission === "granted";

  return (
    <View
      layout={{
        flexDirection: "row",
        alignItems: "center",
        gap: 12,
        paddingHorizontal: 14,
        paddingVertical: 13,
      }}
    >
      <ConnectorIconBadge item={item} />

      <View layout={{ flex: 1, gap: 4 }}>
        <View layout={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
          <Text
            color={THEME.inkPrimary}
            font={PSIONIC_FONTS.sans.semibold}
            fontSize={15}
            numberOfLines={1}
            iosRenderer="core-text"
          >
            {item.name}
          </Text>
          <PillBadge
            label={permissionLabel(item.phonePermission)}
            tone={permissionTone(item.phonePermission)}
          />
        </View>

        <Text
          color={THEME.inkSecondary}
          font={PSIONIC_FONTS.sans.regular}
          fontSize={13}
          lineHeight={18}
          numberOfLines={2}
        >
          {item.description}
        </Text>

        <Text
          color={THEME.inkMuted}
          font={PSIONIC_FONTS.sans.medium}
          fontSize={12}
          numberOfLines={1}
          iosRenderer="core-text"
        >
          {item.privacyNote ?? PHONE_CONNECTOR_PRIVACY_SUBTITLE}
        </Text>
      </View>

      <View style={{ opacity: busy ? 0.55 : 1 }}>
        <TogglePill
          value={isOn}
          onToggle={(next) => {
            if (!busy) props.onToggle(phoneKind, next);
          }}
        />
      </View>
    </View>
  );
}

export function CardGroup(props: { readonly children: ReadonlyArray<ReactNode> }) {
  const valid = props.children.filter(Boolean);
  if (valid.length === 0) return null;
  return (
    <View
      layout={{ overflow: "hidden", borderWidth: 1 }}
      style={{
        background: THEME.surface1,
        borderColor: THEME.border,
        cornerRadius: 18,
      }}
    >
      {valid.map((child, idx) => (
        <View key={idx}>
          {idx > 0 ? (
            <View layout={{ height: 1, marginLeft: 70 }} style={{ background: THEME.separator }} />
          ) : null}
          {child}
        </View>
      ))}
    </View>
  );
}
