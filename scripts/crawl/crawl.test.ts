import { afterEach, describe, expect, test } from "bun:test";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { GitHubClient, parseNextLink } from "../github/client.ts";
import type { FetchLike } from "../github/types.ts";
import {
  aggregateRepoActivity,
  formatRepoDataFile,
  mergeRepoDays,
  shiftUtcDay,
  toUtcDay,
} from "./aggregate.ts";
import { runCrawl } from "./runner.ts";
import { readCrawlStatus, readRepoDataFile } from "./store.ts";

let tempDirs: string[] = [];

afterEach(async () => {
  await Promise.all(
    tempDirs.map((dir) => rm(dir, { recursive: true, force: true })),
  );
  tempDirs = [];
});

function jsonResponse(
  body: unknown,
  init?: { status?: number; headers?: Record<string, string> },
): Response {
  const headers = new Headers({
    "content-type": "application/json",
    "x-ratelimit-limit": "5000",
    "x-ratelimit-remaining": "4999",
    "x-ratelimit-used": "1",
    ...(init?.headers ?? {}),
  });
  return new Response(JSON.stringify(body), {
    status: init?.status ?? 200,
    headers,
  });
}

describe("github client", () => {
  test("parses Link rel=next header", () => {
    const header =
      '<https://api.github.com/users/AkaraChen/repos?page=2>; rel="next", <https://api.github.com/users/AkaraChen/repos?page=4>; rel="last"';
    expect(parseNextLink(header)).toBe(
      "https://api.github.com/users/AkaraChen/repos?page=2",
    );
    expect(parseNextLink(null)).toBeNull();
  });

  test("paginates via Link header and handles 409 empty repo on commits", async () => {
    const calls: string[] = [];
    const fakeFetch: FetchLike = async (input) => {
      const url = String(input);
      calls.push(url);
      const page = new URL(url).searchParams.get("page");
      if (url.includes("/users/AkaraChen/repos") && page === "1") {
        return jsonResponse([{ name: "r1", full_name: "AkaraChen/r1" }], {
          headers: {
            link: '<https://api.github.com/users/AkaraChen/repos?per_page=100&type=owner&page=2>; rel="next"',
          },
        });
      }
      if (url.includes("/users/AkaraChen/repos") && page === "2") {
        return jsonResponse([{ name: "r2", full_name: "AkaraChen/r2" }]);
      }
      if (url.includes("/repos/AkaraChen/r1/commits")) {
        return jsonResponse(
          { message: "Git Repository is empty." },
          { status: 409 },
        );
      }
      return jsonResponse([]);
    };

    const client = new GitHubClient({
      token: "test-token",
      fetchFn: fakeFetch,
      sleepFn: async () => {},
    });

    const repos = await client.listOwnerRepos("AkaraChen");
    expect(repos.map((r) => r.full_name)).toEqual([
      "AkaraChen/r1",
      "AkaraChen/r2",
    ]);

    const commits = await client.listRepoCommits("AkaraChen/r1", {});
    expect(commits).toEqual([]);
    expect(calls.length).toBe(3);
  });

  test("retries 202, 403, and 5xx with exponential backoff up to 5 times", async () => {
    const sleeps: number[] = [];
    let attempt = 0;

    const fakeFetch: FetchLike = async () => {
      attempt += 1;
      if (attempt === 1) return jsonResponse({ msg: "accepted" }, { status: 202 });
      if (attempt === 2) return jsonResponse({ msg: "rate" }, { status: 403 });
      if (attempt === 3) return jsonResponse({ msg: "err" }, { status: 502 });
      return jsonResponse([]);
    };

    const client = new GitHubClient({
      token: "test-token",
      fetchFn: fakeFetch,
      sleepFn: async (ms) => {
        sleeps.push(ms);
      },
      baseBackoffMs: 10,
    });

    const res = await client.listRepoReleases("AkaraChen/r1");
    expect(res).toEqual([]);
    expect(attempt).toBe(4);
    expect(sleeps).toEqual([10, 20, 40]);
  });

  test("throws after 5 failed retries", async () => {
    const sleeps: number[] = [];
    const fakeFetch: FetchLike = async () =>
      jsonResponse({ msg: "down" }, { status: 503 });

    const client = new GitHubClient({
      token: "test-token",
      fetchFn: fakeFetch,
      sleepFn: async (ms) => {
        sleeps.push(ms);
      },
      baseBackoffMs: 10,
      maxRetries: 5,
    });

    await expect(client.listRepoReleases("AkaraChen/down")).rejects.toThrow(
      "GitHub API 503",
    );
    expect(sleeps).toEqual([10, 20, 40, 80, 160]);
  });
});

describe("crawl aggregation and runner", () => {
  test("aggregates UTC days, distinguishes owner vs others, PRs vs issues, and skips draft releases", () => {
    expect(toUtcDay("2026-05-01T23:30:00-05:00")).toBe("2026-05-02");
    expect(shiftUtcDay("2026-03-01", -1)).toBe("2026-02-28");

    const days = aggregateRepoActivity({
      ownerLogin: "AkaraChen",
      commits: [
        {
          sha: "1",
          author: { login: "AkaraChen" },
          commit: { author: { date: "2026-05-01T23:30:00-05:00" } },
        },
        {
          sha: "2",
          author: { login: "dependabot[bot]" },
          commit: { author: { date: "2026-05-02T10:00:00Z" } },
        },
      ],
      issues: [
        { number: 1, created_at: "2026-05-02T01:00:00Z" },
        {
          number: 2,
          created_at: "2026-05-02T02:00:00Z",
          pull_request: { url: "..." },
        },
      ],
      releases: [
        {
          id: 1,
          published_at: "2026-05-03T00:00:00Z",
          created_at: "2026-05-02T00:00:00Z",
          draft: false,
        },
        {
          id: 2,
          published_at: "2026-05-04T00:00:00Z",
          created_at: "2026-05-04T00:00:00Z",
          draft: true,
        },
      ],
    });

    expect(days).toEqual({
      "2026-05-02": {
        commits: 1,
        commitsOthers: 1,
        prs: 1,
        issues: 1,
        releases: 0,
      },
      "2026-05-03": {
        commits: 0,
        commitsOthers: 0,
        prs: 0,
        issues: 0,
        releases: 1,
      },
    });
  });

  test("mergeRepoDays preserves days before windowStartDay and replaces window days", () => {
    const merged = mergeRepoDays({
      existingDays: {
        "2026-01-01": {
          commits: 2,
          commitsOthers: 0,
          prs: 0,
          issues: 0,
          releases: 0,
        },
        "2026-01-05": {
          commits: 1,
          commitsOthers: 0,
          prs: 0,
          issues: 0,
          releases: 0,
        },
      },
      freshDays: {
        "2026-01-05": {
          commits: 3,
          commitsOthers: 0,
          prs: 1,
          issues: 0,
          releases: 0,
        },
      },
      windowStartDay: "2026-01-04",
    });

    expect(merged).toEqual({
      "2026-01-01": {
        commits: 2,
        commitsOthers: 0,
        prs: 0,
        issues: 0,
        releases: 0,
      },
      "2026-01-05": {
        commits: 3,
        commitsOthers: 0,
        prs: 1,
        issues: 0,
        releases: 0,
      },
    });
  });

  test("runCrawl backfill -> idempotent incremental -> failure recording", async () => {
    const dir = await mkdtemp(join(tmpdir(), "crawl-test-"));
    tempDirs.push(dir);

    const repoFixtures = [
      {
        name: "alpha",
        full_name: "AkaraChen/alpha",
        description: "Alpha",
        language: "TypeScript",
        topics: ["z", "a"],
        stargazers_count: 5,
        forks_count: 1,
        created_at: "2026-01-01T00:00:00Z",
        pushed_at: "2026-01-10T00:00:00Z",
        archived: false,
        fork: false,
      },
      {
        name: "broken",
        full_name: "AkaraChen/broken",
        description: null,
        language: null,
        topics: [],
        stargazers_count: 0,
        forks_count: 0,
        created_at: "2026-01-01T00:00:00Z",
        pushed_at: null,
        archived: false,
        fork: true,
      },
    ];

    const fakeFetch: FetchLike = async (input) => {
      const url = String(input);
      if (url.includes("/users/AkaraChen/repos")) {
        return jsonResponse(repoFixtures);
      }
      if (url.includes("/repos/AkaraChen/alpha/commits")) {
        return jsonResponse([
          {
            sha: "c1",
            author: { login: "AkaraChen" },
            commit: { author: { date: "2026-01-10T12:00:00Z" } },
          },
        ]);
      }
      if (url.includes("/repos/AkaraChen/alpha/issues")) {
        return jsonResponse([
          { number: 1, created_at: "2026-01-09T12:00:00Z" },
        ]);
      }
      if (url.includes("/repos/AkaraChen/alpha/releases")) {
        return jsonResponse([]);
      }
      if (url.includes("/repos/AkaraChen/broken/")) {
        return jsonResponse({ message: "server error" }, { status: 500 });
      }
      return jsonResponse([]);
    };

    const client = new GitHubClient({
      token: "test-token",
      fetchFn: fakeFetch,
      sleepFn: async () => {},
      baseBackoffMs: 1,
      maxRetries: 2,
    });

    const summary1 = await runCrawl(client, {
      mode: "backfill",
      dataDir: dir,
      todayUtc: "2026-01-10",
      log: () => {},
    });

    expect(summary1.processedRepos).toBe(1);
    expect(summary1.failedRepos.length).toBe(1);
    expect(summary1.failedRepos[0].full_name).toBe("AkaraChen/broken");

    const alphaRaw1 = await readFile(
      join(dir, "repos", "AkaraChen__alpha.json"),
      "utf8",
    );
    const alphaParsed = await readRepoDataFile(dir, "AkaraChen/alpha");
    expect(alphaParsed?.repo.topics).toEqual(["a", "z"]);
    expect(formatRepoDataFile(alphaParsed!)).toBe(alphaRaw1);

    const status = await readCrawlStatus(dir);
    expect(status?.backfilledRepos).toEqual(["AkaraChen/alpha"]);
    expect(status?.failedRepos.length).toBe(1);

    // Run incremental twice on alpha -> byte-identical output
    await runCrawl(client, {
      mode: "incremental",
      repos: ["AkaraChen/alpha"],
      dataDir: dir,
      todayUtc: "2026-01-10",
      log: () => {},
    });
    const alphaRaw2 = await readFile(
      join(dir, "repos", "AkaraChen__alpha.json"),
      "utf8",
    );
    expect(alphaRaw2).toBe(alphaRaw1);
  });
});
