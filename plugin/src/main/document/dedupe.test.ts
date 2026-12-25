import { afterEach, describe, expect, test } from "bun:test";
import { resetFallbackFileKeyForTests } from "../figma/fileKey";
import { getDesignContext, getNode } from "./inspect";
import { dedupeDesignContextComponents, type CompactInstanceNode } from "./dedupe";
import { createSerializeContext, type SerializedNode } from "./serializeNode";

type MockNode = {
  id: string;
  name: string;
  type: string;
  visible?: boolean;
  opacity?: number;
  blendMode?: BlendMode;
  constraints?: Constraints;
  parent?: MockNode | null;
  x?: number;
  y?: number;
  width?: number;
  height?: number;
  fills?: readonly Paint[];
  characters?: string;
  fontName?: FontName;
  fontSize?: number;
  fontWeight?: number;
  textDecoration?: TextDecoration;
  lineHeight?: LineHeight;
  letterSpacing?: LetterSpacing;
  textAlignHorizontal?: "LEFT" | "CENTER" | "RIGHT" | "JUSTIFIED";
  textAlignVertical?: "TOP" | "CENTER" | "BOTTOM";
  textAutoResize?: "NONE" | "WIDTH_AND_HEIGHT" | "HEIGHT" | "TRUNCATE";
  layoutMode?: "NONE" | "HORIZONTAL" | "VERTICAL";
  children?: MockNode[];
  componentProperties?: ComponentProperties;
  getMainComponentAsync?: () => Promise<MockNode | null>;
  loadAsync?: () => Promise<void>;
};

const makeText = (id: string, name: string, characters: string): MockNode => ({
  id,
  name,
  type: "TEXT",
  visible: true,
  x: 0,
  y: 0,
  width: 80,
  height: 20,
  fills: [{ type: "SOLID", color: { r: 0, g: 0, b: 0 }, opacity: 1 }],
  characters,
  fontName: { family: "Inter", style: "Regular" },
  fontSize: 14,
  fontWeight: 400,
  textDecoration: "NONE",
  lineHeight: { unit: "AUTO" },
  letterSpacing: { unit: "PERCENT", value: 0 },
  textAlignHorizontal: "LEFT",
  textAlignVertical: "TOP",
  textAutoResize: "WIDTH_AND_HEIGHT",
});

const makeFrame = (id: string, name: string, children: MockNode[], visible = true): MockNode => ({
  id,
  name,
  type: "FRAME",
  visible,
  x: 0,
  y: 0,
  width: 100,
  height: 40,
  layoutMode: "NONE",
  children,
});

const makeComponent = (id: string, name: string, children: MockNode[]): MockNode => ({
  id,
  name,
  type: "COMPONENT",
  visible: true,
  x: 0,
  y: 0,
  width: 100,
  height: 40,
  layoutMode: "NONE",
  children,
});

const makeInstance = (
  id: string,
  name: string,
  main: MockNode,
  children: MockNode[],
  componentProperties: ComponentProperties = {}
): MockNode => ({
  id,
  name,
  type: "INSTANCE",
  visible: true,
  x: 0,
  y: 0,
  width: 100,
  height: 40,
  layoutMode: "NONE",
  children,
  componentProperties,
  getMainComponentAsync: async () => main,
});

const installFigma = (opts: {
  fileKey?: string;
  fileName?: string;
  selection: MockNode[];
  nodesById?: Record<string, MockNode | Error>;
}) => {
  const page: MockNode = {
    id: "0:1",
    name: "Page 1",
    type: "PAGE",
    children: opts.selection,
    loadAsync: async () => {},
  };
  for (const child of opts.selection) {
    child.parent = page;
  }
  const nodesById = new Map<string, MockNode | Error>();
  nodesById.set(page.id, page);
  for (const node of opts.selection) {
    nodesById.set(node.id, node);
  }
  if (opts.nodesById) {
    for (const [id, value] of Object.entries(opts.nodesById)) {
      nodesById.set(id, value);
    }
  }
  Object.assign(globalThis, {
    figma: {
      fileKey: opts.fileKey,
      root: { name: opts.fileName ?? "Design File" },
      currentPage: {
        id: page.id,
        name: page.name,
        type: "PAGE",
        children: opts.selection,
        selection: opts.selection,
        loadAsync: async () => {},
      },
      getNodeByIdAsync: async (id: string) => {
        const found = nodesById.get(id);
        if (found instanceof Error) throw found;
        return found ?? null;
      },
      getStyleByIdAsync: async () => null,
      variables: {
        getVariableByIdAsync: async () => null,
        getVariableCollectionByIdAsync: async () => null,
      },
    },
  });
};

const getOverrides = (node: SerializedNode): CompactInstanceNode["overrides"] => {
  if ("overrides" in node && Array.isArray(node.overrides)) {
    return node.overrides;
  }
  return undefined;
};

afterEach(() => {
  Reflect.deleteProperty(globalThis, "figma");
  resetFallbackFileKeyForTests();
});

describe("dedupeDesignContextComponents", () => {
  test("uses remainingDepth for componentDefs and nested mains when componentDepth is undefined", async () => {
    const deepNestedText = makeText("10:4", "DeepLabel", "Nested default");
    const nestedBox = makeFrame("10:3", "NestedBox", [deepNestedText]);
    const nestedMain = makeComponent("10:2", "NestedBadge", [nestedBox]);

    const mainNestedInst = makeInstance("2:3", "Badge", nestedMain, [
      makeFrame("2:4", "NestedBox", [makeText("2:5", "DeepLabel", "Nested default")]),
    ]);
    const mainWrap = makeFrame("2:2", "Wrap", [mainNestedInst]);
    const cardMain = makeComponent("2:1", "Card", [mainWrap]);

    const inst1 = makeInstance("3:1", "Card 1", cardMain, [
      makeFrame("I3:1;2:2", "Wrap", [
        makeInstance("I3:1;2:3", "Badge", nestedMain, [
          makeFrame("I3:1;2:4", "NestedBox", [makeText("I3:1;2:5", "DeepLabel", "Nested default")]),
        ]),
      ]),
    ]);
    const inst2 = makeInstance("4:1", "Card 2", cardMain, [
      makeFrame("I4:1;2:2", "Wrap", [
        makeInstance("I4:1;2:3", "Badge", nestedMain, [
          makeFrame("I4:1;2:4", "NestedBox", [makeText("I4:1;2:5", "DeepLabel", "Nested default")]),
        ]),
      ]),
    ]);
    const root = makeFrame("1:1", "Root", [inst1, inst2]);
    installFigma({ fileKey: "fk-1", selection: [root] });

    const result = await dedupeDesignContextComponents(
      figma.currentPage.selection,
      5,
      createSerializeContext(),
      { includeHidden: false, compact: true },
      undefined
    );

    // root(depth 5) -> inst1/inst2(remainingDepth 4) -> cardMain def depth 4 -> nestedMain def depth 2
    const cardDef = result.componentDefs["2:1"];
    expect(cardDef?.children?.[0]?.children?.[0]?.id).toBe("2:3");
    const nestedDef = result.componentDefs["10:2"];
    expect(nestedDef?.children?.[0]?.children?.[0]?.characters).toBe("Nested default");
  });

  test("preserves deep overrides when explicit componentDepth is shallower than depth", async () => {
    const deepText = makeText("20:4", "DeepTitle", "Default");
    const inner = makeFrame("20:3", "Inner", [deepText]);
    const outer = makeFrame("20:2", "Outer", [inner]);
    const cardMain = makeComponent("20:1", "Card", [outer]);

    const inst1 = makeInstance("21:1", "Card 1", cardMain, [
      makeFrame("I21:1;20:2", "Outer", [
        makeFrame("I21:1;20:3", "Inner", [makeText("I21:1;20:4", "DeepTitle", "Overridden")]),
      ]),
    ]);
    const inst2 = makeInstance("22:1", "Card 2", cardMain, [
      makeFrame("I22:1;20:2", "Outer", [
        makeFrame("I22:1;20:3", "Inner", [makeText("I22:1;20:4", "DeepTitle", "Default")]),
      ]),
    ]);
    const root = makeFrame("1:1", "Root", [inst1, inst2]);
    installFigma({ fileKey: "fk-2", selection: [root] });

    const result = await dedupeDesignContextComponents(
      figma.currentPage.selection,
      5,
      createSerializeContext(),
      { includeHidden: false, compact: true },
      1
    );

    const cardDef = result.componentDefs["20:1"];
    expect(cardDef?.children?.[0]?.children).toBeUndefined();
    expect(cardDef?.children?.[0]?.childCount).toBe(1);

    const firstInst = result.nodes[0]?.children?.[0];
    expect(firstInst).toBeDefined();
    const overrides = getOverrides(firstInst!);
    expect(overrides).toEqual([
      expect.objectContaining({
        id: "I21:1;20:4",
        type: "TEXT",
        characters: "Overridden",
      }),
    ]);
  });

  test("ensures swapped nested instance def within budget and still extracts its overrides", async () => {
    const defaultIconMain = makeComponent("30:2", "DefaultIcon", [
      makeText("30:3", "Label", "Default Icon"),
    ]);
    const swappedIconMain = makeComponent("30:10", "SwappedIcon", [
      makeText("30:11", "Label", "Swapped Default"),
    ]);
    const cardMain = makeComponent("30:1", "Card", [
      makeInstance("30:4", "IconSlot", defaultIconMain, [
        makeText("30:5", "Label", "Default Icon"),
      ]),
    ]);

    const inst1 = makeInstance("31:1", "Card 1", cardMain, [
      makeInstance("I31:1;30:4", "IconSlot", swappedIconMain, [
        makeText("I31:1;30:11", "Label", "Swapped Override"),
      ]),
    ]);
    const inst2 = makeInstance("32:1", "Card 2", cardMain, [
      makeInstance("I32:1;30:4", "IconSlot", defaultIconMain, [
        makeText("I32:1;30:5", "Label", "Default Icon"),
      ]),
    ]);
    const root = makeFrame("1:1", "Root", [inst1, inst2]);
    installFigma({ fileKey: "fk-3", selection: [root] });

    const result = await dedupeDesignContextComponents(
      figma.currentPage.selection,
      5,
      createSerializeContext(),
      { includeHidden: false, compact: true },
      2
    );

    const swappedDef = result.componentDefs["30:10"];
    expect(swappedDef).toBeDefined();
    expect(swappedDef?.children?.[0]?.characters).toBe("Swapped Default");

    const firstInst = result.nodes[0]?.children?.[0];
    expect(firstInst).toBeDefined();
    const overrides = getOverrides(firstInst!);
    expect(overrides).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: "I31:1;30:4",
          type: "INSTANCE",
          mainComponentId: "30:10",
        }),
        expect.objectContaining({
          id: "I31:1;30:11",
          type: "TEXT",
          characters: "Swapped Override",
        }),
      ])
    );
  });

  test("diffs componentProperties on nested instances at the depth boundary and swapped instances", async () => {
    const infoMain = makeComponent("80:2", "ProductInfo", [makeText("80:3", "Price", "0")]);
    const swappedTagMain = makeComponent("80:10", "TagSwapped", [
      makeText("80:11", "Label", "Default Tag"),
    ]);
    const cardMain = makeComponent("80:1", "ProductCard", [
      makeInstance("80:4", "InfoSlot", infoMain, [makeText("80:5", "Price", "0")], {
        "价格#2742:6": { type: "TEXT", value: "0" },
        "状态#1:1": { type: "VARIANT", value: "默认" },
      }),
    ]);

    const inst1 = makeInstance("81:1", "Card 1", cardMain, [
      makeInstance(
        "I81:1;80:4",
        "InfoSlot",
        infoMain,
        [makeText("I81:1;80:5", "Price", "19,500")],
        {
          "价格#2742:6": { type: "TEXT", value: "19,500" },
          "状态#1:1": { type: "VARIANT", value: "默认" },
        }
      ),
    ]);
    const inst2 = makeInstance("82:1", "Card 2", cardMain, [
      makeInstance(
        "I82:1;80:4",
        "InfoSlot",
        swappedTagMain,
        [makeText("I82:1;80:11", "Label", "新品")],
        { "tag文案#9153:0": { type: "TEXT", value: "新品" } }
      ),
    ]);
    const root = makeFrame("80:0", "Root", [inst1, inst2]);
    installFigma({ fileKey: "fk-props", selection: [root] });

    // maxDepth: 2 -> Root(2), Card(1), InfoSlot(1 remainingDepth), Price child truncated at 0.
    const result = await dedupeDesignContextComponents(
      figma.currentPage.selection,
      2,
      createSerializeContext(),
      { includeHidden: false, compact: true }
    );

    const card1Overrides = getOverrides(result.nodes[0]!.children![0]!);
    expect(card1Overrides).toEqual([
      expect.objectContaining({
        id: "I81:1;80:4",
        type: "INSTANCE",
        mainComponentId: "80:2",
        componentProperties: {
          "价格#2742:6": { type: "TEXT", value: "19,500" },
        },
      }),
    ]);

    const card2Overrides = getOverrides(result.nodes[0]!.children![1]!);
    expect(card2Overrides).toEqual([
      expect.objectContaining({
        id: "I82:1;80:4",
        type: "INSTANCE",
        mainComponentId: "80:10",
        componentProperties: {
          "tag文案#9153:0": { type: "TEXT", value: "新品" },
        },
      }),
    ]);
  });

  test("recovers compact-stripped default overrides and compares rounded opacity", async () => {
    const compFrame: MockNode = {
      ...makeFrame("90:2", "Surface", []),
      blendMode: "MULTIPLY",
      constraints: { horizontal: "STRETCH", vertical: "CENTER" },
      opacity: 0.5,
    };
    const compText: MockNode = {
      ...makeText("90:3", "Label", "Hi"),
      lineHeight: { value: 24, unit: "PIXELS" },
      letterSpacing: { value: 1.5, unit: "PIXELS" },
      blendMode: "MULTIPLY",
    };
    const cardMain = makeComponent("90:1", "Card", [compFrame, compText]);

    const inst1Frame: MockNode = {
      ...makeFrame("I91:1;90:2", "Surface", []),
      blendMode: "PASS_THROUGH",
      constraints: { horizontal: "MIN", vertical: "MIN" },
      // Float32 noise should not trigger an opacity override.
      opacity: 0.5000000596046448,
    };
    const inst1Text: MockNode = {
      ...makeText("I91:1;90:3", "Label", "Hi"),
      lineHeight: { unit: "AUTO" },
      letterSpacing: { value: 0, unit: "PIXELS" },
      blendMode: "NORMAL",
    };
    const inst1 = makeInstance("91:1", "Card 1", cardMain, [inst1Frame, inst1Text]);
    const inst2 = makeInstance("92:1", "Card 2", cardMain, [
      { ...compFrame, id: "I92:1;90:2" },
      { ...compText, id: "I92:1;90:3" },
    ]);
    const root = makeFrame("90:0", "Root", [inst1, inst2]);
    installFigma({ fileKey: "fk-defaults", selection: [root] });

    const result = await dedupeDesignContextComponents(
      figma.currentPage.selection,
      3,
      createSerializeContext(),
      { includeHidden: false, compact: true }
    );

    const overrides = getOverrides(result.nodes[0]!.children![0]!);
    expect(overrides).toEqual([
      expect.objectContaining({
        id: "I91:1;90:2",
        type: "FRAME",
        styles: {
          blendMode: "PASS_THROUGH",
          constraints: { horizontal: "MIN", vertical: "MIN" },
        },
      }),
      expect.objectContaining({
        id: "I91:1;90:3",
        type: "TEXT",
        styles: {
          blendMode: "NORMAL",
          lineHeight: { unit: "AUTO" },
          letterSpacing: { value: 0, unit: "PIXELS" },
        },
      }),
    ]);
    expect(overrides?.[0]?.opacity).toBeUndefined();
  });
});

describe("inspect getDesignContext and getNode", () => {
  test("returns fileKey and sets truncated when contextNodes or componentDefs are truncated", async () => {
    const deepText = makeText("40:3", "Leaf", "Text");
    const childFrame = makeFrame("40:2", "Child", [deepText]);
    const root = makeFrame("40:1", "Root", [childFrame]);
    installFigma({ fileKey: "file-key-abc", selection: [root] });

    const truncatedRes = await getDesignContext({
      nodeIds: [],
      params: { depth: 1 },
    });
    expect(truncatedRes.fileKey).toBe("file-key-abc");
    expect(truncatedRes.truncated).toBe(true);

    const fullRes = await getDesignContext({
      nodeIds: [],
      params: { depth: 3 },
    });
    expect(fullRes.fileKey).toBe("file-key-abc");
    expect("truncated" in fullRes).toBe(false);
  });

  test("sets truncated when only componentDefs or overrides[].children are truncated", async () => {
    const inner = makeFrame("50:3", "Inner", [makeText("50:4", "Leaf", "Default")]);
    const outer = makeFrame("50:2", "Outer", [inner]);
    const cardMain = makeComponent("50:1", "Card", [outer]);
    const inst1 = makeInstance("51:1", "Card 1", cardMain, [
      makeFrame("I51:1;50:2", "Outer", [
        makeFrame("I51:1;50:3", "Inner", [makeText("I51:1;50:4", "Leaf", "Changed")]),
      ]),
    ]);
    const inst2 = makeInstance("52:1", "Card 2", cardMain, [
      makeFrame("I52:1;50:2", "Outer", [
        makeFrame("I52:1;50:3", "Inner", [makeText("I52:1;50:4", "Leaf", "Default")]),
      ]),
    ]);
    const root = makeFrame("50:0", "Root", [inst1, inst2]);
    installFigma({ selection: [root] });

    const res = await getDesignContext({
      nodeIds: [],
      params: { depth: 5, dedupeComponents: true, componentDepth: 1 },
    });
    expect(res.fileKey.startsWith("unsaved-")).toBe(true);
    expect(res.truncated).toBe(true);

    // Hidden-in-componentDef but visible-in-instance override truncated inside overrides[].children
    const hiddenBranchMain = makeComponent("60:1", "CardB", [
      makeFrame(
        "60:2",
        "HiddenBranch",
        [makeFrame("60:3", "Deep", [makeText("60:4", "T", "x")])],
        false
      ),
    ]);
    const visibleInst1 = makeInstance("61:1", "CardB 1", hiddenBranchMain, [
      makeFrame("I61:1;60:2", "HiddenBranch", [
        makeFrame("I61:1;60:3", "Deep", [makeText("I61:1;60:4", "T", "x")]),
      ]),
    ]);
    const visibleInst2 = makeInstance("62:1", "CardB 2", hiddenBranchMain, [
      makeFrame("I62:1;60:2", "HiddenBranch", [
        makeFrame("I62:1;60:3", "Deep", [makeText("I62:1;60:4", "T", "x")]),
      ]),
    ]);
    const root2 = makeFrame("60:0", "Root2", [visibleInst1, visibleInst2]);
    installFigma({ fileKey: "fk-ov", selection: [root2] });

    const ovRes = await getDesignContext({
      nodeIds: [],
      params: { depth: 3, dedupeComponents: true, componentDepth: 4 },
    });
    expect(ovRes.fileKey).toBe("fk-ov");
    expect(ovRes.truncated).toBe(true);
  });

  test("batch getNode catches per-ID lookup errors into missing", async () => {
    const okNode = makeFrame("70:1", "Ok", []);
    installFigma({
      fileKey: "fk-node",
      selection: [okNode],
      nodesById: {
        "70:1": okNode,
        "70:bad": new Error("dynamic-page load failed"),
      },
    });

    const result = await getNode({
      nodeIds: ["70:1", "70:bad", "70:missing"],
      params: {},
    });
    expect(result).toEqual({
      count: 1,
      nodes: [expect.objectContaining({ id: "70:1" })],
      missing: ["70:bad", "70:missing"],
    });
  });
});
