import { afterEach, describe, expect, test } from "bun:test";
import { getFonts } from "./inspectFonts";

afterEach(() => {
  Reflect.deleteProperty(globalThis, "figma");
});

describe("getFonts", () => {
  test("wraps Figma lookup errors via findNodeByIdAsync", async () => {
    Object.assign(globalThis, {
      figma: {
        currentPage: { id: "0:1", name: "Page 1", type: "PAGE", children: [] },
        getNodeByIdAsync: async () => {
          throw new Error("dynamic-page boom");
        },
      },
    });

    await expect(getFonts({ nodeIds: ["99:3"], params: {} })).rejects.toThrow(
      'Node "99:3" could not be loaded (Figma lookup failed: dynamic-page boom)'
    );
  });

  test("counts single and mixed fonts and caps visited nodes at 20,000", async () => {
    const textA = {
      id: "1:1",
      name: "A",
      type: "TEXT",
      visible: true,
      characters: "Hi",
      fontName: { family: "Inter", style: "Regular" },
    };
    const textMixed = {
      id: "1:2",
      name: "Mixed",
      type: "TEXT",
      visible: true,
      characters: "Hello",
      fontName: Symbol("mixed"),
      getRangeAllFontNames: () => [
        { family: "Inter", style: "Regular" },
        { family: "Roboto", style: "Bold" },
      ],
    };
    const fillers = Array.from({ length: 20_000 }, (_, i) => ({
      id: `2:${i}`,
      name: `Filler ${i}`,
      type: "RECTANGLE",
      visible: true,
    }));
    const page = {
      id: "0:1",
      name: "Page 1",
      type: "PAGE",
      parent: null,
      children: [textA, textMixed, ...fillers],
      loadAsync: async () => {},
    };
    Object.assign(globalThis, {
      figma: {
        currentPage: page,
        getNodeByIdAsync: async () => page,
      },
    });

    const result = await getFonts({ nodeIds: [], params: {} });
    expect(result.truncated).toBe(true);
    expect(result.count).toBe(2);
    expect(result.fonts).toEqual([
      { family: "Inter", style: "Regular", nodeCount: 2 },
      { family: "Roboto", style: "Bold", nodeCount: 1 },
    ]);
  });
});
