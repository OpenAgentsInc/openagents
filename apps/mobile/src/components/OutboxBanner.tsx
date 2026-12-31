import { Text, View } from "nitro-ui-renderer";
import type { OutboxItem } from "../host/outbox.ts";
import { PSIONIC_FONTS } from "../ui/fonts.ts";
import { triggerHaptic } from "../ui/haptics.ts";
import { Pressable } from "../ui/Pressable.tsx";
import { THEME } from "../ui/theme.ts";

export interface OutboxBannerProps {
  readonly items: ReadonlyArray<OutboxItem>;
  readonly onRetry: (id: string) => void;
  readonly onDiscard: (id: string) => void;
}

function statusMeta(item: OutboxItem): {
  readonly label: string;
  readonly dotColor: string;
  readonly borderColor: string;
  readonly bgColor: string;
  readonly textColor: string;
} {
  if (item.status === "sending") {
    return {
      label: "Sending...",
      dotColor: THEME.accent,
      borderColor: THEME.accentBorder,
      bgColor: THEME.accentBg,
      textColor: THEME.accent,
    };
  }
  if (item.status === "failed") {
    return {
      label: "Failed",
      dotColor: THEME.danger,
      borderColor: THEME.dangerBorder,
      bgColor: THEME.dangerBg,
      textColor: THEME.danger,
    };
  }
  return {
    label: "Pending · Waiting for host",
    dotColor: THEME.warn,
    borderColor: THEME.border,
    bgColor: THEME.surface1,
    textColor: THEME.inkSecondary,
  };
}

function itemPreview(item: OutboxItem): string | null {
  if (item.kind === "followup" || item.kind === "steer") {
    const trimmed = item.prompt.trim().replace(/\s+/g, " ");
    return trimmed.length > 0 ? trimmed : null;
  }
  if (item.kind === "new_thread") {
    const candidate = (item.initialPrompt ?? item.title ?? "").trim().replace(/\s+/g, " ");
    return candidate.length > 0 ? candidate : "New chat";
  }
  if (item.decision === "deny") return "Deny tool approval";
  if (item.decision === "allow-session") return "Allow for session";
  return "Approve tool";
}

/**
 * Calm Darklit inline pill/row displaying queued, sending, and failed outbox
 * items for the current thread with 1-tap Retry and Discard actions.
 */
export function OutboxBanner(props: OutboxBannerProps) {
  const visible = props.items.filter((item) => item.status !== "sent");
  if (visible.length === 0) return null;

  return (
    <View layout={{ paddingHorizontal: 14, paddingVertical: 6, gap: 6 }}>
      {visible.map((item) => {
        const meta = statusMeta(item);
        const preview = itemPreview(item);

        return (
          <View
            key={item.id}
            layout={{
              flexDirection: "row",
              alignItems: "center",
              justifyContent: "space-between",
              gap: 10,
              paddingHorizontal: 12,
              paddingVertical: 8,
              borderWidth: 1,
            }}
            style={{
              background: meta.bgColor,
              borderColor: meta.borderColor,
              cornerRadius: 14,
            }}
          >
            <View
              layout={{
                flex: 1,
                flexDirection: "row",
                alignItems: "center",
                gap: 8,
                minWidth: 0,
              }}
            >
              <View
                layout={{ width: 6, height: 6 }}
                style={{ background: meta.dotColor, cornerRadius: 999 }}
              />
              <View layout={{ flex: 1, gap: 1, minWidth: 0 }}>
                <Text
                  color={meta.textColor}
                  font={PSIONIC_FONTS.sans.medium}
                  fontSize={12}
                  numberOfLines={1}
                  iosRenderer="core-text"
                >
                  {meta.label}
                </Text>
                {preview ? (
                  <Text
                    color={THEME.inkMuted}
                    font={PSIONIC_FONTS.sans.regular}
                    fontSize={12}
                    numberOfLines={1}
                    iosRenderer="core-text"
                  >
                    {preview}
                  </Text>
                ) : null}
              </View>
            </View>

            {item.status === "failed" ? (
              <View layout={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
                <Pressable
                  onPress={() => {
                    triggerHaptic("light");
                    props.onRetry(item.id);
                  }}
                  accessibilityTitle="Retry queued message"
                  layout={{
                    paddingHorizontal: 9,
                    paddingVertical: 4,
                    borderWidth: 1,
                  }}
                  style={{
                    background: THEME.surface2,
                    borderColor: THEME.borderStrong,
                    cornerRadius: 999,
                  }}
                >
                  <Text
                    color={THEME.inkPrimary}
                    font={PSIONIC_FONTS.sans.semibold}
                    fontSize={12}
                    numberOfLines={1}
                    iosRenderer="core-text"
                  >
                    Retry
                  </Text>
                </Pressable>
                <View
                  layout={{ width: 1, height: 12 }}
                  style={{ background: THEME.separator }}
                />
                <Pressable
                  onPress={() => {
                    triggerHaptic("warning");
                    props.onDiscard(item.id);
                  }}
                  accessibilityTitle="Discard queued message"
                  layout={{
                    paddingHorizontal: 9,
                    paddingVertical: 4,
                  }}
                  style={{
                    background: "#00000000",
                    cornerRadius: 999,
                  }}
                >
                  <Text
                    color={THEME.danger}
                    font={PSIONIC_FONTS.sans.medium}
                    fontSize={12}
                    numberOfLines={1}
                    iosRenderer="core-text"
                  >
                    Discard
                  </Text>
                </Pressable>
              </View>
            ) : item.status === "pending" ? (
              <Pressable
                onPress={() => {
                  triggerHaptic("warning");
                  props.onDiscard(item.id);
                }}
                accessibilityTitle="Discard queued message"
                layout={{
                  paddingHorizontal: 8,
                  paddingVertical: 4,
                }}
              >
                <Text
                  color={THEME.inkMuted}
                  font={PSIONIC_FONTS.sans.medium}
                  fontSize={12}
                  numberOfLines={1}
                  iosRenderer="core-text"
                >
                  Discard
                </Text>
              </Pressable>
            ) : null}
          </View>
        );
      })}
    </View>
  );
}
