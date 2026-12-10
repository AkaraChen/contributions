import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { formatRepoDataFile, repoDataFilename } from "./aggregate.ts";
import type { CrawlStatusFile, RepoDataFile } from "./types.ts";

export async function readRepoDataFile(
  dataDir: string,
  fullName: string,
): Promise<RepoDataFile | null> {
  const filePath = join(dataDir, "repos", repoDataFilename(fullName));
  try {
    const raw = await readFile(filePath, "utf8");
    return JSON.parse(raw) as RepoDataFile;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") {
      return null;
    }
    throw err;
  }
}

export async function writeRepoDataFile(
  dataDir: string,
  data: RepoDataFile,
): Promise<string> {
  const dir = join(dataDir, "repos");
  await mkdir(dir, { recursive: true });
  const filePath = join(dir, repoDataFilename(data.repo.full_name));
  await writeFile(filePath, formatRepoDataFile(data), "utf8");
  return filePath;
}

export async function readCrawlStatus(
  dataDir: string,
): Promise<CrawlStatusFile | null> {
  const filePath = join(dataDir, "meta", "crawl-status.json");
  try {
    const raw = await readFile(filePath, "utf8");
    return JSON.parse(raw) as CrawlStatusFile;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") {
      return null;
    }
    throw err;
  }
}

export async function writeCrawlStatus(
  dataDir: string,
  status: CrawlStatusFile,
): Promise<string> {
  const dir = join(dataDir, "meta");
  await mkdir(dir, { recursive: true });
  const filePath = join(dir, "crawl-status.json");
  const normalized: CrawlStatusFile = {
    lastRunDate: status.lastRunDate,
    mode: status.mode,
    totalRepos: status.totalRepos,
    backfilledRepos: [...new Set(status.backfilledRepos)].sort((a, b) =>
      a < b ? -1 : a > b ? 1 : 0,
    ),
    failedRepos: [...status.failedRepos].sort((a, b) =>
      a.full_name < b.full_name ? -1 : a.full_name > b.full_name ? 1 : 0,
    ),
  };
  await writeFile(filePath, `${JSON.stringify(normalized, null, 2)}\n`, "utf8");
  return filePath;
}
