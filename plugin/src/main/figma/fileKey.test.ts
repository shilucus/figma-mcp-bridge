import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { getFileKey, resetFallbackFileKeyForTests } from "./fileKey";

const originalWarn = console.warn;

beforeEach(() => {
  resetFallbackFileKeyForTests();
  console.warn = () => {};
});

afterEach(() => {
  Reflect.deleteProperty(globalThis, "figma");
  resetFallbackFileKeyForTests();
  console.warn = originalWarn;
});

describe("getFileKey", () => {
  test("returns figma.fileKey when it is a non-empty string", () => {
    Object.assign(globalThis, {
      figma: { fileKey: "abc123", root: { name: "Saved File" } },
    });
    expect(getFileKey()).toBe("abc123");
  });

  test("generates and caches a stable unsaved-* fallback when figma.fileKey is missing", () => {
    Object.assign(globalThis, {
      figma: { fileKey: undefined, root: { name: "Draft" } },
    });
    const first = getFileKey();
    const second = getFileKey();
    expect(first.startsWith("unsaved-")).toBe(true);
    expect(second).toBe(first);
  });

  test("caches a stable unsaved-* fallback when figma.fileKey is empty", () => {
    Object.assign(globalThis, {
      figma: { fileKey: "", root: { name: "Empty Key" } },
    });
    const first = getFileKey();
    expect(first.startsWith("unsaved-")).toBe(true);
    expect(getFileKey()).toBe(first);
  });

  test("never throws if accessing figma.fileKey throws", () => {
    const fakeFigma = {
      root: { name: "Throwing File" },
      get fileKey(): string {
        throw new Error("fileKey blocked");
      },
    };
    Object.assign(globalThis, { figma: fakeFigma });
    const key = getFileKey();
    expect(key.startsWith("unsaved-")).toBe(true);
    expect(getFileKey()).toBe(key);
  });
});
