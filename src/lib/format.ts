import type { DayActivity } from "../../scripts/crawl/types.ts";

const MS_PER_DAY = 86_400_000;

export function parseUtcDate(dateStr: string): Date {
  const [y, m, d] = dateStr.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d));
}

export function formatDateUtc(d: Date): string {
  return d.toISOString().slice(0, 10);
}

export function addDays(dateStr: string, delta: number): string {
  const ts = parseUtcDate(dateStr).getTime() + delta * MS_PER_DAY;
  return formatDateUtc(new Date(ts));
}

export function getDateRange(startDate: string, endDate: string): string[] {
  const dates: string[] = [];
  let cur = parseUtcDate(startDate).getTime();
  const end = parseUtcDate(endDate).getTime();
  while (cur <= end) {
    dates.push(formatDateUtc(new Date(cur)));
    cur += MS_PER_DAY;
  }
  return dates;
}

export function formatAbsoluteUtc(iso: string | null): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return `${d.toISOString().slice(0, 16).replace("T", " ")} UTC`;
}

export function formatRelativeTime(
  iso: string | null,
  referenceDate: string,
): string {
  if (!iso) return "—";
  const target = new Date(iso);
  if (Number.isNaN(target.getTime())) return "—";
  // Use end of reference UTC day so same-day pushes read "today"
  const refTs = parseUtcDate(referenceDate).getTime() + MS_PER_DAY - 1;
  const diffMs = refTs - target.getTime();
  if (diffMs < 0) return "today";
  const diffDays = Math.floor(diffMs / MS_PER_DAY);
  if (diffDays === 0) return "today";
  if (diffDays === 1) return "1d ago";
  if (diffDays < 30) return `${diffDays}d ago`;
  const diffMonths = Math.floor(diffDays / 30);
  if (diffMonths < 12) return `${diffMonths}mo ago`;
  const diffYears = Math.floor(diffDays / 365);
  return `${diffYears}y ago`;
}

export interface HeatmapCell {
  date: string;
  commits: number;
  level: 0 | 1 | 2 | 3 | 4;
  inRange: boolean;
}

export interface HeatmapWeek {
  cells: HeatmapCell[];
  monthLabel: string | null;
}

export interface HeatmapData {
  weeks: HeatmapWeek[];
  totalCommits: number;
  startDate: string;
  endDate: string;
}

const MONTH_NAMES = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec",
];

/**
 * Build a 7xN Monday-first commit heatmap covering the last 365 days up to endDate.
 */
export function buildYearHeatmap(
  days: Record<string, DayActivity>,
  endDate: string,
): HeatmapData {
  const end = parseUtcDate(endDate);
  const startRaw = new Date(end.getTime() - 364 * MS_PER_DAY);
  // Align start backwards to Monday (0 = Mon .. 6 = Sun)
  const startDow = (startRaw.getUTCDay() + 6) % 7;
  const gridStart = new Date(startRaw.getTime() - startDow * MS_PER_DAY);
  // Align end forwards to Sunday
  const endDow = (end.getUTCDay() + 6) % 7;
  const gridEnd = new Date(end.getTime() + (6 - endDow) * MS_PER_DAY);

  const rangeStartTs = startRaw.getTime();
  const rangeEndTs = end.getTime();

  // Compute max commits in range for 5-level scaling
  let maxCommits = 0;
  let totalCommits = 0;
  for (let ts = rangeStartTs; ts <= rangeEndTs; ts += MS_PER_DAY) {
    const key = formatDateUtc(new Date(ts));
    const c = days[key]?.commits ?? 0;
    totalCommits += c;
    if (c > maxCommits) maxCommits = c;
  }

  function toLevel(count: number): 0 | 1 | 2 | 3 | 4 {
    if (count <= 0) return 0;
    if (maxCommits <= 4) {
      return Math.min(4, count) as 1 | 2 | 3 | 4;
    }
    const ratio = count / maxCommits;
    if (ratio <= 0.25) return 1;
    if (ratio <= 0.5) return 2;
    if (ratio <= 0.75) return 3;
    return 4;
  }

  const weeks: HeatmapWeek[] = [];
  let lastLabeledMonth = -1;

  for (let wTs = gridStart.getTime(); wTs <= gridEnd.getTime(); wTs += 7 * MS_PER_DAY) {
    const cells: HeatmapCell[] = [];
    let monthLabel: string | null = null;

    for (let row = 0; row < 7; row++) {
      const ts = wTs + row * MS_PER_DAY;
      const d = new Date(ts);
      const dateStr = formatDateUtc(d);
      const inRange = ts >= rangeStartTs && ts <= rangeEndTs;
      const commits = inRange ? (days[dateStr]?.commits ?? 0) : 0;
      cells.push({
        date: dateStr,
        commits,
        level: inRange ? toLevel(commits) : 0,
        inRange,
      });

      if (inRange && d.getUTCDate() <= 7 && row === 0) {
        const m = d.getUTCMonth();
        if (m !== lastLabeledMonth) {
          monthLabel = MONTH_NAMES[m];
          lastLabeledMonth = m;
        }
      }
    }

    // Label first week if it hasn't been labeled yet
    if (weeks.length === 0 && monthLabel === null) {
      const firstInRange = cells.find((c) => c.inRange);
      if (firstInRange) {
        const m = parseUtcDate(firstInRange.date).getUTCMonth();
        monthLabel = MONTH_NAMES[m];
        lastLabeledMonth = m;
      }
    }

    weeks.push({ cells, monthLabel });
  }

  return {
    weeks,
    totalCommits,
    startDate: formatDateUtc(startRaw),
    endDate,
  };
}

export interface MonthlyCommitsPoint {
  month: string; // YYYY-MM
  year: string;
  commits: number;
  showYearLabel: boolean;
}

/**
 * Aggregate commits per month across the entire repository history
 * (from earliest month with commits to latest month with commits, filling gaps with 0).
 */
export function buildMonthlyCommits(
  days: Record<string, DayActivity>,
): { points: MonthlyCommitsPoint[]; maxCommits: number; totalCommits: number } {
  const byMonth = new Map<string, number>();
  let totalCommits = 0;

  for (const [dateStr, activity] of Object.entries(days)) {
    if (activity.commits > 0) {
      const month = dateStr.slice(0, 7);
      byMonth.set(month, (byMonth.get(month) ?? 0) + activity.commits);
      totalCommits += activity.commits;
    }
  }

  if (byMonth.size === 0) {
    return { points: [], maxCommits: 0, totalCommits: 0 };
  }

  const sortedMonths = [...byMonth.keys()].sort();
  const first = sortedMonths[0];
  const last = sortedMonths[sortedMonths.length - 1];

  const [startY, startM] = first.split("-").map(Number);
  const [endY, endM] = last.split("-").map(Number);

  const points: MonthlyCommitsPoint[] = [];
  let maxCommits = 0;
  let prevYear = "";

  let y = startY;
  let m = startM;
  while (y < endY || (y === endY && m <= endM)) {
    const key = `${String(y).padStart(4, "0")}-${String(m).padStart(2, "0")}`;
    const commits = byMonth.get(key) ?? 0;
    if (commits > maxCommits) maxCommits = commits;
    const yearStr = String(y);
    const showYearLabel = yearStr !== prevYear;
    prevYear = yearStr;
    points.push({ month: key, year: yearStr, commits, showYearLabel });
    m++;
    if (m > 12) {
      m = 1;
      y++;
    }
  }

  return { points, maxCommits, totalCommits };
}

export interface ActiveDayRow {
  date: string;
  commits: number;
  commitsOthers: number;
  prs: number;
  issues: number;
  releases: number;
}

export function getActiveDaysDesc(days: Record<string, DayActivity>): ActiveDayRow[] {
  const rows: ActiveDayRow[] = [];
  for (const [date, a] of Object.entries(days)) {
    if (
      a.commits > 0 ||
      a.commitsOthers > 0 ||
      a.prs > 0 ||
      a.issues > 0 ||
      a.releases > 0
    ) {
      rows.push({
        date,
        commits: a.commits,
        commitsOthers: a.commitsOthers,
        prs: a.prs,
        issues: a.issues,
        releases: a.releases,
      });
    }
  }
  rows.sort((a, b) => (a.date > b.date ? -1 : a.date < b.date ? 1 : 0));
  return rows;
}
