import { afterEach, describe, expect, test } from "bun:test";
import { resetFallbackFileKeyForTests } from "../figma/fileKey";
import { getLayoutTree } from "./layoutTree";

afterEach(() => {
  Reflect.deleteProperty(globalThis, "figma");
  resetFallbackFileKeyForTests();
});

describe("getLayoutTree", () => {
  test("loads a PAGE node before reading its children for the error hint", async () => {
    let loaded = false;
    const page = {
      id: "0:2",
      name: "Other Page",
      type: "PAGE",
      parent: null,
      loadAsync: async () => {
        loaded = true;
      },
      get children() {
        if (!loaded) {
          throw new Error("Cannot read children before loadAsync");
        }
        return [{ id: "2:1", name: "Hero" }];
      },
    };
    Object.assign(globalThis, {
      figma: {
        fileKey: "fk-layout",
        root: { name: "File" },
        currentPage: { id: "0:1", name: "Page 1", type: "PAGE" },
        getNodeByIdAsync: async (id: string) => (id === "0:2" ? page : null),
      },
    });

    await expect(getLayoutTree({ nodeIds: ["0:2"], params: {} })).rejects.toThrow(
      'get_layout_tree requires a SceneNode (e.g. FRAME, SECTION, INSTANCE), got PAGE "Other Page" (0:2). Available top-level children: 2:1 (Hero)'
    );
    expect(loaded).toBe(true);
  });

  test("loads the owning page before traversing a cross-page SceneNode", async () => {
    let loaded = false;
    const child = {
      id: "2:2",
      name: "Label",
      type: "TEXT",
      visible: true,
      width: 40,
      height: 16,
      absoluteTransform: [
        [1, 0, 10],
        [0, 1, 20],
      ],
      absoluteBoundingBox: { x: 10, y: 20, width: 40, height: 16 },
    };
    const frame = {
      id: "2:1",
      name: "Card",
      type: "FRAME",
      visible: true,
      width: 100,
      height: 60,
      absoluteTransform: [
        [1, 0, 0],
        [0, 1, 0],
      ],
      absoluteBoundingBox: { x: 0, y: 0, width: 100, height: 60 },
      get children() {
        if (!loaded) {
          throw new Error("Cannot read children before owning page loadAsync");
        }
        return [child];
      },
    };
    const otherPage = {
      id: "0:2",
      name: "Other Page",
      type: "PAGE",
      parent: null,
      loadAsync: async () => {
        loaded = true;
      },
    };
    Object.assign(frame, { parent: otherPage });
    Object.assign(child, { parent: frame });
    Object.assign(globalThis, {
      figma: {
        fileKey: "fk-layout",
        root: { name: "File" },
        currentPage: { id: "0:1", name: "Page 1", type: "PAGE" },
        getNodeByIdAsync: async (id: string) => (id === "2:1" ? frame : null),
      },
    });

    const result = await getLayoutTree({ nodeIds: ["2:1"], params: {} });
    expect(loaded).toBe(true);
    expect(result.pageId).toBe("0:2");
    expect(result.nodes).toHaveLength(2);
  });
});
