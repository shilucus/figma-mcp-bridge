import { ensureOwningPageLoaded, findNodeByIdAsync } from "../figma/lookup";
import type { OperationInput } from "../registry";

const DEFAULT_MAX_VISITED = 20_000;

/**
 * Counts unique font family/style pairs used in a page or subtree, resolving
 * mixed-font text ranges via `getRangeAllFontNames` when available.
 */
export const getFonts = async ({ nodeIds, params }: OperationInput<"get_fonts">) => {
  const scopeId = nodeIds[0];
  const root = scopeId ? await findNodeByIdAsync(scopeId) : figma.currentPage;
  if (!root || root.type === "DOCUMENT") {
    throw new Error(scopeId ? `Node not found: ${scopeId}` : "Current page is unavailable");
  }
  await ensureOwningPageLoaded(root);

  const includeHidden = params.includeHidden === true;
  const counts = new Map<string, { family: string; style: string; nodeCount: number }>();

  const recordFont = (font: FontName, seenOnNode: Set<string>) => {
    const key = `${font.family}::${font.style}`;
    if (seenOnNode.has(key)) return;
    seenOnNode.add(key);
    const existing = counts.get(key);
    if (existing) {
      existing.nodeCount++;
    } else {
      counts.set(key, { family: font.family, style: font.style, nodeCount: 1 });
    }
  };

  let truncated = false;
  let visited = 0;
  const stack: Array<SceneNode | PageNode> = [root];

  while (stack.length > 0) {
    const node = stack.pop()!;
    if (!includeHidden && "visible" in node && node.visible === false) {
      continue;
    }
    if (visited >= DEFAULT_MAX_VISITED) {
      truncated = true;
      break;
    }
    visited++;
    if (node.type === "TEXT") {
      const seenOnNode = new Set<string>();
      if (typeof node.fontName === "symbol") {
        if (typeof node.getRangeAllFontNames === "function" && node.characters.length > 0) {
          try {
            for (const font of node.getRangeAllFontNames(0, node.characters.length)) {
              recordFont(font, seenOnNode);
            }
          } catch {
            // Skip unreadable mixed ranges without aborting the scan.
          }
        }
      } else if (node.fontName) {
        recordFont(node.fontName, seenOnNode);
      }
    }
    if ("children" in node) {
      for (let i = node.children.length - 1; i >= 0; i--) {
        stack.push(node.children[i]);
      }
    }
  }

  const fonts = Array.from(counts.values()).sort((a, b) => b.nodeCount - a.nodeCount);
  return {
    count: fonts.length,
    truncated,
    fonts,
  };
};
