import type { CloudAgentDiffResponse } from "@openagentsinc/app-contracts";
import { Text, View } from "nitro-ui-renderer";
import { formatCloudAgentDiffPreview } from "../../host/cloudAgentThreadModel.ts";
import { PSIONIC_FONTS } from "../../ui/fonts.ts";
import { RADIUS, SPACING } from "../../ui/spacing.ts";
import { THEME } from "../../ui/theme.ts";

export interface CloudAgentDiffCardProps {
  readonly diffData: CloudAgentDiffResponse | null;
}

export function CloudAgentDiffCard(props: CloudAgentDiffCardProps) {
  return (
    <View
      layout={{ padding: SPACING.md, gap: SPACING.xs }}
      style={{ background: THEME.surface1, cornerRadius: RADIUS.container }}
    >
      <Text color={THEME.inkPrimary} font={PSIONIC_FONTS.sans.semibold} fontSize={14}>
        Sandbox Changes
      </Text>
      <Text color={THEME.inkSecondary} font={PSIONIC_FONTS.mono.regular} fontSize={12}>
        {formatCloudAgentDiffPreview(props.diffData)}
      </Text>
    </View>
  );
}
