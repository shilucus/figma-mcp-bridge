import { afterEach, describe, expect, test } from "bun:test";
import { getScreenshot } from "./screenshot";

const makePng = (width: number, height: number): Uint8Array => {
  const bytes = new Uint8Array(24);
  bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0);
  bytes.set([0x00, 0x00, 0x00, 0x0d], 8);
  bytes.set([0x49, 0x48, 0x44, 0x52], 12);
  bytes[16] = (width >>> 24) & 0xff;
  bytes[17] = (width >>> 16) & 0xff;
  bytes[18] = (width >>> 8) & 0xff;
  bytes[19] = width & 0xff;
  bytes[20] = (height >>> 24) & 0xff;
  bytes[21] = (height >>> 16) & 0xff;
  bytes[22] = (height >>> 8) & 0xff;
  bytes[23] = height & 0xff;
  return bytes;
};

const makeSceneNode = (id: string, name: string, bytes: Uint8Array, width = 100, height = 50) => ({
  id,
  name,
  type: "FRAME",
  width,
  height,
  exportAsync: async () => bytes,
});

const installFigma = (
  getNodeByIdAsync: (id: string) => Promise<unknown>,
  selection: unknown[] = []
) => {
  Object.assign(globalThis, {
    figma: {
      currentPage: { selection },
      getNodeByIdAsync,
      base64Encode: (bytes: Uint8Array) => Buffer.from(bytes).toString("base64"),
    },
  });
};

afterEach(() => {
  Reflect.deleteProperty(globalThis, "figma");
});

describe("getScreenshot", () => {
  test("decodes PNG IHDR dimensions into pixelWidth and pixelHeight", async () => {
    const png = makePng(200, 100);
    const frame = makeSceneNode("1:1", "Hero", png, 100, 50);
    installFigma(async (id) => (id === "1:1" ? frame : null));

    const result = await getScreenshot({ nodeIds: ["1:1"], params: { format: "PNG", scale: 2 } });
    expect(result.exports).toEqual([
      {
        nodeId: "1:1",
        nodeName: "Hero",
        format: "PNG",
        base64: Buffer.from(png).toString("base64"),
        width: 100,
        height: 50,
        pixelWidth: 200,
        pixelHeight: 100,
      },
    ]);
  });

  test("omits pixel dimensions for invalid PNG bytes and non-PNG formats", async () => {
    const badPng = new Uint8Array([1, 2, 3, 4]);
    const svgBytes = new TextEncoder().encode("<svg/>");
    const frame = makeSceneNode("1:2", "Icon", badPng, 24, 24);
    installFigma(async () => frame);

    const pngResult = await getScreenshot({ nodeIds: ["1:2"], params: { format: "PNG" } });
    expect("pixelWidth" in pngResult.exports[0]).toBe(false);
    expect("pixelHeight" in pngResult.exports[0]).toBe(false);

    const svgFrame = makeSceneNode("1:3", "Logo", svgBytes, 24, 24);
    installFigma(async () => svgFrame);
    const svgResult = await getScreenshot({ nodeIds: ["1:3"], params: { format: "SVG" } });
    expect(svgResult.exports[0].svg).toBe("<svg/>");
    expect("pixelWidth" in svgResult.exports[0]).toBe(false);
  });

  test("loads PAGE nodes and lists up to 10 top-level children in error", async () => {
    let loaded = false;
    const children = Array.from({ length: 12 }, (_, i) => ({
      id: `1:${i + 1}`,
      name: `Frame ${i + 1}`,
    }));
    const page = {
      id: "0:1",
      name: "Designs",
      type: "PAGE",
      children,
      loadAsync: async () => {
        loaded = true;
      },
    };
    installFigma(async () => page);

    await expect(getScreenshot({ nodeIds: ["0:1"], params: {} })).rejects.toThrow(
      `get_screenshot requires SceneNode(s) (e.g. FRAME, SECTION, INSTANCE), got PAGE "Designs" (0:1). Available top-level children: ${children
        .slice(0, 10)
        .map((c) => `${c.id} (${c.name})`)
        .join(", ")}`
    );
    expect(loaded).toBe(true);
  });

  test("handles missing IDs, empty selection, and single vs batch lookup rejections", async () => {
    installFigma(async () => null);
    await expect(getScreenshot({ nodeIds: ["9:9"], params: {} })).rejects.toThrow(
      "get_screenshot: node(s) not found or not exportable: 9:9"
    );
    await expect(getScreenshot({ nodeIds: [], params: {} })).rejects.toThrow(
      "No nodes to export. Select nodes or provide nodeId or nodeIds."
    );

    const valid = makeSceneNode("2:1", "Card", makePng(40, 20), 20, 10);
    installFigma(async (id) => {
      if (id === "2:1") return valid;
      throw new Error("boom");
    });

    await expect(getScreenshot({ nodeIds: ["9:8"], params: {} })).rejects.toThrow(
      'Node "9:8" could not be loaded'
    );
    const batch = await getScreenshot({ nodeIds: ["2:1", "9:8"], params: {} });
    expect(batch.exports).toHaveLength(1);
    expect(batch.exports[0].nodeId).toBe("2:1");
    expect(batch.missing).toEqual(["9:8"]);
  });

  test("isolates per-node exportAsync failures in batch mode and throws on single node", async () => {
    const okNode = makeSceneNode("3:1", "Ok", makePng(10, 10), 10, 10);
    const badNode = {
      id: "3:2",
      name: "Broken",
      type: "FRAME",
      width: 10,
      height: 10,
      exportAsync: async () => {
        throw new Error("render timeout");
      },
    };
    const lookup = new Map<string, unknown>([
      ["3:1", okNode],
      ["3:2", badNode],
    ]);
    installFigma(async (id) => lookup.get(id) ?? null);

    await expect(getScreenshot({ nodeIds: ["3:2"], params: {} })).rejects.toThrow(
      'get_screenshot failed to export "Broken" (3:2): render timeout'
    );

    const batch = await getScreenshot({ nodeIds: ["3:1", "3:2"], params: {} });
    expect(batch.exports.map((e) => e.nodeId)).toEqual(["3:1"]);
    expect(batch.failed).toEqual([{ nodeId: "3:2", nodeName: "Broken", error: "render timeout" }]);
    expect(batch.missing).toBeUndefined();
  });

  test("bounds batch exportAsync concurrency to 2 and preserves order", async () => {
    let active = 0;
    let maxActive = 0;
    const png = makePng(8, 8);
    const makeSlowNode = (id: string, delayMs: number) => ({
      id,
      name: id,
      type: "FRAME",
      width: 8,
      height: 8,
      exportAsync: async () => {
        active++;
        maxActive = Math.max(maxActive, active);
        await new Promise((resolve) => setTimeout(resolve, delayMs));
        active--;
        return png;
      },
    });
    const nodes = new Map<string, unknown>([
      ["4:1", makeSlowNode("4:1", 15)],
      ["4:2", makeSlowNode("4:2", 5)],
      ["4:3", makeSlowNode("4:3", 10)],
      ["4:4", makeSlowNode("4:4", 5)],
    ]);
    installFigma(async (id) => nodes.get(id) ?? null);

    const batch = await getScreenshot({ nodeIds: ["4:1", "4:2", "4:3", "4:4"], params: {} });
    expect(maxActive).toBeLessThanOrEqual(2);
    expect(batch.exports.map((e) => e.nodeId)).toEqual(["4:1", "4:2", "4:3", "4:4"]);
  });

  test("reports PAGE nodes in failed rather than missing for mixed batches", async () => {
    const frame = makeSceneNode("5:1", "Hero", makePng(10, 10), 10, 10);
    const page = { id: "0:5", name: "Cover", type: "PAGE", children: [] };
    const nodes = new Map<string, unknown>([
      ["5:1", frame],
      ["0:5", page],
    ]);
    installFigma(async (id) => nodes.get(id) ?? null);

    const batch = await getScreenshot({ nodeIds: ["5:1", "0:5", "9:9"], params: {} });
    expect(batch.exports.map((e) => e.nodeId)).toEqual(["5:1"]);
    expect(batch.missing).toEqual(["9:9"]);
    expect(batch.failed).toEqual([
      {
        nodeId: "0:5",
        nodeName: "Cover",
        error:
          'get_screenshot requires SceneNode(s) (e.g. FRAME, SECTION, INSTANCE), got PAGE "Cover" (0:5).',
      },
    ]);
  });
});
