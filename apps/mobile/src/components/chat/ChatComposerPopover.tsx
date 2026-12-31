import { ScrollView, ScrollViewContent, Text, View } from "nitro-ui-renderer";
import {
  buildAgentMentionPrompt,
  type AgentPersona,
} from "../../host/agentPersonas.ts";
import type {
  HostHarnessDescriptor,
  PsionicDayToDayState,
  PsionicSlashCommand,
  TBenchWorkbenchCatalogSnapshot,
} from "../../host/hostClient.ts";
import {
  formatDayToDayProfileLabel,
  formatModelDisplayName,
  formatPermissionModeLabel,
  formatReasoningEffortLabel,
  PERMISSION_MODE_OPTIONS,
  REASONING_EFFORT_OPTIONS,
} from "../../host/psionicPrefs.ts";
import { formatShortModel as shortModelName } from "../../host/shared.ts";
import type { ChatThreadPopoverKind } from "../../host/useChatThreadController.ts";
import { Button } from "../../ui/Button.tsx";
import { PSIONIC_FONTS } from "../../ui/fonts.ts";
import { triggerHaptic } from "../../ui/haptics.ts";
import { Icon } from "../../ui/Icon.tsx";
import { Pressable } from "../../ui/Pressable.tsx";
import { HIT_TARGET, RADIUS, SPACING } from "../../ui/spacing.ts";
import { THEME } from "../../ui/theme.ts";

export function ChatComposerPopover(props: {
  readonly activePopover: Exclude<ChatThreadPopoverKind, null | "more">;
  readonly harnesses?: ReadonlyArray<HostHarnessDescriptor>;
  readonly activeHarness?: HostHarnessDescriptor | undefined;
  readonly sessionModel: string;
  readonly availableModels: ReadonlyArray<string>;
  readonly currentPermMode: string;
  readonly currentEffort: string;
  readonly tbenchEnabled: boolean;
  readonly tbenchLoading: boolean;
  readonly tbenchCatalog: TBenchWorkbenchCatalogSnapshot | null;
  readonly daytoday?: PsionicDayToDayState | null;
  readonly commands: ReadonlyArray<PsionicSlashCommand>;
  readonly agentPersonas: ReadonlyArray<AgentPersona>;
  readonly hasOpenSettings: boolean;
  readonly hasOpenConnectApps: boolean;
  readonly onSelectPopover: (next: ChatThreadPopoverKind) => void;
  readonly onAttachImage: () => void;
  readonly onOpenTBench: () => void;
  readonly onOpenProfileSettings: () => void;
  readonly onOpenConnectApps: () => void;
  readonly onApplyQuickConfig: (
    patch: {
      readonly agentId?: string;
      readonly model?: string;
      readonly permissionMode?: string;
      readonly reasoningEffort?: string;
    },
    label: string,
  ) => void;
  readonly onSlashCommand: (label: string, action: string, insertsWithSpace: boolean) => void;
  readonly onMentionPersona: (promptText: string) => void;
  readonly onSendText: (text: string) => void;
  readonly onStartTBenchPrewarm: () => void;
}) {
  const { activePopover } = props;

  return (
    <View
      layout={{ padding: SPACING.md, gap: SPACING.sm, borderWidth: 1 }}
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
        <Text
          color={THEME.inkMuted}
          font={PSIONIC_FONTS.sans.semibold}
          fontSize={12}
          numberOfLines={1}
          iosRenderer="core-text"
        >
          {activePopover === "harness"
            ? "Harness"
            : activePopover === "model"
              ? "Model"
              : activePopover === "permission"
                ? "Permission Mode"
                : activePopover === "effort"
                  ? "Reasoning Effort"
                  : activePopover === "tbench"
                    ? "Terminal-Bench"
                    : activePopover === "attach"
                      ? "Actions"
                      : activePopover === "agents"
                        ? "Mention Agent"
                        : "Slash Commands"}
        </Text>
        <Pressable
          onPress={() => props.onSelectPopover(null)}
          accessibilityTitle="Close menu"
          layout={{ width: 28, height: 28, alignItems: "center", justifyContent: "center" }}
        >
          <Icon name="xmark" size={14} color={THEME.inkMuted} />
        </Pressable>
      </View>

      {activePopover === "attach" ? (
        <View>
          {[
            {
              id: "photo",
              icon: "photo",
              label: "Add Photo",
              detail: undefined as string | undefined,
              onPress: () => {
                props.onSelectPopover(null);
                props.onAttachImage();
              },
            },
            ...(props.harnesses && props.harnesses.length > 0
              ? [
                  {
                    id: "harness",
                    icon: "cpu",
                    label: "Harness",
                    detail: props.activeHarness?.name ?? "Default",
                    onPress: () => props.onSelectPopover("harness"),
                  },
                ]
              : []),
            {
              id: "model",
              icon: "sparkles",
              label: "Model",
              detail: shortModelName(props.sessionModel),
              onPress: () => props.onSelectPopover("model"),
            },
            {
              id: "permission",
              icon: "checkmark.shield",
              label: "Permissions",
              detail: formatPermissionModeLabel(props.currentPermMode),
              onPress: () => props.onSelectPopover("permission"),
            },
            {
              id: "effort",
              icon: "brain",
              label: "Reasoning Effort",
              detail: formatReasoningEffortLabel(props.currentEffort),
              onPress: () => props.onSelectPopover("effort"),
            },
            {
              id: "commands",
              icon: "terminal",
              label: "Slash Commands",
              detail: "/",
              onPress: () => props.onSelectPopover("commands"),
            },
            {
              id: "agents",
              icon: "person.2",
              label: "Mention Agent",
              detail: "@",
              onPress: () => props.onSelectPopover("agents"),
            },
            ...(props.tbenchEnabled
              ? [
                  {
                    id: "tbench",
                    icon: "terminal",
                    label: "Terminal-Bench",
                    detail: "Tasks",
                    onPress: props.onOpenTBench,
                  },
                ]
              : []),
            ...(props.daytoday?.enabled && props.hasOpenSettings
              ? [
                  {
                    id: "daytoday",
                    icon: "slider.horizontal.3",
                    label: "Day-to-Day Profile",
                    detail: `${formatDayToDayProfileLabel(props.daytoday.profile)} · $${props.daytoday.budgetUsd}`,
                    onPress: () => {
                      props.onSelectPopover(null);
                      props.onOpenProfileSettings();
                    },
                  },
                ]
              : []),
            ...(props.hasOpenConnectApps
              ? [
                  {
                    id: "connectors",
                    icon: "square.grid.2x2",
                    label: "Connect an App",
                    detail: undefined,
                    onPress: () => {
                      props.onSelectPopover(null);
                      props.onOpenConnectApps();
                    },
                  },
                ]
              : []),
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
                  gap: SPACING.sm,
                  paddingVertical: SPACING.sm,
                  minHeight: HIT_TARGET,
                }}
              >
                <View layout={{ flexDirection: "row", alignItems: "center", gap: SPACING.sm }}>
                  <Icon name={row.icon} size={15} color={THEME.inkSecondary} />
                  <Text color={THEME.inkPrimary} font={PSIONIC_FONTS.sans.medium} fontSize={15}>
                    {row.label}
                  </Text>
                </View>
                {row.detail ? (
                  <Text color={THEME.inkMuted} font={PSIONIC_FONTS.sans.regular} fontSize={13}>
                    {row.detail}
                  </Text>
                ) : null}
              </Pressable>
            </View>
          ))}
        </View>
      ) : null}

      {activePopover === "harness" ? (
        <ScrollView layout={{ maxHeight: 240 }}>
          <ScrollViewContent>
            {(props.harnesses ?? []).map((h, idx) => {
              const sel = props.activeHarness?.id === h.id;
              const nextModel = h.defaultModel || h.models[0]?.id;
              return (
                <View key={h.id}>
                  {idx > 0 ? (
                    <View layout={{ height: 1 }} style={{ background: THEME.separator }} />
                  ) : null}
                  <Pressable
                    onPress={() => {
                      if (!h.ready) return;
                      props.onApplyQuickConfig(
                        {
                          agentId: h.id,
                          ...(nextModel ? { model: nextModel } : {}),
                        },
                        h.name,
                      );
                    }}
                    layout={{
                      flexDirection: "row",
                      alignItems: "center",
                      justifyContent: "space-between",
                      gap: SPACING.sm,
                      paddingVertical: SPACING.sm,
                      minHeight: HIT_TARGET,
                    }}
                  >
                    <View layout={{ flexDirection: "row", alignItems: "center", gap: SPACING.sm, flex: 1 }}>
                      <View
                        layout={{ width: 6, height: 6 }}
                        style={{
                          background: h.ready ? THEME.ok : THEME.warn,
                          cornerRadius: RADIUS.pill,
                        }}
                      />
                      <View layout={{ flex: 1 }}>
                        <Text
                          color={
                            sel
                              ? THEME.accent
                              : h.ready
                                ? THEME.inkPrimary
                                : THEME.inkMuted
                          }
                          font={sel ? PSIONIC_FONTS.sans.semibold : PSIONIC_FONTS.sans.regular}
                          fontSize={15}
                          numberOfLines={1}
                        >
                          {h.name}
                        </Text>
                        <Text
                          color={THEME.inkMuted}
                          font={PSIONIC_FONTS.sans.regular}
                          fontSize={12}
                          numberOfLines={1}
                        >
                          {h.statusDetail || (h.ready ? "Ready" : "Authentication required")}
                        </Text>
                      </View>
                    </View>
                    {sel ? <Icon name="checkmark" size={15} color={THEME.accent} /> : null}
                  </Pressable>
                </View>
              );
            })}
          </ScrollViewContent>
        </ScrollView>
      ) : null}

      {activePopover === "model" ? (
        <ScrollView layout={{ maxHeight: 260 }}>
          <ScrollViewContent>
            {props.availableModels.map((m, idx) => {
              const sel = props.sessionModel === m;
              const harnessLabel = props.activeHarness?.models.find((hm) => hm.id === m)?.label;
              const displayLabel = harnessLabel || formatModelDisplayName(m);
              return (
                <View key={m}>
                  {idx > 0 ? (
                    <View layout={{ height: 1 }} style={{ background: THEME.separator }} />
                  ) : null}
                  <Pressable
                    onPress={() =>
                      props.onApplyQuickConfig({ model: m }, `Model → ${displayLabel}`)
                    }
                    layout={{
                      flexDirection: "row",
                      alignItems: "center",
                      justifyContent: "space-between",
                      paddingVertical: SPACING.sm,
                      minHeight: HIT_TARGET,
                    }}
                  >
                    <Text
                      color={sel ? THEME.accent : THEME.inkPrimary}
                      font={sel ? PSIONIC_FONTS.sans.semibold : PSIONIC_FONTS.sans.regular}
                      fontSize={15}
                    >
                      {displayLabel}
                    </Text>
                    {sel ? <Icon name="checkmark" size={15} color={THEME.accent} /> : null}
                  </Pressable>
                </View>
              );
            })}
          </ScrollViewContent>
        </ScrollView>
      ) : null}

      {activePopover === "permission" ? (
        <View>
          {PERMISSION_MODE_OPTIONS.map((opt, idx) => {
            const sel = props.currentPermMode === opt.id;
            return (
              <View key={opt.id}>
                {idx > 0 ? (
                  <View layout={{ height: 1 }} style={{ background: THEME.separator }} />
                ) : null}
                <Pressable
                  onPress={() =>
                    props.onApplyQuickConfig(
                      { permissionMode: opt.id },
                      `Permissions → ${opt.label}`,
                    )
                  }
                  layout={{
                    flexDirection: "row",
                    alignItems: "center",
                    justifyContent: "space-between",
                    paddingVertical: SPACING.sm,
                    minHeight: HIT_TARGET,
                  }}
                >
                  <Text
                    color={sel ? THEME.accent : THEME.inkPrimary}
                    font={sel ? PSIONIC_FONTS.sans.semibold : PSIONIC_FONTS.sans.regular}
                    fontSize={15}
                  >
                    {opt.label}
                  </Text>
                  {sel ? <Icon name="checkmark" size={15} color={THEME.accent} /> : null}
                </Pressable>
              </View>
            );
          })}
        </View>
      ) : null}

      {activePopover === "effort" ? (
        <View>
          {REASONING_EFFORT_OPTIONS.map((opt, idx) => {
            const sel = props.currentEffort === opt.id;
            return (
              <View key={opt.id}>
                {idx > 0 ? (
                  <View layout={{ height: 1 }} style={{ background: THEME.separator }} />
                ) : null}
                <Pressable
                  onPress={() =>
                    props.onApplyQuickConfig(
                      { reasoningEffort: opt.id },
                      `Effort → ${opt.label}`,
                    )
                  }
                  layout={{
                    flexDirection: "row",
                    alignItems: "center",
                    justifyContent: "space-between",
                    paddingVertical: SPACING.sm,
                    minHeight: HIT_TARGET,
                  }}
                >
                  <Text
                    color={sel ? THEME.accent : THEME.inkPrimary}
                    font={sel ? PSIONIC_FONTS.sans.semibold : PSIONIC_FONTS.sans.regular}
                    fontSize={15}
                  >
                    {opt.label}
                  </Text>
                  {sel ? <Icon name="checkmark" size={15} color={THEME.accent} /> : null}
                </Pressable>
              </View>
            );
          })}
        </View>
      ) : null}

      {activePopover === "commands" ? (
        <ScrollView layout={{ maxHeight: 220 }}>
          <ScrollViewContent>
            {[
              ...(props.tbenchEnabled
                ? [
                    {
                      id: "tbench_shortcut",
                      label: "/tbench",
                      description: "Open Terminal-Bench workbench",
                      action: "open_tbench",
                      insertsWithSpace: false,
                    },
                  ]
                : []),
              {
                id: "compact",
                label: "/compact",
                description: "Compact conversation history",
                action: "compact",
                insertsWithSpace: false,
              },
              ...props.commands.filter(
                (c) => c.id !== "exit" && c.id !== "compact" && c.id !== "tbench",
              ),
            ].map((cmd, idx) => (
              <View key={cmd.id}>
                {idx > 0 ? (
                  <View layout={{ height: 1 }} style={{ background: THEME.separator }} />
                ) : null}
                <Pressable
                  onPress={() => props.onSlashCommand(cmd.label, cmd.action, cmd.insertsWithSpace)}
                  layout={{
                    flexDirection: "row",
                    alignItems: "center",
                    justifyContent: "space-between",
                    gap: SPACING.sm,
                    paddingVertical: SPACING.sm,
                  }}
                >
                  <Text
                    color={THEME.accent}
                    font={PSIONIC_FONTS.mono.medium}
                    fontSize={13}
                    numberOfLines={1}
                    iosRenderer="core-text"
                  >
                    {cmd.label}
                  </Text>
                  <Text
                    color={THEME.inkMuted}
                    font={PSIONIC_FONTS.sans.regular}
                    fontSize={13}
                    numberOfLines={1}
                    iosRenderer="core-text"
                    layout={{ flex: 1 }}
                  >
                    {cmd.description}
                  </Text>
                </Pressable>
              </View>
            ))}
          </ScrollViewContent>
        </ScrollView>
      ) : null}

      {activePopover === "agents" ? (
        <ScrollView layout={{ maxHeight: 210 }}>
          <ScrollViewContent>
            {props.agentPersonas.map((persona, idx) => (
              <View key={persona.id}>
                {idx > 0 ? (
                  <View layout={{ height: 1 }} style={{ background: THEME.separator }} />
                ) : null}
                <Pressable
                  onPress={() => {
                    props.onSelectPopover(null);
                    triggerHaptic("light");
                    props.onMentionPersona(`${buildAgentMentionPrompt(persona)} `);
                  }}
                  layout={{
                    flexDirection: "row",
                    alignItems: "center",
                    gap: SPACING.sm,
                    paddingVertical: SPACING.sm,
                  }}
                >
                  <Icon name={persona.icon} size={15} color={persona.accentColor} />
                  <View layout={{ flex: 1 }}>
                    <Text
                      color={THEME.inkPrimary}
                      font={PSIONIC_FONTS.sans.medium}
                      fontSize={14}
                      numberOfLines={1}
                      iosRenderer="core-text"
                    >
                      {`@${persona.name}`}
                    </Text>
                    <Text
                      color={THEME.inkMuted}
                      font={PSIONIC_FONTS.sans.regular}
                      fontSize={12}
                      numberOfLines={1}
                      iosRenderer="core-text"
                    >
                      {persona.role}
                    </Text>
                  </View>
                </Pressable>
              </View>
            ))}
          </ScrollViewContent>
        </ScrollView>
      ) : null}

      {activePopover === "tbench" ? (
        <View layout={{ gap: SPACING.sm }}>
          <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: SPACING.xs }}>
            <Button
              label="List in Chat"
              variant="secondary"
              size="sm"
              onPress={() => {
                props.onSelectPopover(null);
                props.onSendText("/tbench");
              }}
            />
            <Button
              label="Prewarm 6"
              variant="secondary"
              size="sm"
              onPress={props.onStartTBenchPrewarm}
            />
            <Button
              label="Verify"
              variant="secondary"
              size="sm"
              onPress={() => {
                props.onSelectPopover(null);
                props.onSendText("/tbench verify");
              }}
            />
          </View>

          {props.tbenchLoading ? (
            <Text color={THEME.inkMuted} font={PSIONIC_FONTS.sans.regular} fontSize={13}>
              Loading tasks…
            </Text>
          ) : props.tbenchCatalog && props.tbenchCatalog.tasks.length > 0 ? (
            <ScrollView layout={{ maxHeight: 220 }}>
              <ScrollViewContent>
                {props.tbenchCatalog.tasks.map((task, idx) => (
                  <View key={task.slug}>
                    {idx > 0 ? (
                      <View layout={{ height: 1 }} style={{ background: THEME.separator }} />
                    ) : null}
                    <Pressable
                      onPress={() => {
                        props.onSelectPopover(null);
                        triggerHaptic("light");
                        props.onSendText(`/tbench ${task.slug}`);
                      }}
                      layout={{ paddingVertical: SPACING.sm, gap: 2 }}
                    >
                      <View
                        layout={{
                          flexDirection: "row",
                          justifyContent: "space-between",
                          gap: SPACING.xs,
                        }}
                      >
                        <Text
                          color={THEME.inkPrimary}
                          font={PSIONIC_FONTS.mono.medium}
                          fontSize={13}
                          numberOfLines={1}
                          iosRenderer="core-text"
                          layout={{ flex: 1 }}
                        >
                          {task.slug}
                        </Text>
                        <Text
                          color={task.warmStatus === "warm" ? THEME.ok : THEME.inkMuted}
                          font={PSIONIC_FONTS.mono.regular}
                          fontSize={11}
                        >
                          {task.estimatedMinutes}
                        </Text>
                      </View>
                      <Text
                        color={THEME.inkSecondary}
                        font={PSIONIC_FONTS.sans.regular}
                        fontSize={12}
                        numberOfLines={1}
                        iosRenderer="core-text"
                      >
                        {task.headline}
                      </Text>
                    </Pressable>
                  </View>
                ))}
              </ScrollViewContent>
            </ScrollView>
          ) : (
            <Text color={THEME.inkSecondary} font={PSIONIC_FONTS.sans.regular} fontSize={13}>
              Tap "List in Chat" to load tasks via /tbench.
            </Text>
          )}
        </View>
      ) : null}
    </View>
  );
}
