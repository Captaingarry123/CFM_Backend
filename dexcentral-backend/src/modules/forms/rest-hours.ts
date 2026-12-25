/**
 * Checks a week of rest hours against the minimum of MLC 2006 (Standard A2.3) and
 * STCW (A-VIII/1): 10 hours in any 24, in at most two periods of which one is at
 * least 6 hours, and 77 hours in any 7 days.
 *
 * WHY any 24 hours and not each date: a watch that ends at midnight and starts again
 * at 04:00 looks fine on both dates. The week before is joined on when it was sent.
 *
 * WHY a short week can still be sent: the record must show what really happened. It
 * needs a reason, and the history tells the Master which rule was not met.
 */
import type { Tx } from '../../db/pool.js';
import { badRequest, conflict } from '../../shared/errors.js';
import { REST_HOURS } from './starter-safety-forms.js';

const DAY = 24;
const WEEK = 7 * DAY;
const MIN_REST_DAY = 10;
const MIN_REST_WEEK = 77;
const MIN_LONGEST = 6;
const MS_PER_DAY = 86_400_000;
const MONDAY = 1;

/** A period of work, in hours from the start of the week. */
type Period = [start: number, end: number];

const dayNumber = (date: string) => Date.parse(`${date}T00:00:00Z`) / MS_PER_DAY;
const hours = (time: string) => Number(time.slice(0, 2)) + Number(time.slice(3)) / 60;

export function workPeriods(weekStarting: string, rows: Record<string, unknown>[]): Period[] {
  const periods = rows.map((row): Period => {
    const { date, from, to } = row as Record<string, string>;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date ?? '') || !/^\d{2}:\d{2}$/.test(from ?? '') || !/^\d{2}:\d{2}$/.test(to ?? '')) {
      throw badRequest('Give every work period a date, a start and an end');
    }
    const day = dayNumber(date!) - dayNumber(weekStarting);
    if (day < 0 || day > 6) throw badRequest(`${date} is not in this week`);
    const start = hours(from!);
    const end = to === '00:00' ? DAY : hours(to!);
    if (end <= start) throw badRequest(`${date}: work must end after it starts. For work past midnight, end the row at 00:00 and add a row for the next day`);
    return [day * DAY + start, day * DAY + end];
  }).sort((a, b) => a[0] - b[0]);
  if (periods.some((p, i) => i > 0 && p[0] < periods[i - 1]![1])) throw badRequest('Two work periods overlap');
  return periods;
}

/** The rest periods inside a window, in hours. */
function restIn(periods: Period[], from: number, to: number): number[] {
  const rests: number[] = [];
  let at = from;
  for (const [start, end] of periods) {
    if (end <= from || start >= to) continue;
    if (start > at) rests.push(start - at);
    at = Math.max(at, end);
  }
  if (to > at) rests.push(to - at);
  return rests;
}

/** The rules that were not met between two hours, in words. Rest is shortest in a window that starts or ends where work does. */
export function restBreaches(periods: Period[], from: number, to: number): string[] {
  const edges = periods.flat();
  const windows = (length: number) => [from, to - length, ...edges, ...edges.map((e) => e - length)].filter((t) => t >= from && t + length <= to);
  const total = (rests: number[]) => rests.reduce((sum, r) => sum + r, 0);
  const days = windows(DAY).map((t) => restIn(periods, t, t + DAY));
  // How rest is divided is read 24 hours forward from going on duty and 24 hours back from going
  // off duty, as the Norwegian Maritime Authority explains the rule. A window from the middle of
  // a night's rest would cut that rest in two and report ten unbroken hours as too short.
  const onDuty = periods.flatMap(([start, end]) => [start, end - DAY]).filter((t) => t >= from && t + DAY <= to)
    .map((t) => restIn(periods, t, t + DAY).sort((a, b) => b - a));
  const found: string[] = [];
  if (days.some((r) => total(r) < MIN_REST_DAY)) found.push(`less than ${MIN_REST_DAY} hours of rest in 24 hours`);
  else if (onDuty.some((r) => total(r.slice(0, 2)) < MIN_REST_DAY)) found.push(`the ${MIN_REST_DAY} hours of rest were split into more than two periods`);
  if (onDuty.some((r) => (r[0] ?? 0) < MIN_LONGEST)) found.push(`no rest period of ${MIN_LONGEST} hours in 24 hours`);
  if (windows(WEEK).some((t) => total(restIn(periods, t, t + WEEK)) < MIN_REST_WEEK)) found.push(`less than ${MIN_REST_WEEK} hours of rest in 7 days`);
  return found;
}

/** Returns a line for the record's history, or null for any other form. */
export async function checkRestHours(tx: Tx, rec: { id: string; starterKey: string | null; authorId: string; values: Record<string, any> }): Promise<string | null> {
  const { weekStarting, work = [], reason, correct } = rec.values;
  if (rec.starterKey !== REST_HOURS || !weekStarting) return null;
  const monday = dayNumber(weekStarting);
  if (new Date(monday * MS_PER_DAY).getUTCDay() !== MONDAY) throw badRequest('The week must start on a Monday');
  // One day of room: the ship can be ahead of the server's date.
  if (monday + 6 > Date.now() / MS_PER_DAY + 1) throw badRequest('Send the week when it is over');
  if (correct === false) throw badRequest('Correct the hours before you send them');
  const periods = workPeriods(weekStarting, work);

  await tx.query('select pg_advisory_xact_lock(hashtextextended($1, 0))', [`${REST_HOURS}:${rec.authorId}`]);
  const { rows } = await tx.query<{ reference: string; week: string; work: Record<string, unknown>[] | null }>(
    `select r.reference, r."values"->>'weekStarting' as week, r."values"->'work' as work
       from form_records r join form_templates t on t.id = r.template_id
      where t.starter_key = $1 and r.created_by = $2 and r.id <> $3 and r.submitted_at is not null and r.status <> 'void'
        and r."values"->>'weekStarting' = any($4::text[])`,
    [REST_HOURS, rec.authorId, rec.id, [weekStarting, new Date((monday - 7) * MS_PER_DAY).toISOString().slice(0, 10)]],
  );
  const same = rows.find((r) => r.week === weekStarting);
  if (same) throw conflict(`You already sent this week as ${same.reference}`);
  const before = rows[0];
  const earlier = before ? workPeriods(before.week, before.work ?? []).map(([a, b]): Period => [a - WEEK, b - WEEK]) : [];

  const found = restBreaches([...earlier, ...periods], before ? -WEEK : 0, WEEK);
  const unchecked = before ? '' : ' The week before is not here, so rest across the two weeks was not checked.';
  if (!found.length) return `Meets the minimum hours of rest.${unchecked}`;
  if (!String(reason ?? '').trim()) throw badRequest(`Below the minimum: ${found.join('; ')}. Check the hours. If they are right, write why the rest was too short.`);
  return `Below the minimum hours of rest: ${found.join('; ')}.${unchecked}`;
}
