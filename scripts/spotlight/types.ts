export interface RepoEligibility {
  full_name: string;
  archived: boolean;
  fork: boolean;
  private?: boolean;
  // Extra metadata fields (ignored by spotlight algorithm)
  stargazers_count?: number;
  pushed_at?: string | null;
  description?: string | null;
}

export interface CycleSnapshot {
  cycleIndex: number;
  createdAt: string;
  repos: string[];
}

export interface CycleInfo {
  date: string;
  dayIndex: number;
  cycleIndex: number;
  dayInCycle: number;
}

export interface SpotlightResult extends CycleInfo {
  poolSize: number;
  usedSnapshot: boolean;
  shouldWriteSnapshot: boolean;
  snapshotToWrite: CycleSnapshot | null;
  spotlight: string[];
  chunks: string[][];
}
