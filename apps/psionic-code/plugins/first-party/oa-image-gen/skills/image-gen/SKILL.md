---
name: image-gen
description: Generate or edit PNG, JPEG, and WebP images with generate_image (aspect_ratio 16:9/1:1, 512/1K/2K/4K resolution tiers, reference_images, and USD credit accounting).
---

# Workspace Image Generation (`generate_image`)

Use `psionic/oa-image-gen` when generating illustrations, icons, mockups, diagrams, or reference-image edits:

1. **Last-Hop Zero-Secret Execution**: Routes `generate_image` requests over an opaque `http:handle:*` through `/mcp/up/psionic/oa-image-gen` with `⟦secret:...⟧` header substitution (`0` API keys or raw host paths inside `modWorker`).
2. **Resolution & Aspect Controls**: Supports `aspect_ratio` (`1:1`, `3:4`, `4:3`, `9:16`, `16:9`), `size` (`512`, `1K`, `2K`, `4K`), `count` (`1..4`), up to `4` `reference_images`, PNG/JPEG dimension verification, and USD credit cost reporting.
