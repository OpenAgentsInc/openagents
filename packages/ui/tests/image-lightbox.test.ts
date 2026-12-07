// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from "vitest"
import { createDocEditor, openImageLightbox } from "../src/docs/index.ts"

describe("ImageViewer lightbox & DocEditor image zoom/pan", () => {
  afterEach(() => {
    document.body.innerHTML = ""
    document.body.style.overflow = ""
  })

  it("opens full-screen viewer with zoom, pan, gallery navigation, and Escape close", () => {
    const handle = openImageLightbox({
      items: [
        { src: "data:image/png;base64,AA==", alt: "First", caption: "First shot" },
        { src: "data:image/png;base64,BB==", alt: "Second", caption: "Second shot" }
      ],
      initialIndex: 0
    })

    const viewer = document.querySelector<HTMLElement>('[data-testid="image-viewer"]')
    expect(viewer).not.toBeNull()
    expect(document.body.style.overflow).toBe("hidden")
    expect(viewer?.querySelector('[data-testid="image-viewer-count"]')?.textContent).toBe("1 / 2")
    expect(viewer?.querySelector('[data-testid="image-viewer-caption"]')?.textContent).toBe("First shot")
    expect(viewer?.querySelector('[data-testid="image-viewer-scale"]')?.textContent).toBe("100%")

    // Zoom in via button
    viewer?.querySelector<HTMLButtonElement>('[data-testid="image-viewer-zoom-in"]')?.click()
    expect(handle.getState().scale).toBeGreaterThan(1.3)
    expect(viewer?.dataset["zoomed"]).toBe("true")

    // Pan by dragging when zoomed
    const stage = viewer!.querySelector<HTMLElement>('[data-testid="image-viewer-stage"]')!
    const img = viewer!.querySelector<HTMLImageElement>('[data-testid="image-viewer-img"]')!
    img.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, button: 0, pointerId: 1, clientX: 200, clientY: 200 }))
    stage.dispatchEvent(new PointerEvent("pointermove", { bubbles: true, pointerId: 1, clientX: 260, clientY: 230 }))
    stage.dispatchEvent(new PointerEvent("pointerup", { bubbles: true, pointerId: 1, clientX: 260, clientY: 230 }))
    expect(handle.getState().x).not.toBe(0)
    expect(handle.getState().y).not.toBe(0)

    // Wheel zoom increases scale further
    const beforeWheel = handle.getState().scale
    stage.dispatchEvent(new WheelEvent("wheel", { bubbles: true, cancelable: true, deltaY: -120, clientX: 250, clientY: 250 }))
    expect(handle.getState().scale).toBeGreaterThan(beforeWheel)

    // Reset zoom with "0" key
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "0" }))
    expect(handle.getState().scale).toBe(1)
    expect(handle.getState().x).toBe(0)
    expect(handle.getState().y).toBe(0)

    // Next image with ArrowRight
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight" }))
    expect(handle.getState().index).toBe(1)
    expect(viewer?.querySelector('[data-testid="image-viewer-count"]')?.textContent).toBe("2 / 2")
    expect(viewer?.querySelector('[data-testid="image-viewer-caption"]')?.textContent).toBe("Second shot")

    // Close with Escape restores body overflow
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }))
    expect(document.querySelector('[data-testid="image-viewer"]')).toBeNull()
    expect(document.body.style.overflow).toBe("")
  })

  it("opens the full-screen viewer with all doc images when clicking an image inside DocEditor (and not on caption)", () => {
    const host = document.createElement("div")
    document.body.append(host)
    const docJson = JSON.stringify({
      type: "doc",
      content: [
        { type: "image", attrs: { imageId: "img_1", alt: "One", caption: "Screen 1" } },
        { type: "image", attrs: { imageId: "img_2", alt: "Two", caption: "Screen 2" } }
      ]
    })
    const editor = createDocEditor(host, {
      docJson,
      version: 0,
      clientId: "c1",
      canWrite: true,
      images: [
        { imageId: "img_1", url: "data:image/png;base64,AA==", mimeType: "image/png" },
        { imageId: "img_2", url: "data:image/png;base64,BB==", mimeType: "image/png" }
      ],
      ariaLabel: "Doc",
      onSendable: () => {},
      onReload: () => {},
      onImageFile: async () => ({ imageId: "img_x" })
    })

    // Clicking caption does NOT open the lightbox
    const captions = host.querySelectorAll<HTMLElement>("figcaption.oa-doc-caption")
    expect(captions.length).toBe(2)
    captions[0]!.click()
    expect(document.querySelector('[data-testid="image-viewer"]')).toBeNull()

    // Clicking the second image opens the viewer at "2 / 2"
    const imgs = host.querySelectorAll<HTMLImageElement>("img.oa-doc-image")
    expect(imgs.length).toBe(2)
    imgs[1]!.click()
    const viewer = document.querySelector<HTMLElement>('[data-testid="image-viewer"]')
    expect(viewer).not.toBeNull()
    expect(viewer?.querySelector('[data-testid="image-viewer-count"]')?.textContent).toBe("2 / 2")
    expect(viewer?.querySelector('[data-testid="image-viewer-caption"]')?.textContent).toBe("Screen 2")

    // Clean up
    viewer?.querySelector<HTMLButtonElement>('[data-testid="image-viewer-close"]')?.click()
    expect(document.querySelector('[data-testid="image-viewer"]')).toBeNull()
    editor.destroy()
  })

  it("sizes zoomed HD images via layout width/height instead of CSS transform scale() to avoid compositor blur", () => {
    const handle = openImageLightbox({
      items: [{ src: "data:image/png;base64,AA==", alt: "Retina shot" }]
    })
    const stage = document.querySelector<HTMLElement>('[data-testid="image-viewer-stage"]')!
    const img = document.querySelector<HTMLImageElement>('[data-testid="image-viewer-img"]')!
    Object.defineProperty(stage, "getBoundingClientRect", {
      value: () => ({ left: 0, top: 0, width: 1200, height: 800, right: 1200, bottom: 800 })
    })
    Object.defineProperty(img, "naturalWidth", { value: 2880, configurable: true })
    Object.defineProperty(img, "naturalHeight", { value: 1800, configurable: true })
    img.dispatchEvent(new Event("load"))

    // Fitted 1x size inside 1152x656 available stage box -> height-constrained: 1050x656
    expect(img.dataset["sized"]).toBe("true")
    expect(img.style.width).toBe("1050px")
    expect(img.style.height).toBe("656px")
    expect(img.style.transform).toBe("")

    // Zoom to 2.5x -> native layout width/height grows, transform has NO scale()
    handle.setScale(2.5)
    expect(img.style.width).toBe("2624px")
    expect(img.style.height).toBe("1640px")
    expect(img.style.transform).not.toContain("scale(")

    handle.close()
  })
})
