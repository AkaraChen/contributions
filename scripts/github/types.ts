export interface GitHubRepo {
  name: string;
  full_name: string;
  description: string | null;
  language: string | null;
  topics?: string[];
  stargazers_count: number;
  forks_count: number;
  created_at: string;
  pushed_at: string | null;
  archived: boolean;
  fork: boolean;
  private?: boolean;
}

export interface GitHubCommit {
  sha: string;
  author: { login?: string } | null;
  commit: {
    author?: { date?: string } | null;
    committer?: { date?: string } | null;
  };
}

export interface GitHubIssue {
  number: number;
  created_at: string;
  updated_at?: string;
  pull_request?: unknown;
}

export interface GitHubRelease {
  id: number;
  published_at: string | null;
  created_at: string;
  draft?: boolean;
}

export interface RateLimitInfo {
  limit: number;
  remaining: number;
  used: number;
  resetAt: number;
}

export type FetchLike = (
  input: string | URL | Request,
  init?: RequestInit,
) => Promise<Response>;

export type SleepLike = (ms: number) => Promise<void>;

export class GitHubApiError extends Error {
  readonly status: number;
  readonly url: string;

  constructor(status: number, url: string, message: string) {
    super(message);
    this.name = "GitHubApiError";
    this.status = status;
    this.url = url;
  }
}
