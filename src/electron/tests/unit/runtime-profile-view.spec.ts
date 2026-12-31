import { describe, expect, it } from "vitest";
import { isRuntimeProfileView } from "../../runtimeProfile";
import type { RuntimeProfile, RuntimeProfileView } from "../../runtimeProfile";

describe("runtime profile view validation", () => {
  it.each([
    { kind: "production", setsPath: undefined, syntheticIdentity: false },
    { kind: "development", setsPath: "Отдельные наборы", syntheticIdentity: true },
    { kind: "test", setsPath: undefined, syntheticIdentity: false },
    { kind: "test", setsPath: "test sets", syntheticIdentity: false }
  ] satisfies Pick<RuntimeProfile, "kind" | "setsPath" | "syntheticIdentity">[])(
    "accepts $kind with setsPath=$setsPath",
    (value) => {
      expect(isRuntimeProfileView(value)).toBe(true);
    }
  );

  it("narrows unknown input to the public view contract", () => {
    const value: unknown = {
      kind: "development",
      setsPath: "development sets",
      syntheticIdentity: true
    };
    let view: RuntimeProfileView | undefined;

    if (isRuntimeProfileView(value)) view = value;

    expect(view).toEqual(value);
  });

  it.each([
    { name: "null", value: null },
    { name: "undefined", value: undefined },
    { name: "string", value: "development" },
    { name: "number", value: 1 },
    { name: "boolean", value: true },
    { name: "array", value: [] },
    { name: "empty object", value: {} },
    {
      name: "unknown kind",
      value: { kind: "preview", setsPath: undefined, syntheticIdentity: false }
    },
    {
      name: "missing identity",
      value: { kind: "production", setsPath: undefined }
    },
    {
      name: "nonboolean identity",
      value: { kind: "production", setsPath: undefined, syntheticIdentity: "false" }
    },
    {
      name: "numeric development path",
      value: { kind: "development", setsPath: 123, syntheticIdentity: true }
    },
    {
      name: "missing development path",
      value: { kind: "development", syntheticIdentity: true }
    },
    {
      name: "empty development path",
      value: { kind: "development", setsPath: "", syntheticIdentity: true }
    },
    {
      name: "development without synthetic identity",
      value: { kind: "development", setsPath: "dev sets", syntheticIdentity: false }
    },
    {
      name: "synthetic production",
      value: { kind: "production", setsPath: undefined, syntheticIdentity: true }
    },
    {
      name: "production path override",
      value: { kind: "production", setsPath: "production sets", syntheticIdentity: false }
    },
    {
      name: "null production path",
      value: { kind: "production", setsPath: null, syntheticIdentity: false }
    },
    {
      name: "synthetic test",
      value: { kind: "test", setsPath: "test sets", syntheticIdentity: true }
    },
    {
      name: "nonstring test path",
      value: { kind: "test", setsPath: {}, syntheticIdentity: false }
    }
  ])("rejects $name", ({ value }) => {
    expect(isRuntimeProfileView(value)).toBe(false);
  });
});
