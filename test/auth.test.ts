import { describe, it, expect } from "vitest";
import {
  extractPreKey,
  isPreKeyValid,
  constantTimeEqual,
  authenticateClient,
} from "../src/auth";
import type { AuthConfig } from "../src/config";

const auth: AuthConfig = {
  type: "header",
  header: "authorization",
  scheme: "bearer",
  keys: ["pk1", "pk2"],
  username: "",
  password: "",
  param: "token",
};

function req(headers: Record<string, string>): Request {
  return new Request("https://x/y", { headers });
}

describe("auth (header-type helpers)", () => {
  it("extracts a bearer token", () => {
    expect(extractPreKey(req({ authorization: "Bearer pk1" }), auth)).toBe("pk1");
  });

  it("extracts a raw value when scheme is empty", () => {
    expect(extractPreKey(req({ "x-key": "pk2" }), { ...auth, header: "x-key", scheme: "" })).toBe("pk2");
  });

  it("returns null when the header is missing", () => {
    expect(extractPreKey(req({}), auth)).toBeNull();
  });

  it("validates against the configured pre-key list", () => {
    expect(isPreKeyValid("pk1", auth)).toBe(true);
    expect(isPreKeyValid("pk2", auth)).toBe(true);
    expect(isPreKeyValid("nope", auth)).toBe(false);
    expect(isPreKeyValid(null, auth)).toBe(false);
  });

  it("compares strings in constant time", () => {
    expect(constantTimeEqual("abc", "abc")).toBe(true);
    expect(constantTimeEqual("abc", "abd")).toBe(false);
    expect(constantTimeEqual("abc", "ab")).toBe(false);
  });
});

describe("authenticateClient (by auth.type)", () => {
  const headerAuth: AuthConfig = {
    type: "header",
    header: "authorization",
    scheme: "bearer",
    keys: ["tok1"],
    username: "",
    password: "",
    param: "token",
  };
  const pwAuth: AuthConfig = {
    type: "password",
    header: "",
    scheme: "",
    keys: [],
    username: "u",
    password: "p",
    param: "token",
  };
  const queryAuth: AuthConfig = {
    type: "query",
    header: "",
    scheme: "",
    keys: ["tok1"],
    username: "",
    password: "",
    param: "token",
  };
  const noneAuth: AuthConfig = {
    type: "none",
    header: "",
    scheme: "",
    keys: [],
    username: "",
    password: "",
    param: "token",
  };

  it("none: always valid, empty identity", () => {
    expect(authenticateClient(req({}), noneAuth)).toEqual({ valid: true, identity: "" });
  });

  it("header: valid token -> identity is the token", () => {
    expect(authenticateClient(req({ authorization: "Bearer tok1" }), headerAuth)).toEqual({
      valid: true,
      identity: "tok1",
    });
  });

  it("header: wrong token -> invalid", () => {
    expect(authenticateClient(req({ authorization: "Bearer nope" }), headerAuth).valid).toBe(false);
  });

  it("password: valid Basic Auth -> identity is the username", () => {
    expect(authenticateClient(req({ authorization: "Basic " + btoa("u:p") }), pwAuth)).toEqual({
      valid: true,
      identity: "u",
    });
  });

  it("password: wrong password -> invalid", () => {
    expect(authenticateClient(req({ authorization: "Basic " + btoa("u:wrong") }), pwAuth).valid).toBe(
      false,
    );
  });

  it("password: missing Basic header -> invalid", () => {
    expect(authenticateClient(req({}), pwAuth).valid).toBe(false);
  });

  it("query: valid token in ?token -> identity is the token", () => {
    expect(authenticateClient(new Request("https://x/y?token=tok1"), queryAuth)).toEqual({
      valid: true,
      identity: "tok1",
    });
  });

  it("query: wrong token -> invalid", () => {
    expect(authenticateClient(new Request("https://x/y?token=nope"), queryAuth).valid).toBe(false);
  });

  it("query: missing param -> invalid", () => {
    expect(authenticateClient(new Request("https://x/y"), queryAuth).valid).toBe(false);
  });
});
