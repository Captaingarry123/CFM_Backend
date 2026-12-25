import { describe, expect, it } from 'vitest';
import { restBreaches, workPeriods } from '../src/modules/forms/rest-hours.js';

const WEEK = 168;
const MON = '2026-12-14';
const row = (day: number, from: string, to: string) => ({ date: `2026-12-${14 + day}`, from, to });
const every = (...times: [string, string][]) => [0, 1, 2, 3, 4, 5, 6].flatMap((d) => times.map(([a, b]) => row(d, a, b)));
const check = (rows: ReturnType<typeof row>[]) => restBreaches(workPeriods(MON, rows), 0, WEEK);

describe('hours of rest', () => {
  it('accepts a normal watch and a week without work', () => {
    expect(check(every(['00:00', '04:00'], ['12:00', '16:00']))).toEqual([]);
    expect(check([])).toEqual([]);
  });
  it('accepts exactly 10 hours, split 6 and 4', () => {
    expect(check(every(['06:00', '13:00'], ['17:00', '00:00'])).filter((x) => !x.includes('7 days'))).toEqual([]);
  });
  it('accepts a long working day with ten unbroken hours of rest at night', () => {
    expect(check(every(['05:30', '13:00'], ['16:00', '19:30']))).toEqual([]);
  });
  it('finds a short rest across midnight that looks fine on each date', () => {
    expect(check([row(0, '12:00', '00:00'), row(1, '03:00', '12:00')]).join()).toMatch(/less than 10 hours of rest in 24 hours/);
  });
  it('finds rest cut into too many pieces, or without 6 hours in one piece', () => {
    expect(check([row(2, '04:00', '08:00'), row(2, '12:00', '16:00'), row(2, '20:00', '00:00'), row(3, '04:00', '08:00')]).join()).toMatch(/more than two periods.*no rest period of 6 hours/);
  });
  it('finds less than 77 hours in 7 days', () => {
    expect(check(every(['06:00', '19:30']))).toEqual(['less than 77 hours of rest in 7 days']);
  });
  it('refuses overlaps, days of another week and work past midnight in one row', () => {
    expect(() => workPeriods(MON, [row(0, '08:00', '12:00'), row(0, '11:00', '13:00')])).toThrow(/overlap/);
    expect(() => workPeriods(MON, [row(8, '08:00', '12:00')])).toThrow(/not in this week/);
    expect(() => workPeriods(MON, [row(0, '20:00', '04:00')])).toThrow(/past midnight/);
  });
});
