import { serializeEffects } from "../appearance/effects";
import type { SerializedEffect } from "../appearance/effects";
import { serializePaints } from "../appearance/paints";
import type { SerializedPaint } from "../appearance/paints";
import {
  serializeComponentProperties,
  serializePropertyDefinitions,
} from "../components/serialize";
import type {
  SerializedComponentProperty,
  SerializedPropertyDefinition,
} from "../components/serialize";

type VariableRef = { id: string; name?: string };

/**
 * `SceneNode.boundVariables` holds one alias for plain node fields, an alias
 * per paint/effect/text range for `fills`, `strokes`, `effects` and text
 * fields, and a map of property name to alias for `componentProperties`.
 */
type SerializedBinding = VariableRef | VariableRef[] | Record<string, VariableRef>;

type SerializedVariableMode = { collection?: string; modeId: string; mode?: string };

// --- Serialized auto-layout ---
type SerializedFlexAutoLayout = {
  direction: "HORIZONTAL" | "VERTICAL";
  gap: number;
  primaryAxisAlign: string;
  counterAxisAlign: string;
  primaryAxisSizing: string;
  counterAxisSizing: string;
  wrap?: string;
  counterAxisSpacing?: number | null;
};

type SerializedGridTrack = {
  type?: string;
  value?: number;
};

type SerializedGridAutoLayout = {
  direction: "GRID";
  gridRowCount?: number;
  gridColumnCount?: number;
  gridRowGap?: number;
  gridColumnGap?: number;
  gridRowSizes?: SerializedGridTrack[];
  gridColumnSizes?: SerializedGridTrack[];
};

type SerializedAutoLayout = SerializedFlexAutoLayout | SerializedGridAutoLayout;

// --- Serialized styles ---
type SerializedStyles = {
  opacity?: number;
  blendMode?: string;
  visible?: boolean;
  isMask?: boolean;
  maskType?: string;
  fills?: SerializedPaint[] | "mixed";
  fillStyleId?: string | "mixed";
  fillStyleName?: string;
  strokes?: SerializedPaint[] | "mixed";
  strokeStyleId?: string | "mixed";
  strokeStyleName?: string;
  strokeWeight?: number | "mixed";
  strokeWeights?: { top: number; right: number; bottom: number; left: number };
  strokeAlign?: string;
  dashPattern?: number[];
  effects?: SerializedEffect[];
  cornerRadius?: number | "mixed";
  cornerRadii?: {
    topLeft: number;
    topRight: number;
    bottomRight: number;
    bottomLeft: number;
  };
  cornerSmoothing?: number;
  autoLayout?: SerializedAutoLayout;
  padding?: { top: number; right: number; bottom: number; left: number };
  /** Flex child sizing and placement properties (emitted when present/non-default). */
  layoutSizingHorizontal?: string;
  layoutSizingVertical?: string;
  layoutGrow?: number;
  layoutAlign?: string;
  layoutPositioning?: string;
  minWidth?: number;
  maxWidth?: number;
  minHeight?: number;
  maxHeight?: number;
  strokesIncludedInLayout?: boolean;
  overflowDirection?: string;
  clipsContent?: boolean;
  rotation?: number;
  constraints?: { horizontal: string; vertical: string };
  textStyleId?: string | "mixed";
  textStyleName?: string;
  textCase?: string | "mixed";
  textTruncation?: string;
  maxLines?: number;
  paragraphSpacing?: number;
  effectStyleId?: string;
  effectStyleName?: string;
  gridStyleId?: string;
  boundVariables?: Record<string, SerializedBinding>;
  explicitVariableModes?: Record<string, SerializedVariableMode>;
  componentPropertyReferences?: Record<string, string>;
};

export type SerializedTextSegment = {
  start: number;
  end: number;
  characters: string;
  fontSize?: number | "mixed";
  fontFamily?: string;
  fontStyle?: string;
  fontWeight?: number | "mixed";
  textDecoration?: string | "mixed";
  textCase?: string;
  fills?: SerializedPaint[] | "mixed";
  lineHeight?: { value?: number; unit: string } | "mixed";
  letterSpacing?: { value: number; unit: string } | "mixed";
};

type SerializedBounds = {
  x: number;
  y: number;
  width: number;
  height: number;
};

export type SerializedNode = {
  id: string;
  name: string;
  type: string;
  bounds?: SerializedBounds;
  characters?: string;
  textSegments?: SerializedTextSegment[];
  annotations?: readonly Annotation[];
  styles?: SerializedStyles;
  description?: string;
  componentPropertyDefinitions?: Record<string, SerializedPropertyDefinition>;
  componentPropertyDefinitionsError?: string;
  variantProperties?: Record<string, string>;
  variantPropertiesError?: string;
  mainComponentId?: string;
  componentProperties?: Record<string, SerializedComponentProperty>;
  componentPropertiesError?: string;
  children?: SerializedNode[];
  childCount?: number;
};

/** Variable, collection, and style lookups, cached for one serialization request. */
export type SerializeContext = {
  variable(id: string): Promise<VariableRef>;
  collection(id: string): Promise<VariableCollection | null>;
  style(id: string): Promise<string | undefined>;
};

export const roundNumber = (value: number, decimals = 2): number => {
  if (!Number.isFinite(value)) return value;
  const rounded = Number(value.toFixed(decimals));
  return rounded === 0 ? 0 : rounded;
};

const cached = <T>(load: (id: string) => Promise<T>): ((id: string) => Promise<T>) => {
  const cache = new Map<string, Promise<T>>();
  return (id) => {
    let result = cache.get(id);
    if (!result) {
      result = load(id);
      cache.set(id, result);
    }
    return result;
  };
};

export const createSerializeContext = (): SerializeContext => ({
  // Library variables that are not imported resolve to null; keep their id.
  variable: cached((id) =>
    typeof figma?.variables?.getVariableByIdAsync === "function"
      ? figma.variables.getVariableByIdAsync(id).then(
          (variable): VariableRef => (variable ? { id, name: variable.name } : { id }),
          (): VariableRef => ({ id })
        )
      : Promise.resolve({ id })
  ),
  collection: cached((id) =>
    typeof figma?.variables?.getVariableCollectionByIdAsync === "function"
      ? figma.variables.getVariableCollectionByIdAsync(id).catch(() => null)
      : Promise.resolve(null)
  ),
  style: cached((id) =>
    typeof figma?.getStyleByIdAsync === "function"
      ? figma.getStyleByIdAsync(id).then(
          (style) => style?.name,
          () => undefined
        )
      : Promise.resolve(undefined)
  ),
});

/** Reads `instance.componentProperties` without letting broken component sets crash traversal. */
export const safeReadComponentProperties = (
  node: InstanceNode
): Pick<SerializedNode, "componentProperties" | "componentPropertiesError"> => {
  try {
    return {
      componentProperties: serializeComponentProperties(node.componentProperties),
    };
  } catch (err) {
    return {
      componentPropertiesError: err instanceof Error ? err.message : String(err),
    };
  }
};

/** Reads `componentPropertyDefinitions` safely for standalone components and component sets. */
export const safeReadPropertyDefinitions = (
  node: ComponentSetNode | ComponentNode
): Pick<SerializedNode, "componentPropertyDefinitions" | "componentPropertyDefinitionsError"> => {
  try {
    return {
      componentPropertyDefinitions: serializePropertyDefinitions(node.componentPropertyDefinitions),
    };
  } catch (err) {
    return {
      componentPropertyDefinitionsError: err instanceof Error ? err.message : String(err),
    };
  }
};

/** Reads `component.variantProperties` safely so broken component sets cannot crash traversal. */
export const safeReadVariantProperties = (
  node: ComponentNode
): Pick<SerializedNode, "variantProperties" | "variantPropertiesError"> => {
  try {
    return node.variantProperties ? { variantProperties: node.variantProperties } : {};
  } catch (err) {
    return {
      variantPropertiesError: err instanceof Error ? err.message : String(err),
    };
  }
};

const isVariableAlias = (value: unknown): value is VariableAlias =>
  typeof value === "object" && value !== null && "type" in value && value.type === "VARIABLE_ALIAS";

const serializeBinding = async (
  value: unknown,
  context: SerializeContext
): Promise<SerializedBinding | undefined> => {
  if (isVariableAlias(value)) return context.variable(value.id);
  if (Array.isArray(value)) {
    const aliases = value.filter(isVariableAlias);
    return aliases.length > 0
      ? Promise.all(aliases.map((alias) => context.variable(alias.id)))
      : undefined;
  }
  if (typeof value === "object" && value !== null) {
    const properties = Object.entries(value).filter((entry): entry is [string, VariableAlias] =>
      isVariableAlias(entry[1])
    );
    if (properties.length === 0) return undefined;
    return Object.fromEntries(
      await Promise.all(
        properties.map(async ([name, alias]) => [name, await context.variable(alias.id)] as const)
      )
    );
  }
  return undefined;
};

const serializeBoundVariables = async (
  node: SerializableNode,
  context: SerializeContext
): Promise<Record<string, SerializedBinding> | undefined> => {
  if (!("boundVariables" in node) || !node.boundVariables) return undefined;
  const entries = await Promise.all(
    Object.entries(node.boundVariables).map(
      async ([field, value]: [string, unknown]) =>
        [field, await serializeBinding(value, context)] as const
    )
  );
  const bound = entries.filter(
    (entry): entry is readonly [string, SerializedBinding] => entry[1] !== undefined
  );
  return bound.length > 0 ? Object.fromEntries(bound) : undefined;
};

const serializeExplicitModes = async (
  node: SerializableNode,
  context: SerializeContext
): Promise<Record<string, SerializedVariableMode> | undefined> => {
  if (!("explicitVariableModes" in node)) return undefined;
  const modes = Object.entries(node.explicitVariableModes);
  if (modes.length === 0) return undefined;
  return Object.fromEntries(
    await Promise.all(
      modes.map(async ([collectionId, modeId]) => {
        const collection = await context.collection(collectionId);
        const mode = collection?.modes.find((candidate) => candidate.modeId === modeId)?.name;
        return [collectionId, { collection: collection?.name, modeId, mode }] as const;
      })
    )
  );
};

/** Style links, resolved style names, variable bindings, modes and property references. */
const serializeDesignSystemStyles = async (
  node: SerializableNode,
  context: SerializeContext
): Promise<SerializedStyles> => {
  const styles: SerializedStyles = {};
  if ("fillStyleId" in node && typeof node.fillStyleId === "string" && node.fillStyleId !== "") {
    const fillStyleName = await context.style(node.fillStyleId);
    if (fillStyleName) styles.fillStyleName = fillStyleName;
  }
  if (
    "strokeStyleId" in node &&
    typeof node.strokeStyleId === "string" &&
    node.strokeStyleId !== ""
  ) {
    const strokeStyleName = await context.style(node.strokeStyleId);
    if (strokeStyleName) styles.strokeStyleName = strokeStyleName;
  }
  if ("textStyleId" in node && node.textStyleId !== "") {
    if (isMixed(node.textStyleId)) {
      styles.textStyleId = "mixed";
    } else {
      styles.textStyleId = node.textStyleId;
      const textStyleName = await context.style(node.textStyleId);
      if (textStyleName) styles.textStyleName = textStyleName;
    }
  }
  if ("effectStyleId" in node && node.effectStyleId !== "") {
    styles.effectStyleId = node.effectStyleId;
    const effectStyleName = await context.style(node.effectStyleId);
    if (effectStyleName) styles.effectStyleName = effectStyleName;
  }
  if ("gridStyleId" in node && node.gridStyleId !== "") {
    styles.gridStyleId = node.gridStyleId;
  }
  const boundVariables = await serializeBoundVariables(node, context);
  if (boundVariables) {
    styles.boundVariables = boundVariables;
  }
  const explicitVariableModes = await serializeExplicitModes(node, context);
  if (explicitVariableModes) {
    styles.explicitVariableModes = explicitVariableModes;
  }
  if ("componentPropertyReferences" in node && node.componentPropertyReferences) {
    const references = Object.entries(node.componentPropertyReferences).filter(
      (entry): entry is [string, string] => typeof entry[1] === "string"
    );
    if (references.length > 0) {
      styles.componentPropertyReferences = Object.fromEntries(references);
    }
  }
  return styles;
};

/**
 * Figma throws when reading `componentPropertyDefinitions` on a variant, or when
 * reading `componentProperties` / `variantProperties` on nodes whose component set has errors.
 */
const serializeComponentData = async (node: SerializableNode): Promise<Partial<SerializedNode>> => {
  switch (node.type) {
    case "COMPONENT_SET":
      return {
        description: node.description || undefined,
        ...safeReadPropertyDefinitions(node),
      };
    case "COMPONENT": {
      const isVariant = node.parent?.type === "COMPONENT_SET";
      return {
        description: node.description || undefined,
        ...safeReadVariantProperties(node),
        ...(isVariant ? {} : safeReadPropertyDefinitions(node)),
      };
    }
    case "INSTANCE": {
      // `mainComponent` is write-only under `documentAccess: "dynamic-page"`.
      const mainComponent = await node.getMainComponentAsync().catch(() => null);
      return {
        mainComponentId: mainComponent?.id,
        ...safeReadComponentProperties(node),
      };
    }
    default:
      return {};
  }
};

/** Reads non-empty Dev Mode / designer annotations without adding overhead to unannotated nodes. */
export const readNodeAnnotations = (node: SerializableNode): readonly Annotation[] | undefined => {
  if ("annotations" in node && Array.isArray(node.annotations) && node.annotations.length > 0) {
    return node.annotations;
  }
  return undefined;
};

const isMixed = (value: unknown): value is symbol => typeof value === "symbol";

const serializeLineHeight = (lineHeight: LineHeight | symbol) => {
  if (isMixed(lineHeight)) return "mixed";
  if ("value" in lineHeight) {
    return { value: roundNumber(lineHeight.value, 4), unit: lineHeight.unit };
  }
  return { unit: lineHeight.unit };
};

const serializeLetterSpacing = (letterSpacing: LetterSpacing | symbol) => {
  if (isMixed(letterSpacing)) return "mixed";
  return { value: roundNumber(letterSpacing.value, 4), unit: letterSpacing.unit };
};

const getBounds = (node: SerializableNode): SerializedBounds | undefined => {
  if ("x" in node && "y" in node && "width" in node && "height" in node) {
    return {
      x: roundNumber(node.x, 2),
      y: roundNumber(node.y, 2),
      width: roundNumber(node.width, 2),
      height: roundNumber(node.height, 2),
    };
  }
  return undefined;
};

const serializeGridTracks = (tracks: unknown): SerializedGridTrack[] | undefined => {
  if (!Array.isArray(tracks) || tracks.length === 0) return undefined;
  return tracks.map((track) => {
    const t = track as { type?: unknown; value?: unknown };
    return {
      ...(typeof t.type === "string" ? { type: t.type } : {}),
      ...(typeof t.value === "number" ? { value: roundNumber(t.value, 2) } : {}),
    };
  });
};

const serializeTextSegments = (node: TextNode): SerializedTextSegment[] | undefined => {
  if (typeof node.getStyledTextSegments !== "function") return undefined;
  try {
    const segments = node.getStyledTextSegments([
      "fontName",
      "fontSize",
      "fontWeight",
      "fills",
      "lineHeight",
      "letterSpacing",
      "textDecoration",
      "textCase",
    ]);
    return segments.map((seg) => ({
      start: seg.start,
      end: seg.end,
      characters: seg.characters,
      fontSize: roundNumber(seg.fontSize, 4),
      fontFamily: seg.fontName?.family,
      fontStyle: seg.fontName?.style,
      fontWeight: seg.fontWeight,
      textDecoration: seg.textDecoration,
      ...(seg.textCase && seg.textCase !== "ORIGINAL" ? { textCase: seg.textCase } : {}),
      fills: serializePaints(seg.fills),
      lineHeight: serializeLineHeight(seg.lineHeight),
      letterSpacing: serializeLetterSpacing(seg.letterSpacing),
    }));
  } catch {
    return undefined;
  }
};

const compactStyles = (styles: SerializedStyles): SerializedStyles => {
  const out: Record<string, unknown> = { ...styles };
  if (out.opacity === 1) delete out.opacity;
  if (out.blendMode === "PASS_THROUGH" || out.blendMode === "NORMAL") delete out.blendMode;
  if (out.visible === true) delete out.visible;
  if (Array.isArray(out.fills) && out.fills.length === 0) delete out.fills;
  if (Array.isArray(out.strokes) && out.strokes.length === 0) {
    delete out.strokes;
    delete out.strokeWeight;
    delete out.strokeWeights;
    delete out.strokeAlign;
    if (out.boundVariables && typeof out.boundVariables === "object") {
      const bv = { ...(out.boundVariables as Record<string, SerializedBinding>) };
      if ("strokes" in bv) {
        delete bv.strokes;
        if (Object.keys(bv).length === 0) {
          delete out.boundVariables;
        } else {
          out.boundVariables = bv;
        }
      }
    }
  }
  if (out.cornerRadius === 0 && !out.cornerRadii) delete out.cornerRadius;
  if (out.clipsContent === false) delete out.clipsContent;
  if (
    out.constraints &&
    typeof out.constraints === "object" &&
    (out.constraints as { horizontal?: string; vertical?: string }).horizontal === "MIN" &&
    (out.constraints as { horizontal?: string; vertical?: string }).vertical === "MIN"
  ) {
    delete out.constraints;
  }
  if (out.layoutSizingHorizontal === "FIXED") delete out.layoutSizingHorizontal;
  if (out.layoutSizingVertical === "FIXED") delete out.layoutSizingVertical;
  if (out.autoLayout && typeof out.autoLayout === "object") {
    const al = { ...(out.autoLayout as SerializedAutoLayout) };
    if (al.direction !== "GRID" && al.wrap === "NO_WRAP") {
      delete al.wrap;
      if (
        al.counterAxisSpacing === 0 ||
        al.counterAxisSpacing === null ||
        al.counterAxisSpacing === undefined
      ) {
        delete al.counterAxisSpacing;
      }
    }
    out.autoLayout = al;
  }
  if (out.textDecoration === "NONE") delete out.textDecoration;
  if (
    out.lineHeight &&
    typeof out.lineHeight === "object" &&
    (out.lineHeight as { unit?: string }).unit === "AUTO"
  ) {
    delete out.lineHeight;
  }
  if (
    out.letterSpacing &&
    typeof out.letterSpacing === "object" &&
    (out.letterSpacing as { value?: number }).value === 0
  ) {
    delete out.letterSpacing;
  }
  // Drop redundant style IDs in compact mode once the human-readable name is resolved.
  if (typeof out.fillStyleName === "string" && out.fillStyleName) delete out.fillStyleId;
  if (typeof out.strokeStyleName === "string" && out.strokeStyleName) delete out.strokeStyleId;
  if (typeof out.textStyleName === "string" && out.textStyleName) delete out.textStyleId;
  if (typeof out.effectStyleName === "string" && out.effectStyleName) delete out.effectStyleId;
  return out as SerializedStyles;
};

const serializeText = (node: TextNode, base: SerializedNode, options: SerializeOptions = {}) => {
  let fontFamily: string | undefined;
  let fontStyle: string | undefined;
  if (typeof node.fontName === "symbol") {
    fontFamily = "mixed";
    fontStyle = "mixed";
  } else if (node.fontName) {
    fontFamily = node.fontName.family;
    fontStyle = node.fontName.style;
  }
  const mergedStyles: SerializedStyles = {
    ...base.styles,
    fontSize: isMixed(node.fontSize) ? "mixed" : roundNumber(node.fontSize, 4),
    fontFamily,
    fontStyle,
    fontWeight: isMixed(node.fontWeight) ? "mixed" : node.fontWeight,
    textDecoration: isMixed(node.textDecoration) ? "mixed" : node.textDecoration,
    lineHeight: serializeLineHeight(node.lineHeight),
    letterSpacing: serializeLetterSpacing(node.letterSpacing),
    textAlignHorizontal: isMixed(node.textAlignHorizontal) ? "mixed" : node.textAlignHorizontal,
    textAlignVertical: isMixed(node.textAlignVertical) ? "mixed" : node.textAlignVertical,
    textAutoResize: node.textAutoResize,
    ...("textCase" in node &&
    (isMixed(node.textCase) || (node.textCase && node.textCase !== "ORIGINAL"))
      ? { textCase: isMixed(node.textCase) ? "mixed" : node.textCase }
      : {}),
    ...("textTruncation" in node && node.textTruncation && node.textTruncation !== "DISABLED"
      ? { textTruncation: node.textTruncation }
      : {}),
    ...("maxLines" in node && typeof node.maxLines === "number" ? { maxLines: node.maxLines } : {}),
    ...("paragraphSpacing" in node &&
    typeof node.paragraphSpacing === "number" &&
    roundNumber(node.paragraphSpacing, 2) !== 0
      ? { paragraphSpacing: roundNumber(node.paragraphSpacing, 2) }
      : {}),
  } as SerializedStyles;
  const hasMixedStyle =
    isMixed(node.fontName) ||
    isMixed(node.fontSize) ||
    isMixed(node.fontWeight) ||
    isMixed(node.fills) ||
    isMixed(node.lineHeight) ||
    isMixed(node.letterSpacing) ||
    isMixed(node.textDecoration) ||
    ("textCase" in node && isMixed(node.textCase)) ||
    ("textStyleId" in node && isMixed(node.textStyleId));
  const shouldEmitSegments =
    options.includeTextSegments === true ||
    (options.includeTextSegments === "auto" && hasMixedStyle);
  const textSegments = shouldEmitSegments ? serializeTextSegments(node) : undefined;
  const finalStyles = options.compact ? compactStyles(mergedStyles) : mergedStyles;
  const result: SerializedNode = {
    ...base,
    characters: node.characters,
    ...(textSegments ? { textSegments } : {}),
  };
  if (options.compact && Object.keys(finalStyles).length === 0) {
    delete result.styles;
  } else {
    result.styles = finalStyles;
  }
  return result;
};

const serializeStyles = (node: SerializableNode): SerializedStyles => {
  const styles: SerializedStyles = {};

  if ("opacity" in node) {
    styles.opacity = roundNumber(node.opacity as number, 4);
  }
  if ("blendMode" in node) {
    styles.blendMode = node.blendMode as string;
  }
  if ("visible" in node) {
    styles.visible = node.visible;
  }
  if ("isMask" in node && node.isMask === true) {
    styles.isMask = true;
    if ("maskType" in node && node.maskType) {
      styles.maskType = node.maskType as string;
    }
  }

  if ("fills" in node) {
    styles.fills = serializePaints(node.fills);
  }
  if ("strokes" in node) {
    styles.strokes = serializePaints(node.strokes);
  }
  if ("fillStyleId" in node && node.fillStyleId !== "") {
    styles.fillStyleId = isMixed(node.fillStyleId) ? "mixed" : node.fillStyleId;
  }
  if ("strokeStyleId" in node && node.strokeStyleId !== "") {
    styles.strokeStyleId = isMixed(node.strokeStyleId) ? "mixed" : node.strokeStyleId;
  }
  if ("strokeWeight" in node) {
    styles.strokeWeight = isMixed(node.strokeWeight)
      ? "mixed"
      : roundNumber(node.strokeWeight as number, 2);
  }
  if (styles.strokeWeight === "mixed" && "strokeTopWeight" in node) {
    const n = node as unknown as {
      strokeTopWeight?: number;
      strokeRightWeight?: number;
      strokeBottomWeight?: number;
      strokeLeftWeight?: number;
    };
    if (
      typeof n.strokeTopWeight === "number" &&
      typeof n.strokeRightWeight === "number" &&
      typeof n.strokeBottomWeight === "number" &&
      typeof n.strokeLeftWeight === "number"
    ) {
      styles.strokeWeights = {
        top: roundNumber(n.strokeTopWeight, 2),
        right: roundNumber(n.strokeRightWeight, 2),
        bottom: roundNumber(n.strokeBottomWeight, 2),
        left: roundNumber(n.strokeLeftWeight, 2),
      };
    }
  }
  if ("strokeAlign" in node) {
    styles.strokeAlign = node.strokeAlign as string;
  }
  if ("dashPattern" in node) {
    const pattern = node.dashPattern as readonly number[];
    if (pattern.length > 0) {
      styles.dashPattern = [...pattern];
    }
  }

  if ("effects" in node) {
    const effects = node.effects as readonly Effect[];
    if (effects.length > 0) {
      styles.effects = serializeEffects(effects);
    }
  }

  if ("cornerRadius" in node) {
    styles.cornerRadius = isMixed(node.cornerRadius)
      ? "mixed"
      : roundNumber(node.cornerRadius as number, 2);
  }
  if ("topLeftRadius" in node) {
    const tl = roundNumber(node.topLeftRadius as number, 2);
    const tr = roundNumber(node.topRightRadius as number, 2);
    const br = roundNumber(node.bottomRightRadius as number, 2);
    const bl = roundNumber(node.bottomLeftRadius as number, 2);
    if (tl !== tr || tr !== br || br !== bl) {
      styles.cornerRadii = {
        topLeft: tl,
        topRight: tr,
        bottomRight: br,
        bottomLeft: bl,
      };
    }
  }
  if ("cornerSmoothing" in node) {
    const smoothing = roundNumber(node.cornerSmoothing as number, 4);
    if (smoothing > 0) {
      styles.cornerSmoothing = smoothing;
    }
  }

  if ("layoutMode" in node) {
    const mode = node.layoutMode as string;
    if (mode === "GRID") {
      const gridNode = node as unknown as Record<string, unknown>;
      const gridAutoLayout: SerializedGridAutoLayout = {
        direction: "GRID",
        ...(typeof gridNode.gridRowCount === "number"
          ? { gridRowCount: gridNode.gridRowCount }
          : {}),
        ...(typeof gridNode.gridColumnCount === "number"
          ? { gridColumnCount: gridNode.gridColumnCount }
          : {}),
        ...(typeof gridNode.gridRowGap === "number"
          ? { gridRowGap: roundNumber(gridNode.gridRowGap, 2) }
          : {}),
        ...(typeof gridNode.gridColumnGap === "number"
          ? { gridColumnGap: roundNumber(gridNode.gridColumnGap, 2) }
          : {}),
      };
      const rowSizes = serializeGridTracks(gridNode.gridRowSizes);
      if (rowSizes) gridAutoLayout.gridRowSizes = rowSizes;
      const colSizes = serializeGridTracks(gridNode.gridColumnSizes);
      if (colSizes) gridAutoLayout.gridColumnSizes = colSizes;
      styles.autoLayout = gridAutoLayout;
    } else if (mode !== "NONE") {
      styles.autoLayout = {
        direction: mode as "HORIZONTAL" | "VERTICAL",
        gap: roundNumber((node as FrameNode).itemSpacing, 2),
        primaryAxisAlign: (node as FrameNode).primaryAxisAlignItems as string,
        counterAxisAlign: (node as FrameNode).counterAxisAlignItems as string,
        primaryAxisSizing: (node as FrameNode).primaryAxisSizingMode as string,
        counterAxisSizing: (node as FrameNode).counterAxisSizingMode as string,
        wrap: "layoutWrap" in node ? (node.layoutWrap as string) : undefined,
        counterAxisSpacing:
          "counterAxisSpacing" in node && typeof node.counterAxisSpacing === "number"
            ? roundNumber(node.counterAxisSpacing, 2)
            : undefined,
      };
    }
  }

  if ("paddingLeft" in node) {
    const top = roundNumber(node.paddingTop as number, 2);
    const right = roundNumber(node.paddingRight as number, 2);
    const bottom = roundNumber(node.paddingBottom as number, 2);
    const left = roundNumber(node.paddingLeft as number, 2);
    if (top > 0 || right > 0 || bottom > 0 || left > 0) {
      styles.padding = { top, right, bottom, left };
    }
  }

  if ("layoutSizingHorizontal" in node) {
    styles.layoutSizingHorizontal = node.layoutSizingHorizontal as string;
  }
  if ("layoutSizingVertical" in node) {
    styles.layoutSizingVertical = node.layoutSizingVertical as string;
  }
  if ("layoutGrow" in node && (node.layoutGrow as number) !== 0) {
    styles.layoutGrow = node.layoutGrow as number;
  }
  if ("layoutAlign" in node && (node.layoutAlign as string) !== "INHERIT") {
    styles.layoutAlign = node.layoutAlign as string;
  }
  if ("layoutPositioning" in node && (node.layoutPositioning as string) !== "AUTO") {
    styles.layoutPositioning = node.layoutPositioning as string;
  }
  if ("minWidth" in node && typeof node.minWidth === "number") {
    styles.minWidth = roundNumber(node.minWidth, 2);
  }
  if ("maxWidth" in node && typeof node.maxWidth === "number") {
    styles.maxWidth = roundNumber(node.maxWidth, 2);
  }
  if ("minHeight" in node && typeof node.minHeight === "number") {
    styles.minHeight = roundNumber(node.minHeight, 2);
  }
  if ("maxHeight" in node && typeof node.maxHeight === "number") {
    styles.maxHeight = roundNumber(node.maxHeight, 2);
  }
  if ("strokesIncludedInLayout" in node && node.strokesIncludedInLayout === true) {
    styles.strokesIncludedInLayout = true;
  }
  if ("overflowDirection" in node && node.overflowDirection && node.overflowDirection !== "NONE") {
    styles.overflowDirection = node.overflowDirection as string;
  }

  if ("clipsContent" in node) {
    styles.clipsContent = node.clipsContent as boolean;
  }
  if ("rotation" in node) {
    const rotation = roundNumber(node.rotation as number, 2);
    if (Math.abs(rotation) >= 0.01) {
      styles.rotation = rotation;
    }
  }
  if ("constraints" in node) {
    const c = node.constraints as Constraints;
    styles.constraints = { horizontal: c.horizontal, vertical: c.vertical };
  }

  return styles;
};

/**
 * `serializeNode` is also called with the current page (get_document,
 * get_design_context), which shares the id/name/type/children surface it reads.
 * Every property beyond that is read behind an `in` check.
 */
export type SerializableNode = SceneNode | PageNode;

export type SerializeOptions = {
  /** Include children whose `visible` property is `false` (default false). */
  includeHidden?: boolean;
  /** Strip unchanged default style fields to reduce payload size (default false). */
  compact?: boolean;
  /** Include styled text segments on TEXT nodes when available (default false; 'auto' emits only for mixed styles). */
  includeTextSegments?: boolean | "auto";
};

/** Computes combined node styles (including resolved style names & bindings), reused by dedupe. */
export const serializeNodeStyles = async (
  node: SerializableNode,
  context: SerializeContext,
  options: SerializeOptions = {}
): Promise<SerializedStyles> => {
  const combined: SerializedStyles = {
    ...serializeStyles(node),
    ...(await serializeDesignSystemStyles(node, context)),
  };
  return options.compact ? compactStyles(combined) : combined;
};

const serializeTree = async (
  node: SerializableNode,
  context: SerializeContext,
  remainingDepth: number,
  options: SerializeOptions = {}
): Promise<SerializedNode> => {
  const styles = await serializeNodeStyles(node, context, options);
  const annotations = readNodeAnnotations(node);
  const base: SerializedNode = {
    id: node.id,
    name: node.name,
    type: node.type,
    bounds: getBounds(node),
    ...(annotations ? { annotations } : {}),
    ...(await serializeComponentData(node)),
  };
  if (!options.compact || Object.keys(styles).length > 0) {
    base.styles = styles;
  }

  // Handle Figma TEXT nodes and FigJam STICKY / SHAPE_WITH_TEXT nodes (which
  // expose their label through a `.text` sublayer).
  if (node.type === "TEXT") {
    return serializeText(node, base, options);
  }
  if ((node.type === "STICKY" || node.type === "SHAPE_WITH_TEXT") && "text" in node) {
    try {
      const textNode = node.text;
      return {
        ...base,
        characters: textNode.characters,
      };
    } catch {
      // text sub-node may not be accessible
    }
  }

  if ("children" in node) {
    const children = options.includeHidden
      ? node.children
      : node.children.filter((child) => child.visible !== false);
    if (remainingDepth <= 0) {
      return { ...base, childCount: children.length };
    }
    return {
      ...base,
      children: await Promise.all(
        children.map((child) => serializeTree(child, context, remainingDepth - 1, options))
      ),
    };
  }

  return base;
};

export const serializeNode = (
  node: SerializableNode,
  context: SerializeContext = createSerializeContext(),
  options: SerializeOptions = {}
): Promise<SerializedNode> => serializeTree(node, context, Infinity, options);

/**
 * Like `serializeNode`, but stops `maxDepth` levels below `node`, reporting how
 * many children were left out.
 */
export const serializeWithDepth = (
  node: SerializableNode,
  maxDepth: number,
  context: SerializeContext = createSerializeContext(),
  options: SerializeOptions = {}
): Promise<SerializedNode> => serializeTree(node, context, maxDepth, options);
