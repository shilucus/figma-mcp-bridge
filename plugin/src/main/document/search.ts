import type { OperationInput } from "../registry";
import { roundNumber } from "./serializeNode";

const DEFAULT_SEARCH_LIMIT = 50;
const MAX_CHARACTERS_SNIPPET = 200;

const readBounds = (node: SceneNode | PageNode) => {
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

const readTextContent = (node: SceneNode | PageNode): string | undefined => {
  if (node.type === "TEXT") {
    return node.characters;
  }
  if ((node.type === "STICKY" || node.type === "SHAPE_WITH_TEXT") && "text" in node) {
    try {
      return node.text.characters;
    } catch {
      return undefined;
    }
  }
  return undefined;
};

const truncateText = (text: string): string =>
  text.length > MAX_CHARACTERS_SNIPPET ? `${text.slice(0, MAX_CHARACTERS_SNIPPET)}…` : text;

/** Searches a page or subtree by case-insensitive name/text substring and/or node types. */
export const searchNodes = async ({ nodeIds, params }: OperationInput<"search_nodes">) => {
  const scopeId = nodeIds[0];
  const root = scopeId ? await figma.getNodeByIdAsync(scopeId) : figma.currentPage;
  if (!root || root.type === "DOCUMENT") {
    throw new Error(scopeId ? `Node not found: ${scopeId}` : "Current page is unavailable");
  }

  const query = params.query ? params.query.toLowerCase() : "";
  const typeFilter = params.types && params.types.length > 0 ? new Set(params.types) : null;
  const includeHidden = params.includeHidden === true;
  const matchText = params.matchText !== false;
  const limit = params.limit ?? DEFAULT_SEARCH_LIMIT;

  const matches: Array<{
    id: string;
    name: string;
    type: string;
    visible: boolean;
    bounds?: { x: number; y: number; width: number; height: number };
    characters?: string;
    fontSize?: number;
    fontFamily?: string;
  }> = [];
  let truncated = false;

  const walk = (node: SceneNode | PageNode) => {
    if ("visible" in node && !includeHidden && node.visible === false) {
      return;
    }

    if (node !== root) {
      const textContent = readTextContent(node);
      const nameMatches = !query || node.name.toLowerCase().includes(query);
      const textMatches =
        matchText && textContent !== undefined && textContent.toLowerCase().includes(query);
      const typeMatches = !typeFilter || typeFilter.has(node.type);
      if ((nameMatches || textMatches) && typeMatches) {
        if (matches.length >= limit) {
          truncated = true;
          return;
        }
        const entry: (typeof matches)[number] = {
          id: node.id,
          name: node.name,
          type: node.type,
          visible: "visible" in node ? node.visible : true,
          bounds: readBounds(node),
        };
        if (textContent !== undefined) {
          entry.characters = truncateText(textContent);
        }
        if (node.type === "TEXT") {
          if (typeof node.fontSize === "number") {
            entry.fontSize = roundNumber(node.fontSize, 4);
          }
          if (typeof node.fontName !== "symbol" && node.fontName?.family) {
            entry.fontFamily = node.fontName.family;
          }
        }
        matches.push(entry);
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
