import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { CycleSnapshot, RepoEligibility } from "./types.ts";

export async function readCycleSnapshot(
  dataDir: string,
  cycleIndex: number,
): Promise<CycleSnapshot | null> {
  const filePath = join(dataDir, "cycles", `${cycleIndex}.json`);
  try {
    const raw = await readFile(filePath, "utf8");
    return JSON.parse(raw) as CycleSnapshot;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") {
      return null;
    }
    throw err;
  }
}

export async function writeCycleSnapshot(
  dataDir: string,
  snapshot: CycleSnapshot,
): Promise<string> {
  const dir = join(dataDir, "cycles");
  await mkdir(dir, { recursive: true });
  const filePath = join(dir, `${snapshot.cycleIndex}.json`);
  await writeFile(filePath, `${JSON.stringify(snapshot, null, 2)}\n`, "utf8");
  return filePath;
}

export async function readRepoPoolFromData(
  dataDir: string,
): Promise<RepoEligibility[]> {
  const reposDir = join(dataDir, "repos");
  let entries: string[];
  try {
    entries = await readdir(reposDir);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") {
      return [];
    }
    throw err;
  }

  const repos: RepoEligibility[] = [];
  for (const name of entries.sort()) {
    if (!name.endsWith(".json")) continue;
    const raw = await readFile(join(reposDir, name), "utf8");
    const parsed = JSON.parse(raw) as {
      repo?: RepoEligibility;
      full_name?: string;
      archived?: boolean;
      fork?: boolean;
      private?: boolean;
    };
    if (parsed.repo) {
      repos.push(parsed.repo);
    } else if (parsed.full_name) {
      repos.push({
        full_name: parsed.full_name,
        archived: Boolean(parsed.archived),
        fork: Boolean(parsed.fork),
        private: parsed.private,
      });
    }
  }
  return repos;
}
