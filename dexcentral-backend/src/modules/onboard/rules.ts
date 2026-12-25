/**
 * Safety and stock rules of the work on board, without a database so that each can be
 * read and tested on its own. The screens apply the same ones (CFM_Frontend
 * src/components/onboard/rules.js); here they decide.
 */

const HOUR = 36e5;
const DAY = 24 * HOUR;

export const today = (now = Date.now()) => new Date(now).toISOString().slice(0, 10);
export const isPast = (day: string) => day < today();
/** The ship can be a day ahead of the server's date. */
export const isInFuture = (day: string) => day > today(Date.now() + DAY);
/** For dates that must not lie behind us: the ship can also be a day behind. */
export const isBehind = (day: string) => day < today(Date.now() - DAY);

/* ---------- permits to work ---------- */

export const HOT_WORK = 'Hot work';
export const ENCLOSED_SPACE = 'Enclosed space entry';
export const PERMIT_TYPES = [HOT_WORK, ENCLOSED_SPACE, 'Work at height / overside', 'Work on pressure systems / isolation (LOTO)'] as const;
export const STEP = { request: 0, check: 1, sign: 2, work: 3, close: 4 } as const;
export const LONGEST_PERMIT_HOURS = 12;

/** How many points the checklist of a step has. All of them must be ticked. */
export const CHECKS = {
  request: 3, issue: (type: string) => (type === HOT_WORK || type === ENCLOSED_SPACE ? 4 : 3), sign: 2, handBack: 3, close: 3, cylinder: 3, radio: 1,
};

export function permitTimeProblem({ validFrom, validTo }: { validFrom: string; validTo: string }): string {
  const hours = (Date.parse(validTo) - Date.parse(validFrom)) / HOUR;
  if (hours <= 0) return 'The end must be after the start';
  if (hours > LONGEST_PERMIT_HOURS) return `A permit is valid for ${LONGEST_PERMIT_HOURS} hours at most. Request a new one for the next shift`;
  return Date.parse(validTo) < Date.now() ? 'The end of the permit has already passed' : '';
}

export interface GasTest { oxygen: number; flammable: number; h2s: number; co: number; co2?: number }

/** Entry into an enclosed space follows IMO MSC.581(110), section 7.4, which is stricter. Ganesh chose it on 24 December 2026. */
export function gasProblem(permitType: string, gas: GasTest): string {
  const entry = permitType === ENCLOSED_SPACE;
  const [min, max] = entry ? [20.9, 23.5] : [19.5, 23.5];
  if (!(gas.oxygen >= min && gas.oxygen <= max)) return `Oxygen ${gas.oxygen}% is outside ${min}–${max}%. Do not issue. Ventilate and test again`;
  if (!(gas.flammable < 1)) return `Flammable gas ${gas.flammable}% LEL. It must be below 1%. Do not issue`;
  if (!(gas.h2s < 5)) return 'H2S is at or above 5 ppm. Do not issue';
  if (!(gas.co < 25)) return 'CO is at or above 25 ppm. Do not issue';
  if (entry && !(Number(gas.co2) < 0.5)) return 'CO2 must be measured and below 0.5%. Do not issue';
  return '';
}

/* ---------- gas detectors ---------- */

export const CALIBRATION_DAYS = 30;
const TEST_GAS: [keyof GasTest, number, number][] = [['oxygen', 20.9, 0.5], ['flammable', 50, 5], ['h2s', 25, 3], ['co', 100, 10]];
/** Each sensor must read its test gas within the tolerance. */
export const passesTestGas = (reading: GasTest) =>
  TEST_GAS.every(([name, expected, tolerance]) => Math.abs(Number(reading[name]) - expected) <= tolerance + 1e-9);

/** One that failed must not test a space, however recently it was calibrated before. */
export function detectorProblem(d: { code: string; lastDone: string | null; lastResult: string | null }): string {
  if (d.lastResult === 'Fail') return `${d.code} failed its last calibration. Use another detector`;
  const isDue = !d.lastDone || d.lastDone < today(Date.now() - CALIBRATION_DAYS * DAY);
  return isDue ? `${d.code} is not calibrated. Use another detector or calibrate it first` : '';
}

/* ---------- medicines ---------- */

export interface Batch { batch: string; quantity: number; expiresOn: string }

/** Which batches to take from, first expiring first. Expired stock is never given. Null when there is not enough. */
export function takeFromStock(batches: Batch[], quantity: number): { batch: string; taken: number }[] | null {
  let left = quantity;
  const taken: { batch: string; taken: number }[] = [];
  const usable = batches.filter((b) => b.quantity > 0 && !isPast(b.expiresOn)).sort((a, b) => a.expiresOn.localeCompare(b.expiresOn));
  for (const b of usable) {
    if (left <= 0) break;
    const amount = Math.min(b.quantity, left);
    taken.push({ batch: b.batch, taken: amount });
    left = round(left - amount);
  }
  return left > 0 ? null : taken;
}

/** Stock is kept with two decimals. */
export const round = (n: number) => Math.round(n * 100) / 100;

export const FIT = 'Fit for duty';
export const FITNESS = [FIT, 'Light duty', 'Unfit for duty'] as const;

/* ---------- welding and hygiene ---------- */

export const isOvenInRange = (celsius: number) => celsius >= 120 && celsius <= 150;
export const isChlorineInRange = (mgPerLitre: number) => mgPerLitre >= 0.2 && mgPerLitre <= 0.5;
