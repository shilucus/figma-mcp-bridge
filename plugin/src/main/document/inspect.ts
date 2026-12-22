import { requirePrototypes } from "../figma/editor";
import { getFileKey } from "../figma/fileKey";
import { ensureOwningPageLoaded, findNodeByIdAsync } from "../figma/lookup";
import { scanPrototype } from "../prototype/reader";
import type { OperationInput } from "../registry";
import { dedupeDesignContextComponents, deduplicateStyles } from "./dedupe";
import {
  createSerializeContext,
  serializeNode,
  serializeWithDepth,
  type SerializeOptions,
  type SerializedNode,
} from "./serializeNode";

/** Default depth cap applied when `get_node` targets a container with >100 direct children. */
const LARGE_NODE_CHILD_THRESHOLD = 100;

const hasTruncatedNode = (value: unknown): boolean => {
  if (typeof value !== "object" || value === null) return false;
  if (
    "childCount" in value &&
    typeof value.childCount === "number" &&
    value.childCount > 0 &&
    !("children" in value && value.children)
  ) {
    return true;
  }
  if ("children" in value && Array.isArray(value.children)) {
    if (value.children.some(hasTruncatedNode)) return true;
  }
  if ("overrides" in value && Array.isArray(value.overrides)) {
    if (value.overrides.some(hasTruncatedNode)) return true;
  }
  return false;
};

const hasTruncatedNodes = (
  contextNodes: readonly SerializedNode[],
  componentDefs?: Record<string, SerializedNode>
): boolean =>
  contextNodes.some(hasTruncatedNode) ||
  (componentDefs !== undefined && Object.values(componentDefs).some(hasTruncatedNode));

const findOwningPage = (node: BaseNode): { id: string; name: string } | undefined => {
  for (let current: BaseNode | null = node; current; current = current.parent) {
    if (current.type === "PAGE") {
      return { id: current.id, name: current.name };
    }
  }
  return undefined;
};

export const getDocument = async ({ params }: OperationInput<"get_document">) => {
  let targetPage: PageNode = figma.currentPage;
  if (params.pageId !== undefined) {
    const found = await findNodeByIdAsync(params.pageId);
    if (!found) {
      throw new Error(`Page not found: ${params.pageId}`);
    }
    if (found.type !== "PAGE") {
      throw new Error(`Node ${params.pageId} is a ${found.type}, not a PAGE`);
    }
    targetPage = found;
    await ensureOwningPageLoaded(targetPage);
  }
  const depth = params.depth !== undefined ? Math.max(0, Math.floor(params.depth)) : 2;
  const compact = params.compact ?? true;
  return serializeWithDepth(targetPage, depth, createSerializeContext(), {
    includeHidden: params.includeHidden === true,
    compact,
  });
};

export const getNode = async ({ nodeIds, params }: OperationInput<"get_node">) => {
  if (!nodeIds || nodeIds.length === 0) {
    throw new Error("nodeIds is required for get_node");
  }
  const options: SerializeOptions = {
    includeHidden: params.includeHidden === true,
    compact: params.compact === true,
    includeTextSegments: params.includeTextSegments === true,
  };
  if (params.includePrototype) {
    requirePrototypes("get_node includePrototype");
  }
  const context = createSerializeContext();

  const serializeOne = async (
    nodeId: string,
    catchLookupErrors = false
  ): Promise<SerializedNode | null> => {
    let node: BaseNode | null;
    try {
      node = await findNodeByIdAsync(nodeId);
    } catch (err) {
      if (catchLookupErrors) return null;
      throw err;
    }
    if (!node || node.type === "DOCUMENT") {
      return null;
    }
    await ensureOwningPageLoaded(node);
    let maxDepth = Number.POSITIVE_INFINITY;
    if (params.depth !== undefined) {
      maxDepth = Math.max(0, Math.floor(params.depth));
    } else if ("children" in node && node.children.length > LARGE_NODE_CHILD_THRESHOLD) {
      maxDepth = 1;
    }
    const data =
      maxDepth === Number.POSITIVE_INFINITY
        ? await serializeNode(node, context, options)
        : await serializeWithDepth(node, maxDepth, context, options);
    if (!params.includePrototype) {
      return data;
    }
    return { ...data, prototype: await scanPrototype(node) } as SerializedNode;
  };

  if (nodeIds.length === 1) {
    const data = await serializeOne(nodeIds[0]);
    if (!data) {
      throw new Error(`Node not found: ${nodeIds[0]}`);
    }
    return data;
  }

  const results = await Promise.all(
    nodeIds.map(async (id) => ({ id, data: await serializeOne(id, true) }))
  );
  const nodes: SerializedNode[] = [];
  const missing: string[] = [];
  for (const entry of results) {
    if (entry.data) {
      nodes.push(entry.data);
    } else {
      missing.push(entry.id);
    }
  }
  return {
    count: nodes.length,
    nodes,
    ...(missing.length > 0 ? { missing } : {}),
  };
};

export const getDesignContext = async ({ nodeIds, params }: OperationInput<"get_design_context">) => {
  const depth = params.depth ?? 2;
  const includeHidden = params.includeHidden === true;
  const compact = params.compact ?? true;
  const includeTextSegments = params.includeTextSegments ?? "auto";
  const useDedupeComponents = params.dedupeComponents === true;
  const useDedupeStyles = params.dedupeStyles === true;
  const options: SerializeOptions = { includeHidden, compact, includeTextSegments };

  const targetNodeId = nodeIds?.[0];
  let rootNodes: readonly (SceneNode | PageNode)[];
  let targetPage: { id: string; name: string } | undefined;
  const selection = figma.currentPage.selection;

  if (targetNodeId) {
    const target = await findNodeByIdAsync(targetNodeId);
    if (!target || target.type === "DOCUMENT") {
      throw new Error(`Node not found: ${targetNodeId}`);
    }
    rootNodes = [target];
    await ensureOwningPageLoaded(target);
    targetPage = findOwningPage(target);
  } else {
    rootNodes = selection.length > 0 ? selection : [figma.currentPage];
  }

  const context = createSerializeContext();

  let contextNodes: SerializedNode[];
  let componentDefs: Record<string, SerializedNode> | undefined;

  if (useDedupeComponents) {
    const deduped = await dedupeDesignContextComponents(
      rootNodes,
      depth,
      context,
      options,
      params.componentDepth
    );
    contextNodes = deduped.nodes;
    if (Object.keys(deduped.componentDefs).length > 0) {
      componentDefs = deduped.componentDefs;
    }
  } else {
    contextNodes = await Promise.all(
      rootNodes.map((node) => serializeWithDepth(node, depth, context, options))
    );
  }

  let globalVars: { styles: Record<string, unknown> } | undefined;
  if (useDedupeStyles) {
    const styleDeduped = deduplicateStyles(contextNodes, componentDefs);
    contextNodes = styleDeduped.nodes;
    componentDefs = styleDeduped.componentDefs;
    globalVars = styleDeduped.globalVars;
  }

  const truncated = hasTruncatedNodes(contextNodes, componentDefs);

  return {
    fileKey: getFileKey(),
    fileName: figma.root.name,
    currentPage: {
      id: figma.currentPage.id,
      name: figma.currentPage.name,
    },
    ...(targetNodeId ? { targetNodeId } : {}),
    ...(targetPage && targetPage.id !== figma.currentPage.id ? { targetPage } : {}),
    selectionCount: selection.length,
    context: contextNodes,
    ...(componentDefs ? { componentDefs } : {}),
    ...(globalVars ? { globalVars } : {}),
    ...(truncated ? { truncated: true } : {}),
  };
};
