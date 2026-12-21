import { ensureOwningPageLoaded } from "../figma/lookup";
import type { OperationInput } from "../registry";

/**
 * Counts unique font family/style pairs used in a page or subtree, resolving
 * mixed-font text ranges via `getRangeAllFontNames` when available.
 */
export const getFonts = async ({ nodeIds, params }: OperationInput<"get_fonts">) => {
  const scopeId = nodeIds[0];
  const root = scopeId ? await figma.getNodeByIdAsync(scopeId) : figma.currentPage;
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

  const walk = (node: SceneNode | PageNode) => {
    if (!includeHidden && "visible" in node && node.visible === false) {
      return;
    }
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
      for (const child of node.children) walk(child);
    }
  };

  walk(root);
  const fonts = Array.from(counts.values()).sort((a, b) => b.nodeCount - a.nodeCount);
  return {
    count: fonts.length,
    fonts,
  };
};
