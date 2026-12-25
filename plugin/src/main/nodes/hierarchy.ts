import { getParentNodeById, getSceneNodeById, supportsChildren } from "../figma/lookup";
import type { OperationInput } from "../registry";

export const reparentNodes = async ({ nodeIds, params }: OperationInput<"reparent_nodes">) => {
  if (nodeIds.length === 0) {
    throw new Error("nodeIds is required for reparent_nodes");
  }
  const parent = await getParentNodeById(params.parentId);
  const nodes = await Promise.all(nodeIds.map((nodeId) => getSceneNodeById(nodeId)));
  const moved = [];

  for (const node of nodes) {
    parent.appendChild(node);
    moved.push({
      nodeId: node.id,
      nodeName: node.name,
      parentId: node.parent?.id,
    });
  }

  return {
    movedCount: moved.length,
    moved,
  };
};

export const groupNodes = async ({ nodeIds, params }: OperationInput<"group_nodes">) => {
  if (nodeIds.length === 0) {
    throw new Error("nodeIds is required for group_nodes");
  }

  const nodes = await Promise.all(nodeIds.map((nodeId) => getSceneNodeById(nodeId)));

  let parent: BaseNode & ChildrenMixin;
  if (params.parentId !== undefined) {
    parent = await getParentNodeById(params.parentId);
  } else {
    const parents = new Set(nodes.map((n) => n.parent?.id));
    if (parents.size !== 1 || parents.has(undefined)) {
      throw new Error(
        "group_nodes requires all nodes to share a parent, or pass parentId explicitly"
      );
    }
    const sharedParent = nodes[0].parent;
    if (!sharedParent || !supportsChildren(sharedParent)) {
      throw new Error("Shared parent does not support children");
    }
    parent = sharedParent;
  }

  const group = figma.group(nodes, parent);
  if (params.name !== undefined) {
    group.name = params.name;
  }

  return {
    nodeId: group.id,
    nodeName: group.name,
    parentId: group.parent?.id,
    childIds: group.children.map((c) => c.id),
  };
};

export const ungroupNode = async ({ nodeIds }: OperationInput<"ungroup_node">) => {
  const nodeId = nodeIds[0];
  if (!nodeId) {
    throw new Error("nodeIds is required for ungroup_node");
  }

  const node = await getSceneNodeById(nodeId);
  if (node.type !== "GROUP" && node.type !== "FRAME") {
    throw new Error(`ungroup_node only works on GROUP or FRAME nodes, got ${node.type}`);
  }

  const parentId = node.parent?.id;
  const orphans = figma.ungroup(node);

  return {
    parentId,
    orphanIds: orphans.map((o) => o.id),
  };
};

const isReorderableParent = (node: BaseNode | null): node is BaseNode & ChildrenMixin =>
  node !== null && "children" in node && "insertChild" in node;

/** Reorders one or more nodes within their current parent container's layer stack. */
export const reorderNodes = async ({ nodeIds, params }: OperationInput<"reorder_nodes">) => {
  if (nodeIds.length === 0) {
    throw new Error("nodeIds is required for reorder_nodes");
  }
  const nodes = await Promise.all(nodeIds.map((id) => getSceneNodeById(id)));
  const seenIds = new Set<string>();
  const uniqueNodes: Array<{
    node: SceneNode;
    parent: BaseNode & ChildrenMixin;
    previousIndex: number;
  }> = [];
  const groups = new Map<
    BaseNode & ChildrenMixin,
    Array<{ node: SceneNode; previousIndex: number }>
  >();

  // Validate every target and parent before mutating any layer order.
  for (const node of nodes) {
    if (seenIds.has(node.id)) continue;
    seenIds.add(node.id);
    const parent = node.parent;
    if (!isReorderableParent(parent)) {
      throw new Error(`Node ${node.id} has no reorderable parent`);
    }
    const previousIndex = parent.children.indexOf(node);
    if (previousIndex === -1) {
      throw new Error(`Node ${node.id} is not a child of its parent`);
    }
    const entry = { node, previousIndex };
    uniqueNodes.push({ ...entry, parent });
    const list = groups.get(parent) ?? [];
    list.push(entry);
    groups.set(parent, list);
  }

  for (const [parent, entries] of groups) {
    switch (params.order) {
      case "bringToFront": {
        entries.sort((a, b) => a.previousIndex - b.previousIndex);
        const lastIndex = parent.children.length - 1;
        for (const { node } of entries) {
          parent.insertChild(lastIndex, node);
        }
        break;
      }
      case "sendToBack": {
        entries.sort((a, b) => b.previousIndex - a.previousIndex);
        for (const { node } of entries) {
          parent.insertChild(0, node);
        }
        break;
      }
      case "bringForward": {
        entries.sort((a, b) => b.previousIndex - a.previousIndex);
        let upperBound = parent.children.length - 1;
        for (const { node, previousIndex } of entries) {
          const targetIndex = Math.min(previousIndex + 1, upperBound);
          if (targetIndex !== previousIndex) {
            parent.insertChild(targetIndex, node);
          }
          upperBound = targetIndex - 1;
        }
        break;
      }
      case "sendBackward": {
        entries.sort((a, b) => a.previousIndex - b.previousIndex);
        let lowerBound = 0;
        for (const { node, previousIndex } of entries) {
          const targetIndex = Math.max(previousIndex - 1, lowerBound);
          if (targetIndex !== previousIndex) {
            parent.insertChild(targetIndex, node);
          }
          lowerBound = targetIndex + 1;
        }
        break;
      }
    }
  }

  const results = uniqueNodes.map(({ node, parent, previousIndex }) => ({
    nodeId: node.id,
    nodeName: node.name,
    previousIndex,
    index: parent.children.indexOf(node),
  }));

  return {
    reorderedCount: results.length,
    results,
  };
};
