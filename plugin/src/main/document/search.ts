import type { OperationInput } from "../registry";

const DEFAULT_SEARCH_LIMIT = 50;

const readBounds = (node: SceneNode | PageNode) => {
  if ("x" in node && "y" in node && "width" in node && "height" in node) {
    return { x: node.x, y: node.y, width: node.width, height: node.height };
  }
  return undefined;
};

/** Searches a page or subtree by case-insensitive name substring and/or node types. */
export const searchNodes = async ({ nodeIds, params }: OperationInput<"search_nodes">) => {
  const scopeId = nodeIds[0];
  const root = scopeId ? await figma.getNodeByIdAsync(scopeId) : figma.currentPage;
  if (!root || root.type === "DOCUMENT") {
    throw new Error(scopeId ? `Node not found: ${scopeId}` : "Current page is unavailable");
  }

  const query = params.query ? params.query.toLowerCase() : "";
  const typeFilter = params.types && params.types.length > 0 ? new Set(params.types) : null;
  const includeHidden = params.includeHidden === true;
  const limit = params.limit ?? DEFAULT_SEARCH_LIMIT;

  const matches: Array<{
    id: string;
    name: string;
    type: string;
    visible: boolean;
    bounds?: { x: number; y: number; width: number; height: number };
  }> = [];
  let truncated = false;

  const walk = (node: SceneNode | PageNode) => {
    if ("visible" in node && !includeHidden && node.visible === false) {
      return;
    }

    if (node !== root) {
      const nameMatches = !query || node.name.toLowerCase().includes(query);
      const typeMatches = !typeFilter || typeFilter.has(node.type);
      if (nameMatches && typeMatches) {
        if (matches.length >= limit) {
          truncated = true;
          return;
        }
        matches.push({
          id: node.id,
          name: node.name,
          type: node.type,
          visible: "visible" in node ? node.visible : true,
          bounds: readBounds(node),
        });
      }
    }

    if ("children" in node) {
      for (const child of node.children) {
        walk(child);
        if (truncated) return;
      }
    }
  };

  walk(root);
  return {
    count: matches.length,
    truncated,
    nodes: matches,
  };
};

/** Reads Dev Mode / designer annotations under a node or the current page. */
export const getAnnotations = async ({ nodeIds }: OperationInput<"get_annotations">) => {
  const scopeId = nodeIds[0];
  const root = scopeId ? await figma.getNodeByIdAsync(scopeId) : figma.currentPage;
  if (!root || root.type === "DOCUMENT") {
    throw new Error(scopeId ? `Node not found: ${scopeId}` : "Current page is unavailable");
  }

  const annotatedNodes: Array<{
    nodeId: string;
    name: string;
    annotations: readonly Annotation[];
  }> = [];

  const walk = (node: SceneNode | PageNode) => {
    if ("annotations" in node && Array.isArray(node.annotations) && node.annotations.length > 0) {
      annotatedNodes.push({
        nodeId: node.id,
        name: node.name,
        annotations: node.annotations,
      });
    }
    if ("children" in node) {
      for (const child of node.children) {
        walk(child);
      }
    }
  };

  walk(root);
  return {
    count: annotatedNodes.length,
    annotatedNodes,
  };
};
