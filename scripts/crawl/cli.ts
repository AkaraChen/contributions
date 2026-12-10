import { execFileSync } from "node:child_process";
import { resolve } from "node:path";
import { GitHubClient, resolveGitHubToken } from "../github/client.ts";
import { runCrawl } from "./runner.ts";

interface CliArgs {
  mode: "backfill" | "incremental";
  limit?: number;
  repos?: string[];
  dataDir: string;
  force: boolean;
  commitEvery?: number;
}

function parseArgs(argv: string[]): CliArgs {
  let mode: "backfill" | "incremental" = "incremental";
  let limit: number | undefined;
  let repos: string[] | undefined;
  let dataDir = resolve(process.cwd(), "data");
  let force = false;
  let commitEvery: number | undefined;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--mode" && argv[i + 1]) {
      const val = argv[++i];
      if (val !== "backfill" && val !== "incremental") {
        throw new Error(`Invalid --mode: ${val}`);
      }
      mode = val;
    } else if (arg.startsWith("--mode=")) {
      const val = arg.slice("--mode=".length);
      if (val !== "backfill" && val !== "incremental") {
        throw new Error(`Invalid --mode: ${val}`);
      }
      mode = val;
    } else if (arg === "--limit" && argv[i + 1]) {
      limit = Number(argv[++i]);
    } else if (arg.startsWith("--limit=")) {
      limit = Number(arg.slice("--limit=".length));
    } else if (arg === "--repos" && argv[i + 1]) {
      repos = argv[++i]
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean);
    } else if (arg.startsWith("--repos=")) {
      repos = arg
        .slice("--repos=".length)
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean);
    } else if (arg === "--data-dir" && argv[i + 1]) {
      dataDir = resolve(process.cwd(), argv[++i]);
    } else if (arg === "--force") {
      force = true;
    } else if (arg === "--commit-every" && argv[i + 1]) {
      commitEvery = Number(argv[++i]);
    }
  }

  return { mode, limit, repos, dataDir, force, commitEvery };
}

function commitBatch(completed: number, total: number): void {
  execFileSync("git", ["add", "data"], { stdio: "inherit" });
  try {
    execFileSync("git", ["diff", "--cached", "--quiet"]);
  } catch {
    execFileSync(
      "git",
      ["commit", "-m", `data: backfill (${completed}/${total} repos)`],
      { stdio: "inherit" },
    );
  }
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  const token = resolveGitHubToken();
  const client = new GitHubClient({ token });

  const summary = await runCrawl(client, {
    mode: args.mode,
    limit: args.limit,
    repos: args.repos,
    dataDir: args.dataDir,
    force: args.force,
    batchSize: args.commitEvery,
    onBatchComplete: args.commitEvery
      ? ({ completed, total }) => commitBatch(completed, total)
      : undefined,
  });

  if (summary.failedRepos.length > 0) {
    console.error(
      `[crawl] Completed with ${summary.failedRepos.length} failed repo(s). See data/meta/crawl-status.json.`,
    );
    process.exitCode = 1;
  }
}

if (import.meta.main) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
