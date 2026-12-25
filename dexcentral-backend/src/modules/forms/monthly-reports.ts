/**
 * The monthly reports of the Master, the deck and the engine room.
 *
 * WHY they do not ask how many drills, incidents or defects there were: the ship already sent
 * those records. The server counts them when the report is sent and writes the numbers in its
 * history, so the report cannot say something else than the records.
 *
 * One report for each month: a second one is refused while the first stands.
 */
import type { Tx } from '../../db/pool.js';
import { badRequest, conflict } from '../../shared/errors.js';
import { f, req, type StarterForm } from './starter-helpers.js';

const MASTER = 'monthly-report-master';
const DECK = 'monthly-report-deck';
const ENGINE = 'monthly-report-engine';
export const MONTHLY = [MASTER, DECK, ENGINE];

/** What the office wants to see at a glance. Records about a person are never counted here. */
const COUNTED = [
  'incident-report', 'near-miss', 'non-conformity-vessel', 'defect-report', 'drill-report', 'safety-meeting', 'toolbox-talk',
  'inspection-on-board', 'accommodation-inspection', 'permit-hot-work', 'permit-enclosed-space', 'permit-general',
];
const MS_PER_DAY = 86_400_000;

const report = { side: 'vessel', departmentCode: 'VSL', category: 'Reports', basis: 'sms' } as const;
const month = req('periodTo', 'Last day of the month', 'date', { help: 'Such as 2027-01-31. The numbers of drills, incidents, defects and permits are added from the records the ship has sent.' });

export const MONTHLY_FORMS: StarterForm[] = [
  {
    ...report, key: MASTER, code: 'MRM', title: "Master's monthly report", legalReference: 'ISM Code 5 and 12',
    fields: [
      month,
      req('voyages', 'Voyages and ports', 'textarea', { section: '1. Voyages' }),
      req('seaDays', 'Days at sea', 'number', { section: '1. Voyages' }),
      req('portDays', 'Days in port or at anchor', 'number', { section: '1. Voyages' }),
      f('offHire', 'Off-hire (hours)', 'number', { section: '1. Voyages' }),
      f('cargoLoaded', 'Cargo loaded (t)', 'number', { section: '1. Voyages' }),
      f('cargoDischarged', 'Cargo discharged (t)', 'number', { section: '1. Voyages' }),
      req('safety', 'Safety, security and environment', 'textarea', { section: '2. Ship and crew' }),
      req('technical', 'Condition of the ship', 'textarea', { section: '2. Ship and crew' }),
      req('people', 'Crew: changes, training and well-being', 'textarea', { section: '2. Ship and crew', help: 'No names and no medical details' }),
      f('needed', 'Needed from the office', 'textarea', { section: '3. Office' }),
    ],
    filledBy: ['master'],
    reviewChain: ['ops-manager'],
  },
  {
    ...report, key: DECK, code: 'MRD', title: 'Monthly report, deck',
    fields: [
      month,
      req('work', 'Maintenance and work done on deck', 'textarea'),
      f('cargo', 'Cargo, holds or tanks, and cargo gear', 'textarea'),
      req('condition', 'Condition of hull, deck and safety equipment', 'textarea'),
      f('overdue', 'Overdue or not finished, and why', 'textarea'),
      f('plan', 'Plan for next month', 'textarea'),
      f('needed', 'Stores or help needed', 'textarea'),
    ],
    filledBy: ['chief-officer'],
    reviewChain: ['master'],
  },
  {
    ...report, key: ENGINE, code: 'MRE', title: 'Monthly report, engine room',
    fields: [
      month,
      req('consumed', 'Fuel and lubricating oil', 'table', {
        section: '1. Consumption',
        columns: [
          { key: 'kind', label: 'Fuel or oil', type: 'text' }, { key: 'unit', label: 'Unit', type: 'select', options: ['t', 'm3', 'l'] },
          { key: 'before', label: 'On board at the start', type: 'number' }, { key: 'received', label: 'Received', type: 'number' },
          { key: 'used', label: 'Used', type: 'number' }, { key: 'left', label: 'On board at the end', type: 'number' },
          { key: 'remarks', label: 'Remarks', type: 'text' },
        ],
      }),
      req('work', 'Overhauls and work done', 'textarea', { section: '2. Machinery' }),
      req('condition', 'Condition of machinery', 'textarea', { section: '2. Machinery' }),
      f('overdue', 'Overdue or not finished, and why', 'textarea', { section: '2. Machinery' }),
      f('plan', 'Plan for next month', 'textarea', { section: '2. Machinery' }),
      f('needed', 'Spare parts or help needed', 'textarea', { section: '2. Machinery' }),
    ],
    filledBy: ['second-engineer', 'chief-engineer'],
    reviewChain: ['chief-engineer', 'tech-superintendent'],
  },
];

/** Tolerance when tank figures are rounded: 1 % of what was there, or 1 unit. */
const differs = (expected: number, found: number) => Math.abs(expected - found) > Math.max(1, Math.abs(expected) / 100);

function checkAnswers(starterKey: string, v: Record<string, any>, last: Date): void {
  if (starterKey === MASTER) {
    const days = last.getUTCDate();
    if (v.seaDays < 0 || v.portDays < 0 || v.offHire < 0 || v.cargoLoaded < 0 || v.cargoDischarged < 0) throw badRequest('Days, hours and cargo cannot be below zero');
    if (v.seaDays + v.portDays > days) throw badRequest(`Days at sea and in port are more than the ${days} days of this month`);
  }
  if (starterKey === ENGINE) {
    for (const r of Array.isArray(v.consumed) ? v.consumed : []) {
      if (!r.kind || !r.unit || typeof r.before !== 'number' || typeof r.used !== 'number' || typeof r.left !== 'number') {
        throw badRequest('Give every line the fuel or oil, its unit, what was on board at the start, what was used, and what is left');
      }
      if ([r.before, r.received, r.used, r.left].some((n) => n < 0)) throw badRequest(`${r.kind}: a quantity cannot be below zero`);
      const expected = r.before + (r.received ?? 0) - r.used;
      if (differs(expected, r.left) && !r.remarks) throw badRequest(`${r.kind}: the numbers leave ${expected.toFixed(1)} ${r.unit}, not ${r.left}. Correct them, or write a remark.`);
    }
  }
}

/** Checks a monthly report, and says which records the ship sent in that month, for its history. */
export async function checkMonthlyReport(
  tx: Tx, { id, vesselId, starterKey, values }: { id: string; vesselId: string | null; starterKey: string | null; values: Record<string, any> },
): Promise<string | null> {
  if (!starterKey || !MONTHLY.includes(starterKey) || !values.periodTo || !vesselId) return null;
  const last = new Date(`${values.periodTo}T00:00:00Z`);
  const next = new Date(last.getTime() + MS_PER_DAY);
  if (next.getUTCDate() !== 1) throw badRequest('Give the last day of the month');
  // A ship may be up to 14 hours ahead of UTC.
  if (last.getTime() > Date.now() + MS_PER_DAY) throw badRequest('This month is not over yet');
  checkAnswers(starterKey, values, last);

  // Two people may send the same month at the same moment.
  await tx.query('select pg_advisory_xact_lock(hashtextextended($1, 0))', [`${starterKey}:${vesselId}:${values.periodTo}`]);
  const same = await tx.query<{ reference: string }>(
    `select r.reference from form_records r join form_templates t on t.id = r.template_id
      where t.starter_key = $1 and r.vessel_id = $2 and r."values"->>'periodTo' = $3 and r.id <> $4
        and r.submitted_at is not null and r.status <> 'void' limit 1`, [starterKey, vesselId, values.periodTo, id],
  );
  if (same.rows[0]) throw conflict(`This month was already reported in ${same.rows[0].reference}. Add a comment there, or cancel it first.`);

  const first = new Date(Date.UTC(last.getUTCFullYear(), last.getUTCMonth(), 1));
  const { rows } = await tx.query<{ title: string; n: number }>(
    `select t.title, count(*)::int as n from form_records r join form_templates t on t.id = r.template_id
      where r.vessel_id = $1 and t.starter_key = any($2::text[]) and r.submitted_at >= $3 and r.submitted_at < $4 and r.status <> 'void'
      group by t.title order by t.title`, [vesselId, COUNTED, first, next],
  );
  return rows.length ? `Records the ship sent in this month: ${rows.map((r) => `${r.title}: ${r.n}`).join('; ')}` : 'The ship sent no safety or defect records in this month';
}
