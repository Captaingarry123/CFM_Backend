/**
 * Rules of the ship's starter forms that the field types cannot express: answers
 * that contradict each other. Nothing here compares with the server's clock,
 * because forms filled offline carry the time of a ship's computer.
 *
 * Clients may change these forms, so each check runs only when its fields are there.
 */
import { badRequest } from '../../shared/errors.js';

const PERMITS = ['permit-hot-work', 'permit-enclosed-space', 'permit-general'];
/** Quantities, distances and hours in these reports are never below zero. Slip and temperatures can be. */
const NOON: Record<string, string[]> = {
  'noon-report': ['speed', 'distance', 'steamingHours', 'freshWater'],
  'engine-noon-report': ['rpm', 'power', 'mainEngineHours', 'auxEngineHours', 'cylinderOil', 'systemOil', 'freshWaterMade', 'freshWaterUsed'],
};
const HOURS = ['steamingHours', 'mainEngineHours'];
/** A noon-to-noon day is 25 hours when the ship's clock is set back. */
const LONGEST_DAY = 25;

export function checkShipForm(starterKey: string | null, values: Record<string, any>): void {
  const key = starterKey ?? '';
  if (PERMITS.includes(key) && Date.parse(values.validUntil) <= Date.parse(values.validFrom)) {
    throw badRequest('The permit must end after it starts');
  }
  for (const k of NOON[key] ?? []) if (values[k] < 0) throw badRequest('Quantities, distances and hours cannot be below zero');
  if (NOON[key] && HOURS.some((k) => values[k] > LONGEST_DAY)) throw badRequest(`Hours since the last noon cannot be more than ${LONGEST_DAY}`);
  if (key in NOON && Array.isArray(values.fuel) && values.fuel.some((row) => row.used < 0 || row.remaining < 0)) {
    throw badRequest('Fuel used and remaining cannot be below zero');
  }
  if (key === 'crew-appraisal' && values.periodTo < values.periodFrom) throw badRequest('The appraisal period must end after it starts');
  if (key === 'certificate-renewal' && values.expiresOn <= values.issuedOn) throw badRequest('The certificate must expire after it was issued');
  if (key === 'galley-hygiene' && Object.values(values.checks ?? {}).includes('no') && !values.action) {
    throw badRequest('Write what was not in order and what was done');
  }
  if (key === 'safety-equipment-inspection' && !values.action && values.items?.some?.((row: any) => row.condition && row.condition !== 'In order')) {
    throw badRequest('Write what was not in order and what was done');
  }
  if (key === 'garbage-record-entry' && values.garbage?.some?.((row: any) => !row.category || !(row.quantityM3 > 0))) {
    throw badRequest('Give every line of garbage a category and a quantity above zero');
  }
  if (key === 'risk-assessment-ship' && Array.isArray(values.hazards)) {
    const outside = (n: unknown) => !Number.isInteger(n) || (n as number) < 1 || (n as number) > 5;
    if (values.hazards.some((h) => outside(h.likelihood) || outside(h.severity))) {
      throw badRequest('Give every hazard a likelihood and a severity from 1 to 5');
    }
  }
}
