/**
 * Reporting periods: 2026-W52 (ISO week), 2026-11 (month), 2026-Q4 (quarter).
 * Pure date rules in UTC, so a period means the same in every office.
 */
export type Frequency = 'weekly' | 'monthly' | 'quarterly';

const DAY = 86400_000;
/** Days after the period ends before a report counts as missing. */
export const DAYS_TO_REPORT: Record<Frequency, number> = { weekly: 2, monthly: 5, quarterly: 15 };

const PATTERN: Record<Frequency, RegExp> = {
  weekly: /^(\d{4})-W(\d{2})$/, monthly: /^(\d{4})-(\d{2})$/, quarterly: /^(\d{4})-Q([1-4])$/,
};

/** Monday of ISO week 1: the week that holds 4 January. */
function firstMonday(year: number): number {
  const jan4 = Date.UTC(year, 0, 4);
  return jan4 - ((new Date(jan4).getUTCDay() + 6) % 7) * DAY;
}

export function periodOf(frequency: Frequency, at: Date): string {
  const y = at.getUTCFullYear();
  if (frequency === 'monthly') return `${y}-${String(at.getUTCMonth() + 1).padStart(2, '0')}`;
  if (frequency === 'quarterly') return `${y}-Q${Math.floor(at.getUTCMonth() / 3) + 1}`;
  const t = at.getTime();
  // The last days of December can belong to week 1 of the next year, and the first of January to the year before.
  const year = [y + 1, y, y - 1].find((candidate) => t >= firstMonday(candidate))!;
  return `${year}-W${String(Math.floor((t - firstMonday(year)) / (7 * DAY)) + 1).padStart(2, '0')}`;
}

/** First moment and end (exclusive) of a period, or null when it is not a real one. */
export function periodRange(frequency: Frequency, period: string): { start: Date; end: Date } | null {
  const m = PATTERN[frequency].exec(period);
  if (!m) return null;
  const year = Number(m[1]);
  const n = Number(m[2]);
  let range: { start: Date; end: Date };
  if (frequency === 'weekly') {
    const start = firstMonday(year) + (n - 1) * 7 * DAY;
    range = { start: new Date(start), end: new Date(start + 7 * DAY) };
  } else if (frequency === 'monthly') {
    range = { start: new Date(Date.UTC(year, n - 1, 1)), end: new Date(Date.UTC(year, n, 1)) };
  } else {
    range = { start: new Date(Date.UTC(year, (n - 1) * 3, 1)), end: new Date(Date.UTC(year, n * 3, 1)) };
  }
  return periodOf(frequency, range.start) === period ? range : null; // rejects 2026-13 and 2026-W54
}

/** The latest finished periods, newest first. */
export function finishedPeriods(frequency: Frequency, now: Date, count: number): string[] {
  const out: string[] = [];
  let start = periodRange(frequency, periodOf(frequency, now))!.start;
  while (out.length < count) {
    const period = periodOf(frequency, new Date(start.getTime() - 1));
    out.push(period);
    start = periodRange(frequency, period)!.start;
  }
  return out;
}

export function reportDueAt(frequency: Frequency, period: string): Date {
  return new Date(periodRange(frequency, period)!.end.getTime() + DAYS_TO_REPORT[frequency] * DAY - 1);
}
