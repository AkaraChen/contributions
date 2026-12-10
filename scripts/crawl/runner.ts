import type { GitHubClient } from "../github/client.ts";
import { GitHubApiError, type GitHubRepo } from "../github/types.ts";
import {
  aggregateRepoActivity,
  getLastActivityDay,
  mergeRepoDays,
  normalizeRepoMetadata,
  shiftUtcDay,
  toUtcDay,
} from "./aggregate.ts";
import {
  readCrawlStatus,
  readRepoDataFile,
  writeCrawlStatus,
  writeRepoDataFile,
} from "./store.ts";
import type { CrawlFailure, CrawlStatusFile, RepoDataFile } from "./types.ts";

export interface CrawlOptions {
  mode: "backfill" | "incremental";
  owner?: string;
  dataDir: string;
  todayUtc?: string;
  limit?: number;
  repos?: string[];
  force?: boolean;
  onBatchComplete?: (info: {
    completed: number;
    total: number;
  }) => Promise<void> | void;
  batchSize?: number;
  log?: (msg: string) => void;
}

export interface CrawlSummary {
  mode: "backfill" | "incremental";
  totalRepos: number;
  processedRepos: number;
  skippedRepos: number;
  failedRepos: CrawlFailure[];
  requestsMade: number;
}

function matchesRepoFilter(repo: GitHubRepo, filterSet: Set<string>): boolean {
  return filterSet.has(repo.full_name) || filterSet.has(repo.name);
}

export async function runCrawl(
  client: GitHubClient,
  options: CrawlOptions,
): Promise<CrawlSummary> {
  const owner = options.owner ?? "AkaraChen";
  const todayUtc = options.todayUtc ?? new Date().toISOString().slice(0, 10);
  const untilIso = `${todayUtc}T23:59:59Z`;
  const log = options.log ?? console.log;

  const existingStatus = await readCrawlStatus(options.dataDir);
  const backfilledSet = new Set<string>(existingStatus?.backfilledRepos ?? []);
  const previousFailedMap = new Map<string, CrawlFailure>(
    (existingStatus?.failedRepos ?? []).map((f) => [f.full_name, f]),
  );

  log(`[crawl] Listing repositories for ${owner} (mode=${options.mode})...`);
  const allRepos = await client.listOwnerRepos(owner);
  allRepos.sort((a, b) =>
    a.full_name < b.full_name ? -1 : a.full_name > b.full_name ? 1 : 0,
  );

  let targetRepos = allRepos;
  if (options.repos && options.repos.length > 0) {
    const filterSet = new Set(options.repos);
    targetRepos = targetRepos.filter((r) => matchesRepoFilter(r, filterSet));
  }
  if (options.limit != null && options.limit >= 0) {
    targetRepos = targetRepos.slice(0, options.limit);
  }

  const estimatedMinRequests = targetRepos.length * 3;
  const rateBefore = client.lastRateLimit;
  log(
    `[crawl] Target repos: ${targetRepos.length}/${allRepos.length} | Estimated min requests: ${estimatedMinRequests} | Used: ${rateBefore?.used ?? client.requestsMade} | Remaining: ${rateBefore?.remaining ?? "unknown"}`,
  );

  let processedRepos = 0;
  let skippedRepos = 0;
  const batchSize = options.batchSize ?? 50;

  for (let i = 0; i < targetRepos.length; i++) {
    const repo = targetRepos[i];
    const existing = await readRepoDataFile(options.dataDir, repo.full_name);

    if (
      options.mode === "backfill" &&
      !options.force &&
      existing !== null &&
      backfilledSet.has(repo.full_name)
    ) {
      skippedRepos += 1;
      continue;
    }

    let windowStartDay: string;
    let commitsSince: string;
    let issuesSince: string | undefined;

    if (options.mode === "incremental" && existing !== null) {
      const lastDay = getLastActivityDay(existing.days);
      windowStartDay = lastDay
        ? shiftUtcDay(lastDay, -1)
        : backfilledSet.has(repo.full_name)
          ? shiftUtcDay(todayUtc, -1)
          : toUtcDay(repo.created_at);
      commitsSince = `${windowStartDay}T00:00:00Z`;
      issuesSince = `${windowStartDay}T00:00:00Z`;
    } else {
      windowStartDay = toUtcDay(repo.created_at);
      commitsSince = repo.created_at;
      issuesSince = undefined;
    }

    let step: CrawlFailure["step"] = "commits";
    try {
      const commits = await client.listRepoCommits(repo.full_name, {
        since: commitsSince,
        until: untilIso,
      });

      step = "issues";
      const issues = await client.listRepoIssues(repo.full_name, {
        since: issuesSince,
      });

      step = "releases";
      const releases = await client.listRepoReleases(repo.full_name);

      const freshDays = aggregateRepoActivity({
        ownerLogin: owner,
        commits,
        issues,
        releases,
        windowStartDay,
        windowEndDay: todayUtc,
      });

      const mergedDays = mergeRepoDays({
        existingDays: existing?.days,
        freshDays,
        windowStartDay:
          options.mode === "incremental" && existing !== null
            ? windowStartDay
            : undefined,
      });

      const fileData: RepoDataFile = {
        repo: normalizeRepoMetadata(repo),
        days: mergedDays,
      };

      await writeRepoDataFile(options.dataDir, fileData);
      backfilledSet.add(repo.full_name);
      previousFailedMap.delete(repo.full_name);
      processedRepos += 1;

      if (
        (processedRepos % 25 === 0 || i === targetRepos.length - 1) &&
        client.lastRateLimit
      ) {
        log(
          `[crawl] Progress ${i + 1}/${targetRepos.length} (${repo.full_name}) | Requests made: ${client.requestsMade} | Used: ${client.lastRateLimit.used} | Remaining: ${client.lastRateLimit.remaining}`,
        );
      }

      if (
        options.onBatchComplete &&
        processedRepos > 0 &&
        processedRepos % batchSize === 0
      ) {
        const statusSnapshot: CrawlStatusFile = {
          lastRunDate: todayUtc,
          mode: options.mode,
          totalRepos: allRepos.length,
          backfilledRepos: [...backfilledSet],
          failedRepos: [...previousFailedMap.values()],
        };
        await writeCrawlStatus(options.dataDir, statusSnapshot);
        await options.onBatchComplete({
          completed: i + 1,
          total: targetRepos.length,
        });
      }
    } catch (err) {
      const status = err instanceof GitHubApiError ? err.status : null;
      const message = err instanceof Error ? err.message : String(err);
      log(`[crawl][error] ${repo.full_name} (${step}): ${message}`);
      previousFailedMap.set(repo.full_name, {
        full_name: repo.full_name,
        step,
        status,
        message,
      });
    }
  }

  const finalStatus: CrawlStatusFile = {
    lastRunDate: todayUtc,
    mode: options.mode,
    totalRepos: allRepos.length,
    backfilledRepos: [...backfilledSet],
    failedRepos: [...previousFailedMap.values()],
  };
  await writeCrawlStatus(options.dataDir, finalStatus);

  const rateAfter = client.lastRateLimit;
  log(
    `[crawl] Done. Processed=${processedRepos}, Skipped=${skippedRepos}, Failed=${finalStatus.failedRepos.length} | Total requests=${client.requestsMade} | Used=${rateAfter?.used ?? client.requestsMade} | Remaining=${rateAfter?.remaining ?? "unknown"}`,
  );

  return {
    mode: options.mode,
    totalRepos: allRepos.length,
    processedRepos,
    skippedRepos,
    failedRepos: finalStatus.failedRepos,
    requestsMade: client.requestsMade,
  };
}
