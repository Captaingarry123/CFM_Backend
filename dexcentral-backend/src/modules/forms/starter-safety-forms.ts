/**
 * Starter forms for the ship's safety and compliance records: garbage, galley hygiene,
 * security, life-saving and fire equipment, protective equipment, safety meetings,
 * finished jobs and hours of rest.
 *
 * WHY "Garbage record entry" is a copy: like the Oil Record Book, the Garbage Record
 * Book may only be electronic when the flag approved the system (MEPC.312(74)).
 */
import { f, GARBAGE_CATEGORIES, OFFICERS, req, type StarterForm } from './starter-helpers.js';

const base = { side: 'vessel', departmentCode: 'VSL' } as const;
export const REST_HOURS = 'rest-hours';

const taskReport = (key: string, code: string, category: string, title: string, filledBy: string[], reviewer: string): StarterForm => ({
  ...base, key, code, category, title, basis: 'sms',
  fields: [
    req('task', 'Job', 'text', { section: '1. Job' }),
    req('location', 'Location', 'text', { section: '1. Job' }),
    req('doneOn', 'Date', 'date', { section: '1. Job' }),
    f('hours', 'Time taken', 'number', { section: '1. Job', unit: 'h' }),
    req('result', 'Result', 'select', { section: '2. Result', options: ['Finished', 'Partly finished', 'Not finished'] }),
    req('details', 'What was done', 'textarea', { section: '2. Result' }),
    f('leftToDo', 'What is left to do', 'textarea', { section: '2. Result' }),
    req('areaSafe', 'Area cleaned and left safe', 'yesno', { section: '2. Result' }),
  ],
  filledBy,
  reviewChain: [reviewer],
});

export const SAFETY_FORMS: StarterForm[] = [
  {
    ...base, key: 'garbage-record-entry', category: 'Environment', code: 'GRE',
    title: 'Garbage record entry (copy, not the official book)', basis: 'format', legalReference: 'MARPOL Annex V, regulation 10.3',
    fields: [
      req('at', 'Date and time', 'datetime', { section: '1. Operation' }),
      req('operation', 'Operation', 'select', {
        section: '1. Operation', options: ['Delivered ashore', 'Delivered to another ship', 'Incinerated', 'Discharged into the sea', 'Accidental or exceptional loss'],
      }),
      req('position', 'Position, or port and facility', 'text', { section: '1. Operation' }),
      req('garbage', 'Garbage', 'table', {
        section: '1. Operation',
        columns: [
          { key: 'category', label: 'Category', type: 'select', options: GARBAGE_CATEGORIES },
          { key: 'quantityM3', label: 'Quantity (m3)', type: 'number' },
        ],
      }),
      f('remarks', 'Remarks', 'textarea', { section: '1. Operation', help: 'For a loss: what was lost, why, and what was done to prevent it' }),
      req('inOfficialBook', 'Written and signed in the official Garbage Record Book', 'yesno', {
        section: '2. Official book', help: 'This entry does not replace the book on board. That needs the approval of the flag state.',
      }),
    ],
    filledBy: [...OFFICERS, 'cook-steward'],
    reviewChain: ['chief-officer', 'master'],
  },
  {
    ...base, key: 'galley-hygiene', category: 'Galley', code: 'GHY',
    title: 'Galley hygiene checklist', basis: 'required', legalReference: 'MLC 2006, Standard A3.2',
    fields: [
      req('date', 'Date', 'date', { section: '1. Checks' }),
      req('checks', 'Checked today', 'checklist', {
        section: '1. Checks',
        options: [
          'Work surfaces and cutting boards cleaned and disinfected',
          'Knives and utensils cleaned and stored',
          'Floors, drains and ventilation filters clean',
          'Hand wash station has soap and paper towels',
          'Raw and cooked food stored apart',
          'Food covered and dated, oldest used first',
          'Fridge and freezer temperatures logged',
          'No signs of pests',
          'Waste bins emptied and covered',
          'Galley staff in clean clothes, no sickness reported',
        ],
      }),
      f('action', 'What was not in order and what was done', 'textarea', { section: '2. Result', help: 'Needed when an answer is No' }),
    ],
    filledBy: ['cook-steward'],
    reviewChain: ['master'],
  },
  {
    ...base, key: 'security-log', category: 'Security', code: 'SEC',
    title: 'Security log entry', basis: 'required', legalReference: 'ISPS Code A/10',
    fields: [
      req('at', 'Date and time', 'datetime'),
      req('type', 'Type', 'select', { options: ['Security level change', 'Security round', 'Access control', 'Threat or breach', 'Drill or exercise', 'Declaration of Security', 'Equipment check', 'Other'] }),
      req('level', 'Security level', 'select', { options: ['1', '2', '3'] }),
      f('port', 'Port or position', 'text'),
      req('entry', 'Entry', 'textarea', { help: 'Only the Master and the reviewer can read it on board' }),
    ],
    filledBy: [...OFFICERS, 'bosun'],
    reviewChain: ['chief-officer', 'master'],
  },
  {
    ...base, key: 'safety-equipment-inspection', category: 'Safety', code: 'SEI',
    title: 'Life-saving and fire equipment inspection', basis: 'required', legalReference: 'SOLAS III/20, II-2/14',
    fields: [
      req('date', 'Date', 'date', { section: '1. Inspection' }),
      req('group', 'Equipment', 'select', { section: '1. Inspection', options: ['Life-saving equipment', 'Fire-fighting equipment'] }),
      req('interval', 'Inspection', 'select', { section: '1. Inspection', options: ['Weekly', 'Monthly', 'Quarterly', 'Yearly', 'After use or repair'] }),
      req('items', 'Items checked', 'table', {
        section: '2. Items',
        columns: [
          { key: 'item', label: 'Item and number', type: 'text' }, { key: 'location', label: 'Location', type: 'text' },
          { key: 'condition', label: 'Condition', type: 'select', options: ['In order', 'Needs repair', 'Out of service', 'Missing'] },
          { key: 'expires', label: 'Service or expiry date', type: 'date' },
        ],
      }),
      f('action', 'What was not in order and what was done', 'textarea', { section: '2. Items', help: 'Needed when an item is not in order' }),
    ],
    filledBy: [...OFFICERS, 'bosun'],
    reviewChain: ['master'],
  },
  {
    ...base, key: 'protective-equipment', category: 'Safety', code: 'PPE',
    title: 'Protective equipment issued', basis: 'sms', legalReference: 'MLC 2006, Regulation 4.3',
    fields: [
      req('date', 'Date', 'date'),
      req('issued', 'Issued to', 'table', {
        columns: [
          { key: 'name', label: 'Name', type: 'text' }, { key: 'rank', label: 'Rank', type: 'text' },
          { key: 'item', label: 'Item', type: 'text' }, { key: 'size', label: 'Size', type: 'text' }, { key: 'quantity', label: 'Quantity', type: 'number' },
        ],
      }),
      f('remarks', 'Remarks', 'textarea'),
    ],
    filledBy: [...OFFICERS, 'bosun'],
    reviewChain: ['chief-officer'],
  },
  {
    ...base, key: 'safety-meeting', category: 'Safety', code: 'SCM',
    title: 'Safety committee meeting', basis: 'required', legalReference: 'MLC 2006, Standard A4.3; ISM Code 5',
    fields: [
      req('heldAt', 'Date and time', 'datetime', { section: '1. Meeting' }),
      req('present', 'Who was present', 'table', {
        section: '1. Meeting', columns: [{ key: 'name', label: 'Name', type: 'text' }, { key: 'rank', label: 'Rank', type: 'text' }],
      }),
      req('topics', 'What was discussed', 'textarea', { section: '2. Minutes' }),
      f('actions', 'Actions', 'table', {
        section: '2. Minutes',
        columns: [
          { key: 'action', label: 'Action', type: 'text' }, { key: 'who', label: 'Who', type: 'text' }, { key: 'dueDate', label: 'Due', type: 'date' },
        ],
      }),
      f('toOffice', 'Matters for the office', 'textarea', { section: '2. Minutes' }),
    ],
    filledBy: OFFICERS,
    reviewChain: ['master', 'dpa'],
  },
  {
    ...base, key: REST_HOURS, category: 'Crew', code: 'RST',
    title: 'Hours of rest, one week', basis: 'required', legalReference: 'MLC 2006, Standard A2.3; STCW A-VIII/1',
    fields: [
      req('weekStarting', 'Week starting, Monday', 'date', { section: '1. Week' }),
      f('work', 'When you worked', 'table', {
        section: '1. Week', help: 'One row for each period, in ship time. For work past midnight, end the row at 00:00 and add a row for the next day. Everything else counts as rest.',
        columns: [
          { key: 'date', label: 'Date', type: 'date' }, { key: 'from', label: 'From', type: 'time' }, { key: 'to', label: 'To', type: 'time' },
          { key: 'work', label: 'Work', type: 'text' },
        ],
      }),
      f('reason', 'Why the rest was too short', 'textarea', { section: '2. Exceptions', help: 'Needed when the hours are below the minimum' }),
      req('correct', 'This is a true record of my hours', 'yesno', { section: '2. Exceptions' }),
    ],
    filledBy: [...OFFICERS, 'bosun', 'ab-os', 'oiler-wiper', 'cook-steward', 'ships-medic', 'welder', 'fitter'],
    reviewChain: ['master'],
  },
  taskReport('task-report-deck', 'TSD', 'Deck', 'Finished job, deck', ['bosun', 'ab-os'], 'chief-officer'),
  taskReport('task-report-engine', 'TSE', 'Engine', 'Finished job, engine room', ['oiler-wiper', 'fitter', 'welder'], 'second-engineer'),
];
