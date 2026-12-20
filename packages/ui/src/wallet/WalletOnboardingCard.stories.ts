import { Effect } from "effect"
import { control, defineStories } from "../library/story.ts"
import { SAMPLE_RECOVERY_WORDS_12 } from "./contracts.ts"
import { WalletOnboardingCard } from "./WalletOnboardingCard.ts"

export default defineStories({
  group: "Patterns",
  title: "WalletOnboardingCard",
  covers: ["WalletOnboardingCard"],
  status: "stable",
  budget: { words: 45 },
  args: {
    initialMode: control.select(["create", "import"] as const, "create"),
    initialRevealed: control.boolean(false),
    hasExistingWallet: control.boolean(false),
    busy: control.boolean(false)
  },
  render: (h, args, ctx) =>
    WalletOnboardingCard(h, {
      key: `${ctx.key}-wallet-onboarding-card`,
      props: {
        initialMode: args.initialMode,
        initialRevealed: args.initialRevealed,
        initialImportDraft:
          args.initialMode === "import" ? SAMPLE_RECOVERY_WORDS_12.join(" ") : "",
        generatedWords: SAMPLE_RECOVERY_WORDS_12,
        hasExistingWallet: args.hasExistingWallet,
        busy: args.busy
      },
      onEmit: {
        RequestedCreate: ({ words, force }) =>
          ctx.action("Create", `${words.length}:${force ? "force" : "new"}`),
        RequestedImport: ({ force }) =>
          ctx.action("Import", force ? "force" : "new")
      }
    }),
  stories: {
    CreateMasked: {
      args: {
        initialMode: "create",
        initialRevealed: false,
        hasExistingWallet: false,
        busy: false
      },
      play: ({ play, Locator }) =>
        Effect.gen(function* () {
          yield* play.expect(Locator.testId("wallet-onboarding-card")).toExist()
          yield* play
            .expect(Locator.testId("wallet-onboarding-card-phrase-grid"))
            .toHaveAttribute("data-revealed", "false")
          yield* play.click(Locator.testId("wallet-onboarding-card-reveal"))
          yield* play
            .expect(Locator.testId("wallet-onboarding-card-phrase-grid"))
            .toHaveAttribute("data-revealed", "true")
          yield* play.click(Locator.testId("wallet-onboarding-card-backup-switch"))
          yield* play.click(Locator.testId("wallet-onboarding-card-create-submit"))
          yield* play
            .expect(Locator.testId("library-story"))
            .toHaveAttribute("data-last-action", "Create 12:new")
          yield* play.click(Locator.testId("wallet-onboarding-card-mode-import"))
          yield* play
            .expect(Locator.testId("wallet-onboarding-card-import-textarea"))
            .toExist()
        })
    },
    CreateRevealed: {
      args: {
        initialMode: "create",
        initialRevealed: true,
        hasExistingWallet: false,
        busy: false
      }
    },
    ImportPhrase: {
      args: {
        initialMode: "import",
        initialRevealed: false,
        hasExistingWallet: false,
        busy: false
      }
    },
    OverwriteGuard: {
      args: {
        initialMode: "create",
        initialRevealed: false,
        hasExistingWallet: true,
        busy: false
      }
    }
  }
})
