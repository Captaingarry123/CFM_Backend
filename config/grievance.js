/**
 * F27 — Grievances, Complaints & Discipline
 */

const GRIEVANCE_STATUSES = ['open', 'under_investigation', 'escalated', 'resolved', 'closed'];

const GRIEVANCE_STAGES = [
  'filed',
  'co_review',
  'supt_investigation',
  'hr_investigation',
  'dpa_verification',
  'disciplinary',
  'closed',
];

const RECORD_TYPES = ['grievance', 'complaint', 'disciplinary'];

const SEVERITIES = ['low', 'medium', 'high', 'critical'];

const CATEGORIES = [
  'harassment',
  'working_conditions',
  'wage_dispute',
  'discrimination',
  'safety_violation',
  'insubordination',
  'substance_abuse',
  'working_hours',
  'food_provisions',
  'accommodation',
  'bullying',
  'medical',
  'shore_leave',
  'other',
];

/** MLC 2006 Reg 5.1.5 — routes DPA verify */
const MLC_CATEGORIES = new Set([
  'working_conditions',
  'wage_dispute',
  'working_hours',
  'food_provisions',
  'accommodation',
  'medical',
  'shore_leave',
  'safety_violation',
]);

function isMlcCategory(category) {
  return MLC_CATEGORIES.has(String(category || '').trim().toLowerCase());
}

module.exports = {
  GRIEVANCE_STATUSES,
  GRIEVANCE_STAGES,
  RECORD_TYPES,
  SEVERITIES,
  CATEGORIES,
  MLC_CATEGORIES,
  isMlcCategory,
};
