/**
 * What the engineers and the ETO measure and test, and the daily report of an officer.
 *
 * WHY the limits are typed with the readings: they come from the maker's manual of this engine on
 * this ship. DexCentral does not know them, and a limit that is only nearly right is a danger.
 * A new list starts from the last one with its limits, and only the values are asked again.
 *
 * WHY readings of a watch have no review: they would fill the Live Inbox of the Second Engineer
 * several times a day. A value outside its limits needs a remark, and goes in the daily report or
 * in a defect report, which somebody accepts.
 *
 * Clients may change these forms, so each check runs only when its fields are there.
 */
import { badRequest } from '../../shared/errors.js';
import type { FieldDef } from './fields.js';
import { f, req, type StarterForm } from './starter-helpers.js';

const ENGINE_READINGS = 'engine-readings';
const ELECTRICAL_READINGS = 'electrical-readings';
const WATER = 'water-tests';
const INSULATION = 'insulation-tests';
const WITH_LIMITS = [ENGINE_READINGS, ELECTRICAL_READINGS, WATER, INSULATION];
const PERFORMANCE = 'main-engine-performance';
const DEFLECTION = 'crankshaft-deflection';
const EMERGENCY_POWER = 'emergency-power-test';
const SHORE_POWER = 'shore-power-connection';
const BLACKOUT = 'blackout-report';
const DAILY = ['daily-report-deck', 'daily-report-engine', 'daily-report-electrical'];
export const MACHINERY_REVIEWED_ASHORE = [PERFORMANCE, DEFLECTION, BLACKOUT];
/** Whoever fills these in reads the ones before, also those of the person they relieved. */
export const MACHINERY_SHARED = [...WITH_LIMITS, PERFORMANCE, DEFLECTION, EMERGENCY_POWER, SHORE_POWER, BLACKOUT, ...DAILY];

/** SOLAS II-1/43.3.1.2: automatic start and connection. */
const EMERGENCY_SECONDS = 45;

const ENGINE = ['chief-engineer', 'second-engineer', 'third-engineer'];
const ELECTRICAL = ['eto', 'chief-engineer', 'second-engineer'];
const engine = { side: 'vessel', departmentCode: 'VSL', category: 'Engine', basis: 'sms' } as const;
const electrical = { ...engine, category: 'Electrical' } as const;

// The same key as on the lists the ship posts, because the newest one is shown.
const on = (label: string, section?: string) => req('validFrom', label, 'date', { section });
const limits = (label: string, help: string, unit?: string): FieldDef => req('items', label, 'table', {
  help,
  columns: [
    { key: 'equipment', label: 'Equipment', type: 'text' }, { key: 'reading', label: 'Reading', type: 'text' },
    { key: 'value', label: 'Value', type: 'number' }, { key: 'unit', label: unit ?? 'Unit', type: 'text' },
    { key: 'lowest', label: 'Lowest allowed', type: 'number' }, { key: 'highest', label: 'Highest allowed', type: 'number' },
    { key: 'remarks', label: 'Remarks and action', type: 'text' },
  ],
});
const daily = (key: string, code: string, title: string, help: string, category: string, filledBy: string[], reviewer: string): StarterForm => ({
  ...engine, key, code, title, category, filledBy, reviewChain: [reviewer],
  fields: [
    req('reportDate', 'Date', 'date'),
    f('period', 'Watch or period', 'text', { help: 'Leave empty for the whole day' }),
    req('work', 'Work done', 'textarea', { help }),
    req('abnormal', 'Something is abnormal, overdue or out of order', 'yesno'),
    f('details', 'If yes: what, and what is done about it', 'textarea'),
    f('handover', 'For the next watch, or needed from others', 'textarea'),
    f('photos', 'Photos', 'file'),
  ],
});

export const MACHINERY_FORMS: StarterForm[] = [
  {
    ...engine, key: ENGINE_READINGS, code: 'ERD', title: 'Engine room readings', legalReference: 'STCW Code A-VIII/2; ISM Code 10',
    fields: [
      on('Date'), req('time', 'Time', 'time'),
      req('mode', 'Main engine', 'select', { options: ['Running', 'Manoeuvring', 'Stand-by', 'Stopped'] }),
      limits('Readings', 'Main engine speed, load, temperatures and pressures, generators, boilers, purifiers. Take the limits from the maker\'s manual.'),
      f('remarks', 'Remarks', 'textarea'),
    ],
    filledBy: [...ENGINE, 'oiler-wiper'], reviewChain: [],
  },
  {
    ...electrical, key: ELECTRICAL_READINGS, code: 'ELR', title: 'Electrical readings', legalReference: 'ISM Code 10',
    fields: [
      on('Date'), req('time', 'Time', 'time'),
      limits('Readings', 'Generators and shaft generator: load, voltage, frequency, power factor. Earth fault monitoring, battery voltage.'),
      f('remarks', 'Remarks', 'textarea'),
    ],
    filledBy: ELECTRICAL, reviewChain: [],
  },
  {
    ...engine, key: WATER, code: 'WTT', title: 'Boiler and cooling water tests', legalReference: 'ISM Code 10',
    fields: [
      on('Tested on'),
      limits('Results', 'Boiler, feed and cooling water: pH, chloride, alkalinity, phosphate, nitrite. Take the limits from the supplier of the chemicals.'),
      f('dosed', 'Chemicals added and blow-down', 'textarea'),
    ],
    filledBy: ENGINE, reviewChain: ['chief-engineer'],
  },
  {
    ...electrical, key: INSULATION, code: 'IRT', title: 'Insulation tests', legalReference: 'ISM Code 10',
    fields: [
      on('Tested on'), f('instrument', 'Instrument and its calibration date', 'text'),
      limits('Results', 'Motors, generators, cables and lighting circuits. Write the test voltage with the reading, such as "Insulation, 500 V".', 'Unit, such as MΩ'),
      f('remarks', 'Remarks', 'textarea'),
    ],
    filledBy: ELECTRICAL, reviewChain: ['chief-engineer'],
  },
  {
    ...engine, key: PERFORMANCE, code: 'MEP', title: 'Main engine performance', legalReference: 'ISM Code 10',
    fields: [
      on('Measured on', '1. Conditions'),
      req('hours', 'Running hours', 'number', { section: '1. Conditions', unit: 'h' }),
      req('rpm', 'Speed', 'number', { section: '1. Conditions', unit: 'rpm' }),
      req('load', 'Load', 'number', { section: '1. Conditions', unit: '%' }),
      f('scavenge', 'Scavenge air pressure', 'number', { section: '1. Conditions', unit: 'bar' }),
      f('consumption', 'Specific fuel consumption', 'number', { section: '1. Conditions', unit: 'g/kWh' }),
      req('cylinders', 'Cylinders', 'table', {
        section: '2. Cylinders',
        columns: [
          { key: 'cylinder', label: 'Cylinder', type: 'text' }, { key: 'exhaust', label: 'Exhaust (°C)', type: 'number' },
          { key: 'cooling', label: 'Cooling water out (°C)', type: 'number' }, { key: 'piston', label: 'Piston oil out (°C)', type: 'number' },
          { key: 'index', label: 'Fuel index', type: 'number' }, { key: 'compression', label: 'Compression (bar)', type: 'number' },
          { key: 'maximum', label: 'Highest pressure (bar)', type: 'number' },
        ],
      }),
      f('spread', 'Largest difference of one exhaust from the average allowed', 'number', { section: '2. Cylinders', unit: '°C', help: 'From the maker\'s manual' }),
      f('explanation', 'Assessment, and what is done', 'textarea', { section: '2. Cylinders' }),
      f('diagrams', 'Indicator diagrams', 'file', { section: '2. Cylinders' }),
    ],
    filledBy: ENGINE, reviewChain: ['chief-engineer', 'tech-superintendent'],
  },
  {
    ...engine, key: DEFLECTION, code: 'CSD', title: 'Crankshaft deflection', legalReference: 'ISM Code 10',
    fields: [
      on('Measured on', '1. Conditions'),
      req('hours', 'Running hours', 'number', { section: '1. Conditions', unit: 'h' }),
      req('state', 'Engine', 'select', { section: '1. Conditions', options: ['Warm', 'Cold'] }),
      f('draftForward', 'Draft forward', 'number', { section: '1. Conditions', unit: 'm' }),
      f('draftAft', 'Draft aft', 'number', { section: '1. Conditions', unit: 'm' }),
      req('limit', 'Largest deflection allowed', 'number', { section: '1. Conditions', unit: 'mm', help: 'From the maker\'s manual, for this state of the engine' }),
      req('cylinders', 'Gauge readings (mm)', 'table', {
        section: '2. Readings',
        help: 'The first position is zero. Closing is minus, opening is plus.',
        columns: [
          { key: 'cylinder', label: 'Cylinder', type: 'text' }, { key: 'bottomPort', label: 'Bottom, port side', type: 'number' },
          { key: 'port', label: 'Port', type: 'number' }, { key: 'top', label: 'Top', type: 'number' },
          { key: 'starboard', label: 'Starboard', type: 'number' }, { key: 'bottomStarboard', label: 'Bottom, starboard side', type: 'number' },
        ],
      }),
      f('explanation', 'Assessment, and what is done', 'textarea', { section: '2. Readings' }),
    ],
    filledBy: ENGINE, reviewChain: ['chief-engineer', 'tech-superintendent'],
  },
  {
    ...electrical, key: EMERGENCY_POWER, code: 'EPT', title: 'Emergency generator test', basis: 'required', legalReference: 'SOLAS II-1/43 and II-1/44',
    fields: [
      on('Tested on'),
      req('test', 'Test', 'select', { options: ['Automatic start on loss of main power', 'Start by hand', 'Second means of starting', 'Test with load'] }),
      req('started', 'It started and took the load as it should', 'yesno'),
      f('seconds', 'From loss of power to supply of the emergency switchboard', 'number', { unit: 's', help: `Not more than ${EMERGENCY_SECONDS} s with an automatic start` }),
      req('minutes', 'Running time', 'number', { unit: 'min' }),
      f('load', 'Load', 'number', { unit: 'kW' }), f('voltage', 'Voltage', 'number', { unit: 'V' }), f('frequency', 'Frequency', 'number', { unit: 'Hz' }),
      req('fuel', 'Fuel in the service tank', 'number', { unit: '%' }),
      f('explanation', 'Findings, and what is done', 'textarea'),
    ],
    filledBy: [...ELECTRICAL, 'third-engineer'], reviewChain: ['chief-engineer'],
  },
  {
    ...electrical, key: SHORE_POWER, code: 'SHP', title: 'Shore power connection', legalReference: 'MSC.1/Circ.1675',
    fields: [
      req('port', 'Port and berth', 'text', { section: '1. Connection' }),
      req('inCharge', 'Persons in charge, ship and shore', 'text', { section: '1. Connection' }),
      req('voltage', 'Voltage of the shore supply', 'number', { section: '1. Connection', unit: 'V' }),
      req('frequency', 'Frequency of the shore supply', 'number', { section: '1. Connection', unit: 'Hz' }),
      f('maxLoad', 'Highest load agreed', 'number', { section: '1. Connection', unit: 'kW' }),
      req('checks', 'Before the breaker is closed', 'checklist', {
        section: '2. Checks',
        options: [
          'Cable, plugs and sockets seen, without damage', 'Ship and shore bonded, no earth fault', 'Phase sequence, voltage and frequency agree with the ship',
          'Breaker on board open and isolated while the cable is connected', 'Emergency stops and safety circuit tried with the shore',
          'Communication with the shore tested', 'Area closed off, protective and fire equipment ready', 'Emergency generator ready to start by itself',
          'No other critical operation on board, crew informed', 'Chief Engineer gave permission',
        ],
      }),
      req('connectedAt', 'Connected (UTC)', 'datetime', { section: '3. Supply' }),
      f('disconnectedAt', 'Disconnected (UTC)', 'datetime', { section: '3. Supply' }),
      f('energy', 'Energy received', 'number', { section: '3. Supply', unit: 'kWh' }),
      f('remarks', 'Remarks', 'textarea', { section: '3. Supply' }),
    ],
    filledBy: ELECTRICAL, reviewChain: ['chief-engineer'],
  },
  {
    ...electrical, key: BLACKOUT, code: 'BLO', title: 'Blackout report', legalReference: 'ISM Code 9',
    fields: [
      req('startedAt', 'Main power lost (UTC)', 'datetime', { section: '1. What happened' }),
      req('restoredAt', 'Main power back (UTC)', 'datetime', { section: '1. What happened' }),
      req('situation', 'Ship at that moment', 'select', { section: '1. What happened', options: ['At sea', 'Manoeuvring', 'At anchor', 'Alongside'] }),
      f('position', 'Position or port', 'text', { section: '1. What happened' }),
      req('emergencySupply', 'The emergency generator supplied by itself', 'yesno', { section: '1. What happened' }),
      req('recovery', 'How the power came back', 'textarea', { section: '1. What happened' }),
      req('cause', 'Cause, or what is known so far', 'textarea', { section: '2. Cause' }),
      req('action', 'What is done so that it does not happen again', 'textarea', { section: '2. Cause' }),
      f('evidence', 'Alarm list and photos', 'file', { section: '2. Cause' }),
    ],
    filledBy: ELECTRICAL, reviewChain: ['chief-engineer', 'master', 'tech-superintendent'],
  },
  daily('daily-report-deck', 'DRD', 'Daily report, deck officer', 'Navigation, charts, safety equipment, medical, drills and inspections', 'Bridge', ['second-officer', 'third-officer'], 'master'),
  daily('daily-report-engine', 'DRE', 'Daily report, engineer', 'Maintenance, cleaning, transfers and repairs of this watch or day', 'Engine', ['third-engineer'], 'second-engineer'),
  daily('daily-report-electrical', 'DRT', 'Daily report, ETO', 'Repairs, tests, maintenance and support', 'Electrical', ['eto'], 'chief-engineer'),
];

type Row = Record<string, any>;
const rows = (v: unknown): Row[] => (Array.isArray(v) ? v : []);
const mean = (n: number[]) => n.reduce((a, b) => a + b, 0) / n.length;
/** Opening and closing of the web between two opposite positions of the crank. */
const deflections = (r: Row): number[] => [r.top - (r.bottomPort + r.bottomStarboard) / 2, r.port - r.starboard];

export function checkMachineryForm(starterKey: string | null, v: Record<string, any>): void {
  const key = starterKey ?? '';
  if (WITH_LIMITS.includes(key)) {
    rows(v.items).forEach((r, i) => {
      if (!r.equipment || typeof r.value !== 'number') throw badRequest(`Line ${i + 1}: give the equipment and the value`);
      const name = [r.equipment, r.reading].filter(Boolean).join(', ');
      if (r.lowest > r.highest) throw badRequest(`${name}: the lowest allowed is above the highest`);
      if ((r.value < r.lowest || r.value > r.highest) && !r.remarks) throw badRequest(`${name} is outside its limits: write a remark and what is done`);
    });
    return;
  }
  if (DAILY.includes(key)) {
    if (v.abnormal === true && !v.details) throw badRequest('Write what is abnormal, and what is done about it');
    return;
  }
  switch (key) {
    case PERFORMANCE: {
      if (v.hours < 0 || v.rpm < 0 || v.load < 0) throw badRequest('Hours, speed and load cannot be below zero');
      const cylinders = rows(v.cylinders);
      for (const r of cylinders) {
        if (!r.cylinder || typeof r.exhaust !== 'number') throw badRequest('Give every cylinder its number and exhaust temperature');
        if (r.maximum < r.compression) throw badRequest(`Cylinder ${r.cylinder}: the highest pressure is below the compression pressure`);
      }
      const average = mean(cylinders.map((r) => r.exhaust));
      const far = cylinders.find((r) => Math.abs(r.exhaust - average) > v.spread);
      if (far && !v.explanation) throw badRequest(`Cylinder ${far.cylinder} is more than ${v.spread} °C from the average of ${average.toFixed(0)} °C: write the assessment`);
      return;
    }
    case DEFLECTION:
      if (v.limit <= 0) throw badRequest('The largest deflection allowed must be above zero');
      for (const r of rows(v.cylinders)) {
        if (!r.cylinder || ['bottomPort', 'port', 'top', 'starboard', 'bottomStarboard'].some((k) => typeof r[k] !== 'number')) throw badRequest('Give every cylinder its number and all five readings');
        const largest = Math.max(...deflections(r).map(Math.abs));
        if (largest > v.limit + 1e-9 && !v.explanation) throw badRequest(`Cylinder ${r.cylinder} has a deflection of ${largest.toFixed(3)} mm, and ${v.limit} mm is allowed: write the assessment`);
      }
      return;
    case EMERGENCY_POWER:
      if (v.minutes < 0 || v.seconds < 0 || v.fuel < 0 || v.fuel > 100) throw badRequest('Times cannot be below zero, and the tank is filled between 0 and 100 %');
      if ((v.started === false || v.seconds > EMERGENCY_SECONDS) && !v.explanation) throw badRequest(`Write the finding and what is done: it must supply within ${EMERGENCY_SECONDS} s`);
      if (v.test?.startsWith('Automatic') && v.started && typeof v.seconds !== 'number') throw badRequest('Give the seconds until the emergency switchboard had power');
      return;
    case SHORE_POWER:
      if (Object.values(v.checks ?? {}).includes('no')) throw badRequest('Shore power is not connected before every check is in order');
      if (Date.parse(v.disconnectedAt) <= Date.parse(v.connectedAt)) throw badRequest('Shore power must be disconnected after it was connected');
      return;
    case BLACKOUT:
      if (Date.parse(v.restoredAt) <= Date.parse(v.startedAt)) throw badRequest('The power must come back after it was lost');
  }
}
