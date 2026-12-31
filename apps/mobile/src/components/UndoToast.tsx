import { Text, useSafeAreaInsets, View } from "nitro-ui-renderer";
import type { PendingTriageAction } from "../host/sessionTriage.ts";
import { PSIONIC_FONTS } from "../ui/fonts.ts";
import { GlassSurface } from "../ui/GlassSurface.tsx";
import { Pressable } from "../ui/Pressable.tsx";
import { THEME } from "../ui/theme.ts";

export interface UndoToastProps {
  readonly action: PendingTriageAction | null;
  readonly onUndo: () => void;
  /** Extra vertical clearance above bottom chrome / safe area. Defaults to 12. */
  readonly bottomOffset?: number;
}

function formatUndoToastMessage(action: PendingTriageAction): string {
  const title = action.session.title.trim() || "Untitled session";
  const verb = action.kind === "delete" ? "Deleted" : "Archived";
  return `${verb} "${title}"`;
}

/**
 * Floating pure-OLED glass toast positioned cleanly above the bottom safe area,
 * showing `Archived "<title>"` or `Deleted "<title>"` with a crisp white pill Undo button.
 */
export function UndoToast(props: UndoToastProps) {
  const safeArea = useSafeAreaInsets();
  if (!props.action) return null;

  const isDelete = props.action.kind === "delete";
  const bottom = Math.max(16, safeArea.bottom + (props.bottomOffset ?? 12));

  return (
    <View
      layout={{
        position: "absolute",
        left: 16,
        right: 16,
        bottom,
      }}
    >
      <GlassSurface
        cornerRadius={20}
        interactive={true}
        layout={{
          flexDirection: "row",
          alignItems: "center",
          justifyContent: "space-between",
          paddingLeft: 14,
          paddingRight: 10,
          paddingVertical: 10,
          gap: 12,
        }}
      >
        <View layout={{ flexDirection: "row", alignItems: "center", gap: 10, flex: 1 }}>
          <View
            layout={{ width: 8, height: 8 }}
            style={{
              background: isDelete ? THEME.danger : THEME.accent,
              cornerRadius: 999,
            }}
          />
          <Text
            color={THEME.inkPrimary}
            font={PSIONIC_FONTS.sans.medium}
            fontSize={13.5}
            numberOfLines={1}
            iosRenderer="core-text"
            layout={{ flex: 1 }}
          >
            {formatUndoToastMessage(props.action)}
          </Text>
        </View>

        <Pressable
          onPress={props.onUndo}
          accessibilityTitle="Undo"
          layout={{
            paddingHorizontal: 14,
            paddingVertical: 7,
            alignItems: "center",
            justifyContent: "center",
          }}
          style={{
            background: "#FFFFFF",
            cornerRadius: 999,
          }}
        >
          <Text
            color={THEME.inkInverse}
            font={PSIONIC_FONTS.sans.semibold}
            fontSize={13}
            numberOfLines={1}
            iosRenderer="core-text"
          >
            Undo
          </Text>
        </Pressable>
      </GlassSurface>
    </View>
  );
}
