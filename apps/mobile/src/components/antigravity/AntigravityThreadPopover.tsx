import { Text, View } from "nitro-ui-renderer";
import {
  ALL_ANTIGRAVITY_MODES,
  ANTIGRAVITY_EFFORT_LABELS,
  ANTIGRAVITY_MODE_META,
  type AntigravityEffortLevel,
  type AntigravityExecutionMode,
  type AntigravityModelOption,
  type AntigravityThreadState,
} from "../../host/antigravityClient.ts";
import { formatShortModel } from "../../host/shared.ts";
import type { AntigravityThreadPopoverKind } from "../../host/useAntigravityThreadController.ts";
import { PSIONIC_FONTS } from "../../ui/fonts.ts";
import { Icon } from "../../ui/Icon.tsx";
import { Pressable } from "../../ui/Pressable.tsx";
import { HIT_TARGET, RADIUS, SCREEN_MARGIN, SPACING } from "../../ui/spacing.ts";
import { THEME } from "../../ui/theme.ts";

export function AntigravityThreadPopover(props: {
  readonly activePopover: Exclude<AntigravityThreadPopoverKind, null>;
  readonly thread: AntigravityThreadState;
  readonly activeModelMeta: AntigravityModelOption | undefined;
  readonly supportedEfforts: ReadonlyArray<AntigravityEffortLevel>;
  readonly onSelectPopover: (next: AntigravityThreadPopoverKind) => void;
  readonly onSwitchModel: (modelId: string) => void;
  readonly onSwitchEffort: (effort: AntigravityEffortLevel) => void;
  readonly onSwitchMode: (mode: AntigravityExecutionMode) => void;
  readonly onSelectCommand: (cmdName: string) => void;
}) {
  const { activePopover, thread, activeModelMeta, supportedEfforts } = props;

  return (
    <View
      layout={{
        marginHorizontal: SCREEN_MARGIN.feed,
        marginBottom: SPACING.xs,
        padding: SPACING.md,
        gap: SPACING.sm,
        borderWidth: 1,
      }}
      style={{
        background: THEME.surface0,
        borderColor: THEME.separator,
        cornerRadius: RADIUS.sheet,
      }}
    >
      <View
        layout={{
          flexDirection: "row",
          alignItems: "center",
          justifyContent: "space-between",
        }}
      >
        <Text color={THEME.inkMuted} font={PSIONIC_FONTS.sans.semibold} fontSize={12}>
          {activePopover === "menu"
            ? "Options"
            : activePopover === "model"
              ? "Model"
              : activePopover === "effort"
                ? "Thinking Effort"
                : activePopover === "mode"
                  ? "Execution Mode"
                  : "Slash Commands"}
        </Text>
        <Pressable
          onPress={() => props.onSelectPopover(null)}
          accessibilityTitle="Close picker"
          layout={{ width: 28, height: 28, alignItems: "center", justifyContent: "center" }}
        >
          <Icon name="xmark" size={14} color={THEME.inkMuted} />
        </Pressable>
      </View>

      {activePopover === "menu" ? (
        <View>
          {[
            {
              id: "model",
              label: "Model",
              value: activeModelMeta?.name ?? formatShortModel(thread.model),
              onPress: () => props.onSelectPopover("model"),
            },
            ...(supportedEfforts.length > 0
              ? [
                  {
                    id: "effort",
                    label: "Thinking Effort",
                    value: ANTIGRAVITY_EFFORT_LABELS[thread.effort ?? "medium"],
                    onPress: () => props.onSelectPopover("effort"),
                  },
                ]
              : []),
            {
              id: "mode",
              label: "Execution Mode",
              value: ANTIGRAVITY_MODE_META[thread.mode].shortLabel,
              onPress: () => props.onSelectPopover("mode"),
            },
            {
              id: "commands",
              label: "Slash Commands",
              value: "/",
              onPress: () => props.onSelectPopover("commands"),
            },
          ].map((row, idx) => (
            <View key={row.id}>
              {idx > 0 ? (
                <View layout={{ height: 1 }} style={{ background: THEME.separator }} />
              ) : null}
              <Pressable
                onPress={row.onPress}
                layout={{
                  flexDirection: "row",
                  alignItems: "center",
                  justifyContent: "space-between",
                  minHeight: HIT_TARGET,
                  paddingVertical: SPACING.sm,
                }}
              >
                <Text color={THEME.inkPrimary} font={PSIONIC_FONTS.sans.medium} fontSize={15}>
                  {row.label}
                </Text>
                <Text color={THEME.inkMuted} font={PSIONIC_FONTS.sans.regular} fontSize={13}>
                  {row.value}
                </Text>
              </Pressable>
            </View>
          ))}
        </View>
      ) : null}

      {activePopover === "model" ? (
        <View>
          {thread.availableModels.map((m, idx) => {
            const selected = m.id === thread.model;
            return (
              <View key={m.id}>
                {idx > 0 ? (
                  <View layout={{ height: 1 }} style={{ background: THEME.separator }} />
                ) : null}
                <Pressable
                  onPress={() => props.onSwitchModel(m.id)}
                  layout={{
                    flexDirection: "row",
                    alignItems: "center",
                    justifyContent: "space-between",
                    minHeight: HIT_TARGET,
                    paddingVertical: SPACING.sm,
                  }}
                >
                  <Text
                    color={selected ? THEME.accent : THEME.inkPrimary}
                    font={selected ? PSIONIC_FONTS.sans.semibold : PSIONIC_FONTS.sans.regular}
                    fontSize={15}
                  >
                    {m.name}
                  </Text>
                  {selected ? <Icon name="checkmark" size={14} color={THEME.accent} /> : null}
                </Pressable>
              </View>
            );
          })}
        </View>
      ) : null}

      {activePopover === "effort" ? (
        <View>
          {supportedEfforts.map((eff, idx) => {
            const selected = eff === thread.effort;
            return (
              <View key={eff}>
                {idx > 0 ? (
                  <View layout={{ height: 1 }} style={{ background: THEME.separator }} />
                ) : null}
                <Pressable
                  onPress={() => props.onSwitchEffort(eff)}
                  layout={{
                    flexDirection: "row",
                    alignItems: "center",
                    justifyContent: "space-between",
                    minHeight: HIT_TARGET,
                    paddingVertical: SPACING.sm,
                  }}
                >
                  <Text
                    color={selected ? THEME.accent : THEME.inkPrimary}
                    font={selected ? PSIONIC_FONTS.sans.semibold : PSIONIC_FONTS.sans.regular}
                    fontSize={15}
                  >
                    {ANTIGRAVITY_EFFORT_LABELS[eff]}
                  </Text>
                  {selected ? <Icon name="checkmark" size={14} color={THEME.accent} /> : null}
                </Pressable>
              </View>
            );
          })}
        </View>
      ) : null}

      {activePopover === "mode" ? (
        <View>
          {(thread.availableModes.length > 0 ? thread.availableModes : ALL_ANTIGRAVITY_MODES).map(
            (m, idx) => {
              const selected = m === thread.mode;
              return (
                <View key={m}>
                  {idx > 0 ? (
                    <View layout={{ height: 1 }} style={{ background: THEME.separator }} />
                  ) : null}
                  <Pressable
                    onPress={() => props.onSwitchMode(m)}
                    layout={{
                      flexDirection: "row",
                      alignItems: "center",
                      justifyContent: "space-between",
                      gap: SPACING.sm,
                      minHeight: HIT_TARGET,
                      paddingVertical: SPACING.sm,
                    }}
                  >
                    <View layout={{ flex: 1, gap: 2 }}>
                      <Text
                        color={selected ? THEME.accent : THEME.inkPrimary}
                        font={selected ? PSIONIC_FONTS.sans.semibold : PSIONIC_FONTS.sans.regular}
                        fontSize={15}
                      >
                        {ANTIGRAVITY_MODE_META[m].label}
                      </Text>
                      <Text
                        color={THEME.inkMuted}
                        font={PSIONIC_FONTS.sans.regular}
                        fontSize={12}
                      >
                        {ANTIGRAVITY_MODE_META[m].description}
                      </Text>
                    </View>
                    {selected ? <Icon name="checkmark" size={14} color={THEME.accent} /> : null}
                  </Pressable>
                </View>
              );
            },
          )}
        </View>
      ) : null}

      {activePopover === "commands" ? (
        <View>
          {thread.availableCommands.map((cmd, idx) => (
            <View key={cmd.name}>
              {idx > 0 ? (
                <View layout={{ height: 1 }} style={{ background: THEME.separator }} />
              ) : null}
              <Pressable
                onPress={() => props.onSelectCommand(cmd.name)}
                layout={{
                  flexDirection: "row",
                  alignItems: "center",
                  justifyContent: "space-between",
                  gap: SPACING.sm,
                  minHeight: HIT_TARGET,
                  paddingVertical: SPACING.sm,
                }}
              >
                <Text color={THEME.accent} font={PSIONIC_FONTS.mono.medium} fontSize={13}>
                  {`/${cmd.name}${cmd.hint ? ` ${cmd.hint}` : ""}`}
                </Text>
                {cmd.description ? (
                  <Text
                    color={THEME.inkMuted}
                    font={PSIONIC_FONTS.sans.regular}
                    fontSize={12}
                    numberOfLines={1}
                    iosRenderer="core-text"
                    layout={{ flex: 1 }}
                  >
                    {cmd.description}
                  </Text>
                ) : null}
              </Pressable>
            </View>
          ))}
        </View>
      ) : null}
    </View>
  );
}
