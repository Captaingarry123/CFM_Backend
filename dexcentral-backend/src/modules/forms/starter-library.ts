/**
 * The DexCentral starter library: common forms every ship manager uses, so a new
 * client's forms hub works on day one. A client installs them into their own
 * catalogue (POST /api/v2/forms/starter-library/install) and can then edit, version
 * or retire each one like their own SMS forms.
 *
 * Content is our own wording. Where a convention fixes the layout ("format"),
 * the fields follow that layout; the source is in legalReference. Copyrighted
 * industry checklists (ISGOTT, ICS Bridge Procedures Guide, OCIMF) are not
 * included: a client adds them only if they hold the licence.
 *
 * MARPOL record books are not here as the official book: under MEPC.312(74) an
 * electronic record book needs flag approval. The garbage handover receipt is a
 * supporting record the ship keeps alongside the Garbage Record Book.
 *
 * The daily and engine-room forms of the ship are in starter-ship-forms.ts, its safety
 * and compliance records in starter-safety-forms.ts, the lists it posts in posted-lists.ts, its voyage and
 * cargo forms in voyage-forms.ts, the Master's orders in orders.ts, stability, mooring and bunkers in
 * ship-operations-forms.ts, its certificates in ship-certificates.ts, its stores in stock-counts.ts, inspections
 * on board in inspection-forms.ts, charts and weather in bridge-forms.ts, equipment and calibration
 * lists in equipment-checks.ts, readings, tests and daily reports in machinery-forms.ts, meals, cabins, welfare and
 * work plans in living-forms.ts, monthly reports in monthly-reports.ts, the technical office's in starter-technical-forms.ts. The rest of the plan's list
 * follows once Ganesh confirms it.
 */
import { CLEAN, DETAINED, DRILL, INSPECTION, REGIMES } from './office-forms.js';
import { ALL_RANKS, f, GARBAGE_CATEGORIES, OFFICERS, req, type StarterForm } from './starter-helpers.js';
import { BRIDGE_FORMS } from './bridge-forms.js';
import { EQUIPMENT_FORMS } from './equipment-checks.js';
import { MACHINERY_FORMS } from './machinery-forms.js';
import { LIVING_FORMS } from './living-forms.js';
import { MONTHLY_FORMS } from './monthly-reports.js';
import { INSPECTION_FORMS } from './inspection-forms.js';
import { ORDER_FORMS } from './orders.js';
import { OPERATIONS_FORMS } from './ship-operations-forms.js';
import { POSTED_FORMS } from './posted-lists.js';
import { SAFETY_FORMS } from './starter-safety-forms.js';
import { CERTIFICATE_FORMS } from './ship-certificates.js';
import { SHIP_FORMS } from './starter-ship-forms.js';
import { STOCK_FORMS } from './stock-counts.js';
import { TECHNICAL_FORMS } from './starter-technical-forms.js';
import { VOYAGE_FORMS } from './voyage-forms.js';

const LOCATIONS = [
  'Bridge', 'Main deck', 'Forecastle', 'Poop deck / mooring station', 'Cargo hold / tank', 'Pump room', 'Engine room',
  'Steering gear room', 'Accommodation', 'Galley', 'Gangway / ladder', 'Enclosed space', 'Alongside / quay',
];
const VOYAGE_PHASES = ['At sea', 'Port, alongside', 'Port, at anchor', 'Manoeuvring / pilotage', 'Cargo operations', 'Bunkering', 'Dry dock'];

const DRILL_TYPES = [
  'Fire', 'Abandon ship', 'Enclosed space entry and rescue', 'Man overboard', 'Oil spill (SOPEP)', 'Steering gear failure', 'Security', 'Other emergency',
];
/** The office positions that record for QHSE. */
const QHSE_OFFICE = ['qhse-manager', 'vetting-coordinator', 'psc-coordinator', 'env-compliance-officer'];
const INCIDENT_TYPES = [
  'Personal injury', 'Fire / explosion', 'Pollution', 'Collision', 'Grounding', 'Contact / allision', 'Machinery failure', 'Cargo damage', 'Security', 'Other',
];

export const STARTER_LIBRARY: StarterForm[] = [
  {
    key: 'garbage-handover-receipt', side: 'vessel', departmentCode: 'VSL', category: 'Environment', code: 'GHR',
    title: 'Garbage handover receipt (waste delivery receipt)', basis: 'format',
    legalReference: 'MARPOL Annex V; MEPC.1/Circ.834/Rev.1, waste delivery receipt',
    fields: [
      req('port', 'Port', 'text', { section: '1. Reception facility' }),
      req('facility', 'Reception facility or provider', 'text', { section: '1. Reception facility' }),
      f('berth', 'Berth / location', 'text', { section: '1. Reception facility' }),
      req('deliveryStart', 'Delivery started', 'datetime', { section: '2. Delivery' }),
      req('deliveryEnd', 'Delivery completed', 'datetime', { section: '2. Delivery' }),
      req('garbage', 'Garbage delivered', 'table', {
        section: '2. Delivery',
        columns: [
          { key: 'category', label: 'Category', type: 'select', options: GARBAGE_CATEGORIES },
          { key: 'quantityM3', label: 'Quantity (m3)', type: 'number' },
        ],
      }),
      req('receiptNumber', "Facility's receipt number", 'text', { section: '3. Receipt' }),
      req('grbEntryMade', 'Entry made in the Garbage Record Book', 'yesno', { section: '3. Receipt' }),
      f('remarks', 'Remarks', 'textarea', { section: '3. Receipt' }),
    ],
    filledBy: ['chief-officer', 'master'],
    reviewChain: ['master', 'env-compliance-officer'],
  },
  {
    key: 'defect-report', side: 'vessel', departmentCode: 'VSL', category: 'Engine', code: 'DEF',
    title: 'Defect / technical failure report', basis: 'sms', legalReference: 'ISM Code 10',
    fields: [
      req('equipment', 'Equipment / system', 'text', { section: '1. Defect' }),
      f('makerModel', 'Maker and model', 'text', { section: '1. Defect' }),
      req('foundOn', 'Date found', 'date', { section: '1. Defect' }),
      req('description', 'Description of the defect', 'textarea', { section: '1. Defect' }),
      req('criticalEquipment', 'Critical equipment under the SMS', 'yesno', { section: '2. Effect' }),
      req('effect', 'Effect on operation', 'select', {
        section: '2. Effect', options: ['None', 'Reduced redundancy', 'Restricted operation', 'Equipment out of service', 'Vessel not seaworthy'],
      }),
      f('classNotified', 'Class / flag to be notified', 'yesno', { section: '2. Effect' }),
      req('immediateAction', 'Immediate action taken', 'textarea', { section: '3. Action' }),
      f('sparesNeeded', 'Spares or service needed', 'textarea', { section: '3. Action' }),
      f('repairBy', 'Repair needed by', 'date', { section: '3. Action' }),
    ],
    filledBy: ALL_RANKS,
    reviewChain: ['master', 'tech-superintendent'],
  },
  {
    key: 'near-miss', side: 'vessel', departmentCode: 'VSL', category: 'Safety', code: 'NMR',
    title: 'Near-miss report', basis: 'sms', legalReference: 'ISM Code 9',
    fields: [
      req('occurredAt', 'Date and time', 'datetime', { section: '1. Event' }),
      req('location', 'Location on board', 'select', { section: '1. Event', options: LOCATIONS }),
      req('phase', 'Voyage phase', 'select', { section: '1. Event', options: VOYAGE_PHASES }),
      req('description', 'What happened', 'textarea', { section: '1. Event' }),
      req('couldHaveLedTo', 'What could have happened', 'select', {
        section: '2. Potential', options: ['Injury', 'Pollution', 'Damage to ship or cargo', 'Fire', 'Collision / grounding', 'Other'],
      }),
      req('immediateAction', 'Immediate action taken', 'textarea', { section: '3. Action' }),
      f('suggestedPrevention', 'Suggested way to prevent it', 'textarea', { section: '3. Action' }),
    ],
    filledBy: ALL_RANKS,
    reviewChain: ['master', 'safety-supt'],
  },
  {
    key: 'incident-report', side: 'vessel', departmentCode: 'VSL', category: 'Safety', code: 'INC',
    title: 'Accident / incident report', basis: 'sms', legalReference: 'ISM Code 9',
    fields: [
      req('occurredAt', 'Date and time (UTC)', 'datetime', { section: '1. Event' }),
      req('location', 'Location on board', 'select', { section: '1. Event', options: LOCATIONS }),
      req('phase', 'Voyage phase', 'select', { section: '1. Event', options: VOYAGE_PHASES }),
      f('position', 'Port or position', 'text', { section: '1. Event' }),
      req('type', 'Type', 'select', {
        section: '2. Classification',
        options: INCIDENT_TYPES,
      }),
      req('description', 'What happened', 'textarea', { section: '2. Classification' }),
      req('injuries', 'Anyone injured', 'yesno', { section: '3. Consequences' }),
      f('persons', 'Persons involved', 'table', {
        section: '3. Consequences',
        columns: [{ key: 'name', label: 'Name', type: 'text' }, { key: 'rank', label: 'Rank', type: 'text' }, { key: 'injury', label: 'Injury', type: 'text' }],
      }),
      req('pollution', 'Any pollution', 'yesno', { section: '3. Consequences' }),
      req('immediateAction', 'Immediate action taken', 'textarea', { section: '4. Action and notifications' }),
      f('notified', 'Notified', 'multiselect', {
        section: '4. Action and notifications', options: ['Company / DPA', 'Flag state', 'Class', 'Coastal state', 'P&I', 'Charterers'],
      }),
    ],
    filledBy: OFFICERS,
    reviewChain: ['master', 'safety-manager', 'dpa'],
  },
  {
    // For what the office hears first, e.g. from a port state officer. Same register as the ship's report (incidents.ts).
    key: 'incident-report-office', side: 'office', departmentCode: 'QHS', category: 'Safety', code: 'INC',
    title: 'Incident / near-miss report from the office', basis: 'sms', legalReference: 'ISM Code 9',
    fields: [
      req('occurredAt', 'Date and time (UTC)', 'datetime', { section: '1. Event' }),
      req('location', 'Location on board', 'select', { section: '1. Event', options: LOCATIONS }),
      req('type', 'Type', 'select', { section: '1. Event', options: ['Near miss', ...INCIDENT_TYPES] }),
      req('severity', 'Severity', 'select', {
        section: '1. Event',
        options: ['Low (first aid, minor damage)', 'Medium (near miss, restricted work)', 'High (lost time injury, hull damage)', 'Critical (pollution, major equipment failure)'],
      }),
      req('title', 'Short title', 'text', { section: '2. What happened' }),
      req('description', 'What happened', 'textarea', { section: '2. What happened' }),
      req('immediateAction', 'Immediate action taken', 'textarea', { section: '2. What happened' }),
      req('injuries', 'Anyone injured', 'yesno', { section: '3. Consequences' }),
      req('pollution', 'Any pollution', 'yesno', { section: '3. Consequences' }),
      f('investigator', 'Suggested investigator', 'text', { section: '3. Consequences' }),
    ],
    filledBy: QHSE_OFFICE,
    reviewChain: ['safety-manager', 'dpa'],
  },
  {
    key: 'drill-report', side: 'vessel', departmentCode: 'VSL', category: 'Safety', code: 'DRL',
    title: 'Drill report', basis: 'required', legalReference: 'SOLAS III/19, II-2/15',
    fields: [
      req('drillType', 'Drill', 'select', {
        section: '1. Drill',
        options: DRILL_TYPES,
      }),
      req('heldAt', 'Date and time', 'datetime', { section: '1. Drill' }),
      f('position', 'Port or position', 'text', { section: '1. Drill' }),
      req('scenario', 'Scenario', 'textarea', { section: '1. Drill' }),
      req('crewOnBoard', 'Crew on board', 'number', { section: '2. Participation' }),
      req('crewAttended', 'Crew who took part', 'number', { section: '2. Participation' }),
      f('equipmentUsed', 'Equipment used and tested', 'textarea', { section: '2. Participation' }),
      req('lessons', 'Observations and lessons learned', 'textarea', { section: '3. Review' }),
    ],
    filledBy: ['master', 'chief-officer', 'second-officer', 'third-officer', 'vessel-safety-officer'],
    reviewChain: ['master', 'safety-supt'],
  },
  {
    // The ship's drill report above is the record SOLAS asks for. This one is what the office saw or was told.
    key: DRILL, side: 'office', departmentCode: 'QHS', category: 'Safety', code: 'DRO',
    title: 'Drill record from the office', basis: 'sms', legalReference: 'ISM Code 8',
    fields: [
      req('source', 'How the office knows', 'select', {
        section: '1. Drill', options: ['Attended on board', 'Joint exercise of ship and office', 'Reported by the ship'],
        help: "The ship's own drill report stays the official record",
      }),
      req('drillType', 'Drill', 'select', { section: '1. Drill', options: DRILL_TYPES }),
      req('heldAt', 'Date and time (UTC)', 'datetime', { section: '1. Drill' }),
      f('musterMinutes', 'Time to muster (minutes)', 'number', { section: '1. Drill' }),
      req('title', 'Scenario in one line', 'text', { section: '1. Drill' }),
      req('crewOnBoard', 'Crew on board', 'number', { section: '2. Result' }),
      req('crewAttended', 'Crew who took part', 'number', { section: '2. Result' }),
      f('score', 'Score out of 100', 'number', { section: '2. Result' }),
      req('equipmentUsed', 'Equipment used and tested', 'textarea', { section: '2. Result' }),
      req('lessons', 'Observations and improvements', 'textarea', { section: '2. Result' }),
    ],
    filledBy: QHSE_OFFICE,
    reviewChain: ['safety-manager'],
  },
  {
    key: INSPECTION, side: 'office', departmentCode: 'QHS', category: 'Inspection', code: 'INS',
    title: 'PSC, vetting or flag inspection record', basis: 'sms', legalReference: 'ISM Code 9 and 12',
    fields: [
      req('regime', 'Inspection by', 'select', {
        section: '1. Inspection',
        options: REGIMES,
      }),
      req('inspectedAt', 'Date and time (UTC)', 'datetime', { section: '1. Inspection' }),
      req('port', 'Port', 'text', { section: '1. Inspection' }),
      f('inspector', 'Inspector', 'text', { section: '1. Inspection' }),
      req('outcome', 'Outcome', 'select', { section: '2. Result', options: [CLEAN, 'Deficiencies, not detained', DETAINED] }),
      req('deficiencies', 'Number of deficiencies', 'number', { section: '2. Result' }),
      f('deficiencyList', 'Deficiencies', 'table', {
        section: '2. Result',
        columns: [
          { key: 'finding', label: 'Finding', type: 'text' },
          { key: 'action', label: 'Action required', type: 'text' },
          { key: 'dueDate', label: 'Due', type: 'date' },
        ],
      }),
      req('remarks', 'Remarks of the inspector', 'textarea', { section: '2. Result' }),
    ],
    filledBy: [...QHSE_OFFICE, 'marine-superintendent', 'tech-superintendent', 'port-captain'],
    reviewChain: ['qhse-manager', 'dpa'],
  },
  {
    // Approved by the chain, then sent to the ships and signed there by each Master (circulars.ts).
    key: 'safety-circular', side: 'office', departmentCode: 'QHS', category: 'Safety', code: 'CIR',
    title: 'Safety circular', basis: 'sms', legalReference: 'ISM Code 7 and 11',
    fields: [
      req('title', 'Subject', 'text'),
      req('priority', 'Priority', 'select', { options: ['For information', 'Urgent', 'Immediate action'] }),
      req('instructions', 'Instructions for the Master and Chief Engineer', 'textarea'),
    ],
    filledBy: [...QHSE_OFFICE, 'tech-director'],
    reviewChain: ['qhse-manager', 'dpa'],
  },
  {
    key: 'toolbox-talk', side: 'vessel', departmentCode: 'VSL', category: 'Safety', code: 'TBT',
    title: 'Toolbox talk record', basis: 'sms', legalReference: 'ISM Code 7',
    fields: [
      req('heldAt', 'Date and time', 'datetime'),
      req('job', 'Job to be done', 'text'),
      req('location', 'Location', 'select', { options: LOCATIONS }),
      req('hazards', 'Hazards discussed', 'textarea'),
      req('controls', 'Controls agreed', 'textarea'),
      f('ppe', 'PPE required', 'multiselect', {
        options: ['Helmet', 'Safety shoes', 'Gloves', 'Goggles / face shield', 'Ear protection', 'Harness', 'Life jacket', 'Breathing apparatus', 'Chemical suit'],
      }),
      f('riskAssessmentRef', 'Risk assessment reference', 'text'),
      req('attendees', 'Attendees', 'table', {
        columns: [{ key: 'name', label: 'Name', type: 'text' }, { key: 'rank', label: 'Rank', type: 'text' }],
      }),
    ],
    filledBy: [...OFFICERS, 'bosun'],
    reviewChain: ['master'],
  },
  {
    key: 'permit-hot-work', side: 'vessel', departmentCode: 'VSL', category: 'Safety', code: 'PHW',
    title: 'Permit to work: hot work', basis: 'sms', legalReference: 'SOLAS II-2/4; IMO MSC.1/Circ.1321',
    fields: [
      req('location', 'Location', 'text', { section: '1. Work' }),
      req('work', 'Work to be done', 'textarea', { section: '1. Work' }),
      req('validFrom', 'Valid from', 'datetime', { section: '1. Work' }),
      req('validUntil', 'Valid until', 'datetime', { section: '1. Work', help: 'No longer than one working shift' }),
      req('checks', 'Pre-work checks', 'checklist', {
        section: '2. Checks',
        options: [
          'Risk assessment done and discussed',
          'Area cleared of combustible material',
          'Adjacent spaces checked and gas free',
          'Fire watch posted with extinguisher',
          'Fire detection isolated only where needed, and logged',
          'Ventilation adequate',
          'Welding equipment inspected',
          'Bridge / engine control room informed',
        ],
      }),
      f('gasReading', 'Gas test (% LEL)', 'number', { section: '2. Checks', unit: '% LEL' }),
      req('fireWatch', 'Fire watch name', 'text', { section: '2. Checks' }),
    ],
    filledBy: ['chief-engineer', 'second-engineer', 'chief-officer'],
    reviewChain: ['master'],
  },
  {
    key: 'permit-enclosed-space', side: 'vessel', departmentCode: 'VSL', category: 'Safety', code: 'PES',
    title: 'Permit to work: enclosed space entry', basis: 'required', legalReference: 'IMO Resolution A.1050(27); SOLAS XI-1/7',
    fields: [
      req('space', 'Space to be entered', 'text', { section: '1. Entry' }),
      req('purpose', 'Purpose of entry', 'textarea', { section: '1. Entry' }),
      req('validFrom', 'Valid from', 'datetime', { section: '1. Entry' }),
      req('validUntil', 'Valid until', 'datetime', { section: '1. Entry' }),
      req('checks', 'Before entry', 'checklist', {
        section: '2. Checks',
        options: [
          'Space isolated and secured',
          'Space ventilated',
          'Atmosphere tested',
          'Rescue and resuscitation equipment at the entrance',
          'Attendant posted at the entrance',
          'Communication agreed and tested',
          'Breathing apparatus ready',
          'Entrants briefed',
        ],
      }),
      req('atmosphere', 'Atmosphere tests', 'table', {
        section: '3. Atmosphere',
        columns: [
          { key: 'time', label: 'Time', type: 'time' },
          { key: 'oxygen', label: 'O2 (%)', type: 'number' },
          { key: 'flammable', label: 'Flammable (% LEL)', type: 'number' },
          { key: 'h2s', label: 'H2S (ppm)', type: 'number' },
          { key: 'co', label: 'CO (ppm)', type: 'number' },
        ],
      }),
      req('entrants', 'Entrants', 'table', {
        section: '4. People',
        columns: [{ key: 'name', label: 'Name', type: 'text' }, { key: 'rank', label: 'Rank', type: 'text' }],
      }),
      req('attendant', 'Attendant', 'text', { section: '4. People' }),
    ],
    filledBy: ['chief-officer', 'chief-engineer', 'second-engineer'],
    reviewChain: ['master'],
  },
  {
    key: 'onboard-complaint', side: 'vessel', departmentCode: 'VSL', category: 'Crew welfare', code: 'CMP',
    title: 'Onboard complaint', basis: 'required', legalReference: 'MLC 2006, Regulation 5.1.5',
    fields: [
      req('raisedOn', 'Date', 'date'),
      req('subject', 'Subject', 'select', {
        options: ['Wages', 'Hours of work or rest', 'Food and water', 'Accommodation', 'Medical care', 'Treatment by others', 'Repatriation', 'Contract terms', 'Other'],
      }),
      req('description', 'Complaint', 'textarea'),
      f('raisedFirstWith', 'Raised first with', 'select', { options: ['Head of department', 'Master', 'Not raised on board'] }),
      f('resolutionSought', 'Resolution sought', 'textarea'),
    ],
    filledBy: ALL_RANKS,
    reviewChain: ['master', 'crew-supt'],
  },
  {
    key: 'non-conformity', side: 'office', departmentCode: 'QHS', category: 'Audit', code: 'NCR',
    title: 'Non-conformity report', basis: 'sms', legalReference: 'ISM Code 9 and 10',
    fields: [
      req('source', 'Found during', 'select', {
        options: ['Internal audit', 'External audit', 'PSC inspection', 'Vetting inspection', 'Incident investigation', 'Superintendent visit', 'Other'],
      }),
      f('vesselName', 'Vessel (if any)', 'text'),
      req('ismClause', 'ISM Code / SMS clause', 'text'),
      req('severity', 'Grade', 'select', { options: ['Major non-conformity', 'Non-conformity', 'Observation'] }),
      req('finding', 'Finding', 'textarea'),
      req('evidence', 'Objective evidence', 'textarea'),
      req('dueDate', 'Corrective action due', 'date'),
      f('responsible', 'Responsible person', 'text'),
    ],
    filledBy: ['dpa', 'qhse-manager', 'safety-manager', 'safety-supt', 'fleet-safety-officer', 'vetting-coordinator', 'psc-coordinator',
      'tech-director', 'tech-superintendent', 'marine-superintendent', 'port-engineer'],
    reviewChain: ['dpa'],
  },
  ...SHIP_FORMS,
  ...SAFETY_FORMS,
  ...POSTED_FORMS,
  ...VOYAGE_FORMS,
  ...ORDER_FORMS,
  ...OPERATIONS_FORMS,
  ...CERTIFICATE_FORMS,
  ...STOCK_FORMS,
  ...INSPECTION_FORMS,
  ...BRIDGE_FORMS,
  ...EQUIPMENT_FORMS,
  ...MACHINERY_FORMS, ...LIVING_FORMS, ...MONTHLY_FORMS,
  ...TECHNICAL_FORMS,
];
