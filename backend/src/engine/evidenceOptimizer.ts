
/**
 * Exact Minimum Hitting Set solver (capped at maxSize = 5).
 * Each obligation in `obligations` is a non-empty list of alternative doc IDs
 * that satisfy one required piece of the proof.
 */
export function findMinimalEvidenceSet(
  rawObligations: string[][],
  maxSize = 5
): string[] {
  // Clean and deduplicate obligations
  let obligations = rawObligations
    .map((group) => Array.from(new Set(group)))
    .filter((group) => group.length > 0);

  if (obligations.length === 0) return [];

  const forced = new Set<string>();

  // 1. Any singleton obligation MUST be included
  let changed = true;
  while (changed) {
    changed = false;
    for (const group of obligations) {
      if (group.length === 1) {
        forced.add(group[0]);
        changed = true;
      }
    }
    if (changed) {
      obligations = obligations.filter(
        (group) => !group.some((id) => forced.has(id))
      );
    }
  }

  if (obligations.length === 0 || forced.size >= maxSize) {
    return Array.from(forced).slice(0, maxSize);
  }

  // 2. Remove dominated (superset) obligations to prune search space
  obligations.sort((a, b) => a.length - b.length);
  const minimalObligations: string[][] = [];
  for (const group of obligations) {
    const isSuperset = minimalObligations.some((smaller) =>
      smaller.every((id) => group.includes(id))
    );
    if (!isSuperset) minimalObligations.push(group);
  }

  // 3. Iterative-deepening exact search for smallest additional subset
  const remainingBudget = maxSize - forced.size;

  function search(
    uncovered: string[][],
    budget: number,
    chosen: string[]
  ): string[] | null {
    if (uncovered.length === 0) return chosen;
    if (budget === 0) return null;

    // Branch on the smallest uncovered obligation first (most constrained)
    const pivot = uncovered[0];
    // Order candidates by frequency across uncovered obligations (highest coverage first)
    const freq = new Map<string, number>();
    for (const ob of uncovered) {
      for (const id of ob) freq.set(id, (freq.get(id) ?? 0) + 1);
    }
    const candidates = [...pivot].sort(
      (a, b) => (freq.get(b) ?? 0) - (freq.get(a) ?? 0)
    );

    for (const candidate of candidates) {
      const nextUncovered = uncovered.filter((ob) => !ob.includes(candidate));
      const result = search(nextUncovered, budget - 1, [...chosen, candidate]);
      if (result) return result;
    }
    return null;
  }

  for (let k = 1; k <= remainingBudget; k++) {
    const found = search(minimalObligations, k, []);
    if (found) {
      return [...Array.from(forced), ...found];
    }
  }

  // 4. Fallback if > 5 docs are theoretically required: greedy max-coverage up to maxSize
  const selected = new Set<string>(forced);
  let uncovered = [...minimalObligations];
  while (selected.size < maxSize && uncovered.length > 0) {
    const freq = new Map<string, number>();
    for (const ob of uncovered) {
      for (const id of ob) {
        if (!selected.has(id)) freq.set(id, (freq.get(id) ?? 0) + 1);
      }
    }
    let bestId: string | null = null;
    let bestCount = -1;
    for (const [id, count] of freq.entries()) {
      if (count > bestCount) {
        bestCount = count;
        bestId = id;
      }
    }
    if (!bestId) break;
    selected.add(bestId);
    uncovered = uncovered.filter((ob) => !ob.includes(bestId!));
  }

  return Array.from(selected).slice(0, maxSize);
}
