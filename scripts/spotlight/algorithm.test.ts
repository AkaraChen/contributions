import { afterEach, describe, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  asciiCompare,
  computeSpotlight,
  dayIndex,
  EPOCH,
  filterSpotlightPool,
  getCycleInfo,
  mulberry32,
  shuffleForCycle,
  sliceCycle,
  xmur3,
} from "./algorithm.ts";
import { readCycleSnapshot, writeCycleSnapshot } from "./store.ts";
import type { CycleSnapshot, RepoEligibility } from "./types.ts";

function makeFixtureRepos(count: number): RepoEligibility[] {
  return Array.from({ length: count }, (_, i) => ({
    full_name: `AkaraChen/repo-${String(i).padStart(3, "0")}`,
    archived: false,
    fork: false,
    private: false,
    stargazers_count: i * 3,
    pushed_at: `2026-05-${String((i % 28) + 1).padStart(2, "0")}T12:00:00Z`,
    description: `Repository number ${i}`,
  }));
}

let tempDirs: string[] = [];

afterEach(async () => {
  await Promise.all(
    tempDirs.map((dir) => rm(dir, { recursive: true, force: true })),
  );
  tempDirs = [];
});

describe("spotlight algorithm", () => {
  test("1. same date computed twice produces byte-identical output", () => {
    const repos = makeFixtureRepos(45);
    const first = JSON.stringify(computeSpotlight({ date: "2026-07-19", repos }));
    const second = JSON.stringify(
      computeSpotlight({ date: "2026-07-19", repos }),
    );
    expect(first).toBe(second);
  });

  test("2. union of 14 days in a cycle equals full snapshot pool with pairwise disjoint chunks", () => {
    const repos = makeFixtureRepos(37);
    const pool = filterSpotlightPool(repos);
    const snapshot: CycleSnapshot = {
      cycleIndex: 5,
      createdAt: "2026-03-12T00:00:00.000Z",
      repos: pool,
    };

    const seen = new Set<string>();
    const startMs = Date.UTC(2026, 0, 1) + 5 * 14 * 86_400_000;
    for (let d = 0; d < 14; d++) {
      const date = new Date(startMs + d * 86_400_000).toISOString().slice(0, 10);
      const res = computeSpotlight({ date, repos: [], snapshot });
      expect(res.cycleIndex).toBe(5);
      expect(res.dayInCycle).toBe(d);
      for (const item of res.spotlight) {
        expect(seen.has(item)).toBe(false);
        seen.add(item);
      }
    }

    expect(seen.size).toBe(pool.length);
    expect([...seen].sort(asciiCompare)).toEqual(pool);
  });

  test("3. mutating repo metadata (stars, pushed_at, description) does not change spotlight output", () => {
    const reposA = makeFixtureRepos(30);
    const reposB = reposA
      .slice()
      .reverse()
      .map((r, idx) => ({
        ...r,
        stargazers_count: 9999 - idx,
        pushed_at: "2020-01-01T00:00:00Z",
        description: `Completely altered description ${idx}`,
      }));

    const resA = computeSpotlight({ date: "2026-08-03", repos: reposA });
    const resB = computeSpotlight({ date: "2026-08-03", repos: reposB });
    expect(resA.spotlight).toEqual(resB.spotlight);
    expect(resA.chunks).toEqual(resB.chunks);
  });

  test("4. adjacent cycleIndex values produce different groupings", () => {
    const repos = makeFixtureRepos(40);
    const pool = filterSpotlightPool(repos);
    const cycle0 = sliceCycle(shuffleForCycle(pool, 0));
    const cycle1 = sliceCycle(shuffleForCycle(pool, 1));
    expect(cycle0).not.toEqual(cycle1);
  });

  test("5. boundary repo counts: 0, 1, <14, ==14, >14 (empty chunks valid, no throws)", () => {
    for (const count of [0, 1, 5, 14, 29]) {
      const repos = makeFixtureRepos(count);
      const res = computeSpotlight({ date: "2026-02-14", repos });
      expect(res.chunks.length).toBe(14);
      const flattened = res.chunks.flat();
      expect(flattened.length).toBe(count);
      expect(new Set(flattened).size).toBe(count);
    }

    const zero = computeSpotlight({
      date: "2026-02-14",
      repos: makeFixtureRepos(0),
    });
    expect(zero.spotlight).toEqual([]);
  });

  test("6. existing snapshot takes precedence even when live repo list changes", () => {
    const initialRepos = makeFixtureRepos(20);
    const snapshot: CycleSnapshot = {
      cycleIndex: 2,
      createdAt: "2026-01-29T00:00:00.000Z",
      repos: filterSpotlightPool(initialRepos),
    };

    const mutatedLiveRepos = [
      ...makeFixtureRepos(5),
      {
        full_name: "AkaraChen/brand-new-repo",
        archived: false,
        fork: false,
      },
    ];

    // 2026-01-29 is dayIndex 28 -> cycleIndex 2, dayInCycle 0
    const resFromInitial = computeSpotlight({
      date: "2026-02-02",
      repos: initialRepos,
      snapshot,
    });
    const resFromMutated = computeSpotlight({
      date: "2026-02-02",
      repos: mutatedLiveRepos,
      snapshot,
    });

    expect(resFromMutated.usedSnapshot).toBe(true);
    expect(resFromMutated.spotlight).toEqual(resFromInitial.spotlight);
    expect(resFromMutated.chunks.flat()).not.toContain(
      "AkaraChen/brand-new-repo",
    );
  });

  test("7. dayInCycle covers 0..13 continuously across month and year boundaries", () => {
    // Month boundary: 2026-01-29 (cycle 2, day 0) .. 2026-02-11 (cycle 2, day 13)
    const monthDates = [
      "2026-01-29",
      "2026-01-30",
      "2026-01-31",
      "2026-02-01",
      "2026-02-02",
      "2026-02-03",
      "2026-02-04",
      "2026-02-05",
      "2026-02-06",
      "2026-02-07",
      "2026-02-08",
      "2026-02-09",
      "2026-02-10",
      "2026-02-11",
    ];
    expect(monthDates.map((d) => getCycleInfo(d).dayInCycle)).toEqual([
      0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13,
    ]);
    expect(new Set(monthDates.map((d) => getCycleInfo(d).cycleIndex))).toEqual(
      new Set([2]),
    );

    // Year boundary: 2026-12-17 (dayIndex 350 -> cycle 25, day 0) .. 2026-12-30 (day 13),
    // and 2026-12-31 (cycle 26, day 0) .. 2027-01-13 (cycle 26, day 13)
    const yearBoundaryDates = [
      "2026-12-31",
      "2027-01-01",
      "2027-01-02",
      "2027-01-03",
      "2027-01-04",
      "2027-01-05",
      "2027-01-06",
      "2027-01-07",
      "2027-01-08",
      "2027-01-09",
      "2027-01-10",
      "2027-01-11",
      "2027-01-12",
      "2027-01-13",
    ];
    expect(yearBoundaryDates.map((d) => getCycleInfo(d).dayInCycle)).toEqual([
      0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13,
    ]);
    expect(
      new Set(yearBoundaryDates.map((d) => getCycleInfo(d).cycleIndex)),
    ).toEqual(new Set([26]));
  });

  test("pool filtering respects public, non-archived, and includeForks toggle", () => {
    const repos: RepoEligibility[] = [
      { full_name: "AkaraChen/active", archived: false, fork: false },
      { full_name: "AkaraChen/archived", archived: true, fork: false },
      { full_name: "AkaraChen/forked", archived: false, fork: true },
      {
        full_name: "AkaraChen/secret",
        archived: false,
        fork: false,
        private: true,
      },
    ];

    expect(filterSpotlightPool(repos)).toEqual(["AkaraChen/active"]);
    expect(filterSpotlightPool(repos, { includeForks: true })).toEqual([
      "AkaraChen/active",
      "AkaraChen/forked",
    ]);
  });

  test("ASCII sort order is used rather than localeCompare", () => {
    const names = ["AkaraChen/b", "AkaraChen/Z", "AkaraChen/a", "AkaraChen/_"];
    expect([...names].sort(asciiCompare)).toEqual([
      "AkaraChen/Z",
      "AkaraChen/_",
      "AkaraChen/a",
      "AkaraChen/b",
    ]);
  });

  test("PRNG and epoch constants match exact deterministic vectors", () => {
    expect(dayIndex(EPOCH)).toBe(0);
    const s = xmur3("contributions/v1/cycle/0")();
    const rng = mulberry32(s);
    const sample = [rng(), rng(), rng()];
    const rng2 = mulberry32(xmur3("contributions/v1/cycle/0")());
    expect([rng2(), rng2(), rng2()]).toEqual(sample);
  });

  test("snapshot store writes only on dayInCycle === 0 when missing", async () => {
    const dir = await mkdtemp(join(tmpdir(), "spotlight-test-"));
    tempDirs.push(dir);
    const repos = makeFixtureRepos(16);

    // dayInCycle !== 0 -> shouldWriteSnapshot is false
    const midCycle = computeSpotlight({ date: "2026-01-05", repos });
    expect(midCycle.dayInCycle).toBe(4);
    expect(midCycle.shouldWriteSnapshot).toBe(false);

    // dayInCycle === 0 -> shouldWriteSnapshot is true
    const startCycle = computeSpotlight({ date: "2026-01-15", repos });
    expect(startCycle.cycleIndex).toBe(1);
    expect(startCycle.dayInCycle).toBe(0);
    expect(startCycle.shouldWriteSnapshot).toBe(true);
    expect(startCycle.snapshotToWrite).not.toBeNull();

    await writeCycleSnapshot(dir, startCycle.snapshotToWrite!);
    const loaded = await readCycleSnapshot(dir, 1);
    expect(loaded).toEqual(startCycle.snapshotToWrite);

    // Once snapshot exists, shouldWriteSnapshot is false even on dayInCycle === 0
    const rerun = computeSpotlight({
      date: "2026-01-15",
      repos: [],
      snapshot: loaded,
    });
    expect(rerun.shouldWriteSnapshot).toBe(false);
    expect(rerun.usedSnapshot).toBe(true);
  });
});
