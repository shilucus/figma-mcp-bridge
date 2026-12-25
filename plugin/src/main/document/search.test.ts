import { afterEach, describe, expect, test } from "bun:test";
import { getAnnotations, searchNodes } from "./search";

afterEach(() => {
  Reflect.deleteProperty(globalThis, "figma");
});

const buildLargePage = (count: number) => {
  const children = Array.from({ length: count }, (_, i) => ({
    id: `1:${i + 1}`,
    name: `Item ${i + 1}`,
    type: "RECTANGLE",
    visible: true,
  }));
  return {
    id: "0:1",
    name: "Page 1",
    type: "PAGE",
    parent: null,
    children,
    loadAsync: async () => {},
  };
};

describe("searchNodes and getAnnotations", () => {
  test("wraps Figma lookup errors via findNodeByIdAsync", async () => {
    Object.assign(globalThis, {
      figma: {
        currentPage: { id: "0:1", name: "Page 1", type: "PAGE", children: [] },
        getNodeByIdAsync: async () => {
          throw new Error("dynamic-page boom");
        },
      },
    });

    await expect(searchNodes({ nodeIds: ["99:1"], params: { query: "x" } })).rejects.toThrow(
      'Node "99:1" could not be loaded (Figma lookup failed: dynamic-page boom)'
    );
    await expect(getAnnotations({ nodeIds: ["99:2"], params: {} })).rejects.toThrow(
      'Node "99:2" could not be loaded (Figma lookup failed: dynamic-page boom)'
    );
  });

  test("caps visited nodes at 20,000 and marks truncated", async () => {
    const page = buildLargePage(20_005);
    Object.assign(globalThis, {
      figma: {
        currentPage: page,
        getNodeByIdAsync: async () => page,
      },
    });

    const searchResult = await searchNodes({
      nodeIds: [],
      params: { query: "Item 20004" },
    });
    expect(searchResult.truncated).toBe(true);
    expect(searchResult.count).toBe(0);

    const annotationsResult = await getAnnotations({ nodeIds: [], params: {} });
    expect(annotationsResult.truncated).toBe(true);
    expect(annotationsResult.count).toBe(0);
  });
});
