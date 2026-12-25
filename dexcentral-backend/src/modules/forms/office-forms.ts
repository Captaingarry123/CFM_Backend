/**
 * Rules of the office forms in the starter library that the field types
 * cannot express: which must name a vessel, and answers that contradict each other.
 * A false drill or inspection record is a finding in the next audit.
 *
 * Clients may change these forms, so each check runs only when its fields are there.
 */
import { badRequest } from '../../shared/errors.js';
import { BRIDGE_REVIEWED_ASHORE } from './bridge-forms.js';
import { LIVING_REVIEWED_ASHORE } from './living-forms.js';
import { MONTHLY } from './monthly-reports.js';
import { MACHINERY_REVIEWED_ASHORE } from './machinery-forms.js';
import { OPERATIONS_REVIEWED_ASHORE } from './ship-operations-forms.js';
import { VOYAGE_REPORTS } from './voyage-forms.js';

export const DRILL = 'drill-observed-office';
export const INSPECTION = 'inspection-record';
/** Who inspects: the same list on board and ashore, so that one visit is recognised as one. */
export const REGIMES = ['Paris MoU', 'Tokyo MoU', 'Other port state MoU', 'US Coast Guard', 'AMSA (Australia)', 'SIRE 2.0', 'CDI', 'RightShip', 'Flag state', 'Other'];
const NEEDS_VESSEL = ['incident-report', 'incident-report-office', DRILL, INSPECTION, 'technical-job-order', 'defect-report-office'];
/** Their review passes over a shore position that nobody holds. */
const PASSES_OVER_VACANT = [
  ...NEEDS_VESSEL, 'safety-circular', 'root-cause-analysis', 'noon-report', 'engine-noon-report', 'stores-requisition',
  'crew-appraisal', 'certificate-renewal', 'non-conformity-vessel', 'safety-meeting', ...VOYAGE_REPORTS, ...OPERATIONS_REVIEWED_ASHORE, ...BRIDGE_REVIEWED_ASHORE, ...MACHINERY_REVIEWED_ASHORE,
  ...LIVING_REVIEWED_ASHORE, ...MONTHLY,
  'ship-certificate', 'inspection-on-board',
];
/** When it happened. Only for forms filled in online: a ship's clock may be wrong. */
const HAPPENED_AT: Record<string, string> = { 'incident-report-office': 'occurredAt', [DRILL]: 'heldAt', [INSPECTION]: 'inspectedAt' };
const CLOCK_TOLERANCE = 5 * 60_000;

export const needsVessel = (starterKey: string | null) => NEEDS_VESSEL.includes(starterKey ?? '');
export const passesOverVacant = (starterKey: string | null) => PASSES_OVER_VACANT.includes(starterKey ?? '');

export const CLEAN = 'No deficiencies';
export const DETAINED = 'Detained';

export function checkOfficeForm(starterKey: string | null, values: Record<string, any>): void {
  const at = Date.parse(values[HAPPENED_AT[starterKey ?? ''] ?? '']);
  if (at > Date.now() + CLOCK_TOLERANCE) throw badRequest('The date and time cannot be in the future');
  if (starterKey === DRILL) {
    const { crewOnBoard: aboard, crewAttended: attended } = values;
    if (aboard < 0 || attended < 0) throw badRequest('The number of people cannot be negative');
    if (attended > aboard) throw badRequest('More people took part than there were on board');
  }
  if (starterKey === INSPECTION && typeof values.deficiencies === 'number') {
    const n = values.deficiencies;
    if (n < 0 || !Number.isInteger(n)) throw badRequest('The number of deficiencies must be a whole number');
    if (n > 0 && values.outcome === CLEAN) throw badRequest('The outcome says there were no deficiencies, but the number is not 0');
    if (n === 0 && values.outcome && values.outcome !== CLEAN) throw badRequest('Enter the number of deficiencies, or choose the outcome without deficiencies');
  }
}
