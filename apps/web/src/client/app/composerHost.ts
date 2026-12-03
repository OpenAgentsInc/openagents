import type { OAComposer } from "@openagentsinc/ui/composer/prosemirror"

export type DesktopComposerComponent = typeof OAComposer

let registeredDesktopComposer: DesktopComposerComponent | null = null

/**
 * Registers the full ProseMirror-backed Claude-Desktop-style `OAComposer` for
 * Desktop and Web App hosts (`entry.app.ts`), while keeping `entry.mobile.ts`
 * (iOS/Android WKWebView) strictly zero-ProseMirror.
 */
export const registerDesktopComposer = (component: DesktopComposerComponent | null): void => {
  registeredDesktopComposer = component
}

export const getDesktopComposer = (): DesktopComposerComponent | null => registeredDesktopComposer
