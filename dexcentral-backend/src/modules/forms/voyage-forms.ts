/**
 * The voyage and cargo forms of the ship: passage plan, checks before arrival and
 * departure, arrival and departure reports, statement of facts, cargo plan and cargo log.
 *
 * WHY the checks here refuse a plan but not a report: a plan can still be corrected
 * before anybody acts on it. A report says what happened, so only answers that cannot
 * be true are refused.
 *
 * Checklists are our own wording of what SOLAS and IMO Resolution A.893(21) ask for.
 * Clients may change these forms, so each check runs only when its fields are there.
 */
import { badRequest } from '../../shared/errors.js';
import type { FieldDef } from './fields.js';
import { f, req, type StarterForm } from './starter-helpers.js';

const VOYAGE_PLAN = 'voyage-plan';
const ARRIVAL_CHECKS = 'arrival-checks';
const DEPARTURE_CHECKS = 'departure-checks';
const ARRIVAL = 'arrival-report';
const DEPARTURE = 'departure-report';
const FACTS = 'statement-of-facts';
const CARGO_PLAN = 'cargo-plan';
const CARGO_LOG = 'cargo-log';

/** Officers of the watch follow these, so they read them once accepted (access.ts). */
export const WATCH_READS_ACCEPTED = [VOYAGE_PLAN, CARGO_PLAN];
/** The next watch needs these as soon as the last one sent them. */
export const WATCH_READS_SENT = [ARRIVAL_CHECKS, DEPARTURE_CHECKS, ARRIVAL, DEPARTURE, FACTS, CARGO_LOG];
/** Reviewed ashore: they do not wait on an office position that nobody holds. */
export const VOYAGE_REPORTS = [ARRIVAL, DEPARTURE, FACTS];

const base = { side: 'vessel', departmentCode: 'VSL' } as const;
const DECK = ['master', 'chief-officer', 'second-officer', 'third-officer'];
const PLANNERS = ['master', 'chief-officer', 'second-officer'];
const OPERATIONS = ['Loading', 'Discharging', 'Loading and discharging'];

const drafts = (section: string): FieldDef[] => [
  req('draftForward', 'Draft forward', 'number', { section, unit: 'm' }),
  req('draftAft', 'Draft aft', 'number', { section, unit: 'm' }),
];
const remaining = (section: string): FieldDef[] => [
  req('fuel', 'Fuel remaining on board', 'table', {
    section,
    columns: [
      { key: 'type', label: 'Type', type: 'select', options: ['HFO', 'VLSFO', 'ULSFO', 'MDO / MGO', 'LNG', 'Other'] },
      { key: 'remaining', label: 'Remaining (t)', type: 'number' },
    ],
  }),
  f('freshWater', 'Fresh water remaining', 'number', { section, unit: 't' }),
];
const portChecks = (key: string, code: string, title: string, legalReference: string, options: string[]): StarterForm => ({
  ...base, key, code, category: 'Voyage', title, basis: 'sms', legalReference,
  fields: [
    req('port', 'Port', 'text'),
    f('voyageNumber', 'Voyage number', 'text'),
    req('checkedAt', 'Checks completed', 'datetime'),
    req('checks', 'Checks', 'checklist', { options }),
    f('action', 'What was not in order, and what was done', 'textarea'),
  ],
  filledBy: DECK,
  reviewChain: ['master'],
});

export const VOYAGE_FORMS: StarterForm[] = [
  {
    ...base, key: VOYAGE_PLAN, category: 'Voyage', code: 'VYP', title: 'Voyage plan, berth to berth',
    basis: 'required', legalReference: 'SOLAS V/34; IMO Resolution A.893(21)',
    fields: [
      req('voyageNumber', 'Voyage number', 'text', { section: '1. Voyage' }),
      req('fromPort', 'From port and berth', 'text', { section: '1. Voyage' }),
      req('toPort', 'To port and berth', 'text', { section: '1. Voyage' }),
      req('departure', 'Planned departure (UTC)', 'datetime', { section: '1. Voyage' }),
      req('eta', 'Expected arrival (UTC)', 'datetime', { section: '1. Voyage' }),
      req('distance', 'Total distance', 'number', { section: '1. Voyage', unit: 'nm' }),
      ...drafts('1. Voyage'),
      req('minUkc', 'Smallest under-keel clearance allowed', 'number', { section: '2. Route', unit: 'm' }),
      f('route', 'Name of the route in the ECDIS', 'text', { section: '2. Route' }),
      req('legs', 'Legs', 'table', {
        section: '2. Route',
        help: 'From berth to berth, with the pilotage. The ECDIS or chart holds every waypoint: write here the main legs and each place with a limit.',
        columns: [
          { key: 'waypoint', label: 'From waypoint', type: 'text' }, { key: 'position', label: 'Position', type: 'text' },
          { key: 'course', label: 'Course (°)', type: 'number' }, { key: 'distance', label: 'Distance (nm)', type: 'number' },
          { key: 'speed', label: 'Speed (kn)', type: 'number' }, { key: 'ukc', label: 'Least under-keel clearance (m)', type: 'number' },
          { key: 'fixing', label: 'Position fixing and interval', type: 'text' }, { key: 'notes', label: 'Dangers, VTS, engine notice', type: 'text' },
        ],
      }),
      req('contingency', 'If something goes wrong: safe anchorages, ports of refuge, points of no return', 'textarea', { section: '3. Safety' }),
      f('environment', 'Protected areas, emission control areas and discharge limits on the way', 'textarea', { section: '3. Safety' }),
      req('appraisal', 'Checked for this voyage', 'checklist', {
        section: '3. Safety',
        options: [
          'Condition of the ship, its stability, equipment and draft suit the voyage',
          'Stowage and securing of the cargo suit the voyage',
          'Enough rested and qualified crew for the watches',
          'Certificates and documents valid for the whole voyage',
          'Charts and publications for the whole route on board and corrected to date',
          'Navigational warnings read',
          'Weather, currents and tides studied',
          'Routeing, reporting systems and vessel traffic services marked',
          'Pilotage and port information studied',
        ],
      }),
      f('remarks', 'Remarks', 'textarea', { section: '3. Safety' }),
    ],
    filledBy: PLANNERS,
    reviewChain: ['master'],
  },
  portChecks(ARRIVAL_CHECKS, 'PCA', 'Checks before arrival', 'SOLAS V; ISPS Code', [
    'Passage plan to the berth discussed with the bridge team',
    'Notices to the port, the agent and port security sent',
    'Engine room told the time of stand-by',
    'Main engine tested astern',
    'Steering gear tested and in hand steering',
    'Navigation and radio equipment tested',
    'Pilot card and pilot boarding arrangement ready',
    'Anchors cleared and ready',
    'Mooring lines and winches ready, crew told the mooring plan',
    'Overboard discharges closed as the port requires',
    'Security level agreed and gangway watch ready',
  ]),
  portChecks(DEPARTURE_CHECKS, 'PCD', 'Checks before departure', 'SOLAS V/26, V/34; SOLAS II-1; ISPS Code', [
    'Passage plan accepted by the Master and discussed with the bridge team',
    'Steering gear tested within 12 hours before departure',
    'Main engine, telegraph and thrusters tested',
    'Navigation and radio equipment, lights and sound signals tested',
    'Drafts read, stability and strength in limits for the voyage',
    'Cargo and loose equipment secured',
    'Hatches, doors and other openings closed',
    'All crew on board and visitors ashore',
    'Search for stowaways and unknown objects done',
    'Port clearance and cargo papers on board',
    'Pilot boarding arrangement ready',
    'Muster list and emergency instructions up to date',
  ]),
  {
    ...base, key: ARRIVAL, category: 'Voyage', code: 'ARR', title: 'Arrival report', basis: 'sms',
    fields: [
      req('port', 'Port', 'text', { section: '1. Voyage' }),
      f('berth', 'Berth or anchorage', 'text', { section: '1. Voyage' }),
      f('voyageNumber', 'Voyage number', 'text', { section: '1. Voyage' }),
      req('endOfPassage', 'End of sea passage (UTC)', 'datetime', { section: '2. Times' }),
      f('anchored', 'Anchored (UTC)', 'datetime', { section: '2. Times' }),
      f('pilotOn', 'Pilot on board (UTC)', 'datetime', { section: '2. Times' }),
      f('firstLine', 'First line ashore (UTC)', 'datetime', { section: '2. Times' }),
      f('allFast', 'All fast (UTC)', 'datetime', { section: '2. Times' }),
      f('noticeOfReadiness', 'Notice of readiness given (UTC)', 'datetime', { section: '2. Times' }),
      ...drafts('3. Ship'),
      f('distance', 'Distance sailed on this passage', 'number', { section: '3. Ship', unit: 'nm' }),
      f('steamingHours', 'Time at sea on this passage', 'number', { section: '3. Ship', unit: 'h' }),
      ...remaining('4. Fuel and water'),
      f('remarks', 'Remarks', 'textarea', { section: '4. Fuel and water' }),
    ],
    filledBy: PLANNERS,
    reviewChain: ['master', 'ops-manager'],
  },
  {
    ...base, key: DEPARTURE, category: 'Voyage', code: 'DEP', title: 'Departure report', basis: 'sms',
    fields: [
      req('port', 'Port', 'text', { section: '1. Voyage' }),
      f('voyageNumber', 'Voyage number', 'text', { section: '1. Voyage' }),
      req('nextPort', 'Next port', 'text', { section: '1. Voyage' }),
      req('eta', 'Expected arrival there (UTC)', 'datetime', { section: '1. Voyage' }),
      f('distanceToGo', 'Distance to the next port', 'number', { section: '1. Voyage', unit: 'nm' }),
      f('pilotOn', 'Pilot on board (UTC)', 'datetime', { section: '2. Times' }),
      req('lastLine', 'Last line or anchor away (UTC)', 'datetime', { section: '2. Times' }),
      f('pilotOff', 'Pilot off (UTC)', 'datetime', { section: '2. Times' }),
      f('startOfPassage', 'Start of sea passage (UTC)', 'datetime', { section: '2. Times' }),
      ...drafts('3. Ship and cargo'),
      f('cargo', 'Cargo on board', 'text', { section: '3. Ship and cargo' }),
      f('cargoQuantity', 'Cargo quantity', 'number', { section: '3. Ship and cargo', unit: 't' }),
      ...remaining('4. Fuel and water'),
      f('remarks', 'Remarks', 'textarea', { section: '4. Fuel and water' }),
    ],
    filledBy: PLANNERS,
    reviewChain: ['master', 'ops-manager'],
  },
  {
    ...base, key: FACTS, category: 'Cargo', code: 'SOF', title: 'Statement of facts', basis: 'sms',
    fields: [
      req('port', 'Port', 'text', { section: '1. Call' }),
      req('berth', 'Berth or anchorage', 'text', { section: '1. Call' }),
      f('voyageNumber', 'Voyage number', 'text', { section: '1. Call' }),
      req('operation', 'Operation', 'select', { section: '1. Call', options: [...OPERATIONS, 'Other'] }),
      req('events', 'Events, in order', 'table', {
        section: '2. Events',
        help: 'Ship time. For example: notice of readiness given and accepted, cargo started, rain stop, cargo completed, papers on board.',
        columns: [
          { key: 'date', label: 'Date', type: 'date' }, { key: 'time', label: 'Time', type: 'time' },
          { key: 'event', label: 'Event', type: 'text' }, { key: 'remarks', label: 'Remarks', type: 'text' },
        ],
      }),
      req('signedByAgent', 'The paper statement is signed by the agent or terminal', 'yesno', { section: '3. Signatures' }),
      f('protests', 'Remarks or protests made when signing', 'textarea', { section: '3. Signatures' }),
      f('signedCopy', 'Signed statement and letters of protest', 'file', { section: '3. Signatures' }),
    ],
    filledBy: PLANNERS,
    reviewChain: ['master', 'ops-manager'],
  },
  {
    ...base, key: CARGO_PLAN, category: 'Cargo', code: 'CGP', title: 'Cargo plan', basis: 'sms',
    legalReference: 'SOLAS VI/7 and the BLU Code for solid bulk cargo',
    fields: [
      req('port', 'Port', 'text', { section: '1. Operation' }),
      req('berth', 'Berth and terminal', 'text', { section: '1. Operation' }),
      f('voyageNumber', 'Voyage number', 'text', { section: '1. Operation' }),
      req('operation', 'Operation', 'select', { section: '1. Operation', options: OPERATIONS }),
      req('stowage', 'Cargo in each hold or tank when finished', 'table', {
        section: '2. Cargo',
        columns: [
          { key: 'space', label: 'Hold or tank', type: 'text' }, { key: 'cargo', label: 'Cargo', type: 'text' },
          { key: 'quantity', label: 'Quantity (t)', type: 'number' }, { key: 'notes', label: 'Dangerous goods class, segregation, care', type: 'text' },
        ],
      }),
      req('steps', 'Steps, in order', 'table', {
        section: '3. Sequence',
        help: 'Bending moment and shear force as a percentage of what is allowed in port, from the loading instrument.',
        columns: [
          { key: 'space', label: 'Hold or tank', type: 'text' }, { key: 'quantity', label: 'Moved in this step (t)', type: 'number' },
          { key: 'ballast', label: 'Ballast', type: 'text' }, { key: 'draftForward', label: 'Draft forward (m)', type: 'number' },
          { key: 'draftAft', label: 'Draft aft (m)', type: 'number' }, { key: 'bending', label: 'Bending moment (%)', type: 'number' },
          { key: 'shear', label: 'Shear force (%)', type: 'number' },
        ],
      }),
      req('gm', 'Smallest GM during the operation, corrected for free surface', 'number', { section: '4. Limits', unit: 'm' }),
      req('gmRequired', 'Smallest GM allowed', 'number', { section: '4. Limits', unit: 'm' }),
      f('maxDraft', 'Deepest draft allowed at the berth', 'number', { section: '4. Limits', unit: 'm' }),
      f('maxRate', 'Highest rate agreed', 'number', { section: '4. Limits', unit: 't/h' }),
      req('stopSignal', 'How cargo work is stopped in an emergency', 'text', { section: '5. Agreement' }),
      req('terminalPerson', 'Name of the terminal representative', 'text', { section: '5. Agreement' }),
      req('agreed', 'The terminal representative signed this plan', 'yesno', { section: '5. Agreement' }),
      f('signedPlan', 'Signed plan and stability printout', 'file', { section: '5. Agreement' }),
      f('remarks', 'Remarks', 'textarea', { section: '5. Agreement' }),
    ],
    filledBy: ['master', 'chief-officer'],
    reviewChain: ['master'],
  },
  {
    ...base, key: CARGO_LOG, category: 'Cargo', code: 'CGL', title: 'Cargo watch log', basis: 'sms',
    fields: [
      req('port', 'Port and berth', 'text', { section: '1. Watch' }),
      req('operation', 'Operation', 'select', { section: '1. Watch', options: OPERATIONS }),
      req('from', 'Watch from', 'datetime', { section: '1. Watch' }),
      req('to', 'Watch to', 'datetime', { section: '1. Watch' }),
      req('quantities', 'Cargo moved', 'table', {
        section: '2. Cargo',
        columns: [
          { key: 'space', label: 'Hold or tank', type: 'text' }, { key: 'cargo', label: 'Cargo', type: 'text' },
          { key: 'moved', label: 'In this watch (t)', type: 'number' }, { key: 'total', label: 'Total so far (t)', type: 'number' },
        ],
      }),
      f('stops', 'Stops', 'table', {
        section: '2. Cargo',
        columns: [
          { key: 'from', label: 'From', type: 'time' }, { key: 'to', label: 'To', type: 'time' }, { key: 'reason', label: 'Reason', type: 'text' },
        ],
      }),
      ...drafts('3. Ship'),
      f('ballast', 'Ballast moved', 'textarea', { section: '3. Ship' }),
      f('weather', 'Weather', 'text', { section: '3. Ship' }),
      req('checks', 'Checked during the watch', 'checklist', {
        section: '3. Ship',
        options: ['Cargo work follows the accepted plan', 'Moorings tended', 'Gangway safe and watched', 'No leak or pollution around the ship', 'No damage to the ship or cargo seen'],
      }),
      f('remarks', 'Remarks, damage and orders for the next watch', 'textarea', { section: '3. Ship' }),
      f('photos', 'Photos of damage or papers', 'file', { section: '3. Ship' }),
    ],
    filledBy: DECK,
    reviewChain: ['chief-officer'],
  },
];

type Values = Record<string, any>;
const rows = (v: unknown): Values[] => (Array.isArray(v) ? v : []);
const notInOrder = (checks: unknown) => Object.entries(checks ?? {}).filter(([, answer]) => answer === 'no').map(([item]) => item);
const isNumber = (v: unknown): v is number => typeof v === 'number';

/** Each time must not be before the one it follows. Times left empty are passed over. */
function inOrder(values: Values, pairs: [before: string, after: string, message: string][]): void {
  for (const [before, after, message] of pairs) {
    if (Date.parse(values[after]) < Date.parse(values[before])) throw badRequest(message);
  }
}
function notBelowZero(values: Values, keys: string[]): void {
  if (keys.some((k) => values[k] < 0) || rows(values.fuel).some((r) => r.remaining < 0)) {
    throw badRequest('Drafts, distances, hours and quantities cannot be below zero');
  }
}

function checkVoyagePlan(v: Values): void {
  if (Date.parse(v.eta) <= Date.parse(v.departure)) throw badRequest('The ship must arrive after it departs');
  notBelowZero(v, ['distance', 'draftForward', 'draftAft', 'minUkc']);
  rows(v.legs).forEach((leg, i) => {
    if (!leg.waypoint || !leg.position || !(leg.speed > 0) || !isNumber(leg.ukc) || !leg.fixing) {
      throw badRequest(`Leg ${i + 1}: give a waypoint, a position, a speed, the least under-keel clearance and how the position is fixed`);
    }
    if (leg.ukc < v.minUkc) throw badRequest(`Leg ${i + 1}, ${leg.waypoint}: the under-keel clearance of ${leg.ukc} m is less than the ${v.minUkc} m allowed`);
  });
  const open = notInOrder(v.appraisal);
  if (open.length) throw badRequest(`Settle this before the plan is sent: ${open.join('; ')}`);
}

function checkCargoPlan(v: Values): void {
  if (v.agreed === false) throw badRequest('Cargo work cannot start before the terminal representative has signed the plan');
  if (v.gm < v.gmRequired) throw badRequest(`The GM of ${v.gm} m is less than the ${v.gmRequired} m allowed`);
  if (rows(v.stowage).some((r) => !r.space || !r.cargo || !(r.quantity >= 0))) throw badRequest('Give every hold or tank a cargo and a quantity');
  rows(v.steps).forEach((s, i) => {
    const step = `Step ${i + 1}`;
    if (!s.space || ![s.quantity, s.draftForward, s.draftAft, s.bending, s.shear].every(isNumber)) {
      throw badRequest(`${step}: give the hold or tank, the quantity, both drafts, the bending moment and the shear force`);
    }
    if (Math.abs(s.bending) > 100 || Math.abs(s.shear) > 100) throw badRequest(`${step}: the bending moment or shear force is over the limit`);
    if (Math.max(s.draftForward, s.draftAft) > v.maxDraft) throw badRequest(`${step}: the draft is deeper than the ${v.maxDraft} m allowed at the berth`);
  });
}

function checkCargoLog(v: Values): void {
  if (Date.parse(v.to) <= Date.parse(v.from)) throw badRequest('The watch must end after it starts');
  notBelowZero(v, ['draftForward', 'draftAft']);
  for (const r of rows(v.quantities)) {
    if (!r.space || !(r.moved >= 0) || !(r.total >= 0)) throw badRequest('Give every hold or tank the quantity of this watch and the total so far');
    if (r.moved > r.total) throw badRequest(`${r.space}: the total so far is less than the quantity of this watch`);
  }
  if (notInOrder(v.checks).length && !v.remarks) throw badRequest('Write in the remarks what was not in order and what was done');
}

function checkFacts(v: Values): void {
  let last = '';
  for (const r of rows(v.events)) {
    if (!r.date || !r.time || !r.event) throw badRequest('Give every event a date, a time and a description');
    const at = `${r.date} ${r.time}`;
    if (at < last) throw badRequest(`Put the events in order: "${r.event}" is earlier than the event above it`);
    last = at;
  }
}

export function checkVoyageForm(starterKey: string | null, values: Values): void {
  switch (starterKey) {
    case VOYAGE_PLAN: return checkVoyagePlan(values);
    case CARGO_PLAN: return checkCargoPlan(values);
    case CARGO_LOG: return checkCargoLog(values);
    case FACTS: return checkFacts(values);
    case ARRIVAL_CHECKS: case DEPARTURE_CHECKS:
      if (notInOrder(values.checks).length && !values.action) throw badRequest('Write what was not in order and what was done');
      return;
    case ARRIVAL:
      notBelowZero(values, ['draftForward', 'draftAft', 'distance', 'steamingHours', 'freshWater']);
      return inOrder(values, [
        ['pilotOn', 'firstLine', 'The first line cannot be ashore before the pilot is on board'],
        ['firstLine', 'allFast', 'The ship cannot be all fast before the first line is ashore'],
      ]);
    case DEPARTURE:
      notBelowZero(values, ['draftForward', 'draftAft', 'distanceToGo', 'cargoQuantity', 'freshWater']);
      return inOrder(values, [
        ['pilotOn', 'pilotOff', 'The pilot cannot leave before coming on board'],
        ['lastLine', 'startOfPassage', 'The sea passage cannot start before the last line is away'],
        ['lastLine', 'eta', 'The ship must arrive after it departs'],
      ]);
  }
}
