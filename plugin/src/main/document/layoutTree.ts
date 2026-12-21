import type { OperationInput } from "../registry";

const findOwningPageId = (node: BaseNode): string => {
  for (let current: BaseNode | null = node; current; current = current.parent) {
    if (current.type === "PAGE") return current.id;
  }
  return figma.currentPage.id;
};

/** Read-only geometry, deliberately independent of screenshot export. */
async function readLayoutTree(rootId: string, maxNodes = 2000, includeHidden = false) {
  const root = await figma.getNodeByIdAsync(rootId);
  if (!root || root.type === "DOCUMENT") {
    throw new Error(`Node not found: ${rootId}`);
  }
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
      localSize: { width: node.width, height: node.height },
      absoluteTransform: node.absoluteTransform,
      absoluteBoundingBox: node.absoluteBoundingBox,
      absoluteRenderBounds: "absoluteRenderBounds" in node ? node.absoluteRenderBounds : null,
      clipsContent: "clipsContent" in node ? node.clipsContent : false,
    });
    if ("children" in node) for (const child of node.children) visit(child, depth + 1);
  }
  visit(root, 0);
  return {
    schemaVersion: 1,
    snapshotId: new Date().toISOString(),
    atomicWithScreenshot: false,
    fileKey: figma.fileKey ?? null,
    fileName: figma.root.name,
    pageId: findOwningPageId(root),
    rootId,
    truncated,
    nodes,
    capture: {
      coordinateSpace: "document-absolute",
      window: root.absoluteBoundingBox,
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
