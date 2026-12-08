import { control, defineStories } from "../library/story.ts"
import { EncryptionTierBadge, EncryptionTierConsentModal } from "./EncryptionTierBadge.ts"

export default defineStories({
  group: "Patterns",
  title: "EncryptionTierBadge",
  covers: ["EncryptionTierConsentModal"],
  spec: "docs/encryption/RFC-001-openagents-encryption-and-pqc.md",
  status: "draft",
  tokens: ["--oa-surface-1", "--oa-hairline", "--oa-ink"],
  args: {
    tier: control.select(["e2ee_pq", "pro_cloud_cmek", "pro_tee"], "e2ee_pq"),
    compact: control.boolean(false),
    cmekEnabled: control.boolean(false)
  },
  render: (h, args) =>
    EncryptionTierBadge(h, {
      tier: args.tier,
      compact: args.compact,
      cmekEnabled: args.cmekEnabled
    }),
  stories: {
    Default: {},
    Tiers: { matrix: { tier: "*", compact: "*" } },
    CloudCmekByok: {
      args: { tier: "pro_cloud_cmek", cmekEnabled: true }
    },
    ConsentDisclosure: {
      render: (h, _args, ctx) =>
        EncryptionTierConsentModal(h, {
          open: true,
          fromTier: "e2ee_pq",
          toTier: "pro_cloud_cmek",
          targetSurface: "Cloud Sandbox",
          cmekEnabled: true,
          onCancel: ctx.action("cancel"),
          onConfirm: ctx.action("confirm")
        })
    }
  }
})
