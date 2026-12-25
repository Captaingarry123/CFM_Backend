/**
 * Equipment of the bridge, radio station and sick bay, compass errors, charts and publications,
 * and the weather.
 *
 * WHY the equipment list is one form for each group: every check starts from the last one, so the
 * whole list is looked at and the newest check says what works now. A defect that needs a repair is
 * still sent as a defect report; this list does not order spare parts.
 *
 * Forecasts are not here: DexCentral has no source for them, and a made-up forecast is a danger.
 *
 * Clients may change these forms, so each check runs only when its fields are there.
 */
import { badRequest } from '../../shared/errors.js';
import { f, req, type StarterForm } from './starter-helpers.js';

const COMPASS = 'compass-error';
const CHARTS = 'chart-status';
const PUBLICATIONS = 'publications-list';
/** Everyone on board may read it: the Bosun plans work aloft and over the side by it. */
export const WEATHER = 'weather-observation';
const HEAVY_WEATHER = 'heavy-weather';
export const BRIDGE_REVIEWED_ASHORE = [HEAVY_WEATHER];

const base = { side: 'vessel', departmentCode: 'VSL', category: 'Bridge' } as const;
const DECK = ['chief-officer', 'second-officer', 'third-officer'];
const IN_ORDER = 'In order';
const CURRENT = 'Up to date';

const EQUIPMENT = [
  { key: 'equipment-navigation', code: 'EQN', title: 'Equipment check, navigation', legalReference: 'SOLAS V/16 and V/19', help: 'ECDIS, radars, positioning receivers, compasses, echo sounder, speed log, AIS, VDR', filledBy: [...DECK, 'eto'] },
  { key: 'equipment-bridge', code: 'EQB', title: 'Equipment check, bridge and signals', legalReference: 'SOLAS V/16, V/19 and V/26; COLREG', help: 'Steering, autopilot, bridge alarm, lights, whistle, searchlight, flags, distress signals', filledBy: DECK },
  { key: 'equipment-radio', code: 'EQR', title: 'Equipment check, radio', legalReference: 'SOLAS IV/15 and IV/17', help: 'VHF, MF/HF, satellite, NAVTEX, EPIRB, SART, portable radios, batteries. The radio log on board stays the official record.', filledBy: [...DECK, 'eto'] },
  { key: 'equipment-medical', code: 'EQM', title: 'Equipment check, medical', legalReference: 'MLC 2006, Standard A4.1', help: 'Defibrillator, oxygen, stretchers, resuscitator, instruments', filledBy: [...DECK, 'ships-medic'] },
];
/** Whoever fills these in reads the ones before, also those of the person they relieved. */
export const BRIDGE_SHARED = [...EQUIPMENT.map((e) => e.key), COMPASS, CHARTS, PUBLICATIONS, HEAVY_WEATHER];

const POINTS = ['N', 'NNE', 'NE', 'ENE', 'E', 'ESE', 'SE', 'SSE', 'S', 'SSW', 'SW', 'WSW', 'W', 'WNW', 'NW', 'NNW', 'Calm or variable'];

export const BRIDGE_FORMS: StarterForm[] = [
  ...EQUIPMENT.map(({ help, ...e }): StarterForm => ({
    ...base, ...e, basis: 'sms',
    fields: [
      // The same key as on the lists the ship posts, because the newest check is the one that counts.
      req('validFrom', 'Checked on', 'date'),
      req('items', 'Equipment', 'table', {
        help,
        columns: [
          { key: 'equipment', label: 'Equipment', type: 'text' }, { key: 'place', label: 'Place', type: 'text' },
          { key: 'state', label: 'State', type: 'select', options: [IN_ORDER, 'Works with a defect', 'Out of order'] },
          { key: 'validUntil', label: 'Battery, service or expiry date', type: 'date' }, { key: 'finding', label: 'Finding and action', type: 'text' },
        ],
      }),
      f('remarks', 'Remarks', 'textarea'),
    ],
    reviewChain: ['master'],
  })),
  {
    ...base, key: COMPASS, code: 'CER', title: 'Compass error', basis: 'sms', legalReference: 'STCW Code A-VIII/2',
    fields: [
      req('observedAt', 'Date and time (UTC)', 'datetime'),
      req('position', 'Position', 'text'),
      req('method', 'Method', 'select', { options: ['Sun or star azimuth', 'Amplitude at sunrise or sunset', 'Transit or leading line', 'Alongside a berth', 'Compared with another compass'] }),
      f('heading', 'Ship\'s heading by gyro', 'number', { unit: '°' }),
      req('trueBearing', 'True bearing', 'number', { unit: '°' }),
      req('gyroBearing', 'Gyro bearing', 'number', { unit: '°' }),
      req('gyroError', 'Gyro error', 'number', { unit: '°', help: 'True minus gyro. East or low is plus, west or high is minus.' }),
      f('compassBearing', 'Bearing by magnetic compass', 'number', { unit: '°' }),
      f('variation', 'Variation', 'number', { unit: '°', help: 'East is plus, west is minus' }),
      f('deviation', 'Deviation', 'number', { unit: '°', help: 'True minus magnetic compass minus variation' }),
      f('remarks', 'Remarks', 'textarea'),
    ],
    filledBy: ['master', ...DECK],
    reviewChain: [],
  },
  {
    ...base, key: CHARTS, code: 'CHS', title: 'Chart corrections', basis: 'required', legalReference: 'SOLAS V/27',
    fields: [
      req('validFrom', 'Corrected on', 'date', { section: '1. Corrections' }),
      req('noticeWeek', 'Notices to Mariners applied up to week', 'text', { section: '1. Corrections', help: 'Year and week, such as 2026/51' }),
      req('everyEcdis', 'Update installed on every ECDIS', 'yesno', { section: '1. Corrections', help: 'Answer Yes when the ship has no ECDIS' }),
      f('permitUntil', 'Chart permits valid until', 'date', { section: '1. Corrections' }),
      req('voyageCovered', 'All charts for the voyage are on board and corrected', 'yesno', { section: '1. Corrections' }),
      f('explanation', 'If not: what is missing, and what is done', 'textarea', { section: '1. Corrections' }),
      f('charts', 'Paper charts, or electronic charts still to be updated', 'table', {
        section: '2. Charts',
        columns: [
          { key: 'number', label: 'Chart', type: 'text' }, { key: 'title', label: 'Title', type: 'text' },
          { key: 'correctedTo', label: 'Last notice applied', type: 'text' }, { key: 'state', label: 'State', type: 'select', options: [CURRENT, 'Correction due', 'New edition needed', 'Missing'] },
        ],
      }),
      f('remarks', 'Temporary notices and navigational warnings for the voyage', 'textarea', { section: '2. Charts' }),
    ],
    filledBy: DECK,
    reviewChain: ['master'],
  },
  {
    ...base, key: PUBLICATIONS, code: 'PUB', title: 'Nautical publications on board', basis: 'required', legalReference: 'SOLAS V/19.2.1.5 and V/27',
    fields: [
      req('validFrom', 'Checked on', 'date'),
      req('items', 'Publications', 'table', {
        help: 'Sailing directions, lists of lights and radio signals, tide tables, almanac, IAMSAR, signals and others',
        columns: [
          { key: 'title', label: 'Publication', type: 'text' }, { key: 'form', label: 'Paper or digital', type: 'select', options: ['Paper', 'Digital'] },
          { key: 'edition', label: 'Edition', type: 'text' }, { key: 'correctedTo', label: 'Corrected up to', type: 'text' },
          { key: 'state', label: 'State', type: 'select', options: [CURRENT, 'Correction due', 'New edition needed', 'Missing'] },
        ],
      }),
      f('remarks', 'What is ordered', 'textarea'),
    ],
    filledBy: DECK,
    reviewChain: ['master'],
  },
  {
    ...base, key: WEATHER, code: 'WXO', title: 'Weather observation', basis: 'sms',
    fields: [
      req('observedAt', 'Date and time (UTC)', 'datetime', { section: '1. Observed' }),
      req('position', 'Position or port', 'text', { section: '1. Observed' }),
      req('windFrom', 'Wind from', 'select', { section: '1. Observed', options: POINTS }),
      req('windSpeed', 'True wind speed', 'number', { section: '1. Observed', unit: 'kn' }),
      req('waves', 'Height of the sea', 'number', { section: '1. Observed', unit: 'm' }),
      f('swellFrom', 'Swell from', 'select', { section: '1. Observed', options: POINTS }),
      f('swell', 'Height of the swell', 'number', { section: '1. Observed', unit: 'm' }),
      req('pressure', 'Air pressure', 'number', { section: '1. Observed', unit: 'hPa' }),
      req('visibility', 'Visibility', 'number', { section: '1. Observed', unit: 'nm' }),
      f('airTemperature', 'Air temperature', 'number', { section: '1. Observed', unit: '°C' }),
      f('seaTemperature', 'Sea temperature', 'number', { section: '1. Observed', unit: '°C' }),
      f('warnings', 'Warnings received, and weather expected', 'textarea', { section: '2. Expected', help: 'Write the source: NAVTEX, SafetyNET, routing service' }),
      f('deckWork', 'Limits for work on deck, aloft or over the side', 'textarea', { section: '2. Expected' }),
    ],
    filledBy: ['master', ...DECK],
    reviewChain: [],
  },
  {
    ...base, key: HEAVY_WEATHER, code: 'HVW', title: 'Heavy weather report', basis: 'sms', legalReference: 'SOLAS V/31 and V/32',
    fields: [
      req('startedAt', 'Started (UTC)', 'datetime', { section: '1. Weather' }),
      req('endedAt', 'Ended (UTC)', 'datetime', { section: '1. Weather' }),
      req('position', 'Position at the worst moment', 'text', { section: '1. Weather' }),
      req('windFrom', 'Wind from', 'select', { section: '1. Weather', options: POINTS }),
      req('windSpeed', 'Strongest wind', 'number', { section: '1. Weather', unit: 'kn' }),
      req('waves', 'Highest sea and swell', 'number', { section: '1. Weather', unit: 'm' }),
      f('roll', 'Largest roll', 'number', { section: '1. Weather', unit: '°' }),
      req('warned', 'A storm warning was received before', 'yesno', { section: '2. Action' }),
      f('dangerMessage', 'Danger message sent to ships and shore', 'yesno', { section: '2. Action', help: 'SOLAS asks for it from force 10 (48 kn) when no storm warning was received' }),
      req('actions', 'Course, speed and other action taken', 'textarea', { section: '2. Action' }),
      req('damage', 'Damage or injury found', 'yesno', { section: '3. After the weather' }),
      req('inspection', 'What was inspected, and what was found', 'textarea', { section: '3. After the weather', help: 'Hull, hatches, lashings, tanks and holds sounded, deck equipment' }),
      f('photos', 'Photos and log extract', 'file', { section: '3. After the weather' }),
    ],
    filledBy: ['master', ...DECK],
    reviewChain: ['master', 'marine-superintendent'],
  },
];

type Row = Record<string, any>;
const rows = (v: unknown): Row[] => (Array.isArray(v) ? v : []);
const ISO_WEEK = /^\d{4}\/(0[1-9]|[1-4]\d|5[0-3])$/;
/** Beaufort 10 begins here. */
const STORM = 48;
const ROUNDING = 0.1;

/** The smallest turn from one bearing to another, -180 to 180. */
const turn = (degrees: number) => ((((degrees + 180) % 360) + 360) % 360) - 180;
function checkAngle(typed: unknown, expected: number, name: string) {
  if (typeof typed === 'number' && Math.abs(turn(typed - expected)) > ROUNDING + 1e-9) {
    throw badRequest(`${name} is ${turn(expected).toFixed(1)}° by the bearings above, not ${typed}°`);
  }
}

export function checkBridgeForm(starterKey: string | null, v: Record<string, any>): void {
  if (EQUIPMENT.some((e) => e.key === starterKey)) {
    rows(v.items).forEach((r, i) => {
      if (!r.equipment || !r.state) throw badRequest(`Line ${i + 1}: give the equipment and its state`);
      if (r.state !== IN_ORDER && !r.finding) throw badRequest(`${r.equipment}: write the finding and what is done`);
    });
    return;
  }
  switch (starterKey) {
    case COMPASS:
      for (const k of ['heading', 'trueBearing', 'gyroBearing', 'compassBearing']) if (v[k] < 0 || v[k] > 360) throw badRequest('Bearings are from 0 to 360 degrees');
      checkAngle(v.gyroError, v.trueBearing - v.gyroBearing, 'The gyro error');
      if (typeof v.compassBearing === 'number' && typeof v.variation === 'number') checkAngle(v.deviation, v.trueBearing - v.compassBearing - v.variation, 'The deviation');
      return;
    case CHARTS:
      if (v.noticeWeek && !ISO_WEEK.test(v.noticeWeek)) throw badRequest('Write the week as year and week, such as 2026/51');
      if ((v.everyEcdis === false || v.voyageCovered === false || v.permitUntil < v.validFrom) && !v.explanation) {
        throw badRequest('Write what is missing or expired, and what is done');
      }
      if (rows(v.charts).some((r) => !r.number || !r.state)) throw badRequest('Give every chart a number and a state');
      return;
    case PUBLICATIONS:
      if (rows(v.items).some((r) => !r.title || !r.state)) throw badRequest('Give every publication a name and a state');
      return;
    case WEATHER:
      if (v.windSpeed < 0 || v.waves < 0 || v.swell < 0 || v.visibility < 0) throw badRequest('Wind, sea, swell and visibility cannot be below zero');
      // The lowest and highest ever measured at sea level are inside these.
      if (v.pressure < 850 || v.pressure > 1090) throw badRequest('Give the air pressure in hPa, such as 1013');
      return;
    case HEAVY_WEATHER:
      if (Date.parse(v.endedAt) <= Date.parse(v.startedAt)) throw badRequest('The heavy weather must end after it starts');
      if (v.windSpeed < 0 || v.waves < 0) throw badRequest('Wind and sea cannot be below zero');
      if (v.windSpeed >= STORM && v.warned === false && typeof v.dangerMessage !== 'boolean') {
        throw badRequest('Force 10 or more without a storm warning: answer if a danger message was sent');
      }
  }
}
