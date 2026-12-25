import { findNodeByIdAsync, isSceneNode } from "../figma/lookup";
import type { OperationInput } from "../registry";
import { roundNumber } from "./serializeNode";

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a] as const;
const MAX_EXPORT_CONCURRENCY = 2;

type ExportedScreenshot = {
  nodeId: string;
  nodeName: string;
  format: string;
  base64: string;
  svg?: string;
  width: number;
  height: number;
  pixelWidth?: number;
  pixelHeight?: number;
};

type FailedScreenshot = {
  nodeId: string;
  nodeName: string;
  error: string;
};

const readUint32BE = (bytes: Uint8Array, offset: number): number =>
  ((bytes[offset] << 24) |
    (bytes[offset + 1] << 16) |
    (bytes[offset + 2] << 8) |
    bytes[offset + 3]) >>>
  0;

const readPngDimensions = (
  bytes: Uint8Array
): { pixelWidth: number; pixelHeight: number } | null => {
  if (bytes.length < 24) return null;
  for (let i = 0; i < PNG_SIGNATURE.length; i++) {
    if (bytes[i] !== PNG_SIGNATURE[i]) return null;
  }
  if (bytes[12] !== 0x49 || bytes[13] !== 0x48 || bytes[14] !== 0x44 || bytes[15] !== 0x52) {
    return null;
  }
  const pixelWidth = readUint32BE(bytes, 16);
  const pixelHeight = readUint32BE(bytes, 20);
  if (pixelWidth === 0 || pixelHeight === 0) return null;
  return { pixelWidth, pixelHeight };
};

const isContinuationByte = (byte: number | undefined): byte is number =>
  byte !== undefined && (byte & 0xc0) === 0x80;

/** Decodes UTF-8 bytes without assuming `TextDecoder` exists in Figma's plugin sandbox. */
const decodeUtf8 = (bytes: Uint8Array): string => {
  if (typeof TextDecoder === "function") {
    return new TextDecoder("utf-8").decode(bytes);
  }
  let out = "";
  let i = 0;
  while (i < bytes.length) {
    const b1 = bytes[i++];
    if (b1 < 0x80) {
      out += String.fromCharCode(b1);
    } else if (b1 >= 0xc2 && b1 < 0xe0) {
      const b2 = bytes[i];
      if (!isContinuationByte(b2)) {
        out += "\uFFFD";
        continue;
      }
      i++;
      out += String.fromCharCode(((b1 & 0x1f) << 6) | (b2 & 0x3f));
    } else if (b1 >= 0xe0 && b1 < 0xf0) {
      const b2 = bytes[i];
      const b3 = bytes[i + 1];
      if (!isContinuationByte(b2) || !isContinuationByte(b3)) {
        if (isContinuationByte(b2)) i++;
        out += "\uFFFD";
        continue;
      }
      i += 2;
      const codePoint = ((b1 & 0x0f) << 12) | ((b2 & 0x3f) << 6) | (b3 & 0x3f);
      if (codePoint < 0x800 || (codePoint >= 0xd800 && codePoint <= 0xdfff)) {
        out += "\uFFFD";
      } else {
        out += String.fromCharCode(codePoint);
      }
    } else if (b1 >= 0xf0 && b1 <= 0xf4) {
      const b2 = bytes[i];
      const b3 = bytes[i + 1];
      const b4 = bytes[i + 2];
      if (!isContinuationByte(b2) || !isContinuationByte(b3) || !isContinuationByte(b4)) {
        if (isContinuationByte(b2)) {
          i++;
          if (isContinuationByte(b3)) i++;
        }
        out += "\uFFFD";
        continue;
      }
      i += 3;
      const codePoint =
        ((b1 & 0x07) << 18) | ((b2 & 0x3f) << 12) | ((b3 & 0x3f) << 6) | (b4 & 0x3f);
      if (codePoint < 0x10000 || codePoint > 0x10ffff) {
        out += "\uFFFD";
      } else {
        const offset = codePoint - 0x10000;
        out += String.fromCharCode(0xd800 + (offset >> 10), 0xdc00 + (offset & 0x3ff));
      }
    } else {
      out += "\uFFFD";
    }
  }
  return out;
};

export const getScreenshot = async ({ nodeIds, params }: OperationInput<"get_screenshot">) => {
  const format = params.format ?? "PNG";
  if (
    params.scale !== undefined &&
    (!Number.isFinite(params.scale) || params.scale <= 0 || params.scale > 4)
  ) {
    throw new Error(`Invalid scale: ${String(params.scale)}. Expected 0 < scale <= 4.`);
  }
  const scale = params.scale ?? 2;
  const clip = params.clip === true;

  let targetNodes: SceneNode[];
  const missing: string[] = [];
  const failed: FailedScreenshot[] = [];
  const nonExportablePages: PageNode[] = [];
  const isBatch = nodeIds.length > 1;
  if (nodeIds.length > 0) {
    const resolved = await Promise.all(
      nodeIds.map(async (id) => {
        try {
          return { id, node: await findNodeByIdAsync(id) };
        } catch (err) {
          if (!isBatch) throw err;
          return { id, node: null };
        }
      })
    );
    targetNodes = [];
    for (const entry of resolved) {
      if (isSceneNode(entry.node)) {
        targetNodes.push(entry.node);
      } else if (entry.node?.type === "PAGE") {
        nonExportablePages.push(entry.node);
        if (isBatch) {
          failed.push({
            nodeId: entry.node.id,
            nodeName: entry.node.name,
            error: `get_screenshot requires SceneNode(s) (e.g. FRAME, SECTION, INSTANCE), got PAGE "${entry.node.name}" (${entry.node.id}).`,
          });
        } else {
          missing.push(entry.id);
        }
      } else {
        missing.push(entry.id);
      }
    }
  } else {
    targetNodes = [...figma.currentPage.selection];
  }

  if (targetNodes.length === 0) {
    if (nonExportablePages.length > 0) {
      const page = nonExportablePages[0];
      if (typeof page.loadAsync === "function") {
        await page.loadAsync();
      }
      const sampleChildren = page.children
        .slice(0, 10)
        .map((child) => `${child.id} (${child.name})`)
        .join(", ");
      const otherMissing = missing.filter((id) => !nonExportablePages.some((p) => p.id === id));
      throw new Error(
        `get_screenshot requires SceneNode(s) (e.g. FRAME, SECTION, INSTANCE), got PAGE "${page.name}" (${page.id}).${
          sampleChildren ? ` Available top-level children: ${sampleChildren}` : ""
        }${otherMissing.length > 0 ? ` Also missing or not exportable: ${otherMissing.join(", ")}.` : ""}`
      );
    }
    if (missing.length > 0) {
      throw new Error(`get_screenshot: node(s) not found or not exportable: ${missing.join(", ")}`);
    }
    throw new Error("No nodes to export. Select nodes or provide nodeId or nodeIds.");
  }

  const exportOne = async (node: SceneNode): Promise<ExportedScreenshot> => {
    const commonSettings = clip ? { contentsOnly: true, useAbsoluteBounds: true } : {};
    const settings: ExportSettings =
      format === "SVG"
        ? { format: "SVG", ...commonSettings }
        : format === "PDF"
          ? { format: "PDF", ...commonSettings }
          : format === "JPG"
            ? {
                format: "JPG",
                constraint: { type: "SCALE", value: scale },
                ...commonSettings,
              }
            : {
                format: "PNG",
                constraint: { type: "SCALE", value: scale },
                ...commonSettings,
              };

    const bytes = await node.exportAsync(settings);
    const base64 = figma.base64Encode(bytes);
    const svg = format === "SVG" ? decodeUtf8(bytes) : undefined;
    const pngDims = format === "PNG" ? readPngDimensions(bytes) : null;
    return {
      nodeId: node.id,
      nodeName: node.name,
      format,
      base64,
      ...(svg !== undefined ? { svg } : {}),
      width: roundNumber(node.width, 2),
      height: roundNumber(node.height, 2),
      ...(pngDims ?? {}),
    };
  };

  const exportResults: Array<ExportedScreenshot | null> = new Array(targetNodes.length).fill(null);
  let nextIndex = 0;
  const workerCount = Math.min(MAX_EXPORT_CONCURRENCY, targetNodes.length);
  const workers = Array.from({ length: workerCount }, async () => {
    while (nextIndex < targetNodes.length) {
      const index = nextIndex++;
      const node = targetNodes[index];
      try {
        exportResults[index] = await exportOne(node);
      } catch (err) {
        const detail = err instanceof Error ? err.message : String(err);
        if (!isBatch) {
          throw new Error(`get_screenshot failed to export "${node.name}" (${node.id}): ${detail}`);
        }
        failed.push({ nodeId: node.id, nodeName: node.name, error: detail });
      }
    }
  });
  await Promise.all(workers);

  const exports = exportResults.filter((item): item is ExportedScreenshot => item !== null);
  return {
    exports,
    ...(missing.length > 0 ? { missing } : {}),
    ...(failed.length > 0 ? { failed } : {}),
  };
};
