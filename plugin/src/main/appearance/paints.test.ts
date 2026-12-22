import { describe, expect, test } from "bun:test";
import {
  buildGradientPaint,
  gradientTransformFromAngle,
  isGradientPaintType,
  serializePaints,
  solidPaint,
} from "./paints";

test("solidPaint parses hex and defaults opacity to 1", () => {
  expect(solidPaint("#ff0000")).toEqual({ type: "SOLID", color: { r: 1, g: 0, b: 0 }, opacity: 1 });
  expect(solidPaint("000", 0.4)).toEqual({
    type: "SOLID",
    color: { r: 0, g: 0, b: 0 },
    opacity: 0.4,
  });
});

describe("buildGradientPaint", () => {
  const stops = [
    { position: 0, hex: "#000000" },
    { position: 1, hex: "#ffffff", opacity: 0.5 },
  ];

  test("defaults to the identity transform, opaque stops and full opacity", () => {
    expect(buildGradientPaint("GRADIENT_LINEAR", stops, undefined, undefined)).toEqual({
      type: "GRADIENT_LINEAR",
      gradientStops: [
        { position: 0, color: { r: 0, g: 0, b: 0, a: 1 } },
        { position: 1, color: { r: 1, g: 1, b: 1, a: 0.5 } },
      ],
      gradientTransform: [
        [1, 0, 0],
        [0, 1, 0],
      ],
      opacity: 1,
    });
  });

  test("keeps a provided transform and opacity", () => {
    const transform: Transform = [
      [0, 1, 0],
      [-1, 0, 1],
    ];
    const paint = buildGradientPaint("GRADIENT_RADIAL", stops, transform, 0.3);
    expect(paint.gradientTransform).toEqual(transform);
    expect(paint.opacity).toBe(0.3);
  });
});

test("isGradientPaintType accepts only Figma's gradient paint types", () => {
  expect(isGradientPaintType("GRADIENT_DIAMOND")).toBe(true);
  expect(isGradientPaintType("GRADIENT_CONIC")).toBe(false);
});

describe("serializePaints", () => {
  test("reports mixed paints and treats missing paints as empty", () => {
    expect(serializePaints(Symbol("mixed"))).toBe("mixed");
    expect(serializePaints(undefined)).toEqual([]);
  });

  test("keeps visible solid, gradient and image paints with hex colors", () => {
    const transform: Transform = [
      [1, 0, 0],
      [0, 1, 0],
    ];
    expect(
      serializePaints([
        { type: "SOLID", color: { r: 1, g: 0.5, b: 0 }, opacity: 0.8 },
        { type: "SOLID", color: { r: 0, g: 0, b: 0 }, visible: false },
        {
          type: "GRADIENT_ANGULAR",
          gradientTransform: transform,
          gradientStops: [
            { position: 0, color: { r: 0, g: 0, b: 1, a: 0.25 } },
            { position: 1, color: { r: 1, g: 1, b: 1, a: 1 } },
          ],
        },
        { type: "IMAGE", scaleMode: "FILL", imageHash: "abc" },
        { type: "VIDEO", scaleMode: "FILL", videoHash: "def" },
      ])
    ).toEqual([
      { type: "SOLID", color: "#ff8000", opacity: 0.8 },
      {
        type: "GRADIENT_ANGULAR",
        gradientStops: [
          { color: "#0000ff", opacity: 0.25, position: 0 },
          { color: "#ffffff", opacity: 1, position: 1 },
        ],
        gradientTransform: transform,
        opacity: undefined,
      },
      {
        type: "IMAGE",
        scaleMode: "FILL",
        imageHash: "abc",
        imageTransform: undefined,
        opacity: undefined,
      },
      {
        type: "VIDEO",
        scaleMode: "FILL",
        videoHash: "def",
        videoTransform: undefined,
        opacity: undefined,
      },
    ]);
  });

  test("keeps hidden paints marked visible: false when asked to", () => {
    expect(
      serializePaints(
        [
          { type: "SOLID", color: { r: 1, g: 1, b: 1 }, opacity: 1 },
          { type: "SOLID", color: { r: 0, g: 0, b: 0 }, opacity: 1, visible: false },
        ],
        { includeHidden: true }
      )
    ).toEqual([
      { type: "SOLID", color: "#ffffff", opacity: 1 },
      { type: "SOLID", color: "#000000", opacity: 1, visible: false },
    ]);
  });

  test("rounds float32 noise in opacity, stops, and transforms", () => {
    expect(
      serializePaints([
        {
          type: "SOLID",
          color: { r: 0, g: 0, b: 0 },
          opacity: 0.10000000149011612,
        },
        {
          type: "GRADIENT_LINEAR",
          opacity: 0.6000000238418579,
          gradientTransform: [
            [0.35625001788139343, 0, -7.105427357601002e-15],
            [0, 1, 0],
          ],
          gradientStops: [
            { position: 0.3333333432674408, color: { r: 1, g: 1, b: 1, a: 0.4000000059604645 } },
            { position: 1, color: { r: 0, g: 0, b: 0, a: 1 } },
          ],
        },
      ])
    ).toEqual([
      { type: "SOLID", color: "#000000", opacity: 0.1 },
      {
        type: "GRADIENT_LINEAR",
        opacity: 0.6,
        gradientTransform: [
          [0.3563, 0, 0],
          [0, 1, 0],
        ],
        gradientStops: [
          { color: "#ffffff", opacity: 0.4, position: 0.3333 },
          { color: "#000000", opacity: 1, position: 1 },
        ],
      },
    ]);
  });

  test("emits non-default blendMode and IMAGE scalingFactor, rotation, and filters", () => {
    expect(
      serializePaints([
        {
          type: "SOLID",
          color: { r: 0, g: 0, b: 0 },
          opacity: 1,
          blendMode: "MULTIPLY",
        },
        {
          type: "IMAGE",
          scaleMode: "TILE",
          imageHash: "img1",
          scalingFactor: 0.5000000596046448,
          rotation: 90.00000250447827,
          blendMode: "OVERLAY",
          filters: { exposure: 0.2500000149011612, contrast: 0 },
        },
      ])
    ).toEqual([
      { type: "SOLID", color: "#000000", opacity: 1, blendMode: "MULTIPLY" },
      {
        type: "IMAGE",
        scaleMode: "TILE",
        imageHash: "img1",
        imageTransform: undefined,
        opacity: undefined,
        scalingFactor: 0.5,
        rotation: 90,
        filters: { exposure: 0.25 },
        blendMode: "OVERLAY",
      },
    ]);
  });

  test("serializes VIDEO paints including hidden paints when asked to", () => {
    const videoPaint: VideoPaint = {
      type: "VIDEO",
      scaleMode: "CROP",
      videoHash: "vid1",
      videoTransform: [
        [0.5000000596046448, 0, -7.105427357601002e-15],
        [0, 0.750000011920929, 0.2500000149011612],
      ],
      opacity: 0.800000011920929,
      scalingFactor: 0.3333333432674408,
      rotation: 90.00000250447827,
      filters: { saturation: -0.4000000059604645, highlights: 0 },
      blendMode: "SCREEN",
      visible: false,
    };
    expect(serializePaints([videoPaint])).toEqual([]);
    expect(serializePaints([videoPaint], { includeHidden: true })).toEqual([
      {
        type: "VIDEO",
        scaleMode: "CROP",
        videoHash: "vid1",
        videoTransform: [
          [0.5, 0, 0],
          [0, 0.75, 0.25],
        ],
        opacity: 0.8,
        scalingFactor: 0.3333,
        rotation: 90,
        filters: { saturation: -0.4 },
        blendMode: "SCREEN",
        visible: false,
      },
    ]);
  });
});

describe("gradientTransformFromAngle", () => {
  const project = (transform: Transform, x: number, y: number) =>
    transform[0][0] * x + transform[0][1] * y + transform[0][2];

  test("90 degrees is Figma's default left-to-right gradient", () => {
    const transform = gradientTransformFromAngle(90);
    expect(transform.flat().map((value) => Number(value.toFixed(6)) + 0)).toEqual([
      1, 0, 0, 0, 1, 0,
    ]);
  });

  test("135 degrees runs from the top-left corner to the bottom-right corner", () => {
    const transform = gradientTransformFromAngle(135);
    expect(project(transform, 0, 0)).toBeCloseTo(0);
    expect(project(transform, 1, 1)).toBeCloseTo(1);
    expect(project(transform, 1, 0)).toBeCloseTo(0.5);
  });

  test("180 degrees runs top to bottom", () => {
    const transform = gradientTransformFromAngle(180);
    expect(project(transform, 0.3, 0)).toBeCloseTo(0);
    expect(project(transform, 0.7, 1)).toBeCloseTo(1);
  });
});
