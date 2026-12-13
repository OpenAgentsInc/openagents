import { Effect } from "effect"
import { AuthProviderDivider, AuthScreen, AuthShowcasePanel } from "./AuthScreen.ts"
import { Button } from "./Button.ts"
import { Input } from "./Input.ts"
import { control, defineStories } from "./library/story.ts"

const SHOWCASE_NODES = [
  { label: "Local", icon: "laptop" as const },
  { label: "Cloud", icon: "cloud" as const },
  { label: "Proxy", icon: "shield" as const },
  { label: "Agent Q", tone: "ok" as const }
] as const

const SHOWCASE_ROWS = [
  { label: "Psionic Qwen 4 Abliterated", meta: "ready", tone: "ok" as const },
  { label: "Agent Proxy", meta: "active", tone: "ok" as const }
] as const

export default defineStories({
  group: "Patterns",
  title: "AuthScreen",
  covers: ["AuthScreen", "AuthProviderDivider", "AuthShowcasePanel"],
  status: "stable",
  layout: "fill",
  tokens: [
    "--oa-void",
    "--oa-surface-0",
    "--oa-surface-1",
    "--oa-surface-2",
    "--oa-hairline",
    "--oa-hairline-subtle",
    "--oa-hairline-strong",
    "--oa-radius-control",
    "--oa-radius-card",
    "--oa-radius-composer",
    "--oa-radius-full",
    "--oa-ink-primary",
    "--oa-ink-body",
    "--oa-ink-muted",
    "--oa-sem-ok"
  ],
  args: {
    variant: control.select(["split", "card", "simple"], "split"),
    step: control.select(["email", "code"], "email")
  },
  render: (h, args, ctx) =>
    AuthScreen(h, {
      variant: args.variant,
      heading: args.step === "code" ? "Check your inbox" : "Log in to OpenAgents",
      subtitle: args.step === "code" ? "Enter your 6-digit code." : "Continue with email or provider.",
      testId: "auth-screen-demo",
      body:
        args.step === "code"
          ? h.div.class("oa-auth-form").children(
              Input(h, {
                value: "",
                placeholder: "6-digit code",
                type: "text",
                name: "code",
                variant: "outline",
                size: "lg",
                ariaLabel: "6-digit code",
                testId: "auth-code-input"
              }),
              Button(h, {
                color: "primary",
                variant: "solid",
                size: "lg",
                block: true,
                attrs: { "data-testid": "auth-submit" },
                onClick: ctx.action("VerifiedCode"),
                children: "Verify code"
              })
            )
          : h.div.class("oa-auth-form").children(
              h.div.class("oa-auth-field").children(
                h.label.class("oa-auth-label").attrs({ for: "story-auth-email" }).children("Email address"),
                Input(h, {
                  value: "",
                  placeholder: "you@company.com",
                  type: "email",
                  name: "email",
                  variant: "outline",
                  size: "lg",
                  ariaLabel: "Email address",
                  testId: "auth-email-input",
                  attrs: { id: "story-auth-email" }
                })
              ),
              Button(h, {
                color: "primary",
                variant: "solid",
                size: "lg",
                block: true,
                attrs: { "data-testid": "auth-submit" },
                onClick: ctx.action("SubmittedEmail"),
                children: "Log in"
              }),
              AuthProviderDivider(h),
              h.div.class("oa-auth-providers").children(
                Button(h, {
                  color: "secondary",
                  variant: "outline",
                  size: "lg",
                  block: true,
                  attrs: { "data-testid": "auth-google" },
                  onClick: ctx.action("Provider", "Google"),
                  children: "Google"
                }),
                Button(h, {
                  color: "secondary",
                  variant: "outline",
                  size: "lg",
                  block: true,
                  attrs: { "data-testid": "auth-apple" },
                  onClick: ctx.action("Provider", "Apple"),
                  children: "Apple"
                })
              )
            ),
      aside:
        args.variant === "split"
          ? AuthShowcasePanel(h, {
              nodes: SHOWCASE_NODES,
              statusRows: SHOWCASE_ROWS,
              caption: "One workspace across every device."
            })
          : undefined
    }),
  stories: {
    SplitScreen: {
      play: ({ play, Locator }) =>
        play.expect(Locator.testId("auth-screen-demo")).toHaveAttribute("data-variant", "split")
    },
    SimpleCard: {
      args: { variant: "card" },
      play: ({ play, Locator }) =>
        play.expect(Locator.testId("auth-screen-demo")).toHaveAttribute("data-variant", "card")
    },
    SimpleVoid: {
      args: { variant: "simple" },
      play: ({ play, Locator }) =>
        play.expect(Locator.testId("auth-screen-demo")).toHaveAttribute("data-variant", "simple")
    },
    VerifyCode: {
      args: { variant: "card", step: "code" },
      play: ({ play, Locator }) => play.expect(Locator.testId("auth-code-input")).toExist()
    },
    SubmitsEmail: {
      play: ({ play, Locator }) =>
        play.click(Locator.testId("auth-submit")).pipe(
          Effect.andThen(
            play.expect(Locator.testId("library-story")).toHaveAttribute("data-last-action", "SubmittedEmail")
          )
        )
    }
  },
  budget: { words: 45 }
})
