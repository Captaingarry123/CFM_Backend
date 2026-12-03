/**
 * CrewDex Phase 1 role registry (module-first).
 * Staff.designation / VesselUser.role map into these keys via resolvePortalRole().
 */

const ROLES = {
  ADMIN: 'admin',

  MD_DIRECTOR: 'md_director',
  HR_DIRECTOR: 'hr_director',
  FLEET_DIRECTOR: 'fleet_director',
  TECH_DIRECTOR: 'tech_director',

  CREWING_MANAGER: 'crewing_manager',
  CREWING_SUPERINTENDENT: 'crewing_superintendent',
  SENIOR_CREWING_OFFICER: 'senior_crewing_officer',
  CREWING_OFFICER: 'crewing_officer',
  CREWING_COORDINATOR: 'crewing_coordinator',

  TECH_SUPERINTENDENT: 'tech_superintendent',
  TECH_OFFICER: 'tech_officer',
  OPS_MANAGER: 'ops_manager',
  PORT_CAPTAIN: 'port_captain',
  DPA: 'dpa',
  HOD: 'hod',

  MASTER: 'master',
  CHIEF_OFFICER: 'chief_officer',
  SECOND_OFFICER: 'second_officer',
  THIRD_OFFICER: 'third_officer',
  CHIEF_ENGINEER: 'chief_engineer',
  SECOND_ENGINEER: 'second_engineer',
  THIRD_ENGINEER: 'third_engineer',
  ETO: 'eto',
  BOSUN: 'bosun',
  AB: 'ab',
  OILER: 'oiler',
  COOK: 'cook',
};

/** Escalation ladder (lower → higher) */
const ESCALATES_TO = {
  [ROLES.CREWING_COORDINATOR]: ROLES.CREWING_OFFICER,
  [ROLES.CREWING_OFFICER]: ROLES.SENIOR_CREWING_OFFICER,
  [ROLES.SENIOR_CREWING_OFFICER]: ROLES.CREWING_SUPERINTENDENT,
  [ROLES.CREWING_SUPERINTENDENT]: ROLES.CREWING_MANAGER,
  [ROLES.CREWING_MANAGER]: ROLES.FLEET_DIRECTOR,
  [ROLES.FLEET_DIRECTOR]: ROLES.MD_DIRECTOR,
  [ROLES.DPA]: ROLES.MD_DIRECTOR,
  [ROLES.HR_DIRECTOR]: ROLES.MD_DIRECTOR,
  [ROLES.MASTER]: ROLES.CREWING_SUPERINTENDENT,
};

/**
 * Official escalation receiver — always from ESCALATES_TO, never hardcoded in routes.
 * @returns {string|null} next responsible role
 */
function getEscalationTarget(role) {
  if (!role) return null;
  const key = String(role).trim().toLowerCase().replace(/[\s-]+/g, '_');
  if (Object.prototype.hasOwnProperty.call(ESCALATES_TO, key)) {
    return ESCALATES_TO[key];
  }
  if (Object.prototype.hasOwnProperty.call(ESCALATES_TO, role)) {
    return ESCALATES_TO[role];
  }
  return null;
}

/** Multi-step approval chains */
const APPROVAL_CHAIN = {
  crew_change: [ROLES.CREWING_SUPERINTENDENT, ROLES.CREWING_MANAGER],
  travel: [ROLES.CREWING_SUPERINTENDENT, ROLES.CREWING_MANAGER],
  /**
   * F14 — travel_booking: Crewing Superintendent only.
   * The step is created only when cost exceeds TRAVEL_APPROVAL_THRESHOLD_USD.
   */
  travel_booking: [ROLES.CREWING_SUPERINTENDENT],
  budget_fleet: [ROLES.FLEET_DIRECTOR, ROLES.MD_DIRECTOR],
  /**
   * STEP 30 — budget_expense (sequential):
   *   HR Director creates/submits → Step 1 Crewing Manager → Step 2 HR Director
   *   → Step 3 MD Director only when amountUSD > configured threshold ($10K default).
   */
  budget_expense: [ROLES.CREWING_MANAGER, ROLES.HR_DIRECTOR],
  /** F10 — document_verification → Crewing Coordinator */
  document_verification: [ROLES.CREWING_COORDINATOR],
  /** F28 — leave_request: Crewing Manager is the only approval step. */
  leave_request: [ROLES.CREWING_MANAGER],
  /** F41 — payroll: Officer submits → Manager → HR Director (final). */
  payroll: [ROLES.CREWING_MANAGER, ROLES.HR_DIRECTOR],
  /** F06 — legacy sequential (superseded by OR-approver steps for contract/assignment) */
  contract: [ROLES.CREWING_SUPERINTENDENT, ROLES.CREWING_MANAGER],
  assignment: [ROLES.CREWING_SUPERINTENDENT, ROLES.CREWING_MANAGER],
};

/** Either role may approve; both receive inbox/notification on submit. */
const CONTRACT_APPROVER_ROLES = [ROLES.CREWING_SUPERINTENDENT, ROLES.CREWING_MANAGER];

const DESIGNATION_TO_ROLE = [
  { match: /managing\s*director|\bmd\b|md\s*director/, role: ROLES.MD_DIRECTOR },
  { match: /fleet\s*director/, role: ROLES.FLEET_DIRECTOR },
  { match: /hr\s*director|human\s*resources/, role: ROLES.HR_DIRECTOR },
  { match: /\bdpa\b|designated\s*person/, role: ROLES.DPA },
  { match: /\bhod\b|head of (department|dept)/, role: ROLES.HOD },
  { match: /crewing\s*manager|crew\s*manager/, role: ROLES.CREWING_MANAGER },
  { match: /crew(ing)?\s*sup(erintendent)?|crew\s*supt/, role: ROLES.CREWING_SUPERINTENDENT },
  { match: /senior\s*crewing|sr\.?\s*crewing|senior\s*officer/, role: ROLES.SENIOR_CREWING_OFFICER },
  { match: /crewing\s*officer|crew\s*officer/, role: ROLES.CREWING_OFFICER },
  { match: /crewing\s*(asst|assistant|coordinator)|coordinator/, role: ROLES.CREWING_COORDINATOR },
  { match: /tech(nical)?\s*director/, role: ROLES.TECH_DIRECTOR },
  { match: /tech(nical)?\s*sup/, role: ROLES.TECH_SUPERINTENDENT },
  { match: /port\s*captain/, role: ROLES.PORT_CAPTAIN },
  { match: /ops\s*manager|operations\s*manager/, role: ROLES.OPS_MANAGER },
];

function normalizeText(value = '') {
  return String(value || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

function resolvePortalRole(user = {}, userType = '') {
  if (userType === 'admin') return ROLES.ADMIN;
  if (userType === 'vessel') {
    const role = normalizeText(user.role || '');
    if (role.includes('master')) return ROLES.MASTER;
    if (role.includes('chief officer') || role === 'c o') return ROLES.CHIEF_OFFICER;
    if (role.includes('chief engineer') || role === 'c e') return ROLES.CHIEF_ENGINEER;
    if (role.includes('2nd officer') || role.includes('second officer')) return ROLES.SECOND_OFFICER;
    if (role.includes('3rd officer') || role.includes('third officer')) return ROLES.THIRD_OFFICER;
    if (role.includes('2nd engineer') || role.includes('second engineer')) return ROLES.SECOND_ENGINEER;
    if (role.includes('3rd engineer') || role.includes('third engineer')) return ROLES.THIRD_ENGINEER;
    if (role.includes('eto')) return ROLES.ETO;
    if (role.includes('bosun')) return ROLES.BOSUN;
    if (role.includes('ab') || role.includes('able')) return ROLES.AB;
    if (role.includes('oiler') || role.includes('wiper')) return ROLES.OILER;
    if (role.includes('cook') || role.includes('steward')) return ROLES.COOK;
    return ROLES.MASTER;
  }

  const loginRole = normalizeText(String(user.loginRole || user.loginPortal || user.portal || '').replace(/-/g, '_'));
  const loginRoleMap = {
    crewing_coordinator: ROLES.CREWING_COORDINATOR,
    crewing_asst: ROLES.CREWING_COORDINATOR,
    crewing_assist: ROLES.CREWING_COORDINATOR,
    'crewing coordinator': ROLES.CREWING_COORDINATOR,
    'crewing asst': ROLES.CREWING_COORDINATOR,
    crewing_officer: ROLES.CREWING_OFFICER,
    senior_crewing_officer: ROLES.SENIOR_CREWING_OFFICER,
    crewing_superintendent: ROLES.CREWING_SUPERINTENDENT,
    crewing_manager: ROLES.CREWING_MANAGER,
    dpa: ROLES.DPA,
    qhse: ROLES.DPA,
    safety_manager: ROLES.DPA,
    safety_superintendent: ROLES.DPA,
    fleet_safety_officer: ROLES.DPA,
    safety_assistant: ROLES.DPA,
    qhse_manager: ROLES.DPA,
    vetting_coordinator: ROLES.DPA,
    psc_coordinator: ROLES.DPA,
    environment_compliance_officer: ROLES.DPA,
    md: ROLES.MD_DIRECTOR,
    md_director: ROLES.MD_DIRECTOR,
    fleet: ROLES.FLEET_DIRECTOR,
    fleet_director: ROLES.FLEET_DIRECTOR,
    hr_director: ROLES.HR_DIRECTOR,
    tech_director: ROLES.TECH_DIRECTOR,
    tech_superintendent: ROLES.TECH_SUPERINTENDENT,
    ops_manager: ROLES.OPS_MANAGER,
    port_captain: ROLES.PORT_CAPTAIN,
  };
  if (loginRoleMap[loginRole]) return loginRoleMap[loginRole];

  const designation = normalizeText(
    user.staffDesignation || user.designation || user.role || ''
  );
  for (const row of DESIGNATION_TO_ROLE) {
    if (row.match.test(designation)) return row.role;
  }

  // Safety / QHSE designations fallback to DPA role
  if (/safety|qhse|vetting|psc|environment/.test(designation)) {
    return ROLES.DPA;
  }

  // Client company account (non-staff) has full executive authority
  if (userType === 'client' && !user.isStaff) {
    return ROLES.MD_DIRECTOR;
  }

  return null;
}

module.exports = {
  ROLES,
  ESCALATES_TO,
  APPROVAL_CHAIN,
  CONTRACT_APPROVER_ROLES,
  DESIGNATION_TO_ROLE,
  resolvePortalRole,
  getEscalationTarget,
};
