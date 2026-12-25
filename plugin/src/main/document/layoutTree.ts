import { getFileKey } from "../figma/fileKey";
import { ensureOwningPageLoaded, findNodeByIdAsync } from "../figma/lookup";
import type { OperationInput } from "../registry";
import { roundNumber } from "./serializeNode";

const roundRect = (rect: Rect | null | undefined): Rect | null =>
  rect
    ? {
        x: roundNumber(rect.x, 2),
        y: roundNumber(rect.y, 2),
        width: roundNumber(rect.width, 2),
        height: roundNumber(rect.height, 2),
      }
    : null;

const roundTransform = (transform: Transform | null | undefined): Transform | null =>
  transform
    ? [
        [
          roundNumber(transform[0][0], 4),
          roundNumber(transform[0][1], 4),
          roundNumber(transform[0][2], 2),
        ],
        [
          roundNumber(transform[1][0], 4),
          roundNumber(transform[1][1], 4),
          roundNumber(transform[1][2], 2),
        ],
      ]
    : null;

const findOwningPageId = (node: BaseNode): string => {
  for (let current: BaseNode | null = node; current; current = current.parent) {
    if (current.type === "PAGE") return current.id;
  }
  return figma.currentPage.id;
};

/** Read-only geometry, deliberately independent of screenshot export. */
async function readLayoutTree(rootId: string, maxNodes = 2000, includeHidden = false) {
  const root = await findNodeByIdAsync(rootId);
  if (!root || root.type === "DOCUMENT") {
    throw new Error(`Node not found: ${rootId}`);
  }
  await ensureOwningPageLoaded(root);
  if (root.type === "PAGE") {
    const sampleChildren = root.children
      .slice(0, 10)
      .map((child) => `${child.id} (${child.name})`)
      .join(", ");
    throw new Error(
      `get_layout_tree requires a SceneNode (e.g. FRAME, SECTION, INSTANCE), got PAGE "${root.name}" (${root.id}).${
        sampleChildren ? ` Available top-level children: ${sampleChildren}` : ""
      }`
    );
  }
  const nodes: unknown[] = [];
  let truncated = false;
  function visit(node: SceneNode, depth: number) {
    if (!includeHidden && node.visible === false) return;
    if (nodes.length >= maxNodes || depth > 100) {
      truncated = true;
      return;
    }
    nodes.push({
      id: node.id,
      parentId: node.parent?.id,
      name: node.name,
      type: node.type,
      visible: node.visible,
      localSize: { width: roundNumber(node.width, 2), height: roundNumber(node.height, 2) },
      absoluteTransform: roundTransform(node.absoluteTransform),
      absoluteBoundingBox: roundRect(node.absoluteBoundingBox),
      absoluteRenderBounds:
        "absoluteRenderBounds" in node ? roundRect(node.absoluteRenderBounds) : null,
      clipsContent: "clipsContent" in node ? node.clipsContent : false,
    });
    if ("children" in node) for (const child of node.children) visit(child, depth + 1);
  }
  visit(root, 0);
  return {
    schemaVersion: 1,
    snapshotId: new Date().toISOString(),
    atomicWithScreenshot: false,
    fileKey: getFileKey(),
    fileName: figma.root.name,
    pageId: findOwningPageId(root),
    rootId,
    truncated,
    nodes,
    capture: {
      coordinateSpace: "document-absolute",
      window: roundRect(root.absoluteBoundingBox),
      exportSettings: {
        format: "PNG",
        contentsOnly: true,
        useAbsoluteBounds: true,
        constraint: { type: "SCALE", value: 1 },
      },
      dimensionsAreMeasuredFromImage: false,
      clipping:
        "Rectangles are layout AABBs; ancestor masks and painted visibility are not evaluated.",
    },
  };
}

export const getLayoutTree = async ({ nodeIds, params }: OperationInput<"get_layout_tree">) => {
  const rootId = nodeIds[0];
  if (!rootId) throw new Error("rootId is required");
  return readLayoutTree(rootId, params.maxNodes, params.includeHidden === true);
};
