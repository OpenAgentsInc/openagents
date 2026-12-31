import { SwipeActionsRow } from "app-oauikit";
import { Text, View } from "nitro-ui-renderer";
import type { RemoteSessionSummary } from "../../host/hostClient.ts";
import { buildHomeSessionSwipeActions } from "../../host/sessionTriage.ts";
import { formatShortCwd } from "../../host/shared.ts";
import { formatRelativeTime } from "../../host/transcriptParser.ts";
import { Button } from "../../ui/Button.tsx";
import { PSIONIC_FONTS } from "../../ui/fonts.ts";
import { Icon } from "../../ui/Icon.tsx";
import { Pressable } from "../../ui/Pressable.tsx";
import { RADIUS, SCREEN_MARGIN, SPACING } from "../../ui/spacing.ts";
import { THEME } from "../../ui/theme.ts";

export interface HomeLocalSessionsSectionProps {
  readonly sessions: ReadonlyArray<RemoteSessionSummary>;
  readonly pinnedIds: ReadonlySet<string>;
  readonly hasCloudAgentsVisible: boolean;
  readonly searchQuery: string;
  readonly onOpenSession: (session: RemoteSessionSummary) => void;
  readonly onSwipeAction: (session: RemoteSessionSummary, actionId: string) => void;
  readonly onNewChat: () => void;
}

export function HomeLocalSessionsSection(props: HomeLocalSessionsSectionProps) {
  if (props.sessions.length === 0) {
    if (props.hasCloudAgentsVisible) return null;
    const trimmed = props.searchQuery.trim();
    return (
      <View
        layout={{
          paddingHorizontal: SCREEN_MARGIN.entry,
          paddingTop: SPACING.xxl,
          alignItems: "center",
          gap: SPACING.md,
        }}
      >
        <Text
          color={THEME.inkSecondary}
          font={PSIONIC_FONTS.sans.regular}
          fontSize={15}
          textAlign="center"
        >
          {trimmed.length > 0 ? `No chats match "${trimmed}".` : "No chats yet."}
        </Text>
        {trimmed.length === 0 ? (
          <Button label="Start a chat" variant="primary" size="md" onPress={props.onNewChat} />
        ) : null}
      </View>
    );
  }

  return (
    <View>
      {props.hasCloudAgentsVisible ? (
        <Text
          color={THEME.inkMuted}
          font={PSIONIC_FONTS.sans.medium}
          fontSize={12}
          layout={{
            paddingHorizontal: SCREEN_MARGIN.feed,
            paddingTop: SPACING.lg,
            paddingBottom: SPACING.xs,
          }}
        >
          LOCAL
        </Text>
      ) : null}
      <View layout={{ height: 1 }} style={{ background: THEME.separator }} />
      {props.sessions.map((s) => {
        const isRunning = s.status === "running";
        const isPinned = props.pinnedIds.has(s.id);
        const ago = formatRelativeTime(s.updatedAt);
        const swipeConfig = buildHomeSessionSwipeActions(isPinned);
        const subtitle = formatShortCwd(s.cwd) || "~";

        return (
          <View key={s.id}>
            <SwipeActionsRow
              leadingActions={swipeConfig.leadingActions}
              actions={swipeConfig.actions}
              resetKey={`${s.id}_${isPinned ? "1" : "0"}`}
              onAction={(actionId) => props.onSwipeAction(s, actionId)}
            >
              <Pressable
                onPress={() => props.onOpenSession(s)}
                layout={{
                  paddingHorizontal: SCREEN_MARGIN.feed,
                  paddingVertical: SPACING.sm,
                  gap: SPACING.xxs,
                }}
                style={{ background: THEME.bg }}
              >
                {/* Line 1: Title + quiet relative time */}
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
                    {isRunning ? (
                      <View
                        layout={{ width: 6, height: 6 }}
                        style={{ background: THEME.accent, cornerRadius: RADIUS.pill }}
                      />
                    ) : isPinned ? (
                      <Icon name="pin.fill" size={11} color={THEME.inkMuted} />
                    ) : null}
                    <Text
                      color={THEME.inkPrimary}
                      font={PSIONIC_FONTS.sans.medium}
                      fontSize={16}
                      numberOfLines={1}
                      iosRenderer="core-text"
                      layout={{ flex: 1 }}
                    >
                      {s.title || "New chat"}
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

                {/* Line 2: Quiet workspace preview */}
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
            </SwipeActionsRow>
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
