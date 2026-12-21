import { isSceneNode } from "../figma/lookup";
import type { OperationInput } from "../registry";
import { roundNumber } from "./serializeNode";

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
  if (nodeIds.length > 0) {
    const resolved = await Promise.all(
      nodeIds.map(async (id) => ({ id, node: await figma.getNodeByIdAsync(id) }))
    );
    targetNodes = [];
    for (const entry of resolved) {
      if (isSceneNode(entry.node)) {
        targetNodes.push(entry.node);
      } else {
        missing.push(entry.id);
      }
    }
  } else {
    targetNodes = [...figma.currentPage.selection];
  }

  if (targetNodes.length === 0) {
    throw new Error("No nodes to export. Select nodes or provide nodeId or nodeIds.");
  }

  const exports = await Promise.all(
    targetNodes.map(async (node) => {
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
      return {
        nodeId: node.id,
        nodeName: node.name,
        format,
        base64,
        ...(svg !== undefined ? { svg } : {}),
        width: roundNumber(node.width, 2),
        height: roundNumber(node.height, 2),
      };
    })
  );

  return {
    exports,
    ...(missing.length > 0 ? { missing } : {}),
  };
};
