/**
 * Starter forms for the technical office: job orders, defects the office finds or
 * hears about, and root cause analyses. The ship reports its own defects with
 * "Defect / technical failure report"; the office never fills that in for the ship.
 */
import { f, req, type StarterForm } from './starter-helpers.js';

const TECHNICAL = ['tech-director', 'assist-technical-manager', 'tech-superintendent', 'marine-superintendent', 'port-engineer'];
const base = { side: 'office', departmentCode: 'TEC', category: 'Technical', basis: 'sms' } as const;

export const TECHNICAL_FORMS: StarterForm[] = [
  {
    ...base, key: 'technical-job-order', code: 'JOB', title: 'Technical job order', legalReference: 'ISM Code 10',
    fields: [
      req('title', 'Short title', 'text', { section: '1. Job' }),
      req('equipment', 'Equipment', 'text', { section: '1. Job' }),
      req('type', 'Type', 'select', { section: '1. Job', options: ['Planned maintenance', 'Repair', 'Survey item', 'Modification', 'Inspection', 'Dry dock item'] }),
      req('priority', 'Priority', 'select', { section: '1. Job', options: ['Critical', 'High', 'Normal', 'Low'] }),
      req('description', 'Work to be done', 'textarea', { section: '1. Job' }),
      req('doneBy', 'Done by', 'select', { section: '2. Plan', options: ['Ship staff', 'Workshop', 'Service engineer', 'Shipyard'] }),
      f('contractor', 'Company or person', 'text', { section: '2. Plan' }),
      f('port', 'Port', 'text', { section: '2. Plan' }),
      f('dueOn', 'To be done by', 'date', { section: '2. Plan' }),
      f('estimate', 'Estimated cost', 'text', { section: '2. Plan', help: 'With the currency. Money is approved through a spending request, not here.' }),
    ],
    filledBy: TECHNICAL,
    reviewChain: ['tech-superintendent', 'tech-director'],
  },
  {
    ...base, key: 'defect-report-office', code: 'DFO', title: 'Defect found by the office', legalReference: 'ISM Code 10',
    fields: [
      req('title', 'Short title', 'text', { section: '1. Defect' }),
      req('source', 'How it was found', 'select', { section: '1. Defect', options: ['Superintendent visit', 'Class survey', 'PSC inspection', 'Vetting', 'Condition monitoring', 'Told by the ship', 'Other'] }),
      req('foundOn', 'Date found', 'date', { section: '1. Defect' }),
      req('equipment', 'Equipment', 'text', { section: '1. Defect' }),
      req('severity', 'Severity', 'select', { section: '1. Defect', options: ['Critical', 'Major', 'Minor'] }),
      req('description', 'Description', 'textarea', { section: '1. Defect' }),
      req('classNotified', 'Class or flag has to be told', 'yesno', { section: '2. Action' }),
      req('action', 'Action to be taken', 'textarea', { section: '2. Action' }),
      f('dueOn', 'To be repaired by', 'date', { section: '2. Action' }),
    ],
    filledBy: TECHNICAL,
    reviewChain: ['tech-superintendent', 'tech-director'],
  },
  {
    ...base, key: 'root-cause-analysis', code: 'RCA', title: 'Root cause analysis', legalReference: 'ISM Code 9.2',
    fields: [
      req('problem', 'What went wrong', 'textarea', { section: '1. Problem' }),
      f('relatedRecord', 'Reference of the incident, defect or non-conformity', 'text', { section: '1. Problem' }),
      req('whys', 'Why did it happen', 'table', { section: '2. Analysis', columns: [{ key: 'why', label: 'Why', type: 'text' }, { key: 'because', label: 'Because', type: 'text' }] }),
      req('rootCause', 'Root cause', 'textarea', { section: '2. Analysis' }),
      req('correctiveAction', 'Action to correct it', 'textarea', { section: '3. Action' }),
      req('preventiveAction', 'Action so that it does not happen again', 'textarea', { section: '3. Action' }),
      req('responsible', 'Who is responsible', 'text', { section: '3. Action' }),
      req('dueOn', 'To be done by', 'date', { section: '3. Action' }),
    ],
    filledBy: TECHNICAL,
    reviewChain: ['tech-director', 'dpa'],
  },
];
