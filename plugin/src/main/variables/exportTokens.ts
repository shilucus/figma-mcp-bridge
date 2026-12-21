import type { OperationInput } from "../registry";
import { readVariableCollections, type VariableReader } from "./collections";
import type { SerializedVariableValue } from "./values";

export type PaintStyleSource = Pick<PaintStyle, "id" | "name" | "paints">;

export type TokenExportOptions = {
  format?: "json" | "css";
  modeName?: string;
};

const toCssSlug = (raw: string): string => {
  const slug = raw
    .toLowerCase()
    .replace(/[/\s_]+/g, "-")
    .replace(/[^a-z0-9-]/g, "")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "");
  return `--${slug || "token"}`;
};

const formatChannel = (value: number): number =>
  Math.min(255, Math.max(0, Math.round(value * 255)));

const toCssColor = (r: number, g: number, b: number, a = 1): string => {
  const rr = formatChannel(r);
  const gg = formatChannel(g);
  const bb = formatChannel(b);
  return a < 1 ? `rgba(${rr}, ${gg}, ${bb}, ${Number(a.toFixed(3))})` : `rgb(${rr}, ${gg}, ${bb})`;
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

const formatCssValue = (
  value: SerializedVariableValue,
  cssNameById: Map<string, string>
): string | null => {
  if (isAliasValue(value)) {
    const target = cssNameById.get(value.id);
    if (target) return `var(${target})`;
    return value.aliasName ? `var(${toCssSlug(value.aliasName)})` : null;
  }
  if (isColorValue(value)) {
    return toCssColor(value.r, value.g, value.b, value.a);
  }
  if (typeof value === "number" || typeof value === "string" || typeof value === "boolean") {
    return String(value);
  }
  return null;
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
 * without a live Figma runtime. Resolves `VARIABLE_ALIAS` across all collections.
 */
export const buildExportedTokens = async (
  variables: VariableReader,
  paintStyles: readonly PaintStyleSource[],
  options: TokenExportOptions = {}
) => {
  const format = options.format ?? "json";
  const collections = await readVariableCollections(variables);

  const cssNameById = new Map<string, string>();
  for (const collection of collections) {
    for (const variable of collection.variables) {
      cssNameById.set(variable.id, toCssSlug(variable.name));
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
        const cssValue = formatCssValue(value, cssNameById);
        if (cssValue !== null) {
          lines.push(`  ${cssNameById.get(variable.id)!}: ${cssValue};`);
        }
      }
    }

    for (const style of paintStyles) {
      if (style.paints.length === 1 && style.paints[0].type === "SOLID") {
        const paint = style.paints[0];
        const alpha = paint.opacity ?? 1;
        lines.push(
          `  ${toCssSlug(style.name)}: ${toCssColor(paint.color.r, paint.color.g, paint.color.b, alpha)};`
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
        valuesByMode[modeNameById.get(modeId) ?? modeId] = value;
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
  if (Object.keys(styleTokens).length > 0) {
    tokens["_styles"] = { paint: styleTokens };
  }

  return { format: "json" as const, tokens };
};

export const exportTokens = async ({ params }: OperationInput<"export_tokens">) => {
  const paintStyles = await figma.getLocalPaintStylesAsync();
  return buildExportedTokens(figma.variables, paintStyles, {
    format: params.format,
    modeName: params.modeName,
  });
};
