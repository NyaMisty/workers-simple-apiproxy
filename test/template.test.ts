import { describe, it, expect } from "vitest";
import { applyTemplate } from "../src/template";

describe("applyTemplate", () => {
  it("substitutes known variables", () => {
    expect(applyTemplate("Bearer {{api_key}}", { api_key: "sk-1" })).toBe("Bearer sk-1");
    expect(applyTemplate("{{api_key_name}}-{{request_id}}", { api_key_name: "acct", request_id: "rid" })).toBe(
      "acct-rid",
    );
  });

  it("renders timestamp as a string", () => {
    expect(applyTemplate("t={{timestamp}}", { timestamp: 123 })).toBe("t=123");
  });

  it("leaves unknown tokens untouched", () => {
    expect(applyTemplate("{{nope}}", {})).toBe("{{nope}}");
  });

  it("tolerates whitespace inside tokens", () => {
    expect(applyTemplate("{{  api_key  }}", { api_key: "k" })).toBe("k");
  });
});

describe("applyTemplate — extra mapping", () => {
  it("resolves {{extra.field}}", () => {
    expect(applyTemplate("org={{extra.org}}", { extra: { org: "o1" } })).toBe("org=o1");
  });

  it("resolves nested {{extra.a.b}}", () => {
    expect(applyTemplate("v={{extra.a.b}}", { extra: { a: { b: "deep" } } })).toBe("v=deep");
  });

  it("stringifies non-string scalars", () => {
    expect(applyTemplate("n={{extra.n}}", { extra: { n: 42 } })).toBe("n=42");
    expect(applyTemplate("b={{extra.flag}}", { extra: { flag: true } })).toBe("b=true");
  });

  it("leaves unknown extra paths untouched", () => {
    expect(applyTemplate("{{extra.missing}}", { extra: { org: "o" } })).toBe("{{extra.missing}}");
  });

  it("leaves {{extra.x}} untouched when no extra is present", () => {
    expect(applyTemplate("{{extra.org}}", {})).toBe("{{extra.org}}");
  });

  it("mixes extra with other variables", () => {
    expect(
      applyTemplate("{{api_key_name}}/{{extra.org}}", {
        api_key_name: "acct1",
        extra: { org: "o1" },
      }),
    ).toBe("acct1/o1");
  });
});
