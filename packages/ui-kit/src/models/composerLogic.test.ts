import { describe, expect, it } from "vitest";
import { canSubmitComposer, resolveComposerEnterAction } from "./composerLogic.ts";

describe("composerLogic", () => {
  it("resolves Enter while streaming to queue when text/attachments exist and steer-first-queued when empty", () => {
    expect(
      resolveComposerEnterAction({
        streaming: true,
        value: "follow up",
        attachmentCount: 0,
        queuedCount: 1,
        canSteerQueued: true,
      }),
    ).toBe("queue");

    expect(
      resolveComposerEnterAction({
        streaming: true,
        value: "   ",
        attachmentCount: 0,
        queuedCount: 1,
        canSteerQueued: true,
      }),
    ).toBe("steer-first-queued");

    expect(
      resolveComposerEnterAction({
        streaming: true,
        value: "",
        attachmentCount: 1,
        queuedCount: 1,
        canSteerQueued: true,
      }),
    ).toBe("queue");

    expect(
      resolveComposerEnterAction({
        streaming: true,
        value: "",
        attachmentCount: 0,
        queuedCount: 0,
        canSteerQueued: true,
      }),
    ).toBe("none");

    expect(
      resolveComposerEnterAction({
        streaming: true,
        value: "",
        attachmentCount: 0,
        queuedCount: 1,
        canSteerQueued: false,
      }),
    ).toBe("none");
  });

  it("resolves Enter while idle to submit draft or steer-first-queued when empty with queued items", () => {
    expect(
      resolveComposerEnterAction({
        streaming: false,
        value: "hello",
        attachmentCount: 0,
        queuedCount: 1,
        canSteerQueued: true,
      }),
    ).toBe("submit");

    expect(
      resolveComposerEnterAction({
        streaming: false,
        value: "",
        attachmentCount: 0,
        queuedCount: 2,
        canSteerQueued: true,
      }),
    ).toBe("steer-first-queued");

    expect(
      resolveComposerEnterAction({
        streaming: false,
        value: "",
        attachmentCount: 0,
        queuedCount: 2,
        canSteerQueued: true,
        disabled: true,
      }),
    ).toBe("none");
  });

  it("computes canSubmitComposer cleanly", () => {
    expect(canSubmitComposer("hi", 0)).toBe(true);
    expect(canSubmitComposer("  ", 1)).toBe(true);
    expect(canSubmitComposer("  ", 0)).toBe(false);
    expect(canSubmitComposer("hi", 0, true)).toBe(false);
  });
});
