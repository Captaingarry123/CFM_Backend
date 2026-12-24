/**
 * Which position reports what, how often, and who else reads it.
 *
 * The report always goes to the position the sender reports to (roles.reports_to),
 * so it is not repeated here. `copies` are the positions that read it once it is
 * accepted. They exist because the reporting line alone leaves gaps: the Technical
 * Director reports to the Managing Director, so without a copy the Fleet Director
 * never hears about the fleet's defects or off-hire.
 *
 * Figures are typed in by the sender and shown as theirs. When a module can count
 * one of them (maintenance, crewing), take it from there instead.
 */
import type { Frequency } from './periods.js';

export interface Figure { key: string; label: string }
export interface ReportDef {
  key: string;
  title: string;
  /** The position that sends it. */
  from: string;
  frequency: Frequency;
  copies: string[];
  figures: Figure[];
  /** Made in another workflow, only followed up here. */
  workflow?: 'RRP';
}

const f = (key: string, label: string): Figure => ({ key, label });
const MD = 'md-director';
const FLEET = 'fleet-director';
const TECH = 'tech-director';
const OPS = 'ops-manager';

export const REPORTS: ReportDef[] = [
  {
    key: 'operations-weekly', title: 'Weekly operations report', from: OPS, frequency: 'weekly', copies: [FLEET, MD],
    figures: [f('atSea', 'Vessels at sea'), f('inPort', 'Vessels in port'), f('offHireDays', 'Off-hire days'),
      f('delays', 'Open delays'), f('claims', 'Open charter party claims')],
  },
  {
    key: 'technical-monthly', title: 'Monthly technical report', from: TECH, frequency: 'monthly', copies: [FLEET],
    figures: [f('criticalDefects', 'Critical defects open'), f('maintenanceOverdue', 'Critical maintenance overdue'),
      f('classConditions', 'Conditions of class open'), f('technicalOffHireDays', 'Technical off-hire days'),
      f('dryDocks', 'Dry-docks in the next 6 months'), f('opexVariance', 'OPEX over (+) or under (-) budget, %')],
  },
  {
    key: 'superintendent-monthly', title: 'Monthly vessel condition report', from: 'tech-superintendent', frequency: 'monthly', copies: [OPS],
    figures: [f('vesselsVisited', 'Vessels visited'), f('defectsOpen', 'Defects open'), f('criticalDefects', 'Critical defects open'),
      f('maintenanceOverdue', 'Maintenance jobs overdue'), f('surveysDue', 'Surveys due in 60 days'), f('requisitions', 'Requisitions waiting')],
  },
  {
    key: 'marine-monthly', title: 'Monthly marine report', from: 'marine-superintendent', frequency: 'monthly', copies: [OPS, 'dpa'],
    figures: [f('inspectionsDone', 'Inspections done'), f('inspectionsDue', 'Inspections due in 30 days'),
      f('navigationFindings', 'Navigation audit findings open'), f('pscDeficiencies', 'PSC deficiencies open'), f('cargoClaims', 'Cargo claims open')],
  },
  {
    key: 'port-weekly', title: 'Weekly port call report', from: 'port-captain', frequency: 'weekly', copies: ['marine-superintendent'],
    figures: [f('portCalls', 'Port calls handled'), f('portCallsNext', 'Port calls in the next 14 days'), f('delays', 'Port delays'),
      f('agentsUnconfirmed', 'Agents not confirmed')],
  },
  {
    key: 'port-engineer-weekly', title: 'Weekly repair and spares report', from: 'port-engineer', frequency: 'weekly', copies: [],
    figures: [f('repairsOpen', 'Repair jobs open'), f('repairsDone', 'Repair jobs finished'), f('sparesWaiting', 'Spares waiting for delivery'),
      f('serviceEngineers', 'Service engineer visits booked')],
  },
  {
    key: 'fleet-monthly', title: 'Monthly fleet report', from: FLEET, frequency: 'monthly', copies: [TECH],
    figures: [f('inOperation', 'Vessels in operation'), f('offHireDays', 'Off-hire days'), f('detentions', 'PSC detentions'),
      f('opexVariance', 'OPEX over (+) or under (-) budget, %'), f('manning', 'Positions filled, %')],
  },
  {
    key: 'crewing-monthly', title: 'Monthly crewing report', from: 'crewing-manager', frequency: 'monthly', copies: [MD, TECH, OPS],
    figures: [f('onBoard', 'Crew on board'), f('reliefOverdue', 'Reliefs overdue'), f('vacancies', 'Open vacancies'),
      f('documentsExpired', 'Expired documents on board'), f('retention', 'Retention over 12 months, %')],
  },
  {
    key: 'hr-monthly', title: 'Monthly HR report', from: 'hr-director', frequency: 'monthly', copies: [FLEET],
    figures: [f('shoreStaff', 'Shore staff'), f('vacancies', 'Open shore vacancies'), f('trainingCompliance', 'Training up to date, %'), f('grievances', 'Open grievances')],
  },
  {
    key: 'qhse-monthly', title: 'Monthly QHSE report', from: 'qhse-manager', frequency: 'monthly', copies: [FLEET, TECH, OPS],
    figures: [f('incidents', 'Open incidents'), f('nearMisses', 'Near misses reported'), f('actionsOverdue', 'Corrective actions overdue'),
      f('pscDeficiencies', 'PSC deficiencies open'), f('ltif', 'LTIF over 12 months')],
  },
  {
    key: 'dpa-quarterly', title: 'Quarterly DPA report on the safety management system', from: 'dpa', frequency: 'quarterly', copies: [FLEET, TECH],
    figures: [f('nonConformities', 'Non-conformities overdue'), f('auditsDue', 'ISM audits due in 60 days'),
      f('masterReviews', "Master's reviews to answer"), f('detentions', 'PSC detentions'), f('resources', 'Requests for resources not met')],
  },
  {
    key: 'finance-monthly', title: 'Monthly finance report', from: 'finance-director', frequency: 'monthly', copies: [FLEET, TECH],
    figures: [f('opexVariance', 'OPEX over (+) or under (-) budget, %'), f('cashDays', 'Days of running costs held in cash'),
      f('ownersOverdue', 'Owner payments overdue'), f('invoicesOverdue', 'Vendor invoices overdue')],
  },
  { key: 'risk-monthly', title: 'Monthly risk report', from: 'risk-analyst', frequency: 'monthly', copies: [MD], figures: [], workflow: 'RRP' },
];

export const reportByKey = (key: string) => REPORTS.find((r) => r.key === key && !r.workflow);
