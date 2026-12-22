import { describe, expect, test } from "bun:test";
import { serializeValuesByMode, serializeVariableValue } from "./values";

describe("serializeVariableValue", () => {
  test("passes primitives through", () => {
    expect(serializeVariableValue(8)).toBe(8);
    expect(serializeVariableValue("Inter")).toBe("Inter");
    expect(serializeVariableValue(false)).toBe(false);
  });

  test("keeps the target id of an alias and adds its name when known", () => {
    expect(serializeVariableValue({ type: "VARIABLE_ALIAS", id: "VariableID:1:2" })).toEqual({
      type: "VARIABLE_ALIAS",
      id: "VariableID:1:2",
    });
    expect(
      serializeVariableValue({ type: "VARIABLE_ALIAS", id: "VariableID:1:2" }, (id) =>
        id === "VariableID:1:2" ? "color/accent/primary" : undefined
      )
    ).toEqual({ type: "VARIABLE_ALIAS", id: "VariableID:1:2", aliasName: "color/accent/primary" });
  });

  test("tags colors and defaults RGB alpha to 1", () => {
    expect(serializeVariableValue({ r: 1, g: 0.5, b: 0 })).toEqual({
      type: "COLOR",
      r: 1,
      g: 0.5,
      b: 0,
      a: 1,
    });
    expect(serializeVariableValue({ r: 0, g: 0, b: 0, a: 0.25 })).toEqual({
      type: "COLOR",
      r: 0,
      g: 0,
      b: 0,
      a: 0.25,
    });
  });

  test("rounds float32 noise in numbers and color channels and normalizes -0 to 0", () => {
    expect(serializeVariableValue(0.6000000238418579)).toBe(0.6);
    expect(serializeVariableValue(21.95199966430664)).toBe(21.952);
    expect(serializeVariableValue(-0.5853866)).toBe(-0.5854);
    expect(serializeVariableValue(-0.00001)).toBe(0);
    expect(
      serializeVariableValue({
        r: 0.6000000238418579,
        g: 0.3333333432674408,
        b: -0.00001,
        a: 0.800000011920929,
      })
    ).toEqual({
      type: "COLOR",
      r: 0.6,
      g: 0.3333,
      b: 0,
      a: 0.8,
    });
  });
});

test("serializeValuesByMode keeps mode ids as keys", () => {
  expect(
    serializeValuesByMode({
      "1:0": { r: 1, g: 1, b: 1 },
      "1:1": { type: "VARIABLE_ALIAS", id: "VariableID:9:9" },
    })
  ).toEqual({
    "1:0": { type: "COLOR", r: 1, g: 1, b: 1, a: 1 },
    "1:1": { type: "VARIABLE_ALIAS", id: "VariableID:9:9" },
  });
});
