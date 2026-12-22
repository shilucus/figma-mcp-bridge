export type SerializedVariableValue =
  | { type: "VARIABLE_ALIAS"; id: string; aliasName?: string }
  | { type: "COLOR"; r: number; g: number; b: number; a: number }
  | Exclude<VariableValue, RGB | RGBA | VariableAlias>;

/** Returns a variable's name, or undefined when it is not known locally. */
export type VariableNameLookup = (id: string) => string | undefined;

const roundFloat = (value: number, decimals = 4): number => {
  if (!Number.isFinite(value)) return value;
  const rounded = Number(value.toFixed(decimals));
  return rounded === 0 ? 0 : rounded;
};

export const serializeVariableValue = (
  value: VariableValue,
  nameOf: VariableNameLookup = () => undefined
): SerializedVariableValue => {
  if (typeof value === "number") {
    return roundFloat(value, 4);
  }
  if (typeof value !== "object" || value === null) {
    return value;
  }
  if ("type" in value && value.type === "VARIABLE_ALIAS") {
    const aliasName = nameOf(value.id);
    return aliasName === undefined
      ? { type: "VARIABLE_ALIAS", id: value.id }
      : { type: "VARIABLE_ALIAS", id: value.id, aliasName };
  }
  if ("r" in value && "g" in value && "b" in value) {
    return {
      type: "COLOR",
      r: roundFloat(value.r, 4),
      g: roundFloat(value.g, 4),
      b: roundFloat(value.b, 4),
      a: roundFloat("a" in value ? value.a : 1, 4),
    };
  }
  return value;
};

export const serializeValuesByMode = (
  valuesByMode: Variable["valuesByMode"],
  nameOf?: VariableNameLookup
): Record<string, SerializedVariableValue> =>
  Object.fromEntries(
    Object.entries(valuesByMode).map(([modeId, value]) => [
      modeId,
      serializeVariableValue(value, nameOf),
    ])
  );
