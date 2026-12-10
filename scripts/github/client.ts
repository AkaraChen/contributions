import { execFileSync } from "node:child_process";
import type {
  FetchLike,
  GitHubCommit,
  GitHubIssue,
  GitHubRelease,
  GitHubRepo,
  RateLimitInfo,
  SleepLike,
} from "./types.ts";
import { GitHubApiError } from "./types.ts";

const GITHUB_API_BASE = "https://api.github.com";
const MAX_RETRIES = 5;
const BASE_BACKOFF_MS = 1000;

export function resolveGitHubToken(
  env: Record<string, string | undefined> = process.env,
): string {
  const fromEnv = env.GITHUB_TOKEN?.trim();
  if (fromEnv) return fromEnv;

  try {
    const out = execFileSync("gh", ["auth", "token"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    }).trim();
    if (out) return out;
  } catch {
    // Fall through to error
  }

  throw new Error(
    "Missing GitHub token: set GITHUB_TOKEN or authenticate with `gh auth login`",
  );
}

export function parseNextLink(linkHeader: string | null): string | null {
  if (!linkHeader) return null;
  const parts = linkHeader.split(",");
  for (const part of parts) {
    const match = /<([^>]+)>;\s*rel="next"/.exec(part.trim());
    if (match) return match[1];
  }
  return null;
}

export function parseRateLimitHeaders(
  headers: Headers,
): RateLimitInfo | null {
  const limit = headers.get("x-ratelimit-limit");
  const remaining = headers.get("x-ratelimit-remaining");
  const used = headers.get("x-ratelimit-used");
  const reset = headers.get("x-ratelimit-reset");
  if (limit == null || remaining == null) return null;
  return {
    limit: Number(limit),
    remaining: Number(remaining),
    used: used != null ? Number(used) : Number(limit) - Number(remaining),
    resetAt: reset != null ? Number(reset) : 0,
  };
}

function isRetryableStatus(status: number): boolean {
  return status === 202 || status === 403 || status >= 500;
}

const defaultSleep: SleepLike = (ms) =>
  new Promise((resolve) => setTimeout(resolve, ms));

export interface GitHubClientOptions {
  token: string;
  fetchFn?: FetchLike;
  sleepFn?: SleepLike;
  baseBackoffMs?: number;
  maxRetries?: number;
  baseUrl?: string;
}

export class GitHubClient {
  private readonly token: string;
  private readonly fetchFn: FetchLike;
  private readonly sleepFn: SleepLike;
  private readonly baseBackoffMs: number;
  private readonly maxRetries: number;
  private readonly baseUrl: string;

  public requestsMade = 0;
  public lastRateLimit: RateLimitInfo | null = null;

  constructor(options: GitHubClientOptions) {
    this.token = options.token;
    this.fetchFn = options.fetchFn ?? fetch;
    this.sleepFn = options.sleepFn ?? defaultSleep;
    this.baseBackoffMs = options.baseBackoffMs ?? BASE_BACKOFF_MS;
    this.maxRetries = options.maxRetries ?? MAX_RETRIES;
    this.baseUrl = options.baseUrl ?? GITHUB_API_BASE;
  }

  async requestJson<T>(
    pathOrUrl: string,
    options?: { allowStatuses?: number[] },
  ): Promise<{ data: T; headers: Headers; status: number }> {
    const url = pathOrUrl.startsWith("http")
      ? pathOrUrl
      : `${this.baseUrl}${pathOrUrl}`;

    let lastError: GitHubApiError | null = null;

    for (let attempt = 0; attempt <= this.maxRetries; attempt++) {
      this.requestsMade += 1;
      const res = await this.fetchFn(url, {
        headers: {
          Accept: "application/vnd.github+json",
          Authorization: `Bearer ${this.token}`,
          "X-GitHub-Api-Version": "2022-11-28",
          "User-Agent": "AkaraChen-contributions-crawler",
        },
      });

      const rate = parseRateLimitHeaders(res.headers);
      if (rate) this.lastRateLimit = rate;

      if (options?.allowStatuses?.includes(res.status)) {
        return {
          data: [] as unknown as T,
          headers: res.headers,
          status: res.status,
        };
      }

      if (res.ok && res.status !== 202) {
        const data = (await res.json()) as T;
        return { data, headers: res.headers, status: res.status };
      }

      const bodyText = await res.text().catch(() => "");
      lastError = new GitHubApiError(
        res.status,
        url,
        `GitHub API ${res.status} for ${url}: ${bodyText.slice(0, 200)}`,
      );

      if (!isRetryableStatus(res.status) || attempt === this.maxRetries) {
        throw lastError;
      }

      const backoffMs = this.baseBackoffMs * 2 ** attempt;
      await this.sleepFn(backoffMs);
    }

    throw lastError ?? new Error(`Unexpected retry failure for ${url}`);
  }

  async paginate<T>(
    initialPath: string,
    options?: {
      allowStatuses?: number[];
      stopWhen?: (items: T[]) => boolean;
    },
  ): Promise<T[]> {
    const all: T[] = [];
    let nextUrl: string | null = initialPath;

    while (nextUrl) {
      const { data, headers, status } = await this.requestJson<T[]>(nextUrl, {
        allowStatuses: options?.allowStatuses,
      });

      if (options?.allowStatuses?.includes(status)) {
        break;
      }

      if (!Array.isArray(data) || data.length === 0) {
        break;
      }

      all.push(...data);
      if (options?.stopWhen?.(data)) {
        break;
      }

      nextUrl = parseNextLink(headers.get("link"));
    }

    return all;
  }

  async listOwnerRepos(username: string): Promise<GitHubRepo[]> {
    return this.paginate<GitHubRepo>(
      `/users/${encodeURIComponent(username)}/repos?per_page=100&type=owner&page=1`,
    );
  }

  async listRepoCommits(
    fullName: string,
    params: { since?: string; until?: string },
  ): Promise<GitHubCommit[]> {
    const query = new URLSearchParams({ per_page: "100" });
    if (params.since) query.set("since", params.since);
    if (params.until) query.set("until", params.until);

    return this.paginate<GitHubCommit>(
      `/repos/${fullName}/commits?${query.toString()}`,
      { allowStatuses: [409] },
    );
  }

  async listRepoIssues(
    fullName: string,
    params: { since?: string },
  ): Promise<GitHubIssue[]> {
    const query = new URLSearchParams({
      state: "all",
      per_page: "100",
    });
    if (params.since) query.set("since", params.since);

    return this.paginate<GitHubIssue>(
      `/repos/${fullName}/issues?${query.toString()}`,
    );
  }

  async listRepoReleases(fullName: string): Promise<GitHubRelease[]> {
    return this.paginate<GitHubRelease>(
      `/repos/${fullName}/releases?per_page=100`,
    );
  }
}
