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

const PX_SCOPES = new Set<string>([
  "FONT_SIZE",
  "LINE_HEIGHT",
  "LETTER_SPACING",
  "CORNER_RADIUS",
  "WIDTH_HEIGHT",
  "GAP",
  "STROKE_FLOAT",
  "EFFECT_FLOAT",
  "PARAGRAPH_SPACING",
  "PARAGRAPH_INDENT",
]);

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
  const normalized = raw.trim().toLowerCase().replace(/[\s_-]+/g, "");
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
    const needsPx = scopes?.some((scope) => PX_SCOPES.has(scope)) ?? false;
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

const setNested = (root: Record<string, unknown>, path: string, entry: unknown) => {
  const parts = path.split("/").filter(Boolean);
  const key = parts.pop() ?? path;
  let cursor = root;
  for (const segment of parts) {
    const existing = cursor[segment];
    if (typeof existing !== "object" || existing === null || Array.isArray(existing)) {
      cursor[segment] = {};
    }
    cursor = cursor[segment] as Record<string, unknown>;
  }
  cursor[key] = entry;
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
      const candidate =
        (baseSlugCounts.get(base) ?? 0) > 1 ? `--${colSlug}-${rawVarSlug}` : base;
      cssNameById.set(variable.id, claimUniqueCssName(candidate, usedCssNames));
    }
  }

  if (format === "css") {
    const lines = [":root {"];
    for (const collection of collections) {
      const selectedMode =
        (options.modeName
          ? collection.modes.find((mode) => mode.name === options.modeName)
          : undefined) ??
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
    return { format: "css" as const, css: lines.join("\n") };
  }

  const tokens: Record<string, unknown> = {};
  for (const collection of collections) {
    const modeNameById = new Map(collection.modes.map((mode) => [mode.modeId, mode.name]));
    const collectionTokens: Record<string, unknown> = {};

    for (const variable of collection.variables) {
      const valuesByMode: Record<string, SerializedVariableValue> = {};
      for (const [modeId, value] of Object.entries(variable.valuesByMode)) {
        valuesByMode[modeNameById.get(modeId) ?? modeId] = cleanJsonValue(value);
      }
      setNested(collectionTokens, variable.name, {
        id: variable.id,
        type: variable.resolvedType,
        valuesByMode,
      });
    }

    tokens[collection.name] = collectionTokens;
  }

  const styleTokens: Record<string, unknown> = {};
  for (const style of paintStyles) {
    if (style.paints.length === 1 && style.paints[0].type === "SOLID") {
      const paint = style.paints[0];
      setNested(styleTokens, style.name, {
        type: "COLOR",
        value: toHexColor(paint.color.r, paint.color.g, paint.color.b, paint.opacity ?? 1),
      });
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
    setNested(textStyleTokens, style.name, {
      type: "TYPOGRAPHY",
      fontFamily: style.fontName?.family,
      fontStyle: style.fontName?.style,
      fontSize: roundFloat(style.fontSize, 4),
      lineHeight,
      letterSpacing,
    });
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
  const [paintStyles, textStyles] = await Promise.all([
    figma.getLocalPaintStylesAsync(),
    typeof figma.getLocalTextStylesAsync === "function"
      ? figma.getLocalTextStylesAsync()
      : Promise.resolve([]),
  ]);
  return buildExportedTokens(
    figma.variables,
    paintStyles,
    {
      format: params.format,
      modeName: params.modeName,
    },
    textStyles
  );
};
