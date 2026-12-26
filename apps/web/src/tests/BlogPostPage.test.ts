// @vitest-environment happy-dom
import { describe, it } from "@effect/vitest"
import { Effect } from "effect"
import { ssr } from "effect/ui/html/testing"
import { TestHost } from "effect/ui/testing"
import { expect } from "vitest"
import { BlogPostPage } from "../client/pages/BlogPostPage.ts"

const renderBlog = (slug: string) =>
  ssr(BlogPostPage, { slug }).pipe(
    Effect.provide(TestHost.layer()),
    Effect.map((rendered) => rendered.html)
  )

describe("BlogPostPage", () => {
  it.effect("renders the blog index listing both posts", () =>
    Effect.gen(function* () {
      const html = yield* renderBlog("")
      expect(html).toContain('data-testid="blog-index"')
      expect(html).toContain('href="/blog/frozen-exact-core-tassadar-zeratul-coalesce-3d"')
      expect(html).toContain('href="/blog/introducing-psionic-qwen-4-abliterated"')
    })
  )

  it.effect("renders the Tassadar / Zeratul / Coalesce 3D post with diagram, tables, and code blocks", () =>
    Effect.gen(function* () {
      const html = yield* renderBlog("frozen-exact-core-tassadar-zeratul-coalesce-3d")
      expect(html).toContain('data-testid="blog-tassadar-coalesce"')
      expect(html).toContain('data-testid="blog-tassadar-coalesce-diagram"')
      expect(html).toContain('data-testid="blog-ch233-table"')
      expect(html).toContain('data-testid="blog-comparison-table"')
      expect(html).toContain('data-testid="blog-playground-parabolic-hull"')
      expect(html).toContain('data-testid="blog-playground-exec-vm"')
      expect(html).toContain('data-testid="blog-playground-coalesce-3d"')
      expect(html).toContain("https://percepta.ai/blog/can-llms-be-computers")
      expect(html).toContain("https://percepta.ai/blog/constructing-llm-computer")
      expect(html).toContain("89,685,660")
      expect(html).toContain("65,536")
      expect(html).toContain("oa.ui.cmd.v1")
      expect(html).toContain("npx psionic-code")
    })
  )

  it.effect("continues rendering the PQ4A release post and handles unknown slugs cleanly", () =>
    Effect.gen(function* () {
      const pq4aHtml = yield* renderBlog("introducing-psionic-qwen-4-abliterated")
      expect(pq4aHtml).toContain('data-testid="blog-psionic-qwen4"')
      const missingHtml = yield* renderBlog("does-not-exist")
      expect(missingHtml).toContain('data-testid="blog-not-found"')
    })
  )
})
