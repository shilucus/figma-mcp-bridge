import { afterEach, describe, expect, test } from "bun:test";
import { findNodeByIdAsync, getParentNodeById, getSceneNodeById } from "./lookup";

afterEach(() => {
  Reflect.deleteProperty(globalThis, "figma");
});

describe("findNodeByIdAsync", () => {
  test("returns node when found", async () => {
    const frame = { id: "1:2", type: "FRAME", name: "Card", appendChild: () => {} };
    Object.assign(globalThis, {
      figma: { getNodeByIdAsync: async (id: string) => (id === "1:2" ? frame : null) },
    });
    expect((await findNodeByIdAsync("1:2"))?.id).toBe(frame.id);
    expect((await getSceneNodeById("1:2")).id).toBe(frame.id);
    expect((await getParentNodeById("1:2")).id).toBe(frame.id);
  });

  test("returns null when lookup returns null", async () => {
    Object.assign(globalThis, {
      figma: { getNodeByIdAsync: async () => null },
    });
    expect(await findNodeByIdAsync("99:99")).toBe(null);
    await expect(getSceneNodeById("99:99")).rejects.toThrow("Node not found: 99:99");
  });

  test("wraps rejected lookup errors with an actionable message", async () => {
    Object.assign(globalThis, {
      figma: {
        getNodeByIdAsync: async () => {
          throw new Error("Unable to establish connection to Figma after 10 seconds");
        },
      },
    });
    await expect(findNodeByIdAsync("99999:99999")).rejects.toThrow(
      'Node "99999:99999" could not be loaded (Figma lookup failed: Unable to establish connection to Figma after 10 seconds). Verify the node ID exists in the current file.'
    );
    await expect(getSceneNodeById("99999:99999")).rejects.toThrow(
      'Node "99999:99999" could not be loaded'
    );
  });
});
