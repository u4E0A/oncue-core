import { describe, expect, it } from "vitest";
import { visualWidth } from "./textWidth";

describe("deep-review regressions (web)", () => {
  it("counts SMP CJK ideographs and emoji as 2 visual units", () => {
    expect(visualWidth("🚀")).toBe(2);
    expect(visualWidth("𠮷")).toBe(2);
    expect(visualWidth("a🚀b")).toBe(4);
    expect(visualWidth("你好")).toBe(4);
  });
});
