import { CANDIDATE_CATALOG } from "../../src/core/catalog";
import { matchCandidates, topStructuredCandidates } from "../../src/core/matcher";
import type { CandidateDefinition, MatchResult, UsageSnapshot } from "../../src/core/types";

export interface MathCommandQuery {
  readonly from: number;
  readonly to: number;
  readonly text: string;
}

/** Find the unfinished LaTeX command immediately before a native math textarea caret. */
export function findMathCommandQuery(value: string, caret: number): MathCommandQuery | null {
  const before = value.slice(0, Math.max(0, Math.min(caret, value.length)));
  const match = /\\([\p{L}\p{N}]*)$/u.exec(before);
  if (!match || match.index === undefined) return null;
  let precedingSlashes = 0;
  for (let index = match.index - 1; index >= 0 && before[index] === "\\"; index -= 1) {
    precedingSlashes += 1;
  }
  if (precedingSlashes % 2 === 1) return null;
  return { from: match.index, to: caret, text: match[1] ?? "" };
}

export function searchCandidates(query: string, usage: UsageSnapshot): readonly CandidateDefinition[] {
  if (query.trim()) {
    return matchCandidates(query, CANDIDATE_CATALOG, usage).map((result: MatchResult) => result.candidate);
  }
  return CANDIDATE_CATALOG.slice().sort((left, right) => {
    const leftUsage = usage[left.stableId];
    const rightUsage = usage[right.stableId];
    return (rightUsage?.usageCount ?? 0) - (leftUsage?.usageCount ?? 0) ||
      (rightUsage?.lastUsedAt ?? 0) - (leftUsage?.lastUsedAt ?? 0) ||
      right.builtinPriority - left.builtinPriority ||
      left.stableId.localeCompare(right.stableId);
  });
}

export function mathCompletionCandidates(query: string, usage: UsageSnapshot): readonly CandidateDefinition[] {
  return query ? searchCandidates(query, usage) : topStructuredCandidates(CANDIDATE_CATALOG, usage);
}
