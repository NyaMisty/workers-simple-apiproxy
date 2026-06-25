import { describe, it, expect } from "vitest";
import { setByPath, getByPath, parsePath } from "../src/jsonpath";

describe("jsonpath", () => {
  it("tokenizes dotted and indexed paths", () => {
    expect(parsePath("a.b.c")).toEqual(["a", "b", "c"]);
    expect(parsePath("items[2].id")).toEqual(["items", 2, "id"]);
  });

  it("sets nested values, creating intermediates", () => {
    const o = {} as Record<string | number, unknown>;
    setByPath(o, "a.b.c", 5);
    expect(o).toEqual({ a: { b: { c: 5 } } });
  });

  it("sets values into existing array elements", () => {
    const o = { items: [{ id: "x" }] } as Record<string | number, unknown>;
    setByPath(o, "items[0].id", "y");
    expect(o).toEqual({ items: [{ id: "y" }] });
  });

  it("reads values via getByPath", () => {
    const o = { a: { b: [1, 2, { c: 3 }] } } as Record<string | number, unknown>;
    expect(getByPath(o, "a.b[2].c")).toBe(3);
    expect(getByPath(o, "a.missing")).toBeUndefined();
  });
});
