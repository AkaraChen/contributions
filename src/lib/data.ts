import { readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import type { CrawlStatusFile, RepoDataFile } from "../../scripts/crawl/types.ts";
import {
  CYCLE_DAYS,
  EPOCH,
  computeSpotlight,
  getCycleInfo,
} from "../../scripts/spotlight/algorithm.ts";
import type { CycleSnapshot, SpotlightResult } from "../../scripts/spotlight/types.ts";

const DATA_DIR = resolve(process.cwd(), "data");

let cachedRepos: RepoDataFile[] | null = null;
let cachedRepoMap: Map<string, RepoDataFile> | null = null;
let cachedSnapshots: Map<number, CycleSnapshot> | null = null;
let cachedCrawlStatus: CrawlStatusFile | null | undefined = undefined;

export function getTodayUtc(): string {
  return new Date().toISOString().slice(0, 10);
}

export function loadAllRepos(): RepoDataFile[] {
  if (cachedRepos) return cachedRepos;
  const reposDir = join(DATA_DIR, "repos");
  let entries: string[];
  try {
    entries = readdirSync(reposDir);
  } catch {
    cachedRepos = [];
    cachedRepoMap = new Map();
    return cachedRepos;
  }

  const list: RepoDataFile[] = [];
  const map = new Map<string, RepoDataFile>();
  for (const file of entries.sort()) {
    if (!file.endsWith(".json")) continue;
    const raw = readFileSync(join(reposDir, file), "utf8");
    const parsed = JSON.parse(raw) as RepoDataFile;
    list.push(parsed);
    map.set(parsed.repo.full_name, parsed);
  }

  cachedRepos = list;
  cachedRepoMap = map;
  return list;
}

export function getRepoMap(): Map<string, RepoDataFile> {
  if (!cachedRepoMap) loadAllRepos();
  return cachedRepoMap!;
}

export function loadCycleSnapshotSync(cycleIndex: number): CycleSnapshot | null {
  if (!cachedSnapshots) {
    cachedSnapshots = new Map();
    const cyclesDir = join(DATA_DIR, "cycles");
    try {
      for (const file of readdirSync(cyclesDir)) {
        if (!file.endsWith(".json")) continue;
        const raw = readFileSync(join(cyclesDir, file), "utf8");
        const parsed = JSON.parse(raw) as CycleSnapshot;
        cachedSnapshots.set(parsed.cycleIndex, parsed);
      }
    } catch {
      // data/cycles may not exist yet
    }
  }
  return cachedSnapshots.get(cycleIndex) ?? null;
}

export function loadCrawlStatus(): CrawlStatusFile | null {
  if (cachedCrawlStatus !== undefined) return cachedCrawlStatus;
  try {
    const raw = readFileSync(join(DATA_DIR, "meta", "crawl-status.json"), "utf8");
    cachedCrawlStatus = JSON.parse(raw) as CrawlStatusFile;
  } catch {
    cachedCrawlStatus = null;
  }
  return cachedCrawlStatus;
}

export interface SpotlightView {
  result: SpotlightResult;
  repos: RepoDataFile[];
}

export function getSpotlightForDate(date: string): SpotlightView {
  const allRepos = loadAllRepos();
  const repoMap = getRepoMap();
  const info = getCycleInfo(date);
  const snapshot = loadCycleSnapshotSync(info.cycleIndex);

  const result = computeSpotlight({
    date,
    repos: allRepos.map((r) => r.repo),
    snapshot,
  });

  const repos: RepoDataFile[] = [];
  for (const fullName of result.spotlight) {
    const found = repoMap.get(fullName);
    if (found) repos.push(found);
  }

  return { result, repos };
}

export { CYCLE_DAYS, EPOCH };
