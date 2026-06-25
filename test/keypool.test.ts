import { describe, it, expect } from "vitest";
import { pickKey } from "../src/keypool";
import type { ApiKey } from "../src/config";

describe("pickKey", () => {
  it("throws on an empty pool", () => {
    expect(() => pickKey([])).toThrow();
  });

  it("always returns a key from the pool", () => {
    const keys: ApiKey[] = [
      { key: "a", name: "a", weight: 1 },
      { key: "b", name: "b", weight: 1 },
    ];
    for (let i = 0; i < 50; i++) expect(keys).toContain(pickKey(keys));
  });

  it("distributes roughly proportional to weights", () => {
    const keys: ApiKey[] = [
      { key: "a", name: "a", weight: 1 },
      { key: "b", name: "b", weight: 3 },
    ];
    let a = 0;
    let b = 0;
    const N = 8000;
    for (let i = 0; i < N; i++) (pickKey(keys).key === "a" ? a++ : b++);
    // expected a ~ 25%; allow ±6%
    expect(a / N).toBeGreaterThan(0.19);
    expect(a / N).toBeLessThan(0.31);
  });

  it("treats non-positive weights as 1", () => {
    const keys: ApiKey[] = [
      { key: "a", name: "a", weight: 0 },
      { key: "b", name: "b", weight: -5 },
    ];
    const seen = new Set<string>();
    for (let i = 0; i < 200; i++) seen.add(pickKey(keys).key);
    expect(seen.size).toBe(2);
  });
});
