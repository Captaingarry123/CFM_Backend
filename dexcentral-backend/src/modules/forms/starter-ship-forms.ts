/**
 * Starter forms for the ship's daily work: permits other than hot work and enclosed
 * space, noon reports, oil record entries, engine-room jobs, stores, crew and galley.
 *
 * WHY "Oil record entry" is not the Oil Record Book: MARPOL Annex I lets a ship keep
 * the book electronically only when its flag approved the system (MEPC.312(74)). Until
 * then this is a copy the office can follow, and it asks if the book itself is written.
 * The same goes for the log entry and the ship's official log book.
 */
import type { FieldDef } from './fields.js';
import { ALL_RANKS, f, OFFICERS, req, type StarterForm } from './starter-helpers.js';

const ENGINEERS = ['chief-engineer', 'second-engineer', 'third-engineer', 'eto'];
const base = { side: 'vessel', departmentCode: 'VSL' } as const;

/** MARPOL Annex I, Appendix III, Oil Record Book Part I: the lettered operations, in our own words. */
const ORB_PART_1 = [
  'A Ballasting or cleaning of oil fuel tanks',
  'B Discharge of dirty ballast or cleaning water from oil fuel tanks',
  'C Collection, transfer and disposal of oil residues (sludge)',
  'D Bilge water: discharge, transfer or disposal started by hand',
  'E Bilge water: discharge, transfer or disposal started automatically',
  'F Condition of the oil filtering equipment',
  'G Accidental or other exceptional discharge of oil',
  'H Bunkering of fuel or bulk lubricating oil',
  'I Additional operations and general remarks',
];
const FUELS = ['HFO', 'VLSFO', 'ULSFO', 'MDO / MGO', 'LNG', 'Other'];
const RATINGS = ['Excellent', 'Good', 'Satisfactory', 'Needs improvement', 'Unsatisfactory'];
const EQUIPMENT = [
  'Main engine', 'Auxiliary engine', 'Boiler', 'Purifier', 'Compressor', 'Steering gear', 'Refrigeration', 'Pumps and piping', 'Electrical', 'Deck machinery', 'Other',
];

const fuel = (section: string): FieldDef => req('fuel', 'Fuel', 'table', {
  section,
  columns: [
    { key: 'type', label: 'Type', type: 'select', options: FUELS },
    { key: 'used', label: 'Used since last noon (t)', type: 'number' },
    { key: 'remaining', label: 'Remaining on board (t)', type: 'number' },
  ],
});

export const SHIP_FORMS: StarterForm[] = [
  {
    ...base, key: 'permit-general', category: 'Safety', code: 'PGN',
    title: 'Permit to work: aloft, overside, electrical, pressure or cold work', basis: 'sms', legalReference: 'ISM Code 7',
    fields: [
      req('workType', 'Type of work', 'select', {
        section: '1. Work', options: ['Working aloft', 'Working over the side', 'Electrical isolation', 'Pressure testing', 'Cold work', 'Other'],
      }),
      req('location', 'Location', 'text', { section: '1. Work' }),
      req('work', 'Work to be done', 'textarea', { section: '1. Work' }),
      req('validFrom', 'Valid from', 'datetime', { section: '1. Work' }),
      req('validUntil', 'Valid until', 'datetime', { section: '1. Work', help: 'No longer than one working shift' }),
      req('inCharge', 'Person in charge', 'text', { section: '2. People' }),
      req('workers', 'Who does the work', 'textarea', { section: '2. People' }),
      req('checks', 'Before work starts', 'checklist', {
        section: '3. Checks',
        options: [
          'Risk assessment done and discussed',
          'Area inspected and safe',
          'Equipment isolated, locked and tagged',
          'Protective equipment issued and checked',
          'Safety harness and lifeline checked',
          'Weather and ship movement acceptable',
          'Communication agreed and tested',
          'Rescue plan explained',
          'Bridge / engine control room informed',
        ],
      }),
    ],
    filledBy: ['chief-officer', 'chief-engineer', 'second-engineer', 'eto'],
    reviewChain: ['master'],
  },
  {
    ...base, key: 'noon-report', category: 'Voyage', code: 'NON',
    title: 'Noon report', basis: 'sms',
    fields: [
      req('reportedAt', 'Noon, date and time (UTC)', 'datetime', { section: '1. Position' }),
      req('status', 'Ship is', 'select', { section: '1. Position', options: ['At sea', 'At anchor', 'In port', 'Drifting', 'Manoeuvring'] }),
      req('latitude', 'Latitude', 'text', { section: '1. Position', help: "For example 25°12.3'N" }),
      req('longitude', 'Longitude', 'text', { section: '1. Position', help: "For example 055°16.8'E" }),
      f('course', 'Course', 'number', { section: '1. Position', unit: '°' }),
      f('speed', 'Average speed', 'number', { section: '2. Since last noon', unit: 'kn' }),
      f('distance', 'Distance run', 'number', { section: '2. Since last noon', unit: 'nm' }),
      f('steamingHours', 'Steaming time', 'number', { section: '2. Since last noon', unit: 'h' }),
      f('nextPort', 'Next port', 'text', { section: '3. Next port' }),
      f('eta', 'ETA (UTC)', 'datetime', { section: '3. Next port' }),
      f('distanceToGo', 'Distance to go', 'number', { section: '3. Next port', unit: 'nm' }),
      fuel('4. Fuel and water'),
      f('freshWater', 'Fresh water remaining', 'number', { section: '4. Fuel and water', unit: 't' }),
      f('wind', 'Wind, direction and Beaufort force', 'text', { section: '5. Weather' }),
      f('sea', 'Sea and swell', 'text', { section: '5. Weather' }),
      f('remarks', 'Remarks', 'textarea', { section: '5. Weather' }),
    ],
    filledBy: ['master', 'chief-officer', 'second-officer'],
    reviewChain: ['master', 'ops-manager'],
  },
  {
    ...base, key: 'engine-noon-report', category: 'Engine', code: 'ENR',
    title: 'Engine noon report', basis: 'sms',
    fields: [
      req('reportedAt', 'Noon, date and time (UTC)', 'datetime', { section: '1. Main engine' }),
      f('rpm', 'Speed', 'number', { section: '1. Main engine', unit: 'rpm' }),
      f('power', 'Power', 'number', { section: '1. Main engine', unit: 'kW' }),
      req('mainEngineHours', 'Running hours since last noon', 'number', { section: '1. Main engine', unit: 'h' }),
      f('slip', 'Slip', 'number', { section: '1. Main engine', unit: '%' }),
      f('exhaustTemperature', 'Average exhaust temperature', 'number', { section: '1. Main engine', unit: '°C' }),
      f('scavengePressure', 'Scavenge air pressure', 'number', { section: '1. Main engine', unit: 'bar' }),
      f('auxEngineHours', 'Auxiliary engines, running hours together', 'number', { section: '2. Auxiliary engines', unit: 'h' }),
      fuel('3. Fuel, oil and water'),
      f('cylinderOil', 'Cylinder oil used', 'number', { section: '3. Fuel, oil and water', unit: 'l' }),
      f('systemOil', 'System oil remaining', 'number', { section: '3. Fuel, oil and water', unit: 'l' }),
      f('freshWaterMade', 'Fresh water made', 'number', { section: '3. Fuel, oil and water', unit: 't' }),
      f('freshWaterUsed', 'Fresh water used', 'number', { section: '3. Fuel, oil and water', unit: 't' }),
      f('remarks', 'Remarks', 'textarea', { section: '4. Remarks' }),
    ],
    filledBy: ['chief-engineer', 'second-engineer'],
    reviewChain: ['chief-engineer', 'tech-superintendent'],
  },
  {
    ...base, key: 'oil-record-entry', category: 'Environment', code: 'ORE',
    title: 'Oil record entry, Part I (copy, not the official book)', basis: 'format', legalReference: 'MARPOL Annex I, regulation 17 and Appendix III',
    fields: [
      req('date', 'Date of the operation', 'date', { section: '1. Operation' }),
      req('code', 'Code', 'select', { section: '1. Operation', options: ORB_PART_1 }),
      req('itemNumber', 'Item number', 'text', { section: '1. Operation', help: 'As in the Oil Record Book, for example 11.1' }),
      req('details', 'Record of the operation', 'textarea', { section: '1. Operation' }),
      f('quantity', 'Quantity', 'number', { section: '1. Operation', unit: 'm3' }),
      f('tanks', 'Tanks', 'text', { section: '1. Operation' }),
      f('position', 'Position or port', 'text', { section: '1. Operation' }),
      req('inOfficialBook', 'Written and signed in the official Oil Record Book', 'yesno', {
        section: '2. Official book', help: 'This entry does not replace the book on board. That needs the approval of the flag state.',
      }),
    ],
    filledBy: ['chief-engineer', 'second-engineer'],
    reviewChain: ['chief-engineer', 'master'],
  },
  {
    ...base, key: 'work-order', category: 'Engine', code: 'WOR',
    title: 'Work order', basis: 'sms', legalReference: 'ISM Code 10',
    fields: [
      req('title', 'Short title', 'text', { section: '1. Job' }),
      req('equipment', 'Equipment', 'select', { section: '1. Job', options: EQUIPMENT }),
      req('priority', 'Priority', 'select', { section: '1. Job', options: ['Critical', 'High', 'Normal', 'Low'] }),
      req('description', 'Work to be done', 'textarea', { section: '1. Job' }),
      f('assignedTo', 'Who does it', 'text', { section: '2. Plan' }),
      f('dueOn', 'To be done by', 'date', { section: '2. Plan' }),
      f('hours', 'Estimated hours', 'number', { section: '2. Plan', unit: 'h' }),
      f('spares', 'Spare parts needed', 'textarea', { section: '2. Plan' }),
      req('permitNeeded', 'Permit to work needed', 'yesno', { section: '2. Plan', help: 'If yes, send the permit as its own form' }),
    ],
    filledBy: ENGINEERS,
    reviewChain: ['chief-engineer'],
  },
  {
    ...base, key: 'stores-requisition', category: 'Stores', code: 'REQ',
    title: 'Requisition for stores and spares', basis: 'sms',
    fields: [
      req('title', 'Short title', 'text', { section: '1. Request' }),
      req('category', 'Category', 'select', {
        section: '1. Request',
        options: ['Critical spares', 'General spares', 'Deck stores', 'Engine stores', 'Chemicals and paint', 'Tools', 'Safety equipment', 'Provisions', 'Medical', 'Other'],
      }),
      req('priority', 'Priority', 'select', { section: '1. Request', options: ['Urgent, next port', 'Normal, next supply', 'Low'] }),
      f('neededBy', 'Needed by', 'date', { section: '1. Request' }),
      req('items', 'Items', 'table', {
        section: '2. Items',
        columns: [
          { key: 'partNumber', label: 'Part no.', type: 'text' },
          { key: 'description', label: 'Description', type: 'text' },
          { key: 'quantity', label: 'Quantity', type: 'number' },
          { key: 'unit', label: 'Unit', type: 'select', options: ['pcs', 'set', 'kg', 'l', 'm', 'box'] },
          { key: 'onBoard', label: 'On board now', type: 'number' },
        ],
      }),
      req('reason', 'Why it is needed', 'textarea', { section: '2. Items' }),
    ],
    filledBy: ['chief-officer', 'chief-engineer', 'second-engineer', 'eto', 'cook-steward', 'ships-medic', 'master'],
    reviewChain: ['master', 'tech-superintendent', 'purchasing-manager'],
  },
  {
    ...base, key: 'training-record', category: 'Crew', code: 'TRN',
    title: 'Training and familiarization record', basis: 'sms', legalReference: 'ISM Code 6; STCW A-I/14',
    fields: [
      req('date', 'Date', 'date', { section: '1. Training' }),
      req('type', 'Type', 'select', { section: '1. Training', options: ['Familiarization', 'On the job', 'Classroom', 'Computer based', 'External'] }),
      req('topic', 'Topic', 'text', { section: '1. Training' }),
      req('instructor', 'Instructor', 'text', { section: '1. Training' }),
      f('hours', 'Duration', 'number', { section: '1. Training', unit: 'h' }),
      req('people', 'Who took part', 'table', {
        section: '2. People',
        columns: [
          { key: 'name', label: 'Name', type: 'text' }, { key: 'rank', label: 'Rank', type: 'text' },
          { key: 'result', label: 'Result', type: 'select', options: ['Satisfactory', 'Needs more training'] },
        ],
      }),
      f('remarks', 'Remarks', 'textarea', { section: '2. People' }),
    ],
    filledBy: [...OFFICERS, 'bosun', 'ships-medic'],
    reviewChain: ['master'],
  },
  {
    ...base, key: 'crew-appraisal', category: 'Crew', code: 'APR',
    title: 'Crew appraisal', basis: 'sms', legalReference: 'ISM Code 6',
    fields: [
      req('crewMember', 'Crew member', 'text', { section: '1. Crew member' }),
      req('rank', 'Rank', 'text', { section: '1. Crew member' }),
      req('periodFrom', 'Period from', 'date', { section: '1. Crew member' }),
      req('periodTo', 'Period to', 'date', { section: '1. Crew member' }),
      req('technical', 'Knowledge of the job', 'select', { section: '2. Appraisal', options: RATINGS }),
      req('safety', 'Safety', 'select', { section: '2. Appraisal', options: RATINGS }),
      req('teamwork', 'Teamwork', 'select', { section: '2. Appraisal', options: RATINGS }),
      req('reliability', 'Reliability', 'select', { section: '2. Appraisal', options: RATINGS }),
      req('overall', 'Overall', 'select', { section: '2. Appraisal', options: RATINGS }),
      req('reemploy', 'Recommended to come back', 'select', { section: '3. Recommendation', options: ['Yes', 'Yes, with reservations', 'No'] }),
      req('comments', 'Comments', 'textarea', { section: '3. Recommendation' }),
      f('training', 'Training needed', 'textarea', { section: '3. Recommendation' }),
      req('discussed', 'Discussed with the crew member', 'yesno', { section: '3. Recommendation' }),
    ],
    filledBy: OFFICERS,
    reviewChain: ['master', 'crew-supt'],
  },
  {
    ...base, key: 'non-conformity-vessel', category: 'Safety', code: 'NCV',
    title: 'Non-conformity found on board', basis: 'sms', legalReference: 'ISM Code 9',
    fields: [
      req('title', 'Short title', 'text', { section: '1. Finding' }),
      req('foundOn', 'Date found', 'date', { section: '1. Finding' }),
      req('category', 'Category', 'select', { section: '1. Finding', options: ['Maintenance', 'Safety', 'Environment', 'Documents', 'Crew', 'Navigation', 'Cargo', 'Other'] }),
      req('grade', 'Grade', 'select', { section: '1. Finding', options: ['Major non-conformity', 'Non-conformity', 'Observation'] }),
      f('smsReference', 'SMS or convention reference', 'text', { section: '1. Finding' }),
      req('description', 'What was found', 'textarea', { section: '1. Finding' }),
      req('immediateAction', 'Immediate action taken', 'textarea', { section: '2. Action' }),
      req('correctiveAction', 'Proposed corrective action', 'textarea', { section: '2. Action' }),
      f('dueOn', 'To be corrected by', 'date', { section: '2. Action' }),
    ],
    filledBy: OFFICERS,
    reviewChain: ['master', 'dpa'],
  },
  {
    ...base, key: 'risk-assessment-ship', category: 'Safety', code: 'RAS',
    title: 'Risk assessment', basis: 'sms', legalReference: 'ISM Code 1.2.2',
    fields: [
      req('activity', 'Activity', 'text', { section: '1. Work' }),
      req('location', 'Location', 'text', { section: '1. Work' }),
      req('date', 'Date', 'date', { section: '1. Work' }),
      req('hazards', 'Hazards', 'table', {
        section: '2. Hazards',
        columns: [
          { key: 'hazard', label: 'Hazard', type: 'text' }, { key: 'consequence', label: 'What could happen', type: 'text' },
          { key: 'controls', label: 'Control measures', type: 'text' },
          { key: 'likelihood', label: 'Likelihood after controls (1 to 5)', type: 'number' },
          { key: 'severity', label: 'Severity after controls (1 to 5)', type: 'number' },
        ],
      }),
      req('acceptable', 'The remaining risk is acceptable', 'yesno', { section: '3. Conclusion' }),
      f('remarks', 'Remarks', 'textarea', { section: '3. Conclusion' }),
    ],
    filledBy: OFFICERS,
    reviewChain: ['master'],
  },
  {
    ...base, key: 'log-entry', category: 'Voyage', code: 'LOG',
    title: 'Log entry (copy, not the official log book)', basis: 'sms',
    fields: [
      req('at', 'Date and time', 'datetime'),
      req('category', 'Category', 'select', { options: ['Routine', 'Maintenance', 'Bunkering', 'Safety', 'Emergency', 'Equipment failure', 'Environment', 'Other'] }),
      req('entry', 'Entry', 'textarea'),
      req('inOfficialBook', 'Written in the official log book', 'yesno', { help: 'This entry does not replace the book on board.' }),
    ],
    filledBy: OFFICERS,
    reviewChain: ['master'],
  },
  {
    ...base, key: 'temperature-log', category: 'Galley', code: 'TMP',
    title: 'Food storage temperatures', basis: 'sms', legalReference: 'MLC 2006, Standard A3.2',
    fields: [
      req('takenAt', 'Date and time', 'datetime', { section: '1. Temperatures' }),
      req('temperatures', 'Temperatures', 'table', {
        section: '1. Temperatures',
        columns: [
          { key: 'room', label: 'Room', type: 'text' },
          { key: 'type', label: 'Type', type: 'select', options: ['Fridge', 'Freezer', 'Dry store', 'Galley'] },
          { key: 'temperature', label: 'Temperature (°C)', type: 'number' },
        ],
      }),
      req('withinLimits', 'All within the limits of the galley procedure', 'yesno', { section: '2. Result' }),
      f('action', 'What was wrong and what was done', 'textarea', { section: '2. Result' }),
    ],
    filledBy: ['cook-steward'],
    reviewChain: ['master'],
  },
  {
    ...base, key: 'certificate-renewal', category: 'Crew', code: 'CRT',
    title: 'Renewed crew certificate', basis: 'sms', legalReference: 'STCW I/2',
    fields: [
      req('certificate', 'Certificate', 'text'),
      req('number', 'New certificate number', 'text'),
      req('issuedBy', 'Issued by', 'text'),
      req('issuedOn', 'Date of issue', 'date'),
      req('expiresOn', 'Expiry date', 'date'),
      f('remarks', 'Remarks', 'textarea', { help: 'Files cannot be attached yet. Show the original to the Master and send the scan to your crewing officer.' }),
    ],
    filledBy: ALL_RANKS,
    reviewChain: ['master', 'crewing-officer'],
  },
];
