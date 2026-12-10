import type {
  GitHubCommit,
  GitHubIssue,
  GitHubRelease,
  GitHubRepo,
} from "../github/types.ts";
import type { DayActivity, RepoDataFile, RepoMetadata } from "./types.ts";

export function toUtcDay(isoTimestamp: string): string {
  const ms = Date.parse(isoTimestamp);
  if (Number.isNaN(ms)) {
    throw new Error(`Invalid timestamp: ${isoTimestamp}`);
  }
  return new Date(ms).toISOString().slice(0, 10);
}

export function shiftUtcDay(day: string, deltaDays: number): string {
  const [y, m, d] = day.split("-").map(Number);
  const ts = Date.UTC(y, m - 1, d + deltaDays);
  return new Date(ts).toISOString().slice(0, 10);
}

export function normalizeRepoMetadata(repo: GitHubRepo): RepoMetadata {
  return {
    name: repo.name,
    full_name: repo.full_name,
    description: repo.description ?? null,
    language: repo.language ?? null,
    topics: [...(repo.topics ?? [])].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0)),
    stargazers_count: repo.stargazers_count,
    forks_count: repo.forks_count,
    created_at: repo.created_at,
    pushed_at: repo.pushed_at ?? null,
    archived: repo.archived,
    fork: repo.fork,
  };
}

function emptyDay(): DayActivity {
  return {
    commits: 0,
    commitsOthers: 0,
    prs: 0,
    issues: 0,
    releases: 0,
  };
}

function isNonZeroDay(day: DayActivity): boolean {
  return (
    day.commits > 0 ||
    day.commitsOthers > 0 ||
    day.prs > 0 ||
    day.issues > 0 ||
    day.releases > 0
  );
}

export function normalizeDayActivity(day: DayActivity): DayActivity {
  return {
    commits: day.commits,
    commitsOthers: day.commitsOthers,
    prs: day.prs,
    issues: day.issues,
    releases: day.releases,
  };
}

export function aggregateRepoActivity(params: {
  ownerLogin: string;
  commits: readonly GitHubCommit[];
  issues: readonly GitHubIssue[];
  releases: readonly GitHubRelease[];
  windowStartDay?: string;
  windowEndDay?: string;
}): Record<string, DayActivity> {
  const map = new Map<string, DayActivity>();
  const { ownerLogin, windowStartDay, windowEndDay } = params;

  const inWindow = (day: string): boolean => {
    if (windowStartDay && day < windowStartDay) return false;
    if (windowEndDay && day > windowEndDay) return false;
    return true;
  };

  const getOrCreate = (day: string): DayActivity => {
    let entry = map.get(day);
    if (!entry) {
      entry = emptyDay();
      map.set(day, entry);
    }
    return entry;
  };

  for (const c of params.commits) {
    const rawDate = c.commit?.author?.date ?? c.commit?.committer?.date;
    if (!rawDate) continue;
    const day = toUtcDay(rawDate);
    if (!inWindow(day)) continue;
    const entry = getOrCreate(day);
    if (c.author?.login === ownerLogin) {
      entry.commits += 1;
    } else {
      entry.commitsOthers += 1;
    }
  }

  for (const item of params.issues) {
    if (!item.created_at) continue;
    const day = toUtcDay(item.created_at);
    if (!inWindow(day)) continue;
    const entry = getOrCreate(day);
    if (item.pull_request != null) {
      entry.prs += 1;
    } else {
      entry.issues += 1;
    }
  }

  for (const rel of params.releases) {
    if (rel.draft || !rel.published_at) continue;
    const day = toUtcDay(rel.published_at);
    if (!inWindow(day)) continue;
    const entry = getOrCreate(day);
    entry.releases += 1;
  }

  const sorted: Record<string, DayActivity> = {};
  const keys = [...map.keys()].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  for (const key of keys) {
    const val = map.get(key)!;
    if (isNonZeroDay(val)) {
      sorted[key] = normalizeDayActivity(val);
    }
  }
  return sorted;
}

export function mergeRepoDays(params: {
  existingDays?: Record<string, DayActivity>;
  freshDays: Record<string, DayActivity>;
  windowStartDay?: string;
}): Record<string, DayActivity> {
  const merged = new Map<string, DayActivity>();

  if (params.existingDays) {
    for (const [day, activity] of Object.entries(params.existingDays)) {
      if (params.windowStartDay && day >= params.windowStartDay) {
        continue;
      }
      if (isNonZeroDay(activity)) {
        merged.set(day, normalizeDayActivity(activity));
      }
    }
  }

  for (const [day, activity] of Object.entries(params.freshDays)) {
    if (isNonZeroDay(activity)) {
      merged.set(day, normalizeDayActivity(activity));
    }
  }

  const sorted: Record<string, DayActivity> = {};
  const keys = [...merged.keys()].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  for (const key of keys) {
    sorted[key] = merged.get(key)!;
  }
  return sorted;
}

export function getLastActivityDay(
  days: Record<string, DayActivity> | undefined,
): string | null {
  if (!days) return null;
  const keys = Object.keys(days);
  if (keys.length === 0) return null;
  keys.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  return keys[keys.length - 1];
}

export function formatRepoDataFile(data: RepoDataFile): string {
  const ordered: RepoDataFile = {
    repo: data.repo,
    days: data.days,
  };
  return `${JSON.stringify(ordered, null, 2)}\n`;
}

export function repoDataFilename(fullName: string): string {
  return `${fullName.replace("/", "__")}.json`;
}
