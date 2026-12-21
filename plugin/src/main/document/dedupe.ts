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

const DEDUPED_STYLE_FIELDS = ["fills", "strokes", "autoLayout", "padding", "constraints"] as const;
type DedupedStyleField = (typeof DEDUPED_STYLE_FIELDS)[number];

const isDedupableValue = (field: DedupedStyleField, value: unknown): boolean => {
  if (field === "fills" || field === "strokes") {
    return Array.isArray(value) && value.length > 0;
  }
  return typeof value === "object" && value !== null && !Array.isArray(value);
};

/**
 * Extracts repeated `styles.fills`, `styles.strokes`, `styles.autoLayout`,
 * `styles.padding`, and `styles.constraints` values into a shared
 * `globalVars.styles` lookup table keyed by short ids (`s1`, `s2`, ...) across
 * both context nodes and `componentDefs`.
 */
export const deduplicateStyles = (
  nodes: SerializedNode[],
  componentDefs?: Record<string, SerializedNode>
): DeduplicatedStylesResult => {
  const counts = new Map<string, number>();
  const rawJsonByKey = new Map<string, string>();

  const countWalk = (node: SerializedNode) => {
    const styles = node.styles as Record<string, unknown> | undefined;
    if (styles) {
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

  const replaceWalk = (node: SerializedNode): SerializedNode => {
    let updatedStyles = node.styles;
    const stylesRecord = updatedStyles as Record<string, unknown> | undefined;
    if (stylesRecord) {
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
      if (changed) {
        updatedStyles = clone as SerializedNode["styles"];
      }
    }

    const updatedChildren = Array.isArray(node.children)
      ? node.children.map(replaceWalk)
      : undefined;

    if (updatedStyles === node.styles && updatedChildren === undefined) {
      return node;
    }
    return {
      ...node,
      styles: updatedStyles,
      ...(updatedChildren !== undefined ? { children: updatedChildren } : {}),
    };
  };

  const updatedDefs = componentDefs
    ? Object.fromEntries(
        Object.entries(componentDefs).map(([id, def]) => [id, replaceWalk(def)])
      )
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
  characters?: string;
  visible?: boolean;
  opacity?: number;
  fills?: unknown;
  strokes?: unknown;
  effects?: unknown;
  annotations?: readonly Annotation[];
  mainComponentId?: string | null;
};

export type CompactInstanceNode = Omit<SerializedNode, "children"> & {
  overrides?: InstanceOverride[];
};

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

const extractInstanceOverrides = async (
  instanceNode: SceneNode,
  componentNode: SceneNode | null,
  options: SerializeOptions = {}
): Promise<InstanceOverride[]> => {
  const overrides: InstanceOverride[] = [];
  if (
    !componentNode ||
    !("children" in instanceNode) ||
    !("children" in componentNode)
  ) {
    return overrides;
  }

  const pairCount = Math.min(instanceNode.children.length, componentNode.children.length);
  for (let i = 0; i < pairCount; i++) {
    const instChild = instanceNode.children[i];
    const compChild = componentNode.children[i];
    if (!instChild || !compChild) continue;

    if (
      !options.includeHidden &&
      "visible" in instChild &&
      instChild.visible === false &&
      "visible" in compChild &&
      compChild.visible === false
    ) {
      continue;
    }

    const delta: Partial<InstanceOverride> = {};
    const instAnnotations = readNodeAnnotations(instChild);
    if (instAnnotations) {
      delta.annotations = instAnnotations;
    }
    if ("visible" in instChild && "visible" in compChild && instChild.visible !== compChild.visible) {
      delta.visible = instChild.visible;
    }
    if ("opacity" in instChild && "opacity" in compChild && instChild.opacity !== compChild.opacity) {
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

    if (instChild.type === "TEXT" && compChild.type === "TEXT") {
      if (instChild.characters !== compChild.characters) {
        delta.characters = instChild.characters;
      }
      if (Object.keys(delta).length > 0) {
        overrides.push({ id: instChild.id, name: instChild.name, type: "TEXT", ...delta });
      }
      continue;
    }

    if (instChild.type === "INSTANCE") {
      const [nestedMain, compMain] = await Promise.all([
        instChild.getMainComponentAsync().catch(() => null),
        compChild.type === "INSTANCE"
          ? compChild.getMainComponentAsync().catch(() => null)
          : Promise.resolve(null),
      ]);
      const swapped = (nestedMain?.id ?? null) !== (compMain?.id ?? null);
      if (swapped || Object.keys(delta).length > 0) {
        overrides.push({
          id: instChild.id,
          name: instChild.name,
          type: "INSTANCE",
          mainComponentId: nestedMain?.id ?? null,
          ...delta,
        });
      }
      if (!swapped && nestedMain) {
        overrides.push(...(await extractInstanceOverrides(instChild, nestedMain, options)));
      }
      continue;
    }

    if (Object.keys(delta).length > 0) {
      overrides.push({ id: instChild.id, name: instChild.name, type: instChild.type, ...delta });
    }
    if ("children" in instChild && "children" in compChild) {
      overrides.push(...(await extractInstanceOverrides(instChild, compChild, options)));
    }
  }

  return overrides;
};

/**
 * Serializes nodes for `get_design_context` with component deduplication: each
 * unique main `COMPONENT` is emitted once inside `componentDefs` (bounded by
 * `componentDepth`), while every `INSTANCE` keeps its own instance-level `styles`,
 * `mainComponentId`, safely read property values, and child-level `overrides`.
 */
export const dedupeDesignContextComponents = async (
  rootNodes: readonly SerializableNode[],
  maxDepth: number,
  context: SerializeContext,
  options: SerializeOptions = {},
  componentDepth = Math.min(maxDepth, 1)
): Promise<{
  nodes: SerializedNode[];
  componentDefs: Record<string, SerializedNode>;
}> => {
  const componentDefs = new Map<string, SerializedNode>();
  const clampedCompDepth = Math.max(0, Math.floor(componentDepth));

  const walk = async (
    node: SerializableNode,
    remainingDepth: number
  ): Promise<SerializedNode> => {
    if (node.type === "INSTANCE") {
      const mainComponent = await node.getMainComponentAsync().catch(() => null);
      if (mainComponent && !componentDefs.has(mainComponent.id)) {
        componentDefs.set(
          mainComponent.id,
          await serializeWithDepth(mainComponent, clampedCompDepth, context, options)
        );
      }
      const styles = await serializeNodeStyles(node, context, options);
      const annotations = readNodeAnnotations(node);
      const compact: CompactInstanceNode = {
        id: node.id,
        name: node.name,
        type: node.type,
        bounds: readBounds(node),
        ...(annotations ? { annotations } : {}),
        ...(Object.keys(styles).length > 0 ? { styles } : {}),
        ...(mainComponent ? { mainComponentId: mainComponent.id } : {}),
        ...safeReadComponentProperties(node),
      };
      const overrides = await extractInstanceOverrides(node, mainComponent, options);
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
