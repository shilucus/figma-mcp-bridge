import { serializeEffects } from "../appearance/effects";
import { serializePaints } from "../appearance/paints";
import {
  readNodeAnnotations,
  roundNumber,
  safeReadComponentProperties,
  serializeNodeStyles,
  serializeWithDepth,
  type SerializableNode,
  type SerializeContext,
  type SerializeOptions,
  type SerializedNode,
} from "./serializeNode";

export type StyleRefMap = {
  styles: Record<string, unknown>;
};

export type DeduplicatedStylesResult = {
  nodes: SerializedNode[];
  componentDefs?: Record<string, SerializedNode>;
  globalVars?: StyleRefMap;
};

const isMixedValue = (value: unknown): value is symbol => typeof value === "symbol";

const DEDUPED_STYLE_FIELDS = [
  "fills",
  "strokes",
  "effects",
  "autoLayout",
  "padding",
  "constraints",
] as const;
type DedupedStyleField = (typeof DEDUPED_STYLE_FIELDS)[number];

const isDedupableValue = (field: DedupedStyleField, value: unknown): boolean => {
  if (field === "fills" || field === "strokes" || field === "effects") {
    return Array.isArray(value) && value.length > 0;
  }
  return typeof value === "object" && value !== null && !Array.isArray(value);
};

/**
 * Extracts repeated `styles.fills`, `styles.strokes`, `styles.effects`,
 * `styles.autoLayout`, `styles.padding`, and `styles.constraints` values into
 * a shared `globalVars.styles` lookup table keyed by short ids (`s1`, `s2`, ...)
 * across context nodes, `componentDefs`, and instance `overrides`.
 */
export const deduplicateStyles = (
  nodes: SerializedNode[],
  componentDefs?: Record<string, SerializedNode>
): DeduplicatedStylesResult => {
  const counts = new Map<string, number>();
  const rawJsonByKey = new Map<string, string>();

  const countStyleRecord = (styles: Record<string, unknown> | undefined) => {
    if (!styles) return;
    for (const field of DEDUPED_STYLE_FIELDS) {
      const value = styles[field];
      if (!isDedupableValue(field, value)) continue;
      const rawJson = JSON.stringify(value);
      const key = `${field}:${rawJson}`;
      counts.set(key, (counts.get(key) ?? 0) + 1);
      if (!rawJsonByKey.has(key)) {
        rawJsonByKey.set(key, rawJson);
      }
    }
  };

  const countWalk = (node: SerializedNode) => {
    countStyleRecord(node.styles as Record<string, unknown> | undefined);
    const overrides = (node as CompactInstanceNode).overrides;
    if (Array.isArray(overrides)) {
      for (const override of overrides) {
        countStyleRecord(override as unknown as Record<string, unknown>);
        countStyleRecord(override.styles as Record<string, unknown> | undefined);
        if (Array.isArray(override.children)) {
          for (const child of override.children) countWalk(child);
        }
      }
    }
    if (Array.isArray(node.children)) {
      for (const child of node.children) countWalk(child);
    }
  };

  for (const node of nodes) countWalk(node);
  if (componentDefs) {
    for (const def of Object.values(componentDefs)) countWalk(def);
  }

  let nextId = 0;
  const keyToRef = new Map<string, string>();
  const refs: Record<string, unknown> = {};
  for (const [key, count] of counts) {
    if (count > 1) {
      const ref = `s${++nextId}`;
      keyToRef.set(key, ref);
      refs[ref] = JSON.parse(rawJsonByKey.get(key)!);
    }
  }

  if (keyToRef.size === 0) {
    return {
      nodes,
      ...(componentDefs ? { componentDefs } : {}),
    };
  }

  const replaceStyleRecord = (
    stylesRecord: Record<string, unknown> | undefined
  ): { record: Record<string, unknown> | undefined; changed: boolean } => {
    if (!stylesRecord) return { record: stylesRecord, changed: false };
    let changed = false;
    const clone: Record<string, unknown> = { ...stylesRecord };
    for (const field of DEDUPED_STYLE_FIELDS) {
      const value = stylesRecord[field];
      if (!isDedupableValue(field, value)) continue;
      const ref = keyToRef.get(`${field}:${JSON.stringify(value)}`);
      if (ref) {
        clone[field] = ref;
        changed = true;
      }
    }
    return changed ? { record: clone, changed: true } : { record: stylesRecord, changed: false };
  };

  const replaceWalk = (node: SerializedNode): SerializedNode => {
    const stylesResult = replaceStyleRecord(node.styles as Record<string, unknown> | undefined);
    const updatedStyles = stylesResult.changed
      ? (stylesResult.record as SerializedNode["styles"])
      : node.styles;

    const overrides = (node as CompactInstanceNode).overrides;
    let updatedOverrides: InstanceOverride[] | undefined;
    let overridesChanged = false;
    if (Array.isArray(overrides)) {
      updatedOverrides = overrides.map((override) => {
        const topResult = replaceStyleRecord(override as unknown as Record<string, unknown>);
        const nestedStylesResult = replaceStyleRecord(
          override.styles as Record<string, unknown> | undefined
        );
        const updatedOvChildren = Array.isArray(override.children)
          ? override.children.map(replaceWalk)
          : undefined;
        const ovChildrenChanged =
          updatedOvChildren !== undefined &&
          updatedOvChildren.some((c, idx) => c !== override.children![idx]);
        if (!topResult.changed && !nestedStylesResult.changed && !ovChildrenChanged) {
          return override;
        }
        overridesChanged = true;
        return {
          ...(topResult.record as InstanceOverride),
          ...(nestedStylesResult.changed
            ? { styles: nestedStylesResult.record as SerializedNode["styles"] }
            : {}),
          ...(updatedOvChildren !== undefined ? { children: updatedOvChildren } : {}),
        };
      });
    }

    const updatedChildren = Array.isArray(node.children)
      ? node.children.map(replaceWalk)
      : undefined;
    const childrenChanged =
      updatedChildren !== undefined && updatedChildren.some((c, idx) => c !== node.children![idx]);

    if (updatedStyles === node.styles && !childrenChanged && !overridesChanged) {
      return node;
    }
    return {
      ...node,
      styles: updatedStyles,
      ...(updatedChildren !== undefined ? { children: updatedChildren } : {}),
      ...(updatedOverrides !== undefined && overridesChanged
        ? { overrides: updatedOverrides }
        : {}),
    };
  };

  const updatedDefs = componentDefs
    ? Object.fromEntries(Object.entries(componentDefs).map(([id, def]) => [id, replaceWalk(def)]))
    : undefined;

  return {
    nodes: nodes.map(replaceWalk),
    ...(updatedDefs ? { componentDefs: updatedDefs } : {}),
    globalVars: { styles: refs },
  };
};

export type InstanceOverride = {
  id: string;
  name: string;
  type: string;
  bounds?: SerializedNode["bounds"];
  styles?: SerializedNode["styles"];
  characters?: string;
  textSegments?: SerializedNode["textSegments"];
  visible?: boolean;
  opacity?: number;
  fills?: unknown;
  strokes?: unknown;
  effects?: unknown;
  annotations?: readonly Annotation[];
  mainComponentId?: string | null;
  componentProperties?: SerializedNode["componentProperties"];
  componentPropertiesError?: string;
  children?: SerializedNode[];
  childCount?: number;
};

export type CompactInstanceNode = Omit<SerializedNode, "children"> & {
  overrides?: InstanceOverride[];
};

const EXTRA_OVERRIDE_STYLE_KEYS = [
  "boundVariables",
  "explicitVariableModes",
  "fillStyleId",
  "fillStyleName",
  "strokeStyleId",
  "strokeStyleName",
  "textStyleId",
  "textStyleName",
  "effectStyleId",
  "effectStyleName",
  "blendMode",
  "cornerRadius",
  "cornerRadii",
  "cornerSmoothing",
  "strokeWeight",
  "strokeWeights",
  "strokeAlign",
  "dashPattern",
  "clipsContent",
  "layoutSizingHorizontal",
  "layoutSizingVertical",
  "layoutGrow",
  "layoutAlign",
  "layoutPositioning",
  "constraints",
  "autoLayout",
  "padding",
  "isMask",
  "maskType",
  "rotation",
  "minWidth",
  "maxWidth",
  "minHeight",
  "maxHeight",
  "strokesIncludedInLayout",
  "overflowDirection",
  "fontSize",
  "fontFamily",
  "fontStyle",
  "fontWeight",
  "lineHeight",
  "letterSpacing",
  "textDecoration",
  "textAlignHorizontal",
  "textAlignVertical",
  "textAutoResize",
  "textCase",
  "textTruncation",
  "maxLines",
  "paragraphSpacing",
] as const;

const readBounds = (node: SerializableNode) => {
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

const CONTAINER_BLEND_MODE_TYPES = new Set<string>([
  "FRAME",
  "INSTANCE",
  "GROUP",
  "COMPONENT",
  "COMPONENT_SET",
  "SECTION",
]);

const DEFAULT_STYLE_VALUES: Record<string, unknown> = {
  blendMode: "NORMAL",
  clipsContent: false,
  isMask: false,
  constraints: { horizontal: "MIN", vertical: "MIN" },
  layoutSizingHorizontal: "FIXED",
  layoutSizingVertical: "FIXED",
  layoutGrow: 0,
  layoutAlign: "INHERIT",
  layoutPositioning: "AUTO",
  strokesIncludedInLayout: false,
  overflowDirection: "NONE",
  textDecoration: "NONE",
  lineHeight: { unit: "AUTO" },
  letterSpacing: { value: 0, unit: "PIXELS" },
  textCase: "ORIGINAL",
  textTruncation: "DISABLED",
  paragraphSpacing: 0,
  rotation: 0,
  cornerSmoothing: 0,
  cornerRadius: 0,
};

const diffExtraStyles = (
  instStyles: Record<string, unknown> | undefined,
  compStyles: Record<string, unknown> | undefined,
  nodeType?: string
): Record<string, unknown> | undefined => {
  if (!instStyles && !compStyles) return undefined;
  const delta: Record<string, unknown> = {};
  for (const key of EXTRA_OVERRIDE_STYLE_KEYS) {
    const rawInstVal = instStyles?.[key];
    const compVal = compStyles?.[key];
    const defaultVal =
      key === "blendMode" && nodeType && CONTAINER_BLEND_MODE_TYPES.has(nodeType)
        ? "PASS_THROUGH"
        : DEFAULT_STYLE_VALUES[key];
    const instVal =
      rawInstVal !== undefined
        ? rawInstVal
        : compVal !== undefined && key in DEFAULT_STYLE_VALUES
          ? defaultVal
          : undefined;
    if (instVal === undefined) continue;
    if (JSON.stringify(instVal) !== JSON.stringify(compVal)) {
      delta[key] = instVal;
    }
  }
  return Object.keys(delta).length > 0 ? delta : undefined;
};

const extractTrailingIdSuffix = (id: string): string | null => {
  const idx = id.lastIndexOf(";");
  return idx >= 0 ? id.slice(idx + 1) : null;
};

const extractInstanceOverrides = async (
  instanceNode: SceneNode,
  componentNode: SceneNode | null,
  context: SerializeContext,
  options: SerializeOptions = {},
  remainingDepth = 1,
  ensureCompDef?: (comp: ComponentNode, depthLimit: number) => Promise<void>,
  compDefDepthBudget?: number
): Promise<InstanceOverride[]> => {
  const overrides: InstanceOverride[] = [];
  if (
    remainingDepth <= 0 ||
    !componentNode ||
    !("children" in instanceNode) ||
    !("children" in componentNode)
  ) {
    return overrides;
  }
  const nextCompDefBudget =
    compDefDepthBudget !== undefined ? Math.max(0, compDefDepthBudget - 1) : undefined;

  const compChildrenById = new Map<string, SceneNode>();
  for (const compChild of componentNode.children) {
    compChildrenById.set(compChild.id, compChild);
    const compSuffix = extractTrailingIdSuffix(compChild.id);
    if (compSuffix && !compChildrenById.has(compSuffix)) {
      compChildrenById.set(compSuffix, compChild);
    }
  }

  for (let i = 0; i < instanceNode.children.length; i++) {
    const instChild = instanceNode.children[i];
    if (!instChild) continue;
    const suffix = extractTrailingIdSuffix(instChild.id);
    const compChild =
      (suffix ? compChildrenById.get(suffix) : undefined) ?? componentNode.children[i];
    if (!compChild) continue;

    if (
      !options.includeHidden &&
      "visible" in instChild &&
      instChild.visible === false &&
      "visible" in compChild &&
      compChild.visible === false
    ) {
      continue;
    }

    // Hidden in componentDef (omitted when includeHidden=false) but overridden visible in instance:
    // emit a complete serialized snapshot so fills/opacity/gradient/bounds/constraints are not lost.
    if (
      !options.includeHidden &&
      "visible" in compChild &&
      compChild.visible === false &&
      (!("visible" in instChild) || instChild.visible !== false)
    ) {
      const fullNode = await serializeWithDepth(
        instChild,
        Math.max(0, remainingDepth - 1),
        context,
        options
      );
      overrides.push({
        ...fullNode,
        visible: true,
      } as InstanceOverride);
      continue;
    }

    const delta: Partial<InstanceOverride> = {};
    const instAnnotations = readNodeAnnotations(instChild);
    if (instAnnotations) {
      delta.annotations = instAnnotations;
    }
    if (
      "visible" in instChild &&
      "visible" in compChild &&
      instChild.visible !== compChild.visible
    ) {
      delta.visible = instChild.visible;
    }
    if (
      "opacity" in instChild &&
      "opacity" in compChild &&
      roundNumber(instChild.opacity, 4) !== roundNumber(compChild.opacity, 4)
    ) {
      delta.opacity = roundNumber(instChild.opacity, 4);
    }
    if (
      "fills" in instChild &&
      "fills" in compChild &&
      !isMixedValue(instChild.fills) &&
      !isMixedValue(compChild.fills)
    ) {
      const instPaints = serializePaints(instChild.fills);
      const compPaints = serializePaints(compChild.fills);
      if (JSON.stringify(instPaints) !== JSON.stringify(compPaints)) {
        delta.fills = instPaints;
      }
    }
    if (
      "strokes" in instChild &&
      "strokes" in compChild &&
      !isMixedValue(instChild.strokes) &&
      !isMixedValue(compChild.strokes)
    ) {
      const instStrokes = serializePaints(instChild.strokes);
      const compStrokes = serializePaints(compChild.strokes);
      if (JSON.stringify(instStrokes) !== JSON.stringify(compStrokes)) {
        delta.strokes = instStrokes;
      }
    }
    if ("effects" in instChild && "effects" in compChild) {
      const instEffects = serializeEffects(instChild.effects);
      const compEffects = serializeEffects(compChild.effects);
      if (JSON.stringify(instEffects) !== JSON.stringify(compEffects)) {
        delta.effects = instEffects;
      }
    }

    const instBounds = readBounds(instChild);
    const compBounds = readBounds(compChild);
    if (instBounds && JSON.stringify(instBounds) !== JSON.stringify(compBounds)) {
      delta.bounds = instBounds;
    }

    if (instChild.type === "TEXT" && compChild.type === "TEXT") {
      if (instChild.characters !== compChild.characters) {
        delta.characters = instChild.characters;
      }
      const [instSerialized, compSerialized] = await Promise.all([
        serializeWithDepth(instChild, 0, context, options),
        serializeWithDepth(compChild, 0, context, options),
      ]);
      const extraStyles = diffExtraStyles(
        instSerialized.styles as Record<string, unknown> | undefined,
        compSerialized.styles as Record<string, unknown> | undefined,
        instChild.type
      );
      if (extraStyles) {
        delta.styles = extraStyles as SerializedNode["styles"];
      }
      if (
        instSerialized.textSegments &&
        JSON.stringify(instSerialized.textSegments) !== JSON.stringify(compSerialized.textSegments)
      ) {
        delta.textSegments = instSerialized.textSegments;
      }
      if (Object.keys(delta).length > 0) {
        overrides.push({ id: instChild.id, name: instChild.name, type: "TEXT", ...delta });
      }
      continue;
    }

    const [instStyles, compStyles] = await Promise.all([
      serializeNodeStyles(instChild, context, options),
      serializeNodeStyles(compChild, context, options),
    ]);
    const extraStyles = diffExtraStyles(
      instStyles as Record<string, unknown>,
      compStyles as Record<string, unknown>,
      instChild.type
    );
    if (extraStyles) {
      delta.styles = extraStyles as SerializedNode["styles"];
    }

    if (instChild.type === "INSTANCE") {
      const [nestedMain, compMain] = await Promise.all([
        instChild.getMainComponentAsync().catch(() => null),
        compChild.type === "INSTANCE"
          ? compChild.getMainComponentAsync().catch(() => null)
          : Promise.resolve(null),
      ]);
      const swapped = (nestedMain?.id ?? null) !== (compMain?.id ?? null);
      const instCompProps = safeReadComponentProperties(instChild);
      const compCompProps =
        !swapped && compChild.type === "INSTANCE"
          ? safeReadComponentProperties(compChild)
          : undefined;
      if (instCompProps.componentPropertiesError) {
        if (instCompProps.componentPropertiesError !== compCompProps?.componentPropertiesError) {
          delta.componentPropertiesError = instCompProps.componentPropertiesError;
        }
      } else if (instCompProps.componentProperties) {
        if (swapped) {
          if (Object.keys(instCompProps.componentProperties).length > 0) {
            delta.componentProperties = instCompProps.componentProperties;
          }
        } else {
          const diffProps: NonNullable<SerializedNode["componentProperties"]> = {};
          for (const [propKey, propVal] of Object.entries(instCompProps.componentProperties)) {
            if (
              JSON.stringify(propVal) !==
              JSON.stringify(compCompProps?.componentProperties?.[propKey])
            ) {
              diffProps[propKey] = propVal;
            }
          }
          if (Object.keys(diffProps).length > 0) {
            delta.componentProperties = diffProps;
          }
        }
      }
      if (swapped && nestedMain && ensureCompDef) {
        const nestedBudget = compDefDepthBudget ?? remainingDepth;
        await ensureCompDef(
          nestedMain,
          Math.max(0, Math.min(nestedBudget - 1, remainingDepth - 1))
        );
      }
      if (swapped || Object.keys(delta).length > 0) {
        overrides.push({
          id: instChild.id,
          name: instChild.name,
          type: "INSTANCE",
          mainComponentId: nestedMain?.id ?? null,
          ...delta,
        });
      }
      const baseline = swapped
        ? nestedMain
        : "children" in compChild && compChild.children.length > 0
          ? compChild
          : nestedMain;
      overrides.push(
        ...(await extractInstanceOverrides(
          instChild,
          baseline,
          context,
          options,
          remainingDepth - 1,
          ensureCompDef,
          nextCompDefBudget
        ))
      );
      continue;
    }

    if (Object.keys(delta).length > 0) {
      overrides.push({ id: instChild.id, name: instChild.name, type: instChild.type, ...delta });
    }
    if ("children" in instChild && "children" in compChild) {
      overrides.push(
        ...(await extractInstanceOverrides(
          instChild,
          compChild,
          context,
          options,
          remainingDepth - 1,
          ensureCompDef,
          nextCompDefBudget
        ))
      );
    }
  }

  return overrides;
};

/**
 * Serializes nodes for `get_design_context` with component deduplication: only
 * main `COMPONENT`s referenced at least twice within the traversed root trees
 * are emitted inside `componentDefs` (bounded by `componentDepth`), while
 * single-use instances are serialized inline to avoid payload bloat.
 */
export const dedupeDesignContextComponents = async (
  rootNodes: readonly SerializableNode[],
  maxDepth: number,
  context: SerializeContext,
  options: SerializeOptions = {},
  componentDepth?: number
): Promise<{
  nodes: SerializedNode[];
  componentDefs: Record<string, SerializedNode>;
}> => {
  const componentDefs = new Map<string, SerializedNode>();
  const serializedDepthByCompId = new Map<string, number>();
  const inFlightCompDepth = new Map<string, number>();
  const mainCompByInstId = new Map<string, ComponentNode | null>();
  const compUseCounts = new Map<string, number>();

  const getMainCached = async (inst: InstanceNode): Promise<ComponentNode | null> => {
    if (mainCompByInstId.has(inst.id)) {
      return mainCompByInstId.get(inst.id) ?? null;
    }
    const main = await inst.getMainComponentAsync().catch(() => null);
    mainCompByInstId.set(inst.id, main);
    return main;
  };

  const countUsage = async (node: SerializableNode, remainingDepth: number): Promise<void> => {
    if (node.type === "INSTANCE") {
      const main = await getMainCached(node);
      if (main) {
        compUseCounts.set(main.id, (compUseCounts.get(main.id) ?? 0) + 1);
      }
      return;
    }
    if (!("children" in node) || remainingDepth <= 0) return;
    const children = options.includeHidden
      ? node.children
      : node.children.filter((child) => child.visible !== false);
    await Promise.all(children.map((child) => countUsage(child, remainingDepth - 1)));
  };

  await Promise.all(rootNodes.map((node) => countUsage(node, maxDepth)));

  const ensureComponentDef = async (comp: ComponentNode, depthLimit: number): Promise<void> => {
    const clamped = Math.max(0, Math.floor(depthLimit));
    const doneDepth = serializedDepthByCompId.get(comp.id) ?? -1;
    const activeDepth = inFlightCompDepth.get(comp.id) ?? -1;
    if (doneDepth >= clamped || activeDepth >= clamped) return;
    inFlightCompDepth.set(comp.id, Math.max(activeDepth, clamped));
    const serialized = await serializeWithDepth(comp, clamped, context, options);
    const prevDone = serializedDepthByCompId.get(comp.id) ?? -1;
    if (clamped >= prevDone) {
      serializedDepthByCompId.set(comp.id, clamped);
      componentDefs.set(comp.id, serialized);
    }

    if (clamped <= 0 || !("children" in comp)) return;

    const collectNestedMains = async (node: SceneNode, remaining: number): Promise<void> => {
      if (remaining < 0) return;
      if (node.type === "INSTANCE") {
        const nestedMain = await getMainCached(node);
        if (nestedMain) {
          await ensureComponentDef(nestedMain, Math.max(0, remaining));
        }
        return;
      }
      if (remaining === 0 || !("children" in node)) return;
      const children = options.includeHidden
        ? node.children
        : node.children.filter((child) => child.visible !== false);
      await Promise.all(children.map((child) => collectNestedMains(child, remaining - 1)));
    };

    const children = options.includeHidden
      ? comp.children
      : comp.children.filter((child) => child.visible !== false);
    await Promise.all(children.map((child) => collectNestedMains(child, clamped - 1)));
  };

  const walk = async (node: SerializableNode, remainingDepth: number): Promise<SerializedNode> => {
    if (node.type === "INSTANCE") {
      const mainComponent = await getMainCached(node);
      const useCount = mainComponent ? (compUseCounts.get(mainComponent.id) ?? 0) : 0;
      if (!mainComponent || useCount < 2) {
        return serializeWithDepth(node, remainingDepth, context, options);
      }

      const effectiveCompDepth =
        componentDepth !== undefined
          ? Math.max(0, Math.floor(componentDepth))
          : Math.max(0, remainingDepth);
      await ensureComponentDef(mainComponent, effectiveCompDepth);
      const styles = await serializeNodeStyles(node, context, options);
      const annotations = readNodeAnnotations(node);
      const compact: CompactInstanceNode = {
        id: node.id,
        name: node.name,
        type: node.type,
        bounds: readBounds(node),
        ...(annotations ? { annotations } : {}),
        ...(Object.keys(styles).length > 0 ? { styles } : {}),
        mainComponentId: mainComponent.id,
        ...safeReadComponentProperties(node),
      };
      const overrides = await extractInstanceOverrides(
        node,
        mainComponent,
        context,
        options,
        Math.max(0, remainingDepth),
        ensureComponentDef,
        effectiveCompDepth
      );
      if (overrides.length > 0) {
        compact.overrides = overrides;
      }
      return compact;
    }

    const base = await serializeWithDepth(node, 0, context, options);
    if (!("children" in node)) {
      return base;
    }

    const children = options.includeHidden
      ? node.children
      : node.children.filter((child) => child.visible !== false);

    if (remainingDepth <= 0) {
      return { ...base, childCount: children.length };
    }

    const { childCount: _ignored, ...baseWithoutCount } = base;
    return {
      ...baseWithoutCount,
      children: await Promise.all(children.map((child) => walk(child, remainingDepth - 1))),
    };
  };

  const nodes = await Promise.all(rootNodes.map((node) => walk(node, maxDepth)));
  return {
    nodes,
    componentDefs: Object.fromEntries(componentDefs),
  };
};
