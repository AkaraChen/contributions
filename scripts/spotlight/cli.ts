import { resolve } from "node:path";
import { computeSpotlight, getCycleInfo } from "./algorithm.ts";
import {
  readCycleSnapshot,
  readRepoPoolFromData,
  writeCycleSnapshot,
} from "./store.ts";

function parseArgs(argv: string[]): {
  date: string;
  includeForks: boolean;
  dataDir: string;
  json: boolean;
} {
  let date = new Date().toISOString().slice(0, 10);
  let includeForks = false;
  let dataDir = resolve(process.cwd(), "data");
  let json = false;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--date" && argv[i + 1]) {
      date = argv[++i];
    } else if (arg.startsWith("--date=")) {
      date = arg.slice("--date=".length);
    } else if (arg === "--include-forks") {
      includeForks = true;
    } else if (arg === "--data-dir" && argv[i + 1]) {
      dataDir = resolve(process.cwd(), argv[++i]);
    } else if (arg === "--json") {
      json = true;
    }
  }
  return { date, includeForks, dataDir, json };
}

async function main(): Promise<void> {
  const { date, includeForks, dataDir, json } = parseArgs(process.argv.slice(2));
  const info = getCycleInfo(date);
  const existingSnapshot = await readCycleSnapshot(dataDir, info.cycleIndex);
  const repos = existingSnapshot ? [] : await readRepoPoolFromData(dataDir);

  const result = computeSpotlight({
    date,
    repos,
    snapshot: existingSnapshot,
    includeForks,
  });

  if (result.shouldWriteSnapshot && result.snapshotToWrite) {
    await writeCycleSnapshot(dataDir, result.snapshotToWrite);
  }

  if (json) {
    console.log(
      JSON.stringify(
        {
          date: result.date,
          dayIndex: result.dayIndex,
          cycleIndex: result.cycleIndex,
          dayInCycle: result.dayInCycle,
          poolSize: result.poolSize,
          usedSnapshot: result.usedSnapshot,
          spotlight: result.spotlight,
        },
        null,
        2,
      ),
    );
    return;
  }

  console.log(
    `Spotlight ${result.date} (dayIndex=${result.dayIndex}, cycle=${result.cycleIndex}, dayInCycle=${result.dayInCycle}, pool=${result.poolSize}, snapshot=${result.usedSnapshot ? "yes" : "no"})`,
  );
  for (const repo of result.spotlight) {
    console.log(`- ${repo}`);
  }
}

if (import.meta.main) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
