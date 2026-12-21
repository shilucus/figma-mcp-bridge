import { serializePaints } from "../appearance/paints";
import { serializeComponentProperties } from "../components/serialize";
import {
  serializeNode,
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
  globalVars?: StyleRefMap;
};

const isMixedValue = (value: unknown): value is symbol => typeof value === "symbol";

/**
 * Extracts repeated `styles.fills` and `styles.strokes` paint arrays into a shared
 * `globalVars.styles` lookup table keyed by short ids (`s1`, `s2`, ...) to reduce
 * payload size on large screens.
 */
export const deduplicateStyles = (nodes: SerializedNode[]): DeduplicatedStylesResult => {
  const counts = new Map<string, number>();

  const countWalk = (node: SerializedNode) => {
    const styles = node.styles;
    if (styles) {
      if (Array.isArray(styles.fills) && styles.fills.length > 0) {
        const key = JSON.stringify(styles.fills);
        counts.set(key, (counts.get(key) ?? 0) + 1);
      }
      if (Array.isArray(styles.strokes) && styles.strokes.length > 0) {
        const key = JSON.stringify(styles.strokes);
        counts.set(key, (counts.get(key) ?? 0) + 1);
      }
    }
    if (Array.isArray(node.children)) {
      for (const child of node.children) countWalk(child);
    }
  };

  for (const node of nodes) countWalk(node);

  let nextId = 0;
  const keyToRef = new Map<string, string>();
  const refs: Record<string, unknown> = {};
  for (const [key, count] of counts) {
    if (count > 1) {
      const ref = `s${++nextId}`;
      keyToRef.set(key, ref);
      refs[ref] = JSON.parse(key);
    }
  }

  if (keyToRef.size === 0) {
    return { nodes };
  }

  const replaceWalk = (node: SerializedNode): SerializedNode => {
    let updatedStyles = node.styles;
    if (updatedStyles) {
      let changed = false;
      const clone: Record<string, unknown> = { ...updatedStyles };
      if (Array.isArray(updatedStyles.fills) && updatedStyles.fills.length > 0) {
        const ref = keyToRef.get(JSON.stringify(updatedStyles.fills));
        if (ref) {
          clone.fills = ref;
          changed = true;
        }
      }
      if (Array.isArray(updatedStyles.strokes) && updatedStyles.strokes.length > 0) {
        const ref = keyToRef.get(JSON.stringify(updatedStyles.strokes));
        if (ref) {
          clone.strokes = ref;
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

  return {
    nodes: nodes.map(replaceWalk),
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
  mainComponentId?: string | null;
};

export type CompactInstanceNode = Omit<SerializedNode, "children" | "styles"> & {
  overrides?: InstanceOverride[];
};

const readBounds = (node: SerializableNode) => {
  if ("x" in node && "y" in node && "width" in node && "height" in node) {
    return { x: node.x, y: node.y, width: node.width, height: node.height };
  }
  return undefined;
};

const extractInstanceOverrides = async (
  instanceNode: SceneNode,
  componentNode: SceneNode | null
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

    const delta: Partial<InstanceOverride> = {};
    if ("visible" in instChild && "visible" in compChild && instChild.visible !== compChild.visible) {
      delta.visible = instChild.visible;
    }
    if ("opacity" in instChild && "opacity" in compChild && instChild.opacity !== compChild.opacity) {
      delta.opacity = instChild.opacity;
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
        instChild.getMainComponentAsync(),
        compChild.type === "INSTANCE" ? compChild.getMainComponentAsync() : Promise.resolve(null),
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
        overrides.push(...(await extractInstanceOverrides(instChild, nestedMain)));
      }
      continue;
    }

    if (Object.keys(delta).length > 0) {
      overrides.push({ id: instChild.id, name: instChild.name, type: instChild.type, ...delta });
    }
    if ("children" in instChild && "children" in compChild) {
      overrides.push(...(await extractInstanceOverrides(instChild, compChild)));
    }
  }

  return overrides;
};

/**
 * Serializes nodes for `get_design_context` with component deduplication: each
 * unique main `COMPONENT` is emitted once inside `componentDefs`, while every
 * `INSTANCE` is serialized compactly with its `mainComponentId`, property values,
 * and child-level `overrides`.
 */
export const dedupeDesignContextComponents = async (
  rootNodes: readonly SerializableNode[],
  maxDepth: number,
  context: SerializeContext,
  options: SerializeOptions = {}
): Promise<{
  nodes: SerializedNode[];
  componentDefs: Record<string, SerializedNode>;
}> => {
  const componentDefs = new Map<string, SerializedNode>();

  const walk = async (
    node: SerializableNode,
    remainingDepth: number
  ): Promise<SerializedNode> => {
    if (node.type === "INSTANCE") {
      const mainComponent = await node.getMainComponentAsync();
      if (mainComponent && !componentDefs.has(mainComponent.id)) {
        componentDefs.set(
          mainComponent.id,
          await serializeNode(mainComponent, context, options)
        );
      }
      const compact: CompactInstanceNode = {
        id: node.id,
        name: node.name,
        type: node.type,
        bounds: readBounds(node),
        mainComponentId: mainComponent?.id,
        componentProperties: serializeComponentProperties(node.componentProperties),
      };
      const overrides = await extractInstanceOverrides(node, mainComponent);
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

    return {
      ...base,
      children: await Promise.all(children.map((child) => walk(child, remainingDepth - 1))),
    };
  };

  const nodes = await Promise.all(rootNodes.map((node) => walk(node, maxDepth)));
  return {
    nodes,
    componentDefs: Object.fromEntries(componentDefs),
  };
};
