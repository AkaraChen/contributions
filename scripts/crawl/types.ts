export interface RepoMetadata {
  name: string;
  full_name: string;
  description: string | null;
  language: string | null;
  topics: string[];
  stargazers_count: number;
  forks_count: number;
  created_at: string;
  pushed_at: string | null;
  archived: boolean;
  fork: boolean;
}

export interface DayActivity {
  commits: number;
  commitsOthers: number;
  prs: number;
  issues: number;
  releases: number;
}

export interface RepoDataFile {
  repo: RepoMetadata;
  days: Record<string, DayActivity>;
}

export interface CrawlFailure {
  full_name: string;
  step: "repos" | "commits" | "issues" | "releases";
  status: number | null;
  message: string;
}

export interface CrawlStatusFile {
  lastRunDate: string;
  mode: "backfill" | "incremental";
  totalRepos: number;
  backfilledRepos: string[];
  failedRepos: CrawlFailure[];
}
