import { describe, expect, it } from "vitest";
import { isServerVersionUnsupported } from "./versionGate";

describe("v0.4.0 server version gate", () => {
  it("flags 0.3.x and older server versions as unsupported", () => {
    expect(isServerVersionUnsupported("0.3.2")).toBe(true);
    expect(isServerVersionUnsupported("v0.3.0")).toBe(true);
    expect(isServerVersionUnsupported("0.2.9")).toBe(true);
    expect(isServerVersionUnsupported("0.0.1")).toBe(true);
  });

  it("allows 0.4.0+ and ignores missing version values", () => {
    expect(isServerVersionUnsupported("0.4.0")).toBe(false);
    expect(isServerVersionUnsupported("v0.4.1-rc1")).toBe(false);
    expect(isServerVersionUnsupported("1.0.0")).toBe(false);
    expect(isServerVersionUnsupported(undefined)).toBe(false);
    expect(isServerVersionUnsupported("")).toBe(false);
  });
});
