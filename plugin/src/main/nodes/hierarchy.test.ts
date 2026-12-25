import { afterEach, describe, expect, test } from "bun:test";
import { reorderNodes, reparentNodes } from "./hierarchy";

type FakeNode = {
  id: string;
  name: string;
  type: string;
  parent: FakeParent | null;
};

type FakeParent = {
  id: string;
  name: string;
  type: string;
  children: FakeNode[];
  appendChild: (node: FakeNode) => void;
  insertChild: (index: number, node: FakeNode) => void;
};

const makeParent = (id: string, childIds: string[]): FakeParent => {
  const parent: FakeParent = {
    id,
    name: id,
    type: "FRAME",
    children: [],
    appendChild(node: FakeNode) {
      if (node.parent) {
        const oldIdx = node.parent.children.indexOf(node);
        if (oldIdx !== -1) node.parent.children.splice(oldIdx, 1);
      }
      parent.children.push(node);
      node.parent = parent;
    },
    insertChild(index: number, node: FakeNode) {
      const oldIdx = parent.children.indexOf(node);
      if (oldIdx !== -1) parent.children.splice(oldIdx, 1);
      parent.children.splice(index, 0, node);
      node.parent = parent;
    },
  };
  parent.children = childIds.map((childId) => ({
    id: childId,
    name: childId,
    type: "RECTANGLE",
    parent,
  }));
  return parent;
};

const installNodes = (allNodes: Array<FakeNode | FakeParent>) => {
  const byId = new Map(allNodes.map((n) => [n.id, n]));
  Object.assign(globalThis, {
    figma: {
      getNodeByIdAsync: async (id: string) => byId.get(id) ?? null,
    },
  });
};

afterEach(() => {
  Reflect.deleteProperty(globalThis, "figma");
});

describe("reorderNodes", () => {
  test("preserves relative order for bringToFront and sendToBack", async () => {
    const parent = makeParent("p:1", ["a", "b", "c", "d", "e"]);
    installNodes([parent, ...parent.children]);

    const frontRes = await reorderNodes({
      nodeIds: ["c", "b"],
      params: { order: "bringToFront" },
    });
    expect(parent.children.map((n) => n.id)).toEqual(["a", "d", "e", "b", "c"]);
    expect(frontRes.results).toEqual([
      { nodeId: "c", nodeName: "c", previousIndex: 2, index: 4 },
      { nodeId: "b", nodeName: "b", previousIndex: 1, index: 3 },
    ]);

    const backRes = await reorderNodes({
      nodeIds: ["e", "d"],
      params: { order: "sendToBack" },
    });
    expect(parent.children.map((n) => n.id)).toEqual(["d", "e", "a", "b", "c"]);
    expect(backRes.results).toEqual([
      { nodeId: "e", nodeName: "e", previousIndex: 2, index: 1 },
      { nodeId: "d", nodeName: "d", previousIndex: 1, index: 0 },
    ]);
  });

  test("shifts adjacent selections together on bringForward and sendBackward without cancelling", async () => {
    const parent = makeParent("p:1", ["a", "b", "c", "d", "e"]);
    installNodes([parent, ...parent.children]);

    await reorderNodes({ nodeIds: ["b", "c"], params: { order: "bringForward" } });
    expect(parent.children.map((n) => n.id)).toEqual(["a", "d", "b", "c", "e"]);

    // Top-pinned pair stays in order at the front.
    await reorderNodes({ nodeIds: ["c", "e"], params: { order: "bringForward" } });
    expect(parent.children.map((n) => n.id)).toEqual(["a", "d", "b", "c", "e"]);

    await reorderNodes({ nodeIds: ["c", "b"], params: { order: "sendBackward" } });
    expect(parent.children.map((n) => n.id)).toEqual(["a", "b", "c", "d", "e"]);

    // Bottom-pinned pair stays in order at the back.
    await reorderNodes({ nodeIds: ["a", "b"], params: { order: "sendBackward" } });
    expect(parent.children.map((n) => n.id)).toEqual(["a", "b", "c", "d", "e"]);
  });

  test("validates all targets and reorderable parents before mutating any node", async () => {
    const parent = makeParent("p:1", ["a", "b", "c"]);
    const orphan: FakeNode = { id: "orphan", name: "orphan", type: "RECTANGLE", parent: null };
    installNodes([parent, ...parent.children, orphan]);

    await expect(
      reorderNodes({ nodeIds: ["a", "missing"], params: { order: "bringToFront" } })
    ).rejects.toThrow("Node not found: missing");
    expect(parent.children.map((n) => n.id)).toEqual(["a", "b", "c"]);

    await expect(
      reorderNodes({ nodeIds: ["a", "orphan"], params: { order: "bringToFront" } })
    ).rejects.toThrow("Node orphan has no reorderable parent");
    expect(parent.children.map((n) => n.id)).toEqual(["a", "b", "c"]);
  });
});

describe("reparentNodes", () => {
  test("validates all target nodes before moving any node", async () => {
    const src = makeParent("src", ["a", "b"]);
    const dest = makeParent("dest", []);
    installNodes([src, dest, ...src.children]);

    await expect(
      reparentNodes({ nodeIds: ["a", "missing"], params: { parentId: "dest" } })
    ).rejects.toThrow("Node not found: missing");
    expect(src.children.map((n) => n.id)).toEqual(["a", "b"]);
    expect(dest.children).toEqual([]);
  });
});
