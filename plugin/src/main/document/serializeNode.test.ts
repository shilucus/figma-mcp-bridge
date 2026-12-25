import { afterEach, describe, expect, test } from "bun:test";
import { serializeNode, serializeWithDepth } from "./serializeNode";

const title = {
  id: "1:3",
  name: "Title",
  type: "TEXT",
  visible: true,
  x: 16,
  y: 16,
  width: 200,
  height: 24,
  fills: [{ type: "SOLID", color: { r: 0, g: 0, b: 0 }, opacity: 1 }],
  characters: "Hello",
  fontName: { family: "Inter", style: "Bold" },
  fontSize: Symbol("mixed"),
  fontWeight: 700,
  textDecoration: "NONE",
  lineHeight: { unit: "AUTO" },
  letterSpacing: { unit: "PERCENT", value: 0 },
  textAlignHorizontal: "LEFT",
  textAlignVertical: "TOP",
  textAutoResize: "WIDTH_AND_HEIGHT",
};

const hidden = { id: "1:4", name: "Hidden", type: "RECTANGLE", visible: false };

const card = {
  id: "1:2",
  name: "Card",
  type: "FRAME",
  visible: true,
  x: 0,
  y: 0,
  width: 320,
  height: 200,
  layoutMode: "NONE",
  children: [title, hidden],
};

const sticky = {
  id: "2:1",
  name: "Note",
  type: "STICKY",
  visible: true,
  text: { characters: "Remember" },
};

const nodes = [card, title, hidden, sticky];

const installPage = (children: object[]) =>
  Object.assign(globalThis, {
    figma: {
      currentPage: { id: "0:1", name: "Page 1", type: "PAGE", children },
      getNodeByIdAsync: async (id: string) => nodes.find((node) => node.id === id) ?? null,
    },
  });

const variableNames: Record<string, string> = {
  "VariableID:1:1": "color/accent/primary",
  "VariableID:1:2": "radius/md",
};

/** Serializes `node` as the only child of the current page, with variable lookups installed. */
const serializeOnPage = async (node: object) => {
  Object.assign(globalThis, {
    figma: {
      currentPage: { id: "0:1", name: "Page 1", type: "PAGE", children: [node] },
      variables: {
        getVariableByIdAsync: async (id: string) =>
          variableNames[id] ? { id, name: variableNames[id] } : null,
        getVariableCollectionByIdAsync: async (id: string) =>
          id === "VariableCollectionId:1:0"
            ? {
                id,
                name: "Theme",
                modes: [
                  { modeId: "1:0", name: "Light" },
                  { modeId: "1:1", name: "Dark" },
                ],
              }
            : null,
      },
    },
  });
  const page = await serializeNode(figma.currentPage);
  return page.children?.[0];
};

afterEach(() => {
  Reflect.deleteProperty(globalThis, "figma");
});

const serializedTitle = {
  id: "1:3",
  name: "Title",
  type: "TEXT",
  bounds: { x: 16, y: 16, width: 200, height: 24 },
  characters: "Hello",
  styles: {
    visible: true,
    fills: [{ type: "SOLID" as const, color: "#000000", opacity: 1 }],
    fontSize: "mixed",
    fontFamily: "Inter",
    fontStyle: "Bold",
    fontWeight: 700,
    textDecoration: "NONE",
    lineHeight: { unit: "AUTO" },
    letterSpacing: { value: 0, unit: "PERCENT" },
    textAlignHorizontal: "LEFT",
    textAlignVertical: "TOP",
    textAutoResize: "WIDTH_AND_HEIGHT",
  },
};

describe("serializeNode", () => {
  test("serializes the visible subtree, text styles and hex paints", async () => {
    installPage([card]);
    expect(await serializeNode(figma.currentPage)).toEqual({
      id: "0:1",
      name: "Page 1",
      type: "PAGE",
      styles: {},
      children: [
        {
          id: "1:2",
          name: "Card",
          type: "FRAME",
          bounds: { x: 0, y: 0, width: 320, height: 200 },
          styles: { visible: true },
          children: [serializedTitle],
        },
      ],
    });
  });

  test("reads FigJam sticky text from its sublayer", async () => {
    installPage([sticky]);
    expect((await serializeNode(figma.currentPage)).children).toEqual([
      {
        id: "2:1",
        name: "Note",
        type: "STICKY",
        styles: { visible: true },
        characters: "Remember",
      },
    ]);
  });

  test("reports bound variables, style links, explicit modes and property references", async () => {
    const swatch = {
      id: "3:1",
      name: "Swatch",
      type: "RECTANGLE",
      visible: true,
      fillStyleId: "",
      effectStyleId: "S:elevation",
      boundVariables: {
        topLeftRadius: { type: "VARIABLE_ALIAS", id: "VariableID:1:2" },
        fills: [{ type: "VARIABLE_ALIAS", id: "VariableID:1:1" }],
        strokes: [],
        componentProperties: { "Show#1:0": { type: "VARIABLE_ALIAS", id: "VariableID:9:9" } },
      },
      explicitVariableModes: { "VariableCollectionId:1:0": "1:1" },
      componentPropertyReferences: { visible: "Show icon#1:2", characters: undefined },
    };
    expect((await serializeOnPage(swatch))?.styles).toEqual({
      visible: true,
      effectStyleId: "S:elevation",
      boundVariables: {
        topLeftRadius: { id: "VariableID:1:2", name: "radius/md" },
        fills: [{ id: "VariableID:1:1", name: "color/accent/primary" }],
        componentProperties: { "Show#1:0": { id: "VariableID:9:9" } },
      },
      explicitVariableModes: {
        "VariableCollectionId:1:0": { collection: "Theme", modeId: "1:1", mode: "Dark" },
      },
      componentPropertyReferences: { visible: "Show icon#1:2" },
    });
  });

  test("degrades gracefully when reading componentProperties throws on a broken component set", async () => {
    const brokenInstance = {
      id: "6:1",
      name: "Broken",
      type: "INSTANCE",
      visible: true,
      getMainComponentAsync: async () => ({ id: "6:0" }),
      get componentProperties(): never {
        throw new Error("Component set for node has existing errors");
      },
      children: [],
    };
    const serialized = await serializeOnPage(brokenInstance);
    expect(serialized?.mainComponentId).toBe("6:0");
    expect(serialized?.componentProperties).toBeUndefined();
    expect(serialized?.componentPropertiesError).toContain(
      "Component set for node has existing errors"
    );
  });

  test("strips default style fields and resolves style names in compact mode", async () => {
    Object.assign(globalThis, {
      figma: {
        currentPage: {
          id: "0:1",
          name: "Page 1",
          type: "PAGE",
          children: [
            {
              id: "7:1",
              name: "Box",
              type: "FRAME",
              visible: true,
              opacity: 1,
              blendMode: "PASS_THROUGH",
              fills: [],
              strokes: [],
              strokeWeight: 1,
              strokeAlign: "INSIDE",
              cornerRadius: 0,
              clipsContent: false,
              layoutSizingHorizontal: "FILL",
              layoutSizingVertical: "FIXED",
              constraints: { horizontal: "MIN", vertical: "MIN" },
              fillStyleId: "S:fill1",
              x: 10.1234,
              y: 20.5678,
              width: 100.004,
              height: 40.996,
              children: [],
            },
          ],
        },
        getStyleByIdAsync: async (id: string) =>
          id === "S:fill1" ? { id, name: "Surface/Default" } : null,
      },
    });
    const node = (await serializeNode(figma.currentPage, undefined, { compact: true }))
      .children?.[0];
    expect(node?.bounds).toEqual({ x: 10.12, y: 20.57, width: 100, height: 41 });
    expect(node?.styles).toEqual({
      fillStyleName: "Surface/Default",
      layoutSizingHorizontal: "FILL",
    });

    // Unresolved style IDs remain in compact mode; non-compact retains both ID and resolved name.
    Object.assign(globalThis, {
      figma: {
        currentPage: {
          id: "0:1",
          name: "Page 1",
          type: "PAGE",
          children: [
            {
              id: "7:2",
              name: "Links",
              type: "FRAME",
              visible: true,
              fillStyleId: "S:resolved",
              strokeStyleId: "S:missing",
              children: [],
            },
          ],
        },
        getStyleByIdAsync: async (id: string) =>
          id === "S:resolved" ? { id, name: "Surface/Primary" } : null,
      },
    });
    const compactLinks = (await serializeNode(figma.currentPage, undefined, { compact: true }))
      .children?.[0];
    expect(compactLinks?.styles).toEqual({
      fillStyleName: "Surface/Primary",
      strokeStyleId: "S:missing",
    });
    const fullLinks = (await serializeNode(figma.currentPage)).children?.[0];
    expect(fullLinks?.styles).toMatchObject({
      fillStyleId: "S:resolved",
      fillStyleName: "Surface/Primary",
      strokeStyleId: "S:missing",
    });
  });

  test("includes hidden children only when includeHidden is true", async () => {
    installPage([card]);
    const withoutHidden = await serializeNode(figma.currentPage);
    expect(withoutHidden.children?.[0].children?.map((c) => c.id)).toEqual(["1:3"]);
    const withHidden = await serializeNode(figma.currentPage, undefined, { includeHidden: true });
    expect(withHidden.children?.[0].children?.map((c) => c.id)).toEqual(["1:3", "1:4"]);
  });

  test("reads property definitions from sets and standalone components, not variants", async () => {
    const set: Record<string, unknown> = {
      id: "4:1",
      name: "Button",
      type: "COMPONENT_SET",
      visible: true,
      description: "Primary action",
      componentPropertyDefinitions: {
        Type: { type: "VARIANT", defaultValue: "Primary", variantOptions: ["Primary", "Ghost"] },
        "Label#4:2": { type: "TEXT", defaultValue: "Button", boundVariables: {} },
      },
    };
    const variant = {
      id: "4:3",
      name: "Type=Primary",
      type: "COMPONENT",
      visible: true,
      description: "",
      parent: set,
      variantProperties: { Type: "Primary" },
      get componentPropertyDefinitions(): never {
        throw new Error("Can only get component property definitions of a component set");
      },
    };
    set.children = [variant];
    const serialized = await serializeOnPage(set);
    expect(serialized).toMatchObject({
      description: "Primary action",
      componentPropertyDefinitions: {
        Type: { type: "VARIANT", defaultValue: "Primary", variantOptions: ["Primary", "Ghost"] },
        "Label#4:2": { type: "TEXT", defaultValue: "Button" },
      },
      children: [{ id: "4:3", variantProperties: { Type: "Primary" } }],
    });
    expect(serialized?.children?.[0].componentPropertyDefinitions).toBeUndefined();
    expect(serialized?.children?.[0].description).toBeUndefined();
  });

  test("resolves an instance's main component asynchronously", async () => {
    const instance = {
      id: "5:1",
      name: "Button",
      type: "INSTANCE",
      visible: true,
      getMainComponentAsync: async () => ({ id: "4:3" }),
      componentProperties: {
        "Label#4:2": { type: "TEXT", value: "Export", boundVariables: {} },
        Type: { type: "VARIANT", value: "Primary" },
      },
      children: [],
    };
    expect(await serializeOnPage(instance)).toMatchObject({
      mainComponentId: "4:3",
      componentProperties: {
        "Label#4:2": { type: "TEXT", value: "Export" },
        Type: { type: "VARIANT", value: "Primary" },
      },
    });
  });

  test("degrades gracefully when a component's variantProperties getter throws", async () => {
    const brokenVariant = {
      id: "4:9",
      name: "Broken=Variant",
      type: "COMPONENT",
      visible: true,
      description: "",
      parent: { id: "4:8", type: "COMPONENT_SET" },
      get variantProperties(): never {
        throw new Error("Component set for node has existing errors");
      },
    };
    const serialized = await serializeOnPage(brokenVariant);
    expect(serialized).toMatchObject({
      id: "4:9",
      variantPropertiesError: "Component set for node has existing errors",
    });
    expect(serialized?.variantProperties).toBeUndefined();
  });

  test("emits non-empty annotations, rounds float32 noise, and suppresses sub-0.01 rotation", async () => {
    const annotated = {
      id: "8:1",
      name: "StickyBar",
      type: "FRAME",
      visible: true,
      strokeWeight: 1.5000001192092896,
      cornerRadius: 2.6666667461395264,
      rotation: 7.0167217375642474e-15,
      annotations: [{ label: "吸顶", labelMarkdown: "吸顶", categoryId: "1:0" }],
      children: [],
    };
    const rotated = {
      id: "8:2",
      name: "Arrow",
      type: "VECTOR",
      visible: true,
      rotation: -90.00000250447827,
    };
    installPage([annotated, rotated]);
    const children = (await serializeNode(figma.currentPage)).children ?? [];
    expect(children[0].annotations).toEqual([
      { label: "吸顶", labelMarkdown: "吸顶", categoryId: "1:0" },
    ]);
    expect(children[0].styles?.strokeWeight).toBe(1.5);
    expect(children[0].styles?.cornerRadius).toBe(2.67);
    expect(children[0].styles?.rotation).toBeUndefined();
    expect(children[1].styles?.rotation).toBe(-90);
  });

  test("auto-emits textSegments only for mixed-style text nodes", async () => {
    const mixedNode = {
      ...title,
      id: "9:1",
      fontName: Symbol("mixed"),
      getStyledTextSegments: () => [
        {
          start: 0,
          end: 5,
          characters: "Hello",
          fontName: { family: "Inter", style: "Bold" },
          fontSize: 14,
          fontWeight: 700,
          textDecoration: "NONE",
          fills: [],
          lineHeight: { unit: "AUTO" },
          letterSpacing: { value: 0, unit: "PIXELS" },
        },
      ],
    };
    const plainNode = {
      ...title,
      id: "9:2",
      fontSize: 14,
      getStyledTextSegments: () => [],
    };
    installPage([mixedNode, plainNode]);
    const children =
      (await serializeNode(figma.currentPage, undefined, { includeTextSegments: "auto" }))
        .children ?? [];
    expect(children[0].textSegments?.length).toBe(1);
    expect(children[1].textSegments).toBeUndefined();
  });

  test("serializes GRID auto-layout, masks, individual strokeWeights, text metrics, and removes dangling boundVariables.strokes", async () => {
    const gridFrame = {
      id: "10:1",
      name: "GridBox",
      type: "FRAME",
      visible: true,
      layoutMode: "GRID",
      itemSpacing: 200,
      gridRowCount: 2,
      gridColumnCount: 3,
      gridRowGap: 8.000000953674316,
      gridColumnGap: 12.5,
      gridRowSizes: [{ type: "FLEX", value: 1 }],
      gridColumnSizes: [{ type: "FIXED", value: 100.004 }],
      isMask: true,
      maskType: "ALPHA",
      strokeWeight: Symbol("mixed"),
      strokeTopWeight: 1,
      strokeRightWeight: 0,
      strokeBottomWeight: 2.500000238418579,
      strokeLeftWeight: 0,
      minWidth: 120.004,
      maxWidth: 400,
      strokesIncludedInLayout: true,
      overflowDirection: "HORIZONTAL",
      children: [],
    };
    const danglingStrokeNode = {
      id: "10:2",
      name: "NoStroke",
      type: "FRAME",
      visible: true,
      strokes: [],
      strokeWeight: 1,
      strokeAlign: "INSIDE",
      boundVariables: {
        strokes: [{ type: "VARIABLE_ALIAS", id: "VariableID:1:1" }],
      },
      children: [],
    };
    const richText = {
      ...title,
      id: "10:3",
      fontSize: 14,
      textCase: "UPPER",
      textTruncation: "ENDING",
      maxLines: 2,
      paragraphSpacing: 6.500000476837158,
    };
    installPage([gridFrame, danglingStrokeNode, richText]);
    const children =
      (await serializeNode(figma.currentPage, undefined, { compact: true })).children ?? [];
    expect(children[0].styles).toMatchObject({
      isMask: true,
      maskType: "ALPHA",
      strokeWeight: "mixed",
      strokeWeights: { top: 1, right: 0, bottom: 2.5, left: 0 },
      minWidth: 120,
      maxWidth: 400,
      strokesIncludedInLayout: true,
      overflowDirection: "HORIZONTAL",
      autoLayout: {
        direction: "GRID",
        gridRowCount: 2,
        gridColumnCount: 3,
        gridRowGap: 8,
        gridColumnGap: 12.5,
        gridRowSizes: [{ type: "FLEX", value: 1 }],
        gridColumnSizes: [{ type: "FIXED", value: 100 }],
      },
    });
    expect(children[1].styles?.strokes).toBeUndefined();
    expect(children[1].styles?.boundVariables).toBeUndefined();
    expect(children[2].styles).toMatchObject({
      textCase: "UPPER",
      textTruncation: "ENDING",
      maxLines: 2,
      paragraphSpacing: 6.5,
    });
  });
});

describe("serializeWithDepth", () => {
  test("replaces children beyond the depth limit with a visible child count", async () => {
    installPage([card, sticky]);
    const page = await serializeWithDepth(figma.currentPage, 0);
    expect(page).toMatchObject({ id: "0:1", childCount: 2 });
    expect(page.children).toBeUndefined();

    const oneLevel = await serializeWithDepth(figma.currentPage, 1);
    expect(oneLevel.children).toMatchObject([
      { id: "1:2", childCount: 1 },
      { id: "2:1", characters: "Remember" },
    ]);
    expect(oneLevel.children?.[0].children).toBeUndefined();
  });

  test("expands every level within the limit", async () => {
    installPage([card]);
    const full = await serializeWithDepth(figma.currentPage, 2);
    expect(full.children?.[0].children).toEqual([serializedTitle]);
  });
});
