import { Text, View } from "nitro-ui-renderer";
import type { AntigravitySessionSummary } from "../../host/antigravityClient.ts";
import { formatShortCwd, formatShortModel } from "../../host/shared.ts";
import { DiffStatBadge } from "../../ui/Badge.tsx";
import { PSIONIC_FONTS } from "../../ui/fonts.ts";
import { Pressable } from "../../ui/Pressable.tsx";
import { RADIUS, SCREEN_MARGIN, SPACING } from "../../ui/spacing.ts";
import { THEME } from "../../ui/theme.ts";

function formatRelativeTime(iso: string): string {
  const ts = Date.parse(iso);
  if (!Number.isFinite(ts)) return "";
  const diffSec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
  if (diffSec < 60) return "just now";
  if (diffSec < 3600) return `${Math.floor(diffSec / 60)}m`;
  if (diffSec < 86_400) return `${Math.floor(diffSec / 3600)}h`;
  return `${Math.floor(diffSec / 86_400)}d`;
}

export function AntigravitySessionRow(props: {
  readonly session: AntigravitySessionSummary;
  readonly onPress: (session: AntigravitySessionSummary) => void;
}) {
  const { session } = props;
  const needsAction =
    session.pendingApprovalCount > 0 ||
    session.status === "waiting_approval" ||
    session.status === "waiting_input";
  const isRunning = session.status === "running";

  return (
    <View>
      <Pressable
        onPress={() => props.onPress(session)}
        layout={{
          paddingHorizontal: SCREEN_MARGIN.feed,
          paddingVertical: SPACING.sm,
          gap: SPACING.xxs,
        }}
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
            {needsAction || isRunning ? (
              <View
                layout={{ width: 6, height: 6 }}
                style={{
                  background: needsAction ? THEME.warn : THEME.accent,
                  cornerRadius: RADIUS.pill,
                }}
              />
            ) : null}
            <Text
              color={THEME.inkPrimary}
              font={PSIONIC_FONTS.sans.medium}
              fontSize={16}
              numberOfLines={1}
              iosRenderer="core-text"
              layout={{ flex: 1 }}
            >
              {session.title}
            </Text>
          </View>
          <Text
            color={THEME.inkMuted}
            font={PSIONIC_FONTS.sans.regular}
            fontSize={13}
            numberOfLines={1}
            iosRenderer="core-text"
          >
            {formatRelativeTime(session.updatedAt)}
          </Text>
        </View>

        <View
          layout={{
            flexDirection: "row",
            alignItems: "center",
            justifyContent: "space-between",
            gap: SPACING.sm,
          }}
        >
          <Text
            color={THEME.inkSecondary}
            font={PSIONIC_FONTS.sans.regular}
            fontSize={14}
            numberOfLines={1}
            iosRenderer="core-text"
            layout={{ flex: 1 }}
          >
            {`${formatShortCwd(session.cwd)} · ${formatShortModel(session.model)}`}
          </Text>
          {session.totalAdditions !== undefined && session.totalDeletions !== undefined ? (
            <DiffStatBadge
              additions={session.totalAdditions}
              deletions={session.totalDeletions}
            />
          ) : null}
        </View>
      </Pressable>
      <View
        layout={{ height: 1, marginLeft: SCREEN_MARGIN.feed }}
        style={{ background: THEME.separator }}
      />
    </View>
  );
}
