import { Text, View } from "nitro-ui-renderer";
import {
  buildPlanLadderItems,
  formatAccountSubtitle,
  initialsForName,
} from "../../host/accountCreditsModel.ts";
import {
  formatUsdCents,
  type CloudAccountSession,
  type PlanTierMetadata,
} from "../../host/cloudAccount.ts";
import { PillBadge } from "../../ui/Badge.tsx";
import { Button } from "../../ui/Button.tsx";
import { PSIONIC_FONTS } from "../../ui/fonts.ts";
import { GroupedRow, GroupedSection, TogglePill } from "../../ui/Grouped.tsx";
import { THEME } from "../../ui/theme.ts";

export interface SignedInAccountViewProps {
  readonly account: CloudAccountSession;
  readonly planMeta: PlanTierMetadata;
  readonly pairedHostName?: string | null;
  readonly onOpenBilling: () => void;
  readonly onToggleLocalOnly: (next: boolean) => void;
  readonly onLogOut: () => void;
}

export function SignedInAccountView(props: SignedInAccountViewProps) {
  const { account, planMeta } = props;
  const planLadder = buildPlanLadderItems(account.profile.planTier);

  return (
    <>
      {/* Signed-in Profile Card */}
      <View
        layout={{
          flexDirection: "row",
          alignItems: "center",
          gap: 14,
          padding: 16,
          borderWidth: 1,
        }}
        style={{
          background: THEME.surface1,
          borderColor: THEME.border,
          cornerRadius: 20,
        }}
      >
        <View
          layout={{
            width: 48,
            height: 48,
            alignItems: "center",
            justifyContent: "center",
            borderWidth: 1,
          }}
          style={{
            background: THEME.accentBg,
            borderColor: THEME.accentBorder,
            cornerRadius: 999,
          }}
        >
          <Text color={THEME.accent} font={PSIONIC_FONTS.sans.bold} fontSize={17}>
            {initialsForName(account.profile.displayName, account.profile.email)}
          </Text>
        </View>

        <View layout={{ flex: 1, gap: 4 }}>
          <View layout={{ flexDirection: "row", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
            <Text
              color={THEME.inkPrimary}
              font={PSIONIC_FONTS.sans.semibold}
              fontSize={16}
              numberOfLines={1}
            >
              {account.profile.displayName}
            </Text>
            <PillBadge label={planMeta.badgeLabel} tone="accent" />
          </View>
          <Text
            color={THEME.inkSecondary}
            font={PSIONIC_FONTS.sans.regular}
            fontSize={13}
            numberOfLines={1}
          >
            {formatAccountSubtitle(account.profile.email, account.profile.handle)}
          </Text>
        </View>
      </View>

      {/* Live USD Credit Balance Card */}
      <View
        layout={{
          padding: 18,
          gap: 14,
          borderWidth: 1,
        }}
        style={{
          background: THEME.surface1,
          borderColor: THEME.borderStrong,
          cornerRadius: 20,
        }}
      >
        <View
          layout={{
            flexDirection: "row",
            alignItems: "center",
            justifyContent: "space-between",
          }}
        >
          <Text color={THEME.inkSecondary} font={PSIONIC_FONTS.sans.medium} fontSize={13}>
            USD credit balance
          </Text>
          <PillBadge label="USD credits" tone="ok" />
        </View>

        <Text
          color={THEME.inkPrimary}
          font={PSIONIC_FONTS.mono.bold}
          fontSize={34}
          numberOfLines={1}
          iosRenderer="core-text"
        >
          {formatUsdCents(account.credits.balanceUsdCents)}
        </Text>

        <Text
          color={THEME.inkSecondary}
          font={PSIONIC_FONTS.sans.regular}
          fontSize={13}
          lineHeight={18}
        >
          {planMeta.summary}
        </Text>

        {/* Plan tier ladder chips */}
        <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
          {planLadder.map((tier) => (
            <PillBadge
              key={tier.id}
              label={tier.label}
              tone={tier.active ? "accent" : "neutral"}
            />
          ))}
        </View>

        <Button
          label="Add USD credits"
          variant="primary"
          size="md"
          fullWidth={true}
          onPress={props.onOpenBilling}
        />
      </View>

      {/* Execution Mode & Privacy */}
      <GroupedSection
        title="Execution & privacy"
        footer="When local-only mode is enabled, all prompts stay on your paired computer and Cloud handoff stays off."
      >
        <GroupedRow
          title="Local-only mode"
          subtitle="Run exclusively on your paired computer"
          badge={
            <TogglePill
              value={account.localOnlyMode}
              onToggle={props.onToggleLocalOnly}
            />
          }
        />
        {props.pairedHostName ? (
          <GroupedRow
            title="Paired computer"
            value={props.pairedHostName}
          />
        ) : null}
        <GroupedRow
          title="Manage plan & billing"
          subtitle="Top up USD credits or upgrade plan"
          chevron={true}
          onPress={props.onOpenBilling}
        />
        <GroupedRow
          title="Cloud API"
          subtitle="Strict TLS · Zero ad tracking"
          value="openagents.com/api/v1"
          valueMono={true}
        />
      </GroupedSection>

      {/* Log out */}
      <View layout={{ paddingTop: 4 }}>
        <Button
          label="Log out"
          variant="danger"
          size="lg"
          fullWidth={true}
          onPress={props.onLogOut}
        />
      </View>
    </>
  );
}
