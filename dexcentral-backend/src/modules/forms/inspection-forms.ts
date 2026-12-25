/**
 * Port state control and vetting, seen from the ship: its own check before the inspector comes,
 * and what the inspector found.
 *
 * The checks are our own wording. The OCIMF SIRE 2.0 question library and the RightShip checklist
 * are copyrighted; a client who holds the licence adds them as forms of its own.
 *
 * WHY an inspection is refused the second time: two records of one visit count its deficiencies
 * twice. The ship may always send its own report, also after the office was first, because the
 * report of the inspector is handed over on board.
 */
import type { Tx } from '../../db/pool.js';
import { badRequest, conflict } from '../../shared/errors.js';
import { CLEAN, DETAINED, INSPECTION, REGIMES } from './office-forms.js';
import { f, req, type StarterForm } from './starter-helpers.js';

export const SHIP_INSPECTION = 'inspection-on-board';
const PSC_CHECK = 'psc-readiness';
const VETTING_CHECK = 'vetting-readiness';
const FOUND = 'Deficiencies or observations';

const base = { side: 'vessel', departmentCode: 'VSL', category: 'Inspection', basis: 'sms' } as const;

const readiness = (key: string, code: string, title: string, legalReference: string, areas: [string, string, string[]][]): StarterForm => ({
  ...base, key, code, title, legalReference,
  fields: [
    req('checkedOn', 'Date of the check', 'date', { section: '1. Check' }),
    req('port', 'Port where the inspection is expected', 'text', { section: '1. Check' }),
    f('expectedOn', 'Inspection expected on', 'date', { section: '1. Check' }),
    ...areas.map(([area, label, options]) => req(area, label, 'checklist', { section: '2. Ready for inspection', options })),
    f('open', 'Not ready: what is done, by whom and by when', 'table', {
      section: '3. Open points',
      columns: [
        { key: 'point', label: 'Point', type: 'text' }, { key: 'action', label: 'Action', type: 'text' },
        { key: 'who', label: 'Who', type: 'text' }, { key: 'dueDate', label: 'By', type: 'date' },
      ],
    }),
    f('remarks', 'Remarks', 'textarea', { section: '3. Open points' }),
  ],
  filledBy: ['master', 'chief-officer', 'chief-engineer', 'second-engineer', 'vessel-safety-officer'],
  reviewChain: ['master'],
});
/** The answers of every checklist of a readiness form. */
const AREAS = ['papers', 'safety', 'engine', 'crew', 'environment', 'cargo'];

export const INSPECTION_FORMS: StarterForm[] = [
  readiness(PSC_CHECK, 'PRC', 'Check before port state control', 'IMO procedures for port state control', [
    ['papers', 'Certificates and papers', [
      'Ship certificates valid and originals or e-certificates at hand', 'Survey windows not passed, conditions of class not overdue',
      'Crew certificates and flag endorsements valid', 'Record books written up and signed', 'Deficiencies of the last inspection closed, with proof',
    ]],
    ['safety', 'Safety', [
      'Lifeboats, rescue boat and davits ready, engines started', 'Fire pumps, emergency fire pump and hoses tried', 'Fire doors, dampers and quick-closing valves work',
      'Emergency generator and lighting tried', 'Charts and publications up to date, bridge equipment works', 'Radio equipment and batteries tried',
      'Gangway, pilot ladder and openings on deck safe', 'Load line marks, hatches, vents and air pipes tight',
    ]],
    ['engine', 'Engine room', [
      'Clean, without oil leaks', 'Oily water separator and 15 ppm alarm work, no illegal pipe', 'Steering gear tried, emergency steering known', 'Defects reported to the company and, where needed, to flag and class',
    ]],
    ['crew', 'Crew', [
      'Crew can show a fire and an abandon ship drill', 'Hours of rest recorded and within the limits', 'Employment agreements and proof of wages on board', 'Galley, food stores, cabins and sick bay clean',
    ]],
    ['environment', 'Environment', ['Garbage sorted, placards up, plan known', 'Fuel change-over and bunker notes in order', 'Ballast water plan followed and system works']],
  ]),
  readiness(VETTING_CHECK, 'VRC', 'Check before a vetting inspection', 'Company vetting procedure', [
    ['papers', 'Papers sent before the inspection', [
      'Vessel particulars questionnaire up to date', 'Pre-inspection questionnaire answered and sent', 'Photographs and certificates uploaded', 'Observations of the last inspection closed, with proof',
    ]],
    ['safety', 'Safety and navigation', [
      'Passage plan complete and signed', 'Permits and risk assessments of open jobs on the spot', 'Life-saving and fire equipment ready and records complete', 'Mooring lines, tails and winches with their records',
    ]],
    ['cargo', 'Cargo and ballast', ['Cargo and ballast plan complete and signed', 'Gas meters calibrated, spare on board', 'Alarms and emergency stops tried', 'Manifold, save-alls and spill equipment in order']],
    ['engine', 'Engine room', ['Planned maintenance not overdue, or approved by the company', 'Critical equipment and its spares known and in order', 'Clean, without oil leaks']],
    ['crew', 'Crew', ['Every officer can explain the equipment and procedures of the position', 'Experience in rank and on this ship type within the charterer\'s limits', 'Hours of rest recorded and within the limits']],
  ]),
  {
    ...base, key: SHIP_INSPECTION, code: 'IOB', title: 'Inspection on board: PSC, vetting or flag', legalReference: 'ISM Code 9 and 12',
    fields: [
      req('regime', 'Inspection by', 'select', { section: '1. Inspection', options: REGIMES }),
      req('inspectedAt', 'Date and time (UTC)', 'datetime', { section: '1. Inspection' }),
      req('port', 'Port', 'text', { section: '1. Inspection' }),
      f('inspector', 'Inspector', 'text', { section: '1. Inspection' }),
      req('outcome', 'Outcome', 'select', { section: '2. Result', options: [CLEAN, FOUND, DETAINED] }),
      f('deficiencyList', 'Deficiencies or observations', 'table', {
        section: '2. Result',
        columns: [
          { key: 'code', label: 'Code', type: 'text' }, { key: 'finding', label: 'Finding', type: 'text' }, { key: 'action', label: 'Action required or taken', type: 'text' },
          { key: 'dueDate', label: 'Due', type: 'date' }, { key: 'correctedOn', label: 'Corrected on', type: 'date' },
        ],
      }),
      f('notified', 'Told at once', 'multiselect', { section: '3. Follow-up', options: ['Company / DPA', 'Flag state', 'Class', 'Agent', 'Charterers', 'P&I'] }),
      f('report', 'Report of the inspector', 'file', { section: '3. Follow-up', help: 'All pages that were handed over' }),
      f('remarks', 'Remarks of the Master', 'textarea', { section: '3. Follow-up' }),
    ],
    filledBy: ['master', 'chief-officer'],
    reviewChain: ['master', 'qhse-manager', 'dpa'],
  },
];

type Row = Record<string, any>;

export function checkInspectionForm(starterKey: string | null, v: Record<string, any>): void {
  if (starterKey === PSC_CHECK || starterKey === VETTING_CHECK) {
    const open: Row[] = v.open ?? [];
    if (open.some((r) => !r.point || !r.action || !r.who)) throw badRequest('Give every open point an action and a person');
    const no = AREAS.flatMap((a) => Object.values(v[a] ?? {})).filter((x) => x === 'no').length;
    if (no > open.length) throw badRequest(`${no} ${no === 1 ? 'check is' : 'checks are'} answered No: write each one under the open points, with who does what`);
  }
  if (starterKey === SHIP_INSPECTION) {
    const found: Row[] = v.deficiencyList ?? [];
    if (found.some((r) => !r.finding || !r.action)) throw badRequest('Give every deficiency a finding and an action');
    if (v.outcome === CLEAN && found.length) throw badRequest('The outcome says there were no deficiencies, but some are listed');
    if (v.outcome && v.outcome !== CLEAN && !found.length) throw badRequest('List the deficiencies or observations');
    if (v.outcome === DETAINED && !v.notified?.includes('Company / DPA')) throw badRequest('Tell the company at once when the ship is detained, and mark it here');
  }
}

export const isInspection = (starterKey: string | null) => starterKey === INSPECTION || starterKey === SHIP_INSPECTION;

/**
 * Throws 409 when this visit is recorded already: the same ship, inspecting body and day (UTC).
 * The office is also refused when the ship was first; the ship only for a repeat of its own.
 * "Other" can be two different bodies on one day, so it is not compared.
 */
export async function checkInspectionNotRepeated(tx: Tx, mine: { id: string; vesselId: string; starterKey: string; values: Record<string, any> }): Promise<void> {
  const { regime, inspectedAt } = mine.values;
  const day = (v: unknown) => { const t = Date.parse(String(v)); return Number.isNaN(t) ? null : new Date(t).toISOString().slice(0, 10); };
  if (!regime || regime === 'Other' || !day(inspectedAt)) return;
  const { rows } = await tx.query<{ reference: string; starter_key: string; at: string }>(
    `select r.reference, t.starter_key, r."values"->>'inspectedAt' as at from form_records r join form_templates t on t.id = r.template_id
      where r.vessel_id = $1 and t.starter_key = any($2) and r.id <> $3 and r.submitted_at is not null and r.status <> 'void'
        and r."values"->>'regime' = $4 order by r.submitted_at`,
    [mine.vesselId, mine.starterKey === INSPECTION ? [INSPECTION, SHIP_INSPECTION] : [SHIP_INSPECTION], mine.id, regime]);
  const same = rows.find((r) => day(r.at) === day(inspectedAt));
  if (!same) return;
  const byShip = mine.starterKey === INSPECTION && same.starter_key === SHIP_INSPECTION;
  throw conflict(`This inspection is already recorded as ${same.reference}${byShip ? ', sent by the ship' : ''}. Add what you know as a comment there.`);
}
