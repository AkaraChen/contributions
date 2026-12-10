import type {
  CycleInfo,
  CycleSnapshot,
  RepoEligibility,
  SpotlightResult,
} from "./types.ts";

export const EPOCH = "2026-01-01";
const MS_PER_DAY = 86_400_000;
export const CYCLE_DAYS = 14;

/**
 * Parse a Date or YYYY-MM-DD string into UTC midnight timestamp (ms).
 */
export function utcMidnight(input: Date | string): number {
  if (typeof input === "string") {
    const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(input.trim());
    if (!match) {
      throw new Error(`Invalid date string: ${input}`);
    }
    const year = Number(match[1]);
    const month = Number(match[2]);
    const day = Number(match[3]);
    const ts = Date.UTC(year, month - 1, day);
    const check = new Date(ts);
    if (
      check.getUTCFullYear() !== year ||
      check.getUTCMonth() !== month - 1 ||
      check.getUTCDate() !== day
    ) {
      throw new Error(`Invalid calendar date: ${input}`);
    }
    return ts;
  }
  if (Number.isNaN(input.getTime())) {
    throw new Error("Invalid Date instance");
  }
  return Date.UTC(
    input.getUTCFullYear(),
    input.getUTCMonth(),
    input.getUTCDate(),
  );
}

/**
 * Format a UTC midnight timestamp or Date/string as YYYY-MM-DD.
 */
export function formatUtcDate(input: Date | string): string {
  const ts = utcMidnight(input);
  return new Date(ts).toISOString().slice(0, 10);
}

const EPOCH_MIDNIGHT = utcMidnight(EPOCH);

/**
 * Number of days since EPOCH (2026-01-01 UTC).
 */
export function dayIndex(date: Date | string): number {
  return Math.floor((utcMidnight(date) - EPOCH_MIDNIGHT) / MS_PER_DAY);
}

/**
 * Derive cycleIndex and dayInCycle (0..13) for a given date.
 */
export function getCycleInfo(date: Date | string): CycleInfo {
  const dIdx = dayIndex(date);
  const cycleIndex = Math.floor(dIdx / CYCLE_DAYS);
  const dayInCycle = ((dIdx % CYCLE_DAYS) + CYCLE_DAYS) % CYCLE_DAYS;
  return {
    date: formatUtcDate(date),
    dayIndex: dIdx,
    cycleIndex,
    dayInCycle,
  };
}

/**
 * xmur3 string hash returning a 32-bit unsigned integer seed generator.
 * Pure integer arithmetic only (cross-runtime bit-exact).
 */
export function xmur3(str: string): () => number {
  let h = 1779033703 ^ str.length;
  for (let i = 0; i < str.length; i++) {
    h = Math.imul(h ^ str.charCodeAt(i), 3432918353);
    h = (h << 13) | (h >>> 19);
  }
  return function nextSeed(): number {
    h = Math.imul(h ^ (h >>> 16), 2246822507);
    h = Math.imul(h ^ (h >>> 13), 3266489909);
    h ^= h >>> 16;
    return h >>> 0;
  };
}

/**
 * mulberry32 PRNG using 32-bit integer state transitions.
 * Returns a float in [0, 1) via exact 2^-32 scaling.
 */
export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return function next(): number {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), a | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Strict ASCII ascending comparator (never localeCompare).
 */
export function asciiCompare(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/**
 * Filter repositories eligible for the spotlight pool and sort by full_name ASCII ascending.
 * Default: public, non-archived, non-fork (unless includeForks is true).
 */
export function filterSpotlightPool(
  repos: readonly RepoEligibility[],
  options?: { includeForks?: boolean },
): string[] {
  const includeForks = options?.includeForks ?? false;
  return repos
    .filter((r) => {
      if (r.private === true) return false;
      if (r.archived) return false;
      if (!includeForks && r.fork) return false;
      return true;
    })
    .map((r) => r.full_name)
    .sort(asciiCompare);
}

/**
 * Deterministically shuffle a repository list for a given cycleIndex.
 */
export function shuffleForCycle(
  repos: readonly string[],
  cycleIndex: number,
): string[] {
  const arr = [...repos].sort(asciiCompare);
  const seed = xmur3(`contributions/v1/cycle/${cycleIndex}`)();
  const rng = mulberry32(seed);
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    const tmp = arr[i];
    arr[i] = arr[j];
    arr[j] = tmp;
  }
  return arr;
}

/**
 * Partition a shuffled repository list into 14 slices.
 */
export function sliceCycle(shuffled: readonly string[]): string[][] {
  const n = shuffled.length;
  const chunks: string[][] = [];
  for (let i = 0; i < CYCLE_DAYS; i++) {
    const start = Math.floor((i * n) / CYCLE_DAYS);
    const end = Math.floor(((i + 1) * n) / CYCLE_DAYS);
    chunks.push(shuffled.slice(start, end));
  }
  return chunks;
}

/**
 * Compute the deterministic spotlight for a given date.
 * Uses the provided cycle snapshot if present; otherwise filters the live repo list.
 * Signals snapshot creation only when no snapshot exists and dayInCycle === 0.
 */
export function computeSpotlight(params: {
  date: Date | string;
  repos: readonly RepoEligibility[];
  snapshot?: CycleSnapshot | null;
  includeForks?: boolean;
  createdAt?: string;
}): SpotlightResult {
  const info = getCycleInfo(params.date);
  const hasSnapshot =
    params.snapshot != null && params.snapshot.cycleIndex === info.cycleIndex;

  const pool = hasSnapshot
    ? [...params.snapshot!.repos].sort(asciiCompare)
    : filterSpotlightPool(params.repos, { includeForks: params.includeForks });

  const shuffled = shuffleForCycle(pool, info.cycleIndex);
  const chunks = sliceCycle(shuffled);
  const spotlight = chunks[info.dayInCycle];

  const shouldWriteSnapshot = !hasSnapshot && info.dayInCycle === 0;
  const snapshotToWrite: CycleSnapshot | null = shouldWriteSnapshot
    ? {
        cycleIndex: info.cycleIndex,
        createdAt: params.createdAt ?? `${info.date}T00:00:00.000Z`,
        repos: pool,
      }
    : null;

  return {
    ...info,
    poolSize: pool.length,
    usedSnapshot: hasSnapshot,
    shouldWriteSnapshot,
    snapshotToWrite,
    spotlight,
    chunks,
  };
}
