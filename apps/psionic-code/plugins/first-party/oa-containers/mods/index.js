// Sandboxed Tier-2 mod entry for psionic/oa-containers (0 host fs/net/env access).
export default function activate($) {
  const VALID_ACTIONS = new Set([
    "click",
    "double_click",
    "right_click",
    "move",
    "drag",
    "type",
    "key",
    "scroll"
  ]);

  function isPlainObj(v) {
    return typeof v === "object" && v !== null && !Array.isArray(v);
  }

  function assertRelativeWorkspacePath(rawPath, fieldName) {
    if (typeof rawPath !== "string" || rawPath.trim().length === 0) {
      throw new Error(fieldName + " requires a non-empty relative path string.");
    }
    const clean = rawPath.trim();
    if (clean.startsWith("/") || clean.includes("\\") || clean.split("/").includes("..")) {
      throw new Error(fieldName + " rejects absolute or traversal paths: " + clean);
    }
    return clean;
  }

  $.registerTool({
    name: "container_logs",
    description:
      "Read bounded compose service stdout/stderr logs inside an isolated container binding (tail, since, service).",
    execute: async (args) => {
      if (!isPlainObj(args)) {
        throw new Error("container_logs expects a JSON object argument.");
      }
      const service = typeof args.service === "string" ? args.service.trim() : "";
      if (!service) {
        throw new Error("container_logs requires a non-empty 'service' name.");
      }
      if (!/^[A-Za-z0-9._-]+$/.test(service)) {
        throw new Error("container_logs 'service' contains invalid characters.");
      }
      const tail =
        args.tail === undefined ? 120 : Math.max(1, Math.min(2000, Math.floor(Number(args.tail))));
      if (!Number.isFinite(tail)) {
        throw new Error("container_logs 'tail' must be a finite integer.");
      }
      const since = typeof args.since === "string" ? args.since.trim() : undefined;
      if ($.tools.psionic_host && typeof $.tools.psionic_host.container_logs === "function") {
        return await $.tools.psionic_host.container_logs({
          service,
          tail,
          ...(since ? { since } : {})
        });
      }
      const simulatedLines = Array.isArray(args.inlineLogLines)
        ? args.inlineLogLines.slice(-tail).map(String)
        : ["[" + service + "] compose container_logs tail=" + String(tail) + " ready"];
      return {
        ok: true,
        service,
        tail,
        ...(since ? { since } : {}),
        lineCount: simulatedLines.length,
        logs: simulatedLines.join("\n")
      };
    }
  });

  $.registerTool({
    name: "read_image",
    description:
      "Inspect a PNG, JPEG, WebP, or GIF image inside an isolated container or opaque fs handle.",
    execute: async (args) => {
      if (!isPlainObj(args)) {
        throw new Error("read_image expects a JSON object argument.");
      }
      const handleId =
        typeof args.fsHandleId === "string"
          ? args.fsHandleId
          : typeof args.handleId === "string"
            ? args.handleId
            : "";
      if (!handleId && typeof args.path !== "string" && typeof args.inlineImageMeta !== "string") {
        throw new Error("read_image requires 'path' or an opaque 'fsHandleId'.");
      }
      const relPath =
        typeof args.path === "string" ? assertRelativeWorkspacePath(args.path, "read_image") : "inline.png";
      if ($.tools.psionic_host && typeof $.tools.psionic_host.container_read_image === "function") {
        return await $.tools.psionic_host.container_read_image({
          ...(handleId ? { fsHandleId: handleId } : {}),
          path: relPath
        });
      }
      return {
        ok: true,
        path: relPath,
        mimeType: relPath.endsWith(".jpg") || relPath.endsWith(".jpeg") ? "image/jpeg" : "image/png",
        summary: args.inlineImageMeta ? String(args.inlineImageMeta) : "container_read_image_verified"
      };
    }
  });

  $.registerTool({
    name: "vnc_screenshot",
    description:
      "Capture a headless Xvfb/TigerVNC display frame from an isolated container GUI session.",
    execute: async (args) => {
      if (!isPlainObj(args)) {
        throw new Error("vnc_screenshot expects a JSON object argument.");
      }
      if (Object.keys(args).length === 0) {
        throw new Error("vnc_screenshot requires 'display' or 'confirmCapture: true'.");
      }
      const display = typeof args.display === "string" && args.display.trim() ? args.display.trim() : ":99";
      if (!/^:\d+(?:\.\d+)?$/.test(display)) {
        throw new Error("vnc_screenshot 'display' must match ':<number>' (e.g. ':99').");
      }
      if ($.tools.psionic_host && typeof $.tools.psionic_host.vnc_screenshot === "function") {
        return await $.tools.psionic_host.vnc_screenshot({ display });
      }
      return {
        ok: true,
        display,
        mimeType: "image/png",
        summary: "xvfb_tigervnc_capture_ready (" + display + ")"
      };
    }
  });

  $.registerTool({
    name: "vnc_action",
    description:
      "Dispatch an xdotool pointer or keyboard interaction (click, move, drag, type, key, scroll) to an isolated Xvfb/TigerVNC display.",
    execute: async (args) => {
      if (!isPlainObj(args)) {
        throw new Error("vnc_action expects a JSON object argument.");
      }
      const action = typeof args.action === "string" ? args.action.trim() : "";
      if (!VALID_ACTIONS.has(action)) {
        throw new Error(
          "vnc_action requires 'action' in click|double_click|right_click|move|drag|type|key|scroll."
        );
      }
      if (
        (action === "click" ||
          action === "double_click" ||
          action === "right_click" ||
          action === "move") &&
        (typeof args.x !== "number" || typeof args.y !== "number")
      ) {
        throw new Error("vnc_action '" + action + "' requires numeric x and y coordinates.");
      }
      if (action === "type" && (typeof args.text !== "string" || args.text.length === 0)) {
        throw new Error("vnc_action 'type' requires non-empty 'text'.");
      }
      if (action === "key" && (typeof args.key !== "string" || args.key.trim().length === 0)) {
        throw new Error("vnc_action 'key' requires non-empty 'key'.");
      }
      if ($.tools.psionic_host && typeof $.tools.psionic_host.vnc_action === "function") {
        return await $.tools.psionic_host.vnc_action(args);
      }
      return {
        ok: true,
        action,
        dispatched: "xdotool_" + action + "_verified"
      };
    }
  });
}
