import { ensureOwningPageLoaded, findNodeByIdAsync } from "../figma/lookup";
import type { OperationInput } from "../registry";
import { roundNumber } from "./serializeNode";

const DEFAULT_SEARCH_LIMIT = 50;
const DEFAULT_MAX_VISITED = 20_000;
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
  const root = scopeId ? await findNodeByIdAsync(scopeId) : figma.currentPage;
  if (!root || root.type === "DOCUMENT") {
    throw new Error(scopeId ? `Node not found: ${scopeId}` : "Current page is unavailable");
  }
  await ensureOwningPageLoaded(root);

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
  let visited = 0;
  const stack: Array<SceneNode | PageNode> = [root];

  while (stack.length > 0) {
    const node = stack.pop()!;
    if ("visible" in node && !includeHidden && node.visible === false) {
      continue;
    }
    if (visited >= DEFAULT_MAX_VISITED) {
      truncated = true;
      break;
    }
    visited++;

    if (node !== root) {
      const textContent = readTextContent(node);
      const nameMatches = !query || node.name.toLowerCase().includes(query);
      const textMatches =
        matchText && textContent !== undefined && textContent.toLowerCase().includes(query);
      const typeMatches = !typeFilter || typeFilter.has(node.type);
      if ((nameMatches || textMatches) && typeMatches) {
        if (matches.length >= limit) {
          truncated = true;
          break;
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
      for (let i = node.children.length - 1; i >= 0; i--) {
        stack.push(node.children[i]);
      }
    }
  }

  return {
    count: matches.length,
    truncated,
    nodes: matches,
  };
};

const CONTAINER_STOP_TYPES = new Set<string>(["DOCUMENT", "PAGE", "SECTION"]);

const buildScreenAndPath = (
  node: SceneNode | PageNode
): { screen: { id: string; name: string; type: string } | null; path: string[] } => {
  const chain: Array<SceneNode | PageNode> = [];
  for (let current: BaseNode | null = node; current; current = current.parent) {
    if (CONTAINER_STOP_TYPES.has(current.type)) break;
    chain.push(current as SceneNode);
  }
  chain.reverse();
  const top = chain[0];
  return {
    screen: top ? { id: top.id, name: top.name, type: top.type } : null,
    path: chain.map((item) => item.name),
  };
};

/** Reads Dev Mode / designer annotations under a node or the current page. */
export const getAnnotations = async ({ nodeIds }: OperationInput<"get_annotations">) => {
  const scopeId = nodeIds[0];
  const root = scopeId ? await findNodeByIdAsync(scopeId) : figma.currentPage;
  if (!root || root.type === "DOCUMENT") {
    throw new Error(scopeId ? `Node not found: ${scopeId}` : "Current page is unavailable");
  }
  await ensureOwningPageLoaded(root);

  const annotatedNodes: Array<{
    nodeId: string;
    name: string;
    screen: { id: string; name: string; type: string } | null;
    path: string[];
    visible: boolean;
    bounds?: { x: number; y: number; width: number; height: number };
    annotations: readonly Annotation[];
  }> = [];
  let truncated = false;
  let visited = 0;
  const stack: Array<SceneNode | PageNode> = [root];

  while (stack.length > 0) {
    if (visited >= DEFAULT_MAX_VISITED) {
      truncated = true;
      break;
    }
    const node = stack.pop()!;
    visited++;
    if ("annotations" in node && Array.isArray(node.annotations) && node.annotations.length > 0) {
      const { screen, path } = buildScreenAndPath(node);
      annotatedNodes.push({
        nodeId: node.id,
        name: node.name,
        screen,
        path,
        visible: "visible" in node ? node.visible : true,
        bounds: readBounds(node),
        annotations: node.annotations,
      });
    }
    if ("children" in node) {
      for (let i = node.children.length - 1; i >= 0; i--) {
        stack.push(node.children[i]);
      }
    }
  }

  return {
    count: annotatedNodes.length,
    truncated,
    annotatedNodes,
  };
};
