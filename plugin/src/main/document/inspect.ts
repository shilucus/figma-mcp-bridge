import { requirePrototypes } from "../figma/editor";
import { scanPrototype } from "../prototype/reader";
import type { OperationInput } from "../registry";
import { dedupeDesignContextComponents, deduplicateStyles } from "./dedupe";
import { createSerializeContext, serializeNode, serializeWithDepth } from "./serializeNode";

/** Default depth cap applied when `get_node` targets a container with >100 direct children. */
const LARGE_NODE_CHILD_THRESHOLD = 100;

export const getDocument = ({ params }: OperationInput<"get_document">) =>
  serializeNode(figma.currentPage, createSerializeContext(), {
    includeHidden: params.includeHidden === true,
  });

export const getNode = async ({ nodeIds, params }: OperationInput<"get_node">) => {
  const nodeId = nodeIds[0];
  if (!nodeId) {
    throw new Error("nodeIds is required for get_node");
  }
  const node = await figma.getNodeByIdAsync(nodeId);
  if (!node || node.type === "DOCUMENT") {
    throw new Error(`Node not found: ${nodeId}`);
  }
  const options = { includeHidden: params.includeHidden === true };
  const context = createSerializeContext();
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
  requirePrototypes("get_node includePrototype");
  return { ...data, prototype: await scanPrototype(node) };
};

export const getDesignContext = async ({ params }: OperationInput<"get_design_context">) => {
  const depth = params.depth ?? 2;
  const includeHidden = params.includeHidden === true;
  const useDedupeComponents = params.dedupeComponents === true;
  const useDedupeStyles = params.dedupeStyles === true;
  const options = { includeHidden };

  const selection = figma.currentPage.selection;
  const rootNodes = selection.length > 0 ? selection : [figma.currentPage];
  const context = createSerializeContext();

  let contextNodes;
  let componentDefs: Record<string, unknown> | undefined;

  if (useDedupeComponents) {
    const deduped = await dedupeDesignContextComponents(rootNodes, depth, context, options);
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
    const styleDeduped = deduplicateStyles(contextNodes);
    contextNodes = styleDeduped.nodes;
    globalVars = styleDeduped.globalVars;
  }

  return {
    fileName: figma.root.name,
    currentPage: {
      id: figma.currentPage.id,
      name: figma.currentPage.name,
    },
    selectionCount: selection.length,
    context: contextNodes,
    ...(componentDefs ? { componentDefs } : {}),
    ...(globalVars ? { globalVars } : {}),
  };
};
