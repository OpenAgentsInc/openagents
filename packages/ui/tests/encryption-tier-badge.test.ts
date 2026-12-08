import { Effect, Schema } from "effect"
import { Html, HtmlServer } from "effect/ui/html"
import { describe, expect, it } from "vitest"
import {
  EncryptionTierBadge,
  EncryptionTierConsentModal,
  getEncryptionTierMeta
} from "@openagentsinc/ui/ai"

const EmptyStruct = Schema.Struct({})

const renderNode = async (
  render: (h: Html.H<string>) => ReturnType<typeof EncryptionTierBadge<string>>
): Promise<string> => {
  const Component = Html.component({
    name: "EncryptionTierBadgeHarness",
    props: EmptyStruct,
    model: EmptyStruct,
    message: Schema.String,
    restore: false
  }).make({
    init: () => ({}),
    update: () => ({}),
    view: (h) => h.div.children(render(h))
  })
  const res = await Effect.runPromise(HtmlServer.renderToHtml(Component, {}))
  return res.html
}

describe("Wave E4: EncryptionTierBadge & EncryptionTierConsentModal", () => {
  it("renders truthful End-to-End Post-Quantum Encrypted badge with zero-server-plaintext tooltip", async () => {
    const html = await renderNode((h) =>
      EncryptionTierBadge(h, { tier: "e2ee_pq", showDetails: true })
    )
    expect(html).toContain("End-to-End Post-Quantum Encrypted")
    expect(html).toContain("data-encryption-tier=\"e2ee_pq\"")
    expect(html).toContain("local FTS5 search")
    expect(html).toContain("opaque wake push")
    expect(html).not.toContain("Cloud-Processed")
  })

  it("renders Cloud-Processed (KMS Encrypted at Rest) badge with optional CMEK BYOK indicator", async () => {
    const plainHtml = await renderNode((h) =>
      EncryptionTierBadge(h, { tier: "pro_cloud_cmek" })
    )
    expect(plainHtml).toContain("Cloud-Processed (KMS Encrypted at Rest)")
    expect(plainHtml).not.toContain("CMEK BYOK")

    const cmekHtml = await renderNode((h) =>
      EncryptionTierBadge(h, {
        tier: "pro_cloud_cmek",
        cmekEnabled: true,
        cmekKeyId: "projects/acme/locations/us/keyRings/oa/cryptoKeys/prod"
      })
    )
    expect(cmekHtml).toContain("Cloud-Processed (KMS Encrypted at Rest)")
    expect(cmekHtml).toContain("CMEK BYOK")
    expect(cmekHtml).toContain("data-cmek-byok=\"true\"")
    expect(
      getEncryptionTierMeta("pro_cloud_cmek", {
        cmekKeyId: "projects/acme/locations/us/keyRings/oa/cryptoKeys/prod"
      }).tooltip
    ).toContain("Enterprise CMEK BYOK active")
  })

  it("renders Confidential Compute (Hardware-Attested) badge with verified enclave indicator", async () => {
    const html = await renderNode((h) =>
      EncryptionTierBadge(h, { tier: "pro_tee", attestationLabel: "Intel TDX Attested" })
    )
    expect(html).toContain("Confidential Compute (Hardware-Attested)")
    expect(html).toContain("Intel TDX Attested")
    expect(html).toContain("data-encryption-tier=\"pro_tee\"")
  })

  it("renders EncryptionTierConsentModal disclosure when open and omits it when closed", async () => {
    const closedHtml = await renderNode((h) =>
      EncryptionTierConsentModal(h, {
        open: false,
        fromTier: "e2ee_pq",
        toTier: "pro_cloud_cmek",
        targetSurface: "Cloud Sandbox",
        onCancel: "cancel",
        onConfirm: "confirm"
      })
    )
    expect(closedHtml).not.toContain("encryption-tier-consent-modal")

    const openHtml = await renderNode((h) =>
      EncryptionTierConsentModal(h, {
        open: true,
        fromTier: "e2ee_pq",
        toTier: "pro_cloud_cmek",
        targetSurface: "Cloud Sandbox",
        cmekEnabled: true,
        onCancel: "cancel",
        onConfirm: "confirm"
      })
    )
    expect(openHtml).toContain("Share this encrypted thread with Cloud Sandbox?")
    expect(openHtml).toContain("End-to-End Post-Quantum Encrypted")
    expect(openHtml).toContain("Cloud-Processed (KMS Encrypted at Rest)")
    expect(openHtml).toContain("Keep End-to-End Encrypted")
    expect(openHtml).toContain("Allow Cloud Sandbox")
    expect(openHtml).toContain("Enterprise CMEK key")
  })
})
