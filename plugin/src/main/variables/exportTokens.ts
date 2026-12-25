import { isFigJam } from "../figma/editor";
import type { OperationInput } from "../registry";
import { readVariableCollections, type VariableReader } from "./collections";
import type { SerializedVariableValue } from "./values";

export type PaintStyleSource = Pick<PaintStyle, "id" | "name" | "paints">;
export type TextStyleSource = Pick<
  TextStyle,
  "id" | "name" | "fontName" | "fontSize" | "lineHeight" | "letterSpacing"
>;

export type TokenExportOptions = {
  format?: "json" | "css";
  modeName?: string;
};

// LINE_HEIGHT and LETTER_SPACING can be unitless ratios or percentages, so omit them.
const PX_SCOPES = new Set<string>([
  "FONT_SIZE",
  "CORNER_RADIUS",
  "WIDTH_HEIGHT",
  "GAP",
  "STROKE_FLOAT",
  "EFFECT_FLOAT",
  "PARAGRAPH_SPACING",
  "PARAGRAPH_INDENT",
]);

const FORBIDDEN_SEGMENTS = new Set<string>(["__proto__", "constructor", "prototype"]);

const EMPTY_VARIABLES: VariableReader = {
  getLocalVariableCollectionsAsync: async () => [],
  getVariableByIdAsync: async () => null,
};

// ES2020 lib in plugin/tsconfig.json predates Object.hasOwn.
const hasOwn = (obj: object, key: string): boolean =>
  Object.prototype.hasOwnProperty.call(obj, key);

const isPlainRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const loadOrEmpty = async <T>(load: () => Promise<T[]>): Promise<T[]> => {
  try {
    return await load();
  } catch {
    return [];
  }
};

const FONT_WEIGHT_BY_STYLE_NAME: Readonly<Record<string, number>> = {
  thin: 100,
  hairline: 100,
  extralight: 200,
  ultralight: 200,
  light: 300,
  demilight: 300,
  regular: 400,
  normal: 400,
  book: 400,
  roman: 400,
  medium: 500,
  semibold: 600,
  demibold: 600,
  bold: 700,
  extrabold: 800,
  ultrabold: 800,
  black: 900,
  heavy: 900,
};

const resolveCssFontWeight = (raw: string): number | null => {
  const normalized = raw
    .trim()
    .toLowerCase()
    .replace(/[\s_-]+/g, "");
  return FONT_WEIGHT_BY_STYLE_NAME[normalized] ?? null;
};

const roundFloat = (value: number, decimals = 4): number => {
  if (!Number.isFinite(value)) return value;
  const rounded = Number(value.toFixed(decimals));
  return rounded === 0 ? 0 : rounded;
};

const slugBody = (raw: string): string =>
  raw
    .toLowerCase()
    .replace(/[/\s_]+/g, "-")
    .replace(/[^a-z0-9-]/g, "")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "") || "token";

const toCssSlug = (raw: string): string => `--${slugBody(raw)}`;

const formatChannel = (value: number): number =>
  Math.min(255, Math.max(0, Math.round(value * 255)));

const toCssColor = (r: number, g: number, b: number, a = 1): string => {
  const rr = formatChannel(r);
  const gg = formatChannel(g);
  const bb = formatChannel(b);
  return a < 1 ? `rgba(${rr}, ${gg}, ${bb}, ${roundFloat(a, 3)})` : `rgb(${rr}, ${gg}, ${bb})`;
};

const toHexColor = (r: number, g: number, b: number, a = 1): string => {
  const hex = [r, g, b].map((c) => formatChannel(c).toString(16).padStart(2, "0")).join("");
  if (a >= 1) return `#${hex}`;
  const alpha = formatChannel(a).toString(16).padStart(2, "0");
  return `#${hex}${alpha}`;
};

const isAliasValue = (
  value: SerializedVariableValue
): value is { type: "VARIABLE_ALIAS"; id: string; aliasName?: string } =>
  typeof value === "object" && value !== null && "type" in value && value.type === "VARIABLE_ALIAS";

const isColorValue = (
  value: SerializedVariableValue
): value is { type: "COLOR"; r: number; g: number; b: number; a: number } =>
  typeof value === "object" && value !== null && "type" in value && value.type === "COLOR";

const claimUniqueCssName = (base: string, used: Set<string>): string => {
  if (!used.has(base)) {
    used.add(base);
    return base;
  }
  let suffix = 2;
  while (used.has(`${base}-${suffix}`)) suffix++;
  const unique = `${base}-${suffix}`;
  used.add(unique);
  return unique;
};

const formatCssValue = (
  value: SerializedVariableValue,
  cssNameById: Map<string, string>,
  scopes?: readonly string[]
): string | null => {
  if (isAliasValue(value)) {
    const target = cssNameById.get(value.id);
    if (target) return `var(${target})`;
    return value.aliasName ? `var(${toCssSlug(value.aliasName)})` : null;
  }
  if (isColorValue(value)) {
    return toCssColor(value.r, value.g, value.b, value.a);
  }
  if (typeof value === "number") {
    const cleaned = roundFloat(value, 4);
    const needsPx =
      scopes !== undefined && scopes.length > 0 && scopes.every((scope) => PX_SCOPES.has(scope));
    return needsPx ? `${cleaned}px` : String(cleaned);
  }
  if (typeof value === "string") {
    if (scopes?.includes("FONT_STYLE")) {
      const weight = resolveCssFontWeight(value);
      if (weight !== null) return String(weight);
    }
    if (scopes?.includes("FONT_FAMILY") && /\s/.test(value)) {
      return `"${value.replace(/"/g, '\\"')}"`;
    }
    return value;
  }
  if (typeof value === "boolean") {
    return String(value);
  }
  return null;
};

const cleanJsonValue = (value: SerializedVariableValue): SerializedVariableValue => {
  if (isColorValue(value)) {
    return {
      type: "COLOR",
      r: roundFloat(value.r, 4),
      g: roundFloat(value.g, 4),
      b: roundFloat(value.b, 4),
      a: roundFloat(value.a, 4),
    };
  }
  if (typeof value === "number") {
    return roundFloat(value, 4);
  }
  return value;
};

const setNested = (
  root: Record<string, unknown>,
  path: string,
  entry: unknown,
  leafEntries: WeakSet<object>
) => {
  const parts = path.split("/").filter((part) => part.length > 0 && !FORBIDDEN_SEGMENTS.has(part));
  const key = parts.pop();
  if (!key) return;
  let cursor = root;
  for (const segment of parts) {
    const existing = hasOwn(cursor, segment) ? cursor[segment] : undefined;
    if (!isPlainRecord(existing)) {
      cursor[segment] = {};
    } else if (leafEntries.has(existing)) {
      cursor[segment] = { $value: existing };
    }
    cursor = cursor[segment] as Record<string, unknown>;
  }
  const existingAtKey = hasOwn(cursor, key) ? cursor[key] : undefined;
  if (isPlainRecord(existingAtKey) && !leafEntries.has(existingAtKey)) {
    existingAtKey.$value = entry;
  } else {
    cursor[key] = entry;
  }
  if (isPlainRecord(entry)) {
    leafEntries.add(entry);
  }
};

/**
 * Pure token exporter accepting injected readers so it can be unit-tested in Node
 * without a live Figma runtime. Resolves `VARIABLE_ALIAS` across all collections,
 * avoids CSS custom property collisions, cleans float32 precision noise, and
 * emits optional `_styles.text` entries in JSON mode.
 */
export const buildExportedTokens = async (
  variables: VariableReader,
  paintStyles: readonly PaintStyleSource[],
  options: TokenExportOptions = {},
  textStyles: readonly TextStyleSource[] = []
) => {
  const format = options.format ?? "json";
  const collections = await readVariableCollections(variables);

  // First pass: assign guaranteed-unique CSS names before emitting any alias refs.
  const baseSlugCounts = new Map<string, number>();
  for (const collection of collections) {
    for (const variable of collection.variables) {
      const base = toCssSlug(variable.name);
      baseSlugCounts.set(base, (baseSlugCounts.get(base) ?? 0) + 1);
    }
  }

  const usedCssNames = new Set<string>();
  const cssNameById = new Map<string, string>();
  for (const collection of collections) {
    const colSlug = slugBody(collection.name);
    for (const variable of collection.variables) {
      const rawVarSlug = slugBody(variable.name);
      const base = `--${rawVarSlug}`;
      const candidate = (baseSlugCounts.get(base) ?? 0) > 1 ? `--${colSlug}-${rawVarSlug}` : base;
      cssNameById.set(variable.id, claimUniqueCssName(candidate, usedCssNames));
    }
  }

  if (format === "css") {
    const lines = [":root {"];
    let matchedRequestedMode = false;
    for (const collection of collections) {
      const requestedMode = options.modeName
        ? collection.modes.find((mode) => mode.name === options.modeName)
        : undefined;
      if (requestedMode) {
        matchedRequestedMode = true;
      }
      const selectedMode =
        requestedMode ??
        collection.modes.find((mode) => mode.modeId === collection.defaultModeId) ??
        collection.modes[0];
      if (!selectedMode) continue;

      for (const variable of collection.variables) {
        const value = variable.valuesByMode[selectedMode.modeId];
        if (value === undefined) continue;
        const cssValue = formatCssValue(value, cssNameById, variable.scopes);
        if (cssValue !== null) {
          lines.push(`  ${cssNameById.get(variable.id)!}: ${cssValue};`);
        }
      }
    }

    for (const style of paintStyles) {
      if (style.paints.length === 1 && style.paints[0].type === "SOLID") {
        const paint = style.paints[0];
        const alpha = paint.opacity ?? 1;
        const cssName = claimUniqueCssName(`--style-${slugBody(style.name)}`, usedCssNames);
        lines.push(
          `  ${cssName}: ${toCssColor(paint.color.r, paint.color.g, paint.color.b, alpha)};`
        );
      }
    }

    lines.push("}");
    const warnings: string[] = [];
    if (options.modeName && !matchedRequestedMode) {
      warnings.push(
        `Mode "${options.modeName}" did not match any collection mode; fell back to each collection's default mode.`
      );
    }
    return {
      format: "css" as const,
      css: lines.join("\n"),
      ...(warnings.length > 0 ? { warnings } : {}),
    };
  }

  const leafEntries = new WeakSet<object>();
  const tokens: Record<string, unknown> = {};
  for (const collection of collections) {
    const modeNameById = new Map(collection.modes.map((mode) => [mode.modeId, mode.name]));
    const collectionTokens: Record<string, unknown> = {};

    for (const variable of collection.variables) {
      const valuesByMode: Record<string, SerializedVariableValue> = {};
      for (const [modeId, value] of Object.entries(variable.valuesByMode)) {
        valuesByMode[modeNameById.get(modeId) ?? modeId] = cleanJsonValue(value);
      }
      setNested(
        collectionTokens,
        variable.name,
        {
          id: variable.id,
          type: variable.resolvedType,
          valuesByMode,
        },
        leafEntries
      );
    }

    tokens[collection.name] = collectionTokens;
  }

  const styleTokens: Record<string, unknown> = {};
  for (const style of paintStyles) {
    if (style.paints.length === 1 && style.paints[0].type === "SOLID") {
      const paint = style.paints[0];
      setNested(
        styleTokens,
        style.name,
        {
          type: "COLOR",
          value: toHexColor(paint.color.r, paint.color.g, paint.color.b, paint.opacity ?? 1),
        },
        leafEntries
      );
    }
  }

  const textStyleTokens: Record<string, unknown> = {};
  for (const style of textStyles) {
    const lineHeight =
      "value" in style.lineHeight
        ? { value: roundFloat(style.lineHeight.value, 4), unit: style.lineHeight.unit }
        : { unit: style.lineHeight.unit };
    const letterSpacing = {
      value: roundFloat(style.letterSpacing.value, 4),
      unit: style.letterSpacing.unit,
    };
    setNested(
      textStyleTokens,
      style.name,
      {
        type: "TYPOGRAPHY",
        fontFamily: style.fontName?.family,
        fontStyle: style.fontName?.style,
        fontSize: roundFloat(style.fontSize, 4),
        lineHeight,
        letterSpacing,
      },
      leafEntries
    );
  }

  if (Object.keys(styleTokens).length > 0 || Object.keys(textStyleTokens).length > 0) {
    tokens["_styles"] = {
      ...(Object.keys(styleTokens).length > 0 ? { paint: styleTokens } : {}),
      ...(Object.keys(textStyleTokens).length > 0 ? { text: textStyleTokens } : {}),
    };
  }

  return { format: "json" as const, tokens };
};

export const exportTokens = async ({ params }: OperationInput<"export_tokens">) => {
  const figjam = isFigJam();
  const readPaints = () =>
    typeof figma.getLocalPaintStylesAsync === "function"
      ? figma.getLocalPaintStylesAsync()
      : Promise.resolve([]);
  const readTexts = () =>
    typeof figma.getLocalTextStylesAsync === "function"
      ? figma.getLocalTextStylesAsync()
      : Promise.resolve([]);
  const [paintStyles, textStyles] = await Promise.all([
    figjam ? loadOrEmpty(readPaints) : readPaints(),
    figjam ? loadOrEmpty(readTexts) : readTexts(),
  ]);
  const hasVariables =
    typeof figma.variables?.getLocalVariableCollectionsAsync === "function" &&
    typeof figma.variables?.getVariableByIdAsync === "function";
  const variableReader: VariableReader = hasVariables
    ? figjam
      ? {
          getLocalVariableCollectionsAsync: () =>
            loadOrEmpty(() => figma.variables.getLocalVariableCollectionsAsync()),
          getVariableByIdAsync: async (id) => {
            try {
              return await figma.variables.getVariableByIdAsync(id);
            } catch {
              return null;
            }
          },
        }
      : figma.variables
    : EMPTY_VARIABLES;
  return buildExportedTokens(
    variableReader,
    paintStyles,
    {
      format: params.format,
      modeName: params.modeName,
    },
    textStyles
  );
};
