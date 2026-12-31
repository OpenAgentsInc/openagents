import type { DesktopMenuCommand } from "@openagentsinc/app-contracts";
import type { MenuItemConstructorOptions } from "electron";
import { describe, expect, it, vi } from "vitest";
import { buildApplicationMenuTemplate } from "./applicationMenu.ts";

function flattenMenuItems(
  items: readonly MenuItemConstructorOptions[],
): MenuItemConstructorOptions[] {
  const flat: MenuItemConstructorOptions[] = [];
  for (const item of items) {
    flat.push(item);
    if (Array.isArray(item.submenu)) {
      flat.push(...flattenMenuItems(item.submenu));
    }
  }
  return flat;
}

describe("buildApplicationMenuTemplate", () => {
  for (const isMac of [true, false]) {
    it(`never binds native role "close" and routes CmdOrCtrl+W to close-active (isMac=${String(isMac)})`, () => {
      const sent: DesktopMenuCommand[] = [];
      const onNewWindow = vi.fn();
      const template = buildApplicationMenuTemplate({
        isMac,
        appName: "OpenAgents",
        sendMenuCommand: (cmd) => sent.push(cmd),
        onNewWindow,
      });

      const allItems = flattenMenuItems(template);
      const nativeCloseItems = allItems.filter(
        (item) => typeof item.role === "string" && item.role.toLowerCase() === "close",
      );
      expect(nativeCloseItems).toEqual([]);

      const cmdWItems = allItems.filter((item) => item.accelerator === "CmdOrCtrl+W");
      expect(cmdWItems).toHaveLength(1);
      expect(cmdWItems[0]?.label).toBe("Close Pane or Thread");

      cmdWItems[0]?.click?.({} as never, undefined, {} as never);
      expect(sent).toEqual(["close-active"]);
      expect(onNewWindow).not.toHaveBeenCalled();
    });
  }
});
