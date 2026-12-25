import { afterEach, describe, expect, test } from "bun:test";
import type { CollectionSource, VariableReader, VariableSource } from "./collections";
import { buildExportedTokens, exportTokens, type TextStyleSource } from "./exportTokens";

const makeVariable = (
  overrides: Partial<VariableSource> & Pick<VariableSource, "id" | "name">
): VariableSource => ({
  resolvedType: "FLOAT",
  valuesByMode: { "m:1": 16 },
  scopes: ["ALL_SCOPES"],
  description: "",
  hiddenFromPublishing: false,
  codeSyntax: {},
  ...overrides,
});

const makeReader = (
  collections: CollectionSource[],
  variables: VariableSource[]
): VariableReader => {
  const byId = new Map(variables.map((v) => [v.id, v]));
  return {
    getLocalVariableCollectionsAsync: async () => collections,
    getVariableByIdAsync: async (id) => byId.get(id) ?? null,
  };
};

afterEach(() => {
  Reflect.deleteProperty(globalThis, "figma");
});

describe("exportTokens", () => {
  test("falls back to empty collections and styles when FigJam APIs are missing or throw", async () => {
    Object.assign(globalThis, {
      figma: {
        editorType: "figjam",
      },
    });
    expect(await exportTokens({ nodeIds: [], params: { format: "json" } })).toEqual({
      format: "json",
      tokens: {},
    });

    Object.assign(globalThis, {
      figma: {
        editorType: "figjam",
        getLocalPaintStylesAsync: async () => {
          throw new Error("unsupported");
        },
        getLocalTextStylesAsync: async () => {
          throw new Error("unsupported");
        },
        variables: {
          getLocalVariableCollectionsAsync: async () => {
            throw new Error("unsupported");
          },
          getVariableByIdAsync: async () => {
            throw new Error("unsupported");
          },
        },
      },
    });
    expect(await exportTokens({ nodeIds: [], params: { format: "json" } })).toEqual({
      format: "json",
      tokens: {},
    });
  });

  test("skips prototype-polluting segments and preserves leaf/branch collisions under $value", async () => {
    const collection: CollectionSource = {
      id: "c:1",
      name: "Tokens",
      defaultModeId: "m:1",
      modes: [{ modeId: "m:1", name: "Default" }],
      variableIds: ["v:1", "v:2", "v:3", "v:4", "v:5", "v:6"],
      hiddenFromPublishing: false,
    };
    const variables: VariableSource[] = [
      makeVariable({ id: "v:1", name: "__proto__/polluted", valuesByMode: { "m:1": 1 } }),
      makeVariable({ id: "v:2", name: "constructor/prototype/safe", valuesByMode: { "m:1": 2 } }),
      makeVariable({ id: "v:3", name: "color/primary", valuesByMode: { "m:1": 10 } }),
      makeVariable({ id: "v:4", name: "color/primary/hover", valuesByMode: { "m:1": 20 } }),
      makeVariable({ id: "v:5", name: "space/md/tight", valuesByMode: { "m:1": 4 } }),
      makeVariable({ id: "v:6", name: "space/md", valuesByMode: { "m:1": 8 } }),
    ];

    const result = await buildExportedTokens(makeReader([collection], variables), []);
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
    expect(result.format).toBe("json");
    if (result.format !== "json") return;

    const tokens = result.tokens.Tokens as Record<string, unknown>;
    expect(tokens.polluted).toEqual({
      id: "v:1",
      type: "FLOAT",
      valuesByMode: { Default: 1 },
    });
    expect(tokens.safe).toEqual({
      id: "v:2",
      type: "FLOAT",
      valuesByMode: { Default: 2 },
    });
    expect(tokens.color).toEqual({
      primary: {
        $value: { id: "v:3", type: "FLOAT", valuesByMode: { Default: 10 } },
        hover: { id: "v:4", type: "FLOAT", valuesByMode: { Default: 20 } },
      },
    });
    expect(tokens.space).toEqual({
      md: {
        tight: { id: "v:5", type: "FLOAT", valuesByMode: { Default: 4 } },
        $value: { id: "v:6", type: "FLOAT", valuesByMode: { Default: 8 } },
      },
    });
  });

  test("only appends px in CSS when all scopes are pure pixel scopes", async () => {
    const collection: CollectionSource = {
      id: "c:1",
      name: "Metrics",
      defaultModeId: "m:1",
      modes: [{ modeId: "m:1", name: "Light" }],
      variableIds: ["v:lh", "v:ls", "v:mix", "v:all", "v:fs", "v:gap"],
      hiddenFromPublishing: false,
    };
    const variables: VariableSource[] = [
      makeVariable({
        id: "v:lh",
        name: "line-height",
        scopes: ["LINE_HEIGHT"],
        valuesByMode: { "m:1": 1.5 },
      }),
      makeVariable({
        id: "v:ls",
        name: "letter-spacing",
        scopes: ["LETTER_SPACING"],
        valuesByMode: { "m:1": 0.02 },
      }),
      makeVariable({
        id: "v:mix",
        name: "mixed",
        scopes: ["GAP", "OPACITY"],
        valuesByMode: { "m:1": 1 },
      }),
      makeVariable({
        id: "v:all",
        name: "generic",
        scopes: ["ALL_SCOPES"],
        valuesByMode: { "m:1": 12 },
      }),
      makeVariable({
        id: "v:fs",
        name: "font-size",
        scopes: ["FONT_SIZE"],
        valuesByMode: { "m:1": 16 },
      }),
      makeVariable({
        id: "v:gap",
        name: "layout-gap",
        scopes: ["GAP", "WIDTH_HEIGHT"],
        valuesByMode: { "m:1": 8 },
      }),
    ];

    const result = await buildExportedTokens(makeReader([collection], variables), [], {
      format: "css",
    });
    expect(result.format).toBe("css");
    if (result.format !== "css") return;
    expect(result.css).toContain("--line-height: 1.5;");
    expect(result.css).toContain("--letter-spacing: 0.02;");
    expect(result.css).toContain("--mixed: 1;");
    expect(result.css).toContain("--generic: 12;");
    expect(result.css).toContain("--font-size: 16px;");
    expect(result.css).toContain("--layout-gap: 8px;");
  });

  test("warns in CSS mode when requested modeName matches no collection mode", async () => {
    const collection: CollectionSource = {
      id: "c:1",
      name: "Theme",
      defaultModeId: "m:1",
      modes: [{ modeId: "m:1", name: "Light" }],
      variableIds: ["v:1"],
      hiddenFromPublishing: false,
    };
    const variables: VariableSource[] = [
      makeVariable({ id: "v:1", name: "spacing/sm", scopes: ["GAP"], valuesByMode: { "m:1": 4 } }),
    ];

    const unmatched = await buildExportedTokens(makeReader([collection], variables), [], {
      format: "css",
      modeName: "Midnight",
    });
    expect(unmatched.format).toBe("css");
    if (unmatched.format === "css") {
      expect(unmatched.css).toContain("--spacing-sm: 4px;");
      expect(unmatched.warnings).toEqual([
        'Mode "Midnight" did not match any collection mode; fell back to each collection\'s default mode.',
      ]);
    }

    const matched = await buildExportedTokens(makeReader([collection], variables), [], {
      format: "css",
      modeName: "Light",
    });
    expect("warnings" in matched).toBe(false);
  });

  test("emits rounded _styles.text entries in JSON mode", async () => {
    const textStyles: TextStyleSource[] = [
      {
        id: "S:t1",
        name: "Heading/H1",
        fontName: { family: "Inter", style: "Bold" },
        fontSize: 32.000003814697266,
        lineHeight: { value: 40.500003814697266, unit: "PIXELS" },
        letterSpacing: { value: -0.2500000298023224, unit: "PIXELS" },
      },
    ];
    const result = await buildExportedTokens(
      makeReader([], []),
      [],
      { format: "json" },
      textStyles
    );
    expect(result).toEqual({
      format: "json",
      tokens: {
        _styles: {
          text: {
            Heading: {
              H1: {
                type: "TYPOGRAPHY",
                fontFamily: "Inter",
                fontStyle: "Bold",
                fontSize: 32,
                lineHeight: { value: 40.5, unit: "PIXELS" },
                letterSpacing: { value: -0.25, unit: "PIXELS" },
              },
            },
          },
        },
      },
    });
  });
});
