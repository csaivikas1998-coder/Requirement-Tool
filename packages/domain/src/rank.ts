/**
 * Fractional indexing for document tree ordering.
 *
 * A rank is a base-62 string read as a fraction in [0, 1). Ranks compare with
 * plain byte order (the database column uses COLLATE "C"), so a node can be
 * placed between two siblings without renumbering anyone else, and reordering
 * never touches an artifact's permanent key.
 */
export const RANK_DIGITS = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';
const RANK_RE = /^[0-9A-Za-z]*[1-9A-Za-z]$/;

export function isValidRank(rank: string): boolean {
  return RANK_RE.test(rank);
}

function midpoint(a: string, b: string | null): string {
  if (b !== null && a >= b) throw new Error(`rank: ${a} >= ${b}`);
  if (b !== null) {
    let n = 0;
    while ((a[n] ?? '0') === b[n]) n++;
    if (n > 0) return b.slice(0, n) + midpoint(a.slice(n), b.slice(n));
  }
  const digitA = a ? RANK_DIGITS.indexOf(a[0]!) : 0;
  const digitB = b !== null ? RANK_DIGITS.indexOf(b[0]!) : RANK_DIGITS.length;
  if (digitB - digitA > 1) {
    return RANK_DIGITS[Math.round((digitA + digitB) / 2)]!;
  }
  if (b !== null && b.length > 1) return b.slice(0, 1);
  return RANK_DIGITS[digitA]! + midpoint(a.slice(1), null);
}

/** A rank strictly between `before` and `after` (either may be null for an open end). */
export function rankBetween(before: string | null, after: string | null): string {
  if (before !== null && !isValidRank(before)) throw new Error(`rank: invalid ${before}`);
  if (after !== null && !isValidRank(after)) throw new Error(`rank: invalid ${after}`);
  return midpoint(before ?? '', after);
}

/** Compare ranks the same way the database does (byte order). */
export function compareRank(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}
