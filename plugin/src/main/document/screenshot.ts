import { isSceneNode } from "../figma/lookup";
import type { OperationInput } from "../registry";
import { roundNumber } from "./serializeNode";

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
    } else if (b1 >= 0xc0 && b1 < 0xe0) {
      const b2 = bytes[i++] & 0x3f;
      out += String.fromCharCode(((b1 & 0x1f) << 6) | b2);
    } else if (b1 >= 0xe0 && b1 < 0xf0) {
      const b2 = bytes[i++] & 0x3f;
      const b3 = bytes[i++] & 0x3f;
      out += String.fromCharCode(((b1 & 0x0f) << 12) | (b2 << 6) | b3);
    } else {
      const b2 = bytes[i++] & 0x3f;
      const b3 = bytes[i++] & 0x3f;
      const b4 = bytes[i++] & 0x3f;
      const codePoint = ((b1 & 0x07) << 18) | (b2 << 12) | (b3 << 6) | b4;
      const offset = codePoint - 0x10000;
      out += String.fromCharCode(0xd800 + (offset >> 10), 0xdc00 + (offset & 0x3ff));
    }
  }
  return out;
};

export const getScreenshot = async ({ nodeIds, params }: OperationInput<"get_screenshot">) => {
  const format = params.format ?? "PNG";
  const scale = params.scale ?? 2;
  const clip = params.clip === true;

  const targetNodes =
    nodeIds.length > 0
      ? (await Promise.all(nodeIds.map((id) => figma.getNodeByIdAsync(id)))).filter(isSceneNode)
      : [...figma.currentPage.selection];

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

  return { exports };
};
