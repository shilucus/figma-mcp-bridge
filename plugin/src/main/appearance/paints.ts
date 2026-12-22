import { parseHexColor, toHex } from "./colors";

export const solidPaint = (hex: string, opacity?: number): SolidPaint => ({
  type: "SOLID",
  color: parseHexColor(hex),
  opacity: opacity ?? 1,
});

export type GradientStopInput = { position: number; hex: string; opacity?: number };
export type GradientPaintType = GradientPaint["type"];

const GRADIENT_PAINT_TYPES: readonly GradientPaintType[] = [
  "GRADIENT_LINEAR",
  "GRADIENT_RADIAL",
  "GRADIENT_ANGULAR",
  "GRADIENT_DIAMOND",
];

export const isGradientPaintType = (value: string): value is GradientPaintType =>
  GRADIENT_PAINT_TYPES.some((type) => type === value);

const isTransformRow = (row: number[] | undefined): row is [number, number, number] =>
  row?.length === 3;

/** The schema checks the 2x3 shape; this narrows `number[][]` to Figma's tuple type. */
export const readTransform = (rows: number[][] | undefined): Transform | undefined => {
  const [first, second] = rows ?? [];
  return isTransformRow(first) && isTransformRow(second) ? [first, second] : undefined;
};

export const buildGradientPaint = (
  paintType: GradientPaintType,
  stops: GradientStopInput[],
  transform: Transform | undefined,
  opacity: number | undefined
): GradientPaint => {
  const colorStops = stops.map((stop) => {
    const rgb = parseHexColor(stop.hex);
    return {
      position: stop.position,
      color: { r: rgb.r, g: rgb.g, b: rgb.b, a: stop.opacity ?? 1 },
    };
  });
  // Identity transform: [[1,0,0],[0,1,0]] (Figma-default, horizontal L→R).
  const gradientTransform: Transform = transform ?? [
    [1, 0, 0],
    [0, 1, 0],
  ];
  return {
    type: paintType,
    gradientStops: colorStops,
    gradientTransform,
    opacity: opacity ?? 1,
  };
};

/**
 * A linear gradient transform for a CSS angle in degrees: 0 points up, 90 left to right,
 * 135 top-left to bottom-right. Figma's gradient runs along x of the transformed unit
 * square, so the first row projects onto the CSS gradient line, scaled so the corners land
 * on 0 and 1 (https://www.w3.org/TR/css-images-3/#linear-gradient-syntax). Measured in the
 * node's unit square, so the angle stretches with the node's aspect ratio.
 */
export const gradientTransformFromAngle = (degrees: number): Transform => {
  const radians = (degrees * Math.PI) / 180;
  const dx = Math.sin(radians);
  const dy = -Math.cos(radians);
  const length = Math.abs(dx) + Math.abs(dy);
  return [
    [dx / length, dy / length, 0.5 - (0.5 * (dx + dy)) / length],
    [-dy, dx, 0.5 + 0.5 * dy - 0.5 * dx],
  ];
};

/** Present only on hidden paints, which only restore snapshots include. */
type PaintVisibility = { visible?: false };

type PaintBlend = { blendMode?: string };

type SerializedSolidPaint = PaintVisibility &
  PaintBlend & {
    type: "SOLID";
    color: string;
    opacity?: number;
  };

type SerializedGradientPaint = PaintVisibility &
  PaintBlend & {
    type: GradientPaintType;
    gradientStops: { color: string; opacity: number; position: number }[];
    gradientTransform: Transform;
    opacity?: number;
  };

type SerializedImagePaint = PaintVisibility &
  PaintBlend & {
    type: "IMAGE";
    scaleMode: string;
    imageHash?: string | null;
    imageTransform?: Transform;
    opacity?: number;
    scalingFactor?: number;
    rotation?: number;
    filters?: Record<string, number>;
  };

type SerializedVideoPaint = PaintVisibility &
  PaintBlend & {
    type: "VIDEO";
    scaleMode: string;
    videoHash?: string | null;
    videoTransform?: Transform;
    opacity?: number;
    scalingFactor?: number;
    rotation?: number;
    filters?: Record<string, number>;
  };

export type SerializedPaint =
  | SerializedSolidPaint
  | SerializedGradientPaint
  | SerializedImagePaint
  | SerializedVideoPaint;

const roundNum = (value: number, decimals = 4): number => {
  if (!Number.isFinite(value)) return value;
  const rounded = Number(value.toFixed(decimals));
  return rounded === 0 ? 0 : rounded;
};

const roundTransform = (transform: Transform | undefined): Transform | undefined => {
  if (!transform) return undefined;
  return [
    [roundNum(transform[0][0], 4), roundNum(transform[0][1], 4), roundNum(transform[0][2], 4)],
    [roundNum(transform[1][0], 4), roundNum(transform[1][1], 4), roundNum(transform[1][2], 4)],
  ];
};

const serializeGradientStops = (
  stops: readonly ColorStop[]
): { color: string; opacity: number; position: number }[] =>
  stops.map((stop) => ({
    color: toHex(stop.color),
    opacity: roundNum(stop.color.a, 4),
    position: roundNum(stop.position, 4),
  }));

const serializeImageFilters = (filters: unknown): Record<string, number> | undefined => {
  if (!filters || typeof filters !== "object") return undefined;
  const out: Record<string, number> = {};
  for (const [key, value] of Object.entries(filters)) {
    if (typeof value === "number" && Number.isFinite(value)) {
      const rounded = roundNum(value, 4);
      if (rounded !== 0) {
        out[key] = rounded;
      }
    }
  }
  return Object.keys(out).length > 0 ? out : undefined;
};

/**
 * Visible solid, gradient, image and video paints, with colors as hex. `includeHidden` keeps hidden
 * paints too, marked `visible: false`, for snapshots that must restore every paint.
 */
export const serializePaints = (
  paints: readonly Paint[] | symbol | undefined,
  { includeHidden = false }: { includeHidden?: boolean } = {}
): SerializedPaint[] | "mixed" => {
  if (typeof paints === "symbol") return "mixed";
  if (!paints || !Array.isArray(paints)) return [];

  return paints
    .filter((paint) => includeHidden || paint.visible !== false)
    .flatMap((paint): SerializedPaint[] => {
      const visibility: PaintVisibility = paint.visible === false ? { visible: false } : {};
      const blend: PaintBlend =
        paint.blendMode && paint.blendMode !== "NORMAL" ? { blendMode: paint.blendMode } : {};
      const opacity = typeof paint.opacity === "number" ? roundNum(paint.opacity, 4) : undefined;
      switch (paint.type) {
        case "SOLID":
          return [
            {
              type: "SOLID",
              color: toHex(paint.color),
              opacity,
              ...blend,
              ...visibility,
            },
          ];
        case "GRADIENT_LINEAR":
        case "GRADIENT_RADIAL":
        case "GRADIENT_ANGULAR":
        case "GRADIENT_DIAMOND":
          return [
            {
              type: paint.type,
              gradientStops: serializeGradientStops(paint.gradientStops),
              gradientTransform: roundTransform(paint.gradientTransform)!,
              opacity,
              ...blend,
              ...visibility,
            },
          ];
        case "IMAGE": {
          const filters = serializeImageFilters(paint.filters);
          const rotation =
            typeof paint.rotation === "number" && Math.abs(paint.rotation) >= 0.01
              ? roundNum(paint.rotation, 2)
              : undefined;
          return [
            {
              type: "IMAGE",
              scaleMode: paint.scaleMode,
              imageHash: paint.imageHash,
              imageTransform: roundTransform(paint.imageTransform),
              opacity,
              ...(typeof paint.scalingFactor === "number"
                ? { scalingFactor: roundNum(paint.scalingFactor, 4) }
                : {}),
              ...(rotation !== undefined ? { rotation } : {}),
              ...(filters ? { filters } : {}),
              ...blend,
              ...visibility,
            },
          ];
        }
        case "VIDEO": {
          const filters = serializeImageFilters(paint.filters);
          const rotation =
            typeof paint.rotation === "number" && Math.abs(paint.rotation) >= 0.01
              ? roundNum(paint.rotation, 2)
              : undefined;
          return [
            {
              type: "VIDEO",
              scaleMode: paint.scaleMode,
              videoHash: paint.videoHash,
              videoTransform: roundTransform(paint.videoTransform),
              opacity,
              ...(typeof paint.scalingFactor === "number"
                ? { scalingFactor: roundNum(paint.scalingFactor, 4) }
                : {}),
              ...(rotation !== undefined ? { rotation } : {}),
              ...(filters ? { filters } : {}),
              ...blend,
              ...visibility,
            },
          ];
        }
        default:
          return [];
      }
    });
};
