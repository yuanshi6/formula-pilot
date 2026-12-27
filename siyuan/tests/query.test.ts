import { describe, expect, it } from "vitest";
import { CANDIDATE_CATALOG } from "../../src/core/catalog";
import { mathCompletionCandidates, searchCandidates, findMathCommandQuery } from "../src/query";

describe("SiYuan formula queries", () => {
  it("extracts English, pinyin, and Chinese command text at the caret", () => {
    expect(findMathCommandQuery("x+\\frac", 7)).toEqual({ from: 2, to: 7, text: "frac" });
    expect(findMathCommandQuery("\\分数", 3)).toEqual({ from: 0, to: 3, text: "分数" });
    expect(findMathCommandQuery("\\fenshu", 7)?.text).toBe("fenshu");
  });

  it("does not treat an escaped backslash as the start of a command", () => {
    expect(findMathCommandQuery("\\\\frac", 7)).toBeNull();
    expect(findMathCommandQuery("x\\frac + y", 10)).toBeNull();
  });

  it("searches the full shared 149-candidate catalog with Chinese and pinyin aliases", () => {
    expect(CANDIDATE_CATALOG).toHaveLength(149);
    expect(searchCandidates("分数", {}).some((candidate) => candidate.stableId === "fraction.guided")).toBe(true);
    expect(searchCandidates("fenshu", {}).some((candidate) => candidate.stableId === "fraction.guided")).toBe(true);
    expect(searchCandidates("alpha", {}).some((candidate) => candidate.stableId === "symbol.alpha")).toBe(true);
  });

  it("offers structured templates after a bare backslash", () => {
    const candidates = mathCompletionCandidates("", {});
    expect(candidates.length).toBeGreaterThan(0);
    expect(candidates.every((candidate) => candidate.type === "function")).toBe(true);
  });
});
