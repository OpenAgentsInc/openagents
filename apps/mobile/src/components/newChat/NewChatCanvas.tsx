import { Text, View } from "nitro-ui-renderer";
import type { HostHarnessDescriptor } from "../../host/hostClient.ts";
import {
  resolveNewChatCanvasTitle,
  type NewChatRunMode,
} from "../../host/newChatModel.ts";
import { PSIONIC_FONTS } from "../../ui/fonts.ts";
import { triggerHaptic } from "../../ui/haptics.ts";
import { Icon } from "../../ui/Icon.tsx";
import { Pressable } from "../../ui/Pressable.tsx";
import { RADIUS, SCREEN_MARGIN, SPACING } from "../../ui/spacing.ts";
import { THEME } from "../../ui/theme.ts";

export interface NewChatCanvasProps {
  readonly mode: NewChatRunMode;
  readonly submitting: boolean;
  readonly workspaceSubtitle: string;
  readonly harnesses?: ReadonlyArray<HostHarnessDescriptor>;
  readonly selectedHarnessId?: string;
  readonly selectedModelLabel?: string;
  readonly canCycleModel?: boolean;
  readonly onSelectHarness?: (harnessId: string) => void;
  readonly onCycleModel?: () => void;
  readonly error: string | null;
  readonly showCloudLoginCta: boolean;
  readonly onOpenAccount?: () => void;
}

export function NewChatCanvas(props: NewChatCanvasProps) {
  return (
    <View
      layout={{
        flex: 1,
        alignItems: "center",
        justifyContent: "center",
        paddingHorizontal: SCREEN_MARGIN.entry,
        gap: SPACING.xs,
      }}
    >
      <Icon
        name={props.mode === "cloud" ? "cloud" : "laptopcomputer"}
        size={28}
        color={THEME.inkMuted}
      />
      <Text
        color={THEME.inkPrimary}
        font={PSIONIC_FONTS.sans.semibold}
        fontSize={18}
        numberOfLines={1}
        textAlign="center"
      >
        {resolveNewChatCanvasTitle(props.mode, props.submitting)}
      </Text>
      <Text
        color={THEME.inkMuted}
        font={PSIONIC_FONTS.mono.regular}
        fontSize={12}
        numberOfLines={1}
        textAlign="center"
      >
        {props.workspaceSubtitle}
      </Text>
      {props.mode === "local" && props.harnesses && props.harnesses.length > 0 ? (
        <View
          layout={{
            flexDirection: "row",
            flexWrap: "wrap",
            justifyContent: "center",
            gap: SPACING.xs,
            marginTop: SPACING.md,
          }}
        >
          {props.harnesses.map((harness) => {
            const active = props.selectedHarnessId === harness.id;
            return (
              <Pressable
                key={harness.id}
                onPress={() => props.onSelectHarness?.(harness.id)}
                accessibilityTitle={harness.name}
                layout={{
                  flexDirection: "row",
                  alignItems: "center",
                  gap: SPACING.xs,
                  paddingHorizontal: SPACING.sm,
                  paddingVertical: SPACING.xs,
                  borderWidth: 1,
                }}
                style={{
                  background: active ? THEME.surface1 : THEME.surface0,
                  borderColor: active ? THEME.borderStrong : THEME.separator,
                  cornerRadius: RADIUS.pill,
                }}
              >
                <View
                  layout={{ width: 6, height: 6 }}
                  style={{
                    background: harness.ready ? THEME.ok : THEME.warn,
                    cornerRadius: RADIUS.pill,
                  }}
                />
                <Text
                  color={
                    active
                      ? THEME.inkPrimary
                      : harness.ready
                        ? THEME.inkSecondary
                        : THEME.inkMuted
                  }
                  font={active ? PSIONIC_FONTS.sans.semibold : PSIONIC_FONTS.sans.medium}
                  fontSize={12}
                  numberOfLines={1}
                >
                  {harness.name}
                </Text>
              </Pressable>
            );
          })}
        </View>
      ) : null}
      {props.mode === "local" && props.selectedModelLabel ? (
        props.canCycleModel && props.onCycleModel ? (
          <Pressable
            onPress={props.onCycleModel}
            accessibilityTitle={`Switch model (${props.selectedModelLabel})`}
            layout={{
              flexDirection: "row",
              alignItems: "center",
              gap: 4,
              marginTop: SPACING.xs,
              paddingHorizontal: SPACING.sm,
              paddingVertical: 4,
            }}
            style={{
              background: THEME.surface0,
              cornerRadius: RADIUS.pill,
            }}
          >
            <Text
              color={THEME.inkSecondary}
              font={PSIONIC_FONTS.mono.regular}
              fontSize={11}
              numberOfLines={1}
              textAlign="center"
            >
              {props.selectedModelLabel}
            </Text>
            <Icon name="chevron.up.chevron.down" size={10} color={THEME.inkMuted} />
          </Pressable>
        ) : (
          <Text
            color={THEME.inkMuted}
            font={PSIONIC_FONTS.mono.regular}
            fontSize={11}
            numberOfLines={1}
            textAlign="center"
            layout={{ marginTop: SPACING.xs }}
          >
            {props.selectedModelLabel}
          </Text>
        )
      ) : null}
      {props.error ? (
        <Text
          color={THEME.danger}
          font={PSIONIC_FONTS.sans.regular}
          fontSize={13}
          textAlign="center"
          layout={{ paddingTop: SPACING.sm }}
        >
          {props.error}
        </Text>
      ) : null}
      {props.showCloudLoginCta && props.onOpenAccount ? (
        <Pressable
          onPress={() => {
            triggerHaptic("light");
            props.onOpenAccount?.();
          }}
          layout={{
            marginTop: SPACING.md,
            paddingHorizontal: SPACING.lg,
            paddingVertical: SPACING.sm,
          }}
          style={{
            background: THEME.inkPrimary,
            cornerRadius: RADIUS.pill,
          }}
        >
          <Text color={THEME.bg} font={PSIONIC_FONTS.sans.semibold} fontSize={14}>
            Log in to OpenAgents
          </Text>
        </Pressable>
      ) : null}
    </View>
  );
}
