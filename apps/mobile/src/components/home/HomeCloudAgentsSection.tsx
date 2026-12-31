import type { CloudAgentSummary } from "@openagentsinc/app-contracts";
import { Text, View } from "nitro-ui-renderer";
import {
  formatCloudAgentSubtitle,
  getCloudAgentStatusTone,
  type CloudAgentStatusTone,
} from "../../host/homeScreenModel.ts";
import { formatRelativeTime } from "../../host/transcriptParser.ts";
import { PSIONIC_FONTS } from "../../ui/fonts.ts";
import { triggerHaptic } from "../../ui/haptics.ts";
import { Pressable } from "../../ui/Pressable.tsx";
import { RADIUS, SCREEN_MARGIN, SPACING } from "../../ui/spacing.ts";
import { THEME } from "../../ui/theme.ts";

export interface HomeCloudAgentsSectionProps {
  readonly agents: ReadonlyArray<CloudAgentSummary>;
  readonly totalCloudAgentCount: number;
  readonly hasHost: boolean;
  readonly showSectionLabel: boolean;
  readonly searchQuery: string;
  readonly onOpenCloudAgent: (agentId: string, name?: string) => void;
}

const TONE_COLOR: Readonly<Record<CloudAgentStatusTone, string>> = {
  accent: THEME.accent,
  danger: THEME.danger,
  ok: THEME.ok,
  muted: THEME.inkMuted,
};

export function HomeCloudAgentsSection(props: HomeCloudAgentsSectionProps) {
  if (props.agents.length === 0) {
    if (!props.hasHost && props.totalCloudAgentCount > 0 && props.searchQuery.trim().length > 0) {
      return (
        <View
          layout={{
            paddingHorizontal: SCREEN_MARGIN.entry,
            paddingTop: SPACING.xxl,
            alignItems: "center",
          }}
        >
          <Text
            color={THEME.inkSecondary}
            font={PSIONIC_FONTS.sans.regular}
            fontSize={15}
            textAlign="center"
          >
            {`No chats match "${props.searchQuery.trim()}".`}
          </Text>
        </View>
      );
    }
    return null;
  }

  return (
    <View>
      {props.showSectionLabel ? (
        <Text
          color={THEME.inkMuted}
          font={PSIONIC_FONTS.sans.medium}
          fontSize={12}
          layout={{
            paddingHorizontal: SCREEN_MARGIN.feed,
            paddingTop: SPACING.xs,
            paddingBottom: SPACING.xs,
          }}
        >
          CLOUD AGENTS
        </Text>
      ) : null}
      <View layout={{ height: 1 }} style={{ background: THEME.separator }} />
      {props.agents.map((agent) => {
        const ago = formatRelativeTime(agent.updatedAt);
        const subtitle = formatCloudAgentSubtitle(agent);
        const dotColor = TONE_COLOR[getCloudAgentStatusTone(agent.status)];
        return (
          <View key={agent.id}>
            <Pressable
              onPress={() => {
                triggerHaptic("light");
                props.onOpenCloudAgent(agent.id, agent.name);
              }}
              layout={{
                paddingHorizontal: SCREEN_MARGIN.feed,
                paddingVertical: SPACING.sm,
                gap: SPACING.xxs,
              }}
              style={{ background: THEME.bg }}
            >
              <View
                layout={{
                  flexDirection: "row",
                  alignItems: "center",
                  justifyContent: "space-between",
                  gap: SPACING.sm,
                }}
              >
                <View
                  layout={{
                    flexDirection: "row",
                    alignItems: "center",
                    gap: SPACING.xs,
                    flex: 1,
                  }}
                >
                  <View
                    layout={{ width: 6, height: 6 }}
                    style={{
                      background: dotColor,
                      cornerRadius: RADIUS.pill,
                    }}
                  />
                  <Text
                    color={THEME.inkPrimary}
                    font={PSIONIC_FONTS.sans.medium}
                    fontSize={16}
                    numberOfLines={1}
                    iosRenderer="core-text"
                    layout={{ flex: 1 }}
                  >
                    {agent.name}
                  </Text>
                </View>
                {ago ? (
                  <Text
                    color={THEME.inkMuted}
                    font={PSIONIC_FONTS.sans.regular}
                    fontSize={13}
                    numberOfLines={1}
                    iosRenderer="core-text"
                  >
                    {ago}
                  </Text>
                ) : null}
              </View>
              <Text
                color={THEME.inkSecondary}
                font={PSIONIC_FONTS.sans.regular}
                fontSize={14}
                numberOfLines={1}
                iosRenderer="core-text"
              >
                {subtitle}
              </Text>
            </Pressable>
            <View
              layout={{ height: 1, marginLeft: SCREEN_MARGIN.feed }}
              style={{ background: THEME.separator }}
            />
          </View>
        );
      })}
    </View>
  );
}
